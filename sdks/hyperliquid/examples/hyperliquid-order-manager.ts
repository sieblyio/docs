import { randomBytes } from "node:crypto";
import { appendFile, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  RestClient,
  type CancelByCloidWireInput,
  type CancelWireInput,
  type FrontendOpenOrder,
  type ModifyOrderRequest,
  type OrderSide,
  type OrderWireInput,
  type ResolvedAsset,
  type SubmitOrderRequest,
  type SubmitTrailingStopRequest,
  type UpdateLeverageRequest,
} from "@siebly/hyperliquid-api";

export interface OrderInput {
  symbol: string;
  side: OrderSide;
  price?: string;
  size: string;
  timeInForce?: "Gtc" | "Alo" | "Ioc";
  reduceOnly?: boolean;
  market?: boolean;
  clientOrderId?: string;
}

export interface ManagerOptions {
  testnet: boolean;
  accountAddress?: string;
  privateKey?: string;
  vaultAddress?: string;
  journalFile?: string;
  maxOrderValue?: number;
}

function decimal(value: string | undefined, name: string): string {
  if (
    value === undefined ||
    !/^(0|[1-9]\d*)(\.\d+)?$/.test(value) ||
    !Number.isFinite(Number(value)) ||
    Number(value) <= 0
  ) {
    throw new Error(name + " must be a positive decimal string.");
  }
  return value;
}

function canonical(value: string): string {
  return value.includes(".")
    ? value.replace(/0+$/, "").replace(/\.$/, "")
    : value;
}

function checkPrice(value: string, asset: ResolvedAsset, name: string) {
  const price = canonical(decimal(value, name));
  const [integer, fraction = ""] = price.split(".");
  const maxDecimals = (asset.kind === "spot" ? 8 : 6) - (asset.szDecimals ?? 0);
  const significant = (integer + fraction).replace(/^0+/, "").length;
  if (
    fraction.length > 0 &&
    (fraction.length > maxDecimals || significant > 5)
  ) {
    throw new Error(
      name +
        " allows at most 5 significant figures and " +
        Math.max(0, maxDecimals) +
        " decimal places; integer prices are always allowed.",
    );
  }
  return price;
}

// Used only for calculated prices, such as scaled and market orders.
function roundPrice(
  value: number,
  asset: ResolvedAsset,
  direction: "up" | "down",
): string {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error("Calculated price must be positive.");
  }
  const maxDecimals = Math.max(
    0,
    (asset.kind === "spot" ? 8 : 6) - (asset.szDecimals ?? 0),
  );
  const decimals = Math.min(
    maxDecimals,
    Math.max(0, 4 - Math.floor(Math.log10(value))),
  );
  const factor = 10 ** decimals;
  const scaled = Number((value * factor).toFixed(6));
  const rounded =
    (direction === "up" ? Math.ceil(scaled) : Math.floor(scaled)) / factor;
  return checkPrice(canonical(rounded.toFixed(decimals)), asset, "Price");
}

function checkSize(value: string | undefined, asset: ResolvedAsset): string {
  const size = canonical(decimal(value, "Size"));
  if ((size.split(".")[1] ?? "").length > (asset.szDecimals ?? 0)) {
    throw new Error(
      asset.canonicalName +
        " allows at most " +
        asset.szDecimals +
        " decimal places for size.",
    );
  }
  return size;
}

function clientId(value?: string): string {
  const id = value ?? "0x" + randomBytes(16).toString("hex");
  if (!/^0x[0-9a-fA-F]{32}$/.test(id)) {
    throw new Error(
      "Client order ID must be 0x followed by 32 hex characters.",
    );
  }
  return id.toLowerCase();
}

function orderId(value: string | undefined): number | string {
  if (!value) throw new Error("Set --id to an exchange or client order ID.");
  if (value.startsWith("0x")) return clientId(value);
  const id = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(id) || id <= 0) {
    throw new Error("Invalid exchange order ID.");
  }
  return id;
}

