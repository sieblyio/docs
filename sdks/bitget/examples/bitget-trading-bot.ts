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
import { createServer } from "node:http";
import { basename } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
  RestClientV3,
  type CandlestickV3,
  type InstrumentV3,
  type PlaceOrderRequestV3,
} from "bitget-api";

const periods = {
  "1m": { code: "1m", ms: 60_000 },
  "5m": { code: "5m", ms: 300_000 },
  "15m": { code: "15m", ms: 900_000 },
  "1h": { code: "1H", ms: 3_600_000 },
  "4h": { code: "4H", ms: 14_400_000 },
  "1d": { code: "1D", ms: 86_400_000 },
} as const satisfies Record<
  string,
  {
    code: Parameters<RestClientV3["getCandles"]>[0]["interval"];
    ms: number;
  }
>;

export type Interval = keyof typeof periods;
export interface Bar {
  time: number;
  open: number;
  close: number;
}
export type Signal = "buy" | "sell" | "hold";

export interface Config {
  symbols: string[];
  interval: Interval;
  fast: number;
  slow: number;
  orderValue: number;
  maxOrders: number;
  deviation: number;
}

export interface Market {
  symbol: string;
  base: string;
  quote: string;
  priceStep: string;
  quantityStep: string;
  minQuantity: number;
  maxQuantity: number | null;
  minValue: number;
}

export interface SavedOrder {
  request: PlaceOrderRequestV3;
  candle: number;
  createdAt: string;
  status: string;
  orderId: string | null;
  filled: string;
  averagePrice: string | null;
}

export interface State {
  version: 1;
  environment: "demo" | "production";
  symbols: string[];
  interval: Interval;
  fast: number;
  slow: number;
  lastCandle: Record<string, number>;
  orders: SavedOrder[];
}

export type PublicClient = Pick<
  RestClientV3,
  "getInstruments" | "getTickers" | "getCandles"
>;
export type PrivateClient = Pick<
  RestClientV3,
  "getBalances" | "submitNewOrder" | "getOrderInfo" | "cancelOrder"
>;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function checked<T>(response: {
  code: string;
  msg: string;
  data: T;
}): T {
  if (response.code !== "00000") {
    throw new Error("Bitget API error " + response.code + ": " + response.msg);
  }
  if (response.data === null || response.data === undefined) {
    throw new Error("Bitget returned no data.");
  }
  return response.data;
}

function positive(value: string | number, name: string): number {
  const n = Number(value);
  if (
    (typeof value === "string" && value.trim() === "") ||
    !Number.isFinite(n) ||
    n <= 0
  ) {
    throw new Error(name + " must be a positive number.");
  }
  return n;
}

function nonNegative(value: string | number, name: string): number {
  const n = Number(value);
  if (
    (typeof value === "string" && value.trim() === "") ||
    !Number.isFinite(n) ||
    n < 0
  ) {
    throw new Error(name + " must be a non-negative number.");
  }
  return n;
}

// #region precision
const scale = 12;
const factor = 10n ** BigInt(scale);

function toUnits(value: string | number): bigint {
  let source: string;
  if (typeof value === "number") {
    nonNegative(value, "Decimal value");
    source = value.toFixed(scale);
  } else {
    source = value;
  }
  if (!/^\d+(\.\d+)?$/.test(source))
    throw new Error("Invalid decimal value: " + source);
  const [whole = "0", fraction = ""] = source.split(".");
  return (
    BigInt(whole) * factor + BigInt(fraction.slice(0, scale).padEnd(scale, "0"))
  );
}

function fromUnits(value: bigint): string {
  const fraction = (value % factor)
    .toString()
    .padStart(scale, "0")
    .replace(/0+$/, "");
  return (value / factor).toString() + (fraction ? "." + fraction : "");
}

export function roundDown(value: string | number, step: string): string {
  const increment = toUnits(step);
  if (increment === 0n)
    throw new Error("The trading increment must be greater than zero.");
  return fromUnits((toUnits(value) / increment) * increment);
}

