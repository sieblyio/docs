import { WebsocketClient, isWsFormattedForceOrder } from 'binance';

const ws = new WebsocketClient({ beautify: true });
let stopped = false;
let timer: ReturnType<typeof setTimeout> | undefined;
function stop() {
  if (stopped) return;
  stopped = true;
  clearTimeout(timer);
  ws.closeAll();
}
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
ws.on('formattedMessage', (message) => {
  if (!isWsFormattedForceOrder(message)) return;
  const { symbol, side, quantity, price } = message.liquidationOrder;
  console.log(`${symbol} ${side} liquidation: ${quantity} at ${price}`);
});
ws.on('exception', () => {
  console.error('WebSocket exception. Check the topic, environment and connection.');
});
async function main() {
  await ws.subscribeAllLiquidationOrders('usdm');
  if (!stopped) timer = setTimeout(stop, 60000);
}
main().catch(() => {
  console.error('Subscription failed.');
  process.exitCode = 1;
  stop();
});
