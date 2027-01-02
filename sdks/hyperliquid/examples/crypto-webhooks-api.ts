import {
  RestClient as HyperliquidClient,
  type PerpMetaAndAssetContexts,
} from '@siebly/hyperliquid-api';
import { MainClient as BinanceClient } from 'binance';
import {
  RestClientV5 as BybitClient,
  type GetTickersParamsV5,
} from 'bybit-api';
import { RestClient as OkxClient } from 'okx-api';
import { RestClientV2 as BitgetClient } from 'bitget-api';
import { SpotClient as KucoinClient } from 'kucoin-api';
import { RestClient as GateClient } from 'gateio-api';
import {
  CBAdvancedTradeClient as CoinbaseClient,
  type GetAdvTradePublicProductsRequest,
} from 'coinbase-api';
import {
  SpotClient as KrakenClient,
  type SpotAssetPair,
} from '@siebly/kraken-api';
import { SpotClient as HtxClient } from '@siebly/htx-api';

const EXCHANGES = [
  'hyperliquid',
  'binance',
  'bybit',
  'okx',
  'bitget',
  'kucoin',
  'gateio',
  'coinbase',
  'kraken',
  'htx',
] as const;
type Exchange = (typeof EXCHANGES)[number];
type Numeric = string | number | null | undefined;

interface Ticker {
  asset: string;
  exchange: Exchange;
  symbol: string;
  quote: 'USD' | 'USDC' | 'USDT';
  market: 'spot' | 'perpetual';
  price: number;
  change24hPercent: number | null;
  high24h: number | null;
  low24h: number | null;
  volume24h: number | null;
  quoteVolume24h: number | null;
}

interface RawTicker {
  symbol: string;
  price: Numeric;
  change?: Numeric;
  open?: Numeric;
  high?: Numeric;
  low?: Numeric;
  volume?: Numeric;
  quoteVolume?: Numeric;
}

