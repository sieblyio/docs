import { RestClientV3, type GetHistoryCandlesRequestV3 } from "bitget-api";
import { appendFileSync, closeSync, mkdirSync, openSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, extname, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";

const EXCHANGE = "bitget";
function validate(s: Series): void {
  choose(
    s.category,
    ["spot", "usdt-futures", "usdc-futures", "coin-futures"],
    "market",
  );
}
const clients = new Map<string, RestClientV3>();
function clientFor(network: string): RestClientV3 {
  let client = clients.get(network);
  if (!client) {
    client = new RestClientV3(network === "demo" ? { demoTrading: true } : {}, {
      timeout: 15000,
    });
    clients.set(network, client);
  }
  return client;
}
async function unwrap<R>(
  fn: () => Promise<{
    code: string;
    msg: string;
    data: R;
  }>,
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
        "market",
      )
    ];
  let cursorEnd = end;
  for (let page = 1; page <= 1000; page++) {
    let batch: Row[];
    const interval = bitgetIntervals[s.interval];
    if (!interval) throw new Error("Unsupported interval " + s.interval);
    const type = "MARKET";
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
    if (!batch.length) return [...rows.values()];
    let oldest = Infinity;
    for (const row of batch) {
      oldest = Math.min(oldest, row.timestamp);
      if (row.timestamp >= start && row.timestamp < end)
        rows.set(row.timestamp, row);
    }
    if (oldest <= start) return [...rows.values()];
    // Move before the oldest returned candle even when the endpoint includes endTime.
    if (oldest >= cursorEnd)
      throw new Error("Bitget pagination did not move backwards");
    cursorEnd = oldest;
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
function offset(interval: string): number {
  return EXCHANGE === "bitget" && interval === "1d" ? 8 * 3600000 : 0;
}
function bucket(time: number, interval: string): number {
  const step = duration(interval);
  const shift = offset(interval);
  return Math.floor((time + shift) / step) * step - shift;
}

const exchangeName = "Bitget";
const delay = 100;

const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  strict: true,
  options: {
    market: { type: "string", default: "spot" },
    symbol: { type: "string" },
    interval: { type: "string", default: "1h" },
    intervals: { type: "string", default: "15m,1h,4h,1d" },
    lookback: { type: "string", default: "300" },
    rows: { type: "string", default: "5" },
    rsi: { type: "string", default: "14" },
    samples: { type: "string", default: "10" },
    every: { type: "string", default: "60" },
    port: { type: "string", default: "8791" },
    out: { type: "string" },
    json: { type: "boolean", default: false },
    includeopen: { type: "boolean", default: false },
    demo: { type: "boolean", default: false },
  },
});

interface Bar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

interface IndicatorRow extends Omit<Bar, "time"> {
  time: string;
  symbol: string;
  market: string;
  interval: string;
  closed: boolean;
  sma20: number | null;
  sma50: number | null;
  ema12: number | null;
  ema26: number | null;
  rsi: number | null;
  macd: number | null;
  macdSignal: number | null;
  macdHistogram: number | null;
  bollingerUpper: number | null;
  bollingerMiddle: number | null;
  bollingerLower: number | null;
  atr14: number | null;
  vwap20: number | null;
  obv: number;
  cross: "bullish" | "bearish" | null;
}

interface Report {
  exchange: string;
  network: string;
  market: string;
  symbol: string;
  interval: string;
  rsiPeriod: number;
  fetchedAt: string;
  candles: number;
  missingCandles: number;
  rows: IndicatorRow[];
}

type Values = Array<number | null>;

