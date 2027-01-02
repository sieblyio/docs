import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import {
  RestClientV3,
  WebsocketClientV3,
  WS_KEY_MAP,
  type APIResponse,
  type DefaultLogger,
  type HistoryFundingRateV3,
  type InstrumentV3,
  type PlaceOrderRequestV3,
} from "bitget-api";

type Value = string | number | boolean | null;
type Row = Record<string, Value>;

function required<T>(value: T | null | undefined, label: string): T {
  if (value === undefined || value === null || value === "")
    throw new Error("Missing " + label + ".");
  return value;
}

const list = (value: string | undefined, fallback: string[] = []): string[] =>
  value === undefined
    ? fallback
    : [
        ...new Set(
          value
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
        ),
      ];

function num(
  value: string | undefined,
  fallback: number,
  label: string,
  min = 0,
  max = Number.MAX_SAFE_INTEGER,
): number {
  const n = value === undefined ? fallback : Number(value);
  if (
    (value !== undefined && value.trim() === "") ||
    !Number.isFinite(n) ||
    n < min ||
    n > max
  )
    throw new Error(
      label + " must be a number from " + min + " to " + max + ".",
    );
  return n;
}

function int(
  value: string | undefined,
  fallback: number,
  label: string,
  min = 1,
  max = Number.MAX_SAFE_INTEGER,
): number {
  const n = num(value, fallback, label, min, max);
  if (!Number.isSafeInteger(n)) throw new Error(label + " must be an integer.");
  return n;
}

function choice<T extends string>(
  value: string | undefined,
  choices: readonly T[],
  label: string,
): T {
  if (value === undefined) return required(choices[0], label);
  const found = choices.find((c) => c === value);
  if (!found)
    throw new Error(label + " must be one of: " + choices.join(", ") + ".");
  return found;
}

function nullable(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

const round = (n: number): number => Number(n.toFixed(8));
const iso = (time: number): string => new Date(time).toISOString();
const errText = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);

async function mapLimit<T, R>(
  items: T[],
  fn: (item: T, index: number) => Promise<R>,
  limit = 3,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  async function worker(): Promise<void> {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]!, i);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker),
  );
  return results;
}

function render(rows: Row[], format: string): string {
  if (format === "json") return JSON.stringify(rows, null, 2) + "\n";
  if (format === "jsonl")
    return rows.map((r) => JSON.stringify(r) + "\n").join("");
  if (rows.length === 0) return format === "table" ? "No results.\n" : "";
  const keys = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  if (format === "csv") {
    const cell = (v: Value | undefined): string => {
      if (v === null || v === undefined) return "";
      let s = String(v);
      // Prevent spreadsheet applications from treating text as a formula.
      if (typeof v === "string" && /^[=+@\t\r\-]/.test(s)) s = "'" + s;
      return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    return (
      [keys, ...rows.map((r) => keys.map((k) => r[k]))]
        .map((r) => r.map(cell).join(","))
        .join("\n") + "\n"
    );
  }
  const text = (v: Value | undefined): string =>
    (v === null || v === undefined ? "" : String(v)).replace(/[\r\n\t]+/g, " ");
  const widths = keys.map((k) =>
    Math.min(
      48,
      Math.max(k.length, ...rows.map((r) => Math.min(48, text(r[k]).length))),
    ),
  );
  const line = (values: string[]): string =>
    values
      .map((v, i) => {
        const w = widths[i]!;
        return (v.length > w ? v.slice(0, w - 3) + "..." : v).padEnd(w);
      })
      .join("  ")
      .trimEnd();
  return (
    [line(keys), ...rows.map((r) => line(keys.map((k) => text(r[k]))))].join(
      "\n",
    ) + "\n"
  );
}

function outputFormat(out: string | undefined, format?: string): string {
  const ext = out ? extname(out).toLowerCase() : "";
  const inferred =
    ext === ".csv"
      ? "csv"
      : ext === ".jsonl"
        ? "jsonl"
        : ext === ".json"
          ? "json"
          : "json";
  return choice(
    format ?? inferred,
    ["json", "jsonl", "csv", "table"],
    "--format",
  );
}

async function output(
  rows: Row[],
  opts: { out?: string; format?: string },
): Promise<void> {
  const data = render(rows, outputFormat(opts.out, opts.format));
  if (opts.out) {
    await mkdir(dirname(opts.out), { recursive: true });
    await writeFile(opts.out, data, { flag: "wx" });
    console.error("Saved " + rows.length + " rows to " + opts.out);
  } else {
    process.stdout.write(data);
  }
}

const escapeHtml = (s: string): string =>
  s.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ] ?? c,
  );

