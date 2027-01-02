import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { CBAdvancedTradeClient, WebsocketClient, WS_KEY_MAP, type GetAdvTradePublicProductCandlesRequest, type SubmitAdvTradeOrderRequest, type WsTopicRequest } from "coinbase-api";

type Cell = string | number | boolean | null;
type Row = Record<string, Cell>;
interface Level { price: number; size: number; }
interface Book { time: string; bids: Level[]; asks: Level[]; }
interface Market {
  symbol: string;
  base: string;
  quote: string;
  tickSize: string;
  quantityStep: string;
  quoteStep: string;
  minQuantity: number;
  minValue: number;
  maxLimitQuantity: number | null;
  maxMarketQuantity: number | null;
}
interface Ticker {
  symbol: string;
  lastPrice: number | null;
  bid: number | null;
  ask: number | null;
  changePercent24h: number | null;
  volume24h: number | null;
  turnover24h: number | null;
}
interface Candle {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  turnover: number | null;
  closed: boolean;
}
interface PublicTrade {
  id: string;
  time: string;
  side: string;
  price: number;
  quantity: number;
}
interface Balance {
  asset: string;
  available: number;
  locked: number;
}
interface OrderRequest {
  side: "buy" | "sell";
  type: "limit" | "post-only" | "market" | "ioc";
  quantity: string;
  price?: string;
  unit: "base" | "quote";
  clientOrderId: string;
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    symbol: { type: "string", default: "BTC-USD" },
    quote: { type: "string", default: "USD" },
    search: { type: "string" },
    interval: { type: "string", default: "1h" },
    limit: { type: "string" },
    sort: { type: "string", default: "turnover" },
    side: { type: "string" },
    type: { type: "string", default: "limit" },
    price: { type: "string" },
    quantity: { type: "string" },
    "quote-amount": { type: "string" },
    "client-order-id": { type: "string" },
    format: { type: "string", default: "table" },
    out: { type: "string" },
    port: { type: "string", default: "8788" },
    seconds: { type: "string", default: "60" },
    send: { type: "boolean", default: false },
    help: { type: "boolean", default: false },
  },
});

const symbol = (values.symbol ?? "BTC-USD").toUpperCase();
const command = positionals[0] ?? "help";

function numeric(value: string | number | null | undefined): number | null {
  if (value === undefined || value === null || String(value).trim() === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}
function required(value: string | undefined, name: string): string {
  if (!value) throw new Error("Missing " + name + ".");
  return value;
}
function integer(value: string, name: string, max: number): number {
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < 1 || n > max) {
    throw new Error("--" + name + " must be an integer between 1 and " + max + ".");
  }
  return n;
}
function bounded(max: number, fallback: number): number {
  return values.limit === undefined ? Math.min(max, fallback) : integer(values.limit, "limit", max);
}
function iso(value: string | number): string {
  return new Date(Number(value)).toISOString();
}
function levels(rows: ReadonlyArray<ReadonlyArray<string | number>>): Level[] {
  return rows.map((r) => ({ price: Number(r[0]), size: Number(r[1]) }))
    .filter((l) => l.price > 0 && l.size > 0);
}
function decimal(value: string): { units: bigint; scale: number } {
  if (!/^\d+(\.\d+)?$/.test(value) || value.length > 40) {
    throw new Error("Invalid decimal value: " + value);
  }
  const [whole = "0", fraction = ""] = value.split(".");
  return { units: BigInt(whole + fraction), scale: fraction.length };
}
function round(value: string, step: string, mode: "down" | "up" = "down"): string {
  const v = decimal(value);
  const s = decimal(step);
  if (v.units <= 0n) throw new Error("Prices and quantities must be greater than zero.");
  const scale = Math.max(v.scale, s.scale);
  const a = v.units * 10n ** BigInt(scale - v.scale);
  const b = s.units * 10n ** BigInt(scale - s.scale);
  if (b <= 0n) throw new Error("Invalid exchange increment: " + step);
  const count = mode === "up" ? (a + b - 1n) / b : a / b;
  const digits = (count * b).toString().padStart(scale + 1, "0");
  if (scale === 0) return digits;
  const fraction = digits.slice(-scale).replace(/0+$/, "");
  return digits.slice(0, -scale) + (fraction ? "." + fraction : "");
}

const intervals: Record<string, number> = {
  "1m": 60_000,
  "5m": 300_000,
  "15m": 900_000,
  "30m": 1_800_000,
  "1h": 3_600_000,
  "4h": 14_400_000,
  "1d": 86_400_000,
};

interface Update {
  ticker?: { lastPrice?: number | null; volume24h?: number | null };
  book?: { bids: Level[]; asks: Level[]; removedBids?: number[]; removedAsks?: number[]; snapshot: boolean };
  trades?: PublicTrade[];
  candle?: Candle;
}
type Emit = (update: Update) => void;

