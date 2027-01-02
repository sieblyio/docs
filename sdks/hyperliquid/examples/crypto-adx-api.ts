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

interface AdxPoint extends Candle {
  trueRange: number | null;
  plusDi: number | null;
  minusDi: number | null;
  dx: number | null;
  adx: number | null;
}

type AdxEventType =
  | "directional-up"
  | "directional-down"
  | "trend-strengthened"
  | "trend-weakened";

interface AdxEvent {
  type: AdxEventType;
  time: string;
  exchange: Exchange;
  asset: string;
  close: number;
  adx: number | null;
  plusDi: number;
  minusDi: number;
}

export function calculateAdx(
  input: Candle[],
  asset: string,
  period: number,
  threshold: number,
) {
  const points: AdxPoint[] = [];
  const events: AdxEvent[] = [];
  let previous: AdxPoint | undefined;
  let index = 0;
  let tr = 0;
  let plus = 0;
  let minus = 0;
  let dxSum = 0;
  let adx: number | null = null;
  let direction = 0;

  for (const c of [...input].sort((a, b) => a.timestamp - b.timestamp)) {
    if (
      c.open <= 0 ||
      c.high <= 0 ||
      c.low <= 0 ||
      c.close <= 0 ||
      c.volume < 0 ||
      c.high < Math.max(c.open, c.close, c.low) ||
      c.low > Math.min(c.open, c.close)
    ) {
      throw new Error(c.exchange + " returned an invalid OHLC candle");
    }
    const p: AdxPoint = {
      ...c,
      trueRange: null,
      plusDi: null,
      minusDi: null,
      dx: null,
      adx: null,
    };
    if (
      !previous ||
      c.timestamp !== previous.timestamp + INTERVAL_MS[c.interval]
    ) {
      index = 0;
      tr = plus = minus = dxSum = 0;
      adx = null;
      direction = 0;
    } else {
      index++;
      const up = c.high - previous.high;
      const down = previous.low - c.low;
      const plusDm = up > down && up > 0 ? up : 0;
      const minusDm = down > up && down > 0 ? down : 0;
      const range = Math.max(
        c.high - c.low,
        Math.abs(c.high - previous.close),
        Math.abs(c.low - previous.close),
      );
      p.trueRange = range;
      if (index <= period) {
        tr += range;
        plus += plusDm;
        minus += minusDm;
      } else {
        tr = tr - tr / period + range;
        plus = plus - plus / period + plusDm;
        minus = minus - minus / period + minusDm;
      }
      if (index >= period) {
        p.plusDi = tr === 0 ? 0 : (100 * plus) / tr;
        p.minusDi = tr === 0 ? 0 : (100 * minus) / tr;
        const sum = p.plusDi + p.minusDi;
        p.dx = sum === 0 ? 0 : (100 * Math.abs(p.plusDi - p.minusDi)) / sum;
        if (index <= 2 * period - 1) {
          dxSum += p.dx;
          if (index === 2 * period - 1) adx = dxSum / period;
        } else if (adx !== null) {
          adx = (adx * (period - 1) + p.dx) / period;
        }
        p.adx = adx;
        const currentDirection = Math.sign(p.plusDi - p.minusDi);
        const emit = (type: AdxEventType) => {
          events.push({
            type,
            time: iso(c.timestamp + INTERVAL_MS[c.interval]),
            exchange: c.exchange,
            asset,
            close: c.close,
            adx: p.adx,
            plusDi: p.plusDi!,
            minusDi: p.minusDi!,
          });
        };
        if (currentDirection !== 0) {
          if (direction !== 0 && currentDirection !== direction) {
            emit(currentDirection > 0 ? "directional-up" : "directional-down");
          }
          direction = currentDirection;
        }
        if (p.adx !== null && previous.adx !== null) {
          if (previous.adx < threshold && p.adx >= threshold)
            emit("trend-strengthened");
          if (previous.adx >= threshold && p.adx < threshold)
            emit("trend-weakened");
        }
      }
    }
    points.push(p);
    previous = p;
  }
  return { points, events };
}

