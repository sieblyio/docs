import { open, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { FuturesClient as HtxClient } from '@siebly/htx-api';

type Numeric = string | number | null | undefined;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

interface Funding {
  asset: string;
  symbol: string;
  fundingRate: number;
  fundingPercent: number;
  intervalHours: number | null;
  eightHourPercent: number | null;
  annualisedPercent: number | null;
  nextFundingTime: string | null;
  payer: 'longs' | 'shorts' | 'neither';
}
interface RawFunding {
  symbol: string;
  rate: Numeric;
  intervalHours: Numeric;
  nextFundingTime: Numeric;
}
interface Settlement {
  asset: string;
  symbol: string;
  time: string;
  fundingRate: number;
  fundingPercent: number;
}
interface HistoryPage {
  rows: Array<{ time: number; rate: Numeric }>;
  done?: boolean;
}

const htx = new HtxClient();

function num(value: Numeric): number | null {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}
function check(ok: boolean, message: unknown): void {
  if (!ok)
    throw new Error(
      typeof message === 'string' ? message : JSON.stringify(message),
    );
}
function message(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error) ?? String(error);
  } catch {
    return String(error);
  }
}
function symbolFor(asset: string): string {
  return asset + '-USDT';
}

async function fetchFunding(assets: string[], all = false): Promise<Funding[]> {
  const wanted = new Map(assets.map((asset) => [symbolFor(asset), asset]));
  const found = new Map<string, RawFunding>();
  function add(row: RawFunding): void {
    const match = all ? /^([A-Z0-9]+)-USDT$/.exec(row.symbol) : null;
    const discovered = match?.[1]
      ? match[1] === 'XBT' && false
        ? 'BTC'
        : match[1]
      : undefined;
    const asset = all ? discovered : wanted.get(row.symbol);
    if (asset !== undefined && num(row.rate) !== null) found.set(asset, row);
  }
  {
    const [rates, info] = await Promise.all([
      htx.getLinearSwapFundingRates(),
      htx.getLinearSwapContractInfo({ business_type: 'swap' }),
    ]);
    check(rates.status === 'ok', rates);
    check(info.status === 'ok', info);
    const intervals = new Map(
      info.data.map((c) => [c.contract_code, c.settlement_period]),
    );
    for (const row of rates.data) {
      add({
        symbol: row.contract_code,
        rate: row.funding_rate,
        intervalHours: intervals.get(row.contract_code),
        nextFundingTime: row.funding_time,
      });
    }
  }
  return [...found].map(([asset, row]): Funding => {
    const rate = Number(row.rate);
    const interval = num(row.intervalHours);
    const hours = interval !== null && interval > 0 ? interval : null;
    const next = num(row.nextFundingTime);
    return {
      asset,
      symbol: row.symbol,
      fundingRate: rate,
      fundingPercent: rate * 100,
      intervalHours: hours,
      eightHourPercent: hours === null ? null : ((rate * 8) / hours) * 100,
      annualisedPercent:
        hours === null ? null : ((rate * 24 * 365) / hours) * 100,
      nextFundingTime:
        next !== null && next > 0 ? new Date(next).toISOString() : null,
      payer: rate > 0 ? 'longs' : rate < 0 ? 'shorts' : 'neither',
    };
  });
}

async function fetchHistory(
  funding: Funding,
  start: number,
  end: number,
): Promise<{ rows: Settlement[]; complete: boolean }> {
  const { symbol, asset } = funding;
  const records = new Map<number, Settlement>();
  let complete = true;

  function add(page: HistoryPage) {
    for (const row of page.rows) {
      const rate = num(row.rate);
      if (!Number.isFinite(row.time) || rate === null) {
        complete = false;
        continue;
      }
      if (row.time < start || row.time > end) continue;
      records.set(row.time, {
        asset,
        symbol,
        time: new Date(row.time).toISOString(),
        fundingRate: rate,
        fundingPercent: rate * 100,
      });
    }
  }

  function bounds(page: HistoryPage) {
    const values = page.rows.map((r) => r.time).filter(Number.isFinite);
    return { oldest: Math.min(...values), newest: Math.max(...values) };
  }

  async function backward(
    load: (to: number, page: number) => Promise<HistoryPage>,
  ) {
    let cursor = end;
    for (let page = 1; page <= 30; page++) {
      const result = await load(cursor, page);
      add(result);
      if (!result.rows.length || result.done) return;
      const { oldest } = bounds(result);
      if (oldest <= start) return;
      if (!Number.isFinite(oldest)) {
        complete = false;
        return;
      }
      // Numbered pages advance by page number, even when boundaries overlap.
      if (oldest > cursor) {
        complete = false;
        return;
      }
      cursor = oldest - 1;
    }
    complete = false;
  }

  await backward(async (_to, page) => {
    const res = await htx.getLinearSwapHistoricalFundingRate({
      contract_code: symbol,
      page_index: page,
      page_size: 50,
    });
    check(res.status === 'ok', res);
    return {
      rows: res.data.data.map((r) => ({
        time: Number(r.funding_time),
        rate: r.realized_rate ?? r.funding_rate,
      })),
      done: page >= Number(res.data.total_page),
    };
  });
  const rows = [...records.values()].sort((a, b) =>
    a.time.localeCompare(b.time),
  );
  return { rows, complete };
}
interface History {
  funding: Funding;
  rows: Settlement[];
  complete: boolean;
}

