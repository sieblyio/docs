import { MainClient, type SpotAssetBalance } from 'binance';

async function main() {
  const api_key = process.env.BINANCE_API_KEY;
  const api_secret = process.env.BINANCE_API_SECRET;
  if (!api_key || !api_secret) {
    throw new Error('Set BINANCE_API_KEY and BINANCE_API_SECRET.');
  }
  const testnet = process.env.BINANCE_TESTNET === 'true';
  const client = new MainClient({ api_key, api_secret, testnet });

  const account = await client.getAccountInformation();
  console.log('Network:', testnet ? 'Spot Testnet' : 'Mainnet');
  const nonzero: SpotAssetBalance[] = account.balances.filter(
    (balance) => Number(balance.free) !== 0 || Number(balance.locked) !== 0,
  );
  for (const balance of nonzero) {
    console.log(
      balance.asset,
      'free:',
      balance.free,
      'locked:',
      balance.locked,
    );
  }
}

main().catch((error: unknown) => {
  console.error(
    error instanceof Error ? error.message : 'Account request failed.',
  );
  process.exitCode = 1;
});
