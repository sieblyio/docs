import {
  RestClient,
  WebsocketClient,
  type FundingHistory,
  type OrderBookResponse,
  type PerpAsset,
  type PerpMarginTable,
} from "@siebly/hyperliquid-api";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";

interface Protection {
  stop: number | null;
  take: number | null;
  trailingPercent: number | null;
}

interface Position extends Protection {
  coin: string;
  size: number;
  entry: number;
  leverage: number;
  margin: number;
  best: number;
  openedAt: number;
  fundingCursor: number;
}

interface Pending extends Protection {
  id: number;
  coin: string;
  direction: 1 | -1;
  size: number;
  limit: number;
  leverage: number;
}

interface Event {
  time: string;
  type: "open" | "close" | "funding" | "margin" | "order" | "cancel";
  coin: string;
  side: string;
  size: number;
  price: number;
  realised: number;
  amount: number;
  reason: string;
}

interface Account {
  version: 1;
  testnet: boolean;
  initialCash: number;
  cash: number;
  nextId: number;
  positions: Position[];
  orders: Pending[];
  events: Event[];
}

interface Market {
  coin: string;
  asset: PerpAsset;
  tiers: PerpMarginTable["marginTiers"];
  mark: number;
}

const { values: v, positionals } = parseArgs({
  allowPositionals: true,
  strict: true,
  options: {
    state: { type: "string", default: "hyperliquid-paper.json" },
    testnet: { type: "boolean", default: false },
    cash: { type: "string" },
    coin: { type: "string" },
    side: { type: "string" },
    size: { type: "string" },
    value: { type: "string" },
    leverage: { type: "string" },
    price: { type: "string" },
    stop: { type: "string" },
    take: { type: "string" },
    trailing: { type: "string" },
    clear: { type: "boolean", default: false },
    id: { type: "string" },
    amount: { type: "string" },
    seconds: { type: "string" },
    format: { type: "string" },
    out: { type: "string" },
  },
});

const testnet = v.testnet ?? false;
const client = new RestClient(testnet ? { testnet: true } : {});
const statePath = resolve(v.state ?? "hyperliquid-paper.json");

function required(value: string | undefined, name: string): string {
  if (value === undefined || value === "") throw new Error("Missing --" + name);
  return value;
}

function number(
  value: string | undefined,
  name: string,
  fallback?: number,
): number {
  const n =
    value === undefined && fallback !== undefined
      ? fallback
      : Number(required(value, name));
  if (!Number.isFinite(n))
    throw new Error("--" + name + " must be a finite number");
  return n;
}

function positive(
  value: string | undefined,
  name: string,
  fallback?: number,
): number {
  const n = number(value, name, fallback);
  if (n <= 0) throw new Error("--" + name + " must be greater than zero");
  return n;
}

function optional(value: string | undefined, name: string): number | null {
  return value === undefined ? null : positive(value, name);
}

function floor(size: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.floor(size * factor + 1e-8) / factor;
}

function clean(n: number): number {
  return Math.abs(n) < 1e-10 ? 0 : Number(n.toFixed(12));
}

function record(
  a: Account,
  type: Event["type"],
  coin: string,
  side: string,
  size: number,
  price: number,
  realised: number,
  amount: number,
  reason: string,
): void {
  a.events.push({
    time: new Date().toISOString(),
    type,
    coin,
    side,
    size: clean(size),
    price,
    realised: clean(realised),
    amount: clean(amount),
    reason,
  });
}

const metadata = new Map<
  string,
  Awaited<ReturnType<RestClient["getPerpAssetContexts"]>>
>();
let collateral: Map<number, string> | undefined;

function clearCache(): void {
  metadata.clear();
}

