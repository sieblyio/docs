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

const TYPES = [
  "regular-bullish",
  "regular-bearish",
  "hidden-bullish",
  "hidden-bearish",
] as const;
type DivergenceType = (typeof TYPES)[number];

interface Config {
  asset: string;
  exchanges: Exchange[];
  interval: Interval;
  count: number;
  period: number;
  left: number;
  right: number;
  minGap: number;
  maxGap: number;
  minChange: number;
  source: "close" | "high-low";
  types: DivergenceType[];
  end: number;
}

interface Pivot {
  index: number;
  kind: "low" | "high";
  time: string;
  confirmedAt: string;
  confirmedIndex: number;
  price: number;
  rsi: number;
}

interface Divergence {
  id: string;
  type: DivergenceType;
  previousTime: string;
  time: string;
  confirmedAt: string;
  previousPrice: number;
  price: number;
  previousRsi: number;
  rsi: number;
  priceChangePercent: number;
  rsiChange: number;
  barsBetween: number;
  invalidatedAt: string | null;
}

interface Bar {
  time: string;
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  rsi: number | null;
}

interface PivotOptions {
  period: number;
  left: number;
  right: number;
  minGap: number;
  maxGap: number;
  minChange: number;
  source: "close" | "high-low";
  types: readonly DivergenceType[];
}

function rsiValue(gain: number, loss: number): number {
  if (loss === 0) return gain === 0 ? 50 : 100;
  return 100 - 100 / (1 + gain / loss);
}

function analyseSegment(candles: Candle[], o: PivotOptions) {
  const interval = candles[0]?.interval ?? "1h";
  const step = INTERVAL_MS[interval];
  const values: (number | null)[] = candles.map(() => null);
  let gain = 0;
  let loss = 0;
  for (let i = 1; i < candles.length; i++) {
    const change = candles[i]!.close - candles[i - 1]!.close;
    const up = Math.max(change, 0);
    const down = Math.max(-change, 0);
    if (i <= o.period) {
      gain += up / o.period;
      loss += down / o.period;
    } else {
      gain = (gain * (o.period - 1) + up) / o.period;
      loss = (loss * (o.period - 1) + down) / o.period;
    }
    if (i >= o.period) values[i] = rsiValue(gain, loss);
  }

  const bars: Bar[] = candles.map((c, i) => ({
    time: iso(c.timestamp),
    timestamp: c.timestamp,
    open: c.open,
    high: c.high,
    low: c.low,
    close: c.close,
    volume: c.volume,
    rsi: values[i] ?? null,
  }));
  const pivots: Pivot[] = [];
  const divergences: Divergence[] = [];

  for (const kind of ["low", "high"] as const) {
    const price = (i: number): number => {
      const c = candles[i]!;
      if (o.source === "close") return c.close;
      return kind === "low" ? c.low : c.high;
    };
    let previous: Pivot | undefined;
    for (let i = o.left; i + o.right < candles.length; i++) {
      const rsi = values[i];
      if (rsi === null || rsi === undefined) continue;
      let isPivot = true;
      for (let j = i - o.left; j < i; j++) {
        const earlier = values[j];
        if (earlier === null || earlier === undefined) {
          isPivot = false;
          break;
        }
        if (kind === "low" ? !(rsi < earlier) : !(rsi > earlier)) {
          isPivot = false;
          break;
        }
      }
      if (!isPivot) continue;
      for (let j = i + 1; j <= i + o.right; j++) {
        const later = values[j]!;
        if (kind === "low" ? !(rsi <= later) : !(rsi >= later)) {
          isPivot = false;
          break;
        }
      }
      if (!isPivot) continue;
      const c = candles[i]!;
      const confirmed = candles[i + o.right]!;
      const pivot: Pivot = {
        index: i,
        kind,
        time: iso(c.timestamp),
        confirmedAt: iso(confirmed.timestamp + step),
        confirmedIndex: i + o.right,
        price: price(i),
        rsi,
      };
      pivots.push(pivot);
      const p = previous;
      previous = pivot;
      if (!p) continue;
      const gap = i - p.index;
      if (gap < o.minGap || gap > o.maxGap) continue;
      const rsiChange = pivot.rsi - p.rsi;
      if (Math.abs(rsiChange) < o.minChange) continue;

      let type: DivergenceType | undefined;
      if (kind === "low") {
        if (pivot.price < p.price && rsiChange > 0) type = "regular-bullish";
        if (pivot.price > p.price && rsiChange < 0) type = "hidden-bullish";
      } else {
        if (pivot.price > p.price && rsiChange < 0) type = "regular-bearish";
        if (pivot.price < p.price && rsiChange > 0) type = "hidden-bearish";
      }
      if (!type || !o.types.includes(type)) continue;

      // A regular divergence ends when a later close passes the second pivot's price.
      let invalidatedAt: string | null = null;
      if (type === "regular-bullish" || type === "regular-bearish") {
        for (let j = i + 1; j < candles.length; j++) {
          const close = candles[j]!.close;
          if (
            (kind === "low" && close < pivot.price) ||
            (kind === "high" && close > pivot.price)
          ) {
            invalidatedAt = iso(candles[j]!.timestamp + step);
            break;
          }
        }
      }
      divergences.push({
        id: type + ":" + pivot.time,
        type,
        previousTime: p.time,
        time: pivot.time,
        confirmedAt: pivot.confirmedAt,
        previousPrice: p.price,
        price: pivot.price,
        previousRsi: p.rsi,
        rsi: pivot.rsi,
        priceChangePercent: ((pivot.price - p.price) / p.price) * 100,
        rsiChange,
        barsBetween: gap,
        invalidatedAt,
      });
    }
  }
  pivots.sort((a, b) => a.index - b.index);
  divergences.sort(
    (a, b) =>
      Date.parse(a.confirmedAt) - Date.parse(b.confirmedAt) ||
      a.id.localeCompare(b.id),
  );
  return { bars, pivots, divergences };
}

