import { randomUUID } from "node:crypto";
import {
  RestClient,
  type CancelOrdersRequest,
  type OpenOrder,
  type SubmitLimitOrderRequest,
} from "@siebly/hyperliquid-api";

const testnet = true;
const action = process.argv[2] ?? "read";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error("Set " + name + ".");
  return value;
}

async function main() {
  if (!["read", "preview", "place", "cancel"].includes(action)) {
    throw new Error(
      "Usage: hyperliquid-migration.mts [read|preview|place|cancel]",
    );
  }

  const market = new RestClient({ testnet });
  const [mids, book, candles] = await Promise.all([
    market.getAllMids(),
    market.getOrderBook({ coin: "BTC" }),
    market.getCandles({
      coin: "BTC",
      interval: "1h",
      startTime: Date.now() - 3 * 60 * 60 * 1000,
    }),
  ]);
  console.log("Hyperliquid Testnet BTC mid price:", mids.BTC);
  if (book) {
    console.log("Best bid:", book.levels[0][0] ?? null);
    console.log("Best ask:", book.levels[1][0] ?? null);
  }
  for (const candle of candles) {
    console.log(new Date(candle.t).toISOString(), "close:", candle.c);
  }

  if (action === "read") return;
  const accountAddress = required("HYPERLIQUID_ACCOUNT_ADDRESS");

  if (action === "cancel") {
    const client = new RestClient({
      testnet,
      accountAddress,
      privateKey: required("HYPERLIQUID_API_WALLET_KEY"),
    });
    const oid = Number(required("HYPERLIQUID_ORDER_ID"));
    if (!Number.isSafeInteger(oid) || oid <= 0) {
      throw new Error("HYPERLIQUID_ORDER_ID must be a positive integer.");
    }
    const request: CancelOrdersRequest = { cancels: [{ a: "BTC", o: oid }] };
    const result = await client.cancelOrders(request);
    console.log(JSON.stringify(result, null, 2));
    if (
      result.status !== "ok" ||
      result.response.data.statuses[0] !== "success"
    ) {
      throw new Error("Cancellation was not confirmed.");
    }
    return;
  }

  const reader = new RestClient({ testnet, accountAddress });
  const open: OpenOrder[] = await reader.getOpenOrders();
  console.log(
    "Open orders:",
    open.map((order) => ({ id: order.oid, coin: order.coin })),
  );

  const order: SubmitLimitOrderRequest = {
    symbol: "BTC",
    side: "buy",
    price: required("HYPERLIQUID_LIMIT_PRICE"),
    size: required("HYPERLIQUID_ORDER_SIZE"),
    postOnly: true,
    clientOrderId: "0x" + randomUUID().replaceAll("-", ""),
  };
  if (action === "preview") {
    console.log("Preview only, no order sent:", order);
    return;
  }

  const client = new RestClient({
    testnet,
    accountAddress,
    privateKey: required("HYPERLIQUID_API_WALLET_KEY"),
  });
  console.log("Client order ID:", order.clientOrderId);
  const result = await client.submitLimitOrder(order);
  console.log(JSON.stringify(result, null, 2));
  if (result.status !== "ok") throw new Error("Order was not accepted.");
  const status = result.response.data.statuses[0];
  if (!status) throw new Error("No order status returned.");
  if ("error" in status) throw new Error(status.error);
  const id = "resting" in status ? status.resting.oid : status.filled.oid;
  console.log("HYPERLIQUID_ORDER_ID=" + id);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
