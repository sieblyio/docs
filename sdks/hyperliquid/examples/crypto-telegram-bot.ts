import { readFile, rename, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import {
  RestClient as HyperliquidClient,
  type GetCandlesRequest,
} from "@siebly/hyperliquid-api";
import {
  MainClient as BinanceClient,
  type KlinesParams,
  type SpotOrderBookParams,
} from "binance";
import {
  RestClientV5 as BybitClient,
  type GetKlineParamsV5,
  type GetOrderbookParamsV5,
} from "bybit-api";
import { RestClient as OkxClient, type CandleRequest } from "okx-api";
import {
  RestClientV2 as BitgetClient,
  type SpotCandlesRequestV2,
} from "bitget-api";
import {
  SpotClient as KucoinClient,
  type GetSpotKlinesRequest,
} from "kucoin-api";
import {
  RestClient as GateClient,
  type GetSpotCandlesReq,
  type GetSpotOrderBookReq,
} from "gateio-api";
import {
  CBAdvancedTradeClient as CoinbaseClient,
  type GetAdvTradePublicProductCandlesRequest,
} from "coinbase-api";
import {
  SpotClient as KrakenClient,
  type SpotGetOHLCParams,
  type SpotGetOrderBookParams,
} from "@siebly/kraken-api";
import {
  FuturesClient as HtxClient,
  SpotClient as HtxSpotClient,
  type FuturesGetKlinesReq,
  type SpotGetDepthReq,
} from "@siebly/htx-api";

export const EXCHANGES = {
  hyperliquid: "@siebly/hyperliquid-api",
  binance: "binance",
  bybit: "bybit-api",
  okx: "okx-api",
  bitget: "bitget-api",
  kucoin: "kucoin-api",
  gateio: "gateio-api",
  coinbase: "coinbase-api",
  kraken: "@siebly/kraken-api",
  htx: "@siebly/htx-api",
} as const;
export type Exchange = keyof typeof EXCHANGES;
const ALL = Object.keys(EXCHANGES) as Exchange[];
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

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
const htxSpot = new HtxSpotClient();

interface Level {
  price: number;
  size: number;
}

interface Book {
  exchange: Exchange;
  symbol: string;
  quote: "USD" | "USDC" | "USDT";
  market: "spot" | "perpetual";
  receivedAt: string;
  exchangeTime: string | null;
  bids: Level[];
  asks: Level[];
}

type RawBook = Omit<Book, "exchange" | "receivedAt" | "exchangeTime"> & {
  time?: string | number;
};

function level(
  price: string | number | undefined,
  size: string | number | undefined,
): Level {
  const p = Number(price);
  const s = Number(size);
  if (
    price === undefined ||
    size === undefined ||
    price === "" ||
    size === "" ||
    !Number.isFinite(p) ||
    !Number.isFinite(s) ||
    p <= 0 ||
    s < 0
  ) {
    throw new Error("The exchange returned an invalid order book level");
  }
  return { price: p, size: s };
}

function pairs(rows: ReadonlyArray<ReadonlyArray<string | number>>): Level[] {
  return rows.map((row) => level(row[0], row[1]));
}

function required<T>(value: T | null | undefined, exchange: string): T {
  if (value === null || value === undefined) {
    throw new Error("No order book returned by " + exchange);
  }
  return value;
}

async function requestBook(
  exchange: Exchange,
  asset: string,
  depth: number,
): Promise<RawBook> {
  const usdt = { quote: "USDT", market: "spot" } as const;
  switch (exchange) {
    case "hyperliquid": {
      const response = required(
        await hyperliquid.getOrderBook({ coin: asset }),
        exchange,
      );
      const [bids, asks] = response.levels;
      return {
        symbol: asset,
        quote: "USDC",
        market: "perpetual",
        time: response.time,
        bids: bids.map((l) => level(l.px, l.sz)),
        asks: asks.map((l) => level(l.px, l.sz)),
      };
    }
    case "binance": {
      const symbol = asset + "USDT";
      const params: SpotOrderBookParams = { symbol, limit: depth };
      const book = await binance.getOrderBook(params);
      return {
        ...usdt,
        symbol,
        bids: pairs(book.bids),
        asks: pairs(book.asks),
      };
    }
    case "bybit": {
      const symbol = asset + "USDT";
      const params: GetOrderbookParamsV5 = {
        category: "spot",
        symbol,
        limit: depth,
      };
      const res = await bybit.getOrderbook(params);
      if (res.retCode !== 0) throw new Error(res.retMsg);
      return {
        ...usdt,
        symbol,
        time: res.result.ts,
        bids: pairs(res.result.b),
        asks: pairs(res.result.a),
      };
    }
    case "okx": {
      const symbol = asset + "-USDT";
      const [book] = await okx.getOrderBook({
        instId: symbol,
        sz: String(depth),
      });
      const data = required(book, exchange);
      return {
        ...usdt,
        symbol,
        time: data.ts,
        bids: pairs(data.bids),
        asks: pairs(data.asks),
      };
    }
    case "bitget": {
      const symbol = asset + "USDT";
      const res = await bitget.getSpotOrderBookDepth({
        symbol,
        type: "step0",
        limit: String(depth),
      });
      const book = required(res.data, exchange);
      return {
        ...usdt,
        symbol,
        time: book.ts,
        bids: pairs(book.bids),
        asks: pairs(book.asks),
      };
    }
    case "kucoin": {
      const symbol = asset + "-USDT";
      const res = await kucoin.getOrderBookLevel100({ symbol });
      const book = required(res.data, exchange);
      return {
        ...usdt,
        symbol,
        time: book.time,
        bids: pairs(book.bids),
        asks: pairs(book.asks),
      };
    }
    case "gateio": {
      const symbol = asset + "_USDT";
      const params: GetSpotOrderBookReq = {
        currency_pair: symbol,
        limit: depth,
      };
      const book = await gateio.getSpotOrderBook(params);
      return {
        ...usdt,
        symbol,
        time: book.update,
        bids: pairs(book.bids),
        asks: pairs(book.asks),
      };
    }
    case "coinbase": {
      const symbol = asset + "-USD";
      const { pricebook } = await coinbase.getPublicProductBook({
        product_id: symbol,
        limit: depth,
      });
      return {
        symbol,
        quote: "USD",
        market: "spot",
        time: pricebook.time,
        bids: pricebook.bids.map((l) => level(l.price, l.size)),
        asks: pricebook.asks.map((l) => level(l.price, l.size)),
      };
    }
    case "kraken": {
      const pair = (asset === "BTC" ? "XBT" : asset) + "USD";
      const params: SpotGetOrderBookParams = { pair, count: depth };
      const res = await kraken.getOrderBook(params);
      const [entry] = Object.entries(res.result);
      const [symbol, book] = required(entry, exchange);
      return {
        symbol,
        quote: "USD",
        market: "spot",
        bids: pairs(book.bids),
        asks: pairs(book.asks),
      };
    }
    case "htx": {
      const symbol = asset.toLowerCase() + "usdt";
      const params: SpotGetDepthReq = {
        symbol,
        type: "step0",
        depth: [5, 10, 20, 30].find((n) => n >= depth),
      };
      const res = await htxSpot.getMarketDepth(params);
      const book = required(res.tick, exchange);
      return {
        ...usdt,
        symbol,
        time: book.ts,
        bids: pairs(book.bids),
        asks: pairs(book.asks),
      };
    }
  }
}

async function fetchBook(
  exchange: Exchange,
  asset: string,
  depth: number,
): Promise<Book> {
  const { time, ...raw } = await requestBook(exchange, asset, depth);
  const positive = (l: Level) => l.size > 0;
  const bids = raw.bids
    .filter(positive)
    .sort((a, b) => b.price - a.price)
    .slice(0, depth);
  const asks = raw.asks
    .filter(positive)
    .sort((a, b) => a.price - b.price)
    .slice(0, depth);
  if (!bids.length || !asks.length)
    throw new Error("The order book has an empty side");
  let exchangeTime: string | null = null;
  if (time !== undefined && time !== "") {
    const date = new Date(
      typeof time === "string" && /^\d+$/.test(time) ? Number(time) : time,
    );
    if (Number.isFinite(date.getTime())) exchangeTime = date.toISOString();
  }
  return {
    ...raw,
    exchange,
    receivedAt: new Date().toISOString(),
    exchangeTime,
    bids,
    asks,
  };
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
  if (error !== null && typeof error === "object") {
    if ("msg" in error && typeof error.msg === "string") return error.msg;
    if ("label" in error && typeof error.label === "string") return error.label;
    return "Exchange request failed";
  }
  return String(error);
}

export interface Quote {
  exchange: Exchange;
  symbol: string;
  market: Book["market"];
  quote: Book["quote"];
  bid: number;
  ask: number;
  mid: number;
  spreadBasisPoints: number;
}

function quoteOf(book: Book): Quote {
  const bid = book.bids[0]!.price;
  const ask = book.asks[0]!.price;
  if (ask < bid)
    throw new Error(book.exchange + " returned a crossed order book");
  const mid = (bid + ask) / 2;
  return {
    exchange: book.exchange,
    symbol: book.symbol,
    market: book.market,
    quote: book.quote,
    bid,
    ask,
    mid,
    spreadBasisPoints: ((ask - bid) / mid) * 10_000,
  };
}

const bookCache = new Map<string, { expires: number; value: Promise<Book> }>();
async function cachedBook(exchange: Exchange, asset: string): Promise<Book> {
  const key = exchange + ":" + asset;
  const now = Date.now();
  const cached = bookCache.get(key);
  if (cached && cached.expires > now) return cached.value;
  if (bookCache.size >= 500) {
    for (const [k, v] of bookCache) if (v.expires <= now) bookCache.delete(k);
    if (bookCache.size >= 500) {
      const first = bookCache.keys().next().value;
      if (first !== undefined) bookCache.delete(first);
    }
  }
  const value = withTimeout(fetchBook(exchange, asset, 10), exchange);
  bookCache.set(key, { expires: now + 5_000, value });
  try {
    return await value;
  } catch (error) {
    if (bookCache.get(key)?.value === value) bookCache.delete(key);
    throw error;
  }
}

export async function cryptoQuote(
  exchange: Exchange,
  asset: string,
): Promise<Quote> {
  return quoteOf(await cachedBook(exchange, asset));
}

interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

function toCandle(
  time: number | string,
  open: number | string,
  high: number | string,
  low: number | string,
  close: number | string,
  multiplier = 1,
): Candle {
  const values = [time, open, high, low, close].map((v) => {
    if (
      v === null ||
      v === undefined ||
      v === "" ||
      !Number.isFinite(Number(v))
    )
      throw new Error("The exchange returned an invalid candle");
    return Number(v);
  });
  return {
    time: values[0]! * multiplier,
    open: values[1]!,
    high: values[2]!,
    low: values[3]!,
    close: values[4]!,
  };
}

function listCandles<T>(rows: T[] | undefined | null, exchange: Exchange): T[] {
  if (!Array.isArray(rows))
    throw new Error(exchange + " returned an invalid candle response");
  return rows;
}

export async function dailyCandles(
  exchange: Exchange,
  asset: string,
  days = 3,
  now = Date.now(),
): Promise<Candle[]> {
  if (!Number.isInteger(days) || days < 1 || days > 14)
    throw new UserError("Choose between 1 and 14 days.");
  const end = Math.floor(now / DAY) * DAY;
  const start = end - days * DAY;
  const limit = days + 2;
  const s = (ms: number) => Math.floor(ms / 1000);
  let rows: Candle[];
  const load = async (): Promise<Candle[]> => {
    switch (exchange) {
      case "hyperliquid": {
        const p: GetCandlesRequest = {
          coin: asset,
          interval: "1d",
          startTime: start,
          endTime: end - 1,
        };
        return listCandles(await hyperliquid.getCandles(p), exchange).map((k) =>
          toCandle(k.t, k.o, k.h, k.l, k.c),
        );
      }
      case "binance": {
        const p: KlinesParams = {
          symbol: asset + "USDT",
          interval: "1d",
          startTime: start,
          endTime: end - 1,
          limit,
        };
        return listCandles(await binance.getKlines(p), exchange).map((k) =>
          toCandle(k[0], k[1], k[2], k[3], k[4]),
        );
      }
      case "bybit": {
        const p: GetKlineParamsV5 = {
          category: "spot",
          symbol: asset + "USDT",
          interval: "D",
          start,
          end: end - 1,
          limit,
        };
        const r = await bybit.getKline(p);
        if (r.retCode !== 0) throw new Error(r.retMsg);
        return listCandles(r.result?.list, exchange).map((k) =>
          toCandle(k[0], k[1], k[2], k[3], k[4]),
        );
      }
      case "okx": {
        const p: CandleRequest = {
          instId: asset + "-USDT",
          bar: "1Dutc",
          before: String(start - 1),
          after: String(end),
          limit: String(limit),
        };
        return listCandles(await okx.getHistoricCandles(p), exchange).map((k) =>
          toCandle(k[0], k[1], k[2], k[3], k[4]),
        );
      }
      case "bitget": {
        const p: SpotCandlesRequestV2 = {
          symbol: asset + "USDT",
          granularity: "1Dutc",
          startTime: String(start - 1),
          endTime: String(end),
          limit: String(limit),
        };
        const r = await bitget.getSpotCandles(p);
        return listCandles(r.data, exchange).map((k) =>
          toCandle(k[0], k[1], k[2], k[3], k[4]),
        );
      }
      case "kucoin": {
        const p: GetSpotKlinesRequest = {
          symbol: asset + "-USDT",
          type: "1day",
          startAt: s(start),
          endAt: s(end - 1),
        };
        const r = await kucoin.getKlines(p);
        return listCandles(r.data, exchange).map((k) =>
          toCandle(k[0], k[1], k[3], k[4], k[2], 1000),
        );
      }
      case "gateio": {
        const p: GetSpotCandlesReq = {
          currency_pair: asset + "_USDT",
          interval: "1d",
          from: s(start),
          to: s(end - 1),
        };
        return listCandles(await gateio.getSpotCandles(p), exchange).map((k) =>
          toCandle(k[0], k[5], k[3], k[4], k[2], 1000),
        );
      }
      case "coinbase": {
        const p: GetAdvTradePublicProductCandlesRequest = {
          product_id: asset + "-USD",
          start: String(s(start)),
          end: String(s(end - 1)),
          granularity: "ONE_DAY",
          limit,
        };
        const r = await coinbase.getPublicProductCandles(p);
        return listCandles(r.candles, exchange).map((k) =>
          toCandle(k.start, k.open, k.high, k.low, k.close, 1000),
        );
      }
      case "kraken": {
        const p: SpotGetOHLCParams = {
          pair: (asset === "BTC" ? "XBT" : asset) + "USD",
          interval: 1440,
          since: s(start) - 1,
        };
        const r = await kraken.getCandles(p);
        const key = Object.keys(r.result ?? {}).find((k) => k !== "last");
        if (!key) return [];
        const rows = r.result[key];
        if (!Array.isArray(rows))
          throw new Error("kraken returned an invalid candle response");
        return rows.map((k) => toCandle(k[0], k[1], k[2], k[3], k[4], 1000));
      }
      case "htx": {
        const p: FuturesGetKlinesReq = {
          contract_code: asset + "-USDT",
          period: "4hour",
          from: s(start),
          to: s(end - 1),
        };
        const r = await htx.getLinearSwapKlines(p);
        const parts = new Map(
          listCandles(r.data, exchange).map((k) => {
            const c = toCandle(k.id, k.open, k.high, k.low, k.close, 1000);
            return [c.time, c] as const;
          }),
        );
        const daily: Candle[] = [];
        for (let day = start; day < end; day += DAY) {
          const group: Candle[] = [];
          for (let i = 0; i < 6; i++) {
            const c = parts.get(day + i * 4 * HOUR);
            if (c) group.push(c);
          }
          if (group.length === 6)
            daily.push({
              time: day,
              open: group[0]!.open,
              high: Math.max(...group.map((c) => c.high)),
              low: Math.min(...group.map((c) => c.low)),
              close: group[5]!.close,
            });
        }
        return daily;
      }
    }
  };
  rows = await withTimeout(load(), exchange);
  return [
    ...new Map(
      rows
        .filter((c) => c.time >= start && c.time < end)
        .map((c) => [c.time, c]),
    ).values(),
  ].sort((a, b) => a.time - b.time);
}

class UserError extends Error {}
export class TelegramError extends Error {
  readonly code: number;
  constructor(method: string, code: number) {
    super("Telegram " + method + " failed (code " + code + ").");
    this.code = code;
  }
}

interface WatchItem {
  asset: string;
  exchange: Exchange;
}
type Direction = "above" | "below" | "move";
interface Alert extends WatchItem {
  id: number;
  chatId: string;
  threadId?: number;
  direction: Direction;
  threshold: number;
  baseline: number;
  expiresAt: number;
}
interface ChatState {
  watchlist: WatchItem[];
  digest?: { hours: number; nextAt: number; threadId?: number };
}
interface State {
  version: 1;
  offset: number;
  nextId: number;
  chats: Record<string, ChatState>;
  alerts: Alert[];
}
interface TelegramMessage {
  date?: number;
  text?: string;
  message_thread_id?: number;
  is_topic_message?: boolean;
  chat: { id: number; type: string };
}
export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: {
    id: string;
    data?: string;
    message?: TelegramMessage;
  };
}
interface Button {
  text: string;
  callback_data: string;
}
export interface Reply {
  text: string;
  buttons?: Button[][];
}
export type TelegramTransport = <T>(
  method: string,
  body?: Record<string, unknown>,
) => Promise<T>;

