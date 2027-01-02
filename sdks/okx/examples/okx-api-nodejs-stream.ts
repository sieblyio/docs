import {
  WebsocketClient,
  type Ticker,
  type WsChannelSubUnSubRequestArg,
  type WsDataEvent,
} from 'okx-api';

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

type PriceUpdate = Pick<Ticker, 'instId' | 'last' | 'bidPx' | 'askPx'>;

function isPriceUpdate(value: unknown): value is PriceUpdate {
  return (
    typeof value === 'object' &&
    value !== null &&
    'instId' in value &&
    typeof value.instId === 'string' &&
    'last' in value &&
    typeof value.last === 'string' &&
    'bidPx' in value &&
    typeof value.bidPx === 'string' &&
    'askPx' in value &&
    typeof value.askPx === 'string'
  );
}

ws.on('update', (message: WsDataEvent<unknown>) => {
  if (stopped) return;
  if (message.arg?.channel !== 'tickers' || !Array.isArray(message.data)) {
    return;
  }
  for (const ticker of message.data) {
    if (isPriceUpdate(ticker)) {
      console.log(ticker.instId, {
        lastPrice: ticker.last,
        bestBid: ticker.bidPx,
        bestAsk: ticker.askPx,
      });
    }
  }
});
ws.on('response', (response) => {
  console.log('Subscription response:', response.event, response.arg);
});
ws.on('reconnect', () => {
  console.log('Reconnecting. Previous prices may be stale.');
});
ws.on('reconnected', () => {
  console.log('Reconnected. The SDK restores the subscriptions.');
});
ws.on('exception', (error) => {
  console.error('WebSocket error:', error);
  process.exitCode = 1;
  stop();
});

const subscriptions: WsChannelSubUnSubRequestArg[] = [
  { channel: 'tickers', instId: 'BTC-USDT' },
  { channel: 'tickers', instId: 'ETH-USDT' },
];

Promise.all(ws.subscribe(subscriptions)).catch((error: unknown) => {
  console.error('Could not subscribe:', error);
  process.exitCode = 1;
  stop();
});
