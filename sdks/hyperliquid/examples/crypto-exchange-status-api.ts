import { appendFile, writeFile } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import {
  RestClient as HyperliquidClient,
  type ExchangeStatus,
} from '@siebly/hyperliquid-api';
import { MainClient as BinanceClient } from 'binance';
import { RestClientV5 as BybitClient } from 'bybit-api';
import { RestClient as OkxClient } from 'okx-api';
import { RestClientV2 as BitgetClient } from 'bitget-api';
import { SpotClient as KucoinClient } from 'kucoin-api';
import { RestClient as GateClient } from 'gateio-api';
import { CBAdvancedTradeClient as CoinbaseClient } from 'coinbase-api';
import { SpotClient as KrakenClient } from '@siebly/kraken-api';
import { SpotClient as HtxClient } from '@siebly/htx-api';

const EXCHANGES = [
  'hyperliquid',
  'binance',
  'bybit',
  'okx',
  'bitget',
  'kucoin',
  'gateio',
  'coinbase',
  'kraken',
  'htx',
] as const;
type Exchange = (typeof EXCHANGES)[number];
type State = 'operational' | 'degraded' | 'unreachable';

const names: Record<Exchange, string> = {
  hyperliquid: 'Hyperliquid',
  binance: 'Binance',
  bybit: 'Bybit',
  okx: 'OKX',
  bitget: 'Bitget',
  kucoin: 'KuCoin',
  gateio: 'Gate.io',
  coinbase: 'Coinbase',
  kraken: 'Kraken',
  htx: 'HTX',
};

interface ServiceReport {
  degraded: boolean;
  details: string[];
}

interface Result {
  exchange: Exchange;
  state: State;
  checkedAt: string;
  serverTime: string | null;
  medianLatencyMs: number | null;
  p95LatencyMs: number | null;
  clockOffsetMs: number | null;
  successfulSamples: number;
  failedSamples: number;
  serviceStatusChecked: boolean;
  details: string[];
}

interface Change {
  at: string;
  exchange: Exchange;
  from: State;
  to: State;
}

interface Report {
  generatedAt: string;
  environment: 'mainnet' | 'testnet';
  exchanges: Result[];
  changes: Change[];
}

const { values } = parseArgs({
  options: {
    exchanges: { type: 'string' },
    testnet: { type: 'boolean', default: false },
    samples: { type: 'string', default: '1' },
    timeout: { type: 'string', default: '8000' },
    'max-latency': { type: 'string', default: '2000' },
    'max-offset': { type: 'string', default: '2000' },
    watch: { type: 'boolean', default: false },
    interval: { type: 'string', default: '60' },
    serve: { type: 'boolean', default: false },
    host: { type: 'string', default: '127.0.0.1' },
    port: { type: 'string', default: '8080' },
    json: { type: 'string' },
    csv: { type: 'string' },
    log: { type: 'string' },
    webhook: { type: 'boolean', default: false },
    'fail-on-issue': { type: 'boolean', default: false },
    help: { type: 'boolean', default: false },
  },
});

function isExchange(value: string): value is Exchange {
  return (EXCHANGES as readonly string[]).includes(value);
}

function integer(
  value: string,
  name: string,
  min: number,
  max: number,
): number {
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < min || n > max) {
    throw new Error(name + ' must be an integer from ' + min + ' to ' + max);
  }
  return n;
}

function message(error: unknown): string {
  if (error instanceof Error) return error.message || error.name;
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error) ?? 'Unknown error';
  } catch {
    return 'Unknown error';
  }
}

function ensure(ok: boolean, error: unknown): void {
  if (!ok) throw new Error(message(error));
}

function selectExchanges(value: string): Exchange[] {
  const selected = value.split(',').map((item) => {
    const name = item.trim().toLowerCase();
    if (!isExchange(name)) throw new Error('Unknown exchange: ' + name);
    return name;
  });
  return [...new Set(selected)];
}

const testnet = values.testnet;
const selected = selectExchanges(
  values.exchanges ?? (testnet ? 'hyperliquid' : EXCHANGES.join(',')),
);
if (testnet && (selected.length !== 1 || selected[0] !== 'hyperliquid')) {
  throw new Error('--testnet supports only --exchanges hyperliquid');
}
const samples = integer(values.samples, '--samples', 1, 10);
const timeoutMs = integer(values.timeout, '--timeout', 100, 60000);
const maxLatency = integer(values['max-latency'], '--max-latency', 1, 60000);
const maxOffset = integer(values['max-offset'], '--max-offset', 1, 3600000);
const interval = integer(values.interval, '--interval', 15, 86400);
const port = integer(values.port, '--port', 1, 65535);

