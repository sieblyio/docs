import { readFile, rename, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import {
  MainClient,
  type APIPermissions,
  type AllCoinsInformationResponse,
  type DepositHistory,
  type WithdrawAddress,
  type WithdrawHistory,
} from 'binance';

const DAY = 86_400_000;
const PAGE_SIZE = 1000;
const WINDOW = 7 * DAY;
const SCALE = 18;

export type BinanceReader = Pick<
  MainClient,
  | 'getApiKeyPermissions'
  | 'getBalances'
  | 'getDepositAddress'
  | 'getDepositHistory'
  | 'getWithdrawHistory'
  | 'getWithdrawAddresses'
  | 'getWithdrawQuota'
>;

type Kind = 'deposit' | 'withdrawal';
type Status =
  | 'completed'
  | 'pending'
  | 'restricted'
  | 'failed'
  | 'cancelled'
  | 'unknown';

export interface Transfer {
  key: string;
  id: string;
  kind: Kind;
  time: number;
  coin: string;
  amount: string;
  network: string;
  address: string;
  tag: string | null;
  txId: string;
  status: Status;
  exchangeStatus: number;
  confirmations: string | null;
  paymentId: string | null;
}

export interface Archive {
  version: 1;
  transfers: Transfer[];
}

export function coinName(value: string): string {
  const coin = value.trim().toUpperCase();
  if (!/^[A-Z0-9]{1,20}$/.test(coin))
    throw new Error('Expected a coin such as BTC or USDT.');
  return coin;
}

export function checkPermissions(p: APIPermissions): void {
  if (!p.enableReading)
    throw new Error('The Binance API key does not allow reading.');
  const writes =
    p.enableWithdrawals ||
    p.enableInternalTransfer ||
    p.enableMargin ||
    p.enableFutures ||
    p.permitsUniversalTransfer ||
    p.enableVanillaOptions ||
    p.enableSpotAndMarginTrading ||
    p.enableFixApiTrade;
  if (writes || !p.ipRestrict) {
    throw new Error(
      'Use a read-only Binance API key with an IP whitelist. Trading, transfer and withdrawal permissions must be disabled.',
    );
  }
}

export function withdrawalTime(value: string): number {
  const text = value.trim();
  const normalised = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(text)
    ? text.replace(' ', 'T') + 'Z'
    : text;
  const time = Date.parse(normalised);
  if (!Number.isFinite(time))
    throw new Error('Invalid Binance withdrawal time: ' + value);
  return time;
}

export function depositStatus(value: number): Status {
  switch (value) {
    case 0:
    case 8:
      return 'pending';
    case 1:
      return 'completed';
    case 2:
    case 7:
      return 'failed';
    case 6:
      return 'restricted';
    default:
      return 'unknown';
  }
}

export function withdrawalStatus(value: number): Status {
  switch (value) {
    case 0:
    case 2:
    case 4:
    case 7:
      return 'pending';
    case 1:
      return 'cancelled';
    case 3:
    case 5:
      return 'failed';
    case 6:
      return 'completed';
    default:
      return 'unknown';
  }
}

export function fromDeposit(d: DepositHistory): Transfer {
  const id =
    d.id ||
    [d.txId, d.coin, d.network, d.address, d.insertTime, d.amount].join('|');
  return {
    key: 'deposit:' + id,
    id,
    kind: 'deposit',
    time: d.insertTime,
    coin: d.coin,
    amount: String(d.amount),
    network: d.network,
    address: d.address,
    tag: d.addressTag || null,
    txId: d.txId,
    status: depositStatus(Number(d.status)),
    exchangeStatus: Number(d.status),
    confirmations: d.confirmTimes || null,
    paymentId: null,
  };
}

export function fromWithdrawal(w: WithdrawHistory): Transfer {
  return {
    key: 'withdrawal:' + w.id,
    id: w.id,
    kind: 'withdrawal',
    time: withdrawalTime(w.applyTime),
    coin: w.coin,
    amount: String(w.amount),
    network: w.network,
    address: w.address,
    tag: null,
    txId: w.txId,
    status: withdrawalStatus(Number(w.status)),
    exchangeStatus: Number(w.status),
    confirmations: null,
    paymentId: w.withdrawOrderId || null,
  };
}

export async function downloadHistory(
  client: BinanceReader,
  query: { start: number; end: number; coin?: string; maxPages?: number },
): Promise<{ transfers: Transfer[]; warnings: string[] }> {
  const records = new Map<string, Transfer>();
  const warnings: string[] = [];
  const maxPages = query.maxPages ?? 20;
  for (let start = query.start; start <= query.end; start += WINDOW) {
    const end = Math.min(query.end, start + WINDOW - 1);
    for (const kind of ['deposit', 'withdrawal'] as const) {
      const seenPages = new Set<string>();
      for (let page = 0; page < maxPages; page++) {
        const params = {
          startTime: start,
          endTime: end,
          offset: page * PAGE_SIZE,
          limit: PAGE_SIZE,
          ...(query.coin ? { coin: query.coin } : {}),
        };
        const rows: Transfer[] =
          kind === 'deposit'
            ? (await client.getDepositHistory(params)).map(fromDeposit)
            : (await client.getWithdrawHistory(params)).map(fromWithdrawal);
        for (const row of rows) {
          if (row.time >= query.start && row.time <= query.end) {
            records.set(row.key, row);
          }
        }
        if (rows.length < PAGE_SIZE) break;
        const signature = JSON.stringify(rows.map((row) => row.key));
        if (seenPages.has(signature)) {
          warnings.push(
            'Repeated ' +
              kind +
              ' page starting ' +
              new Date(start).toISOString() +
              '.',
          );
          break;
        }
        seenPages.add(signature);
        if (page === maxPages - 1) {
          warnings.push(
            'Page limit reached for ' +
              kind +
              ' records starting ' +
              new Date(start).toISOString() +
              '.',
          );
        }
      }
    }
  }
  return {
    transfers: [...records.values()].sort(
      (a, b) => a.time - b.time || a.key.localeCompare(b.key),
    ),
    warnings,
  };
}

function decimal(value: string): bigint {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(value);
  if (!match) throw new Error('Invalid decimal amount: ' + value);
  const fraction = match[2] ?? '';
  if (fraction.length > SCALE)
    throw new Error('Amount has more than 18 decimal places: ' + value);
  return (
    BigInt(match[1] ?? '0') * 10n ** BigInt(SCALE) +
    BigInt(fraction.padEnd(SCALE, '0'))
  );
}

function formatDecimal(value: bigint): string {
  const negative = value < 0n;
  const absolute = negative ? -value : value;
  const base = 10n ** BigInt(SCALE);
  const fraction = (absolute % base)
    .toString()
    .padStart(SCALE, '0')
    .replace(/0+$/, '');
  return (
    (negative ? '-' : '') +
    (absolute / base).toString() +
    (fraction ? '.' + fraction : '')
  );
}

export function summarise(transfers: readonly Transfer[]) {
  const totals = new Map<
    string,
    {
      coin: string;
      network: string;
      deposits: bigint;
      withdrawals: bigint;
      pending: number;
      completed: number;
    }
  >();
  for (const t of transfers) {
    const key = JSON.stringify([t.coin, t.network]);
    let row = totals.get(key);
    if (!row) {
      row = {
        coin: t.coin,
        network: t.network,
        deposits: 0n,
        withdrawals: 0n,
        pending: 0,
        completed: 0,
      };
      totals.set(key, row);
    }
    if (
      t.status === 'pending' ||
      t.status === 'restricted' ||
      t.status === 'unknown'
    )
      row.pending++;
    if (t.status !== 'completed') continue;
    row.completed++;
    if (t.kind === 'deposit') row.deposits += decimal(t.amount);
    else row.withdrawals += decimal(t.amount);
  }
  return [...totals.values()]
    .sort(
      (a, b) =>
        a.coin.localeCompare(b.coin) || a.network.localeCompare(b.network),
    )
    .map((row) => ({
      coin: row.coin,
      network: row.network,
      completedDeposits: formatDecimal(row.deposits),
      completedWithdrawals: formatDecimal(row.withdrawals),
      netCompleted: formatDecimal(row.deposits - row.withdrawals),
      completedTransfers: row.completed,
      unresolvedTransfers: row.pending,
    }));
}

export function listNetworks(
  coins: readonly AllCoinsInformationResponse[],
  coin: string,
) {
  const found = coins.find((c) => c.coin === coin);
  if (!found) throw new Error('Binance returned no asset named ' + coin + '.');
  return found.networkList.map((n) => ({
    coin: found.coin,
    network: n.network,
    name: n.name,
    isDefault: n.isDefault,
    depositsEnabled: found.depositAllEnable && n.depositEnable,
    withdrawalsEnabled: found.withdrawAllEnable && n.withdrawEnable,
    busy: n.busy,
    minimumConfirmations: n.minConfirm,
    minimumWithdrawal: n.withdrawMin,
    maximumWithdrawal: n.withdrawMax,
    contractAddress: n.contractAddress || null,
    memoRequired: n.withdrawTag ?? null,
  }));
}

export async function depositAddress(
  client: BinanceReader,
  coin: string,
  network: string,
) {
  const networks = listNetworks(await client.getBalances(), coin);
  const selected = networks.find((n) => n.network === network);
  if (!selected)
    throw new Error('Unknown network ' + network + ' for ' + coin + '.');
  if (!selected.depositsEnabled)
    throw new Error(
      'Deposits are disabled for ' + coin + ' on ' + network + '.',
    );
  const address = await client.getDepositAddress({ coin, network });
  return {
    ...address,
    network,
    minimumConfirmations: selected.minimumConfirmations,
    memoRequired: selected.memoRequired,
  };
}

function sameAddress(a: string, b: string): boolean {
  if (/^0x[0-9a-fA-F]{40}$/.test(a) && /^0x[0-9a-fA-F]{40}$/.test(b)) {
    return a.toLowerCase() === b.toLowerCase();
  }
  return a === b;
}

export function reviewWithdrawals(
  transfers: readonly Transfer[],
  saved: readonly WithdrawAddress[],
) {
  return transfers
    .filter((t) => t.kind === 'withdrawal')
    .map((t) => {
      const match = saved.find(
        (s) =>
          s.coin === t.coin &&
          s.network === t.network &&
          sameAddress(s.address, t.address),
      );
      return {
        id: t.id,
        time: new Date(t.time).toISOString(),
        coin: t.coin,
        amount: t.amount,
        network: t.network,
        address: t.address,
        status: t.status,
        savedAddress: match?.name ?? null,
        matched: Boolean(match),
        whitelisted: match?.whiteStatus ?? false,
      };
    });
}

export interface StatusChange {
  key: string;
  change: 'new' | 'updated';
  previous: Status | null;
  current: Status;
}

export function mergeArchive(
  previous: Archive,
  incoming: readonly Transfer[],
): { archive: Archive; changes: StatusChange[] } {
  const records = new Map(previous.transfers.map((t) => [t.key, t]));
  const changes: StatusChange[] = [];
  for (const t of incoming) {
    const old = records.get(t.key);
    if (!old) {
      changes.push({
        key: t.key,
        change: 'new',
        previous: null,
        current: t.status,
      });
    } else if (JSON.stringify(old) !== JSON.stringify(t)) {
      changes.push({
        key: t.key,
        change: 'updated',
        previous: old.status,
        current: t.status,
      });
    }
    records.set(t.key, t);
  }
  return {
    archive: {
      version: 1,
      transfers: [...records.values()].sort(
        (a, b) => a.time - b.time || a.key.localeCompare(b.key),
      ),
    },
    changes,
  };
}

async function readArchive(file: string): Promise<Archive> {
  try {
    const data = JSON.parse(await readFile(file, 'utf8')) as Partial<Archive>;
    if (data.version !== 1 || !Array.isArray(data.transfers)) {
      throw new Error(file + ' is not a Binance transfer archive.');
    }
    return data as Archive;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return { version: 1, transfers: [] };
    throw error;
  }
}

async function saveArchive(file: string, archive: Archive): Promise<void> {
  const temporary = file + '.' + process.pid + '.tmp';
  await writeFile(temporary, JSON.stringify(archive, null, 2) + '\n', {
    mode: 0o600,
    flag: 'wx',
  });
  await rename(temporary, file);
}

export function toCsv(transfers: readonly Transfer[]): string {
  const columns: Array<keyof Transfer> = [
    'kind',
    'id',
    'time',
    'coin',
    'amount',
    'network',
    'address',
    'tag',
    'txId',
    'status',
    'exchangeStatus',
    'confirmations',
    'paymentId',
  ];
  const cell = (value: string | number | null): string => {
    let text = value === null ? '' : String(value);
    if (/^[=+@\-\t\r\n]/.test(text)) text = "'" + text;
    return '"' + text.split('"').join('""') + '"';
  };
  return (
    [
      columns.map(cell).join(','),
      ...transfers.map((t) =>
        columns
          .map((column) =>
            cell(
              column === 'time' ? new Date(t.time).toISOString() : t[column],
            ),
          )
          .join(','),
      ),
    ].join('\n') + '\n'
  );
}

function integer(
  value: string,
  name: string,
  min: number,
  max: number,
): number {
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < min || n > max) {
    throw new Error(
      '--' + name + ' must be an integer from ' + min + ' to ' + max + '.',
    );
  }
  return n;
}

