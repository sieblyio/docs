import {
  RestClient,
  type Candle,
  type Instrument,
  type OrderBook,
  type PublicFundingRate,
  type Ticker,
} from 'okx-api';

function first<T>(items: T[], description: string): T {
  const item = items[0];
  if (item === undefined) {
    throw new Error('OKX returned no ' + description + '.');
  }
  return item;
}

async function main() {
  const client = new RestClient();
  const instId = 'BTC-USDT';
  const swapId = 'BTC-USDT-SWAP';

  const [tickers, books, candles, instruments, swapTickers, fundingRates] =
    await Promise.all([
      client.getTicker({ instId }),
      client.getOrderBook({ instId, sz: '5' }),
      client.getCandles({ instId, bar: '1H', limit: '5' }),
      client.getInstruments({ instType: 'SPOT', instId }),
      client.getTicker({ instId: swapId }),
      client.getFundingRate({ instId: swapId }),
    ]);

  const ticker: Ticker = first(tickers, 'Spot ticker');
  console.log({
    instrument: ticker.instId,
    lastPrice: ticker.last,
    high24h: ticker.high24h,
    low24h: ticker.low24h,
    volume24h: ticker.vol24h,
  });

  const book: OrderBook = first(books, 'order book');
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
    spread: (Number(ask[0]) - Number(bid[0])).toFixed(2),
  });

  const hourly: Candle[] = candles;
  // OKX returns the newest candle first.
  console.table(
    [...hourly].reverse().map(
      ([start, open, high, low, close, volume, , , confirm]) => ({
        start: new Date(Number(start)).toISOString(),
        open,
        high,
        low,
        close,
        volume,
        complete: confirm === '1',
      }),
    ),
  );

  const instrument: Instrument = first(instruments, 'Spot instrument');
  console.log('Trading rules', {
    state: instrument.state,
    tickSize: instrument.tickSz,
    quantityStep: instrument.lotSz,
    minimumSize: instrument.minSz,
  });

  const swap: Ticker = first(swapTickers, 'perpetual ticker');
  const funding: PublicFundingRate = first(fundingRates, 'funding rate');
  console.log(swap.instId, {
    lastPrice: swap.last,
    fundingRate: funding.fundingRate,
    fundingTime: new Date(Number(funding.fundingTime)).toISOString(),
  });
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