const publicClient = new CBAdvancedTradeClient();
let privateClient: CBAdvancedTradeClient | undefined;
function authenticated(): CBAdvancedTradeClient {
  privateClient ??= new CBAdvancedTradeClient({
    apiKey: required(process.env.COINBASE_API_KEY, "COINBASE_API_KEY"),
    apiSecret: required(process.env.COINBASE_API_SECRET, "COINBASE_API_SECRET"),
  });
  return privateClient;
}
type Product = Awaited<ReturnType<CBAdvancedTradeClient["getPublicProducts"]>>["products"][number];
type CoinbaseOrder = Awaited<ReturnType<CBAdvancedTradeClient["getOrder"]>>["order"];
const productCache = new Map<string, Promise<Product[]>>();
function products(filter?: string): Promise<Product[]> {
  const key = filter ?? "";
  let pending = productCache.get(key);
  if (!pending) {
    pending = (async () => {
      const result: Product[] = [];
      if (filter) {
        const page = await publicClient.getPublicProducts({ product_type: "SPOT", product_ids: [filter] });
        return page.products;
      }
      const pageSize = 1000;
      for (let offset = 0; ; offset += pageSize) {
        const page = await publicClient.getPublicProducts({
          product_type: "SPOT", limit: pageSize, offset,
        });
        result.push(...page.products);
        if (page.products.length < pageSize) return result;
      }
    })();
    productCache.set(key, pending);
  }
  return pending;
}
async function readMarkets(filter?: string): Promise<Market[]> {
  return (await products(filter))
    .filter((m) => m.product_type === "SPOT" && m.status === "online" &&
      !m.is_disabled && !m.trading_disabled && !m.cancel_only && !m.view_only)
    .map((m) => ({
      symbol: m.product_id, base: m.base_currency_id, quote: m.quote_currency_id,
      tickSize: m.price_increment || m.quote_increment,
      quantityStep: m.base_increment,
      quoteStep: m.quote_increment,
      minQuantity: numeric(m.base_min_size) ?? 0,
      minValue: numeric(m.quote_min_size) ?? 0,
      maxLimitQuantity: numeric(m.base_max_size),
      maxMarketQuantity: numeric(m.base_max_size),
    }));
}
async function readTickers(filter?: string): Promise<Ticker[]> {
  const list = (await products(filter)).filter((m) => m.product_type === "SPOT");
  const result: Ticker[] = list.map((m) => ({
    symbol: m.product_id, lastPrice: numeric(m.price),
    bid: null, ask: null,
    changePercent24h: numeric(m.price_percentage_change_24h),
    volume24h: numeric(m.volume_24h),
    turnover24h: numeric(m.approximate_quote_24h_volume) ??
      (numeric(m.price) !== null && numeric(m.volume_24h) !== null ? Number(m.price) * Number(m.volume_24h) : null),
  }));
  if (filter) {
    const book = await readBook(filter);
    for (const t of result) {
      t.bid = book.bids[0]?.price ?? null;
      t.ask = book.asks[0]?.price ?? null;
    }
  }
  return result;
}
async function readBook(pair: string): Promise<Book> {
  const { pricebook } = await publicClient.getPublicProductBook({ product_id: pair, limit: 50 });
  return {
    time: new Date(pricebook.time).toISOString(),
    bids: levels(pricebook.bids.map((l) => [l.price, l.size])).sort((a, b) => b.price - a.price),
    asks: levels(pricebook.asks.map((l) => [l.price, l.size])).sort((a, b) => a.price - b.price),
  };
}
async function readTrades(pair: string, limit: number): Promise<PublicTrade[]> {
  const result = await publicClient.getPublicMarketTrades({ product_id: pair, limit });
  return result.trades.map((t) => ({
    id: t.trade_id, time: new Date(t.time).toISOString(), side: t.side.toLowerCase(),
    price: Number(t.price), quantity: Number(t.size),
  })).sort((a, b) => b.time.localeCompare(a.time));
}
const candleIntervals: Record<string, GetAdvTradePublicProductCandlesRequest["granularity"]> = {
  "1m": "ONE_MINUTE", "5m": "FIVE_MINUTE", "15m": "FIFTEEN_MINUTE",
  "30m": "THIRTY_MINUTE", "1h": "ONE_HOUR", "4h": "FOUR_HOUR", "1d": "ONE_DAY",
};
async function readCandles(pair: string, interval: string, limit: number): Promise<Candle[]> {
  const code = candleIntervals[interval];
  const duration = intervals[interval];
  if (!code || !duration) throw new Error("Unsupported interval: " + interval);
  const rows = new Map<number, Candle>();
  let end = Math.floor(Date.now() / duration) * duration;
  // Coinbase omits intervals with no trades. Bound the search to twice the requested range.
  let scanned = 0;
  while (rows.size < limit && scanned < limit * 2 + 300) {
    const size = Math.min(300, Math.max(1, limit - rows.size));
    const start = end - (size - 1) * duration;
    const result = await publicClient.getPublicProductCandles({
      product_id: pair,
      start: String(start / 1000),
      end: String(end / 1000),
      granularity: code,
    });
    for (const c of result.candles) {
      const time = Number(c.start) * 1000;
      if (time < start || time > end) continue;
      rows.set(time, {
        time: iso(time), open: Number(c.open), high: Number(c.high),
        low: Number(c.low), close: Number(c.close), volume: Number(c.volume),
        turnover: null, closed: time + duration <= Date.now(),
      });
    }
    scanned += size;
    end = start - duration;
  }
  return [...rows].sort((a, b) => a[0] - b[0]).slice(-limit).map((entry) => entry[1]);
}
interface SavedOrder {
  orderId: string;
  clientOrderId: string;
  symbol: string;
  side: string;
  type: string;
  price: string;
  quantity: string;
  filled: number;
  averagePrice: number | null;
  status: string;
  open: boolean;
  time: string;
}
function orderRow(o: CoinbaseOrder): SavedOrder {
  const cfg = o.order_configuration;
  const limit = cfg.limit_limit_gtc ?? cfg.limit_limit_gtd ?? cfg.limit_limit_fok ?? cfg.sor_limit_ioc;
  const marketOrder = cfg.market_market_ioc;
  return {
    orderId: o.order_id, clientOrderId: o.client_order_id, symbol: o.product_id,
    side: o.side.toLowerCase(), type: o.order_type.toLowerCase(),
    price: limit?.limit_price ?? "",
    quantity: limit?.base_size ?? marketOrder?.base_size ?? marketOrder?.quote_size ?? "",
    filled: Number(o.filled_size || 0),
    averagePrice: numeric(o.average_filled_price), status: o.status,
    open: ["OPEN", "PENDING", "QUEUED", "CANCEL_QUEUED", "EDIT_QUEUED"].includes(o.status),
    time: new Date(o.created_time).toISOString(),
  };
}
async function readAccount(pair: string): Promise<{ balances: Balance[]; openOrders: SavedOrder[] }> {
  const c = authenticated();
  const totals = new Map<string, Balance>();
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await c.getAccounts({ limit: 250, ...(cursor ? { cursor } : {}) });
    for (const a of page.accounts) {
      const current = totals.get(a.currency) ?? { asset: a.currency, available: 0, locked: 0 };
      current.available += Number(a.available_balance.value || 0);
      current.locked += Number(a.hold.value || 0);
      totals.set(a.currency, current);
    }
    cursor = page.has_next ? page.cursor : undefined;
    if (page.has_next && !cursor) throw new Error("Coinbase reported another account page without a cursor.");
    if (cursor) {
      if (seen.has(cursor)) throw new Error("Coinbase account pagination did not advance.");
      seen.add(cursor);
    }
  } while (cursor);
  const orders = await c.getOrders({
    product_ids: [pair], product_type: "SPOT",
    order_status: ["OPEN", "PENDING", "QUEUED"], limit: 50,
  });
  return {
    balances: [...totals.values()],
    openOrders: orders.orders.map(orderRow).filter((o) => o.open),
  };
}
async function readHistory(pair: string, limit: number): Promise<Row[]> {
  const result = await authenticated().getFills({ product_ids: [pair], limit, sort_by: "TRADE_TIME" });
  return result.fills.map((e) => ({
    id: e.entry_id || e.trade_id, time: new Date(e.trade_time).toISOString(),
    orderId: e.order_id, symbol: e.product_id,
    side: e.side.toLowerCase(), price: Number(e.price),
    quantity: Number(e.size), sizeInQuote: e.size_in_quote,
    maker: e.liquidity_indicator.toUpperCase() === "MAKER",
  })).sort((a, b) => b.time.localeCompare(a.time));
}
async function placeOrder(pair: string, r: OrderRequest): Promise<unknown> {
  let configuration: SubmitAdvTradeOrderRequest["order_configuration"];
  if (r.type === "market") {
    configuration = {
      market_market_ioc: r.unit === "quote" ? { quote_size: r.quantity } : { base_size: r.quantity },
    };
  } else if (r.type === "ioc") {
    configuration = { sor_limit_ioc: { base_size: r.quantity, limit_price: required(r.price, "price") } };
  } else {
    configuration = {
      limit_limit_gtc: {
        base_size: r.quantity, limit_price: required(r.price, "price"),
        post_only: r.type === "post-only",
      },
    };
  }
  const product = (await products(pair)).find((p) => p.product_id === pair);
  if (product?.limit_only && r.type === "market") throw new Error(pair + " currently accepts only limit orders.");
  if (product?.post_only && r.type !== "post-only") throw new Error(pair + " currently accepts only post-only orders.");
  const order: SubmitAdvTradeOrderRequest = {
    client_order_id: r.clientOrderId,
    product_id: pair,
    side: r.side === "buy" ? "BUY" : "SELL",
    order_configuration: configuration,
  };
  const c = authenticated();
  const preview = await c.previewOrder({
    product_id: pair, side: order.side, order_configuration: configuration,
  });
  if (preview.errs.length > 0) throw new Error("Coinbase rejected the order preview: " + preview.errs.join(", "));
  if (preview.preview_id) order.preview_id = preview.preview_id;
  const response = await c.submitOrder(order);
  if (!response.success || !response.success_response) {
    const e = response.error_response;
    throw new Error("Coinbase rejected the order: " + (e?.message || e?.new_order_failure_reason || e?.error || "unknown error"));
  }
  return response.success_response;
}
async function findOrder(pair: string, id: string): Promise<SavedOrder | null> {
  const c = authenticated();
  let cursor: string | undefined;
  const seen = new Set<string>();
  do {
    const page = await c.getOrders({
      product_ids: [pair], product_type: "SPOT", limit: 100,
      ...(cursor ? { cursor } : {}),
    });
    const found = page.orders.find((o) => o.client_order_id === id && o.product_id === pair);
    if (found) return orderRow(found);
    cursor = page.has_next ? page.cursor : undefined;
    if (page.has_next && !cursor) throw new Error("Coinbase reported another order page without a cursor.");
    if (cursor) {
      if (seen.has(cursor)) throw new Error("Coinbase order pagination did not advance.");
      seen.add(cursor);
    }
  } while (cursor);
  return null;
}
async function existingOrder(pair: string, id: string): Promise<SavedOrder> {
  const found = await findOrder(pair, id);
  if (!found) throw new Error("No Coinbase order found for client order ID " + id + ".");
  return found;
}
async function amend(pair: string, id: string, price: string, quantity: string): Promise<unknown> {
  const found = await existingOrder(pair, id);
  const response = await authenticated().updateOrder({ order_id: found.orderId, price, size: quantity });
  if (!response.success) {
    throw new Error("Coinbase amendment failed: " +
      (response.error_response?.error_details || response.error_response?.edit_order_failure_reason || "unknown error"));
  }
  return response.success_response ?? { order_id: found.orderId };
}
async function cancel(pair: string, id: string): Promise<unknown> {
  const found = await existingOrder(pair, id);
  const response = await authenticated().cancelOrders({ order_ids: [found.orderId] });
  const result = response.results.find((r) => r.order_id === found.orderId);
  if (!result?.success) throw new Error("Coinbase cancellation failed: " + (result?.failure_reason || "no result returned"));
  return result;
}
const fiveMinute = new Map<number, Candle>();
function connectLive(interval: string, emit: Emit, reset: () => void, fail: (error: unknown) => void): { close(): void } {
  const duration = intervals[interval];
  if (!duration) throw new Error("Unsupported interval: " + interval);
  const ws = new WebsocketClient();
  let closed = false;
  ws.on("update", (message: unknown) => {
    if (closed || !record(message) || !Array.isArray(message.events)) return;
    for (const event of message.events) {
      if (!record(event)) continue;
      if (message.channel === "ticker" && Array.isArray(event.tickers)) {
        for (const t of event.tickers) {
          if (record(t) && t.product_id === symbol) {
            emit({ ticker: { lastPrice: numeric(field(t, "price")), volume24h: numeric(field(t, "volume_24_h")) } });
          }
        }
      } else if (message.channel === "l2_data" && event.product_id === symbol && Array.isArray(event.updates)) {
        const bidRows: Array<Array<string | number>> = [];
        const askRows: Array<Array<string | number>> = [];
        for (const u of event.updates) {
          if (!record(u)) continue;
          const price = field(u, "price_level");
          const size = field(u, "new_quantity");
          if (price === undefined || size === undefined) continue;
          if (u.side === "bid" || u.side === "buy") bidRows.push([price, size]);
          else if (u.side === "offer" || u.side === "sell" || u.side === "ask") askRows.push([price, size]);
        }
        emit({ book: bookUpdate(bidRows, askRows, event.type === "snapshot") });
      } else if (message.channel === "market_trades" && event.type !== "snapshot" && Array.isArray(event.trades)) {
        const trades: PublicTrade[] = [];
        for (const t of event.trades) {
          if (!record(t) || t.product_id !== symbol) continue;
          trades.push({
            id: String(field(t, "trade_id") ?? ""),
            time: new Date(String(field(t, "time") ?? "")).toISOString(),
            side: String(field(t, "side") ?? "").toLowerCase(),
            price: Number(field(t, "price")), quantity: Number(field(t, "size")),
          });
        }
        trades.sort((a, b) => a.time.localeCompare(b.time));
        if (trades.length) emit({ trades });
      } else if (message.channel === "candles" && Array.isArray(event.candles)) {
        // Coinbase supplies five-minute candles. Aggregate them into the selected interval.
        for (const c of event.candles) {
          if (!record(c) || c.product_id !== symbol) continue;
          const start = Number(field(c, "start")) * 1000;
          if (!Number.isFinite(start)) continue;
          fiveMinute.set(start, {
            time: iso(start), open: Number(field(c, "open")), high: Number(field(c, "high")),
            low: Number(field(c, "low")), close: Number(field(c, "close")),
            volume: Number(field(c, "volume")), turnover: null, closed: false,
          });
        }
        const latest = Math.max(...[...fiveMinute.keys()].slice(-1000));
        if (!Number.isFinite(latest)) continue;
        const bucket = Math.floor(latest / duration) * duration;
        const group = [...fiveMinute].sort((a, b) => a[0] - b[0])
          .filter(([time]) => time >= bucket && time < bucket + duration).map((entry) => entry[1]);
        const first = group[0];
        const last = group.at(-1);
        if (first && last) {
          emit({ candle: {
            time: iso(bucket), open: first.open,
            high: Math.max(...group.map((c) => c.high)),
            low: Math.min(...group.map((c) => c.low)),
            close: last.close, volume: group.reduce((sum, c) => sum + c.volume, 0),
            turnover: null, closed: bucket + duration <= Date.now(),
          } });
        }
        for (const time of fiveMinute.keys()) {
          if (time < bucket - duration) fiveMinute.delete(time);
        }
      }
    }
  });
  ws.on("reconnected", () => {
    fiveMinute.clear();
    reset();
  });
  ws.on("exception", (error: unknown) => { if (!closed) fail(error); });
  const product_ids = [symbol];
  const subscriptions: WsTopicRequest[] = [
    { topic: "ticker", payload: { product_ids } },
    { topic: "level2", payload: { product_ids } },
    { topic: "market_trades", payload: { product_ids } },
    { topic: "heartbeats" },
  ];
  const cleanup: Array<() => void> = [];
  if (interval === "1m") {
    let polling = false;
    const refresh = async () => {
      if (polling || closed) return;
      polling = true;
      try {
        const candles = await readCandles(symbol, "1m", 1);
        const current = candles.at(-1);
        if (current && !closed) emit({ candle: current });
      } catch (error) {
        if (!closed) fail(error);
      } finally {
        polling = false;
      }
    };
    const timer = setInterval(() => { void refresh(); }, 5000);
    void refresh();
    cleanup.push(() => clearInterval(timer));
  } else {
    subscriptions.push({ topic: "candles", payload: { product_ids } });
  }
  try {
    ws.subscribe(subscriptions, WS_KEY_MAP.advTradeMarketData);
  } catch (error) {
    closed = true;
    for (const fn of cleanup) fn();
    ws.closeAll();
    throw error;
  }
  return { close() { closed = true; for (const fn of cleanup) fn(); ws.closeAll(); } };
}


