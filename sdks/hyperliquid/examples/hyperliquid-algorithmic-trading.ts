import { randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  RestClient,
  WebsocketClient,
  type Candle,
  type OrderBookResponse,
  type SubmitLimitOrderRequest,
} from "@siebly/hyperliquid-api";

const intervals = {
  "1m": 60_000,
  "5m": 300_000,
  "15m": 900_000,
  "1h": 3_600_000,
  "4h": 14_400_000,
  "1d": 86_400_000,
} as const;
type Interval = keyof typeof intervals;
const rules = ["rsi", "bollinger", "breakout"] as const;
type Rule = (typeof rules)[number];

export interface Settings {
  coins: string[];
  rule: Rule;
  interval: Interval;
  period: number;
  order: number;
  capital: number;
  maxPositions: number;
  stop: number;
  take: number;
  maxLoss: number;
  slippage: number;
  costBps: number;
  longOnly: boolean;
}
interface Market {
  coin: string;
  szDecimals: number;
}
interface Position {
  size: number;
  entry: number;
}
interface Fill {
  quantity: number;
  value: number;
  cost: number;
}
interface Execution {
  cloid: string;
  time: number;
  coin: string;
  request: SubmitLimitOrderRequest;
  reason: string;
  status: "pending" | "done";
  quantity: number;
  value: number;
  cost: number;
  note?: string;
}
export interface State {
  version: 1;
  mode: "paper" | "live";
  testnet: boolean;
  account: string;
  settings: Settings;
  positions: Record<string, Position>;
  lastCandle: Record<string, number>;
  prices: Record<string, number>;
  realised: number;
  costs: number;
  executions: Execution[];
  halted: boolean;
}

function isObject(v: unknown): v is Record<string, unknown> {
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
function bounded(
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
  }
  return n;
}
function decimal(n: number, digits: number): string {
  const s = n.toFixed(digits);
  return s.includes(".") ? s.replace(/0+$/, "").replace(/\.$/, "") : s;
}
function sizeDown(n: number, digits: number): string {
  const f = 10 ** digits;
  return decimal(Math.max(0, Math.floor(n * f + 1e-8)) / f, digits);
}
export function formatPrice(
  price: number,
  szDecimals: number,
  side: "buy" | "sell",
): string {
  if (!Number.isFinite(price) || price <= 0) throw new Error("Invalid price.");
  if (price >= 100_000) {
    return decimal(side === "buy" ? Math.floor(price) : Math.ceil(price), 0);
  }
  const digits = Math.max(
    0,
    Math.min(6 - szDecimals, 4 - Math.floor(Math.log10(price))),
  );
  const f = 10 ** digits;
  const scaled = Number((price * f).toFixed(6));
  return decimal(
    (side === "buy" ? Math.floor(scaled) : Math.ceil(scaled)) / f,
    digits,
  );
}
function save(file: string, value: unknown): void {
  const tmp = file + "." + process.pid + ".tmp";
  writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, file);
}
function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error("Set " + name + ".");
  return v;
}
function isInterval(v: string): v is Interval {
  return Object.hasOwn(intervals, v);
}
function isRule(v: string): v is Rule {
  return rules.some((r) => r === v);
}

// #region signals
export interface Evaluation {
  entry: -1 | 0 | 1;
  exitLong: boolean;
  exitShort: boolean;
  close: number;
  rsi: number;
  lower: number;
  middle: number;
  upper: number;
}

function rsiAt(candles: Candle[], end: number, period: number): number {
  const start = Math.max(1, end - period * 4 + 1);
  let gain = 0;
  let loss = 0;
  let count = 0;
  for (let i = start; i <= end; i++) {
    const change = Number(candles[i]!.c) - Number(candles[i - 1]!.c);
    const g = Math.max(change, 0);
    const l = Math.max(-change, 0);
    count++;
    if (count <= period) {
      gain += g / period;
      loss += l / period;
    } else {
      gain = (gain * (period - 1) + g) / period;
      loss = (loss * (period - 1) + l) / period;
    }
  }
  if (gain === 0 && loss === 0) return 50;
  if (loss === 0) return 100;
  return 100 - 100 / (1 + gain / loss);
}

