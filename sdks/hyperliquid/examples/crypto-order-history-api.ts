import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, extname, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { RestClient as HyperliquidClient } from "@siebly/hyperliquid-api";
import { MainClient as BinanceClient } from "binance";
import { RestClientV5 as BybitClient } from "bybit-api";
import { RestClient as OkxClient } from "okx-api";
import { RestClientV2 as BitgetClient } from "bitget-api";
import { SpotClient as KucoinClient } from "kucoin-api";
import { RestClient as GateClient } from "gateio-api";
import { CBAdvancedTradeClient as CoinbaseClient } from "coinbase-api";
import { SpotClient as KrakenClient } from "@siebly/kraken-api";
import { SpotClient as HtxClient } from "@siebly/htx-api";
type SpotOpenOrder = Awaited<
  ReturnType<KrakenClient["getOpenOrders"]>
>["result"]["open"][string];
type SpotClosedOrder = Awaited<
  ReturnType<KrakenClient["getClosedOrders"]>
>["result"]["closed"][string];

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

type Cell = string | number | boolean | null;
type Value = string | number | null | undefined;
export type Status =
  | "open"
  | "partially-filled"
  | "filled"
  | "cancelled"
  | "rejected"
  | "expired"
  | "other";

export interface Order {
  [key: string]: Cell;
  key: string;
  exchange: Exchange;
  orderId: string;
  clientOrderId: string | null;
  createdAt: string;
  updatedAt: string | null;
  symbol: string;
  side: "buy" | "sell";
  type: string;
  status: Status;
  exchangeStatus: string;
  price: number | null;
  quantity: number | null;
  quoteQuantity: number | null;
  filledQuantity: number;
  filledValue: number | null;
  averagePrice: number | null;
  filledPercent: number | null;
}

interface Input {
  id: string | number;
  clientId?: string | number | null;
  time: string | number;
  updated?: Value;
  symbol: string;
  side: string;
  type: string;
  status: string;
  price?: Value;
  quantity?: Value;
  quoteQuantity?: Value;
  filled: Value;
  filledValue?: Value;
  average?: Value;
}

export interface Query {
  start: number;
  end: number;
  pairs: Array<{ base: string; quote: string }>;
  pages: number;
  derivatives: boolean;
}

interface Result {
  orders: Order[];
  warnings: string[];
}

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error("Set " + name + ".");
  return value;
}

function optional(
  value: Value,
  exchange: Exchange,
  field: string,
): number | null {
  if (value === undefined || value === null || value === "") return null;
  const n = Number(value);
  if (!Number.isFinite(n))
    throw new Error(exchange + " returned an invalid " + field + ".");
  return n;
}

function iso(value: string | number, exchange: Exchange): string {
  const time =
    typeof value === "number" || /^\d+(\.\d+)?$/.test(value)
      ? Number(value)
      : Date.parse(value);
  if (!Number.isFinite(time))
    throw new Error(exchange + " returned an invalid order time.");
  return new Date(time).toISOString();
}

const round = (n: number): number => Number(n.toFixed(8));

function statusOf(raw: string, filled: number): Status {
  const s = raw.toLowerCase().replace(/[-_ ]/g, "");
  if (s === "filled" || s === "closed") return "filled";
  if (s.includes("reject")) return "rejected";
  if (s.includes("cancel") || s === "deactivated" || s === "delistedcanceled")
    return "cancelled";
  if (s.startsWith("expired")) return "expired";
  if (s === "partiallyfilled" || s === "partialfilled")
    return "partially-filled";
  if (
    [
      "new",
      "live",
      "active",
      "open",
      "created",
      "pending",
      "pendingnew",
      "untriggered",
      "triggered",
      "submitted",
    ].includes(s)
  )
    return filled > 0 ? "partially-filled" : "open";
  return "other";
}

