import { createWriteStream, type WriteStream } from 'node:fs';
import { rename, writeFile } from 'node:fs/promises';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { basename } from 'node:path';
import { parseArgs } from 'node:util';
import {
  RestClient,
  WebsocketClient,
  type WsKey,
  type WsTopicRequest,
} from 'gateio-api';

type Market = 'spot' | 'futures';
type Row = Record<string, unknown>;
const channels = ['tickers', 'book', 'depth', 'trades', 'candles'] as const;
type Channel = (typeof channels)[number];
const intervals = {
  '10s': 10,
  '1m': 60,
  '5m': 300,
  '15m': 900,
  '30m': 1800,
  '1h': 3600,
  '4h': 14400,
  '1d': 86400,
} as const;
type Interval = keyof typeof intervals;

export interface ServiceOptions {
  markets: Market[];
  symbols: string[];
  channels: Channel[];
  interval: Interval;
  testnet?: boolean;
  record?: string;
}

interface Level {
  price: string;
  size: string;
}

export interface Candle {
  time: number;
  open: string;
  high: string;
  low: string;
  close: string;
  volume: string;
  closed: boolean | null;
}

interface MarketState {
  market: Market;
  symbol: string;
  stale: boolean;
  updatedAt: number | null;
  ticker: {
    last: string;
    change24h: string;
    markPrice?: string;
    fundingRate?: string;
  } | null;
  quote: {
    bid: string;
    ask: string;
    bidSize: string;
    askSize: string;
    spread: number;
    time: number;
    id: number;
  } | null;
  book: { id: number; time: number; bids: Level[]; asks: Level[] } | null;
  trades: {
    id: string;
    side: 'buy' | 'sell';
    price: string;
    size: string;
    time: number;
  }[];
  candles: Candle[];
}

interface Subscription {
  request: WsTopicRequest<string, string[]>;
  wsKey: WsKey;
  status: 'pending' | 'confirmed' | 'rejected';
}

function isRow(value: unknown): value is Row {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function row(value: unknown): Row {
  return isRow(value) ? value : {};
}
function list(value: unknown): Row[] {
  return Array.isArray(value)
    ? value.filter(isRow)
    : isRow(value)
      ? [value]
      : [];
}
function str(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number'
    ? String(value)
    : '';
}
function num(value: unknown): number {
  const n = Number(str(value));
  return str(value) !== '' && Number.isFinite(n) ? n : 0;
}
function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (isRow(error)) {
    if (isRow(error.error))
      return (
        str(error.error.message) || str(error.error.code) || 'Request failed'
      );
    if (isRow(error.body)) {
      const detail = str(error.body.message) || str(error.body.label);
      if (detail)
        return (str(error.code) ? str(error.code) + ': ' : '') + detail;
    }
    return (
      str(error.message) ||
      str(error.error) ||
      str(error.type) ||
      'Request failed'
    );
  }
  return typeof error === 'string' ? error : 'Request failed';
}
function levels(value: unknown): Level[] {
  if (!Array.isArray(value)) return [];
  return value.map((level: unknown) => {
    if (Array.isArray(level))
      return { price: str(level[0]), size: str(level[1]) };
    const item = row(level);
    return { price: str(item.p), size: str(item.s) };
  });
}
function marketKey(market: Market): WsKey {
  return market === 'spot' ? 'spotV4' : 'perpFuturesUSDTV4';
}
function keyOf(market: Market, symbol: string): string {
  return market + ':' + symbol;
}
function subscriptionId(
  wsKey: string,
  channel: string,
  payload: unknown,
): string {
  return wsKey + '|' + channel + '|' + JSON.stringify(payload ?? []);
}

export class GateMarketStream {
  readonly ws: WebsocketClient;
  readonly rest: RestClient;
  private readonly states = new Map<string, MarketState>();
  private subscriptions: Subscription[] = [];
  private writer: WriteStream | undefined;
  private recordingDisabled = false;
  private droppedRecords = 0;
  private closed = false;
  private readonly recoveries = new Map<WsKey, Promise<void>>();
  private readonly errors: { time: number; message: string }[] = [];
  private reconnects = 0;
  private onRecordError: ((error: Error) => void) | undefined;

  constructor(readonly options: ServiceOptions) {
    this.ws = new WebsocketClient({ useTestnet: options.testnet === true });
    this.rest = new RestClient(
      { useTestnet: options.testnet === true },
      { timeout: 10000 },
    );
    for (const market of options.markets) {
      for (const symbol of options.symbols) {
        this.states.set(keyOf(market, symbol), {
          market,
          symbol,
          stale: true,
          updatedAt: null,
          ticker: null,
          quote: null,
          book: null,
          trades: [],
          candles: [],
        });
      }
    }
  }

