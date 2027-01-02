import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import {
  RestClient, WebsocketClient,
  type PerpAssetContext, type PerpDex, type SpotMeta,
  type WebsocketSubscription,
} from "@siebly/hyperliquid-api";

interface Row {
  time: string; dex: string; coin: string; collateral: string;
  openInterest: number; markPrice: number; notionalOpenInterest: number;
  volume24h: number; volumeToOpenInterest: number | null;
  priceChange24hPercent: number | null; fundingRate: number;
  premium: number | null; maxLeverage: number; atOpenInterestCap: boolean;
}
interface StreamRow {
  coin: string; time: string; openInterest: number; markPrice: number;
  notionalOpenInterest: number; initialOpenInterest: number;
  changePercent: number | null; fundingRate: number;
}
function record(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function num(v: unknown, name: string): number {
  const n = typeof v === "number" ? v : typeof v === "string" && v !== "" ? Number(v) : NaN;
  if (!Number.isFinite(n)) throw new Error("Invalid numeric value for " + name + ".");
  return n;
}
function optional(v: string | null): number | null {
  if (v === null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
function change(current: number, previous: number): number | null {
  return previous === 0 ? null : (current - previous) / previous * 100;
}
function describe(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

const { values, positionals } = parseArgs({
  allowPositionals: true, strict: true,
  options: {
    dex: { type: "string", default: "main" },
    coins: { type: "string" },
    sort: { type: "string", default: "value" },
    limit: { type: "string", default: "20" },
    format: { type: "string", default: "json" },
    out: { type: "string" },
    input: { type: "string" },
    interval: { type: "string", default: "30" },
    count: { type: "string", default: "10" },
    threshold: { type: "string", default: "1" },
    seconds: { type: "string", default: "60" },
    port: { type: "string", default: "8795" },
    testnet: { type: "boolean", default: false },
    help: { type: "boolean", default: false },
  },
});
function integer(name: "limit" | "interval" | "count" | "seconds" | "port", min: number, max: number): number {
  const n = Number(values[name]);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error("--" + name + " must be an integer from " + min + " to " + max + ".");
  }
  return n;
}
const testnet = values.testnet ?? false;
const client = new RestClient({ testnet }, { timeout: 10_000 });
const tokens = new Map<number, string>();
const selectedCoins = values.coins
  ? [...new Set(values.coins.split(",").map((s) => s.trim()).filter(Boolean))]
  : [];

async function readDex(dex: string, info?: PerpDex): Promise<{ rows: Row[]; dexs: PerpDex | undefined }> {
  const params = dex ? { dex } : {};
  const [data, caps] = await Promise.all([
    client.getPerpAssetContexts(params),
    client.getPerpsAtOpenInterestCap(params),
  ]);
  const [meta, contexts] = data;
  const time = new Date().toISOString();
  const capped = new Set(caps);
  const rows: Row[] = [];
  meta.universe.forEach((asset, i) => {
    if (asset.isDelisted) return;
    const c: PerpAssetContext | undefined = contexts[i];
    if (!c) throw new Error("Missing market context for " + asset.name + ".");
    const oi = num(c.openInterest, "openInterest");
    const mark = num(c.markPx, "markPx");
    const notional = oi * mark;
    const volume = num(c.dayNtlVlm, "dayNtlVlm");
    rows.push({
      time, dex: dex || "main", coin: asset.name,
      collateral: tokens.get(meta.collateralToken) ?? String(meta.collateralToken),
      openInterest: oi, markPrice: mark, notionalOpenInterest: notional,
      volume24h: volume, volumeToOpenInterest: notional > 0 ? volume / notional : null,
      priceChange24hPercent: change(mark, num(c.prevDayPx, "prevDayPx")),
      fundingRate: num(c.funding, "funding"), premium: optional(c.premium),
      maxLeverage: asset.maxLeverage,
      atOpenInterestCap: capped.has(asset.name),
    });
  });
  return { rows, dexs: info };
}

async function readCurrent(dexSelection = values.dex ?? "main", filter = selectedCoins) {
  const discovered = await client.getPerpDexs();
  const available = new Map<string, PerpDex | undefined>([["", undefined]]);
  for (const d of discovered) if (d) available.set(d.name, d);
  let names: string[];
  if (dexSelection === "all") names = [...available.keys()];
  else {
    names = [...new Set(dexSelection.split(",").map((s) => {
      const name = s.trim();
      return name === "main" ? "" : name;
    }))];
    for (const name of names) {
      if (!available.has(name)) throw new Error("Unknown perpetual DEX: " + name + ".");
    }
  }
  if (tokens.size === 0) {
    const spot: SpotMeta = await client.getSpotMetadata();
    for (const t of spot.tokens) tokens.set(t.index, t.name);
  }
  const rows: Row[] = [];
  const errors: { dex: string; error: string }[] = [];
  // Read at most three DEXs at a time to limit request bursts.
  for (let i = 0; i < names.length; i += 3) {
    const batch = names.slice(i, i + 3);
    const results = await Promise.allSettled(batch.map((name) => readDex(name, available.get(name))));
    results.forEach((result, j) => {
      if (result.status === "fulfilled") rows.push(...result.value.rows);
      else errors.push({ dex: batch[j] || "main", error: describe(result.reason) });
    });
  }
  if (errors.length && dexSelection !== "all") {
    throw new Error(errors.map((e) => e.dex + ": " + e.error).join("; "));
  }
  if (errors.length && rows.length === 0) throw new Error("No perpetual DEX returned market data.");
  if (filter.length) {
    const byCoin = new Set(rows.map((r) => r.coin));
    for (const coin of filter) {
      if (!byCoin.has(coin)) throw new Error(coin + " is not an active market on the selected DEX.");
    }
  }
  return {
    rows: filter.length ? rows.filter((r) => filter.includes(r.coin)) : rows,
    errors,
  };
}

function csvCell(v: unknown): string {
  const text = v === null || v === undefined ? "" : String(v);
  const safe = typeof v === "string" && /^[=+@-]/.test(text) ? "'" + text : text;
  return /[",\r\n]/.test(safe) ? '"' + safe.replaceAll('"', '""') + '"' : safe;
}
function csv(rows: readonly object[]): string {
  const items: Record<string, unknown>[] = rows.map((r) => ({ ...r }));
  const keys = [...new Set(items.flatMap((r) => Object.keys(r)))];
  return [keys.join(","), ...items.map((r) => keys.map((k) => csvCell(r[k])).join(","))].join("\n");
}
async function output(data: readonly object[] | object) {
  const format = values.format ?? "json";
  if (!["json", "csv", "table"].includes(format)) throw new Error("--format must be json, csv or table.");
  if (format === "csv" && !Array.isArray(data)) throw new Error("CSV output is available for list commands.");
  if (format === "table" && Array.isArray(data) && !values.out) {
    console.table(data);
    return;
  }
  const text = (format === "csv" && Array.isArray(data) ? csv(data) : JSON.stringify(data, null, 2)) + "\n";
  if (values.out) {
    await mkdir(dirname(values.out), { recursive: true });
    await writeFile(values.out, text, { flag: "wx", mode: 0o600 });
    console.error("Saved " + values.out);
  } else process.stdout.write(text);
}
async function prepareRecording() {
  if (!values.out) return;
  await mkdir(dirname(values.out), { recursive: true });
  await writeFile(values.out, "", { flag: "wx", mode: 0o600 });
}

function sorted(rows: Row[]): Row[] {
  const sort = values.sort ?? "value";
  const list = [...rows];
  switch (sort) {
    case "value": return list.sort((a, b) => b.notionalOpenInterest - a.notionalOpenInterest);
    case "volume": return list.sort((a, b) => b.volume24h - a.volume24h);
    case "ratio": return list.sort((a, b) =>
      (b.volumeToOpenInterest ?? -Infinity) - (a.volumeToOpenInterest ?? -Infinity));
    case "funding": return list.sort((a, b) => Math.abs(b.fundingRate) - Math.abs(a.fundingRate));
    default: throw new Error("--sort must be value, volume, ratio or funding.");
  }
}
interface DexSummary {
  dex: string; collateral: string; markets: number;
  notionalOpenInterest: number; volume24h: number; cappedMarkets: number;
}
function summarise(rows: Row[]): DexSummary[] {
  const groups = new Map<string, DexSummary>();
  for (const r of rows) {
    const key = JSON.stringify([r.dex, r.collateral]);
    const g = groups.get(key) ?? {
      dex: r.dex, collateral: r.collateral, markets: 0,
      notionalOpenInterest: 0, volume24h: 0, cappedMarkets: 0,
    };
    g.markets++;
    g.notionalOpenInterest += r.notionalOpenInterest;
    g.volume24h += r.volume24h;
    if (r.atOpenInterestCap) g.cappedMarkets++;
    groups.set(key, g);
  }
  return [...groups.values()].sort((a, b) => b.notionalOpenInterest - a.notionalOpenInterest);
}
async function current() {
  const result = await readCurrent();
  for (const e of result.errors) console.error("Skipped " + e.dex + ": " + e.error);
  return result;
}

async function recordSnapshots() {
  const interval = integer("interval", 5, 86400);
  const count = integer("count", 1, 10000);
  const threshold = Number(values.threshold);
  if (!Number.isFinite(threshold) || threshold <= 0) throw new Error("--threshold must be greater than zero.");
  await prepareRecording();
  let stopped = false;
  let wake: (() => void) | undefined;
  const stop = () => { stopped = true; wake?.(); };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  const baseline = new Map<string, number>();
  try {
    for (let i = 0; i < count && !stopped; i++) {
      try {
        const { rows, errors } = await current();
        const snapshot = {
          time: new Date().toISOString(), environment: testnet ? "testnet" : "mainnet",
          rows: rows.map((r) => {
            const key = r.dex + "/" + r.coin;
            const before = baseline.get(key);
            const pct = before === undefined ? null : change(r.openInterest, before);
            const alert = pct !== null && Math.abs(pct) >= threshold;
            if (before === undefined || alert) baseline.set(key, r.openInterest);
            return { ...r, changeSinceAlertPercent: pct, alert };
          }),
          errors,
        };
        const line = JSON.stringify(snapshot);
        if (values.out) {
          await appendFile(values.out, line + "\n");
          console.log(JSON.stringify({
            time: snapshot.time, markets: rows.length,
            alerts: snapshot.rows.filter((r) => r.alert).map((r) => ({
              coin: r.coin, changePercent: r.changeSinceAlertPercent,
            })),
          }));
        } else console.log(line);
      } catch (e) {
        if (i === 0) throw e;
        console.error("Snapshot failed: " + describe(e));
      }
      if (i + 1 < count && !stopped) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => { wake = undefined; resolve(); }, interval * 1000);
          wake = () => { clearTimeout(timer); wake = undefined; resolve(); };
        });
      }
    }
  } finally {
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
  }
}

