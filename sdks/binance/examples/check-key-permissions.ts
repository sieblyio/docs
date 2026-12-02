import { MainClient } from 'binance';

async function main() {
  const api_key = process.env.BINANCE_API_KEY;
  const api_secret = process.env.BINANCE_API_SECRET;
  if (!api_key || !api_secret) {
    throw new Error('Set BINANCE_API_KEY and BINANCE_API_SECRET.');
  }

  const client = new MainClient({ api_key, api_secret });
  try {
    await client.getAccountInformation();
    console.log('The key, IP address and permissions work for account reads.');
  } catch (error) {
    if ((error as { code?: number }).code !== -2015) throw error;
    console.log('Binance returned -2015. Checking what the key allows.');
    try {
      const permissions = await client.getApiKeyPermissions();
      console.log('IP restrictions on:', permissions.ipRestrict);
      console.log('Reading enabled:', permissions.enableReading);
      console.log('Spot and margin trading enabled:', permissions.enableSpotAndMarginTrading);
      console.log('Futures enabled:', permissions.enableFutures);
    } catch {
      console.log('The key itself was rejected. Check the key, its environment and the IP address you call from.');
    }
  }
}
main().catch((error) => {
  console.error(error instanceof Error ? error.message : 'Request failed. See the troubleshooting guide.');
  process.exitCode = 1;
});
