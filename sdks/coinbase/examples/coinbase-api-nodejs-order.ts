import {
  CBAdvancedTradeClient,
  type PreviewAdvTradeOrderRequest,
  type SubmitAdvTradeOrderRequest,
} from 'coinbase-api';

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
  const action = process.argv[2] ?? 'dry-run';
  if (!['dry-run', 'preview', 'place', 'cancel'].includes(action)) {
    throw new Error('Use dry-run, preview, place or cancel.');
  }

  if (action === 'cancel') {
    const client = new CBAdvancedTradeClient({
      apiKey: requiredEnv('COINBASE_API_KEY'),
      apiSecret: requiredEnv('COINBASE_API_SECRET'),
    });
    const response = await client.cancelOrders({
      order_ids: [requiredEnv('COINBASE_ORDER_ID')],
    });
    if (response.results.length === 0) {
      throw new Error('Coinbase returned no cancellation result.');
    }
    for (const result of response.results) {
      if (!result.success) {
        throw new Error('Cancellation failed: ' + result.failure_reason);
      }
      console.log('Cancellation acknowledged:', result.order_id);
    }
    return;
  }

  const previewRequest: PreviewAdvTradeOrderRequest = {
    product_id: 'BTC-USD',
    side: 'BUY',
    order_configuration: {
      limit_limit_gtc: {
        base_size: decimalEnv('COINBASE_ORDER_QTY'),
        limit_price: decimalEnv('COINBASE_LIMIT_PRICE'),
        post_only: true,
      },
    },
  };

  if (action === 'dry-run') {
    console.log('Dry run. No request was sent.', previewRequest);
    return;
  }

  const client = new CBAdvancedTradeClient({
    apiKey: requiredEnv('COINBASE_API_KEY'),
    apiSecret: requiredEnv('COINBASE_API_SECRET'),
  });
  const preview = await client.previewOrder(previewRequest);
  if (preview.errs.length > 0) {
    throw new Error('Preview rejected: ' + preview.errs.join(', '));
  }
  console.log('Preview', {
    baseSize: preview.base_size,
    quoteSize: preview.quote_size,
    orderTotal: preview.order_total,
    warnings: preview.warning,
  });

  if (action === 'preview') {
    console.log('Preview only. No order was submitted.');
    return;
  }

  const order: SubmitAdvTradeOrderRequest = {
    ...previewRequest,
    client_order_id: client.generateNewOrderId(),
    ...(preview.preview_id ? { preview_id: preview.preview_id } : {}),
  };
  console.log('Client order ID:', order.client_order_id);

  const response = await client.submitOrder(order);
  if (!response.success || !response.success_response) {
    throw new Error('Coinbase rejected the order.');
  }
  console.log('Live order ID:', response.success_response.order_id);
}

main().catch((error: unknown) => {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    console.error('Coinbase request failed with code:', error.code);
  } else {
    console.error(
      error instanceof Error ? error.message : 'Coinbase request failed.',
    );
  }
  if (process.argv[2] === 'place') {
    console.error(
      'Before sending another order, check your orders and private stream for the client order ID.',
    );
  }
  process.exitCode = 1;
});
