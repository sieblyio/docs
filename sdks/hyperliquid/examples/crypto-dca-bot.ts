import { mkdir, open, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { readFile, stat, writeFile } from 'node:fs/promises';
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
    frequency: { type: 'string' },
    amount: { type: 'string' },
    weights: { type: 'string' },
    budget: { type: 'string' },
    format: { type: 'string' },
    out: { type: 'string' },
    save: { type: 'string' },
    input: { type: 'string' },
    state: { type: 'string' },
    cycles: { type: 'string' },
    poll: { type: 'string' },
    port: { type: 'string' },
    testnet: { type: 'boolean' },
    help: { type: 'boolean' },
  },
});
const cli = argsMode.values;
const testnet = cli.testnet ?? false;
let available: Exchange[] = testnet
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

const FREQUENCIES = [
  'hourly',
  'daily',
  'weekly',
  'biweekly',
  'monthly',
] as const;
type Frequency = (typeof FREQUENCIES)[number];
interface Settings {
  assets: string[];
  exchanges: Exchange[];
  interval: Interval;
  lookback: number;
  frequency: Frequency;
  amount: number;
  weights: number[];
  budget: number;
}
interface DataSet {
  network: 'mainnet' | 'testnet';
  interval: Interval;
  end: number;
  downloads: Array<Download & { asset: string }>;
}
function required<T>(value: T | null | undefined, message: string): T {
  if (value === undefined || value === null) throw new Error(message);
  return value;
}
const iso = (time: number): string => new Date(time).toISOString();

function list(value: string, name: string): string[] {
  const values = value.split(',').map((v) => v.trim());
  if (values.some((v) => !v) || values.length > 12)
    throw new Error(
      name + ' must contain between 1 and 12 comma-separated values',
    );
  return values;
}
function real(
  q: URLSearchParams,
  name: string,
  fallback: number,
  min: number,
  max: number,
  whole = false,
): number {
  const raw = q.get(name);
  if (raw === null) return fallback;
  const n = Number(raw);
  if (
    !raw.trim() ||
    !Number.isFinite(n) ||
    n < min ||
    n > max ||
    (whole && !Number.isInteger(n))
  )
    throw new Error(
      name +
        ' must be ' +
        (whole ? 'an integer' : 'a number') +
        ' between ' +
        min +
        ' and ' +
        max,
    );
  return n;
}

const settingNames = [
  'assets',
  'exchanges',
  'interval',
  'lookback',
  'frequency',
  'amount',
  'weights',
  'budget',
];
const DAY = 86_400_000;
const frequencies: Record<Frequency, { interval: Interval; step: number }> = {
  hourly: { interval: '1h', step: 3_600_000 },
  daily: { interval: '1d', step: DAY },
  weekly: { interval: '1d', step: 7 * DAY },
  biweekly: { interval: '1d', step: 14 * DAY },
  monthly: { interval: '1d', step: 28 * DAY },
};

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

function due(time: number, frequency: Frequency): boolean {
  const d = new Date(time);
  if (frequency === 'hourly') return time % INTERVAL_MS['1h'] === 0;
  if (time % DAY !== 0) return false;
  if (frequency === 'daily') return true;
  if (frequency === 'monthly') return d.getUTCDate() === 1;
  if (d.getUTCDay() !== 1) return false;
  if (frequency === 'weekly') return true;
  // 5 January 1970 was a Monday.
  return Math.round((time - 4 * DAY) / (7 * DAY)) % 2 === 0;
}

function nextTime(time: number, frequency: Frequency): number {
  const step = frequency === 'hourly' ? INTERVAL_MS['1h'] : DAY;
  for (
    let t = Math.floor(time / step) * step + step;
    t <= time + 32 * DAY;
    t += step
  ) {
    if (due(t, frequency)) return t;
  }
  throw new Error('Cannot determine the next scheduled purchase');
}

