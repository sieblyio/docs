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
import { basename, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
  SpotClient,
  type SpotKline,
  type SpotV1MarketSymbolSettings,
  type SpotV1OrderPlaceReq,
} from "@siebly/htx-api";

const periods = {
  "1m": { period: "1min", ms: 60_000 },
  "5m": { period: "5min", ms: 300_000 },
  "15m": { period: "15min", ms: 900_000 },
  "30m": { period: "30min", ms: 1_800_000 },
  "1h": { period: "60min", ms: 3_600_000 },
  "4h": { period: "4hour", ms: 14_400_000 },
  "1d": { period: "1day", ms: 86_400_000 },
} as const;
type Interval = keyof typeof periods;
type Mode = "preview" | "paper" | "live";
type Signal = "buy" | "sell" | "hold";

interface Config {
  symbols: string[];
  interval: Interval;
  fast: number;
  slow: number;
  value: number;
  stop: number;
  target: number;
  deviation: number;
  maxOrders: number;
  cash: number;
  costBps: number;
}
interface Holding {
  quantity: number;
  averagePrice: number;
}
interface SavedOrder {
  clientId: string;
  symbol: string;
  base: string;
  side: "buy" | "sell";
  price: string;
  amount: string;
  candle: number;
  reason: string;
  quantityDecimals: number;
  state: string;
  done: boolean;
  filled: number;
  cashAmount: number;
}
interface State {
  version: 1;
  mode: "paper" | "live";
  settings: string;
  accountId?: number;
  paperCash: number;
  holdings: Record<string, Holding>;
  processed: Record<string, number>;
  orders: SavedOrder[];
}
interface Proposal {
  symbol: string;
  base: string;
  side: "buy" | "sell";
  price: string;
  amount: string;
  candle: number;
  reason: string;
  quantityDecimals: number;
}
interface Clients {
  market: SpotClient;
  trading?: SpotClient;
}

function isInterval(v: string): v is Interval {
  return Object.hasOwn(periods, v);
}
function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function num(v: unknown, name: string): number {
  const n =
    typeof v === "number" || (typeof v === "string" && v.trim() !== "")
      ? Number(v)
      : NaN;
  if (!Number.isFinite(n))
    throw new Error("HTX returned an invalid value for " + name + ".");
  return n;
}
function rounded(value: number, digits: number, up = false): string {
  const scale = 10 ** digits;
  const scaled = value * scale;
  const n = up ? Math.ceil(scaled - 1e-8) : Math.floor(scaled + 1e-8);
  return (Math.max(0, n) / scale).toFixed(digits);
}
function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error("Set " + name + ".");
  return value;
}
function authenticated(): SpotClient {
  return new SpotClient(
    { apiKey: env("HTX_API_KEY"), apiSecret: env("HTX_API_SECRET") },
    { timeout: 10_000 },
  );
}
function ok<T extends { status: string }>(response: T): T {
  if (response.status !== "ok")
    throw new Error("HTX returned status " + response.status + ".");
  return response;
}

// #region signals
export function closedCandles(
  rows: SpotKline[],
  interval: Interval,
  now = Date.now(),
): SpotKline[] {
  const ms = periods[interval].ms;
  const unique = new Map<number, SpotKline>();
  for (const row of rows) {
    if (row.id * 1000 + ms > now) continue;
    if (
      ![row.id, row.open, row.close].every(Number.isFinite) ||
      row.open <= 0 ||
      row.close <= 0
    )
      throw new Error("HTX returned an invalid candle.");
    unique.set(row.id, row);
  }
  return [...unique.values()].sort((a, b) => a.id - b.id);
}

function average(rows: SpotKline[], end: number, length: number): number {
  let sum = 0;
  for (let i = end - length + 1; i <= end; i++) {
    const row = rows[i];
    if (!row) throw new Error("Not enough candles for the moving average.");
    sum += row.close;
  }
  return sum / length;
}

export function signalAt(
  rows: SpotKline[],
  end: number,
  fast: number,
  slow: number,
): Signal {
  if (end < slow) return "hold";
  const before = average(rows, end - 1, fast) - average(rows, end - 1, slow);
  const now = average(rows, end, fast) - average(rows, end, slow);
  if (before <= 0 && now > 0) return "buy";
  if (before >= 0 && now < 0) return "sell";
  return "hold";
}

