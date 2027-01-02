import { appendFile, writeFile } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import {
  DefaultLogger,
  FuturesClient,
  SpotClient,
  WebsocketClient,
  WS_KEY_MAP,
  type FuturesKline,
  type FuturesSymbolInfo,
  type GetSpotKlinesRequest,
  type Kline,
  type OrderBookLevel,
  type SymbolInfo,
  type WsKey,
} from 'kucoin-api';

const intervals = {
  '1min': 1,
  '3min': 3,
  '5min': 5,
  '15min': 15,
  '30min': 30,
  '1hour': 60,
  '4hour': 240,
  '1day': 1440,
} as const satisfies Partial<Record<GetSpotKlinesRequest['type'], number>>;

type Interval = keyof typeof intervals;
type Product = 'spot' | 'futures';
type Channel =
  | 'ticker'
  | 'book'
  | 'trades'
  | 'candles'
  | 'snapshot'
  | 'instrument';

interface Change {
  side: 'bids' | 'asks';
  price: string;
  size: string;
}
interface BookUpdate {
  start: bigint;
  end: bigint;
  changes: Change[];
}
interface Candle {
  start: string;
  open: string;
  close: string;
  high: string;
  low: string;
  volume: string | null;
  turnover: string | null;
}
interface Trade {
  id: string;
  time: string;
  price: string;
  size: string;
  side: string;
}
interface Market {
  id: string;
  product: Product;
  symbol: string;
  instrument:
    | Pick<SymbolInfo, 'baseCurrency' | 'quoteCurrency' | 'priceIncrement'>
    | Pick<
        FuturesSymbolInfo,
        | 'baseCurrency'
        | 'quoteCurrency'
        | 'multiplier'
        | 'isInverse'
        | 'settleCurrency'
      >;
  ticker: Record<string, string>;
  statistics: Record<string, string>;
  derivatives: Record<string, string>;
  bids: Map<string, string>;
  asks: Map<string, string>;
  lowerBid: number | null;
  upperAsk: number | null;
  sequence: bigint | null;
  bookState: 'waiting' | 'syncing' | 'ready';
  bookGeneration: number;
  bookSnapshotAt: number;
  retryAt: number;
  resyncs: number;
  bookError: string | null;
  buffer: BookUpdate[];
  recent: BookUpdate[];
  candles: Map<number, Candle>;
  liveCandles: Map<number, number>;
  trades: Map<string, Trade>;
  revision: number;
  historyGeneration: number;
  historyLoading: boolean;
  historyLoaded: boolean;
  historyError: string | null;
  historyAt: number;
  updatedAt: number;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function str(value: unknown): string {
  if (typeof value === 'string' || typeof value === 'number') {
    return String(value);
  }
  throw new Error('Unexpected value in KuCoin market data');
}
function message(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (record(error) && typeof error.message === 'string') return error.message;
  return String(error);
}
function sorted(map: Map<string, string>, descending: boolean) {
  return [...map].sort((a, b) =>
    descending ? Number(b[0]) - Number(a[0]) : Number(a[0]) - Number(b[0]),
  );
}
function nanoTime(value: unknown): string {
  return new Date(Number(str(value)) / 1e6).toISOString();
}
function isInterval(value: string): value is Interval {
  return Object.prototype.hasOwnProperty.call(intervals, value);
}
function keyOf(product: Product): WsKey {
  return product === 'spot'
    ? WS_KEY_MAP.spotPublicV1
    : WS_KEY_MAP.futuresPublicV1;
}
function parseMarket(input: string): {
  id: string;
  product: Product;
  symbol: string;
} {
  const [product, raw, extra] = input.split(':');
  if (
    (product !== 'spot' && product !== 'futures') ||
    !raw ||
    extra !== undefined ||
    !/^[A-Z0-9-]+$/i.test(raw)
  ) {
    throw new Error('Use spot:BTC-USDT or futures:XBTUSDTM');
  }
  const symbol = raw.toUpperCase();
  return { id: product + ':' + symbol, product, symbol };
}
function pick(data: Record<string, unknown>, fields: Record<string, string>) {
  const result: Record<string, string> = {};
  for (const [source, target] of Object.entries(fields)) {
    if (data[source] !== undefined && data[source] !== null) {
      result[target] = str(data[source]);
    }
  }
  return result;
}
function spotCandle(row: readonly unknown[]): Candle {
  if (row.length < 7) throw new Error('Unexpected KuCoin candle');
  return {
    start: new Date(Number(str(row[0])) * 1000).toISOString(),
    open: str(row[1]),
    close: str(row[2]),
    high: str(row[3]),
    low: str(row[4]),
    volume: str(row[5]),
    turnover: str(row[6]),
  };
}

export class KuCoinMarketStream {
  private readonly spot = new SpotClient({}, { timeout: 10_000 });
  private readonly futures = new FuturesClient({}, { timeout: 10_000 });
  readonly ws = new WebsocketClient(
    {},
    { ...DefaultLogger, info: () => {}, error: () => {} },
  );
  private readonly markets = new Map<string, Market>();
  private readonly connections = new Map<WsKey, boolean>();
  private closed = false;
  private readonly interval: Interval;
  private readonly recorder: ((entry: object) => void) | undefined;