function parseSettings(q: URLSearchParams): Settings {
  for (const key of q.keys()) {
    if (!settingNames.includes(key))
      throw new InputError('Unknown option: ' + key);
    if (q.getAll(key).length > 1)
      throw new InputError('Repeated option: ' + key);
  }
  const frequencyRaw = q.get('frequency') ?? 'weekly';
  const frequency = FREQUENCIES.find((f) => f === frequencyRaw);
  if (!frequency)
    throw new InputError('frequency must be one of ' + FREQUENCIES.join(', '));
  const interval = q.get('interval') ?? frequencies[frequency].interval;
  if (!isInterval(interval))
    throw new InputError(
      'interval must be one of ' + Object.keys(INTERVAL_MS).join(', '),
    );
  if (interval !== frequencies[frequency].interval)
    throw new InputError(
      frequency +
        ' purchases require interval ' +
        frequencies[frequency].interval,
    );

  const assets = list(q.get('assets') ?? 'BTC,ETH', 'assets').map((a) =>
    a.toUpperCase(),
  );
  if (assets.length > 6) throw new InputError('Choose at most six assets');
  if (new Set(assets).size !== assets.length)
    throw new InputError('Assets must be unique');
  for (const a of assets)
    if (!/^[A-Z0-9]{1,15}$/.test(a))
      throw new InputError('Invalid asset: ' + a);

  const exchanges = [
    ...new Set(
      list(q.get('exchanges') ?? available.join(','), 'exchanges').map((e) => {
        if (!isExchange(e) || !available.includes(e))
          throw new InputError('Unsupported exchange for this network: ' + e);
        return e;
      }),
    ),
  ];

  const defaultLookback: Record<Frequency, number> = {
    hourly: 24,
    daily: 30,
    weekly: 90,
    biweekly: 90,
    monthly: 180,
  };
  const lookback = real(
    q,
    'lookback',
    defaultLookback[frequency],
    1,
    200,
    true,
  );
  const rawWeights = q.has('weights')
    ? list(required(q.get('weights'), 'Missing weights'), 'weights').map(
        (v) => {
          const n = Number(v);
          if (!v.trim() || !Number.isFinite(n) || n <= 0 || n > 1_000_000)
            throw new InputError(
              'Each weight must be a positive number up to 1000000',
            );
          return n;
        },
      )
    : assets.map(() => 1);
  if (rawWeights.length !== assets.length)
    throw new InputError('Provide one weight for each asset');
  const total = rawWeights.reduce((sum, w) => sum + w, 0);
  return {
    assets,
    exchanges,
    interval,
    lookback,
    frequency,
    amount: real(q, 'amount', 100, 0.01, 1_000_000),
    weights: rawWeights.map((w) => w / total),
    budget: real(q, 'budget', 10000, 0.01, 1_000_000_000),
  };
}

class InputError extends Error {}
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

interface Purchase {
  scheduled: string;
  exchange: Exchange;
  asset: string;
  symbol: string;
  price: number;
  amount: number;
  quantity: number;
}
interface Mark {
  exchange: Exchange;
  asset: string;
  price: number;
  time: string;
}
interface Holding {
  exchange: Exchange;
  asset: string;
  quote: string;
  purchases: number;
  spent: number;
  quantity: number;
  averagePrice: number | null;
  lastPrice: number | null;
  value: number | null;
  change: number | null;
}
interface ExchangeSummary {
  exchange: Exchange;
  market: 'spot' | 'perpetual';
  quote: string;
  cycles: number;
  spent: number;
  remainingBudget: number;
  value: number | null;
  change: number | null;
  changePercent: number | null;
  lumpSumValue: number | null;
}

function marketType(exchange: Exchange): 'spot' | 'perpetual' {
  return exchange === 'hyperliquid' || exchange === 'htx'
    ? 'perpetual'
    : 'spot';
}
function sum(values: number[]): number {
  return values.reduce((a, b) => a + b, 0);
}
function round(n: number): number {
  return Number(n.toFixed(8));
}
function nearly(a: number): boolean {
  return a <= 1e-8;
}

function holdingsFor(
  purchases: Purchase[],
  marks: Mark[],
  s: Pick<Settings, 'assets' | 'exchanges'>,
): Holding[] {
  return s.exchanges.flatMap((exchange) =>
    s.assets.map((asset) => {
      const bought = purchases.filter(
        (p) => p.exchange === exchange && p.asset === asset,
      );
      const spent = sum(bought.map((p) => p.amount));
      const quantity = sum(bought.map((p) => p.quantity));
      const mark = marks.find(
        (m) => m.exchange === exchange && m.asset === asset,
      );
      const value =
        bought.length === 0 ? 0 : mark ? quantity * mark.price : null;
      return {
        exchange,
        asset,
        quote: quotes[exchange],
        purchases: bought.length,
        spent: round(spent),
        quantity: round(quantity),
        averagePrice: quantity > 0 ? round(spent / quantity) : null,
        lastPrice: mark?.price ?? null,
        value: value === null ? null : round(value),
        change: value === null ? null : round(value - spent),
      };
    }),
  );
}

function totals(
  holdings: Holding[],
  exchange: Exchange,
  purchases: Purchase[],
) {
  const rows = holdings.filter((h) => h.exchange === exchange);
  const spent = sum(
    purchases.filter((p) => p.exchange === exchange).map((p) => p.amount),
  );
  const value = rows.some((h) => h.value === null)
    ? null
    : sum(
        rows.map((h) => {
          const bought = purchases.filter(
            (p) => p.exchange === exchange && p.asset === h.asset,
          );
          return sum(bought.map((p) => p.quantity)) * (h.lastPrice ?? 0);
        }),
      );
  return { spent, value };
}

function latestMarks(data: DataSet): Mark[] {
  return data.downloads.flatMap((d) => {
    const last = d.candles[d.candles.length - 1];
    return last
      ? [
          {
            exchange: d.exchange,
            asset: d.asset,
            price: last.close,
            time: iso(last.timestamp + INTERVAL_MS[last.interval]),
          },
        ]
      : [];
  });
}

