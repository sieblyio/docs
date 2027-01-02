import { randomUUID, createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename } from "node:path";
import { parseArgs } from "node:util";
import {
  CBAdvancedTradeClient,
  WebsocketClient,
  WS_KEY_MAP,
  type GetAdvTradePublicProductCandlesRequest,
  type PreviewAdvTradeOrderRequest,
  type SubmitAdvTradeOrderRequest,
} from "coinbase-api";

type AdvTradeCandle = Awaited<
  ReturnType<CBAdvancedTradeClient["getPublicProductCandles"]>
>["candles"][number];
type AdvTradeOrder = Awaited<
  ReturnType<CBAdvancedTradeClient["getOrder"]>
>["order"];
type Side = "BUY" | "SELL";
type Granularity = GetAdvTradePublicProductCandlesRequest["granularity"];
interface Bar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}
interface Product {
  id: string;
  base: string;
  quote: string;
  baseIncrement: number;
  priceIncrement: number;
  minBase: number;
  maxBase: number;
  minQuote: number;
  maxQuote: number;
}
interface Config {
  products: string[];
  interval: string;
  rule: "sma" | "rsi";
  fast: number;
  slow: number;
  rsiPeriod: number;
  oversold: number;
  overbought: number;
  capital: number;
  stop: number;
  slippage: number;
  costBps: number;
}
interface Position {
  cash: number;
  quantity: number;
  entry: number;
  lastCandle: number;
  costs: number;
}
interface Pending {
  clientId: string;
  orderId?: string;
  product: string;
  side: Side;
  size: string;
  price: string;
  created: number;
  candle: number;
  reason: string;
}
interface Fill {
  time: number;
  product: string;
  side: Side;
  quantity: number;
  price: number;
  cost: number;
  reason: string;
  clientId: string;
}
interface State {
  version: 1;
  mode: "paper" | "live";
  config: Config;
  account: string;
  portfolio: string;
  positions: Record<string, Position>;
  pending?: Pending;
  fills: Fill[];
}
interface Indicator {
  fast: number;
  slow: number;
  rsi: number;
  signal: Side | "HOLD";
}

const intervals: Record<string, { granularity: Granularity; seconds: number }> =
  {
    "1m": { granularity: "ONE_MINUTE", seconds: 60 },
    "5m": { granularity: "FIVE_MINUTE", seconds: 300 },
    "15m": { granularity: "FIFTEEN_MINUTE", seconds: 900 },
    "30m": { granularity: "THIRTY_MINUTE", seconds: 1800 },
    "1h": { granularity: "ONE_HOUR", seconds: 3600 },
    "4h": { granularity: "FOUR_HOUR", seconds: 14400 },
    "1d": { granularity: "ONE_DAY", seconds: 86400 },
  };
function obj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function number(v: unknown, name: string): number {
  const n =
    typeof v === "number"
      ? v
      : typeof v === "string" && v.trim() !== ""
        ? Number(v)
        : NaN;
  if (!Number.isFinite(n)) throw new Error(name + " must be a finite number.");
  return n;
}
function range(
  raw: string | undefined,
  fallback: number,
  name: string,
  min: number,
  max: number,
  integer = false,
): number {
  const n = raw === undefined ? fallback : number(raw, name);
  if (n < min || n > max || (integer && !Number.isInteger(n))) {
    throw new Error(
      name +
        " must be between " +
        min +
        " and " +
        max +
        (integer ? " and must be an integer." : "."),
    );
  }
  return n;
}
function intervalOf(name: string) {
  const value = Object.hasOwn(intervals, name) ? intervals[name] : undefined;
  if (!value)
    throw new Error(
      "--interval must be one of " + Object.keys(intervals).join(", "),
    );
  return value;
}
function text(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
function print(v: unknown): void {
  console.log(JSON.stringify(v));
}
function write(file: string, value: unknown): void {
  const tmp = file + "." + process.pid + ".tmp";
  writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, file);
}
function position(state: Pick<State, "positions">, id: string): Position {
  const p = state.positions[id];
  if (!p) throw new Error("Missing position for " + id);
  return p;
}
function initial(config: Config): Record<string, Position> {
  return Object.fromEntries(
    config.products.map((id) => [
      id,
      {
        cash: config.capital / config.products.length,
        quantity: 0,
        entry: 0,
        lastCandle: 0,
        costs: 0,
      },
    ]),
  );
}

