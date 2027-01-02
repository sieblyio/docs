import {
  CoinMClient,
  roundToStepSize,
  roundToTickSize,
  type NewFuturesOrderParams,
} from 'binance';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error('Set ' + name);
  return value;
}

async function main() {
  const [command, clientOrderId] = process.argv.slice(2);
  if (!clientOrderId || !['place', 'status', 'cancel'].includes(command)) {
    throw new Error(
      'Usage: binance-futures-coinm-order.ts place|status|cancel <clientOrderId> [--execute]',
    );
  }
  const environment = process.env.BINANCE_FUTURES_ENV ?? 'demo';
  if (environment !== 'demo' && environment !== 'production') {
    throw new Error('BINANCE_FUTURES_ENV must be demo or production');
  }
  const client = new CoinMClient(
    {
      api_key: required('BINANCE_API_KEY'),
      api_secret: required('BINANCE_API_SECRET'),
      demoTrading: environment === 'demo',
      testnet: false,
    },
    { timeout: 10_000 },
  );
  const symbol = 'BTCUSD_PERP';
  const execute = process.argv.includes('--execute');

  if (command === 'place') {
    // COIN-M quantity is the number of contracts.
    const quantity = Number(required('BINANCE_COINM_CONTRACTS'));
    const price = Number(required('BINANCE_COINM_PRICE'));
    const [info, mode] = await Promise.all([
      client.getExchangeInfo(),
      client.getCurrentPositionMode(),
    ]);
    if (mode.dualSidePosition) {
      throw new Error('This COIN-M example requires one-way position mode');
    }
    const contract = info.symbols.find((s) => s.symbol === symbol);
    if (!contract || contract.contractStatus !== 'TRADING') {
      throw new Error(symbol + ' is not trading');
    }
    for (const filter of contract.filters) {
      if (filter.filterType === 'LOT_SIZE') {
        const step = String(filter.stepSize);
        if (
          !Number.isFinite(quantity) ||
          quantity < Number(filter.minQty) ||
          quantity > Number(filter.maxQty) ||
          roundToStepSize(quantity, step) !== quantity
        ) {
          throw new Error(
            'Quantity does not match LOT_SIZE: ' + JSON.stringify(filter),
          );
        }
      }
      if (filter.filterType === 'PRICE_FILTER') {
        const tick = String(filter.tickSize);
        if (
          !Number.isFinite(price) ||
          price < Number(filter.minPrice) ||
          price > Number(filter.maxPrice) ||
          Math.abs(roundToTickSize(price, tick) - price) > Number(tick) * 1e-6
        ) {
          throw new Error(
            'Price does not match PRICE_FILTER: ' + JSON.stringify(filter),
          );
        }
      }
    }
    const order: NewFuturesOrderParams = {
      symbol,
      side: 'BUY',
      positionSide: 'BOTH',
      type: 'LIMIT',
      timeInForce: 'GTX',
      quantity,
      price,
      newClientOrderId: clientOrderId,
    };
    console.log({
      environment,
      order,
      sizePerContractUsd: contract.contractSize,
      approximateCoinAmount: (quantity * contract.contractSize) / price,
    });
    if (!execute) {
      console.log('Preview only. Add --execute to submit this order.');
      return;
    }
    const result = await client.submitNewOrder(order);
    console.log({
      orderId: result.orderId,
      clientOrderId: result.clientOrderId,
    });
    return;
  }

  const lookup = { symbol, origClientOrderId: clientOrderId };
  if (command === 'cancel' && execute) {
    const cancelled = await client.cancelOrder(lookup);
    console.log({
      orderId: cancelled.orderId,
      status: cancelled.status,
    });
    return;
  }
  const order = await client.getOrder(lookup);
  console.log({
    orderId: order.orderId,
    status: order.status,
    quantity: order.origQty,
    executedQuantity: order.executedQty,
  });
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    if (error && typeof error === 'object') {
      console.error(
        'COIN-M order command failed:',
        'code' in error ? error.code : '',
        'message' in error ? error.message : 'Unknown error',
      );
    }
    process.exit(1);
  },
);
