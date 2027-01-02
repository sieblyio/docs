import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { createServer } from 'node:http';
import { basename, dirname, join, resolve } from 'node:path';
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
    exchanges: { type: 'string' },
    interval: { type: 'string' },
    lookback: { type: 'string' },
    training: { type: 'string' },
    quantity: { type: 'string' },
    side: { type: 'string' },
    limit: { type: 'string' },
    participation: { type: 'string' },
    maxParticipation: { type: 'string' },
    slippageBps: { type: 'string' },
    skipMissing: { type: 'boolean' },
    input: { type: 'string' },
    out: { type: 'string' },
    format: { type: 'string' },
    state: { type: 'string' },
    port: { type: 'string' },
    details: { type: 'boolean' },
    testnet: { type: 'boolean' },
    help: { type: 'boolean' },
  },
});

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
const methods = ['twap', 'vwap', 'pov'] as const;
type Method = (typeof methods)[number];

interface Query {
  asset: string;
  exchanges: Exchange[];
  interval: Interval;
  lookback: number;
  training: number;
  quantity: number;
  side: 'buy' | 'sell';
  limit?: number;
  participation: number;
  maxParticipation?: number;
  slippageBps: number;
}
const executionKeys = [
  'asset',
  'exchanges',
  'interval',
  'lookback',
  'training',
  'quantity',
  'side',
  'limit',
  'participation',
  'maxParticipation',
  'slippageBps',
] as const;

function parseQuery(input: Record<string, unknown>): Query {
  for (const key of Object.keys(input)) {
    if (!(executionKeys as readonly string[]).includes(key)) {
      throw new InputError('Unknown option: ' + key);
    }
  }
  const asset = input.asset ?? 'BTC';
  if (
    typeof asset !== 'string' ||
    !/^[A-Z0-9]{1,20}$/.test(asset.toUpperCase())
  ) {
    throw new InputError('asset must contain 1 to 20 letters or digits');
  }
  const interval = input.interval ?? '1h';
  if (typeof interval !== 'string' || !isInterval(interval)) {
    throw new InputError('interval must be 1m, 5m, 15m, 1h, 4h or 1d');
  }
  const side = input.side ?? 'buy';
  if (side !== 'buy' && side !== 'sell') {
    throw new InputError('side must be buy or sell');
  }
  const selected =
    input.exchanges === 'all'
      ? available
      : choices(input.exchanges, 'exchanges', available);
  const exchanges = selected.map((e) => {
    if (!isExchange(e) || !available.includes(e)) {
      throw new InputError('Unsupported exchange: ' + e);
    }
    return e;
  });
  const lookback = numberOption(input.lookback, 'lookback', 24, 1, 200, true);
  const training = numberOption(input.training, 'training', 48, 1, 300, true);
  if (lookback + training > 500) {
    throw new InputError('lookback and training must add up to 500 or less');
  }
  const q: Query = {
    asset: asset.toUpperCase(),
    exchanges,
    interval,
    lookback,
    training,
    quantity: numberOption(input.quantity, 'quantity', 1, 0.00000001, 1e9),
    side,
    participation: numberOption(
      input.participation,
      'participation',
      10,
      0.01,
      100,
    ),
    slippageBps: numberOption(input.slippageBps, 'slippageBps', 0, 0, 1000),
  };
  if (input.limit !== undefined) {
    q.limit = numberOption(input.limit, 'limit', 0, 0.00000001, 1e12);
  }
  if (input.maxParticipation !== undefined) {
    q.maxParticipation = numberOption(
      input.maxParticipation,
      'maxParticipation',
      10,
      0.01,
      100,
    );
  }
  return q;
}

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

interface MarketData {
  exchange: Exchange;
  candles: Candle[];
  missing: number[];
  error?: string;
}
interface Dataset {
  kind: 'crypto-twap';
  version: 1;
  environment: string;
  asset: string;
  interval: Interval;
  start: number;
  end: number;
  training: number;
  series: MarketData[];
}

// #region weights
function cycleLength(interval: Interval): number {
  return interval === '1d' ? 7 * INTERVAL_MS['1d'] : INTERVAL_MS['1d'];
}

