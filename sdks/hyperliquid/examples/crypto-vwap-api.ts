import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname } from "node:path";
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

type Row = Record<string, string | number | boolean | null>;
const MODES = ["daily", "weekly", "monthly", "anchored", "rolling"] as const;
type Mode = (typeof MODES)[number];
const SOURCES = ["typical", "close", "ohlc4"] as const;
type Source = (typeof SOURCES)[number];
const DAY = 86_400_000;
const HOUR = 3_600_000;
const iso = (time: number): string => new Date(time).toISOString();

interface Window {
  start: number;
  end: number;
}

interface Config {
  asset: string;
  exchanges: Exchange[];
  interval: Interval;
  mode: Mode;
  source: Source;
  periods: number;
  resetHour: number;
  anchor: number | null;
  window: number;
  count: number;
  multipliers: number[];
  end: number | null;
  executionPrice: number | null;
  side: "buy" | "sell";
}

interface Point {
  timestamp: number;
  periodStart: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  cumulativeVolume: number;
  vwap: number | null;
  deviation: number | null;
  bands: { multiplier: number; lower: number; upper: number }[];
  distancePercent: number | null;
  zScore: number | null;
  cross: "above" | "below" | null;
  missingCandles: number;
  partial: boolean;
}

class WeightedStats {
  weight = 0;
  mean = 0;
  m2 = 0;
  private initialPrice = 0;
  private changed = false;

  add(price: number, volume: number): void {
    if (volume === 0) return;
    if (this.weight === 0) {
      this.weight = volume;
      this.mean = price;
      this.initialPrice = price;
      return;
    }
    if (price !== this.initialPrice) this.changed = true;
    const total = this.weight + volume;
    if (!this.changed) {
      this.weight = total;
      return;
    }
    const delta = price - this.mean;
    this.mean += (delta * volume) / total;
    this.m2 += volume * delta * (price - this.mean);
    this.weight = total;
  }
}

function periodStart(time: number, mode: Mode, resetHour = 0): number {
  const date = new Date(time);
  switch (mode) {
    case "weekly": {
      const day = Math.floor(time / DAY) * DAY;
      return day - ((date.getUTCDay() + 6) % 7) * DAY;
    }
    case "monthly":
      return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
    default: {
      const offset = resetHour * HOUR;
      return Math.floor((time - offset) / DAY) * DAY + offset;
    }
  }
}

function range(config: Config): Window & { outputStart: number } {
  const step = INTERVAL_MS[config.interval];
  const current = Math.floor(Date.now() / step) * step;
  const end = config.end ?? current;
  if (end > current || end <= 0) {
    throw new Error(
      "--end must be a past or current boundary of a closed candle",
    );
  }
  let start: number;
  let outputStart: number;
  if (config.mode === "anchored") {
    if (config.anchor === null)
      throw new Error("Anchored VWAP requires --anchor");
    start = config.anchor;
    outputStart = start;
  } else if (config.mode === "rolling") {
    outputStart = end - config.count * step;
    start = outputStart - (config.window - 1) * step;
  } else {
    start = periodStart(end - step, config.mode, config.resetHour);
    for (let i = 1; i < config.periods; i++) {
      start = periodStart(start - step, config.mode, config.resetHour);
    }
    outputStart = start;
  }
  if (start < 0 || start >= end)
    throw new Error("The selected start must be before --end and after 1970");
  if (start % step !== 0)
    throw new Error("The VWAP period start is not aligned to --interval");
  const candles = (end - start) / step;
  if (candles > 1500)
    throw new Error(
      "This selection needs " +
        candles +
        " candles per exchange; the limit is 1,500. Use a larger --interval or fewer periods.",
    );
  return { start, end, outputStart };
}

function sourcePrice(c: Candle, source: Source): number {
  if (source === "close") return c.close;
  if (source === "ohlc4") return (c.open + c.high + c.low + c.close) / 4;
  return (c.high + c.low + c.close) / 3;
}

