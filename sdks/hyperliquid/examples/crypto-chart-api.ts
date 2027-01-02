import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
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

const { values: cli, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    asset: { type: 'string' },
    assets: { type: 'string' },
    exchanges: { type: 'string' },
    interval: { type: 'string' },
    lookback: { type: 'string' },
    period: { type: 'string' },
    type: { type: 'string' },
    scale: { type: 'string' },
    theme: { type: 'string' },
    input: { type: 'string' },
    out: { type: 'string' },
    format: { type: 'string' },
    port: { type: 'string' },
    testnet: { type: 'boolean' },
    help: { type: 'boolean' },
  },
}) as unknown as {
  values: Record<string, string | boolean | undefined> & {
    testnet?: boolean;
    input?: string;
    out?: string;
    format?: string;
    port?: string;
    help?: boolean;
  };
  positionals: string[];
};
const testnet = cli.testnet ?? false;
const available: Exchange[] = testnet
  ? ['hyperliquid']
  : Object.keys(PAGE_SIZE).filter((e): e is Exchange =>
      Object.hasOwn(PAGE_SIZE, e),
    );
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

const quotes: Record<Exchange, string> = {
  hyperliquid: 'USDC',
  binance: 'USDT',
  bybit: 'USDT',
  okx: 'USDT',
  bitget: 'USDT',
  kucoin: 'USDT',
  gateio: 'USDT',
  coinbase: 'USD',
  kraken: 'USD',
  htx: 'USDT',
};

class InputError extends Error {}

function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new InputError('Expected a JSON object');
  }
  return value as Record<string, unknown>;
}

function choices(value: unknown, name: string, fallback: string[]): string[] {
  if (value === undefined) return fallback;
  const raw = typeof value === 'string' ? value.split(',') : value;
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new InputError(name + ' must be a non-empty list');
  }
  const result = raw.map((item: unknown) => {
    if (typeof item !== 'string' || !item.trim()) {
      throw new InputError(name + ' must contain non-empty strings');
    }
    return item.trim();
  });
  return [...new Set(result)];
}

