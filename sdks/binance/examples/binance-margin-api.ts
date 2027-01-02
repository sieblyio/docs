import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { MainClient, type NewSpotOrderParams, type SideEffects } from "binance";

type Cell = string | number | boolean | null;
type Row = Record<string, Cell>;

const DAY = 86_400_000;
const { values: v, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    symbol: { type: "string" },
    quote: { type: "string" },
    asset: { type: "string" },
    mode: { type: "string" },
    amount: { type: "string" },
    price: { type: "string" },
    quantity: { type: "string" },
    side: { type: "string" },
    borrow: { type: "string" },
    order: { type: "string" },
    days: { type: "string" },
    pages: { type: "string" },
    limit: { type: "string" },
    samples: { type: "string" },
    every: { type: "string" },
    alert: { type: "string" },
    format: { type: "string" },
    out: { type: "string" },
    port: { type: "string" },
    execute: { type: "boolean" },
    help: { type: "boolean", short: "h" },
  },
});

const errorText = (e: unknown): string => {
  if (e instanceof Error) return e.message;
  if (typeof e === "object" && e !== null) {
    const message = "message" in e ? e.message : undefined;
    const code = "code" in e ? e.code : undefined;
    if (typeof message === "string")
      return message + (code !== undefined ? " (" + String(code) + ")" : "");
    try {
      return JSON.stringify(e);
    } catch {
      return String(e);
    }
  }
  return String(e);
};
const iso = (n: number): string => new Date(n).toISOString();

function required(value: string | undefined, name: string): string {
  if (value === undefined || value.trim() === "")
    throw new Error("Missing " + name + ".");
  return value.trim();
}

function int(
  value: string | undefined,
  name: string,
  fallback: number,
  min = 1,
  max = 1000,
): number {
  const n = value === undefined ? fallback : Number(value);
  if (!Number.isSafeInteger(n) || n < min || n > max)
    throw new Error(
      "--" + name + " must be an integer between " + min + " and " + max + ".",
    );
  return n;
}

function positive(value: string | undefined, name: string): number {
  const text = required(value, "--" + name);
  const n = Number(text);
  if (!/^\d+(\.\d+)?$/.test(text) || !Number.isFinite(n) || n <= 0)
    throw new Error("--" + name + " must be a positive decimal number.");
  return n;
}

const symbol = (v.symbol ?? "BTCUSDT").toUpperCase();
const mode = v.mode ?? "cross";

export class BinanceMargin {
  private authenticated: MainClient | undefined;

  get privateClient(): MainClient {
    if (!this.authenticated) {
      const api_key = process.env.BINANCE_API_KEY;
      const api_secret = process.env.BINANCE_API_SECRET;
      if (!api_key || !api_secret)
        throw new Error("Set BINANCE_API_KEY and BINANCE_API_SECRET.");
      this.authenticated = new MainClient(
        { api_key, api_secret },
        { timeout: 15_000 },
      );
    }
    return this.authenticated;
  }
}
const margin = new BinanceMargin();

async function pairs(): Promise<Row[]> {
  const quote = (v.quote ?? "USDT").toUpperCase();
  const data = await margin.privateClient.getAllCrossMarginPairs();
  const selected = data
    .filter((p) =>
      v.symbol ? p.symbol === symbol : quote === "ALL" || p.quote === quote,
    )
    .sort((a, b) => a.symbol.localeCompare(b.symbol));
  return selected.slice(0, int(v.limit, "limit", 100)).map((p) => ({
    symbol: p.symbol,
    base: p.base,
    quote: p.quote,
    marginTrade: p.isMarginTrade,
    buyAllowed: p.isBuyAllowed,
    sellAllowed: p.isSellAllowed,
  }));
}

async function assets(): Promise<Row[]> {
  const data = await margin.privateClient.getAllMarginAssets();
  return data
    .filter((a) => !v.asset || a.assetName === v.asset.toUpperCase())
    .slice(0, int(v.limit, "limit", 100))
    .map((a) => ({
      asset: a.assetName,
      name: a.assetFullName,
      borrowable: a.isBorrowable,
      collateral: a.isMortgageable,
      minimumBorrow: String(a.userMinBorrow),
      minimumRepay: String(a.userMinRepay),
      delistTime: a.delistTime ? iso(a.delistTime) : null,
    }));
}

async function index(): Promise<Row[]> {
  const symbols = (v.symbol ?? "BTCUSDT,ETHUSDT")
    .split(",")
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);
  return Promise.all(
    symbols.map(async (s) => {
      const r = await margin.privateClient.queryMarginPriceIndex({ symbol: s });
      return {
        symbol: r.symbol,
        indexPrice: String(r.price),
        time: iso(r.calcTime),
      };
    }),
  );
}

