import { createHash, timingSafeEqual } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  CBAdvancedTradeClient,
  type PreviewAdvTradeOrderRequest,
  type SubmitAdvTradeOrderRequest,
} from "coinbase-api";

export type Mode = "dry-run" | "preview" | "live";
export type MarketClient = Pick<
  CBAdvancedTradeClient,
  "getPublicProduct" | "getPublicProductBook"
>;
export type AccountClient = Pick<
  CBAdvancedTradeClient,
  | "getAccounts"
  | "getApiKeyPermissions"
  | "previewOrder"
  | "submitOrder"
  | "getOrder"
  | "getOrders"
  | "cancelOrders"
>;
type CoinbaseOrder = Awaited<
  ReturnType<CBAdvancedTradeClient["getOrder"]>
>["order"];
type Product = Awaited<ReturnType<CBAdvancedTradeClient["getPublicProduct"]>>;

export interface Config {
  mode: Mode;
  secret: string;
  products: string[];
  maxValue: string;
  journal: string;
}

export interface Alert {
  id: string;
  product: string;
  action: "buy" | "sell" | "exit" | "protect" | "cancel";
  type: "market" | "limit" | "post_only";
  quoteSize?: string;
  size?: string;
  price?: string;
  takeProfit?: string;
  stopLoss?: string;
  targetAlert?: string;
  time?: string;
}

export interface Entry {
  clientId: string;
  fingerprint: string;
  receivedAt: string;
  mode: Mode;
  alert: Alert;
  status:
    | "queued"
    | "preview"
    | "submitting"
    | "accepted"
    | "rejected"
    | "unknown";
  order?: SubmitAdvTradeOrderRequest;
  cancelOrderId?: string;
  orderId?: string;
  estimatedValue?: string;
  warnings?: string[];
  message?: string;
}

class Rejected extends Error {
  readonly status: number;
  constructor(message: string, status = 422) {
    super(message);
    this.status = status;
  }
}

const digits = 18;
const scale = 10n ** BigInt(digits);

function decimal(value: string): bigint {
  if (!/^\d+(\.\d+)?$/.test(value))
    throw new Rejected("Invalid decimal value.");
  const [whole = "0", fraction = ""] = value.split(".");
  if (fraction.slice(digits).replace(/0/g, "") !== "") {
    throw new Rejected("Decimal value has more than 18 fractional digits.");
  }
  return (
    BigInt(whole) * scale +
    BigInt(fraction.slice(0, digits).padEnd(digits, "0"))
  );
}

function format(value: bigint): string {
  const fraction = (value % scale)
    .toString()
    .padStart(digits, "0")
    .replace(/0+$/, "");
  return (value / scale).toString() + (fraction ? "." + fraction : "");
}

function down(value: bigint, step: bigint): bigint {
  if (step <= 0n) throw new Rejected("Invalid product increment.");
  return (value / step) * step;
}

function up(value: bigint, step: bigint): bigint {
  const lower = down(value, step);
  return lower === value ? lower : lower + step;
}

const multiply = (a: bigint, b: bigint) => (a * b) / scale;
function divide(a: bigint, b: bigint): bigint {
  if (b <= 0n) throw new Rejected("Price must be greater than zero.");
  return (a * scale) / b;
}

function positive(value: string): bigint {
  const n = decimal(value);
  if (n <= 0n) throw new Rejected("Value must be greater than zero.");
  return n;
}

function hash(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

function authorised(value: unknown, secret: string): boolean {
  return (
    typeof value === "string" && timingSafeEqual(hash(value), hash(secret))
  );
}

function errorText(error: unknown): string {
  if (error instanceof Rejected) return error.message;
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code: unknown }).code;
    if (
      typeof code === "number" ||
      (typeof code === "string" && /^[A-Z0-9_]+$/.test(code))
    ) {
      return "Coinbase or local request failed with code " + String(code) + ".";
    }
  }
  return "Coinbase or local request failed. Check the receiver and Coinbase account.";
}

