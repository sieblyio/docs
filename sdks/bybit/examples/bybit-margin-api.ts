import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
  RestClientV5,
  type ManualRepayWithoutConversionParamsV5,
  type OrderParamsV5,
} from "bybit-api";

type Cell = string | number | boolean | null;
type Row = Record<string, Cell>;

const DAY = 86_400_000;
const { values: v, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    symbol: { type: "string" },
    asset: { type: "string" },
    vip: { type: "string" },
    amount: { type: "string" },
    price: { type: "string" },
    quantity: { type: "string" },
    side: { type: "string" },
    leverage: { type: "string" },
    type: { type: "string" },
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
    testnet: { type: "boolean" },
    execute: { type: "boolean" },
    help: { type: "boolean", short: "h" },
  },
});

const iso = (n: number): string =>
  new Date(n < 100_000_000_000 ? n * 1000 : n).toISOString();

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
const assets = (v.asset ?? "USDT")
  .split(",")
  .map((s) => s.trim().toUpperCase())
  .filter(Boolean);

const publicClient = new RestClientV5(
  { testnet: v.testnet ?? false },
  { timeout: 15_000 },
);
let privateClient: RestClientV5 | undefined;
function authenticated(): RestClientV5 {
  if (!privateClient) {
    const key = process.env.BYBIT_API_KEY;
    const secret = process.env.BYBIT_API_SECRET;
    if (!key || !secret)
      throw new Error("Set BYBIT_API_KEY and BYBIT_API_SECRET.");
    privateClient = new RestClientV5(
      { key, secret, testnet: v.testnet ?? false },
      { timeout: 15_000 },
    );
  }
  return privateClient;
}

function unwrap<T>(r: { retCode: number; retMsg: string; result: T }): T {
  if (r.retCode !== 0)
    throw new Error("Bybit: " + r.retMsg + " (" + r.retCode + ")");
  return r.result;
}

const annual = (hourly: string | number): number =>
  Number((Number(hourly) * 24 * 365 * 100).toFixed(6));

async function rates(): Promise<Row[]> {
  const vipLevel = v.vip ?? "No VIP";
  const data = unwrap(
    await publicClient.getVIPMarginData({
      vipLevel,
      ...(assets.length === 1 && v.asset ? { currency: assets[0] } : {}),
    }),
  );
  return data.vipCoinList
    .flatMap((group) =>
      group.list
        .filter((c) => !v.asset || assets.includes(c.currency))
        .map((c) => ({
          vipLevel: group.vipLevel,
          currency: c.currency,
          borrowable: c.borrowable,
          hourlyBorrowRate: c.hourlyBorrowRate,
          simpleAnnualPercent: annual(c.hourlyBorrowRate),
          maxBorrowingAmount: c.maxBorrowingAmount,
          collateral: c.marginCollateral,
          collateralRatio: c.collateralRatio,
        })),
    )
    .slice(0, int(v.limit, "limit", 100));
}

async function account(): Promise<Row[]> {
  const c = authenticated();
  const [state, info, wallets] = await Promise.all([
    c.getSpotMarginState().then(unwrap),
    c.getAccountInfo().then(unwrap),
    c.getWalletBalance({ accountType: "UNIFIED" }).then(unwrap),
  ]);
  return wallets.list.map((w) => ({
    marginMode: String(info.marginMode),
    spotMarginEnabled: state.spotMarginMode === "1",
    spotLeverage: state.spotLeverage,
    effectiveLeverage: state.effectiveLeverage,
    totalEquity: w.totalEquity,
    totalMarginBalance: w.totalMarginBalance,
    totalAvailableBalance: w.totalAvailableBalance,
    initialMarginRate: w.accountIMRate,
    maintenanceMarginRate: w.accountMMRate,
    accountLtv: w.accountLTV,
  }));
}

