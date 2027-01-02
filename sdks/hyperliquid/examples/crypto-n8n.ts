import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage } from 'node:http';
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
    assets: { type: 'string' },
    exchanges: { type: 'string' },
    interval: { type: 'string' },
    lookback: { type: 'string' },
    condition: { type: 'string' },
    threshold: { type: 'string' },
    pendingOnly: { type: 'boolean' },
    out: { type: 'string' },
    state: { type: 'string' },
    port: { type: 'string' },
    host: { type: 'string' },
    url: { type: 'string' },
    workflow: { type: 'string' },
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

type Operation = 'snapshot' | 'alerts' | 'candles';
const conditions = ['move', 'above', 'below', 'volume', 'rsi'] as const;
type Condition = (typeof conditions)[number];

interface Query {
  assets: string[];
  exchanges: Exchange[];
  interval: Interval;
  lookback: number;
  condition: Condition;
  threshold: number;
}

function parseQuery(value: unknown): Query {
  const q = object(value);
  const allowed = [
    'assets',
    'exchanges',
    'interval',
    'lookback',
    'condition',
    'threshold',
    'pendingOnly',
  ];
  for (const key of Object.keys(q)) {
    if (!allowed.includes(key)) throw new InputError('Unknown option: ' + key);
  }
  const assets = choices(q.assets, 'assets', ['BTC', 'ETH']).map((a) =>
    a.toUpperCase(),
  );
  if (assets.length > 6 || assets.some((a) => !/^[A-Z0-9]{1,15}$/.test(a))) {
    throw new InputError('Choose one to six asset symbols, such as BTC or ETH');
  }
  const requested = choices(q.exchanges, 'exchanges', available);
  const exchanges = requested.map((e) => {
    if (!isExchange(e) || !available.includes(e)) {
      throw new InputError('Unsupported exchange: ' + e);
    }
    return e;
  });
  const interval = q.interval ?? '1h';
  if (typeof interval !== 'string' || !isInterval(interval)) {
    throw new InputError(
      'interval must be one of ' + Object.keys(INTERVAL_MS).join(', '),
    );
  }
  const lookback = numberOption(q.lookback, 'lookback', 24, 2, 100, true);
  const condition = q.condition ?? 'move';
  if (
    typeof condition !== 'string' ||
    !(conditions as readonly string[]).includes(condition)
  ) {
    throw new InputError('condition must be one of ' + conditions.join(', '));
  }
  const defaults: Record<Condition, number> = {
    move: 1,
    above: 100_000,
    below: 50_000,
    volume: 2,
    rsi: 70,
  };
  const c = condition as Condition;
  const threshold = numberOption(
    q.threshold,
    'threshold',
    defaults[c],
    c === 'above' || c === 'below' ? Number.MIN_VALUE : 0,
    c === 'rsi' ? 100 : 1_000_000_000,
  );
  if (
    q.pendingOnly !== undefined &&
    q.pendingOnly !== true &&
    q.pendingOnly !== false &&
    q.pendingOnly !== 'true' &&
    q.pendingOnly !== 'false'
  ) {
    throw new InputError('pendingOnly must be true or false');
  }
  return { assets, exchanges, interval, lookback, condition: c, threshold };
}

function rounded(n: number): number {
  return Number(n.toPrecision(10));
}

function rsi14(candles: Candle[]): number | null {
  if (candles.length < 15) return null;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i < candles.length; i++) {
    const previous = candles[i - 1];
    const current = candles[i];
    if (!previous || !current) return null;
    if (
      current.timestamp - previous.timestamp !==
      INTERVAL_MS[current.interval]
    ) {
      return null;
    }
    const change = current.close - previous.close;
    const up = Math.max(change, 0);
    const down = Math.max(-change, 0);
    if (i <= 14) {
      gain += up / 14;
      loss += down / 14;
    } else {
      gain = (gain * 13 + up) / 14;
      loss = (loss * 13 + down) / 14;
    }
  }
  if (gain === 0 && loss === 0) return 50;
  if (loss === 0) return 100;
  return rounded(100 - 100 / (1 + gain / loss));
}

