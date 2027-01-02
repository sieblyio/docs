import { existsSync, mkdirSync } from "node:fs";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import {
  RestClient,
  type Candle,
  type GetCandlesRequest,
} from "@siebly/hyperliquid-api";

const INTERVALS = {
  "1m": 60_000,
  "5m": 300_000,
  "15m": 900_000,
  "1h": 3_600_000,
  "4h": 14_400_000,
  "1d": 86_400_000,
} as const;
type Interval = keyof typeof INTERVALS;
type MarketKind = "perp" | "spot" | "hip3";

export interface Config {
  network: "mainnet" | "testnet";
  markets: string[];
  interval: Interval;
  pollSeconds: number;
  retentionDays: number;
  backfill: number;
  dataDir: string;
  host: string;
  port: number;
}

export interface MarketRow {
  market: string;
  coin: string;
  kind: MarketKind;
  price: number;
  fundingRate: number | null;
  openInterest: number | null;
  volume24h: number;
}

interface CollectedMarket {
  row: MarketRow;
  candles: Candle[];
}

export type HyperliquidSource = Pick<
  RestClient,
  "getPerpAssetContexts" | "getSpotAssetContexts" | "getCandles"
>;

function integer(
  raw: string | undefined,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (
    !/^\d+$/.test(raw) ||
    !Number.isSafeInteger(value) ||
    value < min ||
    value > max
  ) {
    throw new Error(name + " must be an integer from " + min + " to " + max);
  }
  return value;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function numeric(raw: string): number {
  const value = Number(raw);
  if (raw.trim() === "" || !Number.isFinite(value))
    throw new Error("Hyperliquid returned an invalid number");
  return value;
}

export function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const network = env.HYPERLIQUID_NETWORK ?? "mainnet";
  if (network !== "mainnet" && network !== "testnet") {
    throw new Error("HYPERLIQUID_NETWORK must be mainnet or testnet");
  }
  const interval = env.HYPERLIQUID_INTERVAL ?? "5m";
  if (!Object.prototype.hasOwnProperty.call(INTERVALS, interval)) {
    throw new Error(
      "HYPERLIQUID_INTERVAL must be one of " +
        Object.keys(INTERVALS).join(", "),
    );
  }
  const markets = [
    ...new Set(
      (env.HYPERLIQUID_MARKETS ?? "BTC,ETH,SOL")
        .split(",")
        .map((m) => m.trim()),
    ),
  ];
  if (
    markets.length > 10 ||
    markets.some((m) => !/^[A-Za-z0-9_@#.:/-]{1,40}$/.test(m))
  ) {
    throw new Error(
      "HYPERLIQUID_MARKETS must contain between 1 and 10 valid market names",
    );
  }
  return {
    network,
    markets,
    interval: interval as Interval,
    pollSeconds: integer(
      env.HYPERLIQUID_POLL_SECONDS,
      "HYPERLIQUID_POLL_SECONDS",
      60,
      5,
      86400,
    ),
    retentionDays: integer(
      env.HYPERLIQUID_RETENTION_DAYS,
      "HYPERLIQUID_RETENTION_DAYS",
      30,
      1,
      3650,
    ),
    backfill: integer(
      env.HYPERLIQUID_BACKFILL,
      "HYPERLIQUID_BACKFILL",
      100,
      1,
      1000,
    ),
    dataDir: env.HYPERLIQUID_DATA_DIR ?? "./data",
    host: env.HOST ?? "127.0.0.1",
    port: integer(env.PORT, "PORT", 8080, 0, 65535),
  };
}

export async function collect(
  client: HyperliquidSource,
  config: Config,
  now = Date.now(),
): Promise<CollectedMarket[]> {
  const perps = new Map<
    string,
    ReturnType<HyperliquidSource["getPerpAssetContexts"]>
  >();
  let spot: ReturnType<HyperliquidSource["getSpotAssetContexts"]> | undefined;
  const result: CollectedMarket[] = [];
  const seen = new Set<string>();

  for (const market of config.markets) {
    let row: MarketRow | undefined;
    if (market.includes("/")) {
      spot ??= client.getSpotAssetContexts();
      const [meta, contexts] = await spot;
      const tokens = new Map(
        meta.tokens.map((token) => [token.index, token.name]),
      );
      const pair = meta.universe.find((item) => {
        const label =
          (tokens.get(item.tokens[0]) ?? "") +
          "/" +
          (tokens.get(item.tokens[1]) ?? "");
        return label === market || item.name === market;
      });
      const context = pair
        ? contexts.find((item) => item.coin === pair.name)
        : undefined;
      if (pair && context) {
        row = {
          market,
          coin: pair.name,
          kind: "spot",
          price: numeric(context.midPx ?? context.markPx),
          fundingRate: null,
          openInterest: null,
          volume24h: numeric(context.dayNtlVlm),
        };
      }
    } else {
      const colon = market.indexOf(":");
      const dex = colon > 0 ? market.slice(0, colon) : "";
      let pending = perps.get(dex);
      if (!pending) {
        pending = client.getPerpAssetContexts(dex ? { dex } : {});
        perps.set(dex, pending);
      }
      const [meta, contexts] = await pending;
      const index = meta.universe.findIndex(
        (asset) => asset.name === market && !asset.isDelisted,
      );
      const asset = meta.universe[index];
      const context = contexts[index];
      if (asset && context) {
        row = {
          market,
          coin: asset.name,
          kind: dex ? "hip3" : "perp",
          price: numeric(context.midPx ?? context.markPx),
          fundingRate: numeric(context.funding),
          openInterest: numeric(context.openInterest),
          volume24h: numeric(context.dayNtlVlm),
        };
      }
    }
    if (!row)
      throw new Error(
        "Unknown or unavailable Hyperliquid market on " +
          config.network +
          ": " +
          market,
      );
    if (seen.has(row.coin))
      throw new Error(
        "The same Hyperliquid market was configured twice: " + market,
      );
    seen.add(row.coin);
    const interval: GetCandlesRequest["interval"] = config.interval;
    const candles = await client.getCandles({
      coin: row.coin,
      interval,
      startTime: now - INTERVALS[config.interval] * config.backfill,
      endTime: now,
    });
    for (const candle of candles) {
      for (const value of [candle.o, candle.h, candle.l, candle.c, candle.v])
        numeric(value);
    }
    result.push({ row, candles });
  }
  return result;
}

export function databasePath(config: Config): string {
  return path.join(config.dataDir, "hyperliquid-" + config.network + ".sqlite");
}

export function openDatabase(config: Config, create = true): DatabaseSync {
  const file = databasePath(config);
  if (!create && !existsSync(file))
    throw new Error("Database does not exist: " + file);
  mkdirSync(config.dataDir, { recursive: true });
  const db = new DatabaseSync(file);
  try {
    db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS prices (
        time INTEGER NOT NULL,
        coin TEXT NOT NULL,
        market TEXT NOT NULL,
        kind TEXT NOT NULL,
        data TEXT NOT NULL,
        PRIMARY KEY (coin, time)
      );
      CREATE INDEX IF NOT EXISTS prices_time ON prices(time);
      CREATE TABLE IF NOT EXISTS candles (
        coin TEXT NOT NULL,
        interval TEXT NOT NULL,
        time INTEGER NOT NULL,
        close_time INTEGER NOT NULL,
        open TEXT NOT NULL,
        high TEXT NOT NULL,
        low TEXT NOT NULL,
        close TEXT NOT NULL,
        volume TEXT NOT NULL,
        trades INTEGER NOT NULL,
        PRIMARY KEY (coin, interval, time)
      );
      CREATE INDEX IF NOT EXISTS candles_time ON candles(time);
    `);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function save(
  db: DatabaseSync,
  config: Config,
  data: CollectedMarket[],
  now: number,
): void {
  const price = db.prepare(`
    INSERT OR REPLACE INTO prices (time, coin, market, kind, data) VALUES (?, ?, ?, ?, ?)
  `);
  const candle = db.prepare(`
    INSERT OR REPLACE INTO candles
      (coin, interval, time, close_time, open, high, low, close, volume, trades)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const item of data) {
      const { row } = item;
      price.run(now, row.coin, row.market, row.kind, JSON.stringify(row));
      for (const c of item.candles) {
        candle.run(
          row.coin,
          config.interval,
          c.t,
          c.T,
          c.o,
          c.h,
          c.l,
          c.c,
          c.v,
          c.n,
        );
      }
    }
    const cutoff = now - config.retentionDays * 86_400_000;
    db.prepare("DELETE FROM prices WHERE time < ?").run(cutoff);
    db.prepare("DELETE FROM candles WHERE time < ?").run(cutoff);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function backup(db: DatabaseSync, destination: string): void {
  if (existsSync(destination))
    throw new Error("Backup file already exists: " + destination);
  db.prepare("VACUUM INTO ?").run(destination);
}

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, text: string) {
    super(text);
    this.status = status;
  }
}

function limitOf(query: URLSearchParams): number {
  try {
    return integer(query.get("limit") ?? undefined, "limit", 100, 1, 5000);
  } catch (error) {
    throw new HttpError(400, message(error));
  }
}

function csv(value: unknown): string {
  const text = value === null || value === undefined ? "" : String(value);
  const safe =
    typeof value === "string" &&
    /^[=+@-]/.test(text) &&
    !/^-?\d+(\.\d+)?$/.test(text)
      ? "'" + text
      : text;
  return '"' + safe.replaceAll('"', '""') + '"';
}

export interface CollectorState {
  lastSuccess: number | null;
  lastError: string | null;
  stopping: boolean;
}

export function createService(
  db: DatabaseSync,
  client: HyperliquidSource,
  config: Config,
) {
  const state: CollectorState = {
    lastSuccess: null,
    lastError: null,
    stopping: false,
  };
  // Identify selected markets from stored data until the first collection succeeds.
  let selected = new Map<string, string>();
  for (const market of config.markets) {
    const stored = db
      .prepare(
        "SELECT coin FROM prices WHERE market = ? ORDER BY time DESC LIMIT 1",
      )
      .get(market);
    if (stored && typeof stored.coin === "string")
      selected.set(market, stored.coin);
  }

  async function tick(): Promise<void> {
    try {
      const now = Date.now();
      const data = await collect(client, config, now);
      save(db, config, data, now);
      selected = new Map(data.map((item) => [item.row.market, item.row.coin]));
      state.lastSuccess = Date.now();
      state.lastError = null;
      console.log(
        JSON.stringify({
          event: "collected",
          network: config.network,
          markets: data.length,
          time: new Date(now).toISOString(),
        }),
      );
    } catch (error) {
      state.lastError = message(error);
      console.error(
        JSON.stringify({
          event: "collection_failed",
          network: config.network,
          error: state.lastError,
        }),
      );
      throw error;
    }
  }

  function readiness() {
    const staleAfter = Math.max(
      config.pollSeconds * 3000,
      config.pollSeconds * 1000 + 120_000,
    );
    const ready =
      !state.stopping &&
      state.lastSuccess !== null &&
      state.lastError === null &&
      Date.now() - state.lastSuccess <= staleAfter;
    return {
      status: ready ? "ready" : "not_ready",
      network: config.network,
      lastSuccess:
        state.lastSuccess === null
          ? null
          : new Date(state.lastSuccess).toISOString(),
      lastError: state.lastError,
    };
  }

  function resolve(query: URLSearchParams): { market: string; coin: string } {
    const raw = query.get("market") ?? config.markets[0] ?? "";
    const coin = selected.get(raw);
    if (coin !== undefined) return { market: raw, coin };
    for (const [market, value] of selected) {
      if (value === raw) return { market, coin: value };
    }
    throw new HttpError(404, "Market is not configured or has no stored data");
  }

  function handle(req: IncomingMessage, res: ServerResponse): void {
    const send = (
      status: number,
      body: unknown,
      type = "application/json; charset=utf-8",
    ) => {
      res.writeHead(status, {
        "Content-Type": type,
        "Cache-Control": "no-store",
      });
      res.end(
        req.method === "HEAD"
          ? undefined
          : typeof body === "string"
            ? body
            : JSON.stringify(body),
      );
    };
    try {
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.setHeader("Allow", "GET, HEAD");
        throw new HttpError(405, "Method not allowed");
      }
      const url = new URL(req.url ?? "/", "http://localhost");
      const q = url.searchParams;
      const allowed: Record<string, string[]> = {
        "/": [],
        "/health": [],
        "/ready": [],
        "/prices": ["market"],
        "/history": ["market", "limit"],
        "/candles": ["market", "interval", "limit"],
        "/candles.csv": ["market", "interval", "limit"],
      };
      if (!Object.prototype.hasOwnProperty.call(allowed, url.pathname))
        throw new HttpError(404, "Not found");
      for (const key of q.keys()) {
        if (!allowed[url.pathname]?.includes(key))
          throw new HttpError(400, "Unknown parameter: " + key);
        if (q.getAll(key).length > 1)
          throw new HttpError(400, "Repeated parameter: " + key);
      }
      const base = { network: config.network };
      if (url.pathname === "/")
        return send(200, {
          ...base,
          markets: config.markets,
          routes: Object.keys(allowed).slice(1),
        });
      if (url.pathname === "/health")
        return send(200, {
          ...base,
          status: state.stopping ? "stopping" : "ok",
        });
      if (url.pathname === "/ready") {
        const info = readiness();
        return send(info.status === "ready" ? 200 : 503, info);
      }
      if (url.pathname === "/prices") {
        const markets = q.has("market")
          ? [resolve(q)]
          : [...selected].map(([market, coin]) => ({ market, coin }));
        const latest = db.prepare(
          "SELECT time, data FROM prices WHERE coin = ? ORDER BY time DESC LIMIT 1",
        );
        const data = markets.map(({ market, coin }) => {
          const row = latest.get(coin);
          if (!row || typeof row.data !== "string")
            return { market, coin, time: null };
          const stored = JSON.parse(row.data) as MarketRow;
          return {
            ...stored,
            market,
            time: new Date(Number(row.time)).toISOString(),
          };
        });
        return send(200, { ...base, ...readiness(), data });
      }
      const { market, coin } = resolve(q);
      const limit = limitOf(q);
      if (url.pathname === "/history") {
        const rows = db
          .prepare(
            "SELECT time, data FROM prices WHERE coin = ? ORDER BY time DESC LIMIT ?",
          )
          .all(coin, limit);
        const data = rows.reverse().map((row) => ({
          ...(JSON.parse(String(row.data)) as MarketRow),
          market,
          time: new Date(Number(row.time)).toISOString(),
        }));
        return send(200, { ...base, market, coin, data });
      }
      const interval = q.get("interval") ?? config.interval;
      if (!Object.prototype.hasOwnProperty.call(INTERVALS, interval))
        throw new HttpError(400, "Invalid interval");
      const rows = db
        .prepare(
          `
        SELECT time, close_time AS closeTime, open, high, low, close, volume, trades
        FROM candles WHERE coin = ? AND interval = ?
        ORDER BY time DESC LIMIT ?
      `,
        )
        .all(coin, interval, limit)
        .reverse();
      const now = Date.now();
      const data = rows.map((row) => ({
        time: Number(row.time),
        closeTime: Number(row.closeTime),
        open: String(row.open),
        high: String(row.high),
        low: String(row.low),
        close: String(row.close),
        volume: String(row.volume),
        trades: Number(row.trades),
        closed: Number(row.closeTime) < now,
      }));
      if (url.pathname === "/candles.csv") {
        const columns = [
          "time",
          "closeTime",
          "open",
          "high",
          "low",
          "close",
          "volume",
          "trades",
          "closed",
        ] as const;
        const lines = [
          columns.join(","),
          ...data.map((row) =>
            columns.map((column) => csv(row[column])).join(","),
          ),
        ];
        return send(200, lines.join("\n") + "\n", "text/csv; charset=utf-8");
      }
      return send(200, { ...base, market, coin, interval, data });
    } catch (error) {
      if (error instanceof HttpError)
        return send(error.status, { error: error.message });
      console.error("HTTP request failed:", message(error));
      return send(500, { error: "Could not read stored Hyperliquid data" });
    }
  }

  const server = createServer(handle);
  return { server, state, tick, readiness };
}

