import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, extname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  SpotClient,
  FuturesClient,
  WebsocketClient,
  type APISuccessResponse,
  type CustomFetch,
  type FuturesOrder,
  type GetOrdersRequest,
  type HFMarginOrder,
  type HFOrder,
  type StopOrderItem,
} from 'kucoin-api';
type APIRegion = NonNullable<NonNullable<ConstructorParameters<typeof SpotClient>[0]>['apiRegion']>;

const DAY = 86_400_000;
const PAGE_SIZE = 100;
const MARKETS = ['spot', 'cross', 'isolated', 'futures'] as const;
export type Market = (typeof MARKETS)[number];
type Side = 'buy' | 'sell';
type Status = 'open' | 'partially-filled' | 'filled' | 'cancelled' | 'pending';
type FuturesType = GetOrdersRequest['type'];

export interface Order {
  key: string;
  market: Market;
  id: string;
  clientOrderId: string;
  symbol: string;
  side: string;
  type: string;
  status: Status;
  price: string;
  averagePrice: string;
  quantity: string;
  filledQuantity: string;
  remainingQuantity: string;
  executedValue: string;
  stopPrice: string;
  createdAt: string;
  updatedAt: string;
}

export interface Filter {
  markets: Market[];
  symbols?: string[];
  futuresSymbols?: string[];
  side?: Side;
  type?: 'limit' | 'market';
  status?: Status;
  pages: number;
}

export interface Range {
  start: number;
  end: number;
}

export interface Clients {
  spot: SpotClient;
  futures: FuturesClient;
  credentials: {
    apiKey: string;
    apiSecret: string;
    apiPassphrase: string;
    apiRegion: APIRegion;
  };
}

const REQUIRED = ['KUCOIN_API_KEY', 'KUCOIN_API_SECRET', 'KUCOIN_API_PASSPHRASE'];

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error('Set ' + name + '.');
  return value;
}

export function createClients(customFetchFn?: CustomFetch): Clients {
  const region = process.env.KUCOIN_API_REGION || 'global';
  if (region !== 'global' && region !== 'EU' && region !== 'AU') {
    throw new Error('KUCOIN_API_REGION must be global, EU or AU.');
  }
  const credentials = {
    apiKey: env('KUCOIN_API_KEY'),
    apiSecret: env('KUCOIN_API_SECRET'),
    apiPassphrase: env('KUCOIN_API_PASSPHRASE'),
    apiRegion: region as APIRegion,
  };
  const options = { ...credentials, ...(customFetchFn ? { customFetchFn } : {}) };
  return {
    spot: new SpotClient(options, { timeout: 15_000 }),
    futures: new FuturesClient(options, { timeout: 15_000 }),
    credentials,
  };
}

function data<T>(response: APISuccessResponse<T>): T {
  if (response.code !== '200000' || response.data === null || response.data === undefined) {
    throw new Error('KuCoin returned an unsuccessful or empty response: ' + response.code);
  }
  return response.data;
}

function text(value: string | number | null | undefined): string {
  return value === null || value === undefined ? '' : String(value);
}

function decimal(value: string): { n: bigint; scale: number } {
  if (!/^\d+(\.\d+)?$/.test(value)) throw new Error('Invalid decimal value: ' + value);
  const [whole, fraction = ''] = value.split('.');
  return { n: BigInt(whole + fraction), scale: fraction.length };
}

function decimalText(n: bigint, scale: number): string {
  const negative = n < 0n;
  const digits = (negative ? -n : n).toString().padStart(scale + 1, '0');
  const whole = scale ? digits.slice(0, -scale) : digits;
  const fraction = scale ? digits.slice(-scale).replace(/0+$/, '') : '';
  return (negative ? '-' : '') + whole + (fraction ? '.' + fraction : '');
}

export function add(a: string, b: string, subtract = false): string {
  const x = decimal(a);
  const y = decimal(b);
  const scale = Math.max(x.scale, y.scale);
  const left = x.n * 10n ** BigInt(scale - x.scale);
  const right = y.n * 10n ** BigInt(scale - y.scale);
  return decimalText(subtract ? left - right : left + right, scale);
}

