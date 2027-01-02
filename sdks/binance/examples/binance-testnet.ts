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
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
  CoinMClient,
  MainClient,
  USDMClient,
  WebsocketAPIClient,
  WebsocketClient,
  WS_KEY_MAP,
  roundToStepSize,
  roundToTickSize,
  type FuturesSymbolFilter,
  type GetOrderParams,
  type NewFuturesOrderParams,
  type NewSpotOrderParams,
  type PositionSide,
  type RestClientOptions,
  type SymbolFilter,
  type WSClientConfigurableOptions,
} from "binance";

export type Product = "spot" | "usdm" | "coinm";
export type TestEnvironment = "testnet" | "demo";
type Environment = TestEnvironment | "production";

export interface Target {
  product: Product;
  environment: TestEnvironment;
  symbol: string;
}

export interface PreviewInput extends Target {
  value: number;
  offsetPercent: number;
}

interface Market {
  environment: Environment;
  product: Product;
  symbol: string;
  status: string;
  baseAsset: string;
  quoteAsset: string;
  bid: number;
  ask: number;
  spreadPercent: number;
  clockOffsetMs: number;
  contractSize?: number;
  filters: Array<SymbolFilter | FuturesSymbolFilter>;
}

export interface Preview {
  target: Target;
  bid: number;
  ask: number;
  price: number;
  quantity: number;
  value: number;
  valueUnit: "quote" | "base";
}

export interface SavedOrder {
  target: Target;
  clientOrderIds: string[];
  price: number;
  quantity: number;
  positionSide?: PositionSide;
}

interface OrderState {
  clientOrderId: string;
  orderId: number | string;
  status: string;
  price: number;
  quantity: number;
  executedQuantity: number;
}

type Clients =
  | { product: "spot"; client: MainClient }
  | { product: "usdm"; client: USDMClient }
  | { product: "coinm"; client: CoinMClient };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function errorDetails(error: unknown): {
  message: string;
  code?: string;
  httpStatus?: string;
} {
  if (!isRecord(error)) return { message: String(error) };
  const response = isRecord(error.response) ? error.response : undefined;
  const data = response && isRecord(response.data) ? response.data : undefined;
  const body = isRecord(error.body) ? error.body : undefined;
  const code = error.code ?? body?.code ?? data?.code;
  const status = response?.status ?? error.status;
  const message =
    typeof error.message === "string"
      ? error.message
      : typeof body?.msg === "string"
        ? body.msg
        : "Binance request failed.";
  return {
    message,
    ...(code !== undefined ? { code: String(code) } : {}),
    ...(status !== undefined ? { httpStatus: String(status) } : {}),
  };
}

export function describeError(error: unknown): string {
  const { message, code, httpStatus } = errorDetails(error);
  const details = [
    code !== undefined ? "code " + code : "",
    httpStatus !== undefined ? "HTTP " + httpStatus : "",
  ].filter(Boolean);
  return details.length ? message + " (" + details.join(", ") + ")" : message;
}

export function parseProduct(value: string): Product {
  if (value === "spot" || value === "usdm" || value === "coinm") return value;
  throw new Error("--product must be spot, usdm or coinm.");
}

export function createTarget(
  product: Product,
  environment?: string,
  symbol?: string,
): Target {
  const env = environment ?? (product === "spot" ? "testnet" : "demo");
  if (env !== "testnet" && env !== "demo") {
    throw new Error(
      "--env must be testnet or demo. This program does not trade in production.",
    );
  }
  if (product !== "spot" && env !== "demo") {
    throw new Error(
      "Use --env demo and Binance Demo Trading credentials for USD-M and COIN-M Futures.",
    );
  }
  const pair = (
    symbol ?? (product === "coinm" ? "BTCUSD_PERP" : "BTCUSDT")
  ).toUpperCase();
  if (!/^[A-Z0-9_]+$/.test(pair)) throw new Error("Invalid symbol.");
  return { product, environment: env, symbol: pair };
}

function flags(environment: Environment) {
  return {
    testnet: environment === "testnet",
    demoTrading: environment === "demo",
  };
}

export function credentialNames(
  product: Product,
  environment: TestEnvironment,
) {
  const prefix =
    "BINANCE_" + product.toUpperCase() + "_" + environment.toUpperCase();
  return { key: prefix + "_API_KEY", secret: prefix + "_API_SECRET" };
}

