import { writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import {
  RestClient as HyperliquidClient,
  WebsocketClient,
  DefaultLogger,
  type GetCandlesRequest,
  type WebsocketSubscription,
} from '@siebly/hyperliquid-api';
import { MainClient as BinanceClient, type KlinesParams } from 'binance';
import { RestClientV5 as BybitClient, type GetKlineParamsV5 } from 'bybit-api';
import { RestClient as OkxClient, type CandleRequest } from 'okx-api';
import {
  RestClientV2 as BitgetClient,
  type SpotCandlesRequestV2,
  type SpotHistoricCandlesRequestV2,
  type SpotCandlestickV2,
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

const PAGE_SIZE = {
  hyperliquid: 1000,
  binance: 1000,
  bybit: 1000,
  okx: 300,
  bitget: 200,
  kucoin: 1000,
  gateio: 1000,
  coinbase: 300,
  kraken: 10_000,
  htx: 500,
};
type Exchange = keyof typeof PAGE_SIZE;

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

const BITGET_RECENT_MS = 28 * 86_400_000;

let hyperliquid = new HyperliquidClient();
let testnetMode = false;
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
      const granularity = BITGET_INTERVALS[interval];
      // Bitget historical candles are used for older data.
      let rows: SpotCandlestickV2[];
      if (w.start >= Date.now() - BITGET_RECENT_MS) {
        const params: SpotCandlesRequestV2 = {
          symbol: pair,
          granularity,
          startTime: String(w.start - 1),
          endTime: String(last),
          limit: String(limit),
        };
        rows = (await bitget.getSpotCandles(params)).data;
      } else {
        const params: SpotHistoricCandlesRequestV2 = {
          symbol: pair,
          granularity,
          endTime: String(w.end),
          limit: String(limit),
        };
        rows = (await bitget.getSpotHistoricCandles(params)).data;
      }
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

interface Download {
  exchange: Exchange;
  candles: Candle[];
  missing: number[];
  requests: number;
  error?: string;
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

async function download(
  series: Series,
  start: number,
  end: number,
): Promise<Download> {
  const { exchange, interval } = series;
  const step = INTERVAL_MS[interval];
  const sourceInterval: Interval =
    exchange === 'coinbase' && interval === '4h'
      ? '1h'
      : exchange === 'htx' && interval === '1d'
        ? '4h'
        : interval;
  const sourceStep = INTERVAL_MS[sourceInterval];
  const ratio = step / sourceStep;
  // Keep each page on whole output intervals, so aggregation never spans pages.
  const pageSteps = Math.max(1, Math.floor(PAGE_SIZE[exchange] / ratio));
  const collected = new Map<number, Candle>();
  let requests = 0;
  let failure: string | undefined;

  try {
    for (let cursor = start; cursor < end; cursor += pageSteps * step) {
      const window = {
        start: cursor,
        end: Math.min(end, cursor + pageSteps * step),
      };
      requests++;
      const rows = await withTimeout(
        requestWindow({ ...series, interval: sourceInterval }, window),
        exchange,
      );
      for (const row of rows) {
        if (row.timestamp >= window.start && row.timestamp < window.end) {
          if (row.timestamp % sourceStep !== 0) {
            throw new Error(
              `${exchange} returned a candle that is not aligned to UTC`,
            );
          }
          collected.set(row.timestamp, row);
        }
      }
    }
  } catch (error) {
    failure = errorMessage(error);
  }

  const candles: Candle[] = [];
  const missing: number[] = [];
  for (let time = start; time < end; time += step) {
    const parts: Candle[] = [];
    for (let offset = 0; offset < step; offset += sourceStep) {
      const part = collected.get(time + offset);
      if (part) parts.push(part);
    }
    // Never invent a candle. An aggregated candle needs every source interval.
    if (parts.length !== ratio) {
      missing.push(time);
      continue;
    }
    const [first] = parts;
    const last = parts[parts.length - 1];
    candles.push({
      ...first,
      interval,
      high: Math.max(...parts.map((part) => part.high)),
      low: Math.min(...parts.map((part) => part.low)),
      close: last.close,
      volume: parts.reduce((sum, part) => sum + part.volume, 0),
    });
  }
  return {
    exchange,
    candles,
    missing,
    requests,
    ...(failure ? { error: failure } : {}),
  };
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

const DAY = 86_400_000;
const SATOSHIS = 100_000_000;

export class BitcoinInputError extends Error {}

function input(ok: unknown, message: string): asserts ok {
  if (!ok) throw new BitcoinInputError(message);
}

export function configureBitcoinNetwork(testnet: boolean): void {
  hyperliquid = new HyperliquidClient({ testnet });
  testnetMode = testnet;
  cache.clear();
}

export function bitcoinExchanges(value?: string): Exchange[] {
  const available: Exchange[] = testnetMode ? ['hyperliquid'] : [...EXCHANGES];
  if (value === undefined) return available;
  input(value.trim() !== '', 'Specify at least one exchange');
  const selected = value.split(',').map((item) => {
    const name = item.trim().toLowerCase();
    input(isExchange(name), 'Unknown exchange: ' + item);
    input(available.includes(name), 'Testnet mode supports Hyperliquid only');
    return name;
  });
  return [...new Set(selected)];
}

const isExchange = (value: string): value is Exchange =>
  (EXCHANGES as readonly string[]).includes(value);

function optionalNumber(
  value: string | number | null | undefined,
): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]!
    : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

interface Failure {
  exchange: Exchange;
  error: string;
}

export async function hyperliquidBitcoin() {
  const [[meta, contexts], [spot, spotContexts], book] = await withTimeout(
    Promise.all([
      hyperliquid.getPerpAssetContexts(),
      hyperliquid.getSpotAssetContexts(),
      fetchBook('hyperliquid', 'BTC', 10),
    ]),
    'hyperliquid',
  );
  const index = meta.universe.findIndex((asset) => asset.name === 'BTC');
  const perp = contexts[index];
  if (index < 0 || !perp)
    throw new Error('Hyperliquid did not return the BTC perpetual market');

  const tokens = new Map(spot.tokens.map((token) => [token.index, token]));
  const spotByCoin = new Map(
    spotContexts.map((context) => [context.coin, context]),
  );
  const mark = Number(perp.markPx);
  const previous = Number(perp.prevDayPx);

  const spotMarkets = spot.universe.flatMap((pair) => {
    const base = tokens.get(pair.tokens[0]);
    const quote = tokens.get(pair.tokens[1]);
    if (!base || !quote || quote.name !== 'USDC') return [];
    const bitcoin =
      base.name === 'BTC' ||
      (base.name === 'UBTC' && base.fullName === 'Unit Bitcoin');
    if (!bitcoin) return [];
    const context = spotByCoin.get(pair.name);
    const spotMark = optionalNumber(context?.markPx);
    return [
      {
        name: base.name + '/' + quote.name,
        coin: pair.name,
        token: base.name,
        markPrice: spotMark,
        midPrice: optionalNumber(context?.midPx),
        volume24h: optionalNumber(context?.dayNtlVlm),
        perpetualPremiumPercent:
          spotMark !== null &&
          spotMark > 0 &&
          optionalNumber(context?.midPx) !== null
            ? ((mark - spotMark) / spotMark) * 100
            : null,
      },
    ];
  });

  return {
    network: testnetMode ? 'testnet' : 'mainnet',
    receivedAt: new Date().toISOString(),
    perpetual: {
      coin: 'BTC',
      quote: 'USDC',
      markPrice: mark,
      midPrice: optionalNumber(perp.midPx),
      oraclePrice: optionalNumber(perp.oraclePx),
      change24hPercent:
        previous > 0 ? ((mark - previous) / previous) * 100 : null,
      fundingHourly: optionalNumber(perp.funding),
      openInterestBtc: optionalNumber(perp.openInterest),
      volume24h: optionalNumber(perp.dayNtlVlm),
    },
    spotMarkets,
    orderBook: book,
  };
}

export async function bitcoinPrices(selected: Exchange[] = bitcoinExchanges()) {
  const results = await Promise.all(
    selected.map(async (exchange) => {
      const started = Date.now();
      try {
        const book = await withTimeout(
          fetchBook(exchange, 'BTC', 10),
          exchange,
        );
        const bid = book.bids[0]!.price;
        const ask = book.asks[0]!.price;
        inputMarket(ask >= bid, exchange + ' returned a crossed order book');
        const mid = (bid + ask) / 2;
        return {
          data: {
            exchange,
            symbol: book.symbol,
            market: book.market,
            quote: book.quote,
            bid,
            ask,
            mid,
            spread: ask - bid,
            spreadBasisPoints: ((ask - bid) / mid) * 10_000,
            receivedAt: book.receivedAt,
            exchangeTime: book.exchangeTime,
            latencyMs: Date.now() - started,
          },
          failure: null,
        };
      } catch (error) {
        return {
          data: null,
          failure: { exchange, error: errorMessage(error) },
        };
      }
    }),
  );
  const prices = results.flatMap((result) =>
    result.data ? [result.data] : [],
  );
  const errors: Failure[] = results.flatMap((result) =>
    result.failure ? [result.failure] : [],
  );
  const quotes = [...new Set(prices.map((price) => price.quote))];
  const markets = ['spot', 'perpetual'] as const;
  const summaries = markets.flatMap((market) =>
    quotes.flatMap((quote) => {
      const group = prices.filter(
        (price) => price.market === market && price.quote === quote,
      );
      if (!group.length) return [];
      return [
        {
          market,
          quote,
          exchanges: group.length,
          medianMid: median(group.map((price) => price.mid)),
        },
      ];
    }),
  );
  return {
    asset: 'BTC',
    network: testnetMode ? 'testnet' : 'mainnet',
    receivedAt: new Date().toISOString(),
    prices,
    summaries,
    errors,
  };
}

function inputMarket(ok: boolean, message: string): void {
  if (!ok) throw new Error(message);
}

export function parseBitcoinDate(value: string, now = Date.now()): number {
  input(/^\d{4}-\d{2}-\d{2}$/.test(value), 'Use a date in YYYY-MM-DD format');
  const start = Date.parse(value + 'T00:00:00Z');
  input(
    Number.isFinite(start) &&
      new Date(start).toISOString().slice(0, 10) === value,
    'Invalid calendar date: ' + value,
  );
  input(start >= Date.UTC(2009, 0, 3), 'Date must be on or after 2009-01-03');
  input(start + DAY <= now, 'Choose a completed UTC day before today');
  return start;
}

function quoteFor(exchange: Exchange): 'USD' | 'USDC' | 'USDT' {
  if (exchange === 'hyperliquid') return 'USDC';
  if (exchange === 'coinbase' || exchange === 'kraken') return 'USD';
  return 'USDT';
}

export async function bitcoinHistory(
  date: string,
  days = 1,
  selected: Exchange[] = bitcoinExchanges(),
) {
  const start = parseBitcoinDate(date);
  input(
    Number.isInteger(days) && days >= 1 && days <= 31,
    'days must be an integer from 1 to 31',
  );
  const end = start + days * DAY;
  input(
    end <= Math.floor(Date.now() / DAY) * DAY,
    'The requested range must contain only completed UTC days',
  );

  const results = [];
  // Read five exchanges at a time to limit concurrent requests.
  for (let offset = 0; offset < selected.length; offset += 5) {
    const batch = selected.slice(offset, offset + 5);
    results.push(
      ...(await Promise.all(
        batch.map(async (exchange) => {
          const result = await download(
            { exchange, asset: 'BTC', interval: '1d' },
            start,
            end,
          );
          const first = result.candles[0];
          const last = result.candles[result.candles.length - 1];
          const complete = result.missing.length === 0 && !result.error;
          return {
            exchange,
            market:
              exchange === 'hyperliquid' || exchange === 'htx'
                ? 'perpetual'
                : 'spot',
            quote: quoteFor(exchange),
            complete,
            candles: result.candles.map((c) => ({
              date: new Date(c.timestamp).toISOString().slice(0, 10),
              symbol: c.symbol,
              open: c.open,
              high: c.high,
              low: c.low,
              close: c.close,
              volumeBtc: c.volume,
            })),
            missingDates: result.missing.map((time) =>
              new Date(time).toISOString().slice(0, 10),
            ),
            changePercent:
              complete && first && last && first.open > 0
                ? ((last.close - first.open) / first.open) * 100
                : null,
            error: result.error ?? null,
          };
        }),
      )),
    );
  }
  return {
    asset: 'BTC',
    network: testnetMode ? 'testnet' : 'mainnet',
    startDate: date,
    endDateExclusive: new Date(end).toISOString().slice(0, 10),
    results,
  };
}

export type BitcoinUnit = 'btc' | 'sats' | 'quote';

export async function convertBitcoin(
  amount: number,
  from: BitcoinUnit,
  exchange: Exchange = 'hyperliquid',
) {
  input(
    Number.isFinite(amount) && amount >= 0 && amount <= 21_000_000_000,
    'Invalid conversion amount',
  );
  input(
    ['btc', 'sats', 'quote'].includes(from),
    'from must be btc, sats or quote',
  );
  input(
    !testnetMode || exchange === 'hyperliquid',
    'Testnet mode supports Hyperliquid only',
  );
  if (from === 'sats')
    input(
      Number.isSafeInteger(amount),
      'Satoshi amounts must be whole numbers',
    );
  const snapshot = await bitcoinPrices([exchange]);
  const price = snapshot.prices[0];
  if (!price)
    throw new Error(snapshot.errors[0]?.error ?? 'No Bitcoin price available');
  const btc =
    from === 'btc'
      ? amount
      : from === 'sats'
        ? amount / SATOSHIS
        : amount / price.mid;
  input(btc <= 21_000_000, 'The converted amount exceeds 21 million BTC');
  return {
    exchange,
    quote: price.quote,
    market: price.market,
    price: price.mid,
    btc,
    satoshis: Math.floor(btc * SATOSHIS + 0.000001),
    quoteValue: btc * price.mid,
    receivedAt: price.receivedAt,
  };
}

function csvCell(value: string | number | null): string {
  const text = value === null ? '' : String(value);
  const safe =
    typeof value === 'string' && /^[=+@-]/.test(text) ? "'" + text : text;
  return '"' + safe.replaceAll('"', '""') + '"';
}

export function bitcoinHistoryCsv(
  history: Awaited<ReturnType<typeof bitcoinHistory>>,
): string {
  const lines: Array<Array<string | number | null>> = [
    [
      'exchange',
      'market',
      'symbol',
      'quote',
      'date_utc',
      'open',
      'high',
      'low',
      'close',
      'volume_btc',
    ],
  ];
  for (const result of history.results) {
    for (const c of result.candles) {
      lines.push([
        result.exchange,
        result.market,
        c.symbol,
        result.quote,
        c.date,
        c.open,
        c.high,
        c.low,
        c.close,
        c.volumeBtc,
      ]);
    }
  }
  return lines.map((line) => line.map(csvCell).join(',')).join('\n') + '\n';
}

interface CacheEntry {
  expires: number;
  value: Promise<unknown>;
}
const cache = new Map<string, CacheEntry>();

function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
  const current = cache.get(key);
  if (current && current.expires > Date.now())
    return current.value as Promise<T>;
  if (cache.size >= 100) {
    for (const [k, entry] of cache) {
      if (entry.expires <= Date.now()) cache.delete(k);
    }
    if (cache.size >= 100) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
  }
  const value = load();
  const entry = { expires: Date.now() + 10_000, value };
  cache.set(key, entry);
  value.catch(() => {
    if (cache.get(key) === entry) cache.delete(key);
  });
  return value;
}

function decimalInput(value: string | undefined, name: string): number {
  input(
    value !== undefined && /^(?:\d+(?:\.\d+)?|\.\d+)$/.test(value),
    name + ' must be a non-negative decimal number',
  );
  const n = Number(value);
  input(Number.isFinite(n), name + ' must be finite');
  return n;
}

function integerInput(
  value: string | undefined,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const n = value === undefined ? fallback : decimalInput(value, name);
  input(
    Number.isInteger(n) && n >= min && n <= max,
    name + ' must be an integer from ' + min + ' to ' + max,
  );
  return n;
}

function conversionUnit(value: string | undefined): BitcoinUnit {
  input(
    value === 'btc' || value === 'sats' || value === 'quote',
    'from must be btc, sats or quote',
  );
  return value;
}

function previousDay(): string {
  return new Date(Math.floor(Date.now() / DAY) * DAY - DAY)
    .toISOString()
    .slice(0, 10);
}

function sendJson(
  res: ServerResponse,
  status: number,
  data: unknown,
  head = false,
): void {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(head ? undefined : JSON.stringify(data));
}

export function createBitcoinServer() {
  return createServer(async (req, res) => {
    const head = req.method === 'HEAD';
    try {
      if (req.method !== 'GET' && !head) {
        res.setHeader('Allow', 'GET, HEAD');
        sendJson(res, 405, { error: 'Only GET and HEAD are supported' });
        return;
      }
      const url = new URL(req.url ?? '/', 'http://localhost');
      const q = url.searchParams;
      const allowed: Record<string, string[]> = {
        '/bitcoin': ['exchanges'],
        '/bitcoin/hyperliquid': [],
        '/bitcoin/history': ['date', 'days', 'exchanges', 'format'],
        '/bitcoin/convert': ['amount', 'from', 'exchange'],
      };
      if (url.pathname === '/health') {
        sendJson(res, 200, { status: 'ok' }, head);
        return;
      }
      input(
        Object.hasOwn(allowed, url.pathname) || url.pathname === '/',
        'Unknown endpoint',
      );
      if (url.pathname === '/') {
        sendJson(res, 200, { endpoints: Object.keys(allowed) }, head);
        return;
      }
      for (const key of q.keys()) {
        input(
          allowed[url.pathname]!.includes(key),
          'Unsupported parameter: ' + key,
        );
        input(q.getAll(key).length === 1, 'Repeated parameter: ' + key);
      }

      let data: unknown;
      let status = 200;
      if (url.pathname === '/bitcoin') {
        const selected = bitcoinExchanges(q.get('exchanges') ?? undefined);
        const result = await cached('prices:' + selected.join(','), () =>
          bitcoinPrices(selected),
        );
        data = result;
        if (!result.prices.length) status = 502;
      } else if (url.pathname === '/bitcoin/hyperliquid') {
        data = await cached('hyperliquid', hyperliquidBitcoin);
      } else if (url.pathname === '/bitcoin/history') {
        const date = q.get('date') ?? previousDay();
        parseBitcoinDate(date);
        const days = integerInput(q.get('days') ?? undefined, 'days', 1, 1, 31);
        const selected = bitcoinExchanges(q.get('exchanges') ?? undefined);
        const format = q.get('format') ?? 'json';
        input(
          format === 'json' || format === 'csv',
          'format must be json or csv',
        );
        const key = ['history', date, days, selected.join(',')].join(':');
        const result = await cached(key, () =>
          bitcoinHistory(date, days, selected),
        );
        data = result;
        if (result.results.every((r) => r.candles.length === 0)) status = 404;
        if (format === 'csv') {
          res.writeHead(status, {
            'Content-Type': 'text/csv; charset=utf-8',
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
            'X-Bitcoin-Data-Complete': String(
              result.results.every((r) => r.complete),
            ),
          });
          res.end(head ? undefined : bitcoinHistoryCsv(result));
          return;
        }
      } else {
        const selected = bitcoinExchanges(q.get('exchange') ?? 'hyperliquid');
        input(selected.length === 1, 'Specify one exchange');
        const amount = decimalInput(q.get('amount') ?? undefined, 'amount');
        const from = conversionUnit(q.get('from') ?? 'btc');
        data = await cached(
          ['convert', amount, from, selected[0]].join(':'),
          () => convertBitcoin(amount, from, selected[0]),
        );
      }
      sendJson(res, status, data, head);
    } catch (error) {
      if (error instanceof BitcoinInputError) {
        sendJson(res, 400, { error: error.message }, head);
      } else {
        console.error(errorMessage(error));
        sendJson(
          res,
          502,
          { error: 'Unable to retrieve Bitcoin market data' },
          head,
        );
      }
    }
  });
}

export async function streamBitcoin(
  seconds = 10,
  receive: (data: object) => void = (data) => console.log(JSON.stringify(data)),
): Promise<number> {
  input(
    Number.isInteger(seconds) && seconds >= 1 && seconds <= 3600,
    'seconds must be an integer from 1 to 3600',
  );
  const ws = new WebsocketClient(
    { testnet: testnetMode },
    { ...DefaultLogger, info() {}, trace() {} },
  );
  let count = 0;
  try {
    await new Promise<void>((done, reject) => {
      let ended = false;
      const stop = (error?: unknown) => {
        if (ended) return;
        ended = true;
        clearTimeout(timer);
        process.removeListener('SIGINT', interrupt);
        process.removeListener('SIGTERM', interrupt);
        if (error !== undefined) reject(error);
        else done();
      };
      const interrupt = () => stop();
      const timer = setTimeout(() => stop(), seconds * 1000);
      process.on('SIGINT', interrupt);
      process.on('SIGTERM', interrupt);
      ws.on('message', (event) => {
        if (ended) return;
        try {
          if (event.channel === 'bbo' && event.data.coin === 'BTC') {
            const [bid, ask] = event.data.bbo;
            count++;
            receive({
              channel: 'bbo',
              coin: 'BTC',
              quote: 'USDC',
              bid: bid
                ? { price: Number(bid.px), sizeBtc: Number(bid.sz) }
                : null,
              ask: ask
                ? { price: Number(ask.px), sizeBtc: Number(ask.sz) }
                : null,
              receivedAt: new Date().toISOString(),
            });
          } else if (event.channel === 'trades') {
            for (const trade of event.data) {
              if (trade.coin !== 'BTC') continue;
              count++;
              receive({
                channel: 'trade',
                coin: 'BTC',
                id: trade.tid,
                time: new Date(trade.time).toISOString(),
                side: trade.side === 'B' ? 'buy' : 'sell',
                price: Number(trade.px),
                sizeBtc: Number(trade.sz),
              });
            }
          }
        } catch (error) {
          stop(error);
        }
      });
      ws.on('exception', (error) =>
        console.error('WebSocket exception:', errorMessage(error)),
      );
      const topics: WebsocketSubscription[] = [
        { type: 'bbo', coin: 'BTC' },
        { type: 'trades', coin: 'BTC' },
      ];
      ws.subscribe(topics).catch(stop);
    });
  } finally {
    ws.closeAll();
  }
  if (count === 0) throw new Error('No Bitcoin WebSocket data received');
  return count;
}

const help = [
  'Usage: node bitcoin-api.mts <command> [options]',
  '  hyperliquid                         Hyperliquid BTC perpetual, Bitcoin Spot markets and order book',
  '  price      [--exchanges list]       Current Bitcoin quotes',
  '  history    [--date YYYY-MM-DD]      Daily Bitcoin history; defaults to yesterday in UTC',
  '             [--days 1-31]            Number of consecutive days',
  '             [--exchanges list]       Comma-separated exchange names',
  '             [--csv bitcoin.csv]      Save returned candles to a new CSV file',
  '  convert    --amount 0.01            Convert between BTC, satoshis and the exchange quote currency',
  '             --from btc|sats|quote',
  '             [--exchange hyperliquid]',
  '  stream     [--seconds 10]           Live Hyperliquid Bitcoin quotes and trades',
  '  serve      [--port 3000]            Local Bitcoin REST API',
  '',
  'Add --testnet to read Hyperliquid Testnet data.',
  'Exchanges: ' + EXCHANGES.join(', '),
].join('\n');

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      exchanges: { type: 'string' },
      exchange: { type: 'string' },
      date: { type: 'string' },
      days: { type: 'string' },
      csv: { type: 'string' },
      amount: { type: 'string' },
      from: { type: 'string' },
      seconds: { type: 'string' },
      port: { type: 'string' },
      testnet: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  const command = positionals[0] ?? 'price';
  input(positionals.length <= 1, 'Specify only one command');
  if (values.help || command === 'help') {
    console.log(help);
    return;
  }
  const allowed: Record<string, string[]> = {
    hyperliquid: [],
    price: ['exchanges'],
    history: ['date', 'days', 'exchanges', 'csv'],
    convert: ['amount', 'from', 'exchange'],
    stream: ['seconds'],
    serve: ['port'],
  };
  input(Object.hasOwn(allowed, command), 'Unknown command: ' + command);
  for (const key of Object.keys(values)) {
    input(
      ['testnet', 'help'].includes(key) || allowed[command]!.includes(key),
      '--' + key + ' is not supported by ' + command,
    );
  }
  if (values.testnet) configureBitcoinNetwork(true);
  const print = (data: unknown) => console.log(JSON.stringify(data, null, 2));

  switch (command) {
    case 'hyperliquid':
      print(await hyperliquidBitcoin());
      break;
    case 'price': {
      const result = await bitcoinPrices(bitcoinExchanges(values.exchanges));
      print(result);
      if (result.errors.length) process.exitCode = 2;
      break;
    }
    case 'history': {
      const result = await bitcoinHistory(
        values.date ?? previousDay(),
        integerInput(values.days, 'days', 1, 1, 31),
        bitcoinExchanges(values.exchanges),
      );
      if (values.csv)
        await writeFile(values.csv, bitcoinHistoryCsv(result), { flag: 'wx' });
      print(result);
      if (result.results.some((r) => !r.complete)) process.exitCode = 2;
      break;
    }
    case 'convert': {
      const selected = bitcoinExchanges(values.exchange ?? 'hyperliquid');
      input(selected.length === 1, 'Specify one exchange');
      print(
        await convertBitcoin(
          decimalInput(values.amount, 'amount'),
          conversionUnit(values.from ?? 'btc'),
          selected[0],
        ),
      );
      break;
    }
    case 'stream':
      await streamBitcoin(integerInput(values.seconds, 'seconds', 10, 1, 3600));
      break;
    case 'serve': {
      const port = integerInput(values.port, 'port', 3000, 1, 65535);
      const server = createBitcoinServer();
      server.on('error', (error) => {
        console.error(errorMessage(error));
        process.exitCode = 1;
      });
      server.listen(port, '127.0.0.1', () =>
        console.log('Bitcoin API listening on http://127.0.0.1:' + port),
      );
      const stop = () => {
        server.close();
        server.closeAllConnections();
      };
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
      break;
    }
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main()
    .then(() => {
      if (
        !process.argv.slice(2).includes('serve') ||
        process.argv.includes('--help')
      ) {
        // Close any remaining SDK connections after a one-shot command.
        setTimeout(() => process.exit(), 100).unref();
      }
    })
    .catch((error) => {
      console.error(errorMessage(error));
      process.exitCode = 1;
      setTimeout(() => process.exit(), 100).unref();
    });
}
