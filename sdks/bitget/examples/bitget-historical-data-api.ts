import {
  RestClientV3,
  type HistoryFundingRateV3,
  type OpenInterestHistoryPeriodV3,
  type GetHistoryCandlesRequestV3,
} from "bitget-api";

const EXCHANGE = "bitget";
const kinds = ["candles", "funding", "open-interest"] as const;
const networks = ["mainnet", "demo"] as const;

function validate(s: Series): void {
  choose(
    s.category,
    ["spot", "usdt-futures", "usdc-futures", "coin-futures"],
    "category",
  );
  if (s.kind !== "candles" || s.priceType !== "trade") {
    choose(
      s.category,
      ["usdt-futures", "usdc-futures", "coin-futures"],
      "category",
    );
  }
  if (s.kind === "open-interest") {
    choose(s.category, ["usdt-futures"], "category");
    choose(s.interval, ["5m", "15m", "30m", "1h", "4h", "1d"], "interval");
  }
}

const clients = new Map<string, RestClientV3>();
function clientFor(network: string): RestClientV3 {
  let client = clients.get(network);
  if (!client) {
    client = new RestClientV3(network === "demo" ? { demoTrading: true } : {}, {
      timeout: 15_000,
    });
    clients.set(network, client);
  }
  return client;
}

async function unwrap<R>(
  fn: () => Promise<{ code: string; msg: string; data: R }>,
): Promise<R> {
  return request(async () => {
    const response = await fn();
    if (
      response.code === "429" ||
      response.code === "000429" ||
      response.code === "42900"
    ) {
      throw new TemporaryError(
        "Bitget error " + response.code + ": " + response.msg,
      );
    }
    if (response.code !== "00000")
      throw new Error("Bitget error " + response.code + ": " + response.msg);
    return response.data;
  });
}

const categories = {
  spot: "SPOT",
  "usdt-futures": "USDT-FUTURES",
  "usdc-futures": "USDC-FUTURES",
  "coin-futures": "COIN-FUTURES",
} as const satisfies Record<string, GetHistoryCandlesRequestV3["category"]>;

const bitgetIntervals: Record<string, GetHistoryCandlesRequestV3["interval"]> =
  {
    "1m": "1m",
    "5m": "5m",
    "15m": "15m",
    "30m": "30m",
    "1h": "1H",
    "4h": "4H",
    "1d": "1D",
  };

function isFunding(value: unknown): value is HistoryFundingRateV3 {
  if (typeof value !== "object" || value === null) return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row.symbol === "string" &&
    typeof row.fundingRate === "string" &&
    typeof row.fundingRateTimestamp === "string"
  );
}

async function fetchRows(
  s: Series,
  start: number,
  end: number,
): Promise<Row[]> {
  const client = clientFor(s.network);
  const rows = new Map<number, Row>();
  const category =
    categories[
      choose(
        s.category,
        ["spot", "usdt-futures", "usdc-futures", "coin-futures"],
        "category",
      )
    ];

  if (s.kind === "open-interest") {
    const period = choose(
      s.interval,
      ["5m", "15m", "30m", "1h", "4h", "1d"],
      "interval",
    ) as OpenInterestHistoryPeriodV3;
    const result = await unwrap(() =>
      client.getOpenInterestHistory({ symbol: s.symbol, period }),
    );
    return result.list
      .map(
        (row): Row => ({
          timestamp: num(row.timestamp),
          openInterest: num(row.openInterest),
          oneSideOpenInterest: num(row.oneSideOpenInterest),
          openInterestValue: num(row.openInterestValue),
        }),
      )
      .filter((row) => row.timestamp >= start && row.timestamp < end);
  }

  let cursorEnd = end;
  for (let page = 1; page <= 1000; page++) {
    let batch: Row[];
    if (s.kind === "candles") {
      const interval = bitgetIntervals[s.interval];
      if (!interval) throw new Error("Unsupported interval " + s.interval);
      const type =
        s.priceType === "mark"
          ? "MARK"
          : s.priceType === "index"
            ? "INDEX"
            : "MARKET";
      const result = await unwrap(() =>
        client.getHistoryCandles({
          category,
          symbol: s.symbol,
          interval,
          type,
          endTime: String(cursorEnd),
          limit: "100",
        }),
      );
      batch = result.map((row) => candleRow(row, type === "MARKET"));
    } else {
      const futures = choose(
        category,
        ["USDT-FUTURES", "USDC-FUTURES", "COIN-FUTURES"],
        "category",
      );
      const raw: unknown = await unwrap(() =>
        client.getHistoryFundingRate({
          category: futures,
          symbol: s.symbol,
          limit: "100",
          cursor: String(page),
        }),
      );
      const entries = Array.isArray(raw) ? raw : properties(raw).resultList;
      if (!Array.isArray(entries) || !entries.every(isFunding)) {
        throw new Error("Unexpected Bitget funding history response");
      }
      batch = entries.map(
        (row): Row => ({
          timestamp: num(row.fundingRateTimestamp),
          fundingRate: num(row.fundingRate),
        }),
      );
    }
    if (!batch.length) return [...rows.values()];
    let oldest = Infinity;
    for (const row of batch) {
      oldest = Math.min(oldest, row.timestamp);
      if (row.timestamp >= start && row.timestamp < end)
        rows.set(row.timestamp, row);
    }
    if (oldest <= start) return [...rows.values()];
    if (s.kind === "candles") {
      // Move before the oldest returned candle even when the endpoint includes endTime.
      if (oldest >= cursorEnd)
        throw new Error("Bitget pagination did not move backwards");
      cursorEnd = oldest;
    } else if (batch.length < 100) {
      return [...rows.values()];
    }
  }
  throw new Error(
    "Download exceeded 1,000 requests. Use a shorter date range.",
  );
}

