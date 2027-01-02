import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import {
  RestClient as HyperliquidClient,
  WebsocketClient as HyperliquidWebsocket,
  type WebsocketSubscription,
  type GetOrderBookRequest,
  type OrderBookResponse,
  type Trade as HyperliquidTrade,
} from '@siebly/hyperliquid-api';
import {
  MainClient as BinanceClient,
  type RecentTradesParams,
  type RawTrade as BinanceTrade,
  type SpotOrderBookParams,
} from 'binance';
import {
  RestClientV5 as BybitClient,
  type GetPublicTradingHistoryParamsV5,
  type PublicTradeV5,
  type GetOrderbookParamsV5,
} from 'bybit-api';
import { RestClient as OkxClient, type Trade as OkxTrade } from 'okx-api';
import {
  RestClientV2 as BitgetClient,
  type SpotHistoricTradesRequestV2,
} from 'bitget-api';
import { SpotClient as KucoinClient } from 'kucoin-api';
import {
  RestClient as GateClient,
  type GetSpotTradesReq,
  type GetSpotOrderBookReq,
} from 'gateio-api';
import {
  CBExchangeClient as CoinbaseClient,
  CBAdvancedTradeClient as CoinbaseBookClient,
} from 'coinbase-api';
import {
  SpotClient as KrakenClient,
  type SpotGetRecentTradesParams,
  type SpotTradeData,
  type SpotGetOrderBookParams,
} from '@siebly/kraken-api';
import { SpotClient as HtxClient, type SpotGetDepthReq } from '@siebly/htx-api';

const PAGE_SIZE = {
  hyperliquid: 10,
  binance: 1000,
  bybit: 60,
  okx: 100,
  bitget: 100,
  kucoin: 100,
  gateio: 1000,
  coinbase: 100,
  kraken: 1000,
  htx: 2000,
};
type Exchange = keyof typeof PAGE_SIZE;
const PAGINATED: readonly Exchange[] = ['okx', 'bitget', 'gateio', 'coinbase'];

type Side = 'buy' | 'sell';

interface Trade {
  exchange: Exchange;
  symbol: string;
  quote: 'USD' | 'USDC' | 'USDT';
  market: 'spot' | 'perpetual';
  id: string;
  time: number;
  price: number;
  quantity: number;
  value: number;
  side: Side;
  takerWallet: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
function isExchange(value: string): value is Exchange {
  return Object.hasOwn(PAGE_SIZE, value);
}
function check(ok: boolean, message: unknown): asserts ok {
  if (!ok)
    throw new Error(
      typeof message === 'string' ? message : JSON.stringify(message),
    );
}
function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (isRecord(error)) {
    if (isRecord(error.body)) {
      if (typeof error.body.msg === 'string') return error.body.msg;
      if (typeof error.body.message === 'string') return error.body.message;
    }
    if (typeof error.message === 'string') return error.message;
  }
  return String(error);
}

const stringOptions = [
  'asset',
  'exchanges',
  'count',
  'min-value',
  'percentile',
  'sweep-ms',
  'stream',
  'wall-multiple',
  'band-percent',
  'side',
  'wallet',
  'input',
  'store',
  'out',
  'format',
  'watch',
  'rounds',
  'port',
] as const;
type StringOption = (typeof stringOptions)[number];

const { values: cli, positionals } = parseArgs({
  strict: true,
  allowPositionals: true,
  options: {
    ...(Object.fromEntries(
      stringOptions.map((name) => [name, { type: 'string' as const }]),
    ) as Record<StringOption, { type: 'string' }>),
    testnet: { type: 'boolean' },
    individual: { type: 'boolean' },
    help: { type: 'boolean' },
  },
}) as unknown as {
  values: Partial<Record<StringOption, string>> & {
    testnet?: boolean;
    help?: boolean;
    individual?: boolean;
  };
  positionals: string[];
};
check(positionals.length === 0, 'Unexpected argument: ' + positionals[0]);

function optionNumber(
  name: StringOption,
  fallback: string,
  min: number,
  max: number,
  integer = false,
): number {
  const value = cli[name] ?? fallback;
  const n = value.trim() ? Number(value) : NaN;
  if (
    !Number.isFinite(n) ||
    n < min ||
    n > max ||
    (integer && !Number.isSafeInteger(n))
  ) {
    throw new Error(
      '--' +
        name +
        ' must be ' +
        (integer ? 'an integer' : 'a number') +
        ' from ' +
        min +
        ' to ' +
        max,
    );
  }
  return n;
}

type Network = 'mainnet' | 'hyperliquid-testnet';
const exchangeList = Object.keys(PAGE_SIZE) as Exchange[];
const asset = (cli.asset ?? 'BTC').toUpperCase();
check(
  /^[A-Z0-9]{1,20}$/.test(asset),
  '--asset must be a coin name such as BTC or ETH',
);
const testnet = cli.testnet ?? false;
const network: Network = testnet ? 'hyperliquid-testnet' : 'mainnet';
const selected: Exchange[] =
  cli.exchanges !== undefined
    ? [
        ...new Set(
          cli.exchanges
            .toLowerCase()
            .split(',')
            .map((x) => x.trim()),
        ),
      ].map((x) => {
        check(isExchange(x), 'Unknown exchange: ' + x);
        return x;
      })
    : testnet
      ? ['hyperliquid']
      : [...exchangeList];
check(
  !testnet || selected.every((x) => x === 'hyperliquid'),
  '--testnet supports only --exchanges hyperliquid',
);
const count = optionNumber('count', '100', 1, 1000, true);
const minimum = optionNumber('min-value', '10000', 0, 1e12);
const percentile = optionNumber('percentile', '95', 0, 100);
const sweepMs = optionNumber('sweep-ms', '0', 0, 10000, true);
const streamSeconds = optionNumber('stream', '0', 0, 300, true);
const wallMultiple = optionNumber('wall-multiple', '5', 1, 1000);
const bandPercent = optionNumber('band-percent', '2', 0.01, 50);
const side = cli.side ?? 'both';
check(
  side === 'both' || side === 'buy' || side === 'sell',
  '--side must be buy, sell or both',
);
const filterWallet = cli.wallet?.toLowerCase();
check(
  filterWallet === undefined || /^0x[0-9a-f]{40}$/.test(filterWallet),
  '--wallet must be a Hyperliquid wallet address',
);
const format = cli.format ?? 'json';
check(
  ['json', 'csv', 'html', 'rss'].includes(format),
  '--format must be json, csv, html or rss',
);

