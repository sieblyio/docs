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
  type Candle,
  type GetCandlesRequest,
  type OrderBookResponse,
  type OrderWireInput,
} from "@siebly/hyperliquid-api";

export interface Market {
  input: string;
  coin: string;
  token: string;
  tokenIndex: number;
  assetId: number;
  szDecimals: number;
  target: number;
}
export interface Settings {
  threshold: number;
  slippage: number;
  maxSpread: number;
  maxOrder: number;
  costBps: number;
}
export interface Quote {
  bid: number;
  ask: number;
  mid: number;
}
export interface Portfolio {
  cash: number;
  tokens: Record<string, number>;
}
export interface Order {
  coin: string;
  token: string;
  side: "buy" | "sell";
  price: string;
  size: string;
  difference: number;
  skip?: string;
}
interface Execution {
  cloid: string;
  time: number;
  order: Order;
  status: "pending" | "done";
  quantity: number;
  value: number;
  cost: number;
  costToken: string;
  note?: string;
}
export interface State {
  version: 1;
  mode: "paper" | "live";
  testnet: boolean;
  account: string;
  markets: Market[];
  settings: Settings;
  portfolio: Portfolio;
  executions: Execution[];
  cycles: number;
  initialValue: number;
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
function dec(n: number, digits = 10): string {
  const s = n.toFixed(digits);
  return s.includes(".") ? s.replace(/0+$/, "").replace(/\.$/, "") : s;
}
function save(file: string, value: unknown): void {
  const tmp = file + "." + process.pid + ".tmp";
  writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, file);
}
function quantity(p: Portfolio, coin: string): number {
  return p.tokens[coin] ?? 0;
}
function setQuantity(p: Portfolio, coin: string, value: number): void {
  if (value < -1e-7) throw new Error("Negative token balance for " + coin);
  p.tokens[coin] = Math.max(0, value);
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

// #region markets
export async function resolveMarkets(
  client: Pick<RestClient, "getSpotMetadata">,
  specification: string,
): Promise<Market[]> {
  const meta = await client.getSpotMetadata();
  const tokens = new Map(meta.tokens.map((t) => [t.index, t]));
  const parts = specification.split(",");
  if (parts.length < 1 || parts.length > 10) {
    throw new Error("Choose between 1 and 10 Spot markets.");
  }
  const markets: Market[] = [];
  for (const part of parts) {
    const split = part.lastIndexOf(":");
    if (split < 1)
      throw new Error("Use market:percentage, for example HYPE/USDC:40.");
    const input = part.slice(0, split).trim();
    const target = num(part.slice(split + 1).trim(), "Target for " + input);
    if (target <= 0 || target > 100) {
      throw new Error(
        "Each target must be greater than 0 and no more than 100.",
      );
    }
    let pairs = meta.universe.filter((p) => p.name === input);
    if (!pairs.length) {
      pairs = meta.universe.filter((p) => {
        const label =
          tokens.get(p.tokens[0])?.name + "/" + tokens.get(p.tokens[1])?.name;
        return label.toUpperCase() === input.toUpperCase();
      });
    }
    const pair = pairs[0];
    if (!pair || pairs.length !== 1) {
      throw new Error(
        (pairs.length > 1 ? "Ambiguous" : "Unknown") +
          " Spot market " +
          input +
          ". Use its @ coin identifier if names repeat.",
      );
    }
    const base = tokens.get(pair.tokens[0]);
    const quote = tokens.get(pair.tokens[1]);
    if (!base || !quote || quote.name !== "USDC") {
      throw new Error("Choose a Spot market quoted in USDC: " + input);
    }
    if (markets.some((m) => m.tokenIndex === base.index)) {
      throw new Error("Select each token only once: " + base.name);
    }
    markets.push({
      input,
      coin: pair.name,
      token: base.name,
      tokenIndex: base.index,
      assetId: 10000 + pair.index,
      szDecimals: base.szDecimals,
      target,
    });
  }
  if (markets.reduce((s, m) => s + m.target, 0) > 100 + 1e-8) {
    throw new Error("Token targets cannot add up to more than 100%.");
  }
  return markets;
}
// #endregion

export function quoteFromBook(book: OrderBookResponse): Quote {
  const bidLevel = book.levels[0][0];
  const askLevel = book.levels[1][0];
  if (!bidLevel || !askLevel)
    throw new Error(
      "Both sides of the order book are required for " + book.coin,
    );
  if (Date.now() - book.time > 60000)
    throw new Error("Stale order book for " + book.coin);
  const bid = num(bidLevel.px, "Bid"),
    ask = num(askLevel.px, "Ask");
  if (bid <= 0 || ask < bid)
    throw new Error("Invalid order book for " + book.coin);
  return { bid, ask, mid: (bid + ask) / 2 };
}

// #region allocation
export function portfolioValue(
  p: Portfolio,
  markets: Market[],
  quotes: Map<string, Quote>,
): number {
  return markets.reduce((sum, m) => {
    const q = quotes.get(m.coin);
    if (!q) throw new Error("Missing quote for " + m.input);
    return sum + quantity(p, m.coin) * q.mid;
  }, p.cash);
}

function limitPrice(m: Market, raw: number, side: "buy" | "sell"): string {
  const decimals = Math.max(
    0,
    Math.min(8 - m.szDecimals, 4 - Math.floor(Math.log10(raw))),
  );
  const factor = 10 ** decimals;
  const scaled = Number((raw * factor).toFixed(6));
  const rounded =
    (side === "buy" ? Math.ceil(scaled) : Math.floor(scaled)) / factor;
  return dec(rounded, decimals);
}

export function planOrders(
  p: Portfolio,
  markets: Market[],
  quotes: Map<string, Quote>,
  s: Settings,
  force = false,
): Order[] {
  const total = portfolioValue(p, markets, quotes);
  if (total <= 0) throw new Error("The selected portfolio has no value.");
  const differences = markets.map((m) => {
    const q = quotes.get(m.coin);
    if (!q) throw new Error("Missing quote for " + m.input);
    return (total * m.target) / 100 - quantity(p, m.coin) * q.mid;
  });
  const cashTarget = 100 - markets.reduce((sum, m) => sum + m.target, 0);
  const drift = Math.max(
    Math.abs((p.cash / total) * 100 - cashTarget),
    ...differences.map((d) => (Math.abs(d) / total) * 100),
  );
  if (!force && (drift < s.threshold || drift < 1e-8)) return [];

  const orders: Order[] = [];
  markets.forEach((m, i) => {
    const q = quotes.get(m.coin);
    const difference = differences[i];
    if (!q || difference === undefined || Math.abs(difference) < 1e-8) return;
    const side = difference > 0 ? "buy" : "sell";
    const raw =
      side === "buy"
        ? q.ask * (1 + s.slippage / 100)
        : q.bid * (1 - s.slippage / 100);
    const price = limitPrice(m, raw, side);
    const executionPrice = side === "buy" ? q.ask : q.bid;
    let size = Math.min(Math.abs(difference), s.maxOrder) / executionPrice;
    if (side === "sell") size = Math.min(size, quantity(p, m.coin));
    const factor = 10 ** m.szDecimals;
    size = Math.floor(Number((size * factor).toFixed(6))) / factor;
    const order: Order = {
      coin: m.coin,
      token: m.token,
      side,
      price,
      size: dec(size, m.szDecimals),
      difference,
    };
    if (((q.ask - q.bid) / q.mid) * 100 > s.maxSpread) {
      order.skip = "Spread exceeds --max-spread";
    } else if (size <= 0 || Number(price) <= 0 || size * executionPrice < 10) {
      order.skip = "Order is below 10 USDC or rounds to zero";
    }
    orders.push(order);
  });
  return orders.sort(
    (a, b) => Number(a.side === "buy") - Number(b.side === "buy"),
  );
}
// #endregion

// #region simulation
export function applySimulation(
  p: Portfolio,
  m: Market,
  order: Order,
  q: Quote,
  costBps: number,
): { order: Order; price: number; cost: number } | undefined {
  if (order.skip) return undefined;
  const rate = costBps / 10000;
  const price = order.side === "buy" ? q.ask : q.bid;
  const limit = Number(order.price);
  if (
    (order.side === "buy" && price > limit) ||
    (order.side === "sell" && price < limit)
  )
    return undefined;
  let size = Number(order.size);
  if (order.side === "buy") {
    const factor = 10 ** m.szDecimals;
    size = Math.min(
      size,
      Math.floor(
        Number(
          ((Math.max(0, p.cash) / (price * (1 + rate))) * factor).toFixed(6),
        ),
      ) / factor,
    );
  } else {
    size = Math.min(size, quantity(p, m.coin));
  }
  if (size <= 0 || size * price < 10) return undefined;
  const cost = size * price * rate;
  if (order.side === "buy") {
    p.cash -= size * price + cost;
    setQuantity(p, m.coin, quantity(p, m.coin) + size);
  } else {
    p.cash += size * price - cost;
    setQuantity(p, m.coin, quantity(p, m.coin) - size);
  }
  p.cash = Math.max(0, p.cash);
  return { order: { ...order, size: dec(size, m.szDecimals) }, price, cost };
}

function midQuotes(prices: Map<string, number>): Map<string, Quote> {
  return new Map(
    [...prices].map(([coin, price]) => [
      coin,
      { bid: price, ask: price, mid: price },
    ]),
  );
}

export function backtest(
  markets: Market[],
  histories: Candle[][],
  settings: Settings,
  capital: number,
  intervalCount = 1,
) {
  const maps = histories.map(
    (candles) => new Map(candles.map((c) => [c.t, c])),
  );
  const first = maps[0];
  if (!first) throw new Error("No candle history.");
  const times = [...first.keys()]
    .filter((t) => maps.every((m) => m.has(t)))
    .sort((a, b) => a - b);
  if (times.length < 2)
    throw new Error("Need at least two common closed candles.");
  const p: Portfolio = { cash: capital, tokens: {} };
  const hold: Portfolio = { cash: capital, tokens: {} };
  const rows: Record<string, unknown>[] = [];
  let cycles = 0,
    turnover = 0,
    costs = 0,
    peak = capital,
    drawdown = 0;

  times.forEach((time, i) => {
    const opening = new Map<string, number>();
    const closing = new Map<string, number>();
    markets.forEach((m, j) => {
      const c = maps[j]?.get(time);
      if (!c) throw new Error("Missing candle for " + m.input);
      const o = num(c.o, "Opening price"),
        close = num(c.c, "Closing price");
      if (o <= 0 || close <= 0)
        throw new Error("Candle prices must be positive.");
      opening.set(m.coin, o);
      closing.set(m.coin, close);
    });
    if (i === 0) {
      for (const m of markets) {
        const price = opening.get(m.coin) ?? 0;
        const value = (capital * m.target) / 100;
        const cost = (value * settings.costBps) / (10000 + settings.costBps);
        hold.tokens[m.coin] = (value - cost) / price;
        hold.cash -= value;
      }
    }
    if (i % intervalCount === 0) {
      const quotes = midQuotes(opening);
      let filled = false;
      for (const order of planOrders(p, markets, quotes, settings, i === 0)) {
        const marketIndex = markets.findIndex((m) => m.coin === order.coin);
        const m = markets[marketIndex];
        const q = quotes.get(order.coin);
        if (!m || !q) throw new Error("Unknown order market.");
        const result = applySimulation(p, m, order, q, settings.costBps);
        if (result) {
          filled = true;
          turnover += Number(result.order.size) * result.price;
          costs += result.cost;
          rows.push({
            time: new Date(time).toISOString(),
            token: m.token,
            side: order.side,
            size: Number(result.order.size),
            price: result.price,
            cost: result.cost,
          });
        }
      }
      if (filled) cycles++;
    }
    const value = portfolioValue(p, markets, midQuotes(closing));
    peak = Math.max(peak, value);
    drawdown = Math.max(drawdown, ((peak - value) / peak) * 100);
  });

  const last = times[times.length - 1];
  if (last === undefined) throw new Error("No candle history.");
  const final = midQuotes(
    new Map(
      markets.map((m, j): [string, number] => {
        const c = maps[j]?.get(last);
        if (!c) throw new Error("Missing final candle.");
        return [m.coin, num(c.c, "Closing price")];
      }),
    ),
  );
  return {
    from: new Date(times[0] ?? last).toISOString(),
    to: new Date(last).toISOString(),
    candles: times.length,
    rebalances: cycles,
    turnover,
    costs,
    finalValue: portfolioValue(p, markets, final),
    buyAndHoldValue: portfolioValue(hold, markets, final),
    maxDrawdownPercent: drawdown,
    portfolio: p,
    orders: rows,
  };
}
// #endregion

export type AccountClient = Pick<
  RestClient,
  | "getOrderBook"
  | "getSpotBalances"
  | "getOpenOrders"
  | "submitOrder"
  | "getOrderStatus"
  | "getUserFillsByTime"
>;

// #region live
export async function readAccount(
  client: Pick<RestClient, "getSpotBalances" | "getOpenOrders">,
  account: string,
  markets: Market[],
): Promise<Portfolio> {
  const [balances, open] = await Promise.all([
    client.getSpotBalances({ user: account }),
    client.getOpenOrders({ user: account }),
  ]);
  for (const o of open) {
    if (markets.some((m) => m.coin === o.coin)) {
      throw new Error(
        "Cancel the existing open order in " +
          o.coin +
          " before running this bot.",
      );
    }
  }
  const p: Portfolio = { cash: 0, tokens: {} };
  const read = (name: string, index: number): number => {
    const b = balances.balances.find((x) => x.token === index);
    if (!b) return 0;
    if (num(b.hold, "Held balance") > 0) {
      throw new Error(
        name + " has a held balance. Release it before running this bot.",
      );
    }
    return num(b.total, name + " balance");
  };
  p.cash = read("USDC", 0);
  for (const m of markets) p.tokens[m.coin] = read(m.token, m.tokenIndex);
  return p;
}

export async function settle(
  client: AccountClient,
  state: State,
  file: string,
  attempts = 1,
): Promise<void> {
  for (const e of state.executions) {
    if (e.status !== "pending" || e.note?.startsWith("Rejected:")) continue;
    let failure: Error | undefined;
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (attempt > 0) await sleep(1000);
      try {
        const result = await client.getOrderStatus({
          user: state.account,
          oid: e.cloid,
        });
        if (result.status === "unknownOid") {
          throw new Error(
            "Unknown order " +
              e.cloid +
              ". Check the account before editing the state file; this order will not be resent.",
          );
        }
        const { order, status } = result.order;
        if (status === "open" || status === "triggered") {
          throw new Error("Order " + e.cloid + " is still " + status + ".");
        }
        if (order.coin !== e.order.coin)
          throw new Error("Order market does not match saved order.");
        const expected =
          num(order.origSz, "Original size") - num(order.sz, "Remaining size");
        const filled =
          status === "filled" ? num(order.origSz, "Original size") : expected;
        const fills =
          filled > 0
            ? await client.getUserFillsByTime({
                user: state.account,
                startTime: Math.max(0, e.time - 60000),
              })
            : [];
        const unique = [
          ...new Map(
            fills
              .filter((f) => f.oid === order.oid && f.coin === e.order.coin)
              .map((f) => [f.tid, f]),
          ).values(),
        ];
        const size = unique.reduce((sum, f) => sum + num(f.sz, "Fill size"), 0);
        if (Math.abs(size - filled) > 1e-8) {
          throw new Error(
            "Fills for " +
              e.cloid +
              " are incomplete. Run status --recover later.",
          );
        }
        const costs = new Map<string, number>();
        for (const f of unique) {
          costs.set(
            f.feeToken,
            (costs.get(f.feeToken) ?? 0) + num(f.fee, "Trading cost"),
          );
        }
        e.quantity = size;
        e.value = unique.reduce(
          (sum, f) => sum + num(f.sz, "Fill size") * num(f.px, "Fill price"),
          0,
        );
        e.cost = costs.size === 1 ? [...costs.values()][0] ?? 0 : 0;
        e.costToken = costs.size === 1 ? [...costs.keys()][0] ?? "" : "";
        e.note =
          status +
          (costs.size > 1
            ? "; trading costs " + JSON.stringify(Object.fromEntries(costs))
            : "");
        e.status = "done";
        save(file, state);
        failure = undefined;
        break;
      } catch (error) {
        failure = error instanceof Error ? error : new Error(String(error));
      }
    }
    if (failure) throw failure;
  }
}

