import {
  RestClient,
  type PerpMeta,
  type ResolvedAsset,
  type SpotMeta,
  type SpotToken,
} from '@siebly/hyperliquid-api';

import { readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { parseArgs } from 'node:util';

type Scalar = string | number | boolean | null;
type Row = { [key: string]: Scalar };

interface Result {
  data: unknown;
  rows: Row[];
  incomplete: boolean;
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    dex: { type: 'string' },
    coins: { type: 'string' },
    coin: { type: 'string' },
    search: { type: 'string' },
    category: { type: 'string' },
    price: { type: 'string' },
    size: { type: 'string' },
    notional: { type: 'string' },
    limit: { type: 'string' },
    hours: { type: 'string' },
    threshold: { type: 'string' },
    seconds: { type: 'string' },
    file: { type: 'string' },
    port: { type: 'string' },
    format: { type: 'string' },
    out: { type: 'string' },
    includeDelisted: { type: 'boolean' },
    testnet: { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h' },
  },
});

type Option = keyof typeof values;

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function integer(
  name: Option,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = values[name];
  if (raw === undefined) return fallback;
  const n = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(
      '--' + name + ' must be an integer from ' + min + ' to ' + max,
    );
  }
  return n;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function csvCell(value: Scalar | undefined): string {
  if (value === null || value === undefined) return '';
  let text = String(value);
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = "'" + text;
  return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}

function formatResult(result: Result, format: string): string {
  if (format === 'json') return JSON.stringify(result.data, null, 2) + '\n';
  const columns = [...new Set(result.rows.flatMap((r) => Object.keys(r)))];
  if (format === 'csv') {
    if (!columns.length) return '';
    return (
      [
        columns.join(','),
        ...result.rows.map((r) => columns.map((c) => csvCell(r[c])).join(',')),
      ].join('\n') + '\n'
    );
  }
  if (!columns.length) return 'No matching rows.\n';
  const table = [
    columns,
    ...result.rows.map((r) =>
      columns.map((c) => {
        const v = r[c];
        return v === null || v === undefined
          ? ''
          : typeof v === 'number'
            ? String(Number(v.toPrecision(9)))
            : String(v);
      }),
    ),
  ];
  const widths = columns.map((_, i) =>
    Math.max(...table.map((r) => (r[i] ?? '').length)),
  );
  return (
    table
      .map((r) =>
        r
          .map((v, i) => v.padEnd(widths[i] ?? 0))
          .join('  ')
          .trimEnd(),
      )
      .join('\n') + '\n'
  );
}

interface Failure {
  source: string;
  error: string;
}

function resultOf(
  data: Record<string, unknown>,
  rows: Row[],
  errors: Failure[] = [],
): Result {
  return {
    data: {
      environment: values.testnet ? 'testnet' : 'mainnet',
      capturedAt: new Date().toISOString(),
      ...data,
      errors,
      rows,
    },
    rows,
    incomplete: errors.length > 0,
  };
}

async function saveJson(file: string, data: unknown): Promise<void> {
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temp, JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });
    await rename(temp, file);
  } catch (error) {
    await unlink(temp).catch(() => undefined);
    throw error;
  }
}

async function loadJson(file: string): Promise<unknown | undefined> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as unknown;
  } catch (error) {
    if (record(error) && error.code === 'ENOENT') return undefined;
    throw error;
  }
}

const client = new RestClient(
  { testnet: values.testnet ?? false },
  { timeout: 10_000 },
);

interface Pair {
  key: string;
  symbol: string;
  coin: string;
  type: 'perpetual' | 'hip3' | 'spot';
  dex: string;
  base: string;
  quote: string;
  szDecimals: number;
  maxPriceDecimals: number;
  maxLeverage: number | null;
  marginMode: string | null;
  delisted: boolean;
  category: string | null;
  tokenId: string | null;
  evmContract: string | null;
  displayName: string | null;
  keywords: string[];
}