  constructor(interval: Interval, recorder?: (entry: object) => void) {
    this.interval = interval;
    this.recorder = recorder;
    this.ws.on('open', ({ wsKey }) => {
      this.connections.set(wsKey, true);
    });
    this.ws.on('update', (event: unknown) => {
      if (this.closed) return;
      try {
        this.onUpdate(event);
      } catch (error) {
        console.error('Invalid KuCoin update:', message(error));
      }
    });
    this.ws.on('response', (event: unknown) => {
      if (!this.closed) this.reportError(event);
    });
    this.ws.on('exception', (event: unknown) => {
      if (!this.closed) {
        console.error('KuCoin WebSocket exception:', message(event));
      }
    });
    const disconnect = ({ wsKey }: { wsKey: WsKey }) => {
      if (this.closed) return;
      this.connections.set(wsKey, false);
      for (const market of this.markets.values()) {
        if (keyOf(market.product) !== wsKey) continue;
        this.resetBook(market, false);
        market.ticker = {};
        market.statistics = {};
        market.derivatives = {};
        market.historyGeneration++;
        market.historyLoading = false;
        market.historyLoaded = false;
        market.liveCandles.clear();
      }
    };
    this.ws.on('reconnect', disconnect);
    this.ws.on('close', disconnect);
    this.ws.on('reconnected', ({ wsKey }) => {
      if (this.closed) return;
      this.connections.set(wsKey, true);
      for (const market of this.markets.values()) {
        if (keyOf(market.product) !== wsKey) continue;
        // The SDK restores subscriptions; REST supplies fresh book snapshots.
        this.resetBook(market, false);
        void this.loadHistory(market);
      }
    });
  }

  private reportError(event: unknown): boolean {
    if (!record(event) || event.type !== 'error') return false;
    console.error('KuCoin subscription error:', event.code, event.data);
    process.exitCode = 1;
    return true;
  }

  private topics(market: Market): Partial<Record<Channel, string>> {
    const s = market.symbol;
    const candle = s + '_' + this.interval;
    if (market.product === 'spot') {
      return {
        ticker: '/market/ticker:' + s,
        book: '/market/level2:' + s,
        trades: '/market/match:' + s,
        candles: '/market/candles:' + candle,
        snapshot: '/market/snapshot:' + s,
      };
    }
    return {
      ticker: '/contractMarket/ticker:' + s,
      book: '/contractMarket/level2Depth50:' + s,
      trades: '/contractMarket/execution:' + s,
      candles: '/contractMarket/limitCandle:' + candle,
      snapshot: '/contractMarket/snapshot:' + s,
      instrument: '/contract/instrument:' + s,
    };
  }

  private active(market: Market): boolean {
    return !this.closed && this.markets.get(market.id) === market;
  }

