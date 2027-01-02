import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  DefaultLogger,
  RestClient,
  WebsocketClient,
  type CancelByCloidWireInput,
  type ExtraAgent,
  type OrderBookResponse,
  type ResolvedAsset,
  type SubmitLimitOrderRequest,
  type WebsocketSubscription,
} from "@siebly/hyperliquid-api";

// Writes always target Testnet. Mainnet is used only for public comparison data.
const testnet = new RestClient({ testnet: true }, { timeout: 10_000 });
const mainnet = new RestClient({}, { timeout: 10_000 });

interface Check {
  name: string;
  status: "pass" | "warn" | "fail";
  detail: string;
  durationMs: number;
}

interface MarketRow {
  network: "testnet" | "mainnet";
  dex: string;
  coin: string;
  sizeDecimals: number;
  maxLeverage: number;
  delisted: boolean;
  markPrice: string | null;
  midPrice: string | null;
  volume24h: string | null;
}

interface TestOrder {
  network: "testnet";
  account: string;
  coin: string;
  clientOrderId: string;
  request: SubmitLimitOrderRequest;
  createdAt: string;
  state:
    | "sending"
    | "submitted"
    | "cancelled"
    | "filled"
    | "rejected"
    | "check-required";
  detail?: string;
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));
const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

function numeric(
  value: string | undefined,
  name: string,
  min: number,
  max: number,
  whole = false,
): number {
  const n = value === undefined || value.trim() === "" ? NaN : Number(value);
  if (
    !Number.isFinite(n) ||
    n < min ||
    n > max ||
    (whole && !Number.isInteger(n))
  ) {
    throw new Error(
      "--" +
        name +
        " must be " +
        (whole ? "an integer" : "a number") +
        " from " +
        min +
        " to " +
        max +
        ".",
    );
  }
  return n;
}

function address(value: string | undefined, name: string): string {
  if (!value || !/^0x[\da-fA-F]{40}$/.test(value)) {
    throw new Error(
      "Set " + name + " to a public address: 0x followed by 40 hex characters.",
    );
  }
  return value;
}

function optionalAccount(): string | undefined {
  const value = process.env.HYPERLIQUID_ACCOUNT_ADDRESS;
  return value ? address(value, "HYPERLIQUID_ACCOUNT_ADDRESS") : undefined;
}

function requiredAccount(): string {
  return address(optionalAccount(), "HYPERLIQUID_ACCOUNT_ADDRESS");
}

function dexOf(coin: string): string | undefined {
  return coin.includes(":") ? coin.split(":")[0] : undefined;
}

function depth(book: OrderBookResponse) {
  const [bids, asks] = book.levels;
  const bid = bids[0] ? Number(bids[0].px) : null;
  const ask = asks[0] ? Number(asks[0].px) : null;
  const mid = bid !== null && ask !== null ? (bid + ask) / 2 : null;
  return {
    coin: book.coin,
    time: new Date(book.time).toISOString(),
    bestBid: bid,
    bestAsk: ask,
    spread: bid !== null && ask !== null ? ask - bid : null,
    spreadPercent:
      bid !== null && ask !== null && mid ? ((ask - bid) / mid) * 100 : null,
    bidValue: bids.reduce(
      (sum, level) => sum + Number(level.px) * Number(level.sz),
      0,
    ),
    askValue: asks.reduce(
      (sum, level) => sum + Number(level.px) * Number(level.sz),
      0,
    ),
    bidLevels: bids.length,
    askLevels: asks.length,
  };
}

async function markets(
  client: RestClient,
  network: MarketRow["network"],
  dex?: string,
): Promise<MarketRow[]> {
  const [meta, contexts] = await client.getPerpAssetContexts(
    dex ? { dex } : {},
  );
  return meta.universe.map((asset, index) => {
    const context = contexts[index];
    return {
      network,
      dex: dex ?? "main",
      coin: asset.name,
      sizeDecimals: asset.szDecimals,
      maxLeverage: asset.maxLeverage,
      delisted: asset.isDelisted ?? false,
      markPrice: context?.markPx ?? null,
      midPrice: context?.midPx ?? null,
      volume24h: context?.dayNtlVlm ?? null,
    };
  });
}