export const COMMANDS = [
  { command: "help", description: "Show available commands" },
  { command: "exchanges", description: "List supported exchanges and SDKs" },
  { command: "price", description: "Price across exchanges, e.g. /price BTC" },
  { command: "book", description: "Order book, e.g. /book ETH binance" },
  {
    command: "convert",
    description: "Estimate a conversion, e.g. /convert 2 ETH",
  },
  { command: "ratio", description: "Price ratio, e.g. /ratio ETH BTC" },
  { command: "history", description: "Daily candles, e.g. /history BTC okx 7" },
  { command: "perp", description: "Hyperliquid funding and open interest" },
  { command: "wallet", description: "Read a public Hyperliquid wallet" },
  { command: "watch", description: "Add to this chat's watchlist" },
  { command: "unwatch", description: "Remove from this chat's watchlist" },
  { command: "watchlist", description: "Show this chat's watchlist" },
  { command: "digest", description: "Show current watchlist prices" },
  { command: "subscribe", description: "Send a digest every N hours" },
  { command: "unsubscribe", description: "Stop scheduled digests" },
  { command: "alert", description: "Create a price or percentage alert" },
  { command: "alerts", description: "List this chat's alerts" },
  { command: "cancel", description: "Cancel an alert by its ID" },
];

const HELP = [
  "Read-only crypto market data from 10 exchanges",
  "",
  "/price BTC [exchange or all]",
  "/book BTC [exchange]",
  "/convert 2 ETH [exchange]",
  "/ratio ETH BTC [exchange]",
  "/history BTC [exchange] [days]",
  "/perp HYPE",
  "/wallet <public Hyperliquid address>",
  "/watch BTC [exchange]",
  "/unwatch BTC [exchange]",
  "/watchlist",
  "/digest",
  "/subscribe 24",
  "/unsubscribe",
  "/alert BTC above 100000 [exchange]",
  "/alert ETH move 5 [exchange]",
  "/alerts",
  "/cancel <alert ID>",
  "/exchanges",
  "",
  "The default exchange is Hyperliquid, except /price, which shows all exchanges.",
  "Never send a private key, seed phrase or API key to this bot.",
].join("\n");

