import {
  FuturesClient,
  SpotClient,
  type FuturesContractInfo,
  type FuturesFundingRate,
  type FuturesIndexPrice,
  type FuturesTicker,
  type SpotDepth,
  type SpotKline,
  type SpotMergedTicker,
  type SpotV1MarketSymbolSettings,
} from '@siebly/htx-api';

async function main() {
  const spot = new SpotClient({}, { timeout: 10_000 });
  const futures = new FuturesClient({}, { timeout: 10_000 });
  const symbol = 'btcusdt';
  const contractCode = 'BTC-USDT';

  const [
    tickerResponse,
    bookResponse,
    candlesResponse,
    rulesResponse,
    contractResponse,
    perpetualResponse,
    fundingResponse,
    indexResponse,
  ] = await Promise.all([
    spot.getTicker({ symbol }),
    spot.getMarketDepth({ symbol, type: 'step0' }),
    spot.getKlines({ symbol, period: '60min', size: 5 }),
    spot.getMarketSymbolsSettings({ symbols: symbol }),
    futures.getLinearSwapContractInfo({ contract_code: contractCode }),
    futures.getLinearSwapTicker({ contract_code: contractCode }),
    futures.getLinearSwapFundingRate({ contract_code: contractCode }),
    futures.getLinearSwapIndexPrice({ contract_code: contractCode }),
  ]);

  const ticker: SpotMergedTicker = tickerResponse.tick;
  console.log({
    symbol,
    lastPrice: ticker.close,
    bestBid: ticker.bid[0],
    bestAsk: ticker.ask[0],
    high24h: ticker.high,
    low24h: ticker.low,
    volume24h: ticker.amount,
    turnover24h: ticker.vol,
  });

  const book: SpotDepth = bookResponse.tick;
  const bid = book.bids[0];
  const ask = book.asks[0];
  if (!bid || !ask) throw new Error('The order book has no bids or no asks.');
  console.log({
    bestBid: bid[0],
    bidSize: bid[1],
    bestAsk: ask[0],
    askSize: ask[1],
    spread: (ask[0] - bid[0]).toFixed(2),
  });

  // HTX returns the newest candle first. Reverse a copy for chronological order.
  const candles: SpotKline[] = [...candlesResponse.data].reverse();
  console.table(
    candles.map((candle) => ({
      start: new Date(candle.id * 1000).toISOString(),
      open: candle.open,
      high: candle.high,
      low: candle.low,
      close: candle.close,
      baseVolume: candle.amount,
      quoteTurnover: candle.vol,
      trades: candle.count,
    })),
  );

  const rules: SpotV1MarketSymbolSettings | undefined = rulesResponse.data.find(
    (item) => item.symbol === symbol,
  );
  if (!rules) throw new Error('HTX returned no trading rules for ' + symbol);
  console.log('Trading rules', {
    status: rules.state,
    priceDecimals: rules.pp,
    quantityDecimals: rules.ap,
    minimumOrderValue: rules.minov,
  });

  const contract: FuturesContractInfo | undefined = contractResponse.data[0];
  if (!contract) throw new Error('HTX returned no contract for ' + contractCode);
  const perpetual: FuturesTicker = perpetualResponse.tick;
  const funding: FuturesFundingRate = fundingResponse.data;
  const index: FuturesIndexPrice | undefined = indexResponse.data[0];
  console.log(contract.contract_code + ' perpetual', {
    lastPrice: perpetual.close,
    indexPrice: index?.index_price,
    fundingRate: funding.funding_rate,
    fundingTime: new Date(Number(funding.funding_time)).toISOString(),
    contractSize: contract.contract_size,
    priceTick: contract.price_tick,
  });
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
