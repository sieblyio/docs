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
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  RestClient,
  WebsocketClient,
  type Candle,
  type OrderBookResponse,
  type OrderWireInput,
  type ResolvedAsset,
} from "@siebly/hyperliquid-api";

type Side = "buy" | "sell";
export interface Settings {
  value: number;
  spreadBps: number;
  stepBps: number;
  levels: number;
  skewBps: number;
  maxInventory: number;
  maxSpreadBps: number;
  refreshBps: number;
}
export interface Quote {
  cloid: string;
  side: Side;
  level: number;
  price: string;
  size: string;
  filled: number;
  closed: boolean;
}
interface Ledger {
  inventory: number;
  cash: number;
  costs: number;
  fills: number;
  turnover: number;
}
interface State extends Ledger {
  mode: "live" | "paper";
  coin: string;
  testnet: boolean;
  account: string;
  settings: Settings;
  mid: number;
  quotedAt: number;
  orders: Quote[];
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
  v: string | undefined,
  fallback: number,
  name: string,
  min: number,
  max: number,
  integer = false,
): number {
  const n = v === undefined ? fallback : num(v, "--" + name);
  if (n < min || n > max || (integer && !Number.isInteger(n))) {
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
  }
  return n;
}
function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
function decimal(v: number): string {
  const s = v.toFixed(10);
  return s.replace(/0+$/, "").replace(/\.$/, "");
}
function log(value: Record<string, unknown>): void {
  console.log(JSON.stringify(value));
}
function save(file: string, value: unknown): void {
  const tmp = file + "." + process.pid + ".tmp";
  writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, file);
}
function id(): string {
  return "0x" + randomBytes(16).toString("hex");
}
function dex(coin: string): { dex?: string } {
  return coin.includes(":") ? { dex: coin.split(":")[0] } : {};
}
function precision(asset: ResolvedAsset): number {
  if (asset.szDecimals === undefined)
    throw new Error("Size precision is unavailable.");
  return asset.szDecimals;
}

// #region quotes
export function roundPrice(
  value: number,
  side: Side,
  asset: ResolvedAsset,
): string {
  if (!Number.isFinite(value) || value <= 0)
    throw new Error("Price must be positive.");
  const magnitude = Math.floor(Math.log10(value));
  const decimals = Math.min(
    Math.max(0, 6 - precision(asset)),
    Math.max(0, 4 - magnitude),
  );
  const factor = 10 ** decimals;
  const scaled = Number((value * factor).toFixed(6));
  const rounded =
    (side === "buy" ? Math.floor(scaled) : Math.ceil(scaled)) / factor;
  if (rounded <= 0) throw new Error("Price rounds to zero.");
  return decimal(rounded);
}

export function topOfBook(book: OrderBookResponse): {
  bid: number;
  ask: number;
  mid: number;
  spreadBps: number;
} {
  const [bids, asks] = book.levels;
  if (!bids[0] || !asks[0])
    throw new Error("Order book needs both bids and asks.");
  const bid = num(bids[0].px, "Best bid");
  const ask = num(asks[0].px, "Best ask");
  if (bid <= 0 || ask <= bid)
    throw new Error("Order book is empty, locked or crossed.");
  const mid = (bid + ask) / 2;
  return { bid, ask, mid, spreadBps: ((ask - bid) / mid) * 10_000 };
}