async function collateral(): Promise<Row[]> {
  const c = authenticated();
  const requests =
    v.asset && assets.length === 1
      ? [await c.getCollateralInfo(assets[0])]
      : [await c.getCollateralInfo()];
  return requests
    .flatMap((r) => unwrap(r).list)
    .filter((c) =>
      v.asset
        ? assets.includes(c.currency)
        : c.collateralSwitch ||
          Number(c.borrowAmount) !== 0 ||
          Number(c.availableToBorrow) !== 0,
    )
    .slice(0, int(v.limit, "limit", 100))
    .map((c) => ({
      currency: c.currency,
      collateralEnabled: c.collateralSwitch,
      marginCollateral: c.marginCollateral,
      collateralRatio: c.collateralRatio,
      borrowable: c.borrowable,
      hourlyBorrowRate: c.hourlyBorrowRate,
      borrowed: c.borrowAmount,
      availableToBorrow: c.availableToBorrow,
      maxBorrowingAmount: c.maxBorrowingAmount,
      freeBorrowingLimit: c.freeBorrowingLimit,
    }));
}

async function limits(): Promise<Row[]> {
  const c = authenticated();
  const rows: Row[] = [];
  for (const currency of assets) {
    const [max, liability, currencyData] = await Promise.all([
      c.getMaxBorrowableAmount({ currency }).then(unwrap),
      c.getSpotMarginLiability({ currency }).then(unwrap),
      c.getSpotMarginCurrencyData({ currency }).then(unwrap),
    ]);
    const rules = currencyData.list.find((x) => x.currency === currency);
    rows.push({
      currency,
      maxLoan: max.maxLoan,
      totalBorrowAmount: liability.totalBorrowAmount,
      flexibleBorrowAmount: liability.flexibleBorrowAmount,
      fixedBorrowAmount: liability.fixedBorrowAmount,
      spotTotalBorrow: liability.spotTotalBorrow,
      derivativesBorrow: liability.derivativesBorrow,
      manualBorrowEnabled: rules?.flexibleManualBorrowable ?? false,
      minimumManualBorrow: rules?.minFlexibleManualBorrowQty ?? null,
    });
  }
  return rows;
}

function orderSide(): "Buy" | "Sell" {
  const side = (v.side ?? "buy").toLowerCase();
  if (side === "buy") return "Buy";
  if (side === "sell") return "Sell";
  throw new Error("--side must be buy or sell.");
}

async function history(): Promise<Row[]> {
  const c = authenticated();
  const days = int(v.days, "days", 7, 1, 180);
  const pages = int(v.pages, "pages", 10, 1, 100);
  const end = Date.now();
  const rows: Row[] = [];
  const seen = new Set<string>();
  for (let from = end - days * DAY; from <= end; from += 7 * DAY) {
    let cursor: string | undefined;
    for (let page = 0; page < pages; page++) {
      const r = unwrap(
        await c.getBorrowHistory({
          ...(v.asset ? { currency: required(assets[0], "--asset") } : {}),
          startTime: from,
          endTime: Math.min(end, from + 7 * DAY - 1),
          limit: 50,
          ...(cursor ? { cursor } : {}),
        }),
      );
      for (const h of r.list) {
        const key = JSON.stringify(h);
        if (seen.has(key)) continue;
        seen.add(key);
        rows.push({
          time: iso(Number(h.createdTime)),
          currency: h.currency,
          borrowAmount: h.borrowAmount,
          interest: h.borrowCost,
          hourlyBorrowRate: h.hourlyBorrowRate,
          interestBearingBorrowSize: h.InterestBearingBorrowSize,
          costExemption: h.costExemption,
          freeBorrowedAmount: h.freeBorrowedAmount,
        });
      }
      const next = r.nextPageCursor || undefined;
      if (!next || !r.list.length) break;
      if (next === cursor) throw new Error("Bybit repeated a cursor.");
      cursor = next;
      if (page === pages - 1) {
        console.error(
          "Page limit reached; increase --pages or shorten --days.",
        );
        process.exitCode = 1;
      }
    }
  }
  return rows.sort((a, b) => String(b.time).localeCompare(String(a.time)));
}

