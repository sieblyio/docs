import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { RestClient, WebsocketClient, type CurrencyPair, type DeleteSpotOrderReq, type GetSpotCandlesReq, type GetSpotOrderReq, type SpotAccount, type SpotCandle, type SpotHistoricTradeRecord, type SpotOrder, type SpotOrderBook, type SpotTicker, type SpotTrade, type SubmitSpotOrderReq } from "gateio-api";

interface Market {
  symbol: string; base: string; quote: string;
  priceStep: string; quantityStep: string; quoteStep: string;
  minQuantity: number; maxQuantity: number | null; maxMarketQuantity: number | null;
  minValue: number; maxValue: number | null;
}
interface Ticker {
  symbol: string; lastPrice: number | null; bid: number | null; ask: number | null;
  changePercent24h: number | null; volume24h: number | null; turnover24h: number | null;
}
interface Level { price: number; size: number; }
interface Book { time: string; bids: Level[]; asks: Level[]; }
interface Trade { id: string; time: string; side: string; price: number; quantity: number; }
interface Candle {
  time: string; open: number; high: number; low: number; close: number;
  volume: number; turnover: number; closed: boolean;
}
interface Fill {
  time: string; orderId: string; side: string; price: string;
  quantity: string; value: string; liquidity: string;
}
interface Order {
  side: "buy" | "sell";
  type: "limit" | "post-only" | "ioc" | "fok" | "market";
  price?: string; quantity?: string; quoteAmount?: string; clientOrderId: string;
}
interface StreamTicker { lastPrice?: number | null; volume24h?: number | null; }
interface Update { ticker?: StreamTicker; book?: Book; trade?: Trade; candle?: Candle; }
type Emit = (update: Update) => void;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  strict: true,
  options: {
    symbol: { type: "string" }, quote: { type: "string" },
    search: { type: "string" }, sort: { type: "string" },
    interval: { type: "string" }, limit: { type: "string" },
    seconds: { type: "string" }, port: { type: "string" },
    side: { type: "string" }, type: { type: "string" },
    price: { type: "string" }, quantity: { type: "string" },
    "quote-amount": { type: "string" }, "client-order-id": { type: "string" },
    format: { type: "string" }, out: { type: "string" },
    testnet: { type: "boolean", default: false },
    send: { type: "boolean", default: false },
    help: { type: "boolean", default: false },
  },
});

function required<T>(value: T | null | undefined | "", name: string): T {
  if (value === undefined || value === null || value === "") {
    throw new Error("Missing " + name + ".");
  }
  return value;
}
function numeric(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
function iso(ms: number): string {
  return new Date(ms).toISOString();
}
function bounded(value: string | undefined, fallback: number, min: number, max: number, name: string): number {
  const n = value === undefined ? fallback : Number(value);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error("--" + name + " must be an integer from " + min + " to " + max + ".");
  }
  return n;
}
function levels(rows: readonly (readonly unknown[])[]): Level[] {
  return rows.map((row) => ({ price: Number(row[0]), size: Number(row[1]) }))
    .filter((l) => Number.isFinite(l.price) && Number.isFinite(l.size) && l.price > 0 && l.size > 0);
}
function sortedBook(time: string, bids: Level[], asks: Level[]): Book {
  return {
    time,
    bids: [...bids].sort((a, b) => b.price - a.price),
    asks: [...asks].sort((a, b) => a.price - b.price),
  };
}
function spread(bid: number | null, ask: number | null): number | null {
  if (!bid || !ask || bid <= 0 || ask <= 0) return null;
  return (ask - bid) / ((ask + bid) / 2) * 10000;
}

const scale = 18;
const factor = 10n ** BigInt(scale);
function units(value: string): bigint {
  if (!/^\d+(\.\d{1,18})?$/.test(value)) {
    throw new Error("Expected a positive decimal number with at most 18 decimal places.");
  }
  const [whole = "0", fraction = ""] = value.split(".");
  const n = BigInt(whole) * factor + BigInt(fraction.padEnd(scale, "0"));
  if (n <= 0n) throw new Error("Price and quantity must be greater than zero.");
  return n;
}
function decimal(value: bigint): string {
  const fraction = (value % factor).toString().padStart(scale, "0").replace(/0+$/, "");
  return (value / factor).toString() + (fraction ? "." + fraction : "");
}
function align(value: string, step: string, mode: "down" | "up" = "down"): string {
  const n = units(value);
  const s = units(step);
  const count = n / s + (mode === "up" && n % s !== 0n ? 1n : 0n);
  if (count === 0n) throw new Error(value + " is smaller than the minimum increment " + step + ".");
  return decimal(count * s);
}

