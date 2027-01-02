import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  RestClientV3,
  WebsocketClientV3,
  WS_KEY_MAP,
  type APIResponse,
  type BitgetInstTypeV3,
  type CandlestickV3,
  type InstrumentV3,
  type ModifyOrderRequestV3,
  type OrderInfoV3,
  type PlaceOrderRequestV3,
  type WsTopicRequest,
  type WsTopicV3,
} from "bitget-api";

export type Category = "SPOT" | "USDT-FUTURES";

export interface Market {
  category: Category;
  symbol: string;
}

export interface Page<T> {
  items: T[];
  complete: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function describeError(error: unknown): string {
  if (!isRecord(error)) return String(error);
  const body = isRecord(error.body) ? error.body : undefined;
  const parts: string[] = [];
  if (body) {
    if (body.code !== undefined) parts.push(String(body.code));
    if (typeof body.msg === "string") parts.push(body.msg);
  }
  if (!parts.length) {
    if (typeof error.message === "string") parts.push(error.message);
    else if (isRecord(error.message)) {
      const inner = error.message;
      for (const key of ["code", "msg", "message"]) {
        if (inner[key] !== undefined) parts.push(String(inner[key]));
      }
    }
  }
  return parts.join(" ") || "Bitget request failed.";
}

export function createDemoCredentials() {
  const names = [
    "BITGET_DEMO_API_KEY",
    "BITGET_DEMO_API_SECRET",
    "BITGET_DEMO_API_PASSPHRASE",
  ] as const;
  for (const name of names) {
    if (!process.env[name]) throw new Error("Set " + name + ".");
  }
  return {
    apiKey: process.env.BITGET_DEMO_API_KEY!,
    apiSecret: process.env.BITGET_DEMO_API_SECRET!,
    apiPass: process.env.BITGET_DEMO_API_PASSPHRASE!,
    demoTrading: true,
  };
}

export function createDemoClient(): RestClientV3 {
  return new RestClientV3({ demoTrading: true });
}

export function createDemoAccountClient(): RestClientV3 {
  return new RestClientV3(createDemoCredentials());
}

function dataOf<T>(response: APIResponse<T>): T {
  if (response.code !== "00000") {
    throw new Error(response.code + " " + response.msg);
  }
  if (response.data === null || response.data === undefined) {
    throw new Error("Bitget returned no data.");
  }
  return response.data;
}

function required<T>(value: T | undefined, description: string): T {
  if (value === undefined) throw new Error("Missing " + description + ".");
  return value;
}

function choice<T extends string>(
  value: string,
  choices: readonly T[],
  name: string,
): T {
  const found = choices.find((item) => item === value);
  if (found === undefined) {
    throw new Error(name + " must be one of: " + choices.join(", "));
  }
  return found;
}

function integer(
  value: string,
  name: string,
  min: number,
  max: number,
): number {
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < min || n > max) {
    throw new Error(
      name + " must be an integer from " + min + " to " + max + ".",
    );
  }
  return n;
}

export function makeMarket(
  category: string = "SPOT",
  symbol: string = "BTCUSDT",
): Market {
  const selected = choice(
    category.toUpperCase(),
    ["SPOT", "USDT-FUTURES"] as const,
    "category",
  );
  const pair = symbol.toUpperCase();
  if (!/^[A-Z0-9]{2,30}$/.test(pair)) throw new Error("Invalid symbol.");
  return { category: selected, symbol: pair };
}

export async function listMarkets(client: RestClientV3, category?: Category) {
  const categories: Category[] = category
    ? [category]
    : ["SPOT", "USDT-FUTURES"];
  const lists = await Promise.all(
    categories.map(async (c) =>
      dataOf(await client.getInstruments({ category: c })),
    ),
  );
  return lists.flat().map((i: InstrumentV3) => ({
    category: i.category,
    symbol: i.symbol,
    baseCoin: i.baseCoin,
    quoteCoin: i.quoteCoin,
    status: i.status,
    pricePrecision: i.pricePrecision,
    quantityPrecision: i.quantityPrecision,
    priceStep: i.priceMultiplier || null,
    quantityStep: i.quantityMultiplier || null,
    minOrderQty: i.minOrderQty,
    minOrderAmount: i.minOrderAmount,
  }));
}