async function market(input: string): Promise<Market> {
  const resolved = await client.resolveAsset(input);
  if (resolved.kind !== "perp" && resolved.kind !== "hip3") {
    throw new Error(input + " is not a perpetual market");
  }
  const coin = resolved.canonicalName;
  const parts = coin.split(":");
  const dex = parts.length > 1 ? parts[0] ?? "" : "";
  let data = metadata.get(dex);
  if (!data) {
    data = await client.getPerpAssetContexts(dex ? { dex } : {});
    metadata.set(dex, data);
  }
  const [meta, contexts] = data;
  const index = meta.universe.findIndex((asset) => asset.name === coin);
  const asset = meta.universe[index];
  const context = contexts[index];
  if (!asset || !context) throw new Error("Market not found: " + coin);
  if (!collateral) {
    const spot = await client.getSpotMetadata();
    collateral = new Map(spot.tokens.map((token) => [token.index, token.name]));
  }
  if (collateral.get(meta.collateralToken) !== "USDC") {
    throw new Error(
      coin +
        " does not use USDC collateral; this paper account supports USDC markets",
    );
  }
  const mark = Number(context.markPx);
  if (!Number.isFinite(mark) || mark <= 0)
    throw new Error("No mark price for " + coin);
  const tiers = meta.marginTables.find(
    ([id]) => id === asset.marginTableId,
  )?.[1].marginTiers ?? [{ lowerBound: "0", maxLeverage: asset.maxLeverage }];
  return { coin, asset, tiers, mark };
}

function maintenance(m: Market, notional: number): number {
  const tiers = [...m.tiers].sort(
    (x, y) => Number(x.lowerBound) - Number(y.lowerBound),
  );
  let rate = 1 / (2 * m.asset.maxLeverage);
  let deduction = 0;
  for (let i = 0; i < tiers.length; i++) {
    const tier = tiers[i];
    if (!tier || notional < Number(tier.lowerBound)) break;
    const next = 1 / (2 * tier.maxLeverage);
    if (i > 0) deduction += Number(tier.lowerBound) * (next - rate);
    rate = next;
  }
  return Math.max(0, notional * rate - deduction);
}

function maxLeverage(m: Market, notional: number): number {
  let result = m.asset.maxLeverage;
  for (const tier of [...m.tiers].sort(
    (x, y) => Number(x.lowerBound) - Number(y.lowerBound),
  )) {
    if (notional >= Number(tier.lowerBound))
      result = Math.min(result, tier.maxLeverage);
  }
  return result;
}

function reserve(o: Pending): number {
  return (o.size * o.limit) / o.leverage;
}

function reserved(a: Account): number {
  return a.orders.reduce((sum, o) => sum + reserve(o), 0);
}

function available(a: Account): number {
  return a.cash - reserved(a);
}

function equity(p: Position, price: number): number {
  return p.margin + p.size * (price - p.entry);
}

function liquidationPrice(p: Position, m: Market): number | null {
  const rate = 1 / (2 * maxLeverage(m, Math.abs(p.size) * m.mark));
  const mm = maintenance(m, Math.abs(p.size) * m.mark);
  const deduction = Math.max(0, Math.abs(p.size) * m.mark * rate - mm);
  // margin + size * (price - entry) = abs(size) * price * rate - deduction
  const denominator = p.size - Math.abs(p.size) * rate;
  if (denominator === 0) return null;
  const price = (p.size * p.entry - p.margin - deduction) / denominator;
  return price > 0 ? price : null;
}

const books = new Map<string, OrderBookResponse>();

async function book(coin: string): Promise<OrderBookResponse> {
  const cached = books.get(coin);
  if (cached) return cached;
  const result = await client.getOrderBook({ coin });
  if (!result.levels[0].length || !result.levels[1].length) {
    throw new Error("Empty order book for " + coin);
  }
  if (Date.now() - result.time > 60_000)
    throw new Error("Stale order book for " + coin);
  const copy: OrderBookResponse = {
    ...result,
    levels: [
      result.levels[0].map((level) => ({ ...level })),
      result.levels[1].map((level) => ({ ...level })),
    ],
  };
  books.set(coin, copy);
  return copy;
}

