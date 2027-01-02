import { appendFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  RestClient,
  type GetContractOpenInterestHistoryRequest,
  type GetTopTradersContractLongShortRatioRequest,
} from 'okx-api';

export type OpenInterestClient = Pick<
  RestClient,
  | 'getOpenInterest'
  | 'getOpenInterestHistory'
  | 'getLongShortContractRatio'
  | 'getContractsOpenInterestAndVolume'
  | 'getInstruments'
>;

export type InstrumentGroup = 'SWAP' | 'FUTURES' | 'OPTION';
export type Period = '5m' | '15m' | '30m' | '1H' | '4H' | '1D';

export const periods: Record<Period, number> = {
  '5m': 300_000,
  '15m': 900_000,
  '30m': 1_800_000,
  '1H': 3_600_000,
  '4H': 14_400_000,
  '1D': 86_400_000,
};

export interface CurrentOpenInterest {
  instId: string;
  instType: InstrumentGroup;
  contracts: number;
  currency: number;
  usd: number;
  timestamp: number;
  time: string;
}

export interface HistoryPoint {
  timestamp: number;
  time: string;
  contracts: number;
  currency: number;
  usd: number;
  longShortRatio: number | null;
  changeContracts: number | null;
  changePercent: number | null;
}

export interface CurrencyPoint {
  timestamp: number;
  time: string;
  openInterestUsd: number;
  volumeUsd: number;
}

function number(value: unknown, field: string): number {
  const n =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim() !== ''
        ? Number(value)
        : NaN;
  if (!Number.isFinite(n))
    throw new Error('Invalid OKX value for ' + field + '.');
  return n;
}

function list(value: unknown, field: string): unknown[] {
  if (!Array.isArray(value))
    throw new Error('Expected an array for ' + field + '.');
  return value;
}

export function percentage(current: number, previous: number): number | null {
  return previous === 0 ? null : ((current - previous) / previous) * 100;
}

export function parseTime(value: string): number {
  let result: number;
  if (/^\d+$/.test(value)) {
    result = Number(value);
  } else if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    result = Date.parse(value + 'T00:00:00Z');
  } else if (
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(
      value,
    )
  ) {
    result = Date.parse(value);
  } else {
    throw new Error(
      'Use a UTC date, an ISO date with a time zone, or Unix milliseconds: ' +
        value,
    );
  }
  if (
    !Number.isSafeInteger(result) ||
    result < 0 ||
    !Number.isFinite(new Date(result).getTime())
  ) {
    throw new Error('Invalid time: ' + value);
  }
  if (
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    new Date(result).toISOString().slice(0, 10) !== value
  ) {
    throw new Error('Invalid date: ' + value);
  }
  return result;
}

export async function currentOpenInterest(
  client: OpenInterestClient,
  instType: InstrumentGroup,
  filters: { symbols?: string[]; family?: string } = {},
): Promise<CurrentOpenInterest[]> {
  const symbols = [...new Set(filters.symbols ?? [])];
  if (symbols.length > 20) throw new Error('Select at most 20 instruments.');
  if (symbols.length && filters.family) {
    throw new Error('Use either --symbols or --family, not both.');
  }

  const raw: unknown[] = [];
  if (symbols.length === 1) {
    raw.push(
      ...list(
        await client.getOpenInterest({ instType, instId: symbols[0] }),
        'open interest',
      ),
    );
  } else {
    raw.push(
      ...list(
        await client.getOpenInterest({
          instType,
          ...(filters.family ? { instFamily: filters.family } : {}),
        }),
        'open interest',
      ),
    );
  }

  const selected = new Map<string, CurrentOpenInterest>();
  for (const item of raw) {
    if (!item || typeof item !== 'object')
      throw new Error('Invalid OKX open interest record.');
    const r = item as Record<string, unknown>;
    if (typeof r.instId !== 'string')
      throw new Error('OKX open interest record has no instrument ID.');
    if (r.instType !== instType) continue;
    if (symbols.length && !symbols.includes(r.instId)) continue;
    const timestamp = number(r.ts, 'ts');
    selected.set(r.instId, {
      instId: r.instId,
      instType,
      contracts: number(r.oi, 'oi'),
      currency: number(r.oiCcy, 'oiCcy'),
      usd: number(r.oiUsd, 'oiUsd'),
      timestamp,
      time: new Date(timestamp).toISOString(),
    });
  }
  for (const symbol of symbols) {
    if (!selected.has(symbol)) {
      throw new Error(
        'No ' + instType + ' open interest returned for ' + symbol + '.',
      );
    }
  }
  return [...selected.values()].sort((a, b) => b.usd - a.usd);
}

