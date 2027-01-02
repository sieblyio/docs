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

type Direction = "bullish" | "bearish";
type Trend = Direction | "undetermined";

interface Swing {
  id: number;
  kind: "high" | "low";
  price: number;
  time: string;
  confirmedAt: string;
  label: "H" | "HH" | "LH" | "EQH" | "L" | "HL" | "LL" | "EQL";
  segment: number;
  status: "active" | "broken" | "swept";
  resolvedAt: string | null;
}

type StructureEventType =
  | "bullish-bos"
  | "bearish-bos"
  | "bullish-choch"
  | "bearish-choch"
  | "bullish-initial-break"
  | "bearish-initial-break"
  | "buy-side-liquidity-sweep"
  | "sell-side-liquidity-sweep";

interface StructureEvent {
  exchange: Exchange;
  asset: string;
  interval: Interval;
  type: StructureEventType;
  time: string;
  level: number;
  candleTime: string;
  close: number;
  extreme: number;
  swingIds: number[];
  previousTrend: Trend;
  trend: Trend;
}

interface StructureSettings {
  swing: number;
  breakBuffer: number;
  tolerance: number;
}

export function calculateMarketStructure(
  input: Candle[],
  asset: string,
  settings: StructureSettings,
) {
  const candles = [...input].sort((a, b) => a.timestamp - b.timestamp);
  const swings: Swing[] = [];
  const events: StructureEvent[] = [];
  let trend: Trend = "undetermined";
  let segmentStart = 0;
  let segment = 0;
  let lastHigh: Swing | undefined;
  let lastLow: Swing | undefined;

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i]!;
    if (
      ![c.open, c.high, c.low, c.close, c.volume].every(Number.isFinite) ||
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
    const step = INTERVAL_MS[c.interval];
    const time = iso(c.timestamp + step);
    const candleTime = iso(c.timestamp);
    const previous = candles[i - 1];
    if (previous && c.timestamp !== previous.timestamp + step) {
      segmentStart = i;
      segment++;
      trend = "undetermined";
      lastHigh = undefined;
      lastLow = undefined;
    }

    const active = () =>
      swings.filter((s) => s.segment === segment && s.status === "active");
    const buffer = settings.breakBuffer / 100;
    const highs = active().filter((s) => s.kind === "high");
    const lows = active().filter((s) => s.kind === "low");

    for (const kind of ["high", "low"] as const) {
      const levels = kind === "high" ? highs : lows;
      const broken = levels.filter((s) =>
        kind === "high"
          ? c.close > s.price * (1 + buffer)
          : c.close < s.price * (1 - buffer),
      );
      const swept = levels.filter((s) =>
        kind === "high"
          ? c.high > s.price && c.close <= s.price
          : c.low < s.price && c.close >= s.price,
      );
      if (swept.length) {
        const selected = swept.reduce((a, b) =>
          kind === "high"
            ? b.price > a.price
              ? b
              : a
            : b.price < a.price
              ? b
              : a,
        );
        for (const s of swept) {
          s.status = "swept";
          s.resolvedAt = time;
        }
        events.push({
          exchange: c.exchange,
          asset,
          interval: c.interval,
          type:
            kind === "high"
              ? "buy-side-liquidity-sweep"
              : "sell-side-liquidity-sweep",
          time,
          level: selected.price,
          candleTime,
          close: c.close,
          extreme: kind === "high" ? c.high : c.low,
          swingIds: swept.map((s) => s.id),
          previousTrend: trend,
          trend,
        });
      }
      if (broken.length) {
        const selected = broken.reduce((a, b) =>
          kind === "high"
            ? b.price > a.price
              ? b
              : a
            : b.price < a.price
              ? b
              : a,
        );
        const direction: Direction = kind === "high" ? "bullish" : "bearish";
        const previousTrend = trend;
        const type: StructureEventType =
          trend === "undetermined"
            ? direction === "bullish"
              ? "bullish-initial-break"
              : "bearish-initial-break"
            : trend === direction
              ? direction === "bullish"
                ? "bullish-bos"
                : "bearish-bos"
              : direction === "bullish"
                ? "bullish-choch"
                : "bearish-choch";
        trend = direction;
        for (const s of broken) {
          s.status = "broken";
          s.resolvedAt = time;
        }
        events.push({
          exchange: c.exchange,
          asset,
          interval: c.interval,
          type,
          time,
          level: selected.price,
          candleTime,
          close: c.close,
          extreme: kind === "high" ? c.high : c.low,
          swingIds: broken.map((s) => s.id),
          previousTrend,
          trend,
        });
      }
    }

    // Confirm a pivot only after the required candles on its right have closed.
    // It becomes available to later candles, which prevents look-ahead bias.
    const p = i - settings.swing;
    if (p - settings.swing < segmentStart) continue;
    const pivot = candles[p]!;
    let high = true;
    let low = true;
    for (let j = p - settings.swing; j <= i; j++) {
      if (j === p) continue;
      const other = candles[j]!;
      if (j < p) {
        if (pivot.high <= other.high) high = false;
        if (pivot.low >= other.low) low = false;
      } else {
        if (pivot.high < other.high) high = false;
        if (pivot.low > other.low) low = false;
      }
    }
    for (const kind of ["high", "low"] as const) {
      if (kind === "high" ? !high : !low) continue;
      const price = kind === "high" ? pivot.high : pivot.low;
      const prior = kind === "high" ? lastHigh : lastLow;
      let label: Swing["label"] = kind === "high" ? "H" : "L";
      if (prior) {
        const difference = (100 * (price - prior.price)) / prior.price;
        if (Math.abs(difference) <= settings.tolerance)
          label = kind === "high" ? "EQH" : "EQL";
        else if (kind === "high") label = difference > 0 ? "HH" : "LH";
        else label = difference > 0 ? "HL" : "LL";
      }
      const swing: Swing = {
        id: swings.length + 1,
        kind,
        price,
        time: iso(pivot.timestamp),
        confirmedAt: time,
        label,
        segment,
        status: "active",
        resolvedAt: null,
      };
      swings.push(swing);
      if (kind === "high") lastHigh = swing;
      else lastLow = swing;
    }
  }

  const active = swings.filter(
    (s) => s.segment === segment && s.status === "active",
  );
  const liquidity: {
    kind: "equal-highs" | "equal-lows";
    lower: number;
    upper: number;
    swingIds: number[];
  }[] = [];
  for (const kind of ["high", "low"] as const) {
    const sorted = active
      .filter((s) => s.kind === kind)
      .sort((a, b) => a.price - b.price);
    let group: Swing[] = [];
    const flush = () => {
      if (group.length >= 2)
        liquidity.push({
          kind: kind === "high" ? "equal-highs" : "equal-lows",
          lower: group[0]!.price,
          upper: group[group.length - 1]!.price,
          swingIds: group.map((s) => s.id),
        });
      group = [];
    };
    for (const s of sorted) {
      const first = group[0];
      if (
        first &&
        ((s.price - first.price) / first.price) * 100 > settings.tolerance
      )
        flush();
      group.push(s);
    }
    flush();
  }

  const last = candles.at(-1);
  let range: {
    low: number;
    high: number;
    midpoint: number;
    position: "premium" | "discount" | "equilibrium" | "outside";
  } | null = null;
  const lastBreak = last
    ? [...events]
        .reverse()
        .find(
          (e) =>
            !e.type.includes("sweep") &&
            Date.parse(e.candleTime) >= candles[segmentStart]!.timestamp,
        )
    : undefined;
  if (last && lastBreak) {
    const bullish = lastBreak.trend === "bullish";
    const anchor = [...swings]
      .reverse()
      .find(
        (swing) =>
          swing.segment === segment &&
          swing.kind === (bullish ? "low" : "high") &&
          Date.parse(swing.confirmedAt) <= Date.parse(lastBreak.candleTime),
      );
    if (anchor) {
      const leg = candles.slice(
        candles.findIndex((c) => iso(c.timestamp) === anchor.time),
      );
      const low = bullish ? anchor.price : Math.min(...leg.map((c) => c.low));
      const high = bullish ? Math.max(...leg.map((c) => c.high)) : anchor.price;
      if (high > low) {
        const midpoint = (low + high) / 2;
        range = {
          low,
          high,
          midpoint,
          position:
            last.close < low || last.close > high
              ? "outside"
              : last.close > midpoint
                ? "premium"
                : last.close < midpoint
                  ? "discount"
                  : "equilibrium",
        };
      }
    }
  }
  const above = last
    ? active
        .filter((s) => s.kind === "high" && s.price >= last.close)
        .sort((a, b) => a.price - b.price)[0]
    : undefined;
  const below = last
    ? active
        .filter((s) => s.kind === "low" && s.price <= last.close)
        .sort((a, b) => b.price - a.price)[0]
    : undefined;
  return {
    trend,
    swings,
    events,
    liquidity,
    range,
    nearestHigh: above?.price ?? null,
    nearestLow: below?.price ?? null,
  };
}

