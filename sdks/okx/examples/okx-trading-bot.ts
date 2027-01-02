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
import path from "node:path";
import { parseArgs } from "node:util";
import {
  RestClient,
  WebsocketClient,
  type APIMarket,
  type Candle,
  type CandleRequest,
  type Instrument,
  type OrderDetails,
  type OrderRequest,
} from "okx-api";

type Rule = "sma" | "rsi" | "breakout";
type Direction = -1 | 0 | 1;
type Mode = "paper" | "demo" | "live";
const intervals = {
  "1m": { bar: "1m", ms: 60_000 },
  "5m": { bar: "5m", ms: 300_000 },
  "15m": { bar: "15m", ms: 900_000 },
  "1h": { bar: "1H", ms: 3_600_000 },
  "4h": { bar: "4H", ms: 14_400_000 },
} as const;
type Interval = keyof typeof intervals;

export interface Settings {
  instruments: string[];
  interval: Interval;
  rule: Rule;
  fast: number;
  slow: number;
  rsiPeriod: number;
  value: number;
  stopPercent: number;
  takePercent: number;
  slippage: number;
  short: boolean;
  maxLoss: number;
  costBps: number;
}
export interface Bar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}
export interface Market {
  instrument: Instrument;
  swap: boolean;
  multiplier: number;
  base: string;
}
interface Quote {
  bid: number;
  ask: number;
  last: number;
}
interface Holding {
  position: number;
  entry: number;
  target: Direction;
  lastBar: number;
  stopped: Direction;
}
interface Pending {
  instId: string;
  request: OrderRequest;
  clOrdId: string;
}
interface Fill {
  instId: string;
  side: "buy" | "sell";
  size: number;
  price: number;
  cost: number;
  reason: string;
  time: number;
}
interface State {
  version: 1;
  mode: Mode;
  market: APIMarket;
  uid: string;
  settings: Settings;
  holdings: Record<string, Holding>;
  cash: number;
  costs: number;
  fills: Fill[];
  pending: Pending | null;
  halted: boolean;
}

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
function positive(v: unknown, name: string): number {
  const n = number(v, name);
  if (n <= 0) throw new Error(name + " must be positive.");
  return n;
}
function option(
  v: string | undefined,
  fallback: number,
  name: string,
  min: number,
  max: number,
  integer = false,
): number {
  const n = v === undefined ? fallback : number(v, "--" + name);
  if (n < min || n > max || (integer && !Number.isInteger(n))) {
    throw new Error(
      "--" +
        name +
        " must be from " +
        min +
        " to " +
        max +
        (integer ? " and an integer." : "."),
    );
  }
  return n;
}
function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
function print(v: unknown): void {
  console.log(JSON.stringify(v));
}
function tidy(n: number): number {
  return Number(n.toFixed(12));
}
function save(file: string, value: unknown): void {
  const tmp = file + "." + process.pid + ".tmp";
  writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, file);
}
function first<T>(items: T[], name: string): T {
  const item = items[0];
  if (item === undefined) throw new Error("OKX returned no " + name + ".");
  return item;
}
function emptyHolding(): Holding {
  return { position: 0, entry: 0, target: 0, lastBar: 0, stopped: 0 };
}
function holding(state: State, instId: string): Holding {
  const h = state.holdings[instId];
  if (!h) throw new Error("Missing state for " + instId + ".");
  return h;
}
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const SCALE = 1_000_000_000_000n;
function scaled(value: string): bigint {
  if (!/^\d+(\.\d+)?$/.test(value))
    throw new Error("Invalid decimal: " + value);
  const [whole = "0", fraction = ""] = value.split(".");
  if (fraction.length > 12)
    throw new Error("Too many decimal places: " + value);
  return BigInt(whole) * SCALE + BigInt(fraction.padEnd(12, "0"));
}
function unscale(value: bigint): string {
  const fraction = (value % SCALE)
    .toString()
    .padStart(12, "0")
    .replace(/0+$/, "");
  return (value / SCALE).toString() + (fraction ? "." + fraction : "");
}
export function round(
  value: number,
  step: string,
  direction: "down" | "up" = "down",
): string {
  if (!Number.isFinite(value) || value < 0)
    throw new Error("Cannot round " + value + ".");
  const amount = scaled(value.toFixed(12));
  const increment = scaled(step);
  if (increment === 0n) throw new Error("Rounding step must be positive.");
  const units =
    amount / increment +
    (direction === "up" && amount % increment !== 0n ? 1n : 0n);
  return unscale(units * increment);
}

// #region signals
function average(bars: Bar[], end: number, length: number): number {
  let sum = 0;
  for (let i = end - length + 1; i <= end; i++) {
    const b = bars[i];
    if (!b) throw new Error("Not enough candles for the moving average.");
    sum += b.close;
  }
  return sum / length;
}
export function warmup(s: Settings): number {
  return s.rule === "rsi" ? s.rsiPeriod * 3 + 1 : s.slow + 1;
}

