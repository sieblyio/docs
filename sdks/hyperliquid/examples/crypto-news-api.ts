import { writeFile } from "node:fs/promises";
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
  CBAdvancedTradeGlobalClient as CoinbaseGlobalClient,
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

import { createServer } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const EXCHANGES = [
  "hyperliquid",
  "binance",
  "bybit",
  "okx",
  "bitget",
  "kucoin",
  "gateio",
  "coinbase",
  "kraken",
  "htx",
] as const;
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

import { readFile, rename, unlink, open } from "node:fs/promises";
import { createHash } from "node:crypto";

type OkxNotice = Awaited<
  ReturnType<OkxClient["getAnnouncements"]>
>[number]["details"][number];
type BitgetResponse = Awaited<ReturnType<BitgetClient["getAnnouncements"]>>;
type BitgetNotice = BitgetResponse["data"]["list"][number];
type KucoinResponse = Awaited<ReturnType<KucoinClient["getAnnouncements"]>>;
type KucoinNotice = KucoinResponse["data"]["items"][number];
type CoinbaseNotice = Awaited<
  ReturnType<CoinbaseGlobalClient["getAnnouncements"]>
>[number];

const HOUR = 3_600_000;
const coinbaseGlobal = new CoinbaseGlobalClient();

export class CryptoNewsInputError extends Error {}
function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new CryptoNewsInputError(message);
}
function integer(
  value: string,
  name: string,
  min: number,
  max: number,
): number {
  const n = Number(value);
  check(
    /^\d+$/.test(value) && Number.isInteger(n) && n >= min && n <= max,
    name + " must be an integer from " + min + " to " + max,
  );
  return n;
}

export const CATEGORIES = [
  "delisting",
  "listing",
  "maintenance",
  "transfers",
  "announcement",
  "price",
  "volume",
] as const;
export type Category = (typeof CATEGORIES)[number];

export interface NewsItem {
  id: string;
  exchange: Exchange;
  kind: "exchange-announcement" | "market-event";
  category: Category;
  title: string;
  summary: string;
  publishedAt: string;
  url: string | null;
  assets: string[];
}

const ASSET_NAMES: Record<string, string[]> = {
  BTC: ["BTC", "Bitcoin"],
  ETH: ["ETH", "Ethereum"],
  SOL: ["SOL", "Solana"],
  XRP: ["XRP", "Ripple"],
  HYPE: ["HYPE", "Hyperliquid"],
  ADA: ["ADA", "Cardano"],
  DOGE: ["DOGE", "Dogecoin"],
  BNB: ["BNB"],
  TRX: ["TRX", "TRON"],
  LINK: ["LINK", "Chainlink"],
  USDT: ["USDT", "Tether"],
  USDC: ["USDC"],
};

function plain(value: string): string {
  return value
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&")
    .replace(/\s+/g, " ")
    .trim();
}

function identify(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 24);
}

function safeUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:"
      ? url.href
      : null;
  } catch {
    return null;
  }
}

function mentions(text: string, asset: string): boolean {
  return (ASSET_NAMES[asset] ?? [asset]).some((name) => {
    const escaped = name.replace(/[.*+?^$()|[\]\\]/g, "\\$&");
    const flags = name.length <= 5 && name === name.toUpperCase() ? "" : "i";
    return new RegExp(
      "(^|[^A-Za-z0-9])" + escaped + "([^A-Za-z0-9]|$)",
      flags,
    ).test(text);
  });
}

function categoryOf(title: string, sourceCategory: string): Category {
  const text = (title + " " + sourceCategory).toLowerCase();
  if (/delist|remove.*trading|suspend.*trading/.test(text)) return "delisting";
  if (/deposit|withdraw/.test(text)) return "transfers";
  if (/maintenance|upgrade|outage|incident/.test(text)) return "maintenance";
  if (
    /listing|\blists\b|\blist\b|will open trading|new trading pair/.test(text)
  )
    return "listing";
  return "announcement";
}