export function evaluate(
  candles: Candle[],
  end: number,
  s: Settings,
  rule: Rule = s.rule,
): Evaluation {
  const p = s.period;
  if (end < p * 4)
    throw new Error("Not enough closed candles for the selected period.");
  const close = Number(candles[end]!.c);
  const rsi = rsiAt(candles, end, p);
  const previousRsi = rsiAt(candles, end - 1, p);
  const window = candles.slice(end - p + 1, end + 1);
  const middle = window.reduce((sum, c) => sum + Number(c.c), 0) / p;
  const deviation = Math.sqrt(
    window.reduce((sum, c) => sum + (Number(c.c) - middle) ** 2, 0) / p,
  );
  let lower = middle - 2 * deviation;
  let upper = middle + 2 * deviation;
  let entry: -1 | 0 | 1 = 0;
  let exitLong = false;
  let exitShort = false;
  if (rule === "rsi") {
    if (previousRsi < 30 && rsi >= 30) entry = 1;
    if (previousRsi > 70 && rsi <= 70) entry = -1;
    exitLong = rsi >= 50;
    exitShort = rsi <= 50;
  } else if (rule === "bollinger") {
    if (close < lower) entry = 1;
    if (close > upper) entry = -1;
    exitLong = close >= middle;
    exitShort = close <= middle;
  } else {
    const previous = candles.slice(end - p, end);
    upper = Math.max(...previous.map((c) => Number(c.h)));
    lower = Math.min(...previous.map((c) => Number(c.l)));
    if (close > upper) entry = 1;
    if (close < lower) entry = -1;
    exitLong = close < middle;
    exitShort = close > middle;
  }
  if (s.longOnly && entry === -1) entry = 0;
  return { entry, exitLong, exitShort, close, rsi, lower, middle, upper };
}
// #endregion

// #region data
export async function loadMarkets(
  client: Pick<RestClient, "getPerpMetadata">,
  coins: string[],
): Promise<Market[]> {
  const meta = await client.getPerpMetadata();
  return coins.map((coin) => {
    const asset = meta.universe.find((a) => a.name === coin);
    if (!asset || asset.isDelisted)
      throw new Error(
        coin + " is not an active default perpetual market on this network.",
      );
    return { coin, szDecimals: asset.szDecimals };
  });
}

export async function loadCandles(
  client: Pick<RestClient, "getCandles">,
  coin: string,
  s: Settings,
  count: number,
  now = Date.now(),
): Promise<Candle[]> {
  const ms = intervals[s.interval];
  const current = Math.floor(now / ms) * ms;
  const wanted = Math.min(count, 5000);
  const raw = await client.getCandles({
    coin,
    interval: s.interval,
    startTime: current - wanted * ms,
    endTime: current - 1,
  });
  const sorted = [
    ...new Map(raw.filter((c) => c.T < now).map((c) => [c.t, c])).values(),
  ].sort((a, b) => a.t - b.t);
  for (let i = 0; i < sorted.length; i++) {
    const c = sorted[i]!;
    for (const v of [c.o, c.h, c.l, c.c]) {
      if (number(v, "Candle price") <= 0)
        throw new Error("Invalid candle price for " + coin + ".");
    }
    if (i > 0 && c.t - sorted[i - 1]!.t !== ms) {
      // Retain the continuous history after a gap.
      sorted.splice(0, i);
      i = 0;
    }
  }
  if (sorted.length <= s.period * 4)
    throw new Error("Not enough continuous closed candles for " + coin + ".");
  return sorted;
}

function quote(book: OrderBookResponse): {
  bid: number;
  ask: number;
  mid: number;
} {
  const bidLevel = book.levels[0][0];
  const askLevel = book.levels[1][0];
  if (!bidLevel || !askLevel)
    throw new Error("Empty order book for " + book.coin + ".");
  const bid = number(bidLevel.px, "Bid");
  const ask = number(askLevel.px, "Ask");
  if (bid <= 0 || ask < bid)
    throw new Error("Invalid order book for " + book.coin + ".");
  if (Date.now() - book.time > 60_000)
    throw new Error("Stale order book for " + book.coin + ".");
  return { bid, ask, mid: (bid + ask) / 2 };
}
// #endregion

interface Book {
  positions: Record<string, Position>;
  prices: Record<string, number>;
  realised: number;
  costs: number;
}

function applyFill(
  b: Book,
  coin: string,
  side: "buy" | "sell",
  fill: Fill,
): void {
  if (fill.quantity === 0) return;
  const price = fill.value / fill.quantity;
  const signed = side === "buy" ? fill.quantity : -fill.quantity;
  const old = b.positions[coin];
  if (!old) {
    b.positions[coin] = { size: signed, entry: price };
  } else if (Math.sign(old.size) === Math.sign(signed)) {
    const size = old.size + signed;
    b.positions[coin] = {
      size,
      entry: (old.entry * Math.abs(old.size) + fill.value) / Math.abs(size),
    };
  } else {
    if (fill.quantity > Math.abs(old.size) + 1e-8)
      throw new Error("Closing fill exceeds the saved " + coin + " position.");
    b.realised += (price - old.entry) * fill.quantity * Math.sign(old.size);
    const remaining = old.size + signed;
    if (Math.abs(remaining) < 1e-10) delete b.positions[coin];
    else b.positions[coin] = { size: remaining, entry: old.entry };
  }
  b.costs += fill.cost;
  b.prices[coin] = price;
}

