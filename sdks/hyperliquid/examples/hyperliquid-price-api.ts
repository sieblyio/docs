import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import {
  RestClient,
  WebsocketClient,
  type Candle,
  type CandleInterval,
  type SpotMeta,
  type WebsocketSubscription,
} from "@siebly/hyperliquid-api";

type Market = "perpetual" | "spot";
interface Price {
  market: Market;
  dex: string;
  coin: string;
  name: string;
  base: string;
  quote: string;
  price: number;
  priceSource: "mid" | "mark";
  midPrice: number | null;
  markPrice: number;
  oraclePrice: number | null;
  previousDayPrice: number | null;
  change24hPercent: number | null;
  markOracleDifferencePercent: number | null;
}
interface LivePrice {
  time: string;
  market: Market;
  coin: string;
  name: string;
  quote: string;
  price: number;
  priceSource: "mid" | "mark";
  midPrice: number | null;
  markPrice: number;
  oraclePrice: number | null;
  change24hPercent: number | null;
  source: "rest" | "websocket";
}
interface CandleRow {
  coin: string;
  name: string;
  interval: CandleInterval;
  openTime: string;
  closeTime: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  trades: number;
  closed: boolean;
}
interface Alert {
  time: string;
  coin: string;
  name: string;
  condition: "above" | "below" | "move";
  price: number;
  threshold: number;
  changePercent: number | null;
}

const MINUTE = 60_000;
const intervals = new Map<string, { name: CandleInterval; ms: number }>();
const intervalList: [CandleInterval, number][] = [
  ["1m", 1],
  ["3m", 3],
  ["5m", 5],
  ["15m", 15],
  ["30m", 30],
  ["1h", 60],
  ["2h", 120],
  ["4h", 240],
  ["8h", 480],
  ["12h", 720],
  ["1d", 1440],
  ["3d", 4320],
  ["1w", 10080],
];
for (const [name, minutes] of intervalList)
  intervals.set(name, { name, ms: minutes * MINUTE });

