import { createHash, timingSafeEqual } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  RestClient,
  type CancelResponseData,
  type ExchangeResponse,
  type FrontendOpenOrder,
  type OrderResponseData,
  type OrderSide,
  type OrderWireInput,
  type ResolvedAsset,
  type SubmitMarketOrderRequest,
} from '@siebly/hyperliquid-api';

const defaultSymbols: Record<string, string> = {
  BTC: 'BTC',
  BTCUSDC: 'BTC',
  BTCUSD: 'BTC',
  ETH: 'ETH',
  ETHUSDC: 'ETH',
  ETHUSD: 'ETH',
  SOL: 'SOL',
  SOLUSDC: 'SOL',
  'HYPE/USDC': 'HYPE/USDC',
  HYPESPOT: 'HYPE/USDC',
  'PURR/USDC': 'PURR/USDC',
};

export interface Config {
  secret: string;
  live: boolean;
  testnet: boolean;
  accountAddress?: string;
  privateKey?: string;
  symbols: Map<string, string>;
  journal: string;
  maxNotional: number;
  slippage: number;
  maxAgeMs: number;
}

const actions = ['long', 'short', 'flat', 'buy', 'sell', 'cancel'] as const;
type Action = (typeof actions)[number];

export interface Alert {
  id: string;
  ticker: string;
  action: Action;
  time: string;
  size?: string;
  value?: string;
  orderType: 'market' | 'limit' | 'post_only';
  price?: string;
  stopLossPercent?: string;
  takeProfitPercent?: string;
}

interface Protection {
  stopLoss?: string;
  takeProfit?: string;
  ids: string[];
}

interface OwnedOrder {
  market: string;
  clientOrderId: string;
  kind: 'limit' | 'protection';
}

interface PlannedOrder extends SubmitMarketOrderRequest {
  limitPrice: string;
  timeInForce: 'Ioc' | 'Gtc' | 'Alo';
}

interface PlannedExit {
  clientOrderId: string;
  side: OrderSide;
  size: string;
  triggerPrice: string;
  limitPrice: string;
  kind: 'sl' | 'tp';
}

export interface Plan {
  market: string;
  kind: ResolvedAsset['kind'];
  assetId: number;
  current: string;
  target: string;
  mid: string;
  simulatedAccount: boolean;
  orders: PlannedOrder[];
  cancel: Array<{ oid: number; cloid: string; kind: OwnedOrder['kind'] }>;
  protection: PlannedExit[];
  replaceProtection: boolean;
}

interface RecordEntry {
  key: string;
  fingerprint: string;
  alert: Alert;
  state:
    | 'queued'
    | 'processing'
    | 'dry-run'
    | 'completed'
    | 'no-change'
    | 'failed'
    | 'review'
    | 'skipped';
  receivedAt: string;
  finishedAt?: string;
  plan?: Plan;
  results: unknown[];
  error?: string;
}

interface Journal {
  entries: Record<string, RecordEntry>;
  owned: Record<string, OwnedOrder>;
  protection: Record<string, Protection>;
  paused: boolean;
}

class InputError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function cloid(key: string, leg: string): string {
  return '0x' + hash(key + ':' + leg).slice(0, 32);
}

function equal(a: string, b: string): boolean {
  return timingSafeEqual(
    createHash('sha256').update(a).digest(),
    createHash('sha256').update(b).digest(),
  );
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function option(value: string | undefined, name: string, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new Error(name + ' must be true or false.');
}

function positiveOption(value: string | undefined, fallback: number, name: string): number {
  const n = value === undefined ? fallback : Number(value);
  if (!Number.isFinite(n) || n <= 0) throw new Error(name + ' must be a positive number.');
  return n;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const secret = env.WEBHOOK_SECRET ?? '';
  if (secret.length < 24) throw new Error('Set WEBHOOK_SECRET to at least 24 random characters.');
  const live = !option(env.WEBHOOK_DRY_RUN, 'WEBHOOK_DRY_RUN', true);
  const testnet = option(env.HYPERLIQUID_TESTNET, 'HYPERLIQUID_TESTNET', true);
  const accountAddress = env.HYPERLIQUID_ACCOUNT_ADDRESS;
  const privateKey = env.HYPERLIQUID_API_WALLET_KEY;
  if (accountAddress !== undefined && !/^0x[0-9a-fA-F]{40}$/.test(accountAddress)) {
    throw new Error('HYPERLIQUID_ACCOUNT_ADDRESS must be the master account address.');
  }
  if (live && (!accountAddress || !privateKey)) {
    throw new Error('Live orders need HYPERLIQUID_ACCOUNT_ADDRESS and HYPERLIQUID_API_WALLET_KEY.');
  }
  const mapping: unknown = env.TRADINGVIEW_SYMBOLS
    ? JSON.parse(env.TRADINGVIEW_SYMBOLS)
    : defaultSymbols;
  if (!object(mapping) || Object.keys(mapping).length === 0) {
    throw new Error('TRADINGVIEW_SYMBOLS must be a non-empty JSON object.');
  }
  const symbols = new Map<string, string>();
  for (const [ticker, market] of Object.entries(mapping)) {
    if (!ticker || typeof market !== 'string' || !market.trim()) {
      throw new Error('Each TRADINGVIEW_SYMBOLS entry must map a ticker to a Hyperliquid market.');
    }
    symbols.set(ticker, market);
  }
  const slippage = positiveOption(env.MAX_SLIPPAGE, 0.005, 'MAX_SLIPPAGE');
  if (slippage > 0.05) throw new Error('MAX_SLIPPAGE must be no greater than 0.05.');
  const scope = (testnet ? 'testnet' : 'mainnet') + '-' + (live ? 'live' : 'dry-run');
  const journal =
    env.WEBHOOK_JOURNAL ??
    'hyperliquid-tradingview-' +
      scope +
      (accountAddress ? '-' + accountAddress.toLowerCase() : '') +
      '.json';
  return {
    secret,
    live,
    testnet,
    symbols,
    journal,
    slippage,
    maxNotional: positiveOption(env.MAX_NOTIONAL, 1000, 'MAX_NOTIONAL'),
    maxAgeMs: positiveOption(env.MAX_ALERT_AGE_SECONDS, 300, 'MAX_ALERT_AGE_SECONDS') * 1000,
    ...(accountAddress ? { accountAddress } : {}),
    ...(live && privateKey ? { privateKey } : {}),
  };
}

const SCALE = 100_000_000n;

function decimal(value: string): bigint {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value);
  if (!match) throw new Error('Invalid decimal value: ' + value);
  const fraction = match[3] ?? '';
  if (fraction.slice(8).replace(/0/g, '') !== '') {
    throw new Error('Decimal value has more than eight decimal places: ' + value);
  }
  const result = BigInt(match[2]!) * SCALE + BigInt(fraction.slice(0, 8).padEnd(8, '0'));
  return match[1] ? -result : result;
}

