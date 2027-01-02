import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import {
  RestClientV5,
  WebsocketClient,
  type APIResponseV3,
  type DefaultLogger,
  type DeliveryRecordV5,
  type OptionInstrumentInfoV5,
  type OrderParamsV5,
  type PositionV5,
  type TickerOptionV5,
  type WSTickerOptionV5,
  type WSPublicTopicEventV5,
  type WSTradeEventV5,
} from "bybit-api";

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

interface Option {
  instrument: OptionInstrumentInfoV5;
  ticker: TickerOptionV5 | undefined;
  strike: number;
  expiry: number;
}

function result<T>(response: APIResponseV3<T>): T {
  if (response.retCode !== 0)
    throw new Error("Bybit error " + response.retCode + ": " + response.retMsg);
  return response.result;
}

async function pages<T>(
  fetchPage: (
    cursor: string | undefined,
  ) => Promise<APIResponseV3<{ list: T[]; nextPageCursor?: string }>>,
): Promise<T[]> {
  const rows: T[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = result(await fetchPage(cursor));
    rows.push(...page.list);
    cursor = page.nextPageCursor || undefined;
    if (cursor) {
      if (seen.has(cursor))
        throw new Error("Bybit repeated a pagination cursor.");
      seen.add(cursor);
    }
  } while (cursor);
  return rows;
}

const day = (time: number): string => iso(time).slice(0, 10);
const maybe = (n: number | null): number | null =>
  n === null ? null : round(n);

async function instruments(
  client: RestClientV5,
  base: string,
): Promise<OptionInstrumentInfoV5[]> {
  return pages<OptionInstrumentInfoV5>((cursor) =>
    client.getInstrumentsInfo({
      category: "option",
      baseCoin: base,
      limit: 1000,
      ...(cursor ? { cursor } : {}),
    }),
  );
}

function strikeOf(symbol: string): number {
  const strike = Number(symbol.split("-")[2]);
  if (!Number.isFinite(strike) || strike <= 0)
    throw new Error("Cannot read the strike of " + symbol + ".");
  return strike;
}

export async function loadChain(
  client: RestClientV5,
  base: string,
): Promise<Option[]> {
  const [list, tickers] = await Promise.all([
    instruments(client, base),
    client.getTickers({ category: "option", baseCoin: base }).then(result),
  ]);
  if (!list.length) throw new Error("No Bybit options found for " + base + ".");
  const bySymbol = new Map(tickers.list.map((t) => [t.symbol, t]));
  return list
    .filter((i) => i.status === "Trading")
    .map((instrument) => ({
      instrument,
      ticker: bySymbol.get(instrument.symbol),
      strike: strikeOf(instrument.symbol),
      expiry: Number(instrument.deliveryTime),
    }))
    .sort(
      (a, b) =>
        a.expiry - b.expiry ||
        a.strike - b.strike ||
        a.instrument.settleCoin.localeCompare(b.instrument.settleCoin) ||
        a.instrument.symbol.localeCompare(b.instrument.symbol),
    );
}

function selectExpiry(
  chain: Option[],
  expiry: string | undefined,
): { time: number; options: Option[] } {
  const now = Date.now();
  const times = [...new Set(chain.map((o) => o.expiry))]
    .filter((t) => t > now)
    .sort((a, b) => a - b);
  let time: number | undefined;
  if (!expiry || expiry === "nearest") time = times[0];
  else if (expiry === "all") return { time: 0, options: chain };
  else {
    time = times.find(
      (t) =>
        day(t) === expiry ||
        chain.some(
          (o) =>
            o.expiry === t &&
            o.instrument.symbol.split("-")[1] === expiry.toUpperCase(),
        ),
    );
  }
  if (time === undefined)
    throw new Error(
      "Unknown expiry. Available UTC dates: " +
        [...new Set(times.map(day))].join(", ") +
        ".",
    );
  return { time, options: chain.filter((o) => o.expiry === time) };
}