async function withTimeout<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(new Error('Request timed out after ' + timeoutMs + ' ms')),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

const hyperliquid = new HyperliquidClient({ testnet });
const binance = new BinanceClient();
const bybit = new BybitClient();
const okx = new OkxClient();
const bitget = new BitgetClient();
const kucoin = new KucoinClient();
const gate = new GateClient();
const coinbase = new CoinbaseClient();
const kraken = new KrakenClient();
const htx = new HtxClient();

let hyperliquidStatus: ExchangeStatus | undefined;

// All timestamps are normalised to Unix milliseconds.
async function readTime(exchange: Exchange): Promise<number> {
  let value: number;
  switch (exchange) {
    case 'hyperliquid': {
      const status: ExchangeStatus = await hyperliquid.getExchangeStatus();
      hyperliquidStatus = status;
      value = status.time;
      break;
    }
    case 'binance':
      value = await binance.getServerTime();
      break;
    case 'bybit': {
      const res = await bybit.getServerTime();
      ensure(res.retCode === 0, res.retMsg);
      value = Number(res.result.timeNano) / 1_000_000;
      break;
    }
    case 'okx':
      value = await okx.getServerTime();
      break;
    case 'bitget': {
      const res = await bitget.getServerTime();
      ensure(res.code === '00000', res.msg);
      value = Number(res.data.serverTime);
      break;
    }
    case 'kucoin': {
      const res = await kucoin.getServerTime();
      ensure(res.code === '200000', res.code);
      value = res.data;
      break;
    }
    case 'gateio':
      value = (await gate.getServerTime()).server_time;
      break;
    case 'coinbase':
      value = Number((await coinbase.getServerTime()).epochMillis);
      break;
    case 'kraken': {
      const res = await kraken.getServerTime();
      ensure(!res.error?.length, res.error);
      value = res.result.unixtime * 1000;
      break;
    }
    case 'htx': {
      const res = await htx.getTimestamp();
      ensure(res.status === 'ok', res.status);
      value = res.data;
      break;
    }
  }
  if (!Number.isFinite(value) || value <= 0 || value > 8.64e15) {
    throw new Error('Exchange returned an invalid server time');
  }
  return Math.round(value);
}

function service(normal: boolean, detail: string): ServiceReport {
  return { degraded: !normal, details: [detail] };
}

function field(record: unknown, key: string): string {
  if (typeof record !== 'object' || record === null) return '';
  const value: unknown = Object.entries(record).find(
    ([name]) => name === key,
  )?.[1];
  return typeof value === 'string' || typeof value === 'number'
    ? String(value)
    : '';
}

async function readService(exchange: Exchange): Promise<ServiceReport | null> {
  switch (exchange) {
    case 'hyperliquid': {
      if (!hyperliquidStatus) return null;
      const special = hyperliquidStatus.specialStatuses;
      return service(!special, special || 'No special status reported');
    }
    case 'binance': {
      const res = await binance.getSystemStatus();
      return service(res.status === 0, res.msg || 'Status ' + res.status);
    }
    case 'okx': {
      const [ongoing, preOpen, scheduled] = await Promise.all([
        okx.getSystemStatus({ state: 'ongoing' }),
        okx.getSystemStatus({ state: 'pre_open' }),
        okx.getSystemStatus({ state: 'scheduled' }),
      ]);
      ensure(
        Array.isArray(ongoing) &&
          Array.isArray(preOpen) &&
          Array.isArray(scheduled),
        'OKX returned an invalid system status',
      );
      const describe = (item: unknown) =>
        [field(item, 'serviceType'), field(item, 'state'), field(item, 'title')]
          .filter(Boolean)
          .join(' ') || 'Maintenance reported';
      const details = [...ongoing, ...preOpen, ...scheduled].map(describe);
      return {
        degraded: ongoing.length + preOpen.length > 0,
        details: details.length ? details : ['No maintenance reported'],
      };
    }
    case 'kucoin': {
      const res = await kucoin.getServiceStatus();
      ensure(res.code === '200000', res.code);
      return service(
        res.data.status === 'open',
        res.data.status + (res.data.msg ? ': ' + res.data.msg : ''),
      );
    }
    case 'kraken': {
      const res = await kraken.getSystemStatus();
      ensure(!res.error?.length, res.error);
      const details = [String(res.result.status)];
      for (const event of res.result.upcoming_maintenance ?? []) {
        details.push(
          'Upcoming maintenance: ' +
            (event.title ?? String(event.event_id)) +
            ' at ' +
            event.expected_start_utc,
        );
      }
      for (const event of res.result.emergency ?? []) {
        details.push('Incident: ' + (event.title ?? String(event.event_id)));
      }
      return {
        degraded:
          res.result.status !== 'online' ||
          Boolean(res.result.emergency?.length),
        details,
      };
    }
    case 'htx': {
      const res = await htx.getMarketStatus();
      ensure(res.code === 200, res.message);
      const status = res.data.marketStatus;
      const label =
        status === 1
          ? 'normal'
          : status === 2
            ? 'halted'
            : status === 3
              ? 'cancel-only'
              : 'unknown status ' + status;
      return service(status === 1, label);
    }
    case 'bybit':
    case 'bitget':
    case 'gateio':
    case 'coinbase':
      return null;
  }
}