interface CacheEntry {
  created: number;
  promise: Promise<Download>;
}
const cache = new Map<string, CacheEntry>();

function cachedDownload(
  s: Series,
  start: number,
  end: number,
): Promise<Download> {
  const key = JSON.stringify([s, start, end]);
  const existing = cache.get(key);
  if (existing && Date.now() - existing.created < 30_000) {
    return existing.promise;
  }
  const promise = download(s, start, end);
  const entry = { created: Date.now(), promise };
  cache.delete(key);
  cache.set(key, entry);
  while (cache.size > 200) {
    const first = cache.keys().next().value;
    if (first === undefined) break;
    cache.delete(first);
  }
  void promise.then(
    (result) => {
      if ((result.error || result.missing.length) && cache.get(key) === entry) {
        cache.delete(key);
      }
    },
    () => {
      if (cache.get(key) === entry) cache.delete(key);
    },
  );
  return promise;
}

interface Market {
  exchange: Exchange;
  asset: string;
  symbol: string | null;
  quote: string;
  market: 'spot' | 'perpetual';
  interval: Interval;
  candleOpen: string;
  candleClose: string;
  close: number;
  changePercent: number;
  high: number;
  low: number;
  baseVolume: number;
  volumeRatio: number | null;
  rsi: number | null;
  candlesReturned: number;
  missingCandles: number;
  stale: boolean;
}

interface Event {
  id: string;
  exchange: Exchange;
  asset: string;
  condition: Condition;
  threshold: number;
  value: number;
  candleClose: string;
  close: number;
  quote: string;
  message: string;
}

function summarise(s: Series, data: Download, end: number): Market | null {
  const sorted = [...data.candles].sort((a, b) => a.timestamp - b.timestamp);
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  if (!first || !last) return null;
  const step = INTERVAL_MS[s.interval];
  const previous = sorted.slice(0, -1);
  const average =
    previous.reduce((total, c) => total + c.volume, 0) / previous.length;
  if (first.open <= 0 || last.close <= 0) {
    throw new Error(s.exchange + ' returned a non-positive price');
  }
  return {
    exchange: s.exchange,
    asset: s.asset,
    symbol: last.symbol,
    quote: quotes[s.exchange],
    market:
      s.exchange === 'hyperliquid' || s.exchange === 'htx'
        ? 'perpetual'
        : 'spot',
    interval: s.interval,
    candleOpen: new Date(last.timestamp).toISOString(),
    candleClose: new Date(last.timestamp + step).toISOString(),
    close: last.close,
    changePercent: rounded(((last.close - first.open) / first.open) * 100),
    high: Math.max(...sorted.map((c) => c.high)),
    low: Math.min(...sorted.map((c) => c.low)),
    baseVolume: rounded(sorted.reduce((total, c) => total + c.volume, 0)),
    volumeRatio: average > 0 ? rounded(last.volume / average) : null,
    rsi: rsi14(sorted),
    candlesReturned: sorted.length,
    missingCandles: data.missing.length,
    stale: last.timestamp + step < end,
  };
}