function announcement(
  exchange: Exchange,
  key: string | number,
  title: string,
  summary: string,
  time: string | number,
  url: string | null,
  sourceCategory: string,
  assets: string[],
): NewsItem {
  const timestamp = Number(time);
  if (!Number.isFinite(timestamp) || timestamp <= 0)
    throw new Error(
      exchange + " returned an announcement without a valid time",
    );
  const cleanTitle = plain(title);
  const cleanSummary = plain(summary);
  if (!cleanTitle)
    throw new Error(exchange + " returned an announcement without a title");
  return {
    id: identify(exchange + ":announcement:" + key),
    exchange,
    kind: "exchange-announcement",
    category: categoryOf(cleanTitle, sourceCategory),
    title: cleanTitle,
    summary: cleanSummary === cleanTitle ? "" : cleanSummary.slice(0, 600),
    publishedAt: new Date(timestamp).toISOString(),
    url: safeUrl(url),
    assets: assets.filter((asset) =>
      mentions(cleanTitle + " " + cleanSummary, asset),
    ),
  };
}

const NOTICE_EXCHANGES: readonly Exchange[] = [
  "okx",
  "bitget",
  "kucoin",
  "coinbase",
];

async function readAnnouncements(
  exchange: Exchange,
  assets: string[],
): Promise<NewsItem[]> {
  switch (exchange) {
    case "okx": {
      const pages = await okx.getAnnouncements();
      return rowsOrThrow(pages, exchange).flatMap((page) =>
        rowsOrThrow(page.details, exchange).map((a: OkxNotice) =>
          announcement(
            exchange,
            a.url,
            a.title,
            "",
            a.pTime,
            a.url,
            a.annType,
            assets,
          ),
        ),
      );
    }
    case "bitget": {
      const response = await bitget.getAnnouncements({
        language: "en_US",
        limit: "10",
      });
      if (response.code !== "00000") throw new Error("bitget: " + response.msg);
      return rowsOrThrow(response.data?.list, exchange).map((a: BitgetNotice) =>
        announcement(
          exchange,
          a.annId,
          a.annTitle,
          "",
          a.createdTime,
          a.annUrl,
          [a.annType, a.annSubType].join(" "),
          assets,
        ),
      );
    }
    case "kucoin": {
      const response = await kucoin.getAnnouncements({
        currentPage: 1,
        pageSize: 20,
        lang: "en_US",
      });
      if (response.code !== "200000")
        throw new Error("kucoin returned code " + response.code);
      return rowsOrThrow(response.data?.items, exchange).map(
        (a: KucoinNotice) =>
          announcement(
            exchange,
            a.annId,
            a.annTitle,
            a.annDesc ?? "",
            a.cTime,
            a.annUrl,
            (a.annType ?? []).join(" "),
            assets,
          ),
      );
    }
    case "coinbase": {
      const rows = await coinbaseGlobal.getAnnouncements({ count: 20 });
      return rowsOrThrow(rows, exchange).map((a: CoinbaseNotice) =>
        announcement(
          exchange,
          a.id,
          a.title,
          a.body ?? "",
          a.publication_timestamp,
          null,
          "",
          assets,
        ),
      );
    }
    default:
      return [];
  }
}

export interface NewsOptions {
  exchanges?: Exchange[];
  assets?: string[];
  filterAssets?: boolean;
  hours?: number;
  category?: Category;
  query?: string;
  minChange?: number;
  volumeRatio?: number;
  source?: "all" | "announcements" | "market";
}

export function parseExchanges(value?: string): Exchange[] {
  if (value === undefined) return [...EXCHANGES];
  check(value.trim() !== "", "Specify at least one exchange");
  return [
    ...new Set(
      value.split(",").map((part) => {
        const name = part.trim().toLowerCase();
        check(
          (EXCHANGES as readonly string[]).includes(name),
          "Unknown exchange: " + part,
        );
        return name as Exchange;
      }),
    ),
  ];
}

export function parseAssets(value?: string): string[] {
  if (value === undefined) return ["BTC", "ETH", "SOL"];
  const assets = value.split(",").map((a) => a.trim().toUpperCase());
  check(
    assets.length <= 8 && assets.every((a) => /^[A-Z0-9]{1,15}$/.test(a)),
    "Specify between 1 and 8 assets, such as BTC,ETH,SOL",
  );
  return [...new Set(assets)];
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? (sorted[middle] as number)
    : ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
}

interface SourceError {
  exchange: Exchange;
  source: string;
  error: string;
}

export interface MarketSummary {
  exchange: Exchange;
  asset: string;
  symbol: string;
  quote: "USDC" | "USD" | "USDT";
  market: "spot" | "perpetual";
  open: number;
  close: number;
  changePercent: number;
  high: number;
  low: number;
  candles: number;
  missingCandles: number;
  complete: boolean;
}

