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

const iso = (time: number): string => new Date(time).toISOString();

interface MacdOptions {
  fast: number;
  slow: number;
  signal: number;
  pivot: number;
}
interface Config extends MacdOptions {
  asset: string;
  exchanges: Exchange[];
  interval: Interval;
  count: number;
  warmup: number;
  end: number;
}
type SeriesValue = number | null;
interface Bar {
  time: string;
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  fastEma: SeriesValue;
  slowEma: SeriesValue;
  macd: SeriesValue;
  signal: SeriesValue;
  histogram: SeriesValue;
  macdPercent: SeriesValue;
}
type EventType =
  | "bullish-signal-cross"
  | "bearish-signal-cross"
  | "bullish-zero-cross"
  | "bearish-zero-cross"
  | "bullish-divergence"
  | "bearish-divergence";
interface MacdEvent {
  id: string;
  type: EventType;
  time: string;
  confirmedAt: string;
  close: number;
  macd: number;
  signal: SeriesValue;
  histogram: SeriesValue;
  previousPivotTime?: string;
}

function ema(values: SeriesValue[], period: number): SeriesValue[] {
  const result: SeriesValue[] = [];
  const initial: number[] = [];
  let previous: number | undefined;
  const alpha = 2 / (period + 1);
  for (const value of values) {
    if (value === null) {
      result.push(null);
      continue;
    }
    if (previous === undefined) {
      initial.push(value);
      if (initial.length < period) {
        result.push(null);
        continue;
      }
      previous = initial.reduce((sum, v) => sum + v, 0) / period;
    } else {
      previous += alpha * (value - previous);
    }
    result.push(previous);
  }
  return result;
}

function clean(value: number, scale: number): number {
  return Math.abs(value) <= Math.max(Math.abs(scale), 1e-300) * 1e-12
    ? 0
    : value;
}

