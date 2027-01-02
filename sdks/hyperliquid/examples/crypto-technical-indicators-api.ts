import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname } from 'node:path';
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

type Values = Array<number | null>;

interface Settings {
  sma: number;
  ema: number;
  rsi: number;
  atr: number;
  bollinger: number;
  deviations: number;
}

function sma(values: number[], period: number): Values {
  const out: Values = [];
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i] ?? 0;
    if (i >= period) sum -= values[i - period] ?? 0;
    out.push(i + 1 >= period ? sum / period : null);
  }
  return out;
}

function ema(
  values: number[],
  period: number,
  alpha = 2 / (period + 1),
): Values {
  const out: Values = [];
  let previous: number | null = null;
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    const value = values[i] ?? 0;
    if (previous === null) {
      sum += value;
      if (i === period - 1) previous = sum / period;
    } else {
      previous += alpha * (value - previous);
    }
    out.push(previous);
  }
  return out;
}

function rsi(closes: number[], period: number): Values {
  const out: Values = closes.map(() => null);
  const gains: number[] = [];
  const losses: number[] = [];
  for (let i = 1; i < closes.length; i++) {
    const change = (closes[i] ?? 0) - (closes[i - 1] ?? 0);
    gains.push(Math.max(change, 0));
    losses.push(Math.max(-change, 0));
  }
  const avgGain = ema(gains, period, 1 / period);
  const avgLoss = ema(losses, period, 1 / period);
  for (let i = period - 1; i < gains.length; i++) {
    const gain = avgGain[i];
    const loss = avgLoss[i];
    if (
      gain === null ||
      gain === undefined ||
      loss === null ||
      loss === undefined
    )
      continue;
    out[i + 1] =
      loss === 0 ? (gain === 0 ? 50 : 100) : 100 - 100 / (1 + gain / loss);
  }
  return out;
}

function macd(closes: number[]) {
  const fast = ema(closes, 12);
  const slow = ema(closes, 26);
  const line: Values = closes.map(() => null);
  const signal: Values = closes.map(() => null);
  const histogram: Values = closes.map(() => null);
  const start = line.length >= 26 ? 25 : line.length;
  const available: number[] = [];
  for (let i = start; i < closes.length; i++) {
    const value = (fast[i] ?? 0) - (slow[i] ?? 0);
    line[i] = value;
    available.push(value);
  }
  ema(available, 9).forEach((value, j) => {
    const i = start + j;
    signal[i] = value;
    const l = line[i];
    if (value !== null && l !== null && l !== undefined)
      histogram[i] = l - value;
  });
  return { line, signal, histogram };
}

interface IndicatorRow {
  exchange: Exchange;
  symbol: string;
  interval: Interval;
  time: string;
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  sma: number | null;
  ema: number | null;
  rsi: number | null;
  macd: number | null;
  macdSignal: number | null;
  macdHistogram: number | null;
  bollingerMiddle: number | null;
  bollingerUpper: number | null;
  bollingerLower: number | null;
  atr: number | null;
}

function calculateSegment(candles: Candle[], s: Settings): IndicatorRow[] {
  const closes = candles.map((c) => c.close);
  const averages = sma(closes, s.sma);
  const exponential = ema(closes, s.ema);
  const strength = rsi(closes, s.rsi);
  const momentum = macd(closes);
  const middle = sma(closes, s.bollinger);
  const ranges = candles.map((c, i) => {
    const previous = candles[i - 1];
    return previous
      ? Math.max(
          c.high - c.low,
          Math.abs(c.high - previous.close),
          Math.abs(c.low - previous.close),
        )
      : c.high - c.low;
  });
  const volatility = ema(ranges, s.atr, 1 / s.atr);
  return candles.map((c, i) => {
    const mid = middle[i] ?? null;
    let upper: number | null = null;
    let lower: number | null = null;
    if (mid !== null) {
      let variance = 0;
      for (let j = i - s.bollinger + 1; j <= i; j++)
        variance += ((closes[j] ?? 0) - mid) ** 2;
      const width = s.deviations * Math.sqrt(variance / s.bollinger);
      upper = mid + width;
      lower = mid - width;
    }
    return {
      exchange: c.exchange,
      symbol: c.symbol,
      interval: c.interval,
      time: new Date(c.timestamp).toISOString(),
      timestamp: c.timestamp,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume: c.volume,
      sma: averages[i] ?? null,
      ema: exponential[i] ?? null,
      rsi: strength[i] ?? null,
      macd: momentum.line[i] ?? null,
      macdSignal: momentum.signal[i] ?? null,
      macdHistogram: momentum.histogram[i] ?? null,
      bollingerMiddle: mid,
      bollingerUpper: upper,
      bollingerLower: lower,
      atr: volatility[i] ?? null,
    };
  });
}

