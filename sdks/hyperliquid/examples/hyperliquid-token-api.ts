import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import {
  RestClient,
  type GetCandlesRequest,
  type SpotAssetContext,
  type SpotMetaAndAssetContexts,
  type SpotToken,
  type TokenDetails,
} from '@siebly/hyperliquid-api';

const SORTS = ['volume', 'marketCap', 'fdv', 'change', 'circulating', 'name'] as const;
type Sort = (typeof SORTS)[number];

interface Market {
  coin: string;
  pair: string;
  role: 'base' | 'quote';
  quote: string;
  price: number | null;
  quoteUsd: number | null;
  change24hPercent: number | null;
  baseVolume24h: number;
  quoteVolume24h: number;
  usdVolume24h: number | null;
}

interface TokenRow {
  name: string;
  fullName: string | null;
  index: number;
  tokenId: string;
  canonical: boolean;
  evmContract: string | null;
  szDecimals: number;
  weiDecimals: number;
  priceUsd: number | null;
  priceSource: string | null;
  change24hPercent: number | null;
  circulatingSupply: number | null;
  totalSupply: number | null;
  circulatingPercent: number | null;
  marketCap: number | null;
  quotedSupplyValue: number | null;
  volume24hUsd: number | null;
  markets: number;
  partialVolume: boolean;
}

interface Snapshot {
  kind: 'hyperliquid-tokens';
  network: 'mainnet' | 'testnet';
  time: string;
  tokens: TokenRow[];
}

type Row = Record<string, unknown>;

