import { AsyncLocalStorage } from 'node:async_hooks';
import { createServer, type ServerResponse } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import {
  RestClient as HyperliquidClient,
  type AllMidsResponse,
  type CustomFetch,
  type CustomFetchRequestInit,
  type CustomFetchResponse,
  type GetOrderBookRequest,
  type OrderBookResponse,
} from '@siebly/hyperliquid-api';
import { MainClient as BinanceClient, type SpotOrderBookParams } from 'binance';
import {
  RestClientV5 as BybitClient,
  type GetOrderbookParamsV5,
} from 'bybit-api';
import { RestClient as OkxClient } from 'okx-api';
import { RestClientV2 as BitgetClient } from 'bitget-api';
import { SpotClient as KucoinClient } from 'kucoin-api';
import { RestClient as GateClient, type GetSpotOrderBookReq } from 'gateio-api';
import { CBAdvancedTradeClient as CoinbaseClient } from 'coinbase-api';
import {
  SpotClient as KrakenClient,
  type SpotGetOrderBookParams,
} from '@siebly/kraken-api';
import { SpotClient as HtxClient, type SpotGetDepthReq } from '@siebly/htx-api';

export const EXCHANGES = [
  'hyperliquid',
  'binance',
  'bybit',
  'okx',
  'bitget',
  'kucoin',
  'gateio',
  'coinbase',
  'kraken',
  'htx',
] as const;
export type Exchange = (typeof EXCHANGES)[number];

export interface Limits {
  maxUnits: number;
  windowMs: number;
  minIntervalMs: number;
}

// Application budgets for this program, not the exchanges' published limits.
export const DEFAULT_LIMITS: Record<Exchange, Limits> = {
  hyperliquid: { maxUnits: 600, windowMs: 60_000, minIntervalMs: 100 },
  binance: { maxUnits: 120, windowMs: 60_000, minIntervalMs: 250 },
  bybit: { maxUnits: 120, windowMs: 60_000, minIntervalMs: 250 },
  okx: { maxUnits: 120, windowMs: 60_000, minIntervalMs: 250 },
  bitget: { maxUnits: 120, windowMs: 60_000, minIntervalMs: 250 },
  kucoin: { maxUnits: 120, windowMs: 60_000, minIntervalMs: 250 },
  gateio: { maxUnits: 120, windowMs: 60_000, minIntervalMs: 250 },
  coinbase: { maxUnits: 120, windowMs: 60_000, minIntervalMs: 250 },
  kraken: { maxUnits: 60, windowMs: 60_000, minIntervalMs: 1000 },
  htx: { maxUnits: 120, windowMs: 60_000, minIntervalMs: 250 },
};

export interface LimiterOptions {
  exchanges?: Partial<Record<Exchange, Partial<Limits>>>;
  testnet?: boolean;
  cacheMs?: number;
  maxRetries?: number;
  retryDelayMs?: number;
  maxWaitMs?: number;
  maxQueue?: number;
  transport?: (
    exchange: Exchange,
    url: string,
    init: CustomFetchRequestInit,
  ) => Promise<CustomFetchResponse>;
}

