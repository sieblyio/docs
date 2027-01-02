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

const PATTERN_TYPES = [
  "ascending-triangle",
  "descending-triangle",
  "symmetrical-triangle",
  "rising-wedge",
  "falling-wedge",
  "rectangle",
  "double-top",
  "double-bottom",
  "triple-top",
  "triple-bottom",
  "bull-flag",
  "bear-flag",
] as const;
type PatternType = (typeof PATTERN_TYPES)[number];
const PATTERN_STATUSES = [
  "forming",
  "breakout",
  "target-reached",
  "failed-breakout",
  "invalidated",
  "expired",
  "missing-data",
] as const;
type PatternStatus = (typeof PATTERN_STATUSES)[number];
type Direction = "up" | "down";

function isPatternType(value: string): value is PatternType {
  return (PATTERN_TYPES as readonly string[]).includes(value);
}
function isPatternStatus(value: string): value is PatternStatus {
  return (PATTERN_STATUSES as readonly string[]).includes(value);
}

interface Line {
  slope: number;
  intercept: number;
}
interface Pivot {
  kind: "high" | "low";
  index: number;
  price: number;
}
interface PatternPoint {
  kind: "high" | "low";
  time: string;
  price: number;
}
interface ChartPattern {
  id: string;
  type: PatternType;
  status: PatternStatus;
  startTime: string;
  detectedAt: string;
  resolvedAt: string | null;
  points: PatternPoint[];
  height: number;
  upper: number;
  lower: number;
  breakout: {
    direction: Direction;
    time: string;
    level: number;
    close: number;
    volumeRatio: number | null;
    measuredLevel: number | null;
  } | null;
}
interface PatternEvent {
  id: string;
  patternId: string;
  exchange: Exchange;
  asset: string;
  interval: Interval;
  pattern: PatternType;
  type: PatternStatus | "detected" | "retest";
  candleTime: string;
  time: string;
  level: number;
  close: number;
  direction: Direction | null;
}
interface PatternSettings {
  swing: number;
  breakBuffer: number;
  tolerance: number;
  patterns: PatternType[];
}
interface TrackedPattern extends ChartPattern {
  start: number;
  detected: number;
  last: number;
  breakoutIndex: number | null;
  upperLine: Line;
  lowerLine: Line;
  lifetime: number;
  tracking: boolean;
  retested: boolean;
  segment: number;
}
interface Candidate {
  type: PatternType;
  start: number;
  upperLine: Line;
  lowerLine: Line;
  points: Pivot[];
  height?: number;
}

const at = (line: Line, index: number): number =>
  line.intercept + line.slope * index;
const horizontal = (price: number): Line => ({ slope: 0, intercept: price });
const average = (values: number[]): number =>
  values.reduce((sum, value) => sum + value, 0) / values.length;

function fit(points: { index: number; price: number }[]): Line {
  const origin = points[0]!.index;
  points = points.map((p) => ({ ...p, index: p.index - origin }));
  const mx = average(points.map((p) => p.index));
  const my = average(points.map((p) => p.price));
  let numerator = 0;
  let denominator = 0;
  for (const p of points) {
    numerator += (p.index - mx) * (p.price - my);
    denominator += (p.index - mx) ** 2;
  }
  const slope = denominator ? numerator / denominator : 0;
  return { slope, intercept: my - slope * mx - slope * origin };
}

function isReversal(type: PatternType): boolean {
  return (
    type === "double-top" ||
    type === "triple-top" ||
    type === "double-bottom" ||
    type === "triple-bottom"
  );
}

