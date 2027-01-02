import { readFile, rename, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  HyperliquidApiError,
  RestClient,
  WebsocketAPIClient,
  WebsocketClient,
  type CustomFetch,
  type CustomFetchRequestInit,
  type CustomFetchResponse,
  type OrderBookResponse,
  type WebsocketMessageEvent,
} from '@siebly/hyperliquid-api';

interface RecordedRequest {
  request: string;
  status: number;
  statusText: string;
  body: string;
}

export interface Recording {
  version: 1;
  testnet: boolean;
  recordedAt: string;
  coins: string[];
  entries: RecordedRequest[];
}

export interface RequestMetric {
  type: string;
  status: number | null;
  durationMs: number;
}

function infoType(url: string, init: CustomFetchRequestInit): string {
  if (!new URL(url).pathname.endsWith('/info')) {
    throw new Error(
      'This read-only program only sends Hyperliquid info requests.',
    );
  }
  const body: unknown = init.body ? JSON.parse(init.body) : undefined;
  if (
    typeof body !== 'object' ||
    body === null ||
    !('type' in body) ||
    typeof body.type !== 'string'
  ) {
    throw new Error('The request has no info type.');
  }
  return body.type;
}

export class RestMonitor {
  readonly metrics: RequestMetric[] = [];
  readonly entries: RecordedRequest[] = [];

  constructor(
    private readonly record = false,
    private readonly transport: CustomFetch = (url, init) => fetch(url, init),
  ) {}