export function makeQuotes(
  asset: ResolvedAsset,
  book: OrderBookResponse,
  inventory: number,
  s: Settings,
): Quote[] {
  const top = topOfBook(book);
  if (top.spreadBps > s.maxSpreadBps) return [];
  const exposure = inventory * top.mid;
  const ratio = Math.max(-1, Math.min(1, exposure / s.maxInventory));
  const centre = top.mid * (1 - (s.skewBps / 10_000) * ratio);
  const factor = 10 ** precision(asset);
  const quotes: Quote[] = [];

  for (const side of ["buy", "sell"] as const) {
    let remaining =
      side === "buy"
        ? Math.max(0, s.maxInventory - exposure)
        : Math.max(0, s.maxInventory + exposure);
    let previous: number | undefined;
    for (let level = 1; level <= s.levels; level++) {
      const offset = (s.spreadBps + (level - 1) * s.stepBps) / 10_000;
      let price = Number(
        roundPrice(
          side === "buy" ? centre * (1 - offset) : centre * (1 + offset),
          side,
          asset,
        ),
      );
      // Keep both sides passive even when inventory skew moves the centre.
      if (side === "buy" && price >= top.ask) price = top.bid;
      if (side === "sell" && price <= top.bid) price = top.ask;
      if (
        previous !== undefined &&
        (side === "buy" ? price >= previous : price <= previous)
      )
        continue;
      const wanted = Math.min(s.value, remaining);
      const size =
        Math.floor(Number(((wanted / price) * factor).toFixed(6))) / factor;
      if (size <= 0 || size * price < 10) continue;
      quotes.push({
        cloid: id(),
        side,
        level,
        price: decimal(price),
        size: decimal(size),
        filled: 0,
        closed: false,
      });
      previous = price;
      remaining -= size * price;
    }
  }
  return quotes;
}
// #endregion

function emptyLedger(): Ledger {
  return { inventory: 0, cash: 0, costs: 0, fills: 0, turnover: 0 };
}
export function applyFill(
  l: Ledger,
  side: Side,
  price: number,
  size: number,
  costBps = 0,
): void {
  if (size <= 0) return;
  const value = price * size;
  l.inventory = Number(
    (l.inventory + (side === "buy" ? size : -size)).toFixed(10),
  );
  l.cash += side === "buy" ? -value : value;
  l.costs += (value * costBps) / 10_000;
  l.turnover += value;
  l.fills++;
}
function summary(l: Ledger, mid: number): Record<string, unknown> {
  return {
    inventory: l.inventory,
    inventoryValue: Number((l.inventory * mid).toFixed(4)),
    fills: l.fills,
    turnover: Number(l.turnover.toFixed(4)),
    tradingCosts: Number(l.costs.toFixed(4)),
    markedResult: Number((l.cash + l.inventory * mid - l.costs).toFixed(4)),
    mid,
  };
}

// #region simulation
export function paperFill(
  state: Ledger,
  quotes: Quote[],
  book: OrderBookResponse,
  costBps: number,
): void {
  const ask = book.levels[1][0];
  const bid = book.levels[0][0];
  if (!ask || !bid) throw new Error("Order book needs both bids and asks.");
  let askAvailable = num(ask.sz, "Ask size");
  let bidAvailable = num(bid.sz, "Bid size");
  for (const q of quotes) {
    if (q.closed) continue;
    const price = Number(q.price);
    const crossed =
      q.side === "buy" ? Number(ask.px) <= price : Number(bid.px) >= price;
    if (!crossed) continue;
    const available = q.side === "buy" ? askAvailable : bidAvailable;
    const size = Number(
      Math.min(Number(q.size) - q.filled, available).toFixed(10),
    );
    if (size <= 0) continue;
    applyFill(state, q.side, price, size, costBps);
    q.filled = Number((q.filled + size).toFixed(10));
    if (q.side === "buy") askAvailable -= size;
    else bidAvailable -= size;
    if (Number(q.size) - q.filled <= 1e-10) q.closed = true;
    log({ event: "paper fill", side: q.side, price: q.price, size });
  }
}