export async function sendOrder(
  client: AccountClient,
  state: State,
  file: string,
  m: Market,
  original: Order,
): Promise<void> {
  if (state.executions.some((e) => e.status === "pending")) {
    throw new Error("Recover the pending order before sending another.");
  }
  if (original.skip) return;
  const p = await readAccount(client, state.account, state.markets);
  const order = { ...original };
  const limit = Number(order.price);
  let size = Number(order.size);
  if (order.side === "buy") {
    // Leave part of the USDC balance available for trading costs.
    const reserve = Math.max(state.settings.costBps, 100) / 10000;
    const factor = 10 ** m.szDecimals;
    size = Math.min(
      size,
      Math.floor(
        Number(((p.cash / (limit * (1 + reserve))) * factor).toFixed(6)),
      ) / factor,
    );
  } else {
    const factor = 10 ** m.szDecimals;
    size = Math.min(
      size,
      Math.floor(Number((quantity(p, m.coin) * factor).toFixed(6))) / factor,
    );
  }
  if (size <= 0 || size * limit < 10) {
    console.log(
      "Skipped " +
        m.token +
        ": available balance is insufficient for a 10 USDC order.",
    );
    return;
  }
  order.size = dec(size, m.szDecimals);
  const e: Execution = {
    cloid: "0x" + randomBytes(16).toString("hex"),
    time: Date.now(),
    order,
    status: "pending",
    quantity: 0,
    value: 0,
    cost: 0,
    costToken: "",
  };
  state.executions.push(e);
  save(file, state);
  const wire: OrderWireInput = {
    a: m.assetId,
    b: order.side === "buy",
    p: order.price,
    s: order.size,
    r: false,
    t: { limit: { tif: "Ioc" } },
    c: e.cloid,
  };
  const response = await client.submitOrder({ grouping: "na", orders: [wire] });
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
      "Hyperliquid rejected the " + m.token + " order: " + String(rejection),
    );
  }
  await settle(client, state, file, 4);
  console.log(
    JSON.stringify({
      token: m.token,
      side: order.side,
      filled: e.quantity,
      valueUSDC: e.value,
      tradingCost: e.cost,
      tradingCostToken: e.costToken,
      result: e.note,
    }),
  );
}
// #endregion

