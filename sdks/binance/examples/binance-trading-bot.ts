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
  MainClient,
  WebsocketClient,
  type Kline,
  type SpotOrder,
  type SymbolExchangeInfo,
} from "binance";

const periods = {
  "1m": 60_000,
  "5m": 300_000,
  "15m": 900_000,
  "1h": 3_600_000,
  "4h": 14_400_000,
  "1d": 86_400_000,
} as const;
type Interval = keyof typeof periods;
type Rule = "trend" | "breakout" | "rsi";
type Environment = "mainnet" | "testnet" | "demo";
type Decision = "buy" | "sell" | "hold";

interface Bar {
  time: number;
  closeTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
}
interface Holding {
  quantity: number;
  entry: number;
  peak: number;
  cost: number;
}
interface Pending {
  clientId: string;
  side: "BUY" | "SELL";
  quantity: string;
  price: string;
  reason: string;
}
interface Market {
  lastCandle: number;
  holding?: Holding;
  pending?: Pending;
  dust: number;
}
interface Event {
  time: string;
  symbol: string;
  side: "BUY" | "SELL";
  quantity: number;
  price: number;
  reason: string;
  clientId: string;
}
interface State {
  scope: string;
  cash: number;
  markets: Record<string, Market>;
  events: Event[];
  day: string;
  dayEquity: number;
  otherCommissions: Record<string, number>;
}
interface Config {
  symbols: string[];
  interval: Interval;
  rule: Rule;
  fast: number;
  slow: number;
  orderValue: number;
  capital: number;
  maxPositions: number;
  stop: number;
  target: number;
  trailing: number;
  slippage: number;
  costBps: number;
  dailyLoss: number;
}

function record(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function number(v: unknown, name: string): number {
  const n =
    typeof v === "number" || (typeof v === "string" && v.trim() !== "")
      ? Number(v)
      : NaN;
  if (!Number.isFinite(n)) throw new Error(name + " must be a finite number.");
  return n;
}
function clean(v: string): string {
  return v.includes(".") ? v.replace(/0+$/, "").replace(/\.$/, "") : v;
}
function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
function write(file: string, value: string): void {
  const temp = file + "." + process.pid + ".tmp";
  writeFileSync(temp, value, { mode: 0o600 });
  renameSync(temp, file);
}
function bar(bars: Bar[], i: number): Bar {
  const b = bars[i];
  if (!b) throw new Error("Missing candle at index " + i + ".");
  return b;
}

// #region signals
export function candlesFrom(
  rows: Kline[],
  interval: Interval,
  now = Date.now(),
): Bar[] {
  const result = new Map<number, Bar>();
  for (const row of rows) {
    if (row[6] >= now) continue;
    const b: Bar = {
      time: row[0],
      closeTime: row[6],
      open: number(row[1], "Open"),
      high: number(row[2], "High"),
      low: number(row[3], "Low"),
      close: number(row[4], "Close"),
    };
    if (
      b.low <= 0 ||
      b.high < Math.max(b.open, b.close) ||
      b.low > Math.min(b.open, b.close)
    ) {
      throw new Error("Binance returned an invalid candle.");
    }
    result.set(b.time, b);
  }
  const bars = [...result.values()].sort((a, b) => a.time - b.time);
  for (let i = 1; i < bars.length; i++) {
    if (bar(bars, i).time - bar(bars, i - 1).time !== periods[interval]) {
      throw new Error("Binance candle history contains a gap.");
    }
  }
  return bars;
}

export function average(bars: Bar[], end: number, length: number): number {
  if (end + 1 < length)
    throw new Error("Not enough candles for the indicator.");
  let sum = 0;
  for (let i = end - length + 1; i <= end; i++) sum += bar(bars, i).close;
  return sum / length;
}

export function rsi(bars: Bar[], end: number, length = 14): number {
  if (end < length) throw new Error("Not enough candles for RSI.");
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= end; i++) {
    const change = bar(bars, i).close - bar(bars, i - 1).close;
    const up = Math.max(change, 0);
    const down = Math.max(-change, 0);
    if (i <= length) {
      gain += up / length;
      loss += down / length;
    } else {
      gain = (gain * (length - 1) + up) / length;
      loss = (loss * (length - 1) + down) / length;
    }
  }
  if (loss === 0) return gain === 0 ? 50 : 100;
  return 100 - 100 / (1 + gain / loss);
}

