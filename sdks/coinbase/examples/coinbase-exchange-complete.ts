import { randomUUID } from 'node:crypto';
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { parseArgs } from 'node:util';
import { CBExchangeClient, WebsocketClient, WS_KEY_MAP } from 'coinbase-api';
type RestClientOptions = NonNullable<
  ConstructorParameters<typeof CBExchangeClient>[0]
>;
type SubmitCBExchOrderRequest = Parameters<CBExchangeClient['submitOrder']>[0];

type Row = Record<string, unknown>;

const logger = {
  trace: (..._args: unknown[]) => {},
  info: (..._args: unknown[]) => {},
  error: (...args: unknown[]) => console.error(...args),
};

function obj(value: unknown): Row {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Expected an object in the Coinbase Exchange response');
  }
  return value as Row;
}

function rows(value: unknown): Row[] {
  if (!Array.isArray(value))
    throw new Error('Expected an array in the Coinbase Exchange response');
  return value.map(obj);
}

function str(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  throw new Error('Missing or invalid value in the Coinbase Exchange data');
}

function num(value: unknown): number {
  const n = Number(str(value));
  if (!Number.isFinite(n)) throw new Error('Invalid number: ' + String(value));
  return n;
}

function required(value: string | undefined, name: string): string {
  if (value === undefined || value === '') throw new Error('Specify ' + name);
  return value;
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error !== null && typeof error === 'object') {
    const e = error as Row;
    const body =
      e.body !== null && typeof e.body === 'object'
        ? (e.body as Row)
        : undefined;
    const detail = typeof body?.message === 'string' ? body.message : e.message;
    const prefix =
      typeof e.code === 'number' || typeof e.code === 'string'
        ? 'Coinbase error ' + e.code
        : 'Coinbase error';
    return typeof detail === 'string' && detail
      ? prefix + ': ' + detail
      : prefix;
  }
  return String(error);
}

function print(value: unknown, file?: string): void {
  const text = JSON.stringify(value, null, 2) + '\n';
  if (file) {
    writeFileSync(file, text, { mode: 0o600, flag: 'wx' });
    console.error('Saved ' + file);
  } else {
    process.stdout.write(text);
  }
}

// #region credentials
export function credentials(sandbox: boolean): RestClientOptions {
  const prefix = sandbox ? 'COINBASE_EXCHANGE_SANDBOX_' : 'COINBASE_EXCHANGE_';
  return {
    apiKey: required(process.env[prefix + 'API_KEY'], prefix + 'API_KEY'),
    apiSecret: required(
      process.env[prefix + 'API_SECRET'],
      prefix + 'API_SECRET',
    ),
    apiPassphrase: required(
      process.env[prefix + 'PASSPHRASE'],
      prefix + 'PASSPHRASE',
    ),
    useSandbox: sandbox,
  };
}
// #endregion credentials

function decimal(value: string): { units: bigint; scale: number } {
  if (!/^\d+(\.\d+)?$/.test(value))
    throw new Error('Invalid decimal: ' + value);
  const [whole = '', fraction = ''] = value.split('.');
  return { units: BigInt(whole + fraction), scale: fraction.length };
}

export function checkIncrement(
  value: string,
  increment: string,
  name: string,
): void {
  const a = decimal(value);
  const b = decimal(increment);
  const scale = Math.max(a.scale, b.scale);
  const av = a.units * 10n ** BigInt(scale - a.scale);
  const bv = b.units * 10n ** BigInt(scale - b.scale);
  if (av <= 0n) throw new Error(name + ' must be greater than zero');
  if (bv > 0n && av % bv !== 0n) {
    throw new Error(name + ' must be a multiple of ' + increment);
  }
}

// #region book
export interface Level {
  price: number;
  size: number;
}

