import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { createHmac, randomUUID } from "node:crypto";
import { dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
  DefaultLogger,
  RestClient,
  WebsocketClient,
  type OrderWireInput,
  type PerpAccountSummaryResponse,
  type UserFill,
} from "@siebly/hyperliquid-api";

interface FillEvent {
  id: string;
  wallet: string;
  label: string;
  time: string;
  coin: string;
  market: "perpetual" | "spot";
  side: "buy" | "sell";
  action: string;
  price: number;
  size: number;
  notional: number;
  orderId: number;
  hash: string;
  source: "snapshot" | "stream" | "rest";
}

function address(value: string | undefined, name: string): string {
  if (!value || !/^0x[a-fA-F0-9]{40}$/.test(value))
    throw new Error("Set --" + name + " to a public 0x wallet address.");
  return value.toLowerCase();
}
function number(value: string | undefined, name: string, fallback: number, min = 0): number {
  const n = value === undefined ? fallback : Number(value);
  if ((value !== undefined && value.trim() === "") || !Number.isFinite(n) || n < min)
    throw new Error("Invalid --" + name + ".");
  return n;
}
function finite(value: string, name: string): number {
  const n = Number(value);
  if (value.trim() === "" || !Number.isFinite(n)) throw new Error("Invalid " + name + " returned by Hyperliquid.");
  return n;
}
function list(value: string | undefined): string[] {
  return value === undefined ? [] : value.split(",").map((s) => s.trim()).filter(Boolean);
}
function fixed(value: number): string {
  return Number(value.toFixed(10)).toString();
}

const { values: v, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    wallets: { type: "string" },
    leader: { type: "string" },
    follower: { type: "string" },
    coins: { type: "string" },
    "min-notional": { type: "string" },
    "max-notional": { type: "string" },
    ratio: { type: "string" },
    seconds: { type: "string" },
    interval: { type: "string" },
    dex: { type: "string", default: "" },
    out: { type: "string" },
    input: { type: "string" },
    "include-snapshot": { type: "boolean", default: false },
    webhook: { type: "boolean", default: false },
    testnet: { type: "boolean", default: false },
    help: { type: "boolean", default: false },
  },
});

const rest = new RestClient({ testnet: v.testnet }, { timeout: 15_000 });
const coins = new Set(list(v.coins).map((s) => s.toUpperCase()));
const minNotional = number(v["min-notional"], "min-notional", 0);

function matches(coin: string, mapped?: string): boolean {
  return coins.size === 0 || coins.has(coin.toUpperCase()) || (mapped !== undefined && coins.has(mapped.toUpperCase()));
}

function wallets(): Map<string, string> {
  const result = new Map<string, string>();
  for (const entry of list(v.wallets)) {
    const eq = entry.indexOf("=");
    const label = eq >= 0 ? entry.slice(0, eq) : "";
    const user = address(eq >= 0 ? entry.slice(eq + 1) : entry, "wallets");
    if (result.has(user)) throw new Error("Duplicate wallet: " + user);
    result.set(user, label || user.slice(0, 10));
  }
  if (result.size < 1 || result.size > 10) throw new Error("Pass between 1 and 10 addresses with --wallets.");
  return result;
}

async function spotMap(): Promise<Map<string, string>> {
  const meta = await rest.getSpotMetadata();
  const tokens = new Map(meta.tokens.map((t) => [t.index, t.name]));
  const result = new Map<string, string>();
  for (const p of meta.universe) {
    const base = tokens.get(p.tokens[0]);
    const quote = tokens.get(p.tokens[1]);
    if (base && quote) result.set(p.name, base + "/" + quote);
  }
  return result;
}

