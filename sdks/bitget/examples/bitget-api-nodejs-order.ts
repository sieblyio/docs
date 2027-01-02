import { randomUUID } from 'node:crypto';
import {
  RestClientV3,
  type CancelOrderRequestV3,
  type InstrumentV3,
  type OrderInfoV3,
  type PlaceOrderRequestV3,
} from 'bitget-api';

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

function decimals(value: string): number {
  return value.split('.')[1]?.length ?? 0;
}

function demoClient(): RestClientV3 {
  return new RestClientV3({
    apiKey: requiredEnv('BITGET_DEMO_API_KEY'),
    apiSecret: requiredEnv('BITGET_DEMO_API_SECRET'),
    apiPass: requiredEnv('BITGET_DEMO_API_PASSPHRASE'),
    demoTrading: true,
  });
}

async function printStatus(client: RestClientV3, clientOid: string) {
  const info: OrderInfoV3 = (await client.getOrderInfo({ clientOid })).data;
  console.log({
    orderId: info.orderId,
    clientOid: info.clientOid,
    symbol: info.symbol,
    status: info.orderStatus,
    price: info.price,
    quantity: info.qty,
    filledQuantity: info.cumExecQty,
  });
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
  const action = process.argv[2] ?? 'dry-run';
  if (!['dry-run', 'place', 'status', 'cancel'].includes(action)) {
    throw new Error('Use dry-run, place, status or cancel.');
  }

  if (action === 'status' || action === 'cancel') {
    const clientOid = requiredEnv('BITGET_CLIENT_ORDER_ID');
    const client = demoClient();
    if (action === 'cancel') {
      const cancellation: CancelOrderRequestV3 = {
        category: 'SPOT',
        clientOid,
      };
      const response = await client.cancelOrder(cancellation);
      console.log('Cancellation acknowledged:', response.data.orderId);
    }
    await printStatus(client, clientOid);
    return;
  }

  const order: PlaceOrderRequestV3 = {
    category: 'SPOT',
    symbol: process.env.BITGET_DEMO_SYMBOL || 'BTCUSDT',
    side: 'buy',
    orderType: 'limit',
    timeInForce: 'post_only',
    qty: decimalEnv('BITGET_ORDER_SIZE'),
    price: decimalEnv('BITGET_LIMIT_PRICE'),
    clientOid: randomUUID().split('-').join(''),
    autoBorrow: 'no',
  };

  if (action === 'dry-run') {
    console.log('Dry run. No request was sent.', order);
    return;
  }

  const client = demoClient();
  const instruments = await client.getInstruments({
    category: 'SPOT',
    symbol: order.symbol,
  });
  const rules: InstrumentV3 | undefined = instruments.data.find(
    (item) => item.symbol === order.symbol,
  );
  if (!rules || rules.status !== 'online') {
    throw new Error('The demo market is not available for trading.');
  }
  const price = order.price ?? '';
  if (
    decimals(price) > Number(rules.pricePrecision) ||
    decimals(order.qty) > Number(rules.quantityPrecision) ||
    Number(order.qty) < Number(rules.minOrderQty) ||
    Number(price) * Number(order.qty) < Number(rules.minOrderAmount)
  ) {
    throw new Error(
      'The price or quantity does not meet the demo market rules.',
    );
  }

  // Keep this identifier to find the order if the next request times out.
  console.log('Client order ID:', order.clientOid);
  try {
    const response = await client.submitNewOrder(order);
    console.log('Demo order ID:', response.data.orderId);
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