export function calculateChartPatterns(
  input: Candle[],
  asset: string,
  settings: PatternSettings,
) {
  const candles = [...input].sort((a, b) => a.timestamp - b.timestamp);
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i]!;
    if (
      ![c.open, c.high, c.low, c.close, c.volume].every(Number.isFinite) ||
      Math.min(c.open, c.high, c.low, c.close) <= 0 ||
      c.volume < 0 ||
      c.high < Math.max(c.open, c.close, c.low) ||
      c.low > Math.min(c.open, c.close)
    )
      throw new Error(c.exchange + " returned an invalid OHLC candle");
    if (i > 0 && c.timestamp === candles[i - 1]!.timestamp)
      throw new Error(c.exchange + " returned duplicate candle timestamps");
  }

  const tracked: TrackedPattern[] = [];
  const events: PatternEvent[] = [];
  const tolerance = settings.tolerance / 100;
  const buffer = settings.breakBuffer / 100;
  const selected = new Set(settings.patterns);
  let pivots: Pivot[] = [];
  let segmentStart = 0;
  let segment = 0;
  let active: TrackedPattern[] = [];

  function emit(
    p: TrackedPattern,
    i: number,
    type: PatternEvent["type"],
    level: number,
    direction: Direction | null = null,
  ) {
    const c = candles[i]!;
    events.push({
      id: p.id + ":" + type,
      patternId: p.id,
      exchange: c.exchange,
      asset,
      interval: c.interval,
      pattern: p.type,
      type,
      candleTime: iso(c.timestamp),
      time: iso(c.timestamp + INTERVAL_MS[c.interval]),
      level,
      close: c.close,
      direction,
    });
  }

  function transition(
    p: TrackedPattern,
    i: number,
    status: PatternStatus,
    level: number,
    direction: Direction | null = null,
  ) {
    const c = candles[i]!;
    p.status = status;
    p.last = i;
    p.resolvedAt = iso(c.timestamp + INTERVAL_MS[c.interval]);
    p.tracking = status === "breakout";
    emit(p, i, status, level, direction);
  }

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i]!;
    const previous = candles[i - 1];
    if (
      previous &&
      c.timestamp !== previous.timestamp + INTERVAL_MS[c.interval]
    ) {
      for (const p of active) {
        if (p.tracking) transition(p, i, "missing-data", c.close);
      }
      active = [];
      pivots = [];
      segmentStart = i;
      segment++;
    }

    for (const p of active) {
      if (!p.tracking) continue;
      const upper = at(p.upperLine, i);
      const lower = at(p.lowerLine, i);
      const b = p.breakout;
      if (b) {
        const up = b.direction === "up";
        if (up ? c.close < b.level : c.close > b.level) {
          transition(p, i, "failed-breakout", b.level, b.direction);
        } else if (
          b.measuredLevel !== null &&
          (up ? c.high >= b.measuredLevel : c.low <= b.measuredLevel)
        ) {
          transition(p, i, "target-reached", b.measuredLevel, b.direction);
        } else if (i - (p.breakoutIndex ?? i) >= p.lifetime) {
          p.tracking = false;
        } else {
          p.last = i;
          const retest =
            !p.retested &&
            (up
              ? c.low <= b.level * (1 + tolerance)
              : c.high >= b.level * (1 - tolerance));
          if (retest) {
            p.retested = true;
            emit(p, i, "retest", b.level, b.direction);
          }
        }
        continue;
      }
      if (upper <= lower || i - p.detected > p.lifetime) {
        transition(p, i, "expired", c.close);
        continue;
      }
      p.upper = upper;
      p.lower = lower;
      p.last = i;
      const direction: Direction | null =
        c.close > upper * (1 + buffer)
          ? "up"
          : c.close < lower * (1 - buffer)
            ? "down"
            : null;
      if (!direction) continue;
      const expected: Direction | null =
        p.type === "double-top" ||
        p.type === "triple-top" ||
        p.type === "bear-flag"
          ? "down"
          : p.type === "double-bottom" ||
              p.type === "triple-bottom" ||
              p.type === "bull-flag"
            ? "up"
            : null;
      const level = direction === "up" ? upper : lower;
      if (expected && direction !== expected) {
        transition(p, i, "invalidated", level, direction);
        continue;
      }
      const volumes = candles
        .slice(Math.max(segmentStart, i - 20), i)
        .map((v) => v.volume);
      const meanVolume = volumes.length ? average(volumes) : 0;
      const measured = direction === "up" ? level + p.height : level - p.height;
      p.breakoutIndex = i;
      p.breakout = {
        direction,
        time: iso(c.timestamp + INTERVAL_MS[c.interval]),
        level,
        close: c.close,
        volumeRatio: meanVolume > 0 ? c.volume / meanVolume : null,
        measuredLevel: measured > 0 ? measured : null,
      };
      transition(p, i, "breakout", level, direction);
      if (
        (direction === "up" &&
          p.breakout.measuredLevel !== null &&
          c.close >= p.breakout.measuredLevel) ||
        (direction === "down" &&
          p.breakout.measuredLevel !== null &&
          c.close <= p.breakout.measuredLevel)
      )
        transition(
          p,
          i,
          "target-reached",
          p.breakout.measuredLevel!,
          direction,
        );
    }
    active = active.filter((p) => p.tracking);

    function contained(candidate: Candidate): boolean {
      for (let j = candidate.start; j <= i; j++) {
        const upper = at(candidate.upperLine, j);
        const lower = at(candidate.lowerLine, j);
        const close = candles[j]!.close;
        if (upper <= lower || lower <= 0) return false;
        if (close > upper * (1 + buffer) || close < lower * (1 - buffer))
          return false;
      }
      return true;
    }

    function overlaps(candidate: Candidate): boolean {
      for (let k = tracked.length - 1; k >= 0; k--) {
        const p = tracked[k]!;
        if (p.segment !== segment) break;
        const flag =
          candidate.type === "bull-flag" || candidate.type === "bear-flag";
        const same =
          p.type === candidate.type ||
          (flag && (p.type === "bull-flag" || p.type === "bear-flag"));
        const reversal =
          isReversal(p.type) &&
          isReversal(candidate.type) &&
          p.type.endsWith("top") === candidate.type.endsWith("top");
        if (!same && !reversal) continue;
        const end = Math.min(i, p.last);
        const start = Math.max(candidate.start, p.start);
        const intersection = Math.max(0, end - start + 1);
        const shorter = Math.min(i - candidate.start + 1, p.last - p.start + 1);
        if (intersection >= shorter * 0.5) return true;
      }
      return false;
    }

    function add(candidate: Candidate): boolean {
      if (!selected.has(candidate.type) || overlaps(candidate)) return false;
      if (!contained(candidate)) return false;
      const start = candidate.start;
      const height =
        candidate.height ??
        Math.max(
          at(candidate.upperLine, start) - at(candidate.lowerLine, start),
          at(candidate.upperLine, i) - at(candidate.lowerLine, i),
        );
      if (height / c.close < Math.max(0.002, tolerance)) return false;
      const first = candles[start]!;
      const p: TrackedPattern = {
        id:
          c.exchange +
          ":" +
          asset +
          ":" +
          c.interval +
          ":" +
          candidate.type +
          ":" +
          first.timestamp +
          ":" +
          c.timestamp,
        type: candidate.type,
        status: "forming",
        startTime: iso(first.timestamp),
        detectedAt: iso(c.timestamp + INTERVAL_MS[c.interval]),
        resolvedAt: null,
        points: candidate.points.map((point) => ({
          kind: point.kind,
          time: iso(candles[point.index]!.timestamp),
          price: point.price,
        })),
        height,
        upper: at(candidate.upperLine, i),
        lower: at(candidate.lowerLine, i),
        breakout: null,
        start,
        detected: i,
        last: i,
        breakoutIndex: null,
        upperLine: candidate.upperLine,
        lowerLine: candidate.lowerLine,
        lifetime: Math.max(20, 2 * (i - start)),
        tracking: true,
        retested: false,
        segment,
      };
      tracked.push(p);
      active.push(p);
      emit(p, i, "detected", c.close);
      return true;
    }

    function reversal(points: Pivot[]): Candidate | null {
      const first = points[0]!;
      const top = first.kind === "high";
      const peaks = points.filter((_, n) => n % 2 === 0);
      const middle = points.filter((_, n) => n % 2 === 1);
      const peakPrices = peaks.map((p) => p.price);
      const high = Math.max(...peakPrices);
      const low = Math.min(...peakPrices);
      if ((high - low) / low > tolerance) return null;
      const neckline = top
        ? Math.min(...middle.map((p) => p.price))
        : Math.max(...middle.map((p) => p.price));
      const height = top ? high - neckline : neckline - low;
      if (height <= 0) return null;
      const before = candles.slice(
        Math.max(segmentStart, first.index - 30),
        first.index,
      );
      const hasMove = before.some((v) =>
        top
          ? first.price - v.low >= height * 0.5
          : v.high - first.price >= height * 0.5,
      );
      if (!hasMove) return null;
      const extremeDuring = candles.slice(first.index, i + 1);
      if (
        extremeDuring.some((v) =>
          top ? v.high > high * (1 + tolerance) : v.low < low * (1 - tolerance),
        )
      )
        return null;
      const type: PatternType =
        points.length === 5
          ? top
            ? "triple-top"
            : "triple-bottom"
          : top
            ? "double-top"
            : "double-bottom";
      return {
        type,
        start: first.index,
        upperLine: horizontal(top ? high : neckline),
        lowerLine: horizontal(top ? neckline : low),
        points,
        height,
      };
    }

    function boundaries(points: Pivot[]): Candidate | null {
      const highs = points.filter((p) => p.kind === "high");
      const lows = points.filter((p) => p.kind === "low");
      if (highs.length < 2 || lows.length < 2) return null;
      const start = points[0]!.index;
      const span = i - start;
      if (span < Math.max(6, settings.swing * 2)) return null;
      let upperLine = fit(highs);
      let lowerLine = fit(lows);
      const change = (line: Line) => (line.slope * span) / c.close;
      const flat = tolerance;
      const flatten = (line: Line, values: Pivot[]) =>
        Math.abs(change(line)) <= flat
          ? horizontal(average(values.map((p) => p.price)))
          : line;
      upperLine = flatten(upperLine, highs);
      lowerLine = flatten(lowerLine, lows);
      const upperChange = change(upperLine);
      const lowerChange = change(lowerLine);
      const upperDirection =
        upperLine.slope > 0 ? 1 : upperLine.slope < 0 ? -1 : 0;
      const lowerDirection =
        lowerLine.slope > 0 ? 1 : lowerLine.slope < 0 ? -1 : 0;

      let type: PatternType | null = null;
      if (upperDirection === 0 && lowerDirection > 0)
        type = "ascending-triangle";
      else if (upperDirection < 0 && lowerDirection === 0)
        type = "descending-triangle";
      else if (upperDirection < 0 && lowerDirection > 0)
        type = "symmetrical-triangle";
      else if (
        upperDirection > 0 &&
        lowerDirection > 0 &&
        lowerChange > upperChange
      )
        type = "rising-wedge";
      else if (
        upperDirection < 0 &&
        lowerDirection < 0 &&
        upperChange < lowerChange
      )
        type = "falling-wedge";
      else if (upperDirection === 0 && lowerDirection === 0) type = "rectangle";
      if (!type) return null;

      upperLine = {
        ...upperLine,
        intercept:
          upperLine.intercept +
          Math.max(0, ...highs.map((p) => p.price - at(upperLine, p.index))),
      };
      lowerLine = {
        ...lowerLine,
        intercept:
          lowerLine.intercept +
          Math.min(0, ...lows.map((p) => p.price - at(lowerLine, p.index))),
      };
      const margin = Math.max(tolerance, 0.001) * c.close;
      if (
        highs.some(
          (p) => Math.abs(at(upperLine, p.index) - p.price) > margin,
        ) ||
        lows.some((p) => Math.abs(at(lowerLine, p.index) - p.price) > margin)
      )
        return null;
      const initialWidth = at(upperLine, start) - at(lowerLine, start);
      const finalWidth = at(upperLine, i) - at(lowerLine, i);
      if (initialWidth <= 0 || finalWidth <= 0) return null;
      if (type !== "rectangle" && finalWidth > initialWidth * 0.85) return null;
      return { type, start, upperLine, lowerLine, points };
    }

    const pivotIndex = i - settings.swing;
    if (pivotIndex - settings.swing >= segmentStart) {
      const p = candles[pivotIndex]!;
      let high = true;
      let low = true;
      for (let j = pivotIndex - settings.swing; j <= i; j++) {
        if (j === pivotIndex) continue;
        const other = candles[j]!;
        if (j < pivotIndex) {
          if (p.high <= other.high) high = false;
          if (p.low >= other.low) low = false;
        } else {
          if (p.high < other.high) high = false;
          if (p.low > other.low) low = false;
        }
      }
      if (high !== low) {
        const pivot: Pivot = {
          kind: high ? "high" : "low",
          index: pivotIndex,
          price: high ? p.high : p.low,
        };
        const last = pivots.at(-1);
        let changed = true;
        if (last && last.kind === pivot.kind) {
          if (
            (high && pivot.price > last.price) ||
            (low && pivot.price < last.price)
          )
            pivots[pivots.length - 1] = pivot;
          else changed = false;
        } else pivots.push(pivot);
        if (pivots.length > 8) pivots.shift();

        if (changed) {
          let tripleFound = false;
          if (pivots.length >= 5) {
            const candidate = reversal(pivots.slice(-5));
            if (candidate) tripleFound = add(candidate);
            if (
              candidate &&
              !tripleFound &&
              selected.has(candidate.type) &&
              overlaps(candidate)
            )
              tripleFound = true;
          }
          if (!tripleFound && pivots.length >= 3) {
            const candidate = reversal(pivots.slice(-3));
            if (candidate) add(candidate);
          }
          for (const size of [6, 5, 4]) {
            if (pivots.length < size) continue;
            const candidate = boundaries(pivots.slice(-size));
            if (
              candidate &&
              (add(candidate) ||
                (selected.has(candidate.type) && overlaps(candidate)))
            )
              break;
          }
        }
      }
    }

    if (selected.has("bull-flag") || selected.has("bear-flag")) {
      let found = false;
      for (const flagLength of [5, 8, 12]) {
        if (found) break;
        const flagStart = i - flagLength + 1;
        const poleEnd = flagStart - 1;
        for (const poleLength of [3, 6, 9]) {
          const poleStart = poleEnd - poleLength + 1;
          if (poleStart - 14 < segmentStart) continue;
          let ranges = 0;
          for (let j = poleStart - 14; j < poleStart; j++) {
            const v = candles[j]!;
            const prevClose = j > segmentStart ? candles[j - 1]!.close : v.open;
            ranges += Math.max(
              v.high - v.low,
              Math.abs(v.high - prevClose),
              Math.abs(v.low - prevClose),
            );
          }
          const atr = ranges / 14;
          const pole = candles.slice(poleStart, poleEnd + 1);
          const flag = candles.slice(flagStart, i + 1);
          const move = candles[poleEnd]!.close - candles[poleStart]!.open;
          const up = move > 0;
          const type: PatternType = up ? "bull-flag" : "bear-flag";
          const height = Math.abs(move);
          if (
            !selected.has(type) ||
            height < 3 * atr ||
            height / c.close < Math.max(0.01, 2 * tolerance)
          )
            continue;
          const poleHigh = Math.max(...pole.map((v) => v.high));
          const poleLow = Math.min(...pole.map((v) => v.low));
          const flagHigh = Math.max(...flag.map((v) => v.high));
          const flagLow = Math.min(...flag.map((v) => v.low));
          if (flagHigh - flagLow > height * 0.5) continue;
          if (
            up
              ? flagHigh > poleHigh ||
                poleHigh - flagLow > height * 0.5 ||
                poleHigh - candles[poleEnd]!.close > height * 0.25
              : flagLow < poleLow ||
                flagHigh - poleLow > height * 0.5 ||
                candles[poleEnd]!.close - poleLow > height * 0.25
          )
            continue;
          let upperLine = fit(
            flag.map((v, n) => ({ index: flagStart + n, price: v.high })),
          );
          let lowerLine = fit(
            flag.map((v, n) => ({ index: flagStart + n, price: v.low })),
          );
          const allowance = (height * 0.1) / flagLength;
          if (
            up
              ? upperLine.slope > allowance || lowerLine.slope > allowance
              : upperLine.slope < -allowance || lowerLine.slope < -allowance
          )
            continue;
          upperLine = {
            ...upperLine,
            intercept:
              upperLine.intercept +
              Math.max(
                0,
                ...flag.map((v, n) => v.high - at(upperLine, flagStart + n)),
              ),
          };
          lowerLine = {
            ...lowerLine,
            intercept:
              lowerLine.intercept +
              Math.min(
                0,
                ...flag.map((v, n) => v.low - at(lowerLine, flagStart + n)),
              ),
          };
          const candidate: Candidate = {
            type,
            start: flagStart,
            upperLine,
            lowerLine,
            height,
            points: [
              {
                kind: up ? "low" : "high",
                index: poleStart,
                price: candles[poleStart]!.open,
              },
              {
                kind: up ? "high" : "low",
                index: poleEnd,
                price: candles[poleEnd]!.close,
              },
            ],
          };
          if (add(candidate)) {
            found = true;
            break;
          }
        }
      }
    }
  }

  const patterns: ChartPattern[] = tracked.map((p) => ({
    id: p.id,
    type: p.type,
    status: p.status,
    startTime: p.startTime,
    detectedAt: p.detectedAt,
    resolvedAt: p.resolvedAt,
    points: p.points,
    height: p.height,
    upper: p.upper,
    lower: p.lower,
    breakout: p.breakout,
  }));
  const geometry = tracked.map((p) => ({
    id: p.id,
    start: p.start,
    detected: p.detected,
    last: p.last,
    breakoutIndex: p.breakoutIndex,
    upperLine: p.upperLine,
    lowerLine: p.lowerLine,
  }));
  return { patterns, events, geometry };
}