const inputKeys = [
  "asset",
  "exchanges",
  "interval",
  "count",
  "swing",
  "break-buffer",
  "tolerance",
  "trend",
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
  const count = numeric("count", input.count ?? "180", 5, 1000);
  if (count < 2 * swing + 2)
    throw new Error("--count must be at least twice --swing plus 2");
  const breakBuffer = numeric(
    "break-buffer",
    input["break-buffer"] ?? "0",
    0,
    5,
    false,
  );
  const tolerance = numeric("tolerance", input.tolerance ?? "0.2", 0, 5, false);
  const trend = input.trend ?? null;
  if (
    trend !== null &&
    trend !== "bullish" &&
    trend !== "bearish" &&
    trend !== "undetermined"
  )
    throw new Error("--trend must be bullish, bearish or undetermined");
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
    trend,
  };
}

interface StructureResult {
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
  trend: Trend | null;
  candles: Candle[];
  analysis: ReturnType<typeof calculateMarketStructure> | null;
}

async function collect(input: Input) {
  const c = parseConfig(input);
  const jobs = c.assets.flatMap((asset) =>
    c.exchanges.flatMap((exchange) =>
      c.windows.map((window) => ({ asset, exchange, ...window })),
    ),
  );
  const results: StructureResult[] = new Array(jobs.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(5, jobs.length) }, async () => {
      while (next < jobs.length) {
        const i = next++;
        const { asset, exchange, interval, start, end } = jobs[i]!;
        const base: StructureResult = {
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
          trend: null,
          candles: [],
          analysis: null,
        };
        try {
          const d = await download({ exchange, asset, interval }, start, end);
          base.missing = d.missing.length;
          const analysis = calculateMarketStructure(d.candles, asset, c);
          const last = d.candles.at(-1);
          const stale = last?.timestamp !== end - INTERVAL_MS[interval];
          let consecutive = 0;
          for (let j = d.candles.length - 1; j >= 0; j--) {
            if (
              d.candles[j]!.timestamp !==
              end - (consecutive + 1) * INTERVAL_MS[interval]
            )
              break;
            consecutive++;
          }
          const error =
            d.error ??
            (!last
              ? "No candles returned"
              : !stale && consecutive < 2 * c.swing + 1
                ? "Not enough consecutive closed candles to detect market structure"
                : undefined);
          const available = !stale && !error && last;
          results[i] = {
            ...base,
            symbol: d.candles[0]?.symbol ?? null,
            stale,
            ...(error ? { error } : {}),
            latest: available
              ? {
                  timestamp: last.timestamp,
                  time: iso(last.timestamp + INTERVAL_MS[interval]),
                  close: last.close,
                }
              : null,
            trend: available ? analysis.trend : null,
            candles: d.candles,
            analysis,
          };
        } catch (error) {
          results[i] = { ...base, error: errorMessage(error) };
        }
      }
    }),
  );
  const summary = c.assets.flatMap((asset) =>
    c.exchanges.map((exchange) => {
      const selected = results.filter(
        (r) => r.asset === asset && r.exchange === exchange,
      );
      const available = selected.filter((r) => r.latest !== null);
      const trends = new Set(available.map((r) => r.trend));
      return {
        asset,
        exchange,
        available: available.length,
        requested: selected.length,
        timeframes: selected.map((r) => ({
          interval: r.interval,
          trend: r.trend,
        })),
        alignment:
          available.length !== selected.length
            ? "incomplete"
            : trends.size === 1 && !trends.has("undetermined")
              ? available[0]!.trend
              : "mixed",
      };
    }),
  );
  const matches = results
    .filter((r) => r.latest && (!c.trend || r.trend === c.trend))
    .map((r) => ({
      exchange: r.exchange,
      asset: r.asset,
      interval: r.interval,
      trend: r.trend,
    }));
  return {
    settings: {
      swing: c.swing,
      breakBuffer: c.breakBuffer,
      tolerance: c.tolerance,
      trend: c.trend,
    },
    results,
    summary,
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
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function fmt(n: number | null | undefined): string {
  if (n == null) return "";
  return String(Number(n.toPrecision(7)));
}

function shown(report: Report): StructureResult[] {
  return report.results.filter(
    (r) =>
      !report.settings.trend || !r.latest || r.trend === report.settings.trend,
  );
}

const headers = [
  "Exchange",
  "Asset",
  "Interval",
  "Close",
  "Structure",
  "Last event",
  "Swing low below",
  "Swing high above",
  "Range",
];

function tableRows(report: Report): string[][] {
  return shown(report).map((r) => [
    r.exchange,
    r.asset,
    r.interval,
    fmt(r.latest?.close),
    r.trend ?? (r.error ? "error: " + r.error : "latest candle missing"),
    r.latest ? r.analysis?.events.at(-1)?.type ?? "" : "",
    r.latest ? fmt(r.analysis?.nearestLow) : "",
    r.latest ? fmt(r.analysis?.nearestHigh) : "",
    r.latest ? r.analysis?.range?.position ?? "" : "",
  ]);
}

function csv(report: Report): string {
  const quote = (v: string | number): string => {
    let s = String(v);
    if (typeof v === "string" && /^[\s]*[=+@-]/.test(s)) s = "'" + s;
    return '"' + s.replaceAll('"', '""') + '"';
  };
  const rows: (string | number)[][] = [
    [
      "exchange",
      "asset",
      "interval",
      "record",
      "type",
      "time",
      "level",
      "candle_or_swing_open",
      "close",
      "previous_trend",
      "trend",
      "swing_ids",
      "status",
      "error",
    ],
  ];
  for (const r of report.results) {
    const status = r.stale ? "stale" : "current";
    rows.push([
      r.exchange,
      r.asset,
      r.interval,
      "summary",
      "",
      r.latest?.time ?? "",
      "",
      "",
      r.latest?.close ?? "",
      "",
      r.trend ?? "",
      "",
      status,
      r.error ?? "",
    ]);
    for (const e of r.analysis?.events ?? []) {
      rows.push([
        r.exchange,
        r.asset,
        r.interval,
        "event",
        e.type,
        e.time,
        e.level,
        e.candleTime,
        e.close,
        e.previousTrend,
        e.trend,
        e.swingIds.join(";"),
        status,
        "",
      ]);
    }
    for (const s of r.analysis?.swings ?? []) {
      rows.push([
        r.exchange,
        r.asset,
        r.interval,
        "swing",
        s.label,
        s.confirmedAt,
        s.price,
        s.time,
        "",
        "",
        "",
        String(s.id),
        s.status,
        "",
      ]);
    }
  }
  return rows.map((row) => row.map(quote).join(",")).join("\n") + "\n";
}

function shortLabel(type: StructureEventType): string {
  if (type.endsWith("bos")) return "BOS";
  if (type.endsWith("choch")) return "CHoCH";
  if (type.endsWith("initial-break")) return "Break";
  return "Sweep";
}

function eventColor(type: StructureEventType): string {
  if (type.includes("sweep")) return "#b45309";
  return type.startsWith("bullish") ? "#047857" : "#be123c";
}

function svg(r: StructureResult): string {
  const width = 1100;
  const height = 560;
  const left = 65;
  const right = 1000;
  const top = 65;
  const bottom = 505;
  const title =
    r.exchange +
    " " +
    r.asset +
    " " +
    r.interval +
    " market structure" +
    (r.trend ? ": " + r.trend : ": current data unavailable");
  const head =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' +
    width +
    " " +
    height +
    '" role="img" aria-label="' +
    esc(title) +
    '"><title>' +
    esc(title) +
    '</title><rect width="100%" height="100%" fill="#ffffff"/>' +
    '<g font-family="Arial, sans-serif" font-size="12" fill="#1f2937">' +
    '<text x="65" y="30" font-size="20" font-weight="bold">' +
    esc(title) +
    "</text>";
  if (!r.candles.length)
    return (
      head +
      '<text x="65" y="90">' +
      esc(r.error ?? "No candles returned") +
      "</text></g></svg>"
    );
  const candles = r.candles;
  const step = INTERVAL_MS[r.interval];
  const start = Date.parse(r.start);
  const number = (Date.parse(r.end) - start) / step;
  const low = Math.min(...candles.map((c) => c.low));
  const high = Math.max(...candles.map((c) => c.high));
  const padding = (high - low) * 0.08 || high * 0.01;
  const min = low - padding;
  const max = high + padding;
  const x = (timestamp: number) =>
    left + ((timestamp - start) / step + 0.5) * ((right - left) / number);
  const y = (price: number) =>
    bottom - ((price - min) / (max - min)) * (bottom - top);
  const parts: string[] = [head];
  for (let i = 0; i <= 5; i++) {
    const price = min + ((max - min) * i) / 5;
    parts.push(
      '<line x1="' +
        left +
        '" x2="' +
        right +
        '" y1="' +
        y(price).toFixed(2) +
        '" y2="' +
        y(price).toFixed(2) +
        '" stroke="#e5e7eb"/><text x="' +
        (right + 8) +
        '" y="' +
        (y(price) + 4).toFixed(2) +
        '">' +
        esc(fmt(price)) +
        "</text>",
    );
  }
  const candleWidth = Math.max(1, ((right - left) / number) * 0.6);
  for (const c of candles) {
    const color = c.close >= c.open ? "#0f766e" : "#64748b";
    const cx = x(c.timestamp);
    parts.push(
      '<line x1="' +
        cx.toFixed(2) +
        '" x2="' +
        cx.toFixed(2) +
        '" y1="' +
        y(c.high).toFixed(2) +
        '" y2="' +
        y(c.low).toFixed(2) +
        '" stroke="' +
        color +
        '"/><rect x="' +
        (cx - candleWidth / 2).toFixed(2) +
        '" y="' +
        y(Math.max(c.open, c.close)).toFixed(2) +
        '" width="' +
        candleWidth.toFixed(2) +
        '" height="' +
        Math.max(1, Math.abs(y(c.open) - y(c.close))).toFixed(2) +
        '" fill="' +
        color +
        '"><title>' +
        esc(
          iso(c.timestamp) +
            " O " +
            fmt(c.open) +
            " H " +
            fmt(c.high) +
            " L " +
            fmt(c.low) +
            " C " +
            fmt(c.close),
        ) +
        "</title></rect>",
    );
  }
  const swings = new Map((r.analysis?.swings ?? []).map((s) => [s.id, s]));
  const events = r.analysis?.events ?? [];
  // Chart the 12 most recent events. JSON and CSV contain every event.
  const labelled = new Set(events.slice(-12));
  for (const e of events.slice(-12)) {
    const origins = e.swingIds
      .map((id) => swings.get(id))
      .filter((s): s is Swing => s !== undefined);
    const origin = origins.find((s) => s.price === e.level) ?? origins[0];
    const color = eventColor(e.type);
    const ex = x(Date.parse(e.candleTime));
    const ey = y(e.level);
    const description = e.type + " at " + fmt(e.level) + ", " + e.time;
    parts.push("<g><title>" + esc(description) + "</title>");
    if (origin)
      parts.push(
        '<line x1="' +
          x(Date.parse(origin.time)).toFixed(2) +
          '" x2="' +
          ex.toFixed(2) +
          '" y1="' +
          ey.toFixed(2) +
          '" y2="' +
          ey.toFixed(2) +
          '" stroke="' +
          color +
          '" stroke-width="1.5"' +
          (e.type.includes("sweep") ? ' stroke-dasharray="5 4"' : "") +
          "/>",
      );
    parts.push(
      '<circle cx="' +
        ex.toFixed(2) +
        '" cy="' +
        ey.toFixed(2) +
        '" r="3.5" fill="' +
        color +
        '"/>',
    );
    if (labelled.has(e)) {
      const upper =
        e.type.startsWith("bullish") || e.type.startsWith("buy-side");
      const eventCandle = candles.find(
        (c) => iso(c.timestamp) === e.candleTime,
      );
      const labelY = upper
        ? y(eventCandle?.high ?? e.level) - 9
        : y(eventCandle?.low ?? e.level) + 17;
      parts.push(
        '<text x="' +
          ex.toFixed(2) +
          '" y="' +
          labelY.toFixed(2) +
          '" text-anchor="middle" fill="' +
          color +
          '" stroke="#ffffff" stroke-width="3" paint-order="stroke">' +
          shortLabel(e.type) +
          "</text>",
      );
    }
    parts.push("</g>");
  }
  if (r.latest && r.analysis) {
    for (const cluster of r.analysis.liquidity) {
      const price = (cluster.lower + cluster.upper) / 2;
      parts.push(
        '<line x1="' +
          (right - 100) +
          '" x2="' +
          right +
          '" y1="' +
          y(price).toFixed(2) +
          '" y2="' +
          y(price).toFixed(2) +
          '" stroke="#6d28d9" stroke-width="2" stroke-dasharray="3 3"><title>' +
          esc(
            cluster.kind +
              ": " +
              fmt(cluster.lower) +
              " to " +
              fmt(cluster.upper),
          ) +
          "</title></line>",
      );
    }
  }
  for (let i = 0; i <= 4; i++) {
    const time = start + Math.floor(((number - 1) * i) / 4) * step;
    parts.push(
      '<text x="' +
        x(time).toFixed(2) +
        '" y="528" text-anchor="middle">' +
        esc(
          r.interval === "1d"
            ? iso(time).slice(0, 10)
            : iso(time).slice(0, 16).replace("T", " "),
        ) +
        "</text>",
    );
  }
  parts.push(
    '<text x="65" y="551">UTC. Green: bullish break. Red: bearish break. Dashed orange: liquidity sweep. Purple: active equal highs or lows. Shows the latest 12 events.</text></g></svg>',
  );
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
  if (format === "json") return JSON.stringify(report, null, 2) + "\n";
  if (format === "csv") return csv(report);
  if (format === "svg") {
    let selected: StructureResult | undefined = shown(report)[0] ?? report.results[0];
    if (chart) {
      selected = report.results.find(
        (r) =>
          chart === r.exchange ||
          chart === r.exchange + ":" + r.asset ||
          chart === r.exchange + ":" + r.asset + ":" + r.interval,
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
  const sections = shown(report)
    .map((r) => {
      const title = r.exchange + " " + r.asset + " " + r.interval;
      const events = (r.analysis?.events ?? []).slice(-15).reverse();
      return (
        "<section><h2>" +
        esc(title) +
        "</h2>" +
        (r.missing
          ? "<p>Missing candles: " +
            r.missing +
            ". The analysis restarted after each gap.</p>"
          : "") +
        (r.error ? "<p>" + esc(r.error) + "</p>" : "") +
        svg(r) +
        "<h3>Recent events</h3>" +
        (events.length
          ? htmlTable(
              ["Closed at (UTC)", "Event", "Level", "Close"],
              events.map((e) => [e.time, e.type, fmt(e.level), fmt(e.close)]),
            )
          : "<p>No structure breaks or liquidity sweeps detected.</p>") +
        "</section>"
      );
    })
    .join("");
  return (
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Crypto market structure and liquidity sweeps</title><style>body{font-family:Arial,sans-serif;max-width:1200px;margin:24px auto;padding:0 16px;color:#1f2937}table{border-collapse:collapse;width:100%;font-size:14px}th,td{border-bottom:1px solid #ddd;padding:8px;text-align:left}svg{width:100%;height:auto}.scroll{overflow:auto}section{margin-top:40px}</style></head><body><h1>Crypto market structure and liquidity sweeps</h1><div class="scroll">' +
    htmlTable(headers, tableRows(report)) +
    "</div>" +
    sections +
    "</body></html>\n"
  );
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
      "Usage: node crypto-market-structure-api.mts [watch|serve] [options]\nOptions: " +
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
        if (url.pathname !== "/" && url.pathname !== "/api/market-structure") {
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
      console.error("Market structure dashboard: http://127.0.0.1:" + port);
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
            for (const event of r.analysis?.events ?? []) {
              const t = Date.parse(event.candleTime);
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
                time: iso(current + INTERVAL_MS[r.interval]),
                interval: r.interval,
                trend: r.trend,
                close: r.latest.close,
                nearestHigh: r.analysis?.nearestHigh ?? null,
                nearestLow: r.analysis?.nearestLow ?? null,
                range: r.analysis?.range ?? null,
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