export async function readMarket(client: RestClientV3, market: Market) {
  const [instruments, tickers, book, trades] = await Promise.all([
    client.getInstruments(market),
    client.getTickers(market),
    client.getOrderBook({ ...market, limit: "5" }),
    client.getFills({ ...market, limit: "10" }),
  ]);
  const instrument = dataOf(instruments).find(
    (i) => i.symbol === market.symbol,
  );
  const ticker = dataOf(tickers).find((t) => t.symbol === market.symbol);
  if (!instrument || !ticker) {
    throw new Error(
      "Market not found in Bitget demo trading: " + market.symbol,
    );
  }
  const depth = dataOf(book);
  const level = (row: string[]) => ({
    price: String(required(row[0], "order book price")),
    size: String(required(row[1], "order book size")),
  });
  let futures = null;
  if (market.category === "USDT-FUTURES") {
    const category = market.category;
    const [funding, interest] = await Promise.all([
      client.getCurrentFundingRate({ category, symbol: market.symbol }),
      client.getOpenInterest({ category, symbol: market.symbol }),
    ]);
    futures = {
      markPrice: ticker.markPrice ?? null,
      indexPrice: ticker.indexPrice ?? null,
      funding: dataOf(funding).find((f) => f.symbol === market.symbol) ?? null,
      openInterest:
        dataOf(interest).list.find((f) => f.symbol === market.symbol)
          ?.openInterest ?? null,
    };
  }
  return {
    environment: "demo" as const,
    ...market,
    instrument,
    ticker: {
      lastPrice: ticker.lastPrice,
      bid: ticker.bid1Price,
      ask: ticker.ask1Price,
      volume24h: ticker.volume24h,
      time: new Date(tickers.requestTime).toISOString(),
    },
    orderBook: {
      bids: depth.b.map(level),
      asks: depth.a.map(level),
      time: new Date(Number(depth.ts)).toISOString(),
    },
    trades: dataOf(trades).map((t) => ({
      id: t.execId,
      price: t.price,
      size: t.size,
      side: t.side,
      time: new Date(Number(t.ts)).toISOString(),
    })),
    futures,
  };
}

export async function compareMarkets(market: Market) {
  const [demo, production] = await Promise.all([
    createDemoClient().getTickers(market),
    new RestClientV3().getTickers(market),
  ]);
  const d = required(
    dataOf(demo).find((t) => t.symbol === market.symbol),
    "demo ticker",
  );
  const p = required(
    dataOf(production).find((t) => t.symbol === market.symbol),
    "production ticker",
  );
  const productionPrice = Number(p.lastPrice);
  return {
    ...market,
    demoPrice: d.lastPrice,
    productionPrice: p.lastPrice,
    differencePercent:
      productionPrice > 0
        ? ((Number(d.lastPrice) - productionPrice) / productionPrice) * 100
        : null,
  };
}

export interface Candle {
  time: string;
  open: string;
  high: string;
  low: string;
  close: string;
  volume: string;
  turnover: string;
}

export async function readCandles(
  client: RestClientV3,
  market: Market,
  count: number = 300,
): Promise<Page<Candle>> {
  integer(String(count), "count", 1, 2000);
  const candles = new Map<number, CandlestickV3>();
  let before: number | undefined;
  for (let page = 0; page < 25 && candles.size < count; page++) {
    const remaining = count - candles.size;
    const response =
      before === undefined
        ? await client.getCandles({
            ...market,
            interval: "1H",
            limit: String(Math.min(100, remaining)),
          })
        : await client.getHistoryCandles({
            ...market,
            interval: "1H",
            endTime: String(before - 1),
            limit: String(Math.min(100, remaining)),
          });
    const rows = dataOf(response);
    let added = 0;
    for (const row of rows) {
      const time = Number(row[0]);
      if (!Number.isFinite(time)) throw new Error("Invalid candle timestamp.");
      if (before !== undefined && time >= before) continue;
      if (!candles.has(time)) {
        candles.set(time, row);
        added++;
      }
    }
    if (!added) break;
    before = Math.min(...candles.keys());
  }
  const items = [...candles.entries()]
    .sort(([a], [b]) => a - b)
    .slice(-count)
    .map(([time, c]) => ({
      time: new Date(time).toISOString(),
      open: c[1],
      high: c[2],
      low: c[3],
      close: c[4],
      volume: c[5],
      turnover: c[6],
    }));
  return { items, complete: items.length === count };
}

