import { pathToFileURL } from "node:url";
import {
  RestClient as HyperliquidClient,
  type GetOrderBookRequest,
  type OrderBookResponse,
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
export type Exchange = (typeof EXCHANGES)[number];

interface Market {
  exchange: Exchange;
  symbol: string;
  quote: "USD" | "USDC" | "USDT";
  market: "spot" | "perpetual";
}
export interface Level {
  price: number;
  size: number;
}
export interface Book extends Market {
  bids: Level[];
  asks: Level[];
  spreadPercent: number;
}
type RawBook = Omit<Book, "exchange" | "spreadPercent"> & {
  time?: string | number;
};
const clients = {
  hyperliquid: new HyperliquidClient(),
  binance: new BinanceClient({ parseExceptions: false }),
  bybit: new BybitClient({ throwExceptions: true }),
  okx: new OkxClient(),
  bitget: new BitgetClient(),
  kucoin: new KucoinClient(),
  gateio: new GateClient(),
  coinbase: new CoinbaseClient(),
  kraken: new KrakenClient(),
  htx: new HtxClient(),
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
      const params: GetOrderBookRequest = { coin: asset };
      const book: OrderBookResponse = required(
        await clients.hyperliquid.getOrderBook(params),
        exchange,
      );
      const [bids, asks] = book.levels;
      return {
        symbol: book.coin,
        quote: "USDC",
        market:
          book.coin.startsWith("@") || book.coin.includes("/")
            ? "spot"
            : "perpetual",
        time: book.time,
        bids: bids.map((l) => level(l.px, l.sz)),
        asks: asks.map((l) => level(l.px, l.sz)),
      };
    }
    case "binance": {
      const symbol = asset + "USDT";
      const params: SpotOrderBookParams = { symbol, limit: depth };
      const book = await clients.binance.getOrderBook(params);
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
      const res = await clients.bybit.getOrderbook(params);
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
      const [book] = await clients.okx.getOrderBook({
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
      const res = await clients.bitget.getSpotOrderBookDepth({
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
      const res = await clients.kucoin.getOrderBookLevel100({ symbol });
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
      const book = await clients.gateio.getSpotOrderBook(params);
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
      const { pricebook } = await clients.coinbase.getPublicProductBook({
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
      const res = await clients.kraken.getOrderBook(params);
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
      const res = await clients.htx.getMarketDepth(params);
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

export type Side = "buy" | "sell";

export interface Estimate {
  exchange: Exchange;
  symbol: string;
  quote: Market["quote"];
  market: Market["market"];
  bestBid: number;
  bestAsk: number;
  spreadPercent: number;
  requestedSize: number;
  filledSize: number;
  remainingSize: number;
  total: number;
  averagePrice: number | null;
  slippagePercent: number | null;
  complete: boolean;
}

export interface Comparison {
  estimates: Estimate[];
  failures: Array<{ exchange: Exchange; error: string }>;
}

export function parseExchanges(input?: string): Exchange[] {
  if (input === undefined) return [...EXCHANGES];
  return [
    ...new Set(
      input.split(",").map((item) => {
        const value = item.trim().toLowerCase();
        const exchange = EXCHANGES.find((entry) => entry === value);
        if (!exchange) throw new Error("Unknown exchange: " + value);
        return exchange;
      }),
    ),
  ];
}

function validate(
  asset: string,
  side: Side,
  size: number,
  exchanges: readonly Exchange[],
) {
  if (!/^(?:[A-Z0-9]{1,20}|k[A-Z0-9]{1,19})$/.test(asset)) {
    throw new Error("Enter an asset such as BTC or ETH.");
  }
  if (side !== "buy" && side !== "sell") {
    throw new Error("Side must be buy or sell.");
  }
  if (!Number.isFinite(size) || size <= 0) {
    throw new Error("Size must be a positive quantity of the base asset.");
  }
  if (exchanges.length === 0) throw new Error("Choose at least one exchange.");
}

async function withTimeout<T>(task: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      task,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Request timed out after " + ms + " ms.")),
          ms,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function estimate(
  exchange: Exchange,
  asset: string,
  side: Side,
  size: number,
  timeoutMs: number,
): Promise<Estimate> {
  const book = await withTimeout(requestBook(exchange, asset, 10), timeoutMs);
  const bids = book.bids
    .filter((entry) => entry.size > 0)
    .sort((a, b) => b.price - a.price)
    .slice(0, 10);
  const asks = book.asks
    .filter((entry) => entry.size > 0)
    .sort((a, b) => a.price - b.price)
    .slice(0, 10);
  const bid = bids[0];
  const ask = asks[0];
  if (!bid || !ask) throw new Error("The order book has an empty side.");

  const levels = side === "buy" ? asks : bids;
  let filledSize = 0;
  let total = 0;
  for (const entry of levels) {
    const remaining = size - filledSize;
    if (remaining <= size * 1e-12) break;
    const quantity = Math.min(remaining, entry.size);
    filledSize += quantity;
    total += quantity * entry.price;
  }
  const remainingSize =
    size - filledSize <= size * 1e-12 ? 0 : size - filledSize;
  const averagePrice = filledSize > 0 ? total / filledSize : null;
  const best = levels[0]!.price;
  const slippagePercent =
    averagePrice === null
      ? null
      : ((side === "buy" ? averagePrice - best : best - averagePrice) / best) *
        100;
  const mid = (bid.price + ask.price) / 2;
  return {
    exchange,
    symbol: book.symbol,
    quote: book.quote,
    market: book.market,
    bestBid: bid.price,
    bestAsk: ask.price,
    spreadPercent: ((ask.price - bid.price) / mid) * 100,
    requestedSize: size,
    filledSize,
    remainingSize,
    total,
    averagePrice,
    slippagePercent,
    complete: remainingSize === 0,
  };
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function compareOrderBooks(
  asset: string,
  side: Side,
  size: number,
  exchanges: readonly Exchange[] = EXCHANGES,
  timeoutMs = 8_000,
): Promise<Comparison> {
  validate(asset, side, size, exchanges);
  const result: Comparison = { estimates: [], failures: [] };
  const selected = [...new Set(exchanges)];
  let next = 0;
  async function worker() {
    while (next < selected.length) {
      const exchange = selected[next++]!;
      try {
        result.estimates.push(
          await estimate(exchange, asset, side, size, timeoutMs),
        );
      } catch (error) {
        result.failures.push({ exchange, error: message(error) });
      }
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(5, selected.length) }, () => worker()),
  );
  result.estimates.sort((a, b) => {
    const group = (a.quote + ":" + a.market).localeCompare(
      b.quote + ":" + b.market,
    );
    if (group !== 0) return group;
    if (a.complete !== b.complete) return a.complete ? -1 : 1;
    const x = a.averagePrice ?? Infinity;
    const y = b.averagePrice ?? Infinity;
    if (a.averagePrice === null || b.averagePrice === null) {
      return Number(a.averagePrice === null) - Number(b.averagePrice === null);
    }
    return side === "buy" ? x - y : y - x;
  });
  result.failures.sort(
    (a, b) => selected.indexOf(a.exchange) - selected.indexOf(b.exchange),
  );
  return result;
}

export async function findFirstAvailableBook(
  asset: string,
  side: Side,
  size: number,
  exchanges: readonly Exchange[] = EXCHANGES,
  options: { quote?: Market["quote"]; timeoutMs?: number } = {},
) {
  validate(asset, side, size, exchanges);
  const skipped: Array<{ exchange: Exchange; reason: string }> = [];
  for (const exchange of new Set(exchanges)) {
    const quote =
      exchange === "hyperliquid"
        ? "USDC"
        : exchange === "coinbase" || exchange === "kraken"
          ? "USD"
          : "USDT";
    if (options.quote && quote !== options.quote) {
      skipped.push({ exchange, reason: "Quoted in " + quote });
      continue;
    }
    try {
      const result = await estimate(
        exchange,
        asset,
        side,
        size,
        options.timeoutMs ?? 8_000,
      );
      if (result.complete) return { estimate: result, skipped };
      skipped.push({
        exchange,
        reason:
          "Only " + result.filledSize + " available in the first 10 levels",
      });
    } catch (error) {
      skipped.push({ exchange, reason: message(error) });
    }
  }
  return { estimate: null, skipped };
}

function toCsv(estimates: Estimate[]): string {
  const columns = [
    "exchange",
    "symbol",
    "quote",
    "market",
    "bestBid",
    "bestAsk",
    "spreadPercent",
    "requestedSize",
    "filledSize",
    "remainingSize",
    "total",
    "averagePrice",
    "slippagePercent",
    "complete",
  ] as const;
  const escape = (value: string | number | boolean | null) => {
    if (value === null) return "";
    const valueText = String(value);
    return /[",\r\n]/.test(valueText)
      ? '"' + valueText.split(/"/g).join("\"\"") + '"'
      : valueText;
  };
  return [
    columns.join(","),
    ...estimates.map((entry) =>
      columns.map((column) => escape(entry[column])).join(","),
    ),
  ].join("\n");
}

async function main() {
  const args = process.argv.slice(2);
  const flags = args.filter((arg) => arg.startsWith("--"));
  const positional = args.filter((arg) => !arg.startsWith("--"));
  if (
    positional.length > 4 ||
    flags.some((flag) => flag !== "--csv" && flag !== "--fallback") ||
    (flags.includes("--csv") && flags.includes("--fallback"))
  ) {
    throw new Error(
      "Usage: crypto-exchange-orderbooks.mts [ASSET] [buy|sell] [SIZE] [EXCHANGES] [--csv|--fallback]",
    );
  }
  const [input = "BTC", rawSide = "buy", rawSize = "0.01", rawExchanges] =
    positional;
  if (rawSide !== "buy" && rawSide !== "sell") {
    throw new Error("Side must be buy or sell.");
  }
  const asset = /^k[A-Z0-9]+$/.test(input) ? input : input.toUpperCase();
  const exchanges = parseExchanges(rawExchanges);
  const size = Number(rawSize);
  if (flags.includes("--fallback")) {
    const result = await findFirstAvailableBook(
      asset,
      rawSide,
      size,
      exchanges,
    );
    console.log(JSON.stringify(result, null, 2));
    if (!result.estimate) process.exitCode = 1;
    return;
  }
  const result = await compareOrderBooks(asset, rawSide, size, exchanges);
  for (const failure of result.failures) {
    console.error(failure.exchange + ": " + failure.error);
  }
  if (flags.includes("--csv")) console.log(toCsv(result.estimates));
  else {
    const round = (value: number | null, digits = 4) =>
      value === null ? null : Number(value.toFixed(digits));
    console.table(
      result.estimates.map((entry) => ({
        exchange: entry.exchange,
        quote: entry.quote,
        market: entry.market,
        bid: entry.bestBid,
        ask: entry.bestAsk,
        spreadPercent: round(entry.spreadPercent),
        filled: round(entry.filledSize, 8),
        averagePrice: round(entry.averagePrice),
        slippagePercent: round(entry.slippagePercent),
        complete: entry.complete,
      })),
    );
  }
  if (result.estimates.length === 0) process.exitCode = 1;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((error: unknown) => {
    console.error(message(error));
    process.exitCode = 1;
  });
}