async function main(): Promise<void> {
  const [command = "serve", destination, ...rest] = process.argv.slice(2);
  if (
    !["serve", "once", "backup"].includes(command) ||
    rest.length ||
    (command === "backup" ? !destination : destination !== undefined)
  ) {
    throw new Error(
      "Usage: node hyperliquid-docker.ts [serve|once|backup <destination>]",
    );
  }
  const config = readConfig();
  const client = new RestClient(
    { testnet: config.network === "testnet" },
    { timeout: 10_000 },
  );
  const db = openDatabase(config, command !== "backup");
  if (command === "backup" && destination) {
    try {
      backup(db, destination);
      console.log("Backup written to " + destination);
    } finally {
      db.close();
    }
    return;
  }
  const service = createService(db, client, config);
  if (command === "once") {
    try {
      await service.tick();
    } finally {
      db.close();
    }
    return;
  }

  const controller = new AbortController();
  const stop = () => {
    service.state.stopping = true;
    controller.abort();
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    await new Promise<void>((resolve, reject) => {
      service.server.once("error", reject);
      service.server.listen(config.port, config.host, () => {
        service.server.removeListener("error", reject);
        resolve();
      });
    });
    console.log(
      "Listening on " +
        config.host +
        ":" +
        config.port +
        " (" +
        config.network +
        ")",
    );
    while (!controller.signal.aborted) {
      try {
        await service.tick();
      } catch {
        // Keep the previous data and retry at the next interval.
      }
      if (controller.signal.aborted) break;
      try {
        await sleep(config.pollSeconds * 1000, undefined, {
          signal: controller.signal,
        });
      } catch (error) {
        if (!controller.signal.aborted) throw error;
      }
    }
  } finally {
    if (service.server.listening) {
      await new Promise<void>((resolve) => {
        service.server.close(() => resolve());
        service.server.closeAllConnections();
      });
    }
    db.close();
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((error: unknown) => {
    console.error(message(error));
    process.exitCode = 1;
  });
}
