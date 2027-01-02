import {
  WebsocketClient,
  WS_KEY_MAP,
  type WSTopicRequest,
} from '@siebly/kraken-api';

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isPriceUpdate(value: unknown): value is {
  symbol: string;
  last: number;
  bid: number;
  ask: number;
} {
  return (
    isRecord(value) &&
    typeof value.symbol === 'string' &&
    typeof value.last === 'number' &&
    typeof value.bid === 'number' &&
    typeof value.ask === 'number'
  );
}

ws.on('message', (message: unknown) => {
  if (stopped || !isRecord(message)) return;
  if (message.channel !== 'ticker' || !Array.isArray(message.data)) {
    return;
  }
  for (const ticker of message.data) {
    if (isPriceUpdate(ticker)) {
      console.log(ticker.symbol, {
        lastPrice: ticker.last,
        bestBid: ticker.bid,
        bestAsk: ticker.ask,
      });
    }
  }
});
ws.on('response', (response: unknown) => {
  if (isRecord(response)) {
    console.log('Subscription response:', response.success, response.result);
  }
});
ws.on('reconnecting', () => {
  console.log('Reconnecting. Previous prices may be stale.');
});
ws.on('reconnected', () => {
  console.log('Reconnected. The SDK restores the subscriptions.');
});
ws.on('exception', (error: unknown) => {
  console.error('WebSocket error:', error);
  process.exitCode = 1;
  stop();
});

const subscription: WSTopicRequest<'ticker'> = {
  topic: 'ticker',
  payload: { symbol: ['BTC/USD', 'ETH/USD'] },
};

try {
  ws.subscribe(subscription, WS_KEY_MAP.spotPublicV2);
} catch (error: unknown) {
  console.error('Could not subscribe:', error);
  process.exitCode = 1;
  stop();
}
