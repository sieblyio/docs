import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { parseArgs } from 'node:util';
import { SpotClient, type SpotAssetPair } from '@siebly/kraken-api';

const EXCHANGE = 'kraken';

type Numeric = string | number | null | undefined;
interface Market {
  symbol: string;
  pair: string;
  base: string;
  quote: string;
  active: boolean;
  status: string;
  priceTick: number | null;
  sizeStep: number | null;
  minSize: number | null;
  minValue: number | null;
}
type MarketInput = Omit<
  Market,
  'pair' | 'priceTick' | 'sizeStep' | 'minSize' | 'minValue'
> & {
  type?: string;
  priceTick: Numeric;
  sizeStep: Numeric;
  minSize: Numeric;
  minValue: Numeric;
};

function positive(value: Numeric): number | null {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}
function step(decimals: Numeric): number | null {
  if (decimals === undefined || decimals === null || decimals === '')
    return null;
  const n = Number(decimals);
  return Number.isInteger(n) && n >= 0 && n <= 20 ? 10 ** -n : null;
}
function check(ok: boolean, message: unknown): asserts ok {
  if (!ok)
    throw new Error(
      typeof message === 'string' ? message : JSON.stringify(message),
    );
}
function required<T>(value: T | undefined, message: string): T {
  if (value === undefined || value === '') throw new Error(message);
  return value;
}
function positiveInput(value: string | undefined, name: string): number {
  const n = Number(required(value, 'Pass --' + name + '.'));
  if (!value?.trim() || !Number.isFinite(n) || n <= 0)
    throw new Error('--' + name + ' must be a positive number.');
  return n;
}
function integer(
  value: string | undefined,
  fallback: number,
  name: string,
  max: number,
  min = 0,
): number {
  const n = value === undefined ? fallback : Number(value);
  if (
    (value !== undefined && !value.trim()) ||
    !Number.isSafeInteger(n) ||
    n < min ||
    n > max
  )
    throw new Error(
      '--' + name + ' must be an integer from ' + min + ' to ' + max + '.',
    );
  return n;
}
const asset = (s: string): string => {
  const v = s.trim().toUpperCase();
  if (v === 'XBT' || v === 'XXBT') return 'BTC';
  if (v === 'XDG' || v === 'XXDG') return 'DOGE';
  return v;
};
const upperList = (s: string | undefined): string[] =>
  s === undefined ? [] : s.split(',').map(asset).filter(Boolean);

const krakenAssets: Readonly<Record<string, string>> = {
  XXBT: 'BTC',
  XBT: 'BTC',
  XETH: 'ETH',
  XXDG: 'DOGE',
  XDG: 'DOGE',
  XLTC: 'LTC',
  XXRP: 'XRP',
  XXLM: 'XLM',
  XZEC: 'ZEC',
  XETC: 'ETC',
  XXMR: 'XMR',
  XMLN: 'MLN',
  ZUSD: 'USD',
  ZEUR: 'EUR',
  ZGBP: 'GBP',
  ZJPY: 'JPY',
  ZCAD: 'CAD',
  ZAUD: 'AUD',
};
function krakenAsset(value: string): string {
  return krakenAssets[value] ?? value;
}

async function fetchMarkets(): Promise<Market[]> {
  const rows: Market[] = [];
  const add = (input: MarketInput): void => {
    const base = input.base.toUpperCase();
    const quote = input.quote.toUpperCase();
    rows.push({
      symbol: input.symbol,
      pair: base + '/' + quote,
      base,
      quote,
      active: input.active,
      status: input.status,
      priceTick: positive(input.priceTick),
      sizeStep: positive(input.sizeStep),
      minSize: positive(input.minSize),
      minValue: positive(input.minValue),
    });
  };
  const response = await new SpotClient().getAssetPairs();
  check(response.error.length === 0, response.error.join(', '));
  const krakenPairs: Record<string, SpotAssetPair> = response.result;
  for (const [key, s] of Object.entries(krakenPairs)) {
    add({
      symbol: s.altname || key,
      base: krakenAsset(s.base),
      quote: krakenAsset(s.quote),
      active: s.status === 'online',
      status: s.status ?? 'unknown',
      priceTick: positive(s.tick_size) ?? step(s.pair_decimals),
      sizeStep: step(s.lot_decimals),
      minSize: s.ordermin,
      minValue: s.costmin,
    });
  }
  if (!rows.length) throw new Error('The exchange returned no markets.');
  // Some exchanges expose more than one symbol for the same assets; retain each symbol.
  const unique = new Map<string, Market>();
  for (const row of rows)
    if (!unique.has(row.symbol)) unique.set(row.symbol, row);
  return [...unique.values()].sort(
    (a, b) => a.pair.localeCompare(b.pair) || a.symbol.localeCompare(b.symbol),
  );
}

