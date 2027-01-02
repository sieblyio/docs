import { randomUUID } from 'node:crypto';
import { closeSync, openSync } from 'node:fs';
import { readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import {
  RestClient,
  WebsocketClient,
  type APIMarket,
  type APICredentials,
  type CustomFetch,
  type Instrument,
  type OrderDetails,
  type OrderRequest,
} from 'okx-api';

const SCALE = 1_000_000_000_000n;

function decimal(value: string | number): bigint {
  const text = String(value);
  const match = /^(\d+)(?:\.(\d+))?$/.exec(text);
  if (!match) throw new Error('Expected a non-negative decimal: ' + text);
  const fraction = match[2] ?? '';
  if (fraction.length > 12) throw new Error('Too many decimal places: ' + text);
  return BigInt(match[1] ?? '0') * SCALE + BigInt(fraction.padEnd(12, '0'));
}

function format(value: bigint): string {
  const whole = value / SCALE;
  const fraction = (value % SCALE)
    .toString()
    .padStart(12, '0')
    .replace(/0+$/, '');
  return fraction ? whole.toString() + '.' + fraction : whole.toString();
}

export function roundStep(
  value: string,
  step: string,
  direction: 'down' | 'up',
): string {
  const amount = decimal(value);
  const increment = decimal(step);
  if (increment === 0n) throw new Error('Instrument increment is zero.');
  let units = amount / increment;
  if (direction === 'up' && amount % increment !== 0n) units++;
  return format(units * increment);
}

function positive(value: string, name: string): number {
  const n = Number(value);
  if (!/^\d+(?:\.\d+)?$/.test(value) || !Number.isFinite(n) || n <= 0) {
    throw new Error(name + ' must be a positive number.');
  }
  return n;
}

export function region(value = 'GLOBAL'): APIMarket {
  switch (value.toUpperCase()) {
    case 'GLOBAL':
      return 'GLOBAL';
    case 'OPENAPI_GLOBAL':
      return 'OPENAPI_GLOBAL';
    case 'EEA':
      return 'EEA';
    case 'US':
      return 'US';
    default:
      throw new Error('OKX_MARKET must be GLOBAL, OPENAPI_GLOBAL, EEA or US.');
  }
}

export function demoCredentials(
  env: NodeJS.ProcessEnv = process.env,
): APICredentials {
  const read = (name: string): string => {
    const value = env[name];
    if (!value)
      throw new Error('Set ' + name + ' to your OKX demo credentials.');
    return value;
  };
  const apiKey = read('OKX_DEMO_API_KEY');
  if (env.OKX_API_KEY && env.OKX_API_KEY === apiKey) {
    throw new Error(
      'OKX_DEMO_API_KEY matches OKX_API_KEY. Use a separate demo key.',
    );
  }
  return {
    apiKey,
    apiSecret: read('OKX_DEMO_API_SECRET'),
    apiPass: read('OKX_DEMO_API_PASSPHRASE'),
  };
}

export function instrumentType(instId: string): 'SPOT' | 'SWAP' {
  if (/^[A-Z0-9]+-[A-Z0-9]+-SWAP$/.test(instId)) return 'SWAP';
  if (/^[A-Z0-9]+-[A-Z0-9]+$/.test(instId)) return 'SPOT';
  throw new Error(
    'Use a Spot instrument such as BTC-USDT or a swap such as BTC-USDT-SWAP.',
  );
}

export interface SavedOrder {
  instId: string;
  clOrdId: string;
  ordId?: string;
  createdAt: string;
  market: APIMarket;
  rejection?: string;
}

export class Journal {
  readonly file: string;

  constructor(file: string) {
    this.file = file;
  }

  async read(): Promise<SavedOrder[]> {
    let text: string;
    try {
      text = await readFile(this.file, 'utf8');
    } catch (error) {
      if (
        error instanceof Error &&
        'code' in error &&
        error.code === 'ENOENT'
      ) {
        return [];
      }
      throw error;
    }
    const data: unknown = JSON.parse(text);
    if (!Array.isArray(data)) throw new Error('Invalid demo order journal.');
    const items: unknown[] = data;
    return items.map((item) => {
      if (
        !isRecord(item) ||
        typeof item.instId !== 'string' ||
        typeof item.clOrdId !== 'string' ||
        typeof item.createdAt !== 'string' ||
        typeof item.market !== 'string' ||
        (item.ordId !== undefined && typeof item.ordId !== 'string') ||
        (item.rejection !== undefined && typeof item.rejection !== 'string')
      ) {
        throw new Error('Invalid entry in the demo order journal.');
      }
      const saved: SavedOrder = {
        instId: item.instId,
        clOrdId: item.clOrdId,
        createdAt: item.createdAt,
        market: region(item.market),
      };
      if (typeof item.ordId === 'string') saved.ordId = item.ordId;
      if (typeof item.rejection === 'string') saved.rejection = item.rejection;
      return saved;
    });
  }

  async write(orders: SavedOrder[]): Promise<void> {
    const temporary = this.file + '.' + process.pid + '.tmp';
    await writeFile(temporary, JSON.stringify(orders, null, 2), {
      mode: 0o600,
    });
    await rename(temporary, this.file);
  }

  async add(orders: SavedOrder[]): Promise<void> {
    const existing = await this.read();
    await this.write([...existing, ...orders]);
  }

  async update(
    clOrdId: string,
    changes: { ordId?: string; rejection?: string },
  ): Promise<void> {
    const orders = await this.read();
    const order = orders.find((item) => item.clOrdId === clOrdId);
    if (!order)
      throw new Error('Order is missing from the journal: ' + clOrdId);
    Object.assign(order, changes);
    await this.write(orders);
  }

  async find(clOrdId: string, market: APIMarket): Promise<SavedOrder> {
    const order = (await this.read()).find((item) => item.clOrdId === clOrdId);
    if (!order)
      throw new Error('No saved demo order with client ID ' + clOrdId);
    if (order.market !== market) {
      throw new Error(
        'This order belongs to another OKX market: ' + order.market,
      );
    }
    return order;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export interface SessionConfig {
  market: APIMarket;
  journal: Journal;
  credentials?: APICredentials;
  customFetchFn?: CustomFetch;
}

export interface Intent {
  instId: string;
  side: 'buy' | 'sell';
  type: 'post_only' | 'limit' | 'market';
  size?: string;
  price?: string;
  offsetPercent: string;
  count: number;
  close: boolean;
}

function newId(): string {
  return 'demo' + randomUUID().replaceAll('-', '').slice(0, 28);
}

function isOpen(state: string): boolean {
  return state === 'live' || state === 'partially_filled';
}

function first<T>(items: T[], description: string): T {
  const item = items[0];
  if (item === undefined)
    throw new Error('OKX returned no ' + description + '.');
  return item;
}

export class DemoSession {
  readonly publicDemo: RestClient;

  constructor(readonly config: SessionConfig) {
    this.publicDemo = new RestClient(
      {
        market: config.market,
        demoTrading: true,
        customFetchFn: config.customFetchFn,
      },
      { timeout: 10_000 },
    );
  }

  private authenticatedInstance?: RestClient;

  privateClient(): RestClient {
    if (!this.config.credentials) {
      throw new Error('This command requires OKX demo credentials.');
    }
    this.authenticatedInstance ??= new RestClient(
      {
        ...this.config.credentials,
        market: this.config.market,
        demoTrading: true,
        customFetchFn: this.config.customFetchFn,
      },
      { timeout: 10_000 },
    );
    return this.authenticatedInstance;
  }

  async marketData(instId: string) {
    const instType = instrumentType(instId);
    const [instruments, tickers] = await Promise.all([
      this.publicDemo.getInstruments({ instType, instId }),
      this.publicDemo.getTicker({ instId }),
    ]);
    const instrument = instruments.find((item) => item.instId === instId);
    const ticker = tickers.find((item) => item.instId === instId);
    if (!instrument || !ticker) {
      throw new Error(
        instId + ' is not available in the selected OKX demo market.',
      );
    }
    if (instrument.state !== 'live') {
      throw new Error(instId + ' is currently ' + instrument.state + '.');
    }
    return { instrument, ticker };
  }

  async compare(instId: string) {
    const livePublic = new RestClient(
      {
        market: this.config.market,
        demoTrading: false,
        customFetchFn: this.config.customFetchFn,
      },
      { timeout: 10_000 },
    );
    const instType = instrumentType(instId);
    const load = async (client: RestClient, environment: string) => {
      const [instruments, tickers, books] = await Promise.all([
        client.getInstruments({ instType, instId }),
        client.getTicker({ instId }),
        client.getOrderBook({ instId, sz: '5' }),
      ]);
      const instrument = instruments.find((item) => item.instId === instId);
      const ticker = tickers.find((item) => item.instId === instId);
      const book = books[0];
      return {
        environment,
        instId,
        last: ticker?.last ?? '',
        bid: book?.bids[0]?.[0] ?? '',
        bidSize: book?.bids[0]?.[1] ?? '',
        ask: book?.asks[0]?.[0] ?? '',
        askSize: book?.asks[0]?.[1] ?? '',
        tickSize: instrument?.tickSz ?? '',
        lotSize: instrument?.lotSz ?? '',
        minimumSize: instrument?.minSz ?? '',
      };
    };
    return Promise.all([
      load(this.publicDemo, 'demo'),
      load(livePublic, 'live (public data)'),
    ]);
  }

  async account(instId: string) {
    const client = this.privateClient();
    const instType = instrumentType(instId);
    const [configuration, balances, positions, orders] = await Promise.all([
      client.getAccountConfiguration(),
      client.getBalance(),
      client.getPositions(),
      client.getOrderList({ instType, instId, limit: '100' }),
    ]);
    const config = first(configuration, 'account configuration');
    return {
      accountMode: config.acctLv,
      positionMode: config.posMode,
      permissions: config.perm,
      balances: balances.flatMap((account) =>
        account.details
          .filter(
            (detail) => detail.cashBal !== '' && Number(detail.cashBal) !== 0,
          )
          .map((detail) => ({
            currency: detail.ccy,
            total: detail.cashBal,
            available: detail.availBal,
            frozen: detail.frozenBal,
          })),
      ),
      positions: positions
        .filter((position) => Number(position.pos) !== 0)
        .map((position) => ({
          instId: position.instId,
          side: position.posSide,
          size: position.pos,
          averagePrice: position.avgPx,
          unrealisedPnl: position.upl,
          marginMode: position.mgnMode,
        })),
      openOrders: orders.map((order) => ({
        instId: order.instId,
        clOrdId: order.clOrdId,
        side: order.side,
        price: order.px,
        size: order.sz,
        filled: order.accFillSz,
        state: order.state,
      })),
    };
  }

  async prepare(intent: Intent): Promise<OrderRequest[]> {
    const { instrument, ticker } = await this.marketData(intent.instId);
    const instType = instrumentType(intent.instId);
    if (
      !Number.isInteger(intent.count) ||
      intent.count < 1 ||
      intent.count > 5
    ) {
      throw new Error('Batch count must be from 1 to 5.');
    }
    const offset = positive(intent.offsetPercent, 'Offset');
    if (offset >= 50) throw new Error('Offset must be less than 50 percent.');
    if (intent.close && instType !== 'SWAP') {
      throw new Error('--close is available only for perpetual swaps.');
    }

    let position: OrderRequest['posSide'];
    if (instType === 'SWAP' && this.config.credentials) {
      const config = first(
        await this.privateClient().getAccountConfiguration(),
        'account configuration',
      );
      if (config.posMode === 'long_short_mode') {
        if (intent.close) {
          position = intent.side === 'sell' ? 'long' : 'short';
        } else {
          position = intent.side === 'buy' ? 'long' : 'short';
        }
      } else if (config.posMode === 'net_mode') {
        position = 'net';
      } else {
        throw new Error('Unsupported OKX position mode: ' + config.posMode);
      }
    }

    const size = intent.size ?? instrument.minSz;
    positive(size, 'Size');
    validateSize(size, instrument, false);

    const orders: OrderRequest[] = [];
    for (let index = 0; index < intent.count; index++) {
      const order: OrderRequest = {
        instId: intent.instId,
        tdMode: instType === 'SPOT' ? 'cash' : 'cross',
        side: intent.side,
        ordType: intent.type,
        sz: size,
        clOrdId: newId(),
      };
      if (position) order.posSide = position;
      if (intent.close && position !== 'long' && position !== 'short') {
        order.reduceOnly = true;
      }

      if (intent.type !== 'market') {
        let price: string;
        if (intent.price !== undefined) {
          if (index > 0) {
            throw new Error(
              'Use --offset for a batch instead of a fixed --price.',
            );
          }
          positive(intent.price, 'Price');
          price = intent.price;
          if (decimal(price) % decimal(instrument.tickSz) !== 0n) {
            throw new Error(
              'Price must be a multiple of ' + instrument.tickSz + '.',
            );
          }
        } else {
          const reference = intent.side === 'buy' ? ticker.bidPx : ticker.askPx;
          const base = positive(String(reference), 'Current bid or ask');
          const fraction =
            1 +
            ((intent.side === 'buy' ? -1 : 1) * (offset * (index + 1))) / 100;
          const calculated = base * fraction;
          if (calculated <= 0)
            throw new Error('The calculated order price is too low.');
          const decimals = Math.min(
            12,
            Math.max(0, 10 - Math.floor(Math.log10(calculated))),
          );
          price = roundStep(
            calculated.toFixed(decimals),
            instrument.tickSz,
            intent.side === 'buy' ? 'down' : 'up',
          );
          if (decimal(price) === 0n)
            throw new Error('The calculated price rounds to zero.');
        }
        order.px = price;
      } else if (instType === 'SPOT') {
        order.tgtCcy = 'base_ccy';
      }
      orders.push(order);
    }
    return orders;
  }

  async send(orders: OrderRequest[]) {
    if (orders.length === 0) throw new Error('No orders to send.');
    const client = this.privateClient();
    await this.config.journal.add(
      orders.map((order) => ({
        instId: order.instId,
        clOrdId: requiredId(order.clOrdId),
        createdAt: new Date().toISOString(),
        market: this.config.market,
      })),
    );
    const single = orders[0];
    const results =
      orders.length === 1 && single
        ? await client.submitOrder(single)
        : await client.submitMultipleOrders(orders);

    const report = [];
    for (const [index, order] of orders.entries()) {
      const id = requiredId(order.clOrdId);
      const result =
        results.find((item) => item.clOrdId === id) ??
        (orders.length === 1 && index === 0 ? results[0] : undefined);
      if (!result) {
        report.push({
          clOrdId: id,
          status: 'unknown',
          message: 'Query this client order ID before sending another order.',
        });
        continue;
      }
      if (String(result.sCode) !== '0') {
        const message = String(result.sCode) + ' ' + result.sMsg;
        await this.config.journal.update(id, { rejection: message });
        report.push({ clOrdId: id, status: 'rejected', message });
      } else {
        await this.config.journal.update(id, { ordId: result.ordId });
        report.push({
          clOrdId: id,
          ordId: result.ordId,
          status: 'accepted',
          message: '',
        });
      }
    }
    return report;
  }

  async details(clOrdId: string): Promise<OrderDetails> {
    const saved = await this.config.journal.find(clOrdId, this.config.market);
    return first(
      await this.privateClient().getOrderDetails({
        instId: saved.instId,
        clOrdId: saved.clOrdId,
      }),
      'order details',
    );
  }

  async status(clOrdId: string) {
    const order = await this.details(clOrdId);
    if (order.ordId) {
      await this.config.journal.update(clOrdId, { ordId: order.ordId });
    }
    const fills = await this.privateClient().getFills({
      instType: instrumentType(order.instId),
      instId: order.instId,
      ordId: order.ordId,
    });
    return {
      order: {
        instId: order.instId,
        clOrdId: order.clOrdId,
        ordId: order.ordId,
        state: order.state,
        price: order.px,
        size: order.sz,
        filled: order.accFillSz,
        averagePrice: order.avgPx,
      },
      fills: fills.map((fill) => ({
        tradeId: fill.tradeId,
        price: fill.fillPx,
        size: fill.fillSz,
        side: fill.side,
        liquidity: fill.execType === 'M' ? 'maker' : 'taker',
      })),
    };
  }

  async amend(clOrdId: string, price?: string, size?: string) {
    if (price === undefined && size === undefined) {
      throw new Error('Supply --price, --size or both to amend an order.');
    }
    const order = await this.details(clOrdId);
    if (!isOpen(order.state)) {
      throw new Error('Cannot amend an order in state ' + order.state + '.');
    }
    const { instrument } = await this.marketData(order.instId);
    if (price !== undefined) {
      positive(price, 'Price');
      if (decimal(price) % decimal(instrument.tickSz) !== 0n) {
        throw new Error(
          'Price must be a multiple of ' + instrument.tickSz + '.',
        );
      }
    }
    if (size !== undefined) {
      positive(size, 'Size');
      validateSize(size, instrument, true);
      if (decimal(size) <= decimal(order.accFillSz || '0')) {
        throw new Error(
          'The new size must exceed the quantity already filled.',
        );
      }
    }
    const result = first(
      await this.privateClient().amendOrder({
        instId: order.instId,
        clOrdId: order.clOrdId,
        reqId: newId(),
        ...(price !== undefined ? { newPx: price } : {}),
        ...(size !== undefined ? { newSz: size } : {}),
        cxlOnFail: false,
      }),
      'amendment result',
    );
    if (String(result.sCode) !== '0') {
      throw new Error(
        'Amendment rejected: ' + result.sCode + ' ' + result.sMsg,
      );
    }
    return { clOrdId, status: 'amendment accepted' };
  }

  async cancel(clOrdId: string) {
    const order = await this.details(clOrdId);
    if (!isOpen(order.state)) {
      return { clOrdId, state: order.state, filled: order.accFillSz };
    }
    const client = this.privateClient();
    const result = first(
      await client.cancelOrder({ instId: order.instId, clOrdId }),
      'cancellation result',
    );
    if (String(result.sCode) !== '0') {
      throw new Error(
        'Cancellation rejected: ' + result.sCode + ' ' + result.sMsg,
      );
    }
    const latest = await this.details(clOrdId);
    return { clOrdId, state: latest.state, filled: latest.accFillSz };
  }

  async saved(cancelOpen = false) {
    const orders = (await this.config.journal.read()).filter(
      (order) => order.market === this.config.market,
    );
    const rows = [];
    for (const order of orders) {
      if (order.rejection) {
        rows.push({
          clOrdId: order.clOrdId,
          instId: order.instId,
          state: 'rejected',
          message: order.rejection,
        });
        continue;
      }
      try {
        if (cancelOpen) {
          const result = await this.cancel(order.clOrdId);
          rows.push({
            clOrdId: order.clOrdId,
            instId: order.instId,
            state: result.state,
            message: '',
          });
        } else {
          const details = await this.details(order.clOrdId);
          rows.push({
            clOrdId: order.clOrdId,
            instId: order.instId,
            state: details.state,
            message: '',
          });
        }
      } catch (error) {
        rows.push({
          clOrdId: order.clOrdId,
          instId: order.instId,
          state: 'unknown',
          message: messageOf(error),
        });
      }
    }
    return rows;
  }
}

function validateSize(
  size: string,
  instrument: Instrument,
  amending: boolean,
): void {
  const amount = decimal(size);
  const lot = decimal(instrument.lotSz);
  if (lot === 0n) throw new Error('OKX returned a zero lot size.');
  if (amount % lot !== 0n) {
    throw new Error('Size must be a multiple of ' + instrument.lotSz + '.');
  }
  if (!amending && amount < decimal(instrument.minSz)) {
    throw new Error('Minimum size is ' + instrument.minSz + '.');
  }
  if (
    instrument.maxLmtSz &&
    decimal(instrument.maxLmtSz) > 0n &&
    amount > decimal(instrument.maxLmtSz)
  ) {
    throw new Error('Maximum limit order size is ' + instrument.maxLmtSz + '.');
  }
}

function requiredId(value: string | undefined): string {
  if (!value) throw new Error('Supply a client order ID with --id.');
  return value;
}

export function messageOf(error: unknown): string {
  const base = error instanceof Error ? error.message : String(error);
  if (isRecord(error)) {
    const parts = [base];
    if (error.code !== undefined && !base.includes(String(error.code))) {
      parts.push('code ' + String(error.code));
    }
    return parts.join('; ');
  }
  return base;
}

export async function watch(
  instId: string,
  seconds: number,
  market: APIMarket,
  credentials?: APICredentials,
): Promise<void> {
  const instType = instrumentType(instId);
  if (!Number.isFinite(seconds) || seconds < 1 || seconds > 300) {
    throw new Error('Watch duration must be from 1 to 300 seconds.');
  }
  const ws = new WebsocketClient({
    market,
    demoTrading: true,
    ...(credentials ? { accounts: [credentials] } : {}),
  });
  let received = 0;
  let lastTickerAt = 0;
  let finish: () => void = () => {};
  const finished = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const timer = setTimeout(finish, seconds * 1_000);
  process.once('SIGINT', finish);
  process.once('SIGTERM', finish);
  ws.on('authenticated', () =>
    console.log('OKX demo private connection authenticated.'),
  );
  ws.on('response', (message: unknown) => {
    if (isRecord(message) && message.event === 'error') {
      console.error('OKX subscription error:', message.code, message.msg);
      process.exitCode = 1;
      finish();
    }
  });
  ws.on('exception', (error: unknown) => {
    console.error('OKX demo WebSocket:', messageOf(error));
  });
  ws.on('reconnect', () => {
    console.log(
      'Reconnecting. Check saved orders through REST after reconnecting.',
    );
  });
  ws.on('update', (message: unknown) => {
    if (
      !isRecord(message) ||
      !isRecord(message.arg) ||
      !Array.isArray(message.data)
    ) {
      return;
    }
    const channel = message.arg.channel;
    const data: unknown[] = message.data;
    for (const item of data) {
      if (!isRecord(item)) continue;
      if (channel === 'tickers' && item.instId === instId) {
        received++;
        if (Date.now() - lastTickerAt >= 1_000) {
          lastTickerAt = Date.now();
          console.log({
            instrument: instId,
            last: item.last,
            bid: item.bidPx,
            ask: item.askPx,
          });
        }
      } else if (channel === 'orders') {
        console.log({
          instrument: item.instId,
          clOrdId: item.clOrdId,
          state: item.state,
          filled: item.accFillSz,
        });
      }
    }
  });
  try {
    const subscriptions = [
      { channel: 'tickers' as const, instId },
      ...(credentials ? [{ channel: 'orders' as const, instType }] : []),
    ];
    await Promise.all(ws.subscribe(subscriptions));
    await finished;
    if (received === 0) {
      console.error('No OKX demo ticker update was received.');
      process.exitCode = 1;
    }
  } finally {
    clearTimeout(timer);
    process.removeListener('SIGINT', finish);
    process.removeListener('SIGTERM', finish);
    ws.closeAll();
  }
}

const USAGE = [
  'Usage: node --env-file-if-exists=.env okx-demo-trading.mts <command> [options]',
  'Commands: compare, preview, place, batch, account, status, list, amend, cancel, cleanup, watch',
  'Options: --inst BTC-USDT --side buy|sell --type post_only|limit|market',
  '         --price <price> --size <size> --offset <percent> --count <1-5>',
  '         --close --id <client order id> --journal <file> --seconds <n> --send',
].join('\n');

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      inst: { type: 'string', default: 'BTC-USDT' },
      side: { type: 'string', default: 'buy' },
      type: { type: 'string', default: 'post_only' },
      price: { type: 'string' },
      size: { type: 'string' },
      offset: { type: 'string', default: '2' },
      count: { type: 'string', default: '3' },
      close: { type: 'boolean', default: false },
      id: { type: 'string' },
      journal: { type: 'string', default: 'okx-demo-orders.json' },
      seconds: { type: 'string', default: '10' },
      send: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help) {
    console.log(USAGE);
    return;
  }
  if (positionals.length > 1) throw new Error(USAGE);
  const command = positionals[0] ?? 'preview';
  const market = region(process.env.OKX_MARKET);
  const instId = values.inst.toUpperCase();
  instrumentType(instId);
  const journal = new Journal(values.journal);

  if (command === 'watch') {
    const hasCredentials = [
      process.env.OKX_DEMO_API_KEY,
      process.env.OKX_DEMO_API_SECRET,
      process.env.OKX_DEMO_API_PASSPHRASE,
    ].some(Boolean);
    await watch(
      instId,
      Number(values.seconds),
      market,
      hasCredentials ? demoCredentials() : undefined,
    );
    return;
  }
  if (command === 'compare') {
    console.table(await new DemoSession({ market, journal }).compare(instId));
    return;
  }

  const submitting = command === 'place' || command === 'batch';
  if (
    !submitting &&
    command !== 'preview' &&
    !['account', 'status', 'list', 'amend', 'cancel', 'cleanup'].includes(
      command,
    )
  ) {
    throw new Error(USAGE);
  }
  if (
    values.send &&
    !submitting &&
    !['amend', 'cancel', 'cleanup'].includes(command)
  ) {
    throw new Error('--send does not apply to ' + command + '.');
  }

  let lock: string | undefined;
  try {
    const needsCredentials =
      (submitting && values.send) || (!submitting && command !== 'preview');
    const useSwapConfiguration =
      submitting || command === 'preview'
        ? instrumentType(instId) === 'SWAP'
        : false;
    let credentials: APICredentials | undefined;
    if (needsCredentials) {
      credentials = demoCredentials();
    } else if (useSwapConfiguration && process.env.OKX_DEMO_API_KEY) {
      credentials = demoCredentials();
    }
    if (needsCredentials) {
      const path = journal.file + '.lock';
      try {
        closeSync(openSync(path, 'wx', 0o600));
      } catch (error) {
        if (isRecord(error) && error.code === 'EEXIST') {
          throw new Error(
            'Journal is locked: ' + path + '. Stop the other command first.',
          );
        }
        throw error;
      }
      lock = path;
    }
    const session = new DemoSession({ market, journal, credentials });

    if (submitting || command === 'preview') {
      const side = values.side;
      const type = values.type;
      if (side !== 'buy' && side !== 'sell')
        throw new Error('--side must be buy or sell.');
      if (type !== 'limit' && type !== 'post_only' && type !== 'market') {
        throw new Error('--type must be post_only, limit or market.');
      }
      if (command === 'batch' && type === 'market') {
        throw new Error('Use post_only or limit orders for a batch.');
      }
      if (type === 'market' && values.price !== undefined) {
        throw new Error('Do not supply --price with a market order.');
      }
      const orders = await session.prepare({
        instId,
        side,
        type,
        size: values.size,
        price: values.price,
        offsetPercent: values.offset,
        count: command === 'batch' ? Number(values.count) : 1,
        close: values.close,
      });
      console.table(orders);
      if (!values.send) {
        console.log('Preview only. No demo order was sent.');
        return;
      }
      console.log(
        'Saved client order IDs:',
        orders.map((order) => order.clOrdId).join(', '),
      );
      const results = await session.send(orders);
      console.table(results);
      if (results.some((result) => result.status !== 'accepted'))
        process.exitCode = 1;
      return;
    }

    switch (command) {
      case 'account': {
        const account = await session.account(instId);
        console.log({
          accountMode: account.accountMode,
          positionMode: account.positionMode,
          permissions: account.permissions,
        });
        console.table(account.balances);
        console.table(account.positions);
        console.table(account.openOrders);
        break;
      }
      case 'status': {
        const result = await session.status(requiredId(values.id));
        console.log(result.order);
        console.table(result.fills);
        break;
      }
      case 'list': {
        const rows = await session.saved();
        console.table(rows);
        break;
      }
      case 'amend':
      case 'cancel':
      case 'cleanup': {
        if (!values.send) {
          if (command === 'cleanup') {
            console.table(await session.saved());
          } else {
            await journal.find(requiredId(values.id), market);
            console.log((await session.status(requiredId(values.id))).order);
          }
          console.log(
            'Preview only. Add --send to apply the change to OKX demo trading.',
          );
          break;
        }
        if (command === 'amend') {
          console.log(
            await session.amend(
              requiredId(values.id),
              values.price,
              values.size,
            ),
          );
        } else if (command === 'cancel') {
          console.log(await session.cancel(requiredId(values.id)));
        } else {
          const rows = await session.saved(true);
          console.table(rows);
          if (
            rows.some((row) => row.state === 'unknown' || isOpen(row.state))
          ) {
            process.exitCode = 1;
          }
        }
        break;
      }
    }
  } finally {
    if (lock) await unlink(lock);
  }
}

if (
  /^okx-demo-trading\.(ts|mts|js|mjs)$/.test(
    (process.argv[1] ?? '').split(/[\\/]/).pop() ?? '',
  )
) {
  main().then(
    () => process.exit(process.exitCode ?? 0),
    (error: unknown) => {
      console.error('OKX demo command failed:', messageOf(error));
      console.error(
        'Check saved orders with the list or status command before resending.',
      );
      process.exit(1);
    },
  );
}
