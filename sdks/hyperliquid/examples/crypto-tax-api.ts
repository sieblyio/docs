import {
  mkdir,
  open,
  readFile,
  rename,
  rm,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
  RestClient as HyperliquidClient,
  type UserFill,
  type Candle,
  type GetCandlesRequest,
} from "@siebly/hyperliquid-api";
import { MainClient as BinanceClient } from "binance";
import { RestClientV5 as BybitClient } from "bybit-api";
import { RestClient as OkxClient } from "okx-api";
import { RestClientV2 as BitgetClient } from "bitget-api";
import { SpotClient as KucoinClient } from "kucoin-api";
import { RestClient as GateClient } from "gateio-api";
import { CBAdvancedTradeClient as CoinbaseClient } from "coinbase-api";
import { SpotClient as KrakenClient } from "@siebly/kraken-api";
import { SpotClient as HtxClient } from "@siebly/htx-api";

type Cell = string | number | boolean | null;
type Row = Record<string, Cell>;

export const exchanges = [
  "hyperliquid",
  "binance",
  "bybit",
  "okx",
  "bitget",
  "kucoin",
  "gateio",
  "coinbase",
  "kraken",
  "htx",
] as const;
export type Exchange = (typeof exchanges)[number];

const DAY = 86_400_000;
const options = { timeout: 15_000 };
const errorText = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);

export const credentials: Record<Exchange, string[]> = {
  hyperliquid: ["HYPERLIQUID_ACCOUNT_ADDRESS"],
  binance: ["BINANCE_API_KEY", "BINANCE_API_SECRET"],
  bybit: ["BYBIT_API_KEY", "BYBIT_API_SECRET"],
  okx: ["OKX_API_KEY", "OKX_API_SECRET", "OKX_API_PASSPHRASE"],
  bitget: ["BITGET_API_KEY", "BITGET_API_SECRET", "BITGET_API_PASSPHRASE"],
  kucoin: ["KUCOIN_API_KEY", "KUCOIN_API_SECRET", "KUCOIN_API_PASSPHRASE"],
  gateio: ["GATEIO_API_KEY", "GATEIO_API_SECRET"],
  coinbase: ["COINBASE_API_KEY", "COINBASE_API_SECRET"],
  kraken: ["KRAKEN_API_KEY", "KRAKEN_API_SECRET"],
  htx: ["HTX_API_KEY", "HTX_API_SECRET"],
};

export interface Trade {
  [key: string]: Cell;
  key: string;
  exchange: Exchange;
  id: string;
  orderId: string;
  time: string;
  symbol: string;
  side: "buy" | "sell";
  price: number;
  quantity: number;
  value: number;
  liquidity: "maker" | "taker" | null;
  closedPnl: number | null;
}

export interface Query {
  start: number;
  end: number;
  pairs: Array<{ base: string; quote: string }>;
  pages: number;
  derivatives: boolean;
}

interface Result {
  trades: Trade[];
  warnings: string[];
}

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error("Set " + name + ".");
  return value;
}

function windows(q: Query, days: number): Array<[number, number]> {
  const result: Array<[number, number]> = [];
  const size = days * DAY;
  for (let from = q.start; from <= q.end; from += size) {
    result.push([from, Math.min(q.end, from + size - 1)]);
  }
  return result;
}

function liquidity(maker: boolean | undefined): "maker" | "taker" | null {
  if (maker === undefined) return null;
  return maker ? "maker" : "taker";
}

function role(value: string | undefined): "maker" | "taker" | null {
  const v = (value ?? "").toLowerCase();
  if (v === "maker" || v === "m") return "maker";
  if (v === "taker" || v === "t") return "taker";
  return null;
}

interface Input {
  id: string | number;
  orderId: string | number;
  time: string | number;
  symbol: string;
  side: string;
  price: string | number;
  quantity: string | number;
  value?: string | number;
  liquidity?: "maker" | "taker" | null;
  closedPnl?: string | number;
}

function normalise(exchange: Exchange, i: Input): Trade {
  const time =
    typeof i.time === "number" || /^\d+(\.\d+)?$/.test(i.time)
      ? Number(i.time)
      : Date.parse(i.time);
  const price = Number(i.price);
  const quantity = Number(i.quantity);
  const value =
    i.value === undefined || i.value === ""
      ? price * quantity
      : Number(i.value);
  const side = i.side.toLowerCase();
  if (side !== "buy" && side !== "sell")
    throw new Error(exchange + " returned an unknown trade side: " + i.side);
  if (![time, price, quantity, value].every(Number.isFinite))
    throw new Error(exchange + " returned an invalid trade: " + i.id);
  const pnl = i.closedPnl === undefined ? null : Number(i.closedPnl);
  return {
    key: exchange + ":" + i.symbol + ":" + i.id,
    exchange,
    id: String(i.id),
    orderId: String(i.orderId),
    time: new Date(time).toISOString(),
    symbol: i.symbol,
    side,
    price,
    quantity,
    value,
    liquidity: i.liquidity ?? null,
    closedPnl: pnl !== null && Number.isFinite(pnl) ? pnl : null,
  };
}

function hyperliquidSymbols(
  meta: Awaited<ReturnType<HyperliquidClient["getSpotMetadata"]>>,
): Map<string, string> {
  const tokens = new Map(meta.tokens.map((t) => [t.index, t.name]));
  const names = new Map<string, string>();
  for (const pair of meta.universe) {
    const base = tokens.get(pair.tokens[0]);
    const quote = tokens.get(pair.tokens[1]);
    if (base && quote) {
      const label = base + "/" + quote;
      names.set(pair.name, label);
      names.set("@" + pair.index, label);
    }
  }
  return names;
}