// Work with decimal strings so binary floating-point errors do not move an order across an increment.
function tenPower(power: number): bigint {
  let result = BigInt(1);
  for (let i = 0; i < power; i++) result *= BigInt(10);
  return result;
}
function scaled(value: number): bigint {
  if (!Number.isFinite(value) || value < 0)
    throw new Error('Invalid decimal value.');
  const [mantissa, exponent = '0'] = value.toString().toLowerCase().split('e');
  const [whole, fraction = ''] = (mantissa ?? '0').split('.');
  const digits = BigInt((whole ?? '0') + fraction);
  const power = 24 + Number(exponent) - fraction.length;
  if (power < 0) return digits / tenPower(-power);
  return digits * tenPower(power);
}
const UNIT = tenPower(24);
function decimal(value: bigint): string {
  const whole = value / UNIT;
  const fraction = (value % UNIT)
    .toString()
    .padStart(24, '0')
    .replace(/0+$/, '');
  return whole.toString() + (fraction ? '.' + fraction : '');
}
function roundTo(
  value: number,
  increment: number | null,
  mode: 'down' | 'up',
): string {
  const v = scaled(value);
  if (increment === null) return decimal(v);
  const i = scaled(increment);
  const units = v / i;
  return decimal((mode === 'up' && v % i !== BigInt(0) ? units + BigInt(1) : units) * i);
}

function match(markets: Market[], query: string): Market[] {
  const q = query.trim().toUpperCase();
  if (!q) throw new Error('Pass a symbol or a pair such as BTC/USDT.');
  const exact = markets.filter(
    (m) => m.symbol.toUpperCase() === q || m.pair === q,
  );
  const slash = q.split(/[\/_-]/);
  const normalised =
    slash.length === 2
      ? asset(slash[0] ?? '') + '/' + asset(slash[1] ?? '')
      : q;
  const result = exact.length
    ? exact
    : markets.filter((m) => m.pair === normalised);
  if (result.length) return result;
  return markets.filter((m) => (m.base + m.quote).toUpperCase() === q);
}
function one(markets: Market[], query: string | undefined): Market {
  const found = match(
    markets,
    required(query, 'Pass --pair, for example --pair BTC/USD.'),
  );
  const first = found.find((m) => m.active) ?? found[0];
  if (!first) throw new Error('Trading pair not found: ' + query);
  return first;
}

interface Filter {
  base?: string;
  quote?: string;
  search?: string;
  inactive: boolean;
}
function filterMarkets(markets: Market[], f: Filter): Market[] {
  const bases = upperList(f.base),
    quotes = upperList(f.quote);
  const search = f.search?.trim().toUpperCase();
  return markets.filter(
    (m) =>
      (f.inactive || m.active) &&
      (!bases.length || bases.includes(m.base)) &&
      (!quotes.length || quotes.includes(m.quote)) &&
      (!search ||
        [m.symbol, m.pair, m.base, m.quote].some((v) =>
          v.toUpperCase().includes(search),
        )),
  );
}

function summarise(markets: Market[]) {
  const collect = (field: 'base' | 'quote' | 'status') => {
    const counts = new Map<string, number>();
    for (const m of markets)
      counts.set(m[field], (counts.get(m[field]) ?? 0) + 1);
    return [...counts]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  };
  const active = markets.filter((m) => m.active);
  return {
    total: markets.length,
    active: active.length,
    inactive: markets.length - active.length,
    baseAssets: new Set(active.map((m) => m.base)).size,
    activeQuotes: collectActiveQuotes(active),
    bases: collect('base'),
    statuses: collect('status'),
  };
}
function collectActiveQuotes(markets: Market[]) {
  const counts = new Map<string, number>();
  for (const m of markets)
    if (m.active) counts.set(m.quote, (counts.get(m.quote) ?? 0) + 1);
  return [...counts]
    .map(([quote, activePairs]) => ({ quote, activePairs }))
    .sort(
      (a, b) => b.activePairs - a.activePairs || a.quote.localeCompare(b.quote),
    );
}

