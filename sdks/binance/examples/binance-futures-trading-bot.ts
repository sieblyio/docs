import { createHash, randomBytes } from "node:crypto";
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
  USDMClient,
  WebsocketClient,
  type FundingRateHistory,
  type Kline,
  type MarkPrice,
  type NewFuturesOrderParams,
} from "binance";

const intervals = {
  "1m": 60_000,
  "5m": 300_000,
  "15m": 900_000,
  "1h": 3_600_000,
  "4h": 14_400_000,
  "1d": 86_400_000,
} as const;
type Interval = keyof typeof intervals;
const environments = ["production", "demo", "testnet"] as const;
type Environment = (typeof environments)[number];

export interface Settings {
  symbols: string[];
  interval: Interval;
  rule: "trend" | "breakout";
  direction: "both" | "long" | "short";
  fast: number;
  slow: number;
  atrPeriod: number;
  stopAtr: number;
  reward: number;
  risk: number;
  order: number;
  capital: number;
  maxExposure: number;
  maxPositions: number;
  maxLoss: number;
  maxFunding: number;
  slippage: number;
  costBps: number;
}
export interface Market {
  symbol: string;
  tick: number;
  minPrice: number;
  maxPrice: number;
  step: number;
  minQty: number;
  maxQty: number;
  minNotional: number;
}
export interface Bar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}
interface Indicator {
  fast: number;
  slow: number;
  atr: number;
  signal: -1 | 0 | 1;
}
interface Position {
  size: number;
  entry: number;
  stop: number;
  take: number;
  opened: number;
  fundingTime: number;
  exiting?: string;
}
interface Intent {
  request: NewFuturesOrderParams<number>;
  closing: boolean;
  reason: string;
  stop: number;
  take: number;
  time: number;
}
interface Pending extends Intent {
  status: "pending";
}
export interface State {
  version: 1;
  kind: "binance-futures";
  mode: "paper" | "live";
  environment: Environment;
  account: string;
  hedge: boolean | undefined;
  settings: Settings;
  positions: Record<string, Position>;
  prices: Record<string, number>;
  lastCandle: Record<string, number>;
  realised: number;
  costs: number;
  funding: number;
  orders: number;
  pending: Pending | null;
  halted: boolean;
}
type Direction = -1 | 0 | 1;
interface Quote {
  bid: number;
  ask: number;
  mid: number;
}
export type TradingClient = Pick<
  USDMClient,
  | "submitNewOrder"
  | "getOrder"
  | "getPositionsV3"
  | "getAllOpenOrders"
  | "getCurrentPositionMode"
>;

function isObject(v: unknown): v is Record<string, unknown> {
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
function bounded(
  raw: string | undefined,
  fallback: number,
  name: string,
  min: number,
  max: number,
  integer = false,
): number {
  const n = raw === undefined ? fallback : num(raw, name);
  if (n < min || n > max || (integer && !Number.isInteger(n)))
    throw new Error(
      "--" +
        name +
        " must be " +
        (integer ? "an integer " : "") +
        "between " +
        min +
        " and " +
        max +
        ".",
    );
  return n;
}
function isInterval(v: unknown): v is Interval {
  return (
    typeof v === "string" && Object.prototype.hasOwnProperty.call(intervals, v)
  );
}
function isEnvironment(v: unknown): v is Environment {
  return environments.some((e) => e === v);
}
function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error("Set " + name + ".");
  return v;
}
function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
function save(file: string, value: unknown): void {
  const tmp = file + "." + process.pid + ".tmp";
  writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, file);
}
function precision(step: number): number {
  const text = decimalText(step);
  return text.includes(".") ? text.split(".")[1]!.length : 0;
}
function decimalText(n: number): string {
  return n.toFixed(12).replace(/0+$/, "").replace(/\.$/, "");
}
function floorStep(value: number, step: number): number {
  return Number(
    (Math.floor(value / step + 1e-8) * step).toFixed(precision(step)),
  );
}
function ceilStep(value: number, step: number): number {
  return Number(
    (Math.ceil(value / step - 1e-8) * step).toFixed(precision(step)),
  );
}

// #region data
export async function loadMarkets(
  client: Pick<USDMClient, "getExchangeInfo">,
  symbols: string[],
): Promise<Market[]> {
  const info = await client.getExchangeInfo();
  return symbols.map((symbol) => {
    const item = info.symbols.find((s) => s.symbol === symbol);
    if (
      !item ||
      item.status !== "TRADING" ||
      item.contractType !== "PERPETUAL" ||
      item.quoteAsset !== "USDT" ||
      item.marginAsset !== "USDT"
    )
      throw new Error(
        symbol + " is not a trading USD-M perpetual contract quoted in USDT.",
      );
    const price = item.filters.find((f) => f.filterType === "PRICE_FILTER");
    const lot = item.filters.find((f) => f.filterType === "LOT_SIZE");
    const notional = item.filters.find((f) => f.filterType === "MIN_NOTIONAL");
    if (price?.filterType !== "PRICE_FILTER" || lot?.filterType !== "LOT_SIZE")
      throw new Error("Missing price or quantity filters for " + symbol + ".");
    const market: Market = {
      symbol,
      tick: num(price.tickSize, "Tick size"),
      minPrice: num(price.minPrice, "Minimum price"),
      maxPrice: num(price.maxPrice, "Maximum price"),
      step: num(lot.stepSize, "Quantity step"),
      minQty: num(lot.minQty, "Minimum quantity"),
      maxQty: num(lot.maxQty, "Maximum quantity"),
      minNotional:
        notional?.filterType === "MIN_NOTIONAL"
          ? num(notional.notional, "Minimum notional")
          : 0,
    };
    if (market.tick <= 0 || market.step <= 0)
      throw new Error("Invalid trading filters for " + symbol + ".");
    return market;
  });
}

