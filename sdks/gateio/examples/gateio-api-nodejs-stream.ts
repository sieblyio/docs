import { WebsocketClient } from 'gateio-api';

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

ws.on('update', (message: unknown) => {
  if (stopped || !isRecord(message) || message.channel !== 'spot.tickers')
    return;
  const ticker = message.result;
  if (!isRecord(ticker)) return;
  console.log(ticker.currency_pair, {
    lastPrice: ticker.last,
    bestBid: ticker.highest_bid,
    bestAsk: ticker.lowest_ask,
  });
});
ws.on('response', (response: unknown) => {
  if (!isRecord(response)) return;
  if (response.error) {
    const error = response.error;
    const reason =
      isRecord(error) && typeof error.message === 'string'
        ? error.message
        : 'Subscription rejected.';
    fail(new Error(reason));
    return;
  }
  if (response.event === 'subscribe') {
    console.log('Subscription confirmed:', response.channel);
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
    { topic: 'spot.tickers', payload: ['BTC_USDT', 'ETH_USDT'] },
    'spotV4',
  );
} catch (error: unknown) {
  fail(error);
}
