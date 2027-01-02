import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  RestClient,
  type PerpAccountSummaryResponse,
  type PerpMeta,
  type SpotAssetContext,
  type SpotBalance,
  type SpotBalancesResponse,
  type SpotMeta,
  type UserAbstraction,
} from '@siebly/hyperliquid-api';

export type BalanceClient = Pick<
  RestClient,
  | 'getAllPerpMetadata'
  | 'getBalances'
  | 'getPerpAccountSummary'
  | 'getPerpDexs'
  | 'getSpotAssetContexts'
  | 'getSubAccountsWithAllDexStates'
  | 'getUserAbstraction'
>;

export type Network = 'mainnet' | 'testnet';

export interface BalanceOptions {
  users: string[];
  hip3Dexs: string[];
  subaccounts: boolean;
  network: Network;
}

export interface BalanceRow {
  user: string;
  parent: string | null;
  name: string;
  mode: UserAbstraction | 'unknown';
  section: 'spot' | 'perpetual';
  dex: string;
  asset: string;
  total: number;
  held: number | null;
  available: number;
  price: number | null;
  value: number | null;
  notional: number | null;
  positions: number | null;
}

export interface BalanceSnapshot {
  version: 1;
  network: Network;
  capturedAt: string;
  options: BalanceOptions;
  rows: BalanceRow[];
  warnings: string[];
}

export function numeric(value: string | number, field: string): number {
  const n =
    typeof value === 'number'
      ? value
      : value.trim() === ''
        ? NaN
        : Number(value);
  if (!Number.isFinite(n))
    throw new Error('Invalid numeric value for ' + field + '.');
  return n;
}

export function addresses(input: string): string[] {
  const result = [
    ...new Set(input.split(',').map((s) => s.trim().toLowerCase())),
  ];
  if (result.length > 10 || result.some((s) => !/^0x[0-9a-f]{40}$/.test(s))) {
    throw new Error(
      'Provide 1 to 10 public wallet addresses, each starting with 0x followed by 40 hexadecimal characters.',
    );
  }
  return result;
}

export function dexNames(input: string): string[] {
  const result = [...new Set(input.split(',').map((s) => s.trim()))];
  if (
    !result.length ||
    result.length > 10 ||
    result.some((s) => !/^(?:\*|[A-Za-z0-9_-]+)$/.test(s))
  ) {
    throw new Error('Provide up to 10 HIP-3 DEX names, or use --hip3 "*".');
  }
  if (result.includes('*') && result.length > 1) {
    throw new Error('Use --hip3 "*" on its own.');
  }
  return result;
}

export function priceMap(
  meta: SpotMeta,
  contexts: SpotAssetContext[],
): Map<number, number> {
  const byCoin = new Map(contexts.map((c) => [c.coin, c]));
  const usdc = meta.tokens.find((t) => t.name === 'USDC' && t.index === 0);
  const prices = new Map<number, number>();
  if (!usdc) return prices;
  prices.set(usdc.index, 1);
  for (const pair of meta.universe) {
    const [base, quote] = pair.tokens;
    if (quote !== usdc.index || prices.has(base)) continue;
    const context = byCoin.get(pair.name);
    if (!context) continue;
    const candidate = context.midPx ?? context.markPx;
    const price = Number(candidate);
    if (candidate.trim() !== '' && Number.isFinite(price) && price > 0) {
      prices.set(base, price);
    }
  }
  return prices;
}

interface Identity {
  user: string;
  parent: string | null;
  name: string;
  mode: UserAbstraction | 'unknown';
}

function spotRows(
  id: Identity,
  spot: SpotBalancesResponse,
  meta: SpotMeta,
  prices: Map<number, number>,
): BalanceRow[] {
  const tokens = new Map(meta.tokens.map((t) => [t.index, t]));
  return spot.balances.map((balance: SpotBalance) => {
    const total = numeric(balance.total, balance.coin + ' total');
    const held = numeric(balance.hold, balance.coin + ' hold');
    const token = tokens.get(balance.token);
    const price =
      token && token.name === balance.coin
        ? prices.get(balance.token) ?? null
        : null;
    return {
      ...id,
      section: 'spot',
      dex: '',
      asset: balance.coin,
      total,
      held,
      available: total - held,
      price,
      value: price === null ? null : total * price,
      notional: null,
      positions: null,
    };
  });
}