export function exitReason(
  holding: Holding | undefined,
  price: number,
  c: Pick<Config, "stop" | "target">,
): string {
  if (!holding || holding.quantity <= 0 || holding.averagePrice <= 0) return "";
  const change = price / holding.averagePrice - 1;
  if (c.stop > 0 && change <= -c.stop) return "stop";
  if (c.target > 0 && change >= c.target) return "target";
  return "";
}

async function loadCandles(
  client: SpotClient,
  symbol: string,
  c: Config,
  count: number,
): Promise<SpotKline[]> {
  const response = ok(
    await client.getKlines({
      symbol,
      period: periods[c.interval].period,
      size: count + 1,
    }),
  );
  return closedCandles(response.data, c.interval).slice(-count);
}
// #endregion signals

// #region backtest
export function backtest(symbol: string, rows: SpotKline[], c: Config) {
  const initial = c.value;
  let cash = initial;
  let holding: Holding | undefined;
  let trades = 0;
  let peak = initial;
  let drawdown = 0;
  const rate = c.costBps / 10_000;
  const ms = periods[c.interval].ms / 1000;
  if (rows.length <= c.slow + 1)
    throw new Error("Not enough candles for " + symbol + ".");
  for (let i = 1; i < rows.length; i++) {
    const previous = rows[i - 1];
    const current = rows[i];
    if (!previous || !current) continue;
    if (current.id - previous.id !== ms)
      throw new Error("Candle history has a gap for " + symbol + ".");
    const signal = signalAt(rows, i - 1, c.fast, c.slow);
    if (
      holding &&
      (signal === "sell" || exitReason(holding, previous.close, c))
    ) {
      cash += holding.quantity * current.open * (1 - rate);
      holding = undefined;
      trades++;
    } else if (!holding && signal === "buy") {
      holding = {
        quantity: (cash * (1 - rate)) / current.open,
        averagePrice: current.open,
      };
      cash = 0;
      trades++;
    }
    const last = i === rows.length - 1;
    if (last && holding) {
      cash += holding.quantity * current.close * (1 - rate);
      holding = undefined;
      trades++;
    }
    const equity = cash + (holding ? holding.quantity * current.close : 0);
    peak = Math.max(peak, equity);
    drawdown = Math.max(drawdown, (peak - equity) / peak);
  }
  return {
    symbol,
    candles: rows.length,
    initial: Number(initial.toFixed(2)),
    final: Number(cash.toFixed(2)),
    changePercent: Number(((cash / initial - 1) * 100).toFixed(2)),
    maxDrawdownPercent: Number((drawdown * 100).toFixed(2)),
    trades,
  };
}
// #endregion backtest

function saveState(path: string, state: State): void {
  const temp = path + "." + process.pid + ".tmp";
  writeFileSync(temp, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
  renameSync(temp, path);
}

function isSavedOrder(v: unknown): v is SavedOrder {
  return (
    isRecord(v) &&
    typeof v.clientId === "string" &&
    typeof v.symbol === "string" &&
    typeof v.base === "string" &&
    (v.side === "buy" || v.side === "sell") &&
    typeof v.price === "string" &&
    typeof v.amount === "string" &&
    typeof v.candle === "number" &&
    typeof v.reason === "string" &&
    typeof v.quantityDecimals === "number" &&
    typeof v.state === "string" &&
    typeof v.done === "boolean" &&
    typeof v.filled === "number" &&
    typeof v.cashAmount === "number"
  );
}

function isState(v: unknown): v is State {
  if (
    !isRecord(v) ||
    v.version !== 1 ||
    (v.mode !== "paper" && v.mode !== "live") ||
    typeof v.settings !== "string" ||
    typeof v.paperCash !== "number" ||
    !isRecord(v.holdings) ||
    !isRecord(v.processed) ||
    !Array.isArray(v.orders)
  )
    return false;
  if (v.accountId !== undefined && typeof v.accountId !== "number")
    return false;
  return (
    v.orders.every(isSavedOrder) &&
    Object.values(v.holdings).every(
      (h) =>
        isRecord(h) &&
        typeof h.quantity === "number" &&
        typeof h.averagePrice === "number",
    ) &&
    Object.values(v.processed).every((p) => typeof p === "number")
  );
}

function settingsKey(c: Config): string {
  return JSON.stringify({
    symbols: [...c.symbols].sort(),
    interval: c.interval,
    fast: c.fast,
    slow: c.slow,
  });
}

function loadState(path: string, mode: "paper" | "live", c: Config): State {
  if (!existsSync(path))
    return {
      version: 1,
      mode,
      settings: settingsKey(c),
      paperCash: c.cash,
      holdings: {},
      processed: {},
      orders: [],
    };
  const value: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!isState(value)) throw new Error("Invalid state file: " + path);
  if (value.mode !== mode || value.settings !== settingsKey(c))
    throw new Error(
      "The state file belongs to another mode or different symbols or candle settings. Use a separate --state file.",
    );
  return value;
}

