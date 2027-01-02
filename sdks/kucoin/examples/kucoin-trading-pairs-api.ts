import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import {
  FuturesClient,
  SpotClient,
  type Announcement,
  type APISuccessResponse,
  type SymbolInfo,
} from "kucoin-api";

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

function dataOf<T>(response: APISuccessResponse<T>): T {
  if (response.code !== "200000")
    throw new Error("KuCoin error " + String(response.code) + ".");
  return response.data;
}

const timeOf = (value: number | null | undefined): string | null =>
  value !== null && value !== undefined && value > 0
    ? iso(value < 1e11 ? value * 1000 : value)
    : null;

const asset = (value: string): string => {
  const s = value.trim().toUpperCase();
  return s === "XBT" ? "BTC" : s;
};

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error("Unexpected data in the response or snapshot.");
  return Object.fromEntries(Object.entries(value));
}

export async function pairs(
  client: SpotClient,
  includeDisabled = false,
): Promise<Row[]> {
  const [symbols, tickers] = await Promise.all([
    client.getSymbols().then(dataOf),
    client.getTickers().then(dataOf),
  ]);
  const prices = new Map(tickers.ticker.map((t) => [t.symbol, t]));
  return symbols
    .filter((s) => includeDisabled || s.enableTrading)
    .map((s) => {
      const t = prices.get(s.symbol);
      const bid = nullable(t?.buy),
        ask = nullable(t?.sell);
      const change = nullable(t?.changeRate);
      return {
        symbol: s.symbol,
        base: s.baseCurrency,
        quote: s.quoteCurrency,
        market: s.market,
        trading: s.enableTrading,
        margin: s.isMarginEnabled,
        warning: s.st,
        callAuction: s.callauctionIsEnabled,
        tradingStart: timeOf(s.tradingStartTime),
        lastPrice: nullable(t?.last),
        change24hPercent: change === null ? null : round(change * 100),
        turnover24h: nullable(t?.volValue),
        spreadPercent:
          bid && ask && bid > 0 && ask > 0
            ? round(((ask - bid) / ((ask + bid) / 2)) * 100)
            : null,
        priceStep: s.priceIncrement,
        quantityStep: s.baseIncrement,
        minQuantity: s.baseMinSize,
        maxQuantity: s.baseMaxSize,
        minFunds: s.minFunds,
      };
    });
}

async function networks(client: SpotClient, currency?: string): Promise<Row[]> {
  const currencies = currency
    ? [dataOf(await client.getCurrency({ currency }))]
    : dataOf(await client.getCurrencies());
  return currencies.flatMap((c) =>
    (c.chains ?? []).map((chain) => ({
      currency: c.currency,
      name: c.fullName,
      network: chain.chainName,
      networkId: chain.chainId,
      depositsEnabled: chain.isDepositEnabled,
      withdrawalsEnabled: chain.isWithdrawEnabled,
      confirmations: chain.confirms,
      depositMinimum: chain.depositMinSize,
      withdrawalMinimum: chain.withdrawalMinSize,
      withdrawalMaximum: chain.maxWithdraw,
      contractAddress: chain.contractAddress || null,
      needsMemo: chain.needTag,
    })),
  );
}

function decimalParts(value: string): { n: bigint; scale: number } {
  if (!/^\d+(\.\d+)?$/.test(value))
    throw new Error("Invalid decimal number: " + value + ".");
  const [whole, fraction = ""] = value.split(".");
  return { n: BigInt(whole! + fraction), scale: fraction.length };
}

function align(
  value: string,
  step: string,
  mode: "down" | "up" | "nearest",
): string {
  const a = decimalParts(value),
    b = decimalParts(step);
  const scale = Math.max(a.scale, b.scale);
  const ten = BigInt(10);
  const x = a.n * ten ** BigInt(scale - a.scale);
  const y = b.n * ten ** BigInt(scale - b.scale);
  if (y === BigInt(0))
    throw new Error("The exchange returned a zero increment.");
  let q = x / y;
  const remainder = x % y;
  if (
    (mode === "up" && remainder > BigInt(0)) ||
    (mode === "nearest" && remainder * BigInt(2) >= y)
  )
    q += BigInt(1);
  const digits = (q * y).toString().padStart(scale + 1, "0");
  if (scale === 0) return digits;
  const whole = digits.slice(0, -scale);
  const fraction = digits.slice(-scale).replace(/0+$/, "");
  return fraction ? whole + "." + fraction : whole;
}

