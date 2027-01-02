import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  CBAdvancedTradeClient,
  WebsocketClient,
  WS_KEY_MAP,
  type GetAdvTradePublicProductCandlesRequest,
  type GetAdvTradePublicProductsRequest,
  type PreviewAdvTradeOrderRequest,
  type SubmitAdvTradeOrderRequest,
  type UpdateAdvTradeOrderRequest,
} from "coinbase-api";

type AwaitedMethod<K extends keyof CBAdvancedTradeClient> = Awaited<
  ReturnType<
    Extract<CBAdvancedTradeClient[K], (...args: any[]) => Promise<unknown>>
  >
>;

export type Product = AwaitedMethod<"getPublicProduct">;
type Account = AwaitedMethod<"getAccounts">["accounts"][number];
type Order = AwaitedMethod<"getOrder">["order"];
type Fill = AwaitedMethod<"getFills">["fills"][number];
type Candle = AwaitedMethod<"getPublicProductCandles">["candles"][number];
type OrderConfiguration = PreviewAdvTradeOrderRequest["order_configuration"];
type Granularity = GetAdvTradePublicProductCandlesRequest["granularity"];
export type Environment = "sandbox" | "production";

export interface Page<T> {
  items: T[];
  complete: boolean;
}

function credentials() {
  const apiKey = process.env.COINBASE_API_KEY;
  const secret = process.env.COINBASE_API_SECRET;
  if (!apiKey || !secret) {
    throw new Error(
      "Set COINBASE_API_KEY and COINBASE_API_SECRET for production account requests.",
    );
  }
  return { apiKey, apiSecret: secret.replace(/\\n/g, "\n") };
}

export function createAccountClient(
  environment: Environment = "sandbox",
): CBAdvancedTradeClient {
  // The static sandbox never receives production credentials.
  return environment === "sandbox"
    ? new CBAdvancedTradeClient({ useSandbox: true })
    : new CBAdvancedTradeClient(credentials());
}

export function describeError(error: unknown): string {
  if (error && typeof error === "object") {
    const e = error as { code?: unknown; message?: unknown; body?: unknown };
    const parts: string[] = [];
    if (typeof e.message === "string") {
      if (
        (typeof e.code === "number" || typeof e.code === "string") &&
        !e.message.startsWith(String(e.code) + ":")
      ) {
        parts.push(String(e.code));
      }
      parts.push(e.message);
    } else if (typeof e.code === "number" || typeof e.code === "string") {
      parts.push(String(e.code));
    }
    if (e.body && typeof e.body === "object") {
      const body = e.body as Record<string, unknown>;
      for (const key of ["error", "message", "error_details"]) {
        const value = body[key];
        if (typeof value === "string" && !parts.includes(value))
          parts.push(value);
      }
    } else if (typeof e.body === "string" && e.body.trim()) {
      parts.push(e.body.trim());
    }
    if (parts.length) return parts.join(": ");
  }
  return String(error);
}

interface Decimal {
  units: bigint;
  scale: number;
}

function decimal(value: string): Decimal {
  if (!/^\d+(\.\d+)?$/.test(value))
    throw new Error(`Expected a non-negative decimal, received ${value}.`);
  const [whole = "0", fraction = ""] = value.split(".");
  return { units: BigInt(whole + fraction), scale: fraction.length };
}

function align(a: Decimal, b: Decimal): [bigint, bigint, number] {
  const scale = Math.max(a.scale, b.scale);
  return [
    a.units * 10n ** BigInt(scale - a.scale),
    b.units * 10n ** BigInt(scale - b.scale),
    scale,
  ];
}

function formatDecimal(units: bigint, scale: number): string {
  const digits = units.toString().padStart(scale + 1, "0");
  if (scale === 0) return digits;
  const fraction = digits.slice(-scale).replace(/0+$/, "");
  return digits.slice(0, -scale) + (fraction ? "." + fraction : "");
}

export function add(a: string, b: string): string {
  const [x, y, scale] = align(decimal(a), decimal(b));
  return formatDecimal(x + y, scale);
}

function compare(a: string, b: string): number {
  const [x, y] = align(decimal(a), decimal(b));
  return x === y ? 0 : x < y ? -1 : 1;
}

function multiples(value: string, increment: string): Decimal {
  const [x, y, scale] = align(decimal(value), decimal(increment));
  if (y === 0n)
    throw new Error("The product increment must be greater than zero.");
  return { units: x - (x % y), scale };
}