function positive(value: string): boolean {
  return value !== '' && Number(value) > 0;
}

function average(value: string, quantity: string): string {
  if (!positive(quantity) || value === '') return '';
  const x = decimal(value);
  const y = decimal(quantity);
  const numerator = x.n * 10n ** BigInt(y.scale + 12);
  const denominator = y.n * 10n ** BigInt(x.scale);
  return decimalText(numerator / denominator, 12);
}

function iso(value: number | undefined | null, nanoseconds = false): string {
  if (value === undefined || value === null || value === 0) return '';
  const ms = nanoseconds ? Math.floor(value / 1_000_000) : value;
  const date = new Date(ms);
  if (!Number.isFinite(date.getTime())) throw new Error('KuCoin returned an invalid timestamp.');
  return date.toISOString();
}

function status(active: boolean, cancelled: boolean, filled: string): Status {
  if (active) return positive(filled) ? 'partially-filled' : 'open';
  return cancelled ? 'cancelled' : 'filled';
}

export function spotOrder(o: HFOrder | HFMarginOrder, market: Market): Order {
  return {
    key: market + ':' + o.id,
    market,
    id: o.id,
    clientOrderId: text(o.clientOid),
    symbol: o.symbol,
    side: o.side,
    type: o.type,
    status: status(o.active, o.cancelExist, text(o.dealSize)),
    price: text(o.price),
    averagePrice: average(text(o.dealFunds), text(o.dealSize)),
    quantity: text(o.size),
    filledQuantity: text(o.dealSize),
    remainingQuantity: text(o.remainSize),
    executedValue: text(o.dealFunds),
    stopPrice: '',
    createdAt: iso(o.createdAt),
    updatedAt: iso(o.lastUpdatedAt),
  };
}

export function futuresOrder(o: FuturesOrder, pending = false): Order {
  const filled = text(o.dealSize ?? o.filledSize ?? 0);
  const quantity = text(o.size);
  const remaining = o.isActive || o.status === 'open'
    ? decimalTextRemainder(quantity, filled)
    : '0';
  return {
    key: 'futures:' + o.id,
    market: 'futures',
    id: o.id,
    clientOrderId: text(o.clientOid),
    symbol: o.symbol,
    side: o.side,
    type: o.type,
    status: pending ? 'pending' : status(o.isActive || o.status === 'open', o.cancelExist, filled),
    price: text(o.price),
    averagePrice: text(o.avgDealPrice),
    quantity,
    filledQuantity: filled,
    remainingQuantity: remaining,
    executedValue: text(o.dealValue),
    stopPrice: text(o.stopPrice),
    createdAt: iso(o.createdAt),
    updatedAt: iso(o.updatedAt, o.updatedAt > 1e14) || iso(o.createdAt),
  };
}

function decimalTextRemainder(quantity: string, filled: string): string {
  const result = add(quantity || '0', filled || '0', true);
  return result.startsWith('-') ? '0' : result;
}

function spotStop(o: StopOrderItem, market: Market): Order {
  if (!o.id) throw new Error('KuCoin returned a stop order without an ID.');
  return {
    key: market + ':stop:' + o.id,
    market,
    id: o.id,
    clientOrderId: text(o.clientOid),
    symbol: text(o.symbol),
    side: text(o.side),
    type: text(o.type),
    status: 'pending',
    price: text(o.price),
    averagePrice: '',
    quantity: text(o.size),
    filledQuantity: '',
    remainingQuantity: '',
    executedValue: '',
    stopPrice: text(o.stopPrice),
    createdAt: iso(o.createdAt),
    updatedAt: iso(o.createdAt),
  };
}

export function selectOrders(orders: Order[], f: Filter): Order[] {
  const unique = new Map<string, Order>();
  for (const o of orders) {
    const symbols = o.market === 'futures' ? f.futuresSymbols : f.symbols;
    if (symbols && !symbols.includes(o.symbol)) continue;
    if (f.side && o.side !== f.side) continue;
    if (f.type && o.type !== f.type && o.type !== f.type + '_stop') continue;
    if (f.status && o.status !== f.status) continue;
    const previous = unique.get(o.key);
    if (!previous || o.updatedAt >= previous.updatedAt) unique.set(o.key, o);
  }
  return [...unique.values()].sort(
    (a, b) => b.createdAt.localeCompare(a.createdAt) || a.key.localeCompare(b.key),
  );
}