async function loadMarkets(filter?: string): Promise<{ markets: Market[]; tickers: Ticker[] }> {
  const [markets, tickers] = await Promise.all([readMarkets(filter), readTickers(filter)]);
  return { markets, tickers };
}
async function market(): Promise<Market> {
  const found = (await readMarkets(symbol)).find((m) => m.symbol === symbol);
  if (!found) throw new Error(symbol + " is not an active Coinbase Spot pair.");
  return found;
}

function depth(rows: Level[], mid: number | null): LevelAndValue[] {
  let quantity = 0;
  let value = 0;
  return rows.map((row) => {
    quantity += row.size;
    value += row.size * row.price;
    return {
      ...row,
      cumulativeQuantity: quantity,
      cumulativeValue: value,
      distancePercent: mid ? Math.abs(row.price - mid) / mid * 100 : null,
    };
  });
}
interface LevelAndValue extends Level {
  cumulativeQuantity: number;
  cumulativeValue: number;
  distancePercent: number | null;
}
function bookSummary(book: Book) {
  const bid = book.bids[0]?.price ?? null;
  const ask = book.asks[0]?.price ?? null;
  const mid = bid !== null && ask !== null ? (bid + ask) / 2 : null;
  const bids = depth(book.bids, mid);
  const asks = depth(book.asks, mid);
  const bidValue = bids.at(-1)?.cumulativeValue ?? 0;
  const askValue = asks.at(-1)?.cumulativeValue ?? 0;
  return {
    time: book.time,
    bestBid: bid,
    bestAsk: ask,
    spread: bid !== null && ask !== null ? ask - bid : null,
    spreadBasisPoints: bid !== null && ask !== null && mid ? (ask - bid) / mid * 10_000 : null,
    bidValue,
    askValue,
    imbalance: bidValue + askValue > 0 ? (bidValue - askValue) / (bidValue + askValue) : null,
    bids,
    asks,
  };
}