const inputKeys = [
  "asset",
  "exchanges",
  "interval",
  "count",
  "swing",
  "break-buffer",
  "tolerance",
  "patterns",
  "status",
  "min-volume",
  "end",
] as const;
type Input = Partial<Record<(typeof inputKeys)[number], string>>;

function list(value: string): string[] {
  return [...new Set(value.split(",").map((v) => v.trim()))];
}

function numeric(
  name: string,
  value: string,
  min: number,
  max: number,
  whole = true,
) {
  const n = Number(value);
  if (
    !/^(?:\d+(?:\.\d+)?)$/.test(value) ||
    !Number.isFinite(n) ||
    n < min ||
    n > max ||
    (whole && !Number.isInteger(n))
  ) {
    throw new Error(
      "--" +
        name +
        " must be " +
        (whole ? "an integer" : "a number") +
        " from " +
        min +
        " to " +
        max,
    );
  }
  return n;
}

function parseConfig(input: Input) {
  const assets = list((input.asset ?? "BTC").toUpperCase());
  if (assets.length > 10 || assets.some((a) => !/^[A-Z0-9]{1,20}$/.test(a)))
    throw new Error("--asset must contain 1 to 10 comma-separated base assets");
  const intervals = list(input.interval ?? "1d");
  if (intervals.length > 4 || !intervals.every(isInterval))
    throw new Error(
      "--interval must contain up to 4 values from 1m, 5m, 15m, 1h, 4h and 1d",
    );
  const names =
    input.exchanges === "all"
      ? EXCHANGES
      : list((input.exchanges ?? "hyperliquid").toLowerCase());
  if (!names.every(isExchange))
    throw new Error(
      "--exchanges must be all or a list from " + EXCHANGES.join(","),
    );
  const exchanges = names.filter(isExchange);
  const swing = numeric("swing", input.swing ?? "3", 1, 20);
  const count = numeric("count", input.count ?? "240", 5, 1000);
  if (count < 2 * swing + 2)
    throw new Error("--count must be at least twice --swing plus 2");
  const breakBuffer = numeric(
    "break-buffer",
    input["break-buffer"] ?? "0",
    0,
    5,
    false,
  );
  const tolerance = numeric("tolerance", input.tolerance ?? "0.5", 0, 5, false);
  const requested = list((input.patterns ?? "all").toLowerCase());
  if (
    !(requested.length === 1 && requested[0] === "all") &&
    !requested.every(isPatternType)
  )
    throw new Error(
      "--patterns must be all or a list from " + PATTERN_TYPES.join(", "),
    );
  const patterns: PatternType[] =
    requested[0] === "all"
      ? [...PATTERN_TYPES]
      : requested.filter(isPatternType);
  const requestedStatus = input.status ? list(input.status.toLowerCase()) : [];
  if (!requestedStatus.every(isPatternStatus))
    throw new Error(
      "--status must be a list from " + PATTERN_STATUSES.join(", "),
    );
  const status = requestedStatus.filter(isPatternStatus);
  const minVolume = numeric(
    "min-volume",
    input["min-volume"] ?? "0",
    0,
    100,
    false,
  );
  const now = Date.now();
  let fixedEnd: number | null = null;
  if (input.end !== undefined) {
    if (
      !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?Z)?$/.test(
        input.end,
      )
    )
      throw new Error("--end must be a UTC date or timestamp ending in Z");
    fixedEnd = Date.parse(input.end);
    const day = input.end.slice(0, 10);
    const dayTime = Date.parse(day + "T00:00:00Z");
    if (
      !Number.isFinite(fixedEnd) ||
      !Number.isFinite(dayTime) ||
      iso(dayTime).slice(0, 10) !== day ||
      fixedEnd > now ||
      intervals
        .filter(isInterval)
        .some(
          (interval) =>
            fixedEnd! % INTERVAL_MS[interval] !== 0 ||
            fixedEnd! < count * INTERVAL_MS[interval],
        )
    )
      throw new Error(
        "--end must be a valid UTC time at or before now, aligned to every selected interval",
      );
  }
  const windows = intervals.filter(isInterval).map((interval) => {
    const step = INTERVAL_MS[interval];
    const end = fixedEnd ?? Math.floor(now / step) * step;
    return { interval, end, start: end - count * step };
  });
  const combinations = assets.length * exchanges.length * windows.length;
  if (combinations > 50)
    throw new Error(
      "A report can contain at most 50 asset, exchange and interval combinations",
    );
  return {
    assets,
    exchanges,
    windows,
    count,
    swing,
    breakBuffer,
    tolerance,
    patterns,
    status,
    minVolume,
  };
}