function format(value: bigint): string {
  const negative = value < 0n;
  const absolute = negative ? -value : value;
  const fraction = (absolute % SCALE).toString().padStart(8, '0').replace(/0+$/, '');
  return (negative ? '-' : '') + (absolute / SCALE).toString() + (fraction ? '.' + fraction : '');
}

function abs(value: bigint): bigint {
  return value < 0n ? -value : value;
}

function floor(value: bigint, digits: number): bigint {
  const step = 10n ** BigInt(8 - digits);
  return (value / step) * step;
}

function fromNumber(value: number): bigint {
  if (!Number.isFinite(value) || value < 0) throw new InputError('Calculated amount is invalid.');
  return BigInt(Math.floor(value * Number(SCALE) + 1e-5));
}

function clean(value: string): string {
  return value.includes('.') ? value.replace(/0+$/, '').replace(/\.$/, '') : value;
}

function priceText(value: number, asset: ResolvedAsset): string {
  if (!Number.isFinite(value) || value <= 0 || asset.szDecimals === undefined) {
    throw new InputError('Cannot calculate a valid price for ' + asset.canonicalName + '.');
  }
  const digits = (asset.kind === 'spot' ? 8 : 6) - asset.szDecimals;
  const result = clean(Number(value.toPrecision(5)).toFixed(digits));
  if (Number(result) <= 0)
    throw new InputError('Price rounds to zero for ' + asset.canonicalName + '.');
  return result;
}

function validLimitPrice(value: string, asset: ResolvedAsset): string {
  const n = Number(value);
  if (asset.szDecimals === undefined) throw new InputError('Market precision is unavailable.');
  if (Number.isInteger(n)) return clean(value);
  const digits = (asset.kind === 'spot' ? 8 : 6) - asset.szDecimals;
  const normalised = clean(value);
  const fraction = normalised.split('.')[1] ?? '';
  const significant = normalised.replace('.', '').replace(/^0+/, '').length;
  if (fraction.length > digits || significant > 5) {
    throw new InputError(
      'price exceeds Hyperliquid precision; nearest valid price is ' + priceText(n, asset) + '.',
    );
  }
  return normalised;
}

function amount(data: Record<string, unknown>, field: string): string | undefined {
  const value = data[field];
  if (value === undefined) return undefined;
  if (
    typeof value !== 'string' ||
    !/^(?:0|[1-9]\d{0,11})(?:\.\d{1,8})?$/.test(value) ||
    Number(value) <= 0
  ) {
    throw new InputError(
      field + ' must be a positive decimal string with up to eight decimal places.',
    );
  }
  return clean(value);
}

function fresh(alert: Alert, config: Config): void {
  const age = Date.now() - Date.parse(alert.time);
  if (age > config.maxAgeMs || age < -60_000) {
    throw new InputError('Alert time is expired or more than 60 seconds ahead of the server.');
  }
}

