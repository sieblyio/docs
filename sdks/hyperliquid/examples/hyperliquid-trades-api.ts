import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import {
  RestClient,
  WebsocketClient,
  type Trade,
  type UserFill,
  type WebsocketSubscription,
} from "@siebly/hyperliquid-api";

interface TradeRow {
  id: string;
  time: string;
  timestamp: number;
  coin: string;
  market: string;
  side: "buy" | "sell";
  price: number;
  size: number;
  value: number;
  buyer: string;
  seller: string;
  hash: string;
}
interface Market {
  coin: string;
  label: string;
}
interface MarketSummary {
  coin: string;
  market: string;
  trades: number;
  volume: number;
  value: number;
  buyValue: number;
  sellValue: number;
  deltaValue: number;
  vwap: number | null;
  lastPrice: number | null;
  largestTrade: number;
  largeTrades: number;
}
interface WalletSummary {
  coin: string;
  market: string;
  wallet: string;
  trades: number;
  bought: number;
  sold: number;
  netSize: number;
  value: number;
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  strict: true,
  options: {
    coins: { type: "string" },
    wallet: { type: "string" },
    side: { type: "string" },
    "min-value": { type: "string", default: "0" },
    large: { type: "string", default: "50000" },
    limit: { type: "string", default: "30" },
    format: { type: "string", default: "json" },
    out: { type: "string" },
    input: { type: "string", multiple: true },
    report: { type: "string", default: "markets" },
    from: { type: "string" },
    to: { type: "string" },
    hours: { type: "string", default: "24" },
    bucket: { type: "string" },
    seconds: { type: "string", default: "60" },
    port: { type: "string", default: "8797" },
    testnet: { type: "boolean", default: false },
    help: { type: "boolean", default: false },
  },
});

const testnet = values.testnet ?? false;
const client = new RestClient({ testnet }, { timeout: 10_000 });
const MAX_MEMORY = 20_000;

