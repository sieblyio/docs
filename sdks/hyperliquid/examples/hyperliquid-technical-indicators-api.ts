import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, extname, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  RestClient,
  WebsocketClient,
  type Candle,
  type CandleInterval,
} from "@siebly/hyperliquid-api";

const MINUTE = 60_000;
const intervals: Partial<Record<CandleInterval, number>> = {
  "1m": MINUTE,
  "3m": 3 * MINUTE,
  "5m": 5 * MINUTE,
  "15m": 15 * MINUTE,
  "30m": 30 * MINUTE,
  "1h": 60 * MINUTE,
  "2h": 120 * MINUTE,
  "4h": 240 * MINUTE,
  "8h": 480 * MINUTE,
  "12h": 720 * MINUTE,
  "1d": 1440 * MINUTE,
};

const { values: v, positionals } = parseArgs({
  allowPositionals: true,
  strict: true,
  options: {
    coins: { type: "string", default: "BTC,ETH,SOL" },
    interval: { type: "string", default: "1h" },
    lookback: { type: "string", default: "300" },
    rows: { type: "string", default: "10" },
    seconds: { type: "string", default: "0" },
    port: { type: "string", default: "8789" },
    out: { type: "string" },
    includeopen: { type: "boolean", default: false },
    testnet: { type: "boolean", default: false },
  },
});