async function loadPairs(
  selection: string,
): Promise<{ pairs: Pair[]; errors: Failure[] }> {
  const spot: SpotMeta = await client.getSpotMetadata();
  const tokens = new Map<number, SpotToken>(
    spot.tokens.map((t) => [t.index, t]),
  );
  const pairs: Pair[] = [];
  const errors: Failure[] = [];

  if (selection === 'all' || selection === 'spot') {
    for (const p of spot.universe) {
      const base = tokens.get(p.tokens[0]);
      const quote = tokens.get(p.tokens[1]);
      if (!base || !quote) {
        errors.push({ source: p.name, error: 'Missing Spot token metadata' });
        continue;
      }
      const szDecimals = base.szDecimals;
      pairs.push({
        key: 'spot:' + p.name,
        symbol: base.name + '/' + quote.name,
        coin: p.name,
        type: 'spot',
        dex: 'spot',
        base: base.name,
        quote: quote.name,
        szDecimals,
        maxPriceDecimals: Math.max(0, 8 - szDecimals),
        maxLeverage: null,
        marginMode: null,
        delisted: false,
        category: null,
        tokenId: base.tokenId,
        evmContract: base.evmContract?.address ?? null,
        displayName: base.fullName,
        keywords: [],
      });
    }
  }

  if (selection !== 'spot') {
    const dexs =
      selection === 'all'
        ? (await client.getPerpDexs()).map((d) => (d ? d.name : ''))
        : [selection === 'main' ? '' : selection];
    for (let i = 0; i < dexs.length; i += 3) {
      const batch = dexs.slice(i, i + 3);
      const results = await Promise.allSettled(
        batch.map(async (dex) => {
          const meta: PerpMeta = await client.getPerpMetadata(
            dex ? { dex } : {},
          );
          if (dex && !meta.universe.length) {
            throw new Error('No perpetual markets found for DEX ' + dex);
          }
          const quote =
            tokens.get(meta.collateralToken)?.name ??
            String(meta.collateralToken);
          return meta.universe.map(
            (a): Pair => ({
              key: 'perp:' + (dex || 'main') + ':' + a.name,
              symbol: a.name,
              coin: a.name,
              type: dex ? 'hip3' : 'perpetual',
              dex: dex || 'main',
              base: a.name.includes(':')
                ? a.name.slice(a.name.indexOf(':') + 1)
                : a.name,
              quote,
              szDecimals: a.szDecimals,
              maxPriceDecimals: Math.max(0, 6 - a.szDecimals),
              maxLeverage: a.maxLeverage,
              marginMode:
                a.marginMode ??
                (a.onlyIsolated ? 'noCross' : 'cross or isolated'),
              delisted: a.isDelisted === true,
              category: null,
              tokenId: null,
              evmContract: null,
              displayName: null,
              keywords: [],
            }),
          );
        }),
      );
      results.forEach((r, j) => {
        if (r.status === 'fulfilled') pairs.push(...r.value);
        else
          errors.push({ source: batch[j] || 'main', error: message(r.reason) });
      });
    }
  }
  if (!pairs.length) {
    throw new Error(
      errors.length
        ? errors.map((e) => e.source + ': ' + e.error).join('; ')
        : 'No Hyperliquid trading pairs found',
    );
  }
  return { pairs, errors };
}

function row(p: Pair): Row {
  return {
    symbol: p.symbol,
    coin: p.coin,
    type: p.type,
    dex: p.dex,
    base: p.base,
    quoteOrCollateral: p.quote,
    status: p.delisted ? 'delisted' : 'listed',
    szDecimals: p.szDecimals,
    sizeIncrement: decimalString(1n, p.szDecimals),
    maxPriceDecimals: p.maxPriceDecimals,
    maxLeverage: p.maxLeverage,
    marginMode: p.marginMode,
    category: p.category,
  };
}