interface PatternResult {
  exchange: Exchange;
  asset: string;
  interval: Interval;
  market: "spot" | "perpetual";
  symbol: string | null;
  start: string;
  end: string;
  missing: number;
  stale: boolean;
  error?: string;
  latest: { timestamp: number; time: string; close: number } | null;
  candles: Candle[];
  patterns: ChartPattern[];
  events: PatternEvent[];
  geometry: ReturnType<typeof calculateChartPatterns>["geometry"];
}

async function collect(input: Input) {
  const c = parseConfig(input);
  const jobs = c.assets.flatMap((asset) =>
    c.exchanges.flatMap((exchange) =>
      c.windows.map((window) => ({ asset, exchange, ...window })),
    ),
  );
  const results: PatternResult[] = new Array(jobs.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(5, jobs.length) }, async () => {
      while (next < jobs.length) {
        const i = next++;
        const { asset, exchange, interval, start, end } = jobs[i]!;
        const base: PatternResult = {
          exchange,
          asset,
          interval,
          market: MARKETS[exchange],
          symbol: null,
          start: iso(start),
          end: iso(end),
          missing: 0,
          stale: true,
          latest: null,
          candles: [],
          patterns: [],
          events: [],
          geometry: [],
        };
        try {
          const d = await download({ exchange, asset, interval }, start, end);
          base.missing = d.missing.length;
          const analysis = calculateChartPatterns(d.candles, asset, c);
          let consecutive = 0;
          for (let j = d.candles.length - 1; j >= 0; j--) {
            if (
              d.candles[j]!.timestamp !==
              end - (consecutive + 1) * INTERVAL_MS[interval]
            )
              break;
            consecutive++;
          }
          const last = d.candles.at(-1);
          const stale = last?.timestamp !== end - INTERVAL_MS[interval];
          const error =
            d.error ??
            (!last
              ? "No candles returned"
              : !stale && consecutive < 2 * c.swing + 1
                ? "Not enough consecutive closed candles to detect chart patterns"
                : undefined);
          const patterns = analysis.patterns.filter(
            (p) =>
              (!c.status.length || c.status.includes(p.status)) &&
              (c.minVolume === 0 ||
                (p.breakout?.volumeRatio != null &&
                  p.breakout.volumeRatio >= c.minVolume)),
          );
          const ids = new Set(patterns.map((p) => p.id));
          results[i] = {
            ...base,
            symbol: d.candles[0]?.symbol ?? null,
            stale,
            ...(error ? { error } : {}),
            latest:
              !stale && !error && last
                ? {
                    timestamp: last.timestamp,
                    time: iso(last.timestamp + INTERVAL_MS[interval]),
                    close: last.close,
                  }
                : null,
            candles: d.candles,
            patterns,
            events: analysis.events.filter((e) => ids.has(e.patternId)),
            geometry: analysis.geometry.filter((g) => ids.has(g.id)),
          };
          // Preserve the complete event stream for monitoring changing statuses.
          monitorEvents.set(results[i]!, {
            analysis,
            minVolume: c.minVolume,
            status: c.status,
          });
        } catch (error) {
          results[i] = { ...base, error: errorMessage(error) };
        }
      }
    }),
  );
  return {
    settings: {
      swing: c.swing,
      breakBuffer: c.breakBuffer,
      tolerance: c.tolerance,
      patterns: c.patterns,
      status: c.status,
      minVolume: c.minVolume,
    },
    results: results,
    matches: results
      .filter((r) => r.latest && r.patterns.length > 0)
      .map((r) => ({
        exchange: r.exchange,
        asset: r.asset,
        interval: r.interval,
        patterns: r.patterns.length,
      })),
  };
}