async function paginate<T extends { orderId: string }>(
  load: (
    cursor: string | undefined,
  ) => Promise<APIResponse<{ list: T[] | null; cursor: string }>>,
  id: (item: T) => string = (item) => item.orderId,
): Promise<Page<T>> {
  const items = new Map<string, T>();
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < 10; page++) {
    const response = await load(cursor);
    if (response.code !== "00000") {
      throw new Error(response.code + " " + response.msg);
    }
    const list = response.data?.list ?? [];
    for (const item of list) items.set(id(item), item);
    const next = response.data?.cursor;
    if (!list.length || !next)
      return { items: [...items.values()], complete: true };
    if (seen.has(next)) return { items: [...items.values()], complete: false };
    seen.add(next);
    cursor = next;
  }
  return { items: [...items.values()], complete: false };
}

function orderSummary(
  o:
    | OrderInfoV3
    | Pick<
        OrderInfoV3,
        | "orderId"
        | "clientOid"
        | "category"
        | "symbol"
        | "side"
        | "orderType"
        | "price"
        | "qty"
        | "cumExecQty"
        | "avgPrice"
        | "orderStatus"
      >,
) {
  return {
    orderId: o.orderId,
    clientOid: o.clientOid,
    category: o.category,
    symbol: o.symbol,
    side: o.side,
    type: o.orderType,
    price: o.price,
    quantity: o.qty,
    filledQuantity: o.cumExecQty,
    averagePrice: o.avgPrice,
    status: o.orderStatus,
  };
}

export async function readAccount(client: RestClientV3, market: Market) {
  const { category, symbol } = market;
  const balances = dataOf(await client.getBalances());
  const settings = dataOf(await client.getAccountSettings());
  const open = await paginate((cursor) =>
    client.getUnfilledOrders({
      ...market,
      limit: "100",
      ...(cursor ? { cursor } : {}),
    }),
  );
  const history = await paginate((cursor) =>
    client.getHistoryOrders({
      ...market,
      limit: "100",
      ...(cursor ? { cursor } : {}),
    }),
  );
  const fills = await paginate(
    (cursor) =>
      client.getTradeFills({
        category,
        limit: "100",
        ...(cursor ? { cursor } : {}),
      }),
    (fill) => fill.execId,
  );
  let positions: {
    symbol: string;
    side: string;
    size: string;
    averagePrice: string;
    markPrice: string;
    leverage: string;
    unrealisedPnl: string;
  }[] = [];
  if (category === "USDT-FUTURES") {
    const response = await client.getCurrentPosition({ category, symbol });
    if (response.code !== "00000") {
      throw new Error(response.code + " " + response.msg);
    }
    positions = (response.data?.list ?? []).map((p) => ({
      symbol: p.symbol,
      side: p.posSide,
      size: p.total,
      averagePrice: p.avgPrice,
      markPrice: p.markPrice,
      leverage: p.leverage,
      unrealisedPnl: p.unrealisedPnl,
    }));
  }
  return {
    environment: "demo" as const,
    ...market,
    accountMode: settings.accountMode,
    positionMode: settings.holdMode,
    equityUsdt: balances.usdtEquity,
    balances: (balances.assets ?? [])
      .filter(
        (a) =>
          Number(a.balance) !== 0 ||
          Number(a.available) !== 0 ||
          Number(a.locked) !== 0 ||
          Number(a.debt) !== 0,
      )
      .map((a) => ({
        coin: a.coin,
        balance: a.balance,
        available: a.available,
        locked: a.locked,
        debt: a.debt,
      })),
    positions,
    openOrders: {
      items: open.items.map(orderSummary),
      complete: open.complete,
    },
    orderHistory: {
      items: history.items.map(orderSummary),
      complete: history.complete,
    },
    fills: {
      items: fills.items
        .filter((f) => f.symbol === symbol)
        .map((f) => ({
          id: f.execId,
          orderId: f.orderId,
          symbol: f.symbol,
          side: f.side,
          price: f.execPrice,
          quantity: f.execQty,
          time: new Date(Number(f.createdTime)).toISOString(),
        })),
      complete: fills.complete,
    },
  };
}

