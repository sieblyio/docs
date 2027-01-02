import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  McpServer,
  ResourceTemplate,
} from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  RestClientV5,
  type AccountOrderV5,
  type CategoryV5,
  type KlineIntervalV3,
  type LinearInverseInstrumentInfoV5,
  type OHLCKlineV5,
  type OptionInstrumentInfoV5,
  type OrderbookResponseV5,
  type PositionV5,
  type RestClientOptions,
  type SpotInstrumentInfoV5,
  type TickerLinearInverseV5,
  type TickerOptionV5,
  type TickerSpotV5,
} from 'bybit-api';
import { z } from 'zod';

const categories = ['spot', 'linear', 'inverse', 'option'] as const;
const environments = ['mainnet', 'demo', 'testnet'] as const;
export type Environment = (typeof environments)[number];
type Instrument =
  | SpotInstrumentInfoV5
  | LinearInverseInstrumentInfoV5
  | OptionInstrumentInfoV5;
type DerivativesCategory = 'linear' | 'inverse';

const categorySchema = z
  .enum(categories)
  .describe(
    'spot, linear (USDT or USDC contracts), inverse (coin-margined contracts) or option',
  );
const derivativesSchema = z
  .enum(['linear', 'inverse'])
  .describe('linear or inverse perpetual and expiry futures');
const symbolSchema = z
  .string()
  .trim()
  .min(2)
  .max(80)
  .transform((value) => value.toUpperCase().split('/').join(''))
  .pipe(
    z
      .string()
      .regex(
        /^[\p{L}\p{N}]+(-[\p{L}\p{N}]+)*$/u,
        'Use a Bybit symbol such as BTCUSDT',
      ),
  )
  .describe(
    'Bybit symbol, for example BTCUSDT, BTCUSD or an option symbol from get_bybit_option_chain',
  );
const assetSchema = z
  .string()
  .trim()
  .min(1)
  .max(32)
  .regex(/^[\p{L}\p{N}]+$/u)
  .transform((value) => value.toUpperCase());
const depthSchema = z.number().int().min(1).max(25).default(10);
const cursorSchema = z.string().max(2048).optional();
const timeSchema = z.string().datetime({ offset: true });
const statisticsIntervals = [
  '5min',
  '15min',
  '30min',
  '1h',
  '4h',
  '1d',
] as const;

const intervals = {
  '1m': ['1', 60000],
  '5m': ['5', 300000],
  '15m': ['15', 900000],
  '30m': ['30', 1800000],
  '1h': ['60', 3600000],
  '4h': ['240', 14400000],
  '1d': ['D', 86400000],
  '1w': ['W', 604800000],
} satisfies Record<string, [KlineIntervalV3, number]>;
type Interval = keyof typeof intervals;

const readOnly = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};

export interface BybitMcpOptions {
  environment?: Environment;
  cacheMs?: number;
  /** Omit to expose public market data only. */
  credentials?: { key: string; secret: string };
}

class UserError extends Error {}

