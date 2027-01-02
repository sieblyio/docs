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

export class SolanaInputError extends Error {}

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new SolanaInputError(message);
}

export function configureSolanaNetwork(testnet: boolean): void {
  hyperliquid = new HyperliquidClient({ testnet });
  testnetMode = testnet;
  cache.clear();
}

const isExchange = (value: string): value is Exchange =>
  (EXCHANGES as readonly string[]).includes(value);

export function solanaExchange(value: string): Exchange {
  const name = value.trim().toLowerCase();
  check(isExchange(name), "Unknown exchange: " + value);
  check(
    !testnetMode || name === "hyperliquid",
    "Testnet mode supports Hyperliquid only",
  );
  return name;
}

export function solanaExchanges(value?: string): Exchange[] {
  if (value === undefined)
    return testnetMode ? ["hyperliquid"] : [...EXCHANGES];
  check(value.trim() !== "", "Specify at least one exchange");
  return [...new Set(value.split(",").map(solanaExchange))];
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

export async function hyperliquidSolana() {
  const end = Date.now();
  const fundingRequest: GetFundingHistoryRequest = {
    coin: "SOL",
    startTime: end - DAY,
    endTime: end,
  };
  const [[meta, contexts], [spot, spotContexts], funding, predicted] =
    await withTimeout(
      Promise.all([
        hyperliquid.getPerpAssetContexts(),
        hyperliquid.getSpotAssetContexts(),
        hyperliquid.getFundingHistory(fundingRequest),
        hyperliquid.getPredictedFundingRates(),
      ]),
      "hyperliquid",
    );
  const index = meta.universe.findIndex((asset) => asset.name === "SOL");
  const perp = contexts[index];
  if (index < 0 || !perp)
    throw new Error("Hyperliquid did not return the SOL perpetual market");

  const tokens = new Map(spot.tokens.map((token) => [token.index, token]));
  const spotByCoin = new Map(spotContexts.map((c) => [c.coin, c]));
  const spotMarkets = spot.universe.flatMap((pair) => {
    const base: SpotToken | undefined = tokens.get(pair.tokens[0]);
    const quote: SpotToken | undefined = tokens.get(pair.tokens[1]);
    if (!base || !quote) return [];
    const isSolana =
      base.name === "SOL" ||
      (base.name === "USOL" && base.fullName === "Unit Solana");
    if (!isSolana) return [];
    const context = spotByCoin.get(pair.name);
    return [
      {
        name: base.name + "/" + quote.name,
        coin: pair.name,
        tokenId: base.tokenId,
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
    .filter((f: FundingHistory) => f.coin === "SOL")
    .sort((a, b) => a.time - b.time);
  const predictions = predicted.find(([coin]) => coin === "SOL")?.[1] ?? [];

  return {
    network: testnetMode ? "testnet" : "mainnet",
    receivedAt: new Date().toISOString(),
    perpetual: {
      coin: "SOL",
      quote: "USDC",
      markPrice: mark,
      midPrice: numeric(perp.midPx),
      oraclePrice: numeric(perp.oraclePx),
      change24hPercent:
        previous > 0 ? ((mark - previous) / previous) * 100 : null,
      fundingHourly: numeric(perp.funding),
      openInterestSol: openInterest,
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

export const SOLANA_ECOSYSTEM = [
  "JUP",
  "JTO",
  "PYTH",
  "kBONK",
  "WIF",
  "PUMP",
  "FARTCOIN",
  "POPCAT",
  "TNSR",
] as const;

function ecosystemTokens(value?: string): string[] {
  const known: readonly string[] = SOLANA_ECOSYSTEM;
  if (value === undefined) return [...known];
  check(value.trim() !== "", "Specify at least one Solana ecosystem token");
  return [
    ...new Set(
      value.split(",").map((part) => {
        const token = known.find(
          (t) => t.toLowerCase() === part.trim().toLowerCase(),
        );
        check(
          token !== undefined,
          "Unknown token: " + part + ". Use " + known.join(", "),
        );
        return token;
      }),
    ),
  ];
}

export async function solanaEcosystem(value?: string) {
  const selected = ecosystemTokens(value);
  const [meta, contexts] = await withTimeout(
    hyperliquid.getPerpAssetContexts(),
    "hyperliquid",
  );
  const byCoin = new Map(
    meta.universe.flatMap((asset, index) => {
      const context = contexts[index];
      return context && !asset.isDelisted
        ? [[asset.name, context] as const]
        : [];
    }),
  );
  const solPrice = numeric(byCoin.get("SOL")?.markPx);
  if (solPrice === null || solPrice <= 0)
    throw new Error("Hyperliquid did not return the SOL perpetual market");
  const markets = [];
  const unavailable = [];
  for (const coin of selected) {
    const context = byCoin.get(coin);
    if (!context) {
      unavailable.push(coin);
      continue;
    }
    const multiplier = coin === "kBONK" ? 1000 : 1;
    const mark = numeric(context.markPx);
    const previous = numeric(context.prevDayPx);
    const openInterest = numeric(context.openInterest);
    markets.push({
      coin,
      contractAsset: coin === "kBONK" ? "BONK" : coin,
      tokensPerContractUnit: multiplier,
      markPrice: mark,
      markPricePerToken: mark === null ? null : mark / multiplier,
      midPrice: numeric(context.midPx),
      change24hPercent:
        mark !== null && previous !== null && previous > 0
          ? ((mark - previous) / previous) * 100
          : null,
      fundingHourly: numeric(context.funding),
      openInterestUsdc:
        openInterest !== null && mark !== null ? openInterest * mark : null,
      volume24hUsdc: numeric(context.dayNtlVlm),
      solPerToken: mark === null ? null : mark / multiplier / solPrice,
    });
  }
  return {
    network: testnetMode ? "testnet" : "mainnet",
    quote: "USDC",
    receivedAt: new Date().toISOString(),
    solMarkPrice: solPrice,
    markets,
    unavailable,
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

export async function solanaPrices(selected: Exchange[] = solanaExchanges()) {
  const result = await collect(selected, async (exchange) => {
    const book = await withTimeout(fetchBook(exchange, "SOL", 20), exchange);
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
    asset: "SOL",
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

export async function solanaRatios(
  selected: Exchange[] = solanaExchanges(),
  reference = "BTC",
) {
  const ref = referenceAsset(reference);
  const result = await collect(selected, async (exchange) => {
    const [solBook, refBook] = await withTimeout(
      Promise.all([fetchBook(exchange, "SOL", 5), fetchBook(exchange, ref, 5)]),
      exchange,
    );
    const sol = midOf(solBook);
    const referencePrice = midOf(refBook);
    return {
      exchange,
      quote: solBook.quote,
      market: solBook.market,
      sol,
      reference: ref,
      referencePrice,
      solInReference: sol / referencePrice,
      referenceInSol: referencePrice / sol,
      solReceivedAt: solBook.receivedAt,
      referenceReceivedAt: refBook.receivedAt,
    };
  });
  return { derived: true, ratios: result.data, errors: result.errors };
}

export async function estimateSolanaOrder(
  side: string,
  amount: string,
  selected: Exchange[] = solanaExchanges(),
) {
  check(side === "buy" || side === "sell", "Side must be buy or sell");
  const size = decimalAmount(amount, 9);
  check(size > 0, "Amount must be greater than zero");
  const result = await collect(selected, async (exchange) => {
    const book = await withTimeout(fetchBook(exchange, "SOL", 20), exchange);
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
      requestedSol: size,
      filledSol: filled,
      unfilledSol: remaining,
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

export type SolanaUnit = "sol" | "lamports" | "quote";
const LAMPORTS_PER_SOL = 1_000_000_000n;
const MAX_U64 = 2n ** 64n - 1n;

function checkLamports(value: bigint): bigint {
  check(value <= MAX_U64, "Amount exceeds the unsigned 64-bit lamport range");
  return value;
}

export function solanaUnits(amount: string, from: string) {
  check(from === "sol" || from === "lamports", "from must be sol or lamports");
  const lamports = checkLamports(toScaled(amount, from === "sol" ? 9 : 0));
  return {
    sol: fromScaled(lamports, 9),
    lamports: fromScaled(lamports, 0),
  };
}
function decimalString(value: number): string {
  const text = value.toString();
  if (!text.includes("e")) return text;
  return value.toFixed(20).replace(/0+$/, "").replace(/\.$/, "");
}

export async function convertSolana(
  amount: string,
  from: string,
  exchange: Exchange = "hyperliquid",
) {
  solanaExchange(exchange);
  check(
    from === "sol" || from === "lamports" || from === "quote",
    "from must be sol, lamports or quote",
  );
  const input =
    from === "quote"
      ? toScaled(amount, 8)
      : checkLamports(toScaled(amount, from === "sol" ? 9 : 0));
  const book = await withTimeout(fetchBook(exchange, "SOL", 5), exchange);
  const mid = midOf(book);
  const price = toScaled(decimalString(Math.round(mid * 1e8) / 1e8), 8);
  if (price === 0n) throw new Error("SOL price is too small to convert");

  let lamports: bigint;
  let quote: bigint;
  if (from === "quote") {
    lamports = checkLamports((input * LAMPORTS_PER_SOL) / price);
    quote = input;
  } else {
    lamports = input;
    quote = (lamports * price) / LAMPORTS_PER_SOL;
  }
  return {
    sol: fromScaled(lamports, 9),
    lamports: fromScaled(lamports, 0),
    value: fromScaled(quote, 8),
    quote: book.quote,
    exchange,
    mid,
    receivedAt: book.receivedAt,
  };
}

export function parseSolanaDate(value: string, now = Date.now()): number {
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

export async function solanaHistory(
  date: string,
  count = 7,
  interval: "1h" | "1d" = "1d",
  selected: Exchange[] = solanaExchanges(),
  withRatio = false,
  reference = "BTC",
) {
  const start = parseSolanaDate(date);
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
          const sol = await download(
            { exchange, asset: "SOL", interval },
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
              sol.missing.length === 0 &&
              !sol.error &&
              (!btc || (btc.missing.length === 0 && !btc.error)),
            candles: sol.candles.map((c) => {
              const b = btcByTime.get(c.timestamp);
              return {
                time: new Date(c.timestamp).toISOString(),
                symbol: c.symbol,
                open: c.open,
                high: c.high,
                low: c.low,
                close: c.close,
                volumeSol: c.volume,
                ...(withRatio
                  ? {
                      solInReference: b && b.close > 0 ? c.close / b.close : null,
                    }
                  : {}),
              };
            }),
            missing: sol.missing.map((t) => new Date(t).toISOString()),
            errors: [sol.error, btc?.error].filter(
              (e): e is string => e !== undefined,
            ),
          };
        }),
      )),
    );
  }
  return {
    asset: "SOL",
    ...(withRatio ? { reference: ref } : {}),
    interval,
    network: testnetMode ? "testnet" : "mainnet",
    results,
  };
}

type History = Awaited<ReturnType<typeof solanaHistory>>;

export function solanaCsv(history: History): string {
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
    "volumeSol",
    "reference",
    "solInReference",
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
          c.volumeSol,
          history.reference ?? null,
          "solInReference" in c ? c.solInReference : null,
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

interface SolanaEvent {
  channel: "bbo" | "trade";
  coin: "SOL";
  [key: string]: unknown;
}

async function openStream(receive: (event: SolanaEvent) => void) {
  const ws = new WebsocketClient(
    { testnet: testnetMode },
    { ...DefaultLogger, info() {}, trace() {} },
  );
  ws.on("message", (event) => {
    try {
      if (event.channel === "bbo" && event.data.coin === "SOL") {
        const [bid, ask] = event.data.bbo;
        receive({
          channel: "bbo",
          coin: "SOL",
          quote: "USDC",
          bid: bid ? { price: Number(bid.px), sizeSol: Number(bid.sz) } : null,
          ask: ask ? { price: Number(ask.px), sizeSol: Number(ask.sz) } : null,
          receivedAt: new Date().toISOString(),
        });
      } else if (event.channel === "trades") {
        for (const trade of event.data) {
          if (trade.coin !== "SOL") continue;
          receive({
            channel: "trade",
            coin: "SOL",
            quote: "USDC",
            id: trade.tid,
            time: new Date(trade.time).toISOString(),
            side: trade.side === "B" ? "buy" : "sell",
            price: Number(trade.px),
            sizeSol: Number(trade.sz),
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
    { type: "bbo", coin: "SOL" },
    { type: "trades", coin: "SOL" },
  ];
  return { ws, ready: ws.subscribe(topics) };
}

export async function streamSolana(seconds = 10): Promise<number> {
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
  if (count === 0) throw new Error("No Solana WebSocket data received");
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
  return solanaHistory(
    date,
    count,
    interval,
    solanaExchanges(params.get("exchanges") ?? undefined),
    ratio === "true",
    reference,
  );
}

function previousDays(days: number): string {
  return new Date(Math.floor(Date.now() / DAY) * DAY - days * DAY)
    .toISOString()
    .slice(0, 10);
}

export function createSolanaServer() {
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

  const broadcast = (event: SolanaEvent) => {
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
        case "/api/solana":
          sendJson(res, 200, await cached(key, hyperliquidSolana));
          return;
        case "/api/ecosystem": {
          const tokens = p.get("tokens") ?? undefined;
          ecosystemTokens(tokens);
          sendJson(
            res,
            200,
            await cached(JSON.stringify(["ecosystem", tokens ?? null]), () =>
              solanaEcosystem(tokens),
            ),
          );
          return;
        }
        case "/api/prices": {
          const selected = solanaExchanges(p.get("exchanges") ?? undefined);
          sendJson(
            res,
            200,
            await cached("prices:" + selected.join(","), () =>
              solanaPrices(selected),
            ),
          );
          return;
        }
        case "/api/ratios": {
          const selected = solanaExchanges(p.get("exchanges") ?? undefined);
          const reference = referenceAsset(p.get("against") ?? "BTC");
          sendJson(
            res,
            200,
            await cached(JSON.stringify(["ratios", selected, reference]), () =>
              solanaRatios(selected, reference),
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
            decimalAmount(amount, 9) > 0,
            "Amount must be greater than zero",
          );
          const selected = solanaExchanges(p.get("exchanges") ?? undefined);
          sendJson(
            res,
            200,
            await cached(
              JSON.stringify(["estimate", side, amount, selected]),
              () => estimateSolanaOrder(side, amount, selected),
            ),
          );
          return;
        }
        case "/api/convert": {
          const amount = p.get("amount") ?? "1";
          const from = p.get("from") ?? "sol";
          if (from !== "quote") {
            if (p.get("units") === "true") {
              sendJson(res, 200, solanaUnits(amount, from));
              return;
            }
          }
          const value = await convertSolana(
            amount,
            from,
            solanaExchange(p.get("exchange") ?? "hyperliquid"),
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
            res.end(solanaCsv(history));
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
      if (error instanceof SolanaInputError)
        sendJson(res, 400, { error: error.message });
      else {
        console.error(errorMessage(error));
        sendJson(res, 502, {
          error: "Could not retrieve Solana market data",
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
  "Usage: node solana-api.mts <command> [options]",
  "  hyperliquid                         SOL perpetual, Spot markets and funding",
  "  price                               Current SOL quotes from 10 exchanges",
  "  ratio --against BTC|ETH             Derived SOL/BTC or SOL/ETH ratios",
  "  ecosystem --tokens JUP,JTO          Solana ecosystem perpetuals on Hyperliquid",
  "  estimate --side buy --amount 10      Estimate an order from order book levels",
  "  convert --amount 1.5 --from sol      Convert SOL, lamports or quote currency",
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
  "  --ratio                             Include historical SOL/BTC or SOL/ETH ratios",
  "  --against BTC|ETH                   Reference asset for ratios",
  "  --tokens JUP,JTO                    Ecosystem tokens",
  "  --csv solana.csv                    Save history as CSV",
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
      tokens: { type: "string" },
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
  if (values.testnet) configureSolanaNetwork(true);
  const selected = solanaExchanges(values.exchanges);
  let output: unknown;
  let incomplete = false;

  switch (command) {
    case "hyperliquid":
      output = await hyperliquidSolana();
      break;
    case "ecosystem": {
      const result = await solanaEcosystem(values.tokens);
      output = result;
      incomplete = values.tokens !== undefined && result.unavailable.length > 0;
      break;
    }
    case "price": {
      const result = await solanaPrices(selected);
      output = result;
      incomplete = result.errors.length > 0;
      break;
    }
    case "ratio": {
      const result = await solanaRatios(selected, values.against);
      output = result;
      incomplete = result.errors.length > 0;
      break;
    }
    case "estimate": {
      const result = await estimateSolanaOrder(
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
        ? solanaUnits(values.amount ?? "1", values.from ?? "sol")
        : await convertSolana(
            values.amount ?? "1",
            values.from ?? "sol",
            solanaExchange(values.exchange ?? "hyperliquid"),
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
        await writeFile(values.csv, solanaCsv(history));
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
      await streamSolana(integer(values.seconds ?? "10", "seconds", 1, 3600));
      break;
    case "serve": {
      const port = integer(values.port ?? "8080", "port", 1, 65535);
      const app = createSolanaServer();
      app.server.listen(port, "127.0.0.1", () =>
        console.log("Solana API listening on http://127.0.0.1:" + port),
      );
      const stop = () => void app.close();
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
      return;
    }
    default:
      throw new SolanaInputError("Unknown command: " + command + "\n" + help);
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