async function analyse() {
  if (!values.input) throw new Error("Supply --input with one or more comma-separated recording files.");
  const series = new Map<string, Row[]>();
  let environment: string | undefined;
  for (const file of values.input.split(",")) {
    const lines = (await readFile(file, "utf8")).split("\n");
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line?.trim()) continue;
      let parsed: unknown;
      try { parsed = JSON.parse(line); }
      catch { throw new Error(file + ":" + (i + 1) + " is not valid JSON."); }
      if (!record(parsed) || !Array.isArray(parsed.rows)) {
        throw new Error(file + ":" + (i + 1) + " is not a snapshot recording.");
      }
      if (parsed.environment !== "testnet" && parsed.environment !== "mainnet") {
        throw new Error(file + ":" + (i + 1) + " has no valid environment.");
      }
      if (environment && environment !== parsed.environment) {
        throw new Error("Do not combine mainnet and testnet recordings.");
      }
      environment = parsed.environment;
      for (const r of parsed.rows) {
        if (!record(r) || typeof r.dex !== "string" || typeof r.coin !== "string" ||
            typeof r.time !== "string" || typeof r.collateral !== "string") {
          throw new Error(file + ":" + (i + 1) + " contains an invalid market row.");
        }
        if (selectedCoins.length && !selectedCoins.includes(r.coin)) continue;
        const row: Row = {
          time: r.time, dex: r.dex, coin: r.coin, collateral: r.collateral,
          openInterest: num(r.openInterest, "openInterest"),
          markPrice: num(r.markPrice, "markPrice"),
          notionalOpenInterest: num(r.notionalOpenInterest, "notionalOpenInterest"),
          volume24h: num(r.volume24h, "volume24h"),
          volumeToOpenInterest: typeof r.volumeToOpenInterest === "number" ? r.volumeToOpenInterest : null,
          priceChange24hPercent: typeof r.priceChange24hPercent === "number" ? r.priceChange24hPercent : null,
          fundingRate: num(r.fundingRate, "fundingRate"),
          premium: typeof r.premium === "number" ? r.premium : null,
          maxLeverage: num(r.maxLeverage, "maxLeverage"),
          atOpenInterestCap: r.atOpenInterestCap === true,
        };
        const key = JSON.stringify([row.dex, row.coin]);
        const list = series.get(key) ?? [];
        list.push(row);
        series.set(key, list);
      }
    }
  }
  const result = [...series.values()].flatMap((list) => {
    const unique = [...new Map(list.map((r) => [r.time, r])).values()]
      .sort((a, b) => a.time.localeCompare(b.time));
    const first = unique[0], last = unique.at(-1);
    if (!first || !last) return [];
    let min = Infinity, max = -Infinity;
    for (const r of unique) {
      min = Math.min(min, r.openInterest);
      max = Math.max(max, r.openInterest);
    }
    return [{
      dex: first.dex, coin: first.coin, samples: unique.length,
      start: first.time, end: last.time,
      initialOpenInterest: first.openInterest, finalOpenInterest: last.openInterest,
      minOpenInterest: min, maxOpenInterest: max,
      openInterestChangePercent: change(last.openInterest, first.openInterest),
      priceChangePercent: change(last.markPrice, first.markPrice),
      notionalChange: last.notionalOpenInterest - first.notionalOpenInterest,
      movement: movement(
        last.openInterest - first.openInterest,
        last.markPrice - first.markPrice,
      ),
    }];
  });
  result.sort((a, b) =>
    Math.abs(b.openInterestChangePercent ?? 0) - Math.abs(a.openInterestChangePercent ?? 0));
  await output(result.slice(0, integer("limit", 1, 10000)));
}
function movement(oi: number, price: number): string {
  const o = oi > 0 ? "open interest up" : oi < 0 ? "open interest down" : "open interest unchanged";
  const p = price > 0 ? "price up" : price < 0 ? "price down" : "price unchanged";
  return o + ", " + p;
}