function event(fill: UserFill, wallet: string, label: string, spots: Map<string, string>, source: FillEvent["source"]): FillEvent {
  const pair = spots.get(fill.coin);
  const price = finite(fill.px, "fill price");
  const size = finite(fill.sz, "fill size");
  return {
    id: [wallet, fill.coin, fill.time, fill.tid, fill.oid].join(":"),
    wallet,
    label,
    time: new Date(fill.time).toISOString(),
    coin: pair ?? fill.coin,
    market: pair !== undefined ? "spot" : "perpetual",
    side: fill.side === "B" ? "buy" : "sell",
    action: fill.dir,
    price,
    size,
    notional: price * size,
    orderId: fill.oid,
    hash: fill.hash,
    source,
  };
}
function selected(e: FillEvent, rawCoin: string): boolean {
  return matches(rawCoin, e.coin) && e.notional >= minNotional;
}
async function save(file: string | undefined, value: unknown): Promise<void> {
  const text = JSON.stringify(value, null, 2) + "\n";
  if (file) {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, text);
  }
  process.stdout.write(text);
}
async function account(user: string): Promise<PerpAccountSummaryResponse> {
  return rest.getPerpAccountSummary({ user, ...(v.dex ? { dex: v.dex } : {}) });
}
function positions(state: PerpAccountSummaryResponse) {
  return state.assetPositions
    .map(({ position: p }) => ({
      coin: p.coin,
      size: finite(p.szi, "position size"),
      entryPrice: p.entryPx === null ? null : finite(p.entryPx, "entry price"),
      value: finite(p.positionValue, "position value"),
    }))
    .filter((p) => p.size !== 0);
}

async function snapshot(): Promise<void> {
  const users = wallets();
  const spots = await spotMap();
  const rows = await Promise.all(
    [...users].map(async ([user, label]) => {
      const [state, fills] = await Promise.all([
        account(user),
        rest.getUserFills({ user, aggregateByTime: false }),
      ]);
      const recent = fills
        .map((f) => ({ f, e: event(f, user, label, spots, "rest") }))
        .filter(({ f, e }) => selected(e, f.coin))
        .map(({ e }) => e)
        .sort((a, b) => b.time.localeCompare(a.time));
      return {
        wallet: user,
        label,
        accountValue: finite(state.marginSummary.accountValue, "account value"),
        positions: positions(state).filter((p) => matches(p.coin)),
        recentFills: recent.slice(0, 50),
      };
    }),
  );
  await save(v.out, { time: new Date().toISOString(), dex: v.dex || "default", wallets: rows });
}