import { DatabaseSync } from "node:sqlite";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";

type Value = string | number | null;
type Row = { timestamp: number; [key: string]: Value };

interface Series {
  exchange: string;
  network: string;
  kind: "candles" | "funding" | "open-interest" | "long-short";
  category: string;
  symbol: string;
  interval: string;
  priceType: "trade" | "mark" | "index";
}

interface Stored {
  id: number;
  spec: Series;
  start: number;
  end: number;
}

const MINUTE = 60_000;
const intervals: Record<string, number> = {
  "1m": MINUTE,
  "5m": 5 * MINUTE,
  "15m": 15 * MINUTE,
  "30m": 30 * MINUTE,
  "1h": 60 * MINUTE,
  "4h": 240 * MINUTE,
  "1d": 1440 * MINUTE,
};

const { values: v, positionals } = parseArgs({
  allowPositionals: true,
  strict: true,
  options: {
    db: { type: "string", default: "bitget-history.sqlite" },
    kind: { type: "string", default: "candles" },
    category: { type: "string", default: "spot" },
    symbol: { type: "string", default: "BTCUSDT" },
    interval: { type: "string", default: "1h" },
    price: { type: "string", default: "trade" },
    network: { type: "string", default: "mainnet" },
    start: { type: "string" },
    end: { type: "string" },
    days: { type: "string" },
    series: { type: "string" },
    out: { type: "string" },
    resample: { type: "string" },
    delay: { type: "string", default: "250" },
  },
});

function choose<T extends string>(
  value: string,
  choices: readonly T[],
  name: string,
): T {
  const found = choices.find((choice) => choice === value);
  if (found === undefined)
    throw new Error("--" + name + " must be one of: " + choices.join(", "));
  return found;
}

function duration(value: string): number {
  const n = Object.prototype.hasOwnProperty.call(intervals, value)
    ? intervals[value]
    : undefined;
  if (!n)
    throw new Error(
      "Unsupported interval " +
        value +
        ". Use " +
        Object.keys(intervals).join(", "),
    );
  return n;
}

function date(value: string): number {
  if (!/^\d{4}-\d{2}-\d{2}(?:T.*(?:Z|[+-]\d{2}:\d{2}))?$/.test(value)) {
    throw new Error(
      "Use a UTC date or an ISO timestamp with a time zone: " + value,
    );
  }
  const n = Date.parse(value);
  if (!Number.isFinite(n)) throw new Error("Invalid date: " + value);
  return n;
}

function num(value: string | number | undefined): number {
  if (value === undefined || value === "")
    throw new Error("Missing numeric value in exchange response");
  const n = Number(value);
  if (!Number.isFinite(n))
    throw new Error("Invalid numeric value in exchange response: " + value);
  return n;
}

const delay = Number(v.delay);
if (!Number.isFinite(delay) || delay < 0)
  throw new Error("--delay must be zero or a positive number of milliseconds");

function properties(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Unexpected object in exchange response");
  }
  return value as Record<string, unknown>;
}

function errorStatus(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const e = error as Record<string, unknown>;
  if (typeof e.status === "number") return e.status;
  const response = e.response;
  if (typeof response === "object" && response !== null) {
    const status = (response as Record<string, unknown>).status;
    if (typeof status === "number") return status;
  }
  return undefined;
}

class TemporaryError extends Error {}