function makeStreamRow(coin: string, c: Record<string, unknown>, previous?: StreamRow): StreamRow {
  const oi = num(c.openInterest, "openInterest");
  const mark = num(c.markPx, "markPx");
  const initial = previous?.initialOpenInterest ?? oi;
  return {
    coin, time: new Date().toISOString(), openInterest: oi, markPrice: mark,
    notionalOpenInterest: oi * mark, initialOpenInterest: initial,
    changePercent: change(oi, initial), fundingRate: num(c.funding, "funding"),
  };
}

const html = [
  '<!doctype html><html lang="en-GB"><head><meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width,initial-scale=1">',
  '<title>Hyperliquid open interest</title>',
  '<style>body{font-family:system-ui,sans-serif;margin:2rem;color:#222}',
  'table{border-collapse:collapse;width:100%;margin-bottom:2rem}',
  'td,th{padding:.4rem;text-align:right;border-bottom:1px solid #ddd}',
  'td:first-child,th:first-child{text-align:left}</style></head><body>',
  '<h1>Hyperliquid open interest</h1><p id="status">Connecting</p>',
  '<h2>Live markets</h2><table id="live"></table>',
  '<h2>Perpetual DEXs</h2><table id="dexs"></table>',
  '<h2>Markets ranked by open interest value</h2><table id="markets"></table>',
  '<script>',
  'function table(id,rows,keys){const t=document.getElementById(id);t.replaceChildren();',
  'for(const values of [keys,...rows.map(r=>keys.map(k=>r[k]))]){',
  'const tr=document.createElement("tr");for(const v of values){',
  'const td=document.createElement("td");td.textContent=typeof v==="number"?v.toLocaleString("en-GB",{maximumFractionDigits:3}):String(v??"");',
  'tr.append(td);}t.append(tr);}}',
  'async function refresh(){try{const r=await fetch("/api/snapshot");const s=await r.json();',
  'document.getElementById("status").textContent=s.environment+" | "+s.status+" | REST snapshot "+s.time;',
  'table("live",s.live,["coin","openInterest","markPrice","notionalOpenInterest","changePercent","time"]);',
  'table("dexs",s.dexs,["dex","collateral","markets","notionalOpenInterest","volume24h","cappedMarkets"]);',
  'table("markets",s.markets,["coin","dex","openInterest","notionalOpenInterest","volume24h","atOpenInterestCap"]);',
  '}catch(e){document.getElementById("status").textContent="Dashboard connection lost";}}',
  'refresh();setInterval(refresh,1000);',
  '<\/script></body></html>',
].join("\n");