export async function loadBars(
  client: Pick<USDMClient, "getKlines">,
  symbol: string,
  s: Settings,
  count: number,
  now = Date.now(),
): Promise<Bar[]> {
  const ms = intervals[s.interval];
  const current = Math.floor(now / ms) * ms;
  const wanted = count;
  const map = new Map<number, Bar>();
  let start = current - wanted * ms;
  while (start < current) {
    const limit = Math.min(1000, Math.round((current - start) / ms));
    const rows: Kline[] = await client.getKlines({
      symbol,
      interval: s.interval,
      startTime: start,
      endTime: Math.min(current - 1, start + limit * ms - 1),
      limit,
    });
    for (const row of rows) {
      if (row[6] >= now || row[0] >= current) continue;
      const bar = {
        time: row[0],
        open: num(row[1], "Open"),
        high: num(row[2], "High"),
        low: num(row[3], "Low"),
        close: num(row[4], "Close"),
      };
      if (
        Math.min(bar.open, bar.high, bar.low, bar.close) <= 0 ||
        bar.high < Math.max(bar.open, bar.close) ||
        bar.low > Math.min(bar.open, bar.close)
      )
        throw new Error("Invalid candle for " + symbol + ".");
      map.set(bar.time, bar);
    }
    start += limit * ms;
  }
  const bars = [...map.values()].sort((a, b) => a.time - b.time);
  for (let i = 1; i < bars.length; i++) {
    if (bars[i]!.time - bars[i - 1]!.time !== ms)
      throw new Error(
        "Missing candle for " + symbol + ". Try a shorter period.",
      );
  }
  if (bars.length < warmup(s) + 2)
    throw new Error("Not enough closed candles for " + symbol + ".");
  return bars;
}

export async function loadFunding(
  client: Pick<USDMClient, "getFundingRateHistory">,
  symbol: string,
  start: number,
  end: number,
): Promise<FundingRateHistory[]> {
  const result = new Map<number, FundingRateHistory>();
  let cursor = start;
  while (cursor <= end) {
    const page = await client.getFundingRateHistory({
      symbol,
      startTime: cursor,
      endTime: end,
      limit: 1000,
    });
    for (const f of page) {
      if (f.symbol === symbol && f.fundingTime >= start && f.fundingTime <= end)
        result.set(f.fundingTime, f);
    }
    if (page.length < 1000) break;
    const last = Math.max(...page.map((f) => f.fundingTime));
    if (last < cursor)
      throw new Error("Funding history did not advance for " + symbol + ".");
    cursor = last + 1;
  }
  return [...result.values()].sort((a, b) => a.fundingTime - b.fundingTime);
}
// #endregion

function warmup(s: Settings): number {
  return Math.max(s.slow * 3, s.atrPeriod * 3);
}

// #region signals
export function indicators(bars: Bar[], s: Settings): Indicator[] {
  const result: Indicator[] = [];
  let fast = bars[0]?.close ?? 0;
  let slow = fast;
  let atr = 0;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i]!;
    const previous = bars[i - 1];
    const tr = previous
      ? Math.max(
          b.high - b.low,
          Math.abs(b.high - previous.close),
          Math.abs(b.low - previous.close),
        )
      : b.high - b.low;
    if (i === 0) atr = tr;
    else {
      fast += (2 / (s.fast + 1)) * (b.close - fast);
      slow += (2 / (s.slow + 1)) * (b.close - slow);
      atr += (tr - atr) / s.atrPeriod;
    }
    let signal: Direction = 0;
    if (i >= warmup(s)) {
      if (s.rule === "trend") {
        const p = result[i - 1]!;
        if (p.fast <= p.slow && fast > slow) signal = 1;
        else if (p.fast >= p.slow && fast < slow) signal = -1;
      } else {
        let high = -Infinity;
        let low = Infinity;
        for (let j = i - s.slow; j < i; j++) {
          high = Math.max(high, bars[j]!.high);
          low = Math.min(low, bars[j]!.low);
        }
        if (b.close > high) signal = 1;
        else if (b.close < low) signal = -1;
      }
    }
    if (
      (signal === 1 && s.direction === "short") ||
      (signal === -1 && s.direction === "long")
    )
      signal = 0;
    result.push({ fast, slow, atr, signal });
  }
  return result;
}
// #endregion

export function newState(
  settings: Settings,
  mode: State["mode"],
  environment: Environment,
  account = "",
): State {
  return {
    version: 1,
    kind: "binance-futures",
    mode,
    environment,
    account,
    hedge: undefined,
    settings,
    positions: {},
    prices: {},
    lastCandle: {},
    realised: 0,
    costs: 0,
    funding: 0,
    orders: 0,
    pending: null,
    halted: false,
  };
}

export function equity(state: State): number {
  let value =
    state.settings.capital + state.realised - state.costs + state.funding;
  for (const [symbol, p] of Object.entries(state.positions))
    value += ((state.prices[symbol] ?? p.entry) - p.entry) * p.size;
  return value;
}
function exposure(state: State): number {
  return Object.entries(state.positions).reduce(
    (sum, [symbol, p]) =>
      sum + Math.abs(p.size) * (state.prices[symbol] ?? p.entry),
    0,
  );
}