function eventFor(m: Market, q: Query, end: number): Event | null {
  // Incomplete or delayed data must not trigger a workflow notification.
  if (m.stale || m.missingCandles > 0) return null;
  let matched = false;
  let value = 0;
  switch (q.condition) {
    case 'move':
      value = m.changePercent;
      matched = Math.abs(value) >= q.threshold;
      break;
    case 'above':
      value = m.close;
      matched = value >= q.threshold;
      break;
    case 'below':
      value = m.close;
      matched = value <= q.threshold;
      break;
    case 'volume':
      if (m.volumeRatio === null) return null;
      value = m.volumeRatio;
      matched = value >= q.threshold;
      break;
    case 'rsi':
      if (m.rsi === null) return null;
      value = m.rsi;
      matched = value >= q.threshold;
      break;
  }
  if (!matched) return null;
  const id = createHash('sha256')
    .update(
      JSON.stringify([
        testnet ? 'testnet' : 'mainnet',
        m.exchange,
        m.asset,
        q.interval,
        q.lookback,
        q.condition,
        q.threshold,
        end,
      ]),
    )
    .digest('hex');
  const message =
    m.asset +
    ' on ' +
    m.exchange +
    ': ' +
    q.condition +
    ' condition matched (' +
    value +
    ', threshold ' +
    q.threshold +
    '). Latest closed candle: ' +
    m.close +
    ' ' +
    m.quote +
    '.';
  return {
    id,
    exchange: m.exchange,
    asset: m.asset,
    condition: q.condition,
    threshold: q.threshold,
    value,
    candleClose: m.candleClose,
    close: m.close,
    quote: m.quote,
    message,
  };
}

interface Acknowledged {
  [id: string]: number;
}

function statePath(): string {
  return resolve(
    cli.state ?? (testnet ? 'n8n-testnet-state.json' : 'n8n-state.json'),
  );
}

async function loadAcknowledged(): Promise<Acknowledged> {
  let content: string;
  try {
    content = await readFile(statePath(), 'utf8');
  } catch (error) {
    if (
      error !== null &&
      typeof error === 'object' &&
      'code' in error &&
      error.code === 'ENOENT'
    ) {
      return {};
    }
    throw error;
  }
  const value = JSON.parse(content) as unknown;
  const result: Acknowledged = {};
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('The acknowledgement file is invalid');
  }
  for (const [id, time] of Object.entries(value)) {
    if (
      !/^[a-f0-9]{64}$/.test(id) ||
      typeof time !== 'number' ||
      !Number.isFinite(time)
    ) {
      throw new Error('The acknowledgement file contains an invalid entry');
    }
    result[id] = time;
  }
  return result;
}

let ackQueue: Promise<unknown> = Promise.resolve();

async function acknowledge(value: unknown) {
  const body = object(value);
  const ids = body.ids;
  if (
    !Array.isArray(ids) ||
    ids.length > 100 ||
    ids.some(
      (id: unknown) => typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id),
    )
  ) {
    throw new InputError('ids must be an array of up to 100 event IDs');
  }
  for (const key of Object.keys(body)) {
    if (key !== 'ids') throw new InputError('Unknown option: ' + key);
  }
  const operation = ackQueue.then(async () => {
    const state = await loadAcknowledged();
    const now = Date.now();
    // Remove acknowledgements older than 30 days.
    for (const [id, time] of Object.entries(state)) {
      if (now - time > 30 * 86_400_000) delete state[id];
    }
    for (const id of ids as string[]) state[id] = now;
    const path = statePath();
    await mkdir(dirname(path), { recursive: true });
    const temporary = path + '.' + randomUUID() + '.tmp';
    try {
      await writeFile(temporary, JSON.stringify(state, null, 2) + '\n', {
        mode: 0o600,
        flag: 'wx',
      });
      await rename(temporary, path);
    } finally {
      await rm(temporary, { force: true });
    }
    return { acknowledged: new Set(ids as string[]).size };
  });
  ackQueue = operation.catch(() => undefined);
  return operation;
}

