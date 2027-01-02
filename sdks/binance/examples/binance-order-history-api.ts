import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, extname, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import {
  CoinMClient,
  MainClient,
  USDMClient,
  type FuturesAlgoOrderResponse,
  type GetAllOrdersParams,
  type OrderResult,
  type SpotOrder,
} from 'binance';

type Market = 'spot' | 'usdm' | 'coinm';
type Environment = 'production' | 'testnet';
type Cell = string | number | boolean | null;
const DAY = 86_400_000;
const LIMIT = 1000;
const markets: Market[] = ['spot', 'usdm', 'coinm'];

export interface OrderRow {
  [key: string]: Cell;
  key: string;
  market: Market;
  symbol: string;
  orderId: string;
  clientOrderId: string;
  createdAt: string;
  updatedAt: string;
  side: string;
  type: string;
  status: string;
  price: number;
  stopPrice: number;
  quantity: number;
  executedQuantity: number;
  remainingQuantity: number | null;
  averagePrice: number | null;
  orderListId: string | null;
}

export interface HistoryQuery {
  market: Market;
  symbol: string;
  start: number;
  end: number;
  pages: number;
}

export interface HistoryClient {
  getAllOrders(
    params: GetAllOrdersParams,
  ): Promise<Array<SpotOrder | OrderResult>>;
}

function numeric(value: string | number, field: string): number {
  const n = Number(value);
  if (!Number.isFinite(n))
    throw new Error('Binance returned an invalid ' + field + '.');
  return n;
}

export function toRow(
  market: Market,
  order: SpotOrder | OrderResult,
): OrderRow {
  const quantity = numeric(order.origQty, 'original quantity');
  const executed = numeric(order.executedQty, 'executed quantity');
  let average: number | null = null;
  let orderListId: string | null = null;
  let quoteBased = false;
  if ('cummulativeQuoteQty' in order) {
    const quote = numeric(
      order.cummulativeQuoteQty,
      'cumulative quote quantity',
    );
    if (executed > 0 && quote >= 0) average = quote / executed;
    if (Number(order.orderListId) >= 0) orderListId = String(order.orderListId);
    quoteBased = quantity === 0 && Number(order.origQuoteOrderQty) > 0;
  } else {
    const price = numeric(order.avgPrice, 'average price');
    if (executed > 0 && price > 0) average = price;
  }
  const active = [
    'NEW',
    'PENDING_NEW',
    'PARTIALLY_FILLED',
    'PENDING_CANCEL',
  ].includes(order.status);
  return {
    key: market + ':' + order.symbol + ':' + order.orderId,
    market,
    symbol: order.symbol,
    orderId: String(order.orderId),
    clientOrderId: order.clientOrderId,
    createdAt: new Date(order.time).toISOString(),
    updatedAt: new Date(order.updateTime).toISOString(),
    side: order.side,
    type: order.type,
    status: order.status,
    price: numeric(order.price, 'price'),
    stopPrice: numeric(order.stopPrice ?? 0, 'stop price'),
    quantity,
    executedQuantity: executed,
    remainingQuantity: quoteBased
      ? null
      : active
        ? Math.max(0, quantity - executed)
        : 0,
    averagePrice: average,
    orderListId,
  };
}

export function mergeOrders(
  previous: OrderRow[],
  incoming: OrderRow[],
): OrderRow[] {
  const rows = new Map(previous.map((row) => [row.key, row]));
  for (const row of incoming) {
    const old = rows.get(row.key);
    if (!old || Date.parse(row.updatedAt) >= Date.parse(old.updatedAt))
      rows.set(row.key, row);
  }
  return [...rows.values()].sort(
    (a, b) =>
      Date.parse(a.createdAt) - Date.parse(b.createdAt) ||
      a.key.localeCompare(b.key),
  );
}