// #region orders
export function makeIntent(
  state: State,
  m: Market,
  direction: -1 | 1,
  reference: number,
  atr: number,
  closing: boolean,
  reason: string,
  time = Date.now(),
): Intent | undefined {
  const s = state.settings;
  const p = state.positions[m.symbol];
  const buy = direction > 0;
  const raw = reference * (buy ? 1 + s.slippage / 100 : 1 - s.slippage / 100);
  const price = buy ? floorStep(raw, m.tick) : ceilStep(raw, m.tick);
  if (
    price <= 0 ||
    price < m.minPrice ||
    (m.maxPrice > 0 && price > m.maxPrice)
  )
    throw new Error("Price is outside the " + m.symbol + " exchange limits.");
  let quantity: number;
  let stop = 0;
  let take = 0;
  if (closing) {
    if (!p) throw new Error("No position to close in " + m.symbol + ".");
    quantity = Math.abs(p.size);
  } else {
    const distance = atr * s.stopAtr;
    if (!(distance > 0)) return undefined;
    const available =
      Math.max(0, equity(state)) * s.maxExposure - exposure(state);
    const capitalForOrder = Math.min(s.order, available);
    const worstPrice = Math.max(price, reference);
    quantity = floorStep(
      Math.min(s.risk / distance, capitalForOrder / worstPrice, m.maxQty),
      m.step,
    );
    if (
      quantity <= 0 ||
      quantity < m.minQty ||
      quantity * reference < m.minNotional
    )
      return undefined;
    stop = reference - direction * distance;
    take = reference + direction * distance * s.reward;
    if (stop <= 0 || take <= 0) return undefined;
  }
  if (quantity > m.maxQty && closing)
    throw new Error(
      "Closing quantity exceeds the maximum order size for " + m.symbol + ".",
    );
  const holdingLong = closing ? (p?.size ?? 0) > 0 : buy;
  const request: NewFuturesOrderParams<number> = {
    symbol: m.symbol,
    side: buy ? "BUY" : "SELL",
    positionSide: state.hedge ? (holdingLong ? "LONG" : "SHORT") : "BOTH",
    type: "LIMIT",
    timeInForce: "IOC",
    price,
    quantity,
    newClientOrderId: "bf" + randomBytes(15).toString("hex"),
    newOrderRespType: "RESULT",
  };
  if (closing && !state.hedge) request.reduceOnly = "true";
  return { request, closing, reason, stop, take, time };
}
// #endregion

function applyFill(
  state: State,
  intent: Intent,
  quantity: number,
  price: number,
  cost: number,
): void {
  if (quantity === 0) {
    state.orders++;
    return;
  }
  const symbol = intent.request.symbol;
  if (closingInvalid(state, intent, quantity))
    throw new Error(
      "Closing fill does not match the saved " + symbol + " position.",
    );
  if (intent.closing) {
    const p = state.positions[symbol]!;
    state.realised += (price - p.entry) * quantity * Math.sign(p.size);
    const remaining = Number((Math.abs(p.size) - quantity).toFixed(12));
    if (remaining <= 1e-12) delete state.positions[symbol];
    else {
      p.size = Math.sign(p.size) * remaining;
      p.exiting = intent.reason;
    }
  } else {
    if (state.positions[symbol])
      throw new Error("Existing position in " + symbol + ".");
    const direction = intent.request.side === "BUY" ? 1 : -1;
    const distance =
      Math.abs(intent.stop - intent.take) / (1 + state.settings.reward);
    state.positions[symbol] = {
      size: direction * quantity,
      entry: price,
      stop: price - direction * distance,
      take: price + direction * distance * state.settings.reward,
      opened: intent.time,
      fundingTime: intent.time,
    };
  }
  state.costs += cost;
  state.orders++;
  state.prices[symbol] = price;
}
function closingInvalid(
  state: State,
  intent: Intent,
  quantity: number,
): boolean {
  if (quantity < 0) return true;
  if (!intent.closing) return false;
  const p = state.positions[intent.request.symbol];
  return !p || quantity > Math.abs(p.size) + 1e-8;
}

export function applyFunding(
  state: State,
  symbol: string,
  history: FundingRateHistory[],
  until: number,
): void {
  const p = state.positions[symbol];
  if (!p) return;
  for (const f of history) {
    if (f.fundingTime <= p.fundingTime || f.fundingTime > until) continue;
    const mark = num(f.markPrice, "Funding mark price");
    if (mark <= 0)
      throw new Error("Invalid funding mark price for " + symbol + ".");
    state.funding -= p.size * mark * num(f.fundingRate, "Funding rate");
    p.fundingTime = f.fundingTime;
  }
  if (until > p.fundingTime) p.fundingTime = until;
}

// #region live
export async function settle(
  client: TradingClient,
  state: State,
  file: string,
  attempts = 1,
  persist = true,
): Promise<void> {
  const pending = state.pending;
  if (!pending) return;
  let failure: unknown;
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt > 0) await delay(1000);
    try {
      const id = pending.request.newClientOrderId;
      if (!id) throw new Error("Saved order has no client order ID.");
      const order = await client.getOrder({
        symbol: pending.request.symbol,
        origClientOrderId: id,
      });
      if (
        order.symbol !== pending.request.symbol ||
        order.clientOrderId !== id ||
        order.side !== pending.request.side
      )
        throw new Error("Binance order differs from the saved order.");
      if (
        ![
          "FILLED",
          "CANCELED",
          "EXPIRED",
          "EXPIRED_IN_MATCH",
          "REJECTED",
        ].includes(order.status)
      )
        throw new Error("Order " + id + " is " + order.status + ".");
      const quantity = num(order.executedQty, "Executed quantity");
      const cumulative =
        order.cumQuote === undefined
          ? 0
          : num(order.cumQuote, "Executed value");
      const average =
        Number(order.avgPrice) > 0
          ? num(order.avgPrice, "Average price")
          : quantity > 0
            ? cumulative / quantity
            : 0;
      if (quantity > 0 && !(average > 0))
        throw new Error("Missing fill price for " + id + ".");
      const cost = (quantity * average * state.settings.costBps) / 10_000;
      applyFill(state, pending, quantity, average, cost);
      state.pending = null;
      if (persist) save(file, state);
      console.log(
        JSON.stringify({
          symbol: order.symbol,
          side: order.side,
          positionSide: order.positionSide,
          status: order.status,
          filled: quantity,
          average,
          reason: pending.reason,
        }),
      );
      return;
    } catch (error) {
      failure = error;
    }
  }
  throw new Error(
    errorText(failure) +
      " The order remains pending and will not be resent. Run status --recover.",
  );
}