function numberOption(
  value: unknown,
  name: string,
  fallback: number,
  min: number,
  max: number,
  integer = false,
): number {
  if (value === undefined) return fallback;
  const n =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim() !== ''
        ? Number(value)
        : NaN;
  if (
    !Number.isFinite(n) ||
    n < min ||
    n > max ||
    (integer && !Number.isInteger(n))
  ) {
    throw new InputError(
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

const environment = testnet ? 'hyperliquid-testnet' : 'mainnet';
function validateCandle(
  value: unknown,
  exchange: Exchange,
  interval: Interval,
): Candle {
  const c = object(value);
  const nums = ['timestamp', 'open', 'high', 'low', 'close', 'volume'] as const;
  for (const key of nums) {
    if (typeof c[key] !== 'number' || !Number.isFinite(c[key])) {
      throw new InputError('Invalid candle ' + key);
    }
  }
  const item = c as unknown as Candle;
  if (
    item.exchange !== exchange ||
    item.interval !== interval ||
    typeof item.symbol !== 'string' ||
    !Number.isSafeInteger(item.timestamp) ||
    item.timestamp < 0 ||
    item.timestamp % INTERVAL_MS[interval] !== 0
  ) {
    throw new InputError('Invalid candle identity or timestamp');
  }
  if (
    item.open <= 0 ||
    item.high <= 0 ||
    item.low <= 0 ||
    item.close <= 0 ||
    item.volume < 0 ||
    item.high < Math.max(item.open, item.close, item.low) ||
    item.low > Math.min(item.open, item.close)
  ) {
    throw new InputError('Invalid OHLCV candle');
  }
  return {
    exchange,
    symbol: item.symbol,
    interval,
    timestamp: item.timestamp,
    open: item.open,
    high: item.high,
    low: item.low,
    close: item.close,
    volume: item.volume,
  };
}

type ChartType = 'candle' | 'line' | 'heikin' | 'compare';
type Theme = 'light' | 'dark';

interface Query {
  assets: string[];
  exchanges: Exchange[];
  interval: Interval;
  lookback: number;
  period: number;
  type: ChartType;
  scale: 'linear' | 'log';
  theme: Theme;
}

const queryKeys = [
  'assets',
  'asset',
  'exchanges',
  'interval',
  'lookback',
  'period',
  'type',
  'scale',
  'theme',
];

function choose<T extends string>(
  value: unknown,
  name: string,
  allowed: readonly T[],
  fallback: T,
): T {
  if (value === undefined) return fallback;
  const found = allowed.find((item) => item === value);
  if (found === undefined)
    throw new InputError(name + ' must be one of ' + allowed.join(', '));
  return found;
}

function parseAssets(value: unknown): string[] {
  const assets = choices(value, 'assets', ['BTC']).map((a) => a.toUpperCase());
  if (assets.length > 4 || assets.some((a) => !/^[A-Z0-9]{1,15}$/.test(a)))
    throw new InputError(
      'Use between one and four asset symbols, such as BTC,ETH',
    );
  return [...new Set(assets)];
}

function parseQuery(input: Record<string, unknown>): Query {
  if (input.asset !== undefined && input.assets !== undefined)
    throw new InputError('Use either asset or assets, not both');
  const assets = parseAssets(input.assets ?? input.asset);
  let exchanges: Exchange[];
  if (input.exchanges === 'all') exchanges = [...available];
  else {
    exchanges = choices(input.exchanges, 'exchanges', available).map((name) => {
      if (!isExchange(name) || !available.includes(name))
        throw new InputError('Unsupported exchange: ' + name);
      return name;
    });
  }
  if (assets.length * exchanges.length > 40)
    throw new InputError(
      'Select no more than 40 asset and exchange combinations',
    );
  const interval = choose<Interval>(
    input.interval,
    'interval',
    Object.keys(INTERVAL_MS).filter(isInterval),
    '1h',
  );
  return {
    assets,
    exchanges,
    interval,
    lookback: numberOption(input.lookback, 'lookback', 48, 2, 300, true),
    period: numberOption(input.period, 'period', 20, 2, 100, true),
    type: choose<ChartType>(
      input.type,
      'type',
      ['candle', 'line', 'heikin', 'compare'],
      'candle',
    ),
    scale: choose(input.scale, 'scale', ['linear', 'log'] as const, 'linear'),
    theme: choose(input.theme, 'theme', ['light', 'dark'] as const, 'light'),
  };
}

interface Point {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  sma?: number;
  upper?: number;
  lower?: number;
}

// #region transform
function toHeikinAshi(candles: Candle[]): Candle[] {
  const result: Candle[] = [];
  let previous: Candle | undefined;
  for (const c of candles) {
    if (
      previous &&
      c.timestamp - previous.timestamp !== INTERVAL_MS[c.interval]
    )
      previous = undefined;
    const close = (c.open + c.high + c.low + c.close) / 4;
    const open = previous
      ? (previous.open + previous.close) / 2
      : (c.open + c.close) / 2;
    const transformed = {
      ...c,
      open,
      high: Math.max(c.high, open, close),
      low: Math.min(c.low, open, close),
      close,
    };
    result.push(transformed);
    previous = transformed;
  }
  return result;
}

function calculatePoints(
  candles: Candle[],
  period: number,
  heikin: boolean,
): Point[] {
  const values = heikin ? toHeikinAshi(candles) : candles;
  let window: Candle[] = [];
  return values.map((c, i) => {
    const previous = values[i - 1];
    if (
      previous &&
      c.timestamp - previous.timestamp !== INTERVAL_MS[c.interval]
    )
      window = [];
    window.push(c);
    if (window.length > period) window.shift();
    const point: Point = {
      timestamp: c.timestamp,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume: c.volume,
    };
    if (window.length === period) {
      const sma = window.reduce((sum, item) => sum + item.close, 0) / period;
      const deviation = Math.sqrt(
        window.reduce((sum, item) => sum + (item.close - sma) ** 2, 0) / period,
      );
      point.sma = sma;
      point.upper = sma + 2 * deviation;
      point.lower = sma - 2 * deviation;
    }
    return point;
  });
}
// #endregion transform

interface ChartSeries extends Download {
  asset: string;
  quote: string;
  points: Point[];
  summary?: {
    firstOpen: number;
    lastClose: number;
    high: number;
    low: number;
    volume: number;
    changePercent: number;
  };
}

interface ChartData {
  asset: string;
  series: Download;
}

interface Dataset {
  kind: 'crypto-chart';
  version: 1;
  environment: string;
  assets: string[];
  interval: Interval;
  start: number;
  end: number;
  period: number;
  data: ChartData[];
}

async function collect(q: Query): Promise<Dataset> {
  const step = INTERVAL_MS[q.interval];
  const end = Math.floor(Date.now() / step) * step;
  const start = end - q.lookback * step;
  const tasks: { asset: string; exchange: Exchange }[] = [];
  for (const asset of q.assets)
    for (const exchange of q.exchanges) tasks.push({ asset, exchange });
  const data: ChartData[] = new Array<ChartData>(tasks.length);
  let next = 0;
  async function worker(): Promise<void> {
    while (next < tasks.length) {
      const index = next++;
      const task = tasks[index];
      if (!task) break;
      const series = await download(
        { exchange: task.exchange, asset: task.asset, interval: q.interval },
        start - (q.period - 1) * step,
        end,
      );
      data[index] = { asset: task.asset, series };
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(6, tasks.length) }, () => worker()),
  );
  return {
    kind: 'crypto-chart',
    version: 1,
    environment,
    assets: q.assets,
    interval: q.interval,
    start,
    end,
    period: q.period,
    data,
  };
}

function buildChart(data: Dataset, q: Query) {
  const series: ChartSeries[] = data.data.map(({ asset, series: source }) => {
    const visible = source.candles.filter(
      (c) => c.timestamp >= data.start && c.timestamp < data.end,
    );
    const points = calculatePoints(
      source.candles,
      data.period,
      q.type === 'heikin',
    ).filter((p) => p.timestamp >= data.start && p.timestamp < data.end);
    const item: ChartSeries = {
      ...source,
      asset,
      quote: quotes[source.exchange],
      candles: visible,
      missing: source.missing.filter((t) => t >= data.start && t < data.end),
      points,
    };
    const first = visible[0];
    const last = visible[visible.length - 1];
    if (first && last) {
      item.summary = {
        firstOpen: first.open,
        lastClose: last.close,
        high: Math.max(...visible.map((c) => c.high)),
        low: Math.min(...visible.map((c) => c.low)),
        volume: visible.reduce((sum, c) => sum + c.volume, 0),
        changePercent: (last.close / first.open - 1) * 100,
      };
    }
    return item;
  });
  return {
    environment: data.environment,
    assets: data.assets,
    interval: data.interval,
    start: data.start,
    end: data.end,
    period: data.period,
    type: q.type,
    scale: q.scale,
    complete: series.every(
      (s) => !s.error && s.missing.length === 0 && s.candles.length > 0,
    ),
    series,
  };
}
type Chart = ReturnType<typeof buildChart>;

function escapeHtml(value: unknown): string {
  return String(value).replace(
    /[&<>"']/g,
    (c) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      })[c] ?? c,
  );
}

function fmt(n: number): string {
  if (n === 0) return '0';
  const abs = Math.abs(n);
  if (abs >= 1_000_000 || abs < 0.0001) return n.toExponential(2);
  if (abs >= 1000)
    return n.toLocaleString('en-GB', { maximumFractionDigits: 2 });
  return Number(n.toPrecision(6)).toString();
}

function timeLabel(t: number): string {
  return new Date(t).toISOString().slice(5, 16).replace('T', ' ');
}

function palette(theme: Theme) {
  return theme === 'dark'
    ? {
        bg: '#111827',
        fg: '#f3f4f6',
        muted: '#cbd5e1',
        grid: '#374151',
        up: '#34d399',
        down: '#fb7185',
        sma: '#fbbf24',
        band: '#60a5fa',
      }
    : {
        bg: '#ffffff',
        fg: '#111827',
        muted: '#475569',
        grid: '#e2e8f0',
        up: '#047857',
        down: '#be123c',
        sma: '#b45309',
        band: '#2563eb',
      };
}

function label(s: ChartSeries): string {
  return s.asset + ' | ' + s.exchange + ' | ' + s.quote;
}

function linePath(
  points: Point[],
  value: (p: Point) => number | undefined,
  x: (t: number) => number,
  y: (v: number) => number,
  step: number,
): string {
  let path = '';
  let previous: number | undefined;
  for (const p of points) {
    const v = value(p);
    if (v === undefined) {
      previous = undefined;
      continue;
    }
    const joined = previous !== undefined && p.timestamp - previous === step;
    path +=
      (joined ? ' L ' : ' M ') +
      x(p.timestamp).toFixed(2) +
      ' ' +
      y(v).toFixed(2);
    previous = p.timestamp;
  }
  return path.trim();
}

// #region render
function renderPrice(chart: Chart, s: ChartSeries, theme: Theme): string {
  const p = palette(theme);
  const width = 1000;
  const height = 390;
  const left = 100;
  const right = 970;
  const top = 66;
  const bottom = 270;
  const step = INTERVAL_MS[chart.interval];
  const count = (chart.end - chart.start) / step;
  const slot = (right - left) / count;
  const x = (t: number) => left + ((t - chart.start) / step + 0.5) * slot;
  let body = '';
  const title =
    label(s) +
    ' | ' +
    chart.interval +
    ' | ' +
    (chart.type === 'heikin'
      ? 'Heikin Ashi'
      : chart.type === 'line'
        ? 'Line'
        : 'Candlesticks');
  if (s.points.length === 0) {
    body +=
      '<text x="100" y="150" fill="' + p.fg + '">No candles available</text>';
  } else {
    const values = s.points.flatMap((c) => [
      c.high,
      c.low,
      ...(c.upper !== undefined ? [c.upper] : []),
      ...(c.lower !== undefined && c.lower > 0 ? [c.lower] : []),
    ]);
    let min = Math.min(...values);
    let max = Math.max(...values);
    const log = chart.scale === 'log';
    if (log) {
      min = Math.log(min);
      max = Math.log(max);
    }
    const pad = (max - min) * 0.05 || (log ? 0.001 : max * 0.001);
    min -= pad;
    max += pad;
    if (!log) min = Math.max(0, min);
    const y = (v: number) => {
      const transformed = log ? Math.log(Math.max(v, Number.MIN_VALUE)) : v;
      const ratio = (transformed - min) / (max - min);
      return bottom - Math.max(0, Math.min(1, ratio)) * (bottom - top);
    };
    for (let i = 0; i <= 4; i++) {
      const raw = min + ((max - min) * i) / 4;
      const v = log ? Math.exp(raw) : raw;
      const yy = y(v).toFixed(2);
      body +=
        '<line x1="' +
        left +
        '" x2="' +
        right +
        '" y1="' +
        yy +
        '" y2="' +
        yy +
        '" stroke="' +
        p.grid +
        '"/>' +
        '<text x="' +
        (left - 8) +
        '" y="' +
        yy +
        '" text-anchor="end" fill="' +
        p.muted +
        '">' +
        fmt(v) +
        '</text>';
    }
    for (const field of ['upper', 'lower', 'sma'] as const) {
      const path = linePath(s.points, (c) => c[field], x, y, step);
      body +=
        '<path d="' +
        path +
        '" fill="none" stroke="' +
        (field === 'sma' ? p.sma : p.band) +
        '" stroke-width="1.5"' +
        (field === 'sma' ? '' : ' stroke-dasharray="4 3"') +
        '/>';
    }
    const maxVolume = Math.max(...s.points.map((c) => c.volume), 0);
    const bar = Math.max(1, Math.min(18, slot * 0.7));
    for (const c of s.points) {
      const colour = c.close >= c.open ? p.up : p.down;
      const cx = x(c.timestamp);
      const tooltip =
        '<title>' +
        escapeHtml(
          new Date(c.timestamp).toISOString() +
            ' O ' +
            fmt(c.open) +
            ' H ' +
            fmt(c.high) +
            ' L ' +
            fmt(c.low) +
            ' C ' +
            fmt(c.close) +
            ' V ' +
            fmt(c.volume),
        ) +
        '</title>';
      if (chart.type !== 'line') {
        const y1 = y(c.open);
        const y2 = y(c.close);
        body +=
          '<g>' +
          tooltip +
          '<line x1="' +
          cx.toFixed(2) +
          '" x2="' +
          cx.toFixed(2) +
          '" y1="' +
          y(c.high).toFixed(2) +
          '" y2="' +
          y(c.low).toFixed(2) +
          '" stroke="' +
          colour +
          '"/>' +
          '<rect x="' +
          (cx - bar / 2).toFixed(2) +
          '" y="' +
          Math.min(y1, y2).toFixed(2) +
          '" width="' +
          bar.toFixed(2) +
          '" height="' +
          Math.max(1, Math.abs(y1 - y2)).toFixed(2) +
          '" fill="' +
          colour +
          '"/></g>';
      } else {
        body +=
          '<circle cx="' +
          cx.toFixed(2) +
          '" cy="' +
          y(c.close).toFixed(2) +
          '" r="' +
          (count > 100 ? 1.5 : 2.5) +
          '" fill="' +
          p.fg +
          '">' +
          tooltip +
          '</circle>';
      }
      const vh = maxVolume > 0 ? (c.volume / maxVolume) * 60 : 0;
      body +=
        '<rect x="' +
        (cx - bar / 2).toFixed(2) +
        '" y="' +
        (350 - vh).toFixed(2) +
        '" width="' +
        bar.toFixed(2) +
        '" height="' +
        vh.toFixed(2) +
        '" fill="' +
        colour +
        '" opacity="0.65"/>';
    }
    if (chart.type === 'line') {
      body +=
        '<path d="' +
        linePath(s.points, (c) => c.close, x, y, step) +
        '" fill="none" stroke="' +
        p.fg +
        '" stroke-width="2"/>';
    }
    body +=
      '<text x="' +
      (left - 8) +
      '" y="310" text-anchor="end" fill="' +
      p.muted +
      '">Volume</text>';
    for (let i = 0; i <= 3; i++) {
      const t = chart.start + ((chart.end - chart.start) * i) / 3;
      const xx = left + ((right - left) * i) / 3;
      body +=
        '<text x="' +
        xx +
        '" y="375" text-anchor="' +
        (i === 0 ? 'start' : i === 3 ? 'end' : 'middle') +
        '" fill="' +
        p.muted +
        '">' +
        timeLabel(t) +
        '</text>';
    }
  }
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' +
    width +
    ' ' +
    height +
    '" width="' +
    width +
    '" height="' +
    height +
    '" role="img" aria-label="' +
    escapeHtml(title) +
    '" font-family="Arial, sans-serif" font-size="12">' +
    '<title>' +
    escapeHtml(title) +
    '</title>' +
    '<rect width="100%" height="100%" fill="' +
    p.bg +
    '"/>' +
    '<text x="20" y="28" font-size="20" font-weight="bold" fill="' +
    p.fg +
    '">' +
    escapeHtml(title) +
    '</text>' +
    '<text x="20" y="50" fill="' +
    p.sma +
    '">SMA ' +
    chart.period +
    '</text>' +
    '<text x="110" y="50" fill="' +
    p.band +
    '">Bollinger Bands (2 standard deviations)</text>' +
    '<text x="970" y="50" text-anchor="end" fill="' +
    p.muted +
    '">' +
    escapeHtml(chart.scale + ' scale | UTC | ' + chart.environment) +
    '</text>' +
    body +
    '</svg>'
  );
}

