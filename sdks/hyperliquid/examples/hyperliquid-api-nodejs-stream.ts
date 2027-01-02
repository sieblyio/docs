import { WebsocketClient, type OrderBookLevel } from '@siebly/hyperliquid-api';

const ws = new WebsocketClient();
let stopped = false;

function stop() {
  if (stopped) return;
  stopped = true;
  clearTimeout(timer);
  process.removeListener('SIGINT', stop);
  process.removeListener('SIGTERM', stop);
  ws.closeAll();
}

const timer = setTimeout(stop, 15_000);
process.once('SIGINT', stop);
process.once('SIGTERM', stop);

function describe(level: OrderBookLevel): string {
  return level.px + ' (' + level.sz + ')';
}

ws.on('message', (event) => {
  if (stopped) return;
  if (event.channel === 'allMids') {
    console.log({ BTC: event.data.mids.BTC, ETH: event.data.mids.ETH });
  } else if (event.channel === 'l2Book') {
    const [bids, asks] = event.data.levels;
    const bid = bids[0];
    const ask = asks[0];
    if (bid && ask) {
      console.log(
        event.data.coin,
        'bid:',
        describe(bid),
        'ask:',
        describe(ask),
      );
    }
  }
});
ws.on('exception', (event) => {
  console.error('WebSocket error:', event);
  process.exitCode = 1;
});

Promise.all([
  ws.subscribe({ type: 'allMids' }),
  ws.subscribe({ type: 'l2Book', coin: 'BTC' }),
]).catch((error: unknown) => {
  console.error(
    'Could not subscribe:',
    error instanceof Error ? error.message : error,
  );
  process.exitCode = 1;
  stop();
});