// #region data
export async function getProduct(
  client: CBAdvancedTradeClient,
  id: string,
): Promise<Product> {
  const p = await client.getPublicProduct({ product_id: id });
  if (
    p.product_type !== "SPOT" ||
    p.is_disabled ||
    p.trading_disabled ||
    p.cancel_only ||
    p.post_only ||
    p.view_only ||
    p.auction_mode ||
    p.status !== "online"
  ) {
    throw new Error(id + " is not an available Spot market for this bot.");
  }
  if (p.product_id !== id) {
    throw new Error(
      "Coinbase returned " +
        p.product_id +
        " for " +
        id +
        ". Use the returned product ID.",
    );
  }
  const baseIncrement = number(p.base_increment, "Base increment");
  const priceIncrement = number(
    p.price_increment || p.quote_increment,
    "Price increment",
  );
  if (baseIncrement <= 0 || priceIncrement <= 0)
    throw new Error("Invalid increments for " + id);
  return {
    id,
    base: p.base_currency_id,
    quote: p.quote_currency_id,
    baseIncrement,
    priceIncrement,
    minBase: number(p.base_min_size, "Minimum base size"),
    maxBase: number(p.base_max_size, "Maximum base size"),
    minQuote: number(p.quote_min_size, "Minimum quote size"),
    maxQuote: number(p.quote_max_size, "Maximum quote size"),
  };
}

function bars(
  data: AdvTradeCandle[],
  start: number,
  end: number,
  step: number,
): Bar[] {
  if (!Array.isArray(data))
    throw new Error("Coinbase returned no candle array.");
  const map = new Map<number, Bar>();
  for (const c of data) {
    const time = number(c.start, "Candle time");
    if (time < start || time + step > end) continue;
    const b = {
      time,
      open: number(c.open, "Open"),
      high: number(c.high, "High"),
      low: number(c.low, "Low"),
      close: number(c.close, "Close"),
    };
    if (
      time % step !== 0 ||
      b.low <= 0 ||
      b.high < Math.max(b.open, b.close, b.low) ||
      b.low > Math.min(b.open, b.close)
    ) {
      throw new Error("Invalid Coinbase candle.");
    }
    map.set(time, b);
  }
  return [...map.values()].sort((a, b) => a.time - b.time);
}

export async function history(
  client: CBAdvancedTradeClient,
  id: string,
  config: Config,
  count: number,
): Promise<Bar[]> {
  const { seconds: step, granularity } = intervalOf(config.interval);
  const end = Math.floor(Date.now() / 1000 / step) * step;
  const start = end - count * step;
  const result: Bar[] = [];
  for (let cursor = start; cursor < end; cursor += 300 * step) {
    const stop = Math.min(end, cursor + 300 * step);
    const response = await client.getPublicProductCandles({
      product_id: id,
      start: String(cursor),
      end: String(stop - step),
      granularity,
      limit: 300,
    });
    result.push(...bars(response.candles, cursor, stop, step));
  }
  return result;
}

async function quote(client: CBAdvancedTradeClient, id: string) {
  const { pricebook } = await client.getPublicProductBook({
    product_id: id,
    limit: 1,
  });
  const bid = number(pricebook.bids[0]?.price, "Best bid");
  const ask = number(pricebook.asks[0]?.price, "Best ask");
  const time = Date.parse(pricebook.time ?? "");
  if (bid <= 0 || ask < bid) throw new Error("Invalid order book for " + id);
  if (!Number.isFinite(time) || Date.now() - time > 60000) {
    throw new Error("Stale order book for " + id);
  }
  return { bid, ask };
}
// #endregion

// #region signals
function average(values: number[], end: number, period: number): number {
  const slice = values.slice(end - period + 1, end + 1);
  if (slice.length !== period)
    throw new Error("Not enough prices for the moving average.");
  return slice.reduce((a, b) => a + b, 0) / period;
}
function rsi(values: number[], period: number): number[] {
  const result = values.map(() => NaN);
  let gain = 0,
    loss = 0;
  const value = () =>
    loss === 0 ? (gain === 0 ? 50 : 100) : 100 - 100 / (1 + gain / loss);
  for (let i = 1; i < values.length; i++) {
    const change = (values[i] ?? 0) - (values[i - 1] ?? 0);
    const up = Math.max(change, 0),
      down = Math.max(-change, 0);
    if (i <= period) {
      gain += up / period;
      loss += down / period;
    } else {
      gain = (gain * (period - 1) + up) / period;
      loss = (loss * (period - 1) + down) / period;
    }
    if (i >= period) result[i] = value();
  }
  return result;
}

export function indicators(data: Bar[], config: Config): Indicator[] {
  const closes = data.map((b) => b.close);
  const strengths = rsi(closes, config.rsiPeriod);
  return data.map((_, i) => {
    if (i < config.slow) return { fast: 0, slow: 0, rsi: 0, signal: "HOLD" };
    const fast = average(closes, i, config.fast);
    const slow = average(closes, i, config.slow);
    const previousFast = average(closes, i - 1, config.fast);
    const previousSlow = average(closes, i - 1, config.slow);
    const strength = strengths[i] ?? 50;
    const previousStrength = strengths[i - 1] ?? 50;
    let signal: Indicator["signal"] = "HOLD";
    if (config.rule === "sma") {
      if (previousFast <= previousSlow && fast > slow) signal = "BUY";
      if (previousFast >= previousSlow && fast < slow) signal = "SELL";
    } else {
      if (previousStrength < config.oversold && strength >= config.oversold)
        signal = "BUY";
      if (previousStrength <= config.overbought && strength > config.overbought)
        signal = "SELL";
    }
    return { fast, slow, rsi: strength, signal };
  });
}

