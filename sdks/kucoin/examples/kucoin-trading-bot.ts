import { randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  SpotClient,
  WebsocketClient,
  type SubmitHFOrderRequest,
  type SymbolInfo,
  type HFOrder,
} from "kucoin-api";

type APIRegion = NonNullable<
  NonNullable<ConstructorParameters<typeof SpotClient>[0]>["apiRegion"]
>;
type Market = Pick<
  SymbolInfo,
  | "symbol"
  | "baseCurrency"
  | "quoteCurrency"
  | "baseMinSize"
  | "baseMaxSize"
  | "quoteMinSize"
  | "quoteMaxSize"
  | "baseIncrement"
  | "priceIncrement"
>;

const intervals = {
  "1m": { code: "1min", ms: 60000 },
  "5m": { code: "5min", ms: 300000 },
  "15m": { code: "15min", ms: 900000 },
  "1h": { code: "1hour", ms: 3600000 },
  "4h": { code: "4hour", ms: 14400000 },
} as const;
type Interval = keyof typeof intervals;

export interface Settings {
  symbols: string[];
  interval: Interval;
  rule: "sma" | "rsi" | "breakout";
  fast: number;
  slow: number;
  rsi: number;
  value: number;
  capital: number;
  stop: number;
  take: number;
  trailing: number;
  maxLoss: number;
  slippage: number;
  costBps: number;
}
export interface Bar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}
export interface Quote {
  bid: number;
  ask: number;
  last: number;
}
export interface Holding {
  quantity: number;
  entry: number;
  high: number;
  lastBar: number;
  blocked: boolean;
  spent: number;
}
interface Fill {
  symbol: string;
  side: "buy" | "sell";
  quantity: number;
  value: number;
  cost: number;
  costCurrency: string;
  time: number;
  reason: string;
  clientOid: string;
}
interface Pending {
  order: SubmitHFOrderRequest & {
    clientOid: string;
    size: string;
    price: string;
  };
  time: number;
  reason: string;
}
export interface State {
  version: 1;
  mode: "paper" | "live";
  region: APIRegion;
  uid: number;
  settings: Settings;
  holdings: Record<string, Holding>;
  cash: number;
  fills: Fill[];
  pending: Pending | null;
  halted: boolean;
}

function obj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function num(v: unknown, name: string): number {
  const n =
    typeof v === "number"
      ? v
      : typeof v === "string" && v.trim() !== ""
        ? Number(v)
        : NaN;
  if (!Number.isFinite(n)) throw new Error(name + " must be a finite number.");
  return n;
}
function option(
  raw: string | undefined,
  fallback: number,
  name: string,
  min: number,
  max: number,
  integer = false,
): number {
  const n = raw === undefined ? fallback : num(raw, name);
  if (n < min || n > max || (integer && !Number.isInteger(n))) {
    throw new Error(
      name +
        " must be " +
        (integer ? "an integer " : "") +
        "from " +
        min +
        " to " +
        max +
        ".",
    );
  }
  return n;
}
function decimals(increment: number): number {
  for (let i = 0; i <= 12; i++) {
    const scaled = increment * 10 ** i;
    if (Math.abs(scaled - Math.round(scaled)) < 1e-8) return i;
  }
  throw new Error("Unsupported market increment: " + increment);
}
function dec(n: number, increment: number): string {
  const s = n.toFixed(decimals(increment));
  return s.includes(".") ? s.replace(/0+$/, "").replace(/\.$/, "") : s;
}
function save(file: string, value: unknown): void {
  const tmp = file + "." + process.pid + ".tmp";
  writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, file);
}
function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((done) => {
    const finish = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", finish);
      done();
    };
    const timer = setTimeout(finish, ms);
    signal?.addEventListener("abort", finish, { once: true });
  });
}
function data<T>(response: { code: string; data: T; msg?: string }): T {
  if (response.code !== "200000") {
    throw new Error(
      "KuCoin returned " + response.code + ": " + (response.msg ?? ""),
    );
  }
  return response.data;
}
function emptyHolding(): Holding {
  return {
    quantity: 0,
    entry: 0,
    high: 0,
    lastBar: 0,
    blocked: false,
    spent: 0,
  };
}
function holding(state: State, symbol: string): Holding {
  const h = state.holdings[symbol];
  if (!h) throw new Error("Unknown symbol " + symbol);
  return h;
}

export type PublicClient = Pick<
  SpotClient,
  "getSymbol" | "getKlines" | "getTicker"
>;

// #region data
export async function loadMarket(
  client: PublicClient,
  symbol: string,
): Promise<Market> {
  const m = data(await client.getSymbol({ symbol }));
  if (!m.enableTrading || m.quoteCurrency !== "USDT") {
    throw new Error(
      "Choose an enabled KuCoin Spot pair quoted in USDT: " + symbol,
    );
  }
  for (const key of ["baseIncrement", "priceIncrement"] as const) {
    if (num(m[key], key) <= 0)
      throw new Error("Invalid " + key + " for " + symbol);
  }
  return {
    symbol: m.symbol,
    baseCurrency: m.baseCurrency,
    quoteCurrency: m.quoteCurrency,
    baseMinSize: m.baseMinSize,
    baseMaxSize: m.baseMaxSize,
    quoteMinSize: m.quoteMinSize,
    quoteMaxSize: m.quoteMaxSize,
    baseIncrement: m.baseIncrement,
    priceIncrement: m.priceIncrement,
  };
}