function applyFill(
  state: State,
  order: SavedOrder,
  quantity: number,
  cashAmount: number,
): void {
  const old = state.holdings[order.symbol] ?? { quantity: 0, averagePrice: 0 };
  if (order.side === "buy") {
    if (quantity > 0) {
      const total = old.quantity + quantity;
      state.holdings[order.symbol] = {
        quantity: total,
        averagePrice: (old.quantity * old.averagePrice + cashAmount) / total,
      };
    }
  } else {
    const remaining = old.quantity - quantity;
    const step = 10 ** -order.quantityDecimals;
    const fullySold = quantity >= Number(order.amount) - 1e-12;
    if (remaining <= 1e-12 || (fullySold && remaining < step))
      delete state.holdings[order.symbol];
    else
      state.holdings[order.symbol] = {
        quantity: remaining,
        averagePrice: old.averagePrice,
      };
  }
  order.done = true;
}

// #region recovery
export async function reconcile(
  client: SpotClient,
  state: State,
  path: string,
): Promise<void> {
  for (const order of state.orders.filter((o) => !o.done)) {
    let detail;
    for (let attempt = 0; attempt < 3; attempt++) {
      detail = ok(
        await client.getOrderByClientId({ clientOrderId: order.clientId }),
      ).data;
      if (
        ["filled", "canceled", "partial-canceled", "rejected"].includes(
          detail.state,
        )
      )
        break;
      if (attempt < 2) await sleep(500);
    }
    if (!detail)
      throw new Error("No order details for " + order.clientId + ".");
    if (
      detail["client-order-id"] !== order.clientId ||
      detail.symbol !== order.symbol ||
      detail.type !== order.side + "-ioc" ||
      String(detail["account-id"]) !== String(state.accountId)
    )
      throw new Error(
        "HTX order details do not match saved order " + order.clientId + ".",
      );
    order.state = detail.state;
    const filled = num(detail["field-amount"], "filled amount");
    const cashAmount = num(detail["field-cash-amount"], "filled value");
    order.filled = filled;
    order.cashAmount = cashAmount;
    if (
      !["filled", "canceled", "partial-canceled", "rejected"].includes(
        detail.state,
      )
    ) {
      saveState(path, state);
      throw new Error(
        "Order " +
          order.clientId +
          " is still " +
          detail.state +
          ". Check status or cancel it before continuing.",
      );
    }
    let quantity = filled;
    if (order.side === "buy" && filled > 0) {
      const matches = ok(
        await client.getOrderMatch({ orderId: String(detail.id) }),
      ).data;
      const matched = matches.reduce(
        (sum, m) => sum + num(m["filled-amount"], "match amount"),
        0,
      );
      if (Math.abs(matched - filled) > Math.max(1e-10, filled * 1e-8)) {
        saveState(path, state);
        throw new Error(
          "Fill details are incomplete for " +
            order.clientId +
            ". Run status again later.",
        );
      }
      for (const m of matches) {
        const deduction = num(m["filled-fees"], "fill deduction");
        const currency = m["fee-currency"];
        // If HTX omits the currency, subtract the deduction from the base asset
        // so that the bot does not sell more than it received.
        if (
          deduction !== 0 &&
          (currency === undefined ||
            currency.toLowerCase() === order.base.toLowerCase())
        )
          quantity -= deduction;
      }
      if (quantity < 0)
        throw new Error(
          "Invalid received quantity for " + order.clientId + ".",
        );
    }
    applyFill(state, order, quantity, cashAmount);
    saveState(path, state);
  }
}
// #endregion recovery