  readonly fetch: CustomFetch = async (url, init) => {
    const type = infoType(url, init);
    const started = performance.now();
    let status: number | null = null;
    try {
      const response = await this.transport(url, init);
      status = response.status;
      const body = await response.text();
      if (this.record && status >= 200 && status < 300) {
        this.entries.push({
          request: init.body ?? '',
          status,
          statusText: response.statusText,
          body,
        });
      }
      return {
        status,
        statusText: response.statusText,
        headers: response.headers,
        text: async () => body,
      };
    } finally {
      this.metrics.push({
        type,
        status,
        durationMs: Math.round(performance.now() - started),
      });
      if (this.metrics.length > 500) this.metrics.shift();
    }
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export async function loadRecording(file: string): Promise<Recording> {
  const data: unknown = JSON.parse(await readFile(file, 'utf8'));
  if (
    !isRecord(data) ||
    data.version !== 1 ||
    typeof data.testnet !== 'boolean' ||
    typeof data.recordedAt !== 'string' ||
    !Array.isArray(data.coins) ||
    !data.coins.every((coin): coin is string => typeof coin === 'string') ||
    !Array.isArray(data.entries)
  ) {
    throw new Error('Invalid Hyperliquid recording.');
  }
  const entries: RecordedRequest[] = [];
  const rawEntries: unknown[] = data.entries;
  for (const entry of rawEntries) {
    if (
      !isRecord(entry) ||
      typeof entry.request !== 'string' ||
      typeof entry.status !== 'number' ||
      typeof entry.statusText !== 'string' ||
      typeof entry.body !== 'string'
    ) {
      throw new Error('Invalid entry in the Hyperliquid recording.');
    }
    entries.push({
      request: entry.request,
      status: entry.status,
      statusText: entry.statusText,
      body: entry.body,
    });
  }
  return {
    version: 1,
    testnet: data.testnet,
    recordedAt: data.recordedAt,
    coins: data.coins,
    entries,
  };
}

export function replayClient(recording: Recording): RestClient {
  const entries = new Map(
    recording.entries.map((entry) => [entry.request, entry]),
  );
  return new RestClient({
    testnet: recording.testnet,
    customFetchFn: async (url, init): Promise<CustomFetchResponse> => {
      infoType(url, init);
      const entry = entries.get(init.body ?? '');
      if (!entry) {
        throw new Error(
          'No recorded response for ' + (init.body ?? 'this request'),
        );
      }
      return new Response(entry.body, {
        status: entry.status,
        statusText: entry.statusText,
        headers: { 'content-type': 'application/json' },
      });
    },
  });
}

export interface MarketRow {
  coin: string;
  mid: string | null;
  bid: string | null;
  ask: string | null;
  spread: number | null;
  bidSize: string | null;
  askSize: string | null;
}

export async function readSnapshot(client: RestClient, coins: string[]) {
  const [mids, meta, status] = await Promise.all([
    client.getAllMids(),
    client.getPerpMetadata(),
    client.getExchangeStatus(),
  ]);
  const markets: MarketRow[] = [];
  for (const coin of coins) {
    const book = await client.getOrderBook({ coin });
    markets.push(marketRow(coin, mids[coin] ?? null, book));
  }
  return {
    perpetualMarkets: meta.universe.length,
    exchangeTime: new Date(status.time).toISOString(),
    exchangeStatuses: status.specialStatuses,
    markets,
  };
}

function marketRow(
  coin: string,
  mid: string | null,
  book: OrderBookResponse,
): MarketRow {
  const bid = book.levels[0][0];
  const ask = book.levels[1][0];
  return {
    coin,
    mid,
    bid: bid?.px ?? null,
    ask: ask?.px ?? null,
    spread:
      bid && ask
        ? Number((Number(ask.px) - Number(bid.px)).toPrecision(10))
        : null,
    bidSize: bid?.sz ?? null,
    askSize: ask?.sz ?? null,
  };
}

export interface SessionOptions {
  testnet?: boolean;
  monitor?: RestMonitor;
  connectionTimeout?: number;
}

export interface PriceUpdate {
  coin: string;
  price: string;
  source: 'rest' | 'websocket';
  receivedAt: number;
}

type PriceListener = (update: PriceUpdate) => void;

export class HyperliquidSession {
  readonly rest: RestClient;
  readonly requests: WebsocketAPIClient;
  readonly streams: WebsocketClient;
  readonly monitor: RestMonitor;
  readonly errors: string[] = [];
  private readonly latest = new Map<string, PriceUpdate>();
  private readonly listeners = new Map<string, Set<PriceListener>>();
  private subscriptionQueue: Promise<void> = Promise.resolve();
  private subscribed = false;
  private closed = false;
  private websocketPausedUntil = 0;
  private fallbacks = 0;
  private reconnects = 0;

  constructor(options: SessionOptions = {}) {
    const testnet = options.testnet ?? false;
    this.monitor = options.monitor ?? new RestMonitor();
    const connectionTimeout = options.connectionTimeout ?? 5_000;
    this.rest = new RestClient(
      { testnet, customFetchFn: this.monitor.fetch },
      { timeout: 10_000 },
    );
    this.requests = new WebsocketAPIClient({
      testnet,
      connectionTimeout,
      requestTimeoutMs: 5_000,
      requestOptions: { customFetchFn: this.monitor.fetch },
    });
    this.streams = new WebsocketClient({
      testnet,
      connectionTimeout,
      requestTimeoutMs: 5_000,
      requestOptions: { customFetchFn: this.monitor.fetch },
    });
    for (const client of [this.requests, this.streams]) {
      client.on('exception', (event) =>
        this.report(String(event.data ?? 'WebSocket connection error')),
      );
      client.on('reconnecting', () => {
        this.reconnects++;
      });
    }
    this.streams.on('message', (event: WebsocketMessageEvent) => {
      if (this.closed || event.channel !== 'allMids' || event.data.dex) return;
      this.publish(event.data.mids, 'websocket');
    });
    this.streams.on('reconnecting', () => {
      this.lastStreamAt = 0;
    });
  }

  private lastStreamAt = 0;

  private report(message: string): void {
    if (this.closed) return;
    this.errors.push(message);
    if (this.errors.length > 20) this.errors.shift();
    console.error('Hyperliquid client:', message);
  }

  private assertOpen(): void {
    if (this.closed) throw new Error('The Hyperliquid session is closed.');
  }

  private async readWithFallback<T>(
    query: (client: RestClient) => Promise<T>,
  ): Promise<{ data: T; source: 'rest' | 'websocket' }> {
    this.assertOpen();
    if (Date.now() >= this.websocketPausedUntil) {
      try {
        const data = await query(this.requests);
        return { data, source: 'websocket' };
      } catch (error) {
        this.assertOpen();
        if (error instanceof RangeError) throw error;
        if (
          error instanceof HyperliquidApiError &&
          (error.status === 429 || error.exchangeCode !== undefined)
        ) {
          throw error;
        }
        this.websocketPausedUntil = Date.now() + 10_000;
        console.error(
          'WebSocket read failed; using REST for 10 seconds:',
          error instanceof Error ? error.message : String(error),
        );
      }
    }
    this.fallbacks++;
    return { data: await query(this.rest), source: 'rest' };
  }

  async books(coins: string[], concurrency = 3) {
    this.assertOpen();
    if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 10) {
      throw new Error('Concurrency must be an integer from 1 to 10.');
    }
    const mids = await this.readWithFallback((client) => client.getAllMids());
    type BookResult =
      | ({ ok: true; source: 'rest' | 'websocket' } & MarketRow)
      | { ok: false; coin: string; error: string };
    const results: BookResult[] = new Array<BookResult>(coins.length);
    let next = 0;
    const worker = async () => {
      while (next < coins.length) {
        const index = next++;
        const coin = coins[index];
        if (coin === undefined) continue;
        try {
          const mid = mids.data[coin];
          if (mid === undefined)
            throw new RangeError('Unknown perpetual market: ' + coin);
          const book = await this.readWithFallback((client) =>
            client.getOrderBook({ coin }),
          );
          results[index] = {
            ok: true,
            source: book.source,
            ...marketRow(coin, mid, book.data),
          };
        } catch (error) {
          results[index] = {
            ok: false,
            coin,
            error: error instanceof Error ? error.message : String(error),
          };
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(concurrency, coins.length) }, () =>
        worker(),
      ),
    );
    return results;
  }

  async benchmark(rounds = 3) {
    this.assertOpen();
    if (!Number.isInteger(rounds) || rounds < 1 || rounds > 10) {
      throw new Error('Rounds must be an integer from 1 to 10.');
    }
    const samples: { rest: number[]; websocket: number[] } = {
      rest: [],
      websocket: [],
    };
    for (let round = 0; round < rounds; round++) {
      let start = performance.now();
      await this.rest.getAllMids();
      samples.rest.push(Math.round(performance.now() - start));
      start = performance.now();
      await this.requests.getAllMids();
      samples.websocket.push(Math.round(performance.now() - start));
    }
    return [
      { client: 'RestClient', ...summarise(samples.rest) },
      { client: 'WebsocketAPIClient', ...summarise(samples.websocket) },
    ];
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    const result = this.subscriptionQueue.then(task);
    this.subscriptionQueue = result.catch(() => undefined);
    return result;
  }

  private publish(
    mids: Record<string, string>,
    source: PriceUpdate['source'],
  ): void {
    const receivedAt = Date.now();
    if (source === 'websocket') this.lastStreamAt = receivedAt;
    for (const [coin, listeners] of this.listeners) {
      const price = mids[coin];
      if (price === undefined) continue;
      const update: PriceUpdate = { coin, price, source, receivedAt };
      this.latest.set(coin, update);
      for (const listener of listeners) {
        try {
          listener(update);
        } catch (error) {
          this.report(error instanceof Error ? error.message : String(error));
        }
      }
    }
  }

  watchPrice(
    coin: string,
    listener: PriceListener,
  ): Promise<() => Promise<void>> {
    let unsubscribe = async () => {};
    const task = this.enqueue(async () => {
      this.assertOpen();
      if (!this.subscribed) {
        await this.streams.subscribe({ type: 'allMids' });
        this.subscribed = true;
      }
      this.assertOpen();
      let set = this.listeners.get(coin);
      if (!set) {
        set = new Set();
        this.listeners.set(coin, set);
      }
      // Each subscription gets its own function, even if callers reuse a listener.
      const wrapped: PriceListener = (update) => listener(update);
      set.add(wrapped);
      const cached = this.latest.get(coin);
      if (cached && Date.now() - cached.receivedAt < 5_000) wrapped(cached);
      let active = true;
      unsubscribe = () =>
        this.enqueue(async () => {
          if (!active) return;
          active = false;
          const current = this.listeners.get(coin);
          current?.delete(wrapped);
          if (current?.size === 0) {
            this.listeners.delete(coin);
            this.latest.delete(coin);
          }
          if (this.listeners.size === 0 && this.subscribed && !this.closed) {
            await this.streams.unsubscribe({ type: 'allMids' });
            this.subscribed = false;
          }
        });
    });
    return task.then(() => () => unsubscribe());
  }

  async seedPrices(): Promise<void> {
    this.assertOpen();
    if (this.listeners.size === 0) return;
    const mids = await this.rest.getAllMids();
    if (this.closed) return;
    const receivedAt = Date.now();
    for (const [coin, listeners] of this.listeners) {
      const previous = this.latest.get(coin);
      const price = mids[coin];
      if (price === undefined) continue;
      if (previous && receivedAt - previous.receivedAt < 5_000) continue;
      const update: PriceUpdate = { coin, price, source: 'rest', receivedAt };
      this.latest.set(coin, update);
      for (const listener of listeners) {
        try {
          listener(update);
        } catch (error) {
          this.report(error instanceof Error ? error.message : String(error));
        }
      }
    }
  }

  refreshIfStale(maxAgeMs = 5_000): Promise<void> {
    this.assertOpen();
    if (Date.now() - this.lastStreamAt < maxAgeMs && this.subscribed) {
      return Promise.resolve();
    }
    return this.pollPrices();
  }

  private async pollPrices(): Promise<void> {
    if (this.listeners.size === 0) return;
    const started = Date.now();
    const mids = await this.rest.getAllMids();
    if (this.closed || this.lastStreamAt >= started) return;
    this.publish(mids, 'rest');
  }

  status() {
    return {
      connected: {
        websocketRequests: this.requests.isConnected(),
        subscriptions: this.streams.isConnected(),
      },
      activeSubscriptions: this.streams.getActiveTopics().length,
      reconnects: this.reconnects,
      restFallbacks: this.fallbacks,
      listeners: Object.fromEntries(
        [...this.listeners].map(([coin, set]) => [coin, set.size]),
      ),
      restRequests: this.monitor.metrics.length,
      recentErrors: this.errors.length,
    };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.listeners.clear();
    this.latest.clear();
    try {
      this.requests.close();
    } finally {
      this.streams.closeAll();
    }
  }
}

function summarise(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const high = sorted[middle] ?? 0;
  const low = sorted.length % 2 === 0 ? sorted[middle - 1] ?? high : high;
  return {
    firstMs: values[0] ?? null,
    medianMs: (low + high) / 2,
    maxMs: sorted[sorted.length - 1] ?? null,
  };
}

function parseCoins(value = 'BTC,ETH'): string[] {
  const coins = [...new Set(value.split(',').map((coin) => coin.trim()))];
  if (coins.some((coin) => coin.length === 0) || coins.length > 20) {
    throw new Error(
      'Supply between 1 and 20 comma-separated perpetual markets.',
    );
  }
  return coins;
}

export async function saveRecording(
  file: string,
  recording: Recording,
): Promise<void> {
  const temporary = file + '.' + process.pid + '.tmp';
  await writeFile(temporary, JSON.stringify(recording, null, 2), {
    mode: 0o600,
  });
  await rename(temporary, file);
}

const USAGE =
  'Usage: hyperliquid-shared-clients.mts [snapshot [coins]|books [coins]|benchmark [rounds]|watch [coins] [seconds]|record <file> [coins]|replay <file>] [--testnet]';

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const testnet = args.includes('--testnet');
  const [command = 'snapshot', ...rest] = args.filter(
    (arg) => arg !== '--testnet',
  );
  if (rest.some((arg) => arg.startsWith('--'))) throw new Error(USAGE);