async function annotate(pairs: Pair[], errors: Failure[]): Promise<void> {
  try {
    const annotations = new Map(await client.getConcisePerpAnnotations());
    for (const p of pairs) {
      if (p.type === 'spot') continue;
      const a = annotations.get(p.coin);
      if (a) {
        p.category = a.category;
        p.displayName = a.displayName ?? null;
        p.keywords = a.keywords ?? [];
      }
    }
  } catch (error) {
    errors.push({ source: 'categories', error: message(error) });
  }
}

async function listPairs(search: boolean): Promise<Result> {
  const selection = values.dex ?? 'all';
  const limit = integer('limit', 50, 1, 5000);
  if (search && !values.search?.trim()) throw new Error('Supply --search');
  const { pairs, errors } = await loadPairs(selection);
  if (selection !== 'spot') {
    await annotate(pairs, errors);
  }
  let filtered = pairs.filter((p) => values.includeDelisted || !p.delisted);
  if (values.category !== undefined) {
    const category = values.category.toLowerCase();
    filtered = filtered.filter((p) => p.category?.toLowerCase() === category);
  }
  if (search) {
    const q = (values.search ?? '').trim().toLowerCase();
    const fields = (p: Pair): string[] =>
      [
        p.symbol,
        p.coin,
        p.base,
        p.displayName ?? '',
        p.tokenId ?? '',
        p.evmContract ?? '',
        ...p.keywords,
      ].map((x) => x.toLowerCase());
    filtered = filtered.filter((p) => fields(p).some((f) => f.includes(q)));
    const score = (p: Pair): number => {
      if (fields(p).includes(q)) return 0;
      return fields(p).some((f) => f.startsWith(q)) ? 1 : 2;
    };
    filtered.sort((a, b) => score(a) - score(b));
  }
  return resultOf(
    {
      dex: selection,
      matching: filtered.length,
      counts: {
        perpetual: filtered.filter((p) => p.type === 'perpetual').length,
        hip3: filtered.filter((p) => p.type === 'hip3').length,
        spot: filtered.filter((p) => p.type === 'spot').length,
      },
    },
    filtered.slice(0, limit).map(row),
    errors,
  );
}

interface Decimal {
  units: bigint;
  scale: number;
}

function parseDecimal(raw: string | undefined, name: string): Decimal {
  if (
    raw === undefined ||
    !/^(0|[1-9]\d*)(\.\d+)?$/.test(raw) ||
    raw.length > 40
  ) {
    throw new Error('--' + name + ' must be a positive plain decimal number');
  }
  const [whole = '0', fraction = ''] = raw.split('.');
  const units = BigInt(whole + fraction);
  if (units <= 0n) throw new Error('--' + name + ' must be greater than zero');
  return { units, scale: fraction.length };
}

function decimalString(units: bigint, scale: number): string {
  const digits = units.toString().padStart(scale + 1, '0');
  if (scale === 0) return digits;
  const whole = digits.slice(0, -scale);
  const fraction = digits.slice(-scale).replace(/0+$/, '');
  return fraction ? whole + '.' + fraction : whole;
}

function power(n: number): bigint {
  return 10n ** BigInt(n);
}

function rescaleFloor(
  d: Decimal,
  scale: number,
): { units: bigint; exact: boolean } {
  const common = Math.max(d.scale, scale);
  const numerator = d.units * power(common - d.scale);
  const denominator = power(common - scale);
  return {
    units: numerator / denominator,
    exact: numerator % denominator === 0n,
  };
}

function roundPrice(
  price: Decimal,
  maxDecimals: number,
  mode: 'down' | 'up',
): string {
  const text = decimalString(price.units, price.scale);
  const [whole = '0', fraction = ''] = text.split('.');
  let exponent: number;
  if (whole !== '0') exponent = whole.length - 1;
  else {
    const first = fraction.search(/[1-9]/);
    exponent = -(first + 1);
  }
  const scale = Math.max(0, Math.min(maxDecimals, 4 - exponent));
  const common = Math.max(scale, price.scale);
  const numerator = price.units * power(common - price.scale);
  const denominator = power(common - scale);
  const down = numerator / denominator;
  const up = numerator % denominator === 0n ? down : down + 1n;
  return decimalString(mode === 'up' ? up : down, scale);
}