async function execute(operation: Operation, input: unknown, now = Date.now()) {
  const q = parseQuery(input);
  const pendingOnly =
    object(input).pendingOnly === true || object(input).pendingOnly === 'true';
  const step = INTERVAL_MS[q.interval];
  const end = Math.floor(now / step) * step;
  const start = end - q.lookback * step;
  const markets: Market[] = [];
  const candles: Candle[] = [];
  const errors: {
    exchange: Exchange;
    asset: string;
    error?: string;
    missingCandles: number;
  }[] = [];

  // Exchanges run concurrently; each exchange receives sequential requests.
  await Promise.all(
    q.exchanges.map(async (exchange) => {
      for (const asset of q.assets) {
        const s: Series = { exchange, asset, interval: q.interval };
        try {
          const data = await cachedDownload(s, start, end);
          const market = summarise(s, data, end);
          if (market) markets.push(market);
          if (operation === 'candles') candles.push(...data.candles);
          if (data.error || data.missing.length || !market) {
            errors.push({
              exchange,
              asset,
              ...(data.error ? { error: data.error } : {}),
              missingCandles: data.missing.length,
            });
          }
        } catch (error) {
          errors.push({
            exchange,
            asset,
            error: errorMessage(error),
            missingCandles: q.lookback,
          });
        }
      }
    }),
  );

  const order = (a: { exchange: Exchange; asset?: string }): number =>
    q.exchanges.indexOf(a.exchange) * 10 +
    (a.asset === undefined ? 0 : q.assets.indexOf(a.asset));
  markets.sort((a, b) => order(a) - order(b));
  errors.sort((a, b) => order(a) - order(b));
  const events = markets.flatMap((m) => {
    const event = operation === 'alerts' ? eventFor(m, q, end) : null;
    return event ? [event] : [];
  });
  await ackQueue;
  const acknowledged =
    pendingOnly && operation === 'alerts' ? await loadAcknowledged() : {};
  const filtered = events.filter((e) => !Object.hasOwn(acknowledged, e.id));
  return {
    operation,
    environment: testnet ? 'hyperliquid-testnet' : 'mainnet',
    generatedAt: new Date(now).toISOString(),
    windowStart: new Date(start).toISOString(),
    windowEnd: new Date(end).toISOString(),
    complete: errors.length === 0,
    items:
      operation === 'alerts'
        ? filtered
        : operation === 'candles'
          ? candles
          : markets,
    suppressed: events.length - filtered.length,
    errors,
  };
}

function workflow(kind: string, url: string, q: Query) {
  const schedule = kind === 'report';
  const triggerName = schedule ? 'Every hour' : 'Every 15 minutes';
  const requestName = schedule
    ? 'Read crypto market data'
    : 'Read crypto alerts';
  const body = {
    assets: q.assets,
    exchanges: q.exchanges,
    interval: q.interval,
    lookback: q.lookback,
    ...(schedule
      ? {}
      : {
          condition: q.condition,
          threshold: q.threshold,
          pendingOnly: true,
        }),
  };
  const nodes = [
    {
      parameters: {
        rule: {
          interval: [
            schedule
              ? { field: 'hours', hoursInterval: 1 }
              : { field: 'minutes', minutesInterval: 15 },
          ],
        },
      },
      id: randomUUID(),
      name: triggerName,
      type: 'n8n-nodes-base.scheduleTrigger',
      typeVersion: 1.2,
      position: [0, 0],
    },
    {
      parameters: {
        method: 'POST',
        url: new URL(schedule ? '/v1/snapshot' : '/v1/alerts', url).href,
        authentication: 'genericCredentialType',
        genericAuthType: 'httpHeaderAuth',
        sendBody: true,
        specifyBody: 'json',
        jsonBody: JSON.stringify(body, null, 2),
        options: { timeout: 120_000 },
      },
      id: randomUUID(),
      name: requestName,
      type: 'n8n-nodes-base.httpRequest',
      typeVersion: 4.2,
      position: [240, 0],
    },
    {
      parameters: { fieldToSplitOut: 'items', options: {} },
      id: randomUUID(),
      name: 'Split into items',
      type: 'n8n-nodes-base.splitOut',
      typeVersion: 1,
      position: [480, 0],
    },
  ];
  const connections = {
    [triggerName]: {
      main: [[{ node: requestName, type: 'main', index: 0 }]],
    },
    [requestName]: {
      main: [[{ node: 'Split into items', type: 'main', index: 0 }]],
    },
  };
  return {
    name: schedule
      ? 'Hourly crypto market report with Siebly'
      : 'Crypto price alerts with Siebly',
    nodes,
    connections,
    active: false,
    settings: { executionOrder: 'v1' },
    pinData: {},
  };
}

