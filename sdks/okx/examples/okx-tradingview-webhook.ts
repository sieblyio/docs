import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  RestClient,
  type APIMarket,
  type AttachAlgoOrdRequest,
  type Instrument,
  type OrderRequest,
} from 'okx-api';

export type Mode = 'dry-run' | 'demo';
export type Client = Pick<RestClient, 'getInstruments' | 'getTicker' | 'submitOrder' | 'getOrderDetails'>;

export interface Config {
  mode: Mode;
  secret: string;
  instruments: string[];
  maxValue: number;
  journal: string;
}

export interface Alert {
  id: string;
  instrument: string;
  action: 'buy' | 'sell' | 'reduce';
  type: 'market' | 'limit' | 'post_only';
  side?: 'buy' | 'sell';
  value?: string;
  size?: string;
  price?: string;
  takeProfit?: string;
  stopLoss?: string;
  time?: string;
}

export interface RecordEntry {
  clientId: string;
  fingerprint: string;
  receivedAt: string;
  alert: Alert;
  mode: Mode;
  status: 'queued' | 'preview' | 'submitting' | 'accepted' | 'rejected' | 'unknown';
  order?: OrderRequest;
  estimatedValue?: number;
  orderId?: string;
  message?: string;
}

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const scale = 18;
const unit = 10n ** BigInt(scale);

function decimal(value: string | number): bigint {
  const s = String(value);
  // SDK responses may contain more than 18 fractional digits; truncate only excess precision.
  if (!/^\d+(\.\d+)?$/.test(s)) throw new HttpError(422, 'Invalid decimal value.');
  const [whole = '0', fraction = ''] = s.split('.');
  return BigInt(whole) * unit + BigInt(fraction.slice(0, scale).padEnd(scale, '0'));
}

function format(value: bigint): string {
  const whole = value / unit;
  const fraction = (value % unit).toString().padStart(scale, '0').replace(/0+$/, '');
  return fraction ? whole.toString() + '.' + fraction : whole.toString();
}

function floorTo(value: bigint, step: bigint): bigint {
  if (step <= 0n) throw new HttpError(422, 'Invalid instrument increment.');
  return (value / step) * step;
}

function nearest(value: bigint, step: bigint): bigint {
  if (step <= 0n) throw new HttpError(422, 'Invalid instrument increment.');
  return ((value + step / 2n) / step) * step;
}

