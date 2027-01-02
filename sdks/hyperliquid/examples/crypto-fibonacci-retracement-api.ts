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
type Direction = "auto" | "up" | "down";
type Trend = "up" | "down";
const RETRACEMENTS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
const EXTENSIONS = [1.272, 1.414, 1.618, 2, 2.618];

interface Config {
  asset: string;
  exchanges: Exchange[];
  interval: Interval;
  count: number;
  pivot: number;
  direction: Direction;
  from?: number;
  to?: number;
  end?: number;
  formats: string[];
}

const iso = (time: number): string => new Date(time).toISOString();

interface Level {
  kind: "retracement" | "extension";
  ratio: number;
  price: number;
  distancePercent: number;
}

interface Pivot {
  index: number;
  type: "high" | "low";
  price: number;
  timestamp: number;
  confirmedAt: number;
}

function findPivots(candles: Candle[], width: number, step: number): Pivot[] {
  const pivots: Pivot[] = [];
  for (let i = width; i < candles.length - width; i++) {
    const c = candles[i];
    if (!c) continue;
    let high = true;
    let low = true;
    for (let j = i - width; j <= i + width; j++) {
      if (j === i) continue;
      const other = candles[j];
      if (!other) continue;
      if (other.timestamp !== c.timestamp + (j - i) * step) {
        high = false;
        low = false;
        break;
      }
      // Ties favour the earlier candle.
      if (j < i) {
        if (other.high >= c.high) high = false;
        if (other.low <= c.low) low = false;
      } else {
        if (other.high > c.high) high = false;
        if (other.low < c.low) low = false;
      }
    }
    const confirmedAt = c.timestamp + (width + 1) * step;
    if (high)
      pivots.push({
        index: i,
        type: "high",
        price: c.high,
        timestamp: c.timestamp,
        confirmedAt,
      });
    if (low)
      pivots.push({
        index: i,
        type: "low",
        price: c.low,
        timestamp: c.timestamp,
        confirmedAt,
      });
  }
  return pivots;
}

interface Swing {
  direction: Trend;
  startIndex: number;
  endIndex: number;
  start: number;
  end: number;
  method: "manual" | "pivots" | "range";
}

function chooseSwing(candles: Candle[], config: Config): Swing {
  if (candles.length < 2) throw new Error("At least two candles are required");
  if (config.from !== undefined || config.to !== undefined) {
    const startIndex = candles.findIndex((c) => c.timestamp === config.from);
    const endIndex = candles.findIndex((c) => c.timestamp === config.to);
    const a = candles[startIndex];
    const b = candles[endIndex];
    if (!a || !b || startIndex >= endIndex) {
      throw new Error(
        "Manual --from and --to must identify two downloaded candles, with --from before --to",
      );
    }
    let direction: Trend;
    if (config.direction === "auto") {
      const middleA = (a.high + a.low) / 2;
      const middleB = (b.high + b.low) / 2;
      if (middleA === middleB)
        throw new Error(
          "Cannot determine the direction; set --direction up or down",
        );
      direction = middleB > middleA ? "up" : "down";
    } else {
      direction = config.direction;
    }
    const start = direction === "up" ? a.low : a.high;
    const end = direction === "up" ? b.high : b.low;
    return { direction, startIndex, endIndex, start, end, method: "manual" };
  }

  const pivots = findPivots(
    candles,
    config.pivot,
    INTERVAL_MS[config.interval],
  );
  for (let last = pivots.length - 1; last > 0; last--) {
    const b = pivots[last];
    if (!b) continue;
    const direction: Trend = b.type === "high" ? "up" : "down";
    if (config.direction !== "auto" && config.direction !== direction) continue;
    for (let previous = last - 1; previous >= 0; previous--) {
      const a = pivots[previous];
      if (!a || a.type === b.type || a.index >= b.index) continue;
      const valid = direction === "up" ? b.price > a.price : b.price < a.price;
      const continuous =
        candles[b.index]!.timestamp - candles[a.index]!.timestamp ===
        (b.index - a.index) * INTERVAL_MS[config.interval];
      if (valid && continuous) {
        return {
          direction,
          startIndex: a.index,
          endIndex: b.index,
          start: a.price,
          end: b.price,
          method: "pivots",
        };
      }
      break;
    }
  }

  let low = 0;
  let high = 0;
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i]!;
    if (c.low < candles[low]!.low) low = i;
    if (c.high > candles[high]!.high) high = i;
  }
  if (low === high)
    throw new Error(
      "The highest and lowest prices are in the same candle; choose manual anchors",
    );
  const direction: Trend = low < high ? "up" : "down";
  if (config.direction !== "auto" && config.direction !== direction) {
    throw new Error(
      "No matching swing was found; choose manual anchors or a longer candle history",
    );
  }
  return {
    direction,
    startIndex: Math.min(low, high),
    endIndex: Math.max(low, high),
    start: direction === "up" ? candles[low]!.low : candles[high]!.high,
    end: direction === "up" ? candles[high]!.high : candles[low]!.low,
    method: "range",
  };
}

