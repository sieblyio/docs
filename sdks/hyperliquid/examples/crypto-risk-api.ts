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
    weights: { type: 'string' },
    capital: { type: 'string' },
    confidence: { type: 'string' },
    horizon: { type: 'string' },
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

interface Settings {
  assets: string[];
  exchanges: Exchange[];
  interval: Interval;
  lookback: number;
  weights: number[];
  capital: number;
  confidence: 0.9 | 0.95 | 0.975 | 0.99;
  horizon: number;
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
const average = (values: number[]): number =>
  values.reduce((sum, value) => sum + value, 0) / values.length;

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
  'weights',
  'capital',
  'confidence',
  'horizon',
];
const downloadNames = ['assets', 'exchanges', 'interval', 'lookback'];

function parseSettings(q: URLSearchParams): Settings {
  for (const key of q.keys()) {
    if (!settingNames.includes(key)) throw new Error('Unknown option: ' + key);
    if (q.getAll(key).length > 1) throw new Error('Repeated option: ' + key);
  }
  const assets = list(q.get('assets') ?? 'BTC,ETH,SOL', 'assets').map((a) =>
    a.toUpperCase(),
  );
  if (assets.length > 6) throw new Error('Choose at most six assets');
  if (new Set(assets).size !== assets.length)
    throw new Error('Assets must be unique');
  for (const a of assets)
    if (!/^[A-Z0-9]{1,15}$/.test(a)) throw new Error('Invalid asset: ' + a);

  const exchanges = [
    ...new Set(
      list(q.get('exchanges') ?? available.join(','), 'exchanges').map((e) => {
        if (!isExchange(e) || !available.includes(e))
          throw new Error('Unsupported exchange for this network: ' + e);
        return e;
      }),
    ),
  ];
  const interval = q.get('interval') ?? '1h';
  if (!isInterval(interval))
    throw new Error(
      'interval must be one of ' + Object.keys(INTERVAL_MS).join(', '),
    );

  const lookback = real(q, 'lookback', 168, 30, 300, true);
  const horizon = real(q, 'horizon', 1, 1, 30, true);
  const minimum = horizon === 1 ? 20 : 10;
  if (lookback - horizon < minimum)
    throw new Error(
      'lookback must provide at least ' +
        minimum +
        ' returns for the chosen horizon',
    );

  const rawWeights = q.has('weights')
    ? list(required(q.get('weights'), 'Missing weights'), 'weights').map(
        (v) => {
          const n = Number(v);
          if (!Number.isFinite(n) || Math.abs(n) > 100)
            throw new Error(
              'Each weight must be a finite number between -100 and 100',
            );
          return n;
        },
      )
    : assets.map(() => 1);
  if (rawWeights.length !== assets.length)
    throw new Error('Provide one weight for each asset');
  const total = rawWeights.reduce((sum, w) => sum + Math.abs(w), 0);
  if (total === 0) throw new Error('At least one weight must be non-zero');

  const confidenceRaw = q.get('confidence') ?? '0.95';
  const confidence = ([0.9, 0.95, 0.975, 0.99] as const).find(
    (c) => String(c) === confidenceRaw,
  );
  if (confidence === undefined)
    throw new Error('confidence must be 0.9, 0.95, 0.975 or 0.99');

  return {
    assets,
    exchanges,
    interval,
    lookback,
    weights: rawWeights.map((w) => w / total),
    capital: real(q, 'capital', 10000, 1, 1_000_000_000),
    confidence,
    horizon,
  };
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

const zScores: Record<Settings['confidence'], number> = {
  0.9: 1.281551565545,
  0.95: 1.644853626951,
  0.975: 1.95996398454,
  0.99: 2.326347874041,
};

function tailRisk(losses: number[], confidence: number) {
  if (!losses.length) throw new Error('No observations for risk calculation');
  const ascending = [...losses].sort((a, b) => a - b);
  const rank = Math.min(
    ascending.length,
    Math.max(1, Math.ceil(confidence * ascending.length - 1e-10)),
  );
  const varFraction = required(ascending[rank - 1], 'Missing loss quantile');
  const descending = [...ascending].reverse();
  const tailMass = (1 - confidence) * losses.length;
  let remaining = tailMass;
  let total = 0;
  for (const loss of descending) {
    if (remaining <= 1e-10) break;
    const used = Math.min(1, remaining);
    total += used * loss;
    remaining -= used;
  }
  return { varFraction, expectedShortfallFraction: total / tailMass };
}

function covariance(a: number[], b: number[]): number {
  const ma = average(a);
  const mb = average(b);
  let sum = 0;
  for (let i = 0; i < a.length; i++)
    sum += ((a[i] ?? 0) - ma) * ((b[i] ?? 0) - mb);
  return sum / (a.length - 1);
}

interface Period {
  start: number;
  end: number;
  returns: number[];
  portfolio: number;
}

function analyseExchange(exchange: Exchange, data: DataSet, s: Settings) {
  const maps = s.assets.map((asset) => {
    const d = data.downloads.find(
      (item) => item.exchange === exchange && item.asset === asset,
    );
    return new Map((d?.candles ?? []).map((c) => [c.timestamp, c.close]));
  });
  const first = maps[0] ?? new Map<number, number>();
  const times = [...first.keys()]
    .filter((time) => maps.every((m) => m.has(time)))
    .sort((a, b) => a - b);
  const common = new Set(times);
  const step = INTERVAL_MS[s.interval];

  function periods(horizon: number): Period[] {
    const result: Period[] = [];
    for (const end of times) {
      const start = end - horizon * step;
      if (!common.has(start)) continue;
      let contiguous = true;
      for (let t = start + step; t < end; t += step) {
        if (!common.has(t)) {
          contiguous = false;
          break;
        }
      }
      if (!contiguous) continue;
      const returns = maps.map(
        (m) =>
          required(m.get(end), 'Missing ending price') /
            required(m.get(start), 'Missing starting price') -
          1,
      );
      result.push({
        start,
        end,
        returns,
        portfolio: returns.reduce(
          (sum, r, i) => sum + r * (s.weights[i] ?? 0),
          0,
        ),
      });
    }
    return result;
  }

  const single = periods(1);
  const holding = s.horizon === 1 ? single : periods(s.horizon);
  const minimum = s.horizon === 1 ? 20 : 10;
  if (single.length < 20 || holding.length < minimum) {
    throw new Error(
      exchange +
        ' has insufficient aligned candles: ' +
        single.length +
        ' single-interval returns and ' +
        holding.length +
        ' holding-period returns',
    );
  }

  const losses = holding.map((p) => -p.portfolio);
  const historical = tailRisk(losses, s.confidence);
  const portfolioReturns = holding.map((p) => p.portfolio);
  const mean = average(portfolioReturns);
  const deviation = Math.sqrt(
    Math.max(0, covariance(portfolioReturns, portfolioReturns)),
  );
  const z = zScores[s.confidence];
  const density = Math.exp(-0.5 * z * z) / Math.sqrt(2 * Math.PI);
  const parametricVar = -mean + z * deviation;
  const parametricEs = -mean + (deviation * density) / (1 - s.confidence);
  const amount = (fraction: number) => ({
    percent: fraction * 100,
    amount: fraction * s.capital,
  });

  const assetReturns = s.assets.map((_, i) =>
    single.map((p) => required(p.returns[i], 'Missing asset return')),
  );
  const matrix = assetReturns.map((a) =>
    assetReturns.map((b) => covariance(a, b)),
  );
  const marginal = matrix.map((row) =>
    row.reduce((sum, value, j) => sum + value * (s.weights[j] ?? 0), 0),
  );
  const variance = Math.max(
    0,
    marginal.reduce((sum, value, i) => sum + value * (s.weights[i] ?? 0), 0),
  );
  const portfolioDeviation = Math.sqrt(variance);
  const annualFactor = Math.sqrt((365 * 86_400_000) / step);

  const assets = s.assets.map((asset, i) => {
    const values = required(assetReturns[i], 'Missing asset series');
    const weight = required(s.weights[i], 'Missing weight');
    const assetDeviation = Math.sqrt(Math.max(0, matrix[i]?.[i] ?? 0));
    const standaloneReturns =
      s.horizon === 1
        ? values
        : holding.map((p) => required(p.returns[i], 'Missing holding return'));
    const standalone = tailRisk(
      standaloneReturns.map((r) => -weight * r),
      s.confidence,
    );
    const component =
      portfolioDeviation > 1e-15
        ? (weight * (marginal[i] ?? 0)) / portfolioDeviation
        : 0;
    return {
      asset,
      weight,
      positionValue: weight * s.capital,
      latestPrice: required(
        maps[i]?.get(required(times[times.length - 1], 'Missing time')),
        'Missing latest price',
      ),
      annualisedVolatilityPercent: assetDeviation * annualFactor * 100,
      standaloneHistoricalVaR: standalone.varFraction * s.capital,
      annualisedVolatilityContributionPercent: component * annualFactor * 100,
      riskSharePercent:
        variance > 1e-24
          ? ((weight * (marginal[i] ?? 0)) / variance) * 100
          : null,
    };
  });

  const beginning = required(times[0], 'Missing starting time');
  let peak = s.capital;
  let maxDrawdown = 0;
  const equity = times.map((time) => {
    let change = 0;
    maps.forEach((m, i) => {
      const initial = required(m.get(beginning), 'Missing initial price');
      const current = required(m.get(time), 'Missing current price');
      change += (s.weights[i] ?? 0) * (current / initial - 1);
    });
    const value = s.capital * (1 + change);
    peak = Math.max(peak, value);
    if (peak > 0) maxDrawdown = Math.max(maxDrawdown, (peak - value) / peak);
    return { time: iso(time + step), value };
  });

  function scenario(name: string, shocks: number[]) {
    const details = s.assets.map((asset, i) => {
      const shock = shocks[i] ?? 0;
      return {
        asset,
        priceChangePercent: shock * 100,
        pnl: s.capital * (s.weights[i] ?? 0) * shock,
      };
    });
    const pnl = details.reduce((sum, d) => sum + d.pnl, 0);
    return {
      name,
      pnl,
      portfolioValue: s.capital + pnl,
      changePercent: (pnl / s.capital) * 100,
      details,
    };
  }
  const worst = required(
    [...holding].sort((a, b) => a.portfolio - b.portfolio)[0],
    'Missing worst period',
  );
  const stress = [
    ...[-0.1, -0.2, -0.5, 0.2, 0.5].map((shock) =>
      scenario(
        'All assets ' + (shock > 0 ? '+' : '') + shock * 100 + '%',
        s.assets.map(() => shock),
      ),
    ),
    ...s.assets.map((asset, i) =>
      scenario(
        asset + ' falls 30%, other assets unchanged',
        s.assets.map((_, j) => (i === j ? -0.3 : 0)),
      ),
    ),
    scenario(
      'Worst observed period ending ' + iso(worst.end + step),
      worst.returns,
    ),
  ];

  const individualVaR = assets.reduce(
    (sum, a) => sum + a.standaloneHistoricalVaR,
    0,
  );
  return {
    exchange,
    from: iso(beginning + step),
    to: iso(required(times[times.length - 1], 'Missing end') + step),
    alignedCandles: times.length,
    observations: holding.length,
    historicalVaR: amount(historical.varFraction),
    historicalExpectedShortfall: amount(historical.expectedShortfallFraction),
    parametricVaR: amount(parametricVar),
    parametricExpectedShortfall: amount(parametricEs),
    annualisedVolatilityPercent: portfolioDeviation * annualFactor * 100,
    maxDrawdownPercent: maxDrawdown * 100,
    differenceFromSumOfStandaloneVaR:
      individualVaR - historical.varFraction * s.capital,
    worstPeriod: {
      from: iso(worst.start + step),
      to: iso(worst.end + step),
      ...amount(-worst.portfolio),
    },
    assets,
    stress,
    equity,
  };
}

type ExchangeRisk = ReturnType<typeof analyseExchange>;
interface Report {
  network: DataSet['network'];
  end: string;
  interval: Interval;
  capital: number;
  confidence: number;
  horizon: number;
  complete: boolean;
  exchanges: ExchangeRisk[];
  errors: Array<{ exchange: Exchange; asset: string | null; message: string }>;
  missing: Array<{ exchange: Exchange; asset: string; candles: number }>;
}

function analyse(data: DataSet, s: Settings): Report {
  const errors: Report['errors'] = [];
  const missing: Report['missing'] = [];
  for (const exchange of s.exchanges) {
    for (const asset of s.assets) {
      const d = data.downloads.find(
        (item) => item.exchange === exchange && item.asset === asset,
      );
      if (!d) {
        errors.push({
          exchange,
          asset,
          message: 'Market is absent from the saved dataset',
        });
        continue;
      }
      d.candles.forEach(validateCandle);
      if (d.error) errors.push({ exchange, asset, message: d.error });
      else if (!d.candles.length)
        errors.push({ exchange, asset, message: 'No candles returned' });
      if (d.missing.length)
        missing.push({ exchange, asset, candles: d.missing.length });
    }
  }
  const exchanges: ExchangeRisk[] = [];
  for (const exchange of s.exchanges) {
    try {
      exchanges.push(analyseExchange(exchange, data, s));
    } catch (error) {
      errors.push({ exchange, asset: null, message: errorMessage(error) });
    }
  }
  return {
    network: data.network,
    end: iso(data.end),
    interval: s.interval,
    capital: s.capital,
    confidence: s.confidence,
    horizon: s.horizon,
    complete: errors.length === 0 && missing.length === 0,
    exchanges,
    errors,
    missing,
  };
}

function escapeHtml(value: string | number): string {
  return String(value).replace(/[&<>"']/g, (c) => {
    const entities: Record<string, string> = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    };
    return entities[c] ?? c;
  });
}

