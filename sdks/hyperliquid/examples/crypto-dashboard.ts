import { writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { parseArgs } from 'node:util';
import {
  RestClient as HyperliquidClient,
  WebsocketClient,
  DefaultLogger,
  type GetCandlesRequest,
  type PerpAssetContext,
  type WebsocketSubscription,
} from '@siebly/hyperliquid-api';
import { MainClient as BinanceClient, type KlinesParams } from 'binance';
import { RestClientV5 as BybitClient, type GetKlineParamsV5 } from 'bybit-api';
import { RestClient as OkxClient, type CandleRequest } from 'okx-api';
import {
  RestClientV2 as BitgetClient,
  type SpotCandlesRequestV2,
} from 'bitget-api';
import {
  SpotClient as KucoinClient,
  type GetSpotKlinesRequest,
} from 'kucoin-api';
import { RestClient as GateClient, type GetSpotCandlesReq } from 'gateio-api';
import {
  CBAdvancedTradeClient as CoinbaseClient,
  type GetAdvTradePublicProductCandlesRequest,
} from 'coinbase-api';
import {
  SpotClient as KrakenClient,
  type SpotGetOHLCParams,
} from '@siebly/kraken-api';
import {
  FuturesClient as HtxClient,
  type FuturesGetKlinesReq,
} from '@siebly/htx-api';

import type { SpotOrderBookParams } from 'binance';
import type { GetOrderbookParamsV5 } from 'bybit-api';
import type { GetSpotOrderBookReq } from 'gateio-api';
import type { SpotGetOrderBookParams } from '@siebly/kraken-api';
import {
  SpotClient as HtxSpotClient,
  type SpotGetDepthReq,
} from '@siebly/htx-api';
import { createServer, type ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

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
const INTERVAL_MS = {
  '1m': 60_000,
  '5m': 300_000,
  '15m': 900_000,
  '1h': 3_600_000,
  '4h': 14_400_000,
  '1d': 86_400_000,
};
type Interval = keyof typeof INTERVAL_MS;

export type Exchange = (typeof EXCHANGES)[number];

interface Candle {
  exchange: Exchange;
  symbol: string;
  interval: Interval;
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

interface Series {
  exchange: Exchange;
  asset: string;
  interval: Interval;
}

type Mapping<T> = Record<Interval, T>;

const BYBIT_INTERVALS: Mapping<GetKlineParamsV5['interval']> = {
  '1m': '1',
  '5m': '5',
  '15m': '15',
  '1h': '60',
  '4h': '240',
  '1d': 'D',
};
const OKX_INTERVALS: Mapping<NonNullable<CandleRequest['bar']>> = {
  '1m': '1m',
  '5m': '5m',
  '15m': '15m',
  '1h': '1H',
  '4h': '4H',
  '1d': '1Dutc',
};
const BITGET_INTERVALS: Mapping<SpotCandlesRequestV2['granularity']> = {
  '1m': '1min',
  '5m': '5min',
  '15m': '15min',
  '1h': '1h',
  '4h': '4h',
  '1d': '1Dutc',
};
const KUCOIN_INTERVALS: Mapping<GetSpotKlinesRequest['type']> = {
  '1m': '1min',
  '5m': '5min',
  '15m': '15min',
  '1h': '1hour',
  '4h': '4hour',
  '1d': '1day',
};
const COINBASE_INTERVALS: Mapping<
  GetAdvTradePublicProductCandlesRequest['granularity']
> = {
  '1m': 'ONE_MINUTE',
  '5m': 'FIVE_MINUTE',
  '15m': 'FIFTEEN_MINUTE',
  '1h': 'ONE_HOUR',
  '4h': 'ONE_HOUR',
  '1d': 'ONE_DAY',
};
const KRAKEN_INTERVALS: Mapping<NonNullable<SpotGetOHLCParams['interval']>> = {
  '1m': 1,
  '5m': 5,
  '15m': 15,
  '1h': 60,
  '4h': 240,
  '1d': 1440,
};
const HTX_INTERVALS: Mapping<FuturesGetKlinesReq['period']> = {
  '1m': '1min',
  '5m': '5min',
  '15m': '15min',
  '1h': '60min',
  '4h': '4hour',
  '1d': '1day',
};

function candle(
  s: Series,
  symbol: string,
  timestamp: number | string,
  open: number | string,
  high: number | string,
  low: number | string,
  close: number | string,
  volume: number | string,
): Candle {
  const fields = { timestamp, open, high, low, close, volume };
  for (const [name, value] of Object.entries(fields)) {
    if (
      value === undefined ||
      value === null ||
      value === '' ||
      !Number.isFinite(Number(value))
    ) {
      throw new Error(
        `${s.exchange} returned an invalid ${name} value for ${symbol}`,
      );
    }
  }
  return {
    exchange: s.exchange,
    symbol,
    interval: s.interval,
    timestamp: Number(timestamp),
    open: Number(open),
    high: Number(high),
    low: Number(low),
    close: Number(close),
    volume: Number(volume),
  };
}

function rowsOrThrow<T>(rows: T[] | undefined | null, exchange: Exchange): T[] {
  if (!Array.isArray(rows))
    throw new Error(`${exchange} returned an invalid candle response`);
  return rows;
}

let hyperliquid = new HyperliquidClient();
const binance = new BinanceClient();
const bybit = new BybitClient();
const okx = new OkxClient();
const bitget = new BitgetClient();
const kucoin = new KucoinClient();
const gateio = new GateClient();
const coinbase = new CoinbaseClient();
const kraken = new KrakenClient();
const htx = new HtxClient();

interface Window {
  start: number;
  end: number;
}

const sec = (ms: number): number => Math.floor(ms / 1000);

async function requestWindow(s: Series, w: Window): Promise<Candle[]> {
  const { exchange, asset: base, interval } = s;
  const quote = 'USDT';
  const limit = Math.ceil((w.end - w.start) / INTERVAL_MS[interval]);
  const last = w.end - 1;
  const pair = `${base}${quote}`;
  const dashed = `${base}-${quote}`;

  switch (exchange) {
    case 'hyperliquid': {
      const params: GetCandlesRequest = {
        coin: base,
        interval,
        startTime: w.start,
        endTime: last,
      };
      const rows = await hyperliquid.getCandles(params);
      return rowsOrThrow(rows, exchange).map((k) =>
        candle(s, base, k.t, k.o, k.h, k.l, k.c, k.v),
      );
    }
    case 'binance': {
      const params: KlinesParams = {
        symbol: pair,
        interval,
        startTime: w.start,
        endTime: last,
        limit,
      };
      const rows = await binance.getKlines(params);
      return rowsOrThrow(rows, exchange).map((k) =>
        candle(s, pair, k[0], k[1], k[2], k[3], k[4], k[5]),
      );
    }
    case 'bybit': {
      const params: GetKlineParamsV5 = {
        category: 'spot',
        symbol: pair,
        interval: BYBIT_INTERVALS[interval],
        start: w.start,
        end: last,
        limit,
      };
      const res = await bybit.getKline(params);
      return rowsOrThrow(res.result?.list, exchange).map((k) =>
        candle(s, pair, Number(k[0]), k[1], k[2], k[3], k[4], k[5]),
      );
    }
    case 'okx': {
      const params: CandleRequest = {
        instId: dashed,
        bar: OKX_INTERVALS[interval],
        before: String(w.start - 1),
        after: String(w.end),
        limit: String(limit),
      };
      if (w.start === 0) delete params.before;
      const rows = await okx.getHistoricCandles(params);
      return rowsOrThrow(rows, exchange).map((k) =>
        candle(s, dashed, Number(k[0]), k[1], k[2], k[3], k[4], k[5]),
      );
    }
    case 'bitget': {
      const params: SpotCandlesRequestV2 = {
        symbol: pair,
        granularity: BITGET_INTERVALS[interval],
        startTime: String(w.start - 1),
        endTime: String(last),
        limit: String(limit),
      };
      const rows = (await bitget.getSpotCandles(params)).data;
      return rowsOrThrow(rows, exchange).map((k) =>
        candle(s, pair, Number(k[0]), k[1], k[2], k[3], k[4], k[5]),
      );
    }
    case 'kucoin': {
      const params: GetSpotKlinesRequest = {
        symbol: dashed,
        type: KUCOIN_INTERVALS[interval],
        startAt: sec(w.start),
        endAt: sec(last),
      };
      const res = await kucoin.getKlines(params);
      return rowsOrThrow(res.data, exchange).map((k) =>
        candle(s, dashed, Number(k[0]) * 1000, k[1], k[3], k[4], k[2], k[5]),
      );
    }
    case 'gateio': {
      const symbol = `${base}_${quote}`;
      const params: GetSpotCandlesReq = {
        currency_pair: symbol,
        interval,
        from: sec(w.start),
        to: sec(last),
      };
      const rows = await gateio.getSpotCandles(params);
      return rowsOrThrow(rows, exchange).map((k) =>
        candle(s, symbol, Number(k[0]) * 1000, k[5], k[3], k[4], k[2], k[6]),
      );
    }
    case 'coinbase': {
      const symbol = `${base}-${quote === 'USDT' ? 'USD' : quote}`;
      const params: GetAdvTradePublicProductCandlesRequest = {
        product_id: symbol,
        start: String(sec(w.start)),
        end: String(sec(last)),
        granularity: COINBASE_INTERVALS[interval],
        limit,
      };
      const res = await coinbase.getPublicProductCandles(params);
      return rowsOrThrow(res.candles, exchange).map((k) =>
        candle(
          s,
          symbol,
          Number(k.start) * 1000,
          k.open,
          k.high,
          k.low,
          k.close,
          k.volume,
        ),
      );
    }
    case 'kraken': {
      const symbol = `${base}${quote === 'USDT' ? 'USD' : quote}`;
      const params: SpotGetOHLCParams = {
        pair: symbol,
        interval: KRAKEN_INTERVALS[interval],
        since: Math.max(0, sec(w.start) - 1),
      };
      const res = await kraken.getCandles(params);
      const key = Object.keys(res.result ?? {}).find((k) => k !== 'last');
      if (!key) return [];
      const rows = res.result[key];
      if (!Array.isArray(rows))
        throw new Error('kraken returned an invalid candle response');
      return rows.map((k) =>
        candle(s, symbol, Number(k[0]) * 1000, k[1], k[2], k[3], k[4], k[6]),
      );
    }
    case 'htx': {
      const params: FuturesGetKlinesReq = {
        contract_code: dashed,
        period: HTX_INTERVALS[interval],
        from: sec(w.start),
        to: sec(last),
      };
      const res = await htx.getLinearSwapKlines(params);
      return rowsOrThrow(res.data, exchange).map((k) =>
        candle(
          s,
          dashed,
          k.id * 1000,
          k.open,
          k.high,
          k.low,
          k.close,
          k.amount,
        ),
      );
    }
    default: {
      const exhaustive: never = exchange;
      throw new Error(`Unsupported exchange "${String(exhaustive)}"`);
    }
  }
}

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
          () => reject(new Error(`${exchange} request timed out`)),
          20_000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error !== null && typeof error === 'object') {
    if (
      'body' in error &&
      error.body !== null &&
      typeof error.body === 'object'
    ) {
      const body = error.body;
      if ('msg' in body && typeof body.msg === 'string') return body.msg;
      if ('message' in body && typeof body.message === 'string')
        return body.message;
    }
    if ('message' in error && typeof error.message === 'string')
      return error.message;
  }
  return String(error);
}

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
      const response = required(
        await hyperliquid.getOrderBook({ coin: asset }),
        exchange,
      );
      const [bids, asks] = response.levels;
      return {
        symbol: asset,
        quote: 'USDC',
        market: 'perpetual',
        time: response.time,
        bids: bids.map((l) => level(l.px, l.sz)),
        asks: asks.map((l) => level(l.px, l.sz)),
      };
    }
    case 'binance': {
      const symbol = asset + 'USDT';
      const params: SpotOrderBookParams = { symbol, limit: depth };
      const book = await binance.getOrderBook(params);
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
      const res = await bybit.getOrderbook(params);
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
      const [book] = await okx.getOrderBook({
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
      const res = await bitget.getSpotOrderBookDepth({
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
      const res = await kucoin.getOrderBookLevel100({ symbol });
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
      const book = await gateio.getSpotOrderBook(params);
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
      const { pricebook } = await coinbase.getPublicProductBook({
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
      const res = await kraken.getOrderBook(params);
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
      const res = await new HtxSpotClient().getMarketDepth(params);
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

export class DashboardInputError extends Error {}

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new DashboardInputError(message);
}

const isExchange = (value: string): value is Exchange =>
  (EXCHANGES as readonly string[]).includes(value);

function integer(
  value: string,
  name: string,
  min: number,
  max: number,
): number {
  const n = Number(value);
  check(
    /^[0-9]+$/.test(value) && Number.isInteger(n) && n >= min && n <= max,
    name + ' must be an integer from ' + min + ' to ' + max,
  );
  return n;
}

export interface DashboardOptions {
  assets?: string[];
  exchanges?: string[];
  testnet?: boolean;
}

type Settled<T> = { data: T; error?: never } | { data: null; error: string };

async function settle<T>(
  task: () => Promise<T>,
  exchange: Exchange,
): Promise<Settled<T>> {
  try {
    return { data: await withTimeout(task(), exchange) };
  } catch (error) {
    return { data: null, error: errorMessage(error) };
  }
}

interface Quote {
  exchange: Exchange;
  asset: string;
  symbol: string;
  quote: Book['quote'];
  market: Book['market'];
  bid: number;
  ask: number;
  mid: number;
  spreadBps: number;
  receivedAt: string;
}

function quoteFrom(book: Book, asset: string): Quote {
  const bid = book.bids[0].price;
  const ask = book.asks[0].price;
  const mid = (bid + ask) / 2;
  return {
    exchange: book.exchange,
    asset,
    symbol: book.symbol,
    quote: book.quote,
    market: book.market,
    bid,
    ask,
    mid,
    spreadBps: ((ask - bid) / mid) * 10_000,
    receivedAt: book.receivedAt,
  };
}

function perpetual(coin: string, ctx: PerpAssetContext) {
  const markPrice = Number(ctx.markPx);
  const previous = Number(ctx.prevDayPx);
  const openInterest = Number(ctx.openInterest);
  return {
    coin,
    markPrice,
    oraclePrice: Number(ctx.oraclePx),
    changePercent:
      previous > 0 ? ((markPrice - previous) / previous) * 100 : null,
    fundingPercentPerHour: Number(ctx.funding) * 100,
    openInterest,
    openInterestValue: openInterest * markPrice,
    volume24h: Number(ctx.dayNtlVlm),
  };
}

export interface DashboardLiveEvent {
  type: 'quote' | 'trade';
  coin: string;
  receivedAt: string;
  time?: string;
  id?: number;
  side?: 'buy' | 'sell';
  price?: number;
  size?: number;
  bid?: number | null;
  ask?: number | null;
}

const dashboardIntervals = ['1m', '5m', '15m', '1h', '1d'] as const;
type DashboardInterval = (typeof dashboardIntervals)[number];

export function createCryptoDashboard(options: DashboardOptions = {}) {
  const testnet = options.testnet ?? false;
  const assets = [
    ...new Set(
      (options.assets ?? ['BTC', 'ETH', 'SOL', 'HYPE']).map((asset) =>
        asset.trim().toUpperCase(),
      ),
    ),
  ];
  check(
    assets.length >= 1 && assets.length <= 6,
    'Choose between 1 and 6 assets',
  );
  for (const asset of assets) {
    check(/^[A-Z0-9]{1,15}$/.test(asset), 'Invalid asset: ' + asset);
  }
  const exchanges = [
    ...new Set(options.exchanges ?? (testnet ? ['hyperliquid'] : EXCHANGES)),
  ];
  check(exchanges.length > 0, 'Choose at least one exchange');
  for (const exchange of exchanges) {
    check(isExchange(exchange), 'Unknown exchange: ' + exchange);
    check(
      !testnet || exchange === 'hyperliquid',
      'Testnet mode supports Hyperliquid only',
    );
  }
  const selectedExchanges = exchanges.filter(isExchange);

  // One dashboard process serves one network at a time.
  hyperliquid = new HyperliquidClient({ testnet });

  const cache = new Map<string, { expires: number; value: Promise<unknown> }>();
  function cached<T>(
    key: string,
    seconds: number,
    load: () => Promise<T>,
  ): Promise<T> {
    const now = Date.now();
    const hit = cache.get(key);
    if (hit && hit.expires > now) return hit.value as Promise<T>;
    for (const [k, entry] of cache) {
      if (entry.expires <= now) cache.delete(k);
    }
    const value = load().catch((error: unknown) => {
      if (cache.get(key)?.value === value) cache.delete(key);
      throw error;
    });
    cache.set(key, { expires: now + seconds * 1000, value });
    return value;
  }

  function assetName(value: string): string {
    const asset = value.toUpperCase();
    check(assets.includes(asset), 'Asset is not configured: ' + value);
    return asset;
  }

  function exchangeName(value: string): Exchange {
    check(
      isExchange(value) && selectedExchanges.includes(value),
      'Exchange is not configured: ' + value,
    );
    return value;
  }

  const book = (exchange: Exchange, asset: string) =>
    cached('book:' + exchange + ':' + asset, 15, () =>
      fetchBook(exchange, asset, 20),
    );

  // Limit concurrent requests when several assets and exchanges are collected.
  let active = 0;
  const waiting: Array<() => void> = [];
  async function limited<T>(task: () => Promise<T>): Promise<T> {
    if (active >= 10) await new Promise<void>((done) => waiting.push(done));
    else active++;
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  }

  const hyperliquidContexts = () =>
    cached('contexts', 30, () => hyperliquid.getPerpAssetContexts());

  async function perpetuals() {
    if (!selectedExchanges.includes('hyperliquid'))
      return { data: [] as ReturnType<typeof perpetual>[] };
    return settle(async () => {
      const [meta, contexts] = await hyperliquidContexts();
      return assets.flatMap((asset) => {
        const i = meta.universe.findIndex(
          (item) => item.name === asset && !item.isDelisted,
        );
        const ctx = contexts[i];
        return i >= 0 && ctx ? [perpetual(asset, ctx)] : [];
      });
    }, 'hyperliquid');
  }

  async function overview() {
    return cached('overview', 15, async () => {
      const [rows, perp] = await Promise.all([
        Promise.all(
          assets.map(async (asset) => {
            const results = await Promise.all(
              selectedExchanges.map(async (exchange) => ({
                exchange,
                result: await limited(() =>
                  settle(
                    async () => quoteFrom(await book(exchange, asset), asset),
                    exchange,
                  ),
                ),
              })),
            );
            const quotes = results.flatMap(({ result }) =>
              result.data ? [result.data] : [],
            );
            const errors = results.flatMap(({ exchange, result }) =>
              result.error !== undefined
                ? [{ exchange, error: result.error }]
                : [],
            );
            const sorted = quotes.map((q) => q.mid).sort((a, b) => a - b);
            const middle = Math.floor(sorted.length / 2);
            const median =
              sorted.length === 0
                ? null
                : sorted.length % 2 === 1
                  ? sorted[middle]
                  : (sorted[middle - 1] + sorted[middle]) / 2;
            return { asset, median, quotes, errors };
          }),
        ),
        perpetuals(),
      ]);
      return {
        generatedAt: new Date().toISOString(),
        network: testnet ? 'Hyperliquid Testnet' : 'Mainnet',
        assets: rows,
        perpetuals: perp,
      };
    });
  }

  async function market(
    assetValue = assets[0],
    exchangeValue = selectedExchanges[0] as string,
    intervalValue = '1h',
  ) {
    const asset = assetName(assetValue);
    const exchange = exchangeName(exchangeValue);
    check(
      (dashboardIntervals as readonly string[]).includes(intervalValue),
      'Unsupported interval: ' + intervalValue,
    );
    const interval = intervalValue as DashboardInterval;
    const [candles, orderBook] = await Promise.all([
      settle(
        () =>
          cached(
            'candles:' + exchange + ':' + asset + ':' + interval,
            30,
            async () => {
              const end = Date.now();
              const start =
                Math.floor(end / INTERVAL_MS[interval]) *
                  INTERVAL_MS[interval] -
                95 * INTERVAL_MS[interval];
              const rows = await limited(() =>
                requestWindow(
                  { exchange, asset, interval },
                  { start, end: end + 1 },
                ),
              );
              const unique = new Map<number, Candle>();
              for (const row of rows) {
                if (row.timestamp >= start && row.timestamp <= end)
                  unique.set(row.timestamp, row);
              }
              const sorted = [...unique.values()]
                .sort((a, b) => a.timestamp - b.timestamp)
                .slice(-96);
              if (!sorted.length)
                throw new Error(exchange + ' returned no candles for ' + asset);
              return sorted;
            },
          ),
        exchange,
      ),
      settle(() => limited(() => book(exchange, asset)), exchange),
    ]);
    return {
      generatedAt: new Date().toISOString(),
      asset,
      exchange,
      interval,
      candles,
      orderBook,
    };
  }

  function csv(data: Awaited<ReturnType<typeof overview>>): string {
    const cell = (v: string | number) => {
      const s = String(v);
      return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    const rows: Array<Array<string | number>> = [
      [
        'asset',
        'exchange',
        'symbol',
        'market',
        'quote',
        'bid',
        'ask',
        'mid',
        'spread_bps',
        'received_at',
        'error',
      ],
    ];
    for (const item of data.assets) {
      for (const q of item.quotes) {
        rows.push([
          q.asset,
          q.exchange,
          q.symbol,
          q.market,
          q.quote,
          q.bid,
          q.ask,
          q.mid,
          q.spreadBps.toFixed(3),
          q.receivedAt,
          '',
        ]);
      }
      for (const e of item.errors) {
        rows.push([
          item.asset,
          e.exchange,
          '',
          '',
          '',
          '',
          '',
          '',
          '',
          data.generatedAt,
          e.error,
        ]);
      }
    }
    return rows.map((row) => row.map(cell).join(',')).join('\r\n') + '\r\n';
  }

  const clients = new Set<ServerResponse>();
  const recent: DashboardLiveEvent[] = [];
  let ws: WebsocketClient | undefined;
  let closed = false;

  function receive(event: DashboardLiveEvent) {
    if (closed) return;
    recent.push(event);
    if (recent.length > 100) recent.shift();
    const message = 'event: market\ndata: ' + JSON.stringify(event) + '\n\n';
    for (const client of clients) {
      if (client.writableLength > 256_000) {
        client.destroy();
        clients.delete(client);
      } else {
        client.write(message);
      }
    }
  }

  function startStream() {
    if (ws || closed || !selectedExchanges.includes('hyperliquid')) return;
    const client = new WebsocketClient(
      { testnet },
      { ...DefaultLogger, info() {}, trace() {} },
    );
    ws = client;
    client.on('message', (event) => {
      if (event.channel === 'bbo' && assets.includes(event.data.coin)) {
        const [bid, ask] = event.data.bbo;
        receive({
          type: 'quote',
          coin: event.data.coin,
          bid: bid ? Number(bid.px) : null,
          ask: ask ? Number(ask.px) : null,
          receivedAt: new Date().toISOString(),
        });
      } else if (event.channel === 'trades') {
        for (const trade of event.data) {
          if (!assets.includes(trade.coin)) continue;
          receive({
            type: 'trade',
            coin: trade.coin,
            id: trade.tid,
            time: new Date(trade.time).toISOString(),
            side: trade.side === 'B' ? 'buy' : 'sell',
            price: Number(trade.px),
            size: Number(trade.sz),
            receivedAt: new Date().toISOString(),
          });
        }
      }
    });
    client.on('exception', (error) =>
      console.error('WebSocket exception:', errorMessage(error)),
    );
    const topics: WebsocketSubscription[] = assets.flatMap(
      (coin): WebsocketSubscription[] => [
        { type: 'bbo', coin },
        { type: 'trades', coin },
      ],
    );
    client.subscribe(topics).catch((error: unknown) => {
      console.error('WebSocket subscription failed:', errorMessage(error));
      client.closeAll();
      if (ws === client) ws = undefined;
    });
  }

  const heartbeat = setInterval(() => {
    for (const client of clients) client.write(': heartbeat\n\n');
  }, 20_000);
  heartbeat.unref();

  const config = {
    assets,
    exchanges: selectedExchanges,
    intervals: dashboardIntervals,
    network: testnet ? 'Hyperliquid Testnet' : 'Mainnet',
  };

  const server = createServer(async (req, res) => {
    const json = (status: number, data: unknown) => {
      if (res.destroyed) return;
      res.writeHead(status, {
        'content-type': 'application/json; charset=utf-8',
      });
      res.end(JSON.stringify(data) + '\n');
    };
    res.setHeader('cache-control', 'no-store');
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'no-referrer');
    try {
      const address = server.address();
      const port = address && typeof address === 'object' ? address.port : 0;
      const host = req.headers.host;
      if (host !== '127.0.0.1:' + port && host !== 'localhost:' + port) {
        json(403, { error: 'Use the local dashboard address' });
        return;
      }
      if (req.method !== 'GET') {
        res.setHeader('allow', 'GET');
        json(405, { error: 'Only GET requests are supported' });
        return;
      }
      const url = new URL(req.url ?? '/', 'http://' + host);
      const p = url.searchParams;
      const allowed: Record<string, string[]> = {
        '/': [],
        '/api/config': [],
        '/api/overview': [],
        '/api/overview.csv': [],
        '/api/market': ['asset', 'exchange', 'interval'],
        '/api/events': [],
      };
      if (!Object.hasOwn(allowed, url.pathname)) {
        json(404, { error: 'Not found' });
        return;
      }
      for (const key of p.keys()) {
        check(
          allowed[url.pathname].includes(key),
          'Unsupported parameter: ' + key,
        );
        check(p.getAll(key).length === 1, 'Duplicate parameter: ' + key);
      }
      if (url.pathname === '/') {
        const nonce = randomBytes(16).toString('base64');
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'content-security-policy':
            "default-src 'none'; script-src 'nonce-" +
            nonce +
            "'; style-src 'nonce-" +
            nonce +
            "'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'",
        });
        res.end(dashboardHtml(nonce, config, null));
      } else if (url.pathname === '/api/config') {
        json(200, config);
      } else if (url.pathname === '/api/overview') {
        json(200, await overview());
      } else if (url.pathname === '/api/overview.csv') {
        const data = await overview();
        res.writeHead(200, {
          'content-type': 'text/csv; charset=utf-8',
          'content-disposition': 'attachment; filename="crypto-dashboard.csv"',
        });
        res.end(csv(data));
      } else if (url.pathname === '/api/market') {
        json(
          200,
          await market(
            p.get('asset') ?? undefined,
            p.get('exchange') ?? undefined,
            p.get('interval') ?? undefined,
          ),
        );
      } else if (url.pathname === '/api/events') {
        if (clients.size >= 30) {
          json(503, { error: 'Too many live dashboard connections' });
          return;
        }
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          connection: 'keep-alive',
        });
        res.write('retry: 3000\n\n');
        res.write('event: snapshot\ndata: ' + JSON.stringify(recent) + '\n\n');
        clients.add(res);
        req.on('close', () => clients.delete(res));
        startStream();
      }
    } catch (error) {
      if (!res.headersSent)
        json(error instanceof DashboardInputError ? 400 : 500, {
          error: errorMessage(error),
        });
      else res.end();
    }
  });

  async function exportHtml(): Promise<string> {
    const [data, detail] = await Promise.all([overview(), market()]);
    return dashboardHtml(randomBytes(16).toString('base64'), config, {
      overview: data,
      market: detail,
    });
  }

  async function close(): Promise<void> {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    for (const client of clients) client.end();
    clients.clear();
    ws?.closeAll();
    ws = undefined;
    if (server.listening) {
      await new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      });
    }
  }

  return { server, overview, market, csv, exportHtml, close };
}