async function stream(serve: boolean) {
  const coins = selectedCoins.length ? selectedCoins : ["BTC", "ETH", "SOL"];
  if (coins.length > 20) throw new Error("Stream at most 20 coins.");
  const seconds = integer("seconds", serve ? 0 : 1, 86400);
  const port = integer("port", 1, 65535);
  const dexNames = new Set<string>();
  for (const coin of coins) {
    const parts = coin.split(":");
    if (parts.length > 2 || parts.some((p) => !p)) throw new Error("Invalid coin: " + coin);
    dexNames.add(parts.length === 2 ? parts[0] ?? "main" : "main");
  }
  const selection = serve && values.dex !== undefined && explicitDex
    ? values.dex : [...dexNames].join(",");
  let initial = await readForStream(selection);
  const known = new Set(initial.rows.map((r) => r.coin));
  for (const coin of coins) {
    if (!known.has(coin)) throw new Error(coin + " is not an active market on the selected DEX.");
  }
  await prepareRecording();
  const limit = integer("limit", 1, 10000);
  const live = new Map<string, StreamRow>();
  const ws = new WebsocketClient({ testnet });
  let status = "connecting";
  let restTime = new Date().toISOString();
  let writes = Promise.resolve();

  function snapshot() {
    const top = [...initial.rows].sort((a, b) => b.notionalOpenInterest - a.notionalOpenInterest);
    return {
      environment: testnet ? "testnet" : "mainnet", status, time: restTime,
      live: [...live.values()], dexs: summarise(initial.rows),
      markets: top.slice(0, limit), errors: initial.errors,
    };
  }

  await new Promise<void>((resolve, reject) => {
    let finished = false;
    const server = createServer((req, res) => {
      const host = req.headers.host;
      if (host !== "127.0.0.1:" + port && host !== "localhost:" + port) {
        res.writeHead(403).end(); return;
      }
      if (req.method !== "GET") { res.writeHead(405).end(); return; }
      const path = (req.url ?? "/").split("?")[0];
      if (path === "/") res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(html);
      else if (path === "/api/snapshot") {
        res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" })
          .end(JSON.stringify(snapshot()));
      } else if (path === "/api/markets.csv") {
        res.writeHead(200, { "Content-Type": "text/csv; charset=utf-8" })
          .end(csv(initial.rows) + "\n");
      } else res.writeHead(404).end();
    });
    let refreshing = false;
    const report = setInterval(() => {
      if (!serve) {
        for (const r of live.values()) console.log(JSON.stringify(r));
      }
    }, 2000);
    const refresh = serve ? setInterval(() => {
      if (refreshing) return;
      refreshing = true;
      readForStream(selection).then((data) => {
        if (!finished) { initial = data; restTime = new Date().toISOString(); }
      }).catch((e: unknown) => console.error("Dashboard refresh failed: " + describe(e)))
        .finally(() => { refreshing = false; });
    }, 30000) : undefined;
    const timer = seconds > 0 ? setTimeout(() => finish(), seconds * 1000) : undefined;

    function stop() { finish(); }
    function finish(error?: unknown) {
      if (finished) return;
      finished = true;
      clearInterval(report);
      if (refresh) clearInterval(refresh);
      if (timer) clearTimeout(timer);
      process.removeListener("SIGINT", stop);
      process.removeListener("SIGTERM", stop);
      ws.closeAll();
      if (server.listening) { server.close(); server.closeAllConnections(); }
      writes.then(() => {
        if (error !== undefined) reject(error);
        else resolve();
      }, reject);
    }
    function fail(error: unknown) { finish(error ?? new Error("WebSocket failed.")); }
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    ws.on("message", (message: unknown) => {
      if (finished || !record(message)) return;
      if (message.channel === "error") { fail(new Error("Hyperliquid rejected a WebSocket subscription.")); return; }
      if (message.channel !== "activeAssetCtx" || !record(message.data)) return;
      const d = message.data;
      if (typeof d.coin !== "string" || !coins.includes(d.coin) || !record(d.ctx)) return;
      try {
        const row = makeStreamRow(d.coin, d.ctx, live.get(d.coin));
        live.set(d.coin, row);
        status = "live";
        const file = values.out;
        if (file) writes = writes.then(() => appendFile(file, JSON.stringify(row) + "\n"));
        writes.catch(fail);
      } catch (e) { fail(e); }
    });
    ws.on("reconnecting", () => { status = "reconnecting"; });
    ws.on("reconnected", () => { status = "waiting for updates"; });
    ws.on("exception", fail);
    const subscriptions: WebsocketSubscription[] = coins.map((coin) => ({
      type: "activeAssetCtx", coin,
    }));
    try {
      if (serve) {
        server.on("error", fail);
        server.listen(port, "127.0.0.1", () => {
          console.error("Dashboard: http://127.0.0.1:" + port);
        });
      }
      ws.subscribe(subscriptions).catch(fail);
    } catch (e) { fail(e); }
  });
}
const explicitDex = process.argv.some((a) => a === "--dex" || a.startsWith("--dex="));
async function readForStream(selection: string) {
  return readCurrent(selection, []);
}