export async function collect<T>(
  fetchPage: (
    cursor?: string,
  ) => Promise<{ items: T[]; cursor?: string; hasNext?: boolean }>,
  key: (item: T) => string,
  maxPages = 20,
): Promise<Page<T>> {
  const items = new Map<string, T>();
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < maxPages; page++) {
    const result = await fetchPage(cursor);
    for (const item of result.items) {
      const id = key(item);
      if (!items.has(id)) items.set(id, item);
    }
    const next = result.cursor;
    if (result.hasNext === false || (result.hasNext === undefined && !next)) {
      return { items: [...items.values()], complete: true };
    }
    if (!next)
      throw new Error("Coinbase reported another page without a cursor.");
    if (seen.has(next)) return { items: [...items.values()], complete: false };
    seen.add(next);
    cursor = next;
  }
  return { items: [...items.values()], complete: false };
}

export const publicClient = new CBAdvancedTradeClient();

export async function readProducts(
  client: CBAdvancedTradeClient = publicClient,
  options: {
    type?: GetAdvTradePublicProductsRequest["product_type"];
    quote?: string;
    search?: string;
  } = {},
) {
  const type = options.type ?? "SPOT";
  const response = await client.getPublicProducts({
    product_type: type,
    get_all_products: true,
  });
  const search = options.search?.toUpperCase();
  const products = response.products
    .filter(
      (p) =>
        !options.quote || p.quote_currency_id === options.quote.toUpperCase(),
    )
    .filter((p) => !search || p.product_id.toUpperCase().includes(search))
    .map((p) => ({
      product: p.product_id,
      type: p.product_type,
      status: p.status,
      price: p.price,
      volume24h: p.volume_24h,
      baseIncrement: p.base_increment,
      priceIncrement: p.price_increment || p.quote_increment,
      tradingDisabled: p.trading_disabled,
    }))
    .sort((a, b) => a.product.localeCompare(b.product));
  return { items: products, complete: !responseHasNext(response) };
}

function responseHasNext(response: object): boolean {
  const pagination = (response as { pagination?: { has_next?: boolean } })
    .pagination;
  return pagination?.has_next === true;
}

export async function readMarket(
  productId: string,
  depth = 10,
  client = publicClient,
) {
  const [product, book, trades] = await Promise.all([
    client.getPublicProduct({ product_id: productId }),
    client.getPublicProductBook({ product_id: productId, limit: depth }),
    client.getPublicMarketTrades({ product_id: productId, limit: 10 }),
  ]);
  const bid = book.pricebook.bids[0];
  const ask = book.pricebook.asks[0];
  const spread = bid && ask ? Number(ask.price) - Number(bid.price) : null;
  const midpoint =
    bid && ask ? (Number(ask.price) + Number(bid.price)) / 2 : null;
  return {
    source: "production public market data",
    product: product.product_id,
    price: product.price,
    status: product.status,
    rules: {
      baseIncrement: product.base_increment,
      priceIncrement: product.price_increment || product.quote_increment,
      baseMin: product.base_min_size,
      baseMax: product.base_max_size,
      quoteMin: product.quote_min_size,
      quoteMax: product.quote_max_size,
    },
    spread,
    spreadBps: spread !== null && midpoint ? (spread / midpoint) * 10000 : null,
    bids: book.pricebook.bids.map(({ price, size }) => ({ price, size })),
    asks: book.pricebook.asks.map(({ price, size }) => ({ price, size })),
    trades: trades.trades.map(
      ({ trade_id, product_id, price, size, time, side }) => ({
        trade_id,
        product_id,
        price,
        size,
        time,
        side,
      }),
    ),
    time: book.pricebook.time,
  };
}

const granularitySeconds: Partial<Record<Granularity, number>> = {
  ONE_MINUTE: 60,
  FIVE_MINUTE: 300,
  FIFTEEN_MINUTE: 900,
  THIRTY_MINUTE: 1800,
  ONE_HOUR: 3600,
  TWO_HOUR: 7200,
  FOUR_HOUR: 14400,
  SIX_HOUR: 21600,
  ONE_DAY: 86400,
};