const inputKeys = [
  "asset",
  "exchanges",
  "interval",
  "count",
  "period",
  "threshold",
  "min-adx",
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
  const interval = input.interval ?? "1d";
  if (!isInterval(interval))
    throw new Error("--interval must be 1m, 5m, 15m, 1h, 4h or 1d");
  const names =
    input.exchanges === "all"
      ? EXCHANGES
      : list((input.exchanges ?? "hyperliquid").toLowerCase());
  if (!names.every(isExchange))
    throw new Error(
      "--exchanges must be all or a list from " + EXCHANGES.join(","),
    );
  const exchanges = names.filter(isExchange);
  const period = numeric("period", input.period ?? "14", 2, 100);
  const count = numeric("count", input.count ?? "180", 5, 1000);
  if (count < 2 * period)
    throw new Error("--count must be at least twice --period");
  const threshold = numeric(
    "threshold",
    input.threshold ?? "25",
    1,
    100,
    false,
  );
  const minAdx =
    input["min-adx"] === undefined
      ? null
      : numeric("min-adx", input["min-adx"], 0, 100, false);
  const step = INTERVAL_MS[interval];
  const now = Date.now();
  let end = Math.floor(now / step) * step;
  if (input.end !== undefined) {
    if (
      !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?Z)?$/.test(
        input.end,
      )
    )
      throw new Error("--end must be a UTC date or timestamp ending in Z");
    end = Date.parse(input.end);
    const day = input.end.slice(0, 10);
    const dayTime = Date.parse(day + "T00:00:00Z");
    if (
      !Number.isFinite(end) ||
      !Number.isFinite(dayTime) ||
      iso(dayTime).slice(0, 10) !== day ||
      end % step !== 0 ||
      end > now ||
      end < count * step
    )
      throw new Error(
        "--end must be a valid, aligned UTC time at or before now",
      );
  }
  return {
    assets,
    exchanges,
    interval,
    period,
    count,
    threshold,
    minAdx,
    end,
    start: end - count * step,
  };
}

interface AdxResult {
  exchange: Exchange;
  asset: string;
  market: "spot" | "perpetual";
  symbol: string | null;
  missing: number;
  stale: boolean;
  error?: string;
  latest: AdxPoint | null;
  direction: "up" | "down" | "neutral" | null;
  strength: "strong" | "weak" | null;
  change: number | null;
  points: AdxPoint[];
  events: AdxEvent[];
}

async function collect(input: Input) {
  const c = parseConfig(input);
  const jobs = c.assets.flatMap((asset) =>
    c.exchanges.map((exchange) => ({ asset, exchange })),
  );
  if (jobs.length > 50)
    throw new Error(
      "A report can contain at most 50 asset and exchange combinations",
    );
  const results: AdxResult[] = new Array(jobs.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(5, jobs.length) }, async () => {
      while (next < jobs.length) {
        const i = next++;
        const { asset, exchange } = jobs[i]!;
        const base: AdxResult = {
          exchange,
          asset,
          market: MARKETS[exchange],
          symbol: null,
          missing: 0,
          stale: true,
          latest: null,
          direction: null,
          strength: null,
          change: null,
          points: [],
          events: [],
        };
        try {
          const d = await download(
            { exchange, asset, interval: c.interval },
            c.start,
            c.end,
          );
          base.missing = d.missing.length;
          const a = calculateAdx(d.candles, asset, c.period, c.threshold);
          const last = a.points.at(-1);
          const prev = a.points.at(-2);
          const stale = last?.timestamp !== c.end - INTERVAL_MS[c.interval];
          const error =
            d.error ??
            (!last
              ? "No candles returned"
              : !stale && last.adx === null
                ? "Not enough consecutive closed candles to calculate ADX"
                : undefined);
          const latest = !stale && !error && last ? last : null;
          results[i] = {
            ...base,
            symbol: d.candles[0]?.symbol ?? null,
            stale,
            ...(error ? { error } : {}),
            latest,
            direction: latest
              ? latest.plusDi! > latest.minusDi!
                ? "up"
                : latest.plusDi! < latest.minusDi!
                  ? "down"
                  : "neutral"
              : null,
            strength: latest
              ? latest.adx! >= c.threshold
                ? "strong"
                : "weak"
              : null,
            change: latest && prev?.adx != null ? latest.adx! - prev.adx : null,
            points: a.points,
            events: a.events,
          };
        } catch (error) {
          results[i] = { ...base, error: errorMessage(error) };
        }
      }
    }),
  );
  const assets = c.assets.map((asset) => {
    const available = results.filter((r) => r.asset === asset && r.latest);
    const values = available.map((r) => r.latest!.adx!).sort((a, b) => a - b);
    const mid = Math.floor(values.length / 2);
    const medianAdx =
      values.length === 0
        ? null
        : values.length % 2
          ? values[mid]!
          : (values[mid - 1]! + values[mid]!) / 2;
    return {
      asset,
      available: available.length,
      medianAdx,
      up: available.filter((r) => r.direction === "up").length,
      down: available.filter((r) => r.direction === "down").length,
      neutral: available.filter((r) => r.direction === "neutral").length,
      strong: available.filter((r) => r.strength === "strong").length,
    };
  });
  const matches = results
    .filter((r) => r.latest && (c.minAdx === null || r.latest.adx! >= c.minAdx))
    .sort((a, b) => b.latest!.adx! - a.latest!.adx!)
    .map((r) => ({
      exchange: r.exchange,
      asset: r.asset,
      adx: r.latest!.adx!,
      direction: r.direction,
    }));
  return {
    interval: c.interval,
    period: c.period,
    threshold: c.threshold,
    minAdx: c.minAdx,
    start: iso(c.start),
    end: iso(c.end),
    results,
    summary: assets,
    matches,
  };
}

