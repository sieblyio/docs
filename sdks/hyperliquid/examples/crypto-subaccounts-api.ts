import { readFile, rename, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  RestClient as HyperliquidClient,
  type SubAccount as HyperliquidSubAccount,
} from '@siebly/hyperliquid-api';
import { MainClient as BinanceClient } from 'binance';
import { RestClientV5 as BybitClient } from 'bybit-api';
import { RestClient as OkxClient } from 'okx-api';
import { RestClientV3 as BitgetClient } from 'bitget-api';
import { SpotClient as KucoinClient } from 'kucoin-api';
import { RestClient as GateClient } from 'gateio-api';
import { CBAdvancedTradeClient as CoinbaseClient } from 'coinbase-api';
import { DerivativesClient as KrakenClient } from '@siebly/kraken-api';
import { SpotClient as HtxClient } from '@siebly/htx-api';

export const exchanges = [
  'hyperliquid',
  'binance',
  'bybit',
  'okx',
  'bitget',
  'kucoin',
  'gateio',
  'coinbase',
  'kraken',
  'htx',
] as const;
export type Exchange = (typeof exchanges)[number];

export interface Subaccount {
  exchange: Exchange;
  id: string;
  name: string;
  status: string | null;
  type: string | null;
}

export interface Result {
  exchange: Exchange;
  accounts: Subaccount[];
  complete: boolean;
  warnings: string[];
}

export const credentials: Record<Exchange, string[]> = {
  hyperliquid: ['HYPERLIQUID_ACCOUNT_ADDRESS'],
  binance: ['BINANCE_API_KEY', 'BINANCE_API_SECRET'],
  bybit: ['BYBIT_API_KEY', 'BYBIT_API_SECRET'],
  okx: ['OKX_API_KEY', 'OKX_API_SECRET', 'OKX_API_PASSPHRASE'],
  bitget: ['BITGET_API_KEY', 'BITGET_API_SECRET', 'BITGET_API_PASSPHRASE'],
  kucoin: ['KUCOIN_API_KEY', 'KUCOIN_API_SECRET', 'KUCOIN_API_PASSPHRASE'],
  gateio: ['GATEIO_API_KEY', 'GATEIO_API_SECRET'],
  coinbase: ['COINBASE_API_KEY', 'COINBASE_API_SECRET'],
  kraken: ['KRAKEN_FUTURES_API_KEY', 'KRAKEN_FUTURES_API_SECRET'],
  htx: ['HTX_API_KEY', 'HTX_API_SECRET'],
};

const options = { timeout: 15_000 };
const errorText = (e: unknown): string => {
  if (e instanceof Error) return e.message;
  if (e && typeof e === 'object') {
    const o = e as Record<string, unknown>;
    for (const key of ['message', 'msg', 'retMsg', 'error']) {
      if (typeof o[key] === 'string') return o[key];
    }
    return 'Exchange request failed.';
  }
  return String(e);
};

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error('Set ' + name + '.');
  return value;
}

function check(ok: boolean, message: unknown): void {
  if (!ok) throw new Error(String(message || 'Exchange request failed.'));
}

function pair(exchange: Exchange): { key: string; secret: string } {
  const [key, secret] = credentials[exchange];
  if (!key || !secret)
    throw new Error('Missing credential names for ' + exchange + '.');
  return { key: env(key), secret: env(secret) };
}

class Collector {
  readonly rows = new Map<string, Subaccount>();
  readonly warnings: string[] = [];
  readonly exchange: Exchange;
  constructor(exchange: Exchange) {
    this.exchange = exchange;
  }
  add(
    id: string | number,
    name: string | null | undefined,
    status: string | number | null,
    type: string | number | null,
  ): void {
    const key = String(id);
    this.rows.set(key, {
      exchange: this.exchange,
      id: key,
      name: name || key,
      status: status === null || status === undefined ? null : String(status),
      type: type === null || type === undefined ? null : String(type),
    });
  }
  limit(): void {
    this.warnings.push(
      'Pagination stopped before all subaccounts were read. Increase --pages.',
    );
  }
  result(): Result {
    return {
      exchange: this.exchange,
      accounts: [...this.rows.values()],
      complete: this.warnings.length === 0,
      warnings: this.warnings,
    };
  }
}

export function hyperliquidRows(data: HyperliquidSubAccount[] | null): Result {
  const c = new Collector('hyperliquid');
  for (const a of data ?? [])
    c.add(a.subAccountUser.toLowerCase(), a.name, null, 'subaccount');
  return c.result();
}