function quoteFor(exchange: Exchange): MarketSummary["quote"] {
  if (exchange === "hyperliquid") return "USDC";
  if (exchange === "coinbase" || exchange === "kraken") return "USD";
  return "USDT";
}

const EXCHANGE_NAMES: Record<Exchange, string> = {
  hyperliquid: "Hyperliquid",
  binance: "Binance",
  bybit: "Bybit",
  okx: "OKX",
  bitget: "Bitget",
  kucoin: "KuCoin",
  gateio: "Gate.io",
  coinbase: "Coinbase",
  kraken: "Kraken",
  htx: "HTX",
};

export async function cryptoNews(options: NewsOptions = {}) {
  const selected = options.exchanges ?? [...EXCHANGES];
  const assets = options.assets ?? ["BTC", "ETH", "SOL"];
  const hours = options.hours ?? 24;
  const minChange = options.minChange ?? 1.5;
  const volumeRatio = options.volumeRatio ?? 5;
  const source = options.source ?? "all";
  check(selected.length > 0, "Specify at least one exchange");
  check(
    assets.length > 0 && assets.length <= 8,
    "Specify between 1 and 8 assets",
  );
  check(
    Number.isInteger(hours) && hours >= 1 && hours <= 72,
    "hours must be from 1 to 72",
  );
  check(
    Number.isFinite(minChange) && minChange > 0 && minChange <= 100,
    "min-change must be greater than 0 and at most 100",
  );
  check(
    Number.isFinite(volumeRatio) && volumeRatio > 1 && volumeRatio <= 100,
    "volume-ratio must be greater than 1 and at most 100",
  );

  const now = Date.now();
  const end = Math.floor(now / HOUR) * HOUR;
  const start = end - hours * HOUR;
  const since = now - hours * HOUR;
  const items: NewsItem[] = [];
  const errors: SourceError[] = [];
  const markets: MarketSummary[] = [];

  await Promise.all(
    selected.map(async (exchange) => {
      if (source !== "market" && NOTICE_EXCHANGES.includes(exchange)) {
        try {
          const notices = await withTimeout(
            readAnnouncements(exchange, assets),
            exchange,
          );
          items.push(
            ...notices.filter((a) => {
              const time = Date.parse(a.publishedAt);
              return time >= since && time <= now;
            }),
          );
        } catch (error) {
          errors.push({
            exchange,
            source: "announcements",
            error: errorMessage(error),
          });
        }
      }
      if (source === "announcements") return;

      for (const asset of assets) {
        const data = await download(
          { exchange, asset, interval: "1h" },
          start - 12 * HOUR,
          end,
        );
        if (data.error)
          errors.push({
            exchange,
            source: asset + " candles",
            error: data.error,
          });
        const byTime = new Map(data.candles.map((c) => [c.timestamp, c]));
        const current = data.candles.filter((c) => c.timestamp >= start);
        const first = current[0];
        const last = current[current.length - 1];
        const quote = quoteFor(exchange);
        if (first && last && first.open > 0) {
          markets.push({
            exchange,
            asset,
            symbol: first.symbol,
            quote,
            market:
              exchange === "hyperliquid" || exchange === "htx"
                ? "perpetual"
                : "spot",
            open: first.open,
            close: last.close,
            changePercent: (last.close / first.open - 1) * 100,
            high: Math.max(...current.map((c) => c.high)),
            low: Math.min(...current.map((c) => c.low)),
            candles: current.length,
            missingCandles: hours - current.length,
            complete: current.length === hours && !data.error,
          });
        }
        for (const c of current) {
          const base = {
            exchange,
            kind: "market-event" as const,
            publishedAt: new Date(c.timestamp + HOUR).toISOString(),
            url: null,
            assets: [asset],
          };
          if (c.open > 0) {
            const change = (c.close / c.open - 1) * 100;
            if (Math.abs(change) >= minChange) {
              items.push({
                ...base,
                id: identify(
                  exchange +
                    ":" +
                    c.symbol +
                    ":" +
                    asset +
                    ":price:" +
                    c.timestamp,
                ),
                category: "price",
                title:
                  asset +
                  " " +
                  (change >= 0 ? "rose " : "fell ") +
                  Math.abs(change).toFixed(2) +
                  "% in one hour on " +
                  EXCHANGE_NAMES[exchange],
                summary:
                  c.symbol +
                  " opened at " +
                  c.open +
                  " and closed at " +
                  c.close +
                  " " +
                  quote +
                  ".",
              });
            }
          }
          const previous: number[] = [];
          for (let i = 1; i <= 12; i++) {
            const p = byTime.get(c.timestamp - i * HOUR);
            if (p) previous.push(p.volume);
          }
          if (previous.length === 12) {
            const baseline = median(previous);
            if (baseline > 0 && c.volume / baseline >= volumeRatio) {
              items.push({
                ...base,
                id: identify(
                  exchange +
                    ":" +
                    c.symbol +
                    ":" +
                    asset +
                    ":volume:" +
                    c.timestamp,
                ),
                category: "volume",
                title:
                  asset +
                  " hourly volume was " +
                  (c.volume / baseline).toFixed(2) +
                  " times its recent median on " +
                  EXCHANGE_NAMES[exchange],
                summary:
                  c.symbol +
                  " volume: " +
                  Number(c.volume.toFixed(4)) +
                  ". Median of the previous 12 hours: " +
                  Number(baseline.toFixed(4)) +
                  ".",
              });
            }
          }
        }
      }
    }),
  );

  const query = options.query?.trim().toLowerCase();
  const unique = new Map<string, NewsItem>();
  for (const item of items) unique.set(item.id, item);
  const filtered = [...unique.values()]
    .filter((item) => !options.category || item.category === options.category)
    .filter(
      (item) =>
        !options.filterAssets || item.assets.some((a) => assets.includes(a)),
    )
    .filter(
      (item) =>
        !query ||
        (item.title + " " + item.summary).toLowerCase().includes(query),
    )
    .sort(
      (a, b) =>
        Date.parse(b.publishedAt) - Date.parse(a.publishedAt) ||
        a.id.localeCompare(b.id),
    );

  markets.sort(
    (a, b) =>
      EXCHANGES.indexOf(a.exchange) - EXCHANGES.indexOf(b.exchange) ||
      assets.indexOf(a.asset) - assets.indexOf(b.asset),
  );
  errors.sort(
    (a, b) => EXCHANGES.indexOf(a.exchange) - EXCHANGES.indexOf(b.exchange),
  );

  return {
    generatedAt: new Date(now).toISOString(),
    hours,
    candleStart: new Date(start).toISOString(),
    candleEnd: new Date(end).toISOString(),
    exchanges: selected,
    items: filtered,
    markets,
    errors,
  };
}