type Report = Awaited<ReturnType<typeof collect>>;
const formats = ["table", "json", "csv", "svg", "html"] as const;
type Format = (typeof formats)[number];

function isFormat(value: string): value is Format {
  return (formats as readonly string[]).includes(value);
}

function esc(value: string | number): string {
  return String(value).replace(/[&<>"']/g, (ch) => {
    const map: Record<string, string> = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return map[ch]!;
  });
}

const fmt = (n: number | null | undefined): string =>
  n == null ? "" : String(Number(n.toFixed(3)));

function csv(report: Report): string {
  const columns = [
    "exchange",
    "asset",
    "symbol",
    "interval",
    "openTime",
    "closeTime",
    "open",
    "high",
    "low",
    "close",
    "volume",
    "trueRange",
    "plusDi",
    "minusDi",
    "dx",
    "adx",
    "current",
    "missing",
    "error",
  ];
  const rows: (string | number | boolean | null)[][] = [columns];
  for (const r of report.results) {
    if (!r.points.length) {
      rows.push([
        r.exchange,
        r.asset,
        "",
        report.interval,
        ...Array<string>(12).fill(""),
        false,
        r.missing,
        r.error ?? "",
      ]);
    }
    for (const p of r.points) {
      rows.push([
        r.exchange,
        r.asset,
        p.symbol,
        report.interval,
        iso(p.timestamp),
        iso(p.timestamp + INTERVAL_MS[report.interval]),
        p.open,
        p.high,
        p.low,
        p.close,
        p.volume,
        p.trueRange,
        p.plusDi,
        p.minusDi,
        p.dx,
        p.adx,
        !!r.latest && p.timestamp === r.latest.timestamp,
        r.missing,
        r.error ?? "",
      ]);
    }
  }
  return (
    rows
      .map((row) =>
        row
          .map((v) => {
            let s = v === null ? "" : String(v);
            if (typeof v === "string" && /^[=+@\-\t\r]/.test(s)) s = "'" + s;
            return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
          })
          .join(","),
      )
      .join("\n") + "\n"
  );
}

