import { MainClient } from 'binance';

async function main() {
  const client = new MainClient();
  const klines = await client.getKlines({
    symbol: 'BTCUSDT',
    interval: '1h',
    limit: 5,
  });
  const latest = klines[klines.length - 1];
  if (!latest) throw new Error('Expected at least one kline.');
  console.log('Latest BTCUSDT 1h close:', latest[4]);
}
main().catch((error) => {
  console.error(error instanceof Error ? error.message : 'Request failed. See the troubleshooting guide.');
  process.exitCode = 1;
});
