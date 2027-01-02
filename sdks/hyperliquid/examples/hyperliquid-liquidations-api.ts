import { open, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
  RestClient,
  WebsocketClient,
  type Trade,
  type WebsocketSubscription,
} from "@siebly/hyperliquid-api";

type Row = Record<string, string | number | boolean | null>;
interface Position {
  wallet: string;
  coin: string;
  side: "long" | "short";
  size: number;
  entryPrice: number | null;
  markPrice: number;
  liquidationPrice: number | null;
  distancePercent: number | null;
  positionValue: number;
  leverage: number;
  marginMode: "cross" | "isolated";
}
interface Snapshot {
  collectedAt: string;
  network: "mainnet" | "testnet";
  coin: string;
  markPrice: number;
  marketOpenInterest: number;
  sampledWallets: number;
  walletsRead: number;
  failures: { wallet: string; error: string }[];
  positions: Position[];
}

const usage = `Usage: node hyperliquid-liquidations-api.mts <map|positions|history|watch|serve> [options]
  --coin BTC              Perpetual market or HIP-3 market, such as xyz:TSLA
  --wallets 0x...,0x...   Read these public wallet addresses
  --sample 30             Number of wallets to read from recent trades (1 to 100)
  --collect 0             Seconds to collect additional wallets from live trades
  --bucket 1              Map bucket width as a percentage of the mark price
  --within 100            Only include positions within this percentage of liquidation
  --days 30               History range in days
  --seconds 60            Duration of watch or serve in seconds
  --interval 30           Seconds between dashboard refreshes
  --port 8798             Local dashboard port
  --format json|csv|table Output format
  --out file.json         Save a snapshot or export to a new file
  --input file.json       Read a saved snapshot offline
  --testnet               Use Hyperliquid Testnet`;

const { values: v, positionals } = parseArgs({
  allowPositionals: true,
  strict: true,
  options: {
    coin: { type: "string", default: "BTC" },
    wallets: { type: "string" },
    sample: { type: "string", default: "30" },
    collect: { type: "string", default: "0" },
    bucket: { type: "string", default: "1" },
    within: { type: "string", default: "100" },
    days: { type: "string", default: "30" },
    seconds: { type: "string", default: "60" },
    interval: { type: "string", default: "30" },
    port: { type: "string", default: "8798" },
    format: { type: "string", default: "json" },
    out: { type: "string" },
    input: { type: "string" },
    testnet: { type: "boolean", default: false },
    help: { type: "boolean", default: false },
  },
});

const testnet = v.testnet ?? false;
const logger = {
  trace() {},
  info() {},
  error(...args: unknown[]) {
    console.error(...args);
  },
};
const client = new RestClient({ testnet }, { timeout: 10_000 });

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}
function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
function numeric(x: unknown, name: string): number {
  const n =
    typeof x === "number"
      ? x
      : typeof x === "string" && x.trim() !== ""
        ? Number(x)
        : NaN;
  if (!Number.isFinite(n)) throw new Error("Invalid numeric value for " + name);
  return n;
}
function option(
  name: keyof typeof v,
  min: number,
  max: number,
  whole = false,
): number {
  const value = v[name];
  if (typeof value !== "string") throw new Error("Missing --" + name);
  const n = numeric(value, "--" + name);
  if (n < min || n > max || (whole && !Number.isInteger(n))) {
    throw new Error(
      "--" +
        name +
        " must be " +
        (whole ? "an integer " : "") +
        "from " +
        min +
        " to " +
        max,
    );
  }
  return n;
}
function wallets(): string[] | undefined {
  if (v.wallets === undefined) return undefined;
  const result = [
    ...new Set(v.wallets.split(",").map((w) => w.trim().toLowerCase())),
  ];
  if (result.some((w) => !/^0x[0-9a-f]{40}$/.test(w))) {
    throw new Error(
      "--wallets must contain public 0x addresses of 40 hexadecimal characters",
    );
  }
  if (result.length > 100) throw new Error("Select at most 100 wallets");
  return result;
}