  async add(input: string) {
    if (this.closed) throw new Error('The stream is closed');
    const { id, product, symbol } = parseMarket(input);
    if (this.markets.has(id)) return;
    if (this.markets.size >= 10) {
      throw new Error('This service supports up to 10 markets');
    }
    let instrument: Market['instrument'];
    if (product === 'spot') {
      const response = await this.spot.getSymbol({ symbol });
      if (response.code !== '200000' || !response.data) {
        throw new Error('Unknown KuCoin market: ' + id);
      }
      const info = response.data;
      if (!info.enableTrading) throw new Error(id + ' is not trading');
      instrument = {
        baseCurrency: info.baseCurrency,
        quoteCurrency: info.quoteCurrency,
        priceIncrement: info.priceIncrement,
      };
    } else {
      const response = await this.futures.getSymbol({ symbol });
      if (response.code !== '200000' || !response.data) {
        throw new Error('Unknown KuCoin market: ' + id);
      }
      const info = response.data;
      if (info.status !== 'Open') throw new Error(id + ' is ' + info.status);
      instrument = {
        baseCurrency: info.baseCurrency,
        quoteCurrency: info.quoteCurrency,
        multiplier: info.multiplier,
        isInverse: info.isInverse,
        settleCurrency: info.settleCurrency,
      };
    }
    if (this.closed || this.markets.has(id)) return;
    const market: Market = {
      id,
      product,
      symbol,
      instrument,
      ticker: {},
      statistics: {},
      derivatives: {},
      bids: new Map(),
      asks: new Map(),
      lowerBid: null,
      upperAsk: null,
      sequence: null,
      bookState: 'waiting',
      bookGeneration: 0,
      bookSnapshotAt: 0,
      retryAt: 0,
      resyncs: 0,
      bookError: null,
      buffer: [],
      recent: [],
      candles: new Map(),
      liveCandles: new Map(),
      trades: new Map(),
      revision: 0,
      historyGeneration: 0,
      historyLoading: false,
      historyLoaded: false,
      historyError: null,
      historyAt: 0,
      updatedAt: 0,
    };
    this.markets.set(id, market);
    try {
      this.ws.subscribe(Object.values(this.topics(market)), keyOf(product));
    } catch (error) {
      this.remove(id);
      throw error;
    }
    void this.loadHistory(market);
  }

  remove(input: string) {
    const { id, product } = parseMarket(input);
    const market = this.markets.get(id);
    if (!market) return;
    this.markets.delete(id);
    this.ws.unsubscribe(Object.values(this.topics(market)), keyOf(product));
  }

  resync(input: string) {
    const market = this.markets.get(parseMarket(input).id);
    if (!market) throw new Error('Market is not subscribed: ' + input);
    const recent = market.bookState === 'ready' ? [...market.recent] : [];
    this.resetBook(market, true);
    market.buffer = [...recent];
    market.recent = [...recent];
  }

  private resetBook(market: Market, recovery: boolean) {
    market.bookGeneration++;
    market.bookState = 'waiting';
    market.bids.clear();
    market.asks.clear();
    market.sequence = null;
    market.buffer = [];
    market.recent = [];
    market.lowerBid = null;
    market.upperAsk = null;
    if (recovery) {
      market.resyncs++;
      market.retryAt = Date.now() + 1000;
      this.recorder?.({
        time: new Date().toISOString(),
        market: market.id,
        channel: 'book-reset',
      });
    }
  }

  private applyBook(market: Market, update: BookUpdate): boolean {
    if (market.sequence === null) return false;
    if (update.end <= market.sequence) return true;
    if (update.start > market.sequence + 1n) return false;
    for (const change of update.changes) {
      const side = market[change.side];
      const price = Number(change.price);
      if (
        (change.side === 'bids' &&
          market.lowerBid !== null &&
          price < market.lowerBid) ||
        (change.side === 'asks' &&
          market.upperAsk !== null &&
          price > market.upperAsk)
      ) {
        continue;
      }
      const key = String(price);
      if (Number(change.size) === 0) side.delete(key);
      else side.set(key, change.size);
    }
    market.sequence = update.end;
    return true;
  }

