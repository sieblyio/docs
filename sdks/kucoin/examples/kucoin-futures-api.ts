import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { FuturesClient } from "kucoin-api";
import type {
  APISuccessResponse,
  FuturesHistoricFundingRate,
  FuturesOrder,
  FuturesSymbolInfo,
  Order,
  SLTPOrder,
} from "kucoin-api";

const usage =
  "Usage: node dist/kucoin-futures-api.js <contracts|details|funding|order|batch|cancel|close|account|orders|fills|status|risk|account-funding|watch|serve> [options]";

type Value = string | number | boolean | null;
type Row = Record<string, Value>;

function data<T>(response: APISuccessResponse<T>): T {
  if (
    response.code !== "200000" ||
    response.data === null ||
    response.data === undefined
  ) {
    throw new Error(
      `KuCoin returned an unsuccessful or empty response (${response.code}).`,
    );
  }
  return response.data;
}

function choice<T extends string>(
  value: string,
  allowed: readonly T[],
  name: string,
): T {
  const found = allowed.find((item) => item === value);
  if (found === undefined)
    throw new Error(`${name} must be one of: ${allowed.join(", ")}.`);
  return found;
}

function positive(value: string | number, name: string): number {
  const n = Number(value);
  if (String(value).trim() === "" || !Number.isFinite(n) || n <= 0) {
    throw new Error(`${name} must be a positive number.`);
  }
  return n;
}