function round(
  value: number,
  increment: number,
  direction: "up" | "down",
): string {
  const units = value / increment;
  const whole =
    direction === "down" ? Math.floor(units + 1e-8) : Math.ceil(units - 1e-8);
  const raw = String(increment);
  let digits = raw.includes(".") ? (raw.split(".")[1] ?? "").length : 0;
  if (raw.includes("e-")) digits = Number(raw.split("e-")[1]);
  return (whole * increment).toFixed(Math.min(digits, 18));
}

export function makeOrder(
  p: Product,
  pos: Position,
  side: Side,
  marketPrice: number,
  config: Config,
): { size: string; price: string } | undefined {
  const limit =
    side === "BUY"
      ? round(
          marketPrice * (1 + config.slippage / 100),
          p.priceIncrement,
          "down",
        )
      : round(
          marketPrice * (1 - config.slippage / 100),
          p.priceIncrement,
          "up",
        );
  const price = Number(limit);
  if (price <= 0) return undefined;
  const requested =
    side === "BUY"
      ? pos.cash / (price * (1 + config.costBps / 10000))
      : pos.quantity;
  const size = round(
    Math.min(requested, p.maxBase, p.maxQuote / price),
    p.baseIncrement,
    "down",
  );
  if (
    Number(size) <= 0 ||
    Number(size) < p.minBase ||
    Number(size) * price < p.minQuote
  ) {
    return undefined;
  }
  return { size, price: limit };
}
// #endregion

function apply(state: Pick<State, "positions" | "fills">, fill: Fill): void {
  const p = position(state, fill.product);
  if (fill.quantity > 0) {
    if (fill.side === "BUY") {
      p.entry =
        (p.quantity * p.entry + fill.quantity * fill.price) /
        (p.quantity + fill.quantity);
      p.quantity += fill.quantity;
      p.cash -= fill.quantity * fill.price + fill.cost;
    } else {
      if (fill.quantity > p.quantity + 1e-10) {
        throw new Error(
          "Sell fill exceeds the bot's recorded quantity for " + fill.product,
        );
      }
      p.quantity = Math.max(0, p.quantity - fill.quantity);
      p.cash += fill.quantity * fill.price - fill.cost;
      if (p.quantity < 1e-12) {
        p.quantity = 0;
        p.entry = 0;
      }
    }
    p.costs += fill.cost;
    state.fills.push(fill);
  }
}

// #region backtest
export function backtest(p: Product, data: Bar[], config: Config) {
  const cash = config.capital / config.products.length;
  const state = {
    positions: {
      [p.id]: { cash, quantity: 0, entry: 0, lastCandle: 0, costs: 0 },
    },
    fills: new Array<Fill>(),
  };
  const pos = position(state, p.id);
  const signals = indicators(data, config);
  let peak = cash,
    maxDrawdown = 0,
    gaps = 0;
  const step = intervalOf(config.interval).seconds;

  function trade(
    side: Side,
    market: number,
    time: number,
    reason: string,
  ): void {
    const order = makeOrder(p, pos, side, market, config);
    if (!order) return;
    const price = Number(order.price),
      quantity = Number(order.size);
    apply(state, {
      time: time * 1000,
      product: p.id,
      side,
      quantity,
      price,
      cost: (quantity * price * config.costBps) / 10000,
      reason,
      clientId: "",
    });
  }
  for (let i = config.slow + 1; i < data.length; i++) {
    const b = data[i],
      previous = data[i - 1];
    if (!b || !previous) continue;
    if (b.time - previous.time > step) gaps++;
    const signal = signals[i - 1]?.signal;
    if (pos.quantity > 0 && b.open <= pos.entry * (1 - config.stop / 100)) {
      trade("SELL", b.open, b.time, "stop-loss");
    } else if (signal === "BUY" && pos.quantity === 0) {
      trade("BUY", b.open, b.time, config.rule);
    } else if (signal === "SELL" && pos.quantity > 0) {
      trade("SELL", b.open, b.time, config.rule);
    }
    // A newly entered position can also reach its stop during the same candle.
    if (pos.quantity > 0) {
      const stop = pos.entry * (1 - config.stop / 100);
      if (b.low <= stop)
        trade("SELL", Math.min(b.open, stop), b.time, "stop-loss");
    }
    const equity = pos.cash + pos.quantity * b.close;
    peak = Math.max(peak, equity);
    maxDrawdown = Math.max(maxDrawdown, ((peak - equity) / peak) * 100);
  }
  const last = data[data.length - 1];
  if (!last || data.length <= config.slow + 1)
    throw new Error("Not enough candles for " + p.id);
  const first = data[config.slow + 1];
  if (!first) throw new Error("Not enough candles for " + p.id);
  const equity = pos.cash + pos.quantity * last.close;
  const holdPosition: Position = {
    cash,
    quantity: 0,
    entry: 0,
    lastCandle: 0,
    costs: 0,
  };
  const hold = makeOrder(p, holdPosition, "BUY", first.open, config);
  const holdQuantity = hold ? Number(hold.size) : 0;
  const holdCost = hold ? holdQuantity * Number(hold.price) : 0;
  const holdEquity =
    cash - holdCost * (1 + config.costBps / 10000) + holdQuantity * last.close;
  return {
    product: p.id,
    candles: data.length,
    gaps,
    initialCash: cash,
    finalEquity: equity,
    returnPercent: (equity / cash - 1) * 100,
    buyAndHoldEquity: holdEquity,
    maxDrawdownPercent: maxDrawdown,
    remainingQuantity: pos.quantity,
    costs: pos.costs,
    fills: state.fills,
  };
}

