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
import { parseArgs } from "node:util";
import {
  RestClientV5,
  WebsocketClient,
  type AccountOrderV5,
  type KlineIntervalV3,
  type OrderParamsV5,
  type WSKlineEventV5,
} from "bybit-api";

type Category = "spot" | "linear";
type Environment = "testnet" | "demo" | "mainnet";
type Direction = -1 | 0 | 1;

export interface Bar {
  start: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface Settings {
  category: Category;
  rule: "ma" | "breakout";
  fast: number;
  slow: number;
  shorts: boolean;
  value: number;
  stopPercent: number;
}

interface Rules {
  tick: string;
  quantityStep: string;
  minQuantity: number;
  minValue: number;
  maxLimit: number;
  base: string;
  quote: string;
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

function required(value: string | undefined, name: string): string {
  if (!value) throw new Error("Missing " + name + ".");
  return value;
}

function checked<T>(response: {
  retCode: number;
  retMsg: string;
  result: T;
}): T {
  if (response.retCode !== 0) {
    throw new Error(
      "Bybit API error " + response.retCode + ": " + response.retMsg,
    );
  }
  return response.result;
}

function numeric(value: string | number, name: string): number {
  const n = Number(value);
  if (value === "" || !Number.isFinite(n))
    throw new Error("Invalid " + name + ".");
  return n;
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (isRecord(error)) {
    if ("retCode" in error)
      return (
        "Bybit API error " +
        String(error.retCode) +
        ": " +
        String(error.retMsg ?? "")
      );
  }
  return "Bybit request failed.";
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function save(file: string, value: unknown): void {
  const temp = file + ".tmp";
  writeFileSync(temp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  renameSync(temp, file);
}

const intervals: Record<string, number> = {
  "1": 1,
  "3": 3,
  "5": 5,
  "15": 15,
  "30": 30,
  "60": 60,
  "120": 120,
  "240": 240,
  "360": 360,
  "720": 720,
  D: 1440,
};

function intervalKey(value: string): KlineIntervalV3 {
  const allowed: KlineIntervalV3[] = [
    "1",
    "3",
    "5",
    "15",
    "30",
    "60",
    "120",
    "240",
    "360",
    "720",
    "D",
  ];
  const found = allowed.find((i) => i === value);
  if (!found) throw new Error("Unsupported --interval " + value + ".");
  return found;
}

function validateBar(bar: Bar): Bar {
  const values = [
    bar.start,
    bar.open,
    bar.high,
    bar.low,
    bar.close,
    bar.volume,
  ];
  if (
    values.some((v) => !Number.isFinite(v)) ||
    bar.open <= 0 ||
    bar.high <= 0 ||
    bar.low <= 0 ||
    bar.close <= 0 ||
    bar.volume < 0 ||
    bar.high < Math.max(bar.open, bar.close, bar.low) ||
    bar.low > Math.min(bar.open, bar.close)
  ) {
    throw new Error("Bybit returned an invalid candle.");
  }
  return bar;
}

export async function loadBars(
  client: RestClientV5,
  category: Category,
  symbol: string,
  interval: KlineIntervalV3,
  count: number,
): Promise<Bar[]> {
  const size = (intervals[interval] ?? 0) * 60_000;
  if (!size) throw new Error("Unsupported interval.");
  const map = new Map<number, Bar>();
  let end: number | undefined;
  let now: number | undefined;
  while (map.size < count) {
    const response = await client.getKline({
      category,
      symbol,
      interval,
      limit: Math.min(1000, count - map.size + 1),
      ...(end === undefined ? {} : { end }),
    });
    const rows = checked(response).list;
    now ??= response.time;
    if (!rows.length) break;
    let oldest = Infinity;
    for (const row of rows) {
      const bar = validateBar({
        start: numeric(row[0], "candle time"),
        open: numeric(row[1], "open"),
        high: numeric(row[2], "high"),
        low: numeric(row[3], "low"),
        close: numeric(row[4], "close"),
        volume: numeric(row[5], "volume"),
      });
      oldest = Math.min(oldest, bar.start);
      if (bar.start + size <= now) map.set(bar.start, bar);
    }
    if (end !== undefined && oldest > end)
      throw new Error("Candle pagination did not advance.");
    end = oldest - 1;
  }
  const bars = [...map.values()]
    .sort((a, b) => a.start - b.start)
    .slice(-count);
  for (let i = 1; i < bars.length; i++) {
    const previous = bars[i - 1];
    const current = bars[i];
    if (previous && current && current.start - previous.start !== size) {
      throw new Error(
        "Missing candle after " + new Date(previous.start).toISOString() + ".",
      );
    }
  }
  return bars;
}

// #region signals
export function targetAt(bars: Bar[], index: number, s: Settings): Direction {
  const current = bars[index];
  if (!current || index + 1 < s.slow + 1) return 0;
  let up = false;
  let down = false;
  if (s.rule === "ma") {
    let fast = 0;
    let slow = 0;
    for (let i = index - s.slow + 1; i <= index; i++) {
      const bar = bars[i];
      if (!bar) throw new Error("Missing candle.");
      slow += bar.close;
      if (i > index - s.fast) fast += bar.close;
    }
    fast /= s.fast;
    slow /= s.slow;
    up = fast > slow;
    down = fast < slow;
  }
  return up ? 1 : down && s.category === "linear" && s.shorts ? -1 : 0;
}

export function targets(bars: Bar[], s: Settings): Direction[] {
  const result: Direction[] = [];
  let holding: Direction = 0;
  for (let i = 0; i < bars.length; i++) {
    const bar = bars[i];
    if (!bar) throw new Error("Missing candle.");
    if (s.rule === "breakout") {
      if (i >= s.slow) {
        let high = -Infinity;
        let low = Infinity;
        for (let j = i - s.slow; j < i; j++) {
          const previous = bars[j];
          if (!previous) throw new Error("Missing candle.");
          high = Math.max(high, previous.high);
          low = Math.min(low, previous.low);
        }
        if (bar.close > high) holding = 1;
        else if (bar.close < low)
          holding = s.category === "linear" && s.shorts ? -1 : 0;
      }
      result.push(holding);
    } else {
      result.push(targetAt(bars, i, s));
    }
  }
  return result;
}

function label(direction: Direction): string {
  return direction === 1 ? "long" : direction === -1 ? "short" : "flat";
}
// #endregion signals

// #region backtest
export interface Simulation {
  cash: number;
  direction: Direction;
  quantity: number;
  entry: number;
  peak: number;
  maxDrawdown: number;
  fills: {
    time: number;
    action: string;
    price: number;
    quantity: number;
    cost: number;
  }[];
}

export function newSimulation(cash: number): Simulation {
  return {
    cash,
    direction: 0,
    quantity: 0,
    entry: 0,
    peak: cash,
    maxDrawdown: 0,
    fills: [],
  };
}

function equity(sim: Simulation, price: number): number {
  return (
    sim.cash +
    (sim.direction === 1
      ? sim.quantity * price
      : sim.direction === -1
        ? (sim.entry - price) * sim.quantity
        : 0)
  );
}

// #region simulation
export function simulate(
  sim: Simulation,
  desired: Direction,
  rawPrice: number,
  time: number,
  s: Settings,
  costBps: number,
  slippageBps: number,
  stop = false,
): void {
  if (desired === sim.direction) return;
  if (sim.direction !== 0) {
    const price = rawPrice * (1 - (sim.direction * slippageBps) / 10_000);
    const gross = sim.quantity * price;
    const cost = (gross * costBps) / 10_000;
    if (sim.direction === 1) sim.cash += gross - cost;
    else sim.cash += (sim.entry - price) * sim.quantity - cost;
    sim.fills.push({
      time,
      action: stop ? "stop" : "close",
      price,
      quantity: sim.quantity,
      cost,
    });
    sim.direction = 0;
    sim.quantity = 0;
    sim.entry = 0;
  }
  if (desired !== 0 && sim.cash > 0) {
    const price = rawPrice * (1 + (desired * slippageBps) / 10_000);
    const available = sim.cash / (1 + costBps / 10_000);
    const value = Math.min(s.value, available);
    const quantity = value / price;
    const cost = (value * costBps) / 10_000;
    sim.cash -= desired === 1 ? value + cost : cost;
    sim.direction = desired;
    sim.quantity = quantity;
    sim.entry = price;
    sim.fills.push({
      time,
      action: desired === 1 ? "open long" : "open short",
      price,
      quantity,
      cost,
    });
  }
}

// #endregion simulation

export function stopPrice(
  direction: Direction,
  entry: number,
  stopPercent: number,
): number {
  return entry * (1 - (direction * stopPercent) / 100);
}

function mark(sim: Simulation, price: number): void {
  const e = equity(sim, price);
  sim.peak = Math.max(sim.peak, e);
  if (sim.peak > 0)
    sim.maxDrawdown = Math.max(sim.maxDrawdown, (sim.peak - e) / sim.peak);
}

export function advanceSimulation(
  sim: Simulation,
  bar: Bar,
  desired: Direction,
  s: Settings,
  costBps: number,
  slippageBps: number,
  blocked: boolean,
): boolean {
  let wait = blocked;
  if (wait && desired === 0) wait = false;
  simulate(
    sim,
    wait ? 0 : desired,
    bar.open,
    bar.start,
    s,
    costBps,
    slippageBps,
  );
  if (sim.direction !== 0) {
    const level = stopPrice(sim.direction, sim.entry, s.stopPercent);
    if (sim.direction === 1 && bar.low <= level) {
      simulate(
        sim,
        0,
        Math.min(bar.open, level),
        bar.start,
        s,
        costBps,
        slippageBps,
        true,
      );
      wait = true;
    } else if (sim.direction === -1 && bar.high >= level) {
      simulate(
        sim,
        0,
        Math.max(bar.open, level),
        bar.start,
        s,
        costBps,
        slippageBps,
        true,
      );
      wait = true;
    }
  }
  mark(sim, bar.close);
  return wait;
}

export function backtest(
  bars: Bar[],
  s: Settings,
  capital: number,
  costBps: number,
  slippageBps: number,
) {
  if (bars.length < s.slow + 2)
    throw new Error("Not enough closed candles for a backtest.");
  const signals = targets(bars, s);
  const sim = newSimulation(capital);
  let blocked = false;
  let blockedSignal: Direction = 0;
  for (let i = s.slow + 1; i < bars.length; i++) {
    const bar = bars[i];
    const desired = signals[i - 1] ?? 0;
    if (!bar) throw new Error("Missing candle.");
    if (blocked && desired !== blockedSignal) blocked = false;
    blocked = advanceSimulation(
      sim,
      bar,
      desired,
      s,
      costBps,
      slippageBps,
      blocked,
    );
    if (blocked) blockedSignal = desired;
  }
  const last = bars[bars.length - 1];
  const first = bars[s.slow + 1];
  if (!last || !first) throw new Error("Missing evaluation period.");
  simulate(sim, 0, last.close, last.start, s, costBps, slippageBps);
  mark(sim, last.close);
  return {
    from: new Date(first.start).toISOString(),
    to: new Date(last.start).toISOString(),
    rule: s.rule,
    category: s.category,
    initialCash: capital,
    finalCash: Number(sim.cash.toFixed(4)),
    returnPercent: Number(((sim.cash / capital - 1) * 100).toFixed(3)),
    maxDrawdownPercent: Number((sim.maxDrawdown * 100).toFixed(3)),
    holdReturnPercent: Number(((last.close / first.open - 1) * 100).toFixed(3)),
    executionCosts: Number(
      sim.fills.reduce((sum, f) => sum + f.cost, 0).toFixed(4),
    ),
    fills: sim.fills,
  };
}
// #endregion backtest

function fixed(value: number): string {
  if (!Number.isFinite(value) || value <= 0)
    throw new Error("Expected a positive price or quantity.");
  const text = value.toFixed(12).replace(/0+$/, "").replace(/\.$/, "");
  if (Number(text) <= 0) throw new Error("Value is too small.");
  return text;
}

async function loadRules(
  client: RestClientV5,
  category: Category,
  symbol: string,
): Promise<Rules> {
  const info = checked(await client.getInstrumentsInfo({ category, symbol }));
  const instrument = info.list.find((item) => item.symbol === symbol);
  if (!instrument || instrument.status !== "Trading") {
    throw new Error(symbol + " is not trading in " + category + ".");
  }
  if (instrument.quoteCoin !== "USDT")
    throw new Error("Use a USDT-quoted symbol.");
  if ("basePrecision" in instrument.lotSizeFilter) {
    const lot = instrument.lotSizeFilter;
    return {
      tick: instrument.priceFilter.tickSize,
      quantityStep: lot.basePrecision,
      minQuantity: Number(lot.minOrderQty || 0),
      minValue: Number(lot.minOrderAmt),
      maxLimit: Number(lot.maxLimitOrderQty || lot.maxOrderQty),
      base: instrument.baseCoin,
      quote: instrument.quoteCoin,
    };
  }
  if (
    !("contractType" in instrument) ||
    instrument.contractType !== "LinearPerpetual"
  ) {
    throw new Error("Use a USDT linear perpetual contract.");
  }
  const lot = instrument.lotSizeFilter;
  return {
    tick: instrument.priceFilter.tickSize,
    quantityStep: lot.qtyStep,
    minQuantity: Number(lot.minOrderQty),
    minValue: Number(lot.minNotionalValue || 0),
    maxLimit: Number(lot.maxOrderQty),
    base: instrument.baseCoin,
    quote: instrument.quoteCoin,
  };
}

interface Pending {
  id: string;
  action: "open" | "close";
  direction: Direction;
  quantity: string;
  price: string;
}

export interface TradeState {
  scope: string;
  direction: Direction;
  quantity: number;
  entry: number;
  lastCandle: number;
  orders: number;
  blocked: boolean;
  blockedSignal: Direction;
  pending: Pending | null;
  history: {
    id: string;
    action: string;
    status: string;
    filled: number;
    price: number;
  }[];
}

function readState(file: string, scope: string): TradeState {
  if (!existsSync(file)) {
    return {
      scope,
      direction: 0,
      quantity: 0,
      entry: 0,
      lastCandle: 0,
      orders: 0,
      blocked: false,
      blockedSignal: 0,
      pending: null,
      history: [],
    };
  }
  const value: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (!isRecord(value) || value.scope !== scope) {
    throw new Error(
      "The state file belongs to another environment, market or configuration: " +
        file,
    );
  }
  if (
    (value.direction !== -1 &&
      value.direction !== 0 &&
      value.direction !== 1) ||
    (value.blockedSignal !== -1 &&
      value.blockedSignal !== 0 &&
      value.blockedSignal !== 1) ||
    typeof value.quantity !== "number" ||
    !Number.isFinite(value.quantity) ||
    value.quantity < 0 ||
    typeof value.entry !== "number" ||
    !Number.isFinite(value.entry) ||
    typeof value.lastCandle !== "number" ||
    typeof value.orders !== "number" ||
    typeof value.blocked !== "boolean" ||
    !Array.isArray(value.history)
  )
    throw new Error("Invalid state file: " + file);

  let pending: Pending | null = null;
  if (value.pending !== null) {
    const p = value.pending;
    if (
      !isRecord(p) ||
      typeof p.id !== "string" ||
      (p.action !== "open" && p.action !== "close") ||
      (p.direction !== -1 && p.direction !== 1) ||
      typeof p.quantity !== "string" ||
      typeof p.price !== "string"
    ) {
      throw new Error("Invalid pending order in " + file);
    }
    pending = {
      id: p.id,
      action: p.action,
      direction: p.direction,
      quantity: p.quantity,
      price: p.price,
    };
  }
  const history: TradeState["history"] = [];
  for (const h of value.history) {
    if (
      !isRecord(h) ||
      typeof h.id !== "string" ||
      typeof h.action !== "string" ||
      typeof h.status !== "string" ||
      typeof h.filled !== "number" ||
      typeof h.price !== "number"
    ) {
      throw new Error("Invalid order history in " + file);
    }
    history.push({
      id: h.id,
      action: h.action,
      status: h.status,
      filled: h.filled,
      price: h.price,
    });
  }
  return {
    scope,
    direction: value.direction,
    quantity: value.quantity,
    entry: value.entry,
    lastCandle: value.lastCandle,
    orders: value.orders,
    blocked: value.blocked,
    blockedSignal: value.blockedSignal,
    pending,
    history,
  };
}

// #region recovery
export async function findOrder(
  client: RestClientV5,
  category: Category,
  symbol: string,
  id: string,
): Promise<AccountOrderV5 | undefined> {
  const query = { category, symbol, orderLinkId: id };
  for (const openOnly of [0, 1] as const) {
    const found = checked(
      await client.getActiveOrders({ ...query, openOnly }),
    ).list.find((o) => o.orderLinkId === id);
    if (found) return found;
  }
  const history = checked(await client.getHistoricOrders(query)).list.find(
    (o) => o.orderLinkId === id,
  );
  if (history) return history;
  for (const orderStatus of ["Cancelled", "Rejected", "Deactivated"] as const) {
    const found = checked(
      await client.getHistoricOrders({ ...query, orderStatus }),
    ).list.find((o) => o.orderLinkId === id);
    if (found) return found;
  }
  return undefined;
}

export function terminal(order: AccountOrderV5): boolean {
  return [
    "Filled",
    "Cancelled",
    "Rejected",
    "Deactivated",
    "PartiallyFilledCanceled",
  ].includes(order.orderStatus);
}

export function applyOrder(state: TradeState, order: AccountOrderV5): void {
  const p = state.pending;
  if (!p || order.orderLinkId !== p.id)
    throw new Error("Order does not match the saved pending order.");
  if (!terminal(order))
    throw new Error("Order " + p.id + " is still " + order.orderStatus + ".");
  const filled = numeric(order.cumExecQty || "0", "filled quantity");
  const price =
    filled > 0 ? numeric(order.avgPrice, "average execution price") : 0;
  if (filled < 0 || (filled > 0 && price <= 0))
    throw new Error("Invalid execution details.");
  if (filled > 0) {
    if (p.action === "open") {
      state.direction = p.direction;
      state.quantity = filled;
      state.entry = price;
    } else {
      let remaining = Math.max(0, state.quantity - filled);
      // A completed Spot sale may leave dust after commission or quantity rounding.
      if (
        filled >= Number(p.quantity) &&
        state.scope.split(":")[2] === "spot" &&
        remaining < state.quantity * 0.01
      ) {
        remaining = 0;
      }
      state.quantity = remaining < 1e-12 ? 0 : remaining;
      if (state.quantity === 0) {
        state.direction = 0;
        state.entry = 0;
      }
    }
  }
  state.history.push({
    id: p.id,
    action: p.action,
    status: order.orderStatus,
    filled,
    price,
  });
  state.pending = null;
}
// #endregion recovery

async function quote(client: RestClientV5, category: Category, symbol: string) {
  const list: {
    symbol: string;
    bid1Price: string;
    ask1Price: string;
    lastPrice: string;
  }[] =
    category === "spot"
      ? checked(await client.getTickers({ category, symbol })).list
      : checked(await client.getTickers({ category, symbol })).list;
  const t = list.find((item) => item.symbol === symbol);
  if (!t) throw new Error("No ticker for " + symbol + ".");
  const bid = numeric(t.bid1Price, "bid");
  const ask = numeric(t.ask1Price, "ask");
  const last = numeric(t.lastPrice, "last price");
  if (bid <= 0 || ask <= 0 || last <= 0 || ask < bid)
    throw new Error("Invalid ticker for " + symbol + ".");
  return { bid, ask, last };
}

async function coins(client: RestClientV5): Promise<Map<string, number>> {
  const account = checked(
    await client.getWalletBalance({ accountType: "UNIFIED" }),
  ).list[0];
  if (!account) throw new Error("Bybit returned no Unified Trading Account.");
  return new Map(
    account.coin.map((c) => [
      c.coin,
      Math.max(
        0,
        Number(c.walletBalance || 0) -
          Number(c.locked || 0) -
          Number(c.borrowAmount || 0),
      ),
    ]),
  );
}

async function linearPosition(
  client: RestClientV5,
  symbol: string,
): Promise<{ direction: Direction; quantity: number }> {
  const list = checked(
    await client.getPositionInfo({ category: "linear", symbol }),
  ).list.filter((p) => p.symbol === symbol);
  if (list.some((p) => p.positionIdx !== 0)) {
    throw new Error(
      "Set " + symbol + " to one-way position mode before running this bot.",
    );
  }
  const p = list.find((item) => Number(item.size) > 0);
  if (!p) return { direction: 0, quantity: 0 };
  if (p.side !== "Buy" && p.side !== "Sell")
    throw new Error("Unexpected position side.");
  return { direction: p.side === "Buy" ? 1 : -1, quantity: Number(p.size) };
}

interface PaperState {
  scope: string;
  lastCandle: number;
  blocked: boolean;
  blockedSignal: Direction;
  simulation: Simulation;
}

function readPaper(file: string, scope: string, capital: number): PaperState {
  if (!existsSync(file)) {
    return {
      scope,
      lastCandle: 0,
      blocked: false,
      blockedSignal: 0,
      simulation: newSimulation(capital),
    };
  }
  const v: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (
    !isRecord(v) ||
    v.scope !== scope ||
    typeof v.lastCandle !== "number" ||
    typeof v.blocked !== "boolean" ||
    (v.blockedSignal !== -1 &&
      v.blockedSignal !== 0 &&
      v.blockedSignal !== 1) ||
    !isRecord(v.simulation)
  )
    throw new Error("Invalid or incompatible paper state: " + file);
  const s = v.simulation;
  if (
    typeof s.cash !== "number" ||
    typeof s.quantity !== "number" ||
    typeof s.entry !== "number" ||
    typeof s.peak !== "number" ||
    typeof s.maxDrawdown !== "number" ||
    !Array.isArray(s.fills) ||
    (s.direction !== -1 && s.direction !== 0 && s.direction !== 1)
  ) {
    throw new Error("Invalid paper simulation in " + file);
  }
  const fills: Simulation["fills"] = [];
  for (const f of s.fills) {
    if (
      !isRecord(f) ||
      typeof f.time !== "number" ||
      typeof f.action !== "string" ||
      typeof f.price !== "number" ||
      typeof f.quantity !== "number" ||
      typeof f.cost !== "number"
    ) {
      throw new Error("Invalid paper fill in " + file);
    }
    fills.push({
      time: f.time,
      action: f.action,
      price: f.price,
      quantity: f.quantity,
      cost: f.cost,
    });
  }
  return {
    scope,
    lastCandle: v.lastCandle,
    blocked: v.blocked,
    blockedSignal: v.blockedSignal,
    simulation: {
      cash: s.cash,
      quantity: s.quantity,
      entry: s.entry,
      peak: s.peak,
      maxDrawdown: s.maxDrawdown,
      direction: s.direction,
      fills,
    },
  };
}

function optionNumber(
  value: string,
  name: string,
  min: number,
  max: number,
  integer = false,
): number {
  const n = numeric(value, name);
  if (n < min || n > max || (integer && !Number.isInteger(n))) {
    throw new Error(
      "--" +
        name +
        " must be " +
        (integer ? "a whole number " : "") +
        "between " +
        min +
        " and " +
        max +
        ".",
    );
  }
  return n;
}

export async function main(args = process.argv.slice(2)): Promise<void> {
  const { values: v, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      env: { type: "string", default: "mainnet" },
      category: { type: "string", default: "spot" },
      symbol: { type: "string", default: "BTCUSDT" },
      interval: { type: "string", default: "15" },
      rule: { type: "string", default: "ma" },
      fast: { type: "string", default: "10" },
      slow: { type: "string", default: "30" },
      short: { type: "boolean", default: false },
      value: { type: "string", default: "100" },
      stop: { type: "string", default: "2" },
      slippage: { type: "string", default: "10" },
      cost: { type: "string", default: "10" },
      capital: { type: "string", default: "1000" },
      candles: { type: "string", default: "1000" },
      seconds: { type: "string", default: "3600" },
      "max-orders": { type: "string", default: "20" },
      state: { type: "string" },
      csv: { type: "string" },
      execute: { type: "boolean", default: false },
      "confirm-mainnet": { type: "boolean", default: false },
      initial: { type: "boolean", default: false },
    },
  });
  const command = positionals[0] ?? "signal";
  if (
    positionals.length > 1 ||
    ![
      "signal",
      "backtest",
      "paper",
      "trade",
      "status",
      "cancel",
      "close",
    ].includes(command)
  ) {
    throw new Error(
      "Use signal, backtest, paper, trade, status, cancel or close.",
    );
  }
  if (v.env !== "testnet" && v.env !== "demo" && v.env !== "mainnet")
    throw new Error("--env must be testnet, demo or mainnet.");
  if (v.category !== "spot" && v.category !== "linear")
    throw new Error("--category must be spot or linear.");
  if (v.rule !== "ma" && v.rule !== "breakout")
    throw new Error("--rule must be ma or breakout.");
  const environment: Environment = v.env;
  const category: Category = v.category;
  const symbol = v.symbol.toUpperCase();
  if (!/^[A-Z0-9]{2,30}$/.test(symbol)) throw new Error("Invalid symbol.");
  if (v.short && category !== "linear")
    throw new Error("--short requires --category linear.");
  const interval = intervalKey(v.interval);
  const size = (intervals[interval] ?? 0) * 60_000;
  const s: Settings = {
    category,
    rule: v.rule,
    fast: optionNumber(v.fast, "fast", 2, 200, true),
    slow: optionNumber(v.slow, "slow", 3, 400, true),
    shorts: v.short,
    value: optionNumber(v.value, "value", 1, 1_000_000),
    stopPercent: optionNumber(v.stop, "stop", 0.1, 50),
  };
  if (s.fast >= s.slow) throw new Error("--fast must be smaller than --slow.");
  const slippage = optionNumber(v.slippage, "slippage", 0, 500);
  const cost = optionNumber(v.cost, "cost", 0, 500);
  const capital = optionNumber(v.capital, "capital", 1, 100_000_000);
  const count = optionNumber(v.candles, "candles", s.slow + 2, 10_000, true);
  const seconds = optionNumber(v.seconds, "seconds", 1, 604_800, true);
  const maxOrders = optionNumber(
    v["max-orders"],
    "max-orders",
    1,
    10_000,
    true,
  );
  if (process.env.BYBITTRACE)
    throw new Error("Unset BYBITTRACE to keep signed requests out of logs.");
  if (v.execute && !["trade", "cancel", "close"].includes(command)) {
    throw new Error("--execute applies only to trade, cancel and close.");
  }
  if (v.execute && environment === "mainnet" && !v["confirm-mainnet"]) {
    throw new Error("Add --confirm-mainnet to send mainnet orders.");
  }

  const connection = {
    testnet: environment === "testnet",
    throwExceptions: true,
  };
  const publicClient = new RestClientV5(connection, { timeout: 10_000 });
  let privateClient: RestClientV5 | undefined;
  function credentials() {
    return {
      key: required(process.env.BYBIT_API_KEY, "BYBIT_API_KEY"),
      secret: required(process.env.BYBIT_API_SECRET, "BYBIT_API_SECRET"),
    };
  }
  function account(): RestClientV5 {
    privateClient ??= new RestClientV5(
      {
        ...connection,
        ...credentials(),
        demoTrading: environment === "demo",
        enable_time_sync: true,
      },
      { timeout: 10_000 },
    );
    return privateClient;
  }

  const rules = await loadRules(publicClient, category, symbol);
  if (command === "backtest") {
    const bars = await loadBars(
      publicClient,
      category,
      symbol,
      interval,
      count,
    );
    const result = backtest(bars, s, capital, cost, slippage);
    const { fills, ...summary } = result;
    console.log(
      JSON.stringify(
        {
          environment,
          symbol,
          interval,
          candles: bars.length,
          ...summary,
          fills: fills.length,
        },
        null,
        2,
      ),
    );
    if (v.csv) {
      writeFileSync(
        v.csv,
        [
          "time,action,price,quantity,cost",
          ...fills.map((f) =>
            [
              new Date(f.time).toISOString(),
              f.action,
              f.price,
              f.quantity,
              f.cost,
            ].join(","),
          ),
        ].join("\n") + "\n",
      );
    }
    return;
  }
  if (command === "signal") {
    const bars = await loadBars(
      publicClient,
      category,
      symbol,
      interval,
      Math.max(200, s.slow * 3),
    );
    const last = bars[bars.length - 1];
    if (!last || bars.length < s.slow + 1)
      throw new Error("Not enough closed candles.");
    console.log({
      environment,
      category,
      symbol,
      interval,
      closedCandle: new Date(last.start).toISOString(),
      close: last.close,
      rule: s.rule,
      target: label(targets(bars, s).at(-1) ?? 0),
    });
    return;
  }

  const mode = command === "paper" ? "paper" : "exchange";
  const scope = [
    mode,
    environment,
    category,
    symbol,
    interval,
    s.rule,
    s.fast,
    s.slow,
    s.shorts,
  ].join(":");
  const file =
    v.state ??
    "bybit-" +
      [mode, environment, category, symbol, interval, s.rule].join("-") +
      ".json";
  const lock = file + ".lock";
  let fd: number;
  try {
    fd = openSync(lock, "wx", 0o600);
  } catch {
    throw new Error(
      "Cannot create " +
        lock +
        ". Check that no other bot is using this state file.",
    );
  }
  writeFileSync(fd, String(process.pid));
  closeSync(fd);

  try {
    const paper =
      mode === "paper" ? readPaper(file, scope, capital) : undefined;
    const state = readStateForExchange(file, scope, mode);
    const persist = () => save(file, state);

    async function recover(): Promise<void> {
      if (!state.pending) return;
      const id = state.pending.id;
      for (let attempt = 0; attempt < 5; attempt++) {
        const order = await findOrder(account(), category, symbol, id);
        if (order && terminal(order)) {
          applyOrder(state, order);
          persist();
          console.log({ recovered: state.history.at(-1) });
          return;
        }
        if (attempt < 4)
          await new Promise<void>((resolve) => setTimeout(resolve, 700));
      }
      throw new Error(
        "Order " +
          id +
          " is unresolved. Run status or cancel before sending another order.",
      );
    }

    async function reconcile(): Promise<void> {
      if (state.pending) {
        throw new Error(
          "Pending order " +
            state.pending.id +
            ". Run the status command to resolve it.",
        );
      }
      if (category === "linear") {
        const p = await linearPosition(account(), symbol);
        if (p.direction === 0 && state.direction !== 0) {
          console.log(
            "The linear position is closed on Bybit, possibly by its stop-loss order.",
          );
          state.blockedSignal = state.direction;
          state.blocked = true;
          state.direction = 0;
          state.quantity = 0;
          state.entry = 0;
          persist();
        } else if (
          p.direction !== state.direction ||
          Math.abs(p.quantity - state.quantity) > 1e-8
        ) {
          throw new Error(
            "The Bybit position differs from the bot state. Check manual trades and the saved state before continuing.",
          );
        }
      } else if (state.direction !== 0) {
        const balance = (await coins(account())).get(rules.base) ?? 0;
        if (balance + 1e-12 < state.quantity * 0.99) {
          throw new Error(
            "Spot " +
              rules.base +
              " balance is lower than the quantity saved by the bot.",
          );
        }
      }
    }

    async function send(
      action: "open" | "close",
      direction: Direction,
    ): Promise<void> {
      if (state.pending) throw new Error("Resolve the pending order first.");
      if (direction === 0) throw new Error("No order direction.");
      const buying = action === "open" ? direction === 1 : direction === -1;
      const side = buying ? "Buy" : "Sell";
      const q = await quote(publicClient, category, symbol);
      const raw = buying
        ? q.ask * (1 + slippage / 10_000)
        : q.bid * (1 - slippage / 10_000);
      const price = round(fixed(raw), rules.tick, buying ? "down" : "up");
      let quantity: string;
      if (action === "open") {
        if (state.orders >= maxOrders)
          throw new Error(
            "The saved entry limit was reached. Use a new state file only after the bot is flat.",
          );
        quantity = round(fixed(s.value / Number(price)), rules.quantityStep);
        const balances =
          category === "spot" && v.execute ? await coins(account()) : undefined;
        if (
          balances &&
          (balances.get(rules.quote) ?? 0) <
            Number(quantity) * Number(price) * 1.002
        ) {
          throw new Error("Insufficient available " + rules.quote + ".");
        }
      } else {
        let available = state.quantity;
        if (category === "spot")
          available = Math.min(
            available,
            (await coins(account())).get(rules.base) ?? 0,
          );
        quantity = round(fixed(available), rules.quantityStep);
      }
      if (Number(quantity) <= 0) throw new Error("Quantity rounds to zero.");
      if (Number(quantity) > rules.maxLimit)
        throw new Error("Quantity exceeds the exchange maximum.");
      if (
        action === "open" &&
        (Number(quantity) < rules.minQuantity ||
          Number(quantity) * Number(price) < rules.minValue)
      ) {
        throw new Error(
          "Order is below the exchange minimum. Increase --value or use another symbol.",
        );
      }
      const id = "bot-" + randomUUID().split("-").join("");
      const order: OrderParamsV5 = {
        category,
        symbol,
        side,
        orderType: "Limit",
        qty: quantity,
        price,
        timeInForce: "IOC",
        orderLinkId: id,
      };
      if (category === "linear") {
        order.positionIdx = 0;
        if (action === "close") order.reduceOnly = true;
        else {
          const stop = stopPrice(direction, Number(price), s.stopPercent);
          order.tpslMode = "Full";
          order.stopLoss = round(
            fixed(stop),
            rules.tick,
            direction === 1 ? "down" : "up",
          );
          order.slTriggerBy = "MarkPrice";
          order.slOrderType = "Market";
        }
      } else order.isLeverage = 0;

      if (!v.execute) {
        console.log(
          JSON.stringify(
            { mode: "dry run", environment, action, order },
            null,
            2,
          ),
        );
        return;
      }
      state.pending = { id, action, direction, quantity, price };
      if (action === "open") state.orders++;
      persist();
      try {
        checked(await account().submitOrder(order));
      } catch (error) {
        throw new Error(
          errorText(error) +
            ". Pending order saved as " +
            id +
            "; run status before retrying.",
        );
      }
      await recover();
    }

    if (command === "status") {
      if (state.pending) await recover();
      console.log(JSON.stringify(state, null, 2));
      return;
    }
    if (command === "cancel") {
      if (!state.pending) {
        console.log("The bot has no pending order.");
        return;
      }
      const order = await findOrder(
        account(),
        category,
        symbol,
        state.pending.id,
      );
      if (!order)
        throw new Error(
          "Pending order not found. Check Bybit manually; absence does not prove that submission failed.",
        );
      if (terminal(order)) {
        applyOrder(state, order);
        persist();
      } else if (!v.execute) {
        console.log({ mode: "dry run", cancel: state.pending.id });
      } else {
        checked(
          await account().cancelOrder({
            category,
            symbol,
            orderLinkId: state.pending.id,
          }),
        );
        await recover();
      }
      return;
    }

    const exchange = command === "close" || (command === "trade" && v.execute);
    if (exchange) {
      if (command === "close" && !v.execute) {
        if (state.pending)
          throw new Error("Resolve the pending order with status first.");
      } else {
        account();
        if (state.pending) await recover();
        await reconcile();
      }
    }

    async function decide(
      signal: Direction,
      price: number,
      manualClose = false,
    ): Promise<void> {
      if (state.pending) await recover();
      let desired = manualClose ? 0 : signal;
      if (state.blocked) {
        if (signal === state.blockedSignal) desired = 0;
        else state.blocked = false;
      }
      if (!manualClose && state.direction !== 0) {
        const level = stopPrice(state.direction, state.entry, s.stopPercent);
        if (
          (state.direction === 1 && price <= level) ||
          (state.direction === -1 && price >= level)
        ) {
          desired = 0;
          state.blockedSignal = signal;
          state.blocked = true;
        }
      }
      if (manualClose) {
        state.blocked = true;
        state.blockedSignal = signal;
      }
      if (!exchange) {
        const current = state.direction;
        console.log({
          candleDecision: label(desired),
          current: label(current),
        });
        if (current !== 0 && current !== desired) {
          // Closing is simulated only in paper mode; dry runs describe the required action.
          console.log({
            mode: "dry run",
            action: "close",
            direction: label(current),
            quantity: state.quantity,
          });
        }
        if (desired !== 0 && desired !== current) await send("open", desired);
        return;
      }
      await reconcile();
      if (state.direction !== 0 && state.direction !== desired) {
        const closable = state.quantity;
        if (category === "spot" && closable * price < rules.minValue) {
          console.log(
            "Remaining Spot balance is below the minimum order value; recording the bot as flat.",
            {
              remaining: closable,
              coin: rules.base,
            },
          );
          state.direction = 0;
          state.quantity = 0;
          state.entry = 0;
        } else await send("close", state.direction);
      }
      if (state.direction === 0 && desired !== 0 && !stopped)
        await send("open", desired);
      persist();
    }

    let stopped = false;
    if (command === "close") {
      const bars = await loadBars(
        publicClient,
        category,
        symbol,
        interval,
        Math.max(200, s.slow * 3),
      );
      const signal = targets(bars, s).at(-1) ?? 0;
      const q = await quote(publicClient, category, symbol);
      if (!v.execute) {
        console.log({
          mode: "dry run",
          environment,
          action: "close",
          savedPosition: state.direction,
          quantity: state.quantity,
        });
        return;
      }
      await decide(signal, q.last, true);
      console.log(JSON.stringify(state, null, 2));
      return;
    }

    if (exchange) persist();
    const historySize = Math.max(200, s.slow * 3);
    let bars = await loadBars(
      publicClient,
      category,
      symbol,
      interval,
      historySize,
    );
    if (bars.length < s.slow + 1) throw new Error("Not enough closed candles.");

    async function processCandle(): Promise<void> {
      const last = bars[bars.length - 1];
      if (!last) throw new Error("No closed candle.");
      const desired = targets(bars, s).at(-1) ?? 0;
      if (paper) {
        if (last.start <= paper.lastCandle) return;
        const q = await quote(publicClient, category, symbol);
        if (paper.blocked && desired !== paper.blockedSignal)
          paper.blocked = false;
        paper.blocked = advanceSimulation(
          paper.simulation,
          {
            ...last,
            start: Date.now(),
            open: q.last,
            high: q.last,
            low: q.last,
            close: q.last,
          },
          desired,
          s,
          cost,
          slippage,
          paper.blocked,
        );
        if (paper.blocked) paper.blockedSignal = desired;
        paper.lastCandle = last.start;
        save(file, paper);
        console.log({
          time: new Date().toISOString(),
          candle: new Date(last.start).toISOString(),
          target: label(desired),
          paperPosition: label(paper.simulation.direction),
          quantity: paper.simulation.quantity,
          equity: Number(equity(paper.simulation, q.last).toFixed(4)),
          fills: paper.simulation.fills.length,
        });
        return;
      }
      if (last.start <= state.lastCandle) return;
      const q = await quote(publicClient, category, symbol);
      if (exchange) {
        state.lastCandle = last.start;
        persist();
      }
      await decide(desired, q.last);
    }

    let publicWs: WebsocketClient | undefined;
    let privateWs: WebsocketClient | undefined;
    await new Promise<void>((resolve, reject) => {
      let failure: unknown;
      let chain = Promise.resolve();
      let finished = false;
      function finish(error?: unknown): void {
        if (error !== undefined && failure === undefined) failure = error;
        stopped = true;
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        clearInterval(watchdog);
        process.removeListener("SIGINT", onSignal);
        process.removeListener("SIGTERM", onSignal);
        publicWs?.closeAll(true);
        privateWs?.closeAll(true);
        void chain.then(() => {
          if (failure !== undefined) reject(failure);
          else resolve();
        });
      }
      function enqueue(task: () => Promise<void>): void {
        chain = chain
          .then(async () => {
            if (stopped) return;
            await task();
          })
          .catch((error: unknown) => finish(error));
      }
      const onSignal = () => finish();
      const timer = setTimeout(() => finish(), seconds * 1000);
      let lastMessage = Date.now();
      const watchdog = setInterval(() => {
        if (Date.now() - lastMessage > 120_000)
          finish(new Error("No candle stream messages for 120 seconds."));
      }, 15_000);
      process.once("SIGINT", onSignal);
      process.once("SIGTERM", onSignal);

      const topic = "kline." + interval + "." + symbol;
      enqueue(async () => {
        publicWs = new WebsocketClient({ testnet: environment === "testnet" });
        publicWs.on("update", (event) => {
          if (
            stopped ||
            !isRecord(event) ||
            event.topic !== topic ||
            !Array.isArray(event.data)
          )
            return;
          lastMessage = Date.now();
          const data: WSKlineEventV5["data"] = event.data;
          for (const c of data) {
            if (!c.confirm) continue;
            enqueue(async () => {
              const previous = bars[bars.length - 1];
              if (previous && c.start <= previous.start) return;
              const bar = validateBar({
                start: c.start,
                open: Number(c.open),
                high: Number(c.high),
                low: Number(c.low),
                close: Number(c.close),
                volume: Number(c.volume),
              });
              if (!previous || bar.start !== previous.start + size) {
                bars = await loadBars(
                  publicClient,
                  category,
                  symbol,
                  interval,
                  historySize,
                );
              } else {
                bars.push(bar);
                if (bars.length > historySize) bars = bars.slice(-historySize);
              }
              await processCandle();
            });
          }
        });
        publicWs.on("reconnected", () => {
          enqueue(async () => {
            bars = await loadBars(
              publicClient,
              category,
              symbol,
              interval,
              historySize,
            );
            await processCandle();
          });
        });
        publicWs.on("response", (r) => {
          if (r.op === "subscribe") {
            if (r.success === false)
              finish(new Error("Bybit rejected the candle subscription."));
            else console.log("Subscribed to " + topic);
          }
        });
        publicWs.on("exception", (error) =>
          console.error("WebSocket error:", errorText(error)),
        );

        if (exchange) {
          privateWs = new WebsocketClient({
            ...credentials(),
            testnet: environment === "testnet",
            demoTrading: environment === "demo",
          });
          privateWs.on("update", (event) => {
            if (
              stopped ||
              !isRecord(event) ||
              event.topic !== "order." + category ||
              !Array.isArray(event.data)
            )
              return;
            for (const o of event.data) {
              if (
                isRecord(o) &&
                typeof o.orderLinkId === "string" &&
                o.symbol === symbol &&
                o.orderLinkId.startsWith("bot-")
              ) {
                console.log({
                  orderLinkId: o.orderLinkId,
                  status: o.orderStatus,
                  filled: o.cumExecQty,
                });
              }
            }
          });
          privateWs.on("exception", (error) => {
            console.error("Private WebSocket error:", errorText(error));
            finish(
              new Error(
                "Private WebSocket failed. Run status before restarting.",
              ),
            );
          });
          await withTimeout(
            Promise.all(privateWs.subscribeV5("order." + category, category)),
          );
        }
        await withTimeout(Promise.all(publicWs.subscribeV5(topic, category)));
        lastMessage = Date.now();
        if (v.initial && !stopped) await processCandle();
        console.log({
          mode: paper ? "paper" : exchange ? "exchange" : "dry run",
          environment,
          category,
          symbol,
          stateFile: file,
        });
      });
    });
    if (paper)
      console.log({
        saved: file,
        cash: Number(paper.simulation.cash.toFixed(4)),
        position: label(paper.simulation.direction),
        quantity: paper.simulation.quantity,
      });
  } finally {
    unlinkSync(lock);
  }
}

function readStateForExchange(
  file: string,
  scope: string,
  mode: string,
): TradeState {
  if (mode === "exchange") return readState(file, scope);
  return {
    scope,
    direction: 0,
    quantity: 0,
    entry: 0,
    lastCandle: 0,
    orders: 0,
    blocked: false,
    blockedSignal: 0,
    pending: null,
    history: [],
  };
}

async function withTimeout<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("WebSocket subscription timed out.")),
          15_000,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

if (
  /^bybit-trading-bot\.(ts|mts|js|mjs)$/.test(
    (process.argv[1] ?? "").split(/[\\/]/).pop() ?? "",
  )
) {
  main().catch((error: unknown) => {
    console.error(errorText(error));
    process.exitCode = 1;
  });
}