async function spotMarkets(client: RestClient) {
  const [meta, contexts] = await client.getSpotAssetContexts();
  const tokens = new Map(meta.tokens.map((token) => [token.index, token]));
  const quotes = new Map(contexts.map((context) => [context.coin, context]));
  return meta.universe.map((pair) => {
    const base = tokens.get(pair.tokens[0]);
    const quote = tokens.get(pair.tokens[1]);
    const context = quotes.get(pair.name);
    return {
      coin: pair.name,
      pair:
        (base?.name ?? String(pair.tokens[0])) +
        "/" +
        (quote?.name ?? String(pair.tokens[1])),
      sizeDecimals: base?.szDecimals ?? null,
      markPrice: context?.markPx ?? null,
      midPrice: context?.midPx ?? null,
    };
  });
}

async function stream(
  marketsToWatch: string[],
  seconds: number,
  account?: string,
) {
  const assets: ResolvedAsset[] = [];
  for (const name of marketsToWatch)
    assets.push(await testnet.resolveAsset(name));
  const topics: WebsocketSubscription[] = [];
  for (const asset of assets) {
    topics.push({ type: "l2Book", coin: asset.canonicalName });
    topics.push({ type: "trades", coin: asset.canonicalName });
  }
  if (account) {
    topics.push({ type: "orderUpdates", user: account });
    topics.push({ type: "userFills", user: account });
  }

  const ws = new WebsocketClient(
    { testnet: true },
    { ...DefaultLogger, info() {} },
  );
  const books = new Map<string, ReturnType<typeof depth>>();
  const counts: Record<string, number> = {};
  const errors: string[] = [];
  let reconnects = 0;
  let interrupted = false;

  try {
    await new Promise<void>((resolve) => {
      const stop = () => {
        clearTimeout(timer);
        process.removeListener("SIGINT", interrupt);
        process.removeListener("SIGTERM", interrupt);
        resolve();
      };
      const interrupt = () => {
        interrupted = true;
        stop();
      };
      const timer = setTimeout(stop, seconds * 1000);
      process.once("SIGINT", interrupt);
      process.once("SIGTERM", interrupt);

      ws.on("message", (event) => {
        counts[event.channel] = (counts[event.channel] ?? 0) + 1;
        if (event.channel === "l2Book") {
          books.set(event.data.coin, depth(event.data));
          console.error(
            JSON.stringify({
              network: "testnet",
              channel: "l2Book",
              ...depth(event.data),
            }),
          );
        } else if (event.channel === "orderUpdates") {
          for (const update of event.data) {
            console.error(
              JSON.stringify({
                orderId: update.order.oid,
                coin: update.order.coin,
                status: update.status,
              }),
            );
          }
        } else if (event.channel === "userFills") {
          for (const fill of event.data.fills) {
            if (!event.data.isSnapshot) {
              console.error(
                JSON.stringify({
                  fill: fill.tid,
                  orderId: fill.oid,
                  coin: fill.coin,
                  price: fill.px,
                  size: fill.sz,
                }),
              );
            }
          }
        }
      });
      ws.on("exception", (error) => {
        errors.push(message(error));
      });
      ws.on("reconnected", () => {
        reconnects++;
      });
      ws.subscribe(topics).catch((error: unknown) => {
        errors.push(message(error));
        stop();
      });
    });
  } finally {
    ws.closeAll();
  }

  const missing = assets
    .filter((asset) => !books.has(asset.canonicalName))
    .map((asset) => asset.canonicalName);
  return {
    network: "testnet",
    seconds,
    interrupted,
    reconnects,
    messages: counts,
    orderBooks: [...books.values()],
    missingOrderBooks: missing,
    errors,
    ok: missing.length === 0 && errors.length === 0 && !interrupted,
  };
}

