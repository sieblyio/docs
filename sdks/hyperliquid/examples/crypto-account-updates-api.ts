import { closeSync, fchmodSync, openSync, writeSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { createServer, type Server, type ServerResponse } from 'node:http';
import { pathToFileURL } from 'node:url';
import {
  RestClient as HyperliquidRest,
  WebsocketClient as HyperliquidWebsocket,
  type OpenOrder,
  type UserFill,
  type WebsocketSubscription,
} from '@siebly/hyperliquid-api';
import {
  WebsocketAPIClient as BinanceWebsocketAPI,
  WS_KEY_MAP as BinanceKeys,
} from 'binance';
import { WebsocketClient as BybitWebsocket } from 'bybit-api';
import { WebsocketClient as OkxWebsocket } from 'okx-api';
import {
  WebsocketClientV3 as BitgetWebsocket,
  WS_KEY_MAP as BitgetKeys,
} from 'bitget-api';
import { WebsocketClient as KucoinWebsocket } from 'kucoin-api';
import { WebsocketClient as GateWebsocket } from 'gateio-api';
import {
  WebsocketClient as CoinbaseWebsocket,
  WS_KEY_MAP as CoinbaseKeys,
} from 'coinbase-api';
import {
  WebsocketClient as KrakenWebsocket,
  WS_KEY_MAP as KrakenKeys,
} from '@siebly/kraken-api';
import { WebsocketClient as HtxWebsocket } from '@siebly/htx-api';

const credentialsByExchange = {
  hyperliquid: ['HYPERLIQUID_ACCOUNT_ADDRESS'],
  binance: ['BINANCE_API_KEY', 'BINANCE_API_SECRET'],
  bybit: ['BYBIT_API_KEY', 'BYBIT_API_SECRET'],
  okx: ['OKX_API_KEY', 'OKX_API_SECRET', 'OKX_API_PASSPHRASE'],
  bitget: ['BITGET_API_KEY', 'BITGET_API_SECRET', 'BITGET_API_PASSPHRASE'],
  kucoin: ['KUCOIN_API_KEY', 'KUCOIN_API_SECRET', 'KUCOIN_API_PASSPHRASE'],
  gateio: ['GATEIO_API_KEY', 'GATEIO_API_SECRET'],
  coinbase: ['COINBASE_API_KEY', 'COINBASE_API_SECRET'],
  kraken: ['KRAKEN_API_KEY', 'KRAKEN_API_SECRET'],
  htx: ['HTX_API_KEY', 'HTX_API_SECRET'],
} as const;

export type Exchange = keyof typeof credentialsByExchange;
export type Category = 'orders' | 'fills' | 'balances' | 'positions' | 'ledger';
type Env = Record<string, string | undefined>;
type Obj = Record<string, unknown>;

const exchanges = Object.keys(credentialsByExchange).filter(isExchange);
function isExchange(value: string): value is Exchange {
  return Object.hasOwn(credentialsByExchange, value);
}

export interface Detail {
  kind: 'order' | 'fill';
  orderId: string | null;
  tradeId: string | null;
  symbol: string | null;
  side: 'buy' | 'sell' | null;
  status: string | null;
  price: string | null;
  quantity: string | null;
  filledQuantity: string | null;
}

export interface NormalisedMessage {
  exchange: Exchange;
  channel: string;
  category: Category;
  snapshot: boolean;
  details: Detail[];
  data: unknown;
}

export interface AccountEvent extends NormalisedMessage {
  sequence: number;
  receivedAt: string;
}

function obj(value: unknown): Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Obj)
    : {};
}
function list(value: unknown): Obj[] {
  if (Array.isArray(value)) return value.map(obj);
  return typeof value === 'object' && value !== null ? [obj(value)] : [];
}
function str(value: unknown): string | null {
  if (typeof value === 'string') return value === '' ? null : value;
  if (typeof value === 'number' || typeof value === 'bigint')
    return String(value);
  return null;
}
function side(value: unknown): Detail['side'] {
  const s = str(value)?.toLowerCase();
  if (s === 'buy' || s === 'b') return 'buy';
  if (s === 'sell' || s === 'a') return 'sell';
  return null;
}

interface Fields {
  orderId?: unknown;
  tradeId?: unknown;
  symbol?: unknown;
  side?: unknown;
  status?: unknown;
  price?: unknown;
  quantity?: unknown;
  filledQuantity?: unknown;
}
function detail(kind: Detail['kind'], f: Fields): Detail {
  return {
    kind,
    orderId: str(f.orderId),
    tradeId: str(f.tradeId),
    symbol: str(f.symbol),
    side: side(f.side),
    status: str(f.status),
    price: str(f.price),
    quantity: str(f.quantity),
    filledQuantity: str(f.filledQuantity),
  };
}