export async function readCandles(
  productId: string,
  granularity: Granularity = "ONE_HOUR",
  count = 24,
  client = publicClient,
  now = Math.floor(Date.now() / 1000),
) {
  const seconds = granularitySeconds[granularity];
  if (!seconds)
    throw new Error(`Unsupported candle granularity: ${granularity}.`);
  // Request completed candles only. Each request covers at most 300 intervals.
  const end = Math.floor(now / seconds) * seconds;
  const start = end - count * seconds;
  const candles = new Map<number, Candle>();
  for (let from = start; from < end; from += 300 * seconds) {
    const to = Math.min(end, from + 300 * seconds);
    const response = await client.getPublicProductCandles({
      product_id: productId,
      start: String(from),
      end: String(to - seconds),
      granularity,
    });
    for (const candle of response.candles) {
      const time = Number(candle.start);
      if (time >= start && time < end) candles.set(time, candle);
    }
  }
  return [...candles.entries()]
    .sort(([a], [b]) => a - b)
    .map(([time, candle]) => ({
      time: new Date(time * 1000).toISOString(),
      open: candle.open,
      high: candle.high,
      low: candle.low,
      close: candle.close,
      volume: candle.volume,
    }));
}

export function summariseAccounts(accounts: Account[]) {
  const totals = new Map<
    string,
    { currency: string; available: string; hold: string; total: string }
  >();
  for (const account of accounts) {
    const old = totals.get(account.currency) ?? {
      currency: account.currency,
      available: "0",
      hold: "0",
      total: "0",
    };
    const available = add(
      old.available,
      account.available_balance.value || "0",
    );
    const hold = add(old.hold, account.hold.value || "0");
    totals.set(account.currency, {
      currency: account.currency,
      available,
      hold,
      total: add(available, hold),
    });
  }
  return [...totals.values()].sort((a, b) =>
    a.currency.localeCompare(b.currency),
  );
}

export async function readAccounts(
  client: CBAdvancedTradeClient,
  portfolio?: string,
  maxPages = 20,
) {
  const page = await collect(
    async (cursor) => {
      const result = await client.getAccounts({
        limit: 100,
        cursor,
        retail_portfolio_id: portfolio,
      });
      return {
        items: result.accounts ?? [],
        cursor: result.cursor,
        hasNext: result.has_next,
      };
    },
    (account) => account.uuid,
    maxPages,
  );
  return {
    balances: summariseAccounts(page.items).filter((b) => b.total !== "0"),
    accounts: page.items.map((a) => ({
      id: a.uuid,
      currency: a.currency,
      portfolio: a.retail_portfolio_id,
      available: a.available_balance.value,
      hold: a.hold.value,
    })),
    complete: page.complete,
  };
}

function orderRow(o: Order) {
  return {
    id: o.order_id,
    clientOrderId: o.client_order_id,
    product: o.product_id,
    side: o.side,
    type: o.order_type,
    status: o.status,
    filledSize: o.filled_size,
    averagePrice: o.average_filled_price,
    created: o.created_time,
  };
}

function fillRow(f: Fill) {
  return {
    id: f.entry_id || f.trade_id,
    orderId: f.order_id,
    product: f.product_id,
    side: f.side,
    price: f.price,
    size: f.size,
    sizeInQuote: f.size_in_quote,
    liquidity: f.liquidity_indicator,
    time: f.trade_time,
  };
}

export async function readOrders(
  client: CBAdvancedTradeClient,
  filters: {
    product?: string;
    status?: string;
    portfolio?: string;
    maxPages?: number;
  } = {},
) {
  const status = filters.status?.toUpperCase();
  const page = await collect(
    async (cursor) => {
      const result = await client.getOrders({
        limit: 100,
        cursor,
        product_ids: filters.product ? [filters.product] : undefined,
        retail_portfolio_id: filters.portfolio,
      });
      return {
        items: result.orders ?? [],
        cursor: result.cursor,
        hasNext: result.has_next,
      };
    },
    (order) => order.order_id,
    filters.maxPages,
  );
  return {
    items: page.items
      .filter((o) => !status || o.status === status)
      .filter((o) => !filters.product || o.product_id === filters.product)
      .map(orderRow),
    complete: page.complete,
  };
}