function record(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function number(v: unknown, name: string): number {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  if (!Number.isFinite(n)) throw new Error("Invalid numeric value for " + name + ".");
  return n;
}
function nonnegative(v: string | undefined, name: string): number {
  const n = number(v, name);
  if (n < 0) throw new Error("--" + name + " cannot be negative.");
  return n;
}
function integer(
  name: "limit" | "seconds" | "port",
  min: number,
  max: number,
  fallback?: number,
): number {
  const n = fallback ?? number(values[name], name);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error("--" + name + " must be an integer from " + min + " to " + max + ".");
  }
  return n;
}
function describe(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
function address(v: string): string {
  if (!/^0x[0-9a-fA-F]{40}$/.test(v)) throw new Error("Invalid wallet address: " + v + ".");
  return v.toLowerCase();
}
const wallet = values.wallet === undefined ? undefined : address(values.wallet);
const minValue = nonnegative(values["min-value"], "min-value");
const large = nonnegative(values.large, "large");
const selectedSide = values.side;
if (selectedSide !== undefined && selectedSide !== "buy" && selectedSide !== "sell") {
  throw new Error("--side must be buy or sell.");
}

async function resolveMarkets(required: boolean): Promise<Market[]> {
  const names =
    values.coins === undefined
      ? required
        ? ["BTC", "ETH", "HYPE"]
        : []
      : values.coins.split(",").map((s) => s.trim());
  if (names.some((s) => !s)) throw new Error("--coins must be a comma-separated list of markets.");
  if (names.length > 10) throw new Error("Select at most 10 markets.");
  const markets = new Map<string, Market>();
  const spot = names.some((n) => n.includes("/") || n.startsWith("@"))
    ? await client.getSpotMetadata()
    : undefined;
  for (const name of names) {
    const asset = await client.resolveAsset(name);
    const coin = asset.canonicalName;
    let label = coin;
    if (spot && asset.kind === "spot") {
      const pair = spot.universe.find((p) => p.name === coin);
      if (pair) {
        const base = spot.tokens.find((t) => t.index === pair.tokens[0])?.name;
        const quote = spot.tokens.find((t) => t.index === pair.tokens[1])?.name;
        if (base && quote) label = base + "/" + quote;
      }
    }
    markets.set(coin, { coin, label });
  }
  return [...markets.values()];
}

function isTrade(v: unknown): v is Trade {
  return (
    record(v) &&
    typeof v.coin === "string" &&
    typeof v.hash === "string" &&
    typeof v.px === "string" &&
    typeof v.sz === "string" &&
    (v.side === "A" || v.side === "B") &&
    typeof v.tid === "number" &&
    Number.isFinite(v.tid) &&
    typeof v.time === "number" &&
    Number.isFinite(v.time) &&
    Array.isArray(v.users) &&
    v.users.length === 2 &&
    typeof v.users[0] === "string" &&
    typeof v.users[1] === "string"
  );
}
function normalise(t: Trade, market: Market): TradeRow {
  const price = number(t.px, "px");
  const size = number(t.sz, "sz");
  return {
    id: t.time + ":" + t.coin + ":" + t.tid,
    time: new Date(t.time).toISOString(),
    timestamp: t.time,
    coin: t.coin,
    market: market.label,
    side: t.side === "B" ? "buy" : "sell",
    price,
    size,
    value: price * size,
    buyer: t.users[0].toLowerCase(),
    seller: t.users[1].toLowerCase(),
    hash: t.hash,
  };
}
function matches(t: TradeRow): boolean {
  return (
    t.value >= minValue &&
    (selectedSide === undefined || t.side === selectedSide) &&
    (wallet === undefined || t.buyer === wallet || t.seller === wallet)
  );
}
function newestFirst(rows: readonly TradeRow[]): TradeRow[] {
  return [...rows].sort((a, b) => b.timestamp - a.timestamp || a.id.localeCompare(b.id));
}

function summarise(trades: readonly TradeRow[], markets: readonly Market[] = []): MarketSummary[] {
  const groups = new Map<string, MarketSummary>();
  function get(coin: string, market: string) {
    let g = groups.get(coin);
    if (!g) {
      g = {
        coin,
        market,
        trades: 0,
        volume: 0,
        value: 0,
        buyValue: 0,
        sellValue: 0,
        deltaValue: 0,
        vwap: null,
        lastPrice: null,
        largestTrade: 0,
        largeTrades: 0,
      };
      groups.set(coin, g);
    }
    return g;
  }
  for (const m of markets) get(m.coin, m.label);
  for (const t of [...trades].sort((a, b) => a.timestamp - b.timestamp)) {
    const g = get(t.coin, t.market);
    g.trades++;
    g.volume += t.size;
    g.value += t.value;
    if (t.side === "buy") g.buyValue += t.value;
    else g.sellValue += t.value;
    g.deltaValue = g.buyValue - g.sellValue;
    g.vwap = g.volume > 0 ? g.value / g.volume : null;
    g.largestTrade = Math.max(g.largestTrade, t.value);
    if (t.value >= large) g.largeTrades++;
    g.lastPrice = t.price;
  }
  return [...groups.values()].sort((a, b) => b.value - a.value);
}

function rankWallets(trades: readonly TradeRow[]): WalletSummary[] {
  const groups = new Map<string, WalletSummary>();
  for (const t of trades) {
    const participants: { user: string; sign: number }[] = [
      { user: t.buyer, sign: 1 },
      { user: t.seller, sign: -1 },
    ];
    for (const { user, sign } of participants) {
      if (wallet !== undefined && user !== wallet) continue;
      const key = JSON.stringify([t.coin, user]);
      let g = groups.get(key);
      if (!g) {
        g = {
          coin: t.coin,
          market: t.market,
          wallet: user,
          trades: 0,
          bought: 0,
          sold: 0,
          netSize: 0,
          value: 0,
        };
        groups.set(key, g);
      }
      if (sign === 1) g.bought += t.size;
      else g.sold += t.size;
      g.netSize = g.bought - g.sold;
      g.value += t.value;
      if (sign === 1 || t.buyer !== t.seller) g.trades++;
    }
  }
  return [...groups.values()].sort((a, b) => b.value - a.value);
}

function priceLevels(trades: readonly TradeRow[]) {
  const bucket = values.bucket === undefined ? undefined : number(values.bucket, "bucket");
  if (bucket !== undefined && bucket <= 0) throw new Error("--bucket must be greater than zero.");
  const selected = new Set(trades.map((t) => t.coin));
  if (bucket !== undefined && selected.size > 1) {
    throw new Error("Select one market when using --bucket.");
  }
  const widths = new Map<string, number>();
  for (const t of trades) {
    if (!widths.has(t.coin)) {
      const width =
        bucket ?? (t.price > 0 ? 10 ** (Math.floor(Math.log10(t.price)) - 3) : 0.000001);
      widths.set(t.coin, width);
    }
  }
  const groups = new Map<
    string,
    {
      coin: string;
      market: string;
      priceFrom: number;
      priceTo: number;
      trades: number;
      buyVolume: number;
      sellVolume: number;
      volume: number;
    }
  >();
  for (const t of trades) {
    const width = widths.get(t.coin);
    if (width === undefined) continue;
    const index = Math.floor(t.price / width + 1e-8);
    const key = JSON.stringify([t.coin, index]);
    let g = groups.get(key);
    if (!g) {
      g = {
        coin: t.coin,
        market: t.market,
        priceFrom: Number((index * width).toPrecision(12)),
        priceTo: Number(((index + 1) * width).toPrecision(12)),
        trades: 0,
        buyVolume: 0,
        sellVolume: 0,
        volume: 0,
      };
      groups.set(key, g);
    }
    g.trades++;
    if (t.side === "buy") g.buyVolume += t.size;
    else g.sellVolume += t.size;
    g.volume += t.size;
  }
  return [...groups.values()].sort((a, b) => b.volume * b.priceFrom - a.volume * a.priceFrom);
}

function csv(rows: readonly object[]): string {
  const items: Record<string, unknown>[] = rows.map((r) => ({ ...r }));
  const keys = [...new Set(items.flatMap((r) => Object.keys(r)))];
  function cell(v: unknown): string {
    const s = v === null || v === undefined ? "" : String(v);
    const safe = typeof v === "string" && /^[=+@-]/.test(s) ? "'" + s : s;
    return /[",\r\n]/.test(safe) ? '"' + safe.replaceAll('"', '""') + '"' : safe;
  }
  return [keys.join(","), ...items.map((r) => keys.map((k) => cell(r[k])).join(","))].join("\n");
}

async function output(rows: readonly object[]) {
  const format = values.format ?? "json";
  if (!["json", "csv", "jsonl", "table"].includes(format)) {
    throw new Error("--format must be json, csv, jsonl or table.");
  }
  if (format === "table" && !values.out) {
    console.table(rows);
    return;
  }
  let text: string;
  if (format === "csv") text = csv(rows) + "\n";
  else if (format === "jsonl") text = rows.map((r) => JSON.stringify(r) + "\n").join("");
  else text = JSON.stringify(rows, null, 2) + "\n";
  if (values.out) {
    await mkdir(dirname(values.out), { recursive: true });
    await writeFile(values.out, text, { flag: "wx", mode: 0o600 });
    console.error("Saved " + values.out);
  } else process.stdout.write(text);
}

async function recent(): Promise<{ markets: Market[]; trades: TradeRow[] }> {
  const markets = await resolveMarkets(true);
  const results = await Promise.allSettled(
    markets.map((m) => client.getRecentTrades({ coin: m.coin })),
  );
  const trades = new Map<string, TradeRow>();
  let failures = 0;
  results.forEach((r, i) => {
    const m = markets[i];
    if (!m) return;
    if (r.status === "rejected") {
      failures++;
      process.exitCode = 1;
      console.error(m.label + ": " + describe(r.reason));
    } else {
      for (const t of r.value) {
        const row = normalise(t, m);
        trades.set(row.id, row);
      }
    }
  });
  if (failures === markets.length) throw new Error("No market returned trade data.");
  return { markets, trades: newestFirst([...trades.values()]) };
}

function storedTrade(v: unknown): v is TradeRow {
  return (
    record(v) &&
    typeof v.id === "string" &&
    typeof v.time === "string" &&
    typeof v.timestamp === "number" &&
    Number.isFinite(v.timestamp) &&
    typeof v.coin === "string" &&
    typeof v.market === "string" &&
    (v.side === "buy" || v.side === "sell") &&
    [v.price, v.size, v.value].every((n) => typeof n === "number" && Number.isFinite(n)) &&
    typeof v.buyer === "string" &&
    typeof v.seller === "string" &&
    typeof v.hash === "string"
  );
}

async function loadRecorded(): Promise<TradeRow[]> {
  if (!values.input?.length)
    throw new Error("--input must name at least one public trade recording.");
  const selected = new Set<string>();
  if (values.coins !== undefined) {
    for (const name of values.coins.split(",").map((s) => s.trim())) selected.add(name);
  }
  const unique = new Map<string, TradeRow>();
  for (const file of values.input) {
    const lines = (await readFile(file, "utf8")).split("\n");
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]?.trim();
      if (!line) continue;
      let v: unknown;
      try {
        v = JSON.parse(line);
      } catch {
        throw new Error(file + ":" + (i + 1) + " is not valid JSON.");
      }
      if (!storedTrade(v)) {
        throw new Error(file + ":" + (i + 1) + " is not a public Hyperliquid trade record.");
      }
      if (!selected.size || selected.has(v.coin) || selected.has(v.market)) unique.set(v.id, v);
    }
  }
  return newestFirst([...unique.values()]);
}