async function download(
  fetchPage: (request: {
    end: string;
    begin: string;
    limit: string;
  }) => Promise<unknown[]>,
  start: number,
  end: number,
  width: number,
  maxPages = 100,
): Promise<Map<number, unknown[]>> {
  const result = new Map<number, unknown[]>();
  let cursor = end;
  for (let page = 0; page < maxPages; page++) {
    const rows = list(
      await fetchPage({
        begin: String(start),
        end: String(cursor),
        limit: '100',
      }),
      'historical data',
    );
    if (!rows.length) return result;
    let oldest = Infinity;
    for (const row of rows) {
      const values = list(row, 'historical row');
      if (values.length < width)
        throw new Error('Incomplete OKX historical row.');
      const timestamp = number(values[0], 'timestamp');
      oldest = Math.min(oldest, timestamp);
      if (timestamp >= start && timestamp <= end) result.set(timestamp, values);
    }
    if (oldest > cursor)
      throw new Error(
        'OKX pagination returned timestamps outside the requested range.',
      );
    if (rows.length < 100 || oldest <= start) return result;
    const next = oldest - 1;
    if (next >= cursor)
      throw new Error('OKX pagination did not move backwards.');
    cursor = next;
  }
  throw new Error(
    'History needs more than ' +
      maxPages +
      ' pages. Choose a shorter range or a longer interval.',
  );
}

export async function historicalOpenInterest(
  client: OpenInterestClient,
  instId: string,
  period: Period,
  start: number,
  end: number,
  includeRatios = true,
) {
  validateRange(start, end, periods[period]);
  const data = await download(
    (range) => {
      const request: GetContractOpenInterestHistoryRequest = {
        instId,
        period,
        ...range,
      };
      return client.getOpenInterestHistory(request);
    },
    start,
    end,
    4,
  );
  const ratios = includeRatios
    ? await download(
        (range) => {
          const request: GetTopTradersContractLongShortRatioRequest = {
            instId,
            period,
            ...range,
          };
          return client.getLongShortContractRatio(request);
        },
        start,
        end,
        2,
      )
    : new Map<number, unknown[]>();

  const timestamps = [...data.keys()].sort((a, b) => a - b);
  let missingIntervals = 0;
  const points: HistoryPoint[] = timestamps.map((timestamp, i) => {
    const row = data.get(timestamp)!;
    const contracts = number(row[1], 'historical oi');
    const previous = i > 0 ? data.get(timestamps[i - 1]!)! : undefined;
    const previousTime = i > 0 ? timestamps[i - 1]! : timestamp;
    const consecutive =
      previous !== undefined && timestamp - previousTime === periods[period];
    if (previous && timestamp - previousTime > periods[period]) {
      missingIntervals += Math.max(
        0,
        Math.round((timestamp - previousTime) / periods[period]) - 1,
      );
    }
    const prev = previous ? number(previous[1], 'previous oi') : null;
    const ratio = ratios.get(timestamp);
    return {
      timestamp,
      time: new Date(timestamp).toISOString(),
      contracts,
      currency: number(row[2], 'historical oiCcy'),
      usd: number(row[3], 'historical oiUsd'),
      longShortRatio: ratio ? number(ratio[1], 'long/short ratio') : null,
      changeContracts: consecutive && prev !== null ? contracts - prev : null,
      changePercent:
        consecutive && prev !== null ? percentage(contracts, prev) : null,
    };
  });
  const first = points[0];
  const last = points[points.length - 1];
  return {
    instId,
    period,
    start: new Date(start).toISOString(),
    end: new Date(end).toISOString(),
    summary: {
      points: points.length,
      missingIntervals,
      minimumContracts: points.length
        ? Math.min(...points.map((p) => p.contracts))
        : null,
      maximumContracts: points.length
        ? Math.max(...points.map((p) => p.contracts))
        : null,
      averageContracts: points.length
        ? points.reduce((sum, p) => sum + p.contracts, 0) / points.length
        : null,
      changeContracts: first && last ? last.contracts - first.contracts : null,
      changePercent:
        first && last ? percentage(last.contracts, first.contracts) : null,
    },
    points,
  };
}