export async function readFills(
  client: CBAdvancedTradeClient,
  filters: {
    product?: string;
    order?: string;
    portfolio?: string;
    maxPages?: number;
  } = {},
) {
  const page = await collect(
    async (cursor) => {
      const result = await client.getFills({
        limit: 100,
        cursor,
        product_ids: filters.product ? [filters.product] : undefined,
        order_ids: filters.order ? [filters.order] : undefined,
        retail_portfolio_id: filters.portfolio,
        sort_by: "TRADE_TIME",
      });
      return { items: result.fills ?? [], cursor: result.cursor };
    },
    (fill) => fill.entry_id || fill.trade_id,
    filters.maxPages,
  );
  return {
    items: page.items
      .filter((f) => !filters.product || f.product_id === filters.product)
      .filter((f) => !filters.order || f.order_id === filters.order)
      .sort((a, b) => Date.parse(b.trade_time) - Date.parse(a.trade_time))
      .map(fillRow),
    complete: page.complete,
  };
}

export async function readAccountReport(
  client: CBAdvancedTradeClient,
  environment: Environment,
  portfolio?: string,
  maxPages = 20,
) {
  const [accounts, orders, fills, portfolios] = await Promise.all([
    readAccounts(client, portfolio, maxPages),
    readOrders(client, { portfolio, maxPages }),
    readFills(client, { portfolio, maxPages }),
    client.getPortfolios(),
  ]);
  return {
    environment,
    mockData: environment === "sandbox",
    retrievedAt: new Date().toISOString(),
    permissions:
      environment === "production" ? await client.getApiKeyPermissions() : null,
    portfolios: portfolios.portfolios
      .filter((p) => !p.deleted && (!portfolio || p.uuid === portfolio))
      .map((p) => ({ id: p.uuid, name: p.name, type: p.type })),
    accounts,
    orders,
    fills,
  };
}

export interface OrderInput {
  product: string;
  side: "BUY" | "SELL";
  size?: string;
  price?: string;
  quoteSize?: string;
  roundDown?: boolean;
  portfolio?: string;
}

function positive(value: string | undefined, name: string): string {
  if (!value || decimal(value).units <= 0n)
    throw new Error(`Set --${name} to a positive decimal.`);
  return value;
}

function checkRange(value: string, min: string, max: string, name: string) {
  if (min && compare(value, min) < 0)
    throw new Error(`${name} ${value} is below the minimum ${min}.`);
  if (max && Number(max) > 0 && compare(value, max) > 0) {
    throw new Error(`${name} ${value} exceeds the maximum ${max}.`);
  }
}

function toIncrement(
  value: string,
  increment: string,
  name: string,
  roundDown: boolean,
): string {
  const rounded = multiples(value, increment);
  const result = formatDecimal(rounded.units, rounded.scale);
  if (compare(value, result) !== 0 && !roundDown) {
    throw new Error(
      `${name} ${value} must be a multiple of ${increment}. Add --round-down to use ${result}.`,
    );
  }
  return positive(result, name);
}

export function prepareOrder(
  product: Product,
  input: OrderInput,
): PreviewAdvTradeOrderRequest {
  if (product.product_type !== "SPOT")
    throw new Error("This order program supports Spot products.");
  if (product.trading_disabled || product.is_disabled || product.cancel_only) {
    throw new Error(`Trading is unavailable for ${product.product_id}.`);
  }
  let configuration: OrderConfiguration;
  if (input.quoteSize !== undefined) {
    if (input.side !== "BUY")
      throw new Error("--quote-size is available for market buys.");
    if (input.size !== undefined || input.price !== undefined) {
      throw new Error("Use --quote-size on its own, or --size with --price.");
    }
    const amount = toIncrement(
      positive(input.quoteSize, "quote-size"),
      product.quote_increment,
      "quote-size",
      input.roundDown ?? false,
    );
    checkRange(
      amount,
      product.quote_min_size,
      product.quote_max_size,
      "Quote size",
    );
    if (product.limit_only || product.post_only)
      throw new Error("This product currently accepts limit orders only.");
    configuration = { market_market_ioc: { quote_size: amount } };
  } else {
    const size = toIncrement(
      positive(input.size, "size"),
      product.base_increment,
      "size",
      input.roundDown ?? false,
    );
    const price = toIncrement(
      positive(input.price, "price"),
      product.price_increment || product.quote_increment,
      "price",
      input.roundDown ?? false,
    );
    checkRange(size, product.base_min_size, product.base_max_size, "Size");
    configuration = {
      limit_limit_gtc: { base_size: size, limit_price: price, post_only: true },
    };
  }
  return {
    product_id: product.product_id,
    side: input.side,
    order_configuration: configuration,
    ...(input.portfolio ? { retail_portfolio_id: input.portfolio } : {}),
  };
}