function date(v: string): number {
  if (!/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2}))?$/.test(v)) {
    throw new Error("Use a date such as 2026-12-01 or a timestamp with Z or a UTC offset: " + v);
  }
  const day = v.slice(0, 10);
  const midnight = Date.parse(day + "T00:00:00Z");
  if (!Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0, 10) !== day) {
    throw new Error("Invalid date: " + v);
  }
  const n = Date.parse(v.length === 10 ? v + "T00:00:00Z" : v);
  if (!Number.isFinite(n)) throw new Error("Invalid date: " + v);
  return n;
}
interface Fill {
  coin: string;
  px: string;
  sz: string;
  side: "A" | "B";
  time: number;
  startPosition: string;
  dir: string;
  closedPnl: string;
  hash: string;
  oid: number;
  crossed: boolean;
  tid: number;
  liquidation?: unknown;
}
function fillId(f: Fill): string {
  return [f.time, f.coin, f.tid, f.oid, f.side].join(":");
}
function walletFill(f: Fill, user: string) {
  const price = number(f.px, "px");
  const size = number(f.sz, "sz");
  return {
    id: fillId(f),
    time: new Date(f.time).toISOString(),
    wallet: user,
    coin: f.coin,
    side: f.side === "B" ? "buy" : "sell",
    direction: f.dir,
    liquidity: f.crossed ? "taker" : "maker",
    price,
    size,
    value: price * size,
    startPosition: number(f.startPosition, "startPosition"),
    closedPnl: number(f.closedPnl, "closedPnl"),
    orderId: String(f.oid),
    liquidated: record(f.liquidation),
    hash: f.hash,
  };
}