interface Sample {
  serverTime: number;
  latencyMs: number;
  offsetMs: number;
}

function round(value: number): number {
  return Math.round(value * 10) / 10;
}

function percentile(input: number[], p: number): number {
  const sorted = [...input].sort((a, b) => a - b);
  const value = sorted[Math.max(0, Math.ceil(sorted.length * p) - 1)];
  if (value === undefined) throw new Error('No latency samples');
  return round(value);
}

function latencyMedian(input: number[]): number {
  const sorted = [...input].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const high = sorted[mid];
  if (high === undefined) throw new Error('No latency samples');
  const low = sorted.length % 2 ? high : sorted[mid - 1] ?? high;
  return round((low + high) / 2);
}

async function checkExchange(exchange: Exchange): Promise<Result> {
  const checkedAt = new Date().toISOString();
  const good: Sample[] = [];
  const details: string[] = [];
  let failedSamples = 0;

  for (let i = 0; i < samples; i++) {
    const wallStart = Date.now();
    const start = performance.now();
    try {
      const serverTime = await withTimeout(readTime(exchange));
      const latencyMs = performance.now() - start;
      const wallEnd = Date.now();
      good.push({
        serverTime,
        latencyMs,
        offsetMs: serverTime - (wallStart + wallEnd) / 2,
      });
    } catch (error) {
      failedSamples++;
      details.push('Server time: ' + message(error));
      // Do not repeat requests against an exchange that is failing.
      break;
    }
    if (i + 1 < samples) await sleep(200);
  }

  if (!good.length) {
    return {
      exchange,
      state: 'unreachable',
      checkedAt,
      serverTime: null,
      medianLatencyMs: null,
      p95LatencyMs: null,
      clockOffsetMs: null,
      successfulSamples: 0,
      failedSamples,
      serviceStatusChecked: false,
      details,
    };
  }

  let serviceStatusChecked = false;
  let degraded = failedSamples > 0;
  try {
    const report = await withTimeout(readService(exchange));
    if (report) {
      serviceStatusChecked = true;
      degraded ||= report.degraded;
      details.push(...report.details);
    } else {
      details.push('Public server time checked');
    }
  } catch (error) {
    degraded = true;
    details.push('Service status: ' + message(error));
  }

  const latencies = good.map((sample) => sample.latencyMs);
  const median = latencyMedian(latencies);
  // Use the fastest sample to estimate the clock offset.
  const fastest = good.reduce((a, b) => (b.latencyMs < a.latencyMs ? b : a));
  const latest = good[good.length - 1] ?? fastest;
  if (median > maxLatency) {
    degraded = true;
    details.push('Latency exceeds ' + maxLatency + ' ms');
  }
  if (Math.abs(fastest.offsetMs) > maxOffset) {
    degraded = true;
    details.push('Clock offset exceeds ' + maxOffset + ' ms');
  }

  return {
    exchange,
    state: degraded ? 'degraded' : 'operational',
    checkedAt,
    serverTime: new Date(latest.serverTime).toISOString(),
    medianLatencyMs: median,
    p95LatencyMs: percentile(latencies, 0.95),
    clockOffsetMs: Math.round(fastest.offsetMs),
    successfulSamples: good.length,
    failedSamples,
    serviceStatusChecked,
    details,
  };
}