async function market(): Promise<{ coin: string; dex: string }> {
  const asset = await client.resolveAsset(v.coin ?? "BTC");
  if (asset.kind !== "perp" && asset.kind !== "hip3") {
    throw new Error("--coin must be a perpetual or HIP-3 market");
  }
  const coin = asset.canonicalName;
  return { coin, dex: coin.includes(":") ? coin.split(":")[0] ?? "" : "" };
}

function waitFor(
  seconds: number,
  setup: (stop: (error?: Error) => void) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let finished = false;
    const onSignal = () => stop();
    const timer = setTimeout(onSignal, seconds * 1000);
    function stop(error?: Error) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      process.off("SIGINT", onSignal);
      process.off("SIGTERM", onSignal);
      if (error) reject(error);
      else resolve();
    }
    process.on("SIGINT", onSignal);
    process.on("SIGTERM", onSignal);
    try {
      setup(stop);
    } catch (e) {
      stop(e instanceof Error ? e : new Error(String(e)));
    }
  });
}

async function collectWallets(coin: string, limit: number): Promise<string[]> {
  const trades = new Map<string, Trade>();
  const add = (trade: Trade) => {
    if (trade.coin !== coin) return;
    trades.set(trade.time + ":" + trade.tid, trade);
  };
  for (const trade of await client.getRecentTrades({ coin })) add(trade);
  const collect = option("collect", 0, 300);
  if (collect > 0) {
    const ws = new WebsocketClient({ testnet }, logger);
    try {
      await waitFor(collect, (stop) => {
        ws.on("exception", (e: unknown) => {
          stop(
            e instanceof Error ? e : new Error("Hyperliquid WebSocket error"),
          );
        });
        ws.on("message", (event) => {
          if (event.channel === "trades") {
            for (const trade of event.data) add(trade);
          }
        });
        ws.subscribe({ type: "trades", coin }).catch((e: unknown) =>
          stop(e instanceof Error ? e : new Error(String(e))),
        );
      });
    } finally {
      ws.closeAll();
    }
  }
  const volume = new Map<string, number>();
  for (const trade of trades.values()) {
    const value =
      numeric(trade.px, "trade price") * numeric(trade.sz, "trade size");
    for (const user of new Set(trade.users)) {
      const wallet = user.toLowerCase();
      volume.set(wallet, (volume.get(wallet) ?? 0) + value);
    }
  }
  return [...volume.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([wallet]) => wallet);
}

let dashboardWallets: string[] = [];

