import { readFile, writeFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import {
  RestClient,
  type ExchangeStatus,
  type PerpMetaAndAssetContexts,
  type PerpDexLimits,
  type OrderBookResponse,
} from '@siebly/hyperliquid-api';
import { createServer } from 'node:http';

const { values: v, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    dex: { type: 'string' },
    coins: { type: 'string' },
    every: { type: 'string' },
    count: { type: 'string' },
    port: { type: 'string' },
    out: { type: 'string' },
    from: { type: 'string' },
    timeout: { type: 'string' },
    testnet: { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h' },
  },
});

const network = v.testnet ? 'testnet' : 'mainnet';
const client = new RestClient({ testnet: v.testnet ?? false });

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
function must<T>(value: T | undefined, error: string): T {
  if (value === undefined || value === '') throw new Error(error);
  return value;
}
function int(
  value: string | undefined,
  fallback: number,
  name: string,
  min: number,
  max: number,
): number {
  const n = value === undefined ? fallback : Number(value);
  if (
    (value !== undefined && !value.trim()) ||
    !Number.isSafeInteger(n) ||
    n < min ||
    n > max
  )
    throw new Error(
      '--' + name + ' must be an integer from ' + min + ' to ' + max + '.',
    );
  return n;
}

function list(value: string, max = 10): string[] {
  const result = [
    ...new Set(
      value
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
  if (!result.length || result.length > max)
    throw new Error('Pass between 1 and ' + max + ' comma-separated values.');
  return result;
}

async function limited<T, R>(
  items: T[],
  fn: (item: T) => Promise<R>,
  concurrency = 3,
): Promise<R[]> {
  const out: R[] = new Array<R>(items.length);
  let next = 0;
  async function worker(): Promise<void> {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i] as T);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, worker),
  );
  return out;
}
async function timed<T>(task: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      task,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('Request timed out after ' + ms + ' ms.')),
          ms,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
async function output(data: unknown): Promise<void> {
  const text = JSON.stringify(data, null, 2) + '\n';
  if (v.out) {
    await writeFile(v.out, text, { flag: 'wx' });
    console.error('Saved ' + v.out);
  } else process.stdout.write(text);
}

interface Probe {
  name: string;
  ok: boolean;
  latencyMs: number;
  error: string | null;
}
interface Report {
  kind: 'hyperliquid-status';
  network: string;
  checkedAt: string;
  status: 'up' | 'degraded' | 'down';
  exchangeTime: string | null;
  clockOffsetMs: number | null;
  specialStatuses: string | null;
  latency: { medianMs: number | null; maxMs: number | null };
  probes: Probe[];
  details: Record<string, unknown>;
  atOpenInterestCap: string[];
  warnings: string[];
}

const timeout = int(v.timeout, 8000, 'timeout', 500, 60000);

