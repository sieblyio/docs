import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, extname, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
  FuturesClient,
  SpotClient,
  type SpotGetDepthReq,
} from "@siebly/htx-api";

type Market = "spot" | "futures";
const markets: readonly Market[] = ["spot", "futures"];

const { values: v, positionals } = parseArgs({
  allowPositionals: true,
  strict: true,
  options: {
    market: { type: "string", default: markets[0] },
    asset: { type: "string", default: "BTC" },
    symbol: { type: "string" },
    depth: { type: "string", default: "20" },
    band: { type: "string", default: "0.5" },
    quantity: { type: "string", default: "0.1" },
    samples: { type: "string", default: "5" },
    interval: { type: "string", default: "2" },
    port: { type: "string", default: "8790" },
    cache: { type: "string", default: "2" },
    out: { type: "string" },
    file: { type: "string" },
    quote: { type: "string" },
    json: { type: "boolean", default: false },
  },
});

interface RawLevel {
  price: string | number;
  size: string | number;
}

interface RawBook {
  symbol: string;
  bids: RawLevel[];
  asks: RawLevel[];
  timestamp?: string | number;
  multiplier: number;
  sourceQuantity: "base" | "contracts" | "USD";
  quote: string;
  inverse: boolean;
}

interface Level {
  price: number;
  sourceSize: number;
  base: number;
  notional: number;
}

interface Estimate {
  requestedBase: number;
  availableBase: number;
  totalNotional: number;
  averagePrice: number | null;
  differenceFromMidBps: number | null;
  complete: boolean;
}

interface Snapshot {
  receivedAt: string;
  exchangeTime: string | null;
  market: Market;
  symbol: string;
  quote: string;
  sourceQuantity: RawBook["sourceQuantity"];
  contractMultiplier: number;
  latencyMs: number;
  bestBid: number;
  bestAsk: number;
  mid: number;
  spread: number;
  spreadBps: number;
  microprice: number;
  bandPercent: number;
  bidDepthNotional: number;
  askDepthNotional: number;
  imbalance: number | null;
  buy: Estimate;
  sell: Estimate;
  bids: Level[];
  asks: Level[];
}

function required<T>(value: T | null | undefined, message: string): T {
  if (value === undefined || value === null) throw new Error(message);
  return value;
}

function positive(value: string, name: string): number {
  const n = Number(value);
  if (!value.trim() || !Number.isFinite(n) || n <= 0) {
    throw new Error(name + " must be a positive number");
  }
  return n;
}

function integer(
  value: string,
  name: string,
  min: number,
  max: number,
): number {
  const n = Number(value);
  if (!value.trim() || !Number.isInteger(n) || n < min || n > max) {
    throw new Error(
      name + " must be an integer between " + min + " and " + max,
    );
  }
  return n;
}

const selectedMarket = markets.find((m) => m === v.market);
if (!selectedMarket)
  throw new Error("--market must be one of " + markets.join(", "));
const market: Market = selectedMarket;
const asset = v.asset.trim();
if (!/^[A-Za-z0-9]+$/.test(asset))
  throw new Error("--asset must contain letters or digits");
const customSymbol = v.symbol?.trim();
if (customSymbol !== undefined && !customSymbol)
  throw new Error("--symbol cannot be empty");
const depth = integer(v.depth, "--depth", 1, 150);
const band = positive(v.band, "--band");
if (band >= 100) throw new Error("--band must be less than 100");
const quantity = positive(v.quantity, "--quantity");

function pairs(
  rows: ReadonlyArray<ReadonlyArray<string | number>>,
): RawLevel[] {
  return rows.map((row) => ({
    price: required(row[0], "Missing price"),
    size: required(row[1], "Missing size"),
  }));
}

const spot = new SpotClient();
const futures = new FuturesClient();
let cachedMultiplier: number | undefined;

