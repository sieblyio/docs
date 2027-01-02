import { writeFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import {
  CBAdvancedTradeClient as Client,
  type GetAdvTradePublicProductsRequest,
  type GetAdvTradePublicProductCandlesRequest,
} from 'coinbase-api';

type Numeric = string | number | null | undefined;
const INTERVAL_MS = { '1h': 3_600_000, '4h': 14_400_000, '1d': 86_400_000 };
type Interval = keyof typeof INTERVAL_MS;
const QUOTE = 'USD';

interface RawTicker {
  symbol: string;
  asset?: string;
  price: Numeric;
  change?: Numeric;
  open?: Numeric;
  high?: Numeric;
  low?: Numeric;
  volume?: Numeric;
  quoteVolume?: Numeric;
}

interface Ticker {
  asset: string;
  symbol: string;
  quote: typeof QUOTE;
  price: number;
  changePercent: number | null;
  high24h: number | null;
  low24h: number | null;
  volume24h: number | null;
  quoteVolume24h: number | null;
}

interface Candle {
  time: string;
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  closed: boolean;
}

function num(value: Numeric): number | null {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function check(ok: boolean, message: unknown): asserts ok {
  if (!ok)
    throw new Error(
      typeof message === 'string' ? message : JSON.stringify(message),
    );
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error) ?? 'Unknown error';
  } catch {
    return 'Unknown error';
  }
}

function assetOf(symbol: string): string | null {
  const suffix = '-' + QUOTE;
  if (!symbol.endsWith(suffix)) return null;
  const asset = symbol.slice(0, -suffix.length);
  return /^[A-Z0-9]+$/.test(asset) ? asset : null;
}

function symbolFor(asset: string): string {
  return asset + '-' + QUOTE;
}

const tickerCache: { at: number; data: Promise<Ticker[]> } = {
  at: 0,
  data: Promise.resolve([]),
};

async function tickers(): Promise<Ticker[]> {
  const now = Date.now();
  if (tickerCache.at === 0 || now - tickerCache.at > 10_000) {
    tickerCache.at = now;
    tickerCache.data = readAll().then((rows) => {
      const result = new Map<string, Ticker>();
      for (const row of rows) {
        const asset = row.asset ?? assetOf(row.symbol);
        const price = num(row.price);
        if (!asset || price === null || price <= 0) continue;
        const open = num(row.open);
        const change =
          row.change !== undefined
            ? num(row.change)
            : open !== null && open > 0
              ? ((price - open) / open) * 100
              : null;
        result.set(asset, {
          asset,
          symbol: row.symbol,
          quote: QUOTE,
          price,
          changePercent: change,
          high24h: num(row.high),
          low24h: num(row.low),
          volume24h: num(row.volume),
          quoteVolume24h: num(row.quoteVolume),
        });
      }
      return [...result.values()];
    });
  }
  try {
    return await tickerCache.data;
  } catch (error) {
    tickerCache.at = 0;
    throw error;
  }
}

const client = new Client();
function extraNumber(record: object, key: string): number | null {
  const value: unknown = Object.entries(record).find(
    ([name]) => name === key,
  )?.[1];
  return typeof value === 'string' || typeof value === 'number'
    ? num(value)
    : null;
}

async function readAll(): Promise<RawTicker[]> {
  const out: RawTicker[] = [];
  const add = (symbol: string, raw: Omit<RawTicker, 'symbol'>) => {
    out.push({ symbol, ...raw });
  };
  const params: GetAdvTradePublicProductsRequest = {
    product_type: 'SPOT',
    get_all_products: true,
  };
  const res = await client.getPublicProducts(params);
  check(
    res.num_products <= res.products.length,
    'Coinbase returned an incomplete product list',
  );
  for (const t of res.products) {
    if (t.quote_currency_id !== 'USD' || t.is_disabled) continue;
    add(t.product_id, {
      price: t.price,
      change: t.price_percentage_change_24h,
      high: extraNumber(t, 'high_24h'),
      low: extraNumber(t, 'low_24h'),
      volume: t.volume_24h,
      quoteVolume: t.approximate_quote_24h_volume,
    });
  }
  return out;
}

type Mapping<T> = Record<Interval, T>;
const INTERVALS: Mapping<
  GetAdvTradePublicProductCandlesRequest['granularity']