export async function downloadHistory(
  client: HistoryClient,
  q: HistoryQuery,
  delayMs = 250,
): Promise<OrderRow[]> {
  const rows: OrderRow[] = [];
  const limit = q.market === 'coinm' ? 100 : LIMIT;
  // Spot accepts at most 24 hours. Futures queries must be shorter than seven days.
  const size = q.market === 'spot' ? DAY : 6 * DAY;
  for (let from = q.start; from <= q.end; from += size) {
    const to = Math.min(q.end, from + size - 1);
    let nextId: number | undefined;
    for (let page = 0; page < q.pages; page++) {
      const request: GetAllOrdersParams =
        nextId === undefined
          ? { symbol: q.symbol, startTime: from, endTime: to, limit }
          : { symbol: q.symbol, orderId: nextId, limit };
      const batch = await client.getAllOrders(request);
      let maxId = -1;
      let pastEnd = false;
      for (const order of batch) {
        if (!Number.isSafeInteger(order.orderId)) {
          throw new Error(
            'Binance returned an order ID outside the safe integer range.',
          );
        }
        if (nextId !== undefined && order.orderId < nextId) {
          throw new Error(
            'Binance returned an order before the requested pagination ID.',
          );
        }
        maxId = Math.max(maxId, order.orderId);
        if (order.time >= from && order.time <= to)
          rows.push(toRow(q.market, order));
        if (order.time > to) pastEnd = true;
      }
      if (delayMs > 0) await sleep(delayMs);
      if (batch.length < limit || pastEnd) break;
      nextId = maxId + 1;
      if (page === q.pages - 1) {
        throw new Error(
          q.market +
            ' ' +
            q.symbol +
            ': page limit reached. Increase --pages or shorten the date range. Nothing was saved.',
        );
      }
    }
  }
  return mergeOrders([], rows);
}

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error('Set ' + name + '.');
  return value;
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
      '--' + name + ' must be an integer from ' + min + ' to ' + max + '.',
    );
  }
  return n;
}

function date(value: string): number {
  const n = Date.parse(value + 'T00:00:00.000Z');
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    !Number.isFinite(n) ||
    new Date(n).toISOString().slice(0, 10) !== value
  ) {
    throw new Error('Invalid date: ' + value + '. Use YYYY-MM-DD.');
  }
  return n;
}

const columns: Array<keyof OrderRow> = [
  'key',
  'market',
  'symbol',
  'orderId',
  'clientOrderId',
  'createdAt',
  'updatedAt',
  'side',
  'type',
  'status',
  'price',
  'stopPrice',
  'quantity',
  'executedQuantity',
  'remainingQuantity',
  'averagePrice',
  'orderListId',
];

function csvCell(value: Cell | undefined): string {
  if (value === undefined || value === null) return '';
  let s = String(value);
  if (typeof value === 'string' && /^[=+@-]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? '"' + s.split('"').join('""') + '"' : s;
}

function render(rows: OrderRow[], format: string): string {
  if (format === 'json') return JSON.stringify(rows, null, 2) + '\n';
  if (format === 'jsonl')
    return rows.map((row) => JSON.stringify(row) + '\n').join('');
  return (
    [
      columns.join(','),
      ...rows.map((row) =>
        columns.map((column) => csvCell(row[column])).join(','),
      ),
    ].join('\n') + '\n'
  );
}

interface Archive {
  version: 1;
  environment: Environment;
  orders: OrderRow[];
}

async function loadArchive(
  file: string,
  environment: Environment,
  allowMissing: boolean,
): Promise<OrderRow[]> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if (
      allowMissing &&
      error instanceof Error &&
      'code' in error &&
      error.code === 'ENOENT'
    )
      return [];
    throw error;
  }
  const data = JSON.parse(text) as Partial<Archive>;
  if (!data || data.version !== 1 || !Array.isArray(data.orders)) {
    throw new Error('Invalid Binance order archive: ' + file);
  }
  if (data.environment !== environment) {
    throw new Error(
      'The archive belongs to a different Binance environment: ' +
        String(data.environment),
    );
  }
  for (const row of data.orders) {
    if (
      !row ||
      !markets.includes(row.market) ||
      typeof row.symbol !== 'string' ||
      typeof row.orderId !== 'string' ||
      row.key !== row.market + ':' + row.symbol + ':' + row.orderId ||
      typeof row.createdAt !== 'string' ||
      typeof row.updatedAt !== 'string' ||
      !Number.isFinite(Date.parse(row.createdAt)) ||
      !Number.isFinite(Date.parse(row.updatedAt))
    ) {
      throw new Error('The archive contains an invalid order.');
    }
  }
  return data.orders;
}