export function signal(
  bars: Bar[],
  s: Settings,
): { target: Direction; indicators: Record<string, number> } {
  const end = bars.length - 1;
  const last = bars[end];
  if (!last || bars.length < warmup(s)) {
    throw new Error("Need at least " + warmup(s) + " closed candles.");
  }
  if (s.rule === "sma") {
    const fast = average(bars, end, s.fast);
    const slow = average(bars, end, s.slow);
    return {
      target: fast > slow ? 1 : fast < slow && s.short ? -1 : 0,
      indicators: { fast, slow, close: last.close },
    };
  }
  if (s.rule === "rsi") {
    let gain = 0;
    let loss = 0;
    for (let i = 1; i <= s.rsiPeriod; i++) {
      const change = (bars[i]?.close ?? 0) - (bars[i - 1]?.close ?? 0);
      gain += Math.max(0, change) / s.rsiPeriod;
      loss += Math.max(0, -change) / s.rsiPeriod;
    }
    for (let i = s.rsiPeriod + 1; i <= end; i++) {
      const change = (bars[i]?.close ?? 0) - (bars[i - 1]?.close ?? 0);
      gain = (gain * (s.rsiPeriod - 1) + Math.max(0, change)) / s.rsiPeriod;
      loss = (loss * (s.rsiPeriod - 1) + Math.max(0, -change)) / s.rsiPeriod;
    }
    const rsi =
      loss === 0 ? (gain === 0 ? 50 : 100) : 100 - 100 / (1 + gain / loss);
    return {
      target: rsi < 30 ? 1 : rsi > 70 && s.short ? -1 : 0,
      indicators: { rsi, close: last.close },
    };
  }
  const previous = bars.slice(end - s.slow, end);
  const high = Math.max(...previous.map((b) => b.high));
  const low = Math.min(...previous.map((b) => b.low));
  return {
    target: last.close > high ? 1 : last.close < low && s.short ? -1 : 0,
    indicators: { high, low, close: last.close },
  };
}
function signalForHolding(bars: Bar[], s: Settings, h: Holding): Direction {
  const result = signal(bars, s);
  if (s.rule === "rsi") {
    const rsi = result.indicators.rsi ?? 50;
    if (h.position > 0 && rsi < 50) return 1;
    if (h.position < 0 && rsi > 50) return -1;
  }
  if (s.rule === "breakout") {
    const close = result.indicators.close ?? 0;
    const middle =
      ((result.indicators.high ?? 0) + (result.indicators.low ?? 0)) / 2;
    if (h.position > 0 && close >= middle) return 1;
    if (h.position < 0 && close <= middle) return -1;
  }
  return result.target;
}
// #endregion

export function instrumentType(id: string): "SPOT" | "SWAP" {
  if (/^[A-Z0-9]+-USDT-SWAP$/.test(id)) return "SWAP";
  if (/^[A-Z0-9]+-USDT$/.test(id)) return "SPOT";
  throw new Error("Use a USDT Spot instrument or perpetual swap: " + id);
}
export async function loadMarket(
  client: RestClient,
  id: string,
): Promise<Market> {
  const type = instrumentType(id);
  const instrument = first(
    await client.getInstruments({ instType: type, instId: id }),
    "instrument " + id,
  );
  if (instrument.instId !== id || instrument.state !== "live")
    throw new Error("Instrument is not live: " + id);
  if (type === "SWAP") {
    if (instrument.ctType !== "linear" || instrument.settleCcy !== "USDT") {
      throw new Error("Only linear USDT-settled swaps are supported: " + id);
    }
    return {
      instrument,
      swap: true,
      multiplier:
        positive(instrument.ctVal, "ctVal") *
        positive(instrument.ctMult || "1", "ctMult"),
      base: id.split("-")[0] ?? "",
    };
  }
  return { instrument, swap: false, multiplier: 1, base: instrument.baseCcy };
}
function marketOf(markets: Map<string, Market>, id: string): Market {
  const m = markets.get(id);
  if (!m) throw new Error("Unknown instrument: " + id);
  return m;
}

// #region candles
export async function loadCandles(
  client: RestClient,
  id: string,
  interval: Interval,
  count: number,
): Promise<Bar[]> {
  const rows = new Map<number, Bar>();
  let after: string | undefined;
  while (rows.size < count) {
    const size = Math.min(
      100,
      count - rows.size + (after === undefined ? 1 : 0),
    );
    const request: CandleRequest = {
      instId: id,
      bar: intervals[interval].bar,
      limit: String(size),
    };
    if (after !== undefined) request.after = after;
    const page: Candle[] =
      after === undefined
        ? await client.getCandles(request)
        : await client.getHistoricCandles(request);
    if (!page.length) break;
    let oldest = Infinity;
    for (const c of page) {
      const time = number(c[0], "Candle time");
      oldest = Math.min(oldest, time);
      if (c[8] !== "1") continue;
      const b: Bar = {
        time,
        open: positive(c[1], "Open"),
        high: positive(c[2], "High"),
        low: positive(c[3], "Low"),
        close: positive(c[4], "Close"),
      };
      if (
        b.low > Math.min(b.open, b.close) ||
        b.high < Math.max(b.open, b.close)
      ) {
        throw new Error("Invalid candle for " + id + ".");
      }
      rows.set(time, b);
    }
    if (after !== undefined && oldest >= Number(after))
      throw new Error("Candle pagination did not advance.");
    after = String(oldest);
    if (page.length < size) break;
  }
  const result = [...rows.values()]
    .sort((a, b) => a.time - b.time)
    .slice(-count);
  for (let i = 1; i < result.length; i++) {
    const a = result[i - 1];
    const b = result[i];
    if (a && b && b.time - a.time !== intervals[interval].ms) {
      throw new Error(
        "Missing " +
          interval +
          " candle for " +
          id +
          " after " +
          new Date(a.time).toISOString() +
          ".",
      );
    }
  }
  return result;
}
// #endregion

async function ticker(client: RestClient, id: string): Promise<Quote> {
  const t = first(await client.getTicker({ instId: id }), "ticker " + id);
  const q = {
    bid: positive(t.bidPx, "Bid"),
    ask: positive(t.askPx, "Ask"),
    last: positive(t.last, "Last"),
  };
  if (q.ask < q.bid) throw new Error("Crossed ticker for " + id + ".");
  return q;
}

