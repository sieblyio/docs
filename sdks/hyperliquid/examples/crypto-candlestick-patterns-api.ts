import { appendFile, readFile, stat, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createServer } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import {
  RestClient as HyperliquidClient,
  type GetCandlesRequest,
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

const argsMode = parseArgs({
  allowPositionals: true,
  options: {
    assets: { type: 'string' },
    exchanges: { type: 'string' },
    interval: { type: 'string' },
    lookback: { type: 'string' },
    recent: { type: 'string' },
    swing: { type: 'string' },
    tolerance: { type: 'string' },
    patterns: { type: 'string' },
    format: { type: 'string' },
    out: { type: 'string' },
    save: { type: 'string' },
    input: { type: 'string' },
    samples: { type: 'string' },
    every: { type: 'string' },
    port: { type: 'string' },
    testnet: { type: 'boolean' },
    help: { type: 'boolean' },
  },
});
const cli = argsMode.values;
const testnet = cli.testnet ?? false;
const available: Exchange[] = testnet
  ? ['hyperliquid']
  : Object.keys(PAGE_SIZE).filter(isExchange);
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

function isInterval(value: string): value is Interval {
  return Object.hasOwn(INTERVAL_MS, value);
}
function isExchange(value: string): value is Exchange {
  return Object.hasOwn(PAGE_SIZE, value);
}

const patternNames = [
  'doji',
  'hammer',
  'shooting-star',
  'bullish-engulfing',
  'bearish-engulfing',
  'morning-star',
  'evening-star',
  'three-white-soldiers',
  'three-black-crows',
  'inside-bar',
] as const;
type PatternName = (typeof patternNames)[number];
type EventName = PatternName | 'breakout' | 'breakdown';
const eventNames: readonly EventName[] = [
  ...patternNames,
  'breakout',
  'breakdown',
];

interface Settings {
  assets: string[];
  exchanges: Exchange[];
  interval: Interval;
  lookback: number;
  recent: number;
  swing: number;
  tolerance: number;
  patterns: EventName[];
}
interface DataSet {
  network: 'mainnet' | 'testnet';
  interval: Interval;
  end: number;
  downloads: Array<Download & { asset: string }>;
}
interface Detection {
  time: string;
  exchange: Exchange;
  asset: string;
  symbol: string;
  interval: Interval;
  pattern: EventName;
  close: number;
  volumeRatio: number | null;
  level: number | null;
  otherExchanges: Exchange[];
}
interface Level {
  kind: 'support' | 'resistance';
  price: number;
  touches: number;
  distancePercent: number;
  lastTouch: string;
}

function required<T>(value: T | null | undefined, message: string): T {
  if (value === undefined || value === null) throw new Error(message);
  return value;
}
const iso = (time: number): string => new Date(time).toISOString();
const body = (b: Candle): number => Math.abs(b.close - b.open);
const range = (b: Candle): number => b.high - b.low;
const upper = (b: Candle): number => b.high - Math.max(b.open, b.close);
const lower = (b: Candle): number => Math.min(b.open, b.close) - b.low;
const bullish = (b: Candle): boolean => b.close > b.open;
const bearish = (b: Candle): boolean => b.close < b.open;
const average = (values: number[]): number =>
  values.reduce((sum, value) => sum + value, 0) / values.length;

function isPattern(value: string): value is EventName {
  return eventNames.some((name) => name === value);
}
function list(value: string, name: string): string[] {
  const values = value.split(',').map((v) => v.trim());
  if (values.some((v) => !v) || values.length > 12)
    throw new Error(
      name + ' must contain between 1 and 12 comma-separated values',
    );
  return [...new Set(values)];
}
function integer(
  q: URLSearchParams,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = q.get(name);
  if (raw === null) return fallback;
  const n = Number(raw);
  if (!raw.trim() || !Number.isInteger(n) || n < min || n > max)
    throw new Error(
      name + ' must be an integer between ' + min + ' and ' + max,
    );
  return n;
}
function parseSettings(q: URLSearchParams): Settings {
  const allowed = [
    'assets',
    'exchanges',
    'interval',
    'lookback',
    'recent',
    'swing',
    'tolerance',
    'patterns',
  ];
  for (const key of q.keys()) {
    if (!allowed.includes(key)) throw new Error('Unknown option: ' + key);
    if (q.getAll(key).length > 1) throw new Error('Repeated option: ' + key);
  }
  const assets = list(q.get('assets') ?? 'BTC,ETH', 'assets').map((a) =>
    a.toUpperCase(),
  );
  if (assets.length > 3) throw new Error('Choose at most three assets');
  for (const a of assets)
    if (!/^[A-Z0-9]{1,15}$/.test(a)) throw new Error('Invalid asset: ' + a);
  const exchanges = list(
    q.get('exchanges') ?? available.join(','),
    'exchanges',
  ).map((e) => {
    if (!isExchange(e) || !available.includes(e))
      throw new Error('Unsupported exchange for this network: ' + e);
    return e;
  });
  const uniqueExchanges = [...new Set(exchanges)];
  const interval = q.get('interval') ?? '1h';
  if (!isInterval(interval))
    throw new Error(
      'interval must be one of ' + Object.keys(INTERVAL_MS).join(', '),
    );
  const lookback = integer(q, 'lookback', 150, 30, 300);
  const recent = integer(q, 'recent', 12, 1, 300);
  if (recent > lookback) throw new Error('recent cannot exceed lookback');
  const swing = integer(q, 'swing', 3, 1, 10);
  const rawTolerance = q.get('tolerance') ?? '0.5';
  const tolerance = Number(rawTolerance);
  if (
    !rawTolerance.trim() ||
    !Number.isFinite(tolerance) ||
    tolerance <= 0 ||
    tolerance > 10
  )
    throw new Error('tolerance must be greater than 0 and no more than 10');
  const selected = q.has('patterns')
    ? list(required(q.get('patterns'), 'Missing patterns'), 'patterns')
    : [...eventNames];
  const selectedPatterns = selected.map((p) => {
    if (!isPattern(p)) throw new Error('Unknown pattern: ' + p);
    return p;
  });
  return {
    assets,
    exchanges: uniqueExchanges,
    interval,
    lookback,
    recent,
    swing,
    tolerance,
    patterns: selectedPatterns,
  };
}

function patterns(bars: Candle[], i: number): PatternName[] {
  const c = required(bars[i], 'Missing candle');
  const found: PatternName[] = [];
  const r = range(c);
  if (r === 0) return found;
  const b = body(c);
  const p = bars[i - 1];
  const q = bars[i - 2];
  const start = bars[i - 5];
  const declining =
    p !== undefined && start !== undefined && p.close < start.close;
  const rising =
    p !== undefined && start !== undefined && p.close > start.close;

  if (b <= r * 0.1) found.push('doji');
  if (
    declining &&
    b > 0 &&
    b <= r * 0.35 &&
    lower(c) >= 2 * b &&
    upper(c) <= r * 0.1
  )
    found.push('hammer');
  if (
    rising &&
    b > 0 &&
    b <= r * 0.35 &&
    upper(c) >= 2 * b &&
    lower(c) <= r * 0.1
  )
    found.push('shooting-star');
  if (p) {
    if (
      bearish(p) &&
      bullish(c) &&
      c.open <= p.close &&
      c.close >= p.open &&
      b > body(p)
    )
      found.push('bullish-engulfing');
    if (
      bullish(p) &&
      bearish(c) &&
      c.open >= p.close &&
      c.close <= p.open &&
      b > body(p)
    )
      found.push('bearish-engulfing');
    if (c.high < p.high && c.low > p.low) found.push('inside-bar');
  }
  if (p && q) {
    const middle = (q.open + q.close) / 2;
    if (
      bearish(q) &&
      body(q) >= range(q) * 0.6 &&
      body(p) <= body(q) * 0.5 &&
      bullish(c) &&
      c.close > middle
    )
      found.push('morning-star');
    if (
      bullish(q) &&
      body(q) >= range(q) * 0.6 &&
      body(p) <= body(q) * 0.5 &&
      bearish(c) &&
      c.close < middle
    )
      found.push('evening-star');

    const trio = [q, p, c];
    if (
      trio.every(
        (x) => bullish(x) && body(x) >= range(x) * 0.6 && body(x) > 0,
      ) &&
      p.close > q.close &&
      c.close > p.close &&
      p.open >= q.open &&
      p.open <= q.close &&
      c.open >= p.open &&
      c.open <= p.close
    )
      found.push('three-white-soldiers');
    if (
      trio.every(
        (x) => bearish(x) && body(x) >= range(x) * 0.6 && body(x) > 0,
      ) &&
      p.close < q.close &&
      c.close < p.close &&
      p.open <= q.open &&
      p.open >= q.close &&
      c.open <= p.open &&
      c.open >= p.close
    )
      found.push('three-black-crows');
  }
  return found;
}

interface Pivot {
  time: number;
  price: number;
  kind: 'high' | 'low';
}

function pivots(bars: Candle[], before: number, swing: number): Pivot[] {
  const result: Pivot[] = [];
  // Confirm a swing only after the following candles have closed.
  for (let i = swing; i + swing < before; i++) {
    const c = required(bars[i], 'Missing candle');
    let high = true;
    let low = true;
    for (let j = i - swing; j <= i + swing; j++) {
      if (j === i) continue;
      const other = required(bars[j], 'Missing candle');
      if (j < i) {
        if (other.high >= c.high) high = false;
        if (other.low <= c.low) low = false;
      } else {
        if (other.high > c.high) high = false;
        if (other.low < c.low) low = false;
      }
    }
    if (high) result.push({ time: c.timestamp, price: c.high, kind: 'high' });
    if (low) result.push({ time: c.timestamp, price: c.low, kind: 'low' });
  }
  return result;
}

function clusters(points: Pivot[], tolerance: number): Pivot[][] {
  const sorted = [...points].sort((a, b) => a.price - b.price);
  const result: Pivot[][] = [];
  for (const point of sorted) {
    const group = result[result.length - 1];
    const first = group?.[0];
    if (
      group &&
      first &&
      ((point.price - first.price) / first.price) * 100 <= tolerance
    )
      group.push(point);
    else result.push([point]);
  }
  return result;
}

function levels(
  bars: Candle[],
  before: number,
  price: number,
  s: Settings,
): Level[] {
  const result: Level[] = clusters(
    pivots(bars, before, s.swing),
    s.tolerance,
  ).map((group) => {
    const level = average(group.map((p) => p.price));
    return {
      kind: level <= price ? 'support' : 'resistance',
      price: level,
      touches: group.length,
      distancePercent: ((level - price) / price) * 100,
      lastTouch: iso(Math.max(...group.map((p) => p.time))),
    };
  });
  const support = result
    .filter((l) => l.kind === 'support')
    .sort((a, b) => b.price - a.price)
    .slice(0, 3);
  const resistance = result
    .filter((l) => l.kind === 'resistance')
    .sort((a, b) => a.price - b.price)
    .slice(0, 3);
  return [...resistance.reverse(), ...support];
}

async function fetchData(s: Settings): Promise<DataSet> {
  const step = INTERVAL_MS[s.interval];
  const end = Math.floor(Date.now() / step) * step;
  const start = end - s.lookback * step;
  const downloads = await Promise.all(
    s.exchanges.flatMap((exchange) =>
      s.assets.map(async (asset) => {
        try {
          const data = await download(
            { exchange, asset, interval: s.interval },
            start,
            end,
          );
          return { ...data, asset };
        } catch (error) {
          return {
            exchange,
            asset,
            candles: [],
            missing: [],
            requests: 0,
            error: errorMessage(error),
          };
        }
      }),
    ),
  );
  return {
    network: testnet ? 'testnet' : 'mainnet',
    interval: s.interval,
    end,
    downloads,
  };
}

function analyse(data: DataSet, s: Settings) {
  if (data.network !== (testnet ? 'testnet' : 'mainnet'))
    throw new Error('Saved data belongs to a different network');
  if (data.interval !== s.interval)
    throw new Error(
      'Saved data uses interval ' +
        data.interval +
        '; set interval to match it',
    );
  const step = INTERVAL_MS[s.interval];
  const detections: Detection[] = [];
  const errors: Array<{ exchange: Exchange; asset: string; message: string }> =
    [];
  const markets = [];
  for (const d of data.downloads) {
    if (!s.exchanges.includes(d.exchange) || !s.assets.includes(d.asset))
      continue;
    if (d.error)
      errors.push({ exchange: d.exchange, asset: d.asset, message: d.error });
    const bars = d.candles.filter(
      (c) =>
        c.timestamp >= data.end - s.lookback * step &&
        c.timestamp + step <= data.end,
    );
    const last = bars[bars.length - 1];
    if (!last) {
      if (!d.error)
        errors.push({
          exchange: d.exchange,
          asset: d.asset,
          message: 'No closed candles returned',
        });
      continue;
    }
    for (let i = 0; i < bars.length; i++) {
      const c = required(bars[i], 'Missing candle');
      if (c.timestamp < data.end - s.recent * step) continue;
      // Multi-candle patterns must not cross a missing interval.
      let first = i;
      while (first > 0 && i - first < 20) {
        const before = required(bars[first - 1], 'Missing candle');
        const current = required(bars[first], 'Missing candle');
        if (current.timestamp - before.timestamp !== step) break;
        first--;
      }
      const segment = bars.slice(first, i + 1);
      const index = segment.length - 1;
      for (const pattern of patterns(segment, index)) {
        const needed = ['doji', 'inside-bar'].includes(pattern)
          ? pattern === 'doji'
            ? 1
            : 2
          : ['hammer', 'shooting-star'].includes(pattern)
            ? 6
            : ['bullish-engulfing', 'bearish-engulfing'].includes(pattern)
              ? 2
              : 3;
        if (segment.length < needed) continue;
        const previous = segment.slice(Math.max(0, index - 20), index);
        const mean =
          previous.length === 20 ? average(previous.map((b) => b.volume)) : 0;
        detections.push({
          time: iso(c.timestamp),
          exchange: d.exchange,
          asset: d.asset,
          symbol: c.symbol,
          interval: s.interval,
          pattern,
          close: c.close,
          volumeRatio: mean > 0 ? c.volume / mean : null,
          level: null,
          otherExchanges: [],
        });
      }
      const previous = segment[index - 1];
      if (previous) {
        // Use only levels confirmed before the current candle.
        const known = clusters(pivots(bars, i, s.swing), s.tolerance).map(
          (group) => average(group.map((p) => p.price)),
        );
        const above = known
          .filter((p) => previous.close <= p && c.close > p)
          .sort((a, b) => b - a)[0];
        const below = known
          .filter((p) => previous.close >= p && c.close < p)
          .sort((a, b) => a - b)[0];
        const history = segment.slice(Math.max(0, index - 20), index);
        const mean =
          history.length === 20 ? average(history.map((b) => b.volume)) : 0;
        for (const [pattern, level] of [
          ['breakout', above],
          ['breakdown', below],
        ] as const) {
          if (level !== undefined)
            detections.push({
              time: iso(c.timestamp),
              exchange: d.exchange,
              asset: d.asset,
              symbol: c.symbol,
              interval: s.interval,
              pattern,
              close: c.close,
              volumeRatio: mean > 0 ? c.volume / mean : null,
              level,
              otherExchanges: [],
            });
        }
      }
    }
    markets.push({
      exchange: d.exchange,
      asset: d.asset,
      symbol: last.symbol,
      lastClosedCandle: iso(last.timestamp),
      close: last.close,
      candles: bars.length,
      missingCandles: Math.max(0, s.lookback - bars.length),
      levels: levels(bars, bars.length, last.close, s),
    });
  }
  for (const exchange of s.exchanges) {
    for (const asset of s.assets) {
      if (
        !data.downloads.some(
          (d) => d.exchange === exchange && d.asset === asset,
        )
      )
        errors.push({
          exchange,
          asset,
          message: 'Market is absent from the saved data',
        });
    }
  }
  for (const d of detections) {
    d.otherExchanges = [
      ...new Set(
        detections
          .filter(
            (o) =>
              o.exchange !== d.exchange &&
              o.asset === d.asset &&
              o.time === d.time &&
              o.pattern === d.pattern,
          )
          .map((o) => o.exchange),
      ),
    ];
  }
  const selected = detections
    .filter((d) => s.patterns.includes(d.pattern))
    .sort(
      (a, b) =>
        b.time.localeCompare(a.time) ||
        a.asset.localeCompare(b.asset) ||
        a.exchange.localeCompare(b.exchange),
    );
  return {
    network: data.network,
    interval: s.interval,
    end: iso(data.end),
    complete:
      errors.length === 0 && markets.every((m) => m.missingCandles === 0),
    markets,
    detections: selected,
    errors,
  };
}
type Report = ReturnType<typeof analyse>;

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new Error('Expected a JSON object');
  return Object.fromEntries(Object.entries(value));
}
function arr(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error('Expected a JSON array');
  return value;
}
function numeric(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value))
    throw new Error('Expected a finite number in saved data');
  return value;
}
function validateCandle(c: Candle): void {
  if (
    c.open <= 0 ||
    c.high <= 0 ||
    c.low <= 0 ||
    c.close <= 0 ||
    c.volume < 0 ||
    c.high < Math.max(c.open, c.close) ||
    c.low > Math.min(c.open, c.close) ||
    c.high < c.low
  )
    throw new Error(
      c.exchange + ' returned an invalid OHLCV candle for ' + c.symbol,
    );
}
function parseData(value: unknown): DataSet {
  const root = record(value);
  const network = root.network;
  const interval = root.interval;
  if (network !== 'mainnet' && network !== 'testnet')
    throw new Error('Invalid saved network');
  if (typeof interval !== 'string' || !isInterval(interval))
    throw new Error('Invalid saved interval');
  const end = numeric(root.end);
  const step = INTERVAL_MS[interval];
  if (end <= 0 || end % step !== 0 || end > Date.now())
    throw new Error('Invalid saved end time');
  const seen = new Set<string>();
  const downloads = arr(root.downloads).map((item) => {
    const d = record(item);
    const { exchange, asset } = d;
    if (typeof exchange !== 'string' || !isExchange(exchange))
      throw new Error('Invalid saved exchange');
    if (typeof asset !== 'string' || !/^[A-Z0-9]{1,15}$/.test(asset))
      throw new Error('Invalid saved asset');
    const key = exchange + ':' + asset;
    if (seen.has(key)) throw new Error('Duplicate saved market: ' + key);
    seen.add(key);
    let previous = 0;
    const candles = arr(d.candles).map((entry): Candle => {
      const c = record(entry);
      if (
        c.exchange !== exchange ||
        c.interval !== interval ||
        typeof c.symbol !== 'string'
      )
        throw new Error('Invalid saved candle for ' + key);
      const timestamp = numeric(c.timestamp);
      if (
        timestamp <= previous ||
        timestamp % step !== 0 ||
        timestamp + step > end
      )
        throw new Error('Invalid or unsorted candle time for ' + key);
      previous = timestamp;
      const result: Candle = {
        exchange,
        symbol: c.symbol,
        interval,
        timestamp,
        open: numeric(c.open),
        high: numeric(c.high),
        low: numeric(c.low),
        close: numeric(c.close),
        volume: numeric(c.volume),
      };
      validateCandle(result);
      return result;
    });
    if (d.error !== undefined && typeof d.error !== 'string')
      throw new Error('Invalid saved error');
    return {
      exchange,
      asset,
      candles,
      missing: arr(d.missing).map(numeric),
      requests: numeric(d.requests),
      ...(typeof d.error === 'string' ? { error: d.error } : {}),
    };
  });
  return { network, interval, end, downloads };
}