export class LimiterError extends Error {
  readonly exchange: Exchange;
  readonly status: number | null;
  readonly retryAfterMs: number;
  constructor(
    exchange: Exchange,
    message: string,
    status: number | null = null,
    retryAfterMs = 0,
  ) {
    super(exchange + ': ' + message);
    this.name = 'LimiterError';
    this.exchange = exchange;
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

class InputError extends Error {}

function get(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null
    ? new Map<string, unknown>(Object.entries(value)).get(key)
    : undefined;
}

function numeric(value: string | undefined): number | null {
  if (value === undefined || value.trim() === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function retryAfter(
  value: string | undefined,
  now = Date.now(),
): number {
  if (!value) return 0;
  const seconds = numeric(value);
  if (seconds !== null) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - now) : 0;
}

function limitedBody(exchange: Exchange, body: unknown): string | null {
  const code = String(get(body, 'code') ?? '');
  switch (exchange) {
    case 'bybit':
      return get(body, 'retCode') === 10006 ? 'retCode 10006' : null;
    case 'okx':
      return code === '50011' ? 'code 50011' : null;
    case 'kucoin':
      return code === '429000' ? 'code 429000' : null;
    case 'bitget':
      return code === '429' ? 'code 429' : null;
    case 'gateio':
      return get(body, 'label') === 'TOO_MANY_REQUESTS'
        ? 'TOO_MANY_REQUESTS'
        : null;
    case 'kraken': {
      const errors = get(body, 'error');
      if (!Array.isArray(errors)) return null;
      const match = errors.find(
        (e: unknown) =>
          typeof e === 'string' &&
          (/^EAPI:Rate limit exceeded/i.test(e) ||
            /^EGeneral:Too many requests/i.test(e) ||
            /^EService: Throttled/i.test(e)),
      );
      return typeof match === 'string' ? match : null;
    }
    case 'htx':
      return code === '1006' ? 'code 1006' : null;
    default:
      return null;
  }
}

interface RequestInfo {
  weight: number;
}

function inspectRequest(
  exchange: Exchange,
  url: string,
  init: CustomFetchRequestInit,
): RequestInfo {
  if (exchange === 'hyperliquid') {
    if (
      init.method.toUpperCase() === 'POST' &&
      new URL(url).pathname.endsWith('/info')
    ) {
      const body: unknown = init.body ? JSON.parse(init.body) : undefined;
      const type = String(get(body, 'type') ?? '');
      const light = [
        'l2Book',
        'allMids',
        'clearinghouseState',
        'orderStatus',
        'spotClearinghouseState',
        'exchangeStatus',
      ];
      // Reserve weight for endpoints whose response increases the charge.
      if (light.includes(type)) return { weight: 2 };
      if (
        type === 'candleSnapshot' ||
        [
          'recentTrades',
          'historicalOrders',
          'userFills',
          'userFillsByTime',
          'fundingHistory',
          'userFunding',
          'userNonFundingLedgerUpdates',
          'twapHistory',
          'userTwapSliceFills',
          'userTwapSliceFillsByTime',
          'delegatorHistory',
          'delegatorRewards',
          'validatorStats',
        ].includes(type)
      )
        return { weight: 120 };
      return { weight: type === 'userRole' ? 60 : 20 };
    }
  } else if (init.method.toUpperCase() === 'GET') {
    return { weight: 1 };
  }
  throw new LimiterError(
    exchange,
    'only public market data and read-only info requests are allowed',
  );
}

const HEADER_NAMES = [
  'retry-after',
  'x-mbx-used-weight-1m',
  'x-bapi-limit',
  'x-bapi-limit-status',
  'x-bapi-limit-reset-timestamp',
  'gw-ratelimit-limit',
  'gw-ratelimit-remaining',
  'gw-ratelimit-reset',
  'x-gate-ratelimit-limit',
  'x-gate-ratelimit-requests-remain',
  'x-gate-ratelimit-reset-timestamp',
  'x-mbx-used-remain-limit',
];

interface Charge {
  at: number;
  weight: number;
}

export class ExchangeLimiter {
  readonly exchange: Exchange;
  readonly limits: Limits;
  private readonly options: {
    maxRetries: number;
    retryDelayMs: number;
    maxWaitMs: number;
    maxQueue: number;
  };
  private readonly transport: CustomFetch;
  private readonly controller: AbortController;
  private tail: Promise<void> = Promise.resolve();
  private charges: Charge[] = [];
  private nextStart = 0;
  private pausedUntil = 0;
  private pauseReason = '';
  private pauseBlocks = false;
  private pending = 0;
  private headers: Record<string, string> = {};
  private requests = 0;
  private retries = 0;
  private rateLimits = 0;
  private waitedMs = 0;

  constructor(
    exchange: Exchange,
    options: LimiterOptions,
    controller: AbortController,
  ) {
    this.exchange = exchange;
    this.limits = {
      ...DEFAULT_LIMITS[exchange],
      ...options.exchanges?.[exchange],
    };
    this.options = {
      maxRetries: options.maxRetries ?? 2,
      retryDelayMs: options.retryDelayMs ?? 500,
      maxWaitMs: options.maxWaitMs ?? 30_000,
      maxQueue: options.maxQueue ?? 100,
    };
    for (const [name, value] of Object.entries(this.limits)) {
      if (
        !Number.isFinite(value) ||
        value < 0 ||
        (name !== 'minIntervalMs' && value === 0)
      ) {
        throw new InputError('Invalid ' + exchange + ' limit: ' + name);
      }
    }
    const minimum = exchange === 'hyperliquid' ? 20 : 1;
    if (
      this.limits.maxUnits < minimum ||
      this.limits.windowMs > 3_600_000 ||
      this.limits.minIntervalMs > 60_000
    ) {
      throw new InputError(
        'Limits for ' + exchange + ' are outside the supported range',
      );
    }
    this.controller = controller;
    this.transport = async (url, init) => {
      const timeout = AbortSignal.timeout(15_000);
      const signal = init.signal
        ? AbortSignal.any([init.signal, timeout])
        : timeout;
      const response = options.transport
        ? await options.transport(exchange, url, { ...init, signal })
        : await fetch(url, { ...init, signal });
      const text = await response.text();
      return {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
        text: async () => text,
      };
    };
  }

  private current(): Charge[] {
    const now = Date.now();
    this.charges = this.charges.filter(
      (c) => now - c.at < this.limits.windowMs,
    );
    return this.charges;
  }

  private pause(ms: number, reason: string, block = false): void {
    const until = Date.now() + ms;
    if (until >= this.pausedUntil) {
      this.pausedUntil = until;
      this.pauseReason = reason;
      this.pauseBlocks =
        block || (this.pauseBlocks && Date.now() < this.pausedUntil);
    } else if (block) {
      this.pauseBlocks = true;
      this.pauseReason = reason;
    }
  }

  private async waitForSlot(
    weight: number,
    signal: AbortSignal,
  ): Promise<void> {
    for (;;) {
      signal.throwIfAborted();
      const now = Date.now();
      if (this.pausedUntil <= now) {
        this.pauseBlocks = false;
        this.pauseReason = '';
      }
      let ready = Math.max(now, this.nextStart, this.pausedUntil);
      const active = this.current();
      let used = active.reduce((sum, c) => sum + c.weight, 0);
      for (const c of active) {
        if (used + weight <= this.limits.maxUnits) break;
        used -= c.weight;
        ready = Math.max(ready, c.at + this.limits.windowMs);
      }
      if (ready <= now) return;
      const wait = ready - now;
      if (
        wait > this.options.maxWaitMs ||
        (this.pauseBlocks && this.pausedUntil > now)
      ) {
        throw new LimiterError(
          this.exchange,
          'queue paused' +
            (this.pauseReason ? ' after ' + this.pauseReason : '') +
            '; try again in ' +
            Math.ceil(wait / 1000) +
            ' seconds',
          null,
          wait,
        );
      }
      await sleep(Math.ceil(wait), undefined, { signal });
      this.waitedMs += Math.ceil(wait);
    }
  }

  readonly fetch: CustomFetch = async (url, init) => {
    const info = inspectRequest(this.exchange, url, init);
    if (info.weight > this.limits.maxUnits) {
      throw new LimiterError(
        this.exchange,
        'request weight exceeds the configured budget',
      );
    }
    const signal = init.signal
      ? AbortSignal.any([init.signal, this.controller.signal])
      : this.controller.signal;
    signal.throwIfAborted();
    if (this.pending >= this.options.maxQueue) {
      throw new LimiterError(this.exchange, 'request queue is full');
    }
    this.pending++;
    const previous = this.tail;
    let release = () => {};
    const own = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.tail = previous.then(() => own);

    const task = (async (): Promise<CustomFetchResponse> => {
      try {
        await previous;
        for (let attempt = 0; ; attempt++) {
          await this.waitForSlot(info.weight, signal);
          const started = Date.now();
          this.charges.push({ at: started, weight: info.weight });
          this.nextStart = started + this.limits.minIntervalMs;
          this.requests++;
          let response: CustomFetchResponse;
          try {
            response = await this.transport(url, { ...init, signal });
          } catch (error) {
            signal.throwIfAborted();
            if (attempt >= this.options.maxRetries) {
              throw new LimiterError(
                this.exchange,
                'network request failed: ' + errorMessage(error),
              );
            }
            this.retries++;
            this.pause(this.backoff(attempt), 'network error');
            continue;
          }
          const text = await response.text();
          const headers: Record<string, string> = {};
          response.headers.forEach((value, key) => {
            const name = key.toLowerCase();
            if (HEADER_NAMES.includes(name)) headers[name] = value;
          });
          this.headers = headers;
          let body: unknown;
          try {
            body = JSON.parse(text);
          } catch {
            body = undefined;
          }

          const status = response.status;
          const binanceBan = this.exchange === 'binance' && status === 418;
          const bybitBan =
            this.exchange === 'bybit' &&
            status === 403 &&
            /access too frequent/i.test(text);
          if (binanceBan || bybitBan) {
            this.rateLimits++;
            const delay = Math.max(
              retryAfter(headers['retry-after']),
              bybitBan ? 600_000 : headers['retry-after'] ? 0 : 120_000,
            );
            this.pause(delay, 'HTTP ' + status, true);
            throw new LimiterError(
              this.exchange,
              'HTTP ' + status + '; requests stopped',
              status,
              delay,
            );
          }

          const bodyLimit = limitedBody(this.exchange, body);
          const limited = status === 429 || bodyLimit !== null;
          if (limited) this.rateLimits++;
          const retryable =
            limited || status === 502 || status === 503 || status === 504;
          if (!retryable) {
            this.observe(headers);
            return response;
          }

          const reason = bodyLimit ?? 'HTTP ' + status;
          let serverDelay = retryAfter(headers['retry-after']);
          if (limited && this.exchange === 'kucoin') {
            serverDelay = Math.max(
              serverDelay,
              numeric(headers['gw-ratelimit-reset']) ?? 0,
            );
          }
          if (limited && this.exchange === 'bybit') {
            const reset = numeric(headers['x-bapi-limit-reset-timestamp']);
            if (reset !== null)
              serverDelay = Math.max(serverDelay, reset - Date.now());
          }
          if (limited && this.exchange === 'gateio') {
            const reset = numeric(headers['x-gate-ratelimit-reset-timestamp']);
            if (reset !== null)
              serverDelay = Math.max(
                serverDelay,
                (reset + 1) * 1000 - Date.now(),
              );
          }
          const delay = Math.max(serverDelay, this.backoff(attempt));
          if (
            attempt >= this.options.maxRetries ||
            serverDelay > this.options.maxWaitMs
          ) {
            this.pause(
              serverDelay > 0 ? serverDelay : delay,
              reason,
              serverDelay > this.options.maxWaitMs,
            );
            throw new LimiterError(
              this.exchange,
              reason + '; retry limit reached or wait too long',
              status,
              delay,
            );
          }
          this.retries++;
          this.pause(delay, reason);
        }
      } catch (error) {
        const context = requestContext.getStore();
        if (context) context.error = error;
        throw error;
      } finally {
        this.pending--;
        release();
      }
    })();

    // Return promptly to a cancelled caller; the queued task sees the same abort.
    return new Promise<CustomFetchResponse>((resolve, reject) => {
      const abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      task
        .then(resolve, reject)
        .finally(() => signal.removeEventListener('abort', abort));
      if (signal.aborted) abort();
    });
  };

  private backoff(attempt: number): number {
    const base = Math.min(this.options.retryDelayMs * 2 ** attempt, 8000);
    return (
      base +
      Math.floor(Math.random() * Math.min(base, this.options.retryDelayMs))
    );
  }

  private observe(headers: Record<string, string>): void {
    const now = Date.now();
    switch (this.exchange) {
      case 'binance': {
        const used = numeric(headers['x-mbx-used-weight-1m']);
        if (used !== null && used >= 4800) {
          this.pause(60_000 - (now % 60_000), 'Binance request weight');
        }
        break;
      }
      case 'kucoin': {
        const left = numeric(headers['gw-ratelimit-remaining']);
        const reset = numeric(headers['gw-ratelimit-reset']);
        if (left !== null && left <= 100 && reset !== null && reset > 0) {
          this.pause(reset, 'KuCoin remaining allowance');
        }
        break;
      }
      case 'gateio': {
        const left = numeric(headers['x-gate-ratelimit-requests-remain']);
        const reset = numeric(headers['x-gate-ratelimit-reset-timestamp']);
        if (left !== null && left <= 10 && reset !== null) {
          this.pause(
            Math.max(0, (reset + 1) * 1000 - now),
            'Gate.io remaining allowance',
          );
        }
        break;
      }
      case 'bybit': {
        const left = numeric(headers['x-bapi-limit-status']);
        const reset = numeric(headers['x-bapi-limit-reset-timestamp']);
        if (left === 0 && reset !== null) {
          this.pause(Math.max(0, reset - now), 'Bybit remaining allowance');
        }
        break;
      }
      case 'bitget': {
        if (numeric(headers['x-mbx-used-remain-limit']) === 0) {
          this.pause(2000, 'Bitget remaining allowance');
        }
        break;
      }
    }
  }

  stats() {
    return {
      requests: this.requests,
      retries: this.retries,
      rateLimits: this.rateLimits,
      queuedOrActive: this.pending,
      usedUnits: this.current().reduce((sum, c) => sum + c.weight, 0),
      ...this.limits,
      waitedMs: this.waitedMs,
      cooldownMs: Math.max(0, this.pausedUntil - Date.now()),
      headers: { ...this.headers },
    };
  }
}

const requestContext = new AsyncLocalStorage<{ error?: unknown }>();

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === 'object' && error !== null) {
    for (const key of ['retMsg', 'msg', 'message', 'label']) {
      const value = get(error, key);
      if (typeof value === 'string' && value) return value;
    }
  }
  return typeof error === 'string' ? error : 'Exchange request failed';
}

export interface Quote {
  exchange: Exchange;
  symbol: string;
  quote: 'USD' | 'USDC' | 'USDT';
  market: 'spot' | 'perpetual';
  bid: number;
  ask: number;
  receivedAt: string;
}

export interface QuoteResult {
  exchange: Exchange;
  asset: string;
  source: 'network' | 'cache' | 'shared';
  data: Quote | null;
  error: string | null;
}

export function parseAssets(input: string): string[] {
  const assets = [
    ...new Set(input.split(',').map((s) => s.trim().toUpperCase())),
  ];
  if (assets.length > 10 || assets.some((s) => !/^[A-Z0-9]{1,20}$/.test(s))) {
    throw new InputError(
      'Use between 1 and 10 comma-separated asset symbols, such as BTC,ETH',
    );
  }
  return assets;
}

export function parseExchanges(input?: string): Exchange[] {
  if (input === undefined) return [...EXCHANGES];
  return [
    ...new Set(
      input.split(',').map((s) => {
        const value = s.trim().toLowerCase();
        const found = EXCHANGES.find((e) => e === value);
        if (!found) throw new InputError('Unknown exchange: ' + s);
        return found;
      }),
    ),
  ];
}

type Level = readonly (string | number)[];
interface Raw {
  symbol: string;
  bid: string | number | undefined;
  ask: string | number | undefined;
}

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined)
    throw new Error('No order book returned');
  return value;
}

