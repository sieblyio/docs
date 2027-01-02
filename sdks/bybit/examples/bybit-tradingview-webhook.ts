import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  RestClientV5,
  type AccountOrderV5,
  type CancelOrderParamsV5,
  type OrderParamsV5,
  type PositionV5,
  type SpotInstrumentInfoV5,
  type LinearInverseInstrumentInfoV5,
} from 'bybit-api';

export type Mode = 'dry-run' | 'demo' | 'testnet';
export type Client = Pick<
  RestClientV5,
  | 'getInstrumentsInfo'
  | 'getTickers'
  | 'submitOrder'
  | 'cancelOrder'
  | 'getActiveOrders'
  | 'getHistoricOrders'
  | 'getPositionInfo'
>;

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
  action: 'buy' | 'sell' | 'reduce' | 'close' | 'cancel';
  type: 'market' | 'limit' | 'post_only';
  side?: 'buy' | 'sell';
  value?: string;
  size?: string;
  price?: string;
  takeProfit?: string;
  stopLoss?: string;
  closeSide?: 'long' | 'short';
  targetClientId?: string;
  time?: string;
}

export interface RecordEntry {
  clientId: string;
  fingerprint: string;
  receivedAt: string;
  alert: Alert;
  mode: Mode;
  status:
    | 'queued'
    | 'preview'
    | 'submitting'
    | 'accepted'
    | 'rejected'
    | 'unknown';
  order?: OrderParamsV5;
  cancel?: CancelOrderParamsV5;
  estimatedValue?: number;
  orderId?: string;
  message?: string;
}

export type Context = {
  entries: Map<string, RecordEntry>;
  account: Client | undefined;
};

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
  if (!/^\d+(\.\d+)?$/.test(s))
    throw new HttpError(422, 'Invalid decimal value.');
  const [whole = '0', fraction = ''] = s.split('.');
  return (
    BigInt(whole) * unit + BigInt(fraction.slice(0, scale).padEnd(scale, '0'))
  );
}

function format(value: bigint): string {
  const whole = value / unit;
  const fraction = (value % unit)
    .toString()
    .padStart(scale, '0')
    .replace(/0+$/, '');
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
  return (
    typeof value === 'string' && timingSafeEqual(hash(value), hash(secret))
  );
}

function checked<T>(response: {
  retCode: number;
  retMsg: string;
  result: T;
}): T {
  if (response.retCode !== 0) {
    throw new HttpError(
      422,
      'Bybit API error ' + response.retCode + ': ' + response.retMsg,
    );
  }
  return response.result;
}

function marketOf(instrument: string): {
  category: 'spot' | 'linear';
  symbol: string;
} {
  return instrument.endsWith('.P')
    ? { category: 'linear', symbol: instrument.slice(0, -2) }
    : { category: 'spot', symbol: instrument };
}

export function tradingViewSymbol(instrument: string): string[] {
  return [instrument];
}