function hash(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

function matches(value: unknown, secret: string): boolean {
  return typeof value === 'string' && timingSafeEqual(hash(value), hash(secret));
}

export function tradingViewSymbol(instrument: string): string[] {
  const names = [instrument];
  const parts = instrument.split('-');
  if (parts.length === 2) names.push(parts[0] + parts[1]);
  if (parts.length === 3 && parts[2] === 'SWAP') names.push(parts[0] + parts[1] + '.P');
  return names;
}

export function parseAlert(input: unknown, config: Config, now = Date.now()): Alert {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new HttpError(400, 'The alert must be a JSON object.');
  }
  const body = input as Record<string, unknown>;
  if (!matches(body.secret, config.secret)) throw new HttpError(401, 'Invalid webhook secret.');

  const allowed = new Set([
    'secret', 'id', 'symbol', 'action', 'type', 'side', 'value', 'size',
    'price', 'takeProfit', 'stopLoss', 'time',
  ]);
  for (const key of Object.keys(body)) {
    if (!allowed.has(key)) throw new HttpError(400, 'Unknown alert field.');
  }
  if (typeof body.id !== 'string' || !/^[A-Za-z0-9_.:-]{1,100}$/.test(body.id)) {
    throw new HttpError(400, 'id must contain 1 to 100 letters, digits or _ . : - characters.');
  }
  if (typeof body.symbol !== 'string') throw new HttpError(400, 'symbol is required.');
  const symbol = body.symbol.replace(/^OKX:/, '').toUpperCase();
  const instrument = config.instruments.find((item) => tradingViewSymbol(item).includes(symbol));
  if (!instrument) throw new HttpError(400, 'Symbol is not in the instrument allowlist.');

  const action = body.action;
  if (action !== 'buy' && action !== 'sell' && action !== 'reduce') {
    throw new HttpError(400, 'action must be buy, sell or reduce.');
  }
  const type = body.type ?? 'market';
  if (type !== 'market' && type !== 'limit' && type !== 'post_only') {
    throw new HttpError(400, 'type must be market, limit or post_only.');
  }
  const alert: Alert = { id: body.id, instrument, action, type };

  for (const key of ['value', 'size', 'price', 'takeProfit', 'stopLoss'] as const) {
    const value = body[key];
    if (value === undefined) continue;
    if (typeof value !== 'string' || !/^\d{1,12}(\.\d{1,12})?$/.test(value) || decimal(value) <= 0n) {
      throw new HttpError(400, key + ' must be a positive decimal string.');
    }
    alert[key] = value;
  }
  if ((alert.value === undefined) === (alert.size === undefined)) {
    throw new HttpError(400, 'Provide either value in USDT or size, but not both.');
  }
  if (type === 'market' && alert.price !== undefined) {
    throw new HttpError(400, 'Market orders must not include price.');
  }
  if (type !== 'market' && alert.price === undefined) {
    throw new HttpError(400, 'Limit orders require price.');
  }
  if (action === 'reduce') {
    if (!instrument.endsWith('-SWAP')) {
      throw new HttpError(400, 'reduce is available only for perpetual swaps.');
    }
    if (body.side !== 'buy' && body.side !== 'sell') {
      throw new HttpError(400, 'reduce requires side: sell to reduce a long, or buy to reduce a short.');
    }
    if (alert.takeProfit || alert.stopLoss) {
      throw new HttpError(400, 'Reduce orders must not attach take-profit or stop-loss orders.');
    }
    alert.side = body.side;
  } else if (body.side !== undefined) {
    throw new HttpError(400, 'Use side only with reduce.');
  }
  if (body.time !== undefined) {
    if (typeof body.time !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(body.time)) {
      throw new HttpError(400, 'time must be an ISO 8601 timestamp.');
    }
    const time = Date.parse(body.time);
    if (!Number.isFinite(time) || Math.abs(now - time) > 5 * 60 * 1000) {
      throw new HttpError(400, 'Alert time is invalid or more than five minutes from the server time.');
    }
    alert.time = body.time;
  }
  return alert;
}

