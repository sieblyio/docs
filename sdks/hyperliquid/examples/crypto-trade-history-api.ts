import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
  RestClient as HyperliquidClient,
  type UserFill,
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

const round = (n: number): number => Number(n.toFixed(8));

interface Group {
  labels: Row;
  trades: number;
  buyQuantity: number;
  sellQuantity: number;
  buyValue: number;
  sellValue: number;
  maker: number;
  knownLiquidity: number;
  pnl: number;
  hasPnl: boolean;
}

export function summarise(trades: Trade[], group = "symbol"): Row[] {
  if (!["symbol", "exchange", "day", "order"].includes(group))
    throw new Error("--group must be symbol, exchange, day or order.");
  const groups = new Map<string, Group>();
  for (const t of trades) {
    const labels: Row = { exchange: t.exchange, symbol: t.symbol };
    if (group === "day") labels.day = t.time.slice(0, 10);
    if (group === "order") labels.orderId = t.orderId;
    // Exchange totals still separate symbols because units can differ.
    const key = JSON.stringify(labels);
    let g = groups.get(key);
    if (!g) {
      g = {
        labels,
        trades: 0,
        buyQuantity: 0,
        sellQuantity: 0,
        buyValue: 0,
        sellValue: 0,
        maker: 0,
        knownLiquidity: 0,
        pnl: 0,
        hasPnl: false,
      };
      groups.set(key, g);
    }
    g.trades++;
    if (t.side === "buy") {
      g.buyQuantity += t.quantity;
      g.buyValue += t.value;
    } else {
      g.sellQuantity += t.quantity;
      g.sellValue += t.value;
    }
    if (t.liquidity !== null) {
      g.knownLiquidity++;
      if (t.liquidity === "maker") g.maker++;
    }
    if (t.closedPnl !== null) {
      g.pnl += t.closedPnl;
      g.hasPnl = true;
    }
  }
  return [...groups.values()].map((g) => ({
    ...g.labels,
    trades: g.trades,
    buyQuantity: round(g.buyQuantity),
    sellQuantity: round(g.sellQuantity),
    netQuantity: round(g.buyQuantity - g.sellQuantity),
    buyValue: round(g.buyValue),
    sellValue: round(g.sellValue),
    averageBuyPrice: g.buyQuantity ? round(g.buyValue / g.buyQuantity) : null,
    averageSellPrice: g.sellQuantity
      ? round(g.sellValue / g.sellQuantity)
      : null,
    makerPercent: g.knownLiquidity
      ? round((100 * g.maker) / g.knownLiquidity)
      : null,
    hyperliquidClosedPnl: g.hasPnl ? round(g.pnl) : null,
  }));
}

export function volumeByExchange(trades: Trade[]): Row[] {
  return exchanges.flatMap((exchange) => {
    const list = trades.filter((t) => t.exchange === exchange);
    if (!list.length) return [];
    return [
      {
        exchange,
        trades: list.length,
        buys: list.filter((t) => t.side === "buy").length,
        sells: list.filter((t) => t.side === "sell").length,
        symbols: [...new Set(list.map((t) => t.symbol))].join(", "),
        firstTrade: list[list.length - 1]?.time ?? null,
        lastTrade: list[0]?.time ?? null,
      },
    ];
  });
}

function csvCell(value: Cell | undefined): string {
  let text = value === null || value === undefined ? "" : String(value);
  if (typeof value === "string" && /^[=+@\-\t\r]/.test(text)) text = "'" + text;
  return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}

