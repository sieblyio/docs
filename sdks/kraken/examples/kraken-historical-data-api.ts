import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  DerivativesClient,
  SpotClient,
  type FuturesGetCandlesParams,
  type SpotGetOHLCParams,
  type SpotOHLCData,
  type SpotTradeData,
} from "@siebly/kraken-api";

type Cell = string | number | boolean | null;
export interface Row {
  id: string;
  time: number;
  [key: string]: Cell;
}
type Dataset =
  | "candles"
  | "rebuilt-candles"
  | "trades"
  | "funding"
  | "account-trades"
  | "ledger";
type Market = "spot" | "futures";
type TickType = FuturesGetCandlesParams["tickType"];
export interface Archive {
  version: 1;
  kind: "kraken-historical-data";
  dataset: Dataset;
  market: Market;
  symbol: string;
  interval: string;
  priceType: TickType;
  start: number;
  end: number;
  updatedAt: number;
  complete: boolean;
  cursor: string | null;
  notes: string[];
  rows: Row[];
}
interface Clients {
  spot: Pick<
    SpotClient,
    "getCandles" | "getRecentTrades" | "getTradesHistory" | "getLedgersInfo"
  >;
  futures: Pick<
    DerivativesClient,
    "getCandles" | "getTradeHistory" | "getHistoricalFundingRates"
  >;
}
const intervals: Record<
  string,
  {
    ms: number;
    spot?: NonNullable<SpotGetOHLCParams["interval"]>;
    futures: FuturesGetCandlesParams["resolution"];
  }
> = {
  "1m": { ms: 60000, spot: 1, futures: "1m" },
  "5m": { ms: 300000, spot: 5, futures: "5m" },
  "15m": { ms: 900000, spot: 15, futures: "15m" },
  "30m": { ms: 1800000, spot: 30, futures: "30m" },
  "1h": { ms: 3600000, spot: 60, futures: "1h" },
  "4h": { ms: 14400000, spot: 240, futures: "4h" },
  "12h": { ms: 43200000, futures: "12h" },
  "1d": { ms: 86400000, spot: 1440, futures: "1d" },
  "1w": { ms: 604800000, spot: 10080, futures: "1w" },
};

function interval(name: string) {
  const value = Object.hasOwn(intervals, name) ? intervals[name] : undefined;
  if (!value) throw new Error("Unknown interval: " + name);
  return value;
}
function bucket(time: number, name: string): number {
  const ms = interval(name).ms;
  const offset = 0;
  return Math.floor((time - offset) / ms) * ms + offset;
}
function obj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function num(v: unknown, name: string): number {
  const n =
    typeof v === "number"
      ? v
      : typeof v === "string" && v.trim() !== ""
        ? Number(v)
        : NaN;
  if (!Number.isFinite(n)) throw new Error(name + " is not a finite number.");
  return n;
}
function integer(
  raw: string | undefined,
  fallback: number,
  name: string,
  min: number,
  max: number,
): number {
  const n = raw === undefined ? fallback : num(raw, name);
  if (!Number.isInteger(n) || n < min || n > max)
    throw new Error(
      "--" + name + " must be an integer from " + min + " to " + max + ".",
    );
  return n;
}
function date(raw: string): number {
  if (
    !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2}))?$/.test(
      raw,
    )
  )
    throw new Error(
      "Use a date such as 2026-12-01 or a timestamp with a time zone.",
    );
  const n = Date.parse(raw.length === 10 ? raw + "T00:00:00Z" : raw);
  const day = Date.parse(raw.slice(0, 10) + "T00:00:00Z");
  if (
    !Number.isFinite(n) ||
    !Number.isFinite(day) ||
    new Date(day).toISOString().slice(0, 10) !== raw.slice(0, 10)
  )
    throw new Error("Invalid date: " + raw);
  return n;
}
const iso = (n: number): string => new Date(n).toISOString();
const err = (e: unknown): string => {
  if (e instanceof Error) return e.message;
  if (e !== null && typeof e === "object") {
    try {
      return JSON.stringify(e);
    } catch {
      return "Unknown error";
    }
  }
  return String(e);
};
const sleep = (ms: number): Promise<void> =>
  new Promise((r) => setTimeout(r, ms));