async function rulesFor(
  client: SpotClient,
  symbol: string,
): Promise<SpotV1MarketSymbolSettings> {
  const response = ok(
    await client.getMarketSymbolsSettings({ symbols: symbol }),
  );
  const r = response.data.find((item) => item.symbol === symbol);
  if (!r) throw new Error("HTX returned no trading rules for " + symbol + ".");
  if (r.state !== "online" || (r.at !== undefined && r.at !== "enabled"))
    throw new Error(symbol + " is not available for API trading.");
  if (r.qc !== "usdt" || !r.bc)
    throw new Error("Use an HTX Spot pair quoted in USDT: " + symbol + ".");
  return r;
}

// #region orders
export function makeOrder(
  symbol: string,
  side: "buy" | "sell",
  bid: number,
  ask: number,
  rules: SpotV1MarketSymbolSettings,
  c: Config,
  candle: number,
  reason: string,
  availableBase: number,
): Proposal {
  if (!(bid > 0) || !(ask > 0) || ask < bid)
    throw new Error("Invalid bid or ask for " + symbol + ".");
  const pp = num(rules.pp, "price precision");
  const ap = num(rules.ap, "quantity precision");
  if (
    !Number.isInteger(pp) ||
    !Number.isInteger(ap) ||
    pp < 0 ||
    ap < 0 ||
    pp > 12 ||
    ap > 12
  )
    throw new Error("Invalid precision for " + symbol + ".");
  const deviation = c.deviation / 100;
  const price =
    side === "buy"
      ? rounded(ask * (1 + deviation), pp, true)
      : rounded(bid * (1 - deviation), pp);
  const p = Number(price);
  if (!(p > 0)) throw new Error("Invalid order price for " + symbol + ".");
  const amount =
    side === "buy" ? rounded(c.value / p, ap) : rounded(availableBase, ap);
  const q = Number(amount);
  const minimum = num(rules.lominoa ?? rules.minoa ?? 0, "minimum quantity");
  const maximum = num(rules.lomaxoa ?? rules.maxoa ?? 0, "maximum quantity");
  const minValue = num(rules.minov ?? 0, "minimum value");
  if (q <= 0 || q < minimum || q * p < minValue)
    throw new Error(
      symbol + " order is below the minimum HTX order size or value.",
    );
  if (maximum > 0 && q > maximum)
    throw new Error(symbol + " order exceeds the maximum HTX order size.");
  return {
    symbol,
    base: rules.bc ?? "",
    side,
    price,
    amount,
    candle,
    reason,
    quantityDecimals: ap,
  };
}

async function available(
  client: SpotClient,
  accountId: number,
  currency: string,
): Promise<number> {
  const response = ok(await client.getAccountBalance({ accountId }));
  return response.data.list
    .filter(
      (b) =>
        b.currency.toLowerCase() === currency.toLowerCase() &&
        b.type === "trade",
    )
    .reduce((sum, b) => sum + num(b.balance, "balance"), 0);
}

export async function sendOrder(
  client: SpotClient,
  state: State,
  path: string,
  proposal: Proposal,
): Promise<void> {
  if (state.accountId === undefined)
    throw new Error("No HTX Spot account selected.");
  if (state.orders.some((o) => !o.done))
    throw new Error("Resolve the saved order before sending another order.");
  const request: SpotV1OrderPlaceReq = {
    "account-id": state.accountId,
    symbol: proposal.symbol,
    type: proposal.side === "buy" ? "buy-ioc" : "sell-ioc",
    price: proposal.price,
    amount: proposal.amount,
    source: "spot-api",
    "client-order-id": client.generateNewOrderID(),
  };
  const clientId = request["client-order-id"];
  if (!clientId) throw new Error("Could not generate an HTX client order ID.");
  state.orders.push({
    ...proposal,
    clientId,
    state: "prepared",
    done: false,
    filled: 0,
    cashAmount: 0,
  });
  state.processed[proposal.symbol] = proposal.candle;
  saveState(path, state);
  try {
    ok(await client.submitOrder(request));
  } catch (error) {
    throw new Error(
      "Could not confirm HTX order " +
        clientId +
        ": " +
        errorText(error) +
        ". No replacement order was sent. Check this client order ID on HTX.",
    );
  }
  await reconcile(client, state, path);
}
// #endregion orders

