import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { RestClient, type FuturesSettle, type MarginAccount, type SpotAccount } from 'gateio-api';

const WALLETS = ['spot', 'margin', 'funding', 'futures', 'unified'] as const;
type Wallet = typeof WALLETS[number];

export interface Balance {
  wallet: Wallet;
  account: string;
  exchangeAccountType: string;
  asset: string;
  balance: number;
  available: number;
  locked: number;
  borrowed: number;
}

interface ValuedBalance extends Balance {
  priceUsdt: number | null;
  valueUsdt: number | null;
}

export interface Snapshot {
  exchange: string;
  environment: string;
  retrievedAt: string;
  wallets: Wallet[];
  complete: boolean;
  summary: Record<string, unknown> | null;
  balances: ValuedBalance[];
  totalsByWallet: Partial<Record<Wallet, number>>;
  totalsByAsset: { asset: string; balance: number; valueUsdt: number | null }[];
  pricedTotalUsdt: number;
  unpricedAssets: string[];
  failures: { wallet: string; error: string }[];
}

function optional(value: string | number | null | undefined): number | null {
  if (value === undefined || value === null || value === '') return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new Error('Invalid numeric value from exchange: ' + value);
  return parsed;
}

function numeric(value: string | number): number {
  const parsed = optional(value);
  if (parsed === null) throw new Error('Missing balance value from exchange');
  return parsed;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error('Set ' + name);
  return value;
}

function list<T>(value: T[]): T[] {
  if (!Array.isArray(value)) throw new Error('Exchange returned an invalid list');
  return value;
}

class Exchange {
  private readonly client: RestClient;
  private readonly publicClient: RestClient;
  readonly environment: string;
  summary: Record<string, unknown> = {};

  constructor() {
    const flag = process.env.GATEIO_USE_TESTNET || 'false';
    if (flag !== 'true' && flag !== 'false') throw new Error('GATEIO_USE_TESTNET must be true or false');
    const useTestnet = flag === 'true';
    this.environment = useTestnet ? 'testnet' : 'live';
    this.client = new RestClient({
      apiKey: required('GATEIO_API_KEY'),
      apiSecret: required('GATEIO_API_SECRET'),
      useTestnet,
    }, { timeout: 10_000 });
    this.publicClient = new RestClient({ useTestnet }, { timeout: 10_000 });
  }

  async read(wallet: Wallet): Promise<Balance[]> {
    if (wallet === 'spot') {
      const accounts: SpotAccount[] = list(await this.client.getSpotAccounts());
      return accounts.map((entry) => {
        const available = numeric(entry.available);
        const locked = numeric(entry.locked);
        const asset = entry.currency.toUpperCase();
        return { wallet, account: 'spot', exchangeAccountType: 'spot', asset, balance: available + locked, available, locked, borrowed: 0 };
      });
    }
    if (wallet === 'margin') {
      const accounts: MarginAccount[] = list(await this.client.getMarginAccounts());
      return accounts.flatMap((account) => [account.base, account.quote].map((entry) => {
        const available = numeric(entry.available);
        const locked = numeric(entry.locked);
        const borrowed = numeric(entry.borrowed) + numeric(entry.interest);
        return {
          wallet,
          account: account.currency_pair,
          exchangeAccountType: 'isolated margin',
          asset: entry.currency.toUpperCase(),
          balance: available + locked - borrowed,
          available,
          locked,
          borrowed,
        };
      }));
    }
    if (wallet === 'funding') {
      const accounts = list(await this.client.getFundingAccounts());
      return accounts.map((entry) => {
        const available = numeric(entry.available);
        const locked = numeric(entry.locked);
        return {
          wallet,
          account: 'funding',
          exchangeAccountType: 'margin funding',
          asset: entry.currency.toUpperCase(),
          balance: available + locked + numeric(entry.lent),
          available,
          locked,
          borrowed: 0,
        };
      });
    }
    if (wallet === 'futures') {
      const settlements: FuturesSettle[] = ['usdt', 'btc', 'usd', 'usd1'];
      const requested = [...new Set((process.env.GATEIO_FUTURES_SETTLEMENTS || 'usdt').split(',').map((s) => s.trim().toLowerCase()))];
      const selected = requested.map((s) => {
        const found = settlements.find((item) => item === s);
        if (!found) throw new Error('GATEIO_FUTURES_SETTLEMENTS must contain usdt, btc, usd or usd1');
        return found;
      });
      const details: Record<string, unknown> = {};
      const rows: Balance[] = [];
      for (const settle of selected) {
        const entry = await this.client.getFuturesAccount({ settle });
        const balance = numeric(entry.total);
        const available = numeric(entry.available);
        details[settle] = {
          currency: entry.currency,
          total: balance,
          unrealisedPnl: optional(entry.unrealised_pnl),
          positionMargin: optional(entry.position_margin),
          orderMargin: optional(entry.order_margin),
          maintenanceMargin: optional(entry.maintenance_margin),
        };
        rows.push({
          wallet,
          account: 'futures-' + settle,
          exchangeAccountType: 'futures',
          asset: entry.currency.toUpperCase(),
          balance,
          available,
          locked: Math.max(0, balance - available),
          borrowed: 0,
        });
      }
      this.summary.futures = details;
      return rows;
    }
    const unified = await this.client.getUnifiedAccountInfo();
    if (unified.mode === 'classic') throw new Error('This account uses classic mode; select spot, margin, funding or futures');
    this.summary.unified = {
      mode: unified.mode,
      totalEquity: optional(unified.unified_account_total_equity),
      totalLiabilities: optional(unified.unified_account_total_liab),
    };
    return Object.entries(unified.balances).map(([currency, entry]) => ({
      wallet,
      account: 'unified',
      exchangeAccountType: unified.mode,
      asset: currency.toUpperCase(),
      balance: numeric(entry.equity),
      available: numeric(entry.available),
      locked: numeric(entry.freeze),
      borrowed: numeric(entry.borrowed),
    }));
  }