function symbolFor(exchange: Exchange, asset: string): string {
  switch (exchange) {
    case 'hyperliquid':
      return asset;
    case 'okx':
    case 'kucoin':
      return asset + '-USDT';
    case 'gateio':
      return asset + '_USDT';
    case 'coinbase':
      return asset + '-USD';
    case 'kraken':
      return (
        (asset === 'BTC' ? 'XBT' : asset === 'DOGE' ? 'XDG' : asset) + 'USD'
      );
    case 'htx':
      return asset.toLowerCase() + 'usdt';
    case 'binance':
    case 'bybit':
    case 'bitget':
      return asset + 'USDT';
  }
}

function numeric(value: unknown): number {
  if (
    (typeof value !== 'number' && typeof value !== 'string') ||
    (typeof value === 'string' && value.trim() === '')
  )
    return NaN;
  return Number(value);
}

function tradeSide(value: unknown): Side | null {
  if (typeof value !== 'string') return null;
  switch (value.toLowerCase()) {
    case 'buy':
    case 'b':
      return 'buy';
    case 'sell':
    case 's':
    case 'a':
      return 'sell';
    default:
      return null;
  }
}

function opposite(value: unknown): Side | null {
  const side = tradeSide(value);
  return side === null ? null : side === 'buy' ? 'sell' : 'buy';
}

function assetQuote(exchange: Exchange): Trade['quote'] {
  if (exchange === 'hyperliquid') return 'USDC';
  return exchange === 'coinbase' || exchange === 'kraken' ? 'USD' : 'USDT';
}

function makeTrade(
  exchange: Exchange,
  asset: string,
  id: unknown,
  time: unknown,
  price: unknown,
  quantity: unknown,
  side: Side | null,
): Trade {
  const t = numeric(time);
  const p = numeric(price);
  const q = numeric(quantity);
  if (
    (typeof id !== 'string' && typeof id !== 'number') ||
    id === '' ||
    !Number.isFinite(t) ||
    t <= 0 ||
    !Number.isFinite(p) ||
    p <= 0 ||
    !Number.isFinite(q) ||
    q <= 0 ||
    side === null
  ) {
    throw new Error(exchange + ' returned an invalid trade');
  }
  return {
    exchange,
    symbol: symbolFor(exchange, asset),
    quote: assetQuote(exchange),
    market: exchange === 'hyperliquid' ? 'perpetual' : 'spot',
    id: String(id),
    time: Math.round(t),
    price: p,
    quantity: q,
    value: p * q,
    side,
    takerWallet: null,
  };
}

function compareIds(a: string, b: string): number {
  if (/^\d+$/.test(a) && /^\d+$/.test(b)) {
    const x = BigInt(a);
    const y = BigInt(b);
    return x < y ? -1 : x > y ? 1 : 0;
  }
  return a < b ? -1 : a > b ? 1 : 0;
}

function newestFirst(a: Trade, b: Trade): number {
  return b.time - a.time || compareIds(b.id, a.id);
}

function oldestCursor(trades: Trade[]): string {
  return trades.reduce((a, b) => (compareIds(a.id, b.id) <= 0 ? a : b)).id;
}

function keyOf(trade: Trade): string {
  // Hyperliquid identifies a trade by its time and tid together.
  return trade.exchange === 'hyperliquid'
    ? trade.exchange + ':' + trade.time + ':' + trade.id
    : trade.exchange + ':' + trade.id;
}

function fromHyperliquid(t: HyperliquidTrade, asset: string): Trade {
  const trade = makeTrade(
    'hyperliquid',
    asset,
    t.tid,
    t.time,
    t.px,
    t.sz,
    t.side === 'B' ? 'buy' : tradeSide(t.side),
  );
  const users: unknown = t.users;
  if (Array.isArray(users) && users.length === 2) {
    const wallet: unknown = users[trade.side === 'buy' ? 0 : 1];
    if (typeof wallet === 'string' && /^0x[0-9a-fA-F]{40}$/.test(wallet))
      trade.takerWallet = wallet.toLowerCase();
  }
  return trade;
}
function fromBinance(t: BinanceTrade, asset: string): Trade {
  return makeTrade(
    'binance',
    asset,
    t.id,
    t.time,
    t.price,
    t.qty,
    t.isBuyerMaker ? 'sell' : 'buy',
  );
}
function fromBybit(t: PublicTradeV5, asset: string): Trade {
  return makeTrade(
    'bybit',
    asset,
    t.execId,
    t.time,
    t.price,
    t.size,
    tradeSide(t.side),
  );
}
function fromOkx(t: OkxTrade, asset: string): Trade {
  return makeTrade(
    'okx',
    asset,
    t.tradeId,
    t.ts,
    t.px,
    t.sz,
    tradeSide(t.side),
  );
}

const hyperliquid = new HyperliquidClient({ testnet });
const binance = new BinanceClient();
const bybit = new BybitClient();
const okx = new OkxClient();
const bitget = new BitgetClient();
const kucoin = new KucoinClient();
const gateio = new GateClient();
const coinbase = new CoinbaseClient();
const kraken = new KrakenClient();
const htx = new HtxClient();