function privateCredentials(target: Target) {
  const names = credentialNames(target.product, target.environment);
  const api_key = process.env[names.key];
  const api_secret = process.env[names.secret];
  if (!api_key || !api_secret) {
    throw new Error("Set " + names.key + " and " + names.secret + ".");
  }
  return { ...flags(target.environment), api_key, api_secret };
}

function connect(product: Product, options: RestClientOptions): Clients {
  const request = { timeout: 10_000 };
  switch (product) {
    case "spot":
      return { product, client: new MainClient(options, request) };
    case "usdm":
      return { product, client: new USDMClient(options, request) };
    case "coinm":
      return { product, client: new CoinMClient(options, request) };
  }
}

function publicClients(product: Product, environment: Environment): Clients {
  return connect(product, flags(environment));
}

function privateClients(target: Target): Clients {
  return connect(target.product, privateCredentials(target));
}

export async function market(
  product: Product,
  environment: Environment,
  symbol: string,
): Promise<Market> {
  const connection = publicClients(product, environment);
  let definition:
    | {
        status: string;
        baseAsset: string;
        quoteAsset: string;
        filters: Array<SymbolFilter | FuturesSymbolFilter>;
        contractSize?: number;
      }
    | undefined;
  let book:
    | Awaited<ReturnType<MainClient["getOrderBook"]>>
    | Awaited<ReturnType<USDMClient["getOrderBook"]>>;

  if (connection.product === "spot") {
    const info = await connection.client.getExchangeInfo({ symbol });
    definition = info.symbols?.find((item) => item.symbol === symbol);
    book = await connection.client.getOrderBook({ symbol, limit: 5 });
  } else if (connection.product === "usdm") {
    const info = await connection.client.getExchangeInfo();
    definition = info.symbols.find((item) => item.symbol === symbol);
    book = await connection.client.getOrderBook({ symbol, limit: 5 });
  } else {
    const info = await connection.client.getExchangeInfo();
    const item = info.symbols.find((entry) => entry.symbol === symbol);
    if (item) definition = { ...item, status: item.contractStatus };
    book = await connection.client.getOrderBook({ symbol, limit: 5 });
  }
  if (!definition) {
    throw new Error(
      symbol + " is not listed for " + product + " in " + environment + ".",
    );
  }

  const startTime = Date.now();
  const serverTime = await connection.client.getServerTime();
  const endTime = Date.now();
  const firstBid = book.bids[0];
  const firstAsk = book.asks[0];
  if (!firstBid || !firstAsk)
    throw new Error("The order book has no bids or asks.");
  const bid = Number(firstBid[0]);
  const ask = Number(firstAsk[0]);
  if (!(bid > 0) || !(ask > 0))
    throw new Error("The order book contains an invalid price.");

  return {
    environment,
    product,
    symbol,
    status: definition.status,
    baseAsset: definition.baseAsset,
    quoteAsset: definition.quoteAsset,
    bid,
    ask,
    spreadPercent: ((ask - bid) / ((ask + bid) / 2)) * 100,
    clockOffsetMs: Math.round(serverTime - (startTime + endTime) / 2),
    ...(definition.contractSize !== undefined
      ? { contractSize: definition.contractSize }
      : {}),
    filters: definition.filters,
  };
}

function filterValue(
  filters: Market["filters"],
  type: string,
  field: string,
): number | undefined {
  for (const filter of filters) {
    if (filter.filterType === type) {
      const values: unknown = filter;
      if (isRecord(values) && values[field] !== undefined) {
        const value = Number(values[field]);
        if (!Number.isFinite(value))
          throw new Error("Invalid " + type + " filter.");
        return value;
      }
    }
  }
  return undefined;
}

export function summary(data: Market) {
  const notionalType = data.filters.some((f) => f.filterType === "NOTIONAL")
    ? "NOTIONAL"
    : "MIN_NOTIONAL";
  return {
    environment: data.environment,
    product: data.product,
    symbol: data.symbol,
    status: data.status,
    bid: data.bid,
    ask: data.ask,
    spreadPercent: Number(data.spreadPercent.toFixed(6)),
    tickSize: filterValue(data.filters, "PRICE_FILTER", "tickSize") ?? 0,
    stepSize: filterValue(data.filters, "LOT_SIZE", "stepSize") ?? 0,
    minQuantity: filterValue(data.filters, "LOT_SIZE", "minQty") ?? 0,
    minNotional:
      filterValue(
        data.filters,
        notionalType,
        notionalType === "NOTIONAL"
          ? "minNotional"
          : data.product === "usdm"
            ? "notional"
            : "minNotional",
      ) ?? 0,
    ...(data.contractSize !== undefined
      ? { usdPerContract: data.contractSize }
      : {}),
    clockOffsetMs: data.clockOffsetMs,
  };
}

