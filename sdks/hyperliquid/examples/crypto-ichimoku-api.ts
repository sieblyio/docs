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

interface IchimokuSettings {
  conversion: number;
  base: number;
  span: number;
  displacement: number;
}

type Position = "above" | "inside" | "below";
type Colour = "rising" | "falling" | "equal";
type EventType =
  | "tk-cross-up"
  | "tk-cross-down"
  | "cloud-entry"
  | "cloud-exit-up"
  | "cloud-exit-down"
  | "cloud-twist";

interface CloudPoint {
  timestamp: number;
  spanA: number | null;
  spanB: number | null;
  top: number | null;
  bottom: number | null;
  thicknessPercent: number | null;
  colour: Colour | null;
}

interface IchimokuPoint extends Candle, CloudPoint {
  conversion: number | null;
  base: number | null;
  lagging: number | null;
  laggingSourceTime: number | null;
  previousClose: number | null;
  position: Position | null;
  distancePercent: number | null;
  projected: boolean;
}

interface IchimokuEvent {
  type: EventType;
  timestamp: number;
  closedAt: string;
  close: number;
  position: Position | null;
  forwardCloudTime?: string;
}

function cloud(
  timestamp: number,
  spanA: number | null,
  spanB: number | null,
): CloudPoint {
  if (spanA === null || spanB === null)
    return {
      timestamp,
      spanA,
      spanB,
      top: null,
      bottom: null,
      thicknessPercent: null,
      colour: null,
    };
  const top = Math.max(spanA, spanB);
  const bottom = Math.min(spanA, spanB);
  const middle = (top + bottom) / 2;
  return {
    timestamp,
    spanA,
    spanB,
    top,
    bottom,
    thicknessPercent: middle === 0 ? 0 : ((top - bottom) / middle) * 100,
    colour: spanA > spanB ? "rising" : spanA < spanB ? "falling" : "equal",
  };
}

export function calculateIchimoku(
  candles: Candle[],
  settings: IchimokuSettings,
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
  const points: IchimokuPoint[] = [];
  const events: IchimokuEvent[] = [];
  let forward: CloudPoint[] = [];
  const d = settings.displacement;

  for (const segment of segments) {
    const first = segment[0]!;
    const step = INTERVAL_MS[first.interval];
    const midpoint = (i: number, period: number): number | null => {
      if (i + 1 < period) return null;
      let high = -Infinity;
      let low = Infinity;
      for (let j = i - period + 1; j <= i; j++) {
        high = Math.max(high, segment[j]!.high);
        low = Math.min(low, segment[j]!.low);
      }
      return (high + low) / 2;
    };
    const conversions = segment.map((_, i) => midpoint(i, settings.conversion));
    const bases = segment.map((_, i) => midpoint(i, settings.base));
    const a = segment.map((_, i) => {
      const conversion = conversions[i];
      const base = bases[i];
      return conversion != null && base != null
        ? (conversion + base) / 2
        : null;
    });
    const b = segment.map((_, i) => midpoint(i, settings.span));
    const projectedCloud = (i: number): CloudPoint =>
      cloud(
        first.timestamp + i * step,
        i >= d ? a[i - d] ?? null : null,
        i >= d ? b[i - d] ?? null : null,
      );

    let lineSign = 0;
    let cloudSign = 0;
    segment.forEach((c, i) => {
      const current = projectedCloud(i);
      let position: Position | null = null;
      let distancePercent: number | null = null;
      if (current.top !== null && current.bottom !== null) {
        position =
          c.close > current.top
            ? "above"
            : c.close < current.bottom
              ? "below"
              : "inside";
        distancePercent =
          position === "above"
            ? ((c.close - current.top) / c.close) * 100
            : position === "below"
              ? ((c.close - current.bottom) / c.close) * 100
              : 0;
      }
      const conversion = conversions[i] ?? null;
      const base = bases[i] ?? null;
      const laggingSource = segment[i + d];
      const point: IchimokuPoint = {
        ...c,
        ...current,
        conversion,
        base,
        lagging: laggingSource?.close ?? null,
        laggingSourceTime: laggingSource?.timestamp ?? null,
        previousClose: segment[i - d]?.close ?? null,
        position,
        distancePercent,
        projected: false,
      };
      const previous = i > 0 ? points.at(-1) : undefined;
      const emit = (type: EventType) =>
        events.push({
          type,
          timestamp: c.timestamp,
          closedAt: iso(c.timestamp + step),
          close: c.close,
          position,
        });

      if (conversion !== null && base !== null) {
        const sign = Math.sign(conversion - base);
        if (sign !== 0) {
          if (lineSign !== 0 && sign !== lineSign)
            emit(sign > 0 ? "tk-cross-up" : "tk-cross-down");
          lineSign = sign;
        }
      }
      if (
        previous?.position != null &&
        position !== null &&
        previous.position !== position
      ) {
        emit(
          position === "inside"
            ? "cloud-entry"
            : position === "above"
              ? "cloud-exit-up"
              : "cloud-exit-down",
        );
      }
      const newA = a[i];
      const newB = b[i];
      if (newA != null && newB != null) {
        const sign = Math.sign(newA - newB);
        if (sign !== 0) {
          if (cloudSign !== 0 && sign !== cloudSign) {
            emit("cloud-twist");
            events.at(-1)!.forwardCloudTime = iso(c.timestamp + d * step);
          }
          cloudSign = sign;
        }
      }
      points.push(point);
    });

    forward = [];
    for (let i = segment.length; i < segment.length + d; i++)
      forward.push(projectedCloud(i));
  }
  return { points, events, forward };
}