const monitorEvents = new WeakMap<
  PatternResult,
  {
    analysis: ReturnType<typeof calculateChartPatterns>;
    minVolume: number;
    status: PatternStatus[];
  }
>();

type Report = Awaited<ReturnType<typeof collect>>;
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
function fmt(n: number | null | undefined): string {
  return n == null ? "" : String(Number(n.toPrecision(7)));
}
function marketName(r: PatternResult): string {
  return r.exchange + ":" + r.asset + ":" + r.interval;
}
function patternLabel(type: PatternType): string {
  return type.replaceAll("-", " ");
}

const headers = [
  "Market",
  "Pattern",
  "Status",
  "Detected (UTC)",
  "Upper",
  "Lower",
  "Breakout",
  "Volume ratio",
  "Measured level",
];

function tableRows(report: Report): string[][] {
  return report.results.flatMap((r) => {
    const rows: string[][] = [];
    if (r.error || r.stale) {
      rows.push([
        marketName(r),
        "",
        r.error ?? "Latest closed candle missing",
        "",
        "",
        "",
        "",
        "",
        "",
      ]);
    }
    for (const p of r.patterns) {
      rows.push([
        marketName(r),
        patternLabel(p.type),
        p.status,
        p.detectedAt,
        fmt(p.upper),
        fmt(p.lower),
        p.breakout?.direction ?? "",
        fmt(p.breakout?.volumeRatio),
        fmt(p.breakout?.measuredLevel),
      ]);
    }
    if (!r.error && !r.stale && !r.patterns.length)
      rows.push([
        marketName(r),
        "No matching patterns",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
      ]);
    return rows;
  });
}

function csv(report: Report): string {
  const head = [
    "exchange",
    "asset",
    "interval",
    "symbol",
    "pattern_id",
    "pattern",
    "status",
    "start_time",
    "detected_at",
    "breakout_time",
    "direction",
    "breakout_level",
    "volume_ratio",
    "measured_level",
    "upper",
    "lower",
    "height",
    "missing_candles",
    "stale",
    "error",
  ];
  const rows: string[][] = [head];
  for (const r of report.results) {
    const prefix = [r.exchange, r.asset, r.interval, r.symbol ?? ""];
    const suffix = [String(r.missing), String(r.stale), r.error ?? ""];
    if (!r.patterns.length)
      rows.push([...prefix, ...Array<string>(13).fill(""), ...suffix]);
    for (const p of r.patterns)
      rows.push([
        ...prefix,
        p.id,
        p.type,
        p.status,
        p.startTime,
        p.detectedAt,
        p.breakout?.time ?? "",
        p.breakout?.direction ?? "",
        fmt(p.breakout?.level),
        fmt(p.breakout?.volumeRatio),
        fmt(p.breakout?.measuredLevel),
        fmt(p.upper),
        fmt(p.lower),
        fmt(p.height),
        ...suffix,
      ]);
  }
  return (
    rows
      .map((row) =>
        row
          .map((value) => {
            // Prevent spreadsheet applications from interpreting text as formulas.
            const safe =
              /^[=+@\t\r]/.test(value) ||
              (value.startsWith("-") && !/^-\d/.test(value))
                ? "'" + value
                : value;
            return '"' + safe.replaceAll('"', '""') + '"';
          })
          .join(","),
      )
      .join("\n") + "\n"
  );
}

const palette = ["#7c3aed", "#0369a1", "#b45309", "#be185d", "#0f766e"];