  private report(message: string): void {
    if (this.closed) return;
    this.errors.push({ time: Date.now(), message });
    if (this.errors.length > 20) this.errors.shift();
    console.error(message);
  }

  private buildSubscriptions(): void {
    const o = this.options;
    for (const market of o.markets) {
      const wsKey = marketKey(market);
      const prefix = market === 'spot' ? 'spot' : 'futures';
      for (const symbol of o.symbols) {
        for (const channel of o.channels) {
          let request: WsTopicRequest<string, string[]>;
          switch (channel) {
            case 'tickers':
              request = { topic: prefix + '.tickers', payload: [symbol] };
              break;
            case 'book':
              request = { topic: prefix + '.book_ticker', payload: [symbol] };
              break;
            case 'depth':
              request = {
                topic: prefix + '.order_book',
                payload:
                  market === 'spot'
                    ? [symbol, '5', '100ms']
                    : [symbol, '5', '0'],
              };
              break;
            case 'trades':
              request = { topic: prefix + '.trades', payload: [symbol] };
              break;
            case 'candles':
              request = {
                topic: prefix + '.candlesticks',
                payload: [o.interval, symbol],
              };
              break;
          }
          this.subscriptions.push({ request, wsKey, status: 'pending' });
        }
      }
    }
  }

  async start(onRecordError?: (error: Error) => void): Promise<void> {
    this.onRecordError = onRecordError;
    this.buildSubscriptions();
    if (this.options.record) {
      this.writer = createWriteStream(this.options.record, {
        flags: 'wx',
        mode: 0o600,
      });
      const writer = this.writer;
      await new Promise<void>((resolve, reject) => {
        writer.once('open', () => resolve());
        writer.once('error', reject);
      });
      writer.on('error', (error) => {
        this.recordingDisabled = true;
        this.report('Recording failed: ' + error.message);
        this.onRecordError?.(error);
      });
    }

    this.ws.on('response', (message: unknown) => {
      const m = row(message);
      const id = subscriptionId(str(m.wsKey), str(m.channel), m.payload);
      const subscription = this.subscriptions.find(
        (s) =>
          subscriptionId(s.wsKey, s.request.topic, s.request.payload) === id,
      );
      if (m.error) {
        if (subscription) subscription.status = 'rejected';
        this.report(
          'Subscription rejected for ' + str(m.channel) + ': ' + errorText(m),
        );
        return;
      }
      if (
        subscription &&
        m.event === 'subscribe' &&
        row(m.result).status === 'success'
      )
        subscription.status = 'confirmed';
      if (
        subscription &&
        m.event === 'unsubscribe' &&
        row(m.result).status === 'success'
      )
        this.subscriptions = this.subscriptions.filter(
          (s) => s !== subscription,
        );
    });
    this.ws.on('exception', (event: unknown) => this.report(errorText(event)));
    this.ws.on('update', (message: unknown) => this.update(message));
    this.ws.on('reconnect', (event: unknown) => {
      const key = str(row(event).wsKey);
      for (const state of this.states.values()) {
        if (marketKey(state.market) === key) {
          state.stale = true;
          state.book = null;
          state.quote = null;
        }
      }
      for (const s of this.subscriptions) {
        if (s.wsKey === key) s.status = 'pending';
      }
      this.reconnects++;
    });
    this.ws.on('reconnected', (event: unknown) => {
      const key = str(row(event).wsKey);
      const market = this.options.markets.find((m) => marketKey(m) === key);
      if (market) void this.loadCandles(market);
    });

    for (const market of this.options.markets) {
      const wsKey = marketKey(market);
      this.ws.subscribe(
        this.subscriptions
          .filter((s) => s.wsKey === wsKey)
          .map((s) => s.request),
        wsKey,
      );
    }
    await Promise.all(
      this.options.markets.map((market) => this.loadCandles(market)),
    );
  }