export function backtest(
  asset: ResolvedAsset,
  candles: Candle[],
  s: Settings,
  costBps: number,
): Record<string, unknown> {
  const ledger = emptyLedger();
  const sorted = [...candles].sort((a, b) => a.t - b.t);
  let peak = 0;
  let maxDrawdown = 0;
  let largestInventory = 0;
  let mid = 0;
  for (const c of sorted) {
    const open = num(c.o, "Candle open");
    const low = num(c.l, "Candle low");
    const high = num(c.h, "Candle high");
    const close = num(c.c, "Candle close");
    if (
      low <= 0 ||
      high < low ||
      open < low ||
      open > high ||
      close < low ||
      close > high
    ) {
      throw new Error("Invalid candle at " + c.t + ".");
    }
    // Synthetic spread only initialises the quoted prices for this candle.
    const book: OrderBookResponse = {
      coin: asset.canonicalName,
      time: c.t,
      levels: [
        [{ px: String(open * (1 - 1e-8)), sz: "1", n: 1 }],
        [{ px: String(open * (1 + 1e-8)), sz: "1", n: 1 }],
      ],
    };
    const quotes = makeQuotes(asset, book, ledger.inventory, s);
    for (const q of quotes) {
      const p = Number(q.price);
      // Require the candle to trade through the quoted price.
      if ((q.side === "buy" && low < p) || (q.side === "sell" && high > p)) {
        applyFill(ledger, q.side, p, Number(q.size), costBps);
      }
    }
    mid = close;
    const equity = ledger.cash + ledger.inventory * close - ledger.costs;
    peak = Math.max(peak, equity);
    maxDrawdown = Math.max(maxDrawdown, peak - equity);
    largestInventory = Math.max(
      largestInventory,
      Math.abs(ledger.inventory * close),
    );
  }
  return {
    candles: sorted.length,
    from: sorted[0] ? new Date(sorted[0].t).toISOString() : null,
    to: sorted.length
      ? new Date(sorted[sorted.length - 1]!.t).toISOString()
      : null,
    ...summary(ledger, mid),
    maxDrawdown: Number(maxDrawdown.toFixed(4)),
    largestInventory: Number(largestInventory.toFixed(4)),
  };
}
// #endregion

// #region live
export class LiveMaker {
  constructor(
    readonly state: State,
    readonly client: RestClient,
    readonly asset: ResolvedAsset,
    readonly file: string,
  ) {}

  async refresh(): Promise<boolean> {
    let changed = false;
    const unknown: string[] = [];
    for (const q of this.state.orders) {
      if (q.closed) continue;
      const response = await this.client.getOrderStatus({ oid: q.cloid });
      if (response.status === "unknownOid") {
        unknown.push(q.cloid);
        continue;
      }
      const { order, status } = response.order;
      const original = num(order.origSz, "Original size");
      const remaining = num(order.sz, "Remaining size");
      const filled =
        status === "filled"
          ? original
          : Number((original - remaining).toFixed(10));
      const delta = Number((filled - q.filled).toFixed(10));
      if (delta < -1e-10)
        throw new Error("Filled quantity decreased for " + q.cloid + ".");
      if (delta > 0) {
        applyFill(this.state, q.side, Number(q.price), delta);
        q.filled = filled;
        changed = true;
        log({
          event: "fill",
          side: q.side,
          price: q.price,
          size: delta,
          clientOrderId: q.cloid,
        });
      }
      if (
        status === "filled" ||
        status === "canceled" ||
        status === "badAloPxRejected"
      ) {
        q.closed = true;
        changed = true;
      } else if (status !== "open") {
        q.closed = true;
        save(this.file, this.state);
        throw new Error(
          "Order " + q.cloid + " ended with status " + status + ".",
        );
      }
      save(this.file, this.state);
    }
    if (unknown.length) {
      throw new Error(
        "Unknown orders: " +
          unknown.join(", ") +
          ". Check the account and saved state before continuing.",
      );
    }
    return changed;
  }

  async cancel(): Promise<void> {
    // Refresh first so orders filled since the last cycle are not cancelled again.
    let refreshError: unknown;
    try {
      await this.refresh();
    } catch (e) {
      refreshError = e;
    }
    const active = this.state.orders.filter((q) => !q.closed);
    let cancelError: unknown;
    if (active.length) {
      try {
        const response = await this.client.cancelOrdersByClientOrderId({
          cancels: active.map((q) => ({
            asset: this.asset.assetId,
            cloid: q.cloid,
          })),
        });
        if (response.status !== "ok")
          cancelError = new Error(response.response);
      } catch (e) {
        cancelError = e;
      }
    }
    try {
      await this.refresh();
    } catch (e) {
      throw new Error(
        errorText(e) +
          (cancelError ? " Cancellation: " + errorText(cancelError) : ""),
      );
    }
    const remaining = this.state.orders.filter((q) => !q.closed);
    if (remaining.length) {
      throw new Error(
        "Orders still open: " +
          remaining.map((q) => q.cloid).join(", ") +
          (cancelError ? ". " + errorText(cancelError) : ""),
      );
    }
    this.state.orders = [];
    save(this.file, this.state);
    if (refreshError) throw refreshError;
  }