async function resolvePair(): Promise<{ resolved: ResolvedAsset; pair: Pair }> {
  const input = values.coin ?? 'BTC';
  const resolved = await client.resolveAsset(input);
  const coin = await client.nameToCoin(input);
  let selection = 'main';
  if (resolved.kind === 'spot') selection = 'spot';
  else if (resolved.kind === 'hip3') {
    const name = coin.includes(':') ? coin : resolved.canonicalName;
    selection = name.slice(0, name.indexOf(':'));
  } else if (resolved.kind !== 'perp') {
    throw new Error('Use a perpetual or Spot market');
  }
  const { pairs } = await loadPairs(selection);
  const pair =
    pairs.find((p) => p.coin === coin) ??
    pairs.find(
      (p) => p.symbol === input || p.symbol === resolved.canonicalName,
    );
  if (!pair) throw new Error('Unknown market: ' + input);
  return { resolved, pair };
}

async function detail(round: boolean): Promise<Result> {
  const { resolved, pair } = await resolvePair();
  if (!round) {
    const errors: Failure[] = [];
    if (pair.type !== 'spot') await annotate([pair], errors);
    return resultOf(
      {},
      [
        {
          ...row(pair),
          assetId: resolved.assetId,
          canonicalName: resolved.canonicalName,
          tokenId: pair.tokenId,
          evmContract: pair.evmContract,
        },
      ],
      errors,
    );
  }
  if (pair.delisted) throw new Error('Market is delisted: ' + pair.symbol);
  if ((values.size === undefined) === (values.notional === undefined)) {
    throw new Error('Supply exactly one of --size or --notional');
  }
  const price = parseDecimal(values.price, 'price');
  const lower = roundPrice(price, pair.maxPriceDecimals, 'down');
  const upper = roundPrice(price, pair.maxPriceDecimals, 'up');
  let size: Decimal;
  let sizeString: string;
  if (values.size !== undefined) {
    size = parseDecimal(values.size, 'size');
    sizeString = decimalString(
      rescaleFloor(size, pair.szDecimals).units,
      pair.szDecimals,
    );
  } else {
    const notional = parseDecimal(values.notional, 'notional');
    if (lower === '0') throw new Error('Price rounds down to zero');
    const buy = parseDecimal(lower, 'price');
    // notional / lower price, in units of the market's size increment.
    const numerator =
      notional.units * power(buy.scale) * power(pair.szDecimals);
    const denominator = buy.units * power(notional.scale);
    sizeString = decimalString(numerator / denominator, pair.szDecimals);
  }
  if (sizeString === '0' || lower === '0') {
    throw new Error('Price or size rounds down to zero');
  }
  const roundedSize = parseDecimal(sizeString, 'size');
  const lowerDecimal = parseDecimal(lower, 'price');
  const orderValue = decimalString(
    roundedSize.units * lowerDecimal.units,
    roundedSize.scale + lowerDecimal.scale,
  );
  const originalPrice = decimalString(price.units, price.scale);
  return resultOf({}, [
    {
      symbol: pair.symbol,
      assetId: resolved.assetId,
      inputPrice: values.price ?? '',
      buyPrice: lower,
      sellPrice: upper,
      priceValid: originalPrice === lower,
      size: sizeString,
      buyOrderValue: orderValue,
    },
  ]);
}

interface Snapshot {
  version: 1;
  environment: string;
  dex: string;
  capturedAt: string;
  pairs: Row[];
}

function tracked(p: Pair): Row {
  return {
    key: p.key,
    symbol: p.symbol,
    type: p.type,
    status: p.delisted ? 'delisted' : 'listed',
    szDecimals: p.szDecimals,
    maxLeverage: p.maxLeverage,
    marginMode: p.marginMode,
  };
}

