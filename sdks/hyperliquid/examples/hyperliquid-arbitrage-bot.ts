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
} from "@siebly/hyperliquid-api";

type Side = "buy" | "sell";
type Index = 0 | 1;

export interface Leg {
  kind: "spot" | "perp";
  coin: string;
  symbol: string | number;
  name: string;
  token: string;
  tokenIndex: number;
  szDecimals: number;
  dex: string;
}
export interface Pair {
  legs: [Leg, Leg];
}
export interface Settings {
  value: number;
  horizon: number;
  minBps: number;
  slippage: number;
  spotCostBps: number;
  perpCostBps: number;
  hold: number;
  maxLoss: number;
  exitBasisBps: number | null;
  signal: "convergence" | "funding";
}
export interface Snapshot {
  time: number;
  books: [OrderBookResponse, OrderBookResponse];
  funding: [number, number];
}
interface Fill {
  quantity: number;
  value: number;
}
export interface Estimate {
  sides: [Side, Side];
  size: number;
  entryDifference: number;
  tradingCosts: number;
  fundingEstimate: number;
  convergenceEstimate: number;
  fundingOnlyEstimate: number;
  basisBps: number;
  estimateBps: number;
  complete: boolean;
}
interface Execution {
  cloid: string;
  time: number;
  leg: Index;
  coin: string;
  request: SubmitLimitOrderRequest;
  status: "pending" | "done";
  quantity: number;
  value: number;
  cost: number;
  note?: string;
}
export interface State {
  version: 1;
  kind: "hyperliquid-arbitrage";
  mode: "paper" | "live";
  testnet: boolean;
  account: string;
  pair: Pair;
  settings: Settings;
  phase: "flat" | "open" | "imbalanced" | "closed";
  sides: [Side, Side];
  holdings: [number, number];
  baselineSpot: number;
  cash: number;
  costs: number;
  funding: number;
  fundingTime: number;
  opened: number;
  executions: Execution[];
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
  if (n < min || n > max || (integer && !Number.isInteger(n)))
    throw new Error("--" + name + " must be from " + min + " to " + max + ".");
  return n;
}
function dec(n: number, digits = 10): string {
  const s = n.toFixed(digits);
  return s.includes(".") ? s.replace(/0+$/, "").replace(/\.$/, "") : s;
}
function down(n: number, digits: number): number {
  const f = 10 ** digits;
  return Number(dec(Math.max(0, Math.floor(n * f + 1e-8)) / f, digits));
}
function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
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
function save(file: string | undefined, value: unknown): void {
  if (!file) return;
  const tmp = file + "." + process.pid + ".tmp";
  writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, file);
}
function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error("Set " + name + ".");
  return v;
}

// #region markets
type MarketClient = Pick<
  RestClient,
  | "getSpotAssetContexts"
  | "getSpotMetadata"
  | "getPerpAssetContexts"
  | "getPerpDexs"
  | "resolveAsset"
>;

// Unit tokens with a one-to-one representation of the underlying asset.
const wrappedTokens: Readonly<Record<string, string>> = {
  UBTC: "BTC",
  UETH: "ETH",
  USOL: "SOL",
};

function baseName(coin: string): string {
  return coin.includes(":") ? coin.slice(coin.indexOf(":") + 1) : coin;
}

export async function discover(
  client: MarketClient,
  dex?: string,
  against = "",
): Promise<{ pair: Pair; volume: number }[]> {
  const [native, nativeContexts] = await client.getPerpAssetContexts();
  const spotMeta = await client.getSpotMetadata();
  const tokens = new Map(spotMeta.tokens.map((t) => [t.index, t]));
  if (tokens.get(native.collateralToken)?.name !== "USDC")
    throw new Error("Expected USDC collateral for native perpetual markets.");

  const perpLegs = async (
    marketDex: string,
  ): Promise<Map<string, { leg: Leg; volume: number }>> => {
    const [meta, contexts] =
      marketDex === ""
        ? [native, nativeContexts]
        : await client.getPerpAssetContexts({ dex: marketDex });
    if (tokens.get(meta.collateralToken)?.name !== "USDC")
      throw new Error("This program supports USDC-collateral markets only.");
    const result = new Map<string, { leg: Leg; volume: number }>();
    meta.universe.forEach((asset, i) => {
      if (asset.isDelisted) return;
      const context = contexts[i];
      result.set(baseName(asset.name), {
        leg: {
          kind: "perp",
          coin: asset.name,
          symbol: asset.name,
          name: asset.name,
          token: "",
          tokenIndex: -1,
          szDecimals: asset.szDecimals,
          dex: marketDex,
        },
        volume: context ? Number(context.dayNtlVlm) || 0 : 0,
      });
    });
    return result;
  };

  if (against) {
    if (!dex || against === dex)
      throw new Error("--against requires a different HIP-3 DEX in --dex.");
    const dexs = await client.getPerpDexs();
    if (!dexs.some((d) => d?.name === against))
      throw new Error("Unknown HIP-3 DEX: " + against);
  }
  const natives = await perpLegs(against);
  const found: { pair: Pair; volume: number }[] = [];
  if (dex) {
    const dexs = await client.getPerpDexs();
    if (!dexs.some((d) => d?.name === dex))
      throw new Error("Unknown HIP-3 DEX: " + dex);
    const other = await perpLegs(dex);
    for (const [base, item] of other) {
      const first = natives.get(base);
      if (first)
        found.push({
          pair: { legs: [first.leg, item.leg] },
          volume: Math.min(first.volume, item.volume),
        });
    }
  } else {
    const [, contexts] = await client.getSpotAssetContexts();
    const byCoin = new Map(contexts.map((c) => [c.coin, c]));
    for (const p of spotMeta.universe) {
      const base = tokens.get(p.tokens[0]);
      const quote = tokens.get(p.tokens[1]);
      if (!base || !quote || quote.name !== "USDC") continue;
      const target =
        natives.get(base.name) ??
        (wrappedTokens[base.name]
          ? natives.get(wrappedTokens[base.name] ?? "")
          : undefined);
      if (!target) continue;
      const volume = Number(byCoin.get(p.name)?.dayNtlVlm ?? 0) || 0;
      found.push({
        pair: {
          legs: [
            {
              kind: "spot",
              coin: p.name,
              symbol: 10000 + p.index,
              name: base.name + "/USDC",
              token: base.name,
              tokenIndex: base.index,
              szDecimals: base.szDecimals,
              dex: "",
            },
            target.leg,
          ],
        },
        volume: Math.min(volume, target.volume),
      });
    }
  }
  return found.sort((a, b) => b.volume - a.volume);
}