function tokenHash(token: string): Buffer {
  return createHash('sha256').update(token).digest();
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk)
      ? chunk
      : Buffer.from(chunk as Uint8Array);
    size += buffer.length;
    if (size > 32_768) throw new InputError('Request body exceeds 32 KB');
    chunks.push(buffer);
  }
  const content = Buffer.concat(chunks).toString('utf8');
  if (!content.trim()) return {};
  try {
    return JSON.parse(content) as unknown;
  } catch {
    throw new InputError('Request body must be valid JSON');
  }
}

async function serve() {
  const port = numberOption(cli.port, 'port', 8787, 0, 65535, true);
  const host = cli.host ?? '127.0.0.1';
  if (!['127.0.0.1', '0.0.0.0'].includes(host)) {
    throw new InputError('--host must be 127.0.0.1 or 0.0.0.0');
  }
  const configured = process.env.CRYPTO_N8N_TOKEN;
  if (configured !== undefined && configured.length < 24) {
    throw new InputError(
      'CRYPTO_N8N_TOKEN must contain at least 24 characters',
    );
  }
  if (host === '0.0.0.0' && !configured) {
    throw new InputError('Set CRYPTO_N8N_TOKEN before listening on 0.0.0.0');
  }
  const token =
    configured ??
    randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', '');
  const expected = tokenHash(token);
  let active = 0;

  const server = createServer(async (req, res) => {
    const send = (status: number, value: unknown) => {
      if (res.headersSent) return;
      res.writeHead(status, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      });
      res.end(JSON.stringify(value));
    };
    let admitted = false;
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (req.method === 'GET' && url.pathname === '/health') {
        send(200, { status: 'ok' });
        return;
      }
      const auth = req.headers.authorization ?? '';
      const supplied = auth.startsWith('Bearer ') ? auth.slice(7) : '';
      if (!timingSafeEqual(expected, tokenHash(supplied))) {
        send(401, { error: 'A valid bearer token is required' });
        return;
      }
      if (req.method === 'GET' && url.pathname === '/v1/exchanges') {
        send(200, {
          exchanges: available.map((exchange) => ({
            exchange,
            quote: quotes[exchange],
          })),
        });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/v1/ack') {
        send(200, await acknowledge(await readBody(req)));
        return;
      }
      const match = /^\/v1\/(snapshot|alerts|candles|batch)$/.exec(
        url.pathname,
      );
      if (!match) {
        send(404, { error: 'Endpoint not found' });
        return;
      }
      if (req.method !== 'GET' && req.method !== 'POST') {
        res.setHeader('allow', 'GET, POST');
        send(405, { error: 'Use GET or POST' });
        return;
      }
      if (active >= 4) {
        res.setHeader('retry-after', '5');
        send(429, { error: 'Too many concurrent requests; retry shortly' });
        return;
      }
      active++;
      admitted = true;
      let input: unknown;
      if (req.method === 'POST') {
        input = await readBody(req);
      } else {
        const entries: Record<string, string> = Object.create(null) as Record<
          string,
          string
        >;
        for (const [key, value] of url.searchParams) {
          if (Object.hasOwn(entries, key)) {
            throw new InputError('Repeated query parameter: ' + key);
          }
          entries[key] = value;
        }
        input = entries;
      }
      const operation = match[1];
      if (operation === 'batch') {
        if (req.method !== 'POST') {
          throw new InputError('Send batch requests with POST');
        }
        const body = object(input);
        for (const key of Object.keys(body)) {
          if (key !== 'requests')
            throw new InputError('Unknown option: ' + key);
        }
        const requests = body.requests;
        if (
          !Array.isArray(requests) ||
          requests.length < 1 ||
          requests.length > 5
        ) {
          throw new InputError('requests must contain one to five queries');
        }
        const parsed = requests.map((request: unknown) => {
          const item = object(request);
          for (const key of Object.keys(item)) {
            if (key !== 'operation' && key !== 'query') {
              throw new InputError('Unknown batch option: ' + key);
            }
          }
          const op = item.operation;
          if (op !== 'snapshot' && op !== 'alerts' && op !== 'candles') {
            throw new InputError('Invalid batch operation');
          }
          const query = item.query ?? {};
          parseQuery(query);
          return { op: op as Operation, query };
        });
        const now = Date.now();
        const results = [];
        for (const item of parsed) {
          results.push(await execute(item.op, item.query, now));
        }
        send(200, { results });
        return;
      }
      const result = await execute(operation as Operation, input);
      send(200, result);
    } catch (error) {
      if (error instanceof InputError) send(400, { error: error.message });
      else {
        console.error(errorMessage(error));
        send(500, { error: 'The request could not be completed' });
      }
    } finally {
      if (admitted) active--;
    }
  });
  server.requestTimeout = 120_000;
  server.headersTimeout = 15_000;
  await new Promise<void>((done, reject) => {
    server.once('error', reject);
    server.listen(port, host, done);
  });
  const address = server.address();
  const actualPort =
    address !== null && typeof address !== 'string' ? address.port : port;
  console.error('Listening on http://' + host + ':' + actualPort);
  if (!configured) console.error('Bearer token: ' + token);
}