function cyclePurchases(
  time: number,
  exchange: Exchange,
  s: Settings,
  prices: Map<string, { price: number; symbol: string }>,
): Purchase[] {
  return s.assets.map((asset, i) => {
    const p = required(prices.get(asset), 'Missing price for ' + asset);
    const amount = s.amount * required(s.weights[i], 'Missing weight');
    return {
      scheduled: iso(time),
      exchange,
      asset,
      symbol: p.symbol,
      price: p.price,
      amount,
      quantity: amount / p.price,
    };
  });
}

export function simulate(data: DataSet, s: Settings) {
  const step = INTERVAL_MS[data.interval];
  const times = new Set<number>();
  for (const d of data.downloads) {
    for (const c of d.candles) times.add(c.timestamp);
    for (const t of d.missing) times.add(t);
  }
  const scheduled = [...times]
    .sort((a, b) => a - b)
    .filter((t) => due(t, s.frequency));
  const purchases: Purchase[] = [];
  const skipped: Array<{
    scheduled: string;
    exchange: Exchange;
    reason: string;
  }> = [];
  const cycles = new Map<Exchange, number>();

  for (const exchange of s.exchanges) {
    let spent = 0;
    const maps = new Map(
      s.assets.map((asset) => [
        asset,
        new Map(
          (
            data.downloads.find(
              (d) => d.exchange === exchange && d.asset === asset,
            )?.candles ?? []
          ).map((c) => [c.timestamp, c] as const),
        ),
      ]),
    );
    for (const time of scheduled) {
      const prices = new Map<string, { price: number; symbol: string }>();
      for (const asset of s.assets) {
        const c = maps.get(asset)?.get(time);
        if (c) prices.set(asset, { price: c.open, symbol: c.symbol });
      }
      if (prices.size !== s.assets.length) {
        skipped.push({
          scheduled: iso(time),
          exchange,
          reason: 'Missing candle for one or more assets',
        });
        continue;
      }
      if (spent + s.amount > s.budget && !nearly(spent + s.amount - s.budget)) {
        skipped.push({
          scheduled: iso(time),
          exchange,
          reason: 'Remaining budget is smaller than the purchase amount',
        });
        continue;
      }
      purchases.push(...cyclePurchases(time, exchange, s, prices));
      spent += s.amount;
      cycles.set(exchange, (cycles.get(exchange) ?? 0) + 1);
    }
  }

  const marks = latestMarks(data);
  const holdings = holdingsFor(purchases, marks, s);
  const exchanges: ExchangeSummary[] = s.exchanges.map((exchange) => {
    const { spent, value } = totals(holdings, exchange, purchases);
    const own = purchases.filter((p) => p.exchange === exchange);
    let lumpSumValue: number | null = 0;
    for (const [i, asset] of s.assets.entries()) {
      const first = own.find((p) => p.asset === asset);
      const mark = marks.find(
        (m) => m.exchange === exchange && m.asset === asset,
      );
      if (!first) continue;
      if (!mark) {
        lumpSumValue = null;
        break;
      }
      if (lumpSumValue !== null)
        lumpSumValue +=
          ((spent * required(s.weights[i], 'Missing weight')) / first.price) *
          mark.price;
    }
    return {
      exchange,
      market: marketType(exchange),
      quote: quotes[exchange],
      cycles: cycles.get(exchange) ?? 0,
      spent: round(spent),
      remainingBudget: round(Math.max(0, s.budget - spent)),
      value: value === null ? null : round(value),
      change: value === null ? null : round(value - spent),
      changePercent:
        value === null || spent === 0
          ? null
          : round(((value - spent) / spent) * 100),
      lumpSumValue: lumpSumValue === null ? null : round(lumpSumValue),
    };
  });
  const errors = data.downloads.flatMap((d) =>
    d.error ? [{ exchange: d.exchange, asset: d.asset, error: d.error }] : [],
  );
  const missing = data.downloads.flatMap((d) => {
    const finalPresent = d.candles.some((c) => c.timestamp === data.end - step);
    return d.missing.length || !finalPresent
      ? [
          {
            exchange: d.exchange,
            asset: d.asset,
            missingCandles: d.missing.length,
            latestCandleMissing: !finalPresent,
          },
        ]
      : [];
  });
  return {
    network: data.network,
    mode: 'simulation' as const,
    frequency: s.frequency,
    interval: data.interval,
    start: times.size ? iso(Math.min(...times)) : null,
    end: iso(data.end),
    amountPerCycle: s.amount,
    budgetPerExchange: s.budget,
    scheduledCycles: scheduled.length,
    complete: errors.length === 0 && missing.length === 0,
    exchanges,
    holdings,
    purchases,
    skipped,
    errors,
    missing,
  };
}
type Report = ReturnType<typeof simulate>;