// #endregion

// #region live
export type TradingClient = Pick<
  CBAdvancedTradeClient,
  | "getAccounts"
  | "previewOrder"
  | "submitOrder"
  | "getOrder"
  | "getOrders"
  | "cancelOrders"
>;

async function pause(ms: number): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, ms));
}
async function balance(
  client: TradingClient,
  currency: string,
  portfolio: string,
): Promise<number> {
  let cursor: string | undefined;
  let total = 0;
  const seen = new Set<string>();
  do {
    const page = await client.getAccounts({
      limit: 250,
      ...(cursor ? { cursor } : {}),
      ...(portfolio ? { retail_portfolio_id: portfolio } : {}),
    });
    for (const a of page.accounts) {
      if (
        a.currency === currency &&
        (!portfolio || a.retail_portfolio_id === portfolio)
      ) {
        total += number(a.available_balance.value, currency + " balance");
      }
    }
    if (!page.has_next) return total;
    if (!page.cursor || seen.has(page.cursor))
      throw new Error("Invalid Coinbase account cursor.");
    cursor = page.cursor;
    seen.add(cursor);
  } while (cursor);
  throw new Error("Incomplete Coinbase account response.");
}

async function findOrder(
  client: TradingClient,
  state: State,
  pending: Pending,
): Promise<AdvTradeOrder> {
  if (pending.orderId) {
    const { order } = await client.getOrder({ order_id: pending.orderId });
    if (
      order.client_order_id !== pending.clientId ||
      order.product_id !== pending.product
    ) {
      throw new Error("Coinbase order does not match the saved order.");
    }
    return order;
  }
  let cursor: string | undefined;
  const seen = new Set<string>();
  do {
    const page = await client.getOrders({
      product_ids: [pending.product],
      start_date: new Date(pending.created - 60000).toISOString(),
      limit: 100,
      ...(cursor ? { cursor } : {}),
      ...(state.portfolio ? { retail_portfolio_id: state.portfolio } : {}),
    });
    const found = page.orders.find(
      (o) => o.client_order_id === pending.clientId,
    );
    if (found) return found;
    if (!page.has_next) break;
    if (!page.cursor || seen.has(page.cursor))
      throw new Error("Invalid Coinbase order cursor.");
    cursor = page.cursor;
    seen.add(cursor);
  } while (cursor);
  throw new Error(
    "Cannot find Coinbase order " +
      pending.clientId +
      ". Check the account; the bot will not resend this order.",
  );
}

export async function reconcile(
  client: TradingClient,
  state: State,
  file: string,
  wait = pause,
): Promise<void> {
  const pending = state.pending;
  if (!pending) return;
  let cancelled = false;
  for (let attempt = 0; attempt < 6; attempt++) {
    const order = await findOrder(client, state, pending);
    pending.orderId = order.order_id;
    if (
      ["FILLED", "CANCELLED", "CANCELED", "EXPIRED", "FAILED"].includes(
        order.status,
      )
    ) {
      const quantity = number(order.filled_size, "Filled size");
      const value =
        quantity > 0 ? number(order.filled_value, "Filled value") : 0;
      const cost =
        order.total_fees === ""
          ? 0
          : number(order.total_fees, "Order trading cost");
      if (
        quantity < 0 ||
        quantity > Number(pending.size) + 1e-10 ||
        value < 0 ||
        cost < 0
      ) {
        throw new Error("Invalid fill data for " + pending.clientId);
      }
      apply(state, {
        time: Date.now(),
        product: pending.product,
        side: pending.side,
        quantity,
        price: quantity > 0 ? value / quantity : 0,
        cost,
        reason: pending.reason,
        clientId: pending.clientId,
      });
      const p = position(state, pending.product);
      p.lastCandle = Math.max(p.lastCandle, pending.candle);
      delete state.pending;
      write(file, state);
      print({
        event: "order",
        product: pending.product,
        side: pending.side,
        orderId: order.order_id,
        status: order.status,
        quantity,
        value,
        cost,
      });
      return;
    }
    if (!cancelled && ["OPEN", "QUEUED", "PENDING"].includes(order.status)) {
      await client.cancelOrders({ order_ids: [order.order_id] });
      cancelled = true;
    }
    write(file, state);
    await wait(1000);
  }
  throw new Error(
    "Coinbase order " +
      pending.clientId +
      " is still unresolved. Restart later to check its status.",
  );
}

