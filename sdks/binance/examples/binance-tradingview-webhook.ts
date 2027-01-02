import { createHash, timingSafeEqual } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  MainClient,
  USDMClient,
  type FuturesSymbolFilter,
  type NewFuturesOrderParams,
  type NewSpotOrderParams,
  type OrderSide,
  type RestClientOptions,
  type SymbolFilter,
} from 'binance';

type Market = 'spot' | 'usdm';
type Action = 'buy' | 'sell' | 'close';
type Environment = 'demo' | 'production';

export interface Alert {
  id: string;
  symbol: string;
  action: Action;
  time: number;
  quantity?: string;
  quoteAmount?: string;
}

type State = 'queued' | 'submitting' | 'dry-run' | 'submitted' | 'skipped' | 'failed' | 'unknown';

export interface Entry {
  id: string;
  clientOrderId: string;
  alert: Alert;
  state: State;
  receivedAt: string;
  submittedAt?: string;
  detail?: string;
  order?: Record<string, unknown>;
}

export class AlertError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

const UNIT = 10n ** 18n;

function decimal(value: string | number): bigint {
  const s = typeof value === 'number' ? value.toFixed(18) : value;
  const match = /^(\d+)(?:\.(\d{1,18}))?$/.exec(s);
  if (!match) throw new AlertError('Invalid decimal value.');
  return BigInt(match[1]!) * UNIT + BigInt((match[2] ?? '').padEnd(18, '0'));
}

function format(value: bigint): string {
  const whole = value / UNIT;
  const fraction = (value % UNIT).toString().padStart(18, '0').replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

const MAP = new Map<string, string>();
for (const base of ['BTC', 'ETH', 'SOL']) {
  MAP.set(`${base}USDT`, `${base}USDT`);
}
const FUTURES_MAP = new Map(MAP);
for (const symbol of MAP.keys()) FUTURES_MAP.set(`${symbol}.P`, symbol);
const MARKETS: Record<Market, ReadonlyMap<string, string>> = {
  spot: MAP,
  usdm: FUTURES_MAP,
};

function amount(value: unknown, name: string): string {
  const s = typeof value === 'number' && Number.isFinite(value) ? String(value) : value;
  if (typeof s !== 'string' || !/^\d{1,12}(?:\.\d{1,12})?$/.test(s) || decimal(s) <= 0n) {
    throw new AlertError(`${name} must be a positive decimal number.`);
  }
  return s;
}

export function checkTime(alert: Alert, now = Date.now()): void {
  if (alert.time < now - 120_000) throw new AlertError('The alert is more than two minutes old.');
  if (alert.time > now + 60_000) throw new AlertError('The alert time is in the future.');
}

export function parseAlert(body: string, market: Market): Alert {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new AlertError('The alert must be valid JSON.');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new AlertError('The alert must be a JSON object.');
  }
  const data = parsed as Record<string, unknown>;
  const allowed = new Set([
    'id',
    'exchange',
    'ticker',
    'action',
    'time',
    'quantity',
    'quoteAmount',
  ]);
  for (const key of Object.keys(data)) {
    if (!allowed.has(key)) throw new AlertError(`Unknown field: ${key}.`);
  }
  if (typeof data.id !== 'string' || !/^[A-Za-z0-9_.:-]{1,120}$/.test(data.id)) {
    throw new AlertError('id must contain 1 to 120 letters, digits or _ . : - characters.');
  }
  if (data.exchange !== 'BINANCE') throw new AlertError('exchange must be BINANCE.');
  const symbol = typeof data.ticker === 'string' ? MARKETS[market].get(data.ticker) : undefined;
  if (!symbol) throw new AlertError('ticker is not an allowed market.');
  if (data.action !== 'buy' && data.action !== 'sell' && data.action !== 'close') {
    throw new AlertError('action must be buy, sell or close.');
  }
  if (
    typeof data.time !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(data.time)
  ) {
    throw new AlertError('time must be a UTC ISO 8601 timestamp.');
  }
  const time = Date.parse(data.time);
  if (!Number.isFinite(time)) throw new AlertError('time is not a valid timestamp.');
  const alert: Alert = { id: data.id, symbol, action: data.action, time };
  const hasQuantity = data.quantity !== undefined;
  const hasQuote = data.quoteAmount !== undefined;
  if (data.action === 'close') {
    if (hasQuantity || hasQuote) throw new AlertError('A close alert must not include a size.');
  } else {
    if (hasQuantity === hasQuote) {
      throw new AlertError('Specify either quantity or quoteAmount.');
    }
    if (hasQuantity) alert.quantity = amount(data.quantity, 'quantity');
    if (hasQuote) alert.quoteAmount = amount(data.quoteAmount, 'quoteAmount');
  }
  return alert;
}

