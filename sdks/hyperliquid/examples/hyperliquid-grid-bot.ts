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
  type Candle,
  type OrderState,
  type OrderWireInput,
  type ResolvedAsset,
} from "@siebly/hyperliquid-api";

type Side = "buy" | "sell";
interface GridOrder {
  cloid: string;
  side: Side;
  price: string;
  filled: number;
  closed: boolean;
}
interface Slot {
  side: Side;
  order?: GridOrder;
}
interface Grid {
  levels: string[];
  size: string;
  slots: Slot[];
  inventory: number;
  cash: number;
  fills: number;
  stopped: boolean;
}
interface LiveState extends Grid {
  scope: string;
  coin: string;
  testnet: boolean;
  account: string;
  closed: boolean;
}
interface PaperState {
  scope: string;
  grid: Grid;
  last: number;
}
interface Fill {
  time: number;
  slot: number;
  side: Side;
  price: number;
  size: number;
}

function record(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function finite(v: unknown, name: string): number {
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
function decimal(v: number): string {
  return clean(v.toFixed(10));
}
function at(levels: string[], index: number): number {
  const v = levels[index];
  if (v === undefined) throw new Error("Missing grid level " + index + ".");
  return Number(v);
}
function text(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
function save(file: string, value: unknown): void {
  const temp = file + "." + process.pid + ".tmp";
  writeFileSync(temp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  renameSync(temp, file);
}

// #region levels
export function gridPrice(value: number, asset: ResolvedAsset): string {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error("Grid prices must be positive.");
  }
  const maxDecimals = Math.max(0, 6 - (asset.szDecimals ?? 0));
  const decimals = Math.min(
    maxDecimals,
    Math.max(0, 4 - Math.floor(Math.log10(value))),
  );
  const factor = 10 ** decimals;
  const rounded = Math.round(Number((value * factor).toFixed(6))) / factor;
  if (rounded <= 0) throw new Error("Grid price rounds to zero.");
  return clean(rounded.toFixed(decimals));
}

export function slotPrice(
  grid: Pick<Grid, "levels">,
  index: number,
  side: Side,
): string {
  const value = grid.levels[side === "buy" ? index : index + 1];
  if (value === undefined)
    throw new Error("Missing price for grid slot " + index + ".");
  return value;
}

export function createGrid(
  asset: ResolvedAsset,
  mid: number,
  lower: number,
  upper: number,
  intervals: number,
  spacing: "arithmetic" | "geometric",
  value: number,
  requestedSize?: string,
): Grid {
  if (!(lower > 0 && upper > lower && mid >= lower && mid <= upper)) {
    throw new Error(
      "The current mid price must be inside a positive grid range.",
    );
  }
  const levels: string[] = [];
  for (let i = 0; i <= intervals; i++) {
    const fraction = i / intervals;
    const raw =
      spacing === "geometric"
        ? lower * (upper / lower) ** fraction
        : lower + (upper - lower) * fraction;
    const price = gridPrice(raw, asset);
    if (i > 0 && Number(price) <= at(levels, i - 1)) {
      throw new Error(
        "Grid levels overlap after rounding. Use fewer intervals or a wider range.",
      );
    }
    levels.push(price);
  }
  const digits = asset.szDecimals;
  if (digits === undefined)
    throw new Error("Market size precision is unavailable.");
  let size: string;
  if (requestedSize !== undefined) {
    const n = finite(requestedSize, "--size");
    if (!/^(0|[1-9]\d*)(\.\d+)?$/.test(requestedSize) || n <= 0) {
      throw new Error("--size must be a positive decimal string.");
    }
    size = clean(requestedSize);
    if ((size.split(".")[1] ?? "").length > digits) {
      throw new Error(
        asset.canonicalName + " allows " + digits + " decimal places for size.",
      );
    }
  } else {
    const factor = 10 ** digits;
    size = decimal(
      Math.ceil(Number(((value / at(levels, 0)) * factor).toFixed(6))) / factor,
    );
  }
  for (const level of levels) {
    if (Number(level) * Number(size) < 10) {
      throw new Error(
        "Each grid order must be worth at least 10 USDC or the market quote currency. Increase the size.",
      );
    }
  }
  const slots: Slot[] = [];
  for (let i = 0; i < intervals; i++) {
    const midpoint = (at(levels, i) + at(levels, i + 1)) / 2;
    slots.push({ side: mid >= midpoint ? "buy" : "sell" });
  }
  return {
    levels,
    size,
    slots,
    inventory: 0,
    cash: 0,
    fills: 0,
    stopped: false,
  };
}

function outside(grid: Grid, price: number): boolean {
  return (
    price < at(grid.levels, 0) ||
    price > at(grid.levels, grid.levels.length - 1)
  );
}
function apply(
  grid: Grid,
  side: Side,
  price: number,
  quantity: number,
  costBps = 0,
): void {
  const signed = side === "buy" ? quantity : -quantity;
  grid.inventory = Number((grid.inventory + signed).toFixed(10));
  grid.cash -= signed * price;
  grid.cash -= (price * quantity * costBps) / 10_000;
}
// #endregion

// #region simulation
export function advanceGrid(
  grid: Grid,
  from: number,
  to: number,
  time: number,
  costBps: number,
  history?: Fill[],
): void {
  if (grid.stopped || from === to) return;
  const side: Side = to < from ? "buy" : "sell";
  const candidates = grid.slots
    .map((slot, index) => ({
      index,
      side: slot.side,
      price: Number(slotPrice(grid, index, slot.side)),
    }))
    .filter(
      (o) =>
        o.side === side &&
        (side === "buy"
          ? o.price <= from && o.price >= to
          : o.price >= from && o.price <= to),
    )
    .sort((a, b) => (side === "buy" ? b.price - a.price : a.price - b.price));
  for (const candidate of candidates) {
    const slot = grid.slots[candidate.index];
    if (!slot) continue;
    const size = Number(grid.size);
    apply(grid, side, candidate.price, size, costBps);
    grid.fills++;
    history?.push({
      time,
      slot: candidate.index,
      side,
      price: candidate.price,
      size,
    });
    slot.side = side === "buy" ? "sell" : "buy";
  }
  if (outside(grid, to)) grid.stopped = true;
}

export function backtestGrid(
  asset: ResolvedAsset,
  candles: Candle[],
  options: {
    range: number;
    lower?: number;
    upper?: number;
    intervals: number;
    spacing: "arithmetic" | "geometric";
    value: number;
    size?: string;
    capital: number;
    costBps: number;
    maxValue: number;
  },
) {
  const first = candles[0];
  const last = candles[candles.length - 1];
  if (!first || !last) throw new Error("No closed candles to backtest.");
  const start = Number(first.o);
  const grid = createGrid(
    asset,
    start,
    options.lower ?? start * (1 - options.range / 100),
    options.upper ?? start * (1 + options.range / 100),
    options.intervals,
    options.spacing,
    options.value,
    options.size,
  );
  checkExposure(grid, options.maxValue);
  const fills: Fill[] = [];
  let previous = start;
  let peak = options.capital;
  let maxDrawdown = 0;
  let processed = 0;
  for (const candle of candles) {
    const open = Number(candle.o);
    const high = Number(candle.h);
    const low = Number(candle.l);
    const close = Number(candle.c);
    const route =
      close >= open ? [open, low, high, close] : [open, high, low, close];
    for (const price of route) {
      advanceGrid(grid, previous, price, candle.T, options.costBps, fills);
      previous = price;
      const equity = options.capital + grid.cash + grid.inventory * price;
      peak = Math.max(peak, equity);
      maxDrawdown = Math.max(maxDrawdown, ((peak - equity) / peak) * 100);
      if (grid.stopped) break;
    }
    processed++;
    if (grid.stopped) break;
  }
  const endPrice = grid.stopped ? previous : Number(last.c);
  const result = grid.cash + grid.inventory * endPrice;
  return {
    start: new Date(first.t).toISOString(),
    end: new Date(last.T).toISOString(),
    candles: processed,
    lower: grid.levels[0],
    upper: grid.levels[grid.levels.length - 1],
    size: grid.size,
    fills,
    inventory: grid.inventory,
    valuationPrice: endPrice,
    resultAfterTradingCosts: result,
    maxDrawdownPercent: maxDrawdown,
    stoppedOutsideRange: grid.stopped,
  };
}
// #endregion

function checkExposure(grid: Grid, maxValue: number): void {
  const exposure =
    Number(grid.size) *
    grid.slots.length *
    at(grid.levels, grid.levels.length - 1);
  if (exposure > maxValue) {
    throw new Error(
      "Maximum grid exposure " +
        exposure.toFixed(2) +
        " exceeds --max-value " +
        maxValue +
        ".",
    );
  }
}
function dexOf(coin: string): { dex?: string } {
  return coin.includes(":") ? { dex: coin.split(":")[0] } : {};
}
async function midPrice(client: RestClient, coin: string): Promise<number> {
  const mids = await client.getAllMids(dexOf(coin));
  const mid = finite(mids[coin], "Mid price for " + coin);
  if (mid <= 0) throw new Error("No positive mid price for " + coin + ".");
  return mid;
}
async function positionOf(client: RestClient, coin: string): Promise<number> {
  const account = await client.getPerpAccountSummary(dexOf(coin));
  const position = account.assetPositions.find((p) => p.position.coin === coin);
  return position ? finite(position.position.szi, "Position size") : 0;
}
function terminal(status: OrderState): boolean {
  return status !== "open" && status !== "triggered";
}

// #region live
export class LiveGrid {
  constructor(
    readonly state: LiveState,
    readonly client: RestClient,
    readonly asset: ResolvedAsset,
    readonly file: string,
  ) {}

  save(): void {
    save(this.file, this.state);
  }

  async refresh(): Promise<void> {
    for (const [index, slot] of this.state.slots.entries()) {
      const order = slot.order;
      if (!order || order.closed) continue;
      const response = await this.client.getOrderStatus({ oid: order.cloid });
      if (response.status === "unknownOid") {
        throw new Error(
          "Order " +
            order.cloid +
            " is unknown. Check the saved state and the exchange before restarting.",
        );
      }
      const details = response.order;
      const original = finite(details.order.origSz, "Original size");
      const remaining = finite(details.order.sz, "Remaining size");
      const filled =
        details.status === "filled"
          ? original
          : Number((original - remaining).toFixed(10));
      const delta = Number((filled - order.filled).toFixed(10));
      if (delta < -1e-10)
        throw new Error("Order fill quantity decreased unexpectedly.");
      if (delta > 0) {
        apply(this.state, order.side, Number(order.price), delta);
        order.filled = filled;
        this.state.fills++;
        console.log(
          JSON.stringify({
            event: "fill",
            slot: index,
            side: order.side,
            price: order.price,
            quantity: delta,
            clientOrderId: order.cloid,
          }),
        );
      }
      if (terminal(details.status)) {
        order.closed = true;
        if (details.status === "filled") {
          slot.side = order.side === "buy" ? "sell" : "buy";
        } else if (details.status !== "badAloPxRejected") {
          this.save();
          throw new Error(
            "Grid order ended with status " + details.status + ".",
          );
        }
      }
      this.save();
    }
  }

  async verifyAccount(): Promise<void> {
    const actual = await positionOf(this.client, this.state.coin);
    if (
      Math.abs(actual - this.state.inventory) >
      10 ** -(this.asset.szDecimals ?? 0) / 2
    ) {
      throw new Error(
        "Account position " +
          actual +
          " differs from grid inventory " +
          this.state.inventory +
          ".",
      );
    }
    const owned = new Set(
      this.state.slots.flatMap((s) => (s.order ? [s.order.cloid] : [])),
    );
    const open = await this.client.getFrontendOpenOrders(
      dexOf(this.state.coin),
    );
    for (const order of open) {
      if (
        order.coin === this.state.coin &&
        (!order.cloid || !owned.has(order.cloid))
      ) {
        throw new Error(
          "Another open order exists for " +
            this.state.coin +
            ": " +
            order.oid +
            ".",
        );
      }
    }
  }

  async cycle(): Promise<boolean> {
    await this.refresh();
    await this.verifyAccount();
    const mid = await midPrice(this.client, this.state.coin);
    if (outside(this.state, mid)) {
      console.log("Mid price " + mid + " is outside the grid. Stopping.");
      return false;
    }
    const orders: OrderWireInput[] = [];
    for (const [index, slot] of this.state.slots.entries()) {
      if (slot.order && !slot.order.closed) continue;
      const price = slotPrice(this.state, index, slot.side);
      const crosses =
        slot.side === "buy" ? Number(price) >= mid : Number(price) <= mid;
      if (crosses) {
        console.log(
          JSON.stringify({
            event: "waiting",
            slot: index,
            side: slot.side,
            price,
            mid,
          }),
        );
        continue;
      }
      const cloid = "0x" + randomBytes(16).toString("hex");
      slot.order = { cloid, side: slot.side, price, filled: 0, closed: false };
      orders.push({
        a: this.asset.assetId,
        b: slot.side === "buy",
        p: price,
        s: this.state.size,
        r: false,
        t: { limit: { tif: "Alo" } },
        c: cloid,
      });
    }
    if (orders.length > 0) {
      // Persist every client ID before sending the batch.
      this.save();
      const response = await this.client.submitOrder({
        grouping: "na",
        orders,
      });
      if (response.status !== "ok") {
        throw new Error("Hyperliquid rejected the grid: " + response.response);
      }
      const statuses = response.response.data?.statuses;
      if (!statuses || statuses.length !== orders.length) {
        throw new Error(
          "Incomplete submission response. Check saved client order IDs.",
        );
      }
      for (const [i, status] of statuses.entries()) {
        const order = orders[i];
        console.log(
          JSON.stringify({
            event: "submitted",
            clientOrderId: order?.c,
            status,
          }),
        );
        if ("error" in status) {
          await this.refresh();
          const rejected = this.state.slots.find(
            (s) => s.order?.cloid === order?.c,
          )?.order;
          if (!rejected?.closed) {
            throw new Error("Order rejected: " + status.error);
          }
        }
      }
    }
    console.log(
      JSON.stringify({
        event: "grid",
        coin: this.state.coin,
        mid,
        inventory: this.state.inventory,
        fills: this.state.fills,
        openOrders: this.state.slots.filter((s) => s.order && !s.order.closed)
          .length,
      }),
    );
    return true;
  }

  async cancel(): Promise<void> {
    const active = this.state.slots.flatMap((s) =>
      s.order && !s.order.closed ? [s.order] : [],
    );
    let cancellationError: unknown;
    if (active.length > 0) {
      try {
        const response = await this.client.cancelOrdersByClientOrderId({
          cancels: active.map((order) => ({
            asset: this.asset.assetId,
            cloid: order.cloid,
          })),
        });
        if (response.status !== "ok") {
          cancellationError = new Error(response.response);
        } else {
          for (const status of response.response.data?.statuses ?? []) {
            if (status !== "success")
              console.error("Cancellation response:", status.error);
          }
        }
      } catch (error) {
        cancellationError = error;
      }
    }
    // A fill can race with cancellation. Read each order again and retain late fills.
    const unresolved: string[] = [];
    for (const [index, slot] of this.state.slots.entries()) {
      const order = slot.order;
      if (!order) continue;
      const response = await this.client.getOrderStatus({ oid: order.cloid });
      if (response.status === "unknownOid") {
        unresolved.push(order.cloid);
        continue;
      }
      const details = response.order;
      const original = finite(details.order.origSz, "Original size");
      const filled =
        details.status === "filled"
          ? original
          : Number(
              (original - finite(details.order.sz, "Remaining size")).toFixed(
                10,
              ),
            );
      const delta = Number((filled - order.filled).toFixed(10));
      if (delta > 0) {
        apply(this.state, order.side, Number(order.price), delta);
        order.filled = filled;
        this.state.fills++;
        console.log(
          JSON.stringify({
            event: "final fill",
            slot: index,
            side: order.side,
            quantity: delta,
          }),
        );
      }
      if (terminal(details.status)) order.closed = true;
      else unresolved.push(order.cloid);
      this.save();
    }
    if (unresolved.length > 0) {
      throw new Error(
        "Some grid orders remain unresolved: " +
          unresolved.join(", ") +
          (cancellationError ? ". " + text(cancellationError) : ""),
      );
    }
    this.state.closed = true;
    this.save();
    console.log(
      JSON.stringify({
        event: "closed",
        coin: this.state.coin,
        remainingInventory: this.state.inventory,
        state: this.file,
      }),
    );
  }
}
// #endregion

function validGrid(v: unknown): v is Grid {
  if (
    !record(v) ||
    !Array.isArray(v.levels) ||
    v.levels.length < 3 ||
    !Array.isArray(v.slots)
  )
    return false;
  const levels = v.levels;
  return (
    levels.every(
      (p, i) =>
        typeof p === "string" &&
        Number(p) > 0 &&
        (i === 0 || Number(p) > Number(levels[i - 1])),
    ) &&
    typeof v.size === "string" &&
    Number(v.size) > 0 &&
    typeof v.inventory === "number" &&
    Number.isFinite(v.inventory) &&
    typeof v.cash === "number" &&
    Number.isFinite(v.cash) &&
    typeof v.fills === "number" &&
    typeof v.stopped === "boolean" &&
    v.slots.length === levels.length - 1 &&
    v.slots.every((s) => {
      if (!record(s) || (s.side !== "buy" && s.side !== "sell")) return false;
      if (s.order === undefined) return true;
      const o = s.order;
      return (
        record(o) &&
        typeof o.cloid === "string" &&
        /^0x[0-9a-f]{32}$/.test(o.cloid) &&
        (o.side === "buy" || o.side === "sell") &&
        typeof o.price === "string" &&
        Number(o.price) > 0 &&
        typeof o.filled === "number" &&
        typeof o.closed === "boolean"
      );
    })
  );
}
function readJson(file: string): unknown {
  return JSON.parse(readFileSync(file, "utf8")) as unknown;
}
function readLive(file: string): LiveState {
  const v = readJson(file);
  if (
    !validGrid(v) ||
    !("scope" in v) ||
    !("coin" in v) ||
    !("testnet" in v) ||
    !("account" in v) ||
    !("closed" in v) ||
    typeof v.scope !== "string" ||
    typeof v.coin !== "string" ||
    typeof v.testnet !== "boolean" ||
    typeof v.account !== "string" ||
    typeof v.closed !== "boolean"
  ) {
    throw new Error("Invalid live grid state file: " + file);
  }
  return Object.assign(v, {
    scope: v.scope,
    coin: v.coin,
    testnet: v.testnet,
    account: v.account,
    closed: v.closed,
  });
}
function printGrid(grid: Grid): void {
  console.table(
    grid.slots.map((slot, index) => ({
      slot: index,
      side: slot.side,
      price: slotPrice(grid, index, slot.side),
      size: grid.size,
      value: (
        Number(slotPrice(grid, index, slot.side)) * Number(grid.size)
      ).toFixed(2),
    })),
  );
}

export async function main(args = process.argv.slice(2)): Promise<void> {
  const { values: v, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      coin: { type: "string", default: "BTC" },
      range: { type: "string", default: "5" },
      lower: { type: "string" },
      upper: { type: "string" },
      intervals: { type: "string", default: "6" },
      spacing: { type: "string", default: "arithmetic" },
      value: { type: "string", default: "20" },
      size: { type: "string" },
      "max-value": { type: "string", default: "500" },
      capital: { type: "string", default: "1000" },
      "cost-bps": { type: "string", default: "1.5" },
      days: { type: "string", default: "7" },
      interval: { type: "string", default: "1h" },
      poll: { type: "string", default: "30" },
      minutes: { type: "string", default: "60" },
      cycles: { type: "string" },
      state: { type: "string" },
      out: { type: "string" },
      testnet: { type: "boolean", default: false },
      mainnet: { type: "boolean", default: false },
      execute: { type: "boolean", default: false },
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
  const testnet = v.testnet ?? false;
  function num(
    name: string,
    raw: string | undefined,
    min: number,
    max: number,
    integer = false,
  ): number {
    const n = finite(raw, "--" + name);
    if (n < min || n > max || (integer && !Number.isInteger(n))) {
      throw new Error(
        "--" +
          name +
          " must be between " +
          min +
          " and " +
          max +
          (integer ? " and an integer." : "."),
      );
    }
    return n;
  }
  if (command === "status") {
    console.log(
      JSON.stringify(
        readJson(v.state ?? "hyperliquid-grid-live.json"),
        null,
        2,
      ),
    );
    return;
  }
  const range = num("range", v.range, 0.1, 50);
  const intervals = num("intervals", v.intervals, 2, 12, true);
  const value = num("value", v.value, 10, 1_000_000);
  const maxValue = num("max-value", v["max-value"], 10, 10_000_000);
  const capital = num("capital", v.capital, 1, 100_000_000);
  const costBps = num("cost-bps", v["cost-bps"], 0, 1000);
  const poll = num("poll", v.poll, 5, 3600);
  const minutes = num("minutes", v.minutes, 0.1, 10080);
  const cycles =
    v.cycles === undefined
      ? Infinity
      : num("cycles", v.cycles, 1, 1_000_000, true);
  if (v.spacing !== "arithmetic" && v.spacing !== "geometric") {
    throw new Error("--spacing must be arithmetic or geometric.");
  }
  const spacing = v.spacing;
  if ((v.lower === undefined) !== (v.upper === undefined)) {
    throw new Error("Set both --lower and --upper, or use --range.");
  }
  const lower =
    v.lower === undefined ? undefined : num("lower", v.lower, 0.00000001, 1e12);
  const upper =
    v.upper === undefined ? undefined : num("upper", v.upper, 0.00000001, 1e12);
  const execute = command === "trade" && v.execute === true;
  if (v.execute && command !== "trade" && command !== "cancel") {
    throw new Error("--execute is only valid with trade or cancel.");
  }
  if ((execute || command === "cancel") && !v.testnet && !v.mainnet) {
    throw new Error(
      "Select --testnet or --mainnet explicitly before sending signed actions.",
    );
  }
  if (command === "cancel" && !v.execute) {
    throw new Error("Add --execute to cancel the saved grid orders.");
  }

  const reader = new RestClient({ testnet }, { timeout: 10_000 });
  const file =
    v.state ??
    (command === "paper"
      ? "hyperliquid-grid-paper.json"
      : "hyperliquid-grid-live.json");
  let savedLive: LiveState | undefined;
  if (command === "cancel" || (execute && existsSync(file)))
    savedLive = readLive(file);
  const asset = await reader.resolveAsset(
    savedLive && command === "cancel" ? savedLive.coin : v.coin ?? "BTC",
  );
  if (asset.kind !== "perp" && asset.kind !== "hip3") {
    throw new Error(
      "This grid bot supports perpetual and HIP-3 perpetual markets.",
    );
  }
  const coin = asset.canonicalName;
  const meta = await reader.getPerpMetadata(dexOf(coin));
  const market = meta.universe.find((m) => m.name === coin);
  if (!market || market.isDelisted)
    throw new Error("Market is unavailable: " + coin);
  const mid = await midPrice(reader, coin);
  const fresh = () => {
    const grid = createGrid(
      asset,
      mid,
      lower ?? mid * (1 - range / 100),
      upper ?? mid * (1 + range / 100),
      intervals,
      spacing,
      value,
      v.size,
    );
    checkExposure(grid, maxValue);
    return grid;
  };

  if (command === "preview" || (command === "trade" && !execute)) {
    const grid = fresh();
    console.log(
      JSON.stringify({
        coin,
        network: testnet ? "testnet" : "mainnet",
        mid,
        spacing,
        sent: false,
      }),
    );
    printGrid(grid);
    console.log("No orders sent.");
    return;
  }

  if (command === "backtest") {
    const days = num("days", v.days, 1, 180, true);
    const periods = {
      "15m": 900_000,
      "1h": 3_600_000,
      "4h": 14_400_000,
      "1d": 86_400_000,
    } as const;
    const interval = v.interval ?? "1h";
    if (
      interval !== "15m" &&
      interval !== "1h" &&
      interval !== "4h" &&
      interval !== "1d"
    ) {
      throw new Error("--interval must be 15m, 1h, 4h or 1d.");
    }
    const period = periods[interval];
    if ((days * 86_400_000) / period > 4900) {
      throw new Error(
        "Request fewer days or use a longer interval (maximum 4900 candles).",
      );
    }
    const now = Date.now();
    const rows = await reader.getCandles({
      coin,
      interval,
      startTime: now - days * 86_400_000,
      endTime: now,
    });
    const candles = [
      ...new Map(rows.filter((c) => c.T < now).map((c) => [c.t, c])).values(),
    ].sort((a, b) => a.t - b.t);
    for (const [i, candle] of candles.entries()) {
      const o = finite(candle.o, "Open"),
        h = finite(candle.h, "High");
      const l = finite(candle.l, "Low"),
        c = finite(candle.c, "Close");
      if (l <= 0 || h < Math.max(o, c) || l > Math.min(o, c))
        throw new Error("Invalid candle.");
      const previous = candles[i - 1];
      if (previous && candle.t - previous.t !== period)
        throw new Error("Candle history contains a gap.");
    }
    const result = backtestGrid(asset, candles, {
      range,
      lower,
      upper,
      intervals,
      spacing,
      value,
      size: v.size,
      capital,
      costBps,
      maxValue,
    });
    if (v.out) save(v.out, result);
    const { fills, ...summary } = result;
    console.log(
      JSON.stringify({ coin, ...summary, fills: fills.length }, null, 2),
    );
    return;
  }

  const lock = file + ".lock";
  const fd = openSync(lock, "wx", 0o600);
  writeFileSync(fd, String(process.pid));
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  let live: LiveGrid | undefined;

  try {
    const settings = {
      coin,
      testnet,
      range,
      lower: lower ?? null,
      upper: upper ?? null,
      intervals,
      spacing,
      value,
      size: v.size ?? null,
      maxValue,
    };
    if (command === "paper") {
      const scope = JSON.stringify({ ...settings, costBps });
      let state: PaperState;
      if (existsSync(file)) {
        const data = readJson(file);
        if (
          !record(data) ||
          data.scope !== scope ||
          !validGrid(data.grid) ||
          typeof data.last !== "number"
        ) {
          throw new Error(
            "Paper state belongs to different settings or is invalid. Use another --state path.",
          );
        }
        state = { scope, grid: data.grid, last: data.last };
      } else {
        state = { scope, grid: fresh(), last: mid };
        save(file, state);
        printGrid(state.grid);
      }
      const deadline = Date.now() + minutes * 60_000;
      for (
        let cycle = 0;
        cycle < cycles && !controller.signal.aborted && Date.now() < deadline;
        cycle++
      ) {
        const price = cycle === 0 ? mid : await midPrice(reader, coin);
        const fills: Fill[] = [];
        advanceGrid(state.grid, state.last, price, Date.now(), costBps, fills);
        state.last = price;
        save(file, state);
        for (const fill of fills)
          console.log(JSON.stringify({ event: "paper fill", ...fill }));
        console.log(
          JSON.stringify({
            event: "paper",
            coin,
            mid: price,
            inventory: state.grid.inventory,
            fills: state.grid.fills,
            resultAfterTradingCosts:
              state.grid.cash + state.grid.inventory * price,
          }),
        );
        if (state.grid.stopped) {
          console.log(
            "Paper grid stopped outside its range. Use another --state path for a new grid.",
          );
          break;
        }
        if (cycle + 1 < cycles)
          await wait(
            Math.min(poll * 1000, Math.max(0, deadline - Date.now())),
            controller.signal,
          );
      }
      return;
    }

    const account = process.env.HYPERLIQUID_ACCOUNT_ADDRESS;
    const privateKey = process.env.HYPERLIQUID_API_WALLET_KEY;
    if (!account || !privateKey) {
      throw new Error(
        "Set HYPERLIQUID_ACCOUNT_ADDRESS and HYPERLIQUID_API_WALLET_KEY.",
      );
    }
    const client = new RestClient(
      { testnet, accountAddress: account, privateKey },
      { timeout: 10_000 },
    );
    const scope = JSON.stringify({
      ...settings,
      account: account.toLowerCase(),
    });
    if (command === "cancel") {
      if (!savedLive) throw new Error("No saved grid to cancel.");
      if (
        savedLive.testnet !== testnet ||
        savedLive.account.toLowerCase() !== account.toLowerCase()
      ) {
        throw new Error("Saved grid belongs to another network or account.");
      }
      await new LiveGrid(savedLive, client, asset, file).cancel();
      return;
    }

    let state: LiveState;
    if (savedLive) {
      if (savedLive.scope !== scope)
        throw new Error(
          "Saved grid uses different settings. Use another --state path.",
        );
      if (savedLive.closed)
        throw new Error(
          "This grid is closed. Use another --state path to start a new grid.",
        );
      state = savedLive;
    } else {
      if ((await positionOf(client, coin)) !== 0) {
        throw new Error(
          "Start with no existing position in " +
            coin +
            ". Use a separate account or subaccount.",
        );
      }
      const open = await client.getFrontendOpenOrders(dexOf(coin));
      if (open.some((o) => o.coin === coin))
        throw new Error("Existing open orders found for " + coin + ".");
      state = { ...fresh(), scope, coin, testnet, account, closed: false };
      save(file, state);
    }
    live = new LiveGrid(state, client, asset, file);
    const deadline = Date.now() + minutes * 60_000;
    for (
      let cycle = 0;
      cycle < cycles && !controller.signal.aborted && Date.now() < deadline;
      cycle++
    ) {
      if (!(await live.cycle())) break;
      if (cycle + 1 < cycles) {
        await wait(
          Math.min(poll * 1000, Math.max(0, deadline - Date.now())),
          controller.signal,
        );
      }
    }
  } catch (error) {
    process.exitCode = 1;
    console.error(text(error));
  } finally {
    try {
      if (live && !live.state.closed) {
        try {
          await live.cancel();
        } catch (error) {
          process.exitCode = 1;
          console.error("Grid cancellation incomplete:", text(error));
        }
      }
    } finally {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
      closeSync(fd);
      unlinkSync(lock);
    }
  }
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted || ms <= 0) {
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

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  main().catch((error: unknown) => {
    console.error(text(error));
    process.exitCode = 1;
  });
}