export async function execute(
  client: TradingClient,
  state: State,
  file: string,
  p: Product,
  side: Side,
  order: { size: string; price: string },
  candle: number,
  reason: string,
): Promise<void> {
  if (state.pending)
    throw new Error("Reconcile the pending order before sending another.");
  const required =
    side === "BUY"
      ? Number(order.size) *
        Number(order.price) *
        (1 + state.config.costBps / 10000)
      : Number(order.size);
  const currency = side === "BUY" ? p.quote : p.base;
  const available = await balance(client, currency, state.portfolio);
  if (available + 1e-12 < required) {
    throw new Error(
      "Insufficient available " + currency + " for " + p.id + ".",
    );
  }
  const open = await client.getOrders({
    product_ids: [p.id],
    order_status: ["OPEN"],
    limit: 100,
    ...(state.portfolio ? { retail_portfolio_id: state.portfolio } : {}),
  });
  if (open.orders.length) {
    throw new Error("Another open Coinbase order exists for " + p.id + ".");
  }
  const request: PreviewAdvTradeOrderRequest = {
    product_id: p.id,
    side,
    order_configuration: {
      sor_limit_ioc: { base_size: order.size, limit_price: order.price },
    },
    ...(state.portfolio ? { retail_portfolio_id: state.portfolio } : {}),
  };
  const preview = await client.previewOrder(request);
  if (preview.errs.length)
    throw new Error("Coinbase preview rejected: " + preview.errs.join(", "));
  if (side === "BUY") {
    const commission = number(
      preview.commission_total || "0",
      "Preview trading cost",
    );
    if (
      Number(order.size) * Number(order.price) + commission >
      position(state, p.id).cash + 1e-8
    ) {
      throw new Error(
        "Increase --cost-bps: Coinbase preview returned a higher trading cost than the configured allowance.",
      );
    }
  }
  const pending: Pending = {
    clientId: randomUUID(),
    product: p.id,
    side,
    ...order,
    created: Date.now(),
    candle,
    reason,
  };
  state.pending = pending;
  write(file, state);
  const submit: SubmitAdvTradeOrderRequest = {
    ...request,
    client_order_id: pending.clientId,
    ...(preview.preview_id ? { preview_id: preview.preview_id } : {}),
  };
  const response = await client.submitOrder(submit);
  if (!response.success) {
    delete state.pending;
    const pos = position(state, p.id);
    pos.lastCandle = Math.max(pos.lastCandle, candle);
    write(file, state);
    throw new Error(
      "Coinbase rejected the order: " +
        (response.error_response?.message ?? "unknown error"),
    );
  }
  if (response.success_response?.order_id) {
    pending.orderId = response.success_response.order_id;
    write(file, state);
  }
  await reconcile(client, state, file);
}
// #endregion

function finiteFields(v: Record<string, unknown>, keys: string[]): boolean {
  return keys.every((k) => typeof v[k] === "number" && Number.isFinite(v[k]));
}
function isConfig(v: unknown): v is Config {
  return (
    obj(v) &&
    Array.isArray(v.products) &&
    v.products.length > 0 &&
    v.products.every((x) => typeof x === "string") &&
    typeof v.interval === "string" &&
    Object.hasOwn(intervals, v.interval) &&
    (v.rule === "sma" || v.rule === "rsi") &&
    finiteFields(v, [
      "fast",
      "slow",
      "rsiPeriod",
      "oversold",
      "overbought",
      "capital",
      "stop",
      "slippage",
      "costBps",
    ])
  );
}
function isState(v: unknown): v is State {
  if (
    !obj(v) ||
    v.version !== 1 ||
    (v.mode !== "paper" && v.mode !== "live") ||
    !isConfig(v.config) ||
    typeof v.account !== "string" ||
    typeof v.portfolio !== "string" ||
    !obj(v.positions) ||
    !Array.isArray(v.fills)
  )
    return false;
  const positions = v.positions;
  if (
    !v.config.products.every((id) => {
      const p = positions[id];
      return (
        obj(p) &&
        finiteFields(p, ["cash", "quantity", "entry", "lastCandle", "costs"])
      );
    })
  )
    return false;
  const pending = v.pending;
  if (
    pending !== undefined &&
    !(
      obj(pending) &&
      typeof pending.clientId === "string" &&
      (pending.orderId === undefined || typeof pending.orderId === "string") &&
      typeof pending.product === "string" &&
      v.config.products.includes(pending.product) &&
      (pending.side === "BUY" || pending.side === "SELL") &&
      typeof pending.size === "string" &&
      typeof pending.price === "string" &&
      typeof pending.created === "number" &&
      typeof pending.candle === "number" &&
      typeof pending.reason === "string"
    )
  )
    return false;
  return v.fills.every(
    (f) =>
      obj(f) &&
      typeof f.product === "string" &&
      (f.side === "BUY" || f.side === "SELL") &&
      finiteFields(f, ["time", "quantity", "price", "cost"]) &&
      typeof f.reason === "string" &&
      typeof f.clientId === "string",
  );
}
function load(file: string): State {
  const v: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (!isState(v)) throw new Error("Invalid Coinbase bot state: " + file);
  return v;
}
function authenticated(): { client: CBAdvancedTradeClient; account: string } {
  const apiKey = process.env.COINBASE_API_KEY;
  const apiSecret = process.env.COINBASE_API_SECRET;
  if (!apiKey || !apiSecret)
    throw new Error("Set COINBASE_API_KEY and COINBASE_API_SECRET.");
  return {
    client: new CBAdvancedTradeClient(
      { apiKey, apiSecret },
      { timeout: 10000 },
    ),
    account: createHash("sha256").update(apiKey).digest("hex"),
  };
}