function renderComparison(chart: Chart, theme: Theme): string {
  const p = palette(theme);
  const dark = theme === 'dark';
  const colours = dark
    ? [
        '#60a5fa',
        '#fbbf24',
        '#f472b6',
        '#34d399',
        '#a78bfa',
        '#fb923c',
        '#22d3ee',
        '#f87171',
      ]
    : [
        '#1d4ed8',
        '#b45309',
        '#be185d',
        '#047857',
        '#7c3aed',
        '#c2410c',
        '#0e7490',
        '#b91c1c',
      ];
  const step = INTERVAL_MS[chart.interval];
  const series = chart.series.filter((s) => s.candles.length > 0);
  // Use one common starting candle so every line begins at the same time.
  const maps = series.map(
    (s) => new Map(s.candles.map((c) => [c.timestamp, c])),
  );
  let baseline: number | undefined;
  for (let t = chart.start; t < chart.end; t += step) {
    if (maps.length > 0 && maps.every((m) => m.has(t))) {
      baseline = t;
      break;
    }
  }
  const base = baseline;
  const lines =
    base === undefined
      ? []
      : series.map((s) => {
          const initial = s.candles.find((c) => c.timestamp === base);
          if (!initial) return [];
          return s.points
            .filter((c) => c.timestamp >= base)
            .map((c) => ({
              ...c,
              close: (c.close / initial.open - 1) * 100,
            }));
        });
  const values = lines.flatMap((line) => line.map((c) => c.close));
  let min = Math.min(0, ...values);
  let max = Math.max(0, ...values);
  const pad = (max - min) * 0.05 || 0.1;
  min -= pad;
  max += pad;
  const legendRows = Math.ceil(chart.series.length / 4);
  const height = 410 + legendRows * 24;
  const x = (t: number) =>
    100 + ((t - chart.start + step / 2) / (chart.end - chart.start)) * 870;
  const y = (v: number) => 350 - ((v - min) / (max - min)) * 280;
  let body = '';
  for (let i = 0; i <= 4; i++) {
    const v = min + ((max - min) * i) / 4;
    body +=
      '<line x1="100" x2="970" y1="' +
      y(v).toFixed(2) +
      '" y2="' +
      y(v).toFixed(2) +
      '" stroke="' +
      p.grid +
      '"/><text x="92" y="' +
      y(v).toFixed(2) +
      '" text-anchor="end" fill="' +
      p.muted +
      '">' +
      v.toFixed(2) +
      '%</text>';
  }
  lines.forEach((line, i) => {
    const s = series[i];
    if (!s) return;
    const colourIndex = chart.series.indexOf(s);
    const colour = colours[colourIndex % colours.length];
    const dash = ['', '8 3', '2 3', '10 3 2 3', '4 4'][
      Math.floor(colourIndex / colours.length) % 5
    ];
    body +=
      '<path d="' +
      linePath(line, (c) => c.close, x, y, step) +
      '" fill="none" stroke="' +
      colour +
      '" stroke-width="2"' +
      (dash ? ' stroke-dasharray="' + dash + '"' : '') +
      '><title>' +
      escapeHtml(label(s)) +
      '</title></path>';
  });
  if (base === undefined)
    body +=
      '<text x="100" y="160" fill="' +
      p.fg +
      '">No shared starting candle available</text>';
  for (let i = 0; i <= 3; i++) {
    const t = chart.start + ((chart.end - chart.start) * i) / 3;
    body +=
      '<text x="' +
      (100 + (870 * i) / 3) +
      '" y="375" text-anchor="' +
      (i === 0 ? 'start' : i === 3 ? 'end' : 'middle') +
      '" fill="' +
      p.muted +
      '">' +
      timeLabel(t) +
      '</text>';
  }
  chart.series.forEach((s, i) => {
    const colour = colours[i % colours.length];
    const dash = ['', '8 3', '2 3', '10 3 2 3', '4 4'][
      Math.floor(i / colours.length) % 5
    ];
    const xx = 25 + (i % 4) * 245;
    const yy = 410 + Math.floor(i / 4) * 24;
    body +=
      '<line x1="' +
      xx +
      '" x2="' +
      (xx + 25) +
      '" y1="' +
      (yy - 4) +
      '" y2="' +
      (yy - 4) +
      '" stroke="' +
      colour +
      '" stroke-width="2"' +
      (dash ? ' stroke-dasharray="' + dash + '"' : '') +
      '/>' +
      '<text x="' +
      (xx + 32) +
      '" y="' +
      yy +
      '" fill="' +
      p.fg +
      '">' +
      escapeHtml(label(s) + (s.candles.length ? '' : ' (no data)')) +
      '</text>';
  });
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 ' +
    height +
    '" width="1000" height="' +
    height +
    '" role="img" aria-label="Crypto percentage change comparison" font-family="Arial, sans-serif" font-size="12">' +
    '<title>Crypto percentage change comparison</title>' +
    '<rect width="100%" height="100%" fill="' +
    p.bg +
    '"/>' +
    '<text x="20" y="28" font-size="20" font-weight="bold" fill="' +
    p.fg +
    '">Crypto percentage change comparison</text>' +
    '<text x="20" y="50" fill="' +
    p.muted +
    '">' +
    escapeHtml(
      chart.interval +
        ' | UTC | ' +
        chart.environment +
        (base === undefined
          ? ''
          : ' | Baseline ' + new Date(base).toISOString()),
    ) +
    '</text>' +
    body +
    '</svg>'
  );
}

