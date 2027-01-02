import { writeFile, rename } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import {
  DefaultLogger,
  RestClient,
  WebsocketClient,
  type OpenOrder,
  type PerpAccountSummaryResponse,
  type SpotBalancesResponse,
  type UserFill,
  type WebsocketSubscription,
} from '@siebly/hyperliquid-api';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    seconds: { type: 'string', default: '60' },
    output: { type: 'string', default: 'hyperliquid-account.json' },
    testnet: { type: 'boolean', default: false },
  },
});

interface FundingPayment {
  coin: string;
  fundingRate: string;
  time: number;
  usdc: string;
}

async function main() {
  const input = positionals[0] ?? process.env.HYPERLIQUID_ACCOUNT_ADDRESS;
  if (!input || !/^0x[0-9a-fA-F]{40}$/.test(input)) {
    throw new Error(
      'Pass a public account address: 0x followed by 40 hex digits.',
    );
  }
  const seconds = Number(values.seconds);
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 86400) {
    throw new Error('--seconds must be an integer from 1 to 86400.');
  }
  const output = values.output!;
  const testnet = values.testnet || process.env.HYPERLIQUID_TESTNET === 'true';
  const rest = new RestClient({ testnet }, { timeout: 10_000 });
  const role = await rest.getUserRole({ user: input });
  if (role.role === 'missing')
    throw new Error('No Hyperliquid account was found at this address.');
  const user = role.role === 'agent' ? role.data.user : input;

  const ws = new WebsocketClient({ testnet }, { ...DefaultLogger, info() {} });
  const perps = new Map<string, PerpAccountSummaryResponse>();
  let spot: SpotBalancesResponse | null = null;
  const orders = new Map<number, OpenOrder>();
  const orderUpdates: {
    orderId: number;
    coin: string;
    status: string;
    time: number;
  }[] = [];
  const fills = new Map<string, UserFill>();
  const funding = new Map<string, FundingPayment>();
  const liquidations: {
    liquidationValue: string;
    accountValue: string;
    receivedAt: string;
  }[] = [];
  let stopped = false;
  let stale = true;
  let reconnects = 0;
  let fillsComplete = true;
  let positionVersion = 0;
  let orderVersion = 0;
  let spotVersion = 0;
  const seenChannels = new Set<string>();
  let version = 0;

  function addFill(fill: UserFill) {
    const key = fill.coin + ':' + fill.time + ':' + fill.tid;
    if (fills.has(key)) return false;
    fills.set(key, fill);
    return true;
  }

  function snapshot() {
    const recentFills = [...fills.values()]
      .sort((a, b) => b.time - a.time)
      .slice(0, 200);
    return {
      network: testnet ? 'testnet' : 'mainnet',
      user,
      savedAt: new Date().toISOString(),
      stale,
      reconnects,
      fillsComplete,
      perpetualDexs: [...perps].map(([dex, state]) => ({
        dex: dex || 'main',
        accountValue: state.marginSummary.accountValue,
        marginUsed: state.marginSummary.totalMarginUsed,
        positions: state.assetPositions.map(({ position }) => ({
          coin: position.coin,
          size: position.szi,
          entryPrice: position.entryPx,
          value: position.positionValue,
          unrealisedPnl: position.unrealizedPnl,
          liquidationPrice: position.liquidationPx,
        })),
      })),
      spotBalances:
        spot?.balances
          .filter((balance) => Number(balance.total) !== 0)
          .map(({ coin, total, hold }) => ({ coin, total, hold })) ?? [],
      openOrders: [...orders.values()].map((order) => ({
        orderId: order.oid,
        coin: order.coin,
        side: order.side === 'B' ? 'buy' : 'sell',
        price: order.limitPx,
        remainingSize: order.sz,
      })),
      recentOrderUpdates: orderUpdates,
      recentFills: recentFills.map((fill) => ({
        time: new Date(fill.time).toISOString(),
        tradeId: fill.tid,
        orderId: fill.oid,
        coin: fill.coin,
        action: fill.dir,
        price: fill.px,
        size: fill.sz,
        closedPnl: fill.closedPnl,
      })),
      recentFunding: [...funding.values()]
        .sort((a, b) => b.time - a.time)
        .slice(0, 200),
      liquidations,
    };
  }

  let writes = Promise.resolve();
  let dirty = true;
  function save() {
    const data = JSON.stringify(snapshot(), null, 2) + '\n';
    writes = writes
      .catch(() => {})
      .then(async () => {
        await writeFile(output + '.tmp', data, { mode: 0o600 });
        await rename(output + '.tmp', output);
      });
    return writes;
  }

  const startTime = Date.now() - 24 * 60 * 60 * 1000;

  async function recover() {
    const before = version;
    const beforePositions = positionVersion;
    const beforeOrders = orderVersion;
    const beforeSpot = spotVersion;
    const [account, balances, openOrders] = await Promise.all([
      rest.getPerpAccountSummary({ user }),
      rest.getSpotBalances({ user }),
      rest.getOpenOrders({ user }),
    ]);
    if (positionVersion === beforePositions) perps.set('', account);
    if (spotVersion === beforeSpot) spot = balances;
    if (orderVersion === beforeOrders) {
      orders.clear();
      for (const order of openOrders) orders.set(order.oid, order);
    }

    let cursor = startTime;
    const endTime = Date.now();
    let added = 0;
    let complete = false;
    for (let page = 0; page < 5; page++) {
      const batch = await rest.getUserFillsByTime({
        user,
        startTime: cursor,
        endTime,
        aggregateByTime: false,
      });
      let fresh = 0;
      for (const fill of batch) {
        if (addFill(fill)) {
          added++;
          fresh++;
        }
      }
      if (batch.length < 2000) {
        complete = true;
        break;
      }
      const latest = Math.max(...batch.map((fill) => fill.time));
      if (latest <= cursor && fresh === 0) break;
      // Repeat the boundary timestamp so fills sharing it are not skipped.
      if (latest <= cursor) {
        cursor++;
      } else {
        cursor = latest;
      }
    }
    fillsComplete = complete;
    dirty = true;
    console.log(
      'Reconciled account with REST. New fills:',
      added,
      'Stream updates during reconciliation:',
      version - before,
    );
  }

  ws.on('message', (event) => {
    if (stopped) return;
    version++;
    dirty = true;
    seenChannels.add(event.channel);
    switch (event.channel) {
      case 'allDexsClearinghouseState': {
        positionVersion++;
        perps.clear();
        for (const [dex, state] of event.data.clearinghouseStates) {
          perps.set(dex, state);
        }
        break;
      }
      case 'spotState':
        spotVersion++;
        spot = event.data.spotState;
        break;
      case 'openOrders':
        orderVersion++;
        orders.clear();
        for (const order of event.data.orders) orders.set(order.oid, order);
        break;
      case 'orderUpdates':
        for (const update of event.data) {
          orderUpdates.push({
            orderId: update.order.oid,
            coin: update.order.coin,
            status: update.status,
            time: update.statusTimestamp,
          });
          if (orderUpdates.length > 100) orderUpdates.shift();
        }
        break;
      case 'userFills': {
        let added = 0;
        for (const fill of event.data.fills) if (addFill(fill)) added++;
        console.log(
          event.data.isSnapshot ? 'Fills snapshot:' : 'New fills:',
          event.data.fills.length,
          'not previously stored:',
          added,
        );
        break;
      }
      case 'userFundings':
        for (const payment of event.data.fundings) {
          funding.set(payment.coin + ':' + payment.time, {
            coin: payment.coin,
            fundingRate: payment.fundingRate,
            time: payment.time,
            usdc: payment.usdc,
          });
        }
        break;
      case 'user':
        if ('liquidation' in event.data) {
          liquidations.push({
            liquidationValue: event.data.liquidation.liquidated_ntl_pos,
            accountValue: event.data.liquidation.liquidated_account_value,
            receivedAt: new Date().toISOString(),
          });
        }
        break;
    }
    if (
      seenChannels.has('allDexsClearinghouseState') &&
      seenChannels.has('spotState') &&
      seenChannels.has('openOrders')
    ) {
      stale = false;
    }
  });

  let recovery = Promise.resolve();
  function reconcile() {
    recovery = recovery.then(recover).catch((error) => {
      fillsComplete = false;
      dirty = true;
      console.error('Account reconciliation failed:', error);
    });
    return recovery;
  }

  ws.on('reconnecting', () => {
    if (stopped) return;
    stale = true;
    seenChannels.clear();
    dirty = true;
    console.log('Account connection lost; waiting for fresh snapshots.');
  });
  ws.on('reconnected', () => {
    if (stopped) return;
    reconnects++;
    void reconcile();
  });
  ws.on('exception', (error) => console.error('WebSocket exception:', error));

  const topics: WebsocketSubscription[] = [
    { type: 'allDexsClearinghouseState', user },
    { type: 'spotState', user },
    { type: 'openOrders', user },
    { type: 'orderUpdates', user },
    { type: 'userFills', user, aggregateByTime: false },
    { type: 'userFundings', user },
    { type: 'userEvents', user },
  ];

  let finish!: () => void;
  const finished = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const stop = () => finish();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  const timer = setTimeout(stop, seconds * 1000);
  let saving = false;
  const flush = setInterval(() => {
    if (!dirty || saving || stopped) return;
    dirty = false;
    saving = true;
    save()
      .catch((error) => {
        console.error('Could not save account state:', error);
        process.exitCode = 1;
        stop();
      })
      .finally(() => {
        saving = false;
      });
  }, 2000);

  try {
    await ws.subscribe(topics);
    await reconcile();
    await finished;
  } finally {
    stopped = true;
    clearTimeout(timer);
    clearInterval(flush);
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
    ws.closeAll();
    await recovery;
  }
  // Mark the final file as a saved snapshot rather than a live connection.
  stale = true;
  await save();
  const result = snapshot();
  console.log({
    saved: output,
    perpetualDexs: result.perpetualDexs.length,
    positions: result.perpetualDexs.reduce(
      (n, dex) => n + dex.positions.length,
      0,
    ),
    spotBalances: result.spotBalances.length,
    openOrders: result.openOrders.length,
    fills: result.recentFills.length,
    fundingPayments: result.recentFunding.length,
    fillsComplete: result.fillsComplete,
    channels: [...seenChannels],
  });
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