function sideValue(value: string | undefined): OrderSide {
  if (value !== "buy" && value !== "sell") {
    throw new Error("--side must be buy or sell.");
  }
  return value;
}

function dexOf(name: string): string | undefined {
  return name.includes(":") ? name.split(":")[0] : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function hasError(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasError);
  if (!isRecord(value)) return false;
  if ("error" in value || value.status === "err") return true;
  return Object.values(value).some(hasError);
}

function flatten(orders: FrontendOpenOrder[]): FrontendOpenOrder[] {
  const result = new Map<number, FrontendOpenOrder>();
  const visit = (items: FrontendOpenOrder[]) => {
    for (const item of items) {
      result.set(item.oid, item);
      if (item.children) visit(item.children);
    }
  };
  visit(orders);
  return [...result.values()];
}

export class HyperliquidOrderManager {
  readonly reader: RestClient;
  private signer?: RestClient;
  constructor(readonly options: ManagerOptions) {
    this.reader = new RestClient(
      {
        testnet: options.testnet,
        accountAddress: options.vaultAddress ?? options.accountAddress,
      },
      { timeout: 10_000 },
    );
  }

  private account() {
    if (!this.options.accountAddress && !this.options.vaultAddress) {
      throw new Error("Set HYPERLIQUID_ACCOUNT_ADDRESS.");
    }
  }

  private writer(): RestClient {
    this.account();
    if (!this.options.privateKey) {
      throw new Error("Set HYPERLIQUID_API_WALLET_KEY to send signed actions.");
    }
    this.signer ??= new RestClient(
      {
        testnet: this.options.testnet,
        accountAddress: this.options.accountAddress,
        privateKey: this.options.privateKey,
        vaultAddress: this.options.vaultAddress,
      },
      { timeout: 10_000 },
    );
    return this.signer;
  }

  async asset(symbol: string | undefined): Promise<ResolvedAsset> {
    if (!symbol) throw new Error("Set --symbol, for example BTC or PURR/USDC.");
    const asset = await this.reader.resolveAsset(symbol);
    if (asset.kind === "outcome") {
      throw new Error("Use a perpetual, Spot or HIP-3 market.");
    }
    if (asset.szDecimals === undefined) {
      throw new Error("Market precision is unavailable for " + symbol + ".");
    }
    return asset;
  }

  async market(symbol: string | undefined) {
    const asset = await this.asset(symbol);
    const dex = dexOf(asset.canonicalName);
    let maxLeverage: number | null = null;
    let delisted = false;
    if (asset.kind !== "spot") {
      const meta = await this.reader.getPerpMetadata(dex ? { dex } : {});
      const item = meta.universe.find((m) => m.name === asset.canonicalName);
      delisted = item?.isDelisted ?? false;
      maxLeverage = item?.maxLeverage ?? null;
    }
    const mids = await this.reader.getAllMids(dex ? { dex } : {});
    const mid = mids[asset.canonicalName] ?? null;
    return {
      asset,
      mid,
      delisted,
      maxLeverage,
      maxPriceDecimals:
        (asset.kind === "spot" ? 8 : 6) - (asset.szDecimals ?? 0),
    };
  }

  async prepare(input: OrderInput): Promise<OrderWireInput> {
    const market = await this.market(input.symbol);
    const { asset, mid } = market;
    if (market.delisted) throw new Error(input.symbol + " is delisted.");
    const side = sideValue(input.side);
    const buy = side === "buy";
    const size = checkSize(input.size, asset);
    if (input.reduceOnly && asset.kind === "spot") {
      throw new Error("Reduce-only orders are for perpetual markets.");
    }
    let price: string;
    if (input.market) {
      if (mid === null) throw new Error("No mid price for " + input.symbol);
      price = roundPrice(
        Number(mid) * (buy ? 1.01 : 0.99),
        asset,
        buy ? "down" : "up",
      );
    } else {
      price = checkPrice(decimal(input.price, "Price"), asset, "Price");
    }
    const value = Number(price) * Number(size);
    if (!input.reduceOnly && value < 10) {
      throw new Error("Order value must be at least 10.");
    }
    this.checkLimit(value);
    return {
      a: asset.assetId,
      b: buy,
      p: price,
      s: size,
      r: input.reduceOnly ?? false,
      t: {
        limit: {
          tif: input.market ? "Ioc" : input.timeInForce ?? "Gtc",
        },
      },
      c: clientId(input.clientOrderId),
    };
  }