export function calculate(
  candles: Candle[],
  settings: Settings,
): IndicatorRow[] {
  const sorted = [
    ...new Map(candles.map((c) => [c.timestamp, c])).values(),
  ].sort((a, b) => a.timestamp - b.timestamp);
  const rows: IndicatorRow[] = [];
  let segment: Candle[] = [];
  for (const c of sorted) {
    const previous = segment[segment.length - 1];
    if (
      previous &&
      c.timestamp - previous.timestamp !== INTERVAL_MS[c.interval]
    ) {
      rows.push(...calculateSegment(segment, settings));
      segment = [];
    }
    segment.push(c);
  }
  rows.push(...calculateSegment(segment, settings));
  return rows;
}

interface Config {
  asset: string;
  interval: Interval;
  exchanges: Exchange[];
  count: number;
  warmup: number;
  end?: number;
  settings: Settings;
}

function integer(
  value: string,
  name: string,
  min: number,
  max: number,
): number {
  const n = Number(value);
  if (!/^\d+$/.test(value) || n < min || n > max)
    throw new Error(name + ' must be an integer from ' + min + ' to ' + max);
  return n;
}

async function collect(config: Config) {
  const step = INTERVAL_MS[config.interval];
  const latestClosed = Math.floor(Date.now() / step) * step;
  const end = config.end ?? latestClosed;
  const start = end - (config.count + config.warmup) * step;
  if (start < 0) throw new Error('The requested range starts before 1970.');

  const results = new Array<{
    exchange: Exchange;
    candles: number;
    missing: number;
    rows: IndicatorRow[];
    error?: string;
  }>(config.exchanges.length);

  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(5, config.exchanges.length) }, async () => {
      while (next < config.exchanges.length) {
        const index = next++;
        const exchange = config.exchanges[index];
        if (!exchange) continue;
        const data = await download(
          { exchange, asset: config.asset, interval: config.interval },
          start,
          end,
        );
        const rows = calculate(data.candles, config.settings).filter(
          (r) => r.timestamp >= end - config.count * step,
        );
        results[index] = {
          exchange,
          candles: data.candles.length,
          missing: data.missing.length,
          rows,
          ...(data.error ? { error: data.error } : {}),
        };
      }
    }),
  );
  return {
    asset: config.asset,
    interval: config.interval,
    start: new Date(end - config.count * step).toISOString(),
    end: new Date(end).toISOString(),
    warmupCandles: config.warmup,
    settings: config.settings,
    results,
  };
}

type Report = Awaited<ReturnType<typeof collect>>;

function selectRows(report: Report, latest: boolean): IndicatorRow[] {
  return report.results.flatMap((r) => (latest ? r.rows.slice(-1) : r.rows));
}