async function withTimeout<T>(
  request: Promise<T>,
  exchange: Exchange,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      request,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(exchange + ' request timed out')),
          20_000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function requestPage(
  exchange: Exchange,
  asset: string,
  count: number,
  cursor?: string,
): Promise<Trade[]> {
  const symbol = symbolFor(exchange, asset);
  const limit = Math.min(count, PAGE_SIZE[exchange]);
  switch (exchange) {
    case 'hyperliquid': {
      const trades: HyperliquidTrade[] = await hyperliquid.getRecentTrades({
        coin: symbol,
      });
      return trades.map((t) => fromHyperliquid(t, asset));
    }
    case 'binance': {
      const params: RecentTradesParams = { symbol, limit };
      const trades = await binance.getRecentTrades(params);
      return trades.map((t) => fromBinance(t, asset));
    }
    case 'bybit': {
      const params: GetPublicTradingHistoryParamsV5 = {
        category: 'spot',
        symbol,
        limit,
      };
      const res = await bybit.getPublicTradingHistory(params);
      check(res.retCode === 0, res.retMsg);
      return res.result.list.map((t) => fromBybit(t, asset));
    }
    case 'okx': {
      const trades = await okx.getHistoricTrades({
        instId: symbol,
        limit: String(limit),
        type: '1',
        ...(cursor ? { after: cursor } : {}),
      });
      return trades.map((t) => fromOkx(t, asset));
    }
    case 'bitget': {
      const params: SpotHistoricTradesRequestV2 = {
        symbol,
        limit: String(limit),
        ...(cursor ? { idLessThan: cursor } : {}),
      };
      const res = await bitget.getSpotHistoricTrades(params);
      check(res.code === '00000', res.msg);
      return res.data.map((t) =>
        makeTrade(
          'bitget',
          asset,
          t.tradeId,
          t.ts,
          t.price,
          t.size,
          tradeSide(t.side),
        ),
      );
    }
    case 'kucoin': {
      const res = await kucoin.getTradeHistories({ symbol });
      check(res.code === '200000', res.code);
      return res.data.map((t) =>
        makeTrade(
          'kucoin',
          asset,
          t.sequence,
          t.time / 1_000_000,
          t.price,
          t.size,
          tradeSide(t.side),
        ),
      );
    }
    case 'gateio': {
      const params: GetSpotTradesReq = {
        currency_pair: symbol,
        limit,
        ...(cursor ? { last_id: cursor, reverse: true } : {}),
      };
      const trades = await gateio.getSpotTrades(params);
      return trades.map((t) =>
        makeTrade(
          'gateio',
          asset,
          t.id,
          t.create_time_ms,
          t.price,
          t.amount,
          tradeSide(t.side),
        ),
      );
    }
    case 'coinbase': {
      const res: unknown = await coinbase.getProductTrades({
        product_id: symbol,
        limit,
        ...(cursor ? { after: cursor } : {}),
      });
      check(
        Array.isArray(res),
        'Coinbase returned an unexpected trades response',
      );
      return res.map((t: unknown) => {
        check(
          isRecord(t) && typeof t.time === 'string',
          'Coinbase returned an unexpected trade',
        );
        // Coinbase reports the maker's side.
        return makeTrade(
          'coinbase',
          asset,
          t.trade_id,
          Date.parse(t.time),
          t.price,
          t.size,
          opposite(t.side),
        );
      });
    }
    case 'kraken': {
      const params: SpotGetRecentTradesParams = { pair: symbol, count: limit };
      const res = await kraken.getRecentTrades(params);
      check(!res.error?.length, res.error);
      const trades: Trade[] = [];
      for (const [key, rows] of Object.entries(res.result)) {
        if (key === 'last' || !Array.isArray(rows)) continue;
        for (const row of rows) {
          const t: SpotTradeData = row;
          trades.push(
            makeTrade(
              'kraken',
              asset,
              t[6],
              t[2] * 1000,
              t[0],
              t[1],
              tradeSide(t[3]),
            ),
          );
        }
      }
      return trades;
    }
    case 'htx': {
      const res = await htx.getHistoryTrades({ symbol, size: limit });
      check(res.status === 'ok', res.status);
      return res.data.flatMap((group) =>
        group.data.map((t) =>
          makeTrade(
            'htx',
            asset,
            t['trade-id'],
            t.ts,
            t.price,
            t.amount,
            tradeSide(t.direction),
          ),
        ),
      );
    }
  }
}

async function fetchTrades(
  exchange: Exchange,
  asset: string,
  count: number,
): Promise<{ trades: Trade[]; error?: string }> {
  const collected = new Map<string, Trade>();
  let cursor: string | undefined;
  try {
    for (let page = 0; page < 50 && collected.size < count; page++) {
      const trades = await withTimeout(
        requestPage(exchange, asset, count - collected.size, cursor),
        exchange,
      );
      let added = 0;
      for (const t of trades) {
        const key = keyOf(t);
        if (!collected.has(key)) {
          collected.set(key, t);
          added++;
        }
      }
      if (!PAGINATED.includes(exchange) || added === 0 || trades.length === 0)
        break;
      cursor = oldestCursor(trades);
      if (collected.size < count) await sleep(150);
    }
  } catch (error) {
    return {
      trades: [...collected.values()].sort(newestFirst).slice(0, count),
      error: errorMessage(error),
    };
  }
  return { trades: [...collected.values()].sort(newestFirst).slice(0, count) };
}

function chronological(trades: Trade[]): Trade[] {
  return [...trades].sort((a, b) => a.time - b.time || compareIds(a.id, b.id));
}

interface Level {
  price: number;
  size: number;
}
interface Book {
  exchange: Exchange;
  symbol: string;
  quote: Trade['quote'];
  market: Trade['market'];
  receivedAt: string;
  bids: Level[];
  asks: Level[];
}
type RawBook = Omit<Book, 'exchange' | 'receivedAt'> & {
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
        await hyperliquid.getOrderBook(params),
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
      const { pricebook } = await new CoinbaseBookClient().getPublicProductBook(
        {
          product_id: symbol,
          limit: depth,
        },
      );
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
      const pair =
        (asset === 'BTC' ? 'XBT' : asset === 'DOGE' ? 'XDG' : asset) + 'USD';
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
  const raw = await requestBook(exchange, asset, depth);
  const bids = raw.bids
    .filter((l) => l.size > 0)
    .sort((x, y) => y.price - x.price)
    .slice(0, depth);
  const asks = raw.asks
    .filter((l) => l.size > 0)
    .sort((x, y) => x.price - y.price)
    .slice(0, depth);
  if (!bids.length || !asks.length)
    throw new Error(exchange + ' returned an empty order book side');
  return {
    exchange,
    symbol: raw.symbol,
    quote: raw.quote,
    market: raw.market,
    receivedAt: new Date().toISOString(),
    bids,
    asks,
  };
}