export function calculateVwap(
  d: Download,
  config: Config,
  requested: ReturnType<typeof range>,
) {
  const step = INTERVAL_MS[config.interval];
  const byTime = new Map(d.candles.map((c) => [c.timestamp, c]));
  const points: Point[] = [];
  let stats = new WeightedStats();
  let currentPeriod = -1;
  let periodMissing = 0;
  let previous: Point | undefined;

  for (let time = requested.start; time < requested.end; time += step) {
    const period =
      config.mode === "anchored"
        ? requested.start
        : config.mode === "rolling"
          ? Math.max(requested.start, time - (config.window - 1) * step)
          : periodStart(time, config.mode, config.resetHour);
    const c = byTime.get(time);

    if (config.mode === "rolling") {
      stats = new WeightedStats();
      periodMissing = 0;
      for (let t = period; t <= time; t += step) {
        const item = byTime.get(t);
        if (item) stats.add(sourcePrice(item, config.source), item.volume);
        else periodMissing++;
      }
    } else {
      if (period !== currentPeriod) {
        stats = new WeightedStats();
        currentPeriod = period;
        periodMissing = 0;
      }
      if (c) stats.add(sourcePrice(c, config.source), c.volume);
      else periodMissing++;
    }
    if (!c) continue;
    if (![c.open, c.high, c.low, c.close].every((v) => v > 0) || c.volume < 0)
      throw new Error(d.exchange + " returned an invalid price or volume");

    const value = stats.weight > 0 ? stats.mean : null;
    const deviation =
      stats.weight > 0 ? Math.sqrt(Math.max(0, stats.m2 / stats.weight)) : null;
    let cross: Point["cross"] = null;
    if (
      previous &&
      previous.timestamp + step === time &&
      previous.vwap !== null &&
      value !== null &&
      (config.mode === "rolling" || previous.periodStart === period)
    ) {
      if (previous.close <= previous.vwap && c.close > value) cross = "above";
      else if (previous.close >= previous.vwap && c.close < value)
        cross = "below";
    }
    const point: Point = {
      timestamp: time,
      periodStart: period,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume: c.volume,
      cumulativeVolume: stats.weight,
      vwap: value,
      deviation,
      bands:
        value !== null && deviation !== null
          ? config.multipliers.map((multiplier) => ({
              multiplier,
              lower: value - multiplier * deviation,
              upper: value + multiplier * deviation,
            }))
          : [],
      distancePercent:
        value !== null ? ((c.close - value) / value) * 100 : null,
      zScore:
        value !== null && deviation !== null && deviation > 0
          ? (c.close - value) / deviation
          : null,
      cross,
      missingCandles: periodMissing,
      partial: periodMissing > 0,
    };
    previous = point;
    if (time >= requested.outputStart) points.push(point);
  }
  if (!points.length)
    throw new Error(d.exchange + ": no candles in the selected period");

  const latest = points[points.length - 1]!;
  const first = d.candles[0]!;
  const periods = new Map<number, Point>();
  if (config.mode !== "rolling") {
    for (const point of points) periods.set(point.periodStart, point);
  }
  let execution = null;
  if (config.executionPrice !== null && latest.vwap !== null) {
    const difference =
      config.side === "buy"
        ? config.executionPrice - latest.vwap
        : latest.vwap - config.executionPrice;
    execution = {
      side: config.side,
      price: config.executionPrice,
      benchmark: latest.vwap,
      difference,
      differenceBps: (difference / latest.vwap) * 10_000,
    };
  }
  return {
    exchange: d.exchange,
    symbol: first.symbol,
    market: MARKETS[d.exchange],
    missingCandles: d.missing.length,
    missing: d.missing.map(iso),
    latest: jsonPoint(latest),
    periods: [...periods.values()].map((point) => ({
      start: iso(point.periodStart),
      lastCandle: iso(point.timestamp),
      close: point.close,
      volume: point.cumulativeVolume,
      vwap: point.vwap,
      deviation: point.deviation,
      bands: point.bands,
      missingCandles: point.missingCandles,
      partial: point.partial,
    })),
    crosses: points
      .filter((point) => point.cross !== null)
      .map((point) => ({
        time: iso(point.timestamp),
        direction: point.cross,
        close: point.close,
        vwap: point.vwap,
      })),
    execution,
    points,
  };
}

