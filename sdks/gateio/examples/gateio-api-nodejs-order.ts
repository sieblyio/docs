import { randomUUID } from 'node:crypto';
import {
  RestClient,
  type GetSpotOrderReq,
  type SpotOrder,
  type SubmitSpotOrderReq,
} from 'gateio-api';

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

function decimalEnv(name: string): string {
  const value = requiredEnv(name);
  if (!/^\d+(\.\d+)?$/.test(value) || Number(value) <= 0) {
    throw new Error(name + ' must be a positive decimal number.');
  }
  return value;
}

async function main() {
  const action = process.argv[2] ?? 'dry-run';
  if (!['dry-run', 'place-testnet', 'status', 'cancel'].includes(action)) {
    throw new Error('Use dry-run, place-testnet, status or cancel.');
  }
  const pair = 'BTC_USDT';

  if (action === 'status' || action === 'cancel') {
    const lookup: GetSpotOrderReq = {
      currency_pair: pair,
      account: 'spot',
      order_id:
        process.env.GATEIO_ORDER_ID || requiredEnv('GATEIO_CLIENT_ORDER_ID'),
    };
    const client = authenticatedClient();
    if (action === 'cancel') {
      const cancelled: SpotOrder = await client.cancelSpotOrder(lookup);
      console.log('Cancellation response:', {
        orderId: cancelled.id,
        status: cancelled.status,
        remaining: cancelled.left,
      });
    }
    const info: SpotOrder = await client.getSpotOrder(lookup);
    console.log({
      orderId: info.id,
      clientOrderId: info.text,
      pair: info.currency_pair,
      status: info.status,
      finishedAs: info.finish_as,
      price: info.price,
      amount: info.amount,
      remaining: info.left,
      filledAmount: info.filled_amount,
    });
    return;
  }

  const order: SubmitSpotOrderReq = {
    currency_pair: pair,
    account: 'spot',
    type: 'limit',
    side: 'buy',
    price: decimalEnv('GATEIO_LIMIT_PRICE'),
    amount: decimalEnv('GATEIO_ORDER_SIZE'),
    time_in_force: 'poc',
    text: 't-' + randomUUID().replaceAll('-', '').slice(0, 28),
  };

  if (action === 'dry-run') {
    console.log('Dry run. No request was sent.', order);
    return;
  }

  const client = authenticatedClient();
  // Keep this identifier to find the order if the next request times out.
  console.log('Client order ID:', order.text);
  try {
    const placed: SpotOrder = await client.submitSpotOrder(order);
    console.log({
      testnetOrderId: placed.id,
      status: placed.status,
      finishedAs: placed.finish_as,
    });
  } catch (error: unknown) {
    throw new Error(
      'Order request failed: ' +
        describeError(error) +
        '. Check the client order ID before sending another order.',
    );
  }
}

main().catch((error: unknown) => {
  console.error(describeError(error));
  process.exitCode = 1;
});