interface Failure {
  exchange: Exchange;
  source: 'trades' | 'order book';
  message: string;
}
interface Dataset {
  version: 1;
  asset: string;
  network: Network;
  updatedAt: string;
  trades: Trade[];
  books: Book[];
  errors: Failure[];
}
interface WhaleTrade {
  id: string;
  kind: 'trade' | 'multi-fill';
  exchange: Exchange;
  symbol: string;
  market: Trade['market'];
  quote: Trade['quote'];
  side: Side;
  startTime: string;
  endTime: string;
  fills: number;
  quantity: number;
  value: number;
  averagePrice: number;
  priceChangePercent: number;
  threshold: number;
  takerWallet: string | null;
  tradeIds: string[];
}
interface Wall {
  id: string;
  exchange: Exchange;
  symbol: string;
  market: Trade['market'];
  quote: Trade['quote'];
  side: 'bid' | 'ask';
  price: number;
  quantity: number;
  value: number;
  distancePercent: number;
  medianMultiple: number;
  sideSharePercent: number;
  observedAt: string;
}
interface Wallet {
  wallet: string;
  events: number;
  buyValue: number;
  sellValue: number;
  netBuyValue: number;
  totalValue: number;
}

function sum(values: number[]): number {
  return values.reduce((a, b) => a + b, 0);
}
function rank(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  if (!sorted.length) return 0;
  const index = Math.max(0, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[index] ?? 0;
}
function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const m = Math.floor(sorted.length / 2);
  if (!sorted.length) return 0;
  return sorted.length % 2
    ? (sorted[m] ?? 0)
    : ((sorted[m - 1] ?? 0) + (sorted[m] ?? 0)) / 2;
}
function groupTrades(trades: Trade[]): Trade[][] {
  const groups: Trade[][] = [];
  let current: Trade[] = [];
  for (const trade of chronological(trades)) {
    const first = current[0];
    const same =
      first !== undefined &&
      !cli.individual &&
      first.exchange === trade.exchange &&
      first.side === trade.side &&
      trade.time - first.time <= sweepMs &&
      (trade.exchange !== 'hyperliquid' ||
        (first.takerWallet !== null &&
          first.takerWallet === trade.takerWallet));
    if (same) {
      current.push(trade);
    } else {
      if (current.length) groups.push(current);
      current = [trade];
    }
  }
  if (current.length) groups.push(current);
  return groups;
}
function findWalls(book: Book): Wall[] {
  const bid = book.bids[0];
  const ask = book.asks[0];
  check(bid !== undefined && ask !== undefined, 'Empty order book');
  const mid = (bid.price + ask.price) / 2;
  const walls: Wall[] = [];
  for (const bookSide of ['bid', 'ask'] as const) {
    const levels = (bookSide === 'bid' ? book.bids : book.asks).filter(
      (l) => (Math.abs(l.price - mid) / mid) * 100 <= bandPercent,
    );
    const values = levels.map((l) => l.price * l.size);
    const typical = median(values);
    const total = sum(values);
    for (const l of levels) {
      const value = l.price * l.size;
      if (value < minimum || typical <= 0 || value / typical < wallMultiple)
        continue;
      if (
        (side === 'buy' && bookSide !== 'bid') ||
        (side === 'sell' && bookSide !== 'ask')
      )
        continue;
      walls.push({
        id: book.exchange + ':' + bookSide + ':' + l.price,
        exchange: book.exchange,
        symbol: book.symbol,
        market: book.market,
        quote: book.quote,
        side: bookSide,
        price: l.price,
        quantity: l.size,
        value,
        distancePercent: ((l.price - mid) / mid) * 100,
        medianMultiple: value / typical,
        sideSharePercent: total ? (value / total) * 100 : 0,
        observedAt: book.receivedAt,
      });
    }
  }
  return walls;
}

