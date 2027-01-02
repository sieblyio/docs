import {
  RestClientV5,
  type OHLCVKlineV5,
  type OrderbookResponseV5,
  type TickerLinearInverseV5,
  type TickerSpotV5,
} from 'bybit-api';

function printTickers(tickers: TickerSpotV5[]) {
  console.table(
    tickers.map((ticker) => ({
      symbol: ticker.symbol,
      lastPrice: ticker.lastPrice,
      change24hPercent: (Number(ticker.price24hPcnt) * 100).toFixed(2),
      high24h: ticker.highPrice24h,
      low24h: ticker.lowPrice24h,
    })),
  );
}

function printTopOfBook(book: OrderbookResponseV5) {
  const bid = book.b[0];
  const ask = book.a[0];
  if (!bid || !ask) {
    throw new Error('The order book has no bids or no asks.');
  }
  console.log({
    symbol: book.s,
    bestBid: bid[0],
    bidSize: bid[1],
    bestAsk: ask[0],
    askSize: ask[1],
    spread: (Number(ask[0]) - Number(bid[0])).toFixed(2),
  });
}

function printCandles(candles: OHLCVKlineV5[]) {
  // Bybit returns the newest candle first.
  console.table(
    [...candles].reverse().map(([start, open, high, low, close, volume]) => ({
      start: new Date(Number(start)).toISOString(),
      open,
      high,
      low,
      close,
      volume,
    })),
  );
}

function printPerpetual(ticker: TickerLinearInverseV5) {
  console.log('BTCUSDT perpetual', {
    lastPrice: ticker.lastPrice,
    markPrice: ticker.markPrice,
    indexPrice: ticker.indexPrice,
    fundingRate: ticker.fundingRate,
    openInterest: ticker.openInterest,
  });
}

async function main() {
  const client = new RestClientV5({ throwExceptions: true });
  const market = { category: 'spot', symbol: 'BTCUSDT' } as const;

  const [tickers, book, candles, perpetual, instruments] = await Promise.all([
    client.getTickers(market),
    client.getOrderbook({ ...market, limit: 5 }),
    client.getKline({ ...market, interval: '60', limit: 5 }),
    client.getTickers({ category: 'linear', symbol: 'BTCUSDT' }),
    client.getInstrumentsInfo(market),
  ]);

  printTickers(tickers.result.list);
  printTopOfBook(book.result);
  printCandles(candles.result.list);

  const perp = perpetual.result.list[0];
  if (perp) printPerpetual(perp);

  const instrument = instruments.result.list[0];
  if (instrument) {
    console.log('Trading rules', {
      status: instrument.status,
      tickSize: instrument.priceFilter.tickSize,
      minimumQuantity: instrument.lotSizeFilter.minOrderQty,
      quantityStep: instrument.lotSizeFilter.basePrecision,
    });
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