async function serveDashboard(
  title: string,
  port: number,
  routes: Record<string, (query: URLSearchParams) => Promise<Row[]>>,
): Promise<void> {
  const cache = new Map<string, { time: number; data: Promise<Row[]> }>();
  const server = createServer(async (req, res) => {
    try {
      if (req.method !== "GET") {
        res.writeHead(405).end("Method not allowed");
        return;
      }
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/") {
        const path = url.searchParams.get("view") ?? Object.keys(routes)[0]!;
        if (!Object.prototype.hasOwnProperty.call(routes, path)) {
          res.writeHead(404).end("Not found");
          return;
        }
        url.searchParams.delete("view");
        const all = await load(path, url.searchParams);
        const filter = (url.searchParams.get("q") ?? "").toLowerCase();
        const rows = all.filter((r) =>
          Object.values(r).some((v) =>
            String(v ?? "")
              .toLowerCase()
              .includes(filter),
          ),
        );
        const keys = [...new Set(rows.flatMap((r) => Object.keys(r)))];
        const csv = new URLSearchParams(url.searchParams);
        csv.set("format", "csv");
        const nav = Object.keys(routes)
          .map(
            (r) =>
              '<a href="/?view=' +
              encodeURIComponent(r) +
              '">' +
              escapeHtml(r) +
              "</a>",
          )
          .join(" | ");
        const hidden = [...url.searchParams]
          .filter(([k]) => k !== "q")
          .map(
            ([k, v]) =>
              '<input type="hidden" name="' +
              escapeHtml(k) +
              '" value="' +
              escapeHtml(v) +
              '">',
          )
          .join("");
        const html =
          '<!doctype html><html lang="en-GB"><head><meta charset="utf-8">' +
          '<meta name="viewport" content="width=device-width,initial-scale=1">' +
          "<title>" +
          escapeHtml(title) +
          "</title><style>" +
          "body{font-family:system-ui,sans-serif;margin:2rem;color:#222}table{border-collapse:collapse}" +
          "td,th{border:1px solid #ddd;padding:.4rem;text-align:left}th{background:#f4f4f4}" +
          ".scroll{overflow:auto}</style></head><body><h1>" +
          escapeHtml(title) +
          "</h1><nav>" +
          nav +
          '</nav><form><input type="hidden" name="view" value="' +
          escapeHtml(path) +
          '">' +
          hidden +
          '<p><input name="q" placeholder="Filter" value="' +
          escapeHtml(filter) +
          '"> <button>Filter</button></p></form><p><a href="/api/' +
          path +
          "?" +
          escapeHtml(csv.toString()) +
          '">Download CSV</a></p><div class="scroll"><table><thead><tr>' +
          keys.map((k) => "<th>" + escapeHtml(k) + "</th>").join("") +
          "</tr></thead><tbody>" +
          rows
            .map(
              (r) =>
                "<tr>" +
                keys
                  .map((k) => "<td>" + escapeHtml(String(r[k] ?? "")) + "</td>")
                  .join("") +
                "</tr>",
            )
            .join("") +
          "</tbody></table></div></body></html>";
        res
          .writeHead(200, {
            "content-type": "text/html; charset=utf-8",
            "content-security-policy":
              "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'",
          })
          .end(html);
        return;
      }
      const path = url.pathname.startsWith("/api/")
        ? url.pathname.slice(5)
        : "";
      if (!Object.prototype.hasOwnProperty.call(routes, path)) {
        res.writeHead(404).end("Not found");
        return;
      }
      const format = choice(
        url.searchParams.get("format") ?? undefined,
        ["json", "csv"],
        "format",
      );
      const q = (url.searchParams.get("q") ?? "").toLowerCase();
      const rows = (await load(path, url.searchParams)).filter((r) =>
        Object.values(r).some((v) =>
          String(v ?? "")
            .toLowerCase()
            .includes(q),
        ),
      );
      res
        .writeHead(200, {
          "content-type":
            format === "csv" ? "text/csv; charset=utf-8" : "application/json",
        })
        .end(render(rows, format));
    } catch (e) {
      res
        .writeHead(400, { "content-type": "text/plain; charset=utf-8" })
        .end(errText(e));
    }
  });
  function load(path: string, query: URLSearchParams): Promise<Row[]> {
    const params = new URLSearchParams(query);
    params.delete("q");
    params.delete("format");
    const key = path + "?" + params.toString();
    const now = Date.now();
    for (const [k, v] of cache) if (now - v.time > 15_000) cache.delete(k);
    const hit = cache.get(key);
    if (hit) return hit.data;
    const data = required(routes[path], "route")(params);
    cache.set(key, { time: now, data });
    data.catch(() => cache.delete(key));
    return data;
  }
  // Bind only to localhost: dashboard data can include account information.
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      console.error(title + ": http://127.0.0.1:" + port);
      resolve();
    });
  });
  const stop = (): void => {
    server.close();
    server.closeAllConnections();
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}

const categories = ["USDT-FUTURES", "USDC-FUTURES", "COIN-FUTURES"] as const;
type Category = (typeof categories)[number];

function dataOf<T>(response: APIResponse<T>): T {
  if (response.code !== "00000")
    throw new Error("Bitget error " + response.code + ": " + response.msg);
  return response.data;
}

const timeOf = (v: string | number | undefined | null): string | null =>
  v !== undefined && v !== null && Number(v) > 0 ? iso(Number(v)) : null;
const rn = (v: unknown, factor = 1): number | null => {
  const n = nullable(v);
  return n === null ? null : round(n * factor);
};
const difference = (a: unknown, b: unknown): number | null => {
  const x = nullable(a),
    y = nullable(b);
  return x !== null && y !== null && y !== 0
    ? round(((x - y) / y) * 100)
    : null;
};

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error("Unexpected data in the response.");
  return Object.fromEntries(Object.entries(value));
}