export function decision(
  bars: Bar[],
  end: number,
  c: Config,
  holding: boolean,
): Decision {
  if (end + 1 < c.slow + 1) throw new Error("Not enough closed candles.");
  if (c.rule === "trend") {
    return average(bars, end, c.fast) > average(bars, end, c.slow)
      ? "buy"
      : "sell";
  }
  if (c.rule === "breakout") {
    const previous = bars.slice(end - c.slow, end);
    const close = bar(bars, end).close;
    if (!holding && close > Math.max(...previous.map((b) => b.high)))
      return "buy";
    if (
      holding &&
      close < Math.min(...bars.slice(end - c.fast, end).map((b) => b.low))
    )
      return "sell";
    return "hold";
  }
  const value = rsi(bars, end);
  if (!holding && value <= 30) return "buy";
  if (holding && value >= 50) return "sell";
  return "hold";
}

export function exitReason(
  h: Holding,
  price: number,
  c: Config,
): string | undefined {
  if (price <= h.entry * (1 - c.stop / 100)) return "stop loss";
  if (price >= h.entry * (1 + c.target / 100)) return "take profit";
  if (c.trailing > 0 && price <= h.peak * (1 - c.trailing / 100))
    return "trailing stop";
  return undefined;
}
// #endregion

// #region filters
export function rounded(value: number, stepText: string, up = false): string {
  const step = number(stepText, "Filter step");
  const text = clean(stepText);
  if (step === 0) return clean(value.toFixed(10));
  const decimals = Math.min(12, text.split(".")[1]?.length ?? 0);
  const ratio = Number((value / step).toFixed(8));
  const units = up ? Math.ceil(ratio) : Math.floor(ratio);
  return clean((units * step).toFixed(decimals));
}

export function prepareOrder(
  info: SymbolExchangeInfo,
  side: "BUY" | "SELL",
  current: number,
  amount: number,
  c: Config,
): Pending | undefined {
  if (
    info.status !== "TRADING" ||
    !info.isSpotTradingAllowed ||
    !info.orderTypes.includes("LIMIT")
  ) {
    throw new Error(info.symbol + " is not available for Spot limit orders.");
  }
  const priceFilter = info.filters.find((f) => f.filterType === "PRICE_FILTER");
  const lot = info.filters.find((f) => f.filterType === "LOT_SIZE");
  if (
    !priceFilter ||
    priceFilter.filterType !== "PRICE_FILTER" ||
    !lot ||
    lot.filterType !== "LOT_SIZE"
  ) {
    throw new Error(
      "Missing price or quantity filters for " + info.symbol + ".",
    );
  }
  const price = rounded(
    current * (side === "BUY" ? 1 + c.slippage / 100 : 1 - c.slippage / 100),
    String(priceFilter.tickSize),
    side === "SELL",
  );
  const p = Number(price);
  if (
    p <= 0 ||
    p < Number(priceFilter.minPrice) ||
    (Number(priceFilter.maxPrice) > 0 && p > Number(priceFilter.maxPrice))
  ) {
    throw new Error(
      "Price is outside the Binance price filter for " + info.symbol + ".",
    );
  }
  const quantity = rounded(
    side === "BUY" ? amount / p : amount,
    String(lot.stepSize),
  );
  const q = Number(quantity);
  const value = p * q;
  if (
    q <= 0 ||
    q < Number(lot.minQty) ||
    (Number(lot.maxQty) > 0 && q > Number(lot.maxQty))
  ) {
    return undefined;
  }
  for (const f of info.filters) {
    if (
      (f.filterType === "NOTIONAL" || f.filterType === "MIN_NOTIONAL") &&
      value < Number(f.minNotional)
    ) {
      return undefined;
    }
    if (f.filterType === "NOTIONAL" && value > Number(f.maxNotional)) {
      throw new Error(
        "Order exceeds the maximum notional value for " + info.symbol + ".",
      );
    }
  }
  return {
    clientId: "siebly-" + randomUUID().replace(/-/g, ""),
    side,
    quantity,
    price,
    reason: "",
  };
}
// #endregion