export function detectDivergences(candles: Candle[], o: PivotOptions) {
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
  const divergences: Divergence[] = [];
  let pivotCount = 0;
  for (const segment of segments) {
    const r = analyseSegment(segment, o);
    bars.push(...r.bars);
    divergences.push(...r.divergences);
    pivotCount += r.pivots.length;
  }
  divergences.sort(
    (a, b) =>
      Date.parse(a.confirmedAt) - Date.parse(b.confirmedAt) ||
      a.id.localeCompare(b.id),
  );
  return { bars, divergences, pivotCount, segments: segments.length };
}

type Analysis = ReturnType<typeof detectDivergences>;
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
  results: Result[];
}

const inputKeys = [
  "asset",
  "exchanges",
  "interval",
  "count",
  "period",
  "left",
  "right",
  "min-gap",
  "max-gap",
  "min-change",
  "source",
  "types",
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
  const interval = input.interval ?? "1h";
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
  const types =
    input.types === undefined || input.types === "all"
      ? [...TYPES]
      : list(input.types).map((t) => {
          const found = TYPES.find((x) => x === t);
          if (!found) throw new Error("Unknown divergence type: " + t);
          return found;
        });
  const source = input.source ?? "close";
  if (source !== "close" && source !== "high-low")
    throw new Error("--source must be close or high-low");
  const count = integer(input, "count", 300, 30, 1000);
  const period = integer(input, "period", 14, 2, 100);
  const left = integer(input, "left", 5, 1, 30);
  const right = integer(input, "right", 5, 1, 30);
  const minGap = integer(input, "min-gap", 5, 1, 200);
  const maxGap = integer(input, "max-gap", 60, 1, 500);
  const minChange = Number(input["min-change"] ?? "1");
  if (
    input["min-change"] === "" ||
    !Number.isFinite(minChange) ||
    minChange < 0 ||
    minChange > 100
  )
    throw new Error("--min-change must be from 0 to 100");
  if (minGap > maxGap) throw new Error("--min-gap cannot exceed --max-gap");
  const warmup = Math.max(period * 4, 30);
  if (count < period + left + right + 1)
    throw new Error(
      "--count is too small for the RSI period and pivot windows",
    );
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
    count: count + warmup,
    period,
    left,
    right,
    minGap,
    maxGap,
    minChange,
    source,
    types,
    end,
  };
}

async function collect(input: Input): Promise<Report> {
  const c = parseConfig(input);
  const step = INTERVAL_MS[c.interval];
  const end = c.end;
  const total = c.count;
  const count = Number(input.count ?? 300);
  const start = end - count * step;
  const from = end - total * step;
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
        const a = detectDivergences(d.candles, c);
        results[index] = {
          exchange,
          market: MARKETS[exchange],
          symbol: d.candles[0]?.symbol ?? null,
          missing: d.missing.filter((t) => t >= start).length,
          bars: a.bars.filter((b) => b.timestamp >= start),
          divergences: a.divergences.filter((x) => Date.parse(x.time) >= start),
          pivotCount: a.pivotCount,
          segments: a.segments,
          ...(d.error
            ? { error: d.error }
            : d.candles.length === 0
              ? { error: "No candles returned" }
              : {}),
        };
      }
    }),
  );
  return {
    asset: c.asset,
    interval: c.interval,
    start: iso(start),
    end: iso(end),
    generatedAt: iso(Date.now()),
    results,
  };
}