export function calculateMacd(candles: Candle[], o: MacdOptions) {
  const sorted = [...candles].sort((a, b) => a.timestamp - b.timestamp);
  const segments: Candle[][] = [];
  for (const c of sorted) {
    const segment = segments.at(-1);
    const last = segment?.at(-1);
    if (!segment || !last) {
      segments.push([c]);
    } else if (c.timestamp === last.timestamp) {
      throw new Error("Duplicate candle at " + iso(c.timestamp));
    } else if (c.timestamp - last.timestamp !== INTERVAL_MS[last.interval]) {
      segments.push([c]);
    } else {
      segment.push(c);
    }
  }
  const bars: Bar[] = [];
  const events: MacdEvent[] = [];
  for (const segment of segments) {
    const closes = segment.map((c) => c.close);
    const fast = ema(closes, o.fast);
    const slow = ema(closes, o.slow);
    const macd = closes.map((close, i) => {
      const f = fast[i];
      const s = slow[i];
      return f == null || s == null
        ? null
        : clean(f - s, Math.max(Math.abs(close), Math.abs(f), Math.abs(s)));
    });
    const signal = ema(macd, o.signal);
    const start = bars.length;
    let signalDirection = 0;
    let zeroDirection = 0;
    for (let i = 0; i < segment.length; i++) {
      const c = segment[i]!;
      const m = macd[i] ?? null;
      const s = signal[i] ?? null;
      const h =
        m !== null && s !== null
          ? clean(m - s, Math.max(Math.abs(c.close), Math.abs(m), Math.abs(s)))
          : null;
      const bar: Bar = {
        time: iso(c.timestamp),
        timestamp: c.timestamp,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume,
        fastEma: fast[i] ?? null,
        slowEma: slow[i] ?? null,
        macd: m,
        signal: s,
        histogram: h,
        macdPercent: m !== null && c.close !== 0 ? (m / c.close) * 100 : null,
      };
      bars.push(bar);
      if (m === null) continue;
      const add = (type: EventType) =>
        events.push({
          id: type + ":" + c.timestamp,
          type,
          time: bar.time,
          confirmedAt: iso(c.timestamp + INTERVAL_MS[c.interval]),
          close: c.close,
          macd: m,
          signal: s,
          histogram: h,
        });
      const z = Math.sign(m);
      if (z !== 0) {
        if (zeroDirection !== 0 && z !== zeroDirection)
          add(z > 0 ? "bullish-zero-cross" : "bearish-zero-cross");
        zeroDirection = z;
      }
      if (h !== null) {
        const direction = Math.sign(h);
        if (direction !== 0) {
          if (signalDirection !== 0 && direction !== signalDirection)
            add(
              direction > 0 ? "bullish-signal-cross" : "bearish-signal-cross",
            );
          signalDirection = direction;
        }
      }
    }

    let previousHigh: Bar | undefined;
    let previousLow: Bar | undefined;
    for (let i = o.pivot; i + o.pivot < segment.length; i++) {
      const pivot = bars[start + i]!;
      if (pivot.macd === null) continue;
      let high = true;
      let low = true;
      for (let j = i - o.pivot; j <= i + o.pivot; j++) {
        if (j === i) continue;
        const other = bars[start + j]!;
        if (other.macd === null) {
          high = false;
          low = false;
          break;
        }
        if (j < i) {
          if (other.close >= pivot.close) high = false;
          if (other.close <= pivot.close) low = false;
        } else {
          if (other.close > pivot.close) high = false;
          if (other.close < pivot.close) low = false;
        }
      }
      const confirmed = segment[i + o.pivot]!;
      const divergence = (type: EventType, previous: Bar) => {
        events.push({
          id: type + ":" + pivot.timestamp,
          type,
          time: pivot.time,
          confirmedAt: iso(
            confirmed.timestamp + INTERVAL_MS[confirmed.interval],
          ),
          close: pivot.close,
          macd: pivot.macd!,
          signal: pivot.signal,
          histogram: pivot.histogram,
          previousPivotTime: previous.time,
        });
      };
      if (high) {
        if (
          previousHigh?.macd != null &&
          pivot.close > previousHigh.close &&
          pivot.macd < previousHigh.macd
        )
          divergence("bearish-divergence", previousHigh);
        previousHigh = pivot;
      }
      if (low) {
        if (
          previousLow?.macd != null &&
          pivot.close < previousLow.close &&
          pivot.macd > previousLow.macd
        )
          divergence("bullish-divergence", previousLow);
        previousLow = pivot;
      }
    }
  }
  events.sort(
    (a, b) =>
      Date.parse(a.confirmedAt) - Date.parse(b.confirmedAt) ||
      a.type.localeCompare(b.type),
  );
  const last = bars.at(-1);
  const state: "above" | "below" | "equal" | "unavailable" =
    !last || last.histogram === null
      ? "unavailable"
      : last.histogram > 0
        ? "above"
        : last.histogram < 0
          ? "below"
          : "equal";
  let histogramTrend: "rising" | "falling" | "unchanged" | "unavailable" =
    "unavailable";
  const before = bars.at(-2);
  if (
    last?.histogram != null &&
    before?.histogram != null &&
    segments.length > 0 &&
    (segments.at(-1)?.length ?? 0) >= 2
  ) {
    histogramTrend =
      last.histogram > before.histogram
        ? "rising"
        : last.histogram < before.histogram
          ? "falling"
          : "unchanged";
  }
  return { bars, events, state, histogramTrend, segments: segments.length };
}

type Analysis = ReturnType<typeof calculateMacd>;
interface Result extends Analysis {
  exchange: Exchange;
  market: "spot" | "perpetual";
  symbol: string | null;
  missing: number;
  error?: string;
}
interface Report {
  asset: string;
  interval: Interval;
  start: string;
  end: string;
  generatedAt: string;
  fast: number;
  slow: number;
  signal: number;
  pivot: number;
  comparison: {
    above: number;
    below: number;
    equal: number;
    unavailable: number;
  };
  results: Result[];
}

const inputKeys = [
  "asset",
  "exchanges",
  "interval",
  "count",
  "fast",
  "slow",
  "signal",
  "pivot",
  "end",
] as const;
type Input = Partial<Record<(typeof inputKeys)[number], string>>;

function integer(
  input: Input,
  key: (typeof inputKeys)[number],
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = input[key];
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (
    !/^\d+$/.test(raw) ||
    !Number.isInteger(value) ||
    value < min ||
    value > max
  )
    throw new Error(
      "--" + key + " must be an integer from " + min + " to " + max,
    );
  return value;
}

function list(value: string): string[] {
  return [...new Set(value.split(",").map((s) => s.trim().toLowerCase()))];
}