export async function buildOrder(
  client: Client,
  config: Config,
  alert: Alert,
  clientId: string,
): Promise<{ order: OrderRequest; estimatedValue: number }> {
  const swap = alert.instrument.endsWith('-SWAP');
  const [instruments, tickers] = await Promise.all([
    client.getInstruments({ instType: swap ? 'SWAP' : 'SPOT', instId: alert.instrument }),
    client.getTicker({ instId: alert.instrument }),
  ]);
  const instrument: Instrument | undefined = instruments.find((item) => item.instId === alert.instrument);
  const ticker = tickers.find((item) => item.instId === alert.instrument);
  if (!instrument || instrument.state !== 'live' || !ticker) {
    throw new HttpError(422, 'Instrument is not available for trading.');
  }
  if (swap ? instrument.ctType !== 'linear' || instrument.settleCcy !== 'USDT' : instrument.quoteCcy !== 'USDT') {
    throw new HttpError(422, 'Only USDT Spot pairs and linear USDT perpetual swaps are supported.');
  }

  const side = alert.action === 'reduce' ? alert.side! : alert.action;
  const tick = decimal(instrument.tickSz);
  const lot = decimal(instrument.lotSz);
  const multiplier = swap ? decimal(instrument.ctVal) * decimal(instrument.ctMult || '1') / unit : unit;
  if (multiplier <= 0n) throw new HttpError(422, 'Invalid contract specification.');

  const quoted = alert.type === 'market' ? (side === 'buy' ? ticker.askPx : ticker.bidPx) : alert.price!;
  const price = alert.type === 'market' ? decimal(quoted) : nearest(decimal(quoted), tick);
  if (price <= 0n) throw new HttpError(422, 'No usable price is available.');

  let size: bigint;
  if (alert.size !== undefined) {
    size = floorTo(decimal(alert.size), lot);
  } else {
    const perUnit = price * multiplier / unit;
    if (perUnit <= 0n) throw new HttpError(422, 'Invalid instrument value.');
    size = floorTo(decimal(alert.value!) * unit / perUnit, lot);
  }
  if (size <= 0n || size < decimal(instrument.minSz)) {
    throw new HttpError(422, 'Order is below the minimum size of ' + instrument.minSz + '.');
  }
  const maximum = alert.type === 'market' ? instrument.maxMktSz : instrument.maxLmtSz;
  if (maximum && decimal(maximum) > 0n && size > decimal(maximum)) {
    throw new HttpError(422, 'Order exceeds the instrument maximum size.');
  }
  const estimatedValue = Number(format(size * multiplier / unit * price / unit));
  if (estimatedValue > config.maxValue) {
    throw new HttpError(422, 'Order exceeds the configured maximum value in USDT.');
  }

  const order: OrderRequest = {
    instId: alert.instrument,
    tdMode: swap ? 'cross' : 'cash',
    side,
    ordType: alert.type,
    sz: format(size),
    clOrdId: clientId,
  };
  if (alert.type !== 'market') order.px = format(price);
  if (!swap && alert.type === 'market') order.tgtCcy = 'base_ccy';
  if (swap) order.posSide = 'net';
  if (alert.action === 'reduce') order.reduceOnly = true;

  const attached: AttachAlgoOrdRequest = {};
  if (alert.takeProfit) {
    const tp = nearest(decimal(alert.takeProfit), tick);
    if (tp <= 0n || (side === 'buy' ? tp <= price : tp >= price)) {
      throw new HttpError(422, 'Take-profit price is on the wrong side of the entry price.');
    }
    attached.tpTriggerPx = format(tp);
    attached.tpOrdPx = '-1';
    attached.tpTriggerPxType = 'last';
  }
  if (alert.stopLoss) {
    const sl = nearest(decimal(alert.stopLoss), tick);
    if (sl <= 0n || (side === 'buy' ? sl >= price : sl <= price)) {
      throw new HttpError(422, 'Stop-loss price is on the wrong side of the entry price.');
    }
    attached.slTriggerPx = format(sl);
    attached.slOrdPx = '-1';
    attached.slTriggerPxType = 'last';
  }
  if (attached.tpTriggerPx || attached.slTriggerPx) order.attachAlgoOrds = [attached];
  return { order, estimatedValue };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class WebhookService {
  readonly client: Client;
  readonly config: Config;
  readonly entries = new Map<string, RecordEntry>();
  private queue: Promise<void> = Promise.resolve();
  private pending = 0;
  private storageFailed = false;

  constructor(client: Client, config: Config) {
    this.client = client;
    this.config = config;
    if (config.secret.length < 24) throw new Error('WEBHOOK_SECRET must contain at least 24 characters.');
    if (existsSync(config.journal)) {
      const saved: unknown = JSON.parse(readFileSync(config.journal, 'utf8'));
      if (!Array.isArray(saved)) throw new Error('Invalid webhook journal.');
      for (const entry of saved as RecordEntry[]) {
        if (entry.status === 'submitting') {
          entry.status = 'unknown';
          entry.message = 'The process stopped during submission. Check the order by client ID.';
        } else if (entry.status === 'queued') {
          entry.status = 'rejected';
          entry.message = 'The process stopped before submission. No order was sent.';
        }
        this.entries.set(entry.clientId, entry);
      }
      this.save();
    }
  }

  private save(): void {
    try {
      mkdirSync(dirname(this.config.journal), { recursive: true, mode: 0o700 });
      const temp = this.config.journal + '.' + randomBytes(6).toString('hex') + '.tmp';
      const fd = openSync(temp, 'w', 0o600);
      try {
        writeFileSync(fd, JSON.stringify([...this.entries.values()], null, 2));
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(temp, this.config.journal);
    } catch (error) {
      this.storageFailed = true;
      throw error;
    }
  }

  accept(input: unknown): { status: number; body: unknown } {
    const alert = parseAlert(input, this.config);
    if (this.storageFailed) throw new HttpError(503, 'Journal storage failed. Restart and inspect the journal.');
    const clientId = 'tv' + createHash('sha256')
      .update(this.config.mode + ':' + alert.id).digest('hex').slice(0, 30);
    const fingerprint = createHash('sha256').update(JSON.stringify(alert)).digest('hex');
    const existing = this.entries.get(clientId);
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        throw new HttpError(409, 'This alert id was already used for a different alert.');
      }
      return { status: 200, body: { duplicate: true, clientId, status: existing.status } };
    }
    if (this.pending >= 50) throw new HttpError(503, 'Webhook queue is full.');
    const entry: RecordEntry = {
      clientId,
      fingerprint,
      receivedAt: new Date().toISOString(),
      alert,
      mode: this.config.mode,
      status: 'queued',
    };
    this.entries.set(clientId, entry);
    this.save();
    this.pending++;
    this.queue = this.queue.then(async () => {
      try {
        await this.process(entry);
      } finally {
        this.pending--;
      }
    }).catch((error: unknown) => {
      console.error('Webhook processing failed:', errorText(error));
    });
    return { status: 202, body: { duplicate: false, clientId, status: 'queued' } };
  }

  private async process(entry: RecordEntry): Promise<void> {
    if (this.storageFailed) return;
    try {
      if (entry.alert.time && Date.now() - Date.parse(entry.alert.time) > 5 * 60 * 1000) {
        throw new HttpError(422, 'Alert expired while waiting in the queue.');
      }
      Object.assign(entry, await buildOrder(this.client, this.config, entry.alert, entry.clientId));
    } catch (error) {
      entry.status = 'rejected';
      entry.message = errorText(error);
      this.save();
      return;
    }
    if (this.config.mode === 'dry-run') {
      entry.status = 'preview';
      this.save();
      return;
    }
    if (!entry.order) throw new Error('Order was not prepared.');
    entry.status = 'submitting';
    this.save();
    try {
      const [result] = await this.client.submitOrder(entry.order);
      if (!result) throw new Error('OKX returned no order result.');
      if (String(result.sCode) !== '0') {
        entry.status = 'rejected';
        entry.message = String(result.sCode) + ': ' + result.sMsg;
      } else {
        entry.status = 'accepted';
        entry.orderId = result.ordId;
      }
    } catch (error) {
      entry.status = 'unknown';
      entry.message = errorText(error);
    }
    this.save();
  }

  async idle(): Promise<void> {
    await this.queue;
  }

  async status(clientId: string): Promise<unknown> {
    const entry = this.entries.get(clientId);
    if (!entry) throw new HttpError(404, 'Unknown client order id.');
    if (entry.mode === 'demo' && (entry.status === 'accepted' || entry.status === 'unknown')) {
      const orders = await this.client.getOrderDetails({ instId: entry.alert.instrument, clOrdId: clientId });
      return {
        entry,
        exchange: orders.map((order) => ({
          orderId: order.ordId,
          state: order.state,
          filledSize: order.accFillSz,
          averagePrice: order.avgPx,
        })),
      };
    }
    return { entry };
  }
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request) {
    const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    bytes += data.length;
    if (bytes > 8192) {
      request.resume();
      throw new HttpError(413, 'Request body is too large.');
    }
    chunks.push(data);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    throw new HttpError(400, 'Request body is not valid JSON.');
  }
}