export type CryptoDashboard = ReturnType<typeof createCryptoDashboard>;

const pageTemplate =
  '<!doctype html>\n<html lang="en-GB" data-theme="dark">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width,initial-scale=1">\n<title>Crypto dashboard</title>\n__STYLE__\n</head>\n<body>\n<header>\n<div><h1>Crypto dashboard</h1><p class="muted"><span id="network"></span> | <span id="updated">Loading market data...</span></p></div>\n<div class="tools">\n<button id="pause" type="button" aria-pressed="false">Pause updates</button>\n<button id="download" type="button">Download JSON</button>\n<a id="csv" class="button" href="/api/overview.csv">Download CSV</a>\n<button id="theme" type="button">Light theme</button>\n</div>\n</header>\n<main>\n<section aria-label="Asset overview">\n<div class="controls"><label>Filter assets <input id="search" type="search" placeholder="BTC" autocomplete="off"></label><span class="muted small">Cards show the median of the midpoint prices from available exchanges.</span></div>\n<div id="cards" class="cards"></div>\n</section>\n<div class="controls">\n<label>Asset <select id="asset"></select></label>\n<label>Exchange <select id="exchange"></select></label>\n<label>Interval <select id="interval"></select></label>\n<label><input id="average" type="checkbox" checked> 20-candle moving average</label>\n</div>\n<div class="main-grid">\n<div>\n<section class="panel"><h2 id="detail-title">Price chart</h2><div id="chart"></div><p id="chart-note" class="muted small"></p></section>\n<section class="panel"><h2>Exchange comparison</h2><div id="exchanges" class="scroll"></div><p class="muted small">Hyperliquid shows USDC perpetuals. Coinbase and Kraken show USD Spot markets. The other exchanges show USDT Spot markets.</p></section>\n</div>\n<div>\n<section class="panel"><h2>Order book</h2><p id="book-note" class="muted small"></p><div class="books"><div id="asks" class="scroll"></div><div id="bids" class="scroll"></div></div>\n<div class="trade-panel"><h2>Live Hyperliquid trades</h2><p id="connection" class="muted small"></p><p id="live-quote" class="small"></p><div id="trades" class="scroll"></div></div></section>\n</div></div>\n<section class="panel"><h2>Hyperliquid perpetual markets</h2><div id="perpetuals" class="scroll"></div></section>\n<details class="panel"><summary id="errors-summary">Data status</summary><ul id="errors"></ul></details>\n</main>\n<footer class="muted small">Market data from <a href="https://siebly.io/">Siebly</a> exchange SDKs.</footer>\n__DATA__\n__SCRIPT__\n</body></html>';
