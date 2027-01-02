import { MainClient, USDMClient, type Kline, type SymbolFilter } from 'binance';

async function main() {
  const spot = new MainClient();
  const futures = new USDMClient();
  const symbol = 'BTCUSDT';

  const [book, klines, info, futuresPrice] = await Promise.all([
    spot.getOrderBook({ symbol, limit: 5 }),
    spot.getKlines({ symbol, interval: '1h', limit: 3 }),
    spot.getExchangeInfo({ symbol }),
    futures.getSymbolPriceTicker({ symbol }),
  ]);

  console.log('Spot best bid [price, quantity]:', book.bids[0] ?? null);
  console.log('Spot best ask [price, quantity]:', book.asks[0] ?? null);

  for (const kline of klines) {
    const [openTime, open, high, low, close, volume]: Kline = kline;
    console.log({
      openTime: new Date(openTime).toISOString(),
      open,
      high,
      low,
      close,
      volume,
    });
  }

  const market = info.symbols[0];
  if (!market) throw new Error('No exchange information for ' + symbol);
  const filters: SymbolFilter[] = market.filters;
  for (const filter of filters) {
    if (filter.filterType === 'PRICE_FILTER') {
      console.log('Price tick size:', filter.tickSize);
    } else if (filter.filterType === 'LOT_SIZE') {
      console.log('Minimum quantity:', filter.minQty, 'step:', filter.stepSize);
    }
  }

  if (!Array.isArray(futuresPrice)) {
    console.log('USD-M Futures last price:', futuresPrice.price);
  }
}

main().catch((error: unknown) => {
  console.error(
    error instanceof Error ? error.message : 'Market data request failed.',
  );
  process.exitCode = 1;
});