type View = Record<string, string | number | boolean>;

async function cycle(
  c: Config,
  mode: Mode,
  clients: Clients,
  state: State,
  path: string,
  stopped: () => boolean,
): Promise<View[]> {
  const persistent = mode !== "preview";
  if (mode === "live") {
    if (!clients.trading) throw new Error("Missing HTX trading client.");
    await reconcile(clients.trading, state, path);
  }
  const view: View[] = [];
  for (const symbol of c.symbols) {
    if (stopped()) break;
    const rows = await loadCandles(clients.market, symbol, c, c.slow + 1);
    const last = rows.at(-1);
    if (!last || rows.length < c.slow + 1)
      throw new Error("Not enough closed candles for " + symbol + ".");
    const ms = periods[c.interval].ms;
    if (Date.now() - (last.id * 1000 + ms) > ms)
      throw new Error("Candle history is stale for " + symbol + ".");
    rows.forEach((row, i) => {
      const previous = rows[i - 1];
      if (previous && (row.id - previous.id) * 1000 !== ms)
        throw new Error("Candle history has a gap for " + symbol + ".");
    });

    const ticker = ok(await clients.market.getTicker({ symbol })).tick;
    const bid = num(ticker.bid[0], "bid");
    const ask = num(ticker.ask[0], "ask");
    if (!(bid > 0 && ask >= bid))
      throw new Error("Invalid prices for " + symbol + ".");
    const fresh = (state.processed[symbol] ?? 0) < last.id;
    const signal = fresh
      ? signalAt(rows, rows.length - 1, c.fast, c.slow)
      : "hold";
    const held = state.holdings[symbol];
    const exit = exitReason(held, bid, c);
    let side: "buy" | "sell" | undefined;
    let reason = "";
    if (held && held.quantity > 0 && (exit || signal === "sell")) {
      side = "sell";
      reason = exit || "crossover";
    } else if ((!held || held.quantity <= 0) && signal === "buy") {
      side = "buy";
      reason = "crossover";
    }
    const item: View = {
      symbol,
      candle: new Date(last.id * 1000).toISOString(),
      close: last.close,
      signal,
      holding: held?.quantity ?? 0,
      action: "none",
    };
    view.push(item);

    if (side) {
      if (persistent && state.orders.length >= c.maxOrders) {
        item.action = "order limit reached";
      } else {
        const rules = await rulesFor(clients.market, symbol);
        let proposal: Proposal | undefined;
        let sellable = held?.quantity ?? 0;
        if (mode === "live") {
          if (!clients.trading || state.accountId === undefined)
            throw new Error("Missing HTX trading account.");
          if (side === "sell")
            sellable = Math.min(
              sellable,
              await available(clients.trading, state.accountId, rules.bc ?? ""),
            );
        }
        try {
          proposal = makeOrder(
            symbol,
            side,
            bid,
            ask,
            rules,
            c,
            last.id,
            reason,
            sellable,
          );
        } catch (error) {
          item.action = "skipped: " + errorText(error);
        }
        if (proposal) {
          const buyValue = Number(proposal.price) * Number(proposal.amount);
          const reserve = buyValue * (1 + Math.max(c.costBps, 50) / 10_000);
          let cash = Infinity;
          if (side === "buy") {
            if (mode === "paper") cash = state.paperCash;
            if (
              mode === "live" &&
              clients.trading &&
              state.accountId !== undefined
            )
              cash = await available(clients.trading, state.accountId, "usdt");
          }
          if (cash < reserve && side === "buy") {
            item.action = "skipped: insufficient USDT";
          } else if (mode === "preview") {
            item.action =
              "preview " +
              side +
              " " +
              proposal.amount +
              " at " +
              proposal.price;
          } else if (mode === "paper") {
            const price = side === "buy" ? ask : bid;
            const quantity = Number(proposal.amount);
            const value = price * quantity;
            const cost = (value * c.costBps) / 10_000;
            const order: SavedOrder = {
              ...proposal,
              clientId: "paper-" + (state.orders.length + 1),
              state: "filled",
              done: false,
              filled: quantity,
              cashAmount: value,
            };
            state.paperCash += side === "buy" ? -value - cost : value - cost;
            applyFill(
              state,
              order,
              quantity,
              value + (side === "buy" ? cost : 0),
            );
            state.orders.push(order);
            item.action =
              "paper " + side + " " + proposal.amount + " at " + price;
          } else if (clients.trading) {
            await sendOrder(clients.trading, state, path, proposal);
            const saved = state.orders.at(-1);
            item.action =
              "live " +
              side +
              ": " +
              (saved?.state ?? "unknown") +
              ", quantity " +
              (saved?.filled ?? 0);
          }
        }
      }
    }
    if (persistent) {
      state.processed[symbol] = last.id;
      saveState(path, state);
    }
  }
  return view;
}