function volumeWeights(
  training: Candle[],
  start: number,
  q: Pick<Query, 'lookback' | 'interval'>,
): { weights: number[]; source: 'volume' | 'mixed' | 'recent' | 'equal' } {
  const step = INTERVAL_MS[q.interval];
  const cycle = cycleLength(q.interval);
  const buckets = new Map<number, { total: number; count: number }>();
  let total = 0;
  for (const c of training) {
    if (c.timestamp >= start) {
      throw new InputError('Volume profile must use candles before execution');
    }
    const bucket = c.timestamp % cycle;
    const b = buckets.get(bucket) ?? { total: 0, count: 0 };
    b.total += c.volume;
    b.count++;
    buckets.set(bucket, b);
    total += c.volume;
  }
  if (total <= 0 || training.length === 0) {
    return {
      weights: Array.from({ length: q.lookback }, () => 1 / q.lookback),
      source: 'equal',
    };
  }
  const recent = training
    .slice()
    .sort((a, b) => a.timestamp - b.timestamp)
    .slice(-q.lookback);
  let matched = 0;
  const values = Array.from({ length: q.lookback }, (_, i) => {
    const b = buckets.get((start + i * step) % cycle);
    if (b) {
      matched++;
      return b.total / b.count;
    }
    const index = Math.min(
      recent.length - 1,
      Math.floor((i * recent.length) / q.lookback),
    );
    return recent[index]?.volume ?? 0;
  });
  const sum = values.reduce((a, b) => a + b, 0);
  if (sum <= 0 || !Number.isFinite(sum)) {
    return {
      weights: Array.from({ length: q.lookback }, () => 1 / q.lookback),
      source: 'equal',
    };
  }
  const source =
    matched === q.lookback ? 'volume' : matched > 0 ? 'mixed' : 'recent';
  return { weights: values.map((v) => v / sum), source };
}
// #endregion weights

interface Fill {
  timestamp: number;
  method: Method;
  status: 'filled' | 'partial' | 'skipped' | 'missing' | 'waiting';
  reason?: string;
  quantity: number;
  price: number | null;
  value: number;
  cumulativeQuantity: number;
  remaining: number;
}

// #region execution
function simulateMethod(
  method: Method,
  data: MarketData,
  start: number,
  q: Query,
  processed = q.lookback,
) {
  const step = INTERVAL_MS[q.interval];
  const training = data.candles.filter((c) => c.timestamp < start);
  const byTime = new Map(
    data.candles
      .filter((c) => c.timestamp >= start)
      .map((c) => [c.timestamp, c] as const),
  );
  const profile =
    method === 'vwap'
      ? volumeWeights(training, start, q)
      : {
          weights: Array.from({ length: q.lookback }, () => 1 / q.lookback),
          source: 'equal' as const,
        };
  let filled = 0;
  let value = 0;
  let cumulativeWeight = 0;
  const fills: Fill[] = [];
  const epsilon = q.quantity * 1e-10;

  for (let i = 0; i < processed; i++) {
    const timestamp = start + i * step;
    cumulativeWeight += profile.weights[i] ?? 0;
    const c = byTime.get(timestamp);
    let amount = 0;
    let price: number | null = null;
    let reason: string | undefined;
    let requested = 0;
    if (!c) {
      reason = 'No candle';
    } else {
      const remaining = Math.max(0, q.quantity - filled);
      if (method === 'pov') {
        requested = Math.min(remaining, (c.volume * q.participation) / 100);
      } else {
        const target =
          i === q.lookback - 1 ? q.quantity : q.quantity * cumulativeWeight;
        requested = Math.min(remaining, Math.max(0, target - filled));
      }
      const adjustment = (q.side === 'buy' ? 1 : -1) * (q.slippageBps / 10_000);
      const executionPrice = c.open * (1 + adjustment);
      const outside =
        q.limit !== undefined &&
        (q.side === 'buy'
          ? executionPrice > q.limit
          : executionPrice < q.limit);
      if (outside) {
        reason = 'Price outside limit';
      } else if (c.volume === 0) {
        reason = 'No volume';
      } else {
        amount = requested;
        if (q.maxParticipation !== undefined) {
          amount = Math.min(amount, (c.volume * q.maxParticipation) / 100);
        }
        if (amount < requested - epsilon) reason = 'Volume cap';
        if (amount <= epsilon) amount = 0;
        if (amount > 0) price = executionPrice;
      }
    }
    filled += amount;
    if (q.quantity - filled <= epsilon) filled = q.quantity;
    value += amount * (price ?? 0);
    const status: Fill['status'] = !c
      ? 'missing'
      : amount > 0
        ? amount + epsilon < requested
          ? 'partial'
          : 'filled'
        : requested === 0
          ? 'waiting'
          : 'skipped';
    fills.push({
      timestamp,
      method,
      status,
      ...(reason ? { reason } : {}),
      quantity: amount,
      price,
      value: amount * (price ?? 0),
      cumulativeQuantity: filled,
      remaining: Math.max(0, q.quantity - filled),
    });
  }
  return {
    method,
    ...(method === 'vwap' ? { volumeProfile: profile.source } : {}),
    filled,
    remaining: Math.max(0, q.quantity - filled),
    filledPercent: (filled / q.quantity) * 100,
    value,
    averagePrice: filled > 0 ? value / filled : null,
    fills,
  };
}
// #endregion execution

