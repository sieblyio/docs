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
import { basename } from "node:path";
import { parseArgs } from "node:util";
import {
  RestClient,
  WebsocketClient,
  type CurrencyPair,
  type SpotCandle,
  type SpotHistoricTradeRecord,
  type SpotOrder,
  type SubmitSpotOrderReq,
} from "gateio-api";

const intervals = {
  "1m": 60,
  "5m": 300,
  "15m": 900,
  "30m": 1800,
  "1h": 3600,
  "4h": 14400,
  "1d": 86400,
} as const;
type Interval = keyof typeof intervals;

export interface Settings {
  pairs: string[];
  interval: Interval;
  fast: number;
  slow: number;
  order: number;
  capital: number;
  stop: number;
  take: number;
  maxLoss: number;
  slippage: number;
  maxSpread: number;
  costBps: number;
}
export interface Market {
  pair: string;
  base: string;
  priceDecimals: number;
  amountDecimals: number;
  minBase: number;
  minQuote: number;
  maxBase: number;
  maxQuote: number;
}
export interface Bar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}
interface Holding {
  quantity: number;
  cost: number;
  entry: number;
  dust: boolean;
}
interface Execution {
  clientId: string;
  orderId?: string;
  pair: string;
  request: SubmitSpotOrderReq;
  reason: string;
  status: "pending" | "done";
  quantity: number;
  value: number;
  costs: Record<string, number>;
  note?: string;
}
interface Book {
  cash: number;
  holdings: Record<string, Holding>;
  prices: Record<string, number>;
  realised: number;
}
export interface State extends Book {
  version: 1;
  mode: "paper" | "live";
  testnet: boolean;
  keyId: string;
  settings: Settings;
  lastCandle: Record<string, number>;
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
function floor(n: number, digits: number): string {
  const f = 10 ** digits;
  return decimal(Math.max(0, Math.floor(n * f + 1e-8)) / f, digits);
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
function credentialNames(testnet: boolean): [string, string] {
  return testnet
    ? ["GATEIO_TESTNET_API_KEY", "GATEIO_TESTNET_API_SECRET"]
    : ["GATEIO_API_KEY", "GATEIO_API_SECRET"];
}

// #region data
export async function loadMarkets(
  client: Pick<RestClient, "getSpotCurrencyPair">,
  pairs: string[],
): Promise<Market[]> {
  const markets: Market[] = [];
  for (const pair of pairs) {
    const p: CurrencyPair = await client.getSpotCurrencyPair({
      currency_pair: pair,
    });
    if (
      p.id !== pair ||
      p.quote !== "USDT" ||
      !p.base ||
      p.trade_status !== "tradable"
    ) {
      throw new Error(
        pair + " is not a tradable USDT Spot pair on this network.",
      );
    }
    if (p.precision === undefined || p.amount_precision === undefined)
      throw new Error("Missing precision for " + pair + ".");
    markets.push({
      pair,
      base: p.base,
      priceDecimals: p.precision,
      amountDecimals: p.amount_precision,
      minBase: number(p.min_base_amount ?? "0", "Minimum quantity"),
      minQuote: number(p.min_quote_amount ?? "0", "Minimum order value"),
      maxBase: number(p.max_base_amount || "0", "Maximum quantity") || Infinity,
      maxQuote:
        number(p.max_quote_amount || "0", "Maximum order value") || Infinity,
    });
  }
  return markets;
}

export function closedBars(
  raw: SpotCandle[],
  interval: Interval,
  now = Date.now(),
): Bar[] {
  const ms = intervals[interval] * 1000;
  const bars = new Map<number, Bar>();
  for (const [time, , close, high, low, open, , closed] of raw) {
    const start = number(time, "Candle time") * 1000;
    if (!closed || start + ms > now) continue;
    const b = {
      time: start,
      open: number(open, "Open"),
      high: number(high, "High"),
      low: number(low, "Low"),
      close: number(close, "Close"),
    };
    if (Math.min(b.open, b.high, b.low, b.close) <= 0)
      throw new Error("Candle prices must be positive.");
    bars.set(start, b);
  }
  const sorted = [...bars.values()].sort((a, b) => a.time - b.time);
  for (let i = sorted.length - 1; i > 0; i--) {
    if (sorted[i]!.time - sorted[i - 1]!.time !== ms) return sorted.slice(i);
  }
  return sorted;
}

export async function loadBars(
  client: Pick<RestClient, "getSpotCandles">,
  pair: string,
  s: Settings,
  count: number,
): Promise<Bar[]> {
  const raw = await client.getSpotCandles({
    currency_pair: pair,
    interval: s.interval,
    limit: Math.min(1000, count + 1),
  });
  const bars = closedBars(raw, s.interval).slice(-count);
  if (bars.length < s.slow + 1)
    throw new Error("Not enough continuous closed candles for " + pair + ".");
  return bars;
}

export interface Quote {
  bid: number;
  ask: number;
  spread: number;
}
export async function loadQuote(
  client: Pick<RestClient, "getSpotOrderBook">,
  pair: string,
): Promise<Quote> {
  const book = await client.getSpotOrderBook({ currency_pair: pair, limit: 5 });
  if (!book.bids[0] || !book.asks[0])
    throw new Error("Empty order book for " + pair + ".");
  const bid = number(book.bids[0][0], "Bid");
  const ask = number(book.asks[0][0], "Ask");
  if (bid <= 0 || ask < bid)
    throw new Error("Invalid order book for " + pair + ".");
  if (Date.now() - book.current > 60_000)
    throw new Error("Stale order book for " + pair + ".");
  return { bid, ask, spread: ((ask - bid) / ((ask + bid) / 2)) * 100 };
}
// #endregion

// #region signals
export interface Signal {
  side: "buy" | "sell" | "none";
  fast: number;
  slow: number;
}
export function signalAt(bars: Bar[], end: number, s: Settings): Signal {
  if (end < s.slow)
    throw new Error("Not enough candles to calculate a crossover.");
  const average = (last: number, period: number): number => {
    let sum = 0;
    for (let i = last - period + 1; i <= last; i++) sum += bars[i]!.close;
    return sum / period;
  };
  const fast = average(end, s.fast);
  const slow = average(end, s.slow);
  const previousFast = average(end - 1, s.fast);
  const previousSlow = average(end - 1, s.slow);
  const side =
    previousFast <= previousSlow && fast > slow
      ? "buy"
      : previousFast >= previousSlow && fast < slow
        ? "sell"
        : "none";
  return { side, fast, slow };
}

export function exitReason(
  h: Holding,
  price: number,
  s: Settings,
): string | undefined {
  if (h.dust || h.quantity <= 0) return undefined;
  const change = (price / h.entry - 1) * 100;
  if (change <= -s.stop) return "stop";
  if (change >= s.take) return "take";
  return undefined;
}
// #endregion

// #region orders
export function makeOrder(
  m: Market,
  side: "buy" | "sell",
  q: Quote,
  b: Book,
  s: Settings,
): SubmitSpotOrderReq | undefined {
  const f = 10 ** m.priceDecimals;
  const raw =
    side === "buy"
      ? q.ask * (1 + s.slippage / 100)
      : q.bid * (1 - s.slippage / 100);
  const scaled = Number((raw * f).toFixed(6));
  const price = decimal(
    (side === "buy" ? Math.floor(scaled) : Math.ceil(scaled)) / f,
    m.priceDecimals,
  );
  const p = Number(price);
  if (p <= 0) return undefined;
  let amount: number;
  if (side === "buy") {
    const h = b.holdings[m.pair];
    if (h && h.quantity > 0 && !h.dust) return undefined;
    const reserve = s.costBps / 10_000;
    // Reserve at least 0.5% of live USDT for trading costs charged in USDT.
    const available = Math.max(0, b.cash) / p;
    const budget = Math.min(
      s.order,
      m.maxQuote,
      (available * p) / (1 + Math.max(reserve, 0.005)),
    );
    amount = Math.min(budget / p, m.maxBase);
  } else {
    const h = b.holdings[m.pair];
    if (!h || h.quantity <= 0 || h.dust) return undefined;
    amount = Math.min(h.quantity, m.maxBase, m.maxQuote / p);
  }
  const quantity = floor(amount, m.amountDecimals);
  const n = Number(quantity);
  if (n <= 0 || n < m.minBase || n * p < m.minQuote) return undefined;
  return {
    currency_pair: m.pair,
    account: "spot",
    type: "limit",
    side,
    amount: quantity,
    price,
    time_in_force: "ioc",
    auto_borrow: false,
    text: "t-" + randomBytes(14).toString("hex"),
  };
}
// #endregion

interface FillCosts {
  [currency: string]: number;
}

function recordFill(
  b: Book,
  m: Market,
  side: "buy" | "sell",
  quantity: number,
  value: number,
  costs: FillCosts,
): void {
  if (quantity === 0) return;
  for (const [currency, cost] of Object.entries(costs)) {
    if (cost !== 0 && currency !== m.base && currency !== "USDT") {
      throw new Error(
        "Unsupported trading cost currency " +
          currency +
          " for " +
          m.pair +
          ".",
      );
    }
  }
  const baseCost = costs[m.base] ?? 0;
  const quoteCost = costs.USDT ?? 0;
  const h = b.holdings[m.pair];
  if (side === "buy") {
    const received = quantity - baseCost;
    if (received <= 0)
      throw new Error("Invalid received quantity for " + m.pair + ".");
    b.cash -= value + quoteCost;
    const oldQuantity = h?.quantity ?? 0;
    const oldCost = h?.cost ?? 0;
    const total = oldQuantity + received;
    const cost = oldCost + value + quoteCost;
    b.holdings[m.pair] = {
      quantity: total,
      cost,
      entry: cost / total,
      dust: false,
    };
  } else {
    if (!h) throw new Error("No saved holding for " + m.pair + ".");
    const removed = quantity + baseCost;
    if (removed > h.quantity + 1e-8)
      throw new Error("Sale exceeds the saved holding for " + m.pair + ".");
    const fraction = Math.min(1, removed / h.quantity);
    const cost = h.cost * fraction;
    b.cash += value - quoteCost;
    b.realised += value - quoteCost - cost;
    const remaining = Math.max(0, h.quantity - removed);
    if (remaining < 1e-12) delete b.holdings[m.pair];
    else {
      const price = value / quantity;
      const dust =
        remaining < m.minBase ||
        remaining * price < m.minQuote ||
        Number(floor(remaining, m.amountDecimals)) === 0;
      b.holdings[m.pair] = {
        quantity: remaining,
        cost: h.cost - cost,
        entry: h.entry,
        dust,
      };
    }
  }
  b.prices[m.pair] = value / quantity;
}

export function equity(b: Book): number {
  return Object.entries(b.holdings).reduce(
    (sum, [pair, h]) => sum + h.quantity * (b.prices[pair] ?? h.entry),
    b.cash,
  );
}

function simulatedFill(
  b: Book,
  m: Market,
  order: SubmitSpotOrderReq,
  price: number,
  s: Settings,
): { quantity: number; value: number; costs: FillCosts } {
  const quantity = Number(order.amount);
  const value = quantity * price;
  const costs = { USDT: (value * s.costBps) / 10_000 };
  recordFill(b, m, order.side, quantity, value, costs);
  return { quantity, value, costs };
}

// #region backtest
export function backtest(
  data: Map<string, Bar[]>,
  markets: Market[],
  s: Settings,
) {
  const b: Book = { cash: s.capital, holdings: {}, prices: {}, realised: 0 };
  const times = [
    ...new Set([...data.values()].flatMap((bars) => bars.map((c) => c.time))),
  ].sort((a, b) => a - b);
  const indices = new Map(
    [...data].map(([pair, bars]) => [
      pair,
      new Map(bars.map((c, i) => [c.time, i])),
    ]),
  );
  const trades: {
    time: number;
    pair: string;
    side: "buy" | "sell";
    amount: string;
    price: number;
    reason: string;
  }[] = [];
  let peak = s.capital;
  let drawdown = 0;
  let halted = false;

  function trade(
    m: Market,
    side: "buy" | "sell",
    raw: number,
    time: number,
    reason: string,
  ): void {
    const order = makeOrder(m, side, { bid: raw, ask: raw, spread: 0 }, b, s);
    if (!order) return;
    const price =
      raw * (side === "buy" ? 1 + s.slippage / 100 : 1 - s.slippage / 100);
    simulatedFill(b, m, order, price, s);
    trades.push({
      time,
      pair: m.pair,
      side,
      amount: order.amount,
      price,
      reason,
    });
  }

  for (const time of times) {
    for (const m of markets) {
      const bars = data.get(m.pair)!;
      const i = indices.get(m.pair)!.get(time);
      if (i === undefined) continue;
      const c = bars[i]!;
      b.prices[m.pair] = c.open;
      if (i <= s.slow) continue;
      const signal = signalAt(bars, i - 1, s);
      const h = b.holdings[m.pair];
      if (h && !h.dust) {
        const reason = halted
          ? "session loss limit"
          : exitReason(h, c.open, s) ??
            (signal.side === "sell" ? "crossover" : undefined);
        if (reason) trade(m, "sell", c.open, time, reason);
      } else if (!halted && signal.side === "buy") {
        trade(m, "buy", c.open, time, "crossover");
      }
      const active = b.holdings[m.pair];
      if (active && !active.dust) {
        const stop = active.entry * (1 - s.stop / 100);
        const take = active.entry * (1 + s.take / 100);
        if (c.low <= stop)
          trade(m, "sell", Math.min(c.open, stop), time, "stop");
        else if (c.high >= take) trade(m, "sell", take, time, "take");
      }
      b.prices[m.pair] = c.close;
    }
    const value = equity(b);
    peak = Math.max(peak, value);
    drawdown = Math.max(drawdown, ((peak - value) / peak) * 100);
    if (s.capital - value >= s.maxLoss) halted = true;
  }
  for (const m of markets) {
    const price = b.prices[m.pair];
    const h = b.holdings[m.pair];
    if (price !== undefined && h && !h.dust)
      trade(m, "sell", price, times.at(-1)!, "end");
  }
  const final = equity(b);
  peak = Math.max(peak, final);
  drawdown = Math.max(drawdown, ((peak - final) / peak) * 100);
  return {
    finalValue: Number(final.toFixed(4)),
    cash: Number(b.cash.toFixed(4)),
    realised: Number(b.realised.toFixed(4)),
    maxDrawdownPercent: Number(drawdown.toFixed(4)),
    orders: trades.length,
    remainingHoldings: Object.keys(b.holdings),
    halted,
    trades,
  };
}
// #endregion

// #region live
export type TradingClient = Pick<
  RestClient,
  | "getSpotCandles"
  | "getSpotOrderBook"
  | "getSpotAccounts"
  | "getSpotOrders"
  | "submitSpotOrder"
  | "getSpotOrder"
  | "getSpotTradingHistory"
>;

export async function settle(
  client: TradingClient,
  state: State,
  markets: Market[],
  file: string,
  attempts = 1,
): Promise<void> {
  for (const e of state.executions) {
    if (e.status !== "pending") continue;
    let failure: unknown;
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (attempt > 0) await delay(1000);
      try {
        const order: SpotOrder = await client.getSpotOrder({
          currency_pair: e.pair,
          order_id: e.orderId ?? e.clientId,
          account: "spot",
        });
        if (
          !order.id ||
          order.currency_pair !== e.pair ||
          order.side !== e.request.side
        ) {
          throw new Error("Order details differ from the saved order.");
        }
        if (order.text !== e.clientId)
          throw new Error("Order client ID differs from the saved order.");
        e.orderId = order.id;
        save(file, state);
        if (order.status !== "closed" && order.status !== "cancelled") {
          throw new Error("Order " + order.id + " is not finished.");
        }
        const remaining =
          order.status === "closed" && order.left === undefined
            ? 0
            : number(order.left, "Remaining quantity");
        const quantity = Math.max(
          0,
          Number(
            (number(order.amount, "Order quantity") - remaining).toFixed(12),
          ),
        );
        const trades: SpotHistoricTradeRecord[] = [];
        if (quantity > 0) {
          for (let page = 1; ; page++) {
            if (page > 10)
              throw new Error(
                "Too many trade pages for order " + order.id + ".",
              );
            const batch = await client.getSpotTradingHistory({
              currency_pair: e.pair,
              order_id: order.id,
              account: "spot",
              limit: 100,
              page,
            });
            trades.push(...batch);
            if (batch.length < 100) break;
          }
        }
        const unique = [
          ...new Map(
            trades
              .filter(
                (t) => t.order_id === order.id && t.currency_pair === e.pair,
              )
              .map((t) => [t.id, t]),
          ).values(),
        ];
        const filled = unique.reduce(
          (sum, t) => sum + number(t.amount, "Fill quantity"),
          0,
        );
        if (Math.abs(filled - quantity) > 1e-8)
          throw new Error("Fills for order " + order.id + " are incomplete.");
        const value = unique.reduce(
          (sum, t) =>
            sum +
            number(t.amount, "Fill quantity") * number(t.price, "Fill price"),
          0,
        );
        const costs: FillCosts = {};
        for (const t of unique) {
          const cost = number(t.fee || "0", "Trading cost");
          if (
            number(t.point_fee || "0", "Points cost") !== 0 ||
            number(t.gt_fee || "0", "GT cost") !== 0
          ) {
            throw new Error(
              "Order " +
                order.id +
                " paid trading costs in GT or points. Reconcile this session manually.",
            );
          }
          if (cost !== 0)
            costs[t.fee_currency] = (costs[t.fee_currency] ?? 0) + cost;
        }
        const m = markets.find((x) => x.pair === e.pair);
        if (!m) throw new Error("Unknown pair " + e.pair + ".");
        const copy: Book = structuredClone({
          cash: state.cash,
          holdings: state.holdings,
          prices: state.prices,
          realised: state.realised,
        });
        recordFill(copy, m, e.request.side, quantity, value, costs);
        Object.assign(state, copy);
        Object.assign(e, {
          status: "done",
          quantity,
          value,
          costs,
          note: order.status,
        });
        save(file, state);
        console.log(
          JSON.stringify({
            pair: e.pair,
            side: e.request.side,
            filled: quantity,
            status: order.status,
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
  markets: Market[],
): Promise<Map<string, number>> {
  const balances = await client.getSpotAccounts();
  const available = new Map(
    balances.map((b) => [
      b.currency,
      number(b.available, b.currency + " balance"),
    ]),
  );
  for (const m of markets) {
    const open = await client.getSpotOrders({
      currency_pair: m.pair,
      status: "open",
      account: "spot",
      limit: 100,
    });
    if (open.length > 0)
      throw new Error(
        "There are open orders for " +
          m.pair +
          ". Manage them before running this session.",
      );
    const held = state.holdings[m.pair]?.quantity ?? 0;
    if ((available.get(m.base) ?? 0) + 1e-8 < held) {
      throw new Error(
        "Available " +
          m.base +
          " is less than the quantity recorded by this session.",
      );
    }
  }
  return available;
}

export async function sendOrder(
  client: TradingClient,
  state: State,
  markets: Market[],
  file: string,
  request: SubmitSpotOrderReq,
  reason: string,
): Promise<void> {
  if (state.executions.some((e) => e.status === "pending"))
    throw new Error("Recover the pending order first.");
  const available = await checkAccount(client, state, markets);
  const m = markets.find((x) => x.pair === request.currency_pair);
  if (!m || !request.text || !request.price) throw new Error("Invalid order.");
  const requiredBalance =
    request.side === "buy"
      ? Number(request.amount) *
        Number(request.price) *
        (1 + Math.max(state.settings.costBps / 10_000, 0.005))
      : Number(request.amount);
  const currency = request.side === "buy" ? "USDT" : m.base;
  if ((available.get(currency) ?? 0) + 1e-8 < requiredBalance) {
    throw new Error(
      "Insufficient available " + currency + " for " + m.pair + ".",
    );
  }
  state.executions.push({
    clientId: request.text,
    pair: m.pair,
    request,
    reason,
    status: "pending",
    quantity: 0,
    value: 0,
    costs: {},
  });
  save(file, state);
  const e = state.executions.at(-1)!;
  try {
    const response = await client.submitSpotOrder({
      ...request,
      action_mode: "FULL",
    });
    if (response.id) {
      e.orderId = response.id;
      save(file, state);
    }
  } catch (error) {
    throw new Error(
      errorText(error) + " The order remains pending. Run status --recover.",
    );
  }
  await settle(client, state, markets, file, 4);
}
// #endregion

async function transact(
  client: TradingClient,
  state: State,
  markets: Market[],
  file: string,
  m: Market,
  request: SubmitSpotOrderReq,
  price: number,
  reason: string,
  preview: boolean,
): Promise<void> {
  if (preview) {
    console.log(
      JSON.stringify({
        preview: true,
        reason,
        order: { ...request, text: undefined },
      }),
    );
  } else if (state.mode === "live") {
    await sendOrder(client, state, markets, file, request, reason);
  } else {
    const fill = simulatedFill(state, m, request, price, state.settings);
    state.executions.push({
      clientId: request.text!,
      pair: m.pair,
      request,
      reason,
      status: "done",
      ...fill,
      note: "simulated",
    });
    save(file, state);
    console.log(
      JSON.stringify({
        simulated: true,
        pair: m.pair,
        side: request.side,
        amount: request.amount,
        price,
        reason,
      }),
    );
  }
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
  if (!preview) await settle(client, state, markets, file);
  if (state.mode === "live") await checkAccount(client, state, markets);
  const snapshots = [];
  for (const m of markets) {
    const q = await loadQuote(client, m.pair);
    const bars = closeAll ? [] : await loadBars(client, m.pair, s, s.slow + 5);
    state.prices[m.pair] = q.bid;
    snapshots.push({ m, q, bars });
  }
  if (s.capital - equity(state) >= s.maxLoss) state.halted = true;

  // Sell first so that completed sales make USDT available for purchases.
  const actions: {
    m: Market;
    q: Quote;
    side: "buy" | "sell";
    reason: string;
  }[] = [];
  for (const { m, q, bars } of snapshots) {
    const latest = bars.at(-1);
    const fresh =
      latest !== undefined && latest.time > (state.lastCandle[m.pair] ?? -1);
    const signal =
      latest && fresh ? signalAt(bars, bars.length - 1, s) : undefined;
    const h = state.holdings[m.pair];
    if (closeAll) {
      if (h && !h.dust)
        actions.push({ m, q, side: "sell", reason: "close all" });
    } else if (h && !h.dust) {
      const previousExit = state.executions
        .filter((e) => e.pair === m.pair)
        .at(-1);
      const reason = state.halted
        ? "session loss limit"
        : exitReason(h, q.bid, s) ??
          (previousExit?.request.side === "sell"
            ? "remaining sale"
            : undefined) ??
          (signal?.side === "sell" ? "crossover" : undefined);
      if (reason) actions.push({ m, q, side: "sell", reason });
    } else if (!state.halted && signal?.side === "buy") {
      if (
        latest &&
        Date.now() - latest.time > 3 * intervals[s.interval] * 1000
      ) {
        throw new Error("Closed candles for " + m.pair + " are stale.");
      }
      actions.push({ m, q, side: "buy", reason: "crossover" });
    }
  }
  actions.sort((a, b) => Number(a.side === "buy") - Number(b.side === "buy"));
  const skipped = new Set<string>();
  for (const a of actions) {
    if (stopped()) return;
    if (a.q.spread > s.maxSpread) {
      console.log(
        "Skipped " + a.m.pair + ": spread is " + a.q.spread.toFixed(3) + "%.",
      );
      skipped.add(a.m.pair);
      continue;
    }
    const request = makeOrder(a.m, a.side, a.q, state, s);
    if (request) {
      await transact(
        client,
        state,
        markets,
        file,
        a.m,
        request,
        a.side === "buy" ? a.q.ask : a.q.bid,
        a.reason,
        preview,
      );
    } else {
      console.log(
        "Skipped " +
          a.m.pair +
          ": " +
          a.side +
          " order is outside the pair's limits or available USDT.",
      );
    }
  }
  if (!preview) {
    for (const { m, bars } of snapshots) {
      const latest = bars.at(-1);
      if (latest && !skipped.has(m.pair))
        state.lastCandle[m.pair] = latest.time;
    }
    save(file, state);
  }
  if (state.halted && !closeAll)
    console.log("Session halted. No new positions will be opened.");
}

export function newState(
  settings: Settings,
  mode: "paper" | "live",
  testnet: boolean,
  keyId = "",
): State {
  return {
    version: 1,
    mode,
    testnet,
    keyId,
    settings,
    cash: settings.capital,
    holdings: {},
    prices: {},
    realised: 0,
    lastCandle: {},
    executions: [],
    halted: false,
  };
}

function isState(v: unknown): v is State {
  if (
    !isObject(v) ||
    v.version !== 1 ||
    (v.mode !== "paper" && v.mode !== "live") ||
    typeof v.testnet !== "boolean" ||
    typeof v.keyId !== "string" ||
    !isObject(v.settings) ||
    !Array.isArray(v.settings.pairs) ||
    !isObject(v.holdings) ||
    !isObject(v.prices) ||
    !isObject(v.lastCandle) ||
    !Array.isArray(v.executions) ||
    typeof v.cash !== "number" ||
    typeof v.realised !== "number" ||
    typeof v.halted !== "boolean"
  )
    return false;
  const s = v.settings;
  if (typeof s.interval !== "string" || !isInterval(s.interval)) return false;
  return [
    "fast",
    "slow",
    "order",
    "capital",
    "stop",
    "take",
    "maxLoss",
    "slippage",
    "maxSpread",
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
        network: state.testnet ? "TestNet" : "production",
        cash: state.cash,
        holdings: state.holdings,
        realised: state.realised,
        sessionValue: equity(state),
        pending: state.executions
          .filter((e) => e.status === "pending")
          .map((e) => e.clientId),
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
      pairs: { type: "string" },
      interval: { type: "string" },
      fast: { type: "string" },
      slow: { type: "string" },
      order: { type: "string" },
      capital: { type: "string" },
      stop: { type: "string" },
      take: { type: "string" },
      "max-loss": { type: "string" },
      slippage: { type: "string" },
      "max-spread": { type: "string" },
      "cost-bps": { type: "string" },
      candles: { type: "string" },
      state: { type: "string" },
      out: { type: "string" },
      minutes: { type: "string" },
      poll: { type: "string" },
      once: { type: "boolean" },
      testnet: { type: "boolean" },
      production: { type: "boolean" },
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
  if (v.testnet && v.production)
    throw new Error("Choose either --testnet or --production.");
  const minutes = bounded(v.minutes, 60, "minutes", 0.01, 10_080);
  const poll = bounded(v.poll, 30, "poll", 5, 3600);
  const count = bounded(v.candles, 720, "candles", 10, 999, true);
  const interval = v.interval ?? "1h";
  if (!isInterval(interval))
    throw new Error("--interval must be 1m, 5m, 15m, 30m, 1h, 4h or 1d.");
  const pairs = (v.pairs ?? "BTC_USDT,ETH_USDT")
    .split(",")
    .map((p) => p.trim().toUpperCase());
  if (
    pairs.length < 1 ||
    pairs.length > 10 ||
    new Set(pairs).size !== pairs.length ||
    pairs.some((p) => !/^[A-Z0-9]+_USDT$/.test(p))
  ) {
    throw new Error(
      "Use --pairs with 1 to 10 different USDT pairs, such as BTC_USDT,ETH_USDT.",
    );
  }
  const settings: Settings = {
    pairs,
    interval,
    fast: bounded(v.fast, 9, "fast", 2, 200, true),
    slow: bounded(v.slow, 21, "slow", 3, 400, true),
    order: bounded(v.order, 50, "order", 1, 1_000_000),
    capital: bounded(v.capital, 1000, "capital", 1, 100_000_000),
    stop: bounded(v.stop, 2, "stop", 0.1, 50),
    take: bounded(v.take, 4, "take", 0.1, 100),
    maxLoss: bounded(v["max-loss"], 100, "max-loss", 0.01, 100_000_000),
    slippage: bounded(v.slippage, 0.2, "slippage", 0, 5),
    maxSpread: bounded(v["max-spread"], 0.5, "max-spread", 0.01, 10),
    costBps: bounded(v["cost-bps"], 20, "cost-bps", 0, 200),
  };
  if (settings.fast >= settings.slow)
    throw new Error("--fast must be smaller than --slow.");

  if (command === "scan" || command === "backtest") {
    const client = new RestClient({ useTestnet: v.testnet ?? false });
    const markets = await loadMarkets(client, pairs);
    const data = new Map<string, Bar[]>();
    if (command === "backtest" && count <= settings.slow + 1)
      throw new Error("--candles must exceed --slow by at least two.");
    for (const m of markets)
      data.set(
        m.pair,
        await loadBars(
          client,
          m.pair,
          settings,
          command === "backtest" ? count : settings.slow + 5,
        ),
      );
    if (command === "scan") {
      const rows = [];
      for (const m of markets) {
        const bars = data.get(m.pair)!;
        const signal = signalAt(bars, bars.length - 1, settings);
        const q = await loadQuote(client, m.pair);
        rows.push({
          pair: m.pair,
          closedAt: new Date(
            bars.at(-1)!.time + intervals[interval] * 1000,
          ).toISOString(),
          close: bars.at(-1)!.close,
          fast: Number(signal.fast.toPrecision(7)),
          slow: Number(signal.slow.toPrecision(7)),
          signal: signal.side,
          bid: q.bid,
          ask: q.ask,
          spreadPercent: Number(q.spread.toFixed(3)),
        });
      }
      console.table(rows);
      return;
    }
    const { trades, ...summary } = backtest(data, markets, settings);
    console.table([
      summary.remainingHoldings.length
        ? { ...summary, remainingHoldings: summary.remainingHoldings.join(",") }
        : { ...summary, remainingHoldings: "" },
    ]);
    if (v.out)
      save(v.out, { settings, testnet: v.testnet ?? false, summary, trades });
    return;
  }

  const file =
    v.state ??
    (command === "paper"
      ? "gateio-trading-paper.json"
      : "gateio-trading-live.json");
  const preview = (command === "trade" || command === "close") && !v.execute;
  const run = async (): Promise<void> => {
    let state: State;
    const exists = existsSync(file);
    if (exists) {
      state = load(file);
      if (
        (command === "paper" || command === "trade") &&
        state.mode !== (command === "paper" ? "paper" : "live")
      ) {
        throw new Error("The session file belongs to a different mode.");
      }
      if ((v.testnet && !state.testnet) || (v.production && state.testnet)) {
        throw new Error("The selected network differs from the saved session.");
      }
      const names = [
        "pairs",
        "interval",
        "fast",
        "slow",
        "order",
        "capital",
        "stop",
        "take",
        "max-loss",
        "slippage",
        "max-spread",
        "cost-bps",
      ];
      if (names.some((name) => Object.hasOwn(v, name))) {
        throw new Error(
          "A resumed session uses its saved settings. Omit configuration options or use a new --state file.",
        );
      }
    } else {
      if (command === "status" || command === "close")
        throw new Error("Session file not found: " + file);
      const testnet = v.testnet ?? false;
      state = newState(
        settings,
        command === "paper" ? "paper" : "live",
        testnet,
      );
    }
    let client: RestClient;
    if (state.mode === "live") {
      const [keyName, secretName] = credentialNames(state.testnet);
      const apiKey = required(keyName);
      const keyId = createHash("sha256").update(apiKey).digest("hex");
      if (state.keyId && state.keyId !== keyId)
        throw new Error(
          "The API key differs from the key used to create this session.",
        );
      state.keyId = keyId;
      if (!preview && command !== "status" && !v.testnet && !v.production) {
        throw new Error("Add --testnet or --production to send orders.");
      }
      client = new RestClient({
        apiKey,
        apiSecret: required(secretName),
        useTestnet: state.testnet,
      });
    } else {
      client = new RestClient({ useTestnet: state.testnet });
    }
    if (command === "status" && !v.recover) {
      printState(state);
      return;
    }
    const markets = await loadMarkets(client, state.settings.pairs);
    if (command === "status") {
      if (state.mode !== "live")
        throw new Error("--recover is for live sessions.");
      await settle(client, state, markets, file);
      printState(state);
      return;
    }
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
    const stream = new WebsocketClient({ useTestnet: state.testnet });
    const seen = new Map<string, number>();
    stream.on("exception", () =>
      console.error(
        "WebSocket error. The bot will check again at the next polling interval.",
      ),
    );
    stream.on("response", (message: unknown) => {
      if (isObject(message) && message.error)
        console.error(
          "WebSocket subscription rejected:",
          JSON.stringify(message.error),
        );
    });
    stream.on("update", (message: unknown) => {
      if (
        !isObject(message) ||
        message.channel !== "spot.candlesticks" ||
        !isObject(message.result)
      )
        return;
      const d = message.result;
      if (typeof d.n !== "string") return;
      const pair = state.settings.pairs.find(
        (p) => d.n === state.settings.interval + "_" + p,
      );
      if (!pair) return;
      const time = Number(d.t);
      if (!Number.isFinite(time)) return;
      const previous = seen.get(pair);
      seen.set(pair, time);
      if (previous !== undefined && time > previous) {
        notified = true;
        wake?.();
      }
    });
    try {
      if (!v.once) {
        stream.subscribe(
          state.settings.pairs.map((pair) => ({
            topic: "spot.candlesticks",
            payload: [state.settings.interval, pair],
          })),
          "spotV4",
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
          (state.halted && Object.values(state.holdings).every((h) => h.dust))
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

if (/^gateio-trading-bot\.(ts|mts|js|mjs)$/.test(basename(process.argv[1] ?? ""))) {
  main().catch((error: unknown) => {
    console.error(errorText(error));
    process.exitCode = 1;
  });
}