export function fibonacci(downloadResult: Download, config: Config) {
  const candles = downloadResult.candles;
  const swing = chooseSwing(candles, config);
  let extended = false;
  if (swing.method === "pivots") {
    for (let i = swing.endIndex + 1; i < candles.length; i++) {
      const c = candles[i]!;
      if (
        c.timestamp !==
        candles[i - 1]!.timestamp + INTERVAL_MS[config.interval]
      )
        break;
      if (swing.direction === "up" ? c.high > swing.end : c.low < swing.end) {
        swing.end = swing.direction === "up" ? c.high : c.low;
        swing.endIndex = i;
        extended = true;
      }
    }
  }
  const { start, end, direction } = swing;
  const range = end - start;
  if (!(direction === "up" ? range > 0 : range < 0)) {
    throw new Error(
      "The end of the swing must be above its start for an upward move, or below it for a downward move",
    );
  }
  const first = candles[swing.startIndex]!;
  const last = candles[swing.endIndex]!;
  const latest = candles[candles.length - 1]!;
  const make =
    (kind: Level["kind"]) =>
    (ratio: number): Level => {
      const price =
        kind === "retracement" ? end - range * ratio : start + range * ratio;
      return {
        kind,
        ratio,
        price,
        distancePercent: ((price - latest.close) / latest.close) * 100,
      };
    };
  const retracements = RETRACEMENTS.map(make("retracement"));
  const extensions = EXTENSIONS.map(make("extension")).filter(
    (level) => level.price > 0,
  );
  const levels = [...retracements, ...extensions].sort(
    (a, b) => a.price - b.price,
  );
  const below = levels.filter((l) => l.price <= latest.close).at(-1) ?? null;
  const above = levels.find((l) => l.price > latest.close) ?? null;
  const zone = [0.5, 0.618].map((ratio) => end - range * ratio);
  const zoneLow = Math.min(...zone);
  const zoneHigh = Math.max(...zone);
  const after = candles.slice(swing.endIndex + 1);
  const touches = retracements
    .filter((l) => l.ratio > 0 && l.ratio < 1)
    .map((l) => {
      const touched = after.filter(
        (c) => c.low <= l.price && c.high >= l.price,
      );
      return {
        ratio: l.ratio,
        count: touched.length,
        first: touched[0] ? iso(touched[0].timestamp) : null,
        last: touched.length
          ? iso(touched[touched.length - 1]!.timestamp)
          : null,
      };
    });
  return {
    exchange: downloadResult.exchange,
    symbol: latest.symbol,
    market: MARKETS[downloadResult.exchange],
    direction,
    method: swing.method,
    start: { price: start, time: iso(first.timestamp) },
    end: { price: end, time: iso(last.timestamp) },
    confirmedAt:
      swing.method === "pivots" && !extended
        ? iso(
            last.timestamp + (config.pivot + 1) * INTERVAL_MS[config.interval],
          )
        : null,
    latest: { price: latest.close, time: iso(latest.timestamp) },
    retracedPercent: ((end - latest.close) / range) * 100,
    invalidated:
      direction === "up"
        ? after.some((c) => c.close < start)
        : after.some((c) => c.close > start),
    zone: {
      low: zoneLow,
      high: zoneHigh,
      containsLatest: latest.close >= zoneLow && latest.close <= zoneHigh,
    },
    below,
    above,
    retracements,
    extensions,
    touches,
    missingCandles: downloadResult.missing.length,
    candles: candles.map((c) => ({
      timestamp: c.timestamp,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
    })),
  };
}