export function parseAlert(
  input: unknown,
  config: Config,
  now = Date.now(),
): Alert {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new HttpError(400, 'The alert must be a JSON object.');
  }
  const body = input as Record<string, unknown>;
  if (!matches(body.secret, config.secret))
    throw new HttpError(401, 'Invalid webhook secret.');

  const allowed = new Set([
    'secret',
    'id',
    'symbol',
    'action',
    'type',
    'side',
    'value',
    'size',
    'price',
    'takeProfit',
    'stopLoss',
    'closeSide',
    'targetClientId',
    'time',
  ]);
  for (const key of Object.keys(body)) {
    if (!allowed.has(key)) throw new HttpError(400, 'Unknown alert field.');
  }
  if (
    typeof body.id !== 'string' ||
    !/^[A-Za-z0-9_.:-]{1,100}$/.test(body.id)
  ) {
    throw new HttpError(
      400,
      'id must contain 1 to 100 letters, digits or _ . : - characters.',
    );
  }
  if (typeof body.symbol !== 'string')
    throw new HttpError(400, 'symbol is required.');
  const symbol = body.symbol.toUpperCase().replace(/^BYBIT:/, '');
  const instrument = config.instruments.find((item) =>
    tradingViewSymbol(item).includes(symbol),
  );
  if (!instrument)
    throw new HttpError(400, 'Symbol is not in the instrument allowlist.');

  const action = body.action;
  if (
    action !== 'buy' &&
    action !== 'sell' &&
    action !== 'reduce' &&
    action !== 'close' &&
    action !== 'cancel'
  ) {
    throw new HttpError(
      400,
      'action must be buy, sell, reduce, close or cancel.',
    );
  }
  const type = body.type ?? 'market';
  if (type !== 'market' && type !== 'limit' && type !== 'post_only') {
    throw new HttpError(400, 'type must be market, limit or post_only.');
  }
  const linear = marketOf(instrument).category === 'linear';
  const alert: Alert = { id: body.id, instrument, action, type };

  for (const key of [
    'value',
    'size',
    'price',
    'takeProfit',
    'stopLoss',
  ] as const) {
    const value = body[key];
    if (value === undefined) continue;
    if (
      typeof value !== 'string' ||
      !/^\d{1,12}(\.\d{1,12})?$/.test(value) ||
      decimal(value) <= 0n
    ) {
      throw new HttpError(400, key + ' must be a positive decimal string.');
    }
    alert[key] = value;
  }

  if (action === 'close' || action === 'cancel') {
    for (const key of [
      'type',
      'side',
      'value',
      'size',
      'price',
      'takeProfit',
      'stopLoss',
    ]) {
      if (body[key] !== undefined)
        throw new HttpError(400, key + ' is not used with ' + action + '.');
    }
    if (action === 'close') {
      if (!linear)
        throw new HttpError(
          400,
          'close is available only for linear perpetuals.',
        );
      if (body.closeSide !== 'long' && body.closeSide !== 'short') {
        throw new HttpError(400, 'close requires closeSide: long or short.');
      }
      alert.closeSide = body.closeSide;
    } else {
      if (
        typeof body.targetClientId !== 'string' ||
        !/^tv[a-f0-9]{30}$/.test(body.targetClientId)
      ) {
        throw new HttpError(
          400,
          'cancel requires targetClientId from an earlier order.',
        );
      }
      alert.targetClientId = body.targetClientId;
    }
  } else {
    if ((alert.value === undefined) === (alert.size === undefined)) {
      throw new HttpError(
        400,
        'Provide either value in USDT or size in the base currency, but not both.',
      );
    }
    if (type === 'market' && alert.price !== undefined) {
      throw new HttpError(400, 'Market orders must not include price.');
    }
    if (type !== 'market' && alert.price === undefined) {
      throw new HttpError(400, 'Limit orders require price.');
    }
    if (action === 'reduce') {
      if (!linear)
        throw new HttpError(
          400,
          'reduce is available only for linear perpetuals.',
        );
      if (body.side !== 'buy' && body.side !== 'sell') {
        throw new HttpError(
          400,
          'reduce requires side: sell to reduce a long, or buy to reduce a short.',
        );
      }
      if (alert.takeProfit || alert.stopLoss) {
        throw new HttpError(
          400,
          'Reduce orders must not attach take-profit or stop-loss orders.',
        );
      }
      alert.side = body.side;
    } else if (body.side !== undefined) {
      throw new HttpError(400, 'Use side only with reduce.');
    }
    if (!linear && (alert.takeProfit || alert.stopLoss)) {
      throw new HttpError(
        400,
        'This receiver attaches take-profit and stop-loss prices to linear perpetuals only.',
      );
    }
  }
  if (action !== 'close' && body.closeSide !== undefined) {
    throw new HttpError(400, 'Use closeSide only with close.');
  }
  if (action !== 'cancel' && body.targetClientId !== undefined) {
    throw new HttpError(400, 'Use targetClientId only with cancel.');
  }

  if (body.time !== undefined) {
    if (
      typeof body.time !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T/.test(body.time)
    ) {
      throw new HttpError(400, 'time must be an ISO 8601 timestamp.');
    }
    const time = Date.parse(body.time);
    if (!Number.isFinite(time) || Math.abs(now - time) > 5 * 60 * 1000) {
      throw new HttpError(
        400,
        'Alert time is invalid or more than five minutes from the server time.',
      );
    }
    alert.time = body.time;
  }
  return alert;
}

interface Rules {
  tick: bigint;
  lot: bigint;
  minQuantity: bigint;
  minValue: bigint;
  maxQuantity: bigint;
}

