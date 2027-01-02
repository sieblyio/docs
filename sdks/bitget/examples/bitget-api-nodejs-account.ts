import {
  RestClientV3,
  type AccountAssetsV3,
  type UnfilledOrderV3,
} from 'bitget-api';

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error('Set ' + name + '.');
  return value;
}

async function main() {
  const client = new RestClientV3({
    apiKey: requiredEnv('BITGET_API_KEY'),
    apiSecret: requiredEnv('BITGET_API_SECRET'),
    apiPass: requiredEnv('BITGET_API_PASSPHRASE'),
  });

  const balances: AccountAssetsV3 = (await client.getBalances()).data;
  console.log('Unified account equity in USDT:', balances.usdtEquity);
  console.table(
    balances.assets
      .filter(
        (asset) =>
          Number(asset.balance) !== 0 ||
          Number(asset.available) !== 0 ||
          Number(asset.locked) !== 0 ||
          Number(asset.debt) !== 0,
      )
      .map((asset) => ({
        coin: asset.coin,
        balance: asset.balance,
        available: asset.available,
        locked: asset.locked,
        debt: asset.debt,
      })),
  );

  const open: UnfilledOrderV3[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 5; page++) {
    const response = await client.getUnfilledOrders({
      category: 'SPOT',
      symbol: 'BTCUSDT',
      limit: '100',
      ...(cursor ? { cursor } : {}),
    });
    const list = response.data.list ?? [];
    open.push(...list);
    const next = response.data.cursor;
    if (list.length < 100 || !next || next === cursor) break;
    cursor = next;
  }
  console.log('Open BTCUSDT Spot orders (up to five pages)');
  console.table(
    open.map((order) => ({
      orderId: order.orderId,
      side: order.side,
      price: order.price,
      quantity: order.qty,
      filledQuantity: order.cumExecQty,
      status: order.orderStatus,
    })),
  );
}

main().catch((error: unknown) => {
  // Raw error objects can contain credentials and request details.
  if (typeof error === 'object' && error !== null) {
    const body = 'body' in error ? error.body : undefined;
    console.error('Bitget request failed', {
      code: 'code' in error ? error.code : undefined,
      exchangeCode:
        typeof body === 'object' && body !== null && 'code' in body
          ? body.code
          : undefined,
      exchangeMessage:
        typeof body === 'object' && body !== null && 'msg' in body
          ? body.msg
          : error instanceof Error
            ? error.message
            : undefined,
    });
  } else {
    console.error('Bitget account request failed.');
  }
  process.exitCode = 1;
});