// #region backtest
export function backtest(info: SymbolExchangeInfo, bars: Bar[], c: Config) {
  let cash = c.capital / c.symbols.length;
  const initial = cash;
  let holding: Holding | undefined;
  let peak = initial;
  let maxDrawdown = 0;
  const trades: Event[] = [];
  const cost = c.costBps / 10_000;

  function execute(
    side: "BUY" | "SELL",
    reference: number,
    reason: string,
    time: number,
  ) {
    const order = prepareOrder(
      info,
      side,
      reference,
      side === "BUY"
        ? Math.min(c.orderValue, cash / (1 + cost))
        : holding?.quantity ?? 0,
      c,
    );
    if (!order) return;
    const price =
      reference *
      (side === "BUY" ? 1 + c.slippage / 100 : 1 - c.slippage / 100);
    const quantity = Number(order.quantity);
    const value = quantity * price;
    if (side === "BUY") {
      const spent = value * (1 + cost);
      if (spent > cash + 1e-8) return;
      cash -= spent;
      holding = { quantity, entry: price, peak: price, cost: spent };
    } else if (holding) {
      cash += value * (1 - cost);
      holding = undefined;
    }
    trades.push({
      time: new Date(time).toISOString(),
      symbol: info.symbol,
      side,
      quantity,
      price,
      reason,
      clientId: "",
    });
  }

  for (let i = c.slow; i < bars.length - 1; i++) {
    const next = bar(bars, i + 1);
    const signal = decision(bars, i, c, holding !== undefined);
    if (holding && signal === "sell")
      execute("SELL", next.open, "signal", next.time);
    else if (!holding && signal === "buy")
      execute("BUY", next.open, "signal", next.time);
    if (holding) {
      const h: Holding = holding;
      const stop = Math.max(
        h.entry * (1 - c.stop / 100),
        c.trailing > 0 ? h.peak * (1 - c.trailing / 100) : 0,
      );
      const target = h.entry * (1 + c.target / 100);
      // When a candle reaches both exit levels, simulate the stop first.
      if (next.low <= stop) {
        execute("SELL", Math.min(next.open, stop), "stop", next.closeTime);
      } else if (next.high >= target) {
        execute("SELL", target, "take profit", next.closeTime);
      } else {
        h.peak = Math.max(h.peak, next.high);
      }
    }
    const remaining: Holding | undefined = holding;
    const equity = cash + (remaining ? remaining.quantity * next.close : 0);
    peak = Math.max(peak, equity);
    maxDrawdown = Math.max(maxDrawdown, ((peak - equity) / peak) * 100);
  }
  const last = bars.length - 1;
  const finalPrice = bar(bars, last).close;
  const remaining: Holding | undefined = holding;
  const equity = cash + (remaining ? remaining.quantity * finalPrice : 0);
  return {
    symbol: info.symbol,
    initial,
    finalValue: equity,
    change: equity - initial,
    maxDrawdownPercent: maxDrawdown,
    remainingQuantity: remaining?.quantity ?? 0,
    buyAndHoldValue:
      (initial / bar(bars, Math.min(c.slow + 1, last)).open) * finalPrice,
    trades,
  };
}
// #endregion

function emptyMarket(): Market {
  return { lastCandle: 0, dust: 0 };
}
function terminal(order: SpotOrder): boolean {
  return [
    "FILLED",
    "CANCELED",
    "REJECTED",
    "EXPIRED",
    "EXPIRED_IN_MATCH",
  ].includes(order.status);
}

async function loadBars(
  client: MainClient,
  symbol: string,
  interval: Interval,
  count: number,
): Promise<Bar[]> {
  const rows: Kline[] = [];
  let endTime: number | undefined;
  while (rows.length < count + 1) {
    const limit = Math.min(1000, count + 1 - rows.length);
    const page = await client.getKlines({
      symbol,
      interval,
      limit,
      ...(endTime === undefined ? {} : { endTime }),
    });
    if (page.length === 0) break;
    rows.unshift(...page);
    const first = page[0];
    if (!first) break;
    endTime = first[0] - 1;
    if (page.length < limit) break;
  }
  return candlesFrom(rows, interval).slice(-count);
}
async function ticker(client: MainClient, symbol: string): Promise<number> {
  const result = await client.getSymbolPriceTicker({ symbol });
  if (Array.isArray(result)) throw new Error("Expected one Binance price.");
  const price = number(result.price, "Price");
  if (price <= 0) throw new Error("Invalid Binance price.");
  return price;
}

// #region recovery
export class BinanceTradingBot {
  constructor(
    readonly config: Config,
    readonly market: MainClient,
    readonly trading: MainClient | undefined,
    readonly info: Map<string, SymbolExchangeInfo>,
    readonly state: State,
    readonly file: string,
  ) {}

  save(): void {
    this.state.events = this.state.events.slice(-1000);
    write(this.file, JSON.stringify(this.state, null, 2) + "\n");
  }
  details(symbol: string): { info: SymbolExchangeInfo; state: Market } {
    const info = this.info.get(symbol);
    const state = this.state.markets[symbol];
    if (!info || !state) throw new Error("Unknown symbol " + symbol + ".");
    return { info, state };
  }

