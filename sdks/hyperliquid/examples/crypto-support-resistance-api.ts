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

interface LevelOptions {
  pivot: number;
  tolerance: number;
}

interface SwingPoint {
  type: "high" | "low";
  time: string;
  confirmedAt: string;
  price: number;
}

interface TrackedZone {
  id: number;
  low: number;
  high: number;
  priceSum: number;
  swings: SwingPoint[];
  side: "above" | "below";
  lastBreak: "breakout" | "breakdown" | null;
  retested: boolean;
}

interface LevelEvent {
  id: string;
  type: "breakout" | "breakdown" | "support-retest" | "resistance-retest";
  time: string;
  zoneId: number;
  origin: string;
  low: number;
  high: number;
  close: number;
}

export function calculateLevels(input: Candle[], o: LevelOptions) {
  const candles = [...input].sort((a, b) => a.timestamp - b.timestamp);
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i]!;
    if (i > 0 && c.timestamp === candles[i - 1]!.timestamp)
      throw new Error("Duplicate candle at " + iso(c.timestamp));
    if (
      ![c.timestamp, c.open, c.high, c.low, c.close, c.volume].every(
        Number.isFinite,
      ) ||
      c.low <= 0 ||
      c.high < Math.max(c.open, c.close, c.low) ||
      c.low > Math.min(c.open, c.close) ||
      c.volume < 0
    )
      throw new Error("Invalid candle at " + iso(c.timestamp));
  }
  const contiguous = (a: Candle, b: Candle): boolean =>
    b.timestamp - a.timestamp === INTERVAL_MS[a.interval];
  const zones: TrackedZone[] = [];
  const swings: SwingPoint[] = [];
  const events: LevelEvent[] = [];
  const toleranceRatio = o.tolerance / 100;

  const emit = (type: LevelEvent["type"], c: Candle, z: TrackedZone): void => {
    const time = iso(c.timestamp + INTERVAL_MS[c.interval]);
    events.push({
      id: type + ":" + z.id + ":" + time,
      type,
      time,
      zoneId: z.id,
      origin: z.swings[0]!.time + ":" + z.swings[0]!.type,
      low: z.low,
      high: z.high,
      close: c.close,
    });
  };

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i]!;
    const previous = candles[i - 1];
    const canCompare = previous !== undefined && contiguous(previous, c);
    for (const z of zones) {
      const nextSide =
        c.close > z.high ? "above" : c.close < z.low ? "below" : z.side;
      if (nextSide !== z.side) {
        z.side = nextSide;
        z.lastBreak = nextSide === "above" ? "breakout" : "breakdown";
        z.retested = false;
        if (canCompare) emit(z.lastBreak, c, z);
        else z.lastBreak = null;
      } else if (
        canCompare &&
        z.lastBreak !== null &&
        !z.retested &&
        c.low <= z.high &&
        c.high >= z.low &&
        ((z.lastBreak === "breakout" && c.close > z.high) ||
          (z.lastBreak === "breakdown" && c.close < z.low))
      ) {
        emit(
          z.lastBreak === "breakout" ? "support-retest" : "resistance-retest",
          c,
          z,
        );
        z.retested = true;
      }
    }

    const p = i - o.pivot;
    const first = p - o.pivot;
    if (first < 0) continue;
    let complete = true;
    for (let j = first + 1; j <= i; j++) {
      if (!contiguous(candles[j - 1]!, candles[j]!)) {
        complete = false;
        break;
      }
    }
    if (!complete) continue;
    const middle = candles[p]!;
    let high = true;
    let low = true;
    for (let j = first; j <= i; j++) {
      if (j === p) continue;
      const other = candles[j]!;
      if (j < p) {
        if (other.high >= middle.high) high = false;
        if (other.low <= middle.low) low = false;
      } else {
        if (other.high > middle.high) high = false;
        if (other.low < middle.low) low = false;
      }
    }
    const found: SwingPoint[] = [];
    for (const type of ["high", "low"] as const) {
      if ((type === "high" && high) || (type === "low" && low)) {
        found.push({
          type,
          time: iso(middle.timestamp),
          confirmedAt: iso(c.timestamp + INTERVAL_MS[c.interval]),
          price: type === "high" ? middle.high : middle.low,
        });
      }
    }
    for (const swing of found) {
      swings.push(swing);
      let selected: TrackedZone | undefined;
      let distance = Infinity;
      for (const z of zones) {
        const lowPrice = Math.min(z.low, swing.price);
        const highPrice = Math.max(z.high, swing.price);
        if ((highPrice - lowPrice) / lowPrice > toleranceRatio + 1e-12)
          continue;
        const delta = Math.abs(z.priceSum / z.swings.length - swing.price);
        if (delta < distance) {
          selected = z;
          distance = delta;
        }
      }
      if (selected) {
        selected.low = Math.min(selected.low, swing.price);
        selected.high = Math.max(selected.high, swing.price);
        selected.priceSum += swing.price;
        selected.swings.push(swing);
        selected.side =
          c.close > selected.high
            ? "above"
            : c.close < selected.low
              ? "below"
              : selected.side;
      } else {
        zones.push({
          id: zones.length + 1,
          low: swing.price,
          high: swing.price,
          priceSum: swing.price,
          swings: [swing],
          side:
            c.close > swing.price
              ? "above"
              : c.close < swing.price
                ? "below"
                : swing.type === "high"
                  ? "below"
                  : "above",
          lastBreak: null,
          retested: false,
        });
      }
    }
  }

  const latest = candles.at(-1);
  const classified = latest
    ? zones.map((z) => {
        const close = latest.close;
        const kind: "support" | "resistance" | "inside" =
          close > z.high ? "support" : close < z.low ? "resistance" : "inside";
        const edge =
          kind === "support" ? z.high : kind === "resistance" ? z.low : close;
        return {
          id: z.id,
          kind,
          low: z.low,
          high: z.high,
          price: z.priceSum / z.swings.length,
          touches: new Set(z.swings.map((s) => s.time)).size,
          firstTime: z.swings[0]!.time,
          lastTime: z.swings.at(-1)!.time,
          distancePercent: ((edge - close) / close) * 100,
        };
      })
    : [];
  classified.sort((a, b) => b.price - a.price || a.id - b.id);
  const support = classified
    .filter((z) => z.kind === "support")
    .sort((a, b) => b.high - a.high || a.id - b.id);
  const resistance = classified
    .filter((z) => z.kind === "resistance")
    .sort((a, b) => a.low - b.low || a.id - b.id);
  const inside = classified.filter((z) => z.kind === "inside");

  let classicPivots = null;
  if (latest) {
    const { high, low, close } = latest;
    const p = (high + low + close) / 3;
    classicPivots = {
      sourceTime: iso(latest.timestamp),
      forIntervalStarting: iso(latest.timestamp + INTERVAL_MS[latest.interval]),
      resistance3: high + 2 * (p - low),
      resistance2: p + (high - low),
      resistance1: 2 * p - low,
      pivot: p,
      support1: 2 * p - high,
      support2: p - (high - low),
      support3: low - 2 * (high - p),
    };
  }
  return {
    candles,
    zones: classified,
    swings,
    events,
    nearestSupport: support[0] ?? null,
    nearestResistance: resistance[0] ?? null,
    inside,
    classicPivots,
  };
}

