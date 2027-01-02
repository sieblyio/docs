import { open, readFile } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  RestClient,
  WebsocketClient,
  type Trade,
  type WebsocketSubscription,
} from "@siebly/hyperliquid-api";

export interface Market {
  name: string;
  coin: string;
}

export interface Dataset {
  version: 1;
  network: "mainnet" | "testnet";
  markets: Market[];
  trades: Trade[];
}

export interface FootprintLevel {
  price: number;
  buyVolume: number;
  sellVolume: number;
  delta: number;
}

export interface FlowBar {
  start: number;
  open: number;
  close: number;
  buyVolume: number;
  sellVolume: number;
  delta: number;
  cumulativeDelta: number;
  buyValue: number;
  sellValue: number;
  valueDelta: number;
  cumulativeValueDelta: number;
  vwap: number;
  trades: number;
  priceChange: number | null;
  divergence: "price up, selling delta" | "price down, buying delta" | null;
  footprint: FootprintLevel[];
}

const MAX_TRADES = 50000;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function positive(value: string): boolean {
  return (
    typeof value === "string" &&
    /^(?:\d+\.?\d*|\.\d+)$/.test(value) &&
    Number.isFinite(Number(value)) &&
    Number(value) > 0
  );
}

export function isTrade(value: unknown): value is Trade {
  if (!record(value)) return false;
  return (
    typeof value.coin === "string" &&
    value.coin.length > 0 &&
    typeof value.hash === "string" &&
    typeof value.px === "string" &&
    positive(value.px) &&
    typeof value.sz === "string" &&
    positive(value.sz) &&
    (value.side === "A" || value.side === "B") &&
    Number.isSafeInteger(value.tid) &&
    Number.isSafeInteger(value.time) &&
    typeof value.time === "number" &&
    value.time >= 0 &&
    value.time <= 8640000000000000 &&
    Array.isArray(value.users) &&
    value.users.length === 2 &&
    value.users.every((u: unknown) => typeof u === "string")
  );
}

function ordered(trades: readonly Trade[]): Trade[] {
  return [...trades].sort((a, b) => a.time - b.time || a.tid - b.tid);
}

export class OrderFlowStore {
  readonly trades = new Map<string, Trade>();
  readonly coins: Set<string>;
  duplicates = 0;
  dropped = 0;

  constructor(markets: readonly Market[], limit = MAX_TRADES) {
    this.coins = new Set(markets.map((m) => m.coin));
    this.limit = limit;
  }

  readonly limit: number;

  add(trade: Trade): boolean {
    if (!isTrade(trade)) throw new Error("Invalid Hyperliquid trade.");
    if (!this.coins.has(trade.coin)) return false;
    const key = JSON.stringify([trade.coin, trade.time, trade.tid]);
    if (this.trades.has(key)) {
      this.duplicates++;
      return false;
    }
    if (this.trades.size >= this.limit) {
      this.dropped++;
      return false;
    }
    this.trades.set(key, trade);
    return true;
  }

  list(): Trade[] {
    return ordered([...this.trades.values()]);
  }
}

export function checkOptions(
  intervalSeconds: number,
  priceStep?: number,
): void {
  if (
    !Number.isInteger(intervalSeconds) ||
    intervalSeconds < 1 ||
    intervalSeconds > 86400
  ) {
    throw new Error("Interval must be an integer from 1 to 86400 seconds.");
  }
  if (
    priceStep !== undefined &&
    (!Number.isFinite(priceStep) || priceStep <= 0)
  ) {
    throw new Error("Price step must be a positive number.");
  }
}

function automaticStep(trades: readonly Trade[]): number {
  let low = Infinity;
  let high = 0;
  for (const t of trades) {
    const p = Number(t.px);
    low = Math.min(low, p);
    high = Math.max(high, p);
  }
  if (!Number.isFinite(low)) return 1;
  const raw = Math.max(high - low, high * 0.0005) / 20;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const fraction = raw / magnitude;
  const multiplier =
    fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10;
  return multiplier * magnitude;
}