const pageStyle =
  '\n:root{color-scheme:dark;--bg:#0e1420;--panel:#172131;--line:#2d3b50;--text:#e8eef7;--muted:#a7b5c8;--up:#42d6a4;--down:#ff7b86;--accent:#7ab7ff}\n:root[data-theme=light]{color-scheme:light;--bg:#f3f6fa;--panel:#fff;--line:#d7dfeb;--text:#172131;--muted:#526176;--up:#087f5b;--down:#c03343;--accent:#145eb5}\n*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:15px/1.45 system-ui,-apple-system,sans-serif}\nmain,header,footer{max-width:1440px;margin:auto;padding:20px}header{display:flex;justify-content:space-between;gap:16px;flex-wrap:wrap;align-items:center}\nh1{font-size:28px;margin:0}h2{font-size:18px;margin:0 0 12px}h3{font-size:16px;margin:0 0 10px}p{margin:8px 0}\nbutton,select,input,.button{font:inherit;color:var(--text);background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:8px 12px}\nbutton{cursor:pointer}button:focus-visible,select:focus-visible,input:focus-visible,a:focus-visible{outline:2px solid var(--accent);outline-offset:2px}\nbutton:disabled,select:disabled{cursor:default;opacity:.75}a{color:var(--accent)}.button{text-decoration:none;display:inline-block}\n.tools,.controls{display:flex;gap:10px;align-items:center;flex-wrap:wrap}.controls{margin:0 0 16px}.controls label{display:flex;gap:8px;align-items:center}\n.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px;margin-bottom:16px}\n.card{display:flex;flex-direction:column;text-align:left;gap:5px;padding:16px}.card[aria-pressed=true]{border-color:var(--accent);box-shadow:0 0 0 1px var(--accent)}\n.card-title{font-weight:700}.card-price{font-size:27px;font-variant-numeric:tabular-nums}\n.panel{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:18px;margin-bottom:16px;min-width:0}\n.main-grid{display:grid;grid-template-columns:minmax(0,2fr) minmax(300px,1fr);gap:16px}.scroll{overflow-x:auto}\ntable{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums;font-size:13px}th,td{text-align:right;padding:8px 7px;border-bottom:1px solid var(--line);white-space:nowrap}\nth:first-child,td:first-child{text-align:left}th{color:var(--muted);font-weight:600}.selected{background:rgba(122,183,255,.1)}\n.muted{color:var(--muted)}.small{font-size:12px}.up{color:var(--up)}.down{color:var(--down)}\n.link{background:none;border:0;padding:0;color:var(--accent);text-decoration:underline}\nsvg{display:block;width:100%;height:auto}.gridline{stroke:var(--line);stroke-width:1}.axis{fill:var(--muted);font-size:12px}\n.candle-up{fill:var(--up);stroke:var(--up)}.candle-down{fill:var(--down);stroke:var(--down)}.volume{opacity:.55}\n.average{fill:none;stroke:var(--accent);stroke-width:2}.books{display:grid;grid-template-columns:1fr;gap:14px}\n#ask-panel{order:0}summary{cursor:pointer;color:var(--muted)}footer{padding-top:0}.trade-panel{margin-top:20px}\n[hidden]{display:none!important}\n@media(max-width:1000px){.main-grid{grid-template-columns:1fr}.books{grid-template-columns:1fr 1fr}}\n@media(max-width:600px){main,header,footer{padding:12px}.panel{padding:12px}.books{grid-template-columns:1fr}.cards{grid-template-columns:1fr 1fr}.card-price{font-size:22px}}\n';