function renderSvg(chart: Chart, theme: Theme): string {
  if (chart.type === 'compare') return renderComparison(chart, theme);
  const charts = chart.series.map((s) => renderPrice(chart, s, theme));
  if (charts.length === 1 && charts[0]) return charts[0];
  const height = Math.max(1, charts.length) * 400;
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 ' +
    height +
    '" width="1000" height="' +
    height +
    '" role="img" aria-label="Crypto charts">' +
    '<title>Crypto charts</title><rect width="100%" height="100%" fill="' +
    palette(theme).bg +
    '"/>' +
    charts
      .map((svg, i) => svg.replace('<svg ', '<svg y="' + i * 400 + '" '))
      .join('') +
    '</svg>'
  );
}
// #endregion render

function csvCell(value: unknown): string {
  if (value === undefined || value === null) return '';
  let text = String(value);
  if (typeof value === 'string' && /^[=+@\-\t\r]/.test(text)) text = "'" + text;
  return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}

function csv(chart: Chart): string {
  const rows: unknown[][] = [
    [
      'time_utc',
      'exchange',
      'asset',
      'symbol',
      'quote',
      'interval',
      'open',
      'high',
      'low',
      'close',
      'volume',
      'sma',
      'bollinger_upper',
      'bollinger_lower',
    ],
  ];
  for (const s of chart.series) {
    const byTime = new Map(s.points.map((p) => [p.timestamp, p]));
    for (const c of s.candles) {
      const p = byTime.get(c.timestamp);
      rows.push([
        new Date(c.timestamp).toISOString(),
        s.exchange,
        s.asset,
        c.symbol,
        s.quote,
        c.interval,
        c.open,
        c.high,
        c.low,
        c.close,
        c.volume,
        p?.sma,
        p?.upper,
        p?.lower,
      ]);
    }
  }
  return rows.map((row) => row.map(csvCell).join(',')).join('\n') + '\n';
}