export async function fetchTrades(
  exchange: Exchange,
  q: Query,
): Promise<Result> {
  const trades: Trade[] = [];
  const warnings: string[] = [];
  const add = (i: Input): void => {
    const t = normalise(exchange, i);
    const time = Date.parse(t.time);
    if (time >= q.start && time <= q.end) trades.push(t);
  };
  const limit = (detail = ""): void => {
    warnings.push(
      exchange +
        (detail ? " " + detail : "") +
        ": page limit reached; increase --pages or shorten the date range.",
    );
  };
  const check = (ok: boolean, message?: string): void => {
    if (!ok) throw new Error(exchange + ": " + (message || "request failed"));
  };

  switch (exchange) {
    case "hyperliquid": {
      const c = new HyperliquidClient(undefined, options);
      const user = env("HYPERLIQUID_ACCOUNT_ADDRESS").toLowerCase();
      let cursor = q.start;
      const seen = new Set<string>();
      const fills: UserFill[] = [];
      for (let page = 0; page < q.pages; page++) {
        const batch = await c.getUserFillsByTime({
          user,
          startTime: cursor,
          endTime: q.end,
          aggregateByTime: false,
        });
        let added = 0;
        for (const f of batch) {
          const key = f.coin + ":" + f.time + ":" + f.tid + ":" + f.oid;
          if (!seen.has(key)) {
            seen.add(key);
            fills.push(f);
            added++;
          }
        }
        if (batch.length < 2000) break;
        const last = Math.max(...batch.map((f) => f.time));
        if (added === 0) {
          warnings.push(
            "hyperliquid: pagination stopped at a repeated timestamp; some fills may be missing.",
          );
          break;
        }
        cursor = last;
        if (page === q.pages - 1) limit();
      }
      const spot = fills.some(
        (f) => f.coin.startsWith("@") || f.coin.includes("/"),
      )
        ? hyperliquidSymbols(await c.getSpotMetadata())
        : new Map<string, string>();
      for (const f of fills) {
        add({
          id: f.time + "-" + f.tid + "-" + f.oid,
          orderId: f.oid,
          time: f.time,
          symbol: spot.get(f.coin) ?? f.coin,
          side: f.side === "B" ? "buy" : "sell",
          price: f.px,
          quantity: f.sz,
          liquidity: f.crossed ? "taker" : "maker",
          closedPnl: f.closedPnl,
        });
      }
      break;
    }
    case "binance": {
      const c = new BinanceClient(
        {
          api_key: env("BINANCE_API_KEY"),
          api_secret: env("BINANCE_API_SECRET"),
        },
        options,
      );

      for (const p of q.pairs) {
        if (q.end - q.start < 14 * DAY) continue;
        const symbol = p.base + p.quote;
        let fromId = 0;
        for (let page = 0; page < q.pages; page++) {
          if (page > 0) await sleep(250);
          const batch = await c.getAccountTradeList({
            symbol,
            fromId,
            limit: 1000,
          });
          for (const t of batch) {
            if (t.time >= q.start && t.time <= q.end)
              add({
                id: t.id,
                orderId: t.orderId,
                time: t.time,
                symbol: t.symbol,
                side: t.isBuyer ? "buy" : "sell",
                price: t.price,
                quantity: t.qty,
                value: t.quoteQty,
                liquidity: liquidity(t.isMaker),
              });
          }
          const last = batch[batch.length - 1];
          if (!last || batch.length < 1000 || last.time > q.end) break;
          if (last.id < fromId)
            throw new Error("Binance repeated a trade cursor.");
          fromId = last.id + 1;
          if (page === q.pages - 1) limit(symbol);
        }
      }
      for (const p of q.pairs) {
        if (q.end - q.start >= 14 * DAY) continue;
        const symbol = p.base + p.quote;
        for (const [from, to] of windows(q, 1)) {
          let fromId: number | undefined;
          for (let page = 0; page < q.pages; page++) {
            const batch = await c.getAccountTradeList(
              fromId === undefined
                ? { symbol, startTime: from, endTime: to, limit: 1000 }
                : { symbol, fromId, limit: 1000 },
            );
            for (const t of batch) {
              if (t.time >= from && t.time <= to)
                add({
                  id: t.id,
                  orderId: t.orderId,
                  time: t.time,
                  symbol: t.symbol,
                  side: t.isBuyer ? "buy" : "sell",
                  price: t.price,
                  quantity: t.qty,
                  value: t.quoteQty,
                  liquidity: liquidity(t.isMaker),
                });
            }
            const last = batch[batch.length - 1];
            if (batch.length < 1000 || !last || last.time > to) break;
            fromId = last.id + 1;
            if (page === q.pages - 1) limit(symbol);
          }
        }
      }
      break;
    }
    case "bybit": {
      const c = new BybitClient(
        { key: env("BYBIT_API_KEY"), secret: env("BYBIT_API_SECRET") },
        options,
      );
      const categories = q.derivatives
        ? (["spot", "linear", "inverse"] as const)
        : (["spot"] as const);
      for (const category of categories) {
        for (const [from, to] of windows(q, 7)) {
          let cursor: string | undefined;
          const cursors = new Set<string>();
          for (let page = 0; page < q.pages; page++) {
            const r = await c.getExecutionList({
              category,
              startTime: from,
              endTime: to,
              limit: 100,
              ...(cursor ? { cursor } : {}),
            });
            check(r.retCode === 0, r.retMsg);
            for (const t of r.result.list) {
              if (t.execType !== "Trade") continue;
              add({
                id: t.execId,
                orderId: t.orderId,
                time: t.execTime,
                symbol: t.symbol,
                side: t.side,
                price: t.execPrice,
                quantity: t.execQty,
                value: t.execValue,
                liquidity: liquidity(t.isMaker),
              });
            }
            cursor = r.result.nextPageCursor || undefined;
            if (!cursor || !r.result.list.length) break;
            if (cursors.has(cursor))
              throw new Error("Bybit repeated a cursor.");
            cursors.add(cursor);
            if (page === q.pages - 1) limit(category);
          }
        }
      }
      break;
    }
    case "okx": {
      const c = new OkxClient(
        {
          apiKey: env("OKX_API_KEY"),
          apiSecret: env("OKX_API_SECRET"),
          apiPass: env("OKX_API_PASSPHRASE"),
        },
        options,
      );
      const types = q.derivatives
        ? (["SPOT", "SWAP", "FUTURES"] as const)
        : (["SPOT"] as const);
      for (const instType of types) {
        let after: string | undefined;
        for (let page = 0; page < q.pages; page++) {
          const batch = await c.getFillsHistory({
            instType,
            begin: String(q.start),
            end: String(q.end),
            limit: "100",
            ...(after ? { after } : {}),
          });
          for (const t of batch) {
            add({
              id: t.billId,
              orderId: t.ordId,
              time: t.ts,
              symbol: t.instId,
              side: t.side,
              price: t.fillPx,
              quantity: t.fillSz,
              liquidity: role(t.execType),
            });
          }
          const last = batch[batch.length - 1];
          if (batch.length < 100 || !last) break;
          if (after === last.billId) throw new Error("OKX repeated a cursor.");
          after = last.billId;
          if (page === q.pages - 1) limit(instType);
        }
      }
      break;
    }
    case "bitget": {
      const c = new BitgetClient(
        {
          apiKey: env("BITGET_API_KEY"),
          apiSecret: env("BITGET_API_SECRET"),
          apiPass: env("BITGET_API_PASSPHRASE"),
        },
        options,
      );
      for (const p of q.pairs) {
        const symbol = p.base + p.quote;
        for (const [from, to] of windows(q, 30)) {
          let cursor: string | undefined;
          for (let page = 0; page < q.pages; page++) {
            const r = await c.getSpotFills({
              symbol,
              startTime: String(from),
              endTime: String(to),
              limit: "100",
              ...(cursor ? { idLessThan: cursor } : {}),
            });
            check(r.code === "00000", r.msg);
            for (const t of r.data) {
              add({
                id: t.tradeId + "-" + t.orderId,
                orderId: t.orderId,
                time: t.cTime,
                symbol: t.symbol,
                side: t.side,
                price: t.priceAvg,
                quantity: t.size,
                value: t.amount,
                liquidity: role(t.tradeScope),
              });
            }
            const last = r.data[r.data.length - 1];
            if (r.data.length < 100 || !last) break;
            if (cursor === last.tradeId)
              throw new Error("Bitget repeated a cursor.");
            cursor = last.tradeId;
            if (page === q.pages - 1) limit(symbol);
          }
        }
      }
      break;
    }
    case "kucoin": {
      const c = new KucoinClient(
        {
          apiKey: env("KUCOIN_API_KEY"),
          apiSecret: env("KUCOIN_API_SECRET"),
          apiPassphrase: env("KUCOIN_API_PASSPHRASE"),
        },
        options,
      );
      for (const p of q.pairs) {
        const symbol = p.base + "-" + p.quote;
        for (const [from, to] of windows(q, 7)) {
          let lastId: number | undefined;
          for (let page = 0; page < q.pages; page++) {
            const r = await c.getHFFilledOrders({
              symbol,
              startAt: from,
              endAt: to,
              limit: 100,
              ...(lastId !== undefined ? { lastId } : {}),
            });
            check(r.code === "200000");
            for (const t of r.data.items) {
              add({
                id: t.id,
                orderId: t.orderId,
                time: t.createdAt,
                symbol: t.symbol,
                side: t.side,
                price: t.price,
                quantity: t.size,
                value: t.funds,
                liquidity: role(t.liquidity),
              });
            }
            if (r.data.items.length < 100) break;
            const next = r.data.lastId;
            if (next === undefined || next === -1 || next === lastId) {
              throw new Error("KuCoin did not return a new trade cursor.");
            }
            lastId = next;
            if (page === q.pages - 1) limit(symbol);
          }
        }
      }
      break;
    }
    case "gateio": {
      const c = new GateClient(
        { apiKey: env("GATEIO_API_KEY"), apiSecret: env("GATEIO_API_SECRET") },
        options,
      );
      for (const [from, to] of windows(q, 29)) {
        for (let page = 0; page < q.pages; page++) {
          const batch = await c.getSpotTradingHistory({
            from: Math.floor(from / 1000),
            to: Math.ceil(to / 1000),
            limit: 100,
            page: page + 1,
            account: "spot",
          });
          for (const t of batch) {
            add({
              id: t.id + "-" + t.order_id,
              orderId: t.order_id,
              time: Number(t.create_time_ms),
              symbol: t.currency_pair,
              side: t.side,
              price: t.price,
              quantity: t.amount,
              ...(t.deal ? { value: t.deal } : {}),
              liquidity: role(t.role),
            });
          }
          if (batch.length < 100) break;
          if (page === q.pages - 1) limit();
        }
      }
      break;
    }
    case "coinbase": {
      const c = new CoinbaseClient(
        {
          apiKey: env("COINBASE_API_KEY"),
          apiSecret: env("COINBASE_API_SECRET").replace(/\\n/g, "\n"),
        },
        options,
      );
      let cursor: string | undefined;
      const cursors = new Set<string>();
      for (let page = 0; page < q.pages; page++) {
        const r = await c.getFills({
          start_sequence_timestamp: new Date(q.start).toISOString(),
          end_sequence_timestamp: new Date(q.end).toISOString(),
          limit: 100,
          sort_by: "TRADE_TIME",
          ...(cursor ? { cursor } : {}),
        });
        for (const t of r.fills) {
          const price = Number(t.price);
          const size = Number(t.size);
          add({
            id: t.entry_id || t.trade_id,
            orderId: t.order_id,
            time: Date.parse(t.trade_time),
            symbol: t.product_id,
            side: t.side,
            price,
            quantity: t.size_in_quote && price > 0 ? size / price : size,
            value: t.size_in_quote ? size : price * size,
            liquidity: role(t.liquidity_indicator),
          });
        }
        cursor = r.cursor || undefined;
        if (!cursor || !r.fills.length) break;
        if (cursors.has(cursor)) throw new Error("Coinbase repeated a cursor.");
        cursors.add(cursor);
        if (page === q.pages - 1) limit();
      }
      break;
    }
    case "kraken": {
      const c = new KrakenClient(
        { apiKey: env("KRAKEN_API_KEY"), apiSecret: env("KRAKEN_API_SECRET") },
        options,
      );
      let offset = 0;
      for (let page = 0; page < q.pages; page++) {
        if (page > 0) await sleep(1500);
        const r = await c.getTradesHistory({
          start: Math.floor(q.start / 1000),
          end: Math.ceil(q.end / 1000),
          ofs: offset,
        });
        check(r.error.length === 0, r.error.join(", "));
        const batch = Object.entries(r.result.trades);
        for (const [id, t] of batch) {
          add({
            id,
            orderId: t.ordertxid,
            time: Math.round(t.time * 1000),
            symbol: t.pair,
            side: t.type,
            price: t.price,
            quantity: t.vol,
            value: t.cost,
            liquidity: liquidity(t.maker),
          });
        }
        offset += batch.length;
        if (!batch.length || offset >= r.result.count) break;
        if (page === q.pages - 1) limit();
      }
      break;
    }
    case "htx": {
      const c = new HtxClient(
        { apiKey: env("HTX_API_KEY"), apiSecret: env("HTX_API_SECRET") },
        options,
      );
      if (q.start < Date.now() - 120 * DAY)
        throw new Error(
          "HTX trade history is available for the last 120 days.",
        );
      for (const p of q.pairs) {
        const symbol = (p.base + p.quote).toLowerCase();
        for (const [from, to] of windows(q, 2)) {
          let cursor: string | undefined;
          for (let page = 0; page < q.pages; page++) {
            const r = await c.getMatchResults({
              symbol,
              "start-time": from,
              "end-time": to,
              size: 100,
              ...(cursor ? { from: cursor, direct: "next" as const } : {}),
            });
            check(r.status === "ok" || r.success === true, r.code);
            for (const t of r.data) {
              add({
                id: t.id,
                orderId: t["order-id"],
                time: t["created-at"],
                symbol: t.symbol.toUpperCase(),
                side: t.type.split("-")[0] ?? "",
                price: t.price,
                quantity: t["filled-amount"],
                liquidity: role(t.role),
              });
            }
            const last = r.data[r.data.length - 1];
            if (r.data.length < 100 || !last) break;
            if (cursor === String(last.id))
              throw new Error("HTX repeated a cursor.");
            cursor = String(last.id);
            if (page === q.pages - 1) limit(symbol);
          }
        }
      }
      break;
    }
  }
  return { trades: unique(trades), warnings };
}