const idPattern = /^[A-Za-z0-9_.:-]{1,100}$/;

export function parseAlert(input: unknown, config: Config): Alert {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new Rejected("Alert must be a JSON object.");
  }
  const body = input as Record<string, unknown>;
  if (!authorised(body.secret, config.secret))
    throw new Rejected("Invalid webhook secret.", 401);

  const allowed = new Set([
    "secret",
    "id",
    "symbol",
    "action",
    "type",
    "quoteSize",
    "size",
    "price",
    "takeProfit",
    "stopLoss",
    "targetAlert",
    "time",
  ]);
  for (const key of Object.keys(body)) {
    if (!allowed.has(key))
      throw new Rejected("Unknown alert field: " + key + ".");
  }

  const text = (key: string): string | undefined => {
    const value = body[key];
    if (value === undefined) return undefined;
    if (typeof value !== "string" || value.length === 0) {
      throw new Rejected(key + " must be a non-empty string.");
    }
    return value;
  };
  const required = (key: string): string => {
    const value = text(key);
    if (value === undefined) throw new Rejected(key + " is required.");
    return value;
  };

  const id = required("id");
  if (!idPattern.test(id)) throw new Rejected("Invalid alert id.");
  const symbol = required("symbol").replace(/^COINBASE:/, "");
  const product = config.products.find(
    (p) => p === symbol || p.replace("-", "") === symbol,
  );
  if (!product) throw new Rejected("Symbol is not in COINBASE_PRODUCTS.");

  const action = required("action");
  if (!["buy", "sell", "exit", "protect", "cancel"].includes(action)) {
    throw new Rejected("Unsupported action.");
  }
  const type = text("type") ?? "market";
  if (!["market", "limit", "post_only"].includes(type)) {
    throw new Rejected("Unsupported order type.");
  }

  const alert: Alert = {
    id,
    product,
    action: action as Alert["action"],
    type: type as Alert["type"],
  };
  for (const key of [
    "quoteSize",
    "size",
    "price",
    "takeProfit",
    "stopLoss",
  ] as const) {
    const value = text(key);
    if (value !== undefined) {
      positive(value);
      alert[key] = value;
    }
  }

  const permit = new Set<string>();
  if (action === "buy" || action === "sell" || action === "exit")
    permit.add("type");
  if (action === "buy") {
    permit.add("quoteSize");
    permit.add("size");
    if ((alert.quoteSize === undefined) === (alert.size === undefined)) {
      throw new Rejected("A buy needs either quoteSize or size.");
    }
  }
  if (action === "sell") {
    permit.add("size");
    required("size");
  }
  if (action === "protect") {
    permit.add("size");
    permit.add("takeProfit");
    permit.add("stopLoss");
    required("takeProfit");
    required("stopLoss");
  }

  const usesPrice =
    (action === "buy" || action === "sell" || action === "exit") &&
    type !== "market";
  if (usesPrice) {
    permit.add("price");
    required("price");
  }
  if (action === "cancel") {
    permit.add("targetAlert");
    const target = required("targetAlert");
    if (!idPattern.test(target)) throw new Rejected("Invalid targetAlert.");
    alert.targetAlert = target;
  }
  for (const key of [
    "type",
    "quoteSize",
    "size",
    "price",
    "takeProfit",
    "stopLoss",
    "targetAlert",
  ]) {
    if (body[key] !== undefined && !permit.has(key)) {
      throw new Rejected(key + " is not valid for this action and order type.");
    }
  }

  const time = text("time");
  if (time !== undefined) {
    if (
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(
        time,
      ) ||
      !Number.isFinite(Date.parse(time))
    ) {
      throw new Rejected("time must be an ISO 8601 timestamp.");
    }
    alert.time = time;
  } else if (config.mode === "live") {
    throw new Rejected("Live alerts require time.");
  }
  return alert;
}