export async function checkAccount(
  client: TradingClient,
  state: State,
): Promise<void> {
  const [mode, positions, orders] = await Promise.all([
    client.getCurrentPositionMode(),
    client.getPositionsV3(),
    client.getAllOpenOrders(),
  ]);
  if (typeof mode.dualSidePosition !== "boolean")
    throw new Error("Binance did not return the position mode.");
  if (state.hedge === undefined) state.hedge = mode.dualSidePosition;
  else if (state.hedge !== mode.dualSidePosition)
    throw new Error(
      "The Binance position mode changed since this session started.",
    );
  for (const symbol of state.settings.symbols) {
    if (orders.some((o) => o.symbol === symbol))
      throw new Error(
        "There are open orders in " +
          symbol +
          ". Manage them before running this session.",
      );
    const p = state.positions[symbol];
    let actual = 0;
    for (const item of positions.filter((v) => v.symbol === symbol)) {
      const amount = num(item.positionAmt, "Position amount");
      if (amount === 0) continue;
      if (state.hedge) {
        if (item.positionSide === "LONG" && p && p.size > 0)
          actual += Math.abs(amount);
        else if (item.positionSide === "SHORT" && p && p.size < 0)
          actual -= Math.abs(amount);
        else throw new Error("Unexpected hedge position in " + symbol + ".");
      } else {
        if (item.positionSide !== "BOTH")
          throw new Error("Unexpected position side in " + symbol + ".");
        actual += amount;
      }
    }
    if (Math.abs(actual - (p?.size ?? 0)) > 1e-8)
      throw new Error(
        symbol +
          " position on Binance is " +
          actual +
          ", but this session recorded " +
          (p?.size ?? 0) +
          ".",
      );
  }
}

export async function sendOrder(
  client: TradingClient,
  state: State,
  file: string,
  intent: Intent,
): Promise<void> {
  if (state.pending) throw new Error("Recover the pending order first.");
  await checkAccount(client, state);
  state.pending = { ...intent, status: "pending" };
  save(file, state);
  try {
    await client.submitNewOrder(intent.request);
  } catch (error) {
    throw new Error(
      errorText(error) +
        " The order remains pending. Check Binance, then run status --recover.",
    );
  }
  await settle(client, state, file, 4);
}
// #endregion

type Executor = (intent: Intent, reference: number) => Promise<void>;

async function simulate(
  state: State,
  intent: Intent,
  reference: number,
  fillPrice?: number,
): Promise<void> {
  const buy = intent.request.side === "BUY";
  const limit = Number(intent.request.price);
  let price =
    fillPrice ??
    reference *
      (buy
        ? 1 + state.settings.slippage / 20_000
        : 1 - state.settings.slippage / 20_000);
  // Simulated fills use half of the permitted slippage.
  price = buy ? Math.min(price, limit) : Math.max(price, limit);
  const quantity = Number(intent.request.quantity);
  applyFill(
    state,
    intent,
    quantity,
    price,
    (quantity * price * state.settings.costBps) / 10_000,
  );
}

function protective(p: Position, price: number): string | undefined {
  if (p.size > 0) {
    if (price <= p.stop) return "stop loss";
    if (price >= p.take) return "take profit";
  } else {
    if (price >= p.stop) return "stop loss";
    if (price <= p.take) return "take profit";
  }
  return undefined;
}

export interface MarketData {
  market: Market;
  bars: Bar[];
  signals: Indicator[];
  quote: Quote;
  fundingRate: number;
}

export async function processMarket(
  state: State,
  data: MarketData,
  index: number,
  execute: Executor,
  options: { closeAll?: boolean; time?: number; stopped?: () => boolean } = {},
): Promise<void> {
  const s = state.settings;
  const { market: m, quote: q } = data;
  const symbol = m.symbol;
  const time = options.time ?? Date.now();
  if (options.stopped?.()) return;
  if (s.capital - equity(state) >= s.maxLoss) state.halted = true;
  const bar = data.bars[index];
  const signal = data.signals[index];
  const fresh =
    bar !== undefined && bar.time > (state.lastCandle[symbol] ?? -1);
  const p = state.positions[symbol];
  if (p) {
    const price = p.size > 0 ? q.bid : q.ask;
    let trendExit: string | undefined;
    if (fresh && signal) {
      if (s.rule === "trend") {
        if (
          (p.size > 0 && signal.fast < signal.slow) ||
          (p.size < 0 && signal.fast > signal.slow)
        )
          trendExit = "trend reversal";
      } else if (
        (p.size > 0 && bar && bar.close < signal.slow) ||
        (p.size < 0 && bar && bar.close > signal.slow)
      )
        trendExit = "moving average exit";
    }
    if (fresh && signal?.signal === -Math.sign(p.size))
      trendExit = "opposite signal";
    const reason = options.closeAll
      ? "close all"
      : state.halted
        ? "session loss limit"
        : p.exiting ?? protective(p, price) ?? trendExit;
    if (reason) {
      const intent = makeIntent(
        state,
        m,
        p.size > 0 ? -1 : 1,
        price,
        0,
        true,
        reason,
        time,
      );
      if (intent) await execute(intent, price);
    }
  }
  if (
    !options.closeAll &&
    !state.halted &&
    !state.positions[symbol] &&
    !options.stopped?.() &&
    fresh &&
    signal &&
    bar &&
    signal.signal !== 0 &&
    Object.keys(state.positions).length < s.maxPositions
  ) {
    const direction = signal.signal;
    const adverseFunding = direction * data.fundingRate * 10_000;
    if (adverseFunding > s.maxFunding) {
      console.log(
        JSON.stringify({
          symbol,
          skipped: "adverse funding rate",
          funding: data.fundingRate,
        }),
      );
    } else {
      const price = direction > 0 ? q.ask : q.bid;
      const intent = makeIntent(
        state,
        m,
        direction,
        price,
        signal.atr,
        false,
        s.rule + " entry",
        time,
      );
      if (intent) await execute(intent, price);
      else
        console.log(
          JSON.stringify({
            symbol,
            skipped:
              "order size is outside exchange limits or available exposure",
          }),
        );
    }
  }
  if (bar) state.lastCandle[symbol] = bar.time;
}