function protection(): Protection {
  const trailingPercent = optional(v.trailing, "trailing");
  if (trailingPercent !== null && trailingPercent >= 100) {
    throw new Error("--trailing must be below 100");
  }
  return {
    stop: optional(v.stop, "stop"),
    take: optional(v.take, "take"),
    trailingPercent,
  };
}

function validateProtection(
  p: Protection,
  direction: number,
  price: number,
): void {
  if (p.stop !== null && (direction > 0 ? p.stop >= price : p.stop <= price)) {
    throw new Error("Stop-loss is on the wrong side of price " + price);
  }
  if (p.take !== null && (direction > 0 ? p.take <= price : p.take >= price)) {
    throw new Error("Take-profit is on the wrong side of price " + price);
  }
}

function cancelledOrders(a: Account, coin: string, reason: string): void {
  for (const o of a.orders.filter((order) => order.coin === coin)) {
    record(
      a,
      "cancel",
      coin,
      o.direction > 0 ? "long" : "short",
      o.size,
      o.limit,
      0,
      0,
      reason,
    );
  }
  a.orders = a.orders.filter((order) => order.coin !== coin);
}

// Walk one side of the book and consume liquidity so later fills cannot reuse it.
async function walk(
  m: Market,
  buy: boolean,
  size: number,
  limit: number | null,
  maxNotional = Infinity,
): Promise<{ size: number; price: number; notional: number }> {
  const b = await book(m.coin);
  let filled = 0;
  let notional = 0;
  for (const level of b.levels[buy ? 1 : 0]) {
    const price = Number(level.px);
    if (limit !== null && (buy ? price > limit : price < limit)) break;
    const remaining = clean(size - filled);
    if (remaining <= 0) break;
    let take = Math.min(remaining, Number(level.sz));
    if (Number.isFinite(maxNotional)) {
      take = Math.min(take, Math.max(0, maxNotional - notional) / price);
    }
    take = floor(take, m.asset.szDecimals);
    if (take <= 0) {
      if (Number.isFinite(maxNotional)) break;
      continue;
    }
    filled = clean(filled + take);
    notional += take * price;
    level.sz = String(clean(Number(level.sz) - take));
  }
  return { size: filled, price: filled > 0 ? notional / filled : 0, notional };
}

async function enter(
  a: Account,
  m: Market,
  o: Pending,
  limit: number | null,
): Promise<number> {
  const existing = a.positions.find((p) => p.coin === m.coin);
  if (existing && Math.sign(existing.size) !== o.direction) {
    throw new Error(
      "Close the existing " +
        m.coin +
        " position before opening the opposite direction",
    );
  }
  if (existing && existing.leverage !== o.leverage) {
    throw new Error(
      "Existing " +
        m.coin +
        " position uses " +
        existing.leverage +
        "x leverage",
    );
  }
  if (m.asset.isDelisted) throw new Error(m.coin + " is delisted");

  const fill = await walk(
    m,
    o.direction > 0,
    o.size,
    limit,
    Math.max(0, available(a)) * o.leverage,
  );
  if (fill.size <= 0) return 0;

  const margin = fill.notional / o.leverage;
  const combined =
    (existing ? Math.abs(existing.size) * fill.price : 0) + fill.notional;
  const allowed = maxLeverage(m, combined);
  if (o.leverage > allowed) {
    throw new Error(
      m.coin + " allows at most " + allowed + "x leverage for this position",
    );
  }
  a.cash -= margin;
  if (existing) {
    const oldSize = Math.abs(existing.size);
    const newSize = oldSize + fill.size;
    existing.entry = (existing.entry * oldSize + fill.notional) / newSize;
    existing.size = clean(o.direction * newSize);
    existing.margin += margin;
    if (o.stop !== null) existing.stop = o.stop;
    if (o.take !== null) existing.take = o.take;
    if (o.trailingPercent !== null) {
      existing.trailingPercent = o.trailingPercent;
      existing.best = m.mark;
    }
  } else {
    const now = Date.now();
    a.positions.push({
      coin: m.coin,
      size: clean(o.direction * fill.size),
      entry: fill.price,
      leverage: o.leverage,
      margin,
      stop: o.stop,
      take: o.take,
      trailingPercent: o.trailingPercent,
      best: fill.price,
      openedAt: now,
      fundingCursor: now,
    });
  }
  record(
    a,
    "open",
    m.coin,
    o.direction > 0 ? "long" : "short",
    fill.size,
    fill.price,
    0,
    -margin,
    limit === null ? "market" : "limit",
  );
  return fill.size;
}

