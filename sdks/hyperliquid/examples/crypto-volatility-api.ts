import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
  RestClient as HyperliquidClient,
  type GetCandlesRequest,
} from "@siebly/hyperliquid-api";
import { MainClient as BinanceClient, type KlinesParams } from "binance";
import { RestClientV5 as BybitClient, type GetKlineParamsV5 } from "bybit-api";
import { RestClient as OkxClient, type CandleRequest } from "okx-api";
import {
  RestClientV2 as BitgetClient,
  type SpotCandlesRequestV2,
  type SpotHistoricCandlesRequestV2,
  type SpotCandlestickV2,
} from "bitget-api";
import {
  SpotClient as KucoinClient,
  type GetSpotKlinesRequest,
} from "kucoin-api";
import { RestClient as GateClient, type GetSpotCandlesReq } from "gateio-api";
import {
  CBAdvancedTradeClient as CoinbaseClient,
  type GetAdvTradePublicProductCandlesRequest,
} from "coinbase-api";
import {
  SpotClient as KrakenClient,
  type SpotGetOHLCParams,
} from "@siebly/kraken-api";
import {
  FuturesClient as HtxClient,
  type FuturesGetKlinesReq,
} from "@siebly/htx-api";

const INTERVAL_MS = {
  "1m": 60_000,
  "5m": 300_000,
  "15m": 900_000,
  "1h": 3_600_000,
  "4h": 14_400_000,
  "1d": 86_400_000,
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

const BYBIT_INTERVALS: Mapping<GetKlineParamsV5["interval"]> = {
  "1m": "1",
  "5m": "5",
  "15m": "15",
  "1h": "60",
  "4h": "240",
  "1d": "D",
};
const OKX_INTERVALS: Mapping<NonNullable<CandleRequest["bar"]>> = {
  "1m": "1m",
  "5m": "5m",
  "15m": "15m",
  "1h": "1H",
  "4h": "4H",
  "1d": "1Dutc",
};
const BITGET_INTERVALS: Mapping<SpotCandlesRequestV2["granularity"]> = {
  "1m": "1min",
  "5m": "5min",
  "15m": "15min",
  "1h": "1h",
  "4h": "4h",
  "1d": "1Dutc",
};
const KUCOIN_INTERVALS: Mapping<GetSpotKlinesRequest["type"]> = {
  "1m": "1min",
  "5m": "5min",
  "15m": "15min",
  "1h": "1hour",
  "4h": "4hour",
  "1d": "1day",
};
const COINBASE_INTERVALS: Mapping<
  GetAdvTradePublicProductCandlesRequest["granularity"]
> = {
  "1m": "ONE_MINUTE",
  "5m": "FIVE_MINUTE",
  "15m": "FIFTEEN_MINUTE",
  "1h": "ONE_HOUR",
  "4h": "ONE_HOUR",
  "1d": "ONE_DAY",
};
const KRAKEN_INTERVALS: Mapping<NonNullable<SpotGetOHLCParams["interval"]>> = {
  "1m": 1,
  "5m": 5,
  "15m": 15,
  "1h": 60,
  "4h": 240,
  "1d": 1440,
};
const HTX_INTERVALS: Mapping<FuturesGetKlinesReq["period"]> = {
  "1m": "1min",
  "5m": "5min",
  "15m": "15min",
  "1h": "60min",
  "4h": "4hour",
  "1d": "1day",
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
      value === "" ||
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
  const quote = "USDT";
  const limit = Math.ceil((w.end - w.start) / INTERVAL_MS[interval]);
  const last = w.end - 1;
  const pair = `${base}${quote}`;
  const dashed = `${base}-${quote}`;

  switch (exchange) {
    case "hyperliquid": {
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
    case "binance": {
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
    case "bybit": {
      const params: GetKlineParamsV5 = {
        category: "spot",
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
    case "okx": {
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
    case "bitget": {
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
    case "kucoin": {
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
    case "gateio": {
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
    case "coinbase": {
      const symbol = `${base}-${quote === "USDT" ? "USD" : quote}`;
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
    case "kraken": {
      const symbol = `${base}${quote === "USDT" ? "USD" : quote}`;
      const params: SpotGetOHLCParams = {
        pair: symbol,
        interval: KRAKEN_INTERVALS[interval],
        since: Math.max(0, sec(w.start) - 1),
      };
      const res = await kraken.getCandles(params);
      const key = Object.keys(res.result ?? {}).find((k) => k !== "last");
      if (!key) return [];
      const rows = res.result[key];
      if (!Array.isArray(rows))
        throw new Error("kraken returned an invalid candle response");
      return rows.map((k) =>
        candle(s, symbol, Number(k[0]) * 1000, k[1], k[2], k[3], k[4], k[6]),
      );
    }
    case "htx": {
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
  if (error !== null && typeof error === "object") {
    if (
      "body" in error &&
      error.body !== null &&
      typeof error.body === "object"
    ) {
      const body = error.body;
      if ("msg" in body && typeof body.msg === "string") return body.msg;
      if ("message" in body && typeof body.message === "string")
        return body.message;
    }
    if ("message" in error && typeof error.message === "string")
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
    exchange === "coinbase" && interval === "4h"
      ? "1h"
      : exchange === "htx" && interval === "1d"
        ? "4h"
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

const MARKETS: Record<Exchange, "spot" | "perpetual"> = {
  hyperliquid: "perpetual",
  binance: "spot",
  bybit: "spot",
  okx: "spot",
  bitget: "spot",
  kucoin: "spot",
  gateio: "spot",
  coinbase: "spot",
  kraken: "spot",
  htx: "perpetual",
};
const EXCHANGES = Object.keys(PAGE_SIZE).filter(isExchange);
type View = "summary" | "timeline" | "hourly" | "spikes";
type Row = Record<string, string | number | boolean | null>;

interface Config {
  assets: string[];
  exchanges: Exchange[];
  interval: Interval;
  count: number;
  lookback: number;
  threshold: number;
  end?: number;
}

const VIEWS: View[] = ["summary", "timeline", "hourly", "spikes"];
const YEAR_MS = 365 * 86_400_000;
const EWMA_DECAY = 0.94;

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}
function mean(values: number[]): number {
  return sum(values) / values.length;
}
function round(value: number | null): number | null {
  if (value === null || !Number.isFinite(value)) return null;
  return Math.round(value * 10_000) / 10_000;
}
function iso(time: number): string {
  return new Date(time).toISOString();
}

interface Observation {
  time: number;
  candle?: Candle;
  logReturn?: number;
  parkinson?: number;
  garmanKlass?: number;
  trueRange?: number;
}

function observations(
  d: Download,
  config: Config,
  start: number,
): Observation[] {
  const step = INTERVAL_MS[config.interval];
  const byTime = new Map(d.candles.map((c) => [c.timestamp, c]));
  for (const c of d.candles) {
    if (
      c.open <= 0 ||
      c.high <= 0 ||
      c.low <= 0 ||
      c.close <= 0 ||
      c.high < Math.max(c.open, c.close, c.low) ||
      c.low > Math.min(c.open, c.close)
    ) {
      throw new Error(
        d.exchange +
          " returned inconsistent OHLC prices at " +
          iso(c.timestamp),
      );
    }
  }
  const result: Observation[] = [];
  for (let i = -config.lookback; i < config.count; i++) {
    const time = start + i * step;
    const c = byTime.get(time);
    const previous = byTime.get(time - step);
    if (!c) {
      result.push({ time });
      continue;
    }
    const range = Math.log(c.high / c.low);
    const body = Math.log(c.close / c.open);
    const observation: Observation = {
      time,
      candle: c,
      parkinson: (range * range) / (4 * Math.log(2)),
      garmanKlass: Math.max(
        0,
        0.5 * range * range - (2 * Math.log(2) - 1) * body * body,
      ),
    };
    if (previous) {
      observation.logReturn = Math.log(c.close / previous.close);
      observation.trueRange =
        Math.max(
          c.high - c.low,
          Math.abs(c.high - previous.close),
          Math.abs(c.low - previous.close),
        ) / previous.close;
    }
    result.push(observation);
  }
  return result;
}

function defined(values: (number | undefined)[]): number[] {
  return values.filter((v): v is number => v !== undefined);
}

function closeVolatility(rows: Observation[], annual: number): number | null {
  const returns = defined(rows.map((r) => r.logReturn));
  if (returns.length < 2) return null;
  const average = mean(returns);
  const variance =
    sum(returns.map((r) => (r - average) ** 2)) / (returns.length - 1);
  return Math.sqrt(variance * annual) * 100;
}

function rangeVolatility(
  rows: Observation[],
  field: "parkinson" | "garmanKlass",
  annual: number,
): number | null {
  const values = defined(rows.map((r) => r[field]));
  if (!values.length) return null;
  return Math.sqrt(mean(values) * annual) * 100;
}

interface AssetDownload extends Download {
  asset: string;
}

function buildReport(
  config: Config,
  downloads: AssetDownload[],
  start: number,
  end: number,
) {
  const step = INTERVAL_MS[config.interval];
  const annual = YEAR_MS / step;
  const summary: Row[] = [];
  const timeline: Row[] = [];
  const hourly: Row[] = [];
  const spikes: Row[] = [];
  const warnings: string[] = [];

  for (const d of downloads) {
    const label = {
      exchange: d.exchange,
      market: MARKETS[d.exchange],
      asset: d.asset,
    };
    if (d.error) warnings.push(d.exchange + " " + d.asset + ": " + d.error);
    if (d.missing.length) {
      warnings.push(
        d.exchange +
          " " +
          d.asset +
          ": " +
          d.missing.length +
          " candles unavailable, including the warm-up period",
      );
    }
    let all: Observation[];
    try {
      all = observations(d, config, start);
    } catch (error) {
      warnings.push(errorMessage(error));
      continue;
    }
    const current = all.slice(config.lookback);
    const returns = defined(current.map((r) => r.logReturn));
    const candles = current.flatMap((r) => (r.candle ? [r.candle] : []));

    let ewma: number | undefined;
    for (const row of all) {
      if (row.logReturn === undefined) continue;
      const square = row.logReturn ** 2;
      ewma =
        ewma === undefined
          ? square
          : EWMA_DECAY * ewma + (1 - EWMA_DECAY) * square;
    }

    const first = d.candles.find((c) => c.timestamp === start - step);
    let peak: number | undefined = first?.close;
    let peakTime = first?.timestamp ?? start;
    let drawdown = 0;
    let drawdownPeak: number | undefined;
    let drawdownTrough: number | undefined;
    for (const c of candles) {
      if (peak === undefined || c.close > peak) {
        peak = c.close;
        peakTime = c.timestamp;
      }
      const decline = (c.close / peak - 1) * 100;
      if (decline < drawdown) {
        drawdown = decline;
        drawdownPeak = peakTime;
        drawdownTrough = c.timestamp;
      }
    }
    const last = candles[candles.length - 1];
    const trueRanges = defined(current.map((r) => r.trueRange));
    const downside =
      returns.length > 0
        ? Math.sqrt(mean(returns.map((r) => Math.min(0, r) ** 2)) * annual) *
          100
        : null;

    summary.push({
      ...label,
      symbol: candles[0]?.symbol ?? d.candles[0]?.symbol ?? null,
      candles: candles.length,
      returns: returns.length,
      close: last?.close ?? null,
      changePercent:
        first && d.candles.some((c) => c.timestamp === end - step)
          ? round(
              ((d.candles.find((c) => c.timestamp === end - step)?.close ??
                first.close) /
                first.close -
                1) *
                100,
            )
          : null,
      closeVolatilityPercent: round(closeVolatility(current, annual)),
      parkinsonPercent: round(rangeVolatility(current, "parkinson", annual)),
      garmanKlassPercent: round(
        rangeVolatility(current, "garmanKlass", annual),
      ),
      downsidePercent: round(downside),
      ewmaPercent: round(
        returns.length && ewma !== undefined
          ? Math.sqrt(ewma * annual) * 100
          : null,
      ),
      realisedPercent:
        returns.length >= 2
          ? round(Math.sqrt(sum(returns.map((r) => r ** 2))) * 100)
          : null,
      averageTrueRangePercent: trueRanges.length
        ? round(mean(trueRanges) * 100)
        : null,
      maxDrawdownPercent:
        candles.length && peak !== undefined ? round(drawdown) : null,
      drawdownPeak: drawdownPeak === undefined ? null : iso(drawdownPeak),
      drawdownTrough: drawdownTrough === undefined ? null : iso(drawdownTrough),
    });

    for (let i = config.lookback; i < all.length; i++) {
      const row = all[i];
      if (!row) continue;
      const window = all.slice(i - config.lookback + 1, i + 1);
      const previous = all.slice(i - config.lookback, i);
      const complete = window.every((r) => r.logReturn !== undefined);
      const rolling = complete ? closeVolatility(window, annual) : null;
      const baseline = previous.every((r) => r.logReturn !== undefined)
        ? closeVolatility(previous, annual)
        : null;
      const entry: Row = {
        time: iso(row.time),
        ...label,
        close: row.candle?.close ?? null,
        logReturnPercent:
          row.logReturn === undefined ? null : round(row.logReturn * 100),
        rollingVolatilityPercent: round(rolling),
        rollingParkinsonPercent: window.every((r) => r.parkinson !== undefined)
          ? round(rangeVolatility(window, "parkinson", annual))
          : null,
      };
      timeline.push(entry);

      const previousReturns = defined(previous.map((r) => r.logReturn));
      if (
        row.logReturn !== undefined &&
        baseline !== null &&
        previousReturns.length === config.lookback
      ) {
        const rms = Math.sqrt(mean(previousReturns.map((r) => r ** 2)));
        const score = rms > 0 ? Math.abs(row.logReturn) / rms : null;
        if (score !== null && score >= config.threshold) {
          spikes.push({
            time: iso(row.time),
            ...label,
            close: row.candle?.close ?? null,
            logReturnPercent: round(row.logReturn * 100),
            magnitude: round(score),
            previousVolatilityPercent: round(baseline),
            rollingVolatilityPercent: round(rolling),
          });
        }
      }
    }

    const groups = new Map<number, Observation[]>();
    for (const row of current) {
      const hour = new Date(row.time).getUTCHours();
      const group = groups.get(hour) ?? [];
      group.push(row);
      groups.set(hour, group);
    }
    for (const [hour, group] of [...groups].sort((a, b) => a[0] - b[0])) {
      const groupReturns = defined(group.map((r) => r.logReturn));
      hourly.push({
        ...label,
        hourUtc: hour,
        returns: groupReturns.length,
        averageAbsoluteReturnPercent: groupReturns.length
          ? round(mean(groupReturns.map(Math.abs)) * 100)
          : null,
        volatilityPercent: round(closeVolatility(group, annual)),
        parkinsonPercent: round(rangeVolatility(group, "parkinson", annual)),
      });
    }
  }
  return {
    assets: config.assets,
    interval: config.interval,
    start: iso(start),
    end: iso(end),
    periodsPerYear: annual,
    warnings,
    summary,
    timeline,
    hourly,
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
    throw new Error(
      name + " must be an integer between " + min + " and " + max,
    );
  }
  return n;
}

interface Input {
  assets?: string;
  exchanges?: string;
  market?: string;
  interval?: string;
  count?: string;
  lookback?: string;
  threshold?: string;
  end?: string;
}

function parseConfig(input: Input): Config {
  const interval = input.interval ?? "1h";
  if (!isInterval(interval))
    throw new Error("Unsupported interval: " + interval);
  const market = input.market ?? "all";
  if (market !== "all" && market !== "spot" && market !== "perpetual") {
    throw new Error("market must be all, spot or perpetual");
  }
  let exchanges: Exchange[] = [];
  for (const name of input.exchanges === undefined
    ? EXCHANGES
    : input.exchanges.split(",").map((s) => s.trim().toLowerCase())) {
    if (!isExchange(name)) throw new Error("Unknown exchange: " + name);
    if (!exchanges.includes(name)) exchanges.push(name);
  }
  exchanges = exchanges.filter(
    (e) => market === "all" || MARKETS[e] === market,
  );
  if (!exchanges.length)
    throw new Error("No exchanges match the selected market");

  const assets = [
    ...new Set(
      (input.assets ?? "BTC").split(",").map((s) => s.trim().toUpperCase()),
    ),
  ];
  for (const asset of assets) {
    if (!/^[A-Z0-9]{1,20}$/.test(asset)) {
      throw new Error("assets must contain symbols such as BTC,ETH");
    }
  }
  if (assets.length * exchanges.length > 50) {
    throw new Error("Select at most 50 combinations of assets and exchanges");
  }
  const count = int(input.count, 168, 2, 700, "count");
  const lookback = int(input.lookback, 24, 2, 200, "lookback");
  const threshold = input.threshold === undefined ? 3 : Number(input.threshold);
  if (!Number.isFinite(threshold) || threshold <= 0) {
    throw new Error("threshold must be greater than zero");
  }
  let end: number | undefined;
  if (input.end !== undefined) {
    const text = /^\d{4}-\d{2}-\d{2}$/.test(input.end)
      ? input.end + "T00:00:00Z"
      : input.end;
    end = Date.parse(text);
    if (!Number.isFinite(end) || !/(Z|[+-]\d{2}:\d{2})$/.test(text)) {
      throw new Error(
        "end must be a UTC date or an ISO timestamp with a time zone",
      );
    }
    if (end % INTERVAL_MS[interval] !== 0) {
      throw new Error("end must align with the selected interval");
    }
    if (end > Date.now()) throw new Error("end cannot be in the future");
  }
  return { assets, exchanges, interval, count, lookback, threshold, end };
}

async function collect(config: Config): Promise<Report> {
  const step = INTERVAL_MS[config.interval];
  const end = config.end ?? Math.floor(Date.now() / step) * step;
  const start = end - config.count * step;
  const first = start - (config.lookback + 1) * step;
  const tasks: Series[] = [];
  for (const asset of config.assets) {
    for (const exchange of config.exchanges) {
      tasks.push({ exchange, asset, interval: config.interval });
    }
  }
  const downloads: AssetDownload[] = new Array<AssetDownload>(tasks.length);
  let next = 0;
  async function worker(): Promise<void> {
    while (next < tasks.length) {
      const index = next++;
      const task = tasks[index];
      if (!task) break;
      downloads[index] = {
        ...(await download(task, first, end)),
        asset: task.asset,
      };
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(5, tasks.length) }, () => worker()),
  );
  return buildReport(config, downloads, start, end);
}

function isView(value: string): value is View {
  return VIEWS.some((v) => v === value);
}

function csv(rows: Row[]): string {
  const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const cell = (v: Row[string] | undefined): string => {
    if (v === null || v === undefined) return "";
    const s = String(v);
    return /[",\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
  };
  return (
    [
      columns.join(","),
      ...rows.map((r) => columns.map((c) => cell(r[c])).join(",")),
    ].join("\n") + "\n"
  );
}

function render(report: Report, view: View, format: string): string {
  const rows = report[view];
  if (format === "csv") return csv(rows);
  if (format === "jsonl")
    return rows.map((r) => JSON.stringify(r) + "\n").join("");
  if (format === "json") {
    return (
      JSON.stringify(
        {
          assets: report.assets,
          interval: report.interval,
          start: report.start,
          end: report.end,
          periodsPerYear: report.periodsPerYear,
          warnings: report.warnings,
          [view]: rows,
        },
        null,
        2,
      ) + "\n"
    );
  }
  if (format === "table") {
    if (!rows.length) return "No results\n";
    const columns =
      view === "summary"
        ? [
            "exchange",
            "asset",
            "candles",
            "closeVolatilityPercent",
            "parkinsonPercent",
            "garmanKlassPercent",
            "ewmaPercent",
            "maxDrawdownPercent",
          ]
        : [...new Set(rows.flatMap((r) => Object.keys(r)))].filter(
            (c) => c !== "market",
          );
    return (
      [
        columns.join(" | "),
        ...rows.map((r) =>
          columns
            .map((c) =>
              r[c] === null || r[c] === undefined ? "" : String(r[c]),
            )
            .join(" | "),
        ),
      ].join("\n") + "\n"
    );
  }
  throw new Error("format must be json, csv, jsonl or table");
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      assets: { type: "string" },
      exchanges: { type: "string" },
      market: { type: "string" },
      interval: { type: "string" },
      count: { type: "string" },
      lookback: { type: "string" },
      threshold: { type: "string" },
      end: { type: "string" },
      out: { type: "string" },
      format: { type: "string" },
      port: { type: "string" },
      help: { type: "boolean" },
    },
  });
  if (values.help) {
    console.log(
      "Commands: summary, timeline, hourly, spikes, all, watch, serve\n" +
        "Options: --assets --exchanges --market --interval --count --lookback --threshold --end --out --format --port",
    );
    return;
  }
  const command = positionals[0] ?? "summary";
  if (positionals.length > 1) throw new Error("Pass one command");
  const options = { ...values };
  delete options.help;
  const { out, format: requestedFormat, port, ...input } = options;
  const config = parseConfig(input);

  if (command === "serve") {
    const number = int(port, 3000, 1, 65535, "port");
    const cache = new Map<string, { time: number; report: Promise<Report> }>();
    const esc = (s: string): string =>
      s
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;");
    const server = createServer(async (req, res) => {
      try {
        if (req.method !== "GET") {
          res.writeHead(405, { Allow: "GET" }).end("Method not allowed");
          return;
        }
        const url = new URL(req.url ?? "/", "http://127.0.0.1:" + number);
        if (url.pathname !== "/" && url.pathname !== "/api/volatility") {
          res.writeHead(404).end("Not found");
          return;
        }
        const query = { ...input };
        for (const key of [
          "assets",
          "exchanges",
          "market",
          "interval",
          "count",
          "lookback",
          "threshold",
          "end",
        ] as const) {
          const value = url.searchParams.get(key);
          if (value !== null) query[key] = value;
        }
        const selected = parseConfig(query);
        const view = url.searchParams.get("view") ?? "summary";
        if (view !== "all" && !isView(view)) throw new Error("Unknown view");
        const format = url.searchParams.get("format") ?? "json";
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
        if (url.pathname === "/") {
          const links = VIEWS.map((v) => {
            const p = new URLSearchParams(url.searchParams);
            p.set("view", v);
            return '<a href="/?' + esc(p.toString()) + '">' + v + "</a>";
          }).join(" ");
          const shown = view === "all" ? "summary" : view;
          const p = new URLSearchParams(url.searchParams);
          p.set("view", shown);
          p.set("format", "csv");

          const chartSeries = new Map<
            string,
            { time: number; value: number }[]
          >();
          for (const row of report.timeline) {
            if (typeof row.rollingVolatilityPercent !== "number") continue;
            const name = String(row.exchange) + " " + String(row.asset);
            const points = chartSeries.get(name) ?? [];
            points.push({
              time: Date.parse(String(row.time)),
              value: row.rollingVolatilityPercent,
            });
            chartSeries.set(name, points);
          }
          let maximum = 1;
          for (const points of chartSeries.values()) {
            for (const point of points)
              maximum = Math.max(maximum, point.value);
          }
          const from = Date.parse(report.start);
          const to = Date.parse(report.end);
          const step = INTERVAL_MS[selected.interval];
          const colours = [
            "#1261a0",
            "#c0392b",
            "#18864b",
            "#8e44ad",
            "#d68910",
            "#117a8b",
            "#555555",
            "#d35473",
            "#6c6c00",
            "#3949ab",
          ];
          let index = 0;
          let paths = "";
          let legend = "";
          for (const [name, points] of chartSeries) {
            const colour = colours[index++ % colours.length];
            let path = "";
            let previous: number | undefined;
            for (const point of points) {
              const x =
                10 +
                ((point.time - from) / Math.max(step, to - from - step)) * 880;
              const y = 290 - (point.value / maximum) * 280;
              path +=
                (previous === undefined || point.time - previous !== step
                  ? "M"
                  : "L") +
                x.toFixed(1) +
                "," +
                y.toFixed(1);
              previous = point.time;
            }
            paths +=
              '<path d="' +
              path +
              '" fill="none" stroke="' +
              colour +
              '" stroke-width="1.5"/>';
            legend += '<li style="color:' + colour + '">' + esc(name) + "</li>";
          }
          res.writeHead(200, {
            "Content-Type": "text/html; charset=utf-8",
            "Content-Security-Policy":
              "default-src 'none'; style-src 'unsafe-inline'",
          });
          res.end(
            '<!doctype html><html lang="en-GB"><meta charset="utf-8"><title>Crypto volatility</title>' +
              "<style>body{font-family:system-ui;margin:2rem}a,li{margin-right:1rem}li{display:inline}pre{overflow:auto}svg{max-width:900px;width:100%;border:1px solid #ddd}</style>" +
              "<h1>" +
              esc(report.assets.join(", ")) +
              " volatility</h1><p>" +
              esc(report.start + " to " + report.end) +
              "</p><nav>" +
              links +
              "</nav>" +
              "<h2>Rolling annualised volatility</h2><p>Vertical scale: 0 to " +
              maximum.toFixed(2) +
              "%</p>" +
              '<svg viewBox="0 0 900 300" role="img" aria-label="Rolling annualised volatility">' +
              paths +
              "</svg>" +
              "<ul>" +
              legend +
              "</ul><pre>" +
              esc(render(report, shown, "table")) +
              "</pre>" +
              '<p><a href="/api/volatility?' +
              esc(p.toString()) +
              '">Download CSV</a></p>' +
              (report.warnings.length
                ? "<ul>" +
                  report.warnings
                    .map((w) => "<li>" + esc(w) + "</li>")
                    .join("") +
                  "</ul>"
                : "") +
              "</html>",
          );
          return;
        }
        if (view === "all" && format !== "json")
          throw new Error("The all view requires JSON");
        const body =
          view === "all"
            ? JSON.stringify(report)
            : render(report, view, format);
        res.writeHead(200, {
          "Content-Type":
            format === "csv"
              ? "text/csv; charset=utf-8"
              : format === "jsonl"
                ? "application/x-ndjson; charset=utf-8"
                : format === "table"
                  ? "text/plain; charset=utf-8"
                  : "application/json; charset=utf-8",
        });
        res.end(body);
      } catch (error) {
        if (!res.headersSent)
          res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: errorMessage(error) }));
      }
    });
    server.listen(number, "127.0.0.1", () =>
      console.log("http://127.0.0.1:" + number),
    );
    return;
  }

  if (command === "watch") {
    if (config.end !== undefined)
      throw new Error("watch does not support --end");
    if (out || (requestedFormat && requestedFormat !== "jsonl")) {
      throw new Error("watch writes JSON Lines to standard output");
    }
    for (;;) {
      const report = await collect(config);
      for (const warning of report.warnings) console.error(warning);
      const step = INTERVAL_MS[config.interval];
      const latest = iso(Date.parse(report.end) - step);
      process.stdout.write(
        JSON.stringify({
          interval: config.interval,
          end: report.end,
          summary: report.summary,
          spikes: report.spikes.filter((s) => s.time === latest),
          warnings: report.warnings,
        }) + "\n",
      );
      const next = Math.floor(Date.now() / step) * step + step + 5000;
      await sleep(Math.max(1000, next - Date.now()));
    }
  }

  if (command !== "all" && !isView(command))
    throw new Error("Unknown command: " + command);
  if (command === "hourly" && config.interval === "1d") {
    throw new Error("hourly requires an interval shorter than 1d");
  }
  const extension = out ? extname(out).slice(1).toLowerCase() : undefined;
  const format = requestedFormat ?? extension ?? "json";
  if (out && !["json", "csv", "jsonl"].includes(extension ?? "")) {
    throw new Error("Output file must end in .json, .csv or .jsonl");
  }
  if (out && extension !== format)
    throw new Error("--format does not match the output file extension");
  if (command === "all" && format !== "json")
    throw new Error("The all command requires JSON");
  const report = await collect(config);
  const text =
    command === "all"
      ? JSON.stringify(report, null, 2) + "\n"
      : render(report, command, format);
  for (const warning of report.warnings) console.error(warning);
  if (out) {
    await mkdir(dirname(out), { recursive: true });
    await writeFile(out, text);
    console.error("Saved " + out);
  } else {
    process.stdout.write(text);
  }
  if (report.warnings.length) process.exitCode = 2;
}

main().catch((error: unknown) => {
  console.error(errorMessage(error));
  process.exitCode = 1;
});