function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error("Set " + name + ".");
  return value;
}
function normalise(input: string, market: Market): string {
  const s = input.trim().toUpperCase();
  if (market === "futures") {
    if (!/^(PF|PI|FI|FF|PV|FE|FV)_[A-Z0-9]+$/.test(s))
      throw new Error("Use a Kraken Futures contract such as PF_XBTUSD.");
    return s;
  }
  const pair = s
    .split("/")
    .map((p) => (p === "BTC" ? "XBT" : p === "DOGE" ? "XDG" : p))
    .join("")
    .replace(/^BTC(?=USD|EUR|GBP|USDT|USDC|JPY|CAD|AUD|ETH)/, "XBT");
  if (!/^[A-Z0-9.]+$/.test(pair))
    throw new Error("Invalid Spot pair: " + input);
  return pair;
}
function series<T extends SpotOHLCData | SpotTradeData>(data: object): T[] {
  const entries = Object.entries(data).filter(
    ([key, value]) => key !== "last" && Array.isArray(value),
  );
  if (entries.length !== 1 || !entries[0])
    throw new Error("Expected one Kraken market in the response.");
  // Both SDK response types define their array entries with the requested tuple type.
  return entries[0][1] as T[];
}

let requestDelay = 1000;
let lastRequest = 0;
async function request<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const wait = lastRequest + requestDelay - Date.now();
    if (wait > 0) await sleep(wait);
    lastRequest = Date.now();
    try {
      const response = await fn();
      if (
        obj(response) &&
        Array.isArray(response.error) &&
        response.error.length
      )
        throw new Error(response.error.join("; "));
      return response;
    } catch (error) {
      const retry =
        /rate.?limit|too many requests|EService:|EGeneral:Temporary|EGeneral:Internal|429|502|503|504|ECONNRESET|ETIMEDOUT|timeout/i.test(
          err(error),
        );
      if (!retry || attempt >= 3) throw error;
      await sleep(2000 * 2 ** attempt);
    }
  }
}

function isRow(v: unknown): v is Row {
  return (
    obj(v) &&
    typeof v.id === "string" &&
    typeof v.time === "number" &&
    Number.isFinite(v.time) &&
    Object.values(v).every(
      (x) =>
        x === null ||
        typeof x === "string" ||
        typeof x === "boolean" ||
        (typeof x === "number" && Number.isFinite(x)),
    )
  );
}
function isArchive(v: unknown): v is Archive {
  return (
    obj(v) &&
    v.version === 1 &&
    v.kind === "kraken-historical-data" &&
    typeof v.dataset === "string" &&
    [
      "candles",
      "rebuilt-candles",
      "trades",
      "funding",
      "account-trades",
      "ledger",
    ].includes(v.dataset) &&
    (v.market === "spot" || v.market === "futures") &&
    typeof v.symbol === "string" &&
    typeof v.interval === "string" &&
    (v.priceType === "trade" ||
      v.priceType === "mark" ||
      v.priceType === "spot") &&
    typeof v.start === "number" &&
    typeof v.end === "number" &&
    typeof v.updatedAt === "number" &&
    typeof v.complete === "boolean" &&
    (v.cursor === null || typeof v.cursor === "string") &&
    Array.isArray(v.notes) &&
    v.notes.every((n) => typeof n === "string") &&
    Array.isArray(v.rows) &&
    v.rows.every(isRow)
  );
}
export function load(file: string): Archive {
  const data: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (!isArchive(data))
    throw new Error("Not a Kraken historical data archive: " + file);
  return data;
}
const sorted = (rows: Iterable<Row>): Row[] =>
  [...rows].sort(
    (a, b) =>
      a.time - b.time || a.id.localeCompare(b.id, "en", { numeric: true }),
  );
function merge(a: Row[], b: Row[]): Row[] {
  return sorted(new Map([...a, ...b].map((r) => [r.id, r])).values());
}
function save(file: string, a: Archive): void {
  a.rows = sorted(a.rows);
  a.updatedAt = Date.now();
  const tmp = file + "." + process.pid + ".tmp";
  writeFileSync(tmp, JSON.stringify(a) + "\n", { mode: 0o600 });
  renameSync(tmp, file);
}