  private checkLimit(value: number) {
    const max = this.options.maxOrderValue;
    if (max !== undefined && value > max) {
      throw new Error(
        "Order value " + value + " exceeds HYPERLIQUID_MAX_ORDER_VALUE.",
      );
    }
  }

  private async journal(entry: Record<string, unknown>) {
    const file = this.options.journalFile ?? "hyperliquid-orders.jsonl";
    await mkdir(path.dirname(path.resolve(file)), { recursive: true });
    await appendFile(
      file,
      JSON.stringify({
        time: new Date().toISOString(),
        network: this.options.testnet ? "testnet" : "mainnet",
        account: this.options.vaultAddress ?? this.options.accountAddress,
        ...entry,
      }) + "\n",
      { mode: 0o600 },
    );
  }

  async write(
    action: string,
    request: unknown,
    execute: boolean,
    send: (client: RestClient) => Promise<unknown>,
  ) {
    const network = this.options.testnet ? "testnet" : "mainnet";
    if (!execute) return { network, sent: false, action, request };
    const client = this.writer();
    const operation = randomBytes(8).toString("hex");
    // Save client IDs before sending so an interrupted request can be recovered.
    await this.journal({ operation, action, state: "sending", request });
    console.error(
      "Operation " +
        operation +
        ": see " +
        (this.options.journalFile ?? "hyperliquid-orders.jsonl"),
    );
    try {
      const response = await send(client);
      await this.journal({ operation, action, state: "response", response });
      return { network, sent: true, operation, action, request, response };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      await this.journal({
        operation,
        action,
        state: "unresolved",
        error: detail,
      });
      throw new Error(
        detail +
          ". No automatic retry was made. Check the journal, order status and fills before sending another order.",
      );
    }
  }

  submit(request: SubmitOrderRequest, execute: boolean) {
    const ids = request.orders.flatMap((o) => (o.c ? [o.c] : []));
    if (new Set(ids).size !== ids.length) {
      throw new Error("Each order needs a unique client order ID.");
    }
    const total = request.orders
      .filter((o) => !o.r)
      .reduce((sum, o) => sum + Number(o.p) * Number(o.s), 0);
    this.checkLimit(total);
    return this.write("submit", request, execute, (c) =>
      c.submitOrder(request),
    );
  }

  async bracket(
    input: OrderInput,
    takeProfit: string | undefined,
    stopLoss: string | undefined,
  ): Promise<SubmitOrderRequest> {
    const asset = await this.asset(input.symbol);
    if (asset.kind === "spot") {
      throw new Error(
        "Bracket orders are supported here for perpetual markets.",
      );
    }
    if (input.reduceOnly)
      throw new Error("A bracket entry cannot be reduce-only.");
    const entry = await this.prepare(input);
    const tp = checkPrice(decimal(takeProfit, "--tp"), asset, "--tp");
    const sl = checkPrice(decimal(stopLoss, "--sl"), asset, "--sl");
    const reference = input.market
      ? Number((await this.market(input.symbol)).mid)
      : Number(entry.p);
    this.checkExitLevels(entry.b, reference, tp, sl);
    return {
      grouping: "normalTpsl",
      orders: [entry, ...this.exits(entry, tp, sl)],
    };
  }

  private checkExitLevels(
    long: boolean,
    reference: number,
    tp: string,
    sl: string,
  ) {
    const valid = long
      ? Number(tp) > reference && Number(sl) < reference
      : Number(tp) < reference && Number(sl) > reference;
    if (!valid) {
      throw new Error(
        "Take profit and stop loss must be on opposite sides of the entry or current price.",
      );
    }
  }

