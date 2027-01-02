import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";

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

const { values: v, positionals } = parseArgs({
  allowPositionals: true,
  strict: true,
  options: {
    exchanges: { type: "string" },
    assets: { type: "string" },
    interval: { type: "string", default: "1h" },
    count: { type: "string", default: "168" },
    window: { type: "string", default: "24" },
    base: { type: "string", default: "BTC" },
    other: { type: "string", default: "ETH" },
    out: { type: "string" },
    input: { type: "string" },
    format: { type: "string", default: "table" },
    save: { type: "string" },
    port: { type: "string", default: "8799" },
    seconds: { type: "string", default: "300" },
    help: { type: "boolean", default: false },
  },
});

interface Data {
  exchange: Exchange;
  asset: string;
  symbol: string;
  closes: [number, number][];
}
interface Dataset {
  interval: Interval;
  start: number;
  end: number;
  data: Data[];
  errors: { exchange: Exchange; asset: string; error: string }[];
}
interface Statistics {
  observations: number;
  correlation: number | null;
  beta: number | null;
}

const usage = `Usage: node crypto-correlation-api.mts <matrix|exchanges|rolling|serve> [options]
  --exchanges hyperliquid,binance  Exchanges to read
  --assets BTC,ETH,SOL             Assets, up to 8
  --interval 1h                    1m, 5m, 15m, 1h, 4h or 1d
  --count 168                      Number of returns, from 10 to 168
  --base BTC --other ETH           Pair for exchanges and rolling reports
  --window 24                      Rolling window in returns
  --format table|json|csv           Output format
  --out correlation.csv            Write output to a new file
  --save candles.json              Save downloaded candles to a new file
  --input candles.json             Reuse saved candles without network requests
  --port 8799 --seconds 300         Local dashboard port and duration`;

function record(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}
function intOption(
  text: string,
  name: string,
  min: number,
  max: number,
): number {
  const n = Number(text);
  if (!/^\d+$/.test(text) || !Number.isInteger(n) || n < min || n > max) {
    throw new Error(
      "--" + name + " must be an integer from " + min + " to " + max,
    );
  }
  return n;
}
function list(text: string): string[] {
  const items = [...new Set(text.split(",").map((s) => s.trim()))];
  if (items.some((s) => !s))
    throw new Error("Lists cannot contain empty values");
  return items;
}
function assetName(text: string): string {
  const value = text.toUpperCase();
  if (!/^[A-Z0-9]{1,20}$/.test(value))
    throw new Error("Invalid asset: " + text);
  return value;
}

async function collect(
  exchanges: Exchange[],
  assets: string[],
  interval: Interval,
  count: number,
): Promise<Dataset> {
  const step = INTERVAL_MS[interval];
  const end = Math.floor(Date.now() / step) * step;
  const start = end - (count + 1) * step;
  const data: Data[] = [];
  const errors: Dataset["errors"] = [];
  await Promise.all(
    exchanges.map(async (exchange) => {
      for (const asset of assets) {
        const result = await download(
          { exchange, asset, interval },
          start,
          end,
        );
        if (result.error) {
          errors.push({ exchange, asset, error: result.error });
          continue;
        }
        const closes: [number, number][] = result.candles
          .filter((c) => c.close > 0)
          .map((c) => [c.timestamp, c.close]);
        if (closes.length === 0) {
          errors.push({ exchange, asset, error: "No closed candles returned" });
          continue;
        }
        data.push({
          exchange,
          asset,
          symbol: result.candles[0]?.symbol ?? asset,
          closes,
        });
      }
    }),
  );
  data.sort(
    (a, b) =>
      exchanges.indexOf(a.exchange) - exchanges.indexOf(b.exchange) ||
      assets.indexOf(a.asset) - assets.indexOf(b.asset),
  );
  return { interval, start, end, data, errors };
}