function send(response: ServerResponse, status: number, body: unknown): void {
  if (response.headersSent || response.writableEnded) return;
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  response.end(JSON.stringify(body));
}

export function createWebhookServer(service: WebhookService) {
  const server = createServer(async (request, response) => {
    try {
      if (request.method === 'POST' && request.url === '/webhook/tradingview') {
        const result = service.accept(await readJson(request));
        send(response, result.status, result.body);
        return;
      }
      if (request.method === 'GET' && request.url?.startsWith('/status/')) {
        const authorization = request.headers.authorization ?? '';
        const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
        if (!matches(token, service.config.secret)) throw new HttpError(401, 'Invalid webhook secret.');
        send(response, 200, await service.status(request.url.slice('/status/'.length)));
        return;
      }
      if (request.method === 'GET' && request.url === '/health') {
        send(response, 200, { ok: true, mode: service.config.mode });
        return;
      }
      send(response, 404, { error: 'Not found.' });
    } catch (error) {
      if (error instanceof HttpError) send(response, error.status, { error: error.message });
      else {
        console.error('Webhook request failed:', errorText(error));
        send(response, 500, { error: 'Internal server error.' });
      }
    }
  });
  server.requestTimeout = 10000;
  server.headersTimeout = 10000;
  return server;
}

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error('Set ' + name + '.');
  return value;
}

