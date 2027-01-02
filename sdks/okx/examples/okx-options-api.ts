import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { readFile } from "node:fs/promises";
import {
  RestClient,
  WebsocketClient,
  isWsDataEvent,
  type DefaultLogger,
  type Instrument,
  type Ticker,
} from "okx-api";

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

const round = (n: number): number => Number(n.toFixed(12));
const iso = (time: number): string => new Date(time).toISOString();
const errText = (e: unknown): string => {
  if (e instanceof Error) return e.message;
  if (typeof e === "object" && e !== null) {
    const row = Object.fromEntries(Object.entries(e));
    if (typeof row.msg === "string")
      return (row.code ? "OKX " + String(row.code) + ": " : "") + row.msg;
    return JSON.stringify(e);
  }
  return String(e);
};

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
  instrument: Instrument;
  ticker: Ticker | undefined;
  greeks: Record<string, unknown> | undefined;
  mark: number | null;
  openInterest: number | null;
  openInterestUsd: number | null;
}

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error("Unexpected data in the response.");
  return Object.fromEntries(Object.entries(value));
}

function keyed(values: unknown[]): Map<string, Record<string, unknown>> {
  const map = new Map<string, Record<string, unknown>>();
  for (const value of values) {
    const row = record(value);
    if (typeof row.instId === "string") map.set(row.instId, row);
  }
  return map;
}

const familyName = (value: string | undefined): string => {
  const s = (value ?? "BTC-USD").toUpperCase();
  return s.includes("-") ? s : s + "-USD";
};
const units = (i: Instrument): number =>
  Number(i.ctVal) * Number(i.ctMult || "1");
const scaled = (v: unknown, factor = 1): number | null => {
  const n = nullable(v);
  return n === null ? null : round(n * factor);
};
const product = (...values: (number | null)[]): number | null => {
  let total = 1;
  for (const v of values) {
    if (v === null) return null;
    total *= v;
  }
  return round(total);
};

async function families(client: RestClient): Promise<string[]> {
  const data: unknown[] = await client.getUnderlying({ instType: "OPTION" });
  return data.flatMap((entry) =>
    (Array.isArray(entry) ? entry : [entry]).filter(
      (v): v is string => typeof v === "string",
    ),
  );
}

// Some underlying indexes, such as SOL-USD, use a different instrument family.
async function resolveFamily(
  client: RestClient,
  requested: string,
): Promise<string> {
  try {
    const instruments = await client.getInstruments({
      instType: "OPTION",
      instFamily: requested,
    });
    if (instruments.length) return requested;
  } catch (e) {
    if (
      !(
        typeof e === "object" &&
        e !== null &&
        "code" in e &&
        String(e.code) === "51000"
      )
    )
      throw e;
  }
  const underlying = requested.replace(/_UM$/, "");
  const instruments = await client.getInstruments({
    instType: "OPTION",
    uly: underlying,
  });
  const found = [...new Set(instruments.map((i) => i.instFamily))];
  if (found.length !== 1)
    throw new Error(
      found.length
        ? "Choose an instrument family: " + found.join(", ") + "."
        : "No OKX options found for " + requested + ".",
    );
  return found[0]!;
}

export async function loadChain(
  client: RestClient,
  requested: string,
): Promise<Option[]> {
  const family = await resolveFamily(client, requested);
  const params = { instType: "OPTION" as const, instFamily: family };
  const [instruments, tickers, greeks, marks, oi] = await Promise.all([
    client.getInstruments(params),
    client.getTickers(params),
    client.getOptionMarketData({ instFamily: family }),
    client.getMarkPrice(params),
    client.getOpenInterest(params),
  ]);
  if (!instruments.length)
    throw new Error("No OKX options found for " + family + ".");
  const tickerMap = new Map(tickers.map((t) => [t.instId, t]));
  const greekMap = keyed(greeks);
  const markMap = keyed(marks);
  const oiMap = keyed(oi);
  return instruments
    .filter((i) => i.state === "live")
    .sort(
      (a, b) =>
        Number(a.expTime) - Number(b.expTime) ||
        Number(a.stk) - Number(b.stk) ||
        a.optType.localeCompare(b.optType),
    )
    .map((instrument) => ({
      instrument,
      ticker: tickerMap.get(instrument.instId),
      greeks: greekMap.get(instrument.instId),
      mark: nullable(markMap.get(instrument.instId)?.markPx),
      openInterest: nullable(oiMap.get(instrument.instId)?.oi),
      openInterestUsd: nullable(oiMap.get(instrument.instId)?.oiUsd),
    }));
}

