import { WebsocketClient } from '@siebly/htx-api';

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

const topics = ['market.btcusdt.detail', 'market.ethusdt.detail'];

ws.on('message', (message: unknown) => {
  if (stopped || Array.isArray(message)) return;
  const data: unknown = message;
  if (!isRecord(data) || typeof data.ch !== 'string') return;
  if (!topics.includes(data.ch) || !isRecord(data.tick)) return;
  const tick = data.tick;
  console.log(data.ch.split('.')[1], {
    lastPrice: tick.close,
    high24h: tick.high,
    low24h: tick.low,
  });
});
ws.on('response', (response: unknown) => {
  if (!isRecord(response)) return;
  if (response.status === 'error') {
    fail(
      new Error(
        typeof response['err-msg'] === 'string'
          ? response['err-msg']
          : 'Subscription rejected.',
      ),
    );
    return;
  }
  if (typeof response.subbed === 'string') {
    console.log('Subscription confirmed:', response.subbed);
  }
});
ws.on('reconnecting', () => {
  console.log('Reconnecting. Previous prices may be stale.');
});
ws.on('reconnected', () => {
  console.log('Reconnected. The SDK restores the subscriptions.');
});

ws.on('exception', fail);

try {
  for (const topic of topics) {
    ws.subscribe(topic, 'spotPublic');
  }
} catch (error: unknown) {
  fail(error);
}