const SCALE = 18;

function units(value: string): bigint {
  if (!/^\d+(\.\d+)?$/.test(value)) {
    throw new Error("Expected a non-negative decimal number: " + value);
  }
  const [whole = "0", fraction = ""] = value.split(".");
  if (fraction.length > SCALE) throw new Error("Too many decimal places.");
  return (
    BigInt(whole) * 10n ** BigInt(SCALE) + BigInt(fraction.padEnd(SCALE, "0"))
  );
}

function decimalString(value: bigint): string {
  const base = 10n ** BigInt(SCALE);
  const fraction = (value % base)
    .toString()
    .padStart(SCALE, "0")
    .replace(/0+$/, "");
  return (value / base).toString() + (fraction ? "." + fraction : "");
}

function positive(value: string, name: string): bigint {
  const n = units(value);
  if (n <= 0n) throw new Error(name + " must be greater than zero.");
  return n;
}

function precisionStep(precision: string, multiplier?: string): bigint {
  const p = integer(precision, "precision", 0, SCALE);
  const precisionValue = 10n ** BigInt(SCALE - p);
  if (multiplier && units(multiplier) > 0n) return units(multiplier);
  return precisionValue;
}

function optionalLimit(value: string | undefined): bigint {
  return value && /^\d+(\.\d+)?$/.test(value) ? units(value) : 0n;
}

export function validateOrder(
  instrument: InstrumentV3,
  price: string,
  quantity: string,
): void {
  if (instrument.status !== "online") {
    throw new Error("This demo market is not online.");
  }
  const p = positive(price, "price");
  const q = positive(quantity, "quantity");
  precisionStep(instrument.pricePrecision);
  precisionStep(instrument.quantityPrecision);
  if (
    (price.split(".")[1]?.length ?? 0) > Number(instrument.pricePrecision) ||
    (quantity.split(".")[1]?.length ?? 0) > Number(instrument.quantityPrecision)
  ) {
    throw new Error("The price or quantity exceeds the market precision.");
  }
  if (
    p % precisionStep(instrument.pricePrecision, instrument.priceMultiplier) !==
      0n ||
    q %
      precisionStep(
        instrument.quantityPrecision,
        instrument.quantityMultiplier,
      ) !==
      0n
  ) {
    throw new Error(
      "The price or quantity does not match the market increment.",
    );
  }
  const minQty = optionalLimit(instrument.minOrderQty);
  const minAmount = optionalLimit(instrument.minOrderAmount);
  const maxQty = optionalLimit(instrument.maxOrderQty);
  if (q < minQty)
    throw new Error("Quantity is below the minimum order quantity.");
  if (maxQty > 0n && q > maxQty) {
    throw new Error("Quantity exceeds the maximum order quantity.");
  }
  if ((p * q) / 10n ** BigInt(SCALE) < minAmount) {
    throw new Error("The order value is below the minimum order amount.");
  }
}

export interface OrderOptions {
  side: "buy" | "sell";
  price?: string;
  quantity?: string;
  reduceOnly?: boolean;
  positionSide?: "long" | "short";
}