async function watch(): Promise<void> {
  const users = wallets();
  const seconds = number(v.seconds, "seconds", 60, 1);
  const spots = await spotMap();
  let webhookUrl: URL | undefined;
  let secret: string | undefined;
  if (v.webhook) {
    webhookUrl = new URL(process.env.COPY_WEBHOOK_URL ?? "");
    const local = ["127.0.0.1", "localhost", "[::1]"].includes(webhookUrl.hostname);
    if (webhookUrl.protocol !== "https:" && !(local && webhookUrl.protocol === "http:"))
      throw new Error("COPY_WEBHOOK_URL must use HTTPS, except for localhost.");
    secret = process.env.COPY_WEBHOOK_SECRET;
    if (!secret) throw new Error("Set COPY_WEBHOOK_SECRET to sign webhook deliveries.");
  }

  const seen = new Set<string>();
  if (v.out) {
    await mkdir(dirname(v.out), { recursive: true });
    try {
      const old = await readFile(v.out, "utf8");
      for (const line of old.split("\n")) {
        if (!line.trim()) continue;
        const parsed: unknown = JSON.parse(line);
        if (isEvent(parsed)) seen.add(parsed.id);
        else throw new Error("Existing output file contains an unrecognised record.");
      }
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    }
  }

  const ws = new WebsocketClient({ testnet: v.testnet }, { ...DefaultLogger, info() {} });
  let queue = Promise.resolve();
  let emitted = 0;
  let failed = 0;
  let stopping = false;

  async function deliver(e: FillEvent): Promise<void> {
    if (!webhookUrl || !secret) return;
    const body = JSON.stringify(e);
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const timestamp = String(Date.now());
        const signature = createHmac("sha256", secret).update(timestamp + "." + body).digest("hex");
        const response = await fetch(webhookUrl, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-copy-event-id": e.id,
            "x-copy-timestamp": timestamp,
            "x-copy-signature": "sha256=" + signature,
          },
          body,
          redirect: "error",
          signal: AbortSignal.timeout(10_000),
        });
        if (!response.ok) throw new Error("Webhook returned HTTP " + response.status);
        await response.body?.cancel();
        return;
      } catch (error) {
        if (attempt === 3) throw error;
        await sleep(attempt * 1000);
      }
    }
  }

  ws.on("message", (message) => {
    if (stopping || message.channel !== "userFills") return;
    const user = message.data.user.toLowerCase();
    const label = users.get(user);
    if (label === undefined) return;
    const snapshotMessage = Boolean(message.data.isSnapshot);
    for (const fill of message.data.fills) {
      if (fill.coin.startsWith("#")) continue;
      const e = event(fill, user, label, spots, snapshotMessage ? "snapshot" : "stream");
      if (seen.has(e.id)) continue;
      seen.add(e.id);
      if (snapshotMessage && !v["include-snapshot"]) continue;
      if (!selected(e, fill.coin)) continue;
      queue = queue.then(async () => {
        if (v.out) await appendFile(v.out, JSON.stringify(e) + "\n");
        console.log(JSON.stringify(e));
        emitted++;
        try {
          await deliver(e);
        } catch (error) {
          failed++;
          console.error("Webhook delivery failed for " + e.id + ": " + (error instanceof Error ? error.message : String(error)));
        }
      }).catch((error: unknown) => {
        failed++;
        console.error(error instanceof Error ? error.message : String(error));
      });
    }
  });
  ws.on("exception", (error) => console.error("WebSocket exception:", error));
  ws.on("reconnected", () => console.error("WebSocket reconnected. Compare positions with the plan command to recover any changes missed while disconnected."));

  try {
    await ws.connect();
    await ws.subscribe([...users.keys()].map((user) => ({ type: "userFills" as const, user, aggregateByTime: false })));
    await new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        process.removeListener("SIGINT", finish);
        process.removeListener("SIGTERM", finish);
        resolve();
      };
      const timer = setTimeout(finish, seconds * 1000);
      process.once("SIGINT", finish);
      process.once("SIGTERM", finish);
    });
  } finally {
    stopping = true;
    ws.close();
    await queue;
  }
  console.error("Emitted " + emitted + " event(s); " + failed + " delivery or write error(s).");
  if (failed) process.exitCode = 1;
}

interface PlannedOrder {
  coin: string;
  side: "buy" | "sell";
  size: string;
  reduceOnly: boolean;
  referencePrice: number;
  notional: number;
  capped: boolean;
  order: OrderWireInput;
}
interface Skipped {
  coin: string;
  reason: string;
}

function floorSize(size: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.floor(size * factor + 1e-8) / factor;
}
function limitPrice(price: number, buy: boolean, decimals: number): string {
  const adjusted = price * (buy ? 1.005 : 0.995);
  const magnitude = Math.floor(Math.log10(adjusted));
  const places = Math.min(Math.max(0, 6 - decimals), Math.max(0, 4 - magnitude));
  const factor = 10 ** places;
  const n = buy ? Math.ceil(adjusted * factor - 1e-8) : Math.floor(adjusted * factor + 1e-8);
  return fixed(n / factor);
}

