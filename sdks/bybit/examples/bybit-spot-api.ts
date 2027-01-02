import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  RestClientV5,
  WebsocketClient,
  type SpotInstrumentInfoV5,
  type TickerSpotV5,
  type KlineIntervalV3,
  type AccountOrderV5,
  type OrderParamsV5,
} from "bybit-api";

type Cell = string | number | boolean | null;
type Row = Record<string, Cell>;
interface Level {
  price: number;
  size: number;
}
interface Book {
  time: string;
  bids: Level[];
  asks: Level[];
}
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
  turnover: number;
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
    symbol: { type: "string", default: "BTCUSDT" },
    quote: { type: "string", default: "USDT" },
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
    testnet: { type: "boolean", default: false },
    help: { type: "boolean", default: false },
  },
});

const testing = values.testnet ?? false;
const symbol = (values.symbol ?? "BTCUSDT").toUpperCase();
const command = positionals[0] ?? "help";

function numeric(value: string | number | null | undefined): number | null {
  if (value === undefined || value === null || String(value).trim() === "")
    return null;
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
    throw new Error(
      "--" + name + " must be an integer between 1 and " + max + ".",
    );
  }
  return n;
}
function bounded(max: number, fallback: number): number {
  return values.limit === undefined
    ? Math.min(max, fallback)
    : integer(values.limit, "limit", max);
}
function iso(value: string | number): string {
  return new Date(Number(value)).toISOString();
}
function levels(rows: ReadonlyArray<ReadonlyArray<string | number>>): Level[] {
  return rows
    .map((r) => ({ price: Number(r[0]), size: Number(r[1]) }))
    .filter((l) => l.price > 0 && l.size > 0);
}
function decimal(value: string): { units: bigint; scale: number } {
  if (!/^\d+(\.\d+)?$/.test(value) || value.length > 40) {
    throw new Error("Invalid decimal value: " + value);
  }
  const [whole = "0", fraction = ""] = value.split(".");
  return { units: BigInt(whole + fraction), scale: fraction.length };
}
function round(
  value: string,
  step: string,
  mode: "down" | "up" = "down",
): string {
  const v = decimal(value);
  const s = decimal(step);
  if (v.units <= BigInt(0))
    throw new Error("Prices and quantities must be greater than zero.");
  const scale = Math.max(v.scale, s.scale);
  const a = v.units * BigInt("1" + "0".repeat(scale - v.scale));
  const b = s.units * BigInt("1" + "0".repeat(scale - s.scale));
  if (b <= BigInt(0)) throw new Error("Invalid exchange increment: " + step);
  const count = mode === "up" ? (a + b - BigInt(1)) / b : a / b;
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
  book?: {
    bids: Level[];
    asks: Level[];
    removedBids?: number[];
    removedAsks?: number[];
    snapshot: boolean;
  };
  trades?: PublicTrade[];
  candle?: Candle;
}
type Emit = (update: Update) => void;

