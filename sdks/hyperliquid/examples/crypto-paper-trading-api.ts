import {
  mkdir,
  open,
  readFile,
  rename,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import {
  RestClient as HyperliquidClient,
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

const EXCHANGES = [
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
type Exchange = (typeof EXCHANGES)[number];

interface Level {
  price: number;
  size: number;
}

interface Book {
  exchange: Exchange;
  symbol: string;
  quote: 'USD' | 'USDC' | 'USDT';
  market: 'spot' | 'perpetual';
  receivedAt: string;
  exchangeTime: string | null;
  bids: Level[];
  asks: Level[];
}

type RawBook = Omit<Book, 'exchange' | 'receivedAt' | 'exchangeTime'> & {
  time?: string | number;
};

function level(
  price: string | number | undefined,
  size: string | number | undefined,
): Level {
  const p = Number(price);
  const s = Number(size);
  if (
    price === undefined ||
    size === undefined ||
    price === '' ||
    size === '' ||
    !Number.isFinite(p) ||
    !Number.isFinite(s) ||
    p <= 0 ||
    s < 0
  ) {
    throw new Error('The exchange returned an invalid order book level');
  }
  return { price: p, size: s };
}

function pairs(rows: ReadonlyArray<ReadonlyArray<string | number>>): Level[] {
  return rows.map((row) => level(row[0], row[1]));
}

function required<T>(value: T | null | undefined, exchange: string): T {
  if (value === null || value === undefined) {
    throw new Error('No order book returned by ' + exchange);
  }
  return value;
}

async function requestBook(
  exchange: Exchange,
  asset: string,
  depth: number,
): Promise<RawBook> {
  const usdt = { quote: 'USDT', market: 'spot' } as const;
  switch (exchange) {
    case 'hyperliquid': {
      const params: GetOrderBookRequest = { coin: asset };
      const book: OrderBookResponse = required(
        await new HyperliquidClient().getOrderBook(params),
        exchange,
      );
      const [bids, asks] = book.levels;
      return {
        symbol: book.coin,
        quote: 'USDC',
        market:
          book.coin.startsWith('@') || book.coin.includes('/')
            ? 'spot'
            : 'perpetual',
        time: book.time,
        bids: bids.map((l) => level(l.px, l.sz)),
        asks: asks.map((l) => level(l.px, l.sz)),
      };
    }
    case 'binance': {
      const symbol = asset + 'USDT';
      const params: SpotOrderBookParams = { symbol, limit: depth };
      const book = await new BinanceClient().getOrderBook(params);
      return {
        ...usdt,
        symbol,
        bids: pairs(book.bids),
        asks: pairs(book.asks),
      };
    }
    case 'bybit': {
      const symbol = asset + 'USDT';
      const params: GetOrderbookParamsV5 = {
        category: 'spot',
        symbol,
        limit: depth,
      };
      const res = await new BybitClient().getOrderbook(params);
      if (res.retCode !== 0) throw new Error(res.retMsg);
      return {
        ...usdt,
        symbol,
        time: res.result.ts,
        bids: pairs(res.result.b),
        asks: pairs(res.result.a),
      };
    }
    case 'okx': {
      const symbol = asset + '-USDT';
      const [book] = await new OkxClient().getOrderBook({
        instId: symbol,
        sz: String(depth),
      });
      const data = required(book, exchange);
      return {
        ...usdt,
        symbol,
        time: data.ts,
        bids: pairs(data.bids),
        asks: pairs(data.asks),
      };
    }
    case 'bitget': {
      const symbol = asset + 'USDT';
      const res = await new BitgetClient().getSpotOrderBookDepth({
        symbol,
        type: 'step0',
        limit: String(depth),
      });
      const book = required(res.data, exchange);
      return {
        ...usdt,
        symbol,
        time: book.ts,
        bids: pairs(book.bids),
        asks: pairs(book.asks),
      };
    }
    case 'kucoin': {
      const symbol = asset + '-USDT';
      const res = await new KucoinClient().getOrderBookLevel100({ symbol });
      const book = required(res.data, exchange);
      return {
        ...usdt,
        symbol,
        time: book.time,
        bids: pairs(book.bids),
        asks: pairs(book.asks),
      };
    }
    case 'gateio': {
      const symbol = asset + '_USDT';
      const params: GetSpotOrderBookReq = {
        currency_pair: symbol,
        limit: depth,
      };
      const book = await new GateClient().getSpotOrderBook(params);
      return {
        ...usdt,
        symbol,
        time: book.update,
        bids: pairs(book.bids),
        asks: pairs(book.asks),
      };
    }
    case 'coinbase': {
      const symbol = asset + '-USD';
      const { pricebook } = await new CoinbaseClient().getPublicProductBook({
        product_id: symbol,
        limit: depth,
      });
      return {
        symbol,
        quote: 'USD',
        market: 'spot',
        time: pricebook.time,
        bids: pricebook.bids.map((l) => level(l.price, l.size)),
        asks: pricebook.asks.map((l) => level(l.price, l.size)),
      };
    }
    case 'kraken': {
      const pair = (asset === 'BTC' ? 'XBT' : asset) + 'USD';
      const params: SpotGetOrderBookParams = { pair, count: depth };
      const res = await new KrakenClient().getOrderBook(params);
      const [entry] = Object.entries(res.result);
      const [symbol, book] = required(entry, exchange);
      return {
        symbol,
        quote: 'USD',
        market: 'spot',
        bids: pairs(book.bids),
        asks: pairs(book.asks),
      };
    }
    case 'htx': {
      const symbol = asset.toLowerCase() + 'usdt';
      const params: SpotGetDepthReq = {
        symbol,
        type: 'step0',
        depth: [5, 10, 20, 30].find((n) => n >= depth),
      };
      const res = await new HtxClient().getMarketDepth(params);
      const book = required(res.tick, exchange);
      return {
        ...usdt,
        symbol,
        time: book.ts,
        bids: pairs(book.bids),
        asks: pairs(book.asks),
      };
    }
  }
}

async function fetchBook(
  exchange: Exchange,
  asset: string,
  depth: number,
): Promise<Book> {
  const { time, ...raw } = await requestBook(exchange, asset, depth);
  const positive = (l: Level) => l.size > 0;
  const bids = raw.bids
    .filter(positive)
    .sort((a, b) => b.price - a.price)
    .slice(0, depth);
  const asks = raw.asks
    .filter(positive)
    .sort((a, b) => a.price - b.price)
    .slice(0, depth);
  if (!bids.length || !asks.length)
    throw new Error('The order book has an empty side');
  let exchangeTime: string | null = null;
  if (time !== undefined && time !== '') {
    const date = new Date(
      typeof time === 'string' && /^\d+$/.test(time) ? Number(time) : time,
    );
    if (Number.isFinite(date.getTime())) exchangeTime = date.toISOString();
  }
  return {
    ...raw,
    exchange,
    receivedAt: new Date().toISOString(),
    exchangeTime,
    bids,
    asks,
  };
}

function isExchange(value: string): value is Exchange {
  return (EXCHANGES as readonly string[]).includes(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function positiveNumber(value: string, name: string): number {
  const n = Number(value);
  if (value.trim() === '' || !Number.isFinite(n) || n <= 0) {
    throw new Error('--' + name + ' must be a positive number');
  }
  return n;
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(new Error('Request timed out after ' + ms / 1000 + ' s')),
          ms,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
interface Position {
  asset: string;
  quantity: number;
  averagePrice: number;
}

interface PaperOrder {
  id: number;
  asset: string;
  side: 'buy' | 'sell';
  type: 'market' | 'limit';
  quantity: number;
  filled: number;
  limitPrice: number | null;
  status: 'open' | 'filled' | 'cancelled';
  createdAt: string;
  note: string;
}

interface Fill {
  orderId: number;
  time: string;
  asset: string;
  side: 'buy' | 'sell';
  quantity: number;
  price: number;
  value: number;
  realisedPnl: number;
}

interface PaperAccount {
  version: 1;
  exchange: Exchange;
  quote: Book['quote'];
  market: Book['market'];
  initialCash: number;
  cash: number;
  positions: Position[];
  orders: PaperOrder[];
  fills: Fill[];
}

const EPS = 1e-10;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown, min = -Infinity): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min;
}

function loadAccountState(text: string): PaperAccount {
  const data: unknown = JSON.parse(text);
  const invalid = () =>
    new Error('The paper account file has an invalid format');
  if (!isRecord(data)) throw invalid();
  const { exchange, quote, market } = data;
  if (
    data.version !== 1 ||
    typeof exchange !== 'string' ||
    !isExchange(exchange) ||
    (quote !== 'USD' && quote !== 'USDC' && quote !== 'USDT') ||
    (market !== 'spot' && market !== 'perpetual') ||
    !isFiniteNumber(data.initialCash, 0) ||
    !isFiniteNumber(data.cash) ||
    !Array.isArray(data.positions) ||
    !Array.isArray(data.orders) ||
    !Array.isArray(data.fills)
  )
    throw invalid();

  const positions: Position[] = data.positions.map((p: unknown) => {
    if (
      !isRecord(p) ||
      typeof p.asset !== 'string' ||
      !isFiniteNumber(p.quantity, 0) ||
      !isFiniteNumber(p.averagePrice, 0)
    )
      throw invalid();
    return {
      asset: p.asset,
      quantity: p.quantity,
      averagePrice: p.averagePrice,
    };
  });
  const orders: PaperOrder[] = data.orders.map((o: unknown) => {
    if (
      !isRecord(o) ||
      !isFiniteNumber(o.id, 1) ||
      typeof o.asset !== 'string' ||
      (o.side !== 'buy' && o.side !== 'sell') ||
      (o.type !== 'market' && o.type !== 'limit') ||
      !isFiniteNumber(o.quantity, 0) ||
      !isFiniteNumber(o.filled, 0) ||
      !(o.limitPrice === null || isFiniteNumber(o.limitPrice, 0)) ||
      (o.status !== 'open' &&
        o.status !== 'filled' &&
        o.status !== 'cancelled') ||
      typeof o.createdAt !== 'string' ||
      typeof o.note !== 'string'
    )
      throw invalid();
    return {
      id: o.id,
      asset: o.asset,
      side: o.side,
      type: o.type,
      quantity: o.quantity,
      filled: o.filled,
      limitPrice: o.limitPrice,
      status: o.status,
      createdAt: o.createdAt,
      note: o.note,
    };
  });
  const fills: Fill[] = data.fills.map((f: unknown) => {
    if (
      !isRecord(f) ||
      !isFiniteNumber(f.orderId, 1) ||
      typeof f.time !== 'string' ||
      typeof f.asset !== 'string' ||
      (f.side !== 'buy' && f.side !== 'sell') ||
      !isFiniteNumber(f.quantity, 0) ||
      !isFiniteNumber(f.price, 0) ||
      !isFiniteNumber(f.value, 0) ||
      !isFiniteNumber(f.realisedPnl)
    )
      throw invalid();
    return {
      orderId: f.orderId,
      time: f.time,
      asset: f.asset,
      side: f.side,
      quantity: f.quantity,
      price: f.price,
      value: f.value,
      realisedPnl: f.realisedPnl,
    };
  });
  return {
    version: 1,
    exchange,
    quote,
    market,
    initialCash: data.initialCash,
    cash: data.cash,
    positions,
    orders,
    fills,
  };
}

function remaining(order: PaperOrder): number {
  return Math.max(0, order.quantity - order.filled);
}

function holding(account: PaperAccount, asset: string): number {
  return account.positions.find((p) => p.asset === asset)?.quantity ?? 0;
}

function reservedCash(account: PaperAccount, exclude?: number): number {
  return account.orders
    .filter((o) => o.status === 'open' && o.side === 'buy' && o.id !== exclude)
    .reduce((sum, o) => sum + remaining(o) * (o.limitPrice ?? 0), 0);
}

function reservedHolding(
  account: PaperAccount,
  asset: string,
  exclude?: number,
): number {
  return account.orders
    .filter(
      (o) =>
        o.status === 'open' &&
        o.side === 'sell' &&
        o.asset === asset &&
        o.id !== exclude,
    )
    .reduce((sum, o) => sum + remaining(o), 0);
}

function recordFill(
  account: PaperAccount,
  order: PaperOrder,
  quantity: number,
  price: number,
  time: string,
): void {
  const value = quantity * price;
  let position = account.positions.find((p) => p.asset === order.asset);
  let realisedPnl = 0;
  if (order.side === 'buy') {
    if (!position) {
      position = { asset: order.asset, quantity: 0, averagePrice: 0 };
      account.positions.push(position);
    }
    const next = position.quantity + quantity;
    position.averagePrice =
      (position.quantity * position.averagePrice + value) / next;
    position.quantity = next;
    account.cash -= value;
  } else {
    if (!position || position.quantity + EPS < quantity)
      throw new Error('Insufficient paper holdings of ' + order.asset);
    realisedPnl = (price - position.averagePrice) * quantity;
    position.quantity -= quantity;
    account.cash += value;
    if (position.quantity <= EPS) {
      account.positions = account.positions.filter((p) => p !== position);
    }
  }
  order.filled += quantity;
  if (remaining(order) <= EPS) {
    order.filled = order.quantity;
    order.status = 'filled';
  }
  account.fills.push({
    orderId: order.id,
    time,
    asset: order.asset,
    side: order.side,
    quantity,
    price,
    value,
    realisedPnl,
  });
}

// Each snapshot is consumed across all orders so the same liquidity is used once.
function execute(account: PaperAccount, order: PaperOrder, book: Book): void {
  const levels = order.side === 'buy' ? book.asks : book.bids;
  let quantity = 0;
  let value = 0;
  let wanted = remaining(order);
  if (order.side === 'sell') {
    wanted = Math.min(
      wanted,
      Math.max(
        0,
        holding(account, order.asset) -
          reservedHolding(account, order.asset, order.id),
      ),
    );
  }
  let cash = Math.max(0, account.cash - reservedCash(account, order.id));
  for (const l of levels) {
    if (wanted <= EPS) break;
    if (
      order.limitPrice !== null &&
      (order.side === 'buy'
        ? l.price > order.limitPrice
        : l.price < order.limitPrice)
    )
      break;
    let taken = Math.min(wanted, l.size);
    if (order.side === 'buy') taken = Math.min(taken, cash / l.price);
    if (taken <= EPS) {
      if (l.size <= EPS) continue;
      break;
    }
    l.size -= taken;
    cash -= taken * l.price;
    wanted -= taken;
    quantity += taken;
    value += taken * l.price;
  }
  if (quantity > EPS)
    recordFill(
      account,
      order,
      quantity,
      value / quantity,
      new Date().toISOString(),
    );
  if (order.status === 'open' && order.type === 'market') {
    order.status = 'cancelled';
    order.note = 'Unfilled market quantity cancelled after one snapshot';
  }
}

async function bookFor(
  exchange: Exchange,
  asset: string,
  account?: PaperAccount,
): Promise<Book> {
  const book = await withTimeout(fetchBook(exchange, asset, 20), 20_000);
  const bid = book.bids[0];
  const ask = book.asks[0];
  if (!bid || !ask || bid.price > ask.price)
    throw new Error('The exchange returned an empty or crossed order book');
  if (
    account &&
    (book.quote !== account.quote || book.market !== account.market)
  )
    throw new Error(
      'This paper account uses ' +
        account.quote +
        ' ' +
        account.market +
        ' markets. Create a separate account for ' +
        asset,
    );
  return book;
}

function addOrder(
  account: PaperAccount,
  asset: string,
  side: 'buy' | 'sell',
  quantity: number,
  limitPrice: number | null,
  book: Book,
): PaperOrder {
  if (side === 'sell') {
    const available = holding(account, asset) - reservedHolding(account, asset);
    if (quantity > available + EPS)
      throw new Error(
        'Only ' +
          Math.max(0, available) +
          ' ' +
          asset +
          ' is available to sell',
      );
  } else if (limitPrice !== null) {
    const available = account.cash - reservedCash(account);
    if (quantity * limitPrice > available + EPS)
      throw new Error('Insufficient available paper cash for this limit order');
  }
  const order: PaperOrder = {
    id: account.orders.reduce((max, o) => Math.max(max, o.id), 0) + 1,
    asset,
    side,
    type: limitPrice === null ? 'market' : 'limit',
    quantity,
    filled: 0,
    limitPrice,
    status: 'open',
    createdAt: new Date().toISOString(),
    note: '',
  };
  account.orders.push(order);
  execute(account, order, book);
  return order;
}

async function matchOpen(
  account: PaperAccount,
  books = new Map<string, Book>(),
): Promise<Map<string, Book>> {
  const open = account.orders.filter((o) => o.status === 'open');
  const assets = [...new Set(open.map((o) => o.asset))];
  await Promise.all(
    assets.map(async (asset) => {
      if (!books.has(asset))
        books.set(asset, await bookFor(account.exchange, asset, account));
    }),
  );
  for (const order of open) {
    const book = books.get(order.asset);
    if (book) execute(account, order, book);
  }
  return books;
}

async function report(account: PaperAccount) {
  const positions = await Promise.all(
    account.positions.map(async (p) => {
      const book = await bookFor(account.exchange, p.asset, account);
      const bid = required(book.bids[0], account.exchange);
      const value = p.quantity * bid.price;
      return {
        ...p,
        bestBid: bid.price,
        value,
        unrealisedPnl: (bid.price - p.averagePrice) * p.quantity,
        receivedAt: book.receivedAt,
      };
    }),
  );
  const equity = account.cash + positions.reduce((sum, p) => sum + p.value, 0);
  const reserved = reservedCash(account);
  return {
    exchange: account.exchange,
    quote: account.quote,
    market: account.market,
    initialCash: account.initialCash,
    cash: account.cash,
    reservedCash: reserved,
    availableCash: account.cash - reserved,
    equity,
    realisedPnl: account.fills.reduce((sum, f) => sum + f.realisedPnl, 0),
    unrealisedPnl: positions.reduce((sum, p) => sum + p.unrealisedPnl, 0),
    positions,
    openOrders: account.orders.filter((o) => o.status === 'open'),
  };
}

function fillsCsv(account: PaperAccount): string {
  const header = 'orderId,time,asset,side,quantity,price,value,realisedPnl';
  const rows = account.fills.map((f) =>
    [
      f.orderId,
      f.time,
      f.asset,
      f.side,
      f.quantity,
      f.price,
      f.value,
      f.realisedPnl,
    ]
      .map((v) => '"' + String(v).replaceAll('"', '""') + '"')
      .join(','),
  );
  return [header, ...rows].join('\n') + '\n';
}

function assetName(value: string | undefined): string {
  if (!value) throw new Error('Pass --asset, for example --asset BTC');
  const asset = value.toUpperCase();
  if (!/^[A-Z0-9]{1,20}$/.test(asset))
    throw new Error('--asset must be a coin name such as BTC or ETH');
  return asset;
}

function exchangeName(value: string): Exchange {
  if (!isExchange(value))
    throw new Error(
      'Unknown exchange ' + value + '. Use ' + EXCHANGES.join(', '),
    );
  return value;
}

function escapeHtml(value: unknown): string {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function table<T extends object>(
  rows: T[],
  columns: (keyof T & string)[],
): string {
  if (!rows.length) return '<p>None</p>';
  return (
    '<table><thead><tr>' +
    columns.map((c) => '<th>' + escapeHtml(c) + '</th>').join('') +
    '</tr></thead><tbody>' +
    rows
      .map(
        (row) =>
          '<tr>' +
          columns
            .map((c) => {
              const value = row[c];
              return (
                '<td>' +
                escapeHtml(
                  typeof value === 'number'
                    ? Number(value.toPrecision(8))
                    : value ?? '',
                ) +
                '</td>'
              );
            })
            .join('') +
          '</tr>',
      )
      .join('') +
    '</tbody></table>'
  );
}

async function save(
  path: string,
  account: PaperAccount,
  create = false,
): Promise<void> {
  const text = JSON.stringify(account, null, 2) + '\n';
  if (create) {
    await writeFile(path, text, { flag: 'wx', mode: 0o600 });
    return;
  }
  const temp = path + '.' + process.pid + '.tmp';
  await writeFile(temp, text, { mode: 0o600 });
  await rename(temp, path);
}

async function load(path: string): Promise<PaperAccount> {
  return loadAccountState(await readFile(path, 'utf8'));
}

async function locked<T>(path: string, action: () => Promise<T>): Promise<T> {
  const lockPath = path + '.lock';
  let lock;
  try {
    lock = await open(lockPath, 'wx', 0o600);
  } catch (error) {
    if (isRecord(error) && error.code === 'EEXIST')
      throw new Error(
        'Paper account is locked by another command: ' + lockPath,
      );
    throw error;
  }
  try {
    return await action();
  } finally {
    await lock.close();
    await unlink(lockPath);
  }
}

function print(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      state: { type: 'string', default: 'paper-account.json' },
      exchange: { type: 'string', default: 'hyperliquid' },
      exchanges: { type: 'string' },
      cash: { type: 'string', default: '10000' },
      asset: { type: 'string' },
      side: { type: 'string' },
      quantity: { type: 'string' },
      value: { type: 'string' },
      price: { type: 'string' },
      id: { type: 'string' },
      out: { type: 'string' },
      polls: { type: 'string', default: '10' },
      interval: { type: 'string', default: '5' },
      port: { type: 'string', default: '3000' },
    },
  });
  const command = positionals[0];
  const path = resolve(values.state);

  if (command === 'demo') {
    const exchanges =
      values.exchanges === undefined || values.exchanges === 'all'
        ? [...EXCHANGES]
        : values.exchanges.split(',').map(exchangeName);
    const asset = assetName(values.asset ?? 'BTC');
    const notional = positiveNumber(values.value ?? '100', 'value');
    const cash = positiveNumber(values.cash, 'cash');
    if (notional > cash) throw new Error('--value cannot exceed --cash');
    const results = await Promise.all(
      exchanges.map(async (exchange) => {
        try {
          const book = await bookFor(exchange, asset);
          const ask = required(book.asks[0], exchange).price;
          const account: PaperAccount = {
            version: 1,
            exchange,
            quote: book.quote,
            market: book.market,
            initialCash: cash,
            cash,
            positions: [],
            orders: [],
            fills: [],
          };
          const buy = addOrder(
            account,
            asset,
            'buy',
            notional / ask,
            null,
            book,
          );
          if (buy.filled > 0)
            addOrder(
              account,
              asset,
              'sell',
              holding(account, asset),
              null,
              book,
            );
          return {
            exchange,
            symbol: book.symbol,
            quote: book.quote,
            bought: buy.filled,
            sold: account.fills
              .filter((f) => f.side === 'sell')
              .reduce((sum, f) => sum + f.quantity, 0),
            finalCash: account.cash,
            realisedPnl: account.fills.reduce(
              (sum, f) => sum + f.realisedPnl,
              0,
            ),
          };
        } catch (error) {
          process.exitCode = 2;
          return { exchange, error: errorMessage(error) };
        }
      }),
    );
    console.table(results);
    return;
  }

  if (command === 'init') {
    await mkdir(dirname(path), { recursive: true });
    await locked(path, async () => {
      const exchange = exchangeName(values.exchange);
      const cash = positiveNumber(values.cash, 'cash');
      const book = await bookFor(exchange, assetName(values.asset ?? 'BTC'));
      const account: PaperAccount = {
        version: 1,
        exchange,
        quote: book.quote,
        market: book.market,
        initialCash: cash,
        cash,
        positions: [],
        orders: [],
        fills: [],
      };
      await save(path, account, true);
      print({
        state: path,
        exchange,
        quote: book.quote,
        market: book.market,
        cash,
      });
    });
    return;
  }

  if (command === 'status') {
    print(await report(await load(path)));
    return;
  }

  if (command === 'history') {
    const account = await load(path);
    if (values.out) {
      const out = resolve(values.out);
      await mkdir(dirname(out), { recursive: true });
      await writeFile(out, fillsCsv(account));
      console.error('Saved ' + account.fills.length + ' fills to ' + out);
    } else {
      print({ orders: account.orders, fills: account.fills });
    }
    return;
  }

  if (command === 'quote') {
    const exchange = exchangeName(values.exchange);
    const book = await bookFor(exchange, assetName(values.asset ?? 'BTC'));
    print({
      exchange,
      symbol: book.symbol,
      bestBid: book.bids[0]?.price,
      bestAsk: book.asks[0]?.price,
      quote: book.quote,
    });
    return;
  }

  if (command === 'serve') {
    const port = positiveNumber(values.port, 'port');
    if (!Number.isInteger(port) || port > 65535)
      throw new Error('Invalid --port');
    await load(path);
    const server = createServer(async (req, res) => {
      try {
        if (req.method !== 'GET') {
          res.writeHead(405).end('Method not allowed');
          return;
        }
        const url = new URL(req.url ?? '/', 'http://127.0.0.1:' + port);
        const account = await load(path);
        if (url.pathname === '/api/account') {
          const data = await report(account);
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify(data));
        } else if (url.pathname === '/fills.csv') {
          res.writeHead(200, {
            'content-type': 'text/csv; charset=utf-8',
            'content-disposition': 'attachment; filename="paper-fills.csv"',
          });
          res.end(fillsCsv(account));
        } else if (url.pathname === '/') {
          const data = await report(account);
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
          res.end(
            '<!doctype html><html lang="en-GB"><meta charset="utf-8">' +
              '<meta http-equiv="refresh" content="30"><title>Crypto paper trading account</title>' +
              '<style>body{font:16px system-ui;margin:2rem}table{border-collapse:collapse}td,th{border:1px solid #ccc;padding:.4rem}</style>' +
              '<h1>Crypto paper trading account: ' +
              escapeHtml(account.exchange) +
              '</h1>' +
              table(
                [data],
                [
                  'quote',
                  'cash',
                  'reservedCash',
                  'equity',
                  'realisedPnl',
                  'unrealisedPnl',
                ],
              ) +
              '<h2>Positions</h2>' +
              table(data.positions, [
                'asset',
                'quantity',
                'averagePrice',
                'bestBid',
                'value',
                'unrealisedPnl',
              ]) +
              '<h2>Open limit orders</h2>' +
              table(data.openOrders, [
                'id',
                'asset',
                'side',
                'quantity',
                'filled',
                'limitPrice',
              ]) +
              '<h2>Recent fills</h2>' +
              table(account.fills.slice(-20).reverse(), [
                'orderId',
                'time',
                'asset',
                'side',
                'quantity',
                'price',
                'realisedPnl',
              ]) +
              '<p><a href="/fills.csv">Download fills as CSV</a></p></html>',
          );
        } else {
          res.writeHead(404).end('Not found');
        }
      } catch (error) {
        res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
        res.end(errorMessage(error));
      }
    });
    server.listen(port, '127.0.0.1', () =>
      console.log('Paper trading dashboard: http://127.0.0.1:' + port),
    );
    return;
  }

  if (command === 'watch') {
    const polls = positiveNumber(values.polls, 'polls');
    const interval = positiveNumber(values.interval, 'interval');
    if (!Number.isInteger(polls) || polls > 1000 || interval < 1)
      throw new Error(
        '--polls must be an integer up to 1000 and --interval at least 1',
      );
    for (let i = 0; i < polls; i++) {
      const open = await locked(path, async () => {
        const account = await load(path);
        const before = account.fills.length;
        await matchOpen(account);
        await save(path, account);
        console.log(
          JSON.stringify({
            time: new Date().toISOString(),
            newFills: account.fills.slice(before),
            openOrders: account.orders.filter((o) => o.status === 'open')
              .length,
          }),
        );
        return account.orders.some((o) => o.status === 'open');
      });
      if (!open) break;
      if (i + 1 < polls) await sleep(interval * 1000);
    }
    return;
  }

  if (command === 'order' || command === 'match' || command === 'cancel') {
    await locked(path, async () => {
      const account = await load(path);
      if (command === 'cancel') {
        const id = positiveNumber(values.id ?? '', 'id');
        const order = account.orders.find((o) => o.id === id);
        if (!order || order.status !== 'open')
          throw new Error('No open paper order with id ' + id);
        order.status = 'cancelled';
        order.note = 'Cancelled by user';
        await save(path, account);
        print(order);
        return;
      }
      if (command === 'match') {
        const before = account.fills.length;
        await matchOpen(account);
        await save(path, account);
        print({
          newFills: account.fills.slice(before),
          openOrders: account.orders.filter((o) => o.status === 'open'),
        });
        return;
      }
      const asset = assetName(values.asset);
      const side = values.side;
      if (side !== 'buy' && side !== 'sell')
        throw new Error('Pass --side buy or --side sell');
      if ((values.quantity === undefined) === (values.value === undefined))
        throw new Error('Pass either --quantity or --value');
      const limit =
        values.price === undefined
          ? null
          : positiveNumber(values.price, 'price');
      const books = await matchOpen(account);
      const book =
        books.get(asset) ?? (await bookFor(account.exchange, asset, account));
      let quantity: number;
      if (values.quantity !== undefined) {
        quantity = positiveNumber(values.quantity, 'quantity');
      } else {
        const value = positiveNumber(values.value ?? '', 'value');
        const reference =
          limit ??
          required(
            side === 'buy' ? book.asks[0] : book.bids[0],
            account.exchange,
          ).price;
        quantity = value / reference;
      }
      const order = addOrder(account, asset, side, quantity, limit, book);
      await save(path, account);
      print(order);
    });
    return;
  }

  throw new Error(
    'Use demo, init, quote, order, match, watch, cancel, status, history or serve',
  );
}

main().catch((error: unknown) => {
  console.error(errorMessage(error));
  process.exitCode = 1;
});