function table(
  headers: string[],
  rows: Array<Array<string | number | null>>,
): string {
  return (
    '<div class="scroll"><table><thead><tr>' +
    headers.map((h) => '<th>' + escapeHtml(h) + '</th>').join('') +
    '</tr></thead><tbody>' +
    rows
      .map(
        (row) =>
          '<tr>' +
          row
            .map(
              (v) =>
                '<td>' +
                escapeHtml(
                  v === null ? 'n/a' : typeof v === 'number' ? v.toFixed(2) : v,
                ) +
                '</td>',
            )
            .join('') +
          '</tr>',
      )
      .join('') +
    '</tbody></table></div>'
  );
}

function render(report: Report, format: string): string {
  if (format === 'json') return JSON.stringify(report, null, 2) + '\n';
  if (format === 'csv') {
    const rows: Array<Array<string | number | null>> = [
      [
        'exchange',
        'end',
        'interval',
        'horizon',
        'confidence',
        'capital',
        'observations',
        'historical_var',
        'historical_expected_shortfall',
        'parametric_var',
        'parametric_expected_shortfall',
        'annualised_volatility_percent',
        'max_drawdown_percent',
        'complete',
      ],
    ];
    for (const e of report.exchanges) {
      rows.push([
        e.exchange,
        report.end,
        report.interval,
        report.horizon,
        report.confidence,
        report.capital,
        e.observations,
        e.historicalVaR.amount,
        e.historicalExpectedShortfall.amount,
        e.parametricVaR.amount,
        e.parametricExpectedShortfall.amount,
        e.annualisedVolatilityPercent,
        e.maxDrawdownPercent,
        String(report.complete),
      ]);
    }
    return rows.map((row) => row.map(csvCell).join(',')).join('\n') + '\n';
  }
  if (format !== 'html') throw new Error('format must be json, csv or html');
  const summary = table(
    [
      'Exchange',
      'Historical VaR',
      'Expected shortfall',
      'Normal VaR',
      'Normal expected shortfall',
      'Annualised volatility %',
      'Max drawdown %',
    ],
    report.exchanges.map((e) => [
      e.exchange,
      e.historicalVaR.amount,
      e.historicalExpectedShortfall.amount,
      e.parametricVaR.amount,
      e.parametricExpectedShortfall.amount,
      e.annualisedVolatilityPercent,
      e.maxDrawdownPercent,
    ]),
  );
  const details = report.exchanges
    .map(
      (e) =>
        '<details><summary>' +
        escapeHtml(e.exchange) +
        ': assets and stress scenarios</summary><h2>' +
        escapeHtml(e.exchange) +
        ' assets</h2>' +
        table(
          [
            'Asset',
            'Weight',
            'Position value',
            'Annualised volatility %',
            'Share of portfolio risk %',
          ],
          e.assets.map((a) => [
            a.asset,
            a.weight,
            a.positionValue,
            a.annualisedVolatilityPercent,
            a.riskSharePercent,
          ]),
        ) +
        '<h3>Stress scenarios</h3>' +
        table(
          ['Scenario', 'Change in value', 'Change %', 'Portfolio value'],
          e.stress.map((x) => [
            x.name,
            x.pnl,
            x.changePercent,
            x.portfolioValue,
          ]),
        ) +
        '</details>',
    )
    .join('');
  const warnings = [
    ...report.errors.map(
      (e) => e.exchange + (e.asset ? ' ' + e.asset : '') + ': ' + e.message,
    ),
    ...report.missing.map(
      (m) => m.exchange + ' ' + m.asset + ': ' + m.candles + ' missing candles',
    ),
  ];
  return (
    '<!doctype html><html lang="en-GB"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>Crypto portfolio risk</title><style>' +
    'body{font-family:system-ui,sans-serif;max-width:1100px;margin:2rem auto;padding:0 1rem;color:#222}' +
    '.scroll{overflow-x:auto}table{border-collapse:collapse;width:100%;margin:1rem 0}' +
    'th,td{border-bottom:1px solid #ddd;padding:.5rem;text-align:right}' +
    'th:first-child,td:first-child{text-align:left}details{margin:1rem 0}summary{cursor:pointer;font-weight:600}' +
    '</style></head><body><h1>Crypto portfolio risk</h1><p>' +
    escapeHtml(report.network) +
    ' data ending ' +
    escapeHtml(report.end) +
    '. Capital ' +
    escapeHtml(report.capital.toFixed(2)) +
    '. Confidence ' +
    escapeHtml(Number((report.confidence * 100).toFixed(1))) +
    '%. Holding period ' +
    escapeHtml(report.horizon) +
    ' candles of ' +
    escapeHtml(report.interval) +
    '. Each row uses the same portfolio on one exchange.</p>' +
    (warnings.length
      ? '<h2>Incomplete data</h2><ul>' +
        warnings.map((w) => '<li>' + escapeHtml(w) + '</li>').join('') +
        '</ul>'
      : '') +
    summary +
    details +
    '<p>Estimates are based on historical prices and are not maximum possible losses.</p>' +
    '</body></html>\n'
  );
}