function renderHtml(chart: Chart, q: Query, live = false): string {
  const p = palette(q.theme);
  const options = (items: string[], selected: string) =>
    items
      .map(
        (item) =>
          '<option value="' +
          escapeHtml(item) +
          '"' +
          (item === selected ? ' selected' : '') +
          '>' +
          escapeHtml(item) +
          '</option>',
      )
      .join('');
  let controls = '';
  if (live) {
    const params = new URLSearchParams({
      assets: q.assets.join(','),
      exchanges: q.exchanges.join(','),
      interval: q.interval,
      lookback: String(q.lookback),
      period: String(q.period),
      type: q.type,
      scale: q.scale,
      theme: q.theme,
    });
    controls =
      '<form action="/" method="get">' +
      '<label>Assets <input name="assets" value="' +
      escapeHtml(q.assets.join(',')) +
      '"></label>' +
      '<label>Exchanges <input name="exchanges" value="' +
      escapeHtml(q.exchanges.join(',')) +
      '"></label>' +
      '<label>Chart <select name="type">' +
      options(['candle', 'line', 'heikin', 'compare'], q.type) +
      '</select></label>' +
      '<label>Interval <select name="interval">' +
      options(Object.keys(INTERVAL_MS), q.interval) +
      '</select></label>' +
      '<label>Candles <input type="number" name="lookback" min="2" max="300" value="' +
      q.lookback +
      '"></label>' +
      '<label>Indicator period <input type="number" name="period" min="2" max="100" value="' +
      q.period +
      '"></label>' +
      '<label>Scale <select name="scale">' +
      options(['linear', 'log'], q.scale) +
      '</select></label>' +
      '<label>Theme <select name="theme">' +
      options(['light', 'dark'], q.theme) +
      '</select></label>' +
      '<button type="submit">Show chart</button></form><nav>' +
      ['svg', 'csv', 'json']
        .map(
          (format) =>
            '<a href="' +
            escapeHtml('/v1/chart.' + format + '?' + params.toString()) +
            '">' +
            format.toUpperCase() +
            '</a>',
        )
        .join(' ') +
      '</nav>';
  }
  const rows = chart.series
    .map((s) => {
      const status = s.error
        ? 'Error: ' + s.error
        : s.missing.length
          ? s.missing.length + ' missing candles'
          : 'Complete';
      return (
        '<tr><td>' +
        escapeHtml(s.asset) +
        '</td><td>' +
        escapeHtml(s.exchange) +
        '</td><td>' +
        escapeHtml(s.quote) +
        '</td><td>' +
        (s.summary ? fmt(s.summary.lastClose) : '') +
        '</td><td>' +
        (s.summary ? s.summary.changePercent.toFixed(2) + '%' : '') +
        '</td><td>' +
        s.candles.length +
        '</td><td>' +
        escapeHtml(status) +
        '</td></tr>'
      );
    })
    .join('');
  return (
    '<!doctype html><html lang="en-GB"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    (live ? '<meta http-equiv="refresh" content="60">' : '') +
    '<title>Crypto charts | ' +
    escapeHtml(chart.assets.join(', ')) +
    '</title><style>' +
    'body{margin:0;background:' +
    p.bg +
    ';color:' +
    p.fg +
    ';font-family:Arial,sans-serif}' +
    'main{max-width:1100px;margin:auto;padding:20px}svg{display:block;width:100%;height:auto}' +
    'form,nav{display:flex;flex-wrap:wrap;gap:12px;margin:16px 0}' +
    'label{display:flex;flex-direction:column;gap:4px}input,select,button{font:inherit;padding:6px}' +
    'a{color:' +
    p.band +
    '}table{border-collapse:collapse;width:100%;margin-top:20px}' +
    'th,td{text-align:left;padding:8px;border-bottom:1px solid ' +
    p.grid +
    '}' +
    '.table{overflow-x:auto}</style></head><body><main><h1>Crypto charts</h1>' +
    '<p>' +
    escapeHtml(
      new Date(chart.start).toISOString() +
        ' to ' +
        new Date(chart.end).toISOString(),
    ) +
    '. Completed candles only. Environment: ' +
    escapeHtml(chart.environment) +
    '.</p>' +
    controls +
    renderSvg(chart, q.theme) +
    '<div class="table"><table><thead><tr><th>Asset</th><th>Exchange</th><th>Quote</th>' +
    '<th>Last close</th><th>Change</th><th>Candles</th><th>Status</th></tr></thead><tbody>' +
    rows +
    '</tbody></table></div></main></body></html>\n'
  );
}