const intervals: Record<string, number> = {
  "1m": 60_000, "5m": 300_000, "15m": 900_000, "30m": 1_800_000,
  "1h": 3_600_000, "4h": 14_400_000, "1d": 86_400_000,
};
const interval = values.interval ?? "1h";
if (!Object.hasOwn(intervals, interval)) {
  throw new Error("Use an interval from: " + Object.keys(intervals).join(", ") + ".");
}

// Symbol is initialised before any command runs.
let symbol = "BTC_USDT";
const testnet = values.testnet ?? false;
const environment = testnet ? "testnet" : "production";
const client = new RestClient({ useTestnet: testnet }, { timeout: 10_000 });
let privateClient: RestClient | undefined;
function authenticated(): RestClient {
  if (!privateClient) {
    const prefix = testnet ? "GATEIO_TESTNET_API_" : "GATEIO_API_";
    privateClient = new RestClient({
      apiKey: required(process.env[prefix + "KEY"], prefix + "KEY"),
      apiSecret: required(process.env[prefix + "SECRET"], prefix + "SECRET"),
      useTestnet: testnet,
    }, { timeout: 10_000 });
  }
  return privateClient;
}
function decimalStep(precision: number): string {
  if (!Number.isInteger(precision) || precision < 0 || precision > 18) {
    throw new Error("Invalid decimal precision.");
  }
  return precision === 0 ? "1" : "0." + "0".repeat(precision - 1) + "1";
}
function normaliseSymbol(input: string): string {
  const parts = input.toUpperCase().replace(/[/-]/g, "_").split("_");
  if (parts.length === 2) return parts.join("_");
  const compact = parts[0] ?? "";
  for (const quote of ["USDT", "USDC", "USD", "BTC", "ETH", "GT"]) {
    if (compact.endsWith(quote) && compact.length > quote.length) {
      return compact.slice(0, -quote.length) + "_" + quote;
    }
  }
  return input.toUpperCase();
}
async function readMarkets(filter?: string): Promise<Market[]> {
  const rows: CurrencyPair[] = filter
    ? [await client.getSpotCurrencyPair({ currency_pair: filter })]
    : await client.getSpotCurrencyPairs();
  return rows
    .filter((m) => m.trade_status === "tradable" && m.id !== undefined)
    .map((m) => ({
      symbol: required(m.id, "currency pair"),
      base: m.base ?? "",
      quote: m.quote ?? "",
      priceStep: decimalStep(required(m.precision, "price precision")),
      quantityStep: decimalStep(required(m.amount_precision, "amount precision")),
      quoteStep: "0.01",
      minQuantity: Number(m.min_base_amount) || 0,
      maxQuantity: Number(m.max_base_amount) || null,
      maxMarketQuantity: Number(m.market_order_max_stock) || Number(m.max_base_amount) || null,
      minValue: Number(m.min_quote_amount) || 0,
      maxValue: Number(m.max_quote_amount) || null,
    }));
}
async function readTickers(filter?: string): Promise<Ticker[]> {
  const rows: SpotTicker[] = await client.getSpotTicker(
    filter ? { currency_pair: filter } : {},
  );
  return rows.map((t) => ({
    symbol: t.currency_pair,
    lastPrice: numeric(t.last),
    bid: numeric(t.highest_bid),
    ask: numeric(t.lowest_ask),
    changePercent24h: numeric(t.change_percentage),
    volume24h: numeric(t.base_volume),
    turnover24h: numeric(t.quote_volume),
  }));
}
async function readBook(): Promise<Book> {
  const b: SpotOrderBook = await client.getSpotOrderBook({
    currency_pair: symbol, limit: 50,
  });
  return sortedBook(iso(b.update), levels(b.bids), levels(b.asks));
}
async function readTrades(limit: number): Promise<Trade[]> {
  const rows: SpotTrade[] = await client.getSpotTrades({
    currency_pair: symbol, limit: Math.min(limit, 100),
  });
  return rows.map((t) => ({
    id: t.id, time: iso(Math.floor(Number(t.create_time_ms))), side: t.side,
    price: Number(t.price), quantity: Number(t.amount),
  })).sort((a, b) => b.time.localeCompare(a.time));
}
type CandleInterval = NonNullable<GetSpotCandlesReq["interval"]>;
async function readCandles(selected: string, limit: number): Promise<Candle[]> {
  const duration = intervals[selected];
  if (!duration || !Object.hasOwn(intervals, selected)) {
    throw new Error("Unsupported interval: " + selected);
  }
  const code: CandleInterval = selected === "1m" || selected === "5m" ||
    selected === "15m" || selected === "30m" || selected === "1h" ||
    selected === "4h" || selected === "1d" ? selected : "1h";
  const rows = new Map<number, Candle>();
  const step = duration / 1000;
  let oldestSeen = Infinity;
  while (rows.size < limit) {
    const size = Math.min(1000, limit - rows.size);
    const params: GetSpotCandlesReq = oldestSeen === Infinity
      ? { currency_pair: symbol, interval: code, limit: size }
      : {
        currency_pair: symbol, interval: code,
        from: oldestSeen - size * step, to: oldestSeen - step,
      };
    const data: SpotCandle[] = await client.getSpotCandles(params);
    if (data.length === 0) break;
    let added = 0;
    for (const c of data) {
      const start = Number(c[0]);
      oldestSeen = Math.min(oldestSeen, start);
      if (rows.has(start)) continue;
      added++;
      rows.set(start, {
        time: iso(start * 1000), open: Number(c[5]), high: Number(c[3]),
        low: Number(c[4]), close: Number(c[2]), volume: Number(c[6]),
        turnover: Number(c[1]), closed: String(c[7]) === "true",
      });
    }
    if (added === 0) break;
    if (rows.size < limit) await sleep(120);
  }
  return [...rows.entries()].sort((a, b) => a[0] - b[0]).slice(-limit).map(([, c]) => c);
}
function gateOrder(o: SpotOrder) {
  return {
    orderId: o.id ?? "",
    clientOrderId: (o.text ?? "").replace(/^t-/, ""),
    exchangeClientOrderId: o.text ?? "",
    symbol: o.currency_pair,
    side: o.side,
    type: o.type ?? "",
    price: o.price ?? "",
    amount: o.amount,
    amountCurrency: o.type === "market" && o.side === "buy" ? "quote" : "base",
    remaining: o.left ?? "",
    filledAmount: o.filled_amount ?? "",
    filledValue: o.filled_total ?? "",
    averagePrice: o.avg_deal_price ?? null,
    status: o.status ?? "",
  };
}
async function readAccount() {
  const auth = authenticated();
  const balances: SpotAccount[] = await auth.getSpotAccounts();
  const openOrders: ReturnType<typeof gateOrder>[] = [];
  for (let page = 1; page <= 5; page++) {
    const list: SpotOrder[] = await auth.getSpotOrders({
      currency_pair: symbol, status: "open", account: "spot", page, limit: 100,
    });
    openOrders.push(...list.map(gateOrder));
    if (list.length < 100) break;
  }
  return {
    environment,
    balances: balances
      .filter((a) => Number(a.available) !== 0 || Number(a.locked) !== 0)
      .map((a) => ({
        asset: a.currency, account: "spot", available: a.available, held: a.locked,
      })),
    openOrders,
  };
}
async function readHistory(limit: number): Promise<Fill[]> {
  const auth = authenticated();
  const fills: Fill[] = [];
  for (let page = 1; page <= 5 && fills.length < limit; page++) {
    const size = Math.min(100, limit);
    const data: SpotHistoricTradeRecord[] = await auth.getSpotTradingHistory({
      currency_pair: symbol, account: "spot", page, limit: size,
    });
    for (const f of data) {
      fills.push({
        time: iso(Math.floor(Number(f.create_time_ms))), orderId: f.order_id,
        side: f.side, price: f.price, quantity: f.amount,
        value: f.deal ?? String(Number(f.price) * Number(f.amount)),
        liquidity: f.role,
      });
    }
    if (data.length < size) break;
  }
  return fills.slice(0, limit);
}
function orderRequest(o: Order): SubmitSpotOrderReq {
  const request: SubmitSpotOrderReq = {
    currency_pair: symbol, account: "spot", side: o.side,
    type: o.type === "market" ? "market" : "limit",
    amount: o.quoteAmount ?? required(o.quantity, "--quantity"),
    text: "t-" + o.clientOrderId,
    auto_borrow: false,
  };
  if (o.type === "market") {
    request.time_in_force = "ioc";
  } else {
    request.price = required(o.price, "--price");
    request.time_in_force = o.type === "post-only" ? "poc"
      : o.type === "limit" ? "gtc" : o.type;
  }
  return request;
}
async function sendOrder(o: Order) {
  const request = orderRequest(o);
  if (!values.send) return { environment, submitted: false, order: request };
  console.error("Sending " + environment + " order with client order ID " + o.clientOrderId);
  const result: SpotOrder = await authenticated().submitSpotOrder(request);
  return { environment, submitted: true, order: gateOrder(result) };
}
function lookup(clientOid: string): GetSpotOrderReq {
  return { currency_pair: symbol, order_id: "t-" + clientOid, account: "spot" };
}
async function orderStatus(clientOid: string) {
  const o: SpotOrder = await authenticated().getSpotOrder(lookup(clientOid));
  if (o.currency_pair !== symbol) {
    throw new Error("The order does not belong to the selected Spot pair.");
  }
  return { environment, ...gateOrder(o) };
}
async function cancelOrder(clientOid: string) {
  const current = await orderStatus(clientOid);
  const request: DeleteSpotOrderReq = {
    currency_pair: symbol, order_id: required(current.orderId, "exchange order ID"),
    account: "spot",
  };
  if (!values.send) return { environment, cancelled: false, preview: request, order: current };
  const result: SpotOrder = await authenticated().cancelSpotOrder(request);
  return { environment, cancellationRequested: true, order: gateOrder(result) };
}
function startStream(emit: Emit, reset: () => void, fail: (error: unknown) => void) {
  const ws = new WebsocketClient({ useTestnet: testnet });
  ws.on("update", (message: unknown) => {
    if (!record(message) || !record(message.result)) return;
    const d = message.result;
    if (message.channel === "spot.tickers" && d.currency_pair === symbol) {
      const ticker: StreamTicker = {};
      if (d.last !== undefined) ticker.lastPrice = numeric(d.last);
      if (d.base_volume !== undefined) ticker.volume24h = numeric(d.base_volume);
      emit({ ticker });
    } else if (message.channel === "spot.order_book" && d.s === symbol &&
        Array.isArray(d.bids) && Array.isArray(d.asks)) {
      emit({ book: sortedBook(iso(Number(d.t)), levels(d.bids), levels(d.asks)) });
    } else if (message.channel === "spot.trades" && d.currency_pair === symbol) {
      emit({ trade: {
        id: String(d.id), time: iso(Math.floor(Number(d.create_time_ms))),
        side: String(d.side), price: Number(d.price), quantity: Number(d.amount),
      } });
    } else if (message.channel === "spot.candlesticks" &&
        d.n === interval + "_" + symbol) {
      emit({ candle: {
        time: iso(Number(d.t) * 1000), open: Number(d.o), high: Number(d.h),
        low: Number(d.l), close: Number(d.c),
        // Gate's Spot candle stream reports quote volume in v and base volume in a.
        volume: Number(d.a), turnover: Number(d.v), closed: d.w === true,
      } });
    }
  });
  ws.on("response", (message: unknown) => {
    if (record(message) && message.error) {
      fail(new Error("Gate.io rejected a WebSocket subscription: " + JSON.stringify(message.error)));
    }
  });
  ws.on("reconnect", reset);
  ws.on("exception", fail);
  ws.subscribe([
    { topic: "spot.tickers", payload: [symbol] },
    { topic: "spot.order_book", payload: [symbol, "5", "100ms"] },
    { topic: "spot.trades", payload: [symbol] },
    { topic: "spot.candlesticks", payload: [interval, symbol] },
  ], "spotV4");
  return () => ws.closeAll();
}


