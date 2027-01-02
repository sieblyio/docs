import { createServer } from 'node:http';
import { writeFile } from 'node:fs/promises';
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
      const params: GetCandlesRequest = { coin: base, interval, startTime: w.start, endTime: last };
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

async function download(series: Series, start: number, end: number): Promise<Download> {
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
      const window = { start: cursor, end: Math.min(end, cursor + pageSteps * step) };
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
    if (parts.length !== ratio) {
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
  return { exchange, candles, missing, requests, ...(failure ? { error: failure } : {}) };
}

function parseTime(value: string, label: string): number {
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
  const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(
    value,
  );
  const day = Date.parse(value.slice(0, 10));
  const time = Date.parse(dateOnly ? value + 'T00:00:00Z' : value);
  if (
    (!dateOnly && !iso) ||
    !Number.isFinite(day) ||
    !Number.isFinite(time) ||
    new Date(day).toISOString().slice(0, 10) !== value.slice(0, 10) ||
    time < 0
  ) {
    throw new Error(
      `--${label} must be a UTC date (YYYY-MM-DD) or an ISO 8601 time with a time zone`,
    );
  }
  return time;
}

function isExchange(value: string): value is Exchange {
  return Object.hasOwn(PAGE_SIZE, value);
}

const DAY = 86_400_000;
const date = (time: number): string => new Date(time).toISOString().slice(0, 10);
const percent = (start: number, end: number): number => (end / start - 1) * 100;

interface PeriodResult {
  period: string;
  from: string;
  to: string;
  startPrice: number | null;
  endPrice: number | null;
  returnPercent: number | null;
  highestPrice: number | null;
  lowestPrice: number | null;
  missingDays: number;
  partial: boolean;
}

interface Performance {
  exchange: Exchange;
  asset: string;
  symbol: string | null;
  from: string;
  to: string;
  startPrice: number | null;
  endPrice: number | null;
  returnPercent: number | null;
  annualisedReturnPercent: number | null;
  highestPrice: number | null;
  lowestPrice: number | null;
  positiveDays: number;
  negativeDays: number;
  bestDay: { date: string; returnPercent: number } | null;
  worstDay: { date: string; returnPercent: number } | null;
  maxDrawdown: {
    percent: number;
    peakDate: string | null;
    troughDate: string | null;
    recoveryDate: string | null;
  };
  trailing: Record<string, number | null>;
  benchmark: string;
  benchmarkDifferencePoints: number | null;
  relativeToBenchmarkPercent: number | null;
  missingDays: string[];
  daily: { date: string; close: number | null; returnPercent: number | null; cumulativeReturnPercent: number | null }[];
  monthly: PeriodResult[];
  weekly: PeriodResult[];
  error?: string;
}

function periodResult(
  data: Map<number, Candle>,
  period: string,
  start: number,
  end: number,
  partial: boolean,
): PeriodResult {
  const startPrice = data.get(start - DAY)?.close ?? null;
  const endPrice = data.get(end - DAY)?.close ?? null;
  let highestPrice: number | null = null;
  let lowestPrice: number | null = null;
  let missingDays = 0;
  for (let t = start; t < end; t += DAY) {
    const row = data.get(t);
    if (!row) {
      missingDays++;
      continue;
    }
    highestPrice = highestPrice === null ? row.high : Math.max(highestPrice, row.high);
    lowestPrice = lowestPrice === null ? row.low : Math.min(lowestPrice, row.low);
  }
  return {
    period,
    from: date(start),
    to: date(end - DAY),
    startPrice,
    endPrice,
    returnPercent: startPrice !== null && endPrice !== null ? percent(startPrice, endPrice) : null,
    highestPrice,
    lowestPrice,
    missingDays,
    partial,
  };
}

function groupPeriods(
  data: Map<number, Candle>,
  start: number,
  end: number,
  kind: 'monthly' | 'weekly',
): PeriodResult[] {
  const result: PeriodResult[] = [];
  let cursor = start;
  while (cursor < end) {
    const d = new Date(cursor);
    let naturalStart: number;
    let naturalEnd: number;
    let label: string;
    if (kind === 'monthly') {
      naturalStart = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
      naturalEnd = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
      label = date(cursor).slice(0, 7);
    } else {
      naturalStart = cursor - ((d.getUTCDay() + 6) % 7) * DAY;
      naturalEnd = naturalStart + 7 * DAY;
      label = date(naturalStart);
    }
    const finish = Math.min(end, naturalEnd);
    result.push(periodResult(data, label, cursor, finish, cursor !== naturalStart || finish !== naturalEnd));
    cursor = finish;
  }
  return result;
}

export function analyse(
  downloaded: Download,
  asset: string,
  start: number,
  end: number,
  benchmark: string,
): Performance {
  const data = new Map<number, Candle>();
  for (const row of downloaded.candles) {
    if (row.open <= 0 || row.close <= 0 || row.high <= 0 || row.low <= 0) {
      throw new Error(downloaded.exchange + ' returned a non-positive price for ' + asset);
    }
    data.set(row.timestamp, row);
  }
  const whole = periodResult(data, 'selected', start, end, false);
  const daily: Performance['daily'] = [];
  let positiveDays = 0;
  let negativeDays = 0;
  let bestDay: Performance['bestDay'] = null;
  let worstDay: Performance['worstDay'] = null;
  let peak: { price: number; time: number } | null = null;
  let drawdownPeak: { price: number; time: number } | null = null;
  let maxDrawdown: Performance['maxDrawdown'] = {
    percent: 0,
    peakDate: null,
    troughDate: null,
    recoveryDate: null,
  };

  for (let t = start - DAY; t < end; t += DAY) {
    const row = data.get(t);
    if (t >= start) {
      const previous = data.get(t - DAY);
      const dailyReturn = row && previous ? percent(previous.close, row.close) : null;
      daily.push({
        date: date(t),
        close: row?.close ?? null,
        returnPercent: dailyReturn,
        cumulativeReturnPercent:
          row && whole.startPrice !== null ? percent(whole.startPrice, row.close) : null,
      });
      if (dailyReturn !== null) {
        if (dailyReturn > 0) positiveDays++;
        if (dailyReturn < 0) negativeDays++;
        if (!bestDay || dailyReturn > bestDay.returnPercent) bestDay = { date: date(t), returnPercent: dailyReturn };
        if (!worstDay || dailyReturn < worstDay.returnPercent) worstDay = { date: date(t), returnPercent: dailyReturn };
      }
    }
    if (!row) continue;
    if (!peak || row.close > peak.price) peak = { price: row.close, time: t };
    const decline = percent(peak.price, row.close);
    if (decline < maxDrawdown.percent) {
      drawdownPeak = { ...peak };
      maxDrawdown = {
        percent: decline,
        peakDate: date(peak.time),
        troughDate: date(t),
        recoveryDate: null,
      };
    } else if (
      drawdownPeak &&
      maxDrawdown.troughDate !== null &&
      date(t) > maxDrawdown.troughDate &&
      maxDrawdown.recoveryDate === null &&
      row.close >= drawdownPeak.price
    ) {
      maxDrawdown.recoveryDate = date(t);
    }
  }

  const trailing: Record<string, number | null> = {};
  for (const days of [1, 7, 30, 90, 365]) {
    const baseTime = end - (days + 1) * DAY;
    const base = baseTime >= start - DAY ? data.get(baseTime)?.close : undefined;
    trailing[String(days) + 'd'] =
      base !== undefined && whole.endPrice !== null ? percent(base, whole.endPrice) : null;
  }
  const yearStart = Date.UTC(new Date(end).getUTCFullYear(), 0, 1);
  const yearBase = yearStart >= start && yearStart < end ? data.get(yearStart - DAY)?.close : undefined;
  trailing.ytd =
    yearBase !== undefined && whole.endPrice !== null ? percent(yearBase, whole.endPrice) : null;

  const length = (end - start) / DAY;
  const annualised =
    whole.startPrice !== null && whole.endPrice !== null && length >= 30
      ? (Math.pow(whole.endPrice / whole.startPrice, 365 / length) - 1) * 100
      : null;

  return {
    exchange: downloaded.exchange,
    asset,
    symbol: downloaded.candles[0]?.symbol ?? null,
    from: date(start),
    to: date(end - DAY),
    startPrice: whole.startPrice,
    endPrice: whole.endPrice,
    returnPercent: whole.returnPercent,
    annualisedReturnPercent: annualised !== null && Number.isFinite(annualised) ? annualised : null,
    highestPrice: whole.highestPrice,
    lowestPrice: whole.lowestPrice,
    positiveDays,
    negativeDays,
    bestDay,
    worstDay,
    maxDrawdown,
    trailing,
    benchmark,
    benchmarkDifferencePoints: null,
    relativeToBenchmarkPercent: null,
    missingDays: downloaded.missing.map(date),
    daily,
    monthly: groupPeriods(data, start, end, 'monthly'),
    weekly: groupPeriods(data, start, end, 'weekly'),
    ...(downloaded.error ? { error: downloaded.error } : {}),
  };
}
function list(value: string, label: string): string[] {
  const items = [...new Set(value.split(',').map((item) => item.trim()).filter(Boolean))];
  if (!items.length) throw new Error('--' + label + ' cannot be empty');
  return items;
}

function assetName(value: string): string {
  const parts = value.trim().split(':');
  if (parts.length === 2 && parts[0] && parts[1] && /^[a-zA-Z0-9_-]+$/.test(parts[0]) && /^[a-zA-Z0-9_-]+$/.test(parts[1])) {
    return parts[0] + ':' + parts[1].toUpperCase();
  }
  const asset = value.trim().toUpperCase();
  if (!/^[A-Z0-9_-]{1,24}$/.test(asset)) throw new Error('Invalid asset: ' + value);
  return asset;
}

function day(value: string, label: string): number {
  const time = parseTime(value, label);
  if (time % DAY !== 0) throw new Error('--' + label + ' must be a UTC date (YYYY-MM-DD)');
  return time;
}

function rounded(value: number | null): number | null {
  return value === null ? null : Number(value.toFixed(4));
}

type Row = Record<string, string | number | boolean | null>;

function csvOutput(rows: Row[]): string {
  if (!rows.length) return '';
  const keys = Object.keys(rows[0] ?? {});
  const cell = (value: string | number | boolean | null | undefined): string => {
    if (value === null || value === undefined) return '';
    if (typeof value === 'number') return String(value);
    let text = String(value);
    if (/^[=+@-]/.test(text)) text = "'" + text;
    return '"' + text.replaceAll('"', '""') + '"';
  };
  return [keys.join(','), ...rows.map((row) => keys.map((key) => cell(row[key])).join(','))].join(String.fromCharCode(10)) + String.fromCharCode(10);
}

async function performanceMain(): Promise<void> {
  const allExchanges = Object.keys(PAGE_SIZE).filter(isExchange);
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      assets: { type: 'string', default: 'BTC,ETH,SOL' },
      exchanges: { type: 'string', default: allExchanges.join(',') },
      benchmark: { type: 'string', default: 'BTC' },
      days: { type: 'string' },
      start: { type: 'string' },
      end: { type: 'string' },
      format: { type: 'string', default: 'json' },
      out: { type: 'string' },
      port: { type: 'string', default: '8787' },
      help: { type: 'boolean' },
    },
  });
  if (values.help) {
    console.log('Commands: summary, monthly, weekly, daily, serve.');
    console.log('--assets BTC,ETH,SOL --exchanges all|' + allExchanges.join(','));
    console.log('--benchmark BTC --days N --start YYYY-MM-DD --end YYYY-MM-DD');
    console.log('--format json|csv|table --out FILE --port N');
    return;
  }
  if (positionals.length > 1) throw new Error('Expected one command');
  const command = positionals[0] ?? 'summary';
  if (!['summary', 'monthly', 'weekly', 'daily', 'serve'].includes(command)) {
    throw new Error('Unknown command: ' + command);
  }
  const format = values.format ?? 'json';
  if (!['json', 'csv', 'table'].includes(format)) throw new Error('--format must be json, csv or table');
  if (values.days !== undefined && values.start !== undefined) throw new Error('Use --days or --start, not both');

  const assets = [...new Set(list(values.assets ?? 'BTC,ETH,SOL', 'assets').map(assetName))];
  if (assets.length > 10) throw new Error('Use at most 10 assets');
  const benchmark = assetName(values.benchmark ?? 'BTC');
  const exchanges = [...new Set(
    (values.exchanges === 'all' ? allExchanges : list(values.exchanges ?? '', 'exchanges')).map((name) => {
      const id = name.toLowerCase();
      if (!isExchange(id)) throw new Error('Unknown exchange: ' + name);
      return id;
    }),
  )];

  const today = Math.floor(Date.now() / DAY) * DAY;
  const end = values.end ? day(values.end, 'end') : today;
  const days = values.days === undefined ? 90 : Number(values.days);
  if (!Number.isSafeInteger(days) || days < 1 || days > 1000) throw new Error('--days must be an integer from 1 to 1000');
  const start = values.start === 'ytd'
    ? Date.UTC(new Date(end).getUTCFullYear(), 0, 1)
    : values.start
      ? day(values.start, 'start')
      : end - days * DAY;
  if (end > today) throw new Error('--end cannot be later than today in UTC');
  if (start >= end) throw new Error('The selected range contains no closed daily candles');
  if ((end - start) / DAY > 1000) throw new Error('Select at most 1000 days');

  const load = async () => {
    const jobs: { exchange: Exchange; asset: string }[] = [];
    for (const exchange of exchanges) {
      for (const asset of [...new Set([...assets, benchmark])]) jobs.push({ exchange, asset });
    }
    // Run requests for different exchanges in parallel and keep each exchange sequential.
    const results: Performance[] = [];
    await Promise.all(exchanges.map(async (exchange) => {
      for (const job of jobs.filter((item) => item.exchange === exchange)) {
        try {
          const downloaded = await download({ exchange, asset: job.asset, interval: '1d' }, start - DAY, end);
          results.push(analyse(downloaded, job.asset, start, end, benchmark));
        } catch (error) {
          results.push(analyse(
            { exchange, candles: [], missing: [], requests: 0, error: errorMessage(error) },
            job.asset, start, end, benchmark,
          ));
        }
      }
    }));
    for (const result of results) {
      const base = results.find((item) => item.exchange === result.exchange && item.asset === benchmark);
      if (result.returnPercent !== null && base?.returnPercent !== null && base?.returnPercent !== undefined) {
        result.benchmarkDifferencePoints = result.returnPercent - base.returnPercent;
        result.relativeToBenchmarkPercent =
          ((1 + result.returnPercent / 100) / (1 + base.returnPercent / 100) - 1) * 100;
      }
    }
    const selected = results.filter((item) => assets.includes(item.asset));
    selected.sort((a, b) => {
      if (a.returnPercent === null && b.returnPercent !== null) return 1;
      if (b.returnPercent === null && a.returnPercent !== null) return -1;
      return (b.returnPercent ?? 0) - (a.returnPercent ?? 0) ||
        a.exchange.localeCompare(b.exchange) || a.asset.localeCompare(b.asset);
    });
    return {
      complete: results.every((item) => !item.error && item.missingDays.length === 0),
      retrievedAt: new Date().toISOString(),
      from: date(start),
      to: date(end - DAY),
      benchmark: results.filter((item) => item.asset === benchmark).map((item) => ({
        exchange: item.exchange,
        asset: item.asset,
        returnPercent: item.returnPercent,
        error: item.error ?? null,
        missingDays: item.missingDays,
      })),
      results: selected,
    };
  };

  type Report = Awaited<ReturnType<typeof load>>;
  const rowsFor = (report: Report, view: string): Row[] => {
    const rows: Row[] = [];
    for (const result of report.results) {
      if (view === 'summary') {
        rows.push({
          exchange: result.exchange,
          asset: result.asset,
          from: result.from,
          to: result.to,
          startPrice: result.startPrice,
          endPrice: result.endPrice,
          returnPercent: rounded(result.returnPercent),
          maxDrawdownPercent: result.startPrice !== null && result.endPrice !== null
            ? rounded(result.maxDrawdown.percent)
            : null,
          benchmark: result.benchmark,
          benchmarkDifferencePoints: rounded(result.benchmarkDifferencePoints),
          relativeToBenchmarkPercent: rounded(result.relativeToBenchmarkPercent),
          missingDays: result.missingDays.length,
          error: result.error ?? null,
        });
      } else if (view === 'daily') {
        for (const item of result.daily) rows.push({ exchange: result.exchange, asset: result.asset, ...item });
      } else if (view === 'monthly' || view === 'weekly') {
        for (const item of result[view]) rows.push({ exchange: result.exchange, asset: result.asset, ...item });
      }
    }
    return rows;
  };

  if (command === 'serve') {
    const port = Number(values.port);
    if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error('--port must be from 1 to 65535');
    let cached: { at: number; data: Promise<Report> } | undefined;
    const get = (): Promise<Report> => {
      if (!cached || Date.now() - cached.at > 15 * 60_000) {
        const data = load();
        cached = { at: Date.now(), data };
        data.catch(() => { if (cached?.data === data) cached = undefined; });
      }
      return cached.data;
    };
    const server = createServer(async (request, response) => {
      try {
        if (request.method !== 'GET') {
          response.writeHead(405, { Allow: 'GET' }).end();
          return;
        }
        const url = new URL(request.url ?? '/', 'http://localhost');
        if (url.pathname === '/health') {
          response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true }));
          return;
        }
        const view = url.pathname === '/api/performance' ? 'summary' : url.pathname.replace('/api/performance/', '');
        if (!url.pathname.startsWith('/api/performance') || !['summary', 'monthly', 'weekly', 'daily'].includes(view) ||
            (url.pathname !== '/api/performance' && url.pathname !== '/api/performance/' + view)) {
          response.writeHead(404, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'Not found' }));
          return;
        }
        const report = await get();
        const exchange = url.searchParams.get('exchange');
        const asset = url.searchParams.get('asset')?.toUpperCase();
        const rows = rowsFor(report, view).filter((row) =>
          (!exchange || row.exchange === exchange) && (!asset || String(row.asset).toUpperCase() === asset));
        if (url.searchParams.get('format') === 'csv') {
          response.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8' }).end(csvOutput(rows));
        } else {
          response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
            complete: report.complete,
            retrievedAt: report.retrievedAt,
            from: report.from,
            to: report.to,
            rows,
          }));
        }
      } catch (error) {
        response.writeHead(500, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: errorMessage(error) }));
      }
    });
    server.listen(port, '127.0.0.1', () => console.log('Listening on http://127.0.0.1:' + port));
    return;
  }

  const report = await load();
  const rows = rowsFor(report, command);
  const full = {
    ...report,
    results: report.results.map(({ daily, monthly, weekly, ...summary }) => ({
      ...summary,
      ...(command === 'daily' ? { daily } : {}),
      ...(command === 'monthly' ? { monthly } : {}),
      ...(command === 'weekly' ? { weekly } : {}),
    })),
  };
  const rendered = format === 'json'
    ? JSON.stringify(full, null, 2) + String.fromCharCode(10)
    : format === 'csv'
      ? csvOutput(rows)
      : '';
  if (values.out) {
    await writeFile(values.out, format === 'csv' ? csvOutput(rows) : JSON.stringify(full, null, 2) + String.fromCharCode(10), { flag: 'wx' });
  }
  if (format === 'table') console.table(rows);
  else process.stdout.write(rendered);
  if (!report.complete) {
    process.exitCode = 2;
    for (const result of report.results) {
      if (result.error || result.missingDays.length) {
        console.error(result.exchange + ' ' + result.asset + ': ' + (result.error ?? String(result.missingDays.length) + ' missing daily candles'));
      }
    }
    for (const base of report.benchmark) {
      if (!assets.includes(base.asset) && (base.error || base.missingDays.length)) {
        console.error(base.exchange + ' ' + base.asset + ': ' + (base.error ?? String(base.missingDays.length) + ' missing daily candles'));
      }
    }
  }
}

performanceMain().then(() => {
  if (process.argv[2] !== "serve" || process.argv.includes("--help")) process.exit(process.exitCode ?? 0);
}).catch((error: unknown) => {
  console.error(errorMessage(error));
  process.exit(1);
});