  async recover(symbol: string): Promise<void> {
    const { info, state: m } = this.details(symbol);
    const pending = m.pending;
    if (!pending) return;
    if (!this.trading)
      throw new Error("Authenticated client required to recover an order.");
    let order = await this.trading.getOrder({
      symbol,
      origClientOrderId: pending.clientId,
    });
    if (!terminal(order)) {
      try {
        await this.trading.cancelOrder({
          symbol,
          origClientOrderId: pending.clientId,
        });
      } catch (error) {
        console.error("Cancellation request:", errorText(error));
      }
      order = await this.trading.getOrder({
        symbol,
        origClientOrderId: pending.clientId,
      });
    }
    if (!terminal(order))
      throw new Error(
        "Order " + pending.clientId + " is still " + order.status + ".",
      );
    const executed = number(order.executedQty, "Executed quantity");
    const quote = number(order.cummulativeQuoteQty, "Executed quote quantity");
    let baseCost = 0;
    let quoteCost = 0;
    const other: Record<string, number> = {};
    if (executed > 0) {
      const trades = await this.trading.getAccountTradeList({
        symbol,
        orderId: order.orderId,
        limit: 1000,
      });
      const total = trades.reduce(
        (sum, t) => sum + number(t.qty, "Trade quantity"),
        0,
      );
      if (Math.abs(total - executed) > 1e-8) {
        throw new Error(
          "Trade history is incomplete for " +
            pending.clientId +
            ". The order remains pending.",
        );
      }
      for (const t of trades) {
        const cost = number(t.commission, "Trading cost");
        if (t.commissionAsset === info.baseAsset) baseCost += cost;
        else if (t.commissionAsset === info.quoteAsset) quoteCost += cost;
        else other[t.commissionAsset] = (other[t.commissionAsset] ?? 0) + cost;
      }
      const price = quote / executed;
      if (pending.side === "BUY") {
        this.state.cash -= quote + quoteCost;
        m.holding = {
          quantity: executed - baseCost,
          entry: price,
          peak: price,
          cost: quote + quoteCost,
        };
      } else {
        const h = m.holding;
        if (!h) throw new Error("Cannot apply a sale without a saved holding.");
        this.state.cash += quote - quoteCost;
        const left = Number((h.quantity - executed - baseCost).toFixed(10));
        if (left < -1e-8) throw new Error("Sale exceeded the saved holding.");
        delete m.holding;
        if (left > 0 && prepareOrder(info, "SELL", price, left, this.config)) {
          m.holding = {
            quantity: left,
            entry: h.entry,
            peak: h.peak,
            cost: h.cost * (left / h.quantity),
          };
        } else {
          m.dust += Math.max(0, left);
        }
      }
      this.state.events.push({
        time: new Date(order.updateTime).toISOString(),
        symbol,
        side: pending.side,
        quantity: executed,
        price,
        reason: pending.reason,
        clientId: pending.clientId,
      });
    }
    for (const [asset, amount] of Object.entries(other)) {
      this.state.otherCommissions[asset] =
        (this.state.otherCommissions[asset] ?? 0) + amount;
    }
    delete m.pending;
    this.save();
    console.log(
      JSON.stringify({
        symbol,
        event: "order",
        clientId: pending.clientId,
        status: order.status,
        executed,
      }),
    );
  }

  async send(symbol: string, order: Pending, current: number): Promise<void> {
    const { info, state: m } = this.details(symbol);
    const quantity = Number(order.quantity);
    const limitValue = quantity * Number(order.price);
    if (this.trading) {
      const account = await this.trading.getAccountInformation({
        omitZeroBalances: true,
      });
      if (!account.canTrade)
        throw new Error("This Binance account cannot trade.");
      if (String(account.uid ?? "") !== JSON.parse(this.state.scope).account) {
        throw new Error("The Binance account does not match the saved state.");
      }
      const open = await this.trading.getOpenOrders({ symbol });
      if (open.length)
        throw new Error(
          "Existing open orders for " +
            symbol +
            ". Resolve them before continuing.",
        );
      const asset = order.side === "BUY" ? info.quoteAsset : info.baseAsset;
      const available = Number(
        account.balances.find((b) => b.asset === asset)?.free ?? 0,
      );
      const reservedCost =
        order.side === "BUY" ? (limitValue * this.config.costBps) / 10_000 : 0;
      const required =
        order.side === "BUY" ? limitValue + reservedCost : quantity;
      if (available + 1e-10 < required)
        throw new Error("Insufficient free " + asset + " for " + symbol + ".");
      if (order.side === "BUY" && this.state.cash + 1e-8 < required) {
        console.log(
          JSON.stringify({
            symbol,
            event: "skipped",
            reason: "insufficient bot cash",
          }),
        );
        return;
      }
      m.pending = order;
      this.save();
      await this.trading.submitNewOrder({
        symbol,
        side: order.side,
        type: "LIMIT",
        timeInForce: "IOC",
        quantity: order.quantity,
        price: order.price,
        newClientOrderId: order.clientId,
        newOrderRespType: "FULL",
      });
      await this.recover(symbol);
      return;
    }
    const price =
      current *
      (order.side === "BUY"
        ? 1 + this.config.slippage / 100
        : 1 - this.config.slippage / 100);
    const value = quantity * price;
    const cost = (value * this.config.costBps) / 10_000;
    if (order.side === "BUY") {
      if (this.state.cash < value + cost) {
        console.log(
          JSON.stringify({
            symbol,
            event: "skipped",
            reason: "insufficient paper cash",
          }),
        );
        return;
      }
      this.state.cash -= value + cost;
      m.holding = { quantity, entry: price, peak: price, cost: value + cost };
    } else {
      this.state.cash += value - cost;
      m.dust += Math.max(0, (m.holding?.quantity ?? 0) - quantity);
      delete m.holding;
    }
    this.state.events.push({
      time: new Date().toISOString(),
      symbol,
      side: order.side,
      quantity,
      price,
      reason: order.reason,
      clientId: order.clientId,
    });
    this.save();
    console.log(JSON.stringify({ symbol, event: "paper order", ...order }));
  }