async function snapshot(fixed?: string[]): Promise<Snapshot> {
  const { coin, dex } = await market();
  const selected =
    fixed ??
    wallets() ??
    (await collectWallets(coin, option("sample", 1, 100, true)));
  dashboardWallets = selected;
  const [meta, contexts] = await client.getPerpAssetContexts(
    dex ? { dex } : {},
  );
  const index = meta.universe.findIndex((asset) => asset.name === coin);
  const context = index < 0 ? undefined : contexts[index];
  if (!context) throw new Error("No market data for " + coin);
  const markPrice = numeric(context.markPx, "mark price");
  if (markPrice <= 0) throw new Error("Invalid mark price for " + coin);
  const positions: Position[] = [];
  const failures: Snapshot["failures"] = [];
  let cursor = 0;
  let walletsRead = 0;
  async function worker(): Promise<void> {
    while (cursor < selected.length) {
      const wallet = selected[cursor++];
      if (wallet === undefined) return;
      try {
        const account = await client.getPerpAccountSummary({
          user: wallet,
          ...(dex ? { dex } : {}),
        });
        for (const { position: p } of account.assetPositions) {
          if (p.coin !== coin) continue;
          const size = numeric(p.szi, "position size");
          if (size === 0) continue;
          const liquidationPrice =
            p.liquidationPx === null
              ? null
              : numeric(p.liquidationPx, "liquidation price");
          positions.push({
            wallet,
            coin,
            side: size > 0 ? "long" : "short",
            size: Math.abs(size),
            entryPrice:
              p.entryPx === null ? null : numeric(p.entryPx, "entry price"),
            markPrice,
            liquidationPrice,
            distancePercent:
              liquidationPrice === null
                ? null
                : (Math.abs(liquidationPrice - markPrice) / markPrice) * 100,
            positionValue: Math.abs(numeric(p.positionValue, "position value")),
            leverage: p.leverage.value,
            marginMode: p.leverage.type,
          });
        }
        walletsRead++;
      } catch (e) {
        failures.push({ wallet, error: errorText(e) });
      }
      await sleep(100);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(3, selected.length) }, worker),
  );
  if (selected.length > 0 && walletsRead === 0) {
    throw new Error(
      "Could not read any wallet: " + (failures[0]?.error ?? "unknown error"),
    );
  }
  positions.sort(
    (a, b) => (a.distancePercent ?? Infinity) - (b.distancePercent ?? Infinity),
  );
  return {
    collectedAt: new Date().toISOString(),
    network: testnet ? "testnet" : "mainnet",
    coin,
    markPrice,
    marketOpenInterest: numeric(context.openInterest, "open interest"),
    sampledWallets: selected.length,
    walletsRead,
    failures,
    positions,
  };
}

function isPosition(x: unknown): x is Position {
  if (!isRecord(x)) return false;
  const nullable = (n: unknown) =>
    n === null || (typeof n === "number" && Number.isFinite(n));
  return (
    typeof x.wallet === "string" &&
    typeof x.coin === "string" &&
    (x.side === "long" || x.side === "short") &&
    ["size", "markPrice", "positionValue", "leverage"].every(
      (k) => typeof x[k] === "number" && Number.isFinite(x[k]),
    ) &&
    nullable(x.entryPrice) &&
    nullable(x.liquidationPrice) &&
    nullable(x.distancePercent) &&
    (x.marginMode === "cross" || x.marginMode === "isolated")
  );
}
async function loadSnapshot(path: string): Promise<Snapshot> {
  const x: unknown = JSON.parse(await readFile(path, "utf8"));
  if (
    !isRecord(x) ||
    typeof x.collectedAt !== "string" ||
    (x.network !== "mainnet" && x.network !== "testnet") ||
    typeof x.coin !== "string" ||
    typeof x.markPrice !== "number" ||
    !(x.markPrice > 0) ||
    typeof x.marketOpenInterest !== "number" ||
    typeof x.sampledWallets !== "number" ||
    typeof x.walletsRead !== "number" ||
    !Array.isArray(x.failures) ||
    !Array.isArray(x.positions) ||
    !x.positions.every(isPosition)
  ) {
    throw new Error(
      "--input must be a snapshot saved by this program with --format json",
    );
  }
  const failures = x.failures.map((f: unknown) => {
    if (
      !isRecord(f) ||
      typeof f.wallet !== "string" ||
      typeof f.error !== "string"
    ) {
      throw new Error("Invalid failure entry in snapshot");
    }
    return { wallet: f.wallet, error: f.error };
  });
  return {
    collectedAt: x.collectedAt,
    network: x.network,
    coin: x.coin,
    markPrice: x.markPrice,
    marketOpenInterest: x.marketOpenInterest,
    sampledWallets: x.sampledWallets,
    walletsRead: x.walletsRead,
    failures,
    positions: x.positions,
  };
}