function compare(
  data: MarketData,
  start: number,
  q: Query,
  processed: number,
  details: boolean,
) {
  const end = start + processed * INTERVAL_MS[q.interval];
  const execution = data.candles.filter(
    (c) => c.timestamp >= start && c.timestamp < end,
  );
  const arrivalPrice =
    execution.find((c) => c.timestamp === start)?.open ?? null;
  const marketVolume = execution.reduce((sum, c) => sum + c.volume, 0);
  const marketVwap =
    marketVolume > 0
      ? execution.reduce(
          (sum, c) => sum + ((c.high + c.low + c.close) / 3) * c.volume,
          0,
        ) / marketVolume
      : null;
  const direction = q.side === 'buy' ? 1 : -1;
  const difference = (price: number | null, benchmark: number | null) =>
    price !== null && benchmark !== null
      ? ((direction * (price - benchmark)) / benchmark) * 10_000
      : null;
  const results = methods.map((method) => {
    const r = simulateMethod(method, data, start, q, processed);
    return {
      ...r,
      arrivalDifferenceBps: difference(r.averagePrice, arrivalPrice),
      vwapDifferenceBps: difference(r.averagePrice, marketVwap),
      fills: details ? r.fills : undefined,
    };
  });
  return {
    exchange: data.exchange,
    quote: quotes[data.exchange],
    arrivalPrice,
    marketVwap,
    results,
  };
}

async function collect(
  q: Query,
  start: number,
  end: number,
  exchanges: Exchange[] = q.exchanges,
): Promise<MarketData[]> {
  const results: MarketData[] = [];
  // Limit concurrency to avoid sending requests to every exchange at once.
  for (let i = 0; i < exchanges.length; i += 5) {
    const batch = await Promise.all(
      exchanges.slice(i, i + 5).map(async (exchange): Promise<MarketData> => {
        if (start >= end) return { exchange, candles: [], missing: [] };
        try {
          const d = await download(
            { exchange, asset: q.asset, interval: q.interval },
            start,
            end,
          );
          const candles = d.candles.map((c) =>
            validateCandle(c, exchange, q.interval),
          );
          return {
            exchange,
            candles,
            missing: d.missing,
            ...(d.error ? { error: d.error } : {}),
          };
        } catch (error) {
          return {
            exchange,
            candles: [],
            missing: [],
            error: errorMessage(error),
          };
        }
      }),
    );
    results.push(...batch);
  }
  return results;
}

function currentBoundary(interval: Interval): number {
  const step = INTERVAL_MS[interval];
  return Math.floor(Date.now() / step) * step;
}

async function historical(q: Query): Promise<Dataset> {
  const step = INTERVAL_MS[q.interval];
  const end = currentBoundary(q.interval);
  const start = end - q.lookback * step;
  return {
    kind: 'crypto-twap',
    version: 1,
    environment,
    asset: q.asset,
    interval: q.interval,
    start,
    end,
    training: q.training,
    series: await collect(q, start - q.training * step, end),
  };
}

function isCode(error: unknown, code: string): boolean {
  return (
    error !== null &&
    typeof error === 'object' &&
    'code' in error &&
    error.code === code
  );
}

async function readJson(file: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as unknown;
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new InputError('Invalid JSON in ' + file);
    }
    throw error;
  }
}