async function account(): Promise<Row[]> {
  const c = margin.privateClient;
  if (mode === "cross") {
    const a = await c.queryCrossMarginAccountDetails();
    const rows: Row[] = [
      {
        account: "cross",
        symbol: null,
        asset: "TOTAL",
        free: null,
        locked: null,
        borrowed: null,
        interest: null,
        netAsset: String(a.totalNetAssetOfBtc),
        marginLevel: String(a.marginLevel),
        liquidationPrice: null,
        note: "Total net assets in BTC",
      },
    ];
    for (const b of a.userAssets) {
      if (
        [b.free, b.locked, b.borrowed, b.interest].every((n) => Number(n) === 0)
      )
        continue;
      rows.push({
        account: "cross",
        symbol: null,
        asset: b.asset,
        free: String(b.free),
        locked: String(b.locked),
        borrowed: String(b.borrowed),
        interest: String(b.interest),
        netAsset: String(b.netAsset),
        marginLevel: null,
        liquidationPrice: null,
        note: null,
      });
    }
    return rows;
  }
  const a = await c.getIsolatedMarginAccountInfo(
    v.symbol ? { symbols: symbol.split(",").join(",") } : undefined,
  );
  const rows: Row[] = [];
  for (const p of a.assets) {
    if (!p.isolatedCreated) continue;
    for (const b of [p.baseAsset, p.quoteAsset]) {
      rows.push({
        account: "isolated",
        symbol: p.symbol,
        asset: b.asset,
        free: String(b.free),
        locked: String(b.locked),
        borrowed: String(b.borrowed),
        interest: String(b.interest),
        netAsset: String(b.netAsset),
        marginLevel: String(p.marginLevel),
        liquidationPrice: String(p.liquidatePrice),
        note: String(p.marginLevelStatus),
      });
    }
  }
  return rows;
}

async function limits(): Promise<Row[]> {
  const c = margin.privateClient;
  const assets = (v.asset ?? "BTC,USDT")
    .split(",")
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);
  const rows: Row[] = [];
  for (const asset of assets) {
    const r = await c.queryMaxBorrow({
      asset,
      ...(mode === "isolated" ? { isolatedSymbol: symbol } : {}),
    });
    rows.push({
      mode,
      symbol: mode === "isolated" ? symbol : null,
      asset,
      availableToBorrow: String(r.amount),
      borrowLimit: String(r.borrowLimit),
    });
  }
  return rows;
}

async function rates(): Promise<Row[]> {
  const days = int(v.days, "days", 30, 1, 30);
  const asset = (v.asset ?? "USDT").toUpperCase();
  const endTime = Date.now();
  const data = await margin.privateClient.getMarginInterestRateHistory({
    asset,
    startTime: endTime - days * DAY,
    endTime,
  });
  return data
    .sort((a, b) => b.timestamp - a.timestamp)
    .map((r) => ({
      time: iso(r.timestamp),
      asset: r.asset,
      vipLevel: r.vipLevel,
      dailyInterestRate: r.dailyInterestRate,
      simpleAnnualPercent: Number(
        (Number(r.dailyInterestRate) * 365 * 100).toFixed(6),
      ),
    }));
}

async function tiers(): Promise<Row[]> {
  const data = await margin.privateClient.getIsolatedMarginTierData({ symbol });
  return data.map((t) => ({
    symbol: t.symbol,
    tier: t.tier,
    effectiveMultiple: t.effectiveMultiple,
    initialRiskRatio: t.initialRiskRatio,
    liquidationRiskRatio: t.liquidationRiskRatio,
    baseAssetMaxBorrowable: t.baseAssetMaxBorrowable,
    quoteAssetMaxBorrowable: t.quoteAssetMaxBorrowable,
  }));
}

async function paged(
  load: (
    current: number,
    window: { startTime: number; endTime: number },
  ) => Promise<{ rows: Row[]; count: number; total: number }>,
): Promise<Row[]> {
  const days = int(v.days, "days", 7, 1, 365);
  const pages = int(v.pages, "pages", 10, 1, 100);
  const end = Date.now();
  const start = end - days * DAY;
  const result: Row[] = [];
  for (let from = start; from <= end; from += 7 * DAY) {
    const window = {
      startTime: from,
      endTime: Math.min(end, from + 7 * DAY - 1),
    };
    let loaded = 0;
    for (let current = 1; current <= pages; current++) {
      const r = await load(current, window);
      result.push(...r.rows);
      loaded += r.count;
      if (r.count === 0 || loaded >= r.total) break;
      if (current === pages) {
        console.error(
          "Page limit reached; increase --pages or shorten --days.",
        );
        process.exitCode = 1;
      }
    }
  }
  return result;
}