function parseConfig(input: Input): Config {
  const asset = (input.asset ?? "BTC").toUpperCase();
  if (!/^[A-Z0-9]{1,20}$/.test(asset)) throw new Error("Invalid --asset");
  const interval = input.interval ?? "1d";
  if (!isInterval(interval))
    throw new Error(
      "--interval must be one of " + Object.keys(INTERVAL_MS).join(", "),
    );
  const requested = input.exchanges ?? "hyperliquid";
  const exchanges =
    requested === "all"
      ? [...EXCHANGES]
      : list(requested).map((e) => {
          if (!isExchange(e)) throw new Error("Unknown exchange: " + e);
          return e;
        });
  const count = integer(input, "count", 180, 10, 1000);
  const fast = integer(input, "fast", 12, 2, 199);
  const slow = integer(input, "slow", 26, 3, 200);
  if (fast >= slow) throw new Error("--fast must be smaller than --slow");
  const signal = integer(input, "signal", 9, 2, 100);
  const pivot = integer(input, "pivot", 5, 1, 20);
  const warmup = Math.max(3 * slow + signal, slow + signal + 4 * pivot);
  const step = INTERVAL_MS[interval];
  const now = Math.floor(Date.now() / step) * step;
  let end = now;
  if (input.end !== undefined) {
    if (
      !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?Z)?$/.test(
        input.end,
      )
    )
      throw new Error("--end must be a UTC date or timestamp ending in Z");
    end = Date.parse(input.end);
    if (!Number.isFinite(end) || end % step !== 0 || end > now)
      throw new Error(
        "--end must be aligned to a closed candle and cannot be in the future",
      );
  }
  return {
    asset,
    exchanges,
    interval,
    count,
    fast,
    slow,
    signal,
    pivot,
    warmup,
    end,
  };
}

async function collect(input: Input): Promise<Report> {
  const c = parseConfig(input);
  const step = INTERVAL_MS[c.interval];
  const end = c.end;
  const start = end - c.count * step;
  const from = start - c.warmup * step;
  const results: Result[] = new Array(c.exchanges.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(5, c.exchanges.length) }, async () => {
      while (next < c.exchanges.length) {
        const index = next++;
        const exchange = c.exchanges[index]!;
        const d = await download(
          { exchange, asset: c.asset, interval: c.interval },
          from,
          end,
        );
        const a = calculateMacd(d.candles, c);
        const stale = d.candles.at(-1)?.timestamp !== end - step;
        const error =
          d.error ??
          (d.candles.length === 0 ? "No candles returned" : undefined);
        results[index] = {
          exchange,
          market: MARKETS[exchange],
          symbol: d.candles[0]?.symbol ?? null,
          missing: d.missing.filter((t) => t >= start).length,
          bars: a.bars.filter((b) => b.timestamp >= start),
          events: a.events.filter((x) => Date.parse(x.confirmedAt) > start),
          state: stale || error ? "unavailable" : a.state,
          histogramTrend: stale || error ? "unavailable" : a.histogramTrend,
          segments: a.segments,
          ...(error ? { error } : {}),
        };
      }
    }),
  );
  const comparison = { above: 0, below: 0, equal: 0, unavailable: 0 };
  for (const r of results) comparison[r.state]++;
  return {
    asset: c.asset,
    interval: c.interval,
    start: iso(start),
    end: iso(end),
    generatedAt: iso(Date.now()),
    fast: c.fast,
    slow: c.slow,
    signal: c.signal,
    pivot: c.pivot,
    comparison,
    results,
  };
}

const fixed = (n: number | null | undefined, digits = 2): string =>
  n === null || n === undefined ? "" : String(Number(n.toFixed(digits)));

const priceText = (n: number | null): string =>
  n === null ? "" : n >= 1 ? fixed(n, 2) : String(Number(n.toPrecision(6)));

type Row = Record<string, string | number | boolean | null>;