  if (command === 'replay') {
    const file = rest[0];
    if (!file) throw new Error(USAGE);
    const recording = await loadRecording(file);
    const snapshot = await readSnapshot(
      replayClient(recording),
      recording.coins,
    );
    console.log({
      recordedAt: recording.recordedAt,
      network: recording.testnet ? 'Testnet' : 'Mainnet',
      exchangeStatuses: snapshot.exchangeStatuses,
    });
    console.table(snapshot.markets);
    return;
  }

  if (command === 'snapshot' || command === 'record') {
    const file = command === 'record' ? rest[0] : undefined;
    if (command === 'record' && !file) throw new Error(USAGE);
    const coins = parseCoins(command === 'record' ? rest[1] : rest[0]);
    const monitor = new RestMonitor(command === 'record');
    const client = new RestClient({ testnet, customFetchFn: monitor.fetch });
    const snapshot = await readSnapshot(client, coins);
    console.table(snapshot.markets);
    console.log({
      perpetualMarkets: snapshot.perpetualMarkets,
      exchangeTime: snapshot.exchangeTime,
      exchangeStatuses: snapshot.exchangeStatuses,
    });
    console.table(monitor.metrics);
    if (file) {
      await saveRecording(file, {
        version: 1,
        testnet,
        recordedAt: new Date().toISOString(),
        coins,
        entries: monitor.entries,
      });
      console.log('Saved recording to', file);
    }
    return;
  }