export async function compare(product: Product, symbol: string) {
  const environments: TestEnvironment[] =
    product === "spot" ? ["testnet", "demo"] : ["demo"];
  const production = await market(product, "production", symbol).then(
    (data) => ({ data }),
    (error: unknown) => ({ error: describeError(error) }),
  );
  const rows: Array<Record<string, unknown>> = [];
  if ("data" in production) rows.push(summary(production.data));
  else
    rows.push({
      environment: "production",
      product,
      symbol,
      error: production.error,
    });
  const results = await Promise.all(
    environments.map(async (environment) => {
      try {
        const data = await market(product, environment, symbol);
        const row = summary(data);
        if ("data" in production) {
          return {
            ...row,
            bidDifferencePercent: Number(
              (
                ((data.bid - production.data.bid) / production.data.bid) *
                100
              ).toFixed(4),
            ),
          };
        }
        return row;
      } catch (error) {
        return { environment, product, symbol, error: describeError(error) };
      }
    }),
  );
  return [...rows, ...results];
}

function multiples(value: number, step: number): boolean {
  if (step === 0) return true;
  const ratio = value / step;
  return Math.abs(ratio - Math.round(ratio)) < 1e-5;
}

export function validatePriceAndQuantity(
  data: Market,
  price: number,
  quantity: number,
): { value: number; valueUnit: "quote" | "base" } {
  if (data.status !== "TRADING") {
    throw new Error(data.symbol + " is " + data.status + ".");
  }
  if (
    !(price > 0) ||
    !(quantity > 0) ||
    !Number.isFinite(price) ||
    !Number.isFinite(quantity)
  ) {
    throw new Error("Price and quantity must be positive finite numbers.");
  }
  const f = data.filters;
  const tick = filterValue(f, "PRICE_FILTER", "tickSize") ?? 0;
  const step = filterValue(f, "LOT_SIZE", "stepSize") ?? 0;
  const minPrice = filterValue(f, "PRICE_FILTER", "minPrice") ?? 0;
  const maxPrice = filterValue(f, "PRICE_FILTER", "maxPrice") ?? 0;
  const minQty = filterValue(f, "LOT_SIZE", "minQty") ?? 0;
  const maxQty = filterValue(f, "LOT_SIZE", "maxQty") ?? 0;
  if (!multiples(price, tick))
    throw new Error("Price is not a multiple of tick size " + tick + ".");
  if (!multiples(quantity, step))
    throw new Error("Quantity is not a multiple of step size " + step + ".");
  if (price < minPrice || (maxPrice > 0 && price > maxPrice)) {
    throw new Error("Price is outside PRICE_FILTER limits.");
  }
  if (quantity < minQty || (maxQty > 0 && quantity > maxQty)) {
    throw new Error("Quantity is outside LOT_SIZE limits.");
  }
  const coinm = data.product === "coinm";
  const value = coinm
    ? (quantity * (data.contractSize ?? 0)) / price
    : price * quantity;
  const limits = summary(data);
  const maxNotional =
    filterValue(f, "NOTIONAL", "maxNotional") ??
    filterValue(f, "MIN_NOTIONAL", "maxNotional") ??
    0;
  if (!coinm && value < limits.minNotional) {
    throw new Error(
      "Order value is below the minimum of " +
        limits.minNotional +
        ". Increase --value.",
    );
  }
  if (!coinm && maxNotional > 0 && value > maxNotional) {
    throw new Error("Order value exceeds the maximum of " + maxNotional + ".");
  }
  return { value, valueUnit: coinm ? "base" : "quote" };
}

export function calculatePreview(input: PreviewInput, data: Market): Preview {
  const { value, offsetPercent } = input;
  if (!(value > 0) || !Number.isFinite(value))
    throw new Error("--value must be positive.");
  if (!(offsetPercent > 0 && offsetPercent <= 5)) {
    throw new Error(
      "--offset must be greater than 0 and no more than 5 percent.",
    );
  }
  const rules = summary(data);
  const price = roundToTickSize(
    data.bid * (1 - offsetPercent / 100),
    String(rules.tickSize),
  );
  const rawQuantity =
    input.product === "coinm"
      ? value / (data.contractSize ?? NaN)
      : value / price;
  const quantity = roundToStepSize(rawQuantity, String(rules.stepSize));
  const { product, environment, symbol } = input;
  return {
    target: { product, environment, symbol },
    bid: data.bid,
    ask: data.ask,
    price,
    quantity,
    ...validatePriceAndQuantity(data, price, quantity),
  };
}