function num(value: Numeric): number | null {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function extraNumber(record: object, key: string): number | null {
  const entry = Object.entries(record).find(([name]) => name === key);
  const value: unknown = entry?.[1];
  return typeof value === 'string' || typeof value === 'number'
    ? num(value)
    : null;
}

function times(value: Numeric, factor: number): number | null {
  const n = num(value);
  return n === null ? null : n * factor;
}

function check(ok: boolean, message: unknown): void {
  if (!ok)
    throw new Error(
      typeof message === 'string' ? message : JSON.stringify(message),
    );
}

const kraken = new KrakenClient();
let krakenPairs: Promise<Record<string, SpotAssetPair>> | undefined;

function getKrakenPairs() {
  if (!krakenPairs) {
    krakenPairs = kraken
      .getAssetPairs()
      .then((res) => {
        check(!res.error?.length, res.error);
        return res.result;
      })
      .catch((error: unknown) => {
        krakenPairs = undefined;
        throw error;
      });
  }
  return krakenPairs;
}

function krakenAsset(asset: string): string {
  if (asset === 'BTC') return 'XBT';
  if (asset === 'DOGE') return 'XDG';
  return asset;
}

// One ticker request per exchange, whatever the number of requested assets.
async function requestTickers(
  exchange: Exchange,
  assets: string[],
): Promise<Map<string, RawTicker>> {
  const wanted = new Map<string, string>();
  const symbolFor = (asset: string): string => {
    switch (exchange) {
      case 'hyperliquid':
        return asset;
      case 'okx':
      case 'kucoin':
        return asset + '-USDT';
      case 'gateio':
        return asset + '_USDT';
      case 'coinbase':
        return asset + '-USD';
      case 'kraken':
        return krakenAsset(asset) + '/USD';
      case 'htx':
        return asset.toLowerCase() + 'usdt';
      default:
        return asset + 'USDT';
    }
  };
  for (const asset of assets) wanted.set(symbolFor(asset), asset);

  const result = new Map<string, RawTicker>();
  const add = (symbol: string, raw: Omit<RawTicker, 'symbol'>) => {
    const asset = wanted.get(symbol);
    if (asset !== undefined) result.set(asset, { symbol, ...raw });
  };

  switch (exchange) {
    case 'hyperliquid': {
      const [meta, contexts]: PerpMetaAndAssetContexts =
        await new HyperliquidClient().getPerpAssetContexts();
      meta.universe.forEach((asset, i) => {
        const c = contexts[i];
        if (!c || asset.isDelisted) return;
        const price = c.midPx ?? c.markPx;
        add(asset.name, {
          price,
          open: c.prevDayPx,
          volume: c.dayBaseVlm,
          quoteVolume: c.dayNtlVlm,
        });
      });
      break;
    }
    case 'binance': {
      const tickers = await new BinanceClient().get24hrChangeStatistics({
        type: 'FULL',
      });
      for (const t of tickers) {
        if (!('priceChangePercent' in t)) continue;
        add(t.symbol, {
          price: t.lastPrice,
          change: t.priceChangePercent,
          high: t.highPrice,
          low: t.lowPrice,
          volume: t.volume,
          quoteVolume: t.quoteVolume,
        });
      }
      break;
    }
    case 'bybit': {
      const params: GetTickersParamsV5<'spot'> = { category: 'spot' };
      const res = await new BybitClient().getTickers(params);
      check(res.retCode === 0, res.retMsg);
      for (const t of res.result.list) {
        add(t.symbol, {
          price: t.lastPrice,
          change: times(t.price24hPcnt, 100),
          high: t.highPrice24h,
          low: t.lowPrice24h,
          volume: t.volume24h,
          quoteVolume: t.turnover24h,
        });
      }
      break;
    }
    case 'okx': {
      const tickers = await new OkxClient().getTickers({ instType: 'SPOT' });
      for (const t of tickers) {
        add(t.instId, {
          price: t.last,
          open: t.open24h,
          high: t.high24h,
          low: t.low24h,
          volume: t.vol24h,
          quoteVolume: t.volCcy24h,
        });
      }
      break;
    }
    case 'bitget': {
      const res = await new BitgetClient().getSpotTicker();
      check(res.code === '00000', res.msg);
      for (const t of res.data) {
        add(t.symbol, {
          price: t.lastPr,
          open: t.open,
          high: t.high24h,
          low: t.low24h,
          volume: t.baseVolume,
          quoteVolume: t.quoteVolume,
        });
      }
      break;
    }
    case 'kucoin': {
      const res = await new KucoinClient().getTickers();
      check(res.code === '200000', res.code);
      for (const t of res.data.ticker) {
        add(t.symbol, {
          price: t.last,
          change: times(t.changeRate, 100),
          high: t.high,
          low: t.low,
          volume: t.vol,
          quoteVolume: t.volValue,
        });
      }
      break;
    }
    case 'gateio': {
      const tickers = await new GateClient().getSpotTicker();
      for (const t of tickers) {
        add(t.currency_pair, {
          price: t.last,
          change: t.change_percentage,
          high: t.high_24h,
          low: t.low_24h,
          volume: t.base_volume,
          quoteVolume: t.quote_volume,
        });
      }
      break;
    }
    case 'coinbase': {
      const params: GetAdvTradePublicProductsRequest = {
        product_type: 'SPOT',
        product_ids: [...wanted.keys()],
      };
      const res = await new CoinbaseClient().getPublicProducts(params);
      for (const t of res.products) {
        if (t.quote_currency_id !== 'USD') continue;
        add(t.product_id, {
          price: t.price,
          change: t.price_percentage_change_24h,
          high: extraNumber(t, 'high_24h'),
          low: extraNumber(t, 'low_24h'),
          volume: t.volume_24h,
          quoteVolume: t.approximate_quote_24h_volume,
        });
      }
      break;
    }
    case 'kraken': {
      const [pairs, res] = await Promise.all([
        getKrakenPairs(),
        kraken.getTicker(),
      ]);
      check(!res.error?.length, res.error);
      for (const [key, t] of Object.entries(res.result)) {
        const pair = pairs[key];
        if (!pair?.wsname || !wanted.has(pair.wsname)) continue;
        const asset = wanted.get(pair.wsname);
        if (asset === undefined) continue;
        // Kraken's opening price is the start of the current UTC day,
        // so the Spot ticker does not provide a rolling 24-hour change.
        result.set(asset, {
          symbol: key,
          price: t.c[0],
          high: t.h[1],
          low: t.l[1],
          volume: t.v[1],
          quoteVolume:
            num(t.v[1]) !== null && num(t.p[1]) !== null
              ? Number(t.v[1]) * Number(t.p[1])
              : null,
        });
      }
      break;
    }
    case 'htx': {
      const client = new HtxClient();
      const res = await client.getTickers();
      check(res.status === 'ok', res.status);
      const listed = res.data.filter((t) => wanted.has(t.symbol));
      await Promise.all(
        listed.map(async ({ symbol }) => {
          const detail = await client.get24hMarketSummary({ symbol });
          check(detail.status === 'ok', detail.status);
          const t = detail.tick;
          if (!t) return;
          add(symbol, {
            price: t.close,
            open: t.open,
            high: t.high,
            low: t.low,
            volume: t.amount,
            quoteVolume: t.vol,
          });
        }),
      );
      break;
    }
  }
  return result;
}

async function fetchTickers(exchange: Exchange, assets: string[]) {
  const raw = await requestTickers(exchange, assets);
  const tickers: Ticker[] = [];
  const missing: string[] = [];
  for (const asset of assets) {
    const t = raw.get(asset);
    const price = num(t?.price);
    if (!t || price === null || price <= 0) {
      missing.push(asset);
      continue;
    }
    const open = num(t.open);
    const change =
      t.change !== undefined
        ? num(t.change)
        : open !== null && open > 0
          ? ((price - open) / open) * 100
          : null;
    tickers.push({
      asset,
      exchange,
      symbol: t.symbol,
      quote:
        exchange === 'hyperliquid'
          ? 'USDC'
          : exchange === 'coinbase' || exchange === 'kraken'
            ? 'USD'
            : 'USDT',
      market: exchange === 'hyperliquid' ? 'perpetual' : 'spot',
      price,
      change24hPercent: change,
      high24h: num(t.high),
      low24h: num(t.low),
      volume24h: num(t.volume),
      quoteVolume24h: num(t.quoteVolume),
    });
  }
  return { tickers, missing };
}

import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  openSync,
  closeSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import type {
  GetUserFillsByTimeRequest,
  PerpPosition,
  UserFill,
} from '@siebly/hyperliquid-api';

// #region events
const EVENT_TYPES = [
  'price.changed',
  'price.missing',
  'price.restored',
  'exchange.unavailable',
  'exchange.recovered',
  'hyperliquid.market.listed',
  'hyperliquid.market.delisted',
  'hyperliquid.funding.changed',
  'hyperliquid.fill',
  'hyperliquid.position.changed',
  'webhook.test',
] as const;
type EventType = (typeof EVENT_TYPES)[number];

interface CryptoEvent {
  id: string;
  type: EventType;
  exchange: Exchange;
  createdAt: string;
  network: 'mainnet' | 'testnet';
  data: unknown;
}

interface Subscriber {
  id: string;
  url: string;
  secretEnv: string;
  events: EventType[];
  exchanges?: Exchange[];
}

const initialSubscribers: Subscriber[] = [
  {
    id: 'application',
    url: 'http://127.0.0.1:8787/webhook',
    secretEnv: 'CRYPTO_WEBHOOK_SECRET',
    events: [
      'price.changed',
      'price.missing',
      'price.restored',
      'exchange.unavailable',
      'exchange.recovered',
      'hyperliquid.market.listed',
      'hyperliquid.market.delisted',
      'hyperliquid.funding.changed',
      'webhook.test',
    ],
  },
  {
    id: 'hyperliquid-account',
    url: 'http://127.0.0.1:8787/webhook',
    secretEnv: 'CRYPTO_WEBHOOK_SECRET',
    events: ['hyperliquid.fill', 'hyperliquid.position.changed'],
    exchanges: ['hyperliquid'],
  },
];
// #endregion events

interface Delivery {
  event: CryptoEvent;
  subscriber: string;
  status: 'pending' | 'delivered' | 'dead';
  attempts: number;
  nextAttemptAt: number;
  lastError: string | null;
}

interface HyperliquidMarket {
  fundingDirection: number;
}

interface State {
  version: 1;
  scope: string;
  prices: Record<string, Ticker>;
  missing: string[];
  unavailable: Exchange[];
  markets: Record<string, HyperliquidMarket> | null;
  fillsSince: number | null;
  seenFills: string[];
  positions: Record<string, number> | null;
  deliveries: Delivery[];
}

function emptyState(scope: string): State {
  return {
    version: 1,
    scope,
    prices: {},
    missing: [],
    unavailable: [],
    markets: null,
    fillsSince: null,
    seenFills: [],
    positions: null,
    deliveries: [],
  };
}

function isExchange(value: unknown): value is Exchange {
  return (
    typeof value === 'string' &&
    (EXCHANGES as readonly string[]).includes(value)
  );
}

function isEventType(value: unknown): value is EventType {
  return (
    typeof value === 'string' &&
    (EVENT_TYPES as readonly string[]).includes(value)
  );
}

function readJson<T>(file: string): T {
  return JSON.parse(readFileSync(file, 'utf8')) as T;
}

function saveJson(file: string, value: unknown): void {
  mkdirSync(dirname(resolve(file)), { recursive: true });
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temp, JSON.stringify(value, null, 2) + '\n', {
      mode: 0o600,
    });
    renameSync(temp, file);
  } finally {
    if (existsSync(temp)) unlinkSync(temp);
  }
}