interface Config extends LevelOptions {
  asset: string;
  exchanges: Exchange[];
  interval: Interval;
  count: number;
  end: number;
}

const inputKeys = [
  "asset",
  "exchanges",
  "interval",
  "count",
  "pivot",
  "tolerance",
  "end",
] as const;
type Input = Partial<Record<(typeof inputKeys)[number], string>>;

function integer(
  input: Partial<Record<string, string>>,
  key: string,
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
      : [
          ...new Set(requested.split(",").map((s) => s.trim().toLowerCase())),
        ].map((e) => {
          if (!isExchange(e)) throw new Error("Unknown exchange: " + e);
          return e;
        });
  const count = integer(input, "count", 180, 10, 1000);
  const pivot = integer(input, "pivot", 3, 1, 20);
  if (count < 2 * pivot + 1)
    throw new Error("--count must be at least twice --pivot plus one");
  const rawTolerance = input.tolerance ?? "1";
  const tolerance = Number(rawTolerance);
  if (
    !/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(rawTolerance) ||
    !Number.isFinite(tolerance) ||
    tolerance < 0 ||
    tolerance > 10
  )
    throw new Error("--tolerance must be a percentage from 0 to 10");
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
  return { asset, exchanges, interval, count, pivot, tolerance, end };
}

async function collect(input: Input) {
  const c = parseConfig(input);
  const step = INTERVAL_MS[c.interval];
  const start = c.end - c.count * step;
  type ExchangeResult = {
    exchange: Exchange;
    market: "spot" | "perpetual";
    symbol: string | null;
    missing: number;
    stale: boolean;
    error?: string;
    candles: Candle[];
    zones: ReturnType<typeof calculateLevels>["zones"];
    events: LevelEvent[];
    nearestSupport: ReturnType<typeof calculateLevels>["nearestSupport"] | null;
    nearestResistance: ReturnType<typeof calculateLevels>["nearestResistance"] | null;
    classicPivots: ReturnType<typeof calculateLevels>["classicPivots"];
  };
  const results: ExchangeResult[] = new Array(c.exchanges.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(5, c.exchanges.length) }, async () => {
      while (next < c.exchanges.length) {
        const index = next++;
        const exchange = c.exchanges[index]!;
        const d = await download(
          { exchange, asset: c.asset, interval: c.interval },
          start,
          c.end,
        );
        const unavailable = (error: string): ExchangeResult => ({
          exchange,
          market: MARKETS[exchange],
          symbol: null,
          missing: d.missing.length,
          stale: true,
          error,
          candles: [],
          zones: [],
          events: [],
          nearestSupport: null,
          nearestResistance: null,
          classicPivots: null,
        });
        try {
          const a = calculateLevels(d.candles, c);
          const error =
            d.error ??
            (d.candles.length === 0 ? "No candles returned" : undefined);
          const stale = d.candles.at(-1)?.timestamp !== c.end - step;
          results[index] = {
            exchange,
            market: MARKETS[exchange],
            symbol: d.candles[0]?.symbol ?? null,
            missing: d.missing.length,
            stale,
            ...(error ? { error } : {}),
            candles: a.candles,
            zones: a.zones,
            events: a.events,
            nearestSupport: stale || error ? null : a.nearestSupport,
            nearestResistance: stale || error ? null : a.nearestResistance,
            classicPivots: stale || error ? null : a.classicPivots,
          };
        } catch (error) {
          results[index] = unavailable(errorMessage(error));
        }
      }
    }),
  );

  // Cluster zone centres across exchanges without joining zones from the same exchange.
  const candidates = results
    .filter((r) => !r.stale && !r.error)
    .flatMap((r) =>
      r.zones.map((z) => ({
        exchange: r.exchange,
        price: z.price,
        low: z.low,
        high: z.high,
      })),
    )
    .sort((a, b) => a.price - b.price);
  const clusters: (typeof candidates)[] = [];
  for (const candidate of candidates) {
    const cluster = clusters.at(-1);
    const first = cluster?.[0];
    if (
      cluster &&
      first &&
      (candidate.price - first.price) / first.price <= c.tolerance / 100 &&
      !cluster.some((x) => x.exchange === candidate.exchange)
    ) {
      cluster.push(candidate);
    } else {
      clusters.push([candidate]);
    }
  }
  const sharedZones = clusters
    .filter((cluster) => cluster.length >= 2)
    .map((cluster) => ({
      price: cluster.reduce((sum, x) => sum + x.price, 0) / cluster.length,
      low: Math.min(...cluster.map((x) => x.low)),
      high: Math.max(...cluster.map((x) => x.high)),
      exchanges: cluster.map((x) => x.exchange),
    }))
    .sort(
      (a, b) => b.exchanges.length - a.exchanges.length || b.price - a.price,
    );

  return {
    asset: c.asset,
    interval: c.interval,
    start: iso(start),
    end: iso(c.end),
    pivot: c.pivot,
    tolerance: c.tolerance,
    results,
    sharedZones,
  };
}
type Report = Awaited<ReturnType<typeof collect>>;
type Result = Report["results"][number];
type Zone = Result["zones"][number];