export interface Rules {
  symbol: string;
  baseAsset: string;
  quoteAsset: string;
  trading: boolean;
  filters: readonly (SymbolFilter | FuturesSymbolFilter)[];
}

function quantityRules(rules: Rules): { minQty: bigint; maxQty: bigint; stepSize: bigint }[] {
  const marketFilters = rules.filters.filter((f) => f.filterType === 'MARKET_LOT_SIZE');
  const lotFilters = rules.filters.filter((f) => f.filterType === 'LOT_SIZE');
  const result: { minQty: bigint; maxQty: bigint; stepSize: bigint }[] = [];
  for (const f of [...marketFilters, ...lotFilters]) {
    if (f.filterType === 'MARKET_LOT_SIZE' || f.filterType === 'LOT_SIZE') {
      result.push({
        minQty: decimal(f.minQty),
        maxQty: decimal(f.maxQty),
        stepSize: decimal(f.stepSize),
      });
    }
  }
  return result;
}

export function roundQuantity(rules: Rules, requested: bigint, market: Market): bigint {
  const all = quantityRules(rules);
  const marketLot = rules.filters.find((f) => f.filterType === 'MARKET_LOT_SIZE');
  const useMarketOnly =
    market === 'usdm' &&
    marketLot?.filterType === 'MARKET_LOT_SIZE' &&
    decimal(marketLot.stepSize) > 0n;
  const selected = useMarketOnly ? all.slice(0, 1) : all;
  let quantity = requested;
  for (const r of selected) {
    if (r.stepSize > 0n) quantity = (quantity / r.stepSize) * r.stepSize;
  }
  if (quantity <= 0n) throw new AlertError('The quantity rounds down to zero.');
  for (const r of selected) {
    if (r.stepSize > 0n && quantity % r.stepSize !== 0n) {
      throw new AlertError('The quantity does not match the market quantity steps.');
    }
    if (quantity < r.minQty) throw new AlertError('The quantity is below the exchange minimum.');
    if (r.maxQty > 0n && quantity > r.maxQty)
      throw new AlertError('The quantity exceeds the exchange maximum.');
  }
  return quantity;
}