// #region orders
export function makeOrder(
  m: Market,
  h: Holding,
  target: Direction,
  q: Quote,
  s: Settings,
): OrderRequest | null {
  if (target !== 0 && h.position !== 0)
    throw new Error("Close the existing position before opening another.");
  const closing = target === 0;
  if (closing && h.position === 0) return null;
  const side = closing
    ? h.position > 0
      ? "sell"
      : "buy"
    : target === 1
      ? "buy"
      : "sell";
  const rawPrice =
    side === "buy"
      ? q.ask * (1 + s.slippage / 100)
      : q.bid * (1 - s.slippage / 100);
  const px = round(
    rawPrice,
    m.instrument.tickSz,
    side === "buy" ? "down" : "up",
  );
  const price = positive(px, "Order price");
  let quantity: number;
  if (closing) {
    quantity = Math.abs(h.position);
  } else {
    quantity = s.value / (price * m.multiplier);
  }
  if (m.instrument.maxLmtSz)
    quantity = Math.min(quantity, positive(m.instrument.maxLmtSz, "maxLmtSz"));
  const sz = round(quantity, m.instrument.lotSz);
  if (Number(sz) < positive(m.instrument.minSz, "minSz")) return null;
  const request: OrderRequest = {
    instId: m.instrument.instId,
    tdMode: m.swap ? "cross" : "cash",
    side,
    ordType: "ioc",
    sz,
    px,
    clOrdId: "sb" + randomBytes(15).toString("hex"),
  };
  if (m.swap) {
    request.posSide = "net";
    if (closing) request.reduceOnly = true;
  }
  return request;
}
// #endregion

function initial(
  mode: Mode,
  market: APIMarket,
  settings: Settings,
  uid = "",
): State {
  return {
    version: 1,
    mode,
    market,
    uid,
    settings,
    holdings: Object.fromEntries(
      settings.instruments.map((id) => [id, emptyHolding()]),
    ),
    cash: 0,
    costs: 0,
    fills: [],
    pending: null,
    halted: false,
  };
}

function recordFill(
  state: State,
  m: Market,
  side: "buy" | "sell",
  size: number,
  price: number,
  cost: number,
  costCcy: string,
  reason: string,
  time = Date.now(),
): void {
  if (size <= 0) return;
  const id = m.instrument.instId;
  const h = holding(state, id);
  const before = h.position;
  const value = size * price * m.multiplier;
  let after = tidy(before + (side === "buy" ? size : -size));
  if (!m.swap && costCcy === m.base && costCcy !== "USDT") {
    after = tidy(after - cost);
    state.costs += cost * price;
  } else {
    state.costs += cost;
    state.cash -= cost;
  }
  state.cash += side === "buy" ? -value : value;
  if (!m.swap && after < 0) after = 0;
  if (before === 0 || Math.sign(before) !== Math.sign(after)) {
    h.entry = after === 0 ? 0 : price;
  }
  h.position = after;
  state.fills.push({
    instId: id,
    side,
    size,
    price,
    cost: !m.swap && costCcy === m.base ? cost * price : cost,
    reason,
    time,
  });
}

function equity(
  state: State,
  markets: Map<string, Market>,
  prices: Map<string, number>,
): number {
  let total = state.cash;
  for (const [id, h] of Object.entries(state.holdings)) {
    if (h.position === 0) continue;
    const p = prices.get(id);
    if (p === undefined) throw new Error("No price for " + id);
    total += h.position * p * marketOf(markets, id).multiplier;
  }
  return total;
}
function exitReason(
  h: Holding,
  price: number,
  s: Settings,
): "stop" | "take" | null {
  if (h.position === 0 || h.entry <= 0) return null;
  const change = (price / h.entry - 1) * 100 * Math.sign(h.position);
  if (change <= -s.stopPercent) return "stop";
  if (s.takePercent > 0 && change >= s.takePercent) return "take";
  return null;
}
function desired(
  h: Holding,
  target: Direction,
  s: Settings,
  m: Market,
): Direction {
  const adjusted: Direction =
    target === -1 && (!s.short || !m.swap) ? 0 : target;
  if (h.stopped !== 0) {
    if (adjusted === h.stopped) return 0;
    h.stopped = 0;
  }
  return adjusted;
}

// #region live
export class ExchangeBot {
  constructor(
    readonly state: State,
    readonly client: RestClient,
    readonly markets: Map<string, Market>,
    readonly file: string,
  ) {}