function perpetualRow(
  id: Identity,
  state: PerpAccountSummaryResponse,
  dexes: Map<string, PerpMeta>,
  requestedDex: string,
  meta: SpotMeta,
): BalanceRow {
  const token = dexes.get(requestedDex)?.collateralToken;
  const collateral =
    token !== undefined
      ? meta.tokens.find((t) => t.index === token)?.name ?? 'token:' + token
      : requestedDex === ''
        ? 'USDC'
        : 'unknown';
  return {
    ...id,
    section: 'perpetual',
    dex: requestedDex,
    asset: collateral,
    total: numeric(state.marginSummary.accountValue, 'accountValue'),
    held: numeric(state.marginSummary.totalMarginUsed, 'totalMarginUsed'),
    available: numeric(state.withdrawable, 'withdrawable'),
    price: null,
    value: null,
    notional: numeric(state.marginSummary.totalNtlPos, 'totalNtlPos'),
    positions: state.assetPositions.filter(
      (p) => numeric(p.position.szi, 'szi') !== 0,
    ).length,
  };
}

export function balanceSummary(rows: BalanceRow[]) {
  const spot = rows.filter((r) => r.section === 'spot');
  const users = [...new Set(rows.map((r) => r.user))];
  return users.map((user) => {
    const own = spot.filter((r) => r.user === user);
    return {
      user,
      pricedSpotValue: own.reduce((sum, r) => sum + (r.value ?? 0), 0),
      unpricedSpotAssets: own
        .filter((r) => r.value === null && r.total !== 0)
        .map((r) => r.asset),
    };
  });
}

export async function collectBalances(
  client: BalanceClient,
  options: BalanceOptions,
): Promise<BalanceSnapshot> {
  const users = addresses(options.users.join(','));
  const [[meta, contexts], dexList] = await Promise.all([
    client.getSpotAssetContexts(),
    client.getPerpDexs(),
  ]);
  const perpMeta = await client.getAllPerpMetadata();
  const dexes = new Map<string, PerpMeta>();
  dexList.forEach((dex, i) => {
    const m = perpMeta[i];
    if (m) dexes.set(i === 0 ? '' : dex?.name ?? '', m);
  });

  const allHip3 = dexList.flatMap((d, i) => (i > 0 && d ? [d.name] : []));
  const selected = options.hip3Dexs.includes('*') ? allHip3 : options.hip3Dexs;
  for (const name of selected) {
    if (!allHip3.includes(name))
      throw new Error('Unknown HIP-3 DEX: ' + name + '.');
  }

  const prices = priceMap(meta, contexts);
  const rows: BalanceRow[] = [];
  const warnings: string[] = [];
  const visited = new Set<string>();

  async function subaccountMode(
    user: string,
    mode: UserAbstraction | undefined,
  ): Promise<Identity['mode']> {
    if (mode !== undefined) return mode;
    return client.getUserAbstraction({ user });
  }

  for (const user of users) {
    if (visited.has(user)) continue;
    visited.add(user);
    const [balance, mode] = await Promise.all([
      client.getBalances({ user }),
      client.getUserAbstraction({ user }),
    ]);
    const id: Identity = { user, parent: null, name: 'Main account', mode };
    rows.push(...spotRows(id, balance.spot, meta, prices));
    rows.push(perpetualRow(id, balance.perp, dexes, '', meta));
    for (const dex of selected) {
      const state = await client.getPerpAccountSummary({ user, dex });
      rows.push(perpetualRow(id, state, dexes, dex, meta));
    }

    if (options.subaccounts) {
      const subs =
        (await client.getSubAccountsWithAllDexStates({ user })) ?? [];
      for (const sub of subs) {
        const address = sub.subAccountUser.toLowerCase();
        if (visited.has(address)) continue;
        visited.add(address);
        const subId: Identity = {
          user: address,
          parent: user,
          name: sub.name,
          mode: await subaccountMode(address, sub.abstraction),
        };
        rows.push(...spotRows(subId, sub.spotState, meta, prices));
        const states = new Map(sub.dexToClearinghouseState);
        for (const dex of ['', ...selected]) {
          const state =
            states.get(dex) ??
            (await client.getPerpAccountSummary({
              user: address,
              ...(dex ? { dex } : {}),
            }));
          rows.push(perpetualRow(subId, state, dexes, dex, meta));
        }
      }
    }
  }

  for (const row of rows) {
    if (row.section !== 'perpetual') continue;
    if (row.mode === 'unifiedAccount' || row.mode === 'portfolioMargin') {
      const warning =
        row.user +
        ': this account uses shared Spot collateral. Do not add its perpetual account values to its Spot balances.';
      if (!warnings.includes(warning)) warnings.push(warning);
    }
    if (row.asset === 'unknown') {
      warnings.push(
        row.user + ': collateral token is unknown for DEX ' + row.dex + '.',
      );
    }
  }

  return {
    version: 1,
    network: options.network,
    capturedAt: new Date().toISOString(),
    options: { ...options, users },
    rows,
    warnings,
  };
}

