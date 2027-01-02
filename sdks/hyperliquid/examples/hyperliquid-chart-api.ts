import { writeFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { parseArgs } from "node:util";
import {
  RestClient,
  WebsocketClient,
  type Candle,
  type CandleInterval,
} from "@siebly/hyperliquid-api";

const MINUTE = 60_000;
const intervals = {
  "1m": MINUTE,
  "5m": 5 * MINUTE,
  "15m": 15 * MINUTE,
  "30m": 30 * MINUTE,
  "1h": 60 * MINUTE,
  "4h": 240 * MINUTE,
  "1d": 1440 * MINUTE,
} as const satisfies Record<string, number>;
type Interval = keyof typeof intervals;

const { values } = parseArgs({
  strict: true,
  options: {
    market: { type: "string", default: "BTC,ETH,HYPE/USDC" },
    interval: { type: "string", default: "15m" },
    limit: { type: "string", default: "200" },
    port: { type: "string", default: "8787" },
    heikin: { type: "boolean", default: false },
    testnet: { type: "boolean", default: false },
    out: { type: "string" },
  },
});

interface Bar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  trades: number;
}
interface Point extends Bar {
  sma20: number | null;
  sma50: number | null;
  ema20: number | null;
  upper: number | null;
  lower: number | null;
  rsi14: number | null;
}
interface Market {
  label: string;
  coin: string;
  bars: Map<number, Bar>;
  early: Candle[];
  ready: boolean;
}

function isInterval(value: string): value is Interval {
  return Object.prototype.hasOwnProperty.call(intervals, value);
}
function integer(
  name: string,
  value: string,
  min: number,
  max: number,
): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max)
    throw new Error(
      "--" + name + " must be an integer from " + min + " to " + max,
    );
  return n;
}

const selectedInterval = values.interval ?? "15m";
if (!isInterval(selectedInterval))
  throw new Error(
    "--interval must be one of: " + Object.keys(intervals).join(", "),
  );
const interval: CandleInterval = selectedInterval;
const step = intervals[selectedInterval];
const limit = integer("limit", values.limit ?? "200", 20, 1000);
const port = integer("port", values.port ?? "8787", 0, 65535);
const labels = [
  ...new Set(
    (values.market ?? "BTC")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  ),
];
if (!labels.length || labels.length > 8)
  throw new Error("Choose between one and eight markets with --market");

const testnet = values.testnet ?? false;
const rest = new RestClient({ testnet }, { timeout: 15_000 });
const ws = new WebsocketClient({ testnet });
const markets: Market[] = [];

function number(value: string): number {
  const n = Number(value);
  if (value === "" || !Number.isFinite(n))
    throw new Error("Invalid numeric candle value");
  return n;
}
function bar(c: Candle): Bar {
  return {
    time: c.t,
    open: number(c.o),
    high: number(c.h),
    low: number(c.l),
    close: number(c.c),
    volume: number(c.v),
    trades: c.n,
  };
}
function apply(m: Market, c: Candle): void {
  m.bars.set(c.t, bar(c));
  if (m.bars.size > 1500) {
    const times = [...m.bars.keys()].sort((a, b) => a - b);
    for (const t of times.slice(0, times.length - 1500)) m.bars.delete(t);
  }
}

async function resolveMarket(label: string): Promise<Market> {
  let coin = label;
  if (label.includes("/")) {
    const spot = await rest.getSpotMetadata();
    const tokens = new Map(spot.tokens.map((t) => [t.index, t.name]));
    const pair = spot.universe.find((p) => {
      const name = tokens.get(p.tokens[0]) + "/" + tokens.get(p.tokens[1]);
      return name.toUpperCase() === label.toUpperCase() || p.name === label;
    });
    if (!pair) throw new Error("Unknown Hyperliquid Spot pair: " + label);
    coin = pair.name;
  } else {
    const dex = label.includes(":") ? label.slice(0, label.indexOf(":")) : "";
    const meta = await rest.getPerpMetadata(dex ? { dex } : {});
    const asset = meta.universe.find(
      (a) => a.name.toUpperCase() === label.toUpperCase(),
    );
    if (!asset)
      throw new Error("Unknown Hyperliquid perpetual market: " + label);
    coin = asset.name;
    label = asset.name;
  }
  if (markets.some((m) => m.coin === coin))
    throw new Error("Duplicate market: " + label);
  return { label, coin, bars: new Map(), early: [], ready: false };
}