const inputKeys = [
  "asset",
  "exchanges",
  "interval",
  "count",
  "conversion",
  "base",
  "span",
  "displacement",
  "position",
  "end",
] as const;
type Input = Partial<Record<(typeof inputKeys)[number], string>>;

function list(value: string): string[] {
  return [...new Set(value.split(",").map((v) => v.trim()))];
}

function numeric(name: string, value: string, min: number, max: number) {
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < min || n > max)
    throw new Error(
      "--" + name + " must be an integer from " + min + " to " + max,
    );
  return n;
}

function isPosition(value: string): value is Position {
  return ["above", "inside", "below"].includes(value);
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
  const settings: IchimokuSettings = {
    conversion: numeric("conversion", input.conversion ?? "9", 2, 200),
    base: numeric("base", input.base ?? "26", 2, 200),
    span: numeric("span", input.span ?? "52", 2, 300),
    displacement: numeric("displacement", input.displacement ?? "26", 1, 200),
  };
  const required =
    Math.max(settings.conversion, settings.base, settings.span) +
    settings.displacement;
  const count = numeric("count", input.count ?? "180", 3, 1000);
  if (count < required)
    throw new Error(
      "--count must be at least " +
        required +
        " (the longest period plus --displacement)",
    );
  const positions =
    input.position === undefined
      ? []
      : list(input.position.toLowerCase()).map((p) => {
          if (!isPosition(p))
            throw new Error("--position must be above, inside or below");
          return p;
        });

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
  return { assets, exchanges, intervals, settings, count, positions, windows };
}
type Config = ReturnType<typeof parseConfig>;

interface ForwardTwist {
  timestamp: number;
  from: "rising" | "falling";
  to: "rising" | "falling";
}

interface IchimokuResult {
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
  latest: IchimokuPoint | null;
  latestLaggingPosition:
    | "above-previous-close"
    | "below-previous-close"
    | "equal"
    | null;
  points: IchimokuPoint[];
  forward: CloudPoint[];
  forwardTwists: ForwardTwist[];
  events: IchimokuEvent[];
}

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