export async function collect(
  exchange: Exchange,
  pages: number,
): Promise<Result> {
  const c = new Collector(exchange);
  try {
    const seen = new Set<string>();
    switch (exchange) {
      case 'hyperliquid': {
        const user = env('HYPERLIQUID_ACCOUNT_ADDRESS');
        if (!/^0x[a-fA-F0-9]{40}$/.test(user))
          throw new Error('HYPERLIQUID_ACCOUNT_ADDRESS must be a 0x address.');
        const client = new HyperliquidClient(undefined, options);
        return hyperliquidRows(await client.getSubAccounts({ user }));
      }
      case 'binance': {
        const { key, secret } = pair(exchange);
        const client = new BinanceClient(
          { api_key: key, api_secret: secret },
          options,
        );
        let done = false;
        for (let page = 1; page <= pages; page++) {
          const res = await client.getSubAccountList({ page, limit: 200 });
          const before = c.rows.size;
          for (const a of res.subAccounts) {
            c.add(
              a.email,
              a.email,
              a.isFreeze ? 'frozen' : 'active',
              a.isManagedSubAccount
                ? 'managed'
                : a.isAssetManagementSubAccount
                  ? 'asset management'
                  : 'subaccount',
            );
          }
          if (res.subAccounts.length < 200) {
            done = true;
            break;
          }
          if (c.rows.size === before)
            throw new Error('Binance repeated a subaccount page.');
        }
        if (!done) c.limit();
        break;
      }
      case 'bybit': {
        const { key, secret } = pair(exchange);
        const client = new BybitClient(
          { key, secret, throwExceptions: true },
          options,
        );
        let cursor: string | undefined;
        let done = false;
        for (let page = 0; page < pages; page++) {
          const res = await client.getSubUIDListUnlimited({
            pageSize: '100',
            ...(cursor ? { nextCursor: cursor } : {}),
          });
          check(res.retCode === 0, res.retMsg);
          for (const a of res.result.subMembers)
            c.add(a.uid, a.username, a.status, a.memberType);
          cursor = res.result.nextCursor;
          if (!cursor) {
            done = true;
            break;
          }
          if (seen.has(cursor))
            throw new Error('Bybit repeated a pagination cursor.');
          seen.add(cursor);
        }
        if (!done) c.limit();
        break;
      }
      case 'okx': {
        const client = new OkxClient(
          {
            apiKey: env('OKX_API_KEY'),
            apiSecret: env('OKX_API_SECRET'),
            apiPass: env('OKX_API_PASSPHRASE'),
          },
          options,
        );
        let done = false;
        for (let page = 1; page <= pages; page++) {
          const res = await client.getSubAccountList({
            limit: '100',
            page: String(page),
          });
          const before = c.rows.size;
          for (const a of res)
            c.add(
              a.subAcct,
              a.label || a.subAcct,
              a.enable ? 'enabled' : 'disabled',
              a.type,
            );
          if (res.length < 100) {
            done = true;
            break;
          }
          if (c.rows.size === before) {
            c.warnings.push(
              'OKX returned no new subaccounts on page ' +
                page +
                '. The inventory may be incomplete.',
            );
            done = true;
            break;
          }
        }
        if (!done) c.limit();
        break;
      }
      case 'bitget': {
        const client = new BitgetClient(
          {
            apiKey: env('BITGET_API_KEY'),
            apiSecret: env('BITGET_API_SECRET'),
            apiPass: env('BITGET_API_PASSPHRASE'),
          },
          options,
        );
        let cursor: string | undefined;
        let done = false;
        for (let page = 0; page < pages; page++) {
          const res = await client.getSubAccountList({
            limit: '100',
            ...(cursor ? { cursor } : {}),
          });
          check(res.code === '00000', res.msg);
          for (const a of res.data.list)
            c.add(a.subUid, a.username, a.status, a.type);
          if (!res.data.hasNext) {
            done = true;
            break;
          }
          cursor = res.data.cursor;
          if (!cursor || seen.has(cursor))
            throw new Error(
              'Bitget returned a missing or repeated pagination cursor.',
            );
          seen.add(cursor);
        }
        if (!done) c.limit();
        break;
      }
      case 'kucoin': {
        const client = new KucoinClient(
          {
            apiKey: env('KUCOIN_API_KEY'),
            apiSecret: env('KUCOIN_API_SECRET'),
            apiPassphrase: env('KUCOIN_API_PASSPHRASE'),
          },
          options,
        );
        let done = false;
        for (let page = 1; page <= pages; page++) {
          const res = await client.getSubAccountsV2({
            currentPage: page,
            pageSize: 50,
          });
          check(String(res.code) === '200000', 'KuCoin request failed.');
          for (const a of res.data.items)
            c.add(a.uid, a.subName, a.status, a.type);
          if (
            page >= Number(res.data.totalPage) ||
            res.data.items.length === 0
          ) {
            done = true;
            break;
          }
        }
        if (!done) c.limit();
        break;
      }
      case 'gateio': {
        const { key, secret } = pair(exchange);
        const client = new GateClient(
          { apiKey: key, apiSecret: secret },
          options,
        );
        for (const a of await client.getSubAccounts()) {
          c.add(a.user_id, a.remark || a.login_name, a.state, a.type);
        }
        break;
      }
      case 'coinbase': {
        const { key, secret } = pair(exchange);
        const client = new CoinbaseClient(
          { apiKey: key, apiSecret: secret },
          options,
        );
        const res = await client.getPortfolios();
        for (const a of res.portfolios) {
          c.add(
            a.uuid,
            a.name,
            a.deleted ? 'deleted' : 'active',
            'portfolio: ' + a.type,
          );
        }
        break;
      }
      case 'kraken': {
        const { key, secret } = pair(exchange);
        const client = new KrakenClient(
          { apiKey: key, apiSecret: secret },
          options,
        );
        const res = await client.getSubaccounts();
        check(res.result === 'success', 'Kraken request failed.');
        for (const a of res.subaccounts) {
          c.add(
            a.accountUid,
            a.fullName || a.email || a.accountUid,
            null,
            'derivatives subaccount',
          );
        }
        break;
      }
      case 'htx': {
        const { key, secret } = pair(exchange);
        const client = new HtxClient(
          { apiKey: key, apiSecret: secret },
          options,
        );
        let fromId: number | undefined;
        let done = false;
        for (let page = 0; page < pages; page++) {
          const res = await client.getSubUserList(
            fromId === undefined ? {} : { fromId },
          );
          check(res.status === 'ok', res.status);
          for (const a of res.data)
            c.add(a.uid, a.subUserName, a.userState, 'subaccount');
          const next = res.nextId;
          if (next === undefined || next === null || res.data.length === 0) {
            done = true;
            break;
          }
          if (seen.has(String(next)))
            throw new Error('HTX repeated a pagination cursor.');
          seen.add(String(next));
          fromId = next;
        }
        if (!done) c.limit();
        break;
      }
    }
  } catch (error) {
    c.warnings.push(errorText(error));
  }
  return c.result();
}

