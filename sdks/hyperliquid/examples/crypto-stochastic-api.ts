import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { mkdir, readFile, writeFile } from "node:fs/promises";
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

const iso = (time: number): string => new Date(time).toISOString();

const modes = ["slow", "fast", "rsi", "smi"] as const;
type Mode = (typeof modes)[number];
const zones = ["oversold", "neutral", "overbought"] as const;
type Zone = (typeof zones)[number];
const eventTypes = [
  "cross-up",
  "cross-down",
  "enter-oversold",
  "exit-oversold",
  "enter-overbought",
  "exit-overbought",
  "bullish-divergence",
  "bearish-divergence",
] as const;
type EventType = (typeof eventTypes)[number];
const modeNames: Record<Mode, string> = {
  slow: "Slow stochastic oscillator",
  fast: "Fast stochastic oscillator",
  rsi: "Stochastic RSI",
  smi: "Stochastic momentum index",
};

interface StochasticSettings {
  mode: Mode;
  period: number;
  smoothing: number;
  signal: number;
  rsi: number;
  lower: number;
  upper: number;
  pivot: number;
}
const settingKeys = [
  "mode",
  "period",
  "smoothing",
  "signal",
  "rsi",
  "lower",
  "upper",
  "pivot",
] as const;

interface StochasticPoint extends Candle {
  raw: number | null;
  k: number | null;
  d: number | null;
  rsi: number | null;
  flatRange: boolean;
  zone: Zone | null;
}

interface StochasticEvent {
  type: EventType;
  timestamp: number;
  closedAt: string;
  close: number;
  k: number;
  pivotTime?: string;
  previousPivotTime?: string;
}

type Values = (number | null)[];

function sma(values: Values, period: number): Values {
  return values.map((_, i) => {
    if (i + 1 < period) return null;
    let sum = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const value = values[j];
      if (value == null) return null;
      sum += value;
    }
    return sum / period;
  });
}

function ema(values: Values, period: number): Values {
  const result: Values = [];
  const alpha = 2 / (period + 1);
  let window: number[] = [];
  let previous: number | null = null;
  for (const value of values) {
    if (value === null) {
      window = [];
      previous = null;
    } else if (previous !== null) {
      previous += alpha * (value - previous);
    } else {
      window.push(value);
      if (window.length === period)
        previous = window.reduce((sum, v) => sum + v, 0) / period;
    }
    result.push(previous);
  }
  return result;
}

function requiredCandles(s: StochasticSettings): number {
  if (s.mode === "rsi") return s.rsi + s.period + s.smoothing + s.signal - 2;
  if (s.mode === "smi") return s.period + 2 * (s.smoothing - 1) + s.signal - 1;
  return s.period + s.smoothing + s.signal - 2;
}