  async prices(): Promise<Map<string, number>> {
    const tickers = list(await this.publicClient.getSpotTicker());
    const prices = new Map<string, number>();
    for (const ticker of tickers) {
      if (!ticker.currency_pair.endsWith('_USDT')) continue;
      const price = optional(ticker.last);
      if (price !== null && price > 0) prices.set(ticker.currency_pair.slice(0, -5).toUpperCase(), price);
    }
    prices.set('USDT', 1);
    return prices;
  }
}

export async function collect(
  exchange: Exchange,
  wallets: Wallet[],
  options: { asset?: string; includeZero?: boolean; allowPartial?: boolean; minValue?: number } = {},
): Promise<Snapshot> {
  const failures: Snapshot['failures'] = [];
  const pricesPromise = exchange.prices().catch((error: unknown) => {
    failures.push({ wallet: 'prices', error: message(error) });
    return new Map<string, number>([['USDT', 1]]);
  });
  const results = await Promise.allSettled(wallets.map((wallet) => exchange.read(wallet)));
  const balances: Balance[] = [];
  results.forEach((result, index) => {
    if (result.status === 'fulfilled') balances.push(...result.value);
    else failures.push({ wallet: wallets[index] ?? 'unknown', error: message(result.reason) });
  });
  const prices = await pricesPromise;
  if (failures.length && !options.allowPartial) {
    throw new Error(failures.map((failure) => failure.wallet + ': ' + failure.error).join('; '));
  }

  const valued: ValuedBalance[] = balances
    .filter((entry) => !options.asset || entry.asset === options.asset)
    .filter((entry) => options.includeZero || entry.balance !== 0 || Boolean(entry.locked) || Boolean(entry.borrowed))
    .map((entry) => {
      const price = prices.get(entry.asset) ?? null;
      return { ...entry, priceUsdt: price, valueUsdt: price === null ? null : entry.balance * price };
    })
    .filter((entry) => options.minValue === undefined || (entry.valueUsdt !== null && Math.abs(entry.valueUsdt) >= options.minValue))
    .sort((a, b) => Math.abs(b.valueUsdt ?? 0) - Math.abs(a.valueUsdt ?? 0) || a.asset.localeCompare(b.asset));

  const totalsByWallet: Snapshot['totalsByWallet'] = {};
  const assets = new Map<string, { asset: string; balance: number; valueUsdt: number | null }>();
  const unpriced = new Set<string>();
  let pricedTotalUsdt = 0;
  for (const entry of valued) {
    const price = entry.priceUsdt;
    totalsByWallet[entry.wallet] = (totalsByWallet[entry.wallet] ?? 0) + (entry.valueUsdt ?? 0);
    const asset = assets.get(entry.asset) ?? { asset: entry.asset, balance: 0, valueUsdt: price === null ? null : 0 };
    asset.balance += entry.balance;
    if (entry.valueUsdt !== null) {
      asset.valueUsdt = (asset.valueUsdt ?? 0) + entry.valueUsdt;
      pricedTotalUsdt += entry.valueUsdt;
    } else unpriced.add(entry.asset);
    assets.set(entry.asset, asset);
  }
  return {
    exchange: 'gateio',
    environment: exchange.environment,
    retrievedAt: new Date().toISOString(),
    wallets,
    complete: failures.length === 0,
    summary: exchange.summary,
    balances: valued,
    totalsByWallet,
    totalsByAsset: [...assets.values()],
    pricedTotalUsdt,
    unpricedAssets: [...unpriced].sort(),
    failures,
  };
}

