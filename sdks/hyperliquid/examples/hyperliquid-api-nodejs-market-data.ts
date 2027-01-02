import { RestClient, type OrderBookLevel } from '@siebly/hyperliquid-api';

async function main() {
  const client = new RestClient();
  const coin = 'BTC';

  const [book, candles, contexts, spotCoin] = await Promise.all([
    client.getOrderBook({ coin }),
    client.getCandles({
      coin,
      interval: '1h',
      startTime: Date.now() - 3 * 60 * 60 * 1000,
    }),
    client.getPerpAssetContexts(),
    client.nameToCoin('HYPE/USDC'),
  ]);

  const [bids, asks] = book.levels;
  const bestBid: OrderBookLevel | undefined = bids[0];
  const bestAsk: OrderBookLevel | undefined = asks[0];
  console.log('Best bid:', bestBid ?? null);
  console.log('Best ask:', bestAsk ?? null);

  for (const candle of candles) {
    console.log(
      new Date(candle.t).toISOString(),
      'close:',
      candle.c,
      'volume:',
      candle.v,
    );
  }

  const [meta, assets] = contexts;
  const index = meta.universe.findIndex((asset) => asset.name === coin);
  const market = meta.universe[index];
  const context = assets[index];
  if (!market || !context)
    throw new Error('No perpetual market data for ' + coin);
  console.log({
    coin,
    markPrice: context.markPx,
    hourlyFundingRate: context.funding,
    openInterest: context.openInterest,
    sizeDecimals: market.szDecimals,
  });

  const mids = await client.getAllMids();
  console.log('HYPE/USDC Spot mid price:', mids[spotCoin] ?? null);
}

main().catch((error: unknown) => {
  console.error(
    error instanceof Error ? error.message : 'Market data request failed.',
  );
  process.exitCode = 1;
});