export function preview(s: Settings, now = Date.now(), count = 5) {
  const schedule = [];
  let allocated = 0;
  let time = now;
  for (let i = 0; i < count; i++) {
    time = nextTime(time, s.frequency);
    const affordable =
      allocated + s.amount <= s.budget ||
      nearly(allocated + s.amount - s.budget);
    if (affordable) allocated += s.amount;
    schedule.push({
      time: iso(time),
      status: affordable ? 'scheduled' : 'budget exceeded',
      purchases: affordable
        ? s.assets.map((asset, j) => ({
            asset,
            amount: round(s.amount * required(s.weights[j], 'Missing weight')),
          }))
        : [],
    });
  }
  return {
    frequency: s.frequency,
    exchanges: s.exchanges,
    amountPerCycle: s.amount,
    budgetPerExchange: s.budget,
    schedule,
  };
}

interface PaperState {
  version: 1;
  network: 'mainnet' | 'testnet';
  plan: string;
  settings: Settings;
  processed: Partial<Record<Exchange, number>>;
  purchases: Purchase[];
  marks: Mark[];
}
function planOf(s: Settings): string {
  return JSON.stringify({
    assets: s.assets,
    exchanges: s.exchanges,
    frequency: s.frequency,
    amount: s.amount,
    weights: s.weights,
    budget: s.budget,
  });
}
function latestDue(now: number, frequency: Frequency): number {
  const step = frequency === 'hourly' ? INTERVAL_MS['1h'] : DAY;
  for (
    let t = Math.floor(now / step) * step;
    t >= now - 32 * DAY - step;
    t -= step
  ) {
    if (due(t, frequency)) return t;
  }
  throw new Error('Cannot determine the current purchase cycle');
}
function absent(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}
async function readState(path: string): Promise<PaperState> {
  const info = await stat(path);
  if (!info.isFile() || info.size > 20_000_000)
    throw new Error('Invalid paper state file');
  const raw: unknown = JSON.parse(await readFile(path, 'utf8'));
  const v = record(raw);
  if (
    v.version !== 1 ||
    (v.network !== 'mainnet' && v.network !== 'testnet') ||
    typeof v.plan !== 'string'
  )
    throw new Error('Invalid paper state file');
  const stored = record(v.settings);
  const storedAssets = arr(stored.assets).map((a) => {
    if (typeof a !== 'string' || !/^[A-Z0-9]{1,15}$/.test(a))
      throw new Error('Invalid saved asset');
    return a;
  });
  const storedExchanges = arr(stored.exchanges).map((e) => {
    if (typeof e !== 'string' || !isExchange(e))
      throw new Error('Invalid saved exchange');
    if (v.network === 'testnet' && e !== 'hyperliquid')
      throw new Error('Invalid saved testnet exchange');
    return e;
  });
  const frequency = FREQUENCIES.find((f) => f === stored.frequency);
  if (!frequency || !storedAssets.length || !storedExchanges.length)
    throw new Error('Invalid saved plan');
  const q = new URLSearchParams({
    assets: storedAssets.join(','),
    exchanges: storedExchanges.join(','),
    frequency,
    amount: String(numeric(stored.amount)),
    budget: String(numeric(stored.budget)),
    weights: arr(stored.weights)
      .map((w) => String(numeric(w)))
      .join(','),
    lookback: String(numeric(stored.lookback)),
  });
  const previous = available;
  let settings: Settings;
  try {
    available =
      v.network === 'testnet'
        ? ['hyperliquid']
        : Object.keys(PAGE_SIZE).filter(isExchange);
    settings = parseSettings(q);
  } finally {
    available = previous;
  }
  if (planOf(settings) !== v.plan)
    throw new Error('Saved paper plan does not match its settings');
  const exchanges = settings.exchanges;
  const checkMarket = (x: Record<string, unknown>) => {
    if (
      typeof x.exchange !== 'string' ||
      !isExchange(x.exchange) ||
      !exchanges.includes(x.exchange)
    )
      throw new Error('Invalid saved exchange');
    if (typeof x.asset !== 'string' || !settings.assets.includes(x.asset))
      throw new Error('Invalid saved asset');
    return { exchange: x.exchange, asset: x.asset };
  };
  const purchases = arr(v.purchases).map((entry): Purchase => {
    const p = record(entry);
    const market = checkMarket(p);
    if (
      typeof p.scheduled !== 'string' ||
      !Number.isFinite(Date.parse(p.scheduled)) ||
      typeof p.symbol !== 'string'
    )
      throw new Error('Invalid saved purchase');
    const price = numeric(p.price),
      amount = numeric(p.amount),
      quantity = numeric(p.quantity);
    if (price <= 0 || amount <= 0 || quantity <= 0)
      throw new Error('Invalid saved purchase values');
    return {
      ...market,
      scheduled: p.scheduled,
      symbol: p.symbol,
      price,
      amount,
      quantity,
    };
  });
  const marks = arr(v.marks).map((entry): Mark => {
    const m = record(entry);
    const market = checkMarket(m);
    const price = numeric(m.price);
    if (
      price <= 0 ||
      typeof m.time !== 'string' ||
      !Number.isFinite(Date.parse(m.time))
    )
      throw new Error('Invalid saved mark');
    return { ...market, price, time: m.time };
  });
  const processed: PaperState['processed'] = {};
  for (const [exchange, time] of Object.entries(record(v.processed))) {
    if (!isExchange(exchange) || !exchanges.includes(exchange))
      throw new Error('Invalid saved cycle');
    processed[exchange] = numeric(time);
  }
  return {
    version: 1,
    network: v.network,
    plan: v.plan,
    settings,
    processed,
    purchases,
    marks,
  };
}