export function calculateStochastic(
  candles: Candle[],
  settings: StochasticSettings,
) {
  const segments: Candle[][] = [];
  for (const c of candles) {
    const segment = segments.at(-1);
    const previous = segment?.at(-1);
    if (
      segment &&
      previous &&
      c.timestamp === previous.timestamp + INTERVAL_MS[c.interval]
    )
      segment.push(c);
    else segments.push([c]);
  }
  const points: StochasticPoint[] = [];
  const events: StochasticEvent[] = [];

  for (const segment of segments) {
    const step = INTERVAL_MS[segment[0]!.interval];
    const rsi: Values = segment.map(() => null);
    if (settings.mode === "rsi") {
      let gain = 0;
      let loss = 0;
      for (let i = 1; i < segment.length; i++) {
        const change = segment[i]!.close - segment[i - 1]!.close;
        const up = Math.max(change, 0);
        const down = Math.max(-change, 0);
        if (i <= settings.rsi) {
          gain += up / settings.rsi;
          loss += down / settings.rsi;
        } else {
          gain = (gain * (settings.rsi - 1) + up) / settings.rsi;
          loss = (loss * (settings.rsi - 1) + down) / settings.rsi;
        }
        if (i >= settings.rsi)
          rsi[i] =
            gain === 0 && loss === 0
              ? 50
              : loss === 0
                ? 100
                : 100 - 100 / (1 + gain / loss);
      }
    }

    const raw: Values = [];
    const flat: boolean[] = [];
    const distances: Values = [];
    const ranges: Values = [];
    for (let i = 0; i < segment.length; i++) {
      let high = -Infinity;
      let low = Infinity;
      let available = i + 1 >= settings.period;
      if (available)
        for (let j = i - settings.period + 1; j <= i; j++) {
          const c = segment[j]!;
          const h = settings.mode === "rsi" ? rsi[j] : c.high;
          const l = settings.mode === "rsi" ? rsi[j] : c.low;
          if (h == null || l == null) {
            available = false;
            break;
          }
          high = Math.max(high, h);
          low = Math.min(low, l);
        }
      if (!available) {
        raw.push(null);
        flat.push(false);
        distances.push(null);
        ranges.push(null);
        continue;
      }
      const close = settings.mode === "rsi" ? rsi[i]! : segment[i]!.close;
      const range = high - low;
      distances.push(close - (high + low) / 2);
      ranges.push(range);
      flat.push(range === 0);
      raw.push(
        settings.mode === "smi"
          ? range === 0
            ? 0
            : (200 * (close - (high + low) / 2)) / range
          : range === 0
            ? 50
            : (100 * (close - low)) / range,
      );
    }

    let k: Values;
    if (settings.mode === "smi") {
      const numerator = ema(
        ema(distances, settings.smoothing),
        settings.smoothing,
      );
      const denominator = ema(
        ema(ranges, settings.smoothing),
        settings.smoothing,
      );
      k = numerator.map((value, i) => {
        const range = denominator[i];
        if (value === null || range == null) return null;
        return range === 0 ? 0 : (200 * value) / range;
      });
    } else {
      k = sma(raw, settings.smoothing);
    }
    const d =
      settings.mode === "smi"
        ? ema(k, settings.signal)
        : sma(k, settings.signal);

    const local: StochasticPoint[] = [];
    let lineSign = 0;
    let lastLow: { index: number; price: number; k: number } | undefined;
    let lastHigh: { index: number; price: number; k: number } | undefined;

    segment.forEach((c, i) => {
      const main = k[i] ?? null;
      const secondary = d[i] ?? null;
      const zone: Zone | null =
        main === null || secondary === null
          ? null
          : main <= settings.lower
            ? "oversold"
            : main >= settings.upper
              ? "overbought"
              : "neutral";
      const point: StochasticPoint = {
        ...c,
        raw: raw[i] ?? null,
        k: main,
        d: secondary,
        rsi: rsi[i] ?? null,
        flatRange: flat[i] ?? false,
        zone,
      };
      const previous = local[i - 1];
      const emit = (
        type: EventType,
        pivot?: { index: number },
        previousPivot?: { index: number },
      ) => {
        events.push({
          type,
          timestamp: c.timestamp,
          closedAt: iso(c.timestamp + step),
          close: c.close,
          k: main!,
          ...(pivot && previousPivot
            ? {
                pivotTime: iso(segment[pivot.index]!.timestamp),
                previousPivotTime: iso(segment[previousPivot.index]!.timestamp),
              }
            : {}),
        });
      };

      if (main !== null && secondary !== null && zone !== null) {
        const sign = Math.sign(main - secondary);
        if (sign !== 0) {
          if (lineSign !== 0 && sign !== lineSign)
            emit(sign > 0 ? "cross-up" : "cross-down");
          lineSign = sign;
        }
        const before = previous?.zone;
        if (before != null && before !== zone) {
          if (before === "oversold") emit("exit-oversold");
          if (before === "overbought") emit("exit-overbought");
          if (zone === "oversold") emit("enter-oversold");
          if (zone === "overbought") emit("enter-overbought");
        }
      }

      const p = i - settings.pivot;
      const candidate = local[p];
      if (
        p >= settings.pivot &&
        candidate?.zone != null &&
        candidate.k !== null
      ) {
        let isLow = true;
        let isHigh = true;
        for (let j = p - settings.pivot; j <= i; j++) {
          if (j === p) continue;
          const other = segment[j]!;
          const rightSide = j > p;
          if (
            rightSide ? other.low < candidate.low : other.low <= candidate.low
          )
            isLow = false;
          if (
            rightSide
              ? other.high > candidate.high
              : other.high >= candidate.high
          )
            isHigh = false;
        }
        if (isLow) {
          const pivot = { index: p, price: candidate.low, k: candidate.k };
          if (lastLow && pivot.price < lastLow.price && pivot.k > lastLow.k)
            emit("bullish-divergence", pivot, lastLow);
          lastLow = pivot;
        }
        if (isHigh) {
          const pivot = { index: p, price: candidate.high, k: candidate.k };
          if (lastHigh && pivot.price > lastHigh.price && pivot.k < lastHigh.k)
            emit("bearish-divergence", pivot, lastHigh);
          lastHigh = pivot;
        }
      }
      local.push(point);
    });
    points.push(...local);
  }
  return { points, events };
}

const inputKeys = [
  "asset",
  "exchanges",
  "interval",
  "count",
  ...settingKeys,
  "zone",
  "event",
  "end",
] as const;
type Input = Partial<Record<(typeof inputKeys)[number], string>>;

function list(value: string): string[] {
  return [...new Set(value.split(",").map((v) => v.trim()))];
}

function numeric(name: string, value: string, min: number, max: number) {
  const n = Number(value);
  const pattern = min < 0 ? /^-?\d+$/ : /^\d+$/;
  if (!pattern.test(value) || !Number.isSafeInteger(n) || n < min || n > max)
    throw new Error(
      "--" + name + " must be an integer from " + min + " to " + max,
    );
  return n;
}

function choices<T extends string>(
  name: string,
  value: string | undefined,
  allowed: readonly T[],
): T[] {
  if (value === undefined || value.toLowerCase() === "none") return [];
  return list(value.toLowerCase()).map((item) => {
    const found = allowed.find((v) => v === item);
    if (found === undefined)
      throw new Error(
        "--" + name + " must be none or a list from " + allowed.join(", "),
      );
    return found;
  });
}

