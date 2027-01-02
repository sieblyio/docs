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
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  RestClient,
  type Candle,
  type GetCandlesRequest,
  type OrderWireInput,
} from "@siebly/hyperliquid-api";

interface Market {
  input: string;
  coin: string;
  label: string;
  kind: "spot" | "perp";
  assetId: number;
  szDecimals: number;
  dex: string;
  weight: number;
}
interface Plan {
  market: Market;
  allocation: number;
  ask: number;
  price: string;
  size: string;
  skip?: string;
}
interface Entry {
  cycle: number;
  coin: string;
  time: number;
  status: "pending" | "filled" | "skipped" | "rejected";
  cloid: string;
  price: string;
  size: string;
  quantity: number;
  value: number;
  note?: string;
}
interface Config {
  markets: string[];
  weights: number[];
  amount: number;
  purchases: number;
  every: number;
  slippage: number;
  maxPrices: Record<string, number>;
}
interface State {
  version: 1;
  mode: "paper" | "live";
  testnet: boolean;
  account: string;
  config: Config;
  markets: Market[];
  started: number;
  nextAt: number;
  completed: number;
  active?: { cycle: number; started: number };
  entries: Entry[];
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
function bounded(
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
function iso(t: number): string {
  return new Date(t).toISOString();
}
function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
function print(v: unknown): void {
  console.log(JSON.stringify(v, null, 2));
}
function save(file: string, state: unknown): void {
  const tmp = file + "." + process.pid + ".tmp";
  writeFileSync(tmp, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, file);
}
function output(file: string, state: unknown, saved: string): void {
  if (file === saved || file === saved + ".lock") {
    throw new Error("--out must differ from the state and lock files.");
  }
  save(file, state);
}

export function duration(value: string): number {
  const m = /^(\d+)(s|m|h|d|w)$/.exec(value);
  if (!m) throw new Error("Use a duration such as 30s, 15m, 1h, 1d or 1w.");
  const units: Record<string, number> = {
    s: 1000,
    m: 60000,
    h: 3600000,
    d: 86400000,
    w: 604800000,
  };
  const ms = Number(m[1]) * (units[m[2] ?? ""] ?? 0);
  if (!Number.isSafeInteger(ms) || ms < 1000 || ms > 90 * 86400000) {
    throw new Error("--every must be between 1s and 90 days.");
  }
  return ms;
}

// #region markets
export async function resolveMarket(
  client: RestClient,
  input: string,
  weight: number,
): Promise<Market> {
  const spotMeta = await client.getSpotMetadata();
  const tokens = new Map(spotMeta.tokens.map((t) => [t.index, t]));
  if (input.includes("/") || input.startsWith("@")) {
    const exact = spotMeta.universe.filter((p) => p.name === input);
    const matches = exact.length
      ? exact
      : spotMeta.universe.filter((p) => {
          const base = tokens.get(p.tokens[0]),
            quote = tokens.get(p.tokens[1]);
          return (
            (base?.name + "/" + quote?.name).toUpperCase() ===
            input.toUpperCase()
          );
        });
    if (matches.length !== 1) {
      throw new Error(
        (matches.length ? "Ambiguous" : "Unknown") +
          " Spot market: " +
          input +
          ". Use its @ coin identifier if names repeat.",
      );
    }
    const pair = matches[0];
    if (!pair) throw new Error("Spot market unavailable: " + input);
    const base = tokens.get(pair.tokens[0]),
      quote = tokens.get(pair.tokens[1]);
    if (!base || !quote || quote.name !== "USDC") {
      throw new Error("Use a Spot market quoted in USDC: " + input);
    }
    return {
      input,
      coin: pair.name,
      label: base.name + "/USDC",
      kind: "spot",
      assetId: 10000 + pair.index,
      szDecimals: base.szDecimals,
      dex: "",
      weight,
    };
  }
  const asset = await client.resolveAsset(input);
  if (asset.kind !== "perp" && asset.kind !== "hip3") {
    throw new Error("Unsupported market: " + input);
  }
  const dex = asset.canonicalName.includes(":")
    ? asset.canonicalName.split(":")[0] ?? ""
    : "";
  const meta = await client.getPerpMetadata(dex ? { dex } : {});
  const perp = meta.universe.find((p) => p.name === asset.canonicalName);
  if (!perp || perp.isDelisted) throw new Error("Market unavailable: " + input);
  if (tokens.get(meta.collateralToken)?.name !== "USDC") {
    throw new Error("Use a perpetual market with USDC collateral: " + input);
  }
  return {
    input,
    coin: asset.canonicalName,
    label: asset.canonicalName + " perpetual",
    kind: "perp",
    assetId: asset.assetId,
    szDecimals: perp.szDecimals,
    dex,
    weight,
  };
}
// #endregion

// #region orders
export function makePlan(
  market: Market,
  config: Pick<Config, "amount" | "slippage" | "maxPrices">,
  ask: number,
): Plan {
  if (!Number.isFinite(ask) || ask <= 0) {
    throw new Error("No positive ask price for " + market.label);
  }
  const allocation = config.amount * market.weight;
  const requested = ask * (1 + config.slippage / 100);
  const maxDecimals = (market.kind === "spot" ? 8 : 6) - market.szDecimals;
  const decimals = Math.max(
    0,
    Math.min(maxDecimals, 4 - Math.floor(Math.log10(requested))),
  );
  const factor = 10 ** decimals;
  const price = Math.floor(Number((requested * factor).toFixed(6))) / factor;
  const sizeFactor = 10 ** market.szDecimals;
  const size =
    price > 0
      ? Math.floor(Number(((allocation / price) * sizeFactor).toFixed(6))) /
        sizeFactor
      : 0;
  const plan: Plan = {
    market,
    allocation,
    ask,
    price: dec(price, decimals),
    size: dec(size, market.szDecimals),
  };
  const cap = config.maxPrices[market.input] ?? config.maxPrices[market.coin];
  if (cap !== undefined && ask > cap) {
    plan.skip = "Ask price " + ask + " is above the maximum " + cap;
  } else if (price <= 0 || size <= 0 || size * ask < 10) {
    plan.skip = "Order value is below 10 USDC or rounds to zero";
  }
  return plan;
}

async function plansFor(
  client: RestClient,
  markets: Market[],
  config: Config,
): Promise<Plan[]> {
  const plans: Plan[] = [];
  for (const market of markets) {
    const book = await client.getOrderBook({ coin: market.coin });
    const ask = book.levels[1][0];
    if (!ask) throw new Error("No asks available for " + market.label);
    if (Date.now() - book.time > 60000) {
      throw new Error(
        "Order book for " + market.label + " is more than 60 seconds old.",
      );
    }
    plans.push(makePlan(market, config, num(ask.px, "Ask")));
  }
  return plans;
}
function printPlans(plans: Plan[]): void {
  console.table(
    plans.map((p) => ({
      market: p.market.label,
      allocationUSDC: p.allocation.toFixed(2),
      ask: p.ask,
      limit: p.price,
      size: p.size,
      maxValue: (Number(p.price) * Number(p.size)).toFixed(4),
      status: p.skip ?? "ready",
    })),
  );
}
// #endregion

// #region live
export type TradingClient = Pick<
  RestClient,
  | "getOrderBook"
  | "submitOrder"
  | "getOrderStatus"
  | "getUserFillsByTime"
  | "getSpotBalances"
  | "getPerpAccountSummary"
>;

async function checkFunds(
  client: TradingClient,
  market: Market,
  value: number,
  account: string,
): Promise<void> {
  let available: number;
  if (market.kind === "spot") {
    const balances = await client.getSpotBalances({ user: account });
    const usdc = balances.balances.find((b) => b.coin === "USDC");
    available = usdc
      ? num(usdc.total, "USDC total") - num(usdc.hold, "USDC hold")
      : 0;
  } else {
    const summary = await client.getPerpAccountSummary({
      user: account,
      ...(market.dex ? { dex: market.dex } : {}),
    });
    available = num(summary.withdrawable, "Withdrawable balance");
  }
  if (available < value) {
    throw new Error(
      "Insufficient available " +
        market.kind +
        " balance for " +
        market.label +
        ": " +
        available +
        " USDC; order limit value " +
        value +
        " USDC.",
    );
  }
}

export async function recover(
  client: TradingClient,
  state: State,
  file: string,
): Promise<void> {
  for (const entry of state.entries) {
    if (entry.status !== "pending") continue;
    const result = await client.getOrderStatus({
      user: state.account,
      oid: entry.cloid,
    });
    if (result.status === "unknownOid") {
      throw new Error(
        "Unknown order " +
          entry.cloid +
          ". Check the account and state file; the bot will not resend this order.",
      );
    }
    const { order, status } = result.order;
    if (status === "open" || status === "triggered") {
      throw new Error(
        "Order " +
          entry.cloid +
          " is still " +
          status +
          ". Cancel it or wait for it to finish before restarting.",
      );
    }
    const fills = await client.getUserFillsByTime({
      user: state.account,
      startTime: Math.max(0, entry.time - 60000),
    });
    const unique = new Map(
      fills
        .filter((f) => f.oid === order.oid && f.coin === entry.coin)
        .map((f) => [f.tid, f]),
    );
    let quantity = 0,
      value = 0;
    for (const f of unique.values()) {
      const size = num(f.sz, "Fill size");
      quantity += size;
      value += size * num(f.px, "Fill price");
    }
    const expected =
      status === "filled"
        ? num(order.origSz, "Original size")
        : num(order.origSz, "Original size") - num(order.sz, "Remaining size");
    if (Math.abs(quantity - expected) > 0.5 * 10 ** -10 + 1e-12) {
      throw new Error(
        "Fills for " +
          entry.cloid +
          " do not match the order status. Check the account before restarting.",
      );
    }
    entry.quantity = quantity;
    entry.value = value;
    entry.status = quantity > 0 ? "filled" : "rejected";
    entry.note = status;
    save(file, state);
  }
}

export async function sendOrder(
  client: TradingClient,
  state: State,
  file: string,
  cycle: number,
  plan: Plan,
): Promise<void> {
  const m = plan.market;
  if (state.entries.some((e) => e.cycle === cycle && e.coin === m.coin)) {
    throw new Error("This cycle already contains an order for " + m.label);
  }
  const reserved = state.entries
    .filter((e) => e.status === "filled" || e.status === "pending")
    .reduce(
      (sum, e) =>
        sum +
        (e.status === "pending" ? Number(e.price) * Number(e.size) : e.value),
      0,
    );
  const limitValue = Number(plan.price) * Number(plan.size);
  if (
    !plan.skip &&
    reserved + limitValue > state.config.amount * state.config.purchases + 1e-8
  ) {
    throw new Error("Order would exceed the total purchase budget.");
  }
  if (!plan.skip) await checkFunds(client, m, limitValue, state.account);
  const entry: Entry = {
    cycle,
    coin: m.coin,
    time: Date.now(),
    status: plan.skip ? "skipped" : "pending",
    cloid: "0x" + randomBytes(16).toString("hex"),
    price: plan.price,
    size: plan.size,
    quantity: 0,
    value: 0,
    ...(plan.skip ? { note: plan.skip } : {}),
  };
  state.entries.push(entry);
  save(file, state);
  if (plan.skip) return;

  const order: OrderWireInput = {
    a: m.assetId,
    b: true,
    p: plan.price,
    s: plan.size,
    r: false,
    t: { limit: { tif: "Ioc" } },
    c: entry.cloid,
  };
  const response = await client.submitOrder({
    grouping: "na",
    orders: [order],
  });
  if (response.status !== "ok") {
    entry.status = "rejected";
    entry.note = response.response;
    save(file, state);
    throw new Error("Hyperliquid rejected the order: " + entry.note);
  }
  const status = response.response.data?.statuses?.[0];
  if (!status) throw new Error("Missing order result for " + entry.cloid);
  if ("error" in status) {
    entry.status = "rejected";
    entry.note = status.error;
    save(file, state);
    return;
  }
  if ("filled" in status) {
    entry.quantity = num(status.filled.totalSz, "Filled size");
    entry.value =
      entry.quantity * num(status.filled.avgPx, "Average fill price");
    entry.status = "filled";
    save(file, state);
    return;
  }
  await recover(client, state, file);
}
// #endregion

// #region history
function candleInterval(every: number): GetCandlesRequest["interval"] {
  const choices = [
    ["1d", 86400000],
    ["4h", 14400000],
    ["1h", 3600000],
    ["15m", 900000],
    ["5m", 300000],
    ["1m", 60000],
  ] as const;
  for (const [name, ms] of choices) {
    if (every % ms === 0) return name;
  }
  throw new Error("Backtesting requires --every to be a multiple of 1m.");
}
const intervalMs: Partial<Record<GetCandlesRequest["interval"], number>> = {
  "1d": 86400000,
  "4h": 14400000,
  "1h": 3600000,
  "15m": 900000,
  "5m": 300000,
  "1m": 60000,
};

export interface History {
  market: Market;
  candles: Candle[];
}

export function simulate(
  markets: Market[],
  timelines: Map<number, number>[],
  times: number[],
  config: Config,
  costBps: number,
) {
  const rows: {
    time: string;
    market: string;
    price: number;
    quantity: number;
    value: number;
    cost: number;
    status: string;
  }[] = [];
  const assets = markets.map((market, index) => {
    const timeline = timelines[index];
    if (!timeline) throw new Error("Missing history for " + market.label);
    let quantity = 0,
      spent = 0,
      costs = 0;
    for (const time of times) {
      const open = timeline.get(time);
      if (open === undefined)
        throw new Error("Missing candle for " + market.label);
      const plan = makePlan(market, config, open);
      const q = plan.skip ? 0 : Number(plan.size);
      const price = Number(plan.price);
      const value = q * price;
      const cost = (value * costBps) / 10000;
      quantity += q;
      spent += value;
      costs += cost;
      rows.push({
        time: iso(time),
        market: market.label,
        price,
        quantity: q,
        value,
        cost,
        status: plan.skip ?? "simulated",
      });
    }
    const first = times[0];
    const start = first === undefined ? undefined : timeline.get(first);
    if (start === undefined) throw new Error("No history.");
    return { market, quantity, spent, costs, start };
  });
  return { rows, assets };
}
// #endregion

function stateEntry(v: unknown): v is Entry {
  return (
    obj(v) &&
    typeof v.cycle === "number" &&
    typeof v.coin === "string" &&
    typeof v.time === "number" &&
    ["pending", "filled", "skipped", "rejected"].includes(String(v.status)) &&
    typeof v.cloid === "string" &&
    typeof v.price === "string" &&
    typeof v.size === "string" &&
    typeof v.quantity === "number" &&
    Number.isFinite(v.quantity) &&
    typeof v.value === "number" &&
    Number.isFinite(v.value)
  );
}
function stateMarket(v: unknown): v is Market {
  return (
    obj(v) &&
    typeof v.input === "string" &&
    typeof v.coin === "string" &&
    typeof v.label === "string" &&
    (v.kind === "spot" || v.kind === "perp") &&
    typeof v.assetId === "number" &&
    typeof v.szDecimals === "number" &&
    typeof v.dex === "string" &&
    typeof v.weight === "number"
  );
}
function isConfig(v: unknown): v is Config {
  return (
    obj(v) &&
    Array.isArray(v.markets) &&
    v.markets.every((x) => typeof x === "string") &&
    Array.isArray(v.weights) &&
    v.weights.every((x) => typeof x === "number") &&
    typeof v.amount === "number" &&
    typeof v.purchases === "number" &&
    typeof v.every === "number" &&
    typeof v.slippage === "number" &&
    obj(v.maxPrices) &&
    Object.values(v.maxPrices).every((x) => typeof x === "number")
  );
}
function isState(v: unknown): v is State {
  return (
    obj(v) &&
    v.version === 1 &&
    (v.mode === "paper" || v.mode === "live") &&
    typeof v.testnet === "boolean" &&
    typeof v.account === "string" &&
    isConfig(v.config) &&
    Array.isArray(v.markets) &&
    v.markets.every(stateMarket) &&
    typeof v.started === "number" &&
    typeof v.nextAt === "number" &&
    typeof v.completed === "number" &&
    Array.isArray(v.entries) &&
    v.entries.every(stateEntry) &&
    (v.active === undefined ||
      (obj(v.active) &&
        typeof v.active.cycle === "number" &&
        typeof v.active.started === "number"))
  );
}
function load(file: string): State {
  const v: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (!isState(v)) throw new Error("Invalid DCA state file: " + file);
  return v;
}

function totals(state: State): void {
  console.table(
    state.markets.map((m) => {
      const entries = state.entries.filter((e) => e.coin === m.coin);
      const quantity = entries.reduce((s, e) => s + e.quantity, 0);
      const value = entries.reduce((s, e) => s + e.value, 0);
      return {
        market: m.label,
        quantity: dec(quantity),
        purchasedUSDC: value.toFixed(4),
        averagePrice: quantity ? (value / quantity).toFixed(6) : "",
        skipped: entries.filter((e) => e.status === "skipped").length,
        rejected: entries.filter((e) => e.status === "rejected").length,
        pending: entries.filter((e) => e.status === "pending").length,
      };
    }),
  );
  print({
    mode: state.mode,
    network: state.testnet ? "testnet" : "mainnet",
    completedCycles: state.completed,
    plannedCycles: state.config.purchases,
    nextPurchase:
      state.completed < state.config.purchases ? iso(state.nextAt) : null,
  });
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted || ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, Math.min(ms, 2147483647));
    signal.addEventListener("abort", done, { once: true });
  });
}