function parseSeries(
  value: unknown,
  interval: Interval,
  from: number,
  to: number,
): MarketData {
  const s = object(value);
  const exchange = s.exchange;
  if (
    typeof exchange !== 'string' ||
    !isExchange(exchange) ||
    !available.includes(exchange)
  ) {
    throw new InputError('Invalid saved exchange');
  }
  if (!Array.isArray(s.candles)) throw new InputError('Invalid saved candles');
  const candles = s.candles
    .map((c: unknown) => validateCandle(c, exchange, interval))
    .sort((a, b) => a.timestamp - b.timestamp);
  const seen = new Set<number>();
  for (const c of candles) {
    if (c.timestamp < from || c.timestamp >= to || seen.has(c.timestamp)) {
      throw new InputError('Duplicate or out-of-range saved candle');
    }
    seen.add(c.timestamp);
  }
  const missing: number[] = [];
  for (let t = from; t < to; t += INTERVAL_MS[interval]) {
    if (!seen.has(t)) missing.push(t);
  }
  return {
    exchange,
    candles,
    missing,
    ...(typeof s.error === 'string' ? { error: s.error } : {}),
  };
}

function parseTime(value: unknown, interval: Interval): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value % INTERVAL_MS[interval] !== 0
  ) {
    throw new InputError('Invalid saved timestamp');
  }
  return value;
}

async function readDataset(file: string, input: Record<string, unknown>) {
  const d = object(await readJson(file));
  if (
    d.kind !== 'crypto-twap' ||
    d.version !== 1 ||
    d.environment !== environment ||
    !Array.isArray(d.series) ||
    d.series.length === 0 ||
    typeof d.interval !== 'string' ||
    !isInterval(d.interval)
  ) {
    throw new InputError('Invalid dataset or different testnet setting');
  }
  const interval = d.interval;
  const start = parseTime(d.start, interval);
  const end = parseTime(d.end, interval);
  const step = INTERVAL_MS[interval];
  const savedQuery = parseQuery({
    asset: d.asset,
    interval,
    training: d.training,
    lookback: (end - start) / step,
  });
  for (const key of ['asset', 'interval', 'training', 'lookback'] as const) {
    if (input[key] !== undefined) {
      const changed = parseQuery({ ...savedQuery, [key]: input[key] })[key];
      if (changed !== savedQuery[key]) {
        throw new InputError(key + ' must match the saved dataset');
      }
    }
  }
  const series = d.series.map((s: unknown) =>
    parseSeries(s, interval, start - savedQuery.training * step, end),
  );
  const exchanges = series.map((s) => s.exchange);
  if (
    new Set(exchanges).size !== exchanges.length ||
    start < savedQuery.training * step
  ) {
    throw new InputError('Invalid saved dataset');
  }
  const q = parseQuery({
    ...savedQuery,
    ...input,
    exchanges: input.exchanges ?? exchanges,
  });
  if (q.exchanges.some((e) => !exchanges.includes(e))) {
    throw new InputError(
      'The saved dataset does not contain every selected exchange',
    );
  }
  const dataset: Dataset = {
    kind: 'crypto-twap',
    version: 1,
    environment,
    asset: savedQuery.asset,
    interval,
    start,
    end,
    training: savedQuery.training,
    series: series.filter((s) => q.exchanges.includes(s.exchange)),
  };
  return { q, dataset };
}

function simulation(q: Query, dataset: Dataset, details: boolean) {
  const errors = dataset.series
    .filter((s) => s.error || s.missing.length > 0)
    .map((s) => ({
      exchange: s.exchange,
      missing: s.missing.length,
      ...(s.error ? { error: s.error } : {}),
    }));
  return {
    complete: errors.length === 0,
    environment,
    asset: dataset.asset,
    interval: dataset.interval,
    start: new Date(dataset.start).toISOString(),
    end: new Date(dataset.end).toISOString(),
    side: q.side,
    quantityPerExchange: q.quantity,
    errors,
    exchanges: dataset.series.map((s) =>
      compare(s, dataset.start, q, q.lookback, details),
    ),
  };
}