export function analyseOrderFlow(
  trades: readonly Trade[],
  market: Market,
  intervalSeconds = 60,
  requestedStep?: number,
  largeTradeValue = 10000,
) {
  checkOptions(intervalSeconds, requestedStep);
  if (!Number.isFinite(largeTradeValue) || largeTradeValue < 0) {
    throw new Error("Large trade value must be zero or a positive number.");
  }
  const store = new OrderFlowStore([market], Infinity);
  for (const t of trades) store.add(t);
  const data = store.list();
  const priceStep = requestedStep ?? automaticStep(data);
  const interval = intervalSeconds * 1000;
  const bars = new Map<number, FlowBar>();
  const levels = new Map<number, Map<number, FootprintLevel>>();
  const largeTrades: (Trade & { value: number })[] = [];
  let largeTradeCount = 0;
  let cumulativeDelta = 0;
  let cumulativeValueDelta = 0;
  let previousClose: number | null = null;

  for (const t of data) {
    const price = Number(t.px);
    const size = Number(t.sz);
    const value = price * size;
    const bucket = Math.floor(price / priceStep + 1e-10) * priceStep;
    if (
      !Number.isFinite(value) ||
      !Number.isFinite(bucket) ||
      !Number.isSafeInteger(Math.floor(price / priceStep))
    ) {
      throw new Error(
        "Trade value or price bucket is outside the supported range.",
      );
    }
    const start = Math.floor(t.time / interval) * interval;
    let bar = bars.get(start);
    if (!bar) {
      bar = {
        start,
        open: price,
        close: price,
        buyVolume: 0,
        sellVolume: 0,
        delta: 0,
        cumulativeDelta: 0,
        buyValue: 0,
        sellValue: 0,
        valueDelta: 0,
        cumulativeValueDelta: 0,
        vwap: 0,
        trades: 0,
        priceChange: null,
        divergence: null,
        footprint: [],
      };
      bars.set(start, bar);
      levels.set(start, new Map());
    }
    bar.close = price;
    bar.trades++;
    const signedSize = t.side === "B" ? size : -size;
    const signedValue = t.side === "B" ? value : -value;
    if (t.side === "B") {
      bar.buyVolume += size;
      bar.buyValue += value;
    } else {
      bar.sellVolume += size;
      bar.sellValue += value;
    }
    bar.delta += signedSize;
    bar.valueDelta += signedValue;
    cumulativeDelta += signedSize;
    cumulativeValueDelta += signedValue;
    bar.cumulativeDelta = cumulativeDelta;
    bar.cumulativeValueDelta = cumulativeValueDelta;

    const row = levels.get(start)!;
    let level = row.get(bucket);
    if (!level) {
      level = { price: bucket, buyVolume: 0, sellVolume: 0, delta: 0 };
      row.set(bucket, level);
    }
    if (t.side === "B") level.buyVolume += size;
    else level.sellVolume += size;
    level.delta += signedSize;

    if (value >= largeTradeValue) {
      largeTradeCount++;
      largeTrades.push({ ...t, value });
    }
  }

  for (const bar of bars.values()) {
    bar.vwap =
      (bar.buyValue + bar.sellValue) / (bar.buyVolume + bar.sellVolume);
    const reference = previousClose ?? bar.open;
    bar.priceChange = ((bar.close - reference) / reference) * 10000;
    if (bar.close > reference && bar.delta < 0) {
      bar.divergence = "price up, selling delta";
    } else if (bar.close < reference && bar.delta > 0) {
      bar.divergence = "price down, buying delta";
    }
    previousClose = bar.close;
    bar.footprint = [...levels.get(bar.start)!.values()].sort(
      (a, b) => b.price - a.price,
    );
  }

  const result = [...bars.values()];
  const buyVolume = result.reduce((sum, b) => sum + b.buyVolume, 0);
  const sellVolume = result.reduce((sum, b) => sum + b.sellVolume, 0);
  const buyValue = result.reduce((sum, b) => sum + b.buyValue, 0);
  const sellValue = result.reduce((sum, b) => sum + b.sellValue, 0);
  return {
    market: market.name,
    coin: market.coin,
    intervalSeconds,
    priceStep,
    firstTrade: data[0]?.time ?? null,
    lastTrade: data[data.length - 1]?.time ?? null,
    trades: data.length,
    buyVolume,
    sellVolume,
    buyValue,
    sellValue,
    cumulativeDelta,
    cumulativeValueDelta,
    deltaRatio:
      buyVolume + sellVolume > 0
        ? cumulativeDelta / (buyVolume + sellVolume)
        : null,
    largeTradeCount,
    largeTrades: largeTrades
      .sort((a, b) => b.value - a.value || b.time - a.time)
      .slice(0, 20),
    bars: result,
  };
}