function average(v: number[]): number {
  return v.reduce((sum, x) => sum + x, 0) / v.length;
}

function series(m: Market): Point[] {
  const raw = [...m.bars.values()].sort((a, b) => a.time - b.time);
  const closes = raw.map((b) => b.close);
  let transformed: Bar | undefined;
  let ema: number | undefined;
  let gain = 0;
  let loss = 0;
  const points: Point[] = [];
  for (let i = 0; i < raw.length; i++) {
    const original = raw[i];
    if (!original) continue;
    let b = original;
    if (values.heikin) {
      const close = (b.open + b.high + b.low + b.close) / 4;
      const open = transformed
        ? (transformed.open + transformed.close) / 2
        : (b.open + b.close) / 2;
      b = {
        ...b,
        open,
        close,
        high: Math.max(b.high, open, close),
        low: Math.min(b.low, open, close),
      };
    }
    transformed = b;
    if (i === 19) ema = average(closes.slice(0, 20));
    else if (i > 19 && ema !== undefined)
      ema = original.close * (2 / 21) + ema * (1 - 2 / 21);

    if (i > 0 && i <= 14) {
      const change = original.close - (closes[i - 1] ?? original.close);
      gain += Math.max(change, 0) / 14;
      loss += Math.max(-change, 0) / 14;
    } else if (i > 14) {
      const change = original.close - (closes[i - 1] ?? original.close);
      gain = (gain * 13 + Math.max(change, 0)) / 14;
      loss = (loss * 13 + Math.max(-change, 0)) / 14;
    }
    const rsi =
      i < 14
        ? null
        : loss === 0
          ? gain === 0
            ? 50
            : 100
          : 100 - 100 / (1 + gain / loss);
    const window = closes.slice(Math.max(0, i - 19), i + 1);
    const sma20 = i >= 19 ? average(window) : null;
    const sma50 = i >= 49 ? average(closes.slice(i - 49, i + 1)) : null;
    const deviation =
      sma20 === null
        ? null
        : Math.sqrt(average(window.map((x) => (x - sma20) ** 2)));
    points.push({
      ...b,
      sma20,
      sma50,
      ema20: ema ?? null,
      upper:
        sma20 !== null && deviation !== null ? sma20 + 2 * deviation : null,
      lower:
        sma20 !== null && deviation !== null ? sma20 - 2 * deviation : null,
      rsi14: rsi,
    });
  }
  return points.slice(-limit);
}

function price(n: number | null): string {
  if (n === null) return "";
  return Number(n.toPrecision(7)).toLocaleString("en-GB", {
    maximumFractionDigits: 10,
  });
}
function escape(s: string): string {
  return s.replace(/[&<>"']/g, (c) => {
    const entities: Record<string, string> = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return entities[c] ?? c;
  });
}

