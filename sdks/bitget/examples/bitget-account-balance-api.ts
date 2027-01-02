import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { RestClientV2, RestClientV3, type APIResponse, type FuturesProductTypeV2 } from 'bitget-api';

const WALLETS = ['unified', 'spot', 'funding', 'futures'] as const;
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

function unwrap<T>(response: APIResponse<T>): T {
  if (response.code !== '00000' || response.data === undefined || response.data === null) {
    throw new Error('Bitget returned an unsuccessful or empty response: ' + response.code + ' ' + response.msg);
  }
  return response.data;
}

function accountMode(): 'uta' | 'classic' {
  const mode = process.env.BITGET_ACCOUNT_MODE || 'uta';
  if (mode !== 'uta' && mode !== 'classic') throw new Error('BITGET_ACCOUNT_MODE must be uta or classic');
  return mode;
}

class Exchange {
  private readonly mode = accountMode();
  private readonly classic: RestClientV2;
  private readonly unified: RestClientV3;
  private readonly publicClient: RestClientV2;
  readonly environment: string;
  summary: Record<string, unknown> = {};

  constructor() {
    const flag = process.env.BITGET_DEMO_TRADING || 'false';
    if (flag !== 'true' && flag !== 'false') throw new Error('BITGET_DEMO_TRADING must be true or false');
    const demoTrading = flag === 'true';
    this.environment = this.mode + (demoTrading ? '-demo' : '-live');
    const credentials = {
      apiKey: required('BITGET_API_KEY'),
      apiSecret: required('BITGET_API_SECRET'),
      apiPass: required('BITGET_API_PASSPHRASE'),
      demoTrading,
    };
    this.classic = new RestClientV2(credentials, { timeout: 10_000 });
    this.unified = new RestClientV3(credentials, { timeout: 10_000 });
    this.publicClient = new RestClientV2({ demoTrading }, { timeout: 10_000 });
  }

  async read(wallet: Wallet): Promise<Balance[]> {
    if (wallet === 'funding') {
      const assets = this.mode === 'uta'
        ? list(unwrap(await this.unified.getFundingAssets())).map((entry) => ({
            coin: entry.coin,
            available: numeric(entry.available),
            frozen: numeric(entry.frozen),
            balance: numeric(entry.balance),
          }))
        : list(unwrap(await this.classic.getFundingAssets())).map((entry) => ({
            coin: entry.coin,
            available: numeric(entry.available),
            frozen: numeric(entry.frozen),
            balance: numeric(entry.available) + numeric(entry.frozen),
          }));
      return assets.map((entry) => ({
        wallet,
        account: 'funding',
        exchangeAccountType: 'funding',
        asset: entry.coin.toUpperCase(),
        balance: entry.balance,
        available: entry.available,
        locked: entry.frozen,
        borrowed: 0,
      }));
    }
    if (wallet === 'unified') {
      const data = unwrap(await this.unified.getBalances());
      this.summary.unified = {
        accountEquityUsd: optional(data.accountEquity),
        usdtEquity: optional(data.usdtEquity),
        unrealisedPnl: optional(data.unrealisedPnl),
        maintenanceMarginRatio: optional(data.mmr),
      };
      return list(data.assets).map((entry): Balance => ({
        wallet,
        account: 'unified',
        exchangeAccountType: 'unified',
        asset: entry.coin.toUpperCase(),
        balance: numeric(entry.equity),
        available: numeric(entry.available),
        locked: numeric(entry.locked),
        borrowed: numeric(entry.debt),
      }));
    }
    if (wallet === 'spot') {
      const assets = list(unwrap(await this.classic.getSpotAccountAssets()));
      return assets.map((entry) => {
        const available = numeric(entry.available);
        const locked = numeric(entry.frozen) + numeric(entry.locked);
        return {
          wallet,
          account: 'spot',
          exchangeAccountType: 'spot',
          asset: entry.coin.toUpperCase(),
          balance: available + locked,
          available,
          locked,
          borrowed: 0,
        };
      });
    }
    const environment = process.env.BITGET_DEMO_TRADING === 'true';
    const products: FuturesProductTypeV2[] = environment
      ? ['SUSDT-FUTURES', 'SCOIN-FUTURES', 'SUSDC-FUTURES']
      : ['USDT-FUTURES', 'COIN-FUTURES', 'USDC-FUTURES'];
    const defaultProduct = environment ? 'SUSDT-FUTURES' : 'USDT-FUTURES';
    const requested = [...new Set((process.env.BITGET_FUTURES_PRODUCTS || defaultProduct).split(',').map((s) => s.trim().toUpperCase()))];
    const selected = requested.map((s) => {
      const found = products.find((item) => item === s);
      if (!found) throw new Error('BITGET_FUTURES_PRODUCTS must contain ' + products.join(', '));
      return found;
    });
    const rows: Balance[] = [];
    const details: Record<string, unknown> = {};
    for (const productType of selected) {
      const accounts = list(unwrap(await this.classic.getFuturesAccountAssets({ productType })));
      details[productType] = accounts.map((entry) => ({
        currency: entry.marginCoin,
        accountEquity: optional(entry.accountEquity),
        unrealisedPnl: optional(entry.unrealizedPL),
        isolatedMargin: optional(entry.isolatedMargin),
        crossedMargin: optional(entry.crossedMargin),
        assetMode: entry.assetMode,
      }));
      for (const entry of accounts) {
        rows.push({
          wallet,
          account: productType,
          exchangeAccountType: 'futures',
          asset: entry.marginCoin.toUpperCase(),
          balance: numeric(entry.accountEquity),
          available: numeric(entry.available),
          locked: numeric(entry.locked),
          borrowed: 0,
        });
      }
    }
    this.summary.futures = details;
    return rows;
  }

  async prices(): Promise<Map<string, number>> {
    const tickers = list(unwrap(await this.publicClient.getSpotTicker()));
    const prices = new Map<string, number>();
    for (const ticker of tickers) {
      if (!ticker.symbol.endsWith('USDT')) continue;
      const price = optional(ticker.lastPr);
      if (price !== null && price > 0) prices.set(ticker.symbol.slice(0, -4).toUpperCase(), price);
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
    exchange: 'bitget',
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
  if (!data || data.exchange !== 'bitget' || !Array.isArray(data.balances) || !Array.isArray(data.wallets)) {
    throw new Error('Invalid Bitget balance snapshot: ' + file);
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

  const mode = positionals[0] === 'watch' || !positionals.length || positionals[0] === 'balances' ? accountMode() : 'uta';
  const requested = !values.wallets ? (mode === 'uta' ? ['unified', 'funding'] : ['spot', 'funding']) : values.wallets === 'all' ? (mode === 'uta' ? ['unified', 'funding'] : ['spot', 'funding', 'futures']) : values.wallets.split(',');
  const wallets: Wallet[] = [...new Set(requested.map((wallet) => {
    const found = WALLETS.find((item) => item === wallet);
    if (!found) throw new Error('Unknown wallet: ' + wallet);
    return found;
  }))];
  const allowed: Wallet[] = mode === 'uta' ? ['unified', 'funding'] : ['spot', 'funding', 'futures'];
  for (const wallet of wallets) if (!allowed.includes(wallet)) throw new Error('Wallet ' + wallet + ' is not available in ' + mode + ' mode; choose from ' + allowed.join(', '));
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