export function unique(trades: Trade[]): Trade[] {
  return [...new Map(trades.map((t) => [t.key, t])).values()].sort(
    (a, b) =>
      Date.parse(b.time) - Date.parse(a.time) || a.key.localeCompare(b.key),
  );
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function missing(e: unknown): boolean {
  return isRecord(e) && e.code === "ENOENT";
}

async function save(file: string, content: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const temp = file + "." + process.pid + ".tmp";
  await writeFile(temp, content, { mode: 0o600 });
  await rename(temp, file);
}

function integer(
  value: string | undefined,
  name: string,
  fallback: number,
  min = 1,
  max = Number.MAX_SAFE_INTEGER,
): number {
  const n = value === undefined ? fallback : Number(value);
  if (!Number.isSafeInteger(n) || n < min || n > max)
    throw new Error(
      "--" + name + " must be an integer between " + min + " and " + max + ".",
    );
  return n;
}

function date(value: string, name: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value))
    throw new Error("--" + name + " must be YYYY-MM-DD.");
  const n = Date.parse(value + "T00:00:00Z");
  if (!Number.isFinite(n) || new Date(n).toISOString().slice(0, 10) !== value)
    throw new Error("--" + name + " is not a valid date.");
  return n;
}

export function parsePairs(value: string): Query["pairs"] {
  return value.split(",").map((item) => {
    const parts = item.trim().toUpperCase().split("/");
    const base = parts[0];
    const quote = parts[1];
    if (
      parts.length !== 2 ||
      !base ||
      !quote ||
      !/^[A-Z0-9]+$/.test(base) ||
      !/^[A-Z0-9]+$/.test(quote)
    )
      throw new Error("--pairs must look like BTC/USDT,ETH/USDT.");
    return { base, quote };
  });
}

export interface Period {
  start: number;
  end: number;
}

export interface Coverage {
  exchange: Exchange;
  start: string;
  end: string;
  pairs: string[];
  complete: boolean;
  warnings: string[];
}

export interface Archive {
  version: 1;
  trades: Trade[];
  coverage: Coverage[];
  importedFiles: number;
}

export interface OpeningLot {
  pair: string;
  time: string;
  quantity: number;
  cost: number;
}

export interface ConversionRates {
  currency: string;
  rates: Record<string, Record<string, number>>;
}