const isExchange = (value: string): value is Exchange =>
  Object.hasOwn(EXCHANGES, value);

function exchangeArg(value = "hyperliquid"): Exchange {
  const e = value.toLowerCase();
  if (!isExchange(e))
    throw new UserError("Unknown exchange. Send /exchanges for the list.");
  return e;
}
function assetArg(value: string | undefined, usage: string): string {
  if (!value || !/^[A-Za-z0-9]{1,20}$/.test(value))
    throw new UserError("Usage: " + usage);
  // Hyperliquid lists some assets in units of 1,000, for example kPEPE.
  if (/^k[A-Z0-9]+$/.test(value)) return value;
  return value.toUpperCase();
}
function numberArg(value: string | undefined, usage: string): number {
  if (!value || !/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(value))
    throw new UserError("Usage: " + usage);
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0)
    throw new UserError("Enter a number greater than zero.");
  return n;
}
function argsCount(
  args: string[],
  min: number,
  max: number,
  usage: string,
): void {
  if (args.length < min || args.length > max)
    throw new UserError("Usage: " + usage);
}
function fmt(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === "") return "n/a";
  const n = Number(value);
  if (!Number.isFinite(n)) return "n/a";
  return n.toLocaleString("en-GB", { maximumSignificantDigits: 10 });
}
function signed(n: number): string {
  return (n > 0 ? "+" : "") + n.toFixed(2) + "%";
}
function market(exchange: Exchange): string {
  if (exchange === "hyperliquid") return "USDC";
  if (exchange === "coinbase" || exchange === "kraken") return "USD";
  return "USDT";
}
function quoteLine(q: Quote): string {
  return (
    q.exchange +
    " " +
    q.symbol +
    " (" +
    q.market +
    "): " +
    fmt(q.mid) +
    " " +
    q.quote +
    ", spread " +
    q.spreadBasisPoints.toFixed(2) +
    " bp"
  );
}
function shortList(lines: string[], limit = 15): string[] {
  if (!lines.length) return ["None"];
  return lines.length > limit
    ? [...lines.slice(0, limit), "And " + (lines.length - limit) + " more."]
    : lines;
}
function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function validThread(value: unknown): boolean {
  return value === undefined || Number.isSafeInteger(value);
}
function validWatch(value: unknown): value is WatchItem {
  return (
    object(value) &&
    typeof value.asset === "string" &&
    /^[A-Za-z0-9]{1,20}$/.test(value.asset) &&
    typeof value.exchange === "string" &&
    isExchange(value.exchange)
  );
}
function validState(value: unknown): value is State {
  if (
    !object(value) ||
    value.version !== 1 ||
    !Number.isSafeInteger(value.offset) ||
    !Number.isSafeInteger(value.nextId) ||
    !object(value.chats) ||
    !Array.isArray(value.alerts)
  )
    return false;
  const chats = Object.entries(value.chats).every(
    ([id, c]) =>
      /^-?\d+$/.test(id) &&
      object(c) &&
      Array.isArray(c.watchlist) &&
      c.watchlist.every(validWatch) &&
      (c.digest === undefined ||
        (object(c.digest) &&
          Number.isInteger(c.digest.hours) &&
          Number(c.digest.hours) >= 1 &&
          Number(c.digest.hours) <= 168 &&
          Number.isFinite(c.digest.nextAt) &&
          validThread(c.digest.threadId))),
  );
  const alerts = value.alerts.every(
    (a: unknown) =>
      validWatch(a) &&
      object(a) &&
      Number.isSafeInteger(a.id) &&
      typeof a.chatId === "string" &&
      validThread(a.threadId) &&
      (a.direction === "above" ||
        a.direction === "below" ||
        a.direction === "move") &&
      typeof a.threshold === "number" &&
      Number.isFinite(a.threshold) &&
      a.threshold > 0 &&
      typeof a.baseline === "number" &&
      Number.isFinite(a.baseline) &&
      a.baseline > 0 &&
      typeof a.expiresAt === "number" &&
      Number.isFinite(a.expiresAt),
  );
  return chats && alerts;
}