type Result = ReturnType<typeof fibonacci>;

interface Report {
  asset: string;
  interval: Interval;
  start: string;
  end: string;
  results: Result[];
  errors: { exchange: Exchange; error: string }[];
  confluence: {
    direction: Trend;
    ratio: number;
    price: number;
    exchanges: {
      exchange: Exchange;
      kind: Level["kind"];
      ratio: number;
      price: number;
    }[];
  }[];
}

function confluence(
  results: Result[],
  tolerance = 0.001,
): Report["confluence"] {
  const output: Report["confluence"] = [];
  for (const direction of ["up", "down"] as const) {
    const points = results
      .filter((r) => r.direction === direction)
      .flatMap((r) =>
        [...r.retracements, ...r.extensions]
          .filter(
            (l) =>
              l.ratio > 0 &&
              l.ratio < 3 &&
              (l.kind === "extension" || l.ratio < 1),
          )
          .map((l) => ({
            exchange: r.exchange,
            kind: l.kind,
            ratio: l.ratio,
            price: l.price,
          })),
      )
      .sort((a, b) => a.price - b.price);
    let group: typeof points = [];
    const flush = () => {
      const unique = [...new Set(group.map((p) => p.exchange))];
      if (
        unique.length >= 2 &&
        new Set(results.map((r) => r.exchange)).size >= 2
      ) {
        output.push({
          direction,
          ratio: group[0]!.ratio,
          price: group.reduce((s, p) => s + p.price, 0) / group.length,
          exchanges: group,
        });
      }
      group = [];
    };
    for (const p of points) {
      if (group.length && p.price > group[0]!.price * (1 + tolerance)) flush();
      group.push(p);
    }
    flush();
  }
  return output.sort(
    (a, b) =>
      new Set(b.exchanges.map((p) => p.exchange)).size -
        new Set(a.exchanges.map((p) => p.exchange)).size || a.price - b.price,
  );
}

interface Input {
  asset?: string;
  exchanges?: string;
  interval?: string;
  count?: string;
  pivot?: string;
  direction?: string;
  from?: string;
  to?: string;
  end?: string;
}

function integer(
  name: string,
  value: string,
  min: number,
  max: number,
): number {
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < min || n > max) {
    throw new Error(name + " must be an integer from " + min + " to " + max);
  }
  return n;
}

function parseTime(name: string, value: string, step: number): number {
  if (
    !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?Z)?$/.test(
      value,
    )
  ) {
    throw new Error(
      name + " must be a UTC date or an ISO timestamp ending in Z",
    );
  }
  const n = Date.parse(value);
  if (!Number.isFinite(n)) throw new Error(name + " is not a valid date");
  if (n % step !== 0)
    throw new Error(name + " must align with the candle interval in UTC");
  return n;
}

function parseConfig(input: Input): Config {
  const asset = (input.asset ?? "BTC").toUpperCase();
  if (!/^[A-Z0-9]{1,20}$/.test(asset)) throw new Error("Invalid asset");
  const interval = input.interval ?? "4h";
  if (!isInterval(interval))
    throw new Error("Use an interval from 1m, 5m, 15m, 1h, 4h or 1d");
  const exchanges = [
    ...new Set(
      (input.exchanges ?? "hyperliquid").split(",").map((s) => s.trim()),
    ),
  ]
    .flatMap((s) => (s === "all" ? EXCHANGES : [s]))
    .map((s) => {
      if (!isExchange(s)) throw new Error("Unknown exchange: " + s);
      return s;
    });
  const direction = input.direction ?? "auto";
  if (direction !== "auto" && direction !== "up" && direction !== "down") {
    throw new Error("Direction must be auto, up or down");
  }
  const count = integer("count", input.count ?? "200", 10, 1000);
  const pivot = integer("pivot", input.pivot ?? "3", 1, 20);
  if (pivot * 2 + 1 > count)
    throw new Error("Not enough candles for this pivot width");
  if ((input.from === undefined) !== (input.to === undefined)) {
    throw new Error("Set both --from and --to for manual anchors");
  }
  const step = INTERVAL_MS[interval];
  const result: Config = {
    asset,
    exchanges: [...new Set(exchanges)],
    interval,
    count,
    pivot,
    direction,
    formats: [],
  };
  if (input.from !== undefined)
    result.from = parseTime("from", input.from, step);
  if (input.to !== undefined) result.to = parseTime("to", input.to, step);
  if (input.end !== undefined) result.end = parseTime("end", input.end, step);
  if (
    result.from !== undefined &&
    result.to !== undefined &&
    result.from >= result.to
  ) {
    throw new Error("--from must be before --to");
  }
  return result;
}