  private update(message: unknown): void {
    if (this.closed || !isRow(message)) return;
    const channel = str(message.channel);
    const market: Market | undefined = channel.startsWith('spot.')
      ? 'spot'
      : channel.startsWith('futures.')
        ? 'futures'
        : undefined;
    if (!market || message.wsKey !== marketKey(market)) return;
    const kind = channel.slice(market === 'spot' ? 5 : 8);
    for (const data of list(message.result)) {
      const candleName = str(data.n);
      const separator = candleName.indexOf('_');
      const symbol =
        kind === 'candlesticks'
          ? candleName.slice(separator + 1)
          : str(data.currency_pair) || str(data.contract) || str(data.s);
      if (
        kind === 'candlesticks' &&
        candleName.slice(0, separator) !== this.options.interval
      )
        continue;
      const state = this.states.get(keyOf(market, symbol));
      if (!state) continue;
      let changed = true;
      switch (kind) {
        case 'tickers':
          state.ticker = {
            last: str(data.last),
            change24h: str(data.change_percentage),
            ...(market === 'futures'
              ? {
                  markPrice: str(data.mark_price),
                  fundingRate: str(data.funding_rate),
                }
              : {}),
          };
          break;
        case 'book_ticker': {
          const id = num(data.u);
          if (state.quote && id < state.quote.id) {
            changed = false;
            break;
          }
          state.quote = {
            bid: str(data.b),
            ask: str(data.a),
            bidSize: str(data.B),
            askSize: str(data.A),
            spread: num(data.a) - num(data.b),
            time: num(data.t),
            id,
          };
          break;
        }
        case 'order_book': {
          const id = num(market === 'spot' ? data.lastUpdateId : data.id);
          if (state.book && id < state.book.id) {
            changed = false;
            break;
          }
          state.book = {
            id,
            time: num(data.t),
            bids: levels(data.bids).sort(
              (a, b) => Number(b.price) - Number(a.price),
            ),
            asks: levels(data.asks).sort(
              (a, b) => Number(a.price) - Number(b.price),
            ),
          };
          break;
        }
        case 'trades': {
          const id =
            market === 'spot'
              ? str(data.id_market) || str(data.id)
              : str(data.id);
          if (!id || state.trades.some((trade) => trade.id === id)) {
            changed = false;
            break;
          }
          const size = str(market === 'spot' ? data.amount : data.size);
          state.trades.push({
            id,
            side:
              market === 'spot'
                ? data.side === 'sell'
                  ? 'sell'
                  : 'buy'
                : Number(size) < 0
                  ? 'sell'
                  : 'buy',
            price: str(data.price),
            size: size.startsWith('-') ? size.slice(1) : size,
            time: Math.floor(num(data.create_time_ms)),
          });
          if (state.trades.length > 100) state.trades.shift();
          break;
        }
        case 'candlesticks':
          this.mergeCandle(state, {
            time: num(data.t),
            open: str(data.o),
            high: str(data.h),
            low: str(data.l),
            close: str(data.c),
            volume: market === 'spot' ? str(data.a) : str(data.v),
            closed: typeof data.w === 'boolean' ? data.w : null,
          });
          break;
        default:
          changed = false;
      }
      if (!changed) continue;
      state.stale = false;
      state.updatedAt = Date.now();
      if (this.writer && !this.recordingDisabled) {
        if (this.writer.writableLength > 10 * 1024 * 1024) {
          this.droppedRecords++;
        } else {
          this.writer.write(
            JSON.stringify({
              receivedAt: state.updatedAt,
              market,
              symbol,
              channel,
              data,
            }) + '\n',
          );
        }
      }
    }
  }

  private mergeCandle(state: MarketState, candle: Candle): void {
    const index = state.candles.findIndex((c) => c.time === candle.time);
    if (index >= 0) {
      const previous = state.candles[index];
      if (previous?.closed === true && candle.closed !== true) return;
      state.candles[index] = candle;
    } else {
      state.candles.push(candle);
      state.candles.sort((a, b) => a.time - b.time);
    }
    if (state.candles.length > 200)
      state.candles.splice(0, state.candles.length - 200);
  }