export async function loadBars(
  client: PublicClient,
  symbol: string,
  interval: Interval,
  count: number,
): Promise<Bar[]> {
  const { code, ms } = intervals[interval];
  const seconds = ms / 1000;
  const end = Math.floor(Date.now() / ms) * seconds;
  const start = end - count * seconds;
  const rows = new Map<number, Bar>();
  for (let cursor = start; cursor < end; cursor += 1000 * seconds) {
    const next = Math.min(end, cursor + 1000 * seconds);
    const response = data(
      await client.getKlines({
        symbol,
        type: code,
        startAt: cursor,
        endAt: next - 1,
      }),
    );
    for (const c of response) {
      const time = num(c[0], "Candle time") * 1000;
      if (time < start * 1000 || time >= end * 1000) continue;
      const bar = {
        time,
        open: num(c[1], "Open"),
        close: num(c[2], "Close"),
        high: num(c[3], "High"),
        low: num(c[4], "Low"),
      };
      if (Math.min(bar.open, bar.close, bar.high, bar.low) <= 0) {
        throw new Error("Invalid candle for " + symbol);
      }
      rows.set(time, bar);
    }
  }
  const bars = [...rows.values()].sort((a, b) => a.time - b.time);
  if (bars.length !== count) {
    throw new Error(
      symbol +
        " returned " +
        bars.length +
        " of " +
        count +
        " requested closed candles. Try a smaller --candles value or another interval.",
    );
  }
  for (let i = 0; i < bars.length; i++) {
    if (bars[i]?.time !== (start + i * seconds) * 1000) {
      throw new Error("Missing candle for " + symbol);
    }
  }
  return bars;
}

export async function loadQuote(
  client: PublicClient,
  symbol: string,
): Promise<Quote> {
  const t = data(await client.getTicker({ symbol }));
  const q = {
    bid: num(t.bestBid, "Bid"),
    ask: num(t.bestAsk, "Ask"),
    last: num(t.price, "Last price"),
  };
  if (q.bid <= 0 || q.ask < q.bid || q.last <= 0)
    throw new Error("Invalid ticker for " + symbol);
  if (Date.now() - num(t.time, "Ticker time") > 60000)
    throw new Error("Stale ticker for " + symbol);
  return q;
}
// #endregion

// #region signals
export interface Signal {
  side: "buy" | "sell" | "hold";
  close: number;
  indicator: string;
  values: number[];
}

export function signalAt(bars: Bar[], s: Settings): Signal {
  const last = bars[bars.length - 1];
  const needed = Math.max(s.slow + 1, s.rsi + 1);
  if (!last || bars.length < needed)
    throw new Error("Need at least " + needed + " closed candles.");
  if (s.rule === "sma") {
    const average = (n: number): number =>
      bars.slice(-n).reduce((sum, b) => sum + b.close, 0) / n;
    const fast = average(s.fast),
      slow = average(s.slow);
    return {
      side: fast > slow ? "buy" : fast < slow ? "sell" : "hold",
      close: last.close,
      indicator: "SMA",
      values: [fast, slow],
    };
  }
  if (s.rule === "breakout") {
    const previous = bars.slice(-s.slow - 1, -1);
    const high = Math.max(...previous.map((b) => b.high));
    const low = Math.min(...previous.map((b) => b.low));
    const middle = (high + low) / 2;
    return {
      side: last.close > high ? "buy" : last.close < middle ? "sell" : "hold",
      close: last.close,
      indicator: "Channel high / midpoint",
      values: [high, middle],
    };
  }
  let gain = 0,
    loss = 0;
  for (let i = 1; i <= s.rsi; i++) {
    const a = bars[i - 1],
      b = bars[i];
    if (!a || !b) throw new Error("Missing RSI candle.");
    const change = b.close - a.close;
    gain += Math.max(0, change) / s.rsi;
    loss += Math.max(0, -change) / s.rsi;
  }
  for (let i = s.rsi + 1; i < bars.length; i++) {
    const a = bars[i - 1],
      b = bars[i];
    if (!a || !b) throw new Error("Missing RSI candle.");
    const change = b.close - a.close;
    gain = (gain * (s.rsi - 1) + Math.max(0, change)) / s.rsi;
    loss = (loss * (s.rsi - 1) + Math.max(0, -change)) / s.rsi;
  }
  const rsi =
    loss === 0 ? (gain === 0 ? 50 : 100) : 100 - 100 / (1 + gain / loss);
  return {
    side: rsi < 30 ? "buy" : rsi >= 55 ? "sell" : "hold",
    close: last.close,
    indicator: "RSI",
    values: [rsi],
  };
}

export function exitReason(
  h: Holding,
  price: number,
  s: Settings,
): string | undefined {
  if (h.quantity <= 0 || h.entry <= 0) return undefined;
  if (price <= h.entry * (1 - s.stop / 100)) return "stop-loss";
  if (s.trailing > 0 && price <= h.high * (1 - s.trailing / 100))
    return "trailing-stop";
  if (s.take > 0 && price >= h.entry * (1 + s.take / 100)) return "take-profit";
  return undefined;
}
// #endregion

// #region orders
export interface Plan {
  order?: SubmitHFOrderRequest & {
    clientOid: string;
    size: string;
    price: string;
  };
  skip?: string;
}

