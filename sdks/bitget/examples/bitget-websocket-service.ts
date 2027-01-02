import { writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import {
  RestClientV3,
  WebsocketClientV3,
  WS_KEY_MAP,
  type BitgetInstTypeV3,
  type GetCandlesRequestV3,
  type InstrumentV3,
  type PublicFillV3,
  type WsOrderBookDataV3,
  type WsPublicTopicV3,
  type WsTopicRequest,
} from 'bitget-api';

const categories = {
  spot: 'SPOT',
  'usdt-futures': 'USDT-FUTURES',
  'usdc-futures': 'USDC-FUTURES',
  'coin-futures': 'COIN-FUTURES',
} as const satisfies Record<string, GetCandlesRequestV3['category']>;

type Category = keyof typeof categories;
type Request = WsTopicRequest<
  WsPublicTopicV3,
  { instType: BitgetInstTypeV3; symbol: string; interval?: string }
>;

interface Candle {
  start: string;
  open: string;
  high: string;
  low: string;
  close: string;
  volume: string;
  turnover: string;
}

interface Market {
  id: string;
  category: Category;
  symbol: string;
  instrument: Pick<
    InstrumentV3,
    'baseCoin' | 'quoteCoin' | 'status' | 'quantityPrecision'
  >;
  ticker: Record<string, unknown> | null;
  bids: Map<string, string>;
  asks: Map<string, string>;
  sequence: string | null;
  bookState: 'waiting' | 'ready' | 'unsubscribing' | 'subscribing';
  recoveryStarted: number;
  resyncs: number;
  candles: Map<number, Candle>;
  liveCandles: Set<number>;
  trades: Map<string, PublicFillV3>;
  historyGeneration: number;
  historyLoaded: boolean;
  historyError: string | null;
  updatedAt: number;
}

function isCategory(value: string): value is Category {
  return Object.prototype.hasOwnProperty.call(categories, value);
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function str(value: unknown): string {
  if (typeof value === 'string' || typeof value === 'number') {
    return String(value);
  }
  throw new Error('Unexpected value in Bitget market data');
}
function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
function sorted(map: Map<string, string>, descending: boolean) {
  return [...map].sort((a, b) =>
    descending ? Number(b[0]) - Number(a[0]) : Number(a[0]) - Number(b[0]),
  );
}

class BitgetMarketStream {
  private readonly rest: RestClientV3;
  private readonly ws: WebsocketClientV3;
  private readonly markets = new Map<string, Market>();
  private connected = false;
  private closed = false;

  private readonly interval: GetCandlesRequestV3['interval'];

  constructor(
    interval: GetCandlesRequestV3['interval'] = '1m',
    demoTrading = false,
  ) {
    this.interval = interval;
    this.rest = new RestClientV3({ demoTrading });
    this.ws = new WebsocketClientV3({ demoTrading });

    this.ws.on('open', () => {
      this.connected = true;
    });
    this.ws.on('update', (event: unknown) => {
      if (this.closed) return;
      try {
        this.onUpdate(event);
      } catch (error) {
        console.error('Invalid Bitget update:', message(error));
        this.close();
        process.exitCode = 1;
      }
    });
    this.ws.on('response', (event: unknown) => {
      if (this.closed || !record(event)) return;
      if (event.event === 'error') {
        console.error('Bitget subscription error:', event.code, event.msg);
      }
      if (event.event === 'unsubscribe' && record(event.arg)) {
        const arg = event.arg;
        const market = this.markets.get(
          String(arg.instType) + ':' + String(arg.symbol),
        );
        if (
          market &&
          arg.topic === 'books50' &&
          market.bookState === 'unsubscribing'
        ) {
          market.bookState = 'subscribing';
          this.track(
            this.ws.subscribe(this.bookRequest(market), WS_KEY_MAP.v3Public),
          );
        }
      }
    });
    this.ws.on('exception', (event: unknown) => {
      if (!this.closed) {
        console.error(
          'Bitget WebSocket exception:',
          record(event) && event.message
            ? String(event.message)
            : message(event),
        );
      }
    });
    const disconnect = () => {
      if (this.closed) return;
      this.connected = false;
      for (const market of this.markets.values()) {
        this.clearBook(market);
        market.ticker = null;
        market.historyLoaded = false;
        market.historyGeneration++;
        market.liveCandles.clear();
      }
    };
    this.ws.on('reconnect', disconnect);
    this.ws.on('close', disconnect);
    this.ws.on('reconnected', () => {
      if (this.closed) return;
      this.connected = true;
      for (const market of this.markets.values()) {
        if (market.recoveryStarted) {
          market.bookState = 'subscribing';
          market.recoveryStarted = Date.now();
          this.track(
            this.ws.subscribe(this.bookRequest(market), WS_KEY_MAP.v3Public),
          );
        }
        void this.loadHistory(market);
      }
    });
  }

  private bookRequest(market: Market): Request {
    return {
      topic: 'books50',
      payload: { instType: market.category, symbol: market.symbol },
    };
  }

  private requests(market: Market): Request[] {
    const payload = { instType: market.category, symbol: market.symbol };
    return [
      { topic: 'ticker', payload },
      this.bookRequest(market),
      { topic: 'publicTrade', payload },
      {
        topic: 'kline',
        payload: { ...payload, interval: this.interval },
      },
    ];
  }

  private track(promise: Promise<unknown>) {
    void promise.catch((error: unknown) => {
      console.error('Bitget subscription failed:', message(error));
      this.close();
      process.exitCode = 1;
    });
  }

  private parse(input: string) {
    const [category, symbol, extra] = input.split(':');
    if (
      !category ||
      !Object.keys(categories).includes(category) ||
      !symbol ||
      extra !== undefined ||
      !/^[A-Z0-9_-]+$/i.test(symbol)
    ) {
      throw new Error(
        'Use spot:BTCUSDT, usdt-futures:BTCUSDT, usdc-futures:BTCPERP or coin-futures:BTCUSD',
      );
    }
    if (!isCategory(category)) throw new Error('Unknown category: ' + category);
    return { category, symbol: symbol.toUpperCase() };
  }

  async add(input: string) {
    if (this.closed) throw new Error('The stream is closed');
    const { category, symbol } = this.parse(input);
    const id = category + ':' + symbol;
    if (this.markets.has(id)) return;
    if (this.markets.size >= 10) {
      throw new Error('This service supports up to 10 markets');
    }
    const response = await this.rest.getInstruments({
      category: categories[category],
      symbol,
    });
    if (response.code !== '00000') throw new Error(response.msg);
    const instrument = response.data.find((item) => item.symbol === symbol);
    if (!instrument) throw new Error('Unknown Bitget market: ' + id);
    if (instrument.status !== 'online') {
      throw new Error(id + ' is ' + instrument.status);
    }
    if (this.closed || this.markets.has(id)) return;
    const market: Market = {
      id,
      category,
      symbol,
      instrument: {
        baseCoin: instrument.baseCoin,
        quoteCoin: instrument.quoteCoin,
        status: instrument.status,
        quantityPrecision: instrument.quantityPrecision,
      },
      ticker: null,
      bids: new Map(),
      asks: new Map(),
      sequence: null,
      bookState: 'waiting',
      recoveryStarted: 0,
      resyncs: 0,
      candles: new Map(),
      liveCandles: new Set(),
      trades: new Map(),
      historyGeneration: 0,
      historyLoaded: false,
      historyError: null,
      updatedAt: 0,
    };
    this.markets.set(id, market);
    try {
      await this.ws.subscribe(this.requests(market), WS_KEY_MAP.v3Public);
    } catch (error) {
      if (!this.closed) await this.remove(id);
      throw error;
    }
    if (!this.closed) await this.loadHistory(market);
  }

  async remove(input: string) {
    const { category, symbol } = this.parse(input);
    const id = category + ':' + symbol;
    const market = this.markets.get(id);
    if (!market) return;
    this.markets.delete(id);
    const requests = this.requests(market).filter(
      (request) =>
        !(request.topic === 'books50' && market.bookState === 'unsubscribing'),
    );
    await this.ws.unsubscribe(requests, WS_KEY_MAP.v3Public);
  }

  private clearBook(market: Market) {
    market.bids.clear();
    market.asks.clear();
    market.sequence = null;
    if (
      market.bookState !== 'unsubscribing' &&
      market.bookState !== 'subscribing'
    ) {
      market.bookState = 'waiting';
    }
  }

  private addTrades(market: Market, trades: PublicFillV3[]) {
    for (const trade of trades) market.trades.set(trade.execId, trade);
    const recent = [...market.trades.values()]
      .sort((a, b) => Number(a.ts) - Number(b.ts))
      .slice(-100);
    market.trades = new Map(recent.map((trade) => [trade.execId, trade]));
  }

  private trimCandles(market: Market) {
    const keys = [...market.candles.keys()].sort((a, b) => a - b);
    for (const key of keys.slice(0, Math.max(0, keys.length - 300))) {
      market.candles.delete(key);
      market.liveCandles.delete(key);
    }
  }

  private async loadHistory(market: Market) {
    const generation = ++market.historyGeneration;
    const category = categories[market.category];
    try {
      const [candles, trades] = await Promise.all([
        this.rest.getCandles({
          category,
          symbol: market.symbol,
          interval: this.interval,
          limit: '100',
        }),
        this.rest.getFills({
          category,
          symbol: market.symbol,
          limit: '50',
        }),
      ]);
      if (
        this.closed ||
        this.markets.get(market.id) !== market ||
        generation !== market.historyGeneration
      ) {
        return;
      }
      if (candles.code !== '00000') throw new Error(candles.msg);
      if (trades.code !== '00000') throw new Error(trades.msg);
      for (const row of candles.data) {
        const candle: Candle = {
          start: str(row[0]),
          open: str(row[1]),
          high: str(row[2]),
          low: str(row[3]),
          close: str(row[4]),
          volume: str(row[5]),
          turnover: str(row[6]),
        };
        const start = Number(candle.start);
        // Preserve streaming updates received while this request was in flight
        // or since the current connection started.
        if (!market.liveCandles.has(start)) {
          market.candles.set(start, candle);
        }
      }
      this.trimCandles(market);
      this.addTrades(market, trades.data);
      market.historyLoaded = true;
      market.historyError = null;
    } catch (error) {
      if (generation !== market.historyGeneration || this.closed) return;
      market.historyLoaded = false;
      market.historyError = message(error);
      console.error(market.id + ': history request failed:', message(error));
    }
  }

  private onUpdate(event: unknown) {
    if (!record(event) || !record(event.arg) || !Array.isArray(event.data)) {
      return;
    }
    const arg = event.arg;
    const market = this.markets.get(
      String(arg.instType) + ':' + String(arg.symbol),
    );
    if (!market) return;
    market.updatedAt = Date.now();
    const rows: unknown[] = event.data;

    for (const row of rows) {
      if (!record(row)) throw new Error('Unexpected Bitget data row');
      switch (arg.topic) {
        case 'ticker':
          market.ticker =
            event.action === 'snapshot'
              ? { ...row }
              : { ...market.ticker, ...row };
          break;
        case 'books50': {
          const isLevels = (value: unknown): value is WsOrderBookDataV3['a'] =>
            Array.isArray(value) &&
            value.every(
              (level: unknown) =>
                Array.isArray(level) &&
                typeof level[0] === 'string' &&
                typeof level[1] === 'string',
            );
          if (!isLevels(row.a) || !isLevels(row.b)) {
            throw new Error('Unexpected Bitget order book');
          }
          this.applyBook(market, event.action, {
            a: row.a,
            b: row.b,
            seq: str(row.seq),
            pseq: row.pseq === undefined ? undefined : str(row.pseq),
            ts: str(row.ts),
          });
          break;
        }
        case 'publicTrade': {
          const side = row.S;
          if (side !== 'buy' && side !== 'sell') {
            throw new Error('Unexpected Bitget trade side');
          }
          this.addTrades(market, [
            {
              execId: str(row.i),
              price: str(row.p),
              size: str(row.v),
              side,
              ts: str(row.T),
            },
          ]);
          break;
        }
        case 'kline': {
          if (arg.interval !== undefined && arg.interval !== this.interval) {
            break;
          }
          const candle: Candle = {
            start: str(row.start),
            open: str(row.open),
            high: str(row.high),
            low: str(row.low),
            close: str(row.close),
            volume: str(row.volume),
            turnover: str(row.turnover),
          };
          const start = Number(candle.start);
          market.candles.set(start, candle);
          market.liveCandles.add(start);
          this.trimCandles(market);
          break;
        }
      }
    }
  }

  private applyBook(market: Market, action: unknown, book: WsOrderBookDataV3) {
    if (market.bookState === 'unsubscribing') return;
    if (action === 'snapshot') {
      market.bids.clear();
      market.asks.clear();
      market.bookState = 'ready';
      market.recoveryStarted = 0;
    } else {
      if (action !== 'update' || market.bookState !== 'ready') return;
      if (book.pseq === undefined || String(book.pseq) !== market.sequence) {
        this.clearBook(market);
        market.bookState = 'unsubscribing';
        market.recoveryStarted = Date.now();
        market.resyncs++;
        console.error(
          market.id + ': order book sequence gap; requesting a new snapshot',
        );
        this.track(
          this.ws.unsubscribe(this.bookRequest(market), WS_KEY_MAP.v3Public),
        );
        return;
      }
    }
    for (const side of ['asks', 'bids'] as const) {
      for (const [price, size] of side === 'asks' ? book.a : book.b) {
        const key = String(Number(price));
        if (Number(size) === 0) market[side].delete(key);
        else market[side].set(key, size);
      }
      market[side] = new Map(
        sorted(market[side], side === 'bids').slice(0, 50),
      );
    }
    market.sequence = str(book.seq);
  }

  snapshot() {
    const now = Date.now();
    for (const market of this.markets.values()) {
      if (market.recoveryStarted && now - market.recoveryStarted > 15000) {
        throw new Error(market.id + ': order book recovery timed out');
      }
      if (
        this.connected &&
        !market.historyLoaded &&
        market.historyError &&
        now - market.updatedAt < 5000
      ) {
        void this.loadHistory(market);
        market.historyError = null;
      }
    }
    return {
      time: new Date(now).toISOString(),
      connected: this.connected,
      interval: this.interval,
      markets: [...this.markets.values()].map((market) => {
        const ready = this.connected && market.bookState === 'ready';
        const bids = ready ? sorted(market.bids, true) : [];
        const asks = ready ? sorted(market.asks, false) : [];
        const trades = [...market.trades.values()];
        let buyVolume = 0;
        let sellVolume = 0;
        let weighted = 0;
        for (const trade of trades) {
          const size = Number(trade.size);
          if (trade.side === 'buy') buyVolume += size;
          else sellVolume += size;
          weighted += Number(trade.price) * size;
        }
        const volume = buyVolume + sellVolume;
        return {
          market: market.id,
          instrument: market.instrument,
          lastMessageAgeMs: market.updatedAt ? now - market.updatedAt : null,
          ticker: market.ticker,
          orderBook: {
            ready,
            sequence: market.sequence,
            bids: bids.slice(0, 10),
            asks: asks.slice(0, 10),
            spread:
              bids[0] && asks[0]
                ? Number(asks[0][0]) - Number(bids[0][0])
                : null,
            resynchronisations: market.resyncs,
          },
          historyLoaded: market.historyLoaded,
          historyError: market.historyError,
          candles: [...market.candles.entries()]
            .sort((a, b) => a[0] - b[0])
            .map((entry) => entry[1]),
          recentTrades: trades.slice(-20),
          retainedTradeSummary: {
            count: trades.length,
            buyVolume,
            sellVolume,
            vwap: volume > 0 ? weighted / volume : null,
          },
        };
      }),
    };
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.connected = false;
    this.ws.closeAll();
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      interval: { type: 'string', default: '1m' },
      port: { type: 'string', default: '8789' },
      duration: { type: 'string' },
      demo: { type: 'boolean', default: false },
      save: { type: 'string' },
    },
  });
  // The REST and WebSocket APIs both accept these intervals.
  const intervals: GetCandlesRequestV3['interval'][] = [
    '1m',
    '3m',
    '5m',
    '15m',
    '30m',
    '1H',
    '4H',
  ];
  const interval = intervals.find((item) => item === values.interval);
  if (!interval) {
    throw new Error('--interval must be one of ' + intervals.join(', '));
  }
  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('--port must be an integer from 1 to 65535');
  }
  const duration =
    values.duration === undefined ? null : Number(values.duration);
  if (
    duration !== null &&
    (!Number.isInteger(duration) || duration < 1 || duration > 86400)
  ) {
    throw new Error('--duration must be an integer from 1 to 86400');
  }

  const stream = new BitgetMarketStream(interval, values.demo);
  const server = createServer((request, response) => {
    if (request.method !== 'GET') {
      response.writeHead(405).end();
      return;
    }
    if (request.url !== '/api/markets') {
      response.writeHead(404).end();
      return;
    }
    try {
      response.writeHead(200, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      });
      response.end(JSON.stringify(stream.snapshot()));
    } catch (error) {
      response.destroy();
      console.error(message(error));
      void stop(1);
    }
  });
  const input = createInterface({ input: process.stdin });
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let deadline: NodeJS.Timeout | undefined;

  async function stop(code = 0) {
    if (stopped) return;
    stopped = true;
    let exitCode = code || Number(process.exitCode ?? 0);
    clearInterval(timer);
    clearTimeout(deadline);
    input.close();
    process.stdin.pause();
    try {
      if (values.save) {
        await writeFile(
          values.save,
          JSON.stringify(stream.snapshot(), null, 2) + '\n',
          { mode: 0o600 },
        );
      }
    } catch (error) {
      console.error('Could not save snapshot:', message(error));
      exitCode = 1;
    }
    stream.close();
    server.close();
    server.closeAllConnections();
    process.exit(exitCode);
  }

  process.once('SIGINT', () => void stop());
  process.once('SIGTERM', () => void stop());
  server.on('error', (error) => {
    console.error(message(error));
    void stop(1);
  });

  let operations = Promise.resolve();
  input.on('line', (line) => {
    const [command, market] = line.trim().split(/\s+/);
    operations = operations
      .then(async () => {
        if (stopped) return;
        if (command === 'add' && market) await stream.add(market);
        else if (command === 'remove' && market) await stream.remove(market);
        else if (command === 'quit') await stop();
        else if (line.trim()) {
          console.error(
            'Use: add <category:symbol>, remove <category:symbol> or quit',
          );
        }
      })
      .catch((error: unknown) => console.error(message(error)));
  });

  try {
    const initial = positionals.length
      ? positionals
      : ['spot:BTCUSDT', 'usdt-futures:BTCUSDT'];
    for (const market of initial) await stream.add(market);
    if (stopped) return;
    server.listen(port, '127.0.0.1', () => {
      console.error(
        'Bitget ' +
          (values.demo ? 'demo' : 'live') +
          ' market data: http://127.0.0.1:' +
          port +
          '/api/markets',
      );
    });
    timer = setInterval(() => {
      try {
        const data = stream.snapshot();
        console.table(
          data.markets.map((market) => ({
            market: market.market,
            last: market.ticker?.lastPrice ?? null,
            spread: market.orderBook.spread,
            bookReady: market.orderBook.ready,
            candles: market.candles.length,
            resyncs: market.orderBook.resynchronisations,
          })),
        );
      } catch (error) {
        console.error(message(error));
        void stop(1);
      }
    }, 5000);
    if (duration !== null)
      deadline = setTimeout(() => void stop(), duration * 1000);
  } catch (error) {
    console.error(message(error));
    await stop(1);
  }
}

void main().catch((error: unknown) => {
  console.error(message(error));
  process.exitCode = 1;
});