  private async loadCandles(market: Market): Promise<void> {
    if (!this.options.channels.includes('candles') || this.closed) return;
    const key = marketKey(market);
    const previous = this.recoveries.get(key);
    const task = (async () => {
      await previous;
      for (const symbol of this.options.symbols) {
        if (this.closed) return;
        const active = this.subscriptions.some(
          (s) =>
            s.wsKey === key &&
            s.request.topic ===
              (market === 'spot' ? 'spot' : 'futures') + '.candlesticks' &&
            s.request.payload?.[1] === symbol,
        );
        if (!active) continue;
        try {
          const interval = this.options.interval;
          let candles: Candle[];
          if (market === 'spot') {
            const result = await this.rest.getSpotCandles({
              currency_pair: symbol,
              interval,
              limit: 100,
            });
            candles = result.map((c) => ({
              time: Number(c[0]),
              open: c[5],
              high: c[3],
              low: c[4],
              close: c[2],
              volume: c[6],
              closed: c[7],
            }));
          } else {
            const result = await this.rest.getFuturesCandles({
              settle: 'usdt',
              contract: symbol,
              interval,
              limit: 100,
            });
            candles = result.map((c) => ({
              time: Number(c.t),
              open: c.o,
              high: c.h,
              low: c.l,
              close: c.c,
              volume: str(c.v),
              closed: null,
            }));
          }
          if (this.closed) return;
          const state = this.states.get(keyOf(market, symbol));
          if (!state) continue;
          const merged = new Map(candles.map((c) => [c.time, c]));
          // Keep closed streamed candles and any candle newer than the REST result.
          const newest = candles.reduce((max, c) => Math.max(max, c.time), 0);
          for (const current of state.candles) {
            const fetched = merged.get(current.time);
            if (
              !fetched ||
              current.closed === true ||
              (current.time === newest && fetched.closed !== true)
            )
              merged.set(current.time, current);
          }
          state.candles = [...merged.values()]
            .sort((a, b) => a.time - b.time)
            .slice(-200);
        } catch (error) {
          this.report(
            'Candle history failed for ' +
              keyOf(market, symbol) +
              ': ' +
              errorText(error),
          );
        }
      }
    })();
    this.recoveries.set(key, task);
    await task;
  }

  unsubscribe(channel: Channel): void {
    const suffix: Record<Channel, string> = {
      tickers: 'tickers',
      book: 'book_ticker',
      depth: 'order_book',
      trades: 'trades',
      candles: 'candlesticks',
    };
    for (const s of [...this.subscriptions]) {
      if (s.request.topic.endsWith('.' + suffix[channel]))
        this.ws.unsubscribe(s.request, s.wsKey);
    }
  }

  snapshot() {
    const now = Date.now();
    return {
      network: this.options.testnet ? 'testnet' : 'production',
      subscriptions: this.subscriptions.map((s) => ({
        connection: s.wsKey,
        channel: s.request.topic,
        payload: s.request.payload,
        status: s.status,
      })),
      reconnects: this.reconnects,
      droppedRecords: this.droppedRecords,
      errors: this.errors,
      markets: [...this.states.values()].map((state) => ({
        ...state,
        stale:
          this.closed ||
          state.stale ||
          state.updatedAt === null ||
          now - state.updatedAt > 30000,
      })),
    };
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.ws.closeAll();
    const writer = this.writer;
    if (writer) {
      await new Promise<void>((resolve) => {
        if (writer.destroyed) {
          resolve();
          return;
        }
        writer.once('error', () => resolve());
        writer.end(() => resolve());
      });
    }
  }
}

interface AccountOrder {
  id: string;
  symbol: string;
  side: string;
  price: string;
  amount: string;
  remaining: string;
  status: 'open' | 'closed' | 'cancelled';
  updatedAt: number;
}
interface AccountFill {
  id: string;
  orderId: string;
  symbol: string;
  side: string;
  price: string;
  amount: string;
  time: number;
}
interface AccountBalance {
  currency: string;
  available: string;
  locked: string | null;
  updatedAt: number;
}

export class GateAccountStream {
  private stale = true;
  private stopped = false;
  private generation = 0;
  private buffer: Row[] = [];
  private syncing = false;
  private syncAgain = false;
  private bufferOverflow = false;
  private confirmed = new Set<string>();
  private balances = new Map<string, AccountBalance>();
  private orders = new Map<string, AccountOrder>();
  private fills = new Map<string, AccountFill>();
  private lastSync = Date.now() - 3600000;
  private readonly startedAt = Date.now() - 3600000;
  private failure: string | null = null;
  private ackTimer: NodeJS.Timeout | undefined;

  constructor(
    readonly ws: WebsocketClient,
    readonly rest: Pick<
      RestClient,
      'getSpotAccounts' | 'getSpotOrders' | 'getSpotTradingHistory'
    >,
    readonly symbols: string[],
  ) {}

  private topics(): WsTopicRequest<string, string[]>[] {
    return [
      { topic: 'spot.balances', payload: [] },
      { topic: 'spot.orders', payload: [...this.symbols] },
      { topic: 'spot.usertrades', payload: [...this.symbols] },
    ];
  }

