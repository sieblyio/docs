import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { closeSync, createReadStream, openSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { basename, dirname } from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { WebsocketClient, WS_KEY_MAP } from "coinbase-api";

type Json = Record<string, unknown>;
export interface BookLevel {
  price: number;
  size: number;
}
interface Trade {
  id: string;
  time: string;
  price: number;
  size: number;
  makerSide: string;
}
interface Candle {
  start: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}
interface Market {
  bids: Map<number, number>;
  asks: Map<number, number>;
  synchronised: boolean;
  ticker: { price: number; volume24h: number; change24hPercent: number } | null;
  trades: Trade[];
  seenTrades: Set<string>;
  candles: Map<number, Candle>;
}

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function list(value: unknown): Json[] {
  return Array.isArray(value) ? value.filter(isObject) : [];
}
function number(value: unknown): number {
  const n =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim() !== ""
        ? Number(value)
        : NaN;
  if (!Number.isFinite(n)) throw new Error("Expected a finite numeric value.");
  return n;
}

export class CoinbaseMarketState {
  private readonly markets = new Map<string, Market>();
  private sequence: number | null = null;
  gaps = 0;
  messages = 0;
  connected = false;
  lastMessageAt = 0;

  constructor(readonly products: string[]) {
    for (const product of products) {
      this.markets.set(product, {
        bids: new Map(),
        asks: new Map(),
        synchronised: false,
        ticker: null,
        trades: [],
        seenTrades: new Set(),
        candles: new Map(),
      });
    }
  }

  invalidate() {
    this.connected = false;
    this.sequence = null;
    for (const market of this.markets.values()) {
      market.bids.clear();
      market.asks.clear();
      market.synchronised = false;
    }
  }

  /** Returns false if a sequence gap invalidates the local order books. */
  apply(message: unknown): boolean {
    if (!isObject(message) || typeof message.channel !== "string") return true;
    if (typeof message.sequence_num === "number") {
      const sequence = message.sequence_num;
      if (this.sequence !== null && sequence === this.sequence) return true;
      if (this.sequence !== null && sequence !== this.sequence + 1) {
        this.gaps++;
        this.invalidate();
        return false;
      }
      this.sequence = sequence;
    }
    this.connected = true;
    this.lastMessageAt = Date.now();
    this.messages++;

    for (const event of list(message.events)) {
      if (message.channel === "l2_data") {
        const market = this.markets.get(String(event.product_id));
        if (!market) continue;
        if (event.type === "snapshot") {
          market.bids.clear();
          market.asks.clear();
          market.synchronised = true;
        } else if (event.type !== "update") {
          continue;
        }
        if (!market.synchronised) continue;
        for (const update of list(event.updates)) {
          const side = update.side;
          if (side !== "bid" && side !== "offer") {
            throw new Error("Unknown order book side.");
          }
          const price = number(update.price_level);
          const size = number(update.new_quantity);
          if (price <= 0 || size < 0)
            throw new Error("Invalid order book level.");
          const levels = side === "bid" ? market.bids : market.asks;
          if (size === 0) levels.delete(price);
          else levels.set(price, size);
        }
      } else if (
        message.channel === "ticker" ||
        message.channel === "ticker_batch"
      ) {
        for (const ticker of list(event.tickers)) {
          const market = this.markets.get(String(ticker.product_id));
          if (!market) continue;
          market.ticker = {
            price: number(ticker.price),
            volume24h: number(ticker.volume_24_h),
            change24hPercent: number(ticker.price_percent_chg_24_h),
          };
        }
      } else if (message.channel === "market_trades") {
        for (const trade of list(event.trades)) {
          const market = this.markets.get(String(trade.product_id));
          if (!market) continue;
          const id = String(trade.trade_id);
          if (market.seenTrades.has(id)) continue;
          market.seenTrades.add(id);
          market.trades.push({
            id,
            time: String(trade.time),
            price: number(trade.price),
            size: number(trade.size),
            makerSide: String(trade.side),
          });
          if (market.trades.length > 100) {
            const removed = market.trades.shift();
            if (removed) market.seenTrades.delete(removed.id);
          }
        }
      } else if (message.channel === "candles") {
        for (const candle of list(event.candles)) {
          const market = this.markets.get(String(candle.product_id));
          if (!market) continue;
          const start = number(candle.start);
          market.candles.set(start, {
            start,
            open: number(candle.open),
            high: number(candle.high),
            low: number(candle.low),
            close: number(candle.close),
            volume: number(candle.volume),
          });
          if (market.candles.size > 300) {
            market.candles.delete(Math.min(...market.candles.keys()));
          }
        }
      }
    }
    return true;
  }

  book(product: string, depth = 10) {
    const market = this.markets.get(product);
    if (!market) throw new Error("Unknown product: " + product);
    if (!market.synchronised) {
      return {
        product,
        synchronised: false,
        bids: [] as BookLevel[],
        asks: [] as BookLevel[],
        bidLevels: 0,
        askLevels: 0,
        spread: null,
        spreadBps: null,
        midPrice: null,
        imbalance: null,
      };
    }
    const top = (
      levels: Map<number, number>,
      descending: boolean,
    ): BookLevel[] =>
      [...levels]
        .sort((a, b) => (descending ? b[0] - a[0] : a[0] - b[0]))
        .slice(0, depth)
        .map(([price, size]) => ({ price, size }));
    const bids = top(market.bids, true);
    const asks = top(market.asks, false);
    const bid = bids[0]?.price;
    const ask = asks[0]?.price;
    const hasBoth = bid !== undefined && ask !== undefined;
    const bidSize = bids.reduce((sum, l) => sum + l.size, 0);
    const askSize = asks.reduce((sum, l) => sum + l.size, 0);
    return {
      product,
      synchronised: true,
      bids,
      asks,
      bidLevels: market.bids.size,
      askLevels: market.asks.size,
      spread: hasBoth ? ask - bid : null,
      spreadBps: hasBoth ? ((ask - bid) / ((ask + bid) / 2)) * 10_000 : null,
      midPrice: hasBoth ? (ask + bid) / 2 : null,
      imbalance:
        bidSize + askSize > 0
          ? (bidSize - askSize) / (bidSize + askSize)
          : null,
    };
  }

  /** Estimate execution against the current synchronised book without placing an order. */
  estimate(product: string, side: "buy" | "sell", size: number) {
    const market = this.markets.get(product);
    if (!market) throw new Error("Unknown product: " + product);
    if (!market.synchronised)
      throw new Error("Order book is not synchronised.");
    const levels = [...(side === "buy" ? market.asks : market.bids)].sort(
      (a, b) => (side === "buy" ? a[0] - b[0] : b[0] - a[0]),
    );
    let remaining = size;
    let value = 0;
    let used = 0;
    for (const [price, available] of levels) {
      if (remaining <= 1e-12) break;
      const filled = Math.min(remaining, available);
      value += filled * price;
      remaining -= filled;
      used++;
    }
    remaining = Math.max(0, remaining);
    const filled = size - remaining;
    return {
      product,
      side,
      requestedSize: size,
      filledSize: filled,
      unfilledSize: remaining,
      value,
      averagePrice: filled > 0 ? value / filled : null,
      levelsUsed: used,
    };
  }

  snapshot(depth = 10) {
    return {
      time: new Date().toISOString(),
      connected: this.connected,
      stale: !this.connected || Date.now() - this.lastMessageAt > 15_000,
      messages: this.messages,
      sequenceGaps: this.gaps,
      markets: Object.fromEntries(
        [...this.markets].map(([product, market]) => [
          product,
          {
            book: this.book(product, depth),
            ticker: market.ticker,
            recentTrades: market.trades.slice(-10).reverse(),
            candles: [...market.candles.values()]
              .sort((a, b) => a.start - b.start)
              .slice(-10),
          },
        ]),
      ),
    };
  }
}

function positive(value: string, name: string): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error("--" + name + " must be positive.");
  }
  return n;
}