function serialise(report: Report, format: string, latest: boolean): string {
  const rows = selectRows(report, latest);
  if (format === '.json') {
    if (!latest) return JSON.stringify(report, null, 2) + '\n';
    return (
      JSON.stringify(
        {
          ...report,
          results: report.results.map((r) => ({
            ...r,
            rows: r.rows.slice(-1),
          })),
        },
        null,
        2,
      ) + '\n'
    );
  }
  if (format === '.jsonl')
    return rows.map((r) => JSON.stringify(r) + '\n').join('');
  if (format !== '.csv')
    throw new Error('Use a .csv, .json or .jsonl output file.');
  const first = rows[0];
  if (!first) return '';
  const keys = Object.keys(first);
  const escape = (v: unknown): string => {
    if (v === null || v === undefined) return '';
    const s = String(v);
    return /[",\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
  };
  return (
    [
      keys.join(','),
      ...rows.map((r) => {
        const cells = new Map(Object.entries(r));
        return keys.map((k) => escape(cells.get(k))).join(',');
      }),
    ].join('\n') + '\n'
  );
}

function warn(report: Report): boolean {
  let issue = false;
  for (const r of report.results) {
    if (r.error || r.missing || !r.rows.length) {
      issue = true;
      console.error(
        r.exchange +
          ': ' +
          (r.error ? r.error + '; ' : '') +
          r.missing +
          ' missing candle(s), ' +
          r.rows.length +
          ' output row(s).',
      );
    }
  }
  return issue;
}

async function main(): Promise<void> {
  const all = Object.keys(PAGE_SIZE).filter(isExchange);
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      asset: { type: 'string', default: 'BTC' },
      interval: { type: 'string', default: '1h' },
      exchanges: { type: 'string', default: all.join(',') },
      count: { type: 'string', default: '24' },
      warmup: { type: 'string', default: '200' },
      end: { type: 'string' },
      sma: { type: 'string', default: '20' },
      ema: { type: 'string', default: '20' },
      rsi: { type: 'string', default: '14' },
      atr: { type: 'string', default: '14' },
      bollinger: { type: 'string', default: '20' },
      deviations: { type: 'string', default: '2' },
      latest: { type: 'boolean', default: false },
      out: { type: 'string' },
      poll: { type: 'string', default: '60' },
      port: { type: 'string', default: '8787' },
    },
  });
  const command = positionals[0] ?? 'calculate';
  if (
    positionals.length > 1 ||
    !['calculate', 'watch', 'serve'].includes(command)
  )
    throw new Error('Use calculate, watch or serve.');
  const input = v.asset.trim();
  if (!/^[A-Za-z0-9]{1,20}$/.test(input))
    throw new Error('--asset must be an asset ticker such as BTC, ETH or SOL.');
  const asset = /^k[A-Z0-9]+$/.test(input) ? input : input.toUpperCase();
  if (!isInterval(v.interval))
    throw new Error(
      '--interval must be one of ' + Object.keys(INTERVAL_MS).join(', '),
    );
  const interval = v.interval;
  const exchanges = [
    ...new Set(v.exchanges.split(',').map((e) => e.trim().toLowerCase())),
  ].map((e) => {
    if (!isExchange(e)) throw new Error('Unknown exchange: ' + e);
    return e;
  });
  const deviation = Number(v.deviations);
  if (!Number.isFinite(deviation) || deviation <= 0 || deviation > 10)
    throw new Error('--deviations must be greater than 0 and at most 10.');
  const settings: Settings = {
    sma: integer(v.sma, '--sma', 2, 500),
    ema: integer(v.ema, '--ema', 2, 500),
    rsi: integer(v.rsi, '--rsi', 2, 500),
    atr: integer(v.atr, '--atr', 2, 500),
    bollinger: integer(v.bollinger, '--bollinger', 2, 500),
    deviations: deviation,
  };
  const count = integer(v.count, '--count', 1, 2000);
  const warmup = integer(v.warmup, '--warmup', 0, 2000);
  let end: number | undefined;
  if (v.end !== undefined) {
    end = Date.parse(v.end);
    const step = INTERVAL_MS[interval];
    if (
      !/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?Z)?$/.test(v.end) ||
      !Number.isFinite(end)
    )
      throw new Error(
        '--end must be a UTC date or timestamp, for example 2026-12-01T00:00:00Z.',
      );
    if (end % step !== 0 || end > Date.now())
      throw new Error(
        '--end must be aligned to the candle interval and must not be in the future.',
      );
  }
  if (command !== 'calculate' && end !== undefined)
    throw new Error('--end is only available with calculate.');
  const config: Config = {
    asset,
    interval,
    exchanges,
    count,
    warmup,
    settings,
    ...(end !== undefined ? { end } : {}),
  };

  const emit = async (previous?: Map<Exchange, number>): Promise<void> => {
    const report = await collect(config);
    const issue = warn(report);
    if (previous) {
      for (const r of report.results) {
        const last = r.rows[r.rows.length - 1];
        if (!last || previous.get(r.exchange) === last.timestamp) {
          r.rows = [];
        } else {
          const before = previous.get(r.exchange);
          r.rows =
            before === undefined
              ? [last]
              : r.rows.filter((row) => row.timestamp > before);
          previous.set(r.exchange, last.timestamp);
        }
      }
    }
    const output = serialise(
      report,
      v.out && !previous
        ? extname(v.out).toLowerCase()
        : previous
          ? '.jsonl'
          : '.json',
      v.latest && !previous,
    );
    if (v.out && !previous) await writeFile(v.out, output);
    else if (output) process.stdout.write(output);
    if (issue && command === 'calculate') process.exitCode = 2;
  };

  if (command === 'calculate') {
    await emit();
    return;
  }
  if (v.out) throw new Error('--out is only available with calculate.');
  if (command === 'watch') {
    const poll = integer(v.poll, '--poll', 15, 3600);
    const seen = new Map<Exchange, number>();
    for (;;) {
      await emit(seen);
      await sleep(poll * 1000);
    }
  }

  const port = integer(v.port, '--port', 1, 65535);
  let cache: { time: number; promise: Promise<Report> } | undefined;
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (req.method !== 'GET' || url.pathname !== '/indicators') {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Use GET /indicators' }));
        return;
      }
      const format = url.searchParams.get('format') ?? 'json';
      if (!['json', 'jsonl', 'csv'].includes(format)) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'format must be json, jsonl or csv' }));
        return;
      }
      if (!cache || Date.now() - cache.time >= 30_000) {
        const entry = { time: Date.now(), promise: collect(config) };
        cache = entry;
        entry.promise.catch(() => {
          if (cache === entry) cache = undefined;
        });
      }
      const report = await cache.promise;
      const content = serialise(
        report,
        '.' + format,
        url.searchParams.get('latest') === 'true',
      );
      res.writeHead(200, {
        'Content-Type':
          format === 'csv'
            ? 'text/csv; charset=utf-8'
            : format === 'jsonl'
              ? 'application/x-ndjson; charset=utf-8'
              : 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(content);
    } catch (error) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: errorMessage(error) }));
    }
  });
  server.listen(port, '127.0.0.1', () => {
    console.error('Listening on http://127.0.0.1:' + port + '/indicators');
  });
}

main().catch((error: unknown) => {
  console.error(errorMessage(error));
  process.exitCode = 1;
});
