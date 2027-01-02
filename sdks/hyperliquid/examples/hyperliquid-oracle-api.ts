import {
  RestClient,
  WebsocketClient,
  type FundingHistory,
  type GetFundingHistoryRequest,
  type PerpAssetContext,
  type WebsocketSubscription,
} from '@siebly/hyperliquid-api';

import { writeFile } from 'node:fs/promises';
import {} from 'node:crypto';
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

function optional(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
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

function positive(raw: string | undefined, name: string): number {
  const n = raw !== undefined && raw.trim() !== '' ? Number(raw) : NaN;
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error('--' + name + ' must be a positive number');
  }
  return n;
}

function list(raw: string, max = 10): string[] {
  const result = [...new Set(raw.split(',').map((x) => x.trim()))];
  if (result.length > max || result.some((x) => !x)) {
    throw new Error('Use 1 to ' + max + ' comma-separated values');
  }
  return result;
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

const client = new RestClient(
  { testnet: values.testnet ?? false },
  { timeout: 10_000 },
);

function bps(value: number | null, reference: number | null): number | null {
  if (value === null || reference === null || reference <= 0) return null;
  return ((value - reference) / reference) * 10_000;
}

function oracleRow(coin: string, dex: string, c: PerpAssetContext): Row {
  const oracle = optional(c.oraclePx);
  const mark = optional(c.markPx);
  const mid = optional(c.midPx);
  const premium = optional(c.premium);
  const funding = optional(c.funding);
  return {
    coin,
    dex: dex || 'main',
    oraclePrice: oracle,
    markPrice: mark,
    midPrice: mid,
    impactBid: c.impactPxs ? optional(c.impactPxs[0]) : null,
    impactAsk: c.impactPxs ? optional(c.impactPxs[1]) : null,
    markDeviationBps: bps(mark, oracle),
    midDeviationBps: bps(mid, oracle),
    premiumBps: premium === null ? null : premium * 10_000,
    fundingRate: funding,
  };
}

async function snapshot(selection: string): Promise<Result> {
  const dexs =
    selection === 'all'
      ? (await client.getPerpDexs()).map((d) => (d ? d.name : ''))
      : [selection === 'main' ? '' : selection];
  const rows: Row[] = [];
  const errors: Failure[] = [];
  for (let i = 0; i < dexs.length; i += 3) {
    const batch = dexs.slice(i, i + 3);
    const results = await Promise.allSettled(
      batch.map(async (dex) => {
        const [meta, contexts] = await client.getPerpAssetContexts(
          dex ? { dex } : {},
        );
        const out: Row[] = [];
        meta.universe.forEach((asset, index) => {
          if (asset.isDelisted) return;
          const c = contexts[index];
          if (!c) throw new Error('Missing context for ' + asset.name);
          out.push(oracleRow(asset.name, dex, c));
        });
        return out;
      }),
    );
    results.forEach((r, j) => {
      if (r.status === 'fulfilled') rows.push(...r.value);
      else
        errors.push({ source: batch[j] || 'main', error: message(r.reason) });
    });
  }
  if (!rows.length && errors.length) {
    throw new Error(errors.map((e) => e.source + ': ' + e.error).join('; '));
  }
  return resultOf({}, rows, errors);
}

async function prices(anomalies: boolean): Promise<Result> {
  const coins = values.coins === undefined ? undefined : list(values.coins, 20);
  const limit = integer('limit', 20, 1, 500);
  const threshold = positive(values.threshold ?? '10', 'threshold');
  let selection = values.dex ?? 'main';
  if (values.dex === undefined && coins) {
    const dexs = new Set(
      coins.map((c) => (c.includes(':') ? c.slice(0, c.indexOf(':')) : 'main')),
    );
    const only = [...dexs][0];
    selection = dexs.size === 1 && only ? only : 'all';
  }
  const snap = await snapshot(selection);
  const errors = (snap.data as { errors: Failure[] }).errors;
  let rows = snap.rows;
  const missing: string[] = [];
  if (coins) {
    rows = [];
    for (const coin of coins) {
      const found = snap.rows.find((r) => r.coin === coin);
      if (found) rows.push(found);
      else missing.push(coin);
    }
  }
  if (anomalies) {
    rows = rows
      .filter(
        (r) =>
          typeof r.markDeviationBps === 'number' &&
          Math.abs(r.markDeviationBps) >= threshold,
      )
      .sort(
        (a, b) =>
          Math.abs(Number(b.markDeviationBps)) -
          Math.abs(Number(a.markDeviationBps)),
      );
  }
  const matching = rows.length;
  rows = rows.slice(0, limit);
  const allErrors = [
    ...errors,
    ...missing.map((coin) => ({
      source: coin,
      error: 'No active perpetual market found',
    })),
  ];
  return resultOf(
    {
      dex: selection,
      matching,
      ...(anomalies ? { thresholdBps: threshold } : {}),
    },
    rows,
    allErrors,
  );
}

async function history(): Promise<Result> {
  const coin = values.coin ?? 'BTC';
  const hours = integer('hours', 24, 1, 720);
  const end = Date.now();
  let start = end - hours * 3_600_000;
  const unique = new Map<number, FundingHistory>();
  let complete = false;
  for (let page = 0; page < 5; page++) {
    const request: GetFundingHistoryRequest = {
      coin,
      startTime: start,
      endTime: end,
    };
    const data = await client.getFundingHistory(request);
    let latest = start - 1;
    let added = 0;
    for (const item of data) {
      if (item.time < start || item.time > end) continue;
      if (!unique.has(item.time)) {
        unique.set(item.time, item);
        added++;
      }
      latest = Math.max(latest, item.time);
    }
    if (data.length < 500) {
      complete = true;
      break;
    }
    if (!added || latest < start) break;
    start = latest + 1;
  }
  const premiums: number[] = [];
  const rows: Row[] = [...unique.values()]
    .sort((a, b) => a.time - b.time)
    .map((f) => {
      const p = optional(f.premium);
      if (p !== null) premiums.push(p * 10_000);
      return {
        time: new Date(f.time).toISOString(),
        coin: f.coin,
        premiumBps: p === null ? null : p * 10_000,
        fundingRate: optional(f.fundingRate),
      };
    });
  if (!rows.length) throw new Error('No premium history found for ' + coin);
  return resultOf(
    {
      coin,
      hours,
      summary: {
        records: rows.length,
        averagePremiumBps: premiums.length
          ? premiums.reduce((a, b) => a + b, 0) / premiums.length
          : null,
        minimumPremiumBps: premiums.length ? Math.min(...premiums) : null,
        maximumPremiumBps: premiums.length ? Math.max(...premiums) : null,
        positivePremiumRecords: premiums.filter((p) => p > 0).length,
      },
    },
    rows,
    complete
      ? []
      : [{ source: coin, error: 'Premium history may be incomplete' }],
  );
}

async function operators(): Promise<Result> {
  const dexs = await client.getPerpDexs();
  const rows: Row[] = [];
  for (const d of dexs) {
    if (!d) continue;
    if (values.dex !== undefined && values.dex !== d.name) continue;
    rows.push({
      dex: d.name,
      name: d.fullName,
      deployer: d.deployer,
      oracleUpdater: d.oracleUpdater,
    });
  }
  if (values.dex !== undefined && !rows.length) {
    throw new Error('Unknown HIP-3 DEX: ' + values.dex);
  }
  return resultOf({}, rows);
}

function isPerpContext(value: unknown): value is PerpAssetContext {
  return (
    record(value) &&
    typeof value.oraclePx === 'string' &&
    typeof value.markPx === 'string'
  );
}

async function stream(): Promise<void> {
  const coins = list(values.coins ?? 'BTC,ETH,HYPE', 10);
  if (coins.some((c) => c.includes('/') || c.startsWith('@'))) {
    throw new Error('Oracle prices are available for perpetual markets only');
  }
  const seconds = integer('seconds', 30, 1, 3600);
  const threshold = positive(values.threshold ?? '10', 'threshold');
  for (const coin of coins) {
    const asset = await client.resolveAsset(coin);
    if (asset.kind !== 'perp' && asset.kind !== 'hip3') {
      throw new Error('Not a perpetual market: ' + coin);
    }
  }
  const ws = new WebsocketClient(
  { testnet: values.testnet ?? false },
  {
    trace() {},
    info() {},
    error(...args: unknown[]) {
      console.error(...args);
    },
  },
);
  await new Promise<void>((resolve, reject) => {
    let finished = false;
    let received = 0;
    const finish = (error?: unknown): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearInterval(watchdog);
      process.removeListener('SIGINT', stop);
      process.removeListener('SIGTERM', stop);
      ws.closeAll();
      if (error !== undefined) reject(error);
      else if (!received) reject(new Error('No oracle price updates received'));
      else resolve();
    };
    const stop = (): void => finish();
    const last = new Map<string, PerpAssetContext>();
    const timer = setTimeout(stop, seconds * 1000);
    const stale = new Set(coins);
    const watchdog = setInterval(() => {
      if (stale.size) {
        console.error(
          'No oracle update received yet for ' + [...stale].join(','),
        );
      }
    }, 60_000);
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    ws.on('message', (raw: unknown) => {
      if (
        !record(raw) ||
        raw.channel !== 'activeAssetCtx' ||
        !record(raw.data) ||
        typeof raw.data.coin !== 'string'
      )
        return;
      const event = { coin: raw.data.coin, ctx: raw.data.ctx };
      if (finished || !coins.includes(event.coin) || !record(event.ctx)) return;
      const merged = { ...last.get(event.coin), ...event.ctx };
      if (!isPerpContext(merged)) return;
      last.set(event.coin, merged as PerpAssetContext);
      received++;
      stale.delete(event.coin);
      const dex = event.coin.includes(':')
        ? event.coin.slice(0, event.coin.indexOf(':'))
        : '';
      const row = oracleRow(event.coin, dex, merged as PerpAssetContext);
      const deviation = row.markDeviationBps;
      console.log(
        JSON.stringify({
          receivedAt: new Date().toISOString(),
          ...row,
          deviationAlert:
            typeof deviation === 'number' && Math.abs(deviation) >= threshold,
        }),
      );
    });
    ws.on('exception', (error: unknown) =>
      finish(error ?? new Error('WebSocket error')),
    );
    const subscriptions: WebsocketSubscription[] = coins.map((coin) => ({
      type: 'activeAssetCtx',
      coin,
    }));
    ws.subscribe(subscriptions).catch(finish);
  });
}

const COMMANDS: Record<string, Option[]> = {
  current: ['dex', 'coins', 'limit'],
  deviations: ['dex', 'coins', 'limit', 'threshold'],
  history: ['coin', 'hours'],
  operators: ['dex'],
  stream: ['coins', 'seconds', 'threshold'],
  serve: ['dex', 'port', 'seconds'],
};

async function execute(command: string): Promise<Result> {
  switch (command) {
    case 'current':
      return prices(false);
    case 'deviations':
      return prices(true);
    case 'history':
      return history();
    case 'operators':
      return operators();
    default:
      throw new Error('Unknown command: ' + command);
  }
}

const RESOURCE = '/oracle';

async function snapshotForServer(selection: string): Promise<Result> {
  return snapshot(selection);
}
const DEFAULT_COMMAND = 'current';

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
  if (command === 'stream') return stream();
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