export async function preview(input: PreviewInput): Promise<Preview> {
  return calculatePreview(
    input,
    await market(input.product, input.environment, input.symbol),
  );
}

export async function account(target: Target) {
  const connection = privateClients(target);
  if (connection.product === "spot") {
    const [info, orders] = await Promise.all([
      connection.client.getAccountInformation({ omitZeroBalances: true }),
      connection.client.getOpenOrders({ symbol: target.symbol }),
    ]);
    return {
      target,
      canTrade: info.canTrade,
      balances: info.balances
        .filter((b) => Number(b.free) !== 0 || Number(b.locked) !== 0)
        .map((b) => ({ asset: b.asset, free: b.free, locked: b.locked })),
      positions: [],
      openOrders: orders.map((o) => normalise(o)),
    };
  }
  const client = connection.client;
  const balances =
    connection.product === "usdm"
      ? await connection.client.getBalanceV3()
      : await connection.client.getBalance();
  const positions =
    connection.product === "usdm"
      ? await connection.client.getPositions({ symbol: target.symbol })
      : (await connection.client.getPositions()).filter(
          (p) => p.symbol === target.symbol,
        );
  const [mode, orders] = await Promise.all([
    client.getCurrentPositionMode(),
    client.getAllOpenOrders({ symbol: target.symbol }),
  ]);
  return {
    target,
    positionMode: mode.dualSidePosition ? "hedge" : "one-way",
    balances: balances
      .filter((b) => Number(b.balance) !== 0)
      .map((b) => ({
        asset: b.asset,
        balance: b.balance,
        available: b.availableBalance,
      })),
    positions: positions
      .filter((p) => Number(p.positionAmt) !== 0)
      .map((p) => ({
        symbol: p.symbol,
        side: p.positionSide,
        quantity: p.positionAmt,
        entryPrice: p.entryPrice,
        unrealisedProfit: p.unRealizedProfit,
      })),
    openOrders: orders.map((o) => normalise(o)),
  };
}

function normalise(order: {
  clientOrderId?: string;
  origClientOrderId?: string;
  orderId: number | string;
  status: string;
  price: string | number;
  origQty: string | number;
  executedQty: string | number;
}): OrderState {
  return {
    clientOrderId: order.origClientOrderId ?? order.clientOrderId ?? "",
    orderId: order.orderId,
    status: order.status,
    price: Number(order.price),
    quantity: Number(order.origQty),
    executedQuantity: Number(order.executedQty),
  };
}

function terminal(order: OrderState): boolean {
  return [
    "FILLED",
    "CANCELED",
    "REJECTED",
    "EXPIRED",
    "EXPIRED_IN_MATCH",
  ].includes(order.status);
}

async function getOrder(
  connection: Clients,
  symbol: string,
  clientOrderId: string,
): Promise<OrderState | undefined> {
  const params: GetOrderParams = { symbol, origClientOrderId: clientOrderId };
  try {
    return normalise(await connection.client.getOrder(params));
  } catch (error) {
    const details = errorDetails(error);
    if (details.code === "-2013") return undefined;
    throw error;
  }
}

async function allStates(connection: Clients, saved: SavedOrder) {
  const states: Array<{ clientOrderId: string; order: OrderState | null }> = [];
  for (const clientOrderId of saved.clientOrderIds) {
    const order = await getOrder(
      connection,
      saved.target.symbol,
      clientOrderId,
    );
    states.push({ clientOrderId, order: order ?? null });
  }
  return states;
}

function spotOrder(
  target: Target,
  price: number,
  quantity: number,
  clientOrderId?: string,
): NewSpotOrderParams<"LIMIT"> {
  return {
    symbol: target.symbol,
    side: "BUY",
    type: "LIMIT",
    timeInForce: "GTC",
    price: String(price),
    quantity: String(quantity),
    ...(clientOrderId ? { newClientOrderId: clientOrderId } : {}),
  };
}

function futureOrder(
  target: Target,
  price: number,
  quantity: number,
  positionSide: PositionSide,
  clientOrderId?: string,
): NewFuturesOrderParams {
  return {
    symbol: target.symbol,
    side: "BUY",
    positionSide,
    type: "LIMIT",
    timeInForce: "GTX",
    price,
    quantity,
    ...(clientOrderId ? { newClientOrderId: clientOrderId } : {}),
  };
}