export type MarketFlow = ReturnType<typeof analyseOrderFlow>;

export function flowCsv(reports: readonly MarketFlow[]): string {
  const lines: (string | number | null)[][] = [
    [
      "market",
      "start_utc",
      "open",
      "close",
      "buy_volume",
      "sell_volume",
      "delta",
      "cumulative_delta",
      "buy_value",
      "sell_value",
      "value_delta",
      "cumulative_value_delta",
      "vwap",
      "trades",
      "divergence",
    ],
  ];
  for (const r of reports) {
    for (const b of r.bars) {
      lines.push([
        r.market,
        new Date(b.start).toISOString(),
        b.open,
        b.close,
        b.buyVolume,
        b.sellVolume,
        b.delta,
        b.cumulativeDelta,
        b.buyValue,
        b.sellValue,
        b.valueDelta,
        b.cumulativeValueDelta,
        b.vwap,
        b.trades,
        b.divergence,
      ]);
    }
  }
  return (
    lines
      .map((row) =>
        row
          .map((cell) => {
            let text = cell === null ? "" : String(cell);
            if (typeof cell === "string" && /^[=+\-@\t\r\n]/.test(text)) {
              text = "'" + text;
            }
            return '"' + text.replaceAll('"', '""') + '"';
          })
          .join(","),
      )
      .join("\n") + "\n"
  );
}

export function parseDataset(text: string): Dataset {
  const value: unknown = JSON.parse(text);
  if (
    !record(value) ||
    value.version !== 1 ||
    (value.network !== "mainnet" && value.network !== "testnet") ||
    !Array.isArray(value.markets) ||
    value.markets.length < 1 ||
    value.markets.length > 10 ||
    !Array.isArray(value.trades) ||
    value.trades.length > MAX_TRADES
  ) {
    throw new Error("Invalid Hyperliquid order flow dataset.");
  }
  const markets: Market[] = value.markets.map((m: unknown) => {
    if (
      !record(m) ||
      typeof m.name !== "string" ||
      !m.name ||
      typeof m.coin !== "string" ||
      !m.coin
    ) {
      throw new Error("Invalid market in dataset.");
    }
    return { name: m.name, coin: m.coin };
  });
  const coins = new Set(markets.map((m) => m.coin));
  if (coins.size !== markets.length) {
    throw new Error("Dataset contains duplicate markets.");
  }
  const trades: Trade[] = value.trades.map((t: unknown) => {
    if (!isTrade(t) || !coins.has(t.coin)) {
      throw new Error("Invalid trade in dataset.");
    }
    return t;
  });
  return { version: 1, network: value.network, markets, trades };
}

export async function resolveMarkets(
  rest: Pick<RestClient, "getSpotAssetContexts">,
  names: readonly string[],
): Promise<Market[]> {
  const markets: Market[] = [];
  const spot = names.some((n) => n.includes("/"))
    ? (await rest.getSpotAssetContexts())[0]
    : undefined;
  for (const name of names) {
    let coin = name;
    if (name.includes("/")) {
      const parts = name.split("/");
      if (parts.length !== 2 || !spot) {
        throw new Error("Invalid Hyperliquid Spot pair: " + name);
      }
      const pair = spot.universe.find((p) => {
        const base = spot.tokens.find((t) => t.index === p.tokens[0]);
        const quote = spot.tokens.find((t) => t.index === p.tokens[1]);
        return base?.name === parts[0] && quote?.name === parts[1];
      });
      if (!pair) throw new Error("Unknown Hyperliquid Spot pair: " + name);
      coin = pair.name;
    }
    if (markets.some((m) => m.coin === coin)) {
      throw new Error("Duplicate market: " + name);
    }
    markets.push({ name, coin });
  }
  return markets;
}

function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function format(value: number): string {
  return value.toLocaleString("en-GB", { maximumFractionDigits: 4 });
}

