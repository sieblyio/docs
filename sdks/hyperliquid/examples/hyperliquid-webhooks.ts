import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { chmodSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  RestClient,
  WebsocketClient,
  type Candle,
  type Trade,
  type UserFill,
  type UserNonFundingLedgerUpdate,
  type WebsocketMessageEvent,
  type WebsocketSubscription,
} from '@siebly/hyperliquid-api';

const eventTypes = [
  'trades',
  'prices',
  'candles',
  'fills',
  'orders',
  'transfers',
  'funding',
] as const;
export type EventType = (typeof eventTypes)[number];

export interface WebhookEvent {
  id: string;
  network: 'mainnet' | 'testnet';
  type: EventType;
  time: number;
  account?: string;
  coin?: string;
  data: unknown;
}

export interface PriceAlert {
  coin: string;
  direction: 'above' | 'below';
  price: number;
}

export interface BridgeOptions {
  testnet: boolean;
  coins: string[];
  accounts: string[];
  events: EventType[];
  minNotional: number;
  alerts: PriceAlert[];
  interval: Candle['i'];
  includeInitial: boolean;
}

const logger = {
  trace() {},
  info() {},
  error(...args: unknown[]) {
    console.error(...args);
  },
};

function hash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function parseAlert(value: string): PriceAlert {
  const parts = value.split(':');
  const price = Number(parts.pop());
  const direction = parts.pop();
  const coin = parts.join(':');
  if (
    !coin ||
    (direction !== 'above' && direction !== 'below') ||
    !Number.isFinite(price) ||
    price <= 0
  ) {
    throw new Error('Use --alert BTC:above:100000 or --alert ETH:below:2000');
  }
  return { coin, direction, price };
}

interface QueueRow {
  seq: number;
  id: string;
  body: string;
  status: string;
  attempts: number;
  next_attempt: number;
  last_error: string | null;
}

// #region queue
export class EventQueue {
  readonly db: DatabaseSync;
  readonly startedAt: number;