function svg(r: PatternResult): string {
  const width = 1200;
  const height = 600;
  const left = 75;
  const right = 1010;
  const top = 115;
  const bottom = 480;
  const volumeTop = 500;
  const volumeBottom = 565;
  const title = marketName(r) + " chart patterns";
  const visible = r.patterns.slice(-5);
  const lines = visible.flatMap((p, n) => {
    const g = r.geometry.find((item) => item.id === p.id);
    return g ? [{ p, g, color: palette[n % palette.length]! }] : [];
  });
  const prices = r.candles.flatMap((c) => [c.high, c.low]);
  if (!r.candles.length)
    return (
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 160" role="img"><title>' +
      esc(title) +
      '</title><rect width="1200" height="160" fill="#fff"/><text x="30" y="80" font-family="Arial" font-size="22">' +
      esc(title + ": " + (r.error ?? "No candles")) +
      "</text></svg>"
    );
  for (const { p } of lines) {
    prices.push(p.upper, p.lower);
    if (p.breakout?.measuredLevel != null)
      prices.push(p.breakout.measuredLevel);
  }
  for (const { g } of lines) {
    for (const index of [g.start, g.breakoutIndex ?? g.last]) {
      prices.push(at(g.upperLine, index), at(g.lowerLine, index));
    }
  }
  let min = Math.min(...prices);
  let max = Math.max(...prices);
  const padding = Math.max((max - min) * 0.05, max * 0.001);
  min -= padding;
  max += padding;
  const step = INTERVAL_MS[r.interval];
  const start = Date.parse(r.start);
  const total = Math.max(1, Math.round((Date.parse(r.end) - start) / step));
  const candleWidth = (right - left) / total;
  const xTime = (time: number) =>
    left + (((time - start) / step + 0.5) * (right - left)) / total;
  const x = (index: number) => xTime(r.candles[index]!.timestamp);
  const y = (price: number) =>
    bottom - ((price - min) / (max - min)) * (bottom - top);
  const n = (v: number) => v.toFixed(2);
  const parts = [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' +
      width +
      " " +
      height +
      '" role="img">',
    "<title>" + esc(title) + "</title>",
    '<rect width="100%" height="100%" fill="#ffffff"/>',
    '<g font-family="Arial, sans-serif" fill="#1f2937">',
    '<text x="75" y="30" font-size="22" font-weight="bold">' +
      esc(title) +
      "</text>",
  ];
  lines.forEach(({ p, color }, index) => {
    const col = index % 3;
    const row = Math.floor(index / 3);
    parts.push(
      '<text x="' +
        (75 + col * 365) +
        '" y="' +
        (57 + row * 23) +
        '" font-size="13" fill="' +
        color +
        '">' +
        esc(index + 1 + ". " + patternLabel(p.type) + " (" + p.status + ")") +
        "</text>",
    );
  });
  if (!lines.length)
    parts.push(
      '<text x="75" y="57" font-size="14">No matching chart patterns</text>',
    );
  for (let i = 0; i <= 5; i++) {
    const price = min + ((max - min) * i) / 5;
    parts.push(
      '<line x1="' +
        left +
        '" x2="' +
        right +
        '" y1="' +
        n(y(price)) +
        '" y2="' +
        n(y(price)) +
        '" stroke="#e5e7eb"/>',
      '<text x="' +
        (left - 8) +
        '" y="' +
        n(y(price) + 4) +
        '" text-anchor="end" font-size="12">' +
        fmt(price) +
        "</text>",
    );
  }
  const maxVolume = Math.max(1, ...r.candles.map((c) => c.volume));
  for (const c of r.candles) {
    const cx = xTime(c.timestamp);
    const color = c.close >= c.open ? "#059669" : "#dc2626";
    const bodyTop = y(Math.max(c.open, c.close));
    const bodyHeight = Math.max(1, Math.abs(y(c.open) - y(c.close)));
    const w = Math.max(1, candleWidth * 0.65);
    const vh = (c.volume / maxVolume) * (volumeBottom - volumeTop);
    parts.push(
      '<g opacity="0.65"><title>' +
        esc(iso(c.timestamp) + " close " + fmt(c.close)) +
        '</title><line x1="' +
        n(cx) +
        '" x2="' +
        n(cx) +
        '" y1="' +
        n(y(c.high)) +
        '" y2="' +
        n(y(c.low)) +
        '" stroke="' +
        color +
        '"/><rect x="' +
        n(cx - w / 2) +
        '" y="' +
        n(bodyTop) +
        '" width="' +
        n(w) +
        '" height="' +
        n(bodyHeight) +
        '" fill="' +
        color +
        '"/><rect x="' +
        n(cx - w / 2) +
        '" y="' +
        n(volumeBottom - vh) +
        '" width="' +
        n(w) +
        '" height="' +
        n(vh) +
        '" fill="' +
        color +
        '"/></g>',
    );
  }
  lines.forEach(({ p, g, color }, index) => {
    const end = g.breakoutIndex ?? g.last;
    const first = p.points[0];
    if ((p.type === "bull-flag" || p.type === "bear-flag") && first) {
      const second = p.points[1]!;
      parts.push(
        '<line x1="' +
          n(xTime(Date.parse(first.time))) +
          '" y1="' +
          n(y(first.price)) +
          '" x2="' +
          n(xTime(Date.parse(second.time))) +
          '" y2="' +
          n(y(second.price)) +
          '" stroke="' +
          color +
          '" stroke-width="2"/>',
      );
    }
    for (const line of [g.upperLine, g.lowerLine]) {
      parts.push(
        '<line x1="' +
          n(x(g.start)) +
          '" y1="' +
          n(y(at(line, g.start))) +
          '" x2="' +
          n(x(end)) +
          '" y2="' +
          n(y(at(line, end))) +
          '" stroke="' +
          color +
          '" stroke-width="2"/>',
      );
    }
    if (isReversal(p.type)) {
      const points = p.points
        .map(
          (point) => n(xTime(Date.parse(point.time))) + "," + n(y(point.price)),
        )
        .join(" ");
      parts.push(
        '<polyline points="' +
          points +
          '" fill="none" stroke="' +
          color +
          '" stroke-width="1.5" stroke-dasharray="4 3"/>',
      );
    }
    parts.push(
      '<text x="' +
        n(x(g.detected)) +
        '" y="' +
        n(Math.max(top - 5, y(at(g.upperLine, g.detected)) - 8)) +
        '" font-size="14" font-weight="bold" fill="' +
        color +
        '">' +
        (index + 1) +
        "</text>",
    );
    if (p.breakout && g.breakoutIndex !== null) {
      const bx = x(g.breakoutIndex);
      parts.push(
        '<circle cx="' +
          n(bx) +
          '" cy="' +
          n(y(p.breakout.close)) +
          '" r="4.5" fill="' +
          color +
          '"><title>' +
          esc(p.breakout.time + " " + p.breakout.direction + " breakout") +
          "</title></circle>",
      );
      if (p.breakout.measuredLevel !== null) {
        const measured = p.breakout.measuredLevel;
        parts.push(
          '<line x1="' +
            n(bx) +
            '" x2="' +
            right +
            '" y1="' +
            n(y(measured)) +
            '" y2="' +
            n(y(measured)) +
            '" stroke="' +
            color +
            '" stroke-dasharray="6 4"/>',
          '<text x="' +
            (right + 6) +
            '" y="' +
            n(y(measured) + 4) +
            '" font-size="12" fill="' +
            color +
            '">' +
            esc(index + 1 + ": " + fmt(measured)) +
            "</text>",
        );
      }
    }
  });
  for (let i = 0; i <= 4; i++) {
    const index = Math.round(((total - 1) * i) / 4);
    const time = start + index * step;
    const label =
      r.interval === "1d"
        ? iso(time).slice(0, 10)
        : iso(time).slice(0, 16).replace("T", " ");
    parts.push(
      '<text x="' +
        n(xTime(time)) +
        '" y="588" text-anchor="middle" font-size="12">' +
        label +
        "</text>",
    );
  }
  parts.push("</g></svg>");
  return parts.join("");
}