export function dateRange(
  options: { days: string; from?: string; to?: string },
  now = Date.now(),
): { start: number; end: number } {
  function parse(value: string, name: string): number {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value))
      throw new Error('--' + name + ' must be YYYY-MM-DD.');
    const time = Date.parse(value + 'T00:00:00Z');
    if (
      !Number.isFinite(time) ||
      new Date(time).toISOString().slice(0, 10) !== value
    ) {
      throw new Error('--' + name + ' is not a valid date.');
    }
    return time;
  }
  const end = options.to
    ? Math.min(now, parse(options.to, 'to') + DAY - 1)
    : now;
  const start = options.from
    ? parse(options.from, 'from')
    : end - integer(options.days, 'days', 1, 365) * DAY + 1;
  if (start > end)
    throw new Error('The start of the date range must not be after its end.');
  if (end - start > 365 * DAY)
    throw new Error('Choose a date range of at most 365 days.');
  return { start, end };
}

function required(value: string | undefined, name: string): string {
  if (!value) throw new Error('Set ' + name + '.');
  return value;
}

export async function runCli(
  args: string[],
  supplied?: BinanceReader,
): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      coin: { type: 'string' },
      network: { type: 'string' },
      days: { type: 'string', default: '30' },
      from: { type: 'string' },
      to: { type: 'string' },
      status: { type: 'string' },
      tx: { type: 'string' },
      format: { type: 'string', default: 'json' },
      out: { type: 'string' },
      archive: { type: 'string' },
      polls: { type: 'string', default: '10' },
      interval: { type: 'string', default: '60' },
    },
  });
  const command = positionals[0] ?? 'history';
  const commands = [
    'networks',
    'address',
    'history',
    'summary',
    'review',
    'quota',
    'watch',
  ];
  if (positionals.length > 1 || !commands.includes(command)) {
    throw new Error('Use one command: ' + commands.join(', ') + '.');
  }
  if (values.format !== 'json' && values.format !== 'csv')
    throw new Error('--format must be json or csv.');
  if (values.format === 'csv' && command !== 'history')
    throw new Error('CSV output is available for history.');

  const client: BinanceReader =
    supplied ??
    new MainClient({
      api_key: required(process.env.BINANCE_API_KEY, 'BINANCE_API_KEY'),
      api_secret: required(
        process.env.BINANCE_API_SECRET,
        'BINANCE_API_SECRET',
      ),
    });
  checkPermissions(await client.getApiKeyPermissions());

  const coin = values.coin ? coinName(values.coin) : undefined;
  dateRange({
    days: values.days,
    ...(values.from ? { from: values.from } : {}),
    ...(values.to ? { to: values.to } : {}),
  });

  const statuses: Status[] = [
    'completed',
    'pending',
    'restricted',
    'failed',
    'cancelled',
    'unknown',
  ];
  if (values.status && !statuses.includes(values.status as Status)) {
    throw new Error('--status must be one of ' + statuses.join(', ') + '.');
  }

  async function emit(data: unknown, csv?: string): Promise<void> {
    const output = csv ?? JSON.stringify(data, null, 2) + '\n';
    if (values.out) {
      await writeFile(values.out, output, { mode: 0o600, flag: 'wx' });
      console.error('Saved ' + values.out);
    } else {
      process.stdout.write(output);
    }
  }

  if (command === 'networks') {
    await emit(
      listNetworks(
        await client.getBalances(),
        coinName(required(values.coin, '--coin')),
      ),
    );
    return;
  }
  if (command === 'address') {
    await emit(
      await depositAddress(
        client,
        coinName(required(values.coin, '--coin')),
        required(values.network, '--network').toUpperCase(),
      ),
    );
    return;
  }
  if (command === 'quota') {
    await emit(await client.getWithdrawQuota());
    return;
  }

  const polls =
    command === 'watch' ? integer(values.polls, 'polls', 1, 1000) : 1;
  const interval = integer(values.interval, 'interval', 30, 3600);
  if (command === 'watch' && values.out)
    throw new Error('Use --archive with watch instead of --out.');
  if (command === 'watch' && (values.from || values.to))
    throw new Error('Use --days with watch.');
  if (values.archive && values.out && values.archive === values.out) {
    throw new Error('--archive and --out must name different files.');
  }

  for (let poll = 0; poll < polls; poll++) {
    const range = dateRange({
      days: values.days,
      ...(values.from ? { from: values.from } : {}),
      ...(values.to ? { to: values.to } : {}),
    });
    const result = await downloadHistory(client, {
      ...range,
      ...(coin ? { coin } : {}),
    });
    for (const warning of result.warnings) console.error(warning);
    if (result.warnings.length) process.exitCode = 2;

    const filtered = result.transfers.filter(
      (t) =>
        (!values.network ||
          t.network.toUpperCase() === values.network.toUpperCase()) &&
        (!values.status || t.status === values.status) &&
        (!values.tx || t.txId === values.tx),
    );

    let changes: StatusChange[] = [];
    if (values.archive) {
      const previous = await readArchive(values.archive);
      const merged = mergeArchive(previous, result.transfers);
      await saveArchive(values.archive, merged.archive);
      changes = merged.changes;
    }

    if (command === 'watch') {
      process.stdout.write(
        JSON.stringify({
          checkedAt: new Date().toISOString(),
          changes: values.archive ? changes : undefined,
          unresolved: filtered
            .filter(
              (t) =>
                t.status === 'pending' ||
                t.status === 'restricted' ||
                t.status === 'unknown',
            )
            .map((t) => ({
              key: t.key,
              coin: t.coin,
              amount: t.amount,
              network: t.network,
              status: t.status,
              confirmations: t.confirmations,
            })),
          complete: result.warnings.length === 0,
        }) + '\n',
      );
      if (poll < polls - 1) await sleep(interval * 1000);
    } else if (command === 'summary') {
      await emit({
        totals: summarise(filtered),
        complete: result.warnings.length === 0,
        warnings: result.warnings,
      });
    } else if (command === 'review') {
      await emit({
        withdrawals: reviewWithdrawals(
          filtered,
          await client.getWithdrawAddresses(),
        ),
        complete: result.warnings.length === 0,
        warnings: result.warnings,
      });
    } else {
      await emit(
        {
          transfers: filtered,
          complete: result.warnings.length === 0,
          warnings: result.warnings,
        },
        values.format === 'csv' ? toCsv(filtered) : undefined,
      );
    }
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  runCli(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  });
}
