import { createServer } from 'node:http';
import {
  appendFile,
  mkdir,
  readFile,
  rename,
  writeFile as saveFile,
} from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import {
  RestClient,
  type UpdateLeverageRequest,
  type UserFill,
} from '@siebly/hyperliquid-api';

const usage = [
  'Usage: node hyperliquid-positions-api.mts <command> [address] [options]',
  'Commands: positions, account, history, orders, watch, serve, leverage',
  'Options: --dex NAME --include-subaccounts --coin COIN --side long|short',
  '         --alert-percent N --days N --format table|json|csv --out DIRECTORY',
  '         --interval SECONDS --seconds SECONDS --port PORT --testnet',
  '         --leverage N --margin cross|isolated --send',
].join('\n');

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    dex: { type: 'string' },
    'include-subaccounts': { type: 'boolean', default: false },
    coin: { type: 'string' },
    side: { type: 'string' },
    'alert-percent': { type: 'string', default: '10' },
    days: { type: 'string', default: '7' },
    format: { type: 'string', default: 'table' },
    out: { type: 'string' },
    interval: { type: 'string', default: '15' },
    seconds: { type: 'string', default: '120' },
    port: { type: 'string', default: '8787' },
    testnet: { type: 'boolean', default: false },
    leverage: { type: 'string' },
    margin: { type: 'string', default: 'cross' },
    send: { type: 'boolean', default: false },
    help: { type: 'boolean', default: false },
  },
});

type Row = Record<string, string | number | boolean | null>;
const DAY = 86_400_000;
const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);
const iso = (time: number) => new Date(time).toISOString();

function positive(input: string, name: string, max: number, whole = true) {
  const value = Number(input);
  if (
    input.trim() === '' ||
    !Number.isFinite(value) ||
    value <= 0 ||
    value > max ||
    (whole && !Number.isInteger(value))
  ) {
    throw new Error(
      name +
        ' must be ' +
        (whole ? 'an integer' : 'a number') +
        ' from above 0 up to ' +
        max +
        '.',
    );
  }
  return value;
}

function csv(rows: Row[], columns: string[]): string {
  const cell = (value: Row[string] | undefined) => {
    if (value === null || value === undefined) return '';
    let text = String(value);
    if (typeof value === 'string' && /^[=+@\t\r]/.test(text)) text = "'" + text;
    return '"' + text.replaceAll('"', '""') + '"';
  };
  return (
    [
      columns.map(cell).join(','),
      ...rows.map((row) =>
        columns.map((column) => cell(row[column])).join(','),
      ),
    ].join('\n') + '\n'
  );
}

async function atomicWrite(path: string, content: string) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary =
    dirname(path) + '/.' + basename(path) + '.' + process.pid + '.tmp';
  await saveFile(temporary, content, { mode: 0o600 });
  await rename(temporary, path);
}

async function mapLimited<T, R>(
  items: T[],
  limit: number,
  work: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next++;
      results[index] = await work(items[index]!);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker),
  );
  return results;
}

