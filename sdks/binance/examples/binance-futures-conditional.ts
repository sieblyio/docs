import {
  roundToTickSize,
  USDMClient,
  type FuturesNewAlgoOrderParams,
} from 'binance';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error('Set ' + name);
  return value;
}

async function main() {
  const [command, clientArg] = process.argv.slice(2);
  const environment = process.env.BINANCE_FUTURES_ENV ?? 'demo';
  if (environment !== 'demo' && environment !== 'production') {
    throw new Error('BINANCE_FUTURES_ENV must be demo or production');
  }
  const client = new USDMClient(
    {
      api_key: required('BINANCE_API_KEY'),
      api_secret: required('BINANCE_API_SECRET'),
      demoTrading: environment === 'demo',
      testnet: false,
    },
    { timeout: 10_000 },
  );
  const symbol = (process.env.BINANCE_USDM_SYMBOL ?? 'BTCUSDT').toUpperCase();

  if (command === 'stop' || command === 'take-profit') {
    if (!clientArg || !/^[A-Za-z0-9_.:/-]{1,36}$/.test(clientArg)) {
      throw new Error(
        'Pass a unique client order ID of 1 to 36 allowed characters',
      );
    }
    const trigger = required('BINANCE_TRIGGER_PRICE');
    const [mode, positions, info, mark] = await Promise.all([
      client.getCurrentPositionMode(),
      client.getPositionsV3({ symbol }),
      client.getExchangeInfo(),
      client.getMarkPrice({ symbol }),
    ]);
    const requestedSide = process.env.BINANCE_POSITION_SIDE;
    if (
      requestedSide &&
      requestedSide !== 'BOTH' &&
      requestedSide !== 'LONG' &&
      requestedSide !== 'SHORT'
    ) {
      throw new Error('BINANCE_POSITION_SIDE must be BOTH, LONG or SHORT');
    }
    const matching = positions.filter(
      (p) =>
        p.symbol === symbol &&
        Number(p.positionAmt) !== 0 &&
        (!requestedSide || p.positionSide === requestedSide),
    );
    if (matching.length !== 1) {
      throw new Error(
        'Expected one open position. In hedge mode, set BINANCE_POSITION_SIDE to LONG or SHORT.',
      );
    }
    const position = matching[0];
    const long = Number(position.positionAmt) > 0;

    const contract = info.symbols.find((s) => s.symbol === symbol);
    if (!contract || contract.status !== 'TRADING') {
      throw new Error(symbol + ' is not trading');
    }
    const filter = contract.filters.find(
      (f) => f.filterType === 'PRICE_FILTER',
    );
    if (!filter || filter.filterType !== 'PRICE_FILTER') {
      throw new Error('No price filter for ' + symbol);
    }
    if (
      !/^\d+(\.\d+)?$/.test(trigger) ||
      Number(trigger) <= 0 ||
      Math.abs(
        roundToTickSize(Number(trigger), String(filter.tickSize)) -
          Number(trigger),
      ) >
        Number(filter.tickSize) * 1e-6 ||
      Number(trigger) < Number(filter.minPrice) ||
      Number(trigger) > Number(filter.maxPrice)
    ) {
      throw new Error(
        'Trigger price must respect the current price filter: tick size ' +
          filter.tickSize,
      );
    }

    const price = Number(trigger);
    const current = Number(mark.markPrice);
    const below = command === 'stop' ? long : !long;
    if (below ? price >= current : price <= current) {
      throw new Error(
        'For this position, the trigger must be ' +
          (below ? 'below' : 'above') +
          ' the current mark price ' +
          mark.markPrice,
      );
    }

    const order: FuturesNewAlgoOrderParams = {
      algoType: 'CONDITIONAL',
      symbol,
      side: long ? 'SELL' : 'BUY',
      type: command === 'stop' ? 'STOP_MARKET' : 'TAKE_PROFIT_MARKET',
      triggerPrice: trigger,
      workingType: 'MARK_PRICE',
      closePosition: 'true',
      clientAlgoId: clientArg,
      positionSide: mode.dualSidePosition ? position.positionSide : 'BOTH',
    };
    console.log(JSON.stringify({ environment, order }, null, 2));
    // Preview only unless --execute is supplied.
    if (!process.argv.includes('--execute')) {
      console.log('Preview only. Add --execute to submit this order.');
      return;
    }
    const existing = await client.getOpenAlgoOrders({ symbol });
    if (
      existing.some(
        (o) =>
          o.side === order.side &&
          o.orderType === order.type &&
          o.positionSide === order.positionSide &&
          String(o.closePosition) === 'true',
      )
    ) {
      throw new Error('A matching conditional closing order already exists');
    }
    const result = await client.submitNewAlgoOrder(order);
    console.log({
      algoId: result.algoId,
      clientAlgoId: result.clientAlgoId,
      status: result.algoStatus,
    });
    return;
  }

  if (!clientArg) {
    throw new Error(
      'Usage: binance-futures-conditional.ts stop|take-profit|status|cancel <clientAlgoId> [--execute]',
    );
  }
  if (command === 'status') {
    const order = await client.getAlgoOrder({ clientAlgoId: clientArg });
    if (order.symbol !== symbol)
      throw new Error('Order belongs to ' + order.symbol);
    console.log({
      algoId: order.algoId,
      clientAlgoId: order.clientAlgoId,
      status: order.algoStatus,
      triggerPrice: order.triggerPrice,
      actualOrderId: order.actualOrderId,
      actualPrice: order.actualPrice,
    });
  } else if (command === 'cancel') {
    const order = await client.getAlgoOrder({ clientAlgoId: clientArg });
    if (order.symbol !== symbol)
      throw new Error('Order belongs to ' + order.symbol);
    if (!process.argv.includes('--execute')) {
      console.log('Preview only. Add --execute to cancel', {
        algoId: order.algoId,
        symbol: order.symbol,
        status: order.algoStatus,
      });
      return;
    }
    const cancelled = await client.cancelAlgoOrder({ clientAlgoId: clientArg });
    console.log(cancelled);
  } else {
    throw new Error('Unknown command ' + command);
  }
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    if (error && typeof error === 'object') {
      console.error(
        'Conditional order command failed:',
        'code' in error ? error.code : '',
        'message' in error ? error.message : 'Unknown error',
      );
    }
    console.error(
      'Do not resend an uncertain submission. Query status with the same client order ID.',
    );
    process.exit(1);
  },
);