async function main(): Promise<void> {
  const mode = process.env.OKX_WEBHOOK_MODE ?? 'dry-run';
  if (mode !== 'dry-run' && mode !== 'demo') throw new Error('OKX_WEBHOOK_MODE must be dry-run or demo.');
  const market = (process.env.OKX_MARKET ?? 'GLOBAL') as APIMarket;
  if (!['GLOBAL', 'OPENAPI_GLOBAL', 'EEA', 'US'].includes(market)) throw new Error('Invalid OKX_MARKET.');
  const instruments = (process.env.OKX_INSTRUMENTS ?? 'BTC-USDT,ETH-USDT,BTC-USDT-SWAP,ETH-USDT-SWAP')
    .split(',').map((item) => item.trim().toUpperCase()).filter(Boolean);
  if (!instruments.length || instruments.some((item) => !/^[A-Z0-9]+-USDT(-SWAP)?$/.test(item))) {
    throw new Error('OKX_INSTRUMENTS must list USDT Spot pairs or USDT perpetual swaps.');
  }
  const maxValue = Number(process.env.OKX_MAX_ORDER_VALUE ?? '100');
  if (!Number.isFinite(maxValue) || maxValue <= 0) throw new Error('Invalid OKX_MAX_ORDER_VALUE.');
  const port = Number(process.env.PORT ?? '3000');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT.');

  const client = new RestClient(mode === 'demo'
    ? {
        apiKey: required('OKX_DEMO_API_KEY'),
        apiSecret: required('OKX_DEMO_API_SECRET'),
        apiPass: required('OKX_DEMO_API_PASSPHRASE'),
        demoTrading: true,
        market,
      }
    : { demoTrading: true, market });
  const service = new WebhookService(client, {
    mode,
    secret: required('WEBHOOK_SECRET'),
    instruments,
    maxValue,
    journal: resolve(process.env.WEBHOOK_JOURNAL ?? 'data/okx-tradingview.json'),
  });
  const server = createWebhookServer(service);
  server.listen(port, '127.0.0.1', () => {
    console.log('TradingView OKX webhook listening on 127.0.0.1:' + port + ' (' + mode + ')');
  });
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    server.close(() => {
      void service.idle().then(() => process.exit(0));
    });
    server.closeIdleConnections();
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error: unknown) => {
    console.error(errorText(error));
    process.exitCode = 1;
  });
}