  async settle(reason = "recovery", cancel = false): Promise<void> {
    const p = this.state.pending;
    if (!p) return;
    let details: OrderDetails | undefined;
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        details = (
          await this.client.getOrderDetails({
            instId: p.instId,
            clOrdId: p.clOrdId,
          })
        )[0];
      } catch (e) {
        if (attempt === 5)
          throw new Error(
            "Could not read order " + p.clOrdId + ": " + message(e),
          );
      }
      if (
        details &&
        ["filled", "canceled", "mmp_canceled"].includes(details.state)
      )
        break;
      if (details && (cancel || attempt === 2)) {
        try {
          const cancelled = await this.client.cancelOrder({
            instId: p.instId,
            clOrdId: p.clOrdId,
          });
          const result = cancelled[0];
          if (!result || String(result.sCode) !== "0") {
            console.error(
              "Cancellation response for " + p.clOrdId + ":",
              result?.sMsg ?? "no result",
            );
          }
          cancel = false;
        } catch (e) {
          console.error(
            "Cancellation failed for " + p.clOrdId + ":",
            message(e),
          );
        }
      }
      if (attempt < 5) await sleep(500);
    }
    if (
      !details ||
      !["filled", "canceled", "mmp_canceled"].includes(details.state)
    ) {
      throw new Error(
        "Order " +
          p.clOrdId +
          " is unresolved. The bot will not send another order until it is settled.",
      );
    }
    if (
      details.instId !== p.instId ||
      details.clOrdId !== p.clOrdId ||
      details.side !== p.request.side
    ) {
      throw new Error("OKX order details do not match " + p.clOrdId + ".");
    }
    const m = marketOf(this.markets, p.instId);
    const size =
      details.accFillSz === "" ? 0 : number(details.accFillSz, "Filled size");
    if (size > 0) {
      const price = positive(details.avgPx, "Average fill price");
      // OKX reports charged trading costs as negative values.
      const cost =
        details.fee === "" ? 0 : -number(details.fee, "Trading cost");
      if (
        cost !== 0 &&
        details.feeCcy !== "USDT" &&
        (m.swap || details.feeCcy !== m.base)
      ) {
        throw new Error(
          "Unsupported trading cost currency " +
            details.feeCcy +
            " for " +
            p.clOrdId +
            ".",
        );
      }
      recordFill(
        this.state,
        m,
        p.request.side,
        size,
        price,
        cost,
        details.feeCcy,
        reason,
      );
    }
    this.state.pending = null;
    save(this.file, this.state);
    print({
      event: "order settled",
      instId: p.instId,
      clOrdId: p.clOrdId,
      state: details.state,
      filled: size,
      position: holding(this.state, p.instId).position,
    });
  }

  async send(
    m: Market,
    target: Direction,
    q: Quote,
    reason: string,
  ): Promise<void> {
    if (this.state.pending) throw new Error("Settle the pending order first.");
    const id = m.instrument.instId;
    const h = holding(this.state, id);
    const request = makeOrder(m, h, target, q, this.state.settings);
    if (!request) {
      print({
        event: "skipped",
        instId: id,
        reason: "Order size is below the instrument minimum.",
        target,
      });
      return;
    }
    await this.verify(m);
    if (target !== 0 || !m.swap) {
      const currency = m.swap || request.side === "buy" ? "USDT" : m.base;
      const balances = await this.client.getBalance({ ccy: currency });
      const balance = balances[0]?.details.find((d) => d.ccy === currency);
      const available =
        balance && balance.availBal !== ""
          ? number(balance.availBal, "Available balance")
          : 0;
      const required =
        currency === "USDT"
          ? Number(request.sz) * Number(request.px) * m.multiplier
          : Number(request.sz);
      if (available + 1e-12 < required) {
        throw new Error(
          "Insufficient available " +
            currency +
            " for " +
            id +
            ": need " +
            required +
            ", have " +
            available +
            ".",
        );
      }
    }
    const clOrdId = request.clOrdId;
    if (!clOrdId) throw new Error("Missing client order ID.");
    this.state.pending = { instId: id, request, clOrdId };
    save(this.file, this.state);
    const result = first(
      await this.client.submitOrder(request),
      "order result",
    );
    const code = String(result.sCode);
    if (code !== "0") {
      // Timeout codes leave the pending order saved for recovery.
      if (["50004", "50013", "51149"].includes(code)) {
        throw new Error(
          "Uncertain order response " +
            code +
            " for " +
            clOrdId +
            ": " +
            result.sMsg,
        );
      }
      this.state.pending = null;
      save(this.file, this.state);
      throw new Error(
        "OKX rejected " + clOrdId + ": " + code + " " + result.sMsg,
      );
    }
    await this.settle(reason);
  }

  async verify(m: Market): Promise<void> {
    const id = m.instrument.instId;
    const h = holding(this.state, id);
    if (m.swap) {
      const positions = await this.client.getPositions({
        instType: "SWAP",
        instId: id,
      });
      let actual = 0;
      for (const p of positions) {
        if (p.instId !== id) continue;
        const size = p.pos === "" ? 0 : number(p.pos, "Position");
        if (size !== 0 && (p.posSide !== "net" || p.mgnMode !== "cross")) {
          throw new Error(
            "Use cross margin and net position mode for " + id + ".",
          );
        }
        actual += size;
      }
      if (Math.abs(actual - h.position) > 1e-8) {
        throw new Error(
          "OKX position for " +
            id +
            " is " +
            actual +
            "; saved position is " +
            h.position +
            ".",
        );
      }
    } else if (h.position > 0) {
      const balances = await this.client.getBalance({ ccy: m.base });
      const b = balances[0]?.details.find((d) => d.ccy === m.base);
      const actual =
        b && b.cashBal !== "" ? number(b.cashBal, "Spot balance") : 0;
      if (actual + 1e-8 < h.position) {
        throw new Error(
          "OKX " +
            m.base +
            " balance is below the position recorded by this bot.",
        );
      }
    }
    const open = await this.client.getOrderList({
      instType: m.swap ? "SWAP" : "SPOT",
      instId: id,
    });
    if (open.length)
      throw new Error(
        "Another open order exists for " + id + ": " + open[0]?.ordId + ".",
      );
  }
}
// #endregion

interface Runner {
  state: State;
  file: string;
  markets: Map<string, Market>;
  reader: RestClient;
  live?: ExchangeBot;
}
async function execute(
  r: Runner,
  m: Market,
  target: Direction,
  q: Quote,
  reason: string,
): Promise<void> {
  if (r.live) {
    await r.live.send(m, target, q, reason);
    return;
  }
  const h = holding(r.state, m.instrument.instId);
  const request = makeOrder(m, h, target, q, r.state.settings);
  if (!request) {
    print({
      event: "skipped",
      instId: m.instrument.instId,
      reason: "Order size is below the instrument minimum.",
      target,
    });
    return;
  }
  const price = request.side === "buy" ? q.ask : q.bid;
  const size = Number(request.sz);
  const cost =
    (size * price * m.multiplier * r.state.settings.costBps) / 10_000;
  recordFill(r.state, m, request.side, size, price, cost, "USDT", reason);
  save(r.file, r.state);
  print({
    event: "paper fill",
    instId: m.instrument.instId,
    side: request.side,
    size,
    price,
    cost,
    reason,
    position: h.position,
  });
}
function dust(m: Market, h: Holding): boolean {
  return (
    h.position !== 0 &&
    !m.swap &&
    Math.abs(h.position) < Number(m.instrument.minSz)
  );
}
async function closePosition(
  r: Runner,
  m: Market,
  q: Quote,
  reason: string,
): Promise<boolean> {
  const h = holding(r.state, m.instrument.instId);
  if (h.position === 0) return true;
  await execute(r, m, 0, q, reason);
  if (dust(m, h)) {
    print({
      event: "dust",
      instId: m.instrument.instId,
      remaining: h.position,
      currency: m.base,
    });
    // Leave unsellable Spot dust in the account and stop managing it.
    h.position = 0;
    h.entry = 0;
    save(r.file, r.state);
  }
  return h.position === 0;
}