function estimate(book: Book, side: "buy" | "sell", quantity: number) {
  const rows = side === "buy" ? book.asks : book.bids;
  let remaining = quantity;
  let filled = 0;
  let value = 0;
  for (const row of rows) {
    if (remaining <= 0) break;
    const used = Math.min(remaining, row.size);
    filled += used;
    value += used * row.price;
    remaining -= used;
  }
  const best = rows[0]?.price ?? null;
  const average = filled > 0 ? value / filled : null;
  return {
    symbol,
    side,
    requestedQuantity: quantity,
    filledWithinBook: filled,
    unfilledQuantity: Math.max(0, remaining),
    averagePrice: average,
    value,
    slippageBasisPoints: best && average !== null
      ? (side === "buy" ? average - best : best - average) / best * 10_000
      : null,
  };
}

async function prepareOrder(): Promise<{ request: OrderRequest; market: Market; estimate: number }> {
  const m = await market();
  const side = values.side;
  if (side !== "buy" && side !== "sell") throw new Error("Set --side buy or --side sell.");
  const type = values.type;
  if (type !== "limit" && type !== "post-only" && type !== "market" && type !== "ioc") {
    throw new Error("--type must be limit, post-only, market or ioc.");
  }
  const quoteAmount = values["quote-amount"];
  if (quoteAmount !== undefined && (type !== "market" || side !== "buy")) {
    throw new Error("--quote-amount is only available for market buys.");
  }
  if (quoteAmount !== undefined && values.quantity !== undefined) {
    throw new Error("Use either --quantity or --quote-amount.");
  }
  if (type === "market" && values.price !== undefined) {
    throw new Error("Market orders do not take --price.");
  }
  const quantity = quoteAmount !== undefined
    ? round(quoteAmount, m.quoteStep)
    : round(required(values.quantity, "--quantity"), m.quantityStep);
  const price = type === "market"
    ? undefined
    : round(required(values.price, "--price"), m.tickSize, side === "buy" ? "down" : "up");
  const q = Number(quantity);
  if (q <= 0 || (price !== undefined && Number(price) <= 0)) {
    throw new Error("The rounded price or quantity is zero. Check the pair's increments.");
  }
  let reference = price === undefined ? null : Number(price);
  if (reference === null) {
    const book = await readBook(symbol);
    reference = side === "buy" ? book.asks[0]?.price ?? null : book.bids[0]?.price ?? null;
    if (reference === null) throw new Error("No order book price is available for " + symbol + ".");
  }
  const value = quoteAmount !== undefined ? q : q * reference;
  const baseQuantity = quoteAmount !== undefined ? q / reference : q;
  const maximum = type === "market" ? m.maxMarketQuantity : m.maxLimitQuantity;
  if (baseQuantity < m.minQuantity * (1 - 1e-10)) {
    throw new Error("Order quantity is below the minimum of " + m.minQuantity + " " + m.base + ".");
  }
  if (maximum !== null && baseQuantity > maximum) {
    throw new Error("Order quantity exceeds the maximum of " + maximum + " " + m.base + ".");
  }
  if (value < m.minValue) {
    throw new Error("Order value is below the minimum of " + m.minValue + " " + m.quote + ".");
  }
  const requestedId = values["client-order-id"];
  const clientOrderId = requestedId ?? "spot" + randomUUID().replaceAll("-", "").slice(0, 28);
  validateId(clientOrderId);
  const request: OrderRequest = {
    side, type, quantity,
    unit: quoteAmount !== undefined ? "quote" : "base",
    clientOrderId,
  };
  if (price !== undefined) request.price = price;
  return { request, market: m, estimate: value };
}
function validateId(id: string): void {
  if (!/^[A-Za-z0-9]{1,32}$/.test(id)) {
    throw new Error("Client order IDs must contain 1 to 32 letters or digits.");
  }
}