  async verify(): Promise<void> {
    const account = await this.client.getPerpAccountSummary(
      dex(this.state.coin),
    );
    const position = account.assetPositions.find(
      (p) => p.position.coin === this.state.coin,
    );
    const actual = position ? num(position.position.szi, "Position size") : 0;
    if (
      Math.abs(actual - this.state.inventory) >
      10 ** -precision(this.asset) / 2
    ) {
      throw new Error(
        "Account position " +
          actual +
          " differs from recorded inventory " +
          this.state.inventory +
          ". Use a separate account or subaccount for this market.",
      );
    }
    const owned = new Set(
      this.state.orders.filter((q) => !q.closed).map((q) => q.cloid),
    );
    const open = await this.client.getOpenOrders(dex(this.state.coin));
    const foreign = open.find(
      (o) => o.coin === this.state.coin && (!o.cloid || !owned.has(o.cloid)),
    );
    if (foreign)
      throw new Error(
        "Another open order exists for " +
          this.state.coin +
          ": " +
          foreign.oid +
          ".",
      );
  }

  async cycle(book: OrderBookResponse, stopped: () => boolean): Promise<void> {
    const s = this.state.settings;
    const changed = await this.refresh();
    const top = topOfBook(book);
    const moved =
      this.state.mid > 0
        ? (Math.abs(top.mid - this.state.mid) / this.state.mid) * 10_000
        : Infinity;
    const active = this.state.orders.some((q) => !q.closed);
    if (
      !changed &&
      active &&
      moved < s.refreshBps &&
      top.spreadBps <= s.maxSpreadBps
    ) {
      await this.verify();
      return;
    }
    if (this.state.orders.length) await this.cancel();
    await this.verify();
    if (stopped()) return;

    // Cancelling can race with fills. Re-read the book after cancelling previous quotes.
    const current = await this.client.getOrderBook({ coin: this.state.coin });
    const now = topOfBook(current);
    const quotes = makeQuotes(this.asset, current, this.state.inventory, s);
    this.state.mid = now.mid;
    this.state.quotedAt = Date.now();
    this.state.orders = quotes;
    save(this.file, this.state);
    if (!quotes.length) {
      log({
        event: "no quotes",
        coin: this.state.coin,
        mid: now.mid,
        spreadBps: now.spreadBps,
      });
      return;
    }
    const orders: OrderWireInput[] = quotes.map((q) => ({
      a: this.asset.assetId,
      b: q.side === "buy",
      p: q.price,
      s: q.size,
      r: false,
      t: { limit: { tif: "Alo" } },
      c: q.cloid,
    }));
    const response = await this.client.submitOrder({ grouping: "na", orders });
    if (response.status !== "ok")
      throw new Error("Hyperliquid rejected the quotes: " + response.response);
    const statuses = response.response.data?.statuses;
    if (!statuses || statuses.length !== quotes.length) {
      throw new Error(
        "Incomplete submission response. Check the saved client order IDs.",
      );
    }
    for (const [i, status] of statuses.entries()) {
      const q = quotes[i];
      if ("error" in status) {
        if (q) {
          const found = await this.client.getOrderStatus({ oid: q.cloid });
          if (
            found.status === "order" &&
            found.order.status === "badAloPxRejected"
          ) {
            q.closed = true;
            save(this.file, this.state);
            log({ event: "post-only rejected", clientOrderId: q.cloid });
            continue;
          }
        }
        throw new Error("Quote rejected: " + status.error);
      }
    }
    log({
      event: "quotes",
      coin: this.state.coin,
      ...summary(this.state, now.mid),
      orders: quotes.filter((q) => !q.closed).map(display),
    });
  }
}
// #endregion

