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

function isInterval(value: string): value is Interval {
  return Object.hasOwn(INTERVAL_MS, value);
}

function isExchange(value: string): value is Exchange {
  return Object.hasOwn(PAGE_SIZE, value);
}

function csv(values: (string | number)[]): string {
  return values
    .map((value) => {
      const text = String(value);
      return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
    })
    .join(',');
}

async function main() {
  const allExchanges = Object.keys(PAGE_SIZE).filter(isExchange);
  const { values } = parseArgs({
    options: {
      asset: { type: 'string', default: 'BTC' },
      interval: { type: 'string', default: '1h' },
      start: { type: 'string' },
      end: { type: 'string' },
      count: { type: 'string' },
      exchanges: { type: 'string', default: allExchanges.join(',') },
      csv: { type: 'string', default: 'candles.csv' },
      json: { type: 'string', default: 'candles.json' },
    },
  });

  const assetInput = values.asset.trim();
  if (!/^[A-Za-z0-9]{1,20}$/.test(assetInput)) {
    throw new Error('--asset must be an asset ticker such as BTC, ETH or SOL');
  }
  // Hyperliquid preserves case in some market names, such as kPEPE.
  const asset = /^k[A-Z0-9]+$/.test(assetInput) ? assetInput : assetInput.toUpperCase();
  const interval = values.interval;
  if (!isInterval(interval)) {
    throw new Error('--interval must be one of ' + Object.keys(INTERVAL_MS).join(', '));
  }
  const exchanges = [
    ...new Set(values.exchanges.split(',').map((value) => value.trim().toLowerCase())),
  ].map((value) => {
    if (!isExchange(value)) {
      throw new Error(`Unknown exchange "${value}". Use: ${allExchanges.join(', ')}`);
    }
    return value;
  });

  const step = INTERVAL_MS[interval];
  const now = Date.now();
  const latestClosed = Math.floor(now / step) * step;
  const requestedEnd = values.end === undefined ? latestClosed : parseTime(values.end, 'end');
  const end = Math.min(latestClosed, Math.floor(requestedEnd / step) * step);
  let start: number;
  if (values.start !== undefined) {
    if (values.count !== undefined) throw new Error('Use either --start or --count, not both');
    start = Math.ceil(parseTime(values.start, 'start') / step) * step;
  } else {
    const count = Number(values.count ?? '24');
    if (!Number.isInteger(count) || count < 1)
      throw new Error('--count must be a positive integer');
    start = end - count * step;
  }
  if (start < 0 || start >= end) {
    throw new Error(
      'The range must contain at least one closed candle. Start is inclusive and end is exclusive.',
    );
  }
  const expected = (end - start) / step;
  if (expected > 5000) {
    throw new Error(
      'Download at most 5,000 candles per exchange in one run. Split the range or use a larger interval.',
    );
  }
  if (values.csv === values.json) throw new Error('--csv and --json must use different file names');

  // Five exchanges at a time; each exchange downloads its own pages in sequence.
  const results: Download[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(5, exchanges.length) }, async () => {
      while (next < exchanges.length) {
        const index = next++;
        results[index] = await download(
          { exchange: exchanges[index], asset, interval },
          start,
          end,
        );
      }
    }),
  );

  const lines = ['exchange,symbol,interval,open_time_utc,timestamp,open,high,low,close,volume'];
  for (const result of results) {
    for (const c of result.candles) {
      lines.push(
        csv([
          c.exchange,
          c.symbol,
          c.interval,
          new Date(c.timestamp).toISOString(),
          c.timestamp,
          c.open,
          c.high,
          c.low,
          c.close,
          c.volume,
        ]),
      );
    }
  }
  await writeFile(values.csv, lines.join('\n') + '\n');
  await writeFile(
    values.json,
    JSON.stringify(
      {
        asset,
        interval,
        start: new Date(start).toISOString(),
        end: new Date(end).toISOString(),
        results,
      },
      null,
      2,
    ) + '\n',
  );

  console.log(
    asset,
    interval,
    new Date(start).toISOString(),
    'to',
    new Date(end).toISOString(),
    '(exclusive)',
  );
  console.table(
    results.map((result) => ({
      exchange: result.exchange,
      candles: result.candles.length,
      expected,
      missing: result.missing.length,
      firstMissing: result.missing.length ? new Date(result.missing[0]).toISOString() : '',
      requests: result.requests,
      error: result.error ?? '',
    })),
  );
  console.log(`Saved ${values.csv} and ${values.json}`);
  if (results.some((result) => result.error || result.missing.length > 0)) {
    process.exitCode = 2;
  }
}

main().catch((error) => {
  console.error(errorMessage(error));
  process.exitCode = 1;
});
