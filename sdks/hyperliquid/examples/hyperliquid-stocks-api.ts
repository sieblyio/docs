import { open, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import {
  RestClient,
  type Candle,
  type PerpAnnotation,
  type PerpConciseAnnotationInfo,
} from '@siebly/hyperliquid-api';

const { values: v, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    category: { type: 'string', default: 'stocks' },
    search: { type: 'string' },
    dex: { type: 'string' },
    ticker: { type: 'string' },
    coin: { type: 'string' },
    sort: { type: 'string', default: 'volume' },
    limit: { type: 'string', default: '20' },
    'min-volume': { type: 'string', default: '0' },
    days: { type: 'string', default: '30' },
    interval: { type: 'string', default: '60' },
    count: { type: 'string', default: '10' },
    port: { type: 'string', default: '8788' },
    seconds: { type: 'string', default: '600' },
    format: { type: 'string', default: 'json' },
    out: { type: 'string' },
    previous: { type: 'string' },
    testnet: { type: 'boolean', default: false },
    help: { type: 'boolean', default: false },
  },
});

interface Market {
  coin: string;
  dex: string;
  ticker: string;
  category: string;
  displayName: string;
  keywords: string[];
  markPrice: number;
  oraclePrice: number;
  midPrice: number | null;
  previousDayPrice: number | null;
  change24hPercent: number | null;
  volume24h: number;
  openInterest: number;
  openInterestValue: number;
  fundingRate: number;
  premiumPercent: number | null;
  maxLeverage: number;
}
interface Snapshot {
  version: 1;
  network: 'mainnet' | 'testnet';
  retrievedAt: string;
  dex: string | null;
  markets: Market[];
  errors: Array<{ dex: string; error: string }>;
}
interface Filter {
  category: string;
  search?: string;
  minVolume: number;
  sort: string;
  limit: number;
}