function checkTime(alert: Alert): void {
  if (alert.time === undefined) return;
  const age = Date.now() - Date.parse(alert.time);
  if (age > 5 * 60_000 || age < -60_000) {
    throw new Rejected("Alert time is outside the allowed five-minute window.");
  }
}

export class WebhookService {
  readonly entries = new Map<string, Entry>();
  private queue: Promise<void> = Promise.resolve();
  private pending = 0;
  private journalFailed = false;

  readonly market: MarketClient;
  readonly config: Config;
  readonly account: AccountClient | undefined;

  constructor(market: MarketClient, config: Config, account?: AccountClient) {
    this.market = market;
    this.config = config;
    this.account = account;
    if (config.mode !== "dry-run" && !account) {
      throw new Error("Preview and live modes require Coinbase credentials.");
    }
    if (existsSync(config.journal)) {
      const saved: unknown = JSON.parse(readFileSync(config.journal, "utf8"));
      if (!Array.isArray(saved)) throw new Error("Invalid webhook journal.");
      for (const entry of saved as Entry[]) {
        if (
          !entry ||
          entry.mode !== config.mode ||
          !entry.alert ||
          typeof entry.alert.id !== "string"
        ) {
          throw new Error("Webhook journal does not match this receiver mode.");
        }
        if (entry.status === "submitting") {
          entry.status = "unknown";
          entry.message =
            "Receiver stopped during submission. Check Coinbase before sending another order.";
        } else if (entry.status === "queued") {
          entry.status = "rejected";
          entry.message = "Receiver stopped before processing this alert.";
        }
        this.entries.set(entry.alert.id, entry);
      }
      this.save();
    }
  }