function paperReport(state: PaperState, now = Date.now()) {
  const s = state.settings;
  const holdings = holdingsFor(state.purchases, state.marks, s);
  return {
    mode: 'paper' as const,
    network: state.network,
    frequency: s.frequency,
    amountPerCycle: s.amount,
    budgetPerExchange: s.budget,
    nextScheduled: iso(nextTime(now, s.frequency)),
    exchanges: s.exchanges.map((exchange) => {
      const { spent, value } = totals(holdings, exchange, state.purchases);
      const last = state.processed[exchange];
      return {
        exchange,
        market: marketType(exchange),
        quote: quotes[exchange],
        lastProcessed: last === undefined ? null : iso(last),
        spent: round(spent),
        remainingBudget: round(Math.max(0, s.budget - spent)),
        value: value === null ? null : round(value),
        change: value === null ? null : round(value - spent),
      };
    }),
    holdings,
    purchases: state.purchases,
    marks: state.marks,
  };
}

export async function applyPaper(
  state: PaperState,
  s: Settings,
  now: number,
  load: (exchanges: Exchange[]) => Promise<DataSet> = (exchanges) =>
    fetchData({ ...s, exchanges, lookback: 2 }),
) {
  const cycle = latestDue(now, s.frequency);
  const events: Array<{ exchange: Exchange; status: string; detail?: string }> =
    [];
  const pending: Exchange[] = [];
  for (const exchange of s.exchanges) {
    const spent = sum(
      state.purchases
        .filter((p) => p.exchange === exchange)
        .map((p) => p.amount),
    );
    if ((state.processed[exchange] ?? -1) >= cycle) {
      events.push({ exchange, status: 'already processed' });
    } else if (
      spent + s.amount > s.budget &&
      !nearly(spent + s.amount - s.budget)
    ) {
      events.push({ exchange, status: 'budget reached' });
    } else pending.push(exchange);
  }
  if (pending.length) {
    const data = await load(pending);
    if (data.network !== state.network || data.interval !== s.interval)
      throw new Error('Downloaded data does not match the paper plan');
    for (const exchange of pending) {
      const prices = new Map<string, { price: number; symbol: string }>();
      const details: string[] = [];
      for (const asset of s.assets) {
        const d = data.downloads.find(
          (x) => x.exchange === exchange && x.asset === asset,
        );
        const c = d?.candles.find(
          (x) => x.timestamp === data.end - INTERVAL_MS[data.interval],
        );
        if (c) {
          validateCandle(c);
          prices.set(asset, { price: c.close, symbol: c.symbol });
          const mark = {
            exchange,
            asset,
            price: c.close,
            time: iso(c.timestamp + INTERVAL_MS[c.interval]),
          };
          state.marks = state.marks.filter(
            (m) => m.exchange !== exchange || m.asset !== asset,
          );
          state.marks.push(mark);
        } else
          details.push(
            asset + ': ' + (d?.error ?? 'Latest closed candle is missing'),
          );
      }
      if (prices.size !== s.assets.length) {
        events.push({
          exchange,
          status: 'retry later',
          detail: details.join('; '),
        });
        continue;
      }
      state.purchases.push(...cyclePurchases(cycle, exchange, s, prices));
      state.processed[exchange] = cycle;
      events.push({ exchange, status: 'purchased' });
    }
  }
  return { cycle: iso(cycle), events };
}