async function report(): Promise<Report> {
  const probes: Probe[] = [];
  const details: Record<string, unknown> = {};
  const warnings: string[] = [];
  let exchangeTime: string | null = null;
  let clockOffsetMs: number | null = null;
  let specialStatuses: string | null = null;
  let caps: string[] = [];
  const dex = v.dex?.trim() || undefined;
  const suffix = dex ? { dex } : {};

  async function probe<T>(
    name: string,
    fn: () => Promise<T>,
  ): Promise<T | undefined> {
    const start = performance.now();
    try {
      const result = await timed(fn(), timeout);
      probes.push({
        name,
        ok: true,
        latencyMs: Math.round(performance.now() - start),
        error: null,
      });
      return result;
    } catch (error) {
      probes.push({
        name,
        ok: false,
        latencyMs: Math.round(performance.now() - start),
        error: message(error),
      });
      return undefined;
    }
  }

  const before = Date.now();
  const status = await probe<ExchangeStatus>('exchange', () =>
    client.getExchangeStatus(),
  );
  const after = Date.now();
  if (status) {
    exchangeTime = new Date(status.time).toISOString();
    clockOffsetMs = Math.round(status.time - (before + after) / 2);
    specialStatuses = status.specialStatuses;
    if (specialStatuses !== null && specialStatuses !== '')
      warnings.push('The exchange reports a special status.');
    if (Math.abs(clockOffsetMs) > 5000)
      warnings.push(
        'Local clock differs from exchange time by more than 5 seconds.',
      );
  }

  const [contexts, spot] = await Promise.all([
    probe<PerpMetaAndAssetContexts>('perpetuals', () =>
      client.getPerpAssetContexts(suffix),
    ),
    probe('spot', () => client.getSpotMetadata()),
    probe('openInterestCap', () =>
      client.getPerpsAtOpenInterestCap(suffix),
    ).then((r) => {
      caps = r ?? [];
      return r;
    }),
  ]);
  if (spot) details.spotPairs = spot.universe.length;

  if (contexts) {
    const [meta, ctx] = contexts;
    let active = 0,
      withoutMid = 0;
    meta.universe.forEach((asset, i) => {
      if (asset.isDelisted) return;
      active++;
      if (!ctx[i] || ctx[i]?.midPx === null || ctx[i]?.midPx === undefined)
        withoutMid++;
    });
    details.perpetuals = {
      dex: dex ?? 'main',
      active,
      delisted: meta.universe.length - active,
      withoutMidPrice: withoutMid,
    };
  }

  if (dex) {
    const limits = await probe<PerpDexLimits>('dexLimits', () =>
      client.getPerpDexLimits({ dex }),
    );
    if (limits)
      details.dexLimits = {
        totalOiCap: limits.totalOiCap,
        perPerpetualSizeCap: limits.oiSzCapPerPerp,
        marketsWithOpenInterestCap: limits.coinToOiCap.length,
      };
  }

  const coins = list(v.coins ?? (dex ? '' : 'BTC'), 5);
  await limited(coins, async (coin) => {
    const book = await probe<OrderBookResponse>('orderBook:' + coin, () =>
      client.getOrderBook({ coin }),
    );
    if (book) {
      const time = Date.parse(exchangeTime ?? new Date().toISOString());
      const ageSeconds = Math.max(
        0,
        Math.round((Date.now() - book.time) / 1000),
      );
      details['book:' + coin] = {
        time: new Date(book.time).toISOString(),
        ageSeconds,
        bidLevels: book.levels[0].length,
        askLevels: book.levels[1].length,
      };
      if (time - book.time > 60000)
        warnings.push(
          coin +
            ' order book is more than 60 seconds older than the exchange status.',
        );
      if (!book.levels[0].length || !book.levels[1].length)
        warnings.push(coin + ' order book has an empty side.');
    }
  });

  const successful = probes.filter((p) => p.ok);
  const times = successful.map((p) => p.latencyMs).sort((a, b) => a - b);
  const middle = Math.floor(times.length / 2);
  const median = !times.length
    ? null
    : times.length % 2
      ? times[middle] ?? null
      : Math.round(((times[middle - 1] ?? 0) + (times[middle] ?? 0)) / 2);
  for (const p of successful)
    if (p.latencyMs > 3000)
      warnings.push(p.name + ' took ' + p.latencyMs + ' ms.');
  probes.sort((a, b) => a.name.localeCompare(b.name));
  const state = !successful.length
    ? 'down'
    : successful.length !== probes.length || warnings.length
      ? 'degraded'
      : 'up';
  return {
    kind: 'hyperliquid-status',
    network,
    checkedAt: new Date().toISOString(),
    status: state,
    exchangeTime,
    clockOffsetMs,
    specialStatuses,
    latency: {
      medianMs: median,
      maxMs: times.length ? times[times.length - 1] ?? null : null,
    },
    probes,
    details,
    atOpenInterestCap: [...caps].sort(),
    warnings,
  };
}

function percentile(sorted: number[], p: number): number | null {
  if (!sorted.length) return null;
  return (
    sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)] ??
    null
  );
}