export function splitMessage(text: string): string[] {
  const result: string[] = [];
  let rest = text;
  while (rest.length > 3500) {
    let cut = rest.lastIndexOf("\n", 3500);
    if (cut < 1) cut = 3500;
    const code = rest.charCodeAt(cut - 1);
    if (code >= 0xd800 && code <= 0xdbff) cut--;
    result.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n/, "");
  }
  if (rest) result.push(rest);
  return result;
}

export function createTelegramTransport(
  token: string,
  signal?: AbortSignal,
): TelegramTransport {
  if (!token) throw new Error("Set TELEGRAM_BOT_TOKEN.");
  return async <T,>(
    method: string,
    body: Record<string, unknown> = {},
  ): Promise<T> => {
    for (let attempt = 0; ; attempt++) {
      let response: Response;
      let data: {
        ok: boolean;
        result: T;
        error_code?: number;
        parameters?: { retry_after?: number };
      };
      try {
        const timeout = AbortSignal.timeout(40_000);
        response = await fetch(
          "https://api.telegram.org/bot" + token + "/" + method,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
            signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
          },
        );
        data = await response.json();
      } catch {
        // Network errors may include the request URL and the bot token.
        throw new TelegramError(method, 0);
      }
      if (response.ok && data.ok) return data.result;
      const code = data.error_code ?? response.status;
      if (code === 429 && attempt < 2) {
        await sleep(
          Math.max(1, data.parameters?.retry_after ?? 1) * 1000,
          undefined,
          { signal },
        );
        continue;
      }
      throw new TelegramError(method, code);
    }
  };
}

export interface BotOptions {
  allowedChats: string[];
  stateFile: string;
  transport: TelegramTransport;
  username: string;
}

export class CryptoTelegramBot {
  private readonly options: BotOptions;
  private state: State = {
    version: 1,
    offset: 0,
    nextId: 1,
    chats: {},
    alerts: [],
  };
  private queue: Promise<void> = Promise.resolve();
  private readonly usage = new Map<string, { start: number; count: number }>();

  constructor(options: BotOptions) {
    if (
      !options.allowedChats.length ||
      options.allowedChats.some((id) => !/^-?\d+$/.test(id))
    )
      throw new Error(
        "Set TELEGRAM_ALLOWED_CHAT_IDS to comma-separated numeric chat IDs.",
      );
    this.options = {
      ...options,
      allowedChats: options.allowedChats.map((id) => String(BigInt(id))),
    };
  }

