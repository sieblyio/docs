import { access, writeFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
  RestClient,
  type Candle,
  type FundingHistory,
  type GetCandlesRequest,
} from "@siebly/hyperliquid-api";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const INTERVALS = {
  "1m": MINUTE,
  "5m": 5 * MINUTE,
  "15m": 15 * MINUTE,
  "30m": 30 * MINUTE,
  "1h": HOUR,
  "4h": 4 * HOUR,
  "8h": 8 * HOUR,
  "12h": 12 * HOUR,
  "1d": DAY,
} satisfies Record<string, number>;
type Interval = keyof typeof INTERVALS;
type Network = "mainnet" | "testnet";

interface Range {
  start: number;
  end: number;
}
interface Series {
  network: Network;
  coin: string;
  interval: Interval;
}
interface ExportRow {
  network: string;
  coin: string;
  interval: string;
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  trades: number;
  fundingRate: number | null;
  fundingRecords: number;
}

function isInterval(value: string): value is Interval {
  return Object.hasOwn(INTERVALS, value);
}

function openDatabase(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS candles (
      network TEXT NOT NULL,
      coin TEXT NOT NULL,
      interval TEXT NOT NULL,
      time INTEGER NOT NULL,
      close_time INTEGER NOT NULL,
      open REAL NOT NULL,
      high REAL NOT NULL,
      low REAL NOT NULL,
      close REAL NOT NULL,
      volume REAL NOT NULL,
      trades INTEGER NOT NULL,
      PRIMARY KEY (network, coin, interval, time)
    );
    CREATE TABLE IF NOT EXISTS funding (
      network TEXT NOT NULL,
      coin TEXT NOT NULL,
      time INTEGER NOT NULL,
      rate REAL NOT NULL,
      premium REAL NOT NULL,
      PRIMARY KEY (network, coin, time)
    );
    CREATE TABLE IF NOT EXISTS aliases (
      network TEXT NOT NULL,
      alias TEXT NOT NULL,
      coin TEXT NOT NULL,
      PRIMARY KEY (network, alias)
    );
    CREATE TABLE IF NOT EXISTS coverage (
      network TEXT NOT NULL,
      coin TEXT NOT NULL,
      dataset TEXT NOT NULL,
      start_time INTEGER NOT NULL,
      end_time INTEGER NOT NULL,
      PRIMARY KEY (network, coin, dataset, start_time)
    );
  `);
  return db;
}

function numeric(value: string): number {
  const n = Number(value);
  if (value.trim() === "" || !Number.isFinite(n)) {
    throw new Error("Hyperliquid returned an invalid number: " + value);
  }
  return n;
}

function parseDate(value: string): number {
  const valid =
    /^\d{4}-\d{2}-\d{2}$/.test(value) ||
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?Z$/.test(value);
  const time = Date.parse(value);
  if (!valid || !Number.isFinite(time)) {
    throw new Error(
      "Use a UTC date such as 2026-12-01 or 2026-12-01T12:00:00Z",
    );
  }
  if (
    value.length === 10 &&
    new Date(time).toISOString().slice(0, 10) !== value
  ) {
    throw new Error("Invalid date: " + value);
  }
  return time;
}

function readCoverage(
  db: DatabaseSync,
  network: Network,
  coin: string,
  dataset: string,
): Range[] {
  return db
    .prepare(
      "SELECT start_time, end_time FROM coverage WHERE network = ? AND coin = ? AND dataset = ? ORDER BY start_time",
    )
    .all(network, coin, dataset)
    .map((r) => ({ start: Number(r.start_time), end: Number(r.end_time) }));
}

function missingRanges(requested: Range, covered: Range[]): Range[] {
  const missing: Range[] = [];
  let cursor = requested.start;
  for (const range of covered) {
    if (range.end <= cursor) continue;
    if (range.start >= requested.end) break;
    if (range.start > cursor) missing.push({ start: cursor, end: range.start });
    cursor = Math.max(cursor, range.end);
    if (cursor >= requested.end) break;
  }
  if (cursor < requested.end)
    missing.push({ start: cursor, end: requested.end });
  return missing;
}

function mergeRanges(ranges: Range[]): Range[] {
  const merged: Range[] = [];
  for (const r of [...ranges].sort((a, b) => a.start - b.start)) {
    const last = merged.at(-1);
    if (last && r.start <= last.end) last.end = Math.max(last.end, r.end);
    else merged.push({ ...r });
  }
  return merged;
}

async function downloadCandles(
  client: RestClient,
  coin: string,
  interval: Interval,
  range: Range,
): Promise<Candle[]> {
  const found = new Map<number, Candle>();
  let endTime = range.end - 1;
  while (endTime >= range.start) {
    const request: GetCandlesRequest = {
      coin,
      interval,
      startTime: range.start,
      endTime,
    };
    const page = await client.getCandles(request);
    let oldest = Infinity;
    for (const candle of page) {
      if (candle.t >= range.start && candle.t < range.end) {
        found.set(candle.t, candle);
      }
      oldest = Math.min(oldest, candle.t);
    }
    if (page.length === 0 || oldest <= range.start) break;
    if (oldest > endTime)
      throw new Error("Candle pagination did not move backwards for " + coin);
    endTime = oldest - 1;
    await sleep(200);
    // A short page means the API has no further retained candles in this range.
    if (page.length < 5000) break;
  }
  return [...found.values()].sort((a, b) => a.t - b.t);
}

async function downloadFunding(
  client: RestClient,
  coin: string,
  range: Range,
): Promise<FundingHistory[]> {
  const found = new Map<number, FundingHistory>();
  let startTime = range.start;
  while (startTime < range.end) {
    const page: FundingHistory[] = await client.getFundingHistory({
      coin,
      startTime,
      endTime: range.end - 1,
    });
    if (page.length === 0) break;
    let newest = -Infinity;
    for (const item of page) {
      if (item.time >= range.start && item.time < range.end)
        found.set(item.time, item);
      newest = Math.max(newest, item.time);
    }
    if (newest < startTime)
      throw new Error("Funding pagination did not move forwards for " + coin);
    startTime = newest + 1;
    if (page.length < 500) break;
    await sleep(200);
  }
  return [...found.values()].sort((a, b) => a.time - b.time);
}

// Coverage ranges are half-open: [start, end).
async function syncDataset<T>(
  db: DatabaseSync,
  network: Network,
  coin: string,
  dataset: string,
  requested: Range,
  refresh: boolean,
  load: (range: Range) => Promise<T[]>,
  save: (rows: T[]) => void,
): Promise<{ downloaded: number; ranges: number }> {
  let downloaded = 0;
  const covered = readCoverage(db, network, coin, dataset);
  const ranges =
    requested.start >= requested.end
      ? []
      : refresh
        ? [requested]
        : missingRanges(requested, covered);
  for (const range of ranges) {
    const rows = await load(range);
    db.exec("BEGIN IMMEDIATE");
    try {
      save(rows);
      const merged = mergeRanges([
        ...readCoverage(db, network, coin, dataset),
        range,
      ]);
      db.prepare(
        "DELETE FROM coverage WHERE network = ? AND coin = ? AND dataset = ?",
      ).run(network, coin, dataset);
      const insert = db.prepare(
        "INSERT INTO coverage (network, coin, dataset, start_time, end_time) VALUES (?, ?, ?, ?, ?)",
      );
      for (const r of merged)
        insert.run(network, coin, dataset, r.start, r.end);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    downloaded += rows.length;
  }
  return { downloaded, ranges: ranges.length };
}

function fundingApplies(coin: string): boolean {
  return !coin.startsWith("@") && !coin.includes("/") && !coin.startsWith("#");
}

async function syncSeries(
  db: DatabaseSync,
  client: RestClient,
  series: Series,
  requested: Range,
  now: number,
  refresh: boolean,
) {
  const { network, coin, interval } = series;
  const step = INTERVALS[interval];
  const candleRange = {
    start: requested.start,
    end: Math.min(requested.end, Math.floor(now / step) * step),
  };
  const candles = await syncDataset(
    db,
    network,
    coin,
    "candles:" + interval,
    candleRange,
    refresh,
    (range) => downloadCandles(client, coin, interval, range),
    (rows) => {
      const insert = db.prepare(`
        INSERT OR REPLACE INTO candles
        (network, coin, interval, time, close_time, open, high, low, close, volume, trades)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const c of rows) {
        insert.run(
          network,
          coin,
          interval,
          c.t,
          c.T,
          numeric(c.o),
          numeric(c.h),
          numeric(c.l),
          numeric(c.c),
          numeric(c.v),
          c.n,
        );
      }
    },
  );
  let funding = { downloaded: 0, ranges: 0 };
  if (fundingApplies(coin)) {
    funding = await syncDataset(
      db,
      network,
      coin,
      "funding",
      {
        start: requested.start,
        end: Math.max(
          requested.start,
          Math.min(requested.end, Math.floor(now / HOUR) * HOUR),
        ),
      },
      refresh,
      (range) => downloadFunding(client, coin, range),
      (rows) => {
        const insert = db.prepare(
          "INSERT OR REPLACE INTO funding (network, coin, time, rate, premium) VALUES (?, ?, ?, ?, ?)",
        );
        for (const f of rows) {
          insert.run(
            network,
            coin,
            f.time,
            numeric(f.fundingRate),
            numeric(f.premium),
          );
        }
      },
    );
  }
  return { network, coin, interval, candles, funding };
}