export async function prepareOrder(
  client: RestClientV3,
  market: Market,
  options: OrderOptions,
  positionMode?: string,
): Promise<{ instrument: InstrumentV3; order: PlaceOrderRequestV3 }> {
  const [instrumentResponse, bookResponse] = await Promise.all([
    client.getInstruments(market),
    client.getOrderBook({ ...market, limit: "5" }),
  ]);
  const instrument = dataOf(instrumentResponse).find(
    (i) => i.symbol === market.symbol,
  );
  if (!instrument) {
    throw new Error(
      "Market not found in Bitget demo trading: " + market.symbol,
    );
  }
  const book = dataOf(bookResponse);
  const buy = options.side === "buy";
  const best = String(required((buy ? book.b : book.a)[0]?.[0], "order book"));
  const priceStep = precisionStep(
    instrument.pricePrecision,
    instrument.priceMultiplier,
  );
  const quantityStep = precisionStep(
    instrument.quantityPrecision,
    instrument.quantityMultiplier,
  );
  const bestUnits = positive(best, "best price");

  let price = options.price;
  if (price === undefined) {
    const steps = bestUnits / priceStep;
    let target: bigint;
    if (buy) {
      // Choose a price at most 0.5% below the best bid.
      const low = (bestUnits * 995n) / 1000n;
      const candidate = ((low + priceStep - 1n) / priceStep) * priceStep;
      target = candidate < bestUnits ? candidate : steps * priceStep;
      if (target === bestUnits) target -= priceStep;
    } else {
      const high = (bestUnits * 1005n) / 1000n;
      target = (high / priceStep) * priceStep;
      if (target <= bestUnits) target = (steps + 1n) * priceStep;
    }
    if (target <= 0n) throw new Error("Could not choose a demo order price.");
    price = decimalString(target);
  }
  const p = positive(price, "price");
  if (buy ? p >= bestUnits : p <= bestUnits) {
    throw new Error(
      buy
        ? "Set a buy price below the current best bid."
        : "Set a sell price above the current best ask.",
    );
  }
  const other = String(required((buy ? book.a : book.b)[0]?.[0], "order book"));
  const opposite = positive(other, "opposite price");
  const ratio = buy
    ? instrument.buyLimitPriceRatio
    : instrument.sellLimitPriceRatio;
  if (ratio && optionalLimit(ratio) > 0n) {
    const distance = buy
      ? opposite > p
        ? opposite - p
        : 0n
      : p > opposite
        ? p - opposite
        : 0n;
    if (distance * 10n ** BigInt(SCALE) > opposite * units(ratio)) {
      throw new Error("The price is outside the market's limit price range.");
    }
  }

  let quantity = options.quantity;
  if (quantity === undefined) {
    const minAmount = optionalLimit(instrument.minOrderAmount);
    const base = 10n ** BigInt(SCALE);
    const amountQuantity = (minAmount * base + p - 1n) / p;
    const minimum = optionalLimit(instrument.minOrderQty);
    const needed = amountQuantity > minimum ? amountQuantity : minimum;
    let steps = (needed + quantityStep - 1n) / quantityStep;
    if (steps === 0n) steps = 1n;
    quantity = decimalString(steps * quantityStep);
  }
  validateOrder(instrument, price, quantity);

  const order: PlaceOrderRequestV3 = {
    ...market,
    side: options.side,
    orderType: "limit",
    timeInForce: "post_only",
    price,
    qty: quantity,
    clientOid: randomUUID().replace(/-/g, ""),
  };
  if (market.category === "SPOT") {
    if (options.reduceOnly || options.positionSide) {
      throw new Error("Position options apply only to futures orders.");
    }
  } else if (positionMode !== undefined) {
    if (positionMode === "hedge_mode") {
      const positionSide = options.positionSide ?? (buy ? "long" : "short");
      if (
        options.reduceOnly
          ? (buy && positionSide === "long") ||
            (!buy && positionSide === "short")
          : (buy && positionSide === "short") ||
            (!buy && positionSide === "long")
      ) {
        throw new Error(
          "The order side does not match the requested position action.",
        );
      }
      order.posSide = positionSide;
      if (options.reduceOnly) order.reduceOnly = "yes";
    } else if (positionMode === "one_way_mode") {
      if (options.positionSide) {
        throw new Error("Omit the position side in one-way mode.");
      }
      if (options.reduceOnly) order.reduceOnly = "yes";
    } else {
      throw new Error("Unsupported futures position mode: " + positionMode);
    }
  } else {
    if (options.positionSide) order.posSide = options.positionSide;
    if (options.reduceOnly) order.reduceOnly = "yes";
  }
  return { instrument, order };
}