function parseConfig(input: Input) {
  const assets = list((input.asset ?? "BTC").toUpperCase());
  if (assets.length > 10 || assets.some((a) => !/^[A-Z0-9]{1,20}$/.test(a)))
    throw new Error("--asset must contain 1 to 10 comma-separated base assets");
  const intervalNames = list(input.interval ?? "1d");
  if (!intervalNames.every(isInterval))
    throw new Error(
      "--interval must be a comma-separated list from 1m, 5m, 15m, 1h, 4h, 1d",
    );
  const intervals = intervalNames.filter(isInterval);
  const names =
    input.exchanges === "all"
      ? EXCHANGES
      : list((input.exchanges ?? "hyperliquid").toLowerCase());
  if (!names.every(isExchange))
    throw new Error(
      "--exchanges must be all or a list from " + EXCHANGES.join(","),
    );
  const exchanges = names.filter(isExchange);
  if (assets.length * exchanges.length * intervals.length > 50)
    throw new Error(
      "A report can contain at most 50 combinations of assets, exchanges and intervals",
    );
  const mode = modes.find((m) => m === (input.mode ?? "slow").toLowerCase());
  if (!mode) throw new Error("--mode must be slow, fast, rsi or smi");
  const scaleMin = mode === "smi" ? -100 : 0;
  const settings: StochasticSettings = {
    mode,
    period: numeric(
      "period",
      input.period ?? (mode === "smi" ? "10" : "14"),
      2,
      200,
    ),
    smoothing: numeric(
      "smoothing",
      input.smoothing ?? (mode === "fast" ? "1" : "3"),
      1,
      100,
    ),
    signal: numeric("signal", input.signal ?? "3", 1, 100),
    rsi: numeric("rsi", input.rsi ?? "14", 2, 200),
    lower: numeric(
      "lower",
      input.lower ?? (mode === "smi" ? "-40" : "20"),
      scaleMin,
      100,
    ),
    upper: numeric(
      "upper",
      input.upper ?? (mode === "smi" ? "40" : "80"),
      scaleMin,
      100,
    ),
    pivot: numeric("pivot", input.pivot ?? "3", 1, 20),
  };
  if (mode === "fast" && settings.smoothing !== 1)
    throw new Error(
      "Fast stochastic uses --smoothing 1; use slow mode for smoothed %K",
    );
  if (settings.lower >= settings.upper)
    throw new Error("--lower must be less than --upper");
  const required = requiredCandles(settings);
  const count = numeric("count", input.count ?? "180", 3, 1000);
  if (count < required)
    throw new Error(
      "--count must be at least " + required + " for these settings",
    );
  const positions = choices("zone", input.zone, zones);
  const eventFilter = choices("event", input.event, eventTypes);

  let fixedEnd: number | undefined;
  if (input.end !== undefined) {
    const value = input.end;
    if (
      !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?Z)?$/.test(
        value,
      )
    )
      throw new Error("--end must be a UTC date or timestamp ending in Z");
    fixedEnd = Date.parse(value);
    const day = value.slice(0, 10);
    const dayTime = Date.parse(day + "T00:00:00Z");
    if (
      !Number.isFinite(fixedEnd) ||
      !Number.isFinite(dayTime) ||
      iso(dayTime).slice(0, 10) !== day ||
      fixedEnd > Date.now()
    )
      throw new Error("--end must be a valid UTC time at or before now");
  }
  const now = Date.now();
  const windows = intervals.map((interval) => {
    const step = INTERVAL_MS[interval];
    const end = Math.floor((fixedEnd ?? now) / step) * step;
    if (end < count * step)
      throw new Error("--end is too early for the requested candle count");
    return { interval, end, start: end - count * step };
  });
  return {
    assets,
    exchanges,
    intervals,
    settings,
    count,
    positions,
    eventFilter,
    windows,
  };
}
type Config = ReturnType<typeof parseConfig>;

interface Source {
  exchange: Exchange;
  asset: string;
  interval: Interval;
  start: number;
  end: number;
  symbol?: string | null;
  candles: Candle[];
  sourceError?: string;
}

interface StochasticResult {
  exchange: Exchange;
  asset: string;
  interval: Interval;
  market: "spot" | "perpetual";
  start: number;
  end: number;
  symbol: string | null;
  missing: number;
  sourceError?: string;
  stale: boolean;
  error?: string;
  candles: Candle[];
  latest: StochasticPoint | null;
  points: StochasticPoint[];
  events: StochasticEvent[];
}

export function analyse(s: Source, c: Config): StochasticResult {
  const calculated = calculateStochastic(s.candles, c.settings);
  const last = calculated.points.at(-1);
  const step = INTERVAL_MS[s.interval];
  const stale = last?.timestamp !== s.end - step;
  const error =
    s.sourceError ??
    (!last
      ? "No candles returned"
      : stale
        ? "The latest closed candle is missing"
        : last.zone === null
          ? "Not enough consecutive closed candles to calculate stochastic values"
          : undefined);
  return {
    exchange: s.exchange,
    asset: s.asset,
    interval: s.interval,
    market: MARKETS[s.exchange],
    start: s.start,
    end: s.end,
    symbol: s.candles[0]?.symbol ?? s.symbol ?? null,
    missing: c.count - s.candles.length,
    ...(s.sourceError ? { sourceError: s.sourceError } : {}),
    stale,
    ...(error ? { error } : {}),
    candles: s.candles,
    latest: !error && last ? last : null,
    points: calculated.points,
    events: calculated.events,
  };
}

function makeReport(sources: Source[], c: Config) {
  const results = sources.map((s) => analyse(s, c));
  const matches = results
    .filter(
      (r) =>
        r.latest !== null &&
        (c.positions.length === 0 ||
          (r.latest.zone !== null && c.positions.includes(r.latest.zone))) &&
        (c.eventFilter.length === 0 ||
          r.events.some(
            (e) =>
              e.timestamp === r.latest!.timestamp &&
              c.eventFilter.includes(e.type),
          )),
    )
    .map((r) => marketName(r));
  const alignments = c.assets.flatMap((asset) =>
    c.exchanges.map((exchange) => {
      const group = results.filter(
        (r) => r.exchange === exchange && r.asset === asset,
      );
      const available = group.filter((r) => r.latest);
      const currentZones = new Set(available.map((r) => r.latest!.zone));
      return {
        exchange,
        asset,
        available: available.length,
        requested: c.intervals.length,
        alignment:
          available.length !== c.intervals.length
            ? "incomplete"
            : currentZones.size === 1
              ? [...currentZones][0]!
              : "mixed",
      };
    }),
  );
  return {
    kind: "crypto-stochastic-api" as const,
    settings: c.settings,
    count: c.count,
    positions: c.positions,
    eventFilter: c.eventFilter,
    results,
    matches,
    alignments,
  };
}
type Report = ReturnType<typeof makeReport>;

