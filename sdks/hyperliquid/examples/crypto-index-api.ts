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
    weights: { type: "string" },
    interval: { type: "string" },
    count: { type: "string" },
    rebalance: { type: "string", default: "0" },
    base: { type: "string", default: "1000" },
    "min-exchanges": { type: "string", default: "1" },
    out: { type: "string" },
    input: { type: "string" },
    format: { type: "string", default: "table" },
    save: { type: "string" },
    port: { type: "string", default: "8800" },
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
  assets?: string[];
  exchanges?: Exchange[];
  data: Data[];
  errors: { exchange: Exchange; asset: string; error: string }[];
}

const usage = `Usage: node crypto-index-api.mts <summary|history|constituents|serve> [options]
  --exchanges all                   One exchange, a comma-separated list, or all
  --assets BTC,ETH,SOL              Between 2 and 8 assets
  --weights BTC:50,ETH:30,SOL:20    Relative weights. Default: equal weights
  --interval 1h                     1m, 5m, 15m, 1h, 4h or 1d
  --count 168                       Number of intervals, from 2 to 168
  --rebalance 24                    Reset weights every 24 intervals. Default: 0, never
  --base 1000                       Initial index value
  --min-exchanges 3                 Minimum sources per asset for the composite
  --format table|json|csv           Output format
  --out index.csv                   Write output to a new file
  --save candles.json               Save downloaded candles to a new file
  --input candles.json              Reuse saved candles without network requests
  --port 8800 --seconds 300         Local dashboard port and duration`;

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

  const loaded: Dataset = {
    interval: x.interval,
    start: x.start,
    end: x.end,
    data,
    errors,
  };
  if (x.assets !== undefined) {
    if (!Array.isArray(x.assets)) throw new Error("Invalid saved assets");
    loaded.assets = x.assets.map((a: unknown) => {
      if (typeof a !== "string") throw new Error("Invalid saved asset");
      return assetName(a);
    });
    if (new Set(loaded.assets).size !== loaded.assets.length)
      throw new Error("Duplicate saved assets");
  }
  if (x.exchanges !== undefined) {
    if (!Array.isArray(x.exchanges)) throw new Error("Invalid saved exchanges");
    loaded.exchanges = x.exchanges.map((e: unknown) => {
      if (typeof e !== "string" || !isExchange(e))
        throw new Error("Invalid saved exchange");
      return e;
    });
    if (new Set(loaded.exchanges).size !== loaded.exchanges.length)
      throw new Error("Duplicate saved exchanges");
  }
  return loaded;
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

interface IndexPoint {
  time: number;
  value: number;
  changePercent: number;
  drawdownPercent: number;
  weights: number[];
  contributions: number[];
  rebalanced: boolean;
}
interface IndexResult {
  name: string;
  points: IndexPoint[];
  missing: number;
  error?: string;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const right = sorted[mid];
  if (right === undefined) throw new Error("Cannot calculate an empty median");
  if (sorted.length % 2 === 1) return right;
  return ((sorted[mid - 1] ?? right) + right) / 2;
}

const round = (n: number): number => Number(n.toFixed(4));

function parseWeights(assets: string[], text?: string): number[] {
  const weights = new Map<string, number>();
  if (text === undefined) return assets.map(() => 1 / assets.length);
  for (const entry of text.split(",")) {
    const parts = entry.split(":");
    const asset = parts[0]?.trim().toUpperCase() ?? "";
    const raw = parts[1]?.trim() ?? "";
    const weight = Number(raw);
    if (
      parts.length !== 2 ||
      !assets.includes(asset) ||
      weights.has(asset) ||
      raw === "" ||
      !Number.isFinite(weight) ||
      weight <= 0
    ) {
      throw new Error(
        "Use positive weights such as --weights BTC:50,ETH:30,SOL:20, with each selected asset once",
      );
    }
    weights.set(asset, weight);
  }
  if (weights.size !== assets.length) {
    throw new Error("--weights must include every selected asset");
  }
  const values = assets.map((a) => weights.get(a) ?? 0);
  const total = values.reduce((a, b) => a + b, 0);
  if (!Number.isFinite(total)) throw new Error("Weights are too large");
  return values.map((w) => w / total);
}

function timesOf(ds: Dataset): number[] {
  const step = INTERVAL_MS[ds.interval];
  if (
    !Number.isFinite(ds.start) ||
    !Number.isFinite(ds.end) ||
    ds.end <= ds.start ||
    (ds.end - ds.start) / step > 1000 ||
    (ds.end - ds.start) % step !== 0
  ) {
    throw new Error("Invalid candle time range");
  }
  const times: number[] = [];
  for (let t = ds.start; t < ds.end; t += step) times.push(t);
  return times;
}