async function main() {
  if (values.help) {
    console.log(usage);
    return;
  }
  const command = positionals[0] ?? 'positions';
  if (
    ![
      'positions',
      'account',
      'history',
      'orders',
      'watch',
      'serve',
      'leverage',
    ].includes(command) ||
    positionals.length > 2
  ) {
    throw new Error(usage);
  }
  const input = positionals[1] ?? process.env.HYPERLIQUID_ACCOUNT_ADDRESS;
  if (!input || !/^0x[0-9a-fA-F]{40}$/.test(input)) {
    throw new Error(
      'Pass a public account address or set HYPERLIQUID_ACCOUNT_ADDRESS.\n' +
        usage,
    );
  }
  const format = values.format!;
  if (!['table', 'json', 'csv'].includes(format)) {
    throw new Error('--format must be table, json or csv.');
  }
  if (values.side && !['long', 'short'].includes(values.side)) {
    throw new Error('--side must be long or short.');
  }
  if (values.send && command !== 'leverage') {
    throw new Error('--send is only valid with the leverage command.');
  }

  const testnet = values.testnet;
  const client = new RestClient({ testnet }, { timeout: 15_000 });
  const role = await client.getUserRole({ user: input });
  if (role.role === 'missing') {
    throw new Error('No Hyperliquid account was found at this address.');
  }
  const user = role.role === 'agent' ? role.data.user : input;
  const alertPercent = positive(
    values['alert-percent']!,
    '--alert-percent',
    100,
    false,
  );
  const warnings: string[] = [];

  async function optional<T>(
    label: string,
    request: Promise<T>,
  ): Promise<T | null> {
    try {
      return await request;
    } catch (error) {
      warnings.push(label + ': ' + message(error));
      return null;
    }
  }

  async function output(
    data: unknown,
    sections: Array<{ name: string; rows: Row[]; columns: string[] }>,
  ) {
    if (format === 'json') {
      console.log(JSON.stringify(data, null, 2));
    } else if (format === 'csv') {
      if (sections.length !== 1 && !values.out) {
        throw new Error('Use --out to export several CSV sections together.');
      }
      if (sections[0]) {
        console.log(csv(sections[0].rows, sections[0].columns).trimEnd());
      }
    } else {
      for (const section of sections) {
        console.log('\n' + section.name);
        if (section.rows.length) console.table(section.rows);
        else console.log('No records.');
      }
    }
    if (values.out) {
      const dir = values.out;
      await atomicWrite(
        join(dir, command + '.json'),
        JSON.stringify(data, null, 2) + '\n',
      );
      for (const section of sections) {
        await atomicWrite(
          join(dir, section.name + '.csv'),
          csv(section.rows, section.columns),
        );
      }
      console.error('Saved account report to ' + dir);
    }
    if (format !== 'json') {
      for (const warning of warnings) console.error('Warning: ' + warning);
    }
  }

  if (command === 'leverage') {
    if (!values.coin || !values.leverage) {
      throw new Error('Set --coin and --leverage.');
    }
    if (!['cross', 'isolated'].includes(values.margin!)) {
      throw new Error('--margin must be cross or isolated.');
    }
    const leverage = positive(values.leverage, '--leverage', 1000);
    const asset = await client.resolveAsset(values.coin);
    if (asset.kind !== 'perp' && asset.kind !== 'hip3') {
      throw new Error(values.coin + ' is not a perpetual market.');
    }
    const dex = asset.kind === 'hip3' ? asset.canonicalName.split(':')[0]! : '';
    const metadata = await client.getPerpMetadata(dex ? { dex } : {});
    const market = metadata.universe.find(
      (m) => m.name === asset.canonicalName,
    );
    if (!market || market.isDelisted)
      throw new Error('Market is not available.');
    if (leverage > market.maxLeverage) {
      throw new Error(
        'Maximum leverage for ' +
          market.name +
          ' is ' +
          market.maxLeverage +
          '.',
      );
    }
    if (
      values.margin === 'cross' &&
      (market.marginMode === 'noCross' ||
        market.marginMode === 'strictIsolated' ||
        market.onlyIsolated)
    ) {
      throw new Error(market.name + ' only supports isolated margin.');
    }
    const current = await client.getActiveAssetData({
      user,
      coin: asset.canonicalName,
    });
    const request: UpdateLeverageRequest = {
      asset: asset.canonicalName,
      isCross: values.margin === 'cross',
      leverage,
    };
    if (!values.send) {
      console.log(
        JSON.stringify(
          {
            dryRun: true,
            user,
            coin: asset.canonicalName,
            current: current.leverage,
            requested: request,
            markPrice: current.markPx,
          },
          null,
          2,
        ),
      );
      return;
    }
    const privateKey = process.env.HYPERLIQUID_API_WALLET_KEY;
    if (!privateKey) throw new Error('Set HYPERLIQUID_API_WALLET_KEY.');
    if (role.role === 'vault' || role.role === 'subAccount') {
      throw new Error('This example changes leverage only for a main account.');
    }
    const signer = new RestClient(
      { testnet, accountAddress: user, privateKey },
      { timeout: 15_000 },
    );
    if (
      (await signer.getAccountAddress()).toLowerCase() !== user.toLowerCase()
    ) {
      throw new Error(
        'The signing wallet does not belong to the requested account.',
      );
    }
    const result = await signer.updateLeverage(request);
    if (result.status !== 'ok') {
      throw new Error('Leverage change failed: ' + JSON.stringify(result));
    }
    const updated = await client.getActiveAssetData({
      user,
      coin: asset.canonicalName,
    });
    console.log(
      JSON.stringify(
        { coin: asset.canonicalName, leverage: updated.leverage },
        null,
        2,
      ),
    );
    return;
  }

  const [dexList, spotMetadata] = await Promise.all([
    client.getPerpDexs(),
    client.getSpotMetadata(),
  ]);
  let dexes = dexList.flatMap((dex, index) =>
    dex ? [dex.name] : index === 0 ? [''] : [],
  );
  dexes = [...new Set(dexes)];
  if (values.dex) {
    const selected = values.dex === 'main' ? '' : values.dex;
    if (!dexes.includes(selected)) {
      throw new Error(
        'Unknown DEX. Available: ' + dexes.map((d) => d || 'main').join(', '),
      );
    }
    dexes = [selected];
  }

  async function accounts() {
    const list = [{ name: 'selected account', address: user }];
    if (values['include-subaccounts']) {
      const subs = await client.getSubAccounts({ user });
      for (const sub of subs ?? []) {
        list.push({ name: sub.name, address: sub.subAccountUser });
      }
    }
    return list;
  }

  function matchesCoin(coin: string) {
    return !values.coin || coin.toLowerCase() === values.coin.toLowerCase();
  }

  async function readPositions() {
    warnings.length = 0;
    const owners = await accounts();
    const markets = await mapLimited(dexes, 3, async (dex) => {
      const data = await optional(
        'Market data for ' + (dex || 'main'),
        client.getPerpAssetContexts(dex ? { dex } : {}),
      );
      return { dex, data };
    });
    const jobs = owners.flatMap((owner) =>
      markets.map((market) => ({ owner, market })),
    );
    const states = await mapLimited(jobs, 3, async ({ owner, market }) => {
      const dex = market.dex;
      const params = dex
        ? { user: owner.address, dex }
        : { user: owner.address };
      const [state, orders] = await Promise.all([
        optional(
          'Positions for ' + owner.name + ' on ' + (dex || 'main'),
          client.getPerpAccountSummary(params),
        ),
        optional(
          'Orders for ' + owner.name + ' on ' + (dex || 'main'),
          client.getFrontendOpenOrders(params),
        ),
      ]);
      return { owner, market, state, orders };
    });

    const positions: Row[] = [];
    const margins: Row[] = [];
    const orders: Row[] = [];
    const exposure = new Map<
      string,
      {
        collateral: string;
        longValue: number;
        shortValue: number;
        unrealisedPnl: number;
      }
    >();

    for (const { owner, market, state, orders: open } of states) {
      const dexName = market.dex || 'main';
      const token = market.data
        ? spotMetadata.tokens.find(
            (t) => t.index === market.data![0].collateralToken,
          )
        : undefined;
      const collateral = token?.name ?? 'unknown';
      if (state) {
        margins.push({
          account: owner.name,
          dex: dexName,
          collateral,
          accountValue: Number(state.marginSummary.accountValue),
          marginUsed: Number(state.marginSummary.totalMarginUsed),
          crossMaintenanceMargin: Number(state.crossMaintenanceMarginUsed),
          withdrawable: Number(state.withdrawable),
          updatedAt: iso(state.time),
        });
        for (const { position } of state.assetPositions) {
          const size = Number(position.szi);
          if (size === 0) continue;
          const side = size > 0 ? 'long' : 'short';
          if (!matchesCoin(position.coin)) continue;
          if (values.side && values.side !== side) continue;
          const [meta, contexts] = market.data ?? [null, null];
          const index =
            meta?.universe.findIndex((m) => m.name === position.coin) ?? -1;
          const mark = index >= 0 ? Number(contexts![index]?.markPx) : null;
          const liquidation = nullableNumber(position.liquidationPx);
          const distance =
            mark !== null &&
            Number.isFinite(mark) &&
            mark > 0 &&
            liquidation !== null
              ? (Math.abs(mark - liquidation) / mark) * 100
              : null;
          const protective = (open ?? []).filter(
            (order) =>
              order.coin === position.coin &&
              order.isTrigger &&
              (order.isPositionTpsl || order.reduceOnly),
          );
          positions.push({
            account: owner.name,
            address: owner.address,
            dex: dexName,
            coin: position.coin,
            side,
            size: Math.abs(size),
            collateral,
            entryPrice: nullableNumber(position.entryPx),
            markPrice: mark !== null && Number.isFinite(mark) ? mark : null,
            value: Number(position.positionValue),
            marginMode: position.leverage.type,
            leverage: position.leverage.value,
            marginUsed: Number(position.marginUsed),
            liquidationPrice: liquidation,
            liquidationDistancePercent:
              distance === null ? null : Number(distance.toFixed(2)),
            nearLiquidation: distance !== null && distance <= alertPercent,
            unrealisedPnl: Number(position.unrealizedPnl),
            returnOnEquityPercent: Number(
              (Number(position.returnOnEquity) * 100).toFixed(2),
            ),
            fundingSinceOpen: Number(position.cumFunding.sinceOpen),
            triggerOrders: open === null ? null : protective.length,
          });
          const group = exposure.get(collateral) ?? {
            collateral,
            longValue: 0,
            shortValue: 0,
            unrealisedPnl: 0,
          };
          if (side === 'long')
            group.longValue += Math.abs(Number(position.positionValue));
          else group.shortValue += Math.abs(Number(position.positionValue));
          group.unrealisedPnl += Number(position.unrealizedPnl);
          exposure.set(collateral, group);
        }
      }
      for (const order of open ?? []) {
        if (!matchesCoin(order.coin)) continue;
        orders.push({
          account: owner.name,
          dex: dexName,
          coin: order.coin,
          orderId: order.oid,
          side: order.side === 'B' ? 'buy' : 'sell',
          type: order.orderType,
          price: Number(order.limitPx),
          remainingSize: Number(order.sz),
          reduceOnly: order.reduceOnly,
          positionTpSl: order.isPositionTpsl,
          triggerPrice: order.isTrigger ? Number(order.triggerPx) : null,
        });
      }
    }
    positions.sort((a, b) => Number(b.value) - Number(a.value));
    return {
      network: testnet ? 'testnet' : 'mainnet',
      user,
      retrievedAt: new Date().toISOString(),
      complete: warnings.length === 0,
      positions,
      exposure: [...exposure.values()],
      margins,
      orders,
      warnings: [...warnings],
    };
  }

  const positionColumns = [
    'account',
    'dex',
    'coin',
    'side',
    'size',
    'entryPrice',
    'markPrice',
    'value',
    'collateral',
    'marginMode',
    'leverage',
    'liquidationPrice',
    'liquidationDistancePercent',
    'unrealisedPnl',
  ];
  const orderColumns = [
    'account',
    'dex',
    'coin',
    'side',
    'type',
    'price',
    'remainingSize',
    'reduceOnly',
    'positionTpSl',
    'triggerPrice',
    'orderId',
  ];
  type Snapshot = Awaited<ReturnType<typeof readPositions>>;

  function compact(rows: Row[], columns: string[]): Row[] {
    if (format !== 'table') return rows;
    return rows.map((row) =>
      Object.fromEntries(
        columns.map((column) => [column, row[column] ?? null]),
      ),
    );
  }

  if (command === 'positions') {
    const snapshot = await readPositions();
    if (format === 'csv') {
      await output(snapshot, [
        {
          name: 'positions',
          rows: snapshot.positions,
          columns: [
            ...positionColumns,
            'address',
            'marginUsed',
            'nearLiquidation',
            'returnOnEquityPercent',
            'fundingSinceOpen',
            'triggerOrders',
          ],
        },
      ]);
    } else {
      await output(snapshot, [
        {
          name: 'positions',
          rows: compact(snapshot.positions, positionColumns),
          columns: positionColumns,
        },
        {
          name: 'exposure',
          rows: snapshot.exposure,
          columns: ['collateral', 'longValue', 'shortValue', 'unrealisedPnl'],
        },
        ...snapshot.warnings
          .map((warning) => ({
            name: 'warning',
            rows: [{ warning }],
            columns: ['warning'],
          }))
          .slice(0, 0),
      ]);
      console.error('Complete snapshot: ' + snapshot.complete);
    }
    for (const p of snapshot.positions) {
      if (p.nearLiquidation) {
        console.error(
          'Alert: ' +
            p.coin +
            ' (' +
            p.side +
            ', ' +
            p.account +
            ') is ' +
            p.liquidationDistancePercent +
            '% from its liquidation price.',
        );
      }
    }
    if (!snapshot.complete) process.exitCode = 1;
    return;
  }

  if (command === 'account') {
    const snapshot = await readPositions();
    const [mode, spot, subs, vaults, staking, portfolio] = await Promise.all([
      client.getUserAbstraction({ user }),
      optional('Spot balances', client.getSpotBalances({ user })),
      optional('Subaccounts', client.getSubAccounts({ user })),
      optional('Vault holdings', client.getUserVaultDeposits({ user })),
      optional('Staking', client.getStakingSummary({ user })),
      optional('Portfolio history', client.getPortfolio({ user })),
    ]);
    const spotRows: Row[] = (spot?.balances ?? [])
      .filter((b) => Number(b.total) !== 0)
      .map((b) => ({
        coin: b.coin,
        total: Number(b.total),
        hold: Number(b.hold),
        available: Number(b.total) - Number(b.hold),
      }));
    const performance: Row[] = (portfolio ?? []).map(([period, data]) => ({
      period,
      latestAccountValue: data.accountValueHistory.at(-1)
        ? Number(data.accountValueHistory.at(-1)![1])
        : null,
      pnl: data.pnlHistory.at(-1) ? Number(data.pnlHistory.at(-1)![1]) : null,
      volume: Number(data.vlm),
    }));
    const subaccounts: Row[] = (subs ?? []).map((sub) => ({
      name: sub.name,
      address: sub.subAccountUser,
      defaultDexAccountValue: Number(
        sub.clearinghouseState.marginSummary.accountValue,
      ),
      defaultDexPositions: sub.clearinghouseState.assetPositions.length,
    }));
    const account = {
      role: role.role === 'agent' ? 'agent' : role.role,
      mode,
      sharedSpotBalance:
        mode === 'unifiedAccount' || mode === 'portfolioMargin',
    };
    const data = {
      ...snapshot,
      account,
      spotBalances: spot ? spotRows : null,
      subaccounts: subaccounts,
      vaults,
      staking,
      performance,
      portfolio,
      complete: warnings.length === 0,
      warnings: [...warnings],
    };
    const marginColumns = [
      'account',
      'dex',
      'collateral',
      'accountValue',
      'marginUsed',
      'crossMaintenanceMargin',
      'withdrawable',
    ];
    const spotColumns = ['coin', 'total', 'hold', 'available'];
    const performanceColumns = [
      'period',
      'latestAccountValue',
      'pnl',
      'volume',
    ];
    if (format === 'table') console.log(JSON.stringify(account, null, 2));
    await output(data, [
      {
        name: 'margins',
        rows: snapshot.margins
          .filter(
            (m) =>
              format !== 'table' ||
              m.accountValue !== 0 ||
              m.marginUsed !== 0 ||
              m.dex === 'main',
          )
          .map((m) =>
            Object.fromEntries(marginColumns.map((c) => [c, m[c] ?? null])),
          ),
        columns: marginColumns,
      },
      { name: 'spot-balances', rows: spotRows, columns: spotColumns },
      { name: 'performance', rows: performance, columns: performanceColumns },
      {
        name: 'subaccounts',
        rows: subaccounts,
        columns: [
          'name',
          'address',
          'defaultDexAccountValue',
          'defaultDexPositions',
        ],
      },
      {
        name: 'vaults',
        rows: (vaults ?? []).map((v) => ({
          vaultAddress: v.vaultAddress,
          equity: Number(v.equity),
          lockedUntil: iso(v.lockedUntilTimestamp),
        })),
        columns: ['vaultAddress', 'equity', 'lockedUntil'],
      },
      {
        name: 'staking',
        rows: staking ? [{ ...staking }] : [],
        columns: [
          'delegated',
          'undelegated',
          'totalPendingWithdrawal',
          'nPendingWithdrawals',
        ],
      },
    ]);
    if (!data.complete) process.exitCode = 1;
    return;
  }

  if (command === 'history') {
    const days = positive(values.days!, '--days', 3650);
    const endTime = Date.now();
    const startTime = endTime - days * DAY;

    async function history<T extends { time: number }>(
      label: string,
      pageSize: number,
      read: (range: {
        user: string;
        startTime: number;
        endTime: number;
      }) => Promise<T[]>,
      key: (row: T) => string,
    ) {
      const rows = new Map<string, T>();
      let cursor = startTime;
      let complete = false;
      try {
        for (let page = 0; page < 20; page++) {
          const batch = await read({ user, startTime: cursor, endTime });
          for (const row of batch) {
            if (row.time >= startTime && row.time <= endTime) {
              rows.set(key(row), row);
            }
          }
          if (batch.length < pageSize) {
            complete = true;
            break;
          }
          const latest = Math.max(...batch.map((row) => row.time));
          if (latest <= cursor) {
            warnings.push(label + ': too many records share one timestamp.');
            break;
          }
          cursor = latest;
        }
      } catch (error) {
        warnings.push(label + ': ' + message(error));
      }
      if (!complete && !warnings.some((w) => w.startsWith(label + ':'))) {
        warnings.push(label + ': pagination limit reached.');
      }
      return {
        rows: [...rows.values()].sort((a, b) => a.time - b.time),
        complete,
      };
    }

    const [fills, funding, ledger] = await Promise.all([
      history<UserFill>(
        'Fills',
        2000,
        (range) => client.getUserFillsByTime(range),
        (f) => f.coin + ':' + f.time + ':' + f.tid + ':' + f.oid,
      ),
      history(
        'Funding',
        500,
        (range) => client.getUserFundingHistory(range),
        (f) => f.time + ':' + f.delta.coin + ':' + f.hash,
      ),
      history(
        'Ledger',
        500,
        (range) => client.getUserNonFundingLedgerUpdates(range),
        (l) => l.hash + ':' + l.time + ':' + JSON.stringify(l.delta),
      ),
    ]);

    const selectedFills = fills.rows.filter((f) => matchesCoin(f.coin));
    const selectedFunding = funding.rows.filter((f) =>
      matchesCoin(f.delta.coin),
    );
    const fillRows: Row[] = selectedFills.map((f) => ({
      time: iso(f.time),
      coin: f.coin,
      action: f.dir,
      price: Number(f.px),
      size: Number(f.sz),
      previousPosition: Number(f.startPosition),
      closedPnl: Number(f.closedPnl),
      tradeId: f.tid,
      hash: f.hash,
    }));
    const fundingRows: Row[] = selectedFunding.map((f) => ({
      time: iso(f.time),
      coin: f.delta.coin,
      size: Number(f.delta.szi),
      fundingRate: Number(f.delta.fundingRate),
      payment: Number(f.delta.usdc),
    }));
    const ledgerRows: Row[] = ledger.rows
      .filter(
        (l) =>
          !values.coin ||
          (l.delta.type === 'liquidation' &&
            l.delta.liquidatedPositions.some((p) => matchesCoin(p.coin))),
      )
      .map((l) => ({
        time: iso(l.time),
        type: l.delta.type,
        details: JSON.stringify(l.delta),
        hash: l.hash,
      }));

    type Summary = {
      coin: string;
      fills: number;
      bought: number;
      sold: number;
      averageBuyPrice: number | null;
      averageSellPrice: number | null;
      closedPnl: number;
      fundingPayments: number;
    };
    const summaries = new Map<string, Summary>();
    const costs = new Map<string, { buy: number; sell: number }>();
    function summary(coin: string): Summary {
      let row = summaries.get(coin);
      if (!row) {
        row = {
          coin,
          fills: 0,
          bought: 0,
          sold: 0,
          averageBuyPrice: null,
          averageSellPrice: null,
          closedPnl: 0,
          fundingPayments: 0,
        };
        summaries.set(coin, row);
        costs.set(coin, { buy: 0, sell: 0 });
      }
      return row;
    }
    const daily = new Map<
      string,
      {
        date: string;
        fills: number;
        closedPnl: number;
        fundingPayments: number;
      }
    >();
    function day(time: number) {
      const date = iso(time).slice(0, 10);
      let row = daily.get(date);
      if (!row) {
        row = { date, fills: 0, closedPnl: 0, fundingPayments: 0 };
        daily.set(date, row);
      }
      return row;
    }
    for (const f of selectedFills) {
      const row = summary(f.coin);
      const cost = costs.get(f.coin)!;
      const size = Number(f.sz);
      const value = size * Number(f.px);
      row.fills++;
      if (f.side === 'B') {
        row.bought += size;
        cost.buy += value;
      } else {
        row.sold += size;
        cost.sell += value;
      }
      row.closedPnl += Number(f.closedPnl);
      const d = day(f.time);
      d.fills++;
      d.closedPnl += Number(f.closedPnl);
    }
    for (const f of selectedFunding) {
      summary(f.delta.coin).fundingPayments += Number(f.delta.usdc);
      day(f.time).fundingPayments += Number(f.delta.usdc);
    }
    for (const row of summaries.values()) {
      const cost = costs.get(row.coin)!;
      if (row.bought) row.averageBuyPrice = cost.buy / row.bought;
      if (row.sold) row.averageSellPrice = cost.sell / row.sold;
    }
    const byCoin: Row[] = [...summaries.values()].map((row) => ({ ...row }));
    const byDay: Row[] = [...daily.values()]
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((row) => ({ ...row }));
    const data = {
      network: testnet ? 'testnet' : 'mainnet',
      user,
      startTime: iso(startTime),
      endTime: iso(endTime),
      complete: fills.complete && funding.complete && ledger.complete,
      byCoin,
      byDay,
      fills: fillRows,
      funding: fundingRows,
      ledger: ledgerRows,
      warnings: [...warnings],
    };
    await output(data, [
      {
        name: 'history-by-coin',
        rows: byCoin,
        columns: [
          'coin',
          'fills',
          'bought',
          'sold',
          'averageBuyPrice',
          'averageSellPrice',
          'closedPnl',
          'fundingPayments',
        ],
      },
      {
        name: 'history-by-day',
        rows: byDay,
        columns: ['date', 'fills', 'closedPnl', 'fundingPayments'],
      },
      {
        name: 'fills',
        rows: format === 'table' ? fillRows.slice(-20) : fillRows,
        columns: [
          'time',
          'coin',
          'action',
          'price',
          'size',
          'previousPosition',
          'closedPnl',
          'tradeId',
          'hash',
        ],
      },
      {
        name: 'funding',
        rows: format === 'table' ? fundingRows.slice(-20) : fundingRows,
        columns: ['time', 'coin', 'size', 'fundingRate', 'payment'],
      },
      {
        name: 'ledger',
        rows: format === 'table' ? ledgerRows.slice(-20) : ledgerRows,
        columns: ['time', 'type', 'details', 'hash'],
      },
    ]);
    // Table output above is abbreviated on screen; save the full history when exporting.
    if (values.out && format === 'table') {
      await atomicWrite(
        join(values.out, 'fills.csv'),
        csv(fillRows, [
          'time',
          'coin',
          'action',
          'price',
          'size',
          'previousPosition',
          'closedPnl',
          'tradeId',
          'hash',
        ]),
      );
      await atomicWrite(
        join(values.out, 'funding.csv'),
        csv(fundingRows, ['time', 'coin', 'size', 'fundingRate', 'payment']),
      );
      await atomicWrite(
        join(values.out, 'ledger.csv'),
        csv(ledgerRows, ['time', 'type', 'details', 'hash']),
      );
    }
    if (!data.complete) process.exitCode = 1;
    return;
  }

  if (command === 'orders') {
    const snapshot = await readPositions();
    const historical = await client.getOrderHistory({ user });
    const past: Row[] = historical
      .filter((entry) => matchesCoin(entry.order.coin))
      .filter((entry) => {
        if (!values.dex) return true;
        const dex = entry.order.coin.includes(':')
          ? entry.order.coin.split(':')[0]
          : '';
        return values.dex === 'main' ? dex === '' : dex === values.dex;
      })
      .map((entry) => ({
        time: iso(entry.statusTimestamp),
        coin: entry.order.coin,
        status: entry.status,
        side: entry.order.side === 'B' ? 'buy' : 'sell',
        type: entry.order.orderType,
        price: Number(entry.order.limitPx),
        originalSize: Number(entry.order.origSz),
        remainingSize: Number(entry.order.sz),
        orderId: entry.order.oid,
      }));
    await output(
      {
        user,
        complete: snapshot.complete,
        openOrders: snapshot.orders,
        orderHistory: past,
        warnings: snapshot.warnings,
      },
      [
        { name: 'open-orders', rows: snapshot.orders, columns: orderColumns },
        {
          name: 'order-history',
          rows: format === 'table' && !values.out ? past.slice(0, 30) : past,
          columns: [
            'time',
            'coin',
            'status',
            'side',
            'type',
            'price',
            'originalSize',
            'remainingSize',
            'orderId',
          ],
        },
      ],
    );
    if (!snapshot.complete) process.exitCode = 1;
    return;
  }

  let previous: Snapshot | null = null;
  const baseline = values.out ? join(values.out, 'watch-baseline.json') : null;
  const baselineKey = JSON.stringify({
    user: user.toLowerCase(),
    testnet,
    dex: values.dex ?? null,
    coin: values.coin ?? null,
    side: values.side ?? null,
    subaccounts: values['include-subaccounts'],
  });
  if (baseline && command === 'watch') {
    try {
      const saved: { key: string; snapshot: Snapshot } = JSON.parse(
        await readFile(baseline, 'utf8'),
      );
      if (saved.key !== baselineKey) {
        throw new Error(
          'The saved baseline belongs to a different query. Choose another --out directory.',
        );
      }
      previous = saved.snapshot;
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !('code' in error) ||
        error.code !== 'ENOENT'
      ) {
        throw error;
      }
    }
  }

  function changes(before: Snapshot, after: Snapshot): Row[] {
    const key = (p: Row) =>
      String(p.address) + ':' + String(p.dex) + ':' + String(p.coin);
    const old = new Map(before.positions.map((p) => [key(p), p]));
    const current = new Map(after.positions.map((p) => [key(p), p]));
    const result: Row[] = [];
    for (const [id, p] of current) {
      const prior = old.get(id);
      let change: string | null = null;
      if (!prior) change = 'opened';
      else if (prior.side !== p.side) change = 'reversed';
      else if (Number(p.size) > Number(prior.size)) change = 'increased';
      else if (Number(p.size) < Number(prior.size)) change = 'reduced';
      if (change) {
        result.push({
          time: after.retrievedAt,
          account: p.account!,
          dex: p.dex!,
          coin: p.coin!,
          change,
          previousSize: prior ? Number(prior.size) : 0,
          size: p.size!,
        });
      }
      if (p.nearLiquidation && !prior?.nearLiquidation) {
        result.push({
          time: after.retrievedAt,
          account: p.account!,
          dex: p.dex!,
          coin: p.coin!,
          change: 'near liquidation',
          previousSize: prior ? Number(prior.size) : 0,
          size: p.size!,
        });
      }
    }
    for (const [id, p] of old) {
      if (!current.has(id)) {
        result.push({
          time: after.retrievedAt,
          account: p.account!,
          dex: p.dex!,
          coin: p.coin!,
          change: 'closed',
          previousSize: Number(p.size),
          size: 0,
        });
      }
    }
    return result;
  }

  const interval = positive(values.interval!, '--interval', 3600) * 1000;
  if (interval < 5000)
    throw new Error('--interval must be at least 5 seconds.');

  if (command === 'watch') {
    const end =
      Date.now() + positive(values.seconds!, '--seconds', 86400) * 1000;
    const controller = new AbortController();
    const stop = () => controller.abort();
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);

    try {
      while (!controller.signal.aborted && Date.now() < end) {
        try {
          const snapshot = await readPositions();
          if (!snapshot.complete) {
            console.error(
              'Skipped incomplete snapshot:',
              snapshot.warnings.join('; '),
            );
          } else {
            const diff = previous ? changes(previous, snapshot) : [];
            if (format === 'json') {
              console.log(
                JSON.stringify({
                  initial: previous === null,
                  snapshot,
                  changes: diff,
                }),
              );
            } else if (previous === null) {
              console.log(
                'Initial snapshot: ' +
                  snapshot.positions.length +
                  ' open positions.',
              );
              for (const p of snapshot.positions.filter(
                (p) => p.nearLiquidation,
              )) {
                console.error(
                  'Alert: ' +
                    p.coin +
                    ' is ' +
                    p.liquidationDistancePercent +
                    '% from liquidation.',
                );
              }
            } else if (diff.length) {
              if (format === 'csv') {
                process.stdout.write(
                  csv(diff, [
                    'time',
                    'account',
                    'dex',
                    'coin',
                    'change',
                    'previousSize',
                    'size',
                  ]),
                );
              } else console.table(diff);
            } else {
              console.log(snapshot.retrievedAt + ' No position changes.');
            }
            if (baseline && values.out) {
              await atomicWrite(
                baseline,
                JSON.stringify({ key: baselineKey, snapshot }, null, 2),
              );
              if (diff.length) {
                await appendFile(
                  join(values.out, 'position-changes.jsonl'),
                  diff.map((d) => JSON.stringify(d)).join('\n') + '\n',
                  { mode: 0o600 },
                );
              }
            }
            previous = snapshot;
          }
        } catch (error) {
          console.error('Refresh failed:', message(error));
        }
        const remaining = end - Date.now();
        if (remaining <= 0 || controller.signal.aborted) break;
        await sleep(Math.min(interval, remaining), undefined, {
          signal: controller.signal,
        }).catch((error: unknown) => {
          if (!controller.signal.aborted) throw error;
        });
      }
    } finally {
      process.removeListener('SIGINT', stop);
      process.removeListener('SIGTERM', stop);
    }
    return;
  }

  const port = positive(values.port!, '--port', 65535);
  let cached: Snapshot | null = null;
  let fetchedAt = 0;
  let pending: Promise<Snapshot> | null = null;

  async function getSnapshot(): Promise<Snapshot> {
    if (cached && Date.now() - fetchedAt < interval) return cached;
    if (!pending) {
      pending = (async () => {
        try {
          const snapshot = await readPositions();
          if (snapshot.complete || !cached) cached = snapshot;
          fetchedAt = Date.now();
          return snapshot;
        } finally {
          pending = null;
        }
      })();
    }
    return pending;
  }

  const escape = (value: unknown) =>
    String(value ?? '').replace(/[&<>"']/g, (c) => {
      const entities: Record<string, string> = {
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      };
      return entities[c] ?? c;
    });

  function table(rows: Row[], columns: string[]) {
    return (
      '<table><thead><tr>' +
      columns.map((c) => '<th>' + escape(c) + '</th>').join('') +
      '</tr></thead><tbody>' +
      rows
        .map(
          (row) =>
            '<tr' +
            (row.nearLiquidation ? ' class="alert"' : '') +
            '>' +
            columns.map((c) => '<td>' + escape(row[c]) + '</td>').join('') +
            '</tr>',
        )
        .join('') +
      '</tbody></table>'
    );
  }

  const server = createServer(async (request, response) => {
    try {
      const host = request.headers.host;
      if (host !== '127.0.0.1:' + port && host !== 'localhost:' + port) {
        response.writeHead(403).end('Forbidden');
        return;
      }
      if (request.method !== 'GET') {
        response.writeHead(405, { Allow: 'GET' }).end('Method not allowed');
        return;
      }
      const path = new URL(request.url ?? '/', 'http://localhost').pathname;
      if (!['/', '/api/positions', '/positions.csv'].includes(path)) {
        response.writeHead(404).end('Not found');
        return;
      }
      const snapshot = await getSnapshot();
      const headers = {
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy':
          "default-src 'none'; style-src 'unsafe-inline'",
      };
      if (path === '/api/positions') {
        response
          .writeHead(snapshot.complete ? 200 : 503, {
            ...headers,
            'Content-Type': 'application/json; charset=utf-8',
          })
          .end(JSON.stringify(snapshot));
      } else if (path === '/positions.csv') {
        if (!snapshot.complete) {
          response.writeHead(503, headers).end('Account data is incomplete.');
          return;
        }
        response
          .writeHead(200, {
            ...headers,
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition':
              'attachment; filename="hyperliquid-positions.csv"',
          })
          .end(csv(snapshot.positions, positionColumns));
      } else {
        response
          .writeHead(200, {
            ...headers,
            'Content-Type': 'text/html; charset=utf-8',
            Refresh: '15',
          })
          .end(
            '<!doctype html><html lang="en-GB"><head><meta charset="utf-8">' +
              '<meta name="viewport" content="width=device-width,initial-scale=1">' +
              '<meta http-equiv="refresh" content="' +
              interval / 1000 +
              '">' +
              '<title>Hyperliquid positions</title><style>' +
              'body{font-family:system-ui;margin:2rem}table{border-collapse:collapse;width:100%;display:block;overflow:auto}' +
              'th,td{border:1px solid #ddd;padding:.4rem;text-align:left}.alert{background:#ffe5dc}' +
              '</style></head><body><h1>Hyperliquid positions</h1><p>' +
              escape(user) +
              ' | ' +
              escape(snapshot.network) +
              ' | ' +
              escape(snapshot.retrievedAt) +
              '</p>' +
              (snapshot.complete
                ? ''
                : '<p class="alert">Incomplete data: ' +
                  escape(snapshot.warnings.join('; ')) +
                  '</p>') +
              '<p><a href="/api/positions">JSON</a> | <a href="/positions.csv">CSV</a></p>' +
              table(snapshot.positions, positionColumns) +
              '<h2>Open orders</h2>' +
              table(snapshot.orders, orderColumns) +
              '</body></html>',
          );
      }
    } catch (error) {
      if (!response.headersSent) {
        response.writeHead(502, {
          'Content-Type': 'text/plain; charset=utf-8',
        });
      }
      response.end('Unable to read account data: ' + message(error));
    }
  });
  server.listen(port, '127.0.0.1', () => {
    console.log('Dashboard: http://127.0.0.1:' + port);
  });
}

function nullableNumber(value: string | null): number | null {
  if (value === null) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

main().catch((error: unknown) => {
  console.error(message(error));
  process.exitCode = 1;
});