function selectExpiry(chain: Option[], expiry = "nearest"): Option[] {
  const now = Date.now();
  if (expiry === "all") return chain;
  const times = [...new Set(chain.map((o) => Number(o.instrument.expTime)))]
    .filter((t) => t > now)
    .sort((a, b) => a - b);
  const found =
    expiry === "nearest"
      ? times[0]
      : times.find(
          (t) =>
            iso(t).slice(0, 10) === expiry ||
            iso(t).slice(2, 10).replace(/-/g, "") === expiry,
        );
  if (found === undefined)
    throw new Error(
      "Unknown expiry. Available UTC dates: " +
        [...new Set(times.map((t) => iso(t).slice(0, 10)))].join(", ") +
        ".",
    );
  return chain.filter((o) => Number(o.instrument.expTime) === found);
}

function usdPrice(o: Option, price: number | null): number | null {
  if (o.instrument.ctType === "linear") return price;
  return product(price, nullable(o.greeks?.fwdPx));
}

function optionRow(o: Option): Row {
  const { instrument: i, ticker: t, greeks: g } = o;
  const bid = nullable(t?.bidPx);
  const ask = nullable(t?.askPx);
  const mid =
    bid !== null && ask !== null && bid > 0 && ask > 0 ? (bid + ask) / 2 : null;
  return {
    instrument: i.instId,
    expiry: iso(Number(i.expTime)),
    type: i.optType === "C" ? "Call" : "Put",
    strike: Number(i.stk),
    forwardPrice: scaled(g?.fwdPx),
    settlement: i.settleCcy,
    bid,
    ask,
    spreadPercent:
      mid !== null && bid !== null && ask !== null
        ? round(((ask - bid) / mid) * 100)
        : null,
    mark: o.mark,
    markUsdPerUnit: usdPrice(o, o.mark),
    contractPremium: product(o.mark, units(i)),
    impliedVolatilityPercent: scaled(g?.markVol, 100),
    deltaBS: nullable(g?.deltaBS),
    gammaBS: nullable(g?.gammaBS),
    vegaBS: nullable(g?.vegaBS),
    thetaBS: nullable(g?.thetaBS),
    delta: nullable(g?.delta),
    gamma: nullable(g?.gamma),
    vega: nullable(g?.vega),
    theta: nullable(g?.theta),
    openInterestContracts: o.openInterest,
    openInterestUsd: o.openInterestUsd,
    volume24hContracts: nullable(t?.vol24h),
  };
}

