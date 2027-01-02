import {
  SpotClient,
  type SpotAccountBalance,
  type SpotOpenOrdersResponse,
} from '@siebly/kraken-api';

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error('Set ' + name + '.');
  return value;
}

async function main() {
  const client = new SpotClient({
    apiKey: requiredEnv('KRAKEN_API_KEY'),
    apiSecret: requiredEnv('KRAKEN_API_SECRET'),
  });

  // Run private requests in sequence so their nonces arrive in order.
  const balances: SpotAccountBalance = (await client.getAccountBalance())
    .result;
  console.log('Spot account balances');
  console.table(
    Object.entries(balances)
      .filter(([, balance]) => Number(balance) !== 0)
      .map(([asset, balance]) => ({ asset, balance })),
  );

  const open: SpotOpenOrdersResponse = (await client.getOpenOrders()).result;
  console.log('Open orders');
  console.table(
    Object.entries(open.open).map(([orderId, order]) => ({
      orderId,
      pair: order.descr.pair,
      side: order.descr.type,
      price: order.descr.price,
      volume: order.vol,
      filledVolume: order.vol_exec,
    })),
  );
}

main().catch((error: unknown) => {
  // Do not log whole error objects, which can contain request details.
  if (typeof error === 'object' && error !== null) {
    const body = 'body' in error ? error.body : undefined;
    console.error('Kraken request failed', {
      code: 'code' in error ? error.code : undefined,
      message: error instanceof Error ? error.message : undefined,
      errors:
        typeof body === 'object' && body !== null && 'error' in body
          ? body.error
          : undefined,
    });
  } else {
    console.error('Kraken account request failed.');
  }
  process.exitCode = 1;
});