function svg(report: Report, r: AdxResult): string {
  const left = 75;
  const right = 975;
  const start = Date.parse(report.start);
  const end = Date.parse(report.end);
  const step = INTERVAL_MS[report.interval];
  const x = (t: number) =>
    left + ((t - start + step / 2) / (end - start)) * (right - left);
  const title =
    r.asset +
    " ADX (" +
    report.period +
    ") on " +
    r.exchange +
    ", " +
    report.interval;
  const parts = [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 610" role="img" aria-label="' +
      esc(title) +
      '">',
    "<title>" + esc(title) + "</title>",
    '<rect width="1000" height="610" fill="#ffffff"/>',
    '<g font-family="Arial, sans-serif" font-size="13" fill="#1f2937">',
    '<text x="75" y="30" font-size="21" font-weight="bold">' +
      esc(title) +
      "</text>",
  ];
  if (!r.points.length) {
    parts.push(
      '<text x="75" y="80">' +
        esc(r.error ?? "No candles returned") +
        "</text></g></svg>",
    );
    return parts.join("\n");
  }
  const low = Math.min(...r.points.map((p) => p.low));
  const high = Math.max(...r.points.map((p) => p.high));
  const pad = (high - low) * 0.05 || high * 0.01;
  const min = low - pad;
  const max = high + pad;
  const priceY = (v: number) => 290 - ((v - min) / (max - min)) * 225;
  const indicatorY = (v: number) => 550 - (v / 100) * 195;
  for (let i = 0; i <= 4; i++) {
    const price = min + ((max - min) * i) / 4;
    const y = priceY(price);
    parts.push(
      '<line x1="75" x2="975" y1="' + y + '" y2="' + y + '" stroke="#e5e7eb"/>',
    );
    parts.push(
      '<text x="68" y="' +
        (y + 4) +
        '" text-anchor="end">' +
        price.toPrecision(6) +
        "</text>",
    );
    const value = i * 25;
    const iy = indicatorY(value);
    parts.push(
      '<line x1="75" x2="975" y1="' +
        iy +
        '" y2="' +
        iy +
        '" stroke="#e5e7eb"/>',
    );
    parts.push(
      '<text x="68" y="' +
        (iy + 4) +
        '" text-anchor="end">' +
        value +
        "</text>",
    );
  }
  for (let i = 0; i <= 4; i++) {
    const t = start + Math.floor((((end - start) / step - 1) * i) / 4) * step;
    const label =
      report.interval === "1d"
        ? iso(t).slice(0, 10)
        : iso(t).slice(5, 16).replace("T", " ");
    const anchor = i === 0 ? "start" : i === 4 ? "end" : "middle";
    parts.push(
      '<text x="' +
        x(t) +
        '" y="575" text-anchor="' +
        anchor +
        '">' +
        label +
        " UTC</text>",
    );
  }
  const bar = Math.max(
    1,
    Math.min(12, ((right - left) / ((end - start) / step)) * 0.65),
  );
  for (const p of r.points) {
    const colour = p.close >= p.open ? "#16803c" : "#c2413b";
    const cx = x(p.timestamp);
    parts.push(
      '<g stroke="' +
        colour +
        '"><title>' +
        esc(iso(p.timestamp)) +
        ": open " +
        p.open +
        ", high " +
        p.high +
        ", low " +
        p.low +
        ", close " +
        p.close +
        '</title><line x1="' +
        cx +
        '" x2="' +
        cx +
        '" y1="' +
        priceY(p.high) +
        '" y2="' +
        priceY(p.low) +
        '"/>' +
        '<rect x="' +
        (cx - bar / 2) +
        '" y="' +
        Math.min(priceY(p.open), priceY(p.close)) +
        '" width="' +
        bar +
        '" height="' +
        Math.max(1, Math.abs(priceY(p.open) - priceY(p.close))) +
        '" fill="' +
        colour +
        '"/></g>',
    );
  }
  const ty = indicatorY(report.threshold);
  parts.push(
    '<line x1="75" x2="975" y1="' +
      ty +
      '" y2="' +
      ty +
      '" stroke="#6b7280" stroke-dasharray="6 5"/>',
  );
  const series = [
    { key: "adx", label: "ADX", colour: "#111827" },
    { key: "plusDi", label: "+DI", colour: "#15803d" },
    { key: "minusDi", label: "-DI", colour: "#dc2626" },
  ] as const;
  series.forEach((s, i) => {
    let path = "";
    let lastTime: number | null = null;
    for (const p of r.points) {
      const v = p[s.key];
      if (v === null) {
        lastTime = null;
        continue;
      }
      path +=
        (lastTime !== null && p.timestamp === lastTime + step ? " L" : " M") +
        x(p.timestamp).toFixed(2) +
        " " +
        indicatorY(v).toFixed(2);
      lastTime = p.timestamp;
    }
    parts.push(
      '<path d="' +
        path +
        '" fill="none" stroke="' +
        s.colour +
        '" stroke-width="' +
        (s.key === "adx" ? 2.4 : 1.5) +
        '"/>',
    );
    parts.push(
      '<text x="' +
        (75 + i * 100) +
        '" y="330" fill="' +
        s.colour +
        '" font-weight="bold">' +
        s.label +
        "</text>",
    );
  });
  parts.push(
    '<text x="380" y="330">Dashed threshold: ' + report.threshold + "</text>",
  );
  if (!r.latest)
    parts.push(
      '<text x="75" y="600" fill="#b91c1c">No current value: ' +
        esc(r.error ?? "The latest closed candle is missing") +
        "</text>",
    );
  parts.push("</g></svg>");
  return parts.join("\n");
}

function tableRows(report: Report): string[][] {
  return report.results.map((r) => [
    r.exchange,
    r.asset,
    fmt(r.latest?.close),
    fmt(r.latest?.adx),
    fmt(r.latest?.plusDi),
    fmt(r.latest?.minusDi),
    fmt(r.change),
    r.direction ?? "",
    r.strength ?? "",
    String(r.missing),
    r.error ?? (r.stale ? "Latest closed candle missing" : ""),
  ]);
}