export async function selectPair(
  client: MarketClient,
  spot: string | undefined,
  perp: string | undefined,
  hedge: string | undefined,
): Promise<Pair> {
  const first = spot ?? (hedge ? undefined : "HYPE/USDC");
  if (spot && hedge) throw new Error("Use either --spot or --hedge, not both.");
  const dex = hedge?.includes(":")
    ? hedge.slice(0, hedge.indexOf(":"))
    : undefined;
  if (hedge && !dex)
    throw new Error("--hedge must be a HIP-3 market, for example xyz:BTC.");
  const against = perp?.includes(":") ? perp.slice(0, perp.indexOf(":")) : "";
  if (against && !hedge)
    throw new Error("Use --hedge with a HIP-3 --perp market.");
  const pairs = await discover(client, dex, against);
  const matches = pairs.filter(({ pair }) => {
    const [a, b] = pair.legs;
    if (hedge)
      return (
        b.coin.toLowerCase() === hedge.toLowerCase() &&
        (!perp || a.coin.toLowerCase() === perp.toLowerCase())
      );
    const label = (first ?? "").toLowerCase();
    return (
      (a.name.toLowerCase() === label || a.coin.toLowerCase() === label) &&
      (!perp || b.coin.toLowerCase() === perp.toLowerCase())
    );
  });
  // Prefer the highest-volume match when a mainnet lists duplicate token names.
  const match = matches[0];
  if (!match)
    throw new Error(
      "No matching USDC Spot and perpetual or HIP-3 pair. Run scan to list pairs.",
    );
  // Resolve through the SDK to confirm both order identifiers on this network.
  for (const leg of match.pair.legs) {
    const asset = await client.resolveAsset(leg.symbol);
    const expected = leg.kind === "spot" ? "spot" : leg.dex ? "hip3" : "perp";
    if (asset.kind !== expected)
      throw new Error("Unexpected market type for " + leg.name);
  }
  return match.pair;
}

function label(pair: Pair): string {
  return pair.legs[0].name + " / " + pair.legs[1].name;
}
// #endregion

// #region calculation
export function priceLimit(leg: Leg, side: Side, price: number): string {
  if (!Number.isFinite(price) || price <= 0) throw new Error("Invalid price.");
  if (price >= 100000)
    return dec(side === "buy" ? Math.floor(price) : Math.ceil(price), 0);
  const maxDecimals = (leg.kind === "spot" ? 8 : 6) - leg.szDecimals;
  const digits = Math.max(
    0,
    Math.min(maxDecimals, 4 - Math.floor(Math.log10(price))),
  );
  const f = 10 ** digits;
  const scaled = Number((price * f).toFixed(6));
  return dec(
    (side === "buy" ? Math.floor(scaled) : Math.ceil(scaled)) / f,
    digits,
  );
}

function top(book: OrderBookResponse): {
  bid: number;
  ask: number;
  mid: number;
} {
  const b = book.levels[0][0];
  const a = book.levels[1][0];
  if (!b || !a)
    throw new Error("Empty order book on one side for " + book.coin);
  const bid = num(b.px, "Bid");
  const ask = num(a.px, "Ask");
  if (bid <= 0 || ask <= 0 || bid > ask)
    throw new Error("Invalid order book for " + book.coin);
  return { bid, ask, mid: (bid + ask) / 2 };
}

function limitFor(
  leg: Leg,
  book: OrderBookResponse,
  side: Side,
  s: Settings,
): string {
  const q = top(book);
  const price =
    side === "buy"
      ? q.ask * (1 + s.slippage / 100)
      : q.bid * (1 - s.slippage / 100);
  return priceLimit(leg, side, price);
}

export function walk(
  book: OrderBookResponse,
  side: Side,
  size: number,
  limit?: number,
): Fill {
  let quantity = 0;
  let value = 0;
  for (const level of book.levels[side === "buy" ? 1 : 0]) {
    const price = num(level.px, "Book price");
    const available = num(level.sz, "Book size");
    if (price <= 0 || available < 0)
      throw new Error("Invalid order book level.");
    if (limit !== undefined && (side === "buy" ? price > limit : price < limit))
      break;
    const taken = Math.min(size - quantity, available);
    quantity += taken;
    value += taken * price;
    if (size - quantity <= 1e-12) break;
  }
  return { quantity: Number(quantity.toFixed(12)), value };
}

function costRate(leg: Leg, s: Settings): number {
  return (leg.kind === "spot" ? s.spotCostBps : s.perpCostBps) / 10000;
}

function opposite(side: Side): Side {
  return side === "buy" ? "sell" : "buy";
}

export function estimate(
  pair: Pair,
  snapshot: Snapshot,
  s: Settings,
  reverse = false,
): Estimate {
  const sides: [Side, Side] = reverse ? ["sell", "buy"] : ["buy", "sell"];
  const tops = [top(snapshot.books[0]), top(snapshot.books[1])] as const;
  const precision = Math.min(pair.legs[0].szDecimals, pair.legs[1].szDecimals);
  const size = down(s.value / Math.max(tops[0].ask, tops[1].ask), precision);
  let entryDifference = 0;
  let tradingCosts = 0;
  let fundingEstimate = 0;
  let roundTrip = 0;
  let complete = size > 0;
  for (const i of [0, 1] as const) {
    const leg = pair.legs[i];
    const book = snapshot.books[i];
    const side = sides[i];
    const limit = Number(limitFor(leg, book, side, s));
    const entry = walk(book, side, size, limit);
    const exit = walk(book, opposite(side), size);
    if (
      Math.abs(entry.quantity - size) > 1e-8 ||
      Math.abs(exit.quantity - size) > 1e-8 ||
      entry.value < 10
    )
      complete = false;
    const signed = side === "buy" ? 1 : -1;
    entryDifference -= signed * entry.value;
    roundTrip += signed * (exit.value - entry.value);
    const costs = (entry.value + exit.value) * costRate(leg, s);
    tradingCosts += costs;
    roundTrip -= costs;
    if (leg.kind === "perp")
      fundingEstimate -=
        signed * size * tops[i].mid * snapshot.funding[i] * s.horizon;
  }
  const buy = sides[0] === "buy" ? tops[0].mid : tops[1].mid;
  const sell = sides[0] === "buy" ? tops[1].mid : tops[0].mid;
  const convergenceEstimate = entryDifference - tradingCosts + fundingEstimate;
  const fundingOnlyEstimate = roundTrip + fundingEstimate;
  const selected =
    s.signal === "convergence" ? convergenceEstimate : fundingOnlyEstimate;
  return {
    sides,
    size,
    entryDifference,
    tradingCosts,
    fundingEstimate,
    convergenceEstimate,
    fundingOnlyEstimate,
    basisBps: (sell / buy - 1) * 10000,
    estimateBps: size > 0 ? (selected / (size * buy)) * 10000 : 0,
    // Matching tickers can refer to different assets when their prices differ widely.
    complete: complete && Math.abs(sell / buy - 1) <= 0.1,
  };
}