function reduce(
  a: Account,
  p: Position,
  size: number,
  price: number,
  reason: string,
): void {
  const absolute = Math.abs(p.size);
  const closing = Math.min(size, absolute);
  const fraction = closing / absolute;
  const released = p.margin * fraction;
  const pnl = Math.sign(p.size) * closing * (price - p.entry);
  // An isolated position cannot lose more than the collateral allocated to it in this simulation.
  const returned = Math.max(0, released + pnl);
  const realised = returned - released;
  a.cash += returned;
  record(
    a,
    "close",
    p.coin,
    p.size > 0 ? "sell" : "buy",
    closing,
    price,
    realised,
    returned,
    reason,
  );
  p.size = clean(p.size - Math.sign(p.size) * closing);
  p.margin -= released;
  if (p.size === 0)
    a.positions = a.positions.filter((position) => position !== p);
}

async function closePosition(
  a: Account,
  p: Position,
  m: Market,
  size: number,
  reason: string,
): Promise<void> {
  const fill = await walk(m, p.size < 0, size, null);
  if (fill.size > 0) reduce(a, p, fill.size, fill.price, reason);
  else console.error("No liquidity available to close " + p.coin);
}

async function fundingHistory(
  coin: string,
  start: number,
  end: number,
): Promise<FundingHistory[]> {
  const rows = new Map<number, FundingHistory>();
  let cursor = start;
  for (let page = 0; page < 100; page++) {
    const batch = await client.getFundingHistory({
      coin,
      startTime: cursor,
      endTime: end,
    });
    let latest = cursor - 1;
    for (const row of batch) {
      if (row.time >= start && row.time <= end) rows.set(row.time, row);
      latest = Math.max(latest, row.time);
    }
    if (batch.length < 500 || latest < cursor) {
      return [...rows.values()].sort((x, y) => x.time - y.time);
    }
    cursor = latest + 1;
    if (cursor > end) return [...rows.values()].sort((x, y) => x.time - y.time);
    await sleep(200);
  }
  throw new Error("Too many funding pages for " + coin);
}

async function applyFunding(a: Account, p: Position, m: Market): Promise<void> {
  const end = Date.now();
  const rows = await fundingHistory(p.coin, p.fundingCursor + 1, end);
  if (!rows.length) return;
  const first = rows[0];
  if (!first) return;
  const interval = end - first.time < 4000 * 3_600_000 ? "1h" : "1d";
  const candles = await client.getCandles({
    coin: p.coin,
    interval,
    startTime: first.time - (interval === "1h" ? 3_600_000 : 86_400_000),
    endTime: end,
  });
  for (const row of rows) {
    const candle = candles.find((c) => c.t <= row.time && c.T >= row.time);
    const price = candle ? Number(candle.o) : m.mark;
    const rate = Number(row.fundingRate);
    if (!Number.isFinite(price) || !Number.isFinite(rate)) {
      throw new Error("Invalid funding data for " + p.coin);
    }
    const payment = -p.size * price * rate;
    p.margin += payment;
    p.fundingCursor = row.time;
    record(
      a,
      "funding",
      p.coin,
      p.size > 0 ? "long" : "short",
      Math.abs(p.size),
      price,
      0,
      payment,
      candle ? interval + " candle opening price" : "current mark price",
    );
  }
}