const previous = new Map<Exchange, State>();
const changes: Change[] = [];
const totals = new Map<
  Exchange,
  { checks: number; unreachable: number; degraded: number }
>();

let webhookUrl: URL | undefined;
if (values.webhook) {
  const raw = process.env.CRYPTO_STATUS_WEBHOOK_URL;
  if (!raw) throw new Error('Set CRYPTO_STATUS_WEBHOOK_URL to send webhooks');
  webhookUrl = new URL(raw);
  if (webhookUrl.protocol !== 'https:') {
    throw new Error('CRYPTO_STATUS_WEBHOOK_URL must use HTTPS');
  }
}

function csvCell(value: string | number | boolean | null): string {
  let text = value === null ? '' : String(value);
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) {
    text = "'" + text;
  }
  return '"' + text.replaceAll('"', '""') + '"';
}

function toCsv(report: Report): string {
  const rows: (string | number | boolean | null)[][] = [
    [
      'checkedAt',
      'environment',
      'exchange',
      'state',
      'serverTime',
      'medianLatencyMs',
      'p95LatencyMs',
      'clockOffsetMs',
      'successfulSamples',
      'failedSamples',
      'serviceStatusChecked',
      'details',
    ],
    ...report.exchanges.map((r) => [
      r.checkedAt,
      report.environment,
      r.exchange,
      r.state,
      r.serverTime,
      r.medianLatencyMs,
      r.p95LatencyMs,
      r.clockOffsetMs,
      r.successfulSamples,
      r.failedSamples,
      r.serviceStatusChecked,
      r.details.join('; '),
    ]),
  ];
  return rows.map((row) => row.map(csvCell).join(',')).join('\n') + '\n';
}

async function collect(): Promise<Report> {
  const results = await Promise.all(selected.map(checkExchange));
  const generatedAt = new Date().toISOString();
  const currentChanges: Change[] = [];
  for (const result of results) {
    const before = previous.get(result.exchange);
    if (before && before !== result.state) {
      currentChanges.push({
        at: generatedAt,
        exchange: result.exchange,
        from: before,
        to: result.state,
      });
    }
    previous.set(result.exchange, result.state);
    const total = totals.get(result.exchange) ?? {
      checks: 0,
      unreachable: 0,
      degraded: 0,
    };
    total.checks++;
    if (result.state === 'unreachable') total.unreachable++;
    if (result.state === 'degraded') total.degraded++;
    totals.set(result.exchange, total);
  }
  changes.push(...currentChanges);
  if (changes.length > 100) changes.splice(0, changes.length - 100);
  const report: Report = {
    generatedAt,
    environment: testnet ? 'testnet' : 'mainnet',
    exchanges: results,
    changes: currentChanges,
  };
  if (values.json) {
    await writeFile(values.json, JSON.stringify(report, null, 2) + '\n');
  }
  if (values.csv) await writeFile(values.csv, toCsv(report));
  if (values.log) await appendFile(values.log, JSON.stringify(report) + '\n');

  if (webhookUrl && currentChanges.length) {
    try {
      const response = await fetch(webhookUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          generatedAt,
          environment: report.environment,
          changes: currentChanges,
        }),
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'error',
      });
      if (!response.ok) {
        throw new Error('Webhook returned HTTP ' + response.status);
      }
      await response.body?.cancel();
    } catch (error) {
      console.error('Webhook delivery failed: ' + message(error));
    }
  }
  return report;
}

function print(report: Report): void {
  console.log(
    'Crypto exchange status (' +
      report.environment +
      '), ' +
      report.generatedAt,
  );
  console.table(
    report.exchanges.map((r) => ({
      exchange: names[r.exchange],
      state: r.state,
      latencyMs: r.medianLatencyMs,
      clockOffsetMs: r.clockOffsetMs,
      details: r.details.join('; '),
    })),
  );
}

function escapeHtml(value: string | number | null): string {
  return String(value ?? 'Unavailable').replace(
    /[&<>"']/g,
    (c) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      })[c] ?? c,
  );
}

