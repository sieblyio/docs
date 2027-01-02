import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { CBAdvancedTradeClient } from 'coinbase-api';

type Account = Awaited<ReturnType<CBAdvancedTradeClient['getAccounts']>>['accounts'][number];
type Portfolio = Awaited<ReturnType<CBAdvancedTradeClient['getPortfolios']>>['portfolios'][number];

const WALLETS = ['accounts', 'futures'] as const;
type Wallet = typeof WALLETS[number];

export interface Balance {
  wallet: Wallet;
  account: string;
  portfolio: string;
  asset: string;
  balance: number;
  available: number;
  locked: number;
}

interface ValuedBalance extends Balance {
  priceUsd: number | null;
  valueUsd: number | null;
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
  totalsByAsset: { asset: string; balance: number; valueUsd: number | null }[];
  pricedTotalUsd: number;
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

class Exchange {
  private readonly client: CBAdvancedTradeClient;
  private readonly publicClient = new CBAdvancedTradeClient();
  readonly environment = 'live';
  summary: Record<string, unknown> = {};

  private readonly portfolioFilter: string | undefined;

  constructor(portfolioFilter?: string) {
    this.portfolioFilter = portfolioFilter;
    this.client = new CBAdvancedTradeClient({
      apiKey: required('COINBASE_API_KEY'),
      apiSecret: required('COINBASE_API_SECRET'),
    });
  }

  async read(wallet: Wallet): Promise<Balance[]> {
    if (wallet === 'futures') {
      const { balance_summary: futures } = await this.client.getFuturesBalanceSummary();
      this.summary.futures = {
        currency: futures.cfm_usd_balance.currency,
        futuresCashBalance: optional(futures.cfm_usd_balance.value),
        exchangeCashBalance: optional(futures.cbi_usd_balance.value),
        totalUsdBalance: optional(futures.total_usd_balance.value),
        buyingPower: optional(futures.futures_buying_power.value),
        unrealisedPnl: optional(futures.unrealized_pnl.value),
        initialMargin: optional(futures.initial_margin.value),
        availableMargin: optional(futures.available_margin.value),
      };
      return [];
    }

    const response = await this.client.getPortfolios();
    if (!Array.isArray(response.portfolios)) throw new Error('Coinbase returned an invalid portfolio list');
    const portfolios = new Map<string, Portfolio>(response.portfolios.map((p) => [p.uuid, p]));
    let selected: Portfolio | undefined;
    if (this.portfolioFilter !== undefined) {
      const filter = this.portfolioFilter.toLowerCase();
      const exact = response.portfolios.filter((p) => !p.deleted && p.uuid.toLowerCase() === filter);
      const matches = exact.length ? exact : response.portfolios.filter((p) =>
        !p.deleted && (p.name.toLowerCase() === filter || (filter === 'default' && p.type === 'DEFAULT')),
      );
      if (matches.length !== 1) {
        throw new Error(matches.length ? 'Portfolio name is ambiguous; use its UUID' : 'Portfolio not found: ' + this.portfolioFilter);
      }
      selected = matches[0];
    }

    const accounts = new Map<string, Account>();
    const cursors = new Set<string>();
    let cursor: string | undefined;
    for (;;) {
      const page = await this.client.getAccounts({ limit: 250, ...(cursor ? { cursor } : {}) });
      if (!Array.isArray(page.accounts)) throw new Error('Coinbase returned an invalid account list');
      for (const account of page.accounts) accounts.set(account.uuid, account);
      if (!page.has_next) break;
      if (!page.cursor || cursors.has(page.cursor)) {
        throw new Error('Coinbase returned a missing or repeated pagination cursor');
      }
      cursors.add(page.cursor);
      cursor = page.cursor;
    }

    const result: Balance[] = [];
    for (const account of accounts.values()) {
      if (selected && account.retail_portfolio_id !== selected.uuid) continue;
      const available = numeric(account.available_balance.value);
      const locked = numeric(account.hold.value);
      const portfolio = portfolios.get(account.retail_portfolio_id);
      result.push({
        wallet,
        account: account.uuid,
        portfolio: portfolio?.name ?? account.retail_portfolio_id ?? '',
        asset: account.currency.toUpperCase(),
        balance: available + locked,
        available,
        locked,
      });
    }
    this.summary.portfolios = response.portfolios
      .filter((p) => !p.deleted && (!selected || p.uuid === selected.uuid))
      .map((p) => ({ uuid: p.uuid, name: p.name, type: p.type }));
    return result;
  }