function clientId(value: string | undefined): string {
  if (!value || !/^[A-Za-z0-9._:#-]{1,32}$/.test(value)) {
    throw new Error(
      "Set --client-id to the client order ID printed by the order command.",
    );
  }
  return value;
}

export async function orderStatus(
  client: RestClientV3,
  market: Market,
  id: string,
) {
  const info = dataOf(await client.getOrderInfo({ clientOid: id }));
  if (info.symbol !== market.symbol || info.category !== market.category) {
    throw new Error("The order belongs to a different market.");
  }
  return info;
}

export async function placeOrder(
  client: RestClientV3,
  market: Market,
  options: OrderOptions,
  execute: boolean,
  accountClient?: RestClientV3,
) {
  const account = execute
    ? accountClient ?? createDemoAccountClient()
    : undefined;
  const mode =
    account && market.category === "USDT-FUTURES"
      ? dataOf(await account.getAccountSettings()).holdMode
      : undefined;
  const { order } = await prepareOrder(client, market, options, mode);
  if (!account) {
    return { environment: "demo", status: "preview; no order sent", order };
  }
  console.error("Client order ID: " + order.clientOid);
  try {
    const accepted = dataOf(await account.submitNewOrder(order));
    return {
      environment: "demo",
      status: "accepted",
      orderId: accepted.orderId,
      clientOid: order.clientOid,
      order,
    };
  } catch (error) {
    throw new Error(
      describeError(error) +
        ". Check client order ID " +
        order.clientOid +
        " before sending another order.",
    );
  }
}

export async function changeOrder(
  client: RestClientV3,
  market: Market,
  id: string,
  execute: boolean,
  amendment?: { price?: string; quantity?: string },
) {
  const current = await orderStatus(client, market, id);
  if (
    current.orderStatus !== "live" &&
    current.orderStatus !== "partially_filled" &&
    current.orderStatus !== "new"
  ) {
    throw new Error(
      "The order is not open. Current status: " + current.orderStatus,
    );
  }
  let request: ModifyOrderRequestV3 | undefined;
  if (amendment) {
    if (amendment.price === undefined && amendment.quantity === undefined) {
      throw new Error("Set --price, --quantity or both.");
    }
    const instruments = dataOf(await client.getInstruments(market));
    const instrument = required(
      instruments.find((i) => i.symbol === market.symbol),
      "market rules",
    );
    const price = amendment.price ?? normalise(current.price);
    const quantity = amendment.quantity ?? normalise(current.qty);
    validateOrder(instrument, price, quantity);
    request = {
      ...market,
      clientOid: id,
      price,
      qty: quantity,
      autoCancel: "no",
    };
  }
  if (!execute) {
    return {
      environment: "demo",
      status: amendment
        ? "preview; no amendment sent"
        : "preview; no cancellation sent",
      current: orderSummary(current),
      request: request ?? { category: market.category, clientOid: id },
    };
  }
  try {
    const response = request
      ? await client.modifyOrder(request)
      : await client.cancelOrder({ category: market.category, clientOid: id });
    const accepted = dataOf(response);
    return {
      environment: "demo",
      status: amendment ? "amendment accepted" : "cancellation accepted",
      orderId: accepted.orderId,
      clientOid: id,
    };
  } catch (error) {
    throw new Error(
      describeError(error) +
        ". Check the status of client order ID " +
        id +
        ".",
    );
  }
}

function normalise(value: string): string {
  return decimalString(units(value));
}

export async function watch(
  market: Market,
  seconds: number,
  privateStream: boolean,
) {
  const ws = new WebsocketClientV3(
    privateStream ? createDemoCredentials() : { demoTrading: true },
  );
  const counts: Record<string, number> = {};
  const errors: string[] = [];
  let reconnects = 0;
  let finish: () => void = () => {};
  const done = new Promise<void>((r) => {
    finish = r;
  });
  let stopped = false;
  ws.on("update", (message: unknown) => {
    if (stopped || !isRecord(message) || !isRecord(message.arg)) return;
    const topic = String(message.arg.topic ?? "unknown");
    counts[topic] = (counts[topic] ?? 0) + 1;
    console.error(
      JSON.stringify({
        topic,
        action: message.action,
        arg: message.arg,
        data: message.data,
      }),
    );
  });
  ws.on("response", (message: unknown) => {
    if (isRecord(message) && message.event === "error") {
      errors.push(
        String(message.code ?? "") +
          " " +
          String(message.msg ?? "Subscription error"),
      );
      finish();
    }
  });
  ws.on("exception", (error: unknown) => {
    errors.push(describeError(error));
    finish();
  });
  ws.on("reconnect", () => {
    reconnects++;
    console.error(
      "Reconnecting. Read current state through REST after reconnecting.",
    );
  });

  const timer = setTimeout(finish, seconds * 1000);
  process.once("SIGINT", finish);
  process.once("SIGTERM", finish);
  try {
    const instType: BitgetInstTypeV3 =
      market.category === "SPOT" ? "spot" : "usdt-futures";
    const topics: WsTopicV3[] = privateStream
      ? ["account", "order", "fill", "position"]
      : ["ticker", "books5", "publicTrade"];
    const subscriptions: WsTopicRequest<
      WsTopicV3,
      { instType: BitgetInstTypeV3; symbol?: string }
    >[] = topics.map((topic) => ({
      topic,
      payload: privateStream
        ? { instType: "UTA" }
        : { instType, symbol: market.symbol },
    }));
    void ws
      .subscribe(
        subscriptions,
        privateStream ? WS_KEY_MAP.v3Private : WS_KEY_MAP.v3Public,
      )
      .catch((error: unknown) => {
        errors.push(describeError(error));
        finish();
      });
    await done;
  } finally {
    stopped = true;
    clearTimeout(timer);
    process.removeListener("SIGINT", finish);
    process.removeListener("SIGTERM", finish);
    ws.closeAll();
  }
  await delay(100);
  return { environment: "demo", counts, reconnects, errors };
}

export async function serve(
  client: RestClientV3,
  port: number,
): Promise<Server> {
  const server = createServer(async (request, response) => {
    const send = (status: number, body: unknown) => {
      if (response.writableEnded) return;
      response.writeHead(status, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      });
      response.end(JSON.stringify(body));
    };
    if (request.method !== "GET") {
      response.setHeader("allow", "GET");
      send(405, { error: "Use GET." });
      return;
    }
    let url: URL;
    let market: Market;
    try {
      url = new URL(request.url ?? "/", "http://localhost");
      market = makeMarket(
        url.searchParams.get("category") ?? "SPOT",
        url.searchParams.get("symbol") ?? "BTCUSDT",
      );
    } catch (error) {
      send(400, { error: describeError(error) });
      return;
    }
    try {
      if (url.pathname === "/markets") {
        const category = url.searchParams.has("category")
          ? market.category
          : undefined;
        send(200, await listMarkets(client, category));
      } else if (url.pathname === "/market") {
        send(200, await readMarket(client, market));
      } else if (url.pathname === "/candles") {
        let count: number;
        try {
          count = integer(
            url.searchParams.get("count") ?? "100",
            "count",
            1,
            500,
          );
        } catch (error) {
          send(400, { error: describeError(error) });
          return;
        }
        send(200, await readCandles(client, market, count));
      } else {
        send(404, { error: "Not found." });
      }
    } catch (error) {
      send(502, { error: describeError(error) });
    }
  });
  await new Promise<void>((r, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.removeListener("error", reject);
      r();
    });
  });
  console.error("Bitget demo market data: http://127.0.0.1:" + port);
  return server;
}

