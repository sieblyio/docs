import { appendFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  RestClientV5,
  type GetOpenInterestParamsV5,
  type LongShortRatioV5,
  type OpenInterestIntervalV5,
  type OpenInterestV5,
} from 'bybit-api';

const intervals = {
  '5min': 5 * 60_000,
  '15min': 15 * 60_000,
  '30min': 30 * 60_000,
  '1h': 60 * 60_000,
  '4h': 4 * 60 * 60_000,
  '1d': 24 * 60 * 60_000,
} satisfies Record<OpenInterestIntervalV5, number>;

export type Category = 'linear' | 'inverse';
export type OpenInterestClient = Pick<
  RestClientV5,
  'getOpenInterest' | 'getTickers' | 'getLongShortRatio'
>;

export interface HistoryOptions {
  category: Category;
  symbol: string;
  interval: OpenInterestIntervalV5;
  startTime: number;
  endTime: number;
  maxPages: number;
}

export interface HistoryPoint {
  timestamp: number;
  time: string;
  openInterest: number;
  singleOpenInterest: number | null;
  change: number | null;
  changePercent: number | null;
  buyRatio: number | null;
  sellRatio: number | null;
}

export interface CurrentOpenInterest {
  category: Category;
  symbol: string;
  unit: string;
  openInterest: number;
  openInterestValue: number | null;
  singleOpenInterest: number | null;
  markPrice: number | null;
  lastPrice: number | null;
  change24hPercent: number | null;
  fundingRate: number | null;
}