function precisionStep(precision: string): string {
  const digits = Number(precision);
  if (!Number.isInteger(digits) || digits < 0 || digits > scale) {
    throw new Error("Bitget returned an unsupported decimal precision.");
  }
  return digits === 0 ? "1" : "0." + "0".repeat(digits - 1) + "1";
}

export async function loadMarket(
  client: PublicClient,
  symbol: string,
): Promise<Market> {
  const rows: InstrumentV3[] = checked(
    await client.getInstruments({ category: "SPOT", symbol }),
  );
  const m = rows.find((row) => row.symbol === symbol);
  if (!m || m.status !== "online")
    throw new Error(symbol + " is not an online Bitget Spot pair.");
  if (m.quoteCoin !== "USDT")
    throw new Error("Use Bitget Spot pairs quoted in USDT.");
  return {
    symbol,
    base: m.baseCoin,
    quote: m.quoteCoin,
    priceStep:
      m.priceMultiplier && Number(m.priceMultiplier) > 0
        ? m.priceMultiplier
        : precisionStep(m.pricePrecision),
    quantityStep:
      m.quantityMultiplier && Number(m.quantityMultiplier) > 0
        ? m.quantityMultiplier
        : precisionStep(m.quantityPrecision),
    minQuantity: Number(m.minOrderQty) || 0,
    maxQuantity: Number(m.maxOrderQty) || null,
    minValue: Number(m.minOrderAmount) || 0,
  };
}
// #endregion precision

// #region signals
export function closedBars(
  rows: CandlestickV3[],
  interval: Interval,
  now = Date.now(),
): Bar[] {
  const duration = periods[interval].ms;
  const bars = new Map<number, Bar>();
  for (const row of rows) {
    const time = positive(row[0], "Candle time");
    if (time + duration > now) continue;
    bars.set(time, {
      time,
      open: positive(row[1], "Candle open"),
      close: positive(row[4], "Candle close"),
    });
  }
  return [...bars.values()].sort((a, b) => a.time - b.time);
}

export async function loadBars(
  client: PublicClient,
  symbol: string,
  interval: Interval,
  now = Date.now(),
): Promise<Bar[]> {
  return closedBars(
    checked(
      await client.getCandles({
        category: "SPOT",
        symbol,
        interval: periods[interval].code,
        limit: "100",
      }),
    ),
    interval,
    now,
  );
}

function average(bars: Bar[], end: number, length: number): number {
  let sum = 0;
  for (let i = end - length + 1; i <= end; i++) {
    const bar = bars[i];
    if (!bar)
      throw new Error("Not enough candles to calculate the moving average.");
    sum += bar.close;
  }
  return sum / length;
}

export function signalAt(
  bars: Bar[],
  end: number,
  config: Pick<Config, "fast" | "slow" | "interval">,
): Signal {
  if (end < config.slow) return "hold";
  const duration = periods[config.interval].ms;
  for (let i = end - config.slow; i < end; i++) {
    const a = bars[i];
    const b = bars[i + 1];
    if (!a || !b || b.time - a.time !== duration) {
      throw new Error("Candle history contains a gap.");
    }
  }
  const previous =
    average(bars, end - 1, config.fast) - average(bars, end - 1, config.slow);
  const current =
    average(bars, end, config.fast) - average(bars, end, config.slow);
  if (previous <= 0 && current > 0) return "buy";
  if (previous >= 0 && current < 0) return "sell";
  return "hold";
}
// #endregion signals

