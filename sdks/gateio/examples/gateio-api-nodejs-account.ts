import { RestClient, type SpotAccount, type SpotOrder } from 'gateio-api';

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error('Set ' + name + '.');
  return value;
}

function authenticatedClient(): RestClient {
  return new RestClient(
    {
      apiKey: requiredEnv('GATEIO_TESTNET_API_KEY'),
      apiSecret: requiredEnv('GATEIO_TESTNET_API_SECRET'),
      useTestnet: true,
    },
    { timeout: 10_000 },
  );
}

function describeError(error: unknown): string {
  if (typeof error === 'object' && error !== null) {
    const body = 'body' in error ? error.body : undefined;
    if (typeof body === 'object' && body !== null && 'label' in body) {
      return (
        String(body.label) +
        ('message' in body ? ' ' + String(body.message) : '')
      );
    }
    if ('message' in error) return String(error.message);
  }
  return typeof error === 'string' ? error : 'Unknown error';
}

async function main() {
  const client = authenticatedClient();

  const balances: SpotAccount[] = await client.getSpotAccounts();
  console.log('TestNet Spot balances');
  console.table(
    balances
      .filter(
        (entry) => Number(entry.available) !== 0 || Number(entry.locked) !== 0,
      )
      .map((entry) => ({
        currency: entry.currency,
        available: entry.available,
        locked: entry.locked,
      })),
  );

  const orders: SpotOrder[] = [];
  for (let page = 1; page <= 5; page++) {
    const batch = await client.getSpotOrders({
      currency_pair: 'BTC_USDT',
      status: 'open',
      account: 'spot',
      page,
      limit: 100,
    });
    orders.push(...batch);
    if (batch.length < 100) break;
  }
  console.log('Open BTC_USDT Spot orders on TestNet (up to five pages)');
  console.table(
    orders.map((order) => ({
      orderId: order.id,
      clientOrderId: order.text,
      side: order.side,
      price: order.price,
      amount: order.amount,
      remaining: order.left,
    })),
  );
}

main().catch((error: unknown) => {
  // Raw error objects can contain credentials and request details.
  console.error('Gate.io account request failed:', describeError(error));
  process.exitCode = 1;
});