async function catalogue(
  spot: SpotClient,
  futures: FuturesClient,
): Promise<Row[]> {
  const [symbols, contracts, currencies] = await Promise.all([
    spot.getSymbols().then(dataOf),
    futures.getSymbols().then(dataOf),
    spot.getCurrencies().then(dataOf),
  ]);
  const rows: Row[] = [];
  for (const s of symbols)
    rows.push({
      key: "spot:" + s.symbol,
      symbol: s.symbol,
      kind: "spot",
      status: s.enableTrading ? "enabled" : "disabled",
      warning: s.st,
      priceStep: s.priceIncrement,
      quantityStep: s.baseIncrement,
      minimum: s.baseMinSize,
    });
  for (const f of contracts)
    rows.push({
      key: "futures:" + f.symbol,
      symbol: f.symbol,
      kind: "futures",
      status: f.status,
      priceStep: String(f.tickSize),
      quantityStep: String(f.lotSize),
      multiplier: String(f.multiplier),
    });
  for (const c of currencies) {
    for (const chain of c.chains ?? [])
      rows.push({
        key: "network:" + c.currency + ":" + chain.chainId,
        symbol: c.currency,
        kind: "network",
        network: chain.chainName,
        depositsEnabled: chain.isDepositEnabled,
        withdrawalsEnabled: chain.isWithdrawEnabled,
        contractAddress: chain.contractAddress || null,
      });
  }
  return rows;
}

function snapshotIndex(
  value: unknown,
  label: string,
): Map<string, Record<string, unknown>> {
  if (!Array.isArray(value))
    throw new Error(label + " is not a JSON catalogue snapshot.");
  const map = new Map<string, Record<string, unknown>>();
  for (const entry of value) {
    const row = record(entry);
    if (typeof row.key !== "string")
      throw new Error("Invalid catalogue row in " + label + ".");
    map.set(row.key, row);
  }
  return map;
}

const scalar = (value: unknown): Value =>
  value === null || value === undefined
    ? null
    : typeof value === "string" ||
        typeof value === "number" ||
        typeof value === "boolean"
      ? value
      : JSON.stringify(value);

function compareCatalogues(
  before: Map<string, Record<string, unknown>>,
  after: Map<string, Record<string, unknown>>,
): Row[] {
  const rows: Row[] = [];
  for (const key of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    const a = before.get(key),
      b = after.get(key);
    const base = {
      key,
      symbol: scalar((b ?? a)?.symbol),
      kind: scalar((b ?? a)?.kind),
    };
    if (!a || !b) {
      rows.push({
        ...base,
        change: a ? "removed" : "added",
        field: null,
        before: null,
        after: null,
      });
      continue;
    }
    for (const field of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if ((a[field] ?? null) !== (b[field] ?? null)) {
        rows.push({
          ...base,
          change: "changed",
          field,
          before: scalar(a[field]),
          after: scalar(b[field]),
        });
      }
    }
  }
  return rows;
}

const usage =
  "Usage: node kucoin-trading-pairs-api.mts <pairs|lookup|networks|announcements|listings|auctions|round|snapshot|compare|serve> [options]";