function csvRows(rows: (string | number | null)[][]): string {
  const escape = (v: string | number | null): string => {
    const s = v === null ? "" : String(v);
    const safe = /^[=+@-]/.test(s) && typeof v === "string" ? "'" + s : s;
    return /[",\r\n]/.test(safe)
      ? '"' + safe.replaceAll('"', '""') + '"'
      : safe;
  };
  return rows.map((row) => row.map(escape).join(",")).join("\n") + "\n";
}

const indicatorText = (n: number | null | undefined): string =>
  n === null || n === undefined ? "" : String(Number(n.toPrecision(6)));

function csv(report: Report): string {
  const rows: (string | number | null)[][] = [
    [
      "exchange",
      "symbol",
      "time",
      "open",
      "high",
      "low",
      "close",
      "volume",
      "fast_ema",
      "slow_ema",
      "macd",
      "signal",
      "histogram",
      "macd_percent",
      "events",
    ],
  ];
  for (const r of report.results) {
    const events = new Map<string, string[]>();
    for (const e of r.events) {
      const key = new Date(
        Date.parse(e.confirmedAt) - INTERVAL_MS[report.interval],
      ).toISOString();
      events.set(key, [...(events.get(key) ?? []), e.type]);
    }
    for (const b of r.bars)
      rows.push([
        r.exchange,
        r.symbol,
        b.time,
        b.open,
        b.high,
        b.low,
        b.close,
        b.volume,
        b.fastEma,
        b.slowEma,
        b.macd,
        b.signal,
        b.histogram,
        b.macdPercent,
        events.get(b.time)?.join(";") ?? null,
      ]);
  }
  return csvRows(rows);
}

function eventRows(report: Report): Row[] {
  return report.results.flatMap((r) =>
    r.events.map((x) => ({
      exchange: r.exchange,
      type: x.type,
      time: x.time,
      confirmed: x.confirmedAt,
      close: priceText(x.close),
      macd: indicatorText(x.macd),
      signal: indicatorText(x.signal),
      histogram: indicatorText(x.histogram),
    })),
  );
}
function escapeXml(value: string | number): string {
  return String(value).replace(
    /[&<>"']/g,
    (c) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&apos;",
      })[c] ?? c,
  );
}