function levels(value: unknown): Level[] {
  if (!Array.isArray(value)) throw new Error('Invalid order book');
  return value.map((level: unknown) => {
    if (!Array.isArray(level)) throw new Error('Invalid order book level');
    return { price: num(level[0]), size: num(level[1]) };
  });
}

export function estimateBook(
  side: 'buy' | 'sell',
  size: number,
  book: Level[],
) {
  let remaining = size;
  let total = 0;
  let used = 0;
  for (const level of book) {
    if (remaining <= 1e-12) break;
    const taken = Math.min(remaining, level.size);
    total += taken * level.price;
    remaining -= taken;
    used++;
  }
  const filled = size - Math.max(0, remaining);
  return {
    side,
    requestedSize: size,
    availableSize: filled,
    complete: remaining <= 1e-12,
    quoteAmount: total,
    averagePrice: filled > 0 ? total / filled : null,
    levelsUsed: used,
  };
}
// #endregion book

// #region candles
export interface ExchangeCandle {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export async function downloadCandles(
  client: CBExchangeClient,
  product: string,
  start: number,
  end: number,
  granularity: number,
) {
  const candles = new Map<number, ExchangeCandle>();
  // Coinbase Exchange returns at most 300 candles per request.
  for (let from = start; from <= end; from += 300 * granularity) {
    const to = Math.min(end, from + 299 * granularity);
    const result: unknown = await client.getProductCandles({
      product_id: product,
      granularity,
      start: new Date(from * 1000).toISOString(),
      end: new Date(to * 1000).toISOString(),
    });
    if (!Array.isArray(result)) throw new Error('Invalid candle response');
    for (const row of result) {
      if (!Array.isArray(row) || row.length < 6)
        throw new Error('Invalid candle');
      const time = num(row[0]);
      if (time < start || time > end) continue;
      candles.set(time, {
        time: new Date(time * 1000).toISOString(),
        low: num(row[1]),
        high: num(row[2]),
        open: num(row[3]),
        close: num(row[4]),
        volume: num(row[5]),
      });
    }
  }
  const missing: string[] = [];
  for (let t = start; t <= end; t += granularity) {
    if (!candles.has(t)) missing.push(new Date(t * 1000).toISOString());
  }
  return {
    candles: [...candles.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, c]) => c),
    missing,
  };
}
// #endregion candles

export function candlesCsv(candles: ExchangeCandle[]): string {
  return [
    'time,open,high,low,close,volume',
    ...candles.map((c) =>
      [c.time, c.open, c.high, c.low, c.close, c.volume].join(','),
    ),
    '',
  ].join('\n');
}

// #region pagination
export async function publicTrades(
  client: CBExchangeClient,
  product: string,
  count: number,
): Promise<Row[]> {
  const found = new Map<string, Row>();
  let after: string | undefined;
  while (found.size < count) {
    const limit = Math.min(100, count - found.size);
    const page = rows(
      await client.getProductTrades({
        product_id: product,
        limit,
        ...(after === undefined ? {} : { after }),
      }),
    );
    if (!page.length) break;
    let added = 0;
    for (const trade of page) {
      const id = str(trade.trade_id);
      if (!found.has(id)) {
        found.set(id, trade);
        added++;
      }
    }
    const last = page.at(-1);
    if (!last || added === 0)
      throw new Error('Trade pagination did not advance');
    after = str(last.trade_id);
  }
  return [...found.values()];
}
// #endregion pagination

// #region orders
export interface OrderInput {
  product: string;
  side: 'buy' | 'sell';
  type: 'limit' | 'market' | 'stop';
  size?: string;
  funds?: string;
  price?: string;
  stopPrice?: string;
  allowTaker: boolean;
  maxNotional: number;
}