function agentStatus(agent: ExtraAgent, now: number) {
  return {
    address: agent.address,
    name: agent.name,
    expiresAt:
      agent.validUntil === null
        ? null
        : new Date(agent.validUntil).toISOString(),
    expired: agent.validUntil !== null && agent.validUntil <= now,
    expiresSoon:
      agent.validUntil !== null &&
      agent.validUntil > now &&
      agent.validUntil - now < 3 * 86_400_000,
  };
}

async function accountReport(account: string, dex?: string) {
  const [summary, balances, orders, agents, role, rateLimit] =
    await Promise.all([
      testnet.getPerpAccountSummary({ user: account, ...(dex ? { dex } : {}) }),
      testnet.getSpotBalances({ user: account }),
      testnet.getOpenOrders({ user: account, ...(dex ? { dex } : {}) }),
      testnet.getExtraAgents({ user: account }),
      testnet.getUserRole({ user: account }),
      testnet.getUserRateLimit({ user: account }),
    ]);
  const warnings: string[] = [];
  if (role.role === "agent") {
    warnings.push(
      "This is an API wallet. Use the master account address for account reads.",
    );
  }
  if (role.role === "missing") {
    warnings.push(
      "This account was not found on Testnet. Check the address and Testnet funding.",
    );
  }
  const balanceAvailable =
    Number(summary.marginSummary.accountValue) > 0 ||
    balances.balances.some(
      (balance) => Number(balance.total) - Number(balance.hold) > 0,
    );
  if (!balanceAvailable)
    warnings.push("No available Testnet balance was found for this account.");

  let apiWallet = null;
  const walletAddress = process.env.HYPERLIQUID_API_WALLET_ADDRESS;
  if (walletAddress) {
    const wallet = address(walletAddress, "HYPERLIQUID_API_WALLET_ADDRESS");
    const walletRole = await testnet.getUserRole({ user: wallet });
    const approved =
      walletRole.role === "agent" && same(walletRole.data.user, account);
    const details = agents.find((agent) => same(agent.address, wallet));
    const status = details ? agentStatus(details, Date.now()) : null;
    const valid = approved && !status?.expired;
    if (!valid)
      warnings.push(
        "The API wallet is not approved for this account on Testnet or has expired.",
      );
    if (status?.expiresSoon)
      warnings.push("The API wallet expires within three days.");
    apiWallet = {
      address: wallet,
      approved: valid,
      expiresAt: status?.expiresAt ?? null,
    };
  }

  return {
    network: "testnet",
    account,
    dex: dex ?? "main",
    role: role.role,
    accountValue: summary.marginSummary.accountValue,
    marginUsed: summary.marginSummary.totalMarginUsed,
    withdrawable: summary.withdrawable,
    balances: balances.balances.map((balance) => ({
      coin: balance.coin,
      total: balance.total,
      held: balance.hold,
      available: Number(balance.total) - Number(balance.hold),
    })),
    positions: summary.assetPositions.map(({ position }) => ({
      coin: position.coin,
      size: position.szi,
      entryPrice: position.entryPx,
      unrealisedPnl: position.unrealizedPnl,
      liquidationPrice: position.liquidationPx,
    })),
    openOrders: orders,
    apiWallets: agents.map((agent) => agentStatus(agent, Date.now())),
    apiWallet,
    requestUsage: rateLimit,
    warnings,
  };
}