function svg(report: Report, r: Result): string {
  const width = 1080;
  const height = 620;
  const left = 70;
  const right = 1040;
  const top = 95;
  const bottom = 410;
  const start = Date.parse(report.start);
  const end = Date.parse(report.end);
  const x = (t: number) =>
    left + ((t - start) / Math.max(1, end - start)) * (right - left);
  const values = r.bars.flatMap((b) =>
    [b.close, b.fastEma, b.slowEma].filter((v): v is number => v !== null),
  );
  let low = values.length ? Math.min(...values) : 0;
  let high = values.length ? Math.max(...values) : 1;
  const pad =
    high > low
      ? (high - low) * 0.05
      : Math.max(Math.abs(high) * 0.01, 0.000001);
  low -= pad;
  high += pad;
  const y = (v: number) => bottom - ((v - low) / (high - low)) * (bottom - top);
  const diffs = r.bars.flatMap((b) =>
    [b.macd, b.signal, b.histogram]
      .filter((v): v is number => v !== null)
      .map(Math.abs),
  );
  const maxDiff = Math.max(...diffs, 1e-12);
  const dy = (v: number) => 505 - (v / maxDiff) * 60;
  const step = INTERVAL_MS[report.interval];

  const line = (
    get: (b: Bar) => number | null,
    project: (v: number) => number,
    colour: string,
    stroke = 1.8,
  ): string => {
    let path = "";
    let previous: number | undefined;
    for (const b of r.bars) {
      const v = get(b);
      if (v === null) {
        previous = undefined;
        continue;
      }
      const command =
        previous !== undefined && b.timestamp - previous === step ? "L" : "M";
      path +=
        command + x(b.timestamp).toFixed(2) + "," + project(v).toFixed(2) + " ";
      previous = b.timestamp;
    }
    return (
      '<path d="' +
      path +
      '" fill="none" stroke="' +
      colour +
      '" stroke-width="' +
      stroke +
      '"/>'
    );
  };

  const parts: string[] = [];
  const title = report.asset + " MACD on " + r.exchange;
  parts.push(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' +
      width +
      " " +
      height +
      '" role="img" aria-label="' +
      escapeXml(title) +
      '">',
  );
  parts.push(
    "<title>" +
      escapeXml(title) +
      '</title><rect width="100%" height="100%" fill="#ffffff"/>',
  );
  parts.push(
    '<g font-family="Arial, sans-serif" font-size="12" fill="#374151">',
  );
  parts.push(
    '<text x="' +
      left +
      '" y="28" font-size="20" font-weight="bold">' +
      escapeXml(title) +
      "</text>",
  );
  const legend = [
    ["Close", "#6b7280"],
    [report.fast + " EMA", "#2563eb"],
    [report.slow + " EMA", "#d97706"],
    ["Bullish signal cross", "#15803d"],
    ["Bearish signal cross", "#dc2626"],
  ];
  legend.forEach(([label, colour], i) => {
    const lx = left + i * 165;
    parts.push(
      '<line x1="' +
        lx +
        '" y1="57" x2="' +
        (lx + 20) +
        '" y2="57" stroke="' +
        colour +
        '" stroke-width="3"/>',
    );
    parts.push(
      '<text x="' + (lx + 27) + '" y="61">' + escapeXml(label!) + "</text>",
    );
  });
  for (let i = 0; i <= 4; i++) {
    const v = low + ((high - low) * i) / 4;
    parts.push(
      '<line x1="' +
        left +
        '" y1="' +
        y(v) +
        '" x2="' +
        right +
        '" y2="' +
        y(v) +
        '" stroke="#e5e7eb"/>',
    );
    parts.push(
      '<text x="' +
        (left - 8) +
        '" y="' +
        (y(v) + 4) +
        '" text-anchor="end">' +
        escapeXml(priceText(v)) +
        "</text>",
    );
  }
  parts.push(
    '<line x1="' +
      left +
      '" y1="505" x2="' +
      right +
      '" y2="505" stroke="#d1d5db"/>',
  );
  parts.push(
    '<text x="' +
      left +
      '" y="435">MACD: purple MACD, orange signal, green or red histogramtext>',
  );
  parts.push(line((b) => b.close, y, "#9ca3af", 1.2));
  parts.push(line((b) => b.fastEma, y, "#2563eb", 2));
  parts.push(line((b) => b.slowEma, y, "#d97706", 2));
  const barWidth = Math.max(
    0.5,
    ((right - left) / Math.max(1, end - start)) * step * 0.7,
  );
  for (const b of r.bars) {
    if (b.histogram === null) continue;
    parts.push(
      '<rect x="' +
        (x(b.timestamp) - barWidth / 2).toFixed(2) +
        '" y="' +
        Math.min(dy(b.histogram), 505).toFixed(2) +
        '" width="' +
        barWidth.toFixed(2) +
        '" height="' +
        Math.abs(dy(b.histogram) - 505).toFixed(2) +
        '" fill="' +
        (b.histogram >= 0 ? "#86efac" : "#fca5a5") +
        '"/>',
    );
  }
  for (const value of [maxDiff, 0, -maxDiff]) {
    parts.push(
      '<text x="' +
        (left - 8) +
        '" y="' +
        (dy(value) + 4) +
        '" text-anchor="end">' +
        indicatorText(value) +
        "</text>",
    );
  }
  parts.push(line((b) => b.macd, dy, "#7c3aed", 1.8));
  parts.push(line((b) => b.signal, dy, "#ea580c", 1.5));

  for (const c of r.events) {
    if (c.type !== "bullish-signal-cross" && c.type !== "bearish-signal-cross")
      continue;
    const colour = c.type === "bullish-signal-cross" ? "#15803d" : "#dc2626";
    parts.push(
      '<circle cx="' +
        x(Date.parse(c.time)).toFixed(2) +
        '" cy="' +
        y(c.close).toFixed(2) +
        '" r="6" fill="' +
        colour +
        '" stroke="#ffffff" stroke-width="2"><title>' +
        escapeXml(c.type + ": " + c.confirmedAt) +
        "</title></circle>",
    );
  }
  for (let i = 0; i <= 4; i++) {
    const t = start + ((end - start) * i) / 4;
    const label =
      report.interval === "1d"
        ? iso(t).slice(0, 10)
        : iso(t).slice(0, 16).replace("T", " ");
    const anchor = i === 0 ? "start" : i === 4 ? "end" : "middle";
    parts.push(
      '<text x="' +
        x(t) +
        '" y="588" text-anchor="' +
        anchor +
        '">' +
        label +
        "</text>",
    );
  }
  const status =
    r.error ??
    (r.bars.length === 0 ? "No candles returned" : "Times are in UTC");
  parts.push(
    '<text x="' + left + '" y="610">' + escapeXml(status) + "</text></g></svg>",
  );
  return parts.join("");
}