function pair(
  symbol: string,
  bids: readonly Level[] | undefined,
  asks: readonly Level[] | undefined,
): Raw {
  return { symbol, bid: bids?.[0]?.[0], ask: asks?.[0]?.[0] };
}

export function createRateLimitedReader(options: LimiterOptions = {}) {
  const cacheMs = options.cacheMs ?? 5000;
  for (const [name, value, min] of [
    ['cacheMs', cacheMs, 0],
    ['maxRetries', options.maxRetries ?? 2, 0],
    ['retryDelayMs', options.retryDelayMs ?? 500, 0],
    ['maxWaitMs', options.maxWaitMs ?? 30_000, 0],
    ['maxQueue', options.maxQueue ?? 100, 1],
  ] as const) {
    if (!Number.isInteger(value) || value < min || value > 3_600_000) {
      throw new InputError('Invalid option: ' + name);
    }
  }
  if ((options.maxRetries ?? 2) > 5)
    throw new InputError('maxRetries must be at most 5');

  const controller = new AbortController();
  const limiters = Object.fromEntries(
    EXCHANGES.map((e) => [e, new ExchangeLimiter(e, options, controller)]),
  ) as Record<Exchange, ExchangeLimiter>;
  const common = (e: Exchange) => ({ customFetchFn: limiters[e].fetch });
  const clients = {
    hyperliquid: new HyperliquidClient(
      { ...common('hyperliquid'), testnet: options.testnet ?? false },
      { timeout: 180_000 },
    ),
    binance: new BinanceClient({
      ...common('binance'),
      parseExceptions: false,
    }),
    bybit: new BybitClient({ ...common('bybit'), throwExceptions: true }),
    okx: new OkxClient(common('okx')),
    bitget: new BitgetClient(common('bitget')),
    kucoin: new KucoinClient(common('kucoin')),
    gateio: new GateClient(common('gateio')),
    coinbase: new CoinbaseClient(common('coinbase')),
    kraken: new KrakenClient(common('kraken')),
    htx: new HtxClient(common('htx')),
  };

  async function readBook(exchange: Exchange, asset: string): Promise<Raw> {
    switch (exchange) {
      case 'hyperliquid': {
        const params: GetOrderBookRequest = { coin: asset };
        const book: OrderBookResponse = required(
          await clients.hyperliquid.getOrderBook(params),
        );
        const [bids, asks] = book.levels;
        return { symbol: book.coin, bid: bids[0]?.px, ask: asks[0]?.px };
      }
      case 'binance': {
        const symbol = asset + 'USDT';
        const params: SpotOrderBookParams = { symbol, limit: 5 };
        const b = await clients.binance.getOrderBook(params);
        return pair(symbol, b.bids, b.asks);
      }
      case 'bybit': {
        const symbol = asset + 'USDT';
        const params: GetOrderbookParamsV5 = {
          category: 'spot',
          symbol,
          limit: 1,
        };
        const r = await clients.bybit.getOrderbook(params);
        if (r.retCode !== 0) throw new Error(r.retMsg);
        return pair(symbol, r.result.b, r.result.a);
      }
      case 'okx': {
        const symbol = asset + '-USDT';
        const [b] = await clients.okx.getOrderBook({ instId: symbol, sz: '1' });
        const book = required(b);
        return pair(symbol, book.bids, book.asks);
      }
      case 'bitget': {
        const symbol = asset + 'USDT';
        const r = await clients.bitget.getSpotOrderBookDepth({
          symbol,
          type: 'step0',
          limit: '5',
        });
        if (r.code !== '00000') throw new Error(r.msg);
        return pair(symbol, r.data?.bids, r.data?.asks);
      }
      case 'kucoin': {
        const symbol = asset + '-USDT';
        const r = await clients.kucoin.getOrderBookLevel100({ symbol });
        if (r.code !== '200000') throw new Error('KuCoin code ' + r.code);
        return pair(symbol, r.data?.bids, r.data?.asks);
      }
      case 'gateio': {
        const symbol = asset + '_USDT';
        const params: GetSpotOrderBookReq = { currency_pair: symbol, limit: 5 };
        const b = await clients.gateio.getSpotOrderBook(params);
        return pair(symbol, b.bids, b.asks);
      }
      case 'coinbase': {
        const symbol = asset + '-USD';
        const r = await clients.coinbase.getPublicProductBook({
          product_id: symbol,
          limit: 1,
        });
        return {
          symbol,
          bid: r.pricebook.bids?.[0]?.price,
          ask: r.pricebook.asks?.[0]?.price,
        };
      }
      case 'kraken': {
        const symbol =
          (asset === 'BTC' ? 'XBT' : asset === 'DOGE' ? 'XDG' : asset) + 'USD';
        const params: SpotGetOrderBookParams = { pair: symbol, count: 5 };
        const r = await clients.kraken.getOrderBook(params);
        if (r.error?.length) throw new Error(r.error.join('; '));
        const [entry] = Object.entries(r.result ?? {});
        const [name, b] = required(entry);
        return pair(name, b.bids, b.asks);
      }
      case 'htx': {
        const symbol = asset.toLowerCase() + 'usdt';
        const params: SpotGetDepthReq = { symbol, type: 'step0', depth: 5 };
        const r = await clients.htx.getMarketDepth(params);
        if (r.status !== 'ok') throw new Error('HTX status ' + r.status);
        return pair(symbol, r.tick?.bids, r.tick?.asks);
      }
    }
  }

  const cache = new Map<string, { data: Quote; expires: number }>();
  const pending = new Map<string, Promise<Quote>>();
  let cacheHits = 0;
  let sharedRequests = 0;

  async function quote(
    exchange: Exchange,
    input: string,
  ): Promise<QuoteResult> {
    const asset = parseAssets(input)[0] as string;
    if (parseAssets(input).length !== 1)
      throw new InputError('quote() accepts one asset');
    controller.signal.throwIfAborted();
    const key = exchange + ':' + asset;
    const cached = cache.get(key);
    if (cached && cached.expires > Date.now()) {
      cacheHits++;
      return {
        exchange,
        asset,
        source: 'cache',
        data: { ...cached.data },
        error: null,
      };
    }
    cache.delete(key);
    let task = pending.get(key);
    let source: QuoteResult['source'] = 'shared';
    if (task) {
      sharedRequests++;
    } else {
      source = 'network';
      if (pending.size >= 1000) {
        return {
          exchange,
          asset,
          source,
          data: null,
          error: 'Too many pending quotes',
        };
      }
      const context: { error?: unknown } = {};
      task = requestContext
        .run(context, async () => {
          try {
            const raw = await readBook(exchange, asset);
            const bid = Number(raw.bid);
            const ask = Number(raw.ask);
            if (
              raw.bid === undefined ||
              raw.ask === undefined ||
              !Number.isFinite(bid) ||
              !Number.isFinite(ask) ||
              bid <= 0 ||
              ask <= 0
            ) {
              throw new Error('No usable bid or ask for ' + asset);
            }
            const data: Quote = {
              exchange,
              symbol: raw.symbol,
              quote:
                exchange === 'hyperliquid'
                  ? 'USDC'
                  : exchange === 'coinbase' || exchange === 'kraken'
                    ? 'USD'
                    : 'USDT',
              market: exchange === 'hyperliquid' ? 'perpetual' : 'spot',
              bid,
              ask,
              receivedAt: new Date().toISOString(),
            };
            if (cacheMs > 0) {
              cache.delete(key);
              if (cache.size >= 500) {
                const oldest = cache.keys().next().value;
                if (oldest !== undefined) cache.delete(oldest);
              }
              cache.set(key, { data, expires: Date.now() + cacheMs });
            }
            return data;
          } catch (error) {
            throw context.error ?? error;
          }
        })
        .finally(() => pending.delete(key));
      pending.set(key, task);
    }
    try {
      return {
        exchange,
        asset,
        source,
        data: { ...(await task) },
        error: null,
      };
    } catch (error) {
      return {
        exchange,
        asset,
        source,
        data: null,
        error: errorMessage(error),
      };
    }
  }

  let midsPending: Promise<AllMidsResponse> | undefined;
  let midsCached: { data: AllMidsResponse; expires: number } | undefined;

  async function hyperliquidMids(): Promise<AllMidsResponse> {
    controller.signal.throwIfAborted();
    if (midsCached && midsCached.expires > Date.now())
      return { ...midsCached.data };
    if (!midsPending) {
      const context: { error?: unknown } = {};
      midsPending = requestContext
        .run(context, async () => {
          try {
            const data: AllMidsResponse =
              await clients.hyperliquid.getAllMids();
            midsCached = { data, expires: Date.now() + cacheMs };
            return data;
          } catch (error) {
            throw context.error ?? error;
          }
        })
        .finally(() => {
          midsPending = undefined;
        });
    }
    return { ...(await midsPending) };
  }

  async function quotes(
    assets: string[],
    exchanges: Exchange[] = [...EXCHANGES],
  ): Promise<QuoteResult[]> {
    const selected = parseAssets(assets.join(','));
    const names = parseExchanges(exchanges.join(','));
    const perExchange = await Promise.all(
      names.map((exchange) =>
        Promise.all(selected.map((asset) => quote(exchange, asset))),
      ),
    );
    return perExchange.flat();
  }

  return {
    clients,
    limiters,
    quote,
    quotes,
    hyperliquidMids,
    stats(exchanges: Exchange[] = [...EXCHANGES]) {
      return {
        cacheHits,
        sharedRequests,
        exchanges: Object.fromEntries(
          exchanges.map((e) => [e, limiters[e].stats()]),
        ),
      };
    },
    close() {
      controller.abort(new Error('Reader closed'));
      cache.clear();
      midsCached = undefined;
    },
  };
}