async function output(data: unknown): Promise<void> {
  const format = values.out?.endsWith(".csv") && values.format === "table" ? "csv" : values.format;
  if (format !== "table" && format !== "json" && format !== "csv") {
    throw new Error("--format must be table, json or csv.");
  }
  let text = JSON.stringify(data, null, 2);
  if (format === "csv") {
    if (!Array.isArray(data)) throw new Error("CSV export requires a command that returns a list.");
    const rows: Record<string, unknown>[] = data;
    const keys = [...new Set(rows.flatMap((r) => Object.keys(r)))];
    const cell = (v: unknown): string => {
      const s = v === null || v === undefined ? "" : String(v);
      return /[",\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
    };
    text = [keys.join(","), ...rows.map((r) => keys.map((k) => cell(r[k])).join(","))].join("\n");
  }
  if (values.out) {
    await mkdir(dirname(resolve(values.out)), { recursive: true });
    await writeFile(values.out, text + "\n");
    console.error("Saved " + values.out);
  } else if (format === "table" && Array.isArray(data)) {
    console.table(data);
  } else {
    console.log(text);
  }
}

async function live(): Promise<void> {
  await market();
  const interval = values.interval ?? "1h";
  if (!Object.hasOwn(intervals, interval)) throw new Error("Unsupported interval: " + interval);
  const serving = command === "serve";
  const port = integer(values.port ?? "8788", "port", 65535);
  const seconds = integer(values.seconds ?? "60", "seconds", 86400);
  const bids = new Map<number, number>();
  const asks = new Map<number, number>();
  const state: {
    symbol: string;
    connected: boolean;
    lastUpdate: string | null;
    ticker: { lastPrice?: number | null; volume24h?: number | null };
    book: Book;
    trades: PublicTrade[];
    candle: Candle | null;
    buyVolume: number;
    sellVolume: number;
  } = {
    symbol, connected: false, lastUpdate: null, ticker: {},
    book: { time: "", bids: [], asks: [] },
    trades: [], candle: null, buyVolume: 0, sellVolume: 0,
  };
  let dirty = false;
  let bookChanged = false;
  const reset = (): void => {
    bids.clear();
    asks.clear();
    state.connected = false;
    state.book = { time: "", bids: [], asks: [] };
    dirty = true;
  };
  const emit: Emit = (u) => {
    state.connected = true;
    state.lastUpdate = new Date().toISOString();
    if (u.ticker) Object.assign(state.ticker, u.ticker);
    if (u.book) {
      if (u.book.snapshot) {
        bids.clear();
        asks.clear();
      }
      for (const p of u.book.removedBids ?? []) bids.delete(p);
      for (const p of u.book.removedAsks ?? []) asks.delete(p);
      for (const l of u.book.bids) bids.set(l.price, l.size);
      for (const l of u.book.asks) asks.set(l.price, l.size);
      bookChanged = true;
      state.book.time = state.lastUpdate;
    }
    for (const trade of u.trades ?? []) {
      if (state.trades.some((t) => t.id === trade.id)) continue;
      state.trades.unshift(trade);
      if (trade.side === "buy") state.buyVolume += trade.quantity;
      if (trade.side === "sell") state.sellVolume += trade.quantity;
      state.trades.length = Math.min(state.trades.length, 100);
    }
    if (u.candle) state.candle = u.candle;
    dirty = true;
  };

  const currentBook = (): Book => {
    if (bookChanged) {
      state.book = {
        time: state.book.time,
        bids: [...bids].map(([price, size]) => ({ price, size })).sort((a, b) => b.price - a.price).slice(0, 50),
        asks: [...asks].map(([price, size]) => ({ price, size })).sort((a, b) => a.price - b.price).slice(0, 50),
      };
      bookChanged = false;
    }
    return state.book;
  };

  await new Promise<void>((done, reject) => {
    let finished = false;
    let connection: { close(): void } | undefined;
    const snapshot = () => ({ ...state, book: bookSummary(currentBook()) });
    const server = createServer((req, res) => {
      if (req.method !== "GET") {
        res.writeHead(405).end();
        return;
      }
      const path = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
      if (path === "/api/snapshot") {
        res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
        res.end(JSON.stringify(snapshot()));
      } else if (path === "/") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(dashboard);
      } else {
        res.writeHead(404).end();
      }
    });
    const ticker = setInterval(() => {
      if (!serving && dirty) {
        const b = bookSummary(currentBook());
        console.log(JSON.stringify({
          time: state.lastUpdate, symbol, ...state.ticker,
          bestBid: b.bestBid, bestAsk: b.bestAsk,
          spreadBasisPoints: b.spreadBasisPoints,
          buyVolume: state.buyVolume, sellVolume: state.sellVolume,
        }));
        dirty = false;
      }
    }, 2000);
    const timeout = serving ? undefined : setTimeout(() => finish(), seconds * 1000);
    function finish(error?: unknown): void {
      if (finished) return;
      finished = true;
      clearInterval(ticker);
      clearTimeout(timeout);
      process.removeListener("SIGINT", stop);
      process.removeListener("SIGTERM", stop);
      connection?.close();
      if (server.listening) {
        server.close();
        server.closeAllConnections();
      }
      if (error !== undefined) reject(error);
      else done();
    }
    function stop(): void { finish(); }
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    try {
      connection = connectLive(interval, emit, reset, (error: unknown) => finish(error));
      if (finished) connection.close();
      if (serving) {
        server.on("error", (error) => finish(error));
        server.listen(port, "127.0.0.1", () => {
          console.error("Dashboard: http://127.0.0.1:" + port);
        });
      }
    } catch (error) {
      finish(error);
    }
  });
}

