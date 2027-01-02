import { randomUUID } from 'node:crypto';
import {
  SpotClient,
  type HFOrder,
  type SubmitHFOrderRequest,
} from 'kucoin-api';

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

function decimalEnv(name: string): string {
  const value = requiredEnv(name);
  if (!/^\d+(\.\d+)?$/.test(value) || Number(value) <= 0) {
    throw new Error(name + ' must be a positive decimal number.');
  }
  return value;
}

async function main() {
  const action = process.argv[2] ?? 'dry-run';
  if (
    !['dry-run', 'validate', 'place-live', 'status', 'cancel'].includes(action)
  ) {
    throw new Error('Use dry-run, validate, place-live, status or cancel.');
  }
  const symbol = 'BTC-USDT';

  if (action === 'status' || action === 'cancel') {
    const clientOid = requiredEnv('KUCOIN_CLIENT_ORDER_ID');
    const client = authenticatedClient();
    if (action === 'cancel') {
      const response = await client.cancelHFOrderByClientOId({
        symbol,
        clientOid,
      });
      console.log(
        'Cancellation requested for client order ID:',
        response.data.clientOid,
      );
    }
    const info: HFOrder = (
      await client.getHFOrderDetailsByClientOid({ symbol, clientOid })
    ).data;
    console.log({
      orderId: info.id,
      clientOid: info.clientOid,
      symbol: info.symbol,
      active: info.active,
      price: info.price,
      size: info.size,
      filledSize: info.dealSize,
      cancelledSize: info.cancelledSize,
    });
    return;
  }

  const order: SubmitHFOrderRequest = {
    symbol,
    type: 'limit',
    side: 'buy',
    price: decimalEnv('KUCOIN_LIMIT_PRICE'),
    size: decimalEnv('KUCOIN_ORDER_SIZE'),
    timeInForce: 'GTC',
    postOnly: true,
    clientOid: randomUUID().split('-').join(''),
  };

  if (action === 'dry-run') {
    console.log('Dry run. No request was sent.', order);
    return;
  }

  const client = authenticatedClient();
  if (action === 'validate') {
    await client.submitHFOrderTest(order);
    console.log('Test request accepted. No order was placed.');
    return;
  }

  // Keep this identifier to find the order if the next request times out.
  console.log('Client order ID:', order.clientOid);
  try {
    const response = await client.submitHFOrder(order);
    console.log('Live order ID:', response.data.orderId);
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