function planFor(q: Query, data: MarketData, start: number) {
  const profile = volumeWeights(data.candles, start, q);
  let cumulative = 0;
  const schedule = profile.weights.map((weight, i) => {
    const time = start + i * INTERVAL_MS[q.interval];
    const vwapQuantity =
      i === q.lookback - 1
        ? Math.max(0, q.quantity - cumulative)
        : q.quantity * weight;
    cumulative += vwapQuantity;
    return {
      slice: i + 1,
      time: new Date(time).toISOString(),
      twapQuantity: q.quantity / q.lookback,
      vwapQuantity,
    };
  });
  return {
    exchange: data.exchange,
    quote: quotes[data.exchange],
    volumeProfile: profile.source,
    schedule,
    ...(data.missing.length
      ? { missingTrainingCandles: data.missing.length }
      : {}),
    ...(data.error ? { error: data.error } : {}),
  };
}

async function plan(q: Query) {
  const step = INTERVAL_MS[q.interval];
  const now = currentBoundary(q.interval);
  const start = now + step;
  const data = await collect(q, now - q.training * step, now);
  return {
    complete: data.every((d) => !d.error && d.missing.length === 0),
    environment,
    asset: q.asset,
    side: q.side,
    quantityPerExchange: q.quantity,
    limit: q.limit ?? null,
    exchanges: data.map((d) => planFor(q, d, start)),
  };
}

interface PaperAccount {
  exchange: Exchange;
  candles: Candle[];
  processed: number;
  error?: string;
}
interface PaperState {
  kind: 'crypto-twap-paper';
  version: 1;
  id: string;
  environment: string;
  start: number;
  query: Query;
  cancelledAt: string | null;
  accounts: PaperAccount[];
}

// #region paper
async function withLock<T>(file: string, action: () => Promise<T>): Promise<T> {
  await mkdir(dirname(file), { recursive: true });
  const lock = file + '.lock';
  let handle;
  try {
    handle = await open(lock, 'wx', 0o600);
  } catch (error) {
    if (isCode(error, 'EEXIST')) {
      throw new InputError('Paper account is locked: ' + lock);
    }
    throw error;
  }
  try {
    return await action();
  } finally {
    await handle.close();
    await rm(lock, { force: true });
  }
}

async function writeState(file: string, state: PaperState): Promise<void> {
  const temp = join(
    dirname(file),
    '.' + basename(file) + '.' + randomUUID() + '.tmp',
  );
  try {
    await writeFile(temp, JSON.stringify(state, null, 2) + '\n', {
      flag: 'wx',
      mode: 0o600,
    });
    await rename(temp, file);
  } finally {
    await rm(temp, { force: true });
  }
}

async function saveNewPaper(file: string, state: PaperState): Promise<void> {
  try {
    await readFile(file);
  } catch (error) {
    if (isCode(error, 'ENOENT')) {
      await writeState(file, state);
      return;
    }
    throw error;
  }
  throw new InputError('Paper account already exists: ' + file);
}
// #endregion paper

function paperStatus(state: PaperState, account?: PaperAccount): string {
  if (state.cancelledAt) return 'cancelled';
  const accounts = account ? [account] : state.accounts;
  return accounts.every((a) => a.processed === state.query.lookback)
    ? 'finished'
    : Date.now() < state.start
      ? 'scheduled'
      : 'active';
}