async function collect(config: Config): Promise<Report> {
  const step = INTERVAL_MS[config.interval];
  const current = Math.floor(Date.now() / step) * step;
  const end = config.end ?? current;
  if (end > current || end <= config.count * step) {
    throw new Error(
      "--end must be a past or current boundary of a closed candle",
    );
  }
  const start = end - config.count * step;
  const downloaded = await Promise.all(
    config.exchanges.map((exchange) =>
      download(
        { exchange, asset: config.asset, interval: config.interval },
        start,
        end,
      ),
    ),
  );
  const results: Result[] = [];
  const errors: Report["errors"] = [];
  for (const d of downloaded) {
    if (d.error) errors.push({ exchange: d.exchange, error: d.error });
    if (d.candles.length === 0) {
      if (!d.error)
        errors.push({ exchange: d.exchange, error: "No candles returned" });
      continue;
    }
    // A partial download could select the wrong swing, so exclude failed exchanges.
    if (d.error) continue;
    try {
      results.push(fibonacci(d, config));
    } catch (error) {
      errors.push({ exchange: d.exchange, error: errorMessage(error) });
    }
  }
  return {
    asset: config.asset,
    interval: config.interval,
    start: iso(start),
    end: iso(end),
    results,
    errors,
    confluence: confluence(results),
  };
}