function analyse(data: Dataset) {
  const events: WhaleTrade[] = [];
  const summaries = selected.map((exchange) => {
    const trades = data.trades.filter((t) => t.exchange === exchange);
    const threshold = Math.max(
      minimum,
      percentile > 0
        ? rank(
            trades.map((t) => t.value),
            percentile,
          )
        : 0,
    );
    const found: WhaleTrade[] = [];
    for (const group of groupTrades(trades)) {
      const first = group[0];
      const last = group[group.length - 1];
      if (!first || !last) continue;
      const value = sum(group.map((t) => t.value));
      if (value < threshold || value <= 0) continue;
      if (side !== 'both' && first.side !== side) continue;
      if (filterWallet !== undefined && first.takerWallet !== filterWallet)
        continue;
      const quantity = sum(group.map((t) => t.quantity));
      found.push({
        id: keyOf(first),
        kind: group.length === 1 ? 'trade' : 'multi-fill',
        exchange,
        symbol: first.symbol,
        market: first.market,
        quote: first.quote,
        side: first.side,
        startTime: new Date(first.time).toISOString(),
        endTime: new Date(last.time).toISOString(),
        fills: group.length,
        quantity,
        value,
        averagePrice: value / quantity,
        priceChangePercent: ((last.price - first.price) / first.price) * 100,
        threshold,
        takerWallet: first.takerWallet,
        tradeIds: group.map((t) => t.id),
      });
    }
    events.push(...found);
    const buyValue = sum(
      found.filter((e) => e.side === 'buy').map((e) => e.value),
    );
    const sellValue = sum(
      found.filter((e) => e.side === 'sell').map((e) => e.value),
    );
    const observedValue = sum(trades.map((t) => t.value));
    const times = trades.map((t) => t.time);
    return {
      exchange,
      symbol: symbolFor(exchange, asset),
      market: exchange === 'hyperliquid' ? 'perpetual' : 'spot',
      quote: assetQuote(exchange),
      observedTrades: trades.length,
      firstTrade: times.length
        ? new Date(Math.min(...times)).toISOString()
        : null,
      lastTrade: times.length
        ? new Date(Math.max(...times)).toISOString()
        : null,
      threshold,
      whaleEvents: found.length,
      buyValue,
      sellValue,
      netBuyValue: buyValue - sellValue,
      observedValue,
      whaleSharePercent: observedValue
        ? ((buyValue + sellValue) / observedValue) * 100
        : 0,
    };
  });
  events.sort(
    (a, b) =>
      Date.parse(b.endTime) - Date.parse(a.endTime) || b.value - a.value,
  );
  const walletMap = new Map<string, Wallet>();
  for (const e of events) {
    if (!e.takerWallet) continue;
    const w = walletMap.get(e.takerWallet) ?? {
      wallet: e.takerWallet,
      events: 0,
      buyValue: 0,
      sellValue: 0,
      netBuyValue: 0,
      totalValue: 0,
    };
    w.events++;
    if (e.side === 'buy') w.buyValue += e.value;
    else w.sellValue += e.value;
    w.netBuyValue = w.buyValue - w.sellValue;
    w.totalValue = w.buyValue + w.sellValue;
    walletMap.set(w.wallet, w);
  }
  const walls =
    filterWallet !== undefined
      ? []
      : data.books
          .filter((b) => selected.includes(b.exchange))
          .flatMap(findWalls)
          .sort((a, b) => b.value - a.value);
  return {
    asset,
    network: data.network,
    updatedAt: data.updatedAt,
    exchanges: summaries,
    trades: events,
    wallets: [...walletMap.values()].sort(
      (a, b) => b.totalValue - a.totalValue,
    ),
    walls,
    errors: data.errors.filter((e) => selected.includes(e.exchange)),
  };
}
type Report = ReturnType<typeof analyse>;

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}
function validateTrade(value: unknown): Trade {
  check(isRecord(value), 'Invalid trade in dataset');
  const v = value;
  check(
    typeof v.exchange === 'string' && isExchange(v.exchange),
    'Invalid exchange in dataset',
  );
  check(
    typeof v.id === 'string' &&
      finite(v.time) &&
      v.time > 0 &&
      v.time <= 8.64e15 &&
      (v.side === 'buy' || v.side === 'sell') &&
      (v.takerWallet === null ||
        (typeof v.takerWallet === 'string' &&
          /^0x[0-9a-f]{40}$/.test(v.takerWallet))),
    'Invalid trade in dataset',
  );
  const trade = makeTrade(
    v.exchange,
    asset,
    v.id,
    v.time,
    v.price,
    v.quantity,
    v.side,
  );
  check(finite(trade.value), 'Invalid trade value in dataset');
  return {
    ...trade,
    takerWallet: v.exchange === 'hyperliquid' ? v.takerWallet : null,
  };
}
function validateBook(value: unknown): Book {
  check(isRecord(value), 'Invalid order book in dataset');
  const v = value;
  check(
    typeof v.exchange === 'string' && isExchange(v.exchange),
    'Invalid order book exchange',
  );
  check(
    typeof v.receivedAt === 'string' &&
      Number.isFinite(Date.parse(v.receivedAt)),
    'Invalid order book time',
  );
  const parseLevels = (rows: unknown): Level[] => {
    check(
      Array.isArray(rows) && rows.length > 0 && rows.length <= 1000,
      'Invalid order book levels',
    );
    return rows.map((row: unknown) => {
      check(
        isRecord(row) &&
          finite(row.price) &&
          finite(row.size) &&
          row.price > 0 &&
          row.size > 0,
        'Invalid order book level',
      );
      return { price: row.price, size: row.size };
    });
  };
  return {
    exchange: v.exchange,
    symbol: symbolFor(v.exchange, asset),
    quote: assetQuote(v.exchange),
    market: v.exchange === 'hyperliquid' ? 'perpetual' : 'spot',
    receivedAt: new Date(v.receivedAt).toISOString(),
    bids: parseLevels(v.bids).sort((a, b) => b.price - a.price),
    asks: parseLevels(v.asks).sort((a, b) => a.price - b.price),
  };
}
async function load(path: string): Promise<Dataset> {
  const info = await stat(path);
  check(info.size <= 50 * 1024 * 1024, 'Dataset is larger than 50 MB');
  const value: unknown = JSON.parse(await readFile(path, 'utf8'));
  check(isRecord(value) && value.version === 1, 'Unsupported dataset format');
  check(
    value.asset === asset,
    'Dataset is for another asset; set --asset to match it',
  );
  check(
    value.network === network,
    'Dataset uses a different network; check --testnet',
  );
  check(
    typeof value.updatedAt === 'string' &&
      Number.isFinite(Date.parse(value.updatedAt)),
    'Invalid dataset time',
  );
  check(
    Array.isArray(value.trades) &&
      Array.isArray(value.books) &&
      Array.isArray(value.errors),
    'Invalid dataset',
  );
  const trades = new Map<string, Trade>();
  for (const row of value.trades) {
    const trade = validateTrade(row);
    trades.set(keyOf(trade), trade);
  }
  const books = new Map<Exchange, Book>();
  for (const row of value.books) {
    const book = validateBook(row);
    books.set(book.exchange, book);
  }
  const errors: Failure[] = value.errors.map((e: unknown) => {
    check(
      isRecord(e) &&
        typeof e.exchange === 'string' &&
        isExchange(e.exchange) &&
        (e.source === 'trades' || e.source === 'order book') &&
        typeof e.message === 'string',
      'Invalid dataset error',
    );
    return { exchange: e.exchange, source: e.source, message: e.message };
  });
  return {
    version: 1,
    asset,
    network,
    updatedAt: value.updatedAt,
    trades: [...trades.values()],
    books: [...books.values()],
    errors,
  };
}
function emptyDataset(): Dataset {
  return {
    version: 1,
    asset,
    network,
    updatedAt: new Date().toISOString(),
    trades: [],
    books: [],
    errors: [],
  };
}

async function collectHyperliquidStream(): Promise<{
  trades: Trade[];
  error?: string;
}> {
  const collected = new Map<string, Trade>();
  if (!streamSeconds) return { trades: [] };
  const noop = () => {};
  const ws = new HyperliquidWebsocket(
    { testnet },
    { trace: noop, info: noop, error: noop },
  );
  let error: string | undefined;
  let active = true;
  try {
    ws.on('exception', () => {
      if (active) error = 'Hyperliquid WebSocket error';
    });
    ws.on('message', (event) => {
      if (!active || event.channel !== 'trades') return;
      try {
        for (const item of event.data) {
          if (item.coin === asset) {
            const trade = fromHyperliquid(item, asset);
            collected.set(keyOf(trade), trade);
          }
        }
      } catch (e) {
        error = errorMessage(e);
      }
    });
    const subscription: WebsocketSubscription = { type: 'trades', coin: asset };
    try {
      await withTimeout(
        Promise.resolve(ws.subscribe(subscription)),
        'hyperliquid',
      );
      await sleep(streamSeconds * 1000);
    } catch (e) {
      error = errorMessage(e);
    }
  } finally {
    active = false;
    ws.closeAll();
  }
  return error === undefined
    ? { trades: [...collected.values()] }
    : { trades: [...collected.values()], error };
}