async function history(command: string): Promise<Row[]> {
  const c = margin.privateClient;
  const isolated = mode === "isolated" ? { isolatedSymbol: symbol } : {};
  if (command === "interest")
    return paged(async (current, window) => {
      const r = await c.getMarginInterestHistory({
        ...window,
        ...isolated,
        ...(v.asset ? { asset: v.asset.toUpperCase() } : {}),
        current,
        size: 100,
      });
      return {
        count: r.rows.length,
        total: r.total,
        rows: r.rows.map((i) => ({
          id: i.txId,
          time: iso(i.interestAccuredTime),
          asset: i.asset,
          isolatedSymbol: i.isolatedSymbol ?? null,
          principal: i.principal,
          interest: i.interest,
          interestRate: i.interestRate,
          type: i.type,
        })),
      };
    });
  if (command === "liquidations")
    return paged(async (current, window) => {
      const r = await c.getMarginForceLiquidationRecord({
        ...window,
        ...isolated,
        current,
        size: 100,
      });
      return {
        count: r.rows.length,
        total: r.total,
        rows: r.rows.map((l) => ({
          orderId: l.orderId,
          time: iso(l.updatedTime),
          symbol: l.symbol,
          isolated: l.isIsolated,
          side: l.side,
          quantity: l.qty,
          executedQuantity: l.executedQty,
          averagePrice: l.avgPrice,
        })),
      };
    });

  const rows: Row[] = [];
  for (const type of ["BORROW", "REPAY"] as const) {
    rows.push(
      ...(await paged(async (current, window) => {
        const r = await c.getMarginAccountBorrowRepayRecords({
          ...window,
          ...isolated,
          ...(v.asset ? { asset: v.asset.toUpperCase() } : {}),
          type,
          current,
          size: 100,
        });
        return {
          count: r.rows.length,
          total: r.total,
          rows: r.rows.map((l) => ({
            id: l.txId,
            time: iso(l.timestamp),
            type,
            asset: l.asset,
            isolatedSymbol: l.isolatedSymbol ?? null,
            principal: String(l.principal),
            status: String(l.status),
          })),
        };
      })),
    );
  }
  return rows.sort((a, b) => String(b.time).localeCompare(String(a.time)));
}

async function orders(): Promise<Row[]> {
  const data = await margin.privateClient.queryMarginAccountOpenOrders({
    symbol,
    isIsolated: mode === "isolated" ? "TRUE" : "FALSE",
  });
  return data.map((o) => ({
    orderId: o.orderId,
    clientOrderId: o.clientOrderId,
    symbol: o.symbol,
    side: o.side,
    type: o.type,
    price: String(o.price),
    quantity: String(o.origQty),
    executedQuantity: String(o.executedQty),
    status: o.status,
    time: iso(o.time),
  }));
}