  async cycle(stopped: () => boolean = () => false): Promise<void> {
    const c = this.config;
    for (const symbol of c.symbols) await this.recover(symbol);
    const prices = new Map<string, number>();
    for (const symbol of c.symbols)
      prices.set(symbol, await ticker(this.market, symbol));
    let equity = this.state.cash;
    for (const symbol of c.symbols) {
      const { state: m } = this.details(symbol);
      const price = prices.get(symbol);
      if (price === undefined) throw new Error("Missing price for " + symbol);
      equity += ((m.holding?.quantity ?? 0) + m.dust) * price;
    }
    const day = new Date().toISOString().slice(0, 10);
    if (this.state.day !== day) {
      this.state.day = day;
      this.state.dayEquity = equity;
      this.save();
    }
    const paused = equity <= this.state.dayEquity * (1 - c.dailyLoss / 100);

    for (const symbol of c.symbols) {
      if (stopped()) break;
      const { info, state: m } = this.details(symbol);
      const current = prices.get(symbol);
      if (current === undefined) throw new Error("Missing price for " + symbol);
      const bars = await loadBars(
        this.market,
        symbol,
        c.interval,
        Math.max(200, c.slow + 1),
      );
      const index = bars.length - 1;
      const latest = bar(bars, index);
      if (Date.now() - latest.closeTime > periods[c.interval] * 2 + 60_000) {
        throw new Error("Stale candles for " + symbol + ".");
      }
      const fresh = latest.time > m.lastCandle;
      let action: Decision = "hold";
      let reason = "";
      if (m.holding) {
        reason = exitReason(m.holding, current, c) ?? "";
        if (reason) action = "sell";
        else {
          m.holding.peak = Math.max(m.holding.peak, current);
          if (fresh && decision(bars, index, c, true) === "sell") {
            action = "sell";
            reason = "signal";
          }
        }
      } else if (fresh && decision(bars, index, c, false) === "buy") {
        const count = Object.values(this.state.markets).filter(
          (x) => x.holding,
        ).length;
        if (!paused && count < c.maxPositions) {
          action = "buy";
          reason = "signal";
        }
      }
      if (fresh) m.lastCandle = latest.time;
      this.save();

      if (action !== "hold") {
        const side = action === "buy" ? "BUY" : "SELL";
        const amount =
          side === "BUY"
            ? Math.min(
                c.orderValue,
                Math.max(0, this.state.cash) / (1 + c.costBps / 10_000),
              )
            : m.holding?.quantity ?? 0;
        const order = prepareOrder(info, side, current, amount, c);
        if (order) {
          order.reason = reason;
          await this.send(symbol, order, current);
        } else {
          console.log(
            JSON.stringify({
              symbol,
              event: "skipped",
              side,
              reason: "below or outside Binance order filters",
            }),
          );
          if (side === "SELL" && m.holding) {
            m.dust += m.holding.quantity;
            delete m.holding;
            this.save();
          }
        }
      }
      console.log(
        JSON.stringify({
          symbol,
          price: current,
          candle: new Date(latest.time).toISOString(),
          action,
          holding: m.holding?.quantity ?? 0,
          cash: this.state.cash,
          newEntriesPaused: paused,
        }),
      );
    }
  }
}
// #endregion