  private save(): void {
    try {
      const dir = dirname(this.config.journal);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const temp = this.config.journal + ".tmp";
      const fd = openSync(temp, "w", 0o600);
      try {
        writeFileSync(fd, JSON.stringify([...this.entries.values()], null, 2));
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(temp, this.config.journal);
      const dfd = openSync(dir, "r");
      try {
        fsyncSync(dfd);
      } finally {
        closeSync(dfd);
      }
    } catch (error) {
      this.journalFailed = true;
      throw error;
    }
  }

  receive(input: unknown): { entry: Entry; duplicate: boolean } {
    const alert = parseAlert(input, this.config);
    if (this.journalFailed)
      throw new Rejected("Webhook journal is unavailable.", 503);
    const fingerprint = hash(JSON.stringify(alert)).toString("hex");
    const previous = this.entries.get(alert.id);
    if (previous) {
      if (previous.fingerprint !== fingerprint) {
        throw new Rejected(
          "Alert id was already used for different content.",
          409,
        );
      }
      return { entry: previous, duplicate: true };
    }
    checkTime(alert);
    if (this.pending >= 100) throw new Rejected("Webhook queue is full.", 503);

    const suffix = hash(this.config.mode + ":" + alert.id)
      .toString("hex")
      .slice(0, 32);
    const entry: Entry = {
      clientId: "cbnode" + suffix,
      fingerprint,
      receivedAt: new Date().toISOString(),
      mode: this.config.mode,
      alert,
      status: "queued",
    };
    this.entries.set(alert.id, entry);
    this.save();
    this.pending++;
    this.queue = this.queue.then(async () => {
      try {
        if (!this.journalFailed) await this.process(entry);
      } finally {
        this.pending--;
      }
    });
    return { entry, duplicate: false };
  }

  idle(): Promise<void> {
    return this.queue;
  }

  private async available(currency: string): Promise<bigint> {
    if (!this.account) throw new Error("Coinbase credentials are required.");
    let total = 0n;
    let cursor: string | undefined;
    const seen = new Set<string>();
    do {
      const page = await this.account.getAccounts({
        limit: 250,
        ...(cursor ? { cursor } : {}),
      });
      for (const account of page.accounts) {
        if (account.currency === currency && account.active) {
          total += decimal(account.available_balance.value);
        }
      }
      if (!page.has_next) return total;
      if (!page.cursor || seen.has(page.cursor)) {
        throw new Rejected("Coinbase returned an invalid account cursor.");
      }
      seen.add(page.cursor);
      cursor = page.cursor;
    } while (cursor);
    throw new Rejected("Could not read Coinbase accounts.");
  }

  async findOrder(entry: Entry): Promise<CoinbaseOrder | undefined> {
    if (!this.account || this.config.mode !== "live") return undefined;
    if (entry.orderId) {
      const { order } = await this.account.getOrder({
        order_id: entry.orderId,
      });
      return order;
    }
    if (!entry.order || !["unknown", "submitting"].includes(entry.status))
      return undefined;

    let cursor: string | undefined;
    const seen = new Set<string>();
    for (let i = 0; i < 20; i++) {
      const page = await this.account.getOrders({
        product_ids: [entry.alert.product],
        start_date: new Date(
          Date.parse(entry.receivedAt) - 60_000,
        ).toISOString(),
        limit: 100,
        ...(cursor ? { cursor } : {}),
      });
      const found = page.orders.find(
        (order) => order.client_order_id === entry.clientId,
      );
      if (found) {
        entry.orderId = found.order_id;
        entry.status = "accepted";
        delete entry.message;
        this.save();
        return found;
      }
      if (!page.has_next) return undefined;
      if (!page.cursor || seen.has(page.cursor)) break;
      seen.add(page.cursor);
      cursor = page.cursor;
    }
    throw new Rejected(
      "Order search did not finish. Check Coinbase for client ID " +
        entry.clientId +
        ".",
    );
  }

  private async cancel(entry: Entry): Promise<void> {
    const target = this.entries.get(entry.alert.targetAlert ?? "");
    if (
      !target ||
      target.alert.action === "cancel" ||
      target.alert.product !== entry.alert.product
    ) {
      throw new Rejected("No matching order alert for this product.");
    }
    if (this.config.mode === "dry-run" || this.config.mode === "preview") {
      if (target.status !== "preview")
        throw new Rejected("The target alert has no preview.");
      entry.status = "preview";
      entry.message =
        "Would cancel the order created by alert " + target.alert.id + ".";
      this.save();
      return;
    }
    const account = this.account!;
    await this.permissions();
    const order = await this.findOrder(target);
    if (!order)
      throw new Rejected("Could not find the target order on Coinbase.");
    entry.cancelOrderId = order.order_id;
    entry.status = "submitting";
    this.save();
    const response = await account.cancelOrders({
      order_ids: [order.order_id],
    });
    const result = response.results.find(
      (item) => item.order_id === order.order_id,
    );
    if (!result) throw new Error("Missing cancellation result.");
    entry.status = result.success ? "accepted" : "rejected";
    if (!result.success)
      entry.message = "Cancellation rejected: " + result.failure_reason;
    this.save();
  }

  private async permissions(): Promise<void> {
    if (!this.account) throw new Error("Coinbase credentials are required.");
    const p = await this.account.getApiKeyPermissions();
    if (p.can_transfer)
      throw new Rejected("Use a Coinbase API key without transfer permission.");
    if (!p.can_view)
      throw new Rejected("The Coinbase API key needs view permission.");
    if (this.config.mode === "live" && !p.can_trade) {
      throw new Rejected("The Coinbase API key needs trade permission.");
    }
  }

  private async build(entry: Entry): Promise<PreviewAdvTradeOrderRequest> {
    const a = entry.alert;
    const [product, book] = await Promise.all([
      this.market.getPublicProduct({ product_id: a.product }),
      this.market.getPublicProductBook({ product_id: a.product, limit: 1 }),
    ]);
    this.checkProduct(product, a);

    const bestAsk = book.pricebook.asks[0]?.price;
    const bestBid = book.pricebook.bids[0]?.price;
    if (!bestAsk || !bestBid)
      throw new Rejected("Coinbase order book has no bid or ask.");
    const buying = a.action === "buy";
    const current = positive(buying ? bestAsk : bestBid);
    const baseStep = positive(product.base_increment);
    const quoteStep = positive(product.quote_increment);
    const tick = positive(product.price_increment || product.quote_increment);

    let price = current;
    if (a.price !== undefined) {
      const requested = positive(a.price);
      price = buying ? down(requested, tick) : up(requested, tick);
      if (price <= 0n) throw new Rejected("Limit price rounds to zero.");
    }

    let balance: bigint | undefined;
    if (this.account && this.config.mode !== "dry-run") {
      balance = await this.available(
        buying ? product.quote_currency_id : product.base_currency_id,
      );
    }

    let size = 0n;
    if (a.quoteSize !== undefined) {
      const quote = down(positive(a.quoteSize), quoteStep);
      if (quote <= 0n) throw new Rejected("Quote amount rounds to zero.");
      size = down(divide(quote, price), baseStep);
    } else if (a.size !== undefined) {
      size = down(positive(a.size), baseStep);
    } else {
      if (balance === undefined) {
        throw new Rejected(
          "An exit or protect alert without size needs Coinbase credentials.",
        );
      }
      size = down(balance, baseStep);
    }

    const marketQuote =
      buying && a.type === "market" && a.quoteSize !== undefined;
    const quote = marketQuote
      ? down(positive(a.quoteSize!), quoteStep)
      : multiply(size, price);
    if (
      size < decimal(product.base_min_size) ||
      size > decimal(product.base_max_size)
    ) {
      throw new Rejected(
        "Order size is outside the Coinbase base size limits.",
      );
    }
    if (
      quote < decimal(product.quote_min_size) ||
      quote > decimal(product.quote_max_size)
    ) {
      throw new Rejected(
        "Order value is outside the Coinbase quote size limits.",
      );
    }
    if (quote > decimal(this.config.maxValue)) {
      throw new Rejected("Order value exceeds COINBASE_MAX_ORDER_VALUE.");
    }
    if (balance !== undefined) {
      const needed = buying ? quote : size;
      if (needed > balance) {
        throw new Rejected(
          "Insufficient available " +
            (buying ? product.quote_currency_id : product.base_currency_id) +
            ".",
        );
      }
    }

    const order: PreviewAdvTradeOrderRequest = {
      product_id: product.product_id,
      side: buying ? "BUY" : "SELL",
      order_configuration: {},
    };
    if (a.action === "protect") {
      const take = up(positive(a.takeProfit!), tick);
      const stop = down(positive(a.stopLoss!), tick);
      if (!(stop > 0n && stop < current && current < take)) {
        throw new Rejected(
          "Protect requires stopLoss below the current bid and takeProfit above it.",
        );
      }
      order.order_configuration = {
        trigger_bracket_gtc: {
          base_size: format(size),
          limit_price: format(take),
          stop_trigger_price: format(stop),
        },
      };
    } else if (a.type === "market") {
      order.order_configuration = {
        market_market_ioc: marketQuote
          ? { quote_size: format(quote) }
          : { base_size: format(size) },
      };
    } else {
      order.order_configuration = {
        limit_limit_gtc: {
          base_size: format(size),
          limit_price: format(price),
          post_only: a.type === "post_only",
        },
      };
    }
    entry.estimatedValue = format(quote);
    return order;
  }

  private checkProduct(product: Product, a: Alert): void {
    if (product.product_type !== "SPOT")
      throw new Rejected("Only Coinbase Spot products are supported.");
    if (
      product.status !== "online" ||
      product.is_disabled ||
      product.trading_disabled ||
      product.cancel_only ||
      product.view_only ||
      product.auction_mode
    ) {
      throw new Rejected("Coinbase product is not open for these orders.");
    }
    const market = a.type === "market" && a.action !== "protect";
    if (market && (product.limit_only || product.post_only)) {
      throw new Rejected(
        "Coinbase product does not currently accept market orders.",
      );
    }
    if (product.post_only && a.action !== "protect" && a.type !== "post_only") {
      throw new Rejected(
        "Coinbase product currently accepts only post-only orders.",
      );
    }
  }

  private async process(entry: Entry): Promise<void> {
    try {
      checkTime(entry.alert);
      if (entry.alert.action === "cancel") {
        await this.cancel(entry);
        return;
      }
      if (this.config.mode !== "dry-run") await this.permissions();
      const previewRequest = await this.build(entry);
      const order: SubmitAdvTradeOrderRequest = {
        ...previewRequest,
        client_order_id: entry.clientId,
      };
      entry.order = order;
      if (this.config.mode === "dry-run") {
        entry.status = "preview";
        this.save();
        return;
      }

      const account = this.account!;
      const preview = await account.previewOrder(previewRequest);
      entry.warnings = preview.warning ?? [];
      if (preview.errs.length > 0) {
        throw new Rejected(
          "Coinbase preview rejected: " + preview.errs.join(", "),
        );
      }
      if (preview.preview_id) order.preview_id = preview.preview_id;
      if (this.config.mode === "preview") {
        entry.status = "preview";
        this.save();
        return;
      }

      checkTime(entry.alert);
      entry.status = "submitting";
      this.save();
      const response = await account.submitOrder(order);
      if (!response.success) {
        entry.status = "rejected";
        const detail = response.error_response;
        entry.message =
          "Coinbase rejected the order: " +
          (detail?.message ||
            detail?.error ||
            detail?.new_order_failure_reason ||
            "unknown reason");
      } else if (response.success_response?.order_id) {
        entry.status = "accepted";
        entry.orderId = response.success_response.order_id;
      } else {
        entry.status = "unknown";
        entry.message =
          "Coinbase returned no order ID. Check the client ID on Coinbase.";
      }
      this.save();
    } catch (error) {
      const uncertain =
        entry.status === "submitting" ||
        entry.status === "unknown" ||
        entry.status === "accepted";
      if (uncertain && entry.status !== "accepted") {
        entry.status = "unknown";
        entry.message =
          errorText(error) + " Check Coinbase before sending another order.";
      } else if (!uncertain) {
        entry.status = "rejected";
        entry.message = errorText(error);
      }
      try {
        this.save();
      } catch {
        console.error(
          "Could not save the webhook journal. Restart the receiver after checking the journal.",
        );
      }
    }
    console.log("Coinbase webhook", entry.alert.id, entry.status);
  }
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > 16_384) throw new Rejected("Alert body is too large.", 413);
    chunks.push(buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    throw new Rejected("Alert body is not valid JSON.", 400);
  }
}