export type Method = "fifo" | "average";

export interface ReportOptions {
  period: Period;
  pairs: Query["pairs"];
  method: Method;
  opening?: OpeningLot[];
  conversions?: ConversionRates;
  exchanges?: Exchange[];
}

const iso = (n: number): string => new Date(n).toISOString();
const utcDay = (n: number): string => iso(n).slice(0, 10);
const round = (n: number): number => Number(n.toFixed(8));
const EPS = 1e-10;

function positiveOrZero(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0;
}

function validateTrades(data: unknown, file: string): Trade[] {
  if (!Array.isArray(data))
    throw new Error(file + " must contain a JSON array of trades.");
  return data.map((row: unknown) => {
    if (!isRecord(row)) throw new Error(file + " contains an invalid trade.");
    const exchange = exchanges.find((e) => e === row.exchange);
    if (
      !exchange ||
      typeof row.key !== "string" ||
      !row.key ||
      typeof row.id !== "string" ||
      typeof row.orderId !== "string" ||
      typeof row.time !== "string" ||
      !Number.isFinite(Date.parse(row.time)) ||
      typeof row.symbol !== "string" ||
      (row.side !== "buy" && row.side !== "sell") ||
      !positiveOrZero(row.price) ||
      !positiveOrZero(row.quantity) ||
      !positiveOrZero(row.value)
    )
      throw new Error(file + " contains an invalid trade.");
    return {
      key: row.key,
      exchange,
      id: row.id,
      orderId: row.orderId,
      time: iso(Date.parse(row.time)),
      symbol: row.symbol,
      side: row.side,
      price: row.price,
      quantity: row.quantity,
      value: row.value,
      liquidity:
        row.liquidity === "maker" || row.liquidity === "taker"
          ? row.liquidity
          : null,
      closedPnl:
        typeof row.closedPnl === "number" && Number.isFinite(row.closedPnl)
          ? row.closedPnl
          : null,
    };
  });
}

const chronological = (a: Trade, b: Trade): number =>
  Date.parse(a.time) - Date.parse(b.time) || a.key.localeCompare(b.key);

export function mergeTrades(existing: Trade[], incoming: Trade[]): Trade[] {
  const result = new Map<string, Trade>();
  for (const t of [...existing, ...incoming]) {
    const old = result.get(t.key);
    if (old) {
      const fields = [
        "exchange",
        "time",
        "symbol",
        "side",
        "price",
        "quantity",
        "value",
      ] as const;
      if (fields.some((f) => old[f] !== t[f]))
        throw new Error("Conflicting records for trade " + t.key + ".");
    } else result.set(t.key, t);
  }
  return [...result.values()].sort(chronological);
}

async function readJson(file: string): Promise<unknown> {
  const data: unknown = JSON.parse(await readFile(file, "utf8"));
  return data;
}

function validateArchive(data: unknown, file: string): Archive {
  if (Array.isArray(data))
    return {
      version: 1,
      trades: mergeTrades([], validateTrades(data, file)),
      coverage: [],
      importedFiles: 1,
    };
  if (
    !isRecord(data) ||
    data.version !== 1 ||
    !Array.isArray(data.coverage) ||
    typeof data.importedFiles !== "number" ||
    !Number.isSafeInteger(data.importedFiles) ||
    data.importedFiles < 0
  )
    throw new Error(file + " is not a crypto tax archive.");
  const coverage = data.coverage.map((c: unknown): Coverage => {
    if (!isRecord(c))
      throw new Error(file + " contains invalid download history.");
    const exchange = exchanges.find((e) => e === c.exchange);
    if (
      !exchange ||
      typeof c.start !== "string" ||
      typeof c.end !== "string" ||
      !Number.isFinite(Date.parse(c.start)) ||
      !Number.isFinite(Date.parse(c.end)) ||
      Date.parse(c.start) > Date.parse(c.end) ||
      !Array.isArray(c.pairs) ||
      !c.pairs.every((p: unknown) => typeof p === "string") ||
      typeof c.complete !== "boolean" ||
      !Array.isArray(c.warnings) ||
      !c.warnings.every((w: unknown) => typeof w === "string")
    )
      throw new Error(file + " contains invalid download history.");
    return {
      exchange,
      start: c.start,
      end: c.end,
      pairs: c.pairs as string[],
      complete: c.complete,
      warnings: c.warnings as string[],
    };
  });
  return {
    version: 1,
    trades: mergeTrades([], validateTrades(data.trades, file)),
    coverage,
    importedFiles: data.importedFiles,
  };
}

export async function readArchive(file: string): Promise<Archive> {
  return validateArchive(await readJson(file), file);
}

async function withArchive(
  file: string,
  action: (archive: Archive) => Promise<unknown>,
): Promise<Archive> {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const lock = file + ".lock";
  let handle;
  try {
    handle = await open(lock, "wx", 0o600);
  } catch (e) {
    if (isRecord(e) && e.code === "EEXIST")
      throw new Error(
        "Archive is locked: " +
          lock +
          ". Remove the lock only if no other process is writing this archive.",
      );
    throw e;
  }
  try {
    let archive: Archive;
    try {
      archive = await readArchive(file);
    } catch (e) {
      if (!missing(e)) throw e;
      archive = { version: 1, trades: [], coverage: [], importedFiles: 0 };
    }
    await action(archive);
    await save(file, JSON.stringify(archive, null, 2) + "\n");
    return archive;
  } finally {
    await handle.close();
    await unlink(lock);
  }
}

const pairName = (p: Query["pairs"][number]): string => p.base + "/" + p.quote;

function combinePairs(...groups: Query["pairs"][]): Query["pairs"] {
  return [...new Map(groups.flat().map((p) => [pairName(p), p])).values()];
}

export function classify(
  t: Trade,
  pairs: Query["pairs"],
): { kind: "spot" | "derivative" | "unmapped"; pair: string } {
  const symbol = t.symbol.toUpperCase();
  if (t.exchange === "hyperliquid") {
    if (!symbol.includes("/")) return { kind: "derivative", pair: t.symbol };
    return { kind: "spot", pair: symbol };
  }
  for (const p of pairs) {
    const { base, quote } = p;
    const candidates = new Set([
      base + quote,
      base + "/" + quote,
      base + "-" + quote,
      base + "_" + quote,
    ]);
    if (t.exchange === "kraken") {
      const bases =
        base === "BTC"
          ? ["BTC", "XBT", "XXBT"]
          : base === "ETH"
            ? ["ETH", "XETH"]
            : [base];
      const quotes = [quote];
      if (quote === "USD" || quote === "EUR" || quote === "GBP")
        quotes.push("Z" + quote);
      for (const b of bases)
        for (const q of quotes) {
          candidates.add(b + q);
          candidates.add(b + "/" + q);
        }
    }
    if (candidates.has(symbol)) return { kind: "spot", pair: pairName(p) };
  }
  if (t.exchange === "okx" && symbol.split("-").length > 2)
    return { kind: "derivative", pair: t.symbol };
  if (
    ["hyperliquid", "okx", "kucoin", "gateio", "coinbase", "kraken"].includes(
      t.exchange,
    )
  ) {
    const parts = symbol.split(/[\/_-]/);
    if (
      parts.length === 2 &&
      parts[0] &&
      parts[1] &&
      /^[A-Z0-9]+$/.test(parts[0]) &&
      /^[A-Z0-9]+$/.test(parts[1])
    ) {
      let base = parts[0];
      let quote = parts[1];
      if (t.exchange === "kraken") {
        if (base === "XBT" || base === "XXBT") base = "BTC";
        if (base === "XETH") base = "ETH";
        if (quote === "ZUSD" || quote === "ZEUR" || quote === "ZGBP")
          quote = quote.slice(1);
      }
      return { kind: "spot", pair: base + "/" + quote };
    }
  }
  return { kind: "unmapped", pair: t.symbol };
}