  private exits(
    entry: OrderWireInput,
    tp?: string,
    sl?: string,
  ): OrderWireInput[] {
    const result: OrderWireInput[] = [];
    for (const [kind, price] of [
      ["tp", tp],
      ["sl", sl],
    ] as const) {
      if (price === undefined) continue;
      result.push({
        a: entry.a,
        b: !entry.b,
        p: price,
        s: entry.s,
        r: true,
        t: { trigger: { isMarket: true, tpsl: kind, triggerPx: price } },
        c: clientId(),
      });
    }
    return result;
  }

  async position(symbol: string | undefined) {
    this.account();
    const asset = await this.asset(symbol);
    if (asset.kind === "spot") throw new Error("Choose a perpetual market.");
    const dex = dexOf(asset.canonicalName);
    const summary = await this.reader.getPerpAccountSummary(dex ? { dex } : {});
    const position = summary.assetPositions.find(
      (p) => p.position.coin === asset.canonicalName,
    )?.position;
    if (!position || Number(position.szi) === 0) {
      throw new Error("No open position for " + asset.canonicalName + ".");
    }
    return { asset, position };
  }

  async protect(
    symbol: string | undefined,
    takeProfit: string | undefined,
    stopLoss: string | undefined,
  ): Promise<SubmitOrderRequest> {
    if (!takeProfit && !stopLoss) throw new Error("Set --tp, --sl or both.");
    const { asset, position } = await this.position(symbol);
    const { mid } = await this.market(asset.canonicalName);
    if (mid === null) throw new Error("No mid price for this market.");
    const long = Number(position.szi) > 0;
    const tp =
      takeProfit === undefined
        ? undefined
        : checkPrice(takeProfit, asset, "--tp");
    const sl =
      stopLoss === undefined ? undefined : checkPrice(stopLoss, asset, "--sl");
    for (const [kind, price] of [
      ["tp", tp],
      ["sl", sl],
    ] as const) {
      if (price === undefined) continue;
      const above = (kind === "tp") === long;
      if (above ? Number(price) <= Number(mid) : Number(price) >= Number(mid)) {
        throw new Error(
          kind + " trigger is on the wrong side of the current price.",
        );
      }
    }
    const entry: OrderWireInput = {
      a: asset.assetId,
      b: long,
      p: canonical(Number(mid).toFixed(8)),
      s: position.szi.replace(/^-/, ""),
      r: false,
      t: { limit: { tif: "Gtc" } },
    };
    return { grouping: "na", orders: this.exits(entry, tp, sl) };
  }

  async scaled(
    symbol: string | undefined,
    side: OrderSide,
    from: string | undefined,
    to: string | undefined,
    count: number,
    size: string | undefined,
    timeInForce: "Gtc" | "Alo" = "Alo",
  ): Promise<SubmitOrderRequest> {
    if (!Number.isInteger(count) || count < 2 || count > 20) {
      throw new Error("--count must be an integer from 2 to 20.");
    }
    const start = Number(decimal(from, "--from"));
    const end = Number(decimal(to, "--to"));
    if (start === end) throw new Error("--from and --to must differ.");
    const asset = await this.asset(symbol);
    const orders: OrderWireInput[] = [];
    for (let i = 0; i < count; i++) {
      const raw = start + ((end - start) * i) / (count - 1);
      const price = roundPrice(raw, asset, side === "buy" ? "down" : "up");
      if (orders.some((o) => o.p === price)) {
        throw new Error(
          "Rounded prices overlap. Widen the range or reduce --count.",
        );
      }
      orders.push(
        await this.prepare({
          symbol: asset.canonicalName,
          side,
          price,
          size: decimal(size, "--size"),
          timeInForce,
        }),
      );
    }
    return { grouping: "na", orders };
  }