interface Bar {
  time: number;
  closeTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

interface IndicatorRow {
  time: string;
  coin: string;
  interval: CandleInterval;
  closed: boolean;
  close: number;
  sma20: number | null;
  sma50: number | null;
  ema12: number | null;
  ema26: number | null;
  rsi14: number | null;
  macd: number | null;
  macdSignal: number | null;
  macdHistogram: number | null;
  bollingerUpper: number | null;
  bollingerLower: number | null;
  atr14: number | null;
  vwap20: number | null;
  cross: "bullish" | "bearish" | null;
}

interface Report {
  coin: string;
  market: string;
  network: string;
  interval: CandleInterval;
  updatedAt: string;
  error: string | null;
  rows: IndicatorRow[];
}

type Series = Array<number | null>;

function integer(
  value: string,
  name: string,
  min: number,
  max: number,
): number {
  const n = Number(value);
  if (!value.trim() || !Number.isInteger(n) || n < min || n > max) {
    throw new Error(
      name + " must be an integer between " + min + " and " + max,
    );
  }
  return n;
}

function required<T>(value: T | null | undefined, message: string): T {
  if (value === null || value === undefined) throw new Error(message);
  return value;
}

const command = positionals[0] ?? "show";
if (!["show", "watch", "serve"].includes(command) || positionals.length > 1) {
  throw new Error("Use show, watch or serve");
}

const intervalEntry = (Object.keys(intervals) as CandleInterval[]).find(
  (key) => key === v.interval,
);
if (!intervalEntry) {
  throw new Error(
    "--interval must be one of " + Object.keys(intervals).join(", "),
  );
}
const interval: CandleInterval = intervalEntry;
const step = required(intervals[interval], "Unsupported interval");
const lookback = integer(v.lookback, "--lookback", 100, 2000);
const rowCount = integer(v.rows, "--rows", 1, 2000);
const seconds = integer(v.seconds, "--seconds", 0, 86400);
const port = integer(v.port, "--port", 1, 65535);
const out = v.out ? resolve(v.out) : undefined;
if (out && ![".csv", ".jsonl"].includes(extname(out))) {
  throw new Error("--out must end in .csv or .jsonl");
}
const inputs = [
  ...new Set(
    v.coins
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  ),
];
if (!inputs.length || inputs.length > 10) {
  throw new Error("Specify between one and ten markets with --coins");
}

const rest = new RestClient({ testnet: v.testnet });
const network = v.testnet ? "testnet" : "mainnet";
const histories = new Map<string, Map<number, Bar>>();
const markets = new Map<string, string>();
const errors = new Map<string, string>();

function toBar(c: Candle): Bar {
  const bar: Bar = {
    time: c.t,
    closeTime: c.T,
    open: Number(c.o),
    high: Number(c.h),
    low: Number(c.l),
    close: Number(c.c),
    volume: Number(c.v),
  };
  if (
    !Object.values(bar).every(Number.isFinite) ||
    bar.close <= 0 ||
    bar.volume < 0
  ) {
    throw new Error("Hyperliquid returned an invalid candle for " + c.s);
  }
  return bar;
}

function average(values: number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function sma(values: number[], period: number): Series {
  return values.map((_, i) =>
    i + 1 < period ? null : average(values.slice(i + 1 - period, i + 1)),
  );
}

function smooth(values: Series, period: number, alpha: number): Series {
  const result: Series = values.map(() => null);
  let seed: number[] = [];
  let previous: number | null = null;
  for (let i = 0; i < values.length; i++) {
    const value = values[i];
    if (value === null || value === undefined) {
      seed = [];
      continue;
    }
    if (previous === null) {
      seed.push(value);
      if (seed.length === period) previous = average(seed);
    } else {
      previous = previous + alpha * (value - previous);
    }
    result[i] = previous;
  }
  return result;
}

function ema(values: Series, period: number): Series {
  return smooth(values, period, 2 / (period + 1));
}

function rsiRatio(gain: number, loss: number): number {
  if (loss === 0) return gain === 0 ? 50 : 100;
  return 100 - 100 / (1 + gain / loss);
}

function rsi(closes: number[], period: number): Series {
  const result: Series = closes.map(() => null);
  let gain = 0;
  let loss = 0;
  for (let i = 1; i < closes.length; i++) {
    const change =
      required(closes[i], "Missing close") -
      required(closes[i - 1], "Missing close");
    const up = Math.max(change, 0);
    const down = Math.max(-change, 0);
    if (i <= period) {
      gain += up / period;
      loss += down / period;
    } else {
      gain = (gain * (period - 1) + up) / period;
      loss = (loss * (period - 1) + down) / period;
    }
    if (i >= period) result[i] = rsiRatio(gain, loss);
  }
  return result;
}

function calculate(coin: string, includeOpen: boolean): IndicatorRow[] {
  const now = Date.now();
  const bars = [...(histories.get(coin)?.values() ?? [])]
    .sort((a, b) => a.time - b.time)
    .filter((bar) => includeOpen || bar.closeTime < now);
  const closes = bars.map((bar) => bar.close);
  const sma20 = sma(closes, 20);
  const sma50 = sma(closes, 50);
  const ema12 = ema(closes, 12);
  const ema26 = ema(closes, 26);
  const rsi14 = rsi(closes, 14);
  const macd: Series = closes.map((_, i) => {
    const fast = ema12[i];
    const slow = ema26[i];
    return fast == null || slow == null ? null : fast - slow;
  });
  const signal = ema(macd, 9);
  const ranges: Series = bars.map((bar, i) => {
    const previous = bars[i - 1];
    if (!previous) return bar.high - bar.low;
    return Math.max(
      bar.high - bar.low,
      Math.abs(bar.high - previous.close),
      Math.abs(bar.low - previous.close),
    );
  });
  const atr = smooth(ranges, 14, 1 / 14);

  return bars.map((bar, i) => {
    let upper: number | null = null;
    let lower: number | null = null;
    let vwap: number | null = null;
    const mean = sma20[i];
    if (i >= 19 && mean != null) {
      const window = bars.slice(i - 19, i + 1);
      const deviation = Math.sqrt(
        average(window.map((item) => (item.close - mean) ** 2)),
      );
      upper = mean + 2 * deviation;
      lower = mean - 2 * deviation;
      const volume = window.reduce((sum, item) => sum + item.volume, 0);
      if (volume > 0) {
        vwap =
          window.reduce(
            (sum, item) =>
              sum + ((item.high + item.low + item.close) / 3) * item.volume,
            0,
          ) / volume;
      }
    }
    const line = macd[i] ?? null;
    const sig = signal[i] ?? null;
    const prevLine = macd[i - 1];
    const prevSig = signal[i - 1];
    let cross: IndicatorRow["cross"] = null;
    if (line !== null && sig !== null && prevLine != null && prevSig != null) {
      if (prevLine <= prevSig && line > sig) cross = "bullish";
      if (prevLine >= prevSig && line < sig) cross = "bearish";
    }
    return {
      time: new Date(bar.time).toISOString(),
      coin,
      interval,
      closed: bar.closeTime < now,
      close: bar.close,
      sma20: mean ?? null,
      sma50: sma50[i] ?? null,
      ema12: ema12[i] ?? null,
      ema26: ema26[i] ?? null,
      rsi14: rsi14[i] ?? null,
      macd: line,
      macdSignal: sig,
      macdHistogram: line !== null && sig !== null ? line - sig : null,
      bollingerUpper: upper,
      bollingerLower: lower,
      atr14: atr[i] ?? null,
      vwap20: vwap,
      cross,
    };
  });
}

async function load(coin: string): Promise<void> {
  const now = Date.now();
  const candles = await rest.getCandles({
    coin,
    interval,
    startTime: now - (lookback + 1) * step,
    endTime: now,
  });
  if (!candles.length) throw new Error("No candles returned for " + coin);
  const history = histories.get(coin) ?? new Map<number, Bar>();
  for (const candle of candles) {
    if (candle.s === coin && candle.i === interval) {
      history.set(candle.t, toBar(candle));
    }
  }
  trim(history);
  histories.set(coin, history);
}

function trim(history: Map<number, Bar>): void {
  if (history.size <= lookback + 1) return;
  const keys = [...history.keys()].sort((a, b) => a - b);
  for (const key of keys.slice(0, keys.length - lookback - 1)) {
    history.delete(key);
  }
}

function report(coin: string): Report {
  return {
    coin,
    market: markets.get(coin) ?? "",
    network,
    interval,
    updatedAt: new Date().toISOString(),
    error: errors.get(coin) ?? null,
    rows: calculate(coin, v.includeopen).slice(-rowCount),
  };
}

function rounded(value: number | null): number | null {
  return value === null ? null : Number(value.toPrecision(8));
}

function print(rows: IndicatorRow[]): void {
  console.table(
    rows.map((r) => ({
      time: r.time,
      coin: r.coin,
      close: r.close,
      sma20: rounded(r.sma20),
      sma50: rounded(r.sma50),
      rsi14: rounded(r.rsi14),
      macd: rounded(r.macd),
      histogram: rounded(r.macdHistogram),
      atr14: rounded(r.atr14),
      cross: r.cross,
    })),
  );
}

const columns: Array<keyof IndicatorRow> = [
  "time",
  "coin",
  "interval",
  "closed",
  "close",
  "sma20",
  "sma50",
  "ema12",
  "ema26",
  "rsi14",
  "macd",
  "macdSignal",
  "macdHistogram",
  "bollingerUpper",
  "bollingerLower",
  "atr14",
  "vwap20",
  "cross",
];
let csvHeaderWritten = false;

function csvCell(value: string | number | boolean | null): string {
  if (value === null) return "";
  let text = String(value);
  if (typeof value === "string" && /^[=+@-]/.test(text)) text = "'" + text;
  return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}

function save(rows: IndicatorRow[]): void {
  if (!out || !rows.length) return;
  mkdirSync(dirname(out), { recursive: true });
  let content: string;
  if (extname(out) === ".csv") {
    content =
      (csvHeaderWritten ? "" : columns.join(",") + "\n") +
      rows
        .map((r) => columns.map((key) => csvCell(r[key])).join(","))
        .join("\n") +
      "\n";
    csvHeaderWritten = true;
  } else {
    content =
      rows.map((r) => JSON.stringify({ network, ...r })).join("\n") + "\n";
  }
  appendFileSync(out, content, { mode: 0o600 });
}

async function initialise(): Promise<void> {
  for (const input of inputs) {
    const asset = await rest.resolveAsset(input);
    if (histories.has(asset.canonicalName)) continue;
    markets.set(asset.canonicalName, asset.kind);
    await load(asset.canonicalName);
  }
}

async function watchOrServe(): Promise<void> {
  const ws = new WebsocketClient({ testnet: v.testnet });
  const last = new Map<string, string>();
  const lastContent = new Map<string, string>();
  const early: Candle[] = [];
  let ready = false;
  for (const coin of histories.keys()) {
    const rows = calculate(coin, v.includeopen);
    const latest = rows.at(-1);
    if (latest) {
      last.set(coin, latest.time + ":" + latest.closed);
      lastContent.set(coin, JSON.stringify(latest));
    }
    const reportRows = report(coin).rows;
    print(reportRows.slice(-1));
    save(reportRows);
  }

  function publish(): void {
    if (!ready) return;
    for (const coin of histories.keys()) {
      const rows = calculate(coin, v.includeopen);
      const previous = last.get(coin) ?? "";
      const previousTime = previous.slice(0, 24);
      const changed = rows.filter((row) => {
        if (row.time > previousTime) return true;
        if (row.time !== previousTime) return false;
        if (row.closed) return previous !== row.time + ":true";
        return v.includeopen && lastContent.get(coin) !== JSON.stringify(row);
      });
      const latest = changed.at(-1);
      if (!latest) continue;
      last.set(coin, latest.time + ":" + latest.closed);
      lastContent.set(coin, JSON.stringify(latest));
      print(changed);
      save(changed);
    }
  }

  function apply(candle: Candle): void {
    const history = histories.get(candle.s);
    if (!history || candle.i !== interval) return;
    // Candle messages replace the whole candle; volume is cumulative.
    history.set(candle.t, toBar(candle));
    trim(history);
  }

  await new Promise<void>((done, reject) => {
    let stopped = false;
    let timer: NodeJS.Timeout | undefined;
    let limit: NodeJS.Timeout | undefined;
    let polling = false;
    const server =
      command === "serve"
        ? createServer((req, res) => {
            const url = new URL(req.url ?? "/", "http://localhost");
            res.setHeader("Content-Type", "application/json; charset=utf-8");
            res.setHeader("Cache-Control", "no-store");
            if (req.method !== "GET") {
              res.writeHead(405, { Allow: "GET" });
              res.end(JSON.stringify({ error: "Use GET" }));
              return;
            }
            if (url.pathname === "/health") {
              res.writeHead(ready ? 200 : 503);
              res.end(JSON.stringify({ ready, network }));
              return;
            }
            if (url.pathname !== "/indicators") {
              res.writeHead(404);
              res.end(JSON.stringify({ error: "Not found" }));
              return;
            }
            const coin = url.searchParams.get("coin");
            if (coin && !histories.has(coin)) {
              res.writeHead(404);
              res.end(JSON.stringify({ error: "Market is not subscribed" }));
              return;
            }
            const coins = coin ? [coin] : [...histories.keys()];
            res.writeHead(ready ? 200 : 503);
            res.end(JSON.stringify(coins.map(report)));
          })
        : undefined;

    function stop(error?: unknown): void {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      clearTimeout(limit);
      process.removeListener("SIGINT", onSignal);
      process.removeListener("SIGTERM", onSignal);
      ws.closeAll();
      if (server) {
        server.closeAllConnections();
        server.close();
      }
      if (error) reject(error);
      else done();
    }
    function onSignal(): void {
      publish();
      stop();
    }

    async function refresh(): Promise<void> {
      if (polling || stopped) return;
      polling = true;
      try {
        for (const coin of histories.keys()) {
          if (stopped) break;
          try {
            await load(coin);
            errors.delete(coin);
          } catch (error) {
            const message =
              error instanceof Error ? error.message : String(error);
            errors.set(coin, message);
            console.error(coin + ": " + message);
          }
        }
        if (!stopped) publish();
      } finally {
        polling = false;
      }
    }

    process.once("SIGINT", onSignal);
    process.once("SIGTERM", onSignal);
    ws.on("exception", () => {
      if (!stopped) console.error("Hyperliquid WebSocket error");
    });
    ws.on("reconnected", () => {
      if (ready && !stopped) void refresh();
    });
    ws.on("message", (event) => {
      if (stopped || event.channel !== "candle") return;
      try {
        if (!ready) early.push(event.data);
        else {
          apply(event.data);
          publish();
        }
      } catch (error) {
        stop(error);
      }
    });

    async function start(): Promise<void> {
      await ws.subscribe(
        [...histories.keys()].map((coin) => ({
          type: "candle" as const,
          coin,
          interval,
        })),
      );
      for (const coin of histories.keys()) await load(coin);
      if (stopped) return;
      for (const candle of early) apply(candle);
      early.length = 0;
      ready = true;
      publish();
      if (server) {
        server.on("error", (error) => stop(error));
        server.listen(port, "127.0.0.1", () => {
          console.log("Listening on http://127.0.0.1:" + port + "/indicators");
        });
      }
      // Emit closed candles even when a quiet market sends no new message.
      let ticks = 0;
      timer = setInterval(() => {
        publish();
        ticks++;
        if (ticks % 60 === 0) void refresh();
      }, 1000);
      if (seconds > 0) limit = setTimeout(onSignal, seconds * 1000);
    }
    start().catch(stop);
  });
}

async function main(): Promise<void> {
  if (out && existsSync(out)) {
    throw new Error("Output file already exists; choose a new path with --out");
  }
  await initialise();
  if (command === "show") {
    for (const coin of histories.keys()) {
      const rows = report(coin).rows;
      print(rows);
      save(rows);
    }
    return;
  }
  await watchOrServe();
}

main().then(
  () => process.exit(process.exitCode ?? 0),
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  },
);