const dashboard = '<!doctype html><html lang="en-GB"><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width,initial-scale=1">' +
  '<title>Coinbase Spot market</title><style>' +
  'body{font:16px system-ui;margin:2rem;max-width:1100px}main{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:1rem}' +
  'table{width:100%;border-collapse:collapse}td,th{text-align:right;padding:.3rem;border-bottom:1px solid #ddd}' +
  '</style><h1>Coinbase Spot market</h1><p id="status">Waiting for data</p><main>' +
  '<section><h2>Bids</h2><table id="bids"></table></section>' +
  '<section><h2>Asks</h2><table id="asks"></table></section>' +
  '<section><h2>Trades</h2><table id="trades"></table></section></main>' +
  '<script>' +
  'function fill(id,rows){const t=document.getElementById(id);t.replaceChildren();for(const row of rows){const tr=document.createElement("tr");for(const v of row){const td=document.createElement("td");td.textContent=String(v);tr.append(td);}t.append(tr);}}' +
  'async function refresh(){try{const r=await fetch("/api/snapshot");const s=await r.json();' +
  'document.getElementById("status").textContent=s.symbol+" | Last price: "+(s.ticker.lastPrice??"-")+" | "+(s.connected?"Receiving updates":"Waiting for connection")+" | "+(s.lastUpdate??"");' +
  'fill("bids",[["Price","Quantity"],...s.book.bids.slice(0,20).map(l=>[l.price,l.size])]);' +
  'fill("asks",[["Price","Quantity"],...s.book.asks.slice(0,20).map(l=>[l.price,l.size])]);' +
  'fill("trades",[["Price","Quantity","Side"],...s.trades.slice(0,20).map(t=>[t.price,t.quantity,t.side])]);' +
  '}catch(e){document.getElementById("status").textContent="Dashboard disconnected";}}' +
  'refresh();setInterval(refresh,1000);<\/script></html>';

