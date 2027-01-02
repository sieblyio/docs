import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import {
  CBAdvancedTradeClient,
  type GetAdvTradePublicProductCandlesRequest,
  type SubmitAdvTradeOrderRequest,
} from "coinbase-api";

type AdvTradePublicProduct = Awaited<
  ReturnType<CBAdvancedTradeClient["getPublicProduct"]>
>;
type AdvTradeCandle = Awaited<
  ReturnType<CBAdvancedTradeClient["getPublicProductCandles"]>
>["candles"][number];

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

const pause = (ms: number): Promise<void> =>
  new Promise((r) => setTimeout(r, ms));
const fields = (value: unknown): Map<string, unknown> =>
  new Map(
    typeof value === "object" && value !== null ? Object.entries(value) : [],
  );
const text = (value: unknown): string | null =>
  typeof value === "string" && value !== "" ? value : null;
const rn = (value: number | null): number | null =>
  value === null || !Number.isFinite(value) ? null : round(value);

async function futures(
  client: CBAdvancedTradeClient,
): Promise<AdvTradePublicProduct[]> {
  const response = await client.getPublicProducts({
    product_type: "FUTURE",
    get_all_products: true,
  });
  const found = new Map<string, AdvTradePublicProduct>();
  for (const p of response.products) {
    if (p.product_type === "FUTURE" && p.future_product_details)
      found.set(p.product_id, p);
  }
  return [...found.values()];
}

function describe(p: AdvTradePublicProduct): Row {
  const d = required(
    p.future_product_details,
    "futures details for " + p.product_id,
  );
  const extra = fields(d);
  const perp = d.perpetual_details;
  const price = nullable(p.price);
  const size = nullable(d.contract_size);
  const oi =
    nullable(extra.get("open_interest")) ?? nullable(perp?.open_interest);
  const funding =
    nullable(extra.get("funding_rate")) ?? nullable(perp?.funding_rate);
  const interval = text(extra.get("funding_interval"));
  const intervalSeconds =
    interval && /^\d+(\.\d+)?s$/.test(interval)
      ? Number(interval.slice(0, -1))
      : null;
  const fundingStyle =
    d.contract_expiry_type === "PERPETUAL" ||
    intervalSeconds !== null ||
    (/perp/i.test(d.group_description) &&
      Date.parse(d.contract_expiry) > Date.UTC(2080, 0, 1));
  const expiryTime = Date.parse(d.contract_expiry);
  const index = nullable(extra.get("index_price"));
  const intraday = fields(extra.get("intraday_margin_rate"));
  const overnight = fields(extra.get("overnight_margin_rate"));
  const pct = (v: unknown): number | null => {
    const n = nullable(v);
    return n === null ? null : round(n * 100);
  };
  return {
    product: p.product_id,
    name: d.contract_display_name || p.display_name,
    asset: d.contract_root_unit,
    kind: fundingStyle ? "perpetual-style" : "dated",
    assetClass: d.non_crypto ? "non-crypto" : "crypto",
    quote: p.quote_currency_id,
    price,
    contractSize: size,
    contractValue: price !== null && size !== null ? round(price * size) : null,
    expiry:
      fundingStyle || !Number.isFinite(expiryTime) ? null : iso(expiryTime),
    daysToExpiry:
      fundingStyle || !Number.isFinite(expiryTime)
        ? null
        : round((expiryTime - Date.now()) / 86_400_000),
    openInterestContracts: oi,
    openInterestValue:
      oi !== null && size !== null && price !== null
        ? round(oi * size * price)
        : null,
    volume24h: nullable(p.approximate_quote_24h_volume),
    change24hPercent: nullable(p.price_percentage_change_24h),
    fundingPercent: pct(funding),
    fundingIntervalHours:
      intervalSeconds === null ? null : round(intervalSeconds / 3600),
    annualisedFundingPercent:
      funding !== null && intervalSeconds
        ? round((funding * 100 * 365 * 86400) / intervalSeconds)
        : null,
    indexPrice: index,
    settlementPrice: nullable(extra.get("settlement_price")),
    intradayLongMarginPercent: pct(intraday.get("long_margin_rate")),
    intradayShortMarginPercent: pct(intraday.get("short_margin_rate")),
    overnightLongMarginPercent: pct(overnight.get("long_margin_rate")),
    overnightShortMarginPercent: pct(overnight.get("short_margin_rate")),
    sessionOpen: p.fcm_trading_session_details?.is_session_open ?? null,
    sessionCloses: p.fcm_trading_session_details?.close_time || null,
    tradingEnabled:
      !p.is_disabled && !p.trading_disabled && !p.view_only && !p.cancel_only,
    priceStep: p.price_increment || p.quote_increment,
    minContracts: nullable(p.base_min_size),
    maxContracts: nullable(p.base_max_size),
  };
}

