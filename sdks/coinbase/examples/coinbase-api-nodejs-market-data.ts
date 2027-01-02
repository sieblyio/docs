import {
  CBAdvancedTradeClient,
  type GetAdvTradePublicProductCandlesRequest,
} from 'coinbase-api';

// These response types come from the SDK client methods.
type Product = Awaited<ReturnType<CBAdvancedTradeClient['getPublicProduct']>>;
type Pricebook = Awaited<
  ReturnType<CBAdvancedTradeClient['getPublicProductBook']>
>['pricebook'];
type Candle = Awaited<
  ReturnType<CBAdvancedTradeClient['getPublicProductCandles']>
>['candles'][number];

function printProduct(product: Product) {
  console.log(product.product_id, {
    status: product.status,
    price: product.price,
    change24hPercent: product.price_percentage_change_24h,
    priceIncrement: product.quote_increment,
    sizeIncrement: product.base_increment,
    minimumBaseSize: product.base_min_size,
  });
}

function printTopOfBook(book: Pricebook) {
  const bid = book.bids[0];
  const ask = book.asks[0];
  if (!bid || !ask) {
    throw new Error('The order book has no bids or no asks.');
  }
  console.log({
    time: book.time,
    bestBid: bid.price,
    bidSize: bid.size,
    bestAsk: ask.price,
    askSize: ask.size,
  });
}

function printCandles(candles: Candle[]) {
  const sorted = [...candles].sort((a, b) => Number(a.start) - Number(b.start));
  console.table(
    sorted.map((candle) => ({
      start: new Date(Number(candle.start) * 1000).toISOString(),
      open: candle.open,
      high: candle.high,
      low: candle.low,
      close: candle.close,
      volume: candle.volume,
    })),
  );
}

async function main() {
  const client = new CBAdvancedTradeClient();
  const productId = 'BTC-USD';
  const end = Math.floor(Date.now() / 1000);
  const candleRequest: GetAdvTradePublicProductCandlesRequest = {
    product_id: productId,
    start: String(end - 5 * 60 * 60),
    end: String(end),
    granularity: 'ONE_HOUR',
  };

  const [product, book, candles] = await Promise.all([
    client.getPublicProduct({ product_id: productId }),
    client.getPublicProductBook({ product_id: productId, limit: 5 }),
    client.getPublicProductCandles(candleRequest),
  ]);

  printProduct(product);
  printTopOfBook(book.pricebook);
  printCandles(candles.candles);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