function secret(name: string): string {
  const value = process.env[name];
  if (!value || Buffer.byteLength(value) < 32) {
    throw new Error(name + ' must contain at least 32 bytes');
  }
  return value;
}

function loadSubscribers(file: string, verifySecrets = true): Subscriber[] {
  const config: unknown = readJson(file);
  if (!Array.isArray(config) || config.length === 0) {
    throw new Error('The subscriber file must be a non-empty JSON array');
  }
  const ids = new Set<string>();
  return config.map((item: unknown): Subscriber => {
    if (!item || typeof item !== 'object') {
      throw new Error('Invalid subscriber');
    }
    const s = item as Record<string, unknown>;
    if (
      typeof s.id !== 'string' ||
      !/^[a-zA-Z0-9_-]{1,64}$/.test(s.id) ||
      ids.has(s.id)
    ) {
      throw new Error('Each subscriber needs a unique id');
    }
    ids.add(s.id);
    if (typeof s.url !== 'string') throw new Error('Missing URL for ' + s.id);
    const url = new URL(s.url);
    const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
    if (
      (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) ||
      url.username ||
      url.password
    ) {
      throw new Error(
        'Use HTTPS for ' + s.id + '; HTTP is allowed only on localhost',
      );
    }
    if (
      typeof s.secretEnv !== 'string' ||
      !/^[A-Z][A-Z0-9_]*$/.test(s.secretEnv)
    ) {
      throw new Error('Invalid secretEnv for ' + s.id);
    }
    if (
      !Array.isArray(s.events) ||
      s.events.length === 0 ||
      !s.events.every(isEventType)
    ) {
      throw new Error('Invalid events for ' + s.id);
    }
    if (
      s.exchanges !== undefined &&
      (!Array.isArray(s.exchanges) ||
        s.exchanges.length === 0 ||
        !s.exchanges.every(isExchange))
    ) {
      throw new Error('Invalid exchanges for ' + s.id);
    }
    if (verifySecrets) secret(s.secretEnv);
    return {
      id: s.id,
      url: url.href,
      secretEnv: s.secretEnv,
      events: s.events,
      ...(s.exchanges !== undefined
        ? { exchanges: s.exchanges as Exchange[] }
        : {}),
    };
  });
}