function candidates(pair: Pair, snapshot: Snapshot, s: Settings): Estimate[] {
  const result = [estimate(pair, snapshot, s, false)];
  // Selling Spot first would require existing Spot inventory or borrowed tokens.
  if (pair.legs.every((leg) => leg.kind === "perp"))
    result.push(estimate(pair, snapshot, s, true));
  return result;
}

function best(pair: Pair, snapshot: Snapshot, s: Settings): Estimate {
  const list = candidates(pair, snapshot, s);
  list.sort(
    (a, b) =>
      Number(b.complete) - Number(a.complete) || b.estimateBps - a.estimateBps,
  );
  const first = list[0];
  if (!first) throw new Error("No estimate.");
  return first;
}
// #endregion

type DataClient = Pick<RestClient, "getOrderBook" | "getPerpAssetContexts">;

async function fundingRates(
  client: DataClient,
  pair: Pair,
): Promise<[number, number]> {
  const cache = new Map<string, Map<string, number>>();
  const rates: [number, number] = [0, 0];
  for (const i of [0, 1] as const) {
    const leg = pair.legs[i];
    if (leg.kind !== "perp") continue;
    let map = cache.get(leg.dex);
    if (!map) {
      const [meta, contexts] = await client.getPerpAssetContexts(
        leg.dex ? { dex: leg.dex } : {},
      );
      map = new Map<string, number>();
      meta.universe.forEach((a, index) => {
        const c = contexts[index];
        if (c) map?.set(a.name, num(c.funding, "Funding rate"));
      });
      cache.set(leg.dex, map);
    }
    const rate = map.get(leg.coin);
    if (rate === undefined) throw new Error("No funding rate for " + leg.coin);
    rates[i] = rate;
  }
  return rates;
}

function fresh(book: OrderBookResponse | undefined, now = Date.now()): boolean {
  return (
    book !== undefined && now - book.time <= 15000 && book.time - now <= 15000
  );
}

async function takeSnapshot(
  client: DataClient,
  pair: Pair,
  streamed?: Map<string, OrderBookResponse>,
): Promise<Snapshot> {
  const read = async (i: Index): Promise<OrderBookResponse> => {
    const coin = pair.legs[i].coin;
    const cached = streamed?.get(coin);
    const book =
      cached && fresh(cached) ? cached : await client.getOrderBook({ coin });
    if (!book || !fresh(book))
      throw new Error("Missing or stale order book for " + pair.legs[i].name);
    return book;
  };
  const [a, b, funding] = await Promise.all([
    read(0),
    read(1),
    fundingRates(client, pair),
  ]);
  if (Math.abs(a.time - b.time) > 10000)
    throw new Error("The two order books are more than 10 seconds apart.");
  return { time: Date.now(), books: [a, b], funding };
}

function row(pair: Pair, e: Estimate): Record<string, string | number> {
  return {
    buy: pair.legs[e.sides[0] === "buy" ? 0 : 1].name,
    sell: pair.legs[e.sides[0] === "sell" ? 0 : 1].name,
    size: e.size,
    basisBps: Number(e.basisBps.toFixed(2)),
    entryDifference: Number(e.entryDifference.toFixed(4)),
    tradingCosts: Number(e.tradingCosts.toFixed(4)),
    fundingEstimate: Number(e.fundingEstimate.toFixed(4)),
    convergenceEstimate: Number(e.convergenceEstimate.toFixed(4)),
    fundingOnlyEstimate: Number(e.fundingOnlyEstimate.toFixed(4)),
    estimateBps: Number(e.estimateBps.toFixed(2)),
    executableSize: e.complete ? "yes" : "no",
  };
}

// #region accounting
export type AccountClient = Pick<
  RestClient,
  | "getPerpAccountSummary"
  | "getSpotBalances"
  | "getOpenOrders"
  | "submitLimitOrder"
  | "getOrderStatus"
  | "getUserFillsByTime"
  | "getUserFundingHistory"
>;

async function accountValues(
  client: AccountClient,
  state: State,
  i: Index,
): Promise<{ total: number; available: number }> {
  const leg = state.pair.legs[i];
  if (leg.kind === "spot") {
    const balances = await client.getSpotBalances({ user: state.account });
    const b = balances.balances.find((x) => x.token === leg.tokenIndex);
    return {
      total: b ? num(b.total, "Spot balance") : 0,
      available: b
        ? num(b.total, "Spot balance") - num(b.hold, "Held balance")
        : 0,
    };
  }
  const summary = await client.getPerpAccountSummary({
    user: state.account,
    ...(leg.dex ? { dex: leg.dex } : {}),
  });
  const total = summary.assetPositions
    .filter((p) => p.position.coin === leg.coin)
    .reduce((sum, p) => sum + num(p.position.szi, "Position size"), 0);
  return { total, available: Math.abs(total) };
}

async function checkAccount(
  client: AccountClient,
  state: State,
): Promise<void> {
  for (const i of [0, 1] as const) {
    const leg = state.pair.legs[i];
    const orders = await client.getOpenOrders({
      user: state.account,
      ...(leg.dex ? { dex: leg.dex } : {}),
    });
    if (orders.some((o) => o.coin === leg.coin))
      throw new Error("There is an open order in " + leg.name + ".");
    const actual = await accountValues(client, state, i);
    const expected =
      state.holdings[i] + (leg.kind === "spot" ? state.baselineSpot : 0);
    if (
      Math.abs(actual.total - expected) >
      0.000001 + Math.abs(expected) * 1e-8
    )
      throw new Error(
        leg.name +
          " account balance or position is " +
          actual.total +
          "; this session expects " +
          expected +
          ".",
      );
  }
}

