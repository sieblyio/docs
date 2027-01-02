import { SpotClient, type Balances, type HFOrder } from 'kucoin-api';

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error('Set ' + name + '.');
  return value;
}

function authenticatedClient(): SpotClient {
  const region = process.env.KUCOIN_API_REGION || 'global';
  if (region !== 'global' && region !== 'EU' && region !== 'AU') {
    throw new Error('KUCOIN_API_REGION must be global, EU or AU.');
  }
  return new SpotClient(
    {
      apiKey: requiredEnv('KUCOIN_API_KEY'),
      apiSecret: requiredEnv('KUCOIN_API_SECRET'),
      apiPassphrase: requiredEnv('KUCOIN_API_PASSPHRASE'),
      apiRegion: region,
    },
    { timeout: 10_000 },
  );
}

function describeError(error: unknown): string {
  if (typeof error === 'object' && error !== null) {
    const body = 'body' in error ? error.body : undefined;
    if (typeof body === 'object' && body !== null && 'code' in body) {
      return String(body.code) + ('msg' in body ? ' ' + String(body.msg) : '');
    }
    if ('message' in error) return String(error.message);
  }
  return 'Unknown error';
}

async function main() {
  const client = authenticatedClient();

  const balances: Balances[] = (await client.getBalances()).data;
  console.log('Account balances');
  console.table(
    balances
      .filter((entry) => Number(entry.balance) !== 0)
      .map((entry) => ({
        currency: entry.currency,
        account: entry.type,
        balance: entry.balance,
        available: entry.available,
        held: entry.holds,
      })),
  );

  const orders: HFOrder[] = [];
  for (let pageNum = 1; pageNum <= 5; pageNum++) {
    const response = await client.getHFActiveOrdersPaginated({
      symbol: 'BTC-USDT',
      pageNum,
      pageSize: 50,
    });
    orders.push(...response.data.items);
    if (pageNum >= response.data.totalPage) break;
  }
  console.log('Open BTC-USDT Spot orders (up to five pages)');
  console.table(
    orders.map((order) => ({
      orderId: order.id,
      side: order.side,
      price: order.price,
      size: order.size,
      filledSize: order.dealSize,
    })),
  );
}

main().catch((error: unknown) => {
  // Raw error objects can contain credentials and request details.
  console.error('KuCoin account request failed:', describeError(error));
  process.exitCode = 1;
});