function optionRow(o: Option): Row {
  const { instrument: i, ticker: t } = o;
  const bid = nullable(t?.bid1Price);
  const ask = nullable(t?.ask1Price);
  const both = bid !== null && ask !== null && bid > 0 && ask > 0;
  const mid = both ? (bid + ask) / 2 : null;
  return {
    symbol: i.symbol,
    expiry: iso(o.expiry),
    type: i.optionsType,
    strike: o.strike,
    settlement: i.settleCoin,
    underlying: nullable(t?.underlyingPrice),
    bid,
    ask,
    spreadPercent: both && mid ? round(((ask - bid) / mid) * 100) : null,
    mark: nullable(t?.markPrice),
    impliedVolatilityPercent:
      t && Number(t.markIv) > 0 ? round(Number(t.markIv) * 100) : null,
    delta: nullable(t?.delta),
    gamma: nullable(t?.gamma),
    vega: nullable(t?.vega),
    theta: nullable(t?.theta),
    openInterest: nullable(t?.openInterest),
    volume24h: nullable(t?.volume24h),
  };
}

function groupExpiries(chain: Option[]): Map<string, Option[]> {
  const groups = new Map<string, Option[]>();
  for (const o of chain) {
    const key = o.expiry + "|" + o.instrument.settleCoin;
    const group = groups.get(key);
    if (group) group.push(o);
    else groups.set(key, [o]);
  }
  return groups;
}

const sum = (options: Option[], fn: (t: TickerOptionV5) => number): number =>
  options.reduce((total, o) => total + (o.ticker ? fn(o.ticker) : 0), 0);
const ratio = (a: number, b: number): number | null =>
  b > 0 ? round(a / b) : null;

// The settlement price with the lowest combined intrinsic value of open options.
function minimumPayout(options: Option[]): number | null {
  const strikes = [...new Set(options.map((o) => o.strike))].sort(
    (a, b) => a - b,
  );
  let best: number | null = null;
  let minimum = Infinity;
  if (sum(options, (t) => Number(t.openInterest) || 0) === 0) return null;
  for (const price of strikes) {
    let payout = 0;
    for (const o of options) {
      const oi = Number(o.ticker?.openInterest ?? 0) || 0;
      payout +=
        oi *
        Math.max(
          0,
          o.instrument.optionsType === "Call"
            ? price - o.strike
            : o.strike - price,
        );
    }
    if (payout < minimum) {
      minimum = payout;
      best = price;
    }
  }
  return best;
}

function nearest(options: Option[], price: number): Option | undefined {
  let best: Option | undefined;
  for (const o of options) {
    if (!best || Math.abs(o.strike - price) < Math.abs(best.strike - price))
      best = o;
  }
  return best;
}

function av(values: (number | null)[]): number | null {
  const present = values.filter((v): v is number => v !== null);
  return present.length
    ? round(present.reduce((a, b) => a + b, 0) / present.length)
    : null;
}

export function expiries(chain: Option[]): Row[] {
  return [...groupExpiries(chain).values()].map((options) => {
    const first = options[0]!;
    const calls = options.filter((o) => o.instrument.optionsType === "Call");
    const puts = options.filter((o) => o.instrument.optionsType === "Put");
    const quoted = options.filter(
      (o) => o.ticker && Number(o.ticker.underlyingPrice) > 0,
    );
    const underlying = quoted[0]
      ? Number(quoted[0].ticker!.underlyingPrice)
      : null;
    const iv = (o: Option | undefined): number | null =>
      o?.ticker && Number(o.ticker.markIv) > 0
        ? Number(o.ticker.markIv) * 100
        : null;
    const atmCall =
      underlying === null ? undefined : nearest(calls, underlying);
    const atmPut = underlying === null ? undefined : nearest(puts, underlying);
    const wing = (options: Option[], target: number): number | null => {
      const candidates = options.filter(
        (o) => o.ticker && nullable(o.ticker.delta) !== null && iv(o) !== null,
      );
      candidates.sort(
        (a, b) =>
          Math.abs(Number(a.ticker!.delta) - target) -
          Math.abs(Number(b.ticker!.delta) - target),
      );
      return iv(candidates[0]);
    };
    const put25 = wing(puts, -0.25);
    const call25 = wing(calls, 0.25);
    const oi = (t: TickerOptionV5) => Number(t.openInterest) || 0;
    const vol = (t: TickerOptionV5) => Number(t.volume24h) || 0;
    const callOi = sum(calls, oi),
      putOi = sum(puts, oi);
    const callVolume = sum(calls, vol),
      putVolume = sum(puts, vol);
    return {
      base: first.instrument.baseCoin,
      expiry: iso(first.expiry),
      daysToExpiry: round((first.expiry - Date.now()) / 86_400_000),
      settlement: first.instrument.settleCoin,
      contracts: options.length,
      underlying,
      atmStrike: atmCall?.strike ?? atmPut?.strike ?? null,
      atmIvPercent: av([iv(atmCall), iv(atmPut)]),
      put25IvPercent: maybe(put25),
      call25IvPercent: maybe(call25),
      skewPercent:
        put25 !== null && call25 !== null ? round(put25 - call25) : null,
      callOpenInterest: round(callOi),
      putOpenInterest: round(putOi),
      putCallOpenInterest: ratio(putOi, callOi),
      callVolume24h: round(callVolume),
      putVolume24h: round(putVolume),
      putCallVolume24h: ratio(putVolume, callVolume),
      minimumPayoutStrike: minimumPayout(options),
    };
  });
}