function positive(value: string | undefined, label: string): number {
  const s = required(value, label);
  const n = Number(s);
  if (!/^\d+(\.\d+)?$/.test(s) || !Number.isFinite(n) || n <= 0)
    throw new Error(label + " must be a positive decimal number.");
  return n;
}

async function resolveProduct(
  client: CBAdvancedTradeClient,
  input: string | undefined,
): Promise<AdvTradePublicProduct> {
  const id = (input ?? "BTC").trim().toUpperCase();
  if (id.includes("-")) {
    const p = await client.getPublicProduct({ product_id: id });
    if (p.product_type !== "FUTURE" || !p.future_product_details)
      throw new Error(id + " is not a Coinbase futures product.");
    return p;
  }
  const all = (await futures(client)).filter(
    (p) =>
      p.future_product_details?.contract_root_unit.toUpperCase() === id &&
      describe(p).tradingEnabled === true,
  );
  all.sort(
    (a, b) =>
      Number(b.approximate_quote_24h_volume ?? 0) -
      Number(a.approximate_quote_24h_volume ?? 0),
  );
  if (!all[0])
    throw new Error("No Coinbase futures product found for " + id + ".");
  return all[0];
}

async function curve(
  client: CBAdvancedTradeClient,
  assets: string[],
  quote: string,
): Promise<Row[]> {
  const all = await futures(client);
  const rows: Row[] = [];
  for (const asset of assets) {
    let spot: number | null = null;
    try {
      const p = await client.getPublicProduct({
        product_id: asset + "-" + quote,
      });
      spot = nullable(p.mid_market_price) || nullable(p.price);
    } catch (e) {
      console.error(
        "Spot price unavailable for " + asset + "-" + quote + ": " + errText(e),
      );
    }
    if (spot !== null && spot <= 0) spot = null;
    const selected = all
      .map(describe)
      .filter(
        (r) => String(r.asset).toUpperCase() === asset && r.quote === quote,
      )
      .sort((a, b) => {
        if (a.kind !== b.kind) return a.kind === "perpetual-style" ? -1 : 1;
        return String(a.expiry ?? "").localeCompare(String(b.expiry ?? ""));
      });
    let previous: number | null = null;
    for (const r of selected) {
      const price = nullable(r.price);
      const days = nullable(r.daysToExpiry);
      const basis = price !== null && spot !== null ? price - spot : null;
      const percent =
        basis !== null && spot !== null ? (basis / spot) * 100 : null;
      rows.push({
        asset,
        product: r.product ?? null,
        kind: r.kind ?? null,
        expiry: r.expiry ?? null,
        daysToExpiry: days,
        futuresPrice: price,
        spotPrice: spot,
        basis: rn(basis),
        basisPercent: rn(percent),
        annualisedBasisPercent:
          percent !== null && days !== null && days > 0
            ? round((percent * 365) / days)
            : null,
        differenceFromPrevious:
          price !== null && previous !== null ? round(price - previous) : null,
      });
      if (price !== null) previous = price;
    }
  }
  return rows;
}

