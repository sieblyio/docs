import {
  SpotClient,
  type SpotV1OrderDetail,
  type SpotV1OrderPlaceReq,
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

function decimalEnv(name: string): string {
  const value = requiredEnv(name);
  if (!/^\d+(\.\d+)?$/.test(value) || Number(value) <= 0) {
    throw new Error(name + ' must be a positive decimal number.');
  }
  return value;
}

async function main() {
  const action = process.argv[2] ?? 'dry-run';
  if (!['dry-run', 'place-live', 'status', 'cancel'].includes(action)) {
    throw new Error('Use dry-run, place-live, status or cancel.');
  }
  const symbol = 'btcusdt';

  if (action === 'status' || action === 'cancel') {
    const clientOrderId = requiredEnv('HTX_CLIENT_ORDER_ID');
    const client = authenticatedClient();
    if (action === 'cancel') {
      const cancelled = await client.cancelOrderByClientId({
        'client-order-id': clientOrderId,
      });
      console.log('Cancellation requested for order:', cancelled.data);
    }
    const info: SpotV1OrderDetail = (
      await client.getOrderByClientId({ clientOrderId })
    ).data;
    console.log({
      orderId: info.id,
      clientOrderId: info['client-order-id'],
      symbol: info.symbol,
      state: info.state,
      price: info.price,
      amount: info.amount,
      filledAmount: info['field-amount'],
      filledValue: info['field-cash-amount'],
    });
    return;
  }

  const price = decimalEnv('HTX_LIMIT_PRICE');
  const amount = decimalEnv('HTX_ORDER_SIZE');
  const orderTemplate = {
    symbol,
    type: 'buy-limit-maker',
    price,
    amount,
    source: 'spot-api',
  } satisfies Omit<SpotV1OrderPlaceReq, 'account-id' | 'client-order-id'>;

  if (action === 'dry-run') {
    console.log('Dry run. No request was sent.', orderTemplate);
    console.log(
      'A live order also includes your Spot account ID and a client order ID.',
    );
    return;
  }

  const client = authenticatedClient();
  const account = await findSpotAccount(client);
  const order: SpotV1OrderPlaceReq = {
    ...orderTemplate,
    'account-id': account.id,
    'client-order-id': client.generateNewOrderID(),
  };

  // Keep this identifier to find the order if the next request times out.
  console.log('Client order ID:', order['client-order-id']);
  try {
    const placed = await client.submitOrder(order);
    console.log('Live order ID:', placed.data);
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
