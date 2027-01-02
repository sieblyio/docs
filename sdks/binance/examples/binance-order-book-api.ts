import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { dirname, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
  CoinMClient,
  MainClient,
  USDMClient,
  type OrderBookRow,
} from "binance";

type Market = "spot" | "usdm" | "coinm";
type Depth = 5 | 10 | 20 | 50 | 100 | 500 | 1000;
const depths: readonly Depth[] = [5, 10, 20, 50, 100, 500, 1000];

const { values: v, positionals } = parseArgs({
  allowPositionals: true,
  strict: true,
  options: {
    market: { type: "string", default: "spot" },
    symbol: { type: "string" },
    depth: { type: "string", default: "100" },
    band: { type: "string", default: "0.5" },
    size: { type: "string" },
    side: { type: "string", default: "buy" },
    samples: { type: "string", default: "5" },
    interval: { type: "string", default: "2" },
    out: { type: "string" },
    file: { type: "string" },
    port: { type: "string", default: "8788" },
    testnet: { type: "boolean", default: false },
  },
});

interface Level {
  price: number;
  quantity: number;
  base: number;
  notional: number;
}

interface Estimate {
  requestedBase: number;
  filledBase: number;
  totalNotional: number;
  averagePrice: number | null;
  slippagePercent: number | null;
  complete: boolean;
}

interface Book {
  time: string;
  network: string;
  market: Market;
  symbol: string;
  lastUpdateId: number;
  quantityUnit: "base" | "contracts";
  notionalUnit: "quote" | "USD";
  contractSize: number | null;
  bid: number;
  ask: number;
  mid: number;
  spread: number;
  spreadBps: number;
  bandPercent: number;
  bidDepthNotional: number;
  askDepthNotional: number;
  imbalance: number | null;
  estimate?: Estimate & { side: "buy" | "sell" };
  bids: Level[];
  asks: Level[];
}

function positive(value: string | undefined, name: string): number {
  const n = Number(value);
  if (
    value === undefined ||
    value.trim() === "" ||
    !Number.isFinite(n) ||
    n <= 0
  )
    throw new Error(name + " must be a positive number");
  return n;
}

function integer(
  value: string | undefined,
  name: string,
  min: number,
  max: number,
): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max)
    throw new Error(
      name + " must be an integer between " + min + " and " + max,
    );
  return n;
}

function estimate(levels: Level[], requestedBase: number): Estimate {
  let remaining = requestedBase;
  let filledBase = 0;
  let totalNotional = 0;
  for (const level of levels) {
    if (remaining <= 1e-12) break;
    const taken = Math.min(remaining, level.base);
    totalNotional += taken * level.price;
    filledBase += taken;
    remaining -= taken;
  }
  const averagePrice = filledBase > 0 ? totalNotional / filledBase : null;
  const best = levels[0]?.price;
  return {
    requestedBase,
    filledBase,
    totalNotional,
    averagePrice,
    slippagePercent:
      averagePrice !== null && best
        ? Math.abs((averagePrice - best) / best) * 100
        : null,
    complete: remaining <= Math.max(1e-12, requestedBase * 1e-10),
  };
}

function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (c) => {
    switch (c) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });
}

function html(books: Book[], errors: string[]): string {
  const rows = books
    .map(
      (b) =>
        "<tr>" +
        [
          b.market,
          b.symbol,
          b.bid,
          b.ask,
          b.spreadBps.toFixed(3),
          b.bidDepthNotional.toFixed(2),
          b.askDepthNotional.toFixed(2),
          b.notionalUnit,
          b.imbalance === null ? "" : b.imbalance.toFixed(3),
          b.time,
        ]
          .map((x) => "<td>" + escapeHtml(x) + "</td>")
          .join("") +
        "</tr>",
    )
    .join("");
  return (
    '<!doctype html><html lang="en-GB"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="5"><title>Binance order book</title><style>body{font-family:system-ui;margin:2rem}table{border-collapse:collapse}td,th{border:1px solid #ccc;padding:.4rem}</style><h1>Binance order book</h1><p>' +
    escapeHtml(books[0]?.network ?? "") +
    "</p><table><thead><tr><th>Market</th><th>Symbol</th><th>Best bid</th><th>Best ask</th><th>Spread (bps)</th><th>Bid depth</th><th>Ask depth</th><th>Depth unit</th><th>Imbalance</th><th>Time</th></tr></thead><tbody>" +
    rows +
    "</tbody></table>" +
    errors.map((e) => "<p>" + escapeHtml(e) + "</p>").join("") +
    "</html>"
  );
}