function rowKey(row: BalanceRow): string {
  return JSON.stringify([row.user, row.section, row.dex, row.asset]);
}

export interface BalanceChange {
  user: string;
  section: BalanceRow['section'];
  dex: string;
  asset: string;
  before: number | null;
  after: number | null;
  change: number;
}

export function compareSnapshots(
  before: BalanceSnapshot,
  after: BalanceSnapshot,
): BalanceChange[] {
  if (before.network !== after.network) {
    throw new Error('Cannot compare Mainnet and Testnet snapshots.');
  }
  const normalise = (o: BalanceOptions) =>
    JSON.stringify({
      users: [...o.users].sort(),
      hip3Dexs: [...o.hip3Dexs].sort(),
      subaccounts: o.subaccounts,
    });
  if (normalise(before.options) !== normalise(after.options)) {
    throw new Error('The snapshots use different wallet or market selections.');
  }
  const left = new Map(before.rows.map((r) => [rowKey(r), r]));
  const right = new Map(after.rows.map((r) => [rowKey(r), r]));
  const changes: BalanceChange[] = [];
  for (const key of new Set([...left.keys(), ...right.keys()])) {
    const a = left.get(key);
    const b = right.get(key);
    const row = (b ?? a)!;
    const change = (b?.total ?? 0) - (a?.total ?? 0);
    if (change !== 0) {
      changes.push({
        user: row.user,
        section: row.section,
        dex: row.dex,
        asset: row.asset,
        before: a?.total ?? null,
        after: b?.total ?? null,
        change,
      });
    }
  }
  return changes;
}

export function toCsv<T extends object>(
  rows: T[],
  columns: (keyof T & string)[],
): string {
  const cell = (value: unknown): string => {
    if (value === null || value === undefined) return '';
    let text = String(value);
    if (typeof value === 'string' && /^[\s]*[=+@-]/.test(text))
      text = "'" + text;
    return /[",\r\n]/.test(text)
      ? '"' + text.replaceAll('"', '""') + '"'
      : text;
  };
  return (
    [
      columns.join(','),
      ...rows.map((row) =>
        columns.map((column) => cell(row[column])).join(','),
      ),
    ].join('\n') + '\n'
  );
}

const balanceColumns: (keyof BalanceRow & string)[] = [
  'user',
  'parent',
  'name',
  'mode',
  'section',
  'dex',
  'asset',
  'total',
  'held',
  'available',
  'price',
  'value',
  'notional',
  'positions',
];

function integer(
  value: string,
  name: string,
  min: number,
  max: number,
): number {
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < min || n > max) {
    throw new Error(
      name + ' must be an integer from ' + min + ' to ' + max + '.',
    );
  }
  return n;
}

export async function loadSnapshot(file: string): Promise<BalanceSnapshot> {
  const data = JSON.parse(
    await readFile(file, 'utf8'),
  ) as Partial<BalanceSnapshot>;
  if (
    data?.version !== 1 ||
    (data.network !== 'mainnet' && data.network !== 'testnet') ||
    !data.options ||
    !Array.isArray(data.options.users) ||
    !Array.isArray(data.options.hip3Dexs) ||
    !Array.isArray(data.rows)
  ) {
    throw new Error(
      file +
        ' is not a saved balance snapshot. Create one with the snapshot command and --format json.',
    );
  }
  for (const row of data.rows) {
    if (
      !row ||
      typeof row.user !== 'string' ||
      typeof row.asset !== 'string' ||
      typeof row.dex !== 'string' ||
      (row.section !== 'spot' && row.section !== 'perpetual') ||
      typeof row.total !== 'number' ||
      !Number.isFinite(row.total)
    ) {
      throw new Error(file + ' contains an invalid balance row.');
    }
  }
  return data as BalanceSnapshot;
}