function newStop(h: Holding): void {
  const direction: Direction =
    h.position > 0 ? 1 : h.position < 0 ? -1 : h.target;
  h.stopped = direction;
}
async function protect(r: Runner, m: Market, q?: Quote): Promise<void> {
  const h = holding(r.state, m.instrument.instId);
  if (!h.position) return;
  if (!q) return;
  const price = h.position > 0 ? q.bid : q.ask;
  const reason = exitReason(h, price, r.state.settings);
  if (reason) {
    newStop(h);
    h.target = 0;
    save(r.file, r.state);
    await closePosition(r, m, q, reason);
  } else if (Math.sign(h.position) !== h.target) {
    // Retry a remaining exit on the next poll.
    await closePosition(r, m, q, "exit");
  }
}

async function change(
  r: Runner,
  m: Market,
  target: Direction,
  q: Quote,
): Promise<void> {
  const h = holding(r.state, m.instrument.instId);
  const direction = desired(h, target, r.state.settings, m);
  if (direction === h.target) return;
  h.target = direction;
  save(r.file, r.state);
  if (h.position !== 0) {
    const same = Math.sign(h.position) === direction;
    if (same) return;
    if (!(await closePosition(r, m, q, "signal"))) return;
  }
  if (direction !== 0 && !r.state.halted) {
    const fresh = await ticker(r.reader, m.instrument.instId);
    await execute(r, m, direction, fresh, "signal");
  }
}

// #region backtest
export function backtest(
  m: Market,
  bars: Bar[],
  s: Settings,
): Record<string, unknown> {
  const state = initial("paper", "GLOBAL", {
    ...s,
    instruments: [m.instrument.instId],
  });
  const id = m.instrument.instId;
  const h = holding(state, id);
  let peak = 0;
  let maxDrawdown = 0;
  const sim = (
    target: Direction,
    reference: number,
    reason: string,
    time: number,
  ) => {
    const price =
      target === 0
        ? reference *
          (h.position > 0 ? 1 - s.slippage / 100 : 1 + s.slippage / 100)
        : reference *
          (target === 1 ? 1 + s.slippage / 100 : 1 - s.slippage / 100);
    const q: Quote = { bid: reference, ask: reference, last: reference };
    const order = makeOrder(m, h, target, q, s);
    if (!order) return;
    const size = Number(order.sz);
    const cost = (size * price * m.multiplier * s.costBps) / 10_000;
    recordFill(state, m, order.side, size, price, cost, "USDT", reason, time);
  };
  const start = warmup(s);
  for (let i = start; i < bars.length; i++) {
    const b = bars[i];
    if (!b) continue;
    let target = desired(h, signalForHolding(bars.slice(0, i), s, h), s, m);
    if (state.halted) target = 0;
    if (target !== h.target) {
      h.target = target;
      if (h.position !== 0 && Math.sign(h.position) !== target) {
        sim(0, b.open, "signal", b.time);
        if (dust(m, h)) h.position = 0;
      }
      if (h.position === 0 && target !== 0)
        sim(target, b.open, "signal", b.time);
    }
    if (h.position !== 0) {
      const long = h.position > 0;
      const stop = h.entry * (1 + ((long ? -1 : 1) * s.stopPercent) / 100);
      const take = h.entry * (1 + ((long ? 1 : -1) * s.takePercent) / 100);
      const stopped = long ? b.low <= stop : b.high >= stop;
      const taken =
        s.takePercent > 0 && (long ? b.high >= take : b.low <= take);
      // If both levels occur in one candle, use the stop.
      if (stopped || taken) {
        const price = stopped
          ? long
            ? Math.min(b.open, stop)
            : Math.max(b.open, stop)
          : take;
        newStop(h);
        h.target = 0;
        sim(0, price, stopped ? "stop" : "take", b.time);
        if (dust(m, h)) h.position = 0;
      }
    }
    const result = state.cash + h.position * b.close * m.multiplier;
    peak = Math.max(peak, result);
    maxDrawdown = Math.max(maxDrawdown, peak - result);
    if (s.maxLoss > 0 && result <= -s.maxLoss) {
      state.halted = true;
      if (h.position !== 0) sim(0, b.close, "loss limit", b.time);
      if (dust(m, h)) h.position = 0;
      h.target = 0;
    }
  }
  const last = bars[bars.length - 1];
  if (!last || bars.length <= start)
    throw new Error("Not enough candles to backtest " + id + ".");
  if (h.position !== 0) sim(0, last.close, "end of backtest", last.time);
  if (dust(m, h)) {
    state.cash += h.position * last.close;
    h.position = 0;
  }
  return {
    instId: id,
    candles: bars.length - start,
    from: new Date(bars[start]?.time ?? last.time).toISOString(),
    to: new Date(last.time).toISOString(),
    fills: state.fills.length,
    tradingCosts: tidy(state.costs),
    result: tidy(state.cash),
    maxDrawdown: tidy(maxDrawdown),
    lossLimitReached: state.halted,
    trades: state.fills.map((f) => ({
      ...f,
      time: new Date(f.time).toISOString(),
    })),
  };
}
// #endregion