function option(
  value: string | undefined,
  fallback: number,
  name: string,
  min: number,
  max: number,
  integer = false,
): number {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (
    value.trim() === "" ||
    !Number.isFinite(n) ||
    n < min ||
    n > max ||
    (integer && !Number.isInteger(n))
  )
    throw new Error(
      "--" +
        name +
        " must be " +
        (integer ? "an integer " : "") +
        "from " +
        min +
        " to " +
        max +
        ".",
    );
  return n;
}

export async function main(
  args = process.argv.slice(2),
  injected?: Clients,
): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      symbols: { type: "string" },
      interval: { type: "string" },
      fast: { type: "string" },
      slow: { type: "string" },
      value: { type: "string" },
      stop: { type: "string" },
      target: { type: "string" },
      deviation: { type: "string" },
      "max-orders": { type: "string" },
      cash: { type: "string" },
      "cost-bps": { type: "string" },
      poll: { type: "string" },
      seconds: { type: "string" },
      state: { type: "string" },
      port: { type: "string" },
      paper: { type: "boolean" },
      live: { type: "boolean" },
      execute: { type: "boolean" },
      serve: { type: "boolean" },
    },
  });
  const command = positionals[0] ?? "once";
  if (
    positionals.length > 1 ||
    !["backtest", "once", "run", "status", "cancel"].includes(command)
  )
    throw new Error("Use backtest, once, run, status or cancel.");
  if (values.paper && values.live)
    throw new Error("Choose either --paper or --live.");
  const interval = values.interval ?? "1h";
  if (!isInterval(interval))
    throw new Error(
      "Supported intervals: " + Object.keys(periods).join(", ") + ".",
    );
  const symbols = (values.symbols ?? "btcusdt")
    .split(",")
    .map((s) => s.trim().toLowerCase());
  if (
    symbols.length < 1 ||
    symbols.length > 5 ||
    new Set(symbols).size !== symbols.length ||
    symbols.some((s) => !/^[a-z0-9]+usdt$/.test(s))
  )
    throw new Error("Choose one to five different Spot pairs quoted in USDT.");
  const c: Config = {
    symbols,
    interval,
    fast: option(values.fast, 5, "fast", 2, 199, true),
    slow: option(values.slow, 20, "slow", 3, 200, true),
    value: option(values.value, 20, "value", 1, 1_000_000),
    stop: option(values.stop, 3, "stop", 0, 99) / 100,
    target: option(values.target, 6, "target", 0, 1000) / 100,
    deviation: option(values.deviation, 0.1, "deviation", 0, 2),
    maxOrders: option(values["max-orders"], 20, "max-orders", 1, 10000, true),
    cash: option(values.cash, 1000, "cash", 1, 1_000_000),
    costBps: option(values["cost-bps"], 20, "cost-bps", 0, 500),
  };
  if (c.fast >= c.slow) throw new Error("--fast must be smaller than --slow.");
  const poll = option(values.poll, 30, "poll", 1, 3600);
  const seconds = option(values.seconds, 0, "seconds", 0, 31_536_000);
  const port = option(values.port, 8791, "port", 1024, 65535, true);
  const market = injected?.market ?? new SpotClient({}, { timeout: 10_000 });

  if (command === "backtest") {
    if (values.paper || values.live || values.execute)
      throw new Error("Backtest does not use --paper, --live or --execute.");
    const results = [];
    for (const symbol of symbols)
      results.push(
        backtest(symbol, await loadCandles(market, symbol, c, 500), c),
      );
    console.table(results);
    return;
  }

  const inspecting = command === "status" || command === "cancel";
  const mode: Mode = values.paper
    ? "paper"
    : values.live || inspecting
      ? "live"
      : "preview";
  if (values.execute && command !== "cancel")
    throw new Error(
      "--execute is only used with cancel. Use --live to send trading bot orders.",
    );
  if (command === "cancel" && mode === "paper")
    throw new Error("Paper orders fill immediately and cannot be cancelled.");

  const savedMode = mode === "paper" ? "paper" : "live";
  const path = resolve(values.state ?? "htx-bot-" + savedMode + ".json");
  const persistent = mode !== "preview";
  const lock = path + ".lock";
  if (persistent) {
    const fd = openSync(lock, "wx", 0o600);
    writeFileSync(fd, String(process.pid) + "\n");
    closeSync(fd);
  }

  const controller = new AbortController();
  const stop = () => controller.abort();
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  let timer: NodeJS.Timeout | undefined;
  let server: ReturnType<typeof createServer> | undefined;

  try {
    const state = loadState(path, savedMode, c);
    let trading = injected?.trading;
    if (mode === "live") {
      trading ??= authenticated();
      const accounts = ok(await trading.getAccounts()).data;
      const account = accounts.find(
        (a) => a.type === "spot" && a.state === "working",
      );
      if (!account) throw new Error("No active HTX Spot account found.");
      if (state.accountId !== undefined && state.accountId !== account.id)
        throw new Error("The state file belongs to a different HTX account.");
      state.accountId = account.id;
      saveState(path, state);
    }

    if (inspecting) {
      if (command === "cancel") {
        for (const order of state.orders.filter((o) => !o.done)) {
          if (!values.execute) {
            console.log("Cancel preview", order);
          } else if (trading) {
            ok(
              await trading.cancelOrderByClientId({
                "client-order-id": order.clientId,
              }),
            );
            console.log("Cancellation requested for " + order.clientId);
          }
        }
      }
      if (
        (command === "status" || values.execute) &&
        mode === "live" &&
        trading
      )
        await reconcile(trading, state, path);
      console.log(JSON.stringify(state, null, 2));
      return;
    }

    let latest: View[] = [];
    if (values.serve) {
      server = createServer((req, res) => {
        if (req.method !== "GET") {
          res.writeHead(405).end();
          return;
        }
        if (req.url === "/api/state") {
          res.writeHead(200, {
            "content-type": "application/json",
            "cache-control": "no-store",
          });
          res.end(
            JSON.stringify({
              mode,
              latest,
              holdings: state.holdings,
              orders: state.orders,
              ...(mode === "paper" ? { paperCash: state.paperCash } : {}),
            }),
          );
        } else if (req.url === "/") {
          res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
          res.end(
            '<!doctype html><html lang="en-GB"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>HTX trading bot</title><h1>HTX trading bot</h1><pre id="data"></pre><script>async function refresh(){document.getElementById("data").textContent=JSON.stringify(await (await fetch("/api/state")).json(),null,2)}refresh();setInterval(refresh,5000)</script></html>',
          );
        } else {
          res.writeHead(404).end();
        }
      });
      await new Promise<void>((done, reject) => {
        server?.once("error", reject);
        server?.listen(port, "127.0.0.1", done);
      });
      console.log("Dashboard: http://127.0.0.1:" + port);
    }
    if (seconds > 0) timer = setTimeout(stop, seconds * 1000);
    const clients: Clients = trading ? { market, trading } : { market };
    do {
      latest = await cycle(
        c,
        mode,
        clients,
        state,
        path,
        () => controller.signal.aborted,
      );
      console.table(latest);
      if (command === "once" || controller.signal.aborted) break;
      try {
        await sleep(poll * 1000, undefined, { signal: controller.signal });
      } catch (error) {
        if (!controller.signal.aborted) throw error;
      }
    } while (!controller.signal.aborted);
  } finally {
    if (timer) clearTimeout(timer);
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    if (server) {
      const active = server;
      await new Promise<void>((done) => {
        active.close(() => done());
        active.closeAllConnections();
      });
    }
    if (persistent && existsSync(lock)) unlinkSync(lock);
  }
}

if (
  /^htx-trading-bot\.(ts|mts|js|mjs)$/.test(basename(process.argv[1] ?? ""))
) {
  main().catch((error: unknown) => {
    console.error(errorText(error));
    process.exitCode = 1;
  });
}