function num(value: unknown): number | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  if (value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function iso(value: unknown): string | null {
  const time = num(value);
  if (time === null || time <= 0) return null;
  const date = new Date(time);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function percent(value: unknown): number | null {
  const n = num(value);
  return n === null ? null : n * 100;
}

function basis(price: number | null, reference: number | null) {
  if (price === null || reference === null || reference === 0) return null;
  return ((price - reference) / reference) * 10000;
}

function first<T>(rows: T[], description: string): T {
  const row = rows[0];
  if (row === undefined)
    throw new UserError('No data available for ' + description + '.');
  return row;
}

function unwrap<T>(response: {
  retCode: number;
  retMsg: string;
  result: T;
}): T {
  if (response.retCode !== 0) {
    throw new Error('Bybit returned error ' + response.retCode + '.');
  }
  if (response.result === undefined || response.result === null) {
    throw new Error('Unexpected Bybit response.');
  }
  return response.result;
}

function safeError(error: unknown, privateData: boolean): string {
  if (privateData) {
    return 'Could not read Bybit account data. Check the API key permissions, IP whitelist and environment.';
  }
  if (error instanceof UserError) return error.message;
  return 'Could not read Bybit market data. Check the category, symbol and environment, then try again.';
}

function resolveSymbol(category: CategoryV5, symbol?: string): string {
  if (symbol) return symbol;
  if (category === 'inverse') return 'BTCUSD';
  if (category === 'option') {
    throw new UserError(
      'Specify an option symbol. Use get_bybit_option_chain to find one.',
    );
  }
  return 'BTCUSDT';
}

function isFutures(item: Instrument): item is LinearInverseInstrumentInfoV5 {
  return 'contractType' in item;
}
function isOption(item: Instrument): item is OptionInstrumentInfoV5 {
  return 'optionsType' in item;
}
function isPerpetual(item: Instrument): boolean {
  return isFutures(item) && /Perpetual$/.test(item.contractType);
}
function isExpiryFutures(item: LinearInverseInstrumentInfoV5): boolean {
  return /Futures$/.test(item.contractType);
}

function strikeOf(symbol: string): number | null {
  return num(symbol.split('-')[2]);
}

function quantityUnit(category: CategoryV5, item: Instrument): string {
  return category === 'inverse' ? item.quoteCoin : item.baseCoin;
}

function rules(category: CategoryV5, item: Instrument) {
  const futures = isFutures(item) ? item : undefined;
  const option = isOption(item) ? item : undefined;
  const spot = category === 'spot' ? (item as SpotInstrumentInfoV5) : undefined;
  return {
    category,
    symbol: item.symbol,
    product: spot ? 'spot' : option ? 'option' : futures?.contractType ?? null,
    status: item.status,
    baseCurrency: item.baseCoin,
    quoteCurrency: item.quoteCoin,
    settlementCurrency: spot
      ? null
      : futures?.settleCoin ?? option?.settleCoin ?? null,
    quantityUnit: quantityUnit(category, item),
    tickSize: item.priceFilter.tickSize,
    quantityStep: spot
      ? spot.lotSizeFilter.basePrecision
      : futures?.lotSizeFilter.qtyStep ?? option?.lotSizeFilter.qtyStep ?? null,
    minimumOrderQuantity: item.lotSizeFilter.minOrderQty,
    maximumLimitOrderQuantity: spot
      ? spot.lotSizeFilter.maxLimitOrderQty || spot.lotSizeFilter.maxOrderQty
      : item.lotSizeFilter.maxOrderQty,
    minimumOrderValue: spot
      ? num(spot.lotSizeFilter.minOrderAmt)
      : num(futures?.lotSizeFilter.minNotionalValue),
    expiry:
      option || (futures && isExpiryFutures(futures))
        ? iso(option?.deliveryTime ?? futures?.deliveryTime)
        : null,
    strike: option ? strikeOf(option.symbol) : null,
    optionType: option ? option.optionsType.toLowerCase() : null,
    maximumLeverage: futures ? num(futures.leverageFilter?.maxLeverage) : null,
    fundingIntervalMinutes:
      futures && isPerpetual(futures) ? num(futures.fundingInterval) : null,
  };
}

function derivativesTicker(ticker: TickerLinearInverseV5) {
  const mark = num(ticker.markPrice);
  const index = num(ticker.indexPrice);
  return {
    last: num(ticker.lastPrice),
    change24hPercent: percent(ticker.price24hPcnt),
    high24h: num(ticker.highPrice24h),
    low24h: num(ticker.lowPrice24h),
    volume24h: num(ticker.volume24h),
    turnover24h: num(ticker.turnover24h),
    bid: num(ticker.bid1Price),
    ask: num(ticker.ask1Price),
    markPrice: mark,
    indexPrice: index,
    markToIndexBasisPoints: basis(mark, index),
    openInterest: num(ticker.openInterest),
    openInterestValue: num(ticker.openInterestValue),
    fundingRate: num(ticker.fundingRate),
    nextFundingTime: iso(ticker.nextFundingTime),
    futuresBasis: num(ticker.basis),
    futuresBasisRate: num(ticker.basisRate),
  };
}

function spotTicker(ticker: TickerSpotV5) {
  return {
    last: num(ticker.lastPrice),
    change24hPercent: percent(ticker.price24hPcnt),
    high24h: num(ticker.highPrice24h),
    low24h: num(ticker.lowPrice24h),
    volume24h: num(ticker.volume24h),
    turnover24h: num(ticker.turnover24h),
    bid: num(ticker.bid1Price),
    ask: num(ticker.ask1Price),
  };
}

function optionTicker(ticker: TickerOptionV5) {
  return {
    last: num(ticker.lastPrice),
    change24hPercent: percent(ticker.change24h),
    bid: num(ticker.bid1Price),
    ask: num(ticker.ask1Price),
    markPrice: num(ticker.markPrice),
    indexPrice: num(ticker.indexPrice),
    underlyingPrice: num(ticker.underlyingPrice),
    impliedVolatility: {
      bid: num(ticker.bid1Iv),
      ask: num(ticker.ask1Iv),
      mark: num(ticker.markIv),
    },
    delta: num(ticker.delta),
    gamma: num(ticker.gamma),
    vega: num(ticker.vega),
    theta: num(ticker.theta),
    openInterest: num(ticker.openInterest),
    volume24h: num(ticker.volume24h),
  };
}

function levels(book: OrderbookResponseV5, side: 'a' | 'b') {
  return book[side]
    .map((level) => ({ price: Number(level[0]), quantity: Number(level[1]) }))
    .sort((a, b) => (side === 'b' ? b.price - a.price : a.price - b.price));
}

export function createBybitMcpServer(options: BybitMcpOptions = {}): McpServer {
  const environment = options.environment ?? 'mainnet';
  const cacheMs = options.cacheMs ?? 5000;
  const config: RestClientOptions = {
    testnet: environment === 'testnet',
    demoTrading: environment === 'demo',
    keepAlive: false,
  };
  // The public client never receives credentials.
  const api = new RestClientV5(config);
  const account: RestClientV5 | undefined = options.credentials
    ? new RestClientV5({ ...config, ...options.credentials })
    : undefined;
  const server = new McpServer(
    { name: 'bybit-mcp-server', version: '1.0.0' },
    {
      instructions:
        'Read-only Bybit V5 Spot, linear and inverse perpetual and futures, and options data. Environment: ' +
        environment +
        '. Discover markets with list_bybit_markets. The same symbol, such as BTCUSDT, can exist in both Spot and linear markets, so always specify the category.',
    },
  );

  const cache = new Map<string, { expires: number; value: Promise<unknown> }>();
  function cached<T>(
    key: string,
    load: () => Promise<T>,
    ttl: number = cacheMs,
  ): Promise<T> {
    if (ttl <= 0) return Promise.resolve().then(load);
    const now = Date.now();
    const hit = cache.get(key);
    if (hit && hit.expires > now) return hit.value as Promise<T>;
    for (const [k, entry] of cache) {
      if (entry.expires <= now) cache.delete(k);
    }
    if (cache.size >= 200) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    const value = Promise.resolve().then(load);
    cache.set(key, { expires: now + ttl, value });
    value.catch(() => {
      if (cache.get(key)?.value === value) cache.delete(key);
    });
    return value;
  }

  const payload = (data: unknown) =>
    JSON.stringify({
      environment,
      respondedAt: new Date().toISOString(),
      data,
    });

  async function result(
    load: () => Promise<unknown>,
    privateData = false,
  ): Promise<CallToolResult> {
    try {
      const data = await load();
      return { content: [{ type: 'text', text: payload(data) }] };
    } catch (error) {
      return {
        isError: true,
        content: [{ type: 'text', text: safeError(error, privateData) }],
      };
    }
  }

  function requireAccount(): RestClientV5 {
    if (!account) throw new Error('Account tools are disabled.');
    return account;
  }

  const metadataTtl = cacheMs > 0 ? Math.max(cacheMs, 300000) : 0;

  async function instrumentPage(
    category: CategoryV5,
    params: { symbol?: string; baseCoin?: string; cursor?: string },
  ): Promise<{ list: Instrument[]; nextPageCursor?: string }> {
    // Spot returns all matching pairs and does not use cursor pagination.
    const args = category === 'spot' ? params : { ...params, limit: 1000 };
    switch (category) {
      case 'spot':
        return unwrap(
          await api.getInstrumentsInfo({ ...args, category: 'spot' }),
        );
      case 'linear':
        return unwrap(
          await api.getInstrumentsInfo({ ...args, category: 'linear' }),
        );
      case 'inverse':
        return unwrap(
          await api.getInstrumentsInfo({ ...args, category: 'inverse' }),
        );
      case 'option':
        return unwrap(
          await api.getInstrumentsInfo({ ...args, category: 'option' }),
        );
    }
  }

  function requireInstrument(
    category: CategoryV5,
    given?: string,
  ): Promise<Instrument> {
    let symbol: string;
    try {
      symbol = resolveSymbol(category, given);
    } catch (error) {
      return Promise.reject(error);
    }
    return cached(
      ['instrument', category, symbol].join(':'),
      async () => {
      const response = await instrumentPage(category, { symbol });
      const item = response.list.find((row) => row.symbol === symbol);
      if (item) return item;
        throw new UserError(
          'No ' +
            category +
            ' instrument ' +
            symbol +
            ' in ' +
            environment +
            '. Check the category and use list_bybit_markets or get_bybit_option_chain.',
        );
      },
      metadataTtl,
    );
  }

  function instruments(category: CategoryV5, baseCoin?: string) {
    return cached(
      ['instruments', category, baseCoin ?? ''].join(':'),
      async () => {
        const all = new Map<string, Instrument>();
        let cursor: string | undefined;
        for (let page = 0; page < 5; page++) {
          const response = await instrumentPage(category, {
            ...(baseCoin && category !== 'spot' ? { baseCoin } : {}),
            ...(cursor ? { cursor } : {}),
          });
          for (const item of response.list) all.set(item.symbol, item);
          const next =
            category === 'spot'
              ? undefined
              : response.nextPageCursor || undefined;
          if (!next) return { list: [...all.values()], complete: true };
          if (next === cursor) break;
          cursor = next;
        }
        return { list: [...all.values()], complete: false };
      },
      metadataTtl,
    );
  }

  function derivatives(category: DerivativesCategory, symbol: string) {
    return cached(['futures-ticker', category, symbol].join(':'), async () => {
      const data = unwrap(await api.getTickers({ category, symbol }));
      return first(
        data.list.filter((row) => row.symbol === symbol),
        symbol,
      );
    });
  }

  function optionTickers(baseCoin: string) {
    return cached('option-tickers:' + baseCoin, async () =>
      unwrap(await api.getTickers({ category: 'option', baseCoin })),
    );
  }

  async function ticker(category: CategoryV5, item: Instrument) {
    const symbol = item.symbol;
    if (category === 'spot') {
      return cached('spot-ticker:' + symbol, async () => {
        const data = unwrap(await api.getTickers({ category: 'spot', symbol }));
        return spotTicker(
          first(
            data.list.filter((row) => row.symbol === symbol),
            symbol,
          ),
        );
      });
    }
    if (category === 'option') {
      return cached('option-ticker:' + symbol, async () => {
        const data = unwrap(
          await api.getTickers({ category: 'option', symbol }),
        );
        return optionTicker(
          first(
            data.list.filter((row) => row.symbol === symbol),
            symbol,
          ),
        );
      });
    }
    const data = derivativesTicker(await derivatives(category, symbol));
    if (isPerpetual(item)) return data;
    return { ...data, fundingRate: null, nextFundingTime: null };
  }

  function orderBook(category: CategoryV5, symbol: string, depth: number) {
    return cached(['book', category, symbol, depth].join(':'), async () =>
      unwrap(await api.getOrderbook({ category, symbol, limit: depth })),
    );
  }

  async function snapshot(
    category: CategoryV5,
    given: string | undefined,
    depth: number,
  ) {
    const item = await requireInstrument(category, given);
    const [current, book] = await Promise.all([
      ticker(category, item),
      orderBook(category, item.symbol, depth),
    ]);
    const bids = levels(book, 'b').slice(0, depth);
    const asks = levels(book, 'a').slice(0, depth);
    const bid = bids[0]?.price ?? null;
    const ask = asks[0]?.price ?? null;
    const mid = bid !== null && ask !== null ? (bid + ask) / 2 : null;
    const sum = (rows: typeof bids) =>
      rows.reduce((total, row) => total + row.quantity, 0);
    const bidQuantity = sum(bids);
    const askQuantity = sum(asks);
    return {
      instrument: rules(category, item),
      ticker: current,
      orderBook: {
        bids,
        asks,
        midpoint: mid,
        spread: bid !== null && ask !== null ? ask - bid : null,
        spreadBasisPoints:
          bid !== null && ask !== null ? basis(ask, mid) : null,
        bidQuantity,
        askQuantity,
        imbalance:
          bidQuantity + askQuantity > 0
            ? (bidQuantity - askQuantity) / (bidQuantity + askQuantity)
            : null,
        time: iso(book.ts),
      },
    };
  }

  const marketInput = {
    category: categorySchema.default('spot'),
    symbol: symbolSchema
      .optional()
      .describe(
        'Bybit symbol. Defaults to BTCUSDT for spot and linear, and BTCUSD for inverse. Required for options.',
      ),
  };
  const futuresInput = {
    category: derivativesSchema.default('linear'),
    symbol: symbolSchema
      .optional()
      .describe('Defaults to BTCUSDT for linear and BTCUSD for inverse'),
  };

  server.registerTool(
    'list_bybit_markets',
    {
      title: 'List Bybit markets',
      description:
        'Find Bybit Spot pairs, linear or inverse perpetuals and expiry futures, sorted by 24-hour turnover or symbol. For options, use get_bybit_option_chain.',
      inputSchema: {
        category: z.enum(['spot', 'linear', 'inverse']).default('spot'),
        query: z
          .string()
          .trim()
          .max(32)
          .optional()
          .describe('For example BTC or ETH'),
        currency: assetSchema
          .optional()
          .describe(
            'Quote currency for Spot, or settlement currency for derivatives, such as USDT or USDC',
          ),
        product: z
          .enum(['all', 'perpetual', 'futures'])
          .default('all')
          .describe(
            'Filter derivative contracts by perpetual or expiry futures',
          ),
        sort: z.enum(['turnover', 'name', 'change']).default('turnover'),
        limit: z.number().int().min(1).max(100).default(20),
      },
      annotations: readOnly,
    },
    ({ category, query, currency, product, sort, limit }) =>
      result(async () => {
        if (category === 'spot' && product !== 'all') {
          throw new UserError(
            'The product filter applies only to linear and inverse contracts.',
          );
        }
        type MarketTicker = {
          last: number | null;
          change24hPercent: number | null;
          volume24h: number | null;
          turnover24h: number | null;
          bid: number | null;
          ask: number | null;
        };
        const loadTickers = async (): Promise<Map<string, MarketTicker>> => {
          if (category === 'spot') {
            const data = unwrap(await api.getTickers({ category: 'spot' }));
            return new Map(
              data.list.map((row) => [row.symbol, spotTicker(row)]),
            );
          }
          const data = unwrap(await api.getTickers({ category }));
          return new Map(
            data.list.map((row) => {
              const t = derivativesTicker(row);
              return [
                row.symbol,
                {
                  last: t.last,
                  change24hPercent: t.change24hPercent,
                  volume24h: t.volume24h,
                  turnover24h: t.turnover24h,
                  bid: t.bid,
                  ask: t.ask,
                },
              ];
            }),
          );
        };
        const [listed, tickers] = await Promise.all([
          instruments(category),
          cached('all-tickers:' + category, loadTickers),
        ]);
        const needle = query?.toUpperCase().split('/').join('');
        const rows = listed.list
          .filter((item) => {
            if (item.status !== 'Trading') return false;
            if (needle && !item.symbol.toUpperCase().includes(needle))
              return false;
            if (currency) {
              const actual = isFutures(item) ? item.settleCoin : item.quoteCoin;
              if (actual !== currency) return false;
            }
            if (product === 'perpetual' && !isPerpetual(item)) return false;
            if (
              product === 'futures' &&
              !(isFutures(item) && isExpiryFutures(item))
            )
              return false;
            return true;
          })
          .map((item) => {
            const r = rules(category, item);
            return {
              symbol: item.symbol,
              product: r.product,
              settlementCurrency: r.settlementCurrency,
              quantityUnit: r.quantityUnit,
              expiry: r.expiry,
              ticker: tickers.get(item.symbol) ?? null,
            };
          });
        // Turnover is denominated differently across assets on inverse markets,
        // where it is in the base currency. Sort inverse markets by contract volume.
        const rank = (row: (typeof rows)[number]) => {
          if (sort === 'change')
            return row.ticker?.change24hPercent ?? -Infinity;
          if (sort === 'turnover') {
            return (
              (category === 'inverse'
                ? row.ticker?.volume24h
                : row.ticker?.turnover24h) ?? -Infinity
            );
          }
          return 0;
        };
        rows.sort((a, b) => {
          const x = rank(a),
            y = rank(b);
          if (x !== y) return x > y ? -1 : 1;
          return a.symbol.localeCompare(b.symbol);
        });
        return {
          category,
          catalogueComplete: listed.complete,
          total: rows.length,
          markets: rows.slice(0, limit),
        };
      }),
  );

  server.registerTool(
    'get_bybit_snapshot',
    {
      title: 'Get a Bybit market snapshot',
      description:
        'Read the price, 24-hour statistics, trading rules, order book and spread for a Bybit Spot pair, perpetual, expiry future or option.',
      inputSchema: { ...marketInput, depth: depthSchema },
      annotations: readOnly,
    },
    ({ category, symbol, depth }) =>
      result(() => snapshot(category, symbol, depth)),
  );

  server.registerTool(
    'get_bybit_candles',
    {
      title: 'Get Bybit candles',
      description:
        'Read up to 1000 Bybit candles, oldest first, with a summary of closed candles. Supports traded prices, mark prices and index prices. Options support mark-price candles only. Times are UTC.',
      inputSchema: {
        ...marketInput,
        interval: z
          .enum(['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w'])
          .default('1h'),
        priceType: z
          .enum(['auto', 'trade', 'mark', 'index'])
          .default('auto')
          .describe(
            'auto uses traded prices, except for options, which use mark prices',
          ),
        limit: z.number().int().min(1).max(1000).default(100),
        before: timeSchema
          .optional()
          .describe(
            'Only return candles that opened before this ISO 8601 time',
          ),
      },
      annotations: readOnly,
    },
    ({ category, symbol: given, interval, priceType, limit, before }) =>
      result(async () => {
        const selected =
          priceType === 'auto'
            ? category === 'option'
              ? 'mark'
              : 'trade'
            : priceType;
        if (category === 'spot' && selected !== 'trade') {
          throw new UserError('Bybit Spot provides traded-price candles only.');
        }
        if (category === 'option' && selected !== 'mark') {
          throw new UserError(
            'This tool provides mark-price candles only for options.',
          );
        }
        const item = await requireInstrument(category, given);
        const symbol = item.symbol;
        const [sdkInterval, duration] = intervals[interval as Interval];
        const data = await cached(
          JSON.stringify([
            'candles',
            category,
            symbol,
            interval,
            selected,
            limit,
            before,
          ]),
          async () => {
            const params = {
              symbol,
              interval: sdkInterval,
              limit,
              ...(before === undefined ? {} : { end: Date.parse(before) - 1 }),
            };
            if (selected === 'trade') {
              if (category === 'option')
                throw new UserError('Use mark-price candles for options.');
              const response = unwrap(
                await api.getKline({ ...params, category }),
              );
              return {
                rows: response.list.map((row) => ({
                  time: Number(row[0]),
                  open: Number(row[1]),
                  high: Number(row[2]),
                  low: Number(row[3]),
                  close: Number(row[4]),
                  volume: Number(row[5]) as number | null,
                  turnover: Number(row[6]) as number | null,
                })),
              };
            }
            let rows: OHLCKlineV5[];
            if (selected === 'mark') {
              if (category === 'spot')
                throw new UserError('Mark prices are unavailable for Spot.');
              rows = unwrap(
                await api.getMarkPriceKline({ ...params, category }),
              ).list;
            } else {
              if (category !== 'linear' && category !== 'inverse') {
                throw new UserError(
                  'Index prices are available for linear and inverse contracts.',
                );
              }
              rows = unwrap(
                await api.getIndexPriceKline({ ...params, category }),
              ).list;
            }
            return {
              rows: rows.map((row) => ({
                time: Number(row[0]),
                open: Number(row[1]),
                high: Number(row[2]),
                low: Number(row[3]),
                close: Number(row[4]),
                volume: null as number | null,
                turnover: null as number | null,
              })),
            };
          },
        );
        const now = Date.now();
        const unique = new Map(data.rows.map((row) => [row.time, row]));
        const candles = [...unique.values()]
          .filter(
            (row) => before === undefined || row.time < Date.parse(before),
          )
          .sort((a, b) => b.time - a.time)
          .slice(0, limit)
          .reverse()
          .map(({ time, ...row }) => ({
            openTime: new Date(time).toISOString(),
            ...row,
            closed: time + duration <= now,
          }));
        const closed = candles.filter((candle) => candle.closed);
        const opening = closed[0];
        const closing = closed[closed.length - 1];
        return {
          category,
          symbol,
          interval,
          priceType: selected,
          volumeUnit:
            selected === 'trade' ? quantityUnit(category, item) : null,
          returned: candles.length,
          closedSummary:
            opening && closing
              ? {
                  count: closed.length,
                  high: Math.max(...closed.map((candle) => candle.high)),
                  low: Math.min(...closed.map((candle) => candle.low)),
                  volume:
                    selected === 'trade'
                      ? closed.reduce(
                          (total, candle) => total + (candle.volume ?? 0),
                          0,
                        )
                      : null,
                  changePercent:
                    opening.open === 0
                      ? null
                      : ((closing.close - opening.open) / opening.open) * 100,
                }
              : null,
          candles,
        };
      }),
  );

  server.registerTool(
    'get_bybit_trades',
    {
      title: 'Get Bybit public trades',
      description:
        'Read recent public trades and total the buyer-initiated and seller-initiated volume. Bybit returns up to 60 recent Spot trades.',
      inputSchema: {
        ...marketInput,
        limit: z.number().int().min(1).max(100).default(50),
      },
      annotations: readOnly,
    },
    ({ category, symbol: given, limit }) =>
      result(async () => {
        const item = await requireInstrument(category, given);
        const count = category === 'spot' ? Math.min(limit, 60) : limit;
        const trades = await cached(
          ['trades', category, item.symbol, count].join(':'),
          async () =>
            unwrap(
              await api.getPublicTradingHistory({
                category,
                symbol: item.symbol,
                limit: count,
              }),
            ).list,
        );
        const total = (side: string) =>
          trades
            .filter((trade) => trade.side === side)
            .reduce((sum, trade) => sum + Number(trade.size), 0);
        return {
          category,
          symbol: item.symbol,
          quantityUnit: quantityUnit(category, item),
          buyVolume: total('Buy'),
          sellVolume: total('Sell'),
          blockTrades: trades.filter((trade) => trade.isBlockTrade).length,
          trades: trades.map((trade) => ({
            tradeId: trade.execId,
            price: num(trade.price),
            quantity: num(trade.size),
            takerSide: trade.side,
            blockTrade: trade.isBlockTrade,
            time: iso(trade.time),
          })),
        };
      }),
  );

  server.registerTool(
    'get_bybit_derivatives_data',
    {
      title: 'Get Bybit funding, open interest and account ratios',
      description:
        'Read mark and index prices, open interest history and long/short account ratios for linear or inverse contracts. Perpetuals also include funding history; expiry futures include basis.',
      inputSchema: {
        ...futuresInput,
        interval: z.enum(statisticsIntervals).default('1h'),
        limit: z.number().int().min(1).max(100).default(10),
      },
      annotations: readOnly,
    },
    ({ category, symbol: given, interval, limit }) =>
      result(async () => {
        const item = await requireInstrument(category, given);
        const symbol = item.symbol;
        const perpetual = isPerpetual(item);
        return cached(
          ['derivatives', category, symbol, interval, limit].join(':'),
          async () => {
            const [current, interest, ratios, funding] = await Promise.all([
              derivatives(category, symbol),
              api.getOpenInterest({
                category,
                symbol,
                intervalTime: interval,
                limit,
              }),
              api.getLongShortRatio({
                category,
                symbol,
                period: interval,
                limit,
              }),
              perpetual
                ? api.getFundingRateHistory({ category, symbol, limit })
                : Promise.resolve(undefined),
            ]);
            const currentData = derivativesTicker(current);
            const oi = unwrap(interest);
            const ratio = unwrap(ratios);
            return {
              category,
              symbol,
              quantityUnit: quantityUnit(category, item),
              ticker: perpetual
                ? currentData
                : { ...currentData, fundingRate: null, nextFundingTime: null },
              fundingHistory: funding
                ? unwrap(funding).list.map((row) => ({
                    time: iso(row.fundingRateTimestamp),
                    rate: num(row.fundingRate),
                  }))
                : null,
              interval,
              openInterestHistory: oi.list.map((row) => ({
                time: iso(row.timestamp),
                openInterest: num(row.openInterest),
                singleOpenInterest: num(row.singleOpenInterest),
              })),
              longShortAccountRatios: ratio.list.map((row) => ({
                time: iso(row.timestamp),
                longPercent: percent(row.buyRatio),
                shortPercent: percent(row.sellRatio),
              })),
            };
          },
        );
      }),
  );

  server.registerTool(
    'compare_bybit_markets',
    {
      title: 'Compare Bybit markets for one asset',
      description:
        'Compare Spot, linear and inverse perpetual and expiry futures for one base asset, including prices, differences from a reference market and funding.',
      inputSchema: {
        asset: assetSchema.default('BTC'),
        quoteCurrency: assetSchema
          .default('USDT')
          .describe('Quote currency of the Spot reference market'),
        limit: z.number().int().min(1).max(50).default(20),
      },
      annotations: readOnly,
    },
    ({ asset, quoteCurrency, limit }) =>
      result(async () => {
        const [
          spotList,
          linearList,
          inverseList,
          spotTickers,
          linearTickers,
          inverseTickers,
        ] = await Promise.all([
          instruments('spot'),
          instruments('linear', asset),
          instruments('inverse', asset),
          cached(
            'spot-all:' + asset,
            async () => unwrap(await api.getTickers({ category: 'spot' })).list,
          ),
          cached(
            ['futures-all', 'linear', asset].join(':'),
            async () =>
              unwrap(
                await api.getTickers({ category: 'linear', baseCoin: asset }),
              ).list,
          ),
          cached(
            ['futures-all', 'inverse', asset].join(':'),
            async () =>
              unwrap(
                await api.getTickers({ category: 'inverse', baseCoin: asset }),
              ).list,
          ),
        ]);
        type Row = {
          category: CategoryV5;
          symbol: string;
          product: string | null;
          quoteCurrency: string;
          settlementCurrency: string | null;
          expiry: string | null;
          last: number | null;
          markPrice: number | null;
          fundingRate: number | null;
        };
        const rows: Row[] = [];
        const spotMap = new Map(spotTickers.map((row) => [row.symbol, row]));
        for (const item of spotList.list) {
          if (item.baseCoin !== asset || item.status !== 'Trading') continue;
          if (item.quoteCoin !== quoteCurrency) continue;
          rows.push({
            category: 'spot',
            symbol: item.symbol,
            product: 'spot',
            quoteCurrency: item.quoteCoin,
            settlementCurrency: null,
            expiry: null,
            last: num(spotMap.get(item.symbol)?.lastPrice),
            markPrice: null,
            fundingRate: null,
          });
        }
        for (const group of [
          {
            category: 'linear' as const,
            list: linearList.list,
            tickers: linearTickers,
          },
          {
            category: 'inverse' as const,
            list: inverseList.list,
            tickers: inverseTickers,
          },
        ]) {
          const map = new Map(group.tickers.map((row) => [row.symbol, row]));
          for (const item of group.list) {
            if (
              item.baseCoin !== asset ||
              item.status !== 'Trading' ||
              !isFutures(item)
            )
              continue;
            const t = map.get(item.symbol);
            rows.push({
              category: group.category,
              symbol: item.symbol,
              product: item.contractType,
              quoteCurrency: item.quoteCoin,
              settlementCurrency: item.settleCoin,
              expiry: isExpiryFutures(item) ? iso(item.deliveryTime) : null,
              last: num(t?.lastPrice),
              markPrice: num(t?.markPrice),
              fundingRate: isPerpetual(item) ? num(t?.fundingRate) : null,
            });
          }
        }
        if (rows.length === 0)
          throw new UserError('No Bybit markets found for ' + asset + '.');
        rows.sort((a, b) => {
          const order = (row: Row) =>
            row.category === 'spot' ? 0 : row.expiry === null ? 1 : 2;
          return (
            order(a) - order(b) ||
            (a.expiry ?? '').localeCompare(b.expiry ?? '') ||
            a.symbol.localeCompare(b.symbol)
          );
        });
        const reference = rows.find((row) => row.last !== null && row.last > 0);
        return {
          asset,
          reference: reference
            ? {
                category: reference.category,
                symbol: reference.symbol,
                price: reference.last,
              }
            : null,
          note: 'Prices are not converted between quote currencies. Differences are calculated only when the quote currency matches, or when both are USD, USDT or USDC.',
          total: rows.length,
          markets: rows.slice(0, limit).map((row) => {
            const dollars = ['USD', 'USDT', 'USDC'];
            const comparable =
              reference !== undefined &&
              (row.quoteCurrency === reference.quoteCurrency ||
                (dollars.includes(row.quoteCurrency) &&
                  dollars.includes(reference.quoteCurrency)));
            return {
              ...row,
              differenceBasisPoints:
                comparable && reference
                  ? basis(row.last, reference.last)
                  : null,
            };
          }),
        };
      }),
  );

  server.registerTool(
    'list_bybit_option_assets',
    {
      title: 'List Bybit option underlyings',
      description:
        'List the underlying assets available for Bybit options and their settlement currencies.',
      inputSchema: {},
      annotations: readOnly,
    },
    () =>
      result(async () => {
        const data = await cached(
          'option-assets',
          async () => unwrap(await api.getOptionBaseCoins()).list,
          metadataTtl,
        );
        return {
          assets: data.map((row) => ({
            baseCurrency: row.baseCoin,
            quoteCurrency: row.quoteCoin,
            settlementCurrency: row.settleCoin,
          })),
        };
      }),
  );

  server.registerTool(
    'get_bybit_option_chain',
    {
      title: 'Get a Bybit option chain',
      description:
        'Read a Bybit option chain with calls and puts grouped by strike, including implied volatility, Greeks and open interest. Defaults to the nearest expiry and strikes closest to the underlying price.',
      inputSchema: {
        asset: assetSchema.default('BTC'),
        expiry: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional()
          .describe(
            'Expiry date in UTC, YYYY-MM-DD. Defaults to the nearest expiry',
          ),
        settlementCurrency: assetSchema
          .optional()
          .describe('For example USDT or USDC'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(25)
          .default(10)
          .describe('Number of strikes to return'),
      },
      annotations: readOnly,
    },
    ({ asset, expiry, settlementCurrency, limit }) =>
      result(async () => {
        const [listed, tickers] = await Promise.all([
          instruments('option', asset),
          optionTickers(asset),
        ]);
        const now = Date.now();
        const optionsList = listed.list.filter(
          (item): item is OptionInstrumentInfoV5 =>
            isOption(item) &&
            item.status === 'Trading' &&
            Number(item.deliveryTime) > now &&
            (!settlementCurrency || item.settleCoin === settlementCurrency),
        );
        if (optionsList.length === 0) {
          throw new UserError(
            'No live Bybit options found for ' +
              asset +
              '. Use list_bybit_option_assets.',
          );
        }
        const day = (item: OptionInstrumentInfoV5) =>
          new Date(Number(item.deliveryTime)).toISOString().slice(0, 10);
        const expiries = [...new Set(optionsList.map(day))].sort();
        const selected = expiry ?? first(expiries, asset + ' expiries');
        const chain = optionsList.filter((item) => day(item) === selected);
        if (chain.length === 0) {
          throw new UserError(
            'No ' +
              asset +
              ' options expire on ' +
              selected +
              '. Available expiries: ' +
              expiries.join(', ') +
              '.',
          );
        }
        const map = new Map(tickers.list.map((row) => [row.symbol, row]));
        type Pair = {
          strike: number;
          settlementCurrency: string;
          call?: string;
          put?: string;
        };
        const pairs = new Map<string, Pair>();
        for (const item of chain) {
          const strike = strikeOf(item.symbol);
          if (strike === null) continue;
          const key = item.settleCoin + ':' + strike;
          let pair = pairs.get(key);
          if (!pair) {
            pair = { strike, settlementCurrency: item.settleCoin };
            pairs.set(key, pair);
          }
          if (item.optionsType === 'Call') pair.call = item.symbol;
          else if (item.optionsType === 'Put') pair.put = item.symbol;
        }
        let underlying: number | null = null;
        for (const item of chain) {
          underlying = num(map.get(item.symbol)?.underlyingPrice);
          if (underlying !== null && underlying > 0) break;
        }
        const selectedPairs = [...pairs.values()];
        if (underlying !== null && underlying > 0) {
          const centre = underlying;
          selectedPairs.sort(
            (a, b) =>
              Math.abs(a.strike - centre) - Math.abs(b.strike - centre) ||
              a.settlementCurrency.localeCompare(b.settlementCurrency),
          );
        } else {
          selectedPairs.sort((a, b) => a.strike - b.strike);
        }
        const quote = (symbol: string | undefined) => {
          if (!symbol) return null;
          const t = map.get(symbol);
          return { symbol, quote: t ? optionTicker(t) : null };
        };
        let callInterest = 0;
        let putInterest = 0;
        for (const item of chain) {
          const interest = num(map.get(item.symbol)?.openInterest) ?? 0;
          if (item.optionsType === 'Call') callInterest += interest;
          else putInterest += interest;
        }
        return {
          asset,
          expiry: selected,
          availableExpiries: expiries,
          chainComplete: listed.complete,
          underlyingPrice: underlying,
          openInterestForExpiry: {
            calls: callInterest,
            puts: putInterest,
            putCallRatio: callInterest > 0 ? putInterest / callInterest : null,
          },
          strikes: selectedPairs
            .slice(0, limit)
            .sort(
              (a, b) =>
                a.strike - b.strike ||
                a.settlementCurrency.localeCompare(b.settlementCurrency),
            )
            .map((pair) => ({
              strike: pair.strike,
              settlementCurrency: pair.settlementCurrency,
              call: quote(pair.call),
              put: quote(pair.put),
            })),
        };
      }),
  );

  server.registerTool(
    'estimate_bybit_order_fill',
    {
      title: 'Estimate a Bybit order fill',
      description:
        'Estimate a fill against the top 25 order book levels without placing an order. Use the base currency for Spot, linear contracts and options, and the quote currency (usually USD) for inverse contracts.',
      inputSchema: {
        ...marketInput,
        side: z.enum(['buy', 'sell']),
        quantity: z.number().positive().max(1e12),
      },
      annotations: readOnly,
    },
    ({ category, symbol, side, quantity }) =>
      result(async () => {
        const item = await requireInstrument(category, symbol);
        const book = await orderBook(category, item.symbol, 25);
        const bookLevels = levels(book, side === 'buy' ? 'a' : 'b');
        const inverse = category === 'inverse';
        let remaining = quantity;
        let baseAmount = 0;
        let quoteAmount = 0;
        let levelsUsed = 0;
        for (const level of bookLevels) {
          if (remaining <= 0) break;
          if (level.price <= 0 || level.quantity <= 0) continue;
          const taken = Math.min(remaining, level.quantity);
          if (inverse) {
            quoteAmount += taken;
            baseAmount += taken / level.price;
          } else {
            baseAmount += taken;
            quoteAmount += taken * level.price;
          }
          remaining -= taken;
          levelsUsed++;
        }
        if (remaining < quantity * 1e-12) remaining = 0;
        const average = baseAmount > 0 ? quoteAmount / baseAmount : null;
        const best = bookLevels[0]?.price ?? null;
        const relative = basis(average, best);
        const r = rules(category, item);
        const step = num(r.quantityStep);
        const minimum = num(r.minimumOrderQuantity);
        const ratio = step ? quantity / step : null;
        return {
          category,
          symbol: item.symbol,
          side,
          quantityUnit: r.quantityUnit,
          requestedQuantity: quantity,
          filledQuantity: quantity - remaining,
          unfilledQuantity: remaining,
          complete: remaining === 0,
          baseAmount,
          baseCurrency: item.baseCoin,
          quoteAmount,
          quoteCurrency: item.quoteCoin,
          bestPrice: best,
          averagePrice: average,
          slippageBasisPoints:
            relative === null ? null : side === 'buy' ? relative : -relative,
          levelsUsed,
          meetsMinimumSize: minimum === null ? null : quantity >= minimum,
          matchesQuantityStep:
            ratio === null ? null : Math.abs(ratio - Math.round(ratio)) < 1e-7,
          time: iso(book.ts),
        };
      }),
  );

  if (account) {
    server.registerTool(
      'get_bybit_balances',
      {
        title: 'Get Bybit unified account balances',
        description:
          'Read balances and margin values from the Bybit Unified Trading Account. Total values are in USD.',
        inputSchema: {
          includeZero: z.boolean().default(false),
        },
        annotations: readOnly,
      },
      ({ includeZero }) =>
        result(async () => {
          const wallets = unwrap(
            await requireAccount().getWalletBalance({ accountType: 'UNIFIED' }),
          ).list;
          return {
            accounts: wallets.map((wallet) => ({
              accountType: wallet.accountType,
              totalUnit: 'USD',
              totalEquity: num(wallet.totalEquity),
              totalWalletBalance: num(wallet.totalWalletBalance),
              totalAvailableBalance: num(wallet.totalAvailableBalance),
              totalInitialMargin: num(wallet.totalInitialMargin),
              totalMaintenanceMargin: num(wallet.totalMaintenanceMargin),
              coins: wallet.coin
                .filter(
                  (coin) =>
                    includeZero ||
                    (num(coin.walletBalance) ?? 0) !== 0 ||
                    (num(coin.equity) ?? 0) !== 0,
                )
                .map((coin) => ({
                  coin: coin.coin,
                  walletBalance: num(coin.walletBalance),
                  equity: num(coin.equity),
                  usdValue: num(coin.usdValue),
                  borrowed: num(coin.borrowAmount),
                  unrealisedPnl: num(coin.unrealisedPnl),
                })),
            })),
          };
        }, true),
    );

    const accountInput = {
      symbol: symbolSchema.optional(),
      limit: z.number().int().min(1).max(50).default(20),
      cursor: cursorSchema.describe('nextCursor from the previous response'),
    };

    server.registerTool(
      'get_bybit_positions',
      {
        title: 'Get Bybit positions',
        description:
          'Read positions for linear or inverse contracts or options. Linear positions default to USDT settlement when no symbol is given. Returns one page at a time.',
        inputSchema: {
          ...accountInput,
          category: z.enum(['linear', 'inverse', 'option']).default('linear'),
          settlementCurrency: assetSchema.optional(),
        },
        annotations: readOnly,
      },
      ({ category, symbol, settlementCurrency, limit, cursor }) =>
        result(async () => {
          const settle =
            settlementCurrency ??
            (category === 'linear' && !symbol ? 'USDT' : undefined);
          const data = unwrap(
            await requireAccount().getPositionInfo({
              category,
              limit,
              ...(symbol ? { symbol } : {}),
              ...(settle ? { settleCoin: settle } : {}),
              ...(cursor ? { cursor } : {}),
            }),
          );
          return {
            category,
            settlementCurrency: settle ?? null,
            positions: data.list
              .filter((position: PositionV5) => (num(position.size) ?? 0) !== 0)
              .map((position: PositionV5) => ({
                symbol: position.symbol,
                side: position.side,
                positionIndex: position.positionIdx,
                size: num(position.size),
                averagePrice: num(position.avgPrice),
                value: num(position.positionValue),
                markPrice: num(position.markPrice),
                liquidationPrice: num(position.liqPrice),
                leverage: num(position.leverage),
                unrealisedPnl: num(position.unrealisedPnl),
                takeProfit: num(position.takeProfit),
                stopLoss: num(position.stopLoss),
                updatedAt: iso(position.updatedTime),
              })),
            nextCursor: data.nextPageCursor || null,
          };
        }, true),
    );

    server.registerTool(
      'get_bybit_open_orders',
      {
        title: 'Get Bybit open orders',
        description:
          'Read open orders in one Bybit market category. Returns one page at a time.',
        inputSchema: {
          ...accountInput,
          category: categorySchema.default('spot'),
        },
        annotations: readOnly,
      },
      ({ category, symbol, limit, cursor }) =>
        result(async () => {
          const data = unwrap(
            await requireAccount().getActiveOrders({
              category,
              openOnly: 0,
              limit,
              ...(symbol ? { symbol } : {}),
              ...(cursor ? { cursor } : {}),
            }),
          );
          return {
            category,
            orders: data.list.map((order: AccountOrderV5) => ({
              orderId: order.orderId,
              clientOrderId: order.orderLinkId,
              symbol: order.symbol,
              side: order.side,
              type: order.orderType,
              status: order.orderStatus,
              price: num(order.price),
              quantity: num(order.qty),
              filledQuantity: num(order.cumExecQty),
              remainingQuantity: num(order.leavesQty),
              averagePrice: num(order.avgPrice),
              reduceOnly: order.reduceOnly,
              createdAt: iso(order.createdTime),
            })),
            nextCursor: data.nextPageCursor || null,
          };
        }, true),
    );
  }

  server.registerResource(
    'bybit-market',
    new ResourceTemplate('bybit://market/{category}/{symbol}', {
      list: undefined,
    }),
    {
      title: 'Bybit market snapshot',
      description: 'For example bybit://market/linear/BTCUSDT',
      mimeType: 'application/json',
    },
    async (uri, variables) => {
      const category = categorySchema.safeParse(variables.category);
      let decoded: unknown = variables.symbol;
      try {
        if (typeof decoded === 'string') decoded = decodeURIComponent(decoded);
      } catch {
        throw new Error('Use a URI such as bybit://market/linear/BTCUSDT.');
      }
      const symbol = symbolSchema.safeParse(decoded);
      if (!category.success || !symbol.success) {
        throw new Error('Use a URI such as bybit://market/linear/BTCUSDT.');
      }
      try {
        return {
          contents: [
            {
              uri: uri.href,
              mimeType: 'application/json',
              text: payload(await snapshot(category.data, symbol.data, 5)),
            },
          ],
        };
      } catch (error) {
        throw new Error(safeError(error, false));
      }
    },
  );

  server.registerPrompt(
    'bybit_market_report',
    {
      title: 'Bybit market report',
      description: 'Prepare a factual report on a Bybit market',
      argsSchema: {
        category: z.enum(categories),
        symbol: z.string().min(2).max(80),
      },
    },
    ({ category, symbol }) => {
      const parsed = symbolSchema.safeParse(symbol);
      if (!parsed.success)
        throw new Error('Use a Bybit symbol such as BTCUSDT.');
      return {
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text:
                'Write a factual report on the Bybit ' +
                category +
                ' market ' +
                parsed.data +
                ' in ' +
                environment +
                '. Call get_bybit_snapshot and get_bybit_candles.' +
                (category === 'linear' || category === 'inverse'
                  ? ' Also call get_bybit_derivatives_data.'
                  : '') +
                ' Include the environment and data times, state the quantity units, distinguish closed candles from open ones, and say when data is unavailable. Do not include account data.',
            },
          },
        ],
      };
    },
  );

  return server;
}

