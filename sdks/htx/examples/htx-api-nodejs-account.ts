import {
  SpotClient,
  type SpotBalance,
  type SpotV1OpenOrder,
} from '@siebly/htx-api';

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error('Set ' + name + '.');
  return value;
}

function authenticatedClient(): SpotClient {
  return new SpotClient(
    {
      apiKey: requiredEnv('HTX_API_KEY'),
      apiSecret: requiredEnv('HTX_API_SECRET'),
    },
    { timeout: 10_000 },
  );
}

async function findSpotAccount(client: SpotClient) {
  const accounts = await client.getAccounts();
  const account = accounts.data.find(
    (item) => item.type === 'spot' && item.state === 'working',
  );
  if (!account) throw new Error('No active HTX Spot account found.');
  return account;
}

function describeError(error: unknown): string {
  if (typeof error === 'object' && error !== null) {
    const body = 'body' in error ? error.body : undefined;
    if (typeof body === 'object' && body !== null && 'err-code' in body) {
      return (
        String(body['err-code']) +
        ('err-msg' in body ? ' ' + String(body['err-msg']) : '')
      );
    }
    if ('message' in error) return String(error.message);
  }
  return typeof error === 'string' ? error : 'Unknown error';
}

async function main() {
  const client = authenticatedClient();
  const account = await findSpotAccount(client);

  const response = await client.getAccountBalance({ accountId: account.id });
  const balances: SpotBalance[] = response.data.list;
  console.log('Spot account:', account.id);
  console.table(
    balances
      .filter((entry) => Number(entry.balance) !== 0)
      .map((entry) => ({
        currency: entry.currency,
        type: entry.type,
        balance: entry.balance,
      })),
  );

  const openOrders: SpotV1OpenOrder[] = (
    await client.getOpenOrders({
      'account-id': String(account.id),
      symbol: 'btcusdt',
      size: 100,
    })
  ).data;
  console.log('Open btcusdt Spot orders (up to 100)');
  console.table(
    openOrders.map((order) => ({
      orderId: order.id,
      clientOrderId: order['client-order-id'],
      type: order.type,
      price: order.price,
      amount: order.amount,
      filledAmount: order['filled-amount'],
    })),
  );
}

main().catch((error: unknown) => {
  // Raw error objects can contain credentials and request details.
  console.error('HTX account request failed:', describeError(error));
  process.exitCode = 1;
});