  start(): void {
    this.ws.on('response', (message: unknown) => {
      const m = row(message);
      if (m.wsKey !== 'spotV4') return;
      const channel = str(m.channel);
      if (
        !['spot.balances', 'spot.orders', 'spot.usertrades'].includes(channel)
      )
        return;
      if (m.error) {
        this.stale = true;
        this.failure =
          'Private subscription rejected for ' + channel + ': ' + errorText(m);
        console.error(this.failure);
        return;
      }
      if (m.event === 'subscribe' && row(m.result).status === 'success') {
        this.confirmed.add(channel);
        if (this.confirmed.size === 3 && this.stale) {
          clearTimeout(this.ackTimer);
          void this.synchronise();
        }
      }
    });
    this.ws.on('update', (message: unknown) => {
      const m = row(message);
      if (
        this.stopped ||
        m.wsKey !== 'spotV4' ||
        !['spot.balances', 'spot.orders', 'spot.usertrades'].includes(
          str(m.channel),
        )
      )
        return;
      if (this.syncing || this.stale) {
        if (this.buffer.length >= 10000) {
          this.bufferOverflow = true;
          this.stale = true;
          this.failure = 'Private update buffer exceeded 10000 messages.';
          return;
        }
        this.buffer.push(m);
      } else {
        this.apply(m);
      }
    });
    const disconnected = (event: unknown) => {
      if (row(event).wsKey !== 'spotV4' || this.stopped) return;
      this.stale = true;
      this.generation++;
      this.confirmed.clear();
      this.buffer = [];
    };
    this.ws.on('reconnect', disconnected);
    this.ws.on('close', disconnected);
    this.ws.on('exception', (event: unknown) => {
      this.failure = errorText(event);
      console.error('Private WebSocket error:', this.failure);
    });
    const [balances, ...rest] = this.topics();
    if (!balances) return;
    this.ws.subscribe([{ topic: balances.topic }, ...rest], 'spotV4');
    this.armTimeout();
  }

  private armTimeout(): void {
    clearTimeout(this.ackTimer);
    this.ackTimer = setTimeout(() => {
      if (!this.stopped && this.confirmed.size < 3) {
        this.failure =
          'Not all private subscriptions were confirmed. Check the API key, permissions, clock and network.';
        console.error(this.failure);
      }
    }, 10000);
    this.ackTimer.unref();
  }

  private apply(message: Row): void {
    for (const data of list(message.result)) {
      if (message.channel === 'spot.balances') {
        const currency = str(data.currency);
        const time = num(data.timestamp_ms) || num(data.timestamp) * 1000;
        const previous = this.balances.get(currency);
        if (!currency || (previous && time < previous.updatedAt)) continue;
        this.balances.set(currency, {
          currency,
          available: str(data.available),
          locked: data.freeze === undefined ? null : str(data.freeze),
          updatedAt: time,
        });
      } else if (message.channel === 'spot.orders') {
        const symbol = str(data.currency_pair);
        if (!this.symbols.includes(symbol)) continue;
        const event = str(data.event);
        const finish = str(data.finish_as);
        const status: AccountOrder['status'] =
          event === 'finish'
            ? finish === 'filled'
              ? 'closed'
              : 'cancelled'
            : 'open';
        this.putOrder({
          id: str(data.id),
          symbol,
          side: str(data.side),
          price: str(data.price),
          amount: str(data.amount),
          remaining: str(data.left),
          status,
          updatedAt: num(data.update_time_ms) || num(data.update_time) * 1000,
        });
      } else if (message.channel === 'spot.usertrades') {
        const symbol = str(data.currency_pair);
        if (!this.symbols.includes(symbol)) continue;
        this.putFill({
          id: str(data.id_market) || str(data.id),
          orderId: str(data.order_id),
          symbol,
          side: str(data.side),
          price: str(data.price),
          amount: str(data.amount),
          time: num(data.create_time_ms) || num(data.create_time) * 1000,
        });
      }
    }
  }

  private putOrder(order: AccountOrder): void {
    if (!order.id) return;
    const key = order.symbol + ':' + order.id;
    const previous = this.orders.get(key);
    if (previous) {
      if (previous.status !== 'open' && order.status === 'open') return;
      if (order.updatedAt < previous.updatedAt) return;
    }
    this.orders.set(key, order);
  }

  private putFill(fill: AccountFill): void {
    if (!fill.id) return;
    this.fills.set(fill.symbol + ':' + fill.id, fill);
  }

