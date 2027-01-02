import { randomBytes } from "node:crypto";
import {
  appendFileSync,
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
  type OrderBookResponse,
  type SubmitLimitOrderRequest,
  type Trade,
} from "@siebly/hyperliquid-api";

export interface Settings {
  coins: string[];
  depth: number;
  window: number;
  imbalance: number;
  flow: number;
  minVolume: number;
  maxSpread: number;
  order: number;
  capital: number;
  maxPositions: number;
  stop: number;
  take: number;
  trailing: number;
  hold: number;
  cooldown: number;
  maxLoss: number;
  slippage: number;
  costBps: number;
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
interface Tracking {
  opened: number;
  best: number;
  exiting?: string;
}
export interface State {
  version: 1;
  kind: "scalping";
  mode: "paper" | "live";
  testnet: boolean;
  account: string;
  settings: Settings;
  positions: Record<string, Position>;
  prices: Record<string, number>;
  tracking: Record<string, Tracking>;
  realised: number;
  costs: number;
  executions: Execution[];
  halted: boolean;
}
type TapeTrade = Pick<Trade, "coin" | "side" | "px" | "sz" | "tid" | "time">;
export interface Snapshot {
  time: number;
  coin: string;
  book: OrderBookResponse;
  trades: TapeTrade[];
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

// #region signals
export interface Signal {
  coin: string;
  bid: number;
  ask: number;
  mid: number;
  spreadBps: number;
  bookImbalance: number;
  tradeImbalance: number;
  volume: number;
  vwap: number | null;
  direction: -1 | 0 | 1;
  reason: string;
}

export function analyse(snapshot: Snapshot, s: Settings): Signal {
  const { book, coin, time } = snapshot;
  const bids = book.levels[0];
  const asks = book.levels[1];
  if (book.coin !== coin || !bids[0] || !asks[0])
    throw new Error("Missing or mismatched order book for " + coin + ".");
  const bid = number(bids[0].px, "Bid");
  const ask = number(asks[0].px, "Ask");
  if (bid <= 0 || ask < bid)
    throw new Error("Invalid order book for " + coin + ".");
  if (time - book.time > 15_000)
    throw new Error("Stale order book for " + coin + ".");
  const value = (levels: OrderBookResponse["levels"][number]) =>
    levels.slice(0, s.depth).reduce((sum, l) => {
      const px = number(l.px, "Book price");
      const sz = number(l.sz, "Book size");
      if (px <= 0 || sz < 0) throw new Error("Invalid order book level.");
      return sum + px * sz;
    }, 0);
  const bidValue = value(bids);
  const askValue = value(asks);
  const bookImbalance =
    bidValue + askValue > 0 ? (bidValue - askValue) / (bidValue + askValue) : 0;
  let buys = 0;
  let sells = 0;
  let quantity = 0;
  for (const t of snapshot.trades) {
    if (t.coin !== coin || t.time > time || t.time < time - s.window * 1000)
      continue;
    const sz = number(t.sz, "Trade size");
    const px = number(t.px, "Trade price");
    if (sz < 0 || px <= 0) throw new Error("Invalid trade.");
    if (t.side === "B") buys += sz * px;
    else if (t.side === "A") sells += sz * px;
    else throw new Error("Invalid trade side.");
    quantity += sz;
  }
  const volume = buys + sells;
  const tradeImbalance = volume > 0 ? (buys - sells) / volume : 0;
  const mid = (bid + ask) / 2;
  const spreadBps = ((ask - bid) / mid) * 10_000;
  const vwap = quantity > 0 ? volume / quantity : null;
  let direction: -1 | 0 | 1 = 0;
  let reason = "no agreement";
  if (spreadBps > s.maxSpread) reason = "spread too wide";
  else if (volume < s.minVolume) reason = "low traded volume";
  else if (
    bookImbalance >= s.imbalance &&
    tradeImbalance >= s.flow &&
    vwap !== null &&
    mid >= vwap
  ) {
    direction = 1;
    reason = "buying pressure";
  } else if (
    bookImbalance <= -s.imbalance &&
    tradeImbalance <= -s.flow &&
    vwap !== null &&
    mid <= vwap
  ) {
    direction = -1;
    reason = "selling pressure";
  }
  return {
    coin,
    bid,
    ask,
    mid,
    spreadBps,
    bookImbalance,
    tradeImbalance,
    volume,
    vwap,
    direction,
    reason,
  };
}
// #endregion

async function loadMarkets(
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

// #region live
export type TradingClient = Pick<
  RestClient,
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

// #region simulation
export function simulateFill(
  snapshot: Snapshot,
  request: SubmitLimitOrderRequest,
  costBps: number,
): Fill {
  const buy = request.side === "buy";
  const levels = snapshot.book.levels[buy ? 1 : 0];
  const limit = Number(request.price);
  let remaining = Number(request.size);
  let quantity = 0;
  let value = 0;
  for (const level of levels) {
    const price = number(level.px, "Book price");
    if (buy ? price > limit : price < limit) break;
    const taken = Math.min(remaining, number(level.sz, "Book size"));
    quantity += taken;
    value += taken * price;
    remaining -= taken;
    if (remaining <= 1e-12) break;
  }
  return {
    quantity: Number(quantity.toFixed(12)),
    value,
    cost: (value * costBps) / 10_000,
  };
}
// #endregion

type Executor = (
  snapshot: Snapshot,
  request: SubmitLimitOrderRequest,
  reason: string,
) => Promise<void>;

async function simulate(
  state: State,
  snapshot: Snapshot,
  request: SubmitLimitOrderRequest,
  reason: string,
): Promise<void> {
  const fill = simulateFill(snapshot, request, state.settings.costBps);
  applyFill(state, snapshot.coin, request.side, fill);
  state.executions.push({
    cloid: request.clientOrderId!,
    time: snapshot.time,
    coin: snapshot.coin,
    request,
    reason,
    status: "done",
    ...fill,
    note: "simulated",
  });
}

function midPrice(snapshot: Snapshot): number {
  const bid = number(snapshot.book.levels[0][0]?.px, "Bid");
  const ask = number(snapshot.book.levels[1][0]?.px, "Ask");
  if (bid <= 0 || ask < bid)
    throw new Error("Invalid order book for " + snapshot.coin + ".");
  return (bid + ask) / 2;
}

// #region decisions
export function decision(
  state: State,
  snapshot: Snapshot,
  closeAll = false,
): { side: "buy" | "sell"; closing: boolean; reason: string } | undefined {
  const s = state.settings;
  const coin = snapshot.coin;
  const bid = number(snapshot.book.levels[0][0]?.px, "Bid");
  const ask = number(snapshot.book.levels[1][0]?.px, "Ask");
  state.prices[coin] = midPrice(snapshot);
  if (s.capital - equity(state, s) >= s.maxLoss) state.halted = true;
  const p = state.positions[coin];
  if (p) {
    const direction = Math.sign(p.size);
    const price = p.size > 0 ? bid : ask;
    const t = state.tracking[coin] ?? { opened: snapshot.time, best: price };
    t.best = direction > 0 ? Math.max(t.best, price) : Math.min(t.best, price);
    state.tracking[coin] = t;
    const change = (price / p.entry - 1) * 100 * direction;
    const retracement = ((t.best - price) / t.best) * 100 * direction;
    let signal: Signal | undefined;
    try {
      signal = analyse(snapshot, s);
    } catch {
      // Protective exits still use the current quote.
    }
    const reason = closeAll
      ? "close all"
      : state.halted
        ? "session loss limit"
        : t.exiting ??
          (change <= -s.stop
            ? "stop loss"
            : change >= s.take
              ? "take profit"
              : snapshot.time - t.opened >= s.hold * 1000
                ? "holding time"
                : retracement >= s.trailing &&
                    (t.best / p.entry - 1) * 100 * direction >= s.trailing
                  ? "trailing stop"
                  : signal && signal.direction === -direction
                    ? "opposite signal"
                    : undefined);
    if (!reason) return undefined;
    t.exiting = reason;
    return { side: p.size > 0 ? "sell" : "buy", closing: true, reason };
  }
  delete state.tracking[coin];
  if (closeAll || state.halted) return undefined;
  const previous = state.executions.findLast((e) => e.coin === coin);
  if (previous && snapshot.time - previous.time < s.cooldown * 1000)
    return undefined;
  if (Object.keys(state.positions).length >= s.maxPositions) return undefined;
  const exposed = Object.entries(state.positions).reduce(
    (sum, [c, position]) =>
      sum + Math.abs(position.size) * (state.prices[c] ?? position.entry),
    0,
  );
  if (exposed + s.order > Math.max(0, equity(state, s))) return undefined;
  const signal = analyse(snapshot, s);
  if (signal.direction === 0) return undefined;
  return {
    side: signal.direction > 0 ? "buy" : "sell",
    closing: false,
    reason: signal.reason,
  };
}
// #endregion

async function step(
  state: State,
  market: Market,
  snapshot: Snapshot,
  execute: Executor,
  closeAll = false,
): Promise<void> {
  if (snapshot.time - snapshot.book.time > 15_000) {
    console.error("Skipped stale order book for " + market.coin + ".");
    return;
  }
  const d = decision(state, snapshot, closeAll);
  if (!d) return;
  const s = state.settings;
  const reference = number(
    d.side === "buy"
      ? snapshot.book.levels[1][0]?.px
      : snapshot.book.levels[0][0]?.px,
    "Reference price",
  );
  const position = state.positions[market.coin];
  const size = d.closing
    ? Math.abs(position?.size ?? 0)
    : s.order / (reference * (1 + s.slippage / 100));
  const request = makeOrder(market, d.side, reference, size, d.closing, s);
  if (!request) {
    console.log(
      "Skipped " +
        market.coin +
        ": order is below the minimum value after rounding.",
    );
    return;
  }
  const hadPosition = position !== undefined;
  await execute(snapshot, request, d.reason);
  const after = state.positions[market.coin];
  if (!after) delete state.tracking[market.coin];
  else if (!hadPosition)
    state.tracking[market.coin] = { opened: snapshot.time, best: after.entry };
}

function emptyState(settings: Settings, testnet = false): State {
  return {
    version: 1,
    kind: "scalping",
    mode: "paper",
    testnet,
    account: "",
    settings,
    positions: {},
    prices: {},
    tracking: {},
    realised: 0,
    costs: 0,
    executions: [],
    halted: false,
  };
}

function isTapeTrade(v: unknown): v is TapeTrade {
  return (
    isObject(v) &&
    typeof v.coin === "string" &&
    (v.side === "A" || v.side === "B") &&
    typeof v.px === "string" &&
    typeof v.sz === "string" &&
    typeof v.tid === "number" &&
    typeof v.time === "number" &&
    Number.isFinite(v.time)
  );
}
function isLevel(v: unknown): boolean {
  return (
    isObject(v) &&
    typeof v.px === "string" &&
    typeof v.sz === "string" &&
    Number(v.px) > 0 &&
    Number.isFinite(Number(v.px)) &&
    Number(v.sz) >= 0 &&
    Number.isFinite(Number(v.sz))
  );
}
function isSnapshot(v: unknown): v is Snapshot {
  if (!isObject(v) || !isObject(v.book)) return false;
  const b = v.book;
  return (
    typeof v.time === "number" &&
    Number.isFinite(v.time) &&
    typeof v.coin === "string" &&
    b.coin === v.coin &&
    typeof b.time === "number" &&
    Number.isFinite(b.time) &&
    Array.isArray(b.levels) &&
    b.levels.length === 2 &&
    b.levels.every(
      (side) => Array.isArray(side) && side.length > 0 && side.every(isLevel),
    ) &&
    Array.isArray(v.trades) &&
    v.trades.every(isTapeTrade)
  );
}
interface Header {
  kind: "hyperliquid-scalping-recording";
  testnet: boolean;
  markets: Market[];
}
function isHeader(v: unknown): v is Header {
  return (
    isObject(v) &&
    v.kind === "hyperliquid-scalping-recording" &&
    typeof v.testnet === "boolean" &&
    Array.isArray(v.markets) &&
    v.markets.length > 0 &&
    v.markets.every(
      (m: unknown) =>
        isObject(m) &&
        typeof m.coin === "string" &&
        typeof m.szDecimals === "number" &&
        Number.isInteger(m.szDecimals) &&
        m.szDecimals >= 0 &&
        m.szDecimals <= 6,
    )
  );
}

// #region backtest
export async function backtest(file: string, settings: Settings) {
  const lines = readFileSync(file, "utf8")
    .split("\n")
    .filter((l) => l.trim() !== "");
  const header: unknown = JSON.parse(lines[0] ?? "null");
  if (!isHeader(header))
    throw new Error("Invalid recording header in " + file + ".");
  const state = emptyState(settings, header.testnet);
  const latest = new Map<string, Snapshot>();
  let previous = -Infinity;
  let snapshots = 0;
  let peak = settings.capital;
  let drawdown = 0;
  const markets = new Map(header.markets.map((m) => [m.coin, m]));
  for (let i = 1; i < lines.length; i++) {
    const snapshot: unknown = JSON.parse(lines[i]!);
    if (!isSnapshot(snapshot) || snapshot.time < previous)
      throw new Error("Invalid snapshot on recording line " + (i + 1) + ".");
    previous = snapshot.time;
    if (!settings.coins.includes(snapshot.coin)) continue;
    const market = markets.get(snapshot.coin);
    if (!market)
      throw new Error(
        "Recording has no market details for " + snapshot.coin + ".",
      );
    latest.set(snapshot.coin, snapshot);
    snapshots++;
    await step(state, market, snapshot, (snap, request, reason) =>
      simulate(state, snap, request, reason),
    );
    const value = equity(state, settings);
    peak = Math.max(peak, value);
    drawdown = Math.max(drawdown, peak - value);
  }
  if (snapshots === 0)
    throw new Error(
      "The recording contains no snapshots for the selected markets.",
    );
  return {
    snapshots,
    network: header.testnet ? "Testnet" : "Mainnet",
    orders: state.executions.length,
    filledOrders: state.executions.filter((e) => e.quantity > 0).length,
    realised: state.realised,
    tradingCosts: state.costs,
    sessionValue: equity(state, settings),
    maxDrawdown: drawdown,
    openPositions: state.positions,
    executions: state.executions,
  };
}
// #endregion

function settingKeys(): (keyof Settings)[] {
  return [
    "depth",
    "window",
    "imbalance",
    "flow",
    "minVolume",
    "maxSpread",
    "order",
    "capital",
    "maxPositions",
    "stop",
    "take",
    "trailing",
    "hold",
    "cooldown",
    "maxLoss",
    "slippage",
    "costBps",
  ];
}
function isState(v: unknown): v is State {
  if (
    !isObject(v) ||
    v.version !== 1 ||
    v.kind !== "scalping" ||
    (v.mode !== "paper" && v.mode !== "live") ||
    typeof v.testnet !== "boolean" ||
    typeof v.account !== "string" ||
    !isObject(v.settings) ||
    !Array.isArray(v.settings.coins) ||
    !v.settings.coins.every((c: unknown) => typeof c === "string") ||
    !isObject(v.positions) ||
    !isObject(v.prices) ||
    !isObject(v.tracking) ||
    !Array.isArray(v.executions) ||
    typeof v.realised !== "number" ||
    typeof v.costs !== "number" ||
    typeof v.halted !== "boolean"
  )
    return false;
  const s = v.settings;
  return settingKeys().every(
    (key) => typeof s[key] === "number" && Number.isFinite(s[key]),
  );
}
function load(file: string): State {
  const v: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (!isState(v)) throw new Error("Invalid scalping session file: " + file);
  return v;
}
function printState(state: State): void {
  console.log(
    JSON.stringify(
      {
        mode: state.mode,
        network: state.testnet ? "Testnet" : "Mainnet",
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
function printSignals(signals: Signal[]): void {
  console.table(
    signals.map((s) => ({
      coin: s.coin,
      bid: s.bid,
      ask: s.ask,
      spreadBps: s.spreadBps.toFixed(2),
      bookImbalance: s.bookImbalance.toFixed(3),
      tradeImbalance: s.tradeImbalance.toFixed(3),
      volume: s.volume.toFixed(2),
      vwap: s.vwap === null ? "" : s.vwap.toFixed(4),
      signal: s.reason,
    })),
  );
}

function compact(t: Trade): TapeTrade {
  return {
    coin: t.coin,
    side: t.side,
    px: t.px,
    sz: t.sz,
    tid: t.tid,
    time: t.time,
  };
}
function mergeTrades(
  existing: TapeTrade[],
  incoming: TapeTrade[],
  window: number,
  now: number,
): TapeTrade[] {
  const map = new Map<string, TapeTrade>();
  for (const t of [...existing, ...incoming]) {
    if (t.time >= now - window * 1000)
      map.set(t.coin + ":" + t.time + ":" + t.tid, t);
  }
  return [...map.values()].sort((a, b) => a.time - b.time);
}
async function restSnapshot(
  client: RestClient,
  coin: string,
): Promise<Snapshot> {
  const [book, trades] = await Promise.all([
    client.getOrderBook({ coin }),
    client.getRecentTrades({ coin }),
  ]);
  return { time: Date.now(), coin, book, trades: trades.map(compact) };
}

const ranges = {
  depth: [5, 1, 20],
  window: [15, 1, 300],
  imbalance: [0.2, 0, 1],
  flow: [0.2, 0, 1],
  "min-volume": [100, 0, 1_000_000_000],
  "max-spread": [5, 0.01, 1000],
  order: [50, 11, 1_000_000],
  capital: [1000, 11, 100_000_000],
  "max-positions": [2, 1, 10],
  stop: [0.3, 0.01, 20],
  take: [0.5, 0.01, 50],
  trailing: [0.2, 0.01, 20],
  hold: [120, 1, 86_400],
  cooldown: [30, 0, 86_400],
  "max-loss": [20, 0.01, 100_000_000],
  slippage: [0.1, 0.01, 5],
  "cost-bps": [4.5, 0, 100],
} as const;

export async function main(args = process.argv.slice(2)): Promise<void> {
  const settingOptions = Object.fromEntries(
    Object.keys(ranges).map((key) => [key, { type: "string" as const }]),
  );
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {
      ...settingOptions,
      coins: { type: "string" },
      state: { type: "string" },
      record: { type: "string" },
      input: { type: "string" },
      out: { type: "string" },
      minutes: { type: "string" },
      poll: { type: "string" },
      testnet: { type: "boolean" },
      mainnet: { type: "boolean" },
      execute: { type: "boolean" },
      recover: { type: "boolean" },
    },
  });
  const parsed = new Map<string, unknown>(Object.entries(values));
  const str = (name: string): string | undefined => {
    const value = parsed.get(name);
    return typeof value === "string" ? value : undefined;
  };
  const flag = (name: string): boolean => parsed.get(name) === true;
  const command = positionals[0] ?? "scan";
  if (
    positionals.length > 1 ||
    ![
      "scan",
      "watch",
      "backtest",
      "paper",
      "trade",
      "status",
      "close",
    ].includes(command)
  )
    throw new Error(
      "Choose scan, watch, backtest, paper, trade, status or close.",
    );
  if (flag("testnet") && flag("mainnet"))
    throw new Error("Choose either --testnet or --mainnet.");
  const minutes = bounded(str("minutes"), 10, "minutes", 0.01, 10_080);
  const poll = bounded(str("poll"), 2, "poll", 1, 60);
  const opt = (name: keyof typeof ranges): number => {
    const [fallback, min, max] = ranges[name];
    return bounded(
      str(name),
      fallback,
      name,
      min,
      max,
      name === "depth" || name === "max-positions",
    );
  };
  const coins = (str("coins") ?? "BTC,ETH,SOL").split(",").map((c) => c.trim());
  if (
    coins.length < 1 ||
    coins.length > 10 ||
    new Set(coins).size !== coins.length ||
    coins.some((c) => !/^[A-Za-z0-9]+$/.test(c))
  )
    throw new Error(
      "Use --coins with 1 to 10 different default perpetual market names.",
    );
  const settings: Settings = {
    coins,
    depth: opt("depth"),
    window: opt("window"),
    imbalance: opt("imbalance"),
    flow: opt("flow"),
    minVolume: opt("min-volume"),
    maxSpread: opt("max-spread"),
    order: opt("order"),
    capital: opt("capital"),
    maxPositions: opt("max-positions"),
    stop: opt("stop"),
    take: opt("take"),
    trailing: opt("trailing"),
    hold: opt("hold"),
    cooldown: opt("cooldown"),
    maxLoss: opt("max-loss"),
    slippage: opt("slippage"),
    costBps: opt("cost-bps"),
  };
  const recording = str("record");
  if (recording && !["watch", "paper", "trade"].includes(command))
    throw new Error("--record works with watch, paper or trade.");

  if (command === "backtest") {
    const input = str("input");
    if (!input)
      throw new Error("Add --input with a recording created by --record.");
    const result = await backtest(input, settings);
    const { executions, ...summary } = result;
    console.log(JSON.stringify(summary, null, 2));
    const out = str("out");
    if (out) save(out, { settings, ...summary, executions });
    return;
  }

  if (command === "scan" || command === "watch") {
    const testnet = flag("testnet");
    const client = new RestClient({ testnet });
    const markets = await loadMarkets(client, coins);
    if (command === "scan") {
      const signals: Signal[] = [];
      for (const coin of coins)
        signals.push(analyse(await restSnapshot(client, coin), settings));
      printSignals(signals);
      return;
    }
    await streamSession(
      client,
      markets,
      settings,
      testnet,
      minutes,
      poll,
      recording,
    );
    return;
  }

  const mode = command === "paper" ? "paper" : "live";
  const testnet = flag("testnet");
  const file =
    str("state") ??
    "hyperliquid-scalping-" +
      mode +
      "-" +
      (testnet ? "testnet" : "mainnet") +
      ".json";
  if (recording && resolve(recording) === resolve(file))
    throw new Error("Use different files for the recording and the session.");
  const preview =
    (command === "trade" || command === "close") && !flag("execute");
  const readonly = preview || (command === "status" && !flag("recover"));

  const run = async (): Promise<void> => {
    let state: State;
    if (existsSync(file)) {
      state = load(file);
      if ((command === "paper" || command === "trade") && state.mode !== mode)
        throw new Error("The session file belongs to a different mode.");
      if (
        (flag("testnet") && !state.testnet) ||
        (flag("mainnet") && state.testnet)
      )
        throw new Error("The selected network differs from the saved session.");
      if (
        [...Object.keys(ranges), "coins"].some((name) =>
          Object.hasOwn(values, name),
        )
      )
        throw new Error(
          "A resumed session uses its saved settings. Omit configuration options or use a new --state file.",
        );
      const account = process.env.HYPERLIQUID_ACCOUNT_ADDRESS;
      if (
        state.mode === "live" &&
        account &&
        account.toLowerCase() !== state.account
      )
        throw new Error(
          "HYPERLIQUID_ACCOUNT_ADDRESS differs from the saved session.",
        );
    } else {
      if (command === "status" || command === "close")
        throw new Error("Session file not found: " + file);
      const account =
        mode === "live"
          ? required("HYPERLIQUID_ACCOUNT_ADDRESS").toLowerCase()
          : "";
      if (mode === "live" && !/^0x[0-9a-f]{40}$/.test(account))
        throw new Error("Invalid HYPERLIQUID_ACCOUNT_ADDRESS.");
      state = emptyState(settings, testnet);
      state.mode = mode;
      state.account = account;
    }
    const executing = state.mode === "live" && !preview && command !== "status";
    if (executing && !flag("testnet") && !flag("mainnet"))
      throw new Error("Add --testnet or --mainnet to send orders.");
    const client = new RestClient({
      testnet: state.testnet,
      ...(state.account ? { accountAddress: state.account } : {}),
      ...(executing
        ? { privateKey: required("HYPERLIQUID_API_WALLET_KEY") }
        : {}),
    });
    if (command === "status") {
      if (flag("recover")) {
        if (state.mode !== "live")
          throw new Error("--recover is for live sessions.");
        if (state.executions.some((e) => e.status === "pending")) {
          const pending = state.executions.filter(
            (e) => e.status === "pending",
          );
          await settle(client, state, file);
          repairTracking(state, pending);
          save(file, state);
        }
      }
      printState(state);
      return;
    }
    const markets = await loadMarkets(client, state.settings.coins);
    const pending = state.executions.filter((e) => e.status === "pending");
    await settle(client, state, file);
    if (pending.length > 0) {
      repairTracking(state, pending);
      save(file, state);
    }
    if (state.mode === "live") await checkAccount(client, state);
    const execute: Executor = async (snapshot, request, reason) => {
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
        const pendingBefore = state.executions.length;
        try {
          await sendOrder(client, state, file, request, reason);
        } finally {
          repairTracking(
            state,
            state.executions
              .slice(pendingBefore)
              .filter(
                (e) =>
                  e.status === "done" &&
                  e.note !== undefined &&
                  !e.note.startsWith("Rejected:"),
              ),
          );
        }
      } else {
        await simulate(state, snapshot, request, reason);
        console.log(
          JSON.stringify({
            simulated: true,
            coin: request.symbol,
            side: request.side,
            filled: state.executions.at(-1)?.quantity,
            value: state.executions.at(-1)?.value,
            reason,
          }),
        );
      }
      save(file, state);
    };

    if (preview || command === "close") {
      const snapshots: Snapshot[] = [];
      for (const m of markets)
        snapshots.push(await restSnapshot(client, m.coin));
      for (const snapshot of snapshots)
        state.prices[snapshot.coin] = midPrice(snapshot);
      if (command === "close" && !preview) {
        state.halted = true;
        save(file, state);
      }
      for (let i = 0; i < markets.length; i++) {
        await step(
          state,
          markets[i]!,
          snapshots[i]!,
          execute,
          command === "close",
        );
      }
      if (!preview) save(file, state);
      printState(state);
      if (preview) console.log("Preview complete. No orders were sent.");
      return;
    }

    save(file, state);
    if (state.halted && Object.keys(state.positions).length === 0) {
      printState(state);
      return;
    }
    try {
      await streamSession(
        client,
        markets,
        state.settings,
        state.testnet,
        minutes,
        poll,
        recording,
        async (snapshots, stopped) => {
          for (const snapshot of snapshots) {
            if (snapshot.time - snapshot.book.time <= 15_000)
              state.prices[snapshot.coin] = midPrice(snapshot);
          }
          if (
            state.settings.capital - equity(state, state.settings) >=
            state.settings.maxLoss
          )
            state.halted = true;
          for (const snapshot of snapshots) {
            if (stopped()) break;
            const market = markets.find((m) => m.coin === snapshot.coin);
            if (market) {
              await step(state, market, snapshot, execute);
            }
          }
          save(file, state);
          return !(state.halted && Object.keys(state.positions).length === 0);
        },
      );
    } finally {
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

function repairTracking(state: State, executions: Execution[]): void {
  for (const coin of Object.keys(state.tracking)) {
    if (!state.positions[coin]) delete state.tracking[coin];
  }
  for (const e of executions) {
    const p = state.positions[e.coin];
    if (
      p &&
      e.status === "done" &&
      e.quantity > 0 &&
      !e.request.reduceOnly &&
      !state.tracking[e.coin]
    )
      state.tracking[e.coin] = { opened: e.time, best: p.entry };
  }
}

async function streamSession(
  client: RestClient,
  markets: Market[],
  settings: Settings,
  testnet: boolean,
  minutes: number,
  poll: number,
  recording: string | undefined,
  onCycle?: (snapshots: Snapshot[], stopped: () => boolean) => Promise<boolean>,
): Promise<void> {
  const controller = new AbortController();
  let wake = () => {};
  const stop = () => {
    controller.abort();
    wake();
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  const timer = setTimeout(stop, minutes * 60_000);
  const stream = new WebsocketClient({ testnet });
  const books = new Map<string, OrderBookResponse>();
  const tapes = new Map<string, TapeTrade[]>();
  let recordingFd: number | undefined;
  let lastPrint = 0;
  stream.on("exception", (event) => console.error("WebSocket error:", event));
  stream.on("message", (event) => {
    if (event.channel === "l2Book") {
      const book = event.data;
      if (!settings.coins.includes(book.coin)) return;
      const old = books.get(book.coin);
      if (!old || book.time >= old.time) books.set(book.coin, book);
    } else if (event.channel === "trades") {
      for (const trade of event.data) {
        if (!settings.coins.includes(trade.coin)) continue;
        tapes.set(
          trade.coin,
          mergeTrades(
            tapes.get(trade.coin) ?? [],
            [compact(trade)],
            settings.window,
            Date.now(),
          ),
        );
      }
    }
  });
  try {
    if (recording) {
      recordingFd = openSync(recording, "wx", 0o600);
      const header: Header = {
        kind: "hyperliquid-scalping-recording",
        testnet,
        markets,
      };
      appendFileSync(recordingFd, JSON.stringify(header) + "\n");
    }
    await stream.subscribe(
      markets.flatMap((m) => [
        { type: "l2Book" as const, coin: m.coin },
        { type: "trades" as const, coin: m.coin },
      ]),
    );
    while (!controller.signal.aborted) {
      await new Promise<void>((done) => {
        const wait = setTimeout(done, poll * 1000);
        wake = () => {
          clearTimeout(wait);
          done();
        };
      });
      if (controller.signal.aborted) break;
      const snapshots: Snapshot[] = [];
      for (const m of markets) {
        let book = books.get(m.coin);
        if (!book || Date.now() - book.time > 10_000) {
          book = await client.getOrderBook({ coin: m.coin });
          const current = books.get(m.coin);
          if (!current || book.time >= current.time) books.set(m.coin, book);
          else book = current;
        }
        if (!book.levels[0][0] || !book.levels[1][0]) {
          console.error("Skipped empty order book for " + m.coin + ".");
          continue;
        }
        const time = Date.now();
        const trades = mergeTrades(
          tapes.get(m.coin) ?? [],
          [],
          settings.window,
          time,
        ).filter((t) => t.time <= time);
        tapes.set(m.coin, trades);
        snapshots.push({ time, coin: m.coin, book, trades });
      }
      if (recordingFd !== undefined) {
        for (const snapshot of snapshots)
          appendFileSync(recordingFd, JSON.stringify(snapshot) + "\n");
      }
      if (!onCycle || Date.now() - lastPrint >= 10_000) {
        const signals: Signal[] = [];
        for (const snapshot of snapshots) {
          try {
            signals.push(analyse(snapshot, settings));
          } catch (error) {
            console.error(errorText(error));
          }
        }
        if (signals.length > 0) printSignals(signals);
        lastPrint = Date.now();
      }
      if (
        onCycle &&
        !(await onCycle(snapshots, () => controller.signal.aborted))
      )
        break;
    }
  } finally {
    clearTimeout(timer);
    stream.closeAll();
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
    if (recordingFd !== undefined) closeSync(recordingFd);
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