export async function previewOrder(
  client: CBAdvancedTradeClient,
  environment: Environment,
  input: OrderInput,
  execute = false,
) {
  const product = await publicClient.getPublicProduct({
    product_id: input.product,
  });
  const request = prepareOrder(product, input);
  const preview = await client.previewOrder(request);
  const details = {
    baseSize: preview.base_size,
    quoteSize: preview.quote_size,
    orderTotal: preview.order_total,
    bestBid: preview.best_bid,
    bestAsk: preview.best_ask,
    errors: preview.errs ?? [],
    warnings: preview.warning ?? [],
  };
  if (!execute || details.errors.length > 0) {
    return { environment, submitted: false, request, preview: details };
  }
  const submission: SubmitAdvTradeOrderRequest = {
    ...request,
    client_order_id: randomUUID(),
  };
  console.error(
    `Submitting client order ID ${submission.client_order_id} to ${environment}.`,
  );
  try {
    const response = await client.submitOrder(submission);
    return {
      environment,
      submitted: true,
      clientOrderId: submission.client_order_id,
      success: response.success,
      order: response.success_response
        ? {
            order_id: response.success_response.order_id,
            product_id: response.success_response.product_id,
            side: response.success_response.side,
            client_order_id: response.success_response.client_order_id,
          }
        : null,
      error: response.error_response
        ? {
            error: response.error_response.error ?? null,
            message: response.error_response.message,
            error_details: response.error_response.error_details,
            new_order_failure_reason:
              response.error_response.new_order_failure_reason,
          }
        : null,
      preview: details,
    };
  } catch (error) {
    throw new Error(
      `Submission of ${submission.client_order_id} did not return a result: ${describeError(error)}. Check your orders for this client order ID before submitting again.`,
    );
  }
}

export async function editOrder(
  client: CBAdvancedTradeClient,
  environment: Environment,
  request: UpdateAdvTradeOrderRequest,
  execute = false,
) {
  const preview = await client.updateOrderPreview(request);
  const failure = preview.errors;
  const failed = Array.isArray(failure)
    ? failure.length > 0
    : Boolean(failure?.edit_failure_reason || failure?.preview_failure_reason);
  if (!execute || failed)
    return { environment, submitted: false, request, preview };
  const result = await client.updateOrder(request);
  return { environment, submitted: true, request, preview, result };
}

export async function cancelOrder(
  client: CBAdvancedTradeClient,
  environment: Environment,
  orderId: string,
  execute = false,
) {
  const { order } = await client.getOrder({ order_id: orderId });
  if (!execute)
    return { environment, submitted: false, order: orderRow(order) };
  const response = await client.cancelOrders({ order_ids: [orderId] });
  return {
    environment,
    submitted: true,
    order: orderRow(order),
    results: response.results,
  };
}