async function positionFor(connection: Clients): Promise<PositionSide> {
  if (connection.product === "spot") return "BOTH";
  const mode = await connection.client.getCurrentPositionMode();
  return mode.dualSidePosition ? "LONG" : "BOTH";
}

export async function validateOnExchange(input: PreviewInput) {
  const order = await preview(input);
  const connection = privateClients(input);
  if (connection.product === "spot") {
    await connection.client.testNewOrder(
      spotOrder(inputTarget(input), order.price, order.quantity),
    );
  } else if (connection.product === "usdm") {
    await connection.client.testOrder(
      futureOrder(
        order.target,
        order.price,
        order.quantity,
        await positionFor(connection),
      ),
    );
  } else {
    throw new Error(
      "Signed order validation is available for Spot and USD-M. Use preview for COIN-M.",
    );
  }
  return { validated: true, ...order };
}

function inputTarget(input: Target): Target {
  const { product, environment, symbol } = input;
  return { product, environment, symbol };
}

export function defaultFile(target: Target): string {
  return (
    "binance-" +
    target.product +
    "-" +
    target.environment +
    "-" +
    target.symbol +
    ".json"
  );
}

function sameTarget(a: Target, b: Target): boolean {
  return (
    a.product === b.product &&
    a.environment === b.environment &&
    a.symbol === b.symbol
  );
}

export function loadOrder(file: string, target: Target): SavedOrder {
  const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (
    !isRecord(parsed) ||
    !isRecord(parsed.target) ||
    typeof parsed.target.product !== "string" ||
    typeof parsed.target.environment !== "string" ||
    typeof parsed.target.symbol !== "string" ||
    !Array.isArray(parsed.clientOrderIds) ||
    parsed.clientOrderIds.length === 0 ||
    !parsed.clientOrderIds.every(
      (id) => typeof id === "string" && id.length > 0,
    ) ||
    typeof parsed.price !== "number" ||
    typeof parsed.quantity !== "number"
  ) {
    throw new Error("Invalid order record in " + file + ".");
  }
  const stored = createTarget(
    parseProduct(parsed.target.product),
    parsed.target.environment,
    parsed.target.symbol,
  );
  if (!sameTarget(stored, target)) {
    throw new Error(
      "The saved order belongs to a different product, environment or symbol.",
    );
  }
  const side = parsed.positionSide;
  if (
    side !== undefined &&
    side !== "BOTH" &&
    side !== "LONG" &&
    side !== "SHORT"
  ) {
    throw new Error("Invalid position side in " + file + ".");
  }
  return {
    target: stored,
    clientOrderIds: parsed.clientOrderIds as string[],
    price: parsed.price,
    quantity: parsed.quantity,
    ...(side !== undefined ? { positionSide: side } : {}),
  };
}

function saveOrder(file: string, saved: SavedOrder, initial = false): void {
  const content = JSON.stringify(saved, null, 2) + "\n";
  if (initial) {
    writeFileSync(file, content, { flag: "wx", mode: 0o600 });
    return;
  }
  const temporary = file + ".tmp";
  writeFileSync(temporary, content, { mode: 0o600 });
  renameSync(temporary, file);
}

async function locked<T>(file: string, action: () => Promise<T>): Promise<T> {
  const lock = file + ".lock";
  let descriptor: number;
  try {
    descriptor = openSync(lock, "wx", 0o600);
  } catch (error) {
    if (isRecord(error) && error.code === "EEXIST") {
      throw new Error(
        "Another command is using " +
          file +
          ". If no command is running, remove " +
          lock +
          ".",
      );
    }
    throw error;
  }
  try {
    return await action();
  } finally {
    closeSync(descriptor);
    unlinkSync(lock);
  }
}

export async function status(target: Target, file: string) {
  const saved = loadOrder(file, target);
  return { saved, orders: await allStates(privateClients(target), saved) };
}