export interface Report {
  network: 'mainnet' | 'testnet';
  collectedAt: string;
  category: Category;
  symbol: string;
  interval: OpenInterestIntervalV5;
  unit: string;
  startTime: string;
  endTime: string;
  current: CurrentOpenInterest | null;
  history: HistoryPoint[];
  summary: {
    points: number;
    minimum: number;
    maximum: number;
    average: number;
    change: number;
    changePercent: number | null;
    gaps: number;
  } | null;
  pages: number;
  complete: boolean;
  errors: { section: string; message: string }[];
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function optionalNumber(value: string | undefined | null): number | null {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function requiredNumber(value: string, field: string): number {
  const n = optionalNumber(value);
  if (n === null || n < 0)
    throw new Error('Invalid Bybit ' + field + ': ' + value);
  return n;
}

function unwrap<T>(response: {
  retCode: number;
  retMsg: string;
  result: T;
}): T {
  if (response.retCode !== 0) {
    throw new Error('Bybit error ' + response.retCode + ': ' + response.retMsg);
  }
  return response.result;
}

function percent(change: number, base: number): number | null {
  return base === 0 ? null : (change / base) * 100;
}

export function unitFor(category: Category): string {
  return category === 'linear' ? 'base coin' : 'contracts';
}

export async function currentOpenInterest(
  client: OpenInterestClient,
  category: Category,
  symbols: string[],
): Promise<CurrentOpenInterest[]> {
  const rows: CurrentOpenInterest[] = [];
  // Read the category once when several symbols are requested.
  const params =
    symbols.length === 1
      ? { category, symbol: symbols[0] as string }
      : { category };
  const result = unwrap(await client.getTickers(params));
  for (const symbol of symbols) {
    const ticker = result.list.find((t) => t.symbol === symbol);
    if (!ticker)
      throw new Error('Bybit ' + category + ' symbol not found: ' + symbol);
    const change24h = optionalNumber(ticker.price24hPcnt);
    rows.push({
      category,
      symbol,
      unit: unitFor(category),
      openInterest: requiredNumber(ticker.openInterest, 'open interest'),
      openInterestValue: optionalNumber(ticker.openInterestValue),
      singleOpenInterest: optionalNumber(ticker.singleOpenInterest),
      markPrice: optionalNumber(ticker.markPrice),
      lastPrice: optionalNumber(ticker.lastPrice),
      change24hPercent: change24h === null ? null : change24h * 100,
      fundingRate: optionalNumber(ticker.fundingRate),
    });
  }
  return rows;
}

export async function downloadHistory(
  client: OpenInterestClient,
  options: HistoryOptions,
): Promise<{
  rows: OpenInterestV5[];
  pages: number;
  complete: boolean;
  error?: string;
}> {
  const rows = new Map<number, OpenInterestV5>();
  const cursors = new Set<string>();
  let cursor: string | undefined;
  let pages = 0;
  let complete = false;
  try {
    while (pages < options.maxPages) {
      const params: GetOpenInterestParamsV5 = {
        category: options.category,
        symbol: options.symbol,
        intervalTime: options.interval,
        startTime: options.startTime,
        endTime: options.endTime,
        limit: 200,
        ...(cursor ? { cursor } : {}),
      };
      const result = unwrap(await client.getOpenInterest(params));
      pages++;
      for (const row of result.list) {
        const timestamp = requiredNumber(row.timestamp, 'timestamp');
        requiredNumber(row.openInterest, 'open interest');
        if (timestamp >= options.startTime && timestamp <= options.endTime) {
          rows.set(timestamp, row);
        }
      }
      if (!result.nextPageCursor || result.list.length === 0) {
        complete = true;
        break;
      }
      if (cursors.has(result.nextPageCursor)) {
        throw new Error('Bybit returned a repeated pagination cursor.');
      }
      cursors.add(result.nextPageCursor);
      cursor = result.nextPageCursor;
    }
  } catch (error) {
    return {
      rows: [...rows.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v),
      pages,
      complete: false,
      error: message(error),
    };
  }
  return {
    rows: [...rows.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v),
    pages,
    complete,
    ...(!complete
      ? { error: 'Reached --max-pages before retrieving all history.' }
      : {}),
  };
}

export async function downloadRatios(
  client: OpenInterestClient,
  options: HistoryOptions,
): Promise<{ ratios: Map<number, LongShortRatioV5>; error?: string }> {
  const ratios = new Map<number, LongShortRatioV5>();
  const cursors = new Set<string>();
  let cursor: string | undefined;
  try {
    for (let page = 0; page < options.maxPages; page++) {
      const result = unwrap(
        await client.getLongShortRatio({
          category: options.category,
          symbol: options.symbol,
          period: options.interval,
          startTime: String(options.startTime),
          endTime: String(options.endTime),
          limit: 500,
          ...(cursor ? { cursor } : {}),
        }),
      );
      for (const row of result.list) ratios.set(Number(row.timestamp), row);
      if (!result.nextPageCursor || result.list.length === 0) {
        return { ratios };
      }
      if (cursors.has(result.nextPageCursor)) {
        throw new Error('Bybit returned a repeated long/short ratio cursor.');
      }
      cursors.add(result.nextPageCursor);
      cursor = result.nextPageCursor;
    }
    return {
      ratios,
      error: 'Reached --max-pages before retrieving all long/short ratios.',
    };
  } catch (error) {
    return { ratios, error: message(error) };
  }
}

export function historyPoints(
  rows: OpenInterestV5[],
  interval: OpenInterestIntervalV5,
  ratios: Map<number, LongShortRatioV5> = new Map(),
): HistoryPoint[] {
  return rows.map((row, i) => {
    const timestamp = Number(row.timestamp);
    const openInterest = requiredNumber(row.openInterest, 'open interest');
    const previous = rows[i - 1];
    const adjacent =
      previous !== undefined &&
      timestamp - Number(previous.timestamp) === intervals[interval];
    const previousValue = previous ? Number(previous.openInterest) : null;
    const change =
      adjacent && previousValue !== null ? openInterest - previousValue : null;
    const ratio = ratios.get(timestamp);
    return {
      timestamp,
      time: new Date(timestamp).toISOString(),
      openInterest,
      singleOpenInterest: optionalNumber(row.singleOpenInterest),
      change,
      changePercent:
        change !== null && previousValue !== null
          ? percent(change, previousValue)
          : null,
      buyRatio: optionalNumber(ratio?.buyRatio),
      sellRatio: optionalNumber(ratio?.sellRatio),
    };
  });
}

export async function buildReport(
  client: OpenInterestClient,
  options: HistoryOptions,
  network: Report['network'] = 'mainnet',
  includeRatios = true,
): Promise<Report> {
  const [currentResult, history, ratioResult] = await Promise.all([
    currentOpenInterest(client, options.category, [options.symbol]).then(
      (rows) => ({
        current: rows[0] ?? null,
        error: undefined as string | undefined,
      }),
      (error: unknown) => ({ current: null, error: message(error) }),
    ),
    downloadHistory(client, options),
    includeRatios
      ? downloadRatios(client, options)
      : Promise.resolve({
          ratios: new Map<number, LongShortRatioV5>(),
          error: undefined,
        }),
  ]);
  const errors: Report['errors'] = [];
  if (currentResult.error)
    errors.push({ section: 'current', message: currentResult.error });
  if (history.error)
    errors.push({ section: 'history', message: history.error });
  if (ratioResult.error)
    errors.push({ section: 'long-short-ratio', message: ratioResult.error });
  const points = historyPoints(
    history.rows,
    options.interval,
    ratioResult.ratios,
  );
  let summary: Report['summary'] = null;
  const first = points[0];
  const last = points[points.length - 1];
  if (first && last) {
    let minimum = first.openInterest;
    let maximum = first.openInterest;
    let total = 0;
    let gaps = 0;
    points.forEach((p, i) => {
      minimum = Math.min(minimum, p.openInterest);
      maximum = Math.max(maximum, p.openInterest);
      total += p.openInterest;
      const previous = points[i - 1];
      if (previous) {
        gaps += Math.max(
          0,
          Math.round(
            (p.timestamp - previous.timestamp) / intervals[options.interval],
          ) - 1,
        );
      }
    });
    const change = last.openInterest - first.openInterest;
    summary = {
      points: points.length,
      minimum,
      maximum,
      average: total / points.length,
      change,
      changePercent: percent(change, first.openInterest),
      gaps,
    };
  }
  return {
    network,
    collectedAt: new Date().toISOString(),
    category: options.category,
    symbol: options.symbol,
    interval: options.interval,
    unit: unitFor(options.category),
    startTime: new Date(options.startTime).toISOString(),
    endTime: new Date(options.endTime).toISOString(),
    current: currentResult.current,
    history: points,
    summary,
    pages: history.pages,
    complete: errors.length === 0,
    errors,
  };
}

function csvCell(value: string | number | null): string {
  if (value === null) return '';
  const s = String(value);
  const safe =
    typeof value === 'string' && /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
  return /[",\r\n]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe;
}

export function toCsv(report: Report): string {
  const lines: (string | number | null)[][] = [
    [
      'network',
      'category',
      'symbol',
      'unit',
      'time_utc',
      'open_interest',
      'single_open_interest',
      'change',
      'change_percent',
      'long_ratio',
      'short_ratio',
    ],
  ];
  for (const p of report.history) {
    lines.push([
      report.network,
      report.category,
      report.symbol,
      report.unit,
      p.time,
      p.openInterest,
      p.singleOpenInterest,
      p.change,
      p.changePercent,
      p.buyRatio,
      p.sellRatio,
    ]);
  }
  return lines.map((l) => l.map(csvCell).join(',')).join('\n') + '\n';
}

function integer(
  value: string,
  name: string,
  min: number,
  max: number,
): number {
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < min || n > max) {
    throw new Error(
      name + ' must be an integer from ' + min + ' to ' + max + '.',
    );
  }
  return n;
}

export function parseTime(value: string, name: string): number {
  const n = /^\d+$/.test(value)
    ? Number(value)
    : /^\d{4}-\d{2}-\d{2}(T.*(?:Z|[+-]\d{2}:\d{2}))?$/.test(value)
      ? Date.parse(value)
      : NaN;
  if (
    !Number.isSafeInteger(n) ||
    n < 0 ||
    !Number.isFinite(new Date(n).getTime())
  ) {
    throw new Error(
      name + ' must be Unix milliseconds or an ISO 8601 date with a time zone.',
    );
  }
  return n;
}

function symbolsFrom(value: string): string[] {
  const symbols = [
    ...new Set(value.split(',').map((s) => s.trim().toUpperCase())),
  ];
  if (
    symbols.length > 20 ||
    symbols.some((s) => !/^[A-Z0-9][A-Z0-9-]{1,39}$/.test(s))
  ) {
    throw new Error('Specify between 1 and 20 valid Bybit symbols.');
  }
  return symbols;
}

async function save(
  file: string,
  content: string,
  append = false,
): Promise<void> {
  await mkdir(path.dirname(path.resolve(file)), { recursive: true });
  const fs = await import('node:fs/promises');
  await fs.writeFile(file, content, { mode: 0o600, flag: append ? 'a' : 'wx' });
}

export async function main(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {
      category: { type: 'string', default: 'linear' },
      symbols: { type: 'string', default: 'BTCUSDT,ETHUSDT,SOLUSDT' },
      interval: { type: 'string', default: '1h' },
      days: { type: 'string', default: '1' },
      start: { type: 'string' },
      end: { type: 'string' },
      'max-pages': { type: 'string', default: '20' },
      format: { type: 'string', default: 'table' },
      out: { type: 'string' },
      'no-ratios': { type: 'boolean', default: false },
      testnet: { type: 'boolean', default: false },
      count: { type: 'string', default: '10' },
      every: { type: 'string', default: '60' },
      threshold: { type: 'string', default: '5' },
    },
  });
  const command = positionals[0] ?? 'current';
  if (positionals.length > 2) throw new Error('Too many positional arguments.');
  if (values.category !== 'linear' && values.category !== 'inverse') {
    throw new Error('--category must be linear or inverse.');
  }
  const category: Category = values.category;
  const format = values.format;
  if (!['table', 'json', 'csv'].includes(format)) {
    throw new Error('--format must be table, json or csv.');
  }
  const network = values.testnet ? 'testnet' : 'mainnet';
  const client = new RestClientV5({ testnet: values.testnet });

