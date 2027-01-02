import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import {
  RestClient,
  type Candle,
  type GetCandlesRequest,
} from '@siebly/hyperliquid-api';

const INTERVALS = {
  '5m': 300_000,
  '15m': 900_000,
  '1h': 3_600_000,
  '4h': 14_400_000,
  '1d': 86_400_000,
};
type Interval = keyof typeof INTERVALS;
type MarketType = 'perpetual' | 'hip3' | 'spot';
type Scalar = string | number | boolean | null;
type Row = { [key: string]: Scalar };

interface Market {
  coin: string;
  id: string;
  type: MarketType;
  dex: string;
  quote: string;
  price: number;
  change24hPercent: number | null;
  baseVolume24h: number;
  quoteVolume24h: number;
}

interface Bar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  trades: number;
}

interface Options {
  markets: string;
  coins: string;
  interval: string;
  limit: string;
  threshold: string;
  bins: string;
  'min-volume': string;
}

interface Result {
  data: unknown;
  rows: Row[];
  incomplete: boolean;
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    markets: { type: 'string', default: 'all' },
    coins: { type: 'string' },
    interval: { type: 'string', default: '1h' },
    limit: { type: 'string', default: '48' },
    threshold: { type: 'string', default: '2' },
    bins: { type: 'string', default: '10' },
    'min-volume': { type: 'string', default: '0' },
    format: { type: 'string', default: 'json' },
    out: { type: 'string' },
    testnet: { type: 'boolean', default: false },
    every: { type: 'string', default: '60' },
    count: { type: 'string', default: '10' },
    port: { type: 'string', default: '8787' },
    seconds: { type: 'string', default: '600' },
  },
});

const client = new RestClient(
  { testnet: values.testnet ?? false },
  { timeout: 10_000 },
);
const DEFAULT_COINS = 'BTC,ETH,HYPE';

