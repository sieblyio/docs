import {
  RestClient,
  type CurrencyPair,
  type FuturesContract,
  type FuturesTicker,
  type SpotCandle,
  type SpotOrderBook,
  type SpotTicker,
} from 'gateio-api';

async function main() {
  const client = new RestClient({}, { timeout: 10_000 });
  const pair = 'BTC_USDT';

  const [tickers, book, candles, rules, contracts, futures] = await Promise.all(
    [
      client.getSpotTicker({ currency_pair: pair }),
      client.getSpotOrderBook({
        currency_pair: pair,
        limit: 10,
        with_id: true,
      }),
      client.getSpotCandles({ currency_pair: pair, interval: '1h', limit: 5 }),
      client.getSpotCurrencyPair({ currency_pair: pair }),
      client.getFuturesContract({ settle: 'usdt', contract: pair }),
      client.getFuturesTickers({ settle: 'usdt', contract: pair }),
    ],
  );

  const ticker: SpotTicker | undefined = tickers[0];
  if (!ticker) throw new Error('Gate.io returned no ticker for ' + pair);
  console.log({
    pair,
    lastPrice: ticker.last,
    bestBid: ticker.highest_bid,
    bestAsk: ticker.lowest_ask,
    high24h: ticker.high_24h,
    low24h: ticker.low_24h,
    volume24h: ticker.base_volume,
  });

  const orderBook: SpotOrderBook = book;
  const bid = orderBook.bids[0];
  const ask = orderBook.asks[0];
  if (!bid || !ask) throw new Error('The order book has no bids or no asks.');
  console.log({
    bestBid: bid[0],
    bidSize: bid[1],
    bestAsk: ask[0],
    askSize: ask[1],
    spread: (Number(ask[0]) - Number(bid[0])).toFixed(1),
  });

  // Oldest candle first: [time, quote volume, close, high, low, open,
  // base volume, window closed].
  const recent: SpotCandle[] = candles;
  console.table(
    recent.map(
      ([start, quoteVolume, close, high, low, open, baseVolume, closed]) => ({
        start: new Date(Number(start) * 1000).toISOString(),
        open,
        high,
        low,
        close,
        baseVolume,
        quoteVolume,
        closed,
      }),
    ),
  );

  const pairRules: CurrencyPair = rules;
  console.log('Trading rules', {
    status: pairRules.trade_status,
    priceDecimals: pairRules.precision,
    quantityDecimals: pairRules.amount_precision,
    minimumBaseAmount: pairRules.min_base_amount,
    minimumQuoteAmount: pairRules.min_quote_amount,
  });

  const contract: FuturesContract = contracts;
  const perpetual: FuturesTicker | undefined = futures[0];
  if (!perpetual)
    throw new Error('Gate.io returned no futures ticker for ' + pair);
  console.log(perpetual.contract + ' perpetual', {
    lastPrice: perpetual.last,
    markPrice: perpetual.mark_price,
    indexPrice: perpetual.index_price,
    fundingRate: perpetual.funding_rate,
    contractSize: contract.quanto_multiplier,
    priceStep: contract.order_price_round,
  });
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