function readRows(db: DatabaseSync, series: Series, range: Range): ExportRow[] {
  const { network, coin, interval } = series;
  return db
    .prepare(
      `
      SELECT c.time, c.open, c.high, c.low, c.close, c.volume, c.trades,
             SUM(f.rate) AS funding_rate, COUNT(f.time) AS funding_records
      FROM candles c
      LEFT JOIN funding f
        ON f.network = c.network AND f.coin = c.coin
       AND f.time >= c.time AND f.time <= c.close_time
      WHERE c.network = ? AND c.coin = ? AND c.interval = ?
        AND c.time >= ? AND c.time < ?
      GROUP BY c.time
      ORDER BY c.time
    `,
    )
    .all(network, coin, interval, range.start, range.end)
    .map((r) => ({
      network,
      coin,
      interval,
      time: new Date(Number(r.time)).toISOString(),
      open: Number(r.open),
      high: Number(r.high),
      low: Number(r.low),
      close: Number(r.close),
      volume: Number(r.volume),
      trades: Number(r.trades),
      fundingRate:
        r.funding_rate === null || r.funding_rate === undefined
          ? null
          : Number(r.funding_rate),
      fundingRecords: Number(r.funding_records),
    }));
}

function csvCell(value: string | number | null): string {
  if (value === null) return "";
  const s = String(value);
  return /[",\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
}

function toCsv(rows: ExportRow[]): string {
  const fields: (keyof ExportRow)[] = [
    "network",
    "coin",
    "interval",
    "time",
    "open",
    "high",
    "low",
    "close",
    "volume",
    "trades",
    "fundingRate",
    "fundingRecords",
  ];
  return (
    [
      fields.join(","),
      ...rows.map((r) => fields.map((f) => csvCell(r[f])).join(",")),
    ].join("\n") + "\n"
  );
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      coins: { type: "string" },
      coin: { type: "string" },
      interval: { type: "string", default: "1h" },
      days: { type: "string" },
      start: { type: "string" },
      end: { type: "string" },
      db: { type: "string", default: "hyperliquid-history.sqlite" },
      format: { type: "string", default: "json" },
      out: { type: "string" },
      testnet: { type: "boolean", default: false },
      refresh: { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
  });
  const command = positionals[0];
  if (values.help || !command) {
    console.log(
      "Usage: node hyperliquid-historical-data-api.mts <sync|export|gaps|list> [options]",
    );
    console.log("--coins BTC,ETH,HYPE/USDC --coin BTC --interval 1h --days 7");
    console.log(
      "--start 2026-12-01 --end 2026-12-08 --db hyperliquid-history.sqlite",
    );
    console.log("--format json|csv --out history.csv --testnet --refresh");
    return;
  }
  if (
    positionals.length !== 1 ||
    !["sync", "export", "gaps", "list"].includes(command)
  ) {
    throw new Error("Expected one command: sync, export, gaps or list");
  }
  if (!isInterval(values.interval)) {
    throw new Error(
      "Use an interval from: " + Object.keys(INTERVALS).join(", "),
    );
  }
  if (values.format !== "json" && values.format !== "csv") {
    throw new Error("--format must be json or csv");
  }
  const interval = values.interval;
  const network: Network = values.testnet ? "testnet" : "mainnet";
  const now = Date.now();
  if (values.days !== undefined && values.start !== undefined) {
    throw new Error("Use either --days or --start");
  }
  const days = Number(values.days ?? "7");
  if (!Number.isInteger(days) || days < 1 || days > 3650) {
    throw new Error("--days must be an integer from 1 to 3650");
  }
  const end = Math.min(
    now,
    values.end === undefined ? now : parseDate(values.end),
  );
  const step = INTERVALS[interval];
  const start =
    values.start === undefined
      ? Math.ceil((end - days * DAY) / step) * step
      : parseDate(values.start);
  if (start >= end)
    throw new Error(
      "The start must be before the end, and the end must be after 1970",
    );

  if (command !== "sync") {
    await access(values.db);
  }
  const db = openDatabase(values.db);
  try {
    let output: string;
    if (command === "sync") {
      const names = [
        ...new Set(
          (values.coins ?? values.coin ?? "BTC")
            .split(",")
            .map((c) => c.trim()),
        ),
      ];
      if (names.some((n) => !n))
        throw new Error("--coins contains an empty market name");
      const client = new RestClient({ testnet: values.testnet });
      const results: object[] = [];
      const seen = new Set<string>();
      for (const name of names) {
        try {
          const coin = await client.nameToCoin(name);
          db.prepare(
            "INSERT OR REPLACE INTO aliases (network, alias, coin) VALUES (?, ?, ?)",
          ).run(network, name, coin);
          if (seen.has(coin)) continue;
          seen.add(coin);
          results.push(
            await syncSeries(
              db,
              client,
              { network, coin, interval },
              { start, end },
              now,
              values.refresh,
            ),
          );
        } catch (error) {
          process.exitCode = 1;
          results.push({
            network,
            coin: name,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      output = JSON.stringify(results, null, 2) + "\n";
    } else if (command === "list") {
      const list = db
        .prepare(
          `
        SELECT network, coin, interval, COUNT(*) AS candles,
               MIN(time) AS first, MAX(time) AS last
        FROM candles WHERE network = ?
        GROUP BY network, coin, interval ORDER BY coin, interval
      `,
        )
        .all(network)
        .map((r) => ({
          network: r.network,
          coin: r.coin,
          interval: r.interval,
          candles: r.candles,
          first: new Date(Number(r.first)).toISOString(),
          last: new Date(Number(r.last)).toISOString(),
        }));
      output = JSON.stringify(list, null, 2) + "\n";
    } else {
      let coin = values.coin ?? "BTC";
      const alias = db
        .prepare("SELECT coin FROM aliases WHERE network = ? AND alias = ?")
        .get(network, coin);
      if (alias) coin = String(alias.coin);
      const range = {
        start:
          values.start !== undefined || values.days !== undefined ? start : 0,
        end: values.end !== undefined || values.days !== undefined ? end : now,
      };
      const rows = readRows(db, { network, coin, interval }, range);
      if (command === "gaps") {
        const missing: string[] = [];
        const times = new Set(rows.map((r) => Date.parse(r.time)));
        const gapStart =
          values.start !== undefined || values.days !== undefined
            ? Math.ceil(range.start / step) * step
            : rows[0]
              ? Date.parse(rows[0].time)
              : 0;
        const gapEnd = Math.min(range.end, Math.floor(now / step) * step);
        if (
          rows.length > 0 ||
          values.start !== undefined ||
          values.days !== undefined
        ) {
          for (let t = gapStart; t < gapEnd; t += step) {
            if (!times.has(t)) missing.push(new Date(t).toISOString());
          }
        }
        const fundingCoverage = readCoverage(db, network, coin, "funding");
        const candleCoverage = readCoverage(
          db,
          network,
          coin,
          "candles:" + interval,
        );
        const iso = (r: Range) => ({
          start: new Date(r.start).toISOString(),
          end: new Date(r.end).toISOString(),
        });
        output =
          JSON.stringify(
            {
              network,
              coin,
              interval,
              storedCandles: rows.length,
              missingCandles: missing.length,
              firstCandle: rows[0]?.time ?? null,
              missing: missing,
              candleCoverage: candleCoverage.map(iso),
              fundingCoverage: fundingCoverage.map(iso),
            },
            null,
            2,
          ) + "\n";
      } else {
        output =
          values.format === "csv"
            ? toCsv(rows)
            : JSON.stringify(rows, null, 2) + "\n";
      }
    }
    if (values.out) await writeFile(values.out, output, { flag: "wx" });
    else process.stdout.write(output);
  } finally {
    db.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