async function diagnose(symbol: string, seconds: number) {
  const checks: Check[] = [];
  async function check(
    name: string,
    run: () => Promise<string | Omit<Check, "name" | "durationMs">>,
  ) {
    const start = Date.now();
    try {
      const result = await run();
      checks.push({
        name,
        ...(typeof result === "string"
          ? { status: "pass" as const, detail: result }
          : result),
        durationMs: Date.now() - start,
      });
    } catch (error) {
      checks.push({
        name,
        status: "fail",
        detail: message(error),
        durationMs: Date.now() - start,
      });
    }
  }

  await check("Testnet REST connection and clock", async () => {
    const status = await testnet.getExchangeStatus();
    const difference = Date.now() - status.time;
    if (status.specialStatuses || Math.abs(difference) > 5_000) {
      return {
        status: "warn",
        detail:
          status.specialStatuses ??
          "Local clock differs from the exchange by " + difference + " ms.",
      };
    }
    return "Clock difference " + difference + " ms.";
  });

  await check("Market metadata", async () => {
    const market = await activeMarket(symbol);
    return (
      market.asset.canonicalName +
      " (" +
      market.asset.kind +
      "), size decimals " +
      market.asset.szDecimals +
      "."
    );
  });

  await check("Order book", async () => {
    const asset = await testnet.resolveAsset(symbol);
    const book = depth(
      await testnet.getOrderBook({ coin: asset.canonicalName }),
    );
    if (book.bestBid === null || book.bestAsk === null) {
      return {
        status: "warn",
        detail: "One or both sides of the order book are empty.",
      };
    }
    return (
      "Bid " +
      book.bestBid +
      ", ask " +
      book.bestAsk +
      ", spread " +
      book.spreadPercent?.toFixed(3) +
      "%."
    );
  });

  await check("Recent candles", async () => {
    const endTime = Date.now();
    const candles = await testnet.getCandles({
      coin: symbol,
      interval: "1h",
      startTime: endTime - 24 * 3_600_000,
      endTime,
    });
    if (!candles.length)
      return { status: "warn", detail: "No candles in the last 24 hours." };
    return candles.length + " hourly candles in the last 24 hours.";
  });

  await check("WebSocket", async () => {
    const result = await stream([symbol], seconds, optionalAccount());
    if (result.errors.length)
      return { status: "fail", detail: result.errors.join("; ") };
    if (!result.ok)
      return {
        status: "warn",
        detail:
          "The WebSocket check did not receive an order book within the time limit.",
      };
    return (
      "Received Testnet order book updates; " +
      result.reconnects +
      " reconnections."
    );
  });

  const account = optionalAccount();
  if (account) {
    await check("Testnet account", async () => {
      const asset = await testnet.resolveAsset(symbol);
      const report = await accountReport(account, dexOf(asset.canonicalName));
      if (report.apiWallet && !report.apiWallet.approved) {
        return { status: "fail", detail: report.warnings.join(" ") };
      }
      if (report.warnings.length)
        return { status: "warn", detail: report.warnings.join(" ") };
      return (
        report.openOrders.length +
        " open orders and " +
        report.positions.length +
        " positions."
      );
    });
  }

  return {
    network: "testnet",
    checkedAt: new Date().toISOString(),
    ok: !checks.some((item) => item.status === "fail"),
    checks,
  };
}