export function equity(b: Book, s: Settings): number {
  let value = s.capital + b.realised - b.costs;
  for (const [coin, p] of Object.entries(b.positions)) {
    value += ((b.prices[coin] ?? p.entry) - p.entry) * p.size;
  }
  return value;
}

function protectiveExit(
  p: Position,
  price: number,
  s: Settings,
): string | undefined {
  const change = (price / p.entry - 1) * 100 * Math.sign(p.size);
  if (change <= -s.stop) return "stop";
  if (change >= s.take) return "take";
  return undefined;
}

export function makeOrder(
  m: Market,
  side: "buy" | "sell",
  reference: number,
  size: number,
  closing: boolean,
  s: Settings,
): SubmitLimitOrderRequest | undefined {
  const raw =
    reference * (side === "buy" ? 1 + s.slippage / 100 : 1 - s.slippage / 100);
  const price = formatPrice(raw, m.szDecimals, side);
  const quantity = closing
    ? decimal(Math.abs(size), m.szDecimals)
    : sizeDown(size, m.szDecimals);
  if (Number(quantity) <= 0) return undefined;
  if (!closing && Number(quantity) * reference < 10.1) return undefined;
  return {
    symbol: m.coin,
    side,
    price,
    size: quantity,
    reduceOnly: closing,
    timeInForce: "IOC",
    clientOrderId: "0x" + randomBytes(16).toString("hex"),
  };
}

function exposure(b: Book): number {
  return Object.entries(b.positions).reduce(
    (sum, [coin, p]) => sum + Math.abs(p.size) * (b.prices[coin] ?? p.entry),
    0,
  );
}

function canEnter(b: Book, coin: string, s: Settings): boolean {
  return (
    !b.positions[coin] &&
    Object.keys(b.positions).length < s.maxPositions &&
    exposure(b) + s.order <= Math.max(0, equity(b, s))
  );
}

function exitSignal(p: Position, e: Evaluation): string | undefined {
  if (p.size > 0 && (e.exitLong || e.entry === -1)) return "signal exit";
  if (p.size < 0 && (e.exitShort || e.entry === 1)) return "signal exit";
  return undefined;
}