function pageLimit(market: Market): never {
  throw new Error(market + ': page limit reached. Increase --pages or narrow the query. No export was written.');
}

interface Page<T> {
  items: T[];
  totalPage: number;
}

async function numbered<T>(
  market: Market,
  pages: number,
  load: (page: number) => Promise<APISuccessResponse<Page<T>>>,
): Promise<T[]> {
  const result: T[] = [];
  for (let page = 1; page <= pages; page++) {
    const p = data(await load(page));
    if (!Array.isArray(p.items)) throw new Error('KuCoin returned an invalid order page.');
    result.push(...p.items);
    if (page >= p.totalPage) return result;
    if (p.items.length === 0) throw new Error('KuCoin returned an empty page before the end of the order list.');
  }
  return pageLimit(market);
}

async function cursor<T>(
  market: Market,
  pages: number,
  load: (lastId?: number) => Promise<APISuccessResponse<{ items: T[]; lastId: number }>>,
): Promise<T[]> {
  const result: T[] = [];
  const seen = new Set<number>();
  let lastId: number | undefined;
  for (let page = 1; page <= pages; page++) {
    const p = data(await load(lastId));
    if (!Array.isArray(p.items)) throw new Error('KuCoin returned an invalid order page.');
    result.push(...p.items);
    if (p.items.length < PAGE_SIZE) return result;
    if (p.lastId === undefined || p.lastId === null || p.lastId === -1 || seen.has(p.lastId)) {
      throw new Error('KuCoin did not return a new order cursor.');
    }
    if (!Number.isSafeInteger(p.lastId)) throw new Error('KuCoin returned an unsafe numeric order cursor.');
    seen.add(p.lastId);
    lastId = p.lastId;
  }
  return pageLimit(market);
}

type MarginMarket = 'cross' | 'isolated';
function marginType(market: MarginMarket): 'MARGIN_TRADE' | 'MARGIN_ISOLATED_TRADE' {
  return market === 'cross' ? 'MARGIN_TRADE' : 'MARGIN_ISOLATED_TRADE';
}

function futuresQueries(f: Filter): Array<{ side: Side; type: FuturesType; symbol?: string }> {
  const sides: Side[] = f.side ? [f.side] : ['buy', 'sell'];
  const types: FuturesType[] = f.type
    ? [f.type, f.type === 'limit' ? 'limit_stop' : 'market_stop']
    : ['limit', 'market', 'limit_stop', 'market_stop'];
  const symbols: Array<string | undefined> = f.futuresSymbols ?? [undefined];
  const queries: Array<{ side: Side; type: FuturesType; symbol?: string }> = [];
  for (const symbol of symbols) {
    for (const side of sides) {
      for (const type of types) queries.push({ side, type, ...(symbol ? { symbol } : {}) });
    }
  }
  return queries;
}

export async function openOrders(c: Clients, f: Filter): Promise<Order[]> {
  const result: Order[] = [];
  for (const market of f.markets) {
    if (market === 'futures') {
      for (const q of futuresQueries(f)) {
        const rows = await numbered(market, f.pages, (currentPage) =>
          c.futures.getOrders({ ...q, status: 'active', currentPage, pageSize: PAGE_SIZE }),
        );
        result.push(...rows.map((o) => futuresOrder(o)));
      }
    } else if (market === 'spot') {
      const symbols = f.symbols ?? data(await c.spot.getHFActiveSymbols()).symbols;
      for (const symbol of symbols) {
        const rows = await numbered(market, f.pages, (pageNum) =>
          c.spot.getHFActiveOrdersPaginated({ symbol, pageNum, pageSize: PAGE_SIZE }),
        );
        result.push(...rows.map((o) => spotOrder(o, market)));
      }
    } else {
      const tradeType = marginType(market);
      const symbols = f.symbols ?? data(await c.spot.getHFMarginOpenSymbols({ tradeType })).symbols;
      for (const symbol of symbols) {
        const rows = data(await c.spot.getHFActiveMarginOrders({ symbol, tradeType }));
        result.push(...rows.map((o) => spotOrder(o, market)));
      }
    }
  }
  return selectOrders(result, f);
}