export function makeOrder(
  m: Market,
  side: "buy" | "sell",
  q: Quote,
  s: Settings,
  cash: number,
  held: number,
): Plan {
  const tick = Number(m.priceIncrement);
  const lot = Number(m.baseIncrement);
  const raw =
    side === "buy"
      ? q.ask * (1 + s.slippage / 100)
      : q.bid * (1 - s.slippage / 100);
  const scaled = Number((raw / tick).toFixed(7));
  const price =
    (side === "buy" ? Math.ceil(scaled) : Math.floor(scaled)) * tick;
  if (price <= 0) return { skip: "Price rounds to zero" };
  let size: number;
  if (side === "buy") {
    const budget = Math.min(s.value, cash, Number(m.quoteMaxSize));
    // Reserve 1% for trading costs charged in USDT.
    size =
      Math.max(0, budget) / (price * (1 + Math.max(100, s.costBps) / 10000));
  } else {
    size = held;
  }
  size = Math.min(size, Number(m.baseMaxSize));
  size = Math.max(0, Math.floor(Number((size / lot).toFixed(5))) * lot);
  if (
    size <= 0 ||
    size + 1e-15 < Number(m.baseMinSize) ||
    size * price < Number(m.quoteMinSize)
  ) {
    return { skip: "Order is below the " + m.symbol + " minimum size" };
  }
  return {
    order: {
      symbol: m.symbol,
      side,
      type: "limit",
      timeInForce: "IOC",
      price: dec(price, tick),
      size: dec(size, lot),
      clientOid: randomUUID().replaceAll("-", ""),
    },
  };
}
// #endregion

export function recordFill(state: State, m: Market, f: Fill): void {
  const h = holding(state, m.symbol);
  if (f.quantity > 0) {
    if (f.side === "buy") {
      const received =
        f.quantity - (f.costCurrency === m.baseCurrency ? f.cost : 0);
      if (received < 0)
        throw new Error("Trading cost exceeds purchased quantity.");
      const paid = f.value + (f.costCurrency === m.quoteCurrency ? f.cost : 0);
      h.quantity += received;
      h.spent += paid;
      h.entry = f.value / f.quantity;
      h.high = h.entry;
      state.cash -= paid;
    } else {
      const sold = Math.min(
        h.quantity,
        f.quantity +
          (f.costCurrency === m.baseCurrency ? Math.max(0, f.cost) : 0),
      );
      const remaining = Math.max(0, h.quantity - sold);
      h.spent = h.quantity > 0 ? (h.spent * remaining) / h.quantity : 0;
      h.quantity = remaining;
      state.cash += f.value - (f.costCurrency === m.quoteCurrency ? f.cost : 0);
      if (remaining <= 1e-12 || remaining < Number(m.baseMinSize)) {
        h.entry = 0;
        h.high = 0;
        h.spent = 0;
      }
    }
    state.fills.push(f);
  }
  if (
    f.side === "sell" &&
    ["stop-loss", "trailing-stop", "take-profit", "loss-limit"].includes(
      f.reason,
    )
  ) {
    h.blocked = true;
  }
}

function simulate(
  state: State,
  m: Market,
  side: "buy" | "sell",
  q: Quote,
  reason: string,
): Fill | undefined {
  const s = state.settings;
  const plan = makeOrder(
    m,
    side,
    q,
    s,
    state.cash,
    holding(state, m.symbol).quantity,
  );
  if (!plan.order) return undefined;
  const rate = s.slippage / 100;
  const limit = Number(plan.order.price);
  const price =
    side === "buy"
      ? Math.min(q.ask * (1 + rate), limit)
      : Math.max(q.bid * (1 - rate), limit);
  const quantity = Number(plan.order.size);
  const value = quantity * price;
  const f: Fill = {
    symbol: m.symbol,
    side,
    quantity,
    value,
    cost: (value * s.costBps) / 10000,
    costCurrency: m.quoteCurrency,
    time: Date.now(),
    reason,
    clientOid: plan.order.clientOid,
  };
  recordFill(state, m, f);
  return f;
}

function equity(state: State, prices: Map<string, number>): number {
  let result = state.cash;
  for (const [symbol, h] of Object.entries(state.holdings)) {
    if (h.quantity > 0) {
      const price = prices.get(symbol);
      if (price === undefined)
        throw new Error("Missing valuation price for " + symbol);
      result += h.quantity * price;
    }
  }
  return result;
}

export function newState(
  settings: Settings,
  mode: State["mode"],
  region: APIRegion = "global",
  uid = 0,
): State {
  return {
    version: 1,
    mode,
    region,
    uid,
    settings,
    holdings: Object.fromEntries(
      settings.symbols.map((s) => [s, emptyHolding()]),
    ),
    cash: settings.capital,
    fills: [],
    pending: null,
    halted: false,
  };
}

function isDust(m: Market, h: Holding, price: number): boolean {
  return (
    h.quantity > 0 &&
    (h.quantity < Number(m.baseMinSize) ||
      h.quantity * price < Number(m.quoteMinSize))
  );
}

