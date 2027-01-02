import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { SpotClient, FuturesClient, type Balances } from 'kucoin-api';

const WALLETS = ['funding', 'trading', 'margin', 'futures'] as const;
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

function unwrap<T>(response: { code: string; data: T }): T {
  if (response.code !== '200000' || response.data === undefined || response.data === null) {
    throw new Error('KuCoin returned an unsuccessful or empty response: ' + response.code);
  }
  return response.data;
}

function assetName(currency: string): string {
  const value = currency.toUpperCase();
  return value === 'XBT' ? 'BTC' : value;
}

class Exchange {
  private readonly spot: SpotClient;
  private readonly publicClient: SpotClient;
  private readonly credentials: { apiKey: string; apiSecret: string; apiPassphrase: string; apiRegion: 'global' | 'EU' | 'AU' };
  readonly environment: string;
  summary: Record<string, unknown> = {};
  private accounts?: Promise<Balances[]>;

  constructor() {
    const region = process.env.KUCOIN_API_REGION || 'global';
    if (region !== 'global' && region !== 'EU' && region !== 'AU') {
      throw new Error('KUCOIN_API_REGION must be global, EU or AU');
    }
    this.environment = region;
    this.credentials = {
      apiKey: required('KUCOIN_API_KEY'),
      apiSecret: required('KUCOIN_API_SECRET'),
      apiPassphrase: required('KUCOIN_API_PASSPHRASE'),
      apiRegion: region,
    };
    this.spot = new SpotClient(this.credentials, { timeout: 10_000 });
    this.publicClient = new SpotClient({ apiRegion: region }, { timeout: 10_000 });
  }

  async read(wallet: Wallet): Promise<Balance[]> {
    if (wallet === 'funding' || wallet === 'trading') {
      this.accounts ??= this.spot.getBalances().then(unwrap);
      const accounts = await this.accounts;
      if (!Array.isArray(accounts)) throw new Error('KuCoin returned an invalid account list');
      const rows: Balance[] = [];
      for (const entry of accounts) {
        const type: string = entry.type;
        const group = type === 'main' ? 'funding' : type === 'trade' || type === 'trade_hf' ? 'trading' : null;
        if (group !== wallet) continue;
        rows.push({
          wallet,
          account: entry.id,
          exchangeAccountType: type,
          asset: assetName(entry.currency),
          balance: numeric(entry.balance),
          available: numeric(entry.available),
          locked: numeric(entry.holds),
          borrowed: 0,
        });
      }
      return rows;
    }
    if (wallet === 'margin') {
      const margin = unwrap(await this.spot.getMarginBalance({ quoteCurrency: 'USDT', queryType: 'MARGIN' }));
      this.summary.margin = {
        currency: 'USDT',
        totalAssets: optional(margin.totalAssetOfQuoteCurrency),
        totalLiabilities: optional(margin.totalLiabilityOfQuoteCurrency),
        debtRatio: optional(margin.debtRatio),
        status: margin.status,
      };
      return margin.accounts.map((entry) => {
        const asset = assetName(entry.currency);
        const liability = numeric(entry.liability);
        return {
          wallet,
          account: 'margin-' + asset,
          exchangeAccountType: 'margin',
          asset,
          balance: numeric(entry.total) - liability,
          available: numeric(entry.available),
          locked: numeric(entry.hold),
          borrowed: liability,
        };
      });
    }
    const futuresClient = new FuturesClient(this.credentials, { timeout: 10_000 });
    const currencies = [...new Set(
      (process.env.KUCOIN_FUTURES_CURRENCIES || 'USDT')
        .split(',')
        .map((c) => c.trim().toUpperCase())
        .map((c) => c === 'BTC' ? 'XBT' : c),
    )];
    if (currencies.some((c) => !/^[A-Z0-9]{1,20}$/.test(c))) {
      throw new Error('KUCOIN_FUTURES_CURRENCIES must be a comma-separated list of currencies');
    }
    const rows: Balance[] = [];
    const details: Record<string, unknown> = {};
    for (const currency of currencies) {
      const futures = unwrap(await futuresClient.getBalance({ currency }));
      const asset = assetName(futures.currency || currency);
      details[asset] = {
        accountEquity: optional(futures.accountEquity),
        marginBalance: optional(futures.marginBalance),
        unrealisedPnl: optional(futures.unrealisedPNL),
        availableMargin: optional(futures.availableMargin),
        positionMargin: optional(futures.positionMargin),
        orderMargin: optional(futures.orderMargin),
      };
      rows.push({
        wallet,
        account: 'futures-' + asset,
        exchangeAccountType: 'futures',
        asset,
        balance: numeric(futures.marginBalance),
        available: numeric(futures.availableBalance),
        locked: numeric(futures.positionMargin) + numeric(futures.orderMargin) + numeric(futures.frozenFunds),
        borrowed: 0,
      });
    }
    this.summary.futures = details;
    return rows;
  }

  async prices(): Promise<Map<string, number>> {
    const data = unwrap(await this.publicClient.getTickers());
    if (!Array.isArray(data.ticker)) throw new Error('KuCoin returned an invalid ticker list');
    const prices = new Map<string, number>();
    for (const ticker of data.ticker) {
      if (!ticker.symbol.endsWith('-USDT')) continue;
      const price = optional(ticker.last);
      if (price !== null && price > 0) prices.set(assetName(ticker.symbol.slice(0, -5)), price);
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
    exchange: 'kucoin',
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
  if (!data || data.exchange !== 'kucoin' || !Array.isArray(data.balances) || !Array.isArray(data.wallets)) {
    throw new Error('Invalid kucoin balance snapshot: ' + file);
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
    console.log('--wallets ' + WALLETS.join(',') + ' or all (default), --asset BTC, --format json|csv|table');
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

  const requested = !values.wallets ? ['funding', 'trading'] : values.wallets === 'all' ? [...WALLETS] : values.wallets.split(',');
  const wallets: Wallet[] = [...new Set(requested.map((wallet) => {
    const found = WALLETS.find((item) => item === wallet);
    if (!found) throw new Error('Unknown wallet: ' + wallet);
    return found;
  }))];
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