interface Lot {
  id: string;
  acquired: string;
  quantity: number;
  cost: number;
}

interface Review {
  [key: string]: Cell;
  type: string;
  exchange: string;
  reference: string;
  message: string;
}

export function coverageFor(
  archive: Archive,
  period: Period,
  selected?: Exchange[],
): { rows: Row[]; review: Review[] } {
  const present = new Set<Exchange>([
    ...archive.trades.map((t) => t.exchange),
    ...archive.coverage.map((c) => c.exchange),
  ]);
  const chosen = selected ?? exchanges.filter((e) => present.has(e));
  const rows: Row[] = [];
  const review: Review[] = [];
  for (const exchange of chosen) {
    const records = archive.coverage.filter((c) => c.exchange === exchange);
    const pairSpecific = ["binance", "bitget", "kucoin", "htx"].includes(
      exchange,
    );
    const knownPairs = pairSpecific
      ? [...new Set(records.flatMap((c) => c.pairs))].sort()
      : ["all supported markets"];
    if (!knownPairs.length) knownPairs.push("unknown");
    for (const pair of knownPairs) {
      const relevant = records.filter(
        (c) => c.complete && (!pairSpecific || c.pairs.includes(pair)),
      );
      const intervals = relevant
        .map((c): [number, number] => [
          Math.max(period.start, Date.parse(c.start)),
          Math.min(period.end, Date.parse(c.end)),
        ])
        .filter(([a, b]) => a <= b)
        .sort((a, b) => a[0] - b[0]);
      let cursor = period.start;
      const gaps: Array<[number, number]> = [];
      for (const [a, b] of intervals) {
        if (a > cursor) gaps.push([cursor, a - 1]);
        cursor = Math.max(cursor, b + 1);
      }
      if (cursor <= period.end) gaps.push([cursor, period.end]);
      rows.push({
        exchange,
        market: pair,
        covered: gaps.length === 0,
        gaps: gaps.length,
      });
      for (const [a, b] of gaps)
        review.push({
          type: "download gap",
          exchange,
          reference: pair,
          message:
            "No complete download recorded from " +
            iso(a) +
            " to " +
            iso(b) +
            ".",
        });
    }
  }
  return { rows, review };
}