async function history() {
  if (!wallet) throw new Error("history requires --wallet 0x...");
  const user = wallet;
  const end = values.to === undefined ? Date.now() : date(values.to);
  const hours = number(values.hours, "hours");
  if (hours <= 0 || hours > 8760)
    throw new Error("--hours must be greater than 0 and at most 8760.");
  const start = values.from === undefined ? end - Math.round(hours * 3_600_000) : date(values.from);
  if (start > end) throw new Error("--from must be before --to.");
  const markets = await resolveMarkets(false);
  const coins = new Set(markets.map((m) => m.coin));
  const fills = new Map<string, UserFill>();
  let cursor = start;
  let incomplete = false;
  for (let page = 0; page < 6; page++) {
    const batch = await client.getUserFillsByTime({
      user,
      startTime: cursor,
      endTime: end,
      aggregateByTime: false,
    });
    let added = 0;
    let last = cursor;
    for (const f of batch) {
      last = Math.max(last, f.time);
      if (f.time < start || f.time > end) continue;
      const id = fillId(f);
      if (!fills.has(id)) {
        fills.set(id, f);
        added++;
      }
    }
    if (batch.length < 2000) break;
    if (added === 0 || page === 5) {
      incomplete = true;
      break;
    }
    cursor = last;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  if (incomplete) {
    console.error(
      "Pagination stopped before the end of the requested range. Use a shorter date range.",
    );
    process.exitCode = 1;
  }
  return [...fills.values()]
    .filter((f) => !coins.size || coins.has(f.coin))
    .map((f) => walletFill(f, user))
    .filter((f) => f.value >= minValue && (selectedSide === undefined || f.side === selectedSide))
    .sort((a, b) => b.time.localeCompare(a.time));
}

async function counterparties() {
  const markets = await resolveMarkets(true);
  if (markets.length !== 1) throw new Error("counterparties requires one market in --coins.");
  const market = markets[0];
  if (!market) throw new Error("Select a market.");
  const trades = (await client.getRecentTrades({ coin: market.coin }))
    .map((t) => normalise(t, market))
    .filter(matches);
  const ranked = rankWallets(trades).slice(
    0,
    integer("limit", 1, 10, values.limit === "30" ? 5 : undefined),
  );
  const dex = market.coin.includes(":") ? market.coin.split(":")[0] : undefined;
  const rows = [];
  for (const w of ranked) {
    try {
      const account = await client.getPerpAccountSummary({
        user: w.wallet,
        ...(dex ? { dex } : {}),
      });
      const p = account.assetPositions.find((a) => a.position.coin === market.coin)?.position;
      rows.push({
        ...w,
        position: p ? number(p.szi, "szi") : 0,
        entryPrice: p?.entryPx == null ? null : number(p.entryPx, "entryPx"),
        liquidationPrice:
          p?.liquidationPx == null ? null : number(p.liquidationPx, "liquidationPx"),
        available: true,
      });
    } catch (e) {
      console.error(w.wallet + ": " + describe(e));
      process.exitCode = 1;
      rows.push({
        ...w,
        position: null,
        entryPrice: null,
        liquidationPrice: null,
        available: false,
      });
    }
  }
  return rows;
}

const html = `<!doctype html><html lang="en-GB"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Hyperliquid trades</title>
<style>body{font-family:system-ui,sans-serif;margin:2rem;color:#222}
section{overflow-x:auto}table{border-collapse:collapse;width:100%;margin-bottom:2rem}
td,th{padding:.4rem;text-align:right;border-bottom:1px solid #ddd}
td:first-child,th:first-child{text-align:left}</style></head><body>
<h1>Hyperliquid trades</h1><p id="status">Connecting</p>
<p><a href="/api/trades.csv">Download retained trades as CSV</a></p>
<section><h2>Markets</h2><table id="markets"></table></section>
<section><h2>Large trades</h2><table id="large"></table></section>
<section><h2>Most active wallets</h2><table id="wallets"></table></section>
<section><h2>Latest trades</h2><table id="trades"></table></section>
<script>
function show(id,rows,keys){
  const t=document.getElementById(id);
  t.replaceChildren();
  for(const values of [keys,...rows.map(r=>keys.map(k=>r[k]))]){
    const tr=document.createElement("tr");
    for(const v of values){
      const td=document.createElement("td");
      td.textContent=typeof v==="number"?v.toLocaleString("en-GB",{maximumFractionDigits:6}):String(v??"");
      tr.append(td);
    }
    t.append(tr);
  }
}
async function refresh(){
  try{
    const r=await fetch("/api/snapshot");
    if(!r.ok)throw new Error("Snapshot request failed");
    const s=await r.json();
    document.getElementById("status").textContent=s.environment+" | "+s.status+" | "+s.retained+" matching trades retained";
    const keys=["time","market","side","price","size","value","buyer","seller"];
    show("markets",s.markets,["market","trades","volume","value","buyValue","sellValue","deltaValue","vwap","lastPrice"]);
    show("large",s.large,keys);
    show("wallets",s.wallets,["market","wallet","trades","bought","sold","netSize","value"]);
    show("trades",s.trades,keys);
  }catch{
    document.getElementById("status").textContent="Dashboard connection lost";
  }
}
refresh();
setInterval(refresh,1000);
</script></body></html>`;

async function live(command: "stream" | "watch" | "serve") {
  const serve = command === "serve";
  const explicitSeconds = process.argv
    .slice(2)
    .some((a) => a === "--seconds" || a.startsWith("--seconds="));
  const seconds = integer(
    "seconds",
    serve ? 0 : 1,
    86400,
    serve && !explicitSeconds ? 0 : undefined,
  );
  const port = integer("port", 1, 65535);
  const markets = await resolveMarkets(command !== "watch");
  const byCoin = new Map(markets.map((m) => [m.coin, m]));
  if (command === "watch" && !wallet) throw new Error("watch requires --wallet 0x...");
  const initial = command === "watch" ? [] : (await recent()).trades;
  const initialExit = process.exitCode;
  if (values.out) {
    await mkdir(dirname(values.out), { recursive: true });
    await writeFile(values.out, "", { flag: "wx", mode: 0o600 });
  }
  const seen = new Set<string>();
  let trades: TradeRow[] = [];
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

  function remember(id: string): boolean {
    if (seen.has(id)) return false;
    seen.add(id);
    if (seen.size > MAX_MEMORY * 2) {
      const first = seen.values().next();
      if (!first.done) seen.delete(first.value);
    }
    return true;
  }
  function retain(t: TradeRow) {
    trades.push(t);
    if (trades.length > MAX_MEMORY) trades = trades.slice(-MAX_MEMORY);
  }
  function save(v: object) {
    const file = values.out;
    if (file) writes = writes.then(() => appendFile(file, JSON.stringify(v) + "\n"));
  }
  for (const t of initial) {
    remember(t.id);
    if (matches(t)) {
      retain(t);
      save(t);
    }
  }
  function snapshot() {
    const ordered = newestFirst(trades);
    return {
      environment: testnet ? "testnet" : "mainnet",
      status,
      retained: trades.length,
      markets: summarise(trades, markets),
      large: ordered.filter((t) => t.value >= large).slice(0, 20),
      wallets: rankWallets(trades).slice(0, 20),
      trades: ordered.slice(0, 50),
    };
  }

  await new Promise<void>((resolve, reject) => {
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
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(html);
      else if (path === "/api/snapshot") {
        res
          .writeHead(200, {
            "Content-Type": "application/json",
            "Cache-Control": "no-store",
          })
          .end(JSON.stringify(snapshot()));
      } else if (path === "/api/trades.csv") {
        res
          .writeHead(200, {
            "Content-Type": "text/csv; charset=utf-8",
            "Content-Disposition": 'attachment; filename="hyperliquid-trades.csv"',
          })
          .end(csv(newestFirst(trades)) + "\n");
      } else res.writeHead(404).end();
    });
    const timer = seconds > 0 ? setTimeout(() => finish(), seconds * 1000) : undefined;

    function stop() {
      finish();
    }
    function finish(error?: unknown) {
      if (finished) return;
      finished = true;
      if (timer) clearTimeout(timer);
      process.removeListener("SIGINT", stop);
      process.removeListener("SIGTERM", stop);
      ws.closeAll();
      if (server.listening) {
        server.close();
        server.closeAllConnections();
      }
      writes.then(() => (error === undefined ? resolve() : reject(error)), reject);
    }
    function fail(error: unknown) {
      finish(error ?? new Error("Hyperliquid WebSocket failed."));
    }
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    ws.on("message", (message: unknown) => {
      if (finished) return;
      try {
        if (!record(message)) return;
        if (message.channel === "error")
          throw new Error("Hyperliquid rejected a WebSocket subscription.");
        if (command !== "watch" && message.channel === "trades" && Array.isArray(message.data)) {
          status = "live";
          for (const t of message.data) {
            if (!isTrade(t)) throw new Error("Invalid Hyperliquid trade message.");
            const m = byCoin.get(t.coin);
            if (!m) continue;
            const row = normalise(t, m);
            if (!remember(row.id) || !matches(row)) continue;
            retain(row);
            save(row);
            if (!serve) console.log(JSON.stringify({ ...row, large: row.value >= large }));
          }
        } else if (
          command === "watch" &&
          wallet &&
          message.channel === "userFills" &&
          record(message.data)
        ) {
          const data = message.data;
          if (typeof data.user !== "string" || data.user.toLowerCase() !== wallet) return;
          if (!Array.isArray(data.fills)) throw new Error("Invalid Hyperliquid fills message.");
          status = "live";
          for (const f of data.fills) {
            if (
              !record(f) ||
              typeof f.coin !== "string" ||
              typeof f.dir !== "string" ||
              (f.side !== "A" && f.side !== "B")
            ) {
              throw new Error("Invalid Hyperliquid fill.");
            }
            if (byCoin.size && !byCoin.has(f.coin)) continue;
            const row = walletFill(
              {
                coin: f.coin,
                px: String(f.px),
                sz: String(f.sz),
                side: f.side,
                time: number(f.time, "time"),
                startPosition: String(f.startPosition),
                dir: f.dir,
                closedPnl: String(f.closedPnl),
                hash: String(f.hash),
                oid: number(f.oid, "oid"),
                crossed: f.crossed === true,
                tid: number(f.tid, "tid"),
                ...(record(f.liquidation) ? { liquidation: f.liquidation } : {}),
              },
              wallet,
            );
            if (row.value < minValue || (selectedSide !== undefined && row.side !== selectedSide))
              continue;
            if (!remember(row.id)) continue;
            save(row);
            console.log(JSON.stringify(row));
          }
        }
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
    const subscriptions: WebsocketSubscription[] =
      command === "watch" && wallet
        ? [{ type: "userFills", user: wallet }]
        : markets.map((m) => ({ type: "trades", coin: m.coin }));
    try {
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
  if (initialExit) process.exitCode = initialExit;
}

function report(rows: TradeRow[], markets: readonly Market[] = []) {
  const filtered = rows.filter(matches);
  const limit = integer("limit", 1, 100000);
  switch (values.report) {
    case "markets":
      return summarise(filtered, markets).slice(0, limit);
    case "wallets":
      return rankWallets(filtered).slice(0, limit);
    case "levels":
      return priceLevels(filtered).slice(0, limit);
    case "trades":
      return newestFirst(filtered).slice(0, limit);
    default:
      throw new Error("--report must be markets, wallets, levels or trades.");
  }
}

async function main() {
  const command = positionals[0] ?? "help";
  if (values.help || command === "help") {
    console.log(
      [
        "Usage: node hyperliquid-trades-api.mts <command> [options]",
        "Commands: recent, summary, wallets, levels, counterparties, history, stream, watch, serve, analyse",
        "Options: --coins, --wallet, --side, --min-value, --large, --limit, --format, --out,",
        "         --input, --report, --from, --to, --hours, --bucket, --seconds, --port, --testnet",
      ].join("\n"),
    );
    return;
  }
  if (positionals.length > 1) throw new Error("Supply only one command.");
  if (command === "stream" || command === "watch" || command === "serve") return live(command);
  if (command === "history") return output(await history());
  if (command === "counterparties") return output(await counterparties());
  if (command === "analyse") return output(report(await loadRecorded()));
  if (!["recent", "summary", "wallets", "levels"].includes(command)) {
    throw new Error("Unknown command " + command + ". Use --help to list commands.");
  }
  const { markets, trades } = await recent();
  if (command === "recent")
    return output(trades.filter(matches).slice(0, integer("limit", 1, 100000)));
  const reports: Record<string, string> = {
    summary: "markets",
    wallets: "wallets",
    levels: "levels",
  };
  values.report = reports[command] ?? "markets";
  return output(report(trades, markets));
}

main()
  .then(() => process.exit(process.exitCode ?? 0))
  .catch((e: unknown) => {
    console.error("Hyperliquid: " + describe(e));
    process.exit(1);
  });
