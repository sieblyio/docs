import {
  RestClient,
  type GetUserFillsByTimeRequest,
  type HistoricalOrder,
  type UserFill,
} from '@siebly/hyperliquid-api';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, extname, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    user: { type: 'string' },
    days: { type: 'string', default: '7' },
    from: { type: 'string' },
    to: { type: 'string' },
    coin: { type: 'string' },
    side: { type: 'string' },
    liquidity: { type: 'string' },
    minvalue: { type: 'string' },
    out: { type: 'string' },
    archive: { type: 'string' },
    port: { type: 'string', default: '3000' },
    testnet: { type: 'boolean', default: false },
  },
});

interface FillRow {
  key: string;
  time: string;
  timestamp: number;
  coin: string;
  market: string;
  side: 'buy' | 'sell';
  direction: string;
  price: number;
  size: number;
  value: number;
  liquidity: 'maker' | 'taker';
  orderId: number;
  orderStatus: string | null;
  orderType: string | null;
  tradeId: number;
  twapId: number | null;
  positionBefore: number;
  positionAfter: number;
}

interface Archive {
  version: 1;
  user: string;
  network: 'mainnet' | 'testnet';
  fills: FillRow[];
}

function fail(message: string): never {
  throw new Error(message);
}

function number(value: string | number, name: string): number {
  const n = Number(value);
  if ((typeof value === 'string' && value.trim() === '') || !Number.isFinite(n)) {
    return fail('Invalid ' + name);
  }
  return n;
}

function integer(value: string, name: string, min: number, max: number): number {
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < min || n > max) {
    return fail('--' + name + ' must be an integer from ' + min + ' to ' + max);
  }
  return n;
}

function parseDate(value: string, name: string): number {
  if (!/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?Z)?$/.test(value)) {
    return fail('--' + name + ' must be a UTC date, such as 2026-12-01 or 2026-12-01T00:00:00Z');
  }
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return fail('Invalid --' + name);
  if (value.length === 10 && new Date(time).toISOString().slice(0, 10) !== value) {
    return fail('Invalid --' + name);
  }
  return time;
}

const command = positionals[0] ?? 'fills';
if (positionals.length > 1 || !['fills', 'orders', 'summary', 'serve'].includes(command)) {
  fail('Use fills, orders, summary or serve');
}
const user = (values.user ?? process.env.HYPERLIQUID_ACCOUNT ?? '').toLowerCase();
if (!/^0x[0-9a-f]{40}$/.test(user)) {
  fail('Pass --user with a public Hyperliquid account address, or set HYPERLIQUID_ACCOUNT');
}
const days = integer(values.days, 'days', 1, 3650);
const endTime = values.to ? parseDate(values.to, 'to') : Date.now();
const startTime = values.from ? parseDate(values.from, 'from') : endTime - days * 86_400_000;
if (startTime > endTime) fail('--from must not be after --to');
const network = values.testnet ? 'testnet' : 'mainnet';
const port = integer(values.port, 'port', 1, 65535);
if (values.side && !['buy', 'sell'].includes(values.side)) {
  fail('--side must be buy or sell');
}
if (values.liquidity && !['maker', 'taker'].includes(values.liquidity)) {
  fail('--liquidity must be maker or taker');
}
const minimumValue = values.minvalue === undefined ? 0 : number(values.minvalue, '--minvalue');
if (minimumValue < 0) fail('--minvalue must not be negative');

const client = new RestClient({ testnet: values.testnet });

function fillKey(f: UserFill): string {
  return [f.coin, f.time, f.tid, f.oid].join(':');
}

function marketType(coin: string): string {
  if (coin.includes(':')) return 'HIP-3 perpetual';
  if (coin.startsWith('@') || coin.includes('/')) return 'Spot';
  return 'perpetual';
}

async function downloadFills() {
  const fills = new Map<string, UserFill>();
  let cursor = startTime;
  let complete = false;
  let warning: string | null = null;
  for (let page = 0; page < 20; page++) {
    const params: GetUserFillsByTimeRequest = {
      user,
      startTime: cursor,
      endTime,
      aggregateByTime: false,
    };
    const batch = await client.getUserFillsByTime(params);
    let added = 0;
    let latest = cursor;
    for (const fill of batch) {
      latest = Math.max(latest, fill.time);
      if (fill.time < startTime || fill.time > endTime) continue;
      const key = fillKey(fill);
      if (!fills.has(key)) {
        fills.set(key, fill);
        added++;
      }
    }
    if (batch.length < 2000) {
      complete = true;
      break;
    }
    if (latest === cursor && added === 0) {
      warning = 'Pagination did not advance. Request a smaller time range.';
      break;
    }
    // Start again at the last timestamp because several fills can share it.
    cursor = latest;
    await sleep(200);
  }
  if (!complete && !warning) {
    warning = 'Reached the download page limit. Request a smaller time range.';
  }
  return {
    fills: [...fills.values()].sort((a, b) => a.time - b.time),
    complete,
    warning,
  };
}