// #region backtest
export function backtest(
  markets: Market[],
  histories: Map<string, Bar[]>,
  s: Settings,
) {
  const state = newState(s, "paper");
  const first = markets[0] ? histories.get(markets[0].symbol) : undefined;
  if (!first || first.length === 0) throw new Error("No candle history.");
  const warmup = Math.max(s.slow + 1, s.rsi + 1);
  let peak = s.capital,
    drawdown = 0;
  const prices = new Map<string, number>();

  const sell = (m: Market, price: number, reason: string, time: number) => {
    const f = simulate(
      state,
      m,
      "sell",
      { bid: price, ask: price, last: price },
      reason,
    );
    if (f) f.time = time;
  };
  for (let i = warmup; i < first.length; i++) {
    for (const m of markets) {
      const bars = histories.get(m.symbol);
      const bar = bars?.[i];
      if (!bars || !bar || bar.time !== first[i]?.time) {
        throw new Error("Candle histories are not aligned for " + m.symbol);
      }
      if (state.halted) break;
      const h = holding(state, m.symbol);
      const signal = signalAt(bars.slice(Math.max(0, i - warmupFor(s)), i), s);
      prices.set(m.symbol, bar.open);
      if (signal.side === "sell") h.blocked = false;
      const held = h.quantity > 0 && !isDust(m, h, bar.open);
      if (held) {
        const reason =
          exitReason(h, bar.open, s) ??
          (signal.side === "sell" ? "signal" : undefined);
        if (reason) sell(m, bar.open, reason, bar.time);
      } else if (signal.side === "buy" && !h.blocked) {
        const f = simulate(
          state,
          m,
          "buy",
          { bid: bar.open, ask: bar.open, last: bar.open },
          "signal",
        );
        if (f) f.time = bar.time;
      }
      if (h.entry > 0 && h.quantity > 0 && !isDust(m, h, bar.close)) {
        const stopPrice = Math.max(
          h.entry * (1 - s.stop / 100),
          s.trailing > 0 ? h.high * (1 - s.trailing / 100) : 0,
        );
        const takePrice = s.take > 0 ? h.entry * (1 + s.take / 100) : Infinity;
        if (bar.low <= stopPrice) {
          sell(
            m,
            Math.min(bar.open, stopPrice),
            stopPrice > h.entry * (1 - s.stop / 100)
              ? "trailing-stop"
              : "stop-loss",
            bar.time,
          );
        } else if (bar.high >= takePrice) {
          sell(m, takePrice, "take-profit", bar.time);
        } else {
          h.high = Math.max(h.high, bar.high);
        }
      }
    }
    for (const m of markets) {
      const bar = histories.get(m.symbol)?.[i];
      if (bar) prices.set(m.symbol, bar.close);
    }
    let value = equity(state, prices);
    if (!state.halted && s.maxLoss > 0 && s.capital - value >= s.maxLoss) {
      for (const m of markets) {
        const bar = histories.get(m.symbol)?.[i];
        if (bar && holding(state, m.symbol).quantity > 0) {
          sell(m, bar.close, "loss-limit", bar.time);
        }
      }
      state.halted = true;
      value = equity(state, prices);
    }
    peak = Math.max(peak, value);
    drawdown = Math.max(drawdown, ((peak - value) / peak) * 100);
  }
  for (const m of markets) {
    const bar = histories.get(m.symbol)?.at(-1);
    if (bar && holding(state, m.symbol).quantity > 0) {
      sell(m, bar.close, "end-of-backtest", bar.time);
    }
  }
  const finalValue = equity(state, prices);
  return {
    initialCapital: s.capital,
    finalValue,
    changeUSDT: finalValue - s.capital,
    fills: state.fills.length,
    tradingCostsUSDT: state.fills.reduce((sum, f) => sum + f.cost, 0),
    maxDrawdownPercent: drawdown,
    lossLimitReached: state.halted,
    remaining: Object.fromEntries(
      Object.entries(state.holdings)
        .filter(([, h]) => h.quantity > 0)
        .map(([symbol, h]) => [symbol, h.quantity]),
    ),
    trades: state.fills.map((f) => ({
      ...f,
      time: new Date(f.time).toISOString(),
    })),
  };
}

function warmupFor(s: Settings): number {
  return Math.min(1000, Math.max(100, s.slow * 5, s.rsi * 5));
}
// #endregion

export type TradingClient = Pick<
  SpotClient,
  | "getBalances"
  | "getHFActiveOrders"
  | "submitHFOrder"
  | "getHFOrderDetailsByClientOid"
  | "cancelHFOrderSyncByClientOId"
>;

// #region live
export async function settle(
  client: TradingClient,
  state: State,
  markets: Map<string, Market>,
  file: string,
  attempts = 4,
): Promise<void> {
  const pending = state.pending;
  if (!pending) return;
  const m = markets.get(pending.order.symbol);
  if (!m) throw new Error("Pending order has an unknown symbol.");
  let detail: HFOrder | undefined;
  let lastError: unknown;
  for (let i = 0; i < attempts; i++) {
    if (i > 0) await sleep(750 * i);
    try {
      detail = data(
        await client.getHFOrderDetailsByClientOid({
          symbol: m.symbol,
          clientOid: pending.order.clientOid,
        }),
      );
      if (
        detail.clientOid !== pending.order.clientOid ||
        detail.symbol !== m.symbol ||
        detail.side !== pending.order.side
      ) {
        throw new Error("KuCoin order details do not match the saved order.");
      }
      if (!detail.active) break;
      await client.cancelHFOrderSyncByClientOId({
        symbol: m.symbol,
        clientOid: pending.order.clientOid,
      });
      detail = undefined;
    } catch (error) {
      lastError = error;
      detail = undefined;
    }
  }
  if (!detail || detail.active) {
    throw new Error(
      "Could not confirm order " +
        pending.order.clientOid +
        ". Check KuCoin before restarting; the bot will not resend it." +
        (lastError ? " " + errorText(lastError) : ""),
    );
  }
  const quantity = num(detail.dealSize || "0", "Filled quantity");
  const value = num(detail.dealFunds || "0", "Filled value");
  const cost =
    num(detail.fee || "0", "Trading cost") + num(detail.tax || "0", "Tax");
  if (
    cost !== 0 &&
    detail.feeCurrency !== m.baseCurrency &&
    detail.feeCurrency !== m.quoteCurrency
  ) {
    throw new Error(
      "Order " +
        pending.order.clientOid +
        " has a trading cost in " +
        detail.feeCurrency +
        ". Reconcile the saved order with your account before continuing.",
    );
  }
  recordFill(state, m, {
    symbol: m.symbol,
    side: pending.order.side,
    quantity,
    value,
    cost: quantity > 0 ? cost : 0,
    costCurrency: detail.feeCurrency || m.quoteCurrency,
    time: detail.createdAt || pending.time,
    reason: pending.reason,
    clientOid: pending.order.clientOid,
  });
  state.pending = null;
  save(file, state);
  console.log(
    JSON.stringify({
      symbol: m.symbol,
      side: pending.order.side,
      requested: pending.order.size,
      filled: quantity,
      valueUSDT: value,
      tradingCost: cost,
      tradingCostCurrency: detail.feeCurrency,
      reason: pending.reason,
    }),
  );
}

