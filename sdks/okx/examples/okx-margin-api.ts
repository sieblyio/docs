import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
  RestClient,
  type MarginMode,
  type numberInString,
  type OrderRequest,
  type SetLeverageRequest,
} from "okx-api";

type Cell = string | number | boolean | null;
type Row = Record<string, Cell>;

const DAY = 86_400_000;
const { values: v, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    symbol: { type: "string" },
    asset: { type: "string" },
    mode: { type: "string" },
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

const symbol = (v.symbol ?? "BTC-USDT").toUpperCase();
const assets = (v.asset ?? "")
  .split(",")
  .map((s) => s.trim().toUpperCase())
  .filter(Boolean);

const publicClient = new RestClient(
  { demoTrading: v.testnet ?? false },
  { timeout: 15_000 },
);
let privateClient: RestClient | undefined;
function authenticated(): RestClient {
  if (!privateClient) {
    const apiKey = process.env.OKX_API_KEY;
    const apiSecret = process.env.OKX_API_SECRET;
    const apiPass = process.env.OKX_API_PASSPHRASE;
    if (!apiKey || !apiSecret || !apiPass)
      throw new Error(
        "Set OKX_API_KEY, OKX_API_SECRET and OKX_API_PASSPHRASE.",
      );
    privateClient = new RestClient(
      { apiKey, apiSecret, apiPass, demoTrading: v.testnet ?? false },
      { timeout: 15_000 },
    );
  }
  return privateClient;
}

function choice<T extends string>(
  value: string | undefined,
  name: string,
  options: readonly T[],
  fallback: T,
): T {
  if (value === undefined) return fallback;
  const found = options.find((o) => o === value.toLowerCase());
  if (found === undefined)
    throw new Error("--" + name + " must be " + options.join(" or ") + ".");
  return found;
}

function marginMode(): MarginMode {
  return choice(v.mode, "mode", ["cross", "isolated"], "cross");
}

function singleAsset(): string | undefined {
  if (assets.length > 1) throw new Error("Specify only one --asset.");
  return assets[0];
}

async function rates(): Promise<Row[]> {
  const data = await publicClient.getInterestRateAndLoanQuota();
  return data
    .flatMap((d) => d.basic)
    .filter((r) => !assets.length || assets.includes(r.ccy))
    .slice(0, int(v.limit, "limit", 100))
    .map((r) => ({
      currency: r.ccy,
      dailyInterestRate: r.rate,
      simpleAnnualPercent: Number((Number(r.rate) * 365 * 100).toFixed(6)),
      loanQuota: r.quota,
    }));
}

async function paginate<T extends { ts: numberInString }>(
  load: (after: string | undefined) => Promise<T[]>,
): Promise<T[]> {
  const pages = int(v.pages, "pages", 10, 1, 100);
  const start = Date.now() - int(v.days, "days", 7, 1, 180) * DAY;
  const result: T[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < pages; page++) {
    const data = await load(cursor);
    if (!data.length) return result;
    const recent = data.filter((d) => Number(d.ts) >= start);
    result.push(...recent);
    if (recent.length < data.length || data.length < 100) return result;
    const next = String(data[data.length - 1]?.ts ?? "");
    if (!next || (cursor !== undefined && Number(next) >= Number(cursor)))
      throw new Error("OKX pagination did not move to an earlier timestamp.");
    cursor = next;
  }
  console.error("Page limit reached; increase --pages or shorten --days.");
  process.exitCode = 1;
  return result;
}

async function interest(): Promise<Row[]> {
  const c = authenticated();
  const ccy = singleAsset();
  const data = await paginate((after) =>
    c.getInterestAccrued({
      ...(ccy ? { ccy } : {}),
      ...(v.symbol ? { instId: symbol } : {}),
      ...(v.mode ? { mgnMode: marginMode() } : {}),
      ...(after ? { after } : {}),
      limit: "100",
    }),
  );
  return data.map((r) => ({
    time: iso(Number(r.ts)),
    currency: r.ccy,
    instrument: r.instId,
    marginMode: r.mgnMode,
    interest: r.interest,
    interestRate: r.interestRate,
    liability: r.liab,
  }));
}

async function read(command: string): Promise<Row[]> {
  const limit = int(v.limit, "limit", 100);
  if (command === "rates") return rates();
  if (command === "pairs") {
    const data = await publicClient.getInstruments({
      instType: "MARGIN",
      ...(v.symbol ? { instId: symbol } : {}),
    });
    return data.slice(0, limit).map((p) => ({
      instrument: p.instId,
      state: p.state,
      baseCurrency: p.baseCcy,
      quoteCurrency: p.quoteCcy,
      maximumLeverage: p.lever,
      minimumSize: p.minSz,
      lotSize: p.lotSz,
      tickSize: p.tickSz,
    }));
  }
  if (command === "rate-history") {
    const rows: Row[] = [];
    for (const ccy of assets.length ? assets : ["USDT"]) {
      const data = await paginate((after) =>
        publicClient.getPublicBorrowHistory({
          ccy,
          limit: "100",
          ...(after ? { after } : {}),
        }),
      );
      for (const r of data)
        rows.push({
          time: iso(Number(r.ts)),
          currency: r.ccy,
          borrowRate: r.rate,
          lendingRate: r.lendingRate,
        });
    }
    return rows.sort((a, b) => String(b.time).localeCompare(String(a.time)));
  }
  if (command === "account") {
    const c = authenticated();
    const [configs, balances] = await Promise.all([
      c.getAccountConfiguration(),
      c.getBalance(),
    ]);
    const config = configs[0];
    return balances.map((b) => ({
      accountLevel: config?.acctLv ?? null,
      autoLoan: config?.autoLoan ?? null,
      totalEquityUsd: b.totalEq,
      adjustedEquityUsd: b.adjEq,
      initialMarginUsd: b.imr,
      maintenanceMarginUsd: b.mmr,
      marginRatio: b.mgnRatio,
      borrowingNotionalUsd: b.notionalUsdForBorrow,
    }));
  }
  if (command === "liabilities") {
    const data = await authenticated().getBalance();
    return data
      .flatMap((b) => b.details)
      .filter((d) =>
        assets.length
          ? assets.includes(d.ccy)
          : Number(d.liab) !== 0 ||
            Number(d.crossLiab) !== 0 ||
            Number(d.isoLiab) !== 0,
      )
      .map((d) => ({
        currency: d.ccy,
        equity: d.eq,
        available: d.availBal,
        liability: d.liab,
        crossLiability: d.crossLiab,
        isolatedLiability: d.isoLiab,
        interest: d.interest,
        discountedEquityUsd: d.disEq,
      }));
  }
  if (command === "positions") {
    const data = await authenticated().getPositions({
      instType: "MARGIN",
      ...(v.symbol ? { instId: symbol } : {}),
    });
    return data
      .filter((p) => !v.mode || p.mgnMode === marginMode())
      .map((p) => ({
        instrument: p.instId,
        positionId: p.posId,
        marginMode: p.mgnMode,
        size: p.pos,
        leverage: p.lever,
        liability: p.liab,
        liabilityCurrency: p.liabCcy,
        liquidationPrice: p.liqPx,
        marginRatio: p.mgnRatio,
        interest: p.interest,
      }));
  }
  if (command === "limits") {
    const c = authenticated();
    const mgnMode = marginMode();
    const [loans, leverage] = await Promise.all([
      c.getMaxLoan({ instId: symbol, mgnMode }),
      c.getLeverage({ instId: symbol, mgnMode }),
    ]);
    return loans
      .filter((l) => !assets.length || assets.includes(l.ccy))
      .map((l) => ({
        instrument: l.instId,
        marginMode: l.mgnMode,
        currency: l.ccy,
        marginCurrency: l.mgnCcy,
        side: l.side,
        maximumLoan: l.maxLoan,
        leverage: leverage.map((x) => x.lever).join(",") || null,
      }));
  }
  if (command === "account-rates") {
    const ccy = singleAsset();
    const data = await authenticated().getInterestRate(ccy ? { ccy } : {});
    return data.slice(0, limit).map((r) => ({
      currency: r.ccy,
      interestRate: r.interestRate,
    }));
  }
  if (command === "interest") return interest();
  if (command === "interest-total") {
    const totals = new Map<string, { records: number; interest: number }>();
    for (const r of await interest()) {
      const currency = String(r.currency);
      const t = totals.get(currency) ?? { records: 0, interest: 0 };
      t.records++;
      t.interest += Number(r.interest);
      totals.set(currency, t);
    }
    return [...totals].map(([currency, t]) => ({
      currency,
      records: t.records,
      totalInterest: Number(t.interest.toFixed(12)),
    }));
  }
  if (command === "loans") {
    const c = authenticated();
    const ccy = singleAsset();
    const data = await paginate((after) =>
      c.getBorrowRepayHistory({
        ccy,
        limit: "100",
        ...(after ? { after } : {}),
      }),
    );
    return data.map((r) => ({
      time: iso(Number(r.ts)),
      currency: r.ccy,
      type: r.type,
      amount: r.amt,
      accumulatedBorrowed: r.accBorrowed,
    }));
  }
  throw new Error("Unknown command: " + command);
}

async function write(command: string): Promise<Row[]> {
  if (command === "enable" || command === "disable") {
    const autoLoan = command === "enable";
    if (!v.execute) return [{ preview: true, autoLoan }];
    const data = await authenticated().setAutoLoan({ autoLoan });
    return data.map((r) => ({ preview: false, autoLoan: r.autoLoan }));
  }
  if (command === "leverage") {
    positive(v.leverage, "leverage");
    const params: SetLeverageRequest = {
      lever: required(v.leverage, "--leverage"),
      mgnMode: marginMode(),
    };
    if (v.asset && v.symbol)
      throw new Error("Use either --symbol or --asset when setting leverage.");
    if (v.asset) {
      if (params.mgnMode !== "cross")
        throw new Error("Currency-level leverage requires --mode cross.");
      params.ccy = required(singleAsset(), "--asset");
    } else {
      params.instId = symbol;
    }
    if (!v.execute)
      return [
        {
          preview: true,
          leverage: params.lever,
          marginMode: params.mgnMode,
          instrument: params.instId ?? null,
          currency: params.ccy ?? null,
        },
      ];
    const data = await authenticated().setLeverage(params);
    return data.map((r) => ({
      preview: false,
      instrument: r.instId,
      marginMode: r.mgnMode,
      positionSide: r.posSide,
      leverage: r.lever,
    }));
  }
  if (command === "borrow" || command === "repay") {
    const ccy = required(singleAsset(), "--asset");
    positive(v.amount, "amount");
    const params: { ccy: string; side: "borrow" | "repay"; amt: string } = {
      ccy,
      side: command,
      amt: required(v.amount, "--amount"),
    };
    if (!v.execute) return [{ preview: true, ...params }];
    const data = await authenticated().manualBorrowRepay(params);
    return data.map((r) => ({ preview: false, ...r }));
  }
  if (command === "order") {
    const price = positive(v.price, "price");
    const quantity = positive(v.quantity, "quantity");
    const [instrument] = await publicClient.getInstruments({
      instType: "MARGIN",
      instId: symbol,
    });
    if (!instrument || instrument.state !== "live")
      throw new Error(symbol + " is not a live margin instrument.");
    const multiple = (value: number, step: string): boolean => {
      const ratio = value / Number(step);
      return !Number(step) || Math.abs(ratio - Math.round(ratio)) < 1e-6;
    };
    if (quantity < Number(instrument.minSz))
      throw new Error("Minimum --quantity is " + instrument.minSz + ".");
    if (!multiple(quantity, instrument.lotSz))
      throw new Error(
        "--quantity must be a multiple of " + instrument.lotSz + ".",
      );
    if (!multiple(price, instrument.tickSz))
      throw new Error(
        "--price must be a multiple of " + instrument.tickSz + ".",
      );

    const order: OrderRequest = {
      instId: symbol,
      tdMode: marginMode(),
      side: choice(v.side, "side", ["buy", "sell"], "buy"),
      ordType: "limit",
      sz: required(v.quantity, "--quantity"),
      px: required(v.price, "--price"),
      clOrdId: randomUUID().replace(/-/g, ""),
    };
    const ccy = singleAsset();
    if (ccy) order.ccy = ccy;
    if (v.type !== undefined) {
      order.quickMgnType = choice(
        v.type,
        "type",
        ["manual", "auto_borrow", "auto_repay"] as const,
        "manual",
      );
    }
    const row: Row = {
      instrument: order.instId,
      marginMode: order.tdMode,
      side: order.side,
      price: order.px ?? null,
      quantity: String(order.sz),
      marginCurrency: order.ccy ?? null,
      quickMarginType: order.quickMgnType ?? null,
    };
    if (!v.execute) return [{ preview: true, ...row }];
    console.error("Client order ID: " + order.clOrdId);
    const data = await authenticated().submitOrder(order);
    if (!data.length) throw new Error("OKX returned no order result.");
    return data.map((r) => {
      if (String(r.sCode) !== "0")
        throw new Error(
          "OKX rejected the order: " + r.sMsg + " (" + r.sCode + ")",
        );
      return {
        preview: false,
        ...row,
        orderId: r.ordId,
        clientOrderId: r.clOrdId,
      };
    });
  }
  if (command === "cancel") {
    const ordId = required(v.order, "--order");
    if (!v.execute)
      return [{ preview: true, instrument: symbol, orderId: ordId }];
    const data = await authenticated().cancelOrder({ instId: symbol, ordId });
    if (!data.length) throw new Error("OKX returned no cancellation result.");
    return data.map((r) => {
      if (String(r.sCode) !== "0")
        throw new Error(
          "OKX rejected the cancellation: " + r.sMsg + " (" + r.sCode + ")",
        );
      return {
        preview: false,
        instrument: symbol,
        orderId: r.ordId,
        cancelled: true,
      };
    });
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
      "Usage: node okx-margin-api.mts <rates|pairs|rate-history|account|liabilities|positions|limits|account-rates|interest|interest-total|loans|watch|serve|enable|disable|leverage|borrow|repay|order|cancel> [options]",
    );
    return;
  }

  if (command === "watch") {
    const samples = int(v.samples, "samples", 10);
    const every = int(v.every, "every", 30, 10, 86400);
    const threshold = v.alert === undefined ? null : positive(v.alert, "alert");
    for (let i = 0; i < samples; i++) {
      for (const r of await read("account")) {
        const ratio = String(r.marginRatio ?? "");
        console.log(
          JSON.stringify({
            time: iso(Date.now()),
            ...r,
            alert:
              threshold !== null && ratio !== "" && Number(ratio) <= threshold,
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
      "pairs",
      "rate-history",
      ...(process.env.OKX_API_KEY &&
      process.env.OKX_API_SECRET &&
      process.env.OKX_API_PASSPHRASE
        ? ["account", "liabilities", "positions", "limits", "interest-total"]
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
          "<!doctype html><html lang='en-GB'><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'><title>OKX margin API</title><style>body{font:15px system-ui;margin:2rem}nav{display:flex;gap:1rem;flex-wrap:wrap}table{border-collapse:collapse}td,th{padding:.5rem;border-bottom:1px solid #ddd;text-align:left}main{overflow:auto}</style><h1>OKX margin API</h1><nav>" +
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
  } else {
    process.stdout.write(output);
  }
}

if (
  /^okx-margin-api\.(ts|mts|js|mjs)$/.test(
    (process.argv[1] ?? "").split(/[\\/]/).pop() ?? "",
  )
) {
  main().catch((error: unknown) => {
    console.error(errorText(error));
    process.exitCode = 1;
  });
}