// #region backtest
export function backtest(
  bars: Bar[],
  config: Config,
): {
  candles: number;
  trades: {
    time: string;
    side: "buy" | "sell";
    price: number;
    quantity: number;
  }[];
  cash: number;
  quantity: number;
  equity: number;
} {
  if (bars.length < config.slow + 1)
    throw new Error("Not enough closed candles for a backtest.");
  let cash = config.orderValue * config.maxOrders;
  let quantity = 0;
  const trades: {
    time: string;
    side: "buy" | "sell";
    price: number;
    quantity: number;
  }[] = [];
  for (let i = config.slow; i < bars.length; i++) {
    const signal = signalAt(bars, i, config);
    const next = bars[i + 1];
    if (!next) break;
    if (trades.length >= config.maxOrders) break;
    if (signal === "buy" && quantity === 0 && cash >= config.orderValue) {
      quantity = config.orderValue / next.open;
      cash -= config.orderValue;
      trades.push({
        time: new Date(next.time).toISOString(),
        side: "buy",
        price: next.open,
        quantity,
      });
    } else if (signal === "sell" && quantity > 0) {
      cash += quantity * next.open;
      trades.push({
        time: new Date(next.time).toISOString(),
        side: "sell",
        price: next.open,
        quantity,
      });
      quantity = 0;
    }
  }
  const last = bars[bars.length - 1];
  if (!last) throw new Error("No candles available.");
  return {
    candles: bars.length,
    trades,
    cash,
    quantity,
    equity: cash + quantity * last.close,
  };
}
// #endregion backtest

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function terminal(status: string): boolean {
  return status === "filled" || status === "cancelled";
}

export function inventory(state: State, symbol: string): string {
  let amount = 0n;
  for (const order of state.orders) {
    if (order.request.symbol !== symbol) continue;
    const filled = toUnits(order.filled);
    amount += order.request.side === "buy" ? filled : -filled;
  }
  if (amount < 0n)
    throw new Error(
      "Saved sell quantity exceeds saved buy quantity for " + symbol + ".",
    );
  return fromUnits(amount);
}

export function saveState(path: string, state: State): void {
  const temporary = path + "." + process.pid + ".tmp";
  writeFileSync(temporary, JSON.stringify(state, null, 2) + "\n", {
    mode: 0o600,
  });
  renameSync(temporary, path);
}

export function initialState(config: Config, demo: boolean): State {
  return {
    version: 1,
    environment: demo ? "demo" : "production",
    symbols: [...config.symbols],
    interval: config.interval,
    fast: config.fast,
    slow: config.slow,
    lastCandle: {},
    orders: [],
  };
}

export function readState(
  path: string,
  expected: State,
  allowNew: boolean,
): State {
  if (!existsSync(path)) {
    if (allowNew) return expected;
    throw new Error("State file does not exist: " + path);
  }
  const data: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (
    !record(data) ||
    data.version !== 1 ||
    !Array.isArray(data.symbols) ||
    !Array.isArray(data.orders) ||
    !record(data.lastCandle)
  ) {
    throw new Error("Invalid state file: " + path);
  }
  for (const key of ["environment", "interval", "fast", "slow"] as const) {
    if (data[key] !== expected[key])
      throw new Error(
        "State file has a different " + key + ". Use another --state file.",
      );
  }
  if (JSON.stringify(data.symbols) !== JSON.stringify(expected.symbols)) {
    throw new Error(
      "State file has different symbols. Use another --state file.",
    );
  }
  const lastCandle: Record<string, number> = {};
  for (const [symbol, time] of Object.entries(data.lastCandle)) {
    if (typeof time !== "number" || !Number.isSafeInteger(time))
      throw new Error("Invalid saved candle.");
    lastCandle[symbol] = time;
  }
  const orders: SavedOrder[] = data.orders.map((o: unknown) => {
    if (!record(o) || !record(o.request))
      throw new Error("Invalid saved order.");
    const r = o.request;
    if (
      r.category !== "SPOT" ||
      typeof r.symbol !== "string" ||
      !expected.symbols.includes(r.symbol) ||
      (r.side !== "buy" && r.side !== "sell") ||
      typeof r.qty !== "string" ||
      typeof r.price !== "string" ||
      typeof r.clientOid !== "string" ||
      typeof o.candle !== "number" ||
      typeof o.createdAt !== "string" ||
      typeof o.status !== "string" ||
      typeof o.filled !== "string" ||
      !(o.orderId === null || typeof o.orderId === "string") ||
      !(o.averagePrice === null || typeof o.averagePrice === "string")
    ) {
      throw new Error("Invalid saved order.");
    }
    toUnits(o.filled);
    return {
      request: {
        category: "SPOT",
        symbol: r.symbol,
        side: r.side,
        qty: r.qty,
        price: r.price,
        clientOid: r.clientOid,
        orderType: "limit",
        timeInForce: "ioc",
        autoBorrow: "no",
      },
      candle: o.candle,
      createdAt: o.createdAt,
      status: o.status,
      orderId: o.orderId,
      filled: o.filled,
      averagePrice: o.averagePrice,
    };
  });
  return { ...expected, lastCandle, orders };
}

