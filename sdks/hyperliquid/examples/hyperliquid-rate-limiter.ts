import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import {
  HyperliquidApiError,
  RestClient,
  WebsocketClient,
  type AllMidsResponse,
  type Candle,
  type CustomFetch,
  type CustomFetchRequestInit,
  type CustomFetchResponse,
  type FundingHistory,
  type GetCandlesRequest,
  type OrderBookResponse,
  type UserRateLimit,
} from '@siebly/hyperliquid-api';

const WINDOW_MS = 60_000;
const LIGHT = new Set([
  'l2Book',
  'allMids',
  'clearinghouseState',
  'orderStatus',
  'spotClearinghouseState',
  'exchangeStatus',
]);
const HISTORY = new Set([
  'recentTrades',
  'historicalOrders',
  'userFills',
  'userFillsByTime',
  'fundingHistory',
  'userFunding',
  'nonUserFundingUpdates',
  'twapHistory',
  'userTwapSliceFills',
  'userTwapSliceFillsByTime',
  'delegatorHistory',
  'delegatorRewards',
  'validatorStats',
]);

function isNetworkError(error: unknown): boolean {
  return (
    error instanceof TypeError ||
    (error instanceof Error && error.name === 'TimeoutError')
  );
}

interface Charge {
  at: number;
  weight: number;
  pending: boolean;
}

interface RequestWeight {
  info: boolean;
  base: number;
  reservedExtra: number;
  divisor: number;
}

export interface LimiterOptions {
  budget?: number;
  maxRetries?: number;
  windowMs?: number;
  retryDelayMs?: number;
  transport?: CustomFetch;
}

function describeRequest(
  url: string,
  init: CustomFetchRequestInit,
): RequestWeight {
  const body: unknown = init.body ? JSON.parse(init.body) : undefined;
  const record =
    typeof body === 'object' && body !== null
      ? new Map<string, unknown>(Object.entries(body))
      : new Map<string, unknown>();
  const path = new URL(url).pathname;

  if (path.endsWith('/exchange')) {
    const action = record.get('action');
    let size = 0;
    if (typeof action === 'object' && action !== null) {
      for (const [key, value] of Object.entries(action)) {
        if ((key === 'orders' || key === 'cancels') && Array.isArray(value)) {
          size = value.length;
        }
      }
    }
    const weight = 1 + Math.floor(size / 40);
    return { info: false, base: weight, reservedExtra: 0, divisor: 0 };
  }
  if (!path.endsWith('/info')) {
    return { info: false, base: 40, reservedExtra: 0, divisor: 0 };
  }

  const type = String(record.get('type') ?? '');
  const base = LIGHT.has(type) ? 2 : type === 'userRole' ? 60 : 20;
  const divisor = type === 'candleSnapshot' ? 60 : HISTORY.has(type) ? 20 : 0;
  let reservedExtra = 0;
  if (type === 'candleSnapshot') {
    const req = record.get('req');
    reservedExtra = Math.ceil(5000 / 60);
    if (
      typeof req === 'object' &&
      req !== null &&
      'startTime' in req &&
      'endTime' in req &&
      'interval' in req
    ) {
      const { startTime, endTime, interval } = req;
      const duration =
        typeof interval === 'string' ? INTERVAL_MS.get(interval) : undefined;
      if (
        typeof startTime === 'number' &&
        typeof endTime === 'number' &&
        duration
      ) {
        const bars = Math.min(
          5000,
          Math.max(0, Math.ceil((endTime - startTime) / duration)) + 1,
        );
        reservedExtra = Math.ceil(bars / 60);
      }
    }
  } else if (divisor) {
    reservedExtra = 100;
  }
  return { info: true, base, reservedExtra, divisor };
}

const HOUR = 3_600_000;
const INTERVAL_MS = new Map<string, number>([
  ['1m', 60_000],
  ['3m', 180_000],
  ['5m', 300_000],
  ['15m', 900_000],
  ['30m', 1_800_000],
  ['1h', HOUR],
  ['2h', 2 * HOUR],
  ['4h', 4 * HOUR],
  ['8h', 8 * HOUR],
  ['12h', 12 * HOUR],
  ['1d', 24 * HOUR],
  ['3d', 72 * HOUR],
  ['1w', 168 * HOUR],
  ['1M', 28 * 24 * HOUR],
]);