> = {
  '1h': 'ONE_HOUR',
  '4h': 'FOUR_HOUR',
  '1d': 'ONE_DAY',
};

function candle(
  timestamp: number | string | undefined,
  open: number | string | undefined,
  high: number | string | undefined,
  low: number | string | undefined,
  close: number | string | undefined,
  volume: number | string | undefined,
): Candle {
  return {
    time: '',
    timestamp: num(timestamp) ?? NaN,
    open: num(open) ?? NaN,
    high: num(high) ?? NaN,
    low: num(low) ?? NaN,
    close: num(close) ?? NaN,
    volume: num(volume) ?? NaN,
    closed: false,
  };
}
function rowsOrThrow<T>(rows: T[] | undefined | null): T[] {
  if (!Array.isArray(rows))
    throw new Error('Coinbase returned an invalid candle response');
  return rows;
}

async function readCandles(
  asset: string,
  interval: Interval,
  start: number,
  end: number,
  limit: number,
): Promise<Candle[]> {
  const last = end - 1;
  const sec = (ms: number): number => Math.floor(ms / 1000);
  const symbol = symbolFor(asset);
  const params: GetAdvTradePublicProductCandlesRequest = {
    product_id: symbol,
    start: String(sec(start)),
    end: String(sec(last)),
    granularity: INTERVALS[interval],
    limit,
  };
  const res = await client.getPublicProductCandles(params);
  return rowsOrThrow(res.candles).map((k) =>
    candle(Number(k.start) * 1000, k.open, k.high, k.low, k.close, k.volume),
  );
}

function normaliseAsset(value: string): string {
  const asset = value.trim().toUpperCase();
  if (!/^[A-Z0-9]{1,20}$/.test(asset)) {
    throw new Error('Use asset tickers such as BTC,ETH');
  }
  return asset;
}