// #region orders
export interface Quote {
  bid: number;
  ask: number;
  last: number;
}

export function buildOrder(
  market: Market,
  side: "buy" | "sell",
  quote: Quote,
  held: string,
  config: Config,
): PlaceOrderRequestV3 | null {
  const price = roundDown(
    side === "buy"
      ? quote.ask * (1 + config.deviation)
      : quote.bid * (1 - config.deviation),
    market.priceStep,
  );
  const p = positive(price, "Order price");
  let quantity = Number(
    roundDown(
      side === "buy" ? config.orderValue / p : held,
      market.quantityStep,
    ),
  );
  if (
    side === "sell" &&
    market.maxQuantity !== null &&
    quantity > market.maxQuantity
  ) {
    quantity = Number(roundDown(market.maxQuantity, market.quantityStep));
  }
  if (market.maxQuantity !== null && quantity > market.maxQuantity) {
    throw new Error(
      "Order quantity exceeds the Bitget maximum for " + market.symbol + ".",
    );
  }
  if (
    quantity <= 0 ||
    quantity < market.minQuantity ||
    quantity * p < market.minValue
  )
    return null;
  return {
    category: "SPOT",
    symbol: market.symbol,
    side,
    orderType: "limit",
    timeInForce: "ioc",
    price,
    qty: roundDown(quantity, market.quantityStep),
    autoBorrow: "no",
    clientOid: "bot" + randomUUID().replaceAll("-", ""),
  };
}

export async function refreshOrders(
  client: PrivateClient,
  state: State,
  path: string,
): Promise<void> {
  for (const order of state.orders) {
    if (terminal(order.status)) continue;
    const clientOid = order.request.clientOid;
    const info = checked(await client.getOrderInfo({ clientOid }));
    if (
      info.clientOid !== clientOid ||
      info.symbol !== order.request.symbol ||
      info.category.toUpperCase() !== "SPOT" ||
      info.side.toLowerCase() !== order.request.side
    ) {
      throw new Error(
        "Bitget returned a different order for " + clientOid + ".",
      );
    }
    const filled = fromUnits(
      toUnits(
        nonNegative(info.cumExecQty, "Filled quantity") === 0
          ? "0"
          : info.cumExecQty,
      ),
    );
    if (toUnits(filled) > toUnits(order.request.qty)) {
      throw new Error("Bitget reported more filled quantity than requested.");
    }
    if (toUnits(filled) < toUnits(order.filled)) {
      throw new Error(
        "Bitget reported a decrease in filled quantity for " + clientOid + ".",
      );
    }
    order.filled = filled;
    order.status = info.orderStatus;
    order.orderId = info.orderId;
    order.averagePrice = info.avgPrice || null;
    saveState(path, state);
  }
}

export async function cancelOrders(
  client: PrivateClient,
  state: State,
  path: string,
): Promise<void> {
  await refreshOrders(client, state, path);
  for (const order of state.orders) {
    if (terminal(order.status)) continue;
    checked(
      await client.cancelOrder({
        category: "SPOT",
        clientOid: order.request.clientOid,
      }),
    );
  }
  await refreshOrders(client, state, path);
}
// #endregion orders