export async function main(args = process.argv.slice(2)): Promise<void> {
  const { values: v, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      products: { type: "string" },
      interval: { type: "string" },
      rule: { type: "string" },
      fast: { type: "string" },
      slow: { type: "string" },
      "rsi-period": { type: "string" },
      oversold: { type: "string" },
      overbought: { type: "string" },
      capital: { type: "string" },
      stop: { type: "string" },
      slippage: { type: "string" },
      "cost-bps": { type: "string" },
      days: { type: "string" },
      poll: { type: "string" },
      minutes: { type: "string" },
      state: { type: "string" },
      out: { type: "string" },
      portfolio: { type: "string" },
      once: { type: "boolean", default: false },
      execute: { type: "boolean", default: false },
      recover: { type: "boolean", default: false },
    },
  });
  const command = positionals[0] ?? "signal";
  if (
    positionals.length > 1 ||
    !["signal", "backtest", "paper", "trade", "status", "close"].includes(
      command,
    )
  ) {
    throw new Error("Use signal, backtest, paper, trade, status or close.");
  }
  if (v.execute && command !== "trade" && command !== "close") {
    throw new Error("--execute is only used with trade or close.");
  }
  const live =
    (command === "trade" || command === "close") && Boolean(v.execute);
  const persistent = live || command === "paper";
  const mode =
    live || command === "close" || command === "trade" ? "live" : "paper";
  const file =
    v.state ??
    (mode === "live" ? "coinbase-bot-live.json" : "coinbase-bot-paper.json");
  const publicClient = new CBAdvancedTradeClient({}, { timeout: 10000 });

  if (command === "status") {
    const state = load(file);
    if (v.recover) {
      if (state.mode !== "live")
        throw new Error("Recovery requires a live state file.");
      const auth = authenticated();
      if (auth.account !== state.account)
        throw new Error("State belongs to a different Coinbase API key.");
      const lock = file + ".lock",
        fd = openSync(lock, "wx", 0o600);
      try {
        await reconcile(auth.client, state, file);
      } finally {
        closeSync(fd);
        unlinkSync(lock);
      }
    }
    console.log(JSON.stringify(state, null, 2));
    return;
  }

  const existing = persistent && existsSync(file) ? load(file) : undefined;
  if (command === "close" && !existsSync(file))
    throw new Error("No saved live bot state.");
  const closeState = command === "close" ? load(file) : undefined;
  const prev = (existing ?? closeState)?.config;
  const rule = v.rule ?? prev?.rule ?? "sma";
  if (rule !== "sma" && rule !== "rsi")
    throw new Error("--rule must be sma or rsi.");
  const config: Config = {
    products: v.products?.split(",").map((s) => s.trim().toUpperCase()) ??
      prev?.products ?? ["BTC-USD", "ETH-USD"],
    interval: v.interval ?? prev?.interval ?? "1h",
    rule,
    fast: range(v.fast, prev?.fast ?? 9, "--fast", 1, 200, true),
    slow: range(v.slow, prev?.slow ?? 21, "--slow", 2, 300, true),
    rsiPeriod: range(
      v["rsi-period"],
      prev?.rsiPeriod ?? 14,
      "--rsi-period",
      2,
      100,
      true,
    ),
    oversold: range(v.oversold, prev?.oversold ?? 30, "--oversold", 1, 98),
    overbought: range(
      v.overbought,
      prev?.overbought ?? 70,
      "--overbought",
      2,
      99,
    ),
    capital: range(v.capital, prev?.capital ?? 200, "--capital", 1, 10000000),
    stop: range(v.stop, prev?.stop ?? 3, "--stop", 0.1, 50),
    slippage: range(v.slippage, prev?.slippage ?? 0.2, "--slippage", 0, 5),
    costBps: range(v["cost-bps"], prev?.costBps ?? 60, "--cost-bps", 0, 1000),
  };
  if (config.fast >= config.slow || config.oversold >= config.overbought) {
    throw new Error(
      "--fast must be less than --slow, and --oversold less than --overbought.",
    );
  }
  if (config.rsiPeriod >= config.slow) {
    throw new Error(
      "--slow must be greater than --rsi-period so both indicators are ready.",
    );
  }
  if (
    config.products.length < 1 ||
    config.products.length > 10 ||
    new Set(config.products).size !== config.products.length ||
    config.products.some((id) => !/^[A-Z0-9]+-[A-Z0-9]+$/.test(id))
  ) {
    throw new Error(
      "Specify 1 to 10 different Spot products, such as BTC-USD,ETH-USD.",
    );
  }
  const step = intervalOf(config.interval).seconds;
  const products: Product[] = [];
  for (const id of config.products)
    products.push(await getProduct(publicClient, id));
  if (new Set(products.map((p) => p.quote)).size !== 1) {
    throw new Error("All products must use the same quote currency.");
  }

  if (command === "backtest") {
    const days = range(v.days, 30, "--days", 1, 365);
    const count = Math.ceil((days * 86400) / step);
    if (count > 5000)
      throw new Error(
        "Use fewer days or a longer interval (maximum 5000 candles per product).",
      );
    const results = [];
    for (const p of products) {
      results.push(
        backtest(p, await history(publicClient, p.id, config, count), config),
      );
    }
    console.table(
      results.map((r) => ({
        product: r.product,
        candles: r.candles,
        gaps: r.gaps,
        equity: r.finalEquity.toFixed(2),
        returnPercent: r.returnPercent.toFixed(2),
        buyAndHold: r.buyAndHoldEquity.toFixed(2),
        maxDrawdownPercent: r.maxDrawdownPercent.toFixed(2),
        fills: r.fills.length,
        costs: r.costs.toFixed(4),
      })),
    );
    if (v.out) {
      if (v.out === file || v.out === file + ".lock")
        throw new Error("--out conflicts with the state file.");
      write(v.out, { config, results });
    }
    return;
  }

  const recentCount = Math.min(
    2000,
    Math.max(config.slow + 10, config.rsiPeriod * 10),
  );
  if (!persistent) {
    if (command === "close" && closeState) {
      for (const p of products) {
        const pos = position(closeState, p.id);
        if (pos.quantity > 0) {
          const q = await quote(publicClient, p.id);
          print({
            product: p.id,
            side: "SELL",
            order: makeOrder(p, pos, "SELL", q.bid, config) ?? null,
            sent: false,
          });
        }
      }
      return;
    }
    const state = { positions: existing?.positions ?? initial(config) };
    for (const p of products) {
      const data = await history(publicClient, p.id, config, recentCount);
      const last = data[data.length - 1];
      const indicator = indicators(data, config).at(-1);
      if (!last || !indicator || data.length <= config.slow)
        throw new Error("Not enough candles for " + p.id);
      const q = await quote(publicClient, p.id);
      print({
        product: p.id,
        candle: new Date(last.time * 1000).toISOString(),
        close: last.close,
        ...indicator,
        bid: q.bid,
        ask: q.ask,
        sampleBuy:
          makeOrder(p, position(state, p.id), "BUY", q.ask, config) ?? null,
        sent: false,
      });
    }
    return;
  }

  const poll = range(v.poll, 15, "--poll", 1, 300) * 1000;
  const deadline =
    v.minutes === undefined
      ? Infinity
      : Date.now() + range(v.minutes, 60, "--minutes", 0.01, 525600) * 60000;
  const auth = live ? authenticated() : undefined;
  const portfolio = v.portfolio ?? existing?.portfolio ?? "";
  const lock = file + ".lock";
  const fd = openSync(lock, "wx", 0o600);
  let stopped = false;
  let wake: (() => void) | undefined;
  const stop = () => {
    stopped = true;
    wake?.();
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  let ws: WebsocketClient | undefined;
  let streamError = false;
  try {
    const stored = existsSync(file) ? load(file) : undefined;
    const state: State = stored ?? {
      version: 1,
      mode,
      config,
      account: auth?.account ?? "",
      portfolio,
      positions: initial(config),
      fills: [],
    };
    if (
      state.mode !== mode ||
      state.account !== (auth?.account ?? "") ||
      state.portfolio !== portfolio ||
      JSON.stringify(state.config) !== JSON.stringify(config)
    ) {
      throw new Error(
        "Saved settings or account differ. Reuse the original settings or choose another --state file.",
      );
    }
    write(file, state);
    if (auth) await reconcile(auth.client, state, file);

    async function act(
      p: Product,
      side: Side,
      price: number,
      candle: number,
      reason: string,
    ) {
      const pos = position(state, p.id);
      const order = makeOrder(p, pos, side, price, config);
      if (!order) {
        print({
          event: "skipped",
          product: p.id,
          side,
          reason: "Order is outside product size limits.",
        });
        return;
      }
      if (auth) {
        await execute(auth.client, state, file, p, side, order, candle, reason);
      } else {
        const quantity = Number(order.size),
          fillPrice = Number(order.price);
        apply(state, {
          time: Date.now(),
          product: p.id,
          side,
          quantity,
          price: fillPrice,
          cost: (quantity * fillPrice * config.costBps) / 10000,
          reason,
          clientId: "",
        });
        pos.lastCandle = Math.max(pos.lastCandle, candle);
        write(file, state);
        print({ event: "paper fill", ...state.fills.at(-1) });
      }
    }

    if (command === "close") {
      for (const p of products) {
        const pos = position(state, p.id);
        if (pos.quantity > 0) {
          const q = await quote(publicClient, p.id);
          await act(p, "SELL", q.bid, pos.lastCandle, "manual close");
        }
      }
      return;
    }

    const pendingTicks = new Set<string>();
    if (!v.once) {
      ws = new WebsocketClient();
      ws.on("update", (msg: unknown) => {
        if (!obj(msg) || msg.channel !== "ticker" || !Array.isArray(msg.events))
          return;
        for (const event of msg.events) {
          if (!obj(event) || !Array.isArray(event.tickers)) continue;
          for (const t of event.tickers) {
            if (
              !obj(t) ||
              typeof t.product_id !== "string" ||
              typeof t.price !== "string"
            )
              continue;
            const p = state.positions[t.product_id];
            const price = Number(t.price);
            if (
              p &&
              p.quantity > 0 &&
              price > 0 &&
              price <= p.entry * (1 - config.stop / 100)
            ) {
              pendingTicks.add(t.product_id);
              wake?.();
            }
          }
        }
      });
      ws.on("exception", () => {
        if (!streamError)
          console.error(
            "Coinbase WebSocket error; continuing with REST polling.",
          );
        streamError = true;
      });
      ws.on("reconnected", () => {
        streamError = false;
        console.error("Coinbase WebSocket reconnected.");
      });
      ws.subscribe(
        [
          { topic: "ticker", payload: { product_ids: config.products } },
          { topic: "heartbeats" },
        ],
        WS_KEY_MAP.advTradeMarketData,
      );
    }

    let nextPoll = 0;
    while (!stopped && Date.now() < deadline) {
      const polling = Date.now() >= nextPoll;
      const ids = polling ? config.products : [...pendingTicks];
      pendingTicks.clear();
      for (const p of products) {
        if (stopped) break;
        if (!ids.includes(p.id)) continue;
        const pos = position(state, p.id);
        if (pos.quantity > 0) {
          const q = await quote(publicClient, p.id);
          if (q.bid <= pos.entry * (1 - config.stop / 100)) {
            await act(
              p,
              "SELL",
              q.bid,
              Math.max(
                pos.lastCandle,
                Math.floor(Date.now() / 1000 / step) * step - step,
              ),
              "stop-loss",
            );
            continue;
          }
        }
        if (!polling || stopped) continue;
        const expected = Math.floor(Date.now() / 1000 / step) * step - step;
        if (pos.lastCandle >= expected) continue;
        const data = await history(publicClient, p.id, config, recentCount);
        const last = data.at(-1);
        if (!last || data.length <= config.slow)
          throw new Error("Not enough candles for " + p.id);
        if (last.time < expected) {
          print({
            event: "waiting",
            product: p.id,
            reason: "Latest closed candle is unavailable.",
          });
          continue;
        }
        if (last.time <= pos.lastCandle) continue;
        const indicator = indicators(data, config).at(-1);
        if (!indicator) throw new Error("Missing indicator for " + p.id);
        print({
          event: "signal",
          product: p.id,
          candle: new Date(last.time * 1000).toISOString(),
          ...indicator,
        });
        if (stopped) break;
        if (indicator.signal === "BUY" && pos.quantity === 0) {
          const q = await quote(publicClient, p.id);
          await act(p, "BUY", q.ask, last.time, config.rule);
        } else if (indicator.signal === "SELL" && pos.quantity > 0) {
          const q = await quote(publicClient, p.id);
          await act(p, "SELL", q.bid, last.time, config.rule);
        }
        pos.lastCandle = Math.max(pos.lastCandle, last.time);
        write(file, state);
      }
      if (v.once) break;
      if (polling) nextPoll = Date.now() + poll;
      if (stopped) break;
      if (!pendingTicks.size) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(
            () => {
              wake = undefined;
              resolve();
            },
            Math.max(0, Math.min(nextPoll, deadline) - Date.now()),
          );
          wake = () => {
            clearTimeout(timer);
            wake = undefined;
            resolve();
          };
        });
      }
    }
    let equity = 0;
    for (const p of products) {
      const pos = position(state, p.id);
      const q = await quote(publicClient, p.id);
      equity += pos.cash + pos.quantity * q.bid;
    }
    console.table(
      Object.entries(state.positions).map(([id, p]) => ({ product: id, ...p })),
    );
    print({
      mode: state.mode,
      equityAtBid: equity,
      fills: state.fills.length,
      state: file,
    });
  } finally {
    ws?.closeAll();
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
    closeSync(fd);
    unlinkSync(lock);
  }
}

if (
  process.argv[1] &&
  /^coinbase-trading-bot\.(?:mts|ts|js)$/.test(basename(process.argv[1]))
) {
  main().catch((error: unknown) => {
    console.error(text(error));
    process.exitCode = 1;
  });
}