async function readArchive(file: string): Promise<FillRow[]> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return [];
    throw error;
  }
  const archive = JSON.parse(text) as Archive;
  if (
    archive.version !== 1 ||
    !Array.isArray(archive.fills) ||
    archive.user !== user ||
    archive.network !== network
  ) {
    return fail('The archive belongs to another account or network, or has an invalid format');
  }
  return archive.fills;
}

async function saveFile(file: string, content: string): Promise<void> {
  const path = resolve(file);
  await mkdir(dirname(path), { recursive: true });
  const temporary = path + '.' + process.pid + '.tmp';
  await writeFile(temporary, content);
  await rename(temporary, path);
}

async function loadHistory() {
  const [download, history] = await Promise.all([
    downloadFills(),
    client.getOrderHistory({ user }),
  ]);
  const orders = new Map<number, HistoricalOrder>();
  for (const entry of history) {
    const previous = orders.get(entry.order.oid);
    if (!previous || entry.statusTimestamp > previous.statusTimestamp) {
      orders.set(entry.order.oid, entry);
    }
  }
  const coin = values.coin ? await client.nameToCoin(values.coin) : undefined;
  const current: FillRow[] = download.fills.map((f) => {
    const price = number(f.px, 'fill price');
    const size = number(f.sz, 'fill size');
    const before = number(f.startPosition, 'position before fill');
    const order = orders.get(f.oid);
    return {
      key: fillKey(f),
      time: new Date(f.time).toISOString(),
      timestamp: f.time,
      coin: f.coin,
      market: marketType(f.coin),
      side: f.side === 'B' ? 'buy' : 'sell',
      direction: f.dir,
      price,
      size,
      value: price * size,
      liquidity: f.crossed ? 'taker' : 'maker',
      orderId: f.oid,
      orderStatus: order?.status ?? null,
      orderType: order?.order.orderType ?? null,
      tradeId: f.tid,
      twapId: f.twapId ?? null,
      positionBefore: before,
      positionAfter: before + (f.side === 'B' ? size : -size),
    };
  });
  let merged = current;
  if (values.archive) {
    if (values.out && resolve(values.out) === resolve(values.archive)) {
      fail('--out and --archive must be different files');
    }
    const map = new Map<string, FillRow>();
    for (const row of await readArchive(values.archive)) map.set(row.key, row);
    for (const row of current) {
      const previous = map.get(row.key);
      map.set(
        row.key,
        previous && row.orderStatus === null
          ? { ...row, orderStatus: previous.orderStatus, orderType: previous.orderType }
          : row,
      );
    }
    const archived = [...map.values()].sort((a, b) => a.timestamp - b.timestamp);
    const archive: Archive = { version: 1, user, network, fills: archived };
    await saveFile(values.archive, JSON.stringify(archive, null, 2) + '\n');
    merged = archived;
  }
  const fills = merged
    .filter(
      (f) =>
        f.timestamp >= startTime &&
        f.timestamp <= endTime &&
        (!coin || f.coin === coin) &&
        (!values.side || f.side === values.side) &&
        (!values.liquidity || f.liquidity === values.liquidity) &&
        f.value >= minimumValue,
    )
    .sort((a, b) => a.timestamp - b.timestamp);

  const markets = new Map<
    string,
    {
      coin: string;
      fills: number;
      buySize: number;
      sellSize: number;
      buyValue: number;
      sellValue: number;
      takerValue: number;
    }
  >();
  const daily = new Map<
    string,
    { date: string; fills: number; buyValue: number; sellValue: number }
  >();
  const groups = new Map<
    string,
    {
      orderId: number;
      coin: string;
      side: 'buy' | 'sell';
      firstFill: string;
      lastFill: string;
      fills: number;
      size: number;
      value: number;
      averagePrice: number;
      orderStatus: string | null;
    }
  >();
  for (const f of fills) {
    const market = markets.get(f.coin) ?? {
      coin: f.coin,
      fills: 0,
      buySize: 0,
      sellSize: 0,
      buyValue: 0,
      sellValue: 0,
      takerValue: 0,
    };
    market.fills++;
    if (f.side === 'buy') {
      market.buySize += f.size;
      market.buyValue += f.value;
    } else {
      market.sellSize += f.size;
      market.sellValue += f.value;
    }
    if (f.liquidity === 'taker') market.takerValue += f.value;
    markets.set(f.coin, market);

    const date = f.time.slice(0, 10);
    const day = daily.get(date) ?? { date, fills: 0, buyValue: 0, sellValue: 0 };
    day.fills++;
    if (f.side === 'buy') day.buyValue += f.value;
    else day.sellValue += f.value;
    daily.set(date, day);

    const key = f.coin + ':' + f.orderId + ':' + f.side;
    const group = groups.get(key) ?? {
      orderId: f.orderId,
      coin: f.coin,
      side: f.side,
      firstFill: f.time,
      lastFill: f.time,
      fills: 0,
      size: 0,
      value: 0,
      averagePrice: 0,
      orderStatus: f.orderStatus,
    };
    group.lastFill = f.time;
    group.fills++;
    group.size += f.size;
    group.value += f.value;
    group.averagePrice = group.size > 0 ? group.value / group.size : 0;
    groups.set(key, group);
  }
  const summary = {
    fills: fills.length,
    orders: groups.size,
    buyValue: fills.filter((f) => f.side === 'buy').reduce((sum, f) => sum + f.value, 0),
    sellValue: fills.filter((f) => f.side === 'sell').reduce((sum, f) => sum + f.value, 0),
    makerFills: fills.filter((f) => f.liquidity === 'maker').length,
    takerFills: fills.filter((f) => f.liquidity === 'taker').length,
    markets: [...markets.values()]
      .map((m) => ({
        ...m,
        averageBuyPrice: m.buySize > 0 ? m.buyValue / m.buySize : null,
        averageSellPrice: m.sellSize > 0 ? m.sellValue / m.sellSize : null,
        netSize: m.buySize - m.sellSize,
      }))
      .sort((a, b) => b.buyValue + b.sellValue - (a.buyValue + a.sellValue)),
    daily: [...daily.values()],
  };
  return {
    user,
    network,
    from: new Date(startTime).toISOString(),
    to: new Date(endTime).toISOString(),
    paginationComplete: download.complete,
    warning: download.warning,
    summary,
    orders: [...groups.values()],
    fills,
  };
}