async function compare(dex?: string) {
  const [testMain, liveMain, testSpot, liveSpot] = await Promise.all([
    markets(testnet, "testnet", dex),
    markets(mainnet, "mainnet", dex),
    spotMarkets(testnet),
    spotMarkets(mainnet),
  ]);
  const live = new Map(liveMain.map((market) => [market.coin, market]));
  const test = new Set(testMain.map((market) => market.coin));
  const shared = [];
  const testnetOnly: string[] = [];
  for (const market of testMain) {
    const other = live.get(market.coin);
    if (!other) {
      if (!market.delisted) testnetOnly.push(market.coin);
      continue;
    }
    const t = market.markPrice === null ? null : Number(market.markPrice);
    const m = other.markPrice === null ? null : Number(other.markPrice);
    shared.push({
      coin: market.coin,
      testnetMark: t,
      mainnetMark: m,
      priceDifferencePercent:
        t !== null && m !== null && m > 0 ? ((t - m) / m) * 100 : null,
      testnetSizeDecimals: market.sizeDecimals,
      mainnetSizeDecimals: other.sizeDecimals,
      testnetMaxLeverage: market.maxLeverage,
      mainnetMaxLeverage: other.maxLeverage,
      settingsDiffer:
        market.sizeDecimals !== other.sizeDecimals ||
        market.maxLeverage !== other.maxLeverage ||
        market.delisted !== other.delisted,
    });
  }
  // Spot identifiers such as @1 are network-specific, so match named pairs.
  const livePairs = new Map(liveSpot.map((pair) => [pair.pair, pair]));
  const spot = testSpot.flatMap((pair) => {
    const other = livePairs.get(pair.pair);
    return other
      ? [{ pair: pair.pair, testnetCoin: pair.coin, mainnetCoin: other.coin }]
      : [];
  });
  return {
    dex: dex ?? "main",
    shared,
    testnetOnly,
    mainnetOnly: liveMain
      .filter((market) => !market.delisted && !test.has(market.coin))
      .map((market) => market.coin),
    sharedSpot: spot,
  };
}

async function activeMarket(symbol: string) {
  const asset = await testnet.resolveAsset(symbol);
  if (asset.kind === "outcome")
    throw new Error("Choose a perpetual, Spot or HIP-3 market.");
  if (asset.szDecimals === undefined)
    throw new Error("Size precision is unavailable for " + symbol + ".");
  if (asset.kind !== "spot") {
    const dex = dexOf(asset.canonicalName);
    const meta = await testnet.getPerpMetadata(dex ? { dex } : {});
    const item = meta.universe.find(
      (entry) => entry.name === asset.canonicalName,
    );
    if (!item || item.isDelisted)
      throw new Error(symbol + " is not an active Testnet market.");
  }
  return { asset, sizeDecimals: asset.szDecimals };
}

function formatNumber(value: number): string {
  return value.toFixed(8).replace(/0+$/, "").replace(/\.$/, "");
}

async function prepareOrder(
  symbol: string,
  value: number,
  offsetPercent: number,
) {
  const { asset, sizeDecimals } = await activeMarket(symbol);
  const book = await testnet.getOrderBook({ coin: asset.canonicalName });
  const bestBid = book.levels[0][0];
  if (!bestBid) throw new Error("No bids for " + symbol + " on Testnet.");
  const rawPrice = Number(bestBid.px) * (1 - offsetPercent / 100);
  if (!Number.isFinite(rawPrice) || rawPrice <= 0)
    throw new Error("Unable to calculate an order price.");
  const maxDecimals = (asset.kind === "spot" ? 8 : 6) - sizeDecimals;
  const decimals = Math.max(
    0,
    Math.min(maxDecimals, 4 - Math.floor(Math.log10(rawPrice))),
  );
  const priceFactor = 10 ** decimals;
  const price =
    Math.floor(Number((rawPrice * priceFactor).toFixed(6))) / priceFactor;
  if (price <= 0) throw new Error("Calculated price is too small.");
  const sizeFactor = 10 ** sizeDecimals;
  const size =
    Math.ceil(Number(((value / price) * sizeFactor).toFixed(6))) / sizeFactor;
  if (price * size > value * 1.25) {
    throw new Error(
      "Market size precision would increase this order by more than 25%. Choose another market or increase --value.",
    );
  }
  const clientOrderId = "0x" + randomBytes(16).toString("hex");
  const request: SubmitLimitOrderRequest = {
    symbol: asset.canonicalName,
    side: "buy",
    price: formatNumber(price),
    size: formatNumber(size),
    postOnly: true,
    clientOrderId,
  };
  return { asset, request, clientOrderId };
}

function responseError(value: unknown): string | undefined {
  if (Array.isArray(value)) {
    for (const item of value) {
      const error = responseError(item);
      if (error) return error;
    }
  } else if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    if (typeof record.error === "string") return record.error;
    if (record.status === "err")
      return String(record.response ?? "Exchange rejected the request.");
    for (const item of Object.values(record)) {
      const error = responseError(item);
      if (error) return error;
    }
  }
  return undefined;
}