async function placeLocked(
  input: PreviewInput,
  file: string,
): Promise<OrderState> {
  const target = inputTarget(input);
  if (existsSync(file)) {
    throw new Error(
      file + " already exists. Check its status before using a new --file.",
    );
  }
  const connection = privateClients(target);
  const order = await preview(input);
  const positionSide = await positionFor(connection);
  const accountState = await account(target);
  if (connection.product === "spot") {
    if ("canTrade" in accountState && !accountState.canTrade) {
      throw new Error("This Spot account cannot trade.");
    }
    const data = await market(
      target.product,
      target.environment,
      target.symbol,
    );
    const balance = accountState.balances.find(
      (b) => b.asset === data.quoteAsset,
    );
    if (
      !balance ||
      !("free" in balance) ||
      Number(balance.free) < order.value
    ) {
      throw new Error(
        "Insufficient free " + data.quoteAsset + " for this Spot order.",
      );
    }
  }

  const clientOrderId = connection.client.generateNewOrderId();
  const saved: SavedOrder = {
    target,
    clientOrderIds: [clientOrderId],
    price: order.price,
    quantity: order.quantity,
    ...(connection.product !== "spot" ? { positionSide } : {}),
  };
  saveOrder(file, saved, true);
  try {
    if (connection.product === "spot") {
      await connection.client.submitNewOrder(
        spotOrder(target, order.price, order.quantity, clientOrderId),
      );
    } else {
      await connection.client.submitNewOrder(
        futureOrder(
          target,
          order.price,
          order.quantity,
          positionSide,
          clientOrderId,
        ),
      );
    }
  } catch (error) {
    throw new Error(
      describeError(error) +
        ". Check status with --file " +
        file +
        " before placing another order.",
    );
  }
  const state = await getOrder(connection, target.symbol, clientOrderId);
  if (!state)
    throw new Error(
      "Order submitted, but its status is not available yet. Check " +
        file +
        ".",
    );
  return state;
}

export function place(input: PreviewInput, file: string) {
  return locked(file, () => placeLocked(input, file));
}

async function amendLocked(target: Target, file: string): Promise<OrderState> {
  const saved = loadOrder(file, target);
  const connection = privateClients(target);
  const states = await allStates(connection, saved);
  const last = states[states.length - 1];
  if (!last?.order) {
    throw new Error(
      "The latest saved order was not found. Check all orders with status.",
    );
  }
  if (last.order.status !== "NEW") {
    throw new Error(
      "Only an unfilled NEW order can be changed. Current status: " +
        last.order.status +
        ".",
    );
  }
  const data = await market(target.product, target.environment, target.symbol);
  const tick = summary(data).tickSize;
  const price = roundToTickSize(
    Math.min(last.order.price * 0.995, data.bid * 0.995),
    String(tick),
  );
  validatePriceAndQuantity(data, price, saved.quantity);

  let currentId = last.clientOrderId;
  if (connection.product === "spot") {
    currentId = connection.client.generateNewOrderId();
    saveOrder(file, {
      ...saved,
      clientOrderIds: [...saved.clientOrderIds, currentId],
      price,
    });
    await connection.client.replaceOrder({
      ...spotOrder(target, price, saved.quantity, currentId),
      cancelReplaceMode: "STOP_ON_FAILURE",
      cancelOrigClientOrderId: last.clientOrderId,
      cancelRestrictions: "ONLY_NEW",
    });
  } else {
    await connection.client.modifyOrder({
      symbol: target.symbol,
      origClientOrderId: currentId,
      side: "BUY",
      price,
      quantity: saved.quantity,
    });
    saveOrder(file, { ...saved, price });
  }
  const updated = await getOrder(connection, target.symbol, currentId);
  if (!updated) throw new Error("Changed order was not found. Run status.");
  return updated;
}

export function amend(target: Target, file: string) {
  return locked(file, () => amendLocked(target, file));
}

async function cancelLocked(target: Target, file: string) {
  const saved = loadOrder(file, target);
  const connection = privateClients(target);
  const states = await allStates(connection, saved);
  for (const state of states) {
    if (state.order && !terminal(state.order)) {
      try {
        await connection.client.cancelOrder({
          symbol: target.symbol,
          origClientOrderId: state.clientOrderId,
        });
      } catch (error) {
        const current = await getOrder(
          connection,
          target.symbol,
          state.clientOrderId,
        );
        if (!current || !terminal(current)) throw error;
      }
    }
  }
  const orders = await allStates(connection, saved);
  if (orders.some((o) => !o.order || !terminal(o.order))) {
    throw new Error(
      "One or more saved orders have no final status. Run status and check the Binance account.",
    );
  }
  return { target, orders };
}

export function cancel(target: Target, file: string) {
  return locked(file, () => cancelLocked(target, file));
}