const headers = [
  "exchange",
  "asset",
  "close",
  "adx",
  "+DI",
  "-DI",
  "change",
  "direction",
  "strength",
  "missing",
  "error",
];

function html(report: Report): string {
  const visible = report.results.filter(
    (r) =>
      report.minAdx === null || !r.latest || r.latest.adx! >= report.minAdx,
  );
  return (
    '<!doctype html><html lang="en-GB"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    "<title>Crypto ADX</title><style>" +
    "body{font-family:Arial,sans-serif;max-width:1100px;margin:24px auto;padding:0 16px;color:#1f2937}" +
    "table{border-collapse:collapse;width:100%}th,td{padding:8px;border-bottom:1px solid #ddd;text-align:left}" +
    "svg{width:100%;height:auto;margin:20px 0}.scroll{overflow-x:auto}" +
    "</style></head><body><h1>Crypto ADX</h1><p>Closed candles from " +
    esc(report.start) +
    " to " +
    esc(report.end) +
    " (end exclusive). Period " +
    report.period +
    ", threshold " +
    report.threshold +
    ".</p>" +
    '<div class="scroll"><table><thead><tr>' +
    headers.map((h) => "<th>" + esc(h) + "</th>").join("") +
    "</tr></thead><tbody>" +
    tableRows({ ...report, results: visible })
      .map(
        (row) =>
          "<tr>" + row.map((v) => "<td>" + esc(v) + "</td>").join("") + "</tr>",
      )
      .join("") +
    "</tbody></table></div><h2>Comparison by asset</h2><ul>" +
    report.summary
      .map(
        (s) =>
          "<li>" +
          esc(s.asset) +
          ": median ADX " +
          (fmt(s.medianAdx) || "unavailable") +
          " across " +
          s.available +
          " exchanges; " +
          s.up +
          " up, " +
          s.down +
          " down, " +
          s.neutral +
          " neutral; " +
          s.strong +
          " at or above the threshold.</li>",
      )
      .join("") +
    "</ul>" +
    visible.map((r) => svg(report, r)).join("\n") +
    "</body></html>"
  );
}

function render(report: Report, format: Format, chart?: string): string {
  switch (format) {
    case "json":
      return JSON.stringify(report, null, 2) + "\n";
    case "csv":
      return csv(report);
    case "html":
      return html(report);
    case "svg": {
      const selected = chart
        ? report.results.find(
            (r) =>
              r.exchange + ":" + r.asset.toUpperCase() ===
                chart.split(":")[0]!.toLowerCase() +
                  ":" +
                  (chart.split(":")[1] ?? r.asset).toUpperCase() &&
              chart.split(":").length <= 2,
          )
        : report.results[0];
      if (!selected)
        throw new Error(
          "--chart must select a reported exchange or exchange:asset",
        );
      return svg(report, selected) + "\n";
    }
    case "table": {
      const rows = [
        headers,
        ...tableRows(report).filter((_, i) => {
          const r = report.results[i]!;
          return (
            report.minAdx === null ||
            !r.latest ||
            r.latest.adx! >= report.minAdx
          );
        }),
      ];
      const widths = headers.map((_, i) =>
        Math.max(...rows.map((r) => r[i]!.length)),
      );
      return (
        rows
          .map((r) =>
            r
              .map((v, i) => v.padEnd(widths[i]!))
              .join("  ")
              .trimEnd(),
          )
          .join("\n") + "\n"
      );
    }
  }
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

async function main() {
  const controlKeys = ["format", "out", "chart", "poll", "port"] as const;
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
      "Usage: node crypto-adx-api.mts [watch|serve] [options]\nOptions: " +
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
        if (url.pathname !== "/" && url.pathname !== "/api/adx") {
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
      console.error("ADX dashboard: http://127.0.0.1:" + port);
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
          const key = r.exchange + ":" + r.asset;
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
            for (const event of r.events) {
              const t = Date.parse(event.time) - INTERVAL_MS[report.interval];
              if (t > previous && t <= current)
                console.log(JSON.stringify(event));
            }
          }
          if (previous === undefined) {
            console.log(
              JSON.stringify({
                type: "initial",
                exchange: r.exchange,
                asset: r.asset,
                time: iso(current + INTERVAL_MS[report.interval]),
                adx: r.latest.adx,
                plusDi: r.latest.plusDi,
                minusDi: r.latest.minusDi,
                direction: r.direction,
                strength: r.strength,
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
  const report = await collect(input);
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
