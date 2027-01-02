import {
  RestClientV2 as Client,
  type SpotCandlesRequestV2,
  type SpotHistoricCandlesRequestV2,
  type SpotCandlestickV2,
} from 'bitget-api';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, extname, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const INTERVAL_MS = {
  '1m': 60_000,
  '5m': 300_000,
  '15m': 900_000,
  '1h': 3_600_000,
  '4h': 14_400_000,
  '1d': 86_400_000,
};
type Interval = keyof typeof INTERVAL_MS;
const exchange = 'bitget';

interface Candle {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

interface ChartPoint extends Candle {
  closed: boolean;
  sma20: number | null;
  upperBand: number | null;
  lowerBand: number | null;
  rsi14: number | null;
}

interface Window {
  start: number;
  end: number;
}

type Mapping<T> = Record<Interval, T>;
const BITGET_INTERVALS: Mapping<SpotCandlesRequestV2['granularity']> = {
  '1m': '1min',
  '5m': '5min',
  '15m': '15min',
  '1h': '1h',
  '4h': '4h',
  '1d': '1Dutc',
};

const client = new Client();
const BITGET_RECENT_MS = 28 * 86_400_000;

function candle(
  timestamp: number | string,
  open: number | string,
  high: number | string,
  low: number | string,
  close: number | string,
  volume: number | string,
): Candle {
  const fields = { timestamp, open, high, low, close, volume };
  for (const [name, value] of Object.entries(fields)) {
    if (value === undefined || value === null || value === '' || !Number.isFinite(Number(value))) {
      throw new Error('Bitget returned an invalid ' + name + ' value');
    }
  }
  return {
    timestamp: Number(timestamp),
    open: Number(open),
    high: Number(high),
    low: Number(low),
    close: Number(close),
    volume: Number(volume),
  };
}

function rowsOrThrow<T>(rows: T[] | undefined | null, name: string): T[] {
  if (!Array.isArray(rows)) throw new Error(name + ' returned an invalid candle response');
  return rows;
}

async function requestCandles(base: string, interval: Interval, w: Window): Promise<Candle[]> {
  const limit = Math.ceil((w.end - w.start) / INTERVAL_MS[interval]);
  const last = w.end - 1;
  const pair = base + 'USDT';

  const granularity = BITGET_INTERVALS[interval];
  // Bitget historical candles are used for older data.
  let rows: SpotCandlestickV2[];
  if (w.start >= Date.now() - BITGET_RECENT_MS) {
    const params: SpotCandlesRequestV2 = {
      symbol: pair,
      granularity,
      startTime: String(w.start - 1),
      endTime: String(last),
      limit: String(limit),
    };
    rows = (await client.getSpotCandles(params)).data;
  } else {
    const params: SpotHistoricCandlesRequestV2 = {
      symbol: pair,
      granularity,
      endTime: String(w.end),
      limit: String(limit),
    };
    rows = (await client.getSpotHistoricCandles(params)).data;
  }
  return rowsOrThrow(rows, exchange).map((k) => candle(Number(k[0]), k[1], k[2], k[3], k[4], k[5]));
}

async function loadCandles(base: string, interval: Interval, count: number): Promise<Candle[]> {
  const step = INTERVAL_MS[interval];
  const current = Math.floor(Date.now() / step) * step;
  // Include an extra interval because some exchanges align candles differently.
  const start = current - count * step;
  let end = current + step;
  const candles = new Map<number, Candle>();
  while (end > start) {
    const from = Math.max(start, end - 100 * step);
    const rows = await requestCandles(base, interval, { start: from, end });
    for (const row of rows) {
      if (row.timestamp >= from && row.timestamp < end) candles.set(row.timestamp, row);
    }
    end = from;
  }
  const result = [...candles.values()].sort((a, b) => a.timestamp - b.timestamp).slice(-count);
  if (!result.length) throw new Error('Bitget returned no candles for ' + base);
  return result;
}

function heikinAshi(candles: Candle[]): Candle[] {
  const result: Candle[] = [];
  for (const c of candles) {
    const previous = result[result.length - 1];
    const open = previous ? (previous.open + previous.close) / 2 : (c.open + c.close) / 2;
    const close = (c.open + c.high + c.low + c.close) / 4;
    result.push({
      ...c,
      open,
      high: Math.max(c.high, open, close),
      low: Math.min(c.low, open, close),
      close,
    });
  }
  return result;
}

function analyse(
  candles: Candle[],
  now: number,
  interval: Interval,
  smoothed: boolean,
): ChartPoint[] {
  const drawn = smoothed ? heikinAshi(candles) : candles;
  let gain = 0;
  let loss = 0;
  return drawn.map((c, i) => {
    if (i > 0) {
      const previous = candles[i - 1];
      const original = candles[i];
      if (previous && original) {
        const change = original.close - previous.close;
        const up = Math.max(change, 0);
        const down = Math.max(-change, 0);
        if (i <= 14) {
          gain += up / 14;
          loss += down / 14;
        } else {
          gain = (gain * 13 + up) / 14;
          loss = (loss * 13 + down) / 14;
        }
      }
    }
    let sma20: number | null = null;
    let upperBand: number | null = null;
    let lowerBand: number | null = null;
    if (i >= 19) {
      const closes = candles.slice(i - 19, i + 1).map((x) => x.close);
      sma20 = closes.reduce((a, b) => a + b, 0) / 20;
      const average = sma20;
      const deviation = Math.sqrt(closes.reduce((a, b) => a + (b - average) ** 2, 0) / 20);
      upperBand = average + 2 * deviation;
      lowerBand = average - 2 * deviation;
    }
    const rsi14 =
      i < 14 ? null : loss === 0 ? (gain === 0 ? 50 : 100) : 100 - 100 / (1 + gain / loss);
    return {
      ...c,
      closed: c.timestamp + INTERVAL_MS[interval] <= now,
      sma20,
      upperBand,
      lowerBand,
      rsi14,
    };
  });
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    asset: { type: 'string', default: 'BTC' },
    interval: { type: 'string', default: '1h' },
    count: { type: 'string', default: '120' },
    style: { type: 'string', default: 'candles' },
    out: { type: 'string' },
    port: { type: 'string', default: '3000' },
    refresh: { type: 'string', default: '15' },
  },
});