const pageScript =
  '\nconst initial = JSON.parse(document.getElementById("initial").textContent);\nconst config = initial.config;\nconst saved = initial.saved;\nconst $ = (id) => document.getElementById(id);\nconst liveQuotes = new Map();\nlet trades = [];\nlet overviewData = null;\nlet marketData = null;\nlet paused = false;\nlet sequence = 0;\nlet overviewBusy = false;\nlet events = null;\n\nconst names = {\n  hyperliquid: "Hyperliquid", binance: "Binance", bybit: "Bybit", okx: "OKX",\n  bitget: "Bitget", kucoin: "KuCoin", gateio: "Gate.io", coinbase: "Coinbase",\n  kraken: "Kraken", htx: "HTX"\n};\nconst nameOf = (e) => names[e] || e;\nfunction fmt(n, digits) {\n  if (n === null || n === undefined || !Number.isFinite(Number(n))) return "n/a";\n  const v = Number(n);\n  if (digits === undefined) digits = Math.abs(v) >= 1000 ? 2 : Math.abs(v) >= 1 ? 3 : Math.abs(v) === 0 ? 2 : 6;\n  return new Intl.NumberFormat("en-GB", { maximumFractionDigits: digits }).format(v);\n}\nfunction compact(n) {\n  return new Intl.NumberFormat("en-GB", { notation: "compact", maximumFractionDigits: 2 }).format(n);\n}\nfunction time(t) {\n  return new Date(t).toISOString().slice(11, 19);\n}\nfunction element(tag, text, cls) {\n  const el = document.createElement(tag);\n  if (text !== undefined && text !== null) el.textContent = String(text);\n  if (cls) el.className = cls;\n  return el;\n}\nfunction svg(tag, attrs, text) {\n  const el = document.createElementNS("http://www.w3.org/2000/svg", tag);\n  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));\n  if (text !== undefined) {\n    const title = document.createElementNS("http://www.w3.org/2000/svg", "title");\n    title.textContent = text;\n    el.appendChild(title);\n  }\n  return el;\n}\nfunction table(id, headers, rows) {\n  const target = $(id);\n  target.replaceChildren();\n  if (!rows.length) {\n    target.appendChild(element("p", "No data available.", "muted"));\n    return;\n  }\n  const t = element("table");\n  const head = element("thead");\n  const hr = element("tr");\n  for (const h of headers) {\n    const th = element("th", h);\n    th.scope = "col";\n    hr.appendChild(th);\n  }\n  head.appendChild(hr);\n  t.appendChild(head);\n  const body = element("tbody");\n  for (const row of rows) {\n    const tr = element("tr");\n    if (row.asset && row.asset === $("asset").value) tr.className = "selected";\n    for (const value of row.cells || row) {\n      const td = element("td");\n      if (value instanceof Node) td.appendChild(value);\n      else td.textContent = value === null || value === undefined ? "n/a" : String(value);\n      tr.appendChild(td);\n    }\n    body.appendChild(tr);\n  }\n  t.appendChild(body);\n  target.appendChild(t);\n}\nfunction options(id, values, label) {\n  for (const value of values) {\n    const o = element("option", label ? label(value) : value);\n    o.value = value;\n    $(id).appendChild(o);\n  }\n}\noptions("asset", config.assets);\noptions("exchange", config.exchanges, nameOf);\noptions("interval", config.intervals);\n$("asset").value = config.assets[0];\n$("exchange").value = config.exchanges[0];\n$("interval").value = "1h";\n$("network").textContent = config.network;\n\nfunction renderOverview() {\n  if (!overviewData) return;\n  const cards = $("cards");\n  cards.replaceChildren();\n  const search = $("search").value.trim().toUpperCase();\n  for (const item of overviewData.assets) {\n    if (search && !item.asset.includes(search)) continue;\n    const p = (overviewData.perpetuals.data || []).find((x) => x.coin === item.asset);\n    const card = element("button", null, "card");\n    card.type = "button";\n    card.setAttribute("aria-pressed", String(item.asset === $("asset").value));\n    card.appendChild(element("span", item.asset, "card-title"));\n    card.appendChild(element("strong", fmt(item.median), "card-price"));\n    if (p && p.changePercent !== null) {\n      card.appendChild(element("span", (p.changePercent >= 0 ? "+" : "") + fmt(p.changePercent, 2) + "% Hyperliquid 24h", p.changePercent >= 0 ? "up" : "down"));\n    }\n    card.appendChild(element("span", item.quotes.length + " of " + config.exchanges.length + " exchanges", "muted small"));\n    card.addEventListener("click", () => {\n      $("asset").value = item.asset;\n      changeSelection(false);\n    });\n    cards.appendChild(card);\n  }\n  if (!cards.children.length) cards.appendChild(element("p", "No matching assets.", "muted"));\n\n  const selected = overviewData.assets.find((x) => x.asset === $("asset").value);\n  if (selected) {\n    const rows = selected.quotes.map((q) => {\n      const button = element("button", nameOf(q.exchange), "link");\n      button.type = "button";\n      button.addEventListener("click", () => {\n        $("exchange").value = q.exchange;\n        changeSelection(false);\n      });\n      return [button, q.symbol, q.market, q.quote, fmt(q.bid), fmt(q.ask), fmt(q.mid), fmt(q.spreadBps, 2), time(q.receivedAt)];\n    });\n    for (const e of selected.errors) {\n      rows.push([nameOf(e.exchange), "", "", "", "", "", "", "", "Unavailable"]);\n    }\n    table("exchanges", ["Exchange", "Market", "Type", "Quote", "Bid", "Ask", "Mid", "Spread (bps)", "Received (UTC)"], rows);\n  }\n  table("perpetuals", ["Asset", "Mark price", "Oracle price", "24h change", "Hourly funding", "Open interest (USDC)", "24h volume (USDC)"],\n    (overviewData.perpetuals.data || []).map((p) => ({\n      asset: p.coin,\n      cells: [p.coin, fmt(p.markPrice), fmt(p.oraclePrice),\n        p.changePercent === null ? "n/a" : fmt(p.changePercent, 2) + "%",\n        fmt(p.fundingPercentPerHour, 5) + "%", compact(p.openInterestValue), compact(p.volume24h)]\n    })));\n\n  const errors = [];\n  for (const item of overviewData.assets) {\n    for (const e of item.errors) errors.push(item.asset + " on " + nameOf(e.exchange) + ": " + e.error);\n  }\n  if (overviewData.perpetuals.error) errors.push("Hyperliquid perpetual data: " + overviewData.perpetuals.error);\n  $("errors-summary").textContent = errors.length ? errors.length + " unavailable data requests" : "All requested exchange data received";\n  $("errors").replaceChildren(...errors.map((e) => element("li", e)));\n  $("updated").textContent = (saved ? "Saved snapshot: " : "Updated: ") + overviewData.generatedAt.slice(0, 19).replace("T", " ") + " UTC";\n}\n\nfunction renderChart(candles) {\n  const target = $("chart");\n  target.replaceChildren();\n  if (!candles.length) {\n    target.appendChild(element("p", "No candles available.", "muted"));\n    return;\n  }\n  const width = 900, height = 360;\n  const left = 70, right = 12, top = 12, priceBottom = 265, volumeTop = 282, bottom = 330;\n  const visible = candles;\n  const min = Math.min(...visible.map((c) => c.low));\n  const max = Math.max(...visible.map((c) => c.high));\n  const pad = (max - min) * 0.05 || max * 0.001 || 1;\n  const lo = min - pad, hi = max + pad;\n  const y = (v) => top + ((hi - v) / (hi - lo)) * (priceBottom - top);\n  const step = (width - left - right) / visible.length;\n  const x = (i) => left + step * (i + 0.5);\n  const maxVolume = Math.max(...visible.map((c) => c.volume), 0) || 1;\n  const chart = svg("svg", { viewBox: "0 0 " + width + " " + height, role: "img", "aria-label": "Candlestick chart with trading volume and 20-candle moving average" });\n  for (let i = 0; i <= 4; i++) {\n    const value = lo + ((hi - lo) * i) / 4;\n    chart.appendChild(svg("line", { x1: left, x2: width - right, y1: y(value), y2: y(value), class: "gridline" }));\n    const label = svg("text", { x: left - 8, y: y(value) + 4, "text-anchor": "end", class: "axis" });\n    label.textContent = fmt(value);\n    chart.appendChild(label);\n  }\n  visible.forEach((c, i) => {\n    const cls = c.close >= c.open ? "candle-up" : "candle-down";\n    const description = new Date(c.timestamp).toISOString() + " | Open " + fmt(c.open) + " | High " + fmt(c.high) + " | Low " + fmt(c.low) + " | Close " + fmt(c.close) + " | Volume " + fmt(c.volume);\n    chart.appendChild(svg("line", { x1: x(i), x2: x(i), y1: y(c.high), y2: y(c.low), class: cls }, description));\n    chart.appendChild(svg("rect", {\n      x: x(i) - Math.max(step * 0.65, 1) / 2,\n      y: Math.min(y(c.open), y(c.close)),\n      width: Math.max(step * 0.65, 1),\n      height: Math.max(Math.abs(y(c.open) - y(c.close)), 1),\n      class: cls\n    }, description));\n    const vh = (c.volume / maxVolume) * (bottom - volumeTop);\n    chart.appendChild(svg("rect", { x: x(i) - Math.max(step * 0.65, 1) / 2, y: bottom - vh, width: Math.max(step * 0.65, 1), height: vh, class: cls + " volume" }, description));\n  });\n  if ($("average").checked) {\n    const points = [];\n    for (let i = 19; i < visible.length; i++) {\n      let sum = 0;\n      for (let j = i - 19; j <= i; j++) sum += visible[j].close;\n      if (sum / 20 >= lo && sum / 20 <= hi) points.push(x(i) + "," + y(sum / 20));\n    }\n    chart.appendChild(svg("polyline", { points: points.join(" "), class: "average" }));\n  }\n  for (const i of [...new Set([0, Math.floor((visible.length - 1) / 2), visible.length - 1])]) {\n    const label = svg("text", {\n      x: x(i), y: 352,\n      "text-anchor": i === 0 ? "start" : i === visible.length - 1 ? "end" : "middle",\n      class: "axis"\n    });\n    const iso = new Date(visible[i].timestamp).toISOString();\n    label.textContent = visible[i].interval === "1d" ? iso.slice(0, 10) : iso.slice(5, 16).replace("T", " ");\n    chart.appendChild(label);\n  }\n  target.appendChild(chart);\n}\n\nfunction renderMarket() {\n  if (!marketData) return;\n  const m = marketData;\n  $("detail-title").textContent = m.asset + " on " + nameOf(m.exchange);\n  renderChart(m.candles.data || []);\n  $("chart-note").textContent = m.candles.error || (m.interval + " candles, times in UTC. The latest candle may still be open. Hover over a candle to see its values.");\n  const b = m.orderBook.data;\n  if (!b) {\n    $("book-note").textContent = m.orderBook.error || "No order book available.";\n    table("asks", [], []);\n    table("bids", [], []);\n  } else {\n    const bid = b.bids[0].price, ask = b.asks[0].price;\n    $("book-note").textContent = b.symbol + " | " + b.market + " | " + b.quote + " | Spread " + fmt(((ask - bid) / ((ask + bid) / 2)) * 10000, 2) + " bps | Received " + time(b.receivedAt) + " UTC";\n    const levels = (rows, cls) => {\n      let total = 0;\n      return rows.slice(0, 8).map((l) => {\n        total += l.size;\n        return [element("span", fmt(l.price), cls), fmt(l.size, 5), fmt(total, 5)];\n      });\n    };\n    table("asks", ["Ask price", "Size", "Cumulative"], levels(b.asks, "down"));\n    table("bids", ["Bid price", "Size", "Cumulative"], levels(b.bids, "up"));\n  }\n  renderLive();\n}\n\nfunction renderLive() {\n  const asset = $("asset").value;\n  const q = liveQuotes.get(asset);\n  $("live-quote").textContent = q\n    ? "Hyperliquid " + asset + ": bid " + fmt(q.bid) + " | ask " + fmt(q.ask) + " USDC | " + time(q.receivedAt) + " UTC"\n    : saved ? "Live updates are disabled in saved snapshots." : "Waiting for Hyperliquid WebSocket data.";\n  const rows = trades.filter((t) => t.coin === asset).slice(0, 10);\n  if (!rows.length) {\n    $("trades").replaceChildren(element("p", saved ? "No live trades in a saved snapshot." : "No trades received yet.", "muted"));\n    return;\n  }\n  table("trades", ["Time (UTC)", "Side", "Price (USDC)", "Size"],\n    rows.map((t) => [time(t.time), element("span", t.side, t.side === "buy" ? "up" : "down"), fmt(t.price), fmt(t.size, 5)]));\n}\n\nasync function get(path) {\n  const response = await fetch(path, { cache: "no-store" });\n  const data = await response.json();\n  if (!response.ok) throw new Error(data.error || "Request failed");\n  return data;\n}\nasync function refreshOverview() {\n  if (saved || overviewBusy) return;\n  overviewBusy = true;\n  try {\n    overviewData = await get("/api/overview");\n    renderOverview();\n  } catch (error) {\n    $("updated").textContent = "Refresh failed: " + error.message + ". Previous data is still displayed.";\n  } finally {\n    overviewBusy = false;\n  }\n}\nasync function refreshMarket() {\n  if (saved) return;\n  const id = ++sequence;\n  const params = new URLSearchParams({\n    asset: $("asset").value,\n    exchange: $("exchange").value,\n    interval: $("interval").value\n  });\n  try {\n    const data = await get("/api/market?" + params);\n    if (id !== sequence) return;\n    marketData = data;\n    renderMarket();\n  } catch (error) {\n    if (id === sequence) $("chart-note").textContent = "Refresh failed: " + error.message;\n  }\n}\nfunction changeSelection(clear) {\n  if (saved) return;\n  renderOverview();\n  if (clear !== false && !saved) {\n    marketData = null;\n    $("chart").replaceChildren(element("p", "Loading market data...", "muted"));\n    $("book-note").textContent = "";\n    $("asks").replaceChildren();\n    $("bids").replaceChildren();\n    $("detail-title").textContent = $("asset").value + " on " + nameOf($("exchange").value);\n  } else if (!saved) {\n    marketData = null;\n    $("chart").replaceChildren(element("p", "Loading market data...", "muted"));\n    $("book-note").textContent = "";\n    $("asks").replaceChildren();\n    $("bids").replaceChildren();\n    $("detail-title").textContent = $("asset").value + " on " + nameOf($("exchange").value);\n  }\n  if (!saved) {\n    try {\n      localStorage.setItem("siebly-crypto-dashboard", JSON.stringify({\n        asset: $("asset").value, exchange: $("exchange").value, interval: $("interval").value\n      }));\n    } catch (_) {}\n    refreshMarket();\n  }\n  renderLive();\n}\n\nfunction addEvent(e) {\n  if (e.type === "quote") liveQuotes.set(e.coin, e);\n  else if (e.type === "trade") {\n    if (!trades.some((t) => t.coin === e.coin && t.id === e.id && t.side === e.side)) {\n      trades.push(e);\n      trades.sort((a, b) => String(b.time).localeCompare(String(a.time)));\n      trades = trades.slice(0, 100);\n    }\n  }\n  if (!paused) renderLive();\n}\nfunction connect() {\n  if (saved || events) return;\n  if (!config.exchanges.includes("hyperliquid")) {\n    $("connection").textContent = "Hyperliquid stream disabled";\n    return;\n  }\n  events = new EventSource("/api/events");\n  events.onopen = () => { $("connection").textContent = "Live connection open"; };\n  events.onerror = () => { $("connection").textContent = "Live connection interrupted; reconnecting"; };\n  events.addEventListener("snapshot", (event) => {\n    for (const e of JSON.parse(event.data)) addEvent(e);\n  });\n  events.addEventListener("market", (event) => addEvent(JSON.parse(event.data)));\n}\nfunction disconnect() {\n  if (events) events.close();\n  events = null;\n}\n\n$("search").addEventListener("input", renderOverview);\n$("average").addEventListener("change", () => { if (marketData) renderChart(marketData.candles.data || []); });\nfor (const id of ["asset", "exchange", "interval"]) $(id).addEventListener("change", () => changeSelection(true));\n$("theme").addEventListener("click", () => {\n  const light = document.documentElement.dataset.theme !== "light";\n  document.documentElement.dataset.theme = light ? "light" : "dark";\n  $("theme").textContent = light ? "Dark theme" : "Light theme";\n  if (!saved) {\n    try { localStorage.setItem("siebly-crypto-dashboard-theme", light ? "light" : "dark"); } catch (_) {}\n  }\n});\n$("download").addEventListener("click", () => {\n  if (!overviewData) return;\n  const blob = new Blob([JSON.stringify({ overview: overviewData, market: marketData }, null, 2)], { type: "application/json" });\n  const url = URL.createObjectURL(blob);\n  const a = element("a");\n  a.href = url;\n  a.download = "crypto-dashboard.json";\n  document.body.appendChild(a);\n  a.click();\n  a.remove();\n  setTimeout(() => URL.revokeObjectURL(url), 1000);\n});\n$("pause").addEventListener("click", () => {\n  paused = !paused;\n  $("pause").textContent = paused ? "Resume updates" : "Pause updates";\n  $("pause").setAttribute("aria-pressed", String(paused));\n  if (paused) {\n    disconnect();\n    $("connection").textContent = "Updates paused";\n  } else {\n    refresh();\n    connect();\n  }\n});\nfunction refresh() {\n  if (saved || paused || document.hidden) return;\n  refreshOverview();\n  refreshMarket();\n}\n\nif (saved) {\n  overviewData = saved.overview;\n  marketData = saved.market;\n  $("asset").value = marketData.asset;\n  $("exchange").value = marketData.exchange;\n  $("interval").value = marketData.interval;\n  for (const id of ["asset", "exchange", "interval"]) $(id).disabled = true;\n  $("pause").hidden = true;\n  $("csv").hidden = true;\n  $("connection").textContent = "Saved snapshot";\n  renderOverview();\n  renderMarket();\n} else {\n  try {\n    const preferences = JSON.parse(localStorage.getItem("siebly-crypto-dashboard") || "{}");\n    if (config.assets.includes(preferences.asset)) $("asset").value = preferences.asset;\n    if (config.exchanges.includes(preferences.exchange)) $("exchange").value = preferences.exchange;\n    if (config.intervals.includes(preferences.interval)) $("interval").value = preferences.interval;\n    if (localStorage.getItem("siebly-crypto-dashboard-theme") === "light") {\n      document.documentElement.dataset.theme = "light";\n      $("theme").textContent = "Dark theme";\n    }\n  } catch (_) {}\n  refresh();\n  if (!document.hidden) connect();\n  setInterval(refresh, 30000);\n  document.addEventListener("visibilitychange", () => {\n    if (document.hidden) disconnect();\n    else if (!paused) {\n      refresh();\n      connect();\n    }\n  });\n  window.addEventListener("pagehide", disconnect);\n  window.addEventListener("pageshow", (event) => {\n    if (event.persisted && !paused) {\n      refresh();\n      connect();\n    }\n  });\n}\n';