function html(report: Report): string {
  const table = (rows: Row[]): string => {
    const first = rows[0];
    if (!first) return "<p>No MACD events in this period.</p>";
    return (
      '<div class="table"><table><thead><tr>' +
      Object.keys(first)
        .map((k) => "<th>" + escapeXml(k) + "</th>")
        .join("") +
      "</tr></thead><tbody>" +
      rows
        .map(
          (r) =>
            "<tr>" +
            Object.values(r)
              .map((v) => "<td>" + escapeXml(String(v ?? "")) + "</td>")
              .join("") +
            "</tr>",
        )
        .join("") +
      "</tbody></table></div>"
    );
  };
  const title = escapeXml(report.asset + " MACD");
  return (
    '<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' +
    title +
    "</title><style>body{font-family:Arial,sans-serif;margin:24px;color:#1f2937}svg{width:100%;height:auto;max-width:1080px;border:1px solid #e5e7eb;margin:8px 0}table{border-collapse:collapse}td,th{padding:8px;border-bottom:1px solid #e5e7eb;text-align:left}.table{overflow:auto}</style></head><body><h1>" +
    title +
    "</h1>" +
    '<div class="table">' +
    table(summaryRows(report)) +
    "</div>" +
    report.results.map((r) => svg(report, r)).join("") +
    "<h2>MACD events</h2>" +
    table(eventRows(report)) +
    "</body></html>"
  );
}

function summaryRows(report: Report): Row[] {
  return report.results.map((r) => {
    const last = r.bars.at(-1);
    const latest = r.events.at(-1);
    return {
      exchange: r.exchange,
      market: r.market,
      close: last ? priceText(last.close) : "",
      macd: indicatorText(last?.macd),
      macdPercent: fixed(last?.macdPercent),
      signal: indicatorText(last?.signal),
      histogram: indicatorText(last?.histogram),
      macdVsSignal: r.state,
      histogramTrend: r.histogramTrend,
      latest: latest?.type ?? "",
      confirmed: latest?.confirmedAt ?? "",
      missing: r.missing,
      error: r.error ?? "",
    };
  });
}

function summary(report: Report): void {
  console.table(summaryRows(report));
  const events = eventRows(report);
  if (events.length) console.table(events);
}