async function fetchBook(): Promise<RawBook> {
  if (market === "spot") {
    const symbol = customSymbol ?? asset.toLowerCase() + "usdt";
    const params: SpotGetDepthReq = {
      symbol,
      type: "step0",
      depth: [5, 10, 20, 30].find((n) => n >= depth),
    };
    if (params.depth === undefined) delete params.depth;
    const res = await spot.getMarketDepth(params);
    if (res.status !== "ok") throw new Error("HTX Spot returned no order book");
    const book = required(res.tick, "No HTX order book returned for " + symbol);
    return {
      symbol,
      bids: pairs(book.bids),
      asks: pairs(book.asks),
      timestamp: book.ts,
      multiplier: 1,
      sourceQuantity: "base",
      quote: "USDT",
      inverse: false,
    };
  }
  const symbol = customSymbol ?? asset.toUpperCase() + "-USDT";
  if (!symbol.endsWith("-USDT"))
    throw new Error("Use an HTX perpetual swap ending in -USDT");
  if (cachedMultiplier === undefined) {
    const info = await futures.getLinearSwapContractInfo({
      contract_code: symbol,
    });
    if (info.status !== "ok")
      throw new Error("HTX returned no contract information");
    const contract = required(
      info.data.find((item) => item.contract_code === symbol),
      "HTX contract not found: " + symbol,
    );
    cachedMultiplier = contract.contract_size;
  }
  const res = await futures.getLinearSwapMarketDepth({
    contract_code: symbol,
    type: "step0",
  });
  if (res.status !== "ok")
    throw new Error("HTX Futures returned no order book");
  const book = required(res.tick, "No HTX order book returned for " + symbol);
  return {
    symbol,
    bids: pairs(book.bids),
    asks: pairs(book.asks),
    timestamp: book.ts,
    multiplier: cachedMultiplier,
    sourceQuantity: "contracts",
    quote: "USDT",
    inverse: false,
  };
}

function levels(rows: RawLevel[], raw: RawBook, side: "bid" | "ask"): Level[] {
  return rows
    .map((row): Level => {
      const price = Number(row.price);
      const size = Number(row.size);
      if (
        row.price === "" ||
        row.size === "" ||
        !Number.isFinite(price) ||
        !Number.isFinite(size) ||
        price <= 0 ||
        size < 0
      ) {
        throw new Error("The exchange returned an invalid order book level");
      }
      const base = raw.inverse ? size / price : size * raw.multiplier;
      const notional = raw.inverse ? size : base * price;
      return { price, sourceSize: size, base, notional };
    })
    .filter((l) => l.sourceSize > 0)
    .sort((a, b) => (side === "bid" ? b.price - a.price : a.price - b.price))
    .slice(0, depth);
}

function estimate(
  book: Level[],
  requestedBase: number,
  mid: number,
  side: "buy" | "sell",
): Estimate {
  let remaining = requestedBase;
  let availableBase = 0;
  let totalNotional = 0;
  for (const level of book) {
    if (remaining <= requestedBase * 1e-12) break;
    const taken = Math.min(remaining, level.base);
    availableBase += taken;
    totalNotional += taken * level.price;
    remaining -= taken;
  }
  const averagePrice = availableBase > 0 ? totalNotional / availableBase : null;
  return {
    requestedBase,
    availableBase,
    totalNotional,
    averagePrice,
    differenceFromMidBps:
      averagePrice === null
        ? null
        : (((side === "buy" ? 1 : -1) * (averagePrice - mid)) / mid) * 10_000,
    complete: remaining <= requestedBase * 1e-12,
  };
}