async function save(file: string, data: unknown, exclusive = false) {
  await mkdir(path.dirname(path.resolve(file)), { recursive: true });
  const body = JSON.stringify(data, null, 2) + "\n";
  if (exclusive) {
    await writeFile(file, body, { mode: 0o600, flag: "wx" });
  } else {
    await writeFile(file, body, { mode: 0o600 });
  }
}

async function signer(account: string): Promise<RestClient> {
  const privateKey = process.env.HYPERLIQUID_TESTNET_API_WALLET_KEY;
  if (!privateKey)
    throw new Error(
      "Set HYPERLIQUID_TESTNET_API_WALLET_KEY to send Testnet actions.",
    );
  const wallet = address(
    process.env.HYPERLIQUID_API_WALLET_ADDRESS,
    "HYPERLIQUID_API_WALLET_ADDRESS",
  );
  if (same(wallet, account))
    throw new Error(
      "Use a separate Testnet API wallet, not the master account key.",
    );
  const role = await testnet.getUserRole({ user: wallet });
  if (role.role !== "agent" || !same(role.data.user, account)) {
    throw new Error(
      "The API wallet is not approved for this account on Testnet.",
    );
  }
  return new RestClient(
    { testnet: true, accountAddress: account, privateKey },
    { timeout: 10_000 },
  );
}

async function loadRecord(file: string, account: string): Promise<TestOrder> {
  const record: TestOrder = JSON.parse(await readFile(file, "utf8"));
  if (
    record.network !== "testnet" ||
    typeof record.account !== "string" ||
    !same(record.account, account) ||
    typeof record.coin !== "string" ||
    !/^0x[\da-fA-F]{32}$/.test(record.clientOrderId)
  ) {
    throw new Error("The saved order does not belong to this Testnet account.");
  }
  return record;
}

async function recover(file: string, cancel: boolean) {
  const account = requiredAccount();
  const record = await loadRecord(file, account);
  let status = await testnet.getOrderStatus({
    user: account,
    oid: record.clientOrderId,
  });
  let cancellation: unknown = null;
  if (cancel && status.status === "order" && status.order.status === "open") {
    const client = await signer(account);
    const cancels: CancelByCloidWireInput[] = [
      { asset: record.coin, cloid: record.clientOrderId },
    ];
    cancellation = await client.cancelOrdersByClientOrderId({ cancels });
    const error = responseError(cancellation);
    if (error) throw new Error(error);
    status = await testnet.getOrderStatus({
      user: account,
      oid: record.clientOrderId,
    });
  }
  if (status.status === "order") {
    const current = status.order.status;
    if (current === "canceled") record.state = "cancelled";
    else if (current === "filled") record.state = "filled";
    else if (current === "open") record.state = "submitted";
    else record.state = "check-required";
    record.detail = current;
  } else {
    record.state = "check-required";
    record.detail =
      "Order not found. Check open orders and fills before sending another order.";
  }
  const fills = (await testnet.getUserFills({ user: account }))
    .filter(
      (fill) =>
        status.status === "order" && fill.oid === status.order.order.oid,
    )
    .map((fill) => ({
      tradeId: fill.tid,
      time: new Date(fill.time).toISOString(),
      coin: fill.coin,
      price: fill.px,
      size: fill.sz,
    }));
  if (cancel) await save(file, record);
  return {
    network: "testnet",
    clientOrderId: record.clientOrderId,
    state: record.state,
    exchangeStatus:
      status.status === "order" ? status.order.status : status.status,
    cancellation,
    fills,
  };
}