const publicClient = new RestClientV5({
  testnet: testing,
  throwExceptions: true,
});
let privateClient: RestClientV5 | undefined;
function authenticated(): RestClientV5 {
  if (process.env.BYBITTRACE)
    throw new Error("Unset BYBITTRACE to keep signed requests out of logs.");
  privateClient ??= new RestClientV5({
    key: required(process.env.BYBIT_API_KEY, "BYBIT_API_KEY"),
    secret: required(process.env.BYBIT_API_SECRET, "BYBIT_API_SECRET"),
    testnet: testing,
    throwExceptions: true,
  });
  return privateClient;
}
function checked<T>(response: {
  retCode: number;
  retMsg: string;
  result: T;
}): T {
  if (response.retCode !== 0)
    throw new Error(
      "Bybit API error " + response.retCode + ": " + response.retMsg,
    );
  return response.result;
}
async function readMarkets(filter?: string): Promise<Market[]> {
  const response = checked(
    await publicClient.getInstrumentsInfo(
      filter ? { category: "spot", symbol: filter } : { category: "spot" },
    ),
  );
  return response.list
    .filter(
      (m): m is SpotInstrumentInfoV5 => "basePrecision" in m.lotSizeFilter,
    )
    .filter((m) => m.status === "Trading")
    .map((m) => ({
      symbol: m.symbol,
      base: m.baseCoin,
      quote: m.quoteCoin,
      tickSize: m.priceFilter.tickSize,
      quantityStep: m.lotSizeFilter.basePrecision,
      quoteStep: m.lotSizeFilter.quotePrecision,
      minQuantity: 0,
      minValue: numeric(m.lotSizeFilter.minOrderAmt) ?? 0,
      maxLimitQuantity:
        numeric(m.lotSizeFilter.maxLimitOrderQty) ??
        numeric(m.lotSizeFilter.maxOrderQty),
      maxMarketQuantity:
        numeric(m.lotSizeFilter.maxMarketOrderQty) ??
        numeric(m.lotSizeFilter.maxOrderQty),
    }));
}
async function readTickers(filter?: string): Promise<Ticker[]> {
  const result = checked(
    await publicClient.getTickers(
      filter ? { category: "spot", symbol: filter } : { category: "spot" },
    ),
  );
  return result.list.map((t: TickerSpotV5) => ({
    symbol: t.symbol,
    lastPrice: numeric(t.lastPrice),
    bid: numeric(t.bid1Price),
    ask: numeric(t.ask1Price),
    changePercent24h:
      numeric(t.price24hPcnt) === null ? null : Number(t.price24hPcnt) * 100,
    volume24h: numeric(t.volume24h),
    turnover24h: numeric(t.turnover24h),
  }));
}
async function readBook(pair: string): Promise<Book> {
  const b = checked(
    await publicClient.getOrderbook({
      category: "spot",
      symbol: pair,
      limit: 50,
    }),
  );
  return { time: iso(b.ts), bids: levels(b.b), asks: levels(b.a) };
}
async function readTrades(pair: string, limit: number): Promise<PublicTrade[]> {
  const result = checked(
    await publicClient.getPublicTradingHistory({
      category: "spot",
      symbol: pair,
      limit,
    }),
  );
  return result.list
    .map((t) => ({
      id: t.execId,
      time: iso(t.time),
      side: t.side.toLowerCase(),
      price: Number(t.price),
      quantity: Number(t.size),
    }))
    .sort((a, b) => b.time.localeCompare(a.time));
}
const candleIntervals: Record<string, KlineIntervalV3> = {
  "1m": "1",
  "5m": "5",
  "15m": "15",
  "30m": "30",
  "1h": "60",
  "4h": "240",
  "1d": "D",
};
async function readCandles(
  pair: string,
  interval: string,
  limit: number,
): Promise<Candle[]> {
  const code = candleIntervals[interval];
  const duration = intervals[interval];
  if (!code || !duration) throw new Error("Unsupported interval: " + interval);
  const rows = new Map<number, Candle>();
  let end: number | undefined;
  while (rows.size < limit) {
    const size = Math.min(1000, limit - rows.size);
    const result = checked(
      await publicClient.getKline({
        category: "spot",
        symbol: pair,
        interval: code,
        limit: size,
        ...(end === undefined ? {} : { end }),
      }),
    );
    if (result.list.length === 0) break;
    let oldest = Infinity;
    for (const c of result.list) {
      const start = Number(c[0]);
      oldest = Math.min(oldest, start);
      rows.set(start, {
        time: iso(start),
        open: Number(c[1]),
        high: Number(c[2]),
        low: Number(c[3]),
        close: Number(c[4]),
        volume: Number(c[5]),
        turnover: Number(c[6]),
        closed: start + duration <= Date.now(),
      });
    }
    if (end !== undefined && oldest - 1 >= end)
      throw new Error("Bybit candle pagination did not advance.");
    end = oldest - 1;
    if (result.list.length < size) break;
  }
  return [...rows]
    .sort((a, b) => a[0] - b[0])
    .slice(-limit)
    .map((entry) => entry[1]);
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
function orderRow(o: AccountOrderV5): SavedOrder {
  return {
    orderId: o.orderId,
    clientOrderId: o.orderLinkId,
    symbol: o.symbol,
    side: o.side.toLowerCase(),
    type: o.orderType.toLowerCase(),
    price: o.price,
    quantity: o.qty,
    filled: Number(o.cumExecQty || 0),
    averagePrice: numeric(o.avgPrice),
    status: o.orderStatus,
    open: ["New", "PartiallyFilled", "Untriggered"].includes(o.orderStatus),
    time: iso(o.createdTime),
  };
}
async function readAccount(
  pair: string,
): Promise<{ balances: Balance[]; openOrders: SavedOrder[] }> {
  const c = authenticated();
  const [wallet, orders] = await Promise.all([
    c.getWalletBalance({ accountType: "UNIFIED" }).then(checked),
    c
      .getActiveOrders({
        category: "spot",
        symbol: pair,
        openOnly: 0,
        limit: 50,
      })
      .then(checked),
  ]);
  const account = wallet.list[0];
  if (!account) throw new Error("No Bybit unified account was returned.");
  return {
    balances: account.coin.map((b) => {
      const locked = numeric(b.locked) ?? 0;
      return {
        asset: b.coin,
        available: Math.max(0, (numeric(b.walletBalance) ?? 0) - locked),
        locked,
      };
    }),
    openOrders: orders.list.map(orderRow).filter((o) => o.open),
  };
}
async function readHistory(pair: string, limit: number): Promise<Row[]> {
  const result = checked(
    await authenticated().getExecutionList({
      category: "spot",
      symbol: pair,
      limit,
    }),
  );
  return result.list.map((e) => ({
    id: e.execId,
    time: iso(e.execTime),
    orderId: e.orderId,
    clientOrderId: e.orderLinkId,
    symbol: e.symbol,
    side: e.side.toLowerCase(),
    price: Number(e.execPrice),
    quantity: Number(e.execQty),
    maker: e.isMaker,
  }));
}
async function placeOrder(pair: string, r: OrderRequest): Promise<unknown> {
  const order: OrderParamsV5 = {
    category: "spot",
    symbol: pair,
    side: r.side === "buy" ? "Buy" : "Sell",
    orderType: r.type === "market" ? "Market" : "Limit",
    qty: r.quantity,
    orderLinkId: r.clientOrderId,
    isLeverage: 0,
  };
  if (r.type === "market") {
    order.marketUnit = r.unit === "quote" ? "quoteCoin" : "baseCoin";
  } else {
    order.price = required(r.price, "price");
    order.timeInForce =
      r.type === "post-only" ? "PostOnly" : r.type === "ioc" ? "IOC" : "GTC";
  }
  return checked(await authenticated().submitOrder(order));
}
async function findOrder(pair: string, id: string): Promise<SavedOrder | null> {
  const c = authenticated();
  for (const openOnly of [0, 1] as const) {
    const result = checked(
      await c.getActiveOrders({
        category: "spot",
        symbol: pair,
        orderLinkId: id,
        openOnly,
      }),
    );
    const found = result.list.find((o) => o.orderLinkId === id);
    if (found) return orderRow(found);
  }
  const history = checked(
    await c.getHistoricOrders({
      category: "spot",
      symbol: pair,
      orderLinkId: id,
    }),
  );
  const found = history.list.find((o) => o.orderLinkId === id);
  return found ? orderRow(found) : null;
}
async function amend(
  pair: string,
  id: string,
  price: string,
  quantity: string,
): Promise<unknown> {
  return checked(
    await authenticated().amendOrder({
      category: "spot",
      symbol: pair,
      orderLinkId: id,
      price,
      qty: quantity,
    }),
  );
}
async function cancel(pair: string, id: string): Promise<unknown> {
  return checked(
    await authenticated().cancelOrder({
      category: "spot",
      symbol: pair,
      orderLinkId: id,
    }),
  );
}
function connectLive(
  interval: string,
  emit: Emit,
  reset: () => void,
  fail: (error: unknown) => void,
): { close(): void } {
  const code = candleIntervals[interval];
  if (!code) throw new Error("Unsupported interval: " + interval);
  const ws = new WebsocketClient({ testnet: testing });
  let closed = false;
  ws.on("update", (message: unknown) => {
    if (closed || !record(message)) return;
    const topic = message.topic;
    const data = message.data;
    if (topic === "tickers." + symbol && record(data)) {
      emit({
        ticker: {
          lastPrice: numeric(field(data, "lastPrice")),
          volume24h: numeric(field(data, "volume24h")),
        },
      });
    } else if (topic === "orderbook.50." + symbol && record(data)) {
      emit({
        book: bookUpdate(
          pairs(data.b),
          pairs(data.a),
          message.type === "snapshot",
        ),
      });
    } else if (topic === "publicTrade." + symbol && Array.isArray(data)) {
      const trades: PublicTrade[] = [];
      for (const t of data) {
        if (!record(t)) continue;
        trades.push({
          id: String(field(t, "i") ?? ""),
          time: iso(field(t, "T") ?? 0),
          side: String(field(t, "S") ?? "").toLowerCase(),
          price: Number(field(t, "p")),
          quantity: Number(field(t, "v")),
        });
      }
      emit({ trades });
    } else if (
      topic === "kline." + code + "." + symbol &&
      Array.isArray(data)
    ) {
      for (const c of data) {
        if (!record(c)) continue;
        emit({
          candle: {
            time: iso(field(c, "start") ?? 0),
            open: Number(field(c, "open")),
            high: Number(field(c, "high")),
            low: Number(field(c, "low")),
            close: Number(field(c, "close")),
            volume: Number(field(c, "volume")),
            turnover: Number(field(c, "turnover")),
            closed: c.confirm === true,
          },
        });
      }
    }
  });
  ws.on("reconnect", reset);
  ws.on("exception", (error: unknown) => {
    if (!closed) fail(error);
  });
  const topics = [
    "tickers." + symbol,
    "orderbook.50." + symbol,
    "publicTrade." + symbol,
    "kline." + code + "." + symbol,
  ];
  Promise.all(ws.subscribeV5(topics, "spot")).catch((error: unknown) => {
    if (!closed) fail(error);
  });
  return {
    close() {
      closed = true;
      ws.closeAll();
    },
  };
}

async function loadMarkets(
  filter?: string,
): Promise<{ markets: Market[]; tickers: Ticker[] }> {
  const [markets, tickers] = await Promise.all([
    readMarkets(filter),
    readTickers(filter),
  ]);
  return { markets, tickers };
}
async function market(): Promise<Market> {
  const found = (await readMarkets(symbol)).find((m) => m.symbol === symbol);
  if (!found) throw new Error(symbol + " is not an active Bybit Spot pair.");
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
      distancePercent: mid ? (Math.abs(row.price - mid) / mid) * 100 : null,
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
  const bidValue = bids[bids.length - 1]?.cumulativeValue ?? 0;
  const askValue = asks[asks.length - 1]?.cumulativeValue ?? 0;
  return {
    time: book.time,
    bestBid: bid,
    bestAsk: ask,
    spread: bid !== null && ask !== null ? ask - bid : null,
    spreadBasisPoints:
      bid !== null && ask !== null && mid ? ((ask - bid) / mid) * 10_000 : null,
    bidValue,
    askValue,
    imbalance:
      bidValue + askValue > 0
        ? (bidValue - askValue) / (bidValue + askValue)
        : null,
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
    slippageBasisPoints:
      best && average !== null
        ? ((side === "buy" ? average - best : best - average) / best) * 10_000
        : null,
  };
}

async function prepareOrder(): Promise<{
  request: OrderRequest;
  market: Market;
  estimate: number;
}> {
  const m = await market();
  const side = values.side;
  if (side !== "buy" && side !== "sell")
    throw new Error("Set --side buy or --side sell.");
  const type = values.type;
  if (
    type !== "limit" &&
    type !== "post-only" &&
    type !== "market" &&
    type !== "ioc"
  ) {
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
  const quantity =
    quoteAmount !== undefined
      ? round(quoteAmount, m.quoteStep)
      : round(required(values.quantity, "--quantity"), m.quantityStep);
  const price =
    type === "market"
      ? undefined
      : round(
          required(values.price, "--price"),
          m.tickSize,
          side === "buy" ? "down" : "up",
        );
  const q = Number(quantity);
  if (q <= 0 || (price !== undefined && Number(price) <= 0)) {
    throw new Error(
      "The rounded price or quantity is zero. Check the pair's increments.",
    );
  }
  let reference = price === undefined ? null : Number(price);
  if (reference === null) {
    const book = await readBook(symbol);
    reference =
      side === "buy"
        ? book.asks[0]?.price ?? null
        : book.bids[0]?.price ?? null;
    if (reference === null)
      throw new Error("No order book price is available for " + symbol + ".");
  }
  const value = quoteAmount !== undefined ? q : q * reference;
  const baseQuantity = quoteAmount !== undefined ? q / reference : q;
  const maximum = type === "market" ? m.maxMarketQuantity : m.maxLimitQuantity;
  if (baseQuantity < m.minQuantity * (1 - 1e-10)) {
    throw new Error(
      "Order quantity is below the minimum of " +
        m.minQuantity +
        " " +
        m.base +
        ".",
    );
  }
  if (maximum !== null && baseQuantity > maximum) {
    throw new Error(
      "Order quantity exceeds the maximum of " + maximum + " " + m.base + ".",
    );
  }
  if (value < m.minValue) {
    throw new Error(
      "Order value is below the minimum of " + m.minValue + " " + m.quote + ".",
    );
  }
  const requestedId = values["client-order-id"];
  const clientOrderId =
    requestedId ?? "spot" + randomUUID().split("-").join("").slice(0, 28);
  validateId(clientOrderId);
  const request: OrderRequest = {
    side,
    type,
    quantity,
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
  const format =
    values.out?.endsWith(".csv") && values.format === "table"
      ? "csv"
      : values.format;
  if (format !== "table" && format !== "json" && format !== "csv") {
    throw new Error("--format must be table, json or csv.");
  }
  let text = JSON.stringify(data, null, 2);
  if (format === "csv") {
    if (!Array.isArray(data))
      throw new Error("CSV export requires a command that returns a list.");
    const rows: Record<string, unknown>[] = data;
    const keys = [...new Set(rows.flatMap((r) => Object.keys(r)))];
    const cell = (v: unknown): string => {
      const s = v === null || v === undefined ? "" : String(v);
      return /[",\r\n]/.test(s) ? '"' + s.split('"').join('""') + '"' : s;
    };
    text = [
      keys.join(","),
      ...rows.map((r) => keys.map((k) => cell(r[k])).join(",")),
    ].join("\n");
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
  if (!Object.prototype.hasOwnProperty.call(intervals, interval))
    throw new Error("Unsupported interval: " + interval);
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
    symbol,
    connected: false,
    lastUpdate: null,
    ticker: {},
    book: { time: "", bids: [], asks: [] },
    trades: [],
    candle: null,
    buyVolume: 0,
    sellVolume: 0,
  };
  let dirty = false;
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
      state.book = {
        time: state.lastUpdate,
        bids: [...bids]
          .map(([price, size]) => ({ price, size }))
          .sort((a, b) => b.price - a.price)
          .slice(0, 50),
        asks: [...asks]
          .map(([price, size]) => ({ price, size }))
          .sort((a, b) => a.price - b.price)
          .slice(0, 50),
      };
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

  await new Promise<void>((done, reject) => {
    let finished = false;
    let connection: { close(): void } | undefined;
    const snapshot = () => ({ ...state, book: bookSummary(state.book) });
    const server = createServer((req, res) => {
      if (req.method !== "GET") {
        res.writeHead(405).end();
        return;
      }
      const path = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
      if (path === "/api/snapshot") {
        res.writeHead(200, {
          "content-type": "application/json",
          "cache-control": "no-store",
        });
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
        const b = bookSummary(state.book);
        console.log(
          JSON.stringify({
            time: state.lastUpdate,
            symbol,
            ...state.ticker,
            bestBid: b.bestBid,
            bestAsk: b.bestAsk,
            spreadBasisPoints: b.spreadBasisPoints,
            buyVolume: state.buyVolume,
            sellVolume: state.sellVolume,
          }),
        );
        dirty = false;
      }
    }, 2000);
    const timeout = serving
      ? undefined
      : setTimeout(() => finish(), seconds * 1000);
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
    function stop(): void {
      finish();
    }
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    try {
      connection = connectLive(interval, emit, reset, (error: unknown) =>
        finish(error),
      );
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

const dashboard =
  '<!doctype html><html lang="en-GB"><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width,initial-scale=1">' +
  "<title>Bybit Spot market</title><style>" +
  "body{font:16px system-ui;margin:2rem;max-width:1100px}main{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:1rem}" +
  "table{width:100%;border-collapse:collapse}td,th{text-align:right;padding:.3rem;border-bottom:1px solid #ddd}" +
  '</style><h1>Bybit Spot market</h1><p id="status">Waiting for data</p><main>' +
  '<section><h2>Bids</h2><table id="bids"></table></section>' +
  '<section><h2>Asks</h2><table id="asks"></table></section>' +
  '<section><h2>Trades</h2><table id="trades"></table></section></main>' +
  "<script>" +
  'function fill(id,rows){const t=document.getElementById(id);t.replaceChildren();for(const row of rows){const tr=document.createElement("tr");for(const v of row){const td=document.createElement("td");td.textContent=String(v);tr.append(td);}t.append(tr);}}' +
  'async function refresh(){try{const r=await fetch("/api/snapshot");const s=await r.json();' +
  'document.getElementById("status").textContent=s.symbol+" | Last price: "+(s.ticker.lastPrice??"-")+" | "+(s.connected?"Receiving updates":"Waiting for connection")+" | "+(s.lastUpdate??"");' +
  'fill("bids",[["Price","Quantity"],...s.book.bids.slice(0,20).map(l=>[l.price,l.size])]);' +
  'fill("asks",[["Price","Quantity"],...s.book.asks.slice(0,20).map(l=>[l.price,l.size])]);' +
  'fill("trades",[["Price","Quantity","Side"],...s.trades.slice(0,20).map(t=>[t.price,t.quantity,t.side])]);' +
  '}catch(e){document.getElementById("status").textContent="Dashboard disconnected";}}' +
  "refresh();setInterval(refresh,1000);</script></html>";

function bookUpdate(
  rawBids: ReadonlyArray<ReadonlyArray<string | number>>,
  rawAsks: ReadonlyArray<ReadonlyArray<string | number>>,
  snapshot: boolean,
): NonNullable<Update["book"]> {
  return {
    bids: levels(rawBids),
    asks: levels(rawAsks),
    removedBids: rawBids
      .filter((r) => Number(r[1]) === 0)
      .map((r) => Number(r[0])),
    removedAsks: rawAsks
      .filter((r) => Number(r[1]) === 0)
      .map((r) => Number(r[0])),
    snapshot,
  };
}
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
function field(
  value: Record<string, unknown>,
  key: string,
): string | number | undefined {
  const v = value[key];
  return typeof v === "string" || typeof v === "number" ? v : undefined;
}
function pairs(value: unknown): Array<Array<string | number>> {
  if (!Array.isArray(value)) return [];
  const result: Array<Array<string | number>> = [];
  for (const row of value) {
    if (
      Array.isArray(row) &&
      (typeof row[0] === "string" || typeof row[0] === "number") &&
      (typeof row[1] === "string" || typeof row[1] === "number")
    ) {
      result.push([row[0], row[1]]);
    }
  }
  return result;
}

async function main(): Promise<void> {
  if (values.help || command === "help") {
    console.log(
      [
        "Usage: node bybit-spot-api.mts <command> [options]",
        "Commands: markets, snapshot, estimate, candles, trades, account, history,",
        "          order, status, amend, cancel, stream, serve",
        "Options: --symbol, --quote, --search, --interval, --limit, --sort,",
        "         --side, --type, --price, --quantity, --quote-amount,",
        "         --client-order-id, --format, --out, --port, --seconds,",
        "         --testnet, --send",
      ].join("\n"),
    );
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
      const quote = (values.quote ?? "USDT").toUpperCase();
      const search = values.search?.toUpperCase();
      const sort = values.sort ?? "turnover";
      if (!["turnover", "gainers", "losers", "spread"].includes(sort)) {
        throw new Error("--sort must be turnover, gainers, losers or spread.");
      }
      const rows = markets
        .filter(
          (m) =>
            (quote === "ALL" || m.quote === quote) &&
            (!search || m.symbol.includes(search)),
        )
        .map((m) => {
          const t = bySymbol.get(m.symbol);
          const mid = t?.bid && t.ask ? (t.bid + t.ask) / 2 : null;
          return {
            symbol: m.symbol,
            base: m.base,
            quote: m.quote,
            lastPrice: t?.lastPrice ?? null,
            changePercent24h: t?.changePercent24h ?? null,
            turnover24h: t?.turnover24h ?? null,
            spreadBasisPoints:
              mid && t?.bid && t.ask ? ((t.ask - t.bid) / mid) * 10000 : null,
            tickSize: m.tickSize,
            quantityStep: m.quantityStep,
          };
        });
      rows.sort((a, b) => {
        if (sort === "gainers")
          return (
            (b.changePercent24h ?? -Infinity) -
            (a.changePercent24h ?? -Infinity)
          );
        if (sort === "losers")
          return (
            (a.changePercent24h ?? Infinity) - (b.changePercent24h ?? Infinity)
          );
        if (sort === "spread")
          return (
            (a.spreadBasisPoints ?? Infinity) -
            (b.spreadBasisPoints ?? Infinity)
          );
        return (b.turnover24h ?? -1) - (a.turnover24h ?? -1);
      });
      await output(rows.slice(0, bounded(10000, 20)));
      return;
    }
    case "snapshot": {
      const m = await market();
      const [book, tickers, trades] = await Promise.all([
        readBook(symbol),
        readTickers(symbol),
        readTrades(symbol, 10),
      ]);
      await output({
        market: m,
        ticker: tickers[0] ?? null,
        book: bookSummary(book),
        trades,
      });
      return;
    }
    case "estimate": {
      await market();
      const side = values.side ?? "buy";
      if (side !== "buy" && side !== "sell")
        throw new Error("Set --side buy or --side sell.");
      const quantity = required(values.quantity, "--quantity");
      decimal(quantity);
      if (Number(quantity) <= 0)
        throw new Error("--quantity must be greater than zero.");
      await output(estimate(await readBook(symbol), side, Number(quantity)));
      return;
    }
    case "candles": {
      await market();
      if (!Object.prototype.hasOwnProperty.call(intervals, interval))
        throw new Error("Unsupported interval: " + interval);
      await output(await readCandles(symbol, interval, bounded(3000, 100)));
      return;
    }
    case "trades": {
      await market();
      await output(await readTrades(symbol, bounded(60, 20)));
      return;
    }
    case "account": {
      const account = await readAccount(symbol);
      const m = await market();
      const tickers = await readTickers();
      const allMarkets = await readMarkets();
      const bySymbol = new Map(tickers.map((t) => [t.symbol, t]));
      const balances = account.balances
        .filter((b) => b.available !== 0 || b.locked !== 0)
        .map((b) => {
          const pair = allMarkets.find(
            (x) => x.base === b.asset && x.quote === m.quote,
          );
          const price =
            b.asset === m.quote
              ? 1
              : pair
                ? bySymbol.get(pair.symbol)?.lastPrice ?? null
                : null;
          return {
            asset: b.asset,
            available: b.available,
            locked: b.locked,
            value: price === null ? null : (b.available + b.locked) * price,
          };
        });
      await output({
        valuationCurrency: m.quote,
        valuedTotal: balances.reduce((sum, b) => sum + (b.value ?? 0), 0),
        unvaluedAssets: balances
          .filter((b) => b.value === null)
          .map((b) => b.asset),
        balances,
        openOrders: account.openOrders,
      });
      return;
    }
    case "history":
      await output(await readHistory(symbol, bounded(100, 50)));
      return;
    case "order": {
      const prepared = await prepareOrder();
      if (!values.send) {
        await output({
          submitted: false,
          symbol,
          environment: testing ? "testnet" : "mainnet",
          ...prepared,
        });
        return;
      }
      const account = await readAccount(symbol);
      const r = prepared.request;
      const asset =
        r.side === "buy" ? prepared.market.quote : prepared.market.base;
      const needed = r.side === "buy" ? prepared.estimate : Number(r.quantity);
      const available =
        account.balances.find((b) => b.asset === asset)?.available ?? 0;
      if (available < needed)
        throw new Error(
          "Insufficient available " + asset + ": " + available + ".",
        );
      console.error("Submitting client order ID: " + r.clientOrderId);
      try {
        await output(await placeOrder(symbol, r));
      } catch (error) {
        throw new Error(
          "Order submission did not complete. Check status for client order ID " +
            r.clientOrderId +
            " before placing another order. " +
            (error instanceof Error ? error.message : String(error)),
        );
      }
      return;
    }
    case "status": {
      const id = required(values["client-order-id"], "--client-order-id");
      validateId(id);
      const found = await findOrder(symbol, id);
      if (!found)
        throw new Error(
          "No order found for client order ID " +
            id +
            ". Check the exchange before retrying.",
        );
      await output(found);
      return;
    }
    case "amend": {
      const id = required(values["client-order-id"], "--client-order-id");
      validateId(id);
      const m = await market();
      const found = await findOrder(symbol, id);
      if (!found)
        throw new Error("No order found for client order ID " + id + ".");
      if (!found.open || found.type === "market")
        throw new Error("Only open limit orders can be amended.");
      if (values.price === undefined && values.quantity === undefined) {
        throw new Error("Set --price, --quantity or both.");
      }
      const price =
        values.price === undefined
          ? found.price
          : round(
              values.price,
              m.tickSize,
              found.side === "buy" ? "down" : "up",
            );
      const quantity =
        values.quantity === undefined
          ? found.quantity
          : round(values.quantity, m.quantityStep);
      if (
        Number(price) <= 0 ||
        Number(quantity) <= 0 ||
        Number(quantity) < m.minQuantity
      ) {
        throw new Error(
          "Amended price or quantity is below the permitted minimum.",
        );
      }
      if (Number(quantity) <= found.filled)
        throw new Error(
          "Amended quantity must exceed the quantity already filled.",
        );
      if (
        m.maxLimitQuantity !== null &&
        Number(quantity) > m.maxLimitQuantity
      ) {
        throw new Error("Amended quantity exceeds the maximum order quantity.");
      }
      if (Number(price) * Number(quantity) < m.minValue)
        throw new Error("Amended order value is below the minimum.");
      await output(
        values.send
          ? await amend(symbol, id, price, quantity)
          : {
              submitted: false,
              action: "amend",
              symbol,
              clientOrderId: id,
              price,
              quantity,
            },
      );
      return;
    }
    case "cancel": {
      const id = required(values["client-order-id"], "--client-order-id");
      validateId(id);
      await output(
        values.send
          ? await cancel(symbol, id)
          : { submitted: false, action: "cancel", symbol, clientOrderId: id },
      );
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

main()
  .then(() => process.exit(process.exitCode ?? 0))
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