// #region signatures
function sign(body: string, timestamp: string, key: string): string {
  return (
    'sha256=' +
    createHmac('sha256', key)
      .update(timestamp + '.' + body)
      .digest('hex')
  );
}

function header(req: IncomingMessage, name: string): string {
  const value = req.headers[name];
  return typeof value === 'string' ? value : '';
}

function verify(
  body: string,
  timestamp: string,
  signature: string,
  keys: string[],
  now = Date.now(),
): boolean {
  if (!/^\d{10}$/.test(timestamp)) return false;
  if (Math.abs(now / 1000 - Number(timestamp)) > 300) return false;
  const actual = Buffer.from(signature);
  return keys.some((key) => {
    const expected = Buffer.from(sign(body, timestamp, key));
    return (
      actual.length === expected.length && timingSafeEqual(actual, expected)
    );
  });
}
// #endregion signatures

// #region delivery
const MAX_ATTEMPTS = 6;

function retryAfter(value: string | null, now: number): number {
  if (!value) return 0;
  if (/^\d+$/.test(value.trim())) {
    return Math.min(Number(value.trim()) * 1000, 86_400_000);
  }
  const date = Date.parse(value);
  return Number.isFinite(date)
    ? Math.min(Math.max(0, date - now), 86_400_000)
    : 0;
}

async function deliver(
  state: State,
  subscribers: Subscriber[],
  save: () => void,
): Promise<void> {
  const prune = () => {
    const done = state.deliveries.filter((d) => d.status === 'delivered');
    if (done.length <= 1000) return;
    const remove = new Set(done.slice(0, done.length - 1000));
    state.deliveries = state.deliveries.filter((d) => !remove.has(d));
  };

  await Promise.all(
    subscribers.map(async (subscriber) => {
      const pending = state.deliveries.filter(
        (d) => d.subscriber === subscriber.id && d.status === 'pending',
      );
      for (const d of pending) {
        if (d.nextAttemptAt > Date.now()) break;
        const body = JSON.stringify(d.event);
        const timestamp = String(Math.floor(Date.now() / 1000));
        d.attempts += 1;
        // Save before sending so a crash cannot lose the event.
        save();
        let retryable = true;
        let requestedDelay = 0;
        try {
          const response = await fetch(subscriber.url, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'x-crypto-timestamp': timestamp,
              'x-crypto-event-id': d.event.id,
              'x-crypto-signature': sign(
                body,
                timestamp,
                secret(subscriber.secretEnv),
              ),
            },
            body,
            redirect: 'error',
            signal: AbortSignal.timeout(10_000),
          });
          await response.body?.cancel();
          if (response.ok) {
            d.status = 'delivered';
            d.lastError = null;
            save();
            continue;
          }
          retryable =
            response.status >= 500 || [408, 425, 429].includes(response.status);
          requestedDelay = retryAfter(
            response.headers.get('retry-after'),
            Date.now(),
          );
          d.lastError = 'HTTP ' + response.status;
        } catch (error) {
          d.lastError = errorMessage(error);
        }
        if (!retryable || d.attempts >= MAX_ATTEMPTS) {
          d.status = 'dead';
          save();
          continue;
        }
        const backoff = Math.min(300_000, 5_000 * 2 ** (d.attempts - 1));
        d.nextAttemptAt = Date.now() + Math.max(backoff, requestedDelay);
        save();
        // Preserve event order for this subscriber.
        break;
      }
    }),
  );
  prune();
  save();
}
// #endregion delivery

// #region receiver
function respond(res: ServerResponse, status: number, message: string): void {
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' });
  res.end(message);
}

function createReceiver(
  keys: string[],
  onEvent: (event: CryptoEvent) => void,
  seen = new Set<string>(),
): Server {
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/webhook') {
      respond(res, 404, 'Not found');
      return;
    }
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += buffer.length;
        if (size > 256 * 1024) {
          respond(res, 413, 'Payload too large');
          req.pause();
          return;
        }
        chunks.push(buffer);
      }
      const body = Buffer.concat(chunks).toString('utf8');
      if (
        !verify(
          body,
          header(req, 'x-crypto-timestamp'),
          header(req, 'x-crypto-signature'),
          keys,
        )
      ) {
        respond(res, 401, 'Invalid signature or timestamp');
        return;
      }
      let event: CryptoEvent;
      try {
        event = JSON.parse(body) as CryptoEvent;
      } catch {
        respond(res, 400, 'Invalid JSON');
        return;
      }
      if (
        !event ||
        typeof event.id !== 'string' ||
        event.id !== header(req, 'x-crypto-event-id') ||
        !isEventType(event.type) ||
        !isExchange(event.exchange)
      ) {
        respond(res, 400, 'Invalid event');
        return;
      }
      if (seen.has(event.id)) {
        respond(res, 204, '');
        return;
      }
      onEvent(event);
      seen.add(event.id);
      if (seen.size > 10_000) {
        const first = seen.values().next().value;
        if (first !== undefined) seen.delete(first);
      }
      respond(res, 204, '');
    } catch (error) {
      console.error(errorMessage(error));
      if (!res.headersSent) respond(res, 500, 'Could not store event');
    }
  });
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  return server;
}

function listen(server: Server, port: number): Promise<number> {
  return new Promise((resolvePort, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      const address = server.address();
      if (!address || typeof address === 'string') {
        reject(new Error('Receiver has no TCP address'));
        return;
      }
      resolvePort(address.port);
    });
  });
}