async function readQuotes(
  client: Pick<RestClient, "getOrderBook">,
  markets: Market[],
): Promise<Map<string, Quote>> {
  const quotes = new Map<string, Quote>();
  for (const m of markets) {
    quotes.set(
      m.coin,
      quoteFromBook(await client.getOrderBook({ coin: m.coin })),
    );
  }
  return quotes;
}

function display(
  p: Portfolio,
  markets: Market[],
  quotes: Map<string, Quote>,
  orders: Order[],
): void {
  const total = portfolioValue(p, markets, quotes);
  const rows = markets.map((m) => {
    const q = quotes.get(m.coin);
    if (!q) throw new Error("Missing quote.");
    const value = quantity(p, m.coin) * q.mid;
    return {
      asset: m.token,
      quantity: dec(quantity(p, m.coin)),
      valueUSDC: value.toFixed(2),
      currentPercent: ((value / total) * 100).toFixed(2),
      targetPercent: m.target.toFixed(2),
    };
  });
  rows.push({
    asset: "USDC",
    quantity: dec(p.cash),
    valueUSDC: p.cash.toFixed(2),
    currentPercent: ((p.cash / total) * 100).toFixed(2),
    targetPercent: (100 - markets.reduce((s, m) => s + m.target, 0)).toFixed(2),
  });
  console.table(rows);
  if (orders.length) {
    console.table(
      orders.map((o) => ({
        token: o.token,
        side: o.side,
        size: o.size,
        limit: o.price,
        status: o.skip ?? "ready",
      })),
    );
  } else console.log("No rebalancing orders.");
}