async function load(path: string): Promise<Dataset> {
  const x: unknown = JSON.parse(await readFile(path, "utf8"));
  if (
    !record(x) ||
    typeof x.interval !== "string" ||
    !isInterval(x.interval) ||
    typeof x.start !== "number" ||
    typeof x.end !== "number" ||
    !Array.isArray(x.data) ||
    !Array.isArray(x.errors)
  )
    throw new Error("--input must be a file created with --save");
  const data: Data[] = x.data.map((d: unknown) => {
    if (
      !record(d) ||
      typeof d.exchange !== "string" ||
      !isExchange(d.exchange) ||
      typeof d.asset !== "string" ||
      typeof d.symbol !== "string" ||
      !Array.isArray(d.closes)
    )
      throw new Error("Invalid saved candle series");
    const closes: [number, number][] = d.closes.map((c: unknown) => {
      if (
        !Array.isArray(c) ||
        c.length !== 2 ||
        typeof c[0] !== "number" ||
        typeof c[1] !== "number" ||
        !Number.isFinite(c[0]) ||
        !Number.isFinite(c[1]) ||
        c[1] <= 0
      )
        throw new Error("Invalid saved candle");
      return [c[0], c[1]];
    });
    return { exchange: d.exchange, asset: d.asset, symbol: d.symbol, closes };
  });
  // Saved errors describe the original download.
  const errors: Dataset["errors"] = x.errors.map((e: unknown) => {
    if (
      !record(e) ||
      typeof e.exchange !== "string" ||
      !isExchange(e.exchange) ||
      typeof e.asset !== "string" ||
      typeof e.error !== "string"
    )
      throw new Error("Invalid saved error");
    return { exchange: e.exchange, asset: e.asset, error: e.error };
  });
  return { interval: x.interval, start: x.start, end: x.end, data, errors };
}

function returns(d: Data, interval: Interval): Map<number, number> {
  const step = INTERVAL_MS[interval];
  const closes = new Map(d.closes);
  const result = new Map<number, number>();
  for (const [time, close] of closes) {
    const previous = closes.get(time - step);
    if (previous !== undefined) result.set(time, Math.log(close / previous));
  }
  return result;
}

function statistics(a: number[], b: number[]): Statistics {
  const n = a.length;
  if (n !== b.length) throw new Error("Return series have different lengths");
  if (n < 3) return { observations: n, correlation: null, beta: null };
  const meanA = a.reduce((s, x) => s + x, 0) / n;
  const meanB = b.reduce((s, x) => s + x, 0) / n;
  let aa = 0,
    bb = 0,
    ab = 0;
  for (let i = 0; i < n; i++) {
    const da = (a[i] ?? 0) - meanA;
    const db = (b[i] ?? 0) - meanB;
    aa += da * da;
    bb += db * db;
    ab += da * db;
  }
  return {
    observations: n,
    correlation:
      aa > 0 && bb > 0
        ? Math.max(-1, Math.min(1, ab / Math.sqrt(aa * bb)))
        : null,
    beta: aa > 0 ? ab / aa : null,
  };
}

function compare(a: Data, b: Data, interval: Interval): Statistics {
  const x = returns(a, interval),
    y = returns(b, interval);
  const first: number[] = [],
    second: number[] = [];
  for (const [time, value] of x) {
    const other = y.get(time);
    if (other !== undefined) {
      first.push(value);
      second.push(other);
    }
  }
  return statistics(first, second);
}
function rounded(n: number | null): number | null {
  return n === null ? null : Number(n.toFixed(4));
}

