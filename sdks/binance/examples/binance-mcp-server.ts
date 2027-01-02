import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  McpServer,
  ResourceTemplate,
} from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import {
  MainClient,
  USDMClient,
  type FuturesSymbolFilter,
  type Kline,
  type KlineInterval,
  type OrderBookRow,
  type SpotAssetBalance,
  type SymbolFilter,
} from 'binance';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';

export type Environment = 'mainnet' | 'demo';
type Market = 'spot' | 'usdm';

const marketSchema = z
  .enum(['spot', 'usdm'])
  .default('spot')
  .describe('spot for Binance Spot or usdm for Binance USD-M Futures');
const symbolSchema = z
  .string()
  .trim()
  .min(2)
  .max(32)
  .transform((value) => value.toUpperCase().replace(/[/_-]/g, ''))
  .pipe(z.string().regex(/^[\p{L}\p{N}]+$/u, 'Use a pair such as BTCUSDT'))
  .describe('Trading pair, for example BTCUSDT or BTC/USDT');
const assetSchema = z
  .string()
  .trim()
  .min(1)
  .max(32)
  .regex(/^[\p{L}\p{N}]+$/u)
  .transform((value) => value.toUpperCase());
const intervalSchema = z.enum([
  '1m',
  '5m',
  '15m',
  '30m',
  '1h',
  '4h',
  '1d',
  '1w',
] as const);
const depthSchema = z.number().int().min(1).max(50).default(10);

const readOnly = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};

export interface BinanceMcpOptions {
  environment?: Environment;
  cacheMs?: number;
  /** Omit to expose public market data only. */
  accountClients?: { spot: MainClient; futures: USDMClient };
}

interface MarketInfo {
  symbol: string;
  status: string;
  baseAsset: string;
  quoteAsset: string;
  contractType: string | null;
  filters: Array<SymbolFilter | FuturesSymbolFilter>;
}

function iso(time: number | string | undefined): string | null {
  if (time === undefined) return null;
  const value = Number(time);
  return Number.isFinite(value) && value > 0
    ? new Date(value).toISOString()
    : null;
}

function levels(rows: OrderBookRow[], depth: number) {
  return rows.slice(0, depth).map(([price, quantity]) => ({
    price: Number(price),
    quantity: Number(quantity),
  }));
}

function describeFilters(filters: MarketInfo['filters']) {
  let tickSize: string | null = null;
  let minPrice: string | null = null;
  let maxPrice: string | null = null;
  let minQuantity: string | null = null;
  let maxQuantity: string | null = null;
  let quantityStep: string | null = null;
  let minNotional: string | null = null;
  for (const filter of filters) {
    if (filter.filterType === 'PRICE_FILTER') {
      tickSize = String(filter.tickSize);
      minPrice = String(filter.minPrice);
      maxPrice = String(filter.maxPrice);
    } else if (filter.filterType === 'LOT_SIZE') {
      minQuantity = String(filter.minQty);
      maxQuantity = String(filter.maxQty);
      quantityStep = String(filter.stepSize);
    } else if (filter.filterType === 'NOTIONAL') {
      minNotional = String(filter.minNotional);
    } else if (filter.filterType === 'MIN_NOTIONAL') {
      minNotional = String(
        'minNotional' in filter ? filter.minNotional : filter.notional,
      );
    }
  }
  return {
    tickSize,
    minPrice,
    maxPrice,
    minQuantity,
    maxQuantity,
    quantityStep,
    minNotional,
  };
}