  async load(): Promise<void> {
    try {
      const parsed: unknown = JSON.parse(
        await readFile(this.options.stateFile, "utf8"),
      );
      if (!validState(parsed))
        throw new Error("Invalid state file: " + this.options.stateFile);
      this.state = parsed;
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT")
        return;
      throw error;
    }
  }

  private async save(): Promise<void> {
    const file = this.options.stateFile;
    await writeFile(file + ".tmp", JSON.stringify(this.state, null, 2) + "\n", {
      mode: 0o600,
    });
    await rename(file + ".tmp", file);
  }

  private exclusive<T>(task: () => Promise<T>): Promise<T> {
    const result = this.queue.then(task);
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  get offset(): number {
    return this.state.offset;
  }

  private chat(id: string): ChatState {
    return (this.state.chats[id] ??= { watchlist: [] });
  }

  private async send(
    chatId: string,
    reply: Reply,
    threadId?: number,
  ): Promise<void> {
    if (!this.options.allowedChats.includes(chatId))
      throw new Error("Chat is not allowed.");
    const parts = splitMessage(reply.text);
    for (let i = 0; i < parts.length; i++) {
      await this.options.transport("sendMessage", {
        chat_id: chatId,
        text: parts[i],
        ...(threadId !== undefined ? { message_thread_id: threadId } : {}),
        link_preview_options: { is_disabled: true },
        ...(i === parts.length - 1 && reply.buttons
          ? { reply_markup: { inline_keyboard: reply.buttons } }
          : {}),
      });
    }
  }

  private async prices(asset: string, selected: Exchange[]): Promise<string> {
    const results = await Promise.allSettled(
      selected.map((e) => cryptoQuote(e, asset)),
    );
    const lines = [asset + " midpoint prices, " + new Date().toISOString()];
    results.forEach((r, i) => {
      if (r.status === "fulfilled") {
        lines.push(quoteLine(r.value));
      } else {
        console.error(
          "Price request failed for " +
            selected[i] +
            " " +
            asset +
            ": " +
            errorMessage(r.reason),
        );
        lines.push(selected[i] + ": unavailable");
      }
    });
    return lines.join("\n");
  }

  private async digest(chatId: string): Promise<string> {
    const items = this.chat(chatId).watchlist;
    if (!items.length)
      return "Your watchlist is empty. Add a market with /watch BTC binance.";
    const results = await Promise.allSettled(
      items.map((i) => cryptoQuote(i.exchange, i.asset)),
    );
    return [
      "Watchlist, " + new Date().toISOString(),
      ...results.map((r, i) =>
        r.status === "fulfilled"
          ? items[i]!.asset + " | " + quoteLine(r.value)
          : items[i]!.asset + " | " + items[i]!.exchange + ": unavailable",
      ),
    ].join("\n");
  }

  private async alertDescription(a: Alert): Promise<string> {
    const condition =
      a.direction === "move"
        ? "moves " + fmt(a.threshold) + "% from " + fmt(a.baseline)
        : a.direction + " " + fmt(a.threshold);
    return a.asset + " on " + a.exchange + " " + condition;
  }

  private async execute(
    chatId: string,
    command: string,
    args: string[],
    threadId?: number,
  ): Promise<Reply> {
    const check = (min: number, max: number, usage: string) =>
      argsCount(args, min, max, usage);
    switch (command) {
      case "start":
      case "help":
        return { text: HELP };
      case "exchanges":
        check(0, 0, "/exchanges");
        return { text: ALL.map((e) => e + ": " + EXCHANGES[e]).join("\n") };
      case "price": {
        const usage = "/price BTC [exchange or all]";
        check(1, 2, usage);
        const asset = assetArg(args[0], usage);
        const all = !args[1] || args[1].toLowerCase() === "all";
        const exchange = all ? "all" : exchangeArg(args[1]);
        const text = await this.prices(
          asset,
          all ? ALL : [exchangeArg(exchange)],
        );
        const bookExchange = all ? "hyperliquid" : exchange;
        return {
          text,
          buttons: [
            [
              {
                text: "Refresh",
                callback_data: "price:" + asset + ":" + exchange,
              },
              {
                text: "Order book",
                callback_data: "book:" + asset + ":" + bookExchange,
              },
              {
                text: "Add to watchlist",
                callback_data: "watch:" + asset + ":" + bookExchange,
              },
            ],
          ],
        };
      }
      case "book": {
        const usage = "/book BTC [exchange]";
        check(1, 2, usage);
        const asset = assetArg(args[0], usage);
        const e = exchangeArg(args[1]);
        const b = await cachedBook(e, asset);
        return {
          text: [
            e + " " + b.symbol + " (" + b.market + "), " + b.receivedAt,
            "Price in " + b.quote + " x size",
            "Asks:",
            ...b.asks
              .slice(0, 5)
              .reverse()
              .map((l) => fmt(l.price) + " x " + fmt(l.size)),
            "Bids:",
            ...b.bids
              .slice(0, 5)
              .map((l) => fmt(l.price) + " x " + fmt(l.size)),
          ].join("\n"),
        };
      }
      case "convert": {
        const usage = "/convert 2 ETH [exchange]";
        check(2, 3, usage);
        const amount = numberArg(args[0], usage);
        const asset = assetArg(args[1], usage);
        const e = exchangeArg(args[2]);
        const q = await cryptoQuote(e, asset);
        const value = amount * q.mid;
        if (!Number.isFinite(value))
          throw new UserError("The converted amount is too large.");
        return {
          text:
            fmt(amount) +
            " " +
            asset +
            " = " +
            fmt(value) +
            " " +
            q.quote +
            " at the " +
            e +
            " midpoint of " +
            fmt(q.mid) +
            ".",
        };
      }
      case "ratio": {
        const usage = "/ratio ETH BTC [exchange]";
        check(2, 3, usage);
        const a = assetArg(args[0], usage);
        const b = assetArg(args[1], usage);
        const e = exchangeArg(args[2]);
        const [qa, qb] = await Promise.all([
          cryptoQuote(e, a),
          cryptoQuote(e, b),
        ]);
        return {
          text:
            "1 " +
            a +
            " = " +
            fmt(qa.mid / qb.mid) +
            " " +
            b +
            ", calculated from " +
            e +
            " midpoints in " +
            qa.quote +
            ".",
        };
      }
      case "history": {
        const usage = "/history BTC [exchange] [days]";
        check(1, 3, usage);
        const asset = assetArg(args[0], usage);
        const onlyDays = args.length === 2 && /^\d+$/.test(args[1]!);
        const e = onlyDays ? "hyperliquid" : exchangeArg(args[1]);
        const dayArg = onlyDays ? args[1] : args[2];
        const days = dayArg === undefined ? 3 : numberArg(dayArg, usage);
        const candles = await dailyCandles(e, asset, days);
        if (!candles.length)
          return {
            text:
              "No completed daily candles returned by " +
              e +
              " for " +
              asset +
              ".",
          };
        return {
          text: [
            asset +
              " on " +
              e +
              ", completed daily candles in " +
              market(e) +
              " (UTC)",
            ...candles.map(
              (c) =>
                new Date(c.time).toISOString().slice(0, 10) +
                ": open " +
                fmt(c.open) +
                ", high " +
                fmt(c.high) +
                ", low " +
                fmt(c.low) +
                ", close " +
                fmt(c.close),
            ),
            ...(candles.length < days
              ? ["Missing days: " + (days - candles.length)]
              : []),
          ].join("\n"),
        };
      }
      case "perp": {
        check(1, 1, "/perp HYPE");
        const asset = assetArg(args[0], "/perp HYPE");
        const [meta, contexts] = await withTimeout(
          hyperliquid.getPerpAssetContexts(),
          "hyperliquid",
        );
        const i = meta.universe.findIndex(
          (a) => a.name === asset && !a.isDelisted,
        );
        const c = contexts[i];
        if (i < 0 || !c)
          throw new UserError(
            "No default Hyperliquid perpetual market for " + asset + ".",
          );
        const mark = Number(c.markPx);
        const previous = Number(c.prevDayPx);
        return {
          text: [
            "Hyperliquid " + asset + " perpetual",
            "Mark price: " + fmt(mark) + " USDC",
            "Change from previous day price: " +
              (previous > 0
                ? signed(((mark - previous) / previous) * 100)
                : "n/a"),
            "Hourly funding: " + (Number(c.funding) * 100).toFixed(5) + "%",
            "Open interest: " +
              fmt(c.openInterest) +
              " " +
              asset +
              " (" +
              fmt(Number(c.openInterest) * mark) +
              " USDC)",
            "24-hour traded value: " + fmt(c.dayNtlVlm) + " USDC",
          ].join("\n"),
        };
      }
      case "wallet": {
        check(1, 1, "/wallet <public Hyperliquid address>");
        const user = args[0]!;
        if (!/^0x[0-9a-fA-F]{40}$/.test(user))
          throw new UserError(
            "Use a public address: 0x followed by 40 hexadecimal characters.",
          );
        const [perps, spot] = await withTimeout(
          Promise.all([
            hyperliquid.getPerpAccountSummary({ user }),
            hyperliquid.getSpotBalances({ user }),
          ]),
          "hyperliquid",
        );
        return {
          text: [
            "Hyperliquid wallet " + user,
            "Default perpetual account value: " +
              fmt(perps.marginSummary.accountValue) +
              " USDC",
            "Positions:",
            ...shortList(
              perps.assetPositions.map(
                ({ position: p }) =>
                  p.coin +
                  ": size " +
                  fmt(p.szi) +
                  ", entry " +
                  fmt(p.entryPx) +
                  ", unrealised PnL " +
                  fmt(p.unrealizedPnl),
              ),
            ),
            "Spot balances:",
            ...shortList(
              spot.balances.map((b) => b.coin + ": " + fmt(b.total)),
            ),
          ].join("\n"),
        };
      }
      case "watch":
      case "unwatch": {
        const usage = "/" + command + " BTC [exchange]";
        check(1, 2, usage);
        const item = {
          asset: assetArg(args[0], usage),
          exchange: exchangeArg(args[1]),
        };
        const c = this.chat(chatId);
        const i = c.watchlist.findIndex(
          (w) => w.asset === item.asset && w.exchange === item.exchange,
        );
        if (command === "unwatch") {
          if (i < 0) return { text: "That market is not in your watchlist." };
          c.watchlist.splice(i, 1);
          if (!c.watchlist.length) delete c.digest;
          await this.save();
          return {
            text:
              "Removed " +
              item.asset +
              " on " +
              item.exchange +
              "." +
              (!c.watchlist.length ? " Scheduled digests are off." : ""),
          };
        }
        if (i >= 0)
          return { text: "That market is already in your watchlist." };
        if (c.watchlist.length >= 10)
          throw new UserError("A chat can watch up to 10 markets.");
        const q = await cryptoQuote(item.exchange, item.asset);
        c.watchlist.push(item);
        await this.save();
        return { text: "Added " + item.asset + ". " + quoteLine(q) };
      }
      case "watchlist":
        check(0, 0, "/watchlist");
        return { text: await this.digest(chatId) };
      case "digest":
        check(0, 0, "/digest");
        return { text: await this.digest(chatId) };
      case "subscribe": {
        check(1, 1, "/subscribe <hours>, from 1 to 168");
        const hours = numberArg(args[0], "/subscribe 24");
        if (!Number.isInteger(hours) || hours > 168)
          throw new UserError("Choose a whole number of hours from 1 to 168.");
        const c = this.chat(chatId);
        if (!c.watchlist.length)
          throw new UserError(
            "Add a market with /watch BTC before subscribing.",
          );
        const nextAt = Date.now() + hours * HOUR;
        c.digest = {
          hours,
          nextAt,
          ...(threadId !== undefined ? { threadId } : {}),
        };
        await this.save();
        return {
          text:
            "A digest will be sent every " +
            hours +
            (hours === 1 ? " hour" : " hours") +
            ". First digest: " +
            new Date(nextAt).toISOString() +
            ".",
        };
      }
      case "unsubscribe":
        check(0, 0, "/unsubscribe");
        delete this.chat(chatId).digest;
        await this.save();
        return {
          text: "Scheduled digests are off. Your watchlist and alerts are unchanged.",
        };
      case "alert": {
        const usage =
          "/alert BTC above 100000 [exchange], or /alert BTC move 5 [exchange]";
        check(3, 4, usage);
        const asset = assetArg(args[0], usage);
        const direction = args[1]!.toLowerCase();
        if (
          direction !== "above" &&
          direction !== "below" &&
          direction !== "move"
        )
          throw new UserError("Usage: " + usage);
        const threshold = numberArg(args[2], usage);
        const exchange = exchangeArg(args[3]);
        if (this.state.alerts.filter((a) => a.chatId === chatId).length >= 20)
          throw new UserError("A chat can have up to 20 active alerts.");
        const q = await cryptoQuote(exchange, asset);
        const a: Alert = {
          id: this.state.nextId++,
          chatId,
          asset,
          exchange,
          direction,
          threshold,
          baseline: q.mid,
          expiresAt: Date.now() + 30 * DAY,
          ...(threadId !== undefined ? { threadId } : {}),
        };
        this.state.alerts.push(a);
        await this.save();
        return {
          text:
            "Created alert " +
            a.id +
            ": " +
            (await this.alertDescription(a)) +
            ". Current midpoint: " +
            fmt(q.mid) +
            " " +
            q.quote +
            ". The next check will send it if the condition is met. Expires after 30 days.",
        };
      }
      case "alerts": {
        check(0, 0, "/alerts");
        const active = this.state.alerts.filter((a) => a.chatId === chatId);
        return {
          text: active.length
            ? (
                await Promise.all(
                  active.map(
                    async (a) => a.id + ": " + (await this.alertDescription(a)),
                  ),
                )
              ).join("\n")
            : "No active alerts in this chat.",
        };
      }
      case "cancel": {
        check(1, 1, "/cancel <alert ID>");
        if (!/^\d+$/.test(args[0]!))
          throw new UserError("Usage: /cancel <alert ID>");
        const i = this.state.alerts.findIndex(
          (a) => a.chatId === chatId && a.id === Number(args[0]),
        );
        if (i < 0) return { text: "No such alert in this chat." };
        this.state.alerts.splice(i, 1);
        await this.save();
        return { text: "Cancelled alert " + Number(args[0]) + "." };
      }
      default:
        return { text: "Unknown command. Send /help for the command list." };
    }
  }

  handleUpdate(update: TelegramUpdate): Promise<void> {
    return this.exclusive(async () => {
      if (update.update_id < this.state.offset) return;
      try {
        await this.process(update);
      } finally {
        this.state.offset = update.update_id + 1;
        await this.save();
      }
    });
  }

  private limited(chatId: string): "ok" | "notify" | "skip" {
    const now = Date.now();
    let u = this.usage.get(chatId);
    if (!u || now - u.start >= 60_000) {
      u = { start: now, count: 0 };
      this.usage.set(chatId, u);
    }
    u.count++;
    return u.count <= 20 ? "ok" : u.count === 21 ? "notify" : "skip";
  }

  private async process(update: TelegramUpdate): Promise<void> {
    const callback = update.callback_query;
    const message = callback ? callback.message : update.message;
    if (!message) return;
    const chatId = String(message.chat.id);
    if (!this.options.allowedChats.includes(chatId)) return;
    const threadId = message.is_topic_message
      ? message.message_thread_id
      : undefined;
    let command: string;
    let args: string[];
    if (callback) {
      const parts = (callback.data ?? "").split(":");
      await this.options
        .transport("answerCallbackQuery", { callback_query_id: callback.id })
        .catch((error: unknown) => {
          if (!(error instanceof TelegramError) || error.code !== 400)
            throw error;
        });
      if (parts.length !== 3 || !["price", "book", "watch"].includes(parts[0]!))
        return;
      command = parts[0]!;
      args = parts.slice(1);
    } else {
      const text = message.text?.trim();
      if (!text || !text.startsWith("/")) return;
      const [head, ...rest] = text.split(/\s+/);
      const match = /^\/([a-z_]+)(?:@([a-z0-9_]+))?$/i.exec(head ?? "");
      if (!match) return;
      if (
        match[2] &&
        match[2].toLowerCase() !== this.options.username.toLowerCase()
      )
        return;
      command = match[1]!.toLowerCase();
      args = rest;
      // Old commands delivered after downtime should not recreate deleted alerts.
      if (
        message.date !== undefined &&
        Date.now() - message.date * 1000 > 10 * 60_000
      )
        return;
    }
    const limit = this.limited(chatId);
    if (limit === "skip") return;
    let reply: Reply;
    if (limit === "notify") {
      reply = {
        text: "This chat has reached 20 commands per minute. Wait a minute and try again.",
      };
    } else {
      try {
        reply = await this.execute(chatId, command, args, threadId);
      } catch (error) {
        reply = {
          text:
            error instanceof UserError
              ? error.message
              : "Could not complete the command: " +
                errorMessage(error).slice(0, 300),
        };
      }
    }
    await this.send(chatId, reply, threadId);
  }

  tick(now = Date.now(), signal?: AbortSignal): Promise<void> {
    return this.exclusive(async () => {
      const alive = this.state.alerts.filter((a) => a.expiresAt > now);
      if (alive.length !== this.state.alerts.length) {
        this.state.alerts = alive;
        await this.save();
      }
      const active = this.state.alerts.filter((a) =>
        this.options.allowedChats.includes(a.chatId),
      );
      // Fetch in batches so a large set of alerts does not open unlimited requests.
      const unique = [
        ...new Map(
          active.map((a) => [a.exchange + ":" + a.asset, a]),
        ).entries(),
      ];
      const prices = new Map<string, Quote>();
      for (let i = 0; i < unique.length && !signal?.aborted; i += 10) {
        await Promise.all(
          unique.slice(i, i + 10).map(async ([key, a]) => {
            try {
              prices.set(key, await cryptoQuote(a.exchange, a.asset));
            } catch (error) {
              console.error(
                "Alert price check failed for " +
                  key +
                  ": " +
                  errorMessage(error),
              );
            }
          }),
        );
      }
      for (const a of active) {
        if (signal?.aborted) return;
        if (!this.state.alerts.includes(a)) continue;
        const q = prices.get(a.exchange + ":" + a.asset);
        if (!q) continue;
        const change = ((q.mid - a.baseline) / a.baseline) * 100;
        const triggered =
          a.direction === "above"
            ? q.mid >= a.threshold
            : a.direction === "below"
              ? q.mid <= a.threshold
              : Math.abs(change) >= a.threshold;
        if (!triggered) continue;
        try {
          await this.send(
            a.chatId,
            {
              text:
                "Alert " +
                a.id +
                ": " +
                (await this.alertDescription(a)) +
                ".\n" +
                quoteLine(q) +
                "\nChange since creation: " +
                signed(change),
            },
            a.threadId,
          );
        } catch (error) {
          console.error(
            "Alert " + a.id + " delivery failed: " + errorMessage(error),
          );
          if (
            !signal?.aborted &&
            error instanceof TelegramError &&
            error.code === 403
          ) {
            this.state.alerts = this.state.alerts.filter(
              (x) => x.chatId !== a.chatId,
            );
            const c = this.state.chats[a.chatId];
            if (c) delete c.digest;
            await this.save();
          }
          continue;
        }
        this.state.alerts = this.state.alerts.filter((x) => x.id !== a.id);
        await this.save();
      }
    });
  }

  disableChat(chatId: string): Promise<void> {
    return this.exclusive(async () => {
      this.state.alerts = this.state.alerts.filter((a) => a.chatId !== chatId);
      const c = this.state.chats[chatId];
      if (c) delete c.digest;
      await this.save();
    });
  }

  checkDigests(now = Date.now(), signal?: AbortSignal): Promise<void> {
    return this.exclusive(async () => {
      for (const [chatId, c] of Object.entries(this.state.chats)) {
        if (signal?.aborted) return;
        const d = c.digest;
        if (!d || d.nextAt > now || !this.options.allowedChats.includes(chatId))
          continue;
        try {
          await this.send(
            chatId,
            { text: await this.digest(chatId) },
            d.threadId,
          );
          d.nextAt = Date.now() + d.hours * HOUR;
        } catch (error) {
          console.error(
            "Digest delivery failed for chat " +
              chatId +
              ": " +
              errorMessage(error),
          );
          if (
            !signal?.aborted &&
            error instanceof TelegramError &&
            error.code === 403
          ) {
            delete c.digest;
            this.state.alerts = this.state.alerts.filter(
              (a) => a.chatId !== chatId,
            );
          } else {
            d.nextAt = Date.now() + 5 * 60_000;
          }
        }
        await this.save();
      }
    });
  }
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const local = argv[0] === "--local";
  const discover = argv[0] === "--discover";
  const stopping = new AbortController();
  const stop = () => stopping.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  let timer: ReturnType<typeof setInterval> | undefined;

  try {
    if (local) {
      const bot = new CryptoTelegramBot({
        allowedChats: ["0"],
        stateFile:
          process.env.CRYPTO_TELEGRAM_LOCAL_STATE ||
          "crypto-telegram-local.json",
        username: "local_bot",
        transport: async <T,>(
          method: string,
          payload: Record<string, unknown> = {},
        ): Promise<T> => {
          if (method === "sendMessage") console.log(String(payload.text));
          return true as T;
        },
      });
      await bot.load();
      const command = argv.slice(1).join(" ");
      if (!command)
        throw new Error(
          "Usage: node crypto-telegram-bot.mts --local /price BTC",
        );
      if (command === "/check") {
        await bot.tick();
        await bot.checkDigests();
      } else {
        await bot.handleUpdate({
          update_id: bot.offset,
          message: {
            text: command.startsWith("/") ? command : "/" + command,
            chat: { id: 0, type: "private" },
          },
        });
      }
      return;
    }

    const api = createTelegramTransport(
      process.env.TELEGRAM_BOT_TOKEN ?? "",
      stopping.signal,
    );
    const me = await api<{ id: number; username?: string }>("getMe");
    if (!me.username) throw new Error("The Telegram bot has no username.");
    const webhook = await api<{ url: string }>("getWebhookInfo");
    if (webhook.url)
      throw new Error(
        "This Telegram bot has a webhook configured. Use a dedicated bot or remove its webhook before starting long polling.",
      );

    if (discover) {
      const updates = await api<TelegramUpdate[]>("getUpdates", {
        timeout: 0,
        allowed_updates: ["message", "callback_query"],
      });
      const chats = new Map<number, string>();
      for (const u of updates) {
        const chat = (u.message ?? u.callback_query?.message)?.chat;
        if (chat) chats.set(chat.id, chat.type);
      }
      if (!chats.size)
        console.log(
          "No pending chats. Send /start to your bot in Telegram and run --discover again.",
        );
      for (const [id, type] of chats) console.log(id + " (" + type + ")");
      return;
    }

    const allowedChats = (process.env.TELEGRAM_ALLOWED_CHAT_IDS ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const interval = Number(process.env.CRYPTO_TELEGRAM_INTERVAL_SECONDS ?? 30);
    if (!Number.isInteger(interval) || interval < 10 || interval > 3600)
      throw new Error(
        "CRYPTO_TELEGRAM_INTERVAL_SECONDS must be a whole number from 10 to 3600.",
      );
    const bot = new CryptoTelegramBot({
      allowedChats,
      stateFile:
        process.env.CRYPTO_TELEGRAM_STATE ||
        "crypto-telegram-" + me.id + ".json",
      transport: api,
      username: me.username,
    });
    await bot.load();
    await api("setMyCommands", { commands: COMMANDS });

    let background: Promise<void> | undefined;
    let fatal: unknown;
    const runBackground = () => {
      if (background || stopping.signal.aborted) return;
      background = (async () => {
        await bot.tick(Date.now(), stopping.signal);
        if (!stopping.signal.aborted)
          await bot.checkDigests(Date.now(), stopping.signal);
      })()
        .catch((error: unknown) => {
          fatal = error;
          stopping.abort();
        })
        .finally(() => {
          background = undefined;
        });
    };
    runBackground();
    timer = setInterval(runBackground, interval * 1000);
    console.log("Running @" + me.username + ". Press Ctrl+C to stop.");

    let failures = 0;
    try {
      while (!stopping.signal.aborted) {
        try {
          const updates = await api<TelegramUpdate[]>("getUpdates", {
            offset: bot.offset,
            timeout: 25,
            allowed_updates: ["message", "callback_query"],
          });
          failures = 0;
          for (const update of updates) {
            if (stopping.signal.aborted) break;
            try {
              await bot.handleUpdate(update);
            } catch (error) {
              if (
                error instanceof TelegramError &&
                error.code !== 401 &&
                error.code !== 409
              ) {
                console.error(
                  "Update " + update.update_id + ": " + errorMessage(error),
                );
                if (error.code === 403) {
                  const chat = (
                    update.message ?? update.callback_query?.message
                  )?.chat;
                  if (chat) await bot.disableChat(String(chat.id));
                }
                continue;
              }
              throw error;
            }
          }
        } catch (error) {
          if (stopping.signal.aborted) break;
          if (!(error instanceof TelegramError)) throw error;
          if (error.code !== 0 && error.code !== 429 && error.code < 500)
            throw error;
          failures++;
          const delay = Math.min(60, 2 ** Math.min(failures, 6));
          console.error(error.message + " Retrying in " + delay + " seconds.");
          await sleep(delay * 1000, undefined, { signal: stopping.signal });
        }
      }
    } finally {
      clearInterval(timer);
      await background;
    }
    if (fatal) throw fatal;
  } catch (error) {
    if (!stopping.signal.aborted) throw error;
  } finally {
    clearInterval(timer);
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main()
    .then(() => process.exit())
    .catch((error: unknown) => {
      console.error(errorMessage(error));
      process.exit(1);
    });
}
