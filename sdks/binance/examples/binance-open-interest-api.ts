import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname } from "node:path";
import { parseArgs } from "node:util";
import { readFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import {
  CoinMClient,
  USDMClient,
  WebsocketClient,
  isWsFormattedForceOrder,
  type FuturesDataPaginatedParams,
} from "binance";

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
const errText = (e: unknown): string => {
  if (e instanceof Error) return e.message;
  if (typeof e === "object" && e !== null) {
    const status = "status" in e ? " (HTTP " + String(e.status) + ")" : "";
    const data =
      "data" in e && e.data
        ? ": " + (typeof e.data === "string" ? e.data : JSON.stringify(e.data))
        : "";
    return "Request failed" + status + data;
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

const periods = {
  "5m": 300_000,
  "15m": 900_000,
  "30m": 1_800_000,
  "1h": 3_600_000,
  "2h": 7_200_000,
  "4h": 14_400_000,
  "6h": 21_600_000,
  "12h": 43_200_000,
  "1d": 86_400_000,
} as const satisfies Record<FuturesDataPaginatedParams["period"], number>;
type Period = keyof typeof periods;
const periodNames = Object.keys(periods).filter((p): p is Period =>
  Object.prototype.hasOwnProperty.call(periods, p),
);

type SeriesPoint = { timestamp: number; fields: Record<string, unknown> };

function parseSeries(data: unknown, label: string): SeriesPoint[] {
  if (!Array.isArray(data))
    throw new Error("Unexpected response from " + label + ".");
  return data.map((item: unknown): SeriesPoint => {
    if (typeof item !== "object" || item === null || !("timestamp" in item))
      throw new Error("Unexpected item from " + label + ".");
    const timestamp = Number(item.timestamp);
    if (!Number.isFinite(timestamp))
      throw new Error("Invalid timestamp from " + label + ".");
    return { timestamp, fields: Object.fromEntries(Object.entries(item)) };
  });
}

const pct = (now: number | null, before: number | null): number | null =>
  now === null || before === null || before === 0
    ? null
    : round(((now - before) / before) * 100);

function date(
  value: string | undefined,
  fallback: number,
  label: string,
): number {
  if (value === undefined) return fallback;
  const t = Date.parse(value);
  if (!Number.isFinite(t))
    throw new Error(label + " must be an ISO date or timestamp.");
  if (/^\d{4}-\d{2}-\d{2}$/.test(value) && iso(t).slice(0, 10) !== value)
    throw new Error(label + " is not a valid date.");
  return t;
}

async function paginate(
  fetchPage: (p: {
    startTime: number;
    endTime: number;
    limit: number;
  }) => Promise<unknown>,
  start: number,
  end: number,
  label: string,
  step: number,
): Promise<SeriesPoint[]> {
  const rows = new Map<number, SeriesPoint>();
  // Some series return the newest records in a range and others the oldest.
  // Keep each window shorter than the 500-record response limit.
  for (let cursor = start; cursor <= end; cursor += 498 * step) {
    const windowEnd = Math.min(end, cursor + 498 * step - 1);
    const data = parseSeries(
      await fetchPage({ startTime: cursor, endTime: windowEnd, limit: 500 }),
      label,
    );
    for (const p of data)
      if (p.timestamp >= start && p.timestamp <= end) rows.set(p.timestamp, p);
  }
  return [...rows.values()].sort((a, b) => a.timestamp - b.timestamp);
}

export async function current(
  client: USDMClient,
  symbol: string,
): Promise<Row> {
  const [oi, mark, ticker, ratio, taker] = await Promise.all([
    client.getOpenInterest({ symbol }),
    client.getMarkPrice({ symbol }),
    client.get24hrChangeStatistics({ symbol }),
    client.getGlobalLongShortAccountRatio({ symbol, period: "5m", limit: 1 }),
    client.getTakerBuySellVolume({ symbol, period: "5m", limit: 1 }),
  ]);
  const r = parseSeries(ratio, "long/short ratio")[0]?.fields;
  const t = parseSeries(taker, "taker volume")[0]?.fields;
  const openInterest = Number(oi.openInterest);
  const markPrice = Number(mark.markPrice);
  const indexPrice = Number(mark.indexPrice);
  return {
    symbol,
    time: iso(oi.time),
    openInterest,
    markPrice,
    openInterestValue: round(openInterest * markPrice),
    indexPrice,
    premiumPercent: pct(markPrice, indexPrice),
    priceChange24hPercent: Number(ticker.priceChangePercent),
    fundingRate: nullable(mark.lastFundingRate),
    nextFundingTime: mark.nextFundingTime ? iso(mark.nextFundingTime) : null,
    longAccounts: nullable(r?.longAccount),
    shortAccounts: nullable(r?.shortAccount),
    longShortRatio: nullable(r?.longShortRatio),
    takerBuySellRatio: nullable(t?.buySellRatio),
  };
}

export async function history(
  client: USDMClient,
  symbol: string,
  period: Period,
  start: number,
  end: number,
): Promise<Row[]> {
  const step = periods[period];
  const get = (
    label: string,
    fn: (p: FuturesDataPaginatedParams) => Promise<unknown>,
  ) =>
    paginate(
      (p) => fn({ symbol, period, ...p }),
      start,
      end,
      label,
      periods[period],
    );

  const oi = await get("open interest", (p) =>
    client.getOpenInterestStatistics(p),
  );
  const global = await get("global long/short ratio", (p) =>
    client.getGlobalLongShortAccountRatio(p),
  );
  const topAccounts = await get("top trader accounts", (p) =>
    client.getTopTradersLongShortAccountRatio(p),
  );
  const topPositions = await get("top trader positions", (p) =>
    client.getTopTradersLongShortPositionRatio(p),
  );
  const taker = await get("taker volume", (p) =>
    client.getTakerBuySellVolume(p),
  );

  const info = await client.getExchangeInfo();
  const contract = required(
    info.symbols.find((s) => s.symbol === symbol),
    "Binance USD-M contract " + symbol,
  );
  const basisType = contract.contractType;
  let basis: SeriesPoint[] = [];
  if (
    basisType === "PERPETUAL" ||
    basisType === "CURRENT_QUARTER" ||
    basisType === "NEXT_QUARTER"
  ) {
    basis = await paginate(
      (p) =>
        client.getBasis({
          pair: contract.pair,
          contractType: basisType,
          period,
          ...p,
        }),
      start,
      end,
      "basis",
      periods[period],
    );
  }

  const index = (data: SeriesPoint[]) =>
    new Map(data.map((p) => [p.timestamp, p.fields]));
  const gi = index(global);
  const ta = index(topAccounts);
  const tp = index(topPositions);
  const tv = index(taker);
  const ba = index(basis);
  let previous: number | null = null;
  return oi.map(({ timestamp, fields }): Row => {
    const value = nullable(fields.sumOpenInterest);
    const change = pct(value, previous);
    previous = value;
    return {
      time: iso(timestamp),
      symbol,
      openInterest: value,
      openInterestValue: nullable(fields.sumOpenInterestValue),
      changePercent: change,
      longShortRatio: nullable(gi.get(timestamp)?.longShortRatio),
      longAccounts: nullable(gi.get(timestamp)?.longAccount),
      shortAccounts: nullable(gi.get(timestamp)?.shortAccount),
      topAccountRatio: nullable(ta.get(timestamp)?.longShortRatio),
      topPositionRatio: nullable(tp.get(timestamp)?.longShortRatio),
      takerBuySellRatio: nullable(tv.get(timestamp)?.buySellRatio),
      takerBuyVolume: nullable(tv.get(timestamp)?.buyVol),
      takerSellVolume: nullable(tv.get(timestamp)?.sellVol),
      basis: nullable(ba.get(timestamp)?.basis),
      basisRate: nullable(ba.get(timestamp)?.basisRate),
    };
  });
}

export function summarise(
  rows: Row[],
  group: "none" | "day" | "symbol" = "none",
): Row[] {
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const symbol = String(row.symbol);
    const key =
      group === "day" ? symbol + " " + String(row.time).slice(0, 10) : symbol;
    const g = groups.get(key) ?? [];
    g.push(row);
    groups.set(key, g);
  }
  return [...groups].map(([groupName, items]): Row => {
    const sorted = [...items].sort((a, b) =>
      String(a.time).localeCompare(String(b.time)),
    );
    const values = sorted.map((r) => Number(r.openInterest));
    const first = sorted[0]!;
    const last = sorted[sorted.length - 1]!;
    let maxIncrease = 0;
    let maxDecrease = 0;
    for (let i = 1; i < values.length; i++) {
      const change = pct(values[i]!, values[i - 1]!) ?? 0;
      maxIncrease = Math.max(maxIncrease, change);
      maxDecrease = Math.min(maxDecrease, change);
    }
    return {
      group: groupName,
      from: first.time!,
      to: last.time!,
      points: sorted.length,
      firstOpenInterest: values[0]!,
      lastOpenInterest: values[values.length - 1]!,
      minOpenInterest: Math.min(...values),
      maxOpenInterest: Math.max(...values),
      changePercent: pct(values[values.length - 1]!, values[0]!),
      firstValue: first.openInterestValue!,
      lastValue: last.openInterestValue!,
      maxIncreasePercent: maxIncrease,
      maxDecreasePercent: maxDecrease,
      takerBuyVolume: round(
        sorted.reduce((s, r) => s + Number(r.takerBuyVolume ?? 0), 0),
      ),
      takerSellVolume: round(
        sorted.reduce((s, r) => s + Number(r.takerSellVolume ?? 0), 0),
      ),
    };
  });
}

export async function coinM(
  client: CoinMClient,
  pairs: string[],
  period: Period,
  limit: number,
): Promise<Row[]> {
  const info = await client.getExchangeInfo();
  const result = await mapLimit(pairs, async (pair): Promise<Row[]> => {
    const contract = required(
      info.symbols.find(
        (s) => s.pair === pair && s.contractType === "PERPETUAL",
      ),
      "COIN-M perpetual pair " + pair,
    );
    const baseParams: FuturesDataPaginatedParams = {
      symbol: contract.symbol,
      period,
      limit,
    };
    const oiParams: FuturesDataPaginatedParams & { pair: string } = {
      ...baseParams,
      pair,
      contractType: "PERPETUAL",
    };
    const ratioParams: FuturesDataPaginatedParams & { pair: string } = {
      ...baseParams,
      pair,
    };
    const [currentOi, mark, stats, ratios] = await Promise.all([
      client.getOpenInterest({ symbol: contract.symbol }),
      client.getMarkPrice({ symbol: contract.symbol }),
      client.getOpenInterestStatistics(oiParams),
      client.getGlobalLongShortAccountRatio(ratioParams),
    ]);
    const markPrice = Array.isArray(mark)
      ? required(
          mark.find((m) => m.symbol === contract.symbol),
          "COIN-M mark price",
        )
      : mark;
    const ratioMap = new Map(
      parseSeries(ratios, "COIN-M long/short ratio").map((p) => [
        p.timestamp,
        p.fields,
      ]),
    );
    const rows: Row[] = parseSeries(stats, "COIN-M open interest").map((p) => ({
      pair,
      symbol: contract.symbol,
      type: "history",
      time: iso(p.timestamp),
      contracts: nullable(p.fields.sumOpenInterest),
      usdValue: round(
        Number(p.fields.sumOpenInterest) * Number(contract.contractSize),
      ),
      coinValue: nullable(p.fields.sumOpenInterestValue),
      longShortRatio: nullable(ratioMap.get(p.timestamp)?.longShortRatio),
    }));
    rows.push({
      pair,
      symbol: contract.symbol,
      type: "current",
      time: iso(currentOi.time),
      contracts: Number(currentOi.openInterest),
      usdValue: round(
        Number(currentOi.openInterest) * Number(contract.contractSize),
      ),
      coinValue: round(
        (Number(currentOi.openInterest) * Number(contract.contractSize)) /
          Number(markPrice.markPrice),
      ),
      longShortRatio: null,
    });
    return rows;
  });
  return result.flat();
}

export async function merged(inputs: string[]): Promise<Row[]> {
  const rows = new Map<string, Row>();
  for (const input of inputs) {
    const text = await readFile(input, "utf8");
    let data: unknown;
    if (input.endsWith(".jsonl")) {
      data = text
        .split("\n")
        .filter((l) => l.trim())
        .map((l): unknown => JSON.parse(l));
    } else {
      data = JSON.parse(text);
    }
    if (!Array.isArray(data))
      throw new Error(input + " must contain a JSON array or JSON Lines.");
    for (const item of data as unknown[]) {
      if (typeof item !== "object" || item === null || Array.isArray(item))
        throw new Error("Invalid row in " + input + ".");
      const entries = Object.entries(item);
      const row: Row = {};
      for (const [k, v] of entries) {
        if (
          v === null ||
          typeof v === "string" ||
          typeof v === "number" ||
          typeof v === "boolean"
        )
          row[k] = v;
        else throw new Error("Invalid field " + k + " in " + input + ".");
      }
      if (typeof row.symbol !== "string" || typeof row.time !== "string")
        throw new Error("Each row in " + input + " needs symbol and time.");
      rows.set(row.symbol + ":" + row.time, row);
    }
  }
  return [...rows.values()].sort(
    (a, b) =>
      String(a.time).localeCompare(String(b.time)) ||
      String(a.symbol).localeCompare(String(b.symbol)),
  );
}

const usage =
  "Usage: node binance-open-interest-api.mts <current|scan|history|summary|coinm|insurance|monitor|liquidations|merge|serve> [options]";

async function main(): Promise<void> {
  const strings = [
    "symbols",
    "period",
    "days",
    "from",
    "to",
    "limit",
    "quote",
    "sort",
    "input",
    "group",
    "format",
    "out",
    "interval",
    "count",
    "seconds",
    "threshold",
    "min-value",
    "market",
    "port",
  ];
  const options: Record<string, { type: "string" | "boolean" }> = {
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
  const command = positionals[0] ?? "current";
  if (values.help || command === "help") {
    console.log(usage);
    return;
  }
  if (positionals.length > 1) throw new Error(usage);
  const client = new USDMClient();
  const coinClient = new CoinMClient();
  const period = choice(str("period") ?? "1h", periodNames, "--period");
  const symbols = (fallback = ["BTCUSDT", "ETHUSDT"]): string[] => {
    const s = list(str("symbols"), fallback).map((x) => x.toUpperCase());
    if (!s.length) throw new Error("Pass at least one symbol.");
    return s;
  };
  const report = (rows: Row[]) =>
    output(rows, { out: str("out"), format: str("format") });
  const range = (): { start: number; end: number } => {
    const now = Date.now();
    const end = date(str("to"), now, "--to");
    const days = num(str("days"), 1, "--days", 0.01, 30);
    const start = date(
      str("from"),
      Math.floor(end - days * 86_400_000),
      "--from",
    );
    if (start >= end)
      throw new Error("The start of the range must be before its end.");
    if (end > now + 60_000) throw new Error("--to cannot be in the future.");
    if (start < now - 30 * 86_400_000)
      throw new Error(
        "Binance provides only the latest 30 days of open interest statistics.",
      );
    return { start, end };
  };
  const histories = async (selected = symbols()): Promise<Row[]> => {
    const { start, end } = range();
    return (
      await mapLimit(selected, (s) => history(client, s, period, start, end), 2)
    ).flat();
  };
  const scan = async (): Promise<Row[]> => {
    const limit = int(str("limit"), 10, "--limit", 1, 100);
    const quote = (str("quote") ?? "USDT").toUpperCase();
    const sort = choice(
      str("sort"),
      ["value", "increase", "decrease", "change"],
      "--sort",
    );
    let selected: string[];
    if (str("symbols")) selected = symbols();
    else {
      const [info, tickers] = await Promise.all([
        client.getExchangeInfo(),
        client.get24hrChangeStatistics(),
      ]);
      const valid = new Set(
        info.symbols
          .filter(
            (s) =>
              s.status === "TRADING" &&
              s.contractType === "PERPETUAL" &&
              s.quoteAsset === quote,
          )
          .map((s) => s.symbol),
      );
      selected = tickers
        .filter((t) => valid.has(t.symbol))
        .sort((a, b) => Number(b.quoteVolume) - Number(a.quoteVolume))
        .slice(0, Math.min(100, Math.max(limit, 20)))
        .map((t) => t.symbol);
    }
    const { start, end } = range();
    const rows = await mapLimit(
      selected,
      async (symbol): Promise<Row> => {
        try {
          const currentRow = await current(client, symbol);
          const stats = await paginate(
            (p) => client.getOpenInterestStatistics({ symbol, period, ...p }),
            start,
            end,
            "open interest",
            periods[period],
          );
          const first = nullable(stats[0]?.fields.sumOpenInterest);
          const last = nullable(
            stats[stats.length - 1]?.fields.sumOpenInterest,
          );
          const change = pct(last, first);
          const priceChange = Number(currentRow.priceChange24hPercent);
          return {
            ...currentRow,
            openInterestChangePercent: change,
            periodStart: stats[0] ? iso(stats[0].timestamp) : null,
            oiDirection:
              change === null
                ? null
                : change > 0
                  ? "increasing"
                  : change < 0
                    ? "decreasing"
                    : "unchanged",
            priceDirection24h:
              priceChange > 0
                ? "increasing"
                : priceChange < 0
                  ? "decreasing"
                  : "unchanged",
            error: null,
          };
        } catch (e) {
          return { symbol, error: errText(e) };
        }
      },
      3,
    );
    const key =
      sort === "value" ? "openInterestValue" : "openInterestChangePercent";
    rows.sort((a, b) => {
      const av = nullable(a[key]);
      const bv = nullable(b[key]);
      if (av === null) return bv === null ? 0 : 1;
      if (bv === null) return -1;
      if (sort === "decrease") return av - bv;
      if (sort === "change") return Math.abs(bv) - Math.abs(av);
      return bv - av;
    });
    return rows.slice(0, limit);
  };

  switch (command) {
    case "current":
      return report(await mapLimit(symbols(), (s) => current(client, s)));
    case "scan":
      return report(await scan());
    case "history":
      return report(await histories());
    case "summary": {
      const rows = str("input")
        ? await merged(list(str("input")))
        : await histories();
      return report(
        summarise(
          rows,
          choice<"symbol" | "day">(str("group"), ["symbol", "day"], "--group"),
        ),
      );
    }
    case "merge":
      return report(await merged(list(required(str("input"), "--input"))));
    case "coinm":
      return report(
        await coinM(
          coinClient,
          symbols(["BTCUSD", "ETHUSD"]),
          period,
          int(str("limit"), 24, "--limit", 1, 500),
        ),
      );
    case "insurance": {
      return report(
        await mapLimit(symbols(), async (symbol): Promise<Row[]> => {
          const data = await client.getInsuranceFundBalance({ symbol });
          const funds = Array.isArray(data) ? data : [data];
          return funds.flatMap((fund) =>
            fund.assets.map((a) => ({
              symbol,
              asset: a.asset,
              marginBalance: Number(a.marginBalance),
              updated: iso(a.updateTime),
              contracts: fund.symbols.join(" "),
            })),
          );
        }).then((rows) => rows.flat()),
      );
    }
    case "monitor": {
      const selected = symbols();
      const interval = int(str("interval"), 60, "--interval", 10, 86400);
      const count = int(str("count"), Number.MAX_SAFE_INTEGER, "--count", 1);
      const threshold = num(str("threshold"), 1, "--threshold", 0);
      const out = str("out");
      if (out) {
        await mkdir(dirname(out), { recursive: true });
        await writeFile(out, "", { flag: "wx" });
      }
      const controller = new AbortController();
      const stop = () => controller.abort();
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
      const baseline = new Map<string, number>();
      try {
        for (let i = 0; i < count && !controller.signal.aborted; i++) {
          for (const symbol of selected) {
            if (controller.signal.aborted) break;
            try {
              const [oi, mark] = await Promise.all([
                client.getOpenInterest({ symbol }),
                client.getMarkPrice({ symbol }),
              ]);
              const value = Number(oi.openInterest);
              const before = baseline.get(symbol);
              const change = before === undefined ? null : pct(value, before);
              const alert = change !== null && Math.abs(change) >= threshold;
              if (before === undefined || alert) baseline.set(symbol, value);
              const row: Row = {
                time: iso(oi.time),
                symbol,
                openInterest: value,
                openInterestValue: round(value * Number(mark.markPrice)),
                markPrice: Number(mark.markPrice),
                changePercent: change,
                alert,
              };
              if (controller.signal.aborted) break;
              const line = JSON.stringify(row) + "\n";
              process.stdout.write(line);
              if (out) await appendFile(out, line);
            } catch (e) {
              console.error(symbol + ": " + errText(e));
              if (i === count - 1) process.exitCode = 1;
            }
          }
          if (i + 1 < count && !controller.signal.aborted) {
            try {
              await sleep(interval * 1000, undefined, {
                signal: controller.signal,
              });
            } catch (e) {
              if (!controller.signal.aborted) throw e;
            }
          }
        }
      } finally {
        process.removeListener("SIGINT", stop);
        process.removeListener("SIGTERM", stop);
      }
      return;
    }
    case "liquidations": {
      const market = choice(str("market"), ["usdm", "coinm"], "--market");
      const selected = str("symbols") ? symbols() : [];
      const seconds = int(str("seconds"), 60, "--seconds", 1, 86400);
      const count = int(str("count"), Number.MAX_SAFE_INTEGER, "--count", 1);
      const minValue = num(str("min-value"), 0, "--min-value", 0);
      const out = str("out");
      let contractSizes = new Map<string, number>();
      if (market === "coinm") {
        const info = await coinClient.getExchangeInfo();
        contractSizes = new Map(
          info.symbols.map((s) => [s.symbol, Number(s.contractSize)]),
        );
      }
      if (out) {
        await mkdir(dirname(out), { recursive: true });
        await writeFile(out, "", { flag: "wx" });
      }
      const ws = new WebsocketClient({ beautify: true });
      let writes = Promise.resolve();
      const totals = new Map<
        string,
        { events: number; long: number; short: number }
      >();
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
          if (error) reject(error);
          else resolvePromise();
        };
        const stop = (): void => finish();
        const timer = setTimeout(stop, seconds * 1000);
        ws.on("exception", (e) => console.error("WebSocket exception:", e));
        ws.on("formattedMessage", (message) => {
          if (done || !isWsFormattedForceOrder(message)) return;
          const l = message.liquidationOrder;
          if (selected.length && !selected.includes(l.symbol)) return;
          const quantity = l.orderFilledAccumulatedQuantity || l.quantity;
          const price = l.averagePrice || l.price;
          const value =
            market === "coinm"
              ? quantity * (contractSizes.get(l.symbol) ?? 0)
              : quantity * price;
          const total = totals.get(l.symbol) ?? {
            events: 0,
            long: 0,
            short: 0,
          };
          const liquidated = l.side === "SELL" ? "long" : "short";
          total.events++;
          total[liquidated] += value;
          totals.set(l.symbol, total);
          if (value < minValue) return;
          const line =
            JSON.stringify({
              time: iso(l.orderTradeTime),
              market,
              symbol: l.symbol,
              liquidated,
              side: l.side,
              quantity,
              price,
              value: round(value),
            }) + "\n";
          process.stdout.write(line);
          if (out)
            writes = writes
              .then(() => appendFile(out, line))
              .catch((e: unknown) => finish(e));
          if (++received >= count) stop();
        });
        const subscriptions: Promise<unknown>[] = [
          selected.length === 1
            ? ws.subscribeSymbolLiquidationOrders(selected[0]!, market)
            : ws.subscribeAllLiquidationOrders(market),
        ];
        Promise.all(subscriptions).then(
          () => {
            if (done) ws.closeAll();
          },
          (e: unknown) => finish(e),
        );
      });
      await writes;
      console.error(
        JSON.stringify({
          summary: [...totals].map(([symbol, t]) => ({
            symbol,
            events: t.events,
            longValue: round(t.long),
            shortValue: round(t.short),
          })),
        }),
      );
      return;
    }
    case "serve": {
      const selected = (q: URLSearchParams): string[] => {
        const s = q.get("symbols");
        return s
          ? list(s)
              .slice(0, 10)
              .map((x) => x.toUpperCase())
          : symbols();
      };
      return serveDashboard(
        "Binance open interest",
        int(str("port"), 3000, "--port", 1, 65535),
        {
          current: (q) => mapLimit(selected(q), (s) => current(client, s)),
          history: (q) => histories(selected(q)),
          summary: async (q) => summarise(await histories(selected(q))),
          scan: () => scan(),
        },
      );
    }
    default:
      throw new Error(usage);
  }
}

if (
  /^binance-open-interest-api\.(ts|mts|js|mjs)$/.test(
    (process.argv[1] ?? "").split(/[\\/]/).pop() ?? "",
  )
) {
  main().catch((e: unknown) => {
    console.error(errText(e));
    process.exitCode = 1;
  });
}