async function main(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      users: { type: 'string' },
      hip3: { type: 'string' },
      subaccounts: { type: 'boolean', default: false },
      testnet: { type: 'boolean', default: false },
      format: { type: 'string', default: 'table' },
      out: { type: 'string' },
      count: { type: 'string', default: '5' },
      every: { type: 'string', default: '60' },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help) {
    console.log(
      'Usage:\n' +
        '  node hyperliquid-account-balance-api.ts snapshot --users ADDRESS[,ADDRESS] [--hip3 "*"] [--subaccounts]\n' +
        '  node hyperliquid-account-balance-api.ts compare before.json after.json\n' +
        '  node hyperliquid-account-balance-api.ts monitor --users ADDRESS [--count 5] [--every 60] --out balances.ndjson\n' +
        'Options: --testnet, --format table|json|csv, --out FILE',
    );
    return;
  }
  const command = positionals[0];
  const format = values.format;
  if (format !== 'table' && format !== 'json' && format !== 'csv') {
    throw new Error('--format must be table, json or csv.');
  }

  async function output(
    data: unknown,
    csv: string,
    table: object[],
  ): Promise<void> {
    if (values.out) {
      const content =
        format === 'csv' ? csv : JSON.stringify(data, null, 2) + '\n';
      await writeFile(values.out, content, { flag: 'wx' });
      console.error('Saved ' + values.out);
    } else if (format === 'json') {
      process.stdout.write(JSON.stringify(data, null, 2) + '\n');
    } else if (format === 'csv') {
      process.stdout.write(csv);
    } else {
      console.table(table);
    }
  }

  if (command === 'compare') {
    if (positionals.length !== 3)
      throw new Error('compare needs two saved JSON snapshot files.');
    const [a, b] = await Promise.all([
      loadSnapshot(positionals[1]!),
      loadSnapshot(positionals[2]!),
    ]);
    const changes = compareSnapshots(a, b);
    await output(
      changes,
      toCsv(changes, [
        'user',
        'section',
        'dex',
        'asset',
        'before',
        'after',
        'change',
      ]),
      changes,
    );
    return;
  }

  if (
    (command !== 'snapshot' && command !== 'monitor') ||
    positionals.length !== 1
  ) {
    throw new Error(
      'Choose snapshot, compare or monitor. Run with --help for usage.',
    );
  }
  const input = values.users ?? process.env.HYPERLIQUID_ACCOUNT_ADDRESS;
  if (!input)
    throw new Error('Provide --users or set HYPERLIQUID_ACCOUNT_ADDRESS.');
  const options: BalanceOptions = {
    users: addresses(input),
    hip3Dexs: values.hip3 === undefined ? [] : dexNames(values.hip3),
    subaccounts: values.subaccounts,
    network: values.testnet ? 'testnet' : 'mainnet',
  };
  const client = new RestClient({ testnet: values.testnet });

  if (command === 'snapshot') {
    const snapshot = await collectBalances(client, options);
    for (const warning of snapshot.warnings) console.error(warning);
    await output(
      snapshot,
      toCsv(snapshot.rows, balanceColumns),
      snapshot.rows.map((r) => ({
        user: r.user,
        account: r.name,
        mode: r.mode,
        section: r.section,
        dex: r.dex || (r.section === 'perpetual' ? 'default' : ''),
        asset: r.asset,
        total: r.total,
        held: r.held,
        available: r.available,
        spotValueUSDC: r.value,
      })),
    );
    if (!values.out && format === 'table')
      console.table(balanceSummary(snapshot.rows));
    return;
  }

  const count = integer(values.count, '--count', 1, 1000);
  const every = integer(values.every, '--every', 5, 86400);
  if (!values.out)
    throw new Error(
      'monitor needs --out to create a new newline-delimited JSON file.',
    );
  await writeFile(values.out, '', { flag: 'wx' });
  let previous: BalanceSnapshot | undefined;
  for (let i = 0; i < count; i++) {
    if (i > 0) await sleep(every * 1000);
    const snapshot = await collectBalances(client, options);
    const changes = previous ? compareSnapshots(previous, snapshot) : [];
    await appendFile(values.out, JSON.stringify({ snapshot, changes }) + '\n');
    console.log(
      snapshot.capturedAt +
        ': ' +
        snapshot.rows.length +
        ' balance rows, ' +
        changes.length +
        ' changes from the previous reading.',
    );
    previous = snapshot;
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