async function cycleLocked(input: PreviewInput, file: string) {
  const target = inputTarget(input);
  const controller = new AbortController();
  const interrupt = () => controller.abort();
  const existed = existsSync(file);
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);
  try {
    let placed: OrderState;
    try {
      placed = await placeLocked(input, file);
    } catch (error) {
      if (!existed && existsSync(file)) {
        try {
          await cancelLocked(target, file);
        } catch (cleanupError) {
          throw new Error(
            describeError(error) + " Cleanup: " + describeError(cleanupError),
          );
        }
      }
      throw error;
    }
    const result: {
      placed: OrderState;
      changed?: OrderState;
      final?: Awaited<ReturnType<typeof cancelLocked>>;
    } = { placed };
    try {
      if (!controller.signal.aborted && placed.status === "NEW") {
        await sleep(1_000, undefined, { signal: controller.signal });
        result.changed = await amendLocked(target, file);
      }
      if (!controller.signal.aborted) {
        await sleep(1_000, undefined, { signal: controller.signal });
      }
    } catch (error) {
      if (!controller.signal.aborted) throw error;
    } finally {
      result.final = await cancelLocked(target, file);
    }
    return result;
  } finally {
    process.removeListener("SIGINT", interrupt);
    process.removeListener("SIGTERM", interrupt);
  }
}

export function cycle(input: PreviewInput, file: string) {
  return locked(file, () => cycleLocked(input, file));
}

export async function stream(
  target: Target,
  seconds: number,
  includePrivate: boolean,
): Promise<{ publicUpdates: number; privateUpdates: number }> {
  const options: WSClientConfigurableOptions = {
    ...flags(target.environment),
    ...(includePrivate ? privateCredentials(target) : {}),
    beautify: false,
  };
  if (includePrivate && target.product !== "spot") {
    options.restOptions = privateCredentials(target);
  }
  const publicWs = new WebsocketClient({
    ...flags(target.environment),
    beautify: false,
  });
  const spotApi =
    includePrivate && target.product === "spot"
      ? new WebsocketAPIClient(options)
      : undefined;
  const privateWs = includePrivate
    ? spotApi
      ? spotApi.getWSClient()
      : new WebsocketClient(options)
    : undefined;

  let publicUpdates = 0;
  let privateUpdates = 0;
  let finished = false;
  await new Promise<void>((done, reject) => {
    let failure: Error | undefined;
    const finish = (error?: Error) => {
      if (finished) return;
      finished = true;
      failure = error;
      cleanup();
      if (failure) reject(failure);
      else done();
    };
    const onInterrupt = () => finish();
    const timer = setTimeout(() => finish(), seconds * 1_000);
    const cleanup = () => {
      clearTimeout(timer);
      process.removeListener("SIGINT", onInterrupt);
      process.removeListener("SIGTERM", onInterrupt);
    };
    process.once("SIGINT", onInterrupt);
    process.once("SIGTERM", onInterrupt);

    publicWs.on("message", (message: unknown) => {
      if (finished || !isRecord(message)) return;
      const bids = Array.isArray(message.bids)
        ? message.bids
        : Array.isArray(message.b)
          ? message.b
          : undefined;
      const asks = Array.isArray(message.asks)
        ? message.asks
        : Array.isArray(message.a)
          ? message.a
          : undefined;
      if (!bids || !asks) return;
      publicUpdates++;
      console.log(
        JSON.stringify({
          type: "order book",
          ...target,
          bid: bids[0] ?? null,
          ask: asks[0] ?? null,
        }),
      );
    });

    privateWs?.on("message", (message: unknown) => {
      if (finished || !isRecord(message)) return;
      const event = isRecord(message.event) ? message.event : message;
      if (event.e === "executionReport") {
        privateUpdates++;
        if (event.s === target.symbol) {
          console.log(
            JSON.stringify({
              type: "order",
              ...target,
              clientOrderId: event.C || event.c,
              status: event.X,
              executedQuantity: event.z,
            }),
          );
        }
      } else if (event.e === "ORDER_TRADE_UPDATE" && isRecord(event.o)) {
        privateUpdates++;
        const order = event.o;
        if (order.s === target.symbol) {
          console.log(
            JSON.stringify({
              type: "order",
              ...target,
              clientOrderId: order.c,
              status: order.X,
              executedQuantity: order.z,
            }),
          );
        }
      } else if (
        event.e === "ACCOUNT_UPDATE" ||
        event.e === "outboundAccountPosition" ||
        event.e === "balanceUpdate"
      ) {
        privateUpdates++;
        console.log(
          JSON.stringify({ type: "account", ...target, event: event.e }),
        );
      } else if (
        event.e === "listenKeyExpired" ||
        event.e === "eventStreamTerminated"
      ) {
        finish(
          new Error("Account stream ended. Run status to check saved orders."),
        );
      }
    });

    const clients = privateWs ? [publicWs, privateWs] : [publicWs];
    for (const client of clients) {
      client.on("exception", (error: unknown) => {
        finish(new Error("WebSocket error: " + describeError(error)));
      });
      client.on("reconnected", () => {
        console.error(
          "WebSocket reconnected. Run status to check for missed order updates.",
        );
      });
    }

    const subscribe = async () => {
      const symbol = target.symbol.toLowerCase();
      if (target.product === "spot") {
        await publicWs.subscribeSpotPartialBookDepth(symbol, 5);
      } else {
        await publicWs.subscribePartialBookDepths(
          symbol,
          5,
          500,
          target.product,
        );
      }
      if (finished) return;
      if (spotApi) await spotApi.subscribeUserDataStream(WS_KEY_MAP.mainWSAPI);
      else if (privateWs && target.product === "usdm") {
        await privateWs.subscribeUsdFuturesUserDataStream();
      } else if (privateWs && target.product === "coinm") {
        await privateWs.subscribeCoinFuturesUserDataStream();
      }
    };
    void subscribe().catch((error: unknown) =>
      finish(
        new Error("WebSocket subscription failed: " + describeError(error)),
      ),
    );
  }).finally(async () => {
    publicWs.closeAll(true);
    if (spotApi) await spotApi.disconnectAll();
    else privateWs?.closeAll(true);
  });
  return { publicUpdates, privateUpdates };
}