function html(report: Report): string {
  const refresh = Math.max(15, interval);
  const rows = report.exchanges
    .map((r) => {
      const total = totals.get(r.exchange);
      const available = total
        ? ((100 * (total.checks - total.unreachable)) / total.checks).toFixed(
            1,
          ) + '%'
        : 'Unavailable';
      return (
        '<tr><th scope="row">' +
        escapeHtml(names[r.exchange]) +
        '</th><td class="' +
        r.state +
        '">' +
        r.state +
        '</td><td>' +
        escapeHtml(r.medianLatencyMs) +
        '</td><td>' +
        escapeHtml(r.clockOffsetMs) +
        '</td><td>' +
        available +
        '</td><td>' +
        escapeHtml(r.details.join('; ')) +
        '</td></tr>'
      );
    })
    .join('');
  const history = changes
    .slice(-20)
    .reverse()
    .map(
      (c) =>
        '<li>' +
        escapeHtml(
          c.at +
            ': ' +
            names[c.exchange] +
            ' changed from ' +
            c.from +
            ' to ' +
            c.to,
        ) +
        '</li>',
    )
    .join('');
  return (
    '<!doctype html><html lang="en-GB"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<meta http-equiv="refresh" content="' +
    refresh +
    '"><title>Crypto exchange status</title><style>' +
    ':root{color-scheme:light dark}body{font:16px system-ui,sans-serif;max-width:1100px;margin:2rem auto;padding:0 1rem}' +
    '.scroll{overflow-x:auto}table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:.7rem;border-bottom:1px solid #8886}' +
    '@media(prefers-color-scheme:light){.operational{color:#176b35}.degraded{color:#8a5100}.unreachable{color:#b42318}}' +
    '@media(prefers-color-scheme:dark){.operational{color:#7ee2a0}.degraded{color:#ffd166}.unreachable{color:#ff9b91}}' +
    '</style></head><body><h1>Crypto exchange status</h1><p>' +
    escapeHtml(report.environment + ', checked at ' + report.generatedAt) +
    '</p><div class="scroll"><table><thead><tr><th scope="col">Exchange</th>' +
    '<th scope="col">Status</th><th scope="col">Latency (ms)</th>' +
    '<th scope="col">Clock offset (ms)</th><th scope="col">Successful time checks</th>' +
    '<th scope="col">Details</th></tr></thead><tbody>' +
    rows +
    '</tbody></table></div><h2>Recent changes</h2>' +
    (history
      ? '<ul>' + history + '</ul>'
      : '<p>No status changes recorded.</p>') +
    '<p><a href="/api/status">JSON</a> | <a href="/metrics">Prometheus metrics</a></p>' +
    '</body></html>'
  );
}

function metrics(report: Report): string {
  const lines: string[] = [];
  const groups: {
    name: string;
    help: string;
    type: 'gauge' | 'counter';
    value: (r: Result) => number | null;
  }[] = [
    {
      name: 'crypto_exchange_reachable',
      help: 'Whether the latest exchange server time check succeeded.',
      type: 'gauge',
      value: (r) => (r.state === 'unreachable' ? 0 : 1),
    },
    {
      name: 'crypto_exchange_operational',
      help: 'Whether the latest check completed without reported issues.',
      type: 'gauge',
      value: (r) => (r.state === 'operational' ? 1 : 0),
    },
    {
      name: 'crypto_exchange_latency_seconds',
      help: 'Median round-trip time of successful server time requests.',
      type: 'gauge',
      value: (r) =>
        r.medianLatencyMs === null ? null : r.medianLatencyMs / 1000,
    },
    {
      name: 'crypto_exchange_clock_offset_seconds',
      help: 'Exchange time minus local time, in seconds.',
      type: 'gauge',
      value: (r) => (r.clockOffsetMs === null ? null : r.clockOffsetMs / 1000),
    },
    {
      name: 'crypto_exchange_checks_total',
      help: 'Number of exchange checks since the process started.',
      type: 'counter',
      value: (r) => totals.get(r.exchange)?.checks ?? 0,
    },
    {
      name: 'crypto_exchange_unreachable_checks_total',
      help: 'Number of checks in which the exchange was unreachable.',
      type: 'counter',
      value: (r) => totals.get(r.exchange)?.unreachable ?? 0,
    },
  ];
  for (const group of groups) {
    lines.push('# HELP ' + group.name + ' ' + group.help);
    lines.push('# TYPE ' + group.name + ' ' + group.type);
    for (const r of report.exchanges) {
      const value = group.value(r);
      if (value !== null) {
        lines.push(
          group.name +
            '{exchange="' +
            r.exchange +
            '",environment="' +
            report.environment +
            '"} ' +
            value,
        );
      }
    }
  }
  lines.push(
    '# HELP crypto_exchange_last_check_timestamp_seconds Time of the latest completed report.',
    '# TYPE crypto_exchange_last_check_timestamp_seconds gauge',
    'crypto_exchange_last_check_timestamp_seconds ' +
      Date.parse(report.generatedAt) / 1000,
  );
  return lines.join('\n') + '\n';
}

