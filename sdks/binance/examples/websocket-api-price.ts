import { WebsocketAPIClient } from 'binance';

const wsApi = new WebsocketAPIClient({});

async function main() {
  const response = await wsApi.getSpotSymbolPriceTicker({ symbol: 'BTCUSDT' });
  const ticker = Array.isArray(response.result) ? response.result[0] : response.result;
  console.log('BTCUSDT last price over the WebSocket API:', ticker.price);
}
main()
  .catch(() => {
    console.error('WebSocket API request failed. Check the connection and try again.');
    process.exitCode = 1;
  })
  .finally(() => wsApi.getWSClient().closeAll());