type Feed = Awaited<ReturnType<typeof cryptoNews>>;

function xml(value: string): string {
  return Array.from(value)
    .filter((ch) => {
      const code = ch.codePointAt(0) ?? 0;
      return (
        code === 9 ||
        code === 10 ||
        code === 13 ||
        (code >= 32 && code <= 0xd7ff) ||
        (code >= 0xe000 && code <= 0xfffd) ||
        code >= 0x10000
      );
    })
    .join("")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function toRss(feed: Feed): string {
  const entries = feed.items.map((item) =>
    [
      "    <item>",
      "      <title>" + xml(item.title) + "</title>",
      "      <description>" +
        xml(item.summary || item.title) +
        "</description>",
      '      <guid isPermaLink="false">' + xml(item.id) + "</guid>",
      "      <pubDate>" +
        new Date(item.publishedAt).toUTCString() +
        "</pubDate>",
      "      <category>" + xml(item.category) + "</category>",
      ...(item.url ? ["      <link>" + xml(item.url) + "</link>"] : []),
      "    </item>",
    ].join("\n"),
  );
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0">',
    "  <channel>",
    "    <title>Crypto exchange announcements and market events</title>",
    "    <link>https://docs.siebly.com/hyperliquid/guides/crypto-news-api.html</link>",
    "    <description>Exchange announcements and events calculated from hourly candles.</description>",
    "    <lastBuildDate>" +
      new Date(feed.generatedAt).toUTCString() +
      "</lastBuildDate>",
    ...entries,
    "  </channel>",
    "</rss>",
    "",
  ].join("\n");
}

function digest(feed: Feed) {
  const counts: Partial<Record<Category, number>> = {};
  for (const item of feed.items)
    counts[item.category] = (counts[item.category] ?? 0) + 1;
  return {
    generatedAt: feed.generatedAt,
    hours: feed.hours,
    counts,
    announcements: feed.items.filter((i) => i.kind === "exchange-announcement"),
    markets: feed.markets,
    errors: feed.errors,
  };
}