async function readDataset(file: string): Promise<Dataset> {
  const info = await stat(file);
  if (info.size > 20_000_000) throw new InputError('Dataset is too large');
  const raw = object(JSON.parse(await readFile(file, 'utf8')) as unknown);
  if (raw.kind !== 'crypto-chart' || raw.version !== 1)
    throw new InputError('Not a crypto chart dataset');
  if (raw.environment !== environment)
    throw new InputError('Dataset environment does not match; check --testnet');
  if (typeof raw.interval !== 'string' || !isInterval(raw.interval))
    throw new InputError('Invalid dataset interval');
  const interval = raw.interval;
  const step = INTERVAL_MS[interval];
  const assets = parseAssets(raw.assets);
  const period = numberOption(raw.period, 'period', 0, 2, 100, true);
  const { start, end } = raw;
  if (
    typeof start !== 'number' ||
    typeof end !== 'number' ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start % step !== 0 ||
    end % step !== 0 ||
    end <= start ||
    (end - start) / step > 300 ||
    start - (period - 1) * step < 0
  )
    throw new InputError('Invalid dataset time range');
  if (!Array.isArray(raw.data) || raw.data.length === 0 || raw.data.length > 40)
    throw new InputError('Invalid dataset series');
  const seen = new Set<string>();
  const data: ChartData[] = raw.data.map((value: unknown) => {
    const item = object(value);
    const s = object(item.series);
    if (
      typeof item.asset !== 'string' ||
      !assets.includes(item.asset) ||
      typeof s.exchange !== 'string' ||
      !isExchange(s.exchange) ||
      !available.includes(s.exchange)
    )
      throw new InputError('Invalid dataset asset or exchange');
    const exchange = s.exchange;
    const key = item.asset + ':' + exchange;
    if (seen.has(key)) throw new InputError('Duplicate dataset series');
    seen.add(key);
    const first = start - (period - 1) * step;
    if (!Array.isArray(s.candles) || s.candles.length > 400)
      throw new InputError('Invalid dataset candles');
    const candles = s.candles.map((c: unknown) =>
      validateCandle(c, exchange, interval),
    );
    let previous = -1;
    for (const c of candles) {
      if (c.timestamp < first || c.timestamp >= end || c.timestamp <= previous)
        throw new InputError('Invalid dataset candle order or time');
      previous = c.timestamp;
    }
    const present = new Set(candles.map((c) => c.timestamp));
    const missing: number[] = [];
    for (let t = first; t < end; t += step)
      if (!present.has(t)) missing.push(t);
    return {
      asset: item.asset,
      series: {
        exchange,
        candles,
        missing,
        requests: 0,
        ...(typeof s.error === 'string' ? { error: s.error } : {}),
      },
    };
  });
  return {
    kind: 'crypto-chart',
    version: 1,
    environment,
    assets,
    interval,
    start,
    end,
    period,
    data,
  };
}