const channelCategories: Record<Exchange, Record<string, Category>> = {
  hyperliquid: {
    orderUpdates: 'orders',
    userFills: 'fills',
    allDexsClearinghouseState: 'positions',
    spotState: 'balances',
    userFundings: 'ledger',
    userNonFundingLedgerUpdates: 'ledger',
  },
  binance: {
    executionReport: 'orders',
    listStatus: 'orders',
    outboundAccountPosition: 'balances',
    balanceUpdate: 'balances',
  },
  bybit: {
    order: 'orders',
    execution: 'fills',
    position: 'positions',
    wallet: 'balances',
  },
  okx: { orders: 'orders', account: 'balances', positions: 'positions' },
  bitget: {
    order: 'orders',
    fill: 'fills',
    account: 'balances',
    position: 'positions',
  },
  kucoin: {
    '/spotMarket/tradeOrdersV2': 'orders',
    '/account/balance': 'balances',
  },
  gateio: {
    'spot.orders': 'orders',
    'spot.usertrades': 'fills',
    'spot.balances': 'balances',
  },
  coinbase: { user: 'orders' },
  kraken: { executions: 'orders', balances: 'balances' },
  htx: {
    orders: 'orders',
    'trade.clearing': 'fills',
    'accounts.update': 'balances',
  },
};

function channelOf(exchange: Exchange, m: Obj): string | null {
  switch (exchange) {
    case 'hyperliquid':
    case 'coinbase':
      return str(m.channel);
    case 'kraken':
      return str(m.channel);
    case 'binance':
      return str(m.e);
    case 'bybit':
      return str(m.topic);
    case 'kucoin':
      return str(m.topic);
    case 'okx':
      return str(obj(m.arg).channel);
    case 'bitget':
      return str(obj(m.arg).topic) ?? str(obj(m.arg).channel);
    case 'gateio':
      return m.event === undefined || m.event === 'update'
        ? str(m.channel)
        : null;
    case 'htx':
      if (m.action !== undefined && m.action !== 'push') return null;
      return str(m.ch);
  }
}