interface Pair {
  base: string;
  other: string;
  window: number;
}
function find(
  ds: Dataset,
  exchange: Exchange,
  asset: string,
): Data | undefined {
  return ds.data.find((d) => d.exchange === exchange && d.asset === asset);
}
function report(ds: Dataset, command: string, pair: Pair): Row[] {
  const rows: Row[] = [];
  const exchanges = EXCHANGES.filter((e) =>
    ds.data.some((d) => d.exchange === e),
  );
  if (command === "matrix" || command === "serve") {
    for (const exchange of exchanges) {
      const series = ds.data.filter((d) => d.exchange === exchange);
      for (const a of series) {
        const row: Row = { exchange, asset: a.asset };
        for (const b of series) {
          row[b.asset] = rounded(compare(a, b, ds.interval).correlation);
        }
        rows.push(row);
      }
    }
  } else if (command === "exchanges") {
    for (const exchange of exchanges) {
      const a = find(ds, exchange, pair.base);
      const b = find(ds, exchange, pair.other);
      if (!a || !b) continue;
      const s = compare(a, b, ds.interval);
      rows.push({
        exchange,
        market: MARKETS[exchange],
        base: a.symbol,
        other: b.symbol,
        observations: s.observations,
        correlation: rounded(s.correlation),
        beta: rounded(s.beta),
      });
    }
  } else if (command === "rolling") {
    const step = INTERVAL_MS[ds.interval];
    for (const exchange of exchanges) {
      const a = find(ds, exchange, pair.base);
      const b = find(ds, exchange, pair.other);
      if (!a || !b) continue;
      const x = returns(a, ds.interval),
        y = returns(b, ds.interval);
      for (let end = ds.start + pair.window * step; end < ds.end; end += step) {
        const first: number[] = [],
          second: number[] = [];
        for (let i = 0; i < pair.window; i++) {
          const time = end - i * step;
          const p = x.get(time),
            q = y.get(time);
          if (p === undefined || q === undefined) break;
          first.push(p);
          second.push(q);
        }
        if (first.length !== pair.window) continue;
        const s = statistics(first, second);
        rows.push({
          time: new Date(end + step).toISOString(),
          exchange,
          base: pair.base,
          other: pair.other,
          observations: s.observations,
          correlation: rounded(s.correlation),
          beta: rounded(s.beta),
        });
      }
    }
  }
  return rows;
}

function csv(rows: Row[]): string {
  const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  if (!columns.length) return "";
  const escape = (x: Row[string] | undefined): string => {
    const s = x === null || x === undefined ? "" : String(x);
    return /[",\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
  };
  return (
    [
      columns.map(escape).join(","),
      ...rows.map((r) => columns.map((c) => escape(r[c])).join(",")),
    ].join("\n") + "\n"
  );
}

const html = `<!doctype html>
<html lang="en-GB"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Crypto return correlations</title>
<style>
body{font:15px system-ui;margin:2rem;color:#222}th,td{border:1px solid #ddd;padding:.6rem;text-align:center}
table{border-collapse:collapse}main{overflow:auto;margin-top:1rem}
</style>
<h1>Crypto return correlations</h1><p id="period"></p>
<label>Exchange <select id="exchange"></select></label>
<main id="main"></main><p id="errors"></p>
<script>
async function load(){
const response=await fetch("/api/correlations");const d=await response.json();
document.getElementById("period").textContent=d.interval+" candles, "+new Date(d.start).toISOString()+" to "+new Date(d.end).toISOString()+" (end exclusive)";
const select=document.getElementById("exchange");
const exchanges=[...new Set(d.matrix.map(r=>r.exchange))];
for(const e of exchanges){const o=document.createElement("option");o.value=e;o.textContent=e;select.append(o)}
function draw(){
const rows=d.matrix.filter(r=>r.exchange===select.value);const root=document.getElementById("main");root.replaceChildren();
const table=document.createElement("table");const assets=rows.map(r=>r.asset);
const head=table.createTHead().insertRow();for(const name of ["",...assets]){const th=document.createElement("th");th.textContent=name;head.append(th)}
const body=table.createTBody();for(const r of rows){const tr=body.insertRow();const th=document.createElement("th");th.textContent=r.asset;tr.append(th);
for(const a of assets){const td=tr.insertCell();const value=r[a];td.textContent=value===null||value===undefined?"n/a":Number(value).toFixed(2);
if(typeof value==="number")td.style.background=value>=0?"rgba(52,120,200,"+(Math.abs(value)*.45)+")":"rgba(217,83,79,"+(Math.abs(value)*.45)+")"}}
root.append(table)}
select.addEventListener("change",draw);draw();
document.getElementById("errors").textContent=d.errors.map(e=>e.exchange+" "+e.asset+": "+e.error).join("; ");
}
load().catch(e=>{document.getElementById("errors").textContent=String(e)});
</script></html>`;

async function serve(ds: Dataset, pair: Pair): Promise<void> {
  const port = intOption(v.port ?? "8799", "port", 1, 65535);
  const seconds = intOption(v.seconds ?? "300", "seconds", 1, 86400);
  const body = JSON.stringify({
    interval: ds.interval,
    start: ds.start,
    end: ds.end,
    matrix: report(ds, "matrix", pair),
    pairs: report(ds, "exchanges", pair),
    errors: ds.errors,
  });
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/") {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(html);
    } else if (url.pathname === "/api/correlations") {
      res.setHeader("Content-Type", "application/json");
      res.end(body);
    } else {
      res.statusCode = 404;
      res.end("Not found");
    }
  });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(stop, seconds * 1000);
    function stop() {
      clearTimeout(timer);
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
      server.closeAllConnections();
      server.close();
      resolve();
    }
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
    server.on("error", (e) => {
      stop();
      reject(e);
    });
    server.listen(port, "127.0.0.1", () => {
      console.error("Dashboard: http://127.0.0.1:" + port);
    });
  });
}

