import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, extname } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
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
type View = 'summary' | 'timeline' | 'profile' | 'seasonality' | 'spikes';
type Row = Record<string, string | number | boolean | null>;

interface Config {
  asset: string;
  exchanges: Exchange[];
  interval: Interval;
  count: number;
  lookback: number;
  threshold: number;
  bins: number;
  end?: number;
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}
function ratio(a: number, b: number): number | null {
  return b === 0 ? null : a / b;
}
function share(a: number, b: number): number | null {
  const r = ratio(a, b);
  return r === null ? null : r * 100;
}
function typicalPrice(c: Candle): number {
  return (c.high + c.low + c.close) / 3;
}
function turnover(c: Candle): number {
  return c.volume * typicalPrice(c);
}
function iso(time: number): string {
  return new Date(time).toISOString();
}

export function volumeProfile(candles: Candle[], bins: number): Row[] {
  if (!candles.length) return [];
  const low = Math.min(...candles.map((c) => c.low));
  const high = Math.max(...candles.map((c) => c.high));
  const count = high === low ? 1 : bins;
  const width = count === 1 && high === low ? 0 : (high - low) / count;
  const volumes = Array<number>(count).fill(0);
  const index = (price: number): number =>
    width === 0 ? 0 : Math.min(count - 1, Math.max(0, Math.floor((price - low) / width)));

  for (const c of candles) {
    if (c.high === c.low || width === 0) {
      const i = index(c.low);
      volumes[i] = (volumes[i] ?? 0) + c.volume;
      continue;
    }
    for (let i = index(c.low); i <= index(c.high); i++) {
      const overlap = Math.min(c.high, low + (i + 1) * width) - Math.max(c.low, low + i * width);
      if (overlap > 0) {
        volumes[i] = (volumes[i] ?? 0) + (c.volume * overlap) / (c.high - c.low);
      }
    }
  }
  const total = sum(volumes);
  let poc = 0;
  volumes.forEach((v, i) => {
    if (v > (volumes[poc] ?? 0)) poc = i;
  });
  // Expand a contiguous area around the highest-volume bin to 70% of volume.
  let left = poc;
  let right = poc;
  let included = volumes[poc] ?? 0;
  while (total > 0 && included < total * 0.7) {
    const l = left > 0 ? volumes[left - 1] : undefined;
    const r = right < count - 1 ? volumes[right + 1] : undefined;
    if (l === undefined && r === undefined) break;
    if (r !== undefined && (l === undefined || r >= l)) {
      right++;
      included += r;
    } else if (l !== undefined) {
      left--;
      included += l;
    }
  }
  return volumes.map((volume, i) => ({
    priceFrom: low + i * width,
    priceTo: i === count - 1 ? high : low + (i + 1) * width,
    volume,
    sharePercent: share(volume, total),
    pointOfControl: total > 0 && i === poc,
    valueArea: total > 0 && i >= left && i <= right,
  }));
}