  private onBook(market: Market, data: Record<string, unknown>) {
    let update: BookUpdate;
    if (market.product === 'spot') {
      if (!record(data.changes)) throw new Error('Unexpected Spot order book');
      const changes: Change[] = [];
      for (const side of ['bids', 'asks'] as const) {
        const rows = data.changes[side];
        if (!Array.isArray(rows)) throw new Error('Unexpected order book side');
        for (const row of rows) {
          if (!Array.isArray(row))
            throw new Error('Unexpected order book level');
          changes.push({ side, price: str(row[0]), size: str(row[1]) });
        }
      }
      update = {
        start: BigInt(str(data.sequenceStart)),
        end: BigInt(str(data.sequenceEnd)),
        changes,
      };
    } else {
      const sequence = BigInt(str(data.sequence));
      if (market.sequence !== null && sequence < market.sequence) return;
      const sides = {
        bids: new Map<string, string>(),
        asks: new Map<string, string>(),
      };
      for (const side of ['bids', 'asks'] as const) {
        const rows = data[side];
        if (!Array.isArray(rows))
          throw new Error('Unexpected Futures order book');
        for (const row of rows) {
          if (!Array.isArray(row))
            throw new Error('Unexpected Futures order book level');
          const size = str(row[1]);
          if (Number(size) !== 0)
            sides[side].set(String(Number(str(row[0]))), size);
        }
      }
      market.bids = sides.bids;
      market.asks = sides.asks;
      market.sequence = sequence;
      market.bookState = 'ready';
      market.bookSnapshotAt = Date.now();
      market.bookError = null;
      return;
    }
    const last = market.recent.at(-1);
    if (last && update.start > last.end + 1n) market.recent = [];
    market.recent.push(update);
    if (market.recent.length > 2000) market.recent.splice(0, 500);
    if (market.bookState === 'ready') {
      if (!this.applyBook(market, update)) {
        console.error(market.id + ': order book sequence gap; resynchronising');
        this.resetBook(market, true);
        market.buffer = [update];
        market.recent = [update];
      }
      return;
    }
    market.buffer.push(update);
    if (market.buffer.length > 5000) {
      this.resetBook(market, true);
      return;
    }
    if (market.bookState === 'waiting' && Date.now() >= market.retryAt) {
      void this.syncBook(market);
    }
  }

  private async syncBook(market: Market) {
    const generation = ++market.bookGeneration;
    market.bookState = 'syncing';
    try {
      const response = await this.spot.getOrderBookLevel100({
        symbol: market.symbol,
      });
      if (response.code !== '200000')
        throw new Error('Snapshot request failed');
      const book: OrderBookLevel = response.data;
      if (!this.active(market) || generation !== market.bookGeneration) return;
      market.bids = new Map(
        book.bids.map(([price, size]) => [String(Number(price)), String(size)]),
      );
      market.asks = new Map(
        book.asks.map(([price, size]) => [String(Number(price)), String(size)]),
      );
      const bids = sorted(market.bids, true);
      const asks = sorted(market.asks, false);
      market.lowerBid = bids.length ? Number(bids[bids.length - 1]![0]) : null;
      market.upperAsk = asks.length ? Number(asks[asks.length - 1]![0]) : null;
      market.sequence = BigInt(book.sequence);
      for (const update of market.buffer) {
        if (!this.applyBook(market, update)) {
          throw new Error('Snapshot does not overlap the buffered updates');
        }
      }
      market.buffer = [];
      market.bookState = 'ready';
      market.bookSnapshotAt = Date.now();
      market.bookError = null;
    } catch (error) {
      if (!this.active(market) || generation !== market.bookGeneration) return;
      const buffered = market.buffer;
      const recent = market.recent;
      market.bookError = message(error);
      console.error(market.id + ': book snapshot failed:', message(error));
      this.resetBook(market, true);
      // Keep contiguous updates while a delayed REST snapshot catches up.
      market.buffer = buffered;
      market.recent = recent;
    }
  }

  private addTrades(market: Market, trades: Trade[]) {
    for (const trade of trades) market.trades.set(trade.id, trade);
    const recent = [...market.trades.values()]
      .sort((a, b) => a.time.localeCompare(b.time) || a.id.localeCompare(b.id))
      .slice(-100);
    market.trades = new Map(recent.map((trade) => [trade.id, trade]));
  }

  private trimCandles(market: Market) {
    const keys = [...market.candles.keys()].sort((a, b) => a - b);
    for (const key of keys.slice(0, Math.max(0, keys.length - 300))) {
      market.candles.delete(key);
      market.liveCandles.delete(key);
    }
  }