async function write(command: string): Promise<Row[]> {
  const c = margin;
  const isolated = mode === "isolated" ? "TRUE" : "FALSE";
  if (command === "borrow" || command === "repay") {
    const asset = required(v.asset, "--asset").toUpperCase();
    const amount = positive(v.amount, "amount");
    const params = {
      asset,
      amount,
      type: command === "borrow" ? ("BORROW" as const) : ("REPAY" as const),
      isIsolated: isolated as "TRUE" | "FALSE",
      symbol,
    };
    if (!v.execute) return [{ preview: true, ...params }];
    const result = await c.privateClient.submitMarginAccountBorrowRepay(params);
    return [{ preview: false, ...params, transactionId: result.tranId }];
  }
  if (command === "order") {
    const side = (v.side ?? "").toUpperCase();
    if (side !== "BUY" && side !== "SELL")
      throw new Error("--side must be buy or sell.");
    positive(v.price, "price");
    positive(v.quantity, "quantity");
    const effects: Record<string, SideEffects> = {
      none: "NO_SIDE_EFFECT",
      auto: "MARGIN_BUY",
      repay: "AUTO_REPAY",
    };
    const effect = effects[v.borrow ?? "none"];
    if (!effect) throw new Error("--borrow must be none, auto or repay.");
    const order: NewSpotOrderParams<"LIMIT", "ACK"> = {
      symbol,
      side,
      type: "LIMIT",
      timeInForce: "GTC",
      price: required(v.price, "--price"),
      quantity: required(v.quantity, "--quantity"),
      isIsolated: isolated,
      sideEffectType: effect,
      newClientOrderId: randomUUID(),
    };
    if (!v.execute) {
      return [
        {
          preview: true,
          symbol,
          side,
          mode,
          price: required(v.price, "--price"),
          quantity: required(v.quantity, "--quantity"),
          sideEffectType: effect,
        },
      ];
    }
    console.error("Client order ID: " + order.newClientOrderId);
    const result = await c.privateClient.marginAccountNewOrder<"LIMIT", "ACK">({
      ...order,
      newOrderRespType: "ACK",
    });
    console.log(JSON.stringify(result, null, 2));
    return [];
  }
  if (command === "cancel") {
    const orderId = required(v.order, "--order");
    const open = await orders();
    if (!open.some((o) => String(o.orderId) === orderId))
      throw new Error("No matching open " + mode + " margin order.");
    if (mode === "isolated")
      throw new Error(
        "This cancel command supports cross margin orders only. Use cancel-isolated to cancel all open isolated orders for the symbol.",
      );
    if (!v.execute) return [{ preview: true, symbol, orderId }];
    const r = await c.privateClient.marginAccountCancelOrder({
      symbol,
      orderId,
    });
    return [
      {
        preview: false,
        symbol: r.symbol,
        orderId: r.orderId,
        status: String(r.status),
      },
    ];
  }
  if (command === "cancel-isolated") {
    const selected = await c.privateClient.queryMarginAccountOpenOrders({
      symbol,
      isIsolated: "TRUE",
    });
    if (!selected.length) return [];
    if (!v.execute)
      return selected.map((o) => ({
        preview: true,
        cancel: true,
        symbol,
        orderId: o.orderId,
      }));
    const cancelled = await c.privateClient.marginAccountCancelOpenOrders({
      symbol,
      isIsolated: "TRUE",
    });
    return cancelled.map((o) => ({
      preview: false,
      symbol: o.symbol,
      orderId: o.orderId,
      status: String(o.status),
    }));
  }
  throw new Error("Unknown command: " + command);
}

function csvCell(value: Cell | undefined): string {
  let text = value === null || value === undefined ? "" : String(value);
  if (typeof value === "string" && /^[=+@\-\t\r]/.test(text)) text = "'" + text;
  return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}

export function render(rows: Row[], format: string): string {
  if (format === "json") return JSON.stringify(rows, null, 2) + "\n";
  if (format !== "csv" && format !== "table")
    throw new Error("Format must be table, json or csv.");
  if (!rows.length) return format === "table" ? "No results.\n" : "";
  const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  if (format === "csv")
    return (
      [columns, ...rows.map((r) => columns.map((c) => r[c]))]
        .map((r) => r.map(csvCell).join(","))
        .join("\n") + "\n"
    );
  const table = [
    columns,
    ...rows.map((r) => columns.map((c) => String(r[c] ?? ""))),
  ];
  const widths = columns.map((_, i) =>
    Math.max(...table.map((r) => (r[i] ?? "").length)),
  );
  return (
    table
      .map((r) =>
        r
          .map((c, i) => c.padEnd(widths[i] ?? 0))
          .join("  ")
          .trimEnd(),
      )
      .join("\n") + "\n"
  );
}

async function read(command: string): Promise<Row[]> {
  switch (command) {
    case "pairs":
      return pairs();
    case "assets":
      return assets();
    case "index":
      return index();
    case "account":
      return account();
    case "limits":
      return limits();
    case "rates":
      return rates();
    case "tiers":
      return tiers();
    case "orders":
      return orders();
    case "interest":
    case "loans":
    case "liquidations":
      return history(command);
    default:
      throw new Error("Unknown command: " + command);
  }
}

function escapeHtml(value: Cell | undefined): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