export async function sendOrder(
  client: TradingClient,
  state: State,
  markets: Map<string, Market>,
  file: string,
  m: Market,
  side: "buy" | "sell",
  q: Quote,
  reason: string,
): Promise<void> {
  await settle(client, state, markets, file);
  const h = holding(state, m.symbol);
  const [balances, open] = await Promise.all([
    client.getBalances({ type: "trade" }),
    client.getHFActiveOrders({ symbol: m.symbol }),
  ]);
  if (data(open).length > 0) {
    throw new Error(
      "There are open orders for " +
        m.symbol +
        ". Leave the selected pairs to this bot.",
    );
  }
  const account = data(balances);
  const available = (currency: string): number =>
    account
      .filter((b) => b.currency === currency && b.type === "trade")
      .reduce((sum, b) => sum + num(b.available, currency + " balance"), 0);
  if (
    side === "sell" &&
    available(m.baseCurrency) + 1e-10 < h.quantity &&
    !isDust(m, h, q.bid)
  ) {
    throw new Error(
      "Available " +
        m.baseCurrency +
        " is less than the quantity recorded by the bot.",
    );
  }
  const cash = Math.min(state.cash, available(m.quoteCurrency));
  const plan = makeOrder(m, side, q, state.settings, cash, h.quantity);
  if (!plan.order) {
    console.log(m.symbol + ": " + (plan.skip ?? "No order"));
    return;
  }
  state.pending = { order: plan.order, time: Date.now(), reason };
  save(file, state);
  try {
    const response = await client.submitHFOrder(plan.order);
    if (response.code !== "200000") {
      state.pending = null;
      save(file, state);
      throw new Error("KuCoin rejected the order: " + response.code);
    }
  } catch (error) {
    // A timeout does not establish whether KuCoin accepted the order.
    // Look up the saved client order ID instead of submitting again.
    if (!state.pending) throw error;
    try {
      await settle(client, state, markets, file, 2);
    } catch {
      throw new Error(
        "Order " +
          plan.order.clientOid +
          " remains unresolved: " +
          errorText(error),
      );
    }
    return;
  }
  await settle(client, state, markets, file);
}
// #endregion

export async function execute(
  client: TradingClient,
  state: State,
  markets: Map<string, Market>,
  file: string,
  m: Market,
  side: "buy" | "sell",
  q: Quote,
  reason: string,
): Promise<void> {
  if (state.mode === "live") {
    await sendOrder(client, state, markets, file, m, side, q, reason);
  } else {
    const f = simulate(state, m, side, q, reason);
    console.log(
      f
        ? JSON.stringify({ paper: true, ...f })
        : m.symbol +
            ": simulated order is below the minimum size or available cash.",
    );
    save(file, state);
  }
}

function isState(v: unknown): v is State {
  const finite = (x: unknown): x is number =>
    typeof x === "number" && Number.isFinite(x);
  if (
    !obj(v) ||
    v.version !== 1 ||
    (v.mode !== "paper" && v.mode !== "live") ||
    (v.region !== "global" && v.region !== "EU" && v.region !== "AU") ||
    !finite(v.uid) ||
    !finite(v.cash) ||
    typeof v.halted !== "boolean" ||
    !obj(v.settings) ||
    !obj(v.holdings) ||
    !Array.isArray(v.fills)
  )
    return false;
  const s = v.settings;
  if (
    !Array.isArray(s.symbols) ||
    !s.symbols.length ||
    !s.symbols.every((x) => typeof x === "string") ||
    typeof s.interval !== "string" ||
    !Object.hasOwn(intervals, s.interval) ||
    (s.rule !== "sma" && s.rule !== "rsi" && s.rule !== "breakout")
  )
    return false;
  for (const key of [
    "fast",
    "slow",
    "rsi",
    "value",
    "capital",
    "stop",
    "take",
    "trailing",
    "maxLoss",
    "slippage",
    "costBps",
  ]) {
    if (!finite(s[key])) return false;
  }
  for (const symbol of s.symbols) {
    const h = v.holdings[String(symbol)];
    if (
      !obj(h) ||
      !finite(h.quantity) ||
      !finite(h.entry) ||
      !finite(h.high) ||
      !finite(h.lastBar) ||
      !finite(h.spent) ||
      typeof h.blocked !== "boolean"
    )
      return false;
  }
  if (
    !v.fills.every(
      (f: unknown) =>
        obj(f) &&
        typeof f.symbol === "string" &&
        (f.side === "buy" || f.side === "sell") &&
        finite(f.quantity) &&
        finite(f.value) &&
        finite(f.cost) &&
        typeof f.costCurrency === "string" &&
        finite(f.time) &&
        typeof f.reason === "string" &&
        typeof f.clientOid === "string",
    )
  )
    return false;
  const p = v.pending;
  if (p !== null) {
    if (
      !obj(p) ||
      !finite(p.time) ||
      typeof p.reason !== "string" ||
      !obj(p.order)
    )
      return false;
    const o = p.order;
    if (
      typeof o.symbol !== "string" ||
      typeof o.clientOid !== "string" ||
      typeof o.size !== "string" ||
      typeof o.price !== "string" ||
      (o.side !== "buy" && o.side !== "sell")
    )
      return false;
  }
  return true;
}
function load(file: string): State {
  const v: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (!isState(v))
    throw new Error("Invalid KuCoin trading bot state file: " + file);
  return v;
}