function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? ""
    : typeof value === "object" ? JSON.stringify(value) : String(value);
  // Prevent spreadsheet applications from treating text as a formula.
  const safe = typeof value === "string" && /^[=+@-]/.test(text) ? "'" + text : text;
  return /[",\r\n]/.test(safe) ? '"' + safe.replaceAll('"', '""') + '"' : safe;
}
async function output(data: unknown) {
  const format = values.format ?? (process.stdout.isTTY ? "table" : "json");
  let text: string;
  if (format === "csv" || format === "table") {
    if (!Array.isArray(data)) {
      if (format === "csv") throw new Error("CSV output is available for list commands.");
      if (!values.out) { console.log(JSON.stringify(data, null, 2)); return; }
      text = JSON.stringify(data, null, 2);
    } else if (format === "table" && !values.out) {
      console.table(data);
      return;
    } else {
      const rows = data.filter(record);
      const keys = [...new Set(rows.flatMap((r) => Object.keys(r)))];
      text = [keys.join(","), ...rows.map((r) => keys.map((k) => csvCell(r[k])).join(","))].join("\n");
      if (format === "table") text = JSON.stringify(data, null, 2);
    }
  } else if (format === "json") {
    text = JSON.stringify(data, null, 2);
  } else {
    throw new Error("--format must be json, csv or table.");
  }
  if (values.out) {
    await mkdir(dirname(values.out), { recursive: true });
    await writeFile(values.out, text + "\n", { mode: 0o600 });
    console.error("Saved " + values.out);
  } else {
    console.log(text);
  }
}