function record(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

function metrics(r: Report): string {
  const lines = [
    '# HELP hyperliquid_api_probe_success Whether the latest API probe succeeded.',
    '# TYPE hyperliquid_api_probe_success gauge',
  ];
  const escape = (s: string): string =>
    s.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('\n', '\\n');
  for (const p of r.probes)
    lines.push(
      'hyperliquid_api_probe_success{network="' +
        r.network +
        '",probe="' +
        escape(p.name) +
        '"} ' +
        (p.ok ? 1 : 0),
    );
  lines.push(
    '# HELP hyperliquid_api_probe_latency_ms Latency of the latest API probe in milliseconds.',
  );
  lines.push('# TYPE hyperliquid_api_probe_latency_ms gauge');
  for (const p of r.probes)
    lines.push(
      'hyperliquid_api_probe_latency_ms{network="' +
        r.network +
        '",probe="' +
        escape(p.name) +
        '"} ' +
        p.latencyMs,
    );
  lines.push(
    '# HELP hyperliquid_api_healthy Whether the latest complete check was up.',
  );
  lines.push('# TYPE hyperliquid_api_healthy gauge');
  lines.push(
    'hyperliquid_api_healthy{network="' +
      r.network +
      '"} ' +
      (r.status === 'up' ? 1 : 0),
  );
  lines.push(
    '# HELP hyperliquid_markets_at_open_interest_cap Markets currently at an open interest cap.',
  );
  lines.push('# TYPE hyperliquid_markets_at_open_interest_cap gauge');
  lines.push(
    'hyperliquid_markets_at_open_interest_cap{network="' +
      r.network +
      '"} ' +
      r.atOpenInterestCap.length,
  );
  return lines.join('\n') + '\n';
}

async function serve(): Promise<void> {
  const port = int(v.port, 8787, 'port', 1, 65535);
  let cache: { at: number; value: Promise<Report> } | undefined;
  const load = (): Promise<Report> => {
    if (!cache || Date.now() - cache.at >= 15000)
      cache = { at: Date.now(), value: report() };
    return cache.value;
  };
  const server = createServer(async (req, res) => {
    if (req.method !== 'GET') {
      res.writeHead(405).end();
      return;
    }
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;
    if (path === '/live') {
      res
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ live: true }));
      return;
    }
    if (!['/status', '/health', '/metrics'].includes(path)) {
      res
        .writeHead(404, { 'content-type': 'application/json' })
        .end(JSON.stringify({ error: 'Not found' }));
      return;
    }
    try {
      const r = await load();
      if (path === '/metrics')
        res
          .writeHead(200, {
            'content-type': 'text/plain; version=0.0.4; charset=utf-8',
          })
          .end(metrics(r));
      else
        res
          .writeHead(path === '/health' && r.status !== 'up' ? 503 : 200, {
            'content-type': 'application/json',
          })
          .end(JSON.stringify(r));
    } catch (error) {
      console.error(message(error));
      res
        .writeHead(500, { 'content-type': 'application/json' })
        .end(JSON.stringify({ error: 'Status check failed' }));
    }
  });
  // Bind to loopback unless running in a container that explicitly enables container networking.
  const host =
    process.env.HYPERLIQUID_STATUS_HOST === '0.0.0.0' ? '0.0.0.0' : '127.0.0.1';
  server.listen(port, host, () =>
    console.log('Listening on http://' + host + ':' + port),
  );
  const stop = (): void => {
    server.close();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

async function main(): Promise<void> {
  const command = positionals[0] ?? 'check';
  if (positionals.length > 1) throw new Error('Pass only one command.');
  if (v.help) {
    console.log(
      'Commands: check, watch, analyse, serve. Add --testnet to check Hyperliquid Testnet.',
    );
    return;
  }
  if (['watch', 'serve'].includes(command) && v.out)
    throw new Error(command + ' does not accept --out.');
  if (v.dex && !v.coins && command !== 'analyse')
    throw new Error('With --dex, pass --coins, for example --coins xyz:TSLA.');
  if (command === 'serve') return serve();
  if (command === 'check') {
    const r = await report();
    await output(r);
    if (r.status !== 'up') process.exitCode = r.status === 'down' ? 1 : 2;
    return;
  }
  if (command === 'watch') {
    const every = int(v.every, 30, 'every', 5, 3600);
    const count = int(v.count, 10, 'count', 1, 10000);
    let stopped = false;
    const controller = new AbortController();
    const stop = (): void => {
      stopped = true;
      controller.abort();
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    let previous: Report | undefined;
    for (let i = 0; i < count && !stopped; i++) {
      const current = await report();
      const enteredCap = previous
        ? current.atOpenInterestCap.filter(
            (c) => !previous?.atOpenInterestCap.includes(c),
          )
        : [];
      const leftCap = previous
        ? previous.atOpenInterestCap.filter(
            (c) => !current.atOpenInterestCap.includes(c),
          )
        : [];
      console.log(
        JSON.stringify({
          ...current,
          statusChanged:
            previous !== undefined && previous.status !== current.status,
          enteredOpenInterestCap: enteredCap,
          leftOpenInterestCap: leftCap,
        }),
      );
      if (current.status !== 'up') process.exitCode = 2;
      previous = current;
      if (i + 1 < count && !stopped) {
        try {
          await sleep(every * 1000, undefined, { signal: controller.signal });
        } catch (error) {
          if (!stopped) throw error;
        }
      }
    }
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
    return;
  }
  if (command === 'analyse') {
    const file = must(v.from, 'Pass --from with a watch recording.');
    const text = await readFile(file, 'utf8');
    const rows: Report[] = [];
    for (const [i, line] of text.split(/\r?\n/).entries()) {
      if (!line.trim()) continue;
      let value: unknown;
      try {
        value = JSON.parse(line);
      } catch {
        throw new Error('Invalid JSON on line ' + (i + 1) + '.');
      }
      if (
        !record(value) ||
        value.kind !== 'hyperliquid-status' ||
        typeof value.checkedAt !== 'string' ||
        !['up', 'degraded', 'down'].includes(String(value.status)) ||
        !Array.isArray(value.probes) ||
        typeof value.network !== 'string'
      )
        throw new Error('Invalid status record on line ' + (i + 1) + '.');
      for (const p of value.probes) {
        if (
          !record(p) ||
          typeof p.name !== 'string' ||
          typeof p.ok !== 'boolean' ||
          typeof p.latencyMs !== 'number'
        )
          throw new Error('Invalid probe on line ' + (i + 1) + '.');
      }
      rows.push(value as unknown as Report);
    }
    if (!rows.length)
      throw new Error('The recording contains no status checks.');
    if (new Set(rows.map((r) => r.network)).size !== 1)
      throw new Error('Analyse Mainnet and Testnet recordings separately.');
    const grouped = new Map<string, Probe[]>();
    for (const r of rows)
      for (const p of r.probes) {
        const g = grouped.get(p.name) ?? [];
        g.push(p);
        grouped.set(p.name, g);
      }
    const count = (s: Report['status']): number =>
      rows.filter((r) => r.status === s).length;
    await output({
      network: rows[0]?.network,
      from: rows[0]?.checkedAt,
      to: rows[rows.length - 1]?.checkedAt,
      checks: rows.length,
      up: count('up'),
      degraded: count('degraded'),
      down: count('down'),
      healthyCheckPercent: Number(
        ((count('up') / rows.length) * 100).toFixed(2),
      ),
      probes: [...grouped].map(([name, ps]) => {
        const times = ps
          .filter((p) => p.ok)
          .map((p) => p.latencyMs)
          .sort((a, b) => a - b);
        return {
          name,
          checks: ps.length,
          failures: ps.filter((p) => !p.ok).length,
          medianMs: percentile(times, 0.5),
          p95Ms: percentile(times, 0.95),
          maxMs: times.length ? times[times.length - 1] : null,
        };
      }),
    });
    return;
  }
  throw new Error(
    'Unknown command: ' + command + '. Use check, watch, analyse or serve.',
  );
}

main().catch((error: unknown) => {
  console.error(message(error));
  process.exitCode = 1;
});