  private async loadHistory(market: Market) {
    if (market.historyLoading || !this.active(market)) return;
    market.historyLoading = true;
    const generation = ++market.historyGeneration;
    const revision = market.revision;
    market.historyAt = Date.now();
    const now = Date.now();
    const from = now - 100 * intervals[this.interval] * 60_000;
    try {
      let candles: Candle[];
      let trades: Trade[];
      if (market.product === 'spot') {
        const [candleResponse, tradeResponse] = await Promise.all([
          this.spot.getKlines({
            symbol: market.symbol,
            type: this.interval,
            startAt: Math.floor(from / 1000),
            endAt: Math.floor(now / 1000),
          }),
          this.spot.getTradeHistories({ symbol: market.symbol }),
        ]);
        if (
          candleResponse.code !== '200000' ||
          tradeResponse.code !== '200000'
        ) {
          throw new Error('Spot history request failed');
        }
        candles = candleResponse.data.map((row: Kline) => spotCandle(row));
        trades = tradeResponse.data.map((trade) => ({
          id: trade.sequence,
          time: nanoTime(trade.time),
          price: trade.price,
          size: trade.size,
          side: trade.side,
        }));
      } else {
        const [candleResponse, tradeResponse] = await Promise.all([
          this.futures.getKlines({
            symbol: market.symbol,
            granularity: intervals[this.interval],
            from,
            to: now,
          }),
          this.futures.getMarketTrades({ symbol: market.symbol }),
        ]);
        if (
          candleResponse.code !== '200000' ||
          tradeResponse.code !== '200000'
        ) {
          throw new Error('Futures history request failed');
        }
        candles = candleResponse.data.map((row: FuturesKline) => ({
          start: new Date(row[0]).toISOString(),
          open: String(row[1]),
          high: String(row[2]),
          low: String(row[3]),
          close: String(row[4]),
          volume: String(row[5]),
          turnover: String(row[6]),
        }));
        // The Futures trades endpoint returns an array of public trades.
        const rows: unknown = tradeResponse.data;
        if (!Array.isArray(rows)) throw new Error('Unexpected Futures trades');
        trades = rows.map((trade: unknown) => {
          if (!record(trade)) throw new Error('Unexpected Futures trade');
          return {
            id: str(trade.tradeId),
            time: nanoTime(trade.ts),
            price: str(trade.price),
            size: str(trade.size),
            side: str(trade.side),
          };
        });
      }
      if (!this.active(market) || generation !== market.historyGeneration)
        return;
      for (const candle of candles) {
        const start = Date.parse(candle.start);
        const previous = market.candles.get(start);
        const live = market.liveCandles.get(start) ?? 0;
        if (previous && live > revision) {
          if (market.product === 'futures') {
            market.candles.set(start, {
              ...previous,
              volume: candle.volume,
              turnover: candle.turnover,
            });
          }
        } else {
          market.candles.set(start, candle);
        }
      }
      this.trimCandles(market);
      this.addTrades(market, trades);
      market.historyLoaded = true;
      market.historyError = null;
    } catch (error) {
      if (generation !== market.historyGeneration || !this.active(market))
        return;
      market.historyError = message(error);
      console.error(market.id + ': history request failed:', message(error));
    } finally {
      if (generation === market.historyGeneration)
        market.historyLoading = false;
    }
  }