function sameMarkets(a: Market[], b: Market[]): boolean {
  return (
    a.length === b.length &&
    a.every(
      (m, i) =>
        m.coin === b[i]?.coin &&
        m.tokenIndex === b[i]?.tokenIndex &&
        m.target === b[i]?.target,
    )
  );
}

function load(file: string): State {
  const v: unknown = JSON.parse(readFileSync(file, "utf8"));
  const finite = (x: unknown): x is number =>
    typeof x === "number" && Number.isFinite(x);
  if (
    !obj(v) ||
    v.version !== 1 ||
    (v.mode !== "paper" && v.mode !== "live") ||
    typeof v.testnet !== "boolean" ||
    typeof v.account !== "string" ||
    !Array.isArray(v.markets) ||
    !v.markets.length ||
    !v.markets.every(
      (m: unknown) =>
        obj(m) &&
        typeof m.input === "string" &&
        typeof m.coin === "string" &&
        typeof m.token === "string" &&
        finite(m.tokenIndex) &&
        finite(m.assetId) &&
        finite(m.szDecimals) &&
        finite(m.target),
    ) ||
    !obj(v.settings) ||
    !["threshold", "slippage", "maxSpread", "maxOrder", "costBps"].every(
      (k) => obj(v.settings) && finite(v.settings[k]),
    ) ||
    !obj(v.portfolio) ||
    !finite(v.portfolio.cash) ||
    !obj(v.portfolio.tokens) ||
    !Object.values(v.portfolio.tokens).every(finite) ||
    !Array.isArray(v.executions) ||
    !v.executions.every(
      (e: unknown) =>
        obj(e) &&
        typeof e.cloid === "string" &&
        finite(e.time) &&
        (e.status === "pending" || e.status === "done") &&
        finite(e.quantity) &&
        finite(e.value) &&
        finite(e.cost) &&
        typeof e.costToken === "string" &&
        obj(e.order) &&
        typeof e.order.coin === "string" &&
        typeof e.order.token === "string" &&
        (e.order.side === "buy" || e.order.side === "sell") &&
        typeof e.order.price === "string" &&
        typeof e.order.size === "string",
    ) ||
    !finite(v.cycles) ||
    !finite(v.initialValue)
  ) {
    throw new Error("Invalid rebalancing state file: " + file);
  }
  if (!isState(v)) throw new Error("Invalid rebalancing state file: " + file);
  return v;
}