function jsonPoint(point: Point) {
  return {
    ...point,
    timestamp: iso(point.timestamp),
    periodStart: iso(point.periodStart),
  };
}

type Result = ReturnType<typeof calculateVwap>;
interface Report {
  asset: string;
  interval: Interval;
  mode: Mode;
  source: Source;
  start: string;
  end: string;
  results: Result[];
  errors: { exchange: Exchange; error: string }[];
}

const inputKeys = [
  "asset",
  "exchanges",
  "interval",
  "mode",
  "source",
  "periods",
  "reset-hour",
  "anchor",
  "window",
  "count",
  "bands",
  "end",
  "execution-price",
  "side",
] as const;
type Input = Partial<Record<(typeof inputKeys)[number], string>>;

function integer(
  name: string,
  value: string,
  min: number,
  max: number,
): number {
  if (!/^\d+$/.test(value)) throw new Error(name + " must be an integer");
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < min || n > max)
    throw new Error(name + " must be between " + min + " and " + max);
  return n;
}

function parseTime(name: string, value: string, step: number): number {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.000)?)?Z$/.test(value))
    throw new Error(name + " must be a UTC time such as 2026-12-01T00:00:00Z");
  const time = Date.parse(value);
  if (!Number.isFinite(time)) throw new Error("Invalid " + name);
  const normal = value.length === 17 ? value.slice(0, 16) + ":00Z" : value;
  const expected = normal.replace(".000Z", "Z").replace(/Z$/, "");
  if (iso(time).slice(0, 19) !== expected) throw new Error("Invalid " + name);
  if (time % step !== 0) throw new Error(name + " must align to --interval");
  return time;
}

function parseConfig(input: Input): Config {
  const asset = (input.asset ?? "BTC").toUpperCase();
  if (!/^[A-Z0-9]{1,20}$/.test(asset)) throw new Error("Invalid --asset");
  const mode = input.mode ?? "daily";
  if (!(MODES as readonly string[]).includes(mode))
    throw new Error(
      "--mode must be daily, weekly, monthly, anchored or rolling",
    );
  const selectedMode = mode as Mode;
  const defaultInterval: Interval =
    selectedMode === "daily" ? "15m" : selectedMode === "monthly" ? "4h" : "1h";
  const interval = input.interval ?? defaultInterval;
  if (!isInterval(interval)) throw new Error("Unsupported --interval");
  const step = INTERVAL_MS[interval];
  const source = input.source ?? "typical";
  if (!(SOURCES as readonly string[]).includes(source))
    throw new Error("--source must be typical, close or ohlc4");
  const names =
    (input.exchanges ?? "hyperliquid") === "all"
      ? EXCHANGES
      : (input.exchanges ?? "hyperliquid").toLowerCase().split(",");
  const exchanges: Exchange[] = [];
  for (const name of names) {
    const n = name.trim();
    if (!isExchange(n)) throw new Error("Unknown exchange: " + n);
    if (!exchanges.includes(n)) exchanges.push(n);
  }
  const periodic =
    selectedMode === "daily" ||
    selectedMode === "weekly" ||
    selectedMode === "monthly";
  if (input.anchor !== undefined && selectedMode !== "anchored")
    throw new Error("--anchor requires --mode anchored");
  if (input.periods !== undefined && !periodic)
    throw new Error("--periods requires daily, weekly or monthly mode");
  if (input["reset-hour"] !== undefined && selectedMode !== "daily")
    throw new Error("--reset-hour requires daily mode");
  if (
    (input.window !== undefined || input.count !== undefined) &&
    selectedMode !== "rolling"
  )
    throw new Error("--window and --count require rolling mode");
  const resetHour = integer("reset-hour", input["reset-hour"] ?? "0", 0, 23);
  if ((resetHour * HOUR) % step !== 0)
    throw new Error("--reset-hour must align to --interval");
  if (input.bands !== undefined && input.bands.length > 100)
    throw new Error("Too many --bands");
  const multipliers = (input.bands ?? "1,2").split(",").map((v) => {
    const n = Number(v);
    if (v.trim() === "" || !Number.isFinite(n) || n <= 0 || n > 10)
      throw new Error(
        "--bands must contain numbers greater than 0 and up to 10",
      );
    return n;
  });
  if (multipliers.length > 4) throw new Error("Use up to four --bands");
  let executionPrice: number | null = null;
  if (input["execution-price"] !== undefined) {
    executionPrice = Number(input["execution-price"]);
    if (!Number.isFinite(executionPrice) || executionPrice <= 0)
      throw new Error("--execution-price must be a positive number");
  }
  const side = input.side ?? "buy";
  if (side !== "buy" && side !== "sell")
    throw new Error("--side must be buy or sell");
  if (input.side !== undefined && executionPrice === null)
    throw new Error("--side requires --execution-price");
  const config: Config = {
    asset,
    exchanges,
    interval,
    mode: selectedMode,
    source: source as Source,
    periods: integer(
      "periods",
      input.periods ?? String(selectedMode === "monthly" ? 1 : 3),
      1,
      30,
    ),
    resetHour,
    anchor:
      selectedMode === "anchored"
        ? parseTime("--anchor", input.anchor ?? "", step)
        : null,
    window: integer("window", input.window ?? "20", 1, 500),
    count: integer("count", input.count ?? "100", 1, 1000),
    multipliers: [...new Set(multipliers)],
    end: input.end === undefined ? null : parseTime("--end", input.end, step),
    executionPrice,
    side,
  };
  range(config);
  return config;
}