export class WeightedLimiter {
  readonly budget: number;
  private readonly maxRetries: number;
  private readonly windowMs: number;
  private readonly retryDelayMs: number;
  private readonly transport: CustomFetch;
  private charges: Charge[] = [];
  private tail: Promise<void> = Promise.resolve();
  private pausedUntil = 0;
  private requests = 0;
  private retries = 0;
  private totalWeight = 0;

  constructor(options: LimiterOptions = {}) {
    this.budget = options.budget ?? 800;
    this.maxRetries = options.maxRetries ?? 3;
    this.windowMs = options.windowMs ?? WINDOW_MS;
    this.retryDelayMs = options.retryDelayMs ?? 1000;
    this.transport =
      options.transport ??
      ((url, init) =>
        fetch(url, {
          ...init,
          signal: init.signal
            ? AbortSignal.any([init.signal, AbortSignal.timeout(20_000)])
            : AbortSignal.timeout(20_000),
        }));
    if (
      !Number.isFinite(this.budget) ||
      this.budget <= 0 ||
      this.budget > 1200
    ) {
      throw new RangeError(
        'Budget must be greater than 0 and no more than 1200.',
      );
    }
    if (!Number.isInteger(this.maxRetries) || this.maxRetries < 0) {
      throw new RangeError('maxRetries must be a non-negative integer.');
    }
  }

  private used(): number {
    const now = Date.now();
    this.charges = this.charges.filter(
      (charge) => charge.pending || now - charge.at < this.windowMs,
    );
    return this.charges.reduce((sum, charge) => sum + charge.weight, 0);
  }

  private async acquire(weight: number, signal?: AbortSignal): Promise<Charge> {
    if (weight > this.budget) {
      throw new RangeError(
        `Request needs a reservation of ${weight}; the budget is ${this.budget}.`,
      );
    }
    for (;;) {
      signal?.throwIfAborted();
      const used = this.used();
      const now = Date.now();
      if (now >= this.pausedUntil && used + weight <= this.budget) {
        const charge = { at: now, weight, pending: true };
        this.charges.push(charge);
        return charge;
      }
      const times = [this.pausedUntil];
      for (const charge of this.charges) {
        if (!charge.pending) times.push(charge.at + this.windowMs);
      }
      const next = Math.min(...times.filter((time) => time > now));
      const wait = Number.isFinite(next) ? Math.max(1, next - now) : 50;
      await sleep(wait, undefined, signal ? { signal } : undefined);
    }
  }