function integer(value: string, name: string, max: number, min = 1): number {
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < min || n > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}.`);
  }
  return n;
}

function finite(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function iso(value: number | null | undefined): string | null {
  return value && Number.isFinite(value) ? new Date(value).toISOString() : null;
}

// Exact decimal arithmetic for contract sizes and price increments.
interface Decimal {
  n: bigint;
  d: bigint;
}

function decimal(value: string | number): Decimal {
  const text = String(value).trim();
  const match = /^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(text);
  if (!match) throw new Error(`Invalid decimal value: ${text}`);
  const fraction = match[2] ?? "";
  let n = BigInt(match[1] + fraction);
  const exponent = Number(match[3] ?? 0) - fraction.length;
  if (Math.abs(exponent) > 100)
    throw new Error(`Decimal value is out of range: ${text}`);
  let d = 1n;
  if (exponent >= 0) n *= 10n ** BigInt(exponent);
  else d = 10n ** BigInt(-exponent);
  return { n, d };
}

function positiveDecimal(value: string | number, name: string): Decimal {
  const result = decimal(value);
  if (result.n <= 0n) throw new Error(`${name} must be greater than zero.`);
  return result;
}

const multiply = (a: Decimal, b: Decimal): Decimal => ({
  n: a.n * b.n,
  d: a.d * b.d,
});
const divide = (a: Decimal, b: Decimal): Decimal => ({
  n: a.n * b.d,
  d: a.d * b.n,
});

function roundTo(
  value: Decimal,
  step: Decimal,
  direction: "down" | "up",
): string {
  const ratio = divide(value, step);
  let count = ratio.n / ratio.d;
  if (direction === "up" && ratio.n % ratio.d !== 0n) count += 1n;
  const scaled = (count * step.n * 10n ** 24n) / step.d;
  const whole = scaled / 10n ** 24n;
  const fraction = (scaled % 10n ** 24n)
    .toString()
    .padStart(24, "0")
    .replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : String(whole);
}

function symbolOf(value: string): string {
  const normalised = value.trim().toUpperCase();
  if (!/^[A-Z0-9]+$/.test(normalised))
    throw new Error(`Invalid KuCoin futures symbol: ${value}`);
  return normalised;
}

function baseOf(value: string): string {
  const base = value.toUpperCase();
  return base === "BTC" ? "XBT" : base;
}

function clientIdOf(value: string): string {
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(value)) {
    throw new Error(
      "Client order ID must contain 1 to 40 letters, digits, underscores or hyphens.",
    );
  }
  return value;
}

const { values: o, positionals } = parseArgs({
  allowPositionals: true,
  strict: true,
  options: {
    help: { type: "boolean", short: "h" },
    symbol: { type: "string" },
    symbols: { type: "string" },
    base: { type: "string" },
    settle: { type: "string" },
    kind: { type: "string" },
    type: { type: "string" },
    side: { type: "string" },
    sort: { type: "string" },
    limit: { type: "string" },
    days: { type: "string" },
    count: { type: "string" },
    interval: { type: "string" },
    port: { type: "string" },
    format: { type: "string" },
    out: { type: "string" },
    input: { type: "string" },
    price: { type: "string" },
    contracts: { type: "string" },
    quantity: { type: "string" },
    value: { type: "string" },
    leverage: { type: "string" },
    margin: { type: "string" },
    tif: { type: "string" },
    "position-side": { type: "string" },
    "client-id": { type: "string" },
    "take-profit": { type: "string" },
    "stop-loss": { type: "string" },
    stop: { type: "string" },
    "stop-price": { type: "string" },
    status: { type: "string" },
    "post-only": { type: "boolean" },
    "reduce-only": { type: "boolean" },
    validate: { type: "boolean" },
    execute: { type: "boolean" },
  },
});

const publicClient = new FuturesClient(
  { apiRegion: "global" },
  { timeout: 10000 },
);
let privateClient: FuturesClient | undefined;

function authenticated(): FuturesClient {
  if (privateClient) return privateClient;
  const required = (name: string): string => {
    const value = process.env[name];
    if (!value) throw new Error(`Set ${name} in your server environment.`);
    return value;
  };
  privateClient = new FuturesClient(
    {
      apiRegion: "global",
      apiKey: required("KUCOIN_API_KEY"),
      apiSecret: required("KUCOIN_API_SECRET"),
      apiPassphrase: required("KUCOIN_API_PASSPHRASE"),
    },
    { timeout: 10000 },
  );
  return privateClient;
}

const symbol = symbolOf(o.symbol ?? "XBTUSDTM");

function contractRow(c: FuturesSymbolInfo): Row {
  const mark = finite(c.markPrice);
  const index = finite(c.indexPrice);
  const interval =
    finite(c.currentFundingRateGranularity) ?? finite(c.fundingRateGranularity);
  const openInterest = finite(c.openInterest);
  const multiplier = Math.abs(c.multiplier);
  let openInterestValue: number | null = null;
  if (openInterest !== null && mark !== null) {
    openInterestValue = c.isInverse
      ? openInterest * multiplier
      : openInterest * multiplier * mark;
  }
  return {
    symbol: c.symbol,
    base: c.baseCurrency,
    quote: c.quoteCurrency,
    settle: c.settleCurrency,
    contractType: c.type === "FFWCSX" ? "perpetual" : "delivery",
    style: c.isInverse ? "inverse" : "linear",
    multiplier: c.multiplier,
    tickSize: c.tickSize,
    lotSize: c.lotSize,
    maxLeverage: c.maxLeverage,
    markPrice: mark,
    indexPrice: index,
    lastPrice: finite(c.lastTradePrice),
    basisPercent:
      mark !== null && index ? ((mark - index) / index) * 100 : null,
    fundingRate: finite(c.fundingFeeRate),
    fundingIntervalHours: interval ? interval / 3600000 : null,
    openInterest,
    openInterestValue,
    expiry: iso(c.expireDate),
    status: c.status,
  };
}

async function contracts(): Promise<Row[]> {
  const all = data(await publicClient.getSymbols());
  const filter = o.kind
    ? choice(o.kind, ["perpetual", "delivery", "linear", "inverse"], "--kind")
    : undefined;
  const sort = choice(
    o.sort ?? "open-interest",
    ["open-interest", "symbol", "basis", "funding", "expiry"],
    "--sort",
  );
  const base = o.base;
  const settle = o.settle;
  let rows = all
    .filter((c) => !base || c.baseCurrency.toUpperCase() === baseOf(base))
    .filter((c) => !settle || c.settleCurrency.toUpperCase() === baseOf(settle))
    .map(contractRow);
  if (filter === "perpetual" || filter === "delivery")
    rows = rows.filter((r) => r.contractType === filter);
  if (filter === "linear" || filter === "inverse")
    rows = rows.filter((r) => r.style === filter);

  const score = (r: Row): number => {
    if (sort === "expiry")
      return r.expiry ? Date.parse(String(r.expiry)) : Infinity;
    const key =
      sort === "basis"
        ? "basisPercent"
        : sort === "funding"
          ? "fundingRate"
          : "openInterestValue";
    const v = r[key];
    return typeof v === "number"
      ? sort === "open-interest"
        ? -v
        : -Math.abs(v)
      : Infinity;
  };
  rows.sort((a, b) => {
    if (sort !== "symbol") {
      const x = score(a);
      const y = score(b);
      if (x !== y) return x < y ? -1 : 1;
    }
    return String(a.symbol).localeCompare(String(b.symbol));
  });
  return rows.slice(0, integer(o.limit ?? "20", "--limit", 5000));
}

async function getContract(id = symbol): Promise<FuturesSymbolInfo> {
  return data(await publicClient.getSymbol({ symbol: symbolOf(id) }));
}

function executionEstimate(
  c: FuturesSymbolInfo,
  levels: [number, number][],
  count: number,
) {
  let remaining = count;
  let filled = 0;
  let base = 0;
  let notional = 0;
  const multiplier = Math.abs(c.multiplier);
  for (const [price, available] of levels) {
    if (remaining <= 0) break;
    if (!(price > 0) || !(available > 0)) continue;
    const take = Math.min(remaining, available);
    filled += take;
    remaining -= take;
    if (c.isInverse) {
      notional += take * multiplier;
      base += (take * multiplier) / price;
    } else {
      base += take * multiplier;
      notional += take * multiplier * price;
    }
  }
  const averagePrice = filled > 0 ? notional / base : null;
  const best = levels[0]?.[0] ?? null;
  return {
    requestedContracts: count,
    availableContracts: filled,
    complete: remaining === 0,
    averagePrice,
    notional: filled > 0 ? notional : null,
    priceDifferencePercent:
      averagePrice !== null && best
        ? ((averagePrice - best) / best) * 100
        : null,
  };
}

async function details(id = symbol, estimate?: string) {
  const c = await getContract(id);
  const book = data(
    await publicClient.getPartOrderBookLevel2Depth100({ symbol: c.symbol }),
  );
  const funding =
    c.type === "FFWCSX"
      ? data(await publicClient.getFundingRate({ symbol: c.symbol }))
      : null;
  const bid = book.bids[0]?.[0] ?? null;
  const ask = book.asks[0]?.[0] ?? null;
  const count =
    estimate === undefined
      ? undefined
      : integer(estimate, "--contracts", 100000000);
  return {
    contract: contractRow(c),
    maxOrderContracts: c.maxOrderQty,
    supportsCrossMargin: c.supportCross,
    bestBid: bid,
    bestAsk: ask,
    spreadPercent: bid && ask ? ((ask - bid) / ((ask + bid) / 2)) * 100 : null,
    funding: funding
      ? {
          rate: funding.value,
          intervalHours: funding.granularity / 3600000,
          nextFundingTime: iso(funding.fundingTime),
        }
      : null,
    buyEstimate:
      count === undefined ? null : executionEstimate(c, book.asks, count),
    sellEstimate:
      count === undefined ? null : executionEstimate(c, book.bids, count),
  };
}

async function fundingHistory(id: string): Promise<Row[]> {
  const c = await getContract(id);
  if (c.type !== "FFWCSX")
    throw new Error(
      `${c.symbol} is a delivery contract and has no funding history.`,
    );
  const days = integer(o.days ?? "7", "--days", 365);
  const limit = integer(o.limit ?? "1000", "--limit", 10000);
  const from = Date.now() - days * 86400000;
  let to = Date.now();
  const records = new Map<number, FuturesHistoricFundingRate>();
  for (
    let page = 0;
    page < 1000 && records.size < limit && to >= from;
    page++
  ) {
    const batch = data(
      await publicClient.getFundingRates({ symbol: c.symbol, from, to }),
    );
    if (batch.length === 0) break;
    let oldest = Infinity;
    for (const item of batch) {
      records.set(item.timepoint, item);
      oldest = Math.min(oldest, item.timepoint);
    }
    if (!Number.isFinite(oldest))
      throw new Error("KuCoin returned funding data without a timestamp.");
    if (batch.length < 100) break;
    to = oldest - 1;
    await sleep(200);
  }
  return [...records.values()]
    .filter((r) => r.timepoint >= from)
    .sort((a, b) => b.timepoint - a.timepoint)
    .slice(0, limit)
    .reverse()
    .map((r) => ({
      symbol: r.symbol,
      time: iso(r.timepoint),
      fundingRate: r.fundingRate,
      fundingPercent: r.fundingRate * 100,
    }));
}

const textFields = [
  "symbol",
  "side",
  "type",
  "price",
  "contracts",
  "quantity",
  "value",
  "leverage",
  "margin",
  "tif",
  "positionSide",
  "clientId",
] as const;

interface OrderInput {
  symbol?: string;
  side?: string;
  type?: string;
  price?: string;
  contracts?: string;
  quantity?: string;
  value?: string;
  leverage?: string;
  margin?: string;
  tif?: string;
  positionSide?: string;
  clientId?: string;
  postOnly?: boolean;
  reduceOnly?: boolean;
  takeProfit?: string;
  stopLoss?: string;
  stop?: string;
  stopPrice?: string;
}

async function prepareOrder(input: OrderInput) {
  const c = await getContract(input.symbol ?? symbol);
  if (c.status !== "Open")
    throw new Error(`${c.symbol} is not open for trading (${c.status}).`);
  if (!input.side) throw new Error("Specify --side buy or --side sell.");
  const side = choice(input.side, ["buy", "sell"], "--side");
  const type = choice(input.type ?? "limit", ["limit", "market"], "--type");
  const margin = choice(
    input.margin ?? "cross",
    ["cross", "isolated"],
    "Margin mode",
  );
  if (margin === "cross" && !c.supportCross)
    throw new Error(`${c.symbol} does not support cross margin.`);
  const leverage =
    input.leverage === undefined ? 1 : positive(input.leverage, "--leverage");
  if (leverage > c.maxLeverage)
    throw new Error(`Maximum leverage for ${c.symbol} is ${c.maxLeverage}.`);

  const tick = positiveDecimal(c.tickSize, "Tick size");
  const roundPrice = (text: string): string => {
    const result = roundTo(
      positiveDecimal(text, "Price"),
      tick,
      side === "buy" ? "down" : "up",
    );
    positiveDecimal(result, "Rounded price");
    return result;
  };
  if (type === "limit" && input.price === undefined)
    throw new Error("A limit order requires --price.");
  if (type === "market" && input.price !== undefined)
    throw new Error("--price is only valid for limit orders.");

  const book = data(
    await publicClient.getPartOrderBookLevel2Depth100({ symbol: c.symbol }),
  );
  const levels = side === "buy" ? book.asks : book.bids;
  let price: string | undefined;
  let reference: Decimal;
  let referencePrice: number;
  if (type === "limit") {
    price = roundPrice(input.price ?? "");
    if (Number(price) > c.maxPrice)
      throw new Error(`Price exceeds the maximum for ${c.symbol}.`);
    reference = positiveDecimal(price, "Rounded price");
    referencePrice = Number(price);
  } else {
    const best = levels[0]?.[0];
    if (!best)
      throw new Error(`No order book liquidity is available for ${c.symbol}.`);
    reference = positiveDecimal(best, "Best order book price");
    referencePrice = best;
  }

  const specified = [input.contracts, input.quantity, input.value].filter(
    (v) => v !== undefined,
  );
  if (specified.length !== 1)
    throw new Error(
      "Specify exactly one of --contracts, --quantity or --value.",
    );

  const multiplier = positiveDecimal(
    Math.abs(c.multiplier),
    "Contract multiplier",
  );
  let raw: Decimal;
  if (input.contracts !== undefined) {
    raw = positiveDecimal(input.contracts, "--contracts");
  } else if (input.quantity !== undefined) {
    const base = positiveDecimal(input.quantity, "--quantity");
    raw = c.isInverse
      ? divide(multiply(base, reference), multiplier)
      : divide(base, multiplier);
  } else {
    const value = positiveDecimal(input.value ?? "", "--value");
    raw = c.isInverse
      ? divide(value, multiplier)
      : divide(value, multiply(reference, multiplier));
  }
  const size = Number(
    roundTo(raw, positiveDecimal(c.lotSize, "Lot size"), "down"),
  );
  if (!Number.isSafeInteger(size) || size <= 0) {
    throw new Error(
      `Order is smaller than one lot of ${c.lotSize} contract(s) for ${c.symbol}.`,
    );
  }
  if (size > c.maxOrderQty)
    throw new Error(
      `Maximum order size for ${c.symbol} is ${c.maxOrderQty} contracts.`,
    );

  const tif = choice(
    (input.tif ?? "GTC").toUpperCase(),
    ["GTC", "IOC"],
    "--tif",
  );
  if (input.postOnly && (type !== "limit" || tif !== "GTC"))
    throw new Error("--post-only requires a GTC limit order.");
  if (type === "market" && input.tif !== undefined)
    throw new Error("--tif is only valid for limit orders.");

  const positionSide = choice(
    (input.positionSide ?? "both").toUpperCase(),
    ["BOTH", "LONG", "SHORT"],
    "--position-side",
  );
  const openingSide = positionSide === "SHORT" ? "sell" : "buy";
  if (
    positionSide !== "BOTH" &&
    (side === openingSide) === Boolean(input.reduceOnly)
  ) {
    throw new Error(
      `The side and reduce-only setting do not match ${positionSide}.`,
    );
  }

  const order: Order = {
    clientOid: clientIdOf(input.clientId ?? publicClient.generateNewOrderID()),
    symbol: c.symbol,
    side,
    type,
    size,
    leverage,
    marginMode: margin === "cross" ? "CROSS" : "ISOLATED",
    positionSide,
    ...(price !== undefined ? { price, timeInForce: tif } : {}),
    ...(input.postOnly ? { postOnly: true } : {}),
    ...(input.reduceOnly ? { reduceOnly: true } : {}),
  };

  let protective: SLTPOrder | undefined;
  if (input.takeProfit !== undefined || input.stopLoss !== undefined) {
    if (input.reduceOnly)
      throw new Error("Attach take profit or stop loss to an opening order.");
    if (input.stop !== undefined || input.stopPrice !== undefined)
      throw new Error(
        "Use either a stop trigger or attached take profit and stop loss.",
      );
    protective = { ...order, type, stopPriceType: "MP" };
    if (input.takeProfit !== undefined) {
      const tp = roundPrice(input.takeProfit);
      if (
        side === "buy"
          ? Number(tp) <= referencePrice
          : Number(tp) >= referencePrice
      ) {
        throw new Error(
          "Take profit must be above a buy price or below a sell price.",
        );
      }
      if (side === "buy") protective.triggerStopUpPrice = tp;
      else protective.triggerStopDownPrice = tp;
    }
    if (input.stopLoss !== undefined) {
      const sl = roundPrice(input.stopLoss);
      if (
        side === "buy"
          ? Number(sl) >= referencePrice
          : Number(sl) <= referencePrice
      ) {
        throw new Error(
          "Stop loss must be below a buy price or above a sell price.",
        );
      }
      if (side === "buy") protective.triggerStopDownPrice = sl;
      else protective.triggerStopUpPrice = sl;
    }
  }
  if (input.stop !== undefined || input.stopPrice !== undefined) {
    if (input.stop === undefined || input.stopPrice === undefined)
      throw new Error(
        "Use --stop up or --stop down together with --stop-price.",
      );
    order.stop = choice(input.stop, ["up", "down"] as const, "--stop");
    order.stopPrice = roundPrice(input.stopPrice);
    order.stopPriceType = "MP";
  }

  const m = Math.abs(c.multiplier);
  const notional = c.isInverse ? size * m : size * m * referencePrice;
  const baseQuantity = c.isInverse ? notional / referencePrice : size * m;
  const settlementValue = c.isInverse ? baseQuantity : notional;
  return {
    order,
    protective,
    preview: {
      order: protective ?? order,
      contractStyle: c.isInverse ? "inverse" : "linear",
      baseCurrency: c.baseCurrency,
      baseQuantity,
      notional,
      notionalCurrency: c.isInverse ? c.quoteCurrency : c.settleCurrency,
      estimatedInitialMargin: settlementValue / leverage,
      marginCurrency: c.settleCurrency,
      orderBookEstimate:
        type === "market" ? executionEstimate(c, levels, size) : null,
    },
  };
}

function currentInput(): OrderInput {
  return {
    symbol: o.symbol,
    side: o.side,
    type: o.type,
    price: o.price,
    contracts: o.contracts,
    quantity: o.quantity,
    value: o.value,
    leverage: o.leverage,
    margin: o.margin,
    tif: o.tif,
    positionSide: o["position-side"],
    clientId: o["client-id"],
    postOnly: o["post-only"],
    reduceOnly: o["reduce-only"],
    takeProfit: o["take-profit"],
    stopLoss: o["stop-loss"],
    stop: o.stop,
    stopPrice: o["stop-price"],
  };
}

async function checkAccountSettings(orders: Order[]): Promise<void> {
  const client = authenticated();
  const mode = data(await client.getPositionMode()).positionMode;
  const checked = new Set<string>();
  for (const order of orders) {
    const hedge =
      order.positionSide === "LONG" || order.positionSide === "SHORT";
    if ((mode === 1) !== hedge) {
      throw new Error(
        mode === 1
          ? "The account uses hedge mode. Set --position-side long or short."
          : "The account uses one-way mode. Use --position-side both.",
      );
    }
    const key = order.symbol + ":" + order.marginMode;
    if (checked.has(key)) continue;
    checked.add(key);
    const current = data(await client.getMarginMode({ symbol: order.symbol }));
    if (current.marginMode !== order.marginMode) {
      throw new Error(
        order.symbol +
          " currently uses " +
          current.marginMode +
          " margin. Match --margin to the account setting.",
      );
    }
  }
}

async function submitPrepared(
  prepared: Awaited<ReturnType<typeof prepareOrder>>,
) {
  const preview = prepared.preview;
  if (!o.execute && !o.validate) return { state: "preview", ...preview };
  if (prepared.protective && o.validate) {
    throw new Error(
      "--validate supports orders without attached take profit or stop loss.",
    );
  }
  await checkAccountSettings([prepared.order]);
  const client = authenticated();
  try {
    if (prepared.protective) {
      const response = data(await client.submitSLTPOrder(prepared.protective));
      return { state: "submitted", ...preview, response };
    }
    if (o.validate) {
      const response = await client.submitNewOrderTest(prepared.order);
      return { state: "validated", ...preview, response };
    }
    const response = data(await client.submitOrder(prepared.order));
    return { state: "submitted", ...preview, response };
  } catch (error) {
    const id = prepared.order.clientOid;
    throw new Error(
      "Order " +
        id +
        " was not confirmed. Check it with status --client-id " +
        id +
        " before sending another order. " +
        errorMessage(error),
    );
  }
}

function parseBatch(text: string): OrderInput[] {
  const parsed: unknown = JSON.parse(text);
  if (!Array.isArray(parsed) || parsed.length < 1 || parsed.length > 20) {
    throw new Error(
      "The input file must be a JSON array containing 1 to 20 orders.",
    );
  }
  return parsed.map((entry: unknown, index) => {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      throw new Error("Order " + (index + 1) + " must be an object.");
    }
    const result: OrderInput = {};
    for (const [key, value] of Object.entries(entry)) {
      const field = textFields.find((name) => name === key);
      if (field) {
        if (typeof value !== "string" && typeof value !== "number")
          throw new Error(
            "Order " +
              (index + 1) +
              ": " +
              key +
              " must be a string or number.",
          );
        result[field] = String(value);
      } else if (key === "postOnly" || key === "reduceOnly") {
        if (typeof value !== "boolean")
          throw new Error(
            "Order " + (index + 1) + ": " + key + " must be a boolean.",
          );
        result[key] = value;
      } else {
        throw new Error(
          "Order " + (index + 1) + ": unknown field " + key + ".",
        );
      }
    }
    if (result.type !== undefined && result.type !== "limit")
      throw new Error("Batch orders must be limit orders.");
    return result;
  });
}

async function batch() {
  if (!o.input) throw new Error("Specify --input with a JSON file.");
  const prepared = [];
  for (const item of parseBatch(await readFile(o.input, "utf8"))) {
    prepared.push(await prepareOrder(item));
  }
  const orders = prepared.map((item) => item.order);
  if (new Set(orders.map((order) => order.clientOid)).size !== orders.length)
    throw new Error("Each batch order needs a unique clientId.");
  if (!o.execute)
    return { state: "preview", orders: prepared.map((item) => item.preview) };
  await checkAccountSettings(orders);
  try {
    const results = data(await authenticated().submitMultipleOrders(orders));
    if (results.some((item) => item.code !== "200000")) process.exitCode = 1;
    return { state: "submitted", results };
  } catch (error) {
    throw new Error(
      "Batch was not confirmed. Check client IDs " +
        orders.map((item) => item.clientOid).join(", ") +
        ". " +
        errorMessage(error),
    );
  }
}

async function pages<T>(
  load: (
    page: number,
  ) => Promise<APISuccessResponse<{ items: T[]; totalPage: number }>>,
): Promise<T[]> {
  const items: T[] = [];
  for (let page = 1; page <= 20; page++) {
    const result = data(await load(page));
    items.push(...result.items);
    if (page >= result.totalPage || result.items.length === 0) return items;
    await sleep(200);
  }
  console.error(
    "Stopped after 20 pages. Narrow the time range or contract filter.",
  );
  return items;
}

function timeRange() {
  const endAt = Date.now();
  const days = integer(o.days ?? "1", "--days", 7);
  return { startAt: endAt - days * 86400000, endAt };
}

function contractFilter(): { symbol?: string } {
  return o.symbol ? { symbol } : {};
}

async function readOrders(): Promise<Row[]> {
  const client = authenticated();
  const status = choice(
    o.status ?? "active",
    ["active", "done", "stop"],
    "--status",
  );
  let items: FuturesOrder[] = [];
  if (status === "stop") {
    items = await pages((currentPage) =>
      client.getStopOrders({ ...contractFilter(), currentPage, pageSize: 100 }),
    );
  } else {
    const range = status === "done" ? timeRange() : {};
    for (const side of ["buy", "sell"] as const) {
      for (const type of ["limit", "market"] as const) {
        const result = await pages((currentPage) =>
          client.getOrders({
            status,
            side,
            type,
            ...contractFilter(),
            ...range,
            currentPage,
            pageSize: 100,
          }),
        );
        items.push(...result);
      }
    }
  }
  const unique = new Map(items.map((item) => [item.id, item]));
  return [...unique.values()]
    .sort((a, b) => b.createdAt - a.createdAt)
    .map((item) => ({
      id: item.id,
      clientOid: item.clientOid,
      symbol: item.symbol,
      side: item.side,
      type: item.type,
      price: item.price,
      contracts: item.size,
      filledContracts: item.filledSize ?? item.dealSize,
      averagePrice: item.avgDealPrice,
      status: item.status,
      reduceOnly: item.reduceOnly,
      createdAt: iso(item.createdAt),
    }));
}

async function account() {
  const client = authenticated();
  const positions = data(await client.getPositions());
  const currencies = [
    ...new Set([
      "USDT",
      "USDC",
      "XBT",
      ...positions.map((p) => p.settleCurrency),
    ]),
  ];
  const balances: Row[] = [];
  for (const currency of currencies) {
    const b = data(await client.getBalance({ currency }));
    balances.push({
      currency: b.currency,
      accountEquity: b.accountEquity,
      availableBalance: b.availableBalance,
      marginBalance: b.marginBalance,
      positionMargin: b.positionMargin,
      orderMargin: b.orderMargin,
      unrealisedPnl: b.unrealisedPNL,
    });
  }
  const mode = data(await client.getPositionMode());
  const rows: Row[] = positions
    .filter((p) => p.currentQty !== 0)
    .filter((p) => !o.symbol || p.symbol === symbol)
    .map((p) => {
      const reported: string = p.positionSide;
      return {
        symbol: p.symbol,
        positionSide: reported,
        direction: p.currentQty > 0 ? "long" : "short",
        contracts: Math.abs(p.currentQty),
        marginMode: p.marginMode,
        leverage: p.realLeverage ?? p.leverage,
        entryPrice: p.avgEntryPrice,
        markPrice: p.markPrice,
        liquidationPrice: finite(p.liquidationPrice),
        unrealisedPnl: p.unrealisedPnl,
        settleCurrency: p.settleCurrency,
      };
    });
  return {
    positionMode: mode.positionMode === 1 ? "hedge" : "one-way",
    balances,
    positions: rows,
  };
}

async function closePosition() {
  if (!o.symbol) throw new Error("Specify --symbol to close its position.");
  const client = authenticated();
  const mode = data(await client.getPositionMode()).positionMode;
  let positions = data(await client.getPositions()).filter(
    (p) => p.symbol === symbol && p.currentQty !== 0,
  );
  if (o["position-side"]) {
    const side = choice(
      o["position-side"].toUpperCase(),
      ["BOTH", "LONG", "SHORT"],
      "--position-side",
    );
    if (side !== "BOTH")
      positions = positions.filter((p) =>
        side === "LONG" ? p.currentQty > 0 : p.currentQty < 0,
      );
  }
  if (positions.length === 0) return { state: "no open position", symbol };
  if (positions.length > 1)
    throw new Error(
      "This contract has two positions. Select one with --position-side.",
    );
  const p = positions[0];
  const c = await getContract(symbol);
  const size = Math.abs(p.currentQty);
  if (o.quantity !== undefined || o.value !== undefined)
    throw new Error(
      "Use --contracts to choose how much of a position to close.",
    );
  if (o.contracts !== undefined) {
    const n = integer(o.contracts, "--contracts", Number.MAX_SAFE_INTEGER);
    if (n > size)
      throw new Error("The closing size exceeds the open position.");
  }
  const long = p.currentQty > 0;
  const prepared = await prepareOrder({
    symbol,
    side: long ? "sell" : "buy",
    type: o.type ?? "market",
    price: o.price,
    contracts: o.contracts ?? String(size),
    leverage: String(Math.min(p.leverage > 0 ? p.leverage : 1, c.maxLeverage)),
    margin: p.marginMode.toLowerCase(),
    positionSide: mode === 1 ? (long ? "LONG" : "SHORT") : "BOTH",
    clientId: o["client-id"],
    reduceOnly: true,
  });
  return submitPrepared(prepared);
}

function csvCell(value: Value | undefined): string {
  if (value === null || value === undefined) return "";
  let text = String(value);
  if (typeof value === "string" && /^[=+\-@\t\r]/.test(text)) text = "'" + text;
  return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}

function csv(rows: Row[]): string {
  if (rows.length === 0) return "";
  const keys = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  return (
    [
      keys.join(","),
      ...rows.map((row) => keys.map((key) => csvCell(row[key])).join(",")),
    ].join("\n") + "\n"
  );
}

function isRows(value: unknown): value is Row[] {
  return (
    Array.isArray(value) &&
    value.every((item) => typeof item === "object" && item !== null)
  );
}

function wantsCsv(): boolean {
  const inferred = o.out?.toLowerCase().endsWith(".csv") ? "csv" : "json";
  return choice(o.format ?? inferred, ["csv", "json"], "--format") === "csv";
}

async function output(value: unknown): Promise<void> {
  const asCsv = wantsCsv();
  if (asCsv && !isRows(value))
    throw new Error("CSV output is available for list commands.");
  const text =
    asCsv && isRows(value) ? csv(value) : JSON.stringify(value, null, 2) + "\n";
  if (o.out) {
    await mkdir(path.dirname(path.resolve(o.out)), { recursive: true });
    await writeFile(o.out, text, { flag: "wx", mode: 0o600 });
    console.error("Saved " + o.out);
  } else {
    process.stdout.write(text);
  }
}

async function watch(): Promise<void> {
  const ids = (o.symbols ?? symbol).split(",").map(symbolOf);
  if (ids.length > 20) throw new Error("Watch at most 20 contracts.");
  const count = integer(o.count ?? "10", "--count", 10000);
  const interval = integer(o.interval ?? "10", "--interval", 3600, 2);
  const out = o.out;
  if (out) {
    await mkdir(path.dirname(path.resolve(out)), { recursive: true });
    await writeFile(out, "", { flag: "wx", mode: 0o600 });
  }
  const previous = new Map<string, Value>();
  for (let i = 0; i < count; i++) {
    const all = data(await publicClient.getSymbols());
    for (const id of ids) {
      const c = all.find((item) => item.symbol === id);
      if (!c) throw new Error("Active contract not found: " + id);
      const row = contractRow(c);
      const before = previous.get(id);
      const record = {
        retrievedAt: new Date().toISOString(),
        symbol: id,
        markPrice: row.markPrice,
        indexPrice: row.indexPrice,
        basisPercent: row.basisPercent,
        fundingRate: row.fundingRate,
        openInterest: row.openInterest,
        openInterestChange:
          typeof before === "number" && typeof row.openInterest === "number"
            ? row.openInterest - before
            : null,
      };
      previous.set(id, row.openInterest);
      const line = JSON.stringify(record) + "\n";
      process.stdout.write(line);
      if (out) await appendFile(out, line);
    }
    if (i + 1 < count) await sleep(interval * 1000);
  }
}

const dashboard = `<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>KuCoin futures and perpetual contracts</title>
<style>
body{font-family:system-ui,sans-serif;margin:2rem;color:#222}
table{border-collapse:collapse;width:100%}
th,td{border-bottom:1px solid #ddd;padding:.5rem;text-align:right}
th:first-child,td:first-child{text-align:left}
pre{background:#f5f5f5;padding:1rem;overflow:auto;max-height:28rem}
</style>
</head>
<body>
<h1>KuCoin futures and perpetual contracts</h1>
<p id="status">Loading...</p>
<input id="search" placeholder="Search contracts" aria-label="Search contracts">
<div style="overflow:auto"><table><thead><tr>
<th>Contract</th><th>Contract style</th><th>Type</th><th>Mark price</th><th>Basis %</th>
<th>Funding %</th><th>Open interest</th><th>Delivery (UTC)</th>
</tr></thead><tbody id="rows"></tbody></table></div>
<pre id="detail" hidden></pre>
<script>
let markets=[];
const search=document.getElementById('search');
const fmt=(n,d=4)=>n===null?'':Number(n).toLocaleString('en-GB',{maximumFractionDigits:d});
async function detail(m){
 const el=document.getElementById('detail');el.hidden=false;el.textContent='Loading...';
 try{
  const r=await fetch('/api/contract?'+new URLSearchParams({symbol:m.symbol}));
  if(!r.ok)throw new Error('Request failed');
  el.textContent=JSON.stringify(await r.json(),null,2);
 }catch(e){el.textContent=e.message;}
}
function render(){
 const body=document.getElementById('rows');body.replaceChildren();
 for(const m of markets){
  if(!m.symbol.toLowerCase().includes(search.value.toLowerCase()))continue;
  const tr=document.createElement('tr');
  const button=document.createElement('button');button.textContent=m.symbol;
  button.onclick=()=>detail(m);
  const first=document.createElement('td');first.append(button);tr.append(first);
  for(const value of [m.style,m.contractType,fmt(m.markPrice),fmt(m.basisPercent),
    fmt(m.fundingRate===null?null:m.fundingRate*100),fmt(m.openInterest),m.expiry||'']){
   const td=document.createElement('td');td.textContent=value;tr.append(td);
  }
  body.append(tr);
 }
}
async function refresh(){
 try{
  const r=await fetch('/api/contracts');if(!r.ok)throw new Error('Unable to load markets');
  const data=await r.json();markets=data.markets;render();
  document.getElementById('status').textContent='Retrieved '+data.retrievedAt;
 }catch(e){document.getElementById('status').textContent=e.message;}
}
let busy=false;
async function poll(){if(busy)return;busy=true;try{await refresh();}finally{busy=false;}}
search.oninput=render;poll();setInterval(poll,15000);
</script>
</body>
</html>`;

async function serve(): Promise<void> {
  const port = integer(o.port ?? "8787", "--port", 65535);
  let cache: { time: number; value: Promise<Row[]> } | undefined;
  const server = createServer(async (request, response) => {
    const host = request.headers.host;
    if (host !== "127.0.0.1:" + port && host !== "localhost:" + port) {
      response.writeHead(403).end("Forbidden");
      return;
    }
    if (request.method !== "GET") {
      response.writeHead(405).end("Method not allowed");
      return;
    }
    const url = new URL(request.url ?? "/", "http://127.0.0.1:" + port);
    const json = (status: number, value: unknown) => {
      response.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      });
      response.end(JSON.stringify(value));
    };
    try {
      if (url.pathname === "/") {
        response
          .writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
          .end(dashboard);
      } else if (url.pathname === "/api/contracts") {
        if (!cache || Date.now() - cache.time > 15000)
          cache = { time: Date.now(), value: contracts() };
        try {
          json(200, {
            retrievedAt: new Date().toISOString(),
            markets: await cache.value,
          });
        } catch (error) {
          cache = undefined;
          throw error;
        }
      } else if (url.pathname === "/api/contract") {
        const id = url.searchParams.get("symbol") ?? "";
        if (!/^[A-Za-z0-9]+$/.test(id)) json(400, { error: "Invalid symbol" });
        else json(200, await details(symbolOf(id)));
      } else {
        json(404, { error: "Not found" });
      }
    } catch (error) {
      json(502, { error: errorMessage(error) });
    }
  });
  server.on("error", (error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
  server.listen(port, "127.0.0.1", () =>
    console.log("KuCoin futures dashboard: http://127.0.0.1:" + port),
  );
  const stop = () => {
    server.close();
    server.closeAllConnections();
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function main(): Promise<void> {
  const command = positionals[0];
  if (o.help || !command) {
    console.log(usage);
    return;
  }
  if (positionals.length > 1) throw new Error("Specify one command only.");
  if (o.execute && !["order", "batch", "cancel", "close"].includes(command))
    throw new Error(
      "--execute applies only to order, batch, cancel and close.",
    );
  if (o.validate && command !== "order")
    throw new Error("--validate is supported by the order command only.");
  if (o.execute && o.validate)
    throw new Error("Use either --execute or --validate.");
  if (
    ["order", "batch", "cancel", "close"].includes(command) &&
    (o.out || o.format)
  ) {
    throw new Error("Trading commands print JSON to standard output.");
  }
  switch (command) {
    case "contracts":
      await output(await contracts());
      break;
    case "details":
      await output(await details(symbol, o.contracts));
      break;
    case "funding":
      await output(await fundingHistory(symbol));
      break;
    case "order":
      await output(await submitPrepared(await prepareOrder(currentInput())));
      break;
    case "batch":
      await output(await batch());
      break;
    case "cancel": {
      if (!o.symbol || !o["client-id"])
        throw new Error("Specify --symbol and --client-id.");
      const request = { symbol, clientOid: clientIdOf(o["client-id"]) };
      if (!o.execute) {
        await output({ state: "preview", action: "cancel", ...request });
      } else {
        const client = authenticated();
        const order = data(
          await client.getOrderByClientOrderId({
            clientOid: request.clientOid,
          }),
        );
        if (order.symbol !== symbol)
          throw new Error("The order belongs to a different contract.");
        await output({
          state: "cancellation requested",
          response: data(await client.cancelOrderByClientOid(request)),
        });
      }
      break;
    }
    case "close":
      await output(await closePosition());
      break;
    case "account": {
      const result = await account();
      await output(wantsCsv() ? result.positions : result);
      break;
    }
    case "orders":
      await output(await readOrders());
      break;
    case "status": {
      if (!o["client-id"]) throw new Error("Specify --client-id.");
      const item = data(
        await authenticated().getOrderByClientOrderId({
          clientOid: clientIdOf(o["client-id"]),
        }),
      );
      await output({
        id: item.id,
        clientOid: item.clientOid,
        symbol: item.symbol,
        side: item.side,
        type: item.type,
        price: item.price,
        contracts: item.size,
        filledContracts: item.filledSize ?? item.dealSize,
        averagePrice: item.avgDealPrice,
        status: item.status,
        active: item.isActive,
        cancelled: item.cancelExist,
      });
      break;
    }
    case "fills": {
      const client = authenticated();
      const range = timeRange();
      const items = await pages((currentPage) =>
        client.getFills({
          ...contractFilter(),
          ...range,
          currentPage,
          pageSize: 100,
        }),
      );
      await output(
        items.map((item) => ({
          tradeId: item.tradeId,
          orderId: item.orderId,
          symbol: item.symbol,
          side: item.side,
          price: item.price,
          contracts: item.size,
          value: item.value,
          settleCurrency: item.settleCurrency,
          liquidity: item.liquidity,
          tradeType: item.tradeType,
          createdAt: iso(item.createdAt),
        })),
      );
      break;
    }
    case "risk": {
      const levels = data(await authenticated().getRiskLimitLevel({ symbol }));
      await output(
        levels.map((level) => ({
          symbol: level.symbol,
          level: level.level,
          minRiskLimit: level.minRiskLimit,
          maxRiskLimit: level.maxRiskLimit,
          maxLeverage: level.maxLeverage,
          initialMargin: level.initialMargin,
          maintainMargin: level.maintainMargin,
        })),
      );
      break;
    }
    case "account-funding": {
      const client = authenticated();
      const end = Date.now();
      const days = integer(o.days ?? "30", "--days", 365);
      const start = end - days * 86400000;
      const seen = new Set<number>();
      const rows: Row[] = [];
      let offset = 0;
      for (let page = 0; page < 100; page++) {
        const result = data(
          await client.getFundingHistory({
            symbol,
            from: start,
            to: end,
            offset,
            maxCount: 100,
          }),
        );
        let added = 0;
        for (const item of result.dataList) {
          if (seen.has(item.id)) continue;
          seen.add(item.id);
          added++;
          rows.push({
            symbol: item.symbol,
            time: iso(item.timePoint),
            fundingRate: item.fundingRate,
            positionContracts: item.positionQty,
            markPrice: item.markPrice,
            funding: item.funding,
            settleCurrency: item.settleCurrency,
          });
        }
        if (!result.hasMore) break;
        if (added === 0)
          throw new Error("Funding history pagination did not advance.");
        offset += result.dataList.length;
        await sleep(200);
      }
      await output(rows);
      break;
    }
    case "watch":
      await watch();
      break;
    case "serve":
      await serve();
      break;
    default:
      throw new Error("Unknown command: " + command + ". Use --help.");
  }
}

main().catch((error: unknown) => {
  console.error(errorMessage(error));
  process.exitCode = 1;
});