export async function prepareOrder(
  client: CBExchangeClient,
  input: OrderInput,
): Promise<SubmitCBExchOrderRequest> {
  const p = obj(await client.getProduct({ product_id: input.product }));
  if (
    p.status !== 'online' ||
    p.trading_disabled === true ||
    p.cancel_only === true
  ) {
    throw new Error(input.product + ' is not accepting new orders');
  }
  const baseIncrement = str(p.base_increment);
  const quoteIncrement = str(p.quote_increment);
  const order: SubmitCBExchOrderRequest = {
    product_id: input.product,
    side: input.side,
    type: input.type === 'market' ? 'market' : 'limit',
    stp: 'dc',
  };
  let notional: number;
  if (input.funds !== undefined) {
    if (
      input.type !== 'market' ||
      input.side !== 'buy' ||
      input.size !== undefined
    ) {
      throw new Error(
        '--funds is only available for market buys without --size',
      );
    }
    notional = num(input.funds);
    if (!/^\d+(\.\d+)?$/.test(input.funds) || notional <= 0)
      throw new Error('Invalid --funds');
    order.funds = input.funds;
  } else {
    const size = required(input.size, '--size');
    checkIncrement(size, baseIncrement, '--size');
    order.size = size;
    if (input.type === 'market') {
      const ticker = obj(
        await client.getProductTicker({ product_id: input.product }),
      );
      notional =
        Number(size) * num(input.side === 'buy' ? ticker.ask : ticker.bid);
    } else {
      const price = required(input.price, '--price');
      checkIncrement(price, quoteIncrement, '--price');
      order.price = price;
      order.time_in_force = 'GTC';
      order.post_only = !input.allowTaker;
      notional = Number(size) * Number(price);
    }
  }
  if (input.type === 'market' && p.limit_only === true)
    throw new Error(input.product + ' accepts only limit orders');
  if (input.type !== 'limit' && p.post_only === true)
    throw new Error(input.product + ' is in post-only mode');
  if (input.type === 'stop') {
    const stop = required(input.stopPrice, '--stop-price');
    checkIncrement(stop, quoteIncrement, '--stop-price');
    const ticker = obj(
      await client.getProductTicker({ product_id: input.product }),
    );
    const last = num(ticker.price);
    const trigger = Number(stop);
    const valid = input.side === 'sell' ? trigger < last : trigger > last;
    if (!valid)
      throw new Error(
        'A sell stop must be below the last price; a buy stop must be above it',
      );
    order.stop = input.side === 'sell' ? 'loss' : 'entry';
    order.stop_price = stop;
    order.post_only = false;
  } else if (input.stopPrice !== undefined) {
    throw new Error('--stop-price requires --type stop');
  }
  if (input.type === 'market' && input.price !== undefined)
    throw new Error('Do not use --price with a market order');
  if (!Number.isFinite(notional) || notional > input.maxNotional) {
    throw new Error(
      'Order value ' +
        notional +
        ' exceeds --max-notional ' +
        input.maxNotional,
    );
  }
  return order;
}
// #endregion orders

// #region journal
export interface SavedOrder {
  clientId: string;
  orderId?: string;
  status: 'submitting' | 'submitted' | 'unknown';
  request: SubmitCBExchOrderRequest;
}

export interface Journal {
  environment: 'live' | 'sandbox';
  orders: SavedOrder[];
}

export function loadJournal(file: string, sandbox: boolean): Journal {
  const environment = sandbox ? 'sandbox' : 'live';
  if (!existsSync(file)) return { environment, orders: [] };
  const journal = JSON.parse(readFileSync(file, 'utf8')) as Journal;
  if (journal.environment !== environment || !Array.isArray(journal.orders)) {
    throw new Error('Journal belongs to another environment or is invalid');
  }
  return journal;
}

export function saveJournal(file: string, journal: Journal): void {
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temp, JSON.stringify(journal, null, 2) + '\n', {
      mode: 0o600,
      flag: 'wx',
    });
    renameSync(temp, file);
  } finally {
    if (existsSync(temp)) unlinkSync(temp);
  }
}