function marketName(
  r: Pick<StochasticResult, "exchange" | "asset" | "interval">,
) {
  return r.exchange + ":" + r.asset + ":" + r.interval;
}

async function collect(input: Input): Promise<Report> {
  const c = parseConfig(input);
  const jobs: Series[] = c.assets.flatMap((asset) =>
    c.exchanges.flatMap((exchange) =>
      c.intervals.map((interval) => ({ asset, exchange, interval })),
    ),
  );
  const sources: Source[] = new Array(jobs.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(5, jobs.length) }, async () => {
      while (next < jobs.length) {
        const i = next++;
        const job = jobs[i]!;
        const w = c.windows.find((w) => w.interval === job.interval)!;
        const source: Source = {
          ...job,
          start: w.start,
          end: w.end,
          candles: [],
        };
        try {
          const d = await download(job, w.start, w.end);
          source.candles = d.candles;
          if (d.error) source.sourceError = d.error;
          validateCandles(source, c);
        } catch (error) {
          source.candles = [];
          source.sourceError = errorMessage(error);
        }
        sources[i] = source;
      }
    }),
  );
  return makeReport(sources, c);
}

function validateCandles(s: Source, c: Config) {
  const step = INTERVAL_MS[s.interval];
  if (
    !Number.isSafeInteger(s.start) ||
    !Number.isSafeInteger(s.end) ||
    s.start < 0 ||
    s.start % step !== 0 ||
    s.end - s.start !== c.count * step
  )
    throw new Error("Invalid candle window");
  let previous = -Infinity;
  for (const v of s.candles) {
    if (
      !v ||
      typeof v !== "object" ||
      v.exchange !== s.exchange ||
      v.interval !== s.interval ||
      typeof v.symbol !== "string" ||
      !Number.isSafeInteger(v.timestamp) ||
      v.timestamp < s.start ||
      v.timestamp >= s.end ||
      v.timestamp % step !== 0 ||
      v.timestamp <= previous ||
      (previous !== -Infinity && v.symbol !== s.candles[0]!.symbol) ||
      [v.open, v.high, v.low, v.close].some(
        (n) => typeof n !== "number" || !Number.isFinite(n) || n <= 0,
      ) ||
      typeof v.volume !== "number" ||
      !Number.isFinite(v.volume) ||
      v.volume < 0 ||
      v.high < Math.max(v.open, v.close, v.low) ||
      v.low > Math.min(v.open, v.close)
    )
      throw new Error("Invalid or unordered candle for " + marketName(s));
    previous = v.timestamp;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

async function analyseSaved(file: string, input: Input): Promise<Report> {
  const allowed: string[] = [...settingKeys, "zone", "event"];
  for (const key of Object.keys(input))
    if (!allowed.includes(key))
      throw new Error(
        "--" + key + " cannot change a saved report's data range",
      );
  const saved: unknown = JSON.parse(await readFile(file, "utf8"));
  if (
    !isRecord(saved) ||
    saved.kind !== "crypto-stochastic-api" ||
    !isRecord(saved.settings) ||
    !Array.isArray(saved.results) ||
    saved.results.length === 0 ||
    saved.results.length > 50 ||
    !Array.isArray(saved.positions) ||
    !Array.isArray(saved.eventFilter)
  )
    throw new Error("Expected a JSON report saved by crypto-stochastic-api");
  const sources: Source[] = [];
  const seen = new Set<string>();
  for (const r of saved.results as unknown[]) {
    if (
      !isRecord(r) ||
      typeof r.exchange !== "string" ||
      !isExchange(r.exchange) ||
      typeof r.interval !== "string" ||
      !isInterval(r.interval) ||
      typeof r.asset !== "string" ||
      typeof r.start !== "number" ||
      typeof r.end !== "number" ||
      !Array.isArray(r.candles) ||
      (r.sourceError !== undefined && typeof r.sourceError !== "string")
    )
      throw new Error("Invalid saved market");
    const s: Source = {
      exchange: r.exchange,
      asset: r.asset,
      interval: r.interval,
      start: r.start,
      end: r.end,
      candles: r.candles as Candle[],
      ...(typeof r.sourceError === "string"
        ? { sourceError: r.sourceError }
        : {}),
    };
    const key = marketName(s);
    if (seen.has(key)) throw new Error("Duplicate saved market: " + key);
    seen.add(key);
    sources.push(s);
  }
  const restored: Input = {
    asset: [...new Set(sources.map((s) => s.asset))].join(","),
    exchanges: [...new Set(sources.map((s) => s.exchange))].join(","),
    interval: [...new Set(sources.map((s) => s.interval))].join(","),
    count: String(saved.count),
    end: iso(Math.max(...sources.map((s) => s.end))),
  };
  const changedMode =
    input.mode !== undefined &&
    input.mode.toLowerCase() !== saved.settings.mode;
  for (const key of settingKeys)
    if (!changedMode) restored[key] = String(saved.settings[key]);
  if (saved.positions.length > 0)
    restored.zone = saved.positions.map(String).join(",");
  if (saved.eventFilter.length > 0)
    restored.event = saved.eventFilter.map(String).join(",");
  const c = parseConfig({ ...restored, ...input });
  for (const s of sources) {
    validateCandles(s, c);
    const w = c.windows.find((w) => w.interval === s.interval)!;
    if (s.start !== w.start || s.end !== w.end)
      throw new Error("Inconsistent saved window for " + marketName(s));
  }
  return makeReport(sources, c);
}

const formats = ["table", "json", "csv", "svg", "html"] as const;
type Format = (typeof formats)[number];
function isFormat(value: string): value is Format {
  return (formats as readonly string[]).includes(value);
}

function esc(value: string | number): string {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const fmt = (n: number | null | undefined): string =>
  n == null ? "-" : n.toLocaleString("en-GB", { maximumSignificantDigits: 6 });

const timeLabel = (n: number): string => iso(n).slice(0, 16).replace("T", " ");

function visible(report: Report, includeErrors = true): StochasticResult[] {
  return report.results.filter(
    (r) =>
      report.matches.includes(marketName(r)) ||
      (includeErrors && r.latest === null),
  );
}

const headers = [
  "Market",
  "Close",
  "Main line",
  "Signal line",
  "Zone",
  "Latest events",
];

function row(r: StochasticResult): string[] {
  const p = r.latest;
  const latestEvents = p
    ? r.events.filter((e) => e.timestamp === p.timestamp).map((e) => e.type)
    : [];
  return [
    marketName(r),
    fmt(p?.close),
    fmt(p?.k),
    fmt(p?.d),
    p?.zone ?? r.error ?? "Unavailable",
    latestEvents.join(", ") || "-",
  ];
}

function csv(report: Report): string {
  const columns = [
    "exchange",
    "asset",
    "market",
    "symbol",
    "interval",
    "mode",
    "timestamp",
    "open",
    "high",
    "low",
    "close",
    "volume",
    "rsi",
    "raw",
    "k",
    "d",
    "zone",
    "flat_range",
    "events",
    "error",
  ];
  const lines: unknown[][] = [columns];
  for (const r of report.results) {
    const prefix = [
      r.exchange,
      r.asset,
      r.market,
      r.symbol,
      r.interval,
      report.settings.mode,
    ];
    const events = new Map<number, string[]>();
    for (const e of r.events) {
      const group = events.get(e.timestamp) ?? [];
      group.push(e.type);
      events.set(e.timestamp, group);
    }
    for (const p of r.points) {
      lines.push([
        ...prefix,
        iso(p.timestamp),
        p.open,
        p.high,
        p.low,
        p.close,
        p.volume,
        p.rsi,
        p.raw,
        p.k,
        p.d,
        p.zone,
        p.flatRange,
        (events.get(p.timestamp) ?? []).join("|"),
        r.error ?? "",
      ]);
    }
    if (r.points.length === 0)
      lines.push(
        columns.map((_, i) =>
          i < prefix.length
            ? prefix[i]
            : i === columns.length - 1
              ? r.error
              : "",
        ),
      );
  }
  return (
    lines
      .map((line) =>
        line
          .map((value) => {
            let s = value == null ? "" : String(value);
            if (typeof value === "string" && /^[=+@\-\t\r]/.test(s))
              s = "'" + s;
            return '"' + s.replaceAll('"', '""') + '"';
          })
          .join(","),
      )
      .join("\n") + "\n"
  );
}

function svg(r: StochasticResult, settings: StochasticSettings): string {
  const width = 1100;
  const left = 85;
  const right = 25;
  const priceTop = 90;
  const priceBottom = 330;
  const oscTop = 385;
  const oscBottom = 605;
  const title = marketName(r) + (r.symbol ? " (" + r.symbol + ")" : "");
  const name = modeNames[settings.mode];
  if (r.points.length === 0)
    return (
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1100 120" role="img"><text x="20" y="60">' +
      esc(title + ": " + (r.error ?? "No candles")) +
      "</text></svg>"
    );
  let min = Math.min(...r.points.map((p) => p.low));
  let max = Math.max(...r.points.map((p) => p.high));
  const padding = (max - min) * 0.06 || Math.max(max * 0.01, 1e-12);
  min = Math.max(0, min - padding);
  max += padding;
  const oscMin = settings.mode === "smi" ? -100 : 0;
  const step = INTERVAL_MS[r.interval];
  const count = Math.max(1, (r.end - step - r.start) / step);
  const x = (t: number) =>
    left + ((t - r.start) / step / count) * (width - left - right);
  const y = (v: number) =>
    priceBottom - ((v - min) / (max - min)) * (priceBottom - priceTop);
  const oy = (v: number) =>
    oscBottom - ((v - oscMin) / (100 - oscMin)) * (oscBottom - oscTop);
  const n = (v: number) => v.toFixed(2);
  const mainColour = "#2563eb";
  const signalColour = "#c2410c";
  const parts: string[] = [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1100 680" role="img" aria-label="' +
      esc(name + " for " + title) +
      '">',
    '<rect width="1100" height="680" fill="#ffffff"/>',
  ];
  const text = (
    xx: number,
    yy: number,
    value: string,
    anchor = "start",
    size = 12,
    colour = "#4b5563",
  ) =>
    parts.push(
      '<text x="' +
        n(xx) +
        '" y="' +
        n(yy) +
        '" text-anchor="' +
        anchor +
        '" font-family="sans-serif" font-size="' +
        size +
        '" fill="' +
        colour +
        '">' +
        esc(value) +
        "</text>",
    );
  text(left, 30, title + ": " + name, "start", 21, "#111827");
  const legend: [string, string][] = [
    [settings.mode === "smi" ? "SMI" : "%K", mainColour],
    [settings.mode === "smi" ? "Signal line" : "%D", signalColour],
    ["Bullish divergence", "#15803d"],
    ["Bearish divergence", "#b91c1c"],
  ];
  legend.forEach(([label, colour], i) => {
    const lx = left + i * 220;
    parts.push(
      '<line x1="' +
        lx +
        '" y1="55" x2="' +
        (lx + 22) +
        '" y2="55" stroke="' +
        colour +
        '" stroke-width="3"/>',
    );
    text(lx + 29, 59, label, "start", 13);
  });
  const horizontal = (
    yy: number,
    colour: string,
    label: string,
    dashed = false,
  ) => {
    parts.push(
      '<line x1="' +
        left +
        '" y1="' +
        n(yy) +
        '" x2="' +
        (width - right) +
        '" y2="' +
        n(yy) +
        '" stroke="' +
        colour +
        '"' +
        (dashed ? ' stroke-dasharray="4 4"' : "") +
        "/>",
    );
    text(left - 8, yy + 4, label, "end");
  };
  for (let i = 0; i <= 4; i++) {
    const value = min + ((max - min) * i) / 4;
    horizontal(y(value), "#e5e7eb", fmt(value));
  }
  parts.push(
    '<rect x="' +
      left +
      '" y="' +
      n(oy(settings.upper)) +
      '" width="' +
      (width - left - right) +
      '" height="' +
      n(oy(settings.lower) - oy(settings.upper)) +
      '" fill="#f8fafc"/>',
  );
  const ticks = new Set<number>([oscMin, 100]);
  for (const value of ticks)
    if (
      Math.abs(oy(value) - oy(settings.lower)) >= 13 &&
      Math.abs(oy(value) - oy(settings.upper)) >= 13
    )
      horizontal(oy(value), "#e5e7eb", String(value));
  if (
    settings.mode === "smi" &&
    Math.abs(oy(0) - oy(settings.lower)) >= 13 &&
    Math.abs(oy(0) - oy(settings.upper)) >= 13
  )
    horizontal(oy(0), "#e5e7eb", "0");
  horizontal(oy(settings.lower), "#9ca3af", String(settings.lower), true);
  horizontal(oy(settings.upper), "#9ca3af", String(settings.upper), true);
  text(left, 365, name, "start", 14, "#111827");

  const candleWidth = Math.max(
    1,
    Math.min(9, ((width - left - right) / count) * 0.55),
  );
  for (const p of r.points) {
    const colour = p.close >= p.open ? "#64748b" : "#334155";
    const xx = x(p.timestamp);
    parts.push(
      '<line x1="' +
        n(xx) +
        '" x2="' +
        n(xx) +
        '" y1="' +
        n(y(p.high)) +
        '" y2="' +
        n(y(p.low)) +
        '" stroke="' +
        colour +
        '"/>',
      '<rect x="' +
        n(xx - candleWidth / 2) +
        '" y="' +
        n(Math.min(y(p.open), y(p.close))) +
        '" width="' +
        n(candleWidth) +
        '" height="' +
        n(Math.max(1, Math.abs(y(p.open) - y(p.close)))) +
        '" fill="' +
        (p.close >= p.open ? "#ffffff" : colour) +
        '" stroke="' +
        colour +
        '"/>',
    );
  }
  for (const [key, colour] of [
    ["k", mainColour],
    ["d", signalColour],
  ] as const) {
    let path = "";
    let previous: StochasticPoint | undefined;
    for (const p of r.points) {
      const value = p[key];
      if (value === null) {
        previous = undefined;
        continue;
      }
      const connect =
        previous !== undefined && p.timestamp - previous.timestamp === step;
      path +=
        (connect ? " L " : " M ") + n(x(p.timestamp)) + " " + n(oy(value));
      previous = p;
    }
    parts.push(
      '<path d="' +
        path +
        '" fill="none" stroke="' +
        colour +
        '" stroke-width="1.8"/>',
    );
  }
  const byTime = new Map(r.points.map((p) => [p.timestamp, p]));
  for (const e of r.events) {
    if (!e.pivotTime || !e.previousPivotTime) continue;
    const a = byTime.get(Date.parse(e.previousPivotTime));
    const b = byTime.get(Date.parse(e.pivotTime));
    if (!a || !b || a.k === null || b.k === null) continue;
    const bullish = e.type === "bullish-divergence";
    const colour = bullish ? "#15803d" : "#b91c1c";
    const segment = (ay: number, by: number) =>
      '<line x1="' +
      n(x(a.timestamp)) +
      '" y1="' +
      n(ay) +
      '" x2="' +
      n(x(b.timestamp)) +
      '" y2="' +
      n(by) +
      '" stroke="' +
      colour +
      '" stroke-width="2"/>';
    parts.push(
      segment(y(bullish ? a.low : a.high), y(bullish ? b.low : b.high)),
      segment(oy(a.k), oy(b.k)),
    );
  }
  for (let i = 0; i <= 4; i++) {
    const t = r.start + Math.round((count * i) / 4) * step;
    text(
      x(t),
      630,
      r.interval === "1d" ? iso(t).slice(0, 10) : timeLabel(t),
      i === 0 ? "start" : i === 4 ? "end" : "middle",
    );
  }
  text(
    left,
    660,
    "Times are UTC. " +
      (r.error
        ? "Unavailable: " + r.error
        : "Closed candles. Divergence lines connect the two swing points used in each comparison."),
  );
  parts.push("</svg>");
  return parts.join("");
}

function selectChart(report: Report, chart?: string): StochasticResult {
  const choices = visible(report, false);
  if (chart === undefined) {
    const first = choices[0];
    if (!first) throw new Error("No matching market is available to draw");
    return first;
  }
  const parts = chart.split(":");
  if (parts.length === 3) parts[1] = parts[1]!.toUpperCase();
  const name = parts.join(":");
  const found = choices.find((r) => marketName(r) === name);
  if (!found)
    throw new Error(
      "--chart must identify an available, matching market as exchange:ASSET:interval",
    );
  return found;
}

function render(report: Report, format: Format, chart?: string): string {
  const shown = visible(report);
  if (format === "json") return JSON.stringify(report, null, 2) + "\n";
  if (format === "csv") return csv(report);
  if (format === "svg")
    return svg(selectChart(report, chart), report.settings) + "\n";
  if (format === "html") {
    const table =
      "<table><thead><tr>" +
      headers.map((h) => "<th>" + esc(h) + "</th>").join("") +
      "</tr></thead><tbody>" +
      shown
        .map(
          (r) =>
            "<tr>" +
            row(r)
              .map((v) => "<td>" + esc(v) + "</td>")
              .join("") +
            "</tr>",
        )
        .join("") +
      "</tbody></table>";
    const drawings = (
      chart === undefined
        ? visible(report, false)
        : [selectChart(report, chart)]
    )
      .map((r) => svg(r, report.settings))
      .join("");
    const s = report.settings;
    return (
      '<!doctype html><html lang="en-GB"><head><meta charset="utf-8">' +
      '<meta name="viewport" content="width=device-width,initial-scale=1">' +
      "<title>Crypto stochastic indicators</title><style>" +
      "body{font-family:sans-serif;margin:24px;color:#111827}" +
      "table{border-collapse:collapse;width:100%;font-size:14px}" +
      "th,td{padding:8px;border-bottom:1px solid #e5e7eb;text-align:left}" +
      "svg{display:block;width:100%;height:auto;margin:24px 0}" +
      ".scroll{overflow-x:auto}</style></head><body><h1>Crypto stochastic indicators</h1>" +
      "<p>Settings: " +
      modeNames[s.mode] +
      ", period " +
      s.period +
      ", smoothing " +
      s.smoothing +
      ", signal " +
      s.signal +
      (s.mode === "rsi" ? ", RSI period " + s.rsi : "") +
      ", thresholds " +
      s.lower +
      " and " +
      s.upper +
      '.</p><div class="scroll">' +
      table +
      "</div>" +
      (shown.length === 0
        ? "<p>No markets match the selected filters.</p>"
        : "") +
      drawings +
      "</body></html>\n"
    );
  }
  const data = [headers, ...shown.map(row)];
  const widths = headers.map((_, i) =>
    Math.max(...data.map((r) => r[i]!.length)),
  );
  return (
    data
      .map((r) =>
        r
          .map((v, i) => v.padEnd(widths[i]!))
          .join("  ")
          .trimEnd(),
      )
      .join("\n") +
    "\n" +
    (shown.length === 0 ? "No markets match the selected filters.\n" : "")
  );
}

async function main() {
  const controlKeys = [
    "format",
    "out",
    "chart",
    "poll",
    "port",
    "input",
  ] as const;
  const options = Object.fromEntries(
    [...inputKeys, ...controlKeys].map((k) => [k, { type: "string" as const }]),
  );
  const { values, positionals } = parseArgs({
    options: { ...options, help: { type: "boolean" } },
    allowPositionals: true,
    strict: true,
  });
  const args: Record<string, string> = {};
  for (const [k, v] of Object.entries(values))
    if (typeof v === "string") args[k] = v;
  if (values.help) {
    console.log(
      "Usage: node crypto-stochastic-api.mts [watch|serve] [options]\nOptions: " +
        [...inputKeys, ...controlKeys].map((k) => "--" + k).join(", "),
    );
    return;
  }
  const mode = positionals[0] ?? "report";
  if (positionals.length > 1 || !["report", "watch", "serve"].includes(mode))
    throw new Error("Use the report, watch or serve command");
  const input: Input = {};
  for (const k of inputKeys) if (args[k] !== undefined) input[k] = args[k];
  if (args.input !== undefined && mode !== "report")
    throw new Error("--input is available only for a single report");
  if (args.input === undefined) parseConfig(input);

  const extension = args.out
    ? extname(args.out).slice(1).toLowerCase()
    : undefined;
  const format = args.format ?? extension ?? "table";
  if (!isFormat(format))
    throw new Error("--format must be table, json, csv, svg or html");
  if (extension !== undefined && extension !== format)
    throw new Error("--out extension must match --format");

  if (mode === "watch") {
    if (
      args.out !== undefined ||
      args.chart !== undefined ||
      args.port !== undefined ||
      input.end !== undefined
    )
      throw new Error(
        "Watch mode does not use --out, --chart, --port or --end",
      );
    if (args.format !== undefined && args.format !== "json")
      throw new Error("Watch mode prints JSON lines");
    const poll = numeric("poll", args.poll ?? "60", 10, 3600);
    const controller = new AbortController();
    const stop = () => controller.abort();
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    const seen = new Map<string, number>();
    const failed = new Set<string>();
    try {
      while (!controller.signal.aborted) {
        const report = await collect(input);
        for (const r of report.results) {
          const key = marketName(r);
          if (!r.latest) {
            if (!failed.has(key))
              console.error(
                JSON.stringify({
                  type: "unavailable",
                  market: key,
                  error: r.error,
                }),
              );
            failed.add(key);
            continue;
          }
          if (failed.delete(key))
            console.error(JSON.stringify({ type: "recovered", market: key }));
          const current = r.latest.timestamp;
          const previous = seen.get(key);
          const matched = report.matches.includes(key);
          if (previous === undefined) {
            console.log(
              JSON.stringify({
                type: "initial",
                market: key,
                matched,
                latest: r.latest,
              }),
            );
          } else if (current > previous) {
            console.log(
              JSON.stringify({
                type: "update",
                market: key,
                matched,
                latest: r.latest,
                events: r.events.filter(
                  (e) => e.timestamp > previous && e.timestamp <= current,
                ),
              }),
            );
          }
          if (previous === undefined || current > previous)
            seen.set(key, current);
        }
        if (!controller.signal.aborted)
          await new Promise<void>((resolve) => {
            const done = () => {
              clearTimeout(timer);
              controller.signal.removeEventListener("abort", done);
              resolve();
            };
            const timer = setTimeout(done, poll * 1000);
            controller.signal.addEventListener("abort", done, { once: true });
          });
      }
    } finally {
      process.removeListener("SIGINT", stop);
      process.removeListener("SIGTERM", stop);
    }
    return;
  }

  if (mode === "serve") {
    for (const key of ["out", "poll", "format"])
      if (args[key] !== undefined)
        throw new Error("Server mode does not use --" + key);
    const port = numeric("port", args.port ?? "3000", 1, 65535);
    const cache = new Map<string, { time: number; report: Promise<Report> }>();
    let active = 0;
    const server = createServer(async (req, res) => {
      const send = (status: number, type: string, content: string) => {
        res
          .writeHead(status, {
            "Content-Type": type + "; charset=utf-8",
            "X-Content-Type-Options": "nosniff",
          })
          .end(content);
      };
      try {
        if (req.method !== "GET") {
          res.setHeader("Allow", "GET");
          send(405, "text/plain", "Method not allowed");
          return;
        }
        const url = new URL(req.url ?? "/", "http://127.0.0.1");
        if (url.pathname !== "/" && url.pathname !== "/api/stochastic") {
          send(404, "text/plain", "Not found");
          return;
        }
        const query: Input = { ...input };
        let f: Format = url.pathname === "/" ? "html" : "json";
        let chart = args.chart;
        const used = new Set<string>();
        try {
          for (const [k, v] of url.searchParams) {
            if (used.has(k)) throw new Error("Duplicate query parameter: " + k);
            used.add(k);
            if (k === "format") {
              if (!isFormat(v)) throw new Error("Unknown format");
              f = v;
            } else if (k === "chart") chart = v;
            else if ((inputKeys as readonly string[]).includes(k))
              query[k as keyof Input] = v;
            else throw new Error("Unknown query parameter: " + k);
          }
          if (
            used.has("mode") &&
            query.mode !== undefined &&
            (input.mode ?? "slow").toLowerCase() !== query.mode.toLowerCase()
          ) {
            for (const key of settingKeys)
              if (key !== "mode" && !used.has(key)) delete query[key];
          }
          parseConfig(query);
        } catch (error) {
          send(400, "text/plain", errorMessage(error));
          return;
        }
        const key = JSON.stringify(parseConfig(query));
        const now = Date.now();
        for (const [k, v] of cache) if (now - v.time >= 30_000) cache.delete(k);
        let entry = cache.get(key);
        if (!entry) {
          if (active >= 4) {
            send(503, "text/plain", "Server busy");
            return;
          }
          if (cache.size >= 30) cache.delete(cache.keys().next().value!);
          active++;
          const report = collect(query).finally(() => {
            active--;
          });
          entry = { time: now, report };
          cache.set(key, entry);
          const saved = entry;
          void report.catch(() => {
            if (cache.get(key) === saved) cache.delete(key);
          });
        }
        const report = await entry.report;
        let output: string;
        try {
          output = render(report, f, chart);
        } catch (error) {
          send(400, "text/plain", errorMessage(error));
          return;
        }
        const types: Record<Format, string> = {
          table: "text/plain",
          json: "application/json",
          csv: "text/csv",
          svg: "image/svg+xml",
          html: "text/html",
        };
        send(200, types[f], output);
      } catch (error) {
        send(500, "text/plain", errorMessage(error));
      }
    });
    server.on("error", (error) => {
      console.error(errorMessage(error));
      process.exitCode = 1;
    });
    server.listen(port, "127.0.0.1", () => {
      console.error("Stochastic dashboard: http://127.0.0.1:" + port);
    });
    const stop = () => {
      server.close();
      server.closeAllConnections();
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    return;
  }

  if (args.poll !== undefined || args.port !== undefined)
    throw new Error("--poll is for watch mode and --port is for server mode");
  if (args.chart !== undefined && format !== "svg" && format !== "html")
    throw new Error("--chart requires SVG or HTML output");
  const report =
    args.input !== undefined
      ? await analyseSaved(args.input, input)
      : await collect(input);
  const output = render(report, format, args.chart);
  if (args.out) {
    await mkdir(dirname(args.out), { recursive: true });
    await writeFile(args.out, output);
    console.error("Saved " + args.out);
  } else process.stdout.write(output);
  if (report.results.some((r) => !r.latest)) {
    for (const r of report.results)
      if (!r.latest)
        console.error(marketName(r) + ": " + (r.error ?? "Unavailable"));
    process.exitCode = 1;
  }
}

const invoked =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
if (invoked) {
  main().catch((error: unknown) => {
    console.error(errorMessage(error));
    process.exitCode = 1;
  });
}