function isInterval(value: string): value is Interval {
  return Object.prototype.hasOwnProperty.call(INTERVAL_MS, value);
}

function integer(value: string, name: string, min: number, max: number): number {
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < min || n > max) {
    throw new Error('--' + name + ' must be an integer from ' + min + ' to ' + max);
  }
  return n;
}

const asset = values.asset.toUpperCase();
if (!/^[A-Z0-9]{1,20}$/.test(asset)) throw new Error('--asset must be a base asset such as BTC');
const selectedInterval = values.interval;
if (!isInterval(selectedInterval)) {
  throw new Error('--interval must be one of ' + Object.keys(INTERVAL_MS).join(', '));
}
const interval: Interval = selectedInterval;

if (values.style !== 'candles' && values.style !== 'heikin-ashi') {
  throw new Error('--style must be candles or heikin-ashi');
}
const smoothed = values.style === 'heikin-ashi';
const count = integer(values.count, 'count', 20, 500);
const port = integer(values.port, 'port', 1, 65535);
const refresh = integer(values.refresh, 'refresh', 5, 3600);
const command = positionals[0] ?? 'save';
if (positionals.length > 1 || (command !== 'save' && command !== 'serve')) {
  throw new Error('Use the save or serve command');
}
const symbol = asset + 'USDT';