  private onUpdate(event: unknown) {
    if (!record(event) || this.reportError(event)) return;
    if (typeof event.topic !== 'string' || !record(event.data)) return;
    const data = event.data;
    for (const market of this.markets.values()) {
      if (event.wsKey !== keyOf(market.product)) continue;
      const topics = this.topics(market);
      const channel = (Object.keys(topics) as Channel[]).find(
        (name) => topics[name] === event.topic,
      );
      if (!channel) continue;
      this.connections.set(keyOf(market.product), true);
      market.updatedAt = Date.now();
      let recorded: unknown;
      switch (channel) {
        case 'ticker':
          market.ticker = pick(data, {
            price: 'lastPrice',
            bestBid: 'bestBid',
            bestBidSize: 'bestBidSize',
            bestAsk: 'bestAsk',
            bestAskSize: 'bestAskSize',
            bestBidPrice: 'bestBid',
            bestAskPrice: 'bestAsk',
          });
          recorded = market.ticker;
          break;
        case 'book':
          this.onBook(market, data);
          recorded = {
            start:
              market.product === 'spot' ? data.sequenceStart : data.sequence,
            end: market.product === 'spot' ? data.sequenceEnd : data.sequence,
            changes:
              market.product === 'spot'
                ? data.changes
                : { bids: data.bids, asks: data.asks },
            resetRequired: market.bookState !== 'ready',
          };
          break;
        case 'trades': {
          const trade: Trade = {
            id: str(market.product === 'spot' ? data.sequence : data.tradeId),
            time: nanoTime(market.product === 'spot' ? data.time : data.ts),
            price: str(data.price),
            size: str(data.size),
            side: str(data.side),
          };
          this.addTrades(market, [trade]);
          recorded = trade;
          break;
        }
        case 'candles': {
          if (!Array.isArray(data.candles)) {
            throw new Error('Unexpected KuCoin candle update');
          }
          const candle = spotCandle(data.candles);
          const start = Date.parse(candle.start);
          if (market.product === 'futures') {
            // KuCoin documents the Futures stream's volume field as unreliable.
            const previous = market.candles.get(start);
            candle.volume = previous?.volume ?? null;
            candle.turnover = previous?.turnover ?? null;
          }
          market.revision++;
          market.liveCandles.set(start, market.revision);
          market.candles.set(start, candle);
          this.trimCandles(market);
          recorded = candle;
          break;
        }
        case 'snapshot':
          if (market.product === 'spot') {
            if (!record(data.data)) throw new Error('Unexpected Spot snapshot');
            market.statistics = pick(data.data, {
              lastTradedPrice: 'lastPrice',
              high: 'high24h',
              low: 'low24h',
              changeRate: 'changeRate24h',
              vol: 'volume24h',
              volValue: 'turnover24h',
            });
          } else {
            market.statistics = pick(data, {
              lastPrice: 'lastPrice',
              highPrice: 'high24h',
              lowPrice: 'low24h',
              priceChgPct: 'changeRate24h',
              volume: 'volume24h',
              turnover: 'turnover24h',
            });
            Object.assign(
              market.derivatives,
              pick(data, { fundingRate: 'fundingRate' }),
            );
          }
          recorded = market.statistics;
          break;
        case 'instrument':
          Object.assign(
            market.derivatives,
            pick(data, {
              markPrice: 'markPrice',
              indexPrice: 'indexPrice',
              fundingRate: 'fundingRate',
            }),
          );
          recorded = market.derivatives;
          break;
      }
      this.recorder?.({
        time: new Date(market.updatedAt).toISOString(),
        market: market.id,
        channel,
        data: recorded,
      });
      return;
    }
  }

  maintain() {
    const now = Date.now();
    for (const market of this.markets.values()) {
      if (this.connections.get(keyOf(market.product)) === false) continue;
      if (
        !market.historyLoading &&
        ((market.historyError && now - market.historyAt > 5000) ||
          now - market.historyAt > 30_000)
      ) {
        void this.loadHistory(market);
      }
      if (
        market.product === 'spot' &&
        market.bookState === 'ready' &&
        (now - market.bookSnapshotAt > 300_000 ||
          market.bids.size < 10 ||
          market.asks.size < 10)
      ) {
        const recent = [...market.recent];
        this.resetBook(market, true);
        market.buffer = [...recent];
        market.recent = recent;
      }
    }
  }