export async function markets(
  client: RestClientV3,
  category: Category,
): Promise<Row[]> {
  const params = { category };
  const [instruments, tickers, funding, oi] = await Promise.all([
    client.getInstruments(params).then(dataOf),
    client.getTickers(params).then(dataOf),
    client.getCurrentFundingRate(params).then(dataOf),
    client.getOpenInterest(params).then(dataOf),
  ]);
  const ts = new Map(tickers.map((t) => [t.symbol, t]));
  const fs = new Map(funding.map((f) => [f.symbol, f]));
  const os = new Map(oi.list.map((o) => [o.symbol, o.openInterest]));
  return instruments
    .filter((i) => i.status === "online")
    .map((i) => {
      const t = ts.get(i.symbol),
        f = fs.get(i.symbol);
      const rate = nullable(f?.fundingRate ?? t?.fundingRate);
      const hours = nullable(f?.fundingRateInterval ?? i.fundInterval);
      const openInterest = nullable(os.get(i.symbol) ?? t?.openInterest);
      return {
        category,
        symbol: i.symbol,
        base: i.baseCoin,
        quote: i.quoteCoin,
        type: i.type ?? null,
        lastPrice: nullable(t?.lastPrice),
        markPrice: nullable(t?.markPrice),
        indexPrice: nullable(t?.indexPrice),
        premiumPercent: difference(t?.markPrice, t?.indexPrice),
        change24hPercent: rn(t?.price24hPcnt, 100),
        turnover24h: nullable(t?.turnover24h),
        fundingRatePercent: rate === null ? null : round(rate * 100),
        fundingIntervalHours: hours,
        annualisedFundingPercent:
          rate !== null && hours
            ? round(rate * (24 / hours) * 365 * 100)
            : null,
        nextFundingTime: timeOf(f?.nextUpdate),
        openInterest,
        openInterestQuote:
          category !== "COIN-FUTURES" && openInterest !== null && t?.markPrice
            ? round(openInterest * Number(t.markPrice))
            : null,
        maxLeverage: nullable(i.maxLeverage),
        deliveryTime: timeOf(i.deliveryTime ?? t?.deliveryTime),
        priceStep: nullable(i.priceMultiplier),
        quantityStep: nullable(i.quantityMultiplier),
        minQuantity: nullable(i.minOrderQty),
        minAmount: nullable(i.minOrderAmount),
      };
    });
}

function isFunding(value: unknown): value is HistoryFundingRateV3 {
  return (
    typeof value === "object" &&
    value !== null &&
    "symbol" in value &&
    typeof value.symbol === "string" &&
    "fundingRate" in value &&
    typeof value.fundingRate === "string" &&
    "fundingRateTimestamp" in value &&
    typeof value.fundingRateTimestamp === "string"
  );
}

async function fundingHistory(
  client: RestClientV3,
  category: Category,
  symbol: string,
  start: number,
  end: number,
): Promise<HistoryFundingRateV3[]> {
  const found = new Map<string, HistoryFundingRateV3>();
  for (let page = 1; page <= 30; page++) {
    const raw: unknown = dataOf(
      await client.getHistoryFundingRate({
        category,
        symbol,
        limit: "100",
        ...(page > 1 ? { cursor: String(page) } : {}),
      }),
    );
    const entries = Array.isArray(raw) ? raw : object(raw).resultList;
    if (!Array.isArray(entries) || !entries.every(isFunding))
      throw new Error("Unexpected Bitget funding history.");
    let added = 0;
    let oldest = Infinity;
    for (const item of entries) {
      const t = Number(item.fundingRateTimestamp);
      oldest = Math.min(oldest, t);
      if (!found.has(item.fundingRateTimestamp)) {
        found.set(item.fundingRateTimestamp, item);
        added++;
      }
    }
    if (!added || oldest <= start) break;
    if (page === 30) console.error("Reached the funding history page limit.");
    await sleep(150);
  }
  return [...found.values()]
    .filter(
      (f) =>
        Number(f.fundingRateTimestamp) >= start &&
        Number(f.fundingRateTimestamp) < end,
    )
    .sort(
      (a, b) => Number(a.fundingRateTimestamp) - Number(b.fundingRateTimestamp),
    );
}

async function contract(
  client: RestClientV3,
  category: Category,
  symbol: string,
): Promise<InstrumentV3> {
  const data = dataOf(await client.getInstruments({ category, symbol }));
  return required(
    data.find((i) => i.symbol === symbol),
    "Bitget " + category + " contract " + symbol,
  );
}

async function sentiment(
  client: RestClientV3,
  symbol: string,
  period: string,
): Promise<Row[]> {
  const params = { symbol, period };
  const [ratios, accounts, active] = await Promise.all([
    client.getFuturesLongShort(params).then(dataOf),
    client.getFuturesAccountLongShort(params).then(dataOf),
    client.getFuturesActiveBuySell(params).then(dataOf),
  ]);
  const rows = new Map<number, Row>();
  const row = (ts: string): Row => {
    const t = Number(ts);
    let r = rows.get(t);
    if (!r) {
      r = { time: iso(t), symbol };
      rows.set(t, r);
    }
    return r;
  };
  for (const d of ratios)
    Object.assign(row(d.ts), {
      longRatio: Number(d.longRatio),
      shortRatio: Number(d.shortRatio),
      longShortRatio: Number(d.longShortRatio),
    });
  for (const d of accounts)
    Object.assign(row(d.ts), {
      longAccountRatio: Number(d.longAccountRatio),
      shortAccountRatio: Number(d.shortAccountRatio),
      longShortAccountRatio: Number(d.longShortAccountRatio),
    });
  for (const d of active)
    Object.assign(row(d.ts), {
      activeBuyVolume: Number(d.buyVolume),
      activeSellVolume: Number(d.sellVolume),
    });
  return [...rows.entries()].sort((a, b) => a[0] - b[0]).map(([, r]) => r);
}