export async function main(args = process.argv.slice(2)): Promise<void> {
  const { values: v, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      markets: { type: "string" },
      weights: { type: "string" },
      amount: { type: "string" },
      purchases: { type: "string" },
      every: { type: "string" },
      slippage: { type: "string" },
      caps: { type: "string" },
      "cost-bps": { type: "string" },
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
  const testnet = v.testnet ?? false;
  const file =
    v.state ??
    (command === "paper"
      ? "hyperliquid-dca-paper.json"
      : "hyperliquid-dca-live.json");

  if (command === "status") {
    const state = load(file);
    if (v.recover) {
      if (state.mode !== "live")
        throw new Error("Recovery requires a live state file.");
      const lock = file + ".lock";
      const fd = openSync(lock, "wx", 0o600);
      try {
        await recover(
          new RestClient({ testnet: state.testnet }, { timeout: 10000 }),
          state,
          file,
        );
      } finally {
        closeSync(fd);
        unlinkSync(lock);
      }
    }
    totals(state);
    console.table(
      state.entries.map((e) => ({
        cycle: e.cycle + 1,
        time: iso(e.time),
        coin: e.coin,
        status: e.status,
        quantity: e.quantity,
        value: e.value.toFixed(4),
        clientOrderId: e.cloid,
        note: e.note ?? "",
      })),
    );
    return;
  }
  const live = command === "trade" && v.execute;
  if (v.execute && command !== "trade") {
    throw new Error("--execute is only used with trade.");
  }
  if (live && !v.testnet && !v.mainnet) {
    throw new Error("Select --testnet or --mainnet before sending orders.");
  }
  const persistent = command === "paper" || live;
  const mode = live ? "live" : "paper";
  let account = "";
  let privateKey = "";
  if (live) {
    account = process.env.HYPERLIQUID_ACCOUNT_ADDRESS ?? "";
    privateKey = process.env.HYPERLIQUID_API_WALLET_KEY ?? "";
    if (!/^0x[0-9a-fA-F]{40}$/.test(account) || !privateKey) {
      throw new Error(
        "Set HYPERLIQUID_ACCOUNT_ADDRESS and HYPERLIQUID_API_WALLET_KEY.",
      );
    }
    account = account.toLowerCase();
  }

  const existing = persistent && existsSync(file) ? load(file) : undefined;
  const previous = existing?.config;
  const inputs =
    v.markets !== undefined
      ? v.markets.split(",").map((s) => s.trim())
      : previous?.markets ?? [testnet ? "PURR/USDC" : "HYPE/USDC"];
  if (
    !inputs.length ||
    inputs.length > 10 ||
    inputs.some((s) => !s) ||
    new Set(inputs.map((s) => s.toUpperCase())).size !== inputs.length
  ) {
    throw new Error("Specify 1 to 10 different comma-separated markets.");
  }
  const weights =
    v.weights !== undefined
      ? v.weights.split(",").map((s) => num(s.trim(), "--weights"))
      : previous?.weights ?? inputs.map(() => 1);
  if (weights.length !== inputs.length || weights.some((w) => w <= 0)) {
    throw new Error("--weights requires one positive number per market.");
  }
  const weightSum = weights.reduce((a, b) => a + b, 0);
  const caps: Record<string, number> = { ...previous?.maxPrices };
  if (v.caps !== undefined) {
    for (const key of Object.keys(caps)) delete caps[key];
    for (const item of v.caps.split(",")) {
      const split = item.lastIndexOf(":");
      const name = item.slice(0, split),
        price = num(item.slice(split + 1), "--caps");
      if (split < 1 || !inputs.includes(name) || price <= 0) {
        throw new Error("--caps must match a market, for example BTC:80000.");
      }
      caps[name] = price;
    }
  }
  const config: Config = {
    markets: inputs,
    weights,
    amount: bounded(v.amount, previous?.amount ?? 50, "--amount", 10, 1000000),
    purchases: bounded(
      v.purchases,
      previous?.purchases ?? 7,
      "--purchases",
      1,
      365,
      true,
    ),
    every:
      v.every !== undefined
        ? duration(v.every)
        : previous?.every ?? duration("1d"),
    slippage: bounded(
      v.slippage,
      previous?.slippage ?? 0.5,
      "--slippage",
      0,
      5,
    ),
    maxPrices: caps,
  };
  const client = new RestClient(
    live ? { testnet, accountAddress: account, privateKey } : { testnet },
    { timeout: 10000 },
  );
  const markets: Market[] = [];
  for (const [i, input] of inputs.entries()) {
    markets.push(
      await resolveMarket(client, input, (weights[i] ?? 0) / weightSum),
    );
  }
  if (new Set(markets.map((m) => m.assetId)).size !== markets.length) {
    throw new Error("Two market names refer to the same market.");
  }

  if (!persistent) {
    if (command !== "backtest") {
      print({
        network: testnet ? "testnet" : "mainnet",
        amountUSDC: config.amount,
        cycles: config.purchases,
        everySeconds: config.every / 1000,
        totalBudgetUSDC: config.amount * config.purchases,
        sent: false,
      });
      printPlans(await plansFor(client, markets, config));
      return;
    }
  }

  if (command === "backtest") {
    const interval = candleInterval(config.every);
    const step = intervalMs[interval];
    if (!step) throw new Error("Unsupported candle interval.");
    const now = Date.now();
    const start =
      Math.floor((now - config.every * config.purchases) / step) * step;
    if ((now - start) / step > 4990) {
      throw new Error("Backtest exceeds 4990 candles. Use fewer purchases.");
    }
    const costBps = bounded(v["cost-bps"], 0, "--cost-bps", 0, 1000);
    const histories: History[] = [];
    for (const market of markets) {
      const data = await client.getCandles({
        coin: market.coin,
        interval,
        startTime: start,
        endTime: now,
      });
      const candles = [
        ...new Map(data.filter((c) => c.T < now).map((c) => [c.t, c])).values(),
      ].sort((a, b) => a.t - b.t);
      if (!candles.length)
        throw new Error("No closed candles for " + market.label);
      histories.push({ market, candles });
    }
    const opens = histories.map(
      (h) => new Map(h.candles.map((c) => [c.t, num(c.o, "Candle open")])),
    );
    const common = (histories[0]?.candles ?? [])
      .map((c) => c.t)
      .filter((t) => opens.every((m) => m.has(t)));
    const first = common[0];
    if (first === undefined)
      throw new Error("Markets have no common candle history.");
    const times: number[] = [];
    for (let i = 0; i < config.purchases; i++) {
      const t = first + i * config.every;

      if (times.length && t > (common[common.length - 1] ?? 0)) break;
      if (!opens.every((m) => m.has(t)))
        throw new Error("Missing historical candle at " + iso(t));
      times.push(t);
    }
    if (!times.length)
      throw new Error("Not enough closed candles for this backtest.");

    const result = simulate(markets, opens, times, config, costBps);
    // Value every holding at the same latest common closed candle.
    const lastTime = common[common.length - 1];
    if (lastTime === undefined) throw new Error("No final candle.");
    const summary = result.assets.map((a, i) => {
      const closeCandle = histories[i]?.candles.find((c) => c.t === lastTime);
      if (!closeCandle) throw new Error("Missing closing candle.");
      const close = num(closeCandle.c, "Candle close");
      // Invest the same scheduled budget at the first available candle.
      const budget = config.amount * a.market.weight * times.length;
      const initial = makePlan(
        a.market,
        {
          ...config,
          amount: budget / a.market.weight,
          maxPrices: {},
        },
        a.start,
      );
      const lumpQuantity = initial.skip ? 0 : Number(initial.size);
      const lumpSpent = lumpQuantity * Number(initial.price);
      const lumpCost = (lumpSpent * costBps) / 10000;
      return {
        market: a.market.label,
        dcaQuantity: a.quantity,
        dcaSpent: a.spent,
        dcaAverage: a.quantity ? a.spent / a.quantity : 0,
        dcaCost: a.costs,
        dcaValue: a.quantity * close,
        singleQuantity: lumpQuantity,
        singleSpent: lumpSpent,
        singleCost: lumpCost,
        singleValue: lumpQuantity * close,
        finalPrice: close,
      };
    });
    console.table(
      [...result.rows]
        .sort((a, b) => a.time.localeCompare(b.time))
        .map((r) => ({
          ...r,
          price: Number(r.price.toFixed(6)),
          value: Number(r.value.toFixed(4)),
          cost: Number(r.cost.toFixed(4)),
        })),
    );
    console.table(
      summary.map((r) =>
        Object.fromEntries(
          Object.entries(r).map(([k, value]) => [
            k,
            typeof value === "number" ? Number(value.toFixed(6)) : value,
          ]),
        ),
      ),
    );
    print({
      network: testnet ? "testnet" : "mainnet",
      interval,
      completedCycles: times.length,
      requestedCycles: config.purchases,
      first: iso(first),
      valuedAt: iso(lastTime + step),
      costBps,
    });
    if (v.out)
      output(v.out, { config, times, rows: result.rows, summary }, file);
    return;
  }

  const deadline =
    v.minutes === undefined
      ? Infinity
      : Date.now() + bounded(v.minutes, 60, "--minutes", 0.01, 525600) * 60000;
  const lock = file + ".lock";
  let fd: number;
  try {
    fd = openSync(lock, "wx", 0o600);
  } catch (error) {
    throw new Error(
      "Cannot create " +
        lock +
        ". Check whether another process is using this state file. " +
        message(error),
    );
  }
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try {
    const stored = existsSync(file) ? load(file) : undefined;
    const state: State = stored ?? {
      version: 1,
      mode,
      testnet,
      account,
      config,
      markets,
      started: Date.now(),
      nextAt: Date.now(),
      completed: 0,
      entries: [],
    };
    if (
      state.mode !== mode ||
      state.testnet !== testnet ||
      state.account !== account ||
      JSON.stringify(state.config) !== JSON.stringify(config) ||
      JSON.stringify(state.markets) !== JSON.stringify(markets)
    ) {
      throw new Error(
        "Saved DCA settings, network, account or markets differ. " +
          "Use the original settings or a new --state file.",
      );
    }
    save(file, state);
    if (live) await recover(client, state, file);

    while (
      state.completed < config.purchases &&
      !controller.signal.aborted &&
      Date.now() < deadline
    ) {
      if (!state.active && Date.now() < state.nextAt) {
        if (v.once) break;
        await delay(
          Math.min(state.nextAt, deadline) - Date.now(),
          controller.signal,
        );
        continue;
      }
      if (!state.active) {
        state.active = { cycle: state.completed, started: Date.now() };
        state.nextAt = state.active.started;
        save(file, state);
      }
      const active = state.active;
      for (const market of state.markets) {
        if (controller.signal.aborted) break;
        if (
          state.entries.some(
            (e) => e.cycle === active.cycle && e.coin === market.coin,
          )
        ) {
          continue;
        }
        const [plan] = await plansFor(client, [market], config);
        if (!plan) throw new Error("Missing purchase plan.");
        if (controller.signal.aborted) break;
        if (live) {
          await sendOrder(client, state, file, active.cycle, plan);
        } else {
          const quantity = plan.skip ? 0 : Number(plan.size);
          state.entries.push({
            cycle: active.cycle,
            coin: market.coin,
            time: Date.now(),
            status: plan.skip ? "skipped" : "filled",
            cloid: "",
            price: plan.price,
            size: plan.size,
            quantity,
            value: quantity * Number(plan.price),
            ...(plan.skip ? { note: plan.skip } : {}),
          });
          save(file, state);
        }
        const latest = state.entries[state.entries.length - 1];
        if (latest)
          print({ market: market.label, ...latest, cycle: active.cycle + 1 });
      }
      if (
        state.markets.some(
          (m) =>
            !state.entries.some(
              (e) => e.cycle === active.cycle && e.coin === m.coin,
            ),
        )
      )
        break;
      state.completed++;
      delete state.active;
      const scheduled = active.started + config.every;
      state.nextAt =
        scheduled > Date.now() ? scheduled : Date.now() + config.every;
      save(file, state);
      if (v.once) break;
    }
    if (!live) {
      for (const market of state.markets) {
        const book = await client.getOrderBook({ coin: market.coin });
        const bid = book.levels[0][0];
        const entries = state.entries.filter((e) => e.coin === market.coin);
        const quantity = entries.reduce((s, e) => s + e.quantity, 0);
        print({
          market: market.label,
          paperValueAtBid: bid ? quantity * num(bid.px, "Bid") : null,
        });
      }
    }
    totals(state);
  } finally {
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
    closeSync(fd);
    unlinkSync(lock);
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((error: unknown) => {
    console.error(message(error));
    process.exitCode = 1;
  });
}