function twists(points: CloudPoint[]): ForwardTwist[] {
  const result: ForwardTwist[] = [];
  let previous: "rising" | "falling" | null = null;
  for (const p of points) {
    if (p.colour === null) {
      previous = null;
    } else if (p.colour !== "equal") {
      if (previous !== null && previous !== p.colour)
        result.push({ timestamp: p.timestamp, from: previous, to: p.colour });
      previous = p.colour;
    }
  }
  return result;
}

export function analyse(s: Source, c: Config): IchimokuResult {
  const calculated = calculateIchimoku(s.candles, c.settings);
  const last = calculated.points.at(-1);
  const step = INTERVAL_MS[s.interval];
  const stale = last?.timestamp !== s.end - step;
  const error =
    s.sourceError ??
    (!last
      ? "No candles returned"
      : stale
        ? "The latest closed candle is missing"
        : last.position === null ||
            last.conversion === null ||
            last.base === null
          ? "Not enough consecutive closed candles to calculate Ichimoku"
          : undefined);
  const latest = !error && last ? last : null;
  const forward = latest ? calculated.forward : [];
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
    latest,
    latestLaggingPosition:
      latest && latest.previousClose !== null
        ? latest.close > latest.previousClose
          ? "above-previous-close"
          : latest.close < latest.previousClose
            ? "below-previous-close"
            : "equal"
        : null,
    points: calculated.points,
    forward,
    forwardTwists: latest ? twists([latest, ...forward]) : [],
    events: calculated.events,
  };
}

function makeReport(sources: Source[], c: Config) {
  const results = sources.map((s) => analyse(s, c));
  const matches = results
    .filter(
      (r) =>
        r.latest &&
        (c.positions.length === 0 ||
          (r.latest.position !== null &&
            c.positions.includes(r.latest.position))),
    )
    .map((r) => marketName(r));
  const alignments = c.assets.flatMap((asset) =>
    c.exchanges.map((exchange) => {
      const group = results.filter(
        (r) => r.exchange === exchange && r.asset === asset,
      );
      const available = group.filter((r) => r.latest);
      const positions = new Set(available.map((r) => r.latest!.position));
      return {
        exchange,
        asset,
        available: available.length,
        requested: c.intervals.length,
        alignment:
          available.length !== c.intervals.length
            ? "incomplete"
            : positions.size === 1
              ? [...positions][0]!
              : "mixed",
      };
    }),
  );
  return {
    kind: "crypto-ichimoku-api" as const,
    settings: c.settings,
    count: c.count,
    positions: c.positions,
    results,
    matches,
    alignments,
  };
}
type Report = ReturnType<typeof makeReport>;