// #region backtest
export async function backtest(
  markets: Market[],
  data: Map<string, Bar[]>,
  funding: Map<string, FundingRateHistory[]>,
  s: Settings,
  environment: Environment,
) {
  const state = newState(s, "paper", environment);
  state.hedge = false;
  const inputs = markets.map((market) => {
    const bars = data.get(market.symbol);
    if (!bars) throw new Error("Missing candles for " + market.symbol + ".");
    return {
      market,
      bars,
      signals: indicators(bars, s),
      indices: new Map(bars.map((b, i) => [b.time, i])),
      funding: funding.get(market.symbol) ?? [],
    };
  });
  // Evaluate every symbol over the same continuous time range.
  const start = Math.max(...inputs.map((d) => d.bars[warmup(s)]!.time));
  const end = Math.min(...inputs.map((d) => d.bars.at(-1)!.time));
  if (start > end)
    throw new Error("The selected symbols have no overlapping candles.");
  let peak = s.capital;
  let drawdown = 0;
  const execute: Executor = (intent, reference) =>
    simulate(state, intent, reference);
  const times = inputs[0]!.bars
    .filter((b) => b.time >= start && b.time <= end)
    .map((b) => b.time);
  for (const time of times) {
    for (const d of inputs) {
      const i = d.indices.get(time);
      if (i === undefined)
        throw new Error("Candles are not aligned for " + d.market.symbol + ".");
      const b = d.bars[i]!;
      applyFunding(state, d.market.symbol, d.funding, time);
      state.prices[d.market.symbol] = b.open;
    }
    for (const d of inputs) {
      const i = d.indices.get(time)!;
      const b = d.bars[i]!;
      const latest = [...d.funding]
        .reverse()
        .find((f) => f.fundingTime <= time);
      await processMarket(
        state,
        {
          market: d.market,
          bars: d.bars,
          signals: d.signals,
          quote: { bid: b.open, ask: b.open, mid: b.open },
          fundingRate: latest ? num(latest.fundingRate, "Funding rate") : 0,
        },
        i - 1,
        execute,
        { time },
      );
      const p = state.positions[d.market.symbol];
      if (p) {
        const long = p.size > 0;
        const hitStop = long ? b.low <= p.stop : b.high >= p.stop;
        const hitTake = long ? b.high >= p.take : b.low <= p.take;
        if (hitStop || hitTake) {
          const price = hitStop
            ? long
              ? Math.min(b.open, p.stop)
              : Math.max(b.open, p.stop)
            : long
              ? Math.max(b.open, p.take)
              : Math.min(b.open, p.take);
          const reason = hitStop ? "stop loss" : "take profit";
          const intent = makeIntent(
            state,
            d.market,
            long ? -1 : 1,
            price,
            0,
            true,
            reason,
            time,
          );
          if (intent) await simulate(state, intent, price);
        }
      }
    }
    const candleEnd = time + intervals[s.interval];
    for (const d of inputs) {
      const b = d.bars[d.indices.get(time)!]!;
      // Funding at the next candle's open is applied by the next iteration.
      applyFunding(state, d.market.symbol, d.funding, candleEnd - 1);
      state.prices[d.market.symbol] = b.close;
    }
    if (s.capital - equity(state) >= s.maxLoss) state.halted = true;
    const value = equity(state);
    peak = Math.max(peak, value);
    drawdown = Math.max(drawdown, peak - value);
  }
  for (const d of inputs) {
    const p = state.positions[d.market.symbol];
    if (!p) continue;
    const price = state.prices[d.market.symbol] ?? p.entry;
    const intent = makeIntent(
      state,
      d.market,
      p.size > 0 ? -1 : 1,
      price,
      0,
      true,
      "end of backtest",
      end,
    );
    if (intent) await simulate(state, intent, price);
  }
  return {
    rule: s.rule,
    from: new Date(start).toISOString(),
    to: new Date(end + intervals[s.interval]).toISOString(),
    orders: state.orders,
    realised: state.realised,
    estimatedTradingCosts: state.costs,
    funding: state.funding,
    sessionValue: equity(state),
    maxDrawdown: Math.max(drawdown, peak - equity(state)),
    halted: state.halted,
  };
}
// #endregion

async function getQuote(
  client: Pick<USDMClient, "getSymbolOrderBookTicker">,
  symbol: string,
): Promise<Quote> {
  const ticker = await client.getSymbolOrderBookTicker({ symbol });
  const bid = num(ticker.bidPrice, "Bid");
  const ask = num(ticker.askPrice, "Ask");
  if (ticker.symbol !== symbol || bid <= 0 || ask < bid)
    throw new Error("Invalid quote for " + symbol + ".");
  return { bid, ask, mid: (bid + ask) / 2 };
}