function bookCsv(state: CoinbaseMarketState, depth: number): string {
  const lines = ["product,side,price,size"];
  for (const product of state.products) {
    const book = state.book(product, depth);
    if (!book.synchronised) continue;
    for (const [side, levels] of [
      ["bid", book.bids],
      ["ask", book.asks],
    ] as const) {
      for (const level of levels) {
        lines.push([product, side, level.price, level.size].join(","));
      }
    }
  }
  return lines.join("\n") + "\n";
}

const logger = {
  trace: (..._args: unknown[]) => {},
  info: (..._args: unknown[]) => {},
  error: (...args: unknown[]) => console.error(...args),
};

const dashboardBrowserCode = [
  "const show = value => value == null ? '' : Number(value).toLocaleString('en-GB', {maximumFractionDigits: 8});",
  "const events = new EventSource('/events');",
  "events.addEventListener('snapshot', event => {",
  "  const data = JSON.parse(event.data);",
  "  document.getElementById('status').textContent =",
  "    (data.stale ? 'Stale data' : 'Live data') + ' | ' + data.time + ' | sequence gaps: ' + data.sequenceGaps;",
  "  const root = document.getElementById('markets');",
  "  root.replaceChildren();",
  "  for (const [product, market] of Object.entries(data.markets)) {",
  "    const section = document.createElement('section');",
  "    const title = document.createElement('h2');",
  "    title.textContent = product;",
  "    const info = document.createElement('p');",
  "    info.textContent = market.book.synchronised",
  "      ? 'Mid price ' + show(market.book.midPrice) + ' | spread ' + show(market.book.spreadBps) + ' bps'",
  "      : 'Waiting for an order book snapshot';",
  "    const table = document.createElement('table');",
  "    const rows = [['Bid price', 'Bid size', 'Ask price', 'Ask size']];",
  "    const count = Math.max(market.book.bids.length, market.book.asks.length);",
  "    for (let i = 0; i < count; i++) {",
  "      rows.push([",
  "        show(market.book.bids[i]?.price), show(market.book.bids[i]?.size),",
  "        show(market.book.asks[i]?.price), show(market.book.asks[i]?.size)",
  "      ]);",
  "    }",
  "    rows.forEach((row, index) => {",
  "      const tr = document.createElement('tr');",
  "      for (const value of row) {",
  "        const cell = document.createElement(index === 0 ? 'th' : 'td');",
  "        cell.textContent = value;",
  "        tr.appendChild(cell);",
  "      }",
  "      table.appendChild(tr);",
  "    });",
  "    section.append(title, info, table);",
  "    root.appendChild(section);",
  "  }",
  "});",
  "events.onerror = () => { document.getElementById('status').textContent = 'Dashboard connection lost'; };"
].join("\n");