interface Snapshot {
  version: 1;
  exchanges: Partial<Record<Exchange, Subaccount[]>>;
}

export interface Change {
  exchange: Exchange;
  id: string;
  name: string;
  change: 'added' | 'removed' | 'changed';
  before?: Subaccount;
  after?: Subaccount;
}

export function compare(
  snapshot: Snapshot,
  results: Result[],
): { snapshot: Snapshot; changes: Change[] } {
  const next: Snapshot = { version: 1, exchanges: { ...snapshot.exchanges } };
  const changes: Change[] = [];
  for (const result of results) {
    if (!result.complete) continue;
    const previous = snapshot.exchanges[result.exchange];
    if (previous) {
      const before = new Map(previous.map((a) => [a.id, a]));
      const after = new Map(result.accounts.map((a) => [a.id, a]));
      for (const a of result.accounts) {
        const old = before.get(a.id);
        if (!old)
          changes.push({
            exchange: result.exchange,
            id: a.id,
            name: a.name,
            change: 'added',
            after: a,
          });
        else if (
          old.name !== a.name ||
          old.status !== a.status ||
          old.type !== a.type
        ) {
          changes.push({
            exchange: result.exchange,
            id: a.id,
            name: a.name,
            change: 'changed',
            before: old,
            after: a,
          });
        }
      }
      for (const a of previous) {
        if (!after.has(a.id))
          changes.push({
            exchange: result.exchange,
            id: a.id,
            name: a.name,
            change: 'removed',
            before: a,
          });
      }
    }
    next.exchanges[result.exchange] = result.accounts;
  }
  return { snapshot: next, changes };
}

async function save(file: string, content: string): Promise<void> {
  const temp = file + '.' + randomUUID() + '.tmp';
  await writeFile(temp, content, { mode: 0o600, flag: 'wx' });
  await rename(temp, file);
}

export function csv(accounts: Subaccount[]): string {
  const cell = (value: string | null): string => {
    let s = value ?? '';
    if (/^[=+@\-\t\r]/.test(s)) s = "'" + s;
    return '"' + s.replaceAll('"', '""') + '"';
  };
  return (
    [
      'exchange,id,name,status,type',
      ...accounts.map((a) =>
        [a.exchange, a.id, a.name, a.status, a.type].map(cell).join(','),
      ),
    ].join('\n') + '\n'
  );
}

function isExchange(value: string): value is Exchange {
  return (exchanges as readonly string[]).includes(value);
}