async function changes(): Promise<Result> {
  const selection = values.dex ?? 'all';
  const file =
    values.file ??
    'hyperliquid-pairs-' + (values.testnet ? 'testnet' : 'mainnet') + '.json';
  if (values.out === file)
    throw new Error('--out and --file must be different');
  const previous = await loadJson(file);
  const environment = values.testnet ? 'testnet' : 'mainnet';
  let old: Row[] | undefined;
  if (previous !== undefined) {
    if (
      !record(previous) ||
      previous.version !== 1 ||
      previous.environment !== environment ||
      previous.dex !== selection ||
      !Array.isArray(previous.pairs) ||
      !previous.pairs.every(record)
    ) {
      throw new Error(
        'Snapshot file does not match this environment and DEX selection',
      );
    }
    old = previous.pairs as Row[];
  }
  const { pairs, errors } = await loadPairs(selection);
  if (errors.length) {
    throw new Error(
      'Snapshot not changed because some markets could not be read: ' +
        errors.map((e) => e.source + ': ' + e.error).join('; '),
    );
  }
  const current = pairs.map(tracked);
  const rows: Row[] = [];
  if (old) {
    const before = new Map(old.map((p) => [String(p.key), p]));
    const after = new Map(current.map((p) => [String(p.key), p]));
    for (const [key, p] of after) {
      const prev = before.get(key);
      if (!prev) {
        rows.push({
          change: 'added',
          symbol: p.symbol ?? null,
          type: p.type ?? null,
          field: null,
          before: null,
          after: p.status ?? null,
        });
        continue;
      }
      for (const field of [
        'symbol',
        'status',
        'szDecimals',
        'maxLeverage',
        'marginMode',
      ]) {
        if ((prev[field] ?? null) !== (p[field] ?? null)) {
          let change = 'changed';
          if (field === 'status')
            change = p.status === 'delisted' ? 'delisted' : 'relisted';
          rows.push({
            change,
            symbol: p.symbol ?? null,
            type: p.type ?? null,
            field,
            before: prev[field] ?? null,
            after: p[field] ?? null,
          });
        }
      }
    }
    for (const [key, p] of before) {
      if (!after.has(key)) {
        rows.push({
          change: 'removed',
          symbol: p.symbol ?? null,
          type: p.type ?? null,
          field: 'status',
          before: p.status ?? null,
          after: null,
        });
      }
    }
  }
  const snapshot: Snapshot = {
    version: 1,
    environment,
    dex: selection,
    capturedAt: new Date().toISOString(),
    pairs: current,
  };
  await saveJson(file, snapshot);
  return resultOf(
    {
      file,
      initialSnapshot: old === undefined,
      trackedPairs: current.length,
    },
    rows,
  );
}

const COMMANDS: Record<string, Option[]> = {
  list: ['dex', 'category', 'limit', 'includeDelisted'],
  search: ['dex', 'category', 'search', 'limit', 'includeDelisted'],
  resolve: ['coin'],
  round: ['coin', 'price', 'size', 'notional'],
  changes: ['dex', 'file'],
  serve: ['dex', 'port', 'seconds'],
};

async function execute(command: string): Promise<Result> {
  switch (command) {
    case 'list':
      return listPairs(false);
    case 'search':
      return listPairs(true);
    case 'resolve':
      return detail(false);
    case 'round':
      return detail(true);
    case 'changes':
      return changes();
    default:
      throw new Error('Unknown command: ' + command);
  }
}

const RESOURCE = '/pairs';

async function snapshotForServer(selection: string): Promise<Result> {
  const { pairs, errors } = await loadPairs(selection);
  return resultOf({}, pairs.filter((p) => !p.delisted).map(row), errors);
}
const DEFAULT_COMMAND = 'list';