function prepare(
  m: Market,
  price: number,
  side: 'buy' | 'sell',
  size?: number,
  budget?: number,
) {
  if ((size === undefined) === (budget === undefined))
    throw new Error('Pass either --size or --budget.');
  const roundedPrice = roundTo(
    price,
    m.priceTick,
    side === 'buy' ? 'down' : 'up',
  );
  const p = Number(roundedPrice);
  if (p <= 0) throw new Error('The price rounds to zero. Use a higher price.');
  let roundedSize = roundTo(size ?? (budget ?? 0) / p, m.sizeStep, 'down');
  if (budget !== undefined) {
    while (
      Number(roundedSize) > 0 &&
      Number(roundedSize) * p > budget + budget * 1e-12
    ) {
      const next = Number(roundedSize) - (m.sizeStep ?? 0.00000001);
      roundedSize = roundTo(Math.max(0, next), m.sizeStep, 'down');
    }
  }
  const value = Number((p * Number(roundedSize)).toPrecision(15));
  const problems: string[] = [];
  if (!m.active) problems.push('Market is not active: ' + m.status + '.');
  if (Number(roundedSize) <= 0) problems.push('The size rounds to zero.');
  if (m.minSize !== null && Number(roundedSize) < m.minSize)
    problems.push(
      'Size is below the minimum of ' + m.minSize + ' ' + m.base + '.',
    );
  if (m.minValue !== null && value < m.minValue)
    problems.push(
      'Order value is below the minimum of ' + m.minValue + ' ' + m.quote + '.',
    );
  return {
    symbol: m.symbol,
    pair: m.pair,
    side,
    input: { price, size: size ?? null, budget: budget ?? null },
    price: roundedPrice,
    size: roundedSize,
    value,
    valid: problems.length === 0,
    problems,
    unchecked: [
      ...(m.priceTick === null ? ['priceTick'] : []),
      ...(m.sizeStep === null ? ['sizeStep'] : []),
    ],
  };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function isMarket(v: unknown): v is Market {
  if (!isRecord(v)) return false;
  const text = ['symbol', 'pair', 'base', 'quote', 'status'].every(
    (k) => typeof v[k] === 'string',
  );
  const numbers = ['priceTick', 'sizeStep', 'minSize', 'minValue'].every(
    (k) => v[k] === null || (typeof v[k] === 'number' && Number.isFinite(v[k])),
  );
  return text && numbers && typeof v.active === 'boolean';
}
async function loadSnapshot(file: string) {
  const v: unknown = JSON.parse(await readFile(file, 'utf8'));
  if (
    !isRecord(v) ||
    v.exchange !== EXCHANGE ||
    v.version !== 1 ||
    typeof v.capturedAt !== 'string' ||
    !Array.isArray(v.markets) ||
    !v.markets.every(isMarket)
  )
    throw new Error('Not a ' + EXCHANGE + ' trading pairs snapshot: ' + file);
  return { capturedAt: v.capturedAt, markets: v.markets as Market[] };
}
function differences(before: Market[], after: Market[]) {
  const old = new Map(before.map((m) => [m.symbol, m]));
  const now = new Map(after.map((m) => [m.symbol, m]));
  const added = after.filter((m) => !old.has(m.symbol));
  const removed = before.filter((m) => !now.has(m.symbol));
  const changed: {
    symbol: string;
    pair: string;
    fields: Record<string, { before: unknown; after: unknown }>;
  }[] = [];
  const fields = [
    'base',
    'quote',
    'active',
    'status',
    'priceTick',
    'sizeStep',
    'minSize',
    'minValue',
  ] as const;
  for (const m of after) {
    const previous = old.get(m.symbol);
    if (!previous) continue;
    const diff: Record<string, { before: unknown; after: unknown }> = {};
    for (const k of fields)
      if (previous[k] !== m[k]) diff[k] = { before: previous[k], after: m[k] };
    if (Object.keys(diff).length)
      changed.push({ symbol: m.symbol, pair: m.pair, fields: diff });
  }
  return { added, removed, changed };
}

function csvCell(v: unknown): string {
  if (v === null || v === undefined) return '';
  let s = typeof v === 'object' ? JSON.stringify(v) : String(v);
  if (typeof v === 'string' && /^[=+@\-\t\r]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function csv(rows: Market[]): string {
  const keys: (keyof Market)[] = [
    'symbol',
    'pair',
    'base',
    'quote',
    'active',
    'status',
    'priceTick',
    'sizeStep',
    'minSize',
    'minValue',
  ];
  return (
    [
      keys.join(','),
      ...rows.map((r) => keys.map((k) => csvCell(r[k])).join(',')),
    ].join('\n') + '\n'
  );
}
function table(rows: Market[]): string {
  if (!rows.length) return 'No matching trading pairs.\n';
  const keys: (keyof Market)[] = [
    'symbol',
    'pair',
    'status',
    'priceTick',
    'sizeStep',
    'minSize',
    'minValue',
  ];
  const data = [
    keys.map(String),
    ...rows.map((r) =>
      keys.map((k) =>
        r[k] === null
          ? 'n/a'
          : typeof r[k] === 'number'
            ? decimal(scaled(r[k] as number))
            : String(r[k]),
      ),
    ),
  ];
  const widths = keys.map((_, i) =>
    Math.max(...data.map((r) => r[i]?.length ?? 0)),
  );
  return (
    data
      .map((r) =>
        r
          .map((v, i) => v.padEnd(widths[i] ?? 0))
          .join('  ')
          .trimEnd(),
      )
      .join('\n') + '\n'
  );
}

async function serve(port: number): Promise<void> {
  let cache: { at: number; data: Promise<Market[]> } | undefined;
  const load = (): Promise<Market[]> => {
    if (!cache || Date.now() - cache.at > 60_000) {
      const data = fetchMarkets();
      const entry = { at: Date.now(), data };
      cache = entry;
      data.catch(() => {
        if (cache === entry) cache = undefined;
      });
    }
    return cache.data;
  };
  const server = createServer(async (req, res) => {
    const send = (status: number, body: unknown): void => {
      res.writeHead(status, {
        'content-type': 'application/json; charset=utf-8',
      });
      res.end(JSON.stringify(body));
    };
    if (req.method !== 'GET') return send(405, { error: 'Use GET.' });
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== '/pairs' && url.pathname !== '/pairs/lookup')
      return send(404, { error: 'Not found.' });
    const q = url.searchParams;
    let limit: number;
    try {
      limit = integer(q.get('limit') ?? undefined, 100, 'limit', 1000, 1);
    } catch (e) {
      return send(400, { error: e instanceof Error ? e.message : String(e) });
    }
    if (url.pathname === '/pairs/lookup' && !q.get('pair'))
      return send(400, { error: 'Pass the pair parameter.' });
    try {
      const markets = await load();
      if (url.pathname === '/pairs/lookup') {
        const found = match(markets, q.get('pair') ?? '');
        return found.length
          ? send(200, { exchange: EXCHANGE, pairs: found })
          : send(404, { error: 'Trading pair not found.' });
      }
      const rows = filterMarkets(markets, {
        base: q.get('base') ?? undefined,
        quote: q.get('quote') ?? undefined,
        search: q.get('search') ?? undefined,
        inactive: q.get('inactive') === 'true',
      });
      return send(200, {
        exchange: EXCHANGE,
        total: rows.length,
        pairs: rows.slice(0, limit),
      });
    } catch (e) {
      console.error(e instanceof Error ? e.message : String(e));
      return send(502, { error: 'Could not retrieve trading pairs.' });
    }
  });
  server.listen(port, '127.0.0.1', () =>
    console.log('Listening on http://127.0.0.1:' + port),
  );
  const stop = (): void => {
    server.close();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

async function main(): Promise<void> {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      base: { type: 'string' },
      quote: { type: 'string' },
      search: { type: 'string' },
      pair: { type: 'string' },
      price: { type: 'string' },
      size: { type: 'string' },
      budget: { type: 'string' },
      side: { type: 'string' },
      limit: { type: 'string' },
      offset: { type: 'string' },
      format: { type: 'string' },
      out: { type: 'string' },
      from: { type: 'string' },
      to: { type: 'string' },
      port: { type: 'string' },
      inactive: { type: 'boolean' },
      help: { type: 'boolean' },
    },
  });
  const command = positionals[0] ?? 'list';
  if (positionals.length > 1) throw new Error('Pass only one command.');
  const commands = [
    'list',
    'lookup',
    'summary',
    'prepare',
    'snapshot',
    'diff',
    'serve',
  ];
  if (v.help) {
    console.log(
      'Commands: ' +
        commands.join(', ') +
        '\nRun without arguments to list active trading pairs.',
    );
    return;
  }
  if (!commands.includes(command))
    throw new Error(
      'Unknown command: ' + command + '. Use ' + commands.join(', ') + '.',
    );
  const format = v.format ?? 'json';
  if (!['json', 'csv', 'table'].includes(format))
    throw new Error('--format must be json, csv or table.');
  if (format !== 'json' && !['list', 'lookup'].includes(command))
    throw new Error('CSV and table output are available for list and lookup.');
  if (command === 'serve') {
    if (v.out) throw new Error('serve does not accept --out.');
    await serve(integer(v.port, 8787, 'port', 65535, 1));
    return;
  }
  const limit = integer(
    v.limit,
    command === 'list' ? 100 : 20,
    'limit',
    100000,
    1,
  );
  const offset = integer(v.offset, 0, 'offset', 100000);
  let data: unknown;
  let rows: Market[] | undefined;
  const capturedAt = new Date().toISOString();

  if (command === 'prepare') {
    const side = v.side ?? 'buy';
    if (side !== 'buy' && side !== 'sell')
      throw new Error('--side must be buy or sell.');
    const price = positiveInput(v.price, 'price');
    const size =
      v.size === undefined ? undefined : positiveInput(v.size, 'size');
    const budget =
      v.budget === undefined ? undefined : positiveInput(v.budget, 'budget');
    if ((size === undefined) === (budget === undefined))
      throw new Error('Pass either --size or --budget.');
    const result = prepare(
      one(await fetchMarkets(), v.pair),
      price,
      side,
      size,
      budget,
    );
    data = result;
    if (!result.valid) process.exitCode = 2;
  } else if (command === 'diff') {
    const before = await loadSnapshot(
      required(v.from, 'Pass --from with a saved snapshot.'),
    );
    const after = v.to
      ? await loadSnapshot(v.to)
      : { capturedAt, markets: await fetchMarkets() };
    const d = differences(before.markets, after.markets);
    data = {
      exchange: EXCHANGE,
      from: before.capturedAt,
      to: after.capturedAt,
      counts: {
        added: d.added.length,
        removed: d.removed.length,
        changed: d.changed.length,
      },
      ...d,
    };
  } else {
    const markets = await fetchMarkets();
    if (command === 'snapshot') {
      required(v.out, 'Pass --out with the snapshot file name.');
      data = { exchange: EXCHANGE, version: 1, capturedAt, markets };
    } else if (command === 'lookup') {
      rows = match(markets, required(v.pair, 'Pass --pair.'));
      if (!rows.length) throw new Error('Trading pair not found: ' + v.pair);
    } else if (command === 'summary') {
      const s = summarise(markets);
      data = {
        exchange: EXCHANGE,
        ...s,
        activeQuotes: s.activeQuotes.slice(0, limit),
        bases: s.bases.slice(0, limit),
      };
    } else {
      const found = filterMarkets(markets, {
        base: v.base,
        quote: v.quote,
        search: v.search,
        inactive: v.inactive ?? false,
      });
      rows = found.slice(offset, offset + limit);
      data = {
        exchange: EXCHANGE,
        total: found.length,
        offset,
        returned: rows.length,
        pairs: rows,
      };
    }
  }
  const output =
    rows && format === 'csv'
      ? csv(rows)
      : rows && format === 'table'
        ? table(rows)
        : JSON.stringify(
            rows && command === 'lookup'
              ? { exchange: EXCHANGE, pairs: rows }
              : data,
            null,
            2,
          ) + '\n';
  if (v.out) {
    await writeFile(v.out, output, { flag: 'wx' });
    console.error('Saved ' + v.out);
  } else process.stdout.write(output);
}
main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