function display(q: Quote): Record<string, unknown> {
  return { side: q.side, level: q.level, price: q.price, size: q.size };
}

function readJson(file: string): unknown {
  return JSON.parse(readFileSync(file, "utf8"));
}
function readState(file: string): State {
  const v = readJson(file);
  if (
    !obj(v) ||
    (v.mode !== "live" && v.mode !== "paper") ||
    typeof v.coin !== "string" ||
    typeof v.testnet !== "boolean" ||
    typeof v.account !== "string" ||
    !Array.isArray(v.orders) ||
    !obj(v.settings)
  ) {
    throw new Error("Invalid state file: " + file);
  }
  for (const k of [
    "inventory",
    "cash",
    "costs",
    "fills",
    "turnover",
    "mid",
    "quotedAt",
  ]) {
    if (typeof v[k] !== "number" || !Number.isFinite(v[k]))
      throw new Error("Invalid state field: " + k);
  }
  for (const q of v.orders) {
    if (
      !obj(q) ||
      typeof q.cloid !== "string" ||
      !/^0x[0-9a-f]{32}$/.test(q.cloid) ||
      (q.side !== "buy" && q.side !== "sell") ||
      typeof q.level !== "number" ||
      typeof q.price !== "string" ||
      typeof q.size !== "string" ||
      typeof q.filled !== "number" ||
      !Number.isFinite(q.filled) ||
      typeof q.closed !== "boolean" ||
      num(q.price, "Saved price") <= 0 ||
      num(q.size, "Saved size") <= 0
    )
      throw new Error("Invalid saved order.");
  }
  const settings = v.settings;
  for (const k of [
    "value",
    "spreadBps",
    "stepBps",
    "levels",
    "skewBps",
    "maxInventory",
    "maxSpreadBps",
    "refreshBps",
  ]) {
    if (typeof settings[k] !== "number" || !Number.isFinite(settings[k])) {
      throw new Error("Invalid saved setting: " + k);
    }
  }
  if (!isState(v)) throw new Error("Invalid state file: " + file);
  return v;
}
function isState(
  v: Record<string, unknown>,
): v is Record<string, unknown> & State {
  const s = v.settings;
  return (
    (v.mode === "live" || v.mode === "paper") &&
    typeof v.coin === "string" &&
    typeof v.testnet === "boolean" &&
    typeof v.account === "string" &&
    Array.isArray(v.orders) &&
    v.orders.every(
      (q: unknown) =>
        obj(q) &&
        typeof q.cloid === "string" &&
        (q.side === "buy" || q.side === "sell") &&
        typeof q.level === "number" &&
        typeof q.price === "string" &&
        typeof q.size === "string" &&
        typeof q.filled === "number" &&
        typeof q.closed === "boolean",
    ) &&
    typeof v.inventory === "number" &&
    typeof v.cash === "number" &&
    typeof v.costs === "number" &&
    typeof v.fills === "number" &&
    typeof v.turnover === "number" &&
    typeof v.mid === "number" &&
    typeof v.quotedAt === "number" &&
    obj(s) &&
    typeof s.value === "number" &&
    typeof s.spreadBps === "number" &&
    typeof s.stepBps === "number" &&
    typeof s.levels === "number" &&
    typeof s.skewBps === "number" &&
    typeof s.maxInventory === "number" &&
    typeof s.maxSpreadBps === "number" &&
    typeof s.refreshBps === "number"
  );
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}