function isInterval(v: string): v is Interval {
  return Object.keys(periods).includes(v);
}
function isRule(v: string): v is Rule {
  return v === "trend" || v === "breakout" || v === "rsi";
}
function validHolding(v: unknown): boolean {
  return (
    v === undefined ||
    (record(v) &&
      ["quantity", "entry", "peak", "cost"].every(
        (k) => typeof v[k] === "number" && Number.isFinite(v[k]),
      ))
  );
}
function readState(file: string): State {
  const v: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (
    !record(v) ||
    typeof v.scope !== "string" ||
    typeof v.cash !== "number" ||
    !record(v.markets) ||
    !Array.isArray(v.events) ||
    typeof v.day !== "string" ||
    typeof v.dayEquity !== "number" ||
    !record(v.otherCommissions)
  ) {
    throw new Error("Invalid state file: " + file);
  }
  const state: State = {
    scope: v.scope,
    cash: v.cash,
    markets: {},
    events: [],
    day: v.day,
    dayEquity: v.dayEquity,
    otherCommissions: {},
  };
  for (const [symbol, m] of Object.entries(v.markets)) {
    if (
      !record(m) ||
      typeof m.lastCandle !== "number" ||
      typeof m.dust !== "number" ||
      !validHolding(m.holding)
    ) {
      throw new Error("Invalid market state for " + symbol + ".");
    }
    const market: Market = { lastCandle: m.lastCandle, dust: m.dust };
    const h = m.holding;
    if (record(h))
      market.holding = {
        quantity: number(h.quantity, "Holding"),
        entry: number(h.entry, "Entry"),
        peak: number(h.peak, "Peak"),
        cost: number(h.cost, "Cost"),
      };
    const p = m.pending;
    if (p !== undefined) {
      if (
        !record(p) ||
        typeof p.clientId !== "string" ||
        (p.side !== "BUY" && p.side !== "SELL") ||
        typeof p.quantity !== "string" ||
        typeof p.price !== "string" ||
        typeof p.reason !== "string"
      ) {
        throw new Error("Invalid pending order for " + symbol + ".");
      }
      market.pending = {
        clientId: p.clientId,
        side: p.side,
        quantity: p.quantity,
        price: p.price,
        reason: p.reason,
      };
    }
    state.markets[symbol] = market;
  }
  for (const e of v.events) {
    if (
      !record(e) ||
      typeof e.time !== "string" ||
      typeof e.symbol !== "string" ||
      (e.side !== "BUY" && e.side !== "SELL") ||
      typeof e.quantity !== "number" ||
      typeof e.price !== "number" ||
      typeof e.reason !== "string" ||
      typeof e.clientId !== "string"
    ) {
      throw new Error("Invalid event in state file.");
    }
    state.events.push({
      time: e.time,
      symbol: e.symbol,
      side: e.side,
      quantity: e.quantity,
      price: e.price,
      reason: e.reason,
      clientId: e.clientId,
    });
  }
  for (const [asset, amount] of Object.entries(v.otherCommissions)) {
    state.otherCommissions[asset] = number(amount, "Trading cost");
  }
  return state;
}