async function serve(): Promise<void> {
  const port = integer('port', 8787, 1024, 65535);
  const seconds = integer('seconds', 600, 1, 86400);
  const selection = values.dex ?? 'main';
  let cache: { at: number; data: Promise<Result> } | undefined;
  const get = (): Promise<Result> => {
    if (!cache || Date.now() - cache.at > 5_000) {
      const data = snapshotForServer(selection);
      cache = { at: Date.now(), data };
      data.catch(() => {
        if (cache?.data === data) cache = undefined;
      });
    }
    return cache.data;
  };
  const server = createServer(async (req, res) => {
    const send = (status: number, body: unknown): void => {
      res.writeHead(status, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      });
      res.end(JSON.stringify(body));
    };
    if (req.method !== 'GET') {
      send(405, { error: 'Use GET' });
      return;
    }
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1:' + port);
      if (url.pathname !== RESOURCE) {
        send(404, { error: 'Not found' });
        return;
      }
      const limitText = url.searchParams.get('limit') ?? '50';
      const limit = Number(limitText);
      if (
        !limitText.trim() ||
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > 500
      ) {
        send(400, { error: 'limit must be an integer from 1 to 500' });
        return;
      }
      const result = await get();
      if (result.incomplete) {
        send(503, { error: 'Some Hyperliquid markets could not be read' });
        return;
      }
      const coin = url.searchParams.get('coin');
      const rows = result.rows.filter(
        (r) => coin === null || r.coin === coin || r.symbol === coin,
      );
      send(200, {
        environment: values.testnet ? 'testnet' : 'mainnet',
        capturedAt: (result.data as { capturedAt: string }).capturedAt,
        dex: selection,
        matching: rows.length,
        rows: rows.slice(0, limit),
      });
    } catch (error) {
      send(502, { error: message(error) });
    }
  });
  await new Promise<void>((resolve, reject) => {
    const stop = (): void => {
      clearTimeout(timer);
      process.removeListener('SIGINT', stop);
      process.removeListener('SIGTERM', stop);
      server.close();
      server.closeAllConnections();
      resolve();
    };
    const timer = setTimeout(stop, seconds * 1000);
    server.once('error', (error) => {
      clearTimeout(timer);
      process.removeListener('SIGINT', stop);
      process.removeListener('SIGTERM', stop);
      reject(error);
    });
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    server.listen(port, '127.0.0.1', () => {
      console.error('Listening on http://127.0.0.1:' + port + RESOURCE);
    });
  });
}

async function main(): Promise<void> {
  const usage =
    Object.entries(COMMANDS)
      .map(([cmd, opts]) => cmd + ': ' + opts.map((o) => '--' + o).join(' '))
      .join('\n') +
    '\nGlobal: --testnet. Output: --format json|csv|table, --out';
  if (values.help) {
    console.log(usage);
    return;
  }
  const command = positionals[0] ?? DEFAULT_COMMAND;
  if (
    positionals.length > 1 ||
    !Object.prototype.hasOwnProperty.call(COMMANDS, command)
  ) {
    throw new Error(usage);
  }
  const allowed = new Set<string>([
    ...(COMMANDS[command] ?? []),
    'testnet',
    'help',
  ]);
  if (command !== 'stream' && command !== 'serve') {
    allowed.add('format');
    allowed.add('out');
  }
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined && key !== 'testnet' && !allowed.has(key)) {
      throw new Error('--' + key + ' is not available for ' + command);
    }
  }
  if (command === 'serve') return serve();
  const format = values.format ?? 'json';
  if (!['json', 'csv', 'table'].includes(format)) {
    throw new Error('--format must be json, csv or table');
  }
  const result = await execute(command);
  const output = formatResult(result, format);
  if (values.out !== undefined) {
    await writeFile(values.out, output, { flag: 'wx' });
  } else {
    process.stdout.write(output);
  }
  if (format !== 'json' || values.out !== undefined) {
    for (const e of (result.data as { errors: Failure[] }).errors) {
      console.error(e.source + ': ' + e.error);
    }
  }
  if (result.incomplete) process.exitCode = 2;
}

main().catch((error: unknown) => {
  console.error(message(error));
  process.exitCode = 1;
});