async function loadData(path: string): Promise<DataSet> {
  const info = await stat(path);
  if (!info.isFile() || info.size > 20_000_000)
    throw new Error('Input must be a file smaller than 20 MB');
  const value: unknown = JSON.parse(await readFile(path, 'utf8'));
  return parseData(value);
}

function csvCell(value: string | number | null): string {
  if (value === null) return '';
  let text = String(value);
  if (typeof value === 'string' && /^[=+@\-\t\r]/.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}
function render(report: Report, format: string): string {
  if (format === 'json') return JSON.stringify(report, null, 2) + '\n';
  if (format !== 'csv') throw new Error('format must be json or csv');
  const rows: Array<Array<string | number | null>> = [
    [
      'time',
      'network',
      'exchange',
      'asset',
      'symbol',
      'interval',
      'pattern',
      'close',
      'volumeRatio',
      'level',
      'otherExchanges',
    ],
  ];
  for (const d of report.detections)
    rows.push([
      d.time,
      report.network,
      d.exchange,
      d.asset,
      d.symbol,
      d.interval,
      d.pattern,
      d.close,
      d.volumeRatio,
      d.level,
      d.otherExchanges.join(';'),
    ]);
  return rows.map((row) => row.map(csvCell).join(',')).join('\n') + '\n';
}

async function liveData(s: Settings): Promise<DataSet> {
  const data = await fetchData(s);
  for (const d of data.downloads) {
    try {
      for (const c of d.candles) validateCandle(c);
    } catch (error) {
      d.candles = [];
      d.error = errorMessage(error);
    }
  }
  return data;
}

function startServer(port: number): void {
  const cache = new Map<string, { expires: number; value: Promise<Report> }>();
  const server = createServer(async (req, res) => {
    const send = (
      status: number,
      content: string,
      type = 'application/json; charset=utf-8',
    ) => {
      res.writeHead(status, {
        'Content-Type': type,
        'Cache-Control': 'no-store',
      });
      res.end(content);
    };
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      send(405, JSON.stringify({ error: 'Use GET' }));
      return;
    }
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.pathname === '/health') {
        send(200, JSON.stringify({ status: 'ok' }));
        return;
      }
      if (url.pathname !== '/patterns') {
        send(404, JSON.stringify({ error: 'Not found' }));
        return;
      }
      const q = url.searchParams;
      const formats = q.getAll('format');
      const format = formats[0] ?? 'json';
      if (formats.length > 1 || (format !== 'json' && format !== 'csv'))
        throw new Error('format must be json or csv');
      q.delete('format');
      const s = parseSettings(q);
      const key = JSON.stringify(s);
      let entry = cache.get(key);
      if (!entry || entry.expires <= Date.now()) {
        if (cache.size >= 20) {
          const oldest = cache.keys().next().value;
          if (oldest !== undefined) cache.delete(oldest);
        }
        entry = {
          expires: Date.now() + 30_000,
          value: liveData(s).then((data) => analyse(data, s)),
        };
        cache.delete(key);
        cache.set(key, entry);
      }
      let report: Report;
      try {
        report = await entry.value;
      } catch (error) {
        cache.delete(key);
        throw error;
      }
      if (report.errors.length || report.markets.length === 0) {
        if (cache.get(key) === entry) cache.delete(key);
      }
      send(
        report.markets.length ? 200 : 502,
        render(report, format),
        format === 'csv'
          ? 'text/csv; charset=utf-8'
          : 'application/json; charset=utf-8',
      );
    } catch (error) {
      send(400, JSON.stringify({ error: errorMessage(error) }));
    }
  });
  server.listen(port, '127.0.0.1', () =>
    console.error('Listening on http://127.0.0.1:' + port),
  );
}