const testnet = v.testnet ?? false;
const client = new RestClient({ testnet }, { timeout: 15_000 });
const sorts = [
  'volume',
  'open-interest',
  'gainers',
  'losers',
  'funding',
  'price',
  'name',
];

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
function numeric(value: string | null | undefined): number | null {
  if (value === undefined || value === null || value.trim() === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}
function required(value: string, name: string): number {
  const n = numeric(value);
  if (n === null) throw new Error('Hyperliquid returned an invalid ' + name);
  return n;
}
function option(
  value: string,
  name: string,
  min: number,
  max: number,
  whole = true,
): number {
  const n = numeric(value);
  if (n === null || n < min || n > max || (whole && !Number.isInteger(n))) {
    throw new Error(
      '--' +
        name +
        ' must be ' +
        (whole ? 'a number' : 'a numeric value') +
        ' from ' +
        min +
        ' to ' +
        max,
    );
  }
  return n;
}

function categoryName(value: string): string {
  const c = value.trim().toLowerCase();
  if (['stock', 'stocks', 'equities', 'equity'].includes(c)) return 'stocks';
  if (['commodity', 'commodities'].includes(c)) return 'commodities';
  if (['index', 'indices'].includes(c)) return 'indices';
  if (['forex', 'fx'].includes(c)) return 'fx';
  return c || 'uncategorised';
}

function splitCoin(coin: string): { dex: string; ticker: string } {
  const i = coin.indexOf(':');
  return i < 0
    ? { dex: '', ticker: coin }
    : { dex: coin.slice(0, i), ticker: coin.slice(i + 1) };
}

async function snapshot(): Promise<Snapshot> {
  const [categories, annotations]: [
    Awaited<ReturnType<RestClient['getPerpCategories']>>,
    Awaited<ReturnType<RestClient['getConcisePerpAnnotations']>>,
  ] = await Promise.all([
    client.getPerpCategories(),
    client.getConcisePerpAnnotations(),
  ]);
  const categoryByCoin = new Map(
    categories.map(([coin, category]) => [coin, categoryName(category)]),
  );
  const annotationByCoin = new Map<string, PerpConciseAnnotationInfo>(
    annotations,
  );
  const dexes = [
    ...new Set(
      [...categoryByCoin.keys(), ...annotationByCoin.keys()].map(
        (coin) => splitCoin(coin).dex,
      ),
    ),
  ].filter(
    (dex) => v.dex === undefined || dex === (v.dex === 'main' ? '' : v.dex),
  );
  const markets: Market[] = [];
  const errors: Snapshot['errors'] = [];

  for (const dex of dexes) {
    try {
      const [meta, contexts] = await client.getPerpAssetContexts(
        dex ? { dex } : {},
      );
      meta.universe.forEach((asset, i) => {
        if (asset.isDelisted) return;
        const annotation = annotationByCoin.get(asset.name);
        const category =
          categoryByCoin.get(asset.name) ??
          (annotation ? categoryName(annotation.category) : undefined);
        if (category === undefined) return;
        const context = contexts[i];
        if (!context)
          throw new Error('Missing market context for ' + asset.name);
        const parts = splitCoin(asset.name);
        const mark = required(context.markPx, 'mark price');
        const previous = numeric(context.prevDayPx);
        const interest = required(context.openInterest, 'open interest');
        const premium = numeric(context.premium);
        markets.push({
          coin: asset.name,
          dex,
          ticker: parts.ticker,
          category,
          displayName: annotation?.displayName ?? parts.ticker,
          keywords: annotation?.keywords ?? [],
          markPrice: mark,
          oraclePrice: required(context.oraclePx, 'oracle price'),
          midPrice: numeric(context.midPx),
          previousDayPrice: previous,
          change24hPercent:
            previous !== null && previous > 0
              ? (mark / previous - 1) * 100
              : null,
          volume24h: required(context.dayNtlVlm, 'volume'),
          openInterest: interest,
          openInterestValue: interest * mark,
          fundingRate: required(context.funding, 'funding rate'),
          premiumPercent: premium === null ? null : premium * 100,
          maxLeverage: asset.maxLeverage,
        });
      });
    } catch (error) {
      errors.push({ dex, error: errorText(error) });
    }
  }
  return {
    version: 1,
    network: testnet ? 'testnet' : 'mainnet',
    retrievedAt: new Date().toISOString(),
    dex: v.dex ?? null,
    markets,
    errors,
  };
}

function filterMarkets(markets: Market[], f: Filter): Market[] {
  const category = categoryName(f.category);
  if (!sorts.includes(f.sort))
    throw new Error('--sort must be one of: ' + sorts.join(', '));
  const search = f.search?.trim().toLowerCase();
  const rank = (m: Market): number => {
    switch (f.sort) {
      case 'open-interest':
        return m.openInterestValue;
      case 'gainers':
        return m.change24hPercent ?? -Infinity;
      case 'losers':
        return m.change24hPercent === null ? -Infinity : -m.change24hPercent;
      case 'funding':
        return Math.abs(m.fundingRate);
      case 'price':
        return m.markPrice;
      case 'name':
        return 0;
      default:
        return m.volume24h;
    }
  };
  return markets
    .filter((m) => {
      if (category !== 'all' && m.category !== category) return false;
      if (m.volume24h < f.minVolume) return false;
      if (
        search &&
        ![m.coin, m.ticker, m.displayName, ...m.keywords].some((s) =>
          s.toLowerCase().includes(search),
        )
      )
        return false;
      return true;
    })
    .sort((a, b) => {
      const x = rank(a),
        y = rank(b);
      return x === y ? a.coin.localeCompare(b.coin) : x > y ? -1 : 1;
    })
    .slice(0, f.limit);
}

function categories(markets: Market[]) {
  const result = new Map<
    string,
    {
      category: string;
      markets: number;
      volume24h: number;
      openInterestValue: number;
      advancers: number;
      decliners: number;
    }
  >();
  for (const m of markets) {
    const row = result.get(m.category) ?? {
      category: m.category,
      markets: 0,
      volume24h: 0,
      openInterestValue: 0,
      advancers: 0,
      decliners: 0,
    };
    row.markets++;
    row.volume24h += m.volume24h;
    row.openInterestValue += m.openInterestValue;
    if ((m.change24hPercent ?? 0) > 0) row.advancers++;
    if ((m.change24hPercent ?? 0) < 0) row.decliners++;
    result.set(m.category, row);
  }
  return [...result.values()].sort((a, b) => b.volume24h - a.volume24h);
}

function compare(markets: Market[], ticker: string) {
  const matches = markets
    .filter((m) => m.ticker.toLowerCase() === ticker.toLowerCase())
    .sort((a, b) => b.volume24h - a.volume24h);
  if (!matches.length)
    throw new MissingError(
      'No categorised Hyperliquid market for ticker ' + ticker,
    );
  const reference = matches[0]!;
  return matches.map((m) => ({
    ...m,
    referenceCoin: reference.coin,
    differenceFromReferencePercent:
      reference.markPrice > 0
        ? (m.markPrice / reference.markPrice - 1) * 100
        : null,
  }));
}

class MissingError extends Error {}

function findMarket(markets: Market[], coin: string): Market {
  const candidates = markets.filter(
    (m) => m.coin.toLowerCase() === coin.toLowerCase(),
  );
  if (candidates.length === 1) return candidates[0]!;
  if (!coin.includes(':')) {
    const matches = markets
      .filter((m) => m.ticker.toLowerCase() === coin.toLowerCase())
      .sort((a, b) => b.volume24h - a.volume24h);
    if (matches[0]) return matches[0];
  }
  throw new MissingError(
    'No active categorised Hyperliquid market named ' + coin,
  );
}

async function details(s: Snapshot, coin: string) {
  const market = findMarket(s.markets, coin);
  const days = option(v.days!, 'days', 1, 365);
  const end = Date.now();
  const [annotation, candles, book]: [
    PerpAnnotation | null,
    Candle[],
    Awaited<ReturnType<RestClient['getOrderBook']>>,
  ] = await Promise.all([
    client.getPerpAnnotation({ coin: market.coin }),
    client.getCandles({
      coin: market.coin,
      interval: '1d',
      startTime: end - days * 86_400_000,
      endTime: end,
    }),
    client.getOrderBook({ coin: market.coin }),
  ]);
  const bid = numeric(book.levels[0][0]?.px);
  const ask = numeric(book.levels[1][0]?.px);
  const closed = candles.filter((c) => c.T < end).sort((a, b) => a.t - b.t);
  return {
    network: s.network,
    retrievedAt: s.retrievedAt,
    market,
    description: annotation?.description ?? null,
    bid,
    ask,
    spreadPercent:
      bid !== null && ask !== null && bid + ask > 0
        ? ((ask - bid) / ((ask + bid) / 2)) * 100
        : null,
    candles: closed.map((c) => ({
      time: new Date(c.t).toISOString(),
      open: Number(c.o),
      high: Number(c.h),
      low: Number(c.l),
      close: Number(c.c),
      volume: Number(c.v),
      trades: c.n,
    })),
  };
}

function changes(before: Snapshot, after: Snapshot, category: string) {
  const old = new Map(before.markets.map((m) => [m.coin, m]));
  const current = new Map(after.markets.map((m) => [m.coin, m]));
  const failed = new Set([...before.errors, ...after.errors].map((e) => e.dex));
  const coins = [...new Set([...old.keys(), ...current.keys()])].sort();
  const result: Array<Record<string, string | number | null>> = [];
  for (const coin of coins) {
    const a = old.get(coin),
      b = current.get(coin);
    const m = b ?? a!;
    if (
      category !== 'all' &&
      m.category !== category &&
      a?.category !== category
    )
      continue;
    if (failed.has(m.dex)) continue;
    if (
      !a ||
      !b ||
      a.category !== b.category ||
      a.markPrice !== b.markPrice ||
      a.openInterest !== b.openInterest ||
      a.fundingRate !== b.fundingRate
    ) {
      result.push({
        coin,
        change: !a
          ? 'added'
          : !b
            ? 'removed'
            : a.category !== b.category
              ? 'category-changed'
              : 'updated',
        previousCategory: a?.category ?? null,
        category: b?.category ?? null,
        previousPrice: a?.markPrice ?? null,
        price: b?.markPrice ?? null,
        priceChangePercent:
          a && b && a.markPrice > 0
            ? (b.markPrice / a.markPrice - 1) * 100
            : null,
        openInterestChange: a && b ? b.openInterest - a.openInterest : null,
        fundingRate: b?.fundingRate ?? null,
      });
    }
  }
  return result;
}

async function readSnapshot(path: string): Promise<Snapshot> {
  const data: unknown = JSON.parse(await readFile(path, 'utf8'));
  if (typeof data !== 'object' || data === null)
    throw new Error('Invalid snapshot file');
  const s = data as Partial<Snapshot>;
  if (
    s.version !== 1 ||
    !Array.isArray(s.markets) ||
    !Array.isArray(s.errors) ||
    !['mainnet', 'testnet'].includes(String(s.network)) ||
    typeof s.retrievedAt !== 'string'
  ) {
    throw new Error('Use a JSON snapshot created by the snapshot command');
  }
  return s as Snapshot;
}

function csv(rows: object[]): string {
  if (!rows.length) return '';
  const keys = Object.keys(rows[0]!);
  const cell = (value: unknown): string => {
    if (value === null || value === undefined) return '';
    const s = Array.isArray(value) ? value.join('; ') : String(value);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  return (
    [
      keys.join(','),
      ...rows.map((r) =>
        keys.map((k) => cell((r as Record<string, unknown>)[k])).join(','),
      ),
    ].join('\n') + '\n'
  );
}

async function output(rows: object[], summary?: unknown): Promise<void> {
  const format = v.format;
  const data = summary === undefined ? rows : summary;
  const text =
    format === 'csv' ? csv(rows) : JSON.stringify(data, null, 2) + '\n';
  if (v.out) await writeFile(v.out, text, { flag: 'wx' });
  else if (format === 'table') console.table(rows);
  else process.stdout.write(text);
}

async function main(): Promise<void> {
  if (v.help) {
    console.log(
      'Usage: node program.mts categories|list|details|compare|snapshot|diff|watch|serve [options]',
    );
    return;
  }
  const command = positionals[0] ?? 'list';
  if (
    positionals.length > 1 ||
    ![
      'categories',
      'list',
      'details',
      'compare',
      'snapshot',
      'diff',
      'watch',
      'serve',
    ].includes(command)
  ) {
    throw new Error(
      'Use one command: categories, list, details, compare, snapshot, diff, watch or serve',
    );
  }
  if (!['json', 'csv', 'table'].includes(v.format!))
    throw new Error('--format must be json, csv or table');
  const filter: Filter = {
    category: categoryName(v.category!),
    minVolume: option(
      v['min-volume']!,
      'min-volume',
      0,
      Number.MAX_SAFE_INTEGER,
      false,
    ),
    sort: v.sort!,
    limit: option(v.limit!, 'limit', 1, 5000),
  };
  if (v.search !== undefined) filter.search = v.search;
  filterMarkets([], filter);
  option(v.days!, 'days', 1, 365);

  if (command === 'serve') {
    const port = option(v.port!, 'port', 1, 65535);
    const seconds = option(v.seconds!, 'seconds', 1, 86400);
    let cached: { expires: number; value: Promise<Snapshot> } | undefined;
    const getSnapshot = async (): Promise<Snapshot> => {
      if (!cached || cached.expires <= Date.now()) {
        const value = snapshot();
        cached = { expires: Date.now() + 30_000, value };
        value.then(
          (s) => {
            if (s.errors.length && cached?.value === value) cached = undefined;
          },
          () => {
            if (cached?.value === value) cached = undefined;
          },
        );
      }
      return cached.value;
    };
    const server = createServer(async (req, res) => {
      const send = (status: number, body: unknown) => {
        res.writeHead(status, {
          'Content-Type': 'application/json; charset=utf-8',
        });
        res.end(JSON.stringify(body));
      };
      if (req.method !== 'GET') {
        send(405, { error: 'Use GET' });
        return;
      }
      try {
        const url = new URL(req.url ?? '/', 'http://localhost');
        if (
          !['/categories', '/markets', '/compare', '/details'].includes(
            url.pathname,
          )
        ) {
          send(404, {
            error: 'Use /categories, /markets, /compare or /details',
          });
          return;
        }
        let f = filter;
        if (url.pathname === '/markets') {
          try {
            f = {
              category: url.searchParams.get('category') ?? filter.category,
              minVolume: option(
                url.searchParams.get('minVolume') ?? String(filter.minVolume),
                'min-volume',
                0,
                Number.MAX_SAFE_INTEGER,
                false,
              ),
              sort: url.searchParams.get('sort') ?? filter.sort,
              limit: option(
                url.searchParams.get('limit') ?? String(filter.limit),
                'limit',
                1,
                5000,
              ),
            };
            const search = url.searchParams.get('search') ?? filter.search;
            if (search !== undefined) f.search = search;
            filterMarkets([], f);
          } catch (e) {
            send(400, { error: errorText(e) });
            return;
          }
        }
        const ticker = url.searchParams.get('ticker');
        const coin = url.searchParams.get('coin');
        if (
          (url.pathname === '/compare' && !ticker) ||
          (url.pathname === '/details' && !coin)
        ) {
          send(400, {
            error:
              url.pathname === '/compare' ? 'Pass a ticker' : 'Pass a coin',
          });
          return;
        }
        const s = await getSnapshot();
        const base = {
          network: s.network,
          retrievedAt: s.retrievedAt,
          errors: s.errors,
        };
        if (url.pathname === '/categories')
          send(200, { ...base, categories: categories(s.markets) });
        else if (url.pathname === '/markets')
          send(200, { ...base, markets: filterMarkets(s.markets, f) });
        else if (url.pathname === '/compare')
          send(200, { ...base, markets: compare(s.markets, ticker!) });
        else send(200, await details(s, coin!));
      } catch (e) {
        if (!res.headersSent)
          send(e instanceof MissingError ? 404 : 502, { error: errorText(e) });
        else res.end();
      }
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => {
        server.removeListener('error', reject);
        resolve();
      });
    });
    console.error('Listening on http://localhost:' + port);
    await new Promise<void>((resolve) => {
      const stop = () => {
        clearTimeout(timer);
        process.removeListener('SIGINT', stop);
        process.removeListener('SIGTERM', stop);
        server.close(() => resolve());
        server.closeIdleConnections();
      };
      const timer = setTimeout(stop, seconds * 1000);
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
    });
    return;
  }

  const report = (s: Snapshot) => {
    for (const e of s.errors)
      console.error('Could not read DEX ' + (e.dex || 'main') + ': ' + e.error);
    if (s.errors.length) process.exitCode = 2;
  };

  if (command === 'watch') {
    const interval = option(v.interval!, 'interval', 15, 86400);
    const count = option(v.count!, 'count', 1, 10000);
    if (v.format !== 'json')
      throw new Error('watch streams JSON lines; leave --format as json');
    let previous = v.previous ? await readSnapshot(v.previous) : null;
    const controller = new AbortController();
    const stop = () => controller.abort();
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    try {
      const file = v.out ? await open(v.out, 'wx') : null;
      try {
        for (let i = 0; i < count && !controller.signal.aborted; i++) {
          let entry: object;
          try {
            if (
              previous &&
              (previous.network !== (testnet ? 'testnet' : 'mainnet') ||
                previous.dex !== (v.dex ?? null))
            ) {
              throw new Error(
                'The previous snapshot uses a different network or DEX selection',
              );
            }
            const current = await snapshot();
            report(current);
            if (previous) {
              const matches = new Set(
                filterMarkets(current.markets, { ...filter, limit: 5000 })
                  .concat(
                    filterMarkets(previous.markets, { ...filter, limit: 5000 }),
                  )
                  .map((m) => m.coin),
              );
              entry = {
                retrievedAt: current.retrievedAt,
                type: 'changes',
                changes: changes(previous, current, filter.category).filter(
                  (c) => matches.has(String(c.coin)),
                ),
                errors: current.errors,
              };
            } else {
              entry = {
                retrievedAt: current.retrievedAt,
                type: 'snapshot',
                markets: filterMarkets(current.markets, filter),
                errors: current.errors,
              };
            }
            if (previous && current.errors.length) {
              const failed = new Set(current.errors.map((e) => e.dex));
              current.markets.push(
                ...previous.markets.filter((m) => failed.has(m.dex)),
              );
            }
            previous = current;
          } catch (e) {
            process.exitCode = 1;
            entry = {
              retrievedAt: new Date().toISOString(),
              type: 'error',
              error: errorText(e),
            };
          }
          const line = JSON.stringify(entry) + '\n';
          if (file) await file.writeFile(line);
          else process.stdout.write(line);
          if (i + 1 < count) {
            try {
              await sleep(interval * 1000, undefined, {
                signal: controller.signal,
              });
            } catch (e) {
              if (!controller.signal.aborted) throw e;
            }
          }
        }
      } finally {
        await file?.close();
      }
    } finally {
      process.removeListener('SIGINT', stop);
      process.removeListener('SIGTERM', stop);
    }
    return;
  }

  if (command === 'details' && !v.coin)
    throw new Error('Pass --coin, for example --coin xyz:TSLA');
  if (command === 'compare' && !v.ticker)
    throw new Error('Pass --ticker, for example --ticker TSLA');
  if (command === 'diff' && !v.previous)
    throw new Error('Pass --previous with a saved JSON snapshot');
  if (command === 'snapshot' && (v.format !== 'json' || !v.out))
    throw new Error('snapshot requires --out and JSON format');
  const previous = command === 'diff' ? await readSnapshot(v.previous!) : null;
  if (
    previous &&
    (previous.network !== (testnet ? 'testnet' : 'mainnet') ||
      previous.dex !== (v.dex ?? null))
  ) {
    throw new Error(
      'Use the same network and --dex selection as the previous snapshot',
    );
  }
  const s = await snapshot();
  report(s);
  if (command === 'categories') await output(categories(s.markets));
  else if (command === 'list') await output(filterMarkets(s.markets, filter));
  else if (command === 'details') {
    const d = await details(s, v.coin!);
    await output(d.candles, d);
  } else if (command === 'compare') await output(compare(s.markets, v.ticker!));
  else if (command === 'snapshot') await output(s.markets, s);
  else if (command === 'diff') {
    const rows = changes(previous!, s, filter.category).slice(0, filter.limit);
    await output(rows);
  }
}

main().catch((error: unknown) => {
  console.error(errorText(error));
  process.exitCode = 1;
});