function svg(m: Market): string {
  const p = series(m);
  if (!p.length)
    return "<p>No candles were returned for " + escape(m.label) + ".</p>";
  const width = 1080;
  const left = 20;
  const right = 980;
  const lows = p.flatMap((b) => [
    b.low,
    ...(b.lower === null ? [] : [b.lower]),
  ]);
  const highs = p.flatMap((b) => [
    b.high,
    ...(b.upper === null ? [] : [b.upper]),
  ]);
  const min = Math.min(...lows);
  const max = Math.max(...highs);
  const span = max - min || Math.abs(max) * 0.01 || 1;
  const unit = (right - left) / p.length;
  const x = (i: number) => left + unit * (i + 0.5);
  const y = (v: number) => 30 + ((max - v) / span) * 320;
  const maxVolume = Math.max(...p.map((b) => b.volume), Number.EPSILON);
  const shapes: string[] = [];
  for (let i = 0; i <= 4; i++) {
    const v = min + (span * i) / 4;
    shapes.push(
      '<line x1="20" x2="980" y1="' +
        y(v) +
        '" y2="' +
        y(v) +
        '" stroke="#e5e7eb"/>' +
        '<text x="990" y="' +
        (y(v) + 4) +
        '">' +
        price(v) +
        "</text>",
    );
  }
  p.forEach((b, i) => {
    const shade = b.close >= b.open ? "#16856b" : "#c84545";
    const w = Math.max(1, unit * 0.65);
    const h = (b.volume / maxVolume) * 90;
    const title =
      new Date(b.time).toISOString() +
      " | Open " +
      price(b.open) +
      " | High " +
      price(b.high) +
      " | Low " +
      price(b.low) +
      " | Close " +
      price(b.close) +
      " | Volume " +
      price(b.volume);
    shapes.push(
      "<g><title>" +
        escape(title) +
        "</title>" +
        '<line x1="' +
        x(i) +
        '" x2="' +
        x(i) +
        '" y1="' +
        y(b.high) +
        '" y2="' +
        y(b.low) +
        '" stroke="' +
        shade +
        '"/>' +
        '<rect x="' +
        (x(i) - w / 2) +
        '" y="' +
        y(Math.max(b.open, b.close)) +
        '" width="' +
        w +
        '" height="' +
        Math.max(1, Math.abs(y(b.open) - y(b.close))) +
        '" fill="' +
        shade +
        '"/>' +
        '<rect x="' +
        (x(i) - w / 2) +
        '" y="' +
        (460 - h) +
        '" width="' +
        w +
        '" height="' +
        h +
        '" fill="' +
        shade +
        '" opacity="0.65"><title>' +
        escape(title) +
        "</title></rect></g>",
    );
  });
  function line(
    key: "sma20" | "sma50" | "upper" | "lower" | "rsi14",
    shade: string,
    scale: (v: number) => number,
    dash = "",
  ): void {
    const coords = p.flatMap((b, i) => {
      const v = b[key];
      return v === null ? [] : [x(i).toFixed(2) + "," + scale(v).toFixed(2)];
    });
    shapes.push(
      '<polyline points="' +
        coords.join(" ") +
        '" fill="none" stroke="' +
        shade +
        '" stroke-width="1.5" stroke-dasharray="' +
        dash +
        '"/>',
    );
  }
  line("upper", "#a6a6b0", y, "4 4");
  line("lower", "#a6a6b0", y, "4 4");
  line("sma20", "#315fce", y);
  line("sma50", "#d58b12", y);
  const ry = (v: number) => 580 - (v / 100) * 95;
  for (const level of [30, 70]) {
    shapes.push(
      '<line x1="20" x2="980" y1="' +
        ry(level) +
        '" y2="' +
        ry(level) +
        '" stroke="#d1d5db" stroke-dasharray="3 3"/><text x="990" y="' +
        (ry(level) + 4) +
        '">' +
        level +
        "</text>",
    );
  }
  line("rsi14", "#814bb5", ry);
  shapes.push(
    '<text x="20" y="365">Volume</text><text x="20" y="480">RSI (14)</text>',
  );
  for (const i of new Set([0, Math.floor((p.length - 1) / 2), p.length - 1])) {
    const b = p[i];
    if (!b) continue;
    const anchor = i === 0 ? "start" : i === p.length - 1 ? "end" : "middle";
    shapes.push(
      '<text x="' +
        x(i) +
        '" y="608" text-anchor="' +
        anchor +
        '">' +
        new Date(b.time).toISOString().slice(0, 16).replace("T", " ") +
        " UTC</text>",
    );
  }
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' +
    width +
    ' 620" role="img" aria-label="' +
    escape(m.label) +
    ' candlestick chart">' +
    '<g font-family="sans-serif" font-size="12" fill="#374151">' +
    shapes.join("") +
    "</g></svg>"
  );
}