export function render(rows: Row[], format: string): string {
  if (format === "json") return JSON.stringify(rows, null, 2) + "\n";
  if (format === "jsonl")
    return rows.map((r) => JSON.stringify(r) + "\n").join("");
  if (format !== "csv" && format !== "table")
    throw new Error("Format must be table, json, jsonl or csv.");
  if (!rows.length) return format === "table" ? "No results.\n" : "";
  const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  if (format === "csv")
    return (
      [columns, ...rows.map((r) => columns.map((c) => r[c]))]
        .map((r) => r.map(csvCell).join(","))
        .join("\n") + "\n"
    );
  const table = [
    columns,
    ...rows.map((r) => columns.map((c) => String(r[c] ?? ""))),
  ];
  const widths = columns.map((_, i) =>
    Math.max(...table.map((r) => (r[i] ?? "").length)),
  );
  return (
    table
      .map((r) =>
        r
          .map((c, i) => c.padEnd(widths[i] ?? 0))
          .join("  ")
          .trimEnd(),
      )
      .join("\n") + "\n"
  );
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

async function readSaved(file: string): Promise<Trade[]> {
  const data: unknown = JSON.parse(await readFile(file, "utf8"));
  if (!Array.isArray(data))
    throw new Error(file + " must contain a JSON array of trades.");
  const result: Trade[] = [];
  for (const row of data) {
    if (
      !isRecord(row) ||
      typeof row.key !== "string" ||
      typeof row.id !== "string" ||
      typeof row.orderId !== "string" ||
      typeof row.time !== "string" ||
      !Number.isFinite(Date.parse(row.time)) ||
      typeof row.symbol !== "string" ||
      typeof row.exchange !== "string" ||
      !exchanges.some((e) => e === row.exchange) ||
      (row.side !== "buy" && row.side !== "sell") ||
      typeof row.price !== "number" ||
      typeof row.quantity !== "number" ||
      typeof row.value !== "number"
    )
      throw new Error(file + " contains an invalid trade.");
    const exchange = exchanges.find((e) => e === row.exchange);
    if (!exchange) throw new Error("Unknown exchange.");
    result.push({
      key: row.key,
      exchange,
      id: row.id,
      orderId: row.orderId,
      time: row.time,
      symbol: row.symbol,
      side: row.side,
      price: row.price,
      quantity: row.quantity,
      value: row.value,
      liquidity:
        row.liquidity === "maker" || row.liquidity === "taker"
          ? row.liquidity
          : null,
      closedPnl: typeof row.closedPnl === "number" ? row.closedPnl : null,
    });
  }
  return result;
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

export function matchesPair(t: Trade, pairs: Query["pairs"]): boolean {
  const symbol = t.symbol.toUpperCase();
  return pairs.some(({ base, quote }) => {
    const candidates = new Set([
      base,
      base + quote,
      base + "/" + quote,
      base + "-" + quote,
      base + "_" + quote,
    ]);
    if (t.exchange === "kraken") {
      const kb = base === "BTC" ? "XXBT" : base === "ETH" ? "XETH" : base;
      const kq = quote === "USD" ? "ZUSD" : quote;
      candidates.add(kb + kq);
      candidates.add(kb + quote);
      if (base === "BTC") candidates.add("XBT" + quote);
    }
    if (candidates.has(symbol)) return true;
    if (t.exchange === "hyperliquid") {
      if (symbol.endsWith(":" + base)) return true;
      return symbol.startsWith(base + "/");
    }
    if (t.exchange === "okx")
      return symbol.startsWith(base + "-" + quote + "-");
    return false;
  });
}

async function main(): Promise<void> {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      exchange: { type: "string" },
      pairs: { type: "string" },
      filter: { type: "boolean" },
      side: { type: "string" },
      days: { type: "string" },
      from: { type: "string" },
      to: { type: "string" },
      pages: { type: "string" },
      derivatives: { type: "boolean" },
      group: { type: "string" },
      format: { type: "string" },
      out: { type: "string" },
      input: { type: "string" },
      archive: { type: "string" },
      port: { type: "string" },
      samples: { type: "string" },
      every: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  const command = positionals[0] ?? "history";
  const usage =
    "Usage: node crypto-trade-history-api.mts <config|history|summary|archive|watch|serve> [--exchange hyperliquid,binance] [--pairs BTC/USDT] [--days 7] [--format json|jsonl|csv|table] [--out file]";
  if (v.help) {
    console.log(usage);
    return;
  }
  if (command === "config") {
    process.stdout.write(
      render(
        exchanges.map((exchange) => ({
          exchange,
          configured: credentials[exchange].every((k) =>
            Boolean(process.env[k]),
          ),
          variables: credentials[exchange].join(", "),
        })),
        v.format ?? "table",
      ),
    );
    return;
  }
  if (!["history", "summary", "archive", "watch", "serve"].includes(command))
    throw new Error(usage);

  const selected: Exchange[] = v.exchange
    ? [...new Set(v.exchange.split(",").map((s) => s.trim()))].map((s) => {
        const e = exchanges.find((x) => x === s);
        if (!e) throw new Error("Unknown exchange: " + s);
        return e;
      })
    : exchanges.filter((e) =>
        credentials[e].every((k) => Boolean(process.env[k])),
      );
  const pairs = parsePairs(v.pairs ?? "BTC/USDT");
  const days = integer(v.days, "days", 7, 1, 365);
  const pages = integer(v.pages, "pages", 10, 1, 1000);
  if (v.days && (v.from || v.to))
    throw new Error("Use either --days or --from and --to.");
  if (v.side && v.side !== "buy" && v.side !== "sell")
    throw new Error("--side must be buy or sell.");
  const group = v.group ?? "symbol";
  const format =
    v.format ??
    (v.out && extname(v.out) === ".csv"
      ? "csv"
      : v.out && extname(v.out) === ".json"
        ? "json"
        : "table");

  function range(): [number, number] {
    const now = Date.now();
    const end = v.to ? Math.min(now, date(v.to, "to") + DAY - 1) : now;
    const start = v.from
      ? date(v.from, "from")
      : v.to
        ? date(v.to, "to")
        : end - days * DAY;
    if (start > end)
      throw new Error("The start date must not follow the end date.");
    if (end - start > 366 * DAY)
      throw new Error("Choose a date range of at most one year.");
    return [start, end];
  }
  range();

  function filter(trades: Trade[]): Trade[] {
    return unique(trades).filter(
      (t) =>
        (!v.side || t.side === v.side) &&
        (!v.filter || matchesPair(t, pairs)) &&
        (!v.input || !v.exchange || selected.includes(t.exchange)),
    );
  }

  async function archive(
    file: string,
    incoming: Trade[],
  ): Promise<{
    added: Trade[];
    total: Trade[];
  }> {
    let saved: Trade[] = [];
    try {
      saved = await readSaved(file);
    } catch (e) {
      if (!missing(e)) throw e;
    }
    const known = new Set(saved.map((t) => t.key));
    const added = unique(incoming).filter((t) => !known.has(t.key));
    const total = unique([...saved, ...incoming]);
    await save(file, JSON.stringify(total, null, 2) + "\n");
    return { added, total };
  }

  async function collect(): Promise<Result & { failed: boolean }> {
    if (v.input)
      return {
        trades: filter(await readSaved(v.input)),
        warnings: [],
        failed: false,
      };
    if (!selected.length)
      throw new Error(
        "Set credentials for at least one exchange. Run the config command for the list.",
      );
    const [start, end] = range();
    const query: Query = {
      start,
      end,
      pairs,
      pages,
      derivatives: v.derivatives ?? false,
    };
    const results = await Promise.allSettled(
      selected.map((e) => fetchTrades(e, query)),
    );
    const trades: Trade[] = [];
    const warnings: string[] = [];
    let failed = false;
    results.forEach((r, i) => {
      if (r.status === "fulfilled") {
        trades.push(...r.value.trades);
        warnings.push(...r.value.warnings);
      } else {
        failed = true;
        warnings.push(selected[i] + ": " + errorText(r.reason));
      }
    });
    return { trades: filter(trades), warnings, failed };
  }

  if (command === "watch") {
    const samples = integer(v.samples, "samples", 10);
    const every = integer(v.every, "every", 60, 10);
    const seen = new Set<string>();
    let initial = true;
    for (let i = 0; i < samples; i++) {
      const result = await collect();
      for (const w of result.warnings) console.error(w);
      const fresh = result.trades.filter((t) => !seen.has(t.key)).reverse();
      for (const t of fresh) seen.add(t.key);
      if (v.archive) await archive(v.archive, result.trades);
      if (fresh.length)
        process.stdout.write(render(fresh, v.format ?? "jsonl"));
      console.error((initial ? "Initial" : "New") + " trades: " + fresh.length);
      initial = false;
      if (result.failed) process.exitCode = 1;
      if (i < samples - 1) await sleep(every * 1000);
    }
    return;
  }

  if (command === "serve") {
    const port = integer(v.port, "port", 3000, 1, 65535);
    let cached: { at: number; data: ReturnType<typeof collect> } | undefined;
    const get = () => {
      if (!cached || Date.now() - cached.at > 60_000)
        cached = { at: Date.now(), data: collect() };
      return cached.data;
    };
    const server = createServer(async (req, res) => {
      try {
        if (req.method !== "GET") {
          res.writeHead(405).end("Method not allowed");
          return;
        }
        const host = req.headers.host ?? "";
        if (host !== "127.0.0.1:" + port && host !== "localhost:" + port) {
          res.writeHead(403).end("Forbidden host");
          return;
        }
        const url = new URL(req.url ?? "/", "http://127.0.0.1:" + port);
        if (url.pathname === "/") {
          res
            .writeHead(200, {
              "content-type": "text/html; charset=utf-8",
              "cache-control": "no-store",
            })
            .end(dashboard);
          return;
        }
        if (url.pathname !== "/api/data") {
          res.writeHead(404).end("Not found");
          return;
        }
        const result = await get();
        const exchange = url.searchParams.get("exchange");
        const list = result.trades.filter(
          (t) => !exchange || t.exchange === exchange,
        );
        const view = url.searchParams.get("view") ?? "summary";
        let data: Row[];
        if (view === "history") data = list;
        else if (view === "summary") data = summarise(list, group);
        else if (view === "exchanges") data = volumeByExchange(list);
        else {
          res.writeHead(400).end("Unknown view");
          return;
        }
        const csv = url.searchParams.get("format") === "csv";
        res
          .writeHead(200, {
            "content-type": csv
              ? "text/csv; charset=utf-8"
              : "application/json",
            "cache-control": "no-store",
          })
          .end(
            csv
              ? render(data, "csv")
              : JSON.stringify({ data, warnings: result.warnings }),
          );
      } catch (e) {
        res
          .writeHead(502, { "content-type": "text/plain; charset=utf-8" })
          .end(errorText(e));
      }
    });
    server.listen(port, "127.0.0.1", () =>
      console.error("Dashboard: http://127.0.0.1:" + port),
    );
    return;
  }

  const result = await collect();
  for (const w of result.warnings) console.error(w);
  if (result.failed) process.exitCode = 1;
  let rows: Row[];
  if (command === "history") rows = result.trades;
  else if (command === "summary")
    rows =
      v.group === "exchange"
        ? volumeByExchange(unique(result.trades))
        : summarise(result.trades, group);
  else {
    if (!v.archive) throw new Error("Missing --archive.");
    const saved = await archive(v.archive, result.trades);
    rows = [
      {
        archive: v.archive,
        added: saved.added.length,
        total: saved.total.length,
        complete: result.warnings.length === 0,
      },
    ];
  }
  const output = render(rows, format);
  if (v.out) await save(v.out, output);
  else process.stdout.write(output);
}

const dashboard =
  '<!doctype html><html lang="en-GB"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Crypto trade history</title><style>body{font:15px system-ui;margin:2rem}table{border-collapse:collapse}td,th{padding:.5rem;border-bottom:1px solid #ddd;text-align:left}main{overflow:auto}</style><h1>Crypto trade history</h1><p><select id="view" aria-label="View"><option value="summary">Average prices and quantities</option><option value="history">Individual trades</option><option value="exchanges">Exchanges</option></select> <select id="exchange" aria-label="Exchange"><option value="">All exchanges</option>' +
  exchanges.map((e) => "<option>" + e + "</option>").join("") +
  '</select> <a id="csv" href="/api/data?format=csv">Download CSV</a></p><main><table><thead></thead><tbody></tbody></table></main><pre id="errors"></pre><script>const view=document.getElementById("view"),exchange=document.getElementById("exchange");async function load(){try{const q="/api/data?view="+encodeURIComponent(view.value)+"&exchange="+encodeURIComponent(exchange.value);document.getElementById("csv").href=q+"&format=csv";const r=await fetch(q);if(!r.ok)throw new Error(await r.text());const body=await r.json();const rows=body.data;const cols=rows.length?Object.keys(rows[0]):[];for(const [target,items,tag] of [[document.querySelector("thead"),[cols],"th"],[document.querySelector("tbody"),rows.map(r=>cols.map(k=>r[k])),"td"]]){target.replaceChildren();for(const item of items){const tr=document.createElement("tr");for(const value of item){const cell=document.createElement(tag);cell.textContent=value??"";tr.append(cell)}target.append(tr)}}document.getElementById("errors").textContent=body.warnings.join(String.fromCharCode(10))}catch(e){document.getElementById("errors").textContent=String(e)}}view.addEventListener("change",load);exchange.addEventListener("change",load);load();setInterval(load,60000);</script></html>';

if (
  /^crypto-trade-history-api\.(ts|mts|js|mjs)$/.test(
    (process.argv[1] ?? "").split(/[\\/]/).pop() ?? "",
  )
) {
  main().catch((error: unknown) => {
    console.error(errorText(error));
    process.exitCode = 1;
  });
}