const intervals: Record<
  string,
  { name: GetAdvTradePublicProductCandlesRequest["granularity"]; step: number }
> = {
  "1m": { name: "ONE_MINUTE", step: 60 },
  "5m": { name: "FIVE_MINUTE", step: 300 },
  "15m": { name: "FIFTEEN_MINUTE", step: 900 },
  "30m": { name: "THIRTY_MINUTE", step: 1800 },
  "1h": { name: "ONE_HOUR", step: 3600 },
  "4h": { name: "FOUR_HOUR", step: 14400 },
  "1d": { name: "ONE_DAY", step: 86400 },
};

async function candles(
  client: CBAdvancedTradeClient,
  product: string,
  interval: string,
  start: number,
  end: number,
): Promise<Row[]> {
  const spec = required(intervals[interval], "interval");
  const found = new Map<number, AdvTradeCandle>();
  for (
    let from = Math.ceil(start / spec.step) * spec.step;
    from < end;
    from += 300 * spec.step
  ) {
    const last = Math.min(
      from + 299 * spec.step,
      Math.ceil(end / spec.step) * spec.step - spec.step,
    );
    const response = await client.getPublicProductCandles({
      product_id: product,
      start: String(from),
      end: String(last),
      granularity: spec.name,
      limit: 300,
    });
    for (const c of response.candles) {
      const t = Number(c.start);
      if (t >= start && t < end) found.set(t, c);
    }
    await pause(150);
  }
  return [...found.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([t, c]) => ({
      time: iso(t * 1000),
      product,
      interval,
      open: Number(c.open),
      high: Number(c.high),
      low: Number(c.low),
      close: Number(c.close),
      volumeContracts: Number(c.volume),
    }));
}

function parseTime(
  value: string | undefined,
  fallback: number,
  label: string,
): number {
  if (value === undefined) return fallback;
  const t = Date.parse(value);
  if (!Number.isFinite(t))
    throw new Error(label + " must be an ISO date or date and time.");
  return Math.floor(t / 1000);
}

function floorStep(value: number, step: number): number {
  if (!(step > 0)) return value;
  return round(Math.floor(value / step + 1e-8) * step);
}

const usage =
  "Usage: node coinbase-futures-api.mts <markets|details|curve|book|trades|candles|estimate|record|account|positions|orders|order|cancel|serve> [options]";