export async function settle(
  client: AccountClient,
  state: State,
  file: string | undefined,
  attempts = 1,
): Promise<void> {
  for (const e of state.executions) {
    if (e.status !== "pending") continue;
    let failure: unknown;
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (attempt > 0) await sleep(1000);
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
          status === "filled"
            ? num(order.origSz, "Original size")
            : num(order.origSz, "Original size") -
              num(order.sz, "Remaining size");
        const fills =
          expected > 0
            ? await client.getUserFillsByTime({
                user: state.account,
                startTime: Math.max(0, e.time - 60000),
              })
            : [];
        const unique = [
          ...new Map(
            fills
              .filter((f) => f.oid === order.oid && f.coin === e.coin)
              .map((f) => [f.tid, f]),
          ).values(),
        ];
        const leg = state.pair.legs[e.leg];
        let quantity = 0;
        let value = 0;
        let tokens = 0;
        let cash = 0;
        let cost = 0;
        const sign = e.request.side === "buy" ? 1 : -1;
        for (const f of unique) {
          const size = num(f.sz, "Fill size");
          const price = num(f.px, "Fill price");
          const tradingCost = num(f.fee, "Trading cost");
          quantity += size;
          value += size * price;
          tokens += sign * size;
          cash -= sign * size * price;
          if (tradingCost === 0) continue;
          if (f.feeToken === leg.token && leg.kind === "spot") {
            tokens -= tradingCost;
            cost += tradingCost * price;
          } else if (f.feeToken === "USDC") {
            cash -= tradingCost;
            cost += tradingCost;
          } else {
            throw new Error("Unsupported trading cost token for " + e.cloid);
          }
        }
        if (Math.abs(quantity - expected) > 1e-8)
          throw new Error("Fills for " + e.cloid + " are incomplete.");
        state.holdings[e.leg] += tokens;
        state.cash += cash;
        state.costs += cost;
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
            market: leg.name,
            side: e.request.side,
            filled: quantity,
            status,
          }),
        );
        failure = undefined;
        break;
      } catch (error) {
        failure = error;
      }
    }
    if (failure !== undefined)
      throw new Error(
        errorText(failure) +
          " The order remains pending and will not be resent. Run status --recover.",
      );
  }
}
// #endregion

function requestFor(
  pair: Pair,
  i: Index,
  book: OrderBookResponse,
  side: Side,
  size: number,
  s: Settings,
  closing = false,
): SubmitLimitOrderRequest {
  const leg = pair.legs[i];
  return {
    symbol: leg.symbol,
    side,
    price: limitFor(leg, book, side, s),
    size: down(size, leg.szDecimals)
      .toFixed(leg.szDecimals)
      .replace(/0+$/, "")
      .replace(/\.$/, ""),
    ...(closing && leg.kind === "perp" ? { reduceOnly: true } : {}),
    timeInForce: "IOC",
    clientOrderId: "0x" + randomBytes(16).toString("hex"),
  };
}

export async function execute(
  client: AccountClient | undefined,
  state: State,
  file: string | undefined,
  i: Index,
  book: OrderBookResponse,
  request: SubmitLimitOrderRequest,
): Promise<void> {
  if (state.executions.some((e) => e.status === "pending"))
    throw new Error("Recover the pending order with status --recover first.");
  const leg = state.pair.legs[i];
  if (state.mode === "paper") {
    const fill = walk(
      book,
      request.side === "buy" ? "buy" : "sell",
      Number(request.size),
      Number(request.price),
    );
    const sign = request.side === "buy" ? 1 : -1;
    const rate = costRate(leg, state.settings);
    // Simulate the Spot purchase cost as a deduction from the purchased token.
    const tokenCost =
      leg.kind === "spot" && request.side === "buy" ? fill.quantity * rate : 0;
    const cashCost = tokenCost > 0 ? 0 : fill.value * rate;
    const price = fill.quantity > 0 ? fill.value / fill.quantity : 0;
    state.holdings[i] += sign * fill.quantity - tokenCost;
    state.cash += -sign * fill.value - cashCost;
    state.costs += cashCost + tokenCost * price;
    save(file, state);
    console.log(
      JSON.stringify({
        paper: true,
        market: leg.name,
        side: request.side,
        filled: fill.quantity,
        averagePrice: price,
      }),
    );
    return;
  }
  if (!client) throw new Error("An API wallet is required for live orders.");
  await checkAccount(client, state);
  if (state.phase === "flat" && request.side === "buy") {
    // Funds must be available in the account used by this leg.
    if (leg.kind === "spot") {
      const balances = await client.getSpotBalances({ user: state.account });
      const usdc = balances.balances.find((b) => b.coin === "USDC");
      const available = usdc
        ? num(usdc.total, "USDC") - num(usdc.hold, "USDC hold")
        : 0;
      if (
        available <
        Number(request.size) *
          Number(request.price) *
          (1 + costRate(leg, state.settings))
      )
        throw new Error("Insufficient available Spot USDC.");
    }
  }
  if (!request.clientOrderId) throw new Error("Missing client order ID.");
  const e: Execution = {
    cloid: request.clientOrderId,
    time: Date.now(),
    leg: i,
    coin: leg.coin,
    request,
    status: "pending",
    quantity: 0,
    value: 0,
    cost: 0,
  };
  state.executions.push(e);
  save(file, state);
  const response = await client.submitLimitOrder(request);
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
    throw new Error(leg.name + " order rejected: " + String(rejection));
  }
  await settle(client, state, file, 4);
}

export async function openPair(
  client: (AccountClient & Pick<RestClient, "getOrderBook">) | undefined,
  state: State,
  file: string | undefined,
  snapshot: Snapshot,
  e: Estimate,
): Promise<void> {
  if (state.phase !== "flat")
    throw new Error("This session already opened a pair.");
  const buy: Index = e.sides[0] === "buy" ? 0 : 1;
  const sell: Index = buy === 0 ? 1 : 0;
  state.sides = e.sides;
  state.opened = snapshot.time;
  state.fundingTime = snapshot.time;

  if (state.mode === "live") {
    if (!client) throw new Error("Missing trading client.");
    await checkAccount(client, state);
    // Check available collateral for every perpetual leg before buying either leg.
    for (const leg of state.pair.legs) {
      if (leg.kind !== "perp") continue;
      const summary = await client.getPerpAccountSummary({
        user: state.account,
        ...(leg.dex ? { dex: leg.dex } : {}),
      });
      const requiredCollateral =
        state.settings.value *
        state.pair.legs.filter((l) => l.kind === "perp" && l.dex === leg.dex)
          .length;
      if (
        num(summary.withdrawable, "Withdrawable collateral") <
        requiredCollateral
      )
        throw new Error(
          "Available perpetual collateral is below the estimated value at 1x leverage.",
        );
    }
  }

  const first = requestFor(
    state.pair,
    buy,
    snapshot.books[buy],
    "buy",
    e.size,
    state.settings,
  );
  try {
    await execute(client, state, file, buy, snapshot.books[buy], first);
  } catch (error) {
    classify(state);
    save(file, state);
    throw error;
  }
  const acquired = state.holdings[buy];
  if (acquired <= 0) {
    state.phase = "flat";
    save(file, state);
    console.log("The first order did not fill. No second order was sent.");
    return;
  }
  try {
    let secondBook = snapshot.books[sell];
    if (state.mode === "live" && client) {
      secondBook = await client.getOrderBook({
        coin: state.pair.legs[sell].coin,
      });
      if (!secondBook || !fresh(secondBook))
        throw new Error("The second order book is missing or stale.");
    }
    const second = requestFor(
      state.pair,
      sell,
      snapshot.books[sell],
      "sell",
      down(acquired, state.pair.legs[sell].szDecimals),
      state.settings,
    );
    await execute(client, state, file, sell, secondBook, second);
  } catch (error) {
    classify(state);
    save(file, state);
    throw error;
  }
  classify(state);
  save(file, state);
  if (isImbalanced(state))
    throw new Error(
      "The two legs are not balanced. Inspect the session with status, or close it with close.",
    );
}

