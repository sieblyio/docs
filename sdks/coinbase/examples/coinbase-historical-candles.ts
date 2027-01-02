import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  CBAdvancedTradeClient,
  type GetAdvTradePublicProductCandlesRequest,
} from 'coinbase-api';

type Candle = Awaited<
  ReturnType<CBAdvancedTradeClient['getPublicProductCandles']>
>['candles'][number];
type Granularity = GetAdvTradePublicProductCandlesRequest['granularity'];

const intervals: Record<string, { granularity: Granularity; seconds: number }> =
  {
    '1m': { granularity: 'ONE_MINUTE', seconds: 60 },
    '5m': { granularity: 'FIVE_MINUTE', seconds: 300 },
    '15m': { granularity: 'FIFTEEN_MINUTE', seconds: 900 },
    '30m': { granularity: 'THIRTY_MINUTE', seconds: 1800 },
    '1h': { granularity: 'ONE_HOUR', seconds: 3600 },
    '2h': { granularity: 'TWO_HOUR', seconds: 7200 },
    '4h': { granularity: 'FOUR_HOUR', seconds: 14400 },
    '6h': { granularity: 'SIX_HOUR', seconds: 21600 },
    '1d': { granularity: 'ONE_DAY', seconds: 86400 },
  };
const pageSize = 300;
const controller = new AbortController();
const client = new CBAdvancedTradeClient();

function argsOf(args: string[]) {
  const result = new Map<string, string>();
  const allowed = new Set([
    'products',
    'interval',
    'days',
    'from',
    'to',
    'out',
    'resume',
  ]);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? '';
    const key = arg.startsWith('--') ? arg.slice(2) : '';
    if (!allowed.has(key) || result.has(key)) {
      throw new Error('Unknown or repeated argument: ' + arg);
    }
    if (key === 'resume') {
      result.set(key, 'true');
      continue;
    }
    const value = args[++i];
    if (!value || value.startsWith('--')) {
      throw new Error('Missing value for --' + key);
    }
    result.set(key, value);
  }
  return result;
}
function iso(seconds: number) {
  return new Date(seconds * 1000).toISOString();
}
function parseTime(value: string): number {
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
  const timestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value);
  if (!dateOnly && !timestamp) {
    throw new Error(
      'Use a UTC date such as 2026-12-01 or 2026-12-01T00:00:00Z',
    );
  }
  const ms = Date.parse(dateOnly ? value + 'T00:00:00Z' : value);
  const expected = dateOnly
    ? value + 'T00:00:00.000Z'
    : value.slice(0, -1) + '.000Z';
  if (!Number.isFinite(ms) || new Date(ms).toISOString() !== expected) {
    throw new Error('Invalid date: ' + value);
  }
  return ms / 1000;
}
function errorText(error: unknown): string {
  if (error && typeof error === 'object') {
    const code = 'code' in error ? String(error.code) : '';
    const message =
      'message' in error ? String(error.message) : 'Request failed';
    return (code ? code + ': ' : '') + message;
  }
  return String(error);
}
function retryable(error: unknown): boolean {
  if (!error || typeof error !== 'object' || !('code' in error)) return false;
  const code = String(error.code);
  return (
    code === '429' ||
    /^5\d\d$/.test(code) ||
    [
      'ECONNRESET',
      'ETIMEDOUT',
      'ECONNABORTED',
      'EAI_AGAIN',
      'ERR_NETWORK',
    ].includes(code)
  );
}
async function request<T>(operation: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    controller.signal.throwIfAborted();
    try {
      const result = await operation();
      await delay(150, undefined, { signal: controller.signal });
      return result;
    } catch (error) {
      if (controller.signal.aborted || attempt >= 4 || !retryable(error)) {
        throw error;
      }
      const wait = 500 * 2 ** attempt + Math.floor(Math.random() * 250);
      console.error(
        'Temporary request failure (' +
          errorText(error) +
          '). Retrying in ' +
          wait +
          ' ms.',
      );
      await delay(wait, undefined, { signal: controller.signal });
    }
  }
}
async function atomicWrite(file: string, content: string) {
  const temp = file + '.' + process.pid + '.tmp';
  await writeFile(temp, content, 'utf8');
  await rename(temp, file);
}
async function readOptional(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if (
      error &&
      typeof error === 'object' &&
      'code' in error &&
      error.code === 'ENOENT'
    ) {
      return undefined;
    }
    throw error;
  }
}
function csvCell(value: string | number): string {
  const text = String(value);
  return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}