function normalise(exchange: Exchange, i: Input): Order {
  const side = i.side.toLowerCase();
  if (side !== "buy" && side !== "sell")
    throw new Error(exchange + " returned an unknown order side: " + i.side);
  const n = (v: Value, field: string) => optional(v, exchange, field);
  const quantity = n(i.quantity, "quantity");
  const filled = n(i.filled, "filled quantity") ?? 0;
  const averageValue = n(i.average, "average price");
  let filledValue = n(i.filledValue, "filled value");
  if (filledValue === null && averageValue !== null && filled > 0)
    filledValue = round(averageValue * filled);
  if (filledValue === null && filled === 0) filledValue = 0;
  const average =
    filled > 0
      ? averageValue !== null && averageValue > 0
        ? averageValue
        : filledValue !== null
          ? filledValue / filled
          : null
      : null;
  return {
    key: exchange + ":" + i.symbol + ":" + i.id,
    exchange,
    orderId: String(i.id),
    clientOrderId:
      i.clientId === undefined || i.clientId === null || i.clientId === ""
        ? null
        : String(i.clientId),
    createdAt: iso(i.time, exchange),
    updatedAt:
      i.updated === undefined || i.updated === null || i.updated === ""
        ? null
        : iso(i.updated, exchange),
    symbol: i.symbol,
    side,
    type: i.type.toLowerCase(),
    status: statusOf(i.status, filled),
    exchangeStatus: i.status,
    price: n(i.price, "price"),
    quantity,
    quoteQuantity: n(i.quoteQuantity, "quote quantity"),
    filledQuantity: filled,
    filledValue,
    averagePrice: average === null ? null : round(average),
    filledPercent:
      quantity !== null && quantity > 0
        ? Number(((filled / quantity) * 100).toFixed(2))
        : null,
  };
}

function windows(q: Query, days: number): Array<[number, number]> {
  const result: Array<[number, number]> = [];
  for (let from = q.start; from <= q.end; from += days * DAY)
    result.push([from, Math.min(q.end, from + days * DAY - 1)]);
  return result;
}

function completedStatus(cancelled: boolean): string {
  return cancelled ? "cancelled" : "filled";
}

