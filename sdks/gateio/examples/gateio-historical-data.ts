import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import {
  RestClient,
  type FuturesCandle,
  type FuturesSettle,
  type GetSpotCandlesReq,
  type SpotCandle,
} from 'gateio-api';

const intervals = {
  '1m': 60,
  '5m': 300,
  '15m': 900,
  '30m': 1800,
  '1h': 3600,
  '4h': 14400,
  '1d': 86400,
} as const satisfies Partial<
  Record<NonNullable<GetSpotCandlesReq['interval']>, number>
>;
type Interval = keyof typeof intervals;
type Product = 'spot' | 'usdt' | 'btc';

interface Market {
  id: string;
  product: Product;
  symbol: string;
}
interface Candle {
  time: number;
  open: string;
  high: string;
  low: string;
  close: string;
  volume: string;
  turnover: string;
}
interface Funding {
  market: string;
  time: number;
  rate: string;
}
interface Config {
  markets: string[];
  interval: Interval;
  start: number;
  end: number;
  references: boolean;
}
interface Page {
  candles: Candle[];
  mark: Candle[];
  index: Candle[];
}
interface Cached {
  pages: number;
  reused: number;
}

const client = new RestClient({}, { timeout: 10_000 });
const controller = new AbortController();
const pageSize = 1000;
const stats: Cached = { pages: 0, reused: 0 };