export function createWebhookServer(service: WebhookService) {
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (req.method === "POST" && url.pathname === "/webhook/tradingview") {
        const { entry, duplicate } = service.receive(await readBody(req));
        json(res, duplicate ? 200 : 202, {
          id: entry.alert.id,
          clientId: entry.clientId,
          duplicate,
        });
        return;
      }
      if (req.method === "GET" && url.pathname === "/status") {
        const header = req.headers.authorization ?? "";
        const token = header.startsWith("Bearer ") ? header.slice(7) : "";
        if (!authorised(token, service.config.secret))
          throw new Rejected("Invalid webhook secret.", 401);
        const entry = service.entries.get(url.searchParams.get("id") ?? "");
        if (!entry) throw new Rejected("Alert not found.", 404);
        let order: CoinbaseOrder | undefined;
        if (
          entry.alert.action === "cancel" &&
          entry.cancelOrderId &&
          service.account
        ) {
          order = (
            await service.account.getOrder({ order_id: entry.cancelOrderId })
          ).order;
        } else {
          order = await service.findOrder(entry);
        }
        const { fingerprint: _fingerprint, ...record } = entry;
        json(res, 200, {
          ...record,
          ...(order
            ? {
                coinbase: {
                  orderId: order.order_id,
                  status: order.status,
                  filledSize: order.filled_size,
                  sizeInQuote: order.size_in_quote,
                  averageFilledPrice: order.average_filled_price,
                  pendingCancel: order.pending_cancel,
                },
              }
            : {}),
        });
        return;
      }
      json(res, 404, { error: "Not found." });
    } catch (error) {
      if (!res.headersSent) {
        json(res, error instanceof Rejected ? error.status : 503, {
          error: errorText(error),
        });
      } else {
        res.end();
      }
    }
  });
  server.requestTimeout = 10_000;
  server.headersTimeout = 10_000;
  return server;
}

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error("Set " + name + ".");
  return value;
}