async function rateHistory(): Promise<Row[]> {
  const c = authenticated();
  const days = int(v.days, "days", 1, 1, 7);
  const endTime = Date.now();
  const rows: Row[] = [];
  for (const currency of assets) {
    const r = unwrap(
      await c.getHistoricalInterestRate({
        currency,
        startTime: endTime - days * DAY,
        endTime,
        ...(v.vip ? { vipLevel: v.vip } : {}),
      }),
    );
    for (const h of r.list) {
      rows.push({
        time: iso(Number(h.timestamp)),
        currency: h.currency,
        vipLevel: h.vipLevel,
        hourlyBorrowRate: h.hourlyBorrowRate,
        simpleAnnualPercent: annual(h.hourlyBorrowRate),
      });
    }
  }
  return rows.sort((a, b) => String(b.time).localeCompare(String(a.time)));
}

async function totalInterest(): Promise<Row[]> {
  const rows = await history();
  const totals = new Map<
    string,
    { records: number; interest: number; max: number }
  >();
  for (const r of rows) {
    const currency = String(r.currency);
    const t = totals.get(currency) ?? { records: 0, interest: 0, max: 0 };
    t.records++;
    t.interest += Number(r.interest);
    t.max = Math.max(t.max, Number(r.hourlyBorrowRate));
    totals.set(currency, t);
  }
  return [...totals].map(([currency, t]) => ({
    currency,
    records: t.records,
    totalInterest: Number(t.interest.toFixed(12)),
    highestHourlyBorrowRate: t.max,
    highestSimpleAnnualPercent: annual(t.max),
  }));
}

async function read(command: string): Promise<Row[]> {
  switch (command) {
    case "rates":
      return rates();
    case "account":
      return account();
    case "collateral":
      return collateral();
    case "limits":
      return limits();
    case "interest":
      return history();
    case "interest-total":
      return totalInterest();
    case "rate-history":
      return rateHistory();
    case "check": {
      const r = unwrap(
        await authenticated().getSpotBorrowCheck(symbol, orderSide()),
      );
      return [{ ...r }];
    }
    default:
      throw new Error("Unknown command: " + command);
  }
}

function singleAsset(): string {
  const value = required(v.asset, "--asset").toUpperCase();
  if (value.includes(",")) throw new Error("Specify only one --asset.");
  return value;
}