// #region cycle
export interface MarketView {
  symbol: string;
  candle: string;
  close: number;
  signal: Signal;
  action: string;
  quantity: string;
  order?: PlaceOrderRequestV3;
}

export class BitgetBot {
  readonly markets = new Map<string, Market>();
  views: MarketView[] = [];

  constructor(
    readonly config: Config,
    readonly publicClient: PublicClient,
    readonly privateClient: PrivateClient | undefined,
    readonly state: State,
    readonly path: string,
  ) {}

  async init(): Promise<void> {
    for (const symbol of this.config.symbols) {
      this.markets.set(symbol, await loadMarket(this.publicClient, symbol));
    }
  }

  async cycle(
    now = Date.now(),
    stopped: () => boolean = () => false,
  ): Promise<MarketView[]> {
    const auth = this.privateClient;
    if (auth) {
      await refreshOrders(auth, this.state, this.path);
      const pending = this.state.orders.find((o) => !terminal(o.status));
      if (pending) {
        throw new Error(
          "Order " +
            pending.request.clientOid +
            " is unresolved (" +
            pending.status +
            "). No new orders were sent.",
        );
      }
    }
    const views: MarketView[] = [];
    for (const symbol of this.config.symbols) {
      if (stopped()) break;
      const market = this.markets.get(symbol);
      if (!market) throw new Error("Market not loaded: " + symbol);
      const bars = await loadBars(
        this.publicClient,
        symbol,
        this.config.interval,
        now,
      );
      const end = bars.length - 1;
      const last = bars[end];
      if (!last) throw new Error("No closed candles for " + symbol + ".");
      const duration = periods[this.config.interval].ms;
      if (now - (last.time + duration) > duration + 60_000) {
        throw new Error("Candle data is stale for " + symbol + ".");
      }
      const signal = signalAt(bars, end, this.config);
      const held = inventory(this.state, symbol);
      const view: MarketView = {
        symbol,
        candle: new Date(last.time).toISOString(),
        close: last.close,
        signal,
        action: "No order",
        quantity: held,
      };
      views.push(view);
      const previous = this.state.lastCandle[symbol];
      if (previous !== undefined && last.time <= previous) {
        view.action = "Candle already processed";
        continue;
      }
      // Residual base amounts below the minimum are treated as closed by the
      // next buy. A buy never adds to an existing tradable bot position.
      const dust =
        Number(held) === 0 ||
        Number(held) <
          Math.max(Number(market.quantityStep), market.minQuantity) ||
        Number(held) * last.close < market.minValue;
      const wantsBuy = signal === "buy" && dust;
      const wantsSell = signal === "sell" && Number(held) > 0;
      if (
        (wantsBuy || wantsSell) &&
        this.state.orders.length < this.config.maxOrders
      ) {
        const tickers = checked(
          await this.publicClient.getTickers({ category: "SPOT", symbol }),
        );
        const ticker = tickers.find((t) => t.symbol === symbol);
        if (!ticker) throw new Error("No ticker for " + symbol + ".");
        const quote: Quote = {
          bid: positive(ticker.bid1Price, "Best bid"),
          ask: positive(ticker.ask1Price, "Best ask"),
          last: positive(ticker.lastPrice, "Last price"),
        };
        if (quote.bid > quote.ask)
          throw new Error("Crossed quote for " + symbol + ".");
        if (Math.abs(quote.last - last.close) / last.close > 0.05) {
          throw new Error(
            "Current price differs by more than 5% from the last closed candle for " +
              symbol +
              ".",
          );
        }
        const side = wantsBuy ? "buy" : "sell";
        let sellQuantity = held;
        let available: number | undefined;
        if (auth) {
          const balances = checked(await auth.getBalances());
          const coin = side === "buy" ? market.quote : market.base;
          const balance = balances.assets.find((a) => a.coin === coin);
          available = balance
            ? nonNegative(balance.available, "Available balance")
            : 0;
          if (side === "sell" && available === 0) {
            sellQuantity = "0";
          } else if (side === "sell" && toUnits(available) < toUnits(held)) {
            sellQuantity = fromUnits(toUnits(available));
          }
        }
        const request = buildOrder(
          market,
          side,
          quote,
          sellQuantity,
          this.config,
        );
        if (!request) {
          view.action = "Order is below the pair minimum";
        } else if (
          available !== undefined &&
          side === "buy" &&
          available < Number(request.qty) * Number(request.price) * 1.005
        ) {
          view.action = "Insufficient available " + market.quote;
        } else if (stopped()) {
          break;
        } else {
          view.order = request;
          view.action = "Preview order";
          if (auth) {
            const saved: SavedOrder = {
              request,
              candle: last.time,
              createdAt: new Date().toISOString(),
              status: "unknown",
              orderId: null,
              filled: "0",
              averagePrice: null,
            };
            this.state.orders.push(saved);
            this.state.lastCandle[symbol] = last.time;
            saveState(this.path, this.state);
            try {
              const result = checked(await auth.submitNewOrder(request));
              saved.orderId = result.orderId;
              saveState(this.path, this.state);
              await refreshOrders(auth, this.state, this.path);
            } catch (error) {
              throw new Error(
                "Could not confirm order " +
                  request.clientOid +
                  ": " +
                  errorText(error) +
                  ". Check the saved order before restarting.",
              );
            }
            if (!terminal(saved.status)) {
              throw new Error(
                "Order " +
                  request.clientOid +
                  " is unresolved (" +
                  saved.status +
                  ").",
              );
            }
            view.action = saved.status;
            view.quantity = inventory(this.state, symbol);
          }
        }
      } else if (
        (wantsBuy || wantsSell) &&
        this.state.orders.length >= this.config.maxOrders
      ) {
        view.action = "Maximum number of orders reached";
      }
      if (auth) {
        this.state.lastCandle[symbol] = last.time;
        saveState(this.path, this.state);
      }
    }
    this.views = views;
    return views;
  }
}
// #endregion cycle

