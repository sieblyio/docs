import {
  WebsocketClient,
  type WsMessageBookTickerEventFormatted,
} from 'binance';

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

let lastPrinted = 0;
ws.on('formattedMessage', (message) => {
  if (stopped || Array.isArray(message)) return;
  if (message.eventType === 'bookTicker') {
    const ticker: WsMessageBookTickerEventFormatted = message;
    const now = Date.now();
    if (now - lastPrinted < 1000) return;
    lastPrinted = now;
    console.log({
      symbol: ticker.symbol,
      bid: ticker.bidPrice,
      ask: ticker.askPrice,
    });
  }
});
ws.on('reconnected', () => {
  console.log('Reconnected. The SDK restores the subscriptions.');
});
ws.on('exception', () => {
  console.error(
    'WebSocket error. Check the topic, environment and connection.',
  );
  process.exitCode = 1;
});

ws.subscribeSpotSymbolBookTicker('btcusdt').catch((error: unknown) => {
  console.error(
    'Could not subscribe:',
    error instanceof Error ? error.message : error,
  );
  process.exitCode = 1;
  stop();
});
