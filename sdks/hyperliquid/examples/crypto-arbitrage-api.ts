import { appendFile, readFile, writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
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
        await new HyperliquidClient().getOrderBook(params),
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
      const book = await new BinanceClient().getOrderBook(params);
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
      const res = await new BybitClient().getOrderbook(params);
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
      const [book] = await new OkxClient().getOrderBook({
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
      const res = await new BitgetClient().getSpotOrderBookDepth({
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
      const res = await new KucoinClient().getOrderBookLevel100({ symbol });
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
      const book = await new GateClient().getSpotOrderBook(params);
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
      const { pricebook } = await new CoinbaseClient().getPublicProductBook({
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
      const res = await new KrakenClient().getOrderBook(params);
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
      const res = await new HtxClient().getMarketDepth(params);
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

interface Failure {
  exchange: Exchange;
  error: string;
}
interface Snapshot {
  version: 1;
  asset: string;
  startedAt: string;
  completedAt: string;
  books: Book[];
  errors: Failure[];
}
interface Fill {
  quantity: number;
  total: number;
  average: number | null;
  complete: boolean;
}
interface Route {
  buyExchange: Exchange;
  sellExchange: Exchange;
  buySymbol: string;
  sellSymbol: string;
  buyMarket: Book["market"];
  sellMarket: Book["market"];
  buyQuote: Book["quote"];
  sellQuote: Book["quote"];
  quantity: number;
  buyPrice: number | null;
  sellPrice: number | null;
  buyTotal: number;
  sellTotal: number;
  topDifferenceBps: number;
  differenceBps: number | null;
  difference: number | null;
  allowance: number;
  differenceAfterAllowance: number | null;
  availableQuantity: number;
  complete: boolean;
  timeApartMs: number;
}

function fill(levels: Level[], quantity: number): Fill {
  let remaining = quantity;
  let total = 0;
  for (const l of levels) {
    const taken = Math.min(remaining, l.size);
    total += taken * l.price;
    remaining -= taken;
    if (remaining <= quantity * 1e-12) {
      remaining = 0;
      break;
    }
  }
  const filled = quantity - remaining;
  return {
    quantity: filled,
    total,
    average: filled > 0 ? total / filled : null,
    complete: remaining === 0,
  };
}

function compare(
  snapshot: Snapshot,
  quantity: number,
  allowanceBps: number,
  maxSkewMs: number,
): Route[] {
  const routes: Route[] = [];
  for (const buy of snapshot.books) {
    for (const sell of snapshot.books) {
      if (buy.exchange === sell.exchange) continue;
      const ask = buy.asks[0];
      const bid = sell.bids[0];
      if (!ask || !bid) continue;
      const b = fill(buy.asks, quantity);
      const s = fill(sell.bids, quantity);
      const complete = b.complete && s.complete;
      const difference = complete ? s.total - b.total : null;
      const allowance = complete
        ? ((b.total + s.total) * allowanceBps) / 10_000
        : 0;
      const timeApartMs = Math.abs(
        Date.parse(buy.receivedAt) - Date.parse(sell.receivedAt),
      );
      if (timeApartMs > maxSkewMs) continue;

      // Walk both books together to find the quantity available while
      // the selling exchange's bid remains above the buying exchange's ask.
      let i = 0;
      let j = 0;
      let buyLeft = buy.asks[0]?.size ?? 0;
      let sellLeft = sell.bids[0]?.size ?? 0;
      let availableQuantity = 0;
      while (
        i < buy.asks.length &&
        j < sell.bids.length &&
        availableQuantity < quantity
      ) {
        const a = buy.asks[i];
        const d = sell.bids[j];
        if (!a || !d) break;
        if (
          d.price * (1 - allowanceBps / 10_000) <=
          a.price * (1 + allowanceBps / 10_000)
        )
          break;
        const taken = Math.min(buyLeft, sellLeft, quantity - availableQuantity);
        availableQuantity += taken;
        buyLeft -= taken;
        sellLeft -= taken;
        if (buyLeft <= 0) {
          i++;
          buyLeft = buy.asks[i]?.size ?? 0;
        }
        if (sellLeft <= 0) {
          j++;
          sellLeft = sell.bids[j]?.size ?? 0;
        }
      }
      routes.push({
        buyExchange: buy.exchange,
        sellExchange: sell.exchange,
        buySymbol: buy.symbol,
        sellSymbol: sell.symbol,
        buyMarket: buy.market,
        sellMarket: sell.market,
        buyQuote: buy.quote,
        sellQuote: sell.quote,
        quantity,
        buyPrice: b.average,
        sellPrice: s.average,
        buyTotal: b.total,
        sellTotal: s.total,
        topDifferenceBps: ((bid.price - ask.price) / ask.price) * 10_000,
        differenceBps:
          difference === null ? null : (difference / b.total) * 10_000,
        difference,
        allowance,
        differenceAfterAllowance:
          difference === null ? null : difference - allowance,
        availableQuantity,
        complete,
        timeApartMs,
      });
    }
  }
  return routes.sort((a, b) => {
    if (a.differenceAfterAllowance === null)
      return b.differenceAfterAllowance === null ? 0 : 1;
    if (b.differenceAfterAllowance === null) return -1;
    return b.differenceAfterAllowance - a.differenceAfterAllowance;
  });
}

function positiveNumber(
  value: string,
  name: string,
  allowZero = false,
): number {
  const n = Number(value);
  if (
    value.trim() === "" ||
    !Number.isFinite(n) ||
    n < 0 ||
    (!allowZero && n === 0)
  ) {
    throw new Error(
      "--" +
        name +
        " must be " +
        (allowZero ? "zero or a positive number" : "a positive number"),
    );
  }
  return n;
}

function isExchange(value: string): value is Exchange {
  return EXCHANGES.some((e) => e === value);
}

async function loadSnapshot(path: string): Promise<Snapshot> {
  const data: Snapshot = JSON.parse(await readFile(path, "utf8"));
  if (
    data.version !== 1 ||
    !Array.isArray(data.books) ||
    !Array.isArray(data.errors) ||
    typeof data.asset !== "string"
  ) {
    throw new Error("Expected a snapshot saved with --save");
  }
  for (const book of data.books) {
    if (
      !isExchange(book.exchange) ||
      !Array.isArray(book.bids) ||
      !Array.isArray(book.asks)
    ) {
      throw new Error("Invalid order book in saved snapshot");
    }
    book.bids = book.bids
      .map((l) => level(l.price, l.size))
      .filter((l) => l.size > 0)
      .sort((a, b) => b.price - a.price);
    book.asks = book.asks
      .map((l) => level(l.price, l.size))
      .filter((l) => l.size > 0)
      .sort((a, b) => a.price - b.price);
    if (!Number.isFinite(Date.parse(book.receivedAt)))
      throw new Error("Invalid snapshot time");
  }
  return data;
}

function csv(rows: Route[], time: string): string[] {
  return rows.map((r) =>
    [
      time,
      r.buyExchange,
      r.sellExchange,
      r.buySymbol,
      r.sellSymbol,
      r.buyQuote,
      r.sellQuote,
      r.quantity,
      r.buyPrice,
      r.sellPrice,
      r.topDifferenceBps,
      r.differenceBps,
      r.difference,
      r.allowance,
      r.differenceAfterAllowance,
      r.availableQuantity,
      r.complete,
      r.timeApartMs,
    ]
      .map((v) => {
        if (v === null) return "";
        const s = String(v);
        return /[",\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
      })
      .join(","),
  );
}

async function main() {
  const { values } = parseArgs({
    options: {
      asset: { type: "string", default: "BTC" },
      exchanges: { type: "string" },
      quote: { type: "string" },
      "hyperliquid-market": { type: "string" },
      quantity: { type: "string", default: "0.01" },
      depth: { type: "string", default: "20" },
      "allowance-bps": { type: "string", default: "0" },
      "min-bps": { type: "string" },
      "max-skew-ms": { type: "string", default: "5000" },
      limit: { type: "string", default: "20" },
      format: { type: "string", default: "table" },
      save: { type: "string" },
      input: { type: "string" },
      record: { type: "string" },
      watch: { type: "string" },
      interval: { type: "string", default: "10" },
      help: { type: "boolean", default: false },
    },
  });
  if (values.help) {
    console.log("Usage: node crypto-arbitrage-api.mts [options]");
    console.log(
      "--asset BTC --quantity 0.01 --exchanges hyperliquid,binance,kraken",
    );
    console.log(
      "--quote USD|USDC|USDT --hyperliquid-market UBTC/USDC --depth 20",
    );
    console.log("--allowance-bps 10 --min-bps 0 --max-skew-ms 5000 --limit 20");
    console.log(
      "--format table|json|csv --save snapshot.json --input snapshot.json",
    );
    console.log("--watch 6 --interval 10 --record scans.jsonl");
    return;
  }
  const quantity = positiveNumber(values.quantity, "quantity");
  const depth = positiveNumber(values.depth, "depth");
  const allowanceBps = positiveNumber(
    values["allowance-bps"],
    "allowance-bps",
    true,
  );
  const maxSkew = positiveNumber(values["max-skew-ms"], "max-skew-ms");
  const limit = positiveNumber(values.limit, "limit");
  const scans = positiveNumber(values.watch ?? "1", "watch");
  const interval = positiveNumber(values.interval, "interval");
  const minBps =
    values["min-bps"] === undefined ? undefined : Number(values["min-bps"]);
  if (
    minBps !== undefined &&
    (!Number.isFinite(minBps) || values["min-bps"]?.trim() === "")
  ) {
    throw new Error("--min-bps must be a number");
  }
  if (!Number.isInteger(depth) || ![5, 10, 20].includes(depth)) {
    throw new Error("--depth must be 5, 10 or 20");
  }
  if (!Number.isInteger(limit) || !Number.isInteger(scans) || scans > 1000) {
    throw new Error(
      "--limit and --watch must be integers; --watch can be at most 1000",
    );
  }
  if (interval < 5) throw new Error("--interval must be at least 5 seconds");
  if (allowanceBps >= 10_000)
    throw new Error("--allowance-bps must be below 10000");
  if (!["table", "json", "csv"].includes(values.format))
    throw new Error("--format must be table, json or csv");
  if (values.input && (values.save || values.watch))
    throw new Error("--input cannot be combined with --save or --watch");
  if (values.save && scans > 1)
    throw new Error("Use --record instead of --save with --watch");

  const selected =
    values.exchanges === undefined
      ? [...EXCHANGES]
      : [
          ...new Set(
            values.exchanges.split(",").map((s) => s.trim().toLowerCase()),
          ),
        ].map((s) => {
          if (!isExchange(s)) throw new Error("Unknown exchange: " + s);
          return s;
        });
  const quote = values.quote?.toUpperCase();
  if (quote !== undefined && !["USD", "USDC", "USDT"].includes(quote)) {
    throw new Error("--quote must be USD, USDC or USDT");
  }
  const asset = values.asset.trim().toUpperCase();
  if (!/^[A-Z0-9]+$/.test(asset))
    throw new Error("--asset must be a base asset symbol such as BTC");
  const hyperliquidMarket = values["hyperliquid-market"];
  if (hyperliquidMarket !== undefined && !hyperliquidMarket.trim()) {
    throw new Error("--hyperliquid-market cannot be empty");
  }

  const exchanges =
    quote === undefined
      ? selected
      : selected.filter((exchange) => {
          if (exchange === "coinbase" || exchange === "kraken")
            return quote === "USD";
          if (exchange === "hyperliquid") {
            if (hyperliquidMarket?.includes("/"))
              return hyperliquidMarket.split("/")[1]?.toUpperCase() === quote;
            return quote === "USDC";
          }
          return quote === "USDT";
        });
  if (!values.input && exchanges.length < 2)
    throw new Error("Select at least two exchanges");

  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    if (values.record) await writeFile(values.record, "", { flag: "wx" });
    for (let scan = 0; scan < scans && !controller.signal.aborted; scan++) {
      let snapshot: Snapshot;
      if (values.input) {
        snapshot = await loadSnapshot(values.input);
        if (values.exchanges !== undefined || quote !== undefined) {
          const allowed = new Set(quote === undefined ? selected : exchanges);
          snapshot.books = snapshot.books.filter((b) =>
            allowed.has(b.exchange),
          );
        }
      } else {
        const startedAt = new Date().toISOString();
        const resolved = new Map<Exchange, string>();
        if (exchanges.includes("hyperliquid") && hyperliquidMarket) {
          resolved.set(
            "hyperliquid",
            await new HyperliquidClient().nameToCoin(hyperliquidMarket),
          );
        }
        const results = await Promise.allSettled(
          exchanges.map(async (exchange) => {
            const book = await fetchBook(
              exchange,
              resolved.get(exchange) ?? asset,
              depth,
            );
            return book;
          }),
        );
        snapshot = {
          version: 1,
          asset,
          startedAt,
          completedAt: new Date().toISOString(),
          books: [],
          errors: [],
        };
        results.forEach((result, index) => {
          const exchange = exchanges[index];
          if (!exchange) return;
          if (result.status === "fulfilled") snapshot.books.push(result.value);
          else
            snapshot.errors.push({
              exchange,
              error:
                result.reason instanceof Error
                  ? result.reason.message
                  : String(result.reason),
            });
        });
      }
      if (values.save)
        await writeFile(values.save, JSON.stringify(snapshot, null, 2) + "\n", {
          flag: "wx",
        });
      let routes = compare(snapshot, quantity, allowanceBps, maxSkew);
      if (minBps !== undefined) {
        routes = routes.filter(
          (r) =>
            r.differenceAfterAllowance !== null &&
            r.buyTotal > 0 &&
            (r.differenceAfterAllowance / r.buyTotal) * 10_000 >= minBps,
        );
      }
      const matching = routes.length;
      routes = routes.slice(0, limit);
      const mixedQuotes = new Set(snapshot.books.map((b) => b.quote)).size > 1;
      for (const error of snapshot.errors) {
        console.error(error.exchange + ": " + error.error);
        process.exitCode = 1;
      }
      const result = {
        asset: snapshot.asset,
        startedAt: snapshot.startedAt,
        completedAt: snapshot.completedAt,
        quantity,
        allowanceBps,
        mixedQuotes,
        matchingRoutes: matching,
        exchanges: snapshot.books.map((b) => ({
          exchange: b.exchange,
          symbol: b.symbol,
          market: b.market,
          quote: b.quote,
          bid: b.bids[0]?.price ?? null,
          ask: b.asks[0]?.price ?? null,
          receivedAt: b.receivedAt,
        })),
        routes,
        errors: snapshot.errors,
      };
      if (values.record)
        await appendFile(values.record, JSON.stringify(result) + "\n");
      if (values.format === "json") {
        console.log(
          scans === 1
            ? JSON.stringify(result, null, 2)
            : JSON.stringify(result),
        );
      } else if (values.format === "csv") {
        if (scan === 0) {
          console.log(
            "time,buyExchange,sellExchange,buySymbol,sellSymbol,buyQuote,sellQuote,quantity,buyPrice,sellPrice,topDifferenceBps,differenceBps,difference,allowance,differenceAfterAllowance,availableQuantity,complete,timeApartMs",
          );
        }
        for (const line of csv(routes, snapshot.completedAt)) console.log(line);
      } else {
        console.log(snapshot.asset, snapshot.completedAt);
        console.table(result.exchanges);
        console.table(
          routes.map((r) => ({
            buy: r.buyExchange,
            sell: r.sellExchange,
            buyPrice:
              r.buyPrice === null ? null : Number(r.buyPrice.toFixed(4)),
            sellPrice:
              r.sellPrice === null ? null : Number(r.sellPrice.toFixed(4)),
            difference:
              r.difference === null ? null : Number(r.difference.toFixed(4)),
            afterAllowance:
              r.differenceAfterAllowance === null
                ? null
                : Number(r.differenceAfterAllowance.toFixed(4)),
            matchingQuantity: Number(r.availableQuantity.toFixed(8)),
            complete: r.complete,
          })),
        );
        if (mixedQuotes)
          console.log(
            "USD, USDC and USDT amounts are compared at 1:1 without currency conversion.",
          );
      }
      if (scan + 1 < scans && !controller.signal.aborted) {
        try {
          await sleep(interval * 1000, undefined, {
            signal: controller.signal,
          });
        } catch (error) {
          if (!controller.signal.aborted) throw error;
        }
      }
    }
  } finally {
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