async function readRules(client: Client, alert: Alert): Promise<Rules> {
  const market = marketOf(alert.instrument);
  const isMarket = alert.type === 'market';
  const list: (SpotInstrumentInfoV5 | LinearInverseInstrumentInfoV5)[] =
    market.category === 'spot'
      ? checked(
          await client.getInstrumentsInfo({
            category: 'spot',
            symbol: market.symbol,
          }),
        ).list
      : checked(
          await client.getInstrumentsInfo({
            category: 'linear',
            symbol: market.symbol,
          }),
        ).list;
  const instrument = list.find((item) => item.symbol === market.symbol);
  if (!instrument || instrument.status !== 'Trading') {
    throw new HttpError(422, 'Instrument is not available for trading.');
  }
  const tick = decimal(instrument.priceFilter.tickSize);
  if ('basePrecision' in instrument.lotSizeFilter) {
    if (market.category !== 'spot' || instrument.quoteCoin !== 'USDT') {
      throw new HttpError(
        422,
        'Only USDT Spot pairs and linear USDT perpetuals are supported.',
      );
    }
    const lot = instrument.lotSizeFilter;
    return {
      tick,
      lot: decimal(lot.basePrecision),
      minQuantity: decimal(lot.minOrderQty || '0'),
      minValue: decimal(lot.minOrderAmt || '0'),
      maxQuantity: decimal(
        (isMarket ? lot.maxMarketOrderQty : lot.maxLimitOrderQty) ||
          lot.maxOrderQty,
      ),
    };
  }
  if (
    market.category !== 'linear' ||
    !('contractType' in instrument) ||
    instrument.contractType !== 'LinearPerpetual' ||
    !('settleCoin' in instrument) ||
    instrument.settleCoin !== 'USDT'
  ) {
    throw new HttpError(
      422,
      'Only USDT Spot pairs and linear USDT perpetuals are supported.',
    );
  }
  const lot = instrument.lotSizeFilter;
  return {
    tick,
    lot: decimal(lot.qtyStep),
    minQuantity: decimal(lot.minOrderQty),
    minValue: decimal(
      ('minNotionalValue' in lot && lot.minNotionalValue) || '0',
    ),
    maxQuantity: decimal(
      (isMarket && 'maxMktOrderQty' in lot && lot.maxMktOrderQty) ||
        lot.maxOrderQty,
    ),
  };
}

async function readPosition(
  account: Client,
  symbol: string,
): Promise<PositionV5 | undefined> {
  const positions = checked(
    await account.getPositionInfo({ category: 'linear', symbol }),
  ).list.filter((position) => position.symbol === symbol);
  for (const position of positions) {
    if (position.positionIdx !== 0 && Number(position.size) > 0) {
      throw new HttpError(422, 'The receiver supports one-way positions only.');
    }
  }
  return positions.find(
    (position) => position.positionIdx === 0 && Number(position.size) > 0,
  );
}