function isImbalanced(state: State): boolean {
  const [a, b] = state.holdings;
  const tolerance = Math.max(
    10 **
      -Math.max(state.pair.legs[0].szDecimals, state.pair.legs[1].szDecimals),
    10 **
      -Math.min(state.pair.legs[0].szDecimals, state.pair.legs[1].szDecimals),
  );
  return Math.abs(a + b) > tolerance + 1e-8;
}

function classify(state: State): void {
  const [a, b] = state.holdings;
  if (Math.abs(a) < 1e-12 && Math.abs(b) < 1e-12) {
    state.phase = state.executions.some((e) => e.status === "pending")
      ? "imbalanced"
      : "flat";
    return;
  }
  state.phase = isImbalanced(state) ? "imbalanced" : "open";
}

function liquidation(state: State, snapshot: Snapshot): number {
  let result = state.cash + state.funding;
  for (const i of [0, 1] as const) {
    const holding = state.holdings[i];
    if (Math.abs(holding) < 1e-12) continue;
    const side: Side = holding > 0 ? "sell" : "buy";
    const book = snapshot.books[i];
    const fill = walk(book, side, Math.abs(holding));
    const remaining = Math.abs(holding) - fill.quantity;
    const value = fill.value + remaining * top(book).mid;
    result +=
      (holding > 0 ? value : -value) -
      value * costRate(state.pair.legs[i], state.settings);
  }
  return result;
}

export async function closePair(
  client: AccountClient | undefined,
  state: State,
  file: string | undefined,
  snapshot: Snapshot,
): Promise<void> {
  if (state.executions.some((e) => e.status === "pending"))
    throw new Error("Recover the pending order with status --recover first.");
  // Close perpetual positions before selling any Spot tokens.
  const order: Index[] = state.pair.legs[0].kind === "spot" ? [1, 0] : [0, 1];
  state.phase = "imbalanced";
  save(file, state);
  let remainingProblem = false;
  for (const i of order) {
    const holding = state.holdings[i];
    if (Math.abs(holding) < 1e-12) continue;
    const leg = state.pair.legs[i];
    const size = down(Math.abs(holding), leg.szDecimals);
    const side: Side = holding > 0 ? "sell" : "buy";
    const q = top(snapshot.books[i]);
    if (leg.kind === "spot" && (size <= 0 || size * q.bid < 10)) {
      console.log(
        "Leaving a small Spot remainder of " +
          dec(holding) +
          " " +
          leg.token +
          ".",
      );
      continue;
    }
    if (size <= 0) {
      remainingProblem = true;
      continue;
    }
    const request = requestFor(
      state.pair,
      i,
      snapshot.books[i],
      side,
      size,
      state.settings,
      true,
    );
    await execute(client, state, file, i, snapshot.books[i], request);
    const left = state.holdings[i];
    if (down(Math.abs(left), leg.szDecimals) > 0) {
      const dust =
        leg.kind === "spot" && Math.abs(left) * top(snapshot.books[i]).bid < 10;
      if (!dust) {
        remainingProblem = true;
        break;
      }
    }
  }
  if (remainingProblem)
    throw new Error(
      "Some of the position remains open. Run close again to close the remainder.",
    );
  state.phase = "closed";
  save(file, state);
}

async function updateFunding(
  client: RestClient,
  state: State,
  file: string | undefined,
  snapshot: Snapshot,
): Promise<void> {
  const end = Date.now();
  if (state.mode === "live") {
    let start = state.fundingTime + 1;
    for (let page = 0; page < 20 && start <= end; page++) {
      const rows = await client.getUserFundingHistory({
        user: state.account,
        startTime: start,
        endTime: end,
      });
      if (!rows.length) break;
      // A page boundary can split records with the same timestamp.
      let last = rows[rows.length - 1]?.time;
      if (last === undefined) break;
      let usable = rows;
      if (rows.length >= 500 && last > start) {
        const before = rows.filter((r) => r.time < (last ?? 0));
        if (before.length) usable = before;
        last = usable[usable.length - 1]?.time ?? last;
      }
      for (const r of usable) {
        if (r.time < start || r.time > end) continue;
        const belongs = state.pair.legs.some(
          (l) => l.kind === "perp" && l.coin === r.delta.coin,
        );
        if (belongs) state.funding += num(r.delta.usdc, "Funding payment");
      }
      state.fundingTime = Math.max(state.fundingTime, last);
      save(file, state);
      if (last < start) throw new Error("Funding pagination did not advance.");
      start = last + 1;
      if (rows.length < 500) break;
      if (page === 19) throw new Error("Too many funding pages.");
    }
    // Do not skip late records: only advance to the last recorded payment.
    return;
  }
  await updatePaperFunding(state, file, snapshot);
}

function printState(state: State, snapshot?: Snapshot): void {
  console.log(
    JSON.stringify(
      {
        mode: state.mode,
        network: state.testnet ? "testnet" : "mainnet",
        pair: label(state.pair),
        phase: state.phase,
        holdings: state.pair.legs.map((l, i) => ({
          market: l.name,
          quantity: Number(state.holdings[i === 0 ? 0 : 1].toFixed(10)),
        })),
        tradingCosts: Number(state.costs.toFixed(6)),
        funding: Number(state.funding.toFixed(6)),
        ...(snapshot
          ? { estimatedResult: Number(liquidation(state, snapshot).toFixed(6)) }
          : state.phase === "closed"
            ? { cashResult: Number((state.cash + state.funding).toFixed(6)) }
            : {}),
        pendingOrders: state.executions
          .filter((e) => e.status === "pending")
          .map((e) => e.cloid),
      },
      null,
      2,
    ),
  );
}

