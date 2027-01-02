import { RestClient } from '@siebly/hyperliquid-api';

async function main() {
  const accountAddress = process.env.HYPERLIQUID_ACCOUNT_ADDRESS;
  if (!accountAddress) {
    throw new Error(
      'Set HYPERLIQUID_ACCOUNT_ADDRESS to your main account address.',
    );
  }
  const testnet = process.env.HYPERLIQUID_TESTNET === 'true';
  // Account queries need only the public address, not a signing key.
  const client = new RestClient({ accountAddress, testnet });

  const [perps, spot] = await Promise.all([
    client.getPerpAccountSummary(),
    client.getSpotBalances(),
  ]);

  console.log('Network:', testnet ? 'Testnet' : 'Mainnet');
  console.log('Perpetual account value:', perps.marginSummary.accountValue);
  for (const { position } of perps.assetPositions) {
    console.log({
      coin: position.coin,
      size: position.szi,
      entryPrice: position.entryPx,
      liquidationPrice: position.liquidationPx,
    });
  }
  for (const balance of spot.balances) {
    if (Number(balance.total) !== 0) {
      console.log(
        balance.coin,
        'total:',
        balance.total,
        'on hold:',
        balance.hold,
      );
    }
  }
}

main().catch((error: unknown) => {
  console.error(
    error instanceof Error ? error.message : 'Account request failed.',
  );
  process.exitCode = 1;
});