function num(value: string | number | null | undefined): number | null {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function multiply(a: number | null, b: number | null): number | null {
  return a === null || b === null ? null : a * b;
}

function positive(value: number | null): number | null {
  return value !== null && value > 0 ? value : null;
}

function percent(part: number | null, whole: number | null): number | null {
  return part === null || whole === null || whole === 0 ? null : (part / whole) * 100;
}

function change(current: string, previous: string): number | null {
  const c = num(current);
  const p = positive(num(previous));
  return c === null || p === null ? null : ((c - p) / p) * 100;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class HyperliquidTokens {
  constructor(readonly client: RestClient) {}

  load(): Promise<Catalogue> {
    return this.client.getSpotAssetContexts().then((data) => new Catalogue(data));
  }

  async details(token: SpotToken): Promise<TokenDetails> {
    return this.client.getTokenDetails({ tokenId: token.tokenId });
  }
}

class Catalogue {
  readonly tokens: Map<number, SpotToken>;
  readonly contexts: Map<string, SpotAssetContext>;
  readonly quoteUsd = new Map<number, number>();

  constructor(readonly data: SpotMetaAndAssetContexts) {
    const [meta, contexts] = data;
    this.tokens = new Map(meta.tokens.map((t) => [t.index, t]));
    this.contexts = new Map(contexts.map((c) => [c.coin, c]));
    const usdc = meta.tokens.find((t) => t.name === 'USDC' && t.isCanonical);
    if (usdc) {
      this.quoteUsd.set(usdc.index, 1);
      const quoteIndexes = new Set(meta.universe.map((p) => p.tokens[1]));
      for (const index of quoteIndexes) {
        if (index === usdc.index) continue;
        const candidates = meta.universe
          .filter((p) => p.tokens[0] === index && p.tokens[1] === usdc.index)
          .flatMap((p) => {
            const c = this.contexts.get(p.name);
            return c && positive(num(c.markPx)) !== null ? [c] : [];
          })
          .sort((a, b) => Number(b.dayNtlVlm) - Number(a.dayNtlVlm));
        const price = positive(num(candidates[0]?.markPx));
        if (price !== null) this.quoteUsd.set(index, price);
      }
    }
  }

  resolve(input: string): SpotToken {
    const value = input.trim().toLowerCase();
    const all = [...this.tokens.values()];
    const exact = all.filter(
      (t) => t.tokenId.toLowerCase() === value || t.evmContract?.address.toLowerCase() === value,
    );
    const matches = exact.length ? exact : all.filter((t) => t.name.toLowerCase() === value);
    if (matches.length === 1 && matches[0]) return matches[0];
    if (matches.length > 1) {
      throw new Error(
        'Several tokens match ' +
          input +
          '. Use a token ID: ' +
          matches.map((t) => t.name + ' ' + t.tokenId).join(', '),
      );
    }
    throw new Error('Token not found on this network: ' + input);
  }

  markets(token: SpotToken): Market[] {
    const result: Market[] = [];
    for (const pair of this.data[0].universe) {
      const [baseIndex, quoteIndex] = pair.tokens;
      if (baseIndex !== token.index && quoteIndex !== token.index) continue;
      const base = this.tokens.get(baseIndex);
      const quote = this.tokens.get(quoteIndex);
      const c = this.contexts.get(pair.name);
      const quoteUsd = this.quoteUsd.get(quoteIndex) ?? null;
      const quoteVolume = Number(c?.dayNtlVlm ?? 0);
      result.push({
        coin: pair.name,
        pair: (base?.name ?? baseIndex) + '/' + (quote?.name ?? quoteIndex),
        role: baseIndex === token.index ? 'base' : 'quote',
        quote: quote?.name ?? String(quoteIndex),
        price: c ? num(c.markPx) : null,
        quoteUsd,
        change24hPercent: c ? change(c.markPx, c.prevDayPx) : null,
        baseVolume24h: Number(c?.dayBaseVlm ?? 0),
        quoteVolume24h: quoteVolume,
        usdVolume24h: c ? multiply(quoteVolume, quoteUsd) : null,
      });
    }
    return result.sort((a, b) => (b.usdVolume24h ?? -1) - (a.usdVolume24h ?? -1));
  }

  row(token: SpotToken): TokenRow {
    const markets = this.markets(token);
    const base = markets.filter((m) => m.role === 'base');
    const convertible = base.filter((m) => m.quoteUsd !== null && positive(m.price) !== null);
    const primary = convertible[0];
    let priceUsd = primary ? multiply(primary.price, primary.quoteUsd) : null;
    const source = primary ?? base[0];
    const context = source ? this.contexts.get(source.coin) : undefined;
    let priceSource = primary ? primary.pair : null;
    if (priceUsd === null && this.quoteUsd.has(token.index)) {
      priceUsd = this.quoteUsd.get(token.index) ?? null;
      priceSource = token.name === 'USDC' ? 'USDC reference value' : 'Quote token price';
    }
    const circulatingSupply = context ? num(context.circulatingSupply) : null;
    const totalSupply = context ? num(context.totalSupply) : null;
    const knownVolumes = base.filter((m) => m.usdVolume24h !== null);
    return {
      name: token.name,
      fullName: token.fullName,
      index: token.index,
      tokenId: token.tokenId,
      canonical: token.isCanonical,
      evmContract: token.evmContract?.address ?? null,
      szDecimals: token.szDecimals,
      weiDecimals: token.weiDecimals,
      priceUsd,
      priceSource,
      change24hPercent: primary ? primary.change24hPercent : null,
      circulatingSupply,
      totalSupply,
      circulatingPercent: percent(circulatingSupply, totalSupply),
      marketCap: multiply(priceUsd, circulatingSupply),
      quotedSupplyValue: multiply(priceUsd, totalSupply),
      volume24hUsd: knownVolumes.length
        ? knownVolumes.reduce((sum, m) => sum + (m.usdVolume24h ?? 0), 0)
        : null,
      markets: markets.length,
      partialVolume: knownVolumes.length !== base.length,
    };
  }
}

interface Filters {
  token?: string;
  search?: string;
  canonical?: boolean;
  evm?: boolean;
  quote?: string;
  minVolume?: string;
  sort?: string;
  order?: string;
  limit?: string;
}

function integer(
  value: string | undefined,
  fallback: number,
  min: number,
  max: number,
  name: string,
): number {
  const n = value === undefined ? fallback : Number(value);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(name + ' must be an integer from ' + min + ' to ' + max);
  }
  return n;
}

function list(value: string): string[] {
  const values = value
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
  if (!values.length) throw new Error('Provide at least one value');
  return [...new Set(values)];
}

function isSort(value: string): value is Sort {
  return SORTS.some((s) => s === value);
}

function select(catalogue: Catalogue, f: Filters): TokenRow[] {
  const sort = f.sort ?? 'volume';
  if (!isSort(sort)) throw new Error('sort must be one of ' + SORTS.join(', '));
  const order = f.order ?? (sort === 'name' ? 'asc' : 'desc');
  if (order !== 'asc' && order !== 'desc') throw new Error('order must be asc or desc');
  const minVolume = f.minVolume === undefined ? undefined : Number(f.minVolume);
  if (minVolume !== undefined && (!Number.isFinite(minVolume) || minVolume < 0)) {
    throw new Error('min-volume must be a non-negative number');
  }
  const search = f.search?.toLowerCase();
  const selected = f.token
    ? [...new Set(list(f.token).map((t) => catalogue.resolve(t)))]
    : [...catalogue.tokens.values()];
  const rows = selected
    .filter((t) => {
      if (f.canonical && !t.isCanonical) return false;
      if (f.evm && !t.evmContract) return false;
      if (
        search &&
        ![t.name, t.fullName ?? '', t.tokenId, t.evmContract?.address ?? ''].some((s) =>
          s.toLowerCase().includes(search),
        )
      )
        return false;
      return (
        !f.quote ||
        catalogue
          .markets(t)
          .some((m) => m.role === 'base' && m.quote.toLowerCase() === f.quote?.toLowerCase())
      );
    })
    .map((t) => catalogue.row(t))
    .filter(
      (r) => minVolume === undefined || (r.volume24hUsd !== null && r.volume24hUsd >= minVolume),
    );
  rows.sort((a, b) => {
    if (sort === 'name') {
      const n = a.name.localeCompare(b.name);
      return order === 'asc' ? n : -n;
    }
    const value = (r: TokenRow): number | null => {
      switch (sort) {
        case 'volume':
          return r.volume24hUsd;
        case 'marketCap':
          return r.marketCap;
        case 'fdv':
          return r.quotedSupplyValue;
        case 'change':
          return r.change24hPercent;
        case 'circulating':
          return r.circulatingPercent;
      }
    };
    const x = value(a);
    const y = value(b);
    if (x === null && y === null) return a.index - b.index;
    if (x === null) return 1;
    if (y === null) return -1;
    return (order === 'asc' ? x - y : y - x) || a.index - b.index;
  });
  return f.limit === undefined ? rows : rows.slice(0, integer(f.limit, 20, 0, 100000, 'limit'));
}

function snapshot(testnet: boolean, rows: TokenRow[]): Snapshot {
  return {
    kind: 'hyperliquid-tokens',
    network: testnet ? 'testnet' : 'mainnet',
    time: new Date().toISOString(),
    tokens: rows,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function nullableNumber(value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && Number.isFinite(value));
}

interface PreviousToken {
  name: string;
  tokenId: string;
  evmContract: string | null;
  priceUsd: number | null;
  circulatingSupply: number | null;
  totalSupply: number | null;
  marketCap: number | null;
  volume24hUsd: number | null;
}

async function readSnapshot(path: string, testnet: boolean): Promise<PreviousToken[]> {
  const data: unknown = JSON.parse(await readFile(path, 'utf8'));
  if (
    !isRecord(data) ||
    data.kind !== 'hyperliquid-tokens' ||
    data.network !== (testnet ? 'testnet' : 'mainnet') ||
    !Array.isArray(data.tokens)
  )
    throw new Error('Expected a token JSON snapshot from the same network');
  return data.tokens.map((t: unknown) => {
    if (
      !isRecord(t) ||
      typeof t.name !== 'string' ||
      typeof t.tokenId !== 'string' ||
      !(t.evmContract === null || typeof t.evmContract === 'string') ||
      !nullableNumber(t.priceUsd) ||
      !nullableNumber(t.circulatingSupply) ||
      !nullableNumber(t.totalSupply) ||
      !nullableNumber(t.marketCap) ||
      !nullableNumber(t.volume24hUsd)
    )
      throw new Error('Invalid token in snapshot');
    return {
      name: t.name,
      tokenId: t.tokenId,
      evmContract: t.evmContract,
      priceUsd: t.priceUsd,
      circulatingSupply: t.circulatingSupply,
      totalSupply: t.totalSupply,
      marketCap: t.marketCap,
      volume24hUsd: t.volume24hUsd,
    };
  });
}

function difference(a: number | null, b: number | null): number | null {
  return a === null || b === null ? null : a - b;
}

function compare(before: PreviousToken[], current: TokenRow[]): Row[] {
  const old = new Map(before.map((t) => [t.tokenId, t]));
  const now = new Map(current.map((t) => [t.tokenId, t]));
  const result: Row[] = [];
  for (const b of current) {
    const a = old.get(b.tokenId);
    if (!a) {
      result.push({ name: b.name, tokenId: b.tokenId, status: 'added' });
      continue;
    }
    result.push({
      name: b.name,
      tokenId: b.tokenId,
      status: 'existing',
      previousName: a.name,
      priceChangeUsd: difference(b.priceUsd, a.priceUsd),
      circulatingSupplyChange: difference(b.circulatingSupply, a.circulatingSupply),
      totalSupplyChange: difference(b.totalSupply, a.totalSupply),
      marketCapChange: difference(b.marketCap, a.marketCap),
      volumeChangeUsd: difference(b.volume24hUsd, a.volume24hUsd),
      evmContractChanged: a.evmContract !== b.evmContract,
    });
  }
  for (const a of before) {
    if (!now.has(a.tokenId)) {
      result.push({ name: a.name, tokenId: a.tokenId, status: 'removed' });
    }
  }
  return result;
}

function csv(rows: readonly object[]): string {
  const records: Row[] = rows.map((r) => Object.fromEntries(Object.entries(r)));
  const columns = [...new Set(records.flatMap((r) => Object.keys(r)))];
  const cell = (v: unknown): string => {
    if (v === null || v === undefined) return '';
    let s = typeof v === 'object' ? JSON.stringify(v) : String(v);
    if (typeof v === 'string' && /^[=+@\t\r\-]/.test(s)) s = "'" + s;
    return /[",\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
  };
  return (
    [
      columns.map(cell).join(','),
      ...records.map((r) => columns.map((c) => cell(r[c])).join(',')),
    ].join('\n') + '\n'
  );
}

function csvRows(data: unknown): readonly object[] {
  if (Array.isArray(data)) {
    return data.map((r: unknown) => (isRecord(r) ? r : { value: r }));
  }
  if (isRecord(data)) {
    for (const key of ['tokens', 'rows']) {
      const value = data[key];
      if (Array.isArray(value)) return csvRows(value);
    }
    return Object.entries(data).map(([field, value]) => ({ field, value }));
  }
  return [{ value: data }];
}

function serialise(data: unknown, format: string): string {
  switch (format) {
    case 'json':
      return JSON.stringify(data, null, 2) + '\n';
    case 'csv':
      return csv(csvRows(data));
    case 'jsonl':
      return JSON.stringify(data) + '\n';
    case 'table': {
      const rows = csvRows(data);
      if (!rows.length) return 'No results\n';
      const preferred = [
        'name',
        'pair',
        'coin',
        'role',
        'price',
        'quote',
        'baseVolume',
        'baseVolume24h',
        'quoteVolume24h',
        'usdVolume24h',
        'account',
        'time',
        'status',
        'address',
        'field',
        'value',
        'priceUsd',
        'change24hPercent',
        'circulatingSupply',
        'totalSupply',
        'marketCap',
        'volume24hUsd',
        'amount',
        'percent',
        'total',
        'available',
        'valueUsd',
      ];
      const keys = new Set(rows.flatMap((r) => Object.keys(r)));
      let columns = preferred.filter((k) => keys.has(k));
      const changes = [...keys].filter(
        (k) =>
          k.endsWith('Change') ||
          k.endsWith('ChangeUsd') ||
          k === 'priceChangeUsd' ||
          k === 'evmContractChanged',
      );
      columns = [...new Set([...columns, ...changes])];
      if (!columns.length) columns = [...keys];
      return (
        rows
          .map((r, i) => {
            const line = (values: unknown[]) =>
              values
                .map((v) => {
                  if (v === null || v === undefined) return '';
                  if (typeof v === 'number') {
                    return new Intl.NumberFormat('en-GB', {
                      maximumFractionDigits: Math.abs(v) < 1 ? 8 : 2,
                    }).format(v);
                  }
                  return typeof v === 'object' ? JSON.stringify(v) : String(v);
                })
                .join(' | ');
            const body = line(columns.map((c) => Object.entries(r).find(([k]) => k === c)?.[1]));
            return (i === 0 ? columns.join(' | ') + '\n' : '') + body;
          })
          .join('\n') + '\n'
      );
    }
    default:
      throw new Error('format must be json, csv, jsonl or table');
  }
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function distribution(values: Array<[string, string]>, limit: number): Row[] {
  const total = values.reduce((sum, [, amount]) => sum + Number(amount), 0);
  return [...values]
    .sort((a, b) => Number(b[1]) - Number(a[1]))
    .slice(0, limit)
    .map(([address, amount]) => ({
      address,
      amount: Number(amount),
      percent: percent(Number(amount), total),
    }));
}

async function main(): Promise<void> {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      token: { type: 'string' },
      search: { type: 'string' },
      quote: { type: 'string' },
      canonical: { type: 'boolean' },
      evm: { type: 'boolean' },
      'min-volume': { type: 'string' },
      sort: { type: 'string' },
      order: { type: 'string' },
      limit: { type: 'string' },
      wallet: { type: 'string' },
      subaccounts: { type: 'boolean' },
      days: { type: 'string' },
      before: { type: 'string' },
      out: { type: 'string' },
      format: { type: 'string' },
      samples: { type: 'string' },
      every: { type: 'string' },
      port: { type: 'string' },
      testnet: { type: 'boolean' },
      help: { type: 'boolean' },
    },
  });
  const command = positionals[0] ?? 'list';
  if (v.help) {
    console.log(
      'Commands: list, details, markets, distribution, wallet, history, compare, record, serve\n' +
        'Options: --token, --search, --quote, --canonical, --evm, --min-volume, --sort, --order, --limit,\n' +
        '--wallet, --subaccounts, --days, --before, --out, --format, --samples, --every, --port, --testnet',
    );
    return;
  }
  if (positionals.length > 1) throw new Error('Use --token to select a token');
  const testnet = v.testnet ?? false;
  const client = new RestClient({ testnet });
  const api = new HyperliquidTokens(client);
  const filters: Filters = {
    token: v.token,
    search: v.search,
    quote: v.quote,
    canonical: v.canonical,
    evm: v.evm,
    minVolume: v['min-volume'],
    sort: v.sort,
    order: v.order,
    limit: v.limit,
  };
  const required = (value: string | undefined, name: string): string => {
    if (!value) throw new Error('Missing --' + name);
    return value;
  };
  const one = (catalogue: Catalogue): SpotToken => catalogue.resolve(required(v.token, 'token'));

  async function details(catalogue: Catalogue, token: SpotToken): Promise<Row> {
    const d = await api.details(token);
    const row = catalogue.row(token);
    const circulating = num(d.circulatingSupply);
    const total = num(d.totalSupply);
    const max = num(d.maxSupply);
    const price = row.priceUsd;
    return {
      name: token.name,
      tokenId: token.tokenId,
      fullName: token.fullName,
      evmContract: token.evmContract,
      priceUsd: price,
      priceSource: row.priceSource,
      circulatingSupply: circulating,
      totalSupply: total,
      maxSupply: max,
      nonCirculatingSupply: difference(total, circulating),
      futureEmissions: num(d.futureEmissions),
      marketCap: multiply(price, circulating),
      fullyDilutedValue: multiply(price, max),
      deployer: d.deployer,
      deployTime: d.deployTime,
      seededUsdc: num(d.seededUsdc),
      szDecimals: d.szDecimals,
      weiDecimals: d.weiDecimals,
      markets: catalogue.markets(token),
    };
  }

  async function wallet(catalogue: Catalogue): Promise<Row> {
    const addresses = list(required(v.wallet, 'wallet'));
    for (const a of addresses) {
      if (!/^0x[0-9a-fA-F]{40}$/.test(a)) throw new Error('Invalid wallet address: ' + a);
    }
    const filter = v.token ? new Set(list(v.token).map((t) => catalogue.resolve(t).index)) : null;
    const rows: Row[] = [];
    let circulating: number | null = null;
    if (filter?.size === 1) {
      const index = [...filter][0];
      const token = index === undefined ? undefined : catalogue.tokens.get(index);
      if (token) circulating = num((await api.details(token)).circulatingSupply);
    }
    const visited = new Set<string>();
    for (const address of addresses) {
      const accounts: Array<{ address: string; name: string }> = [{ address, name: 'wallet' }];
      if (v.subaccounts) {
        const subs = await client.getSubAccounts({ user: address });
        for (const s of subs ?? []) accounts.push({ address: s.subAccountUser, name: s.name });
      }
      for (const account of accounts) {
        const key = account.address.toLowerCase();
        if (visited.has(key)) continue;
        visited.add(key);
        const balance = await client.getSpotBalances({ user: account.address });
        for (const b of balance.balances) {
          if (filter && !filter.has(b.token)) continue;
          const total = Number(b.total);
          if (total === 0) continue;
          const token = catalogue.tokens.get(b.token);
          const price = token ? catalogue.row(token).priceUsd : null;
          rows.push({
            account: account.name,
            address: account.address,
            name: token?.name ?? b.coin,
            tokenId: token?.tokenId ?? null,
            total,
            available: total - Number(b.hold),
            valueUsd: multiply(total, price),
            circulatingSharePercent: percent(total, circulating),
          });
        }
      }
    }
    const unpriced = rows.filter((r) => r.valueUsd === null).length;
    return {
      network: testnet ? 'testnet' : 'mainnet',
      pricedValueUsd: rows.reduce((sum, r) => sum + Number(r.valueUsd ?? 0), 0),
      unpricedBalances: unpriced,
      rows,
    };
  }

  async function run(catalogue: Catalogue): Promise<unknown> {
    switch (command) {
      case 'list':
        return snapshot(testnet, select(catalogue, filters));
      case 'details': {
        const tokens = [
          ...new Set(list(required(v.token, 'token')).map((t) => catalogue.resolve(t))),
        ];
        const result: Row[] = [];
        for (const token of tokens) result.push(await details(catalogue, token));
        return result.length === 1 ? result[0] : { rows: result };
      }
      case 'markets':
        return { rows: catalogue.markets(one(catalogue)) };
      case 'distribution': {
        const token = one(catalogue);
        const d = await api.details(token);
        const limit = integer(v.limit, 20, 1, 100000, 'limit');
        const genesis = d.genesis?.userBalances ?? [];
        return {
          name: token.name,
          tokenId: token.tokenId,
          deployer: d.deployer,
          genesisRecipients: genesis.length,
          genesisTop: distribution(genesis, limit),
          existingTokenBalances: (d.genesis?.existingTokenBalances ?? []).map(
            ([index, amount]) => ({
              token: catalogue.tokens.get(index)?.name ?? String(index),
              amount: Number(amount),
            }),
          ),
          nonCirculating: distribution(d.nonCirculatingUserBalances, limit),
        };
      }
      case 'wallet':
        return wallet(catalogue);
      case 'history': {
        const token = one(catalogue);
        const market = catalogue.markets(token).find((m) => m.role === 'base');
        if (!market) throw new Error(token.name + ' has no spot market where it is the base token');
        const days = integer(v.days, 30, 1, 1000, 'days');
        const endTime = Date.now();
        const request: GetCandlesRequest = {
          coin: market.coin,
          interval: '1d',
          startTime: endTime - days * 86_400_000,
          endTime,
        };
        const candles = await client.getCandles(request);
        let cumulative = 0;
        return {
          rows: candles.map((c) => {
            cumulative += Number(c.v);
            return {
              time: new Date(c.t).toISOString(),
              pair: market.pair,
              close: Number(c.c),
              quote: market.quote,
              baseVolume: Number(c.v),
              cumulativeBaseVolume: cumulative,
              approximateQuoteVolume: Number(c.v) * Number(c.c),
              trades: c.n,
              closed: c.T < endTime,
            };
          }),
        };
      }
      case 'compare': {
        const before = await readSnapshot(required(v.before, 'before'), testnet);
        const selected = select(catalogue, filters);
        const hasFilters = [
          filters.token,
          filters.search,
          filters.quote,
          filters.canonical,
          filters.evm,
          filters.minVolume,
          filters.limit,
        ].some((x) => x !== undefined);
        if (!hasFilters) return { rows: compare(before, selected) };
        const ids = new Set(selected.map((t) => t.tokenId));
        const result = compare(
          before.filter((t) => ids.has(t.tokenId)),
          selected,
        );
        // Include previously recorded tokens that no longer exist in the token catalogue.
        const present = new Set([...catalogue.tokens.values()].map((t) => t.tokenId));
        const removed = before.filter((t) => !present.has(t.tokenId));
        return { rows: [...result, ...compare(removed, [])] };
      }
      default:
        throw new Error('Unknown command: ' + command + '. Use --help.');
    }
  }

  if (command === 'record') {
    const out = required(v.out, 'out');
    if (!out.endsWith('.jsonl'))
      throw new Error('Recording requires an --out file ending in .jsonl');
    const samples = integer(v.samples, 12, 1, 100000, 'samples');
    const every = integer(v.every, 60, 5, 86400, 'every');
    await mkdir(dirname(out), { recursive: true });
    for (let i = 0; i < samples; i++) {
      const catalogue = await api.load();
      await appendFile(
        out,
        JSON.stringify(snapshot(testnet, select(catalogue, filters))) + '\n',
      );
      console.error('Recorded sample ' + (i + 1) + ' of ' + samples);
      if (i + 1 < samples) await sleep(every * 1000);
    }
    return;
  }

  if (command === 'serve') {
    const port = integer(v.port, 3000, 1, 65535, 'port');
    let cache: { time: number; data: Promise<Catalogue> } | undefined;
    const getCatalogue = (): Promise<Catalogue> => {
      if (!cache || Date.now() - cache.time > 15000) {
        const data = api.load();
        cache = { time: Date.now(), data };
        data.catch(() => {
          if (cache?.data === data) cache = undefined;
        });
      }
      return cache.data;
    };
    const server = createServer(async (req, res) => {
      try {
        if (req.method !== 'GET') {
          res.writeHead(405, { Allow: 'GET' }).end('Method not allowed');
          return;
        }
        const url = new URL(req.url ?? '/', 'http://127.0.0.1:' + port);
        const catalogue = await getCatalogue();
        const p = url.searchParams;
        if (url.pathname === '/api/details' || url.pathname === '/api/distribution') {
          const token = catalogue.resolve(required(p.get('token') ?? undefined, 'token'));
          if (url.pathname === '/api/details') {
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify(await details(catalogue, token)));
          } else {
            const d = await api.details(token);
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(
              JSON.stringify({
                name: token.name,
                genesisRecipients: d.genesis?.userBalances.length ?? 0,
                genesisTop: distribution(d.genesis?.userBalances ?? [], 20),
                nonCirculating: distribution(d.nonCirculatingUserBalances, 20),
              }),
            );
          }
          return;
        }
        if (url.pathname !== '/' && url.pathname !== '/api/tokens') {
          res.writeHead(404).end('Not found');
          return;
        }
        const rows = select(catalogue, {
          ...filters,
          search: p.get('search') ?? filters.search,
          sort: p.get('sort') ?? filters.sort,
          order: p.get('order') ?? filters.order,
          limit: p.get('limit') ?? filters.limit ?? (url.pathname === '/' ? '50' : undefined),
        });
        if (url.pathname === '/api/tokens') {
          const format = p.get('format') ?? 'json';
          if (format !== 'json' && format !== 'csv') throw new Error('format must be json or csv');
          const body =
            format === 'csv' ? csv(rows) : JSON.stringify(snapshot(testnet, rows));
          res.writeHead(200, {
            'Content-Type':
              format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8',
          });
          res.end(body);
          return;
        }
        const fmt = (n: number | null) =>
          n === null ? '' : n.toLocaleString('en-GB', { maximumFractionDigits: 4 });
        const body = rows
          .map(
            (r) =>
              '<tr><td><a href="/api/details?token=' +
              encodeURIComponent(r.tokenId) +
              '">' +
              escapeHtml(r.name) +
              '</a></td>' +
              [r.priceUsd, r.circulatingSupply, r.totalSupply, r.marketCap, r.volume24hUsd]
                .map((n) => '<td>' + fmt(n) + '</td>')
                .join('') +
              '</tr>',
          )
          .join('');
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy':
            "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'",
        });
        res.end(
          '<!doctype html><html lang="en-GB"><meta charset="utf-8"><title>Hyperliquid tokens</title>' +
            '<style>body{font-family:system-ui;margin:2rem}td,th{padding:.4rem;text-align:right;border-bottom:1px solid #ddd}td:first-child,th:first-child{text-align:left}</style>' +
            '<h1>Hyperliquid tokens</h1><form><input name="search" placeholder="Search tokens" value="' +
            escapeHtml(p.get('search') ?? '') +
            '"><select name="sort">' +
            SORTS.map(
              (s) =>
                '<option' +
                (s === (p.get('sort') ?? filters.sort ?? 'volume') ? ' selected' : '') +
                '>' +
                s +
                '</option>',
            ).join('') +
            '</select><button>Apply</button></form><p><a href="/api/tokens?format=csv">Download CSV</a></p>' +
            '<table><thead><tr><th>Token</th><th>Price (USDC reference)</th><th>Circulating supply</th><th>Total supply</th><th>Market capitalisation</th><th>24h volume</th></tr></thead><tbody>' +
            body +
            '</tbody></table></html>',
        );
      } catch (error) {
        if (!res.headersSent)
          res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: message(error) }));
      }
    });
    server.listen(port, '127.0.0.1', () => console.log('http://127.0.0.1:' + port));
    return;
  }

  const data = await run(await api.load());
  const extension = v.out?.split('.').pop();
  const format = v.format ?? (extension === 'csv' || extension === 'jsonl' ? extension : 'json');
  const text = serialise(data, format);
  if (v.out) {
    await mkdir(dirname(v.out), { recursive: true });
    if (extension === 'jsonl' || extension === 'csv' || extension === 'json') {
      if (format === 'table' || format !== extension)
        throw new Error('--format does not match the output file extension');
    } else throw new Error('Output file must end in .json, .csv or .jsonl');
    await writeFile(v.out, text);
    console.error('Saved ' + v.out);
  } else {
    process.stdout.write(text);
  }
}

main().catch((error: unknown) => {
  console.error(message(error));
  process.exitCode = 1;
});