function isState(v: unknown): v is State {
  // load() checks the persisted structure before calling this helper.
  return obj(v) && v.version === 1;
}

export async function cycle(
  client: AccountClient,
  state: State,
  file: string,
  stopped: () => boolean = () => false,
): Promise<void> {
  await settle(client, state, file);
  if (state.mode === "live") {
    state.portfolio = await readAccount(client, state.account, state.markets);
  }
  const quotes = await readQuotes(client, state.markets);
  if (state.initialValue === 0) {
    state.initialValue = portfolioValue(state.portfolio, state.markets, quotes);
  }
  const orders = planOrders(
    state.portfolio,
    state.markets,
    quotes,
    state.settings,
  );
  console.log(
    "Cycle " + (state.cycles + 1) + " at " + new Date().toISOString(),
  );
  display(state.portfolio, state.markets, quotes, orders);
  try {
    for (const original of orders) {
      if (stopped()) break;
      if (original.skip) continue;
      const m = state.markets.find((x) => x.coin === original.coin);
      if (!m) throw new Error("Unknown market.");
      let order = original;
      const fresh = quoteFromBook(await client.getOrderBook({ coin: m.coin }));
      if (order.side === "buy" && state.mode === "live") {
        const p = await readAccount(client, state.account, state.markets);
        const available = p.cash;
        const total = portfolioValue(
          p,
          state.markets,
          new Map([...quotes, [m.coin, fresh]]),
        );
        const cashTarget = Math.max(
          0,
          100 - state.markets.reduce((s, x) => s + x.target, 0),
        );
        const spendable = Math.max(0, available - (total * cashTarget) / 100);
        const factor = 10 ** m.szDecimals;
        const size = Math.min(
          Number(order.size),
          Math.floor(Number(((spendable / fresh.ask) * factor).toFixed(6))) /
            factor,
        );
        order = { ...order, size: dec(size, m.szDecimals) };
        if (size * fresh.ask < 10) {
          console.log(
            "Skipped " + m.token + ": insufficient USDC above the cash target.",
          );
          continue;
        }
      }
      if (state.mode === "live") {
        await sendOrder(client, state, file, m, order);
      } else {
        // Preserve the USDC allocation when an earlier sale did not fill.
        if (order.side === "buy") {
          const total = portfolioValue(state.portfolio, state.markets, quotes);
          const cashTarget =
            100 - state.markets.reduce((s, x) => s + x.target, 0);
          const spendable = Math.max(
            0,
            state.portfolio.cash - (total * cashTarget) / 100,
          );
          const factor = 10 ** m.szDecimals;
          const size = Math.min(
            Number(order.size),
            Math.floor(
              Number(
                (
                  (spendable /
                    (fresh.ask * (1 + state.settings.costBps / 10000))) *
                  factor
                ).toFixed(6),
              ),
            ) / factor,
          );
          order = { ...order, size: dec(size, m.szDecimals) };
        }
        const result = applySimulation(
          state.portfolio,
          m,
          order,
          fresh,
          state.settings.costBps,
        );
        if (result) {
          state.executions.push({
            cloid: "",
            time: Date.now(),
            order: result.order,
            status: "done",
            quantity: Number(result.order.size),
            value: Number(result.order.size) * result.price,
            cost: result.cost,
            costToken: "USDC",
            note: "paper",
          });
        }
      }
      save(file, state);
    }
  } finally {
    if (state.mode === "live") {
      try {
        const balances = await client.getSpotBalances({ user: state.account });
        state.portfolio.cash = num(
          balances.balances.find((b) => b.token === 0)?.total ?? "0",
          "USDC",
        );
        for (const m of state.markets) {
          state.portfolio.tokens[m.coin] = num(
            balances.balances.find((b) => b.token === m.tokenIndex)?.total ??
              "0",
            m.token,
          );
        }
      } catch (error) {
        console.error(
          "Could not refresh balances:",
          error instanceof Error ? error.message : String(error),
        );
      }
    }
    state.cycles++;
    save(file, state);
  }
  console.log(
    JSON.stringify({
      portfolioValueUSDC: Number(
        portfolioValue(
          state.portfolio,
          state.markets,
          await readQuotes(client, state.markets),
        ).toFixed(4),
      ),
    }),
  );
}

