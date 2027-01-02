import { randomUUID } from 'node:crypto';
import {
  RestClient,
  type CancelledOrderResult,
  type OrderDetails,
  type OrderIdRequest,
  type OrderRequest,
  type OrderResult,
} from 'okx-api';

const instId = 'BTC-USDT';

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

function demoClient(): RestClient {
  return new RestClient({
    apiKey: requiredEnv('OKX_DEMO_API_KEY'),
    apiSecret: requiredEnv('OKX_DEMO_API_SECRET'),
    apiPass: requiredEnv('OKX_DEMO_API_PASSPHRASE'),
    demoTrading: true,
  });
}

function printResults(results: (OrderResult | CancelledOrderResult)[]) {
  if (results.length === 0) {
    throw new Error(
      'OKX returned no order result. Check the client order ID before retrying.',
    );
  }
  for (const result of results) {
    if (String(result.sCode) !== '0') {
      throw new Error(
        'OKX rejected the request: ' + result.sCode + ' ' + result.sMsg,
      );
    }
    console.log({
      clientOrderId: result.clOrdId,
      orderId: result.ordId,
      status: 'accepted',
    });
  }
}

async function main() {
  const action = process.argv[2] ?? 'dry-run';
  if (!['dry-run', 'place', 'status', 'cancel'].includes(action)) {
    throw new Error('Use dry-run, place, status or cancel.');
  }

  if (action === 'status' || action === 'cancel') {
    const request: OrderIdRequest = {
      instId,
      clOrdId: requiredEnv('OKX_CLIENT_ORDER_ID'),
    };
    if (action === 'cancel') {
      printResults(await demoClient().cancelOrder(request));
      return;
    }
    const orders: OrderDetails[] = await demoClient().getOrderDetails(request);
    console.table(
      orders.map((order) => ({
        clientOrderId: order.clOrdId,
        orderId: order.ordId,
        state: order.state,
        price: order.px,
        size: order.sz,
        filledSize: order.accFillSz,
      })),
    );
    return;
  }

  const order: OrderRequest = {
    instId,
    tdMode: 'cash',
    side: 'buy',
    ordType: 'post_only',
    px: decimalEnv('OKX_LIMIT_PRICE'),
    sz: decimalEnv('OKX_ORDER_SIZE'),
    clOrdId: randomUUID().replaceAll('-', ''),
  };

  if (action === 'dry-run') {
    console.log('Dry run. No order was sent.', order);
    return;
  }

  const client = demoClient();
  console.log('Demo client order ID:', order.clOrdId);
  printResults(await client.submitOrder(order));
}

main().catch((error: unknown) => {
  if (error instanceof Error) {
    console.error(error.message);
  } else if (typeof error === 'object' && error !== null) {
    console.error('OKX order request failed', {
      code: 'code' in error ? error.code : undefined,
      message: 'msg' in error ? error.msg : undefined,
      data:
        'data' in error && Array.isArray(error.data)
          ? error.data.map((item: unknown) =>
              typeof item === 'object' && item !== null
                ? {
                    code: 'sCode' in item ? item.sCode : undefined,
                    message: 'sMsg' in item ? item.sMsg : undefined,
                  }
                : undefined,
            )
          : undefined,
    });
  } else {
    console.error('OKX order request failed.');
  }
  console.error(
    'If you sent an order, check its client order ID before sending another.',
  );
  process.exitCode = 1;
});