// #region backtest
export function backtest(
  data: Map<string, Candle[]>,
  markets: Market[],
  s: Settings,
  rule: Rule = s.rule,
) {
  const b: Book = { positions: {}, prices: {}, realised: 0, costs: 0 };
  const times = [
    ...new Set([...data.values()].flatMap((cs) => cs.map((c) => c.t))),
  ].sort((a, b) => a - b);
  const indices = new Map<string, Map<number, number>>();
  for (const [coin, cs] of data)
    indices.set(coin, new Map(cs.map((c, i) => [c.t, i])));
  const trades: {
    time: number;
    coin: string;
    side: "buy" | "sell";
    price: number;
    size: number;
    reason: string;
  }[] = [];
  let peak = s.capital;
  let drawdown = 0;

  function fill(
    coin: string,
    side: "buy" | "sell",
    size: number,
    raw: number,
    time: number,
    reason: string,
  ): void {
    const price =
      raw * (side === "buy" ? 1 + s.slippage / 100 : 1 - s.slippage / 100);
    const value = price * size;
    applyFill(b, coin, side, {
      quantity: size,
      value,
      cost: (value * s.costBps) / 10_000,
    });
    trades.push({ time, coin, side, price, size, reason });
  }
  function close(
    coin: string,
    price: number,
    time: number,
    reason: string,
  ): void {
    const p = b.positions[coin];
    if (p)
      fill(
        coin,
        p.size > 0 ? "sell" : "buy",
        Math.abs(p.size),
        price,
        time,
        reason,
      );
  }

  for (const time of times) {
    for (const m of markets) {
      const cs = data.get(m.coin)!;
      const i = indices.get(m.coin)!.get(time);
      if (i === undefined) continue;
      const c = cs[i]!;
      const open = Number(c.o);
      b.prices[m.coin] = open;
      if (i <= s.period * 4) continue;
      const e = evaluate(cs, i - 1, s, rule);
      let closed = false;
      const p = b.positions[m.coin];
      if (p) {
        const reason = protectiveExit(p, open, s) ?? exitSignal(p, e);
        if (reason) {
          close(m.coin, open, time, reason);
          closed = true;
        }
      }
      if (!closed && e.entry !== 0 && canEnter(b, m.coin, s)) {
        const size = Number(sizeDown(s.order / open, m.szDecimals));
        if (size * open >= 10.1)
          fill(m.coin, e.entry > 0 ? "buy" : "sell", size, open, time, "entry");
      }
      const active = b.positions[m.coin];
      if (active) {
        const direction = Math.sign(active.size);
        const stop = active.entry * (1 - (direction * s.stop) / 100);
        const take = active.entry * (1 + (direction * s.take) / 100);
        const stopped =
          direction > 0 ? Number(c.l) <= stop : Number(c.h) >= stop;
        const taken = direction > 0 ? Number(c.h) >= take : Number(c.l) <= take;
        if (stopped) close(m.coin, stop, time, "stop");
        else if (taken) close(m.coin, take, time, "take");
      }
      b.prices[m.coin] = Number(c.c);
    }
    const value = equity(b, s);
    peak = Math.max(peak, value);
    drawdown = Math.max(drawdown, peak > 0 ? ((peak - value) / peak) * 100 : 0);
    if (s.capital - value >= s.maxLoss) break;
  }
  for (const m of markets) {
    const last = data.get(m.coin)!.at(-1)!;
    close(
      m.coin,
      b.prices[m.coin] ?? Number(last.c),
      times.at(-1) ?? last.t,
      "end",
    );
  }
  const final = equity(b, s);
  peak = Math.max(peak, final);
  drawdown = Math.max(drawdown, peak > 0 ? ((peak - final) / peak) * 100 : 0);
  return {
    rule,
    finalValue: Number(final.toFixed(4)),
    realised: Number(b.realised.toFixed(4)),
    tradingCosts: Number(b.costs.toFixed(4)),
    orders: trades.length,
    maxDrawdownPercent: Number(drawdown.toFixed(4)),
    trades,
  };
}
// #endregion

// #region live
export type TradingClient = Pick<
  RestClient,
  | "getOrderBook"
  | "getCandles"
  | "getPerpAccountSummary"
  | "getOpenOrders"
  | "submitLimitOrder"
  | "getOrderStatus"
  | "getUserFillsByTime"
>;

export async function settle(
  client: TradingClient,
  state: State,
  file: string,
  attempts = 1,
): Promise<void> {
  for (const e of state.executions) {
    if (e.status !== "pending") continue;
    let failure: unknown;
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (attempt > 0) await delay(1000);
      try {
        const result = await client.getOrderStatus({
          user: state.account,
          oid: e.cloid,
        });
        if (result.status === "unknownOid")
          throw new Error("Order " + e.cloid + " was not found.");
        const { order, status } = result.order;
        if (status === "open" || status === "triggered")
          throw new Error("Order " + e.cloid + " is still " + status + ".");
        if (order.coin !== e.coin)
          throw new Error("Order market differs from the saved order.");
        const expected =
          number(order.origSz, "Original size") -
          number(order.sz, "Remaining size");
        const filled =
          status === "filled"
            ? number(order.origSz, "Original size")
            : expected;
        const fills =
          filled > 0
            ? await client.getUserFillsByTime({
                user: state.account,
                startTime: Math.max(0, e.time - 60_000),
              })
            : [];
        const unique = [
          ...new Map(
            fills
              .filter((f) => f.oid === order.oid && f.coin === e.coin)
              .map((f) => [f.tid, f]),
          ).values(),
        ];
        const quantity = unique.reduce(
          (sum, f) => sum + number(f.sz, "Fill size"),
          0,
        );
        if (Math.abs(quantity - filled) > 1e-8)
          throw new Error("Fills for " + e.cloid + " are incomplete.");
        const value = unique.reduce(
          (sum, f) =>
            sum + number(f.sz, "Fill size") * number(f.px, "Fill price"),
          0,
        );
        const cost = unique.reduce((sum, f) => {
          if (f.feeToken !== "USDC" && number(f.fee, "Trading cost") !== 0) {
            throw new Error("Unexpected trading cost token: " + f.feeToken);
          }
          return sum + number(f.fee, "Trading cost");
        }, 0);
        const book: Book = {
          positions: Object.fromEntries(
            Object.entries(state.positions).map(([k, p]) => [k, { ...p }]),
          ),
          prices: { ...state.prices },
          realised: state.realised,
          costs: state.costs,
        };
        applyFill(book, e.coin, e.request.side, { quantity, value, cost });
        Object.assign(state, book);
        Object.assign(e, {
          status: "done",
          quantity,
          value,
          cost,
          note: status,
        });
        save(file, state);
        console.log(
          JSON.stringify({
            coin: e.coin,
            side: e.request.side,
            filled: quantity,
            status,
            reason: e.reason,
          }),
        );
        failure = undefined;
        break;
      } catch (error) {
        failure = error;
      }
    }
    if (failure !== undefined) {
      throw new Error(
        errorText(failure) +
          " The order remains pending and will not be resent. Run status --recover.",
      );
    }
  }
}