function parseAssets(value = 'BTC,ETH,SOL'): string[] {
  const assets = [...new Set(value.split(',').map(normaliseAsset))];
  if (assets.length > 20) throw new Error('Use at most 20 assets');
  return assets;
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

function positive(value: string, name: string, allowZero = false): number {
  const n = Number(value);
  if (!value.trim() || !Number.isFinite(n) || (allowZero ? n < 0 : n <= 0)) {
    throw new Error(
      '--' +
        name +
        ' must be a ' +
        (allowZero ? 'non-negative' : 'positive') +
        ' number',
    );
  }
  return n;
}

function intervalOf(value = '1d'): Interval {
  if (value === '1h' || value === '4h' || value === '1d') return value;
  throw new Error('--interval must be 1h, 4h or 1d');
}

const EXCHANGE = 'Coinbase';

type Scalar = string | number | boolean | null;
type Row = { [key: string]: Scalar };

interface Result {
  data: unknown;
  rows: Row[];
  incomplete: boolean;
}

const sum = (xs: number[]): number => xs.reduce((a, b) => a + b, 0);
const average = (xs: number[]): number => (xs.length ? sum(xs) / xs.length : 0);

function median(xs: number[]): number {
  const sorted = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const high = sorted[mid];
  if (high === undefined) return 0;
  return sorted.length % 2 === 1
    ? high
    : ((sorted[mid - 1] ?? high) + high) / 2;
}

async function markets(limit: number, minVolume: number): Promise<Result> {
  const all = await tickers();
  const known = all.filter(
    (t): t is Ticker & { quoteVolume24h: number } =>
      t.quoteVolume24h !== null && t.quoteVolume24h >= 0,
  );
  const total = sum(known.map((t) => t.quoteVolume24h));
  const selected = known
    .filter((t) => t.quoteVolume24h >= minVolume)
    .sort((a, b) => b.quoteVolume24h - a.quoteVolume24h);
  let cumulative = 0;
  const rows: Row[] = selected.slice(0, limit).map((t, index) => {
    const share = total > 0 ? (t.quoteVolume24h / total) * 100 : 0;
    cumulative += share;
    return {
      rank: index + 1,
      symbol: t.symbol,
      asset: t.asset,
      quote: QUOTE,
      baseVolume24h: t.volume24h,
      quoteVolume24h: t.quoteVolume24h,
      sharePercent: total > 0 ? share : null,
      cumulativeSharePercent: total > 0 ? cumulative : null,
    };
  });
  return {
    data: {
      exchange: EXCHANGE,
      capturedAt: new Date().toISOString(),
      quote: QUOTE,
      marketCount: all.length,
      marketsWithQuoteVolume: known.length,
      totalQuoteVolume24h: total,
      matchingMarkets: selected.length,
      markets: rows,
    },
    rows,
    incomplete: false,
  };
}

async function closedCandles(
  asset: string,
  interval: Interval,
  limit: number,
): Promise<Candle[]> {
  const now = Date.now();
  const step = INTERVAL_MS[interval];
  const start = Math.floor(now / step) * step - (limit + 2) * step;
  const rows = await readCandles(
    asset,
    interval,
    start,
    now,
    Math.min(limit + 3, 100),
  );
  const unique = new Map<number, Candle>();
  for (const row of rows) {
    if (
      ![
        row.timestamp,
        row.open,
        row.high,
        row.low,
        row.close,
        row.volume,
      ].every(Number.isFinite) ||
      row.volume < 0
    ) {
      throw new Error(EXCHANGE + ' returned an invalid candle for ' + asset);
    }
    if (row.timestamp + step > now) continue;
    unique.set(row.timestamp, {
      ...row,
      time: new Date(row.timestamp).toISOString(),
      closed: true,
    });
  }
  const result = [...unique.values()]
    .sort((a, b) => a.timestamp - b.timestamp)
    .slice(-limit);
  if (result.length < 6) {
    throw new Error('Not enough closed candles for ' + asset);
  }
  return result;
}

function estimateQuote(c: Candle): number {
  return ((c.high + c.low + c.close) / 3) * c.volume;
}

interface Settings {
  assets: string[];
  interval: Interval;
  limit: number;
  lookback: number;
  multiplier: number;
  bins: number;
}

function analyse(
  command: string,
  c: Candle[],
  s: Settings,
): {
  summary: Record<string, unknown>;
  rows: Row[];
} {
  const totalBase = sum(c.map((x) => x.volume));
  const totalQuote = sum(c.map(estimateQuote));
  const first = c[0];
  const last = c[c.length - 1];
  if (!first || !last) throw new Error('No candles');
  const step = INTERVAL_MS[s.interval];
  let gaps = 0;
  for (let i = 1; i < c.length; i++) {
    const prev = c[i - 1];
    const cur = c[i];
    if (prev && cur && cur.timestamp - prev.timestamp > step) {
      gaps += Math.round((cur.timestamp - prev.timestamp) / step) - 1;
    }
  }
  const half = Math.floor(c.length / 2);
  const earlier = average(c.slice(0, half).map(estimateQuote));
  const later = average(c.slice(half).map(estimateQuote));
  const summary: Record<string, unknown> = {
    from: first.time,
    to: last.time,
    candles: c.length,
    missingIntervals: gaps,
    baseVolume: totalBase,
    estimatedQuoteVolume: totalQuote,
    approximateVwap: totalBase > 0 ? totalQuote / totalBase : null,
    averageQuoteVolumeChangePercent:
      earlier > 0 ? ((later - earlier) / earlier) * 100 : null,
  };

  if (command === 'profile') {
    const typical = (x: Candle): number => (x.high + x.low + x.close) / 3;
    const prices = c.map(typical);
    const low = Math.min(...prices);
    const high = Math.max(...prices);
    const count = high === low ? 1 : s.bins;
    const width = count === 1 ? 0 : (high - low) / count;
    const buckets = Array.from({ length: count }, (_, i) => ({
      bin: i + 1,
      fromPrice: low + i * width,
      toPrice: i === count - 1 ? high : low + (i + 1) * width,
      candles: 0,
      baseVolume: 0,
      estimatedQuoteVolume: 0,
    }));
    for (const x of c) {
      const index =
        width > 0
          ? Math.min(count - 1, Math.floor((typical(x) - low) / width))
          : 0;
      const bucket = buckets[index];
      if (!bucket) throw new Error('Invalid volume profile bin');
      bucket.candles++;
      bucket.baseVolume += x.volume;
      bucket.estimatedQuoteVolume += estimateQuote(x);
    }
    const rows: Row[] = buckets.map((b) => ({
      ...b,
      sharePercent: totalBase > 0 ? (b.baseVolume / totalBase) * 100 : null,
    }));
    let highest = 0;
    buckets.forEach((b, i) => {
      if (b.baseVolume > (buckets[highest]?.baseVolume ?? 0)) highest = i;
    });
    return {
      summary: {
        ...summary,
        highestVolumeRange: totalBase > 0 ? rows[highest] : null,
      },
      rows,
    };
  }

  if (command === 'spikes') {
    const rows: Row[] = [];
    for (let i = s.lookback; i < c.length; i++) {
      const x = c[i];
      if (!x) continue;
      const baseline = median(c.slice(i - s.lookback, i).map((p) => p.volume));
      const ratio = baseline > 0 ? x.volume / baseline : null;
      const spike = ratio !== null ? ratio >= s.multiplier : x.volume > 0;
      if (!spike) continue;
      rows.push({
        time: x.time,
        open: x.open,
        close: x.close,
        baseVolume: x.volume,
        baselineMedianVolume: baseline,
        relativeVolume: ratio,
        estimatedQuoteVolume: estimateQuote(x),
      });
    }
    return {
      summary: {
        ...summary,
        evaluatedCandles: Math.max(0, c.length - s.lookback),
        spikes: rows.length,
      },
      rows,
    };
  }

  let cumulative = 0;
  let cumulativeBase = 0;
  let onBalance = 0;
  const rows: Row[] = c.map((x, i) => {
    const quote = estimateQuote(x);
    cumulative += quote;
    cumulativeBase += x.volume;
    const previous = c[i - 1];
    if (previous) {
      if (x.close > previous.close) onBalance += x.volume;
      else if (x.close < previous.close) onBalance -= x.volume;
    }
    const window = c.slice(Math.max(0, i - s.lookback + 1), i + 1);
    return {
      time: x.time,
      close: x.close,
      baseVolume: x.volume,
      estimatedQuoteVolume: quote,
      cumulativeBaseVolume: cumulativeBase,
      cumulativeEstimatedQuoteVolume: cumulative,
      averageBaseVolume:
        window.length === s.lookback
          ? average(window.map((p) => p.volume))
          : null,
      onBalanceVolume: onBalance,
    };
  });
  return { summary, rows };
}

const COMMANDS: Record<string, string[]> = {
  markets: ['limit', 'min-volume'],
  history: ['assets', 'interval', 'limit', 'lookback'],
  profile: ['assets', 'interval', 'limit', 'bins'],
  spikes: ['assets', 'interval', 'limit', 'lookback', 'multiplier'],
  watch: [
    'assets',
    'interval',
    'limit',
    'lookback',
    'multiplier',
    'every',
    'count',
  ],
};

function isCommand(value: string): boolean {
  return Object.prototype.hasOwnProperty.call(COMMANDS, value);
}

async function analyseAssets(command: string, s: Settings): Promise<Result> {
  const rows: Row[] = [];
  const results: Record<string, unknown>[] = [];
  const errors: { asset: string; error: string }[] = [];
  for (const asset of s.assets) {
    try {
      const c = await closedCandles(asset, s.interval, s.limit);
      const result = analyse(command, c, s);
      results.push({ asset, ...result.summary });
      for (const row of result.rows) rows.push({ asset, ...row });
    } catch (error) {
      errors.push({ asset, error: errorMessage(error) });
    }
  }
  if (!results.length) {
    throw new Error(errors.map((e) => e.asset + ': ' + e.error).join('; '));
  }
  return {
    data: {
      exchange: EXCHANGE,
      quote: QUOTE,
      interval: s.interval,
      command,
      summary: results,
      errors,
      rows,
    },
    rows,
    incomplete: errors.length > 0,
  };
}

function csvCell(value: Scalar | undefined): string {
  if (value === undefined || value === null) return '';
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
        ...result.rows.map((r) => columns.map((k) => csvCell(r[k])).join(',')),
      ].join('\n') + '\n'
    );
  }
  if (!columns.length) return 'No matching rows.\n';
  const table = [
    columns,
    ...result.rows.map((r) =>
      columns.map((k) => {
        const v = r[k];
        return v === null || v === undefined
          ? ''
          : typeof v === 'number'
            ? String(Number(v.toPrecision(8)))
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

const USAGE =
  'Usage: markets | history | profile | spikes | watch [options]\n' +
  'Options: --assets, --interval, --limit, --min-volume, --lookback, ' +
  '--multiplier, --bins, --every, --count, --format json|csv|table, --out';

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      assets: { type: 'string' },
      interval: { type: 'string' },
      limit: { type: 'string' },
      'min-volume': { type: 'string' },
      lookback: { type: 'string' },
      multiplier: { type: 'string' },
      bins: { type: 'string' },
      every: { type: 'string' },
      count: { type: 'string' },
      format: { type: 'string', default: 'json' },
      out: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    console.log(USAGE);
    return;
  }
  const command = positionals[0] ?? 'markets';
  if (positionals.length > 1 || !isCommand(command)) throw new Error(USAGE);
  const allowed = COMMANDS[command] ?? [];
  for (const key of Object.keys(values)) {
    if (!['format', 'out', 'help'].includes(key) && !allowed.includes(key)) {
      throw new Error('--' + key + ' is not available for ' + command);
    }
  }
  const format = values.format ?? 'json';
  if (!['json', 'csv', 'table'].includes(format)) {
    throw new Error('--format must be json, csv or table');
  }
  if (command === 'watch' && values.out !== undefined) {
    throw new Error('--out is not available for watch');
  }

  const limit = integer(
    values.limit ??
      (command === 'markets'
        ? '20'
        : command === 'watch' || command === 'spikes'
          ? '90'
          : '48'),
    'limit',
    command === 'markets' ? 1 : 6,
    command === 'markets' ? 200 : 90,
  );
  const lookback = integer(values.lookback ?? '20', 'lookback', 2, 60);
  if ((command === 'spikes' || command === 'watch') && lookback >= limit) {
    throw new Error('--limit must be greater than --lookback');
  }
  const assets = parseAssets(values.assets);
  if (command !== 'markets' && assets.length > 10) {
    throw new Error('Use at most 10 assets for historical volume');
  }
  const settings: Settings = {
    assets,
    interval: intervalOf(values.interval ?? '1h'),
    limit,
    lookback,
    multiplier:
      values.multiplier === undefined
        ? 2
        : positive(values.multiplier, 'multiplier'),
    bins: integer(values.bins ?? '10', 'bins', 2, 50),
  };
  if (settings.multiplier <= 1) {
    throw new Error('--multiplier must be greater than 1');
  }

  if (command === 'watch') {
    const every = integer(values.every ?? '60', 'every', 5, 3600);
    const count = integer(values.count ?? '10', 'count', 1, 1000);
    const seen = new Set<string>();
    const controller = new AbortController();
    const stop = (): void => controller.abort();
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    try {
      for (let poll = 0; poll < count && !controller.signal.aborted; poll++) {
        try {
          const result = await analyseAssets('spikes', settings);
          const errors = (
            result.data as { errors: { asset: string; error: string }[] }
          ).errors;
          for (const e of errors) console.error(e.asset + ': ' + e.error);
          for (const row of result.rows) {
            const key = String(row.asset) + ':' + String(row.time);
            if (seen.has(key)) continue;
            seen.add(key);
            console.log(JSON.stringify(row));
          }
        } catch (error) {
          console.error(errorMessage(error));
          process.exitCode = 2;
        }
        if (poll + 1 < count) {
          try {
            await sleep(every * 1000, undefined, { signal: controller.signal });
          } catch (error) {
            if (!controller.signal.aborted) throw error;
          }
        }
      }
    } finally {
      process.removeListener('SIGINT', stop);
      process.removeListener('SIGTERM', stop);
    }
    return;
  }

  const result =
    command === 'markets'
      ? await markets(
          limit,
          values['min-volume'] === undefined
            ? 0
            : positive(values['min-volume'], 'min-volume', true),
        )
      : await analyseAssets(command, settings);
  const output = formatResult(result, format);
  if (values.out !== undefined) {
    await writeFile(values.out, output, { flag: 'wx' });
    for (const e of (
      result.data as { errors?: { asset: string; error: string }[] }
    ).errors ?? []) {
      console.error(e.asset + ': ' + e.error);
    }
  } else {
    process.stdout.write(output);
    if (format !== 'json') {
      for (const e of (
        result.data as { errors?: { asset: string; error: string }[] }
      ).errors ?? []) {
        console.error(e.asset + ': ' + e.error);
      }
    }
  }
  if (result.incomplete) process.exitCode = 2;
}

main().catch((error: unknown) => {
  console.error(errorMessage(error));
  process.exitCode = 1;
});