async function main(): Promise<void> {
  const command = positionals[0];
  if (v.help || !command) {
    console.log(usage);
    return;
  }
  if (
    positionals.length > 1 ||
    !["matrix", "exchanges", "rolling", "serve"].includes(command)
  ) {
    throw new Error(usage);
  }
  const format = v.format ?? "table";
  if (!["table", "json", "csv"].includes(format)) {
    throw new Error("--format must be table, json or csv");
  }
  const pair: Pair = {
    base: assetName(v.base ?? "BTC"),
    other: assetName(v.other ?? "ETH"),
    window: intOption(v.window ?? "24", "window", 3, 168),
  };
  let ds: Dataset;
  if (v.input) {
    if (v.exchanges || v.assets)
      throw new Error("Saved data already defines exchanges and assets");
    ds = await load(v.input);
  } else {
    const interval = v.interval ?? "1h";
    if (!isInterval(interval))
      throw new Error("--interval must be 1m, 5m, 15m, 1h, 4h or 1d");
    const count = intOption(v.count ?? "168", "count", 10, 168);
    const fallback =
      command === "matrix"
        ? ["hyperliquid"]
        : command === "rolling"
          ? ["hyperliquid"]
          : EXCHANGES;
    const exchanges = list(
      v.exchanges?.toLowerCase() ?? fallback.join(","),
    ).map((e) => {
      if (!isExchange(e))
        throw new Error(
          "Unknown exchange: " + e + ". Use " + EXCHANGES.join(", "),
        );
      return e;
    });
    const assets =
      command === "exchanges" || command === "rolling"
        ? [...new Set([pair.base, pair.other])]
        : list(v.assets ?? "BTC,ETH,SOL,HYPE").map(assetName);
    if (
      (command === "exchanges" || command === "rolling") &&
      v.assets !== undefined
    )
      throw new Error("Use --base and --other for this command");
    if (assets.length < 2 || assets.length > 8) {
      throw new Error("Select between 2 and 8 different assets");
    }
    ds = await collect(exchanges, assets, interval, count);
  }
  for (const e of ds.errors)
    console.error(e.exchange + " " + e.asset + ": " + e.error);
  for (const d of ds.data) {
    const expected =
      Math.round((ds.end - ds.start) / INTERVAL_MS[ds.interval]) - 1;
    const actual = returns(d, ds.interval).size;
    if (actual < expected) {
      console.error(
        d.exchange +
          " " +
          d.asset +
          ": " +
          actual +
          " of " +
          expected +
          " returns available",
      );
    }
  }
  if (ds.errors.length) process.exitCode = 1;
  if (!ds.data.length) throw new Error("No candle data available");
  if (v.save) {
    await writeFile(v.save, JSON.stringify(ds, null, 2) + "\n", { flag: "wx" });
    console.error("Saved candles to " + v.save);
  }
  if (command === "serve") {
    if (v.out) throw new Error("serve does not support --out");
    return serve(ds, pair);
  }
  const rows = report(ds, command, pair);
  if (!rows.length) throw new Error("No matching data for this report");
  const output =
    format === "csv" ? csv(rows) : JSON.stringify(rows, null, 2) + "\n";
  if (v.out) {
    await writeFile(v.out, output, { flag: "wx" });
    console.error("Saved " + v.out);
  } else if (format === "table") {
    console.table(rows);
  } else {
    process.stdout.write(output);
  }
}

main()
  .then(() => process.exit(process.exitCode ?? 0))
  .catch((e: unknown) => {
    console.error(errorMessage(e));
    process.exit(1);
  });