async function runOrder(
  symbol: string,
  value: number,
  offset: number,
  execute: boolean,
  file: string,
  waitSeconds: number,
) {
  const prepared = await prepareOrder(symbol, value, offset);
  if (!execute) {
    return {
      network: "testnet",
      sent: false,
      request: prepared.request,
      orderValue:
        Number(prepared.request.price) * Number(prepared.request.size),
      next: "Add --execute to place and then cancel this Testnet order.",
    };
  }
  const account = requiredAccount();
  const client = await signer(account);
  const record: TestOrder = {
    network: "testnet",
    account,
    coin: prepared.asset.canonicalName,
    clientOrderId: prepared.clientOrderId,
    request: prepared.request,
    createdAt: new Date().toISOString(),
    state: "sending",
  };
  await save(file, record, true);
  let wake: (() => void) | undefined;
  let interrupted = false;
  const interrupt = () => {
    interrupted = true;
    wake?.();
  };
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);
  try {
    const response = await client.submitLimitOrder(prepared.request);
    const error = responseError(response);
    if (error) {
      record.state = "rejected";
      record.detail = error;
      await save(file, record);
      throw new Error(error);
    }
    record.state = "submitted";
    await save(file, record);
    if (!interrupted && waitSeconds > 0) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, waitSeconds * 1000);
        wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    }
  } catch (error) {
    if (record.state !== "rejected") {
      record.state = "check-required";
      record.detail = message(error);
      await save(file, record);
    }
    process.exitCode = 1;
  } finally {
    process.removeListener("SIGINT", interrupt);
    process.removeListener("SIGTERM", interrupt);
  }
  if (record.state === "rejected") return record;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const result = await recover(file, true);
      if (result.exchangeStatus !== "unknownOid") {
        if (result.state !== "cancelled") process.exitCode = 1;
        return { ...result, recordFile: file, interrupted };
      }
    } catch (error) {
      if (attempt === 2) {
        console.error("Cleanup failed: " + message(error));
        break;
      }
    }
    await sleep(1000);
  }
  process.exitCode = 1;
  return {
    network: "testnet",
    recordFile: file,
    clientOrderId: record.clientOrderId,
    state: "check-required",
    detail:
      "Run the recover command with the same record file. Do not automatically resend the order.",
  };
}