async function readPaper(file: string): Promise<PaperState> {
  const d = object(await readJson(file));
  if (
    d.kind !== 'crypto-twap-paper' ||
    d.version !== 1 ||
    d.environment !== environment ||
    typeof d.id !== 'string' ||
    !Array.isArray(d.accounts) ||
    d.accounts.length === 0 ||
    !(d.cancelledAt === null || typeof d.cancelledAt === 'string')
  ) {
    throw new InputError('Invalid paper account or different testnet setting');
  }
  const query = parseQuery(object(d.query));
  const start = parseTime(d.start, query.interval);
  const step = INTERVAL_MS[query.interval];
  if (start < query.training * step)
    throw new InputError('Invalid paper start');
  const accounts = d.accounts.map((a: unknown): PaperAccount => {
    const item = object(a);
    const processed = numberOption(
      item.processed,
      'processed',
      -1,
      0,
      query.lookback,
      true,
    );
    if (processed < 0) throw new InputError('Invalid paper progress');
    if (!Array.isArray(item.candles))
      throw new InputError('Invalid saved candles');
    let from = start - query.training * step;
    let trainingCount = 0;
    for (const value of item.candles as unknown[]) {
      const t = parseTime(object(value).timestamp, query.interval);
      if (t < start) trainingCount++;
      from = Math.min(from, t);
    }
    if (trainingCount > query.training)
      throw new InputError('Too many training candles');
    // Training candles end before the current interval, while execution starts at the next one.
    const exchange = item.exchange;
    if (
      typeof exchange !== 'string' ||
      !isExchange(exchange) ||
      !available.includes(exchange)
    ) {
      throw new InputError('Invalid saved exchange');
    }
    const candles = (item.candles as unknown[]).map((c) =>
      validateCandle(c, exchange, query.interval),
    );
    const times = new Set<number>();
    for (const c of candles) {
      if (
        c.timestamp < from ||
        c.timestamp >= start + processed * step ||
        times.has(c.timestamp)
      ) {
        throw new InputError('Duplicate or out-of-range saved candle');
      }
      times.add(c.timestamp);
    }
    candles.sort((x, y) => x.timestamp - y.timestamp);
    const parsed: MarketData = {
      exchange,
      candles,
      missing: [],
      ...(typeof item.error === 'string' ? { error: item.error } : {}),
    };
    return {
      exchange: parsed.exchange,
      candles: parsed.candles,
      processed,
      ...(parsed.error ? { error: parsed.error } : {}),
    };
  });
  if (
    accounts.length !== query.exchanges.length ||
    accounts.some((a, i) => a.exchange !== query.exchanges[i])
  ) {
    throw new InputError('Invalid paper exchanges');
  }
  return {
    kind: 'crypto-twap-paper',
    version: 1,
    id: d.id,
    environment,
    start,
    query,
    cancelledAt: d.cancelledAt,
    accounts,
  };
}

async function updatePaper(state: PaperState, skipMissing: boolean) {
  if (state.cancelledAt) return;
  const q = state.query;
  const step = INTERVAL_MS[q.interval];
  const end = Math.min(
    currentBoundary(q.interval),
    state.start + q.lookback * step,
  );
  await Promise.all(
    state.accounts.map(async (a) => {
      const from = state.start + a.processed * step;
      if (from >= end) return;
      const [data] = await collect(q, from, end, [a.exchange]);
      if (!data) return;
      delete a.error;
      if (data.error) a.error = data.error;
      const byTime = new Map(
        data.candles.map((c) => [c.timestamp, c] as const),
      );
      for (let t = from; t < end; t += step) {
        const c = byTime.get(t);
        if (c) {
          a.candles.push(c);
        } else {
          if (!skipMissing || data.error) {
            a.error ??= 'Waiting for candle at ' + new Date(t).toISOString();
            break;
          }
        }
        a.processed++;
      }
    }),
  );
}

function paperReport(state: PaperState, details: boolean) {
  return {
    complete:
      state.cancelledAt !== null || state.accounts.every((a) => !a.error),
    id: state.id,
    status: paperStatus(state),
    environment,
    start: new Date(state.start).toISOString(),
    end: new Date(
      state.start + state.query.lookback * INTERVAL_MS[state.query.interval],
    ).toISOString(),
    cancelledAt: state.cancelledAt,
    asset: state.query.asset,
    side: state.query.side,
    exchanges: state.accounts.map((a) => ({
      ...compare(
        { ...a, missing: [] },
        state.start,
        state.query,
        a.processed,
        details,
      ),
      status: paperStatus(state, a),
      processed: a.processed,
      totalIntervals: state.query.lookback,
      ...(a.error ? { error: a.error } : {}),
    })),
  };
}