function decimal(value: string | undefined, label: string): string {
  const v = required(value, label);
  if (!/^\d+(\.\d+)?$/.test(v) || Number(v) <= 0)
    throw new Error(label + " must be a positive decimal number.");
  return v;
}

function aligned(value: string, step: string | undefined): boolean {
  if (!step || Number(step) <= 0) return true;
  const quotient = Number(value) / Number(step);
  return Math.abs(quotient - Math.round(quotient)) < 1e-7;
}

const usage =
  "Usage: node bitget-futures-api.mts <markets|details|margin|funding|sentiment|liquidations|stream|positions|history|orders|order|cancel|leverage|serve> [options]";

function date(
  value: string | undefined,
  fallback: number,
  label: string,
): number {
  if (value === undefined) return fallback;
  const time = /^\d{4}-\d{2}-\d{2}(T.*)?$/.test(value)
    ? Date.parse(value)
    : NaN;
  if (!Number.isFinite(time))
    throw new Error(label + " must be an ISO date or timestamp.");
  return time;
}

async function main(): Promise<void> {
  const strings = [
    "category",
    "symbol",
    "symbols",
    "base",
    "sort",
    "limit",
    "format",
    "out",
    "days",
    "from",
    "to",
    "period",
    "quantity",
    "price",
    "leverage",
    "side",
    "notional",
    "port",
    "stop-loss",
    "take-profit",
    "client-id",
    "position-side",
    "seconds",
    "count",
    "min-value",
  ];
  const options: Record<string, { type: "string" | "boolean" }> = {
    demo: { type: "boolean" },
    help: { type: "boolean" },
    execute: { type: "boolean" },
    "reduce-only": { type: "boolean" },
  };
  for (const s of strings) options[s] = { type: "string" };
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    strict: true,
    options,
  });
  const str = (k: string): string | undefined => {
    const v = values[k];
    return typeof v === "string" ? v : undefined;
  };
  const command = positionals[0] ?? "markets";
  if (values.help || command === "help") {
    console.log(usage);
    return;
  }
  if (positionals.length > 1) throw new Error(usage);
  const demo = values.demo === true;
  const client = new RestClientV3(demo ? { demoTrading: true } : {});
  const categoryOf = (value = str("category")): Category =>
    choice(value?.toUpperCase(), categories, "--category");
  const category = categoryOf();
  const defaultSymbol = (c: Category): string =>
    c === "USDC-FUTURES"
      ? "BTCPERP"
      : c === "COIN-FUTURES"
        ? "BTCUSD_CM"
        : "BTCUSDT";
  const symbolOf = (c = category): string =>
    (str("symbol") ?? defaultSymbol(c)).toUpperCase();
  const symbol = symbolOf();
  const report = (rows: Row[]) =>
    output(rows, { out: str("out"), format: str("format") });
  const range = (defaultDays: number) => {
    const end = date(str("to"), Date.now(), "--to");
    const start = date(
      str("from"),
      end - num(str("days"), defaultDays, "--days", 0.01, 90) * 86_400_000,
      "--from",
    );
    if (start >= end)
      throw new Error("The start of the range must be before its end.");
    return { start, end };
  };
  const account = (): RestClientV3 => {
    const prefix = demo ? "BITGET_DEMO_" : "BITGET_";
    const env = (name: string): string =>
      required(process.env[prefix + name], prefix + name);
    return new RestClientV3({
      apiKey: env("API_KEY"),
      apiSecret: env("API_SECRET"),
      apiPass: env("API_PASSPHRASE"),
      demoTrading: demo,
    });
  };

  const scan = async (c = category, base = str("base")): Promise<Row[]> => {
    let rows = await markets(client, c);
    if (base) {
      const bases = new Set(list(base).map((b) => b.toUpperCase()));
      rows = rows.filter((r) => bases.has(String(r.base)));
    }
    if (str("symbols")) {
      const selected = new Set(
        list(str("symbols")).map((s) => s.toUpperCase()),
      );
      rows = rows.filter((r) => selected.has(String(r.symbol)));
    }
    const sort = choice(
      str("sort"),
      ["turnover", "funding", "open-interest", "premium", "change", "symbol"],
      "--sort",
    );
    if (sort === "symbol")
      rows.sort((a, b) => String(a.symbol).localeCompare(String(b.symbol)));
    else {
      const key = {
        turnover: "turnover24h",
        funding: "fundingRatePercent",
        "open-interest": "openInterest",
        premium: "premiumPercent",
        change: "change24hPercent",
      }[sort];
      rows.sort((a, b) => {
        const x = nullable(a[key]),
          y = nullable(b[key]);
        if (x === null) return y === null ? 0 : 1;
        if (y === null) return -1;
        return sort === "premium" ? Math.abs(y) - Math.abs(x) : y - x;
      });
    }
    return rows.slice(0, int(str("limit"), 20, "--limit", 1, 5000));
  };

  switch (command) {
    case "markets":
      return report(await scan());
    case "details": {
      const [rows, tiers, limits] = await Promise.all([
        markets(client, category),
        client.getPositionTier({ category, symbol }).then(dataOf),
        client.getContractsOi({ category, symbol }).then(dataOf),
      ]);
      const market = required(
        rows.find((r) => r.symbol === symbol),
        "Bitget contract " + symbol,
      );
      const limit = limits[0];
      const outputRows: Row[] = tiers.map((t) => ({
        category,
        symbol,
        markPrice: market.markPrice ?? null,
        tier: Number(t.tier),
        minPositionValue: Number(t.minTierValue),
        maxPositionValue: Number(t.maxTierValue),
        maxLeverage: Number(t.leverage),
        maintenanceMarginPercent: round(Number(t.mmr) * 100),
        singleSideOpenInterestLimit: nullable(limit?.notionalValue),
        totalOpenInterestLimit: nullable(limit?.totalNotionalValue),
      }));
      if (!outputRows.length) return report([market]);
      return report(outputRows);
    }
    case "margin": {
      if (category === "COIN-FUTURES")
        throw new Error(
          "The margin calculator supports USDT-FUTURES and USDC-FUTURES.",
        );
      const [i, tickers, tiers, funding] = await Promise.all([
        contract(client, category, symbol),
        client.getTickers({ category, symbol }).then(dataOf),
        client.getPositionTier({ category, symbol }).then(dataOf),
        client.getCurrentFundingRate({ category, symbol }).then(dataOf),
      ]);
      const ticker = required(
        tickers.find((t) => t.symbol === symbol),
        "ticker",
      );
      const quantity = Number(decimal(str("quantity"), "--quantity"));
      const price = str("price")
        ? Number(decimal(str("price"), "--price"))
        : Number(required(ticker.markPrice, "mark price"));
      const leverage = num(str("leverage"), 1, "--leverage", 1, 1000);
      const side = choice(str("side"), ["long", "short"], "--side");
      const notional = quantity * price;
      const tier = tiers.find(
        (t) =>
          notional >= Number(t.minTierValue) &&
          notional <= Number(t.maxTierValue),
      );
      const maxLeverage = Math.min(
        Number(tier?.leverage ?? Infinity),
        Number(i.maxLeverage ?? Infinity),
      );
      const margin = notional / leverage;
      const mmr = tier ? Number(tier.mmr) : null;
      let liquidation: number | null = null;
      if (mmr !== null) {
        liquidation =
          side === "long"
            ? Math.max(0, (price - margin / quantity) / (1 - mmr))
            : (price + margin / quantity) / (1 + mmr);
      }
      const f = funding.find((x) => x.symbol === symbol);
      const fundingRate = nullable(f?.fundingRate);
      const stop =
        str("stop-loss") === undefined
          ? null
          : Number(decimal(str("stop-loss"), "--stop-loss"));
      if (stop !== null && (side === "long" ? stop >= price : stop <= price))
        throw new Error(
          "--stop-loss must be below the entry price for a long position and above it for a short position.",
        );
      return report([
        {
          category,
          symbol,
          side,
          quantity,
          price,
          quote: i.quoteCoin,
          notional: round(notional),
          leverage,
          maxLeverageForPosition: Number.isFinite(maxLeverage)
            ? maxLeverage
            : null,
          withinLimits:
            tier !== undefined &&
            leverage <= maxLeverage &&
            quantity >= Number(i.minOrderQty),
          initialMargin: round(margin),
          maintenanceMargin: mmr === null ? null : round(notional * mmr),
          estimatedLiquidationPrice:
            liquidation === null ? null : round(liquidation),
          lossAtStop:
            stop === null ? null : round(Math.abs(price - stop) * quantity),
          fundingPerInterval:
            fundingRate === null
              ? null
              : round(notional * fundingRate * (side === "long" ? -1 : 1)),
          fundingIntervalHours: nullable(f?.fundingRateInterval),
        },
      ]);
    }
    case "funding": {
      const { start, end } = range(7);
      const selected = list(str("symbols"), [symbol]).map((s) =>
        s.toUpperCase(),
      );
      const notional =
        str("notional") === undefined
          ? null
          : Number(decimal(str("notional"), "--notional"));
      const groups = await mapLimit(
        selected,
        async (s) => {
          let cumulative = 0;
          return (await fundingHistory(client, category, s, start, end)).map(
            (f) => {
              const rate = Number(f.fundingRate);
              cumulative += rate;
              const row: Row = {
                category,
                symbol: s,
                time: iso(Number(f.fundingRateTimestamp)),
                fundingRatePercent: round(rate * 100),
                cumulativePercent: round(cumulative * 100),
              };
              if (notional !== null) {
                row.estimatedLongPayment = round(-notional * rate);
                row.estimatedCumulativeLongPayment = round(
                  -notional * cumulative,
                );
              }
              return row;
            },
          );
        },
        2,
      );
      return report(groups.flat());
    }
    case "sentiment": {
      const period = choice(
        str("period") ?? "1h",
        ["5m", "15m", "30m", "1h", "2h", "4h", "6h", "12h", "1d"],
        "--period",
      );
      return report(await sentiment(client, symbol, period));
    }
    case "liquidations": {
      const limit = int(str("limit"), 100, "--limit", 1, 1000);
      const minimum = num(str("min-value"), 0, "--min-value");
      if (minimum > 0 && category === "COIN-FUTURES")
        throw new Error("--min-value supports USDT-FUTURES and USDC-FUTURES.");
      const rows: Row[] = [];
      const seen = new Set<string>();
      let cursor: string | undefined;
      for (let page = 0; page < 20 && rows.length < limit; page++) {
        const data = dataOf(
          await client.getLiquidations({
            category,
            ...(str("symbol") ? { symbol } : {}),
            limit: String(Math.min(100, limit)),
            ...(cursor ? { cursor } : {}),
          }),
        );
        for (const l of data.list ?? []) {
          const key = [l.symbol, l.side, l.price, l.amount, l.ts].join("|");
          if (seen.has(key)) continue;
          seen.add(key);
          const value =
            category === "COIN-FUTURES"
              ? null
              : round(Number(l.price) * Number(l.amount));
          if (minimum > 0 && (value === null || value < minimum)) continue;
          rows.push({
            category,
            time: iso(Number(l.ts)),
            symbol: l.symbol,
            side: l.side,
            price: Number(l.price),
            amount: Number(l.amount),
            quoteValue: value,
          });
          if (rows.length >= limit) break;
        }
        if (!data.list?.length || !data.cursor || data.cursor === cursor) break;
        cursor = data.cursor;
      }
      return report(
        rows.sort((a, b) => String(b.time).localeCompare(String(a.time))),
      );
    }
    case "positions": {
      const a = account();
      const [positions, adl] = await Promise.all([
        a
          .getCurrentPosition({
            category,
            ...(str("symbol") ? { symbol } : {}),
          })
          .then(dataOf),
        a.getPositionAdlRank().then(dataOf),
      ]);
      return report(
        (positions.list ?? [])
          .filter((p) => Number(p.total) !== 0)
          .map((p) => {
            const rank = adl.find(
              (r) =>
                r.symbol === p.symbol &&
                r.marginCoin === p.marginCoin &&
                r.holdSide === p.posSide,
            );
            return {
              category,
              symbol: p.symbol,
              side: p.posSide,
              size: Number(p.total),
              averagePrice: nullable(p.avgPrice),
              markPrice: nullable(p.markPrice),
              leverage: nullable(p.leverage),
              marginMode: p.marginMode,
              marginCoin: p.marginCoin,
              liquidationPrice:
                Number(p.liquidationPrice) > 0
                  ? Number(p.liquidationPrice)
                  : null,
              distanceToLiquidationPercent:
                Number(p.liquidationPrice) > 0
                  ? Math.abs(difference(p.liquidationPrice, p.markPrice) ?? 0)
                  : null,
              unrealisedPnl: nullable(p.unrealisedPnl),
              totalFunding: nullable(p.totalFunding),
              adlRank: rank ? rank.adlPositionRank : null,
            };
          }),
      );
    }
    case "history": {
      const a = account();
      const { start, end } = range(7);
      const limit = int(str("limit"), 100, "--limit", 1, 1000);
      const rows: Row[] = [];
      const seen = new Set<string>();
      let cursor: string | undefined;
      for (let page = 0; page < 20 && rows.length < limit; page++) {
        const data = dataOf(
          await a.getPositionHistory({
            category,
            ...(str("symbol") ? { symbol } : {}),
            startTime: String(start),
            endTime: String(end),
            limit: String(Math.min(100, limit)),
            ...(cursor ? { cursor } : {}),
          }),
        );
        for (const p of data.list ?? []) {
          if (seen.has(p.positionId)) continue;
          seen.add(p.positionId);
          rows.push({
            category,
            symbol: p.symbol,
            side: p.posSide,
            opened: timeOf(p.createdTime),
            updated: timeOf(p.updatedTime),
            closedQuantity: nullable(p.closeTotalPos),
            openPrice: nullable(p.openPriceAvg),
            closePrice: nullable(p.closePriceAvg),
            realisedPnl: nullable(p.cumRealisedPnl),
            netResult: nullable(p.netProfit),
            totalFunding: nullable(p.totalFunding),
            marginCoin: p.marginCoin,
          });
          if (rows.length >= limit) break;
        }
        if (!data.list?.length || !data.cursor || data.cursor === cursor) break;
        cursor = data.cursor;
      }
      return report(rows);
    }
    case "orders": {
      const a = account();
      const rows: Row[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 20; page++) {
        const data = dataOf(
          await a.getUnfilledOrders({
            category,
            ...(str("symbol") ? { symbol } : {}),
            limit: "100",
            ...(cursor ? { cursor } : {}),
          }),
        );
        for (const o of data.list ?? [])
          rows.push({
            category,
            symbol: o.symbol,
            side: o.side,
            orderType: o.orderType,
            price: nullable(o.price),
            quantity: nullable(o.qty),
            filledQuantity: nullable(o.cumExecQty),
            status: o.orderStatus,
            orderId: o.orderId,
            clientId: o.clientOid,
          });
        if (!data.list?.length || !data.cursor || data.cursor === cursor) break;
        cursor = data.cursor;
      }
      return report(rows);
    }
    case "order": {
      const i = await contract(client, category, symbol);
      if (i.status !== "online") throw new Error(symbol + " is not online.");
      const quantity = decimal(
        required(str("quantity"), "--quantity"),
        "--quantity",
      );
      const price = decimal(required(str("price"), "--price"), "--price");
      const side = choice(
        required(str("side"), "--side"),
        ["buy", "sell"] as const,
        "--side",
      );
      const reduceOnly = values["reduce-only"] === true;
      const q = Number(quantity),
        p = Number(price);
      const decimals = (s: string): number => s.split(".")[1]?.length ?? 0;
      if (
        decimals(price) > Number(i.pricePrecision) ||
        !aligned(price, i.priceMultiplier)
      )
        throw new Error(
          "Price does not match the price step " +
            (i.priceMultiplier ?? "") +
            ".",
        );
      if (
        decimals(quantity) > Number(i.quantityPrecision) ||
        !aligned(quantity, i.quantityMultiplier) ||
        q < Number(i.minOrderQty) ||
        (nullable(i.maxOrderQty) ?? Infinity) < q
      )
        throw new Error(
          "Quantity must be " +
            i.minOrderQty +
            " to " +
            (i.maxOrderQty || "unlimited") +
            " in steps of " +
            (i.quantityMultiplier ?? "") +
            ".",
        );
      if (
        !reduceOnly &&
        category !== "COIN-FUTURES" &&
        q * p < Number(i.minOrderAmount)
      )
        throw new Error(
          "Order value must be at least " +
            i.minOrderAmount +
            " " +
            i.quoteCoin +
            ".",
        );
      const closingBuy = side === "buy";
      const positionSide =
        str("position-side") === undefined
          ? undefined
          : choice(
              str("position-side"),
              ["long", "short"] as const,
              "--position-side",
            );
      const order: PlaceOrderRequestV3 = {
        category,
        symbol,
        side,
        orderType: "limit",
        timeInForce: "post_only",
        qty: quantity,
        price,
        clientOid: randomUUID().replace(/-/g, ""),
      };
      if (positionSide) order.posSide = positionSide;
      if (reduceOnly) order.reduceOnly = "yes";
      const positionLong = reduceOnly ? !closingBuy : closingBuy;
      for (const [option, target, takeProfit] of [
        ["stop-loss", "stopLoss", false],
        ["take-profit", "takeProfit", true],
      ] as const) {
        if (str(option) === undefined) continue;
        const trigger = decimal(str(option), "--" + option);
        if (
          decimals(trigger) > Number(i.pricePrecision) ||
          !aligned(trigger, i.priceMultiplier)
        )
          throw new Error("--" + option + " does not match the price step.");
        const above = Number(trigger) > p;
        if (
          Number(trigger) === p ||
          above !== (takeProfit ? positionLong : !positionLong)
        )
          throw new Error(
            "--" + option + " is on the wrong side of the entry price.",
          );
        if (target === "stopLoss") {
          order.stopLoss = trigger;
          order.slTriggerBy = "mark";
          order.slOrderType = "market";
        } else {
          order.takeProfit = trigger;
          order.tpTriggerBy = "mark";
          order.tpOrderType = "market";
        }
      }
      if (values.execute !== true) {
        return report([
          {
            status: "preview; no order sent",
            environment: demo ? "demo" : "production",
            category,
            symbol,
            side,
            quantity,
            price,
            reduceOnly,
            stopLoss: order.stopLoss ?? null,
            takeProfit: order.takeProfit ?? null,
          },
        ]);
      }
      const a = account();
      console.error("Client order ID: " + order.clientOid);
      try {
        const accepted = dataOf(await a.submitNewOrder(order));
        return report([
          {
            status: "accepted",
            symbol,
            orderId: accepted.orderId,
            clientId: order.clientOid ?? null,
          },
        ]);
      } catch (e) {
        throw new Error(
          accountError(e) +
            ". Check orders for client order ID " +
            order.clientOid +
            " before sending another order.",
        );
      }
    }
    case "cancel": {
      const clientOid = required(str("client-id"), "--client-id");
      if (values.execute !== true)
        return report([
          {
            status: "preview; no cancellation sent",
            category,
            clientId: clientOid,
          },
        ]);
      const cancelled = dataOf(
        await account().cancelOrder({ category, clientOid }),
      );
      return report([
        {
          status: "cancellation accepted",
          category,
          orderId: cancelled.orderId,
          clientId: clientOid,
        },
      ]);
    }
    case "leverage": {
      const i = await contract(client, category, symbol);
      const leverage = decimal(str("leverage"), "--leverage");
      if (
        Number(leverage) < Number(i.minLeverage ?? 1) ||
        Number(leverage) > Number(i.maxLeverage ?? Infinity)
      )
        throw new Error(
          "Leverage must be " +
            (i.minLeverage ?? "1") +
            " to " +
            (i.maxLeverage ?? "") +
            ".",
        );
      const positionSide =
        str("position-side") === undefined
          ? undefined
          : choice(
              str("position-side"),
              ["long", "short"] as const,
              "--position-side",
            );
      if (values.execute !== true)
        return report([
          {
            status: "preview; leverage not changed",
            category,
            symbol,
            leverage,
          },
        ]);
      dataOf(
        await account().setLeverage({
          category,
          symbol,
          leverage,
          ...(positionSide ? { posSide: positionSide } : {}),
        }),
      );
      return report([
        { status: "leverage changed", category, symbol, leverage },
      ]);
    }
    case "stream":
      return stream(
        category,
        list(str("symbols"), [symbol]).map((s) => s.toUpperCase()),
        demo,
        int(str("seconds"), 60, "--seconds", 1, 86400),
        int(str("count"), Number.MAX_SAFE_INTEGER, "--count", 1),
        str("out"),
      );
    case "serve": {
      const c = (q: URLSearchParams): Category =>
        categoryOf(q.get("category") ?? category);
      return serveDashboard(
        "Bitget futures",
        int(str("port"), 3000, "--port", 1, 65535),
        {
          markets: (q) => scan(c(q), q.get("base") ?? str("base")),
          sentiment: (q) =>
            sentiment(
              client,
              (q.get("symbol") ?? symbolOf(c(q))).toUpperCase(),
              "1h",
            ),
          funding: async (q) => {
            const selected = (q.get("symbol") ?? symbolOf(c(q))).toUpperCase();
            const { start, end } = range(7);
            return (
              await fundingHistory(client, c(q), selected, start, end)
            ).map((f) => ({
              symbol: selected,
              time: iso(Number(f.fundingRateTimestamp)),
              fundingRatePercent: round(Number(f.fundingRate) * 100),
            }));
          },
        },
      );
    }
    default:
      throw new Error(usage);
  }
}