function bookUpdate(rawBids: ReadonlyArray<ReadonlyArray<string | number>>, rawAsks: ReadonlyArray<ReadonlyArray<string | number>>, snapshot: boolean): NonNullable<Update["book"]> {
  return {
    bids: levels(rawBids),
    asks: levels(rawAsks),
    removedBids: rawBids.filter((r) => Number(r[1]) === 0).map((r) => Number(r[0])),
    removedAsks: rawAsks.filter((r) => Number(r[1]) === 0).map((r) => Number(r[0])),
    snapshot,
  };
}
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
function field(value: Record<string, unknown>, key: string): string | number | undefined {
  const v = value[key];
  return typeof v === "string" || typeof v === "number" ? v : undefined;
}
async function main(): Promise<void> {
  if (values.help || command === "help") {
    console.log([
      "Usage: node coinbase-spot-api.mts <command> [options]",
      "Commands: markets, snapshot, estimate, candles, trades, account, history,",
      "          order, status, amend, cancel, stream, serve",
      "Options: --symbol, --quote, --search, --interval, --limit, --sort,",
      "         --side, --type, --price, --quantity, --quote-amount,",
      "         --client-order-id, --format, --out, --port, --seconds,",
      "         --send",
    ].join("\n"));
    return;
  }
  if (positionals.length > 1) throw new Error("Specify only one command.");
  if (values.send && !["order", "amend", "cancel"].includes(command)) {
    throw new Error("--send is only used with order, amend and cancel.");
  }
  const interval = values.interval ?? "1h";
  switch (command) {
    case "markets": {
      const { markets, tickers } = await loadMarkets();
      const bySymbol = new Map(tickers.map((t) => [t.symbol, t]));
      const quote = (values.quote ?? "USD").toUpperCase();
      const search = values.search?.toUpperCase();
      const sort = values.sort ?? "turnover";
      if (!["turnover", "gainers", "losers", "spread"].includes(sort)) {
        throw new Error("--sort must be turnover, gainers, losers or spread.");
      }
      const rows = markets
        .filter((m) => (quote === "ALL" || m.quote === quote) && (!search || m.symbol.includes(search)))
        .map((m) => {
          const t = bySymbol.get(m.symbol);
          const mid = t?.bid && t.ask ? (t.bid + t.ask) / 2 : null;
          return {
            symbol: m.symbol, base: m.base, quote: m.quote,
            lastPrice: t?.lastPrice ?? null,
            changePercent24h: t?.changePercent24h ?? null,
            turnover24h: t?.turnover24h ?? null,
            spreadBasisPoints: mid && t?.bid && t.ask ? (t.ask - t.bid) / mid * 10000 : null,
            tickSize: m.tickSize, quantityStep: m.quantityStep,
          };
        });
      rows.sort((a, b) => {
        if (sort === "gainers") return (b.changePercent24h ?? -Infinity) - (a.changePercent24h ?? -Infinity);
        if (sort === "losers") return (a.changePercent24h ?? Infinity) - (b.changePercent24h ?? Infinity);
        if (sort === "spread") return (a.spreadBasisPoints ?? Infinity) - (b.spreadBasisPoints ?? Infinity);
        return (b.turnover24h ?? -1) - (a.turnover24h ?? -1);
      });
      if (sort === "spread") {
        // Public product lists omit bid and ask prices. Compare the 50 most active matching pairs.
        const candidates = [...rows].sort((a, b) => (b.turnover24h ?? -1) - (a.turnover24h ?? -1)).slice(0, 50);
        for (let i = 0; i < candidates.length; i += 5) {
          await Promise.all(candidates.slice(i, i + 5).map(async (row) => {
            const book = await readBook(row.symbol);
            row.spreadBasisPoints = bookSummary(book).spreadBasisPoints;
          }));
        }
        candidates.sort((a, b) => (a.spreadBasisPoints ?? Infinity) - (b.spreadBasisPoints ?? Infinity));
        await output(candidates.slice(0, bounded(10000, 20)));
        return;
      }
      const selected = rows.slice(0, bounded(10000, 20));
      const withSpreads = selected.slice(0, 20);
      for (let i = 0; i < withSpreads.length; i += 5) {
        await Promise.all(withSpreads.slice(i, i + 5).map(async (row) => {
          const book = await readBook(row.symbol);
          row.spreadBasisPoints = bookSummary(book).spreadBasisPoints;
        }));
      }
      await output(selected);
      return;
    }
    case "snapshot": {
      const m = await market();
      const [book, tickers, trades] = await Promise.all([readBook(symbol), readTickers(symbol), readTrades(symbol, 10)]);
      await output({ market: m, ticker: tickers[0] ?? null, book: bookSummary(book), trades });
      return;
    }
    case "estimate": {
      await market();
      const side = values.side ?? "buy";
      if (side !== "buy" && side !== "sell") throw new Error("Set --side buy or --side sell.");
      const quantity = required(values.quantity, "--quantity");
      decimal(quantity);
      if (Number(quantity) <= 0) throw new Error("--quantity must be greater than zero.");
      await output(estimate(await readBook(symbol), side, Number(quantity)));
      return;
    }
    case "candles": {
      await market();
      if (!Object.hasOwn(intervals, interval)) throw new Error("Unsupported interval: " + interval);
      await output(await readCandles(symbol, interval, bounded(3000, 100)));
      return;
    }
    case "trades": {
      await market();
      await output(await readTrades(symbol, bounded(1000, 20)));
      return;
    }
    case "account": {
      const account = await readAccount(symbol);
      const m = await market();
      const tickers = await readTickers();
      const allMarkets = await readMarkets();
      const bySymbol = new Map(tickers.map((t) => [t.symbol, t]));
      const balances = account.balances.filter((b) => b.available !== 0 || b.locked !== 0).map((b) => {
        const pair = allMarkets.find((x) => x.base === b.asset && x.quote === m.quote);
        const price = b.asset === m.quote ? 1 : pair ? bySymbol.get(pair.symbol)?.lastPrice ?? null : null;
        return {
          asset: b.asset, available: b.available, locked: b.locked,
          value: price === null ? null : (b.available + b.locked) * price,
        };
      });
      await output({
        valuationCurrency: m.quote,
        valuedTotal: balances.reduce((sum, b) => sum + (b.value ?? 0), 0),
        unvaluedAssets: balances.filter((b) => b.value === null).map((b) => b.asset),
        balances, openOrders: account.openOrders,
      });
      return;
    }
    case "history":
      await output(await readHistory(symbol, bounded(100, 50)));
      return;
    case "order": {
      const prepared = await prepareOrder();
      if (!values.send) {
        await output({ submitted: false, symbol, environment: "mainnet", ...prepared });
        return;
      }
      const account = await readAccount(symbol);
      const r = prepared.request;
      const asset = r.side === "buy" ? prepared.market.quote : prepared.market.base;
      const needed = r.side === "buy" ? prepared.estimate : Number(r.quantity);
      const available = account.balances.find((b) => b.asset === asset)?.available ?? 0;
      if (available < needed) throw new Error("Insufficient available " + asset + ": " + available + ".");
      console.error("Submitting client order ID: " + r.clientOrderId);
      try {
        await output(await placeOrder(symbol, r));
      } catch (error) {
        throw new Error("Order submission did not complete. Check status for client order ID " +
          r.clientOrderId + " before placing another order. " + (error instanceof Error ? error.message : String(error)));
      }
      return;
    }
    case "status": {
      const id = required(values["client-order-id"], "--client-order-id");
      validateId(id);
      const found = await findOrder(symbol, id);
      if (!found) throw new Error("No order found for client order ID " + id + ". Check the exchange before retrying.");
      await output(found);
      return;
    }
    case "amend": {
      const id = required(values["client-order-id"], "--client-order-id");
      validateId(id);
      const m = await market();
      const found = await findOrder(symbol, id);
      if (!found) throw new Error("No order found for client order ID " + id + ".");
      if (!found.open || found.type === "market") throw new Error("Only open limit orders can be amended.");
      if (values.price === undefined && values.quantity === undefined) {
        throw new Error("Set --price, --quantity or both.");
      }
      const price = values.price === undefined ? found.price :
        round(values.price, m.tickSize, found.side === "buy" ? "down" : "up");
      const quantity = values.quantity === undefined ? found.quantity : round(values.quantity, m.quantityStep);
      if (Number(price) <= 0 || Number(quantity) <= 0 || Number(quantity) < m.minQuantity) {
        throw new Error("Amended price or quantity is below the permitted minimum.");
      }
      if (Number(quantity) <= found.filled) throw new Error("Amended quantity must exceed the quantity already filled.");
      if (m.maxLimitQuantity !== null && Number(quantity) > m.maxLimitQuantity) {
        throw new Error("Amended quantity exceeds the maximum order quantity.");
      }
      if (Number(price) * Number(quantity) < m.minValue) throw new Error("Amended order value is below the minimum.");
      await output(values.send ? await amend(symbol, id, price, quantity) :
        { submitted: false, action: "amend", symbol, clientOrderId: id, price, quantity });
      return;
    }
    case "cancel": {
      const id = required(values["client-order-id"], "--client-order-id");
      validateId(id);
      await output(values.send ? await cancel(symbol, id) :
        { submitted: false, action: "cancel", symbol, clientOrderId: id });
      return;
    }
    case "stream":
    case "serve":
      await live();
      return;
    default:
      throw new Error("Unknown command: " + command + ". Use --help.");
  }
}

main().then(() => process.exit(process.exitCode ?? 0)).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