async function main(): Promise<void> {
  const command = argsMode.positionals[0] ?? 'scan';
  if (argsMode.positionals.length > 1)
    throw new Error('Use one command: scan, monitor or serve');
  if (cli.help) {
    console.log(
      'Usage: node crypto-candlestick-patterns-api.mts [scan|monitor|serve] [options]\n' +
        'Options: --assets BTC,ETH --exchanges hyperliquid,binance --interval 1h\n' +
        '--lookback 150 --recent 12 --swing 3 --tolerance 0.5 --patterns doji,hammer\n' +
        '--format json|csv --out file --save candles.json --input candles.json\n' +
        '--samples 5 --every 60 --port 8793 --testnet',
    );
    return;
  }
  if (!['scan', 'monitor', 'serve'].includes(command))
    throw new Error('Unknown command: ' + command);
  const q = new URLSearchParams();
  for (const name of [
    'assets',
    'exchanges',
    'interval',
    'lookback',
    'recent',
    'swing',
    'tolerance',
    'patterns',
  ] as const) {
    const value = cli[name];
    if (value !== undefined) q.set(name, value);
  }
  const controls = new URLSearchParams();
  for (const name of ['samples', 'every', 'port'] as const) {
    const value = cli[name];
    if (value !== undefined) controls.set(name, value);
  }
  if (command === 'serve') {
    for (const name of [...q.keys()])
      throw new Error('Pass ' + name + ' as an HTTP query parameter');
    if (
      cli.input ||
      cli.save ||
      cli.out ||
      cli.format ||
      cli.samples ||
      cli.every
    )
      throw new Error('serve accepts only --port and --testnet');
    startServer(integer(controls, 'port', 8793, 1, 65535));
    return;
  }
  if (cli.port !== undefined)
    throw new Error('--port is only available for serve');
  if (command === 'monitor' && cli.input)
    throw new Error('--input is only available for scan');
  if (command === 'scan' && (cli.samples || cli.every))
    throw new Error('--samples and --every are only available for monitor');
  const saved = cli.input ? await loadData(cli.input) : undefined;
  if (saved) {
    if (!q.has('interval')) q.set('interval', saved.interval);
    if (!q.has('lookback')) {
      const savedStep = INTERVAL_MS[saved.interval];
      const firstTimes = saved.downloads.flatMap((d) =>
        d.candles.length
          ? [required(d.candles[0], 'Missing candle').timestamp]
          : [],
      );
      if (firstTimes.length) {
        const savedLookback = Math.round(
          (saved.end - Math.min(...firstTimes)) / savedStep,
        );
        q.set('lookback', String(Math.min(300, Math.max(30, savedLookback))));
      }
      if (!q.has('recent'))
        q.set('recent', String(Math.min(12, Number(q.get('lookback') ?? 150))));
    }
    if (!q.has('assets'))
      q.set(
        'assets',
        [...new Set(saved.downloads.map((d) => d.asset))].join(','),
      );
    if (!q.has('exchanges'))
      q.set(
        'exchanges',
        [...new Set(saved.downloads.map((d) => d.exchange))].join(','),
      );
  }
  const s = parseSettings(q);
  const format = cli.format ?? 'json';
  if (format !== 'json' && format !== 'csv')
    throw new Error('format must be json or csv');
  const paths = [cli.input, cli.out, cli.save]
    .filter((p): p is string => p !== undefined)
    .map((p) => resolve(p));
  if (new Set(paths).size !== paths.length)
    throw new Error('Use different files for --input, --out and --save');

  if (command === 'scan') {
    const data = saved ?? (await liveData(s));
    const report = analyse(data, s);
    if (cli.save)
      await writeFile(cli.save, JSON.stringify(data, null, 2) + '\n');
    const content = render(report, format);
    if (cli.out) await writeFile(cli.out, content);
    else process.stdout.write(content);
    if (!report.complete) {
      console.error(
        'Report is incomplete: ' +
          report.errors.length +
          ' errors; missing candles: ' +
          report.markets.reduce((sum, m) => sum + m.missingCandles, 0),
      );
      process.exitCode = report.markets.length ? 2 : 1;
    }
    return;
  }

  const samples = integer(controls, 'samples', 5, 1, 1000);
  const every = integer(controls, 'every', 60, 10, 86400);
  const seen = new Set<string>();
  let columnsWritten = false;
  if (cli.out) await writeFile(cli.out, '', { flag: 'wx' });
  for (let i = 0; i < samples; i++) {
    const data = await liveData(s);
    const report = analyse(data, s);
    if (cli.save)
      await writeFile(cli.save, JSON.stringify(data, null, 2) + '\n');
    const fresh = report.detections.filter((d) => {
      const key = [d.exchange, d.asset, d.interval, d.time, d.pattern].join(
        ':',
      );
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    let content = '';
    if (format === 'csv') {
      const lines = render({ ...report, detections: fresh }, 'csv');
      if (!columnsWritten) content = lines;
      else if (fresh.length) content = lines.slice(lines.indexOf('\n') + 1);
      columnsWritten = true;
    } else {
      content =
        JSON.stringify({
          type: 'scan',
          end: report.end,
          network: report.network,
          complete: report.complete,
          detections: fresh,
          errors: report.errors,
        }) + '\n';
    }
    if (cli.out) await appendFile(cli.out, content);
    else process.stdout.write(content);
    if (!report.markets.length) process.exitCode = 1;
    else if (!report.complete && process.exitCode !== 1) process.exitCode = 2;
    if (i + 1 < samples) await sleep(every * 1000);
  }
}

main().catch((error: unknown) => {
  console.error(errorMessage(error));
  process.exitCode = 1;
});