export function buildReport(config: Config, downloads: Download[], start: number, end: number) {
  const step = INTERVAL_MS[config.interval];
  const current = downloads.map((d) => ({
    ...d,
    candles: d.candles.filter((c) => c.timestamp >= start && c.timestamp < end),
    missing: d.missing.filter((t) => t >= start && t < end),
  }));
  const all = current.flatMap((d) => d.candles);
  const previousAll = downloads.flatMap((d) =>
    d.candles.filter((c) => c.timestamp >= start - config.count * step && c.timestamp < start),
  );
  const totalVolume = sum(all.map((c) => c.volume));
  const maps = new Map(
    downloads.map((d) => [d.exchange, new Map(d.candles.map((c) => [c.timestamp, c]))]),
  );

  const summary: Row[] = current.map((d, i) => {
    const previous =
      downloads[i]?.candles.filter(
        (c) => c.timestamp >= start - config.count * step && c.timestamp < start,
      ) ?? [];
    const volume = sum(d.candles.map((c) => c.volume));
    const value = sum(d.candles.map(turnover));
    const previousVolume = sum(previous.map((c) => c.volume));
    const comparable = d.candles.length === config.count && previous.length === config.count;
    return {
      exchange: d.exchange,
      asset: config.asset,
      market: MARKETS[d.exchange],
      quote: ['coinbase', 'kraken', 'hyperliquid'].includes(d.exchange) ? 'USD' : 'USDT',
      candles: d.candles.length,
      expectedCandles: config.count,
      missingCandles: d.missing.length,
      previousCandles: previous.length,
      volume,
      sharePercent: share(volume, totalVolume),
      averageVolume: d.candles.length ? volume / d.candles.length : null,
      estimatedTurnover: value,
      estimatedVwap: ratio(value, volume),
      previousVolume,
      changePercent:
        comparable && previousVolume > 0
          ? ((volume - previousVolume) / previousVolume) * 100
          : null,
      error: d.error ?? null,
    };
  });
  summary.sort((a, b) => Number(b.volume) - Number(a.volume));

  const timeline: Row[] = [];
  const spikes: Row[] = [];
  for (let t = start; t < end; t += step) {
    const candles: Candle[] = [];
    for (const d of downloads) {
      const c = maps.get(d.exchange)?.get(t);
      if (c) candles.push(c);
    }
    const volume = sum(candles.map((c) => c.volume));
    const value = sum(candles.map(turnover));
    timeline.push({
      time: iso(t),
      asset: config.asset,
      exchangesReporting: candles.length,
      volume: candles.length ? volume : null,
      spotVolume: sum(candles.filter((c) => MARKETS[c.exchange] === 'spot').map((c) => c.volume)),
      perpetualVolume: sum(
        candles.filter((c) => MARKETS[c.exchange] === 'perpetual').map((c) => c.volume),
      ),
      estimatedTurnover: candles.length ? value : null,
      estimatedVwap: ratio(value, volume),
    });
  }

  for (const d of current) {
    const map = maps.get(d.exchange);
    if (!map) continue;
    for (const c of d.candles) {
      const history: number[] = [];
      for (let j = 1; j <= config.lookback; j++) {
        const previous = map.get(c.timestamp - j * step);
        if (previous) history.push(previous.volume);
      }
      if (history.length !== config.lookback) continue;
      const average = sum(history) / history.length;
      const relative = ratio(c.volume, average);
      if (relative !== null && relative >= config.threshold) {
        spikes.push({
          time: iso(c.timestamp),
          exchange: d.exchange,
          asset: config.asset,
          volume: c.volume,
          previousAverageVolume: average,
          relativeVolume: relative,
          close: c.close,
        });
      }
    }
  }
  spikes.sort((a, b) => Number(b.relativeVolume) - Number(a.relativeVolume));

  // Aggregate exchanges at each observed interval before averaging by UTC hour.
  const hours = new Map<number, number[]>();
  for (const row of timeline) {
    if (typeof row.time !== 'string' || typeof row.volume !== 'number') continue;
    const hour = new Date(row.time).getUTCHours();
    const values = hours.get(hour) ?? [];
    values.push(row.volume);
    hours.set(hour, values);
  }
  const seasonality: Row[] = [...hours.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([hour, values]) => ({
      hourUtc: hour,
      intervals: values.length,
      volume: sum(values),
      averageVolumePerInterval: sum(values) / values.length,
      sharePercent: share(sum(values), totalVolume),
    }));

  const warnings: string[] = [];
  for (const d of downloads) {
    if (d.error) warnings.push(d.exchange + ': ' + d.error);
    if (d.missing.length) {
      warnings.push(
        d.exchange +
          ': ' +
          d.missing.length +
          ' missing candles including the comparison period and spike lookback',
      );
    }
  }
  return {
    asset: config.asset,
    interval: config.interval,
    start: iso(start),
    end: iso(end),
    totalVolume,
    previousTotalVolume: sum(previousAll.map((c) => c.volume)),
    warnings,
    summary,
    timeline,
    profile: volumeProfile(all, config.bins),
    seasonality,
    spikes,
  };
}
type Report = ReturnType<typeof buildReport>;

