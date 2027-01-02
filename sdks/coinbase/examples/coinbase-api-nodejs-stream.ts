import { WebsocketClient, WS_KEY_MAP, type WsTopicRequest } from 'coinbase-api';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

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

ws.on('update', (message: unknown) => {
  if (stopped || !isRecord(message) || message.channel !== 'ticker') return;
  if (!Array.isArray(message.events)) return;

  for (const event of message.events) {
    if (!isRecord(event) || !Array.isArray(event.tickers)) continue;
    for (const ticker of event.tickers) {
      if (
        isRecord(ticker) &&
        typeof ticker.product_id === 'string' &&
        typeof ticker.price === 'string'
      ) {
        console.log(ticker.product_id, ticker.price);
      }
    }
  }
});
ws.on('response', (response: unknown) => {
  if (isRecord(response) && response.channel === 'subscriptions') {
    console.log('Subscriptions confirmed.');
  }
});
ws.on('reconnected', () => {
  console.log('Reconnected. The SDK restores the subscriptions.');
});
ws.on('exception', () => {
  console.error('Coinbase WebSocket error.');
  process.exitCode = 1;
  stop();
});

const subscriptions: WsTopicRequest[] = [
  { topic: 'ticker', payload: { product_ids: ['BTC-USD', 'ETH-USD'] } },
  { topic: 'heartbeats' },
];
ws.subscribe(subscriptions, WS_KEY_MAP.advTradeMarketData);