async function paper(
  command: 'paper-start' | 'paper-update' | 'paper-status' | 'paper-cancel',
  input: Record<string, unknown>,
) {
  const file = resolve(cli.state ?? 'twap-paper.json');
  if (command === 'paper-status')
    return paperReport(await readPaper(file), true);
  return withLock(file, async () => {
    if (command === 'paper-start') {
      const q = parseQuery(input);
      try {
        await readFile(file);
        throw new InputError('Paper account already exists: ' + file);
      } catch (error) {
        if (!isCode(error, 'ENOENT')) throw error;
      }
      const step = INTERVAL_MS[q.interval];
      const now = currentBoundary(q.interval);
      const training = await collect(q, now - q.training * step, now);
      const failed = training.filter((s) => s.error || s.candles.length === 0);
      if (failed.length) {
        throw new Error(
          'Paper account was not created: ' +
            failed
              .map(
                (s) => s.exchange + ': ' + (s.error ?? 'No training candles'),
              )
              .join('; '),
        );
      }
      // Begin at a future boundary so the paper order cannot use earlier prices.
      const start = currentBoundary(q.interval) + step;
      const state: PaperState = {
        kind: 'crypto-twap-paper',
        version: 1,
        id: randomUUID(),
        environment,
        start,
        query: q,
        cancelledAt: null,
        accounts: training.map((s) => ({
          exchange: s.exchange,
          candles: s.candles,
          processed: 0,
        })),
      };
      await saveNewPaper(file, state);
      return paperReport(state, true);
    }
    const state = await readPaper(file);
    if (command === 'paper-cancel') {
      if (!state.cancelledAt && paperStatus(state) !== 'finished') {
        state.cancelledAt = new Date().toISOString();
      }
    } else {
      await updatePaper(state, cli.skipMissing ?? false);
    }
    await writeState(file, state);
    return paperReport(state, true);
  });
}

type Report = ReturnType<typeof simulation> | ReturnType<typeof paperReport>;

function csv(report: Report): string {
  const lines: unknown[][] = [
    [
      'exchange',
      'asset',
      'side',
      'method',
      'time',
      'status',
      'reason',
      'quantity',
      'price',
      'value',
      'quote',
      'cumulative_quantity',
      'remaining',
    ],
  ];
  for (const e of report.exchanges) {
    for (const r of e.results) {
      for (const f of r.fills ?? []) {
        lines.push([
          e.exchange,
          report.asset,
          report.side,
          r.method,
          new Date(f.timestamp).toISOString(),
          f.status,
          f.reason ?? '',
          f.quantity,
          f.price ?? '',
          f.value,
          e.quote,
          f.cumulativeQuantity,
          f.remaining,
        ]);
      }
    }
  }
  return (
    lines
      .map((line) =>
        line
          .map((v) => {
            const s = String(v);
            return /[",\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
          })
          .join(','),
      )
      .join('\n') + '\n'
  );
}

async function serve() {
  const port = numberOption(cli.port, 'port', 8787, 1, 65535, true);
  let active = 0;
  const cache = new Map<
    string,
    { expires: number; value: unknown; complete: boolean }
  >();
  const server = createServer(async (req, res) => {
    const send = (status: number, value: unknown) => {
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(JSON.stringify(value));
    };
    if (req.method !== 'GET') {
      send(405, { error: 'Use GET' });
      return;
    }
    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://127.0.0.1');
    } catch {
      send(400, { error: 'Invalid URL' });
      return;
    }
    if (url.pathname === '/health') {
      send(200, { status: 'ok' });
      return;
    }
    if (url.pathname !== '/v1/plan' && url.pathname !== '/v1/simulate') {
      send(404, { error: 'Not found' });
      return;
    }
    try {
      const input: Record<string, unknown> = Object.create(null);
      for (const [key, value] of url.searchParams) {
        if (Object.hasOwn(input, key))
          throw new InputError('Repeated option: ' + key);
        input[key] = value;
      }
      const details = input.details;
      delete input.details;
      if (details !== undefined && details !== 'true' && details !== 'false') {
        throw new InputError('details must be true or false');
      }
      const q = parseQuery(input);
      const key = createHash('sha256')
        .update(JSON.stringify([url.pathname, q, details]))
        .digest('hex');
      const cached = cache.get(key);
      if (cached && cached.expires > Date.now()) {
        send(200, cached.value);
        return;
      }
      if (active >= 4) {
        send(429, { error: 'Too many concurrent requests' });
        return;
      }
      active++;
      try {
        const value =
          url.pathname === '/v1/plan'
            ? await plan(q)
            : simulation(q, await historical(q), details === 'true');
        if (value.complete) {
          if (cache.size >= 50) {
            const first = cache.keys().next().value;
            if (first !== undefined) cache.delete(first);
          }
          cache.set(key, {
            expires: Date.now() + 30_000,
            value,
            complete: true,
          });
        }
        send(200, value);
      } finally {
        active--;
      }
    } catch (error) {
      send(error instanceof InputError ? 400 : 500, {
        error: errorMessage(error),
      });
    }
  });
  server.listen(port, '127.0.0.1', () => {
    console.error('TWAP API listening on http://127.0.0.1:' + port);
  });
}