function render(report: Report, format: string, chart?: string): string {
  switch (format) {
    case "json":
      return JSON.stringify(report, null, 2) + "\n";
    case "csv":
      return csv(report);
    case "html":
      return html(report);
    case "svg": {
      const r = chart
        ? report.results.find((item) => item.exchange === chart)
        : report.results[0];
      if (!r)
        throw new Error("Chart exchange is not in the selected exchanges");
      return svg(report, r) + "\n";
    }
    default:
      throw new Error("Unknown format: " + format);
  }
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

async function main(): Promise<void> {
  const mode = process.argv[2];
  const args = process.argv.slice(2);
  if (mode === "watch" || mode === "serve") args.shift();
  const options: Record<string, { type: "string" | "boolean" }> =
    Object.fromEntries(
      [...inputKeys, "format", "out", "chart", "poll", "port"].map((k) => [
        k,
        { type: "string" as const },
      ]),
    );
  options.help = { type: "boolean" };
  const { values } = parseArgs({
    args,
    options: options as {
      [K in string]: { type: "string" | "boolean" };
    },
    strict: true,
  });
  const get = (key: string): string | undefined => {
    const v = values[key];
    return typeof v === "string" ? v : undefined;
  };
  if (values.help) {
    console.log(
      "Usage: node crypto-macd-api.mts [watch|serve] [options]\n" +
        "Data options: " +
        inputKeys.map((k) => "--" + k).join(", ") +
        "\nOutput options: --format, --out, --chart\nOther options: --poll (watch), --port (serve)",
    );
    return;
  }
  const input: Input = {};
  for (const k of inputKeys) {
    const v = get(k);
    if (v !== undefined) input[k] = v;
  }
  parseConfig(input);
  const formats = ["table", "json", "csv", "svg", "html"];

  if (mode === "serve") {
    const rawPort = get("port") ?? "3000";
    const listenPort = Number(rawPort);
    if (
      !/^\d+$/.test(rawPort) ||
      !Number.isInteger(listenPort) ||
      listenPort < 1 ||
      listenPort > 65535
    )
      throw new Error("--port must be an integer from 1 to 65535");
    const cache = new Map<string, { at: number; report: Promise<Report> }>();
    let active = 0;
    const server = createServer(async (req, res) => {
      const send = (status: number, type: string, body: string) => {
        res.writeHead(status, {
          "content-type": type + "; charset=utf-8",
          "x-content-type-options": "nosniff",
        });
        res.end(body);
      };
      try {
        if (req.method !== "GET") {
          send(405, "application/json", JSON.stringify({ error: "Use GET" }));
          return;
        }
        const url = new URL(req.url ?? "/", "http://127.0.0.1");
        if (url.pathname !== "/" && url.pathname !== "/api/macd") {
          send(404, "application/json", JSON.stringify({ error: "Not found" }));
          return;
        }
        const q: Input = { ...input };
        for (const [key, value] of url.searchParams) {
          const found = inputKeys.find((k) => k === key);
          if (found) q[found] = value;
          else if (key !== "format" && key !== "chart")
            throw new Error("Unknown query parameter: " + key);
        }
        parseConfig(q);
        const format =
          url.searchParams.get("format") ??
          (url.pathname === "/" ? "html" : "json");
        if (!formats.includes(format) || format === "table")
          throw new Error("Format must be json, csv, svg or html");
        const key = JSON.stringify(q);
        for (const [k, v] of cache)
          if (Date.now() - v.at > 30_000) cache.delete(k);
        let entry = cache.get(key);
        if (!entry) {
          if (active >= 4)
            throw new Error("Too many requests in progress; try again shortly");
          if (cache.size >= 50) {
            const first = cache.keys().next().value;
            if (first !== undefined) cache.delete(first);
          }
          active++;
          const report = collect(q).finally(() => {
            active--;
          });
          entry = { at: Date.now(), report };
          cache.set(key, entry);
          const current = entry;
          void report.then(
            (r) => {
              if (r.results.some((x) => x.error) && cache.get(key) === current)
                cache.delete(key);
            },
            () => {
              if (cache.get(key) === current) cache.delete(key);
            },
          );
        }
        const report = await entry.report;
        const types: Record<string, string> = {
          json: "application/json",
          csv: "text/csv",
          svg: "image/svg+xml",
          html: "text/html",
        };
        send(
          200,
          types[format]!,
          render(report, format, url.searchParams.get("chart") ?? get("chart")),
        );
      } catch (error) {
        send(
          400,
          "application/json",
          JSON.stringify({ error: errorMessage(error) }),
        );
      }
    });
    server.listen(listenPort, "127.0.0.1", () => {
      console.log("http://127.0.0.1:" + listenPort);
    });
    return;
  }

  const out = get("out");
  const extension = out ? extname(out).slice(1).toLowerCase() : "";
  const format = get("format") ?? (extension || "table");
  if (!formats.includes(format)) throw new Error("Unknown format: " + format);

  if (mode === "watch") {
    if (input.end) throw new Error("--end cannot be used in watch mode");
    const raw = get("poll") ?? "60";
    const poll = Number(raw);
    if (!/^\d+$/.test(raw) || poll < 10 || poll > 3600)
      throw new Error("--poll must be an integer from 10 to 3600 seconds");
    const state = { stopped: false };
    process.on("SIGINT", () => {
      state.stopped = true;
      process.exit(0);
    });
    const seen = new Set<string>();
    let initial = true;
    while (!state.stopped) {
      try {
        const report = await collect(input);
        for (const r of report.results) {
          if (r.error)
            console.error(
              JSON.stringify({ exchange: r.exchange, error: r.error }),
            );
          for (const d of r.events) {
            const key = r.exchange + ":" + d.id;
            if (!seen.has(key)) {
              seen.add(key);
              console.log(
                JSON.stringify({
                  event: initial ? "historical" : "confirmed",
                  exchange: r.exchange,
                  ...d,
                }),
              );
            }
          }
        }
        if (report.results.some((r) => !r.error)) initial = false;
      } catch (error) {
        console.error(errorMessage(error));
      }
      for (let i = 0; i < poll && !state.stopped; i++) await sleep(1000);
      if (seen.size > 20_000) seen.clear();
    }
    return;
  }

  const report = await collect(input);
  if (format === "table" && !out) summary(report);
  else {
    const text = render(
      report,
      format === "table" ? "json" : format,
      get("chart"),
    );
    if (out) {
      await mkdir(dirname(out), { recursive: true });
      await writeFile(out, text);
      console.error("Saved " + out);
    } else process.stdout.write(text);
  }
  if (report.results.every((r) => r.error)) process.exitCode = 1;
}

const invoked =
  process.argv[1] &&
  pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url;
if (invoked) {
  main().catch((error: unknown) => {
    console.error(errorMessage(error));
    process.exitCode = 1;
  });
}