// #region decisions
export function exitReason(
  state: State,
  snapshot: Snapshot,
): string | undefined {
  const s = state.settings;
  if (snapshot.time - state.opened >= s.hold * 60000)
    return "holding time reached";
  if (liquidation(state, snapshot) <= -s.maxLoss) return "loss limit reached";
  if (s.exitBasisBps !== null) {
    const a = top(snapshot.books[0]).mid;
    const b = top(snapshot.books[1]).mid;
    const buy = state.sides[0] === "buy" ? a : b;
    const sell = state.sides[0] === "buy" ? b : a;
    if ((sell / buy - 1) * 10000 <= s.exitBasisBps)
      return "price difference reached the exit threshold";
  }
  return undefined;
}

export async function step(
  client: (AccountClient & Pick<RestClient, "getOrderBook">) | undefined,
  state: State,
  file: string | undefined,
  snapshot: Snapshot,
  stopped: boolean,
): Promise<boolean> {
  if (state.phase === "closed") return false;
  if (state.phase === "imbalanced")
    throw new Error("The session is imbalanced. Inspect it or run close.");
  if (state.executions.some((e) => e.status === "pending"))
    throw new Error("Recover the pending order with status --recover.");
  if (state.phase === "flat") {
    const e = best(state.pair, snapshot, state.settings);
    console.table([row(state.pair, e)]);
    if (!stopped && e.complete && e.estimateBps >= state.settings.minBps) {
      await openPair(client, state, file, snapshot, e);
      printState(state, snapshot);
    }
    return true;
  }
  const reason = exitReason(state, snapshot);
  if (reason && !stopped) {
    console.log("Closing both legs: " + reason + ".");
    await closePair(client, state, file, snapshot);
    printState(state, snapshot);
    return false;
  }
  printState(state, snapshot);
  return true;
}
// #endregion

function isBook(v: unknown): v is OrderBookResponse {
  return (
    obj(v) &&
    typeof v.coin === "string" &&
    typeof v.time === "number" &&
    Array.isArray(v.levels) &&
    v.levels.length === 2 &&
    v.levels.every(
      (side) =>
        Array.isArray(side) &&
        side.every(
          (l: unknown) =>
            obj(l) &&
            typeof l.px === "string" &&
            typeof l.sz === "string" &&
            typeof l.n === "number",
        ),
    )
  );
}
function isSnapshot(v: unknown, pair: Pair): v is Snapshot {
  return (
    obj(v) &&
    typeof v.time === "number" &&
    Array.isArray(v.books) &&
    v.books.length === 2 &&
    isBook(v.books[0]) &&
    isBook(v.books[1]) &&
    v.books[0].coin === pair.legs[0].coin &&
    v.books[1].coin === pair.legs[1].coin &&
    Array.isArray(v.funding) &&
    v.funding.length === 2 &&
    v.funding.every((f) => typeof f === "number" && Number.isFinite(f))
  );
}
function isLeg(v: unknown): v is Leg {
  return (
    obj(v) &&
    (v.kind === "spot" || v.kind === "perp") &&
    typeof v.coin === "string" &&
    (typeof v.symbol === "string" || typeof v.symbol === "number") &&
    typeof v.name === "string" &&
    typeof v.token === "string" &&
    typeof v.tokenIndex === "number" &&
    Number.isInteger(v.szDecimals) &&
    typeof v.dex === "string"
  );
}
function isPair(v: unknown): v is Pair {
  return (
    obj(v) &&
    Array.isArray(v.legs) &&
    v.legs.length === 2 &&
    isLeg(v.legs[0]) &&
    isLeg(v.legs[1])
  );
}
function isSettings(v: unknown): v is Settings {
  if (!obj(v)) return false;
  const keys = [
    "value",
    "horizon",
    "minBps",
    "slippage",
    "spotCostBps",
    "perpCostBps",
    "hold",
    "maxLoss",
  ];
  return (
    keys.every((k) => typeof v[k] === "number" && Number.isFinite(v[k])) &&
    (v.exitBasisBps === null ||
      (typeof v.exitBasisBps === "number" &&
        Number.isFinite(v.exitBasisBps))) &&
    (v.signal === "convergence" || v.signal === "funding")
  );
}
function isExecution(v: unknown): v is Execution {
  return (
    obj(v) &&
    typeof v.cloid === "string" &&
    typeof v.time === "number" &&
    (v.leg === 0 || v.leg === 1) &&
    typeof v.coin === "string" &&
    obj(v.request) &&
    (v.request.side === "buy" || v.request.side === "sell") &&
    typeof v.request.price === "string" &&
    typeof v.request.size === "string" &&
    (v.status === "pending" || v.status === "done")
  );
}
function isState(v: unknown): v is State {
  return (
    obj(v) &&
    v.version === 1 &&
    v.kind === "hyperliquid-arbitrage" &&
    (v.mode === "paper" || v.mode === "live") &&
    typeof v.testnet === "boolean" &&
    typeof v.account === "string" &&
    isPair(v.pair) &&
    isSettings(v.settings) &&
    (v.phase === "flat" ||
      v.phase === "open" ||
      v.phase === "imbalanced" ||
      v.phase === "closed") &&
    Array.isArray(v.sides) &&
    v.sides.length === 2 &&
    v.sides.every((s) => s === "buy" || s === "sell") &&
    Array.isArray(v.holdings) &&
    v.holdings.length === 2 &&
    v.holdings.every((n) => typeof n === "number" && Number.isFinite(n)) &&
    ["baselineSpot", "cash", "costs", "funding", "fundingTime", "opened"].every(
      (k) => typeof v[k] === "number" && Number.isFinite(v[k]),
    ) &&
    Array.isArray(v.executions) &&
    v.executions.every(isExecution)
  );
}
function load(file: string): State {
  const data: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (!isState(data))
    throw new Error("Invalid arbitrage session file: " + file);
  return data;
}
export function newState(
  pair: Pair,
  settings: Settings,
  mode: "paper" | "live",
  testnet: boolean,
  account = "",
): State {
  return {
    version: 1,
    kind: "hyperliquid-arbitrage",
    mode,
    testnet,
    account,
    pair,
    settings,
    phase: "flat",
    sides: ["buy", "sell"],
    holdings: [0, 0],
    baselineSpot: 0,
    cash: 0,
    costs: 0,
    funding: 0,
    fundingTime: Date.now(),
    opened: 0,
    executions: [],
  };
}