function close(server: Server): Promise<void> {
  return new Promise((done, reject) => {
    server.close((error) => (error ? reject(error) : done()));
    server.closeAllConnections();
  });
}
// #endregion receiver

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error) ?? String(error);
  } catch {
    return String(error);
  }
}

function parseAssets(value: string): string[] {
  const assets = value.split(',').map((item) => {
    const asset = item.trim();
    const result = /^k[A-Z0-9]+$/.test(asset) ? asset : asset.toUpperCase();
    if (!/^[A-Za-z0-9]{1,20}$/.test(result)) {
      throw new Error('Assets must be comma-separated tickers such as BTC,ETH');
    }
    return result;
  });
  const unique = [...new Set(assets)];
  if (unique.length > 20) throw new Error('Use at most 20 assets');
  return unique;
}

function positive(value: string, name: string): number {
  const n = Number(value);
  if (!value.trim() || !Number.isFinite(n) || n <= 0) {
    throw new Error('--' + name + ' must be a positive number');
  }
  return n;
}

async function withTimeout<T>(promise: Promise<T>, ms = 20_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(new Error('Request timed out after ' + ms / 1000 + ' s')),
          ms,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

interface Options {
  exchanges: Exchange[];
  assets: string[];
  threshold: number;
  testnet: boolean;
  user?: string;
}

async function tickersFor(exchange: Exchange, options: Options) {
  if (exchange === 'hyperliquid') {
    const client = new HyperliquidClient({ testnet: options.testnet });
    const [meta, contexts] = await client.getPerpAssetContexts();
    const tickers: Ticker[] = [];
    const missing: string[] = [];
    for (const asset of options.assets) {
      const index = meta.universe.findIndex((item) => item.name === asset);
      const context = contexts[index];
      const price = context ? Number(context.midPx ?? context.markPx) : NaN;
      if (
        index < 0 ||
        meta.universe[index].isDelisted ||
        !Number.isFinite(price) ||
        price <= 0
      ) {
        missing.push(asset);
        continue;
      }
      const previous = Number(context.prevDayPx);
      tickers.push({
        asset,
        exchange,
        symbol: asset,
        quote: 'USDC',
        market: 'perpetual',
        price,
        change24hPercent:
          previous > 0 ? ((price - previous) / previous) * 100 : null,
        high24h: null,
        low24h: null,
        volume24h: null,
        quoteVolume24h: Number(context.dayNtlVlm),
      });
    }
    return { tickers, missing };
  }
  return fetchTickers(exchange, options.assets);
}

// #region collection
async function collect(
  state: State,
  subscribers: Subscriber[],
  options: Options,
  emit: (type: EventType, exchange: Exchange, data: unknown) => void,
): Promise<{ exchange: Exchange; tickers: number; error?: string }[]> {
  const report: { exchange: Exchange; tickers: number; error?: string }[] = [];
  const results = await Promise.all(
    options.exchanges.map(async (exchange) => {
      try {
        const result = await withTimeout(tickersFor(exchange, options));
        return { exchange, result, error: undefined };
      } catch (error) {
        return { exchange, result: undefined, error: errorMessage(error) };
      }
    }),
  );

  for (const { exchange, result, error } of results) {
    if (!result) {
      report.push({ exchange, tickers: 0, error });
      if (!state.unavailable.includes(exchange)) {
        state.unavailable.push(exchange);
        emit('exchange.unavailable', exchange, { error });
      }
      continue;
    }
    report.push({ exchange, tickers: result.tickers.length });
    if (state.unavailable.includes(exchange)) {
      state.unavailable = state.unavailable.filter((e) => e !== exchange);
      emit('exchange.recovered', exchange, {});
    }
    for (const ticker of result.tickers) {
      const key = exchange + ':' + ticker.asset;
      const previous = state.prices[key];
      if (state.missing.includes(key)) {
        state.missing = state.missing.filter((item) => item !== key);
        emit('price.restored', exchange, { current: ticker });
      }
      if (!previous) {
        state.prices[key] = ticker;
        continue;
      }
      const changePercent =
        ((ticker.price - previous.price) / previous.price) * 100;
      if (Math.abs(changePercent) >= options.threshold) {
        emit('price.changed', exchange, {
          asset: ticker.asset,
          symbol: ticker.symbol,
          market: ticker.market,
          quote: ticker.quote,
          previousPrice: previous.price,
          price: ticker.price,
          changePercent,
        });
        state.prices[key] = ticker;
      }
    }
    for (const asset of result.missing) {
      const key = exchange + ':' + asset;
      if (!state.missing.includes(key)) {
        state.missing.push(key);
        if (state.prices[key]) {
          emit('price.missing', exchange, {
            asset,
            lastKnownPrice: state.prices[key].price,
          });
        } else {
          console.error('No initial price for ' + asset + ' on ' + exchange);
        }
      }
    }
  }

  if (options.exchanges.includes('hyperliquid')) {
    const client = new HyperliquidClient({ testnet: options.testnet });
    const subscribed = (type: EventType) =>
      subscribers.some(
        (s) =>
          s.events.includes(type) &&
          (!s.exchanges || s.exchanges.includes('hyperliquid')),
      );
    if (
      subscribed('hyperliquid.market.listed') ||
      subscribed('hyperliquid.market.delisted') ||
      subscribed('hyperliquid.funding.changed')
    ) {
      try {
        const [meta, contexts] = await withTimeout(
          client.getPerpAssetContexts(),
        );
        const markets: Record<string, HyperliquidMarket> = {};
        meta.universe.forEach((asset, i) => {
          if (asset.isDelisted) return;
          const funding = Number(contexts[i]?.funding);
          markets[asset.name] = {
            fundingDirection: Number.isFinite(funding) ? Math.sign(funding) : 0,
          };
        });
        if (state.markets) {
          for (const name of Object.keys(markets)) {
            const previous = state.markets[name];
            const index = meta.universe.findIndex((a) => a.name === name);
            if (!previous) {
              emit('hyperliquid.market.listed', 'hyperliquid', { coin: name });
            } else if (
              options.assets.includes(name) &&
              previous.fundingDirection !== markets[name].fundingDirection
            ) {
              emit('hyperliquid.funding.changed', 'hyperliquid', {
                coin: name,
                previousDirection: previous.fundingDirection,
                direction: markets[name].fundingDirection,
                funding: contexts[index]?.funding,
              });
            }
          }
          for (const name of Object.keys(state.markets)) {
            if (!markets[name]) {
              emit('hyperliquid.market.delisted', 'hyperliquid', {
                coin: name,
              });
            }
          }
        }
        state.markets = markets;
      } catch (error) {
        console.error('Hyperliquid markets:', errorMessage(error));
      }
    }

    if (options.user) {
      const user = options.user;
      if (subscribed('hyperliquid.fill')) {
        try {
          if (state.fillsSince === null) {
            state.fillsSince = Date.now();
            state.seenFills = [];
          } else {
            const endTime = Date.now();
            let startTime = state.fillsSince;
            let seen = new Set(state.seenFills);
            const fills: UserFill[] = [];

            for (let page = 0; page < 5; page++) {
              const request: GetUserFillsByTimeRequest = {
                user,
                startTime,
                endTime,
                aggregateByTime: false,
              };
              const batch = await withTimeout(
                client.getUserFillsByTime(request),
              );
              fills.push(...batch);
              if (batch.length < 2000) {

                break;
              }
              const last = Math.max(...batch.map((f) => f.time));
              if (last <= startTime) {
                throw new Error('Cannot advance Hyperliquid fill pagination');
              }
              startTime = last;
            }
            fills.sort((a, b) => a.time - b.time);
            let cursor = state.fillsSince;
            for (const fill of fills) {
              const id = fill.time + ':' + fill.coin + ':' + fill.tid;
              if (fill.time < cursor || seen.has(id)) continue;
              if (fill.time > cursor) {
                cursor = fill.time;
                seen = new Set<string>();
              }
              seen.add(id);
              emit('hyperliquid.fill', 'hyperliquid', {
                user,
                coin: fill.coin,
                side: fill.side === 'B' ? 'buy' : 'sell',
                price: fill.px,
                size: fill.sz,
                time: fill.time,
                orderId: fill.oid,
                tradeId: fill.tid,
                hash: fill.hash,
              });
            }
            state.fillsSince = cursor;
            state.seenFills = [...seen];
          }
        } catch (error) {
          console.error('Hyperliquid fills:', errorMessage(error));
        }
      }

      if (subscribed('hyperliquid.position.changed')) {
        try {
          const account = await withTimeout(
            client.getPerpAccountSummary({ user }),
          );
          const positions: Record<string, number> = {};
          for (const { position } of account.assetPositions) {
            positions[position.coin] = Number(position.szi);
          }
          if (state.positions) {
            const coins = new Set([
              ...Object.keys(state.positions),
              ...Object.keys(positions),
            ]);
            for (const coin of coins) {
              const previousSize = state.positions[coin] ?? 0;
              const size = positions[coin] ?? 0;
              if (previousSize !== size) {
                const current: PerpPosition | undefined =
                  account.assetPositions.find(
                    (p) => p.position.coin === coin,
                  )?.position;
                emit('hyperliquid.position.changed', 'hyperliquid', {
                  user,
                  coin,
                  previousSize,
                  size,
                  change:
                    size === 0
                      ? 'closed'
                      : previousSize === 0
                        ? 'opened'
                        : 'changed',
                  entryPrice: current?.entryPx ?? null,
                });
              }
            }
          }
          state.positions = positions;
        } catch (error) {
          console.error('Hyperliquid positions:', errorMessage(error));
        }
      }
    }
  }
  return report;
}
// #endregion collection

function enqueue(
  state: State,
  subscribers: Subscriber[],
  options: Pick<Options, 'testnet'>,
  type: EventType,
  exchange: Exchange,
  data: unknown,
): void {
  const event: CryptoEvent = {
    id: randomUUID(),
    type,
    exchange,
    createdAt: new Date().toISOString(),
    network:
      exchange === 'hyperliquid' && options.testnet ? 'testnet' : 'mainnet',
    data,
  };
  for (const subscriber of subscribers) {
    if (
      subscriber.events.includes(type) &&
      (!subscriber.exchanges || subscriber.exchanges.includes(exchange))
    ) {
      state.deliveries.push({
        event,
        subscriber: subscriber.id,
        status: 'pending',
        attempts: 0,
        nextAttemptAt: 0,
        lastError: null,
      });
    }
  }
}

async function demo(options: Options): Promise<void> {
  const key = randomUUID() + randomUUID();
  const envName = 'CRYPTO_WEBHOOK_DEMO_SECRET';
  const previous = process.env[envName];
  process.env[envName] = key;
  const received: CryptoEvent[] = [];
  let failNext = true;
  const receiver = createReceiver([key], (event) => {
    received.push(event);
    console.log(
      'Received',
      event.type,
      event.exchange,
      JSON.stringify(event.data),
    );
  });
  const server = createServer((req, res) => {
    if (failNext) {
      failNext = false;
      req.resume();
      res.writeHead(503, { 'retry-after': '0' });
      res.end('Temporary failure');
      return;
    }
    receiver.emit('request', req, res);
  });
  try {
    const port = await listen(server, 0);
    const subscriber: Subscriber = {
      id: 'demo',
      url: 'http://127.0.0.1:' + port + '/webhook',
      secretEnv: envName,
      events: [...EVENT_TYPES],
    };
    const state = emptyState('demo');
    const emit = (type: EventType, exchange: Exchange, data: unknown) =>
      enqueue(state, [subscriber], options, type, exchange, data);
    await Promise.all(
      options.exchanges.map(async (exchange) => {
        try {
          const result = await withTimeout(tickersFor(exchange, options));
          emit('webhook.test', exchange, {
            prices: result.tickers.map((t) => ({
              asset: t.asset,
              symbol: t.symbol,
              quote: t.quote,
              price: t.price,
            })),
            missing: result.missing,
          });
        } catch (error) {
          console.error(exchange + ':', errorMessage(error));
        }
      }),
    );
    await deliver(state, [subscriber], () => {});
    for (const d of state.deliveries) {
      if (d.status === 'pending') d.nextAttemptAt = 0;
    }
    await deliver(state, [subscriber], () => {});
    const first = received[0];
    if (first) {
      const body = JSON.stringify(first);
      const timestamp = String(Math.floor(Date.now() / 1000));
      const duplicate = await fetch(subscriber.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-crypto-timestamp': timestamp,
          'x-crypto-event-id': first.id,
          'x-crypto-signature': sign(body, timestamp, key),
        },
        body,
      });
      const invalid = await fetch(subscriber.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-crypto-timestamp': timestamp,
          'x-crypto-event-id': first.id,
          'x-crypto-signature': 'sha256=invalid',
        },
        body,
      });
      console.log('Duplicate status:', duplicate.status);
      console.log('Invalid signature status:', invalid.status);
      await duplicate.body?.cancel();
      await invalid.body?.cancel();
    }
    const delivered = state.deliveries.filter(
      (d) => d.status === 'delivered',
    ).length;
    console.log(
      'Delivered ' +
        delivered +
        ' of ' +
        options.exchanges.length +
        ' exchanges',
    );
    if (delivered !== options.exchanges.length) process.exitCode = 1;
  } finally {
    if (server.listening) await close(server);
    if (previous === undefined) delete process.env[envName];
    else process.env[envName] = previous;
  }
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      config: { type: 'string', default: 'crypto-webhooks.json' },
      state: { type: 'string', default: 'crypto-webhooks-state.json' },
      received: { type: 'string', default: 'crypto-webhooks-received.json' },
      assets: { type: 'string', default: 'BTC,ETH' },
      exchanges: { type: 'string', default: EXCHANGES.join(',') },
      threshold: { type: 'string', default: '1' },
      interval: { type: 'string', default: '60' },
      port: { type: 'string', default: '8787' },
      user: { type: 'string' },
      event: { type: 'string' },
      testnet: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });
  const command = positionals[0] ?? 'help';
  if (command === 'help' || values.help) {
    console.log(
      'Commands: demo, init, receive, collect, watch, test, deliver, status, retry',
    );
    return;
  }
  if (positionals.length > 1) throw new Error('Unexpected positional argument');
  if (command === 'init') {
    mkdirSync(dirname(resolve(values.config)), { recursive: true });
    writeFileSync(
      values.config,
      JSON.stringify(initialSubscribers, null, 2) + '\n',
      { flag: 'wx', mode: 0o600 },
    );
    console.log('Created ' + values.config);
    return;
  }

  const exchanges = [
    ...new Set(values.exchanges.split(',').map((s) => s.trim())),
  ];
  if (!exchanges.every(isExchange)) throw new Error('Unknown exchange');
  if (values.user && !/^0x[a-fA-F0-9]{40}$/.test(values.user)) {
    throw new Error('--user must be a Hyperliquid public account address');
  }
  if (values.testnet && exchanges.length !== 1) {
    throw new Error('Use --testnet with --exchanges hyperliquid');
  }
  if (values.testnet && exchanges[0] !== 'hyperliquid') {
    throw new Error('Use --testnet with --exchanges hyperliquid');
  }
  const options: Options = {
    exchanges,
    assets: parseAssets(values.assets),
    threshold: positive(values.threshold, 'threshold'),
    testnet: values.testnet,
    user: values.user?.toLowerCase(),
  };
  if (command === 'demo') {
    await demo(options);
    return;
  }

  const controller = new AbortController();
  const stop = () => controller.abort();

  if (command === 'receive') {
    const port = positive(values.port, 'port');
    if (!Number.isInteger(port) || port > 65535)
      throw new Error('Invalid port');
    const keys = [secret('CRYPTO_WEBHOOK_SECRET')];
    if (process.env.CRYPTO_WEBHOOK_PREVIOUS_SECRET) {
      keys.push(secret('CRYPTO_WEBHOOK_PREVIOUS_SECRET'));
    }
    const received: CryptoEvent[] = existsSync(values.received)
      ? readJson<CryptoEvent[]>(values.received)
      : [];
    const server = createReceiver(
      keys,
      (event) => {
        received.push(event);
        if (received.length > 10_000) received.shift();
        try {
          saveJson(values.received, received);
        } catch (error) {
          received.pop();
          throw error;
        }
        console.log('Received', event.type, event.exchange, event.id);
      },
      new Set(received.map((event) => event.id)),
    );
    const actual = await listen(server, port);
    console.log('Listening on http://127.0.0.1:' + actual + '/webhook');
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    try {
      await new Promise<void>((done) =>
        controller.signal.addEventListener('abort', () => done(), {
          once: true,
        }),
      );
    } finally {
      process.removeListener('SIGINT', stop);
      process.removeListener('SIGTERM', stop);
      await close(server);
    }
    return;
  }

  if (
    !['collect', 'watch', 'test', 'deliver', 'status', 'retry'].includes(
      command,
    )
  ) {
    throw new Error('Unknown command: ' + command);
  }
  const scope = JSON.stringify({
    exchanges: [...options.exchanges].sort(),
    assets: [...options.assets].sort(),
    testnet: options.testnet,
    user: options.user ?? null,
  });
  const load = (): State => {
    if (!existsSync(values.state)) return emptyState(scope);
    const state = readJson<State>(values.state);
    if (state.version !== 1) throw new Error('Unsupported state version');
    return state;
  };
  if (command === 'status') {
    const state = load();
    console.table(
      state.deliveries.map((d) => ({
        event: d.event.id,
        type: d.event.type,
        exchange: d.event.exchange,
        subscriber: d.subscriber,
        status: d.status,
        attempts: d.attempts,
        lastError: d.lastError,
      })),
    );
    return;
  }

  const interval = positive(values.interval, 'interval');
  if (interval < 10 || interval > 3600) {
    throw new Error('--interval must be between 10 and 3600 seconds');
  }
  const subscribers = loadSubscribers(values.config);
  const stateFile = resolve(values.state);
  mkdirSync(dirname(stateFile), { recursive: true });
  const lock = stateFile + '.lock';
  let fd: number;
  try {
    fd = openSync(lock, 'wx', 0o600);
  } catch (error) {
    throw new Error(
      'Cannot lock ' +
        stateFile +
        ': ' +
        errorMessage(error) +
        '. Remove a stale lock only after checking that no sender is running.',
    );
  }
  let state: State;
  try {
    writeFileSync(fd, String(process.pid));
    closeSync(fd);
    state = load();
    if (
      ['collect', 'watch', 'test'].includes(command) &&
      state.scope !== scope
    ) {
      throw new Error(
        'The state file uses different exchanges, assets, network or account. Use a different --state file.',
      );
    }
    const unknown = state.deliveries.filter(
      (d) =>
        d.status === 'pending' &&
        !subscribers.some((s) => s.id === d.subscriber),
    );
    if (unknown.length) {
      throw new Error(
        'Pending deliveries refer to removed subscribers: ' +
          [...new Set(unknown.map((d) => d.subscriber))].join(', '),
      );
    }
    const save = () => saveJson(stateFile, state);
    const emit = (type: EventType, exchange: Exchange, data: unknown) =>
      enqueue(state, subscribers, options, type, exchange, data);

    if (command === 'retry') {
      for (const d of state.deliveries) {
        if (
          d.status === 'dead' &&
          (!values.event || d.event.id === values.event)
        ) {
          if (!subscribers.some((s) => s.id === d.subscriber)) {
            throw new Error('Restore subscriber ' + d.subscriber + ' first');
          }
          d.status = 'pending';
          d.attempts = 0;
          d.nextAttemptAt = 0;
        }
      }
      save();
    }
    if (command === 'test') {
      for (const exchange of options.exchanges) {
        emit('webhook.test', exchange, { message: 'Webhook delivery test' });
      }
      save();
    }

    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    do {
      if (command === 'collect' || command === 'watch') {
        const outstanding = state.deliveries.filter(
          (d) => d.status !== 'delivered',
        ).length;
        if (outstanding >= 10_000) {
          console.error(
            'Collection paused: 10,000 undelivered webhooks. Check the receivers.',
          );
        } else {
          await collect(state, subscribers, options, emit);
          save();
        }
      }
      await deliver(state, subscribers, save);
      if (command !== 'watch' || controller.signal.aborted) break;
      try {
        await sleep(interval * 1000, undefined, { signal: controller.signal });
      } catch (error) {
        if (!controller.signal.aborted) throw error;
      }
    } while (!controller.signal.aborted);

    if (command === 'collect' || command === 'watch') {
      if (state.unavailable.length) {
        console.error('Unavailable exchanges:', state.unavailable.join(', '));
      }
    }
    if (
      command !== 'watch' &&
      state.deliveries.some((d) => d.status !== 'delivered')
    ) {
      console.error(
        'Some webhooks remain undelivered. Run the status command.',
      );
      process.exitCode = 1;
    }
  } finally {
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
    if (existsSync(lock)) unlinkSync(lock);
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().then(
    () => process.exit(process.exitCode ?? 0),
    (error: unknown) => {
      console.error(errorMessage(error));
      process.exit(1);
    },
  );
}