async function sync(a: Account): Promise<void> {
  clearCache();
  books.clear();
  const coins = [
    ...new Set([
      ...a.positions.map((p) => p.coin),
      ...a.orders.map((o) => o.coin),
    ]),
  ];
  for (const coin of coins) {
    const m = await market(coin);
    const p = a.positions.find((position) => position.coin === coin);
    if (p) {
      await applyFunding(a, p, m);
      const long = p.size > 0;
      p.best = long ? Math.max(p.best, m.mark) : Math.min(p.best, m.mark);
      let reason = "";
      if (m.asset.isDelisted) {
        reduce(a, p, Math.abs(p.size), m.mark, "delisted");
        cancelledOrders(a, coin, "delisted");
        continue;
      }
      if (equity(p, m.mark) <= maintenance(m, Math.abs(p.size) * m.mark)) {
        reduce(a, p, Math.abs(p.size), m.mark, "liquidation");
        cancelledOrders(a, coin, "liquidation");
        continue;
      }
      if (p.stop !== null && (long ? m.mark <= p.stop : m.mark >= p.stop))
        reason = "stop-loss";
      else if (p.take !== null && (long ? m.mark >= p.take : m.mark <= p.take))
        reason = "take-profit";
      else if (p.trailingPercent !== null) {
        const trigger =
          p.best * (1 + ((long ? -1 : 1) * p.trailingPercent) / 100);
        if (long ? m.mark <= trigger : m.mark >= trigger)
          reason = "trailing-stop";
      }
      if (reason) {
        cancelledOrders(a, coin, reason);
        await closePosition(a, p, m, Math.abs(p.size), reason);
      }
    }

    for (const o of a.orders.filter((order) => order.coin === coin)) {
      a.orders = a.orders.filter((order) => order.id !== o.id);
      if (m.asset.isDelisted) {
        record(
          a,
          "cancel",
          coin,
          o.direction > 0 ? "long" : "short",
          o.size,
          o.limit,
          0,
          0,
          "delisted",
        );
        continue;
      }
      const filled = await enter(a, m, o, o.limit);
      o.size = clean(o.size - filled);
      if (o.size > 0) a.orders.push(o);
    }
    a.orders.sort((x, y) => x.id - y.id);
  }
}

async function open(a: Account): Promise<void> {
  const m = await market(required(v.coin, "coin"));
  const side = required(v.side, "side");
  if (side !== "long" && side !== "short")
    throw new Error("--side must be long or short");
  const direction = side === "long" ? 1 : -1;
  if ((v.size === undefined) === (v.value === undefined)) {
    throw new Error("Specify either --size or --value");
  }
  const leverage = positive(v.leverage, "leverage", 1);
  const limit = optional(v.price, "price");
  const b = await book(m.coin);
  const best = b.levels[direction > 0 ? 1 : 0][0];
  if (!best) throw new Error("Empty order book");
  const reference = limit ?? Number(best.px);
  const size = floor(
    v.size !== undefined
      ? positive(v.size, "size")
      : positive(v.value, "value") / reference,
    m.asset.szDecimals,
  );
  if (size <= 0 || size * reference < 10) {
    throw new Error("Order must be worth at least 10 USDC after rounding");
  }
  if (leverage > maxLeverage(m, size * reference)) {
    throw new Error("Leverage exceeds the limit for " + m.coin);
  }
  const guards = protection();
  validateProtection(guards, direction, reference);
  if (
    a.orders.some(
      (o) =>
        o.coin === m.coin &&
        (o.direction !== direction || o.leverage !== leverage),
    )
  ) {
    throw new Error(
      "Cancel existing " +
        m.coin +
        " orders with a different direction or leverage first",
    );
  }
  const requiredMargin = (size * reference) / leverage;
  if (requiredMargin > available(a) + 1e-8)
    throw new Error("Insufficient virtual USDC");

  const o: Pending = {
    id: a.nextId++,
    coin: m.coin,
    direction,
    size,
    limit: reference,
    leverage,
    ...guards,
  };
  // Reserve the requested margin for this order by holding other pending orders aside.
  const filled = await enter(a, m, o, limit);
  const remaining = clean(size - filled);
  if (limit !== null && remaining > 0) {
    const rest = { ...o, size: remaining };
    // A short order can fill above its limit, consuming more collateral than estimated.
    if (reserve(rest) > available(a) + 1e-8) {
      record(
        a,
        "cancel",
        m.coin,
        side,
        remaining,
        reference,
        0,
        0,
        "insufficient collateral for remainder",
      );
    } else {
      a.orders.push(rest);
      record(
        a,
        "order",
        m.coin,
        side,
        remaining,
        reference,
        0,
        0,
        "order " + o.id,
      );
    }
  } else if (remaining > 0) {
    record(
      a,
      "cancel",
      m.coin,
      side,
      remaining,
      reference,
      0,
      0,
      "unfilled market remainder",
    );
  }
}