function exchangePrices(
  ds: Dataset,
  exchange: Exchange,
  assets: string[],
): (number[] | null)[] {
  const maps = assets.map(
    (asset) =>
      new Map(
        ds.data.find((d) => d.exchange === exchange && d.asset === asset)
          ?.closes ?? [],
      ),
  );
  return maps[0] === undefined
    ? []
    : timesOf(ds).map((time) => {
        const values: number[] = [];
        for (const map of maps) {
          const value = map.get(time);
          if (value === undefined) return null;
          values.push(value);
        }
        return values;
      });
}

function compositePrices(
  ds: Dataset,
  exchanges: Exchange[],
  assets: string[],
  minimum: number,
): (number[] | null)[] {
  const times = timesOf(ds);
  const base = times[0];
  if (base === undefined) return [];
  const series = assets.map((asset) =>
    exchanges.flatMap((exchange) => {
      const d = ds.data.find(
        (x) => x.exchange === exchange && x.asset === asset,
      );
      if (!d) return [];
      const closes = new Map(d.closes);
      const initial = closes.get(base);
      return initial === undefined ? [] : [{ closes, initial }];
    }),
  );
  return times.map((time) => {
    const values: number[] = [];
    for (const sources of series) {
      const relative: number[] = [];
      for (const source of sources) {
        const price = source.closes.get(time);
        if (price !== undefined) relative.push(price / source.initial);
      }
      if (relative.length < minimum) return null;
      values.push(median(relative));
    }
    return values;
  });
}

function calculate(
  name: string,
  prices: (number[] | null)[],
  ds: Dataset,
  target: number[],
  rebalance: number,
  baseValue: number,
): IndexResult {
  const times = timesOf(ds);
  const missing = prices.filter((p) => p === null).length;
  if (!prices.length || missing > 0) {
    return {
      name,
      points: [],
      missing,
      error: missing + " of " + times.length + " candles are incomplete",
    };
  }
  let previous = prices[0];
  if (!previous) throw new Error("Missing initial candle");
  let weights = [...target];
  let value = baseValue;
  let peak = baseValue;
  const contributions = target.map(() => 0);
  const points: IndexPoint[] = [];

  for (let i = 0; i < prices.length; i++) {
    const current = prices[i];
    const time = times[i];
    if (!current || time === undefined) throw new Error("Missing candle");
    let rebalanced = false;
    if (i > 0) {
      const grown = current.map((price, j) => {
        const before = previous?.[j];
        if (before === undefined) throw new Error("Missing previous price");
        return (weights[j] ?? 0) * (price / before);
      });
      const total = grown.reduce((a, b) => a + b, 0);
      grown.forEach((g, j) => {
        contributions[j] =
          (contributions[j] ?? 0) + value * (g - (weights[j] ?? 0));
      });
      value *= total;
      weights = grown.map((g) => g / total);
      if (rebalance > 0 && i % rebalance === 0) {
        weights = [...target];
        rebalanced = true;
      }
    }
    peak = Math.max(peak, value);
    points.push({
      time: time + INTERVAL_MS[ds.interval],
      value,
      changePercent: (value / baseValue - 1) * 100,
      drawdownPercent: (value / peak - 1) * 100,
      weights: [...weights],
      contributions: [...contributions],
      rebalanced,
    });
    previous = current;
  }
  return { name, points, missing: 0 };
}