async function collect(config: Config): Promise<Report> {
  const requested = range(config);
  const downloaded = await Promise.all(
    config.exchanges.map((exchange) =>
      download(
        { exchange, asset: config.asset, interval: config.interval },
        requested.start,
        requested.end,
      ),
    ),
  );
  const results: Result[] = [];
  const errors: Report["errors"] = [];
  for (const d of downloaded) {
    if (d.error) {
      errors.push({ exchange: d.exchange, error: d.error });
      continue;
    }
    for (const c of d.candles) {
      if (c.volume < 0) d.error = d.exchange + " returned negative volume";
    }
    try {
      if (d.error) throw new Error(d.error);
      results.push(calculateVwap(d, config, requested));
    } catch (error) {
      errors.push({ exchange: d.exchange, error: errorMessage(error) });
    }
  }
  return {
    asset: config.asset,
    interval: config.interval,
    mode: config.mode,
    source: config.source,
    start: iso(requested.outputStart),
    end: iso(requested.end),
    results,
    errors,
  };
}

function jsonReport(report: Report) {
  return {
    ...report,
    results: report.results.map((r) => ({
      ...r,
      points: r.points.map(jsonPoint),
    })),
  };
}

function csv(report: Report): string {
  const rows: Row[] = report.results.flatMap((r) =>
    r.points.map((point) => {
      const row: Row = {
        exchange: r.exchange,
        symbol: r.symbol,
        market: r.market,
        mode: report.mode,
        interval: report.interval,
        time: iso(point.timestamp),
        periodStart: iso(point.periodStart),
        open: point.open,
        high: point.high,
        low: point.low,
        close: point.close,
        volume: point.volume,
        cumulativeVolume: point.cumulativeVolume,
        vwap: point.vwap,
        deviation: point.deviation,
        distancePercent: point.distancePercent,
        zScore: point.zScore,
        cross: point.cross,
        missingCandles: point.missingCandles,
        partial: point.partial,
      };
      for (const band of point.bands) {
        row["lower_" + band.multiplier] = band.lower;
        row["upper_" + band.multiplier] = band.upper;
      }
      return row;
    }),
  );
  const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  const cell = (v: Row[string] | undefined): string => {
    if (v === null || v === undefined) return "";
    const s = String(v);
    return /[",\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
  };
  return (
    [
      columns.join(","),
      ...rows.map((row) => columns.map((c) => cell(row[c])).join(",")),
    ].join("\n") + "\n"
  );
}

function escapeXml(value: string | number): string {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function formatPrice(value: number | null): string {
  return value === null ? "n/a" : String(Number(value.toPrecision(7)));
}

function svg(report: Report, r: Result): string {
  const width = 1080;
  const height = 600;
  const left = 70;
  const right = 960;
  const top = 75;
  const bottom = 450;
  const volumeTop = 475;
  const volumeBottom = 550;
  const step = INTERVAL_MS[report.interval];
  const start = Date.parse(report.start);
  const end = Date.parse(report.end);
  const values: number[] = [];
  for (const point of r.points) {
    values.push(point.close);
    if (point.vwap !== null) values.push(point.vwap);
    for (const band of point.bands) values.push(band.lower, band.upper);
  }
  let min = Math.min(...values);
  let max = Math.max(...values);
  const padding = (max - min) * 0.05 || max * 0.001 || 1;
  min -= padding;
  max += padding;
  const x = (time: number): number =>
    left +
    ((time - start) / Math.max(step, end - start - step)) * (right - left);
  const y = (price: number): number =>
    bottom - ((price - min) / (max - min)) * (bottom - top);
  const path = (get: (point: Point) => number | null): string => {
    let result = "";
    let previous: Point | undefined;
    for (const point of r.points) {
      const v = get(point);
      if (v === null) {
        previous = undefined;
        continue;
      }
      const connected =
        previous !== undefined &&
        previous.timestamp + step === point.timestamp &&
        (report.mode === "rolling" ||
          previous.periodStart === point.periodStart);
      result +=
        (connected ? " L" : " M") +
        x(point.timestamp).toFixed(2) +
        "," +
        y(v).toFixed(2);
      previous = point;
    }
    return result.trim();
  };
  const title = report.asset + " " + report.mode + " VWAP on " + r.exchange;
  const out: string[] = [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' +
      width +
      " " +
      height +
      '" width="' +
      width +
      '" height="' +
      height +
      '" role="img">',
    "<title>" + escapeXml(title) + "</title>",
    '<rect width="100%" height="100%" fill="#ffffff"/>',
    '<g font-family="Arial, sans-serif" font-size="12" fill="#334155">',
    '<text x="70" y="30" font-size="21" font-weight="bold">' +
      escapeXml(title) +
      "</text>",
    '<text x="70" y="53">' +
      escapeXml(
        r.symbol +
          ", " +
          report.interval +
          " candles, " +
          report.start +
          " to " +
          report.end,
      ) +
      "</text>",
  ];
  for (let i = 0; i <= 5; i++) {
    const price = min + ((max - min) * i) / 5;
    const yy = y(price).toFixed(2);
    out.push(
      '<line x1="' +
        left +
        '" x2="' +
        right +
        '" y1="' +
        yy +
        '" y2="' +
        yy +
        '" stroke="#e2e8f0"/>',
      '<text x="' +
        (right + 10) +
        '" y="' +
        yy +
        '">' +
        formatPrice(price) +
        "</text>",
    );
    const time =
      start + Math.round(((end - start - step) * i) / 5 / step) * step;
    out.push(
      '<text x="' +
        x(time).toFixed(2) +
        '" y="575" text-anchor="middle">' +
        escapeXml(iso(time).slice(5, 16).replace("T", " ")) +
        "</text>",
    );
  }
  let previousPeriod: number | undefined;
  for (const point of r.points) {
    if (
      report.mode !== "rolling" &&
      previousPeriod !== undefined &&
      point.periodStart !== previousPeriod
    ) {
      const xx = x(point.periodStart).toFixed(2);
      out.push(
        '<line x1="' +
          xx +
          '" x2="' +
          xx +
          '" y1="' +
          top +
          '" y2="' +
          volumeBottom +
          '" stroke="#94a3b8" stroke-dasharray="4 4"/>',
      );
    }
    previousPeriod = point.periodStart;
  }
  const bandCount = Math.max(0, ...r.points.map((point) => point.bands.length));
  for (let i = 0; i < bandCount; i++) {
    for (const side of ["lower", "upper"] as const) {
      out.push(
        '<path d="' +
          path((point) => point.bands[i]?.[side] ?? null) +
          '" fill="none" stroke="' +
          (i % 2 === 0 ? "#c4b5fd" : "#fcd9b6") +
          '" stroke-width="1.5" stroke-dasharray="5 3"/>',
      );
    }
  }
  out.push(
    '<path d="' +
      path((point) => point.close) +
      '" fill="none" stroke="#1e293b" stroke-width="1.5"/>',
    '<path d="' +
      path((point) => point.vwap) +
      '" fill="none" stroke="#2563eb" stroke-width="2.5"/>',
  );
  const maxVolume = Math.max(0, ...r.points.map((point) => point.volume));
  const barWidth = Math.max(
    1,
    Math.min(12, ((right - left) / Math.max(1, (end - start) / step)) * 0.7),
  );
  for (const point of r.points) {
    if (maxVolume > 0) {
      const h = (point.volume / maxVolume) * (volumeBottom - volumeTop);
      out.push(
        '<rect x="' +
          (x(point.timestamp) - barWidth / 2).toFixed(2) +
          '" y="' +
          (volumeBottom - h).toFixed(2) +
          '" width="' +
          barWidth.toFixed(2) +
          '" height="' +
          h.toFixed(2) +
          '" fill="#cbd5e1"/>',
      );
    }
    if (point.cross) {
      out.push(
        '<circle cx="' +
          x(point.timestamp).toFixed(2) +
          '" cy="' +
          y(point.close).toFixed(2) +
          '" r="3.5" fill="' +
          (point.cross === "above" ? "#16a34a" : "#dc2626") +
          '"><title>' +
          escapeXml(
            iso(point.timestamp) + " crossed " + point.cross + " VWAP",
          ) +
          "</title></circle>",
      );
    }
  }
  out.push(
    '<text x="70" y="594">Black: close   Blue: VWAP   Dashed: VWAP bands   Green or red dot: close crossed above or below VWAP   Times: UTC</text>',
    "</g></svg>",
  );
  return out.join("\n");
}

function periodTable(r: Result, mode: Mode): string {
  const rows =
    mode === "rolling"
      ? [
          {
            start: r.latest.periodStart,
            close: r.latest.close,
            volume: r.latest.cumulativeVolume,
            vwap: r.latest.vwap,
            deviation: r.latest.deviation,
            missingCandles: r.latest.missingCandles,
          },
        ]
      : r.periods;
  return (
    "<table><thead><tr><th>Start (UTC)</th><th>Close</th><th>VWAP</th><th>Deviation</th><th>Volume</th><th>Missing candles</th></tr></thead><tbody>" +
    rows
      .map(
        (row) =>
          "<tr><td>" +
          escapeXml(row.start) +
          "</td><td>" +
          formatPrice(row.close) +
          "</td><td>" +
          formatPrice(row.vwap) +
          "</td><td>" +
          formatPrice(row.deviation) +
          "</td><td>" +
          formatPrice(row.volume) +
          "</td><td>" +
          row.missingCandles +
          "</td></tr>",
      )
      .join("") +
    "</tbody></table>"
  );
}

function render(report: Report, format: string, chart?: string) {
  switch (format) {
    case "json":
      return {
        type: "application/json; charset=utf-8",
        body: JSON.stringify(jsonReport(report), null, 2) + "\n",
      };
    case "csv":
      return { type: "text/csv; charset=utf-8", body: csv(report) };
    case "svg": {
      const r = chart
        ? report.results.find((item) => item.exchange === chart)
        : report.results[0];
      if (!r) throw new Error("No chart data for the requested exchange");
      return { type: "image/svg+xml; charset=utf-8", body: svg(report, r) };
    }
    case "html":
      return {
        type: "text/html; charset=utf-8",
        body:
          '<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' +
          escapeXml(report.asset + " VWAP") +
          "</title><style>body{font-family:Arial,sans-serif;margin:24px;color:#1e293b}svg{max-width:100%;height:auto}table{border-collapse:collapse;margin-bottom:32px}td,th{border:1px solid #cbd5e1;padding:6px 10px;text-align:right}.warning{color:#b91c1c}</style></head><body><h1>" +
          escapeXml(report.asset + " " + report.mode + " VWAP") +
          "</h1>" +
          report.errors
            .map(
              (e) =>
                '<p class="warning">' +
                escapeXml(e.exchange + ": " + e.error) +
                "</p>",
            )
            .join("") +
          report.results
            .map(
              (r) =>
                "<section><h2>" +
                escapeXml(r.exchange + " " + r.symbol) +
                "</h2>" +
                svg(report, r) +
                periodTable(r, report.mode) +
                "</section>",
            )
            .join("") +
          "</body></html>",
      };
    default:
      throw new Error("Unsupported format: " + format);
  }
}

function summary(report: Report): void {
  console.log(
    report.asset +
      " " +
      report.mode +
      " VWAP, " +
      report.interval +
      ", " +
      report.start +
      " to " +
      report.end,
  );
  console.table(
    report.results.map((r) => {
      const row: Row = {
        exchange: r.exchange,
        symbol: r.symbol,
        time: r.latest.timestamp,
        close: formatPrice(r.latest.close),
        vwap: formatPrice(r.latest.vwap),
        distancePercent:
          r.latest.distancePercent === null
            ? null
            : Number(r.latest.distancePercent.toFixed(3)),
        crosses: r.crosses.length,
        missing: r.missingCandles,
      };
      for (const b of r.latest.bands) {
        row["lower " + b.multiplier] = formatPrice(b.lower);
        row["upper " + b.multiplier] = formatPrice(b.upper);
      }
      if (r.execution)
        row.executionBps = Number(r.execution.differenceBps.toFixed(2));
      return row;
    }),
  );
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      asset: { type: "string" },
      exchanges: { type: "string" },
      interval: { type: "string" },
      mode: { type: "string" },
      source: { type: "string" },
      periods: { type: "string" },
      "reset-hour": { type: "string" },
      anchor: { type: "string" },
      window: { type: "string" },
      count: { type: "string" },
      bands: { type: "string" },
      end: { type: "string" },
      "execution-price": { type: "string" },
      side: { type: "string" },
      format: { type: "string" },
      out: { type: "string" },
      port: { type: "string" },
      poll: { type: "string" },
      help: { type: "boolean" },
    },
  });
  if (values.help) {
    console.log(
      "Usage: node crypto-vwap-api.mts [calculate|watch|serve] [options]\n" +
        "  --asset BTC --exchanges hyperliquid,binance (or all)\n" +
        "  --mode daily|weekly|monthly|anchored|rolling\n" +
        "  --interval 1m|5m|15m|1h|4h|1d --periods 3 --reset-hour 0\n" +
        "  --anchor UTC --window 20 --count 100 --bands 1,2\n" +
        "  --source typical|close|ohlc4 --end UTC\n" +
        "  --execution-price PRICE --side buy|sell\n" +
        "  --format table|json|csv|svg|html --out file --port 3000 --poll 60",
    );
    return;
  }
  if (positionals.length > 1)
    throw new Error("Use one command: calculate, watch or serve");
  const command = positionals[0] ?? "calculate";
  const defaults: Input = {};
  for (const key of inputKeys) {
    const value = values[key];
    if (typeof value === "string") defaults[key] = value;
  }
  const config = parseConfig(defaults);

  if (command === "watch") {
    if (config.end !== null) throw new Error("Watch mode does not use --end");
    if (values.out || values.format)
      throw new Error("Watch mode writes JSON lines to standard output");
    const poll = integer("poll", values.poll ?? "60", 15, 3600);
    const seen = new Map<Exchange, string>();
    let stopped = false;
    let wake: (() => void) | undefined;
    const stop = () => {
      stopped = true;
      wake?.();
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    let cachedEnd = "";
    while (!stopped) {
      const report = await collect(config);
      for (const e of report.errors) console.error(e.exchange + ": " + e.error);
      for (const r of report.results) {
        const event = {
          exchange: r.exchange,
          symbol: r.symbol,
          mode: report.mode,
          interval: report.interval,
          ...r.latest,
          execution: r.execution,
        };
        const key = JSON.stringify(event);
        if (seen.get(r.exchange) !== key) {
          console.log(JSON.stringify(event));
          seen.set(r.exchange, key);
        }
      }
      if (
        report.errors.length === 0 &&
        report.results.every((r) => r.missingCandles === 0)
      ) {
        cachedEnd = report.end;
      } else {
        cachedEnd = "";
      }
      // Wait until polling is useful, waking periodically to check for signals.
      while (!stopped) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, poll * 1000);
          wake = () => {
            clearTimeout(timer);
            resolve();
          };
        });
        wake = undefined;
        if (stopped) break;
        const step = INTERVAL_MS[config.interval];
        const boundary = iso(Math.floor(Date.now() / step) * step);
        if (cachedEnd !== boundary) break;
      }
    }
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
    return;
  }

  if (command === "serve") {
    const port = integer("port", values.port ?? "3000", 1, 65535);
    const cache = new Map<
      string,
      { expires: number; promise: Promise<Report> }
    >();
    let active = 0;
    const server = createServer(async (req, res) => {
      try {
        if (req.method !== "GET") {
          res.writeHead(405, { Allow: "GET" }).end("Method not allowed");
          return;
        }
        const url = new URL(req.url ?? "/", "http://127.0.0.1:" + port);
        if (url.pathname !== "/" && url.pathname !== "/api/vwap") {
          res.writeHead(404).end("Not found");
          return;
        }
        const input: Input = { ...defaults };
        let format = url.pathname === "/" ? "html" : "json";
        let chart: string | undefined;
        for (const [key, value] of url.searchParams) {
          const found = inputKeys.find((k) => k === key);
          if (found) input[found] = value;
          else if (key === "format") format = value;
          else if (key === "chart") chart = value;
          else throw new Error("Unknown parameter: " + key);
        }
        if ((input.mode ?? "daily") !== (defaults.mode ?? "daily")) {
          for (const key of ["anchor", "periods", "reset-hour", "window", "count", "interval"] as const) {
            if (!url.searchParams.has(key)) delete input[key];
          }
        }
        const current = parseConfig(input);
        const key = JSON.stringify([current, range(current)]);
        for (const [k, v] of cache)
          if (v.expires <= Date.now()) cache.delete(k);
        let entry = cache.get(key);
        if (!entry) {
          if (active >= 4) {
            res.writeHead(503, { "Retry-After": "5" }).end("Too many requests");
            return;
          }
          if (cache.size >= 50) {
            const oldest = cache.keys().next().value;
            if (oldest !== undefined) cache.delete(oldest);
          }
          active++;
          const promise = collect(current).finally(() => {
            active--;
          });
          entry = { expires: Date.now() + 30_000, promise };
          cache.set(key, entry);
          const inserted = entry;
          promise.catch(() => {
            if (cache.get(key) === inserted) cache.delete(key);
          });
        }
        const report = await entry.promise;
        const output = render(report, format, chart);
        res
          .writeHead(report.results.length ? 200 : 502, {
            "Content-Type": output.type,
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store",
          })
          .end(output.body);
      } catch (error) {
        res
          .writeHead(400, { "Content-Type": "application/json; charset=utf-8" })
          .end(JSON.stringify({ error: errorMessage(error) }));
      }
    });
    server.listen(port, "127.0.0.1", () =>
      console.log("http://127.0.0.1:" + port),
    );
    return;
  }

  if (command !== "calculate") throw new Error("Use calculate, watch or serve");
  const format =
    values.format ?? (values.out ? extname(values.out).slice(1) : "table");
  if (!["table", "json", "csv", "svg", "html"].includes(format))
    throw new Error("Unsupported format");
  if (format === "table" && values.out)
    throw new Error("Choose json, csv, svg or html when writing a file");
  const report = await collect(config);
  for (const e of report.errors) console.error(e.exchange + ": " + e.error);
  for (const r of report.results) {
    if (r.missingCandles)
      console.error(r.exchange + ": " + r.missingCandles + " missing candles");
  }
  if (report.errors.length || report.results.some((r) => r.missingCandles > 0))
    process.exitCode = 2;
  if (!report.results.length) {
    process.exitCode = 1;
    return;
  }
  if (format === "table") summary(report);
  else {
    const output = render(report, format).body;
    if (values.out) {
      await mkdir(dirname(values.out), { recursive: true });
      await writeFile(values.out, output);
      console.error("Wrote " + values.out);
    } else {
      process.stdout.write(output);
    }
  }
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