function summary(b: Book) {
  return {
    time: b.time,
    market: b.market,
    symbol: b.symbol,
    bid: b.bid,
    ask: b.ask,
    spreadBps: Number(b.spreadBps.toFixed(3)),
    bidDepth: Number(b.bidDepthNotional.toFixed(2)),
    askDepth: Number(b.askDepthNotional.toFixed(2)),
    unit: b.notionalUnit,
    imbalance: b.imbalance === null ? null : Number(b.imbalance.toFixed(3)),
  };
}

async function main(): Promise<void> {
  const command = positionals[0] ?? "show";
  if (
    positionals.length > 1 ||
    !["show", "record", "read", "serve"].includes(command)
  )
    throw new Error("Usage: show | record | read | serve");

  if (command === "read") {
    if (!v.file) throw new Error("Pass --file with a saved recording");
    const books: Book[] = readFileSync(v.file, "utf8")
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => JSON.parse(line) as Book);
    if (v.out) {
      const out = resolve(v.out);
      mkdirSync(dirname(out), { recursive: true });
      if (out.endsWith(".csv")) {
        let text =
          "time,network,market,symbol,lastUpdateId,side,price,quantity,quantityUnit,base,notional,notionalUnit\n";
        for (const b of books) {
          for (const side of ["bids", "asks"] as const) {
            for (const l of b[side]) {
              text +=
                [
                  b.time,
                  b.network,
                  b.market,
                  b.symbol,
                  b.lastUpdateId,
                  side === "bids" ? "bid" : "ask",
                  l.price,
                  l.quantity,
                  b.quantityUnit,
                  l.base,
                  l.notional,
                  b.notionalUnit,
                ].join(",") + "\n";
            }
          }
        }
        writeNew(out, text);
      } else if (out.endsWith(".html")) {
        writeNew(
          out,
          html(books, []).replace(
            '<meta http-equiv="refresh" content="5">',
            "",
          ),
        );
      } else throw new Error("read --out must end in .csv or .html");
      console.log("Saved " + out);
    } else console.table(books.map(summary));
    return;
  }

  const market = (["spot", "usdm", "coinm"] as const).find(
    (m) => m === v.market,
  );
  if (!market) throw new Error("--market must be spot, usdm or coinm");
  const symbols = [
    ...new Set(
      (v.symbol ?? (market === "coinm" ? "BTCUSD_PERP" : "BTCUSDT"))
        .split(",")
        .map((s) => s.trim().toUpperCase()),
    ),
  ];
  if (symbols.length > 10 || symbols.some((s) => !/^[\p{L}\p{N}_]+$/u.test(s)))
    throw new Error("Pass up to ten valid symbols separated by commas");
  const depth = depths.find((d) => String(d) === v.depth);
  if (!depth) throw new Error("--depth must be one of: " + depths.join(", "));
  const band = positive(v.band, "--band");
  if (band >= 100) throw new Error("--band must be less than 100");
  const size = v.size === undefined ? undefined : positive(v.size, "--size");
  if (v.side !== "buy" && v.side !== "sell")
    throw new Error("--side must be buy or sell");
  const side = v.side;

  const config = { testnet: v.testnet ?? false };
  const spot = new MainClient(config, { timeout: 10_000 });
  const usdm = new USDMClient(config, { timeout: 10_000 });
  const coinm = new CoinMClient(config, { timeout: 10_000 });
  const contracts = new Map<string, number>();
  if (market === "coinm") {
    const info = await coinm.getExchangeInfo();
    for (const s of info.symbols)
      contracts.set(s.symbol, Number(s.contractSize));
  }

  const checkedMarket: Market = market;
  async function fetchBook(symbol: string): Promise<Book> {
    let contractSize: number | null = null;
    if (market === "coinm") {
      const c = contracts.get(symbol);
      if (!c) throw new Error("Unknown COIN-M symbol: " + symbol);
      contractSize = c;
    }
    const client = market === "spot" ? spot : market === "usdm" ? usdm : coinm;
    const raw = await client.getOrderBook({ symbol, limit: depth });
    const convert = (rows: OrderBookRow[]): Level[] =>
      rows
        .map(([p, q]) => {
          const price = Number(p);
          const quantity = Number(q);
          if (
            !Number.isFinite(price) ||
            !Number.isFinite(quantity) ||
            price <= 0 ||
            quantity < 0
          )
            throw new Error("Invalid order book level for " + symbol);
          const notional =
            contractSize === null ? price * quantity : contractSize * quantity;
          return {
            price,
            quantity,
            base: contractSize === null ? quantity : notional / price,
            notional,
          };
        })
        .filter((l) => l.quantity > 0);
    const bids = convert(raw.bids).sort((a, b) => b.price - a.price);
    const asks = convert(raw.asks).sort((a, b) => a.price - b.price);
    if (!bids[0] || !asks[0])
      throw new Error("Order book for " + symbol + " has an empty side");
    const bid = bids[0].price;
    const ask = asks[0].price;
    const mid = (bid + ask) / 2;
    const bidDepthNotional = bids
      .filter((l) => l.price >= mid * (1 - band / 100))
      .reduce((n, l) => n + l.notional, 0);
    const askDepthNotional = asks
      .filter((l) => l.price <= mid * (1 + band / 100))
      .reduce((n, l) => n + l.notional, 0);
    const total = bidDepthNotional + askDepthNotional;
    const book: Book = {
      time: new Date().toISOString(),
      network: config.testnet ? "testnet" : "mainnet",
      market: checkedMarket,
      symbol,
      lastUpdateId: raw.lastUpdateId,
      quantityUnit: contractSize === null ? "base" : "contracts",
      notionalUnit: contractSize === null ? "quote" : "USD",
      contractSize,
      bid,
      ask,
      mid,
      spread: ask - bid,
      spreadBps: ((ask - bid) / mid) * 10000,
      bandPercent: band,
      bidDepthNotional,
      askDepthNotional,
      imbalance:
        total > 0 ? (bidDepthNotional - askDepthNotional) / total : null,
      bids,
      asks,
    };
    if (size !== undefined)
      book.estimate = {
        side,
        ...estimate(side === "buy" ? asks : bids, size),
      };
    return book;
  }

  async function collect(): Promise<{ books: Book[]; errors: string[] }> {
    const books: Book[] = [];
    const errors: string[] = [];
    for (const [i, symbol] of symbols.entries()) {
      if (i > 0) await sleep(150);
      try {
        books.push(await fetchBook(symbol));
      } catch (error) {
        errors.push(
          symbol +
            ": " +
            (error instanceof Error ? error.message : String(error)),
        );
      }
    }
    return { books, errors };
  }

  if (command === "serve") {
    const port = integer(v.port, "--port", 1, 65535);
    const interval = integer(v.interval, "--interval", 1, 3600);
    let latest = await collect();
    const server = createServer((req, res) => {
      if (req.url === "/data") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(latest));
      } else if (req.url === "/") {
        res.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
        });
        res.end(html(latest.books, latest.errors));
      } else {
        res.writeHead(404);
        res.end("Not found");
      }
    });
    let stopped = false;
    const stop = () => {
      stopped = true;
      server.close();
    };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
    server.listen(port, "127.0.0.1", () =>
      console.log("Dashboard: http://127.0.0.1:" + port),
    );
    while (!stopped) {
      await sleep(interval * 1000);
      if (!stopped) latest = await collect();
    }
    return;
  }

  const samples =
    command === "record" ? integer(v.samples, "--samples", 1, 10000) : 1;
  const interval = integer(v.interval, "--interval", 1, 3600);
  if (command === "record" && (!v.out || !v.out.endsWith(".jsonl")))
    throw new Error("record requires --out ending in .jsonl");
  if (command === "show" && v.out)
    throw new Error("Use record --out to save order books");

  for (let i = 0; i < samples; i++) {
    if (i > 0) await sleep(interval * 1000);
    const { books, errors } = await collect();
    for (const error of errors) {
      console.error(error);
      process.exitCode = 1;
    }
    if (command === "record" && v.out) {
      const out = resolve(v.out);
      mkdirSync(dirname(out), { recursive: true });
      appendFileSync(out, books.map((b) => JSON.stringify(b) + "\n").join(""));
      console.log("Recorded " + books.length + " order book(s)");
    } else {
      console.table(books.map(summary));
      for (const b of books) {
        if (b.estimate)
          console.log(
            JSON.stringify(
              { market: b.market, symbol: b.symbol, estimate: b.estimate },
              null,
              2,
            ),
          );
      }
    }
  }
}

function writeNew(out: string, text: string): void {
  writeFileSync(out, text, { flag: "wx" });
}
main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