export function windows(range: Range): Range[] {
  const result: Range[] = [];
  for (let start = range.start; start <= range.end; start += 7 * DAY) {
    result.push({ start, end: Math.min(range.end, start + 7 * DAY - 1) });
  }
  return result;
}

export async function history(c: Clients, f: Filter, range: Range): Promise<Order[]> {
  const result: Order[] = [];
  for (const market of f.markets) {
    for (const w of windows(range)) {
      const time = { startAt: w.start, endAt: w.end };
      if (market === 'futures') {
        for (const q of futuresQueries(f)) {
          const rows = await numbered(market, f.pages, (currentPage) =>
            c.futures.getOrders({ ...q, ...time, status: 'done', currentPage, pageSize: PAGE_SIZE }),
          );
          result.push(...rows.map((o) => futuresOrder(o)));
        }
      } else {
        for (const symbol of f.symbols ?? ['BTC-USDT']) {
          const query = {
            symbol,
            ...time,
            limit: PAGE_SIZE,
            ...(f.side ? { side: f.side } : {}),
            ...(f.type ? { type: f.type } : {}),
          };
          if (market === 'spot') {
            const rows = await cursor(market, f.pages, (lastId) =>
              c.spot.getHFCompletedOrders({ ...query, ...(lastId !== undefined ? { lastId } : {}) }),
            );
            result.push(...rows.map((o) => spotOrder(o, market)));
          } else {
            const tradeType = marginType(market);
            const rows = await cursor(market, f.pages, (lastId) =>
              c.spot.getHFMarginFilledOrders({
                ...query,
                tradeType,
                ...(lastId !== undefined ? { lastId } : {}),
              }),
            );
            result.push(...rows.map((o) => spotOrder(o, market)));
          }
        }
      }
    }
  }
  return selectOrders(result, f);
}

export async function stopOrders(c: Clients, f: Filter): Promise<Order[]> {
  const result: Order[] = [];
  const symbols: Array<string | undefined> = f.symbols ?? [undefined];
  for (const market of f.markets) {
    if (market === 'futures') {
      const futuresSymbols: Array<string | undefined> = f.futuresSymbols ?? [undefined];
      for (const symbol of futuresSymbols) {
        const rows = await numbered(market, f.pages, (currentPage) =>
          c.futures.getStopOrders({
            ...(symbol ? { symbol } : {}),
            ...(f.side ? { side: f.side } : {}),
            currentPage,
            pageSize: PAGE_SIZE,
          }),
        );
        result.push(...rows.map((o) => futuresOrder(o, true)));
      }
    } else {
      const tradeType = market === 'spot' ? 'TRADE' : marginType(market);
      for (const symbol of symbols) {
        const rows = await numbered(market, f.pages, (currentPage) =>
          c.spot.getStopOrders({
            tradeType,
            ...(symbol ? { symbol } : {}),
            ...(f.side ? { side: f.side } : {}),
            currentPage,
            pageSize: PAGE_SIZE,
          }),
        );
        result.push(...rows.map((o) => spotStop(o, market)));
      }
    }
  }
  return selectOrders(result, f);
}