export function toCsv(rows: readonly object[]): string {
  if (!rows.length) return "";
  const records = rows.map((row) => row as Record<string, unknown>);
  const columns = [...new Set(records.flatMap((row) => Object.keys(row)))];
  const cell = (value: unknown): string => {
    let text =
      value === null || value === undefined
        ? ""
        : typeof value === "object"
          ? JSON.stringify(value)
          : String(value);
    if (/^[=+@\-\t\r]/.test(text) && !/^-?\d+(\.\d+)?$/.test(text)) {
      text = "'" + text;
    }
    return '"' + text.replace(/"/g, '""') + '"';
  };
  return (
    [
      columns.map(cell).join(","),
      ...records.map((row) => columns.map((c) => cell(row[c])).join(",")),
    ].join("\n") + "\n"
  );
}

const usage =
  "Use markets, market, compare, candles, account, order, status, amend, cancel, watch or serve.";

async function main() {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      category: { type: "string" },
      symbol: { type: "string" },
      count: { type: "string" },
      side: { type: "string" },
      price: { type: "string" },
      quantity: { type: "string" },
      "client-id": { type: "string" },
      "position-side": { type: "string" },
      "reduce-only": { type: "boolean" },
      execute: { type: "boolean" },
      private: { type: "boolean" },
      seconds: { type: "string" },
      port: { type: "string" },
      format: { type: "string" },
      out: { type: "string" },
      help: { type: "boolean" },
    },
  });
  if (v.help) {
    console.log(usage);
    return;
  }
  if (positionals.length > 1) throw new Error(usage);
  const command = choice(
    positionals[0] ?? "market",
    [
      "markets",
      "market",
      "compare",
      "candles",
      "account",
      "order",
      "status",
      "amend",
      "cancel",
      "watch",
      "serve",
    ] as const,
    "command",
  );
  const market = makeMarket(v.category, v.symbol);
  const format = choice(
    v.format ?? "json",
    ["json", "csv"] as const,
    "--format",
  );
  if (
    format === "csv" &&
    !["markets", "candles", "account"].includes(command)
  ) {
    throw new Error(
      "CSV output is available for markets, candles and account balances.",
    );
  }
  if (v.execute && !["order", "amend", "cancel"].includes(command)) {
    throw new Error("--execute applies only to order, amend and cancel.");
  }
  if (
    command === "order" &&
    market.category === "SPOT" &&
    (v["reduce-only"] || v["position-side"])
  ) {
    throw new Error("Position options apply only to futures orders.");
  }
  const client = createDemoClient();
  let result: unknown;
  switch (command) {
    case "markets":
      result = await listMarkets(
        client,
        v.category === undefined ? undefined : market.category,
      );
      break;
    case "market":
      result = await readMarket(client, market);
      break;
    case "compare":
      result = await compareMarkets(market);
      break;
    case "candles":
      result = await readCandles(
        client,
        market,
        integer(v.count ?? "300", "--count", 1, 2000),
      );
      break;
    case "account":
      result = await readAccount(createDemoAccountClient(), market);
      break;
    case "order": {
      const options: OrderOptions = {
        side: choice(v.side ?? "buy", ["buy", "sell"] as const, "--side"),
        reduceOnly: v["reduce-only"] === true,
      };
      if (v.price !== undefined) options.price = v.price;
      if (v.quantity !== undefined) options.quantity = v.quantity;
      if (v["position-side"] !== undefined) {
        options.positionSide = choice(
          v["position-side"],
          ["long", "short"] as const,
          "--position-side",
        );
      }
      result = await placeOrder(client, market, options, v.execute === true);
      break;
    }
    case "status":
      result = orderSummary(
        await orderStatus(
          createDemoAccountClient(),
          market,
          clientId(v["client-id"]),
        ),
      );
      break;
    case "amend": {
      const amendment: { price?: string; quantity?: string } = {};
      if (v.price !== undefined) amendment.price = v.price;
      if (v.quantity !== undefined) amendment.quantity = v.quantity;
      result = await changeOrder(
        createDemoAccountClient(),
        market,
        clientId(v["client-id"]),
        v.execute === true,
        amendment,
      );
      break;
    }
    case "cancel":
      result = await changeOrder(
        createDemoAccountClient(),
        market,
        clientId(v["client-id"]),
        v.execute === true,
      );
      break;
    case "watch": {
      const output = await watch(
        market,
        integer(v.seconds ?? "15", "--seconds", 1, 86400),
        v.private === true,
      );
      if (output.errors.length) process.exitCode = 1;
      result = output;
      break;
    }
    case "serve": {
      const server = await serve(
        client,
        integer(v.port ?? "8080", "--port", 1, 65535),
      );
      const stop = () => server.close(() => process.exit(0));
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
      return;
    }
  }

  let output: string;
  if (format === "csv") {
    let rows: readonly object[];
    if (Array.isArray(result)) rows = result as object[];
    else if (isRecord(result) && Array.isArray(result.items)) {
      rows = result.items as object[];
      if (result.complete === false) {
        console.error("Bitget returned fewer candles than requested.");
      }
    } else if (isRecord(result) && Array.isArray(result.balances)) {
      rows = result.balances as object[];
    } else {
      throw new Error("Cannot export this result as CSV.");
    }
    output = toCsv(rows);
  } else {
    output = JSON.stringify(result, null, 2) + "\n";
  }
  if (v.out) {
    await writeFile(v.out, output, {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    });
    console.error("Wrote " + v.out + ".");
  } else {
    process.stdout.write(output);
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch((error: unknown) => {
    console.error(describeError(error));
    process.exit(1);
  });
}