const formats = ['html', 'svg', 'json', 'csv'] as const;
type Format = (typeof formats)[number];

function output(chart: Chart, q: Query, format: Format): string {
  switch (format) {
    case 'html':
      return renderHtml(chart, q);
    case 'svg':
      return renderSvg(chart, q.theme) + '\n';
    case 'csv':
      return csv(chart);
    case 'json':
      return JSON.stringify(chart, null, 2) + '\n';
  }
}

async function serve(): Promise<void> {
  const port = numberOption(cli.port, 'port', 8787, 0, 65535, true);
  const defaults: Record<string, unknown> = {};
  for (const key of [...queryKeys])
    if (cli[key] !== undefined) defaults[key] = cli[key];
  parseQuery(defaults);
  if (cli.input)
    throw new InputError(
      'The server reads live data; use chart --input to render saved data',
    );
  const cache = new Map<string, { expires: number; value: Dataset }>();
  const pending = new Map<string, Promise<Dataset>>();

  async function getData(q: Query): Promise<Dataset> {
    const step = INTERVAL_MS[q.interval];
    const key = JSON.stringify([
      q.assets,
      q.exchanges,
      q.interval,
      q.lookback,
      q.period,
      Math.floor(Date.now() / step),
    ]);
    const cached = cache.get(key);
    if (cached && cached.expires > Date.now()) return cached.value;
    const active = pending.get(key);
    if (active) return active;
    if (pending.size >= 4)
      throw new BusyError('Too many concurrent chart requests');
    const task = collect(q);
    pending.set(key, task);
    try {
      const value = await task;
      cache.delete(key);
      cache.set(key, { expires: Date.now() + 30_000, value });
      while (cache.size > 20) {
        const first = cache.keys().next().value;
        if (first === undefined) break;
        cache.delete(first);
      }
      return value;
    } finally {
      pending.delete(key);
    }
  }

  const server = createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; form-action 'self'; base-uri 'none'",
    );
    try {
      const address = server.address();
      const actualPort =
        address && typeof address === 'object' ? address.port : port;
      const host = req.headers.host;
      if (
        host !== '127.0.0.1:' + actualPort &&
        host !== 'localhost:' + actualPort
      ) {
        res.writeHead(403);
        res.end('Invalid host');
        return;
      }
      if (req.method !== 'GET') {
        res.writeHead(405, { Allow: 'GET' });
        res.end('Method not allowed');
        return;
      }
      const url = new URL(req.url ?? '/', 'http://127.0.0.1:' + actualPort);
      if (url.pathname === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok', environment }));
        return;
      }
      const match = /^\/v1\/chart\.(svg|csv|json)$/.exec(url.pathname);
      if (url.pathname !== '/' && !match) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const input: Record<string, unknown> = { ...defaults };
      for (const [key, value] of url.searchParams) {
        if (!queryKeys.includes(key))
          throw new InputError('Unknown option: ' + key);
        if (url.searchParams.getAll(key).length > 1)
          throw new InputError('Duplicate option: ' + key);
        input[key] = value;
      }
      if (url.searchParams.has('assets')) delete input.asset;
      if (url.searchParams.has('asset')) delete input.assets;
      if (url.searchParams.has('asset') && url.searchParams.has('assets'))
        throw new InputError('Use either asset or assets, not both');
      const q = parseQuery(input);
      const chart = buildChart(await getData(q), q);
      if (url.pathname === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(renderHtml(chart, q, true));
      } else {
        const format = choose(
          match?.[1],
          'format',
          ['svg', 'csv', 'json'] as const,
          'json',
        );
        const types = {
          svg: 'image/svg+xml',
          csv: 'text/csv; charset=utf-8',
          json: 'application/json; charset=utf-8',
        };
        res.writeHead(200, { 'Content-Type': types[format] });
        res.end(output(chart, q, format));
      }
    } catch (error) {
      const status =
        error instanceof InputError
          ? 400
          : error instanceof BusyError
            ? 503
            : 500;
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: errorMessage(error) }));
    }
  });
  server.listen(port, '127.0.0.1', () => {
    const address = server.address();
    if (address && typeof address === 'object')
      console.error('Crypto charts: http://127.0.0.1:' + address.port);
  });
}