async function findOption(
  client: RestClientV5,
  symbol: string,
): Promise<OptionInstrumentInfoV5> {
  const data = result(
    await client.getInstrumentsInfo({ category: "option", symbol }),
  );
  return required(
    data.list.find((i) => i.symbol === symbol),
    "Bybit option " + symbol,
  );
}

async function depth(
  client: RestClientV5,
  symbol: string,
  quantity?: number,
): Promise<Row[]> {
  const book = result(
    await client.getOrderbook({ category: "option", symbol, limit: 25 }),
  );
  if (quantity === undefined) {
    const rows: Row[] = [];
    for (const [side, levels] of [
      ["bid", book.b],
      ["ask", book.a],
    ] as const) {
      let cumulative = 0;
      levels.forEach(([price, size], index) => {
        cumulative += Number(size);
        rows.push({
          symbol,
          side,
          level: index + 1,
          price: Number(price),
          size: Number(size),
          cumulative: round(cumulative),
          time: iso(book.ts),
        });
      });
    }
    return rows;
  }
  return (
    [
      ["buy", book.a],
      ["sell", book.b],
    ] as const
  ).map(([side, levels]) => {
    let remaining = quantity;
    let cost = 0;
    let last: number | null = null;
    for (const [price, size] of levels) {
      const take = Math.min(remaining, Number(size));
      if (take <= 0) continue;
      cost += take * Number(price);
      remaining -= take;
      last = Number(price);
      if (remaining <= 1e-10) break;
    }
    const filled = round(quantity - Math.max(0, remaining));
    const first = levels[0] ? Number(levels[0][0]) : null;
    const average = filled > 0 ? cost / filled : null;
    return {
      symbol,
      side,
      requested: quantity,
      available: filled,
      unfilled: Math.max(0, round(remaining)),
      cost: round(cost),
      averagePrice: maybe(average),
      worstPrice: last,
      differenceFromBestPercent:
        average !== null && first
          ? round((Math.abs(average - first) / first) * 100)
          : null,
    };
  });
}

function decimal(value: string | undefined, label: string): string {
  const v = required(value, label);
  if (!/^\d+(\.\d+)?$/.test(v) || Number(v) <= 0)
    throw new Error(label + " must be a positive decimal number.");
  return v;
}

function multiple(value: string, step: string): boolean {
  const decimals = Math.max(
    value.split(".")[1]?.length ?? 0,
    step.split(".")[1]?.length ?? 0,
  );
  const scale = (v: string): bigint => {
    const [whole, fraction = ""] = v.split(".");
    return BigInt(whole! + fraction.padEnd(decimals, "0"));
  };
  const s = scale(step);
  if (s === BigInt(0)) throw new Error("The exchange returned a zero increment.");
  return scale(value) % s === BigInt(0);
}

const usage =
  "Usage: node bybit-options-api.mts <coins|expiries|chain|details|book|trades|candles|payoff|delivery|snapshot|compare|stream|positions|settlements|order|cancel|serve> [options]";