// #region candles
export async function downloadCandles(
  clients: Clients,
  a: Archive,
  maxPages: number,
  now = Date.now(),
): Promise<void> {
  const config = interval(a.interval);
  const ms = config.ms;
  const rows = new Map<number, Row>();
  const add = (
    time: number,
    values: (string | number)[],
    volume: number,
    vwap: number | null,
    trades: number | null,
  ) => {
    if (time < a.start || time >= a.end || time + ms > now || time + ms > a.end)
      return;
    rows.set(time, {
      id: String(time),
      time,
      open: num(values[0], "Open"),
      high: num(values[1], "High"),
      low: num(values[2], "Low"),
      close: num(values[3], "Close"),
      volume: num(volume, "Volume"),
      vwap,
      trades,
    });
  };
  a.notes = [];
  a.complete = true;
  if (a.market === "spot") {
    if (!config.spot)
      throw new Error(
        "Kraken Spot does not provide the " + a.interval + " interval.",
      );
    const spotInterval = config.spot;
    const response = await request(() =>
      clients.spot.getCandles({
        pair: a.symbol,
        interval: spotInterval,
        since: Math.max(0, Math.floor(a.start / 1000) - 1),
      }),
    );
    const data = series<SpotOHLCData>(response.result);
    for (const c of data)
      add(
        c[0] * 1000,
        c.slice(1, 5),
        num(c[6], "Volume"),
        num(c[5], "VWAP"),
        c[7],
      );
    const first =
      bucket(a.start, a.interval) === a.start
        ? a.start
        : bucket(a.start, a.interval) + ms;
    if (!data[0] || data[0][0] * 1000 > first) {
      a.complete = false;
      a.notes.push(
        "The Spot response begins after the requested start. Kraken returns only its most recent 720 Spot candles. Use rebuild to create older candles from public trades.",
      );
    }
  } else {
    let page = 0;
    for (let cursor = a.start; cursor < a.end; cursor += 500 * ms) {
      if (page++ >= maxPages) {
        a.complete = false;
        a.notes.push(
          "Stopped after " + maxPages + " pages at " + iso(cursor) + ".",
        );
        break;
      }
      const from = cursor;
      const to = Math.min(a.end, cursor + 500 * ms);
      const response = await request(() =>
        clients.futures.getCandles({
          tickType: a.priceType,
          symbol: a.symbol,
          resolution: config.futures,
          from: Math.floor(from / 1000),
          to: Math.floor(to / 1000),
        }),
      );
      for (const c of response.candles)
        add(c.time, [c.open, c.high, c.low, c.close], c.volume, null, null);
    }
  }
  a.rows = sorted(rows.values());
}
// #endregion

// #region trades
interface Trade {
  id: string;
  time: number;
  price: number;
  size: number;
  side: string;
}
function addTrade(candles: Map<number, Row>, t: Trade, name: string): void {
  const time = bucket(t.time, name);
  const old = candles.get(time);
  if (!old) {
    candles.set(time, {
      id: String(time),
      time,
      open: t.price,
      high: t.price,
      low: t.price,
      close: t.price,
      volume: t.size,
      vwap: t.price,
      trades: 1,
    });
    return;
  }
  const volume = num(old.volume, "Volume");
  const combined = volume + t.size;
  old.high = Math.max(num(old.high, "High"), t.price);
  old.low = Math.min(num(old.low, "Low"), t.price);
  old.close = t.price;
  old.vwap =
    combined > 0
      ? (num(old.vwap, "VWAP") * volume + t.price * t.size) / combined
      : t.price;
  old.volume = combined;
  old.trades = num(old.trades, "Trade count") + 1;
}