  if (!['books', 'benchmark', 'watch'].includes(command))
    throw new Error(USAGE);
  const session = new HyperliquidSession({ testnet });
  const stop = new AbortController();
  const interrupt = () => stop.abort();
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  try {
    if (command === 'books') {
      const results = await session.books(parseCoins(rest[0]));
      console.table(results);
      if (results.some((result) => !result.ok)) process.exitCode = 1;
    } else if (command === 'benchmark') {
      console.table(await session.benchmark(Number(rest[0] ?? 3)));
    } else {
      const coins = parseCoins(rest[0]);
      const seconds = Number(rest[1] ?? 15);
      if (!Number.isFinite(seconds) || seconds < 1 || seconds > 300) {
        throw new Error('Watch duration must be from 1 to 300 seconds.');
      }
      const counts = new Map<string, number>();
      const quoteCounts = { first: 0, second: 0 };
      for (const coin of coins) {
        await session.watchPrice(coin, (update) => {
          quoteCounts.first++;
          const key = update.coin + ':' + update.source;
          const count = (counts.get(key) ?? 0) + 1;
          counts.set(key, count);
          if (count <= 3) {
            console.log(update.coin, update.price, '(' + update.source + ')');
          }
        });
      }
      const first = coins[0];
      const release =
        first === undefined
          ? async () => {}
          : await session.watchPrice(first, () => {
              quoteCounts.second++;
            });
      try {
        await session.seedPrices();
        const deadline = Date.now() + seconds * 1_000;
        while (!stop.signal.aborted && Date.now() < deadline) {
          try {
            await sleep(
              Math.min(2_000, Math.max(0, deadline - Date.now())),
              undefined,
              {
                signal: stop.signal,
              },
            );
          } catch (error) {
            if (stop.signal.aborted) break;
            throw error;
          }
          await session.refreshIfStale();
        }
        console.log(session.status());
        console.log('Updates delivered to listeners:', quoteCounts);
      } finally {
        await release();
      }
    }
    console.log({
      restFallbacks: session.status().restFallbacks,
      reconnects: session.status().reconnects,
    });
  } finally {
    process.removeListener('SIGINT', interrupt);
    process.removeListener('SIGTERM', interrupt);
    session.close();
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