async function market(): Promise<Market> {
  const found = (await readMarkets(symbol)).find((m) => m.symbol === symbol);
  if (!found) throw new Error(symbol + " is not an active Gate.io Spot pair.");
  return found;
}
function side(): "buy" | "sell" {
  if (values.side !== "buy" && values.side !== "sell") {
    throw new Error("--side must be buy or sell.");
  }
  return values.side;
}
function summary(book: Book) {
  const bid = book.bids[0]?.price ?? null;
  const ask = book.asks[0]?.price ?? null;
  return {
    time: book.time,
    bestBid: bid,
    bestAsk: ask,
    spread: bid !== null && ask !== null ? ask - bid : null,
    spreadBasisPoints: spread(bid, ask),
    bidQuantity: book.bids.reduce((n, l) => n + l.size, 0),
    askQuantity: book.asks.reduce((n, l) => n + l.size, 0),
  };
}
function orderId(value: string): string {
  if (!/^[A-Za-z0-9]{1,28}$/.test(value)) {
    throw new Error("--client-order-id must contain 1 to 28 letters or digits, without the t- prefix.");
  }
  return value;
}
async function buildOrder(): Promise<Order> {
  const m = await market();
  const direction = side();
  const type = values.type ?? "limit";
  if (type !== "limit" && type !== "post-only" && type !== "ioc" &&
      type !== "fok" && type !== "market") {
    throw new Error("--type must be limit, post-only, ioc, fok or market.");
  }
  const o: Order = {
    side: direction, type,
    clientOrderId: orderId(values["client-order-id"] ?? randomUUID().replaceAll("-", "").slice(0, 28)),
  };
  if (type === "market" && direction === "buy" && values["quote-amount"] === undefined) {
    throw new Error("Use --quote-amount to specify the quote currency to spend on a market buy.");
  }
  if (values["quote-amount"] !== undefined) {
    if (type !== "market" || direction !== "buy") {
      throw new Error("--quote-amount is only available for market buy orders.");
    }
    if (values.quantity !== undefined) throw new Error("Use either --quantity or --quote-amount.");
    o.quoteAmount = align(values["quote-amount"], m.quoteStep);
  } else {
    o.quantity = align(required(values.quantity, "--quantity"), m.quantityStep);
    const q = Number(o.quantity);
    if (q < m.minQuantity) throw new Error("Minimum quantity is " + m.minQuantity + " " + m.base + ".");
    const max = type === "market" ? m.maxMarketQuantity : m.maxQuantity;
    if (max !== null && q > max) throw new Error("Maximum quantity is " + max + " " + m.base + ".");
  }
  if (type !== "market") {
    o.price = align(required(values.price, "--price"), m.priceStep, direction === "buy" ? "down" : "up");
  } else if (values.price !== undefined) {
    throw new Error("Do not supply --price for a market order.");
  }
  let estimatedValue: number;
  if (o.quoteAmount !== undefined) estimatedValue = Number(o.quoteAmount);
  else if (o.price !== undefined) estimatedValue = Number(o.price) * Number(o.quantity);
  else {
    const book = await readBook();
    const best = direction === "buy" ? book.asks[0] : book.bids[0];
    if (!best) throw new Error("The order book has no liquidity on the required side.");
    estimatedValue = best.price * Number(o.quantity);
  }
  if (estimatedValue < m.minValue) {
    throw new Error("Minimum order value is " + m.minValue + " " + m.quote + ".");
  }
  if (m.maxValue !== null && estimatedValue > m.maxValue) {
    throw new Error("Maximum order value is " + m.maxValue + " " + m.quote + ".");
  }
  return o;
}

