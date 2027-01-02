import { pathToFileURL } from "node:url";
import {
  RestClient,
  type OpenOrder,
  type UserFill,
} from "@siebly/hyperliquid-api";

// #region markets
export interface HyperliquidMarket {
  name: string;
  coin: string;
  kind: "perpetual" | "hip3" | "spot";
  dex: string;
  assetId: number;
  sizeDecimals: number | null;
  midPrice: string | null;
}

export function createHyperliquidInspector(
  options: { testnet?: boolean } = {},
) {
  const client = new RestClient(
    { testnet: options.testnet ?? false },
    { timeout: 10_000 },
  );

  async function listMarkets(filter = ""): Promise<HyperliquidMarket[]> {
    const [dexes, spot, spotMids] = await Promise.all([
      client.getPerpDexs(),
      client.getSpotMetadata(),
      client.getAllMids(),
    ]);
    const markets: HyperliquidMarket[] = [];
    // Sequential requests keep a full catalogue within the REST rate limit.
    for (let dexIndex = 0; dexIndex < Math.max(1, dexes.length); dexIndex++) {
      const dex = dexes[dexIndex]?.name ?? "";
      const [metadata, mids] = await Promise.all([
        client.getPerpMetadata(dex ? { dex } : {}),
        dexIndex === 0 ? Promise.resolve(spotMids) : client.getAllMids({ dex }),
      ]);
      metadata.universe.forEach((asset, index) => {
        if (asset.isDelisted) return;
        markets.push({
          name: asset.name,
          coin: asset.name,
          kind: dex ? "hip3" : "perpetual",
          dex,
          assetId: dexIndex === 0 ? index : 100_000 + dexIndex * 10_000 + index,
          sizeDecimals: asset.szDecimals,
          midPrice: mids[asset.name] ?? null,
        });
      });
    }

    const tokens = new Map(spot.tokens.map((token) => [token.index, token]));
    for (const pair of spot.universe) {
      const base = tokens.get(pair.tokens[0]!);
      const quote = tokens.get(pair.tokens[1]!);
      if (!base || !quote) continue;
      markets.push({
        name: base.name + "/" + quote.name,
        coin: pair.name,
        kind: "spot",
        dex: "",
        assetId: 10_000 + pair.index,
        sizeDecimals: base.szDecimals,
        midPrice: spotMids[pair.name] ?? null,
      });
    }
    const query = filter.toLowerCase();
    return markets.filter(
      (market) =>
        market.name.toLowerCase().includes(query) ||
        market.coin.toLowerCase() === query,
    );
  }
  // #endregion markets

  // #region address
  async function resolveAccount(address: string) {
    if (!/^0x[0-9a-fA-F]{40}$/.test(address)) {
      throw new Error("Enter a public address: 0x followed by 40 hex digits.");
    }
    const user = address.toLowerCase();
    const role = await client.getUserRole({ user });
    if (role.role === "agent") {
      return {
        address: user,
        role: role.role,
        account: role.data.user.toLowerCase(),
        master: null,
      };
    }
    return {
      address: user,
      role: role.role,
      account: user,
      master:
        role.role === "subAccount" ? role.data.master.toLowerCase() : null,
    };
  }

  async function inspectAccount(address: string) {
    const identity = await resolveAccount(address);
    const user = identity.account;
    const dexes = await client.getPerpDexs();
    const [wallets, limits] = await Promise.all([
      client.getExtraAgents({ user }),
      client.getUserRateLimit({ user }),
    ]);
    const orders: Array<OpenOrder & { dex: string }> = [];
    for (const entry of dexes.length ? dexes : [null]) {
      const dex = entry?.name ?? "";
      const open = await client.getOpenOrders(dex ? { user, dex } : { user });
      for (const order of open) orders.push({ ...order, dex });
    }
    const now = Date.now();
    return {
      ...identity,
      apiWallets: wallets.map((wallet) => ({
        address: wallet.address,
        name: wallet.name,
        expiresAt:
          wallet.validUntil === null
            ? null
            : new Date(wallet.validUntil).toISOString(),
        expired: wallet.validUntil !== null && wallet.validUntil <= now,
      })),
      requestLimits: limits,
      openOrders: orders,
    };
  }
  // #endregion address

  // #region order
  async function checkOrder(address: string, orderId: string) {
    if (!/^[0-9]+$/.test(orderId) && !/^0x[0-9a-fA-F]{32}$/.test(orderId)) {
      throw new Error(
        "Enter an exchange order ID or a client order ID (0x and 32 hex digits).",
      );
    }
    const identity = await resolveAccount(address);
    const user = identity.account;
    const response = await client.getOrderStatus({ user, oid: orderId });
    if (response.status === "unknownOid") {
      return {
        account: user,
        status: "unknown" as const,
        message:
          "Hyperliquid returned no order for this identifier and account. An unknown result does not prove that a timed-out request failed.",
      };
    }
    const { order, status, statusTimestamp } = response.order;
    const fills: UserFill[] = [];
    const seen = new Set<string>();
    let startTime = order.timestamp;
    const endTime = Date.now();
    let complete = true;

    for (let page = 0; page < 5; page++) {
      const batch = await client.getUserFillsByTime({
        user,
        startTime,
        endTime,
      });
      let added = 0;
      for (const fill of batch) {
        const key = fill.coin + ":" + fill.time + ":" + fill.tid;
        if (seen.has(key)) continue;
        seen.add(key);
        added++;
        if (fill.oid === order.oid && fill.coin === order.coin) {
          fills.push(fill);
        }
      }
      if (batch.length < 2000) break;
      const lastTime = Math.max(...batch.map((fill) => fill.time));
      if (added === 0 || page === 4 || lastTime <= startTime) {
        complete = false;
        break;
      }
      // The last timestamp may contain more fills, so read it again.
      startTime = lastTime;
    }

    let filledSize = 0;
    let filledValue = 0;
    for (const fill of fills) {
      filledSize += Number(fill.sz);
      filledValue += Number(fill.sz) * Number(fill.px);
    }
    return {
      account: user,
      status,
      orderId: order.oid,
      clientOrderId: order.cloid ?? null,
      coin: order.coin,
      side: order.side === "B" ? "buy" : "sell",
      limitPrice: order.limitPx,
      remainingSize: order.sz,
      updatedAt: new Date(statusTimestamp).toISOString(),
      availableFills: fills.length,
      filledSize,
      averageFillPrice: filledSize > 0 ? filledValue / filledSize : null,
      paginationComplete: complete,
    };
  }
  // #endregion order

  return { listMarkets, inspectAccount, checkOrder };
}

async function main() {
  const args = process.argv.slice(2);
  const testnet = args.includes("--testnet");
  const [command = "markets", ...rest] = args.filter(
    (arg) => arg !== "--testnet",
  );
  const hyperliquid = createHyperliquidInspector({ testnet });
  let result: unknown;
  if (command === "markets" && rest.length <= 1) {
    const markets = await hyperliquid.listMarkets(rest[0] ?? "");
    console.table(markets);
    console.log(markets.length + " markets");
    return;
  } else if (command === "account" && rest.length === 1) {
    result = await hyperliquid.inspectAccount(rest[0]!);
  } else if (command === "order" && rest.length === 2) {
    result = await hyperliquid.checkOrder(rest[0]!, rest[1]!);
  } else {
    throw new Error(
      "Usage: hyperliquid-api-discover.mts markets [filter] | account ADDRESS | order ADDRESS ORDER_ID [--testnet]",
    );
  }
  console.log(JSON.stringify(result, null, 2));
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