async function main() {
  const command = positionals[0] ?? "help";
  if (values.help || command === "help") {
    console.log([
      "Usage: node hyperliquid-open-interest-api.mts <command> [options]",
      "Commands: current, dexs, caps, record, analyse, stream, serve",
      "Options: --dex, --coins, --sort, --limit, --format, --out, --input,",
      "         --interval, --count, --threshold, --seconds, --port, --testnet",
    ].join("\n"));
    return;
  }
  if (positionals.length > 1) throw new Error("Supply only one command.");
  switch (command) {
    case "current": {
      const { rows } = await current();
      await output(sorted(rows).slice(0, integer("limit", 1, 10000)));
      return;
    }
    case "caps": {
      const { rows } = await current();
      await output(sorted(rows.filter((r) => r.atOpenInterestCap)).slice(0, integer("limit", 1, 10000)));
      return;
    }
    case "dexs": {
      const { rows } = await current();
      await output(summarise(rows));
      return;
    }
    case "record": return recordSnapshots();
    case "analyse": return analyse();
    case "stream": return stream(false);
    case "serve": return stream(true);
    default: throw new Error("Unknown command " + command + ". Use --help to list commands.");
  }
}
main().then(() => process.exit(process.exitCode ?? 0)).catch((e: unknown) => {
  console.error("Hyperliquid: " + describe(e));
  process.exit(1);
});
