import { MainClient, USDMClient, type SpotAssetBalance } from "binance";

async function main() {
  const symbol = "BTCUSDT";
  const spot = new MainClient();
  const futures = new USDMClient();

  const [price, book, candles, futuresPrice] = await Promise.all([
    spot.getSymbolPriceTicker({ symbol }),
    spot.getOrderBook({ symbol, limit: 5 }),
    spot.getKlines({ symbol, interval: "5m", limit: 3 }),
    futures.getSymbolPriceTicker({ symbol }),
  ]);

  const prices = new Map<string, string>();
  for (const ticker of Array.isArray(price) ? price : [price]) {
    prices.set(ticker.symbol, String(ticker.price));
  }
  console.log("Spot prices:", Object.fromEntries(prices));
  console.log("Futures prices:", futuresPrice);

  // Applications written for binance-api-node can keep reading named fields.
  const bids = book.bids.map(([price, quantity]) => ({ price, quantity }));
  const asks = book.asks.map(([price, quantity]) => ({ price, quantity }));
  console.log("Order book:", { bids, asks });

  for (const kline of candles) {
    const [openTime, open, high, low, close, volume, closeTime] = kline;
    console.log({ openTime, open, high, low, close, volume, closeTime });
  }

  if (process.argv[2] === "account") {
    const api_key = process.env.BINANCE_TESTNET_API_KEY;
    const api_secret = process.env.BINANCE_TESTNET_API_SECRET;
    if (!api_key || !api_secret) {
      throw new Error(
        "Set BINANCE_TESTNET_API_KEY and BINANCE_TESTNET_API_SECRET.",
      );
    }
    const accountClient = new MainClient({
      api_key,
      api_secret,
      testnet: true,
    });
    const [account, openOrders] = await Promise.all([
      accountClient.getAccountInformation(),
      accountClient.getOpenOrders({ symbol }),
    ]);
    const balances: Record<
      string,
      Pick<SpotAssetBalance, "free" | "locked">
    > = {};
    for (const balance of account.balances) {
      if (Number(balance.free) !== 0 || Number(balance.locked) !== 0) {
        balances[balance.asset] = {
          free: balance.free,
          locked: balance.locked,
        };
      }
    }
    console.log("Testnet balances:", balances);
    console.log(
      "Testnet open orders:",
      openOrders.map((order) => ({
        id: order.orderId,
        clientId: order.clientOrderId,
      })),
    );
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