function required<T>(value: T | null | undefined, message: string): T {
  if (value === null || value === undefined) throw new Error(message);
  return value;
}
function integer(
  value: string,
  name: string,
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
function list(value: string, name: string, max: number): string[] {
  const result = [...new Set(value.split(",").map((s) => s.trim()))];
  if (result.some((s) => !s) || result.length > max)
    throw new Error(
      "--" +
        name +
        " requires between one and " +
        max +
        " comma-separated values",
    );
  return result;
}

const market: string = options.market;
const defaultSymbols: Record<string, string[]> = {
  spot: ["BTCUSDT", "ETHUSDT"],
  "usdt-futures": ["BTCUSDT", "ETHUSDT"],
  "usdc-futures": ["BTCPERP"],
  "coin-futures": ["BTCUSD_CM"],
};
const defaults = required(
  defaultSymbols[market],
  "Unsupported market " +
    market +
    ". Use " +
    Object.keys(defaultSymbols).join(", "),
);
const symbols =
  options.symbol === undefined ? defaults : list(options.symbol, "symbol", 10);
const interval = choose(
  options.interval,
  Object.keys(intervals).filter((key) => !["12h", "1w"].includes(key)),
  "interval",
);
const scanIntervals = list(options.intervals, "intervals", 4).map((key) =>
  choose(
    key,
    Object.keys(intervals).filter((i) => !["12h", "1w"].includes(i)),
    "intervals",
  ),
);
const lookback = integer(options.lookback, "lookback", 100, 1000);
const rowCount = integer(options.rows, "rows", 1, 1000);
const rsiPeriod = integer(options.rsi, "rsi", 2, 50);
const samples = integer(options.samples, "samples", 1, 10000);
const every = integer(options.every, "every", 10, 86400);
const port = integer(options.port, "port", 1, 65535);
const network = options.demo ? "demo" : "mainnet";
const command = positionals[0] ?? "show";
if (
  !["show", "scan", "watch", "serve"].includes(command) ||
  positionals.length > 1
)
  throw new Error("Use show, scan, watch or serve");
const output = options.out ? resolve(options.out) : undefined;
if (output && ![".csv", ".jsonl"].includes(extname(output)))
  throw new Error("--out must end in .csv or .jsonl");
if (output && command === "serve")
  throw new Error("--out is available for show, scan and watch");

for (const symbol of symbols) validate(makeSeries(symbol, interval));

function makeSeries(symbol: string, selectedInterval: string): Series {
  return {
    exchange: "bitget",
    network: network,
    kind: "candles",
    category: market,
    symbol,
    interval: selectedInterval,
    priceType: "trade",
  };
}

function average(values: number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}
function sma(values: number[], period: number): Values {
  return values.map((_, i) =>
    i + 1 < period ? null : average(values.slice(i + 1 - period, i + 1)),
  );
}
function smooth(values: Values, period: number, alpha: number): Values {
  let seed: number[] = [];
  let previous: number | null = null;
  return values.map((value) => {
    if (value === null) {
      seed = [];
      return null;
    }
    if (previous === null) {
      seed.push(value);
      if (seed.length === period) previous = average(seed);
    } else {
      previous += alpha * (value - previous);
    }
    return previous;
  });
}
function rsi(closes: number[], period: number): Values {
  let gain = 0;
  let loss = 0;
  return closes.map((close, i) => {
    if (i === 0) return null;
    const change = close - required(closes[i - 1], "Missing previous close");
    const up = Math.max(change, 0);
    const down = Math.max(-change, 0);
    if (i <= period) {
      gain += up / period;
      loss += down / period;
    } else {
      gain = (gain * (period - 1) + up) / period;
      loss = (loss * (period - 1) + down) / period;
    }
    if (i < period) return null;
    if (loss === 0) return gain === 0 ? 50 : 100;
    return 100 - 100 / (1 + gain / loss);
  });
}

function calculate(
  bars: Bar[],
  symbol: string,
  selectedInterval: string,
  includeOpen: boolean,
): IndicatorRow[] {
  const step = duration(selectedInterval);
  let end = bucket(Date.now(), selectedInterval);
  if (includeOpen) end += step;
  const usable = bars.filter((bar) => bar.time + step <= end);
  const closes = usable.map((bar) => bar.close);
  const sma20 = sma(closes, 20);
  const sma50 = sma(closes, 50);
  const ema12 = smooth(closes, 12, 2 / 13);
  const ema26 = smooth(closes, 26, 2 / 27);
  const relative = rsi(closes, rsiPeriod);
  const macd: Values = usable.map((_, i) => {
    const fast = ema12[i];
    const slow = ema26[i];
    return fast == null || slow == null ? null : fast - slow;
  });
  const signal = smooth(macd, 9, 2 / 10);
  const ranges = usable.map((bar, i) => {
    const prev = usable[i - 1];
    return prev
      ? Math.max(
          bar.high - bar.low,
          Math.abs(bar.high - prev.close),
          Math.abs(bar.low - prev.close),
        )
      : bar.high - bar.low;
  });
  const atr = smooth(ranges, 14, 1 / 14);
  let obv = 0;
  return usable.map((bar, i) => {
    const middle = sma20[i] ?? null;
    let upper: number | null = null;
    let lower: number | null = null;
    let vwap: number | null = null;
    if (i >= 19 && middle !== null) {
      const window = usable.slice(i - 19, i + 1);
      const deviation = Math.sqrt(
        average(window.map((item) => (item.close - middle) ** 2)),
      );
      upper = middle + 2 * deviation;
      lower = middle - 2 * deviation;
      const volume = window.reduce((sum, item) => sum + item.volume, 0);
      if (volume > 0)
        vwap =
          window.reduce(
            (sum, item) =>
              sum + ((item.high + item.low + item.close) / 3) * item.volume,
            0,
          ) / volume;
    }
    const prev = usable[i - 1];
    if (prev) {
      if (bar.close > prev.close) obv += bar.volume;
      else if (bar.close < prev.close) obv -= bar.volume;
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
      symbol,
      market,
      interval: selectedInterval,
      closed: bar.time + step <= Date.now(),
      open: bar.open,
      high: bar.high,
      low: bar.low,
      close: bar.close,
      volume: bar.volume,
      sma20: middle,
      sma50: sma50[i] ?? null,
      ema12: ema12[i] ?? null,
      ema26: ema26[i] ?? null,
      rsi: relative[i] ?? null,
      macd: line,
      macdSignal: sig,
      macdHistogram: line !== null && sig !== null ? line - sig : null,
      bollingerUpper: upper,
      bollingerMiddle: middle,
      bollingerLower: lower,
      atr14: atr[i] ?? null,
      vwap20: vwap,
      obv,
      cross,
    };
  });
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

async function load(symbol: string, selectedInterval: string): Promise<Report> {
  const step = duration(selectedInterval);
  const end =
    bucket(Date.now(), selectedInterval) + (options.includeopen ? step : 0);
  const start = end - lookback * step;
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
  if (bars.length < 60)
    throw new Error(
      exchangeName +
        " returned only " +
        bars.length +
        " candles for " +
        symbol +
        " at " +
        selectedInterval +
        "; at least 60 are required",
    );
  const calculated = calculate(
    bars,
    symbol,
    selectedInterval,
    options.includeopen,
  );
  return {
    exchange: "bitget",
    network: network,
    market,
    symbol,
    interval: selectedInterval,
    rsiPeriod,
    fetchedAt: new Date().toISOString(),
    candles: bars.length,
    missingCandles: lookback - bars.length,
    rows: calculated.slice(-rowCount),
  };
}

function message(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null && "message" in error)
    return String(error.message);
  return String(error);
}
function round(value: number | null): number | null {
  return value === null ? null : Number(value.toPrecision(8));
}
function print(report: Report): void {
  if (options.json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  console.table(
    report.rows.map((r) => ({
      time: r.time,
      symbol: r.symbol,
      interval: r.interval,
      close: r.close,
      sma20: round(r.sma20),
      sma50: round(r.sma50),
      ["rsi" + rsiPeriod]: round(r.rsi),
      macd: round(r.macd),
      histogram: round(r.macdHistogram),
      atr14: round(r.atr14),
      cross: r.cross,
    })),
  );
}

const columns: Array<keyof IndicatorRow> = [
  "time",
  "symbol",
  "market",
  "interval",
  "closed",
  "open",
  "high",
  "low",
  "close",
  "volume",
  "sma20",
  "sma50",
  "ema12",
  "ema26",
  "rsi",
  "macd",
  "macdSignal",
  "macdHistogram",
  "bollingerUpper",
  "bollingerMiddle",
  "bollingerLower",
  "atr14",
  "vwap20",
  "obv",
  "cross",
];
function csvCell(value: string | number | boolean | null): string {
  if (value === null) return "";
  let text = String(value);
  if (typeof value === "string" && /^[=+@-]/.test(text)) text = "'" + text;
  return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}
function save(report: Report, rows: IndicatorRow[]): void {
  if (!output || !rows.length) return;
  const content =
    extname(output) === ".csv"
      ? rows
          .map((r) =>
            [
              r.time,
              network,
              rsiPeriod,
              ...columns.slice(1).map((key) => r[key]),
            ]
              .map(csvCell)
              .join(","),
          )
          .join("\n") + "\n"
      : rows
          .map((r) =>
            JSON.stringify({
              exchange: "bitget",
              network: report.network,
              rsiPeriod,
              ...r,
            }),
          )
          .join("\n") + "\n";
  appendFileSync(output, content);
}

async function serve(): Promise<void> {
  const cache = new Map<string, { expires: number; value: Promise<Report> }>();
  const server = createServer(async (req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      });
      res.end(JSON.stringify(body));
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
    if (url.pathname !== "/indicators") {
      send(404, { error: "Use /indicators or /health" });
      return;
    }
    const symbol =
      url.searchParams.get("symbol") ?? required(symbols[0], "Missing symbol");
    const selected = url.searchParams.get("interval") ?? interval;
    if (
      !symbols.includes(symbol) ||
      (!scanIntervals.includes(selected) && selected !== interval)
    ) {
      send(400, {
        error:
          "Choose a symbol and interval configured when the server started",
        symbols,
        intervals: [...new Set([interval, ...scanIntervals])],
      });
      return;
    }
    const key = symbol + ":" + selected;
    let entry = cache.get(key);
    if (!entry || entry.expires <= Date.now()) {
      const value = load(symbol, selected);
      entry = { expires: Date.now() + 10_000, value };
      cache.set(key, entry);
      const created = entry;
      value.catch(() => {
        if (cache.get(key) === created) cache.delete(key);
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
      "Serving " +
        exchangeName +
        " indicators at http://127.0.0.1:" +
        port +
        "/indicators",
    );
  });
}

async function main(): Promise<void> {
  if (command === "serve") {
    await serve();
    return;
  }
  if (output) {
    mkdirSync(dirname(output), { recursive: true });
    const fd = openSync(output, "wx", 0o600);
    closeSync(fd);
    if (extname(output) === ".csv")
      appendFileSync(
        output,
        ["time", "network", "rsiPeriod", ...columns.slice(1)].join(",") + "\n",
      );
  }
  const stop = new AbortController();
  process.once("SIGINT", () => stop.abort());
  process.once("SIGTERM", () => stop.abort());
  const recorded = new Map<string, number>();
  let failures = 0;
  const iterations = command === "watch" ? samples : 1;
  for (
    let iteration = 0;
    iteration < iterations && !stop.signal.aborted;
    iteration++
  ) {
    for (const symbol of symbols) {
      for (const selected of command === "scan" ? scanIntervals : [interval]) {
        if (stop.signal.aborted) break;
        try {
          const report = await load(symbol, selected);
          if (command === "scan") report.rows = report.rows.slice(-1);
          print(report);
          if (report.missingCandles > 0 && !options.json)
            console.error(
              symbol +
                " " +
                selected +
                ": " +
                report.missingCandles +
                " of " +
                lookback +
                " requested candles were not returned",
            );
          const key = symbol + ":" + selected;
          const last = recorded.get(key);
          let rows = report.rows;
          if (command === "watch" && last !== undefined)
            rows = rows.filter((r) => {
              const time = Date.parse(r.time);
              return time > last || (options.includeopen && time === last);
            });
          save(report, rows);
          const latest = report.rows[report.rows.length - 1];
          if (latest) recorded.set(key, Date.parse(latest.time));
        } catch (error) {
          failures++;
          console.error(symbol + " " + selected + ": " + message(error));
        }
      }
    }
    if (iteration + 1 < iterations && !stop.signal.aborted) {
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