export async function fetchOrders(
  exchange: Exchange,
  q: Query,
): Promise<Result> {
  const orders: Order[] = [];
  const warnings: string[] = [];
  const add = (i: Input): void => {
    const order = normalise(exchange, i);
    const time = Date.parse(order.createdAt);
    if (time >= q.start && time <= q.end) orders.push(order);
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
  const retention = (days: number): void => {
    if (q.start < Date.now() - days * DAY)
      throw new Error(
        exchange + ": this query is limited to the last " + days + " days.",
      );
  };

  switch (exchange) {
    case "hyperliquid": {
      const c = new HyperliquidClient(undefined, options);
      const user = env("HYPERLIQUID_ACCOUNT_ADDRESS").toLowerCase();
      const [history, current] = await Promise.all([
        c.getOrderHistory({ user }),
        c.getFrontendOpenOrders({ user }),
      ]);
      // Historical rows are newest first. Add current open orders before history.
      const seen = new Set<number>();
      const rows = [
        ...history,
        ...current
          .filter((o) => !history.some((h) => h.order.oid === o.oid))
          .map((order) => ({
            order,
            status: "open",
            statusTimestamp: order.timestamp,
          })),
      ];
      const spot = new Map<string, string>();
      if (
        rows.some(
          (r) => r.order.coin.startsWith("@") || r.order.coin.includes("/"),
        )
      ) {
        const meta = await c.getSpotMetadata();
        const tokens = new Map(meta.tokens.map((t) => [t.index, t.name]));
        for (const pair of meta.universe) {
          const base = tokens.get(pair.tokens[0]);
          const quote = tokens.get(pair.tokens[1]);
          if (base && quote) {
            spot.set(pair.name, base + "/" + quote);
            spot.set("@" + pair.index, base + "/" + quote);
          }
        }
      }
      for (const r of rows) {
        const o = r.order;
        if (seen.has(o.oid)) continue;
        seen.add(o.oid);
        add({
          id: o.oid,
          clientId: o.cloid,
          time: o.timestamp,
          updated: r.statusTimestamp,
          symbol: spot.get(o.coin) ?? o.coin,
          side: o.side === "B" ? "buy" : "sell",
          type: o.orderType,
          status: r.status,
          price: o.limitPx,
          quantity: o.origSz,
          filled: Math.max(0, round(Number(o.origSz) - Number(o.sz))),
        });
      }
      if (history.length >= 2000) {
        const oldest = Math.min(...history.map((h) => h.statusTimestamp));
        if (oldest > q.start)
          warnings.push(
            "hyperliquid: the exchange returned its limit of 2000 recent status changes; use --archive to retain earlier downloads.",
          );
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
            const batch = await c.getAllOrders(
              fromId === undefined
                ? { symbol, startTime: from, endTime: to, limit: 1000 }
                : { symbol, orderId: fromId, limit: 1000 },
            );
            for (const o of batch) {
              if (o.time < from || o.time > to) continue;
              const quoteOnly =
                Number(o.origQty) === 0 && Number(o.origQuoteOrderQty) > 0;
              add({
                id: o.orderId,
                clientId: o.clientOrderId,
                time: o.time,
                updated: o.updateTime,
                symbol: o.symbol,
                side: o.side,
                type: o.type,
                status: o.status,
                price: o.price,
                quantity: quoteOnly ? null : o.origQty,
                quoteQuantity: quoteOnly ? o.origQuoteOrderQty : null,
                filled: o.executedQty,
                filledValue: o.cummulativeQuoteQty,
              });
            }
            const last = batch.reduce<(typeof batch)[number] | undefined>(
              (a, b) => (!a || b.orderId > a.orderId ? b : a),
              undefined,
            );
            if (batch.length < 1000 || !last || batch.some((o) => o.time > to))
              break;
            fromId = last.orderId + 1;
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
      type Category = "spot" | "linear" | "inverse";
      const categories: Category[] = q.derivatives
        ? ["spot", "linear", "inverse"]
        : ["spot"];
      // Bybit omits recent cancelled, rejected and deactivated orders from the default response.
      const statuses = [
        undefined,
        "Cancelled",
        "Rejected",
        "Deactivated",
      ] as const;
      for (const category of categories) {
        for (const [from, to] of windows(q, 7)) {
          for (const orderStatus of statuses) {
            let cursor: string | undefined;
            const cursors = new Set<string>();
            for (let page = 0; page < q.pages; page++) {
              const params: NonNullable<
                Parameters<BybitClient["getHistoricOrders"]>[0]
              > = {
                category,
                startTime: from,
                endTime: to,
                limit: 50,
                ...(category === "linear" ? { settleCoin: "USDT" } : {}),
                ...(orderStatus ? { orderStatus } : {}),
                ...(cursor ? { cursor } : {}),
              };
              const r = await c.getHistoricOrders(params);
              check(r.retCode === 0, r.retMsg);
              for (const o of r.result.list) {
                const quoteOnly =
                  o.marketUnit === "quoteCoin" ||
                  (category === "spot" &&
                    o.side === "Buy" &&
                    o.orderType === "Market" &&
                    o.marketUnit !== "baseCoin");
                add({
                  id: o.orderId,
                  clientId: o.orderLinkId,
                  time: o.createdTime,
                  updated: o.updatedTime,
                  symbol: o.symbol,
                  side: o.side,
                  type: o.orderType,
                  status: o.orderStatus,
                  price: o.price,
                  quantity: quoteOnly ? null : o.qty,
                  quoteQuantity: quoteOnly ? o.qty : null,
                  filled: o.cumExecQty,
                  filledValue: o.cumExecValue,
                  average: o.avgPrice,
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
      }
      break;
    }
    case "okx": {
      retention(90);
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
          const batch = await c.getOrderHistoryArchive({
            instType,
            begin: String(q.start),
            end: String(q.end),
            limit: "100",
            ...(after ? { after } : {}),
          });
          for (const o of batch) {
            const quoteOnly =
              o.instType === "SPOT" &&
              o.ordType === "market" &&
              (o.tgtCcy === "quote_ccy" || (!o.tgtCcy && o.side === "buy"));
            add({
              id: o.ordId,
              clientId: o.clOrdId,
              time: o.cTime,
              updated: o.uTime,
              symbol: o.instId,
              side: o.side,
              type: o.ordType,
              status: o.state,
              price: o.px,
              quantity: quoteOnly ? null : o.sz,
              quoteQuantity: quoteOnly ? o.sz : null,
              filled: o.accFillSz || 0,
              average: o.avgPx,
            });
          }
          const last = batch[batch.length - 1];
          if (batch.length < 100 || !last) break;
          if (after === last.ordId) throw new Error("OKX repeated a cursor.");
          after = last.ordId;
          if (page === q.pages - 1) limit(instType);
        }
      }
      break;
    }
    case "bitget": {
      retention(90);
      const c = new BitgetClient(
        {
          apiKey: env("BITGET_API_KEY"),
          apiSecret: env("BITGET_API_SECRET"),
          apiPass: env("BITGET_API_PASSPHRASE"),
        },
        options,
      );
      for (const [from, to] of windows(q, 30)) {
        let cursor: string | undefined;
        for (let page = 0; page < q.pages; page++) {
          const r = await c.getSpotHistoricOrders({
            startTime: String(from),
            endTime: String(to),
            limit: "100",
            ...(cursor ? { idLessThan: cursor } : {}),
          });
          check(r.code === "00000", r.msg);
          for (const o of r.data) {
            const quoteOnly = o.orderType === "market" && o.side === "buy";
            add({
              id: o.orderId,
              clientId: o.clientOid,
              time: o.cTime,
              updated: o.uTime,
              symbol: o.symbol,
              side: o.side,
              type: o.orderType,
              status: o.status,
              price: o.price,
              quantity: quoteOnly ? null : o.size,
              quoteQuantity: quoteOnly ? o.size : null,
              filled: o.baseVolume || 0,
              filledValue: o.quoteVolume || 0,
              average: o.priceAvg,
            });
          }
          const last = r.data[r.data.length - 1];
          if (r.data.length < 100 || !last) break;
          if (cursor === last.orderId)
            throw new Error("Bitget repeated a cursor.");
          cursor = last.orderId;
          if (page === q.pages - 1) limit();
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
            const r = await c.getHFCompletedOrders({
              symbol,
              startAt: from,
              endAt: to,
              limit: 100,
              ...(lastId !== undefined ? { lastId } : {}),
            });
            check(r.code === "200000");
            for (const o of r.data.items) {
              const quoteOnly =
                o.type === "market" &&
                Number(o.funds) > 0 &&
                (!o.size || Number(o.size) === 0);
              add({
                id: o.id,
                clientId: o.clientOid,
                time: o.createdAt,
                updated: o.lastUpdatedAt,
                symbol: o.symbol,
                side: o.side,
                type: o.type,
                status: completedStatus(o.cancelExist),
                price: o.price,
                quantity: quoteOnly ? null : o.size,
                quoteQuantity: quoteOnly ? o.funds : null,
                filled: o.dealSize || 0,
                filledValue: o.dealFunds || 0,
              });
            }
            if (r.data.items.length < 100) break;
            const next = r.data.lastId;
            if (next === undefined || next === -1 || next === lastId)
              throw new Error("KuCoin did not return a new order cursor.");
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
      for (const p of q.pairs) {
        const symbol = p.base + "_" + p.quote;
        for (const status of ["open", "finished"] as const) {
          // Gate.io does not apply time filters to open orders; apply them locally.
          const ranges =
            status === "open"
              ? [[q.start, q.end] as [number, number]]
              : windows(q, 7);
          for (const [from, to] of ranges) {
            for (let page = 0; page < q.pages; page++) {
              const batch = await c.getSpotOrders({
                currency_pair: symbol,
                status,
                account: "spot",
                limit: 100,
                page: page + 1,
                ...(status === "finished"
                  ? { from: Math.floor(from / 1000), to: Math.ceil(to / 1000) }
                  : {}),
              });
              for (const o of batch) {
                if (!o.id)
                  throw new Error("Gate.io returned an order without an ID.");
                const created =
                  o.create_time_ms ?? Number(o.create_time) * 1000;
                const quoteOnly = o.type === "market" && o.side === "buy";
                const filled =
                  o.filled_amount ??
                  String(
                    Math.max(0, round(Number(o.amount) - Number(o.left ?? 0))),
                  );
                add({
                  id: o.id,
                  clientId: o.text,
                  time: created,
                  updated:
                    o.update_time_ms ??
                    (o.update_time ? Number(o.update_time) * 1000 : null),
                  symbol: o.currency_pair,
                  side: o.side,
                  type: o.type ?? "limit",
                  status: o.status ?? (status === "open" ? "open" : "other"),
                  price: o.price,
                  quantity: quoteOnly ? null : o.amount,
                  quoteQuantity: quoteOnly ? o.amount : null,
                  filled,
                  filledValue: o.filled_total,
                  average: o.avg_deal_price,
                });
              }
              if (batch.length < 100) break;
              if (page === q.pages - 1) limit(symbol);
            }
          }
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
      const productTypes = q.derivatives
        ? (["SPOT", "FUTURE"] as const)
        : (["SPOT"] as const);
      const statusGroups = [
        ["OPEN"],
        [
          "FILLED",
          "CANCELLED",
          "EXPIRED",
          "FAILED",
          "QUEUED",
          "CANCEL_QUEUED",
          "EDIT_QUEUED",
          "PENDING",
        ],
      ];
      for (const productType of productTypes) {
        for (const group of statusGroups) {
          let cursor: string | undefined;
          const cursors = new Set<string>();
          for (let page = 0; page < q.pages; page++) {
            const r = await c.getOrders({
              product_type: productType,
              order_status: group,
              limit: 100,
              ...(group[0] === "OPEN"
                ? {}
                : {
                    start_date: new Date(q.start).toISOString(),
                    end_date: new Date(q.end).toISOString(),
                  }),
              ...(cursor ? { cursor } : {}),
            });
            for (const o of r.orders) {
              const cfg = o.order_configuration;
              const config =
                cfg.market_market_ioc ??
                cfg.sor_limit_ioc ??
                cfg.limit_limit_gtc ??
                cfg.limit_limit_gtd ??
                cfg.limit_limit_fok ??
                cfg.twap_limit_gtd ??
                cfg.stop_limit_stop_limit_gtc ??
                cfg.stop_limit_stop_limit_gtd ??
                cfg.trigger_bracket_gtc ??
                cfg.trigger_bracket_gtd;
              const quantity =
                config && "base_size" in config ? config.base_size : undefined;
              const quoteQuantity =
                config && "quote_size" in config
                  ? config.quote_size
                  : undefined;
              const price =
                config && "limit_price" in config
                  ? config.limit_price
                  : undefined;
              add({
                id: o.order_id,
                clientId: o.client_order_id,
                time: o.created_time,
                updated: o.last_fill_time || null,
                symbol: o.product_id,
                side: o.side,
                type: o.order_type,
                status: o.status === "FAILED" ? "rejected" : o.status,
                price,
                quantity: quantity || null,
                quoteQuantity:
                  !quantity && quoteQuantity ? quoteQuantity : null,
                filled: o.filled_size || 0,
                filledValue: o.filled_value || 0,
                average: o.average_filled_price,
              });
            }
            cursor = r.cursor || undefined;
            if (!r.has_next || !r.orders.length) break;
            if (!cursor || cursors.has(cursor))
              throw new Error(
                "Coinbase returned an invalid pagination cursor.",
              );
            cursors.add(cursor);
            if (page === q.pages - 1) limit(productType);
          }
        }
      }
      break;
    }
    case "kraken": {
      const c = new KrakenClient(
        { apiKey: env("KRAKEN_API_KEY"), apiSecret: env("KRAKEN_API_SECRET") },
        options,
      );
      const addKraken = (
        id: string,
        o: SpotClosedOrder | SpotOpenOrder,
      ): void => {
        add({
          id,
          clientId: o.cl_ord_id,
          time: Math.round(o.opentm * 1000),
          updated: "closetm" in o ? Math.round(o.closetm * 1000) : null,
          symbol: o.descr.pair,
          side: o.descr.type,
          type: o.descr.ordertype,
          status: o.status,
          price: o.descr.price,
          quantity: o.vol,
          filled: o.vol_exec,
          filledValue: o.cost,
          average: o.price,
        });
      };
      const open = await c.getOpenOrders();
      check(open.error.length === 0, open.error.join(", "));
      for (const [id, o] of Object.entries(open.result.open)) addKraken(id, o);
      let offset = 0;
      for (let page = 0; page < q.pages; page++) {
        await sleep(1500);
        const r = await c.getClosedOrders({
          start: Math.floor(q.start / 1000),
          end: Math.ceil(q.end / 1000),
          closetime: "open",
          ofs: offset,
        });
        check(r.error.length === 0, r.error.join(", "));
        const batch = Object.entries(r.result.closed);
        for (const [id, o] of batch) addKraken(id, o);
        offset += batch.length;
        if (
          !batch.length ||
          (r.result.count !== undefined
            ? offset >= r.result.count
            : batch.length < 50)
        )
          break;
        if (page === q.pages - 1) limit();
      }
      break;
    }
    case "htx": {
      retention(180);
      const c = new HtxClient(
        { apiKey: env("HTX_API_KEY"), apiSecret: env("HTX_API_SECRET") },
        options,
      );
      for (const p of q.pairs) {
        const symbol = (p.base + p.quote).toLowerCase();
        for (const [from, to] of windows(q, 2)) {
          let cursor: string | undefined;
          for (let page = 0; page < q.pages; page++) {
            const r = await c.getOrderHistory({
              symbol,
              states: "filled,partial-canceled,canceled",
              "start-time": from,
              "end-time": to,
              size: 100,
              ...(cursor ? { from: cursor, direct: "next" as const } : {}),
            });
            check(r.status === "ok" || r.success === true, r.code);
            for (const o of r.data) {
              const type = o.type ?? "";
              const quoteOnly = type === "buy-market";
              add({
                id: o.id,
                clientId: o["client-order-id"],
                time: o["created-at"],
                updated:
                  o["updated-at"] ?? o["finished-at"] ?? o["canceled-at"],
                symbol: o.symbol.toUpperCase(),
                side: type.split("-")[0] ?? "",
                type: type.split("-").slice(1).join("-") || "unknown",
                status: o.state,
                price: o.price,
                quantity: quoteOnly ? null : o.amount,
                quoteQuantity: quoteOnly
                  ? o["market-amount"] ?? o.amount
                  : null,
                filled: o["field-amount"] || 0,
                filledValue: o["field-cash-amount"] || 0,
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
  return { orders: mergeOrders([], orders), warnings };
}

function mergeOrders(previous: Order[], incoming: Order[]): Order[] {
  const map = new Map<string, Order>();
  for (const o of [...previous, ...incoming]) {
    const old = map.get(o.key);
    if (
      old?.updatedAt &&
      o.updatedAt &&
      Date.parse(o.updatedAt) < Date.parse(old.updatedAt)
    )
      continue;
    map.set(o.key, o);
  }
  return [...map.values()].sort(
    (a, b) =>
      Date.parse(b.createdAt) - Date.parse(a.createdAt) ||
      a.key.localeCompare(b.key),
  );
}

function summarise(orders: Order[]) {
  return exchanges.flatMap((exchange) => {
    const rows = orders.filter((o) => o.exchange === exchange);
    if (!rows.length) return [];
    const count = (status: Status) =>
      rows.filter((o) => o.status === status).length;
    const closed = rows.filter(
      (o) => !["open", "partially-filled", "other"].includes(o.status),
    );
    return [
      {
        exchange,
        orders: rows.length,
        open: count("open"),
        partiallyFilled: count("partially-filled"),
        filled: count("filled"),
        cancelled: count("cancelled"),
        cancelledAfterPartialFill: rows.filter(
          (o) => o.status === "cancelled" && o.filledQuantity > 0,
        ).length,
        rejected: count("rejected"),
        expired: count("expired"),
        other: count("other"),
        closedFillRatePercent: closed.length
          ? Number(
              (
                (closed.filter((o) => o.status === "filled").length /
                  closed.length) *
                100
              ).toFixed(2),
            )
          : null,
      },
    ];
  });
}

function csv(rows: Array<Record<string, Cell>>): string {
  const first = rows[0];
  if (!first) return "";
  const columns = Object.keys(first);
  const cell = (v: Cell | undefined): string => {
    if (v === null || v === undefined) return "";
    let s = String(v);
    if (typeof v === "string" && /^[=+@-]/.test(s)) s = "'" + s;
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  return (
    [
      columns.join(","),
      ...rows.map((r) => columns.map((c) => cell(r[c])).join(",")),
    ].join("\n") + "\n"
  );
}

function isOrder(value: unknown): value is Order {
  if (!value || typeof value !== "object") return false;
  const o = value as Record<string, unknown>;
  return (
    typeof o.key === "string" &&
    typeof o.exchange === "string" &&
    exchanges.some((e) => e === o.exchange) &&
    typeof o.orderId === "string" &&
    typeof o.createdAt === "string" &&
    Number.isFinite(Date.parse(o.createdAt)) &&
    typeof o.symbol === "string" &&
    typeof o.filledQuantity === "number" &&
    typeof o.status === "string"
  );
}

async function load(file: string): Promise<Order[]> {
  const data: unknown = JSON.parse(await readFile(file, "utf8"));
  const orders =
    data && typeof data === "object" && "orders" in data
      ? data.orders
      : undefined;
  if (!Array.isArray(orders) || !orders.every(isOrder))
    throw new Error(file + " is not a JSON order export from this program.");
  return orders;
}

async function save(file: string, content: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const temp = file + "." + process.pid + ".tmp";
  await writeFile(temp, content, { mode: 0o600 });
  await chmod(temp, 0o600);
  await rename(temp, file);
}

const list = (value: string | undefined): string[] =>
  value === undefined
    ? []
    : value
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);

function date(value: string, name: string): number {
  const n = Date.parse(value);
  if (!Number.isFinite(n))
    throw new Error("--" + name + " must be an ISO date or timestamp.");
  return n;
}

function integer(value: string, name: string, max: number): number {
  const n = Number(value);
  if (!/^\d+$/.test(value) || n < 1 || n > max)
    throw new Error("--" + name + " must be an integer from 1 to " + max + ".");
  return n;
}

const statuses: Status[] = [
  "open",
  "partially-filled",
  "filled",
  "cancelled",
  "rejected",
  "expired",
  "other",
];
const help = [
  "Usage: node crypto-order-history-api.mts [download|report] [options]",
  "  --exchange all|hyperliquid,binance,...",
  "  --days 7                  Last number of days (1 to 180)",
  "  --from ISO --to ISO       Explicit UTC date range",
  "  --pairs BTC/USDT,ETH/USDT Pairs for exchanges that require a symbol",
  "  --derivatives             Also read Bybit, OKX and Coinbase derivatives",
  "  --pages 10                Maximum pages per query",
  "  --status cancelled,filled Filter normalised statuses",
  "  --symbols BTC,BTCUSDT     Filter exact native exchange symbols",
  "  --side buy|sell",
  "  --id ORDER_OR_CLIENT_ID   Find an order by either identifier",
  "  --partial                 Only terminal orders that ended partially filled",
  "  --summary                 Print counts by exchange",
  "  --archive private/archive.json  Merge downloads into a local JSON archive",
  "  --out orders.csv          Save .csv, .json or .jsonl",
  "  --input orders.json       Read a saved JSON export with report",
].join("\n");

async function main(): Promise<void> {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      exchange: { type: "string" },
      days: { type: "string" },
      from: { type: "string" },
      to: { type: "string" },
      pairs: { type: "string" },
      derivatives: { type: "boolean" },
      pages: { type: "string" },
      status: { type: "string" },
      symbols: { type: "string" },
      side: { type: "string" },
      id: { type: "string" },
      partial: { type: "boolean" },
      summary: { type: "boolean" },
      archive: { type: "string" },
      out: { type: "string" },
      input: { type: "string" },
      help: { type: "boolean" },
    },
  });
  if (v.help) {
    console.log(help);
    return;
  }
  const command = positionals[0] ?? "download";
  if (
    positionals.length > 1 ||
    (command !== "download" && command !== "report")
  )
    throw new Error("Use download or report. Run with --help for options.");
  const explicit = list(v.exchange);
  for (const e of explicit)
    if (e !== "all" && !exchanges.some((x) => x === e))
      throw new Error("Unknown exchange: " + e);
  if (explicit.includes("all") && explicit.length > 1)
    throw new Error("Use --exchange all or a list of exchanges.");
  const status = list(v.status);
  for (const s of status)
    if (!statuses.some((x) => x === s)) throw new Error("Unknown status: " + s);
  if (v.side && v.side !== "buy" && v.side !== "sell")
    throw new Error("--side must be buy or sell.");
  const symbols = new Set(list(v.symbols).map((s) => s.toUpperCase()));

  if (v.archive && v.out && resolve(v.archive) === resolve(v.out))
    throw new Error("Use different files for --archive and --out.");

  let orders: Order[] = [];
  const warnings: string[] = [];
  let range: [number, number] | undefined;

  if (command === "report") {
    if (!v.input) throw new Error("Set --input to a saved JSON export.");
    if (v.archive || v.days || v.pairs || v.pages || v.derivatives)
      throw new Error(
        "--archive, --days, --pairs, --pages and --derivatives apply only to download.",
      );
    orders = await load(v.input);
    if (v.from || v.to)
      range = [
        v.from ? date(v.from, "from") : 0,
        v.to ? date(v.to, "to") : Date.now(),
      ];
  } else {
    if (v.input) throw new Error("--input applies only to report.");
    if (v.days && (v.from || v.to))
      throw new Error("Use --days or --from and --to.");
    const end = v.to ? date(v.to, "to") : Date.now();
    const start = v.from
      ? date(v.from, "from")
      : end - integer(v.days ?? "7", "days", 180) * DAY + 1;
    range = [start, end];
    if (start > end)
      throw new Error("The start date must not be after the end date.");
    if (end > Date.now()) throw new Error("--to must not be in the future.");
    if (end - start > 180 * DAY)
      throw new Error("Choose a date range of at most 180 days.");
    const configured = (e: Exchange) =>
      credentials[e].some((name) => Boolean(process.env[name]));
    const selected = explicit.length
      ? explicit.includes("all")
        ? [...exchanges]
        : exchanges.filter((e) => explicit.includes(e))
      : exchanges.filter(configured);
    if (!selected.length)
      throw new Error(
        "Set the environment variables for at least one exchange.",
      );
    const pairs = (v.pairs === undefined ? ["BTC/USDT"] : list(v.pairs)).map(
      (p) => {
        const match = /^([A-Za-z0-9]+)\/([A-Za-z0-9]+)$/.exec(p);
        if (!match?.[1] || !match[2])
          throw new Error("Use pairs such as BTC/USDT.");
        return { base: match[1].toUpperCase(), quote: match[2].toUpperCase() };
      },
    );
    if (!pairs.length) throw new Error("Set at least one pair.");
    const q: Query = {
      start,
      end,
      pairs,
      pages: integer(v.pages ?? "10", "pages", 1000),
      derivatives: Boolean(v.derivatives),
    };
    if (v.archive && extname(v.archive).toLowerCase() !== ".json")
      throw new Error("--archive must have a .json extension.");
    const previous = v.archive
      ? await load(v.archive).catch((e: unknown) => {
          if (e instanceof Error && "code" in e && e.code === "ENOENT")
            return [];
          throw e;
        })
      : [];
    const results = await Promise.allSettled(
      selected.map((e) => fetchOrders(e, q)),
    );
    let successful = 0;
    results.forEach((r, i) => {
      if (r.status === "fulfilled") {
        successful++;
        orders = mergeOrders(orders, r.value.orders);
        warnings.push(...r.value.warnings);
      } else {
        warnings.push(String(selected[i]) + ": " + errorText(r.reason));
        process.exitCode = 1;
      }
    });
    if (!successful) throw new Error(warnings.join("\n"));
    if (v.archive)
      await save(
        v.archive,
        JSON.stringify(
          { version: 1, orders: mergeOrders(previous, orders) },
          null,
          2,
        ) + "\n",
      );
  }

  if (range && range[0] > range[1])
    throw new Error("The start date must not be after the end date.");
  orders = orders.filter((o) => {
    const time = Date.parse(o.createdAt);
    return (
      (!range || (time >= range[0] && time <= range[1])) &&
      (!explicit.length ||
        explicit.includes("all") ||
        explicit.includes(o.exchange)) &&
      (!status.length || status.includes(o.status)) &&
      (!symbols.size || symbols.has(o.symbol.toUpperCase())) &&
      (!v.side || o.side === v.side) &&
      (!v.id || o.orderId === v.id || o.clientOrderId === v.id) &&
      (!v.partial ||
        (o.filledQuantity > 0 &&
          ["cancelled", "expired", "rejected"].includes(o.status)))
    );
  });
  const summary = summarise(orders);
  const result = v.summary ? summary : orders;

  const format = v.out ? extname(v.out).toLowerCase() : ".json";
  let content: string;
  if (format === ".csv") content = csv(result);
  else if (format === ".jsonl")
    content = result.map((r) => JSON.stringify(r) + "\n").join("");
  else if (format === ".json")
    content =
      JSON.stringify(
        v.summary ? { summary, warnings } : { version: 1, orders, warnings },
        null,
        2,
      ) + "\n";
  else throw new Error("--out must end in .csv, .json or .jsonl.");
  if (v.out) {
    await save(v.out, content);
    console.error("Saved " + result.length + " row(s) to " + v.out + ".");
    for (const w of warnings) console.error(w);
  } else {
    process.stdout.write(content);
    for (const w of warnings) console.error(w);
  }
}

main().catch((e: unknown) => {
  console.error(errorText(e));
  process.exitCode = 1;
});