function int(
  value: string | undefined,
  fallback: number,
  min: number,
  max: number,
  name: string,
): number {
  const n = value === undefined ? fallback : Number(value);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(name + ' must be an integer between ' + min + ' and ' + max);
  }
  return n;
}

interface Input {
  asset?: string;
  exchanges?: string;
  market?: string;
  interval?: string;
  count?: string;
  lookback?: string;
  threshold?: string;
  bins?: string;
  end?: string;
}

function parseConfig(input: Input): Config {
  const interval = input.interval ?? '1h';
  if (!isInterval(interval)) throw new Error('Unsupported interval: ' + interval);
  const market = input.market ?? 'all';
  if (market !== 'all' && market !== 'spot' && market !== 'perpetual') {
    throw new Error('market must be all, spot or perpetual');
  }
  let exchanges: Exchange[] = [];
  for (const name of input.exchanges === undefined
    ? EXCHANGES
    : input.exchanges.split(',').map((s) => s.trim().toLowerCase())) {
    if (!isExchange(name)) throw new Error('Unknown exchange: ' + name);
    if (!exchanges.includes(name)) exchanges.push(name);
  }
  exchanges = exchanges.filter((e) => market === 'all' || MARKETS[e] === market);
  if (!exchanges.length) throw new Error('No exchanges match the selected market');
  const asset = (input.asset ?? 'BTC').trim().toUpperCase();
  if (!/^[A-Z0-9]{1,20}$/.test(asset))
    throw new Error('asset must be a single asset symbol such as BTC');
  const count = int(input.count, 24, 1, 720, 'count');
  const lookback = int(input.lookback, 20, 2, 200, 'lookback');
  const bins = int(input.bins, 20, 1, 100, 'bins');
  const threshold = input.threshold === undefined ? 2 : Number(input.threshold);
  if (!Number.isFinite(threshold) || threshold <= 0)
    throw new Error('threshold must be greater than zero');
  let end: number | undefined;
  if (input.end !== undefined) {
    const text = /^\d{4}-\d{2}-\d{2}$/.test(input.end) ? input.end + 'T00:00:00Z' : input.end;
    end = Date.parse(text);
    if (!Number.isFinite(end) || !/(Z|[+-]\d{2}:\d{2})$/.test(text)) {
      throw new Error('end must be a UTC date or an ISO timestamp with a time zone');
    }
    if (end % INTERVAL_MS[interval] !== 0)
      throw new Error('end must align with the selected interval');
    if (end > Date.now()) throw new Error('end cannot be in the future');
  }
  return { asset, exchanges, interval, count, lookback, threshold, bins, end };
}

async function collect(config: Config): Promise<Report> {
  const step = INTERVAL_MS[config.interval];
  const end = config.end ?? Math.floor(Date.now() / step) * step;
  const start = end - config.count * step;
  const first = start - Math.max(config.count, config.lookback) * step;
  const downloads: Download[] = [];
  for (let i = 0; i < config.exchanges.length; i += 5) {
    const batch = config.exchanges.slice(i, i + 5);
    downloads.push(
      ...(await Promise.all(
        batch.map((exchange) =>
          download({ exchange, asset: config.asset, interval: config.interval }, first, end),
        ),
      )),
    );
  }
  return buildReport(config, downloads, start, end);
}

function isView(value: string): value is View {
  return ['summary', 'timeline', 'profile', 'seasonality', 'spikes'].includes(value);
}