export function checkNotional(
  rules: Rules,
  notional: bigint,
  maxNotional: bigint,
  closing: boolean,
): void {
  if (!closing && notional > maxNotional) {
    throw new AlertError('The order exceeds MAX_ORDER_USDT.');
  }
  for (const f of rules.filters) {
    if (f.filterType === 'MIN_NOTIONAL') {
      if ('notional' in f) {
        if (!closing && notional < decimal(f.notional))
          throw new AlertError('The order is below the exchange minimum notional.');
      } else if (f.applyToMarket && notional < decimal(f.minNotional)) {
        throw new AlertError('The order is below the exchange minimum notional.');
      }
    } else if (f.filterType === 'NOTIONAL') {
      if (f.applyMinToMarket && notional < decimal(f.minNotional)) {
        throw new AlertError('The order is below the exchange minimum notional.');
      }
      if (f.applyMaxToMarket && notional > decimal(f.maxNotional)) {
        throw new AlertError('The order exceeds the exchange maximum notional.');
      }
    }
  }
}

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function json(response: ServerResponse, status: number, data: unknown): void {
  response.writeHead(status, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
  });
  response.end(JSON.stringify(data));
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    size += buffer.length;
    if (size > 4096) throw new HttpError(413, 'The alert body is too large.');
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function choice<T extends string>(name: string, fallback: T, values: readonly T[]): T {
  const value = process.env[name] ?? fallback;
  if ((values as readonly string[]).includes(value)) return value as T;
  throw new Error(`${name} must be one of: ${values.join(', ')}.`);
}

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name} in the server environment.`);
  return value;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function start() {
  const market = choice<Market>('BINANCE_MARKET', 'spot', ['spot', 'usdm']);
  const environment = choice<Environment>('BINANCE_ENV', 'demo', ['demo', 'production']);
  const mode = choice('WEBHOOK_MODE', 'dry-run', ['dry-run', 'live']);
  const live = mode === 'live';
  const token = required('WEBHOOK_TOKEN');
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(token)) {
    throw new Error('WEBHOOK_TOKEN must contain 32 to 128 URL-safe characters.');
  }
  const port = Number(process.env.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid PORT.');
  const maxNotional = decimal(amount(process.env.MAX_ORDER_USDT ?? '100', 'MAX_ORDER_USDT'));
  const maxDailyOrders = Number(process.env.MAX_DAILY_ORDERS ?? 20);
  if (!Number.isInteger(maxDailyOrders) || maxDailyOrders < 1)
    throw new Error('Invalid MAX_DAILY_ORDERS.');

  const options: RestClientOptions = {
    testnet: false,
    demoTrading: environment === 'demo',
    ...(live
      ? {
          api_key: required('BINANCE_API_KEY'),
          api_secret: required('BINANCE_API_SECRET'),
        }
      : {}),
  };
  const spot = new MainClient(options, { timeout: 10_000 });
  const futures = market === 'usdm' ? new USDMClient(options, { timeout: 10_000 }) : undefined;

  const namespace = `${market}-${environment}-${mode}`;
  const journalPath = resolve(process.env.WEBHOOK_JOURNAL ?? `tradingview-${namespace}.json`);
  const stopPath = resolve(process.env.WEBHOOK_STOP_FILE ?? 'tradingview.stop');
  const lockPath = journalPath + '.lock';
  const lock = openSync(lockPath, 'wx', 0o600);
  writeFileSync(lock, String(process.pid));
  closeSync(lock);

  let journal: { namespace: string; entries: Entry[] };
  try {
    if (existsSync(journalPath)) {
      journal = JSON.parse(readFileSync(journalPath, 'utf8')) as typeof journal;
      if (journal.namespace !== namespace || !Array.isArray(journal.entries)) {
        throw new Error('The journal belongs to a different market, environment or mode.');
      }
    } else {
      journal = { namespace, entries: [] };
    }
  } catch (error) {
    unlinkSync(lockPath);
    throw error;
  }

  const entries = new Map(journal.entries.map((entry) => [entry.id, entry]));
  let journalBroken = false;

  function save(): void {
    const temporary = journalPath + '.tmp';
    try {
      const fd = openSync(temporary, 'w', 0o600);
      try {
        writeFileSync(fd, JSON.stringify(journal, null, 2));
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(temporary, journalPath);
      const dir = openSync(resolve(journalPath, '..'), 'r');
      try {
        fsyncSync(dir);
      } finally {
        closeSync(dir);
      }
    } catch (error) {
      journalBroken = true;
      throw error;
    }
  }

  for (const entry of journal.entries) {
    if (entry.state === 'submitting') {
      entry.state = 'unknown';
      entry.detail = 'The process stopped during submission. Check the order on Binance.';
    } else if (entry.state === 'queued') {
      entry.state = 'skipped';
      entry.detail = 'The process stopped before submission.';
    }
  }

  const cache = new Map<string, { rules: Rules; expires: number }>();

  async function getRules(symbol: string): Promise<Rules> {
    const cached = cache.get(symbol);
    if (cached && cached.expires > Date.now()) return cached.rules;
    let rules: Rules;
    if (futures) {
      const info = await futures.getExchangeInfo();
      for (const item of info.symbols) {
        if ([...MARKETS.usdm.values()].includes(item.symbol)) {
          cache.set(item.symbol, {
            expires: Date.now() + 300_000,
            rules: {
              symbol: item.symbol,
              baseAsset: item.baseAsset,
              quoteAsset: item.quoteAsset,
              trading: item.status === 'TRADING',
              filters: item.filters,
            },
          });
        }
      }
      const found = cache.get(symbol);
      if (!found) throw new AlertError('Binance did not return this futures market.');
      return found.rules;
    } else {
      const info = await spot.getExchangeInfo({
        symbol,
        showPermissionSets: false,
      });
      const item = info.symbols.find((s) => s.symbol === symbol);
      if (!item) throw new AlertError('Binance did not return this Spot market.');
      rules = {
        symbol: item.symbol,
        baseAsset: item.baseAsset,
        quoteAsset: item.quoteAsset,
        trading: item.status === 'TRADING' && item.isSpotTradingAllowed,
        filters: item.filters,
      };
    }
    cache.set(symbol, { rules, expires: Date.now() + 300_000 });
    return rules;
  }

  async function processEntry(entry: Entry): Promise<void> {
    const { alert } = entry;
    try {
      if (journalBroken) throw new AlertError('The journal could not be saved.');
      checkTime(alert);
      if (existsSync(stopPath) && alert.action !== 'close') {
        throw new AlertError('Trading is paused by the stop file.');
      }
      const rules = await getRules(alert.symbol);
      if (!rules.trading) throw new AlertError('This market is not open for trading.');

      const ticker = futures
        ? await futures.getSymbolPriceTicker({ symbol: alert.symbol })
        : await spot.getSymbolPriceTicker({ symbol: alert.symbol });
      if (Array.isArray(ticker)) throw new Error('Expected a price for one symbol.');
      const price = decimal(ticker.price);
      if (price <= 0n) throw new Error('Binance returned an invalid price.');

      let side: OrderSide = alert.action === 'buy' ? 'BUY' : 'SELL';
      let closing = alert.action === 'close';
      let requested = 0n;
      let availableBase: bigint | undefined;

      if (futures && live) {
        const positions = await futures.getPositions({ symbol: alert.symbol });
        const nonzero = positions.filter(
          (p) => p.symbol === alert.symbol && Number(p.positionAmt) !== 0,
        );
        if (nonzero.some((p) => p.positionSide !== 'BOTH')) {
          throw new AlertError('This receiver supports one-way futures positions only.');
        }
        const position = nonzero[0]?.positionAmt ?? '0';
        const negative = String(position).startsWith('-');
        const absolute = decimal(String(position).replace(/^-/, ''));
        if (closing) {
          if (absolute === 0n) {
            entry.state = 'skipped';
            entry.detail = 'No open futures position.';
            save();
            return;
          }
          side = negative ? 'BUY' : 'SELL';
          requested = absolute;
        } else if (
          absolute > 0n &&
          ((negative && side === 'BUY') || (!negative && side === 'SELL'))
        ) {
          throw new AlertError('An opposite futures position is open. Send a close alert first.');
        }
      } else if (!futures && live) {
        const account = await spot.getAccountInformation({
          omitZeroBalances: true,
        });
        if (!account.canTrade) throw new AlertError('This Binance account cannot trade.');
        const free = (asset: string): bigint =>
          decimal(account.balances.find((b) => b.asset === asset)?.free ?? '0');
        availableBase = free(rules.baseAsset);
        if (closing) {
          requested = availableBase;
          if (requested === 0n) {
            entry.state = 'skipped';
            entry.detail = 'No free Spot balance to sell.';
            save();
            return;
          }
        }
        if (!closing && side === 'BUY') {
          const needed = alert.quoteAmount
            ? decimal(alert.quoteAmount!)
            : (decimal(alert.quantity!) * price) / UNIT;
          if (free(rules.quoteAsset) < needed)
            throw new AlertError('Insufficient free quote balance.');
        }
      } else if (closing) {
        entry.state = 'dry-run';
        entry.detail = futures
          ? 'A live close alert would close the current one-way futures position with a reduce-only order.'
          : 'A live close alert would sell the entire free Spot balance of the base asset.';
        save();
        return;
      }

      if (!closing) {
        requested = alert.quantity
          ? decimal(alert.quantity)
          : (decimal(alert.quoteAmount!) * UNIT) / price;
      }
      const quantity = roundQuantity(rules, requested, market);
      const notional = (quantity * price) / UNIT;
      checkNotional(rules, notional, maxNotional, closing);
      if (availableBase !== undefined && side === 'SELL' && availableBase < quantity) {
        throw new AlertError('Insufficient free base asset balance.');
      }

      const spotOrder: NewSpotOrderParams<'MARKET'> = {
        symbol: alert.symbol,
        side,
        type: 'MARKET',
        quantity: format(quantity),
        newClientOrderId: entry.clientOrderId,
      };
      const futuresOrder: NewFuturesOrderParams = {
        symbol: alert.symbol,
        side,
        positionSide: 'BOTH',
        type: 'MARKET',
        quantity: Number(format(quantity)),
        newClientOrderId: entry.clientOrderId,
        newOrderRespType: 'RESULT',
        ...(closing ? { reduceOnly: 'true' as const } : {}),
      };
      entry.order = {
        ...(futures ? futuresOrder : spotOrder),
        estimatedPrice: format(price),
        estimatedNotional: format(notional),
      };

      if (!live) {
        entry.state = 'dry-run';
        save();
        return;
      }
      checkTime(alert);
      if (existsSync(stopPath) && !closing)
        throw new AlertError('Trading is paused by the stop file.');

      const today = new Date().toISOString().slice(0, 10);
      const daily = journal.entries.filter(
        (e) => e.submittedAt?.startsWith(today) && e.alert.action !== 'close',
      ).length;
      if (!closing && daily >= maxDailyOrders) {
        throw new AlertError('The daily order limit has been reached.');
      }
      entry.submittedAt = new Date().toISOString();
      entry.state = 'submitting';
      save();
      try {
        const result = futures
          ? await futures.submitNewOrder(futuresOrder)
          : await spot.submitNewOrder(spotOrder);
        entry.state = 'submitted';
        entry.order.exchangeOrder = result;
        save();
      } catch (error) {
        entry.state = 'unknown';
        entry.detail = `Submission or recording failed: ${message(error)}. Check the order before sending another alert.`;
        save();
      }
    } catch (error) {
      if (
        entry.state === 'submitting' ||
        entry.state === 'submitted' ||
        entry.state === 'unknown'
      ) {
        entry.state = 'unknown';
      } else {
        entry.state = 'failed';
      }
      entry.detail = message(error);
      if (!journalBroken) {
        try {
          save();
        } catch (saveError) {
          console.error('Could not save journal:', message(saveError));
        }
      }
    } finally {
      console.log(
        JSON.stringify({
          clientOrderId: entry.clientOrderId,
          state: entry.state,
          detail: entry.detail,
        }),
      );
    }
  }

  let queue: Promise<void> = Promise.resolve();
  let stopping = false;

  function authorised(path: string, prefix: string): string | null {
    if (!path.startsWith(prefix)) return null;
    const rest = path.slice(prefix.length);
    const slash = rest.indexOf('/');
    const candidate = slash === -1 ? rest : rest.slice(0, slash);
    const a = createHash('sha256').update(candidate).digest();
    const b = createHash('sha256').update(token).digest();
    return timingSafeEqual(a, b) ? (slash === -1 ? '' : rest.slice(slash)) : null;
  }

  const server = createServer(async (request, response) => {
    try {
      const path = (request.url ?? '').split('?')[0] ?? '';
      const webhook = authorised(path, '/webhook/');
      const status = authorised(path, '/status/');

      if (request.method === 'POST' && webhook === '') {
        if (stopping || journalBroken) throw new HttpError(503, 'The receiver is unavailable.');
        const alert = parseAlert(await readBody(request), market);
        if (stopping || journalBroken) throw new HttpError(503, 'The receiver is unavailable.');
        const previous = entries.get(alert.id);
        if (previous) {
          if (JSON.stringify(previous.alert) !== JSON.stringify(alert)) {
            throw new HttpError(409, 'This alert id was already used for a different message.');
          }
          json(response, 200, {
            status: 'duplicate',
            clientOrderId: previous.clientOrderId,
            state: previous.state,
          });
          return;
        }
        checkTime(alert);
        if (existsSync(stopPath) && alert.action !== 'close') {
          throw new HttpError(503, 'Trading is paused by the stop file.');
        }
        const pending = journal.entries.filter(
          (e) => e.state === 'queued' || e.state === 'submitting',
        ).length;
        if (pending >= 50) throw new HttpError(503, 'The alert queue is full.');
        if (journal.entries.length >= 10_000) {
          throw new HttpError(503, 'The journal is full. Archive it before accepting more alerts.');
        }
        const entry: Entry = {
          id: alert.id,
          clientOrderId:
            'tv-' +
            createHash('sha256')
              .update(namespace + ':' + alert.id)
              .digest('hex')
              .slice(0, 32),
          alert,
          state: 'queued',
          receivedAt: new Date().toISOString(),
        };
        entries.set(alert.id, entry);
        journal.entries.push(entry);
        save();
        queue = queue.then(() => processEntry(entry));
        json(response, 202, {
          status: 'accepted',
          clientOrderId: entry.clientOrderId,
          market,
          environment,
          mode,
        });
        return;
      }

      if (request.method === 'GET' && status !== null && /^\/tv-[a-f0-9]{32}$/.test(status)) {
        const entry = journal.entries.find((e) => e.clientOrderId === status.slice(1));
        if (!entry) throw new HttpError(404, 'Not found.');
        if (live && entry.submittedAt && entry.state !== 'submitting') {
          const query = {
            symbol: entry.alert.symbol,
            origClientOrderId: entry.clientOrderId,
          };
          const order = futures ? await futures.getOrder(query) : await spot.getOrder(query);
          json(response, 200, {
            entry,
            exchangeOrder: {
              orderId: order.orderId,
              status: order.status,
              executedQty: order.executedQty,
              origQty: order.origQty,
            },
          });
          return;
        }
        json(response, 200, { entry });
        return;
      }
      throw new HttpError(404, 'Not found.');
    } catch (error) {
      if (error instanceof HttpError || error instanceof AlertError) {
        if (error instanceof HttpError && error.status === 413)
          response.setHeader('Connection', 'close');
        if (!response.headersSent) json(response, error.status, { error: error.message });
      } else {
        console.error('Request failed:', message(error));
        if (!response.headersSent)
          json(response, 500, { error: 'The request could not be completed.' });
      }
    }
  });
  server.requestTimeout = 10_000;
  server.headersTimeout = 10_000;

  try {
    save();
    await new Promise<void>((done, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => {
        server.off('error', reject);
        done();
      });
    });
  } catch (error) {
    unlinkSync(lockPath);
    throw error;
  }
  console.log(
    `TradingView receiver: ${market}, ${environment}, ${mode}. Listening on ${JSON.stringify(server.address())}.`,
  );

  async function shutdown(): Promise<void> {
    if (stopping) return;
    stopping = true;
    await new Promise<void>((done) => server.close(() => done()));
    await queue;
    unlinkSync(lockPath);
  }
  return { server, shutdown };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  start()
    .then(({ shutdown }) => {
      const stop = () => {
        shutdown().catch((error: unknown) => {
          console.error(message(error));
          process.exitCode = 1;
        });
      };
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
    })
    .catch((error: unknown) => {
      console.error(message(error));
      process.exitCode = 1;
    });
}
