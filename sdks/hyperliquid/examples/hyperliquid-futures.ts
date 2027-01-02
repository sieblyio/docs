import {
  RestClient,
  WebsocketClient,
  type PerpDex,
  type PerpMetaAndAssetContexts,
} from "@siebly/hyperliquid-api";

async function main() {
  const rest = new RestClient();
  const ws = new WebsocketClient();
  const dex = process.argv[2] ?? "";
  let stopped = false;
  let updates = 0;

  function stop() {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    ws.closeAll();
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
    if (updates === 0) {
      console.error("No Hyperliquid WebSocket updates received");
      process.exitCode = 1;
    }
  }
  const timer = setTimeout(stop, 15_000);
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);

  try {
    const dexes: Array<PerpDex | null> = await rest.getPerpDexs();
    console.log(
      "HIP-3 perpetual DEXs:",
      dexes.flatMap((d) => (d ? [d.name] : [])).join(", "),
    );
    if (dex && !dexes.some((d) => d?.name === dex)) {
      throw new Error("Unknown perpetual DEX: " + dex);
    }

    const [meta, contexts]: PerpMetaAndAssetContexts =
      await rest.getPerpAssetContexts(dex ? { dex } : {});
    const markets = meta.universe.flatMap((asset, i) => {
      const context = contexts[i];
      if (!context || asset.isDelisted) return [];
      const markPrice = Number(context.markPx);
      return [
        {
          symbol: asset.name,
          markPrice,
          oraclePrice: Number(context.oraclePx),
          openInterest: Number(context.openInterest),
          openInterestValue: Math.round(
            Number(context.openInterest) * markPrice,
          ),
          maxLeverage: asset.maxLeverage,
          sizeStep: 10 ** -asset.szDecimals,
        },
      ];
    });
    markets.sort((a, b) => b.openInterestValue - a.openInterestValue);
    console.log(markets.length, "active perpetual markets");
    console.table(markets.slice(0, 10));

    const user = process.env.HYPERLIQUID_ACCOUNT_ADDRESS;
    if (user) {
      const account = await rest.getPerpAccountSummary({
        user,
        ...(dex ? { dex } : {}),
      });
      console.table(
        account.assetPositions.map(({ position }) => ({
          symbol: position.coin,
          side: Number(position.szi) > 0 ? "long" : "short",
          size: Math.abs(Number(position.szi)),
          entryPrice: position.entryPx,
          liquidationPrice: position.liquidationPx,
          leverage: position.leverage.value,
          marginUsed: position.marginUsed,
          unrealisedPnl: position.unrealizedPnl,
        })),
      );
    }

    const coin = dex ? markets[0]?.symbol : "BTC";
    if (!coin) throw new Error("This DEX has no active perpetual markets");
    let lastPrinted = 0;
    ws.on("exception", () => {
      if (!stopped) console.error("Hyperliquid WebSocket error");
    });
    ws.on("message", (event) => {
      if (stopped || event.channel !== "activeAssetCtx") return;
      if (event.data.coin !== coin) return;
      const context = event.data.ctx;
      if (!("oraclePx" in context)) return;
      updates++;
      const now = Date.now();
      if (now - lastPrinted < 1000) return;
      lastPrinted = now;
      console.log(new Date(now).toISOString(), coin, {
        markPrice: Number(context.markPx),
        oraclePrice: Number(context.oraclePx),
        openInterest: Number(context.openInterest),
      });
    });
    if (!stopped) await ws.subscribe({ type: "activeAssetCtx", coin });
  } catch (error) {
    stop();
    throw error;
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
