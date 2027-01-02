import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { randomBytes } from "node:crypto";
import {
  RestClient,
  type FuturesCandle,
  type FuturesContract,
  type FuturesOrder,
  type FuturesSettle,
  type SubmitFuturesOrderReq,
} from "gateio-api";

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

const settles: readonly FuturesSettle[] = ["usdt", "btc", "usd1", "usd"];
const pause = (ms: number): Promise<void> =>
  new Promise((r) => setTimeout(r, ms));
const seconds = (t: number | undefined): string | null =>
  t !== undefined && t > 0 ? iso(Math.round(t * 1000)) : null;

function contractName(
  input: string | undefined,
  settle: FuturesSettle,
): string {
  const quote = settle === "btc" ? "USD" : settle.toUpperCase();
  if (!input) return "BTC_" + quote;
  const s = input.trim().toUpperCase().replace(/[-/]/g, "_");
  return s.includes("_") ? s : s + "_" + quote;
}

function valuation(
  c: Pick<FuturesContract, "type" | "quanto_multiplier">,
  contracts: number,
  price: number,
): number | null {
  if (c.type === "inverse") {
    // Inverse contracts have a face value of 1 USD per contract.
    return price > 0 ? contracts / price : null;
  }
  const multiplier = nullable(c.quanto_multiplier);
  if (multiplier === null || multiplier <= 0) return null;
  return contracts * multiplier * price;
}

async function markets(
  client: RestClient,
  settle: FuturesSettle,
): Promise<Row[]> {
  const [contracts, tickers] = await Promise.all([
    client.getFuturesContracts({ settle }),
    client.getFuturesTickers({ settle }),
  ]);
  const prices = new Map(tickers.map((t) => [t.contract, t]));
  return contracts
    .filter((c) => c.name)
    .map((c) => {
      const symbol = c.name!;
      const t = prices.get(symbol);
      const mark = nullable(t?.mark_price ?? c.mark_price);
      const index = nullable(t?.index_price ?? c.index_price);
      const funding = nullable(t?.funding_rate ?? c.funding_rate);
      const interval = c.funding_interval ?? null;
      const oi = nullable(t?.total_size ?? c.position_size);
      const value =
        oi !== null && mark !== null ? valuation(c, oi, mark) : null;
      const multiplier = nullable(c.quanto_multiplier);
      return {
        contract: symbol,
        settle,
        type: c.type ?? null,
        status: c.status ?? null,
        delisting: c.in_delisting ?? false,
        lastPrice: nullable(t?.last ?? c.last_price),
        markPrice: mark,
        indexPrice: index,
        premiumPercent:
          mark !== null && index ? round(((mark - index) / index) * 100) : null,
        fundingPercent: funding === null ? null : round(funding * 100),
        fundingIntervalHours: interval ? round(interval / 3600) : null,
        annualisedFundingPercent:
          funding !== null && interval
            ? round(funding * 100 * ((365 * 86400) / interval))
            : null,
        nextFunding: seconds(c.funding_next_apply),
        openInterestContracts: oi,
        openInterest: value === null ? null : round(value),
        volume24h: nullable(t?.volume_24h_settle),
        change24hPercent: nullable(t?.change_percentage),
        multiplier: c.type === "inverse" ? null : multiplier,
        priceStep: c.order_price_round ?? null,
        minContracts: nullable(c.order_size_min),
        maxContracts: nullable(c.order_size_max),
        maxLeverage: nullable(c.leverage_max),
      };
    });
}

const intervals: Record<string, number> = {
  "10s": 10,
  "1m": 60,
  "5m": 300,
  "15m": 900,
  "30m": 1800,
  "1h": 3600,
  "4h": 14400,
  "8h": 28800,
  "1d": 86400,
  "7d": 604800,
};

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

function decimal(value: string, label: string, allowZero = false): number {
  const n = Number(value);
  if (
    !/^\d+(\.\d+)?$/.test(value) ||
    !Number.isFinite(n) ||
    n < 0 ||
    (!allowZero && n === 0)
  )
    throw new Error(label + " must be a positive decimal number.");
  return n;
}

function floorStep(value: number, step: number): number {
  if (!(step > 0)) return value;
  const q = value / step;
  return round(Math.floor(q + 1e-8) * step);
}