function htmlTable(head: string[], data: string[][]): string {
  return (
    "<table><thead><tr>" +
    head.map((h) => "<th>" + esc(h) + "</th>").join("") +
    "</tr></thead><tbody>" +
    data
      .map(
        (row) =>
          "<tr>" + row.map((v) => "<td>" + esc(v) + "</td>").join("") + "</tr>",
      )
      .join("") +
    "</tbody></table>"
  );
}

function render(report: Report, format: Format, chart?: string): string {
  if (format === "json")
    return (
      JSON.stringify(
        {
          ...report,
          results: report.results.map(({ geometry: _geometry, ...r }) => r),
        },
        null,
        2,
      ) + "\n"
    );
  if (format === "csv") return csv(report);
  if (format === "svg") {
    let selected: PatternResult | undefined = report.results[0];
    if (chart) {
      selected = report.results.find(
        (r) =>
          chart === r.exchange ||
          chart === r.exchange + ":" + r.asset ||
          chart === marketName(r),
      );
      if (!selected)
        throw new Error("--chart does not match a market in this report");
    }
    if (!selected) throw new Error("No market selected");
    return svg(selected) + "\n";
  }
  if (format === "table") {
    const rows = [headers, ...tableRows(report)];
    const widths = headers.map((_, i) =>
      Math.max(...rows.map((r) => r[i]!.length)),
    );
    return (
      rows
        .map((row) =>
          row
            .map((v, i) => v.padEnd(widths[i]!))
            .join("  ")
            .trimEnd(),
        )
        .join("\n") + "\n"
    );
  }
  const sections = report.results
    .map((r) => {
      const events = r.events.slice(-30).reverse();
      return (
        "<section><h2>" +
        esc(marketName(r)) +
        "</h2>" +
        (r.missing
          ? "<p>Missing candles: " +
            r.missing +
            ". Detection restarted after each gap.</p>"
          : "") +
        (r.error ? "<p>" + esc(r.error) + "</p>" : "") +
        svg(r) +
        "<h3>Recent pattern events</h3>" +
        (events.length
          ? '<div class="scroll">' +
            htmlTable(
              ["Closed at (UTC)", "Pattern", "Event", "Level", "Close"],
              events.map((e) => [
                e.time,
                patternLabel(e.pattern),
                e.type,
                fmt(e.level),
                fmt(e.close),
              ]),
            ) +
            "</div>"
          : "<p>No matching chart pattern events.</p>") +
        "</section>"
      );
    })
    .join("");
  return (
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Crypto chart patterns</title><style>body{font-family:Arial,sans-serif;max-width:1200px;margin:24px auto;padding:0 16px;color:#1f2937}table{border-collapse:collapse;width:100%;font-size:14px}th,td{border-bottom:1px solid #ddd;padding:8px;text-align:left}svg{width:100%;height:auto}.scroll{overflow:auto}section{margin-top:40px}</style></head><body><h1>Crypto chart patterns</h1><div class="scroll">' +
    htmlTable(headers, tableRows(report)) +
    "</div>" +
    sections +
    "</body></html>\n"
  );
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function analyseSaved(file: string, input: Input): Promise<Report> {
  for (const key of [
    "asset",
    "exchanges",
    "interval",
    "count",
    "end",
  ] as const) {
    if (input[key] !== undefined)
      throw new Error("--input cannot be combined with --" + key);
  }
  const c = parseConfig(input);
  const saved: unknown = JSON.parse(await readFile(file, "utf8"));
  if (
    !record(saved) ||
    !Array.isArray(saved.results) ||
    saved.results.length < 1 ||
    saved.results.length > 50
  )
    throw new Error("--input must be a saved JSON report from this program");
  const results: PatternResult[] = saved.results.map((item: unknown) => {
    if (
      !record(item) ||
      typeof item.exchange !== "string" ||
      !isExchange(item.exchange) ||
      typeof item.interval !== "string" ||
      !isInterval(item.interval) ||
      typeof item.asset !== "string" ||
      !/^[A-Z0-9]{1,20}$/.test(item.asset) ||
      typeof item.start !== "string" ||
      typeof item.end !== "string" ||
      !Array.isArray(item.candles) ||
      item.candles.length > 1000
    )
      throw new Error("Invalid market in saved JSON report");
    const exchange = item.exchange;
    const interval = item.interval;
    const start = Date.parse(item.start);
    const end = Date.parse(item.end);
    const step = INTERVAL_MS[interval];
    if (
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      end <= start ||
      start % step !== 0 ||
      end % step !== 0 ||
      (end - start) / step > 1000
    )
      throw new Error("Invalid time range in saved JSON report");
    const asset = item.asset;
    const candles: Candle[] = item.candles
      .map((v: unknown) => {
        if (
          !record(v) ||
          typeof v.symbol !== "string" ||
          typeof v.timestamp !== "number" ||
          typeof v.open !== "number" ||
          typeof v.high !== "number" ||
          typeof v.low !== "number" ||
          typeof v.close !== "number" ||
          typeof v.volume !== "number" ||
          v.timestamp < start ||
          v.timestamp >= end ||
          v.timestamp % step !== 0
        )
          throw new Error("Invalid candle in saved JSON report");
        return candle(
          { exchange, interval, asset },
          v.symbol,
          v.timestamp,
          v.open,
          v.high,
          v.low,
          v.close,
          v.volume,
        );
      })
      .sort((a, b) => a.timestamp - b.timestamp);
    const analysis = calculateChartPatterns(candles, asset, c);
    const patterns = analysis.patterns.filter(
      (p) =>
        (!c.status.length || c.status.includes(p.status)) &&
        (c.minVolume === 0 ||
          (p.breakout?.volumeRatio != null &&
            p.breakout.volumeRatio >= c.minVolume)),
    );
    const ids = new Set(patterns.map((p) => p.id));
    const last = candles.at(-1);
    const stale = last?.timestamp !== end - step;
    let consecutive = 0;
    for (let j = candles.length - 1; j >= 0; j--) {
      if (candles[j]!.timestamp !== end - (consecutive + 1) * step) break;
      consecutive++;
    }
    const error =
      typeof item.error === "string"
        ? item.error
        : !last
          ? "No candles returned"
          : !stale && consecutive < 2 * c.swing + 1
            ? "Not enough consecutive closed candles to detect chart patterns"
            : undefined;
    return {
      exchange,
      asset,
      interval,
      market: MARKETS[exchange],
      symbol: candles[0]?.symbol ?? null,
      start: iso(start),
      end: iso(end),
      missing: (end - start) / step - candles.length,
      stale,
      ...(error ? { error } : {}),
      latest:
        !stale && !error && last
          ? {
              timestamp: last.timestamp,
              time: iso(last.timestamp + step),
              close: last.close,
            }
          : null,
      candles,
      patterns,
      events: analysis.events.filter((e) => ids.has(e.patternId)),
      geometry: analysis.geometry.filter((g) => ids.has(g.id)),
    };
  });
  return {
    settings: {
      swing: c.swing,
      breakBuffer: c.breakBuffer,
      tolerance: c.tolerance,
      patterns: c.patterns,
      status: c.status,
      minVolume: c.minVolume,
    },
    results,
    matches: results
      .filter((r) => r.latest && r.patterns.length > 0)
      .map((r) => ({
        exchange: r.exchange,
        asset: r.asset,
        interval: r.interval,
        patterns: r.patterns.length,
      })),
  };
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
      "Usage: node crypto-chart-patterns-api.mts [watch|serve] [options]\nOptions: " +
        [...inputKeys, ...controlKeys].map((k) => "--" + k).join(", "),
    );
    return;
  }
  const mode = positionals[0] ?? "report";
  if (positionals.length > 1 || !["report", "watch", "serve"].includes(mode))
    throw new Error("Use the report, watch or serve command");
  const input: Input = {};
  for (const k of inputKeys) if (args[k] !== undefined) input[k] = args[k];
  parseConfig(input);
  if (args.input && mode !== "report")
    throw new Error("--input is available only for a single report");
  const extension = args.out
    ? extname(args.out).slice(1).toLowerCase()
    : undefined;
  const format = args.format ?? extension ?? "table";
  if (!isFormat(format))
    throw new Error("--format must be table, json, csv, svg or html");
  if (extension !== undefined && extension !== format)
    throw new Error("--out extension must match --format");

  if (mode === "serve") {
    if (args.out || args.poll)
      throw new Error("Server mode does not use --out or --poll");
    const port = numeric("port", args.port ?? "3000", 1, 65535);
    const cache = new Map<string, { time: number; report: Promise<Report> }>();
    let active = 0;
    const server = createServer(async (req, res) => {
      try {
        if (req.method !== "GET") {
          res
            .writeHead(405, {
              Allow: "GET",
              "Content-Type": "text/plain; charset=utf-8",
            })
            .end("Method not allowed");
          return;
        }
        const url = new URL(req.url ?? "/", "http://127.0.0.1");
        if (url.pathname !== "/" && url.pathname !== "/api/chart-patterns") {
          res
            .writeHead(404, { "Content-Type": "text/plain; charset=utf-8" })
            .end("Not found");
          return;
        }
        const query: Input = { ...input };
        let f: string = url.pathname === "/" ? "html" : "json";
        let chart = args.chart;
        for (const [k, v] of url.searchParams) {
          if (k === "format") f = v;
          else if (k === "chart") chart = v;
          else if ((inputKeys as readonly string[]).includes(k))
            query[k as keyof Input] = v;
          else throw new Error("Unknown query parameter: " + k);
        }
        if (!isFormat(f)) throw new Error("Unknown format");
        const c = parseConfig(query);
        if (c.assets.length * c.exchanges.length > 50)
          throw new Error(
            "A report can contain at most 50 asset and exchange combinations",
          );
        const key = JSON.stringify(c);
        const now = Date.now();
        for (const [k, v] of cache) if (now - v.time >= 30_000) cache.delete(k);
        let entry = cache.get(key);
        if (!entry) {
          if (active >= 4) {
            res
              .writeHead(503, { "Content-Type": "text/plain; charset=utf-8" })
              .end("Server busy");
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
        const body = render(report, f, chart);
        const types: Record<Format, string> = {
          table: "text/plain",
          json: "application/json",
          csv: "text/csv",
          svg: "image/svg+xml",
          html: "text/html",
        };
        res
          .writeHead(report.results.every((r) => r.error) ? 502 : 200, {
            "Content-Type": types[f] + "; charset=utf-8",
            "X-Content-Type-Options": "nosniff",
          })
          .end(body);
      } catch (error) {
        res
          .writeHead(400, { "Content-Type": "text/plain; charset=utf-8" })
          .end(errorMessage(error));
      }
    });
    server.listen(port, "127.0.0.1", () => {
      console.error("Chart patterns dashboard: http://127.0.0.1:" + port);
    });
    return;
  }

  if (mode === "watch") {
    if (input.end || args.out || args.chart || args.format)
      throw new Error(
        "Watch mode prints JSON lines for current candles and does not use --end, --out, --chart or --format",
      );
    const poll = numeric("poll", args.poll ?? "60", 10, 3600);
    const seen = new Map<string, number>();
    let stopped = false;
    process.once("SIGINT", () => process.exit(0));
    process.once("SIGTERM", () => {
      stopped = true;
      process.exit(0);
    });
    while (!stopped) {
      try {
        const report = await collect(input);
        for (const r of report.results) {
          const key = r.exchange + ":" + r.asset + ":" + r.interval;
          if (!r.latest) {
            console.error(
              JSON.stringify({
                exchange: r.exchange,
                asset: r.asset,
                error: r.error ?? "Latest closed candle missing",
              }),
            );
            continue;
          }
          const previous = seen.get(key);
          const current = r.latest.timestamp;
          if (previous !== undefined && current > previous) {
            const monitor = monitorEvents.get(r);
            if (monitor) {
              const volumes = new Map(
                monitor.analysis.patterns.map((p) => [
                  p.id,
                  p.breakout?.volumeRatio ?? null,
                ]),
              );
              for (const event of monitor.analysis.events) {
                const t = Date.parse(event.candleTime);
                if (t <= previous || t > current) continue;
                const status =
                  event.type === "detected"
                    ? "forming"
                    : event.type === "retest"
                      ? "breakout"
                      : event.type;
                if (
                  monitor.status.length &&
                  !monitor.status.some((s) => s === status)
                )
                  continue;
                const volume = volumes.get(event.patternId);
                if (
                  monitor.minVolume > 0 &&
                  (volume == null || volume < monitor.minVolume)
                )
                  continue;
                console.log(JSON.stringify(event));
              }
            }
          }
          if (previous === undefined) {
            console.log(
              JSON.stringify({
                type: "initial",
                exchange: r.exchange,
                asset: r.asset,
                interval: r.interval,
                time: iso(current + INTERVAL_MS[r.interval]),
                close: r.latest.close,
                patterns: r.patterns.filter(
                  (p) => p.status === "forming" || p.status === "breakout",
                ),
              }),
            );
          }
          if (previous === undefined || current > previous)
            seen.set(key, current);
        }
      } catch (error) {
        console.error(errorMessage(error));
      }
      await sleep(poll * 1000);
    }
    return;
  }

  if (args.poll || args.port)
    throw new Error("--poll is for watch mode and --port is for serve mode");
  const report = args.input
    ? await analyseSaved(args.input, input)
    : await collect(input);
  const output = render(report, format, args.chart);
  if (args.out) {
    await mkdir(dirname(args.out), { recursive: true });
    await writeFile(args.out, output);
    console.error("Wrote " + args.out);
  } else process.stdout.write(output);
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
