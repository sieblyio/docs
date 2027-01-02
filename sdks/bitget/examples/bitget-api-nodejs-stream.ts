import {
  WebsocketClientV3,
  WS_KEY_MAP,
  type BitgetInstTypeV3,
  type WsTopicRequest,
  type WsTopicV3,
} from 'bitget-api';

const ws = new WebsocketClientV3();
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
  const message = isRecord(error) ? error : { message: String(error) };
  console.error(
    'WebSocket error:',
    isRecord(message.message)
      ? { code: message.message.code, message: message.message.msg }
      : { message: String(message.message ?? message) },
  );
  process.exitCode = 1;
  stop();
}

ws.on('update', (message: unknown) => {
  if (stopped || !isRecord(message) || !isRecord(message.arg)) return;
  const { topic, instType, symbol } = message.arg;
  if (topic !== 'ticker' || !Array.isArray(message.data)) return;
  for (const ticker of message.data) {
    if (isRecord(ticker)) {
      console.log(instType, symbol, {
        action: message.action,
        lastPrice: ticker.lastPrice,
        bestBid: ticker.bid1Price,
        bestAsk: ticker.ask1Price,
      });
    }
  }
});
ws.on('response', (response: unknown) => {
  if (isRecord(response)) {
    console.log('Subscription response:', response.event, response.arg);
  }
});
ws.on('reconnect', () => {
  console.log('Reconnecting. Previous prices may be stale.');
});
ws.on('reconnected', () => {
  console.log('Reconnected. The SDK restores the subscriptions.');
});
ws.on('exception', fail);

const subscriptions: WsTopicRequest<
  WsTopicV3,
  { instType: BitgetInstTypeV3; symbol: string }
>[] = [
  { topic: 'ticker', payload: { instType: 'spot', symbol: 'BTCUSDT' } },
  { topic: 'ticker', payload: { instType: 'spot', symbol: 'ETHUSDT' } },
  {
    topic: 'ticker',
    payload: { instType: 'usdt-futures', symbol: 'BTCUSDT' },
  },
];

ws.subscribe(subscriptions, WS_KEY_MAP.v3Public).catch(fail);
