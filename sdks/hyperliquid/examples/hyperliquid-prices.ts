import {
  RestClient,
  type PerpMetaAndAssetContexts,
} from '@siebly/hyperliquid-api';

async function main() {
  const client = new RestClient();
  const [meta, contexts]: PerpMetaAndAssetContexts =
    await client.getPerpAssetContexts();

  for (const coin of ['BTC', 'ETH', 'SOL', 'HYPE']) {
    const index = meta.universe.findIndex((asset) => asset.name === coin);
    if (index === -1 || !contexts[index]) continue;
    const c = contexts[index];
    const price = Number(c.midPx ?? c.markPx);
    console.log({
      coin,
      price,
      markPrice: Number(c.markPx),
      change24hPercent:
        ((price - Number(c.prevDayPx)) / Number(c.prevDayPx)) * 100,
      quoteVolume24h: Number(c.dayNtlVlm),
    });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