export function optionsFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  requested?: Environment,
): BybitMcpOptions {
  const environment = z
    .enum(environments)
    .parse(requested ?? env.BYBIT_ENVIRONMENT ?? 'mainnet');
  const enabled = z
    .enum(['true', 'false'])
    .parse(env.BYBIT_MCP_ENABLE_ACCOUNT ?? 'false');
  if (enabled === 'false') return { environment };
  const prefix =
    environment === 'demo'
      ? 'BYBIT_DEMO'
      : environment === 'testnet'
        ? 'BYBIT_TESTNET'
        : 'BYBIT';
  for (const name of [prefix + '_API_KEY', prefix + '_API_SECRET']) {
    if (!env[name])
      throw new Error('Set ' + name + ' to enable account tools.');
  }
  return {
    environment,
    credentials: {
      key: env[prefix + '_API_KEY'] ?? '',
      secret: env[prefix + '_API_SECRET'] ?? '',
    },
  };
}

async function preview(options: BybitMcpOptions) {
  const server = createBybitMcpServer({ environment: options.environment });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'bybit-preview', version: '1.0.0' });
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  try {
    const calls = [
      {
        name: 'list_bybit_markets',
        arguments: { category: 'spot', currency: 'USDT', limit: 3 },
      },
      {
        name: 'get_bybit_snapshot',
        arguments: { category: 'inverse', symbol: 'BTCUSD', depth: 3 },
      },
      {
        name: 'get_bybit_candles',
        arguments: {
          category: 'spot',
          symbol: 'ETHUSDT',
          interval: '4h',
          limit: 3,
        },
      },
      {
        name: 'get_bybit_derivatives_data',
        arguments: { category: 'linear', symbol: 'BTCUSDT', limit: 3 },
      },
      { name: 'get_bybit_option_chain', arguments: { asset: 'BTC', limit: 2 } },
    ];
    for (const call of calls) {
      const response = await client.callTool(call);
      if (!Array.isArray(response.content)) {
        throw new Error('Unexpected response from ' + call.name);
      }
      console.log(
        call.name,
        response.content
          .flatMap((item) => (item.type === 'text' ? [String(item.text)] : []))
          .join('\n'),
      );
      if (response.isError) process.exitCode = 1;
    }
  } finally {
    await client.close();
    await server.close();
  }
}