function record(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function isInterval(v: string): v is Interval {
  return Object.prototype.hasOwnProperty.call(intervals, v);
}
function iso(t: number): string {
  return new Date(t * 1000).toISOString();
}
function parseTime(v: string): number {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(v);
  if (!date && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(v)) {
    throw new Error(
      'Use a UTC date such as 2026-12-01 or 2026-12-01T00:00:00Z',
    );
  }
  const full = date ? v + 'T00:00:00.000Z' : v.slice(0, -1) + '.000Z';
  const ms = Date.parse(full);
  if (!Number.isFinite(ms) || new Date(ms).toISOString() !== full) {
    throw new Error('Invalid date: ' + v);
  }
  return ms / 1000;
}
function errorText(e: unknown): string {
  if (record(e) && record(e.body)) {
    return [e.code, e.body.label, e.body.message]
      .filter((v) => v !== undefined)
      .map(String)
      .join(': ');
  }
  return e instanceof Error ? e.message : String(e);
}
function retryable(e: unknown): boolean {
  if (!e || typeof e !== 'object' || !('code' in e)) return false;
  const code = String(e.code);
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
    } catch (e) {
      if (controller.signal.aborted || attempt >= 4 || !retryable(e)) throw e;
      const wait = 500 * 2 ** attempt + Math.floor(Math.random() * 250);
      console.error(
        'Temporary request failure (' +
          errorText(e) +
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
async function readJson(file: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as unknown;
  } catch (e) {
    if (e && typeof e === 'object' && 'code' in e && e.code === 'ENOENT') {
      return undefined;
    }
    throw e;
  }
}
function parseMarket(input: string): Market {
  const [product, raw, extra] = input.split(':');
  if (
    (product !== 'spot' && product !== 'usdt' && product !== 'btc') ||
    !raw ||
    extra !== undefined ||
    !/^[A-Z0-9]+(?:_[A-Z0-9]+)+$/i.test(raw)
  ) {
    throw new Error(
      'Use spot:BTC_USDT, usdt:BTC_USDT or btc:BTC_USD. Invalid market: ' +
        input,
    );
  }
  const symbol = raw.toUpperCase();
  return { id: product + ':' + symbol, product, symbol };
}
function settleOf(product: Product): FuturesSettle {
  if (product === 'spot')
    throw new Error('Spot has no Futures settlement currency');
  return product;
}
function numeric(v: unknown): string {
  if (
    (typeof v !== 'string' && typeof v !== 'number') ||
    v === '' ||
    !Number.isFinite(Number(v))
  ) {
    throw new Error('Invalid numeric value in Gate.io data');
  }
  return String(v);
}
function normalise(v: unknown): Candle {
  if (!record(v) || typeof v.time !== 'number' || !Number.isInteger(v.time)) {
    throw new Error('Invalid saved candle');
  }
  return {
    time: v.time,
    open: numeric(v.open),
    high: numeric(v.high),
    low: numeric(v.low),
    close: numeric(v.close),
    volume: numeric(v.volume),
    turnover: numeric(v.turnover),
  };
}
function list(v: unknown): unknown[] {
  if (!Array.isArray(v)) throw new Error('Expected an array of Gate.io data');
  return v;
}
function fromFutures(c: FuturesCandle, reference = false): Candle {
  return normalise({
    time: Number(c.t),
    open: c.o,
    high: c.h,
    low: c.l,
    close: c.c,
    volume: reference ? '0' : c.v ?? 0,
    turnover: reference ? '0' : c.sum,
  });
}
function fromSpot(c: SpotCandle): Candle {
  const row: readonly unknown[] = c;
  return normalise({
    time: Number(row[0]),
    turnover: row[1],
    close: row[2],
    high: row[3],
    low: row[4],
    open: row[5],
    volume: row[6],
  });
}
function csv(
  header: string[],
  rows: (string | number | boolean | null)[][],
): string {
  return (
    [header, ...rows]
      .map((row) =>
        row
          .map((value) => {
            const text = value === null ? '' : String(value);
            return /[",\r\n]/.test(text)
              ? '"' + text.replaceAll('"', '""') + '"'
              : text;
          })
          .join(','),
      )
      .join('\n') + '\n'
  );
}
function readConfig(v: unknown): Config {
  if (
    !record(v) ||
    !Array.isArray(v.markets) ||
    !v.markets.every((m) => typeof m === 'string') ||
    typeof v.interval !== 'string' ||
    !isInterval(v.interval) ||
    typeof v.start !== 'number' ||
    typeof v.end !== 'number' ||
    typeof v.references !== 'boolean'
  ) {
    throw new Error('Invalid or missing saved download');
  }
  return {
    markets: v.markets.map(String),
    interval: v.interval,
    start: v.start,
    end: v.end,
    references: v.references,
  };
}

async function main() {
  const { values } = parseArgs({
    options: {
      markets: { type: 'string' },
      interval: { type: 'string' },
      days: { type: 'string' },
      from: { type: 'string' },
      to: { type: 'string' },
      out: { type: 'string', default: 'gateio-history' },
      resume: { type: 'boolean', default: false },
      overwrite: { type: 'boolean', default: false },
      references: { type: 'boolean' },
      resample: { type: 'string' },
    },
  });
  const output = path.resolve(values.out);
  const cache = path.join(output, '.cache');
  const manifest = path.join(cache, 'manifest.json');
  let config: Config;
  const existing = await readJson(manifest);

  if (values.resume) {
    if (
      values.overwrite ||
      values.markets !== undefined ||
      values.interval !== undefined ||
      values.days !== undefined ||
      values.from !== undefined ||
      values.to !== undefined ||
      values.references !== undefined
    ) {
      throw new Error(
        '--resume uses the saved settings. Pass only --out and, optionally, --resample',
      );
    }
    config = readConfig(existing);
  } else {
    if (existing !== undefined && !values.overwrite) {
      throw new Error(
        'This directory already contains a download. Use --resume, --overwrite or another --out directory',
      );
    }
    const interval = values.interval ?? '1h';
    if (!isInterval(interval)) {
      throw new Error(
        'Use an interval from: ' + Object.keys(intervals).join(', '),
      );
    }
    let start: number;
    let end: number;
    if (values.from !== undefined || values.to !== undefined) {
      if (!values.from || !values.to || values.days !== undefined) {
        throw new Error('Use --from and --to together, without --days');
      }
      start = parseTime(values.from);
      end = parseTime(values.to);
    } else {
      const days = Number(values.days ?? '3');
      if (!Number.isFinite(days) || days <= 0) {
        throw new Error('--days must be a positive number');
      }
      end = Math.floor(Date.now() / 1000);
      start = end - Math.floor(days * 86400);
    }
    const step = intervals[interval];
    start = Math.ceil(start / step) * step;
    end = Math.floor(Math.min(end, Date.now() / 1000) / step) * step;
    const markets = [
      ...new Set(
        (values.markets ?? 'spot:BTC_USDT,usdt:BTC_USDT')
          .split(',')
          .map((m) => parseMarket(m.trim()).id),
      ),
    ];
    config = {
      markets,
      interval,
      start,
      end,
      references: values.references ?? false,
    };
  }

  const { start, end, interval } = config;
  const step = intervals[interval];
  const markets = config.markets.map(parseMarket);
  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    start >= end
  ) {
    throw new Error('The range must contain at least one completed candle');
  }
  if (markets.length < 1 || markets.length > 10) {
    throw new Error('Use between 1 and 10 markets');
  }
  const age = (Math.floor(Date.now() / 1000) - start) / step;
  if (age >= 10_000) {
    throw new Error(
      'Gate.io provides only the most recent 10,000 candles for an interval. Choose a larger interval or a later start time',
    );
  }
  const expected = (end - start) / step;
  if (expected * markets.length > 200_000) {
    throw new Error('The request exceeds 200,000 candles');
  }
  let resample: Interval | undefined;
  if (values.resample !== undefined) {
    if (
      !isInterval(values.resample) ||
      intervals[values.resample] <= step ||
      intervals[values.resample] % step !== 0
    ) {
      throw new Error(
        '--resample must be a larger supported interval that is a multiple of --interval',
      );
    }
    resample = values.resample;
  }

  await mkdir(cache, { recursive: true });
  if (!values.resume) {
    await rm(cache, { recursive: true, force: true });
    await mkdir(cache, { recursive: true });
    await atomicWrite(manifest, JSON.stringify(config, null, 2));
  }

  const allCandles: { market: string; candle: Candle }[] = [];
  const allFunding: Funding[] = [];
  const allReferences: {
    market: string;
    time: number;
    close: string;
    mark: string | null;
    index: string | null;
  }[] = [];
  const summaries = [];
  const resampled: {
    market: string;
    candle: Candle;
    samples: number;
    complete: boolean;
  }[] = [];

  for (const [index, market] of markets.entries()) {
    let metadata: Record<string, string | number | boolean | null>;
    if (market.product === 'spot') {
      const pair = await request(() =>
        client.getSpotCurrencyPair({ currency_pair: market.symbol }),
      );
      metadata = {
        base: pair.base ?? null,
        quote: pair.quote ?? null,
        status: pair.trade_status ?? null,
        pricePrecision: pair.precision ?? null,
        amountPrecision: pair.amount_precision ?? null,
      };
    } else {
      const settle = settleOf(market.product);
      const contract = await request(() =>
        client.getFuturesContract({ settle, contract: market.symbol }),
      );
      metadata = {
        settle,
        type: contract.type ?? null,
        contractMultiplier: contract.quanto_multiplier ?? null,
        fundingIntervalSeconds: contract.funding_interval ?? null,
      };
    }

    const candles = new Map<number, Candle>();
    const marks = new Map<number, Candle>();
    const indexes = new Map<number, Candle>();
    for (let cursor = start; cursor < end; cursor += pageSize * step) {
      const windowEnd = Math.min(end, cursor + pageSize * step);
      const file = path.join(cache, index + '-' + cursor + '.json');
      const saved = values.resume ? await readJson(file) : undefined;
      let page: Page;
      if (record(saved)) {
        page = {
          candles: list(saved.candles).map(normalise),
          mark: list(saved.mark).map(normalise),
          index: list(saved.index).map(normalise),
        };
        stats.reused++;
      } else {
        const range = { from: cursor, to: windowEnd - step };
        if (market.product === 'spot') {
          const response = await request(() =>
            client.getSpotCandles({
              currency_pair: market.symbol,
              interval,
              ...range,
            }),
          );
          list(response);
          page = { candles: response.map(fromSpot), mark: [], index: [] };
        } else {
          const settle = settleOf(market.product);
          const futures = async (prefix: string) => {
            const response = await request(() =>
              client.getFuturesCandles({
                settle,
                contract: prefix + market.symbol,
                interval,
                ...range,
              }),
            );
            list(response);
            return response.map((c) => fromFutures(c, prefix !== ''));
          };
          page = {
            candles: await futures(''),
            mark: config.references ? await futures('mark_') : [],
            index: config.references ? await futures('index_') : [],
          };
        }
        await atomicWrite(file, JSON.stringify(page));
      }
      stats.pages++;
      for (const [source, target] of [
        [page.candles, candles],
        [page.mark, marks],
        [page.index, indexes],
      ] as const) {
        for (const candle of source) {
          if (candle.time < cursor || candle.time >= windowEnd) continue;
          if (candle.time % step !== 0) {
            throw new Error('Unexpected candle time for ' + market.id);
          }
          if (
            Number(candle.high) <
              Math.max(
                Number(candle.open),
                Number(candle.close),
                Number(candle.low),
              ) ||
            Number(candle.low) >
              Math.min(Number(candle.open), Number(candle.close))
          ) {
            throw new Error(
              'Inconsistent OHLC values for ' +
                market.id +
                ' at ' +
                iso(candle.time),
            );
          }
          target.set(candle.time, candle);
        }
      }
      console.error(
        market.id +
          ': processed through ' +
          iso(windowEnd) +
          (record(saved) ? ' (saved page)' : ''),
      );
    }

    const funding = new Map<number, Funding>();
    const availableFunding = Math.ceil(Date.now() / 1000) - 179 * 86400;
    if (market.product !== 'spot' && start < availableFunding) {
      console.error(
        market.id +
          ': funding history is unavailable for part of this range; requesting only the most recent 179 days',
      );
    }
    if (market.product !== 'spot') {
      const settle = settleOf(market.product);
      const downloadFunding = async (
        from: number,
        to: number,
      ): Promise<Funding[]> => {
        const file = path.join(
          cache,
          'funding-' + index + '-' + from + '-' + to + '.json',
        );
        const saved = values.resume ? await readJson(file) : undefined;
        if (Array.isArray(saved)) {
          return saved.map((item: unknown) => {
            if (!record(item) || typeof item.time !== 'number') {
              throw new Error('Invalid saved funding record');
            }
            return {
              market: market.id,
              time: item.time,
              rate: numeric(item.rate),
            };
          });
        }
        const response = await request(() =>
          client.getFundingRates({
            settle,
            contract: market.symbol,
            from,
            to,
            limit: 1000,
          }),
        );
        list(response);
        if (response.length >= 1000) {
          if (from === to)
            throw new Error('Too many funding records at ' + iso(from));
          const middle = Math.floor((from + to) / 2);
          return [
            ...(await downloadFunding(from, middle)),
            ...(await downloadFunding(middle + 1, to)),
          ];
        }
        const result = response
          .map((item) => ({
            market: market.id,
            time: Number(numeric(item.t)),
            rate: numeric(item.r),
          }))
          .filter((item) => item.time >= from && item.time <= to);
        await atomicWrite(file, JSON.stringify(result));
        return result;
      };
      const fundingStart = Math.max(start, availableFunding);
      for (let cursor = fundingStart; cursor < end; cursor += 30 * 86400) {
        const until = Math.min(end, cursor + 30 * 86400) - 1;
        for (const item of await downloadFunding(cursor, until)) {
          funding.set(item.time, item);
        }
      }
    }

    const sorted = [...candles.values()].sort((a, b) => a.time - b.time);
    const gaps: { from: string; to: string; missing: number }[] = [];
    let next = start;
    for (const candle of sorted) {
      if (candle.time > next) {
        gaps.push({
          from: iso(next),
          to: iso(candle.time),
          missing: (candle.time - next) / step,
        });
      }
      next = candle.time + step;
      allCandles.push({ market: market.id, candle });
      if (config.references && market.product !== 'spot') {
        allReferences.push({
          market: market.id,
          time: candle.time,
          close: candle.close,
          mark: marks.get(candle.time)?.close ?? null,
          index: indexes.get(candle.time)?.close ?? null,
        });
      }
    }
    if (next < end) {
      gaps.push({
        from: iso(next),
        to: iso(end),
        missing: (end - next) / step,
      });
    }

    if (resample) {
      const size = intervals[resample];
      const groups = new Map<number, Candle[]>();
      for (const candle of sorted) {
        const bucket = Math.floor(candle.time / size) * size;
        const group = groups.get(bucket);
        if (group) group.push(candle);
        else groups.set(bucket, [candle]);
      }
      for (const [time, group] of groups) {
        const first = group[0];
        const last = group[group.length - 1];
        if (!first || !last) continue;
        const sum = (key: 'volume' | 'turnover') =>
          String(
            Number(
              group
                .reduce((total, c) => total + Number(c[key]), 0)
                .toPrecision(15),
            ),
          );
        resampled.push({
          market: market.id,
          samples: group.length,
          complete: group.length === size / step,
          candle: {
            time,
            open: first.open,
            high: group.reduce(
              (v, c) => (Number(c.high) > Number(v) ? c.high : v),
              first.high,
            ),
            low: group.reduce(
              (v, c) => (Number(c.low) < Number(v) ? c.low : v),
              first.low,
            ),
            close: last.close,
            volume: sum('volume'),
            turnover: sum('turnover'),
          },
        });
      }
    }

    const fundingRows = [...funding.values()].sort((a, b) => a.time - b.time);
    allFunding.push(...fundingRows);
    const first = sorted[0];
    const last = sorted[sorted.length - 1];
    summaries.push({
      market: market.id,
      ...metadata,
      candles: sorted.length,
      expectedCandles: expected,
      missingCandles: gaps.reduce((n, g) => n + g.missing, 0),
      gaps,
      firstOpen: first?.open ?? null,
      lastClose: last?.close ?? null,
      changePercent:
        first && last && Number(first.open) !== 0
          ? Number(
              (
                ((Number(last.close) - Number(first.open)) /
                  Number(first.open)) *
                100
              ).toFixed(4),
            )
          : null,
      fundingRecords: fundingRows.length,
      fundingAvailableFrom:
        market.product === 'spot' || end <= availableFunding
          ? null
          : iso(Math.max(start, availableFunding)),
      fundingSum:
        market.product === 'spot' || end <= availableFunding
          ? null
          : Number(
              fundingRows
                .reduce((n, f) => n + Number(f.rate), 0)
                .toPrecision(12),
            ),
    });
  }

  controller.signal.throwIfAborted();
  const header = [
    'market',
    'start_time',
    'open',
    'high',
    'low',
    'close',
    'volume',
    'turnover',
  ];
  const row = ({ market, candle: c }: { market: string; candle: Candle }) => [
    market,
    iso(c.time),
    c.open,
    c.high,
    c.low,
    c.close,
    c.volume,
    c.turnover,
  ];
  await atomicWrite(
    path.join(output, 'candles.csv'),
    csv(header, allCandles.map(row)),
  );
  await atomicWrite(
    path.join(output, 'funding.csv'),
    csv(
      ['market', 'time', 'funding_rate'],
      allFunding.map((f) => [f.market, iso(f.time), f.rate]),
    ),
  );
  await atomicWrite(
    path.join(output, 'references.csv'),
    csv(
      ['market', 'start_time', 'trade_close', 'mark_close', 'index_close'],
      allReferences.map((r) => [
        r.market,
        iso(r.time),
        r.close,
        r.mark,
        r.index,
      ]),
    ),
  );
  await atomicWrite(
    path.join(output, 'data.json'),
    JSON.stringify(
      {
        interval,
        from: iso(start),
        to: iso(end),
        candles: allCandles.map(({ market, candle }) => ({
          market,
          ...candle,
          time: iso(candle.time),
        })),
        funding: allFunding.map((f) => ({ ...f, time: iso(f.time) })),
        references: allReferences.map((r) => ({ ...r, time: iso(r.time) })),
        markets: summaries,
      },
      null,
      2,
    ) + '\n',
  );
  if (resample) {
    await atomicWrite(
      path.join(output, 'resampled-' + resample + '.csv'),
      csv(
        [...header, 'source_candles', 'complete'],
        resampled.map((r) => [...row(r), r.samples, r.complete]),
      ),
    );
  }
  console.table(
    summaries.map((s) => ({
      market: s.market,
      candles: s.candles,
      missing: s.missingCandles,
      firstOpen: s.firstOpen,
      lastClose: s.lastClose,
      fundingRecords: s.fundingRecords,
      fundingSum: s.fundingSum,
    })),
  );
  console.log(
    'Saved data in ' +
      output +
      '. Pages processed: ' +
      stats.pages +
      ', reused: ' +
      stats.reused,
  );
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