function extract(exchange: Exchange, channel: string, d: Obj): Detail[] {
  switch (exchange) {
    case 'hyperliquid': {
      if (channel === 'orderUpdates') {
        const o: Partial<OpenOrder> = obj(d.order);
        return [
          detail('order', {
            orderId: o.oid,
            symbol: o.coin,
            side: o.side,
            status: d.status,
            price: o.limitPx,
            quantity: o.origSz,
          }),
        ];
      }
      if (channel === 'userFills') {
        const f: Partial<UserFill> = d;
        return [
          detail('fill', {
            orderId: f.oid,
            tradeId:
              f.tid === undefined ? null : String(f.coin) + ':' + String(f.tid),
            symbol: f.coin,
            side: f.side,
            price: f.px,
            quantity: f.sz,
          }),
        ];
      }
      break;
    }
    case 'binance':
      if (channel === 'executionReport') {
        const result = [
          detail('order', {
            orderId: d.i,
            symbol: d.s,
            side: d.S,
            status: d.X,
            price: d.p,
            quantity: d.q,
            filledQuantity: d.z,
          }),
        ];
        if (d.x === 'TRADE') {
          result.push(
            detail('fill', {
              orderId: d.i,
              tradeId:
                d.t === undefined ? null : String(d.s) + ':' + String(d.t),
              symbol: d.s,
              side: d.S,
              price: d.L,
              quantity: d.l,
            }),
          );
        }
        return result;
      }
      break;
    case 'bybit':
      if (channel === 'order') {
        return [
          detail('order', {
            orderId: d.orderId,
            symbol: d.symbol,
            side: d.side,
            status: d.orderStatus,
            price: d.price,
            quantity: d.qty,
            filledQuantity: d.cumExecQty,
          }),
        ];
      }
      if (channel === 'execution' && d.execType === 'Trade') {
        return [
          detail('fill', {
            orderId: d.orderId,
            tradeId:
              d.execId === undefined
                ? null
                : String(d.category) + ':' + String(d.execId),
            symbol: d.symbol,
            side: d.side,
            price: d.execPrice,
            quantity: d.execQty,
          }),
        ];
      }
      break;
    case 'okx':
      if (channel === 'orders') {
        const result = [
          detail('order', {
            orderId: d.ordId,
            symbol: d.instId,
            side: d.side,
            status: d.state,
            price: d.px,
            quantity: d.sz,
            filledQuantity: d.accFillSz,
          }),
        ];
        if (str(d.tradeId) && Number(d.fillSz) > 0) {
          result.push(
            detail('fill', {
              orderId: d.ordId,
              tradeId: String(d.instId) + ':' + String(d.tradeId),
              symbol: d.instId,
              side: d.side,
              price: d.fillPx,
              quantity: d.fillSz,
            }),
          );
        }
        return result;
      }
      break;
    case 'bitget':
      if (channel === 'order') {
        return [
          detail('order', {
            orderId: d.orderId,
            symbol: d.symbol,
            side: d.side,
            status: d.orderStatus,
            price: d.price,
            quantity: d.qty,
            filledQuantity: d.cumExecQty,
          }),
        ];
      }
      if (channel === 'fill') {
        return [
          detail('fill', {
            orderId: d.orderId,
            tradeId:
              d.execId === undefined
                ? null
                : String(d.category ?? '') +
                  ':' +
                  String(d.symbol ?? '') +
                  ':' +
                  String(d.execId),
            symbol: d.symbol,
            side: d.side,
            price: d.execPrice,
            quantity: d.execQty,
          }),
        ];
      }
      break;
    case 'kucoin':
      if (channel === '/spotMarket/tradeOrdersV2') {
        const result = [
          detail('order', {
            orderId: d.orderId,
            symbol: d.symbol,
            side: d.side,
            status: d.type,
            price: d.price,
            quantity: d.size,
            filledQuantity: d.filledSize,
          }),
        ];
        if (str(d.tradeId) && Number(d.matchSize) > 0) {
          result.push(
            detail('fill', {
              orderId: d.orderId,
              tradeId: String(d.symbol) + ':' + String(d.tradeId),
              symbol: d.symbol,
              side: d.side,
              price: d.matchPrice,
              quantity: d.matchSize,
            }),
          );
        }
        return result;
      }
      break;
    case 'gateio':
      if (channel === 'spot.orders') {
        return [
          detail('order', {
            orderId: d.id,
            symbol: d.currency_pair,
            side: d.side,
            status: d.finish_as ?? d.event,
            price: d.price,
            quantity: d.amount,
            filledQuantity: d.filled_amount,
          }),
        ];
      }
      if (channel === 'spot.usertrades') {
        return [
          detail('fill', {
            orderId: d.order_id,
            tradeId:
              d.id === undefined
                ? null
                : String(d.currency_pair) + ':' + String(d.id),
            symbol: d.currency_pair,
            side: d.side,
            price: d.price,
            quantity: d.amount,
          }),
        ];
      }
      break;
    case 'coinbase':
      return [
        detail('order', {
          orderId: d.order_id,
          symbol: d.product_id,
          side: d.order_side,
          status: d.status,
          price: d.limit_price,
          filledQuantity: d.cumulative_quantity,
        }),
      ];
    case 'kraken':
      if (channel === 'executions') {
        if (d.exec_type === 'trade') {
          return [
            detail('fill', {
              orderId: d.order_id,
              tradeId: d.exec_id,
              symbol: d.symbol,
              side: d.side,
              status: d.order_status,
              price: d.last_price,
              quantity: d.last_qty,
              filledQuantity: d.cum_qty,
            }),
          ];
        }
        return [
          detail('order', {
            orderId: d.order_id,
            symbol: d.symbol,
            side: d.side,
            status: d.order_status,
            price: d.limit_price,
            quantity: d.order_qty,
            filledQuantity: d.cum_qty,
          }),
        ];
      }
      break;
    case 'htx':
      if (channel.startsWith('orders#')) {
        return [
          detail('order', {
            orderId: d.orderId,
            symbol: d.symbol,
            side: d.orderSide,
            status: d.orderStatus,
            price: d.orderPrice,
            quantity: d.orderSize,
          }),
        ];
      }
      if (channel.startsWith('trade.clearing#')) {
        if (str(d.tradeVolume) === null || Number(d.tradeVolume) === 0)
          return [];
        return [
          detail('fill', {
            orderId: d.orderId,
            tradeId:
              d.tradeId === undefined
                ? null
                : String(d.symbol) + ':' + String(d.tradeId),
            symbol: d.symbol,
            side: d.orderSide,
            status: d.orderStatus,
            price: d.tradePrice,
            quantity: d.tradeVolume,
          }),
        ];
      }
      break;
  }
  return [];
}

export function normalise(
  exchange: Exchange,
  message: unknown,
): NormalisedMessage[] {
  if (Array.isArray(message))
    return message.flatMap((item) => normalise(exchange, item));
  const m = obj(message);
  const channel = channelOf(exchange, m);
  if (!channel) return [];
  const key = exchange === 'htx' ? channel.split('#')[0] : channel;
  const categories = channelCategories[exchange];
  if (!Object.hasOwn(categories, key)) return [];
  const category = categories[key];

  if (exchange === 'coinbase') {
    return list(m.events).map((event) => ({
      exchange,
      channel,
      category,
      snapshot: event.type === 'snapshot',
      details: list(event.orders).flatMap((d) => extract(exchange, channel, d)),
      data: event,
    }));
  }

  let data: unknown = m.data ?? m;
  let rows: Obj[] = [];
  let snapshot = m.action === 'snapshot' || m.type === 'snapshot';

  if (exchange === 'hyperliquid') {
    data = m.data;
    const h = obj(m.data);
    snapshot =
      snapshot ||
      h.isSnapshot === true ||
      channel === 'allDexsClearinghouseState' ||
      channel === 'spotState';
    if (channel === 'orderUpdates') rows = list(m.data);
    if (channel === 'userFills') rows = list(h.fills);
  } else if (exchange === 'binance') {
    data = m;
    rows = [m];
  } else if (exchange === 'gateio') {
    data = m.result;
    rows = list(m.result);
  } else {
    rows = list(m.data);
  }

  if (
    exchange === 'kraken' &&
    rows.length > 0 &&
    rows.every((row) => row.exec_type === 'trade')
  ) {
    return [
      {
        exchange,
        channel,
        category: 'fills',
        snapshot,
        details: rows.flatMap((d) => extract(exchange, channel, d)),
        data,
      },
    ];
  }
  return [
    {
      exchange,
      channel,
      category,
      snapshot,
      details: rows.flatMap((d) => extract(exchange, channel, d)),
      data,
    },
  ];
}