function csv(events: Event[]): string {
  const keys = [
    "time",
    "symbol",
    "side",
    "quantity",
    "price",
    "reason",
    "clientId",
  ] as const;
  return (
    [
      keys.join(","),
      ...events.map((e) =>
        keys
          .map((k) => '"' + String(e[k]).replace(/"/g, '""') + '"')
          .join(","),
      ),
    ].join("\n") + "\n"
  );
}

export async function main(
  args = process.argv.slice(2),
  injected?: { market: MainClient; trading?: MainClient },
): Promise<void> {
  const { values: v, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      symbols: { type: "string", default: "BTCUSDT,ETHUSDT" },
      interval: { type: "string", default: "1h" },
      rule: { type: "string", default: "trend" },
      fast: { type: "string", default: "9" },
      slow: { type: "string", default: "21" },
      value: { type: "string", default: "50" },
      capital: { type: "string", default: "1000" },
      "max-positions": { type: "string", default: "3" },
      stop: { type: "string", default: "3" },
      target: { type: "string", default: "6" },
      trailing: { type: "string", default: "2" },
      slippage: { type: "string", default: "0.1" },
      "cost-bps": { type: "string", default: "10" },
      "daily-loss": { type: "string", default: "3" },
      count: { type: "string", default: "1000" },
      poll: { type: "string", default: "30" },
      cycles: { type: "string" },
      env: { type: "string", default: "mainnet" },
      state: { type: "string" },
      out: { type: "string" },
      execute: { type: "boolean", default: false },
    },
  });
  const command = positionals[0] ?? "preview";
  if (
    positionals.length > 1 ||
    !["preview", "backtest", "paper", "trade", "status", "recover"].includes(
      command,
    )
  ) {
    throw new Error("Use preview, backtest, paper, trade, status or recover.");
  }
  const env = v.env ?? "mainnet";
  if (env !== "mainnet" && env !== "testnet" && env !== "demo") {
    throw new Error("--env must be mainnet, testnet or demo.");
  }
  const environment: Environment = env;
  const file =
    v.state ??
    (command === "paper"
      ? "binance-bot-paper.json"
      : "binance-bot-" + environment + ".json");
  if (command === "status") {
    const state = readState(file);
    if (v.out) write(v.out, csv(state.events));
    console.log(JSON.stringify(state, null, 2));
    return;
  }
  function opt(
    key: keyof typeof v,
    min: number,
    max: number,
    integer = false,
  ): number {
    const n = number(v[key], "--" + key);
    if (n < min || n > max || (integer && !Number.isInteger(n))) {
      throw new Error(
        "--" +
          key +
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
  const symbols = (v.symbols ?? "")
    .split(",")
    .map((s) => s.trim().toUpperCase());
  if (
    symbols.length < 1 ||
    symbols.length > 5 ||
    new Set(symbols).size !== symbols.length ||
    symbols.some((s) => !/^[A-Z0-9]{3,30}$/.test(s))
  ) {
    throw new Error(
      "Set --symbols to between one and five different Binance Spot symbols.",
    );
  }
  const interval = v.interval ?? "1h";
  const rule = v.rule ?? "trend";
  if (!isInterval(interval)) throw new Error("Unsupported --interval.");
  if (!isRule(rule)) throw new Error("--rule must be trend, breakout or rsi.");
  const c: Config = {
    symbols,
    interval,
    rule,
    fast: opt("fast", 2, 100, true),
    slow: opt("slow", 15, 200, true),
    orderValue: opt("value", 1, 1_000_000),
    capital: opt("capital", 1, 100_000_000),
    maxPositions: opt("max-positions", 1, 5, true),
    stop: opt("stop", 0.1, 50),
    target: opt("target", 0.1, 1000),
    trailing: opt("trailing", 0, 50),
    slippage: opt("slippage", 0, 5),
    costBps: opt("cost-bps", 0, 1000),
    dailyLoss: opt("daily-loss", 0.1, 100),
  };
  if (c.fast >= c.slow) throw new Error("--fast must be smaller than --slow.");
  const count = opt("count", c.slow + 2, 5000, true);
  const poll = opt("poll", 5, 3600);
  const cycles =
    v.cycles === undefined ? Infinity : opt("cycles", 1, 1_000_000, true);
  const network = {
    testnet: environment === "testnet",
    demoTrading: environment === "demo",
  };
  const market =
    injected?.market ?? new MainClient(network, { timeout: 10_000 });
  const info = new Map<string, SymbolExchangeInfo>();
  for (const symbol of symbols) {
    const exchange = await market.getExchangeInfo({ symbol });
    const item = exchange.symbols.find((s) => s.symbol === symbol);
    if (!item) throw new Error("Unknown Binance symbol: " + symbol);
    info.set(symbol, item);
  }
  const details = [...info.values()];
  if (new Set(details.map((i) => i.quoteAsset)).size !== 1) {
    throw new Error("All symbols must use the same quote asset.");
  }
  const bases = details.map((i) => i.baseAsset);
  if (
    new Set(bases).size !== bases.length ||
    details.some((i) => bases.includes(i.quoteAsset))
  ) {
    throw new Error(
      "Use symbols with different base assets, separate from the quote asset.",
    );
  }

  if (command === "preview" || (command === "trade" && !v.execute)) {
    for (const [symbol, item] of info) {
      const bars = await loadBars(
        market,
        symbol,
        c.interval,
        Math.max(200, c.slow + 1),
      );
      const price = await ticker(market, symbol);
      console.log(
        JSON.stringify({
          symbol,
          environment,
          price,
          candle: new Date(bar(bars, bars.length - 1).time).toISOString(),
          trend: decision(
            bars,
            bars.length - 1,
            { ...c, rule: "trend" },
            false,
          ),
          breakout: decision(
            bars,
            bars.length - 1,
            { ...c, rule: "breakout" },
            false,
          ),
          rsi: Number(rsi(bars, bars.length - 1).toFixed(2)),
          selectedRule: c.rule,
          proposedOrder:
            decision(bars, bars.length - 1, c, false) === "buy"
              ? prepareOrder(item, "BUY", price, c.orderValue, c) ?? null
              : null,
          sent: false,
        }),
      );
    }
    return;
  }

  if (command === "backtest") {
    const results: ReturnType<typeof backtest>[] = [];
    for (const [symbol, item] of info) {
      const bars = await loadBars(market, symbol, c.interval, count);
      const result = backtest(item, bars, c);
      results.push(result);
      const { trades, ...summary } = result;
      console.log(
        JSON.stringify(
          { ...summary, candles: bars.length, orders: trades.length },
          null,
          2,
        ),
      );
    }
    if (v.out) {
      write(v.out + ".json", JSON.stringify(results, null, 2) + "\n");
      write(
        v.out + ".csv",
        csv(
          results
            .flatMap((r) => r.trades)
            .sort((a, b) => a.time.localeCompare(b.time)),
        ),
      );
    }
    return;
  }

  let trading: MainClient | undefined;
  let accountId = "";
  if (command === "trade" || command === "recover") {
    if (!v.execute)
      throw new Error(
        "Add --execute to send orders or recover pending orders.",
      );
    if (injected?.trading) trading = injected.trading;
    else {
      const api_key = process.env.BINANCE_API_KEY;
      const api_secret = process.env.BINANCE_API_SECRET;
      if (!api_key || !api_secret)
        throw new Error("Set BINANCE_API_KEY and BINANCE_API_SECRET.");
      trading = new MainClient(
        { ...network, api_key, api_secret },
        { timeout: 10_000 },
      );
    }
    const account = await trading.getAccountInformation({
      omitZeroBalances: true,
    });
    if (account.uid === undefined)
      throw new Error("Binance did not return an account identifier.");
    accountId = String(account.uid);
  } else if (v.execute) {
    throw new Error("--execute is only valid with trade or recover.");
  }

  const lock = file + ".lock";
  const fd = openSync(lock, "wx", 0o600);
  writeFileSync(fd, String(process.pid));
  let ws: WebsocketClient | undefined;
  let stopping = false;
  let wake: (() => void) | undefined;
  let triggered = false;
  const stop = () => {
    stopping = true;
    wake?.();
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try {
    const scope = JSON.stringify({
      mode: command === "paper" ? "paper" : "trade",
      environment,
      account: accountId,
      config: c,
    });
    let state: State;
    if (existsSync(file)) {
      state = readState(file);
      if (state.scope !== scope)
        throw new Error(
          "Saved state uses different settings. Use another --state path.",
        );
    } else {
      if (command === "recover")
        throw new Error("No saved state to recover: " + file);
      state = {
        scope,
        cash: c.capital,
        markets: Object.fromEntries(symbols.map((s) => [s, emptyMarket()])),
        events: [],
        day: new Date().toISOString().slice(0, 10),
        dayEquity: c.capital,
        otherCommissions: {},
      };
      if (trading) {
        const account = await trading.getAccountInformation({
          omitZeroBalances: true,
        });
        for (const item of details) {
          const balance = account.balances.find(
            (b) => b.asset === item.baseAsset,
          );
          if (balance && Number(balance.free) + Number(balance.locked) > 0) {
            throw new Error(
              "Existing " +
                item.baseAsset +
                " balance. Start with a dedicated account or choose another symbol.",
            );
          }
        }
        const quote = details[0]?.quoteAsset;
        const cash = Number(
          account.balances.find((b) => b.asset === quote)?.free ?? 0,
        );
        if (cash < c.capital)
          throw new Error("Free " + quote + " balance is less than --capital.");
      }
      write(file, JSON.stringify(state, null, 2) + "\n");
    }
    const bot = new BinanceTradingBot(c, market, trading, info, state, file);
    if (command === "recover") {
      for (const symbol of symbols) await bot.recover(symbol);
      console.log("Pending orders recovered.");
      return;
    }
    if (cycles > 1 && !injected) {
      ws = new WebsocketClient(network);
      ws.on("message", (message: unknown) => {
        if (!record(message) || message.e !== "kline" || !record(message.k))
          return;
        if (
          message.k.x === true &&
          typeof message.s === "string" &&
          symbols.includes(message.s) &&
          message.k.i === c.interval
        ) {
          triggered = true;
          wake?.();
        }
      });
      ws.on("exception", (error: unknown) =>
        console.error("WebSocket:", errorText(error)),
      );
      ws.on("reconnected", () => {
        triggered = true;
        wake?.();
      });
      for (const symbol of symbols)
        await ws.subscribeSpotKline(symbol, c.interval);
    }
    for (let cycle = 0; cycle < cycles && !stopping; cycle++) {
      triggered = false;
      await bot.cycle(() => stopping);
      if (stopping || cycle + 1 >= cycles) break;
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          wake = undefined;
          resolve();
        };
        const timer = setTimeout(done, poll * 1000);
        wake = done;
        if (triggered || stopping) done();
      });
    }
  } finally {
    ws?.closeAll();
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    closeSync(fd);
    unlinkSync(lock);
  }
}

if (
  /^binance-trading-bot\.(ts|mts|js|mjs)$/.test(
    (process.argv[1] ?? "").split(/[\\/]/).pop() ?? "",
  )
) {
  main().catch((error: unknown) => {
    console.error(errorText(error));
    process.exitCode = 1;
  });
}
