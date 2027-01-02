import {
  CoinMClient,
  USDMClient,
  type IncomeHistory,
  type SymbolConfig,
} from 'binance';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error('Set ' + name);
  return value;
}

async function main() {
  const [product = 'usdm', symbolArg] = process.argv.slice(2);
  if (product !== 'usdm' && product !== 'coinm') {
    throw new Error('Usage: binance-futures-account.ts [usdm|coinm] [symbol]');
  }
  const environment = process.env.BINANCE_FUTURES_ENV ?? 'demo';
  if (environment !== 'demo' && environment !== 'production') {
    throw new Error('BINANCE_FUTURES_ENV must be demo or production');
  }
  const options = {
    api_key: required('BINANCE_API_KEY'),
    api_secret: required('BINANCE_API_SECRET'),
    demoTrading: environment === 'demo',
    testnet: false,
  };
  const symbol = (
    symbolArg ?? (product === 'usdm' ? 'BTCUSDT' : 'BTCUSD_PERP')
  ).toUpperCase();
  const client =
    product === 'usdm'
      ? new USDMClient(options, { timeout: 10_000 })
      : new CoinMClient(options, { timeout: 10_000 });

  const now = await client.getServerTime();
  const day = 86_400_000;
  const income: IncomeHistory[] = [];
  // Funding settles a few times per day. Read seven daily windows sequentially.
  for (let start = now - 7 * day; start <= now; start += day) {
    const end = Math.min(start + day - 1, now);
    const batch = await client.getIncomeHistory({
      symbol,
      incomeType: 'FUNDING_FEE',
      startTime: start,
      endTime: end,
      limit: 1000,
    });
    if (batch.length >= 1000) {
      throw new Error(
        'Funding history window is full; use a smaller time window',
      );
    }
    income.push(...batch);
  }

  const fundingByAsset = new Map<string, number>();
  for (const entry of income) {
    fundingByAsset.set(
      entry.asset,
      (fundingByAsset.get(entry.asset) ?? 0) + Number(entry.income),
    );
  }
  const mode = await client.getCurrentPositionMode();
  const openOrders = await client.getAllOpenOrders({ symbol });
  const conditionalOrders = await client.getOpenAlgoOrders({ symbol });

  let balances;
  let positions;
  let fills;
  let configuration: SymbolConfig[] = [];
  if (client instanceof USDMClient) {
    const [b, pos, trades, config] = await Promise.all([
      client.getBalanceV3(),
      client.getPositionsV3({ symbol }),
      client.getAccountTrades({ symbol, limit: 20 }),
      client.getFuturesSymbolConfig({ symbol }),
    ]);
    balances = b
      .filter((x) => Number(x.balance) !== 0)
      .map((x) => ({
        asset: x.asset,
        balance: x.balance,
        available: x.availableBalance,
      }));
    positions = pos;
    fills = trades;
    configuration = config;
  } else {
    const [b, pos, trades] = await Promise.all([
      client.getBalance(),
      client.getPositions(),
      client.getAccountTrades({ symbol, limit: 20 }),
    ]);
    balances = b
      .filter((x) => Number(x.balance) !== 0)
      .map((x) => ({
        asset: x.asset,
        balance: x.balance,
        available: x.availableBalance,
      }));
    positions = pos.filter((x) => x.symbol === symbol);
    fills = trades;
  }

  console.log(
    JSON.stringify(
      {
        environment,
        product,
        symbol,
        positionMode: mode.dualSidePosition ? 'hedge' : 'one-way',
        balances,
        positions: positions
          .filter((x) => Number(x.positionAmt) !== 0)
          .map((x) => ({
            symbol: x.symbol,
            positionSide: x.positionSide,
            positionAmount: x.positionAmt,
            entryPrice: x.entryPrice,
            markPrice: x.markPrice,
            unrealisedProfit: x.unRealizedProfit,
            liquidationPrice: x.liquidationPrice,
          })),
        configuration,
        openOrders: openOrders.map((o) => ({
          orderId: o.orderId,
          clientOrderId: o.clientOrderId,
          side: o.side,
          type: o.type,
          price: o.price,
          quantity: o.origQty,
          executedQuantity: o.executedQty,
          status: o.status,
        })),
        openConditionalOrders: conditionalOrders.map((o) => ({
          algoId: o.algoId,
          clientAlgoId: o.clientAlgoId,
          side: o.side,
          type: o.orderType,
          triggerPrice: o.triggerPrice,
          status: o.algoStatus,
        })),
        recentFills: fills.map((f) => ({
          tradeId: f.id,
          orderId: f.orderId,
          time: new Date(f.time).toISOString(),
          side: f.side,
          price: f.price,
          quantity: f.qty,
          realisedProfit: f.realizedPnl,
        })),
        fundingPaymentsLastSevenDays: {
          totalsByAsset: Object.fromEntries(fundingByAsset),
          records: income.map((i) => ({
            time: new Date(i.time).toISOString(),
            asset: i.asset,
            amount: i.income,
            transactionId: i.tranId,
          })),
        },
      },
      null,
      2,
    ),
  );
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    if (error && typeof error === 'object') {
      console.error(
        'Account read failed:',
        'code' in error ? error.code : '',
        'message' in error ? error.message : 'Unknown error',
      );
    }
    process.exit(1);
  },
);