export async function orderStatus(
  c: Clients,
  market: Market,
  symbol: string | undefined,
  id: { order?: string; client?: string },
): Promise<Order> {
  const value = id.order ?? id.client;
  if (!value || (id.order && id.client) || !/^[A-Za-z0-9_.:-]+$/.test(value)) {
    throw new Error('Pass either --order ORDER_ID or --client CLIENT_ORDER_ID.');
  }
  if (market === 'futures') {
    const response = id.order
      ? await c.futures.getOrderByOrderId({ orderId: id.order })
      : await c.futures.getOrderByClientOrderId({ clientOid: value });
    const order = futuresOrder(data(response));
    if (symbol && order.symbol !== symbol) throw new Error('The order belongs to another futures contract.');
    return order;
  }
  if (!symbol) throw new Error('Pass one Spot or margin pair, for example --symbols BTC-USDT.');
  if (market === 'spot') {
    const response = id.order
      ? await c.spot.getHFOrderDetailsByOrderId({ orderId: id.order, symbol })
      : await c.spot.getHFOrderDetailsByClientOid({ clientOid: value, symbol });
    return spotOrder(data(response), market);
  }
  const response = id.order
    ? await c.spot.getHFMarginOrderByOrderId({ orderId: id.order, symbol })
    : await c.spot.getHFMarginOrderByClientOid({ clientOid: value, symbol });
  return spotOrder(data(response), market);
}

export function summarise(orders: Order[]): Record<string, string | number>[] {
  const groups = new Map<string, Order[]>();
  for (const o of orders) {
    const key = JSON.stringify([o.market, o.symbol, o.side]);
    const list = groups.get(key);
    if (list) list.push(o);
    else groups.set(key, [o]);
  }
  return [...groups.entries()].map(([key, list]) => {
    const [market, symbol, side] = JSON.parse(key) as string[];
    const count = (s: Status) => list.filter((o) => o.status === s).length;
    const sum = (field: 'filledQuantity' | 'executedValue') =>
      list.reduce((n, o) => add(n, o[field] || '0'), '0');
    return {
      market,
      symbol,
      side,
      orders: list.length,
      open: count('open') + count('partially-filled'),
      filled: count('filled'),
      cancelled: count('cancelled'),
      pending: count('pending'),
      filledQuantity: sum('filledQuantity'),
      executedValue: sum('executedValue'),
    };
  });
}

type Cell = string | number;
const COLUMNS: Array<keyof Order> = [
  'key', 'market', 'id', 'clientOrderId', 'symbol', 'side', 'type', 'status',
  'price', 'averagePrice', 'quantity', 'filledQuantity', 'remainingQuantity',
  'executedValue', 'stopPrice', 'createdAt', 'updatedAt',
];