async function plan() {
  const leader = address(v.leader, "leader");
  const follower = address(v.follower, "follower");
  if (leader === follower) throw new Error("--leader and --follower must be different wallets.");
  const maxNotional = number(v["max-notional"], "max-notional", 100, 0.000001);
  const [a, b, meta, mids] = await Promise.all([
    account(leader),
    account(follower),
    rest.getPerpMetadata(v.dex ? { dex: v.dex } : undefined),
    rest.getAllMids(v.dex ? { dex: v.dex } : undefined),
  ]);
  const leaderValue = finite(a.marginSummary.accountValue, "leader account value");
  const followerValue = finite(b.marginSummary.accountValue, "follower account value");
  if (v.ratio === undefined && (leaderValue <= 0 || followerValue < 0))
    throw new Error("Cannot calculate a ratio from these account values. Set --ratio explicitly.");
  const ratio = number(v.ratio, "ratio", leaderValue > 0 ? followerValue / leaderValue : 0, 0);
  const leaderPositions = new Map(positions(a).map((p) => [p.coin, p.size]));
  const followerPositions = new Map(positions(b).map((p) => [p.coin, p.size]));
  const markets = new Map(meta.universe.map((m) => [m.name, m]));
  const orders: PlannedOrder[] = [];
  const skipped: Skipped[] = [];
  const deferred: string[] = [];

  for (const coin of new Set([...leaderPositions.keys(), ...followerPositions.keys()])) {
    if (!matches(coin)) continue;
    const market = markets.get(coin);
    const rawMid = mids[coin];
    if (!market || market.isDelisted || rawMid === undefined) {
      skipped.push({ coin, reason: "Market is unavailable or has no mid price." });
      continue;
    }
    const price = finite(rawMid, "mid price");
    if (price <= 0) {
      skipped.push({ coin, reason: "Market has no positive mid price." });
      continue;
    }
    const current = followerPositions.get(coin) ?? 0;
    const target = (leaderPositions.get(coin) ?? 0) * ratio;
    let delta = target - current;
    const reversing = current !== 0 && target !== 0 && Math.sign(current) !== Math.sign(target);
    if (reversing) {
      delta = -current;
      deferred.push(coin);
    }
    let size = floorSize(Math.abs(delta), market.szDecimals);
    if (size <= 0) {
      skipped.push({ coin, reason: "Difference is smaller than the market size increment." });
      continue;
    }
    let capped = false;
    if (size * price > maxNotional) {
      size = floorSize(maxNotional / price, market.szDecimals);
      capped = true;
    }
    if (size <= 0) {
      skipped.push({ coin, reason: "--max-notional is smaller than one size increment." });
      continue;
    }
    const reducing = current !== 0 && Math.sign(delta) !== Math.sign(current);
    if (!reducing && size * price < 10) {
      skipped.push({ coin, reason: "Opening or increasing order is below the 10 USDC minimum order value." });
      continue;
    }
    if (!reducing && size * price < minNotional) {
      skipped.push({ coin, reason: "Order is below --min-notional." });
      continue;
    }
    const buy = delta > 0;
    const resolved = await rest.resolveAsset(v.dex ? v.dex + ":" + coin.replace(v.dex + ":", "") : coin);
    const order: OrderWireInput = {
      a: resolved.assetId,
      b: buy,
      p: limitPrice(price, buy, market.szDecimals),
      s: fixed(size),
      r: reducing,
      c: "0x" + randomUUID().replace(/-/g, ""),
      t: { limit: { tif: "Ioc" } },
    };
    orders.push({
      coin,
      side: buy ? "buy" : "sell",
      size: fixed(size),
      reduceOnly: reducing,
      referencePrice: price,
      notional: size * price,
      capped,
      order,
    });
  }
  const result = {
    time: new Date().toISOString(),
    leader,
    follower,
    dex: v.dex || "default",
    ratio,
    previewOnly: true,
    orders,
    skipped,
    deferredReversals: deferred,
  };
  await save(v.out, result);
  return result;
}

function isEvent(value: unknown): value is FillEvent {
  if (value === null || typeof value !== "object") return false;
  const e = value as Record<string, unknown>;
  return typeof e.id === "string" && typeof e.wallet === "string" && typeof e.coin === "string" &&
    typeof e.notional === "number" && (e.side === "buy" || e.side === "sell") && typeof e.size === "number";
}