export interface ConnectionState {
  connection:
    | 'starting'
    | 'subscribed'
    | 'receiving'
    | 'interrupted'
    | 'restored'
    | 'error'
    | 'closed';
  needsReconciliation: boolean;
  events: number;
  duplicates: number;
  reconnects: number;
  errors: number;
  lastEventAt: string | null;
}

export class AccountStore {
  readonly states = new Map<Exchange, ConnectionState>();
  readonly recent: AccountEvent[] = [];
  readonly orders = new Map<
    string,
    Detail & { exchange: Exchange; receivedAt: string }
  >();
  private readonly fills = new Set<string>();
  private sequence = 0;
  private fd: number | null = null;
  private readonly listeners = new Set<(event: AccountEvent) => void>();

  constructor(selected: Exchange[], file?: string) {
    for (const exchange of selected) {
      this.states.set(exchange, {
        connection: 'starting',
        needsReconciliation: true,
        events: 0,
        duplicates: 0,
        reconnects: 0,
        errors: 0,
        lastEventAt: null,
      });
    }
    if (file) {
      // Create a new file so an earlier recording is never overwritten.
      this.fd = openSync(file, 'wx', 0o600);
      fchmodSync(this.fd, 0o600);
    }
  }

  private write(value: unknown): void {
    if (this.fd === null) return;
    const buffer = Buffer.from(JSON.stringify(value) + '\n');
    let offset = 0;
    while (offset < buffer.length) offset += writeSync(this.fd, buffer, offset);
  }

  state(exchange: Exchange, connection: ConnectionState['connection']): void {
    const state = this.states.get(exchange);
    if (!state) return;
    state.connection = connection;
    if (connection === 'interrupted') state.reconnects++;
    if (connection === 'error') state.errors++;
    if (
      connection === 'interrupted' ||
      connection === 'restored' ||
      connection === 'error'
    ) {
      state.needsReconciliation = true;
      this.write({
        type: 'connection',
        exchange,
        connection,
        receivedAt: new Date().toISOString(),
      });
    }
  }