async function scan(previous: Dataset): Promise<Dataset> {
  const merged = new Map(previous.trades.map((t) => [keyOf(t), t]));
  const books = new Map(previous.books.map((b) => [b.exchange, b]));
  const errors: Failure[] = previous.errors.filter(
    (e) => !selected.includes(e.exchange),
  );
  const stream = selected.includes('hyperliquid')
    ? collectHyperliquidStream()
    : undefined;
  await Promise.all(
    selected.map(async (exchange) => {
      const [trades, book] = await Promise.all([
        fetchTrades(exchange, asset, count),
        withTimeout(fetchBook(exchange, asset, 20), exchange).then(
          (value) => ({ value, error: undefined }),
          (error: unknown) => ({
            value: undefined,
            error: errorMessage(error),
          }),
        ),
      ]);
      for (const trade of trades.trades) merged.set(keyOf(trade), trade);
      if (exchange === 'hyperliquid' && stream) {
        const streamed = await stream;
        for (const trade of streamed.trades) merged.set(keyOf(trade), trade);
        if (streamed.error)
          errors.push({ exchange, source: 'trades', message: streamed.error });
      }
      if (trades.error)
        errors.push({ exchange, source: 'trades', message: trades.error });
      if (book.value) books.set(exchange, book.value);
      if (book.error !== undefined)
        errors.push({ exchange, source: 'order book', message: book.error });
    }),
  );
  const retained: Trade[] = [];
  for (const exchange of exchangeList) {
    retained.push(
      ...[...merged.values()]
        .filter((t) => t.exchange === exchange)
        .sort(newestFirst)
        .slice(0, 5000),
    );
  }
  return {
    version: 1,
    asset,
    network,
    updatedAt: new Date().toISOString(),
    trades: retained.sort(newestFirst),
    books: [...books.values()],
    errors,
  };
}