function accountError(e: unknown): string {
  if (typeof e === "object" && e !== null) {
    const row = Object.fromEntries(Object.entries(e));
    if (typeof row.body === "object" && row.body !== null) {
      const body = Object.fromEntries(Object.entries(row.body));
      if (typeof body.msg === "string")
        return String(body.code ?? "") + " " + body.msg;
    }
  }
  return errText(e);
}

async function stream(
  category: Category,
  symbols: string[],
  demo: boolean,
  seconds: number,
  count: number,
  out: string | undefined,
): Promise<void> {
  if (!symbols.length) throw new Error("Pass at least one symbol.");
  if (out) {
    await mkdir(dirname(out), { recursive: true });
    await writeFile(out, "", { flag: "wx" });
  }
  const quiet: DefaultLogger = {
    trace: () => {},
    info: () => {},
    error: () => {},
  };
  const ws = new WebsocketClientV3({ demoTrading: demo }, quiet);
  const instType =
    category === "USDT-FUTURES"
      ? ("usdt-futures" as const)
      : category === "USDC-FUTURES"
        ? ("usdc-futures" as const)
        : ("coin-futures" as const);
  let writes = Promise.resolve();
  await new Promise<void>((resolvePromise, reject) => {
    let done = false;
    let received = 0;
    const state = new Map<string, Record<string, unknown>>();
    const finish = (error?: unknown): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      process.removeListener("SIGINT", stop);
      process.removeListener("SIGTERM", stop);
      ws.closeAll();
      if (error !== undefined) reject(error);
      else resolvePromise();
    };
    const stop = (): void => finish();
    const timer = setTimeout(stop, seconds * 1000);
    ws.on("exception", (e) =>
      console.error("WebSocket exception:", accountError(e)),
    );
    ws.on("reconnect", () => console.error("WebSocket reconnecting."));
    ws.on("update", (event) => {
      if (
        done ||
        !("arg" in event) ||
        !("data" in event) ||
        event.arg.topic !== "ticker" ||
        !Array.isArray(event.data)
      )
        return;
      const symbol = String(event.arg.symbol ?? "");
      for (const entry of event.data) {
        if (done) break;
        const update = object(entry);
        const previous =
          "action" in event && event.action === "snapshot"
            ? {}
            : state.get(symbol) ?? {};
        const d = { ...previous, ...update };
        state.set(symbol, d);
        const line =
          JSON.stringify({
            category,
            symbol,
            time: iso(
              "ts" in event && event.ts ? Number(event.ts) : Date.now(),
            ),
            lastPrice: nullable(d.lastPrice),
            markPrice: nullable(d.markPrice),
            indexPrice: nullable(d.indexPrice),
            fundingRatePercent: rn(d.fundingRate, 100),
            openInterest: nullable(d.openInterest),
          }) + "\n";
        process.stdout.write(line);
        if (out)
          writes = writes
            .then(() => appendFile(out, line))
            .catch((e: unknown) => finish(e));
        if (++received >= count) stop();
      }
    });
    Promise.all(
      symbols.map((symbol) =>
        ws.subscribe(
          { topic: "ticker", payload: { instType, symbol } },
          WS_KEY_MAP.v3Public,
        ),
      ),
    ).then(
      () => {
        if (done) ws.closeAll();
      },
      (e: unknown) => finish(e),
    );
  });
  await writes;
}

if (
  /^bitget-futures-api\.(ts|mts|js|mjs)$/.test(
    (process.argv[1] ?? "").split(/[\\/]/).pop() ?? "",
  )
) {
  main().catch((e: unknown) => {
    console.error(accountError(e));
    process.exitCode = 1;
  });
}