export async function downloadTrades(
  clients: Clients,
  a: Archive,
  maxPages: number,
  persist?: () => void,
): Promise<void> {
  if (a.complete) throw new Error("This download is already complete.");
  const candles = new Map(a.rows.map((r) => [r.time, r]));
  const trades = new Map(a.rows.map((r) => [r.id, r]));
  let cursor =
    a.cursor ??
    (a.market === "spot"
      ? String(BigInt(a.start) * 1000000n - (a.start > 0 ? 1n : 0n))
      : iso(a.end));
  a.notes = [];
  const store = () => {
    a.rows = sorted(
      a.dataset === "rebuilt-candles" ? candles.values() : trades.values(),
    );
    persist?.();
  };
  for (let page = 0; page < maxPages; page++) {
    let batch: Trade[];
    let next: string | undefined;
    const current = cursor;
    if (a.market === "spot") {
      const response = await request(() =>
        clients.spot.getRecentTrades({
          pair: a.symbol,
          since: current,
          count: 1000,
        }),
      );
      batch = series<SpotTradeData>(response.result).map((t) => ({
        id: String(t[6]),
        time: Math.round(t[2] * 1000),
        price: num(t[0], "Trade price"),
        size: num(t[1], "Trade size"),
        side: t[3] === "b" ? "buy" : t[3] === "s" ? "sell" : t[3],
      }));
      next = response.result.last;
    } else {
      const response = await request(() =>
        clients.futures.getTradeHistory({
          symbol: a.symbol,
          lastTime: current,
        }),
      );
      batch = response.history.map((t) => ({
        id:
          t.uid ??
          String(t.trade_id ?? t.time + ":" + t.price + ":" + (t.size ?? "")),
        time: Date.parse(t.time),
        price: num(t.price, "Trade price"),
        size: num(t.size ?? 0, "Trade size"),
        side: t.side ?? "unknown",
      }));
      for (const t of response.history)
        if (next === undefined || Date.parse(t.time) < Date.parse(next))
          next = t.time;
    }
    let done = batch.length === 0;
    for (const t of batch) {
      if (!Number.isFinite(t.time))
        throw new Error("Kraken returned an invalid trade time.");
      if (
        (a.market === "spot" && t.time >= a.end) ||
        (a.market === "futures" && t.time < a.start)
      )
        done = true;
      if (t.time < a.start || t.time >= a.end) continue;
      if (a.dataset === "rebuilt-candles") addTrade(candles, t, a.interval);
      else trades.set(t.id, { ...t });
    }
    if (
      a.market === "spot" &&
      next !== undefined &&
      /^\d+$/.test(next) &&
      Number(BigInt(next) / 1000000n) >= a.end
    )
      done = true;
    const advanced =
      next !== undefined &&
      (a.market === "spot"
        ? /^\d+$/.test(next) && BigInt(next) > BigInt(current)
        : Date.parse(next) < Date.parse(current));
    if (advanced && next !== undefined) cursor = next;
    a.cursor = cursor;
    if (done) {
      if (batch.length === 0)
        a.notes.push("Kraken returned no further trades for this request.");
      a.complete = true;
      a.cursor = null;
      store();
      return;
    }
    if (!advanced) {
      a.notes.push("Kraken's trade cursor did not advance.");
      store();
      throw new Error("Kraken's trade cursor did not advance.");
    }
    store();
  }
  a.notes.push(
    "Page limit reached. Run resume with the same archive to continue.",
  );
  store();
}
// #endregion

// #region account
export async function downloadAccount(
  clients: Clients,
  a: Archive,
  maxPages: number,
  persist?: () => void,
): Promise<void> {
  let cursor = a.cursor ?? undefined;
  a.notes = [];
  a.complete = false;
  for (let page = 0; page < maxPages; page++) {
    const common = {
      start: Math.floor(a.start / 1000),
      end: Math.ceil(a.end / 1000),
      with_cursor: true,
      ...(cursor ? { cursor } : {}),
    };
    const rows: Row[] = [];
    let next: string | null | undefined;
    let count = 0;
    if (a.dataset === "account-trades") {
      const response = await request(() =>
        clients.spot.getTradesHistory({
          ...common,
          ...(a.symbol !== "ALL" ? { pair: a.symbol } : {}),
        }),
      );
      const entries = Object.entries(response.result.trades);
      count = entries.length;
      for (const [id, t] of entries)
        rows.push({
          id,
          time: Math.round(t.time * 1000),
          orderId: t.ordertxid ?? null,
          symbol: t.pair,
          side: t.type,
          orderType: t.ordertype,
          price: t.price,
          volume: t.vol,
          cost: t.cost,
          tradingCost: t.fee,
          maker: t.maker,
        });
      next = response.result.cursor?.next;
    } else {
      const response = await request(() =>
        clients.spot.getLedgersInfo({
          ...common,
          ...(a.symbol !== "ALL" ? { asset: a.symbol } : {}),
        }),
      );
      const entries = Object.entries(response.result.ledger);
      count = entries.length;
      for (const [id, l] of entries)
        rows.push({
          id,
          time: Math.round(l.time * 1000),
          referenceId: l.refid,
          type: l.type,
          subtype: l.subtype,
          asset: l.asset,
          amount: l.amount,
          tradingCost: l.fee,
          balance: l.balance,
        });
      next = response.result.cursor?.next;
    }
    a.rows = merge(
      a.rows,
      rows.filter((r) => r.time >= a.start && r.time < a.end),
    );
    if (!next) {
      a.complete = true;
      a.cursor = null;
      persist?.();
      return;
    }
    if (next === cursor || count === 0)
      throw new Error("Kraken account history pagination did not advance.");
    cursor = next;
    a.cursor = cursor;
    persist?.();
  }
  a.notes.push(
    "Page limit reached. Run resume with the same archive to continue.",
  );
  persist?.();
}
// #endregion