async function main(): Promise<void> {
  const command = positionals[0] ?? "pairs";
  if (v.help) {
    console.log(
      "Usage: node binance-margin-api.mts <pairs|assets|index|account|limits|rates|tiers|orders|interest|loans|liquidations|watch|serve|borrow|repay|order|cancel|cancel-isolated> [options]",
    );
    return;
  }
  if (mode !== "cross" && mode !== "isolated")
    throw new Error("--mode must be cross or isolated.");

  if (command === "watch") {
    const samples = int(v.samples, "samples", 10);
    const every = int(v.every, "every", 30, 10, 86400);
    const threshold = v.alert === undefined ? null : positive(v.alert, "alert");
    for (let i = 0; i < samples; i++) {
      const rows = await account();
      const levels = new Map<string, string>();
      for (const r of rows) {
        if (r.marginLevel !== null)
          levels.set(String(r.symbol ?? "cross"), String(r.marginLevel));
      }
      for (const [name, level] of levels) {
        console.log(
          JSON.stringify({
            time: iso(Date.now()),
            account: name,
            marginLevel: Number(level),
            alert: threshold !== null && Number(level) < threshold,
          }),
        );
      }
      if (i < samples - 1) await sleep(every * 1000);
    }
    return;
  }

  if (command === "serve") {
    const port = int(v.port, "port", 3000, 1, 65535);
    const views = [
      "pairs",
      "assets",
      "index",
      ...(process.env.BINANCE_API_KEY && process.env.BINANCE_API_SECRET
        ? ["account", "limits", "orders", "interest", "loans", "liquidations"]
        : []),
    ];
    const cache = new Map<string, { at: number; data: Promise<Row[]> }>();
    const server = createServer(async (req, res) => {
      try {
        if (req.method !== "GET") {
          res.writeHead(405).end("Method not allowed");
          return;
        }
        if (
          req.headers.host !== "127.0.0.1:" + port &&
          req.headers.host !== "localhost:" + port
        ) {
          res.writeHead(403).end("Forbidden host");
          return;
        }
        const url = new URL(req.url ?? "/", "http://127.0.0.1:" + port);
        if (url.pathname !== "/" && url.pathname !== "/api/data") {
          res.writeHead(404).end("Not found");
          return;
        }
        const view = url.searchParams.get("view") ?? views[0] ?? "pairs";
        if (!views.includes(view)) {
          res.writeHead(400).end("Unknown view");
          return;
        }
        let entry = cache.get(view);
        if (!entry || Date.now() - entry.at > 30_000) {
          entry = { at: Date.now(), data: read(view) };
          cache.set(view, entry);
        }
        const rows = await entry.data;
        if (url.pathname === "/api/data") {
          const csv = url.searchParams.get("format") === "csv";
          res
            .writeHead(200, {
              "content-type": csv
                ? "text/csv; charset=utf-8"
                : "application/json",
              "cache-control": "no-store",
            })
            .end(csv ? render(rows, "csv") : JSON.stringify(rows));
          return;
        }
        const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))];
        const html =
          "<!doctype html><html lang='en-GB'><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'><title>Binance margin API</title><style>body{font:15px system-ui;margin:2rem}nav{display:flex;gap:1rem;flex-wrap:wrap}table{border-collapse:collapse}td,th{padding:.5rem;border-bottom:1px solid #ddd;text-align:left}main{overflow:auto}</style><h1>Binance margin API</h1><nav>" +
          views
            .map(
              (name) =>
                "<a href='/?view=" +
                encodeURIComponent(name) +
                "'>" +
                escapeHtml(name) +
                "</a>",
            )
            .join("") +
          "</nav><p><a href='/api/data?view=" +
          encodeURIComponent(view) +
          "&amp;format=csv'>Download CSV</a></p><main><table><thead><tr>" +
          columns.map((c) => "<th>" + escapeHtml(c) + "</th>").join("") +
          "</tr></thead><tbody>" +
          rows
            .map(
              (r) =>
                "<tr>" +
                columns
                  .map((c) => "<td>" + escapeHtml(r[c]) + "</td>")
                  .join("") +
                "</tr>",
            )
            .join("") +
          "</tbody></table></main></html>";
        res
          .writeHead(200, {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "no-store",
          })
          .end(html);
      } catch (e) {
        res
          .writeHead(502, { "content-type": "text/plain; charset=utf-8" })
          .end(errorText(e));
      }
    });
    server.listen(port, "127.0.0.1", () =>
      console.error("Dashboard: http://127.0.0.1:" + port),
    );
    return;
  }

  const writes = ["borrow", "repay", "order", "cancel", "cancel-isolated"];
  const rows = writes.includes(command)
    ? await write(command)
    : await read(command);
  if (command === "order" && v.execute) return;
  const format =
    v.format ??
    (v.out && extname(v.out) === ".csv"
      ? "csv"
      : v.out && extname(v.out) === ".json"
        ? "json"
        : "table");
  const output = render(rows, format);
  if (v.out) {
    await mkdir(dirname(v.out), { recursive: true });
    await writeFile(v.out, output, { mode: 0o600 });
  } else if (command !== "order" || !v.execute) {
    process.stdout.write(output);
  }
}

if (
  /^binance-margin-api\.(ts|mts|js|mjs)$/.test(
    (process.argv[1] ?? "").split(/[\\/]/).pop() ?? "",
  )
) {
  main().catch((error: unknown) => {
    console.error(errorText(error));
    process.exitCode = 1;
  });
}