async function write(command: string): Promise<Row[]> {
  if (command === "enable" || command === "disable") {
    const enabled = command === "enable";
    if (!v.execute) return [{ preview: true, spotMarginEnabled: enabled }];
    const r = unwrap(
      await authenticated().toggleSpotMarginTrade(enabled ? "1" : "0"),
    );
    return [{ preview: false, spotMarginEnabled: r.spotMarginMode === "1" }];
  }
  if (command === "leverage") {
    positive(v.leverage, "leverage");
    const params = {
      leverage: required(v.leverage, "--leverage"),
      ...(v.asset ? { currency: singleAsset() } : {}),
    };
    if (!v.execute)
      return [
        {
          preview: true,
          leverage: params.leverage,
          currency: params.currency ?? null,
        },
      ];
    unwrap(await authenticated().setSpotMarginLeverageV2(params));
    return [
      {
        preview: false,
        leverage: params.leverage,
        currency: params.currency ?? null,
        accepted: true,
      },
    ];
  }
  if (command === "enable-collateral" || command === "disable-collateral") {
    const params = {
      coin: singleAsset(),
      collateralSwitch:
        command === "enable-collateral" ? ("ON" as const) : ("OFF" as const),
    };
    if (!v.execute) return [{ preview: true, ...params }];
    unwrap(await authenticated().setCollateralCoin(params));
    return [{ preview: false, ...params, accepted: true }];
  }
  if (command === "borrow") {
    const coin = singleAsset();
    positive(v.amount, "amount");
    const amount = required(v.amount, "--amount");
    if (!v.execute) return [{ preview: true, action: "borrow", coin, amount }];
    const r = unwrap(await authenticated().manualBorrow({ coin, amount }));
    return [{ preview: false, action: "borrow", ...r }];
  }
  if (command === "repay") {
    const coin = singleAsset();
    const type = (v.type ?? "FLEXIBLE").toUpperCase();
    if (type !== "ALL" && type !== "FIXED" && type !== "FLEXIBLE")
      throw new Error("--type must be ALL, FIXED or FLEXIBLE.");
    const params: ManualRepayWithoutConversionParamsV5 = {
      coin,
      repaymentType: type,
    };
    if (v.amount !== undefined) {
      positive(v.amount, "amount");
      params.amount = v.amount;
    }
    if (!v.execute)
      return [
        {
          preview: true,
          action: "repay",
          coin,
          repaymentType: type,
          amount: params.amount ?? "full liability",
        },
      ];
    const r = unwrap(
      await authenticated().manualRepayWithoutConversion(params),
    );
    if (r.resultStatus === "FA") process.exitCode = 1;
    return [
      {
        preview: false,
        action: "repay",
        coin,
        repaymentType: type,
        amount: params.amount ?? "full liability",
        status:
          r.resultStatus === "SU"
            ? "success"
            : r.resultStatus === "P"
              ? "processing"
              : "failed",
      },
    ];
  }
  if (command === "order") {
    positive(v.price, "price");
    positive(v.quantity, "quantity");
    const order: OrderParamsV5 = {
      category: "spot",
      symbol,
      side: orderSide(),
      orderType: "Limit",
      price: required(v.price, "--price"),
      qty: required(v.quantity, "--quantity"),
      timeInForce: "GTC",
      isLeverage: 1,
      orderLinkId: randomUUID(),
    };
    const row: Row = {
      symbol,
      side: order.side,
      price: required(v.price, "--price"),
      quantity: order.qty,
      isLeverage: 1,
    };
    if (!v.execute) return [{ preview: true, ...row }];
    console.error("Client order ID: " + order.orderLinkId);
    const r = unwrap(await authenticated().submitOrder(order));
    return [{ preview: false, ...row, orderId: r.orderId }];
  }
  if (command === "cancel") {
    const orderId = required(v.order, "--order");
    if (!v.execute) return [{ preview: true, symbol, orderId }];
    const r = unwrap(
      await authenticated().cancelOrder({ category: "spot", symbol, orderId }),
    );
    return [{ preview: false, symbol, orderId: r.orderId, cancelled: true }];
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

function escapeHtml(value: Cell | undefined): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

async function main(): Promise<void> {
  const command = positionals[0] ?? "rates";
  if (v.help) {
    console.log(
      "Usage: node bybit-margin-api.mts <rates|account|collateral|limits|interest|interest-total|rate-history|check|watch|serve|enable|disable|leverage|enable-collateral|disable-collateral|borrow|repay|order|cancel> [options]",
    );
    return;
  }

  if (command === "watch") {
    const samples = int(v.samples, "samples", 10);
    const every = int(v.every, "every", 30, 10, 86400);
    const threshold = v.alert === undefined ? null : positive(v.alert, "alert");
    for (let i = 0; i < samples; i++) {
      for (const r of await account()) {
        const mm = String(r.maintenanceMarginRate ?? "");
        console.log(
          JSON.stringify({
            time: iso(Date.now()),
            ...r,
            alert: threshold !== null && mm !== "" && Number(mm) >= threshold,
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
      "rates",
      ...(process.env.BYBIT_API_KEY && process.env.BYBIT_API_SECRET
        ? ["account", "collateral", "limits", "interest-total", "rate-history"]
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
          "<!doctype html><html lang='en-GB'><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'><title>Bybit margin API</title><style>body{font:15px system-ui;margin:2rem}nav{display:flex;gap:1rem;flex-wrap:wrap}table{border-collapse:collapse}td,th{padding:.5rem;border-bottom:1px solid #ddd;text-align:left}main{overflow:auto}</style><h1>Bybit margin API</h1><nav>" +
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

  const writes = [
    "enable",
    "disable",
    "leverage",
    "enable-collateral",
    "disable-collateral",
    "borrow",
    "repay",
    "order",
    "cancel",
  ];
  const rows = writes.includes(command)
    ? await write(command)
    : await read(command);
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
  /^bybit-margin-api\.(ts|mts|js|mjs)$/.test(
    (process.argv[1] ?? "").split(/[\\/]/).pop() ?? "",
  )
) {
  main().catch((error: unknown) => {
    console.error(errorText(error));
    process.exitCode = 1;
  });
}