function validateRange(start: number, end: number, interval: number): void {
  if (start >= end)
    throw new Error('The start time must be before the end time.');
  if ((end - start) / interval > 10_000) {
    throw new Error(
      'The selected range exceeds 10,000 intervals. Use a shorter range or a longer interval.',
    );
  }
}

export async function currencyHistory(
  client: OpenInterestClient,
  ccy: string,
  period: '5m' | '1H' | '1D',
  start: number,
  end: number,
): Promise<CurrencyPoint[]> {
  validateRange(start, end, periods[period]);
  const rows = list(
    await client.getContractsOpenInterestAndVolume({
      ccy,
      period,
      begin: String(start),
      end: String(end),
    }),
    'currency history',
  );
  const points = new Map<number, CurrencyPoint>();
  for (const raw of rows) {
    const row = list(raw, 'currency row');
    if (row.length < 3) throw new Error('Incomplete OKX currency history row.');
    const timestamp = number(row[0], 'timestamp');
    if (timestamp < start || timestamp > end) continue;
    points.set(timestamp, {
      timestamp,
      time: new Date(timestamp).toISOString(),
      openInterestUsd: number(row[1], 'currency open interest'),
      volumeUsd: number(row[2], 'currency volume'),
    });
  }
  return [...points.values()].sort((a, b) => a.timestamp - b.timestamp);
}

export function toCsv<T extends object>(
  rows: T[],
  columns: (keyof T & string)[],
): string {
  const cell = (v: unknown): string => {
    if (v === null || v === undefined) return '';
    let text = String(v);
    if (typeof v === 'string' && /^\s*[=+@-]/.test(text)) text = "'" + text;
    return /[",\r\n]/.test(text)
      ? '"' + text.replaceAll('"', '""') + '"'
      : text;
  };
  return (
    [
      columns.join(','),
      ...rows.map((r) => columns.map((c) => cell(r[c])).join(',')),
    ].join('\n') + '\n'
  );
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
      name + ' must be an integer between ' + min + ' and ' + max + '.',
    );
  }
  return n;
}

function symbols(value: string): string[] {
  const result = [
    ...new Set(value.split(',').map((s) => s.trim().toUpperCase())),
  ];
  if (
    !result.length ||
    result.length > 20 ||
    result.some((s) => !/^[A-Z0-9]+(?:-[A-Z0-9.]+)+$/.test(s))
  ) {
    throw new Error(
      'Provide 1 to 20 OKX instrument IDs, such as BTC-USDT-SWAP.',
    );
  }
  return result;
}

const currentColumns: (keyof CurrentOpenInterest & string)[] = [
  'instId',
  'instType',
  'contracts',
  'currency',
  'usd',
  'timestamp',
  'time',
];