  const output = async (content: string) => {
    if (values.out) {
      await save(values.out, content);
      console.error('Wrote ' + values.out);
    } else {
      process.stdout.write(content);
    }
  };

  if (command === 'current' || command === 'monitor') {
    const fallback =
      category === 'inverse' &&
      !args.some((a) => a === '--symbols' || a.startsWith('--symbols='))
        ? 'BTCUSD,ETHUSD'
        : values.symbols;
    const symbols = symbolsFrom(positionals[1] ?? fallback);
    if (format === 'csv')
      throw new Error(
        'Use --format table or json for current data and monitoring.',
      );
    const count =
      command === 'monitor' ? integer(values.count, '--count', 1, 10_000) : 1;
    const every = integer(values.every, '--every', 5, 86400);
    const threshold = Number(values.threshold);
    if (!Number.isFinite(threshold) || threshold <= 0) {
      throw new Error('--threshold must be a positive percentage.');
    }
    if (command === 'monitor' && !values.out) {
      throw new Error('Specify --out with a new file for monitoring records.');
    }
    if (command === 'monitor' && values.out) await save(values.out, '');
    const baseline = new Map<string, number>();
    for (let i = 0; i < count; i++) {
      try {
        const current = await currentOpenInterest(client, category, symbols);
        const rows = current.map((row) => {
          if (!baseline.has(row.symbol))
            baseline.set(row.symbol, row.openInterest);
          const initial = baseline.get(row.symbol) ?? row.openInterest;
          const changePercent = percent(row.openInterest - initial, initial);
          return {
            ...row,
            changeFromBaselinePercent: changePercent,
            alert:
              changePercent !== null && Math.abs(changePercent) >= threshold,
          };
        });
        const record = { network, collectedAt: new Date().toISOString(), rows };
        if (command === 'monitor' && values.out) {
          await appendFile(values.out, JSON.stringify(record) + '\n');
          console.table(
            rows.map((r) => ({
              time: record.collectedAt,
              symbol: r.symbol,
              openInterest: r.openInterest,
              unit: r.unit,
              changePercent: r.changeFromBaselinePercent,
              alert: r.alert,
            })),
          );
        } else if (format === 'json') {
          await output(JSON.stringify(record, null, 2) + '\n');
        } else {
          const columns = [
            'symbol',
            'category',
            'unit',
            'openInterest',
            'openInterestValue',
            'singleOpenInterest',
            'markPrice',
            'fundingRate',
          ] as const;
          const table =
            [
              columns.join(' | '),
              ...current.map((r) =>
                columns.map((c) => String(r[c] ?? '')).join(' | '),
              ),
            ].join('\n') + '\n';
          await output(table);
        }
      } catch (error) {
        if (command === 'current') throw error;
        const record = {
          network,
          collectedAt: new Date().toISOString(),
          error: message(error),
        };
        if (values.out)
          await appendFile(values.out, JSON.stringify(record) + '\n');
        console.error(record.error);
        process.exitCode = 2;
      }
      if (i + 1 < count) await sleep(every * 1000);
    }
    return;
  }