function positive(value: string, name: string): number {
  const number = Number(value);
  if (!value.trim() || !Number.isFinite(number) || number <= 0) {
    throw new Error(name + " must be a positive number.");
  }
  return number;
}

const usage = `Usage: node binance-testnet.ts <compare|snapshot|preview|validate|account|cycle|place|amend|status|cancel|stream> [--product spot|usdm|coinm] [--env testnet|demo] [--symbol BTCUSDT] [--value 200] [--offset 2] [--file order.json] [--seconds 10] [--private] [--send]`;

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      product: { type: "string", default: "spot" },
      env: { type: "string" },
      symbol: { type: "string" },
      value: { type: "string", default: "200" },
      offset: { type: "string", default: "2" },
      file: { type: "string" },
      seconds: { type: "string", default: "10" },
      private: { type: "boolean", default: false },
      send: { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
  });
  if (values.help) {
    console.log(usage);
    return;
  }
  if (positionals.length > 1) throw new Error(usage);
  const command = positionals[0] ?? "preview";
  const target = createTarget(
    parseProduct(values.product),
    values.env,
    values.symbol,
  );
  const file = values.file ?? defaultFile(target);
  const input: PreviewInput = {
    ...target,
    value: positive(values.value, "--value"),
    offsetPercent: positive(values.offset, "--offset"),
  };
  const print = (value: unknown) => console.log(JSON.stringify(value, null, 2));

  switch (command) {
    case "compare": {
      const rows = await compare(target.product, target.symbol);
      console.table(rows);
      if (rows.some((row) => "error" in row)) process.exitCode = 1;
      return;
    }
    case "snapshot":
      print(
        summary(
          await market(target.product, target.environment, target.symbol),
        ),
      );
      return;
    case "preview":
      print(await preview(input));
      return;
    case "validate":
      print(await validateOnExchange(input));
      return;
    case "account":
      print(await account(target));
      return;
    case "status":
      print(await status(target, file));
      return;
    case "place":
    case "cycle":
      if (!values.send)
        print({
          message: "Preview only. Add --send to send the test order.",
          ...(await preview(input)),
        });
      else
        print(
          command === "place"
            ? await place(input, file)
            : await cycle(input, file),
        );
      return;
    case "amend":
    case "cancel":
      if (!values.send)
        print({
          message: "Preview only. Add --send to change the test order.",
          ...loadOrder(file, target),
        });
      else
        print(
          command === "amend"
            ? await amend(target, file)
            : await cancel(target, file),
        );
      return;
    case "stream": {
      const seconds = positive(values.seconds, "--seconds");
      if (seconds > 3600) throw new Error("--seconds must be at most 3600.");
      const result = await stream(target, seconds, values.private);
      print(result);
      if (result.publicUpdates === 0) process.exitCode = 1;
      return;
    }
    default:
      throw new Error(usage);
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().then(
    () => process.exit(process.exitCode ?? 0),
    (error: unknown) => {
      console.error(describeError(error));
      process.exit(1);
    },
  );
}