const fmt = (n: number): string =>
  n === 0 ? "0" : Number(n.toPrecision(7)).toString();

function escapeHtml(value: string | number): string {
  return String(value).replace(
    /[&<>"']/g,
    (ch) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        ch
      ] ?? ch,
  );
}

function zoneText(z: Zone | null): string {
  return z
    ? z.low === z.high
      ? fmt(z.low)
      : fmt(z.low) + " to " + fmt(z.high)
    : "none";
}

function csv(report: Report): string {
  const rows: (string | number | boolean | null)[][] = [
    [
      "exchange",
      "market",
      "symbol",
      "zone",
      "kind",
      "low",
      "high",
      "price",
      "touches",
      "first_time",
      "last_time",
      "distance_percent",
      "stale",
      "error",
    ],
  ];
  for (const r of report.results) {
    if (r.zones.length === 0) {
      rows.push([
        r.exchange,
        r.market,
        r.symbol,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        r.stale,
        r.error ?? null,
      ]);
    }
    for (const z of r.zones) {
      rows.push([
        r.exchange,
        r.market,
        r.symbol,
        z.id,
        z.kind,
        z.low,
        z.high,
        z.price,
        z.touches,
        z.firstTime,
        z.lastTime,
        z.distancePercent,
        r.stale,
        r.error ?? null,
      ]);
    }
  }
  return (
    rows
      .map((row) =>
        row
          .map((value) => {
            const s = value === null ? "" : String(value);
            return '"' + s.replace(/"/g, '""') + '"';
          })
          .join(","),
      )
      .join("\n") + "\n"
  );
}

function nearbyZones(r: Result, limit = 6): Zone[] {
  return [...r.zones]
    .sort(
      (a, b) =>
        Math.abs(a.distancePercent) - Math.abs(b.distancePercent) ||
        b.touches - a.touches,
    )
    .slice(0, limit);
}

function svg(report: Report, r: Result): string {
  const width = 1080;
  const height = 600;
  const left = 85;
  const right = 245;
  const top = 75;
  const bottom = 55;
  const title = escapeHtml(
    report.asset +
      " support and resistance: " +
      r.exchange +
      " " +
      report.interval,
  );
  const cs = r.candles;
  if (cs.length === 0) {
    return (
      '<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="160" viewBox="0 0 1080 160" role="img"><title>' +
      title +
      '</title><text x="20" y="80">' +
      escapeHtml(r.error ?? "No candles returned") +
      "</text></svg>"
    );
  }
  let min = Math.min(...cs.map((c) => c.low));
  let max = Math.max(...cs.map((c) => c.high));
  const padding = (max - min) * 0.05 || max * 0.01;
  min -= padding;
  max += padding;
  const plotWidth = width - left - right;
  const start = Date.parse(report.start);
  const end = Date.parse(report.end);
  const n = Math.max(1, (end - start) / INTERVAL_MS[report.interval]);
  const x = (t: number): number =>
    left + ((t - start) / INTERVAL_MS[report.interval] + 0.5) * (plotWidth / n);
  const y = (p: number): number =>
    top + ((max - p) / (max - min)) * (height - top - bottom);
  const parts: string[] = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="' +
      width +
      '" height="' +
      height +
      '" viewBox="0 0 ' +
      width +
      " " +
      height +
      '" role="img"><title>' +
      title +
      '</title><rect width="100%" height="100%" fill="#ffffff"/>',
    '<g font-family="Arial, sans-serif" font-size="12" fill="#1f2937">',
    '<text x="20" y="30" font-size="20" font-weight="bold">' +
      title +
      "</text>",
    '<text x="20" y="52">Closed candles only. Green: support. Red: resistance. Orange: price inside zone.</text>',
  ];
  for (let i = 0; i <= 5; i++) {
    const p = min + ((max - min) * i) / 5;
    parts.push(
      '<line x1="' +
        left +
        '" x2="' +
        (width - right) +
        '" y1="' +
        y(p) +
        '" y2="' +
        y(p) +
        '" stroke="#e5e7eb"/><text x="' +
        (left - 6) +
        '" y="' +
        (y(p) + 4) +
        '" text-anchor="end">' +
        fmt(Number(p.toPrecision(6))) +
        "</text>",
    );
  }
  const selected = nearbyZones(r, 8);
  const colour = (z: Zone): string =>
    z.kind === "support"
      ? "#15803d"
      : z.kind === "resistance"
        ? "#b91c1c"
        : "#b45309";
  for (const z of selected) {
    parts.push(
      '<rect x="' +
        left +
        '" y="' +
        (y(z.high) - 1) +
        '" width="' +
        plotWidth +
        '" height="' +
        Math.max(2, y(z.low) - y(z.high) + 2) +
        '" fill="' +
        colour(z) +
        '" fill-opacity="0.16"/>',
    );
  }
  const bodyWidth = Math.max(0.8, Math.min(10, (plotWidth / n) * 0.65));
  for (const c of cs) {
    const col = c.close >= c.open ? "#334155" : "#64748b";
    parts.push(
      '<line x1="' +
        x(c.timestamp) +
        '" x2="' +
        x(c.timestamp) +
        '" y1="' +
        y(c.high) +
        '" y2="' +
        y(c.low) +
        '" stroke="' +
        col +
        '"/>',
    );
    parts.push(
      '<rect x="' +
        (x(c.timestamp) - bodyWidth / 2) +
        '" y="' +
        y(Math.max(c.open, c.close)) +
        '" width="' +
        bodyWidth +
        '" height="' +
        Math.max(1, Math.abs(y(c.open) - y(c.close))) +
        '" fill="' +
        col +
        '"><title>' +
        escapeHtml(iso(c.timestamp) + " close " + fmt(c.close)) +
        "</title></rect>",
    );
  }
  const labels = selected
    .map((z) => ({ z, at: y(z.price) }))
    .sort((a, b) => a.at - b.at);
  for (let i = 0; i < labels.length; i++) {
    const label = labels[i]!;
    label.at = Math.max(top, label.at, i > 0 ? labels[i - 1]!.at + 18 : top);
  }
  for (let i = labels.length - 1; i >= 0; i--) {
    const label = labels[i]!;
    label.at = Math.min(
      label.at,
      i === labels.length - 1 ? height - bottom : labels[i + 1]!.at - 18,
    );
  }
  for (const { z, at } of labels) {
    parts.push(
      '<line x1="' +
        (width - right) +
        '" x2="' +
        (width - right + 8) +
        '" y1="' +
        y(z.price) +
        '" y2="' +
        at +
        '" stroke="' +
        colour(z) +
        '"/>',
    );
    parts.push(
      '<text x="' +
        (width - right + 12) +
        '" y="' +
        (at + 4) +
        '" fill="' +
        colour(z) +
        '">' +
        escapeHtml(zoneText(z)) +
        " (" +
        z.touches +
        ")</text>",
    );
  }
  parts.push(
    '<text x="' +
      left +
      '" y="' +
      (height - 22) +
      '">' +
      escapeHtml(report.start) +
      "</text>",
  );
  parts.push(
    '<text x="' +
      (width - right) +
      '" y="' +
      (height - 22) +
      '" text-anchor="end">' +
      escapeHtml(report.end) +
      "</text>",
  );
  parts.push("</g></svg>");
  return parts.join("");
}