async function estimate() {
  const direction = side();
  const requested = Number(decimal(units(required(values.quantity, "--quantity"))));
  const book = await readBook();
  let remaining = requested;
  let value = 0;
  let used = 0;
  for (const level of direction === "buy" ? book.asks : book.bids) {
    if (remaining <= 0) break;
    const q = Math.min(remaining, level.size);
    value += q * level.price;
    remaining -= q;
    used++;
  }
  const filled = requested - remaining;
  const best = direction === "buy" ? book.asks[0]?.price : book.bids[0]?.price;
  const average = filled > 0 ? value / filled : null;
  return {
    symbol, side: direction, requestedQuantity: requested,
    estimatedQuantity: filled, unfilledQuantity: Math.max(0, remaining),
    averagePrice: average, estimatedValue: value, levelsUsed: used,
    deviationBasisPoints: average !== null && best
      ? Math.abs(average - best) / best * 10000 : null,
    time: book.time,
  };
}


const html = `<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Gate.io Spot market</title>
<style>
body{font-family:system-ui,sans-serif;margin:2rem;color:#222}
section{display:flex;flex-wrap:wrap;gap:2rem}
table{border-collapse:collapse}td,th{padding:.3rem .6rem;text-align:right;border-bottom:1px solid #ddd}
canvas{width:100%;max-width:960px;height:260px;border:1px solid #ddd}
</style>
</head>
<body>
<h1 id="title">Gate.io Spot market</h1>
<p id="status">Connecting</p>
<p id="ticker"></p>
<h2>Candles</h2><canvas id="chart" width="960" height="260"></canvas>
<section>
<div><h2>Bids</h2><table id="bids"></table></div>
<div><h2>Asks</h2><table id="asks"></table></div>
<div><h2>Recent trades</h2><table id="trades"></table></div>
</section>
<script>
function show(id, text) { document.getElementById(id).textContent = text; }
function table(id, heading, rows) {
  const el = document.getElementById(id);
  el.replaceChildren();
  [heading, ...rows].forEach(function (row, index) {
    const tr = document.createElement("tr");
    row.forEach(function (value) {
      const cell = document.createElement(index === 0 ? "th" : "td");
      cell.textContent = String(value);
      tr.append(cell);
    });
    el.append(tr);
  });
}
const events = new EventSource("/api/events");
events.onmessage = function (event) {
  const s = JSON.parse(event.data);
  show("title", "Gate.io " + s.symbol);
  show("status", s.status);
  show("ticker", "Last price: " + (s.ticker.lastPrice ?? "waiting") +
    " | Bid: " + (s.summary?.bestBid ?? "waiting") +
    " | Ask: " + (s.summary?.bestAsk ?? "waiting"));
  const bids = s.book ? s.book.bids : [];
  const asks = s.book ? s.book.asks : [];
  table("bids", ["Price", "Quantity"], bids.map(function (l) { return [l.price, l.size]; }));
  table("asks", ["Price", "Quantity"], asks.map(function (l) { return [l.price, l.size]; }));
  table("trades", ["Time", "Side", "Price", "Quantity"],
    s.trades.map(function (t) { return [t.time, t.side, t.price, t.quantity]; }));
  const canvas = document.getElementById("chart");
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const candles = s.candles;
  if (!candles.length) return;
  const low = Math.min.apply(null, candles.map(function (c) { return c.low; }));
  const high = Math.max.apply(null, candles.map(function (c) { return c.high; }));
  const y = function (p) { return 250 - (p - low) / (high - low || 1) * 240; };
  const width = canvas.width / candles.length;
  candles.forEach(function (c, i) {
    const x = i * width + width / 2;
    ctx.strokeStyle = ctx.fillStyle = c.close >= c.open ? "#16803c" : "#c62828";
    ctx.beginPath(); ctx.moveTo(x, y(c.high)); ctx.lineTo(x, y(c.low)); ctx.stroke();
    ctx.fillRect(x - width * .3, Math.min(y(c.open), y(c.close)),
      Math.max(1, width * .6), Math.max(1, Math.abs(y(c.open) - y(c.close))));
  });
};
events.onerror = function () { show("status", "Dashboard connection lost"); };
<\/script>
</body>
</html>`;

