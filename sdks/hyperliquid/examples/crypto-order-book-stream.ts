import { parseArgs } from 'node:util';
import { WebsocketClient, type OrderBookLevel } from '@siebly/hyperliquid-api';

const { values } = parseArgs({
  options: {
    coin: { type: 'string', default: 'BTC' },
    aggregated: { type: 'boolean', default: false },
  },
});

interface CumulativeLevel {
  price: number;
  size: number;
  orders: number;
  cumulativeSize: number;
  cumulativeValue: number;
}

function cumulative(levels: OrderBookLevel[]): CumulativeLevel[] {
  let size = 0;
  let value = 0;
  return levels.map((l) => {
    const price = Number(l.px);
    size += Number(l.sz);
    value += price * Number(l.sz);
    return {
      price,
      size: Number(l.sz),
      orders: l.n,
      cumulativeSize: size,
      cumulativeValue: Number(value.toFixed(2)),
    };
  });
}

async function main() {
  const client = new WebsocketClient();
  let lastPrinted = 0;
  let received = 0;

  function stop() {
    clearTimeout(timer);
    client.closeAll();
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
    if (received === 0) {
      console.error('No order book received for ' + values.coin);
      process.exitCode = 1;
    }
  }
  const timer = setTimeout(stop, 15_000);
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);

  client.on('exception', (event) => console.error(event));
  client.on('message', (event) => {
    if (event.channel !== 'l2Book' || event.data.coin !== values.coin) return;
    const [bids, asks] = event.data.levels;
    received++;
    const now = Date.now();
    if (now - lastPrinted < 2_000) return;
    lastPrinted = now;

    // Each message replaces the previous book.
    const bid = cumulative(bids);
    const ask = cumulative(asks);
    console.log(values.coin, new Date(event.data.time).toISOString());
    if (bid.length && ask.length && !values.aggregated) {
      console.log({
        bestBid: bid[0].price,
        bestAsk: ask[0].price,
        spread: ask[0].price - bid[0].price,
      });
    }
    console.log('Bids');
    console.table(bid.slice(0, 10));
    console.log('Asks');
    console.table(ask.slice(0, 10));
  });

  try {
    await client.subscribe({
      type: 'l2Book',
      coin: values.coin,
      ...(values.aggregated ? { nSigFigs: 4 as const } : {}),
    });
  } catch (error) {
    stop();
    throw error;
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