async function checkAccount(
  client: TradingClient,
  state: State,
): Promise<void> {
  const [summary, open] = await Promise.all([
    client.getPerpAccountSummary({ user: state.account }),
    client.getOpenOrders({ user: state.account }),
  ]);
  for (const coin of state.settings.coins) {
    if (open.some((o) => o.coin === coin))
      throw new Error(
        "There is an open order in " +
          coin +
          ". Manage it before running this session.",
      );
    const actual = summary.assetPositions
      .filter((p) => p.position.coin === coin)
      .reduce((sum, p) => sum + number(p.position.szi, "Position size"), 0);
    const saved = state.positions[coin]?.size ?? 0;
    if (Math.abs(actual - saved) > 1e-8) {
      throw new Error(
        coin +
          " position on Hyperliquid is " +
          actual +
          ", but this session recorded " +
          saved +
          ".",
      );
    }
  }
}

export async function sendOrder(
  client: TradingClient,
  state: State,
  file: string,
  request: SubmitLimitOrderRequest,
  reason: string,
): Promise<void> {
  if (state.executions.some((e) => e.status === "pending"))
    throw new Error("Recover the pending order first.");
  await checkAccount(client, state);
  if (!request.clientOrderId) throw new Error("Missing client order ID.");
  const e: Execution = {
    cloid: request.clientOrderId,
    time: Date.now(),
    coin: String(request.symbol),
    request,
    reason,
    status: "pending",
    quantity: 0,
    value: 0,
    cost: 0,
  };
  state.executions.push(e);
  save(file, state);
  let response: Awaited<ReturnType<TradingClient["submitLimitOrder"]>>;
  try {
    response = await client.submitLimitOrder(request);
  } catch (error) {
    throw new Error(
      errorText(error) + " The order remains pending. Run status --recover.",
    );
  }
  const status =
    response.status === "ok"
      ? response.response.data?.statuses?.[0]
      : undefined;
  const rejection =
    response.status !== "ok"
      ? response.response
      : status && "error" in status
        ? status.error
        : undefined;
  if (rejection !== undefined) {
    e.status = "done";
    e.note = "Rejected: " + String(rejection);
    save(file, state);
    throw new Error(
      "Hyperliquid rejected the " + e.coin + " order: " + String(rejection),
    );
  }
  await settle(client, state, file, 4);
}
// #endregion

async function transact(
  client: TradingClient,
  state: State,
  file: string,
  request: SubmitLimitOrderRequest,
  fillPrice: number,
  reason: string,
  preview = false,
): Promise<void> {
  if (preview) {
    console.log(
      JSON.stringify({
        preview: true,
        reason,
        order: { ...request, clientOrderId: undefined },
      }),
    );
    return;
  }
  if (state.mode === "live") {
    await sendOrder(client, state, file, request, reason);
    return;
  }
  const quantity = Number(request.size);
  const value = quantity * fillPrice;
  const cost = (value * state.settings.costBps) / 10_000;
  applyFill(state, String(request.symbol), request.side, {
    quantity,
    value,
    cost,
  });
  state.executions.push({
    cloid: request.clientOrderId!,
    time: Date.now(),
    coin: String(request.symbol),
    request,
    reason,
    status: "done",
    quantity,
    value,
    cost,
    note: "simulated",
  });
  save(file, state);
  console.log(
    JSON.stringify({
      simulated: true,
      coin: request.symbol,
      side: request.side,
      size: quantity,
      price: fillPrice,
      reason,
    }),
  );
}