const intervals = {
  "1": 60_000,
  "5": 300_000,
  "15": 900_000,
  "60": 3_600_000,
  "240": 14_400_000,
  D: 86_400_000,
} as const;

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function parseDate(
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
    "base",
    "expiry",
    "type",
    "strikes",
    "symbol",
    "symbols",
    "quantity",
    "price",
    "side",
    "limit",
    "format",
    "out",
    "interval",
    "seconds",
    "count",
    "input",
    "before",
    "after",
    "prices",
    "from",
    "to",
    "min-size",
    "order-id",
    "port",
    "sort",
    "min-value",
  ];
  const options: Record<string, { type: "string" | "boolean" }> = {
    testnet: { type: "boolean" },
    help: { type: "boolean" },
    execute: { type: "boolean" },
    "reduce-only": { type: "boolean" },
    "block-only": { type: "boolean" },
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
  const command = positionals[0] ?? "chain";
  if (values.help || command === "help") {
    console.log(usage);
    return;
  }
  if (positionals.length > 1) throw new Error(usage);
  const testnet = values.testnet === true;
  const client = new RestClientV5({ testnet });
  const base = (str("base") ?? "BTC").toUpperCase();
  const symbol = (): string =>
    required(str("symbol"), "--symbol").toUpperCase();
  const report = (rows: Row[]) =>
    output(rows, { out: str("out"), format: str("format") });
  const authorised = (): RestClientV5 => {
    if (process.env.BYBITTRACE)
      throw new Error("Unset BYBITTRACE to keep signed requests out of logs.");
    const prefix = testnet ? "BYBIT_TESTNET_" : "BYBIT_";
    return new RestClientV5({
      key: required(process.env[prefix + "API_KEY"], prefix + "API_KEY"),
      secret: required(
        process.env[prefix + "API_SECRET"],
        prefix + "API_SECRET",
      ),
      testnet,
      throwExceptions: true,
    });
  };

  const chain = async (
    selectedBase = base,
    expiry = str("expiry"),
  ): Promise<Row[]> => {
    const selected = selectExpiry(
      await loadChain(client, selectedBase),
      expiry,
    );
    const type = choice(str("type"), ["all", "call", "put"], "--type");
    let options = selected.options.filter(
      (o) => type === "all" || o.instrument.optionsType.toLowerCase() === type,
    );
    if (str("strikes")) {
      const count = int(str("strikes"), 10, "--strikes", 1, 1000);
      options = [...groupExpiries(options).values()].flatMap((group) => {
        const underlying = group.find((o) => o.ticker)?.ticker?.underlyingPrice;
        const strikes = [...new Set(group.map((o) => o.strike))];
        if (underlying !== undefined)
          strikes.sort(
            (a, b) =>
              Math.abs(a - Number(underlying)) -
              Math.abs(b - Number(underlying)),
          );
        const keep = new Set(strikes.slice(0, count));
        return group.filter((o) => keep.has(o.strike));
      });
    }
    let rows = options.map(optionRow);
    const sort = choice(
      str("sort"),
      ["strike", "open-interest", "volume"],
      "--sort",
    );
    if (sort !== "strike") {
      const key = sort === "volume" ? "volume24h" : "openInterest";
      rows.sort((a, b) => Number(b[key] ?? 0) - Number(a[key] ?? 0));
    }
    if (str("limit")) rows = rows.slice(0, int(str("limit"), 20, "--limit"));
    return rows;
  };

  switch (command) {
    case "coins": {
      const data = result(await client.getOptionBaseCoins());
      return report(
        data.list.map((c) => ({
          base: c.baseCoin,
          quote: c.quoteCoin,
          settlement: c.settleCoin,
          available: c.hasSymbol === 1,
        })),
      );
    }
    case "expiries": {
      const bases = list(str("base"), ["BTC"]).map((b) => b.toUpperCase());
      return report(
        (
          await mapLimit(
            bases,
            async (b) => expiries(await loadChain(client, b)),
            2,
          )
        ).flat(),
      );
    }
    case "chain":
      return report(await chain());
    case "details": {
      const s = symbol();
      const [i, tickers] = await Promise.all([
        findOption(client, s),
        client.getTickers({ category: "option", symbol: s }).then(result),
      ]);
      const ticker = tickers.list.find((t) => t.symbol === s);
      const o = {
        instrument: i,
        ticker,
        strike: strikeOf(s),
        expiry: Number(i.deliveryTime),
      };
      const underlying = nullable(ticker?.underlyingPrice);
      return report([
        {
          ...optionRow(o),
          status: i.status,
          launched: iso(Number(i.launchTime)),
          indexPrice: nullable(ticker?.indexPrice),
          intrinsicValue:
            underlying === null
              ? null
              : round(
                  Math.max(
                    0,
                    i.optionsType === "Call"
                      ? underlying - o.strike
                      : o.strike - underlying,
                  ),
                ),
          bidIvPercent:
            ticker && Number(ticker.bid1Iv) > 0
              ? round(Number(ticker.bid1Iv) * 100)
              : null,
          askIvPercent:
            ticker && Number(ticker.ask1Iv) > 0
              ? round(Number(ticker.ask1Iv) * 100)
              : null,
          tickSize: i.priceFilter.tickSize,
          minPrice: i.priceFilter.minPrice,
          maxPrice: i.priceFilter.maxPrice,
          quantityStep: i.lotSizeFilter.qtyStep,
          minQuantity: i.lotSizeFilter.minOrderQty,
          maxQuantity: i.lotSizeFilter.maxOrderQty,
        },
      ]);
    }
    case "book": {
      const quantity =
        str("quantity") === undefined
          ? undefined
          : Number(decimal(str("quantity"), "--quantity"));
      return report(await depth(client, symbol(), quantity));
    }
    case "trades": {
      const type = choice(str("type"), ["all", "call", "put"], "--type");
      const limit = int(str("limit"), 100, "--limit", 1, 1000);
      const minSize = num(str("min-size"), 0, "--min-size");
      let selected = list(str("symbols"), str("symbol") ? [symbol()] : []).map(
        (x) => x.toUpperCase(),
      );
      if (!selected.length) {
        selected = (await loadChain(client, base))
          .filter(
            (o) =>
              (type === "all" ||
                o.instrument.optionsType.toLowerCase() === type) &&
              Number(o.ticker?.volume24h ?? 0) > 0,
          )
          .sort(
            (a, b) => Number(b.ticker!.volume24h) - Number(a.ticker!.volume24h),
          )
          .slice(0, 10)
          .map((o) => o.instrument.symbol);
      }
      const trades = (
        await mapLimit(
          selected,
          async (s) =>
            result(
              await client.getPublicTradingHistory({
                category: "option",
                symbol: s,
                ...(type === "all"
                  ? {}
                  : {
                      optionType:
                        type === "call" ? ("Call" as const) : ("Put" as const),
                    }),
                limit,
              }),
            ).list,
        )
      )
        .flat()
        .sort((a, b) => Number(b.time) - Number(a.time));
      const data = { list: trades.slice(0, limit) };
      return report(
        data.list
          .filter(
            (t) =>
              Number(t.size) >= minSize &&
              (!values["block-only"] || t.isBlockTrade),
          )
          .map((t) => ({
            time: iso(Number(t.time)),
            symbol: t.symbol,
            side: t.side,
            price: Number(t.price),
            size: Number(t.size),
            impliedVolatilityPercent:
              t.iv && Number(t.iv) > 0 ? round(Number(t.iv) * 100) : null,
            indexPrice: nullable(t.iP),
            blockTrade: t.isBlockTrade,
            id: t.execId,
          })),
      );
    }
    case "candles": {
      const s = symbol();
      const interval = choice(
        str("interval") ?? "60",
        ["1", "5", "15", "60", "240", "D"] as const,
        "--interval",
      );
      const step = intervals[interval];
      const end = parseDate(str("to"), Date.now(), "--to");
      const start = parseDate(str("from"), end - 100 * step, "--from");
      if (start >= end) throw new Error("--from must be before --to.");
      const found = new Map<number, Row>();
      let cursor = end - 1;
      for (let request = 0; cursor >= start; request++) {
        if (request >= 200)
          throw new Error(
            "The date range is too large. Choose a shorter range or a longer interval.",
          );
        const data = result(
          await client.getMarkPriceKline({
            category: "option",
            symbol: s,
            interval,
            start,
            end: cursor,
            limit: 1000,
          }),
        );
        if (!data.list.length) break;
        let oldest = Infinity;
        for (const [time, open, high, low, close] of data.list) {
          const t = Number(time);
          oldest = Math.min(oldest, t);
          if (t >= start && t < end)
            found.set(t, {
              symbol: s,
              time: iso(t),
              open: Number(open),
              high: Number(high),
              low: Number(low),
              close: Number(close),
            });
        }
        if (oldest >= cursor)
          throw new Error("Bybit candle pagination did not move backwards.");
        cursor = oldest - 1;
      }
      return report(
        [...found.entries()].sort((a, b) => a[0] - b[0]).map(([, r]) => r),
      );
    }
    case "payoff": {
      const s = symbol();
      const i = await findOption(client, s);
      const premium = Number(decimal(str("price"), "--price"));
      const quantity = Number(decimal(str("quantity") ?? "1", "--quantity"));
      const side = choice(str("side"), ["buy", "sell"], "--side");
      const strike = strikeOf(s);
      const prices = list(
        str("prices"),
        [-0.2, -0.1, -0.05, 0, 0.05, 0.1, 0.2].map((p) =>
          String(round(strike * (1 + p))),
        ),
      );
      if (!prices.length)
        throw new Error("Pass at least one settlement price.");
      const call = i.optionsType === "Call";
      return report(
        prices.map((p) => {
          const settlement = num(p, 0, "--prices", 0);
          const intrinsic = Math.max(
            0,
            call ? settlement - strike : strike - settlement,
          );
          const value =
            (intrinsic - premium) * quantity * (side === "buy" ? 1 : -1);
          return {
            symbol: s,
            side,
            settlementPrice: settlement,
            intrinsicValue: round(intrinsic),
            premium,
            quantity,
            resultAtExpiry: round(value),
            breakEven: round(call ? strike + premium : strike - premium),
            settlementAsset: i.settleCoin,
          };
        }),
      );
    }
    case "delivery": {
      const data = result(
        await client.getNewDeliveryPrice({
          category: "option",
          baseCoin: base,
        }),
      );
      return report(
        data.list
          .map((d) => ({
            base,
            time: iso(Number(d.deliveryTime)),
            deliveryPrice: Number(d.deliveryPrice),
          }))
          .sort((a, b) => b.time.localeCompare(a.time))
          .slice(0, int(str("limit"), 100, "--limit")),
      );
    }
    case "snapshot": {
      const out = required(str("out"), "--out");
      if (!out.endsWith(".json"))
        throw new Error("Save snapshots as a .json file.");
      return output(await chain(base, str("expiry") ?? "all"), {
        out,
        format: "json",
      });
    }
    case "compare": {
      const readSnapshot = async (
        file: string,
      ): Promise<Map<string, Record<string, unknown>>> => {
        const data: unknown = JSON.parse(await readFile(file, "utf8"));
        if (!Array.isArray(data))
          throw new Error(file + " is not a JSON snapshot.");
        const map = new Map<string, Record<string, unknown>>();
        for (const row of data) {
          if (!object(row) || typeof row.symbol !== "string")
            throw new Error("Invalid snapshot row in " + file + ".");
          map.set(row.symbol, row);
        }
        return map;
      };
      const before = await readSnapshot(required(str("before"), "--before"));
      const after: Map<string, Record<string, unknown>> = str("after")
        ? await readSnapshot(str("after")!)
        : new Map<string, Record<string, unknown>>(
            (await chain(base, str("expiry") ?? "all")).map((r) => [
              String(r.symbol),
              r,
            ]),
          );
      const rows: Row[] = [];
      for (const s of new Set([...before.keys(), ...after.keys()])) {
        const a = before.get(s),
          b = after.get(s);
        const change = (key: string): number | null => {
          const x = nullable(a?.[key]),
            y = nullable(b?.[key]);
          return x === null || y === null ? null : round(y - x);
        };
        rows.push({
          symbol: s,
          status: !a ? "added" : !b ? "removed" : "unchanged contract",
          markBefore: nullable(a?.mark),
          markAfter: nullable(b?.mark),
          markChange: change("mark"),
          ivChangePoints: change("impliedVolatilityPercent"),
          openInterestChange: change("openInterest"),
        });
      }
      return report(
        rows.sort(
          (a, b) =>
            Math.abs(Number(b.openInterestChange ?? 0)) -
            Math.abs(Number(a.openInterestChange ?? 0)),
        ),
      );
    }
    case "positions": {
      const account = authorised();
      const positions = await pages<PositionV5>((cursor) =>
        account.getPositionInfo({
          category: "option",
          ...(str("base") ? { baseCoin: base } : {}),
          limit: 200,
          ...(cursor ? { cursor } : {}),
        }),
      );
      const open = positions.filter((p) => Number(p.size) !== 0);
      const rows: Row[] = open.map((p) => {
        const signed = (v: string | undefined): number | null => {
          const n = nullable(v);
          return n === null ? null : round(n);
        };
        return {
          symbol: p.symbol,
          side: p.side,
          size: Number(p.size),
          averagePrice: nullable(p.avgPrice),
          markPrice: nullable(p.markPrice),
          delta: signed(p.delta),
          gamma: signed(p.gamma),
          vega: signed(p.vega),
          theta: signed(p.theta),
          unrealisedPnl: nullable(p.unrealisedPnl),
        };
      });
      return report(rows);
    }
    case "settlements": {
      const account = authorised();
      const end = parseDate(str("to"), Date.now(), "--to");
      const start = parseDate(str("from"), end - 7 * 86_400_000, "--from");
      if (start >= end) throw new Error("--from must be before --to.");
      if (end - start > 7 * 86_400_000)
        throw new Error("Choose a settlement range of at most seven days.");
      const records = await pages<DeliveryRecordV5>((cursor) =>
        account.getDeliveryRecord({
          category: "option",
          startTime: start,
          endTime: end,
          ...(str("symbol") ? { symbol: symbol() } : {}),
          limit: 50,
          ...(cursor ? { cursor } : {}),
        }),
      );
      return report(
        records.map((r) => ({
          time: iso(Number(r.deliveryTime)),
          symbol: r.symbol,
          side: r.side,
          position: Number(r.position),
          strike: Number(r.strike),
          entryPrice: Number(r.entryPrice),
          deliveryPrice: Number(r.deliveryPrice),
          realisedPnl: Number(r.deliveryRpl),
        })),
      );
    }
    case "order": {
      const s = symbol();
      const i = await findOption(client, s);
      if (i.status !== "Trading") throw new Error(s + " is not trading.");
      const qty = decimal(str("quantity"), "--quantity");
      const price = decimal(str("price"), "--price");
      const side = choice(
        required(str("side"), "--side"),
        ["buy", "sell"] as const,
        "--side",
      );
      const q = Number(qty),
        p = Number(price);
      const lot = i.lotSizeFilter;
      if (
        q < Number(lot.minOrderQty) ||
        q > Number(lot.maxOrderQty) ||
        !multiple(qty, lot.qtyStep)
      )
        throw new Error(
          "Quantity must be " +
            lot.minOrderQty +
            " to " +
            lot.maxOrderQty +
            " in steps of " +
            lot.qtyStep +
            ".",
        );
      const tier = i.priceFilter.tickSizeStep?.find(
        (t) => p >= Number(t.min) && (t.max === "" || p < Number(t.max)),
      );
      const tick = tier?.tickSize ?? i.priceFilter.tickSize;
      if (
        p < Number(i.priceFilter.minPrice) ||
        p > Number(i.priceFilter.maxPrice) ||
        !multiple(price, tick)
      )
        throw new Error(
          "Price must be " +
            i.priceFilter.minPrice +
            " to " +
            i.priceFilter.maxPrice +
            " in steps of " +
            tick +
            ".",
        );
      const order: OrderParamsV5 = {
        category: "option",
        symbol: s,
        side: side === "buy" ? "Buy" : "Sell",
        orderType: "Limit",
        timeInForce: "PostOnly",
        qty,
        price,
        reduceOnly: values["reduce-only"] === true,
        orderLinkId: randomUUID().replace(/-/g, ""),
      };
      if (values.execute !== true) {
        return report([
          {
            status: "preview; no order sent",
            environment: testnet ? "testnet" : "production",
            symbol: s,
            side: order.side,
            quantity: qty,
            price,
            premium: round(q * p),
            settlementAsset: i.settleCoin,
            reduceOnly: order.reduceOnly ?? false,
          },
        ]);
      }
      const account = authorised();
      console.error("Client order ID: " + order.orderLinkId);
      try {
        const accepted = result(await account.submitOrder(order));
        return report([
          {
            status: "accepted",
            symbol: s,
            orderId: accepted.orderId,
            clientOrderId: order.orderLinkId ?? null,
          },
        ]);
      } catch (e) {
        throw new Error(
          errText(e) +
            ". Check open orders and order history for client order ID " +
            order.orderLinkId +
            " before sending another order.",
        );
      }
    }
    case "cancel": {
      const s = symbol();
      const orderId = required(str("order-id"), "--order-id");
      if (values.execute !== true)
        return report([
          { status: "preview; no cancellation sent", symbol: s, orderId },
        ]);
      const cancelled = result(
        await authorised().cancelOrder({
          category: "option",
          symbol: s,
          orderId,
        }),
      );
      return report([
        {
          status: "cancellation accepted",
          symbol: s,
          orderId: cancelled.orderId,
        },
      ]);
    }
    case "stream":
      return stream(
        list(str("symbols"), []).map((s) => s.toUpperCase()),
        base,
        testnet,
        int(str("seconds"), 60, "--seconds", 1, 86400),
        int(str("count"), Number.MAX_SAFE_INTEGER, "--count", 1),
        num(str("min-size"), 0, "--min-size"),
        str("out"),
      );
    case "serve": {
      const publicBase = (q: URLSearchParams): string =>
        (q.get("base") ?? base).toUpperCase();
      return serveDashboard(
        "Bybit options",
        int(str("port"), 3000, "--port", 1, 65535),
        {
          expiries: async (q) =>
            expiries(await loadChain(client, publicBase(q))),
          chain: (q) => chain(publicBase(q), q.get("expiry") ?? str("expiry")),
          book: (q) =>
            depth(client, required(q.get("symbol"), "symbol").toUpperCase()),
        },
      );
    }
    default:
      throw new Error(usage);
  }
}