async function main() {
  const args = process.argv.slice(2);
  let runPreview = false;
  let requested: Environment | undefined;
  for (const arg of args) {
    if (arg === '--preview') runPreview = true;
    else if (arg === '--demo-trading' || arg === '--testnet') {
      const next = arg === '--testnet' ? 'testnet' : 'demo';
      if (requested && requested !== next) {
        throw new Error('Choose either --demo-trading or --testnet, not both.');
      }
      requested = next;
    } else throw new Error('Unknown argument: ' + arg);
  }
  // Preview reads public data even when account access is enabled.
  const options: BybitMcpOptions = runPreview
    ? {
        environment: z
          .enum(environments)
          .parse(requested ?? process.env.BYBIT_ENVIRONMENT ?? 'mainnet'),
      }
    : optionsFromEnv(process.env, requested);
  if (runPreview) {
    await preview(options);
    return;
  }
  const server = createBybitMcpServer(options);
  let closing = false;
  const close = async () => {
    if (closing) return;
    closing = true;
    await server.close();
  };
  process.once('SIGINT', () => void close());
  process.once('SIGTERM', () => void close());
  await server.connect(new StdioServerTransport());
}
const entry = process.argv[1];
if (
  entry &&
  pathToFileURL(realpathSync(entry)).href ===
    pathToFileURL(realpathSync(new URL(import.meta.url))).href
) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
