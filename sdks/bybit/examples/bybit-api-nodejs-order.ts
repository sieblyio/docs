import { randomUUID } from 'node:crypto';
import {
  RestClientV5,
  type CancelOrderParamsV5,
  type OrderParamsV5,
} from 'bybit-api';

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error('Set ' + name + '.');
  return value;
}

function decimalEnv(name: string): string {
  const value = requiredEnv(name);
  if (!/^\d+(\.\d+)?$/.test(value) || Number(value) <= 0) {
    throw new Error(name + ' must be a positive decimal number.');
  }
  return value;
}

async function main() {
  if (process.env.BYBITTRACE) {
    throw new Error('Unset BYBITTRACE to keep signed requests out of logs.');
  }
  const action = process.argv[2] ?? 'dry-run';
  if (!['dry-run', 'place', 'cancel'].includes(action)) {
    throw new Error('Use dry-run, place or cancel.');
  }

  function testnetClient() {
    return new RestClientV5(
      {
        key: requiredEnv('BYBIT_TESTNET_API_KEY'),
        secret: requiredEnv('BYBIT_TESTNET_API_SECRET'),
        testnet: true,
        throwExceptions: true,
      },
      { timeout: 10_000 },
    );
  }

  if (action === 'cancel') {
    const cancellation: CancelOrderParamsV5 = {
      category: 'spot',
      symbol: 'BTCUSDT',
      orderId: requiredEnv('BYBIT_ORDER_ID'),
    };
    const response = await testnetClient().cancelOrder(cancellation);
    console.log('Cancellation acknowledged:', response.result.orderId);
    return;
  }

  const order: OrderParamsV5 = {
    category: 'spot',
    symbol: 'BTCUSDT',
    side: 'Buy',
    orderType: 'Limit',
    timeInForce: 'PostOnly',
    qty: decimalEnv('BYBIT_ORDER_QTY'),
    price: decimalEnv('BYBIT_LIMIT_PRICE'),
    orderLinkId: randomUUID().split('-').join(''),
  };

  if (action === 'dry-run') {
    console.log('Dry run. No order was sent.', order);
    return;
  }

  console.log('Client order ID:', order.orderLinkId);
  try {
    const response = await testnetClient().submitOrder(order);
    console.log('Testnet order ID:', response.result.orderId);
  } catch (error: unknown) {
    const message =
      typeof error === 'object' && error !== null && 'message' in error
        ? String(error.message)
        : 'Unknown error';
    throw new Error(
      'Order request failed: ' +
        message +
        '. Check open orders and order history for the client order ID before sending another order.',
    );
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Request failed.');
  process.exitCode = 1;
});