  onEvent(listener: (event: AccountEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  add(message: NormalisedMessage): AccountEvent | null {
    const state = this.states.get(message.exchange);
    if (!state) return null;
    const details: Detail[] = [];
    for (const d of message.details) {
      if (d.kind === 'fill' && d.tradeId !== null) {
        const key = JSON.stringify([message.exchange, d.tradeId]);
        if (this.fills.has(key)) {
          state.duplicates++;
          continue;
        }
        this.fills.add(key);
        if (this.fills.size > 10_000) {
          const first = this.fills.values().next().value;
          if (first !== undefined) this.fills.delete(first);
        }
      }
      details.push(d);
    }
    if (
      message.category === 'fills' &&
      message.details.length > 0 &&
      details.length === 0
    ) {
      return null;
    }
    const receivedAt = new Date().toISOString();
    const event: AccountEvent = {
      ...message,
      details,
      sequence: ++this.sequence,
      receivedAt,
    };
    for (const d of details) {
      if (d.kind !== 'order' || d.orderId === null) continue;
      const key = JSON.stringify([event.exchange, d.orderId]);
      const previous = this.orders.get(key);
      // Keep streamed state if the REST snapshot arrives after a WebSocket update.
      if (previous && message.channel === 'rest.openOrders') continue;
      const merged = {
        ...previous,
        exchange: event.exchange,
        receivedAt,
      } as Detail & { exchange: Exchange; receivedAt: string };
      for (const [field, value] of Object.entries(d)) {
        if (value !== null) Object.assign(merged, { [field]: value });
      }
      // Kraken can omit some order fields from later updates.
      this.orders.delete(key);
      this.orders.set(key, merged);
      if (this.orders.size > 1_000) {
        const first = this.orders.keys().next().value;
        if (first !== undefined) this.orders.delete(first);
      }
    }
    this.write({ type: 'account', ...event });
    state.events++;
    state.lastEventAt = receivedAt;
    state.connection = 'receiving';
    this.recent.push(event);
    if (this.recent.length > 200) this.recent.shift();
    for (const listener of this.listeners) listener(event);
    return event;
  }

  close(): void {
    if (this.fd !== null) {
      closeSync(this.fd);
      this.fd = null;
    }
  }
}

function required(env: Env, name: string): string {
  const value = env[name];
  if (!value) throw new Error('Set ' + name + '.');
  return value;
}

export function selectExchanges(env: Env, requested?: string): Exchange[] {
  let selected: Exchange[];
  if (requested === 'all') {
    selected = [...exchanges];
  } else if (requested) {
    selected = [
      ...new Set(
        requested.split(',').map((value) => {
          const name = value.trim().toLowerCase();
          if (!isExchange(name)) throw new Error('Unknown exchange: ' + name);
          return name;
        }),
      ),
    ];
  } else {
    selected = exchanges.filter((exchange) =>
      credentialsByExchange[exchange].some((name) => Boolean(env[name])),
    );
  }
  if (selected.length === 0) {
    throw new Error(
      'Configure a Hyperliquid account address or credentials for at least one exchange.',
    );
  }
  for (const exchange of selected) {
    for (const name of credentialsByExchange[exchange]) required(env, name);
  }
  if (
    selected.includes('hyperliquid') &&
    !/^0x[\da-fA-F]{40}$/.test(required(env, 'HYPERLIQUID_ACCOUNT_ADDRESS'))
  ) {
    throw new Error('HYPERLIQUID_ACCOUNT_ADDRESS must be a 0x address.');
  }
  if (selected.includes('bybit') && env.BYBITTRACE) {
    throw new Error('Unset BYBITTRACE to keep signed requests out of logs.');
  }
  return selected;
}

interface Connection {
  close(): void | Promise<void>;
}
interface Handlers {
  message(value: unknown): void;
  interrupted(): void;
  restored(): void;
  error(): void;
  ended(): void;
  authenticated(): void;
  response(value: unknown): void;
}

// The SDKs have different typed event maps. Keep listener registration in one place.
function listen(
  source: unknown,
  handlers: Handlers,
  dataEvent: 'message' | 'update',
): void {
  const emitter = source as {
    on(event: string, listener: (value: unknown) => void): unknown;
  };
  emitter.on(dataEvent, handlers.message);
  emitter.on('exception', handlers.error);
  emitter.on('reconnect', handlers.interrupted);
  emitter.on('reconnecting', handlers.interrupted);
  emitter.on('reconnected', handlers.restored);
  emitter.on('authenticated', handlers.authenticated);
  emitter.on('response', handlers.response);
}

function rejected(exchange: Exchange, value: unknown): boolean {
  const m = obj(value);
  if (exchange === 'htx' || exchange === 'hyperliquid') {
    if (m.action === 'sub' && typeof m.code === 'number') return m.code !== 200;
    return false;
  }
  return (
    m.success === false ||
    m.event === 'error' ||
    m.type === 'error' ||
    (exchange === 'gateio' && m.error !== undefined && m.error !== null)
  );
}

async function connect(
  exchange: Exchange,
  env: Env,
  testnet: boolean,
  handlers: Handlers,
  track: (connection: Connection) => void,
): Promise<void> {
  const get = (name: string) => required(env, name);
  switch (exchange) {
    case 'hyperliquid': {
      const user = get('HYPERLIQUID_ACCOUNT_ADDRESS');
      const ws = new HyperliquidWebsocket({ testnet });
      track({ close: () => ws.closeAll() });
      listen(ws, handlers, 'message');
      await ws.subscribe([
        { type: 'orderUpdates', user } satisfies WebsocketSubscription,
        { type: 'userFills', user },
        { type: 'allDexsClearinghouseState', user },
        { type: 'spotState', user },
        { type: 'userFundings', user },
        { type: 'userNonFundingLedgerUpdates', user },
      ]);
      break;
    }
    case 'binance': {
      const api = new BinanceWebsocketAPI({
        api_key: get('BINANCE_API_KEY'),
        api_secret: get('BINANCE_API_SECRET'),
        beautify: false,
        testnet,
      });
      track({ close: () => api.disconnectAll() });
      listen(api.getWSClient(), handlers, 'message');
      await api.subscribeUserDataStream(BinanceKeys.mainWSAPI);
      break;
    }
    case 'bybit': {
      const ws = new BybitWebsocket({
        key: get('BYBIT_API_KEY'),
        secret: get('BYBIT_API_SECRET'),
        testnet,
      });
      track({ close: () => ws.closeAll(true) });
      listen(ws, handlers, 'update');
      await Promise.all(
        ws.subscribeV5(['order', 'execution', 'position', 'wallet'], 'linear'),
      );
      break;
    }
    case 'okx': {
      const ws = new OkxWebsocket({
        accounts: [
          {
            apiKey: get('OKX_API_KEY'),
            apiSecret: get('OKX_API_SECRET'),
            apiPass: get('OKX_API_PASSPHRASE'),
          },
        ],
      });
      track({ close: () => ws.closeAll() });
      listen(ws, handlers, 'update');
      await Promise.all(
        ws.subscribe([
          { channel: 'orders', instType: 'ANY' },
          { channel: 'account' },
          { channel: 'positions', instType: 'ANY' },
        ]),
      );
      break;
    }
    case 'bitget': {
      const ws = new BitgetWebsocket({
        apiKey: get('BITGET_API_KEY'),
        apiSecret: get('BITGET_API_SECRET'),
        apiPass: get('BITGET_API_PASSPHRASE'),
      });
      track({ close: () => ws.closeAll() });
      listen(ws, handlers, 'update');
      await ws.subscribe(
        [
          { topic: 'account', payload: { instType: 'UTA' } },
          { topic: 'order', payload: { instType: 'UTA' } },
          { topic: 'fill', payload: { instType: 'UTA' } },
          { topic: 'position', payload: { instType: 'UTA' } },
        ],
        BitgetKeys.v3Private,
      );
      break;
    }
    case 'kucoin': {
      const ws = new KucoinWebsocket({
        apiKey: get('KUCOIN_API_KEY'),
        apiSecret: get('KUCOIN_API_SECRET'),
        apiPassphrase: get('KUCOIN_API_PASSPHRASE'),
      });
      track({ close: () => ws.closeAll() });
      listen(ws, handlers, 'update');
      await ws.subscribe(
        ['/account/balance', '/spotMarket/tradeOrdersV2'],
        'spotPrivateV1',
      );
      break;
    }
    case 'gateio': {
      const ws = new GateWebsocket({
        apiKey: get('GATEIO_API_KEY'),
        apiSecret: get('GATEIO_API_SECRET'),
        useTestnet: testnet,
      });
      track({ close: () => ws.closeAll() });
      listen(ws, handlers, 'update');
      const pair = env.GATEIO_CURRENCY_PAIR || 'BTC_USDT';
      await ws.subscribe(
        [
          'spot.balances',
          { topic: 'spot.orders', payload: [pair] },
          { topic: 'spot.usertrades', payload: [pair] },
        ],
        'spotV4',
      );
      break;
    }
    case 'coinbase': {
      const ws = new CoinbaseWebsocket({
        apiKey: get('COINBASE_API_KEY'),
        apiSecret: get('COINBASE_API_SECRET').replace(/\\n/g, '\n'),
      });
      track({ close: () => ws.closeAll() });
      listen(ws, handlers, 'update');
      await ws.subscribe(['user', 'heartbeats'], CoinbaseKeys.advTradeUserData);
      break;
    }
    case 'kraken': {
      const ws = new KrakenWebsocket({
        apiKey: get('KRAKEN_API_KEY'),
        apiSecret: get('KRAKEN_API_SECRET'),
      });
      track({ close: () => ws.closeAll() });
      listen(ws, handlers, 'message');
      await ws.subscribe(['executions', 'balances'], KrakenKeys.spotPrivateV2);
      break;
    }
    case 'htx': {
      const ws = new HtxWebsocket({
        apiKey: get('HTX_API_KEY'),
        apiSecret: get('HTX_API_SECRET'),
      });
      track({ close: () => ws.closeAll() });
      listen(ws, handlers, 'message');
      const symbol = (env.HTX_SYMBOL || 'btcusdt').toLowerCase();
      await ws.subscribe(
        [
          'accounts.update#2',
          'orders#' + symbol,
          'trade.clearing#' + symbol + '#0',
        ],
        'spotPrivateV2',
      );
      break;
    }
  }
}

const page = [
  '<!doctype html><html lang="en"><meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width,initial-scale=1">',
  '<title>Crypto account updates</title>',
  '<style>body{font:15px system-ui;margin:2rem}table{border-collapse:collapse;width:100%;margin-bottom:2rem}',
  'th,td{border-bottom:1px solid #ddd;padding:.4rem;text-align:left}</style>',
  '<h1>Crypto account updates</h1><h2>Connections</h2><div id="connections"></div>',
  '<h2>Orders</h2><div id="orders"></div><h2>Recent events</h2><div id="events"></div>',
  '<script>',
  'const token=location.hash.slice(1);',
  'function table(id,rows){const t=document.createElement("table");',
  'for(const row of rows){const tr=document.createElement("tr");',
  'for(const value of row){const td=document.createElement("td");td.textContent=value??"";',
  'tr.appendChild(td);}t.appendChild(tr);}document.getElementById(id).replaceChildren(t);}',
  'async function refresh(){try{const r=await fetch("/state",{headers:{Authorization:"Bearer "+token}});',
  'if(!r.ok)throw new Error("Unauthorised");const s=await r.json();',
  'table("connections",[["Exchange","Connection","Events","Duplicates","Reconcile"],',
  '...s.connections.map(([name,c])=>[name,c.connection,c.events,c.duplicates,c.needsReconciliation?"Yes":"No"])]);',
  'table("orders",[["Exchange","Order","Symbol","Side","Status","Filled"],',
  '...s.orders.map(o=>[o.exchange,o.orderId,o.symbol,o.side,o.status,o.filledQuantity])]);',
  'table("events",[["Time","Exchange","Category","Channel","Snapshot"],',
  '...s.events.map(e=>[e.receivedAt,e.exchange,e.category,e.channel,e.snapshot?"Yes":"No"])]);',
  '}catch(e){document.title="Crypto account updates: disconnected";}}',
  'refresh();setInterval(refresh,1000);',
  '</script></html>',
].join('');

export async function startDashboard(
  store: AccountStore,
  port: number,
): Promise<{
  server: Server;
  url: string;
  token: string;
  streams: Set<ServerResponse>;
}> {
  const token = randomBytes(24).toString('hex');
  const streams = new Set<ServerResponse>();
  const server = createServer((req, res) => {
    const address = server.address();
    const actualPort =
      address && typeof address === 'object' ? address.port : port;
    if (
      req.method !== 'GET' ||
      req.headers.host !== '127.0.0.1:' + actualPort
    ) {
      res.writeHead(403).end();
      return;
    }
    const headers = {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    };
    if (req.url === '/') {
      res
        .writeHead(200, {
          ...headers,
          'Content-Type': 'text/html; charset=utf-8',
        })
        .end(page);
      return;
    }
    if (req.headers.authorization !== 'Bearer ' + token) {
      res.writeHead(401, headers).end();
      return;
    }
    if (req.url === '/state') {
      const body = {
        connections: [...store.states],
        orders: [...store.orders.values()].reverse().slice(0, 100),
        events: store.recent
          .slice(-100)
          .reverse()
          .map((e) => ({
            receivedAt: e.receivedAt,
            exchange: e.exchange,
            category: e.category,
            channel: e.channel,
            snapshot: e.snapshot,
          })),
      };
      res
        .writeHead(200, { ...headers, 'Content-Type': 'application/json' })
        .end(JSON.stringify(body));
      return;
    }
    if (req.url === '/events') {
      res.writeHead(200, { ...headers, 'Content-Type': 'text/event-stream' });
      res.write(': connected\n\n');
      streams.add(res);
      const unsubscribe = store.onEvent((event) => {
        if (res.writableLength > 1_000_000) {
          res.destroy();
          return;
        }
        res.write('data: ' + JSON.stringify(event) + '\n\n');
      });
      res.on('close', () => {
        unsubscribe();
        streams.delete(res);
      });
      return;
    }
    res.writeHead(404, headers).end();
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
  const address = server.address();
  const actualPort =
    address && typeof address === 'object' ? address.port : port;
  return {
    server,
    url: 'http://127.0.0.1:' + actualPort + '/#' + token,
    token,
    streams,
  };
}

export async function readHyperliquidAccount(
  client: Pick<HyperliquidRest, 'getFrontendOpenOrders' | 'getUserFillsByTime'>,
  user: string,
  startTime: number,
) {
  const [openOrders, fills] = await Promise.all([
    client.getFrontendOpenOrders({ user }),
    client.getUserFillsByTime({ user, startTime }),
  ]);
  return {
    exchange: 'hyperliquid' as const,
    openOrders,
    fills,
    // Split a capped response into smaller time ranges before relying on it.
    possiblyIncomplete: fills.length >= 2000,
  };
}

function integer(
  value: string,
  name: string,
  min: number,
  max: number,
): number {
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < min || n > max) {
    throw new Error(
      name + ' must be an integer from ' + min + ' to ' + max + '.',
    );
  }
  return n;
}

export function parseOptions(args: string[]) {
  const options = {
    exchanges: undefined as string | undefined,
    seconds: 60,
    port: 8787,
    serve: false,
    testnet: false,
    output: undefined as string | undefined,
  };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--serve') options.serve = true;
    else if (arg === '--testnet') options.testnet = true;
    else if (['--exchanges', '--seconds', '--port', '--output'].includes(arg)) {
      const value = args[++i];
      if (value === undefined || value.startsWith('--'))
        throw new Error('Missing value for ' + arg + '.');
      if (arg === '--exchanges') options.exchanges = value;
      if (arg === '--seconds')
        options.seconds = integer(value, arg, 0, 2_000_000);
      if (arg === '--port') options.port = integer(value, arg, 0, 65535);
      if (arg === '--output') options.output = value;
    } else {
      throw new Error('Unknown argument: ' + arg);
    }
  }
  return options;
}

async function main(): Promise<void> {
  const options = parseOptions(process.argv.slice(2));
  const env = process.env;
  const selected = selectExchanges(env, options.exchanges);
  if (options.testnet) {
    const supported: Exchange[] = ['hyperliquid', 'binance', 'bybit', 'gateio'];
    const unsupported = selected.filter(
      (exchange) => !supported.includes(exchange),
    );
    if (unsupported.length) {
      throw new Error(
        'This program does not enable testnet for: ' +
          unsupported.join(', ') +
          '.',
      );
    }
  }

  const store = new AccountStore(selected, options.output);
  const connections: Connection[] = [];
  let dashboard: Awaited<ReturnType<typeof startDashboard>> | undefined;
  let stopped = false;
  let finish!: () => void;
  const finished = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const stop = () => {
    stopped = true;
    finish();
  };
  const timer =
    options.seconds > 0 ? setTimeout(stop, options.seconds * 1000) : undefined;
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);

  const startedAt = Date.now();
  const hyperliquid = selected.includes('hyperliquid')
    ? new HyperliquidRest({ testnet: options.testnet })
    : undefined;
  let recovery = Promise.resolve();

  function fail(exchange: Exchange, description: string): void {
    if (stopped) return;
    try {
      store.state(exchange, 'error');
      console.error(
        exchange +
          ': ' +
          description +
          '. Reconcile this account through REST.',
      );
    } catch {
      console.error('Could not record account updates.');
      process.exitCode = 1;
      stop();
    }
  }

  function record(message: NormalisedMessage): void {
    if (stopped) return;
    try {
      const event = store.add(message);
      if (event) {
        console.log(
          JSON.stringify({
            exchange: event.exchange,
            category: event.category,
            channel: event.channel,
            snapshot: event.snapshot,
            receivedAt: event.receivedAt,
            details: event.details,
          }),
        );
      }
    } catch {
      console.error('Could not record account updates.');
      process.exitCode = 1;
      stop();
    }
  }

  function reconcileHyperliquid(): void {
    if (!hyperliquid) return;
    recovery = recovery.then(async () => {
      if (stopped) return;
      try {
        const snapshot = await readHyperliquidAccount(
          hyperliquid,
          required(env, 'HYPERLIQUID_ACCOUNT_ADDRESS'),
          startedAt,
        );
        if (stopped) return;
        const orders = normalise('hyperliquid', {
          channel: 'orderUpdates',
          data: snapshot.openOrders.map((order) => ({ order, status: 'open' })),
        })[0];
        record({
          ...orders,
          channel: 'rest.openOrders',
          snapshot: true,
          data: snapshot.openOrders,
        });
        record({
          ...normalise('hyperliquid', {
            channel: 'userFills',
            data: { fills: snapshot.fills, isSnapshot: true },
          })[0],
          channel: 'rest.fills',
        });
        if (snapshot.possiblyIncomplete) {
          fail('hyperliquid', 'REST fill response reached its limit');
        } else {
          console.log(
            'Hyperliquid REST snapshot loaded for the default perpetual DEX and recent fills.',
          );
        }
      } catch {
        fail('hyperliquid', 'REST account snapshot failed');
      }
    });
  }

  try {
    if (options.serve) {
      dashboard = await startDashboard(store, options.port);
      console.log('Local dashboard: ' + dashboard.url);
    }

    for (const exchange of selected) {
      let interrupted = false;
      const handlers: Handlers = {
        message(value) {
          if (stopped) return;
          if (
            exchange === 'binance' &&
            obj(value).e === 'eventStreamTerminated'
          ) {
            handlers.ended();
            return;
          }
          if (
            (exchange === 'kraken' || exchange === 'htx') &&
            rejected(exchange, value)
          ) {
            fail(exchange, 'subscription rejected');
            return;
          }
          try {
            for (const message of normalise(exchange, value)) record(message);
          } catch {
            fail(exchange, 'could not read an account message');
          }
        },
        interrupted() {
          if (stopped || interrupted) return;
          interrupted = true;
          try {
            store.state(exchange, 'interrupted');
            console.error(
              exchange +
                ': connection interrupted; account state may be stale.',
            );
          } catch {
            process.exitCode = 1;
            stop();
          }
        },
        restored() {
          if (stopped) return;
          interrupted = false;
          try {
            store.state(exchange, 'restored');
            console.log(
              exchange +
                ': connection restored. Check missed orders and fills through REST.',
            );
            if (exchange === 'hyperliquid') reconcileHyperliquid();
          } catch {
            process.exitCode = 1;
            stop();
          }
        },
        error() {
          fail(
            exchange,
            'WebSocket error; check credentials, permissions and connection',
          );
        },
        ended() {
          fail(exchange, 'user data stream ended; restart the program');
        },
        authenticated() {
          if (!stopped) console.log(exchange + ': authenticated.');
        },
        response(value) {
          if (rejected(exchange, value))
            fail(exchange, 'subscription or request rejected');
        },
      };

      // Start connections independently so one failure does not stop the others.
      void connect(exchange, env, options.testnet, handlers, (connection) => {
        if (stopped)
          void Promise.resolve()
            .then(() => connection.close())
            .catch(() => undefined);
        else connections.push(connection);
      })
        .then(() => {
          if (stopped) return;
          const state = store.states.get(exchange);
          if (state && state.connection === 'starting')
            store.state(exchange, 'subscribed');
          if (exchange === 'hyperliquid') reconcileHyperliquid();
        })
        .catch(() => {
          process.exitCode = 1;
          fail(exchange, 'subscription setup failed');
        });
    }
    await finished;
  } finally {
    stopped = true;
    if (timer) clearTimeout(timer);
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
    const closed = await Promise.allSettled(
      connections.map(async (connection) => connection.close()),
    );
    if (closed.some((result) => result.status === 'rejected'))
      process.exitCode = 1;
    if (dashboard) {
      for (const stream of dashboard.streams) stream.end();
      dashboard.server.closeAllConnections();
      await new Promise<void>((resolve) =>
        dashboard?.server.close(() => resolve()),
      );
    }
    for (const exchange of selected)
      store.states.get(exchange)!.connection = 'closed';
    store.close();
    console.table(
      [...store.states].map(([exchange, state]) => ({
        exchange,
        events: state.events,
        duplicates: state.duplicates,
        reconnects: state.reconnects,
        errors: state.errors,
      })),
    );
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((error: unknown) => {
    console.error(
      error instanceof Error ? error.message : 'Account stream failed.',
    );
    process.exitCode = 1;
  });
}