const usage =
  "Usage: node gateio-futures-api.mts <markets|details|book|trades|candles|funding|stats|delivery|estimate|insurance|positions|orders|order|cancel|serve> [options]";

async function main(): Promise<void> {
  const strings = [
    "settle",
    "contract",
    "base",
    "sort",
    "limit",
    "format",
    "out",
    "depth",
    "quantity",
    "side",
    "interval",
    "from",
    "to",
    "days",
    "price",
    "leverage",
    "exit-price",
    "stop-loss",
    "take-profit",
    "order-id",
    "port",
    "size",
  ];
  const options: Record<string, { type: "string" | "boolean" }> = {
    help: { type: "boolean" },
    testnet: { type: "boolean" },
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
  const testnet = values.testnet === true;
  const client = new RestClient(testnet ? { useTestnet: true } : {});
  const settle = choice(str("settle"), settles, "--settle");
  const contract = contractName(str("contract"), settle);
  const prefix = testnet ? "GATEIO_TESTNET_" : "GATEIO_";
  const privateClient = (): RestClient =>
    new RestClient({
      apiKey: required(process.env[prefix + "API_KEY"], prefix + "API_KEY"),
      apiSecret: required(
        process.env[prefix + "API_SECRET"],
        prefix + "API_SECRET",
      ),
      useTestnet: testnet,
    });
  const report = (rows: Row[]) =>
    output(rows, { out: str("out"), format: str("format") });
  const limit = (fallback = 50, max = 1000): number =>
    int(str("limit"), fallback, "--limit", 1, max);

  const scan = async (s: FuturesSettle, base?: string): Promise<Row[]> => {
    let rows = await markets(client, s);
    if (base) {
      const bases = new Set(list(base.toUpperCase()));
      rows = rows.filter((r) => bases.has(String(r.contract).split("_")[0]!));
    }
    const sort = choice(
      str("sort"),
      [
        "volume",
        "open-interest",
        "funding",
        "lowest-funding",
        "premium",
        "symbol",
      ],
      "--sort",
    );
    rows.sort((a, b) => {
      if (sort === "symbol")
        return String(a.contract).localeCompare(String(b.contract));
      const key =
        sort === "volume"
          ? "volume24h"
          : sort === "open-interest"
            ? "openInterest"
            : sort === "premium"
              ? "premiumPercent"
              : "annualisedFundingPercent";
      let x = nullable(a[key]),
        y = nullable(b[key]);
      if (x === null) return y === null ? 0 : 1;
      if (y === null) return -1;
      if (sort === "premium") {
        x = Math.abs(x);
        y = Math.abs(y);
      }
      return sort === "lowest-funding" ? x - y : y - x;
    });
    return rows.slice(0, limit(100, 10000));
  };

  const book = async (s: FuturesSettle, name: string): Promise<Row[]> => {
    const depth = int(str("depth"), 20, "--depth", 1, 100);
    const [c, data] = await Promise.all([
      client.getFuturesContract({ settle: s, contract: name }),
      client.getFuturesOrderBook({ settle: s, contract: name, limit: depth }),
    ]);
    const rows: Row[] = [];
    for (const side of ["bid", "ask"] as const) {
      let cumulative = 0;
      for (const level of side === "bid" ? data.bids : data.asks) {
        cumulative += level.s;
        const value = valuation(c, cumulative, Number(level.p));
        rows.push({
          contract: name,
          side,
          price: Number(level.p),
          contracts: level.s,
          baseQuantity:
            c.type === "inverse"
              ? null
              : round(level.s * Number(c.quanto_multiplier ?? 0)),
          cumulativeContracts: cumulative,
          cumulativeValue: value === null ? null : round(value),
          valueCurrency:
            s === "btc" || c.type === "inverse" ? "BTC" : s.toUpperCase(),
        });
      }
    }
    const requested = str("size");
    if (requested === undefined) return rows;
    const size = decimal(requested, "--size");
    const side = choice(str("side"), ["buy", "sell"], "--side");
    let remaining = size,
      filled = 0,
      weighted = 0,
      inverseSum = 0;
    for (const level of side === "buy" ? data.asks : data.bids) {
      const take = Math.min(remaining, level.s);
      if (take <= 0) continue;
      const p = Number(level.p);
      filled += take;
      weighted += take * p;
      inverseSum += take / p;
      remaining -= take;
      if (remaining <= 1e-10) break;
    }
    const average =
      filled > 0
        ? c.type === "inverse"
          ? filled / inverseSum
          : weighted / filled
        : null;
    const best = side === "buy" ? data.asks[0] : data.bids[0];
    const reference = best ? Number(best.p) : null;
    return [
      {
        contract: name,
        side,
        requestedContracts: size,
        filledContracts: round(filled),
        unfilledContracts: round(Math.max(0, remaining)),
        bestPrice: reference,
        averagePrice: average === null ? null : round(average),
        slippagePercent:
          average !== null && reference
            ? round((Math.abs(average - reference) / reference) * 100)
            : null,
      },
    ];
  };

  const funding = async (
    s: FuturesSettle,
    selected: string[],
  ): Promise<Row[]> => {
    const end = parseTime(str("to"), Math.floor(Date.now() / 1000), "--to");
    const days = num(str("days"), 7, "--days", 0.01, 365);
    const start = parseTime(
      str("from"),
      Math.floor(end - days * 86400),
      "--from",
    );
    if (start >= end) throw new Error("--from must be before --to.");
    const result = await mapLimit(
      selected,
      async (name): Promise<Row[]> => {
        const found = new Map<number, string>();
        // Gate accepts a time range instead of limit when paging backwards.
        let to = end - 1;
        for (let page = 0; page < 100 && to >= start; page++) {
          const from = Math.max(start, to - 30 * 86400 + 1);
          const data = await client.getFundingRates({
            settle: s,
            contract: name,
            from,
            to,
          });
          for (const item of data) {
            if (item.t >= start && item.t < end) found.set(item.t, item.r);
          }
          const oldest = data.length ? Math.min(...data.map((d) => d.t)) : from;
          if (data.length >= 100 && oldest > from) {
            if (oldest - 1 >= to)
              throw new Error("Funding pagination did not advance.");
            to = oldest - 1;
          } else {
            to = from - 1;
          }
          await pause(120);
        }
        let cumulative = 0;
        return [...found.entries()]
          .sort((a, b) => a[0] - b[0])
          .map(([t, rate]) => {
            cumulative += Number(rate);
            return {
              contract: name,
              time: iso(t * 1000),
              fundingPercent: round(Number(rate) * 100),
              cumulativePercent: round(cumulative * 100),
            };
          });
      },
      2,
    );
    return result.flat();
  };

  const orderRow = (o: FuturesOrder): Row => ({
    orderId: o.id === undefined ? null : String(o.id),
    clientId: o.text ?? null,
    contract: o.contract,
    status: o.status ?? null,
    size: o.size,
    remaining: o.left ?? null,
    price: nullable(o.price),
    fillPrice: nullable(o.fill_price),
    timeInForce: o.tif ?? null,
  });

  switch (command) {
    case "markets":
      return report(await scan(settle, str("base")));
    case "details": {
      const [c, tiers] = await Promise.all([
        client.getFuturesContract({ settle, contract }),
        client.getRiskLimitTiers({ settle, contract }),
      ]);
      return report(
        tiers
          .sort((a, b) => a.tier - b.tier)
          .map((t) => ({
            contract,
            type: c.type ?? null,
            tier: t.tier,
            riskLimit: Number(t.risk_limit),
            initialMarginPercent: round(Number(t.initial_rate) * 100),
            maintenanceMarginPercent: round(Number(t.maintenance_rate) * 100),
            maxLeverage: Number(t.leverage_max),
          })),
      );
    }
    case "book":
      return report(await book(settle, contract));
    case "trades": {
      const [c, data] = await Promise.all([
        client.getFuturesContract({ settle, contract }),
        client.getFuturesTrades({ settle, contract, limit: limit(50, 1000) }),
      ]);
      return report(
        data.map((t) => {
          const value = valuation(c, Math.abs(t.size), Number(t.price));
          return {
            time: seconds(t.create_time),
            id: String(t.id),
            contract: t.contract,
            side: t.size < 0 ? "sell" : "buy",
            contracts: Math.abs(t.size),
            price: Number(t.price),
            value: value === null ? null : round(value),
            valueCurrency: c.type === "inverse" ? "BTC" : settle.toUpperCase(),
          };
        }),
      );
    }
    case "candles": {
      const interval = choice(
        str("interval"),
        ["1h", ...Object.keys(intervals).filter((k) => k !== "1h")],
        "--interval",
      );
      const step = required(intervals[interval], "interval");
      if (
        str("from") === undefined &&
        str("to") === undefined &&
        str("days") === undefined
      ) {
        const data = await client.getFuturesCandles({
          settle,
          contract,
          interval,
          limit: limit(100, 2000),
        });
        return report(candleRows(data, contract, interval));
      }
      const end = parseTime(str("to"), Math.floor(Date.now() / 1000), "--to");
      const days = num(str("days"), 7, "--days", 0.01, 365);
      const start = parseTime(
        str("from"),
        Math.floor(end - days * 86400),
        "--from",
      );
      if (start >= end) throw new Error("--from must be before --to.");
      const found = new Map<number, FuturesCandle>();
      let firstCandle = Math.ceil(start / step) * step;
      while (firstCandle < end) {
        const lastCandle = Math.min(
          firstCandle + 499 * step,
          Math.ceil(end / step) * step - step,
        );
        const data = await client.getFuturesCandles({
          settle,
          contract,
          interval,
          from: firstCandle,
          to: lastCandle,
        });
        for (const candle of data) {
          if (candle.t >= start && candle.t < end) found.set(candle.t, candle);
        }
        firstCandle = lastCandle + step;
        if (firstCandle < end) await pause(120);
      }
      return report(candleRows([...found.values()], contract, interval));
    }
    case "funding": {
      const selected = str("contract")
        ? list(str("contract")).map((s) => contractName(s, settle))
        : [contract];
      return report(await funding(settle, selected));
    }
    case "stats": {
      const interval = choice(
        str("interval"),
        ["1h", "5m", "15m", "30m", "4h", "8h", "1d"],
        "--interval",
      );
      const data = await client.getFuturesStats({
        settle,
        contract,
        interval,
        limit: limit(24, 2000),
      });
      return report(
        data
          .sort((a, b) => a.time - b.time)
          .map((d) => ({
            time: iso(d.time * 1000),
            contract,
            openInterestContracts: d.open_interest,
            openInterestUsd: nullable(d.open_interest_usd),
            longShortAccounts: nullable(d.lsr_account),
            longShortTakers: nullable(d.lsr_taker),
            topAccountsLongShort: nullable(d.top_lsr_account),
            longLiquidationsUsd: nullable(d.long_liq_usd_new ?? d.long_liq_usd),
            shortLiquidationsUsd: nullable(
              d.short_liq_usd_new ?? d.short_liq_usd,
            ),
          })),
      );
    }
    case "delivery": {
      if (settle !== "usdt")
        throw new Error("Delivery futures use --settle usdt.");
      const data = await client.getAllDeliveryContracts({ settle: "usdt" });
      const bases = new Set(list(str("base")?.toUpperCase()));
      const now = Date.now();
      return report(
        data
          .filter(
            (d) =>
              !bases.size ||
              bases.has((d.underlying ?? d.name ?? "").split("_")[0]!),
          )
          .sort((a, b) => (a.expire_time ?? 0) - (b.expire_time ?? 0))
          .slice(0, limit(100, 10000))
          .map((d) => {
            const mark = nullable(d.mark_price),
              index = nullable(d.index_price);
            const days = d.expire_time
              ? (d.expire_time * 1000 - now) / 86_400_000
              : null;
            const basis =
              mark !== null && index ? ((mark - index) / index) * 100 : null;
            return {
              contract: d.name ?? null,
              underlying: d.underlying ?? null,
              cycle: d.cycle ?? null,
              expiry: seconds(d.expire_time),
              daysToExpiry: days === null ? null : round(days),
              lastPrice: nullable(d.last_price),
              markPrice: mark,
              indexPrice: index,
              basisPercent: basis === null ? null : round(basis),
              annualisedBasisPercent:
                basis !== null && days !== null && days > 0
                  ? round((basis * 365) / days)
                  : null,
              multiplier: nullable(d.quanto_multiplier),
            };
          }),
      );
    }
    case "estimate": {
      const c = await client.getFuturesContract({ settle, contract });
      const size = decimal(required(str("size"), "--size"), "--size");
      const side = choice(str("side"), ["long", "short"], "--side");
      const entry =
        str("price") === undefined
          ? required(nullable(c.mark_price), "mark price")
          : decimal(str("price")!, "--price");
      const exit =
        str("exit-price") === undefined
          ? entry
          : decimal(str("exit-price")!, "--exit-price");
      const leverage = num(
        str("leverage"),
        1,
        "--leverage",
        1,
        Number(c.leverage_max ?? 1),
      );
      const inverse = c.type === "inverse";
      const multiplier = inverse
        ? 1
        : required(nullable(c.quanto_multiplier), "contract multiplier");
      const value = inverse ? size / entry : size * multiplier * entry;
      const direction = side === "long" ? 1 : -1;
      const pnl = inverse
        ? direction * size * (1 / entry - 1 / exit)
        : direction * size * multiplier * (exit - entry);
      const tiers = await client.getRiskLimitTiers({ settle, contract });
      const riskValue = c.type === "inverse" ? size : value;
      const tier = tiers
        .sort((a, b) => Number(a.risk_limit) - Number(b.risk_limit))
        .find((t) => riskValue <= Number(t.risk_limit));
      const maintenance = tier
        ? Number(tier.maintenance_rate)
        : Number(c.maintenance_rate ?? 0);
      const initialTierRate = tier ? Number(tier.initial_rate) : 0;
      const margin = value / leverage;
      let liquidation: number | null;
      if (inverse) {
        liquidation =
          side === "long"
            ? (entry * (1 + maintenance)) / (1 + 1 / leverage)
            : (entry * (1 - maintenance)) / (1 - 1 / leverage);
      } else {
        liquidation =
          side === "long"
            ? (entry * (1 - 1 / leverage)) / (1 - maintenance)
            : (entry * (1 + 1 / leverage)) / (1 + maintenance);
      }
      const fundingRate = Number(c.funding_rate ?? 0);
      return report([
        {
          contract,
          side,
          contracts: size,
          entryPrice: entry,
          exitPrice: exit,
          currency: inverse ? "BTC" : settle.toUpperCase(),
          positionValue: round(value),
          leverage,
          initialMargin: round(margin),
          maintenanceMargin: round(value * maintenance),
          estimatedLiquidationPrice:
            liquidation > 0 ? round(liquidation) : null,
          priceResult: round(pnl),
          nextFundingCost: round(
            direction * fundingRate * (inverse ? size / entry : value),
          ),
          permittedByTier: tier
            ? leverage <= Number(tier.leverage_max) &&
              1 / leverage + 1e-12 >= initialTierRate
            : false,
        },
      ]);
    }
    case "insurance": {
      const data = await client.getFuturesInsuranceBalanceHistory({
        settle,
        limit: limit(30, 1000),
      });
      return report(
        data
          .sort((a, b) => a.t - b.t)
          .map((d) => ({
            time: iso(d.t * 1000),
            currency: settle.toUpperCase(),
            balance: Number(d.b),
          })),
      );
    }
    case "positions": {
      const data = await privateClient().getFuturesPositions({
        settle,
        holding: true,
      });
      return report(
        data
          .filter(
            (p) => p.size && (!str("contract") || p.contract === contract),
          )
          .map((p) => ({
            contract: p.contract ?? null,
            side: Number(p.size) < 0 ? "short" : "long",
            contracts: Math.abs(Number(p.size)),
            mode: p.mode ?? null,
            leverage: nullable(p.leverage),
            entryPrice: nullable(p.entry_price),
            markPrice: nullable(p.mark_price),
            liquidationPrice: nullable(p.liq_price ?? p.liquidation_price),
            margin: nullable(p.margin),
            unrealisedPnl: nullable(p.unrealised_pnl),
            realisedPnl: nullable(p.realised_pnl),
            fundingPnl: nullable(p.pnl_fund),
          })),
      );
    }
    case "orders": {
      const data = await privateClient().getFuturesOrders({
        settle,
        status: "open",
        limit: limit(100, 100),
        ...(str("contract") ? { contract } : {}),
      });
      return report(data.map(orderRow));
    }
    case "order": {
      required(str("contract"), "--contract");
      const c = await client.getFuturesContract({ settle, contract });
      const inputSize = decimal(required(str("size"), "--size"), "--size");
      const inputPrice = decimal(required(str("price"), "--price"), "--price");
      const side = choice(
        required(str("side"), "--side"),
        ["buy", "sell"],
        "--side",
      );
      const tick = decimal(
        required(c.order_price_round, "price step"),
        "price step",
      );
      const size = c.enable_decimal ? inputSize : Math.floor(inputSize);
      const price = floorStep(inputPrice, tick);
      if (price <= 0 || size <= 0)
        throw new Error(
          "The rounded price and size must be greater than zero.",
        );
      if (
        size < Number(c.order_size_min ?? 1) ||
        size > Number(c.order_size_max ?? Number.MAX_SAFE_INTEGER)
      )
        throw new Error("Order size is outside the contract limits.");
      const reducing = values["reduce-only"] === true;
      const order: SubmitFuturesOrderReq = {
        settle,
        contract,
        size: side === "buy" ? size : -size,
        price: String(price),
        tif: "poc",
        reduce_only: reducing,
        text: "t-" + randomBytes(12).toString("hex"),
        action_mode: "RESULT",
      };
      for (const option of ["stop-loss", "take-profit"] as const) {
        const input = str(option);
        if (input === undefined) continue;
        if (reducing)
          throw new Error(
            "Do not combine --reduce-only with stop-loss or take-profit.",
          );
        const trigger = floorStep(decimal(input, "--" + option), tick);
        const below = (side === "buy") === (option === "stop-loss");
        if (trigger <= 0 || (below ? trigger >= price : trigger <= price))
          throw new Error(
            "--" + option + " is on the wrong side of the entry price.",
          );
        if (option === "stop-loss")
          order.tpsl_sl_trigger_price = String(trigger);
        else order.tpsl_tp_trigger_price = String(trigger);
      }
      const value = valuation(c, size, price);
      const preview: Row = {
        action: values.execute ? "submitted" : "preview",
        environment: testnet ? "testnet" : "production",
        contract,
        clientId: order.text ?? null,
        side,
        contracts: size,
        price: String(price),
        value: value === null ? null : round(value),
        timeInForce: "post-only",
        reduceOnly: reducing,
        stopLoss: order.tpsl_sl_trigger_price ?? null,
        takeProfit: order.tpsl_tp_trigger_price ?? null,
      };
      if (!values.execute) return report([preview]);
      try {
        const placed = await privateClient().submitFuturesOrder(order);
        return report([{ ...preview, ...orderRow(placed) }]);
      } catch (e) {
        throw new Error(
          "Order result is unknown or failed. Check client ID " +
            order.text +
            " before retrying. " +
            errText(e),
        );
      }
    }
    case "cancel": {
      const id = required(str("order-id"), "--order-id");
      if (!values.execute)
        return report([
          {
            action: "preview cancellation",
            environment: testnet ? "testnet" : "production",
            settle,
            orderId: id,
          },
        ]);
      return report([
        orderRow(
          await privateClient().cancelFuturesOrder({ settle, order_id: id }),
        ),
      ]);
    }
    case "serve": {
      const selectedSettle = (q: URLSearchParams): FuturesSettle =>
        choice(q.get("settle") ?? settle, settles, "settle");
      const selectedContract = (q: URLSearchParams, s: FuturesSettle): string =>
        contractName(
          q.get("contract") ?? (s === settle ? contract : undefined),
          s,
        );
      return serveDashboard(
        "Gate.io futures",
        int(str("port"), 3000, "--port", 1, 65535),
        {
          markets: (q) => scan(selectedSettle(q), q.get("base") ?? str("base")),
          book: (q) => {
            const s = selectedSettle(q);
            return book(s, selectedContract(q, s));
          },
          funding: (q) => {
            const s = selectedSettle(q);
            return funding(s, [selectedContract(q, s)]);
          },
        },
      );
    }
    default:
      throw new Error(usage);
  }
}

function candleRows(
  data: FuturesCandle[],
  contract: string,
  interval: string,
): Row[] {
  return [...data]
    .sort((a, b) => a.t - b.t)
    .map((k) => ({
      time: iso(k.t * 1000),
      contract,
      interval,
      open: Number(k.o),
      high: Number(k.h),
      low: Number(k.l),
      close: Number(k.c),
      volumeContracts: nullable(k.v),
      turnover: nullable(k.sum),
    }));
}

if (
  /^gateio-futures-api\.(ts|mts|js|mjs)$/.test(
    (process.argv[1] ?? "").split(/[\\/]/).pop() ?? "",
  )
) {
  main().catch((e: unknown) => {
    console.error(errText(e));
    process.exitCode = 1;
  });
}