  constructor(filename: string, scope: string) {
    this.db = new DatabaseSync(filename);
    if (filename !== ':memory:') chmodSync(filename, 0o600);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        body TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        attempts INTEGER NOT NULL DEFAULT 0,
        next_attempt INTEGER NOT NULL DEFAULT 0,
        last_error TEXT
      );
    `);
    const previous = this.get('scope');
    if (previous !== undefined && previous !== scope) {
      this.db.close();
      throw new Error(
        'This database belongs to another network, destination or set of accounts. Use a different --db.',
      );
    }
    this.set('scope', scope);
    const started = this.get('startedAt');
    this.startedAt = started === undefined ? Date.now() : Number(started);
    this.set('startedAt', String(this.startedAt));
  }

  get(key: string): string | undefined {
    const row = this.db
      .prepare('SELECT value FROM meta WHERE key = ?')
      .get(key);
    return row && typeof row.value === 'string' ? row.value : undefined;
  }

  set(key: string, value: string): void {
    this.db
      .prepare(
        'INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      )
      .run(key, value);
  }

  add(event: WebhookEvent): boolean {
    const result = this.db
      .prepare('INSERT OR IGNORE INTO events(id, body) VALUES (?, ?)')
      .run(event.id, JSON.stringify(event));
    return Number(result.changes) === 1;
  }

  head(): QueueRow | undefined {
    return this.db
      .prepare(
        "SELECT * FROM events WHERE status = 'pending' ORDER BY seq LIMIT 1",
      )
      .get() as QueueRow | undefined;
  }

  counts(): Record<string, number> {
    const counts: Record<string, number> = {
      pending: 0,
      delivered: 0,
      failed: 0,
    };
    for (const row of this.db
      .prepare('SELECT status, COUNT(*) AS count FROM events GROUP BY status')
      .all()) {
      counts[String(row.status)] = Number(row.count);
    }
    return counts;
  }

  failed(): QueueRow[] {
    return this.db
      .prepare("SELECT * FROM events WHERE status = 'failed' ORDER BY seq")
      .all() as unknown as QueueRow[];
  }

  retryFailed(): number {
    return Number(
      this.db
        .prepare(
          "UPDATE events SET status = 'pending', attempts = 0, next_attempt = 0, last_error = NULL WHERE status = 'failed'",
        )
        .run().changes,
    );
  }

  close(): void {
    this.db.close();
  }
}
// #endregion queue

export class HyperliquidEventBridge {
  private readonly prices = new Map<string, number>();
  private readonly candles = new Map<string, Candle>();

  constructor(
    readonly options: BridgeOptions,
    readonly queue: EventQueue,
    readonly onEvent?: (event: WebhookEvent) => void,
  ) {}

  private emit(
    type: EventType,
    key: unknown,
    time: number,
    data: unknown,
    coin?: string,
    account?: string,
    historical = false,
  ): void {
    const o = this.options;
    if (!o.events.includes(type)) return;
    if (
      type !== 'prices' &&
      !historical &&
      !o.includeInitial &&
      time < this.queue.startedAt
    )
      return;
    const network = o.testnet ? 'testnet' : 'mainnet';
    const event: WebhookEvent = {
      id: hash([network, type, account ?? null, key]),
      network,
      type,
      time,
      data,
    };
    if (account !== undefined) event.account = account;
    if (coin !== undefined) event.coin = coin;
    if (historical) {
      this.onEvent?.(event);
    } else if (this.queue.add(event)) {
      this.onEvent?.(event);
    }
  }

  trade(t: Trade, preview = false): void {
    if (!this.options.coins.includes(t.coin)) return;
    const notional = Number((Number(t.px) * Number(t.sz)).toFixed(8));
    if (notional < this.options.minNotional) return;
    this.emit(
      'trades',
      [t.coin, t.time, t.tid],
      t.time,
      {
        side: t.side === 'B' ? 'buy' : 'sell',
        price: t.px,
        size: t.sz,
        notional,
        tradeId: t.tid,
        hash: t.hash,
        buyer: t.users[0],
        seller: t.users[1],
      },
      t.coin,
      undefined,
      preview,
    );
  }

  fill(user: string, f: UserFill, preview = false): void {
    this.emit(
      'fills',
      [f.coin, f.time, f.tid, f.oid, f.side],
      f.time,
      {
        side: f.side === 'B' ? 'buy' : 'sell',
        price: f.px,
        size: f.sz,
        orderId: f.oid,
        tradeId: f.tid,
        direction: f.dir,
        closedPnl: f.closedPnl,
        hash: f.hash,
      },
      f.coin,
      user.toLowerCase(),
      preview,
    );
  }

  transfer(user: string, t: UserNonFundingLedgerUpdate, preview = false): void {
    this.emit(
      'transfers',
      t,
      t.time,
      t,
      undefined,
      user.toLowerCase(),
      preview,
    );
  }

  // #region prices
  price(coin: string, value: string, now = Date.now()): void {
    const current = Number(value);
    if (!Number.isFinite(current) || current <= 0) return;
    const previous = this.prices.get(coin);
    this.prices.set(coin, current);
    if (previous === undefined) return;
    for (const alert of this.options.alerts) {
      if (alert.coin !== coin) continue;
      const crossed =
        alert.direction === 'above'
          ? previous < alert.price && current >= alert.price
          : previous > alert.price && current <= alert.price;
      if (crossed) {
        this.emit(
          'prices',
          [alert, now],
          now,
          {
            direction: alert.direction,
            threshold: alert.price,
            previous,
            price: current,
          },
          coin,
        );
      }
    }
  }
  // #endregion prices

  flushCandles(now = Date.now()): void {
    for (const [coin, candle] of this.candles) {
      if (candle.T >= now) continue;
      this.candles.delete(coin);
      this.sendCandle(candle);
    }
  }

  private sendCandle(c: Candle): void {
    this.emit('candles', [c.s, c.i, c.t], c.T, c, c.s);
  }

  handle(event: WebsocketMessageEvent): void {
    const o = this.options;
    switch (event.channel) {
      case 'trades':
        for (const t of event.data) this.trade(t);
        break;
      case 'allMids':
        for (const [coin, price] of Object.entries(event.data.mids)) {
          if (o.alerts.some((a) => a.coin === coin)) this.price(coin, price);
        }
        break;
      case 'candle': {
        const c = event.data;
        if (c.i !== o.interval || !o.coins.includes(c.s)) break;
        const previous = this.candles.get(c.s);
        if (previous && c.t < previous.t) break;
        if (previous && c.t > previous.t) this.sendCandle(previous);
        this.candles.set(c.s, c);
        break;
      }
      case 'userFills':
        for (const f of event.data.fills) this.fill(event.data.user, f);
        break;
      case 'userHistoricalOrders':
        for (const h of event.data.orderHistory) {
          this.emit(
            'orders',
            [h.order.oid, h.status, h.statusTimestamp, h.order.sz],
            h.statusTimestamp,
            {
              status: h.status,
              orderId: h.order.oid,
              clientOrderId: h.order.cloid ?? null,
              side: h.order.side === 'B' ? 'buy' : 'sell',
              price: h.order.limitPx,
              remainingSize: h.order.sz,
              originalSize: h.order.origSz ?? null,
            },
            h.order.coin,
            event.data.user.toLowerCase(),
          );
        }
        break;
      case 'userNonFundingLedgerUpdates':
        for (const t of event.data.nonFundingLedgerUpdates)
          this.transfer(event.data.user, t);
        break;
      case 'userFundings':
        for (const f of event.data.fundings) {
          this.emit(
            'funding',
            [f.coin, f.time],
            f.time,
            f,
            f.coin,
            event.data.user.toLowerCase(),
          );
        }
        break;
      default:
        break;
    }
  }

  // #region recover
  async recover(rest: RestClient): Promise<void> {
    const o = this.options;
    for (const user of o.accounts) {
      const key = 'cursor:' + user;
      const saved = Number(this.queue.get(key) ?? this.queue.startedAt);
      const until = Date.now();
      if (o.events.includes('fills')) {
        let start = saved;
        while (start <= until) {
          const fills = await rest.getUserFillsByTime({
            user,
            startTime: start,
            endTime: until,
            aggregateByTime: false,
          });
          for (const f of fills) this.fill(user, f);
          if (fills.length < 2000) break;
          const last = Math.max(...fills.map((f) => f.time));
          if (last <= start)
            throw new Error(
              'Fill recovery stopped because a page did not advance',
            );
          start = last;
        }
      }
      if (o.events.includes('transfers')) {
        let start = saved;
        while (start <= until) {
          const updates = await rest.getUserNonFundingLedgerUpdates({
            user,
            startTime: start,
            endTime: until,
          });
          for (const t of updates) this.transfer(user, t);
          if (updates.length < 2000) break;
          const last = Math.max(...updates.map((t) => t.time));
          if (last <= start)
            throw new Error(
              'Transfer recovery stopped because a page did not advance',
            );
          start = last;
        }
      }
      this.queue.set(key, String(until));
    }
    // #endregion recover
  }
}

// #region signatures
export function signWebhook(
  secret: string,
  timestamp: string,
  body: string,
): string {
  return (
    'sha256=' +
    createHmac('sha256', secret)
      .update(timestamp + '.' + body)
      .digest('hex')
  );
}

export function verifyWebhook(
  secret: string,
  timestamp: string | undefined,
  signature: string | undefined,
  body: string,
  now = Date.now(),
): boolean {
  if (!timestamp || !signature || !/^\d+$/.test(timestamp)) return false;
  if (Math.abs(now - Number(timestamp) * 1000) > 5 * 60 * 1000) return false;
  const expected = Buffer.from(signWebhook(secret, timestamp, body));
  const received = Buffer.from(signature);
  return (
    expected.length === received.length && timingSafeEqual(expected, received)
  );
}
// #endregion signatures

export function webhookSecret(): string {
  const secret = process.env.HYPERLIQUID_WEBHOOK_SECRET;
  if (!secret || Buffer.byteLength(secret) < 32) {
    throw new Error(
      'Set HYPERLIQUID_WEBHOOK_SECRET to a random secret of at least 32 bytes',
    );
  }
  return secret;
}

export function destination(value: string | undefined): URL {
  if (!value)
    throw new Error('Set HYPERLIQUID_WEBHOOK_URL to your receiving endpoint');
  const url = new URL(value);
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) {
    throw new Error('Use an HTTPS webhook URL, or HTTP on localhost');
  }
  if (url.username || url.password)
    throw new Error('Do not put credentials in the webhook URL');
  return url;
}

// #region delivery
export class WebhookDelivery {
  private busy: Promise<boolean> | undefined;

  constructor(
    readonly queue: EventQueue,
    readonly url: URL,
    readonly secret: string,
    readonly request: typeof fetch = fetch,
    readonly retryMs = 1000,
  ) {}

  tick(): Promise<boolean> {
    if (!this.busy) {
      this.busy = this.sendNext().finally(() => {
        this.busy = undefined;
      });
    }
    return this.busy;
  }

  private async sendNext(): Promise<boolean> {
    const row = this.queue.head();
    if (!row || row.next_attempt > Date.now()) return false;
    const timestamp = String(Math.floor(Date.now() / 1000));
    const attempts = row.attempts + 1;
    let error: string | undefined;
    let retry = true;
    let delay = this.retryMs * 2 ** (attempts - 1);
    try {
      const response = await this.request(this.url, {
        method: 'POST',
        redirect: 'manual',
        headers: {
          'content-type': 'application/json',
          'x-hyperliquid-event-id': row.id,
          'x-hyperliquid-timestamp': timestamp,
          'x-hyperliquid-signature': signWebhook(
            this.secret,
            timestamp,
            row.body,
          ),
        },
        body: row.body,
        signal: AbortSignal.timeout(10_000),
      });
      await response.body?.cancel();
      if (response.status < 200 || response.status >= 300) {
        error = 'HTTP ' + response.status;
        retry =
          response.status === 408 ||
          response.status === 429 ||
          response.status >= 500;
        const after = response.headers.get('retry-after');
        if (after) {
          const ms = /^\d+$/.test(after)
            ? Number(after) * 1000
            : Date.parse(after) - Date.now();
          if (Number.isFinite(ms))
            delay = Math.max(delay, Math.min(ms, 60_000));
        }
      }
    } catch (e) {
      error = message(e);
    }
    if (error === undefined) {
      this.queue.db
        .prepare(
          "UPDATE events SET status = 'delivered', attempts = ?, last_error = NULL WHERE seq = ?",
        )
        .run(attempts, row.seq);
    } else {
      const status = retry && attempts < 5 ? 'pending' : 'failed';
      this.queue.db
        .prepare(
          'UPDATE events SET status = ?, attempts = ?, next_attempt = ?, last_error = ? WHERE seq = ?',
        )
        .run(status, attempts, Date.now() + delay, error, row.seq);
      console.error(
        JSON.stringify({ eventId: row.id, status, attempts, error }),
      );
    }
    return true;
  }
}
// #endregion delivery

// #region receiver
export function createReceiver(
  secret: string,
  onEvent: (event: WebhookEvent) => void,
): Server {
  const received = new Set<string>();
  return createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/webhook') {
      res.writeHead(404).end();
      return;
    }
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        const buffer = Buffer.from(chunk as Uint8Array);
        size += buffer.length;
        if (size > 256 * 1024) {
          res.writeHead(413).end();
          return;
        }
        chunks.push(buffer);
      }
      const body = Buffer.concat(chunks).toString('utf8');
      const timestamp = req.headers['x-hyperliquid-timestamp'];
      const signature = req.headers['x-hyperliquid-signature'];
      if (
        !verifyWebhook(
          secret,
          typeof timestamp === 'string' ? timestamp : undefined,
          typeof signature === 'string' ? signature : undefined,
          body,
        )
      ) {
        res.writeHead(401).end();
        return;
      }
      const parsed = JSON.parse(body) as Partial<WebhookEvent>;
      if (
        typeof parsed.id !== 'string' ||
        !eventTypes.includes(parsed.type as EventType)
      ) {
        res.writeHead(400).end();
        return;
      }
      const event = parsed as WebhookEvent;
      if (received.has(event.id)) {
        res.writeHead(200).end();
        return;
      }
      onEvent(event);
      received.add(event.id);
      if (received.size > 10_000) {
        const first = received.values().next().value;
        if (first !== undefined) received.delete(first);
      }
      res.writeHead(204).end();
    } catch {
      if (!res.headersSent) res.writeHead(500).end();
    }
  });
}
// #endregion receiver

async function listen(server: Server, port: number): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
  return (server.address() as AddressInfo).port;
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
    server.closeIdleConnections();
  });
}

function list(value: string | undefined): string[] {
  return [
    ...new Set(
      (value ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
}

function positive(value: string, name: string, allowZero = false): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || (!allowZero && n === 0))
    throw new Error('Invalid --' + name);
  return n;
}

async function main(): Promise<void> {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      coins: { type: 'string', default: 'BTC,ETH' },
      accounts: { type: 'string' },
      events: { type: 'string' },
      'min-notional': { type: 'string', default: '10000' },
      alert: { type: 'string', multiple: true },
      interval: { type: 'string', default: '1m' },
      initial: { type: 'boolean', default: false },
      testnet: { type: 'boolean', default: false },
      db: { type: 'string', default: 'hyperliquid-webhooks.sqlite' },
      port: { type: 'string', default: '8787' },
      seconds: { type: 'string', default: '0' },
      help: { type: 'boolean', default: false },
    },
  });
  const command = positionals[0] ?? 'demo';
  if (v.help) {
    console.log(
      'Commands: demo, preview, watch, receiver, status, retry. See the Hyperliquid webhooks guide for options.',
    );
    return;
  }
  if (
    positionals.length > 1 ||
    !['demo', 'preview', 'watch', 'receiver', 'status', 'retry'].includes(
      command,
    )
  ) {
    throw new Error(
      'Unknown command. Use demo, preview, watch, receiver, status or retry.',
    );
  }
  const port = positive(v.port, 'port');
  if (!Number.isInteger(port) || port > 65535)
    throw new Error('Invalid --port');
  const seconds = positive(v.seconds, 'seconds', true);

  if (command === 'receiver') {
    const server = createReceiver(webhookSecret(), (event) =>
      console.log(JSON.stringify(event)),
    );
    await listen(server, port);
    console.error('Listening on http://127.0.0.1:' + port + '/webhook');
    await new Promise<void>((resolve) => {
      process.once('SIGINT', resolve);
      process.once('SIGTERM', resolve);
    });
    await closeServer(server);
    return;
  }

  const testnet = v.testnet;
  const rest = new RestClient({ testnet }, { timeout: 10_000 });
  const accounts = list(
    v.accounts ?? process.env.HYPERLIQUID_ACCOUNT_ADDRESS,
  ).map((a) => a.toLowerCase());
  for (const a of accounts) {
    if (!/^0x[0-9a-f]{40}$/.test(a))
      throw new Error('Invalid account address: ' + a);
  }
  const intervals: Candle['i'][] = [
    '1m',
    '3m',
    '5m',
    '15m',
    '30m',
    '1h',
    '2h',
    '4h',
    '8h',
    '12h',
    '1d',
    '3d',
    '1w',
    '1M',
  ];
  const interval = intervals.find((i) => i === v.interval);
  if (!interval) throw new Error('Unsupported candle interval');

  const alerts: PriceAlert[] = [];
  for (const a of v.alert ?? []) {
    const parsed = parseAlert(a);
    alerts.push({ ...parsed, coin: await rest.nameToCoin(parsed.coin) });
  }
  const coins: string[] = [];
  for (const c of list(v.coins)) coins.push(await rest.nameToCoin(c));
  if (coins.length === 0) throw new Error('Specify at least one coin');

  const defaults: EventType[] = ['trades'];
  if (alerts.length) defaults.push('prices');
  if (accounts.length) defaults.push('fills', 'orders', 'transfers');
  const events: EventType[] = [];
  for (const name of v.events === undefined ? defaults : list(v.events)) {
    const found = eventTypes.find((e) => e === name);
    if (!found) throw new Error('Unknown event type: ' + name);
    events.push(found);
  }
  if (!events.length) throw new Error('Specify at least one event type');
  const accountEvents: EventType[] = [
    'fills',
    'orders',
    'transfers',
    'funding',
  ];
  if (events.some((e) => accountEvents.includes(e)) && !accounts.length) {
    throw new Error('Account events need --accounts with a public address');
  }
  if (events.includes('prices') && !alerts.length)
    throw new Error('Price events need at least one --alert');

  const options: BridgeOptions = {
    testnet,
    coins,
    accounts,
    events,
    minNotional: positive(v['min-notional'], 'min-notional', true),
    alerts,
    interval,
    includeInitial: v.initial,
  };

  if (command === 'status' || command === 'retry') {
    const { existsSync } = await import('node:fs');
    if (!existsSync(v.db)) throw new Error('Database does not exist: ' + v.db);
  }

  const demoReceived: WebhookEvent[] = [];
  let receiver: Server | undefined;
  let url: URL | undefined;
  let secret = '';
  if (command === 'watch') {
    url = destination(process.env.HYPERLIQUID_WEBHOOK_URL);
    secret = webhookSecret();
  } else if (command === 'demo') {
    secret = randomBytes(32).toString('hex');
    receiver = createReceiver(secret, (event) => {
      demoReceived.push(event);
      console.log(JSON.stringify(event));
    });
    const actual = await listen(receiver, 0);
    url = new URL('http://127.0.0.1:' + actual + '/webhook');
  }

  let queue: EventQueue | undefined;
  try {
    const persistent =
      command === 'watch' || command === 'status' || command === 'retry';
    const scope = hash([testnet, [...accounts].sort(), url?.href ?? null]);
    if (command === 'status' || command === 'retry') {
      const db = new DatabaseSync(v.db, { readOnly: command === 'status' });
      try {
        if (command === 'retry') {
          const result = db
            .prepare(
              "UPDATE events SET status = 'pending', attempts = 0, next_attempt = 0, last_error = NULL WHERE status = 'failed'",
            )
            .run();
          console.log(JSON.stringify({ requeued: Number(result.changes) }));
        }
        console.log(
          JSON.stringify({
            counts: db
              .prepare(
                'SELECT status, COUNT(*) AS count FROM events GROUP BY status',
              )
              .all(),
            failed: db
              .prepare(
                "SELECT id, attempts, last_error FROM events WHERE status = 'failed' ORDER BY seq",
              )
              .all(),
          }),
        );
      } finally {
        db.close();
      }
      return;
    }

    queue = new EventQueue(persistent ? v.db : ':memory:', scope);
    const preview: WebhookEvent[] = [];
    const bridge = new HyperliquidEventBridge(
      options,
      queue,
      command === 'preview' ? (e) => preview.push(e) : undefined,
    );

    if (command === 'preview') {
      if (events.includes('trades')) {
        for (const coin of coins) {
          for (const t of await rest.getRecentTrades({ coin }))
            bridge.trade(t, true);
        }
      }
      for (const user of accounts) {
        const since = Date.now() - 24 * 60 * 60 * 1000;
        if (events.includes('fills')) {
          for (const f of await rest.getUserFillsByTime({
            user,
            startTime: since,
          }))
            bridge.fill(user, f, true);
        }
        if (events.includes('transfers')) {
          for (const t of await rest.getUserNonFundingLedgerUpdates({
            user,
            startTime: since,
          }))
            bridge.transfer(user, t, true);
        }
      }
      preview.sort((a, b) => b.time - a.time);
      for (const event of preview) console.log(JSON.stringify(event));
      if (events.includes('prices')) {
        const dexes = [...new Set(alerts.map((a) => dexOf(a.coin)))];
        for (const dex of dexes) {
          const mids = await rest.getAllMids(dex ? { dex } : {});
          for (const a of alerts.filter((item) => dexOf(item.coin) === dex)) {
            console.log(
              JSON.stringify({ alert: a, current: mids[a.coin] ?? null }),
            );
          }
        }
      }
      console.error(
        'Preview read recent trades and the last 24 hours of account fills and transfers. No webhooks were sent.',
      );
      return;
    }

    await stream(
      rest,
      bridge,
      queue,
      url && secret ? new WebhookDelivery(queue, url, secret) : undefined,
      seconds || (command === 'demo' ? 15 : 0),
    );
    if (receiver)
      console.error('Verified demo deliveries:', demoReceived.length);
  } finally {
    queue?.close();
    if (receiver) await closeServer(receiver);
  }
}

function dexOf(coin: string): string {
  return coin.includes(':') ? coin.split(':')[0] ?? '' : '';
}

async function stream(
  rest: RestClient,
  bridge: HyperliquidEventBridge,
  queue: EventQueue,
  delivery: WebhookDelivery | undefined,
  seconds: number,
): Promise<void> {
  const o = bridge.options;
  const ws = new WebsocketClient({ testnet: o.testnet }, logger);
  const subscriptions: WebsocketSubscription[] = [];
  if (o.events.includes('trades')) {
    for (const coin of o.coins) subscriptions.push({ type: 'trades', coin });
  }
  if (o.events.includes('candles')) {
    for (const coin of o.coins)
      subscriptions.push({ type: 'candle', coin, interval: o.interval });
  }
  if (o.events.includes('prices')) {
    for (const dex of new Set(o.alerts.map((a) => dexOf(a.coin)))) {
      subscriptions.push(dex ? { type: 'allMids', dex } : { type: 'allMids' });
    }
  }
  for (const user of o.accounts) {
    if (o.events.includes('fills'))
      subscriptions.push({ type: 'userFills', user, aggregateByTime: false });
    if (o.events.includes('orders'))
      subscriptions.push({ type: 'userHistoricalOrders', user });
    if (o.events.includes('transfers'))
      subscriptions.push({ type: 'userNonFundingLedgerUpdates', user });
    if (o.events.includes('funding'))
      subscriptions.push({ type: 'userFundings', user });
  }

  let stopped = false;
  let stopResolve: () => void = () => {};
  const stoppedPromise = new Promise<void>((resolve) => {
    stopResolve = resolve;
  });
  let fatal: unknown;
  const stop = () => {
    stopped = true;
    stopResolve();
  };
  const fail = (error: unknown) => {
    fatal = error;
    stop();
  };

  let recovery = Promise.resolve();
  const recover = () => {
    recovery = recovery
      .then(async () => {
        if (!stopped) await bridge.recover(rest);
      })
      .catch((error: unknown) => {
        console.error(
          'Account recovery failed; the cursor was not advanced:',
          message(error),
        );
      });
  };

  ws.on('message', (event) => {
    if (stopped) return;
    try {
      bridge.handle(event);
    } catch (error) {
      fail(error);
    }
  });
  ws.on('exception', (event) => console.error('WebSocket error:', event));
  ws.on('reconnected', recover);
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  const timer = seconds ? setTimeout(stop, seconds * 1000) : undefined;

  let deliveryStopped = false;
  const deliveryLoop = (async () => {
    try {
      while (!deliveryStopped) {
        bridge.flushCandles();
        const sent = delivery ? await delivery.tick() : false;
        if (!sent)
          await new Promise<void>((resolve) => setTimeout(resolve, 100));
      }
    } catch (error) {
      fail(error);
    }
  })();

  try {
    await ws.subscribe(subscriptions);
    recover();
    await stoppedPromise;
  } finally {
    stopped = true;
    deliveryStopped = true;
    if (timer) clearTimeout(timer);
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
    ws.closeAll();
    await deliveryLoop;
    await recovery;
  }
  console.error('Queue:', JSON.stringify(queue.counts()));
  if (fatal !== undefined) throw fatal;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((error: unknown) => {
    console.error(message(error));
    process.exitCode = 1;
  });
}