async function status(a: Account): Promise<void> {
  const positions = [];
  let total = a.cash;
  let used = 0;
  for (const p of a.positions) {
    const m = await market(p.coin);
    const value = equity(p, m.mark);
    total += Math.max(0, value);
    used += p.margin;
    positions.push({
      coin: p.coin,
      side: p.size > 0 ? "long" : "short",
      size: Math.abs(p.size),
      entry: p.entry,
      mark: m.mark,
      leverage: p.leverage,
      margin: p.margin,
      unrealised: p.size * (m.mark - p.entry),
      liquidation: liquidationPrice(p, m),
      stop: p.stop,
      take: p.take,
      trailingPercent: p.trailingPercent,
    });
  }
  console.log(
    JSON.stringify(
      {
        network: a.testnet ? "testnet" : "mainnet",
        initialCash: a.initialCash,
        available: available(a),
        reservedForOrders: reserved(a),
        positionMargin: used,
        equity: total,
        change: total - a.initialCash,
        positions,
        orders: a.orders,
      },
      null,
      2,
    ),
  );
}

function save(a: Account, initial = false): void {
  mkdirSync(dirname(statePath), { recursive: true });
  const text = JSON.stringify(a, null, 2) + "\n";
  if (initial) {
    writeFileSync(statePath, text, { flag: "wx", mode: 0o600 });
    return;
  }
  const temp = statePath + "." + process.pid + ".tmp";
  try {
    writeFileSync(temp, text, { mode: 0o600 });
    renameSync(temp, statePath);
  } finally {
    if (existsSync(temp)) unlinkSync(temp);
  }
}

function initial(): Account {
  const cash = positive(v.cash, "cash", 10_000);
  return {
    version: 1,
    testnet,
    initialCash: cash,
    cash,
    nextId: 1,
    positions: [],
    orders: [],
    events: [],
  };
}

function load(): Account {
  if (!existsSync(statePath))
    throw new Error("Paper account not found. Run init first.");
  const a = JSON.parse(readFileSync(statePath, "utf8")) as Account;
  if (
    a.version !== 1 ||
    !Array.isArray(a.positions) ||
    !Array.isArray(a.orders) ||
    !Array.isArray(a.events) ||
    !Number.isFinite(a.cash)
  ) {
    throw new Error("Invalid paper account file");
  }
  if (a.testnet !== testnet) {
    throw new Error(
      "This paper account belongs to " + (a.testnet ? "Testnet" : "Mainnet"),
    );
  }
  return a;
}

function findPosition(a: Account, coin: string): Position {
  const p = a.positions.find((position) => position.coin === coin);
  if (!p) throw new Error("No open paper position for " + coin);
  return p;
}