async function main(): Promise<void> {
  const strings = [
    "quote",
    "base",
    "market",
    "search",
    "currency",
    "chain",
    "symbol",
    "type",
    "limit",
    "sort",
    "format",
    "out",
    "days",
    "price",
    "quantity",
    "rounding",
    "before",
    "after",
    "port",
    "kind",
  ];
  const options: Record<string, { type: "string" | "boolean" }> = {
    help: { type: "boolean" },
    all: { type: "boolean" },
    margin: { type: "boolean" },
    deposits: { type: "boolean" },
    withdrawals: { type: "boolean" },
    "exclude-warnings": { type: "boolean" },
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
  const upper = (k: string): string | undefined => str(k)?.trim().toUpperCase();
  const command = positionals[0] ?? "pairs";
  if (values.help || command === "help") {
    console.log(usage);
    return;
  }
  if (positionals.length > 1) throw new Error(usage);
  const spot = new SpotClient({}, { timeout: 15_000 });
  const futures = new FuturesClient({}, { timeout: 15_000 });
  const report = (rows: Row[]) =>
    output(rows, { out: str("out"), format: str("format") });
  const limit = (rows: Row[], fallback = 100): Row[] =>
    rows.slice(0, int(str("limit"), fallback, "--limit", 1, 100000));

  const scan = async (
    q: Record<string, string | undefined> = {},
  ): Promise<Row[]> => {
    let rows = await pairs(spot, values.all === true);
    const quote = q.quote ?? upper("quote");
    const base = q.base ?? upper("base");
    const market = q.market ?? upper("market");
    const search = q.search ?? upper("search");
    if (quote) {
      const set = new Set(list(quote).map((s) => s.toUpperCase()));
      rows = rows.filter((r) => set.has(String(r.quote)));
    }
    if (base) {
      const set = new Set(list(base).map(asset));
      rows = rows.filter((r) => set.has(asset(String(r.base))));
    }
    if (market) rows = rows.filter((r) => r.market === market);
    if (search)
      rows = rows.filter((r) =>
        String(r.symbol).toUpperCase().includes(search.toUpperCase()),
      );
    if (values.margin) rows = rows.filter((r) => r.margin === true);
    if (values["exclude-warnings"])
      rows = rows.filter((r) => r.warning !== true);
    const sort = choice(
      str("sort"),
      ["turnover", "symbol", "gainers", "losers", "spread"],
      "--sort",
    );
    rows.sort((a, b) => {
      if (sort === "symbol")
        return String(a.symbol).localeCompare(String(b.symbol));
      const key =
        sort === "turnover"
          ? "turnover24h"
          : sort === "spread"
            ? "spreadPercent"
            : "change24hPercent";
      const x = nullable(a[key]),
        y = nullable(b[key]);
      if (x === null) return y === null ? 0 : 1;
      if (y === null) return -1;
      return sort === "gainers" || sort === "turnover" ? y - x : x - y;
    });
    return limit(rows);
  };

  const lookup = async (input: string): Promise<Row[]> => {
    const base = asset(input);
    const [spotSymbols, contracts] = await Promise.all([
      spot.getSymbols().then(dataOf),
      futures.getSymbols().then(dataOf),
    ]);
    const rows: Row[] = [];
    for (const s of spotSymbols) {
      if (asset(s.baseCurrency) !== base) continue;
      rows.push({
        asset: base,
        kind: "spot",
        symbol: s.symbol,
        quote: s.quoteCurrency,
        status: s.enableTrading ? "enabled" : "disabled",
        priceStep: s.priceIncrement,
        quantityStep: s.baseIncrement,
        contractMultiplier: null,
      });
    }
    for (const f of contracts) {
      if (asset(f.baseCurrency) !== base) continue;
      rows.push({
        asset: base,
        kind: "futures",
        symbol: f.symbol,
        quote: f.quoteCurrency,
        status: f.status,
        priceStep: String(f.tickSize),
        quantityStep: String(f.lotSize),
        contractMultiplier: String(f.multiplier),
      });
    }
    return rows;
  };

  switch (command) {
    case "pairs":
      return report(await scan());
    case "lookup":
      return report(await lookup(required(str("base"), "--base")));
    case "networks": {
      const selected = list(str("currency"), []).map(asset);
      let rows = selected.length
        ? (await mapLimit(selected, (c) => networks(spot, c), 3)).flat()
        : await networks(spot);
      const chain = str("chain")?.toLowerCase();
      if (chain)
        rows = rows.filter(
          (r) =>
            String(r.networkId).toLowerCase() === chain ||
            String(r.network).toLowerCase() === chain,
        );
      if (values.deposits)
        rows = rows.filter((r) => r.depositsEnabled === true);
      if (values.withdrawals)
        rows = rows.filter((r) => r.withdrawalsEnabled === true);
      return report(limit(rows, selected.length ? 10000 : 100));
    }
    case "announcements": {
      const type = choice(
        str("type") ?? "latest-announcements",
        [
          "latest-announcements",
          "new-listings",
          "delistings",
          "product-updates",
          "activities",
          "maintenance-updates",
        ],
        "--type",
      );
      const max = int(str("limit"), 50, "--limit", 1, 1000);
      const found = new Map<number, Announcement>();
      const end = Date.now();
      const start =
        str("days") === undefined
          ? undefined
          : end - num(str("days"), 7, "--days", 0.01, 365) * 86_400_000;
      for (let page = 1; page <= 20 && found.size < max; page++) {
        const data = dataOf(
          await spot.getAnnouncements({
            currentPage: page,
            pageSize: Math.min(50, max),
            annType: type,
            lang: "en_US",
            ...(start !== undefined
              ? { startTime: Math.floor(start), endTime: end }
              : {}),
          }),
        );
        for (const a of data.items) found.set(a.annId, a);
        if (!data.items.length || page >= data.totalPage) break;
      }
      const search = str("search")?.toLowerCase();
      return report(
        [...found.values()]
          .filter(
            (a) =>
              !search ||
              (a.annTitle + " " + a.annDesc).toLowerCase().includes(search),
          )
          .sort((a, b) => b.cTime - a.cTime)
          .slice(0, max)
          .map((a) => ({
            time: iso(a.cTime),
            type: a.annType.join(","),
            title: a.annTitle,
            url: a.annUrl,
          })),
      );
    }
    case "listings": {
      const days = num(str("days"), 30, "--days", 0.01, 3650);
      const now = Date.now();
      const since = now - days * 86_400_000;
      const [symbols, contracts] = await Promise.all([
        spot.getSymbols().then(dataOf),
        futures.getSymbols().then(dataOf),
      ]);
      const rows: Row[] = [];
      for (const s of symbols) {
        const t = timeOf(s.tradingStartTime);
        if (t && Date.parse(t) >= since)
          rows.push({
            kind: "spot",
            symbol: s.symbol,
            time: t,
            status:
              Date.parse(t) > now
                ? "upcoming"
                : s.enableTrading
                  ? "enabled"
                  : "disabled",
          });
        else if (s.callauctionIsEnabled)
          rows.push({
            kind: "spot",
            symbol: s.symbol,
            time: null,
            status: "call auction",
          });
      }
      for (const f of contracts) {
        if (f.firstOpenDate >= since)
          rows.push({
            kind: "futures",
            symbol: f.symbol,
            time: timeOf(f.firstOpenDate),
            status: f.firstOpenDate > now ? "upcoming" : f.status,
          });
      }
      rows.sort((a, b) =>
        String(b.time ?? "").localeCompare(String(a.time ?? "")),
      );
      return report(limit(rows));
    }
    case "auctions": {
      const requested = upper("symbol");
      const symbols = requested
        ? [requested]
        : dataOf(await spot.getSymbols())
            .filter((s) => s.callauctionIsEnabled)
            .map((s) => s.symbol);
      return report(
        await mapLimit(symbols, async (symbol): Promise<Row> => {
          const a = dataOf(await spot.getCallAuctionInfo({ symbol }));
          return {
            symbol,
            estimatedPrice: nullable(a.estimatedPrice),
            estimatedSize: nullable(a.estimatedSize),
            buyOrderLow: nullable(a.buyOrderRangeLowPrice),
            buyOrderHigh: nullable(a.buyOrderRangeHighPrice),
            sellOrderLow: nullable(a.sellOrderRangeLowPrice),
            sellOrderHigh: nullable(a.sellOrderRangeHighPrice),
            time: timeOf(a.time),
          };
        }),
      );
    }
    case "round": {
      const symbol = required(upper("symbol"), "--symbol");
      const s = dataOf(await spot.getSymbol({ symbol }));
      return report([
        {
          symbol,
          ...roundedOrder(
            s,
            required(str("price"), "--price"),
            required(str("quantity"), "--quantity"),
            choice(
              str("rounding"),
              ["down", "up", "nearest"] as const,
              "--rounding",
            ),
          ),
        },
      ]);
    }
    case "snapshot": {
      const out = required(str("out"), "--out");
      if (!out.endsWith(".json"))
        throw new Error("Save snapshots as a .json file.");
      return output(await catalogue(spot, futures), { out, format: "json" });
    }
    case "compare": {
      const readSnapshot = async (file: string) =>
        snapshotIndex(JSON.parse(await readFile(file, "utf8")), file);
      const before = await readSnapshot(required(str("before"), "--before"));
      const after = str("after")
        ? await readSnapshot(str("after")!)
        : snapshotIndex(await catalogue(spot, futures), "current data");
      const kind = choice(
        str("kind"),
        ["all", "spot", "futures", "network"],
        "--kind",
      );
      return report(
        compareCatalogues(before, after).filter(
          (r) => kind === "all" || r.kind === kind,
        ),
      );
    }
    case "serve": {
      return serveDashboard(
        "KuCoin trading pairs",
        int(str("port"), 3000, "--port", 1, 65535),
        {
          pairs: (q) =>
            scan({
              quote: q.get("quote") ?? undefined,
              base: q.get("base") ?? undefined,
              search: q.get("search") ?? undefined,
            }),
          networks: async (q) => {
            const currency = q.get("currency");
            const rows = await networks(
              spot,
              currency ? asset(currency) : undefined,
            );
            return rows;
          },
        },
      );
    }
    default:
      throw new Error(usage);
  }
}

function roundedOrder(
  s: SymbolInfo,
  inputPrice: string,
  inputQuantity: string,
  mode: "down" | "up" | "nearest",
): Row {
  const price = align(inputPrice, s.priceIncrement, mode);
  const quantity = align(inputQuantity, s.baseIncrement, mode);
  const value = Number(price) * Number(quantity);
  const problems: string[] = [];
  if (!s.enableTrading) problems.push("trading disabled");
  if (Number(price) <= 0) problems.push("price is zero");
  if (Number(quantity) < Number(s.baseMinSize))
    problems.push("quantity below minimum");
  if (Number(quantity) > Number(s.baseMaxSize))
    problems.push("quantity above maximum");
  if (value < Number(s.minFunds)) problems.push("order value below minimum");
  if (value > Number(s.quoteMaxSize))
    problems.push("order value above maximum");
  return {
    price,
    quantity,
    orderValue: round(value),
    quote: s.quoteCurrency,
    valid: problems.length === 0,
    problems: problems.join("; "),
  };
}

if (
  /^kucoin-trading-pairs-api\.(ts|mts|js|mjs)$/.test(
    (process.argv[1] ?? "").split(/[\\/]/).pop() ?? "",
  )
) {
  main().catch((e: unknown) => {
    console.error(errText(e));
    process.exitCode = 1;
  });
}