function marketName(
  r: Pick<IchimokuResult, "exchange" | "asset" | "interval">,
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
  const allowed = ["conversion", "base", "span", "displacement", "position"];
  for (const key of Object.keys(input))
    if (!allowed.includes(key))
      throw new Error(
        "--" + key + " cannot change a saved report's data range",
      );
  const saved: unknown = JSON.parse(await readFile(file, "utf8"));
  if (
    !isRecord(saved) ||
    saved.kind !== "crypto-ichimoku-api" ||
    !isRecord(saved.settings) ||
    !Array.isArray(saved.results) ||
    saved.results.length === 0 ||
    saved.results.length > 50 ||
    !Array.isArray(saved.positions)
  )
    throw new Error("Expected a JSON report saved by crypto-ichimoku-api");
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
  for (const key of ["conversion", "base", "span", "displacement"] as const)
    restored[key] = String(saved.settings[key]);
  if (saved.positions.length > 0)
    restored.position = saved.positions.map(String).join(",");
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

function visible(report: Report, includeErrors = true): IchimokuResult[] {
  return report.results.filter(
    (r) =>
      report.matches.includes(marketName(r)) ||
      (includeErrors && r.latest === null),
  );
}

const headers = [
  "Market",
  "Close",
  "Conversion",
  "Base",
  "Cloud bottom",
  "Cloud top",
  "Position",
  "Forward cloud",
];

function row(r: IchimokuResult): string[] {
  const p = r.latest;
  return [
    marketName(r),
    fmt(p?.close),
    fmt(p?.conversion),
    fmt(p?.base),
    fmt(p?.bottom),
    fmt(p?.top),
    p?.position ?? r.error ?? "Unavailable",
    r.forward.at(-1)?.colour ?? "-",
  ];
}

function csv(report: Report): string {
  const columns = [
    "exchange",
    "asset",
    "market",
    "symbol",
    "interval",
    "timestamp",
    "projected",
    "open",
    "high",
    "low",
    "close",
    "volume",
    "conversion",
    "base",
    "spanA",
    "spanB",
    "cloudTop",
    "cloudBottom",
    "cloudThicknessPercent",
    "cloudColour",
    "position",
    "distancePercent",
    "lagging",
    "laggingSourceTime",
    "events",
    "error",
  ];
  const lines: unknown[][] = [columns];
  for (const r of report.results) {
    const prefix = [r.exchange, r.asset, r.market, r.symbol, r.interval];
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
        false,
        p.open,
        p.high,
        p.low,
        p.close,
        p.volume,
        p.conversion,
        p.base,
        p.spanA,
        p.spanB,
        p.top,
        p.bottom,
        p.thicknessPercent,
        p.colour,
        p.position,
        p.distancePercent,
        p.lagging,
        p.laggingSourceTime === null ? null : iso(p.laggingSourceTime),
        (events.get(p.timestamp) ?? []).join("|"),
        r.error ?? "",
      ]);
    }
    for (const p of r.forward) {
      const values: Record<string, unknown> = {
        exchange: r.exchange,
        asset: r.asset,
        market: r.market,
        symbol: r.symbol,
        interval: r.interval,
        timestamp: iso(p.timestamp),
        projected: true,
        spanA: p.spanA,
        spanB: p.spanB,
        cloudTop: p.top,
        cloudBottom: p.bottom,
        cloudThicknessPercent: p.thicknessPercent,
        cloudColour: p.colour,
      };
      lines.push(columns.map((key) => values[key] ?? null));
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

const colours = {
  conversion: "#2563eb",
  base: "#b45309",
  a: "#15803d",
  b: "#dc2626",
  lagging: "#7c3aed",
};

function svg(r: IchimokuResult): string {
  const width = 1100;
  const height = 560;
  const left = 85;
  const right = 25;
  const top = 90;
  const bottom = 490;
  const title = marketName(r) + (r.symbol ? " (" + r.symbol + ")" : "");
  const values: number[] = [];
  for (const p of r.points) {
    values.push(p.high, p.low);
    for (const v of [p.conversion, p.base, p.spanA, p.spanB, p.lagging])
      if (v !== null) values.push(v);
  }
  for (const p of r.forward)
    for (const v of [p.spanA, p.spanB]) if (v !== null) values.push(v);
  if (values.length === 0)
    return (
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1100 120" role="img"><text x="20" y="60">' +
      esc(title + ": " + (r.error ?? "No candles")) +
      "</text></svg>"
    );

  let min = Math.min(...values);
  let max = Math.max(...values);
  const padding = (max - min) * 0.06 || Math.max(max * 0.01, 1e-12);
  min = Math.max(0, min - padding);
  max += padding;
  const step = INTERVAL_MS[r.interval];
  const lastTime = r.forward.at(-1)?.timestamp ?? r.end - step;
  const count = Math.max(1, (lastTime - r.start) / step);
  const x = (t: number) =>
    left + ((t - r.start) / step / count) * (width - left - right);
  const y = (v: number) => bottom - ((v - min) / (max - min)) * (bottom - top);
  const n = (v: number) => v.toFixed(2);
  const parts: string[] = [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' +
      width +
      " " +
      height +
      '" role="img" aria-label="' +
      esc("Ichimoku cloud for " + title) +
      '">',
    '<rect width="1100" height="560" fill="#ffffff"/>',
    '<text x="85" y="30" font-family="sans-serif" font-size="21" font-weight="600" fill="#111827">' +
      esc(title + ": Ichimoku cloud") +
      "</text>",
  ];
  const legend: [string, string][] = [
    ["Conversion line", colours.conversion],
    ["Base line", colours.base],
    ["Leading span A", colours.a],
    ["Leading span B", colours.b],
    ["Lagging span", colours.lagging],
  ];
  legend.forEach(([label, colour], i) => {
    const lx = left + i * 185;
    parts.push(
      '<line x1="' +
        lx +
        '" y1="55" x2="' +
        (lx + 22) +
        '" y2="55" stroke="' +
        colour +
        '" stroke-width="3"/>',
      '<text x="' +
        (lx + 29) +
        '" y="59" font-family="sans-serif" font-size="13" fill="#374151">' +
        label +
        "</text>",
    );
  });

  if (r.forward.length > 0) {
    const boundary = x(r.end - step / 2);
    parts.push(
      '<rect x="' +
        n(boundary) +
        '" y="' +
        top +
        '" width="' +
        n(Math.max(0, width - right - boundary)) +
        '" height="' +
        (bottom - top) +
        '" fill="#f3f4f6"/>',
      '<line x1="' +
        n(boundary) +
        '" y1="' +
        top +
        '" x2="' +
        n(boundary) +
        '" y2="' +
        bottom +
        '" stroke="#9ca3af" stroke-dasharray="4 4"/>',
      '<text x="' +
        n(boundary + 8) +
        '" y="' +
        (top + 18) +
        '" font-family="sans-serif" font-size="13" fill="#4b5563">Forward cloud</text>',
    );
  }
  for (let i = 0; i <= 5; i++) {
    const value = min + ((max - min) * i) / 5;
    const yy = y(value);
    parts.push(
      '<line x1="' +
        left +
        '" y1="' +
        n(yy) +
        '" x2="' +
        (width - right) +
        '" y2="' +
        n(yy) +
        '" stroke="#e5e7eb"/>',
      '<text x="' +
        (left - 8) +
        '" y="' +
        n(yy + 4) +
        '" text-anchor="end" font-family="sans-serif" font-size="12" fill="#4b5563">' +
        esc(fmt(value)) +
        "</text>",
    );
  }

  const clouds: CloudPoint[] = [...r.points, ...r.forward];
  for (let i = 1; i < clouds.length; i++) {
    const p = clouds[i - 1]!;
    const q = clouds[i]!;
    if (
      q.timestamp - p.timestamp !== step ||
      p.spanA === null ||
      p.spanB === null ||
      q.spanA === null ||
      q.spanB === null
    )
      continue;
    const fill = (
      x1: number,
      a1: number,
      b1: number,
      x2: number,
      a2: number,
      b2: number,
      colour: string,
    ) => {
      const coords = [
        [x1, y(a1)],
        [x2, y(a2)],
        [x2, y(b2)],
        [x1, y(b1)],
      ];
      parts.push(
        '<polygon points="' +
          coords.map(([xx, yy]) => n(xx!) + "," + n(yy!)).join(" ") +
          '" fill="' +
          colour +
          '" fill-opacity="0.18"/>',
      );
    };
    const d1 = p.spanA - p.spanB;
    const d2 = q.spanA - q.spanB;
    const x1 = x(p.timestamp);
    const x2 = x(q.timestamp);
    if (d1 * d2 < 0) {
      const ratio = d1 / (d1 - d2);
      const xi = x1 + (x2 - x1) * ratio;
      const vi = p.spanA + (q.spanA - p.spanA) * ratio;
      fill(x1, p.spanA, p.spanB, xi, vi, vi, d1 > 0 ? colours.a : colours.b);
      fill(xi, vi, vi, x2, q.spanA, q.spanB, d2 > 0 ? colours.a : colours.b);
    } else {
      fill(
        x1,
        p.spanA,
        p.spanB,
        x2,
        q.spanA,
        q.spanB,
        d1 + d2 >= 0 ? colours.a : colours.b,
      );
    }
  }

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
        '" stroke-opacity="0.6"/>',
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
        '" stroke-opacity="0.7"/>',
    );
  }

  function line<T extends { timestamp: number }>(
    data: T[],
    value: (p: T) => number | null,
    colour: string,
    widthPx = 1.8,
    dashed = false,
  ) {
    let path = "";
    let previous: T | undefined;
    for (const p of data) {
      const v = value(p);
      if (v === null) {
        previous = undefined;
        continue;
      }
      const connect =
        previous !== undefined && p.timestamp - previous.timestamp === step;
      path += (connect ? " L " : " M ") + n(x(p.timestamp)) + " " + n(y(v));
      previous = p;
    }
    parts.push(
      '<path d="' +
        path +
        '" fill="none" stroke="' +
        colour +
        '" stroke-width="' +
        widthPx +
        '"' +
        (dashed ? ' stroke-dasharray="5 3"' : "") +
        "/>",
    );
  }
  line(clouds, (p) => p.spanA, colours.a);
  line(clouds, (p) => p.spanB, colours.b);
  line(r.points, (p) => p.conversion, colours.conversion);
  line(r.points, (p) => p.base, colours.base);
  line(r.points, (p) => p.lagging, colours.lagging, 1.5, true);

  for (let i = 0; i <= 4; i++) {
    const t = r.start + Math.round((count * i) / 4) * step;
    const label = r.interval === "1d" ? iso(t).slice(0, 10) : timeLabel(t);
    parts.push(
      '<text x="' +
        n(x(t)) +
        '" y="515" text-anchor="' +
        (i === 0 ? "start" : i === 4 ? "end" : "middle") +
        '" font-family="sans-serif" font-size="12" fill="#4b5563">' +
        label +
        "</text>",
    );
  }
  parts.push(
    '<text x="85" y="542" font-family="sans-serif" font-size="12" fill="#4b5563">' +
      esc(
        "Times are UTC. " +
          (r.error
            ? "Unavailable: " + r.error
            : "Calculated from closed candles."),
      ) +
      "</text></svg>",
  );
  return parts.join("");
}