async function output(value: unknown) {
  const text = JSON.stringify(value, null, 2) + '\n';
  if (cli.out) {
    await mkdir(dirname(resolve(cli.out)), { recursive: true });
    await writeFile(cli.out, text, { flag: 'wx' });
    console.error('Saved ' + cli.out);
  } else {
    process.stdout.write(text);
  }
}

async function main() {
  const command = positionals[0] ?? 'snapshot';
  if (cli.help) {
    console.log(
      'Usage: node crypto-n8n.mts [snapshot|alerts|candles|workflow|serve] [options]\n' +
        'Options: --assets BTC,ETH --exchanges hyperliquid,binance --interval 1h\n' +
        '  --lookback 24 --condition move|above|below|volume|rsi --threshold 1\n' +
        '  --pendingOnly --out file.json --state state.json --testnet\n' +
        '  --port 8787 --host 127.0.0.1 --workflow report|alerts --url http://127.0.0.1:8787',
    );
    return;
  }
  if (positionals.length > 1) throw new InputError('Use one command only');
  if (command === 'serve') {
    await serve();
    return;
  }
  const input: Record<string, unknown> = {};
  for (const key of [
    'assets',
    'exchanges',
    'interval',
    'lookback',
    'condition',
    'threshold',
    'pendingOnly',
  ] as const) {
    if (cli[key] !== undefined) input[key] = cli[key];
  }
  const q = parseQuery(input);
  if (command === 'workflow') {
    const kind = cli.workflow ?? 'alerts';
    if (kind !== 'report' && kind !== 'alerts') {
      throw new InputError('--workflow must be report or alerts');
    }
    const url = new URL(cli.url ?? 'http://127.0.0.1:8787');
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      url.username ||
      url.password
    ) {
      throw new InputError(
        '--url must be an HTTP or HTTPS URL without credentials',
      );
    }
    await output(workflow(kind, url.href, q));
    return;
  }
  if (command !== 'snapshot' && command !== 'alerts' && command !== 'candles') {
    throw new InputError('Unknown command: ' + command);
  }
  const result = await execute(command, input);
  await output(result);
  if (!result.complete) process.exitCode = 2;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().catch((error: unknown) => {
    console.error(errorMessage(error));
    process.exitCode = 1;
  });
}
