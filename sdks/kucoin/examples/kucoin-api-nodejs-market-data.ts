import {
  FuturesClient,
  SpotClient,
  type FuturesSymbolInfo,
  type Kline,
  type OrderBookLevel,
  type Symbol24hrStats,
  type SymbolInfo,
  type Ticker,
} from 'kucoin-api';

async function main() {
  const spot = new SpotClient({}, { timeout: 10_000 });
  const futures = new FuturesClient({}, { timeout: 10_000 });
  const symbol = 'BTC-USDT';

  const [
    tickerResponse,
    statsResponse,
    bookResponse,
    candlesResponse,
    symbols,
    contractResponse,
  ] = await Promise.all([
    spot.getTicker({ symbol }),
    spot.get24hrStats({ symbol }),
    spot.getOrderBookLevel20({ symbol }),
    spot.getKlines({ symbol, type: '1hour' }),
    spot.getSymbols(),
    futures.getSymbol({ symbol: 'XBTUSDTM' }),
  ]);

  const ticker: Ticker = tickerResponse.data;
  const stats: Symbol24hrStats = statsResponse.data;
  console.log({
    symbol,
    lastPrice: ticker.price,
    bestBid: ticker.bestBid,
    bestAsk: ticker.bestAsk,
    high24h: stats.high,
    low24h: stats.low,
    volume24h: stats.vol,
  });

  const book: OrderBookLevel = bookResponse.data;
  const bid = book.bids[0];
  const ask = book.asks[0];
  if (!bid || !ask) throw new Error('The order book has no bids or no asks.');
  console.log({
    bestBid: bid[0],
    bidSize: bid[1],
    bestAsk: ask[0],
    askSize: ask[1],
    spread: (Number(ask[0]) - Number(bid[0])).toFixed(1),
  });

  // KuCoin returns the newest candle first. Each entry is
  // [time, open, close, high, low, volume, turnover].
  const recent: Kline[] = candlesResponse.data.slice(0, 5).reverse();
  console.table(
    recent.map(([start, open, close, high, low, volume, turnover]) => ({
      start: new Date(Number(start) * 1000).toISOString(),
      open,
      high,
      low,
      close,
      volume,
      turnover,
    })),
  );

  const rules: SymbolInfo | undefined = symbols.data.find(
    (item) => item.symbol === symbol,
  );
  if (!rules) throw new Error('KuCoin returned no trading rules for ' + symbol);
  console.log('Trading rules', {
    enableTrading: rules.enableTrading,
    priceIncrement: rules.priceIncrement,
    quantityIncrement: rules.baseIncrement,
    minimumQuantity: rules.baseMinSize,
    minimumFunds: rules.minFunds,
    priceLimitRate: rules.priceLimitRate,
  });

  const contract: FuturesSymbolInfo = contractResponse.data;
  console.log(contract.symbol, {
    lastPrice: contract.lastTradePrice,
    markPrice: contract.markPrice,
    indexPrice: contract.indexPrice,
    openInterest: contract.openInterest,
    fundingRate: contract.fundingFeeRate,
  });
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