function snapshot() {
  return {
    network: testnet ? "testnet" : "mainnet",
    interval,
    heikinAshi: values.heikin ?? false,
    markets: markets.map((m) => ({
      market: m.label,
      coin: m.coin,
      candles: series(m),
    })),
  };
}

function charts(): string {
  return markets
    .map((m) => {
      const last = series(m).at(-1);
      const stats = last
        ? "<p>Close " +
          price(last.close) +
          " | EMA 20: " +
          (price(last.ema20) || "n/a") +
          " | RSI 14: " +
          (price(last.rsi14) || "n/a") +
          " | Latest candle: " +
          new Date(last.time).toISOString() +
          "</p>"
        : "";
      return (
        "<section><h2>" +
        escape(m.label) +
        "</h2>" +
        stats +
        svg(m) +
        "</section>"
      );
    })
    .join("");
}

function page(live: boolean): string {
  const title = "Hyperliquid candlestick charts (" + interval + ")";
  const script = live
    ? '<script>const events=new EventSource("/events");events.addEventListener("charts",(e)=>{document.getElementById("charts").innerHTML=e.data;});</script>'
    : "";
  return (
    '<!doctype html><html lang="en-GB"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1"><title>' +
    title +
    "</title><style>body{font-family:system-ui,sans-serif;margin:24px;color:#1f2937;background:#f8fafc}" +
    "section{background:white;padding:16px;margin:16px 0;border:1px solid #e5e7eb;border-radius:8px}" +
    "svg{width:100%;height:auto}.blue{color:#315fce}.gold{color:#b57409}</style></head><body><h1>" +
    title +
    "</h1><p>" +
    (testnet ? "Testnet" : "Mainnet") +
    " | " +
    (values.heikin ? "Heikin Ashi" : "Standard") +
    ' candles | <span class="blue">SMA 20</span> | ' +
    '<span class="gold">SMA 50</span> | Dashed lines: Bollinger Bands (20, 2)</p><div id="charts">' +
    charts() +
    "</div>" +
    script +
    "</body></html>"
  );
}

function csv(): string {
  const keys: (keyof Point)[] = [
    "time",
    "open",
    "high",
    "low",
    "close",
    "volume",
    "trades",
    "sma20",
    "sma50",
    "ema20",
    "upper",
    "lower",
    "rsi14",
  ];
  const quote = (v: string | number | null) => {
    const text = v === null ? "" : String(v);
    const safe =
      /^[=+@-]/.test(text) && typeof v === "string" ? "'" + text : text;
    return '"' + safe.replace(/"/g, '""') + '"';
  };
  const rows = ["market,open_time_utc," + keys.slice(1).join(",")];
  for (const m of markets) {
    for (const p of series(m)) {
      rows.push(
        [
          quote(m.label),
          quote(new Date(p.time).toISOString()),
          ...keys.slice(1).map((k) => quote(p[k])),
        ].join(","),
      );
    }
  }
  return rows.join("\n") + "\n";
}

const listeners = new Set<ServerResponse>();
let stopped = false;
let dirty = false;
let updateTimer: ReturnType<typeof setInterval> | undefined;

function stop(): void {
  if (stopped) return;
  stopped = true;
  clearInterval(updateTimer);
  ws.closeAll();
  for (const response of listeners) response.end();
  listeners.clear();
  server.close();
}

const server = createServer((req, res) => {
  const path = new URL(req.url ?? "/", "http://localhost").pathname;
  if (req.method !== "GET") {
    res.writeHead(405).end();
  } else if (path === "/") {
    res
      .writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
      .end(page(true));
  } else if (path === "/api/candles") {
    res
      .writeHead(200, { "Content-Type": "application/json" })
      .end(JSON.stringify(snapshot()));
  } else if (path === "/export.csv") {
    res
      .writeHead(200, {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="hyperliquid-chart.csv"',
      })
      .end(csv());
  } else if (path === "/export.html") {
    res
      .writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Disposition": 'attachment; filename="hyperliquid-chart.html"',
      })
      .end(page(false));
  } else if (path === "/events") {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });
    res.write("event: charts\ndata: " + charts().replace(/\n/g, "") + "\n\n");
    listeners.add(res);
    req.on("close", () => listeners.delete(res));
  } else {
    res.writeHead(404).end();
  }
});

