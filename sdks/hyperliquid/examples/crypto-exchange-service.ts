import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer, type ServerResponse } from 'node:http';
import {
  RestClient as HyperliquidClient,
  type PerpMetaAndAssetContexts,
  type GetOrderBookRequest,
  type OrderBookResponse,
} from '@siebly/hyperliquid-api';
import { MainClient as BinanceClient, type SpotOrderBookParams } from 'binance';
import {
  RestClientV5 as BybitClient,
  type GetTickersParamsV5,
  type GetOrderbookParamsV5,
} from 'bybit-api';
import { RestClient as OkxClient } from 'okx-api';
import { RestClientV2 as BitgetClient } from 'bitget-api';
import { SpotClient as KucoinClient } from 'kucoin-api';
import { RestClient as GateClient, type GetSpotOrderBookReq } from 'gateio-api';
import {
  CBAdvancedTradeClient as CoinbaseClient,
  type GetAdvTradePublicProductsRequest,
} from 'coinbase-api';
import {
  SpotClient as KrakenClient,
  type SpotAssetPair,
  type SpotGetOrderBookParams,
} from '@siebly/kraken-api';
import { SpotClient as HtxClient, type SpotGetDepthReq } from '@siebly/htx-api';

import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

export const EXCHANGES = [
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
export type Exchange = (typeof EXCHANGES)[number];
type Numeric = string | number | null | undefined;

interface Market {
  exchange: Exchange;
  symbol: string;
  quote: 'USD' | 'USDC' | 'USDT';
  market: 'spot' | 'perpetual';
}
export interface Ticker extends Market {
  asset: string;
  price: number;
  change24hPercent: number | null;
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
export interface Level {
  price: number;
  size: number;
}
export interface Book extends Market {
  bids: Level[];
  asks: Level[];
  spreadPercent: number;
}
type RawBook = Omit<Book, 'exchange' | 'spreadPercent'> & {
  time?: string | number;
};

export interface Result<T> {
  exchange: Exchange;
  status: 'fresh' | 'cached' | 'stale' | 'unavailable';
  receivedAt: string | null;
  data: T | null;
  error: string | null;
}

export interface ServiceOptions {
  cacheMs?: number;
  staleMs?: number;
  timeoutMs?: number;
  concurrency?: number;
  maxCacheEntries?: number;
}

export class InputError extends Error {}

export function isExchange(value: string): value is Exchange {
  return EXCHANGES.some((exchange) => exchange === value);
}

export function parseAssets(input: string): string[] {
  const assets = input.split(',').map((item) => {
    const value = item.trim();
    // Hyperliquid uses a lowercase k for tokens quoted per 1,000 units.
    const asset = /^k[A-Z0-9]+$/.test(value) ? value : value.toUpperCase();
    if (!/^(?:[A-Z0-9]{1,20}|k[A-Z0-9]{1,19})$/.test(asset)) {
      throw new InputError('Use comma-separated tickers such as BTC,ETH');
    }
    return asset;
  });
  const unique = [...new Set(assets)].sort();
  if (unique.length > 10) throw new InputError('Use at most 10 assets');
  return unique;
}

export function parseExchanges(input?: string | null): Exchange[] {
  if (input === undefined || input === null) return [...EXCHANGES];
  return [
    ...new Set(
      input.split(',').map((item) => {
        const value = item.trim().toLowerCase();
        if (!isExchange(value)) {
          throw new InputError('Unknown exchange: ' + value);
        }
        return value;
      }),
    ),
  ];
}

function field(value: unknown, key: string): unknown {
  if (typeof value !== 'object' || value === null || !(key in value)) {
    return undefined;
  }
  return Reflect.get(value, key);
}

function httpStatus(error: unknown): number | undefined {
  for (const value of [
    field(error, 'status'),
    field(field(error, 'response'), 'status'),
  ]) {
    if (typeof value === 'number') return value;
  }
  return undefined;
}

class TimeoutError extends Error {
  constructor(ms: number) {
    super('Request timed out after ' + ms + ' ms');
  }
}

function retryable(error: unknown): boolean {
  const status = httpStatus(error);
  if (status !== undefined) return status >= 500 && status <= 599;
  const code = field(error, 'code');
  return (
    typeof code === 'string' &&
    [
      'ECONNRESET',
      'ECONNREFUSED',
      'EAI_AGAIN',
      'ETIMEDOUT',
      'ECONNABORTED',
    ].includes(code)
  );
}

function publicError(error: unknown): string {
  const status = httpStatus(error);
  if (status !== undefined) return 'Exchange returned HTTP ' + status;
  if (error instanceof TimeoutError) return error.message;
  return 'Exchange request failed or returned no usable data';
}

interface Health {
  requests: number;
  successes: number;
  failures: number;
  consecutiveFailures: number;
  pausedUntil: number;
  probing: boolean;
  lastLatencyMs: number | null;
}
interface CacheEntry<T> {
  value: T;
  receivedAt: number;
}

/** Create one service when the application starts and reuse it for every request. */
export function createExchangeService(options: ServiceOptions = {}) {
  const cacheMs = options.cacheMs ?? 10_000;
  const staleMs = options.staleMs ?? 60_000;
  const timeoutMs = options.timeoutMs ?? 8_000;
  const concurrency = options.concurrency ?? 5;
  const maxCacheEntries = options.maxCacheEntries ?? 200;
  for (const [name, value] of Object.entries({
    cacheMs,
    staleMs,
    timeoutMs,
    concurrency,
    maxCacheEntries,
  })) {
    if (!Number.isFinite(value) || value <= 0) {
      throw new InputError(name + ' must be a positive number');
    }
  }
  if (!Number.isInteger(concurrency) || !Number.isInteger(maxCacheEntries)) {
    throw new InputError('concurrency and maxCacheEntries must be integers');
  }

  const cacheSizes: (() => number)[] = [];
  const health = new Map<Exchange, Health>(
    EXCHANGES.map((exchange) => [
      exchange,
      {
        requests: 0,
        successes: 0,
        failures: 0,
        consecutiveFailures: 0,
        pausedUntil: 0,
        probing: false,
        lastLatencyMs: null,
      },
    ]),
  );

  let active = 0;
  const queue: (() => void)[] = [];
  async function limited<T>(task: () => Promise<T>): Promise<T> {
    if (active >= concurrency) {
      await new Promise<void>((resolve) => queue.push(resolve));
    } else {
      active++;
    }
    try {
      return await task();
    } finally {
      const next = queue.shift();
      if (next) next();
      else active--;
    }
  }

  async function timed<T>(task: () => Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        task(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new TimeoutError(timeoutMs)),
            timeoutMs,
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  const clients = {
    hyperliquid: new HyperliquidClient(),
    binance: new BinanceClient({ parseExceptions: false }),
    bybit: new BybitClient({ throwExceptions: true }),
    okx: new OkxClient(),
    bitget: new BitgetClient(),
    kucoin: new KucoinClient(),
    gateio: new GateClient(),
    coinbase: new CoinbaseClient(),
    kraken: new KrakenClient(),
    htx: new HtxClient(),
  };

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

  const kraken = clients.kraken;
  let krakenPairs: Promise<Record<string, SpotAssetPair>> | undefined;

  function requestKrakenPairs() {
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
          await clients.hyperliquid.getPerpAssetContexts();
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
        const tickers = await clients.binance.get24hrChangeStatistics({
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
        const res = await clients.bybit.getTickers(params);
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
        const tickers = await clients.okx.getTickers({ instType: 'SPOT' });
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
        const res = await clients.bitget.getSpotTicker();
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
        const res = await clients.kucoin.getTickers();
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
        const tickers = await clients.gateio.getSpotTicker();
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
        const res = await clients.coinbase.getPublicProducts(params);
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
          requestKrakenPairs(),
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
        const client = clients.htx;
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

  function level(
    price: string | number | undefined,
    size: string | number | undefined,
  ): Level {
    const p = Number(price);
    const s = Number(size);
    if (
      price === undefined ||
      size === undefined ||
      price === '' ||
      size === '' ||
      !Number.isFinite(p) ||
      !Number.isFinite(s) ||
      p <= 0 ||
      s < 0
    ) {
      throw new Error('The exchange returned an invalid order book level');
    }
    return { price: p, size: s };
  }

  function pairs(rows: ReadonlyArray<ReadonlyArray<string | number>>): Level[] {
    return rows.map((row) => level(row[0], row[1]));
  }

  function required<T>(value: T | null | undefined, exchange: string): T {
    if (value === null || value === undefined) {
      throw new Error('No order book returned by ' + exchange);
    }
    return value;
  }

  async function requestBook(
    exchange: Exchange,
    asset: string,
    depth: number,
  ): Promise<RawBook> {
    const usdt = { quote: 'USDT', market: 'spot' } as const;
    switch (exchange) {
      case 'hyperliquid': {
        const params: GetOrderBookRequest = { coin: asset };
        const book: OrderBookResponse = required(
          await clients.hyperliquid.getOrderBook(params),
          exchange,
        );
        const [bids, asks] = book.levels;
        return {
          symbol: book.coin,
          quote: 'USDC',
          market:
            book.coin.startsWith('@') || book.coin.includes('/')
              ? 'spot'
              : 'perpetual',
          time: book.time,
          bids: bids.map((l) => level(l.px, l.sz)),
          asks: asks.map((l) => level(l.px, l.sz)),
        };
      }
      case 'binance': {
        const symbol = asset + 'USDT';
        const params: SpotOrderBookParams = { symbol, limit: depth };
        const book = await clients.binance.getOrderBook(params);
        return {
          ...usdt,
          symbol,
          bids: pairs(book.bids),
          asks: pairs(book.asks),
        };
      }
      case 'bybit': {
        const symbol = asset + 'USDT';
        const params: GetOrderbookParamsV5 = {
          category: 'spot',
          symbol,
          limit: depth,
        };
        const res = await clients.bybit.getOrderbook(params);
        if (res.retCode !== 0) throw new Error(res.retMsg);
        return {
          ...usdt,
          symbol,
          time: res.result.ts,
          bids: pairs(res.result.b),
          asks: pairs(res.result.a),
        };
      }
      case 'okx': {
        const symbol = asset + '-USDT';
        const [book] = await clients.okx.getOrderBook({
          instId: symbol,
          sz: String(depth),
        });
        const data = required(book, exchange);
        return {
          ...usdt,
          symbol,
          time: data.ts,
          bids: pairs(data.bids),
          asks: pairs(data.asks),
        };
      }
      case 'bitget': {
        const symbol = asset + 'USDT';
        const res = await clients.bitget.getSpotOrderBookDepth({
          symbol,
          type: 'step0',
          limit: String(depth),
        });
        const book = required(res.data, exchange);
        return {
          ...usdt,
          symbol,
          time: book.ts,
          bids: pairs(book.bids),
          asks: pairs(book.asks),
        };
      }
      case 'kucoin': {
        const symbol = asset + '-USDT';
        const res = await clients.kucoin.getOrderBookLevel100({ symbol });
        const book = required(res.data, exchange);
        return {
          ...usdt,
          symbol,
          time: book.time,
          bids: pairs(book.bids),
          asks: pairs(book.asks),
        };
      }
      case 'gateio': {
        const symbol = asset + '_USDT';
        const params: GetSpotOrderBookReq = {
          currency_pair: symbol,
          limit: depth,
        };
        const book = await clients.gateio.getSpotOrderBook(params);
        return {
          ...usdt,
          symbol,
          time: book.update,
          bids: pairs(book.bids),
          asks: pairs(book.asks),
        };
      }
      case 'coinbase': {
        const symbol = asset + '-USD';
        const { pricebook } = await clients.coinbase.getPublicProductBook({
          product_id: symbol,
          limit: depth,
        });
        return {
          symbol,
          quote: 'USD',
          market: 'spot',
          time: pricebook.time,
          bids: pricebook.bids.map((l) => level(l.price, l.size)),
          asks: pricebook.asks.map((l) => level(l.price, l.size)),
        };
      }
      case 'kraken': {
        const pair = (asset === 'BTC' ? 'XBT' : asset) + 'USD';
        const params: SpotGetOrderBookParams = { pair, count: depth };
        const res = await clients.kraken.getOrderBook(params);
        const [entry] = Object.entries(res.result);
        const [symbol, book] = required(entry, exchange);
        return {
          symbol,
          quote: 'USD',
          market: 'spot',
          bids: pairs(book.bids),
          asks: pairs(book.asks),
        };
      }
      case 'htx': {
        const symbol = asset.toLowerCase() + 'usdt';
        const params: SpotGetDepthReq = {
          symbol,
          type: 'step0',
          depth: [5, 10, 20, 30].find((n) => n >= depth),
        };
        const res = await clients.htx.getMarketDepth(params);
        const book = required(res.tick, exchange);
        return {
          ...usdt,
          symbol,
          time: book.ts,
          bids: pairs(book.bids),
          asks: pairs(book.asks),
        };
      }
    }
  }

  function createStore<T>(prefix: string) {
    const cache = new Map<string, CacheEntry<T>>();
    const pending = new Map<string, Promise<Result<T>>>();
    cacheSizes.push(() => cache.size);

    function fallback(
      key: string,
      exchange: Exchange,
      error: string,
    ): Result<T> {
      const previous = cache.get(key);
      if (previous && Date.now() - previous.receivedAt <= cacheMs + staleMs) {
        return {
          exchange,
          status: 'stale',
          receivedAt: new Date(previous.receivedAt).toISOString(),
          data: previous.value,
          error,
        };
      }
      return {
        exchange,
        status: 'unavailable',
        receivedAt: null,
        data: null,
        error,
      };
    }

    async function cached(
      exchange: Exchange,
      resource: string,
      read: () => Promise<T>,
    ): Promise<Result<T>> {
      const key = prefix + ':' + exchange + ':' + resource;
      const entry = cache.get(key);
      if (entry && Date.now() - entry.receivedAt < cacheMs) {
        cache.delete(key);
        cache.set(key, entry);
        return {
          exchange,
          status: 'cached',
          receivedAt: new Date(entry.receivedAt).toISOString(),
          data: entry.value,
          error: null,
        };
      }
      const existing = pending.get(key);
      if (existing) return existing;

      const state = health.get(exchange)!;
      if (state.pausedUntil > Date.now() || state.probing) {
        return fallback(
          key,
          exchange,
          'Exchange requests are temporarily paused',
        );
      }
      if (queue.length >= 100) {
        return fallback(key, exchange, 'Request queue is full');
      }

      const recovering = state.pausedUntil !== 0;
      if (recovering) state.probing = true;

      const request: Promise<Result<T>> = Promise.resolve().then(
        async (): Promise<Result<T>> => {
          try {
            const value = await limited(async () => {
              // Another request may have paused this exchange while this one waited.
              if (state.pausedUntil > Date.now()) {
                throw new Error('Exchange requests are temporarily paused');
              }
              for (let attempt = 1; ; attempt++) {
                const started = Date.now();
                state.requests++;
                try {
                  const result = await timed(read);
                  state.lastLatencyMs = Date.now() - started;
                  return result;
                } catch (error) {
                  if (attempt >= 2 || recovering || !retryable(error))
                    throw error;
                  await sleep(250 + Math.floor(Math.random() * 250));
                }
              }
            });
            const receivedAt = Date.now();
            cache.delete(key);
            cache.set(key, { value, receivedAt });
            while (cache.size > maxCacheEntries) {
              const oldest = cache.keys().next().value;
              if (oldest === undefined) break;
              cache.delete(oldest);
            }
            state.successes++;
            state.consecutiveFailures = 0;
            state.pausedUntil = 0;
            return {
              exchange,
              status: 'fresh',
              receivedAt: new Date(receivedAt).toISOString(),
              data: value,
              error: null,
            };
          } catch (error) {
            state.failures++;
            state.consecutiveFailures++;
            const status = httpStatus(error);
            if (
              status === 429 ||
              status === 418 ||
              recovering ||
              state.consecutiveFailures >= 3
            ) {
              state.pausedUntil = Date.now() + 30_000;
            }
            return fallback(key, exchange, publicError(error));
          } finally {
            state.probing = false;
            pending.delete(key);
          }
        },
      );
      pending.set(key, request);
      return request;
    }

    return cached;
  }
  const tickerStore = createStore<{ tickers: Ticker[]; missing: string[] }>(
    'tickers',
  );
  const bookStore = createStore<Book>('books');

  async function getTickers(
    assetInput: string,
    exchanges: readonly Exchange[] = EXCHANGES,
  ) {
    const assets = parseAssets(assetInput);
    return Promise.all(
      exchanges.map((exchange) =>
        tickerStore(exchange, assets.join(','), async () => {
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
              change24hPercent:
                t.change !== undefined
                  ? num(t.change)
                  : open !== null && open > 0
                    ? ((price - open) / open) * 100
                    : null,
              quoteVolume24h: num(t.quoteVolume),
            });
          }
          return { tickers, missing };
        }),
      ),
    );
  }

  async function getOrderBooks(
    assetInput: string,
    exchanges: readonly Exchange[] = EXCHANGES,
  ) {
    const assets = parseAssets(assetInput);
    if (assets.length !== 1)
      throw new InputError('Use one asset for order books');
    const asset = assets[0]!;
    return Promise.all(
      exchanges.map((exchange) =>
        bookStore(exchange, asset, async (): Promise<Book> => {
          const raw = await requestBook(exchange, asset, 10);
          const bids = raw.bids
            .filter((l) => l.size > 0)
            .sort((a, b) => b.price - a.price)
            .slice(0, 10);
          const asks = raw.asks
            .filter((l) => l.size > 0)
            .sort((a, b) => a.price - b.price)
            .slice(0, 10);
          const bid = bids[0];
          const ask = asks[0];
          if (!bid || !ask) throw new Error('The order book has an empty side');
          const mid = (bid.price + ask.price) / 2;
          return {
            exchange,
            symbol: raw.symbol,
            quote: raw.quote,
            market: raw.market,
            bids,
            asks,
            spreadPercent: ((ask.price - bid.price) / mid) * 100,
          };
        }),
      ),
    );
  }

  function getHealth() {
    return {
      activeRequests: active,
      queuedRequests: queue.length,
      cacheEntries: cacheSizes.reduce((total, size) => total + size(), 0),
      exchanges: EXCHANGES.map((exchange) => {
        const h = health.get(exchange)!;
        return {
          exchange,
          requests: h.requests,
          successes: h.successes,
          failures: h.failures,
          consecutiveFailures: h.consecutiveFailures,
          pausedUntil:
            h.pausedUntil > Date.now()
              ? new Date(h.pausedUntil).toISOString()
              : null,
          lastLatencyMs: h.lastLatencyMs,
        };
      }),
    };
  }

  return { getTickers, getOrderBooks, getHealth };
}

export type ExchangeService = ReturnType<typeof createExchangeService>;

let cliService: ExchangeService;
async function startServer() {
  const port = Number(process.env.PORT ?? '8080');
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be an integer between 1 and 65535');
  }
  const token = process.env.EXCHANGE_SERVICE_TOKEN;
  const digest = (value: string) => createHash('sha256').update(value).digest();

  function json(response: ServerResponse, status: number, body: unknown) {
    response.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    response.end(JSON.stringify(body));
  }

  const page =
    "<!doctype html>\n<html lang=\"en-GB\">\n<head>\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n<title>Crypto exchange market data</title>\n<style>\nbody { font-family: system-ui, sans-serif; margin: 2rem; }\ntable { border-collapse: collapse; width: 100%; margin-bottom: 2rem; }\nth, td { padding: .5rem; border-bottom: 1px solid #ddd; text-align: left; }\n</style>\n</head>\n<body>\n<h1>Crypto exchange market data</h1>\n<form id=\"form\">\n<label>Assets <input id=\"assets\" value=\"BTC,ETH,SOL\"></label>\n<button>Load market data</button>\n</form>\n<p id=\"message\" role=\"status\"></p>\n<h2>Prices</h2>\n<table><thead><tr><th>Exchange</th><th>Asset</th><th>Price</th><th>Quote</th><th>24-hour change (%)</th><th>Status</th></tr></thead><tbody id=\"prices\"></tbody></table>\n<h2>Order book for the first asset</h2>\n<table><thead><tr><th>Exchange</th><th>Best bid</th><th>Best ask</th><th>Spread (%)</th><th>Quote</th><th>Status</th></tr></thead><tbody id=\"books\"></tbody></table>\n<script>\nfunction render(id, rows) {\n  document.getElementById(id).replaceChildren(...rows.map(values => {\n    const tr = document.createElement('tr');\n    for (const value of values) {\n      const td = document.createElement('td');\n      td.textContent = value === null || value === undefined ? 'n/a' :\n        typeof value === 'number' ? String(Number(value.toFixed(6))) : String(value);\n      tr.appendChild(td);\n    }\n    return tr;\n  }));\n}\nasync function get(path) {\n  const response = await fetch(path);\n  const body = await response.json();\n  if (!response.ok) throw new Error(body.error || 'Request failed');\n  return body.results;\n}\nlet loading = false;\ndocument.getElementById('form').addEventListener('submit', async event => {\n  event.preventDefault();\n  if (loading) return;\n  loading = true;\n  const message = document.getElementById('message');\n  message.textContent = 'Loading...';\n  try {\n    const assets = document.getElementById('assets').value;\n    const first = assets.split(',')[0].trim();\n    const [prices, books] = await Promise.all([\n      get('/api/tickers?assets=' + encodeURIComponent(assets)),\n      get('/api/orderbooks?asset=' + encodeURIComponent(first))\n    ]);\n    render('prices', prices.flatMap(r => r.data ?\n      r.data.tickers.map(t => [r.exchange, t.asset, t.price, t.quote, t.change24hPercent, r.status]) :\n      [[r.exchange, null, null, null, null, r.status + ': ' + r.error]]));\n    render('books', books.map(r => r.data ?\n      [r.exchange, r.data.bids[0].price, r.data.asks[0].price, r.data.spreadPercent, r.data.quote, r.status] :\n      [r.exchange, null, null, null, null, r.status + ': ' + r.error]));\n    const missing = prices.flatMap(r => r.data && r.data.missing.length ?\n      [r.exchange + ': ' + r.data.missing.join(', ')] : []);\n    message.textContent = missing.length ? 'No price for ' + missing.join('; ') : 'Updated';\n  } catch (error) {\n    message.textContent = error instanceof Error ? error.message : String(error);\n  } finally {\n    loading = false;\n  }\n});\ndocument.getElementById('form').requestSubmit();\n</script>\n</body>\n</html>";

  let outstanding = 0;
  const server = createServer(async (request, response) => {
    if (request.method !== 'GET') {
      response.setHeader('Allow', 'GET');
      json(response, 405, { error: 'Use GET' });
      return;
    }
    const url = new URL(request.url ?? '/', 'http://127.0.0.1:' + port);
    if (url.pathname === '/') {
      response.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      response.end(page);
      return;
    }
    if (
      !['/api/tickers', '/api/orderbooks', '/api/health'].includes(url.pathname)
    ) {
      json(response, 404, { error: 'Unknown route' });
      return;
    }
    if (
      token &&
      !timingSafeEqual(
        digest(request.headers.authorization ?? ''),
        digest('Bearer ' + token),
      )
    ) {
      response.setHeader('WWW-Authenticate', 'Bearer');
      json(response, 401, { error: 'A valid bearer token is required' });
      return;
    }
    if (url.pathname === '/api/health') {
      json(response, 200, cliService.getHealth());
      return;
    }
    if (outstanding >= 20) {
      response.setHeader('Retry-After', '1');
      json(response, 503, { error: 'Too many concurrent requests' });
      return;
    }
    outstanding++;
    try {
      const exchanges = parseExchanges(url.searchParams.get('exchanges'));
      const results: Result<unknown>[] =
        url.pathname === '/api/tickers'
          ? await cliService.getTickers(
              url.searchParams.get('assets') ?? 'BTC',
              exchanges,
            )
          : await cliService.getOrderBooks(
              url.searchParams.get('asset') ?? 'BTC',
              exchanges,
            );
      const unavailable = results.every((result) => result.data === null);
      json(response, unavailable ? 503 : 200, { results });
    } catch (error) {
      if (error instanceof InputError) {
        json(response, 400, { error: error.message });
      } else {
        console.error('Market data request failed');
        json(response, 500, { error: 'Market data request failed' });
      }
    } finally {
      outstanding--;
    }
  });

  server.listen(port, '127.0.0.1', () => {
    console.log('Open http://127.0.0.1:' + port);
  });
  server.on('error', (error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
  function stop() {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  }
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

async function main() {
  cliService = createExchangeService();
  const args = process.argv.slice(2);
  if (args[0] === '--serve') {
    await startServer();
    return;
  }
  const [input = 'BTC,ETH,SOL', exchanges] = args;
  const results = await cliService.getTickers(input, parseExchanges(exchanges));
  console.log(JSON.stringify(results, null, 2));
  if (results.every((result) => result.data === null)) process.exitCode = 1;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
