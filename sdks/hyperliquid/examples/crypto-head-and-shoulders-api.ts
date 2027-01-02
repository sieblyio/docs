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

interface HeadAndShouldersOptions {
  shoulderTolerance: number;
}

interface PatternPoint {
  time: string;
  price: number;
}

type PatternStatus =
  | "awaiting-breakout"
  | "neckline-broken"
  | "neckline-retested"
  | "measured-move-reached"
  | "invalidated"
  | "expired";

interface TrackedPattern {
  id: number;
  pattern: "head-and-shoulders" | "inverse-head-and-shoulders";
  direction: "bullish" | "bearish";
  kind: PatternStatus;
  leftShoulder: PatternPoint;
  firstNeckPoint: PatternPoint;
  head: PatternPoint;
  secondNeckPoint: PatternPoint;
  rightShoulder: PatternPoint;
  shoulderDifferencePercent: number;
  rightToLeftShoulderVolume: number | null;
  neckline: number | null;
  measuredMove: number | null;
  originTime: string;
  confirmedAt: string;
  breakoutAt: string | null;
  retestAt: string | null;
  measuredMoveAt: string | null;
  invalidatedAt: string | null;
}

interface HeadAndShouldersEvent {
  id: string;
  type:
    | "head-and-shoulders-detected"
    | "neckline-broken"
    | "neckline-retested"
    | "measured-move-reached"
    | "head-and-shoulders-invalidated"
    | "head-and-shoulders-expired";
  time: string;
  patternId: number;
  origin: string;
  direction: "bullish" | "bearish";
  neckline: number | null;
  close: number;
}