function summariseCandles(klines: Kline[], now: number) {
  const candles = klines.map((kline) => ({
    openTime: new Date(kline[0]).toISOString(),
    closeTime: new Date(kline[6]).toISOString(),
    open: Number(kline[1]),
    high: Number(kline[2]),
    low: Number(kline[3]),
    close: Number(kline[4]),
    volume: Number(kline[5]),
    quoteVolume: Number(kline[7]),
    trades: kline[8],
    closed: kline[6] < now,
  }));
  const closed = candles.filter((candle) => candle.closed);
  const first = closed[0];
  const last = closed[closed.length - 1];
  let volume = 0;
  let quoteVolume = 0;
  for (const candle of closed) {
    volume += candle.volume;
    quoteVolume += candle.quoteVolume;
  }
  return {
    closedCandleSummary:
      first && last
        ? {
            count: closed.length,
            from: first.openTime,
            to: last.closeTime,
            open: first.open,
            close: last.close,
            high: Math.max(...closed.map((candle) => candle.high)),
            low: Math.min(...closed.map((candle) => candle.low)),
            changePercent:
              first.open === 0
                ? null
                : ((last.close - first.open) / first.open) * 100,
            volume,
            quoteVolume,
            volumeWeightedAveragePrice:
              volume === 0 ? null : quoteVolume / volume,
          }
        : null,
    candles,
  };
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

function errorDetails(error: unknown) {
  const root = record(error);
  const response = record(root?.response);
  const data = record(response?.data);
  return {
    status: typeof response?.status === 'number' ? response.status : undefined,
    code:
      typeof data?.code === 'number'
        ? data.code
        : typeof root?.code === 'number'
          ? root.code
          : undefined,
  };
}

class UserError extends Error {}

function safeError(error: unknown, privateData: boolean): string {
  if (error instanceof UserError) return error.message;
  const { status, code } = errorDetails(error);
  if (status === 451 || status === 403) {
    return 'Binance refused this request from the current network. The server will not switch to another environment.';
  }
  if (status === 429 || status === 418) {
    return 'Binance rate limit reached. Wait before making more requests.';
  }
  if (code === -1121) {
    return 'Unknown Binance symbol. Use list_binance_markets to find the correct pair.';
  }
  if (code === -1021) {
    return 'The request timestamp is outside the allowed window. Check the system clock.';
  }
  if (privateData) {
    if (code === -2015 || code === -2014 || status === 401) {
      return 'Binance rejected the API credentials. Check the key, its read permissions, its IP whitelist and the selected environment.';
    }
    // Signed request errors can contain credentials or signatures.
    return 'Could not read Binance account data. Check the API key permissions and the selected environment.';
  }
  return error instanceof Error ? error.message : 'Binance request failed.';
}

export function createBinanceMcpServer(
  options: BinanceMcpOptions = {},
): McpServer {
  const environment = options.environment ?? 'mainnet';
  const cacheMs = options.cacheMs ?? 5000;
  const config = {
    demoTrading: environment === 'demo',
    testnet: false,
  };
  // Public clients never receive API credentials.
  const spot = new MainClient(config);
  const futures = new USDMClient(config);
  const server = new McpServer(
    { name: 'binance-mcp-server', version: '1.0.0' },
    {
      instructions:
        'Read-only Binance Spot and USD-M Futures data. Environment: ' +
        environment +
        '. Discover unfamiliar pairs with list_binance_markets. Keep Spot and Futures results separate.',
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
      const message = safeError(error, privateData);
      return { isError: true, content: [{ type: 'text', text: message }] };
    }
  }

  function markets(market: Market): Promise<MarketInfo[]> {
    return cached(
      'markets:' + market,
      async () => {
        if (market === 'spot') {
          const info = await spot.getExchangeInfo();
          return info.symbols.map((item) => ({
            symbol: item.symbol,
            status: item.status,
            baseAsset: item.baseAsset,
            quoteAsset: item.quoteAsset,
            contractType: null,
            filters: item.filters,
          }));
        }
        const info = await futures.getExchangeInfo();
        return info.symbols.map((item) => ({
          symbol: item.symbol,
          status: String(item.status),
          baseAsset: item.baseAsset,
          quoteAsset: item.quoteAsset,
          contractType: String(item.contractType),
          filters: item.filters,
        }));
      },
      cacheMs > 0 ? Math.max(cacheMs, 5 * 60 * 1000) : 0,
    );
  }

  async function requireMarket(
    market: Market,
    symbol: string,
  ): Promise<MarketInfo> {
    const found = (await markets(market)).find(
      (item) => item.symbol === symbol,
    );
    if (!found) {
      throw new UserError(
        'No ' +
          market +
          ' market ' +
          symbol +
          ' in ' +
          environment +
          '. Use list_binance_markets to find a pair.',
      );
    }
    return found;
  }

  async function tickers(market: Market) {
    return cached('tickers:' + market, async () => {
      const rows =
        market === 'spot'
          ? await spot.get24hrChangeStatistics({ type: 'FULL' })
          : await futures.get24hrChangeStatistics();
      return rows.map((row) => ({
        symbol: row.symbol,
        lastPrice: Number(row.lastPrice),
        openPrice: Number(row.openPrice),
        highPrice: Number(row.highPrice),
        lowPrice: Number(row.lowPrice),
        changePercent:
          'priceChangePercent' in row
            ? Number(row.priceChangePercent)
            : Number(row.openPrice) === 0
              ? null
              : ((Number(row.lastPrice) - Number(row.openPrice)) /
                  Number(row.openPrice)) *
                100,
        baseVolume: Number(row.volume),
        quoteVolume: Number(row.quoteVolume),
        trades: Number(row.count),
      }));
    });
  }

  async function listMarkets(input: {
    market: Market;
    query?: string | undefined;
    quoteAsset?: string | undefined;
    limit: number;
  }) {
    const [info, statistics] = await Promise.all([
      markets(input.market),
      tickers(input.market),
    ]);
    const bySymbol = new Map(statistics.map((row) => [row.symbol, row]));
    const query = input.query?.toUpperCase().replace(/[/_-]/g, '') ?? '';
    const matches = info
      .filter(
        (item) =>
          item.status === 'TRADING' &&
          (!input.quoteAsset || item.quoteAsset === input.quoteAsset) &&
          (!query ||
            item.symbol.toUpperCase().includes(query) ||
            item.baseAsset.toUpperCase() === query),
      )
      .map((item) => ({
        symbol: item.symbol,
        baseAsset: item.baseAsset,
        quoteAsset: item.quoteAsset,
        contractType: item.contractType,
        lastPrice: bySymbol.get(item.symbol)?.lastPrice ?? null,
        changePercent24h: bySymbol.get(item.symbol)?.changePercent ?? null,
        quoteVolume24h: bySymbol.get(item.symbol)?.quoteVolume ?? null,
      }))
      .sort(
        (a, b) =>
          (b.quoteVolume24h ?? -1) - (a.quoteVolume24h ?? -1) ||
          a.symbol.localeCompare(b.symbol),
      );
    return {
      market: input.market,
      total: matches.length,
      markets: matches.slice(0, input.limit),
    };
  }

  async function snapshot(market: Market, symbol: string, depth: number) {
    const info = await requireMarket(market, symbol);
    return cached(
      'snapshot:' + market + ':' + symbol + ':' + depth,
      async () => {
        const [book, ticker] = await Promise.all([
          market === 'spot'
            ? spot.getOrderBook({ symbol, limit: 50 })
            : futures.getOrderBook({ symbol, limit: 50 }),
          market === 'spot'
            ? spot.get24hrChangeStatistics({ symbol, type: 'FULL' })
            : futures.get24hrChangeStatistics({ symbol }),
        ]);
        const bids = levels(book.bids, depth);
        const asks = levels(book.asks, depth);
        const bid = bids[0]?.price ?? null;
        const ask = asks[0]?.price ?? null;
        const spread = bid !== null && ask !== null ? ask - bid : null;
        const mid = bid !== null && ask !== null ? (bid + ask) / 2 : null;
        const bidQuantity = bids.reduce((sum, row) => sum + row.quantity, 0);
        const askQuantity = asks.reduce((sum, row) => sum + row.quantity, 0);
        const bidNotional = bids.reduce(
          (sum, row) => sum + row.price * row.quantity,
          0,
        );
        const askNotional = asks.reduce(
          (sum, row) => sum + row.price * row.quantity,
          0,
        );
        return {
          market,
          symbol,
          baseAsset: info.baseAsset,
          quoteAsset: info.quoteAsset,
          status: info.status,
          lastPrice: Number(ticker.lastPrice),
          changePercent24h:
            'priceChangePercent' in ticker
              ? Number(ticker.priceChangePercent)
              : null,
          highPrice24h: Number(ticker.highPrice),
          lowPrice24h: Number(ticker.lowPrice),
          baseVolume24h: Number(ticker.volume),
          quoteVolume24h: Number(ticker.quoteVolume),
          bestBid: bid,
          bestAsk: ask,
          midPrice: mid,
          spread,
          spreadBasisPoints:
            spread !== null && mid !== null && mid !== 0
              ? (spread / mid) * 10000
              : null,
          bookTime:
            'E' in book && typeof book.E === 'number' ? iso(book.E) : null,
          bids,
          asks,
          depth: {
            bidQuantity,
            askQuantity,
            bidNotional,
            askNotional,
            quantityImbalance:
              bidQuantity + askQuantity === 0
                ? null
                : (bidQuantity - askQuantity) / (bidQuantity + askQuantity),
          },
        };
      },
    );
  }

  server.registerTool(
    'list_binance_markets',
    {
      title: 'List Binance markets',
      description:
        'Find active Binance Spot or USD-M Futures markets. Sorted by quote volume within one quote asset; use different quote assets separately because their volumes are not directly comparable.',
      inputSchema: {
        market: marketSchema,
        query: z.string().trim().max(32).optional().describe('For example BTC'),
        quoteAsset: assetSchema.default('USDT'),
        limit: z.number().int().min(1).max(100).default(20),
      },
      annotations: readOnly,
    },
    (input) => result(() => listMarkets(input)),
  );

  server.registerTool(
    'get_binance_snapshot',
    {
      title: 'Get a Binance market snapshot',
      description:
        'Read the last price, 24-hour statistics, order book and spread for a Binance Spot or USD-M Futures pair.',
      inputSchema: {
        market: marketSchema,
        symbol: symbolSchema,
        depth: depthSchema,
      },
      annotations: readOnly,
    },
    ({ market, symbol, depth }) =>
      result(() => snapshot(market, symbol, depth)),
  );

  server.registerTool(
    'get_binance_symbol_rules',
    {
      title: 'Get Binance symbol rules',
      description:
        'Read a Binance pair’s price tick size, quantity step, minimum quantity and minimum order value.',
      inputSchema: { market: marketSchema, symbol: symbolSchema },
      annotations: readOnly,
    },
    ({ market, symbol }) =>
      result(async () => {
        const info = await requireMarket(market, symbol);
        return {
          market,
          symbol,
          status: info.status,
          baseAsset: info.baseAsset,
          quoteAsset: info.quoteAsset,
          contractType: info.contractType,
          ...describeFilters(info.filters),
        };
      }),
  );

  server.registerTool(
    'get_binance_candles',
    {
      title: 'Get Binance candlesticks',
      description:
        'Read Binance OHLCV candles, oldest first, with a summary of closed candles and volume-weighted average price.',
      inputSchema: {
        market: marketSchema,
        symbol: symbolSchema,
        interval: intervalSchema.default('1h'),
        limit: z.number().int().min(1).max(500).default(24),
        startTime: z
          .string()
          .datetime({ offset: true })
          .optional()
          .describe('Inclusive ISO 8601 start time'),
        endTime: z
          .string()
          .datetime({ offset: true })
          .optional()
          .describe('Inclusive ISO 8601 end time'),
      },
      annotations: readOnly,
    },
    ({ market, symbol, interval, limit, startTime, endTime }) =>
      result(async () => {
        await requireMarket(market, symbol);
        const selected: KlineInterval = interval;
        const start = startTime ? Date.parse(startTime) : undefined;
        const end = endTime ? Date.parse(endTime) : undefined;
        if (start !== undefined && end !== undefined && start > end) {
          throw new UserError('startTime must not be after endTime.');
        }
        const params = {
          symbol,
          interval: selected,
          limit,
          ...(start !== undefined ? { startTime: start } : {}),
          ...(end !== undefined ? { endTime: end } : {}),
        };
        const data = await cached(
          'candles:' + market + ':' + JSON.stringify(params),
          async () => {
            const klines =
              market === 'spot'
                ? await spot.getKlines(params)
                : await futures.getKlines(params);
            return { klines, fetchedAt: Date.now() };
          },
        );
        return {
          market,
          symbol,
          interval,
          ...summariseCandles(data.klines, data.fetchedAt),
        };
      }),
  );

  server.registerTool(
    'get_binance_trades',
    {
      title: 'Get recent Binance trades',
      description:
        'Read recent public trades and summarise buying and selling by the aggressing side.',
      inputSchema: {
        market: marketSchema,
        symbol: symbolSchema,
        limit: z.number().int().min(1).max(500).default(50),
      },
      annotations: readOnly,
    },
    ({ market, symbol, limit }) =>
      result(async () => {
        await requireMarket(market, symbol);
        return cached(
          'trades:' + market + ':' + symbol + ':' + limit,
          async () => {
            const rows =
              market === 'spot'
                ? await spot.getRecentTrades({ symbol, limit })
                : await futures.getRecentTrades({ symbol, limit });
            let buyVolume = 0;
            let sellVolume = 0;
            let quoteVolume = 0;
            const trades = rows.map((trade) => {
              const price = Number(trade.price);
              const quantity = Number(trade.qty);
              if (trade.isBuyerMaker) sellVolume += quantity;
              else buyVolume += quantity;
              quoteVolume += price * quantity;
              return {
                id: trade.id,
                time: new Date(trade.time).toISOString(),
                price,
                quantity,
                aggressor: trade.isBuyerMaker ? 'sell' : 'buy',
              };
            });
            const volume = buyVolume + sellVolume;
            return {
              market,
              symbol,
              count: trades.length,
              buyVolume,
              sellVolume,
              averagePrice: volume === 0 ? null : quoteVolume / volume,
              // Keep model context small while summarising every returned trade.
              latestTrades: trades.slice(-50),
            };
          },
        );
      }),
  );

  server.registerTool(
    'get_binance_futures_data',
    {
      title: 'Get Binance Futures data',
      description:
        'Read Binance USD-M mark price, index price, latest funding rate, next funding time and open interest.',
      inputSchema: { symbol: symbolSchema },
      annotations: readOnly,
    },
    ({ symbol }) =>
      result(async () => {
        const info = await requireMarket('usdm', symbol);
        return cached('futures:' + symbol, async () => {
          const [mark, interest] = await Promise.all([
            futures.getMarkPrice({ symbol }),
            futures.getOpenInterest({ symbol }),
          ]);
          const markPrice = Number(mark.markPrice);
          const indexPrice = Number(mark.indexPrice);
          const openInterest = Number(interest.openInterest);
          return {
            market: 'usdm',
            symbol,
            markPrice,
            indexPrice,
            markIndexDifferencePercent:
              indexPrice === 0
                ? null
                : ((markPrice - indexPrice) / indexPrice) * 100,
            lastFundingRate: Number(mark.lastFundingRate),
            lastFundingRatePercent: Number(mark.lastFundingRate) * 100,
            nextFundingTime: iso(mark.nextFundingTime),
            openInterest,
            openInterestAsset: info.baseAsset,
            openInterestNotional: openInterest * markPrice,
            notionalAsset: info.quoteAsset,
            time: iso(mark.time),
          };
        });
      }),
  );

  server.registerTool(
    'compare_binance_spot_futures',
    {
      title: 'Compare Binance Spot and Futures',
      description:
        'Compare the latest Spot and USD-M Futures prices for the same Binance pair. Prices are separate requests and may have slightly different timestamps.',
      inputSchema: { symbol: symbolSchema },
      annotations: readOnly,
    },
    ({ symbol }) =>
      result(async () => {
        const [spotInfo, futuresInfo] = await Promise.all([
          requireMarket('spot', symbol),
          requireMarket('usdm', symbol),
        ]);
        if (
          spotInfo.baseAsset !== futuresInfo.baseAsset ||
          spotInfo.quoteAsset !== futuresInfo.quoteAsset
        ) {
          throw new UserError(
            'These Spot and Futures pairs have different underlying assets.',
          );
        }
        return cached('compare:' + symbol, async () => {
          const [spotPrice, futuresPrice] = await Promise.all([
            spot.getSymbolPriceTicker({ symbol }),
            futures.getSymbolPriceTicker({ symbol }),
          ]);
          if (Array.isArray(spotPrice) || Array.isArray(futuresPrice)) {
            throw new UserError('Expected a price for one symbol.');
          }
          const a = Number(spotPrice.price);
          const b = Number(futuresPrice.price);
          return {
            symbol,
            spotPrice: a,
            futuresPrice: b,
            difference: b - a,
            differenceBasisPoints: a === 0 ? null : ((b - a) / a) * 10000,
            futuresTime: iso(futuresPrice.time),
          };
        });
      }),
  );

  server.registerTool(
    'estimate_binance_order_fill',
    {
      title: 'Estimate a Binance order fill',
      description:
        'Estimate the average price of an order against the current top 50 order book levels. This only calculates an estimate and does not submit an order. Charges are not included.',
      inputSchema: {
        market: marketSchema,
        symbol: symbolSchema,
        side: z.enum(['buy', 'sell']),
        quantity: z
          .number()
          .positive()
          .finite()
          .describe('Quantity in the base asset'),
      },
      annotations: readOnly,
    },
    ({ market, symbol, side, quantity }) =>
      result(async () => {
        await requireMarket(market, symbol);
        const book = await cached('book:' + market + ':' + symbol, () =>
          market === 'spot'
            ? spot.getOrderBook({ symbol, limit: 50 })
            : futures.getOrderBook({ symbol, limit: 50 }),
        );
        const rows = levels(side === 'buy' ? book.asks : book.bids, 50);
        let remaining = quantity;
        let filled = 0;
        let notional = 0;
        let levelsUsed = 0;
        for (const row of rows) {
          if (remaining <= 0) break;
          const amount = Math.min(remaining, row.quantity);
          if (amount <= 0) continue;
          filled += amount;
          notional += amount * row.price;
          remaining -= amount;
          levelsUsed++;
        }
        const tolerance = quantity * 1e-10;
        if (remaining <= tolerance) remaining = 0;
        const average = filled > 0 ? notional / filled : null;
        const best = rows[0]?.price ?? null;
        return {
          market,
          symbol,
          side,
          requestedQuantity: quantity,
          estimatedFilledQuantity: filled,
          unfilledQuantity: remaining,
          complete: remaining === 0,
          bestPrice: best,
          averagePrice: average,
          estimatedNotional: notional,
          slippageBasisPoints:
            average === null || best === null || best === 0
              ? null
              : ((side === 'buy' ? average - best : best - average) / best) *
                10000,
          levelsUsed,
        };
      }),
  );

  const account = options.accountClients;
  if (account) {
    // Account responses are never cached.
    server.registerTool(
      'get_binance_balances',
      {
        title: 'Get Binance account balances',
        description:
          'Read non-zero balances from the configured Binance Spot or USD-M Futures account.',
        inputSchema: {
          market: marketSchema,
          asset: assetSchema.optional(),
        },
        annotations: readOnly,
      },
      ({ market, asset }) =>
        result(async () => {
          if (market === 'spot') {
            const response = await account.spot.getAccountInformation({
              omitZeroBalances: true,
            });
            const balances = response.balances
              .filter(
                (balance: SpotAssetBalance) =>
                  (!asset || balance.asset === asset) &&
                  (Number(balance.free) !== 0 || Number(balance.locked) !== 0),
              )
              .map((balance) => ({
                asset: balance.asset,
                free: Number(balance.free),
                locked: Number(balance.locked),
                total: Number(balance.free) + Number(balance.locked),
              }));
            return { market, balances };
          }
          const response = await account.futures.getAccountInformationV3();
          return {
            market,
            totalWalletBalance: Number(response.totalWalletBalance),
            totalMarginBalance: Number(response.totalMarginBalance),
            totalUnrealisedProfit: Number(response.totalUnrealizedProfit),
            availableBalance: Number(response.availableBalance),
            balances: response.assets
              .filter(
                (balance) =>
                  (!asset || balance.asset === asset) &&
                  (Number(balance.walletBalance) !== 0 ||
                    Number(balance.unrealizedProfit) !== 0),
              )
              .map((balance) => ({
                asset: balance.asset,
                walletBalance: Number(balance.walletBalance),
                unrealisedProfit: Number(balance.unrealizedProfit),
                marginBalance: Number(balance.marginBalance),
                availableBalance: Number(balance.availableBalance),
              })),
          };
        }, true),
    );

    server.registerTool(
      'get_binance_positions',
      {
        title: 'Get Binance Futures positions',
        description:
          'Read open positions in the configured Binance USD-M Futures account.',
        inputSchema: { symbol: symbolSchema.optional() },
        annotations: readOnly,
      },
      ({ symbol }) =>
        result(async () => {
          const positions = await account.futures.getPositionsV3(
            symbol ? { symbol } : {},
          );
          return {
            market: 'usdm',
            positions: positions
              .filter((position) => Number(position.positionAmt) !== 0)
              .map((position) => ({
                symbol: position.symbol,
                positionSide: position.positionSide,
                quantity: Number(position.positionAmt),
                entryPrice: Number(position.entryPrice),
                markPrice: Number(position.markPrice),
                unrealisedProfit: Number(position.unRealizedProfit),
                liquidationPrice: Number(position.liquidationPrice),
                notional: Number(position.notional),
                marginAsset: position.marginAsset,
              })),
          };
        }, true),
    );

    server.registerTool(
      'get_binance_open_orders',
      {
        title: 'Get Binance open orders',
        description:
          'Read current open orders for one pair. Requires a symbol to limit the Binance API request weight.',
        inputSchema: { market: marketSchema, symbol: symbolSchema },
        annotations: readOnly,
      },
      ({ market, symbol }) =>
        result(async () => {
          const orders =
            market === 'spot'
              ? await account.spot.getOpenOrders({ symbol })
              : await account.futures.getAllOpenOrders({ symbol });
          return {
            market,
            symbol,
            total: orders.length,
            orders: orders.slice(0, 50).map((order) => ({
              orderId: String(order.orderId),
              symbol: order.symbol,
              side: order.side,
              type: order.type,
              status: order.status,
              price: Number(order.price),
              quantity: Number(order.origQty),
              executedQuantity: Number(order.executedQty),
              time: iso(order.time),
            })),
          };
        }, true),
    );
  }

  server.registerResource(
    'binance-market',
    new ResourceTemplate('binance://market/{market}/{symbol}', {
      list: undefined,
    }),
    {
      title: 'Binance market snapshot',
      description: 'For example binance://market/spot/BTCUSDT',
      mimeType: 'application/json',
    },
    async (uri, variables) => {
      const parsed = z
        .object({
          market: z.enum(['spot', 'usdm']),
          symbol: symbolSchema,
        })
        .safeParse({ market: variables.market, symbol: variables.symbol });
      if (!parsed.success) {
        throw new Error('Use a URI such as binance://market/spot/BTCUSDT.');
      }
      try {
        return {
          contents: [
            {
              uri: uri.href,
              mimeType: 'application/json',
              text: payload(
                await snapshot(parsed.data.market, parsed.data.symbol, 5),
              ),
            },
          ],
        };
      } catch (error) {
        throw new Error(safeError(error, false));
      }
    },
  );

  server.registerPrompt(
    'binance_market_report',
    {
      title: 'Binance market report',
      description: 'Prepare a factual report on a Binance market',
      argsSchema: {
        symbol: z.string().min(2).max(32),
      },
    },
    ({ symbol }) => {
      const parsed = symbolSchema.safeParse(symbol);
      if (!parsed.success) throw new Error('Use a pair such as BTCUSDT.');
      return {
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text:
                'Write a factual report on ' +
                parsed.data +
                ' using Binance ' +
                environment +
                ' data. Call get_binance_snapshot and get_binance_candles for Spot. If the pair also trades on USD-M Futures, call compare_binance_spot_futures and get_binance_futures_data. Include the environment and response times, distinguish closed candles from open ones, and say when data is unavailable. Do not include account data.',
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
): BinanceMcpOptions {
  const environment = z
    .enum(['mainnet', 'demo'])
    .parse(requested ?? env.BINANCE_ENVIRONMENT ?? 'mainnet');
  const enabled = z
    .enum(['true', 'false'])
    .parse(env.BINANCE_MCP_ENABLE_ACCOUNT ?? 'false');
  if (enabled === 'false') return { environment };
  const api_key = env.BINANCE_API_KEY;
  const api_secret = env.BINANCE_API_SECRET;
  if (!api_key || !api_secret) {
    throw new Error(
      'Set BINANCE_API_KEY and BINANCE_API_SECRET to enable account tools.',
    );
  }
  const credentials = {
    api_key,
    api_secret,
    demoTrading: environment === 'demo',
    testnet: false,
  };
  return {
    environment,
    accountClients: {
      spot: new MainClient(credentials),
      futures: new USDMClient(credentials),
    },
  };
}

async function preview(options: BinanceMcpOptions) {
  const server = createBinanceMcpServer(options);
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'binance-preview', version: '1.0.0' });
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  try {
    const tools = await client.listTools();
    console.log('Tools:', tools.tools.map((tool) => tool.name).join(', '));
    const calls = [
      { name: 'list_binance_markets', arguments: { limit: 3 } },
      {
        name: 'get_binance_snapshot',
        arguments: { symbol: 'BTCUSDT', depth: 2 },
      },
      {
        name: 'get_binance_candles',
        arguments: { symbol: 'ETHUSDT', limit: 3 },
      },
      { name: 'get_binance_futures_data', arguments: { symbol: 'BTCUSDT' } },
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
    else if (arg === '--demo-trading') requested = 'demo';
    else throw new Error('Unknown argument: ' + arg);
  }
  // Preview reads public data even when account access is enabled.
  const previewEnvironment = z
    .enum(['mainnet', 'demo'])
    .parse(requested ?? process.env.BINANCE_ENVIRONMENT ?? 'mainnet');
  const options: BinanceMcpOptions = runPreview
    ? { environment: previewEnvironment }
    : optionsFromEnv(process.env, requested);
  if (runPreview) {
    await preview(options);
    return;
  }
  const server = createBinanceMcpServer(options);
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