export function toCsv(rows: Record<string, unknown>[]): string {
  if (rows.length === 0) return "";
  const columns = Object.keys(rows[0]!);
  const cell = (value: unknown): string => {
    let text =
      value == null
        ? ""
        : typeof value === "object"
          ? JSON.stringify(value)
          : String(value);
    if (/^[=+@]/.test(text) || /^-(?!\d)/.test(text)) text = "'" + text;
    return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
  };
  return (
    [
      columns.map(cell).join(","),
      ...rows.map((row) => columns.map((c) => cell(row[c])).join(",")),
    ].join("\n") + "\n"
  );
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function list(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.map(record).filter((v): v is Record<string, unknown> => v !== null)
    : [];
}

export async function watch(
  products: string[],
  seconds: number,
  privateUpdates = false,
  onEvent: (event: Record<string, unknown>) => void = (event) =>
    console.error(JSON.stringify(event)),
) {
  const logger: NonNullable<ConstructorParameters<typeof WebsocketClient>[1]> =
    {
      trace: () => {},
      info: (...params: unknown[]) => console.error(...params),
      error: (...params: unknown[]) => console.error(...params),
    };
  const sockets: WebsocketClient[] = [];
  const counts: Record<string, number> = {};
  const errors: string[] = [];

  return new Promise<{ counts: Record<string, number>; errors: string[] }>(
    (done) => {
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        process.off("SIGINT", finish);
        process.off("SIGTERM", finish);
        for (const socket of sockets) socket.closeAll();
        done({ counts, errors });
      };
      const timer = setTimeout(finish, seconds * 1000);
      process.once("SIGINT", finish);
      process.once("SIGTERM", finish);

      const attach = (socket: WebsocketClient) => {
        sockets.push(socket);
        socket.on("update", (message: unknown) => {
          const event = record(message);
          if (!event || typeof event.channel !== "string") return;
          const channel = event.channel;
          for (const item of list(event.events)) {
            if (channel === "ticker") {
              for (const ticker of list(item.tickers)) {
                counts.ticker = (counts.ticker ?? 0) + 1;
                onEvent({
                  channel,
                  time: event.timestamp,
                  product: ticker.product_id,
                  price: ticker.price,
                  bid: ticker.best_bid,
                  ask: ticker.best_ask,
                });
              }
            } else if (channel === "market_trades") {
              for (const trade of list(item.trades)) {
                counts.market_trades = (counts.market_trades ?? 0) + 1;
                onEvent({
                  channel,
                  type: item.type,
                  time: trade.time,
                  product: trade.product_id,
                  id: trade.trade_id,
                  price: trade.price,
                  size: trade.size,
                  side: trade.side,
                });
              }
            } else if (channel === "user") {
              for (const order of list(item.orders)) {
                counts.user = (counts.user ?? 0) + 1;
                onEvent({
                  channel,
                  time: event.timestamp,
                  id: order.order_id,
                  product: order.product_id,
                  status: order.status,
                  side: order.order_side,
                  filledSize: order.cumulative_quantity,
                });
              }
            } else if (channel === "heartbeats") {
              counts.heartbeats = (counts.heartbeats ?? 0) + 1;
            }
          }
        });
        socket.on("exception", (error: unknown) => {
          const text = describeError(error);
          errors.push(text);
          console.error(text);
        });
        socket.on("reconnected", () => {
          onEvent({ channel: "reconnected", reloadRestSnapshot: true });
        });
      };

      try {
        const market = new WebsocketClient({}, logger);
        attach(market);
        market.subscribe(
          [
            { topic: "ticker", payload: { product_ids: products } },
            { topic: "market_trades", payload: { product_ids: products } },
            { topic: "heartbeats" },
          ],
          WS_KEY_MAP.advTradeMarketData,
        );
        if (privateUpdates) {
          const user = new WebsocketClient(credentials(), logger);
          attach(user);
          user.subscribe(["user", "heartbeats"], WS_KEY_MAP.advTradeUserData);
        }
      } catch (error) {
        errors.push(describeError(error));
        finish();
      }
    },
  );
}

export async function serve(
  client: CBAdvancedTradeClient,
  environment: Environment,
  port: number,
) {
  const cache = new Map<string, { expires: number; value: Promise<unknown> }>();
  const server = createServer(async (request, response) => {
    const send = (status: number, body: unknown) => {
      response.writeHead(status, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      });
      response.end(JSON.stringify(body));
    };
    const address = server.address();
    const localPort =
      address && typeof address === "object" ? address.port : port;
    if (
      request.headers.host !== `127.0.0.1:${localPort}` &&
      request.headers.host !== `localhost:${localPort}`
    ) {
      send(403, { error: "Use the local server address." });
      return;
    }
    if (request.method !== "GET") {
      send(405, { error: "This server accepts GET requests only." });
      return;
    }
    try {
      const url = new URL(request.url ?? "/", `http://127.0.0.1:${localPort}`);
      const productId = (
        url.searchParams.get("product") ?? "BTC-USD"
      ).toUpperCase();
      let load: (() => Promise<unknown>) | undefined;
      if (url.pathname === "/api/market") {
        load = () => readMarket(productId);
      } else if (url.pathname === "/api/candles") {
        const granularity = parseGranularity(
          url.searchParams.get("granularity") ?? "ONE_HOUR",
        );
        const count = integer(
          url.searchParams.get("count") ?? "24",
          "count",
          1,
          2000,
        );
        load = () => readCandles(productId, granularity, count);
      } else if (url.pathname === "/api/account") {
        load = () =>
          readAccountReport(
            client,
            environment,
            url.searchParams.get("portfolio") ?? undefined,
          );
      }
      if (!load) {
        send(404, {
          error: "Available routes: /api/market, /api/candles, /api/account",
        });
        return;
      }
      const now = Date.now();
      for (const [key, entry] of cache) {
        if (entry.expires <= now) cache.delete(key);
      }
      let entry = cache.get(url.pathname + url.search);
      if (!entry) {
        if (cache.size >= 100) cache.clear();
        entry = { expires: now + 15000, value: load() };
        cache.set(url.pathname + url.search, entry);
      }
      const selected = entry;
      try {
        send(200, await selected.value);
      } catch (error) {
        cache.delete(url.pathname + url.search);
        throw error;
      }
    } catch (error) {
      send(400, { error: describeError(error) });
    }
  });
  await new Promise<void>((done, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      done();
    });
  });
  const address = server.address();
  console.error(
    `Listening on http://127.0.0.1:${address && typeof address === "object" ? address.port : port} (${environment})`,
  );
  return server;
}