async function loadChart() {
  const candles = await loadCandles(asset, interval, count);
  const now = Date.now();
  const points = analyse(candles, now, interval, smoothed);
  const first = candles[0];
  const last = candles[candles.length - 1];
  if (!first || !last) throw new Error('No candles available');
  return {
    exchange: 'Bitget',
    symbol,
    interval,
    style: values.style,
    generatedAt: new Date(now).toISOString(),
    summary: {
      candles: candles.length,
      highest: Math.max(...candles.map((c) => c.high)),
      lowest: Math.min(...candles.map((c) => c.low)),
      lastClose: last.close,
      changePercent: ((last.close - first.open) / first.open) * 100,
      missingIntervals: candles.reduce((missing, c, i) => {
        const previous = candles[i - 1];
        return previous
          ? missing +
              Math.max(
                0,
                Math.round((c.timestamp - previous.timestamp) / INTERVAL_MS[interval]) - 1,
              )
          : missing;
      }, 0),
    },
    candles: points,
  };
}
type Chart = Awaited<ReturnType<typeof loadChart>>;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatPrice(value: number): string {
  if (value === 0) return '0';
  return Number(value.toPrecision(7)).toString();
}

function renderSvg(chart: Chart): string {
  const points = chart.candles;
  const width = 1100;
  const height = 720;
  const left = 20;
  const right = 980;
  const priceTop = 50;
  const priceBottom = 410;
  const volumeTop = 435;
  const volumeBottom = 515;
  const rsiTop = 545;
  const rsiBottom = 675;
  const levels: number[] = [];
  for (const p of points) {
    levels.push(p.high, p.low);
    if (p.upperBand !== null) levels.push(p.upperBand);
    if (p.lowerBand !== null) levels.push(p.lowerBand);
  }
  const min = Math.min(...levels);
  const max = Math.max(...levels);
  const padding = (max - min) * 0.03 || Math.abs(max) * 0.001 || 1;
  const low = min - padding;
  const high = max + padding;
  const y = (price: number): number =>
    priceBottom - ((price - low) / (high - low)) * (priceBottom - priceTop);
  const rsiY = (rsi: number): number => rsiBottom - (rsi / 100) * (rsiBottom - rsiTop);
  const slot = (right - left) / points.length;
  const x = (i: number): number => left + slot * (i + 0.5);
  const maxVolume = Math.max(...points.map((p) => p.volume), 0) || 1;
  const title =
    'Bitget ' +
    chart.symbol +
    ' ' +
    chart.interval +
    (chart.style === 'heikin-ashi' ? ' Heikin Ashi' : ' candlesticks');
  const svg: string[] = [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' +
      width +
      ' ' +
      height +
      '" role="img" aria-label="' +
      escapeHtml(title) +
      '">',
    '<rect width="100%" height="100%" fill="#ffffff"/>',
    '<text x="20" y="28" font-size="20" font-weight="600" fill="#172033">' +
      escapeHtml(title) +
      '</text>',
    '<text x="980" y="28" text-anchor="end" font-size="13" fill="#475569">Blue: SMA 20   Grey: Bollinger Bands</text>',
  ];
  for (let i = 0; i <= 4; i++) {
    const price = low + ((high - low) * i) / 4;
    svg.push(
      '<line x1="' +
        left +
        '" x2="' +
        right +
        '" y1="' +
        y(price) +
        '" y2="' +
        y(price) +
        '" stroke="#e5e7eb"/>',
      '<text x="990" y="' +
        (y(price) + 4) +
        '" font-size="12" fill="#475569">' +
        formatPrice(price) +
        '</text>',
    );
  }
  points.forEach((p, i) => {
    const colour = p.close >= p.open ? '#0f9d76' : '#dc4c4c';
    const bodyTop = Math.min(y(p.open), y(p.close));
    const bodyHeight = Math.max(1, Math.abs(y(p.open) - y(p.close)));
    const bodyWidth = Math.max(1, slot * 0.65);
    const volumeHeight = (p.volume / maxVolume) * (volumeBottom - volumeTop);
    const opacity = p.closed ? '1' : '0.5';
    const tooltip =
      new Date(p.timestamp).toISOString() +
      ' | Open ' +
      formatPrice(p.open) +
      ' | High ' +
      formatPrice(p.high) +
      ' | Low ' +
      formatPrice(p.low) +
      ' | Close ' +
      formatPrice(p.close) +
      ' | Volume ' +
      formatPrice(p.volume) +
      (p.closed ? '' : ' | Current candle');
    svg.push(
      '<g opacity="' +
        opacity +
        '"><title>' +
        escapeHtml(tooltip) +
        '</title>' +
        '<line x1="' +
        x(i) +
        '" x2="' +
        x(i) +
        '" y1="' +
        y(p.high) +
        '" y2="' +
        y(p.low) +
        '" stroke="' +
        colour +
        '"/>' +
        '<rect x="' +
        (x(i) - bodyWidth / 2) +
        '" y="' +
        bodyTop +
        '" width="' +
        bodyWidth +
        '" height="' +
        bodyHeight +
        '" fill="' +
        colour +
        '"/>' +
        '<rect x="' +
        (x(i) - bodyWidth / 2) +
        '" y="' +
        (volumeBottom - volumeHeight) +
        '" width="' +
        bodyWidth +
        '" height="' +
        volumeHeight +
        '" fill="' +
        colour +
        '" opacity="0.65"/></g>',
    );
  });
  for (const key of ['upperBand', 'lowerBand', 'sma20'] as const) {
    const path = points
      .flatMap((p, i) => {
        const value = p[key];
        return value === null ? [] : [x(i).toFixed(2) + ',' + y(value).toFixed(2)];
      })
      .join(' ');
    svg.push(
      '<polyline points="' +
        path +
        '" fill="none" stroke="' +
        (key === 'sma20' ? '#2563eb' : '#94a3b8') +
        '" stroke-width="1.5"/>',
    );
  }
  for (const level of [30, 70]) {
    svg.push(
      '<line x1="' +
        left +
        '" x2="' +
        right +
        '" y1="' +
        rsiY(level) +
        '" y2="' +
        rsiY(level) +
        '" stroke="#d1d5db" stroke-dasharray="4 4"/>',
      '<text x="990" y="' +
        (rsiY(level) + 4) +
        '" font-size="12" fill="#475569">RSI ' +
        level +
        '</text>',
    );
  }
  const rsiPath = points
    .flatMap((p, i) => (p.rsi14 === null ? [] : [x(i).toFixed(2) + ',' + rsiY(p.rsi14).toFixed(2)]))
    .join(' ');
  svg.push('<polyline points="' + rsiPath + '" fill="none" stroke="#7c3aed" stroke-width="1.5"/>');
  for (const i of [...new Set([0, Math.floor((points.length - 1) / 2), points.length - 1])]) {
    const p = points[i];
    if (!p) continue;
    const anchor = i === 0 ? 'start' : i === points.length - 1 ? 'end' : 'middle';
    svg.push(
      '<text x="' +
        x(i) +
        '" y="705" text-anchor="' +
        anchor +
        '" font-size="12" fill="#475569">' +
        new Date(p.timestamp).toISOString().slice(0, 16).replace('T', ' ') +
        ' UTC</text>',
    );
  }
  svg.push('<text x="990" y="480" font-size="12" fill="#475569">Volume</text>', '</svg>');
  return svg.join('\n');
}