function filtered(s: Snapshot): Position[] {
  const within = option("within", 0, 10000);
  return s.positions.filter(
    (p) => p.distancePercent === null || p.distancePercent <= within,
  );
}
interface Level {
  from: number;
  to: number;
  longPositions: number;
  shortPositions: number;
  longValue: number;
  shortValue: number;
  totalValue: number;
}
function levels(s: Snapshot): Level[] {
  const width = (s.markPrice * option("bucket", 0.01, 100)) / 100;
  const buckets = new Map<number, Level>();
  for (const p of filtered(s)) {
    if (p.liquidationPrice === null) continue;
    const key = Math.floor(p.liquidationPrice / width);
    const level = buckets.get(key) ?? {
      from: key * width,
      to: (key + 1) * width,
      longPositions: 0,
      shortPositions: 0,
      longValue: 0,
      shortValue: 0,
      totalValue: 0,
    };
    if (p.side === "long") {
      level.longPositions++;
      level.longValue += p.positionValue;
    } else {
      level.shortPositions++;
      level.shortValue += p.positionValue;
    }
    level.totalValue += p.positionValue;
    buckets.set(key, level);
  }
  return [...buckets.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([, level]) => level);
}

async function history(): Promise<Row[]> {
  const selected = wallets();
  if (!selected) throw new Error("history requires --wallets");
  const endTime = Date.now();
  const days = option("days", 1, 365);
  const rows: Row[] = [];
  for (const wallet of selected) {
    let startTime = endTime - days * 86_400_000;
    const seen = new Set<string>();
    for (let page = 0; page < 100; page++) {
      const entries = await client.getUserNonFundingLedgerUpdates({
        user: wallet,
        startTime,
        endTime,
      });
      let latest = startTime;
      const counts = new Map<string, number>();
      for (const entry of entries) {
        latest = Math.max(latest, entry.time);
        const encoded = JSON.stringify(entry);
        const occurrence = (counts.get(encoded) ?? 0) + 1;
        counts.set(encoded, occurrence);
        const key = occurrence + ":" + encoded;
        if (seen.has(key)) continue;
        seen.add(key);
        const delta = entry.delta;
        if (delta.type !== "liquidation") continue;
        for (const p of delta.liquidatedPositions) {
          if (v.coin !== undefined && explicitCoin && p.coin !== explicitCoin)
            continue;
          const size = numeric(p.szi, "liquidated position size");
          rows.push({
            time: new Date(entry.time).toISOString(),
            wallet,
            coin: p.coin,
            side: size > 0 ? "long" : size < 0 ? "short" : "unknown",
            size: Math.abs(size),
            leverageType: delta.leverageType,
            eventPositionValue:
              delta.liquidatedNtlPos === undefined
                ? null
                : numeric(delta.liquidatedNtlPos, "liquidated value"),
            hash: entry.hash,
          });
        }
      }
      if (entries.length < 2000) break;
      if (page === 99 || latest <= startTime) {
        throw new Error(
          "Could not finish liquidation history for " +
            wallet +
            ". Reduce --days.",
        );
      }
      startTime = latest;
    }
  }
  return rows.sort((a, b) => String(b.time).localeCompare(String(a.time)));
}

let explicitCoin: string | undefined;