function integer(
  value: string,
  name: string,
  min: number,
  max: number,
): number {
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < min || n > max) {
    throw new Error(`--${name} must be an integer from ${min} to ${max}.`);
  }
  return n;
}

function parseGranularity(value: string): Granularity {
  const upper = value.toUpperCase() as Granularity;
  if (!Object.prototype.hasOwnProperty.call(granularitySeconds, upper)) {
    throw new Error(
      `Choose a granularity from: ${Object.keys(granularitySeconds).join(", ")}.`,
    );
  }
  return upper;
}

function required(value: string | undefined, name: string): string {
  if (!value) throw new Error(`Set --${name}.`);
  return value;
}

const usage = `Usage: node coinbase-advanced-trade-api.mts <command> [options]
Commands: products, market, candles, report, accounts, orders, fills, order,
          preview, edit, cancel, watch, serve
Account commands use the static sandbox unless --production is set.
Run with --help to display this message.`;

async function main() {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      product: { type: "string" },
      type: { type: "string" },
      quote: { type: "string" },
      search: { type: "string" },
      limit: { type: "string" },
      granularity: { type: "string" },
      portfolio: { type: "string" },
      status: { type: "string" },
      order: { type: "string" },
      side: { type: "string" },
      size: { type: "string" },
      price: { type: "string" },
      "quote-size": { type: "string" },
      "max-pages": { type: "string" },
      seconds: { type: "string" },
      port: { type: "string" },
      format: { type: "string" },
      out: { type: "string" },
      production: { type: "boolean" },
      execute: { type: "boolean" },
      "confirm-live": { type: "boolean" },
      "round-down": { type: "boolean" },
      "simulate-error": { type: "boolean" },
      private: { type: "boolean" },
      help: { type: "boolean" },
    },
  });
  const command = positionals[0] ?? "report";
  if (v.help) {
    console.log(usage);
    return;
  }
  if (positionals.length > 1) throw new Error(usage);

  const environment: Environment = v.production ? "production" : "sandbox";
  const execute = v.execute === true;
  if (execute && environment === "production" && !v["confirm-live"]) {
    throw new Error(
      "Add --confirm-live to submit, edit or cancel a production order.",
    );
  }
  if (
    (execute || v["confirm-live"]) &&
    !["preview", "edit", "cancel"].includes(command)
  ) {
    throw new Error(
      "--execute and --confirm-live apply only to preview, edit and cancel.",
    );
  }
  if (
    v["simulate-error"] &&
    (command !== "preview" || environment !== "sandbox" || execute)
  ) {
    throw new Error(
      "--simulate-error applies only to a sandbox preview without --execute.",
    );
  }
  const product = (v.product ?? "BTC-USD").toUpperCase();
  const format = v.format ?? "json";
  if (format !== "json" && format !== "csv")
    throw new Error("--format must be json or csv.");
  if (
    format === "csv" &&
    !["products", "candles", "orders", "fills", "accounts"].includes(command)
  ) {
    throw new Error(
      "CSV output is available for products, candles, orders, fills and accounts.",
    );
  }
  const maxPages = integer(v["max-pages"] ?? "20", "max-pages", 1, 100);

  let result: unknown;
  let account: CBAdvancedTradeClient | undefined;
  const client = () => (account ??= createAccountClient(environment));

  switch (command) {
    case "products": {
      const type = (v.type ?? "SPOT").toUpperCase();
      if (type !== "SPOT" && type !== "FUTURE")
        throw new Error("--type must be SPOT or FUTURE.");
      const data = await readProducts(publicClient, {
        type,
        quote: v.quote,
        search: v.search,
      });
      const limit = v.limit
        ? integer(v.limit, "limit", 1, 100000)
        : data.items.length;
      result = { ...data, items: data.items.slice(0, limit) };
      break;
    }
    case "market":
      result = await readMarket(
        product,
        integer(v.limit ?? "10", "limit", 1, 100),
      );
      break;
    case "candles":
      result = await readCandles(
        product,
        parseGranularity(v.granularity ?? "ONE_HOUR"),
        integer(v.limit ?? "24", "limit", 1, 2000),
      );
      break;
    case "report":
      result = await readAccountReport(
        client(),
        environment,
        v.portfolio,
        maxPages,
      );
      break;
    case "accounts":
      result = await readAccounts(client(), v.portfolio, maxPages);
      break;
    case "orders":
      result = await readOrders(client(), {
        product: v.product?.toUpperCase(),
        status: v.status,
        portfolio: v.portfolio,
        maxPages,
      });
      break;
    case "fills":
      result = await readFills(client(), {
        product: v.product?.toUpperCase(),
        order: v.order,
        portfolio: v.portfolio,
        maxPages,
      });
      break;
    case "order": {
      const c = client();
      const id = required(v.order, "order");
      const [{ order }, fills] = await Promise.all([
        c.getOrder({ order_id: id }),
        readFills(c, { order: id, maxPages }),
      ]);
      result = { environment, order: orderRow(order), fills };
      break;
    }
    case "preview": {
      const side = (v.side ?? "BUY").toUpperCase();
      if (side !== "BUY" && side !== "SELL")
        throw new Error("--side must be BUY or SELL.");
      const c = v["simulate-error"]
        ? new CBAdvancedTradeClient(
            { useSandbox: true },
            { headers: { "X-Sandbox": "PreviewOrder_insufficient_fund" } },
          )
        : client();
      const output = await previewOrder(
        c,
        environment,
        {
          product,
          side,
          size: v.size,
          price: v.price,
          quoteSize: v["quote-size"],
          roundDown: v["round-down"],
          portfolio: v.portfolio,
        },
        execute,
      );
      if (
        output.preview.errors.length ||
        ("success" in output && !output.success)
      )
        process.exitCode = 1;
      result = output;
      break;
    }
    case "edit": {
      const request: UpdateAdvTradeOrderRequest = {
        order_id: required(v.order, "order"),
      };
      if (v.price !== undefined) request.price = positive(v.price, "price");
      if (v.size !== undefined) request.size = positive(v.size, "size");
      if (request.price === undefined && request.size === undefined) {
        throw new Error("Set --price, --size or both.");
      }
      const output = await editOrder(client(), environment, request, execute);
      if (
        (Array.isArray(output.preview.errors)
          ? output.preview.errors.length > 0
          : output.preview.errors?.edit_failure_reason) ||
        output.preview.errors?.preview_failure_reason ||
        ("result" in output && output.result && !output.result.success)
      )
        process.exitCode = 1;
      result = output;
      break;
    }
    case "cancel": {
      const output = await cancelOrder(
        client(),
        environment,
        required(v.order, "order"),
        execute,
      );
      if ("results" in output && output.results?.some((r) => !r.success))
        process.exitCode = 1;
      result = output;
      break;
    }
    case "watch": {
      const products = [
        ...new Set(
          (v.product ?? "BTC-USD,ETH-USD")
            .toUpperCase()
            .split(",")
            .map((p) => p.trim())
            .filter(Boolean),
        ),
      ];
      if (!products.length) throw new Error("Set at least one product.");
      const output = await watch(
        products,
        integer(v.seconds ?? "20", "seconds", 1, 86400),
        v.private === true,
      );
      if (output.errors.length) process.exitCode = 1;
      result = output;
      break;
    }
    case "serve": {
      const server = await serve(
        client(),
        environment,
        integer(v.port ?? "8080", "port", 1, 65535),
      );
      const stop = () => server.close(() => process.exit(0));
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
      return;
    }
    default:
      throw new Error(usage);
  }

  let output: string;
  if (format === "csv") {
    let rows: unknown;
    if (Array.isArray(result)) rows = result;
    else {
      const data = record(result);
      rows = command === "accounts" ? data?.balances : data?.items;
      if (data?.complete === false)
        console.error(
          "The result is incomplete. Increase --max-pages or narrow the request.",
        );
    }
    output = toCsv(list(rows));
  } else {
    output = JSON.stringify(result, null, 2) + "\n";
  }
  if (v.out) {
    await writeFile(v.out, output, {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    });
    console.error(`Wrote ${v.out}.`);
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
    process.exitCode = 1;
    process.exit(1);
  });
}