export async function cycle(
  client: TradingClient,
  state: State,
  markets: Market[],
  file: string,
  preview = false,
  closeAll = false,
  stopped: () => boolean = () => false,
): Promise<void> {
  const s = state.settings;
  if (!preview) await settle(client, state, file);
  if (state.mode === "live") await checkAccount(client, state);

  // Read every market before changing any position.
  const snapshots = [];
  for (const m of markets) {
    const book = await client.getOrderBook({ coin: m.coin });
    const q = quote(book);
    const candles = closeAll
      ? []
      : await loadCandles(client, m.coin, s, s.period * 4 + 10);
    state.prices[m.coin] = q.mid;
    snapshots.push({ m, q, candles });
  }
  const priceLoss = s.capital - equity(state, s);
  if (priceLoss >= s.maxLoss) state.halted = true;

  for (const { m, q, candles } of snapshots) {
    if (stopped()) break;
    const coin = m.coin;
    const latest = candles.at(-1);
    const fresh =
      latest !== undefined && latest.t > (state.lastCandle[coin] ?? -1);
    const e = latest ? evaluate(candles, candles.length - 1, s) : undefined;
    const p = state.positions[coin];
    let closed = false;
    if (p) {
      const exitPrice = p.size > 0 ? q.bid : q.ask;
      const reason = closeAll
        ? "close all"
        : state.halted
          ? "session loss limit"
          : protectiveExit(p, exitPrice, s) ??
            (state.executions.findLast((x) => x.coin === coin)?.request.reduceOnly
              ? "remaining exit"
              : undefined) ??
            (fresh && e ? exitSignal(p, e) : undefined);
      if (reason) {
        const side = p.size > 0 ? "sell" : "buy";
        const request = makeOrder(
          m,
          side,
          exitPrice,
          Math.abs(p.size),
          true,
          s,
        );
        if (request)
          await transact(
            client,
            state,
            file,
            request,
            exitPrice,
            reason,
            preview,
          );
        closed = true;
      }
    }
    if (
      !closed &&
      !closeAll &&
      !state.halted &&
      !state.positions[coin] &&
      fresh &&
      e &&
      e.entry !== 0
    ) {
      const stale =
        latest !== undefined &&
        Date.now() - latest.T > 2 * intervals[s.interval];
      if (stale) throw new Error("Closed candles for " + coin + " are stale.");
      if (canEnter(state, coin, s)) {
        const side = e.entry > 0 ? "buy" : "sell";
        const fillPrice = side === "buy" ? q.ask : q.bid;
        const request = makeOrder(
          m,
          side,
          fillPrice,
          s.order / (fillPrice * (1 + s.slippage / 100)),
          false,
          s,
        );
        if (request)
          await transact(
            client,
            state,
            file,
            request,
            fillPrice,
            s.rule + " entry",
            preview,
          );
        else
          console.log(
            "Skipped " +
              coin +
              ": order is below the minimum value after rounding.",
          );
      }
    }
    if (!preview && latest) {
      state.lastCandle[coin] = latest.t;
      save(file, state);
    }
  }
  if (!preview) save(file, state);
  if (state.halted && !closeAll)
    console.log("Session loss limit reached. No new positions will be opened.");
}

function isState(v: unknown): v is State {
  if (
    !isObject(v) ||
    v.version !== 1 ||
    (v.mode !== "paper" && v.mode !== "live") ||
    typeof v.testnet !== "boolean" ||
    typeof v.account !== "string" ||
    !isObject(v.settings) ||
    !Array.isArray(v.settings.coins) ||
    !isObject(v.positions) ||
    !isObject(v.lastCandle) ||
    !isObject(v.prices) ||
    !Array.isArray(v.executions) ||
    typeof v.realised !== "number" ||
    typeof v.costs !== "number" ||
    typeof v.halted !== "boolean"
  )
    return false;
  const s = v.settings;
  if (
    typeof s.interval !== "string" ||
    !isInterval(s.interval) ||
    typeof s.rule !== "string" ||
    !isRule(s.rule)
  )
    return false;
  return [
    "period",
    "order",
    "capital",
    "maxPositions",
    "stop",
    "take",
    "maxLoss",
    "slippage",
    "costBps",
  ].every((key) => typeof s[key] === "number" && Number.isFinite(s[key]));
}
function load(file: string): State {
  const v: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (!isState(v)) throw new Error("Invalid session file: " + file);
  return v;
}

function printState(state: State): void {
  console.log(
    JSON.stringify(
      {
        mode: state.mode,
        network: state.testnet ? "Testnet" : "Mainnet",
        rule: state.settings.rule,
        positions: state.positions,
        realised: state.realised,
        tradingCosts: state.costs,
        sessionValue: equity(state, state.settings),
        pending: state.executions
          .filter((e) => e.status === "pending")
          .map((e) => e.cloid),
        halted: state.halted,
      },
      null,
      2,
    ),
  );
}