async function main() {
  const args = argsOf(process.argv.slice(2));
  const products = [
    ...new Set(
      (args.get('products') ?? 'BTC-USD')
        .toUpperCase()
        .split(',')
        .map((p) => p.trim()),
    ),
  ];
  if (
    products.length > 10 ||
    products.some((p) => !/^[A-Z0-9]+(?:-[A-Z0-9]+)+$/.test(p))
  ) {
    throw new Error(
      'Use up to 10 Coinbase product IDs, such as BTC-USD,ETH-USD',
    );
  }
  const intervalName = args.get('interval') ?? '1h';
  const interval = Object.prototype.hasOwnProperty.call(intervals, intervalName)
    ? intervals[intervalName]
    : undefined;
  if (!interval) {
    throw new Error(
      'Use an interval from: ' + Object.keys(intervals).join(', '),
    );
  }
  const resume = args.has('resume');
  const step = interval.seconds;
  let start: number;
  let end: number;
  if (args.has('from') || args.has('to')) {
    if (!args.has('from') || !args.has('to') || args.has('days')) {
      throw new Error('Use --from and --to together, without --days');
    }
    start = parseTime(args.get('from') ?? '');
    end = parseTime(args.get('to') ?? '');
  } else {
    if (resume) {
      throw new Error(
        'Use --from and --to with --resume to keep the same time range',
      );
    }
    const days = Number(args.get('days') ?? '7');
    if (!Number.isFinite(days) || days <= 0) {
      throw new Error('--days must be a positive number');
    }
    end = Math.floor(Date.now() / 1000);
    start = end - Math.floor(days * 86400);
  }
  const server = await request(() => client.getServerTime());
  const now = Number(server.epochSeconds);
  if (!Number.isFinite(now))
    throw new Error('Coinbase returned an invalid server time');
  start = Math.ceil(start / step) * step;
  end = Math.floor(Math.min(end, now) / step) * step;
  if (start < 0 || start >= end) {
    throw new Error('The range must contain at least one completed candle');
  }
  const expected = (end - start) / step;
  if (expected * products.length > 200_000) {
    throw new Error(
      'The request exceeds 200,000 candles. Use a larger interval or shorter range.',
    );
  }

  const output = path.resolve(args.get('out') ?? 'coinbase-history');
  await mkdir(output, { recursive: true });
  const cache = path.join(output, '.cache');
  await mkdir(cache, { recursive: true });
  const config = {
    products,
    interval: intervalName,
    start,
    end,
  };
  const manifestFile = path.join(cache, 'manifest.json');
  if (resume) {
    const saved = await readOptional(manifestFile);
    if (!saved || saved !== JSON.stringify(config)) {
      throw new Error(
        'The saved download does not match these products, interval and time range',
      );
    }
  } else {
    await rm(cache, { recursive: true, force: true });
    await mkdir(cache, { recursive: true });
    await atomicWrite(manifestFile, JSON.stringify(config));
  }

  const rows: { product: string; candle: Candle }[] = [];
  const summaries = [];
  for (const productId of products) {
    const product = await request(() =>
      client.getPublicProduct({ product_id: productId }),
    );
    console.log(
      productId +
        ': ' +
        product.base_currency_id +
        '/' +
        product.quote_currency_id,
    );
    const candles = new Map<number, Candle>();
    for (let cursor = start; cursor < end; cursor += pageSize * step) {
      controller.signal.throwIfAborted();
      const windowEnd = Math.min(end, cursor + pageSize * step);
      const cacheFile = path.join(
        cache,
        [productId, intervalName, cursor, windowEnd].join('_') + '.json',
      );
      const cached = resume ? await readOptional(cacheFile) : undefined;
      let page: Candle[];
      if (cached !== undefined) {
        page = JSON.parse(cached) as Candle[];
      } else {
        const response = await request(() =>
          client.getPublicProductCandles({
            product_id: productId,
            start: String(cursor),
            end: String(windowEnd - step),
            granularity: interval.granularity,
            limit: pageSize,
          }),
        );
        if (!Array.isArray(response.candles)) {
          throw new Error('Coinbase returned no candle array for ' + productId);
        }
        page = response.candles;
        await atomicWrite(cacheFile, JSON.stringify(page));
      }
      for (const candle of page) {
        const time = Number(candle.start);
        if (!Number.isInteger(time) || time % step !== 0) {
          throw new Error(
            'Unexpected candle time for ' + productId + ': ' + candle.start,
          );
        }
        if (time < cursor || time >= windowEnd) continue;
        const values = [
          candle.open,
          candle.high,
          candle.low,
          candle.close,
          candle.volume,
        ];
        if (values.some((v) => v === '' || !Number.isFinite(Number(v)))) {
          throw new Error(
            'Invalid candle values for ' + productId + ' at ' + iso(time),
          );
        }
        candles.set(time, candle);
      }
      console.log(
        productId +
          ': processed through ' +
          iso(windowEnd) +
          (cached !== undefined ? ' (saved page)' : ''),
      );
    }
    const sorted = [...candles.entries()].sort((a, b) => a[0] - b[0]);
    const gaps: { from: string; to: string; missing: number }[] = [];
    let next = start;
    function addGap(until: number) {
      if (until > next) {
        gaps.push({
          from: iso(next),
          to: iso(until),
          missing: (until - next) / step,
        });
      }
    }
    let volume = 0;
    let high = -Infinity;
    let low = Infinity;
    for (const [time, candle] of sorted) {
      addGap(time);
      next = time + step;
      volume += Number(candle.volume);
      high = Math.max(high, Number(candle.high));
      low = Math.min(low, Number(candle.low));
      rows.push({ product: productId, candle });
    }
    addGap(end);
    summaries.push({
      product: productId,
      baseCurrency: product.base_currency_id,
      quoteCurrency: product.quote_currency_id,
      candles: sorted.length,
      expectedCandles: expected,
      missingCandles: gaps.reduce((sum, gap) => sum + gap.missing, 0),
      gaps,
      firstOpen: sorted[0]?.[1].open ?? null,
      lastClose: sorted[sorted.length - 1]?.[1].close ?? null,
      high: sorted.length ? high : null,
      low: sorted.length ? low : null,
      volume,
    });
  }
  controller.signal.throwIfAborted();
  const csv =
    [
      'product_id,start_time,open,high,low,close,volume',
      ...rows.map(({ product, candle: c }) =>
        [
          product,
          iso(Number(c.start)),
          c.open,
          c.high,
          c.low,
          c.close,
          c.volume,
        ]
          .map(csvCell)
          .join(','),
      ),
    ].join('\n') + '\n';
  await atomicWrite(path.join(output, 'candles.csv'), csv);
  await atomicWrite(
    path.join(output, 'candles.json'),
    JSON.stringify(
      {
        interval: intervalName,
        from: iso(start),
        to: iso(end),
        candles: rows.map(({ product, candle }) => ({
          product_id: product,
          time: iso(Number(candle.start)),
          ...candle,
        })),
      },
      null,
      2,
    ) + '\n',
  );
  await atomicWrite(
    path.join(output, 'summary.json'),
    JSON.stringify(
      {
        interval: intervalName,
        from: iso(start),
        to: iso(end),
        products: summaries,
      },
      null,
      2,
    ) + '\n',
  );
  console.table(
    summaries.map(({ gaps, ...summary }) => ({
      ...summary,
      gaps: gaps.length,
    })),
  );
  console.log('Saved candles.csv, candles.json and summary.json in ' + output);
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () =>
    controller.abort(new Error('Download interrupted')),
  );
}
main().catch((error: unknown) => {
  console.error(errorText(error));
  process.exitCode = 1;
});