function statistics(h: History) {
  const rates = h.rows.map((r) => r.fundingRate);
  const sorted = [...rates].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  let signChanges = 0;
  let previous = 0;
  for (const rate of rates) {
    const sign = Math.sign(rate);
    if (sign !== 0 && previous !== 0 && sign !== previous) signChanges++;
    if (sign !== 0) previous = sign;
  }
  const mean = rates.length
    ? rates.reduce((a, b) => a + b, 0) / rates.length
    : null;
  const median = !sorted.length
    ? null
    : sorted.length % 2
      ? sorted[mid]!
      : (sorted[mid - 1]! + sorted[mid]!) / 2;
  return {
    asset: h.funding.asset,
    symbol: h.funding.symbol,
    records: rates.length,
    first: h.rows[0]?.time ?? null,
    last: h.rows[h.rows.length - 1]?.time ?? null,
    cumulativePercent: rates.reduce((a, b) => a + b, 0) * 100,
    meanPercent: mean === null ? null : mean * 100,
    medianPercent: median === null ? null : median * 100,
    minPercent: sorted.length ? sorted[0]! * 100 : null,
    maxPercent: sorted.length ? sorted[sorted.length - 1]! * 100 : null,
    positive: rates.filter((r) => r > 0).length,
    negative: rates.filter((r) => r < 0).length,
    signChanges,
    complete: h.complete,
  };
}

function groupHistory(h: History, group: string) {
  const groups = new Map<
    string,
    {
      asset: string;
      symbol: string;
      period: string;
      records: number;
      cumulativePercent: number;
    }
  >();
  for (const row of h.rows) {
    const period = row.time.slice(0, group === 'month' ? 7 : 10);
    const entry = groups.get(period) ?? {
      asset: row.asset,
      symbol: row.symbol,
      period,
      records: 0,
      cumulativePercent: 0,
    };
    entry.records++;
    entry.cumulativePercent += row.fundingPercent;
    groups.set(period, entry);
  }
  return [...groups.values()];
}

function csv(rows: object[]): string {
  if (!rows.length) return '';
  const keys = Object.keys(rows[0]!);
  const escape = (v: unknown): string => {
    if (v === null || v === undefined) return '';
    const s = String(v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  return (
    [
      keys.join(','),
      ...rows.map((r) =>
        keys.map((k) => escape((r as Record<string, unknown>)[k])).join(','),
      ),
    ].join('\n') + '\n'
  );
}

function numberOption(
  value: string,
  name: string,
  min: number,
  max: number,
  whole = false,
): number {
  const n = value.trim() === '' ? NaN : Number(value);
  if (
    !Number.isFinite(n) ||
    n < min ||
    n > max ||
    (whole && !Number.isInteger(n))
  ) {
    throw new Error(
      '--' +
        name +
        ' must be ' +
        (whole ? 'an integer' : 'a number') +
        ' from ' +
        min +
        ' to ' +
        max,
    );
  }
  return n;
}

function parseAssets(value: string): string[] {
  const assets = [
    ...new Set(value.split(',').map((s) => s.trim().toUpperCase())),
  ];
  if (assets.length > 10 || assets.some((s) => !/^[A-Z0-9]{1,30}$/.test(s))) {
    throw new Error(
      'Use up to 10 comma-separated asset tickers such as BTC,ETH',
    );
  }
  return assets;
}

function parseTime(value: string): number {
  if (
    !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2}))?$/.test(
      value,
    )
  ) {
    throw new Error(
      'Use a date such as 2026-12-01 or a timestamp with Z or a UTC offset',
    );
  }
  const t = Date.parse(value.length === 10 ? value + 'T00:00:00Z' : value);
  if (!Number.isFinite(t)) throw new Error('Invalid date: ' + value);
  return t;
}