export function renderDashboard(
  reports: readonly MarketFlow[],
  network: string,
  status: string,
): string {
  const sections = reports
    .map((r) => {
      const rows = r.bars
        .slice(-30)
        .reverse()
        .map(
          (b) =>
            "<tr><td>" +
            escapeHtml(new Date(b.start).toISOString()) +
            "</td><td>" +
            format(b.close) +
            "</td><td>" +
            format(b.buyVolume) +
            "</td><td>" +
            format(b.sellVolume) +
            "</td><td>" +
            format(b.delta) +
            "</td><td>" +
            format(b.cumulativeDelta) +
            "</td><td>" +
            format(b.vwap) +
            "</td><td>" +
            escapeHtml(b.divergence ?? "") +
            "</td></tr>",
        )
        .join("");
      const latest = r.bars[r.bars.length - 1];
      const footprint = latest
        ? latest.footprint
            .map(
              (l) =>
                "<tr><td>" +
                format(l.price) +
                "</td><td>" +
                format(l.sellVolume) +
                "</td><td>" +
                format(l.buyVolume) +
                "</td><td>" +
                format(l.delta) +
                "</td></tr>",
            )
            .join("")
        : "";
      return (
        "<section><h2>" +
        escapeHtml(r.market) +
        "</h2><p>" +
        r.trades +
        " trades; cumulative delta " +
        format(r.cumulativeDelta) +
        "; cumulative value delta " +
        format(r.cumulativeValueDelta) +
        "; price step " +
        format(r.priceStep) +
        "</p><table><thead><tr><th>Start (UTC)</th><th>Close</th><th>Buy volume</th><th>Sell volume</th><th>Delta</th><th>Cumulative delta</th><th>VWAP</th><th>Price and delta difference</th></tr></thead><tbody>" +
        rows +
        "</tbody></table><h3>Latest footprint</h3><table><thead><tr><th>Price from</th><th>Sell volume</th><th>Buy volume</th><th>Delta</th></tr></thead><tbody>" +
        footprint +
        "</tbody></table></section>"
      );
    })
    .join("");
  return (
    '<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="5"><title>Hyperliquid order flow</title><style>body{font-family:system-ui,sans-serif;margin:2rem;color:#222}table{border-collapse:collapse;display:block;overflow:auto}th,td{border:1px solid #ddd;padding:.4rem;text-align:right}section{margin:2rem 0}</style></head><body><h1>Hyperliquid order flow</h1><p>' +
    escapeHtml(network) +
    " | " +
    escapeHtml(status) +
    ' | <a href="/api/order-flow">JSON</a> | <a href="/api/order-flow.csv">CSV</a></p>' +
    sections +
    "</body></html>"
  );
}