export function calculateHeadAndShoulders(
  input: Candle[],
  o: HeadAndShouldersOptions,
) {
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
  const width = 2;
  const tracked: TrackedPattern[] = [];
  const events: HeadAndShouldersEvent[] = [];
  const last = candles.length - 1;
  const finished = (z: TrackedPattern): boolean =>
    z.kind === "measured-move-reached" ||
    z.kind === "invalidated" ||
    z.kind === "expired";

  for (const sign of [1, -1]) {
    // Inverse tracked are calculated by reversing the price axis.
    const direction = sign === 1 ? ("bearish" as const) : ("bullish" as const);
    const upper = (i: number): number =>
      sign === 1 ? candles[i]!.high : -candles[i]!.low;
    const lower = (i: number): number =>
      sign === 1 ? candles[i]!.low : -candles[i]!.high;
    const close = (i: number): number => sign * candles[i]!.close;
    const actual = (v: number): number | null =>
      sign * v > 0 ? sign * v : null;
    const point = (i: number, v: number): PatternPoint => ({
      time: iso(candles[i]!.timestamp),
      price: sign * v,
    });
    const closeTime = (i: number): string =>
      iso(candles[i]!.timestamp + INTERVAL_MS[candles[i]!.interval]);
    const emit = (
      type: HeadAndShouldersEvent["type"],
      i: number,
      z: TrackedPattern,
      neckline: number | null,
    ): void => {
      const time = closeTime(i);
      const origin =
        z.originTime +
        ":" +
        z.direction +
        ":" +
        z.head.time +
        ":" +
        z.rightShoulder.time;
      events.push({
        id: type + ":" + origin + ":" + time,
        type,
        time,
        patternId: z.id,
        origin,
        direction,
        neckline,
        close: candles[i]!.close,
      });
    };
    type Pivot = { index: number; peak: boolean; value: number };
    type State = {
      z: TrackedPattern;
      l: Pivot;
      a: Pivot;
      h: Pivot;
      b: Pivot;
      r: Pivot;
      line: (i: number) => number;
      height: number;
      next: number;
      start: number;
    };
    let pivots: Pivot[] = [];
    let states: State[] = [];

    const addPivot = (p: Pivot): void => {
      const previous = pivots.at(-1);
      if (previous && previous.peak === p.peak) {
        if (p.peak ? p.value > previous.value : p.value < previous.value)
          pivots[pivots.length - 1] = p;
      } else {
        pivots.push(p);
      }
      if (pivots.length > 5) pivots = pivots.slice(-5);
    };

    const volume = (i: number): number => {
      const cs = candles.slice(
        Math.max(0, i - 1),
        Math.min(candles.length, i + 2),
      );
      return cs.reduce((sum, c) => sum + c.volume, 0);
    };

    const advance = (s: State, end: number, eventIndex?: number): void => {
      const z = s.z;
      for (; s.next <= end && !finished(z); s.next++) {
        const i = s.next;
        const neck = s.line(i);
        const time = closeTime(i);
        const notify = (type: HeadAndShouldersEvent["type"]) =>
          emit(type, eventIndex ?? i, z, actual(neck));
        z.neckline = actual(neck);
        const duration = Math.max(10, s.r.index - s.l.index);
        if (actual(neck) === null) {
          z.kind = "expired";
          notify("head-and-shoulders-expired");
          continue;
        }
        if (z.breakoutAt === null) {
          if (close(i) > s.r.value) {
            z.kind = "invalidated";
            z.invalidatedAt = time;
            notify("head-and-shoulders-invalidated");
          } else if (close(i) < neck) {
            z.kind = "neckline-broken";
            z.breakoutAt = time;
            z.measuredMove = actual(neck - s.height);
            notify("neckline-broken");
            if (z.measuredMove !== null && lower(i) <= sign * z.measuredMove) {
              z.kind = "measured-move-reached";
              z.measuredMoveAt = time;
              notify("measured-move-reached");
            }
          } else if (i - s.r.index >= duration) {
            z.kind = "expired";
            notify("head-and-shoulders-expired");
          }
          continue;
        }
        if (close(i) > neck) {
          z.kind = "invalidated";
          z.invalidatedAt = time;
          notify("head-and-shoulders-invalidated");
          continue;
        }
        if (z.measuredMove !== null && lower(i) <= sign * z.measuredMove) {
          z.kind = "measured-move-reached";
          z.measuredMoveAt = time;
          notify("measured-move-reached");
          continue;
        }
        if (z.retestAt === null && upper(i) >= neck) {
          z.kind = "neckline-retested";
          z.retestAt = time;
          notify("neckline-retested");
        }
        if (i - s.r.index >= duration * 3) {
          z.kind = "expired";
          notify("head-and-shoulders-expired");
        }
      }
    };

    for (let i = 0; i < candles.length; i++) {
      if (
        i > 0 &&
        candles[i]!.timestamp - candles[i - 1]!.timestamp !==
          INTERVAL_MS[candles[i]!.interval]
      ) {
        for (const s of states) {
          if (!finished(s.z)) {
            s.z.kind = "invalidated";
            s.z.invalidatedAt = closeTime(i);
            emit("head-and-shoulders-invalidated", i, s.z, s.z.neckline);
          }
        }
        pivots = [];
        states = [];
      }
      for (const s of states) advance(s, i);

      const j = i - width;
      if (j < width) continue;
      let contiguous = true;
      for (let k = j - width + 1; k <= i; k++) {
        if (
          candles[k]!.timestamp - candles[k - 1]!.timestamp !==
          INTERVAL_MS[candles[k]!.interval]
        )
          contiguous = false;
      }
      if (!contiguous) continue;
      let peak = true;
      let trough = true;
      for (let k = j - width; k <= i; k++) {
        if (k === j) continue;
        if (k < j) {
          if (upper(j) <= upper(k)) peak = false;
          if (lower(j) >= lower(k)) trough = false;
        } else {
          if (upper(j) < upper(k)) peak = false;
          if (lower(j) > lower(k)) trough = false;
        }
      }
      if (peak && trough) {
        // An outside candle contains both extremes; reset rather than guess their order.
        pivots = [];
        continue;
      }
      if (trough) addPivot({ index: j, peak: false, value: lower(j) });
      if (!peak) continue;
      addPivot({ index: j, peak: true, value: upper(j) });
      if (
        pivots.length < 5 ||
        pivots[4]!.index !== j ||
        pivots[4]!.value !== upper(j)
      )
        continue;

      const [l, a, h, b, r] = pivots as [Pivot, Pivot, Pivot, Pivot, Pivot];
      if (!(h.value > l.value && h.value > r.value)) continue;
      const line = (k: number): number =>
        a.value + ((b.value - a.value) * (k - a.index)) / (b.index - a.index);
      const height = h.value - line(h.index);
      if (height <= 0 || l.value <= line(l.index) || r.value <= line(r.index))
        continue;
      const headPrice = sign * h.value;
      if ((height / headPrice) * 100 < 1) continue;
      if (Math.abs(b.value - a.value) > height * 0.5) continue;
      const leftPrice = sign * l.value;
      const rightPrice = sign * r.value;
      const difference =
        (Math.abs(leftPrice - rightPrice) / ((leftPrice + rightPrice) / 2)) *
        100;
      if (difference > o.shoulderTolerance) continue;
      let valid = true;
      for (let k = l.index + 1; k <= r.index; k++) {
        if (upper(k) > h.value || close(k) < line(k)) {
          valid = false;
          break;
        }
      }
      if (!valid) continue;
      if (states.some((s) => s.h.index === h.index && !finished(s.z))) continue;
      const leftVolume = volume(l.index);
      const z: TrackedPattern = {
        id: tracked.length + 1,
        pattern:
          sign === 1 ? "head-and-shoulders" : "inverse-head-and-shoulders",
        direction,
        kind: "awaiting-breakout",
        leftShoulder: point(l.index, l.value),
        firstNeckPoint: point(a.index, a.value),
        head: point(h.index, h.value),
        secondNeckPoint: point(b.index, b.value),
        rightShoulder: point(r.index, r.value),
        shoulderDifferencePercent: difference,
        rightToLeftShoulderVolume:
          leftVolume > 0 ? volume(r.index) / leftVolume : null,
        neckline: actual(line(r.index)),
        measuredMove: actual(line(r.index) - height),
        originTime: iso(candles[l.index]!.timestamp),
        confirmedAt: closeTime(i),
        breakoutAt: null,
        retestAt: null,
        measuredMoveAt: null,
        invalidatedAt: null,
      };
      tracked.push(z);
      emit("head-and-shoulders-detected", i, z, z.neckline);
      const s: State = {
        z,
        l,
        a,
        h,
        b,
        r,
        line,
        height,
        next: r.index + 1,
        start: l.index,
      };
      states.push(s);
      advance(s, i, i);
    }
  }

  const patterns = tracked.map((z) => {
    const c = candles[last]!.close;
    return {
      ...z,
      distancePercent: z.neckline === null ? 0 : ((z.neckline - c) / c) * 100,
    };
  });
  // Retain active patterns; finished patterns remain available in patterns.
  const active = patterns
    .filter(
      (z) =>
        z.kind === "awaiting-breakout" ||
        z.kind === "neckline-broken" ||
        z.kind === "neckline-retested",
    )
    .sort((a, b) => b.id - a.id);
  events.sort(
    (a, b) =>
      Date.parse(a.time) - Date.parse(b.time) || a.patternId - b.patternId,
  );
  return {
    candles,
    patterns,
    events,
    latestInverse: active.find((z) => z.direction === "bullish") ?? null,
    latestHeadAndShoulders:
      active.find((z) => z.direction === "bearish") ?? null,
  };
}