function html(report: Report): string {
  const rows = report.results
    .map((r) => {
      const last = r.candles.at(-1);
      const event = r.events.at(-1);
      return (
        "<tr><td>" +
        escapeHtml(r.exchange) +
        "</td><td>" +
        (last ? fmt(last.close) : "none") +
        "</td><td>" +
        escapeHtml(zoneText(r.nearestSupport)) +
        "</td><td>" +
        escapeHtml(zoneText(r.nearestResistance)) +
        "</td><td>" +
        escapeHtml(event ? event.type + " at " + event.time : "none") +
        "</td><td>" +
        escapeHtml(
          r.error ??
            (r.stale
              ? "Latest candle missing"
              : r.missing + " missing candles"),
        ) +
        "</td></tr>"
      );
    })
    .join("");
  const pivots = report.results[0]?.classicPivots;
  const pivotHtml = pivots
    ? "<h2>Classic pivot points for " +
      escapeHtml(report.results[0]!.exchange) +
      "</h2><p>Next interval starts " +
      escapeHtml(pivots.forIntervalStarting) +
      "</p><table><tr><th>R3</th><th>R2</th><th>R1</th><th>Pivot</th><th>S1</th><th>S2</th><th>S3</th></tr><tr>" +
      [
        pivots.resistance3,
        pivots.resistance2,
        pivots.resistance1,
        pivots.pivot,
        pivots.support1,
        pivots.support2,
        pivots.support3,
      ]
        .map((v) => "<td>" + fmt(v) + "</td>")
        .join("") +
      "</tr></table>"
    : "";
  const shared = report.sharedZones.length
    ? "<h2>Zones found on multiple exchanges</h2><ul>" +
      report.sharedZones
        .slice(0, 10)
        .map(
          (z) =>
            "<li>" +
            fmt(z.price) +
            ": " +
            escapeHtml(z.exchanges.join(", ")) +
            "</li>",
        )
        .join("") +
      "</ul>"
    : "";
  return (
    '<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' +
    escapeHtml(report.asset) +
    " support and resistance</title><style>body{font-family:Arial,sans-serif;margin:24px;color:#1f2937}table{border-collapse:collapse;width:100%}td,th{border:1px solid #d1d5db;padding:8px;text-align:left}svg{max-width:100%;height:auto}.scroll{overflow-x:auto}</style></head><body><h1>" +
    escapeHtml(report.asset) +
    ' support and resistance</h1><div class="scroll"><table><thead><tr><th>Exchange</th><th>Close</th><th>Nearest support</th><th>Nearest resistance</th><th>Latest event</th><th>Data</th></tr></thead><tbody>' +
    rows +
    "</tbody></table></div>" +
    pivotHtml +
    shared +
    report.results
      .map((r) => "<h2>" + escapeHtml(r.exchange) + "</h2>" + svg(report, r))
      .join("") +
    "</body></html>"
  );
}

function summaryRows(report: Report) {
  return report.results.map((r) => ({
    exchange: r.exchange,
    close: r.candles.length ? fmt(r.candles.at(-1)!.close) : "",
    support: zoneText(r.nearestSupport),
    resistance: zoneText(r.nearestResistance),
    zones: r.zones.length,
    events: r.events.length,
    pivot: r.classicPivots ? fmt(r.classicPivots.pivot) : "",
    missing: r.missing,
    status: r.error ?? (r.stale ? "stale" : "ok"),
  }));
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
        throw new Error("The chart exchange must be included in --exchanges");
      return svg(report, r);
    }
    default:
      throw new Error("Unsupported format: " + format);
  }
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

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
      "Usage: node crypto-support-resistance-api.mts [watch|serve] [options]\n" +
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
        if (url.pathname !== "/" && url.pathname !== "/api/levels") {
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
            const key =
              r.exchange + ":" + d.type + ":" + d.time + ":" + d.origin;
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
  if (format === "table" && !out) {
    console.table(summaryRows(report));
    if (report.sharedZones.length)
      console.table(
        report.sharedZones
          .slice(0, 10)
          .map((z) => ({
            price: fmt(z.price),
            exchanges: z.exchanges.join(", "),
          })),
      );
  } else {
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