export async function submitSavedOrder(
  client: CBExchangeClient,
  file: string,
  journal: Journal,
  request: SubmitCBExchOrderRequest,
): Promise<SavedOrder> {
  const unresolved = journal.orders.find((o) => o.status !== 'submitted');
  if (unresolved) {
    throw new Error(
      'Resolve the previous submission before placing another order: ' +
        unresolved.clientId,
    );
  }
  const clientId = client.generateNewOrderId();
  const saved: SavedOrder = {
    clientId,
    status: 'submitting',
    request: { ...request, client_oid: clientId },
  };
  journal.orders.push(saved);
  saveJournal(file, journal);
  try {
    const response = obj(await client.submitOrder(saved.request));
    saved.orderId = str(response.id);
    saved.status = 'submitted';
    saveJournal(file, journal);
    return saved;
  } catch (error) {
    saved.status = 'unknown';
    saveJournal(file, journal);
    throw new Error(
      'Could not confirm order ' +
        clientId +
        '. Check Coinbase Exchange before submitting again. ' +
        errorText(error),
    );
  }
}
// #endregion journal

const allStatuses = ['open', 'pending', 'active', 'done', 'rejected'];

export async function findSavedOrder(
  client: CBExchangeClient,
  saved: SavedOrder,
): Promise<Row | undefined> {
  if (saved.orderId)
    return obj(await client.getOrder({ order_id: saved.orderId }));
  const page = rows(
    await client.getOrders({
      product_id: saved.request.product_id,
      limit: 100,
      status: allStatuses,
    }),
  );
  return page.find((o) => o.client_oid === saved.clientId);
}

async function withLock<T>(file: string, action: () => Promise<T>): Promise<T> {
  const lock = file + '.lock';
  const fd = openSync(lock, 'wx', 0o600);
  try {
    return await action();
  } finally {
    closeSync(fd);
    unlinkSync(lock);
  }
}

function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (c) => {
    const entities: Record<string, string> = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    };
    return entities[c] ?? c;
  });
}

async function watch(
  products: string[],
  sandbox: boolean,
  seconds: number,
  port?: number,
  privateStream = false,
): Promise<void> {
  const ws = new WebsocketClient(
    privateStream ? credentials(sandbox) : { useSandbox: sandbox },
    logger,
  );
  const latest = new Map<string, Row>();
  let stale = false;
  let failure: unknown;
  let finish: () => void = () => {};
  const finished = new Promise<void>((resolve) => {
    finish = resolve;
  });

  ws.on('update', (event: unknown) => {
    try {
      const e = obj(event);
      if (e.type === 'heartbeat') return;
      if (typeof e.product_id === 'string' && e.type === 'ticker') {
        latest.set(e.product_id, e);
        stale = false;
      }
      if (privateStream || port === undefined) console.log(JSON.stringify(e));
    } catch (error) {
      failure = error;
      finish();
    }
  });
  ws.on('response', (event: unknown) => {
    const e = obj(event);
    if (e.type === 'error' || e.type === 'errorResponse') {
      failure = new Error(JSON.stringify(e));
      finish();
    }
  });
  ws.on('reconnect', () => {
    stale = true;
    console.error(
      'Reconnecting. Refresh private orders and balances through REST after reconnecting.',
    );
  });
  ws.on('exception', (event: unknown) => {
    console.error('WebSocket error:', event);
  });

  const server =
    port === undefined
      ? undefined
      : createServer((req, res) => {
          if (req.url === '/api/prices') {
            res.writeHead(200, {
              'content-type': 'application/json',
              'cache-control': 'no-store',
            });
            res.end(JSON.stringify({ stale, prices: [...latest.values()] }));
            return;
          }
          if (req.url !== '/') {
            res.writeHead(404).end();
            return;
          }
          const body = products
            .map((p) => {
              const e = latest.get(p);
              return (
                '<tr><td>' +
                [
                  p,
                  e?.price ?? 'Waiting',
                  e?.best_bid ?? '',
                  e?.best_ask ?? '',
                  e?.time ?? '',
                ]
                  .map(escapeHtml)
                  .join('</td><td>') +
                '</td></tr>'
              );
            })
            .join('');
          res.writeHead(200, {
            'content-type': 'text/html; charset=utf-8',
            'cache-control': 'no-store',
          });
          res.end(
            '<!doctype html><html lang="en-GB"><meta charset="utf-8"><meta http-equiv="refresh" content="2">' +
              '<title>Coinbase Exchange prices</title><h1>Coinbase Exchange prices</h1>' +
              (stale ? '<p>Reconnecting. Prices may be out of date.</p>' : '') +
              '<table><thead><tr><th>Product</th><th>Price</th><th>Bid</th><th>Ask</th><th>Time</th></tr></thead><tbody>' +
              body +
              '</tbody></table></html>',
          );
        });

  const timer = seconds > 0 ? setTimeout(finish, seconds * 1000) : undefined;
  process.once('SIGINT', finish);
  process.once('SIGTERM', finish);
  try {
    if (server && port !== undefined) {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', resolve);
      });
      console.error('Open http://127.0.0.1:' + port + '/');
    }
    if (privateStream) {
      ws.subscribe(
        { topic: 'user', payload: { product_ids: products } },
        WS_KEY_MAP.exchangeDirectMarketData,
      );
    } else {
      ws.subscribe(
        [
          { topic: 'ticker', payload: { product_ids: products } },
          { topic: 'heartbeat', payload: { product_ids: products } },
        ],
        WS_KEY_MAP.exchangeMarketData,
      );
    }
    await finished;
  } finally {
    if (timer) clearTimeout(timer);
    process.removeListener('SIGINT', finish);
    process.removeListener('SIGTERM', finish);
    ws.closeAll();
    if (server) {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    }
  }
  if (failure !== undefined) throw failure;
}