async function stream(
  symbols: string[],
  base: string,
  testnet: boolean,
  seconds: number,
  count: number,
  minSize: number,
  out: string | undefined,
): Promise<void> {
  if (out) {
    await mkdir(dirname(out), { recursive: true });
    await writeFile(out, "", { flag: "wx" });
  }
  const quiet: DefaultLogger = {
    trace: () => {},
    info: () => {},
    error: (...args: unknown[]) => console.error(...args),
  };
  const ws = new WebsocketClient({ testnet }, quiet);

  const tickerTopics = symbols.map((s) => "tickers." + s);
  const tradeTopics = [
    ...new Set([base, ...symbols.map((s) => s.split("-")[0]!)]),
  ].map((b) => "publicTrade." + b);
  let writes = Promise.resolve();
  await new Promise<void>((resolvePromise, reject) => {
    let done = false;
    let received = 0;
    const seen = new Set<string>();
    const tickers = new Map<string, Partial<WSTickerOptionV5>>();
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
    const emit = (row: Row): void => {
      if (done) return;
      const line = JSON.stringify(row) + "\n";
      process.stdout.write(line);
      if (out)
        writes = writes
          .then(() => appendFile(out, line))
          .catch((e: unknown) => finish(e));
      if (++received >= count) stop();
    };
    ws.on("exception", (e) => console.error("WebSocket exception:", e));
    ws.on("update", (event) => {
      if (done || !("topic" in event) || !("data" in event)) return;
      if (tickerTopics.includes(event.topic)) {
        const ticker = event as WSPublicTopicEventV5<
          string,
          "snapshot" | "delta",
          Partial<WSTickerOptionV5>
        >;
        const previous =
          ticker.type === "delta" ? tickers.get(ticker.topic) ?? {} : {};
        const t: Partial<WSTickerOptionV5> = { ...previous, ...ticker.data };
        tickers.set(ticker.topic, t);
        emit({
          event: "ticker",
          time: iso(ticker.ts),
          symbol: event.topic.slice("tickers.".length),
          bid: nullable(t.bidPrice),
          ask: nullable(t.askPrice),
          mark: nullable(t.markPrice),
          impliedVolatilityPercent: t.markPriceIv
            ? round(Number(t.markPriceIv) * 100)
            : null,
          delta: nullable(t.delta),
          gamma: nullable(t.gamma),
          vega: nullable(t.vega),
          theta: nullable(t.theta),
          openInterest: nullable(t.openInterest),
        });
      } else if (tradeTopics.includes(event.topic)) {
        const trades = event as WSTradeEventV5;
        for (const t of trades.data) {
          if (seen.has(t.i)) continue;
          seen.add(t.i);
          if (seen.size > 10000) seen.delete(seen.values().next().value!);
          if (symbols.length && !symbols.includes(t.s)) continue;
          if (Number(t.v) < minSize) continue;
          emit({
            event: "trade",
            time: iso(t.T),
            symbol: t.s,
            side: t.S,
            price: Number(t.p),
            size: Number(t.v),
            impliedVolatilityPercent: t.iv ? round(Number(t.iv) * 100) : null,
            blockTrade: t.BT,
            id: t.i,
          });
        }
      }
    });
    Promise.all(
      ws.subscribeV5([...tickerTopics, ...tradeTopics], "option"),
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
  /^bybit-options-api\.(ts|mts|js|mjs)$/.test(
    (process.argv[1] ?? "").split(/[\\/]/).pop() ?? "",
  )
) {
  main().catch((e: unknown) => {
    console.error(errText(e));
    process.exitCode = 1;
  });
}