async function main(): Promise<void> {
  const modeValue = process.env.COINBASE_WEBHOOK_MODE ?? "dry-run";
  if (
    modeValue !== "dry-run" &&
    modeValue !== "preview" &&
    modeValue !== "live"
  ) {
    throw new Error("COINBASE_WEBHOOK_MODE must be dry-run, preview or live.");
  }
  const mode: Mode = modeValue;
  const secret = requiredEnv("WEBHOOK_SECRET");
  if (secret.length < 32)
    throw new Error("WEBHOOK_SECRET must contain at least 32 characters.");
  const products = (process.env.COINBASE_PRODUCTS ?? "BTC-USD,ETH-USD")
    .split(",")
    .map((p) => p.trim());
  if (products.some((p) => !/^[A-Z0-9]+-[A-Z0-9]+$/.test(p))) {
    throw new Error(
      "COINBASE_PRODUCTS must be a comma-separated list such as BTC-USD,ETH-USD.",
    );
  }
  const aliases = products.map((p) => p.replace("-", ""));
  if (new Set(aliases).size !== aliases.length)
    throw new Error("COINBASE_PRODUCTS contains duplicate symbols.");
  const maxValue = process.env.COINBASE_MAX_ORDER_VALUE ?? "100";
  positive(maxValue);
  const port = Number(process.env.PORT ?? "3000");
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error("Invalid PORT.");

  const market = new CBAdvancedTradeClient({}, { timeout: 10_000 });
  const account =
    mode === "dry-run"
      ? undefined
      : new CBAdvancedTradeClient(
          {
            apiKey: requiredEnv("COINBASE_API_KEY"),
            apiSecret: requiredEnv("COINBASE_API_SECRET"),
          },
          { timeout: 10_000 },
        );
  const journal = resolve(
    process.env.WEBHOOK_JOURNAL ??
      "data/coinbase-tradingview-" + mode + ".json",
  );
  mkdirSync(dirname(journal), { recursive: true, mode: 0o700 });
  const lock = journal + ".lock";
  try {
    const fd = openSync(lock, "wx", 0o600);
    try {
      writeFileSync(fd, String(process.pid));
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new Error(
        "Journal lock exists: " +
          lock +
          ". If no receiver is using this journal, remove the lock file.",
      );
    }
    throw error;
  }
  const release = () => {
    if (existsSync(lock)) unlinkSync(lock);
  };
  process.once("exit", release);

  const service = new WebhookService(
    market,
    { mode, secret, products, maxValue, journal },
    account,
  );
  const server = createWebhookServer(service);
  server.on("error", (error) => {
    console.error(error.message);
    process.exit(1);
  });
  server.listen(port, "127.0.0.1", () => {
    console.log(
      "TradingView Coinbase webhook listening on 127.0.0.1:" +
        port +
        " (" +
        mode +
        ")",
    );
  });
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    server.close(() => {
      void service.idle().then(() => process.exit(0));
    });
    server.closeIdleConnections();
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : errorText(error));
    process.exitCode = 1;
  });
}