  private async attempt(
    url: string,
    init: CustomFetchRequestInit,
    weight: RequestWeight,
  ): Promise<CustomFetchResponse> {
    const previous = this.tail;
    let release = () => {};
    this.tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      const charge = await this.acquire(
        weight.base + weight.reservedExtra,
        init.signal,
      );
      let actual = weight.base;
      let received = false;
      try {
        this.requests++;
        const response = await this.transport(url, init);
        const text = await response.text();
        if (response.status >= 200 && response.status < 300 && weight.divisor) {
          let parsed: unknown;
          try {
            parsed = JSON.parse(text);
          } catch {
            parsed = undefined;
          }
          if (Array.isArray(parsed)) {
            actual += Math.floor(parsed.length / weight.divisor);
          } else {
            actual += weight.reservedExtra;
          }
        }
        received = response.status !== 429;
        if (response.status === 429) {
          received = true;
          let retryAfter = 0;
          response.headers.forEach((value, key) => {
            if (key.toLowerCase() === 'retry-after') {
              const seconds = Number(value);
              retryAfter = Number.isFinite(seconds)
                ? seconds * 1000
                : Math.max(0, Date.parse(value) - Date.now()) || 0;
            }
          });
          this.pausedUntil = Math.max(
            Date.now(),
            this.pausedUntil,
            Date.now() + retryAfter,
          );
        }
        return {
          status: response.status,
          statusText: response.statusText,
          headers: response.headers,
          text: async () => text,
        };
      } finally {
        // An interrupted request may still have consumed response weight.
        if (!received && weight.divisor)
          actual = weight.base + weight.reservedExtra;
        charge.weight = actual;
        charge.at = Date.now();
        charge.pending = false;
        this.totalWeight += actual;
        if (actual > weight.base + weight.reservedExtra) {
          console.warn('Response weight exceeded the reservation.');
        }
      }
    } finally {
      release();
    }
  }

  readonly fetch: CustomFetch = async (url, init) => {
    const weight = describeRequest(url, init);
    for (let attempt = 0; ; attempt++) {
      let response: CustomFetchResponse;
      try {
        response = await this.attempt(url, init, weight);
      } catch (error) {
        if (
          !weight.info ||
          init.signal?.aborted ||
          attempt >= this.maxRetries ||
          !isNetworkError(error)
        ) {
          throw error;
        }
        await this.backoff(attempt, init.signal);
        continue;
      }
      const retryable =
        response.status === 429 ||
        response.status === 502 ||
        response.status === 503 ||
        response.status === 504;
      if (!weight.info || !retryable || attempt >= this.maxRetries) {
        return response;
      }
      await this.backoff(attempt, init.signal);
    }
  };

  private async backoff(attempt: number, signal?: AbortSignal): Promise<void> {
    this.retries++;
    const delay =
      Math.min(this.retryDelayMs * 2 ** attempt, 8000) +
      Math.random() * this.retryDelayMs;
    this.pausedUntil = Math.max(this.pausedUntil, Date.now() + delay);
    if (signal?.aborted) signal.throwIfAborted();
  }

  stats() {
    return {
      requests: this.requests,
      retries: this.retries,
      totalWeight: this.totalWeight,
      currentWindowWeight: this.used(),
      budget: this.budget,
    };
  }
}

export class ReadCache<T> {
  private readonly entries = new Map<
    string,
    { promise: Promise<T>; expires: number }
  >();
  hits = 0;

  get(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
    const now = Date.now();
    for (const [k, entry] of this.entries) {
      if (entry.expires <= now) this.entries.delete(k);
    }
    const existing = this.entries.get(key);
    if (existing) {
      this.hits++;
      return existing.promise;
    }
    const entry = {
      promise: Promise.resolve().then(load),
      expires: Number.POSITIVE_INFINITY,
    };
    this.entries.set(key, entry);
    entry.promise.then(
      () => {
        entry.expires = Date.now() + ttlMs;
      },
      () => {
        if (this.entries.get(key) === entry) this.entries.delete(key);
      },
    );
    return entry.promise;
  }
}

export function createReader(testnet = false, options: LimiterOptions = {}) {
  const limiter = new WeightedLimiter(options);
  const client = new RestClient(
    { testnet, customFetchFn: limiter.fetch },
    { timeout: 180_000 },
  );
  const prices = new ReadCache<AllMidsResponse>();
  const books = new ReadCache<OrderBookResponse>();
  const candles = new ReadCache<Candle[]>();
  const funding = new ReadCache<FundingHistory[]>();

  return {
    client,
    limiter,
    prices: () => prices.get('all', 2000, () => client.getAllMids()),
    book: (coin: string) =>
      books.get(coin, 2000, () => client.getOrderBook({ coin })),
    candles: (params: GetCandlesRequest) =>
      candles.get(JSON.stringify(params), 60_000, () =>
        client.getCandles(params),
      ),
    funding: (coin: string, startTime: number, endTime: number) =>
      funding.get(JSON.stringify([coin, startTime, endTime]), 60_000, () =>
        client.getFundingHistory({ coin, startTime, endTime }),
      ),
    cacheHits: () => prices.hits + books.hits + candles.hits + funding.hits,
  };
}