function csv(rows: object[]): string {
  const records: Record<string, unknown>[] = rows.map((r) => ({ ...r }));
  const columns = [...new Set(records.flatMap((r) => Object.keys(r)))];
  if (columns.length === 0) return "";
  const escape = (x: unknown): string => {
    const text = x === null || x === undefined ? "" : String(x);
    return /[",\r\n]/.test(text)
      ? '"' + text.replaceAll('"', '""') + '"'
      : text;
  };
  return (
    [
      columns.map(escape).join(","),
      ...records.map((r) => columns.map((c) => escape(r[c])).join(",")),
    ].join("\n") + "\n"
  );
}

function render(rows: object[], snapshotData?: Snapshot): void {
  if (v.format === "table") console.table(rows);
  else if (v.format === "csv") process.stdout.write(csv(rows));
  else console.log(JSON.stringify(snapshotData ?? rows, null, 2));
}
async function emit(rows: object[], fullSnapshot?: object): Promise<void> {
  if (!v.out) {
    render(rows);
    return;
  }
  const content =
    v.format === "csv"
      ? csv(rows)
      : JSON.stringify(fullSnapshot ?? rows, null, 2) + "\n";
  await writeFile(v.out, content, { flag: "wx" });
  console.error("Saved " + v.out);
}

async function watch(): Promise<void> {
  const selected = wallets();
  if (!selected || selected.length !== 1) {
    throw new Error("watch requires exactly one address in --wallets");
  }
  const user = selected[0];
  if (!user) throw new Error("Missing wallet");
  const seconds = option("seconds", 1, 86400);
  const file = v.out ? await open(v.out, "wx") : undefined;
  const ws = new WebsocketClient({ testnet }, logger);
  let writes = Promise.resolve();
  let count = 0;
  try {
    await waitFor(seconds, (stop) => {
      const fail = (e: unknown) =>
        stop(e instanceof Error ? e : new Error(String(e)));
      const output = (type: string, data: unknown) => {
        const line =
          JSON.stringify({
            receivedAt: new Date().toISOString(),
            user,
            type,
            data,
          }) + "\n";
        process.stdout.write(line);
        count++;
        if (file) {
          writes = writes.then(() => file.writeFile(line));
          writes.catch(fail);
        }
      };
      ws.on("exception", fail);
      ws.on("reconnecting", () => console.error("WebSocket reconnecting"));
      ws.on("message", (event) => {
        if (event.channel === "user") {
          const data: unknown = event.data;
          if (isRecord(data) && isRecord(data.liquidation)) {
            output("liquidation", data.liquidation);
          }
        }
      });
      const subscription: WebsocketSubscription = { type: "userEvents", user };
      ws.subscribe(subscription)
        .then(() =>
          console.error("Subscribed to liquidation events for " + user),
        )
        .catch(fail);
    });
    await writes;
    console.error("Recorded " + count + " liquidation events");
  } finally {
    ws.closeAll();
    await writes.catch(() => undefined);
    await file?.close();
  }
}

const page = `<!doctype html>
<html lang="en-GB"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Hyperliquid liquidation map</title>
<style>
body{font:15px system-ui;margin:2rem;color:#222}table{border-collapse:collapse;width:100%}
th,td{padding:.45rem;border-bottom:1px solid #ddd;text-align:right;font-variant-numeric:tabular-nums}
.long{background:#d9534f}.short{background:#3478c8}.bar{height:12px;min-width:1px}
</style>
<h1>Hyperliquid liquidation map</h1><p id="summary"></p><p id="error"></p>
<p>Red: long positions. Blue: short positions. The map covers only the sampled wallets.</p>
<p><a href="/api/levels?format=csv">Download liquidation levels as CSV</a></p>
<table><thead><tr><th>Price range</th><th>Long value</th><th>Short value</th><th>Distribution</th></tr></thead>
<tbody id="levels"></tbody></table>
<h2>Positions closest to liquidation</h2>
<table><thead><tr><th>Wallet</th><th>Side</th><th>Liquidation price</th><th>Distance %</th><th>Position value</th></tr></thead>
<tbody id="positions"></tbody></table>
<script>
const n=x=>x===null?"n/a":Number(x).toLocaleString("en-GB",{maximumFractionDigits:2});
function row(body,values){const tr=document.createElement("tr");for(const value of values){const td=document.createElement("td");td.textContent=value;tr.append(td)}body.append(tr);return tr}
async function load(){try{const r=await fetch("/api/snapshot");if(!r.ok)throw new Error(await r.text());const d=await r.json();
const s=d.snapshot;document.getElementById("summary").textContent=s.coin+" ("+s.network+"), mark price "+n(s.markPrice)+". Read "+s.walletsRead+" of "+s.sampledWallets+" wallets at "+new Date(s.collectedAt).toLocaleString("en-GB")+".";
document.getElementById("error").textContent=d.error||"";
const lb=document.getElementById("levels");lb.replaceChildren();const max=Math.max(1,...d.levels.map(l=>l.totalValue));
for(const l of d.levels){const tr=row(lb,[n(l.from)+" to "+n(l.to),n(l.longValue),n(l.shortValue)]);const td=document.createElement("td");
for(const [kind,value] of [["long",l.longValue],["short",l.shortValue]]){const b=document.createElement("div");b.className="bar "+kind;b.style.width=(value/max*100)+"%";td.append(b)}tr.append(td)}
const pb=document.getElementById("positions");pb.replaceChildren();for(const p of s.positions.slice(0,30))row(pb,[p.wallet,p.side,n(p.liquidationPrice),n(p.distancePercent),n(p.positionValue)]);
}catch(e){document.getElementById("error").textContent=String(e)}}
load();setInterval(load,5000);
</script></html>`;

async function serve(): Promise<void> {
  const port = option("port", 1, 65535, true);
  const interval = option("interval", 10, 3600);
  const seconds = option("seconds", 1, 86400);
  let current = await snapshot();
  const fixed = [...dashboardWallets];
  let lastError = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    res.setHeader("Cache-Control", "no-store");
    if (url.pathname === "/") {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(page);
    } else if (url.pathname === "/api/snapshot") {
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          snapshot: { ...current, positions: filtered(current) },
          levels: levels(current),
          error: lastError,
        }),
      );
    } else if (url.pathname === "/api/levels") {
      if (url.searchParams.get("format") === "csv") {
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.end(csv(levels(current)));
      } else {
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify(levels(current)));
      }
    } else {
      res.statusCode = 404;
      res.end("Not found");
    }
  });
  try {
    await waitFor(seconds, (stop) => {
      server.on("error", stop);
      server.listen(port, "127.0.0.1", () => {
        console.error("Dashboard: http://127.0.0.1:" + port);
      });
      const refresh = async () => {
        try {
          current = await snapshot(fixed);
          lastError = "";
        } catch (e) {
          lastError = errorText(e);
        }
        if (!closed) timer = setTimeout(() => void refresh(), interval * 1000);
      };
      timer = setTimeout(() => void refresh(), interval * 1000);
    });
  } finally {
    closed = true;
    clearTimeout(timer);
    server.closeAllConnections();
    server.close();
  }
}