function history(a: Account): void {
  let text: string;
  const format = v.format ?? "json";
  if (format === "json") text = JSON.stringify(a.events, null, 2) + "\n";
  else if (format === "csv") {
    const columns: (keyof Event)[] = [
      "time",
      "type",
      "coin",
      "side",
      "size",
      "price",
      "realised",
      "amount",
      "reason",
    ];
    const escape = (value: string | number): string =>
      '"' + String(value).replaceAll('"', '""') + '"';
    text =
      [
        columns.join(","),
        ...a.events.map((e) => columns.map((key) => escape(e[key])).join(",")),
      ].join("\n") + "\n";
  } else throw new Error("--format must be json or csv");
  if (v.out) {
    mkdirSync(dirname(resolve(v.out)), { recursive: true });
    writeFileSync(v.out, text, { flag: "wx", mode: 0o600 });
  } else process.stdout.write(text);
}

async function execute(a: Account, command: string): Promise<void> {
  if (command === "close" && v.coin === "all") {
    if (v.size !== undefined)
      throw new Error("--size cannot be used with --coin all");
    for (const p of [...a.positions]) {
      const m = await market(p.coin);
      cancelledOrders(a, p.coin, "manual close");
      await closePosition(a, p, m, Math.abs(p.size), "manual");
    }
    return;
  }
  if (command === "cancel") {
    const id = positive(v.id, "id");
    const o = a.orders.find((order) => order.id === id);
    if (!o) throw new Error("No open paper order " + id);
    a.orders = a.orders.filter((order) => order.id !== id);
    record(
      a,
      "cancel",
      o.coin,
      o.direction > 0 ? "long" : "short",
      o.size,
      o.limit,
      0,
      0,
      "manual",
    );
    return;
  }
  if (command === "open") {
    await open(a);
    return;
  }
  const m = await market(required(v.coin, "coin"));
  const p = findPosition(a, m.coin);
  if (command === "close") {
    const size =
      v.size === undefined
        ? Math.abs(p.size)
        : floor(positive(v.size, "size"), m.asset.szDecimals);
    if (size <= 0 || size > Math.abs(p.size))
      throw new Error("Invalid closing size");
    if (size === Math.abs(p.size)) cancelledOrders(a, p.coin, "manual close");
    await closePosition(a, p, m, size, "manual");
  } else if (command === "protect") {
    const next = protection();
    if (
      !v.clear &&
      next.stop === null &&
      next.take === null &&
      next.trailingPercent === null
    ) {
      throw new Error("Specify --stop, --take, --trailing or --clear");
    }
    const merged: Protection = v.clear
      ? { stop: null, take: null, trailingPercent: null }
      : {
          stop: next.stop ?? p.stop,
          take: next.take ?? p.take,
          trailingPercent: next.trailingPercent ?? p.trailingPercent,
        };
    validateProtection(merged, Math.sign(p.size), m.mark);
    Object.assign(p, merged);
    if (next.trailingPercent !== null) p.best = m.mark;
  } else if (command === "margin") {
    const amount = number(v.amount, "amount");
    if (amount === 0) throw new Error("--amount cannot be zero");
    if (amount > available(a)) throw new Error("Insufficient virtual USDC");
    if (amount < 0) {
      const minimum = (Math.abs(p.size) * p.entry) / p.leverage;
      if (p.margin + amount < minimum - 1e-8) {
        throw new Error(
          "Cannot reduce margin below the initial margin of the position",
        );
      }
      const price = (await book(p.coin)).levels[p.size > 0 ? 0 : 1][0];
      if (
        !price ||
        equity({ ...p, margin: p.margin + amount }, m.mark) <=
          maintenance(m, Math.abs(p.size) * m.mark)
      ) {
        throw new Error("Remaining margin is too low");
      }
    }
    p.margin += amount;
    a.cash -= amount;
    record(
      a,
      "margin",
      p.coin,
      p.size > 0 ? "long" : "short",
      0,
      m.mark,
      0,
      amount,
      "adjust isolated margin",
    );
  } else throw new Error("Unknown command: " + command);
}