function csvCell(value: unknown): string {
  let text =
    value === null || value === undefined
      ? ""
      : typeof value === "object"
        ? JSON.stringify(value)
        : String(value);
  if (typeof value === "string" && /^[=+@-]/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}

function csv(rows: object[]): string {
  const records: Record<string, unknown>[] = rows.map((row) => ({ ...row }));
  const columns = [...new Set(records.flatMap((row) => Object.keys(row)))];
  return (
    [
      columns.map(csvCell).join(","),
      ...records.map((row) =>
        columns.map((column) => csvCell(row[column])).join(","),
      ),
    ].join("\n") + "\n"
  );
}

const usage = [
  "Usage: node --env-file-if-exists=.env hyperliquid-testnet.ts <command> [options]",
  "Commands:",
  "  check      Check Testnet REST, market data, WebSocket and optional account access",
  "  markets    List Testnet perpetual, selected HIP-3 or Spot markets",
  "  compare    Compare Testnet and Mainnet markets using public data",
  "  account    Read Testnet balances, positions, orders and API wallet approvals",
  "  stream     Listen to Testnet order books, trades and optional account updates",
  "  test-order Preview a post-only Testnet order; --execute places and cancels it",
  "  recover    Read the saved Testnet order; --execute cancels it if still open",
  "Options: --symbol BTC --markets BTC,ETH --dex NAME --spot --search TEXT",
  "         --seconds 10 --value 12 --offset 20 --record hyperliquid-testnet-order.json",
  "         --out report.json | --out report.csv",
].join("\n");

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      symbol: { type: "string", default: "BTC" },
      markets: { type: "string", default: "BTC,ETH,SOL" },
      dex: { type: "string" },
      spot: { type: "boolean", default: false },
      search: { type: "string" },
      seconds: { type: "string", default: "10" },
      value: { type: "string", default: "12" },
      offset: { type: "string", default: "20" },
      wait: { type: "string", default: "3" },
      record: { type: "string", default: "hyperliquid-testnet-order.json" },
      out: { type: "string" },
      execute: { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
  });
  const command = positionals[0] ?? "check";
  if (values.help) {
    console.log(usage);
    return;
  }
  if (positionals.length > 1)
    throw new Error("Use one command at a time.\n" + usage);
  if (values.execute && command !== "test-order" && command !== "recover") {
    throw new Error("--execute applies only to test-order and recover.");
  }
  const seconds = numeric(values.seconds, "seconds", 1, 3600, true);
  let result: unknown;
  let rows: object[] | undefined;

  switch (command) {
    case "check": {
      const report = await diagnose(values.symbol, seconds);
      if (!report.ok) process.exitCode = 1;
      result = report;
      rows = report.checks;
      break;
    }
    case "markets": {
      if (values.spot && values.dex)
        throw new Error("Use either --spot or --dex.");
      if (values.spot) {
        const all = await spotMarkets(testnet);
        const search = values.search?.toLowerCase();
        rows = all.filter(
          (pair) => !search || pair.pair.toLowerCase().includes(search),
        );
      } else {
        const all = await markets(testnet, "testnet", values.dex);
        const search = values.search?.toLowerCase();
        rows = all.filter(
          (market) =>
            !market.delisted &&
            (!search || market.coin.toLowerCase().includes(search)),
        );
      }
      result = { network: "testnet", count: rows.length, markets: rows };
      break;
    }
    case "compare": {
      const report = await compare(values.dex);
      if (values.search) {
        const search = values.search.toLowerCase();
        report.shared = report.shared.filter((item) =>
          item.coin.toLowerCase().includes(search),
        );
        report.testnetOnly = report.testnetOnly.filter((coin) =>
          coin.toLowerCase().includes(search),
        );
        report.mainnetOnly = report.mainnetOnly.filter((coin) =>
          coin.toLowerCase().includes(search),
        );
        report.sharedSpot = report.sharedSpot.filter((item) =>
          item.pair.toLowerCase().includes(search),
        );
      }
      result = report;
      rows = report.shared;
      break;
    }
    case "account":
      result = await accountReport(requiredAccount(), values.dex);
      break;
    case "stream": {
      const names = [
        ...new Set(
          values.markets
            .split(",")
            .map((name) => name.trim())
            .filter(Boolean),
        ),
      ];
      if (!names.length || names.length > 10)
        throw new Error("--markets needs between 1 and 10 markets.");
      const report = await stream(names, seconds, optionalAccount());
      if (!report.ok && !report.interrupted) process.exitCode = 1;
      result = report;
      rows = report.orderBooks;
      break;
    }
    case "test-order":
      result = await runOrder(
        values.symbol,
        numeric(values.value, "value", 10, 100),
        numeric(values.offset, "offset", 5, 80),
        values.execute,
        values.record,
        numeric(values.wait, "wait", 0, 60),
      );
      break;
    case "recover":
      result = await recover(values.record, values.execute);
      break;
    default:
      throw new Error("Unknown command: " + command + "\n" + usage);
  }

  if (values.out) {
    if (path.resolve(values.out) === path.resolve(values.record)) {
      throw new Error("--out must differ from the order record file.");
    }
    await mkdir(path.dirname(path.resolve(values.out)), { recursive: true });
    if (values.out.toLowerCase().endsWith(".csv")) {
      if (!rows)
        throw new Error(
          "CSV export is available for check, markets, compare and stream.",
        );
      await writeFile(values.out, csv(rows), { mode: 0o600 });
    } else {
      await save(values.out, result);
    }
    console.error("Saved " + values.out);
  } else {
    console.log(JSON.stringify(result, null, 2));
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  main().catch((error: unknown) => {
    console.error(message(error));
    process.exitCode = 1;
  });
}