async function downloadFunding(clients: Clients, a: Archive): Promise<void> {
  const response = await request(() =>
    clients.futures.getHistoricalFundingRates({ symbol: a.symbol }),
  );
  a.rows = sorted(
    response.rates
      .map((r): Row => {
        const time = Date.parse(r.timestamp);
        if (!Number.isFinite(time))
          throw new Error("Invalid funding timestamp.");
        return {
          id: String(time),
          time,
          fundingRate: num(r.fundingRate, "Funding rate"),
          relativeFundingRate: num(
            r.relativeFundingRate,
            "Relative funding rate",
          ),
        };
      })
      .filter((r) => r.time >= a.start && r.time < a.end),
  );
  a.complete = true;
  a.cursor = null;
  a.notes = [];
}

// #region export
export function resample(a: Archive, target: string): Row[] {
  if (a.dataset !== "candles" && a.dataset !== "rebuilt-candles")
    throw new Error("Only candle archives can be resampled.");
  const sourceMs = interval(a.interval).ms;
  const targetMs = interval(target).ms;
  if (targetMs < sourceMs || targetMs % sourceMs !== 0)
    throw new Error(
      "The new interval must be a multiple of " + a.interval + ".",
    );
  const groups = new Map<number, Row[]>();
  for (const r of sorted(a.rows)) {
    const key = bucket(r.time, target);
    const list = groups.get(key);
    if (list) list.push(r);
    else groups.set(key, [r]);
  }
  const result: Row[] = [];
  for (const [time, list] of groups) {
    if (time < a.start || time + targetMs > a.end) continue;
    const first = list[0];
    const last = list[list.length - 1];
    if (!first || !last) continue;
    let high = -Infinity,
      low = Infinity,
      volume = 0,
      weighted = 0,
      trades = 0;
    let hasVwap = true,
      hasTrades = true;
    for (const r of list) {
      high = Math.max(high, num(r.high, "High"));
      low = Math.min(low, num(r.low, "Low"));
      const v = num(r.volume, "Volume");
      volume += v;
      if (r.vwap === null || r.vwap === undefined) hasVwap = false;
      else weighted += num(r.vwap, "VWAP") * v;
      if (r.trades === null || r.trades === undefined) hasTrades = false;
      else trades += num(r.trades, "Trade count");
    }
    result.push({
      id: String(time),
      time,
      open: first.open ?? null,
      high,
      low,
      close: last.close ?? null,
      volume,
      vwap: hasVwap && volume > 0 ? weighted / volume : null,
      trades: hasTrades ? trades : null,
    });
  }
  return result;
}