function group(chain: Option[]): Option[][] {
  const groups = new Map<number, Option[]>();
  for (const o of chain) {
    const t = Number(o.instrument.expTime);
    const entries = groups.get(t);
    if (entries) entries.push(o);
    else groups.set(t, [o]);
  }
  return [...groups.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
}

function closest(
  options: Option[],
  distance: (o: Option) => number,
): Option | undefined {
  let best: Option | undefined;
  for (const o of options) if (!best || distance(o) < distance(best)) best = o;
  return best;
}

function total(options: Option[], fn: (o: Option) => number | null): number {
  return round(options.reduce((s, o) => s + (fn(o) ?? 0), 0));
}

function minimumPayout(options: Option[]): number | null {
  if (total(options, (o) => o.openInterest) === 0) return null;
  const strikes = [
    ...new Set(options.map((o) => Number(o.instrument.stk))),
  ].sort((a, b) => a - b);
  let best: number | null = null;
  let minimum = Infinity;
  for (const price of strikes) {
    let payout = 0;
    for (const o of options) {
      const k = Number(o.instrument.stk);
      const intrinsic = Math.max(
        0,
        o.instrument.optType === "C" ? price - k : k - price,
      );
      payout += (o.openInterest ?? 0) * units(o.instrument) * intrinsic;
    }
    if (payout < minimum) {
      minimum = payout;
      best = price;
    }
  }
  return best;
}

export function expiries(chain: Option[]): Row[] {
  return group(chain).map((options) => {
    const first = options[0]!;
    const calls = options.filter((o) => o.instrument.optType === "C");
    const puts = options.filter((o) => o.instrument.optType === "P");
    const forward = nullable(options.find((o) => o.greeks)?.greeks?.fwdPx);
    const atm = (side: Option[]): number | null => {
      if (forward === null) return null;
      const valid = side.filter((o) => nullable(o.greeks?.markVol) !== null);
      return nullable(
        closest(valid, (o) => Math.abs(Number(o.instrument.stk) - forward))
          ?.greeks?.markVol,
      );
    };
    const wing = (side: Option[], target: number): number | null => {
      const valid = side.filter(
        (o) =>
          nullable(o.greeks?.deltaBS) !== null &&
          nullable(o.greeks?.markVol) !== null,
      );
      return scaled(
        closest(valid, (o) => Math.abs(Number(o.greeks!.deltaBS) - target))
          ?.greeks?.markVol,
        100,
      );
    };
    const ivs = [atm(calls), atm(puts)].filter((v): v is number => v !== null);
    const call25 = wing(calls, 0.25);
    const put25 = wing(puts, -0.25);
    const callOi = total(calls, (o) => o.openInterest);
    const putOi = total(puts, (o) => o.openInterest);
    const callVol = total(calls, (o) => nullable(o.ticker?.vol24h));
    const putVol = total(puts, (o) => nullable(o.ticker?.vol24h));
    return {
      family: first.instrument.instFamily,
      expiry: iso(Number(first.instrument.expTime)),
      daysToExpiry: round(
        (Number(first.instrument.expTime) - Date.now()) / 86_400_000,
      ),
      contracts: options.length,
      forwardPrice: forward,
      atmIvPercent: ivs.length
        ? round((ivs.reduce((a, b) => a + b, 0) / ivs.length) * 100)
        : null,
      put25IvPercent: put25,
      call25IvPercent: call25,
      skewPercent:
        put25 !== null && call25 !== null ? round(put25 - call25) : null,
      callOpenInterest: callOi,
      putOpenInterest: putOi,
      putCallOpenInterest: callOi > 0 ? round(putOi / callOi) : null,
      callVolume24h: callVol,
      putVolume24h: putVol,
      putCallVolume24h: callVol > 0 ? round(putVol / callVol) : null,
      minimumPayoutStrike: minimumPayout(options),
    };
  });
}

async function findOption(client: RestClient, id: string): Promise<Instrument> {
  const parts = id.split("-");
  if (parts.length !== 5)
    throw new Error("Use an option ID such as BTC-USD-261231-49000-C.");
  const instruments = await client.getInstruments({
    instType: "OPTION",
    instFamily: parts.slice(0, 2).join("-"),
  });
  return required(
    instruments.find((i) => i.instId === id),
    "OKX option " + id,
  );
}

async function depth(
  client: RestClient,
  id: string,
  contracts?: number,
): Promise<Row[]> {
  const [instrument, books] = await Promise.all([
    findOption(client, id),
    client.getOrderBook({ instId: id, sz: "50" }),
  ]);
  const book = required(books[0], "order book");
  const size = units(instrument);
  if (contracts === undefined) {
    const rows: Row[] = [];
    for (const [side, levels] of [
      ["bid", book.bids],
      ["ask", book.asks],
    ] as const) {
      let cumulative = 0;
      levels.forEach(([price, quantity, , orders], index) => {
        cumulative += Number(quantity);
        rows.push({
          instrument: id,
          side,
          level: index + 1,
          price: Number(price),
          contracts: Number(quantity),
          cumulativeContracts: round(cumulative),
          orders: Number(orders),
        });
      });
    }
    return rows;
  }
  return (
    [
      ["buy", book.asks],
      ["sell", book.bids],
    ] as const
  ).map(([side, levels]) => {
    let remaining = contracts;
    let premium = 0;
    let worst: number | null = null;
    for (const [price, quantity] of levels) {
      const take = Math.min(remaining, Number(quantity));
      if (take <= 0) continue;
      premium += take * size * Number(price);
      remaining -= take;
      worst = Number(price);
      if (remaining <= 1e-10) break;
    }
    const filled = round(contracts - Math.max(0, remaining));
    return {
      instrument: id,
      side,
      requestedContracts: contracts,
      availableContracts: filled,
      unfilledContracts: Math.max(0, round(remaining)),
      underlyingUnits: round(filled * size),
      premium: round(premium),
      averagePrice: filled > 0 ? round(premium / (filled * size)) : null,
      worstPrice: worst,
      settlement: instrument.settleCcy,
    };
  });
}

const usage =
  "Usage: node okx-options-api.mts <markets|expiries|chain|details|book|trades|candles|payoff|exercise|history|snapshot|compare|stream|positions|serve> [options]";
const intervals = {
  "1m": 60_000,
  "5m": 300_000,
  "15m": 900_000,
  "1H": 3_600_000,
  "4H": 14_400_000,
  "1Dutc": 86_400_000,
} as const;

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
    "family",
    "expiry",
    "type",
    "strikes",
    "instrument",
    "instruments",
    "contracts",
    "price",
    "side",
    "limit",
    "format",
    "out",
    "interval",
    "seconds",
    "count",
    "before",
    "after",
    "prices",
    "from",
    "to",
    "min-size",
    "port",
    "sort",
    "period",
  ];
  const options: Record<string, { type: "string" | "boolean" }> = {
    demo: { type: "boolean" },
    help: { type: "boolean" },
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
  const demo = values.demo === true;
  const client = new RestClient({ demoTrading: demo });
  const family = familyName(str("family"));
  const id = (): string =>
    required(str("instrument"), "--instrument").toUpperCase();
  const type = choice(str("type"), ["all", "call", "put"], "--type");
  const report = (rows: Row[]) =>
    output(rows, { out: str("out"), format: str("format") });

  const chain = async (
    f = family,
    expiry = str("expiry"),
    all = false,
  ): Promise<Row[]> => {
    let selected = selectExpiry(
      await loadChain(client, f),
      all ? str("expiry") ?? "all" : expiry,
    ).filter(
      (o) =>
        type === "all" ||
        o.instrument.optType === (type === "call" ? "C" : "P"),
    );
    if (str("strikes")) {
      const count = int(str("strikes"), 10, "--strikes", 1, 1000);
      selected = group(selected).flatMap((entries) => {
        const forward = nullable(entries.find((o) => o.greeks)?.greeks?.fwdPx);
        const strikes = [
          ...new Set(entries.map((o) => Number(o.instrument.stk))),
        ];
        if (forward !== null)
          strikes.sort((a, b) => Math.abs(a - forward) - Math.abs(b - forward));
        const keep = new Set(strikes.slice(0, count));
        return entries.filter((o) => keep.has(Number(o.instrument.stk)));
      });
    }
    let rows = selected.map(optionRow);
    const sort = choice(
      str("sort"),
      ["strike", "open-interest", "volume"],
      "--sort",
    );
    if (sort !== "strike") {
      const key =
        sort === "volume" ? "volume24hContracts" : "openInterestContracts";
      rows.sort((a, b) => Number(b[key] ?? 0) - Number(a[key] ?? 0));
    }
    if (str("limit")) rows = rows.slice(0, int(str("limit"), 20, "--limit"));
    return rows;
  };

  switch (command) {
    case "markets": {
      const available = await families(client);
      return report(
        await mapLimit(
          available,
          async (underlying): Promise<Row> => {
            try {
              const instruments = await client.getInstruments({
                instType: "OPTION",
                uly: underlying,
              });
              const f = required(
                instruments[0],
                "OKX options for " + underlying,
              ).instFamily;
              const [index, data] = await Promise.all([
                client.getIndexTickers({ instId: underlying }),
                loadChain(client, f),
              ]);
              return {
                family: f,
                underlying,
                indexPrice: nullable(index[0]?.idxPx),
                contracts: data.length,
                expiries: new Set(data.map((o) => o.instrument.expTime)).size,
                settlement: [
                  ...new Set(data.map((o) => o.instrument.settleCcy)),
                ].join(","),
                openInterestContracts: total(data, (o) => o.openInterest),
                openInterestUsd: total(data, (o) => o.openInterestUsd),
                error: null,
              };
            } catch (e) {
              return { underlying, error: errText(e) };
            }
          },
          2,
        ),
      );
    }
    case "expiries": {
      const fs = list(str("family"), [family]).map(familyName);
      return report(
        (
          await mapLimit(
            fs,
            async (f) => expiries(await loadChain(client, f)),
            2,
          )
        ).flat(),
      );
    }
    case "chain":
      return report(await chain());
    case "details": {
      const instrument = id();
      const data = await loadChain(
        client,
        instrument.split("-").slice(0, 2).join("-"),
      );
      const o = required(
        data.find((entry) => entry.instrument.instId === instrument),
        "OKX option " + instrument,
      );
      const i = o.instrument;
      const bands: unknown[] = await client.getOptionTickBands({
        instType: "OPTION",
        instFamily: i.instFamily,
      });
      const ticks = bands.flatMap((b) => {
        const band = record(b).tickBand;
        return Array.isArray(band)
          ? band.map((entry) => {
              const t = record(entry);
              return (
                String(t.minPx) +
                " to " +
                String(t.maxPx) +
                ": " +
                String(t.tickSz)
              );
            })
          : [];
      });
      return report([
        {
          ...optionRow(o),
          contractType: i.ctType,
          underlyingPerContract: round(units(i)),
          underlyingAsset: i.ctValCcy,
          bidIvPercent: scaled(o.greeks?.bidVol, 100),
          askIvPercent: scaled(o.greeks?.askVol, 100),
          tickSize: i.tickSz,
          priceTicks: ticks.join("; "),
          lotSize: i.lotSz,
          minimumContracts: i.minSz,
          listed: iso(Number(i.listTime)),
        },
      ]);
    }
    case "book": {
      const contracts =
        str("contracts") === undefined
          ? undefined
          : num(str("contracts"), 1, "--contracts", 0.00000001);
      return report(await depth(client, id(), contracts));
    }
    case "trades": {
      const resolved = await resolveFamily(client, family);
      const data = await client.getOptionTradesByInstrument({
        instFamily: resolved,
      });
      const selected = new Set(
        list(str("instruments"), str("instrument") ? [id()] : []).map((s) =>
          s.toUpperCase(),
        ),
      );
      const min = num(str("min-size"), 0, "--min-size");
      const instruments = await client.getInstruments({
        instType: "OPTION",
        instFamily: resolved,
      });
      const byId = new Map(instruments.map((i) => [i.instId, i]));
      const rows = data
        .filter(
          (d) => type === "all" || d.optType === (type === "call" ? "C" : "P"),
        )
        .flatMap((d) => d.tradeInfo.map((t) => ({ ...t, optType: d.optType })))
        .filter(
          (t) =>
            (!selected.size || selected.has(t.instId)) && Number(t.sz) >= min,
        )
        .sort((a, b) => Number(b.ts) - Number(a.ts))
        .slice(0, int(str("limit"), 100, "--limit", 1, 1000));
      return report(
        rows.map((t) => {
          const i = byId.get(t.instId);
          return {
            time: iso(Number(t.ts)),
            instrument: t.instId,
            type: t.optType === "C" ? "Call" : "Put",
            side: t.side,
            price: Number(t.px),
            contracts: Number(t.sz),
            premium: i ? round(Number(t.px) * Number(t.sz) * units(i)) : null,
            settlement: i?.settleCcy ?? null,
            tradeId: t.tradeId,
          };
        }),
      );
    }
    case "candles": {
      const instrument = id();
      const interval = choice(
        str("interval") ?? "1H",
        ["1m", "5m", "15m", "1H", "4H", "1Dutc"] as const,
        "--interval",
      );
      const end = date(str("to"), Date.now(), "--to");
      const start = date(
        str("from"),
        end - 100 * intervals[interval],
        "--from",
      );
      if (start >= end) throw new Error("--from must be before --to.");
      const found = new Map<number, Row>();
      let cursor = end;
      for (let request = 0; cursor > start; request++) {
        if (request >= 200)
          throw new Error(
            "The date range is too large. Choose a shorter range or a longer interval.",
          );
        const data: string[][] = await client.getMarkPriceCandles({
          instId: instrument,
          bar: interval,
          after: String(cursor),
          limit: "100",
        });
        if (!data.length) break;
        let oldest = Infinity;
        for (const candle of data) {
          const t = Number(candle[0]);
          oldest = Math.min(oldest, t);
          if (t >= start && t < end)
            found.set(t, {
              instrument,
              time: iso(t),
              open: Number(candle[1]),
              high: Number(candle[2]),
              low: Number(candle[3]),
              close: Number(candle[4]),
              complete: candle[5] === undefined ? null : candle[5] === "1",
            });
        }
        if (oldest >= cursor)
          throw new Error("OKX candle pagination did not move backwards.");
        cursor = oldest;
      }
      return report(
        [...found.entries()].sort((a, b) => a[0] - b[0]).map(([, r]) => r),
      );
    }
    case "payoff": {
      const i = await findOption(client, id());
      const premium = num(required(str("price"), "--price"), 0, "--price", 0);
      const contracts = num(str("contracts"), 1, "--contracts", 0.00000001);
      const side = choice(str("side"), ["buy", "sell"], "--side");
      const strike = Number(i.stk);
      const prices = list(
        str("prices"),
        [-0.2, -0.1, -0.05, 0, 0.05, 0.1, 0.2].map((p) =>
          String(round(strike * (1 + p))),
        ),
      );
      if (!prices.length)
        throw new Error("Pass at least one settlement price.");
      const size = units(i) * contracts;
      return report(
        prices.map((p) => {
          const settlement = num(p, 0, "--prices", 0.00000001);
          const intrinsicUsd = Math.max(
            0,
            i.optType === "C" ? settlement - strike : strike - settlement,
          );
          const intrinsic =
            i.ctType === "inverse" ? intrinsicUsd / settlement : intrinsicUsd;
          const result =
            (intrinsic - premium) * size * (side === "buy" ? 1 : -1);
          return {
            instrument: i.instId,
            side,
            contracts,
            settlementPrice: settlement,
            intrinsicValue: round(intrinsic * size),
            premium: round(premium * size),
            resultAtExpiry: round(result),
            settlementAsset: i.settleCcy,
          };
        }),
      );
    }
    case "exercise": {
      const data: unknown[] = await client.getDeliveryExerciseHistory({
        instType: "OPTION",
        instFamily: await resolveFamily(client, family),
        limit: String(int(str("limit"), 5, "--limit", 1, 100)),
      });
      const rows: Row[] = [];
      for (const entry of data) {
        const e = record(entry);
        if (!Array.isArray(e.details))
          throw new Error("Unexpected OKX exercise history.");
        for (const detail of e.details) {
          const d = record(detail);
          const instrument = String(d.insId ?? d.instId ?? "");
          if (str("instrument") && instrument !== id()) continue;
          const optionType = instrument.endsWith("-C") ? "call" : "put";
          if (type !== "all" && type !== optionType) continue;
          rows.push({
            time: iso(Number(e.ts)),
            instrument,
            type: optionType === "call" ? "Call" : "Put",
            deliveryPrice: nullable(d.px),
            result: String(d.type),
          });
        }
      }
      return report(rows);
    }
    case "history": {
      const ccy = family.split("-")[0]!;
      const period = choice(str("period"), ["1D", "8H"] as const, "--period");
      const data: unknown[] = await client.getOptionsOpenInterestAndVolume({
        ccy,
        period,
      });
      return report(
        data
          .map((entry) => {
            if (!Array.isArray(entry))
              throw new Error("Unexpected OKX options history.");
            return {
              currency: ccy,
              time: iso(Number(entry[0])),
              openInterest: nullable(entry[1]),
              volume: nullable(entry[2]),
            };
          })
          .sort((a, b) => b.time.localeCompare(a.time))
          .slice(0, int(str("limit"), 100, "--limit")),
      );
    }
    case "snapshot": {
      const out = required(str("out"), "--out");
      if (!out.endsWith(".json"))
        throw new Error("Save snapshots as a .json file.");
      return output(await chain(family, undefined, true), {
        out,
        format: "json",
      });
    }
    case "compare": {
      const index = (
        data: unknown,
        label: string,
      ): Map<string, Record<string, unknown>> => {
        if (!Array.isArray(data))
          throw new Error(label + " is not a JSON snapshot.");
        return new Map(
          data.map((entry) => {
            const row = record(entry);
            return [
              String(required(row.instrument, "snapshot instrument")),
              row,
            ];
          }),
        );
      };
      const readSnapshot = async (file: string) =>
        index(JSON.parse(await readFile(file, "utf8")), file);
      const before = await readSnapshot(required(str("before"), "--before"));
      const after = str("after")
        ? await readSnapshot(str("after")!)
        : index(await chain(family, undefined, true), "current data");
      const rows: Row[] = [];
      for (const instrument of new Set([...before.keys(), ...after.keys()])) {
        const a = before.get(instrument),
          b = after.get(instrument);
        const change = (key: string): number | null => {
          const x = nullable(a?.[key]),
            y = nullable(b?.[key]);
          return x === null || y === null ? null : round(y - x);
        };
        rows.push({
          instrument,
          status: !a ? "added" : !b ? "removed" : "present in both",
          markBefore: nullable(a?.mark),
          markAfter: nullable(b?.mark),
          markChange: change("mark"),
          ivChangePoints: change("impliedVolatilityPercent"),
          openInterestChange: change("openInterestContracts"),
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
      const prefix = demo ? "OKX_DEMO_" : "OKX_";
      const env = (name: string): string =>
        required(process.env[prefix + name], prefix + name);
      const account = new RestClient({
        apiKey: env("API_KEY"),
        apiSecret: env("API_SECRET"),
        apiPass: env("API_PASSPHRASE"),
        demoTrading: demo,
      });
      const positionFamily = str("family")
        ? await resolveFamily(client, family)
        : undefined;
      const positions = await account.getPositions({
        instType: "OPTION",
        ...(str("instrument") ? { instId: id() } : {}),
      });
      return report(
        positions
          .filter(
            (p) =>
              Number(p.pos) !== 0 &&
              (!positionFamily || p.instId.startsWith(positionFamily + "-")),
          )
          .map((p) => ({
            instrument: p.instId,
            side: p.posSide,
            contracts: Number(p.pos),
            averagePrice: nullable(p.avgPx),
            markPrice: nullable(p.markPx),
            marginMode: p.mgnMode,
            optionValue: nullable(p.optVal),
            deltaBS: nullable(p.deltaBS),
            gammaBS: nullable(p.gammaBS),
            vegaBS: nullable(p.vegaBS),
            thetaBS: nullable(p.thetaBS),
            unrealisedPnl: nullable(p.upl),
            currency: p.ccy,
          })),
      );
    }
    case "stream":
      return stream(
        await resolveFamily(client, family),

        list(str("instruments"), str("instrument") ? [id()] : []).map((s) =>
          s.toUpperCase(),
        ),
        demo,
        int(str("seconds"), 60, "--seconds", 1, 86400),
        int(str("count"), Number.MAX_SAFE_INTEGER, "--count", 1),
        str("out"),
      );
    case "serve": {
      const f = (q: URLSearchParams): string =>
        familyName(q.get("family") ?? family);
      return serveDashboard(
        "OKX options",
        int(str("port"), 3000, "--port", 1, 65535),
        {
          expiries: async (q) => expiries(await loadChain(client, f(q))),
          chain: (q) => chain(f(q), q.get("expiry") ?? str("expiry")),
          book: (q) =>
            depth(
              client,
              required(q.get("instrument"), "instrument").toUpperCase(),
            ),
        },
      );
    }
    default:
      throw new Error(usage);
  }
}

async function stream(
  family: string,
  instruments: string[],
  demo: boolean,
  seconds: number,
  count: number,
  out: string | undefined,
): Promise<void> {
  for (const instrument of instruments) {
    if (!instrument.startsWith(family + "-"))
      throw new Error(
        instrument + " does not belong to " + family + ". Set --family.",
      );
  }
  if (out) {
    await mkdir(dirname(out), { recursive: true });
    await writeFile(out, "", { flag: "wx" });
  }
  const quiet: DefaultLogger = {
    trace: () => {},
    info: () => {},
    error: () => {},
  };
  const ws = new WebsocketClient({ demoTrading: demo }, quiet);
  let writes = Promise.resolve();
  await new Promise<void>((resolvePromise, reject) => {
    let done = false;
    let received = 0;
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
    ws.on("exception", (e: unknown) => {
      const message =
        typeof e === "object" && e !== null && "msg" in e
          ? String(e.msg)
          : errText(e);
      console.error("WebSocket exception:", message);
    });
    ws.on("reconnect", () => console.error("WebSocket reconnecting."));
    ws.on("update", (event) => {
      if (
        done ||
        !isWsDataEvent(event) ||
        event.arg.channel !== "opt-summary" ||
        !Array.isArray(event.data)
      )
        return;
      for (const entry of event.data) {
        if (done) break;
        const d = record(entry);
        const instrument = String(d.instId);
        if (instruments.length && !instruments.includes(instrument)) continue;
        const line =
          JSON.stringify({
            time: iso(Number(d.ts)),
            instrument,
            forwardPrice: nullable(d.fwdPx),
            impliedVolatilityPercent: scaled(d.markVol, 100),
            deltaBS: nullable(d.deltaBS),
            gammaBS: nullable(d.gammaBS),
            vegaBS: nullable(d.vegaBS),
            thetaBS: nullable(d.thetaBS),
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
      ws.subscribe({ channel: "opt-summary", instFamily: family }),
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
  /^okx-options-api\.(ts|mts|js|mjs)$/.test(
    (process.argv[1] ?? "").split(/[\\/]/).pop() ?? "",
  )
) {
  main().catch((e: unknown) => {
    console.error(errText(e));
    process.exitCode = 1;
  });
}