async function report(): Promise<void> {
  if (!v.input) throw new Error("Set --input to a JSONL file recorded by watch.");
  const text = await readFile(v.input, "utf8");
  const seen = new Set<string>();
  const groups = new Map<string, { wallet: string; label: string; coin: string; fills: number; buyNotional: number; sellNotional: number; netSize: number }>();
  for (const [index, line] of text.split("\n").entries()) {
    if (!line.trim()) continue;
    const parsed: unknown = JSON.parse(line);
    if (!isEvent(parsed)) throw new Error("Invalid event on line " + (index + 1) + ".");
    if (seen.has(parsed.id)) continue;
    seen.add(parsed.id);
    if (!matches(parsed.coin) || parsed.notional < minNotional) continue;
    const key = parsed.wallet + ":" + parsed.coin;
    const group = groups.get(key) ?? { wallet: parsed.wallet, label: parsed.label, coin: parsed.coin, fills: 0, buyNotional: 0, sellNotional: 0, netSize: 0 };
    group.fills++;
    if (parsed.side === "buy") {
      group.buyNotional += parsed.notional;
      group.netSize += parsed.size;
    } else {
      group.sellNotional += parsed.notional;
      group.netSize -= parsed.size;
    }
    groups.set(key, group);
  }
  const rows = [...groups.values()].sort((a, b) => (b.buyNotional + b.sellNotional) - (a.buyNotional + a.sellNotional));
  if (v.out?.toLowerCase().endsWith(".csv")) {
    const columns = ["wallet", "label", "coin", "fills", "buyNotional", "sellNotional", "netSize"] as const;
    const escape = (value: string | number) => '"' + String(value).replace(/"/g, '""') + '"';
    const csv = [columns.join(","), ...rows.map((r) => columns.map((c) => escape(r[c])).join(","))].join("\n") + "\n";
    await mkdir(dirname(v.out), { recursive: true });
    await writeFile(v.out, csv);
    process.stdout.write(csv);
  } else {
    await save(v.out, rows);
  }
}

async function main(): Promise<void> {
  const command = positionals[0] ?? "snapshot";
  if (v.help) {
    console.log(
      "Usage: node hyperliquid-copy-trading-api.mts <snapshot|watch|plan|monitor|report> [options]\n" +
      "snapshot, watch: --wallets label=0x...,other=0x...\n" +
      "watch: --seconds 60 --out fills.jsonl [--include-snapshot] [--webhook]\n" +
      "plan, monitor: --leader 0x... --follower 0x... [--ratio 0.1] [--max-notional 100] [--dex name]\n" +
      "monitor: --interval 30 --seconds 300\n" +
      "report: --input fills.jsonl [--out report.csv]\n" +
      "Filters: --coins BTC,ETH --min-notional 100; network: --testnet",
    );
    return;
  }
  if (positionals.length > 1) throw new Error("Unexpected argument: " + positionals[1]);
  if (command === "snapshot") return snapshot();
  if (command === "watch") return watch();
  if (command === "plan") { await plan(); return; }
  if (command === "report") return report();
  if (command === "monitor") {
    const interval = number(v.interval, "interval", 30, 10);
    const seconds = number(v.seconds, "seconds", 300, 1);
    if (v.out) throw new Error("Use plan --out to save a single plan. monitor writes JSON lines to stdout.");
    const end = Date.now() + seconds * 1000;
    const controller = new AbortController();
    const stop = () => controller.abort();
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    try {
      while (!controller.signal.aborted && Date.now() < end) {
        await plan();
        const remaining = end - Date.now();
        if (remaining <= 0) break;
        await sleep(Math.min(interval * 1000, remaining), undefined, { signal: controller.signal }).catch((error: unknown) => {
          if (!controller.signal.aborted) throw error;
        });
      }
    } finally {
      process.removeListener("SIGINT", stop);
      process.removeListener("SIGTERM", stop);
    }
    return;
  }
  throw new Error("Unknown command: " + command + ". Run with --help.");
}

main().then(() => process.exit(process.exitCode ?? 0)).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
