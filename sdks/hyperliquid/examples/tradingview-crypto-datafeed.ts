import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import { RestClient as HyperliquidClient, type GetCandlesRequest } from '@siebly/hyperliquid-api';
import { MainClient as BinanceClient, type KlinesParams } from 'binance';
import { RestClientV5 as BybitClient, type GetKlineParamsV5 } from 'bybit-api';
import { RestClient as OkxClient, type CandleRequest } from 'okx-api';
import {
  RestClientV2 as BitgetClient,
  type SpotCandlesRequestV2,
  type SpotHistoricCandlesRequestV2,
  type SpotCandlestickV2,
} from 'bitget-api';
import { SpotClient as KucoinClient, type GetSpotKlinesRequest } from 'kucoin-api';
import { RestClient as GateClient, type GetSpotCandlesReq } from 'gateio-api';
import {
  CBAdvancedTradeClient as CoinbaseClient,
  type GetAdvTradePublicProductCandlesRequest,
} from 'coinbase-api';
import { SpotClient as KrakenClient, type SpotGetOHLCParams } from '@siebly/kraken-api';
import { FuturesClient as HtxClient, type FuturesGetKlinesReq } from '@siebly/htx-api';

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
const COINBASE_INTERVALS: Mapping<GetAdvTradePublicProductCandlesRequest['granularity']> = {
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
    if (value === undefined || value === null || value === '' || !Number.isFinite(Number(value))) {
      throw new Error(`${s.exchange} returned an invalid ${name} value for ${symbol}`);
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
  if (!Array.isArray(rows)) throw new Error(`${exchange} returned an invalid candle response`);
  return rows;
}

const BITGET_RECENT_MS = 28 * 86_400_000;

const hyperliquid = new HyperliquidClient();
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
      return rowsOrThrow(rows, exchange).map((k) => candle(s, base, k.t, k.o, k.h, k.l, k.c, k.v));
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
        candle(s, symbol, Number(k.start) * 1000, k.open, k.high, k.low, k.close, k.volume),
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
      if (!Array.isArray(rows)) throw new Error('kraken returned an invalid candle response');
      return rows.map((k) => candle(s, symbol, Number(k[0]) * 1000, k[1], k[2], k[3], k[4], k[6]));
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
        candle(s, dashed, k.id * 1000, k.open, k.high, k.low, k.close, k.amount),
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

async function withTimeout<T>(request: Promise<T>, exchange: Exchange): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      request,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${exchange} request timed out`)), 20_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error !== null && typeof error === 'object') {
    if ('body' in error && error.body !== null && typeof error.body === 'object') {
      const body = error.body;
      if ('msg' in body && typeof body.msg === 'string') return body.msg;
      if ('message' in body && typeof body.message === 'string') return body.message;
    }
    if ('message' in error && typeof error.message === 'string') return error.message;
  }
  return String(error);
}

async function download(
  series: Series,
  start: number,
  end: number,
  includeOpen = false,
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
            throw new Error(`${exchange} returned a candle that is not aligned to UTC`);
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
    const open = includeOpen && time <= Date.now() && time + step > Date.now();
    if (parts.length !== ratio && !(open && parts.length > 0)) {
      missing.push(time);
      continue;
    }
    const [first] = parts;
    const last = parts[parts.length - 1];
    if (!first || !last) continue;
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

function isExchange(value: string): value is Exchange {
  return Object.hasOwn(PAGE_SIZE, value);
}

const MARKETS: Record<Exchange, 'spot' | 'perpetual'> = {
  hyperliquid: 'perpetual',
  binance: 'spot',
  bybit: 'spot',
  okx: 'spot',
  bitget: 'spot',
  kucoin: 'spot',
  gateio: 'spot',
  coinbase: 'spot',
  kraken: 'spot',
  htx: 'perpetual',
};
const EXCHANGES = Object.keys(PAGE_SIZE).filter(isExchange);
const MAX_BARS = 1000;
const DAY = INTERVAL_MS['1d'];
const WEEK = 7 * DAY;
const MONDAY_OFFSET = 4 * DAY;

class RequestError extends Error {}

interface Resolved {
  exchange: Exchange;
  asset: string;
  name: string;
  ticker: string;
}

function marketName(exchange: Exchange, asset: string): string {
  switch (exchange) {
    case 'hyperliquid':
      return asset;
    case 'okx':
    case 'kucoin':
    case 'htx':
      return asset + '-USDT';
    case 'gateio':
      return asset + '_USDT';
    case 'coinbase':
      return asset + '-USD';
    case 'kraken':
      return asset + 'USD';
    case 'binance':
    case 'bybit':
    case 'bitget':
      return asset + 'USDT';
  }
}

function resolveSymbol(text: string, assets: string[], exchanges: Exchange[]): Resolved {
  const parts = text.toUpperCase().trim().split(':');
  const exchange = parts[0]?.toLowerCase() ?? '';
  if (parts.length !== 2 || !isExchange(exchange) || !exchanges.includes(exchange)) {
    throw new RequestError(
      'Use an enabled symbol in EXCHANGE:ASSET format, such as HYPERLIQUID:BTC',
    );
  }
  for (const asset of assets) {
    const name = marketName(exchange, asset);
    if (parts[1] === asset || parts[1] === name) {
      return {
        exchange,
        asset,
        name,
        ticker: exchange.toUpperCase() + ':' + asset,
      };
    }
  }
  throw new RequestError('Unknown symbol: ' + text);
}

type Resolution = '1m' | '5m' | '15m' | '1h' | '4h' | '1d' | '1w';
const SUPPORTED = ['1', '5', '15', '60', '240', '1D', '1W'];

function resolveResolution(value: string): Resolution {
  switch (value.toUpperCase()) {
    case '1':
      return '1m';
    case '5':
      return '5m';
    case '15':
      return '15m';
    case '60':
      return '1h';
    case '240':
      return '4h';
    case 'D':
    case '1D':
      return '1d';
    case 'W':
    case '1W':
      return '1w';
    default:
      throw new RequestError('Unsupported resolution: ' + value);
  }
}

function duration(resolution: Resolution): number {
  return resolution === '1w' ? WEEK : INTERVAL_MS[resolution];
}

function align(time: number, resolution: Resolution, up = false): number {
  const step = duration(resolution);
  const offset = resolution === '1w' ? MONDAY_OFFSET : 0;
  const index = (time - offset) / step;
  return (up ? Math.ceil(index) : Math.floor(index)) * step + offset;
}

function integer(
  value: string | null | undefined,
  fallback: number | undefined,
  min: number,
  max: number,
  name: string,
): number {
  if ((value === null || value === undefined) && fallback !== undefined) return fallback;
  if (value === null || value === undefined || !/^\d+$/.test(value)) {
    throw new RequestError(name + ' must be a non-negative integer');
  }
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < min || n > max) {
    throw new RequestError(name + ' must be between ' + min + ' and ' + max);
  }
  return n;
}

interface Bars {
  s: 'ok' | 'no_data';
  t?: number[];
  o?: number[];
  h?: number[];
  l?: number[];
  c?: number[];
  v?: number[];
  nextTime?: number;
  errmsg?: string;
}

interface HistoryQuery {
  symbol: Resolved;
  resolution: Resolution;
  from?: number;
  to: number;
  countback?: number;
  closedOnly: boolean;
}

function barResponse(candles: Candle[]): Bars {
  if (!candles.length) return { s: 'no_data' };
  return {
    s: 'ok',
    t: candles.map((c) => c.timestamp / 1000),
    o: candles.map((c) => c.open),
    h: candles.map((c) => c.high),
    l: candles.map((c) => c.low),
    c: candles.map((c) => c.close),
    v: candles.map((c) => c.volume),
  };
}

const cache = new Map<string, { time: number; result: Promise<Download> }>();

function cachedDownload(
  series: Series,
  start: number,
  end: number,
  includeOpen: boolean,
): Promise<Download> {
  const key = JSON.stringify([series, start, end, includeOpen]);
  const existing = cache.get(key);
  if (existing && Date.now() - existing.time < 10_000) return existing.result;
  if (cache.size >= 200) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  const result = download(series, start, end, includeOpen);
  cache.set(key, { time: Date.now(), result });
  result.then(
    (d) => {
      if (d.error && cache.get(key)?.result === result) cache.delete(key);
    },
    () => {
      if (cache.get(key)?.result === result) cache.delete(key);
    },
  );
  return result;
}

async function loadBars(
  symbol: Resolved,
  resolution: Resolution,
  start: number,
  end: number,
  closedOnly: boolean,
): Promise<Candle[]> {
  const now = Date.now();
  const step = duration(resolution);
  const current = align(now, resolution);
  const stop = closedOnly ? Math.min(end, current) : Math.min(end, current + step);
  if (start >= stop) return [];
  const series: Series = {
    exchange: symbol.exchange,
    asset: symbol.asset,
    interval: resolution === '1w' ? '1d' : resolution,
  };
  // Do not request future sub-intervals when assembling an open weekly candle.
  const fetchEnd = resolution === '1w' ? Math.min(stop, align(now, '1d') + DAY) : stop;
  const result = await cachedDownload(series, start, fetchEnd, !closedOnly);
  if (result.error && !result.candles.length) throw new Error(result.error);
  if (result.error) console.error(symbol.ticker + ': ' + result.error);
  if (resolution !== '1w') return result.candles;

  const weekly: Candle[] = [];
  const byTime = new Map(result.candles.map((c) => [c.timestamp, c]));
  for (let week = start; week < stop; week += WEEK) {
    const days: Candle[] = [];
    const expectedEnd = Math.min(week + WEEK, fetchEnd);
    let complete = true;
    for (let day = week; day < expectedEnd; day += DAY) {
      const candle = byTime.get(day);
      if (candle) days.push(candle);
      else complete = false;
    }
    const [first] = days;
    const last = days[days.length - 1];
    if (!complete || !first || !last) continue;
    weekly.push({
      ...first,
      high: Math.max(...days.map((d) => d.high)),
      low: Math.min(...days.map((d) => d.low)),
      close: last.close,
      volume: days.reduce((total, d) => total + d.volume, 0),
    });
  }
  return weekly;
}

async function history(q: HistoryQuery): Promise<Bars> {
  const step = duration(q.resolution);
  const now = Date.now();
  const limit = q.closedOnly ? align(now, q.resolution) : align(now, q.resolution) + step;
  const end = Math.min(align(q.to, q.resolution), limit);
  let start: number;
  if (q.countback !== undefined) {
    start = end - q.countback * step;
  } else {
    if (q.from === undefined) throw new RequestError('from or countback is required');
    start = align(q.from, q.resolution, true);
  }
  if (start < 0) throw new RequestError('The requested start is before 1970');
  if (start >= end) return { s: 'no_data' };
  if ((end - start) / step > MAX_BARS) {
    throw new RequestError('Request at most ' + MAX_BARS + ' bars at a time');
  }
  if (q.resolution === '1w' && (end - start) / DAY > 1000) {
    throw new RequestError('Request at most 142 weeks at a time');
  }

  let candles = await loadBars(q.symbol, q.resolution, start, end, q.closedOnly);
  if (q.countback !== undefined) {
    // Look further back for intervals omitted by the exchange.
    let cursor = start;
    for (let attempt = 0; candles.length < q.countback && attempt < 2; attempt++) {
      const missing = q.countback - candles.length;
      const size = Math.min(missing, q.resolution === '1w' ? 26 : 1000);
      const previous = Math.max(0, cursor - size * step);
      if (previous >= cursor) break;
      const older = await loadBars(q.symbol, q.resolution, previous, cursor, q.closedOnly);
      candles = [...older, ...candles];
      cursor = previous;
      if (!older.length) break;
    }
    candles = candles.slice(-q.countback);
  }
  if (candles.length) return barResponse(candles);

  const lookback = q.resolution === '1w' ? 4 : 30;
  const previousStart = Math.max(0, start - lookback * step);
  const previous = await loadBars(q.symbol, q.resolution, previousStart, start, q.closedOnly);
  const latest = previous[previous.length - 1];
  return latest ? { s: 'no_data', nextTime: latest.timestamp / 1000 } : { s: 'no_data' };
}

function escapeHtml(s: string): string {
  return s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function parseTime(value: string | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  if (/^\d+$/.test(value)) return integer(value, undefined, 0, 253_402_300_799, name) * 1000;
  const text = /^\d{4}-\d{2}-\d{2}$/.test(value) ? value + 'T00:00:00Z' : value;
  const parsed = Date.parse(text);
  if (!Number.isFinite(parsed) || parsed < 0 || !/(Z|[+-]\d{2}:\d{2})$/.test(text)) {
    throw new RequestError(name + ' must be Unix seconds or an ISO timestamp with a time zone');
  }
  return parsed;
}

function list(value: string): string[] {
  return [
    ...new Set(
      value
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      assets: { type: 'string' },
      exchanges: { type: 'string' },
      symbol: { type: 'string' },
      resolution: { type: 'string' },
      from: { type: 'string' },
      to: { type: 'string' },
      countback: { type: 'string' },
      port: { type: 'string' },
      origin: { type: 'string', multiple: true },
      pricescale: { type: 'string' },
      'closed-only': { type: 'boolean' },
      out: { type: 'string' },
      help: { type: 'boolean' },
    },
  });
  if (values.help) {
    console.log(
      'Commands: serve, history, export, symbols\n' +
        'Options: --assets --exchanges --symbol --resolution --from --to --countback --port --origin --pricescale --closed-only --out',
    );
    return;
  }
  const assets = list(values.assets ?? 'BTC,ETH,SOL,HYPE,XRP').map((s) => s.toUpperCase());
  if (!assets.length || assets.length > 100 || assets.some((s) => !/^[A-Z0-9]{1,20}$/.test(s))) {
    throw new RequestError('Pass between 1 and 100 asset symbols');
  }
  const exchanges: Exchange[] = [];
  for (const name of values.exchanges === undefined
    ? EXCHANGES
    : list(values.exchanges.toLowerCase())) {
    if (!isExchange(name)) throw new RequestError('Unknown exchange: ' + name);
    exchanges.push(name);
  }
  if (!exchanges.length) throw new RequestError('Select at least one exchange');
  const catalogue = exchanges.flatMap((exchange) =>
    assets.map((asset) => resolveSymbol(exchange + ':' + asset, assets, exchanges)),
  );
  const pricescale = integer(values.pricescale, 100_000_000, 1, 1_000_000_000, 'pricescale');
  const closedOnly = values['closed-only'] ?? false;
  const command = positionals[0] ?? 'serve';
  if (positionals.length > 1) throw new RequestError('Pass one command');

  if (command === 'symbols') {
    console.log(JSON.stringify(catalogue, null, 2));
    return;
  }

  if (command === 'history' || command === 'export') {
    const first = catalogue[0];
    if (!first) throw new RequestError('No symbols configured');
    const symbol = values.symbol ? resolveSymbol(values.symbol, assets, exchanges) : first;
    const resolution = resolveResolution(values.resolution ?? '60');
    const to = parseTime(values.to, align(Date.now(), resolution), 'to');
    const from = values.from === undefined ? undefined : parseTime(values.from, 0, 'from');
    const countback =
      values.countback !== undefined
        ? integer(values.countback, undefined, 1, MAX_BARS, 'countback')
        : from === undefined
          ? 100
          : undefined;
    const bars = await history({
      symbol,
      resolution,
      from,
      to,
      countback,
      closedOnly,
    });
    let text: string;
    if (command === 'export') {
      if (!values.out?.toLowerCase().endsWith('.csv'))
        throw new RequestError('export requires --out with a .csv file');
      const rows = ['time,exchange,symbol,open,high,low,close,volume'];
      for (let i = 0; i < (bars.t?.length ?? 0); i++) {
        rows.push(
          [
            new Date((bars.t?.[i] ?? 0) * 1000).toISOString(),
            symbol.exchange,
            symbol.name,
            bars.o?.[i],
            bars.h?.[i],
            bars.l?.[i],
            bars.c?.[i],
            bars.v?.[i],
          ].join(','),
        );
      }
      text = rows.join('\n') + '\n';
    } else {
      text = JSON.stringify(bars, null, 2) + '\n';
    }
    if (values.out) {
      await mkdir(dirname(values.out), { recursive: true });
      await writeFile(values.out, text);
      console.error('Saved ' + values.out);
    } else {
      process.stdout.write(text);
    }
    return;
  }

  if (command !== 'serve') throw new RequestError('Unknown command: ' + command);
  const port = integer(values.port, 3000, 1, 65535, 'port');
  const origins = new Set<string>();
  for (const origin of values.origin ?? []) {
    const parsed = new URL(origin);
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.origin !== origin) {
      throw new RequestError('--origin must be an HTTP or HTTPS origin without a trailing slash');
    }
    origins.add(origin);
  }

  const description = (s: Resolved): string =>
    s.name + ' ' + MARKETS[s.exchange] + ' on ' + s.exchange.toUpperCase();

  const server = createServer(async (req, res) => {
    const origin = req.headers.origin;
    const headers: Record<string, string> = { Vary: 'Origin' };
    if (origin && origins.has(origin)) {
      headers['Access-Control-Allow-Origin'] = origin;
      headers['Access-Control-Allow-Methods'] = 'GET, OPTIONS';
    }
    const send = (status: number, body: unknown): void => {
      res.writeHead(status, {
        ...headers,
        'Content-Type': 'application/json; charset=utf-8',
      });
      res.end(JSON.stringify(body));
    };
    try {
      if (req.method === 'OPTIONS') {
        res.writeHead(204, headers).end();
        return;
      }
      if (req.method !== 'GET') {
        res.writeHead(405, { ...headers, Allow: 'GET, OPTIONS' }).end();
        return;
      }
      const url = new URL(req.url ?? '/', 'http://127.0.0.1:' + port);
      const p = url.searchParams;
      const path = url.pathname.replace(/^\/udf(?=\/)/, '');
      switch (path) {
        case '/': {
          const selected = p.get('symbol') ?? catalogue[0]?.ticker ?? '';
          const symbol = resolveSymbol(selected, assets, exchanges);
          const resolutionText = p.get('resolution') ?? '60';
          const resolution = resolveResolution(resolutionText);
          const bars = await history({
            symbol,
            resolution,
            to: align(Date.now(), resolution) + (closedOnly ? 0 : duration(resolution)),
            countback: 100,
            closedOnly,
          });
          const highs = bars.h ?? [];
          const lows = bars.l ?? [];
          const high = highs.length ? Math.max(...highs) : 1;
          const low = lows.length ? Math.min(...lows) : 0;
          const y = (price: number): string =>
            (280 - ((price - low) / (high - low || 1)) * 260).toFixed(1);
          const times = bars.t ?? [];
          const width = 900 / Math.max(1, times.length);
          const shapes = times
            .map((_, i) => {
              const open = bars.o?.[i] ?? 0;
              const close = bars.c?.[i] ?? 0;
              const colour = close >= open ? '#18864b' : '#c0392b';
              const x = i * width + width / 2;
              return (
                '<line x1="' +
                x.toFixed(1) +
                '" x2="' +
                x.toFixed(1) +
                '" y1="' +
                y(highs[i] ?? 0) +
                '" y2="' +
                y(lows[i] ?? 0) +
                '" stroke="' +
                colour +
                '"/><rect x="' +
                (x - width * 0.35).toFixed(1) +
                '" y="' +
                y(Math.max(open, close)) +
                '" width="' +
                (width * 0.7).toFixed(1) +
                '" height="' +
                Math.max(1, Math.abs(Number(y(open)) - Number(y(close)))).toFixed(1) +
                '" fill="' +
                colour +
                '"/>'
              );
            })
            .join('');
          const options = catalogue
            .map(
              (s) =>
                '<option value="' +
                escapeHtml(s.ticker) +
                '"' +
                (s.ticker === symbol.ticker ? ' selected' : '') +
                '>' +
                escapeHtml(s.ticker) +
                '</option>',
            )
            .join('');
          const resolutions = SUPPORTED.map(
            (r) =>
              '<option value="' +
              r +
              '"' +
              (resolveResolution(r) === resolution ? ' selected' : '') +
              '>' +
              r +
              '</option>',
          ).join('');
          res.writeHead(200, {
            ...headers,
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Security-Policy':
              "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'",
          });
          res.end(
            '<!doctype html><html lang="en-GB"><meta charset="utf-8"><title>Crypto UDF datafeed</title>' +
              '<style>body{font-family:system-ui;margin:2rem}svg{max-width:900px;width:100%;border:1px solid #ddd}</style>' +
              '<h1>' +
              escapeHtml(symbol.ticker) +
              '</h1><form><select name="symbol">' +
              options +
              '</select> <select name="resolution">' +
              resolutions +
              '</select> <button>Show chart</button></form><p>' +
              times.length +
              ' bars. Price range: ' +
              low +
              ' to ' +
              high +
              '</p>' +
              '<svg viewBox="0 0 900 300" role="img" aria-label="Candlestick chart">' +
              shapes +
              '</svg><p><a href="/config">UDF configuration</a></p></html>',
          );
          return;
        }
        case '/config':
          send(200, {
            supported_resolutions: SUPPORTED,
            supports_search: true,
            supports_group_request: false,
            supports_marks: false,
            supports_time: true,
            supports_timescale_marks: false,
            exchanges: exchanges.map((e) => ({
              value: e.toUpperCase(),
              name: e.toUpperCase(),
              desc: e.toUpperCase(),
            })),
            symbols_types: [
              { name: 'Spot', value: 'spot' },
              { name: 'Perpetual', value: 'swap' },
            ],
          });
          return;
        case '/search': {
          const query = (p.get('query') ?? '').toUpperCase();
          const exchange = (p.get('exchange') ?? '').toLowerCase();
          const type = p.get('type') ?? '';
          const limit = integer(p.get('limit'), 30, 1, 100, 'limit');
          send(
            200,
            catalogue
              .filter(
                (s) =>
                  (!exchange || exchange === 'all' || s.exchange === exchange) &&
                  (!type || type === (MARKETS[s.exchange] === 'spot' ? 'spot' : 'swap')) &&
                  (s.ticker.includes(query) || s.name.includes(query)),
              )
              .slice(0, limit)
              .map((s) => ({
                symbol: s.asset,
                full_name: s.ticker,
                ticker: s.ticker,
                description: description(s),
                exchange: s.exchange.toUpperCase(),
                type: MARKETS[s.exchange] === 'spot' ? 'spot' : 'swap',
              })),
          );
          return;
        }
        case '/symbols': {
          const s = resolveSymbol(p.get('symbol') ?? '', assets, exchanges);
          send(200, {
            name: s.name,
            ticker: s.ticker,
            description: description(s),
            type: MARKETS[s.exchange] === 'spot' ? 'spot' : 'swap',
            session: '24x7',
            timezone: 'Etc/UTC',
            exchange: s.exchange.toUpperCase(),
            listed_exchange: s.exchange.toUpperCase(),
            minmov: 1,
            pricescale,
            has_intraday: true,
            intraday_multipliers: ['1', '5', '15', '60', '240'],
            has_daily: true,
            daily_multipliers: ['1'],
            has_weekly_and_monthly: true,
            weekly_multipliers: ['1'],
            monthly_multipliers: [],
            supported_resolutions: SUPPORTED,
            volume_precision: 8,
            data_status: 'streaming',
          });
          return;
        }
        case '/history': {
          const symbol = resolveSymbol(p.get('symbol') ?? '', assets, exchanges);
          const resolution = resolveResolution(p.get('resolution') ?? '');
          const to = integer(p.get('to'), undefined, 0, 253_402_300_799, 'to') * 1000;
          const countback = p.has('countback')
            ? integer(p.get('countback'), undefined, 1, MAX_BARS, 'countback')
            : undefined;
          const from =
            countback === undefined
              ? integer(p.get('from'), undefined, 0, 253_402_300_799, 'from') * 1000
              : undefined;
          send(
            200,
            await history({
              symbol,
              resolution,
              from,
              to,
              countback,
              closedOnly,
            }),
          );
          return;
        }
        case '/time':
          send(200, Math.floor(Date.now() / 1000));
          return;
        case '/quotes': {
          const symbols = list(p.get('symbols') ?? '');
          if (!symbols.length || symbols.length > 20) {
            throw new RequestError('Pass between 1 and 20 symbols');
          }
          const resolved = symbols.map((s) => resolveSymbol(s, assets, exchanges));
          const d = await Promise.all(
            resolved.map(async (s) => {
              try {
                const end = align(Date.now(), '1d');
                const candles = closedOnly
                  ? await loadBars(s, '1d', end - 2 * DAY, end, true)
                  : await loadBars(s, '1d', end - DAY, end + DAY, false);
                const last = candles[candles.length - 1];
                const previous = candles[candles.length - 2];
                if (!last || !previous || last.timestamp - previous.timestamp !== DAY) {
                  return {
                    s: 'error',
                    n: s.ticker,
                    errmsg: 'Daily candles are unavailable',
                  };
                }
                return {
                  s: 'ok',
                  n: s.ticker,
                  v: {
                    ch: last.close - previous.close,
                    chp: (last.close / previous.close - 1) * 100,
                    short_name: s.name,
                    exchange: s.exchange.toUpperCase(),
                    description: description(s),
                    lp: last.close,
                    open_price: last.open,
                    high_price: last.high,
                    low_price: last.low,
                    prev_close_price: previous.close,
                    volume: last.volume,
                  },
                };
              } catch (error) {
                return { s: 'error', n: s.ticker, errmsg: errorMessage(error) };
              }
            }),
          );
          send(200, { s: 'ok', d });
          return;
        }
        default:
          send(404, { s: 'error', errmsg: 'Not found' });
      }
    } catch (error) {
      if (!res.headersSent) {
        send(error instanceof RequestError ? 400 : 502, {
          s: 'error',
          errmsg: errorMessage(error),
        });
      } else {
        res.end();
      }
    }
  });
  server.listen(port, '127.0.0.1', () => console.log('http://127.0.0.1:' + port));
}

main().catch((error: unknown) => {
  console.error(errorMessage(error));
  process.exitCode = 1;
});