function isInterval(v: unknown): v is Interval {
  return (
    typeof v === "string" && Object.prototype.hasOwnProperty.call(intervals, v)
  );
}
function isDirection(v: unknown): v is Direction {
  return v === -1 || v === 0 || v === 1;
}
function isSettings(v: unknown): v is Settings {
  return (
    obj(v) &&
    Array.isArray(v.instruments) &&
    v.instruments.length > 0 &&
    v.instruments.every((x: unknown) => typeof x === "string") &&
    isInterval(v.interval) &&
    (v.rule === "sma" || v.rule === "rsi" || v.rule === "breakout") &&
    [
      "fast",
      "slow",
      "rsiPeriod",
      "value",
      "stopPercent",
      "takePercent",
      "slippage",
      "maxLoss",
      "costBps",
    ].every((k) => typeof v[k] === "number" && Number.isFinite(v[k])) &&
    typeof v.short === "boolean"
  );
}
function isRequest(v: unknown): v is OrderRequest {
  return (
    obj(v) &&
    typeof v.instId === "string" &&
    (v.tdMode === "cash" || v.tdMode === "cross") &&
    (v.side === "buy" || v.side === "sell") &&
    v.ordType === "ioc" &&
    typeof v.sz === "string" &&
    typeof v.px === "string" &&
    typeof v.clOrdId === "string"
  );
}
function isPending(v: unknown): v is Pending {
  return (
    obj(v) &&
    typeof v.instId === "string" &&
    typeof v.clOrdId === "string" &&
    isRequest(v.request)
  );
}
function isHolding(v: unknown): v is Holding {
  return (
    obj(v) &&
    typeof v.position === "number" &&
    Number.isFinite(v.position) &&
    typeof v.entry === "number" &&
    typeof v.lastBar === "number" &&
    isDirection(v.target) &&
    isDirection(v.stopped)
  );
}
function isFill(v: unknown): v is Fill {
  return (
    obj(v) &&
    typeof v.instId === "string" &&
    (v.side === "buy" || v.side === "sell") &&
    typeof v.size === "number" &&
    typeof v.price === "number" &&
    typeof v.cost === "number" &&
    typeof v.reason === "string" &&
    typeof v.time === "number"
  );
}
function apiMarket(): APIMarket {
  switch ((process.env.OKX_MARKET ?? "GLOBAL").toUpperCase()) {
    case "GLOBAL":
      return "GLOBAL";
    case "OPENAPI_GLOBAL":
      return "OPENAPI_GLOBAL";
    case "EEA":
      return "EEA";
    case "US":
      return "US";
    default:
      throw new Error("Invalid OKX_MARKET value.");
  }
}
function readState(file: string): State {
  const v: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (
    !obj(v) ||
    v.version !== 1 ||
    (v.mode !== "paper" && v.mode !== "demo" && v.mode !== "live") ||
    (v.market !== "GLOBAL" &&
      v.market !== "OPENAPI_GLOBAL" &&
      v.market !== "EEA" &&
      v.market !== "US") ||
    typeof v.uid !== "string" ||
    !isSettings(v.settings) ||
    !obj(v.holdings) ||
    typeof v.cash !== "number" ||
    typeof v.costs !== "number" ||
    !Array.isArray(v.fills) ||
    !v.fills.every(isFill) ||
    !(v.pending === null || isPending(v.pending)) ||
    typeof v.halted !== "boolean"
  ) {
    throw new Error("Invalid state file: " + file);
  }
  const holdings: Record<string, Holding> = {};
  for (const id of v.settings.instruments) {
    const h = v.holdings[id];
    if (!isHolding(h)) throw new Error("Invalid saved holding for " + id);
    holdings[id] = h;
  }
  return {
    version: 1,
    mode: v.mode,
    market: v.market,
    uid: v.uid,
    settings: v.settings,
    holdings,
    cash: v.cash,
    costs: v.costs,
    fills: v.fills,
    pending: v.pending,
    halted: v.halted,
  };
}
function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error("Set " + name + ".");
  return value;
}
function privateClient(mode: "demo" | "live", market: APIMarket): RestClient {
  const prefix = mode === "demo" ? "OKX_DEMO_" : "OKX_";
  const apiKey = required(prefix + "API_KEY");
  if (mode === "demo" && process.env.OKX_API_KEY === apiKey) {
    throw new Error("Use a separate OKX demo API key.");
  }
  return new RestClient({
    apiKey,
    apiSecret: required(prefix + "API_SECRET"),
    apiPass: required(prefix + "API_PASSPHRASE"),
    demoTrading: mode === "demo",
    market,
  });
}
async function report(r: Runner): Promise<void> {
  const prices = new Map<string, number>();
  for (const id of r.markets.keys()) {
    const q = await ticker(r.reader, id);
    prices.set(id, holding(r.state, id).position < 0 ? q.ask : q.bid);
  }
  print({
    event: "status",
    mode: r.state.mode,
    result: tidy(equity(r.state, r.markets, prices)),
    tradingCosts: tidy(r.state.costs),
    fills: r.state.fills.length,
    holdings: r.state.holdings,
    pending: r.state.pending?.clOrdId ?? null,
    halted: r.state.halted,
  });
}

