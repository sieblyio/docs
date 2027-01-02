import { WebsocketClient } from 'kucoin-api';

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function fail(error: unknown) {
  console.error(
    'WebSocket error:',
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : 'Connection or subscription failed.',
  );
  process.exitCode = 1;
  stop();
}

const topics = ['/market/ticker:BTC-USDT', '/market/ticker:ETH-USDT'];

ws.on('update', (message: unknown) => {
  if (stopped || !isRecord(message) || typeof message.topic !== 'string')
    return;
  if (!topics.includes(message.topic) || !isRecord(message.data)) return;
  const ticker = message.data;
  console.log(message.topic.split(':')[1], {
    lastPrice: ticker.price,
    bestBid: ticker.bestBid,
    bestAsk: ticker.bestAsk,
  });
});
ws.on('response', (response: unknown) => {
  if (isRecord(response)) {
    console.log('Subscription response:', response.type);
    if (response.type === 'error') {
      fail(
        typeof response.data === 'string'
          ? response.data
          : 'Subscription rejected.',
      );
    }
  }
});
ws.on('reconnect', () => {
  console.log('Reconnecting. Previous prices may be stale.');
});
ws.on('reconnected', () => {
  console.log('Reconnected. The SDK restores the subscriptions.');
});
ws.on('exception', fail);

try {
  ws.subscribe(
    ['/market/ticker:BTC-USDT', '/market/ticker:ETH-USDT'],
    'spotPublicV1',
  );
} catch (error: unknown) {
  fail(error);
}
