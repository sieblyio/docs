import { randomUUID } from 'node:crypto';
import { SpotClient, type SpotSubmitOrderParams } from '@siebly/kraken-api';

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

function authenticatedClient(): SpotClient {
  return new SpotClient({
    apiKey: requiredEnv('KRAKEN_API_KEY'),
    apiSecret: requiredEnv('KRAKEN_API_SECRET'),
  });
}

async function main() {
  const action = process.argv[2] ?? 'dry-run';
  if (
    !['dry-run', 'validate', 'place-live', 'status', 'cancel'].includes(action)
  ) {
    throw new Error('Use dry-run, validate, place-live, status or cancel.');
  }

  if (action === 'status' || action === 'cancel') {
    const client = authenticatedClient();
    const txid = requiredEnv('KRAKEN_ORDER_ID');
    const response = await client.getOrders({ txid });
    const order = response.result[txid];
    if (!order) {
      throw new Error('Kraken returned no order for ' + txid + '.');
    }
    console.log({
      orderId: txid,
      clientOrderId: order.cl_ord_id,
      status: order.status,
      price: order.descr.price,
      volume: order.vol,
      filledVolume: order.vol_exec,
    });
    if (action === 'cancel') {
      const cancelled = await client.cancelOrder({ txid });
      console.log('Cancellation response:', cancelled.result);
    }
    return;
  }

  const order: SpotSubmitOrderParams = {
    pair: 'XBTUSD',
    type: 'buy',
    ordertype: 'limit',
    price: decimalEnv('KRAKEN_ORDER_PRICE'),
    volume: decimalEnv('KRAKEN_ORDER_VOLUME'),
    oflags: 'post',
    timeinforce: 'GTC',
    cl_ord_id: randomUUID().replaceAll('-', ''),
  };

  if (action === 'dry-run') {
    console.log('Dry run. No request was sent.', order);
    return;
  }

  const client = authenticatedClient();

  if (action === 'validate') {
    const response = await client.submitOrder({ ...order, validate: true });
    console.log(
      'Validation passed. No order was placed.',
      response.result.descr,
    );
    return;
  }

  // This places a real order on the live Kraken Spot market.
  console.log('Live client order ID:', order.cl_ord_id);
  const response = await client.submitOrder({ ...order, validate: false });
  const orderIds = response.result.txid;
  if (!orderIds || orderIds.length === 0) {
    throw new Error(
      'Kraken returned no order ID. Check the client order ID before retrying.',
    );
  }
  console.log({
    orderIds,
    description: response.result.descr.order,
    status: 'accepted',
  });
}

main().catch((error: unknown) => {
  if (typeof error === 'object' && error !== null) {
    const body = 'body' in error ? error.body : undefined;
    console.error('Kraken order request failed', {
      code: 'code' in error ? error.code : undefined,
      message: error instanceof Error ? error.message : undefined,
      errors:
        typeof body === 'object' && body !== null && 'error' in body
          ? body.error
          : undefined,
    });
  } else {
    console.error('Kraken order request failed.');
  }
  console.error(
    'If you sent a live order, check its status before sending another.',
  );
  process.exitCode = 1;
});