async function readSeen(file: string): Promise<Set<string> | null> {
  try {
    const value: unknown = JSON.parse(await readFile(file, "utf8"));
    if (!Array.isArray(value) || !value.every((v) => typeof v === "string"))
      throw new Error(file + " must contain a JSON array of event IDs");
    return new Set(value as string[]);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function watchCryptoNews(
  options: NewsOptions,
  stateFile: string,
  intervalSeconds: number,
  polls: number,
  emit: (item: NewsItem) => void = (item) => console.log(JSON.stringify(item)),
): Promise<boolean> {
  const lockPath = stateFile + ".lock";
  const lock = await open(lockPath, "wx");
  let ok = true;
  try {
    let seen = await readSeen(stateFile);
    for (let poll = 0; poll < polls; poll++) {
      const feed = await cryptoNews(options);
      const initial = seen === null;
      const next = new Set(seen ?? []);
      let added = 0;
      for (const item of [...feed.items].reverse()) {
        if (!next.has(item.id)) {
          next.add(item.id);
          added++;
          if (!initial) emit(item);
        }
      }
      if (initial || added > 0) {
        const temporary = stateFile + "." + process.pid + ".tmp";
        const saved = [...next].slice(-20_000);
        await writeFile(temporary, JSON.stringify(saved), { mode: 0o600 });
        await rename(temporary, stateFile);
        seen = new Set(saved);
      } else {
        seen = next;
      }
      if (initial)
        console.error("Saved " + seen.size + " initial items to " + stateFile);
      for (const error of feed.errors) console.error(JSON.stringify(error));
      if (feed.errors.length) ok = false;
      if (poll + 1 < polls)
        await new Promise((done) => setTimeout(done, intervalSeconds * 1000));
    }
  } finally {
    await lock.close();
    await unlink(lockPath);
  }
  return ok;
}

const FILTERS = [
  "exchanges",
  "assets",
  "hours",
  "category",
  "query",
  "min-change",
  "volume-ratio",
  "source",
] as const;
type FilterValues = Partial<Record<(typeof FILTERS)[number], string>>;

function numberOption(
  value: string | undefined,
  fallback: number,
  name: string,
): number {
  if (value === undefined) return fallback;
  const n = Number(value);
  check(value.trim() !== "" && Number.isFinite(n), name + " must be a number");
  return n;
}

function parseFilters(v: FilterValues): NewsOptions {
  const options: NewsOptions = {
    exchanges: parseExchanges(v.exchanges),
    assets: parseAssets(v.assets),
    filterAssets: v.assets !== undefined,
    hours: integer(v.hours ?? "24", "hours", 1, 72),
    minChange: numberOption(v["min-change"], 1.5, "min-change"),
    volumeRatio: numberOption(v["volume-ratio"], 5, "volume-ratio"),
  };
  if (v.category !== undefined) {
    check(
      (CATEGORIES as readonly string[]).includes(v.category),
      "Unknown category: " + v.category,
    );
    options.category = v.category as Category;
  }
  if (v.source !== undefined) {
    check(
      v.source === "all" ||
        v.source === "announcements" ||
        v.source === "market",
      "source must be all, announcements or market",
    );
    options.source = v.source;
  }
  if (v.query !== undefined) {
    check(v.query.length <= 200, "query must contain at most 200 characters");
    options.query = v.query;
  }
  return options;
}

export function createCryptoNewsServer() {
  const cache = new Map<string, { expires: number; value: Promise<Feed> }>();
  return createServer(async (req, res) => {
    const json = (status: number, data: unknown) => {
      res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
      });
      res.end(JSON.stringify(data, null, 2));
    };
    if (req.method !== "GET") {
      res.setHeader("Allow", "GET");
      json(405, { error: "Use GET" });
      return;
    }
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (!["/api/news", "/api/digest", "/rss.xml"].includes(url.pathname)) {
        json(404, { error: "Unknown endpoint" });
        return;
      }
      const filters: FilterValues = {};
      for (const [key, value] of url.searchParams) {
        check(
          (FILTERS as readonly string[]).includes(key),
          "Unknown parameter: " + key,
        );
        const name = key as (typeof FILTERS)[number];
        check(filters[name] === undefined, "Duplicate parameter: " + key);
        filters[name] = value;
      }
      const options = parseFilters(filters);
      const key = JSON.stringify(options);
      let entry = cache.get(key);
      if (!entry || entry.expires <= Date.now()) {
        for (const [k, e] of cache)
          if (e.expires <= Date.now()) cache.delete(k);
        if (cache.size >= 20) {
          const oldest = cache.keys().next().value;
          if (oldest !== undefined) cache.delete(oldest);
        }
        entry = { expires: Date.now() + 60_000, value: cryptoNews(options) };
        cache.set(key, entry);
        const current = entry;
        void entry.value.then(
          (feed) => {
            if (feed.errors.length && cache.get(key) === current)
              cache.delete(key);
          },
          () => {
            if (cache.get(key) === current) cache.delete(key);
          },
        );
      }
      const feed = await entry.value;
      res.setHeader("X-Complete", String(feed.errors.length === 0));
      if (url.pathname === "/rss.xml") {
        res.writeHead(200, {
          "Content-Type": "application/rss+xml; charset=utf-8",
        });
        res.end(toRss(feed));
      } else {
        json(200, url.pathname === "/api/digest" ? digest(feed) : feed);
      }
    } catch (error) {
      if (error instanceof CryptoNewsInputError)
        json(400, { error: error.message });
      else json(502, { error: "Could not retrieve crypto news" });
    }
  });
}