function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value);
  if (typeof value === 'string' && /^[=+@-]/.test(text)) text = "'" + text;
  return '"' + text.split('"').join('""') + '"';
}

export function output(rows: object[], format: string, whole?: unknown): void {
  if (format === 'json') {
    console.log(JSON.stringify(whole ?? rows, null, 2));
  } else if (format === 'table') {
    if (rows.length) console.table(rows);
    else console.log('No balances found.');
  } else if (format === 'csv') {
    if (!rows.length) return;
    const keys = Object.keys(rows[0] ?? {});
    console.log([
      keys.map(csvCell).join(','),
      ...rows.map((row) => keys.map((key) => csvCell((row as Record<string, unknown>)[key])).join(',')),
    ].join('\n'));
  } else throw new Error('Format must be json, csv or table');
}

async function loadSnapshot(file: string): Promise<Snapshot> {
  const data = JSON.parse(await readFile(file, 'utf8')) as Snapshot;
  if (!data || data.exchange !== 'gateio' || !Array.isArray(data.balances) || !Array.isArray(data.wallets)) {
    throw new Error('Invalid Gate.io balance snapshot: ' + file);
  }
  return data;
}

export function compare(before: Snapshot, after: Snapshot) {
  if (before.exchange !== after.exchange || before.environment !== after.environment) {
    throw new Error('Compare snapshots from the same exchange and environment');
  }
  if (!before.complete || !after.complete) throw new Error('Cannot compare partial snapshots');
  const key = (entry: Balance): string => entry.wallet + ':' + entry.account + ':' + entry.asset;
  const left = new Map(before.balances.map((entry) => [key(entry), entry]));
  const right = new Map(after.balances.map((entry) => [key(entry), entry]));
  const changes: { wallet: Wallet; asset: string; before: number; after: number; change: number }[] = [];
  for (const k of [...new Set([...left.keys(), ...right.keys()])].sort()) {
    const a = left.get(k);
    const b = right.get(k);
    const entry = a ?? b;
    if (!entry) continue;
    const previous = a?.balance ?? 0;
    const current = b?.balance ?? 0;
    if (previous !== current) {
      changes.push({ wallet: entry.wallet, asset: entry.asset, before: previous, after: current, change: current - previous });
    }
  }
  return changes;
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      wallets: { type: 'string' },
      asset: { type: 'string' },
      format: { type: 'string', default: 'json' },
      out: { type: 'string' },
      history: { type: 'string' },
      before: { type: 'string' },
      after: { type: 'string' },
      limit: { type: 'string' },
      interval: { type: 'string' },
      count: { type: 'string' },
      'min-value': { type: 'string' },
      'include-zero': { type: 'boolean' },
      'allow-partial': { type: 'boolean' },
      help: { type: 'boolean' },
    },
  });
  const command = positionals[0] ?? 'balances';
  if (values.help) {
    console.log('Commands: balances, watch, compare, history.');
    console.log('--wallets ' + WALLETS.join(',') + ' or all, --asset BTC, --format json|csv|table');
    console.log('--out FILE, --history FILE, --before FILE, --after FILE, --limit N');
    console.log('--interval SECONDS, --count N, --min-value N, --include-zero, --allow-partial');
    return;
  }
  if (positionals.length > 1) throw new Error('Expected one command');
  const format = values.format ?? 'json';
  if (!['json', 'csv', 'table'].includes(format)) throw new Error('Format must be json, csv or table');
  const positive = (value: string | undefined, fallback: number, name: string, minimum = 1): number => {
    if (value === undefined) return fallback;
    const n = Number(value);
    if (!Number.isSafeInteger(n) || n < minimum) throw new Error('--' + name + ' must be an integer of at least ' + minimum);
    return n;
  };

  if (command === 'compare') {
    if (!values.before || !values.after) throw new Error('Use compare --before FILE --after FILE');
    output(compare(await loadSnapshot(values.before), await loadSnapshot(values.after)), format);
    return;
  }
  if (command === 'history') {
    if (!values.history) throw new Error('Use history --history FILE');
    const limit = positive(values.limit, 30, 'limit');
    const snapshots = (await readFile(values.history, 'utf8')).split('\n').filter(Boolean).map((line) => JSON.parse(line) as Snapshot);
    const rows = snapshots.slice(-limit).map((snapshot) => ({
      retrievedAt: snapshot.retrievedAt,
      environment: snapshot.environment,
      complete: snapshot.complete,
      pricedTotalUsdt: snapshot.pricedTotalUsdt,
      assets: snapshot.totalsByAsset.length,
    }));
    output(rows, format);
    return;
  }
  if (command !== 'balances' && command !== 'watch') throw new Error('Unknown command: ' + command);
  if (command === 'watch' && values.out) throw new Error('Use --history with watch instead of --out');
  if (command === 'balances' && (values.interval !== undefined || values.count !== undefined)) {
    throw new Error('--interval and --count require the watch command');
  }

  const requested = !values.wallets ? ['spot'] : values.wallets === 'all' ? ['spot', 'margin', 'funding', 'futures'] : values.wallets.split(',');
  const wallets: Wallet[] = [...new Set(requested.map((wallet) => {
    const found = WALLETS.find((item) => item === wallet);
    if (!found) throw new Error('Unknown wallet: ' + wallet);
    return found;
  }))];
  if (wallets.includes('unified') && wallets.length > 1) throw new Error('Use --wallets unified on its own to avoid counting shared funds twice');
  const asset = values.asset?.trim().toUpperCase();
  if (values.asset !== undefined && !asset) throw new Error('--asset cannot be empty');
  let minValue: number | undefined;
  if (values['min-value'] !== undefined) {
    minValue = Number(values['min-value']);
    if (!Number.isFinite(minValue) || minValue < 0 || values['min-value'].trim() === '') {
      throw new Error('--min-value must be a non-negative number');
    }
  }
  const interval = positive(values.interval, 60, 'interval', 10);
  const count = positive(values.count, command === 'watch' ? 10 : 1, 'count');
  if (command === 'watch' && count > 1000) throw new Error('--count cannot exceed 1000');
  const exchange = new Exchange();
  let stopped = false;
  let wake: (() => void) | undefined;
  const stop = () => { stopped = true; wake?.(); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  try {
    for (let i = 0; i < count && !stopped; i++) {
      const snapshot = await collect(exchange, wallets, {
        ...(asset ? { asset } : {}),
        includeZero: values['include-zero'] ?? false,
        allowPartial: values['allow-partial'] ?? false,
        ...(minValue !== undefined ? { minValue } : {}),
      });
      if (values.out) {
        await mkdir(path.dirname(path.resolve(values.out)), { recursive: true });
        await writeFile(values.out, JSON.stringify(snapshot, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
      }
      if (values.history) {
        await mkdir(path.dirname(path.resolve(values.history)), { recursive: true });
        await appendFile(values.history, JSON.stringify(snapshot) + '\n', { mode: 0o600 });
      }
      output(snapshot.balances, format, snapshot);
      if (!snapshot.complete) {
        process.exitCode = 2;
        for (const failure of snapshot.failures) console.error(failure.wallet + ': ' + failure.error);
      }
      if (i + 1 < count && !stopped) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => { wake = undefined; resolve(); }, interval * 1000);
          wake = () => { clearTimeout(timer); wake = undefined; resolve(); };
        });
      }
    }
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(() => process.exit(process.exitCode ?? 0)).catch((error: unknown) => {
    console.error(message(error));
    process.exit(1);
  });
}