async function loadSnapshot(file: string): Promise<Snapshot> {
  try {
    const data = JSON.parse(await readFile(file, 'utf8')) as Snapshot;
    if (
      data.version !== 1 ||
      !data.exchanges ||
      typeof data.exchanges !== 'object' ||
      Array.isArray(data.exchanges)
    ) {
      throw new Error('Invalid snapshot file: ' + file);
    }
    for (const [exchange, rows] of Object.entries(data.exchanges)) {
      if (!isExchange(exchange) || !Array.isArray(rows))
        throw new Error('Invalid snapshot file: ' + file);
    }
    return data;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return { version: 1, exchanges: {} };
    throw error;
  }
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      exchanges: { type: 'string' },
      filter: { type: 'string' },
      status: { type: 'string' },
      pages: { type: 'string', default: '10' },
      json: { type: 'string' },
      csv: { type: 'string' },
      snapshot: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const command = positionals[0] ?? 'list';
  if (values.help) {
    console.log(
      'Usage: node crypto-subaccounts-api.mts <config|list> [--exchanges hyperliquid,binance] [--filter text] [--status status] [--pages 10] [--json file] [--csv file] [--snapshot file]',
    );
    return;
  }
  if (positionals.length > 1 || (command !== 'config' && command !== 'list')) {
    throw new Error('Use the config or list command.');
  }
  const configured = (e: Exchange): boolean =>
    credentials[e].every((name) => Boolean(process.env[name]));
  if (command === 'config') {
    console.table(
      exchanges.map((exchange) => ({
        exchange,
        configured: configured(exchange),
        variables: credentials[exchange].join(', '),
      })),
    );
    return;
  }
  const selected: Exchange[] = [];
  if (values.exchanges !== undefined) {
    for (const name of values.exchanges
      .split(',')
      .map((s) => s.trim().toLowerCase())) {
      if (!isExchange(name)) throw new Error('Unknown exchange: ' + name);
      if (!selected.includes(name)) selected.push(name);
    }
  } else {
    selected.push(...exchanges.filter(configured));
    for (const e of exchanges) {
      if (
        !configured(e) &&
        credentials[e].some((name) => Boolean(process.env[name]))
      ) {
        throw new Error(
          'Incomplete credentials for ' +
            e +
            ': set ' +
            credentials[e].join(', ') +
            '.',
        );
      }
    }
  }
  if (!selected.length)
    throw new Error(
      'Set credentials for at least one exchange. Run the config command for the variable names.',
    );
  for (const e of selected) for (const name of credentials[e]) env(name);

  if (!/^\d+$/.test(values.pages))
    throw new Error('--pages must be a whole number from 1 to 100.');
  const pages = Number(values.pages);
  if (pages < 1 || pages > 100)
    throw new Error('--pages must be a whole number from 1 to 100.');
  const files = [values.json, values.csv, values.snapshot]
    .filter((f): f is string => f !== undefined)
    .map((f) => resolve(f));
  if (new Set(files).size !== files.length)
    throw new Error('Use different files for --json, --csv and --snapshot.');

  const previous = values.snapshot
    ? await loadSnapshot(values.snapshot)
    : undefined;
  const results = await Promise.all(selected.map((e) => collect(e, pages)));
  const filter = values.filter?.toLowerCase();
  const status = values.status?.toLowerCase();
  const accounts = results
    .flatMap((r) => r.accounts)
    .filter(
      (a) =>
        (!filter ||
          a.name.toLowerCase().includes(filter) ||
          a.id.toLowerCase().includes(filter)) &&
        (!status || a.status?.toLowerCase() === status),
    );
  let changes: Change[] | undefined;
  if (previous && values.snapshot) {
    const compared = compare(previous, results);
    changes = compared.changes;
    await save(
      values.snapshot,
      JSON.stringify(compared.snapshot, null, 2) + '\n',
    );
  }
  const warnings = results.flatMap((r) =>
    r.warnings.map((w) => r.exchange + ': ' + w),
  );
  console.table(accounts);
  if (changes) {
    if (changes.length)
      console.table(
        changes.map((c) => ({
          exchange: c.exchange,
          id: c.id,
          name: c.name,
          change: c.change,
        })),
      );
    else
      console.log(
        'No subaccount changes since the previous complete inventories.',
      );
  }
  for (const warning of warnings) console.error(warning);
  if (values.json) {
    await save(
      values.json,
      JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          accounts,
          exchanges: results.map((r) => ({
            exchange: r.exchange,
            complete: r.complete,
            count: r.accounts.length,
          })),
          warnings,
          ...(changes ? { changes } : {}),
        },
        null,
        2,
      ) + '\n',
    );
  }
  if (values.csv) await save(values.csv, csv(accounts));
  if (results.some((r) => !r.complete)) process.exitCode = 2;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().catch((error: unknown) => {
    console.error(errorText(error));
    process.exitCode = 1;
  });
}