async function stream(serve: boolean) {
  const seconds = bounded(values.seconds, serve ? 0 : 60, serve ? 0 : 1, 86400, "seconds");
  const port = bounded(values.port, 8788, 1, 65535, "port");
  const [tickerRows, initialBook, initialTrades, initialCandles] = await Promise.all([
    readTickers(symbol), readBook(), readTrades(20), readCandles(interval, 50),
  ]);
  let state = {
    status: "connecting",
    ticker: {
      lastPrice: tickerRows[0]?.lastPrice ?? null,
      volume24h: tickerRows[0]?.volume24h ?? null,
    } as StreamTicker,
    book: initialBook as Book | null,
    trades: initialTrades,
    candles: initialCandles,
  };
  function snapshot() {
    const book = state.book
      ? { time: state.book.time, bids: state.book.bids.slice(0, 10), asks: state.book.asks.slice(0, 10) }
      : null;
    return { symbol, ...state, book, trades: state.trades.slice(0, 20), summary: book ? summary(book) : null };
  }
  await new Promise<void>((resolve, reject) => {
    let finished = false;
    let stopStream: (() => void) | undefined;
    const listeners = new Set<(data: string) => void>();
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
      if (path === "/") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(html);
      } else if (path === "/api/snapshot") {
        res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" })
          .end(JSON.stringify(snapshot()));
      } else if (path === "/api/events") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream", "Cache-Control": "no-store",
          "Connection": "keep-alive",
        });
        const send = (data: string) => {
          if (!res.writableEnded && !res.destroyed) res.write("data: " + data + "\n\n");
        };
        send(JSON.stringify(snapshot()));
        listeners.add(send);
        req.on("close", () => listeners.delete(send));
      } else {
        res.writeHead(404).end();
      }
    });

    let timer: NodeJS.Timeout | undefined;
    const refresh = setInterval(() => {
      const data = JSON.stringify(snapshot());
      for (const send of listeners) send(data);
      if (!serve) {
        const s = snapshot();
        console.log(JSON.stringify({
          status: s.status, symbol, lastPrice: s.ticker.lastPrice,
          bestBid: s.summary?.bestBid ?? null, bestAsk: s.summary?.bestAsk ?? null,
          spreadBasisPoints: s.summary?.spreadBasisPoints ?? null,
          latestTrade: s.trades[0] ?? null, candle: s.candles.at(-1) ?? null,
        }));
      }
    }, 1000);

    function finish(error?: unknown) {
      if (finished) return;
      finished = true;
      clearInterval(refresh);
      if (timer) clearTimeout(timer);
      process.removeListener("SIGINT", stop);
      process.removeListener("SIGTERM", stop);
      stopStream?.();
      if (server.listening) {
        server.close();
        server.closeAllConnections();
      }
      if (error !== undefined) reject(error);
      else resolve();
    }
    function stop() { finish(); }
    function fail(error: unknown) { finish(error ?? new Error("WebSocket failed.")); }
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    if (seconds > 0) timer = setTimeout(stop, seconds * 1000);

    try {
      if (serve) {
        server.on("error", fail);
        server.listen(port, "127.0.0.1", () => {
          console.error("Dashboard: http://127.0.0.1:" + port);
        });
      }
      stopStream = startStream((update) => {
        if (finished) return;
        if (update.ticker) Object.assign(state.ticker, update.ticker);
        if (update.book) {
          state.book = update.book;
          state.status = "live";
        }
        if (update.trade) {
          const trade = update.trade;
          state.trades = [trade, ...state.trades.filter((t) => t.id !== trade.id)]
            .sort((a, b) => b.time.localeCompare(a.time)).slice(0, 50);
        }
        if (update.candle) {
          const candles = new Map(state.candles.map((c) => [c.time, c]));
          candles.set(update.candle.time, update.candle);
          state.candles = [...candles.values()]
            .sort((a, b) => a.time.localeCompare(b.time)).slice(-50);
        }
      }, () => {
        state = { ...state, status: "reconnecting", book: null };
      }, fail);
    } catch (error) {
      fail(error);
    }
  });
}