function escapeHtml(x: unknown): string {
  return String(x ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function htmlTable(rows: Row[]): string {
  if (!rows.length) return "<p>No data</p>";
  const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  return (
    "<table><thead><tr>" +
    columns.map((c) => "<th>" + escapeHtml(c) + "</th>").join("") +
    "</tr></thead><tbody>" +
    rows
      .map(
        (r) =>
          "<tr>" +
          columns.map((c) => "<td>" + escapeHtml(r[c]) + "</td>").join("") +
          "</tr>",
      )
      .join("") +
    "</tbody></table>"
  );
}

function chart(results: IndexResult[]): string {
  const available = results.filter((r) => r.points.length);
  if (!available.length) return "";
  const values = available.flatMap((r) => r.points.map((p) => p.value));
  const min = Math.min(...values);
  const max = Math.max(...values);
  const range = max - min || 1;
  const colours = [
    "#111827",
    "#2563eb",
    "#dc2626",
    "#059669",
    "#9333ea",
    "#d97706",
    "#0891b2",
    "#db2777",
    "#65a30d",
    "#4f46e5",
    "#78716c",
  ];
  const lines = available.map((r, i) => {
    const points = r.points
      .map((p, j) => {
        const x = 10 + (780 * j) / Math.max(1, r.points.length - 1);
        const y = 290 - (280 * (p.value - min)) / range;
        return x.toFixed(2) + "," + y.toFixed(2);
      })
      .join(" ");
    return (
      '<polyline fill="none" stroke="' +
      colours[i % colours.length] +
      '" stroke-width="2" points="' +
      points +
      '"><title>' +
      escapeHtml(r.name) +
      "</title></polyline>"
    );
  });
  return (
    "<p>Chart range: " +
    round(min) +
    " to " +
    round(max) +
    "</p>" +
    '<svg viewBox="0 0 800 300" role="img" aria-label="Crypto index history" style="width:100%;max-width:1000px">' +
    lines.join("") +
    "</svg><p>" +
    available
      .map(
        (r, i) =>
          '<span style="color:' +
          colours[i % colours.length] +
          ';margin-right:1rem">' +
          escapeHtml(r.name) +
          "</span>",
      )
      .join("") +
    "</p>"
  );
}

async function main(): Promise<void> {
  const command = positionals[0];
  if (v.help || !command) {
    console.log(usage);
    return;
  }
  if (
    positionals.length !== 1 ||
    !["summary", "history", "constituents", "serve"].includes(command)
  ) {
    throw new Error(usage);
  }
  const format = v.format ?? "table";
  if (!["table", "json", "csv"].includes(format)) {
    throw new Error("--format must be table, json or csv");
  }
  if (v.out && format === "table") {
    throw new Error("Use --format json or --format csv with --out");
  }
  if (v.input && v.save) throw new Error("Use either --input or --save");

  let ds: Dataset;
  if (v.input) {
    if (v.exchanges || v.assets) {
      throw new Error("Saved data already defines exchanges and assets");
    }
    ds = await load(v.input);
  } else {
    const interval = v.interval ?? "1h";
    if (!isInterval(interval)) {
      throw new Error("--interval must be 1m, 5m, 15m, 1h, 4h or 1d");
    }
    const count = intOption(v.count ?? "168", "count", 2, 168);
    const selected =
      v.exchanges?.toLowerCase() ??
      (command === "summary" || command === "serve"
        ? EXCHANGES.join(",")
        : "hyperliquid");
    const exchanges = list(
      selected === "all" ? EXCHANGES.join(",") : selected,
    ).map((e) => {
      if (!isExchange(e)) {
        throw new Error(
          "Unknown exchange: " + e + ". Use " + EXCHANGES.join(", "),
        );
      }
      return e;
    });
    const assets = list(v.assets ?? "BTC,ETH,SOL").map(assetName);
    if (assets.length < 2 || assets.length > 8) {
      throw new Error("Select between 2 and 8 different assets");
    }
    // Validate weights before making network requests.
    parseWeights(assets, v.weights);
    ds = await collect(exchanges, assets, interval, count);
    ds.assets = assets;
    ds.exchanges = exchanges;
  }

  const assets = ds.assets ?? [...new Set(ds.data.map((d) => d.asset))];
  if (assets.length < 2 || assets.length > 8) {
    for (const e of ds.errors)
      console.error(e.exchange + " " + e.asset + ": " + e.error);
    throw new Error("The dataset needs between 2 and 8 assets");
  }
  const exchanges =
    ds.exchanges ??
    EXCHANGES.filter((e) => ds.data.some((d) => d.exchange === e));
  const weights = parseWeights(assets, v.weights);
  const rebalance = intOption(v.rebalance ?? "0", "rebalance", 0, 168);
  const baseValue = intOption(v.base ?? "1000", "base", 1, 1_000_000);
  const minimum = intOption(v["min-exchanges"] ?? "1", "min-exchanges", 1, 10);

  const results = exchanges.map((exchange) =>
    calculate(
      exchange,
      exchangePrices(ds, exchange, assets),
      ds,
      weights,
      rebalance,
      baseValue,
    ),
  );
  if (exchanges.length > 1) {
    results.push(
      calculate(
        "composite",
        compositePrices(ds, exchanges, assets, minimum),
        ds,
        weights,
        rebalance,
        baseValue,
      ),
    );
  }

  for (const e of ds.errors) {
    console.error(e.exchange + " " + e.asset + ": " + e.error);
  }
  for (const r of results) {
    if (r.error) console.error(r.name + ": " + r.error);
  }
  if (ds.errors.length || results.some((r) => r.error)) process.exitCode = 1;

  const report = (kind: string): Row[] => {
    if (kind === "summary") {
      return results.map((r) => {
        const first = r.points[0];
        const last = r.points.at(-1);
        return {
          source: r.name,
          market: isExchange(r.name) ? MARKETS[r.name] : "combined",
          from: first ? new Date(first.time).toISOString() : null,
          to: last ? new Date(last.time).toISOString() : null,
          index: last ? round(last.value) : null,
          changePercent: last ? round(last.changePercent) : null,
          maxDrawdownPercent: last
            ? round(Math.min(...r.points.map((p) => p.drawdownPercent)))
            : null,
          status: r.error ?? "complete",
        };
      });
    }
    if (kind === "history") {
      return results.flatMap((r) =>
        r.points.map((p) => ({
          source: r.name,
          time: new Date(p.time).toISOString(),
          index: round(p.value),
          changePercent: round(p.changePercent),
          drawdownPercent: round(p.drawdownPercent),
          rebalanced: p.rebalanced,
        })),
      );
    }
    return results.flatMap((r) => {
      const last = r.points.at(-1);
      if (!last) return [];
      return assets.map((asset, i) => ({
        source: r.name,
        asset,
        targetWeightPercent: round((weights[i] ?? 0) * 100),
        finalWeightPercent: round((last.weights[i] ?? 0) * 100),
        contributionPoints: round(last.contributions[i] ?? 0),
      }));
    });
  };

  if (v.save) {
    await writeFile(v.save, JSON.stringify(ds, null, 2) + "\n", { flag: "wx" });
    console.error("Saved candles to " + v.save);
  }
  if (!results.some((r) => r.points.length)) {
    throw new Error("No complete index could be calculated");
  }

  if (command === "serve") {
    if (v.out) throw new Error("serve does not support --out");
    const port = intOption(v.port ?? "8800", "port", 1, 65535);
    const seconds = intOption(v.seconds ?? "300", "seconds", 1, 86400);
    const summaries = report("summary");
    const histories = report("history");
    const constituents = report("constituents");
    const page =
      '<!doctype html><html lang="en-GB"><head><meta charset="utf-8">' +
      '<meta name="viewport" content="width=device-width,initial-scale=1">' +
      "<title>Crypto index</title><style>body{font-family:system-ui;margin:2rem}" +
      "table{border-collapse:collapse}td,th{border:1px solid #ccc;padding:.4rem}" +
      "section{overflow:auto}</style></head><body><h1>Crypto index</h1>" +
      "<p>" +
      escapeHtml(assets.join(", ")) +
      " | " +
      escapeHtml(ds.interval) +
      ' | <a href="/api/index">JSON</a> | <a href="/api/history.csv">CSV</a></p>' +
      chart(results) +
      "<section><h2>Summary</h2>" +
      htmlTable(summaries) +
      "</section><section><h2>Constituents</h2>" +
      htmlTable(constituents) +
      "</section></body></html>";
    await new Promise<void>((resolve, reject) => {
      const server = createServer((req, res) => {
        if (req.method !== "GET") {
          res.writeHead(405).end();
          return;
        }
        const path = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
        if (path === "/") {
          res.writeHead(200, {
            "Content-Type": "text/html; charset=utf-8",
            "Content-Security-Policy":
              "default-src 'none'; style-src 'unsafe-inline'",
          });
          res.end(page);
        } else if (path === "/api/index") {
          res.writeHead(200, {
            "Content-Type": "application/json; charset=utf-8",
          });
          res.end(
            JSON.stringify({
              summary: summaries,
              history: histories,
              constituents,
            }),
          );
        } else if (path === "/api/history.csv") {
          res.writeHead(200, { "Content-Type": "text/csv; charset=utf-8" });
          res.end(csv(histories));
        } else {
          res.writeHead(404).end();
        }
      });
      const stop = () => {
        clearTimeout(timer);
        process.removeListener("SIGINT", stop);
        process.removeListener("SIGTERM", stop);
        server.close();
        server.closeAllConnections();
        resolve();
      };
      const timer = setTimeout(stop, seconds * 1000);
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
      server.once("error", (error) => {
        clearTimeout(timer);
        process.removeListener("SIGINT", stop);
        process.removeListener("SIGTERM", stop);
        reject(error);
      });
      server.listen(port, "127.0.0.1", () => {
        console.error("Dashboard: http://127.0.0.1:" + port);
      });
    });
    return;
  }

  const rows = report(command);
  if (!rows.length) throw new Error("No matching data for this report");
  const text =
    format === "csv" ? csv(rows) : JSON.stringify(rows, null, 2) + "\n";
  if (v.out) {
    await writeFile(v.out, text, { flag: "wx" });
    console.error("Saved " + v.out);
  } else if (format === "table") {
    console.table(rows);
  } else {
    process.stdout.write(text);
  }
}

main()
  .then(() => process.exit(process.exitCode ?? 0))
  .catch((e: unknown) => {
    console.error(errorMessage(e));
    process.exit(1);
  });