export async function main(args = process.argv.slice(2)): Promise<void> {
  const { values: v, positionals } = parseArgs({
    args,
    strict: true,
    allowPositionals: true,
    options: {
      instruments: { type: "string" },
      interval: { type: "string" },
      rule: { type: "string" },
      fast: { type: "string" },
      slow: { type: "string" },
      "rsi-period": { type: "string" },
      value: { type: "string" },
      "stop-percent": { type: "string" },
      "take-percent": { type: "string" },
      slippage: { type: "string" },
      "max-loss": { type: "string" },
      "cost-bps": { type: "string" },
      candles: { type: "string" },
      every: { type: "string" },
      minutes: { type: "string" },
      state: { type: "string" },
      out: { type: "string" },
      short: { type: "boolean" },
      demo: { type: "boolean" },
      live: { type: "boolean" },
      execute: { type: "boolean" },
      once: { type: "boolean" },
    },
  });
  const command = positionals[0] ?? "preview";
  if (
    positionals.length > 1 ||
    !["preview", "backtest", "paper", "trade", "status", "close"].includes(
      command,
    )
  ) {
    throw new Error("Use preview, backtest, paper, trade, status or close.");
  }
  if (v.demo && v.live) throw new Error("Choose either --demo or --live.");
  const mode: Mode =
    command === "paper" ? "paper" : v.demo ? "demo" : v.live ? "live" : "paper";
  const authenticated =
    (command === "trade" || command === "close") && mode !== "paper";
  const executeOrders = v.execute === true;
  if (executeOrders && command !== "trade" && command !== "close")
    throw new Error("--execute is only used with trade or close.");
  if (
    (command === "trade" || (command === "close" && executeOrders)) &&
    !v.demo &&
    !v.live
  ) {
    throw new Error("Specify --demo or --live.");
  }
  const file = v.state ?? "okx-bot-" + mode + ".json";
  const persistent = command === "paper" || (authenticated && executeOrders);
  const lock = file + ".lock";
  if (command === "status") {
    const state = readState(
      file === "okx-bot-paper.json" && !v.state ? file : file,
    );
    const reader = new RestClient({
      demoTrading: state.mode === "demo",
      market: state.market,
    });
    const markets = new Map<string, Market>();
    for (const id of state.settings.instruments)
      markets.set(id, await loadMarket(reader, id));
    await report({ state, file, markets, reader });
    return;
  }
  if (persistent) {
    const fd = openSync(lock, "wx", 0o600);
    writeFileSync(fd, String(process.pid) + "\n");
    closeSync(fd);
  }
  try {
    const saved = persistent && existsSync(file) ? readState(file) : undefined;
    const market = apiMarket();
    if (saved && (saved.mode !== mode || saved.market !== market)) {
      throw new Error("Saved state belongs to another mode or OKX API market.");
    }
    const base = saved?.settings;
    const interval = v.interval ?? base?.interval ?? "1h";
    if (!isInterval(interval))
      throw new Error("--interval must be 1m, 5m, 15m, 1h or 4h.");
    const rule = v.rule ?? base?.rule ?? "sma";
    if (rule !== "sma" && rule !== "rsi" && rule !== "breakout")
      throw new Error("--rule must be sma, rsi or breakout.");
    const instruments = (
      v.instruments ??
      base?.instruments.join(",") ??
      "BTC-USDT"
    )
      .toUpperCase()
      .split(",")
      .map((x) => x.trim());
    if (
      instruments.length > 5 ||
      new Set(instruments).size !== instruments.length
    ) {
      throw new Error("Choose between one and five different instruments.");
    }
    instruments.forEach(instrumentType);
    const s: Settings = {
      instruments,
      interval,
      rule,
      fast: option(v.fast, base?.fast ?? 9, "fast", 2, 200, true),
      slow: option(v.slow, base?.slow ?? 21, "slow", 3, 300, true),
      rsiPeriod: option(
        v["rsi-period"],
        base?.rsiPeriod ?? 14,
        "rsi-period",
        2,
        100,
        true,
      ),
      value: option(v.value, base?.value ?? 100, "value", 1, 1_000_000),
      stopPercent: option(
        v["stop-percent"],
        base?.stopPercent ?? 2,
        "stop-percent",
        0.1,
        50,
      ),
      takePercent: option(
        v["take-percent"],
        base?.takePercent ?? 4,
        "take-percent",
        0,
        100,
      ),
      slippage: option(v.slippage, base?.slippage ?? 0.2, "slippage", 0, 5),
      short: v.short ?? base?.short ?? false,
      maxLoss: option(
        v["max-loss"],
        base?.maxLoss ?? 50,
        "max-loss",
        0,
        10_000_000,
      ),
      costBps: option(v["cost-bps"], base?.costBps ?? 10, "cost-bps", 0, 100),
    };
    if (s.fast >= s.slow)
      throw new Error("--fast must be smaller than --slow.");
    if (
      saved &&
      command !== "close" &&
      JSON.stringify(s) !== JSON.stringify(saved.settings)
    ) {
      throw new Error(
        "Saved settings differ. Omit changed options to resume, or choose a new --state file.",
      );
    }
    const every = option(v.every, 10, "every", 1, 300);
    const minutes = option(v.minutes, 60, "minutes", 0.01, 1440);
    const reader = new RestClient({ demoTrading: mode === "demo", market });
    const markets = new Map<string, Market>();
    for (const id of instruments) markets.set(id, await loadMarket(reader, id));

    if (command === "preview" || (command === "trade" && !executeOrders)) {
      for (const [id, m] of markets) {
        const bars = await loadCandles(reader, id, s.interval, warmup(s) + 20);
        const sig = signal(bars, s);
        const q = await ticker(reader, id);
        const target: Direction = sig.target === -1 && !m.swap ? 0 : sig.target;
        const order =
          target === 0 ? null : makeOrder(m, emptyHolding(), target, q, s);
        print({
          instId: id,
          rule: s.rule,
          interval: s.interval,
          closedCandle: new Date(
            first([...bars].reverse(), "closed candle").time,
          ).toISOString(),
          indicators: sig.indicators,
          target,
          contractMultiplier: m.multiplier,
          order,
          sent: false,
        });
      }
      return;
    }
    if (command === "backtest") {
      const count = option(
        v.candles,
        500,
        "candles",
        warmup(s) + 1,
        3000,
        true,
      );
      const results: Record<string, unknown>[] = [];
      for (const [id, m] of markets) {
        results.push(
          backtest(m, await loadCandles(reader, id, s.interval, count), s),
        );
      }
      for (const result of results) {
        const { trades, ...summary } = result;
        print({
          ...summary,
          ...(v.out
            ? {}
            : { tradeRows: Array.isArray(trades) ? trades.length : 0 }),
        });
      }
      if (v.out) save(v.out, { settings: s, results });
      return;
    }

    let state: State;
    let live: ExchangeBot | undefined;
    if (authenticated) {
      const client = privateClient(mode === "demo" ? "demo" : "live", market);
      const config = first(
        await client.getAccountConfiguration(),
        "account configuration",
      );
      if (saved && saved.uid !== config.uid)
        throw new Error("Saved state belongs to another OKX account.");
      if (
        [...markets.values()].some((m) => m.swap) &&
        config.posMode !== "net_mode"
      ) {
        throw new Error(
          "Perpetual swap trading in this bot requires OKX net position mode.",
        );
      }
      if (command === "close" && !saved)
        throw new Error("No saved session to close.");
      state = saved ?? initial(mode, market, s, config.uid);
      live = new ExchangeBot(state, client, markets, file);
    } else {
      if (command === "close")
        throw new Error(
          "Use --demo or --live with --execute to close positions.",
        );
      state = saved ?? initial("paper", market, s);
    }
    const r: Runner = {
      state,
      file,
      markets,
      reader,
      ...(live ? { live } : {}),
    };
    const controller = new AbortController();
    const stop = () => controller.abort();
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
    let ws: WebsocketClient | undefined;
    try {
      if (live?.state.pending) {
        await live.settle();
        save(file, state);
      }
      if (live) for (const m of markets.values()) await live.verify(m);
      save(file, state);

      if (command === "close") {
        for (const m of markets.values()) {
          const h = holding(state, m.instrument.instId);
          h.target = 0;
          save(file, state);
          await closePosition(
            r,
            m,
            await ticker(reader, m.instrument.instId),
            "manual close",
          );
        }
        await report(r);
        return;
      }

      const streamed = new Map<string, number>();
      ws = new WebsocketClient({ demoTrading: mode === "demo", market });
      ws.on("exception", (e) => console.error("WebSocket error:", e));
      ws.on("update", (event) => {
        if (event.arg?.channel !== "tickers" || !Array.isArray(event.data))
          return;
        for (const item of event.data) {
          if (
            obj(item) &&
            typeof item.instId === "string" &&
            markets.has(item.instId)
          ) {
            const last = Number(item.last);
            if (Number.isFinite(last) && last > 0)
              streamed.set(item.instId, last);
          }
        }
      });
      await ws.subscribe(
        instruments.map((instId) => ({ channel: "tickers" as const, instId })),
      );

      const deadline = Date.now() + minutes * 60_000;
      let lastPoll = 0;
      do {
        const fullPoll = Date.now() - lastPoll >= every * 1000;
        const prices = new Map<string, number>();
        for (const [id, m] of markets) {
          if (controller.signal.aborted) break;
          const h = holding(state, id);
          const streamPrice = streamed.get(id);
          streamed.delete(id);
          const urgent =
            streamPrice !== undefined && exitReason(h, streamPrice, s) !== null;
          if (!fullPoll && !urgent) continue;
          const q = await ticker(reader, id);
          prices.set(id, h.position < 0 ? q.ask : q.bid);
          await protect(r, m, q);
          if (!fullPoll) continue;
          const duration = intervals[s.interval].ms;
          const expected =
            Math.floor(Date.now() / duration) * duration - duration;
          if (h.lastBar >= expected) continue;
          const bars = await loadCandles(
            reader,
            id,
            s.interval,
            warmup(s) + 20,
          );
          const last = first([...bars].reverse(), "closed candle");
          if (last.time < expected) continue;
          const sig = signal(bars, s);
          h.lastBar = last.time;
          save(file, state);
          print({
            event: "signal",
            instId: id,
            candle: new Date(last.time).toISOString(),
            ...sig,
          });
          if (state.halted) continue;
          await change(r, m, signalForHolding(bars, s, h), q);
        }
        if (fullPoll) {
          lastPoll = Date.now();
          for (const id of instruments) {
            if (!prices.has(id) && holding(state, id).position !== 0) {
              const q = await ticker(reader, id);
              prices.set(id, holding(state, id).position < 0 ? q.ask : q.bid);
            }
          }
          if (
            !controller.signal.aborted &&
            s.maxLoss > 0 &&
            !state.halted &&
            equity(state, markets, prices) <= -s.maxLoss
          ) {
            state.halted = true;
            save(file, state);
            print({ event: "loss limit", maxLoss: s.maxLoss });
          }
        }
        if (state.halted && fullPoll) {
          for (const [id, m] of markets) {
            const h = holding(state, id);
            h.target = 0;
            save(file, state);
            if (h.position !== 0)
              await closePosition(r, m, await ticker(reader, id), "loss limit");
          }
        }
        if (v.once || controller.signal.aborted || Date.now() >= deadline)
          break;
        await sleep(Math.min(1000, Math.max(0, deadline - Date.now())));
      } while (!controller.signal.aborted && Date.now() < deadline);
    } finally {
      ws?.closeAll();
      process.removeListener("SIGINT", stop);
      process.removeListener("SIGTERM", stop);
      if (live?.state.pending) await live.settle("shutdown", true);
    }
    await report(r);
  } finally {
    if (persistent && existsSync(lock)) unlinkSync(lock);
  }
}

if (/^okx-trading-bot\.(ts|mts|js|mjs)$/.test(path.basename(process.argv[1] ?? ""))) {
  main().catch((error: unknown) => {
    console.error(message(error));
    process.exitCode = 1;
  });
}