let latestReport: Report | undefined;
let latestAt = 0;
let pending: Promise<Report> | undefined;

function refresh(): Promise<Report> {
  if (!pending) {
    pending = collect()
      .then((report) => {
        latestReport = report;
        latestAt = performance.now();
        return report;
      })
      .finally(() => {
        pending = undefined;
      });
  }
  return pending;
}

async function cached(): Promise<Report> {
  if (latestReport && performance.now() - latestAt < interval * 1000) {
    return latestReport;
  }
  return refresh();
}

async function serve(): Promise<void> {
  const server = createServer(async (req, res: ServerResponse) => {
    const send = (status: number, type: string, body: string) => {
      res.writeHead(status, {
        'content-type': type,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'content-security-policy':
          "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
      });
      res.end(req.method === 'HEAD' ? undefined : body);
    };
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('allow', 'GET, HEAD');
      send(405, 'text/plain; charset=utf-8', 'Method not allowed');
      return;
    }
    try {
      const path = new URL(req.url ?? '/', 'http://localhost').pathname;
      if (!['/', '/api/status', '/health', '/metrics'].includes(path)) {
        send(404, 'text/plain; charset=utf-8', 'Not found');
        return;
      }
      const report = await cached();
      if (path === '/') {
        send(200, 'text/html; charset=utf-8', html(report));
      } else if (path === '/metrics') {
        send(200, 'text/plain; version=0.0.4; charset=utf-8', metrics(report));
      } else if (path === '/health') {
        const ok = report.exchanges.every((r) => r.state === 'operational');
        send(
          ok ? 200 : 503,
          'application/json; charset=utf-8',
          JSON.stringify({
            ok,
            generatedAt: report.generatedAt,
            exchanges: report.exchanges.map((r) => ({
              exchange: r.exchange,
              state: r.state,
            })),
          }),
        );
      } else {
        send(
          200,
          'application/json; charset=utf-8',
          JSON.stringify({ ...report, changes }),
        );
      }
    } catch (error) {
      console.error(message(error));
      send(
        500,
        'application/json; charset=utf-8',
        JSON.stringify({ error: 'Unable to complete the status check' }),
      );
    }
  });
  server.listen(port, values.host, () => {
    console.log('Crypto exchange status: http://' + values.host + ':' + port);
  });
  const stop = new AbortController();
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      stop.abort();
      server.close();
      process.exit(0);
    });
  }
  if (values.watch) {
    while (!stop.signal.aborted) {
      try {
        print(await cached());
      } catch (error) {
        console.error(message(error));
      }
      await sleep(interval * 1000, undefined, { signal: stop.signal });
    }
  }
}

async function main(): Promise<void> {
  if (values.help) {
    console.log(
      [
        'Usage: node crypto-exchange-status-api.mts [options]',
        '  --exchanges hyperliquid,binance  Select exchanges',
        '  --testnet                       Check Hyperliquid Testnet',
        '  --samples 3                     Server time requests per exchange (1 to 10)',
        '  --timeout 8000                  Request timeout in milliseconds',
        '  --max-latency 2000              Latency threshold in milliseconds',
        '  --max-offset 2000               Clock offset threshold in milliseconds',
        '  --watch                         Repeat checks',
        '  --interval 60                   Seconds between checks (minimum 15)',
        '  --serve                         Start a local status page and API',
        '  --host 127.0.0.1                Server listening address',
        '  --port 8080                     Server port',
        '  --json status.json              Save the latest report as JSON',
        '  --csv status.csv                Save the latest report as CSV',
        '  --log status.ndjson             Append each report to a file',
        '  --webhook                       Notify HTTPS webhook of status changes',
        '  --fail-on-issue                 Exit with code 2 if a one-off check finds issues',
      ].join('\n'),
    );
    return;
  }
  if (values.serve) {
    await serve();
    return;
  }
  do {
    const report = await collect();
    print(report);
    if (!values.watch) {
      if (
        values['fail-on-issue'] &&
        report.exchanges.some((r) => r.state !== 'operational')
      ) {
        process.exitCode = 2;
      }
      return;
    }
    await sleep(interval * 1000);
  } while (values.watch);
}

main().catch((error: unknown) => {
  console.error(message(error));
  process.exitCode = 1;
});