async function request<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    if (delay > 0) await sleep(delay);
    try {
      return await fn();
    } catch (error) {
      const status = errorStatus(error);
      const code =
        typeof error === "object" && error !== null
          ? (error as Record<string, unknown>).code
          : undefined;
      const retry =
        error instanceof TemporaryError ||
        status === 429 ||
        (status !== undefined && status >= 500) ||
        code === "ECONNRESET" ||
        code === "ETIMEDOUT" ||
        code === "ECONNABORTED" ||
        code === "EAI_AGAIN";
      if (!retry || attempt >= 3) throw error;
      await sleep(1000 * 2 ** attempt);
    }
  }
}

function candleRow(values: readonly string[], withVolume: boolean): Row {
  return {
    timestamp: num(values[0]),
    open: num(values[1]),
    high: num(values[2]),
    low: num(values[3]),
    close: num(values[4]),
    volume: withVolume ? num(values[5]) : null,
    turnover: withVolume ? num(values[6]) : null,
  };
}

const dbPath = resolve(v.db ?? "bitget-history.sqlite");
mkdirSync(dirname(dbPath), { recursive: true });
const db = new DatabaseSync(dbPath);
db.exec("PRAGMA busy_timeout = 5000;");
db.exec(
  "CREATE TABLE IF NOT EXISTS series (id INTEGER PRIMARY KEY, spec TEXT NOT NULL UNIQUE, start INTEGER NOT NULL, end INTEGER NOT NULL)",
);
db.exec(
  "CREATE TABLE IF NOT EXISTS records (series INTEGER NOT NULL, timestamp INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (series, timestamp))",
);

function isSeries(value: unknown): value is Series {
  if (typeof value !== "object" || value === null) return false;
  const s = value as Record<string, unknown>;
  return (
    s.exchange === EXCHANGE &&
    typeof s.network === "string" &&
    networks.some((n) => n === s.network) &&
    typeof s.kind === "string" &&
    kinds.some((k) => k === s.kind) &&
    typeof s.category === "string" &&
    typeof s.symbol === "string" &&
    typeof s.interval === "string" &&
    (s.priceType === "trade" ||
      s.priceType === "mark" ||
      s.priceType === "index")
  );
}

function list(): Stored[] {
  return db
    .prepare("SELECT id, spec, start, end FROM series ORDER BY id")
    .all()
    .map((raw) => {
      const row = properties(raw);
      const spec: unknown = JSON.parse(String(row.spec));
      if (!isSeries(spec))
        throw new Error(
          "Database contains a series from another exchange or an invalid series",
        );
      return {
        id: Number(row.id),
        spec,
        start: Number(row.start),
        end: Number(row.end),
      };
    });
}

function selected(): Stored {
  if (!v.series)
    throw new Error("Specify --series with an ID from the list command");
  const found = list().find((s) => s.id === Number(v.series));
  if (!found) throw new Error("Series not found: " + v.series);
  return found;
}

function readRows(id: number): Row[] {
  return db
    .prepare("SELECT data FROM records WHERE series = ? ORDER BY timestamp")
    .all(id)
    .map((raw): Row => {
      const row = properties(raw);
      const data = properties(JSON.parse(String(row.data)));
      const result: Row = { timestamp: Number(data.timestamp) };
      for (const [key, value] of Object.entries(data)) {
        if (
          value === null ||
          typeof value === "string" ||
          typeof value === "number"
        )
          result[key] = value;
      }
      return result;
    });
}

function iso(time: number): string {
  return new Date(time).toISOString();
}

function offset(interval: string): number {
  return EXCHANGE === "bitget" && interval === "1d" ? 8 * 3_600_000 : 0;
}

function bucket(time: number, interval: string): number {
  const step = duration(interval);
  const shift = offset(interval);
  return Math.floor((time + shift) / step) * step - shift;
}

function align(s: Series, start: number, end: number): [number, number] {
  end = Math.min(end, Date.now());
  if (s.kind === "candles") {
    const step = duration(s.interval);
    const first = bucket(start, s.interval);
    return [first === start ? start : first + step, bucket(end, s.interval)];
  }
  return [start, end];
}