  async prices(): Promise<Map<string, number>> {
    const res = await this.publicClient.getPublicProducts({ product_type: 'SPOT', get_all_products: true });
    if (!Array.isArray(res.products)) throw new Error('Coinbase returned an invalid product list');
    if (res.num_products > res.products.length) throw new Error('Coinbase returned an incomplete product list');
    const prices = new Map<string, number>();
    for (const product of res.products) {
      if (product.quote_currency_id !== 'USD' || product.is_disabled) continue;
      const price = optional(product.price);
      if (price !== null && price > 0) prices.set(product.base_currency_id.toUpperCase(), price);
    }
    prices.set('USD', 1);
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
    return new Map<string, number>([['USD', 1]]);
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
    .filter((entry) => options.includeZero || entry.balance !== 0 || Boolean(entry.locked))
    .map((entry) => {
      const price = prices.get(entry.asset) ?? null;
      return { ...entry, priceUsd: price, valueUsd: price === null ? null : entry.balance * price };
    })
    .filter((entry) => options.minValue === undefined || (entry.valueUsd !== null && Math.abs(entry.valueUsd) >= options.minValue))
    .sort((a, b) => Math.abs(b.valueUsd ?? 0) - Math.abs(a.valueUsd ?? 0) || a.asset.localeCompare(b.asset));

  const totalsByWallet: Snapshot['totalsByWallet'] = {};
  const assets = new Map<string, { asset: string; balance: number; valueUsd: number | null }>();
  const unpriced = new Set<string>();
  let pricedTotalUsd = 0;
  for (const entry of valued) {
    const price = entry.priceUsd;
    totalsByWallet[entry.wallet] = (totalsByWallet[entry.wallet] ?? 0) + (entry.valueUsd ?? 0);
    const asset = assets.get(entry.asset) ?? { asset: entry.asset, balance: 0, valueUsd: price === null ? null : 0 };
    asset.balance += entry.balance;
    if (entry.valueUsd !== null) {
      asset.valueUsd = (asset.valueUsd ?? 0) + entry.valueUsd;
      pricedTotalUsd += entry.valueUsd;
    } else unpriced.add(entry.asset);
    assets.set(entry.asset, asset);
  }
  return {
    exchange: 'coinbase',
    environment: exchange.environment,
    retrievedAt: new Date().toISOString(),
    wallets,
    complete: failures.length === 0,
    summary: exchange.summary,
    balances: valued,
    totalsByWallet,
    totalsByAsset: [...assets.values()],
    pricedTotalUsd,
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
  if (!data || data.exchange !== 'coinbase' || !Array.isArray(data.balances) || !Array.isArray(data.wallets)) {
    throw new Error('Invalid coinbase balance snapshot: ' + file);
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
      portfolio: { type: 'string' },
      'futures-summary': { type: 'boolean' },
      help: { type: 'boolean' },
    },
  });
  const command = positionals[0] ?? 'balances';
  if (values.help) {
    console.log('Commands: balances, watch, compare, history.');
    console.log('--wallets ' + WALLETS.join(',') + ' or all (default), --asset BTC, --format json|csv|table');
    console.log('--out FILE, --history FILE, --before FILE, --after FILE, --limit N');
    console.log('--interval SECONDS, --count N, --min-value N, --include-zero, --allow-partial, --portfolio NAME_OR_UUID, --futures-summary');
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
      pricedTotalUsd: snapshot.pricedTotalUsd,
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

  const requested = values.wallets ? (values.wallets === 'all' ? [...WALLETS] : values.wallets.split(',')) : ['accounts', ...(values['futures-summary'] ? ['futures'] : [])];
  const wallets: Wallet[] = [...new Set(requested.map((wallet) => {
    const found = WALLETS.find((item) => item === wallet);
    if (!found) throw new Error('Unknown wallet: ' + wallet);
    return found;
  }))];
  if (values.portfolio !== undefined && !values.portfolio.trim()) throw new Error('--portfolio cannot be empty');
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
  if (values.portfolio && !wallets.includes('accounts')) throw new Error('--portfolio requires the accounts wallet');
  if (values['futures-summary'] && !wallets.includes('futures')) {
    throw new Error('--futures-summary conflicts with --wallets; add futures to --wallets');
  }
  const exchange = new Exchange(values.portfolio?.trim());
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