export function buildReport(archive: Archive, o: ReportOptions) {
  const tradeRows: Row[] = [];
  const disposals: Row[] = [];
  const derivatives: Row[] = [];
  const review: Review[] = [];
  const books = new Map<string, Lot[]>();
  const monthly = new Map<
    string,
    {
      [key: string]: Cell;
      month: string;
      pair: string;
      quote: string;
      buys: number;
      sells: number;
      purchases: number;
      proceeds: number;
      costBasis: number;
      gain: number;
      unmatchedQuantity: number;
    }
  >();
  const selected = o.exchanges;
  const conversions = o.conversions;
  const inPeriod = (time: string): boolean => {
    const n = Date.parse(time);
    return n >= o.period.start && n <= o.period.end;
  };

  function rate(quote: string, time: string): number | null {
    if (!conversions) return null;
    if (quote === conversions.currency) return 1;
    return conversions.rates[time.slice(0, 10)]?.[quote] ?? null;
  }
  function converted(
    amount: number | null,
    quote: string,
    time: string,
  ): number | null {
    const r = rate(quote, time);
    return amount === null || r === null ? null : round(amount * r);
  }

  type Event =
    | { kind: "opening"; time: string; opening: OpeningLot; index: number }
    | { kind: "trade"; time: string; trade: Trade };
  const events: Event[] = (o.opening ?? [])
    .map(
      (opening, index): Event => ({
        kind: "opening",
        time: iso(Date.parse(opening.time)),
        opening,
        index,
      }),
    )
    .filter((e) => Date.parse(e.time) <= o.period.end);
  for (const t of mergeTrades([], archive.trades)) {
    if (Date.parse(t.time) > o.period.end) continue;
    if (selected && !selected.includes(t.exchange)) continue;
    events.push({ kind: "trade", time: t.time, trade: t });
  }
  events.sort(
    (a, b) =>
      Date.parse(a.time) - Date.parse(b.time) ||
      (a.kind === b.kind ? 0 : a.kind === "opening" ? -1 : 1),
  );

  for (const event of events) {
    if (event.kind === "opening") {
      const p = o.pairs.find(
        (x) => pairName(x) === event.opening.pair.toUpperCase(),
      );
      const pair = p ? pairName(p) : event.opening.pair.toUpperCase();
      const lots = books.get(pair) ?? [];
      lots.push({
        id: "opening-" + (event.index + 1),
        acquired: event.time,
        quantity: event.opening.quantity,
        cost: event.opening.cost,
      });
      books.set(pair, lots);
      continue;
    }
    const t = event.trade;
    const cls = classify(t, o.pairs);
    const current = inPeriod(t.time);
    if (cls.kind === "derivative") {
      if (current)
        derivatives.push({
          time: t.time,
          exchange: t.exchange,
          symbol: t.symbol,
          side: t.side,
          quantity: t.quantity,
          price: t.price,
          value: t.value,
          closedPnl: t.closedPnl,
          key: t.key,
        });
      continue;
    }
    if (cls.kind === "unmapped") {
      review.push({
        type: "unmapped symbol",
        exchange: t.exchange,
        reference: t.key,
        message:
          "Add the mapping for " +
          t.symbol +
          " with --pairs. This trade was excluded from cost basis calculations.",
      });
      continue;
    }
    const pair = cls.pair;
    const [base = "", quote = ""] = pair.split("/");
    const lots = books.get(pair) ?? [];
    books.set(pair, lots);
    const month = t.time.slice(0, 7);
    const monthKey = month + ":" + pair;
    let summary = monthly.get(monthKey);
    if (current && !summary) {
      summary = {
        month,
        pair,
        quote,
        buys: 0,
        sells: 0,
        purchases: 0,
        proceeds: 0,
        costBasis: 0,
        gain: 0,
        unmatchedQuantity: 0,
      };
      monthly.set(monthKey, summary);
    }
    if (current) {
      const row: Row = {
        time: t.time,
        exchange: t.exchange,
        pair,
        base,
        quote,
        side: t.side,
        quantity: t.quantity,
        price: t.price,
        value: t.value,
        originalSymbol: t.symbol,
        key: t.key,
      };
      if (conversions) {
        row.currency = conversions.currency;
        row.conversionRate = rate(quote, t.time);
        row.convertedValue = converted(t.value, quote, t.time);
        if (row.conversionRate === null)
          review.push({
            type: "missing conversion",
            exchange: t.exchange,
            reference: t.key,
            message:
              "No " +
              quote +
              " to " +
              conversions.currency +
              " rate for " +
              t.time.slice(0, 10) +
              ".",
          });
      }
      tradeRows.push(row);
    }
    if (t.side === "buy") {
      lots.push({
        id: t.key,
        acquired: t.time,
        quantity: t.quantity,
        cost: t.value,
      });
      if (current && summary) {
        summary.buys++;
        summary.purchases += t.value;
      }
      continue;
    }

    let remaining = t.quantity;
    const matches: Array<{
      lot: string;
      acquired: string;
      quantity: number;
      cost: number;
    }> = [];
    if (o.method === "average") {
      const quantity = lots.reduce((s, l) => s + l.quantity, 0);
      const cost = lots.reduce((s, l) => s + l.cost, 0);
      const used = Math.min(remaining, quantity);
      if (used > EPS) {
        const allocated =
          quantity - used <= EPS ? cost : (cost * used) / quantity;
        matches.push({
          lot: "average",
          acquired: lots[0]?.acquired ?? t.time,
          quantity: used,
          cost: allocated,
        });
        const left = quantity - used;
        if (left <= EPS) lots.length = 0;
        else
          books.set(pair, [
            {
              id: "average",
              acquired: lots[0]?.acquired ?? t.time,
              quantity: left,
              cost: cost - allocated,
            },
          ]);
        remaining -= used;
      }
    } else {
      while (remaining > EPS && lots.length) {
        const lot = lots[0];
        if (!lot) break;
        const used = Math.min(remaining, lot.quantity);
        const allocated =
          lot.quantity - used <= EPS
            ? lot.cost
            : (lot.cost * used) / lot.quantity;
        matches.push({
          lot: lot.id,
          acquired: lot.acquired,
          quantity: used,
          cost: allocated,
        });
        lot.quantity -= used;
        lot.cost -= allocated;
        remaining -= used;
        if (lot.quantity <= EPS) lots.shift();
      }
    }
    if (remaining <= EPS) remaining = 0;
    if (remaining > 0)
      review.push({
        type: "missing cost basis",
        exchange: t.exchange,
        reference: t.key,
        message:
          pair +
          ": " +
          round(remaining) +
          " units sold without a matching acquisition in the archive.",
      });
    if (!current || !summary) continue;
    summary.sells++;
    summary.proceeds += t.value;
    summary.unmatchedQuantity += remaining;
    for (const m of matches) {
      const proceeds = t.quantity > 0 ? (t.value * m.quantity) / t.quantity : 0;
      const gain = proceeds - m.cost;
      summary.costBasis += m.cost;
      summary.gain += gain;
      const row: Row = {
        time: t.time,
        exchange: t.exchange,
        pair,
        quote,
        quantity: round(m.quantity),
        acquired: o.method === "fifo" ? m.acquired : null,
        acquisition: m.lot,
        holdingDays:
          o.method === "fifo"
            ? Math.floor((Date.parse(t.time) - Date.parse(m.acquired)) / DAY)
            : null,
        proceeds: round(proceeds),
        costBasis: round(m.cost),
        gain: round(gain),
        sale: t.key,
      };
      if (conversions) {
        const saleValue = converted(proceeds, quote, t.time);
        const acquisitionCost =
          o.method === "fifo" ? converted(m.cost, quote, m.acquired) : null;
        row.currency = conversions.currency;
        row.convertedProceeds = saleValue;
        row.convertedCostBasis = acquisitionCost;
        row.convertedGain =
          saleValue !== null && acquisitionCost !== null
            ? round(saleValue - acquisitionCost)
            : null;
        if (o.method === "fifo" && rate(quote, m.acquired) === null)
          review.push({
            type: "missing conversion",
            exchange: t.exchange,
            reference: m.lot,
            message:
              "No " +
              quote +
              " to " +
              conversions.currency +
              " rate for acquisition date " +
              m.acquired.slice(0, 10) +
              ".",
          });
      }
      disposals.push(row);
    }
    if (remaining > 0) {
      const row: Row = {
        time: t.time,
        exchange: t.exchange,
        pair,
        quote,
        quantity: round(remaining),
        acquired: null,
        acquisition: null,
        holdingDays: null,
        proceeds:
          t.quantity > 0 ? round((t.value * remaining) / t.quantity) : 0,
        costBasis: null,
        gain: null,
        sale: t.key,
      };
      if (conversions) {
        row.currency = conversions.currency;
        row.convertedProceeds = converted(
          typeof row.proceeds === "number" ? row.proceeds : null,
          quote,
          t.time,
        );
        row.convertedCostBasis = null;
        row.convertedGain = null;
      }
      disposals.push(row);
    }
  }

  const remainingLots: Row[] = [];
  for (const [pair, lots] of [...books.entries()].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    for (const l of lots) {
      if (l.quantity <= EPS) continue;
      remainingLots.push({
        pair,
        base: pair.split("/")[0] ?? "",
        quote: pair.split("/")[1] ?? "",
        acquired: o.method === "fifo" ? l.acquired : null,
        quantity: round(l.quantity),
        costBasis: round(l.cost),
        acquisition: l.id,
      });
    }
  }
  const coverage = coverageFor(archive, o.period, selected);
  review.push(...coverage.review);
  if (archive.importedFiles > 0)
    review.push({
      type: "imported history",
      exchange: "",
      reference: "",
      message:
        "Imported files may contain records without a recorded download period. Check their original export dates.",
    });
  const uniqueReview = [
    ...new Map(review.map((r) => [JSON.stringify(r), r])).values(),
  ];
  const monthlyRows: Row[] = [...monthly.values()]
    .sort(
      (a, b) => a.month.localeCompare(b.month) || a.pair.localeCompare(b.pair),
    )
    .map((r) => ({
      ...r,
      purchases: round(r.purchases),
      proceeds: round(r.proceeds),
      costBasis: round(r.costBasis),
      gain: round(r.gain),
      unmatchedQuantity: round(r.unmatchedQuantity),
    }));
  return {
    from: iso(o.period.start),
    to: iso(o.period.end),
    method: o.method,
    trades: tradeRows,
    disposals,
    monthly: monthlyRows,
    remaining: remainingLots,
    derivatives,
    coverage: coverage.rows,
    review: uniqueReview,
  };
}

export async function periodEndValues(
  remaining: Row[],
  end: number,
): Promise<{ values: Row[]; review: Review[] }> {
  const client = new HyperliquidClient(undefined, options);
  const values: Row[] = [];
  const review: Review[] = [];
  const totals = new Map<string, number>();
  for (const r of remaining) {
    if (typeof r.base === "string" && typeof r.quantity === "number")
      totals.set(r.base, (totals.get(r.base) ?? 0) + r.quantity);
  }
  const day = Date.parse(utcDay(end) + "T00:00:00Z");
  for (const [base, quantity] of totals) {
    try {
      const params: GetCandlesRequest = {
        coin: base,
        interval: "1d",
        startTime: day,
        endTime: end,
      };
      const candles: Candle[] = await client.getCandles(params);
      const candle = candles.find((c) => c.t === day);
      const price = candle ? Number(candle.c) : NaN;
      if (!candle || !Number.isFinite(price) || price <= 0)
        throw new Error("No daily candle for " + utcDay(end) + ".");
      values.push({
        asset: base,
        quantity: round(quantity),
        date: utcDay(end),
        price,
        value: round(quantity * price),
        currency: "USDC",
        provisional: candle.T > Date.now() || end < day + DAY - 1,
      });
    } catch (e) {
      values.push({
        asset: base,
        quantity: round(quantity),
        date: utcDay(end),
        price: null,
        value: null,
        currency: "USDC",
        provisional: false,
      });
      review.push({
        type: "missing valuation",
        exchange: "hyperliquid",
        reference: base,
        message: errorText(e),
      });
    }
  }
  return { values, review };
}

function csvCell(value: Cell | undefined): string {
  let text = value === null || value === undefined ? "" : String(value);
  if (typeof value === "string" && /^[=+@\-\t\r]/.test(text)) text = "'" + text;
  return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}

export function toCsv(rows: Row[], columns: string[]): string {
  return (
    [columns, ...rows.map((r) => columns.map((c) => r[c]))]
      .map((r) => r.map(csvCell).join(","))
      .join("\n") + "\n"
  );
}