export async function buildOrder(
  client: Client,
  config: Config,
  alert: Alert,
  clientId: string,
  context: Context,
): Promise<Pick<RecordEntry, 'order' | 'cancel' | 'estimatedValue'>> {
  const market = marketOf(alert.instrument);
  const linear = market.category === 'linear';

  if (alert.action === 'cancel') {
    const target = context.entries.get(alert.targetClientId ?? '');
    if (
      !target ||
      !target.order ||
      target.alert.instrument !== alert.instrument ||
      (target.status !== 'accepted' &&
        target.status !== 'unknown' &&
        !(config.mode === 'dry-run' && target.status === 'preview'))
    ) {
      throw new HttpError(
        422,
        'No matching order from this receiver can be cancelled.',
      );
    }
    return { cancel: { ...market, orderLinkId: target.clientId } };
  }

  if (alert.action === 'close') {
    if (!context.account) {
      throw new HttpError(
        422,
        'Set Bybit API credentials to read the position before previewing a close.',
      );
    }
    const position = await readPosition(context.account, market.symbol);
    if (!position)
      throw new HttpError(422, 'No open position for ' + market.symbol + '.');
    const current =
      position.side === 'Buy'
        ? 'long'
        : position.side === 'Sell'
          ? 'short'
          : undefined;
    if (current !== alert.closeSide) {
      throw new HttpError(
        422,
        'The open position is not ' +
          alert.closeSide +
          '. No closing order was sent.',
      );
    }
    const rules = await readRules(client, alert);
    const size = decimal(position.size);
    if (rules.maxQuantity > 0n && size > rules.maxQuantity) {
      throw new HttpError(
        422,
        'The position exceeds the maximum market order size. Close it with smaller reduce alerts.',
      );
    }
    return {
      order: {
        ...market,
        side: current === 'long' ? 'Sell' : 'Buy',
        orderType: 'Market',
        qty: position.size,
        reduceOnly: true,
        positionIdx: 0,
        orderLinkId: clientId,
      },
    };
  }

  const rules = await readRules(client, alert);
  const tickers: { symbol: string; bid1Price: string; ask1Price: string }[] =
    market.category === 'spot'
      ? checked(
          await client.getTickers({ category: 'spot', symbol: market.symbol }),
        ).list
      : checked(
          await client.getTickers({
            category: 'linear',
            symbol: market.symbol,
          }),
        ).list;
  const ticker = tickers.find((item) => item.symbol === market.symbol);
  if (!ticker)
    throw new HttpError(
      422,
      'No ticker is available for ' + market.symbol + '.',
    );

  const side =
    alert.action === 'reduce' ? alert.side! : (alert.action as 'buy' | 'sell');
  const quoted =
    alert.type === 'market'
      ? side === 'buy'
        ? ticker.ask1Price
        : ticker.bid1Price
      : alert.price!;
  const price =
    alert.type === 'market'
      ? decimal(quoted)
      : nearest(decimal(quoted), rules.tick);
  if (price <= 0n) throw new HttpError(422, 'No usable price is available.');

  let size =
    alert.size !== undefined
      ? floorTo(decimal(alert.size), rules.lot)
      : floorTo((decimal(alert.value!) * unit) / price, rules.lot);

  if (alert.action === 'reduce' && context.account) {
    const position = await readPosition(context.account, market.symbol);
    const expected = side === 'sell' ? 'Buy' : 'Sell';
    if (!position || position.side !== expected) {
      throw new HttpError(422, 'No matching open position to reduce.');
    }
    const open = decimal(position.size);
    if (size > open) size = open;
  }

  if (size <= 0n) throw new HttpError(422, 'Order quantity rounds to zero.');
  if (rules.maxQuantity > 0n && size > rules.maxQuantity) {
    throw new HttpError(422, 'Order exceeds the instrument maximum size.');
  }
  const value = (size * price) / unit;
  if (alert.action !== 'reduce') {
    if (size < rules.minQuantity) {
      throw new HttpError(
        422,
        'Order is below the minimum size of ' + format(rules.minQuantity) + '.',
      );
    }
    if (value < rules.minValue) {
      throw new HttpError(
        422,
        'Order is below the minimum value of ' +
          format(rules.minValue) +
          ' USDT.',
      );
    }
  }
  const estimatedValue = Number(format(value));
  if (estimatedValue > config.maxValue) {
    throw new HttpError(
      422,
      'Order exceeds the configured maximum value in USDT.',
    );
  }

  const order: OrderParamsV5 = {
    ...market,
    side: side === 'buy' ? 'Buy' : 'Sell',
    orderType: alert.type === 'market' ? 'Market' : 'Limit',
    qty: format(size),
    orderLinkId: clientId,
  };
  if (linear) order.positionIdx = 0;
  else order.isLeverage = 0;
  if (alert.type === 'market') {
    if (!linear) order.marketUnit = 'baseCoin';
  } else {
    order.price = format(price);
    order.timeInForce = alert.type === 'post_only' ? 'PostOnly' : 'GTC';
  }
  if (alert.action === 'reduce') order.reduceOnly = true;

  if (alert.takeProfit) {
    const tp = nearest(decimal(alert.takeProfit), rules.tick);
    if (tp <= 0n || (side === 'buy' ? tp <= price : tp >= price)) {
      throw new HttpError(
        422,
        'Take-profit price is on the wrong side of the entry price.',
      );
    }
    order.takeProfit = format(tp);
    order.tpTriggerBy = 'LastPrice';
    order.tpslMode = 'Full';
  }
  if (alert.stopLoss) {
    const sl = nearest(decimal(alert.stopLoss), rules.tick);
    if (sl <= 0n || (side === 'buy' ? sl >= price : sl <= price)) {
      throw new HttpError(
        422,
        'Stop-loss price is on the wrong side of the entry price.',
      );
    }
    order.stopLoss = format(sl);
    order.slTriggerBy = 'LastPrice';
    order.tpslMode = 'Full';
  }
  return { order, estimatedValue };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class WebhookService {
  readonly client: Client;
  readonly config: Config;
  readonly account: Client | undefined;
  readonly entries = new Map<string, RecordEntry>();
  private queue: Promise<void> = Promise.resolve();
  private pending = 0;
  private storageFailed = false;

  constructor(
    client: Client,
    config: Config,
    account: Client | undefined = undefined,
  ) {
    this.client = client;
    this.account = account;
    this.config = config;
    if (config.secret.length < 24)
      throw new Error('WEBHOOK_SECRET must contain at least 24 characters.');
    if (existsSync(config.journal)) {
      const saved: unknown = JSON.parse(readFileSync(config.journal, 'utf8'));
      if (!Array.isArray(saved)) throw new Error('Invalid webhook journal.');
      for (const entry of saved as RecordEntry[]) {
        if (entry.mode !== config.mode)
          throw new Error('The webhook journal belongs to another mode.');
        if (entry.status === 'submitting') {
          entry.status = 'unknown';
          entry.message =
            'The process stopped during submission. Check the order by client ID.';
        } else if (entry.status === 'queued') {
          entry.status = 'rejected';
          entry.message =
            'The process stopped before submission. No order was sent.';
        }
        this.entries.set(entry.clientId, entry);
      }
      this.save();
    }
  }

  private save(): void {
    try {
      mkdirSync(dirname(this.config.journal), { recursive: true, mode: 0o700 });
      const temp =
        this.config.journal + '.' + randomBytes(6).toString('hex') + '.tmp';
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
    if (this.storageFailed)
      throw new HttpError(
        503,
        'Journal storage failed. Restart and inspect the journal.',
      );
    const clientId =
      'tv' +
      createHash('sha256')
        .update(this.config.mode + ':' + alert.id)
        .digest('hex')
        .slice(0, 30);
    const fingerprint = createHash('sha256')
      .update(JSON.stringify(alert))
      .digest('hex');
    const existing = this.entries.get(clientId);
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        throw new HttpError(
          409,
          'This alert id was already used for a different alert.',
        );
      }
      return {
        status: 200,
        body: { duplicate: true, clientId, status: existing.status },
      };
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
    this.queue = this.queue
      .then(async () => {
        try {
          await this.process(entry);
        } finally {
          this.pending--;
        }
      })
      .catch((error: unknown) => {
        console.error('Webhook processing failed:', errorText(error));
      });
    return {
      status: 202,
      body: { duplicate: false, clientId, status: 'queued' },
    };
  }

  private async process(entry: RecordEntry): Promise<void> {
    if (this.storageFailed) return;
    try {
      if (
        entry.alert.time &&
        Date.now() - Date.parse(entry.alert.time) > 5 * 60 * 1000
      ) {
        throw new HttpError(422, 'Alert expired while waiting in the queue.');
      }
      Object.assign(
        entry,
        await buildOrder(
          this.client,
          this.config,
          entry.alert,
          entry.clientId,
          { entries: this.entries, account: this.account },
        ),
      );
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
    if (!this.account || (!entry.order && !entry.cancel))
      throw new Error('Order was not prepared.');
    entry.status = 'submitting';
    this.save();
    try {
      const response = entry.cancel
        ? await this.account.cancelOrder(entry.cancel)
        : await this.account.submitOrder(entry.order!);
      if (
        response.retCode === 10000 ||
        response.retCode === 10016 ||
        response.retCode === 170146
      ) {
        entry.status = 'unknown';
        entry.message = String(response.retCode) + ': ' + response.retMsg;
      } else if (response.retCode !== 0) {
        entry.status = 'rejected';
        entry.message = String(response.retCode) + ': ' + response.retMsg;
      } else {
        entry.status = 'accepted';
        entry.orderId = response.result.orderId;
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
    if (
      entry.mode !== 'dry-run' &&
      this.account &&
      (entry.status === 'accepted' || entry.status === 'unknown')
    ) {
      const query = {
        ...marketOf(entry.alert.instrument),
        orderLinkId: entry.cancel?.orderLinkId ?? clientId,
      };
      let found: AccountOrderV5 | undefined;
      for (const openOnly of [0, 1] as const) {
        found = checked(
          await this.account.getActiveOrders({ ...query, openOnly }),
        ).list.find((order) => order.orderLinkId === query.orderLinkId);
        if (found) break;
      }
      if (!found) {
        found = checked(await this.account.getHistoricOrders(query)).list.find(
          (order) => order.orderLinkId === query.orderLinkId,
        );
      }
      if (!found) {
        for (const orderStatus of [
          'Cancelled',
          'Rejected',
          'Deactivated',
        ] as const) {
          found = checked(
            await this.account.getHistoricOrders({ ...query, orderStatus }),
          ).list.find((order) => order.orderLinkId === query.orderLinkId);
          if (found) break;
        }
      }
      return {
        entry,
        exchange: found
          ? {
              orderId: found.orderId,
              state: found.orderStatus,
              filledSize: found.cumExecQty,
              remainingSize: found.leavesQty,
              averagePrice: found.avgPrice,
              rejectReason: found.rejectReason,
            }
          : null,
      };
    }
    return { entry };
  }
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request) {
    const data = Buffer.isBuffer(chunk)
      ? chunk
      : Buffer.from(chunk as Uint8Array);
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
        const token = authorization.startsWith('Bearer ')
          ? authorization.slice(7)
          : '';
        if (!matches(token, service.config.secret))
          throw new HttpError(401, 'Invalid webhook secret.');
        send(
          response,
          200,
          await service.status(request.url.slice('/status/'.length)),
        );
        return;
      }
      if (request.method === 'GET' && request.url === '/health') {
        send(response, 200, { ok: true, mode: service.config.mode });
        return;
      }
      send(response, 404, { error: 'Not found.' });
    } catch (error) {
      if (error instanceof HttpError)
        send(response, error.status, { error: error.message });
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
  const mode = process.env.BYBIT_WEBHOOK_MODE ?? 'dry-run';
  if (mode !== 'dry-run' && mode !== 'demo' && mode !== 'testnet') {
    throw new Error('BYBIT_WEBHOOK_MODE must be dry-run, demo or testnet.');
  }
  const dryEnvironment = process.env.BYBIT_DRY_RUN_ENV ?? 'testnet';
  if (dryEnvironment !== 'demo' && dryEnvironment !== 'testnet') {
    throw new Error('BYBIT_DRY_RUN_ENV must be demo or testnet.');
  }
  const environment = mode === 'dry-run' ? dryEnvironment : mode;
  const instruments = (
    process.env.BYBIT_INSTRUMENTS ?? 'BTCUSDT,ETHUSDT,BTCUSDT.P,ETHUSDT.P'
  )
    .split(',')
    .map((item) => item.trim().toUpperCase())
    .filter(Boolean);
  if (
    !instruments.length ||
    instruments.some((item) => !/^[A-Z0-9]+USDT(\.P)?$/.test(item))
  ) {
    throw new Error(
      'BYBIT_INSTRUMENTS must list USDT Spot pairs or USDT perpetuals ending in .P.',
    );
  }
  const maxValue = Number(process.env.BYBIT_MAX_ORDER_VALUE ?? '100');
  if (!Number.isFinite(maxValue) || maxValue <= 0)
    throw new Error('Invalid BYBIT_MAX_ORDER_VALUE.');
  const port = Number(process.env.PORT ?? '3000');
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('Invalid PORT.');
  if (process.env.BYBITTRACE)
    throw new Error('Unset BYBITTRACE to keep signed requests out of logs.');

  const connection = {
    testnet: environment === 'testnet',
    demoTrading: environment === 'demo',
    throwExceptions: false,
    enable_time_sync: true,
  };
  const prefix = environment === 'testnet' ? 'BYBIT_TESTNET' : 'BYBIT_DEMO';
  const keyName = prefix + '_API_KEY';
  const secretName = prefix + '_API_SECRET';
  const credentials =
    mode !== 'dry-run' ||
    Boolean(process.env[keyName] || process.env[secretName]);
  const client = new RestClientV5(
    { testnet: environment === 'testnet', throwExceptions: false },
    { timeout: 10_000 },
  );
  const account = credentials
    ? new RestClientV5(
        { ...connection, key: required(keyName), secret: required(secretName) },
        { timeout: 10_000 },
      )
    : undefined;
  const suffix = mode === 'dry-run' ? 'dry-run-' + environment : mode;
  const service = new WebhookService(
    client,
    {
      mode,
      secret: required('WEBHOOK_SECRET'),
      instruments,
      maxValue,
      journal: resolve(
        process.env.WEBHOOK_JOURNAL ??
          'data/bybit-tradingview-' + suffix + '.json',
      ),
    },
    account,
  );
  const server = createWebhookServer(service);
  server.listen(port, '127.0.0.1', () => {
    console.log(
      'TradingView Bybit webhook listening on 127.0.0.1:' +
        port +
        ' (' +
        mode +
        ')',
    );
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

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().catch((error: unknown) => {
    console.error(errorText(error));
    process.exitCode = 1;
  });
}