function escape(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (c) => {
    switch (c) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });
}
function csv(rows: (string | number | null)[][]): string {
  return (
    rows
      .map((row) =>
        row
          .map((value) => {
            let text = String(value ?? '');
            if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text))
              text = "'" + text;
            return '"' + text.replaceAll('"', '""') + '"';
          })
          .join(','),
      )
      .join('\r\n') + '\r\n'
  );
}
function renderCsv(report: Report): string {
  return csv([
    [
      'kind',
      'exchange',
      'symbol',
      'time_utc',
      'side',
      'price',
      'quantity',
      'value',
      'quote',
      'fills',
      'hyperliquid_taker_wallet',
    ],
    ...report.trades.map((e) => [
      e.kind,
      e.exchange,
      e.symbol,
      e.endTime,
      e.side,
      e.averagePrice,
      e.quantity,
      e.value,
      e.quote,
      e.fills,
      e.takerWallet,
    ]),
    ...report.walls.map((w) => [
      'order-book-wall',
      w.exchange,
      w.symbol,
      w.observedAt,
      w.side,
      w.price,
      w.quantity,
      w.value,
      w.quote,
      null,
      null,
    ]),
  ]);
}
function display(value: string | number | null): string {
  if (typeof value !== 'number') return escape(value);
  return escape(
    Number(value.toFixed(Math.abs(value) >= 100 ? 2 : 6)).toLocaleString(
      'en-GB',
      { maximumFractionDigits: 6 },
    ),
  );
}
function table(headers: string[], rows: (string | number | null)[][]): string {
  if (!rows.length) return '<p>No matching results.</p>';
  return (
    '<div class="scroll"><table><thead><tr>' +
    headers.map((h) => '<th>' + escape(h) + '</th>').join('') +
    '</tr></thead><tbody>' +
    rows
      .map(
        (row) =>
          '<tr>' +
          row.map((c) => '<td>' + display(c) + '</td>').join('') +
          '</tr>',
      )
      .join('') +
    '</tbody></table></div>'
  );
}
function renderHtml(report: Report, refresh = false): string {
  return (
    '<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    (refresh ? '<meta http-equiv="refresh" content="60">' : '') +
    '<title>' +
    escape(report.asset) +
    ' crypto whale tracker</title><style>' +
    'body{font:15px system-ui,sans-serif;margin:30px auto;padding:0 18px;max-width:1200px;color:#17202a}' +
    '.scroll{overflow:auto}table{border-collapse:collapse;width:100%;font-size:13px}' +
    'th,td{text-align:left;padding:8px;border-bottom:1px solid #ddd;white-space:nowrap}th{background:#f3f5f7}' +
    '</style></head><body><h1>' +
    escape(report.asset) +
    ' crypto whale tracker</h1><p>' +
    escape(report.network) +
    ' | Updated ' +
    escape(report.updatedAt) +
    '</p><h2>Exchanges</h2>' +
    table(
      [
        'Exchange',
        'Market',
        'Quote',
        'Observed trades',
        'Threshold',
        'Detected events',
        'Buy value',
        'Sell value',
        'Net buy value',
      ],
      report.exchanges.map((e) => [
        e.exchange,
        e.market,
        e.quote,
        e.observedTrades,
        e.threshold,
        e.whaleEvents,
        e.buyValue,
        e.sellValue,
        e.netBuyValue,
      ]),
    ) +
    '<h2>Large trades</h2>' +
    table(
      [
        'Time (UTC)',
        'Exchange',
        'Side',
        'Type',
        'Fills',
        'Average price',
        'Quantity',
        'Value',
        'Quote',
        'Hyperliquid taker',
      ],
      report.trades
        .slice(0, 200)
        .map((e) => [
          e.endTime,
          e.exchange,
          e.side,
          e.kind,
          e.fills,
          e.averagePrice,
          e.quantity,
          e.value,
          e.quote,
          e.takerWallet,
        ]),
    ) +
    '<h2>Order book walls</h2>' +
    table(
      [
        'Observed (UTC)',
        'Exchange',
        'Side',
        'Price',
        'Quantity',
        'Value',
        'Quote',
        'Distance from mid (%)',
        'Multiple of median',
      ],
      report.walls.map((w) => [
        w.observedAt,
        w.exchange,
        w.side,
        w.price,
        w.quantity,
        w.value,
        w.quote,
        w.distancePercent,
        w.medianMultiple,
      ]),
    ) +
    '<h2>Hyperliquid taker wallets</h2>' +
    table(
      [
        'Wallet',
        'Events',
        'Buy value (USDC)',
        'Sell value (USDC)',
        'Net buy value (USDC)',
      ],
      report.wallets.map((w) => [
        w.wallet,
        w.events,
        w.buyValue,
        w.sellValue,
        w.netBuyValue,
      ]),
    ) +
    (report.errors.length
      ? '<h2>Request errors</h2>' +
        table(
          ['Exchange', 'Source', 'Error'],
          report.errors.map((e) => [e.exchange, e.source, e.message]),
        )
      : '') +
    '</body></html>'
  );
}
function renderRss(report: Report): string {
  const items = report.trades
    .slice(0, 100)
    .map((e) => {
      const title =
        report.asset +
        ' ' +
        e.side +
        ' on ' +
        e.exchange +
        ': ' +
        e.value.toFixed(2) +
        ' ' +
        e.quote;
      const description =
        e.fills +
        ' fill(s), ' +
        e.quantity +
        ' ' +
        report.asset +
        ', average price ' +
        e.averagePrice +
        ' ' +
        e.quote +
        (e.takerWallet ? ', Hyperliquid taker ' + e.takerWallet : '');
      return (
        '<item><title>' +
        escape(title) +
        '</title><description>' +
        escape(description) +
        '</description><guid isPermaLink="false">' +
        escape(report.network + ':' + report.asset + ':' + e.id) +
        '</guid><pubDate>' +
        new Date(e.endTime).toUTCString() +
        '</pubDate></item>'
      );
    })
    .join('');
  return (
    '<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>' +
    escape(report.asset + ' crypto whale tracker') +
    '</title><link>https://siebly.com/</link><description>Large crypto trades detected from public exchange data</description><lastBuildDate>' +
    new Date(report.updatedAt).toUTCString() +
    '</lastBuildDate>' +
    items +
    '</channel></rss>'
  );
}
function render(report: Report, kind: string): string {
  switch (kind) {
    case 'csv':
      return renderCsv(report);
    case 'html':
      return renderHtml(report);
    case 'rss':
      return renderRss(report);
    case 'json':
      return JSON.stringify(report, null, 2) + '\n';
    default:
      throw new Error('Unsupported format: ' + kind);
  }
}
async function save(path: string, content: string): Promise<void> {
  await mkdir(dirname(resolve(path)), { recursive: true });
  const temp = resolve(path) + '.' + process.pid + '.tmp';
  await writeFile(temp, content, 'utf8');
  await rename(temp, resolve(path));
}
function canonical(path: string): string {
  try {
    return realpathSync(path);
  } catch (error) {
    if (isRecord(error) && error.code === 'ENOENT') return resolve(path);
    throw error;
  }
}
function print(report: Report): void {
  console.log(
    asset + ' whale tracker (' + report.network + '), ' + report.updatedAt,
  );
  console.table(
    report.exchanges.map((e) => ({
      exchange: e.exchange,
      trades: e.observedTrades,
      quote: e.quote,
      threshold: Number(e.threshold.toFixed(2)),
      detected: e.whaleEvents,
      buy: Number(e.buyValue.toFixed(2)),
      sell: Number(e.sellValue.toFixed(2)),
    })),
  );
  console.table(
    [...report.trades]
      .sort((a, b) => b.value - a.value)
      .slice(0, 20)
      .map((e) => ({
        exchange: e.exchange,
        time: e.endTime,
        side: e.side,
        fills: e.fills,
        value: Number(e.value.toFixed(2)),
        quote: e.quote,
        wallet: e.takerWallet,
      })),
  );
  console.log('Order book walls: ' + report.walls.length);
  if (report.walls.length) {
    console.table(
      report.walls.slice(0, 20).map((w) => ({
        exchange: w.exchange,
        side: w.side,
        price: w.price,
        value: Number(w.value.toFixed(2)),
        quote: w.quote,
        distancePercent: Number(w.distancePercent.toFixed(3)),
      })),
    );
  }
}
async function main(): Promise<void> {
  if (cli.help) {
    console.log(
      [
        'Usage: node crypto-whale-tracker-api.mts [options]',
        '--asset BTC                 Coin to scan',
        '--exchanges hyperliquid,binance  Comma-separated exchanges',
        '--count 100                 Recent trades per exchange, up to 1000',
        '--min-value 10000           Minimum value in quote currency',
        '--percentile 95             Per-exchange percentile; 0 uses only --min-value',
        '--stream 15                 Also collect Hyperliquid WebSocket trades for this many seconds',
        '--sweep-ms 0                Time window for grouping same-side fills; default same timestamp',
        '--individual                Disable grouping of fills',
        '--wall-multiple 5           Order book level size relative to the median',
        '--band-percent 2            Maximum order book distance from the midpoint',
        '--side both                 buy, sell or both',
        '--wallet ADDRESS            Filter by Hyperliquid taker wallet',
        '--input FILE                Analyse a saved dataset offline',
        '--store FILE                Load, update and save accumulated data',
        '--out FILE                  Export a report',
        '--format json               json, csv, html or rss',
        '--watch 30                  Seconds between scans, minimum 10',
        '--rounds 3                  Number of scans when watching; default unlimited',
        '--port 8787                 Serve a dashboard and REST API on localhost',
        '--testnet                   Use Hyperliquid Testnet',
      ].join('\n'),
    );
    return;
  }
  const watch =
    cli.watch === undefined
      ? undefined
      : optionNumber('watch', '30', 10, 86400, true);
  const port =
    cli.port === undefined
      ? undefined
      : optionNumber('port', '8787', 1, 65535, true);
  const rounds =
    cli.rounds === undefined
      ? undefined
      : optionNumber('rounds', '1', 1, 100000, true);
  check(
    rounds === undefined || watch !== undefined,
    '--rounds requires --watch',
  );
  check(!(cli.input && cli.store), 'Use either --input or --store');
  check(
    !(streamSeconds && (cli.input || !selected.includes('hyperliquid'))),
    '--stream requires live Hyperliquid data',
  );
  check(
    !(cli.input && watch !== undefined),
    '--input cannot be combined with --watch',
  );
  check(
    !(port !== undefined && watch !== undefined),
    'The server refreshes on request; do not combine --port and --watch',
  );
  check(
    !(port !== undefined && cli.out),
    'Use the server export endpoints instead of --out',
  );
  const paths = [cli.input, cli.store, cli.out]
    .filter((p): p is string => p !== undefined)
    .map(canonical);
  check(
    ![cli.input, cli.store, cli.out].includes(''),
    'File paths cannot be empty',
  );
  check(
    new Set(paths).size === paths.length,
    'Input, store and output files must be different',
  );

  let data = emptyDataset();
  if (cli.input) data = await load(cli.input);
  if (cli.store) {
    let exists = true;
    try {
      await stat(cli.store);
    } catch (error) {
      if (!isRecord(error) || error.code !== 'ENOENT') throw error;
      exists = false;
    }
    if (exists) data = await load(cli.store);
  }
  const update = async (): Promise<Report> => {
    if (!cli.input) {
      data = await scan(data);
      if (cli.store) await save(cli.store, JSON.stringify(data));
    }
    return analyse(data);
  };

  if (port !== undefined) {
    let cached: { report: Report; at: number } | undefined;
    let pending: Promise<Report> | undefined;
    const getReport = async (): Promise<Report> => {
      if (cached && (cli.input || Date.now() - cached.at < 30000))
        return cached.report;
      if (!pending) {
        pending = update()
          .then((report) => {
            cached = { report, at: Date.now() };
            return report;
          })
          .finally(() => {
            pending = undefined;
          });
      }
      return pending;
    };
    const server = createServer(async (req, res) => {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-store');
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, {
          Allow: 'GET, HEAD',
          'Content-Type': 'application/json',
        });
        res.end(JSON.stringify({ error: 'Method not allowed' }));
        return;
      }
      const send = (status: number, type: string, body: string) => {
        res.writeHead(status, { 'Content-Type': type + '; charset=utf-8' });
        res.end(req.method === 'HEAD' ? undefined : body);
      };
      try {
        const address = server.address();
        const actualPort =
          address && typeof address === 'object' ? address.port : port;
        const host = req.headers.host;
        if (
          host !== '127.0.0.1:' + actualPort &&
          host !== 'localhost:' + actualPort
        ) {
          send(
            403,
            'application/json',
            JSON.stringify({ error: 'Unexpected host' }),
          );
          return;
        }
        const url = new URL(req.url ?? '/', 'http://127.0.0.1:' + actualPort);
        const path = url.pathname;
        if (
          ![
            '/',
            '/api/whales',
            '/api/trades',
            '/api/walls',
            '/api/wallets',
            '/api/export',
            '/feed.xml',
          ].includes(path)
        ) {
          send(404, 'application/json', JSON.stringify({ error: 'Not found' }));
          return;
        }
        const allowed =
          path === '/api/export'
            ? ['format']
            : path === '/feed.xml'
              ? []
              : ['exchange'];
        for (const key of url.searchParams.keys()) {
          if (!allowed.includes(key)) {
            send(
              400,
              'application/json',
              JSON.stringify({ error: 'Unknown parameter: ' + key }),
            );
            return;
          }
        }
        const exchange = url.searchParams.get('exchange');
        if (
          exchange !== null &&
          (!isExchange(exchange) || !selected.includes(exchange))
        ) {
          send(
            400,
            'application/json',
            JSON.stringify({ error: 'Exchange is not selected' }),
          );
          return;
        }
        const exportFormat = url.searchParams.get('format') ?? 'json';
        if (!['json', 'csv', 'html', 'rss'].includes(exportFormat)) {
          send(
            400,
            'application/json',
            JSON.stringify({ error: 'Unsupported format' }),
          );
          return;
        }
        const report = await getReport();
        const json = (value: unknown) =>
          send(200, 'application/json', JSON.stringify(value));
        const matches = (row: { exchange: Exchange }) =>
          exchange === null || row.exchange === exchange;
        if (path === '/')
          send(
            200,
            'text/html',
            renderHtml(
              exchange === null
                ? report
                : {
                    ...report,
                    exchanges: report.exchanges.filter(matches),
                    trades: report.trades.filter(matches),
                    walls: report.walls.filter(matches),
                    wallets: exchange === 'hyperliquid' ? report.wallets : [],
                    errors: report.errors.filter(matches),
                  },
              !cli.input,
            ),
          );
        else if (path === '/api/trades') json(report.trades.filter(matches));
        else if (path === '/api/walls') json(report.walls.filter(matches));
        else if (path === '/api/wallets')
          json(
            exchange === null || exchange === 'hyperliquid'
              ? report.wallets
              : [],
          );
        else if (path === '/api/whales')
          json(
            exchange === null
              ? report
              : {
                  ...report,
                  exchanges: report.exchanges.filter(matches),
                  trades: report.trades.filter(matches),
                  walls: report.walls.filter(matches),
                  wallets: exchange === 'hyperliquid' ? report.wallets : [],
                  errors: report.errors.filter(matches),
                },
          );
        else {
          const kind = path === '/feed.xml' ? 'rss' : exportFormat;
          const types: Record<string, string> = {
            json: 'application/json',
            csv: 'text/csv',
            html: 'text/html',
            rss: 'application/rss+xml',
          };
          send(200, types[kind] ?? 'application/json', render(report, kind));
        }
      } catch (error) {
        send(
          500,
          'application/json',
          JSON.stringify({ error: errorMessage(error) }),
        );
      }
    });
    server.listen(port, '127.0.0.1', () =>
      console.log('Crypto whale tracker: http://127.0.0.1:' + port),
    );
    return;
  }

  let stopped = false;
  const controller = new AbortController();
  if (watch !== undefined) {
    process.once('SIGINT', () => {
      stopped = true;
      controller.abort();
    });
    process.once('SIGTERM', () => {
      stopped = true;
      controller.abort();
    });
  }
  for (let round = 1; !stopped; round++) {
    const report = await update();
    print(report);
    for (const e of report.errors)
      console.error(e.exchange + ' ' + e.source + ': ' + e.message);
    if (cli.out) {
      await save(cli.out, render(report, format));
      console.log('Saved ' + cli.out);
    }
    process.exitCode = report.errors.length ? 1 : 0;
    if (
      watch === undefined ||
      stopped ||
      (rounds !== undefined && round >= rounds)
    )
      break;
    try {
      await sleep(watch * 1000, undefined, { signal: controller.signal });
    } catch (error) {
      if (!stopped) throw error;
    }
  }
}
await main();
