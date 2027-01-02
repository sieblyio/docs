// @ts-check
import { writeFile } from 'node:fs/promises';
import { RestClient } from '@siebly/hyperliquid-api';

async function main() {
  const input = process.argv[2] ?? process.env.HYPERLIQUID_ACCOUNT_ADDRESS;
  if (!input || !/^0x[0-9a-fA-F]{40}$/.test(input)) {
    throw new Error(
      'Pass a public account address: 0x followed by 40 hex digits.',
    );
  }
  const testnet = process.env.HYPERLIQUID_TESTNET === 'true';
  const client = new RestClient({ testnet }, { timeout: 10_000 });

  const role = await client.getUserRole({ user: input });
  if (role.role === 'missing') {
    throw new Error('No Hyperliquid account was found at this address.');
  }
  // An API wallet does not hold the balance. Read its master account instead.
  const user = role.role === 'agent' ? role.data.user : input;

  const balances = await client.getBalances({ user });
  const history = await client.getOrderHistory({ user });
  const fills = await client.getUserFills({ user, aggregateByTime: true });
  const openOrders = await client.getFrontendOpenOrders({ user });
  const funding = await client.getUserFundingHistory({
    user,
    startTime: Date.now() - 24 * 60 * 60 * 1000,
  });

  const latestOrders = new Map();
  for (const row of [...history].sort(
    (a, b) => b.statusTimestamp - a.statusTimestamp,
  )) {
    if (!latestOrders.has(row.order.oid)) {
      latestOrders.set(row.order.oid, {
        orderId: row.order.oid,
        coin: row.order.coin,
        side: row.order.side === 'B' ? 'buy' : 'sell',
        type: row.order.orderType,
        price: row.order.limitPx,
        remainingSize: row.order.sz,
        status: row.status,
        updatedAt: new Date(row.statusTimestamp).toISOString(),
      });
    }
  }

  const report = {
    network: testnet ? 'Testnet' : 'Mainnet',
    user,
    role: role.role,
    generatedAt: new Date().toISOString(),
    accountValue: balances.perp.marginSummary.accountValue,
    positions: balances.perp.assetPositions.map(({ position }) => ({
      coin: position.coin,
      size: position.szi,
      entryPrice: position.entryPx,
      unrealisedPnl: position.unrealizedPnl,
      liquidationPrice: position.liquidationPx,
    })),
    spotBalances: balances.spot.balances
      .filter((balance) => Number(balance.total) !== 0)
      .map(({ coin, total, hold }) => ({ coin, total, hold })),
    openOrders: openOrders.map((order) => ({
      orderId: order.oid,
      coin: order.coin,
      side: order.side === 'B' ? 'buy' : 'sell',
      type: order.orderType,
      price: order.limitPx,
      remainingSize: order.sz,
      triggerCondition: order.isTrigger ? order.triggerCondition : null,
    })),
    recentOrders: [...latestOrders.values()].slice(0, 20),
    recentFills: fills.slice(0, 20).map((fill) => ({
      time: new Date(fill.time).toISOString(),
      coin: fill.coin,
      action: fill.dir,
      price: fill.px,
      size: fill.sz,
      closedPnl: fill.closedPnl,
    })),
    fundingLast24h: funding.map((entry) => ({
      time: new Date(entry.time).toISOString(),
      ...entry.delta,
    })),
  };

  const json = JSON.stringify(report, null, 2) + '\n';
  const output = process.argv[3];
  if (output) {
    await writeFile(output, json, { mode: 0o600 });
    console.log('Saved ' + output);
  } else {
    process.stdout.write(json);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