async function readMarket(
  client: USDMClient,
  state: State,
  market: Market,
  closeAll: boolean,
): Promise<{ data: MarketData; history: FundingRateHistory[] }> {
  const s = state.settings;
  const p = state.positions[market.symbol];
  const now = Date.now();
  const [bars, quote, mark, history] = await Promise.all([
    closeAll
      ? Promise.resolve<Bar[]>([])
      : loadBars(client, market.symbol, s, warmup(s) + 100, now),
    getQuote(client, market.symbol),
    closeAll
      ? Promise.resolve(undefined)
      : client.getMarkPrice({ symbol: market.symbol }),
    p
      ? loadFunding(client, market.symbol, p.fundingTime + 1, now)
      : Promise.resolve<FundingRateHistory[]>([]),
  ]);
  if (mark !== undefined && Array.isArray(mark))
    throw new Error(
      "Unexpected mark price response for " + market.symbol + ".",
    );
  const last = bars.at(-1);
  if (
    last &&
    now - (last.time + intervals[s.interval]) > 2 * intervals[s.interval]
  )
    throw new Error("Closed candles for " + market.symbol + " are stale.");
  return {
    data: {
      market,
      bars,
      signals: closeAll ? [] : indicators(bars, s),
      quote,
      fundingRate: mark ? num(mark.lastFundingRate, "Funding rate") : 0,
    },
    history,
  };
}

export async function cycle(
  client: USDMClient,
  state: State,
  markets: Market[],
  file: string,
  preview = false,
  closeAll = false,
  stopped: () => boolean = () => false,
): Promise<void> {
  if (state.pending) {
    if (preview)
      throw new Error("Recover the pending order first with status --recover.");
    await settle(client, state, file);
  }
  if (state.mode === "live") await checkAccount(client, state);
  const rows: Awaited<ReturnType<typeof readMarket>>[] = [];
  for (const m of markets)
    rows.push(await readMarket(client, state, m, closeAll));
  for (const row of rows) {
    const symbol = row.data.market.symbol;
    state.prices[symbol] = row.data.quote.mid;
    applyFunding(state, symbol, row.history, Date.now());
  }
  if (!preview) save(file, state);
  const execute: Executor = async (intent, reference) => {
    if (preview) {
      console.log(
        JSON.stringify({
          preview: true,
          reason: intent.reason,
          order: intent.request,
          ...(intent.closing ? {} : { stop: intent.stop, take: intent.take }),
        }),
      );
      // Update only this preview copy so later symbols respect shared limits.
      await simulate(state, intent, reference);
    } else if (state.mode === "live") {
      await sendOrder(client, state, file, intent);
    } else {
      await simulate(state, intent, reference);
      console.log(
        JSON.stringify({
          simulated: true,
          symbol: intent.request.symbol,
          side: intent.request.side,
          quantity: intent.request.quantity,
          reason: intent.reason,
        }),
      );
      save(file, state);
    }
  };
  for (const row of rows) {
    if (stopped()) break;
    await processMarket(state, row.data, row.data.bars.length - 1, execute, {
      closeAll,
      stopped,
    });
    if (!preview) save(file, state);
  }
  if (state.halted && !closeAll)
    console.log("Session halted. No new positions will be opened.");
}

function isState(v: unknown): v is State {
  if (
    !isObject(v) ||
    v.version !== 1 ||
    v.kind !== "binance-futures" ||
    (v.mode !== "paper" && v.mode !== "live") ||
    !isEnvironment(v.environment) ||
    typeof v.account !== "string" ||
    !isObject(v.settings) ||
    !Array.isArray(v.settings.symbols) ||
    !v.settings.symbols.every((x: unknown) => typeof x === "string") ||
    !isInterval(v.settings.interval) ||
    (v.settings.rule !== "trend" && v.settings.rule !== "breakout") ||
    !["both", "long", "short"].includes(String(v.settings.direction)) ||
    !isObject(v.positions) ||
    !isObject(v.prices) ||
    !isObject(v.lastCandle) ||
    typeof v.halted !== "boolean" ||
    !(v.hedge === undefined || typeof v.hedge === "boolean") ||
    !(v.pending === null || isObject(v.pending))
  )
    return false;
  const s = v.settings;
  return (
    ["realised", "costs", "funding", "orders"].every(
      (k) => typeof v[k] === "number" && Number.isFinite(v[k]),
    ) &&
    [
      "fast",
      "slow",
      "atrPeriod",
      "stopAtr",
      "reward",
      "risk",
      "order",
      "capital",
      "maxExposure",
      "maxPositions",
      "maxLoss",
      "maxFunding",
      "slippage",
      "costBps",
    ].every((k) => typeof s[k] === "number" && Number.isFinite(s[k]))
  );
}

function printState(state: State): void {
  console.log(
    JSON.stringify(
      {
        mode: state.mode,
        environment: state.environment,
        positionMode:
          state.mode === "paper"
            ? "simulated"
            : state.hedge === undefined
              ? "unknown"
              : state.hedge
                ? "hedge"
                : "one-way",
        positions: state.positions,
        realised: state.realised,
        estimatedTradingCosts: state.costs,
        estimatedFunding: state.funding,
        orders: state.orders,
        sessionValue: equity(state),
        pending: state.pending?.request.newClientOrderId ?? null,
        halted: state.halted,
      },
      null,
      2,
    ),
  );
}