interface Config extends HeadAndShouldersOptions {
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
  "shoulderTolerance",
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
  const rawShoulderTolerance = input.shoulderTolerance ?? "3";
  const shoulderTolerance = Number(rawShoulderTolerance);
  if (
    !/^(?:[0-9]+(?:[.][0-9]+)?|[.][0-9]+)$/.test(rawShoulderTolerance) ||
    !Number.isFinite(shoulderTolerance) ||
    shoulderTolerance < 0 ||
    shoulderTolerance > 20
  )
    throw new Error("--shoulderTolerance must be a percentage from 0 to 20");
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
  return { asset, exchanges, interval, count, shoulderTolerance, end };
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
    patterns: ReturnType<typeof calculateHeadAndShoulders>["patterns"];
    events: HeadAndShouldersEvent[];
    latestInverse:
      | ReturnType<typeof calculateHeadAndShoulders>["latestInverse"]
      | null;
    latestHeadAndShoulders:
      | ReturnType<typeof calculateHeadAndShoulders>["latestHeadAndShoulders"]
      | null;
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
          patterns: [],
          events: [],
          latestInverse: null,
          latestHeadAndShoulders: null,
        });
        try {
          const a = calculateHeadAndShoulders(d.candles, c);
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
            patterns: a.patterns,
            events: a.events,
            latestInverse: stale || error ? null : a.latestInverse,
            latestHeadAndShoulders:
              stale || error ? null : a.latestHeadAndShoulders,
          };
        } catch (error) {
          results[index] = unavailable(errorMessage(error));
        }
      }
    }),
  );

  // Group the latest active patterns of each direction when their necklines are within 1%.
  const candidates = results
    .filter((r) => !r.stale && !r.error)
    .flatMap((r) =>
      [r.latestInverse, r.latestHeadAndShoulders]
        .filter(
          (z): z is NonNullable<typeof z> => z !== null && z.neckline !== null,
        )
        .map((z) => ({
          exchange: r.exchange,
          direction: z.direction,
          price: z.neckline!,
          low: z.neckline!,
          high: z.neckline!,
        })),
    )
    .sort((a, b) => a.price - b.price);

  const clusters: (typeof candidates)[] = [];
  for (const candidate of candidates) {
    const cluster = clusters.find(
      (items) =>
        items[0]!.direction === candidate.direction &&
        candidate.price - items[0]!.price <= items[0]!.price * 0.01 &&
        !items.some((x) => x.exchange === candidate.exchange),
    );
    if (cluster) cluster.push(candidate);
    else clusters.push([candidate]);
  }

  const sharedNecklineGroups = clusters
    .filter((cluster) => cluster.length >= 2)
    .map((cluster) => {
      const low = Math.min(...cluster.map((x) => x.price));
      const high = Math.max(...cluster.map((x) => x.price));
      return {
        direction: cluster[0]!.direction,
        price: (low + high) / 2,
        low,
        high,
        exchanges: cluster.map((x) => x.exchange),
      };
    })
    .sort(
      (a, b) => b.exchanges.length - a.exchanges.length || b.price - a.price,
    );

  return {
    asset: c.asset,
    interval: c.interval,
    start: iso(start),
    end: iso(c.end),
    shoulderTolerance: c.shoulderTolerance,
    results,
    sharedNecklineGroups,
  };
}
type Report = Awaited<ReturnType<typeof collect>>;
type Result = Report["results"][number];
type Pattern = Result["patterns"][number];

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