export function inspect(a: Archive): Record<string, unknown> {
  const rows = sorted(a.rows);
  const first = rows[0],
    last = rows[rows.length - 1];
  const report: Record<string, unknown> = {
    dataset: a.dataset,
    market: a.market,
    symbol: a.symbol,
    start: iso(a.start),
    end: iso(a.end),
    rows: rows.length,
    first: first ? iso(first.time) : null,
    last: last ? iso(last.time) : null,
    complete: a.complete,
    notes: a.notes,
  };
  if (a.dataset === "candles" || a.dataset === "rebuilt-candles") {
    const ms = interval(a.interval).ms;
    const present = new Set(rows.map((r) => r.time));
    const gaps: { start: string; end: string; intervals: number }[] = [];
    let expected = 0,
      missing = 0;
    let gap: number | undefined;
    let t = bucket(a.start, a.interval);
    if (t < a.start) t += ms;
    const closeGap = (end: number) => {
      if (gap !== undefined)
        gaps.push({
          start: iso(gap),
          end: iso(end),
          intervals: Math.round((end - gap) / ms),
        });
      gap = undefined;
    };
    for (; t + ms <= a.end; t += ms) {
      expected++;
      if (present.has(t)) closeGap(t);
      else {
        missing++;
        gap ??= t;
      }
    }
    closeGap(t);
    Object.assign(report, {
      interval: a.interval,
      expectedIntervals: expected,
      missingIntervals: missing,
      gapCount: gaps.length,
      gaps: gaps.slice(0, 20),
    });
  }
  return report;
}
function csvCell(v: Cell | undefined): string {
  if (v === null || v === undefined) return "";
  let s = String(v);
  if (
    typeof v === "string" &&
    /^[=+@\-\t\r]/.test(s) &&
    !/^-?\d+(\.\d+)?$/.test(s)
  )
    s = "'" + s;
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
export function csv(a: Archive, rows: Row[]): string {
  const fields = [...new Set(rows.flatMap((r) => Object.keys(r)))].filter(
    (k) => k !== "time",
  );
  return (
    [
      ["datetime", "market", "dataset", "archiveSymbol", ...fields]
        .map(csvCell)
        .join(","),
      ...rows.map((r) =>
        [iso(r.time), a.market, a.dataset, a.symbol, ...fields.map((f) => r[f])]
          .map(csvCell)
          .join(","),
      ),
    ].join("\n") + "\n"
  );
}

export async function toSqlite(a: Archive, file: string): Promise<void> {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(file);
  try {
    db.exec(
      "CREATE TABLE IF NOT EXISTS kraken_history (" +
        "dataset TEXT NOT NULL, market TEXT NOT NULL, symbol TEXT NOT NULL, " +
        "interval TEXT NOT NULL, price_type TEXT NOT NULL, id TEXT NOT NULL, " +
        "time INTEGER NOT NULL, data TEXT NOT NULL, " +
        "PRIMARY KEY (dataset, market, symbol, interval, price_type, id))",
    );
    db.exec(
      "CREATE INDEX IF NOT EXISTS kraken_history_time ON kraken_history (symbol, time)",
    );
    db.exec("BEGIN");
    try {
      const insert = db.prepare(
        "INSERT INTO kraken_history (dataset, market, symbol, interval, price_type, id, time, data) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?, ?) " +
          "ON CONFLICT (dataset, market, symbol, interval, price_type, id) " +
          "DO UPDATE SET time = excluded.time, data = excluded.data",
      );
      for (const r of a.rows)
        insert.run(
          a.dataset,
          a.market,
          a.symbol,
          a.interval,
          a.priceType,
          r.id,
          r.time,
          JSON.stringify(r),
        );
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  } finally {
    db.close();
  }
}
// #endregion

async function download(
  clients: Clients,
  a: Archive,
  maxPages: number,
  persist?: () => void,
): Promise<void> {
  switch (a.dataset) {
    case "candles":
      await downloadCandles(clients, a, maxPages);
      break;
    case "trades":
    case "rebuilt-candles":
      await downloadTrades(clients, a, maxPages, persist);
      break;
    case "funding":
      await downloadFunding(clients, a);
      break;
    case "account-trades":
    case "ledger":
      await downloadAccount(clients, a, maxPages, persist);
      break;
  }
  persist?.();
}

function summary(a: Archive, file: string): void {
  const report = inspect(a);
  delete report.gaps;
  delete report.gapCount;
  console.log(JSON.stringify({ file, ...report }));
}

export async function main(args = process.argv.slice(2)): Promise<void> {
  const { values: v, positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {
      market: { type: "string" },
      symbol: { type: "string" },
      asset: { type: "string" },
      interval: { type: "string" },
      "price-type": { type: "string" },
      start: { type: "string" },
      end: { type: "string" },
      days: { type: "string" },
      hours: { type: "string" },
      "max-pages": { type: "string" },
      delay: { type: "string" },
      out: { type: "string" },
      dir: { type: "string" },
      archive: { type: "string" },
      format: { type: "string" },
      resample: { type: "string" },
      db: { type: "string" },
      overwrite: { type: "boolean" },
    },
  });
  const command = positionals[0];
  if (
    !command ||
    positionals.length !== 1 ||
    ![
      "candles",
      "rebuild",
      "trades",
      "funding",
      "account-trades",
      "ledger",
      "resume",
      "update",
      "inspect",
      "export",
      "sqlite",
    ].includes(command)
  )
    throw new Error(
      "Use candles, rebuild, trades, funding, account-trades, ledger, resume, update, inspect, export or sqlite.",
    );
  requestDelay = integer(v.delay, 1000, "delay", 0, 60000);
  const maxPages = integer(v["max-pages"], 100, "max-pages", 1, 10000);
  const createClients = (privateData: boolean): Clients => ({
    spot: new SpotClient(
      privateData
        ? {
            apiKey: required("KRAKEN_API_KEY"),
            apiSecret: required("KRAKEN_API_SECRET"),
          }
        : {},
      { timeout: 15000 },
    ),
    futures: new DerivativesClient({}, { timeout: 15000 }),
  });

  if (["resume", "update", "inspect", "export", "sqlite"].includes(command)) {
    const file = v.archive;
    if (!file) throw new Error("Choose an archive with --archive <file.json>.");
    const a = load(file);
    if (command === "inspect") {
      console.log(JSON.stringify(inspect(a), null, 2));
      return;
    }
    if (command === "export") {
      if (!v.out) throw new Error("Choose an export file with --out.");
      if (resolve(v.out) === resolve(file))
        throw new Error("The export file must differ from the archive.");
      const format = v.format ?? (v.out.endsWith(".json") ? "json" : "csv");
      if (format !== "csv" && format !== "json")
        throw new Error("--format must be csv or json.");
      const rows = v.resample ? resample(a, v.resample) : sorted(a.rows);
      let exported: Archive = {
        ...a,
        interval: v.resample ?? a.interval,
        rows,
      };
      if (v.resample) {
        const ms = interval(v.resample).ms;
        const begin = bucket(a.start, v.resample);
        exported = {
          ...exported,
          start: begin === a.start ? begin : begin + ms,
          end: bucket(a.end, v.resample),
        };
      }
      const data =
        format === "csv"
          ? csv(a, rows)
          : JSON.stringify(exported, null, 2) + "\n";
      writeFileSync(v.out, data, {
        flag: v.overwrite ? "w" : "wx",
        mode: 0o600,
      });
      console.log("Exported " + rows.length + " rows to " + v.out + ".");
      return;
    }
    if (command === "sqlite") {
      if (!v.db) throw new Error("Choose a database with --db <file.sqlite>.");
      if (resolve(v.db) === resolve(file))
        throw new Error("The database must differ from the archive.");
      await toSqlite(a, v.db);
      console.log("Saved " + a.rows.length + " rows to " + v.db + ".");
      return;
    }
    for (const key of [
      "market",
      "symbol",
      "asset",
      "interval",
      "price-type",
      "start",
      "end",
      "days",
      "hours",
    ] as const)
      if (v[key] !== undefined)
        throw new Error(
          "The archive stores --" + key + ". Omit it for resume and update.",
        );
    const privateData =
      a.dataset === "account-trades" || a.dataset === "ledger";
    const clients = createClients(privateData);
    if (command === "resume") {
      if (a.complete) {
        console.log("This archive is already complete.");
        return;
      }
      if (
        a.dataset !== "trades" &&
        a.dataset !== "rebuilt-candles" &&
        !privateData
      )
        throw new Error(
          "Only trade and account downloads can resume. Download candles again with a higher --max-pages value.",
        );
      try {
        await download(clients, a, maxPages, () => save(file, a));
      } finally {
        save(file, a);
      }
      summary(a, file);
      return;
    }
    if (!a.complete)
      throw new Error(
        "Finish the incomplete download before updating this archive.",
      );
    const now = Date.now();
    const candleData =
      a.dataset === "candles" || a.dataset === "rebuilt-candles";
    const end = candleData ? bucket(now, a.interval) : now;
    if (end <= a.end) {
      console.log("No new interval has closed since this archive ended.");
      return;
    }
    const next: Archive = {
      ...a,
      start: privateData ? Math.max(a.start, a.end - 86400000) : a.end,
      end,
      rows: [],
      complete: false,
      cursor: null,
      notes: [],
    };
    await download(clients, next, maxPages);
    if (!next.complete) {
      console.error(next.notes.join("\n"));
      throw new Error(
        "The update is incomplete. The existing archive was not changed. Download the missing range as a separate archive.",
      );
    }
    const combined = { ...a, end, rows: merge(a.rows, next.rows) };
    save(file, combined);
    summary(combined, file);
    return;
  }

  const privateData = command === "account-trades" || command === "ledger";
  const market = v.market ?? (command === "funding" ? "futures" : "spot");
  if (market !== "spot" && market !== "futures")
    throw new Error("--market must be spot or futures.");
  if ((command === "rebuild" || privateData) && market !== "spot")
    throw new Error(command + " supports Spot only.");
  if (command === "funding" && market !== "futures")
    throw new Error("Funding supports Futures only.");
  if (
    command !== "candles" &&
    command !== "rebuild" &&
    command !== "trades" &&
    command !== "funding" &&
    command !== "account-trades" &&
    command !== "ledger"
  )
    throw new Error("Unsupported command.");
  const dataset: Dataset = command === "rebuild" ? "rebuilt-candles" : command;
  const candleData = dataset === "candles" || dataset === "rebuilt-candles";
  const name = v.interval ?? "1h";
  interval(name);
  if (dataset === "candles" && market === "spot" && name === "12h")
    throw new Error(
      "Download another Spot interval and resample it, or choose a different interval.",
    );
  if (!candleData && v.interval)
    throw new Error("--interval applies to candles and rebuild.");
  const priceType = v["price-type"] ?? "trade";
  if (priceType !== "trade" && priceType !== "mark" && priceType !== "spot")
    throw new Error("--price-type must be trade, mark or spot.");
  if (v["price-type"] && (market !== "futures" || dataset !== "candles"))
    throw new Error("--price-type applies to Futures candles only.");
  if (v.days !== undefined && v.hours !== undefined)
    throw new Error("Use either --days or --hours.");
  if (v.start !== undefined && (v.days !== undefined || v.hours !== undefined))
    throw new Error("Use --start or a duration, not both.");

  const now = Date.now();
  let end = v.end ? date(v.end) : now;
  if (end > now) throw new Error("--end cannot be in the future.");
  const short = dataset === "trades" || dataset === "rebuilt-candles";
  const duration =
    v.hours !== undefined
      ? integer(v.hours, 1, "hours", 1, 87600) * 3600000
      : integer(v.days, short ? 1 : 7, "days", 1, 3650) * 86400000;
  let start = v.start ? date(v.start) : end - duration;
  if (candleData && !v.end) end = bucket(end, name);
  if (candleData && !v.start) start = bucket(start, name);
  if (start >= end) throw new Error("The start must be before the end.");
  if (
    dataset === "rebuilt-candles" &&
    (bucket(start, name) !== start || bucket(end, name) !== end)
  )
    throw new Error(
      "For rebuild, align --start and --end to the beginning of an interval.",
    );

  let symbols: string[];
  if (command === "ledger") {
    if (v.symbol) throw new Error("Use --asset to filter ledger entries.");
    symbols = [
      v.asset ? v.asset.toUpperCase().replace(/^BTC$/, "XXBT") : "ALL",
    ];
  } else if (command === "account-trades") {
    if (v.asset) throw new Error("--asset applies to ledger only.");
    symbols = [v.symbol ? normalise(v.symbol, "spot") : "ALL"];
  } else {
    if (v.asset) throw new Error("--asset applies to ledger only.");
    symbols = [
      ...new Set(
        (v.symbol ?? (market === "spot" ? "XBTUSD" : "PF_XBTUSD"))
          .split(",")
          .map((s) => normalise(s, market)),
      ),
    ];
  }
  if (symbols.length > 20)
    throw new Error("Download at most 20 symbols in one run.");
  if (v.out && v.dir) throw new Error("Use either --out or --dir.");
  if (symbols.length > 1 && !v.dir)
    throw new Error("Use --dir when downloading several symbols.");
  if (v.dir) mkdirSync(v.dir, { recursive: true });
  const files = symbols.map((symbol) =>
    v.dir
      ? join(
          v.dir,
          "kraken-" +
            market +
            "-" +
            dataset +
            "-" +
            symbol +
            (candleData ? "-" + name + "-" + priceType : "") +
            ".json",
        )
      : v.out ?? "kraken-" + market + "-" + dataset + "-" + symbol + ".json",
  );
  for (const file of files)
    if (existsSync(file) && !v.overwrite)
      throw new Error(
        file + " already exists. Choose another file or add --overwrite.",
      );

  const clients = createClients(privateData);
  let failures = 0;
  for (let i = 0; i < symbols.length; i++) {
    const symbol = symbols[i],
      file = files[i];
    if (!symbol || !file) throw new Error("Missing symbol or output file.");
    const a: Archive = {
      version: 1,
      kind: "kraken-historical-data",
      dataset,
      market,
      symbol,
      interval: candleData ? name : "",
      priceType,
      start,
      end,
      updatedAt: Date.now(),
      complete: false,
      cursor: null,
      notes: [],
      rows: [],
    };
    let received = false;
    try {
      await download(clients, a, maxPages, () => {
        save(file, a);
        received = true;
      });
    } catch (error) {
      failures++;
      if (
        a.rows.length &&
        (dataset === "trades" || dataset === "rebuilt-candles" || privateData)
      ) {
        a.notes.push("Download interrupted: " + err(error));
        save(file, a);
        received = true;
      }
      console.error(
        symbol +
          ": " +
          err(error) +
          (received ? " Saved progress to " + file + "." : ""),
      );
    }
    if (received) summary(a, file);
  }
  if (failures) process.exitCode = 1;
}

if (/^kraken-historical-data-api\.(ts|mts|js|mjs)$/.test(basename(process.argv[1] ?? ""))) {
  main().catch((error: unknown) => {
    console.error(err(error));
    process.exitCode = 1;
  });
}