function record(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function optional(v: unknown): number | null {
  if (typeof v !== "string" && typeof v !== "number") return null;
  if (v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
function required(v: unknown, name: string): number {
  const n = optional(v);
  if (n === null) throw new Error("Invalid numeric value for " + name + ".");
  return n;
}
function difference(a: number | null, b: number | null): number | null {
  return a === null || b === null || b === 0 ? null : ((a - b) / b) * 100;
}
function describe(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
function list(v: string): string[] {
  const items = [
    ...new Set(
      v
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
  if (!items.length) throw new Error("Expected at least one value.");
  return items;
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  strict: true,
  options: {
    coins: { type: "string" },
    market: { type: "string", default: "all" },
    dex: { type: "string" },
    interval: { type: "string" },
    periods: { type: "string", default: "24" },
    from: { type: "string" },
    to: { type: "string" },
    at: { type: "string" },
    amount: { type: "string", default: "1" },
    into: { type: "string" },
    above: { type: "string", multiple: true },
    below: { type: "string", multiple: true },
    move: { type: "string" },
    seconds: { type: "string" },
    port: { type: "string", default: "8796" },
    limit: { type: "string", default: "100" },
    format: { type: "string", default: "json" },
    out: { type: "string" },
    testnet: { type: "boolean", default: false },
    help: { type: "boolean", default: false },
  },
});

function positive(v: string, name: string, max = Number.MAX_VALUE): number {
  const n = Number(v);
  if (!v.trim() || !Number.isFinite(n) || n <= 0 || n > max) {
    throw new Error(
      "--" + name + " must be greater than 0 and no more than " + max + ".",
    );
  }
  return n;
}
function integer(v: string, name: string, min: number, max: number): number {
  const n = Number(v);
  if (!v.trim() || !Number.isInteger(n) || n < min || n > max) {
    throw new Error(
      "--" + name + " must be an integer from " + min + " to " + max + ".",
    );
  }
  return n;
}
function timestamp(v: string, name: string): number {
  if (
    !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2}))?$/.test(
      v,
    )
  ) {
    throw new Error(
      "--" +
        name +
        " must be a date (YYYY-MM-DD) or an ISO timestamp with a time zone.",
    );
  }
  const n = Date.parse(v);
  if (!Number.isFinite(n)) throw new Error("Invalid --" + name + " timestamp.");
  return n;
}

const testnet = values.testnet ?? false;
const client = new RestClient({ testnet }, { timeout: 10_000 });
const tokens = new Map<number, string>();
const cache = new Map<string, Price[]>();
let spotMeta: SpotMeta | undefined;
let tokenPromise: Promise<SpotMeta> | undefined;

function getTokenMeta(): Promise<SpotMeta> {
  if (!tokenPromise) {
    tokenPromise = (
      spotMeta ? Promise.resolve(spotMeta) : client.getSpotMetadata()
    ).then((m) => {
      for (const t of m.tokens) tokens.set(t.index, t.name);
      return m;
    });
  }
  return tokenPromise;
}

async function readPerps(dex: string): Promise<Price[]> {
  const cached = cache.get("perp:" + dex);
  if (cached) return cached;
  const [[meta, contexts]] = await Promise.all([
    client.getPerpAssetContexts(dex ? { dex } : {}),
    getTokenMeta(),
  ]);
  const quote =
    tokens.get(meta.collateralToken) ?? String(meta.collateralToken);
  const rows: Price[] = [];
  meta.universe.forEach((asset, i) => {
    if (asset.isDelisted) return;
    const c = contexts[i];
    if (!c) throw new Error("Missing market context for " + asset.name + ".");
    const mid = optional(c.midPx);
    const mark = required(c.markPx, "markPx");
    const oracle = optional(c.oraclePx);
    const previous = optional(c.prevDayPx);
    const price = mid !== null && mid > 0 ? mid : mark;
    rows.push({
      market: "perpetual",
      dex: dex || "main",
      coin: asset.name,
      name: asset.name,
      base: asset.name,
      quote,
      price,
      priceSource: mid !== null && mid > 0 ? "mid" : "mark",
      midPrice: mid,
      markPrice: mark,
      oraclePrice: oracle,
      previousDayPrice: previous,
      change24hPercent: difference(price, previous),
      markOracleDifferencePercent: difference(mark, oracle),
    });
  });
  cache.set("perp:" + dex, rows);
  return rows;
}

async function readSpot(): Promise<Price[]> {
  const cached = cache.get("spot");
  if (cached) return cached;
  const [meta, contexts] = await client.getSpotAssetContexts();
  spotMeta = meta;
  for (const t of meta.tokens) tokens.set(t.index, t.name);
  tokenPromise ??= Promise.resolve(meta);
  const byCoin = new Map(contexts.map((c) => [c.coin, c]));
  const rows: Price[] = [];
  for (const pair of meta.universe) {
    const c = byCoin.get(pair.name);
    if (!c) continue;
    const base = tokens.get(pair.tokens[0]) ?? String(pair.tokens[0]);
    const quote = tokens.get(pair.tokens[1]) ?? String(pair.tokens[1]);
    const mid = optional(c.midPx);
    const mark = required(c.markPx, "markPx");
    const previous = optional(c.prevDayPx);
    const price = mid !== null && mid > 0 ? mid : mark;
    rows.push({
      market: "spot",
      dex: "spot",
      coin: pair.name,
      name: base + "/" + quote,
      base,
      quote,
      price,
      priceSource: mid !== null && mid > 0 ? "mid" : "mark",
      midPrice: mid,
      markPrice: mark,
      oraclePrice: null,
      previousDayPrice: previous,
      change24hPercent: difference(price, previous),
      markOracleDifferencePercent: null,
    });
  }
  cache.set("spot", rows);
  return rows;
}

function loadSpotFirst(names: string[]): boolean {
  return names.some((n) => n.includes("/") || n.startsWith("@"));
}

async function resolve(names: string[]): Promise<Price[]> {
  if (loadSpotFirst(names)) await readSpot();
  const result: Price[] = [];
  // Load each DEX concurrently, then preserve the order supplied by the user.
  const groups = new Map<string, Promise<Price[]>>();
  for (const name of names) {
    const key =
      name.includes("/") || name.startsWith("@")
        ? "/"
        : name.includes(":")
          ? ":" + name.slice(0, name.indexOf(":"))
          : "";
    if (!groups.has(key)) {
      groups.set(
        key,
        key === "/" ? readSpot() : readPerps(key ? key.slice(1) : ""),
      );
    }
  }
  for (const name of names) {
    const key =
      name.includes("/") || name.startsWith("@")
        ? "/"
        : name.includes(":")
          ? ":" + name.slice(0, name.indexOf(":"))
          : "";
    const rows = await groups.get(key);
    const row = rows?.find((r) => r.coin === name || r.name === name);
    if (!row)
      throw new Error("No active Hyperliquid price data for " + name + ".");
    if (!result.some((r) => r.coin === row.coin)) result.push(row);
  }
  return result;
}

function csv(rows: readonly object[]): string {
  const items: Record<string, unknown>[] = rows.map((r) => ({ ...r }));
  const keys = [...new Set(items.flatMap((r) => Object.keys(r)))];
  const cell = (v: unknown): string => {
    const text = v === null || v === undefined ? "" : String(v);
    const safe =
      typeof v === "string" && /^[=+\-\t\r]/.test(text) ? "'" + text : text;
    return /[",\r\n]/.test(safe)
      ? '"' + safe.replaceAll('"', '""') + '"'
      : safe;
  };
  return [
    keys.join(","),
    ...items.map((r) => keys.map((k) => cell(r[k])).join(",")),
  ].join("\n");
}

async function output(data: readonly object[] | object) {
  const format = values.format ?? "json";
  if (!["json", "csv", "table"].includes(format))
    throw new Error("--format must be json, csv or table.");
  if (format === "csv" && !Array.isArray(data))
    throw new Error("CSV output is available for list commands.");
  if (format === "table" && Array.isArray(data) && !values.out) {
    console.table(data);
    return;
  }
  const text =
    (format === "csv" && Array.isArray(data)
      ? csv(data)
      : JSON.stringify(data, null, 2)) + "\n";
  if (values.out) {
    await mkdir(dirname(values.out), { recursive: true });
    await writeFile(values.out, text, { flag: "wx", mode: 0o600 });
    console.error("Saved " + values.out);
  } else process.stdout.write(text);
}

async function markets(): Promise<Price[]> {
  const mode = values.market ?? "all";
  if (!["all", "perpetual", "spot", "hip3"].includes(mode)) {
    throw new Error("--market must be all, perpetual, spot or hip3.");
  }
  await readSpot();
  const rows: Price[] =
    mode === "all" || mode === "spot" ? [...(await readSpot())] : [];
  if (mode === "spot") {
    if (values.dex)
      throw new Error("--dex applies to perpetual and HIP-3 markets.");
    return rows;
  }
  const names = new Set<string>();
  if (values.dex) {
    const available = (await client.getPerpDexs()).map((d) => d?.name ?? "");
    for (const d of list(values.dex)) {
      const name = d === "main" ? "" : d;
      if (!available.includes(name))
        throw new Error("Unknown perpetual DEX: " + d + ".");
      if (mode === "hip3" && name === "")
        throw new Error("Choose a HIP-3 DEX for --market hip3.");
      names.add(name);
    }
  } else {
    if (mode !== "hip3") names.add("");
    if (mode === "all" || mode === "hip3") {
      for (const d of await client.getPerpDexs()) if (d) names.add(d.name);
    }
  }
  const selected = [...names];
  for (let i = 0; i < selected.length; i += 3) {
    const batch = selected.slice(i, i + 3);
    const results = await Promise.allSettled(batch.map((d) => readPerps(d)));
    results.forEach((r, j) => {
      if (r.status === "fulfilled") rows.push(...r.value);
      else {
        const message = (batch[j] || "main") + ": " + describe(r.reason);
        if (values.dex) throw new Error(message);
        console.error("Skipped " + message);
      }
    });
  }
  return rows;
}

async function basis() {
  const [perps, spot] = await Promise.all([readPerps(""), readSpot()]);
  const requested = values.coins ? list(values.coins) : undefined;
  const rows = [];
  for (const p of perps) {
    if (requested && !requested.includes(p.coin)) continue;
    for (const s of spot) {
      if (s.base !== p.base || s.quote !== p.quote) continue;
      rows.push({
        perpetual: p.coin,
        spot: s.name,
        spotCoin: s.coin,
        quote: p.quote,
        perpetualPrice: p.price,
        spotPrice: s.price,
        perpetualPriceSource: p.priceSource,
        spotPriceSource: s.priceSource,
        difference: p.price - s.price,
        differencePercent: difference(p.price, s.price),
        perpetualMarkPrice: p.markPrice,
        perpetualOraclePrice: p.oraclePrice,
      });
    }
  }
  if (requested) {
    for (const coin of requested) {
      if (!rows.some((r) => r.perpetual === coin)) {
        throw new Error(
          "No Spot pair with the same token name and quote currency for " +
            coin +
            ".",
        );
      }
    }
  }
  return rows;
}

async function convert() {
  if (!values.coins || !values.into)
    throw new Error("Use --coins HYPE --into BTC --amount 10.");
  const from = list(values.coins);
  if (from.length !== 1 || !from[0])
    throw new Error("Supply one source market with --coins.");
  const [a, b] = await resolve([from[0], values.into]);
  if (!a) throw new Error("Missing conversion market.");
  const target = b ?? a;
  if (a.quote !== target.quote) {
    throw new Error(
      "Conversion requires markets with the same quote currency. Got " +
        a.quote +
        " and " +
        target.quote +
        ".",
    );
  }
  if (a.price <= 0 || target.price <= 0)
    throw new Error("Both prices must be positive.");
  const amount = positive(values.amount ?? "1", "amount");
  return {
    time: new Date().toISOString(),
    amount,
    from: a.name,
    into: target.name,
    quote: a.quote,
    fromPrice: a.price,
    intoPrice: target.price,
    quoteValue: amount * a.price,
    convertedAmount: (amount * a.price) / target.price,
  };
}

function candleRow(p: Price, c: Candle, now: number): CandleRow {
  return {
    coin: p.coin,
    name: p.name,
    interval: c.i,
    openTime: new Date(c.t).toISOString(),
    closeTime: new Date(c.T).toISOString(),
    open: required(c.o, "open"),
    high: required(c.h, "high"),
    low: required(c.l, "low"),
    close: required(c.c, "close"),
    volume: required(c.v, "volume"),
    trades: c.n,
    closed: c.T < now,
  };
}
function oneMarketName(): string {
  const names = list(values.coins ?? "BTC");
  const name = names[0];
  if (names.length !== 1 || !name)
    throw new Error("Supply one market with --coins.");
  return name;
}

async function history(): Promise<CandleRow[]> {
  const period = intervals.get(values.interval ?? "1h");
  if (!period)
    throw new Error(
      "--interval must be one of " + [...intervals.keys()].join(", ") + ".",
    );
  const now = Date.now();
  const end = values.to ? timestamp(values.to, "to") : now;
  const periods = integer(values.periods ?? "24", "periods", 1, 5000);
  const start = values.from
    ? timestamp(values.from, "from")
    : Math.floor(end / period.ms) * period.ms - (periods - 1) * period.ms;
  if (start > end) throw new Error("--from must be before --to.");
  if (end > now) throw new Error("--to cannot be in the future.");
  const [p] = await resolve([oneMarketName()]);
  if (!p) throw new Error("Missing market.");
  const candles = await client.getCandles({
    coin: p.coin,
    interval: period.name,
    startTime: start,
    endTime: end,
  });
  return [...new Map(candles.map((c) => [c.t, c])).values()]
    .filter((c) => c.T >= start && c.t <= end)
    .sort((a, b) => a.t - b.t)
    .map((c) => candleRow(p, c, now));
}

async function historicalPrice() {
  if (!values.at)
    throw new Error(
      "Use --at with an ISO timestamp, for example --at 2026-12-01T12:00:00Z.",
    );
  const at = timestamp(values.at, "at");
  const now = Date.now();
  if (at > now) throw new Error("--at cannot be in the future.");
  let period = values.interval
    ? intervals.get(values.interval)
    : [...intervals.values()].find((i) => (now - at) / i.ms < 4900);
  if (!period && !values.interval) period = intervals.get("1w");
  if (!period)
    throw new Error(
      "--interval must be one of " + [...intervals.keys()].join(", ") + ".",
    );
  const prices = await resolve(list(values.coins ?? "BTC,ETH,HYPE"));
  const chosen = period;
  const rows = [];
  for (const p of prices) {
    // Expand the query around the timestamp because longer candles can cross calendar boundaries.
    const candles = await client.getCandles({
      coin: p.coin,
      interval: chosen.name,
      startTime: at - chosen.ms,
      endTime: Math.min(now, at + chosen.ms),
    });
    const c = candles.find((item) => item.t <= at && item.T >= at);
    if (!c) {
      rows.push({
        coin: p.coin,
        name: p.name,
        requestedTime: new Date(at).toISOString(),
        interval: chosen.name,
        available: false,
        open: null,
        high: null,
        low: null,
        close: null,
        openTime: null,
        closeTime: null,
        closed: null,
      });
    } else {
      const r = candleRow(p, c, now);
      rows.push({
        coin: p.coin,
        name: p.name,
        requestedTime: new Date(at).toISOString(),
        interval: chosen.name,
        available: true,
        open: r.open,
        high: r.high,
        low: r.low,
        close: r.close,
        openTime: r.openTime,
        closeTime: r.closeTime,
        closed: r.closed,
      });
    }
  }
  return rows;
}

interface Rule {
  coin: string;
  condition: "above" | "below";
  threshold: number;
}
function parseRules(prices: Price[]): Rule[] {
  const rules: Rule[] = [];
  for (const condition of ["above", "below"] as const) {
    for (const input of values[condition] ?? []) {
      const split = input.lastIndexOf("=");
      if (split < 1)
        throw new Error(
          "--" + condition + " must use MARKET=PRICE, for example BTC=100000.",
        );
      const name = input.slice(0, split);
      const p = prices.find((r) => r.name === name || r.coin === name);
      if (!p) throw new Error(name + " is not included in --coins.");
      rules.push({
        coin: p.coin,
        condition,
        threshold: positive(input.slice(split + 1), condition),
      });
    }
  }
  return rules;
}

const html = `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Hyperliquid prices</title>
<style>
body{font:16px system-ui,sans-serif;margin:2rem;color:#222}table{border-collapse:collapse;width:100%;margin-bottom:2rem}
th,td{border-bottom:1px solid #ddd;padding:.5rem;text-align:right}th:first-child,td:first-child{text-align:left}
.wrap{overflow:auto}
</style>
<h1>Hyperliquid prices</h1><p id="status"></p>
<div class="wrap"><table id="prices"></table></div>
<h2>Recent price alerts</h2><div class="wrap"><table id="alerts"></table></div>
<p><a href="/api/prices.csv">Download prices as CSV</a></p>
<script>
function render(id, rows, keys) {
  const table = document.getElementById(id);
  table.replaceChildren();
  for (const row of [keys, ...rows.map(r => keys.map(k => r[k]))]) {
    const tr = document.createElement('tr');
    for (const value of row) {
      const td = document.createElement('td');
      td.textContent = value === null || value === undefined ? '' :
        typeof value === 'number' ? String(Number(value.toPrecision(8))) : String(value);
      tr.appendChild(td);
    }
    table.appendChild(tr);
  }
}
async function refresh() {
  try {
    const response = await fetch('/api/snapshot');
    if (!response.ok) throw new Error(String(response.status));
    const data = await response.json();
    document.getElementById('status').textContent = data.environment + ': ' + data.status;
    render('prices', data.prices, ['name','quote','price','priceSource','midPrice','markPrice','oraclePrice','change24hPercent','time','source']);
    render('alerts', data.alerts.slice().reverse(), ['name','condition','price','threshold','changePercent','time']);
  } catch (error) {
    document.getElementById('status').textContent = 'Unable to read prices: ' + error.message;
  }
}
refresh();
setInterval(refresh, 2000);
</script></html>`;

async function stream(serve: boolean) {
  const initial = await resolve(list(values.coins ?? "BTC,ETH,HYPE,HYPE/USDC"));
  if (initial.length > 20) throw new Error("Stream at most 20 markets.");
  const seconds = integer(
    values.seconds ?? (serve ? "0" : "60"),
    "seconds",
    serve ? 0 : 1,
    86400,
  );
  const port = integer(values.port ?? "8796", "port", 1, 65535);
  const rules = parseRules(initial);
  const move =
    values.move === undefined ? undefined : positive(values.move, "move");
  if ((values.format ?? "json") !== "json")
    throw new Error("Streaming commands write JSON Lines; omit --format.");
  const file = values.out;
  if (file) {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, "", { flag: "wx", mode: 0o600 });
  }
  const byCoin = new Map(initial.map((p) => [p.coin, p]));
  const live = new Map<string, LivePrice>();
  const active = new Set<Rule>();
  const baseline = new Map<string, number>();
  const alerts: Alert[] = [];
  const started = new Date().toISOString();
  for (const p of initial) {
    live.set(p.coin, {
      time: started,
      market: p.market,
      coin: p.coin,
      name: p.name,
      quote: p.quote,
      price: p.price,
      priceSource: p.priceSource,
      midPrice: p.midPrice,
      markPrice: p.markPrice,
      oraclePrice: p.oraclePrice,
      change24hPercent: p.change24hPercent,
      source: "rest",
    });
    baseline.set(p.coin, p.price);
  }

  const ws = new WebsocketClient(
    { testnet },
    {
      trace() {},
      info() {},
      error(...args: unknown[]) {
        console.error(...args);
      },
    },
  );
  let status = "connecting";
  let writes = Promise.resolve();
  let received = 0;

  function save(data: object) {
    const line =
      JSON.stringify({
        environment: testnet ? "testnet" : "mainnet",
        ...data,
      }) + "\n";
    if (file) writes = writes.then(() => appendFile(file, line));
    if (!serve) process.stdout.write(line);
  }
  function notify(a: Alert) {
    alerts.push(a);
    if (alerts.length > 100) alerts.shift();
    save({ type: "alert", data: a });
  }
  function evaluate(p: LivePrice) {
    for (const rule of rules) {
      if (rule.coin !== p.coin) continue;
      const met =
        rule.condition === "above"
          ? p.price >= rule.threshold
          : p.price <= rule.threshold;
      if (met && !active.has(rule)) {
        active.add(rule);
        notify({
          time: p.time,
          coin: p.coin,
          name: p.name,
          condition: rule.condition,
          price: p.price,
          threshold: rule.threshold,
          changePercent: null,
        });
      } else if (!met) active.delete(rule);
    }
    if (move !== undefined) {
      const before = baseline.get(p.coin);
      const pct = difference(p.price, before ?? null);
      if (pct !== null && Math.abs(pct) >= move) {
        baseline.set(p.coin, p.price);
        notify({
          time: p.time,
          coin: p.coin,
          name: p.name,
          condition: "move",
          price: p.price,
          threshold: move,
          changePercent: pct,
        });
      }
    }
  }

  await new Promise<void>((done, reject) => {
    let finished = false;
    const server = createServer((req, res) => {
      const host = req.headers.host;
      if (host !== "127.0.0.1:" + port && host !== "localhost:" + port) {
        res.writeHead(403).end();
        return;
      }
      if (req.method !== "GET") {
        res.writeHead(405).end();
        return;
      }
      const path = (req.url ?? "/").split("?")[0];
      if (path === "/")
        res
          .writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
          .end(html);
      else if (path === "/api/snapshot") {
        res
          .writeHead(200, {
            "Content-Type": "application/json",
            "Cache-Control": "no-store",
          })
          .end(
            JSON.stringify({
              environment: testnet ? "testnet" : "mainnet",
              status,
              prices: [...live.values()],
              alerts,
            }),
          );
      } else if (path === "/api/prices.csv") {
        res
          .writeHead(200, {
            "Content-Type": "text/csv; charset=utf-8",
            "Cache-Control": "no-store",
          })
          .end(csv([...live.values()]) + "\n");
      } else res.writeHead(404).end();
    });
    const timer =
      seconds > 0 ? setTimeout(() => finish(), seconds * 1000) : undefined;
    const report = serve
      ? undefined
      : setInterval(() => {
          for (const p of live.values())
            console.log(JSON.stringify({ type: "price", data: p }));
        }, 5000);

    function stop() {
      finish();
    }
    function finish(error?: unknown) {
      if (finished) return;
      finished = true;
      if (timer) clearTimeout(timer);
      if (report) clearInterval(report);
      process.removeListener("SIGINT", stop);
      process.removeListener("SIGTERM", stop);
      ws.closeAll();
      if (server.listening) {
        server.close();
        server.closeAllConnections();
      }
      writes.then(() => {
        if (error !== undefined) reject(error);
        else {
          if (!serve && received === 0)
            reject(new Error("No WebSocket price updates received."));
          else done();
        }
      }, reject);
    }
    function fail(error: unknown) {
      finish(error ?? new Error("WebSocket failed."));
    }
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    ws.on("message", (message: unknown) => {
      if (finished || !record(message)) return;
      if (message.channel === "error") {
        fail(new Error("Hyperliquid rejected a WebSocket subscription."));
        return;
      }
      if (
        message.channel !== "activeAssetCtx" &&
        message.channel !== "activeSpotAssetCtx"
      )
        return;
      const d = message.data;
      if (!record(d) || typeof d.coin !== "string" || !record(d.ctx)) return;
      const p = byCoin.get(d.coin);
      if (!p) return;
      try {
        const c = d.ctx;
        const mid = optional(c.midPx);
        const mark = required(c.markPx, "markPx");
        const price = mid !== null && mid > 0 ? mid : mark;
        const update: LivePrice = {
          time: new Date().toISOString(),
          market: p.market,
          coin: p.coin,
          name: p.name,
          quote: p.quote,
          price,
          priceSource: mid !== null && mid > 0 ? "mid" : "mark",
          midPrice: mid,
          markPrice: mark,
          oraclePrice: optional(c.oraclePx),
          change24hPercent: difference(price, optional(c.prevDayPx)),
          source: "websocket",
        };
        received++;
        status = "live";
        live.set(p.coin, update);
        if (file) {
          const line =
            JSON.stringify({
              environment: testnet ? "testnet" : "mainnet",
              type: "price",
              data: update,
            }) + "\n";
          writes = writes.then(() => appendFile(file, line));
        }
        evaluate(update);
        writes.catch(fail);
      } catch (e) {
        fail(e);
      }
    });
    ws.on("reconnecting", () => {
      status = "reconnecting";
    });
    ws.on("reconnected", () => {
      status = "waiting for updates";
    });
    ws.on("exception", fail);
    const subscriptions: WebsocketSubscription[] = initial.map((p) => ({
      type: "activeAssetCtx",
      coin: p.coin,
    }));
    try {
      for (const p of live.values()) evaluate(p);
      writes.catch(fail);
      if (serve) {
        server.on("error", fail);
        server.listen(port, "127.0.0.1", () => {
          console.error("Dashboard: http://127.0.0.1:" + port);
        });
      }
      ws.subscribe(subscriptions).catch(fail);
    } catch (e) {
      fail(e);
    }
  });
}

async function main() {
  const command = positionals[0] ?? "help";
  if (values.help || command === "help") {
    console.log(
      [
        "Usage: node hyperliquid-price-api.mts <command> [options]",
        "Commands: current, markets, basis, convert, history, at, stream, serve",
        "Use BTC for a perpetual, HYPE/USDC for Spot and xyz:AAPL for HIP-3.",
        "Options: --coins, --market, --dex, --interval, --periods, --from, --to,",
        "         --at, --amount, --into, --above, --below, --move, --seconds,",
        "         --port, --limit, --format, --out, --testnet",
      ].join("\n"),
    );
    return;
  }
  if (positionals.length > 1) throw new Error("Supply only one command.");
  if (
    command !== "stream" &&
    command !== "serve" &&
    (values.above || values.below || values.move !== undefined)
  ) {
    throw new Error(
      "--above, --below and --move are available with stream and serve.",
    );
  }
  switch (command) {
    case "current":
      return output(await resolve(list(values.coins ?? "BTC,ETH,HYPE")));
    case "markets":
      return output(
        (await markets()).slice(
          0,
          integer(values.limit ?? "100", "limit", 1, 100000),
        ),
      );
    case "basis":
      return output(await basis());
    case "convert":
      return output(await convert());
    case "history":
      return output(await history());
    case "at":
      return output(await historicalPrice());
    case "stream":
      return stream(false);
    case "serve":
      return stream(true);
    default:
      throw new Error(
        "Unknown command " + command + ". Use --help to list commands.",
      );
  }
}
function terminate(code: number) {
  process.exitCode = code;
  process.stdout.write("", () => {
    process.stderr.write("", () => process.exit(code));
  });
}
main()
  .then(() => terminate(Number(process.exitCode ?? 0)))
  .catch((e: unknown) => {
    console.error("Hyperliquid: " + describe(e));
    terminate(1);
  });