async function save(file: string, content: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const temp = file + '.' + process.pid + '.tmp';
  await writeFile(temp, content, { mode: 0o600 });
  await rename(temp, file);
}

interface Clients {
  spot: MainClient;
  usdm: USDMClient;
  coinm: CoinMClient;
}

async function openOrders(
  clients: Clients,
  market: Market,
  symbols?: string[],
): Promise<OrderRow[]> {
  const result: OrderRow[] = [];
  const requests: Array<{ symbol?: string }> = symbols
    ? symbols.map((symbol) => ({ symbol }))
    : [{}];
  for (const request of requests) {
    const orders =
      market === 'spot'
        ? await clients.spot.getOpenOrders(request)
        : await clients[market].getAllOpenOrders(request);
    result.push(...orders.map((order) => toRow(market, order)));
  }
  return result;
}

async function main(): Promise<void> {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      market: { type: 'string' },
      symbols: { type: 'string' },
      days: { type: 'string' },
      from: { type: 'string' },
      to: { type: 'string' },
      pages: { type: 'string', default: '10' },
      status: { type: 'string' },
      side: { type: 'string' },
      partial: { type: 'boolean', default: false },
      id: { type: 'string' },
      'client-id': { type: 'string' },
      archive: { type: 'string' },
      out: { type: 'string' },
      format: { type: 'string' },
      interval: { type: 'string', default: '10' },
      testnet: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });
  const commands = [
    'open',
    'history',
    'status',
    'oco',
    'conditional',
    'archive',
    'export',
    'watch',
  ];
  const usage =
    'Usage: node binance-order-history-api.mts <' +
    commands.join('|') +
    '> [options]\n' +
    'Options: --market spot,usdm,coinm --symbols BTCUSDT --days 7 --from YYYY-MM-DD --to YYYY-MM-DD\n' +
    '         --status FILLED --side BUY --partial --id ORDER_ID --client-id CLIENT_ID\n' +
    '         --archive orders.json --out orders.csv --format csv|json|jsonl --pages 10 --interval 10 --testnet';
  if (v.help) {
    console.log(usage);
    return;
  }
  const command = positionals[0] ?? 'open';
  if (positionals.length > 1 || !commands.includes(command))
    throw new Error(usage);

  const selected = [
    ...new Set(
      (v.market ?? (command === 'conditional' ? 'usdm,coinm' : 'spot'))
        .split(',')
        .map((s) => s.trim().toLowerCase()),
    ),
  ];
  for (const market of selected) {
    if (!markets.includes(market as Market))
      throw new Error('Unknown market: ' + market);
  }
  const chosen = selected as Market[];
  const symbols =
    v.symbols === undefined
      ? undefined
      : [
          ...new Set(
            v.symbols.split(',').map((s) => {
              const symbol = s.trim().replace('/', '').toUpperCase();
              if (!/^[A-Z0-9_]+$/.test(symbol))
                throw new Error('Invalid symbol: ' + s);
              return symbol;
            }),
          ),
        ];
  const historySymbols = symbols ?? ['BTCUSDT'];
  const environment: Environment = v.testnet ? 'testnet' : 'production';
  const pages = integer(v.pages, 'pages', 1, 100);
  const interval = integer(v.interval, 'interval', 5, 3600);
  const end = v.to ? Math.min(date(v.to) + DAY - 1, Date.now()) : Date.now();
  if (v.from && v.days) throw new Error('Use either --from or --days.');
  if (v.to && !v.from) throw new Error('Use --to together with --from.');
  const start = v.from
    ? date(v.from)
    : end - integer(v.days ?? '7', 'days', 1, 90) * 24 * 3_600_000 + 1;
  if (start > end)
    throw new Error('The start date must not be after the end date.');
  if (end - start >= 90 * DAY)
    throw new Error('Choose a date range of at most 90 days.');

  const aliases: Record<string, string> = { CANCELLED: 'CANCELED' };
  const knownStatuses = [
    'NEW',
    'PENDING_NEW',
    'PARTIALLY_FILLED',
    'FILLED',
    'CANCELED',
    'PENDING_CANCEL',
    'REJECTED',
    'EXPIRED',
    'EXPIRED_IN_MATCH',
  ];
  const statuses = v.status?.split(',').map((s) => {
    const upper = s.trim().toUpperCase();
    const status = aliases[upper] ?? upper;
    if (!knownStatuses.includes(status))
      throw new Error('Unknown order status: ' + s);
    return status;
  });
  const side = v.side?.toUpperCase();
  if (side !== undefined && side !== 'BUY' && side !== 'SELL')
    throw new Error('Use --side BUY or SELL.');
  const filter = (rows: OrderRow[]): OrderRow[] =>
    rows.filter(
      (row) =>
        (!statuses || statuses.includes(row.status)) &&
        (!side || row.side === side) &&
        (!v.partial ||
          (row.executedQuantity > 0 && row.executedQuantity < row.quantity)),
    );

  if (command === 'oco' || command === 'conditional') {
    if (v.status || v.side || v.partial || v.out || v.format) {
      throw new Error(
        'The ' +
          command +
          ' command prints the original SDK response as JSON and does not accept order filters or --out.',
      );
    }
  }
  if ((command === 'archive' || command === 'export') && !v.archive) {
    throw new Error('Set --archive to a JSON filename.');
  }
  if (v.archive && command !== 'archive' && command !== 'export') {
    throw new Error('Use --archive with the archive or export command.');
  }
  if (v.archive && extname(v.archive).toLowerCase() !== '.json') {
    throw new Error('The archive filename must end in .json.');
  }
  if (v.out && v.archive && resolve(v.out) === resolve(v.archive)) {
    throw new Error('Choose an output file different from the archive.');
  }
  const format =
    v.format ?? (v.out ? extname(v.out).slice(1).toLowerCase() : 'csv');
  if (!['csv', 'json', 'jsonl'].includes(format))
    throw new Error('Use csv, json or jsonl.');

  const output = async (rows: OrderRow[]): Promise<void> => {
    const filtered = filter(rows);
    const content = render(filtered, format);
    if (v.out) {
      await save(v.out, content);
      console.error('Wrote ' + filtered.length + ' orders to ' + v.out + '.');
    } else {
      process.stdout.write(content);
    }
  };

  if (command === 'export') {
    let rows = await loadArchive(v.archive!, environment, false);
    if (v.market) rows = rows.filter((row) => chosen.includes(row.market));
    if (symbols) rows = rows.filter((row) => symbols.includes(row.symbol));
    await output(rows);
    return;
  }

  if (command === 'status') {
    if (chosen.length !== 1 || symbols?.length !== 1) {
      throw new Error(
        'For status, specify one --market and one symbol with --symbols.',
      );
    }
    if ((v.id === undefined) === (v['client-id'] === undefined)) {
      throw new Error('Specify either --id or --client-id.');
    }
    if (v.id !== undefined && !/^\d+$/.test(v.id))
      throw new Error('--id must be a numeric order ID.');
  }
  if (command === 'oco' && chosen.some((market) => market !== 'spot')) {
    throw new Error('The oco command reads Spot order lists.');
  }
  if (command === 'conditional' && chosen.includes('spot')) {
    throw new Error(
      'The conditional command reads usdm or coinm futures orders.',
    );
  }

  const auth = {
    api_key: env('BINANCE_API_KEY'),
    api_secret: env('BINANCE_API_SECRET'),
    testnet: v.testnet,
  };
  const requestOptions = { timeout: 15_000 };
  const clients: Clients = {
    spot: new MainClient(auth, requestOptions),
    usdm: new USDMClient(auth, requestOptions),
    coinm: new CoinMClient(auth, requestOptions),
  };

  const history = async (from: number, to: number): Promise<OrderRow[]> => {
    let rows: OrderRow[] = [];
    for (const market of chosen) {
      for (const symbol of historySymbols) {
        rows = mergeOrders(
          rows,
          await downloadHistory(clients[market], {
            market,
            symbol,
            start: from,
            end: to,
            pages,
          }),
        );
      }
    }
    return rows;
  };
  const opened = async (selectedSymbols?: string[]): Promise<OrderRow[]> => {
    let rows: OrderRow[] = [];
    for (const market of chosen)
      rows = mergeOrders(
        rows,
        await openOrders(clients, market, selectedSymbols),
      );
    return rows;
  };

  if (command === 'open') {
    await output(await opened(symbols));
  } else if (command === 'history') {
    await output(await history(start, end));
  } else if (command === 'status') {
    const market = chosen[0]!;
    const symbol = symbols![0]!;
    const order = await clients[market].getOrder(
      v.id !== undefined
        ? { symbol, orderId: v.id }
        : { symbol, origClientOrderId: v['client-id']! },
    );
    console.log(JSON.stringify(toRow(market, order), null, 2));
  } else if (command === 'oco') {
    const lists = await clients.spot.getAllOpenOCO();
    console.log(
      JSON.stringify(
        symbols ? lists.filter((list) => symbols.includes(list.symbol)) : lists,
        null,
        2,
      ),
    );
  } else if (command === 'conditional') {
    const result: Record<string, unknown> = {};
    for (const market of chosen) {
      const client = clients[market as 'usdm' | 'coinm'];
      if (!symbols) {
        result[market] = await client.getOpenAlgoOrders();
      } else {
        const orders: FuturesAlgoOrderResponse[] = [];
        for (const symbol of symbols)
          orders.push(...(await client.getOpenAlgoOrders({ symbol })));
        result[market] = orders;
      }
    }
    console.log(JSON.stringify(result, null, 2));
  } else if (command === 'archive') {
    const file = v.archive!;
    let saved = await loadArchive(file, environment, true);
    const incoming = await history(start, end);
    const current = mergeOrders(incoming, await opened(symbols));
    saved = mergeOrders(saved, current);
    const currentKeys = new Set(current.map((row) => row.key));
    // Refresh older archived orders that were still open at the previous sync.
    for (const row of [...saved]) {
      if (
        currentKeys.has(row.key) ||
        !chosen.includes(row.market) ||
        (symbols && !symbols.includes(row.symbol)) ||
        !['NEW', 'PENDING_NEW', 'PARTIALLY_FILLED', 'PENDING_CANCEL'].includes(
          row.status,
        )
      )
        continue;
      try {
        const order = await clients[row.market].getOrder({
          symbol: row.symbol,
          orderId: row.orderId,
        });
        saved = mergeOrders(saved, [toRow(row.market, order)]);
      } catch (error) {
        console.error(
          'Could not refresh archived order ' +
            row.key +
            ': ' +
            (error instanceof Error ? error.message : String(error)) +
            '. Keeping the previously saved order.',
        );
      }
      await sleep(100);
    }
    const archive: Archive = { version: 1, environment, orders: saved };
    await save(file, JSON.stringify(archive, null, 2) + '\n');
    console.error('Saved ' + saved.length + ' orders to ' + file + '.');
    await output(saved);
  } else if (command === 'watch') {
    if (v.out)
      throw new Error(
        'The watch command writes JSON lines to standard output; remove --out.',
      );
    let known = new Map<string, OrderRow>();
    let finish: () => void = () => {};
    const stopped = new Promise<void>((done) => {
      finish = done;
    });
    let stop = false;
    const onStop = () => {
      stop = true;
      finish();
    };
    process.once('SIGINT', onStop);
    process.once('SIGTERM', onStop);
    let first = true;
    try {
      while (!stop) {
        const current = await opened(symbols);
        const currentKeys = new Set(current.map((row) => row.key));
        for (const row of current) {
          const old = known.get(row.key);
          if (!old || JSON.stringify(old) !== JSON.stringify(row)) {
            if (filter([row]).length)
              console.log(
                JSON.stringify({
                  event: old ? 'changed' : first ? 'snapshot' : 'opened',
                  order: row,
                }),
              );
          }
        }
        for (const old of known.values()) {
          if (currentKeys.has(old.key)) continue;
          const order = await clients[old.market].getOrder({
            symbol: old.symbol,
            orderId: old.orderId,
          });
          const row = toRow(old.market, order);
          if (filter([row]).length)
            console.log(
              JSON.stringify({ event: 'no-longer-open', order: row }),
            );
        }
        known = new Map(current.map((row) => [row.key, row]));
        first = false;
        if (!stop) {
          let timer: ReturnType<typeof setTimeout> | undefined;
          const delay = new Promise<void>((done) => {
            timer = setTimeout(done, interval * 1000);
          });
          await Promise.race([delay, stopped]);
          clearTimeout(timer);
        }
      }
    } finally {
      process.removeListener('SIGINT', onStop);
      process.removeListener('SIGTERM', onStop);
    }
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