function integer(
  value: string,
  name: string,
  min: number,
  max: number,
): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max)
    throw new Error(
      '--' + name + ' must be an integer from ' + min + ' to ' + max,
    );
  return n;
}

function sideOf(value: string): 'buy' | 'sell' {
  if (value !== 'buy' && value !== 'sell')
    throw new Error('--side must be buy or sell');
  return value;
}

function dateSeconds(value: string, name: string): number {
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) throw new Error('Invalid --' + name);
  return Math.floor(ms / 1000);
}

async function main(): Promise<void> {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      product: { type: 'string', default: 'BTC-USD' },
      quote: { type: 'string', default: 'USD' },
      side: { type: 'string', default: 'buy' },
      type: { type: 'string', default: 'limit' },
      size: { type: 'string' },
      funds: { type: 'string' },
      price: { type: 'string' },
      'stop-price': { type: 'string' },
      'max-notional': { type: 'string', default: '100' },
      'allow-taker': { type: 'boolean', default: false },
      execute: { type: 'boolean', default: false },
      sandbox: { type: 'boolean', default: false },
      journal: { type: 'string' },
      'client-id': { type: 'string' },
      'order-id': { type: 'string' },
      after: { type: 'string' },
      limit: { type: 'string', default: '20' },
      granularity: { type: 'string', default: '3600' },
      hours: { type: 'string', default: '24' },
      start: { type: 'string' },
      end: { type: 'string' },
      format: { type: 'string', default: 'json' },
      out: { type: 'string' },
      seconds: { type: 'string', default: '0' },
      port: { type: 'string' },
      help: { type: 'boolean', default: false },
    },
  });
  const command = positionals[0] ?? 'quote';
  if (v.help) {
    console.log(
      'Commands: products, quote, book, candles, trades, watch, dashboard, account, orders, fills, order, saved, cancel, resolve, private-watch',
    );
    return;
  }
  if (positionals.length > 1) throw new Error('Use one command');
  const sandbox = v.sandbox;
  const products = [
    ...new Set(
      v.product
        .split(',')
        .map((p) => p.trim().toUpperCase())
        .filter(Boolean),
    ),
  ];
  const product = products[0];
  if (!product || products.some((p) => !/^[A-Z0-9]+-[A-Z0-9]+$/.test(p)))
    throw new Error('Use product IDs such as BTC-USD');
  if (
    products.length > 1 &&
    !['watch', 'dashboard', 'private-watch'].includes(command)
  ) {
    throw new Error('This command accepts one product');
  }
  const limit = integer(v.limit, 'limit', 1, 1000);
  const publicClient = new CBExchangeClient(
    { useSandbox: sandbox },
    { timeout: 10_000 },
  );
  const privateClient = () =>
    new CBExchangeClient(credentials(sandbox), { timeout: 10_000 });
  const file =
    v.journal ??
    (sandbox
      ? 'coinbase-exchange-sandbox.json'
      : 'coinbase-exchange-live.json');

  switch (command) {
    case 'products': {
      const list = rows(await publicClient.getAllTradingPairs()).filter(
        (p) => p.quote_currency === v.quote.toUpperCase(),
      );
      print(
        list.map((p) => ({
          id: p.id,
          status: p.status,
          priceIncrement: p.quote_increment,
          sizeIncrement: p.base_increment,
          minMarketFunds: p.min_market_funds,
        })),
        v.out,
      );
      return;
    }
    case 'quote': {
      const [p, ticker, stats] = await Promise.all([
        publicClient.getProduct({ product_id: product }),
        publicClient.getProductTicker({ product_id: product }),
        publicClient.getProductStats({ product_id: product }),
      ]).then((values) => values.map(obj));
      const pi = obj(p),
        ti = obj(ticker),
        si = obj(stats);
      const bid = num(ti.bid),
        ask = num(ti.ask);
      print(
        {
          product,
          status: pi.status,
          price: ti.price,
          bid: ti.bid,
          ask: ti.ask,
          spread: Number((ask - bid).toFixed(12)),
          priceIncrement: pi.quote_increment,
          sizeIncrement: pi.base_increment,
          open24h: si.open,
          high24h: si.high,
          low24h: si.low,
          volume24h: si.volume,
          time: ti.time,
        },
        v.out,
      );
      return;
    }
    case 'book': {
      const book = obj(
        await publicClient.getProductBook({ product_id: product, level: 2 }),
      );
      const bids = levels(book.bids),
        asks = levels(book.asks);
      const side = sideOf(v.side);
      const result: Row = {
        product,
        time: book.time,
        bids: bids.slice(0, 10),
        asks: asks.slice(0, 10),
      };
      if (v.size !== undefined) {
        const size = num(v.size);
        if (size <= 0) throw new Error('--size must be greater than zero');
        result.estimate = estimateBook(
          side,
          size,
          side === 'buy' ? asks : bids,
        );
      }
      print(result, v.out);
      return;
    }
    case 'candles': {
      const granularity = Number(v.granularity);
      if (![60, 300, 900, 3600, 21600, 86400].includes(granularity))
        throw new Error('Unsupported --granularity');
      const endInput =
        v.end === undefined
          ? Math.floor(Date.now() / 1000)
          : dateSeconds(v.end, 'end');
      // Exclude the candle that is still open at the end of the requested range.
      const end =
        Math.floor(endInput / granularity) * granularity - granularity;
      const startInput =
        v.start === undefined
          ? endInput - integer(v.hours, 'hours', 1, 24 * 365) * 3600
          : dateSeconds(v.start, 'start');
      const start = Math.ceil(startInput / granularity) * granularity;
      if (start > end) throw new Error('The range contains no closed candles');
      if ((end - start) / granularity >= 20_000)
        throw new Error('Request fewer than 20000 candles');
      const result = await downloadCandles(
        publicClient,
        product,
        start,
        end,
        granularity,
      );
      if (v.format === 'csv') {
        const csv = candlesCsv(result.candles);
        if (v.out) writeFileSync(v.out, csv, { mode: 0o600, flag: 'wx' });
        else process.stdout.write(csv);
      } else if (v.format === 'json') {
        print(result, v.out);
      } else {
        throw new Error('--format must be csv or json');
      }
      console.error(
        JSON.stringify({
          product,
          candles: result.candles.length,
          missing: result.missing.length,
        }),
      );
      return;
    }
    case 'trades': {
      const trades = await publicTrades(publicClient, product, limit);
      let volume = 0,
        value = 0;
      for (const t of trades) {
        volume += num(t.size);
        value += num(t.size) * num(t.price);
      }
      print(
        {
          product,
          count: trades.length,
          volume,
          volumeWeightedPrice: volume > 0 ? value / volume : null,
          trades,
        },
        v.out,
      );
      return;
    }
    case 'watch':
    case 'dashboard':
    case 'private-watch': {
      const seconds = integer(v.seconds, 'seconds', 0, 86400);
      const port =
        command === 'dashboard'
          ? integer(v.port ?? '3000', 'port', 1, 65535)
          : undefined;
      if (command === 'private-watch') {
        const client = privateClient();
        print({
          type: 'initial',
          orders: await client.getOrders({
            limit: 100,
            status: ['open', 'pending', 'active'],
          }),
        });
      }
      await watch(
        products,
        sandbox,
        seconds,
        port,
        command === 'private-watch',
      );
      return;
    }
    case 'account': {
      const client = privateClient();
      const accounts = rows(await client.getAccounts());
      const report: Row[] = [];
      for (const a of accounts) {
        const balance = num(a.balance);
        if (balance === 0 && num(a.hold ?? '0') === 0) continue;
        const holds =
          num(a.hold ?? '0') > 0
            ? await client.getAccountHolds({
                account_id: str(a.id),
                limit: 100,
              })
            : [];
        report.push({
          id: a.id,
          currency: a.currency,
          balance: a.balance,
          available: a.available,
          held: a.hold,
          holds,
        });
      }
      print(
        { environment: sandbox ? 'sandbox' : 'live', accounts: report },
        v.out,
      );
      return;
    }
    case 'orders': {
      const page = rows(
        await privateClient().getOrders({
          product_id: product,
          limit: Math.min(limit, 100),
          status: allStatuses,
          ...(v.after ? { after: v.after } : {}),
        }),
      );
      print({ orders: page, returned: page.length }, v.out);
      return;
    }
    case 'fills': {
      const fills = rows(
        await privateClient().getFills({
          product_id: product,
          limit: Math.min(limit, 100),
          ...(v['order-id'] ? { order_id: v['order-id'] } : {}),
          ...(v.after ? { after: v.after } : {}),
        }),
      );
      const totals = {
        buy: { size: 0, quote: 0 },
        sell: { size: 0, quote: 0 },
      };
      for (const f of fills) {
        const side = sideOf(str(f.side));
        totals[side].size += num(f.size);
        totals[side].quote += num(f.size) * num(f.price);
      }
      print(
        {
          product,
          fills: fills.map((f) => ({
            tradeId: f.trade_id,
            orderId: f.order_id,
            product: f.product_id,
            side: f.side,
            price: f.price,
            size: f.size,
            time: f.created_at,
          })),
          pageTotals: totals,
        },
        v.out,
      );
      return;
    }
    case 'order': {
      if (!['limit', 'market', 'stop'].includes(v.type))
        throw new Error('--type must be limit, market or stop');
      const type =
        v.type === 'market' ? 'market' : v.type === 'stop' ? 'stop' : 'limit';
      const maxNotional = num(v['max-notional']);
      if (maxNotional <= 0)
        throw new Error('--max-notional must be greater than zero');
      const request = await prepareOrder(publicClient, {
        product,
        side: sideOf(v.side),
        type,
        size: v.size,
        funds: v.funds,
        price: v.price,
        stopPrice: v['stop-price'],
        allowTaker: v['allow-taker'],
        maxNotional,
      });
      if (!v.execute) {
        print({
          preview: true,
          environment: sandbox ? 'sandbox' : 'live',
          order: request,
        });
        return;
      }
      const client = privateClient();
      await withLock(file, async () => {
        const journal = loadJournal(file, sandbox);
        const p = obj(await client.getProduct({ product_id: product }));
        const currency =
          request.side === 'buy' ? str(p.quote_currency) : str(p.base_currency);
        const accounts = rows(await client.getAccounts());
        const account = accounts.find((a) => a.currency === currency);
        let needed: number;
        if (request.side === 'sell') {
          needed = num(request.size);
        } else if (request.funds !== undefined) {
          needed = num(request.funds);
        } else if (request.price !== undefined) {
          needed = num(request.size) * num(request.price);
        } else {
          const ticker = obj(
            await client.getProductTicker({ product_id: product }),
          );
          needed = num(request.size) * num(ticker.ask);
        }
        const available = account ? num(account.available) : 0;
        if (available < needed)
          throw new Error(
            'Insufficient available ' +
              currency +
              ': need ' +
              needed +
              ', have ' +
              available,
          );
        print(await submitSavedOrder(client, file, journal, request));
      });
      return;
    }
    case 'saved': {
      await withLock(file, async () => {
        const client = privateClient();
        const journal = loadJournal(file, sandbox);
        const result: Row[] = [];
        for (const saved of journal.orders) {
          if (v['client-id'] && saved.clientId !== v['client-id']) continue;
          const order = await findSavedOrder(client, saved);
          if (order) {
            saved.orderId = str(order.id);
            saved.status = 'submitted';
          }
          result.push({
            clientId: saved.clientId,
            localStatus: saved.status,
            order: order ?? null,
          });
        }
        if (existsSync(file)) saveJournal(file, journal);
        print(result);
      });
      return;
    }
    case 'cancel': {
      await withLock(file, async () => {
        const client = privateClient();
        const journal = loadJournal(file, sandbox);
        const id = required(v['client-id'], '--client-id');
        const saved = journal.orders.find((o) => o.clientId === id);
        if (!saved) throw new Error('Order is not in this journal');
        const order = await findSavedOrder(client, saved);
        if (!order)
          throw new Error('Order not found. Check Coinbase Exchange.');
        saved.orderId = str(order.id);
        saved.status = 'submitted';
        saveJournal(file, journal);
        if (order.status !== 'done' && order.status !== 'rejected') {
          await client.cancelOrder({
            order_id: saved.orderId,
            product_id: saved.request.product_id,
          });
        }
        const current = obj(await client.getOrder({ order_id: saved.orderId }));
        print({
          clientId: id,
          orderId: saved.orderId,
          status: current.status,
          filledSize: current.filled_size,
          doneReason: current.done_reason ?? null,
        });
      });
      return;
    }
    case 'resolve': {
      await withLock(file, async () => {
        const journal = loadJournal(file, sandbox);
        const id = required(v['client-id'], '--client-id');
        const saved = journal.orders.find((o) => o.clientId === id);
        if (!saved || saved.status === 'submitted')
          throw new Error('No unresolved order with this client ID');
        const orderId = required(v['order-id'], '--order-id');
        const order = obj(
          await privateClient().getOrder({ order_id: orderId }),
        );
        if (order.client_oid !== saved.clientId)
          throw new Error('The exchange order has a different client ID');
        saved.orderId = orderId;
        saved.status = 'submitted';
        saveJournal(file, journal);
        print(saved);
      });
      return;
    }
    default:
      throw new Error('Unknown command: ' + command);
  }
}

main().catch((error: unknown) => {
  console.error(errorText(error));
  process.exitCode = 1;
});