function printState(state: State): void {
  console.log(
    JSON.stringify(
      {
        mode: state.mode,
        cashUSDT: state.cash,
        halted: state.halted,
        pendingClientOrderId: state.pending?.order.clientOid ?? null,
      },
      null,
      2,
    ),
  );
  console.table(
    Object.entries(state.holdings).map(([symbol, h]) => ({
      symbol,
      quantity: h.quantity,
      entry: h.entry,
      lastClosedCandle: h.lastBar ? new Date(h.lastBar).toISOString() : "",
      waitingForSignalChange: h.blocked,
    })),
  );
}

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error("Set " + name + ".");
  return value;
}
function regionFromEnv(): APIRegion {
  const region = process.env.KUCOIN_API_REGION || "global";
  if (region !== "global" && region !== "EU" && region !== "AU") {
    throw new Error("KUCOIN_API_REGION must be global, EU or AU.");
  }
  return region;
}
function authenticated(region: APIRegion): SpotClient {
  return new SpotClient(
    {
      apiKey: requiredEnv("KUCOIN_API_KEY"),
      apiSecret: requiredEnv("KUCOIN_API_SECRET"),
      apiPassphrase: requiredEnv("KUCOIN_API_PASSPHRASE"),
      apiRegion: region,
    },
    { timeout: 10000 },
  );
}