export async function checkActionAllowance(
  client: RestClient,
  user: string,
  plannedActions: number,
) {
  const limit: UserRateLimit = await client.getUserRateLimit({ user });
  const remaining =
    limit.nRequestsCap - limit.nRequestsUsed + limit.nRequestsSurplus;
  return {
    user,
    remaining,
    plannedActions,
    sufficient: remaining >= plannedActions,
    cancellationCap: Math.min(
      limit.nRequestsCap + 100_000,
      limit.nRequestsCap * 2,
    ),
  };
}

export async function streamPrices(
  testnet: boolean,
  coins: string[],
  seconds: number,
): Promise<void> {
  const ws = new WebsocketClient({ testnet });
  const latest = new Map<string, string>();
  let streamError: unknown;
  ws.on('exception', (event) => {
    streamError = event;
  });
  ws.on('message', (event) => {
    if (event.channel === 'allMids') {
      for (const coin of coins) {
        const price = event.data.mids[coin];
        if (price !== undefined) latest.set(coin, price);
      }
    }
  });
  try {
    await ws.subscribe({ type: 'allMids' });
    await sleep(seconds * 1000);
    if (latest.size === 0) {
      if (streamError)
        throw new Error('Hyperliquid WebSocket returned no prices.');
      throw new Error(
        'No Hyperliquid price update arrived before the stream ended.',
      );
    }
    console.log({ source: 'WebSocket', prices: Object.fromEntries(latest) });
  } finally {
    ws.closeAll();
  }
}

async function main() {
  const args = process.argv.slice(2);
  const testnet = args.includes('--testnet');
  const rest = args.filter((arg) => arg !== '--testnet');
  const command = rest[0] ?? 'snapshot';
  const reader = createReader(testnet);
  const endTime = Date.now();

  if (command === 'snapshot') {
    const coins = (rest[1] ?? 'BTC,ETH,SOL').split(',').map((c) => c.trim());
    if (coins.length === 0 || coins.some((c) => !c)) {
      throw new Error('Supply a comma-separated list of coin names.');
    }
    const hour = Math.floor(endTime / HOUR) * HOUR;
    const calls = coins.map(async (coin) => {
      const [prices, book, bars, funding] = await Promise.all([
        reader.prices(),
        reader.book(coin),
        reader.candles({
          coin,
          interval: '1h',
          startTime: hour - 72 * HOUR,
          endTime: hour - 1,
        }),
        reader.funding(coin, hour - 24 * HOUR, hour),
      ]);
      return {
        coin,
        mid: prices[coin] ?? null,
        bid: book.levels[0][0]?.px ?? null,
        ask: book.levels[1][0]?.px ?? null,
        candles: bars.length,
        fundingRecords: funding.length,
      };
    });
    console.table(await Promise.all(calls));
    console.log({ ...reader.limiter.stats(), cacheHits: reader.cacheHits() });
  } else if (command === 'account') {
    const user = rest[1] ?? process.env.HYPERLIQUID_ACCOUNT_ADDRESS;
    const planned = Number(rest[2] ?? 1);
    if (!user || !/^0x[0-9a-fA-F]{40}$/.test(user)) {
      throw new Error(
        'Supply the trading account address: account 0x... [actions]',
      );
    }
    if (!Number.isInteger(planned) || planned < 1) {
      throw new Error('Planned actions must be a positive integer.');
    }
    console.log(await checkActionAllowance(reader.client, user, planned));
    console.log(reader.limiter.stats());
  } else if (command === 'stream') {
    const seconds = Number(rest[2] ?? 5);
    if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 300) {
      throw new Error('Stream duration must be between 1 and 300 seconds.');
    }
    await streamPrices(testnet, (rest[1] ?? 'BTC,ETH').split(','), seconds);
  } else {
    throw new Error(
      'Usage: hyperliquid-rate-limiter.mts [snapshot [coins]|account <address> [actions]|stream [coins] [seconds]] [--testnet]',
    );
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((error: unknown) => {
    if (error instanceof HyperliquidApiError) {
      console.error('Hyperliquid API error:', error.status, error.message);
    } else {
      console.error(error instanceof Error ? error.message : error);
    }
    process.exitCode = 1;
  });
}