export async function main(args = process.argv.slice(2)): Promise<void> {
  const { values: v, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      targets: { type: "string" },
      capital: { type: "string" },
      threshold: { type: "string" },
      slippage: { type: "string" },
      "max-spread": { type: "string" },
      "max-order": { type: "string" },
      "cost-bps": { type: "string" },
      days: { type: "string" },
      interval: { type: "string" },
      check: { type: "string" },
      minutes: { type: "string" },
      state: { type: "string" },
      out: { type: "string" },
      once: { type: "boolean", default: false },
      testnet: { type: "boolean", default: false },
      mainnet: { type: "boolean", default: false },
      execute: { type: "boolean", default: false },
      recover: { type: "boolean", default: false },
    },
  });
  const command = positionals[0] ?? "preview";
  if (
    positionals.length > 1 ||
    !["preview", "backtest", "paper", "trade", "status"].includes(command)
  ) {
    throw new Error("Use preview, backtest, paper, trade or status.");
  }
  if (v.testnet && v.mainnet) throw new Error("Choose --testnet or --mainnet.");
  if (v.execute && command !== "trade")
    throw new Error("--execute is only used with trade.");
  const file =
    v.state ??
    (command === "paper"
      ? "hyperliquid-rebalance-paper.json"
      : "hyperliquid-rebalance-live.json");

  const printState = (state: State): void => {
    console.log(
      JSON.stringify(
        {
          mode: state.mode,
          network: state.testnet ? "testnet" : "mainnet",
          cycles: state.cycles,
          portfolio: state.portfolio,
        },
        null,
        2,
      ),
    );
    if (state.executions.length) {
      console.table(
        state.executions.map((e) => ({
          time: new Date(e.time).toISOString(),
          token: e.order.token,
          side: e.order.side,
          status: e.status,
          quantity: e.quantity,
          valueUSDC: e.value.toFixed(4),
          tradingCost: e.cost,
          costToken: e.costToken,
          clientOrderId: e.cloid,
          note: e.note ?? "",
        })),
      );
    }
  };

  const locked = async (fn: () => Promise<void>): Promise<void> => {
    const lock = file + ".lock";
    const fd = openSync(lock, "wx", 0o600);
    try {
      writeFileSync(fd, String(process.pid));
      await fn();
    } finally {
      closeSync(fd);
      unlinkSync(lock);
    }
  };

  if (command === "status") {
    const state = load(file);
    if (v.recover) {
      await locked(async () => {
        const current = load(file);
        if (current.mode !== "live")
          throw new Error("Recovery requires a live state file.");
        await settle(
          new RestClient({ testnet: current.testnet }),
          current,
          file,
          4,
        );
        printState(current);
      });
    } else printState(state);
    return;
  }

  const live = command === "trade" && Boolean(v.execute);
  if (live && !v.testnet && !v.mainnet) {
    throw new Error("Select --testnet or --mainnet before sending orders.");
  }
  const persistent = command === "paper" || live;
  const mode = live ? "live" : "paper";
  let testnet = Boolean(v.testnet);
  let account = "";
  let privateKey = "";
  if (command === "preview" || command === "trade") {
    account = (process.env.HYPERLIQUID_ACCOUNT_ADDRESS ?? "").toLowerCase();
  }
  if (account && !/^0x[0-9a-f]{40}$/.test(account)) {
    throw new Error("HYPERLIQUID_ACCOUNT_ADDRESS must be a wallet address.");
  }
  if (command === "trade" && !account) {
    throw new Error("Set HYPERLIQUID_ACCOUNT_ADDRESS.");
  }
  if (live) {
    privateKey = process.env.HYPERLIQUID_API_WALLET_KEY ?? "";
    if (!privateKey) throw new Error("Set HYPERLIQUID_API_WALLET_KEY.");
  }

  const run = async (): Promise<void> => {
    const existing = persistent && existsSync(file) ? load(file) : undefined;
    if (existing && !v.testnet && !v.mainnet) testnet = existing.testnet;
    if (live && existing && existing.testnet !== testnet) {
      throw new Error("The state file belongs to another network.");
    }
    if (
      existing &&
      (existing.mode !== mode ||
        existing.testnet !== testnet ||
        existing.account !== (persistent && mode === "live" ? account : ""))
    ) {
      throw new Error(
        "The state file belongs to another mode, network or account.",
      );
    }
    const client = new RestClient(
      {
        testnet,
        ...(live ? { privateKey, accountAddress: account } : {}),
      },
      { timeout: 10000 },
    );
    if (existing) await settle(client, existing, file);

    const specification =
      v.targets ??
      (existing
        ? existing.markets.map((m) => m.coin + ":" + m.target).join(",")
        : testnet
          ? "PURR/USDC:50"
          : "HYPE/USDC:40,PURR/USDC:30");
    const markets = await resolveMarkets(client, specification);
    if (existing && !sameMarkets(existing.markets, markets)) {
      throw new Error(
        "Targets differ from the saved session. Use a new --state file.",
      );
    }
    const old = existing?.settings;
    const settings: Settings = {
      threshold: option(
        v.threshold,
        old?.threshold ?? 5,
        "--threshold",
        0.1,
        100,
      ),
      slippage: option(v.slippage, old?.slippage ?? 0.3, "--slippage", 0, 5),
      maxSpread: option(
        v["max-spread"],
        old?.maxSpread ?? 1,
        "--max-spread",
        0.01,
        20,
      ),
      maxOrder: option(
        v["max-order"],
        old?.maxOrder ?? 1000,
        "--max-order",
        10,
        1000000,
      ),
      costBps: option(v["cost-bps"], old?.costBps ?? 0, "--cost-bps", 0, 100),
    };
    if (old && JSON.stringify(old) !== JSON.stringify(settings)) {
      throw new Error(
        "Settings differ from the saved session. Use a new --state file.",
      );
    }
    const capital = option(v.capital, 1000, "--capital", 10, 10000000);

    if (command === "backtest") {
      const intervals = {
        "15m": 900000,
        "1h": 3600000,
        "4h": 14400000,
        "1d": 86400000,
      } as const;
      const interval = v.interval ?? "4h";
      if (
        interval !== "15m" &&
        interval !== "1h" &&
        interval !== "4h" &&
        interval !== "1d"
      ) {
        throw new Error("--interval must be 15m, 1h, 4h or 1d.");
      }
      const candleInterval: GetCandlesRequest["interval"] = interval;
      const days = option(v.days, 30, "--days", 1, 365);
      const check = option(v.check, 1, "--check", 1, 1000, true);
      const end = Date.now();
      const histories: Candle[][] = [];
      for (const m of markets) {
        const candles = await client.getCandles({
          coin: m.coin,
          interval: candleInterval,
          startTime: end - days * 86400000,
          endTime: end,
        });
        histories.push(candles.filter((c) => c.T < end));
      }
      const result = backtest(markets, histories, settings, capital, check);
      console.log(
        JSON.stringify(
          {
            interval,
            intervalSeconds: intervals[interval] / 1000,
            ...result,
            orders: result.orders.length,
          },
          null,
          2,
        ),
      );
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

    if (!persistent) {
      const p =
        account && command === "trade"
          ? await readAccount(client, account, markets)
          : account
            ? await readAccount(client, account, markets)
            : { cash: capital, tokens: {} };
      const quotes = await readQuotes(client, markets);
      display(p, markets, quotes, planOrders(p, markets, quotes, settings));
      return;
    }

    const minutes = option(v.minutes, 60, "--minutes", 0.01, 10080);
    const checkMinutes = option(v.check, 15, "--check", 0.01, 10080);
    const state: State = existing ?? {
      version: 1,
      mode,
      testnet,
      account: live ? account : "",
      markets,
      settings,
      portfolio: live
        ? await readAccount(client, account, markets)
        : { cash: capital, tokens: {} },
      executions: [],
      cycles: 0,
      initialValue: 0,
    };
    if (existing && v.capital !== undefined) {
      throw new Error(
        "--capital only sets the starting balance of a new paper session.",
      );
    }
    save(file, state);
    const controller = new AbortController();
    const stop = () => controller.abort();
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
    const deadline = Date.now() + minutes * 60000;
    const timer = setTimeout(stop, minutes * 60000);
    try {
      while (!controller.signal.aborted && Date.now() < deadline) {
        await cycle(client, state, file, () => controller.signal.aborted);
        if (v.once) break;
        const remaining = deadline - Date.now();
        if (remaining <= 0) break;
        await sleep(
          Math.min(checkMinutes * 60000, remaining),
          controller.signal,
        );
      }
    } finally {
      clearTimeout(timer);
      process.removeListener("SIGINT", stop);
      process.removeListener("SIGTERM", stop);
    }
  };
  if (persistent) await locked(run);
  else await run();
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
