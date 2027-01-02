import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { createServer } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
  RestClient as HyperliquidClient,
  type GetOrderBookRequest,
  type OrderBookResponse,
  type SpotMeta,
} from "@siebly/hyperliquid-api";
import { MainClient as BinanceClient, type SpotOrderBookParams } from "binance";
import {
  RestClientV5 as BybitClient,
  type GetOrderbookParamsV5,
} from "bybit-api";
import { RestClient as OkxClient } from "okx-api";
import { RestClientV2 as BitgetClient } from "bitget-api";
import { SpotClient as KucoinClient } from "kucoin-api";
import { RestClient as GateClient, type GetSpotOrderBookReq } from "gateio-api";
import { CBAdvancedTradeClient as CoinbaseClient } from "coinbase-api";
import {
  SpotClient as KrakenClient,
  type SpotGetOrderBookParams,
} from "@siebly/kraken-api";
import { SpotClient as HtxClient, type SpotGetDepthReq } from "@siebly/htx-api";

const EXCHANGES = [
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
type Exchange = (typeof EXCHANGES)[number];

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

function cached<T>(factory: () => T): () => T {
  let instance: { value: T } | undefined;
  return () => {
    if (!instance) instance = { value: factory() };
    return instance.value;
  };
}

const hyperliquidClient = cached(() => new HyperliquidClient());
const binanceClient = cached(
  () => new BinanceClient({ testnet: binanceTestnet }),
);
const bybitClient = cached(() => new BybitClient());
const okxClient = cached(() => new OkxClient());
const bitgetClient = cached(() => new BitgetClient());
const kucoinClient = cached(() => new KucoinClient());
const gateClient = cached(() => new GateClient());
const coinbaseClient = cached(() => new CoinbaseClient());
const krakenClient = cached(() => new KrakenClient());
const htxClient = cached(() => new HtxClient());

let spotPromise: Promise<SpotMeta> | undefined;
function spotMetadata(): Promise<SpotMeta> {
  if (!spotPromise) {
    spotPromise = hyperliquidClient()
      .getSpotMetadata()
      .catch((e: unknown) => {
        spotPromise = undefined;
        throw e;
      });
  }
  return spotPromise;
}

async function requestBook(
  exchange: Exchange,
  asset: string,
  depth: number,
): Promise<RawBook> {
  const usdt = { quote: "USDT", market: "spot" } as const;
  switch (exchange) {
    case "hyperliquid": {
      let coin = asset;
      if (hyperliquidSpot) {
        const spot: SpotMeta = await spotMetadata();
        const base =
          new Map([
            ["BTC", "UBTC"],
            ["ETH", "UETH"],
            ["SOL", "USOL"],
          ]).get(asset) ?? asset;
        const baseToken = spot.tokens.find((t) => t.name === base);
        const quoteToken = spot.tokens.find((t) => t.name === "USDC");
        const pair = spot.universe.find(
          (p) =>
            baseToken &&
            quoteToken &&
            p.tokens[0] === baseToken.index &&
            p.tokens[1] === quoteToken.index,
        );
        if (!pair)
          throw new Error("No Hyperliquid Spot pair for " + base + "/USDC.");
        coin = pair.name;
      }
      const params: GetOrderBookRequest = { coin };
      const book: OrderBookResponse = required(
        await hyperliquidClient().getOrderBook(params),
        exchange,
      );
      const [bids, asks] = book.levels;
      return {
        symbol: book.coin,
        quote: "USDC",
        market: hyperliquidSpot ? "spot" : "perpetual",
        time: book.time,
        bids: bids.map((l) => level(l.px, l.sz)),
        asks: asks.map((l) => level(l.px, l.sz)),
      };
    }
    case "binance": {
      const symbol = asset + "USDT";
      const params: SpotOrderBookParams = { symbol, limit: depth };
      const book = await binanceClient().getOrderBook(params);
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
      const res = await bybitClient().getOrderbook(params);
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
      const [book] = await okxClient().getOrderBook({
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
      const res = await bitgetClient().getSpotOrderBookDepth({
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
      const res = await kucoinClient().getOrderBookLevel100({ symbol });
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
      const book = await gateClient().getSpotOrderBook(params);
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
      const { pricebook } = await coinbaseClient().getPublicProductBook({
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
      const res = await krakenClient().getOrderBook(params);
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
      const res = await htxClient().getMarketDepth(params);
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

interface CatalogueEntry {
  exchange: Exchange;
  name: string;
  package: string;
  authentication: string;
  testing: string;
  btcMarket: string;
  quote: Book["quote"];
  market: Book["market"];
}
const CATALOGUE: Record<Exchange, CatalogueEntry> = {
  hyperliquid: {
    exchange: "hyperliquid",
    name: "Hyperliquid",
    package: "@siebly/hyperliquid-api",
    authentication: "API wallet",
    testing: "Testnet",
    btcMarket: "BTC",
    quote: "USDC",
    market: "perpetual",
  },
  binance: {
    exchange: "binance",
    name: "Binance",
    package: "binance",
    authentication: "API key and secret",
    testing: "Spot Testnet and demo trading",
    btcMarket: "BTCUSDT",
    quote: "USDT",
    market: "spot",
  },
  bybit: {
    exchange: "bybit",
    name: "Bybit",
    package: "bybit-api",
    authentication: "API key and secret",
    testing: "Testnet and demo trading",
    btcMarket: "BTCUSDT",
    quote: "USDT",
    market: "spot",
  },
  okx: {
    exchange: "okx",
    name: "OKX",
    package: "okx-api",
    authentication: "API key, secret and passphrase",
    testing: "Demo trading",
    btcMarket: "BTC-USDT",
    quote: "USDT",
    market: "spot",
  },
  bitget: {
    exchange: "bitget",
    name: "Bitget",
    package: "bitget-api",
    authentication: "API key, secret and passphrase",
    testing: "Demo trading",
    btcMarket: "BTCUSDT",
    quote: "USDT",
    market: "spot",
  },
  kucoin: {
    exchange: "kucoin",
    name: "KuCoin",
    package: "kucoin-api",
    authentication: "API key, secret and passphrase",
    testing: "Order validation only",
    btcMarket: "BTC-USDT",
    quote: "USDT",
    market: "spot",
  },
  gateio: {
    exchange: "gateio",
    name: "Gate.io",
    package: "gateio-api",
    authentication: "API key and secret",
    testing: "TestNet",
    btcMarket: "BTC_USDT",
    quote: "USDT",
    market: "spot",
  },
  coinbase: {
    exchange: "coinbase",
    name: "Coinbase",
    package: "coinbase-api",
    authentication: "CDP key name and private key",
    testing: "Static Advanced Trade REST sandbox",
    btcMarket: "BTC-USD",
    quote: "USD",
    market: "spot",
  },
  kraken: {
    exchange: "kraken",
    name: "Kraken",
    package: "@siebly/kraken-api",
    authentication: "API key and secret",
    testing: "Spot order validation only",
    btcMarket: "XBTUSD",
    quote: "USD",
    market: "spot",
  },
  htx: {
    exchange: "htx",
    name: "HTX",
    package: "@siebly/htx-api",
    authentication: "API key and secret",
    testing: "No test environment in the SDK",
    btcMarket: "btcusdt",
    quote: "USDT",
    market: "spot",
  },
};

const { values, positionals } = parseArgs({
  allowPositionals: true,
  strict: true,
  options: {
    exchanges: { type: "string", default: EXCHANGES.join(",") },
    assets: { type: "string", default: "BTC,ETH" },
    quote: { type: "string", default: "all" },
    depth: { type: "string", default: "20" },
    notional: { type: "string", default: "1000" },
    maxSpread: { type: "string" },
    sort: { type: "string", default: "spread" },
    count: { type: "string", default: "3" },
    interval: { type: "string", default: "10" },
    timeout: { type: "string", default: "12" },
    format: { type: "string", default: "table" },
    out: { type: "string" },
    input: { type: "string" },
    port: { type: "string", default: "8797" },
    seconds: { type: "string", default: "0" },
    "hyperliquid-spot": { type: "boolean", default: false },
    "binance-testnet": { type: "boolean", default: false },
    strict: { type: "boolean", default: false },
    help: { type: "boolean", default: false },
  },
});

interface MarketRow {
  exchange: Exchange;
  asset: string;
  symbol: string;
  quote: Book["quote"];
  market: Book["market"];
  environment: string;
  receivedAt: string;
  exchangeTime: string | null;
  latencyMs: number;
  bestBid: number;
  bestAsk: number;
  mid: number;
  spreadBps: number;
  deviationFromMedianBps: number | null;
  bidNotional: number;
  askNotional: number;
  buyAverage: number | null;
  buyFilledQuote: number;
  buyUnfilledQuote: number;
  buyCostBps: number | null;
  sellAverage: number | null;
  sellFilledBase: number;
  sellQuantityBase: number;
  sellCostBps: number | null;
  fullBuy: boolean;
  fullSell: boolean;
}
interface Failure {
  exchange: Exchange;
  asset: string;
  time: string;
  latencyMs: number;
  error: string;
}
interface Report {
  version: 1;
  time: string;
  configuration: string;
  exchanges: Exchange[];
  assets: string[];
  rows: MarketRow[];
  failures: Failure[];
}
function isExchange(s: string): s is Exchange {
  return EXCHANGES.some((e) => e === s);
}
function describe(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
function int(
  value: string | undefined,
  name: string,
  min: number,
  max: number,
): number {
  const n = value === undefined || value.trim() === "" ? NaN : Number(value);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(
      "--" + name + " must be an integer between " + min + " and " + max + ".",
    );
  }
  return n;
}
function positive(value: string, name: string): number {
  const n = value.trim() === "" ? NaN : Number(value);
  if (!Number.isFinite(n) || n <= 0)
    throw new Error("--" + name + " must be greater than zero.");
  return n;
}
function record(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function median(nums: number[]): number | null {
  if (!nums.length) return null;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const high = sorted[mid];
  if (high === undefined) return null;
  if (sorted.length % 2) return high;
  return ((sorted[mid - 1] ?? high) + high) / 2;
}
function average(nums: number[]): number | null {
  return nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : null;
}
function percentile95(nums: number[]): number | null {
  if (!nums.length) return null;
  const sorted = [...nums].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * 0.95) - 1] ?? null;
}
function exchangesSelected(): Exchange[] {
  const names = [
    ...new Set(
      (values.exchanges ?? "")
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
  const result: Exchange[] = [];
  for (const name of names) {
    if (!isExchange(name)) throw new Error("Unknown exchange: " + name + ".");
    const entry = CATALOGUE[name];
    const quote =
      name === "hyperliquid" && hyperliquidSpot ? "USDC" : entry.quote;
    if (values.quote === "all" || values.quote === quote) result.push(name);
  }
  if (!["all", "USD", "USDT", "USDC"].includes(values.quote ?? "")) {
    throw new Error("--quote must be all, USD, USDT or USDC.");
  }
  if (!result.length) throw new Error("No exchanges match the selection.");
  return result;
}

async function timed<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Request timed out after " + ms + " ms.")),
          ms,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function buy(asks: Level[], notional: number) {
  let remaining = notional,
    size = 0,
    spent = 0;
  for (const l of asks) {
    const take = Math.min(remaining, l.price * l.size);
    size += take / l.price;
    spent += take;
    remaining -= take;
    if (remaining <= notional * 1e-12) {
      remaining = 0;
      break;
    }
  }
  return { size, spent, remaining, average: size > 0 ? spent / size : null };
}
function sell(bids: Level[], quantity: number) {
  let remaining = quantity,
    size = 0,
    received = 0;
  for (const l of bids) {
    const take = Math.min(remaining, l.size);
    size += take;
    received += take * l.price;
    remaining -= take;
    if (remaining <= quantity * 1e-12) {
      remaining = 0;
      break;
    }
  }
  return {
    size,
    received,
    remaining,
    average: size > 0 ? received / size : null,
  };
}
function marketRow(
  book: Book,
  asset: string,
  latencyMs: number,
  notional: number,
): MarketRow {
  const bid = book.bids[0],
    ask = book.asks[0];
  if (!bid || !ask) throw new Error("The order book has an empty side.");
  const mid = (bid.price + ask.price) / 2;
  if (ask.price < bid.price) throw new Error("The order book is crossed.");
  const b = buy(book.asks, notional);
  const sellQuantity = notional / mid;
  const s = sell(book.bids, sellQuantity);
  const total = (levels: Level[]) =>
    levels.reduce((sum, l) => sum + l.price * l.size, 0);
  return {
    exchange: book.exchange,
    asset,
    symbol: book.symbol,
    quote: book.quote,
    market: book.market,
    environment:
      book.exchange === "binance" && binanceTestnet ? "testnet" : "mainnet",
    receivedAt: book.receivedAt,
    exchangeTime: book.exchangeTime,
    latencyMs: Number(latencyMs.toFixed(2)),
    bestBid: bid.price,
    bestAsk: ask.price,
    mid,
    spreadBps: ((ask.price - bid.price) / mid) * 10000,
    deviationFromMedianBps: null,
    bidNotional: total(book.bids),
    askNotional: total(book.asks),
    buyAverage: b.average,
    buyFilledQuote: b.spent,
    buyUnfilledQuote: b.remaining,
    buyCostBps: b.average === null ? null : ((b.average - mid) / mid) * 10000,
    sellAverage: s.average,
    sellFilledBase: s.size,
    sellQuantityBase: sellQuantity,
    sellCostBps: s.average === null ? null : ((mid - s.average) / mid) * 10000,
    fullBuy: b.remaining === 0,
    fullSell: s.remaining === 0,
  };
}

const hyperliquidSpot = values["hyperliquid-spot"] ?? false;
const binanceTestnet = values["binance-testnet"] ?? false;

function selectedAssets(): string[] {
  const assets = [
    ...new Set(
      (values.assets ?? "")
        .split(",")
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean),
    ),
  ];
  if (
    assets.length < 1 ||
    assets.length > 10 ||
    assets.some((a) => !/^[A-Z0-9]{1,20}$/.test(a))
  ) {
    throw new Error(
      "--assets must contain 1 to 10 asset symbols, such as BTC,ETH.",
    );
  }
  return assets;
}

async function collect(): Promise<Report> {
  const exchanges = exchangesSelected();
  const assets = selectedAssets();
  const depth = int(values.depth, "depth", 5, 20);
  const timeout = int(values.timeout, "timeout", 1, 60) * 1000;
  const notional = positive(values.notional ?? "1000", "notional");
  const report: Report = {
    version: 1,
    time: new Date().toISOString(),
    configuration: JSON.stringify({
      depth,
      notional,
      hyperliquidSpot,
      binanceTestnet,
    }),
    exchanges,
    assets,
    rows: [],
    failures: [],
  };
  await Promise.all(
    exchanges.map(async (exchange) => {
      if (stoppedExchanges.has(exchange)) {
        for (const asset of assets)
          report.failures.push({
            exchange,
            asset,
            time: new Date().toISOString(),
            latencyMs: 0,
            error:
              "Skipped because this exchange previously restricted or rate limited requests.",
          });
        return;
      }
      // Requests to the same exchange are sequential.
      for (const asset of assets) {
        const start = performance.now();
        try {
          const book = await timed(fetchBook(exchange, asset, depth), timeout);
          report.rows.push(
            marketRow(book, asset, performance.now() - start, notional),
          );
        } catch (e) {
          report.failures.push({
            exchange,
            asset,
            time: new Date().toISOString(),
            latencyMs: Number((performance.now() - start).toFixed(2)),
            error: describe(e),
          });
          // Stop requesting an exchange in this round when access is restricted or rate limited.
          const message = describe(e);
          const code = record(e) ? String(e.status ?? e.statusCode ?? "") : "";
          if (
            /\b(403|418|429|451)\b/.test(message) ||
            ["403", "418", "429", "451"].includes(code)
          ) {
            for (const remaining of assets.slice(assets.indexOf(asset) + 1)) {
              report.failures.push({
                exchange,
                asset: remaining,
                time: new Date().toISOString(),
                latencyMs: 0,
                error:
                  "Skipped after previous access or rate limit error: " +
                  message,
              });
            }
            stoppedExchanges.add(exchange);
            break;
          }
        }
      }
    }),
  );
  for (const row of report.rows) {
    // Compare prices only within the same asset, quote currency and market type.
    const peers = report.rows.filter(
      (p) =>
        p.asset === row.asset &&
        p.quote === row.quote &&
        p.market === row.market &&
        p.environment === row.environment,
    );
    const m = median(peers.map((p) => p.mid));
    row.deviationFromMedianBps =
      peers.length >= 2 && m !== null ? ((row.mid - m) / m) * 10000 : null;
  }
  const index = (exchange: Exchange) => EXCHANGES.indexOf(exchange);
  report.rows.sort(
    (a, b) =>
      assets.indexOf(a.asset) - assets.indexOf(b.asset) ||
      index(a.exchange) - index(b.exchange),
  );
  report.failures.sort(
    (a, b) =>
      index(a.exchange) - index(b.exchange) ||
      assets.indexOf(a.asset) - assets.indexOf(b.asset),
  );
  return report;
}
const stoppedExchanges = new Set<Exchange>();

function summariseReports(reports: Report[]) {
  const first = reports[0];
  if (!first) throw new Error("No comparison reports found.");
  const exchanges = EXCHANGES.filter((e) =>
    reports.some((r) => r.exchanges.includes(e)),
  );
  return exchanges.map((exchange) => {
    const rows = reports.flatMap((r) =>
      r.rows.filter((row) => row.exchange === exchange),
    );
    const failures = reports.flatMap((r) =>
      r.failures.filter((f) => f.exchange === exchange),
    );
    const attempts = rows.length + failures.length;
    const successfulLatencies = rows.map((r) => r.latencyMs);
    return {
      exchange,
      requested: attempts,
      successful: rows.length,
      failed: failures.length,
      successPercent: attempts ? (rows.length / attempts) * 100 : null,
      medianLatencyMs: median(successfulLatencies),
      p95LatencyMs: percentile95(successfulLatencies),
      averageSpreadBps: average(rows.map((r) => r.spreadBps)),
      fullyFilledBuys: rows.filter((r) => r.fullBuy).length,
      fullyFilledSells: rows.filter((r) => r.fullSell).length,
      lastError: failures.at(-1)?.error ?? null,
    };
  });
}

function assetRows(reports: Report[]) {
  const groups = new Map<string, MarketRow[]>();
  for (const row of reports.flatMap((r) => r.rows)) {
    const key = JSON.stringify([
      row.exchange,
      row.asset,
      row.symbol,
      row.quote,
      row.market,
      row.environment,
    ]);
    const list = groups.get(key) ?? [];
    list.push(row);
    groups.set(key, list);
  }
  return [...groups.values()].flatMap((rows) => {
    const first = rows[0];
    if (!first) return [];
    return [
      {
        exchange: first.exchange,
        asset: first.asset,
        symbol: first.symbol,
        quote: first.quote,
        market: first.market,
        environment: first.environment,
        samples: rows.length,
        averageSpreadBps: average(rows.map((r) => r.spreadBps)),
        averageBidNotional: average(rows.map((r) => r.bidNotional)),
        averageAskNotional: average(rows.map((r) => r.askNotional)),
        medianLatencyMs: median(rows.map((r) => r.latencyMs)),
        fullBuyPercent:
          (rows.filter((r) => r.fullBuy).length / rows.length) * 100,
      },
    ];
  });
}

function cell(v: unknown): string {
  const text = v === null || v === undefined ? "" : String(v);
  const safe =
    typeof v === "string" && /^[=+@-]/.test(text) ? "'" + text : text;
  return /[",\r\n]/.test(safe) ? '"' + safe.replaceAll('"', '""') + '"' : safe;
}
function csv(rows: readonly object[]): string {
  const items: Record<string, unknown>[] = rows.map((r) => ({ ...r }));
  const keys = [...new Set(items.flatMap((r) => Object.keys(r)))];
  return (
    [
      keys.join(","),
      ...items.map((r) => keys.map((k) => cell(r[k])).join(",")),
    ].join("\n") + "\n"
  );
}
async function saveNew(file: string, text: string) {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, text, { flag: "wx", mode: 0o600 });
}
function marketTable(report: Report) {
  const maxSpread =
    values.maxSpread === undefined
      ? null
      : positive(values.maxSpread, "maxSpread");
  const rows = report.rows.filter(
    (r) => maxSpread === null || r.spreadBps <= maxSpread,
  );
  const sort = values.sort ?? "spread";
  if (!["spread", "latency", "depth", "buy", "exchange"].includes(sort)) {
    throw new Error("--sort must be spread, latency, depth, buy or exchange.");
  }
  const compare = (a: MarketRow, b: MarketRow): number => {
    switch (sort) {
      case "spread":
        return a.spreadBps - b.spreadBps;
      case "latency":
        return a.latencyMs - b.latencyMs;
      case "depth":
        return b.bidNotional + b.askNotional - (a.bidNotional + a.askNotional);
      case "buy":
        if (a.fullBuy !== b.fullBuy) return a.fullBuy ? -1 : 1;
        return (a.buyCostBps ?? Infinity) - (b.buyCostBps ?? Infinity);
      default:
        return EXCHANGES.indexOf(a.exchange) - EXCHANGES.indexOf(b.exchange);
    }
  };
  return rows
    .sort(
      (a, b) =>
        report.assets.indexOf(a.asset) - report.assets.indexOf(b.asset) ||
        compare(a, b),
    )
    .map((r) => ({
      asset: r.asset,
      exchange: r.exchange,
      symbol: r.symbol,
      market: r.market,
      quote: r.quote,
      environment: r.environment,
      mid: Number(r.mid.toFixed(4)),
      spreadBps: Number(r.spreadBps.toFixed(3)),
      deviationFromMedianBps:
        r.deviationFromMedianBps === null
          ? null
          : Number(r.deviationFromMedianBps.toFixed(3)),
      depthNotional: Number((r.bidNotional + r.askNotional).toFixed(2)),
      buyCostBps:
        r.buyCostBps === null ? null : Number(r.buyCostBps.toFixed(3)),
      fullBuy: r.fullBuy,
      fullSell: r.fullSell,
      latencyMs: r.latencyMs,
    }));
}
async function output(data: object, rows: readonly object[]) {
  const format = values.format ?? "table";
  if (format === "table" && !values.out) {
    console.table(rows);
    return;
  }
  let text: string;
  if (format === "csv") text = csv(rows);
  else if (format === "json" || format === "table")
    text = JSON.stringify(data, null, 2) + "\n";
  else throw new Error("--format must be table, json or csv.");
  if (values.out) {
    await saveNew(values.out, text);
    console.error("Saved " + values.out);
  } else process.stdout.write(text);
}
function reportFailures(report: Report) {
  for (const f of report.failures)
    console.error(f.exchange + " " + f.asset + ": " + f.error);
  if (!report.rows.length || (values.strict && report.failures.length))
    process.exitCode = 1;
}

const rowNumbers = [
  "latencyMs",
  "bestBid",
  "bestAsk",
  "mid",
  "spreadBps",
  "bidNotional",
  "askNotional",
  "buyFilledQuote",
  "buyUnfilledQuote",
  "sellFilledBase",
  "sellQuantityBase",
] as const;
function isMarketRow(v: unknown): v is MarketRow {
  const nullable = (n: unknown) =>
    n === null || (typeof n === "number" && Number.isFinite(n));
  return (
    record(v) &&
    typeof v.exchange === "string" &&
    isExchange(v.exchange) &&
    typeof v.asset === "string" &&
    typeof v.symbol === "string" &&
    (v.quote === "USD" || v.quote === "USDT" || v.quote === "USDC") &&
    (v.market === "spot" || v.market === "perpetual") &&
    typeof v.environment === "string" &&
    typeof v.receivedAt === "string" &&
    (v.exchangeTime === null || typeof v.exchangeTime === "string") &&
    rowNumbers.every(
      (k) => typeof v[k] === "number" && Number.isFinite(v[k]),
    ) &&
    nullable(v.deviationFromMedianBps) &&
    nullable(v.buyAverage) &&
    nullable(v.buyCostBps) &&
    nullable(v.sellAverage) &&
    nullable(v.sellCostBps) &&
    typeof v.fullBuy === "boolean" &&
    typeof v.fullSell === "boolean"
  );
}
function isFailure(v: unknown): v is Failure {
  return (
    record(v) &&
    typeof v.exchange === "string" &&
    isExchange(v.exchange) &&
    typeof v.asset === "string" &&
    typeof v.time === "string" &&
    typeof v.latencyMs === "number" &&
    typeof v.error === "string"
  );
}
async function loadReports(): Promise<Report[]> {
  if (!values.input)
    throw new Error("analyse requires --input <file>[,<file>].");
  const reports: Report[] = [];
  for (const file of values.input.split(",")) {
    const lines = (await readFile(file, "utf8")).split("\n");
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line?.trim()) continue;
      let v: unknown;
      try {
        v = JSON.parse(line);
      } catch {
        throw new Error(file + ":" + (i + 1) + " is not valid JSON.");
      }
      if (
        !record(v) ||
        v.version !== 1 ||
        typeof v.time !== "string" ||
        typeof v.configuration !== "string" ||
        !Array.isArray(v.exchanges) ||
        !Array.isArray(v.assets) ||
        !Array.isArray(v.rows) ||
        !Array.isArray(v.failures)
      ) {
        throw new Error(
          file + ":" + (i + 1) + " is not a comparison recording.",
        );
      }
      const ex: unknown[] = v.exchanges,
        assets: unknown[] = v.assets;
      if (
        !ex.every(
          (e): e is Exchange => typeof e === "string" && isExchange(e),
        ) ||
        !assets.every((a): a is string => typeof a === "string") ||
        !v.rows.every(isMarketRow) ||
        !v.failures.every(isFailure)
      ) {
        throw new Error(
          file + ":" + (i + 1) + " contains invalid comparison data.",
        );
      }
      if (reports[0] && reports[0].configuration !== v.configuration) {
        throw new Error(
          "Recordings use different depth, notional or market settings.",
        );
      }
      reports.push({
        version: 1,
        time: v.time,
        configuration: v.configuration,
        exchanges: ex,
        assets,
        rows: v.rows,
        failures: v.failures,
      });
    }
  }
  if (!reports.length) throw new Error("No comparison reports found.");
  return reports;
}
async function analysis(reports: Report[], view: "benchmark" | "analyse") {
  const summary = summariseReports(reports);
  const markets = assetRows(reports);
  await output(
    {
      reports: reports.length,
      start: reports[0]?.time,
      end: reports.at(-1)?.time,
      summary,
      markets,
    },
    view === "analyse" && values.sort === "markets" ? markets : summary,
  );
}

async function repeated(recordFile: boolean) {
  const count = int(values.count, "count", 1, recordFile ? 1000 : 20);
  const interval = int(values.interval, "interval", 2, 3600);
  if (recordFile && !values.out)
    throw new Error("record requires --out <file>.");
  if (values.out) await saveNew(values.out, "");
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  const reports: Report[] = [];
  try {
    for (let i = 0; i < count && !controller.signal.aborted; i++) {
      const report = await collect();
      reports.push(report);
      reportFailures(report);
      if (values.out)
        await appendFile(values.out, JSON.stringify(report) + "\n");
      console.error("Completed round " + (i + 1) + " of " + count + ".");
      if (exchangesSelected().every((e) => stoppedExchanges.has(e))) break;
      if (i + 1 < count) {
        try {
          await sleep(interval * 1000, undefined, {
            signal: controller.signal,
          });
        } catch (e) {
          if (!controller.signal.aborted) throw e;
        }
      }
    }
  } finally {
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
  }
  if (reports.length) {
    const summary = summariseReports(reports);
    // The recording file already contains every round; print the summary separately.
    values.out = undefined;
    await output({ summary, markets: assetRows(reports) }, summary);
  }
}

function dashboardHtml(): string {
  return `<!doctype html><html lang="en-GB"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Crypto exchange API comparison</title>
<style>body{font-family:system-ui,sans-serif;margin:2rem;color:#222}
section{overflow-x:auto;margin-bottom:2rem}table{border-collapse:collapse;width:100%}
td,th{padding:.4rem;text-align:right;border-bottom:1px solid #ddd}
td:first-child,th:first-child{text-align:left}</style></head><body>
<h1>Crypto exchange API comparison</h1><p id="status">Loading</p>
<label>Asset <select id="asset"><option value="">All</option></select></label>
<section><h2>Market comparison</h2><table id="markets"></table></section>
<section><h2>Exchange availability and response times</h2><table id="summary"></table></section>
<section><h2>Failed requests</h2><table id="failures"></table></section>
<section><h2>API integration differences</h2><table id="catalogue"></table></section>
<script>
let state=null;
const el=id=>document.getElementById(id);
function table(id,rows,keys){
 const t=el(id);t.replaceChildren();
 for(const values of [keys,...rows.map(r=>keys.map(k=>r[k]))]){
  const tr=document.createElement("tr");
  for(const v of values){
   const td=document.createElement("td");
   td.textContent=typeof v==="number"?v.toLocaleString("en-GB",{maximumFractionDigits:3}):String(v??"");
   tr.append(td);
  }
  t.append(tr);
 }
}
function render(){
 if(!state)return;
 const asset=el("asset").value;
 el("status").textContent="Updated "+state.report.time+(state.refreshing?" | refreshing":"");
 table("markets",state.markets.filter(r=>!asset||r.asset===asset),["asset","exchange","market","quote","environment","mid","spreadBps","deviationFromMedianBps","depthNotional","buyCostBps","fullBuy","latencyMs"]);
 table("summary",state.summary,["exchange","successful","failed","medianLatencyMs","p95LatencyMs","averageSpreadBps"]);
 table("failures",state.report.failures,["exchange","asset","error"]);
 table("catalogue",state.catalogue,["name","package","authentication","testing","btcMarket"]);
}
el("asset").addEventListener("change",render);
async function refresh(){
 try{
  const r=await fetch("/api/snapshot");if(!r.ok)throw new Error("HTTP "+r.status);
  state=await r.json();
  for(const asset of state.report.assets){
   if(![...el("asset").options].some(o=>o.value===asset)){
    const o=document.createElement("option");o.value=asset;o.textContent=asset;el("asset").append(o);
   }
  }
  render();
 }catch{el("status").textContent="Dashboard connection lost";}
}
refresh();setInterval(refresh,2000);
</script></body></html>`;
}

async function serve() {
  const port = int(values.port, "port", 1, 65535);
  const interval = Math.max(15, int(values.interval, "interval", 2, 3600));
  const seconds = int(values.seconds, "seconds", 0, 86400);
  let report = await collect();
  reportFailures(report);
  const history: Report[] = [report];
  let refreshing = false;
  if (values.out) await saveNew(values.out, JSON.stringify(report) + "\n");
  const html = dashboardHtml();
  await new Promise<void>((resolve, reject) => {
    let finished = false;
    let writes = Promise.resolve();
    const server = createServer((req, res) => {
      const host = req.headers.host;
      if (host !== "127.0.0.1:" + port && host !== "localhost:" + port) {
        res.writeHead(403).end();
        return;
      }
      if (req.method !== "GET") {
        res.writeHead(405).end();
        return;
      }
      const path = (req.url ?? "/").split("?")[0];
      if (path === "/")
        res
          .writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
          .end(html);
      else if (path === "/api/snapshot") {
        res
          .writeHead(200, {
            "Content-Type": "application/json",
            "Cache-Control": "no-store",
          })
          .end(
            JSON.stringify({
              report,
              refreshing,
              markets: marketTable(report),
              summary: summariseReports(history),
              catalogue: report.exchanges.map((e) => catalogueEntry(e)),
            }),
          );
      } else if (path === "/api/comparison.csv") {
        res
          .writeHead(200, { "Content-Type": "text/csv; charset=utf-8" })
          .end(csv(report.rows));
      } else res.writeHead(404).end();
    });
    const timer = setInterval(() => {
      if (refreshing || finished) return;
      refreshing = true;
      collect()
        .then(async (next) => {
          if (finished) return;
          report = next;
          history.push(next);
          if (history.length > 120) history.shift();
          const file = values.out;
          if (file) {
            writes = writes.then(() =>
              appendFile(file, JSON.stringify(next) + "\n"),
            );
            await writes;
          }
        })
        .catch((e: unknown) => {
          console.error("Dashboard refresh failed: " + describe(e));
          finish(e);
        })
        .finally(() => {
          refreshing = false;
        });
    }, interval * 1000);
    const end =
      seconds > 0 ? setTimeout(() => finish(), seconds * 1000) : undefined;
    function stop() {
      finish();
    }
    function finish(error?: unknown) {
      if (finished) return;
      finished = true;
      clearInterval(timer);
      if (end) clearTimeout(end);
      process.removeListener("SIGINT", stop);
      process.removeListener("SIGTERM", stop);
      if (server.listening) {
        server.close();
        server.closeAllConnections();
      }
      writes.then(
        () => (error === undefined ? resolve() : reject(error)),
        reject,
      );
    }
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    server.on("error", (e) => finish(e));
    server.listen(port, "127.0.0.1", () =>
      console.error("Dashboard: http://127.0.0.1:" + port),
    );
  });
}
function catalogueEntry(exchange: Exchange): CatalogueEntry {
  const entry = CATALOGUE[exchange];
  const result = { ...entry };
  if (exchange === "hyperliquid" && hyperliquidSpot) {
    result.btcMarket = "UBTC/USDC";
    result.market = "spot";
  }
  return result;
}

async function main() {
  const command = positionals[0] ?? "help";
  if (values.help || command === "help") {
    console.log(
      [
        "Usage: node crypto-exchange-api-comparison.mts <command> [options]",
        "Commands: catalogue, compare, benchmark, record, analyse, serve",
        "Options: --exchanges, --assets, --quote, --depth, --notional, --maxSpread,",
        "         --sort, --count, --interval, --timeout, --format, --out, --input,",
        "         --port, --seconds, --hyperliquid-spot, --binance-testnet, --strict",
      ].join("\n"),
    );
    return;
  }
  if (positionals.length > 1) throw new Error("Supply only one command.");
  if (!["table", "json", "csv"].includes(values.format ?? ""))
    throw new Error("Invalid --format.");
  if (command === "analyse") return analysis(await loadReports(), "analyse");
  const selected = exchangesSelected();
  selectedAssets();
  int(values.depth, "depth", 5, 20);
  int(values.timeout, "timeout", 1, 60);
  positive(values.notional ?? "1000", "notional");
  if (values.maxSpread !== undefined) positive(values.maxSpread, "maxSpread");
  if (
    !["spread", "latency", "depth", "buy", "exchange"].includes(
      values.sort ?? "",
    )
  ) {
    throw new Error("--sort must be spread, latency, depth, buy or exchange.");
  }
  switch (command) {
    case "catalogue": {
      const rows = selected.map(catalogueEntry);
      await output(rows, rows);
      return;
    }
    case "compare": {
      const report = await collect();
      reportFailures(report);
      if ((values.format ?? "table") === "table" || values.format === "csv") {
        await output(report, marketTable(report));
      } else await output(report, report.rows);
      return;
    }
    case "benchmark":
      return repeated(false);
    case "record":
      return repeated(true);
    case "serve":
      return serve();
    default:
      throw new Error("Unknown command " + command + ". Use --help.");
  }
}
main()
  .then(() => process.exit(process.exitCode ?? 0))
  .catch((e: unknown) => {
    console.error("Crypto exchange API comparison: " + describe(e));
    process.exit(1);
  });