async function main(): Promise<void> {
  const command = positionals[0];
  if (v.help || !command) {
    console.log(usage);
    return;
  }
  if (positionals.length > 1) throw new Error(usage);
  if (!["json", "csv", "table"].includes(v.format ?? "")) {
    throw new Error("--format must be json, csv or table");
  }
  option("bucket", 0.01, 100);
  option("within", 0, 10000);
  if (command === "watch") return watch();
  if (command === "serve") {
    if (v.input || v.out)
      throw new Error("serve does not support --input or --out");
    return serve();
  }
  if (command === "history") {
    if (v.input) throw new Error("history does not support --input");
    if (process.argv.some((a) => a === "--coin" || a.startsWith("--coin="))) {
      explicitCoin = (await market()).coin;
    }
    return emit(await history());
  }
  if (command !== "map" && command !== "positions") throw new Error(usage);
  const data = v.input ? await loadSnapshot(v.input) : await snapshot();
  console.error(
    data.coin +
      " mark " +
      data.markPrice +
      "; read " +
      data.walletsRead +
      " of " +
      data.sampledWallets +
      " wallets",
  );
  for (const f of data.failures) console.error(f.wallet + ": " + f.error);
  if (data.failures.length) process.exitCode = 1;
  return emit(command === "map" ? levels(data) : filtered(data), data);
}

main()
  .then(() => process.exit(process.exitCode ?? 0))
  .catch((e: unknown) => {
    console.error("Hyperliquid: " + errorText(e));
    process.exit(1);
  });