  async open(dex?: string, symbol?: string) {
    this.account();
    let targetDex = dex;
    let coin: string | undefined;
    if (symbol) {
      const asset = await this.asset(symbol);
      coin = asset.canonicalName;
      const symbolDex = dexOf(coin);
      if (dex && dex !== symbolDex) {
        throw new Error("--dex does not match --symbol.");
      }
      targetDex = symbolDex;
    }
    const orders = flatten(
      await this.reader.getFrontendOpenOrders(
        targetDex ? { dex: targetDex } : {},
      ),
    );
    return orders.filter((o) => !coin || o.coin === coin);
  }

  async status(id: string | undefined) {
    this.account();
    return this.reader.getOrderStatus({ oid: orderId(id) });
  }

  async find(id: string | undefined): Promise<FrontendOpenOrder> {
    const result = await this.status(id);
    if (result.status === "unknownOid") {
      throw new Error("Order not found for this account.");
    }
    if (result.order.status !== "open" && result.order.status !== "triggered") {
      throw new Error("Order is no longer open: " + result.order.status);
    }
    return result.order.order;
  }

  async cancel(id: string | undefined, execute: boolean) {
    const parsed = orderId(id);
    const order = await this.find(id);
    if (typeof parsed === "number") {
      const cancels: CancelWireInput[] = [{ a: order.coin, o: parsed }];
      return this.write("cancel", cancels, execute, (c) =>
        c.cancelOrders({ cancels }),
      );
    }
    const cancels: CancelByCloidWireInput[] = [
      { asset: order.coin, cloid: parsed },
    ];
    return this.write("cancel", cancels, execute, (c) =>
      c.cancelOrdersByClientOrderId({ cancels }),
    );
  }

  async cancelAll(
    dex: string | undefined,
    symbol: string | undefined,
    execute: boolean,
  ) {
    const orders = await this.open(dex, symbol);
    const cancels: CancelWireInput[] = orders.map((o) => ({
      a: o.coin,
      o: o.oid,
    }));
    if (!cancels.length)
      return { sent: false, message: "No matching open orders." };
    if (!execute) {
      return { sent: false, action: "cancel-all", cancels };
    }
    const responses = [];
    for (let i = 0; i < cancels.length; i += 20) {
      const chunk = cancels.slice(i, i + 20);
      const result = await this.write("cancel-all", chunk, true, (c) =>
        c.cancelOrders({ cancels: chunk }),
      );
      responses.push(result);
    }
    return { sent: true, action: "cancel-all", responses };
  }

  async modify(
    id: string | undefined,
    price: string | undefined,
    size: string | undefined,
    execute: boolean,
  ) {
    if (!price && !size) throw new Error("Set --price, --size or both.");
    const order = await this.find(id);
    if (order.isTrigger || (order.tif !== "Gtc" && order.tif !== "Alo")) {
      throw new Error("This command modifies resting limit orders only.");
    }
    const replacement = await this.prepare({
      symbol: order.coin,
      side: order.side === "B" ? "buy" : "sell",
      price: price ?? order.limitPx,
      size: size ?? order.sz,
      timeInForce: order.tif,
      reduceOnly: order.reduceOnly,
      clientOrderId: order.cloid ?? undefined,
    });
    const request: ModifyOrderRequest = {
      oid: orderId(id),
      order: replacement,
    };
    return this.write("modify", request, execute, (c) =>
      c.modifyOrder(request),
    );
  }

  async historyExport(
    dex: string | undefined,
    symbol: string | undefined,
    kind: "history" | "fills",
  ) {
    this.account();
    const coin = symbol ? (await this.asset(symbol)).canonicalName : undefined;
    const matches = (name: string) =>
      (!coin || name === coin) &&
      (dex === undefined || dexOf(name) === (dex || undefined));
    if (kind === "fills") {
      const fills = await this.reader.getUserFills();
      return fills
        .filter((f) => matches(f.coin))
        .sort((a, b) => b.time - a.time)
        .map((f) => ({
          time: new Date(f.time).toISOString(),
          coin: f.coin,
          side: f.side === "B" ? "buy" : "sell",
          orderId: f.oid,
          tradeId: f.tid,
          price: f.px,
          size: f.sz,
        }));
    }
    const history = await this.reader.getOrderHistory();
    return history
      .filter((h) => matches(h.order.coin))
      .sort((a, b) => b.statusTimestamp - a.statusTimestamp)
      .map((h) => ({
        time: new Date(h.statusTimestamp).toISOString(),
        coin: h.order.coin,
        side: h.order.side === "B" ? "buy" : "sell",
        orderId: h.order.oid,
        clientOrderId: h.order.cloid ?? "",
        price: h.order.limitPx,
        remainingSize: h.order.sz,
        status: h.status,
      }));
  }
}

