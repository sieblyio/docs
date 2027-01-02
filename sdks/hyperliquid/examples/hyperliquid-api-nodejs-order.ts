import {
  RestClient,
  type SubmitLimitOrderRequest,
} from '@siebly/hyperliquid-api';

// This program only ever connects to Hyperliquid Testnet.
const testnet = true;

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error('Set ' + name + '.');
  return value;
}

async function main() {
  const action = process.argv[2] ?? 'dry-run';
  if (!['dry-run', 'place', 'cancel'].includes(action)) {
    throw new Error('Usage: hyperliquid-order.ts [dry-run|place|cancel]');
  }

  if (action === 'cancel') {
    const orderId = Number(required('HYPERLIQUID_ORDER_ID'));
    if (!Number.isSafeInteger(orderId) || orderId <= 0) {
      throw new Error('HYPERLIQUID_ORDER_ID must be a positive integer.');
    }
    const client = new RestClient({
      accountAddress: required('HYPERLIQUID_ACCOUNT_ADDRESS'),
      privateKey: required('HYPERLIQUID_API_WALLET_KEY'),
      testnet,
    });
    const result = await client.cancelOrders({
      cancels: [{ a: 'BTC', o: orderId }],
    });
    if (
      result.status !== 'ok' ||
      result.response.data.statuses[0] !== 'success'
    ) {
      throw new Error(
        'Cancellation was not confirmed. Check open orders and fills.',
      );
    }
    console.log('Testnet cancellation accepted for order', orderId);
    return;
  }

  const order: SubmitLimitOrderRequest = {
    symbol: 'BTC',
    side: 'buy',
    price: required('HYPERLIQUID_LIMIT_PRICE'),
    size: required('HYPERLIQUID_ORDER_SIZE'),
    postOnly: true,
  };

  if (action === 'dry-run') {
    console.log('Dry run, no order sent:', order);
    return;
  }

  const client = new RestClient(
    {
      accountAddress: required('HYPERLIQUID_ACCOUNT_ADDRESS'),
      privateKey: required('HYPERLIQUID_API_WALLET_KEY'),
      testnet,
    },
    { timeout: 10_000 },
  );
  const result = await client.submitLimitOrder(order);
  if (result.status !== 'ok')
    throw new Error('Testnet order was not accepted.');
  const status = result.response.data.statuses[0];
  if (!status) throw new Error('No order status returned. Check your account.');
  if ('error' in status) throw new Error('Order rejected: ' + status.error);
  if ('resting' in status) {
    console.log(
      'Resting Testnet order. HYPERLIQUID_ORDER_ID=' + status.resting.oid,
    );
    return;
  }
  console.log('Order filled:', status.filled.oid);
}

main().catch((error: unknown) => {
  console.error(
    error instanceof Error ? error.message : 'Order request failed.',
  );
  console.error(
    'If a request timed out, check open orders and fills before trying again.',
  );
  process.exitCode = 1;
});