function numberOption(
  value: string,
  label: string,
  min: number,
  max: number,
  integer = false,
): number {
  const n = Number(value);
  if (
    value.trim() === "" ||
    !Number.isFinite(n) ||
    n < min ||
    n > max ||
    (integer && !Number.isInteger(n))
  ) {
    throw new Error(
      "--" +
        label +
        " must be " +
        (integer ? "an integer " : "") +
        "from " +
        min +
        " to " +
        max +
        ".",
    );
  }
  return n;
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      markets: { type: "string" },
      interval: { type: "string", default: "60" },
      step: { type: "string" },
      large: { type: "string", default: "10000" },
      seconds: { type: "string" },
      port: { type: "string", default: "8798" },
      out: { type: "string" },
      input: { type: "string" },
      format: { type: "string", default: "json" },
      testnet: { type: "boolean", default: false },
      offline: { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
  });
  if (values.help || positionals.length === 0) {
    console.log(
      "Usage: node hyperliquid-order-flow-api.ts <snapshot|stream|analyse|serve> [options]\n" +
        "--markets BTC,ETH --interval 60 --step 10 --large 10000 --seconds 60\n" +
        "--out flow.json | --input flow.json --format json|csv --testnet\n" +
        "--port 8798 --offline",
    );
    return;
  }
  const command = positionals[0];
  if (
    positionals.length !== 1 ||
    !["snapshot", "stream", "analyse", "serve"].includes(command ?? "")
  ) {
    throw new Error("Use snapshot, stream, analyse or serve.");
  }
  if (values.format !== "json" && values.format !== "csv") {
    throw new Error("--format must be json or csv.");
  }
  const interval = numberOption(values.interval, "interval", 1, 86400, true);
  const step =
    values.step === undefined
      ? undefined
      : numberOption(values.step, "step", 0.00000001, 1000000000);
  const large = numberOption(values.large, "large", 0, 1000000000000);
  const port = numberOption(values.port, "port", 0, 65535, true);
  const seconds =
    values.seconds === undefined
      ? command === "serve"
        ? 0
        : 60
      : numberOption(values.seconds, "seconds", 1, 86400, true);
  if (command === "analyse" && !values.input) {
    throw new Error("analyse requires --input.");
  }
  if (values.input && command !== "analyse" && command !== "serve") {
    throw new Error("--input is available for analyse and serve.");
  }
  if (values.offline && (command !== "serve" || !values.input)) {
    throw new Error("--offline requires serve --input.");
  }
  if (command === "analyse" && values.out) {
    throw new Error("Use shell redirection to save the output of analyse.");
  }

  const testnet = values.testnet;
  const rest = new RestClient({ testnet });
  let markets: Market[];
  let loaded: Dataset | undefined;
  if (values.input) {
    loaded = parseDataset(await readFile(values.input, "utf8"));
    markets = loaded.markets;
    if (values.markets) {
      throw new Error("A dataset supplies its own markets; omit --markets.");
    }
    if (
      !values.offline &&
      loaded.network !== (testnet ? "testnet" : "mainnet")
    ) {
      throw new Error(
        "The dataset network does not match the selected network.",
      );
    }
  } else {
    const names = (values.markets ?? "BTC").split(",").map((s) => s.trim());
    if (names.length > 10 || names.some((n) => !n)) {
      throw new Error("Specify between 1 and 10 comma-separated markets.");
    }
    markets = await resolveMarkets(rest, names);
  }

  const network = loaded?.network ?? (testnet ? "testnet" : "mainnet");
  const store = new OrderFlowStore(markets);
  const dataset = (): Dataset => ({
    version: 1,
    network,
    markets,
    trades: store.list(),
  });
  let cachedVersion = -1;
  let version = 0;
  let cached: MarketFlow[] = [];
  const reports = (): MarketFlow[] => {
    if (cachedVersion !== version) {
      const data = store.list();
      cached = markets.map((m) =>
        analyseOrderFlow(data, m, interval, step, large),
      );
      cachedVersion = version;
    }
    return cached;
  };
  const add = (trade: Trade): void => {
    if (store.add(trade)) version++;
  };

  const output = values.out ? await open(values.out, "wx") : undefined;
  let ws: WebsocketClient | undefined;
  let server: ReturnType<typeof createServer> | undefined;
  let status = "initialising";
  try {
    if (loaded) {
      for (const t of loaded.trades) add(t);
    } else {
      for (const m of markets) {
        for (const t of await rest.getRecentTrades({ coin: m.coin })) add(t);
      }
    }
    reports();

    if (command === "snapshot" || command === "analyse") {
      status = "complete";
    } else {
      await new Promise<void>((resolve, reject) => {
        let finished = false;
        let timer: NodeJS.Timeout | undefined;
        let progress: NodeJS.Timeout | undefined;
        const stop = (): void => {
          if (finished) return;
          finished = true;
          clearTimeout(timer);
          clearInterval(progress);
          process.removeListener("SIGINT", stop);
          process.removeListener("SIGTERM", stop);
          resolve();
        };
        const fail = (error: unknown): void => {
          if (finished) return;
          finished = true;
          clearTimeout(timer);
          clearInterval(progress);
          process.removeListener("SIGINT", stop);
          process.removeListener("SIGTERM", stop);
          reject(error);
        };
        process.once("SIGINT", stop);
        process.once("SIGTERM", stop);
        status = values.offline ? "offline" : "connecting";

        if (!values.offline) {
          ws = new WebsocketClient(
            { testnet },
            { trace() {}, info() {}, error() {} },
          );
          ws.on("exception", () => {
            status = "WebSocket error; check connection";
            console.error("Hyperliquid WebSocket error");
          });
          ws.on("reconnected", () => {
            status = "reconnected; check for gaps in trade data";
            console.error(
              "Hyperliquid WebSocket reconnected. The dataset may contain a gap.",
            );
          });
          ws.on("message", (event) => {
            if (finished) return;
            if (event.channel !== "trades") return;
            try {
              if (!Array.isArray(event.data)) {
                throw new Error("Invalid Hyperliquid trade message.");
              }
              for (const t of event.data) add(t);
              if (status === "connecting") status = "live";
              if (store.dropped > 0) {
                status = "trade limit reached";
                console.error("Trade limit reached; stopping.");
                stop();
              }
            } catch (error) {
              fail(error);
            }
          });
          const subscriptions: WebsocketSubscription[] = markets.map((m) => ({
            type: "trades",
            coin: m.coin,
          }));
          void ws.subscribe(subscriptions).catch(fail);
        }

        if (command === "serve") {
          const send = (
            res: ServerResponse,
            code: number,
            type: string,
            body: string,
          ): void => {
            res.writeHead(code, {
              "Content-Type": type,
              "Cache-Control": "no-store",
              "X-Content-Type-Options": "nosniff",
            });
            res.end(body);
          };
          server = createServer((req, res) => {
            if (req.method !== "GET") {
              send(res, 405, "text/plain; charset=utf-8", "Method not allowed");
              return;
            }
            try {
              const url = new URL(req.url ?? "/", "http://127.0.0.1");
              const requested = url.searchParams.get("market");
              let data = reports();
              if (requested !== null) {
                data = data.filter(
                  (r) => r.market === requested || r.coin === requested,
                );
                if (data.length === 0) {
                  send(
                    res,
                    404,
                    "application/json",
                    '{"error":"Unknown market"}',
                  );
                  return;
                }
              }
              if (url.pathname === "/") {
                send(
                  res,
                  200,
                  "text/html; charset=utf-8",
                  renderDashboard(data, network, status),
                );
              } else if (url.pathname === "/api/order-flow") {
                send(
                  res,
                  200,
                  "application/json",
                  JSON.stringify({
                    network,
                    status,
                    duplicates: store.duplicates,
                    dropped: store.dropped,
                    markets: data,
                  }),
                );
              } else if (url.pathname === "/api/order-flow.csv") {
                send(res, 200, "text/csv; charset=utf-8", flowCsv(data));
              } else {
                send(res, 404, "text/plain; charset=utf-8", "Not found");
              }
            } catch (error) {
              console.error(
                error instanceof Error ? error.message : String(error),
              );
              send(
                res,
                500,
                "text/plain; charset=utf-8",
                "Unable to analyse data",
              );
            }
          });
          server.on("error", fail);
          server.listen(port, "127.0.0.1", () => {
            const address = server?.address();
            if (address && typeof address !== "string") {
              console.error(
                "Hyperliquid order flow: http://127.0.0.1:" + address.port,
              );
            }
          });
        }

        if (command === "stream") {
          progress = setInterval(() => {
            console.error(
              reports()
                .map(
                  (r) =>
                    r.market +
                    ": " +
                    r.trades +
                    " trades, delta " +
                    format(r.cumulativeDelta),
                )
                .join(" | "),
            );
          }, 5000);
        }
        if (seconds > 0) timer = setTimeout(stop, seconds * 1000);
        if (store.dropped > 0) stop();
      });
    }
  } finally {
    ws?.closeAll();
    if (server) {
      const active = server;
      await new Promise<void>((resolve) => {
        active.close(() => resolve());
        active.closeAllConnections();
      });
    }
    if (output) {
      try {
        await output.writeFile(
          JSON.stringify(dataset(), null, 2) + "\n",
          "utf8",
        );
      } finally {
        await output.close();
      }
    }
  }

  if (store.dropped > 0) {
    console.error(
      "The dataset reached its limit of " +
        MAX_TRADES +
        " trades. Additional trades were not stored.",
    );
  }
  if (command !== "serve") {
    const data = reports();
    if (values.format === "csv") process.stdout.write(flowCsv(data));
    else console.log(JSON.stringify({ network, markets: data }, null, 2));
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