export function parseAlert(data: unknown, config: Config): Alert {
  if (!object(data)) throw new InputError('The alert must be a JSON object.');
  if (typeof data.secret !== 'string' || !equal(data.secret, config.secret)) {
    throw new InputError('Invalid webhook secret.', 401);
  }
  const allowed = new Set([
    'secret',
    'id',
    'ticker',
    'action',
    'time',
    'size',
    'value',
    'orderType',
    'price',
    'stopLossPercent',
    'takeProfitPercent',
  ]);
  for (const key of Object.keys(data)) {
    if (!allowed.has(key)) throw new InputError('Unknown alert field: ' + key + '.');
  }
  const { id, ticker, action, time } = data;
  if (typeof id !== 'string' || !/^[A-Za-z0-9_.:-]{1,120}$/.test(id)) {
    throw new InputError('id must contain 1 to 120 letters, digits or _ . : - characters.');
  }
  if (typeof ticker !== 'string' || !config.symbols.has(ticker)) {
    throw new InputError('ticker is not mapped in TRADINGVIEW_SYMBOLS.');
  }
  if (typeof action !== 'string' || !(actions as readonly string[]).includes(action)) {
    throw new InputError('action must be long, short, flat, buy, sell or cancel.');
  }
  if (
    typeof time !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(time) ||
    !Number.isFinite(Date.parse(time))
  ) {
    throw new InputError('time must be a UTC timestamp; use the TradingView timenow placeholder.');
  }
  const size = amount(data, 'size');
  const value = amount(data, 'value');
  const price = amount(data, 'price');
  const stopLossPercent = amount(data, 'stopLossPercent');
  const takeProfitPercent = amount(data, 'takeProfitPercent');
  const orderType = data.orderType ?? 'market';
  if (orderType !== 'market' && orderType !== 'limit' && orderType !== 'post_only') {
    throw new InputError('orderType must be market, limit or post_only.');
  }
  if (action === 'flat' || action === 'cancel') {
    if (size || value || price || orderType !== 'market') {
      throw new InputError(action + ' does not accept size, price or protective exit fields.');
    }
  } else if (Boolean(size) === Boolean(value)) {
    throw new InputError('Supply exactly one of size or value.');
  }
  if ((orderType === 'market') === Boolean(price)) {
    throw new InputError(
      'price is required for limit and post_only orders and omitted for market orders.',
    );
  }
  if (orderType !== 'market' && (stopLossPercent || takeProfitPercent)) {
    throw new InputError('Protective exits in this receiver require a market order.');
  }
  for (const [name, percent] of [
    ['stopLossPercent', stopLossPercent],
    ['takeProfitPercent', takeProfitPercent],
  ]) {
    if (
      percent &&
      Number(percent) >= (action === 'long' && name === 'takeProfitPercent' ? 1000 : 100)
    ) {
      throw new InputError(name + ' is too large.');
    }
  }
  return {
    id,
    ticker,
    action: action as Action,
    time,
    orderType,
    ...(size ? { size } : {}),
    ...(value ? { value } : {}),
    ...(price ? { price } : {}),
    ...(stopLossPercent && action !== 'flat' && action !== 'cancel' ? { stopLossPercent } : {}),
    ...(takeProfitPercent && action !== 'flat' && action !== 'cancel' ? { takeProfitPercent } : {}),
  };
}

interface MarketState {
  current: bigint;
  available: bigint;
  held: bigint;
  spot?: {
    base: string;
    quote: string;
    quoteAvailable: bigint;
  };
}