async function main() {
  const command = positionals[0] ?? "help";
  if (values.help || command === "help") {
    console.log([
      "Usage: node gateio-spot-api.mts <command> [options]",
      "Commands: markets, snapshot, estimate, candles, trades, account, history,",
      "          order, status, cancel, stream, serve",
      "Options: --symbol, --quote, --search, --sort, --interval, --limit,",
      "         --side, --type, --price, --quantity, --quote-amount,",
      "         --client-order-id, --format, --out, --seconds, --port, --testnet, --send",
    ].join("\n"));
    return;
  }
  if (positionals.length > 1) throw new Error("Supply only one command.");
  symbol = normaliseSymbol(values.symbol ?? "BTC_USDT");
  if (!/^[A-Z0-9]+_[A-Z0-9]+$/.test(symbol)) throw new Error("Use a pair such as BTC_USDT for --symbol.");

  switch (command) {
    case "markets": {
      const [markets, tickers] = await Promise.all([readMarkets(), readTickers()]);
      const bySymbol = new Map(tickers.map((t) => [t.symbol, t]));
      const quote = (values.quote ?? "USDT").toUpperCase();
      const search = (values.search ?? "").toUpperCase();
      const sort = values.sort ?? "turnover";
      if (!["turnover", "gainers", "losers", "spread"].includes(sort)) {
        throw new Error("--sort must be turnover, gainers, losers or spread.");
      }
      const rows = markets
        .filter((m) => (quote === "ALL" || m.quote === quote) && m.symbol.includes(search))
        .map((m) => {
          const t = bySymbol.get(m.symbol);
          const bid = t?.bid ?? null;
          const ask = t?.ask ?? null;
          return {
            symbol: m.symbol, base: m.base, quote: m.quote,
            lastPrice: t?.lastPrice ?? null, bid, ask,
            changePercent24h: t?.changePercent24h ?? null,
            volume24h: t?.volume24h ?? null, turnover24h: t?.turnover24h ?? null,
            spreadBasisPoints: spread(bid, ask),
            priceStep: m.priceStep, quantityStep: m.quantityStep,
            minQuantity: m.minQuantity, minValue: m.minValue,
          };
        });
      rows.sort((a, b) => {
        if (sort === "gainers") return (b.changePercent24h ?? -Infinity) - (a.changePercent24h ?? -Infinity);
        if (sort === "losers") return (a.changePercent24h ?? Infinity) - (b.changePercent24h ?? Infinity);
        if (sort === "spread") return (a.spreadBasisPoints ?? Infinity) - (b.spreadBasisPoints ?? Infinity);
        return (b.turnover24h ?? -Infinity) - (a.turnover24h ?? -Infinity);
      });
      await output(rows.slice(0, bounded(values.limit, 20, 1, 10000, "limit")));
      return;
    }
    case "snapshot": {
      const [rules, tickers, book, trades] = await Promise.all([
        market(), readTickers(symbol), readBook(), readTrades(10),
      ]);
      await output({ rules, ticker: tickers[0] ?? null, ...summary(book), bids: book.bids, asks: book.asks, trades });
      return;
    }
    case "estimate":
      await output(await estimate());
      return;
    case "candles":
      await output(await readCandles(interval, bounded(values.limit, 100, 1, 5000, "limit")));
      return;
    case "trades":
      await output(await readTrades(bounded(values.limit, 20, 1, 100, "limit")));
      return;
    case "account":
      await output(await readAccount());
      return;
    case "history":
      await output(await readHistory(bounded(values.limit, 50, 1, 500, "limit")));
      return;
    case "order": {
      const order = await buildOrder();
      try {
        await output(await sendOrder(order));
      } catch (error) {
        throw new Error(describe(error) + ". Check status for client order ID " +
          order.clientOrderId + " before sending another order.");
      }
      return;
    }
    case "status":
      await output(await orderStatus(orderId(required(values["client-order-id"], "--client-order-id"))));
      return;
    case "cancel":
      await output(await cancelOrder(orderId(required(values["client-order-id"], "--client-order-id"))));
      return;
    case "stream":
    case "serve":
      await market();
      await stream(command === "serve");
      return;
    default:
      throw new Error("Unknown command " + command + ". Use --help to list commands.");
  }
}

function describe(error: unknown): string {
  if (record(error)) {
    if (record(error.body) && error.body.label !== undefined) {
      return String(error.body.label) + " " + String(error.body.message ?? "");
    }
    if (record(error.body) && error.body.code !== undefined) {
      return String(error.body.code) + " " + String(error.body.msg ?? "");
    }
    if (typeof error.message === "string") return error.message;
    if (record(error.message)) {
      return String(error.message.code ?? "") + " " + String(error.message.msg ?? "");
    }
    if (error.code !== undefined) return "Error " + String(error.code);
  }
  return typeof error === "string" ? error : "Unknown error";
}

main().then(() => {
  process.exit(process.exitCode ?? 0);
}).catch((error: unknown) => {
  console.error("Gate.io: " + describe(error));
  process.exit(1);
});