function filterSort(
  rows: Funding[],
  sort: string,
  sign: string,
  limit: number,
): Funding[] {
  if (!['absolute', 'highest', 'lowest', 'next', 'symbol'].includes(sort)) {
    throw new Error('--sort must be absolute, highest, lowest, next or symbol');
  }
  if (!['all', 'positive', 'negative'].includes(sign))
    throw new Error('--sign must be all, positive or negative');
  const value = (r: Funding): number => {
    if (sort === 'symbol') return 0;
    if (sort === 'next')
      return r.nextFundingTime === null
        ? -Infinity
        : -Date.parse(r.nextFundingTime);
    if (r.annualisedPercent === null) return -Infinity;
    if (sort === 'highest') return r.annualisedPercent;
    if (sort === 'lowest') return -r.annualisedPercent;
    return Math.abs(r.annualisedPercent);
  };
  return rows
    .filter(
      (r) =>
        sign === 'all' ||
        (sign === 'positive' ? r.fundingRate > 0 : r.fundingRate < 0),
    )
    .sort((a, b) => {
      const x = value(a),
        y = value(b);
      return x === y ? a.symbol.localeCompare(b.symbol) : x > y ? -1 : 1;
    })
    .slice(0, limit);
}

class HttpError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
  }
}

async function selected(assets: string[]): Promise<Funding[]> {
  const rows = await fetchFunding(assets);
  const missing = assets.filter((a) => !rows.some((r) => r.asset === a));
  if (missing.length)
    throw new HttpError(
      'No HTX perpetual funding data for: ' + missing.join(', '),
      404,
    );
  return assets.map((a) => rows.find((r) => r.asset === a)!);
}

async function loadHistory(
  assets: string[],
  start: number,
  end: number,
): Promise<History[]> {
  const funds = await selected(assets);
  const result: History[] = [];
  for (const funding of funds) {
    result.push({ funding, ...(await fetchHistory(funding, start, end)) });
  }
  return result;
}