const ranges = {
  fast: [12, 2, 100, true],
  slow: [26, 3, 200, true],
  "atr-period": [14, 2, 100, true],
  "stop-atr": [2, 0.1, 10, false],
  reward: [2, 0.1, 10, false],
  risk: [5, 0.01, 1_000_000, false],
  order: [250, 5, 1_000_000, false],
  capital: [1000, 10, 100_000_000, false],
  "max-exposure": [1, 0.1, 5, false],
  "max-positions": [2, 1, 10, true],
  "max-loss": [30, 0.01, 100_000_000, false],
  "max-funding": [5, 0, 1000, false],
  slippage: [0.1, 0.01, 5, false],
  "cost-bps": [5, 0, 100, false],
} as const;

export async function main(args = process.argv.slice(2)): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {
      ...Object.fromEntries(
        Object.keys(ranges).map((k) => [k, { type: "string" as const }]),
      ),
      symbols: { type: "string" },
      interval: { type: "string" },
      rule: { type: "string" },
      direction: { type: "string" },
      env: { type: "string" },
      candles: { type: "string" },
      state: { type: "string" },
      out: { type: "string" },
      minutes: { type: "string" },
      poll: { type: "string" },
      once: { type: "boolean" },
      execute: { type: "boolean" },
      recover: { type: "boolean" },
    },
  });
  const parsed = new Map<string, unknown>(Object.entries(values));
  const str = (name: string): string | undefined => {
    const value = parsed.get(name);
    return typeof value === "string" ? value : undefined;
  };
  const flag = (name: string) => parsed.get(name) === true;
  const command = positionals[0] ?? "scan";
  if (
    positionals.length > 1 ||
    !["scan", "backtest", "paper", "trade", "status", "close"].includes(command)
  )
    throw new Error("Choose scan, backtest, paper, trade, status or close.");
  const env = str("env");
  if (env !== undefined && !isEnvironment(env))
    throw new Error("--env must be production, demo or testnet.");
  const environment: Environment = isEnvironment(env) ? env : "production";
  const interval = str("interval") ?? "1h";
  if (!isInterval(interval))
    throw new Error("--interval must be 1m, 5m, 15m, 1h, 4h or 1d.");
  const rule = str("rule");
  if (rule !== undefined && rule !== "trend" && rule !== "breakout")
    throw new Error("--rule must be trend or breakout.");
  const direction = str("direction") ?? "both";
  if (direction !== "both" && direction !== "long" && direction !== "short")
    throw new Error("--direction must be both, long or short.");
  const symbols = (str("symbols") ?? "BTCUSDT,ETHUSDT,SOLUSDT")
    .split(",")
    .map((s) => s.trim().toUpperCase());
  if (
    symbols.length < 1 ||
    symbols.length > 10 ||
    new Set(symbols).size !== symbols.length ||
    symbols.some((s) => !/^[A-Z0-9]+USDT$/.test(s))
  )
    throw new Error(
      "Use --symbols with 1 to 10 different USDT perpetual symbols.",
    );
  const opt = (name: keyof typeof ranges): number => {
    const [fallback, min, max, integer] = ranges[name];
    return bounded(str(name), fallback, name, min, max, integer);
  };
  const settings: Settings = {
    symbols,
    interval,
    rule: rule === "breakout" ? "breakout" : "trend",
    direction,
    fast: opt("fast"),
    slow: opt("slow"),
    atrPeriod: opt("atr-period"),
    stopAtr: opt("stop-atr"),
    reward: opt("reward"),
    risk: opt("risk"),
    order: opt("order"),
    capital: opt("capital"),
    maxExposure: opt("max-exposure"),
    maxPositions: opt("max-positions"),
    maxLoss: opt("max-loss"),
    maxFunding: opt("max-funding"),
    slippage: opt("slippage"),
    costBps: opt("cost-bps"),
  };
  if (settings.fast >= settings.slow)
    throw new Error("--fast must be smaller than --slow.");
  const minutes = bounded(str("minutes"), 60, "minutes", 0.01, 10_080);
  const poll = bounded(str("poll"), 30, "poll", 5, 3600);
  const count = bounded(str("candles"), 1000, "candles", 20, 5000, true);
  const network = (e: Environment) => ({
    demoTrading: e === "demo",
    testnet: e === "testnet",
  });

  if (command === "scan" || command === "backtest") {
    const client = new USDMClient(network(environment), { timeout: 10_000 });
    const markets = await loadMarkets(client, symbols);
    const data = new Map<string, Bar[]>();
    const funding = new Map<string, FundingRateHistory[]>();
    for (const symbol of symbols) {
      const bars = await loadBars(
        client,
        symbol,
        settings,
        command === "scan" ? warmup(settings) + 100 : count,
      );
      data.set(symbol, bars);
      const first = bars[0]!;
      const last = bars.at(-1)!;
      funding.set(
        symbol,
        await loadFunding(
          client,
          symbol,
          command === "scan" ? Date.now() - 3 * 86_400_000 : first.time,
          command === "scan" ? Date.now() : last.time + intervals[interval] - 1,
        ),
      );
    }
    if (command === "scan") {
      const rows: {
        symbol: string;
        close: number;
        fastEMA: number;
        slowEMA: number;
        ATR: number;
        markPrice: MarkPrice["markPrice"];
        fundingRate: MarkPrice["lastFundingRate"];
        signal: string;
      }[] = [];
      for (const market of markets) {
        const bars = data.get(market.symbol)!;
        const current = indicators(bars, settings).at(-1)!;
        const mark = await client.getMarkPrice({ symbol: market.symbol });
        if (Array.isArray(mark))
          throw new Error("Unexpected mark price response.");
        rows.push({
          symbol: market.symbol,
          close: bars.at(-1)!.close,
          fastEMA: Number(current.fast.toFixed(6)),
          slowEMA: Number(current.slow.toFixed(6)),
          ATR: Number(current.atr.toFixed(6)),
          markPrice: mark.markPrice,
          fundingRate: mark.lastFundingRate,
          signal:
            current.signal === 1
              ? "long"
              : current.signal === -1
                ? "short"
                : "none",
        });
      }
      console.table(rows);
      return;
    }
    const selected: Settings["rule"][] =
      settings.rule === "breakout" || rule === "trend"
        ? [settings.rule]
        : ["trend", "breakout"];
    const results: Awaited<ReturnType<typeof backtest>>[] = [];
    for (const selectedRule of selected)
      results.push(
        await backtest(
          markets,
          data,
          funding,
          { ...settings, rule: selectedRule },
          environment,
        ),
      );
    console.table(results);
    const out = str("out");
    if (out) save(out, { settings, environment, results });
    return;
  }

  const mode = command === "paper" ? "paper" : "live";
  const file =
    str("state") ?? "binance-futures-" + mode + "-" + environment + ".json";
  const preview =
    (command === "trade" || command === "close") && !flag("execute");
  const readonly = preview || (command === "status" && !flag("recover"));

  const run = async (): Promise<void> => {
    let state: State;
    const executing =
      flag("execute") && (command === "trade" || command === "close");
    if (executing && env === undefined)
      throw new Error(
        "Add --env production, --env demo or --env testnet to send orders.",
      );
    if (existsSync(file)) {
      const loaded: unknown = JSON.parse(readFileSync(file, "utf8"));
      if (!isState(loaded))
        throw new Error("Invalid Binance Futures session file: " + file);
      state = loaded;
      if ((command === "paper" || command === "trade") && state.mode !== mode)
        throw new Error("The session file belongs to a different mode.");
      if (env !== undefined && env !== state.environment)
        throw new Error(
          "The selected environment differs from the saved session.",
        );
      if (
        [
          ...Object.keys(ranges),
          "symbols",
          "interval",
          "rule",
          "direction",
        ].some((k) => parsed.has(k))
      )
        throw new Error(
          "A resumed session uses its saved settings. Omit configuration options or use a new --state file.",
        );
    } else {
      if (command === "status" || command === "close")
        throw new Error("Session file not found: " + file);
      state = newState(settings, mode, environment);
    }
    let client: USDMClient;
    if (state.mode === "live") {
      const api_key = required("BINANCE_API_KEY");
      const api_secret = required("BINANCE_API_SECRET");
      const fingerprint = createHash("sha256").update(api_key).digest("hex");
      if (state.account && state.account !== fingerprint)
        throw new Error(
          "BINANCE_API_KEY differs from the key used to create this session.",
        );
      state.account = fingerprint;
      client = new USDMClient(
        { ...network(state.environment), api_key, api_secret },
        { timeout: 10_000 },
      );
    } else
      client = new USDMClient(network(state.environment), { timeout: 10_000 });

    if (command === "status") {
      if (flag("recover")) {
        if (state.mode !== "live")
          throw new Error("--recover is for live sessions.");
        await settle(client, state, file);
      }
      printState(state);
      return;
    }
    const markets = await loadMarkets(client, state.settings.symbols);
    if (preview) {
      await cycle(client, state, markets, file, true, command === "close");
      console.log("Preview complete. No orders were sent.");
      return;
    }
    if (command === "close") {
      state.halted = true;
      save(file, state);
      await cycle(client, state, markets, file, false, true);
      printState(state);
      return;
    }
    save(file, state);
    const controller = new AbortController();
    let wake: (() => void) | undefined;
    let notified = false;
    const stop = () => {
      controller.abort();
      wake?.();
    };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
    const timer = setTimeout(stop, minutes * 60_000);
    const stream = flag("once")
      ? undefined
      : new WebsocketClient(network(state.environment));
    try {
      if (stream) {
        stream.on("message", (message: unknown) => {
          if (
            !isObject(message) ||
            message.e !== "kline" ||
            !isObject(message.k)
          )
            return;
          if (
            message.k["x"] === true &&
            typeof message["s"] === "string" &&
            state.settings.symbols.includes(message["s"]) &&
            message.k["i"] === state.settings.interval
          ) {
            notified = true;
            wake?.();
          }
        });
        stream.on("exception", (event: unknown) =>
          console.error("WebSocket error:", event),
        );
        for (const symbol of state.settings.symbols)
          await stream.subscribeKlines(symbol, state.settings.interval, "usdm");
      }
      while (!controller.signal.aborted) {
        notified = false;
        await cycle(
          client,
          state,
          markets,
          file,
          false,
          false,
          () => controller.signal.aborted,
        );
        if (
          flag("once") ||
          (state.halted && Object.keys(state.positions).length === 0)
        )
          break;
        await new Promise<void>((done) => {
          if (notified || controller.signal.aborted) {
            done();
            return;
          }
          const wait = setTimeout(() => {
            wake = undefined;
            done();
          }, poll * 1000);
          wake = () => {
            clearTimeout(wait);
            wake = undefined;
            done();
          };
        });
      }
    } finally {
      clearTimeout(timer);
      stream?.closeAll();
      process.removeListener("SIGINT", stop);
      process.removeListener("SIGTERM", stop);
      printState(state);
    }
  };

  if (readonly) {
    await run();
    return;
  }
  const lock = file + ".lock";
  let fd: number;
  try {
    fd = openSync(lock, "wx", 0o600);
  } catch (error) {
    throw new Error("Cannot create " + lock + ": " + errorText(error));
  }
  try {
    writeFileSync(fd, String(process.pid));
    await run();
  } finally {
    closeSync(fd);
    unlinkSync(lock);
  }
}

if (
  /^binance-futures-trading-bot\.(ts|mts|js|mjs)$/.test(
    (process.argv[1] ?? "").split(/[\\/]/).pop() ?? "",
  )
) {
  main().catch((error: unknown) => {
    console.error(errorText(error));
    process.exitCode = 1;
  });
}