type History = Awaited<ReturnType<typeof loadHistory>>;

function selectedRows(history: History): object[] {
  if (command === 'orders') return history.orders;
  if (command === 'summary') return history.summary.markets;
  return history.fills;
}

function csv(rows: object[]): string {
  const records = rows.map((row) => Object.entries(row));
  const first = records[0];
  if (!first) return '';
  const cell = (value: unknown): string => {
    if (value === null || value === undefined) return '';
    let text = String(value);
    if (typeof value === 'string' && /^[=+@-]/.test(text)) text = "'" + text;
    return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
  };
  return (
    first.map(([key]) => cell(key)).join(',') +
    '\n' +
    records.map((row) => row.map(([, value]) => cell(value)).join(',')).join('\n') +
    '\n'
  );
}

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function table(rows: object[], columns: string[]): string {
  return (
    '<div class="scroll"><table><thead><tr>' +
    columns.map((c) => '<th>' + escapeHtml(c) + '</th>').join('') +
    '</tr></thead><tbody>' +
    rows
      .map((row) => {
        const entries = new Map(Object.entries(row));
        return (
          '<tr>' +
          columns
            .map((c) => {
              const value: unknown = entries.get(c);
              return (
                '<td>' +
                escapeHtml(
                  typeof value === 'number' && c !== 'orderId' && c !== 'tradeId'
                    ? Number(value.toPrecision(8))
                    : value,
                ) +
                '</td>'
              );
            })
            .join('') +
          '</tr>'
        );
      })
      .join('') +
    '</tbody></table></div>'
  );
}