function levelRows(report: Report): Row[] {
  return report.results.flatMap((r) =>
    [...r.retracements, ...r.extensions].map((l) => ({
      exchange: r.exchange,
      symbol: r.symbol,
      market: r.market,
      interval: report.interval,
      direction: r.direction,
      method: r.method,
      kind: l.kind,
      ratio: l.ratio,
      price: l.price,
      latest: r.latest.price,
      distancePercent: Number(l.distancePercent.toFixed(4)),
      touches:
        l.kind === "retracement"
          ? r.touches.find((t) => t.ratio === l.ratio)?.count ?? null
          : null,
    })),
  );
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

function escapeXml(value: string | number): string {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function formatPrice(value: number): string {
  return String(Number(value.toPrecision(7)));
}

function svg(report: Report, r: Result): string {
  const width = 1080;
  const height = 600;
  const left = 70;
  const right = 800;
  const top = 75;
  const bottom = 550;
  const levels = [...r.retracements, ...r.extensions];
  const prices = [
    ...r.candles.flatMap((c) => [c.high, c.low]),
    ...r.retracements.map((l) => l.price),
    ...r.extensions.filter((l) => l.ratio <= 1.618).map((l) => l.price),
  ];
  const min0 = Math.min(...prices);
  const max0 = Math.max(...prices);
  const padding = (max0 - min0) * 0.05 || max0 * 0.01;
  const min = min0 - padding;
  const max = max0 + padding;
  const start = Date.parse(report.start);
  const end = Date.parse(report.end);
  const x = (time: number) =>
    left + ((time - start) / (end - start)) * (right - left);
  const y = (price: number) =>
    bottom - ((price - min) / (max - min)) * (bottom - top);
  const parts: string[] = [];
  parts.push(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' +
      width +
      " " +
      height +
      '" width="' +
      width +
      '" height="' +
      height +
      '" role="img">',
  );
  parts.push('<rect width="100%" height="100%" fill="#ffffff"/>');
  parts.push(
    '<g font-family="Arial, sans-serif" font-size="12" fill="#1f2937">',
  );
  parts.push(
    '<text x="70" y="35" font-size="21">' +
      escapeXml(
        report.asset +
          " Fibonacci retracement: " +
          r.exchange +
          " " +
          report.interval +
          " (" +
          r.direction +
          ")",
      ) +
      "</text>",
  );
  parts.push(
    '<rect x="' +
      left +
      '" y="' +
      y(r.zone.high) +
      '" width="' +
      (right - left) +
      '" height="' +
      (y(r.zone.low) - y(r.zone.high)) +
      '" fill="#fef3c7"/>',
  );
  let previousLabel = -Infinity;
  for (const l of [...levels].sort((a, b) => b.price - a.price)) {
    if (l.price < min || l.price > max) continue;
    const py = y(l.price);
    const colour = l.kind === "retracement" ? "#2563eb" : "#9333ea";
    parts.push(
      '<line x1="' +
        left +
        '" x2="' +
        right +
        '" y1="' +
        py +
        '" y2="' +
        py +
        '" stroke="' +
        colour +
        '" stroke-dasharray="' +
        (l.kind === "extension" ? "6 4" : "none") +
        '"/>',
    );
    const labelY = Math.max(py + 4, previousLabel + 14);
    previousLabel = labelY;
    parts.push(
      '<text x="812" y="' +
        labelY +
        '" fill="' +
        colour +
        '">' +
        escapeXml(
          (l.kind === "extension" ? "Extension " : "") +
            l.ratio +
            ": " +
            formatPrice(l.price),
        ) +
        "</text>",
    );
  }
  const candleWidth = Math.max(
    1,
    Math.min(
      12,
      ((right - left) /
        Math.max(1, (end - start) / INTERVAL_MS[report.interval])) *
        0.65,
    ),
  );
  for (const c of r.candles) {
    const cx = x(c.timestamp + INTERVAL_MS[report.interval] / 2);
    const colour = c.close >= c.open ? "#15803d" : "#dc2626";
    parts.push(
      '<line x1="' +
        cx +
        '" x2="' +
        cx +
        '" y1="' +
        y(c.high) +
        '" y2="' +
        y(c.low) +
        '" stroke="' +
        colour +
        '"/>',
    );
    parts.push(
      '<rect x="' +
        (cx - candleWidth / 2) +
        '" y="' +
        Math.min(y(c.open), y(c.close)) +
        '" width="' +
        candleWidth +
        '" height="' +
        Math.max(1, Math.abs(y(c.open) - y(c.close))) +
        '" fill="' +
        colour +
        '"/>',
    );
  }
  for (const anchor of [r.start, r.end]) {
    parts.push(
      '<circle cx="' +
        x(Date.parse(anchor.time) + INTERVAL_MS[report.interval] / 2) +
        '" cy="' +
        y(anchor.price) +
        '" r="5" fill="none" stroke="#111827" stroke-width="2"/>',
    );
  }
  parts.push('<text x="70" y="578">' + escapeXml(report.start) + "</text>");
  parts.push(
    '<text x="800" y="578" text-anchor="end">' +
      escapeXml(report.end) +
      "</text>",
  );
  parts.push("</g></svg>");
  return parts.join("");
}

function render(
  report: Report,
  format: string,
  exchange?: string,
): { body: string; type: string } {
  if (format === "json") {
    return {
      body: JSON.stringify(report, null, 2) + "\n",
      type: "application/json; charset=utf-8",
    };
  }
  if (format === "csv")
    return { body: csv(levelRows(report)), type: "text/csv; charset=utf-8" };
  if (format === "svg" || format === "html") {
    if (format === "svg") {
      const r = exchange
        ? report.results.find((item) => item.exchange === exchange)
        : report.results[0];
      if (!r) throw new Error("No Fibonacci result available for this chart");
      return { body: svg(report, r), type: "image/svg+xml; charset=utf-8" };
    }
    const sections = report.results
      .map((r) => {
        const rows = [...r.retracements, ...r.extensions]
          .map(
            (l) =>
              "<tr><td>" +
              l.kind +
              "</td><td>" +
              l.ratio +
              "</td><td>" +
              formatPrice(l.price) +
              "</td><td>" +
              l.distancePercent.toFixed(2) +
              "%</td></tr>",
          )
          .join("");
        return (
          "<section><h2>" +
          escapeXml(r.exchange + ": " + r.symbol) +
          "</h2><p>" +
          escapeXml(
            "Swing " +
              r.direction +
              " from " +
              formatPrice(r.start.price) +
              " to " +
              formatPrice(r.end.price) +
              ". Latest close: " +
              formatPrice(r.latest.price) +
              ".",
          ) +
          "</p>" +
          svg(report, r).replace(
            "<svg ",
            '<svg style="width:100%;height:auto" ',
          ) +
          "<table><thead><tr><th>Type</th><th>Ratio</th><th>Price</th><th>Distance from latest close</th></tr></thead><tbody>" +
          rows +
          "</tbody></table></section>"
        );
      })
      .join("");
    const errors = report.errors
      .map((e) => "<p>" + escapeXml(e.exchange + ": " + e.error) + "</p>")
      .join("");
    return {
      body:
        '<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
        "<title>" +
        escapeXml(report.asset) +
        " Fibonacci retracement</title><style>body{font-family:Arial,sans-serif;max-width:1100px;margin:24px auto;padding:0 16px}td,th{padding:6px 16px;text-align:left;border-bottom:1px solid #ddd}section{margin:40px 0}</style></head><body><h1>" +
        escapeXml(report.asset) +
        " Fibonacci retracement</h1>" +
        errors +
        sections +
        "</body></html>",
      type: "text/html; charset=utf-8",
    };
  }
  throw new Error("Format must be table, json, csv, svg or html");
}

function summary(report: Report): void {
  console.table(
    report.results.map((r) => ({
      exchange: r.exchange,
      direction: r.direction,
      method: r.method,
      start: formatPrice(r.start.price),
      end: formatPrice(r.end.price),
      latest: formatPrice(r.latest.price),
      retraced: r.retracedPercent.toFixed(1) + "%",
      nearestBelow: r.below ? formatPrice(r.below.price) : "",
      nearestAbove: r.above ? formatPrice(r.above.price) : "",
    })),
  );
  console.table(
    levelRows(report).map((r) => ({
      exchange: r.exchange,
      kind: r.kind,
      ratio: r.ratio,
      price: formatPrice(Number(r.price)),
      distance: Number(r.distancePercent).toFixed(2) + "%",
      touches: r.touches ?? "",
    })),
  );
  if (report.confluence.length) {
    console.log("Levels within 0.1% across exchanges:");
    console.table(
      report.confluence.slice(0, 10).map((c) => ({
        direction: c.direction,
        price: formatPrice(c.price),
        levels: c.exchanges.map((e) => e.exchange + " " + e.ratio).join(", "),
      })),
    );
  }
}

const inputKeys = [
  "asset",
  "exchanges",
  "interval",
  "count",
  "pivot",
  "direction",
  "from",
  "to",
  "end",
] as const;

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      asset: { type: "string" },
      exchanges: { type: "string" },
      interval: { type: "string" },
      count: { type: "string" },
      pivot: { type: "string" },
      direction: { type: "string" },
      from: { type: "string" },
      to: { type: "string" },
      end: { type: "string" },
      format: { type: "string" },
      out: { type: "string" },
      port: { type: "string" },
      help: { type: "boolean" },
    },
  });
  if (values.help) {
    console.log(
      "Usage: node crypto-fibonacci-retracement-api.mts [calculate|serve] [options]\n" +
        "  --asset BTC --exchanges hyperliquid,binance (or all)\n" +
        "  --interval 1m|5m|15m|1h|4h|1d --count 200 --pivot 3\n" +
        "  --direction auto|up|down --from UTC --to UTC --end UTC\n" +
        "  --format table|json|csv|svg|html --out file --port 3000",
    );
    return;
  }
  if (positionals.length > 1)
    throw new Error("Use one command: calculate or serve");
  const command = positionals[0] ?? "calculate";
  const defaults: Input = {};
  for (const key of inputKeys) {
    if (values[key] !== undefined) defaults[key] = values[key]!;
  }
  const config = parseConfig(defaults);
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
        if (url.pathname !== "/" && url.pathname !== "/api/fibonacci") {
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
        if (!["json", "csv", "svg", "html"].includes(format))
          throw new Error("Unsupported format");
        const current = parseConfig(input);
        const key = JSON.stringify(current);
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
  if (command !== "calculate") throw new Error("Use calculate or serve");
  const format =
    values.format ?? (values.out ? extname(values.out).slice(1) : "table");
  if (!["table", "json", "csv", "svg", "html"].includes(format))
    throw new Error("Unsupported format");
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
  if (format === "table") {
    if (values.out)
      throw new Error("Choose json, csv, svg or html when writing a file");
    summary(report);
  } else {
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

main().catch((error: unknown) => {
  console.error(errorMessage(error));
  process.exitCode = 1;
});
