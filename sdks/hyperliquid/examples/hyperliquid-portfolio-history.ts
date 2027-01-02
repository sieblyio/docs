import { writeFile } from 'node:fs/promises';
import {
  RestClient,
  type PortfolioEntry,
  type UserFill,
} from '@siebly/hyperliquid-api';

async function main() {
  const user = process.env.HYPERLIQUID_ACCOUNT_ADDRESS;
  if (!user || !/^0x[0-9a-fA-F]{40}$/.test(user)) {
    throw new Error('Set HYPERLIQUID_ACCOUNT_ADDRESS to a 0x account address.');
  }
  const client = new RestClient({ accountAddress: user });
  const mode = await client.getUserAbstraction({ user });
  const balances = await client.getBalances({ user });
  const portfolio: PortfolioEntry[] = await client.getPortfolio({ user });
  const subAccounts = await client.getSubAccounts({ user });
  const vaults = await client.getUserVaultDeposits({ user });

  console.log('Account mode:', mode);
  if (mode === 'unifiedAccount' || mode === 'portfolioMargin') {
    console.log('The Spot balances below are the shared trading balance.');
  } else {
    console.log(
      'Default perpetual account value:',
      balances.perp.marginSummary.accountValue,
    );
  }
  console.table(
    balances.spot.balances.map((b) => ({
      coin: b.coin,
      total: b.total,
      hold: b.hold,
    })),
  );
  console.table(
    balances.perp.assetPositions.map(({ position }) => ({
      coin: position.coin,
      size: position.szi,
      entryPrice: position.entryPx,
      unrealisedPnl: position.unrealizedPnl,
    })),
  );

  const month = portfolio.find(([period]) => period === 'month')?.[1];
  if (month) {
    console.table(
      month.accountValueHistory.map(([time, accountValue], index) => ({
        time: new Date(time).toISOString(),
        accountValue,
        pnl:
          month.pnlHistory[index]?.[0] === time
            ? month.pnlHistory[index]![1]
            : '',
      })),
    );
  }
  console.log(
    'Subaccounts:',
    subAccounts?.map((a) => a.name).join(', ') || 'none',
  );
  console.table(vaults);

  const endTime = Date.now();
  const startTime = endTime - 30 * 24 * 60 * 60 * 1000;
  const fills = new Map<string, UserFill>();
  let cursor = startTime;
  let complete = false;
  for (let pageNumber = 0; pageNumber < 10; pageNumber++) {
    const page = await client.getUserFillsByTime({
      user,
      startTime: cursor,
      endTime,
    });
    for (const fill of page) {
      fills.set(fill.coin + ':' + fill.time + ':' + fill.tid, fill);
    }
    if (page.length < 2000) {
      complete = true;
      break;
    }
    const lastTime = Math.max(...page.map((fill) => fill.time));
    if (lastTime <= cursor) {
      throw new Error('Too many Hyperliquid fills share one timestamp.');
    }
    // Read the boundary timestamp again so fills at that time are retained.
    cursor = lastTime;
  }

  const history = [...fills.values()].sort((a, b) => a.time - b.time);
  if (!complete) {
    console.warn('Fill history is incomplete: pagination limit reached.');
    process.exitCode = 1;
  }

  const csv = [
    'time,coin,side,price,size,closedPnl,tradeId',
    ...history.map((fill) =>
      [
        new Date(fill.time).toISOString(),
        fill.coin,
        fill.side === 'B' ? 'buy' : 'sell',
        fill.px,
        fill.sz,
        fill.closedPnl,
        String(fill.tid),
      ]
        .map((value) => '"' + value.replaceAll('"', '""') + '"')
        .join(','),
    ),
  ];
  await writeFile('hyperliquid-fills.csv', csv.join('\n') + '\n', {
    mode: 0o600,
  });
  console.log('Saved', history.length, 'fills to hyperliquid-fills.csv');
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Request failed.');
  process.exitCode = 1;
});