function selectChart(report: Report, chart?: string): IchimokuResult {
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
  if (format === "svg") return svg(selectChart(report, chart)) + "\n";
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
      .map((r) => svg(r))
      .join("");
    const s = report.settings;
    return (
      '<!doctype html><html lang="en-GB"><head><meta charset="utf-8">' +
      '<meta name="viewport" content="width=device-width,initial-scale=1">' +
      "<title>Crypto Ichimoku cloud</title><style>" +
      "body{font-family:sans-serif;margin:24px;color:#111827}" +
      "table{border-collapse:collapse;width:100%;font-size:14px}" +
      "th,td{padding:8px;border-bottom:1px solid #e5e7eb;text-align:left}" +
      "svg{display:block;width:100%;height:auto;margin:24px 0}" +
      ".scroll{overflow-x:auto}</style></head><body><h1>Crypto Ichimoku cloud</h1>" +
      "<p>Settings: conversion " +
      s.conversion +
      ", base " +
      s.base +
      ", span " +
      s.span +
      ", displacement " +
      s.displacement +
      '.</p><div class="scroll">' +
      table +
      "</div>" +
      (shown.length === 0
        ? "<p>No markets match the selected position.</p>"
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
    (shown.length === 0 ? "No markets match the selected position.\n" : "")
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
      "Usage: node crypto-ichimoku-api.mts [watch|serve] [options]\nOptions: " +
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
                forwardTwists: r.forwardTwists,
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
                forwardTwists: r.forwardTwists,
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
        if (url.pathname !== "/" && url.pathname !== "/api/ichimoku") {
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
      console.error("Ichimoku dashboard: http://127.0.0.1:" + port);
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