export async function main(args = process.argv.slice(2)): Promise<void> {
  const { values: v, positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {
      coins: { type: "string" },
      rule: { type: "string" },
      interval: { type: "string" },
      period: { type: "string" },
      order: { type: "string" },
      capital: { type: "string" },
      "max-positions": { type: "string" },
      stop: { type: "string" },
      take: { type: "string" },
      "max-loss": { type: "string" },
      slippage: { type: "string" },
      "cost-bps": { type: "string" },
      "long-only": { type: "boolean" },
      candles: { type: "string" },
      state: { type: "string" },
      out: { type: "string" },
      minutes: { type: "string" },
      poll: { type: "string" },
      once: { type: "boolean" },
      testnet: { type: "boolean" },
      mainnet: { type: "boolean" },
      execute: { type: "boolean" },
      recover: { type: "boolean" },
    },
  });
  const command = positionals[0] ?? "scan";
  if (
    positionals.length > 1 ||
    !["scan", "backtest", "paper", "trade", "status", "close"].includes(command)
  ) {
    throw new Error("Choose scan, backtest, paper, trade, status or close.");
  }
  if (v.testnet && v.mainnet)
    throw new Error("Choose either --testnet or --mainnet.");
  const minutes = bounded(v.minutes, 60, "minutes", 0.01, 10_080);
  const poll = bounded(v.poll, 30, "poll", 5, 3600);
  const count = bounded(v.candles, 720, "candles", 20, 5000, true);
  const rule = v.rule ?? "bollinger";
  const interval = v.interval ?? "1h";
  if (!isRule(rule))
    throw new Error("--rule must be rsi, bollinger or breakout.");
  if (!isInterval(interval))
    throw new Error("--interval must be 1m, 5m, 15m, 1h, 4h or 1d.");
  const coins = (v.coins ?? "BTC,ETH,SOL").split(",").map((c) => c.trim());
  if (
    coins.length < 1 ||
    coins.length > 10 ||
    new Set(coins).size !== coins.length ||
    coins.some((c) => !/^[A-Za-z0-9]+$/.test(c))
  ) {
    throw new Error(
      "Use --coins with 1 to 10 different default perpetual market names.",
    );
  }
  const settings: Settings = {
    coins,
    rule,
    interval,
    period: bounded(v.period, 14, "period", 3, 100, true),
    order: bounded(v.order, 50, "order", 11, 1_000_000),
    capital: bounded(v.capital, 1000, "capital", 11, 100_000_000),
    maxPositions: bounded(v["max-positions"], 3, "max-positions", 1, 10, true),
    stop: bounded(v.stop, 2, "stop", 0.1, 50),
    take: bounded(v.take, 4, "take", 0.1, 100),
    maxLoss: bounded(v["max-loss"], 100, "max-loss", 1, 100_000_000),
    slippage: bounded(v.slippage, 0.2, "slippage", 0, 5),
    costBps: bounded(v["cost-bps"], 0, "cost-bps", 0, 200),
    longOnly: v["long-only"] ?? false,
  };

  if (command === "scan" || command === "backtest") {
    const client = new RestClient({ testnet: v.testnet ?? false });
    const markets = await loadMarkets(client, coins);
    const data = new Map<string, Candle[]>();
    if (command === "backtest" && count <= settings.period * 4 + 1) {
      throw new Error(
        "--candles must exceed four times --period by at least two candles.",
      );
    }
    for (const m of markets) {
      data.set(
        m.coin,
        await loadCandles(
          client,
          m.coin,
          settings,
          command === "backtest" ? count : settings.period * 4 + 10,
        ),
      );
    }
    if (command === "scan") {
      const rows = [];
      for (const m of markets) {
        const cs = data.get(m.coin)!;
        for (const r of v.rule ? [rule] : rules) {
          const e = evaluate(cs, cs.length - 1, settings, r);
          rows.push({
            coin: m.coin,
            rule: r,
            closedAt: new Date(cs.at(-1)!.T).toISOString(),
            close: e.close,
            rsi: Number(e.rsi.toFixed(2)),
            lower: Number(e.lower.toPrecision(6)),
            middle: Number(e.middle.toPrecision(6)),
            upper: Number(e.upper.toPrecision(6)),
            signal: e.entry === 1 ? "long" : e.entry === -1 ? "short" : "none",
          });
        }
      }
      console.table(rows);
      return;
    }
    const results = (v.rule ? [rule] : rules).map((r) =>
      backtest(data, markets, settings, r),
    );
    console.table(
      results.map(({ trades, ...summary }) => ({
        ...summary,
        orders: trades.length,
      })),
    );
    if (v.out) save(v.out, { settings, testnet: v.testnet ?? false, results });
    return;
  }

  const mode = command === "paper" ? "paper" : "live";
  const file =
    v.state ??
    (command === "paper"
      ? "hyperliquid-algorithmic-paper.json"
      : "hyperliquid-algorithmic-live.json");
  const preview = (command === "trade" || command === "close") && !v.execute;
  const exists = existsSync(file);

  const run = async (): Promise<void> => {
    let state: State;
    if (existsSync(file)) {
      state = load(file);
      if ((command === "paper" || command === "trade") && state.mode !== mode) {
        throw new Error("The session file belongs to a different mode.");
      }
      if ((v.testnet && !state.testnet) || (v.mainnet && state.testnet)) {
        throw new Error("The selected network differs from the saved session.");
      }
      const settingNames = [
        "coins",
        "rule",
        "interval",
        "period",
        "order",
        "capital",
        "max-positions",
        "stop",
        "take",
        "max-loss",
        "slippage",
        "cost-bps",
        "long-only",
      ];
      if (settingNames.some((name) => Object.hasOwn(v, name))) {
        throw new Error(
          "A resumed session uses its saved settings. Omit configuration options or use a new --state file.",
        );
      }
      if (
        state.mode === "live" &&
        process.env.HYPERLIQUID_ACCOUNT_ADDRESS &&
        process.env.HYPERLIQUID_ACCOUNT_ADDRESS.toLowerCase() !== state.account
      ) {
        throw new Error(
          "HYPERLIQUID_ACCOUNT_ADDRESS differs from the saved session.",
        );
      }
    } else {
      if (command === "status" || command === "close")
        throw new Error("Session file not found: " + file);
      const account =
        mode === "live"
          ? required("HYPERLIQUID_ACCOUNT_ADDRESS").toLowerCase()
          : "";
      if (mode === "live" && !/^0x[0-9a-f]{40}$/.test(account))
        throw new Error("Invalid HYPERLIQUID_ACCOUNT_ADDRESS.");
      state = {
        version: 1,
        mode,
        testnet: v.testnet ?? false,
        account,
        settings,
        positions: {},
        lastCandle: {},
        prices: {},
        realised: 0,
        costs: 0,
        executions: [],
        halted: false,
      };
    }
    let client: RestClient;
    if (state.mode === "live" && !preview && command !== "status") {
      if (!v.testnet && !v.mainnet)
        throw new Error("Add --testnet or --mainnet to send orders.");
      client = new RestClient({
        testnet: state.testnet,
        accountAddress: state.account,
        privateKey: required("HYPERLIQUID_API_WALLET_KEY"),
      });
    } else {
      client = new RestClient({
        testnet: state.testnet,
        ...(state.account ? { accountAddress: state.account } : {}),
      });
    }
    if (command === "status") {
      if (v.recover) {
        if (state.mode !== "live")
          throw new Error("--recover is for live sessions.");
        await settle(client, state, file);
      }
      printState(state);
      return;
    }
    if (state.halted && command !== "close" && !preview) {
      if (Object.keys(state.positions).length === 0) {
        printState(state);
        return;
      }
    }
    const markets = await loadMarkets(client, state.settings.coins);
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
    const stop = () => {
      controller.abort();
      wake?.();
    };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
    const timer = setTimeout(stop, minutes * 60_000);
    const stream = new WebsocketClient({ testnet: state.testnet });
    let notified = false;
    const seen = new Map<string, number>();
    stream.on("exception", (event) => console.error("WebSocket error:", event));
    stream.on("message", (event) => {
      if (event.channel !== "candle") return;
      const c = event.data;
      if (
        !state.settings.coins.includes(c.s) ||
        c.i !== state.settings.interval
      )
        return;
      const previous = seen.get(c.s);
      seen.set(c.s, c.t);
      if (previous !== undefined && c.t > previous) {
        notified = true;
        wake?.();
      }
    });
    try {
      if (!v.once) {
        await stream.subscribe(
          state.settings.coins.map((coin) => ({
            type: "candle" as const,
            coin,
            interval: state.settings.interval,
          })),
        );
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
          v.once ||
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
      stream.closeAll();
      process.removeListener("SIGINT", stop);
      process.removeListener("SIGTERM", stop);
      printState(state);
    }
  };

  if (preview || (command === "status" && !v.recover)) {
    if (!exists && (command === "status" || command === "close"))
      throw new Error("Session file not found: " + file);
    await run();
    return;
  }
  if (command === "status" && !exists)
    throw new Error("Session file not found: " + file);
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
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().catch((error: unknown) => {
    console.error(errorText(error));
    process.exitCode = 1;
  });
}