const help = [
  "Usage: node crypto-news-api.mts <list|digest|rss|watch|serve> [options]",
  "  --exchanges hyperliquid,binance,okx",
  "  --assets BTC,ETH              Filter announcements and market events by asset",
  "  --hours 24                    Look back 1 to 72 hours",
  "  --category delisting          " + CATEGORIES.join(", "),
  "  --query maintenance           Search titles and descriptions",
  "  --source all                  all, announcements or market",
  "  --min-change 1.5              Minimum absolute hourly price change, in percent",
  "  --volume-ratio 5              Minimum volume relative to the previous 12-hour median",
  "  --out news.json               Write list, digest or RSS output to a file",
  "  --state crypto-news.json      Saved event IDs for watch",
  "  --interval 300                Seconds between watch requests, at least 60",
  "  --polls 12                    Number of watch requests",
  "  --port 8080                   Local server port",
].join("\n");

async function main() {
  const options = Object.fromEntries(
    [...FILTERS, "state", "interval", "polls", "port", "out"].map((key) => [
      key,
      { type: "string" as const },
    ]),
  );
  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: true,
      options: { ...options, help: { type: "boolean", short: "h" } },
      strict: true,
    });
  } catch (error) {
    throw new CryptoNewsInputError(errorMessage(error));
  }
  const command = parsed.positionals[0] ?? "list";
  if (parsed.values.help || command === "help") {
    console.log(help);
    return;
  }
  check(parsed.positionals.length <= 1, "Specify one command");
  const v = parsed.values as FilterValues & {
    state?: string;
    interval?: string;
    polls?: string;
    port?: string;
    out?: string;
  };
  const filters = parseFilters(v);

  if (command === "serve") {
    const port = integer(v.port ?? "8080", "port", 1, 65535);
    createCryptoNewsServer().listen(port, "127.0.0.1", () => {
      console.log("Crypto news API listening on http://127.0.0.1:" + port);
    });
    return;
  }
  if (command === "watch") {
    const ok = await watchCryptoNews(
      filters,
      resolve(v.state ?? "crypto-news-state.json"),
      integer(v.interval ?? "300", "interval", 60, 86400),
      integer(v.polls ?? "12", "polls", 1, 10000),
    );
    if (!ok) process.exitCode = 1;
    return;
  }
  check(
    ["list", "digest", "rss"].includes(command),
    "Unknown command: " + command,
  );
  const feed = await cryptoNews(filters);
  const output =
    command === "rss"
      ? toRss(feed)
      : JSON.stringify(command === "digest" ? digest(feed) : feed, null, 2) +
        "\n";
  if (v.out) {
    await writeFile(v.out, output);
    for (const error of feed.errors) console.error(JSON.stringify(error));
  } else {
    process.stdout.write(output);
  }
  if (feed.errors.length) process.exitCode = 1;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().catch((error: unknown) => {
    console.error(errorMessage(error));
    process.exitCode = 1;
  });
}