export async function main(args = process.argv.slice(2)): Promise<void> {
  const { values: v, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      symbols: { type: "string" },
      interval: { type: "string" },
      rule: { type: "string" },
      fast: { type: "string" },
      slow: { type: "string" },
      rsi: { type: "string" },
      value: { type: "string" },
      capital: { type: "string" },
      stop: { type: "string" },
      take: { type: "string" },
      trailing: { type: "string" },
      "max-loss": { type: "string" },
      slippage: { type: "string" },
      "cost-bps": { type: "string" },
      candles: { type: "string" },
      every: { type: "string" },
      minutes: { type: "string" },
      state: { type: "string" },
      out: { type: "string" },
      live: { type: "boolean", default: false },
      execute: { type: "boolean", default: false },
      once: { type: "boolean", default: false },
      recover: { type: "boolean", default: false },
    },
  });
  const command = positionals[0] ?? "preview";
  if (
    positionals.length > 1 ||
    ![
      "preview",
      "backtest",
      "paper",
      "validate",
      "trade",
      "status",
      "close",
    ].includes(command)
  ) {
    throw new Error(
      "Use preview, backtest, paper, validate, trade, status or close.",
    );
  }
  if (v.execute && command !== "trade" && command !== "close") {
    throw new Error("--execute is only used with trade or close.");
  }
  if (command === "close" && !v.execute) {
    throw new Error("Add --execute to close saved positions.");
  }
  const region = regionFromEnv();
  const live =
    (command === "trade" || command === "close") && Boolean(v.execute);
  if (live && !v.live) throw new Error("Live orders require --live --execute.");
  const file =
    v.state ?? (command === "paper" ? "kucoin-paper.json" : "kucoin-live.json");

  const run = async (): Promise<void> => {
    const persistent =
      command === "paper" ||
      live ||
      (command === "status" && Boolean(v.recover));
    const existing =
      (persistent || command === "status") && existsSync(file)
        ? load(file)
        : undefined;
    if (["status", "close"].includes(command) && !existing) {
      throw new Error("State file not found: " + file);
    }
    if (command === "status" && existing && !v.recover) {
      printState(existing);
      return;
    }
    if (
      (command === "paper" && existing?.mode === "live") ||
      (live && existing?.mode === "paper")
    ) {
      throw new Error("Use separate state files for paper and live trading.");
    }
    const privateAccount =
      live || (command === "status" && existing?.mode === "live");
    let uid = 0;
    let client: SpotClient;
    if (privateAccount) {
      client = authenticated(region);
      uid = data(await client.getApikeyInfo()).uid;
    } else {
      client = new SpotClient({ apiRegion: region }, { timeout: 10000 });
    }
    if (
      existing &&
      (existing.region !== region || (privateAccount && existing.uid !== uid))
    ) {
      throw new Error(
        "The state file belongs to another KuCoin account or API region.",
      );
    }
    const old = existing?.settings;
    const symbols =
      v.symbols !== undefined
        ? v.symbols.split(",").map((s) => s.trim().toUpperCase())
        : old?.symbols ?? ["BTC-USDT", "ETH-USDT"];
    if (
      symbols.length < 1 ||
      symbols.length > 10 ||
      new Set(symbols).size !== symbols.length ||
      symbols.some((s) => !/^[A-Z0-9]+-USDT$/.test(s))
    ) {
      throw new Error(
        "Choose 1 to 10 different USDT Spot pairs, for example BTC-USDT,ETH-USDT.",
      );
    }
    const interval = v.interval ?? old?.interval ?? "1h";
    if (!isInterval(interval))
      throw new Error("--interval must be 1m, 5m, 15m, 1h or 4h.");
    const rule = v.rule ?? old?.rule ?? "sma";
    if (rule !== "sma" && rule !== "rsi" && rule !== "breakout") {
      throw new Error("--rule must be sma, rsi or breakout.");
    }
    const s: Settings = {
      symbols,
      interval,
      rule,
      fast: option(v.fast, old?.fast ?? 9, "--fast", 2, 100, true),
      slow: option(v.slow, old?.slow ?? 21, "--slow", 3, 200, true),
      rsi: option(v.rsi, old?.rsi ?? 14, "--rsi", 2, 100, true),
      value: option(v.value, old?.value ?? 100, "--value", 1, 1000000),
      capital: option(
        v.capital,
        old?.capital ?? 1000,
        "--capital",
        1,
        10000000,
      ),
      stop: option(v.stop, old?.stop ?? 2, "--stop", 0.1, 50),
      take: option(v.take, old?.take ?? 4, "--take", 0, 500),
      trailing: option(v.trailing, old?.trailing ?? 0, "--trailing", 0, 50),
      maxLoss: option(
        v["max-loss"],
        old?.maxLoss ?? 50,
        "--max-loss",
        0,
        10000000,
      ),
      slippage: option(v.slippage, old?.slippage ?? 0.2, "--slippage", 0, 1),
      costBps: option(v["cost-bps"], old?.costBps ?? 10, "--cost-bps", 0, 100),
    };
    if (s.fast >= s.slow)
      throw new Error("--fast must be smaller than --slow.");
    if (old && JSON.stringify(fields(old)) !== JSON.stringify(fields(s))) {
      throw new Error(
        "Settings differ from the saved session. Use a new --state file.",
      );
    }
    const markets = new Map<string, Market>();
    for (const symbol of symbols)
      markets.set(symbol, await loadMarket(client, symbol));

    if (
      command === "preview" ||
      command === "validate" ||
      (command === "trade" && !live)
    ) {
      const auth = command === "validate" ? authenticated(region) : undefined;
      for (const m of markets.values()) {
        const bars = await loadBars(client, m.symbol, s.interval, warmupFor(s));
        const signal = signalAt(bars, s);
        const q = await loadQuote(client, m.symbol);
        const plan = makeOrder(m, "buy", q, s, s.capital, 0);
        console.log(
          JSON.stringify(
            {
              symbol: m.symbol,
              candle: new Date(bars.at(-1)?.time ?? 0).toISOString(),
              signal: signal.side,
              indicator: signal.indicator,
              values: signal.values,
              close: signal.close,
              bid: q.bid,
              ask: q.ask,
              sampleBuyOrder: plan.order ?? null,
              ...(plan.skip ? { skip: plan.skip } : {}),
            },
            null,
            2,
          ),
        );
        if (auth && plan.order) {
          const result: unknown = await auth.submitHFOrderTest(plan.order);
          if (
            obj(result) &&
            typeof result.code === "string" &&
            result.code !== "200000"
          ) {
            throw new Error("KuCoin test order returned " + result.code + ".");
          }
          console.log(m.symbol + ": test order accepted; no order was placed.");
        }
      }
      return;
    }

    if (command === "backtest") {
      const count = option(
        v.candles,
        500,
        "--candles",
        warmupFor(s) + 2,
        5000,
        true,
      );
      const histories = new Map<string, Bar[]>();
      for (const m of markets.values()) {
        histories.set(
          m.symbol,
          await loadBars(client, m.symbol, s.interval, count),
        );
      }
      const result = backtest([...markets.values()], histories, s);
      console.log(JSON.stringify({ ...result, trades: undefined }, null, 2));
      if (v.out) {
        if (
          resolve(v.out) === resolve(file) ||
          resolve(v.out) === resolve(file + ".lock")
        ) {
          throw new Error("--out must differ from the state and lock files.");
        }
        save(v.out, result);
      }
      return;
    }

    const state = existing ?? newState(s, live ? "live" : "paper", region, uid);
    if (state.mode === "live") await settle(client, state, markets, file);
    if (command === "status") {
      printState(state);
      return;
    }
    if (command === "close") {
      for (const m of markets.values()) {
        const h = holding(state, m.symbol);
        if (h.quantity <= 0) continue;
        const q = await loadQuote(client, m.symbol);
        if (isDust(m, h, q.bid)) {
          console.log(
            m.symbol +
              ": remaining quantity " +
              h.quantity +
              " is below the minimum order size.",
          );
          continue;
        }
        await execute(
          client,
          state,
          markets,
          file,
          m,
          "sell",
          q,
          "manual-close",
        );
      }
      printState(state);
      return;
    }

    if (state.mode === "live" && !existing) {
      const balances = data(await client.getBalances({ type: "trade" }));
      const cash = balances
        .filter((b) => b.currency === "USDT" && b.type === "trade")
        .reduce((sum, b) => sum + num(b.available, "USDT balance"), 0);
      if (cash < s.capital) {
        throw new Error(
          "Trading account has " +
            cash +
            " USDT; --capital requires " +
            s.capital +
            ".",
        );
      }
    }
    const every = option(v.every, 10, "--every", 1, 3600);
    const minutes = option(v.minutes, 60, "--minutes", 0.01, 10080);
    save(file, state);

    const controller = new AbortController();
    const stop = () => controller.abort();
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
    const timer = setTimeout(stop, minutes * 60000);
    let ws: WebsocketClient | undefined;
    let queue: Promise<void> = Promise.resolve();
    let fatal: unknown;
    const enqueue = (task: () => Promise<void>): Promise<void> => {
      const next = queue.then(async () => {
        if (fatal || controller.signal.aborted) return;
        await task();
      });
      queue = next.catch((error: unknown) => {
        fatal = error;
        controller.abort();
      });
      return queue;
    };

    const checkExit = async (m: Market, q: Quote): Promise<boolean> => {
      const h = holding(state, m.symbol);
      if (h.quantity <= 0 || isDust(m, h, q.bid) || h.entry <= 0) return false;
      const reason = exitReason(h, q.bid, s);
      if (reason) {
        await execute(client, state, markets, file, m, "sell", q, reason);
        return true;
      }
      if (q.bid > h.high) {
        h.high = q.bid;
      }
      return false;
    };

    const checkLoss = async (): Promise<void> => {
      if (s.maxLoss === 0 || state.halted) return;
      const prices = new Map<string, number>();
      const quotes = new Map<string, Quote>();
      for (const m of markets.values()) {
        const h = holding(state, m.symbol);
        if (h.quantity > 0) {
          const q = await loadQuote(client, m.symbol);
          quotes.set(m.symbol, q);
          prices.set(m.symbol, q.bid);
        }
      }
      const value = equity(state, prices);
      if (s.capital - value < s.maxLoss) return;
      state.halted = true;
      save(file, state);
      console.log(
        "Loss limit reached. Closing positions and stopping new entries.",
      );
      for (const m of markets.values()) {
        const q = quotes.get(m.symbol);
        if (q && !isDust(m, holding(state, m.symbol), q.bid)) {
          await execute(
            client,
            state,
            markets,
            file,
            m,
            "sell",
            q,
            "loss-limit",
          );
        }
      }
    };

    const poll = async (): Promise<void> => {
      await checkLoss();
      if (state.halted) return;
      for (const m of markets.values()) {
        if (controller.signal.aborted) break;
        const h = holding(state, m.symbol);
        let q = await loadQuote(client, m.symbol);
        if (await checkExit(m, q)) continue;
        const expected =
          Math.floor(Date.now() / intervals[s.interval].ms) *
            intervals[s.interval].ms -
          intervals[s.interval].ms;
        if (h.lastBar >= expected) continue;
        const bars = await loadBars(client, m.symbol, s.interval, warmupFor(s));
        const last = bars.at(-1);
        if (!last || last.time <= h.lastBar) continue;
        const signal = signalAt(bars, s);
        q = await loadQuote(client, m.symbol);
        // Save the candle before sending so a restart cannot repeat this entry.
        h.lastBar = last.time;
        if (signal.side === "sell") h.blocked = false;
        save(file, state);
        console.log(
          JSON.stringify({
            symbol: m.symbol,
            candle: new Date(last.time).toISOString(),
            signal: signal.side,
            indicator: signal.indicator,
            values: signal.values,
          }),
        );
        if (controller.signal.aborted) break;
        const held = h.quantity > 0 && !isDust(m, h, q.bid);
        if (held && signal.side === "sell") {
          await execute(client, state, markets, file, m, "sell", q, "signal");
        } else if (!held && signal.side === "buy" && !h.blocked) {
          await execute(client, state, markets, file, m, "buy", q, "signal");
        }
      }
      save(file, state);
      await checkLoss();
    };

    try {
      await enqueue(poll);
      if (!v.once && !controller.signal.aborted && !state.halted) {
        ws = new WebsocketClient({ apiRegion: region });
        ws.on("update", (message: unknown) => {
          if (
            controller.signal.aborted ||
            !obj(message) ||
            typeof message.topic !== "string" ||
            !obj(message.data)
          )
            return;
          if (!message.topic.startsWith("/market/ticker:")) return;
          const m = markets.get(message.topic.slice("/market/ticker:".length));
          if (!m) return;
          const d = message.data;
          const bid = Number(d.bestBid),
            ask = Number(d.bestAsk),
            last = Number(d.price);
          if (!(bid > 0 && ask >= bid && last > 0)) return;
          const h = holding(state, m.symbol);
          if (h.quantity <= 0) return;
          if (bid > h.high && !exitReason(h, bid, s)) h.high = bid;
          if (!exitReason(h, bid, s)) return;
          void enqueue(async () => {
            if (state.halted) return;
            // Refresh through REST before sending an exit.
            const current = await loadQuote(client, m.symbol);
            await checkExit(m, current);
          });
        });
        ws.on("reconnect", () =>
          console.error("WebSocket reconnecting; REST checks continue."),
        );
        ws.on("exception", (error: unknown) =>
          console.error(
            "WebSocket error; REST checks continue:",
            errorText(error),
          ),
        );
        ws.subscribe(
          symbols.map((symbol) => "/market/ticker:" + symbol),
          "spotPublicV1",
        );

        while (!controller.signal.aborted && !state.halted) {
          await sleep(every * 1000, controller.signal);
          if (controller.signal.aborted) break;
          await enqueue(poll);
        }
      }
    } finally {
      clearTimeout(timer);
      ws?.closeAll();
      await queue;
      save(file, state);
      process.removeListener("SIGINT", stop);
      process.removeListener("SIGTERM", stop);
    }
    if (fatal) throw fatal;
    printState(state);
  };

  const needsLock =
    command === "paper" || live || (command === "status" && Boolean(v.recover));
  if (!needsLock) {
    await run();
    return;
  }
  const lock = file + ".lock";
  const fd = openSync(lock, "wx", 0o600);
  try {
    writeFileSync(fd, String(process.pid));
    await run();
  } finally {
    closeSync(fd);
    unlinkSync(lock);
  }
}

function isInterval(value: string): value is Interval {
  return Object.hasOwn(intervals, value);
}
function fields(s: Settings): unknown[] {
  return [
    s.symbols,
    s.interval,
    s.rule,
    s.fast,
    s.slow,
    s.rsi,
    s.value,
    s.capital,
    s.stop,
    s.take,
    s.trailing,
    s.maxLoss,
    s.slippage,
    s.costBps,
  ];
}

if (/^kucoin-trading-bot\.(ts|mts|js|mjs)$/.test(basename(process.argv[1] ?? ""))) {
  main().catch((error: unknown) => {
    console.error(errorText(error));
    process.exitCode = 1;
  });
}