const hash = (content: string | Uint8Array): string =>
  createHash("sha256").update(content).digest("hex");

export async function writeReport(
  directory: string,
  report: ReturnType<typeof buildReport> & { values?: Row[] },
): Promise<void> {
  const target = resolve(directory);
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  try {
    await stat(target);
    throw new Error(
      "Output directory already exists: " +
        directory +
        ". Choose another --out directory.",
    );
  } catch (e) {
    if (!missing(e)) throw e;
  }
  const temp = target + "." + randomUUID() + ".tmp";
  await mkdir(temp, { mode: 0o700 });
  try {
    const conversionColumns = report.trades.some((r) => "currency" in r);
    const tables: Record<string, { rows: Row[]; columns: string[] }> = {
      trades: {
        rows: report.trades,
        columns: [
          "time",
          "exchange",
          "pair",
          "base",
          "quote",
          "side",
          "quantity",
          "price",
          "value",
          "originalSymbol",
          "key",
          ...(conversionColumns
            ? ["currency", "conversionRate", "convertedValue"]
            : []),
        ],
      },
      disposals: {
        rows: report.disposals,
        columns: [
          "time",
          "exchange",
          "pair",
          "quote",
          "quantity",
          "acquired",
          "acquisition",
          "holdingDays",
          "proceeds",
          "costBasis",
          "gain",
          "sale",
          ...(report.disposals.some((r) => "currency" in r)
            ? [
                "currency",
                "convertedProceeds",
                "convertedCostBasis",
                "convertedGain",
              ]
            : []),
        ],
      },
      monthly: {
        rows: report.monthly,
        columns: [
          "month",
          "pair",
          "quote",
          "buys",
          "sells",
          "purchases",
          "proceeds",
          "costBasis",
          "gain",
          "unmatchedQuantity",
        ],
      },
      remaining: {
        rows: report.remaining,
        columns: [
          "pair",
          "base",
          "quote",
          "acquired",
          "quantity",
          "costBasis",
          "acquisition",
        ],
      },
      derivatives: {
        rows: report.derivatives,
        columns: [
          "time",
          "exchange",
          "symbol",
          "side",
          "quantity",
          "price",
          "value",
          "closedPnl",
          "key",
        ],
      },
      coverage: {
        rows: report.coverage,
        columns: ["exchange", "market", "covered", "gaps"],
      },
      review: {
        rows: report.review,
        columns: ["type", "exchange", "reference", "message"],
      },
    };
    if (report.values)
      tables.values = {
        rows: report.values,
        columns: [
          "asset",
          "quantity",
          "date",
          "price",
          "value",
          "currency",
          "provisional",
        ],
      };
    const files: Record<string, string> = {};
    for (const [name, table] of Object.entries(tables))
      files[name + ".csv"] = toCsv(table.rows, table.columns);
    files["report.json"] = JSON.stringify(report, null, 2) + "\n";
    const checksums: Record<string, string> = {};
    for (const [name, content] of Object.entries(files)) {
      await writeFile(join(temp, name), content, { mode: 0o600, flag: "wx" });
      checksums[name] = hash(content);
    }
    await writeFile(
      join(temp, "manifest.json"),
      JSON.stringify(
        {
          version: 1,
          created: iso(Date.now()),
          from: report.from,
          to: report.to,
          method: report.method,
          reviewItems: report.review.length,
          sha256: checksums,
        },
        null,
        2,
      ) + "\n",
      { mode: 0o600, flag: "wx" },
    );
    try {
      await stat(target);
      throw new Error("Output directory already exists: " + directory);
    } catch (e) {
      if (!missing(e)) throw e;
    }
    await rename(temp, target);
  } catch (e) {
    await rm(temp, { recursive: true, force: true });
    throw e;
  }
}

export async function verifyReport(directory: string): Promise<number> {
  const manifest = await readJson(join(directory, "manifest.json"));
  if (
    !isRecord(manifest) ||
    manifest.version !== 1 ||
    !isRecord(manifest.sha256)
  )
    throw new Error("Invalid report manifest.");
  const entries = Object.entries(manifest.sha256);
  if (!entries.length) throw new Error("Report manifest contains no files.");
  for (const [name, expected] of entries) {
    if (
      basename(name) !== name ||
      name === "." ||
      name === ".." ||
      typeof expected !== "string"
    )
      throw new Error("Invalid file entry in report manifest.");
    const actual = hash(await readFile(join(directory, name)));
    if (actual !== expected)
      throw new Error("Checksum mismatch: " + name + ".");
  }
  return entries.length;
}

async function readOpening(file: string): Promise<OpeningLot[]> {
  const data = await readJson(file);
  if (!Array.isArray(data))
    throw new Error("Opening lots must be a JSON array.");
  return data.map((r: unknown) => {
    if (
      !isRecord(r) ||
      typeof r.pair !== "string" ||
      typeof r.time !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T/.test(r.time) ||
      !/(Z|[+-]\d{2}:\d{2})$/.test(r.time) ||
      !Number.isFinite(Date.parse(r.time)) ||
      !positiveOrZero(r.quantity) ||
      r.quantity === 0 ||
      !positiveOrZero(r.cost)
    )
      throw new Error(
        "Each opening lot needs pair, time with a time zone, quantity and cost.",
      );
    return {
      pair: pairName(parsePairs(r.pair)[0] ?? { base: "", quote: "" }),
      time: iso(Date.parse(r.time)),
      quantity: r.quantity,
      cost: r.cost,
    };
  });
}