async function main(): Promise<void> {
  const strings = [
    "product",
    "asset",
    "kind",
    "sort",
    "limit",
    "format",
    "out",
    "depth",
    "quote",
    "side",
    "interval",
    "from",
    "to",
    "days",
    "price",
    "contracts",
    "exit-price",
    "stop-loss",
    "take-profit",
    "order-id",
    "port",
    "samples",
    "every",
    "expire-within",
  ];
  const options: Record<string, { type: "string" | "boolean" }> = {
    help: { type: "boolean" },
    execute: { type: "boolean" },
    "exchange-preview": { type: "boolean" },
    crypto: { type: "boolean" },
    all: { type: "boolean" },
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
  const client = new CBAdvancedTradeClient();
  const privateClient = (): CBAdvancedTradeClient =>
    new CBAdvancedTradeClient({
      apiKey: required(process.env.COINBASE_API_KEY, "COINBASE_API_KEY"),
      apiSecret: required(
        process.env.COINBASE_API_SECRET,
        "COINBASE_API_SECRET",
      ).replace(/\\n/g, "\n"),
    });
  const report = (rows: Row[]) =>
    output(rows, { out: str("out"), format: str("format") });
  const limit = (fallback = 50, max = 1000): number =>
    int(str("limit"), fallback, "--limit", 1, max);

  const scan = async (assetFilter?: string): Promise<Row[]> => {
    let rows = (await futures(client)).map(describe);
    if (!values.all) rows = rows.filter((r) => r.tradingEnabled === true);
    const assets = new Set(list((assetFilter ?? str("asset"))?.toUpperCase()));
    if (assets.size)
      rows = rows.filter((r) => assets.has(String(r.asset).toUpperCase()));
    const kind = choice(
      str("kind"),
      ["all", "dated", "perpetual-style"],
      "--kind",
    );
    if (kind !== "all") rows = rows.filter((r) => r.kind === kind);
    if (values.crypto) rows = rows.filter((r) => r.assetClass === "crypto");
    if (str("expire-within") !== undefined) {
      const days = num(str("expire-within"), 7, "--expire-within", 0, 3650);
      rows = rows.filter(
        (r) =>
          r.daysToExpiry !== null &&
          Number(r.daysToExpiry) >= 0 &&
          Number(r.daysToExpiry) <= days,
      );
    }
    const sort = choice(
      str("sort"),
      [
        "volume",
        "open-interest",
        "funding",
        "lowest-funding",
        "expiry",
        "symbol",
      ],
      "--sort",
    );
    rows.sort((a, b) => {
      if (sort === "symbol")
        return String(a.product).localeCompare(String(b.product));
      const key =
        sort === "volume"
          ? "volume24h"
          : sort === "open-interest"
            ? "openInterestValue"
            : sort === "expiry"
              ? "daysToExpiry"
              : "annualisedFundingPercent";
      const x = nullable(a[key]),
        y = nullable(b[key]);
      if (x === null) return y === null ? 0 : 1;
      if (y === null) return -1;
      return sort === "lowest-funding" || sort === "expiry" ? x - y : y - x;
    });
    return rows.slice(0, limit(100, 10000));
  };

  const book = async (input?: string): Promise<Row[]> => {
    const p = await resolveProduct(client, input);
    const d = required(p.future_product_details, "futures details");
    const size = Number(d.contract_size);
    const depth = int(str("depth"), 20, "--depth", 1, 1000);
    const { pricebook } = await client.getPublicProductBook({
      product_id: p.product_id,
      limit: depth,
    });
    const rows: Row[] = [];
    for (const side of ["bid", "ask"] as const) {
      let cumulative = 0;
      for (const level of side === "bid" ? pricebook.bids : pricebook.asks) {
        cumulative += Number(level.size);
        rows.push({
          product: p.product_id,
          side,
          price: Number(level.price),
          contracts: Number(level.size),
          cumulativeContracts: round(cumulative),
          cumulativeAssetQuantity: round(cumulative * size),
        });
      }
    }
    if (str("contracts") === undefined) return rows;
    const requested = positive(str("contracts"), "--contracts");
    const side = choice(str("side"), ["buy", "sell"], "--side");
    const levels = side === "buy" ? pricebook.asks : pricebook.bids;
    let remaining = requested,
      filled = 0,
      weighted = 0;
    for (const level of levels) {
      const take = Math.min(remaining, Number(level.size));
      if (take <= 0) continue;
      filled += take;
      weighted += take * Number(level.price);
      remaining -= take;
      if (remaining <= 1e-10) break;
    }
    const average = filled ? weighted / filled : null;
    const best = levels[0] ? Number(levels[0].price) : null;
    return [
      {
        product: p.product_id,
        side,
        requestedContracts: requested,
        filledContracts: round(filled),
        unfilledContracts: round(Math.max(0, remaining)),
        bestPrice: best,
        averagePrice: rn(average),
        slippagePercent:
          average !== null && best
            ? round((Math.abs(average - best) / best) * 100)
            : null,
      },
    ];
  };

  switch (command) {
    case "markets":
      return report(await scan());
    case "details":
      return report([describe(await resolveProduct(client, str("product")))]);
    case "curve":
      return report(
        await curve(
          client,
          list(str("asset")?.toUpperCase(), ["BTC"]),
          (str("quote") ?? "USD").toUpperCase(),
        ),
      );
    case "book":
      return report(await book(str("product")));
    case "trades": {
      const p = await resolveProduct(client, str("product"));
      const size = Number(
        required(p.future_product_details, "futures details").contract_size,
      );
      const data = await client.getPublicMarketTrades({
        product_id: p.product_id,
        limit: limit(50, 1000),
      });
      return report(
        data.trades.map((t) => ({
          time: t.time,
          id: t.trade_id,
          product: t.product_id,
          reportedSide: t.side,
          price: Number(t.price),
          contracts: Number(t.size),
          assetQuantity: round(Number(t.size) * size),
          value: round(Number(t.size) * size * Number(t.price)),
          currency: p.quote_currency_id,
        })),
      );
    }
    case "candles": {
      const p = await resolveProduct(client, str("product"));
      const interval = choice(
        str("interval"),
        ["1h", ...Object.keys(intervals).filter((k) => k !== "1h")],
        "--interval",
      );
      const end = parseTime(str("to"), Math.floor(Date.now() / 1000), "--to");
      const days = num(str("days"), 2, "--days", 0.01, 365);
      const start = parseTime(
        str("from"),
        Math.floor(end - days * 86400),
        "--from",
      );
      if (start >= end) throw new Error("--from must be before --to.");
      return report(await candles(client, p.product_id, interval, start, end));
    }
    case "estimate": {
      const p = await resolveProduct(client, str("product"));
      const r = describe(p);
      const side = choice(str("side"), ["long", "short"], "--side");
      const size = required(nullable(r.contractSize), "contract size");
      const entry =
        str("price") === undefined
          ? required(nullable(r.price), "current price")
          : positive(str("price"), "--price");
      const exit =
        str("exit-price") === undefined
          ? entry
          : positive(str("exit-price"), "--exit-price");
      const count = positive(str("contracts"), "--contracts");
      const value = count * size * entry;
      const intraday = nullable(
        side === "long"
          ? r.intradayLongMarginPercent
          : r.intradayShortMarginPercent,
      );
      const overnight = nullable(
        side === "long"
          ? r.overnightLongMarginPercent
          : r.overnightShortMarginPercent,
      );
      const direction = side === "long" ? 1 : -1;
      const funding = nullable(r.fundingPercent);
      const hours = nullable(r.fundingIntervalHours);
      return report([
        {
          product: p.product_id,
          side,
          contracts: count,
          assetQuantity: round(count * size),
          asset: r.asset ?? null,
          currency: p.quote_currency_id,
          entryPrice: entry,
          exitPrice: exit,
          positionValue: round(value),
          intradayMargin:
            intraday === null ? null : round((value * intraday) / 100),
          overnightMargin:
            overnight === null ? null : round((value * overnight) / 100),
          priceResult: round(direction * count * size * (exit - entry)),
          fundingCost24h:
            funding !== null && hours
              ? round((((direction * value * funding) / 100) * 24) / hours)
              : null,
        },
      ]);
    }
    case "record": {
      const out = required(str("out"), "--out");
      if (!out.endsWith(".jsonl"))
        throw new Error("Record data to a .jsonl file.");
      const samples = int(str("samples"), 10, "--samples", 1, 100000);
      const every = num(str("every"), 30, "--every", 5, 86400);
      const assets = new Set(list(str("asset")?.toUpperCase(), ["BTC", "ETH"]));
      await mkdir(dirname(out), { recursive: true });
      await writeFile(out, "", { flag: "wx" });
      let stopped = false;
      const stop = (): void => {
        stopped = true;
      };
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
      let count = 0;
      try {
        for (let i = 0; i < samples && !stopped; i++) {
          const time = iso(Date.now());
          const rows = (await futures(client))
            .map(describe)
            .filter((r) => assets.has(String(r.asset).toUpperCase()))
            .map((r) => ({
              time,
              product: r.product ?? null,
              price: r.price ?? null,
              openInterestContracts: r.openInterestContracts ?? null,
              openInterestValue: r.openInterestValue ?? null,
              fundingPercent: r.fundingPercent ?? null,
              volume24h: r.volume24h ?? null,
            }));
          await appendFile(
            out,
            rows.map((r) => JSON.stringify(r) + "\n").join(""),
          );
          count += rows.length;
          if (i + 1 < samples) {
            const until = Date.now() + every * 1000;
            while (!stopped && Date.now() < until)
              await pause(Math.min(500, Math.max(0, until - Date.now())));
          }
        }
      } finally {
        process.removeListener("SIGINT", stop);
        process.removeListener("SIGTERM", stop);
      }
      console.error("Saved " + count + " rows to " + out);
      return;
    }
    case "account": {
      const { balance_summary: b } =
        await privateClient().getFuturesBalanceSummary();
      return report(
        Object.entries(b).flatMap(([name, value]): Row[] => {
          const m = fields(value);
          if (!m.has("value")) return [];
          return [
            {
              name,
              value: nullable(m.get("value")),
              currency: text(m.get("currency")),
            },
          ];
        }),
      );
    }
    case "positions": {
      const { positions } = await privateClient().getFuturesPositions();
      return report(
        positions.map((p) => ({
          product: p.product_id,
          side: p.side,
          contracts: Number(p.number_of_contracts),
          entryPrice: nullable(p.avg_entry_price),
          currentPrice: nullable(p.current_price),
          unrealisedPnl: nullable(p.unrealized_pnl),
          dailyRealisedPnl: nullable(p.daily_realized_pnl),
          expiration: p.expiration_time || null,
        })),
      );
    }
    case "orders": {
      const auth = privateClient();
      const max = limit(100, 10000);
      const rows: Row[] = [];
      const seen = new Set<string>();
      let cursor: string | undefined;
      do {
        const page = await auth.getOrders({
          product_type: "FUTURE",
          order_status: ["OPEN"],
          limit: Math.min(100, max - rows.length),
          ...(cursor ? { cursor } : {}),
          ...(str("product")
            ? { product_ids: [str("product")!.toUpperCase()] }
            : {}),
        });
        for (const o of page.orders) {
          rows.push({
            orderId: o.order_id,
            clientId: o.client_order_id,
            product: o.product_id,
            side: o.side,
            status: o.status,
            price: nullable(o.order_configuration.limit_limit_gtc?.limit_price),
            filled: nullable(o.filled_size),
            averageFillPrice: nullable(o.average_filled_price),
            created: o.created_time,
          });
          if (rows.length >= max) break;
        }
        cursor = page.has_next ? page.cursor : undefined;
        if (cursor) {
          if (seen.has(cursor))
            throw new Error("Coinbase returned a repeated orders cursor.");
          seen.add(cursor);
        }
      } while (cursor && rows.length < max);
      return report(rows);
    }
    case "order": {
      const id = required(str("product"), "--product").toUpperCase();
      if (!id.includes("-"))
        throw new Error("Use a full futures product ID for orders.");
      if (values.execute && values["exchange-preview"])
        throw new Error("Use either --execute or --exchange-preview.");
      const p = await resolveProduct(client, id);
      const info = describe(p);
      if (!info.tradingEnabled)
        throw new Error("Trading is not enabled for " + id + ".");
      const side = choice(
        required(str("side"), "--side"),
        ["buy", "sell"],
        "--side",
      );
      const tick = positive(String(info.priceStep), "price step");
      const count = floorStep(
        positive(str("contracts"), "--contracts"),
        Number(p.base_increment) || 1,
      );
      const price = floorStep(positive(str("price"), "--price"), tick);
      if (
        price <= 0 ||
        count <= 0 ||
        count < Number(p.base_min_size) ||
        count > Number(p.base_max_size)
      )
        throw new Error(
          "The rounded price or size is outside the contract limits.",
        );
      const order: SubmitAdvTradeOrderRequest = {
        client_order_id: randomUUID(),
        product_id: id,
        side: side === "buy" ? "BUY" : "SELL",
        order_configuration: {
          limit_limit_gtc: {
            base_size: String(count),
            limit_price: String(price),
            post_only: true,
          },
        },
      };
      if (str("stop-loss") !== undefined || str("take-profit") !== undefined) {
        const stop = floorStep(positive(str("stop-loss"), "--stop-loss"), tick);
        const take = floorStep(
          positive(str("take-profit"), "--take-profit"),
          tick,
        );
        const valid =
          stop > 0 &&
          take > 0 &&
          (side === "buy"
            ? stop < price && take > price
            : stop > price && take < price);
        if (!valid)
          throw new Error(
            "Stop-loss and take-profit must be on opposite sides of the entry price.",
          );
        order.attached_order_configuration = {
          trigger_bracket_gtc: {
            base_size: String(count),
            limit_price: String(take),
            stop_trigger_price: String(stop),
          },
        };
      }
      const preview: Row = {
        action: "preview",
        product: id,
        clientId: order.client_order_id ?? null,
        side,
        contracts: count,
        price,
        value: round(count * price * Number(info.contractSize)),
        currency: p.quote_currency_id,
        timeInForce: "post-only",
        stopLoss:
          order.attached_order_configuration?.trigger_bracket_gtc
            ?.stop_trigger_price ?? null,
        takeProfit:
          order.attached_order_configuration?.trigger_bracket_gtc
            ?.limit_price ?? null,
      };
      if (values["exchange-preview"]) {
        const result = await privateClient().previewOrder({
          product_id: id,
          side: order.side,
          order_configuration: order.order_configuration,
        });
        return report([
          {
            ...preview,
            action: "exchange preview without attached exit orders",
            orderTotal: nullable(result.order_total),
            margin: nullable(result.order_margin_total),
            errors: (result.errs ?? []).join(", "),
            warnings: (result.warning ?? []).join(", "),
          },
        ]);
      }
      if (!values.execute) return report([preview]);
      const auth = privateClient();
      const result = await auth.submitOrder(order);
      if (!result.success) {
        throw new Error(
          "Coinbase rejected the order: " +
            (result.error_response?.message ||
              result.error_response?.error ||
              "unknown error"),
        );
      }
      return report([
        {
          ...preview,
          action: "submitted",
          orderId: result.success_response?.order_id ?? null,
        },
      ]);
    }
    case "cancel": {
      const ids = list(required(str("order-id"), "--order-id"));
      if (!ids.length) throw new Error("Missing --order-id.");
      if (!values.execute)
        return report(
          ids.map((orderId) => ({ action: "preview cancellation", orderId })),
        );
      const result = await privateClient().cancelOrders({ order_ids: ids });
      await report(
        result.results.map((r) => ({
          orderId: r.order_id,
          cancelled: r.success,
          reason: r.failure_reason || null,
        })),
      );
      if (result.results.some((r) => !r.success)) process.exitCode = 1;
      return;
    }
    case "serve":
      return serveDashboard(
        "Coinbase futures",
        int(str("port"), 3000, "--port", 1, 65535),
        {
          markets: (q) => scan(q.get("asset") ?? undefined),
          curve: (q) =>
            curve(
              client,
              list((q.get("asset") ?? str("asset") ?? "BTC").toUpperCase()),
              (q.get("quote") ?? str("quote") ?? "USD").toUpperCase(),
            ),
          book: (q) => book(q.get("product") ?? str("product")),
        },
      );
    default:
      throw new Error(usage);
  }
}

if (
  /^coinbase-futures-api\.(ts|mts|js|mjs)$/.test(
    (process.argv[1] ?? "").split(/[\\/]/).pop() ?? "",
  )
) {
  main().catch((e: unknown) => {
    console.error(errText(e));
    process.exitCode = 1;
  });
}