async function main(): Promise<void> {
  const args = process.argv
    .slice(2)
    .map((arg, i, all) => {
      const previous = all[i - 1];
      if ((previous === '--above' || previous === '--below') && /^-[0-9]/.test(arg))
        return null;
      const next = all[i + 1];
      if (
        (arg === '--above' || arg === '--below') &&
        next !== undefined &&
        /^-[0-9]/.test(next)
      )
        return arg + '=' + next;
      return arg;
    })
    .filter((arg): arg is string => arg !== null);
  const { values: v, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      assets: { type: 'string' },
      all: { type: 'boolean', default: false },
      sign: { type: 'string', default: 'all' },
      sort: { type: 'string', default: 'absolute' },
      limit: { type: 'string', default: '20' },
      days: { type: 'string' },
      from: { type: 'string' },
      to: { type: 'string' },
      group: { type: 'string', default: 'day' },
      notional: { type: 'string' },
      side: { type: 'string', default: 'long' },
      above: { type: 'string' },
      below: { type: 'string' },
      count: { type: 'string', default: '10' },
      interval: { type: 'string', default: '60' },
      seconds: { type: 'string', default: '600' },
      port: { type: 'string', default: '8787' },
      format: { type: 'string', default: 'json' },
      out: { type: 'string' },
      help: { type: 'boolean', default: false },
    },
  });
  if (v.help) {
    console.log(
      'Usage: node program.mts current|history|stats|estimate|watch|serve [options]',
    );
    return;
  }
  const command = positionals[0] ?? 'current';
  if (
    positionals.length > 1 ||
    !['current', 'history', 'stats', 'estimate', 'watch', 'serve'].includes(
      command,
    )
  ) {
    throw new Error(
      'Use one command: current, history, stats, estimate, watch or serve',
    );
  }
  const assets = parseAssets(v.assets ?? 'BTC,ETH,SOL');
  const limit = numberOption(v.limit, 'limit', 1, 2000, true);
  const format = v.format;
  if (!['json', 'csv', 'table'].includes(format))
    throw new Error('--format must be json, csv or table');
  if (
    v.all &&
    (!['current', 'watch'].includes(command) || v.assets !== undefined)
  ) {
    throw new Error(
      '--all is available for current and watch, without --assets',
    );
  }
  if (v.all && !true) throw new Error('Select up to 10 assets for HTX');
  filterSort([], v.sort, v.sign, limit);
  if (!['day', 'month'].includes(v.group))
    throw new Error('--group must be day or month');
  if (!['long', 'short'].includes(v.side))
    throw new Error('--side must be long or short');
  const days = numberOption(v.days ?? '7', 'days', 1, 30, true);
  const now = Date.now();
  const end = v.to ? parseTime(v.to) : now;
  const start = v.from ? parseTime(v.from) : end - days * DAY;
  if (v.from && v.days !== undefined)
    throw new Error('Use either --from or --days');
  if (start >= end || end > now || end - start > 30 * DAY) {
    throw new Error(
      'Use a past time range longer than zero and no longer than 30 days',
    );
  }
  const above =
    v.above === undefined
      ? null
      : numberOption(v.above, 'above', -1000000, 1000000);
  const below =
    v.below === undefined
      ? null
      : numberOption(v.below, 'below', -1000000, 1000000);

  async function emit(rows: object[], summary?: unknown): Promise<void> {
    const text =
      format === 'csv'
        ? csv(rows)
        : JSON.stringify(summary === undefined ? rows : summary, null, 2) +
          '\n';
    if (v.out) await writeFile(v.out, text, { flag: 'wx' });
    else if (format === 'table') console.table(rows);
    else process.stdout.write(text);
  }

  if (command === 'current') {
    const rows = v.all ? await fetchFunding([], true) : await selected(assets);
    await emit(filterSort(rows, v.sort, v.sign, limit));
    return;
  }

  if (command === 'history' || command === 'stats' || command === 'estimate') {
    const notional =
      command === 'estimate'
        ? numberOption(v.notional ?? '', 'notional', 0.01, 1000000000000)
        : 0;
    if (command !== 'estimate' && v.notional !== undefined)
      throw new Error('--notional is only used by estimate');
    const histories = await loadHistory(assets, start, end);
    for (const h of histories) {
      if (!h.complete) {
        console.error(
          'Warning: ' +
            h.funding.symbol +
            ' history is incomplete; reduce the requested time range.',
        );
        process.exitCode = 2;
      }
      if (!h.rows.length)
        console.error(
          'No historical funding records returned for ' + h.funding.symbol,
        );
    }
    if (command === 'history') {
      const rows = histories.flatMap((h) => h.rows);
      await emit(rows, {
        start: new Date(start).toISOString(),
        end: new Date(end).toISOString(),
        markets: histories.map(statistics),
        rows,
      });
    } else if (command === 'stats') {
      if (format === 'json') {
        const result = histories.map((h) => ({
          ...statistics(h),
          groups: groupHistory(h, v.group),
        }));
        await emit(result);
      } else {
        await emit(histories.flatMap((h) => groupHistory(h, v.group)));
      }
    } else {
      const direction = v.side === 'long' ? -1 : 1;
      await emit(
        histories.map((h) => {
          const f = h.funding;
          const current = f.fundingRate * notional * direction;
          return {
            asset: f.asset,
            symbol: f.symbol,
            side: v.side,
            notional,
            intervalHours: f.intervalHours,
            estimatedCurrentPayment: current,
            estimatedDailyPayment:
              f.intervalHours === null
                ? null
                : (current * 24) / f.intervalHours,
            historicalPayment:
              h.rows.reduce((sum, r) => sum + r.fundingRate, 0) *
              notional *
              direction,
            historicalRecords: h.rows.length,
            complete: h.complete,
          };
        }),
      );
    }
    return;
  }

  if (command === 'watch') {
    const count = numberOption(v.count, 'count', 1, 10000, true);
    const interval = numberOption(v.interval, 'interval', 10, 86400, true);
    if (format !== 'json')
      throw new Error('watch streams JSON lines; leave --format as json');
    const controller = new AbortController();
    const stop = () => controller.abort();
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    const previous = new Map<string, number>();
    const activeAlerts = new Set<string>();
    try {
      const file = v.out ? await open(v.out, 'wx') : null;
      try {
        const record = async (entry: object) => {
          const line =
            JSON.stringify({ observedAt: new Date().toISOString(), ...entry }) +
            '\n';
          if (file) await file.writeFile(line);
          else process.stdout.write(line);
        };
        for (let i = 0; i < count && !controller.signal.aborted; i++) {
          try {
            const rows = v.all
              ? await fetchFunding([], true)
              : await selected(assets);
            await record({
              type: 'snapshot',
              rows: filterSort(rows, v.sort, v.sign, limit),
            });
            for (const row of rows) {
              const sign = Math.sign(row.fundingRate);
              const before = previous.get(row.symbol);
              if (sign !== 0) {
                if (before !== undefined && before !== sign) {
                  await record({
                    type: 'sign-change',
                    asset: row.asset,
                    symbol: row.symbol,
                    funding: row,
                  });
                }
                previous.set(row.symbol, sign);
              }
              const annual = row.annualisedPercent;
              const conditions: Array<[string, number | null, boolean]> = [
                [
                  'above',
                  above,
                  above !== null && annual !== null && annual > above,
                ],
                [
                  'below',
                  below,
                  below !== null && annual !== null && annual < below,
                ],
              ];
              for (const [condition, threshold, active] of conditions) {
                const key = row.symbol + ':' + condition;
                if (active && !activeAlerts.has(key)) {
                  activeAlerts.add(key);
                  await record({
                    type: 'alert',
                    condition,
                    threshold,
                    funding: row,
                  });
                } else if (!active) activeAlerts.delete(key);
              }
            }
          } catch (error) {
            process.exitCode = 1;
            await record({ type: 'error', error: message(error) });
          }
          if (i + 1 < count) {
            try {
              await sleep(interval * 1000, undefined, {
                signal: controller.signal,
              });
            } catch (error) {
              if (!controller.signal.aborted) throw error;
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

  const port = numberOption(v.port, 'port', 1, 65535, true);
  const seconds = numberOption(v.seconds, 'seconds', 1, 86400, true);
  const cache = new Map<string, { expires: number; value: Promise<unknown> }>();
  let active = 0;
  const server = createServer(async (req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(JSON.stringify(body));
    };
    if (req.method !== 'GET') {
      send(405, { error: 'Use GET' });
      return;
    }
    let acquired = false;
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (!['/funding', '/history'].includes(url.pathname)) {
        send(404, { error: 'Use /funding or /history' });
        return;
      }
      const requested =
        url.searchParams.get('assets') ?? v.assets ?? 'BTC,ETH,SOL';
      const scan = requested === 'all' && url.pathname === '/funding';
      let list: string[];
      let requestedDays: number;
      const order = url.searchParams.get('sort') ?? v.sort;
      const sign = url.searchParams.get('sign') ?? v.sign;
      try {
        list = scan ? [] : parseAssets(requested);
        if (scan && !true) throw new Error('Select up to 10 assets for HTX');
        requestedDays = numberOption(
          url.searchParams.get('days') ?? String(days),
          'days',
          1,
          30,
          true,
        );
        filterSort([], order, sign, limit);
      } catch (error) {
        throw new HttpError(message(error), 400);
      }
      const key = JSON.stringify([
        url.pathname,
        scan,
        list,
        requestedDays,
        order,
        sign,
      ]);
      const saved = cache.get(key);
      if (saved && saved.expires > Date.now()) {
        send(200, await saved.value);
        return;
      }
      if (active >= 4) {
        send(429, { error: 'Too many concurrent requests' });
        return;
      }
      active++;
      acquired = true;
      const value = (async () => {
        const endTime = Date.now();
        const retrievedAt = new Date(endTime).toISOString();
        if (url.pathname === '/funding') {
          const rows = await fetchFunding(list, scan);
          return {
            retrievedAt,
            rows: filterSort(rows, order, sign, limit),
            missing: list.filter((a) => !rows.some((r) => r.asset === a)),
          };
        }
        const histories = await loadHistory(
          list,
          endTime - requestedDays * DAY,
          endTime,
        );
        return {
          retrievedAt,
          markets: histories.map((h) => ({ ...statistics(h), rows: h.rows })),
        };
      })();
      for (const [k, entry] of cache)
        if (entry.expires <= Date.now()) cache.delete(k);
      if (cache.size >= 100) {
        const first = cache.keys().next().value;
        if (first !== undefined) cache.delete(first);
      }
      cache.set(key, { expires: Date.now() + 15000, value });
      try {
        send(200, await value);
      } catch (error) {
        if (cache.get(key)?.value === value) cache.delete(key);
        throw error;
      }
    } catch (error) {
      if (!res.headersSent)
        send(error instanceof HttpError ? error.status : 502, {
          error: message(error),
        });
      else res.end();
    } finally {
      if (acquired) active--;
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
}

main().catch((error: unknown) => {
  console.error(message(error));
  process.exitCode = 1;
});
