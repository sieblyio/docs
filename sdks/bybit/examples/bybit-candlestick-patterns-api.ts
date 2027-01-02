import { RestClientV5, type KlineIntervalV3 } from "bybit-api";
import { appendFileSync, closeSync, mkdirSync, openSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, extname, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";

function validate(s: Series): void {
  choose(s.category, ["spot", "linear", "inverse"], "market");
}
const clients = new Map<string, RestClientV5>();
function clientFor(network: string): RestClientV5 {
  let client = clients.get(network);
  if (!client) {
    client = new RestClientV5(
      { testnet: network === "testnet" },
      { timeout: 15000 },
    );
    clients.set(network, client);
  }
  return client;
}
async function unwrap<R>(
  fn: () => Promise<{
    retCode: number;
    retMsg: string;
    result: R;
  }>,
): Promise<R> {
  return request(async () => {
    const response = await fn();
    if (
      response.retCode === 10006 ||
      response.retCode === 10016 ||
      response.retCode === 10000
    ) {
      throw new TemporaryError(
        "Bybit error " + response.retCode + ": " + response.retMsg,
      );
    }
    if (response.retCode !== 0)
      throw new Error(
        "Bybit error " + response.retCode + ": " + response.retMsg,
      );
    return response.result;
  });
}
const bybitIntervals: Record<string, KlineIntervalV3> = {
  "1m": "1",
  "5m": "5",
  "15m": "15",
  "30m": "30",
  "1h": "60",
  "4h": "240",
  "1d": "D",
};
async function fetchRows(
  s: Series,
  start: number,
  end: number,
): Promise<Row[]> {
  const client = clientFor(s.network);
  const rows = new Map<number, Row>();
  let cursorEnd = end - 1;
  for (let page = 0; page < 1000; page++) {
    let batch: Row[] = [];
    const limit = 1000;
    const interval = bybitIntervals[s.interval];
    if (!interval) throw new Error("Unsupported interval " + s.interval);
    const params = {
      symbol: s.symbol,
      interval,
      start,
      end: cursorEnd,
      limit,
    };
    const result = await unwrap(() =>
      client.getKline({
        ...params,
        category: choose(s.category, ["spot", "linear", "inverse"], "market"),
      }),
    );
    batch = result.list.map((row) => candleRow(row));
    if (!batch.length) return [...rows.values()];
    let oldest = Infinity;
    let oldestNew = Infinity;
    for (const row of batch) {
      oldest = Math.min(oldest, row.timestamp);
      if (
        row.timestamp >= start &&
        row.timestamp < end &&
        !rows.has(row.timestamp)
      ) {
        rows.set(row.timestamp, row);
        oldestNew = Math.min(oldestNew, row.timestamp);
      }
    }
    if (oldest <= start) return [...rows.values()];
    if (oldest > cursorEnd || oldest === Infinity)
      throw new Error("Bybit pagination did not move backwards");
    if (batch.length < limit) return [...rows.values()];
    cursorEnd = oldest - 1;
  }
  throw new Error(
    "Download exceeded 1,000 requests. Use a shorter date range.",
  );
}
type Value = string | number | null;
type Row = {
  timestamp: number;
  [key: string]: Value;
};
interface Series {
  exchange: string;
  network: string;
  kind: "candles";
  category: string;
  symbol: string;
  interval: string;
  priceType: "trade";
}
const MINUTE = 60000;
const intervals: Record<string, number> = {
  "1m": MINUTE,
  "5m": 5 * MINUTE,
  "15m": 15 * MINUTE,
  "30m": 30 * MINUTE,
  "1h": 60 * MINUTE,
  "4h": 240 * MINUTE,
  "1d": 1440 * MINUTE,
};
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
function num(value: string | number | undefined): number {
  if (value === undefined || value === "")
    throw new Error("Missing numeric value in exchange response");
  const n = Number(value);
  if (!Number.isFinite(n))
    throw new Error("Invalid numeric value in exchange response: " + value);
  return n;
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
function candleRow(values: readonly string[]): Row {
  return {
    timestamp: num(values[0]),
    open: num(values[1]),
    high: num(values[2]),
    low: num(values[3]),
    close: num(values[4]),
    volume: num(values[5]),
    turnover: num(values[6]),
  };
}
function bucket(time: number, interval: string): number {
  const step = duration(interval);
  return Math.floor(time / step) * step;
}

const exchangeName = "Bybit";
const delay = 100;

interface Bar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

const patternNames = [
  "doji",
  "hammer",
  "shooting-star",
  "bullish-engulfing",
  "bearish-engulfing",
  "morning-star",
  "evening-star",
  "three-white-soldiers",
  "three-black-crows",
  "inside-bar",
] as const;
type PatternName = (typeof patternNames)[number];

interface Detection {
  time: string;
  market: string;
  interval: Interval;
  pattern: PatternName | "breakout" | "breakdown";
  close: number;
  volumeRatio: number | null;
  level: number | null;
}

interface Pivot {
  time: number;
  price: number;
  kind: "high" | "low";
}

interface Level {
  kind: "support" | "resistance";
  price: number;
  touches: number;
  distancePercent: number;
  lastTouch: string;
}

interface Report {
  market: string;
  coin: string;
  kind: string;
  network: string;
  interval: Interval;
  lastClosedCandle: string;
  close: number;
  candles: number;
  previousPeriod: {
    start: string;
    end: string;
    open: number;
    high: number;
    low: number;
    close: number;
    pivot: number;
    resistance1: number;
    resistance2: number;
    support1: number;
    support2: number;
  } | null;
  levels: Level[];
  detections: Detection[];
}

const { values: v, positionals } = parseArgs({
  strict: true,
  allowPositionals: true,
  options: {
    market: { type: "string", default: "spot" },
    symbol: { type: "string" },
    interval: { type: "string", default: "1h" },
    lookback: { type: "string", default: "200" },
    recent: { type: "string", default: "10" },
    swing: { type: "string", default: "3" },
    tolerance: { type: "string", default: "0.5" },
    pattern: { type: "string" },
    samples: { type: "string", default: "10" },
    every: { type: "string", default: "60" },
    port: { type: "string", default: "8792" },
    out: { type: "string" },
    format: { type: "string", default: "table" },
    testnet: { type: "boolean", default: false },
  },
});

function required<T>(value: T | null | undefined, message: string): T {
  if (value === undefined || value === null) throw new Error(message);
  return value;
}
function integer(
  name: string,
  value: string,
  min: number,
  max: number,
): number {
  const n = Number(value);
  if (!value.trim() || !Number.isInteger(n) || n < min || n > max)
    throw new Error(
      "--" + name + " must be an integer between " + min + " and " + max,
    );
  return n;
}

type Interval = string;
const selectedInterval = v.interval;
if (!Object.keys(intervals).includes(selectedInterval))
  throw new Error(
    "--interval must be one of " + Object.keys(intervals).join(", "),
  );
const interval = selectedInterval as Interval;
const step = duration(interval);
const lookback = integer("lookback", v.lookback, 30, 1000);
const recent = integer("recent", v.recent, 1, 2000);
const swing = integer("swing", v.swing, 1, 20);
const tolerance = Number(v.tolerance);
if (
  !v.tolerance.trim() ||
  !Number.isFinite(tolerance) ||
  tolerance <= 0 ||
  tolerance > 10
)
  throw new Error("--tolerance must be greater than 0 and no more than 10");
const samples = integer("samples", v.samples, 1, 10000);
const every = integer("every", v.every, 10, 86400);
const port = integer("port", v.port, 1, 65535);
const command = positionals[0] ?? "scan";
if (
  !["scan", "levels", "watch", "serve"].includes(command) ||
  positionals.length > 1
)
  throw new Error("Use scan, levels, watch or serve");
const format = v.format;
if (!["table", "json"].includes(format))
  throw new Error("--format must be table or json");
const market: string = v.market;
const defaultSymbols: Record<string, string[]> = {
  spot: ["BTCUSDT", "ETHUSDT"],
  linear: ["BTCUSDT", "ETHUSDT"],
  inverse: ["BTCUSD", "ETHUSD"],
};
const defaults = required(
  defaultSymbols[market],
  "Unsupported market " +
    market +
    ". Use " +
    Object.keys(defaultSymbols).join(", "),
);
const inputs = [
  ...new Set(
    (v.symbol === undefined ? defaults : v.symbol.split(",")).map((s) =>
      s.trim(),
    ),
  ),
];
if (inputs.some((s) => !s) || inputs.length > 10)
  throw new Error("--symbol requires between one and ten markets");
const network = v.testnet ? "testnet" : "mainnet";
const filter = v.pattern;
if (
  filter !== undefined &&
  ![...patternNames, "breakout", "breakdown"].some((name) => name === filter)
)
  throw new Error(
    "--pattern must be one of " +
      [...patternNames, "breakout", "breakdown"].join(", "),
  );
const output = v.out ? resolve(v.out) : undefined;
if (output && ![".csv", ".jsonl"].includes(extname(output)))
  throw new Error("--out must end in .csv or .jsonl");
if (output && (command === "serve" || command === "levels"))
  throw new Error("--out records detected patterns with scan or watch");

function makeSeries(symbol: string, selectedInterval: string): Series {
  return {
    exchange: "bybit",
    network: network,
    kind: "candles",
    category: market,
    symbol,
    interval: selectedInterval,
    priceType: "trade",
  };
}

for (const input of inputs) validate(makeSeries(input, interval));

const iso = (time: number): string => new Date(time).toISOString();
const body = (b: Bar): number => Math.abs(b.close - b.open);
const range = (b: Bar): number => b.high - b.low;
const upper = (b: Bar): number => b.high - Math.max(b.open, b.close);
const lower = (b: Bar): number => Math.min(b.open, b.close) - b.low;
const bullish = (b: Bar): boolean => b.close > b.open;
const bearish = (b: Bar): boolean => b.close < b.open;
const average = (values: number[]): number =>
  values.reduce((sum, value) => sum + value, 0) / values.length;

function patterns(bars: Bar[], i: number): PatternName[] {
  const c = required(bars[i], "Missing candle");
  const found: PatternName[] = [];
  const r = range(c);
  if (r === 0) return found;
  const b = body(c);
  const p = bars[i - 1];
  const q = bars[i - 2];
  const start = bars[i - 5];
  const declining =
    p !== undefined && start !== undefined && p.close < start.close;
  const rising =
    p !== undefined && start !== undefined && p.close > start.close;

  if (b <= r * 0.1) found.push("doji");
  if (
    declining &&
    b > 0 &&
    b <= r * 0.35 &&
    lower(c) >= 2 * b &&
    upper(c) <= r * 0.1
  )
    found.push("hammer");
  if (
    rising &&
    b > 0 &&
    b <= r * 0.35 &&
    upper(c) >= 2 * b &&
    lower(c) <= r * 0.1
  )
    found.push("shooting-star");
  if (p) {
    if (
      bearish(p) &&
      bullish(c) &&
      c.open <= p.close &&
      c.close >= p.open &&
      b > body(p)
    )
      found.push("bullish-engulfing");
    if (
      bullish(p) &&
      bearish(c) &&
      c.open >= p.close &&
      c.close <= p.open &&
      b > body(p)
    )
      found.push("bearish-engulfing");
    if (c.high < p.high && c.low > p.low) found.push("inside-bar");
  }
  if (p && q) {
    const middle = (q.open + q.close) / 2;
    if (
      bearish(q) &&
      body(q) >= range(q) * 0.6 &&
      body(p) <= body(q) * 0.5 &&
      bullish(c) &&
      c.close > middle
    )
      found.push("morning-star");
    if (
      bullish(q) &&
      body(q) >= range(q) * 0.6 &&
      body(p) <= body(q) * 0.5 &&
      bearish(c) &&
      c.close < middle
    )
      found.push("evening-star");

    const trio = [q, p, c];
    if (
      trio.every(
        (x) => bullish(x) && body(x) >= range(x) * 0.6 && body(x) > 0,
      ) &&
      p.close > q.close &&
      c.close > p.close &&
      p.open >= q.open &&
      p.open <= q.close &&
      c.open >= p.open &&
      c.open <= p.close
    )
      found.push("three-white-soldiers");
    if (
      trio.every(
        (x) => bearish(x) && body(x) >= range(x) * 0.6 && body(x) > 0,
      ) &&
      p.close < q.close &&
      c.close < p.close &&
      p.open <= q.open &&
      p.open >= q.close &&
      c.open <= p.open &&
      c.open >= p.close
    )
      found.push("three-black-crows");
  }
  return found;
}

function pivots(bars: Bar[], before: number): Pivot[] {
  const result: Pivot[] = [];
  // A swing is confirmed only after the following "swing" candles have closed.
  for (let i = swing; i + swing < before; i++) {
    const c = required(bars[i], "Missing candle");
    let high = true;
    let low = true;
    for (let j = i - swing; j <= i + swing; j++) {
      if (j === i) continue;
      const other = required(bars[j], "Missing candle");
      if (j < i) {
        if (other.high >= c.high) high = false;
        if (other.low <= c.low) low = false;
      } else {
        if (other.high > c.high) high = false;
        if (other.low < c.low) low = false;
      }
    }
    if (high) result.push({ time: c.time, price: c.high, kind: "high" });
    if (low) result.push({ time: c.time, price: c.low, kind: "low" });
  }
  return result;
}

function clusters(points: Pivot[]): Pivot[][] {
  const sorted = [...points].sort((a, b) => a.price - b.price);
  const result: Pivot[][] = [];
  for (const point of sorted) {
    const group = result[result.length - 1];
    const first = group?.[0];
    if (
      group &&
      first &&
      ((point.price - first.price) / first.price) * 100 <= tolerance
    )
      group.push(point);
    else result.push([point]);
  }
  return result;
}

function levels(bars: Bar[]): Level[] {
  const last = required(bars[bars.length - 1], "No candles");
  const result: Level[] = clusters(pivots(bars, bars.length)).map((group) => {
    const price = average(group.map((p) => p.price));
    return {
      kind: price <= last.close ? "support" : "resistance",
      price,
      touches: group.length,
      distancePercent: ((price - last.close) / last.close) * 100,
      lastTouch: iso(Math.max(...group.map((p) => p.time))),
    };
  });
  const support = result
    .filter((l) => l.kind === "support")
    .sort((a, b) => b.price - a.price)
    .slice(0, 5);
  const resistance = result
    .filter((l) => l.kind === "resistance")
    .sort((a, b) => a.price - b.price)
    .slice(0, 5);
  return [...resistance.reverse(), ...support];
}

function finite(
  value: Value | undefined,
  field: string,
  symbol: string,
): number {
  if (typeof value !== "number" || !Number.isFinite(value))
    throw new Error(
      exchangeName + " returned an invalid " + field + " for " + symbol,
    );
  return value;
}

async function candles(
  symbol: string,
  selected: string,
  start: number,
  end: number,
): Promise<Bar[]> {
  const selectedInterval = selected;
  const result = await fetchRows(
    makeSeries(symbol, selectedInterval),
    start,
    end,
  );
  const unique = new Map<number, Bar>();
  for (const row of result) {
    if (row.timestamp < start || row.timestamp >= end) continue;
    if (bucket(row.timestamp, selectedInterval) !== row.timestamp)
      throw new Error(
        exchangeName + " returned a misaligned candle for " + symbol,
      );
    const bar: Bar = {
      time: row.timestamp,
      open: finite(row.open, "open", symbol),
      high: finite(row.high, "high", symbol),
      low: finite(row.low, "low", symbol),
      close: finite(row.close, "close", symbol),
      volume: finite(row.volume, "volume", symbol),
    };
    if (
      bar.low <= 0 ||
      bar.volume < 0 ||
      bar.high < Math.max(bar.open, bar.close) ||
      bar.low > Math.min(bar.open, bar.close)
    )
      throw new Error(
        exchangeName + " returned an invalid candle for " + symbol,
      );
    unique.set(bar.time, bar);
  }
  const bars = [...unique.values()].sort((a, b) => a.time - b.time);
  return bars;
}

interface Market {
  label: string;
  coin: string;
  kind: string;
}
async function analyse(m: Market): Promise<Report> {
  const now = Date.now();
  const end = bucket(now, interval);
  const bars = await candles(m.coin, interval, end - lookback * step, end);
  if (bars.length < 30)
    throw new Error("Fewer than 30 closed candles returned for " + m.label);
  const last = required(bars[bars.length - 1], "No candles");
  const detections: Detection[] = [];
  for (let i = Math.max(0, bars.length - recent); i < bars.length; i++) {
    const c = required(bars[i], "Missing candle");
    const previous = bars[i - 1];
    const volumeWindow = bars.slice(Math.max(0, i - 20), i);
    const meanVolume = volumeWindow.length
      ? average(volumeWindow.map((b) => b.volume))
      : 0;
    const volumeRatio = meanVolume > 0 ? c.volume / meanVolume : null;
    const base = {
      time: iso(c.time),
      market: m.label,
      interval,
      close: c.close,
      volumeRatio,
    };
    // Do not treat candles separated by a gap as a consecutive pattern.
    const consecutive =
      i >= 2 &&
      previous !== undefined &&
      c.time - previous.time === step &&
      previous.time - (bars[i - 2]?.time ?? 0) === step;
    for (const pattern of patterns(bars, i)) {
      const single =
        pattern === "doji" ||
        pattern === "hammer" ||
        pattern === "shooting-star";
      const pair =
        pattern === "bullish-engulfing" ||
        pattern === "bearish-engulfing" ||
        pattern === "inside-bar";
      if (
        single ||
        consecutive ||
        (pair && previous !== undefined && c.time - previous.time === step)
      )
        detections.push({ ...base, pattern, level: null });
    }
    if (previous && c.time - previous.time === step) {
      const previousWindowStart = c.time - (lookback - 1) * step;
      const history = bars
        .slice(0, i)
        .filter((b) => b.time >= previousWindowStart);
      for (const group of clusters(pivots(history, history.length))) {
        const level = average(group.map((p) => p.price));
        if (previous.close <= level && c.close > level)
          detections.push({ ...base, pattern: "breakout", level });
        if (previous.close >= level && c.close < level)
          detections.push({ ...base, pattern: "breakdown", level });
      }
    }
  }

  const day = duration("1d");
  const today = bucket(now, "1d");
  const daily = await candles(m.coin, "1d", today - day, today);
  const d = daily.find((b) => b.time === today - day);
  let previousPeriod: Report["previousPeriod"] = null;
  if (d) {
    const pivot = (d.high + d.low + d.close) / 3;
    previousPeriod = {
      start: iso(d.time),
      end: iso(d.time + day),
      open: d.open,
      high: d.high,
      low: d.low,
      close: d.close,
      pivot,
      resistance1: 2 * pivot - d.low,
      resistance2: pivot + (d.high - d.low),
      support1: 2 * pivot - d.high,
      support2: pivot - (d.high - d.low),
    };
  }
  return {
    market: m.label,
    coin: m.coin,
    kind: m.kind,
    network,
    interval,
    lastClosedCandle: iso(last.time),
    close: last.close,
    candles: bars.length,
    previousPeriod,
    levels: levels(bars),
    detections: detections.filter(
      (x) => filter === undefined || x.pattern === filter,
    ),
  };
}

function round(n: number | null): number | null {
  return n === null ? null : Number(n.toPrecision(8));
}
function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
function csv(value: string | number | null): string {
  if (value === null) return "";
  let s = String(value);
  if (typeof value === "string" && /^[=+@-]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function save(detections: Detection[]): void {
  if (!output || !detections.length) return;
  const text =
    extname(output) === ".csv"
      ? detections
          .map((d) =>
            [
              d.time,
              network,
              d.market,
              d.interval,
              d.pattern,
              d.close,
              d.volumeRatio,
              d.level,
            ]
              .map(csv)
              .join(","),
          )
          .join("\n") + "\n"
      : detections.map((d) => JSON.stringify({ network, ...d })).join("\n") +
        "\n";
  appendFileSync(output, text);
}
function print(report: Report, detections: Detection[]): void {
  if (format === "json") {
    const data =
      command === "levels"
        ? {
            market: report.market,
            network,
            interval,
            lastClosedCandle: report.lastClosedCandle,
            close: report.close,
            previousPeriod: report.previousPeriod,
            levels: report.levels,
          }
        : { ...report, detections };
    console.log(JSON.stringify(data, null, 2));
    return;
  }
  console.log(
    report.market +
      " " +
      interval +
      ": last closed candle " +
      report.lastClosedCandle +
      ", close " +
      report.close,
  );
  if (command === "levels") {
    console.table(
      report.levels.map((l) => ({
        ...l,
        price: round(l.price),
        distancePercent: round(l.distancePercent),
      })),
    );
    if (report.previousPeriod) {
      const p = report.previousPeriod;
      console.table([
        {
          day: p.start.slice(0, 10),
          support2: round(p.support2),
          support1: round(p.support1),
          pivot: round(p.pivot),
          resistance1: round(p.resistance1),
          resistance2: round(p.resistance2),
        },
      ]);
    }
  } else if (detections.length) {
    console.table(
      detections.map((d) => ({
        time: d.time,
        pattern: d.pattern,
        close: d.close,
        volumeRatio: round(d.volumeRatio),
        level: round(d.level),
      })),
    );
  } else {
    console.log("No matching new patterns.");
  }
}

async function serve(markets: Market[]): Promise<void> {
  const cache = new Map<string, { expires: number; value: Promise<Report> }>();
  const server = createServer(async (req, res) => {
    const send = (status: number, data: unknown): void => {
      res.writeHead(status, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      });
      res.end(JSON.stringify(data));
    };
    if (req.method !== "GET") {
      send(405, { error: "Use GET" });
      return;
    }
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/health") {
      send(200, { status: "ok" });
      return;
    }
    if (url.pathname !== "/patterns") {
      send(404, { error: "Use /patterns or /health" });
      return;
    }
    const name = url.searchParams.get("market") ?? markets[0]?.label;
    const market = markets.find((m) => m.label === name || m.coin === name);
    if (!market) {
      send(400, {
        error: "Choose a market configured when the server started",
        markets: markets.map((m) => m.label),
      });
      return;
    }
    let entry = cache.get(market.coin);
    if (!entry || entry.expires <= Date.now()) {
      const created = { expires: Date.now() + 10_000, value: analyse(market) };
      entry = created;
      cache.set(market.coin, created);
      created.value.catch(() => {
        if (cache.get(market.coin) === created) cache.delete(market.coin);
      });
    }
    try {
      send(200, await entry.value);
    } catch (error) {
      send(502, { error: message(error) });
    }
  });
  server.listen(port, "127.0.0.1", () => {
    console.log(
      "Serving Bybit patterns at http://127.0.0.1:" + port + "/patterns",
    );
  });
}

async function main(): Promise<void> {
  const markets: Market[] = [];
  for (const input of inputs) {
    markets.push({ label: input, coin: input, kind: market });
  }
  if (command === "serve") {
    await serve(markets);
    return;
  }
  if (output) {
    mkdirSync(dirname(output), { recursive: true });
    const fd = openSync(output, "wx", 0o600);
    closeSync(fd);
    if (extname(output) === ".csv")
      appendFileSync(
        output,
        "time,network,market,interval,pattern,close,volumeRatio,level\n",
      );
  }
  const stop = new AbortController();
  process.once("SIGINT", () => stop.abort());
  process.once("SIGTERM", () => stop.abort());
  const seen = new Map<string, number>();
  let failures = 0;
  const iterations = command === "watch" ? samples : 1;
  for (let i = 0; i < iterations && !stop.signal.aborted; i++) {
    for (const market of markets) {
      if (stop.signal.aborted) break;
      try {
        const previous = seen.get(market.coin);
        const lastClosed = bucket(Date.now(), interval) - step;
        if (
          command === "watch" &&
          previous !== undefined &&
          previous >= lastClosed
        )
          continue;
        const report = await analyse(market);
        const found =
          previous === undefined
            ? report.detections
            : report.detections.filter((d) => Date.parse(d.time) > previous);
        print(report, found);
        save(found);
        seen.set(market.coin, Date.parse(report.lastClosedCandle));
      } catch (error) {
        failures++;
        console.error(market.label + ": " + message(error));
      }
    }
    if (i + 1 < iterations && !stop.signal.aborted) {
      try {
        await sleep(every * 1000, undefined, { signal: stop.signal });
      } catch (error) {
        if (!stop.signal.aborted) throw error;
      }
    }
  }
  if (failures) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(message(error));
  process.exitCode = 1;
});