async function main(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      type: { type: 'string', default: 'SWAP' },
      symbols: { type: 'string' },
      family: { type: 'string' },
      all: { type: 'boolean', default: false },
      top: { type: 'string' },
      period: { type: 'string', default: '1H' },
      days: { type: 'string', default: '2' },
      start: { type: 'string' },
      end: { type: 'string' },
      'no-ratios': { type: 'boolean', default: false },
      demo: { type: 'boolean', default: false },
      format: { type: 'string', default: 'table' },
      out: { type: 'string' },
      count: { type: 'string', default: '5' },
      every: { type: 'string', default: '60' },
      threshold: { type: 'string', default: '2' },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help) {
    console.log(
      'Usage:\n' +
        '  node okx-open-interest-api.ts current [--type SWAP|FUTURES|OPTION] [--symbols BTC-USDT-SWAP,ETH-USDT-SWAP | --family BTC-USD | --all]\n' +
        '  node okx-open-interest-api.ts history BTC-USDT-SWAP [--period 1H] [--days 2] [--no-ratios]\n' +
        '  node okx-open-interest-api.ts currency BTC [--period 1H]\n' +
        '  node okx-open-interest-api.ts monitor --symbols BTC-USDT-SWAP --count 5 --every 60 --out monitor.ndjson\n' +
        'Options: --start TIME, --end TIME, --top N, --demo, --format table|json|csv, --out FILE',
    );
    return;
  }

  const command = positionals[0];
  const format = values.format;
  if (format !== 'table' && format !== 'json' && format !== 'csv') {
    throw new Error('--format must be table, json or csv.');
  }
  if (!['SWAP', 'FUTURES', 'OPTION'].includes(values.type)) {
    throw new Error('--type must be SWAP, FUTURES or OPTION.');
  }
  const instType = values.type as InstrumentGroup;
  const client = new RestClient(values.demo ? { demoTrading: true } : {});

  async function output(
    data: unknown,
    csv: string,
    table: object[],
  ): Promise<void> {
    const json = JSON.stringify(data, null, 2) + '\n';
    if (values.out) {
      await writeFile(values.out, format === 'csv' ? csv : json, {
        flag: 'wx',
      });
      console.error('Saved ' + values.out);
    } else if (format === 'json') {
      process.stdout.write(json);
    } else if (format === 'csv') {
      process.stdout.write(csv);
    } else {
      console.table(table);
    }
  }

  if (command === 'current' || command === 'monitor') {
    if (positionals.length !== 1)
      throw new Error(command + ' does not accept positional arguments.');
    const selectionCount =
      Number(values.symbols !== undefined) +
      Number(values.family !== undefined) +
      Number(values.all);
    if (selectionCount > 1)
      throw new Error('Use only one of --symbols, --family or --all.');
    const filters: { symbols?: string[]; family?: string } = {};
    if (values.family !== undefined) {
      filters.family = symbols(values.family)[0]!;
      if (symbols(values.family).length !== 1)
        throw new Error('--family accepts one instrument family.');
    } else if (!values.all) {
      if (instType !== 'SWAP' && values.symbols === undefined) {
        throw new Error(
          'For FUTURES or OPTION, provide --symbols, --family or --all.',
        );
      }
      filters.symbols = symbols(
        values.symbols ?? 'BTC-USDT-SWAP,ETH-USDT-SWAP',
      );
    }

    if (command === 'current') {
      let rows = await currentOpenInterest(client, instType, filters);
      if (values.top !== undefined)
        rows = rows.slice(0, integer(values.top, '--top', 1, 10000));
      await output(rows, toCsv(rows, currentColumns), rows);
      return;
    }

    if (!values.out)
      throw new Error(
        'monitor needs --out to create a new newline-delimited JSON file.',
      );
    const count = integer(values.count, '--count', 1, 1000);
    const every = integer(values.every, '--every', 5, 86400);
    const threshold = number(values.threshold, '--threshold');
    if (threshold < 0) throw new Error('--threshold cannot be negative.');
    await writeFile(values.out, '', { flag: 'wx' });
    let baseline: Map<string, CurrentOpenInterest> | undefined;
    for (let i = 0; i < count; i++) {
      if (i > 0) await sleep(every * 1000);
      const rows = await currentOpenInterest(client, instType, filters);
      baseline ??= new Map(rows.map((r) => [r.instId, r]));
      const capturedAt = new Date().toISOString();
      const readings = rows.map((r) => {
        const first = baseline!.get(r.instId);
        const changePercent = first
          ? percentage(r.contracts, first.contracts)
          : null;
        return {
          capturedAt,
          ...r,
          changePercent,
          alert: changePercent !== null && Math.abs(changePercent) >= threshold,
        };
      });
      const missing = [...baseline.keys()].filter(
        (id) => !rows.some((r) => r.instId === id),
      );
      await appendFile(
        values.out,
        JSON.stringify({ capturedAt, readings, missing }) + '\n',
      );
      console.log(
        capturedAt +
          ': ' +
          readings.length +
          ' instruments, ' +
          readings.filter((r) => r.alert).length +
          ' alerts' +
          (missing.length ? ', missing: ' + missing.join(', ') : '') +
          '.',
      );
    }
    return;
  }

  if (
    (command !== 'history' && command !== 'currency') ||
    positionals.length !== 2
  ) {
    throw new Error(
      'Choose current, history, currency or monitor. Run with --help for usage.',
    );
  }
  if (!Object.prototype.hasOwnProperty.call(periods, values.period)) {
    throw new Error('--period must be 5m, 15m, 30m, 1H, 4H or 1D.');
  }
  const period = values.period as Period;
  if (
    (values.start !== undefined && args.includes('--days')) ||
    (values.start !== undefined && args.some((a) => a.startsWith('--days=')))
  ) {
    throw new Error('Use either --start or --days.');
  }
  const days = integer(values.days, '--days', 1, 365);
  const end = values.end !== undefined ? parseTime(values.end) : Date.now();
  const start =
    values.start !== undefined
      ? parseTime(values.start)
      : end - days * 86_400_000;
  if (start < 0) throw new Error('The start time cannot precede 1970.');

  if (command === 'history') {
    const selected = symbols(positionals[1]!);
    if (selected.length !== 1)
      throw new Error('history accepts one instrument.');
    const instId = selected[0]!;
    const instruments = await client.getInstruments({ instType });
    if (!instruments.some((instrument) => instrument.instId === instId)) {
      throw new Error(
        instId + ' was not found among OKX ' + instType + ' instruments.',
      );
    }
    if (instType !== 'SWAP' && instType !== 'FUTURES') {
      throw new Error('This history command supports SWAP and FUTURES.');
    }
    const report = await historicalOpenInterest(
      client,
      instId,
      period,
      start,
      end,
      !values['no-ratios'],
    );
    await output(
      report,
      toCsv(report.points, [
        'timestamp',
        'time',
        'contracts',
        'currency',
        'usd',
        'longShortRatio',
        'changeContracts',
        'changePercent',
      ]),
      report.points,
    );
    console.error(
      report.summary.points +
        ' points; ' +
        report.summary.missingIntervals +
        ' missing intervals.',
    );
    return;
  }

  if (period !== '5m' && period !== '1H' && period !== '1D') {
    throw new Error('Currency history supports --period 5m, 1H or 1D.');
  }
  const ccy = positionals[1]!.toUpperCase();
  if (!/^[A-Z0-9]+$/.test(ccy))
    throw new Error('Provide a currency such as BTC.');
  const points = await currencyHistory(client, ccy, period, start, end);
  await output(
    points,
    toCsv(points, ['timestamp', 'time', 'openInterestUsd', 'volumeUsd']),
    points,
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    if (
      error !== null &&
      typeof error === 'object' &&
      !(error instanceof Error)
    ) {
      const e = error as Record<string, unknown>;
      console.error(
        typeof e.msg === 'string'
          ? 'OKX API error' +
              (e.code !== undefined ? ' ' + String(e.code) : '') +
              ': ' +
              e.msg
          : JSON.stringify(error),
      );
    } else {
      console.error(error instanceof Error ? error.message : String(error));
    }
    process.exitCode = 1;
  });
}