function numeric(value: string | number, name: string): number {
  const n = value === '' ? NaN : Number(value);
  if (!Number.isFinite(n))
    throw new Error('Invalid Hyperliquid value for ' + name);
  return n;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function integer(
  value: string,
  name: string,
  min: number,
  max: number,
): number {
  const n = Number(value);
  if (!value.trim() || !Number.isInteger(n) || n < min || n > max) {
    throw new Error(
      '--' + name + ' must be an integer from ' + min + ' to ' + max,
    );
  }
  return n;
}

function nonnegative(value: string, name: string, zero: boolean): number {
  const n = Number(value);
  if (!value.trim() || !Number.isFinite(n) || n < 0 || (!zero && n === 0)) {
    throw new Error('Invalid --' + name + ' value');
  }
  return n;
}

function isInterval(value: string): value is Interval {
  return Object.prototype.hasOwnProperty.call(INTERVALS, value);
}

function coinList(value: string): string[] {
  const list = [...new Set(value.split(',').map((c) => c.trim()))];
  if (list.length > 10 || list.some((c) => !c)) {
    throw new Error('Use --coins with 1 to 10 comma-separated markets');
  }
  return list;
}

function sum(values: number[]): number {
  return values.reduce((a, b) => a + b, 0);
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const high = sorted[mid];
  if (high === undefined) return 0;
  return sorted.length % 2 ? high : ((sorted[mid - 1] ?? high) + high) / 2;
}

interface ResultMarkets {
  markets: Market[];
  errors: { market: string; error: string }[];
}

async function loadMarkets(selection: string): Promise<ResultMarkets> {
  const spot = await client.getSpotAssetContexts();
  const [spotMeta, spotContexts] = spot;
  const tokens = new Map(spotMeta.tokens.map((t) => [t.index, t.name]));
  const markets: Market[] = [];
  const errors: ResultMarkets['errors'] = [];

  if (selection === 'all' || selection === 'spot') {
    const contexts = new Map(spotContexts.map((c) => [c.coin, c]));
    for (const pair of spotMeta.universe) {
      const c = contexts.get(pair.name);
      if (!c) continue;
      const base = tokens.get(pair.tokens[0]) ?? String(pair.tokens[0]);
      const quote = tokens.get(pair.tokens[1]) ?? String(pair.tokens[1]);
      const price = numeric(c.markPx, 'markPx');
      const previous = numeric(c.prevDayPx, 'prevDayPx');
      markets.push({
        coin: base + '/' + quote,
        id: pair.name,
        type: 'spot',
        dex: 'spot',
        quote,
        price,
        change24hPercent:
          previous > 0 ? ((price - previous) / previous) * 100 : null,
        baseVolume24h: numeric(c.dayBaseVlm, 'dayBaseVlm'),
        quoteVolume24h: numeric(c.dayNtlVlm, 'dayNtlVlm'),
      });
    }
  }

  if (selection !== 'spot') {
    const dexs =
      selection === 'main'
        ? ['']
        : selection === 'all'
          ? (await client.getPerpDexs()).map((d) => (d ? d.name : ''))
          : [selection === 'main' ? '' : selection];
    for (let i = 0; i < dexs.length; i += 3) {
      const batch = dexs.slice(i, i + 3);
      const results = await Promise.allSettled(
        batch.map(async (dex) => {
          const [meta, contexts] = await client.getPerpAssetContexts(
            dex ? { dex } : {},
          );
          const quote =
            tokens.get(meta.collateralToken) ?? String(meta.collateralToken);
          const out: Market[] = [];
          meta.universe.forEach((asset, index) => {
            if (asset.isDelisted) return;
            const c = contexts[index];
            if (!c) throw new Error('Missing context for ' + asset.name);
            const price = numeric(c.markPx, 'markPx');
            const previous = numeric(c.prevDayPx, 'prevDayPx');
            out.push({
              coin: asset.name,
              id: asset.name,
              type: dex ? 'hip3' : 'perpetual',
              dex: dex || 'main',
              quote,
              price,
              change24hPercent:
                previous > 0 ? ((price - previous) / previous) * 100 : null,
              baseVolume24h: numeric(c.dayBaseVlm, 'dayBaseVlm'),
              quoteVolume24h: numeric(c.dayNtlVlm, 'dayNtlVlm'),
            });
          });
          return out;
        }),
      );
      results.forEach((result, j) => {
        if (result.status === 'fulfilled') markets.push(...result.value);
        else
          errors.push({
            market: batch[j] || 'main',
            error: describe(result.reason),
          });
      });
    }
  }
  if (!markets.length && errors.length) {
    throw new Error(errors.map((e) => e.market + ': ' + e.error).join('; '));
  }
  return { markets, errors };
}

const caches = new Map<string, { at: number; data: Promise<ResultMarkets> }>();
async function getMarkets(selection: string): Promise<ResultMarkets> {
  const cached = caches.get(selection);
  if (cached && Date.now() - cached.at < 15_000) return cached.data;
  const data = loadMarkets(selection);
  caches.set(selection, { at: Date.now(), data });
  try {
    return await data;
  } catch (error) {
    caches.delete(selection);
    throw error;
  }
}

async function resolveMarket(coin: string): Promise<Market> {
  let selection = 'main';
  if (coin.includes(':')) selection = coin.slice(0, coin.indexOf(':'));
  else if (coin.includes('/') || coin.startsWith('@')) selection = 'spot';
  const { markets } = await getMarkets(selection);
  const found =
    markets.find((m) => m.id === coin) ?? markets.find((m) => m.coin === coin);
  if (!found) throw new Error('Unknown active Hyperliquid market: ' + coin);
  return found;
}

async function bars(
  market: Market,
  interval: Interval,
  limit: number,
): Promise<Bar[]> {
  const now = Date.now();
  const step = INTERVALS[interval];
  const current = Math.floor(now / step) * step;
  const request: GetCandlesRequest = {
    coin: market.id,
    interval,
    startTime: current - limit * step,
    endTime: current - 1,
  };
  const response: Candle[] = await client.getCandles(request);
  const unique = new Map<number, Bar>();
  for (const c of response) {
    if (c.t < request.startTime || c.t >= current) continue;
    unique.set(c.t, {
      time: c.t,
      open: numeric(c.o, 'open'),
      high: numeric(c.h, 'high'),
      low: numeric(c.l, 'low'),
      close: numeric(c.c, 'close'),
      volume: numeric(c.v, 'volume'),
      trades: numeric(c.n, 'trades'),
    });
  }
  const result = [...unique.values()].sort((a, b) => a.time - b.time);
  if (!result.length) throw new Error('No closed candles for ' + market.coin);
  return result;
}

function estimateQuoteVolume(bar: Bar): number {
  return ((bar.high + bar.low + bar.close) / 3) * bar.volume;
}

const COMMANDS = ['markets', 'history', 'profile', 'spikes', 'latest'];

async function listMarkets(options: Options, limit: number): Promise<Result> {
  const { markets, errors } = await getMarkets(options.markets);
  const minimum = Number(options['min-volume']);
  const groups = new Map<
    string,
    {
      type: MarketType;
      dex: string;
      quote: string;
      markets: number;
      quoteVolume24h: number;
    }
  >();
  const totals = new Map<string, number>();
  for (const m of markets) {
    const key = JSON.stringify([m.type, m.dex, m.quote]);
    const group = groups.get(key) ?? {
      type: m.type,
      dex: m.dex,
      quote: m.quote,
      markets: 0,
      quoteVolume24h: 0,
    };
    group.markets++;
    group.quoteVolume24h += m.quoteVolume24h;
    groups.set(key, group);
    totals.set(m.quote, (totals.get(m.quote) ?? 0) + m.quoteVolume24h);
  }
  const rows: Row[] = markets
    .filter((m) => m.quoteVolume24h >= minimum)
    .sort((a, b) => b.quoteVolume24h - a.quoteVolume24h)
    .slice(0, limit)
    .map((m) => {
      const total = totals.get(m.quote) ?? 0;
      return {
        coin: m.coin,
        type: m.type,
        dex: m.dex,
        quote: m.quote,
        baseVolume24h: m.baseVolume24h,
        quoteVolume24h: m.quoteVolume24h,
        sharePercent: total > 0 ? (m.quoteVolume24h / total) * 100 : null,
      };
    });
  return {
    data: {
      network: values.testnet ? 'testnet' : 'mainnet',
      capturedAt: new Date().toISOString(),
      groups: [...groups.values()].sort(
        (a, b) => b.quoteVolume24h - a.quoteVolume24h,
      ),
      markets: rows,
      errors,
    },
    rows,
    incomplete: errors.length > 0,
  };
}

function analyse(
  command: string,
  market: Market,
  data: Bar[],
  interval: Interval,
  options: Options,
): Result {
  const coin = market.coin;
  const threshold = Number(options.threshold);
  let rows: Row[] = [];
  const timeline: Row[] = data.map((bar, index) => {
    const previous = data.slice(Math.max(0, index - 20), index);
    const baseline =
      previous.length >= 5 ? median(previous.map((b) => b.volume)) : null;
    const relativeVolume =
      baseline !== null && baseline > 0 ? bar.volume / baseline : null;
    return {
      coin,
      time: new Date(bar.time).toISOString(),
      baseVolume: bar.volume,
      estimatedQuoteVolume: estimateQuoteVolume(bar),
      trades: bar.trades,
      averageTradeSize: bar.trades > 0 ? bar.volume / bar.trades : null,
      relativeVolume,
    };
  });
  let extra: Record<string, unknown> = {};

  if (command === 'profile') {
    const low = Math.min(...data.map((b) => (b.high + b.low + b.close) / 3));
    const high = Math.max(...data.map((b) => (b.high + b.low + b.close) / 3));
    const bins = Number(options.bins);
    const width = high > low ? (high - low) / bins : 0;
    const counts = Array<number>(bins).fill(0);
    const tradeCounts = Array<number>(bins).fill(0);
    for (const bar of data) {
      const typical = (bar.high + bar.low + bar.close) / 3;
      const index =
        width > 0 ? Math.min(bins - 1, Math.floor((typical - low) / width)) : 0;
      counts[index] = (counts[index] ?? 0) + bar.volume;
      tradeCounts[index] = (tradeCounts[index] ?? 0) + bar.trades;
    }
    const total = sum(counts);
    rows = counts.map((volume, index) => ({
      coin,
      priceFrom: low + index * width,
      priceTo: low + (index + 1) * width,
      baseVolume: volume,
      trades: tradeCounts[index] ?? 0,
      sharePercent: total > 0 ? (volume / total) * 100 : null,
    }));
    const maximum = Math.max(...counts);
    extra = { highestVolumeRange: rows[counts.indexOf(maximum)] ?? null };
  } else if (command === 'spikes') {
    rows = timeline.filter(
      (r) =>
        typeof r.relativeVolume === 'number' && r.relativeVolume >= threshold,
    );
  } else if (command === 'latest') {
    const last = timeline[timeline.length - 1];
    if (last) {
      rows = [
        {
          ...last,
          spike:
            typeof last.relativeVolume === 'number' &&
            last.relativeVolume >= threshold,
        },
      ];
    }
  } else {
    rows = timeline;
  }

  const half = Math.floor(data.length / 2);
  const earlier = sum(data.slice(0, data.length - half).map((b) => b.volume));
  const recent = sum(data.slice(data.length - half).map((b) => b.volume));
  const earlierCount = data.length - half;
  const earlierMean = earlierCount ? earlier / earlierCount : 0;
  const recentMean = half ? recent / half : 0;
  return {
    data: {
      coin,
      type: market.type,
      quote: market.quote,
      interval,
      candles: data.length,
      totalBaseVolume: sum(data.map((b) => b.volume)),
      estimatedTotalQuoteVolume: sum(data.map(estimateQuoteVolume)),
      totalTrades: sum(data.map((b) => b.trades)),
      averageVolumeChangePercent:
        earlierMean > 0 && half > 0
          ? ((recentMean - earlierMean) / earlierMean) * 100
          : null,
      ...extra,
      rows,
    },
    rows,
    incomplete: false,
  };
}

function currentLimit(command: string, options: Options): number {
  return command === 'markets'
    ? integer(options.limit, 'limit', 1, 1000)
    : integer(options.limit, 'limit', 6, 1000);
}

function validate(command: string, options: Options): Interval {
  if (!COMMANDS.includes(command)) {
    throw new Error('Use one of: ' + COMMANDS.join(', '));
  }
  if (!isInterval(options.interval)) {
    throw new Error(
      '--interval must be one of: ' + Object.keys(INTERVALS).join(', '),
    );
  }
  currentLimit(command, options);
  nonnegative(options.threshold, 'threshold', false);
  nonnegative(options['min-volume'], 'min-volume', true);
  integer(options.bins, 'bins', 2, 50);
  if (!options.markets.trim()) throw new Error('--markets cannot be empty');
  coinList(options.coins);
  return options.interval;
}

async function execute(command: string, options: Options): Promise<Result> {
  const interval = validate(command, options);
  const limit = currentLimit(command, options);
  if (command === 'markets') return listMarkets(options, limit);
  const coins = coinList(options.coins);
  const results: Result[] = [];
  for (const coin of coins) {
    const market = await resolveMarket(coin);
    const data = await bars(market, interval, limit);
    results.push(analyse(command, market, data, interval, options));
  }
  return {
    data: {
      network: values.testnet ? 'testnet' : 'mainnet',
      capturedAt: new Date().toISOString(),
      interval,
      results: results.map((r) => r.data),
    },
    rows: results.flatMap((r) => r.rows),
    incomplete: false,
  };
}

function csvCell(value: Scalar | undefined): string {
  const text = value === undefined || value === null ? '' : String(value);
  return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}

function toCsv(rows: Row[]): string {
  const first = rows[0];
  if (!first) return '';
  const keys = Object.keys(first);
  return (
    [
      keys.map(csvCell).join(','),
      ...rows.map((row) => keys.map((key) => csvCell(row[key])).join(',')),
    ].join('\n') + '\n'
  );
}

async function serve(): Promise<void> {
  const port = integer(values.port, 'port', 1, 65535);
  const seconds = integer(values.seconds, 'seconds', 1, 86400);
  const cache = new Map<string, { at: number; data: Promise<Result> }>();
  let active = 0;
  const defaults: Options = {
    markets: 'all',
    coins: DEFAULT_COINS,
    interval: '1h',
    limit: '48',
    threshold: '2',
    bins: '10',
    'min-volume': '0',
  };
  await new Promise<void>((resolve, reject) => {
    const server = createServer(async (req, res) => {
      const send = (status: number, body: unknown) => {
        res.writeHead(status, {
          'Content-Type': 'application/json; charset=utf-8',
        });
        res.end(JSON.stringify(body));
      };
      if (req.method !== 'GET') return send(405, { error: 'Use GET' });
      const url = new URL(req.url ?? '/', 'http://localhost');
      const command = url.pathname.slice(1);
      const options: Options = { ...defaults };
      for (const [key, value] of url.searchParams) {
        if (!Object.prototype.hasOwnProperty.call(defaults, key)) {
          return send(400, { error: 'Unknown parameter: ' + key });
        }
        options[key as keyof Options] = value;
      }
      try {
        validate(command, options);
      } catch (error) {
        return send(400, { error: describe(error) });
      }
      const key = command + JSON.stringify(options);
      let entry = cache.get(key);
      if (!entry || Date.now() - entry.at >= 15_000) {
        if (active >= 4)
          return send(429, { error: 'Too many concurrent requests' });
        active++;
        const data = execute(command, options).finally(() => {
          active--;
        });
        if (cache.size >= 100) {
          const oldest = cache.keys().next().value;
          if (oldest !== undefined) cache.delete(oldest);
        }
        entry = { at: Date.now(), data };
        cache.set(key, entry);
      }
      try {
        const result = await entry.data;
        send(200, result.data);
      } catch (error) {
        if (cache.get(key) === entry) cache.delete(key);
        send(502, { error: describe(error) });
      }
    });
    const stop = () => {
      clearTimeout(timer);
      server.close();
      server.closeIdleConnections();
    };
    const timer = setTimeout(stop, seconds * 1000);
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    server.once('close', () => {
      clearTimeout(timer);
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
      resolve();
    });
    server.once('error', (error) => {
      clearTimeout(timer);
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
      reject(error);
    });
    server.listen(port, '127.0.0.1', () => {
      console.error('Listening on http://127.0.0.1:' + port);
    });
  });
}

async function main(): Promise<void> {
  const command = positionals[0] ?? 'markets';
  if (positionals.length > 1) throw new Error('Use one command');
  if (!['json', 'csv', 'table'].includes(values.format)) {
    throw new Error('--format must be json, csv or table');
  }
  if (command === 'serve') return serve();
  const options: Options = {
    markets: values.markets,
    coins: values.coins ?? DEFAULT_COINS,
    interval: values.interval,
    limit: values.limit,
    threshold: values.threshold,
    bins: values.bins,
    'min-volume': values['min-volume'],
  };
  if (command === 'watch') {
    const every = integer(values.every, 'every', 15, 3600);
    const count = integer(values.count, 'count', 1, 1000);
    validate('latest', options);
    for (let i = 0; i < count; i++) {
      caches.clear();
      const result = await execute('latest', options);
      console.log(JSON.stringify(result.data));
      if (i + 1 < count) await sleep(every * 1000);
    }
    return;
  }
  const result = await execute(command, options);
  const json = JSON.stringify(result.data, null, 2) + '\n';
  const output = values.format === 'csv' ? toCsv(result.rows) : json;
  if (values.out) {
    await writeFile(values.out, output, { flag: 'wx' });
    console.error('Saved ' + values.out);
  } else if (values.format === 'table') {
    if (result.rows.length) console.table(result.rows);
    else console.log('No results');
  } else {
    process.stdout.write(output);
  }
  if (result.incomplete) process.exitCode = 2;
}

main()
  .catch((error: unknown) => {
    console.error(describe(error));
    process.exitCode = 1;
  })
  .finally(() => {
    setTimeout(() => process.exit(process.exitCode ?? 0), 100);
  });