function toCsv(rows: Record<string, string | number>[]): string {
  if (!rows.length) return "";
  const keys = Object.keys(rows[0]);
  const cell = (value: string | number) => {
    let text = String(value);
    if (
      typeof value === "string" &&
      /^[=+\-@]/.test(text) &&
      !/^@\d+$/.test(text)
    ) {
      text = "'" + text;
    }
    return '"' + text.replace(/"/g, '""') + '"';
  };
  return [
    keys.map(cell).join(","),
    ...rows.map((row) => keys.map((key) => cell(row[key])).join(",")),
  ].join("\n");
}

const usage = `Usage: hyperliquid-order-manager.mts <command> [options]
Commands: rules, limit, market, bracket, protect, scaled, batch,
          account, open, status, modify, cancel, cancel-all,
          leverage, close, trailing, schedule-cancel,
          history, fills
Writes are previews unless --execute is supplied. See the orders guide.`;

async function main() {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    strict: true,
    options: {
      symbol: { type: "string" },
      side: { type: "string" },
      price: { type: "string" },
      size: { type: "string" },
      tif: { type: "string" },
      tp: { type: "string" },
      sl: { type: "string" },
      id: { type: "string" },
      cloid: { type: "string" },
      dex: { type: "string" },
      from: { type: "string" },
      to: { type: "string" },
      count: { type: "string" },
      file: { type: "string" },
      leverage: { type: "string" },
      margin: { type: "string" },
      retracement: { type: "string" },
      seconds: { type: "string" },
      format: { type: "string" },
      market: { type: "boolean" },
      "reduce-only": { type: "boolean" },
      clear: { type: "boolean" },
      execute: { type: "boolean" },
      help: { type: "boolean" },
    },
  });
  const command = positionals[0];
  if (!command || v.help) {
    console.log(usage);
    return;
  }
  if (positionals.length > 1)
    throw new Error("Unexpected positional argument.");
  const network = process.env.HYPERLIQUID_TESTNET ?? "true";
  if (network !== "true" && network !== "false") {
    throw new Error("HYPERLIQUID_TESTNET must be true or false.");
  }
  const maxValue = process.env.HYPERLIQUID_MAX_ORDER_VALUE;
  const manager = new HyperliquidOrderManager({
    testnet: network === "true",
    accountAddress: process.env.HYPERLIQUID_ACCOUNT_ADDRESS || undefined,
    privateKey: process.env.HYPERLIQUID_API_WALLET_KEY || undefined,
    vaultAddress: process.env.HYPERLIQUID_VAULT_ADDRESS || undefined,
    journalFile: process.env.HYPERLIQUID_ORDER_JOURNAL || undefined,
    maxOrderValue:
      maxValue === undefined || maxValue === ""
        ? undefined
        : Number(decimal(maxValue, "HYPERLIQUID_MAX_ORDER_VALUE")),
  });
  const execute = v.execute ?? false;
  const tif = v.tif ?? "Gtc";
  if (tif !== "Gtc" && tif !== "Alo" && tif !== "Ioc") {
    throw new Error("--tif must be Gtc, Alo or Ioc.");
  }
  const input = (): OrderInput => ({
    symbol:
      v.symbol ??
      (() => {
        throw new Error("Set --symbol.");
      })(),
    side: sideValue(v.side),
    price: v.price,
    size: decimal(v.size, "--size"),
    timeInForce: tif,
    reduceOnly: v["reduce-only"] ?? false,
    market: command === "market" || (v.market ?? false),
    clientOrderId: v.cloid,
  });
  let result: unknown;

  switch (command) {
    case "rules":
      result = await manager.market(v.symbol);
      break;
    case "limit":
    case "market":
      result = await manager.submit(
        { grouping: "na", orders: [await manager.prepare(input())] },
        execute,
      );
      break;
    case "bracket":
      result = await manager.submit(
        await manager.bracket(input(), v.tp, v.sl),
        execute,
      );
      break;
    case "protect":
      result = await manager.submit(
        await manager.protect(v.symbol, v.tp, v.sl),
        execute,
      );
      break;
    case "scaled": {
      if (tif === "Ioc") throw new Error("Scaled orders use Gtc or Alo.");
      result = await manager.submit(
        await manager.scaled(
          v.symbol,
          sideValue(v.side),
          v.from,
          v.to,
          Number(v.count),
          v.size,
          tif,
        ),
        execute,
      );
      break;
    }
    case "batch": {
      if (!v.file) throw new Error("Set --file to a JSON array of orders.");

      const data: unknown = JSON.parse(await readFile(v.file, "utf8"));
      if (!Array.isArray(data) || data.length < 1 || data.length > 20) {
        throw new Error("Batch file must contain 1 to 20 orders.");
      }
      const orders: OrderWireInput[] = [];
      for (const item of data) {
        if (
          !isRecord(item) ||
          typeof item.symbol !== "string" ||
          typeof item.side !== "string" ||
          typeof item.price !== "string" ||
          typeof item.size !== "string"
        ) {
          throw new Error(
            "Each batch order needs symbol, side, price and size strings.",
          );
        }
        const itemTif = item.timeInForce ?? "Gtc";
        if (itemTif !== "Gtc" && itemTif !== "Alo" && itemTif !== "Ioc") {
          throw new Error("Invalid timeInForce in batch file.");
        }
        if (
          item.reduceOnly !== undefined &&
          typeof item.reduceOnly !== "boolean"
        ) {
          throw new Error("reduceOnly must be a boolean.");
        }
        if (
          item.clientOrderId !== undefined &&
          typeof item.clientOrderId !== "string"
        ) {
          throw new Error("clientOrderId must be a string.");
        }
        orders.push(
          await manager.prepare({
            symbol: item.symbol,
            side: sideValue(item.side),
            price: item.price,
            size: item.size,
            timeInForce: itemTif,
            reduceOnly: item.reduceOnly,
            clientOrderId: item.clientOrderId,
          }),
        );
      }
      result = await manager.submit({ grouping: "na", orders }, execute);
      break;
    }
    case "open":
      result = await manager.open(v.dex, v.symbol);
      break;
    case "account": {
      if (!manager.options.accountAddress && !manager.options.vaultAddress) {
        throw new Error("Set HYPERLIQUID_ACCOUNT_ADDRESS.");
      }
      let dex = v.dex;
      if (v.symbol) dex = dexOf((await manager.asset(v.symbol)).canonicalName);
      const [perp, spot] = await Promise.all([
        manager.reader.getPerpAccountSummary(dex ? { dex } : {}),
        manager.reader.getSpotBalances(),
      ]);
      result = {
        accountValue: perp.marginSummary.accountValue,
        withdrawable: perp.withdrawable,
        positions: perp.assetPositions.map(({ position: p }) => ({
          coin: p.coin,
          size: p.szi,
          entryPrice: p.entryPx,
          value: p.positionValue,
          liquidationPrice: p.liquidationPx,
          leverage: p.leverage,
        })),
        spot: spot.balances.map((b) => ({
          coin: b.coin,
          total: b.total,
          hold: b.hold,
        })),
      };
      break;
    }
    case "status":
      result = await manager.status(v.id);
      if (isRecord(result) && result.status === "unknownOid")
        process.exitCode = 1;
      break;
    case "modify":
      result = await manager.modify(v.id, v.price, v.size, execute);
      break;
    case "cancel":
      result = await manager.cancel(v.id, execute);
      break;
    case "cancel-all":
      result = await manager.cancelAll(v.dex, v.symbol, execute);
      break;
    case "close": {
      const { asset, position } = await manager.position(v.symbol);
      const full = position.szi.replace(/^-/, "");
      const size = checkSize(v.size ?? full, asset);
      if (Number(size) > Number(full)) {
        throw new Error("Close size exceeds the current position.");
      }
      const order = await manager.prepare({
        symbol: asset.canonicalName,
        side: Number(position.szi) > 0 ? "sell" : "buy",
        size,
        market: true,
        reduceOnly: true,
        clientOrderId: v.cloid,
      });
      result = await manager.submit(
        { grouping: "na", orders: [order] },
        execute,
      );
      break;
    }
    case "leverage": {
      const { asset, maxLeverage, delisted } = await manager.market(v.symbol);
      if (asset.kind === "spot" || delisted || maxLeverage === null) {
        throw new Error("Choose a listed perpetual market.");
      }
      const leverage = Number(v.leverage);
      if (
        !Number.isInteger(leverage) ||
        leverage < 1 ||
        leverage > maxLeverage
      ) {
        throw new Error(
          "--leverage must be an integer from 1 to " + maxLeverage + ".",
        );
      }
      if (v.margin !== "cross" && v.margin !== "isolated") {
        throw new Error("Set --margin to cross or isolated.");
      }
      const request: UpdateLeverageRequest = {
        asset: asset.assetId,
        isCross: v.margin === "cross",
        leverage,
      };
      result = await manager.write("leverage", request, execute, (c) =>
        c.updateLeverage(request),
      );
      break;
    }
    case "trailing": {
      const { asset, position } = await manager.position(v.symbol);
      const full = position.szi.replace(/^-/, "");
      const size = checkSize(v.size ?? full, asset);
      if (Number(size) > Number(full)) {
        throw new Error("Trailing stop size exceeds the current position.");
      }
      const pct = decimal(v.retracement, "--retracement");
      if (Number(pct) >= 100)
        throw new Error("--retracement must be below 100.");
      const request: SubmitTrailingStopRequest = {
        asset: asset.assetId,
        isBuy: Number(position.szi) < 0,
        sz: size,
        reduceOnly: true,
        retracement: { pct: pct + "%" },
        activationPx: null,
      };
      result = await manager.write("trailing", request, execute, (c) =>
        c.submitTrailingStop(request),
      );
      break;
    }
    case "schedule-cancel": {
      if (v.clear && v.seconds !== undefined) {
        throw new Error("Use either --clear or --seconds.");
      }
      const seconds = Number(v.seconds);
      if (
        !v.clear &&
        (!Number.isInteger(seconds) || seconds < 10 || seconds > 86400)
      ) {
        throw new Error("Set --seconds from 10 to 86400, or use --clear.");
      }
      const request = v.clear ? {} : { time: Date.now() + seconds * 1000 };
      result = await manager.write("schedule-cancel", request, execute, (c) =>
        c.setCancelAllAfter(request),
      );
      break;
    }
    case "history":
    case "fills": {
      const dex =
        v.dex ??
        (v.symbol
          ? dexOf((await manager.asset(v.symbol)).canonicalName)
          : undefined);
      const rows = await manager.historyExport(dex, v.symbol, command);
      const format = v.format ?? "json";
      if (format === "csv") {
        console.log(toCsv(rows));
        return;
      }
      if (format !== "json") throw new Error("--format must be json or csv.");
      result = rows;
      break;
    }
    default:
      throw new Error("Unknown command: " + command + "\n" + usage);
  }
  if (v.format !== undefined && v.format !== "json") {
    throw new Error("CSV output is available for history and fills.");
  }
  console.log(JSON.stringify(result, null, 2));
  if (hasError(result)) process.exitCode = 1;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