async function load(m: Market): Promise<void> {
  const now = Date.now();
  const count = Math.min(1500, limit + 100);
  const candles = await rest.getCandles({
    coin: m.coin,
    interval,
    startTime: Math.floor(now / step) * step - (count - 1) * step,
    endTime: now,
  });
  for (const c of candles) apply(m, c);
}

async function recover(): Promise<void> {
  for (const m of markets) {
    if (stopped || !m.ready) continue;
    try {
      const buffered: Candle[] = [];
      recoveryBuffers.set(m.coin, buffered);
      await load(m);
      for (const c of buffered) apply(m, c);
      dirty = true;
    } catch (error) {
      console.error(
        "Could not reload " + m.label + ":",
        error instanceof Error ? error.message : error,
      );
    } finally {
      recoveryBuffers.delete(m.coin);
    }
  }
}
const recoveryBuffers = new Map<string, Candle[]>();

async function main(): Promise<void> {
  for (const label of labels) markets.push(await resolveMarket(label));
  if (values.out) {
    for (const m of markets) await load(m);
    const out = values.out;
    let content: string;
    if (out.endsWith(".html")) content = page(false);
    else if (out.endsWith(".csv")) content = csv();
    else if (out.endsWith(".json"))
      content = JSON.stringify(snapshot(), null, 2) + "\n";
    else throw new Error("--out must end in .html, .csv or .json");
    writeFileSync(out, content, { flag: "wx" });
    console.log("Saved " + out);
    ws.closeAll();
    return;
  }

  ws.on("exception", () => {
    if (!stopped) console.error("Hyperliquid WebSocket error");
  });
  ws.on("message", (event) => {
    if (stopped || event.channel !== "candle") return;
    const c = event.data;
    const m = markets.find((item) => item.coin === c.s);
    if (!m || c.i !== interval) return;
    const recovery = recoveryBuffers.get(c.s);
    if (!m.ready) m.early.push(c);
    else if (recovery) recovery.push(c);
    else {
      apply(m, c);
      dirty = true;
    }
  });
  ws.on("reconnected", () => {
    void recover();
  });

  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    await ws.subscribe(
      markets.map((m) => ({ type: "candle" as const, coin: m.coin, interval })),
    );
    for (const m of markets) {
      await load(m);
      for (const c of m.early) apply(m, c);
      m.early.length = 0;
      m.ready = true;
      console.log(
        "Loaded " +
          m.bars.size +
          " candles for " +
          m.label +
          " (" +
          m.coin +
          ")",
      );
    }
    if (stopped) return;
    updateTimer = setInterval(() => {
      if (!dirty) return;
      dirty = false;
      const data =
        "event: charts\ndata: " + charts().replace(/\n/g, "") + "\n\n";
      for (const listener of listeners) {
        if (listener.writableLength > 2_000_000) {
          listener.end();
          listeners.delete(listener);
        } else listener.write(data);
      }
    }, 1000);
    server.on("error", (error) => {
      console.error(error.message);
      process.exitCode = 1;
      stop();
    });
    server.listen(port, "127.0.0.1", () => {
      const address = server.address();
      if (address && typeof address === "object")
        console.log("Chart: http://127.0.0.1:" + address.port + "/");
    });
  } catch (error) {
    stop();
    throw error;
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  stop();
  process.exitCode = 1;
});