function persist(
  s: Series,
  existing: Stored | undefined,
  start: number,
  end: number,
  rows: Row[],
): number {
  db.exec("BEGIN IMMEDIATE");
  try {
    let id: number;
    if (existing) {
      id = existing.id;
      const rawCurrent = db
        .prepare("SELECT start, end FROM series WHERE id = ?")
        .get(id);
      const current = rawCurrent ? properties(rawCurrent) : undefined;
      if (
        !current ||
        Number(current.start) !== existing.start ||
        Number(current.end) !== existing.end
      ) {
        throw new Error(
          "Another process changed this series. Run the command again.",
        );
      }
      db.prepare("UPDATE series SET start = ?, end = ? WHERE id = ?").run(
        start,
        end,
        id,
      );
    } else {
      const result = db
        .prepare("INSERT INTO series (spec, start, end) VALUES (?, ?, ?)")
        .run(JSON.stringify(s), start, end);
      id = Number(result.lastInsertRowid);
    }
    const insert = db.prepare(
      "INSERT INTO records (series, timestamp, data) VALUES (?, ?, ?) ON CONFLICT(series, timestamp) DO UPDATE SET data = excluded.data",
    );
    for (const row of rows) insert.run(id, row.timestamp, JSON.stringify(row));
    db.exec("COMMIT");
    return id;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

async function extend(
  existing: Stored,
  targetStart: number,
  targetEnd: number,
): Promise<void> {
  const s = existing.spec;
  if (targetEnd < existing.start || targetStart > existing.end) {
    throw new Error(
      "The requested range does not connect to series " +
        existing.id +
        ". Use another database or download a connecting range.",
    );
  }
  const rows: Row[] = [];
  if (targetStart < existing.start)
    rows.push(...(await fetchRows(s, targetStart, existing.start)));
  if (targetEnd > existing.end) {
    // Re-read the most recent day to collect records published after the previous download.
    const overlap = Math.max(existing.start, existing.end - 86_400_000);
    rows.push(...(await fetchRows(s, overlap, targetEnd)));
  }
  const start = Math.min(existing.start, targetStart);
  const end = Math.max(existing.end, targetEnd);
  persist(s, existing, start, end, rows);
  console.log(
    JSON.stringify({
      series: existing.id,
      downloaded: rows.length,
      start: iso(start),
      end: iso(end),
    }),
  );
}

function range(s: Series): [number, number] {
  const end = v.end ? date(v.end) : Date.now();
  if (v.start && v.days) throw new Error("Use either --start or --days");
  let start: number;
  if (v.start) start = date(v.start);
  else {
    const days = Number(v.days ?? "7");
    if (!Number.isFinite(days) || days <= 0)
      throw new Error("--days must be greater than zero");
    start = end - Math.round(days * 86_400_000);
  }
  const aligned = align(s, start, end);
  if (aligned[0] >= aligned[1])
    throw new Error(
      "The requested range is empty or contains no closed candles",
    );
  return aligned;
}

async function download(): Promise<void> {
  const kind = choose(v.kind ?? "candles", kinds, "kind");
  const symbols = [
    ...new Set(
      (v.symbol ?? "BTCUSDT").split(",").map((s) => s.trim().toUpperCase()),
    ),
  ];
  for (const symbol of symbols) {
    if (!/^[A-Z0-9_-]+$/.test(symbol))
      throw new Error("Invalid symbol: " + symbol);
    const requestedInterval = v.interval ?? "1h";
    duration(requestedInterval);
    const s: Series = {
      exchange: EXCHANGE,
      network: choose(v.network ?? "mainnet", networks, "network"),
      kind,
      category: v.category ?? "spot",
      symbol,
      interval: kind === "funding" ? "" : requestedInterval,
      priceType:
        kind === "candles"
          ? choose(v.price ?? "trade", ["trade", "mark", "index"], "price")
          : "trade",
    };
    validate(s);
    const [start, end] = range(s);
    const existing = list().find(
      (item) => JSON.stringify(item.spec) === JSON.stringify(s),
    );
    if (existing) {
      await extend(existing, start, end);
    } else {
      const rows = await fetchRows(s, start, end);
      const id = persist(s, undefined, start, end, rows);
      console.log(
        JSON.stringify({
          series: id,
          downloaded: rows.length,
          start: iso(start),
          end: iso(end),
        }),
      );
    }
  }
}

function inspect(item: Stored): void {
  const rows = readRows(item.id);
  const report: Record<string, unknown> = {
    series: item.id,
    ...item.spec,
    start: iso(item.start),
    end: iso(item.end),
    records: rows.length,
    first: rows.length ? iso(rows[0]?.timestamp ?? 0) : null,
    last: rows.length ? iso(rows[rows.length - 1]?.timestamp ?? 0) : null,
  };
  if (item.spec.kind === "candles") {
    const step = duration(item.spec.interval);
    const present = new Set(rows.map((row) => row.timestamp));
    const missing: string[] = [];
    let count = 0;
    for (let t = item.start; t < item.end; t += step) {
      if (!present.has(t)) {
        count++;
        if (missing.length < 20) missing.push(iso(t));
      }
    }
    report.missingCandles = count;
    report.firstMissingCandles = missing;
  }
  if (item.spec.kind === "funding") {
    report.sumFundingRates = rows.reduce(
      (sum, row) => sum + Number(row.fundingRate),
      0,
    );
  }
  console.log(JSON.stringify(report, null, 2));
}

function resample(item: Stored, rows: Row[], target: string): Row[] {
  if (item.spec.kind !== "candles")
    throw new Error("--resample only applies to candles");
  const step = duration(item.spec.interval);
  const size = duration(target);
  if (size <= step || size % step !== 0)
    throw new Error(
      "Resampling interval must be a larger multiple of the saved interval",
    );
  const groups = new Map<number, Row[]>();
  for (const row of rows) {
    const start = bucket(row.timestamp, target);
    const group = groups.get(start);
    if (group) group.push(row);
    else groups.set(start, [row]);
  }
  const result: Row[] = [];
  for (const [bucket, group] of groups) {
    if (group.length !== size / step) {
      console.error("Skipped incomplete resampled candle at " + iso(bucket));
      continue;
    }
    const first = group[0];
    const last = group[group.length - 1];
    if (!first || !last) continue;
    result.push({
      timestamp: bucket,
      open: Number(first.open),
      high: Math.max(...group.map((row) => Number(row.high))),
      low: Math.min(...group.map((row) => Number(row.low))),
      close: Number(last.close),
      volume:
        first.volume === null
          ? null
          : group.reduce((sum, row) => sum + Number(row.volume), 0),
      turnover:
        first.turnover === null
          ? null
          : group.reduce((sum, row) => sum + Number(row.turnover), 0),
    });
  }
  return result;
}

function exportRows(item: Stored): void {
  if (v.days) throw new Error("Use --start and --end to filter an export");
  const start = v.start ? date(v.start) : -Infinity;
  const end = v.end ? date(v.end) : Infinity;
  if (start >= end) throw new Error("--start must be before --end");
  let rows = readRows(item.id);
  if (v.resample) {
    rows = resample(item, rows, v.resample);
    const size = duration(v.resample);
    rows = rows.filter(
      (row) => row.timestamp >= start && row.timestamp + size <= end,
    );
  } else {
    rows = rows.filter((row) => row.timestamp >= start && row.timestamp < end);
  }
  let text: string;
  if (v.out?.toLowerCase().endsWith(".csv")) {
    const columns = rows.length
      ? Object.keys(rows[0] ?? {}).filter((key) => key !== "timestamp")
      : [];
    const escape = (value: Value | undefined): string => {
      if (value === null || value === undefined) return "";
      const str = String(value);
      return /[",\r\n]/.test(str) ? '"' + str.split('"').join('""') + '"' : str;
    };
    text =
      [
        ["time", "timestamp", ...columns].join(","),
        ...rows.map((row) =>
          [iso(row.timestamp), row.timestamp, ...columns.map((key) => row[key])]
            .map(escape)
            .join(","),
        ),
      ].join("\n") + "\n";
  } else {
    if (v.out && !v.out.toLowerCase().endsWith(".json"))
      throw new Error("--out must end in .csv or .json");
    text =
      JSON.stringify(
        {
          ...item.spec,
          rows: rows.map((row) => ({ time: iso(row.timestamp), ...row })),
        },
        null,
        2,
      ) + "\n";
  }
  if (v.out) {
    mkdirSync(dirname(resolve(v.out)), { recursive: true });
    writeFileSync(v.out, text, { flag: "wx" });
    console.log("Exported " + rows.length + " records to " + v.out);
  } else process.stdout.write(text);
}

async function main(): Promise<void> {
  const command = positionals[0];
  if (positionals.length > 1) throw new Error("Use one command");
  switch (command) {
    case "download":
      await download();
      break;
    case "update": {
      const items = v.series ? [selected()] : list();
      for (const item of items) {
        const now = Date.now();
        const end =
          item.spec.kind === "candles" ? bucket(now, item.spec.interval) : now;
        if (end <= item.end) {
          console.log(JSON.stringify({ series: item.id, downloaded: 0 }));
          continue;
        }
        await extend(item, item.start, end);
      }
      break;
    }
    case "list":
      console.table(
        list().map((item) => ({
          series: item.id,
          ...item.spec,
          start: iso(item.start),
          end: iso(item.end),
        })),
      );
      break;
    case "inspect":
      inspect(selected());
      break;
    case "export":
      exportRows(selected());
      break;
    default:
      throw new Error("Usage: download | update | list | inspect | export");
  }
}

main()
  .then(() => {
    db.close();
    process.exit(0);
  })
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    db.close();
    process.exit(1);
  });