function csv(value: Cell | undefined): string {
  let s = value === undefined ? '' : String(value);
  if (/^(?:[\t\r\n]|\s*[=+@-])/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? '"' + s.split('"').join('""') + '"' : s;
}

export function render(
  rows: Array<Order> | Array<Record<string, Cell>>,
  format: string,
  summary = false,
): string {
  if (format === 'json') return JSON.stringify(rows, null, 2) + '\n';
  if (format === 'jsonl') return rows.map((r) => JSON.stringify(r) + '\n').join('');
  const records = rows as unknown as Array<Record<string, Cell>>;
  if (format === 'csv') {
    const columns: string[] = summary
      ? ['market', 'symbol', 'side', 'orders', 'open', 'filled', 'cancelled', 'pending', 'filledQuantity', 'executedValue']
      : COLUMNS;
    return [columns.join(','), ...records.map((r) => columns.map((c) => csv(r[c])).join(','))].join('\n') + '\n';
  }
  if (format !== 'table') throw new Error('Use --format csv, json, jsonl or table.');
  if (!rows.length) return 'No orders found.\n';
  const columns = summary
    ? Object.keys(records[0])
    : ['market', 'id', 'symbol', 'side', 'type', 'status', 'price', 'quantity', 'filledQuantity', 'createdAt'];
  const cells = [columns, ...records.map((r) => columns.map((c) => String(r[c] ?? '').replace(/[\r\n\t]/g, ' ')))];
  const widths = columns.map((_, i) => Math.max(...cells.map((r) => r[i].length)));
  return cells.map((r) => r.map((c, i) => c.padEnd(widths[i])).join('  ').trimEnd()).join('\n') + '\n';
}

async function save(file: string, content: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const temp = file + '.' + process.pid + '.tmp';
  await writeFile(temp, content, { mode: 0o600 });
  await rename(temp, file);
}

export async function readOrders(file: string, optional = false): Promise<Order[]> {
  let content: string;
  try {
    content = await readFile(file, 'utf8');
  } catch (error) {
    if (optional && (error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const parsed: unknown = JSON.parse(content);
  if (!Array.isArray(parsed)) throw new Error('The input must be a JSON array of orders.');
  for (const o of parsed) {
    if (
      !o || typeof o !== 'object' ||
      COLUMNS.some((c) => typeof o[c] !== 'string') ||
      !MARKETS.includes(o.market) ||
      !['open', 'partially-filled', 'filled', 'cancelled', 'pending'].includes(o.status)
    ) throw new Error('The input contains an invalid KuCoin order.');
    for (const c of ['filledQuantity', 'executedValue'] as const) {
      if (o[c] !== '') decimal(o[c]);
    }
  }
  return parsed as Order[];
}

function integer(value: string, name: string, max: number): number {
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < 1 || n > max) {
    throw new Error('--' + name + ' must be an integer from 1 to ' + max + '.');
  }
  return n;
}

function list(value: string, pattern: RegExp, name: string): string[] {
  const values = value.toUpperCase().split(',').map((s) => s.trim().replace('/', '-'));
  if (values.some((s) => !pattern.test(s))) throw new Error('Invalid --' + name + ': ' + value);
  return [...new Set(values)];
}

function date(value: string): number {
  const n = Date.parse(value + 'T00:00:00.000Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(n) ||
      new Date(n).toISOString().slice(0, 10) !== value) {
    throw new Error('Invalid date: ' + value + '. Use YYYY-MM-DD.');
  }
  return n;
}

export function timeRange(
  f: Filter,
  v: { days?: string; from?: string; to?: string },
  now = Date.now(),
): Range {
  let range: Range;
  if (v.from !== undefined || v.to !== undefined) {
    if (v.days !== undefined) throw new Error('Use --days or --from and --to, not both.');
    if (!v.from) throw new Error('Pass --from YYYY-MM-DD with --to.');
    range = { start: date(v.from), end: v.to ? Math.min(now, date(v.to) + DAY - 1) : now };
  } else {
    const days = v.days !== undefined
      ? integer(v.days, 'days', 90)
      : f.markets.every((m) => m === 'futures') ? 7 : 2;
    range = { start: now - days * DAY, end: now };
  }
  if (range.start > range.end) throw new Error('The start of the date range must not be after its end.');
  if (f.markets.every((m) => m === 'futures')) {
    if (range.start < now - 90 * DAY) throw new Error('Choose a futures date range within the last 90 days.');
  } else if (range.start < now - 7 * DAY) {
    throw new Error('Spot and margin history is limited to the last 7 days. Use separate futures commands for older futures orders, or read your saved archive.');
  }
  return range;
}

export async function watch(c: Clients, f: Filter): Promise<void> {
  const ws = new WebsocketClient(c.credentials);
  let stopped = false;
  let running = false;
  let queued = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const markers = new Map<string, string>();
  const emit = (event: string, value: Record<string, unknown>) =>
    process.stdout.write(JSON.stringify({ event, ...value }) + '\n');

  const safeMessage = (error: unknown) => error instanceof Error ? error.message : String(error);
  const refresh = async () => {
    if (stopped) return;
    if (running) {
      queued = true;
      return;
    }
    running = true;
    try {
      const f0 = { ...f, status: undefined };
      const current = [
        ...await openOrders(c, f0),
        ...await history(c, f0, { start: Date.now() - DAY, end: Date.now() }),
      ];
      if (stopped) return;
      const changes: Order[] = [];
      for (const o of selectOrders(current.sort((a, b) => a.updatedAt.localeCompare(b.updatedAt)), { ...f, status: undefined })) {
        const signature = JSON.stringify(o);
        if (markers.get(o.key) !== signature) {
          markers.set(o.key, signature);
          if (!f.status || o.status === f.status) changes.push(o);
        }
      }
      if (changes.length) emit('orders', { orders: changes });
    } catch (error) {
      if (!stopped) emit('error', { message: safeMessage(error) });
    } finally {
      running = false;
      if (queued && !stopped) {
        queued = false;
        schedule();
      }
    }
  };
  function schedule(delay = 1_000): void {
    if (stopped || timer) return;
    timer = setTimeout(() => {
      timer = undefined;
      void refresh();
    }, delay);
  }

  ws.on('update', (message) => {
    const d = message.data ?? {};
    const symbols = message.wsKey === 'futuresPrivateV1' ? f.futuresSymbols : f.symbols;
    if (symbols && d.symbol && !symbols.includes(d.symbol)) return;
    emit('update', {
      connection: message.wsKey,
      type: d.type ?? message.subject ?? '',
      orderId: d.orderId ?? '',
      clientOrderId: d.clientOid ?? '',
      symbol: d.symbol ?? '',
      status: d.status ?? '',
    });
    schedule();
  });
  ws.on('response', (message) => {
    emit('subscription', { connection: message.wsKey, type: message.type ?? '' });
    schedule();
  });
  ws.on('reconnect', (event) => emit('stale', { connection: event.wsKey }));
  ws.on('reconnected', () => schedule());
  ws.on('exception', () => emit('error', { message: 'KuCoin private WebSocket request failed.' }));

  await new Promise<void>((done) => {
    const stop = () => {
      stopped = true;
      clearInterval(interval);
      if (timer) clearTimeout(timer);
      ws.closeAll();
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
      done();
    };
    const interval = setInterval(() => schedule(), 60_000);
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    if (f.markets.some((m) => m !== 'futures')) {
      ws.subscribe('/spotMarket/tradeOrdersV2', 'spotPrivateV1');
    }
    if (f.markets.includes('futures')) {
      ws.subscribe('/contractMarket/tradeOrders', 'futuresPrivateV1');
    }
    schedule();
  });
}

const USAGE = 'Usage: node kucoin-order-history-api.mts <config|open|history|stops|status|archive|summary|watch> [options]';

export async function main(args = process.argv.slice(2), customFetchFn?: CustomFetch): Promise<void> {
  const { values: v, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      market: { type: 'string', default: 'spot' },
      symbols: { type: 'string' },
      'futures-symbols': { type: 'string' },
      side: { type: 'string' },
      type: { type: 'string' },
      status: { type: 'string' },
      days: { type: 'string' },
      from: { type: 'string' },
      to: { type: 'string' },
      pages: { type: 'string', default: '20' },
      order: { type: 'string' },
      client: { type: 'string' },
      out: { type: 'string' },
      input: { type: 'string' },
      archive: { type: 'string' },
      format: { type: 'string' },
      help: { type: 'boolean', default: false },
    },
  });
  if (v.help) {
    process.stdout.write(USAGE + '\n');
    return;
  }
  const command = positionals[0] ?? 'open';
  if (positionals.length > 1 ||
      !['config', 'open', 'history', 'stops', 'status', 'archive', 'summary', 'watch'].includes(command)) {
    throw new Error(USAGE);
  }
  if (command === 'config') {
    for (const name of REQUIRED) console.log(name + ': ' + (process.env[name] ? 'set' : 'missing'));
    console.log('KUCOIN_API_REGION: ' + (process.env.KUCOIN_API_REGION || 'global (default)'));
    return;
  }
  const markets: Market[] = v.market === 'all' ? [...MARKETS]
    : v.market === 'margin' ? ['cross', 'isolated']
    : MARKETS.filter((m) => m === v.market);
  if (!markets.length) throw new Error('Use --market spot, cross, isolated, margin, futures or all.');
  const f: Filter = { markets, pages: integer(v.pages, 'pages', 1000) };
  if (v.symbols !== undefined) f.symbols = list(v.symbols, /^[A-Z0-9]+-[A-Z0-9]+$/, 'symbols');
  if (v['futures-symbols'] !== undefined) {
    f.futuresSymbols = list(v['futures-symbols'], /^[A-Z0-9]+$/, 'futures-symbols');
  }
  if (f.symbols && markets.every((m) => m === 'futures')) {
    throw new Error('For futures, use --futures-symbols XBTUSDTM.');
  }
  if (f.futuresSymbols && !markets.includes('futures')) {
    throw new Error('--futures-symbols requires --market futures or all.');
  }
  if (v.side !== undefined) {
    if (v.side !== 'buy' && v.side !== 'sell') throw new Error('Use --side buy or sell.');
    f.side = v.side;
  }
  if (v.type !== undefined) {
    if (v.type !== 'limit' && v.type !== 'market') throw new Error('Use --type limit or market.');
    f.type = v.type;
  }
  if (v.status !== undefined) {
    if (!['open', 'partially-filled', 'filled', 'cancelled', 'pending'].includes(v.status)) {
      throw new Error('Use --status open, partially-filled, filled, cancelled or pending.');
    }
    f.status = v.status as Status;
  }

  const extension = v.out ? extname(v.out).slice(1).toLowerCase() : '';
  const format = v.format ?? (v.out ? extension : 'csv');
  if (!['csv', 'json', 'jsonl', 'table'].includes(format)) {
    throw new Error('Use --format csv, json, jsonl or table, or an output file ending in .csv, .json or .jsonl.');
  }
  const output = async (rows: Order[] | Record<string, Cell>[], summary = false): Promise<void> => {
    const content = render(rows, format, summary);
    if (v.out) {
      await save(v.out, content);
      console.error('Saved ' + rows.length + ' rows to ' + v.out);
    } else process.stdout.write(content);
  };

  if (command === 'summary') {
    if (!v.input) throw new Error('Pass --input with a JSON export or archive.');
    if (v.out && resolve(v.out) === resolve(v.input)) throw new Error('Choose a different output file to preserve the input.');
    const saved = (await readOrders(v.input)).filter((o) =>
      v.market === 'all' || (processArgsHasMarket(args) ? markets.includes(o.market) : true));
    await output(summarise(selectOrders(saved, f)), true);
    return;
  }

  const ranged = command === 'history' || command === 'archive';
  if (!ranged && (v.days !== undefined || v.from !== undefined || v.to !== undefined)) {
    throw new Error('Date options apply only to history and archive.');
  }
  const range = ranged ? timeRange(f, v) : undefined;
  if (command === 'archive' && !v.archive) throw new Error('Pass --archive exports/kucoin-orders.json.');
  if (command === 'archive' && (v.out || v.format)) {
    throw new Error('The archive command writes JSON to --archive. Use summary or a history command for other exports.');
  }
  if (command === 'watch' && (v.out || v.format)) throw new Error('The watch command writes JSON lines to standard output.');

  if (command === 'status') {
    if (markets.length !== 1) throw new Error('Choose one market for status: spot, cross, isolated or futures.');
    const symbols = markets[0] === 'futures' ? f.futuresSymbols : f.symbols;
    if (symbols && symbols.length !== 1) throw new Error('Pass only one symbol for status.');
    const c = createClients(customFetchFn);
    const order = await orderStatus(c, markets[0], symbols?.[0], {
      ...(v.order !== undefined ? { order: v.order } : {}),
      ...(v.client !== undefined ? { client: v.client } : {}),
    });
    await output([order]);
    return;
  }

  const c = createClients(customFetchFn);
  if (command === 'watch') {
    await watch(c, f);
    return;
  }
  if (command === 'archive' && v.archive && range) {
    const saved = await readOrders(v.archive, true);
    const downloaded = await history(c, f, range);
    const opened = await openOrders(c, f);
    const merged = new Map(saved.map((o) => [o.key, o]));
    for (const o of [...opened, ...downloaded]) {
      const previous = merged.get(o.key);
      if (!previous || o.updatedAt >= previous.updatedAt) merged.set(o.key, o);
    }
    await save(v.archive, JSON.stringify(selectOrders([...merged.values()], { markets: [...MARKETS], pages: f.pages }), null, 2) + '\n');
    console.error('Archive contains ' + merged.size + ' orders.');
    return;
  }
  const rows = command === 'history' && range ? await history(c, f, range)
    : command === 'stops' ? await stopOrders(c, f)
    : await openOrders(c, f);
  await output(rows);
}

function processArgsHasMarket(args: string[]): boolean {
  return args.some((a) => a === '--market' || a.startsWith('--market='));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