async function watch(a: Account): Promise<void> {
  const seconds = positive(v.seconds, "seconds", 60);
  const ws = new WebsocketClient(testnet ? { testnet: true } : {});
  let stopped = false;
  let changed = false;
  const stop = (): void => {
    stopped = true;
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  ws.on("exception", (event: unknown) => console.error(event));
  ws.on("message", (event) => {
    if (event.channel === "l2Book") changed = true;
  });
  const coins = [
    ...new Set([
      ...a.positions.map((p) => p.coin),
      ...a.orders.map((o) => o.coin),
    ]),
  ];
  try {
    if (!coins.length) throw new Error("No open positions or orders to watch");
    await ws.subscribe(
      coins.map((coin) => ({ type: "l2Book" as const, coin })),
    );
    const end = Date.now() + seconds * 1000;
    let last = 0;
    while (!stopped && Date.now() < end) {
      if (
        (changed && Date.now() - last >= 2000) ||
        Date.now() - last >= 10_000
      ) {
        const next = structuredClone(a);
        const before = a.events.length;
        try {
          await sync(next);
          save(next);
          Object.assign(a, next);
          for (const event of a.events.slice(before))
            console.log(JSON.stringify(event));
          changed = false;
        } catch (error) {
          console.error(error instanceof Error ? error.message : error);
        }
        last = Date.now();
      }
      if (!a.positions.length && !a.orders.length) break;
      await sleep(250);
    }
  } finally {
    ws.closeAll();
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
  }
}

async function demo(): Promise<void> {
  const a = initial();
  const inputs: [string, 1 | -1][] = [
    [v.coin ?? "BTC", 1],
    ["ETH", -1],
  ];
  if (inputs[0]?.[0] === "ETH") inputs[1] = ["BTC", -1];
  for (const [coin, direction] of inputs) {
    const m = await market(coin);
    const size = floor(100 / m.mark, m.asset.szDecimals);
    await enter(
      a,
      m,
      {
        id: a.nextId++,
        coin: m.coin,
        direction,
        size,
        limit: m.mark,
        leverage: 3,
        stop: null,
        take: null,
        trailingPercent: null,
      },
      null,
    );
  }
  await status(a);
  books.clear();
  for (const p of [...a.positions]) {
    await closePosition(a, p, await market(p.coin), Math.abs(p.size), "demo");
  }
  console.log(
    JSON.stringify({ afterClosing: a.cash, events: a.events }, null, 2),
  );
}

async function main(): Promise<void> {
  const command = positionals[0];
  if (positionals.length > 1) throw new Error("Use one command");
  if (command === "demo") {
    await demo();
    return;
  }
  const commands = [
    "init",
    "open",
    "close",
    "cancel",
    "protect",
    "margin",
    "sync",
    "watch",
    "status",
    "history",
  ];
  if (!command || !commands.includes(command)) {
    console.log(
      "Usage: hyperliquid-paper-trading.mts init|demo|open|close|cancel|protect|margin|sync|watch|status|history",
    );
    process.exitCode = command ? 1 : 0;
    return;
  }
  if (command === "init") {
    save(initial(), true);
    console.log("Created " + statePath);
    return;
  }
  if (command === "history") {
    history(load());
    return;
  }
  if (command === "status") {
    await status(load());
    return;
  }
  if (!existsSync(statePath))
    throw new Error("Paper account not found. Run init first.");
  const lock = statePath + ".lock";
  const fd = openSync(lock, "wx", 0o600);
  try {
    writeFileSync(fd, String(process.pid));
    const a = load();
    if (command === "watch") {
      await watch(a);
    } else {
      // Cancelling a pending order should not fill it first.
      if (command === "cancel") await execute(a, command);
      else {
        await sync(a);
        if (command !== "sync") await execute(a, command);
      }
      save(a);
    }
    await status(a);
  } finally {
    closeSync(fd);
    unlinkSync(lock);
  }
}

main()
  .then(() => process.exit(process.exitCode ?? 0))
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