function escapeHtml(x: unknown): string {
  return String(x ?? '').replace(/[&<>"']/g, (c) => {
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
function json(value: unknown): string {
  return JSON.stringify(value, null, 2) + '\n';
}
function purchasesCsv(purchases: Purchase[]): string {
  const header = [
    'scheduled',
    'exchange',
    'market',
    'asset',
    'symbol',
    'quote',
    'price',
    'amount',
    'quantity',
  ];
  return (
    [
      header.map(csvCell).join(','),
      ...purchases.map((p) =>
        [
          p.scheduled,
          p.exchange,
          marketType(p.exchange),
          p.asset,
          p.symbol,
          quotes[p.exchange],
          p.price,
          p.amount,
          p.quantity,
        ]
          .map(csvCell)
          .join(','),
      ),
    ].join('\n') + '\n'
  );
}
function htmlReport(report: Report): string {
  const columns = [
    'Exchange',
    'Market',
    'Quote',
    'Cycles',
    'Spent',
    'Value',
    'Change',
    'Lump sum value',
  ];
  const rows = report.exchanges.map((e) => [
    e.exchange,
    e.market,
    e.quote,
    e.cycles,
    e.spent,
    e.value,
    e.change,
    e.lumpSumValue,
  ]);
  return (
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>Crypto DCA simulation</title><style>body{font-family:system-ui,sans-serif;margin:2rem;color:#222}table{border-collapse:collapse}th,td{border:1px solid #ccc;padding:.5rem;text-align:right}th:first-child,td:first-child{text-align:left}</style></head><body>' +
    '<h1>Crypto DCA simulation</h1><p>' +
    escapeHtml(report.frequency) +
    ' purchases, ' +
    escapeHtml(report.start) +
    ' to ' +
    escapeHtml(report.end) +
    ' (' +
    escapeHtml(report.network) +
    ').</p>' +
    '<p>Each exchange is simulated separately in its own quote currency.</p><table><thead><tr>' +
    columns.map((c) => '<th>' + escapeHtml(c) + '</th>').join('') +
    '</tr></thead><tbody>' +
    rows
      .map(
        (row) =>
          '<tr>' +
          row
            .map(
              (c) =>
                '<td>' + escapeHtml(c === null ? 'Unavailable' : c) + '</td>',
            )
            .join('') +
          '</tr>',
      )
      .join('') +
    '</tbody></table><p>Skipped cycles: ' +
    report.skipped.length +
    '. Data errors: ' +
    report.errors.length +
    '.</p></body></html>\n'
  );
}
function render(report: Report, format: string): string {
  if (format === 'csv') return purchasesCsv(report.purchases);
  if (format === 'html') return htmlReport(report);
  return json(report);
}
function control(
  name: 'cycles' | 'poll' | 'port',
  fallback: number,
  min: number,
  max: number,
): number {
  const q = new URLSearchParams();
  const value = cli[name];
  if (value !== undefined) q.set(name, value);
  return real(q, name, fallback, min, max, true);
}
async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (absent(error)) return false;
    throw error;
  }
}
async function saveState(path: string, state: PaperState): Promise<void> {
  const temp = join(dirname(path), '.dca-' + randomUUID() + '.tmp');
  try {
    const handle = await open(temp, 'wx', 0o600);
    try {
      await handle.writeFile(json(state));
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}
async function paperCycle(path: string, s: Settings) {
  await mkdir(dirname(path), { recursive: true });
  const lockPath = path + '.lock';
  let lock;
  try {
    lock = await open(lockPath, 'wx', 0o600);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'EEXIST')
      throw new Error('Paper state is locked: ' + lockPath);
    throw error;
  }
  try {
    const network = testnet ? 'testnet' : 'mainnet';
    const state: PaperState = (await exists(path))
      ? await readState(path)
      : {
          version: 1,
          network,
          plan: planOf(s),
          settings: s,
          processed: {},
          purchases: [],
          marks: [],
        };
    if (state.network !== network || state.plan !== planOf(s))
      throw new Error(
        'The paper state belongs to a different plan or network. Use a different --state file.',
      );
    const now = Date.now();
    const result = await applyPaper(state, s, now);
    await saveState(path, state);
    return { ...result, report: paperReport(state, now) };
  } finally {
    await lock.close();
    await rm(lockPath, { force: true });
  }
}

async function startServer(
  port: number,
  defaults: URLSearchParams,
  saved?: DataSet,
): Promise<void> {
  const cache = new Map<string, { expires: number; value: Promise<DataSet> }>();
  const server = createServer(async (req, res) => {
    const send = (status: number, type: string, body: string) => {
      res.writeHead(status, {
        'Content-Type': type,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy':
          "default-src 'none'; style-src 'unsafe-inline'",
      });
      if (req.method === 'HEAD') res.end();
      else res.end(body);
    };
    try {
      const address = server.address();
      if (!address || typeof address === 'string')
        throw new Error('Server address unavailable');
      const host = req.headers.host;
      if (
        host !== '127.0.0.1:' + address.port &&
        host !== 'localhost:' + address.port
      ) {
        send(
          403,
          'application/json',
          json({ error: 'Use the local server address' }),
        );
        return;
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.setHeader('Allow', 'GET, HEAD');
        send(405, 'application/json', json({ error: 'Method not allowed' }));
        return;
      }
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (
        !['/', '/api/dca', '/api/dca.csv', '/api/schedule'].includes(
          url.pathname,
        )
      ) {
        send(404, 'application/json', json({ error: 'Not found' }));
        return;
      }
      const q = new URLSearchParams(defaults);
      for (const key of new Set(url.searchParams.keys())) {
        if (!settingNames.includes(key))
          throw new InputError('Unknown option: ' + key);
        const values = url.searchParams.getAll(key);
        if (values.length !== 1)
          throw new InputError('Repeated option: ' + key);
        const value = required(values[0], 'Missing option');
        if (
          saved &&
          ['assets', 'exchanges', 'lookback'].includes(key) &&
          q.get(key) !== value
        )
          throw new InputError('Cannot change ' + key + ' for saved data');
        q.set(key, value);
      }
      if (
        url.searchParams.has('frequency') &&
        !url.searchParams.has('interval') &&
        !saved
      )
        q.delete('interval');
      let s: Settings;
      try {
        s = parseSettings(q);
      } catch (error) {
        send(400, 'application/json', json({ error: errorMessage(error) }));
        return;
      }
      if (url.pathname === '/api/schedule') {
        send(200, 'application/json; charset=utf-8', json(preview(s)));
        return;
      }
      let data: DataSet;
      if (saved) {
        if (s.interval !== saved.interval)
          throw new InputError('Cannot change the interval of saved data');
        data = saved;
      } else {
        const key = JSON.stringify([
          s.assets,
          s.exchanges,
          s.interval,
          s.lookback,
        ]);
        let entry = cache.get(key);
        if (!entry || entry.expires < Date.now()) {
          if (cache.size >= 20) {
            const first = cache.keys().next().value;
            if (first !== undefined) cache.delete(first);
          }
          const value = fetchData(s);
          entry = { expires: Date.now() + 30_000, value };
          cache.set(key, entry);
          const current = entry;
          value.catch(() => {
            if (cache.get(key) === current) cache.delete(key);
          });
        }
        data = await entry.value;
      }
      const report = simulate(data, s);
      if (
        report.exchanges.every((e) =>
          s.assets.every(
            (a) =>
              !data.downloads.some(
                (d) =>
                  d.exchange === e.exchange &&
                  d.asset === a &&
                  d.candles.length > 0,
              ),
          ),
        )
      ) {
        send(502, 'application/json', json(report));
        return;
      }
      if (url.pathname === '/')
        send(200, 'text/html; charset=utf-8', htmlReport(report));
      else if (url.pathname === '/api/dca.csv')
        send(200, 'text/csv; charset=utf-8', purchasesCsv(report.purchases));
      else send(200, 'application/json; charset=utf-8', json(report));
    } catch (error) {
      send(
        error instanceof InputError ? 400 : 500,
        'application/json',
        json({ error: errorMessage(error) }),
      );
    }
  });
  await new Promise<void>((done, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      const address = server.address();
      if (address && typeof address !== 'string')
        console.log('Crypto DCA server: http://127.0.0.1:' + address.port);
      done();
    });
  });
  const stop = () => {
    server.close();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

async function main(): Promise<void> {
  const command = argsMode.positionals[0] ?? 'report';
  if (cli.help) {
    console.log(
      [
        'Usage: node crypto-dca-bot.mts [report|preview|paper|status|serve] [options]',
        '--assets BTC,ETH --exchanges hyperliquid,binance --frequency daily',
        '--amount 100 --weights 70,30 --budget 1000 --lookback 90',
        '--format json|csv|html --save dca-data.json --input dca-data.json --out report.json',
        '--state dca-paper.json --cycles 1 --poll 60 --port 8787 --testnet',
      ].join('\n'),
    );
    return;
  }
  if (
    argsMode.positionals.length > 1 ||
    !['report', 'preview', 'paper', 'status', 'serve'].includes(command)
  )
    throw new Error('Use report, preview, paper, status or serve; see --help');

  const allowed: Record<string, string[]> = {
    report: [...settingNames, 'format', 'out', 'save', 'input', 'testnet'],
    preview: [...settingNames, 'cycles', 'format', 'out', 'testnet'],
    paper: [...settingNames, 'state', 'cycles', 'poll', 'out', 'testnet'],
    status: ['state', 'format', 'out', 'testnet'],
    serve: [...settingNames, 'input', 'port', 'testnet'],
  };
  const cliValues: Record<string, unknown> = cli;
  for (const [key, value] of Object.entries(cliValues)) {
    if (
      value !== undefined &&
      key !== 'help' &&
      !required(allowed[command], 'Unknown command').includes(key)
    )
      throw new Error('--' + key + ' is not available with ' + command);
  }
  const format = cli.format ?? 'json';
  const formats =
    command === 'report'
      ? ['json', 'csv', 'html']
      : command === 'status'
        ? ['json', 'csv']
        : ['json'];
  if (!formats.includes(format))
    throw new Error(
      'Supported formats for ' + command + ': ' + formats.join(', '),
    );

  const statePath = resolve(cli.state ?? 'dca-paper.json');
  const files = [
    cli.input,
    cli.out,
    cli.save,
    ...(command === 'paper' ? [statePath, statePath + '.lock'] : []),
  ]
    .filter((p): p is string => p !== undefined)
    .map((p) => resolve(p));
  if (new Set(files).size !== files.length)
    throw new Error('Input, output, dataset and state paths must be different');
  for (const path of [cli.out, cli.save])
    if (path !== undefined && (await exists(path)))
      throw new Error('File already exists: ' + path);

  const output = async (content: string) => {
    if (cli.out) {
      await mkdir(dirname(resolve(cli.out)), { recursive: true });
      await writeFile(cli.out, content, { flag: 'wx' });
    } else process.stdout.write(content);
  };

  if (command === 'status') {
    const state = await readState(statePath);
    if (testnet && state.network !== 'testnet')
      throw new Error('The paper state is from mainnet');
    const report = paperReport(state);
    await output(
      format === 'csv' ? purchasesCsv(state.purchases) : json(report),
    );
    return;
  }

  const saved = cli.input ? await loadData(cli.input) : undefined;
  const q = new URLSearchParams();
  for (const name of settingNames) {
    const value = cliValues[name];
    if (typeof value === 'string') q.set(name, value);
  }

  if (command === 'paper' && (await exists(statePath))) {
    const state = await readState(statePath);
    if (state.network !== (testnet ? 'testnet' : 'mainnet'))
      throw new Error('Use the same network as the saved paper state');
    const previous = state.settings;
    const defaults: Record<string, string> = {
      assets: previous.assets.join(','),
      exchanges: previous.exchanges.join(','),
      frequency: previous.frequency,
      amount: String(previous.amount),
      weights: previous.weights.join(','),
      budget: String(previous.budget),
      lookback: String(previous.lookback),
    };
    for (const [key, value] of Object.entries(defaults))
      if (!q.has(key)) q.set(key, value);
  }

  if (saved) {
    if (!saved.downloads.length)
      throw new Error('Saved dataset contains no markets');
    if (saved.network !== (testnet ? 'testnet' : 'mainnet'))
      throw new Error(
        saved.network === 'testnet'
          ? 'Add --testnet to read this Hyperliquid Testnet dataset'
          : 'The saved dataset is from mainnet',
      );
    const timestamps = saved.downloads.flatMap((d) => [
      ...d.candles.map((c) => c.timestamp),
      ...d.missing,
    ]);
    if (!timestamps.length)
      throw new Error('Saved dataset contains no time range');
    const inferred: Record<string, string> = {
      assets: [...new Set(saved.downloads.map((d) => d.asset))].join(','),
      exchanges: [...new Set(saved.downloads.map((d) => d.exchange))].join(','),
      interval: saved.interval,
      lookback: String(
        Math.round(
          (saved.end - Math.min(...timestamps)) / INTERVAL_MS[saved.interval],
        ),
      ),
    };
    if (!q.has('frequency'))
      q.set('frequency', saved.interval === '1h' ? 'hourly' : 'daily');
    for (const [name, value] of Object.entries(inferred)) {
      if (q.has(name) && q.get(name)?.toUpperCase() !== value.toUpperCase())
        throw new Error('Cannot change --' + name + ' when reading saved data');
      q.set(name, value);
    }
  }

  const s = parseSettings(q);
  if (command === 'preview') {
    await output(json(preview(s, Date.now(), control('cycles', 5, 1, 100))));
    return;
  }
  if (command === 'serve') {
    const defaults = new URLSearchParams({
      assets: s.assets.join(','),
      exchanges: s.exchanges.join(','),
      interval: s.interval,
      lookback: String(s.lookback),
      frequency: s.frequency,
      amount: String(s.amount),
      weights: s.weights.join(','),
      budget: String(s.budget),
    });
    // Saved timestamps are sorted by the first encountered download; override defaults only
    // when the saved data itself defines the same lookback.
    await startServer(control('port', 8787, 0, 65535), defaults, saved);
    return;
  }
  if (command === 'paper') {
    const cycles = control('cycles', 1, 1, 10000);
    const poll = control('poll', 60, 10, 86400);
    const results: Array<Awaited<ReturnType<typeof paperCycle>>> = [];
    let stopped = false;
    const controller = new AbortController();
    const stop = () => {
      stopped = true;
      controller.abort();
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    try {
      for (let i = 0; i < cycles; i++) {
        const result = await paperCycle(statePath, s);
        if (cli.out) results.push(result);
        else
          process.stdout.write(
            cycles === 1 ? json(result) : JSON.stringify(result) + '\n',
          );
        if (result.events.some((e) => e.status === 'retry later'))
          process.exitCode = 2;
        if (i + 1 < cycles) {
          try {
            await sleep(poll * 1000, undefined, { signal: controller.signal });
          } catch (error) {
            if (!stopped) throw error;
          }
        }
        if (stopped) break;
      }
    } finally {
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
    }
    if (cli.out)
      await output(
        json(results.length === 1 && cycles === 1 ? results[0] : results),
      );
    return;
  }

  const data = saved ?? (await fetchData(s));
  const report = simulate(data, s);
  if (cli.save) {
    await mkdir(dirname(resolve(cli.save)), { recursive: true });
    await writeFile(cli.save, json(data), { flag: 'wx' });
  }
  await output(render(report, format));
  if (!data.downloads.some((d) => d.candles.length > 0)) process.exitCode = 1;
  else if (!report.complete) process.exitCode = 2;
  if (!report.complete)
    console.error(
      'Report is incomplete: ' +
        report.errors.length +
        ' errors; ' +
        report.missing.length +
        ' markets with missing candles',
    );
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
