import { writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import {
  RestClient as HyperliquidClient,
  WebsocketClient,
  DefaultLogger,
  type GetCandlesRequest,
  type GetFundingHistoryRequest,
  type FundingHistory,
  type SpotToken,
  type WebsocketSubscription,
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

import type { SpotOrderBookParams } from "binance";
import type { GetOrderbookParamsV5 } from "bybit-api";
import type { GetSpotOrderBookReq } from "gateio-api";
import type { SpotGetOrderBookParams } from "@siebly/kraken-api";
import {
  SpotClient as HtxSpotClient,
  type SpotGetDepthReq,
} from "@siebly/htx-api";
import { createServer, type ServerResponse } from "node:http";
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

let hyperliquid = new HyperliquidClient();
let testnetMode = false;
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
      const res = await new HtxSpotClient().getMarketDepth(params);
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

const DAY = 86_400_000;
const HOUR = 3_600_000;

export class AdaInputError extends Error {}

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new AdaInputError(message);
}

export function configureAdaNetwork(testnet: boolean): void {
  hyperliquid = new HyperliquidClient({ testnet });
  testnetMode = testnet;
  cache.clear();
}

const isExchange = (value: string): value is Exchange =>
  (EXCHANGES as readonly string[]).includes(value);

export function adaExchange(value: string): Exchange {
  const name = value.trim().toLowerCase();
  check(isExchange(name), "Unknown exchange: " + value);
  check(
    !testnetMode || name === "hyperliquid",
    "Testnet mode supports Hyperliquid only",
  );
  return name;
}

export function adaExchanges(value?: string): Exchange[] {
  if (value === undefined)
    return testnetMode ? ["hyperliquid"] : [...EXCHANGES];
  check(value.trim() !== "", "Specify at least one exchange");
  return [...new Set(value.split(",").map(adaExchange))];
}

function numeric(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function integer(
  value: string,
  name: string,
  minimum: number,
  maximum: number,
): number {
  const n = Number(value);
  check(
    /^\d+$/.test(value) && Number.isInteger(n) && n >= minimum && n <= maximum,
    name + " must be an integer from " + minimum + " to " + maximum,
  );
  return n;
}

interface Failure {
  exchange: Exchange;
  error: string;
}

export async function hyperliquidAda() {
  const end = Date.now();
  const fundingRequest: GetFundingHistoryRequest = {
    coin: "ADA",
    startTime: end - DAY,
    endTime: end,
  };
  const [meta, contexts] = await withTimeout(
    hyperliquid.getPerpAssetContexts(),
    "hyperliquid",
  );
  const listed = meta.universe.some(
    (asset) => asset.name === "ADA" && !asset.isDelisted,
  );
  if (!listed)
    throw new Error(
      "Hyperliquid did not return the ADA perpetual market on " +
        (testnetMode ? "Testnet" : "Mainnet"),
    );
  const [[spot, spotContexts], funding, predicted] = await withTimeout(
    Promise.all([
      hyperliquid.getSpotAssetContexts(),
      hyperliquid.getFundingHistory(fundingRequest),
      hyperliquid.getPredictedFundingRates(),
    ]),
    "hyperliquid",
  );
  const index = meta.universe.findIndex(
    (asset) => asset.name === "ADA" && !asset.isDelisted,
  );
  const perp = contexts[index];
  if (index < 0 || !perp)
    throw new Error(
      "Hyperliquid did not return the ADA perpetual market on " +
        (testnetMode ? "Testnet" : "Mainnet"),
    );

  const tokens = new Map(spot.tokens.map((token) => [token.index, token]));
  const spotByCoin = new Map(spotContexts.map((c) => [c.coin, c]));
  const spotMarkets = spot.universe.flatMap((pair) => {
    const base: SpotToken | undefined = tokens.get(pair.tokens[0]);
    const quote: SpotToken | undefined = tokens.get(pair.tokens[1]);
    if (!base || !quote) return [];
    const isAda = ["ADA", "UADA", "WADA"].includes(base.name.toUpperCase()) || (base.fullName ?? "").toLowerCase().includes("cardano");
    if (!isAda) return [];
    const context = spotByCoin.get(pair.name);
    return [
      {
        name: base.name + "/" + quote.name,
        coin: pair.name,
        tokenId: base.tokenId,
        fullName: base.fullName ?? null,
        hyperEvmContract: base.evmContract?.address ?? null,
        markPrice: numeric(context?.markPx),
        midPrice: numeric(context?.midPx),
        volume24hQuote: numeric(context?.dayNtlVlm),
      },
    ];
  });

  const mark = Number(perp.markPx);
  const previous = Number(perp.prevDayPx);
  const openInterest = numeric(perp.openInterest);
  const rates = funding
    .filter((f: FundingHistory) => f.coin === "ADA")
    .sort((a, b) => a.time - b.time);
  const predictions = predicted.find(([coin]) => coin === "ADA")?.[1] ?? [];

  return {
    network: testnetMode ? "testnet" : "mainnet",
    receivedAt: new Date().toISOString(),
    perpetual: {
      coin: "ADA",
      quote: "USDC",
      markPrice: mark,
      midPrice: numeric(perp.midPx),
      oraclePrice: numeric(perp.oraclePx),
      change24hPercent:
        previous > 0 ? ((mark - previous) / previous) * 100 : null,
      fundingHourly: numeric(perp.funding),
      openInterestAda: openInterest,
      openInterestUsdc: openInterest === null ? null : openInterest * mark,
      volume24hUsdc: numeric(perp.dayNtlVlm),
      maxLeverage: meta.universe[index]!.maxLeverage,
    },
    spotMarkets,
    fundingLast24h: {
      payments: rates.length,
      sum: rates.length
        ? rates.reduce((total, f) => total + Number(f.fundingRate), 0)
        : null,
      history: rates.map((f) => ({
        time: new Date(f.time).toISOString(),
        rate: Number(f.fundingRate),
      })),
    },
    predictedFunding: predictions.map(([venue, quote]) => {
      const rate = numeric(quote?.fundingRate);
      const hours = quote?.fundingIntervalHours;
      return {
        venue,
        rate,
        intervalHours: hours ?? null,
        hourlyRate:
          rate !== null && hours !== undefined && hours > 0
            ? rate / hours
            : null,
      };
    }),
  };
}

function midOf(book: Book): number {
  const bid = book.bids[0]!.price;
  const ask = book.asks[0]!.price;
  if (ask < bid)
    throw new Error(book.exchange + " returned a crossed order book");
  return (bid + ask) / 2;
}

async function collect<T>(
  selected: Exchange[],
  load: (exchange: Exchange) => Promise<T>,
): Promise<{ data: T[]; errors: Failure[] }> {
  const results = await Promise.all(
    selected.map(async (exchange) => {
      try {
        return { data: await load(exchange), failure: null };
      } catch (error) {
        return {
          data: null,
          failure: { exchange, error: errorMessage(error) },
        };
      }
    }),
  );
  const data: T[] = [];
  const errors: Failure[] = [];
  for (const result of results) {
    if (result.failure) errors.push(result.failure);
    else if (result.data !== null) data.push(result.data);
  }
  return { data, errors };
}

export async function adaPrices(selected: Exchange[] = adaExchanges()) {
  const result = await collect(selected, async (exchange) => {
    const book = await withTimeout(fetchBook(exchange, "ADA", 20), exchange);
    const bid = book.bids[0]!.price;
    const ask = book.asks[0]!.price;
    const mid = midOf(book);
    return {
      exchange,
      symbol: book.symbol,
      market: book.market,
      quote: book.quote,
      bid,
      ask,
      mid,
      spreadBasisPoints: ((ask - bid) / mid) * 10_000,
      receivedAt: book.receivedAt,
      exchangeTime: book.exchangeTime,
    };
  });
  return {
    asset: "ADA",
    network: testnetMode ? "testnet" : "mainnet",
    receivedAt: new Date().toISOString(),
    prices: result.data,
    errors: result.errors,
  };
}

function referenceAsset(value: string): "BTC" | "ETH" {
  const asset = value.toUpperCase();
  check(
    asset === "BTC" || asset === "ETH",
    "Reference asset must be BTC or ETH",
  );
  return asset;
}

export async function adaRatios(
  selected: Exchange[] = adaExchanges(),
  reference = "BTC",
) {
  const ref = referenceAsset(reference);
  const result = await collect(selected, async (exchange) => {
    const [adaBook, refBook] = await withTimeout(
      Promise.all([fetchBook(exchange, "ADA", 5), fetchBook(exchange, ref, 5)]),
      exchange,
    );
    const ada = midOf(adaBook);
    const referencePrice = midOf(refBook);
    return {
      exchange,
      quote: adaBook.quote,
      market: adaBook.market,
      ada,
      reference: ref,
      referencePrice,
      adaInReference: ada / referencePrice,
      referenceInAda: referencePrice / ada,
      adaReceivedAt: adaBook.receivedAt,
      referenceReceivedAt: refBook.receivedAt,
    };
  });
  return { derived: true, ratios: result.data, errors: result.errors };
}

export async function estimateAdaOrder(
  side: string,
  amount: string,
  selected: Exchange[] = adaExchanges(),
) {
  check(side === "buy" || side === "sell", "Side must be buy or sell");
  const size = decimalAmount(amount, 6);
  check(size > 0, "Amount must be greater than zero");
  const result = await collect(selected, async (exchange) => {
    const book = await withTimeout(fetchBook(exchange, "ADA", 20), exchange);
    const mid = midOf(book);
    const levels = side === "buy" ? book.asks : book.bids;
    let remaining = size;
    let filled = 0;
    let total = 0;
    let used = 0;
    for (const level of levels) {
      if (remaining <= size * 1e-12) break;
      const take = Math.min(remaining, level.size);
      filled += take;
      total += take * level.price;
      remaining = Math.max(0, size - filled);
      used++;
    }
    if (remaining <= size * 1e-12) remaining = 0;
    const average = filled > 0 ? total / filled : null;
    const slippage =
      average === null
        ? null
        : ((side === "buy" ? average - mid : mid - average) / mid) * 10_000;
    return {
      exchange,
      symbol: book.symbol,
      quote: book.quote,
      market: book.market,
      mid,
      requestedAda: size,
      filledAda: filled,
      unfilledAda: remaining,
      complete: remaining === 0,
      filledValue: total,
      averagePrice: average,
      slippageBasisPoints: slippage,
      levelsUsed: used,
      receivedAt: book.receivedAt,
    };
  });
  return { side, estimates: result.data, errors: result.errors };
}

function decimalAmount(value: string, decimals: number): number {
  check(
    new RegExp("^\\d{1,15}(\\.\\d{1," + decimals + "})?$").test(value),
    "Enter a non-negative decimal amount with at most " +
      decimals +
      " decimal places",
  );
  return Number(value);
}

function toScaled(value: string, decimals: number): bigint {
  const [whole = "0", fraction = ""] = value.split(".");
  check(
    value.split(".").length <= 2 &&
      /^\d{1,30}$/.test(whole) &&
      /^\d*$/.test(fraction) &&
      fraction.length <= decimals &&
      !value.endsWith("."),
    "Invalid amount: use a decimal with at most " +
      decimals +
      " decimal places",
  );
  return BigInt(whole + fraction.padEnd(decimals, "0"));
}

function fromScaled(value: bigint, decimals: number): string {
  const digits = value.toString().padStart(decimals + 1, "0");
  if (decimals === 0) return digits;
  const whole = digits.slice(0, -decimals);
  const fraction = digits.slice(-decimals).replace(/0+$/, "");
  return fraction ? whole + "." + fraction : whole;
}

export type AdaUnit = "ada" | "lovelace" | "quote";
const LOVELACE_PER_ADA = 1_000_000n;
const MAX_LOVELACE = 45_000_000_000n * 1_000_000n;

function checkLovelace(value: bigint): bigint {
  check(
    value <= MAX_LOVELACE,
    "Amount exceeds the total supply of maximum supply of 45 billion ADA",
  );
  return value;
}

export function adaUnits(amount: string, from: string) {
  check(from === "ada" || from === "lovelace", "from must be ada or lovelace");
  const lovelace = checkLovelace(toScaled(amount, from === "ada" ? 6 : 0));
  return {
    ada: fromScaled(lovelace, 6),
    lovelace: fromScaled(lovelace, 0),
  };
}
function decimalString(value: number): string {
  const text = value.toString();
  if (!text.includes("e")) return text;
  return value.toFixed(20).replace(/0+$/, "").replace(/\.$/, "");
}

export async function convertAda(
  amount: string,
  from: string,
  exchange: Exchange = "hyperliquid",
) {
  adaExchange(exchange);
  check(
    from === "ada" || from === "lovelace" || from === "quote",
    "from must be ada, lovelace or quote",
  );
  const input =
    from === "quote"
      ? toScaled(amount, 8)
      : checkLovelace(toScaled(amount, from === "ada" ? 6 : 0));
  const book = await withTimeout(fetchBook(exchange, "ADA", 5), exchange);
  const mid = midOf(book);
  const price = toScaled(decimalString(Math.round(mid * 1e8) / 1e8), 8);
  if (price === 0n) throw new Error("ADA price is too small to convert");

  let lovelace: bigint;
  let quote: bigint;
  if (from === "quote") {
    lovelace = checkLovelace((input * LOVELACE_PER_ADA) / price);
    quote = input;
  } else {
    lovelace = input;
    quote = (lovelace * price) / LOVELACE_PER_ADA;
  }
  return {
    ada: fromScaled(lovelace, 6),
    lovelace: fromScaled(lovelace, 0),
    value: fromScaled(quote, 8),
    quote: book.quote,
    exchange,
    mid,
    receivedAt: book.receivedAt,
  };
}

function pairFilter(value?: string): string[] | undefined {
  if (value === undefined) return undefined;
  check(value.trim() !== "", "Specify at least one asset");
  const assets = value.split(",").map((part) => part.trim().toUpperCase());
  for (const asset of assets)
    check(/^[A-Z0-9]{1,20}$/.test(asset), "Invalid asset: " + asset);
  return [...new Set(assets)];
}

interface FilterFields {
  filterType: string;
  tickSize?: string;
  minQty?: string;
  stepSize?: string;
  minNotional?: string;
}

export async function adaPairs(value?: string) {
  const filter = pairFilter(value);
  check(!testnetMode, "The pairs command reads Binance Mainnet only");
  const info = await withTimeout(binance.getExchangeInfo(), "binance");
  const symbols = info.symbols.filter(
    (s) =>
      s.status === "TRADING" &&
      s.isSpotTradingAllowed &&
      (s.baseAsset === "ADA" || s.quoteAsset === "ADA"),
  );
  const counter = (s: { baseAsset: string; quoteAsset: string }) =>
    s.baseAsset === "ADA" ? s.quoteAsset : s.baseAsset;
  const selected = filter
    ? symbols.filter((s) => filter.includes(counter(s)))
    : symbols;
  const tickers = selected.length
    ? await withTimeout(
        binance.getSymbolOrderBookTicker({
          symbols: selected.map((s) => s.symbol),
        }),
        "binance",
      )
    : [];
  const books = new Map(
    (Array.isArray(tickers) ? tickers : [tickers]).map((t) => [t.symbol, t]),
  );
  const markets = selected.map((s) => {
    const book = books.get(s.symbol);
    const bid = numeric(book?.bidPrice);
    const ask = numeric(book?.askPrice);
    const mid =
      bid !== null && ask !== null && bid > 0 && ask >= bid
        ? (bid + ask) / 2
        : null;
    const filters = s.filters as readonly FilterFields[];
    const price = filters.find((f) => f.filterType === "PRICE_FILTER");
    const lot = filters.find((f) => f.filterType === "LOT_SIZE");
    const notional = filters.find(
      (f) => f.filterType === "NOTIONAL" || f.filterType === "MIN_NOTIONAL",
    );
    return {
      symbol: s.symbol,
      base: s.baseAsset,
      quote: s.quoteAsset,
      counterAsset: counter(s),
      bid,
      ask,
      mid,
      spreadBps:
        mid !== null && bid !== null && ask !== null
          ? ((ask - bid) / mid) * 10_000
          : null,
      counterPerAda:
        mid === null ? null : s.baseAsset === "ADA" ? mid : 1 / mid,
      priceTick: price?.tickSize ?? null,
      minimumQuantity: lot?.minQty ?? null,
      quantityStep: lot?.stepSize ?? null,
      minimumNotional: notional?.minNotional ?? null,
    };
  });
  return {
    exchange: "binance",
    receivedAt: new Date().toISOString(),
    markets,
    unavailable: (filter ?? []).filter(
      (asset) => !selected.some((s) => counter(s) === asset),
    ),
  };
}

export function parseAdaDate(value: string, now = Date.now()): number {
  check(/^\d{4}-\d{2}-\d{2}$/.test(value), "Use a date in YYYY-MM-DD format");
  const start = Date.parse(value + "T00:00:00Z");
  check(
    Number.isFinite(start) &&
      new Date(start).toISOString().slice(0, 10) === value,
    "Invalid calendar date: " + value,
  );
  check(start >= Date.UTC(2020, 2, 16), "Date must be on or after 2020-03-16");
  check(start < Math.floor(now / HOUR) * HOUR, "Choose an earlier UTC date");
  return start;
}

function quoteFor(exchange: Exchange): "USD" | "USDC" | "USDT" {
  if (exchange === "hyperliquid") return "USDC";
  if (exchange === "coinbase" || exchange === "kraken") return "USD";
  return "USDT";
}

export async function adaHistory(
  date: string,
  count = 7,
  interval: "1h" | "1d" = "1d",
  selected: Exchange[] = adaExchanges(),
  withRatio = false,
  reference = "BTC",
) {
  const start = parseAdaDate(date);
  check(
    Number.isInteger(count) &&
      count >= 1 &&
      count <= (interval === "1d" ? 31 : 168),
    interval === "1d"
      ? "count must be from 1 to 31 days"
      : "count must be from 1 to 168 hours",
  );
  const step = INTERVAL_MS[interval];
  const end = start + count * step;
  check(
    end <= Math.floor(Date.now() / step) * step,
    "The requested range must contain only completed intervals",
  );

  const ref = referenceAsset(reference);
  const results = [];
  for (let offset = 0; offset < selected.length; offset += 5) {
    const batch = selected.slice(offset, offset + 5);
    results.push(
      ...(await Promise.all(
        batch.map(async (exchange) => {
          const ada = await download(
            { exchange, asset: "ADA", interval },
            start,
            end,
          );
          const btc = withRatio
            ? await download({ exchange, asset: ref, interval }, start, end)
            : null;
          const btcByTime = new Map(
            (btc?.candles ?? []).map((c) => [c.timestamp, c]),
          );
          return {
            exchange,
            market:
              exchange === "hyperliquid" || exchange === "htx"
                ? "perpetual"
                : "spot",
            quote: quoteFor(exchange),
            complete:
              ada.missing.length === 0 &&
              !ada.error &&
              (!btc || (btc.missing.length === 0 && !btc.error)),
            candles: ada.candles.map((c) => {
              const b = btcByTime.get(c.timestamp);
              return {
                time: new Date(c.timestamp).toISOString(),
                symbol: c.symbol,
                open: c.open,
                high: c.high,
                low: c.low,
                close: c.close,
                volumeAda: c.volume,
                ...(withRatio
                  ? {
                      adaInReference:
                        b && b.close > 0 ? c.close / b.close : null,
                    }
                  : {}),
              };
            }),
            missing: ada.missing.map((t) => new Date(t).toISOString()),
            errors: [ada.error, btc?.error].filter(
              (e): e is string => e !== undefined,
            ),
          };
        }),
      )),
    );
  }
  return {
    asset: "ADA",
    ...(withRatio ? { reference: ref } : {}),
    interval,
    network: testnetMode ? "testnet" : "mainnet",
    results,
  };
}

type History = Awaited<ReturnType<typeof adaHistory>>;

export async function analyseAda(
  date: string,
  count = 30,
  selected: Exchange[] = adaExchanges(),
) {
  const history = await adaHistory(date, count, "1d", selected, true, "BTC");
  return {
    asset: "ADA",
    network: history.network,
    startDate: date,
    days: count,
    results: history.results.map((r) => {
      const base = {
        exchange: r.exchange,
        market: r.market,
        quote: r.quote,
        complete: r.complete,
        missing: r.missing,
        errors: r.errors,
      };
      if (!r.complete || r.candles.length === 0) return { ...base, analysis: null };
      const candles = r.candles;
      const first = candles[0]!;
      const last = candles[candles.length - 1]!;
      let peak = first.open;
      let maxDrawdown = 0;
      for (const c of candles) {
        peak = Math.max(peak, c.close);
        if (peak > 0) maxDrawdown = Math.max(maxDrawdown, (peak - c.close) / peak);
      }
      const adaReturns: number[] = [];
      const btcReturns: number[] = [];
      for (let i = 1; i < candles.length; i++) {
        const a = candles[i - 1]!;
        const b = candles[i]!;
        adaReturns.push(Math.log(b.close / a.close));
        const ar = "adaInReference" in a ? a.adaInReference : null;
        const br = "adaInReference" in b ? b.adaInReference : null;
        if (ar && br) btcReturns.push(Math.log((b.close / br) / (a.close / ar)));
      }
      const mean = (xs: number[]) => xs.reduce((sum, x) => sum + x, 0) / xs.length;
      let correlation: number | null = null;
      let volatility: number | null = null;
      if (adaReturns.length >= 2) {
        const mx = mean(adaReturns);
        const vx = adaReturns.reduce((sum, x) => sum + (x - mx) ** 2, 0);
        volatility = Math.sqrt(vx / (adaReturns.length - 1)) * Math.sqrt(365) * 100;
        if (btcReturns.length === adaReturns.length) {
          const my = mean(btcReturns);
          const vy = btcReturns.reduce((sum, y) => sum + (y - my) ** 2, 0);
          const cov = adaReturns.reduce((sum, x, i) => sum + (x - mx) * (btcReturns[i]! - my), 0);
          if (vx > 0 && vy > 0) correlation = cov / Math.sqrt(vx * vy);
        }
      }
      const volume = candles.reduce((sum, c) => sum + c.volumeAda, 0);
      const weighted = candles.reduce(
        (sum, c) => sum + ((c.high + c.low + c.close) / 3) * c.volumeAda,
        0,
      );
      const firstRatio = "adaInReference" in first ? first.adaInReference : null;
      const lastRatio = "adaInReference" in last ? last.adaInReference : null;
      return {
        ...base,
        analysis: {
          firstOpen: first.open,
          lastClose: last.close,
          changePercent: (last.close / first.open - 1) * 100,
          high: Math.max(...candles.map((c) => c.high)),
          low: Math.min(...candles.map((c) => c.low)),
          maxDrawdownPercent: maxDrawdown * 100,
          annualisedVolatilityPercent: volatility,
          correlationWithBtc: correlation,
          adaBtcChangePercent:
            firstRatio && lastRatio ? (lastRatio / firstRatio - 1) * 100 : null,
          volumeAda: volume,
          estimatedVwap: volume > 0 ? weighted / volume : null,
        },
      };
    }),
  };
}

export function adaCsv(history: History): string {
  const fields = [
    "exchange",
    "market",
    "quote",
    "time",
    "symbol",
    "open",
    "high",
    "low",
    "close",
    "volumeAda",
    "reference",
    "adaInReference",
  ];
  const cell = (v: string | number | null | undefined) => {
    const s = v === null || v === undefined ? "" : String(v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const lines = [fields.join(",")];
  for (const r of history.results) {
    for (const c of r.candles) {
      lines.push(
        [
          r.exchange,
          r.market,
          r.quote,
          c.time,
          c.symbol,
          c.open,
          c.high,
          c.low,
          c.close,
          c.volumeAda,
          history.reference ?? null,
          "adaInReference" in c ? c.adaInReference : null,
        ]
          .map(cell)
          .join(","),
      );
    }
  }
  return lines.join("\n") + "\n";
}

interface CacheEntry {
  expires: number;
  value: Promise<unknown>;
}
const cache = new Map<string, CacheEntry>();

function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
  const current = cache.get(key);
  if (current && current.expires > Date.now())
    return current.value as Promise<T>;
  if (cache.size >= 200) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  const value = load().catch((error: unknown) => {
    if (cache.get(key)?.value === value) cache.delete(key);
    throw error;
  });
  cache.set(key, { expires: Date.now() + 10_000, value });
  return value;
}

interface AdaEvent {
  channel: "bbo" | "trade";
  coin: "ADA";
  [key: string]: unknown;
}

async function openStream(receive: (event: AdaEvent) => void) {
  const ws = new WebsocketClient(
    { testnet: testnetMode },
    { ...DefaultLogger, info() {}, trace() {} },
  );
  ws.on("message", (event) => {
    try {
      if (event.channel === "bbo" && event.data.coin === "ADA") {
        const [bid, ask] = event.data.bbo;
        receive({
          channel: "bbo",
          coin: "ADA",
          quote: "USDC",
          bid: bid ? { price: Number(bid.px), sizeAda: Number(bid.sz) } : null,
          ask: ask ? { price: Number(ask.px), sizeAda: Number(ask.sz) } : null,
          receivedAt: new Date().toISOString(),
        });
      } else if (event.channel === "trades") {
        for (const trade of event.data) {
          if (trade.coin !== "ADA") continue;
          receive({
            channel: "trade",
            coin: "ADA",
            quote: "USDC",
            id: trade.tid,
            time: new Date(trade.time).toISOString(),
            side: trade.side === "B" ? "buy" : "sell",
            price: Number(trade.px),
            sizeAda: Number(trade.sz),
          });
        }
      }
    } catch (error) {
      console.error("Invalid WebSocket data:", errorMessage(error));
    }
  });
  ws.on("exception", (error) =>
    console.error("WebSocket exception:", errorMessage(error)),
  );
  const topics: WebsocketSubscription[] = [
    { type: "bbo", coin: "ADA" },
    { type: "trades", coin: "ADA" },
  ];
  return { ws, ready: ws.subscribe(topics) };
}

export async function streamAda(seconds = 10): Promise<number> {
  let count = 0;
  let fail: (error: unknown) => void = () => {};
  const failure = new Promise<never>((_, reject) => {
    fail = reject;
  });
  const stream = await openStream((event) => {
    count++;
    console.log(JSON.stringify(event));
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stop = () => {};
  try {
    const stopped = new Promise<void>((done) => {
      stop = done;
    });
    timer = setTimeout(stop, seconds * 1000);
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
    stream.ready.catch(fail);
    await Promise.race([stopped, failure]);
  } finally {
    clearTimeout(timer);
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
    stream.ws.closeAll();
  }
  if (count === 0) throw new Error("No ADA WebSocket data received");
  return count;
}

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  if (res.destroyed) return;
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(data) + "\n");
}

function historyFrom(params: URLSearchParams): Promise<History> {
  const date = params.get("date") ?? previousDays(7);
  const interval = params.get("interval") ?? "1d";
  check(interval === "1d" || interval === "1h", "interval must be 1d or 1h");
  const count = integer(
    params.get("count") ?? "7",
    "count",
    1,
    interval === "1d" ? 31 : 168,
  );
  const ratio = params.get("ratio") ?? "false";
  check(ratio === "true" || ratio === "false", "ratio must be true or false");
  const reference = referenceAsset(params.get("against") ?? "BTC");
  return adaHistory(
    date,
    count,
    interval,
    adaExchanges(params.get("exchanges") ?? undefined),
    ratio === "true",
    reference,
  );
}

function previousDays(days: number): string {
  return new Date(Math.floor(Date.now() / DAY) * DAY - days * DAY)
    .toISOString()
    .slice(0, 10);
}

export function createAdaServer() {
  const listeners = new Set<ServerResponse>();
  let stream: ReturnType<typeof openStream> | null = null;
  let heartbeat: ReturnType<typeof setInterval> | undefined;

  const stopStream = () => {
    if (heartbeat) clearInterval(heartbeat);
    heartbeat = undefined;
    const current = stream;
    stream = null;
    if (current) void current.then(({ ws }) => ws.closeAll());
  };

  const remove = (res: ServerResponse) => {
    listeners.delete(res);
    res.end();
    if (!listeners.size) stopStream();
  };

  const broadcast = (event: AdaEvent) => {
    for (const res of listeners) {
      if (res.writableLength > 1_000_000) {
        listeners.delete(res);
        res.destroy();
      } else {
        res.write(
          "event: " +
            event.channel +
            "\ndata: " +
            JSON.stringify(event) +
            "\n\n",
        );
      }
    }
    if (!listeners.size && stream) stopStream();
  };

  const server = createServer(async (req, res) => {
    try {
      if (req.method !== "GET") {
        res.setHeader("allow", "GET");
        sendJson(res, 405, { error: "Only GET is supported" });
        return;
      }
      const url = new URL(req.url ?? "/", "http://localhost");
      const p = url.searchParams;
      const key = url.pathname + "?" + p.toString();
      switch (url.pathname) {
        case "/api/ada":
          sendJson(res, 200, await cached(key, hyperliquidAda));
          return;
        case "/api/pairs": {
          const assets = p.get("assets") ?? undefined;
          pairFilter(assets);
          check(!testnetMode, "The pairs command reads Binance Mainnet only");
          sendJson(
            res,
            200,
            await cached(JSON.stringify(["pairs", assets ?? null]), () =>
              adaPairs(assets),
            ),
          );
          return;
        }
        case "/api/analysis": {
          const result = await cached(key, () =>
            analyseAda(
              p.get("date") ?? previousDays(30),
              integer(p.get("count") ?? "30", "count", 1, 31),
              adaExchanges(p.get("exchanges") ?? undefined),
            ),
          );
          sendJson(res, result.results.some((r) => r.complete) ? 200 : 502, result);
          return;
        }
        case "/api/prices": {
          const selected = adaExchanges(p.get("exchanges") ?? undefined);
          sendJson(
            res,
            200,
            await cached("prices:" + selected.join(","), () =>
              adaPrices(selected),
            ),
          );
          return;
        }
        case "/api/ratios": {
          const selected = adaExchanges(p.get("exchanges") ?? undefined);
          const reference = referenceAsset(p.get("against") ?? "BTC");
          sendJson(
            res,
            200,
            await cached(JSON.stringify(["ratios", selected, reference]), () =>
              adaRatios(selected, reference),
            ),
          );
          return;
        }
        case "/api/estimate": {
          // Limit cache growth by validating input before caching.
          const side = p.get("side") ?? "buy";
          const amount = p.get("amount") ?? "1";
          check(side === "buy" || side === "sell", "Side must be buy or sell");
          check(
            decimalAmount(amount, 6) > 0,
            "Amount must be greater than zero",
          );
          const selected = adaExchanges(p.get("exchanges") ?? undefined);
          sendJson(
            res,
            200,
            await cached(
              JSON.stringify(["estimate", side, amount, selected]),
              () => estimateAdaOrder(side, amount, selected),
            ),
          );
          return;
        }
        case "/api/convert": {
          const amount = p.get("amount") ?? "1";
          const from = p.get("from") ?? "ada";
          if (from !== "quote") {
            if (p.get("units") === "true") {
              sendJson(res, 200, adaUnits(amount, from));
              return;
            }
          }
          const value = await convertAda(
            amount,
            from,
            adaExchange(p.get("exchange") ?? "hyperliquid"),
          );
          sendJson(res, 200, value);
          return;
        }
        case "/api/history": {
          const format = p.get("format") ?? "json";
          check(
            format === "json" || format === "csv",
            "format must be json or csv",
          );
          const history = await historyFrom(p);
          if (format === "csv") {
            res.writeHead(200, {
              "content-type": "text/csv; charset=utf-8",
              "cache-control": "no-store",
              "x-complete": String(history.results.every((r) => r.complete)),
            });
            res.end(adaCsv(history));
          } else sendJson(res, 200, history);
          return;
        }
        case "/api/events": {
          if (listeners.size >= 100) {
            sendJson(res, 503, { error: "Too many event stream clients" });
            return;
          }
          res.writeHead(200, {
            "content-type": "text/event-stream",
            "cache-control": "no-cache",
            connection: "keep-alive",
          });
          res.write(": connected\n\n");
          listeners.add(res);
          res.on("close", () => remove(res));
          if (!stream) {
            const current = openStream(broadcast);
            stream = current;
            heartbeat = setInterval(() => {
              for (const client of listeners) client.write(": heartbeat\n\n");
            }, 15_000);
            current
              .then(({ ready }) => ready)
              .catch((error: unknown) => {
                console.error(
                  "WebSocket subscription failed:",
                  errorMessage(error),
                );
                if (stream === current) {
                  for (const client of [...listeners]) remove(client);
                }
              });
          }
          return;
        }
        default:
          sendJson(res, 404, { error: "Unknown endpoint" });
      }
    } catch (error) {
      if (error instanceof AdaInputError)
        sendJson(res, 400, { error: error.message });
      else {
        console.error(errorMessage(error));
        sendJson(res, 502, {
          error: "Could not retrieve ADA market data",
        });
      }
    }
  });
  server.on("close", stopStream);
  return {
    server,
    close(): Promise<void> {
      for (const res of [...listeners]) {
        listeners.delete(res);
        res.end();
      }
      stopStream();
      return new Promise((done) => {
        server.close(() => done());
        server.closeAllConnections();
      });
    },
  };
}

const help = [
  "Usage: node ada-api.mts <command> [options]",
  "  hyperliquid                         ADA perpetual, Spot markets and funding",
  "  price                               Current ADA quotes from 10 exchanges",
  "  ratio --against BTC|ETH             Derived ADA/BTC or ADA/ETH ratios",
  "  pairs --assets BTC,EUR,BNB        Direct ADA Spot pairs and order rules on Binance",
  "  estimate --side buy --amount 10      Estimate an order from order book levels",
  "  convert --amount 1.5 --from ada      Convert ADA, lovelace or quote currency",
  "  history --date YYYY-MM-DD --count 7  Completed daily or hourly candles",
  "  stream --seconds 10                 Live Hyperliquid quotes and trades",
  "  serve --port 8080                   Local REST API and event stream",
  "",
  "Common options:",
  "  --exchanges hyperliquid,binance",
  "  --testnet                           Hyperliquid Testnet only",
  "  --exchange hyperliquid              Exchange used for conversion",
  "  --units                             Convert units without a price request",
  "  --interval 1d|1h                    History interval",
  "  --ratio                             Include historical ADA/BTC or ADA/ETH ratios",
  "  --against BTC|ETH                   Reference asset for ratios",
  "  analysis --count 30                 ADA returns, volatility and drawdown against BTC",
  "  --assets BTC,EUR                    Filter direct ADA pairs",
  "  --csv ada.csv                    Save history as CSV",
].join("\n");

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      exchanges: { type: "string" },
      exchange: { type: "string" },
      testnet: { type: "boolean" },
      date: { type: "string" },
      count: { type: "string" },
      interval: { type: "string" },
      ratio: { type: "boolean" },
      csv: { type: "string" },
      against: { type: "string" },
      assets: { type: "string" },
      amount: { type: "string" },
      from: { type: "string" },
      units: { type: "boolean" },
      side: { type: "string" },
      seconds: { type: "string" },
      port: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  const command = positionals[0];
  if (values.help || !command) {
    console.log(help);
    return;
  }
  check(positionals.length === 1, "Specify one command");
  if (values.testnet) configureAdaNetwork(true);
  const selected = adaExchanges(values.exchanges);
  let output: unknown;
  let incomplete = false;

  switch (command) {
    case "hyperliquid":
      output = await hyperliquidAda();
      break;
    case "pairs": {
      const result = await adaPairs(values.assets);
      output = result;
      incomplete = result.unavailable.length > 0;
      break;
    }
    case "analysis": {
      const result = await analyseAda(
        values.date ?? previousDays(integer(values.count ?? "30", "count", 1, 31)),
        integer(values.count ?? "30", "count", 1, 31),
        selected,
      );
      output = result;
      incomplete = result.results.some((r) => !r.complete);
      break;
    }
    case "price": {
      const result = await adaPrices(selected);
      output = result;
      incomplete = result.errors.length > 0;
      break;
    }
    case "ratio": {
      const result = await adaRatios(selected, values.against);
      output = result;
      incomplete = result.errors.length > 0;
      break;
    }
    case "estimate": {
      const result = await estimateAdaOrder(
        values.side ?? "buy",
        values.amount ?? "1",
        selected,
      );
      output = result;
      incomplete = result.errors.length > 0;
      break;
    }
    case "convert":
      output = values.units
        ? adaUnits(values.amount ?? "1", values.from ?? "ada")
        : await convertAda(
            values.amount ?? "1",
            values.from ?? "ada",
            adaExchange(values.exchange ?? "hyperliquid"),
          );
      break;
    case "history": {
      const p = new URLSearchParams();
      if (values.date !== undefined) p.set("date", values.date);
      if (values.count !== undefined) p.set("count", values.count);
      if (values.interval !== undefined) p.set("interval", values.interval);
      p.set("exchanges", selected.join(","));
      p.set("ratio", String(values.ratio ?? false));
      if (values.against !== undefined) p.set("against", values.against);
      const history = await historyFrom(p);
      incomplete = history.results.some((r) => !r.complete);
      if (values.csv) {
        await writeFile(values.csv, adaCsv(history));
        output = {
          saved: values.csv,
          complete: !incomplete,
          results: history.results.map((r) => ({
            exchange: r.exchange,
            candles: r.candles.length,
            missing: r.missing,
            errors: r.errors,
          })),
        };
      } else output = history;
      break;
    }
    case "stream":
      await streamAda(integer(values.seconds ?? "10", "seconds", 1, 3600));
      break;
    case "serve": {
      const port = integer(values.port ?? "8080", "port", 1, 65535);
      const app = createAdaServer();
      app.server.listen(port, "127.0.0.1", () =>
        console.log("ADA API listening on http://127.0.0.1:" + port),
      );
      const stop = () => void app.close();
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
      return;
    }
    default:
      throw new AdaInputError("Unknown command: " + command + "\n" + help);
  }
  if (output !== undefined) console.log(JSON.stringify(output, null, 2));
  if (incomplete) process.exitCode = 1;
  setTimeout(() => process.exit(), 100).unref();
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().catch((error: unknown) => {
    console.error(errorMessage(error));
    process.exitCode = 1;
    setTimeout(() => process.exit(), 100).unref();
  });
}
