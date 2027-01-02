import {
  DerivativesClient,
  SpotClient,
  type FuturesTicker,
  type SpotAssetPair,
  type SpotAssetTickerInfo,
  type SpotOHLCData,
  type SpotOrderBook,
} from '@siebly/kraken-api';

function firstEntry<T>(
  items: Record<string, T>,
  description: string,
): [string, T] {
  const entry = Object.entries(items)[0];
  if (!entry) {
    throw new Error('Kraken returned no ' + description + '.');
  }
  return entry;
}

async function main() {
  const spot = new SpotClient();
  const futures = new DerivativesClient();
  const pair = 'XBTUSD';

  const [tickers, books, candles, pairs, futuresResponse] = await Promise.all([
    spot.getTicker({ pair }),
    spot.getOrderBook({ pair, count: 5 }),
    spot.getCandles({ pair, interval: 60 }),
    spot.getAssetPairs({ pair }),
    futures.getTicker({ symbol: 'PF_XBTUSD' }),
  ]);

  const [name, ticker]: [string, SpotAssetTickerInfo] = firstEntry(
    tickers.result,
    'Spot ticker',
  );
  console.log({
    pair: name,
    lastPrice: ticker.c[0],
    bestBid: ticker.b[0],
    bestAsk: ticker.a[0],
    high24h: ticker.h[1],
    low24h: ticker.l[1],
    volume24h: ticker.v[1],
  });

  const [, book]: [string, SpotOrderBook] = firstEntry(
    books.result,
    'order book',
  );
  const bid = book.bids[0];
  const ask = book.asks[0];
  if (!bid || !ask) {
    throw new Error('The order book has no bids or no asks.');
  }
  console.log({
    bestBid: bid[0],
    bidSize: bid[1],
    bestAsk: ask[0],
    askSize: ask[1],
    spread: (Number(ask[0]) - Number(bid[0])).toFixed(1),
  });

  // The candle response also contains a numeric "last" cursor.
  const hourly = Object.values(candles.result).find(
    (value): value is SpotOHLCData[] => Array.isArray(value),
  );
  if (!hourly) {
    throw new Error('Kraken returned no candles.');
  }
  // Kraken returns the oldest candle first.
  const recent = hourly.slice(-5);
  console.table(
    recent.map(([start, open, high, low, close, , volume, trades], index) => ({
      start: new Date(start * 1000).toISOString(),
      open,
      high,
      low,
      close,
      volume,
      trades,
      complete: index < recent.length - 1,
    })),
  );

  const [, rules]: [string, SpotAssetPair] = firstEntry(
    pairs.result,
    'trading rules',
  );
  console.log('Trading rules', {
    alternativeName: rules.altname,
    status: rules.status,
    tickSize: rules.tick_size,
    priceDecimals: rules.pair_decimals,
    volumeDecimals: rules.lot_decimals,
    minimumVolume: rules.ordermin,
    minimumCost: rules.costmin,
  });

  const perpetual: FuturesTicker = futuresResponse.ticker;
  console.log(perpetual.symbol, {
    lastPrice: perpetual.last,
    markPrice: perpetual.markPrice,
    indexPrice: perpetual.indexPrice,
    openInterest: perpetual.openInterest,
    fundingRate: perpetual.fundingRate,
  });
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