  if (command !== 'history') {
    throw new Error('Use current, history or monitor.');
  }
  const symbols = symbolsFrom(
    positionals[1] ?? (category === 'inverse' ? 'BTCUSD' : 'BTCUSDT'),
  );
  const symbol = symbols[0];
  if (!symbol || symbols.length !== 1)
    throw new Error('History accepts one symbol.');
  if (!Object.prototype.hasOwnProperty.call(intervals, values.interval)) {
    throw new Error(
      '--interval must be one of ' + Object.keys(intervals).join(', ') + '.',
    );
  }
  const interval = values.interval as OpenInterestIntervalV5;
  const days = integer(values.days, '--days', 1, 365);
  const endTime = values.end ? parseTime(values.end, '--end') : Date.now();
  const startTime = values.start
    ? parseTime(values.start, '--start')
    : endTime - days * 86_400_000;
  if (startTime >= endTime)
    throw new Error('--start must be earlier than --end.');
  const report = await buildReport(
    client,
    {
      category,
      symbol,
      interval,
      startTime,
      endTime,
      maxPages: integer(values['max-pages'], '--max-pages', 1, 1000),
    },
    network,
    !values['no-ratios'],
  );
  if (format === 'csv') await output(toCsv(report));
  else if (format === 'json')
    await output(JSON.stringify(report, null, 2) + '\n');
  else {
    const columns: (keyof HistoryPoint)[] = [
      'time',
      'openInterest',
      'singleOpenInterest',
      'change',
      'changePercent',
      'buyRatio',
      'sellRatio',
    ];
    const table =
      [
        report.symbol +
          ' (' +
          report.category +
          ', ' +
          report.unit +
          ', ' +
          network +
          ')',
        columns.join(' | '),
        ...report.history.map((p) =>
          columns.map((c) => String(p[c] ?? '')).join(' | '),
        ),
        'Summary: ' + JSON.stringify(report.summary),
      ].join('\n') + '\n';
    await output(table);
  }
  if (!report.complete) {
    for (const error of report.errors)
      console.error(error.section + ': ' + error.message);
    process.exitCode = 2;
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main(process.argv.slice(2))
    .then(() => process.exit(process.exitCode ?? 0))
    .catch((error: unknown) => {
      console.error(message(error));
      process.exit(1);
    });
}