  snapshot() {
    const now = Date.now();
    return {
      time: new Date(now).toISOString(),
      interval: this.interval,
      markets: [...this.markets.values()].map((market) => {
        const connected = this.connections.get(keyOf(market.product)) === true;
        const ready = connected && market.bookState === 'ready';
        const bids = ready ? sorted(market.bids, true).slice(0, 10) : [];
        const asks = ready ? sorted(market.asks, false).slice(0, 10) : [];
        const bid = bids[0];
        const ask = asks[0];
        const trades = [...market.trades.values()];
        let buyVolume = 0;
        let sellVolume = 0;
        for (const trade of trades) {
          if (trade.side === 'buy') buyVolume += Number(trade.size);
          else if (trade.side === 'sell') sellVolume += Number(trade.size);
        }
        return {
          market: market.id,
          connected,
          instrument: market.instrument,
          lastMessageAgeMs: market.updatedAt ? now - market.updatedAt : null,
          ticker: market.ticker,
          statistics: market.statistics,
          derivatives: market.derivatives,
          orderBook: {
            ready,
            sequence: ready ? String(market.sequence) : null,
            bids,
            asks,
            spread:
              bid && ask
                ? Number((Number(ask[0]) - Number(bid[0])).toFixed(10))
                : null,
            resynchronisations: market.resyncs,
            error: market.bookError,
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
          },
        };
      }),
    };
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.ws.closeAll();
  }
}

const dashboard = `<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>KuCoin live market data</title>
<style>
body{font-family:system-ui,sans-serif;margin:2rem;background:#10151d;color:#e8edf3}
main{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:1rem}
article{padding:1rem;background:#1c2532;border-radius:8px}
table{width:100%;text-align:right;font-variant-numeric:tabular-nums}
.bid{color:#6ee7a8}.ask{color:#fda4a4}
</style>
</head>
<body>
<h1>KuCoin live market data</h1>
<p id="status">Connecting</p>
<main id="markets"></main>
<script>
const status=document.getElementById('status');
const root=document.getElementById('markets');
function element(tag,text,className){
 const el=document.createElement(tag);
 if(text!==undefined)el.textContent=text;
 if(className)el.className=className;
 return el;
}
const source=new EventSource('/events');
source.onerror=()=>{status.textContent='Connection lost; reconnecting';};
source.onmessage=event=>{
 const data=JSON.parse(event.data);
 status.textContent='Updated '+data.time;
 root.replaceChildren(...data.markets.map(market=>{
  const card=element('article');
  card.append(element('h2',market.market));
  card.append(element('p','Last price: '+(market.ticker.lastPrice??market.statistics.lastPrice??'waiting')));
  card.append(element('p','Spread: '+(market.orderBook.spread??'waiting')));
  const table=element('table');
  const head=element('tr');
  for(const label of ['Bid size','Bid','Ask','Ask size'])head.append(element('th',label));
  table.append(head);
  for(let i=0;i<10;i++){
   const bid=market.orderBook.bids[i]??['',''];
   const ask=market.orderBook.asks[i]??['',''];
   const row=element('tr');
   row.append(element('td',bid[1],'bid'),element('td',bid[0],'bid'),
    element('td',ask[0],'ask'),element('td',ask[1],'ask'));
   table.append(row);
  }
  card.append(table);
  if(Object.keys(market.derivatives).length){
   card.append(element('p','Mark: '+(market.derivatives.markPrice??'waiting')+
    ' | Index: '+(market.derivatives.indexPrice??'waiting')+
    ' | Funding: '+(market.derivatives.fundingRate??'waiting')));
  }
  card.append(element('p',market.candles.length+' candles | '+
   market.retainedTradeSummary.count+' recent trades'));
  const link=element('a','Download candles as CSV');
  link.href='/api/candles.csv?market='+encodeURIComponent(market.market);
  card.append(link);
  return card;
 }));
};
<\/script>
</body>
</html>`;

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      interval: { type: 'string', default: '1min' },
      port: { type: 'string', default: '8790' },
      duration: { type: 'string' },
      save: { type: 'string' },
      record: { type: 'string' },
    },
  });
  const interval = values.interval;
  if (!isInterval(interval)) {
    throw new Error(
      '--interval must be one of ' + Object.keys(intervals).join(', '),
    );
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

  let recording: string[] = [];
  let recordingWrites = Promise.resolve();
  let recordingFailed = false;
  const recordPath = values.record;
  if (recordPath) await writeFile(recordPath, '', { flag: 'wx', mode: 0o600 });
  const stream: KuCoinMarketStream = new KuCoinMarketStream(
    interval,
    recordPath
      ? (entry) => {
          if (recordingFailed) return;
          if (recording.length >= 50_000) {
            recordingFailed = true;
            console.error('Recording stopped because the write queue is full');
            process.exitCode = 1;
            return;
          }
          recording.push(JSON.stringify(entry) + '\n');
        }
      : undefined,
  );
  function flush() {
    if (!recordPath || recording.length === 0) return recordingWrites;
    const chunk = recording.join('');
    recording = [];
    recordingWrites = recordingWrites
      .then(() => appendFile(recordPath, chunk))
      .catch((error: unknown) => {
        recordingFailed = true;
        process.exitCode = 1;
        console.error('Could not record market data:', message(error));
      });
    return recordingWrites;
  }

  const clients = new Set<ServerResponse>();
  const server = createServer((request, response) => {
    if (request.method !== 'GET') {
      response.writeHead(405).end();
      return;
    }
    const url = new URL(request.url ?? '/', 'http://127.0.0.1:' + port);
    if (url.pathname === '/') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(dashboard);
      return;
    }
    const data = stream.snapshot();
    if (url.pathname === '/api/markets') {
      response.writeHead(200, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      });
      response.end(JSON.stringify(data));
    } else if (url.pathname === '/health') {
      const ready =
        data.markets.length > 0 &&
        data.markets.every(
          (market) =>
            market.orderBook.ready &&
            market.historyLoaded &&
            !market.historyError,
        );
      response.writeHead(ready ? 200 : 503, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      });
      response.end(JSON.stringify({ ready }));
    } else if (url.pathname === '/events') {
      if (clients.size >= 50) {
        response.writeHead(503).end();
        return;
      }
      response.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-store',
        Connection: 'keep-alive',
      });
      response.write('data: ' + JSON.stringify(data) + '\n\n');
      clients.add(response);
      response.on('close', () => clients.delete(response));
    } else if (url.pathname === '/api/candles.csv') {
      const market = data.markets.find(
        (item) => item.market === url.searchParams.get('market'),
      );
      if (!market) {
        response.writeHead(404).end('Unknown market');
        return;
      }
      const csv = [
        'market,start,open,high,low,close,volume,turnover',
        ...market.candles.map((candle) =>
          [
            market.market,
            candle.start,
            candle.open,
            candle.high,
            candle.low,
            candle.close,
            candle.volume,
            candle.turnover,
          ]
            .map((value) => '"' + String(value ?? '').replace(/"/g, '""') + '"')
            .join(','),
        ),
      ].join('\n');
      response.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="kucoin-candles.csv"',
        'Cache-Control': 'no-store',
      });
      response.end(csv + '\n');
    } else {
      response.writeHead(404).end();
    }
  });

  const input = createInterface({ input: process.stdin });
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let deadline: NodeJS.Timeout | undefined;
  let ticks = 0;

  async function stop(code = 0) {
    if (stopped) return;
    stopped = true;
    let exitCode = code || Number(process.exitCode ?? 0);
    clearInterval(timer);
    clearTimeout(deadline);
    input.close();
    process.stdin.pause();
    const final = stream.snapshot();
    stream.close();
    server.close();
    server.closeAllConnections();
    try {
      await flush();
      if (values.save) {
        await writeFile(values.save, JSON.stringify(final, null, 2) + '\n', {
          mode: 0o600,
        });
      }
    } catch (error) {
      console.error('Could not save snapshot:', message(error));
      exitCode = 1;
    }
    process.exit(exitCode || Number(process.exitCode ?? 0));
  }

  process.once('SIGINT', () => void stop());
  process.once('SIGTERM', () => void stop());
  server.on('error', (error) => {
    console.error(message(error));
    process.exitCode = 1;
    void stop(1);
  });

  let operations = Promise.resolve();
  input.on('line', (line) => {
    const [command, market] = line.trim().split(/\s+/);
    operations = operations
      .then(async () => {
        if (stopped) return;
        if (command === 'add' && market) await stream.add(market);
        else if (command === 'remove' && market) stream.remove(market);
        else if (command === 'resync' && market) stream.resync(market);
        else if (command === 'quit') await stop();
        else if (line.trim()) {
          console.error(
            'Use: add <market>, remove <market>, resync <market> or quit',
          );
        }
      })
      .catch((error: unknown) => console.error(message(error)));
  });

  try {
    const initial = positionals.length
      ? positionals
      : ['spot:BTC-USDT', 'futures:XBTUSDTM'];
    for (const market of initial) await stream.add(market);
    if (stopped) return;
    server.listen(port, '127.0.0.1', () => {
      console.error('KuCoin market data: http://127.0.0.1:' + port + '/');
    });
    timer = setInterval(() => {
      ticks++;
      stream.maintain();
      void flush();
      const data = stream.snapshot();
      if (clients.size) {
        const payload = 'data: ' + JSON.stringify(data) + '\n\n';
        for (const client of clients) {
          if (client.writableLength > 1_000_000) client.destroy();
          else client.write(payload);
        }
      }
      if (ticks % 5 === 0) {
        console.table(
          data.markets.map((market) => ({
            market: market.market,
            last:
              market.ticker.lastPrice ?? market.statistics.lastPrice ?? null,
            spread: market.orderBook.spread,
            bookReady: market.orderBook.ready,
            candles: market.candles.length,
            resyncs: market.orderBook.resynchronisations,
          })),
        );
      }
    }, 1000);
    if (duration !== null) {
      deadline = setTimeout(() => void stop(), duration * 1000);
    }
  } catch (error) {
    console.error(message(error));
    await stop(1);
  }
}

void main().catch((error: unknown) => {
  console.error(message(error));
  process.exitCode = 1;
});