const fixed = (n: number | null | undefined, digits = 2): string =>
  n === null || n === undefined ? "" : String(Number(n.toFixed(digits)));

const priceText = (n: number): string =>
  n >= 1 ? fixed(n, 2) : String(Number(n.toPrecision(6)));

function csv(report: Report): string {
  const header = [
    "exchange",
    "symbol",
    "type",
    "previous_time",
    "time",
    "confirmed_at",
    "previous_price",
    "price",
    "previous_rsi",
    "rsi",
    "price_change_percent",
    "rsi_change",
    "bars_between",
    "invalidated_at",
  ];
  const escape = (v: string | number | null): string => {
    const s = v === null ? "" : String(v);
    const safe = /^[=+@-]/.test(s) && typeof v === "string" ? "'" + s : s;
    return /[",\r\n]/.test(safe)
      ? '"' + safe.replaceAll('"', '""') + '"'
      : safe;
  };
  const rows: (string | number | null)[][] = [header];
  for (const r of report.results)
    for (const d of r.divergences)
      rows.push([
        r.exchange,
        r.symbol,
        d.type,
        d.previousTime,
        d.time,
        d.confirmedAt,
        d.previousPrice,
        d.price,
        d.previousRsi,
        d.rsi,
        d.priceChangePercent,
        d.rsiChange,
        d.barsBetween,
        d.invalidatedAt,
      ]);
  return rows.map((row) => row.map(escape).join(",")).join("\n") + "\n";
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
  const left = 20;
  const right = 980;
  const start = Date.parse(report.start);
  const end = Date.parse(report.end);
  const x = (t: number) =>
    left + ((t - start) / Math.max(1, end - start)) * (right - left);
  const closes = r.bars.map((b) => b.close);
  for (const d of r.divergences) closes.push(d.price, d.previousPrice);
  const low = closes.length ? Math.min(...closes) : 0;
  const high = closes.length ? Math.max(...closes) : 1;
  const pad = (high - low) * 0.05 || Math.max(high * 0.01, 0.000001);
  const y = (p: number) =>
    330 - ((p - (low - pad)) / (high - low + 2 * pad)) * 270;
  const yr = (v: number) => 580 - (v / 100) * 190;
  const parts: string[] = [];
  const title =
    r.exchange +
    " " +
    (r.symbol ?? report.asset) +
    " RSI divergence (" +
    report.interval +
    ")";
  parts.push(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' +
      width +
      " " +
      height +
      '" role="img"><title>' +
      escapeXml(title) +
      '</title><rect width="100%" height="100%" fill="#ffffff"/>',
    '<g font-family="Arial, sans-serif" font-size="12" fill="#1f2937"><text x="20" y="28" font-size="20" font-weight="bold">' +
      escapeXml(title) +
      "</text>",
  );
  for (let i = 0; i <= 4; i++) {
    const p = low - pad + ((high - low + 2 * pad) * i) / 4;
    parts.push(
      '<line x1="20" x2="980" y1="' +
        fixed(y(p)) +
        '" y2="' +
        fixed(y(p)) +
        '" stroke="#e5e7eb"/><text x="988" y="' +
        fixed(y(p) + 4) +
        '">' +
        priceText(p) +
        "</text>",
    );
  }
  const pricePath: string[] = [];
  const rsiPath: string[] = [];
  const step = INTERVAL_MS[report.interval];
  r.bars.forEach((b, i) => {
    const previous = r.bars[i - 1];
    const gap = !previous || b.timestamp - previous.timestamp !== step;
    pricePath.push(
      (gap ? "M" : "L") + fixed(x(b.timestamp)) + " " + fixed(y(b.close)),
    );
    if (b.rsi !== null)
      rsiPath.push(
        (gap || previous?.rsi === null ? "M" : "L") +
          fixed(x(b.timestamp)) +
          " " +
          fixed(yr(b.rsi)),
      );
  });
  parts.push(
    '<path d="' +
      pricePath.join(" ") +
      '" fill="none" stroke="#334155" stroke-width="1.8"/>',
  );
  for (const level of [0, 30, 50, 70, 100])
    parts.push(
      '<line x1="20" x2="980" y1="' +
        yr(level) +
        '" y2="' +
        yr(level) +
        '" stroke="#e5e7eb"/><text x="988" y="' +
        (yr(level) + 4) +
        '">' +
        level +
        "</text>",
    );
  parts.push(
    '<text x="20" y="378" font-size="14">RSI</text><path d="' +
      rsiPath.join(" ") +
      '" fill="none" stroke="#7c3aed" stroke-width="1.8"/>',
  );
  for (const d of r.divergences) {
    const colour = d.type.endsWith("bullish") ? "#047857" : "#dc2626";
    const a = Date.parse(d.previousTime);
    const b = Date.parse(d.time);
    if (a < start) continue;
    const dash = d.type.startsWith("hidden") ? ' stroke-dasharray="6 4"' : "";
    const label = escapeXml(
      d.type +
        "; confirmed " +
        d.confirmedAt +
        (d.invalidatedAt ? "; invalidated " + d.invalidatedAt : ""),
    );
    parts.push(
      '<g stroke="' +
        colour +
        '" stroke-width="2.5"' +
        dash +
        "><title>" +
        label +
        '</title><line x1="' +
        fixed(x(a)) +
        '" y1="' +
        fixed(y(d.previousPrice)) +
        '" x2="' +
        fixed(x(b)) +
        '" y2="' +
        fixed(y(d.price)) +
        '"/><line x1="' +
        fixed(x(a)) +
        '" y1="' +
        fixed(yr(d.previousRsi)) +
        '" x2="' +
        fixed(x(b)) +
        '" y2="' +
        fixed(yr(d.rsi)) +
        '"/></g>',
    );
  }
  if (r.error)
    parts.push(
      '<text x="20" y="50" fill="#b91c1c">' + escapeXml(r.error) + "</text>",
    );
  parts.push(
    '<text x="20" y="608">' +
      escapeXml(report.start) +
      '</text><text x="980" y="608" text-anchor="end">' +
      escapeXml(report.end) +
      "</text></g></svg>",
  );
  return parts.join("");
}

function divergenceRows(report: Report) {
  return report.results.flatMap((r) =>
    r.divergences.map((d) => ({
      exchange: r.exchange,
      type: d.type,
      pivot: d.time,
      confirmed: d.confirmedAt,
      price: priceText(d.previousPrice) + " to " + priceText(d.price),
      rsi: fixed(d.previousRsi) + " to " + fixed(d.rsi),
      invalidated: d.invalidatedAt ?? "",
    })),
  );
}

function html(report: Report): string {
  const rows = divergenceRows(report)
    .map(
      (r) =>
        "<tr>" +
        Object.values(r)
          .map((v) => "<td>" + escapeXml(v) + "</td>")
          .join("") +
        "</tr>",
    )
    .join("");
  return (
    '<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' +
    escapeXml(report.asset) +
    " RSI divergence</title><style>body{font-family:Arial,sans-serif;margin:24px;color:#1f2937}svg{width:100%;height:auto;max-width:1080px;border:1px solid #e5e7eb;margin:8px 0}table{border-collapse:collapse}td,th{padding:8px;border-bottom:1px solid #e5e7eb;text-align:left}.table{overflow:auto}</style></head><body><h1>" +
    escapeXml(report.asset) +
    " RSI divergence</h1><p>Green lines are bullish and red lines are bearish. Solid lines are regular divergences; dashed lines are hidden divergences.</p>" +
    report.results.map((r) => svg(report, r)).join("") +
    '<div class="table"><table><thead><tr><th>Exchange</th><th>Type</th><th>Pivot</th><th>Confirmed</th><th>Price</th><th>RSI</th><th>Invalidated</th></tr></thead><tbody>' +
    rows +
    "</tbody></table></div></body></html>"
  );
}

type Row = Record<string, string | number | boolean | null>;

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

function summary(report: Report): void {
  const rows: Row[] = report.results.map((r) => {
    const last = r.bars.at(-1);
    const latest = r.divergences.at(-1);
    return {
      exchange: r.exchange,
      market: r.market,
      close: last ? priceText(last.close) : "",
      rsi: fixed(last?.rsi),
      divergences: r.divergences.length,
      latest: latest?.type ?? "",
      confirmed: latest?.confirmedAt ?? "",
      missing: r.missing,
      error: r.error ?? "",
    };
  });
  console.table(rows);
  const events = divergenceRows(report);
  if (events.length) console.table(events);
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
      "Usage: node crypto-rsi-divergence-api.mts [watch|serve] [options]\n" +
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
        if (url.pathname !== "/" && url.pathname !== "/api/rsi-divergence") {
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
          for (const d of r.divergences) {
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
            const invalid = key + ":invalidated";
            if (d.invalidatedAt && !seen.has(invalid)) {
              seen.add(invalid);
              if (!initial)
                console.log(
                  JSON.stringify({
                    event: "invalidated",
                    exchange: r.exchange,
                    id: d.id,
                    invalidatedAt: d.invalidatedAt,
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
