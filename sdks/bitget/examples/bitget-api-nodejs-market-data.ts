import {
  RestClientV3,
  type CandlestickV3,
  type CurrentFundingRateV3,
  type InstrumentV3,
  type OrderBookV3,
  type TickerV3,
} from 'bitget-api';

function first<T>(items: T[], description: string): T {
  const item = items[0];
  if (item === undefined) {
    throw new Error('Bitget returned no ' + description + '.');
  }
  return item;
}

async function main() {
  const client = new RestClientV3();
  const spot = { category: 'SPOT', symbol: 'BTCUSDT' } as const;

  const [tickers, books, candles, instruments, futures, funding] =
    await Promise.all([
      client.getTickers(spot),
      client.getOrderBook({ ...spot, limit: '5' }),
      client.getCandles({ ...spot, interval: '1H', limit: '5' }),
      client.getInstruments(spot),
      client.getTickers({ category: 'USDT-FUTURES', symbol: 'BTCUSDT' }),
      client.getCurrentFundingRate({
        category: 'USDT-FUTURES',
        symbol: 'BTCUSDT',
      }),
    ]);

  const ticker: TickerV3 = first(tickers.data, 'Spot ticker');
  console.log({
    symbol: ticker.symbol,
    lastPrice: ticker.lastPrice,
    bestBid: ticker.bid1Price,
    bestAsk: ticker.ask1Price,
    high24h: ticker.highPrice24h,
    low24h: ticker.lowPrice24h,
    volume24h: ticker.volume24h,
  });

  const book: OrderBookV3 = books.data;
  const bid = first(book.b, 'bids');
  const ask = first(book.a, 'asks');
  console.log({
    bestBid: bid[0],
    bidSize: bid[1],
    bestAsk: ask[0],
    askSize: ask[1],
    spread: (Number(ask[0]) - Number(bid[0])).toFixed(2),
  });

  const hourly: CandlestickV3[] = [...candles.data].sort(
    (a, b) => Number(a[0]) - Number(b[0]),
  );
  console.table(
    hourly.map(([start, open, high, low, close, volume, turnover]) => ({
      start: new Date(Number(start)).toISOString(),
      open,
      high,
      low,
      close,
      volume,
      turnover,
    })),
  );

  const rules: InstrumentV3 = first(instruments.data, 'instrument rules');
  console.log('Trading rules', {
    symbol: rules.symbol,
    status: rules.status,
    priceDecimals: rules.pricePrecision,
    quantityDecimals: rules.quantityPrecision,
    minimumQuantity: rules.minOrderQty,
    minimumAmount: rules.minOrderAmount,
  });

  const perpetual: TickerV3 = first(futures.data, 'Futures ticker');
  const rate: CurrentFundingRateV3 = first(funding.data, 'funding rate');
  console.log('USDT Futures', {
    symbol: perpetual.symbol,
    lastPrice: perpetual.lastPrice,
    markPrice: perpetual.markPrice,
    indexPrice: perpetual.indexPrice,
    openInterest: perpetual.openInterest,
    fundingRate: rate.fundingRate,
    nextFunding: new Date(Number(rate.nextUpdate)).toISOString(),
  });
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