export async function main(args = process.argv.slice(2)): Promise<void> {
  const { values: v, positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {
      coin: { type: "string" },
      value: { type: "string" },
      "spread-bps": { type: "string" },
      "step-bps": { type: "string" },
      levels: { type: "string" },
      "skew-bps": { type: "string" },
      "max-inventory": { type: "string" },
      "max-spread-bps": { type: "string" },
      "refresh-bps": { type: "string" },
      inventory: { type: "string" },
      every: { type: "string" },
      minutes: { type: "string" },
      days: { type: "string" },
      interval: { type: "string" },
      "cost-bps": { type: "string" },
      state: { type: "string" },
      out: { type: "string" },
      testnet: { type: "boolean" },
      mainnet: { type: "boolean" },
      execute: { type: "boolean" },
      once: { type: "boolean" },
    },
  });
  const command = positionals[0] ?? "preview";
  if (
    positionals.length > 1 ||
    !["preview", "backtest", "paper", "trade", "status", "cancel"].includes(
      command,
    )
  ) {
    throw new Error("Use preview, backtest, paper, trade, status or cancel.");
  }
  if (v.testnet && v.mainnet)
    throw new Error("Choose either --testnet or --mainnet.");
  if (v.execute && command !== "trade")
    throw new Error("--execute is only used with trade.");
  const file =
    v.state ??
    (command === "paper"
      ? "hyperliquid-maker-paper.json"
      : "hyperliquid-maker-live.json");

  if (command === "status") {
    const state = readState(file);
    const reader = new RestClient(
      { testnet: state.testnet },
      { timeout: 10_000 },
    );
    if (state.mode === "live") {
      for (const q of state.orders.filter((o) => !o.closed)) {
        const response = await reader.getOrderStatus({
          user: state.account,
          oid: q.cloid,
        });
        log({
          clientOrderId: q.cloid,
          ...display(q),
          status:
            response.status === "order" ? response.order.status : "unknownOid",
        });
      }
    }
    const book = await reader.getOrderBook({ coin: state.coin });
    log({
      mode: state.mode,
      coin: state.coin,
      testnet: state.testnet,
      ...summary(state, topOfBook(book).mid),
      openQuotes: state.orders.filter((q) => !q.closed).length,
    });
    return;
  }

  const execute = command === "trade" && v.execute === true;
  if ((execute || command === "cancel") && !v.testnet && !v.mainnet) {
    throw new Error("Specify --testnet or --mainnet.");
  }
  const testnet = v.testnet === true;
  const reader = new RestClient({ testnet }, { timeout: 10_000 });
  const persistent = execute || command === "paper" || command === "cancel";
  const lock = file + ".lock";
  if (persistent) {
    const fd = openSync(lock, "wx", 0o600);
    writeFileSync(fd, String(process.pid) + "\n");
    closeSync(fd);
  }
  try {
    const saved = persistent && existsSync(file) ? readState(file) : undefined;
    if (command === "cancel" && !saved)
      throw new Error("No saved live session to cancel.");
    const expectedMode = command === "paper" ? "paper" : "live";
    if (saved && (saved.mode !== expectedMode || saved.testnet !== testnet)) {
      throw new Error(
        "Saved state belongs to another mode or network. Use a different --state file.",
      );
    }
    const asset = await reader.resolveAsset(
      command === "cancel" && saved
        ? saved.coin
        : v.coin ?? saved?.coin ?? "BTC",
    );
    if (asset.kind !== "perp" && asset.kind !== "hip3") {
      throw new Error("Use a perpetual market or a HIP-3 perpetual market.");
    }
    const coin = asset.canonicalName;
    if (saved && saved.coin !== coin)
      throw new Error("Saved state belongs to " + saved.coin + ".");
    const meta = await reader.getPerpMetadata(dex(coin));
    const market = meta.universe.find((m) => m.name === coin);
    if (command !== "cancel" && (!market || market.isDelisted))
      throw new Error("Market is unavailable: " + coin);
    const base = saved?.settings;
    const s: Settings = {
      value: bounded(v.value, base?.value ?? 20, "value", 10, 1_000_000),
      spreadBps: bounded(
        v["spread-bps"],
        base?.spreadBps ?? 10,
        "spread-bps",
        1,
        2000,
      ),
      stepBps: bounded(v["step-bps"], base?.stepBps ?? 10, "step-bps", 1, 2000),
      levels: bounded(v.levels, base?.levels ?? 2, "levels", 1, 5, true),
      skewBps: bounded(v["skew-bps"], base?.skewBps ?? 10, "skew-bps", 0, 500),
      maxInventory: bounded(
        v["max-inventory"],
        base?.maxInventory ?? 200,
        "max-inventory",
        10,
        10_000_000,
      ),
      maxSpreadBps: bounded(
        v["max-spread-bps"],
        base?.maxSpreadBps ?? 50,
        "max-spread-bps",
        1,
        5000,
      ),
      refreshBps: bounded(
        v["refresh-bps"],
        base?.refreshBps ?? 5,
        "refresh-bps",
        0,
        1000,
      ),
    };
    if (s.spreadBps + (s.levels - 1) * s.stepBps + s.skewBps >= 9000) {
      throw new Error("Combined price offsets are too large.");
    }
    if (
      saved &&
      command !== "cancel" &&
      Object.keys(s).some(
        (k) => s[k as keyof Settings] !== saved.settings[k as keyof Settings],
      )
    ) {
      throw new Error(
        "Saved settings differ. Omit changed options to resume, or use a new --state file.",
      );
    }
    const costBps = bounded(v["cost-bps"], 0, "cost-bps", 0, 100);
    const every = bounded(v.every, 10, "every", 1, 3600);
    const minutes = bounded(v.minutes, 10, "minutes", 0.01, 1440);

    if (command === "preview" || (command === "trade" && !execute)) {
      const book = await reader.getOrderBook({ coin });
      const top = topOfBook(book);
      const inventory = bounded(v.inventory, 0, "inventory", -1e12, 1e12);
      const quotes = makeQuotes(asset, book, inventory, s);
      console.log(
        JSON.stringify(
          {
            coin,
            network: testnet ? "testnet" : "mainnet",
            ...top,
            inventory,
            pausedForSpread: top.spreadBps > s.maxSpreadBps,
            quotes: quotes.map(display),
            sent: false,
          },
          null,
          2,
        ),
      );
      return;
    }

    if (command === "backtest") {
      const intervals = {
        "1m": 60_000,
        "5m": 300_000,
        "15m": 900_000,
        "1h": 3_600_000,
        "4h": 14_400_000,
      } as const;
      const interval = v.interval ?? "15m";
      if (
        interval !== "1m" &&
        interval !== "5m" &&
        interval !== "15m" &&
        interval !== "1h" &&
        interval !== "4h"
      ) {
        throw new Error("--interval must be 1m, 5m, 15m or 1h or 4h.");
      }
      const days = bounded(v.days, 3, "days", 0.01, 180);
      const period = intervals[interval];
      if ((days * 86_400_000) / period > 4900)
        throw new Error(
          "Use a longer interval or fewer days (maximum 4900 candles).",
        );
      const endTime = Date.now();
      const candles = (
        await reader.getCandles({
          coin,
          interval,
          startTime: endTime - days * 86_400_000,
          endTime,
        })
      ).filter((c) => c.T < endTime);
      if (!candles.length) throw new Error("No closed candles returned.");
      const result = {
        coin,
        network: testnet ? "testnet" : "mainnet",
        interval,
        settings: s,
        costBps,
        ...backtest(asset, candles, s, costBps),
      };
      console.log(JSON.stringify(result, null, 2));
      if (v.out) save(v.out, result);
      return;
    }

    let account = "";
    let client = reader;
    if (execute || command === "cancel") {
      const address = process.env.HYPERLIQUID_ACCOUNT_ADDRESS;
      const privateKey = process.env.HYPERLIQUID_API_WALLET_KEY;
      if (!address || !privateKey)
        throw new Error(
          "Set HYPERLIQUID_ACCOUNT_ADDRESS and HYPERLIQUID_API_WALLET_KEY.",
        );
      if (!/^0x[0-9a-fA-F]{40}$/.test(address))
        throw new Error(
          "HYPERLIQUID_ACCOUNT_ADDRESS must be a wallet address.",
        );
      account = address.toLowerCase();
      if (saved && saved.account !== account)
        throw new Error("Saved state belongs to another account.");
      client = new RestClient(
        { testnet, accountAddress: address, privateKey },
        { timeout: 10_000 },
      );
    }
    const state: State = saved ?? {
      ...emptyLedger(),
      mode: expectedMode,
      coin,
      testnet,
      account,
      settings: s,
      mid: 0,
      quotedAt: 0,
      orders: [],
    };
    const live =
      execute || command === "cancel"
        ? new LiveMaker(state, client, asset, file)
        : undefined;
    if (command === "cancel" && live) {
      await live.cancel();
      log({
        event: "cancelled",
        coin,
        ...summary(state, state.mid),
        state: file,
      });
      return;
    }

    const controller = new AbortController();
    const stop = () => controller.abort();
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
    const ws = new WebsocketClient({ testnet });
    let latest: { book: OrderBookResponse; received: number } | undefined;
    ws.on("exception", (event) => console.error("WebSocket error:", event));
    ws.on("message", (event) => {
      if (event.channel === "l2Book" && event.data.coin === coin) {
        latest = { book: event.data, received: Date.now() };
      }
    });
    let failure: unknown;
    try {
      if (live) {
        // Recovery cancels any quotes left by the previous process.
        if (state.orders.length) await live.cancel();
        await live.verify();
        save(file, state);
      } else {
        state.orders = [];
        save(file, state);
      }
      await ws.subscribe({ type: "l2Book", coin });
      const started = Date.now();
      const deadline = started + minutes * 60_000;
      do {
        let book: OrderBookResponse;
        let source = "websocket";
        if (
          latest &&
          Date.now() - latest.received <= Math.max(15_000, every * 2000)
        ) {
          book = latest.book;
        } else {
          book = await reader.getOrderBook({ coin });
          source = "rest";
        }
        if (controller.signal.aborted) break;
        if (live) {
          await live.cycle(book, () => controller.signal.aborted);
        } else {
          const top = topOfBook(book);
          const before = state.fills;
          paperFill(state, state.orders, book, costBps);
          const moved =
            state.mid > 0
              ? (Math.abs(top.mid - state.mid) / state.mid) * 10_000
              : Infinity;
          const ended =
            !state.orders.some((q) => !q.closed) ||
            state.orders.some((q) => q.closed);
          if (
            ended ||
            state.fills !== before ||
            moved >= s.refreshBps ||
            top.spreadBps > s.maxSpreadBps
          ) {
            state.orders = makeQuotes(asset, book, state.inventory, s);
            state.mid = top.mid;
            state.quotedAt = Date.now();
          }
          save(file, state);
          log({
            event: "paper",
            coin,
            source,
            ...summary(state, top.mid),
            quotes: state.orders.filter((q) => !q.closed).map(display),
          });
        }
        if (v.once || Date.now() >= deadline) break;
        await wait(
          Math.min(every * 1000, Math.max(0, deadline - Date.now())),
          controller.signal,
        );
      } while (!controller.signal.aborted && Date.now() < deadline);
    } catch (e) {
      failure = e;
    } finally {
      ws.closeAll();
      process.removeListener("SIGINT", stop);
      process.removeListener("SIGTERM", stop);
      try {
        if (live) await live.cancel();
        else {
          state.orders = [];
          save(file, state);
        }
      } catch (e) {
        failure = new Error(
          (failure ? errorText(failure) + ". " : "") +
            "Shutdown: " +
            errorText(e),
        );
      }
    }
    if (failure) throw failure;
    const finalBook = await reader.getOrderBook({ coin });
    log({
      event: "stopped",
      mode: state.mode,
      coin,
      ...summary(state, topOfBook(finalBook).mid),
      state: file,
    });
  } finally {
    if (persistent && existsSync(lock)) unlinkSync(lock);
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  main().catch((error: unknown) => {
    console.error(errorText(error));
    process.exitCode = 1;
  });
}
