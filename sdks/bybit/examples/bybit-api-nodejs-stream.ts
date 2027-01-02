import {
  WebsocketClient,
  type WSTickerEventV5,
  type WSTickerSpotV5,
} from 'bybit-api';

const ws = new WebsocketClient({});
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

ws.on('update', (message) => {
  if (stopped || !('topic' in message)) return;
  if (
    message.topic !== 'tickers.BTCUSDT' &&
    message.topic !== 'tickers.ETHUSDT'
  ) {
    return;
  }
  const event: WSTickerEventV5 = message;
  for (const ticker of [event.data].flat()) {
    if (ticker && 'lastPrice' in ticker && ticker.lastPrice) {
      const spot: Pick<WSTickerSpotV5, 'symbol' | 'lastPrice'> = ticker;
      console.log(spot.symbol, spot.lastPrice);
    }
  }
});
ws.on('response', (response) => {
  if (response.op === 'subscribe') {
    console.log('Subscription reply:', response.success);
  }
});
ws.on('reconnected', () => {
  console.log('Reconnected. The SDK restores the subscriptions.');
});
ws.on('exception', (error) => {
  console.error('WebSocket error:', error);
  process.exitCode = 1;
  stop();
});

Promise.all(
  ws.subscribeV5(['tickers.BTCUSDT', 'tickers.ETHUSDT'], 'spot'),
).catch((error: unknown) => {
  console.error('Could not subscribe:', error);
  process.exitCode = 1;
  stop();
});