function privateClient(demo: boolean): RestClientV3 {
  const prefix = demo ? "BITGET_DEMO_API_" : "BITGET_API_";
  const env = (name: string): string => {
    const value = process.env[prefix + name];
    if (!value) throw new Error("Set " + prefix + name + ".");
    return value;
  };
  return new RestClientV3({
    apiKey: env("KEY"),
    apiSecret: env("SECRET"),
    apiPass: env("PASSPHRASE"),
    demoTrading: demo,
  });
}

function intOption(
  value: string | undefined,
  fallback: number,
  min: number,
  max: number,
  name: string,
): number {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < min || n > max) {
    throw new Error(
      "--" + name + " must be an integer from " + min + " to " + max + ".",
    );
  }
  return n;
}

function print(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

const dashboard = [
  '<!doctype html><html lang="en-GB"><meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width,initial-scale=1">',
  "<title>Bitget trading bot</title>",
  "<style>body{font-family:system-ui;margin:2rem;color:#222}table{border-collapse:collapse;width:100%;margin-bottom:2rem}td,th{text-align:left;padding:.5rem;border-bottom:1px solid #ddd}</style>",
  '<h1>Bitget trading bot</h1><p id="status">Loading</p><h2>Markets</h2><table id="markets"></table>',
  '<h2>Orders</h2><table id="orders"></table><script>',
  'function table(id,head,rows){const t=document.getElementById(id);t.replaceChildren();for(const [i,row] of [head,...rows].entries()){const tr=document.createElement("tr");for(const v of row){const c=document.createElement(i===0?"th":"td");c.textContent=String(v??"");tr.appendChild(c)}t.appendChild(tr)}}',
  'async function refresh(){try{const r=await fetch("/api/status");if(!r.ok)throw new Error("HTTP "+r.status);const s=await r.json();document.getElementById("status").textContent=s.mode+" | "+(s.updated??"Starting")+(s.error?" | "+s.error:"");table("markets",["Pair","Signal","Close","Action","Quantity"],s.markets.map(m=>[m.symbol,m.signal,m.close,m.action,m.quantity]));table("orders",["Time","Pair","Side","Quantity","Filled","Status"],s.orders.map(o=>[o.createdAt,o.request.symbol,o.request.side,o.request.qty,o.filled,o.status]));}catch(e){document.getElementById("status").textContent=String(e)}}',
  "refresh();setInterval(refresh,3000);</script></html>",
].join("");

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    strict: true,
    options: {
      symbols: { type: "string" },
      interval: { type: "string" },
      fast: { type: "string" },
      slow: { type: "string" },
      value: { type: "string" },
      "max-orders": { type: "string" },
      deviation: { type: "string" },
      poll: { type: "string" },
      seconds: { type: "string" },
      state: { type: "string" },
      port: { type: "string" },
      serve: { type: "boolean", default: false },
      demo: { type: "boolean", default: false },
      execute: { type: "boolean", default: false },
    },
  });
  const command = positionals[0] ?? "once";
  if (
    positionals.length > 1 ||
    !["backtest", "once", "run", "status", "cancel"].includes(command)
  ) {
    throw new Error("Choose backtest, once, run, status or cancel.");
  }
  const intervalName = values.interval ?? "1h";
  const interval = (Object.keys(periods) as Interval[]).find(
    (key) => key === intervalName,
  );
  if (!interval)
    throw new Error(
      "Use an interval from: " + Object.keys(periods).join(", ") + ".",
    );
  const symbols = (values.symbols ?? "BTCUSDT")
    .split(",")
    .map((s) => s.trim().toUpperCase());
  if (
    symbols.length > 5 ||
    new Set(symbols).size !== symbols.length ||
    symbols.some((s) => !/^[A-Z0-9]+USDT$/.test(s))
  ) {
    throw new Error("Supply one to five different Spot pairs quoted in USDT.");
  }
  const config: Config = {
    symbols,
    interval,
    fast: intOption(values.fast, 5, 1, 98, "fast"),
    slow: intOption(values.slow, 20, 2, 98, "slow"),
    orderValue: positive(values.value ?? "20", "--value"),
    maxOrders: intOption(values["max-orders"], 10, 1, 1000, "max-orders"),
    deviation:
      values.deviation === undefined
        ? 0.001
        : positive(values.deviation, "--deviation") / 100,
  };
  if (config.fast >= config.slow)
    throw new Error("--fast must be smaller than --slow.");
  if (config.deviation > 0.02) throw new Error("--deviation cannot exceed 2%.");
  const demo = Boolean(values.demo);
  const execute = Boolean(values.execute);
  if (execute && (command === "backtest" || command === "status")) {
    throw new Error("--execute is not used with " + command + ".");
  }
  const publicClient = new RestClientV3({ demoTrading: demo });

  if (command === "backtest") {
    const results = [];
    for (const symbol of symbols) {
      await loadMarket(publicClient, symbol);
      results.push({
        symbol,
        ...backtest(await loadBars(publicClient, symbol, interval), config),
      });
    }
    print({ environment: demo ? "demo" : "production", results });
    return;
  }

  const path =
    values.state ?? "bitget-bot-" + (demo ? "demo" : "production") + ".json";
  const persist =
    (execute && (command === "once" || command === "run")) ||
    command === "status" ||
    (command === "cancel" && execute);
  const state = readState(
    path,
    initialState(config, demo),
    command === "once" || command === "run",
  );

  if (command === "cancel" && !execute) {
    print({
      cancelled: false,
      orders: state.orders.filter((o) => !terminal(o.status)),
    });
    return;
  }

  const auth = persist ? privateClient(demo) : undefined;
  const lock = path + ".lock";
  if (persist) {
    let fd: number;
    try {
      fd = openSync(lock, "wx", 0o600);
    } catch (error) {
      throw new Error("Cannot lock " + path + ": " + errorText(error));
    }
    try {
      writeFileSync(fd, String(process.pid));
    } finally {
      closeSync(fd);
    }
  }
  try {
    // Reload after acquiring the lock in case another process saved changes.
    const current = persist
      ? readState(
          path,
          initialState(config, demo),
          command === "once" || command === "run",
        )
      : state;
    if (command === "status" || command === "cancel") {
      if (!auth) throw new Error("Authenticated client required.");
      if (command === "status") await refreshOrders(auth, current, path);
      else await cancelOrders(auth, current, path);
      print(current);
      return;
    }
    const bot = new BitgetBot(config, publicClient, auth, current, path);
    await bot.init();
    if (command === "once") {
      print({
        mode: execute
          ? demo
            ? "demo orders"
            : "production orders"
          : "preview",
        environment: current.environment,
        markets: await bot.cycle(),
      });
      return;
    }

    const poll = intOption(values.poll, 30, 5, 3600, "poll");
    const seconds =
      values.seconds === undefined
        ? undefined
        : intOption(values.seconds, 60, 1, 604800, "seconds");
    const port = intOption(values.port, 8790, 0, 65535, "port");
    const controller = new AbortController();
    let updated: string | null = null;
    let failure: string | null = null;
    const stop = (): void => controller.abort();
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    const timer =
      seconds === undefined ? undefined : setTimeout(stop, seconds * 1000);
    const server = createServer((req, res) => {
      const address = server.address();
      const actual =
        address && typeof address === "object" ? address.port : port;
      if (
        req.headers.host !== "127.0.0.1:" + actual &&
        req.headers.host !== "localhost:" + actual
      ) {
        res.writeHead(403).end();
        return;
      }
      if (req.method === "GET" && req.url === "/") {
        res
          .writeHead(200, { "content-type": "text/html; charset=utf-8" })
          .end(dashboard);
      } else if (req.method === "GET" && req.url === "/api/status") {
        res.writeHead(200, {
          "content-type": "application/json",
          "cache-control": "no-store",
        });
        res.end(
          JSON.stringify({
            mode: execute
              ? demo
                ? "demo orders"
                : "production orders"
              : "preview",
            updated,
            error: failure,
            markets: bot.views,
            orders: current.orders,
          }),
        );
      } else {
        res.writeHead(404).end();
      }
    });
    try {
      if (values.serve) {
        await new Promise<void>((resolve, reject) => {
          server.once("error", reject);
          server.listen(port, "127.0.0.1", () => {
            const address = server.address();
            console.log(
              "Dashboard: http://127.0.0.1:" +
                (address && typeof address === "object" ? address.port : port),
            );
            resolve();
          });
        });
        server.on("error", (error) => {
          failure = errorText(error);
          process.exitCode = 1;
          stop();
        });
      }
      while (!controller.signal.aborted) {
        try {
          const views = await bot.cycle(
            Date.now(),
            () => controller.signal.aborted,
          );
          updated = new Date().toISOString();
          console.log(JSON.stringify({ updated, markets: views }));
        } catch (error) {
          failure = errorText(error);
          throw error;
        }
        try {
          await sleep(poll * 1000, undefined, { signal: controller.signal });
        } catch (error) {
          if (!controller.signal.aborted) throw error;
        }
      }
    } finally {
      if (timer) clearTimeout(timer);
      process.removeListener("SIGINT", stop);
      process.removeListener("SIGTERM", stop);
      if (server.listening) {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    }
  } finally {
    if (persist && existsSync(lock)) unlinkSync(lock);
  }
}

if (
  /^bitget-trading-bot\.(ts|mts|js|mjs)$/.test(basename(process.argv[1] ?? ""))
) {
  main().catch((error: unknown) => {
    console.error(errorText(error));
    process.exitCode = 1;
  });
}