function renderCsv(chart: Chart): string {
  const columns = [
    'timestamp',
    'open',
    'high',
    'low',
    'close',
    'volume',
    'closed',
    'sma20',
    'upperBand',
    'lowerBand',
    'rsi14',
  ] as const;
  return (
    columns.join(',') +
    '\n' +
    chart.candles
      .map((p) =>
        columns
          .map((key) => {
            const value = p[key];
            if (key === 'timestamp') return new Date(p.timestamp).toISOString();
            return value === null ? '' : String(value);
          })
          .join(','),
      )
      .join('\n') +
    '\n'
  );
}

function libraryData(chart: Chart) {
  return chart.candles.map((p) => ({
    time: Math.floor(p.timestamp / 1000),
    open: p.open,
    high: p.high,
    low: p.low,
    close: p.close,
  }));
}

function renderHtml(chart: Chart, live: boolean): string {
  const change = chart.summary.changePercent;
  return (
    '<!doctype html><html lang="en-GB"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    (live ? '<meta http-equiv="refresh" content="' + refresh + '">' : '') +
    '<title>' +
    escapeHtml('Bitget ' + chart.symbol + ' chart') +
    '</title>' +
    '<style>body{margin:0;padding:20px;font-family:system-ui,sans-serif;color:#172033;background:#fff}' +
    'main{max-width:1100px;margin:auto}svg{width:100%;height:auto}a{margin-right:16px}</style>' +
    '</head><body><main>' +
    '<p>Last close: ' +
    formatPrice(chart.summary.lastClose) +
    ' | Change over displayed range: ' +
    change.toFixed(2) +
    '% | Candles: ' +
    chart.summary.candles +
    ' | Missing intervals: ' +
    chart.summary.missingIntervals +
    ' | Updated: ' +
    chart.generatedAt +
    '</p>' +
    (live
      ? '<p><a href="/chart.svg">SVG</a><a href="/chart.csv" download>CSV</a>' +
        '<a href="/api/candles">JSON</a><a href="/api/library">Chart library data</a></p>'
      : '') +
    renderSvg(chart) +
    '</main></body></html>'
  );
}