function zoneText(z: Pattern | null): string {
  return z
    ? (z.neckline === null ? "none" : fmt(z.neckline)) + " (" + z.kind + ")"
    : "none";
}

function csv(report: Report): string {
  const header = [
    "exchange",
    "market",
    "symbol",
    "pattern_id",
    "pattern",
    "direction",
    "status",
    "left_shoulder_time",
    "left_shoulder",
    "first_neck_time",
    "first_neck",
    "head_time",
    "head",
    "second_neck_time",
    "second_neck",
    "right_shoulder_time",
    "right_shoulder",
    "shoulder_difference_percent",
    "right_to_left_shoulder_volume",
    "neckline",
    "measured_move",
    "confirmed_at",
    "breakout_at",
    "retest_at",
    "measured_move_at",
    "invalidated_at",
    "distance_percent",
    "stale",
    "error",
  ];
  const rows: (string | number | boolean | null)[][] = [header];
  for (const r of report.results) {
    if (r.patterns.length === 0) {
      const row: (string | number | boolean | null)[] = Array(
        header.length,
      ).fill(null);
      row[0] = r.exchange;
      row[1] = r.market;
      row[2] = r.symbol;
      row[row.length - 2] = r.stale;
      row[row.length - 1] = r.error ?? null;
      rows.push(row);
    }
    for (const z of r.patterns) {
      rows.push([
        r.exchange,
        r.market,
        r.symbol,
        z.id,
        z.pattern,
        z.direction,
        z.kind,
        z.leftShoulder.time,
        z.leftShoulder.price,
        z.firstNeckPoint.time,
        z.firstNeckPoint.price,
        z.head.time,
        z.head.price,
        z.secondNeckPoint.time,
        z.secondNeckPoint.price,
        z.rightShoulder.time,
        z.rightShoulder.price,
        z.shoulderDifferencePercent,
        z.rightToLeftShoulderVolume,
        z.neckline,
        z.measuredMove,
        z.confirmedAt,
        z.breakoutAt,
        z.retestAt,
        z.measuredMoveAt,
        z.invalidatedAt,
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
          .map(
            (value) =>
              '"' +
              (value === null ? "" : String(value)).replace(/"/g, '""') +
              '"',
          )
          .join(","),
      )
      .join(String.fromCharCode(10)) + String.fromCharCode(10)
  );
}

function nearbyZones(r: Result, limit = 6): Pattern[] {
  const priority: Record<PatternStatus, number> = {
    "awaiting-breakout": 0,
    "neckline-broken": 0,
    "neckline-retested": 0,
    "measured-move-reached": 1,
    invalidated: 2,
    expired: 2,
  };
  return [...r.patterns]
    .filter((z) => z.neckline !== null)
    .sort((a, b) => priority[a.kind] - priority[b.kind] || b.id - a.id)
    .slice(0, Math.min(limit, 4));
}

function svg(report: Report, r: Result): string {
  const width = 1080;
  const height = 600;
  const left = 85;
  const right = 245;
  const top = 75;
  const bottom = 55;
  const title = escapeHtml(
    report.asset + " head and shoulders: " + r.exchange + " " + report.interval,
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
  const chartPatterns = nearbyZones(r, 4);
  const projected = chartPatterns
    .flatMap((z) => [z.neckline, z.measuredMove])
    .filter((v): v is number => v !== null);
  let min = Math.min(...cs.map((c) => c.low), ...projected);
  let max = Math.max(...cs.map((c) => c.high), ...projected);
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
    '<text x="20" y="52">Closed candles only. Red: head and shoulders. Green: inverse head and shoulders. Dashed lines: neckline and measured move.</text>',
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
  const selected = chartPatterns;
  const colour = (z: Pattern): string =>
    z.direction === "bullish" ? "#15803d" : "#b91c1c";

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
  const finishTime = (z: Pattern): number => {
    const values = [z.measuredMoveAt, z.invalidatedAt].filter(
      (v): v is string => v !== null,
    );
    return values.length
      ? Date.parse(values[0]!) - INTERVAL_MS[report.interval]
      : cs[cs.length - 1]!.timestamp;
  };
  for (const z of selected) {
    const points = [
      z.leftShoulder,
      z.firstNeckPoint,
      z.head,
      z.secondNeckPoint,
      z.rightShoulder,
    ];
    parts.push(
      '<polyline points="' +
        points.map((p) => x(Date.parse(p.time)) + "," + y(p.price)).join(" ") +
        '" fill="none" stroke="' +
        colour(z) +
        '" stroke-width="2"/>',
    );
    for (const [p, label] of [
      [z.leftShoulder, "LS"],
      [z.head, "H"],
      [z.rightShoulder, "RS"],
    ] as const) {
      parts.push(
        '<text x="' +
          x(Date.parse(p.time)) +
          '" y="' +
          (y(p.price) + (z.direction === "bearish" ? -6 : 14)) +
          '" text-anchor="middle" fill="' +
          colour(z) +
          '" font-weight="bold">' +
          label +
          "</text>",
      );
    }
    const a = Date.parse(z.firstNeckPoint.time);
    const b = Date.parse(z.secondNeckPoint.time);
    const e = finishTime(z);
    const endPrice =
      z.firstNeckPoint.price +
      (z.secondNeckPoint.price - z.firstNeckPoint.price) * ((e - a) / (b - a));
    parts.push(
      '<line x1="' +
        x(a) +
        '" y1="' +
        y(z.firstNeckPoint.price) +
        '" x2="' +
        x(e) +
        '" y2="' +
        y(endPrice) +
        '" stroke="' +
        colour(z) +
        '" stroke-dasharray="5 4"/>',
    );
    if (z.measuredMove !== null) {
      parts.push(
        '<line x1="' +
          x(Date.parse(z.rightShoulder.time)) +
          '" y1="' +
          y(z.measuredMove) +
          '" x2="' +
          x(e) +
          '" y2="' +
          y(z.measuredMove) +
          '" stroke="' +
          colour(z) +
          '" stroke-dasharray="2 4"/>',
      );
    }
  }
  selected.forEach((z, i) => {
    const at = top + 20 + i * 72;
    parts.push(
      '<text x="' +
        (width - right + 12) +
        '" y="' +
        at +
        '" fill="' +
        colour(z) +
        '">' +
        (z.direction === "bearish"
          ? "Head and shoulders"
          : "Inverse head and shoulders") +
        "</text>" +
        '<text x="' +
        (width - right + 12) +
        '" y="' +
        (at + 17) +
        '" fill="' +
        colour(z) +
        '">Neckline: ' +
        (z.neckline === null ? "none" : fmt(z.neckline)) +
        "</text>" +
        '<text x="' +
        (width - right + 12) +
        '" y="' +
        (at + 34) +
        '" fill="' +
        colour(z) +
        '">' +
        escapeHtml(z.kind) +
        "</text>",
    );
  });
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
        escapeHtml(zoneText(r.latestInverse)) +
        "</td><td>" +
        escapeHtml(zoneText(r.latestHeadAndShoulders)) +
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

  const shared = report.sharedNecklineGroups.length
    ? "<h2>Similar head and shoulders necklines across exchanges</h2><ul>" +
      report.sharedNecklineGroups
        .slice(0, 10)
        .map(
          (z) =>
            "<li>" +
            z.direction +
            " " +
            fmt(z.low) +
            " to " +
            fmt(z.high) +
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
    " head and shoulders</title><style>body{font-family:Arial,sans-serif;margin:24px;color:#1f2937}table{border-collapse:collapse;width:100%}td,th{border:1px solid #d1d5db;padding:8px;text-align:left}svg{max-width:100%;height:auto}.scroll{overflow-x:auto}</style></head><body><h1>" +
    escapeHtml(report.asset) +
    ' head and shoulders</h1><div class="scroll"><table><thead><tr><th>Exchange</th><th>Close</th><th>Latest inverse head and shoulders</th><th>Latest head and shoulders</th><th>Latest event</th><th>Data</th></tr></thead><tbody>' +
    rows +
    "</tbody></table></div>" +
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
    headAndShoulders: zoneText(r.latestHeadAndShoulders),
    inverse: zoneText(r.latestInverse),
    patterns: r.patterns.length,
    broken: r.patterns.filter((z) => z.breakoutAt !== null).length,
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
      "Usage: node crypto-head-and-shoulders-api.mts [watch|serve] [options]\n" +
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
        if (
          url.pathname !== "/" &&
          url.pathname !== "/api/head-and-shoulders"
        ) {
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
    if (report.sharedNecklineGroups.length)
      console.table(
        report.sharedNecklineGroups.slice(0, 10).map((z) => ({
          direction: z.direction,
          low: fmt(z.low),
          high: fmt(z.high),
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