export async function createReceiver(config: Config, injected?: RestClient) {
  const client =
    injected ??
    new RestClient({
      testnet: config.testnet,
      ...(config.accountAddress ? { accountAddress: config.accountAddress } : {}),
      ...(config.live && config.privateKey ? { privateKey: config.privateKey } : {}),
    });
  const journalPath = resolve(config.journal);
  mkdirSync(dirname(journalPath), { recursive: true });
  const lockPath = journalPath + '.lock';
  try {
    const fd = openSync(lockPath, 'wx', 0o600);
    writeFileSync(fd, String(process.pid));
    closeSync(fd);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    const pid = Number(readFileSync(lockPath, 'utf8'));
    if (!Number.isSafeInteger(pid) || pid <= 0)
      throw new Error('Invalid journal lock: ' + lockPath);
    try {
      process.kill(pid, 0);
      throw new Error('Another receiver is using ' + journalPath);
    } catch (probe) {
      if ((probe as NodeJS.ErrnoException).code !== 'ESRCH') throw probe;
    }
    unlinkSync(lockPath);
    const fd = openSync(lockPath, 'wx', 0o600);
    writeFileSync(fd, String(process.pid));
    closeSync(fd);
  }

  let journal: Journal;
  function save(): void {
    const temporary = journalPath + '.tmp';
    const fd = openSync(temporary, 'w', 0o600);
    try {
      writeFileSync(fd, JSON.stringify(journal, null, 2));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temporary, journalPath);
  }
  try {
    journal = existsSync(journalPath)
      ? (JSON.parse(readFileSync(journalPath, 'utf8')) as Journal)
      : { entries: {}, owned: {}, protection: {}, paused: false };
    // A custom journal path must not mix networks, accounts or operating modes.
    const scope = JSON.stringify({
      testnet: config.testnet,
      live: config.live,
      account: config.accountAddress?.toLowerCase() ?? null,
    });
    const stored = journal as Journal & { scope?: string };
    if (stored.scope !== undefined && stored.scope !== scope) {
      throw new Error('The journal belongs to another network, account or operating mode.');
    }
    stored.scope = scope;
    for (const entry of Object.values(journal.entries)) {
      if (entry.state === 'queued' || entry.state === 'processing') {
        entry.state = config.live ? 'review' : 'failed';
        entry.error = 'Receiver stopped before this alert finished. It will not be resubmitted.';
        if (config.live) journal.paused = true;
      }
    }
    save();
  } catch (error) {
    unlinkSync(lockPath);
    throw error;
  }

  const user = config.accountAddress;
  const account = user ? { user } : {};

  async function readMarket(asset: ResolvedAsset): Promise<MarketState> {
    const market = asset.canonicalName;
    if (asset.kind === 'spot') {
      const metadata = await client.getSpotMetadata();
      const pair = metadata.universe.find((p) => p.name === market);
      const base = metadata.tokens.find((t) => t.index === pair?.tokens[0]);
      const quote = metadata.tokens.find((t) => t.index === pair?.tokens[1]);
      if (!base || !quote) throw new Error('Spot metadata is unavailable for ' + market + '.');
      if (quote.name !== 'USDC')
        throw new InputError('This receiver supports Spot pairs quoted in USDC.');
      const balances = user ? (await client.getSpotBalances(account)).balances : [];
      const b = balances.find((item) => item.token === base.index);
      const q = balances.find((item) => item.token === quote.index);
      const current = decimal(b?.total ?? '0');
      const held = decimal(b?.hold ?? '0');
      return {
        current,
        held,
        available: current - held,
        spot: {
          base: base.name,
          quote: quote.name,
          quoteAvailable: decimal(q?.total ?? '0') - decimal(q?.hold ?? '0'),
        },
      };
    }
    const dex = asset.kind === 'hip3' ? market.split(':')[0]! : undefined;
    const state = user
      ? await client.getPerpAccountSummary({
          ...account,
          ...(dex ? { dex } : {}),
        })
      : undefined;
    const current = decimal(
      state?.assetPositions.find((p) => p.position.coin === market)?.position.szi ?? '0',
    );
    return { current, available: abs(current), held: 0n };
  }

  async function openOrders(asset: ResolvedAsset): Promise<FrontendOpenOrder[]> {
    if (!user || !config.live) return [];
    const dex = asset.kind === 'hip3' ? asset.canonicalName.split(':')[0]! : undefined;
    const orders = await client.getFrontendOpenOrders({
      ...account,
      ...(dex ? { dex } : {}),
    });
    const flatten = (items: FrontendOpenOrder[]): FrontendOpenOrder[] =>
      items.flatMap((item) => [item, ...flatten(item.children ?? [])]);
    return flatten(orders).filter((order) => order.coin === asset.canonicalName);
  }

  function exits(
    key: string,
    asset: ResolvedAsset,
    target: bigint,
    stopLoss?: string,
    takeProfit?: string,
  ): PlannedExit[] {
    if (target === 0n) return [];
    const long = target > 0n;
    const result: PlannedExit[] = [];
    for (const [kind, triggerPrice] of [
      ['sl', stopLoss],
      ['tp', takeProfit],
    ] as const) {
      if (!triggerPrice) continue;
      result.push({
        clientOrderId: cloid(key, kind),
        side: long ? 'sell' : 'buy',
        size: format(abs(target)),
        triggerPrice,
        limitPrice: priceText(Number(triggerPrice) * (long ? 0.9 : 1.1), asset),
        kind,
      });
    }
    return result;
  }

  async function plan(entry: RecordEntry): Promise<Plan> {
    const { alert, key } = entry;
    const symbol = config.symbols.get(alert.ticker)!;
    const asset = await client.resolveAsset(symbol);
    if (asset.kind === 'outcome' || asset.szDecimals === undefined) {
      throw new InputError('Use a perpetual, HIP-3 or Spot market.');
    }
    const market = asset.canonicalName;
    const spot = asset.kind === 'spot';
    const digits = asset.szDecimals;
    const dex = asset.kind === 'hip3' ? market.split(':')[0]! : undefined;
    if (spot && alert.action === 'short')
      throw new InputError('Spot markets do not support short positions.');
    if (!spot && (alert.action === 'buy' || alert.action === 'sell')) {
      throw new InputError(
        'Use long, short or flat for perpetual markets. buy and sell are for Spot.',
      );
    }
    if (spot && (alert.stopLossPercent || alert.takeProfitPercent)) {
      throw new InputError('Protective exits in this receiver support perpetual markets only.');
    }
    const open = await openOrders(asset);
    const owned = open.flatMap((order) => {
      const tracked = order.cloid ? journal.owned[order.cloid] : undefined;
      return tracked && tracked.market === market && order.cloid
        ? [{ oid: order.oid, cloid: order.cloid, kind: tracked.kind }]
        : [];
    });
    const limits = owned.filter((order) => order.kind === 'limit');
    if (limits.length && alert.action !== 'cancel') {
      throw new InputError(
        'A limit order from this receiver is still open for ' + market + '. Send cancel first.',
      );
    }
    if (alert.action === 'cancel') {
      return {
        market,
        kind: asset.kind,
        assetId: asset.assetId,
        current: '0',
        target: '0',
        mid: '0',
        simulatedAccount: !user,
        orders: [],
        cancel: owned,
        protection: [],
        replaceProtection: true,
      };
    }

    const [state, mids] = await Promise.all([
      readMarket(asset),
      client.getAllMids(dex ? { dex } : {}),
    ]);
    const midText = mids[market];
    const mid = Number(midText);
    if (!midText || !Number.isFinite(mid) || mid <= 0) {
      throw new Error('No midpoint returned for ' + market + '.');
    }
    const referencePrice = alert.price ? validLimitPrice(alert.price, asset) : undefined;
    const reference = referencePrice ? Number(referencePrice) : mid;
    let quantity = 0n;
    if (alert.size) {
      quantity = decimal(alert.size);
      if (floor(quantity, digits) !== quantity) {
        throw new InputError(market + ' size supports ' + digits + ' decimal places.');
      }
    } else if (alert.value) {
      quantity = floor(fromNumber(Number(alert.value) / reference), digits);
    }
    if (alert.action !== 'flat' && quantity === 0n) {
      throw new InputError('The requested amount rounds to zero for ' + market + '.');
    }

    const current = state.current;
    let target: bigint;
    switch (alert.action) {
      case 'long':
        target = quantity;
        break;
      case 'short':
        target = -quantity;
        break;
      case 'flat':
        target = 0n;
        break;
      case 'buy':
        target = current + quantity;
        break;
      case 'sell':
        target = current - quantity;
        break;
    }
    if (spot) {
      if (target < 0n)
        throw new InputError('Insufficient Spot balance to sell ' + format(quantity) + '.');
      if (target < state.held && target < current) {
        throw new InputError(
          'Some Spot tokens are held by open orders. Cancel those orders first.',
        );
      }
    }

    const orders: PlannedOrder[] = [];
    function addOrder(delta: bigint, reduceOnly: boolean): void {
      if (delta === 0n) return;
      const side: OrderSide = delta > 0n ? 'buy' : 'sell';
      const size = floor(abs(delta), digits);
      if (size <= 0n) throw new InputError('The order size rounds to zero for ' + market + '.');
      const limitPrice =
        referencePrice ??
        priceText(mid * (side === 'buy' ? 1 + config.slippage : 1 - config.slippage), asset);
      const notional = Number(format(size)) * Number(limitPrice);
      const reducing = reduceOnly || (spot && side === 'sell');
      if (!reducing && notional > config.maxNotional) {
        throw new InputError('Order value exceeds MAX_NOTIONAL (' + config.maxNotional + ').');
      }
      const fullClose = target === 0n || (spot ? false : reduceOnly && size === abs(current));
      if (!fullClose && Number(format(size)) * reference < 10) {
        throw new InputError('Order value is below the Hyperliquid minimum of 10 USDC.');
      }
      if (spot && side === 'buy' && user && notional > Number(format(state.spot!.quoteAvailable))) {
        throw new InputError('Insufficient available USDC for the Spot purchase.');
      }
      orders.push({
        symbol: market,
        side,
        size: format(size),
        limitPrice,
        reduceOnly,
        maxSlippage: config.slippage,
        clientOrderId: cloid(key, 'order-' + orders.length),
        timeInForce:
          alert.orderType === 'market' ? 'Ioc' : alert.orderType === 'post_only' ? 'Alo' : 'Gtc',
      });
    }

    const reversal = !spot && current !== 0n && target !== 0n && current > 0n !== target > 0n;
    if (reversal) {
      if (alert.orderType !== 'market') throw new InputError('A reversal requires a market order.');
      addOrder(-current, true);
      addOrder(target, false);
    } else {
      const delta = target - current;
      const reducing = !spot && current !== 0n && delta > 0n !== current > 0n;
      addOrder(delta, reducing && delta !== 0n);
    }
    const increasing = abs(target) > abs(current) || reversal;
    if (increasing && Number(format(abs(target))) * Math.max(mid, reference) > config.maxNotional) {
      throw new InputError(
        'Resulting position value exceeds MAX_NOTIONAL (' + config.maxNotional + ').',
      );
    }

    const existing = journal.protection[market] ?? {};
    const activeProtection = owned.filter((order) => order.kind === 'protection');
    const newProtection = Boolean(alert.stopLossPercent || alert.takeProfitPercent);
    let protection: PlannedExit[] = [];
    let replaceProtection = false;
    if (!spot) {
      if (newProtection) {
        const direction = target > 0n ? 1 : -1;
        const sl = alert.stopLossPercent
          ? priceText(mid * (1 - (direction * Number(alert.stopLossPercent)) / 100), asset)
          : undefined;
        const tp = alert.takeProfitPercent
          ? priceText(mid * (1 + (direction * Number(alert.takeProfitPercent)) / 100), asset)
          : undefined;
        protection = exits(key, asset, target, sl, tp);
        replaceProtection = true;
      } else if (current !== target) {
        if (target === 0n || reversal) {
          replaceProtection = true;
        } else if (activeProtection.length) {
          // Keep the trigger prices of exits that are still open on the exchange.
          const active = new Set(activeProtection.map((order) => order.cloid));
          let sl: string | undefined;
          let tp: string | undefined;
          for (const id of existing.ids) {
            if (!active.has(id)) continue;
            const kind = (journal.owned[id] as (OwnedOrder & { exit?: 'sl' | 'tp' }) | undefined)
              ?.exit;
            if (kind === 'sl') sl = existing.stopLoss;
            if (kind === 'tp') tp = existing.takeProfit;
          }
          protection = exits(key, asset, target, sl, tp);
          replaceProtection = true;
        }
      }
    }
    return {
      market,
      kind: asset.kind,
      assetId: asset.assetId,
      current: format(current),
      target: format(target),
      mid: midText,
      simulatedAccount: !user,
      orders,
      cancel: replaceProtection ? activeProtection : [],
      protection,
      replaceProtection,
    };
  }

  function checkResponse(
    response: ExchangeResponse<OrderResponseData>,
    expected: number,
    trigger = false,
  ): unknown[] {
    if (response.status !== 'ok') throw new Error(response.response);
    const statuses: unknown[] = response.response.data?.statuses ?? [];
    if (statuses.length !== expected)
      throw new Error('Hyperliquid returned an unexpected number of order statuses.');
    for (const status of statuses) {
      if (trigger && (status === 'waitingForFill' || status === 'waitingForTrigger')) continue;
      if (!object(status)) throw new Error('Unexpected order status: ' + JSON.stringify(status));
      if ('error' in status)
        throw new Error('Hyperliquid rejected the order: ' + String(status.error));
      if (!('filled' in status) && !('resting' in status)) {
        throw new Error('Unexpected order status: ' + JSON.stringify(status));
      }
    }
    return statuses;
  }

  function checkCancel(response: ExchangeResponse<CancelResponseData>, expected: number): void {
    if (response.status !== 'ok') throw new Error(response.response);
    const statuses = response.response.data?.statuses ?? [];
    if (statuses.length !== expected) throw new Error('Unexpected cancellation response.');
    for (const status of statuses) {
      if (status !== 'success') throw new Error('Cancellation failed: ' + JSON.stringify(status));
    }
  }

  function own(
    market: string,
    clientOrderId: string,
    kind: OwnedOrder['kind'],
    exit?: 'sl' | 'tp',
  ): void {
    const owned: OwnedOrder & { exit?: 'sl' | 'tp' } = {
      market,
      clientOrderId,
      kind,
      ...(exit ? { exit } : {}),
    };
    journal.owned[clientOrderId] = owned;
    save();
  }

  async function updateProtection(
    entry: RecordEntry,
    p: Plan,
    asset: ResolvedAsset,
  ): Promise<void> {
    if (!p.replaceProtection) return;
    let protection = p.protection;
    if (p.orders.length && p.kind !== 'spot') {
      const state = await readMarket(asset);
      const sl = p.protection.find((exit) => exit.kind === 'sl')?.triggerPrice;
      const tp = p.protection.find((exit) => exit.kind === 'tp')?.triggerPrice;
      protection = exits(entry.key, asset, state.current, sl, tp);
      if (state.current !== 0n && state.current > 0n !== decimal(p.target) > 0n) {
        throw new Error('Position direction changed while updating protective exits.');
      }
      // Do not touch an unexpected position after a completely unfilled opening order.
      if (state.current === 0n && p.current === '0') protection = [];
    }

    // Add replacement exits before cancelling the previous ones.
    if (protection.length) {
      const previousStillOpen = (await openOrders(asset)).filter((order) =>
        p.cancel.some((cancel) => cancel.cloid === order.cloid),
      );
      for (const exit of protection) own(p.market, exit.clientOrderId, 'protection', exit.kind);
      const wires: OrderWireInput[] = protection.map((exit) => ({
        a: asset.assetId,
        b: exit.side === 'buy',
        c: exit.clientOrderId,
        p: exit.limitPrice,
        r: true,
        s: exit.size,
        t: {
          trigger: {
            isMarket: true,
            tpsl: exit.kind,
            triggerPx: exit.triggerPrice,
          },
        },
      }));
      const response = await client.submitOrder({
        orders: wires,
        grouping: 'na',
      });
      entry.results.push(response);
      save();
      checkResponse(response, wires.length, true);
      if (previousStillOpen.length) {
        const live = await openOrders(asset);
        const remaining = previousStillOpen.filter((order) =>
          live.some((o) => o.oid === order.oid),
        );
        if (remaining.length) {
          const cancelled = await client.cancelOrders({
            cancels: remaining.map((order) => ({
              a: asset.assetId,
              o: order.oid,
            })),
          });
          entry.results.push(cancelled);
          checkCancel(cancelled, remaining.length);
        }
      }
    } else {
      const live = await openOrders(asset);
      const remaining = p.cancel.filter((cancel) => live.some((order) => order.oid === cancel.oid));
      if (remaining.length) {
        const cancelled = await client.cancelOrders({
          cancels: remaining.map((order) => ({
            a: asset.assetId,
            o: order.oid,
          })),
        });
        entry.results.push(cancelled);
        checkCancel(cancelled, remaining.length);
      }
    }
    const sl = protection.find((exit) => exit.kind === 'sl')?.triggerPrice;
    const tp = protection.find((exit) => exit.kind === 'tp')?.triggerPrice;
    journal.protection[p.market] = {
      ids: protection.map((exit) => exit.clientOrderId),
      ...(sl ? { stopLoss: sl } : {}),
      ...(tp ? { takeProfit: tp } : {}),
    };
    save();
  }

  async function execute(entry: RecordEntry, p: Plan): Promise<void> {
    const asset = await client.resolveAsset(p.market);
    if (entry.alert.action === 'cancel') {
      if (p.cancel.length) {
        const response = await client.cancelOrders({
          cancels: p.cancel.map((order) => ({
            a: asset.assetId,
            o: order.oid,
          })),
        });
        entry.results.push(response);
        checkCancel(response, p.cancel.length);
      }
      journal.protection[p.market] = { ids: [] };
      return;
    }

    let partial: string | undefined;
    for (const order of p.orders) {
      const clientOrderId = order.clientOrderId!;
      if (order.timeInForce !== 'Ioc') own(p.market, clientOrderId, 'limit');
      const response =
        order.timeInForce === 'Ioc'
          ? await client.submitMarketOrder({
              symbol: order.symbol,
              side: order.side,
              size: order.size,
              maxSlippage: config.slippage,
              reduceOnly: order.reduceOnly!,
              clientOrderId,
            })
          : await client.submitLimitOrder({
              symbol: order.symbol,
              side: order.side,
              size: order.size,
              price: order.limitPrice,
              timeInForce: 'GTC',
              postOnly: order.timeInForce === 'Alo',
              reduceOnly: order.reduceOnly!,
              clientOrderId,
            });
      entry.results.push(response);
      save();
      const [status] = checkResponse(response, 1);
      if (order.timeInForce === 'Ioc') {
        if (!object(status) || !object(status.filled)) {
          partial = 'The immediate-or-cancel order did not report a fill.';
          break;
        }
        if (decimal(String(status.filled.totalSz)) !== decimal(order.size)) {
          partial = 'The order filled ' + String(status.filled.totalSz) + ' of ' + order.size + '.';
          break;
        }
        if (p.kind !== 'spot') {
          const state = await readMarket(asset);
          const expected = p.orders.length === 2 && order === p.orders[0] ? '0' : p.target;
          if (state.current !== decimal(expected)) {
            partial =
              'Expected position ' +
              expected +
              ', but Hyperliquid returned ' +
              format(state.current) +
              '.';
            break;
          }
        }
      }
    }
    await updateProtection(entry, p, asset);
    if (partial) throw new Error(partial + ' Check the account before resuming.');
  }

  let chain = Promise.resolve();
  let closing = false;

  async function processEntry(entry: RecordEntry): Promise<void> {
    if (config.live && journal.paused) {
      entry.state = 'skipped';
      entry.error = 'Receiver is paused for review.';
      entry.finishedAt = new Date().toISOString();
      save();
      return;
    }
    let writing = false;
    try {
      entry.state = 'processing';
      save();
      fresh(entry.alert, config);
      const p = await plan(entry);
      entry.plan = p;
      save();
      if (!config.live) {
        entry.state = 'dry-run';
      } else if (!p.orders.length && !p.cancel.length && !p.protection.length) {
        // Refreshing a closed position can clear stale protection metadata locally.
        if (p.replaceProtection) journal.protection[p.market] = { ids: [] };
        entry.state = 'no-change';
      } else {
        writing = true;
        await execute(entry, p);
        entry.state = 'completed';
      }
    } catch (error) {
      entry.error = errorText(error);
      entry.state = writing ? 'review' : 'failed';
      if (writing) journal.paused = true;
    }
    entry.finishedAt = new Date().toISOString();
    save();
    console.log(
      JSON.stringify({
        id: entry.alert.id,
        key: entry.key,
        state: entry.state,
        error: entry.error,
      }),
    );
  }

  function reply(res: ServerResponse, status: number, data: unknown): void {
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(JSON.stringify(data));
  }

  async function body(req: IncomingMessage): Promise<string> {
    return new Promise((resolveBody, reject) => {
      const chunks: Buffer[] = [];
      let length = 0;
      req.on('data', (chunk: Buffer) => {
        length += chunk.length;
        if (length <= 4096) chunks.push(chunk);
      });
      req.on('end', () => {
        if (length > 4096) reject(new InputError('Alert body exceeds 4096 bytes.', 413));
        else resolveBody(Buffer.concat(chunks).toString('utf8'));
      });
      req.on('error', reject);
      req.on('aborted', () => reject(new InputError('Request aborted.')));
    });
  }

  const server = createServer(async (req, res) => {
    try {
      const path = new URL(req.url ?? '/', 'http://localhost').pathname;
      if (req.method === 'POST' && path === '/webhook/tradingview') {
        if (closing) throw new InputError('Receiver is shutting down.', 503);
        let data: unknown;
        const raw = await body(req);
        try {
          data = JSON.parse(raw);
        } catch {
          throw new InputError('The alert message must be valid JSON.');
        }
        const alert = parseAlert(data, config);
        if (closing) throw new InputError('Receiver is shutting down.', 503);
        const key = hash(alert.id);
        const fingerprint = hash(JSON.stringify(alert));
        const previous = journal.entries[key];
        if (previous) {
          if (previous.fingerprint !== fingerprint) {
            throw new InputError('This alert id was already used with different content.', 409);
          }
          reply(res, 200, { status: 'duplicate', key, state: previous.state });
          return;
        }
        fresh(alert, config);
        if (config.live && journal.paused)
          throw new InputError('Receiver is paused for review.', 503);
        const pending = Object.values(journal.entries).filter(
          (entry) => entry.state === 'queued' || entry.state === 'processing',
        ).length;
        if (pending >= 100) throw new InputError('Alert queue is full.', 503);
        const entry: RecordEntry = {
          key,
          fingerprint,
          alert,
          state: 'queued',
          receivedAt: new Date().toISOString(),
          results: [],
        };
        journal.entries[key] = entry;
        try {
          save();
        } catch (error) {
          delete journal.entries[key];
          throw error;
        }
        reply(res, 202, {
          status: 'queued',
          key,
          network: config.testnet ? 'testnet' : 'mainnet',
          mode: config.live ? 'live' : 'dry-run',
        });
        chain = chain
          .then(() => processEntry(entry))
          .catch((error: unknown) => {
            journal.paused = config.live;
            console.error('Journal or processing failure:', errorText(error));
          });
        return;
      }

      if (path === '/resume' || path === '/alerts' || path.startsWith('/alerts/')) {
        if (!equal(req.headers.authorization ?? '', 'Bearer ' + config.secret)) {
          throw new InputError('Unauthorised.', 401);
        }
        if (req.method === 'GET' && path === '/alerts') {
          const alerts = Object.values(journal.entries)
            .slice(-50)
            .map((entry) => ({
              key: entry.key,
              id: entry.alert.id,
              ticker: entry.alert.ticker,
              action: entry.alert.action,
              state: entry.state,
              receivedAt: entry.receivedAt,
            }));
          reply(res, 200, { paused: journal.paused, alerts });
          return;
        }
        if (req.method === 'GET' && path.startsWith('/alerts/')) {
          const key = path.slice('/alerts/'.length);
          const entry = Object.hasOwn(journal.entries, key) ? journal.entries[key] : undefined;
          if (!entry) throw new InputError('Alert not found.', 404);
          reply(res, 200, entry);
          return;
        }
        if (req.method === 'POST' && path === '/resume') {
          let data: unknown;
          try {
            data = JSON.parse(await body(req));
          } catch {
            throw new InputError('Send JSON with {"reviewed":true}.');
          }
          if (!object(data) || data.reviewed !== true) {
            throw new InputError('Review the account and send {"reviewed":true}.');
          }
          if (
            Object.values(journal.entries).some(
              (e) => e.state === 'queued' || e.state === 'processing',
            )
          ) {
            throw new InputError('Wait for pending alerts to finish.', 409);
          }
          journal.paused = false;
          save();
          reply(res, 200, { paused: false });
          return;
        }
      }
      reply(res, 404, { error: 'Not found.' });
    } catch (error) {
      if (!res.headersSent) {
        reply(res, error instanceof InputError ? error.status : 500, {
          error: error instanceof InputError ? error.message : 'Internal receiver error.',
        });
      }
      if (!(error instanceof InputError)) console.error(errorText(error));
    }
  });
  server.requestTimeout = 10_000;
  server.headersTimeout = 10_000;

  return {
    server,
    async idle(): Promise<void> {
      await chain;
    },
    async close(): Promise<void> {
      closing = true;
      if (server.listening) {
        await new Promise<void>((done, reject) => {
          server.close((error) => (error ? reject(error) : done()));
        });
      }
      await chain;
      if (existsSync(lockPath)) unlinkSync(lockPath);
    },
  };
}

async function main(): Promise<void> {
  const config = loadConfig();
  const receiver = await createReceiver(config);
  const port = Number(process.env.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    await receiver.close();
    throw new Error('PORT must be an integer from 1 to 65535.');
  }
  receiver.server.listen(port, '127.0.0.1', () => {
    console.log(
      'http://127.0.0.1:' +
        port +
        '/webhook/tradingview ' +
        (config.testnet ? 'Testnet' : 'Mainnet') +
        ' ' +
        (config.live ? 'live orders' : 'dry run'),
    );
  });
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      void receiver.close().catch((error: unknown) => {
        console.error(errorText(error));
        process.exitCode = 1;
      });
    });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error: unknown) => {
    console.error(errorText(error));
    process.exitCode = 1;
  });
}