const dashboard =
  '<!doctype html><html lang="en-GB"><head><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width"><title>Coinbase live order books</title>' +
  "<style>body{font-family:system-ui;margin:2rem}main{display:flex;flex-wrap:wrap;gap:1rem}" +
  "section{flex:1;min-width:300px}table{border-collapse:collapse;width:100%}" +
  "td,th{text-align:right;padding:.3rem;border-bottom:1px solid #ddd}</style></head>" +
  '<body><h1>Coinbase live order books</h1><p id="status">Connecting</p><main id="markets"></main>' +
  "<script>(() => {" +
  dashboardBrowserCode +
  "})();</script></body></html>";

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      products: { type: "string", default: "BTC-USD,ETH-USD" },
      depth: { type: "string", default: "10" },
      seconds: { type: "string" },
      port: { type: "string", default: "3000" },
      record: { type: "string" },
      replay: { type: "string" },
      csv: { type: "string" },
      size: { type: "string" },
      side: { type: "string", default: "buy" },
      help: { type: "boolean", default: false },
    },
  });
  const mode = positionals[0] ?? "stream";
  if (values.help) {
    console.log(
      [
        "Usage: node coinbase-websocket-service.mts [stream|serve] [options]",
        "  --products BTC-USD,ETH-USD  Products to monitor",
        "  --depth 10                 Number of displayed levels per side",
        "  --seconds 30               Stop after this many seconds",
        "  --port 3000                Local dashboard port",
        "  --record data/market.jsonl Save messages to a new JSON Lines file",
        "  --replay data/market.jsonl Read a recording offline",
        "  --csv data/book.csv        Save the final order books as CSV",
        "  --size 0.1 --side buy      Estimate execution for the first product",
      ].join("\n"),
    );
    return;
  }
  if (positionals.length > 1 || (mode !== "stream" && mode !== "serve")) {
    throw new Error("Use stream or serve. See --help.");
  }
  const products = [
    ...new Set(values.products.split(",").map((p) => p.trim().toUpperCase())),
  ];
  if (
    products.length === 0 ||
    products.length > 20 ||
    products.some((p) => !/^[A-Z0-9]+(?:-[A-Z0-9]+)+$/.test(p))
  ) {
    throw new Error(
      "Supply between 1 and 20 products, such as BTC-USD,ETH-USD.",
    );
  }
  const depth = positive(values.depth, "depth");
  if (!Number.isInteger(depth) || depth > 1000) {
    throw new Error("--depth must be an integer from 1 to 1000.");
  }
  const seconds =
    values.seconds === undefined
      ? mode === "stream" && !values.replay
        ? 30
        : 0
      : positive(values.seconds, "seconds");
  const port = positive(values.port, "port");
  if (!Number.isInteger(port) || port > 65535) throw new Error("Invalid port.");
  const side = values.side;
  if (side !== "buy" && side !== "sell") {
    throw new Error("--side must be buy or sell.");
  }
  const size =
    values.size === undefined ? undefined : positive(values.size, "size");
  if (values.replay && values.record) {
    throw new Error("--record and --replay cannot be combined.");
  }

  const state = new CoinbaseMarketState(products);
  let ws: WebsocketClient | undefined;
  let recording = Promise.resolve();
  let recordedBytes = 0;
  let stopped = false;
  let recoveries = 0;
  let resolveDone: () => void = () => {};
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });
  let recoveryTimer: NodeJS.Timeout | undefined;

  function stop() {
    if (stopped) return;
    stopped = true;
    resolveDone();
  }
  function fail(error: unknown) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
    stop();
  }

  const json = (response: ServerResponse, status: number, data: unknown) => {
    response
      .writeHead(status, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      })
      .end(JSON.stringify(data));
  };
  const clients = new Set<ServerResponse>();
  const server =
    mode === "serve"
      ? createServer((request, response) => {
          if (request.method !== "GET") {
            response.writeHead(405, { allow: "GET" }).end();
            return;
          }
          const url = new URL(request.url ?? "/", "http://localhost");
          try {
            if (url.pathname === "/") {
              response
                .writeHead(200, { "content-type": "text/html; charset=utf-8" })
                .end(dashboard);
            } else if (url.pathname === "/api/snapshot") {
              json(response, 200, state.snapshot(depth));
            } else if (url.pathname === "/api/book.csv") {
              response
                .writeHead(200, { "content-type": "text/csv; charset=utf-8" })
                .end(bookCsv(state, depth));
            } else if (url.pathname === "/api/estimate") {
              const requestSide = url.searchParams.get("side") ?? "buy";
              if (requestSide !== "buy" && requestSide !== "sell") {
                throw new Error("side must be buy or sell.");
              }
              const product = url.searchParams.get("product") ?? products[0];
              const amount = positive(
                url.searchParams.get("size") ?? "",
                "size",
              );
              json(response, 200, state.estimate(product, requestSide, amount));
            } else if (url.pathname === "/health") {
              const snapshot = state.snapshot(1);
              const ready =
                !snapshot.stale &&
                Object.values(snapshot.markets).every(
                  (m) => m.book.synchronised,
                );
              json(response, ready ? 200 : 503, { ready });
            } else if (url.pathname === "/events") {
              response.writeHead(200, {
                "content-type": "text/event-stream",
                "cache-control": "no-cache",
                connection: "keep-alive",
              });
              response.write(
                "event: snapshot\ndata: " +
                  JSON.stringify(state.snapshot(depth)) +
                  "\n\n",
              );
              clients.add(response);
              request.on("close", () => clients.delete(response));
            } else {
              json(response, 404, { error: "Not found" });
            }
          } catch (error) {
            json(response, 400, {
              error: error instanceof Error ? error.message : String(error),
            });
          }
        })
      : undefined;

  function saveRecording(message: unknown) {
    if (!values.record) return;
    const file = values.record;
    const line =
      JSON.stringify({ receivedAt: Date.now(), event: message }) + "\n";
    recordedBytes += Buffer.byteLength(line);
    if (recordedBytes > 500 * 1024 * 1024) {
      fail(new Error("Recording reached 500 MiB."));
      return;
    }
    recording = recording
      .then(() => appendFile(file, line, { mode: 0o600 }))
      .catch(fail);
  }

  function connect() {
    if (stopped) return;
    const client = new WebsocketClient({}, logger);
    ws = client;
    const current = () => !stopped && ws === client;
    const receive = (message: unknown) => {
      if (!current()) return;
      try {
        saveRecording(message);
        if (!state.apply(message)) {
          recoveries++;
          console.error(
            "Sequence gap detected; requesting fresh order book snapshots.",
          );
          ws = undefined;
          client.closeAll();
          if (recoveries > 5) {
            fail(new Error("Too many sequence gaps. Stopped streaming."));
            return;
          }
          recoveryTimer = setTimeout(connect, 1000);
        }
      } catch (error) {
        fail(error);
      }
    };
    client.on("update", receive);
    client.on("response", receive);
    client.on("reconnect", () => {
      if (!current()) return;
      state.invalidate();
      saveRecording({ channel: "local_reconnect" });
      console.error("Reconnecting; order books are waiting for new snapshots.");
    });
    client.on("exception", (error) => {
      if (!current()) return;
      console.error("WebSocket exception:", error);
      process.exitCode = 1;
      stop();
    });
    client.subscribe(
      [
        { topic: "level2", payload: { product_ids: products } },
        { topic: "ticker", payload: { product_ids: products } },
        { topic: "market_trades", payload: { product_ids: products } },
        { topic: "candles", payload: { product_ids: products } },
        { topic: "heartbeats" },
      ],
      WS_KEY_MAP.advTradeMarketData,
    );
  }

  if (values.record) {
    await mkdir(dirname(values.record), { recursive: true });
    closeSync(openSync(values.record, "wx", 0o600));
  }

  let input: ReturnType<typeof createReadStream> | undefined;
  let replayLines: ReturnType<typeof createInterface> | undefined;
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  const timer = seconds > 0 ? setTimeout(stop, seconds * 1000) : undefined;
  const interval = setInterval(() => {
    const snapshot = state.snapshot(depth);
    if (mode === "serve") {
      const text =
        "event: snapshot\ndata: " + JSON.stringify(snapshot) + "\n\n";
      for (const client of clients) {
        if (!client.writableEnded && client.writableLength < 1024 * 1024) {
          client.write(text);
        }
      }
    } else if (!values.replay) {
      for (const product of products) {
        const book = state.book(product, depth);
        console.log(
          JSON.stringify({
            product,
            synchronised: book.synchronised,
            bestBid: book.bids[0]?.price ?? null,
            bestAsk: book.asks[0]?.price ?? null,
            spreadBps: book.spreadBps,
            imbalance: book.imbalance,
            price: snapshot.markets[product].ticker?.price ?? null,
          }),
        );
      }
    }
    if (
      !values.replay &&
      state.lastMessageAt > 0 &&
      Date.now() - state.lastMessageAt > 30_000
    ) {
      console.error(
        "No Coinbase messages received for 30 seconds; marking data stale.",
      );
      state.invalidate();
      state.lastMessageAt = 0;
    }
  }, 1000);

  try {
    if (server) {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, "127.0.0.1", () => {
          server.removeListener("error", reject);
          resolve();
        });
      });
      console.error("Coinbase dashboard: http://127.0.0.1:" + port);
    }
    if (values.replay) {
      input = createReadStream(values.replay);
      replayLines = createInterface({ input, crlfDelay: Infinity });
      let lineNumber = 0;
      for await (const line of replayLines) {
        lineNumber++;
        if (stopped) break;
        if (!line.trim()) continue;
        let record: unknown;
        try {
          record = JSON.parse(line);
        } catch {
          throw new Error("Invalid recording at line " + lineNumber + ".");
        }
        if (!isObject(record) || !isObject(record.event)) {
          throw new Error("Invalid recording at line " + lineNumber + ".");
        }
        if (record.event.channel === "local_reconnect") state.invalidate();
        else state.apply(record.event);
      }
      if (mode === "serve" && !stopped) await done;
    } else {
      connect();
      await done;
    }
    stop();
  } finally {
    stop();
    clearTimeout(timer);
    clearTimeout(recoveryTimer);
    clearInterval(interval);
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
    ws?.closeAll();
    replayLines?.close();
    input?.destroy();
    for (const client of clients) client.end();
    if (server) {
      server.closeAllConnections();
      server.close();
    }
    await recording;
  }

  if (values.csv) {
    await mkdir(dirname(values.csv), { recursive: true });
    await writeFile(values.csv, bookCsv(state, depth), { flag: "wx" });
  }
  const summary = {
    ...state.snapshot(depth),
    ...(size !== undefined && state.book(products[0]).synchronised
      ? { executionEstimate: state.estimate(products[0], side, size) }
      : {}),
  };
  console.log(JSON.stringify(summary, null, 2));
}

if (
  /^coinbase-websocket-service[.](ts|mts|js|mjs)$/.test(
    basename(process.argv[1] ?? ""),
  )
) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