function integer(
  value: string | undefined,
  fallback: number,
  min: number,
  max: number,
  name: string,
): number {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isInteger(n) || n < min || n > max) {
    throw new InputError(
      '--' + name + ' must be an integer from ' + min + ' to ' + max,
    );
  }
  return n;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const positional: string[] = [];
  const flags = new Map<string, string>();
  const allowed = new Set([
    'exchanges',
    'repeat',
    'cache',
    'rounds',
    'interval',
    'port',
    'min-interval',
  ]);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    if (arg === '--testnet') {
      flags.set('testnet', 'true');
    } else if (arg.startsWith('--')) {
      const name = arg.slice(2);
      const value = args[++i];
      if (!allowed.has(name) || value === undefined || value.startsWith('--')) {
        throw new InputError('Invalid option: ' + arg);
      }
      flags.set(name, value);
    } else {
      positional.push(arg);
    }
  }
  if (positional.length > 2) throw new InputError('Too many arguments');
  const command = positional[0] ?? 'quotes';
  if (!['quotes', 'poll', 'mids', 'serve'].includes(command)) {
    throw new InputError('Use quotes, poll, mids or serve');
  }
  const assets = parseAssets(positional[1] ?? 'BTC,ETH');
  const testnet = flags.has('testnet');
  const exchanges = parseExchanges(
    flags.get('exchanges') ??
      (testnet || command === 'mids' ? 'hyperliquid' : undefined),
  );
  if (testnet && exchanges.some((e) => e !== 'hyperliquid')) {
    throw new InputError('--testnet supports only Hyperliquid');
  }
  const interval = flags.get('min-interval');
  const overrides: LimiterOptions['exchanges'] = {};
  if (interval !== undefined) {
    const minIntervalMs = integer(interval, 0, 0, 60_000, 'min-interval');
    for (const e of EXCHANGES) overrides[e] = { minIntervalMs };
  }
  const reader = createRateLimitedReader({
    testnet,
    cacheMs: integer(flags.get('cache'), 5000, 0, 60_000, 'cache'),
    exchanges: overrides,
  });

  const stop = new AbortController();
  const shutdown = () => {
    stop.abort();
    reader.close();
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);

  try {
    if (command === 'serve') {
      const port = integer(flags.get('port'), 8080, 1, 65_535, 'port');
      const send = (res: ServerResponse, status: number, data: unknown) => {
        res.writeHead(status, {
          'content-type': 'application/json; charset=utf-8',
        });
        res.end(JSON.stringify(data));
      };
      const server = createServer(async (req, res) => {
        try {
          if (req.method !== 'GET') return send(res, 405, { error: 'Use GET' });
          const url = new URL(req.url ?? '/', 'http://localhost');
          if (url.pathname === '/stats')
            return send(res, 200, reader.stats(exchanges));
          if (url.pathname !== '/quotes')
            return send(res, 404, { error: 'Not found' });
          const requested = parseExchanges(
            url.searchParams.get('exchanges') ?? exchanges.join(','),
          );
          if (requested.some((e) => !exchanges.includes(e))) {
            throw new InputError('Exchange is not enabled on this server');
          }
          const result = await reader.quotes(
            parseAssets(url.searchParams.get('assets') ?? assets.join(',')),
            requested,
          );
          const failed = result.filter((r) => r.error !== null).length;
          send(res, failed === result.length ? 503 : 200, { quotes: result });
        } catch (error) {
          send(res, error instanceof InputError ? 400 : 500, {
            error: errorMessage(error),
          });
        }
      });
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => resolve());
      });
      console.log('Listening on http://127.0.0.1:' + port + '/quotes');
      if (!stop.signal.aborted) {
        await new Promise<void>((resolve) =>
          stop.signal.addEventListener('abort', () => resolve(), {
            once: true,
          }),
        );
      }
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      return;
    }
    if (command === 'mids') {
      const mids = await reader.hyperliquidMids();
      console.log(
        JSON.stringify(
          {
            prices: Object.fromEntries(assets.map((a) => [a, mids[a] ?? null])),
            stats: reader.stats(['hyperliquid']),
          },
          null,
          2,
        ),
      );
      if (assets.some((a) => mids[a] === undefined)) process.exitCode = 1;
      return;
    }

    const rounds =
      command === 'poll'
        ? integer(flags.get('rounds'), 3, 1, 100, 'rounds')
        : 1;
    const repeat =
      command === 'quotes'
        ? integer(flags.get('repeat'), 1, 1, 20, 'repeat')
        : 1;
    const waitSeconds = integer(flags.get('interval'), 10, 1, 3600, 'interval');
    for (let round = 0; round < rounds; round++) {
      const batches = await Promise.all(
        Array.from({ length: repeat }, () => reader.quotes(assets, exchanges)),
      );
      const results = batches.flat();
      console.log(JSON.stringify({ round: round + 1, quotes: results }));
      if (results.some((r) => r.error !== null)) process.exitCode = 1;
      if (command === 'poll' && round + 1 < rounds) {
        await sleep(waitSeconds * 1000, undefined, { signal: stop.signal });
      }
    }
    console.log(JSON.stringify({ stats: reader.stats(exchanges) }, null, 2));
  } catch (error) {
    if (!stop.signal.aborted) throw error;
  } finally {
    process.removeListener('SIGINT', shutdown);
    process.removeListener('SIGTERM', shutdown);
    reader.close();
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((error: unknown) => {
    console.error(errorMessage(error));
    process.exitCode = 1;
  });
}