async function save(file: string): Promise<void> {
  const extension = extname(file).toLowerCase();
  if (!['.html', '.svg', '.csv', '.json'].includes(extension)) {
    throw new Error('--out must end in .html, .svg, .csv or .json');
  }
  const chart = await loadChart();
  const content =
    extension === '.html'
      ? renderHtml(chart, false)
      : extension === '.svg'
        ? renderSvg(chart)
        : extension === '.csv'
          ? renderCsv(chart)
          : JSON.stringify(chart, null, 2) + '\n';
  await mkdir(dirname(resolve(file)), { recursive: true });
  await writeFile(file, content);
  console.log('Saved ' + chart.candles.length + ' candles to ' + resolve(file));
}

async function serve(): Promise<void> {
  let cached: Chart | undefined;
  let cachedAt = 0;
  let pending: Promise<Chart> | undefined;
  async function current(): Promise<Chart> {
    if (cached && Date.now() - cachedAt < refresh * 1000) return cached;
    if (!pending) {
      pending = loadChart()
        .then((chart) => {
          cached = chart;
          cachedAt = Date.now();
          return chart;
        })
        .finally(() => {
          pending = undefined;
        });
    }
    return pending;
  }
  await current();
  const server = createServer(async (request, response) => {
    try {
      if (request.method !== 'GET') {
        response.writeHead(405, { Allow: 'GET' }).end('Method not allowed');
        return;
      }
      const path = new URL(request.url ?? '/', 'http://localhost').pathname;
      const routes: Record<string, [string, (chart: Chart) => string]> = {
        '/': ['text/html', (chart) => renderHtml(chart, true)],
        '/chart.svg': ['image/svg+xml', renderSvg],
        '/chart.csv': ['text/csv', renderCsv],
        '/api/candles': ['application/json', (chart) => JSON.stringify(chart)],
        '/api/library': ['application/json', (chart) => JSON.stringify(libraryData(chart))],
      };
      if (!Object.prototype.hasOwnProperty.call(routes, path)) {
        response.writeHead(404).end('Not found');
        return;
      }
      const route = routes[path];
      if (!route) throw new Error('Unknown route');
      const chart = await current();
      response.writeHead(200, {
        'Content-Type': route[0] + '; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      response.end(route[1](chart));
    } catch (error) {
      response.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end(error instanceof Error ? error.message : String(error));
    }
  });
  server.listen(port, '127.0.0.1', () => {
    console.log('Open http://127.0.0.1:' + port + '/');
  });
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      server.close();
      process.exit(0);
    });
  }
}

async function main(): Promise<void> {
  if (command === 'serve') await serve();
  else await save(values.out ?? 'bitget-' + asset.toLowerCase() + '-chart.html');
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
