import { randomUUID } from 'node:crypto';
import { MainClient, type NewSpotOrderParams } from 'binance';

// This program only ever connects to Binance Spot Testnet.
const testnet = true;
const symbol = 'BTCUSDT';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error('Set ' + name + '.');
  return value;
}

function positive(name: string): number {
  const value = Number(required(name));
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(name + ' must be a positive number.');
  }
  return value;
}

function createClient(): MainClient {
  return new MainClient(
    {
      api_key: required('BINANCE_TESTNET_API_KEY'),
      api_secret: required('BINANCE_TESTNET_API_SECRET'),
      testnet,
    },
    { timeout: 10_000 },
  );
}

async function main() {
  const action = process.argv[2] ?? 'dry-run';
  if (!['dry-run', 'place', 'cancel'].includes(action)) {
    throw new Error('Usage: binance-order.ts [dry-run|place|cancel]');
  }

  if (action === 'cancel') {
    const clientId = required('BINANCE_CLIENT_ORDER_ID');
    const result = await createClient().cancelOrder({
      symbol,
      origClientOrderId: clientId,
    });
    console.log(
      'Testnet cancellation accepted:',
      result.orderId,
      result.status,
    );
    return;
  }

  const order: NewSpotOrderParams<'LIMIT_MAKER', undefined> = {
    symbol,
    side: 'BUY',
    type: 'LIMIT_MAKER',
    price: positive('BINANCE_LIMIT_PRICE'),
    quantity: positive('BINANCE_ORDER_QTY'),
    newClientOrderId: randomUUID(),
  };

  if (action === 'dry-run') {
    console.log('Dry run, no order sent:', order);
    return;
  }

  const client = createClient();
  console.log('BINANCE_CLIENT_ORDER_ID=' + order.newClientOrderId);
  const result = await client.submitNewOrder(order);
  console.log('Testnet order accepted:', result.orderId);
}

main().catch((error: unknown) => {
  console.error(
    error instanceof Error ? error.message : 'Order request failed.',
  );
  console.error(
    'If a request timed out, check the client order ID before trying again.',
  );
  process.exitCode = 1;
});