class BusyError extends Error {}

async function main(): Promise<void> {
  const command = positionals[0] ?? 'chart';
  if (cli.help) {
    console.log(
      'Usage: node crypto-chart-api.mts <chart|save|serve> [options]\n' +
        'Options: --asset BTC | --assets BTC,ETH | --exchanges hyperliquid,binance\n' +
        '  --type candle|line|heikin|compare --interval 1m|5m|15m|1h|4h|1d\n' +
        '  --lookback 48 --period 20 --scale linear|log --theme light|dark\n' +
        '  --format html|svg|json|csv --out file --input dataset.json --testnet --port 8787',
    );
    return;
  }
  if (positionals.length > 1) throw new InputError('Expected one command');
  if (command === 'serve') {
    await serve();
    return;
  }
  if (command !== 'chart' && command !== 'save')
    throw new InputError('Unknown command: ' + command);
  const input: Record<string, unknown> = {};
  for (const key of queryKeys)
    if (cli[key] !== undefined) input[key] = cli[key];

  let data: Dataset;
  let q: Query;
  if (cli.input) {
    if (command !== 'chart')
      throw new InputError('--input can only be used with chart');
    for (const key of ['asset', 'assets', 'interval', 'lookback', 'period'])
      if (input[key] !== undefined)
        throw new InputError('--' + key + ' cannot change a saved dataset');
    data = await readDataset(cli.input);
    if (input.exchanges !== undefined) {
      const selected =
        input.exchanges === 'all'
          ? [...new Set(data.data.map((d) => d.series.exchange))]
          : choices(input.exchanges, 'exchanges', []);
      for (const exchange of selected)
        if (!data.data.some((d) => d.series.exchange === exchange))
          throw new InputError(
            'Exchange not found in saved dataset: ' + exchange,
          );
      data.data = data.data.filter((d) => selected.includes(d.series.exchange));
    }
    const step = INTERVAL_MS[data.interval];
    q = parseQuery({
      ...input,
      assets: data.assets,
      exchanges: [...new Set(data.data.map((d) => d.series.exchange))],
      interval: data.interval,
      lookback: (data.end - data.start) / step,
      period: data.period,
    });
  } else {
    q = parseQuery(input);
    data = await collect(q);
  }

  if (command === 'save') {
    if (!cli.out) throw new InputError('save requires --out');
    if (
      data.data.some(
        (d) =>
          d.series.error || d.series.missing.length || !d.series.candles.length,
      )
    ) {
      console.error(
        JSON.stringify(
          data.data
            .filter((d) => d.series.error || d.series.missing.length)
            .map((d) => ({
              asset: d.asset,
              exchange: d.series.exchange,
              error: d.series.error,
              missing: d.series.missing.length,
            })),
          null,
          2,
        ),
      );
      throw new Error('Dataset is incomplete and was not saved');
    }
    await saveFile(cli.out, JSON.stringify(data, null, 2) + '\n');
    return;
  }

  const format = choose<Format>(cli.format, 'format', formats, 'html');
  const chart = buildChart(data, q);
  if (format === 'html' && !cli.out)
    throw new InputError('HTML output requires --out file.html');
  const content = output(chart, q, format);
  if (cli.out) await saveFile(cli.out, content);
  else process.stdout.write(content);
  for (const s of chart.series)
    if (s.error) console.error(s.asset + ' ' + s.exchange + ': ' + s.error);
  if (!chart.complete) process.exitCode = 2;
}

async function saveFile(file: string, content: string): Promise<void> {
  await mkdir(dirname(resolve(file)), { recursive: true });
  await writeFile(file, content, { flag: 'wx' });
  console.error('Saved ' + file);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href
) {
  main().catch((error: unknown) => {
    console.error(errorMessage(error));
    process.exitCode = 1;
  });
}