async function readConversions(file: string): Promise<ConversionRates> {
  const data = await readJson(file);
  if (
    !isRecord(data) ||
    typeof data.currency !== "string" ||
    !/^[A-Z0-9]+$/.test(data.currency) ||
    !isRecord(data.rates)
  )
    throw new Error("Conversion file needs currency and daily rates.");
  const rates: Record<string, Record<string, number>> = {};
  for (const [day, entries] of Object.entries(data.rates)) {
    date(day, "rates");
    if (!isRecord(entries))
      throw new Error("Invalid conversion rates for " + day);
    const values: Record<string, number> = Object.create(null);
    for (const [quote, value] of Object.entries(entries)) {
      if (!positiveOrZero(value) || value === 0)
        throw new Error("Invalid conversion rate for " + quote + " on " + day);
      values[quote] = value;
    }
    Object.defineProperty(rates, day, {
      value: values,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
  return { currency: data.currency, rates };
}

function availableStart(exchange: Exchange, now: number): number {
  if (exchange === "htx") return now - 120 * DAY + 60_000;
  if (exchange === "okx") {
    const d = new Date(now);
    d.setUTCMonth(d.getUTCMonth() - 3);
    return d.getTime() + DAY;
  }
  return -Infinity;
}

export async function collect(
  archive: Archive,
  selected: Exchange[],
  query: Query,
): Promise<void> {
  const results = await Promise.all(
    selected.map(async (exchange) => {
      const warnings: string[] = [];
      let trades: Trade[] = [];
      const first = Math.max(query.start, availableStart(exchange, Date.now()));
      const limited = first > query.start;
      if (limited)
        warnings.push(
          exchange +
            ": the requested period starts before the available API history. Import earlier saved downloads.",
        );
      let failed = false;
      try {
        if (first <= query.end) {
          const result = await fetchTrades(exchange, {
            ...query,
            start: first,
            derivatives: false,
          });
          trades = result.trades;
          warnings.push(...result.warnings);
        } else failed = true;
      } catch (e) {
        failed = true;
        warnings.push(exchange + ": " + errorText(e));
      }
      const coverage: Coverage[] = [];
      const pairs = query.pairs.map(pairName);
      if (limited)
        coverage.push({
          exchange,
          start: iso(query.start),
          end: iso(Math.min(query.end, first - 1)),
          pairs,
          complete: false,
          warnings: [warnings[0] ?? "History unavailable."],
        });
      if (first <= query.end)
        coverage.push({
          exchange,
          start: iso(first),
          end: iso(query.end),
          pairs,
          complete:
            !failed &&
            (!limited ? warnings.length === 0 : warnings.length === 1),
          warnings: limited ? warnings.slice(1) : warnings,
        });
      return { trades, coverage, warnings };
    }),
  );
  let combined = archive.trades;
  const coverage = [...archive.coverage];
  for (const r of results) {
    combined = mergeTrades(combined, r.trades);
    coverage.push(...r.coverage);
    for (const w of r.warnings) console.error(w);
  }
  archive.trades = combined;
  archive.coverage = coverage;
  if (results.some((r) => r.warnings.length > 0)) process.exitCode = 2;
}

async function main(): Promise<void> {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      archive: { type: "string" },
      exchange: { type: "string" },
      pairs: { type: "string" },
      year: { type: "string" },
      days: { type: "string" },
      from: { type: "string" },
      to: { type: "string" },
      pages: { type: "string" },
      input: { type: "string", multiple: true },
      out: { type: "string" },
      method: { type: "string" },
      opening: { type: "string" },
      rates: { type: "string" },
      value: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  const usage =
    "Usage: node crypto-tax-api.mts <config|collect|import|report|verify> [--archive records/archive.json] [--year 2026] [--from YYYY-MM-DD --to YYYY-MM-DD] [--exchange hyperliquid,binance] [--pairs BTC/USDT,ETH/USDT] [--method fifo|average] [--out reports/2026]";
  if (v.help) {
    console.log(usage);
    return;
  }
  const command = positionals[0];
  if (command === "config") {
    console.table(
      exchanges.map((exchange) => ({
        exchange,
        configured: credentials[exchange].every((k) => Boolean(process.env[k])),
        variables: credentials[exchange].join(", "),
      })),
    );
    return;
  }
  if (command === "verify" && positionals.length === 2 && positionals[1]) {
    const count = await verifyReport(positionals[1]);
    console.log("Verified " + count + " files.");
    return;
  }
  if (
    positionals.length !== 1 ||
    !command ||
    !["collect", "import", "report"].includes(command)
  )
    throw new Error(usage);
  const file = v.archive ?? "records/archive.json";
  const explicit = v.exchange !== undefined;
  const chosen = explicit
    ? [
        ...new Set(
          (v.exchange ?? "").split(",").map((s) => s.trim().toLowerCase()),
        ),
      ].map((s) => {
        const e = exchanges.find((x) => x === s);
        if (!e) throw new Error("Unknown exchange: " + s);
        return e;
      })
    : [];

  function period(): Period {
    const now = Date.now();
    const modes = [
      v.year !== undefined,
      v.days !== undefined,
      v.from !== undefined || v.to !== undefined,
    ].filter(Boolean).length;
    if (modes > 1)
      throw new Error("Choose one of --year, --days, or --from and --to.");
    let start: number;
    let end: number;
    if (v.days !== undefined) {
      end = now;
      start = now - integer(v.days, "days", 7, 1, 366) * DAY;
    } else if (v.from !== undefined || v.to !== undefined) {
      if (!v.from || !v.to) throw new Error("Use --from and --to together.");
      start = date(v.from, "from");
      end = date(v.to, "to") + DAY - 1;
    } else {
      const year = integer(
        v.year,
        "year",
        new Date(now).getUTCFullYear() - 1,
        2009,
        9998,
      );
      start = Date.UTC(year, 0, 1);
      end = Date.UTC(year + 1, 0, 1) - 1;
    }
    if (start > now) throw new Error("The reporting period has not started.");
    if (start > end)
      throw new Error("The start date must not follow the end date.");
    end = Math.min(end, now);
    if (command === "collect" && end - start > 367 * DAY)
      throw new Error("Collect at most one year at a time.");
    return { start, end };
  }

  if (command === "import") {
    if (!v.input?.length) throw new Error("Pass one or more --input files.");
    if (v.input.some((p) => resolve(p) === resolve(file)))
      throw new Error("The input file and archive must be different.");
    let before = 0;
    const result = await withArchive(file, async (archive) => {
      before = archive.trades.length;
      for (const input of v.input ?? []) {
        const incoming = await readArchive(input);
        archive.trades = mergeTrades(archive.trades, incoming.trades);
        archive.coverage.push(...incoming.coverage);
        archive.importedFiles += incoming.importedFiles;
      }
    });
    console.log(
      JSON.stringify({
        archive: file,
        added: result.trades.length - before,
        trades: result.trades.length,
      }),
    );
    return;
  }

  const p = period();
  if (command === "collect") {
    const selected = explicit
      ? chosen
      : exchanges.filter((e) =>
          credentials[e].every((k) => Boolean(process.env[k])),
        );
    if (!selected.length)
      throw new Error(
        "Configure at least one exchange. Run the config command for the required variables.",
      );
    const pairs = parsePairs(v.pairs ?? "BTC/USDT,ETH/USDT");
    const pages = integer(v.pages, "pages", 10, 1, 1000);
    let before = 0;
    const result = await withArchive(file, async (archive) => {
      before = archive.trades.length;
      await collect(archive, selected, {
        start: p.start,
        end: p.end,
        pairs,
        pages,
        derivatives: false,
      });
    });
    console.log(
      JSON.stringify({
        archive: file,
        added: result.trades.length - before,
        trades: result.trades.length,
        complete: !process.exitCode,
      }),
    );
    return;
  }

  const method = v.method ?? "fifo";
  if (method !== "fifo" && method !== "average")
    throw new Error("--method must be fifo or average.");
  const archive = await readArchive(file);
  const recorded = archive.coverage.flatMap((c) => c.pairs);
  const opening = v.opening ? await readOpening(v.opening) : [];
  const pairs = combinePairs(
    recorded.length ? parsePairs(recorded.join(",")) : [],
    v.pairs ? parsePairs(v.pairs) : [],
    opening.length ? parsePairs(opening.map((o) => o.pair).join(",")) : [],
  );
  const conversions = v.rates ? await readConversions(v.rates) : undefined;
  const report: ReturnType<typeof buildReport> & { values?: Row[] } =
    buildReport(archive, {
      period: p,
      pairs,
      method,
      opening,
      ...(conversions ? { conversions } : {}),
      ...(explicit ? { exchanges: chosen } : {}),
    });
  if (v.value) {
    const valuation = await periodEndValues(report.remaining, p.end);
    report.values = valuation.values;
    report.review.push(...valuation.review);
  }
  const out =
    v.out ??
    join("reports", utcDay(p.start) + "_" + utcDay(p.end) + "_" + method);
  await writeReport(out, report);
  console.log(
    JSON.stringify({
      out,
      trades: report.trades.length,
      disposals: report.disposals.length,
      derivatives: report.derivatives.length,
      reviewItems: report.review.length,
    }),
  );
  if (report.review.length) process.exitCode = 2;
}

if (
  /^crypto-tax-api\.(ts|mts|js|mjs)$/.test(
    (process.argv[1] ?? "").split(/[\\/]/).pop() ?? "",
  )
) {
  main().catch((error: unknown) => {
    console.error(errorText(error));
    process.exitCode = 1;
  });
}