function html(history: History): string {
  const s = history.summary;
  return (
    '<!doctype html><html lang="en-GB"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>Hyperliquid trade history</title><style>' +
    'body{font-family:system-ui,sans-serif;margin:24px;color:#172033}' +
    '.scroll{overflow:auto}table{border-collapse:collapse;width:100%;font-size:14px}' +
    'th,td{border-bottom:1px solid #ddd;padding:6px;text-align:right;white-space:nowrap}' +
    '</style></head><body><h1>Hyperliquid trade history</h1>' +
    '<p>' +
    escapeHtml(
      history.user + ' | ' + history.network + ' | ' + history.from + ' to ' + history.to,
    ) +
    '</p>' +
    '<p>' +
    s.fills +
    ' fills across ' +
    s.orders +
    ' orders. Buys: ' +
    s.buyValue.toFixed(2) +
    '. Sells: ' +
    s.sellValue.toFixed(2) +
    '. Maker fills: ' +
    s.makerFills +
    '. Taker fills: ' +
    s.takerFills +
    '.</p>' +
    (history.warning ? '<p><strong>' + escapeHtml(history.warning) + '</strong></p>' : '') +
    '<p><a href="/fills.csv">Download CSV</a> | <a href="/history.json">Download JSON</a></p>' +
    '<h2>Markets</h2>' +
    table(s.markets, [
      'coin',
      'fills',
      'buySize',
      'averageBuyPrice',
      'sellSize',
      'averageSellPrice',
      'netSize',
    ]) +
    '<h2>Daily totals (UTC)</h2>' +
    table(s.daily, ['date', 'fills', 'buyValue', 'sellValue']) +
    '<h2>Orders</h2>' +
    table([...history.orders].reverse().slice(0, 500), [
      'orderId',
      'coin',
      'side',
      'firstFill',
      'fills',
      'size',
      'averagePrice',
      'orderStatus',
    ]) +
    '<h2>Latest fills</h2>' +
    table([...history.fills].reverse().slice(0, 500), [
      'time',
      'coin',
      'side',
      'direction',
      'price',
      'size',
      'value',
      'liquidity',
      'orderId',
    ]) +
    '</body></html>'
  );
}

async function serve(): Promise<void> {
  let queue: Promise<unknown> = Promise.resolve();
  let cached: { at: number; history: History } | undefined;
  function getHistory(): Promise<History> {
    const next = queue.then(async () => {
      if (cached && Date.now() - cached.at < 15_000) return cached.history;
      const history = await loadHistory();
      cached = { at: Date.now(), history };
      return history;
    });
    queue = next.catch(() => undefined);
    return next;
  }
  await getHistory();
  const server = createServer(async (request, response) => {
    try {
      if (request.method !== 'GET') {
        response.writeHead(405, { Allow: 'GET' }).end('Method not allowed');
        return;
      }
      const path = new URL(request.url ?? '/', 'http://localhost').pathname;
      if (!['/', '/fills.csv', '/history.json'].includes(path)) {
        response.writeHead(404).end('Not found');
        return;
      }
      const history = await getHistory();
      const contentType =
        path === '/' ? 'text/html' : path === '/fills.csv' ? 'text/csv' : 'application/json';
      response.writeHead(200, {
        'Content-Type': contentType + '; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      response.end(
        path === '/'
          ? html(history)
          : path === '/fills.csv'
            ? csv(history.fills)
            : JSON.stringify(history, null, 2),
      );
    } catch (error) {
      response.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end(error instanceof Error ? error.message : String(error));
    }
  });
  server.listen(port, '127.0.0.1', () => console.log('Open http://127.0.0.1:' + port + '/'));
}

async function main(): Promise<void> {
  if (command === 'serve') {
    await serve();
    return;
  }
  const history = await loadHistory();
  if (history.warning) {
    console.error(history.warning);
    process.exitCode = 1;
  }
  const rows = selectedRows(history);
  if (values.out) {
    const extension = extname(values.out).toLowerCase();
    let content: string;
    if (extension === '.csv') content = csv(rows);
    else if (extension === '.json') content = JSON.stringify(history, null, 2) + '\n';
    else if (extension === '.jsonl') {
      content = rows.map((row) => JSON.stringify(row) + '\n').join('');
    } else return fail('--out must end in .csv, .json or .jsonl');
    await saveFile(values.out, content);
    console.log('Saved ' + rows.length + ' rows to ' + resolve(values.out));
    return;
  }
  if (command === 'summary') {
    const { markets, daily, ...totals } = history.summary;
    console.table([totals]);
    console.table(markets);
    console.table(daily);
  } else {
    console.table(rows.slice(-50));
    if (rows.length > 50)
      console.log('Showing the latest 50 of ' + rows.length + ' rows. Use --out to save all rows.');
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