interface Entry {
  created: number;
  promise: Promise<DataSet>;
}

async function startServer(
  port: number,
  defaults: URLSearchParams,
  saved: DataSet | undefined,
): Promise<void> {
  const cache = new Map<string, Entry>();
  let active = 0;

  async function getData(s: Settings): Promise<DataSet> {
    if (saved) return saved;
    const now = Date.now();
    const key = JSON.stringify([
      s.assets,
      s.exchanges,
      s.interval,
      s.lookback,
      Math.floor(now / INTERVAL_MS[s.interval]),
    ]);
    for (const [k, entry] of cache) {
      if (now - entry.created > 60_000) cache.delete(k);
    }
    const hit = cache.get(key);
    if (hit) return hit.promise;
    if (active >= 2)
      throw new Error('Another download is in progress; try again shortly');
    active++;
    const promise = fetchData(s).finally(() => {
      active--;
    });
    if (cache.size >= 10) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    cache.set(key, { created: now, promise });
    try {
      return await promise;
    } catch (error) {
      cache.delete(key);
      throw error;
    }
  }

  const server = createServer(async (req, res) => {
    const headers = {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy':
        "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
    };
    const json = (status: number, value: unknown) => {
      res.writeHead(status, {
        ...headers,
        'Content-Type': 'application/json; charset=utf-8',
      });
      res.end(JSON.stringify(value) + '\n');
    };
    try {
      const address = server.address();
      const bound =
        address && typeof address === 'object' ? address.port : port;
      const host = req.headers.host;
      if (host !== '127.0.0.1:' + bound && host !== 'localhost:' + bound) {
        json(403, { error: 'Unsupported host' });
        return;
      }
      if (req.method !== 'GET') {
        res.setHeader('Allow', 'GET');
        json(405, { error: 'Use GET' });
        return;
      }
      const url = new URL(req.url ?? '/', 'http://127.0.0.1:' + bound);
      if (url.pathname === '/health') {
        json(200, { status: 'ok' });
        return;
      }
      if (!['/', '/risk', '/risk.csv', '/assets'].includes(url.pathname)) {
        json(404, { error: 'Not found' });
        return;
      }
      const q = new URLSearchParams(defaults);
      for (const key of new Set(url.searchParams.keys())) {
        if (!settingNames.includes(key)) {
          json(400, { error: 'Unknown option: ' + key });
          return;
        }
        if (url.searchParams.getAll(key).length !== 1) {
          json(400, { error: 'Repeated option: ' + key });
          return;
        }
        if (
          saved &&
          downloadNames.includes(key) &&
          url.searchParams.get(key) !== defaults.get(key)
        ) {
          json(400, { error: 'Cannot change ' + key + ' for a saved dataset' });
          return;
        }
        q.set(key, required(url.searchParams.get(key), 'Missing option'));
      }
      if (
        url.searchParams.has('assets') &&
        url.searchParams.get('assets') !== defaults.get('assets') &&
        !url.searchParams.has('weights')
      )
        q.delete('weights');

      let settings: Settings;
      try {
        settings = parseSettings(q);
      } catch (error) {
        json(400, { error: errorMessage(error) });
        return;
      }
      const report = analyse(await getData(settings), settings);
      if (!report.exchanges.length) {
        json(503, {
          error: 'No exchange returned enough data',
          errors: report.errors,
        });
        return;
      }
      if (url.pathname === '/assets') {
        json(200, {
          end: report.end,
          complete: report.complete,
          exchanges: report.exchanges.map((e) => ({
            exchange: e.exchange,
            assets: e.assets,
            stress: e.stress,
          })),
          errors: report.errors,
        });
        return;
      }
      const format =
        url.pathname === '/'
          ? 'html'
          : url.pathname === '/risk.csv'
            ? 'csv'
            : 'json';
      const types: Record<string, string> = {
        html: 'text/html',
        csv: 'text/csv',
        json: 'application/json',
      };
      res.writeHead(200, {
        ...headers,
        'Content-Type': types[format] + '; charset=utf-8',
      });
      res.end(render(report, format));
    } catch (error) {
      if (!res.headersSent) json(503, { error: errorMessage(error) });
      else res.end();
    }
  });
  await new Promise<void>((done, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      done();
    });
  });
  const address = server.address();
  console.error(
    'Crypto risk API listening on http://127.0.0.1:' +
      (address && typeof address === 'object' ? address.port : port),
  );
  const stop = () => {
    server.close();
    server.closeAllConnections();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

async function main(): Promise<void> {
  const command = argsMode.positionals[0] ?? 'report';
  if (cli.help) {
    console.log(
      [
        'Usage: node crypto-risk-api.mts [report|monitor|serve] [options]',
        '--assets BTC,ETH,SOL --exchanges hyperliquid,binance --interval 1h',
        '--lookback 168 --weights 50,30,20 --capital 10000',
        '--confidence 0.95 --horizon 1 --format json|csv|html',
        '--save risk-data.json --input risk-data.json --out risk-report.json',
        '--samples 5 --every 300 --port 8787 --testnet',
      ].join('\n'),
    );
    return;
  }
  if (
    argsMode.positionals.length > 1 ||
    !['report', 'monitor', 'serve'].includes(command)
  )
    throw new Error('Use report, monitor or serve; see --help');

  const saved = cli.input ? await loadData(cli.input) : undefined;
  const q = new URLSearchParams();
  const cliValues: Record<string, unknown> = cli;
  for (const name of settingNames) {
    const value = cliValues[name];
    if (typeof value === 'string') q.set(name, value);
  }
  if (saved) {
    if (testnet && saved.network !== 'testnet')
      throw new Error('The saved dataset is from mainnet');
    if (!saved.downloads.length)
      throw new Error('Saved dataset contains no markets');
    available =
      saved.network === 'testnet'
        ? ['hyperliquid']
        : Object.keys(PAGE_SIZE).filter(isExchange);
    const inferred: Record<string, string> = {
      assets: [...new Set(saved.downloads.map((d) => d.asset))].join(','),
      exchanges: [...new Set(saved.downloads.map((d) => d.exchange))].join(','),
      interval: saved.interval,
    };
    const timestamps = saved.downloads.flatMap((d) => [
      ...d.candles.map((c) => c.timestamp),
      ...d.missing,
    ]);
    const earliest = timestamps.length ? Math.min(...timestamps) : saved.end;
    inferred.lookback = String(
      Math.round((saved.end - earliest) / INTERVAL_MS[saved.interval]),
    );
    for (const [name, value] of Object.entries(inferred)) {
      if (q.has(name) && q.get(name)?.toUpperCase() !== value.toUpperCase())
        throw new Error('Cannot change --' + name + ' when reading saved data');
      q.set(name, value);
    }
  }

  const settings = parseSettings(q);
  const format = cli.format ?? 'json';
  if (!['json', 'csv', 'html'].includes(format))
    throw new Error('format must be json, csv or html');

  const controls = new URLSearchParams();
  for (const name of ['samples', 'every', 'port'] as const) {
    const value = cli[name];
    if (value !== undefined) controls.set(name, value);
  }
  if (
    command !== 'monitor' &&
    (cli.samples !== undefined || cli.every !== undefined)
  )
    throw new Error('--samples and --every are only available with monitor');
  if (command !== 'serve' && cli.port !== undefined)
    throw new Error('--port is only available with serve');

  if (command === 'serve') {
    if (cli.out || cli.save || cli.format)
      throw new Error(
        'The server uses endpoint paths to choose the output format',
      );
    const defaults = new URLSearchParams(q);
    defaults.set('assets', settings.assets.join(','));
    defaults.set('exchanges', settings.exchanges.join(','));
    defaults.set('interval', settings.interval);
    defaults.set('lookback', String(settings.lookback));
    await startServer(
      real(controls, 'port', 8787, 0, 65535, true),
      defaults,
      saved,
    );
    return;
  }

  const files = [cli.input, cli.out, cli.save]
    .filter((p): p is string => p !== undefined)
    .map((p) => resolve(p));
  if (new Set(files).size !== files.length)
    throw new Error('Input, output and saved dataset paths must be different');
  for (const path of [cli.out, cli.save]) {
    if (path !== undefined) {
      try {
        await stat(path);
      } catch (error) {
        if (
          error instanceof Error &&
          'code' in error &&
          error.code === 'ENOENT'
        )
          continue;
        throw error;
      }
      throw new Error('File already exists: ' + path);
    }
  }

  if (command === 'monitor' && (saved || cli.save || format === 'html'))
    throw new Error(
      'Monitoring requires live data, json or csv format, and no --save',
    );

  const samples =
    command === 'monitor' ? real(controls, 'samples', 5, 1, 1000, true) : 1;
  const every = real(controls, 'every', 300, 10, 86400, true);
  for (let i = 0; i < samples; i++) {
    const data = saved ?? (await fetchData(settings));
    const report = analyse(data, settings);
    if (cli.save)
      await writeFile(cli.save, JSON.stringify(data, null, 2) + '\n', {
        flag: 'wx',
      });
    let content = render(report, format);
    if (command === 'monitor') {
      if (format === 'json') content = JSON.stringify(report) + '\n';
      else if (i > 0 && report.exchanges.length)
        content = content.slice(content.indexOf('\n') + 1);
      else if (i > 0) content = '';
    }
    if (cli.out) {
      if (i === 0) await writeFile(cli.out, content, { flag: 'wx' });
      else await appendFile(cli.out, content);
    } else process.stdout.write(content);

    if (!report.complete) {
      console.error(
        'Report is incomplete: ' +
          report.errors.length +
          ' errors; ' +
          report.missing.length +
          ' markets with missing candles',
      );
      if (!report.exchanges.length) process.exitCode = 1;
      else if (process.exitCode !== 1) process.exitCode = 2;
    }
    if (i + 1 < samples) await sleep(every * 1000);
  }
}

main().catch((error: unknown) => {
  console.error(errorMessage(error));
  process.exitCode = 1;
});