function csv(rows: Row[]): string {
  const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const cell = (v: Row[string] | undefined): string => {
    if (v === null || v === undefined) return '';
    const s = String(v);
    return /[",\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
  };
  return (
    [columns.join(','), ...rows.map((r) => columns.map((c) => cell(r[c])).join(','))].join('\n') +
    '\n'
  );
}

function render(report: Report, view: View, format: string): string {
  const rows = report[view];
  if (format === 'csv') return csv(rows);
  if (format === 'jsonl') return rows.map((r) => JSON.stringify(r) + '\n').join('');
  if (format === 'json') {
    return (
      JSON.stringify(
        {
          asset: report.asset,
          interval: report.interval,
          start: report.start,
          end: report.end,
          warnings: report.warnings,
          [view]: rows,
        },
        null,
        2,
      ) + '\n'
    );
  }
  if (format === 'table') {
    if (!rows.length) return 'No results\n';
    const columns = Object.keys(rows[0] ?? {}).filter((k) => k !== 'error');
    const fmt = (v: Row[string] | undefined): string => {
      if (v === null || v === undefined) return '';
      if (typeof v === 'number') return v.toLocaleString('en-GB', { maximumFractionDigits: 4 });
      return String(v);
    };
    return (
      [columns.join(' | '), ...rows.map((r) => columns.map((c) => fmt(r[c])).join(' | '))].join(
        '\n',
      ) + '\n'
    );
  }
  throw new Error('format must be json, csv, jsonl or table');
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      asset: { type: 'string' },
      exchanges: { type: 'string' },
      market: { type: 'string' },
      interval: { type: 'string' },
      count: { type: 'string' },
      lookback: { type: 'string' },
      threshold: { type: 'string' },
      bins: { type: 'string' },
      end: { type: 'string' },
      out: { type: 'string' },
      format: { type: 'string' },
      port: { type: 'string' },
      help: { type: 'boolean' },
    },
  });
  if (values.help) {
    console.log(
      'Commands: summary, timeline, profile, seasonality, spikes, all, watch, serve\n' +
        'Options: --asset --exchanges --market --interval --count --lookback --threshold --bins --end --out --format --port',
    );
    return;
  }
  const command = positionals[0] ?? 'summary';
  if (positionals.length > 1) throw new Error('Pass one command');
  const options = { ...values };
  delete options.help;
  const { out, format: requestedFormat, port, ...input } = options;
  const config = parseConfig(input);

  if (command === 'serve') {
    const number = int(port, 3000, 1, 65535, 'port');
    const cache = new Map<string, { time: number; report: Promise<Report> }>();
    const server = createServer(async (req, res) => {
      try {
        if (req.method !== 'GET') {
          res.writeHead(405, { Allow: 'GET' }).end('Method not allowed');
          return;
        }
        const url = new URL(req.url ?? '/', 'http://127.0.0.1:' + number);
        if (url.pathname !== '/' && url.pathname !== '/api/volume') {
          res.writeHead(404).end('Not found');
          return;
        }
        const query = { ...input };
        for (const key of [
          'asset',
          'exchanges',
          'market',
          'interval',
          'count',
          'lookback',
          'threshold',
          'bins',
          'end',
        ] as const) {
          const value = url.searchParams.get(key);
          if (value !== null) query[key] = value;
        }
        const selected = parseConfig(query);
        const view = url.searchParams.get('view') ?? 'summary';
        if (view !== 'all' && !isView(view)) throw new Error('Unknown view');
        const format = url.searchParams.get('format') ?? 'json';
        const key = JSON.stringify(selected);
        let entry = cache.get(key);
        if (!entry || Date.now() - entry.time >= 30_000) {
          if (cache.size >= 20) {
            const oldest = cache.keys().next().value;
            if (oldest !== undefined) cache.delete(oldest);
          }
          const report = collect(selected);
          entry = { time: Date.now(), report };
          cache.set(key, entry);
          const current = entry;
          report.catch(() => {
            if (cache.get(key) === current) cache.delete(key);
          });
        }
        const report = await entry.report;
        if (url.pathname === '/') {
          const esc = (s: string): string =>
            s
              .replaceAll('&', '&amp;')
              .replaceAll('<', '&lt;')
              .replaceAll('>', '&gt;')
              .replaceAll('"', '&quot;');
          const links = (['summary', 'timeline', 'profile', 'seasonality', 'spikes'] as const)
            .map((v) => {
              const p = new URLSearchParams(url.searchParams);
              p.set('view', v);
              return '<a href="/?' + esc(p.toString()) + '">' + v + '</a>';
            })
            .join(' ');
          const shown = view === 'all' ? 'summary' : view;
          const p = new URLSearchParams(url.searchParams);
          p.set('view', shown);
          p.set('format', 'csv');
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
          });
          res.end(
            '<!doctype html><html lang="en-GB"><meta charset="utf-8"><title>Crypto trading volume</title>' +
              '<style>body{font-family:system-ui;margin:2rem}a{margin-right:1rem}pre{overflow:auto}</style>' +
              '<h1>' +
              esc(report.asset) +
              ' trading volume</h1><p>' +
              esc(report.start + ' to ' + report.end) +
              '</p><nav>' +
              links +
              '</nav>' +
              '<pre>' +
              esc(render(report, shown, 'table')) +
              '</pre>' +
              '<p><a href="/api/volume?' +
              esc(p.toString()) +
              '">Download CSV</a></p>' +
              (report.warnings.length
                ? '<ul>' + report.warnings.map((w) => '<li>' + esc(w) + '</li>').join('') + '</ul>'
                : '') +
              '</html>',
          );
          return;
        }
        if (view === 'all' && format !== 'json') throw new Error('The all view requires JSON');
        const body = view === 'all' ? JSON.stringify(report) : render(report, view, format);
        res.writeHead(200, {
          'Content-Type':
            format === 'csv'
              ? 'text/csv; charset=utf-8'
              : format === 'jsonl'
                ? 'application/x-ndjson; charset=utf-8'
                : format === 'table'
                  ? 'text/plain; charset=utf-8'
                  : 'application/json; charset=utf-8',
        });
        res.end(body);
      } catch (error) {
        if (!res.headersSent) res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: errorMessage(error) }));
      }
    });
    server.listen(number, '127.0.0.1', () => console.log('http://127.0.0.1:' + number));
    return;
  }

  if (command === 'watch') {
    if (config.end !== undefined) throw new Error('watch does not support --end');
    if (out || (requestedFormat && requestedFormat !== 'jsonl')) {
      throw new Error('watch writes JSON Lines to standard output');
    }
    let lastEnd = '';
    for (;;) {
      const report = await collect(config);
      for (const warning of report.warnings) console.error(warning);
      if (report.end !== lastEnd) {
        const latest = report.timeline[report.timeline.length - 1];
        const spikes = report.spikes.filter((s) => latest && s.time === latest.time);
        process.stdout.write(
          JSON.stringify({ interval: config.interval, latest, spikes, warnings: report.warnings }) +
            '\n',
        );
        lastEnd = report.end;
      }
      const step = INTERVAL_MS[config.interval];
      const next = Math.floor(Date.now() / step) * step + step + 5000;
      await sleep(Math.max(1000, next - Date.now()));
    }
  }

  if (command !== 'all' && !isView(command)) throw new Error('Unknown command: ' + command);
  const extension = out ? extname(out).slice(1).toLowerCase() : undefined;
  const format = requestedFormat ?? extension ?? 'json';
  if (out && !['json', 'csv', 'jsonl'].includes(extension ?? '')) {
    throw new Error('Output file must end in .json, .csv or .jsonl');
  }
  if (out && extension !== format)
    throw new Error('--format does not match the output file extension');
  if (command === 'all' && format !== 'json') throw new Error('The all command requires JSON');
  const report = await collect(config);
  const text =
    command === 'all' ? JSON.stringify(report, null, 2) + '\n' : render(report, command, format);
  for (const warning of report.warnings) console.error(warning);
  if (out) {
    await mkdir(dirname(out), { recursive: true });
    await writeFile(out, text);
    console.error('Saved ' + out);
  } else {
    process.stdout.write(text);
  }
  if (report.warnings.length) process.exitCode = 2;
}

main().catch((error: unknown) => {
  console.error(errorMessage(error));
  process.exitCode = 1;
});