  async synchronise(): Promise<void> {
    if (this.stopped || this.confirmed.size < 3) return;
    if (this.syncing) {
      this.syncAgain = true;
      return;
    }
    this.syncing = true;
    const generation = this.generation;
    try {
      const began = Date.now();
      const from = Math.floor(
        Math.max(this.startedAt, this.lastSync - 120000) / 1000,
      );
      const balances = await this.rest.getSpotAccounts();
      const nextOrders: AccountOrder[] = [];
      const nextFills: AccountFill[] = [];
      for (const symbol of this.symbols) {
        for (const status of ['open', 'finished'] as const) {
          let complete = false;
          for (let page = 1; page <= 20; page++) {
            const orders = await this.rest.getSpotOrders({
              currency_pair: symbol,
              status,
              account: 'spot',
              page,
              limit: 100,
              ...(status === 'finished' ? { from } : {}),
            });
            for (const order of orders) {
              nextOrders.push({
                id: str(order.id),
                symbol: order.currency_pair,
                side: order.side,
                price: str(order.price),
                amount: order.amount,
                remaining: str(order.left),
                status: order.status ?? (status === 'open' ? 'open' : 'closed'),
                updatedAt:
                  num(order.update_time_ms) ||
                  Math.floor(num(order.update_time) * 1000),
              });
            }
            if (orders.length < 100) {
              complete = true;
              break;
            }
          }
          if (!complete) throw new Error('Too many order pages for ' + symbol);
        }
        let complete = false;
        for (let page = 1; page <= 20; page++) {
          const fills = await this.rest.getSpotTradingHistory({
            currency_pair: symbol,
            account: 'spot',
            from,
            page,
            limit: 100,
          });
          for (const fill of fills) {
            nextFills.push({
              id: fill.id,
              orderId: fill.order_id,
              symbol: fill.currency_pair,
              side: fill.side,
              price: fill.price,
              amount: fill.amount,
              time: num(fill.create_time_ms),
            });
          }
          if (fills.length < 100) {
            complete = true;
            break;
          }
        }
        if (!complete) throw new Error('Too many fill pages for ' + symbol);
      }
      if (this.stopped) return;
      if (generation !== this.generation) {
        this.syncAgain = this.confirmed.size === 3;
        return;
      }
      if (this.bufferOverflow)
        throw new Error('Private update buffer exceeded 10000 messages.');

      this.balances = new Map(
        balances.map((b) => [
          b.currency,
          {
            currency: b.currency,
            available: b.available,
            locked: b.locked,
            updatedAt: 0,
          },
        ]),
      );
      const resolved = new Set(nextOrders.map((o) => o.symbol + ':' + o.id));
      for (const [key, order] of this.orders) {
        if (order.status === 'open' && !resolved.has(key))
          this.orders.delete(key);
      }
      for (const order of nextOrders) this.putOrder(order);
      for (const fill of nextFills) this.putFill(fill);
      for (const event of this.buffer) this.apply(event);
      this.buffer = [];
      this.stale = false;
      this.failure = null;
      this.lastSync = began;
    } catch (error) {
      this.stale = true;
      this.failure = errorText(error);
      console.error('Account synchronisation failed:', this.failure);
    } finally {
      this.syncing = false;
      if (this.syncAgain && !this.stopped) {
        this.syncAgain = false;
        void this.synchronise();
      }
    }
  }

  snapshot() {
    return {
      stale: this.stale || this.stopped,
      failure: this.failure,
      confirmed: [...this.confirmed],
      balances: [...this.balances.values()],
      orders: [...this.orders.values()],
      fills: [...this.fills.values()],
    };
  }

  stop(): void {
    this.stopped = true;
    this.stale = true;
    clearTimeout(this.ackTimer);
    this.ws.closeAll();
  }
}