const help = [
  'Usage: node crypto-twap-api.mts [plan|simulate|save|paper-start|paper-update|paper-status|paper-cancel|serve] [options]',
  '  --asset BTC --exchanges hyperliquid,binance --side buy|sell --quantity 1',
  '  --interval 1h --lookback 24 --training 48 --limit PRICE',
  '  --participation 10 --maxParticipation 10 --slippageBps 0',
  '  --input dataset.json --out file --format json|csv --details',
  '  --state twap-paper.json --skipMissing --port 8787 --testnet',
].join('\n');

async function main() {
  if (cli.help) {
    console.log(help);
    return;
  }
  if (positionals.length > 1) throw new InputError('Use one command only');
  const command = positionals[0] ?? 'simulate';
  const commands = [
    'plan',
    'simulate',
    'save',
    'paper-start',
    'paper-update',
    'paper-status',
    'paper-cancel',
    'serve',
  ];
  if (!commands.includes(command))
    throw new InputError('Unknown command: ' + command);
  if (command === 'serve') {
    await serve();
    return;
  }
  const input: Record<string, unknown> = {};
  for (const key of executionKeys) {
    if (cli[key] !== undefined) input[key] = cli[key];
  }
  const format = cli.format ?? 'json';
  if (format !== 'json' && format !== 'csv') {
    throw new InputError('format must be json or csv');
  }
  if (
    format === 'csv' &&
    !['simulate', 'paper-update', 'paper-status', 'paper-cancel'].includes(
      command,
    )
  ) {
    throw new InputError('CSV export is not available for ' + command);
  }
  if (cli.skipMissing && command !== 'paper-update') {
    throw new InputError('--skipMissing is only available for paper-update');
  }
  if (cli.input && command !== 'simulate') {
    throw new InputError('--input is only available for simulate');
  }
  if (cli.out) {
    try {
      await readFile(cli.out);
      throw new InputError('Output file already exists: ' + cli.out);
    } catch (error) {
      if (!isCode(error, 'ENOENT')) throw error;
    }
  }
  let result: unknown;
  let complete = true;
  let csvContent: string | undefined;
  if (
    command === 'paper-start' ||
    command === 'paper-update' ||
    command === 'paper-status' ||
    command === 'paper-cancel'
  ) {
    if (command !== 'paper-start' && Object.keys(input).length > 0) {
      throw new InputError(
        'Paper accounts use the settings saved by paper-start',
      );
    }
    const report = await paper(command, input);
    complete = report.complete;
    csvContent = format === 'csv' ? csv(report) : undefined;
    if (!cli.details) {
      result = {
        ...report,
        exchanges: report.exchanges.map((e) => ({
          ...e,
          results: e.results.map((r) => ({ ...r, fills: undefined })),
        })),
      };
    } else {
      result = report;
    }
  } else if (
    command === 'save' ||
    command === 'simulate' ||
    command === 'plan'
  ) {
    if (command === 'plan') {
      const p = await plan(parseQuery(input));
      result = p;
      complete = p.complete;
    } else {
      let dataset: Dataset;
      let q: Query;
      if (cli.input) {
        ({ dataset, q } = await readDataset(cli.input, input));
      } else {
        q = parseQuery(input);
        dataset = await historical(q);
      }
      if (command === 'save') {
        if (!cli.out) throw new InputError('save requires --out');
        const failed = dataset.series.filter(
          (s) => s.error || s.missing.length,
        );
        if (failed.length) {
          throw new Error(
            'Dataset was not saved: ' +
              JSON.stringify(
                failed.map((s) => ({
                  exchange: s.exchange,
                  missing: s.missing.length,
                  error: s.error,
                })),
              ),
          );
        }
        result = dataset;
      } else {
        const report = simulation(
          q,
          dataset,
          format === 'csv' || (cli.details ?? false),
        );
        result = report;
        complete = report.complete;
        if (format === 'csv') csvContent = csv(report);
      }
    }
  }
  const content = csvContent ?? JSON.stringify(result, null, 2) + '\n';
  if (cli.out) {
    await mkdir(dirname(resolve(cli.out)), { recursive: true });
    await writeFile(cli.out, content, { flag: 'wx' });
    console.error('Saved ' + cli.out);
  } else {
    process.stdout.write(content);
  }
  if (!complete) process.exitCode = 2;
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