function exchangeTime(value: string | number | undefined): string | null {
  if (value === undefined || value === "") return null;
  let date: Date;
  if (typeof value === "number" || /^\d+(\.\d+)?$/.test(value)) {
    let n = Number(value);
    if (n < 1e11) n *= 1000;
    else if (n >= 1e17) n /= 1e6;
    else if (n >= 1e14) n /= 1000;
    date = new Date(n);
  } else {
    date = new Date(value);
  }
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

async function snapshot(): Promise<Snapshot> {
  const start = performance.now();
  const raw = await fetchBook();
  if (v.quote?.trim()) raw.quote = v.quote.trim().toUpperCase();
  const latencyMs = Math.round(performance.now() - start);
  if (!Number.isFinite(raw.multiplier) || raw.multiplier <= 0) {
    throw new Error("The contract multiplier is missing or invalid");
  }
  const bids = levels(raw.bids, raw, "bid");
  const asks = levels(raw.asks, raw, "ask");
  const bid = required(bids[0], "The order book has no bids");
  const ask = required(asks[0], "The order book has no asks");
  const mid = (bid.price + ask.price) / 2;
  const spread = ask.price - bid.price;
  // Use base quantities so both sides are weighted consistently.
  const microprice =
    (ask.price * bid.base + bid.price * ask.base) / (bid.base + ask.base);
  const lower = mid * (1 - band / 100);
  const upper = mid * (1 + band / 100);
  const sum = (items: Level[]) =>
    items.reduce((total, l) => total + l.notional, 0);
  const bidDepthNotional = sum(bids.filter((l) => l.price >= lower));
  const askDepthNotional = sum(asks.filter((l) => l.price <= upper));
  const totalDepth = bidDepthNotional + askDepthNotional;
  return {
    receivedAt: new Date().toISOString(),
    exchangeTime: exchangeTime(raw.timestamp),
    market,
    symbol: raw.symbol,
    quote: raw.quote,
    sourceQuantity: raw.sourceQuantity,
    contractMultiplier: raw.multiplier,
    latencyMs,
    bestBid: bid.price,
    bestAsk: ask.price,
    mid,
    spread,
    spreadBps: (spread / mid) * 10_000,
    microprice,
    bandPercent: band,
    bidDepthNotional,
    askDepthNotional,
    imbalance:
      totalDepth > 0
        ? (bidDepthNotional - askDepthNotional) / totalDepth
        : null,
    buy: estimate(asks, quantity, mid, "buy"),
    sell: estimate(bids, quantity, mid, "sell"),
    bids,
    asks,
  };
}

function format(n: number | null, digits = 4): string {
  return n === null ? "" : String(Number(n.toFixed(digits)));
}

function print(books: Snapshot[], json = v.json): void {
  if (json) {
    console.log(JSON.stringify(books.length === 1 ? books[0] : books, null, 2));
    return;
  }
  console.table(
    books.map((b) => ({
      time: b.receivedAt,
      market: b.market,
      symbol: b.symbol,
      bid: b.bestBid,
      ask: b.bestAsk,
      spreadBps: format(b.spreadBps),
      bidDepth: format(b.bidDepthNotional, 2),
      askDepth: format(b.askDepthNotional, 2),
      imbalance: format(b.imbalance),
      buyAverage: format(b.buy.averagePrice),
      sellAverage: format(b.sell.averagePrice),
      complete: b.buy.complete && b.sell.complete,
      quote: b.quote,
    })),
  );
}

function csv(value: string | number | boolean | null): string {
  let text = value === null ? "" : String(value);
  if (typeof value === "string" && /^[=+@-]/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}

function save(book: Snapshot): void {
  if (!v.out) return;
  const file = resolve(v.out);
  mkdirSync(dirname(file), { recursive: true });
  let content: string;
  if (extname(file) === ".jsonl") {
    content = JSON.stringify(book) + "\n";
  } else if (extname(file) === ".csv") {
    const columns: Array<keyof Snapshot> = [
      "receivedAt",
      "exchangeTime",
      "market",
      "symbol",
      "quote",
      "bestBid",
      "bestAsk",
      "mid",
      "spread",
      "spreadBps",
      "microprice",
      "bandPercent",
      "bidDepthNotional",
      "askDepthNotional",
      "imbalance",
      "latencyMs",
    ];
    const row = columns.map((key) => {
      const value = book[key];
      if (typeof value === "object" && value !== null) {
        throw new Error("CSV column must be a scalar value");
      }
      return csv(value);
    });
    for (const side of [book.buy, book.sell]) {
      row.push(
        csv(side.averagePrice),
        csv(side.availableBase),
        csv(side.complete),
      );
    }
    content = existsSync(file)
      ? ""
      : [
          ...columns,
          "buyAverage",
          "buyAvailableBase",
          "buyComplete",
          "sellAverage",
          "sellAvailableBase",
          "sellComplete",
        ].join(",") + "\n";
    content += row.join(",") + "\n";
  } else {
    throw new Error("--out must end in .csv or .jsonl");
  }
  appendFileSync(file, content, { mode: 0o600 });
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const controller = new AbortController();
process.once("SIGINT", () => controller.abort());
process.once("SIGTERM", () => controller.abort());

async function serve(): Promise<void> {
  const port = integer(v.port, "--port", 1, 65535);
  const cacheMs = integer(v.cache, "--cache", 0, 60) * 1000;
  let cached: Snapshot | undefined;
  let cachedAt = 0;
  let pending: Promise<Snapshot> | undefined;

  function current(): Promise<Snapshot> {
    if (cached && Date.now() - cachedAt < cacheMs)
      return Promise.resolve(cached);
    if (!pending) {
      pending = snapshot()
        .then((book) => {
          cached = book;
          cachedAt = Date.now();
          return book;
        })
        .finally(() => {
          pending = undefined;
        });
    }
    return pending;
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const send = (status: number, body: unknown) => {
      res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(JSON.stringify(body));
    };
    if (req.method !== "GET") {
      res.setHeader("Allow", "GET");
      send(405, { error: "Use GET" });
      return;
    }
    if (url.pathname === "/health") {
      send(200, { status: "ok" });
      return;
    }
    if (url.pathname !== "/orderbook") {
      send(404, { error: "Not found" });
      return;
    }
    try {
      send(200, await current());
    } catch (error) {
      send(502, { error: message(error) });
    }
  });
  await new Promise<void>((done, reject) => {
    server.on("error", reject);
    server.listen(port, "127.0.0.1", () => {
      console.log("Listening on http://127.0.0.1:" + port + "/orderbook");
    });
    controller.signal.addEventListener(
      "abort",
      () => {
        server.closeAllConnections();
        server.close();
        done();
      },
      { once: true },
    );
  });
}

async function main(): Promise<void> {
  const command = positionals[0] ?? "show";
  if (positionals.length > 1) throw new Error("Use show, watch, serve or read");
  if (v.out && ![".csv", ".jsonl"].includes(extname(v.out))) {
    throw new Error("--out must end in .csv or .jsonl");
  }
  if (v.out && existsSync(v.out)) {
    throw new Error("Output file already exists; choose a new path with --out");
  }
  if (command === "show") {
    const book = await snapshot();
    print([book]);
    if (!v.json) {
      console.table(
        book.bids.slice(0, 10).map((b, i) => ({
          bid: b.price,
          bidBase: b.base,
          ask: book.asks[i]?.price ?? null,
          askBase: book.asks[i]?.base ?? null,
        })),
      );
    }
    save(book);
  } else if (command === "watch") {
    const samples = integer(v.samples, "--samples", 1, 10000);
    const interval = integer(v.interval, "--interval", 1, 3600);
    let failures = 0;
    for (let i = 0; i < samples && !controller.signal.aborted; i++) {
      try {
        const book = await snapshot();
        print([book]);
        save(book);
      } catch (error) {
        failures++;
        console.error(new Date().toISOString(), message(error));
      }
      if (i + 1 < samples) {
        try {
          await sleep(interval * 1000, undefined, {
            signal: controller.signal,
          });
        } catch (error) {
          if (!controller.signal.aborted) throw error;
        }
      }
    }
    if (failures > 0) process.exitCode = 1;
  } else if (command === "serve") {
    await serve();
  } else if (command === "read") {
    const file = required(v.file, "Pass a JSON Lines recording with --file");
    const groups = new Map<string, Snapshot[]>();
    const lines = readFileSync(file, "utf8").split("\n");
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]?.trim();
      if (!line) continue;
      let book: Snapshot;
      try {
        book = JSON.parse(line) as Snapshot;
        if (
          !book ||
          typeof book.symbol !== "string" ||
          !markets.includes(book.market) ||
          typeof book.receivedAt !== "string" ||
          !Number.isFinite(book.mid) ||
          !Number.isFinite(book.spreadBps) ||
          !Number.isFinite(book.bidDepthNotional) ||
          !Number.isFinite(book.askDepthNotional) ||
          !book.buy ||
          !book.sell
        )
          throw new Error("Invalid snapshot");
      } catch {
        throw new Error("Invalid order book record on line " + (i + 1));
      }
      const key = book.market + " " + book.symbol;
      const group = groups.get(key) ?? [];
      group.push(book);
      groups.set(key, group);
    }
    console.table(
      [...groups].map(([key, books]) => ({
        market: key,
        snapshots: books.length,
        first: books[0]?.receivedAt,
        last: books.at(-1)?.receivedAt,
        minimumMid: Math.min(...books.map((b) => b.mid)),
        maximumMid: Math.max(...books.map((b) => b.mid)),
        averageSpreadBps: format(
          books.reduce((sum, b) => sum + b.spreadBps, 0) / books.length,
        ),
        maximumSpreadBps: format(Math.max(...books.map((b) => b.spreadBps))),
      })),
    );
  } else {
    throw new Error("Use show, watch, serve or read");
  }
}

main().then(
  () => process.exit(process.exitCode ?? 0),
  (error: unknown) => {
    console.error(message(error));
    process.exit(1);
  },
);