const dashboard = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Gate.io WebSocket market data</title>
<style>
body{font:15px system-ui,sans-serif;margin:24px;color:#17202a}
table{border-collapse:collapse;width:100%}
th,td{border-bottom:1px solid #ddd;padding:9px;text-align:left}
.stale{color:#a33}
</style>
<h1>Gate.io WebSocket market data</h1>
<p id="status">Connecting</p>
<table><thead><tr><th>Market</th><th>Symbol</th><th>Last</th><th>Bid</th><th>Ask</th><th>24h change %</th><th>Status</th></tr></thead>
<tbody id="rows"></tbody></table>
<script>
const rows=document.getElementById('rows');
const status=document.getElementById('status');
const events=new EventSource('/events');
events.onmessage=(event)=>{
 const data=JSON.parse(event.data);
 status.textContent=data.network+' | '+data.subscriptions.filter(s=>s.status==='confirmed').length+' of '+data.subscriptions.length+' subscriptions confirmed';
 rows.replaceChildren();
 for(const m of data.markets){
  const tr=document.createElement('tr');
  if(m.stale)tr.className='stale';
  for(const value of [m.market,m.symbol,m.ticker?.last,m.quote?.bid,m.quote?.ask,m.ticker?.change24h,m.stale?'Waiting for updates':'Live']){
   const td=document.createElement('td');
   td.textContent=value??'';
   tr.appendChild(td);
  }
  rows.appendChild(tr);
 }
};
events.onerror=()=>{status.textContent='Connection lost. Reconnecting';};
</script>
</html>`;

export async function serve(
  stream: GateMarketStream,
  port: number,
): Promise<Server> {
  const clients = new Set<ServerResponse>();
  const server = createServer((req, res) => {
    if (req.method !== 'GET') {
      res.writeHead(405).end();
      return;
    }
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname === '/') {
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
      });
      res.end(dashboard);
    } else if (url.pathname === '/snapshot') {
      res.writeHead(200, {
        'content-type': 'application/json',
        'cache-control': 'no-store',
      });
      res.end(JSON.stringify(stream.snapshot()));
    } else if (url.pathname === '/events') {
      if (clients.size >= 50) {
        res.writeHead(503).end('Too many clients');
        return;
      }
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-store',
        connection: 'keep-alive',
      });
      clients.add(res);
      res.write('data: ' + JSON.stringify(stream.snapshot()) + '\n\n');
      req.on('close', () => clients.delete(res));
    } else {
      res.writeHead(404).end();
    }
  });
  const timer = setInterval(() => {
    if (!clients.size) return;
    const data = 'data: ' + JSON.stringify(stream.snapshot()) + '\n\n';
    for (const client of clients) {
      if (client.writableLength > 1024 * 1024) {
        client.destroy();
        clients.delete(client);
      } else {
        client.write(data);
      }
    }
  }, 1000);
  server.on('close', () => clearInterval(timer));
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
  return server;
}

function integer(
  value: string,
  name: string,
  min: number,
  max: number,
): number {
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < min || n > max)
    throw new Error(name + ' must be an integer from ' + min + ' to ' + max);
  return n;
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      market: { type: 'string', default: 'both' },
      symbols: { type: 'string', default: 'BTC_USDT,ETH_USDT' },
      channels: { type: 'string', default: channels.join(',') },
      interval: { type: 'string', default: '1m' },
      seconds: { type: 'string', default: '30' },
      port: { type: 'string', default: '8787' },
      record: { type: 'string' },
      private: { type: 'boolean', default: false },
      'account-output': { type: 'string' },
      'unsubscribe-trades-after': { type: 'string' },
      testnet: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help) {
    console.log(
      'Usage: node gateio-websocket-service.ts [--market spot|futures|both] [--symbols BTC_USDT,ETH_USDT] [--channels tickers,book,depth,trades,candles] [--interval 1m] [--seconds 30] [--record market.ndjson] [--private] [--testnet] ',
    );
    console.log(
      'Run a dashboard with: node gateio-websocket-service.ts serve --port 8787 --seconds 0',
    );
    return;
  }
  const command = positionals[0] ?? 'watch';
  if (command !== 'watch' && command !== 'serve')
    throw new Error('Command must be watch or serve.');
  const markets: Market[] =
    values.market === 'both'
      ? ['spot', 'futures']
      : values.market === 'spot' || values.market === 'futures'
        ? [values.market]
        : [];
  if (!markets.length)
    throw new Error('--market must be spot, futures or both.');
  const symbols = [
    ...new Set(values.symbols.split(',').map((s) => s.trim().toUpperCase())),
  ];
  if (
    !symbols.length ||
    symbols.length > 10 ||
    symbols.some((s) => !/^[A-Z0-9]+_[A-Z0-9]+$/.test(s))
  )
    throw new Error('--symbols needs 1 to 10 pairs such as BTC_USDT,ETH_USDT.');
  if (markets.includes('futures') && symbols.some((s) => !s.endsWith('_USDT')))
    throw new Error('Futures streams require USDT contracts.');
  const selected = [...new Set(values.channels.split(','))];
  const chosen = selected.map((channel) => {
    const found = channels.find((item) => item === channel);
    if (!found) throw new Error('Unknown channel: ' + channel);
    return found;
  });
  if (!Object.prototype.hasOwnProperty.call(intervals, values.interval))
    throw new Error(
      '--interval must be one of ' + Object.keys(intervals).join(', '),
    );
  const interval = values.interval as Interval;
  const seconds = integer(values.seconds, '--seconds', 0, 86400);
  const port = integer(values.port, '--port', 0, 65535);
  const unsubscribeAfter =
    values['unsubscribe-trades-after'] === undefined
      ? undefined
      : integer(
          values['unsubscribe-trades-after'],
          '--unsubscribe-trades-after',
          1,
          86400,
        );

  let account: GateAccountStream | undefined;
  if (values.private) {
    const apiKey = process.env.GATEIO_API_KEY;
    const apiSecret = process.env.GATEIO_API_SECRET;
    if (!apiKey || !apiSecret)
      throw new Error(
        '--private requires GATEIO_API_KEY and GATEIO_API_SECRET.',
      );
    const credentials = { apiKey, apiSecret, useTestnet: values.testnet };
    account = new GateAccountStream(
      new WebsocketClient(credentials),
      new RestClient(credentials, { timeout: 10000 }),
      symbols,
    );
  } else if (values['account-output']) {
    throw new Error('--account-output requires --private.');
  }

  const stream = new GateMarketStream({
    markets,
    symbols,
    channels: chosen,
    interval,
    testnet: values.testnet,
    ...(values.record ? { record: values.record } : {}),
  });
  let server: Server | undefined;
  let timer: NodeJS.Timeout | undefined;
  let printer: NodeJS.Timeout | undefined;
  let unsubscribeTimer: NodeJS.Timeout | undefined;
  let retry: NodeJS.Timeout | undefined;
  let stop = () => {};
  const stopped = new Promise<void>((resolve) => {
    stop = resolve;
  });
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  const output = values['account-output'];

  async function saveAccount(): Promise<void> {
    if (!account || !output) return;
    const temporary = output + '.' + process.pid + '.tmp';
    await writeFile(temporary, JSON.stringify(account.snapshot(), null, 2), {
      mode: 0o600,
    });
    await rename(temporary, output);
  }

  let saving = Promise.resolve();
  try {
    await stream.start(() => {
      process.exitCode = 1;
      stop();
    });
    account?.start();
    if (command === 'serve') {
      server = await serve(stream, port);
      console.error(
        'Dashboard: http://127.0.0.1:' + (server.address() as AddressInfo).port,
      );
    }
    if (seconds > 0) timer = setTimeout(stop, seconds * 1000);
    if (unsubscribeAfter !== undefined)
      unsubscribeTimer = setTimeout(
        () => stream.unsubscribe('trades'),
        unsubscribeAfter * 1000,
      );
    printer = setInterval(() => {
      if (command === 'watch') {
        for (const m of stream.snapshot().markets) {
          console.log(
            JSON.stringify({
              market: m.market,
              symbol: m.symbol,
              last: m.ticker?.last ?? null,
              bid: m.quote?.bid ?? null,
              ask: m.quote?.ask ?? null,
              trades: m.trades.length,
              candles: m.candles.length,
              stale: m.stale,
            }),
          );
        }
      }
      saving = saving.then(saveAccount).catch((error: unknown) => {
        console.error('Could not save account state:', errorText(error));
        process.exitCode = 1;
        stop();
      });
    }, 5000);
    if (account) {
      const privateStream = account;
      retry = setInterval(() => {
        if (privateStream.snapshot().stale) void privateStream.synchronise();
      }, 15000);
    }
    await stopped;
  } finally {
    clearTimeout(timer);
    clearTimeout(unsubscribeTimer);
    clearInterval(printer);
    clearInterval(retry);
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
    const final = stream.snapshot();
    if (final.subscriptions.some((s) => s.status !== 'confirmed')) {
      console.error(
        'Subscriptions not confirmed:',
        JSON.stringify(
          final.subscriptions.filter((s) => s.status !== 'confirmed'),
        ),
      );
      process.exitCode = 1;
    }
    if (account?.snapshot().stale) process.exitCode = 1;
    await saving;
    account?.stop();
    await stream.close();
    await saveAccount();
    if (server) {
      const active = server;
      active.closeAllConnections();
      await new Promise<void>((resolve) => active.close(() => resolve()));
    }
    console.error(
      JSON.stringify({
        stopped: true,
        subscriptions: final.subscriptions.length,
        markets: final.markets.map((m) => ({
          market: m.market,
          symbol: m.symbol,
          ticker: m.ticker !== null,
          quote: m.quote !== null,
          book: m.book !== null,
          trades: m.trades.length,
          candles: m.candles.length,
        })),
        droppedRecords: final.droppedRecords,
      }),
    );
  }
}

if (
  process.argv[1] &&
  /^gateio-websocket-service\.(ts|mts|js|cjs)$/.test(basename(process.argv[1]))
) {
  main().then(
    () => process.exit(process.exitCode ?? 0),
    (error: unknown) => {
      console.error(errorText(error));
      process.exit(1);
    },
  );
}