export async function main(args = process.argv.slice(2)): Promise<void> {
  const { values: v, positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {
      testnet: { type: "boolean" },
      mainnet: { type: "boolean" },
      execute: { type: "boolean" },
      recover: { type: "boolean" },
      json: { type: "boolean" },
      spot: { type: "string" },
      perp: { type: "string" },
      hedge: { type: "string" },
      dex: { type: "string" },
      against: { type: "string" },
      limit: { type: "string" },
      value: { type: "string" },
      horizon: { type: "string" },
      "min-bps": { type: "string" },
      slippage: { type: "string" },
      "spot-cost-bps": { type: "string" },
      "perp-cost-bps": { type: "string" },
      hold: { type: "string" },
      "max-loss": { type: "string" },
      "exit-basis-bps": { type: "string" },
      signal: { type: "string" },
      minutes: { type: "string" },
      poll: { type: "string" },
      state: { type: "string" },
      record: { type: "string" },
      input: { type: "string" },
    },
  });
  const command = positionals[0] ?? "scan";
  if (
    positionals.length > 1 ||
    !["scan", "watch", "paper", "trade", "status", "close", "replay"].includes(
      command,
    )
  )
    throw new Error("Use scan, watch, paper, trade, status, close or replay.");
  if (v.testnet && v.mainnet) throw new Error("Choose one network.");
  if (v.execute && command !== "trade" && command !== "close")
    throw new Error("--execute is available only for trade and close.");

  const settingKeys = [
    "value",
    "horizon",
    "min-bps",
    "slippage",
    "spot-cost-bps",
    "perp-cost-bps",
    "hold",
    "max-loss",
    "exit-basis-bps",
    "signal",
    "spot",
    "perp",
    "hedge",
  ] as const;
  const signal = v.signal ?? "convergence";
  if (signal !== "convergence" && signal !== "funding")
    throw new Error("--signal must be convergence or funding.");
  const settings: Settings = {
    value: option(v.value, 100, "value", 15, 100000),
    horizon: option(v.horizon, 24, "horizon", 1, 720),
    minBps: option(v["min-bps"], 10, "min-bps", 0, 10000),
    slippage: option(v.slippage, 0.2, "slippage", 0.01, 5),
    spotCostBps: option(v["spot-cost-bps"], 7, "spot-cost-bps", 0, 100),
    perpCostBps: option(v["perp-cost-bps"], 4.5, "perp-cost-bps", 0, 100),
    hold: option(v.hold, 1440, "hold", 1, 43200),
    maxLoss: option(v["max-loss"], 20, "max-loss", 0.01, 100000),
    exitBasisBps:
      v["exit-basis-bps"] === undefined
        ? null
        : option(v["exit-basis-bps"], 0, "exit-basis-bps", -10000, 10000),
    signal,
  };

  if (command === "replay") {
    if (!v.input) throw new Error("Use replay --input <recording.jsonl>.");
    const lines = readFileSync(v.input, "utf8").split("\n").filter(Boolean);
    const header: unknown = JSON.parse(lines[0] ?? "null");
    if (
      !obj(header) ||
      header.kind !== "hyperliquid-arbitrage-recording" ||
      !isPair(header.pair) ||
      typeof header.testnet !== "boolean"
    )
      throw new Error("Invalid recording header.");
    const state = newState(header.pair, settings, "paper", header.testnet);
    let previous: Snapshot | undefined;
    for (const line of lines.slice(1)) {
      const data: unknown = JSON.parse(line);
      if (!isSnapshot(data, header.pair))
        throw new Error("Invalid recording entry.");
      if (previous && data.time < previous.time)
        throw new Error("Recording entries are out of order.");
      if (previous && state.phase === "open") {
        for (const i of [0, 1] as const) {
          if (state.pair.legs[i].kind === "perp")
            state.funding -=
              (state.holdings[i] *
                top(previous.books[i]).mid *
                previous.funding[i] *
                (data.time - previous.time)) /
              3600000;
        }
      }
      previous = data;
      if (!(await step(undefined, state, undefined, data, false))) break;
    }
    console.log(
      "Replay finished. Open pairs remain valued at the last recorded books.",
    );
    printState(state, previous);
    return;
  }

  const file = v.state;
  let state: State | undefined;
  if (command === "status" || command === "close") {
    if (!file || !existsSync(file))
      throw new Error("Choose an existing --state file.");
  }
  if (
    ["paper", "trade"].includes(command) &&
    (command === "paper" || v.execute) &&
    !file
  )
    throw new Error("Choose a --state file for this session.");

  const session =
    !!file &&
    (command === "paper" ||
      command === "close" ||
      (command === "trade" && !!v.execute) ||
      command === "status");
  const writeSession = session && command !== "status";
  const lock = file ? file + ".lock" : "";
  let locked = false;
  try {
    if (writeSession) {
      const fd = openSync(lock, "wx", 0o600);
      writeFileSync(fd, String(process.pid));
      closeSync(fd);
      locked = true;
    }
    if (session && file && existsSync(file)) state = load(file);
    const testnet = state ? state.testnet : !!v.testnet;
    if (state && ((v.testnet && !testnet) || (v.mainnet && testnet)))
      throw new Error("The selected network differs from the saved session.");
    if (state && settingKeys.some((k) => v[k] !== undefined))
      throw new Error(
        "The session file stores its markets and settings. Use a new file to change them.",
      );
    if (
      state &&
      ((command === "paper" && state.mode !== "paper") ||
        (command === "trade" && state.mode !== "live"))
    )
      throw new Error("The session file belongs to a different mode.");

    const publicClient = new RestClient({ testnet }, { timeout: 10000 });
    if (command === "scan") {
      const limit = option(v.limit, 5, "limit", 1, 20, true);
      const pairs = (await discover(publicClient, v.dex, v.against)).slice(
        0,
        limit,
      );
      const rows: Record<string, string | number>[] = [];
      for (const { pair } of pairs) {
        try {
          const snapshot = await takeSnapshot(publicClient, pair);
          for (const e of candidates(pair, snapshot, settings))
            rows.push(row(pair, e));
        } catch (error) {
          console.error(label(pair) + ": " + errorText(error));
        }
      }
      if (v.json) console.log(JSON.stringify(rows, null, 2));
      else console.table(rows);
      if (!rows.length)
        console.log("No matching markets returned usable order books.");
      if (v.record)
        throw new Error("Use watch, paper or trade to record order books.");
      return;
    }
    if (v.dex)
      throw new Error(
        "--dex is used by scan. Choose a pair with --perp and --hedge.",
      );

    const pair =
      state?.pair ?? (await selectPair(publicClient, v.spot, v.perp, v.hedge));

    const authenticated =
      (command === "trade" && !!v.execute) ||
      (command === "close" && !!v.execute && state?.mode === "live");
    let auth: RestClient | undefined;
    if (authenticated) {
      if (!v.testnet && !v.mainnet)
        throw new Error(
          "Sending orders requires --testnet or --mainnet and --execute.",
        );
      const accountAddress = required("HYPERLIQUID_ACCOUNT_ADDRESS");
      if (state && state.account.toLowerCase() !== accountAddress.toLowerCase())
        throw new Error(
          "HYPERLIQUID_ACCOUNT_ADDRESS differs from the saved session.",
        );
      auth = new RestClient(
        {
          testnet,
          accountAddress,
          privateKey: required("HYPERLIQUID_API_WALLET_KEY"),
        },
        { timeout: 10000 },
      );
    }

    if (command === "status" && state) {
      if (v.recover) {
        // Recovery uses the same lock as trading processes.
        const fd = openSync(lock, "wx", 0o600);
        closeSync(fd);
        locked = true;
        state = load(file ?? "");
        await settle(publicClient, state, file);
        if (state.phase !== "closed") {
          if (isImbalanced(state)) state.phase = "imbalanced";
          else if (state.holdings.some((n) => Math.abs(n) > 1e-12))
            state.phase = "open";
          else if (state.phase === "imbalanced") state.phase = "flat";
        }
        save(file, state);
      }
      printState(state);
      return;
    }

    if (command === "close" && state) {
      if (state.phase === "closed") {
        printState(state);
        return;
      }
      const snapshot = await takeSnapshot(publicClient, pair);
      if (state.mode === "live" && !v.execute) {
        console.log(
          "Close preview. Add --execute and the network to send orders.",
        );
        printState(state, snapshot);
        return;
      }
      if (state.holdings.some((n) => Math.abs(n) > 1e-12))
        await updateFunding(auth ?? publicClient, state, file, snapshot);
      await closePair(auth, state, file, snapshot);
      printState(state, snapshot);
      return;
    }

    if (command === "trade" && !v.execute) {
      const snapshot = await takeSnapshot(publicClient, pair);
      const e = best(pair, snapshot, settings);
      console.table([row(pair, e)]);
      for (const i of [0, 1] as const) {
        console.log(
          pair.legs[i].name,
          requestFor(pair, i, snapshot.books[i], e.sides[i], e.size, settings),
        );
      }
      console.log(
        e.complete && e.estimateBps >= settings.minBps
          ? "The current estimate meets the entry threshold."
          : "The current estimate does not meet the entry threshold.",
      );
      console.log(
        "Preview only. Add --execute and --testnet or --mainnet to run.",
      );
      return;
    }

    if (state?.phase === "closed")
      throw new Error("This session is closed. Use a new --state file.");

    if (command === "paper" || command === "trade") {
      if (!state) {
        state = newState(
          pair,
          settings,
          command === "paper" ? "paper" : "live",
          testnet,
          auth ? required("HYPERLIQUID_ACCOUNT_ADDRESS") : "",
        );
        if (auth && pair.legs[0].kind === "spot")
          state.baselineSpot = (await accountValues(auth, state, 0)).total;
        if (auth) await checkAccount(auth, state);
        save(file, state);
      }
    }

    const minutes = option(v.minutes, 10, "minutes", 0.05, 43200);
    const poll = option(v.poll, 5, "poll", 1, 300);
    const controller = new AbortController();
    const stop = () => controller.abort();
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
    const timer = setTimeout(stop, minutes * 60000);
    const stream = new WebsocketClient({ testnet });
    const books = new Map<string, OrderBookResponse>();
    let recordFd: number | undefined;
    try {
      if (v.record) {
        recordFd = openSync(v.record, "wx", 0o600);
        appendFileSync(
          recordFd,
          JSON.stringify({
            kind: "hyperliquid-arbitrage-recording",
            testnet,
            pair,
          }) + "\n",
        );
      }
      stream.on("exception", (event) =>
        console.error("WebSocket error:", event),
      );
      stream.on("message", (event) => {
        if (event.channel !== "l2Book") return;
        const book = event.data;
        if (!pair.legs.some((l) => l.coin === book.coin)) return;
        const old = books.get(book.coin);
        if (!old || book.time >= old.time) books.set(book.coin, book);
      });
      await stream.subscribe(
        pair.legs.map((l) => ({ type: "l2Book" as const, coin: l.coin })),
      );
      while (!controller.signal.aborted) {
        await sleep(poll * 1000, controller.signal);
        if (controller.signal.aborted) break;
        let snapshot: Snapshot;
        try {
          // Trading sessions refresh both books together before making a decision.
          snapshot = await takeSnapshot(
            publicClient,
            pair,
            command === "watch" ? books : undefined,
          );
        } catch (error) {
          console.error("Skipping this check: " + errorText(error));
          continue;
        }
        if (recordFd !== undefined)
          appendFileSync(recordFd, JSON.stringify(snapshot) + "\n");
        if (command === "watch" || !state) {
          console.table(
            candidates(pair, snapshot, settings).map((e) => row(pair, e)),
          );
          continue;
        }
        if (state.phase === "open") {
          if (state.mode === "paper") {
            // Apply funding only after a complete hourly boundary has passed.
            await updatePaperFunding(state, file, snapshot);
          } else if (Date.now() - state.fundingTime >= 60000) {
            await updateFunding(auth ?? publicClient, state, file, snapshot);
          }
        }
        if (
          !(await step(auth, state, file, snapshot, controller.signal.aborted))
        )
          break;
      }
    } finally {
      clearTimeout(timer);
      stream.closeAll();
      process.removeListener("SIGINT", stop);
      process.removeListener("SIGTERM", stop);
      if (recordFd !== undefined) closeSync(recordFd);
    }
  } finally {
    if (locked) unlinkSync(lock);
  }
}

async function updatePaperFunding(
  state: State,
  file: string | undefined,
  snapshot: Snapshot,
): Promise<void> {
  const hour = 3600000;
  let boundary = (Math.floor(state.fundingTime / hour) + 1) * hour;
  const end = snapshot.time;
  while (boundary <= end) {
    for (const i of [0, 1] as const) {
      if (state.pair.legs[i].kind === "perp")
        state.funding -=
          state.holdings[i] * top(snapshot.books[i]).mid * snapshot.funding[i];
    }
    boundary += hour;
  }
  state.fundingTime = Math.max(state.fundingTime, end);
  save(file, state);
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