function dashboardHtml(nonce: string, config: unknown, saved: unknown): string {
  const data = JSON.stringify({ config, saved }).replace(/</g, '\\u003c');
  const parts: Record<string, string> = {
    __STYLE__: '<style nonce="' + nonce + '">' + pageStyle + '</style>',
    __DATA__:
      '<script id="initial" type="application/json" nonce="' +
      nonce +
      '">' +
      data +
      '</script>',
    __SCRIPT__: '<script nonce="' + nonce + '">' + pageScript + '</script>',
  };
  return pageTemplate.replace(/__(STYLE|DATA|SCRIPT)__/g, (key) => parts[key]);
}

const help = [
  'Usage: node crypto-dashboard.mts [serve|snapshot|export] [options]',
  '  --assets BTC,ETH,SOL,HYPE   Up to six assets',
  '  --exchanges hyperliquid,binance   Limit the exchanges',
  '  --port 8080                 Local server port',
  '  --out crypto-dashboard.html Output file for export',
  '  --testnet                   Read Hyperliquid Testnet only',
].join('\n');

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      assets: { type: 'string' },
      exchanges: { type: 'string' },
      port: { type: 'string' },
      out: { type: 'string' },
      testnet: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    console.log(help);
    return;
  }
  const command = positionals[0] ?? 'serve';
  check(positionals.length <= 1, help);
  check(['serve', 'snapshot', 'export'].includes(command), help);
  const dashboard = createCryptoDashboard({
    assets: values.assets?.split(','),
    exchanges: values.exchanges?.split(',').map((e) => e.trim().toLowerCase()),
    testnet: values.testnet,
  });
  if (command === 'serve') {
    const port = integer(values.port ?? '8080', 'port', 0, 65535);
    dashboard.server.listen(port, '127.0.0.1', () => {
      const address = dashboard.server.address();
      if (address && typeof address === 'object') {
        console.log(
          'Crypto dashboard listening on http://127.0.0.1:' + address.port,
        );
      }
    });
    const stop = () => void dashboard.close();
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    return;
  }
  try {
    if (command === 'snapshot') {
      const data = await dashboard.overview();
      console.log(JSON.stringify(data, null, 2));
      if (
        data.assets.some((item) => item.errors.length > 0) ||
        data.perpetuals.error
      ) {
        process.exitCode = 1;
      }
    } else {
      const file = resolve(values.out ?? 'crypto-dashboard.html');
      await writeFile(file, await dashboard.exportHtml());
      console.log('Saved ' + file);
    }
  } finally {
    await dashboard.close();
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main()
    .then(() => {
      const command = process.argv[2];
      if (command === 'snapshot' || command === 'export') {
        setTimeout(() => process.exit(), 100).unref();
      }
    })
    .catch((error: unknown) => {
      console.error(errorMessage(error));
      process.exitCode = 1;
      setTimeout(() => process.exit(), 100).unref();
    });
}
