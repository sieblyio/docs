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
  RestClient,
  type AccountBalance,
  type AccountPosition,
  type Candle,
  type Instrument,
  type OrderBook,
  type OrderListItem,
  type RestClientOptions,
  type Ticker,
  type Trade,
} from 'okx-api';
import { z } from 'zod';

export type Environment = 'mainnet' | 'demo';
const products = ['SPOT', 'SWAP', 'FUTURES', 'OPTION'] as const;
type Product = (typeof products)[number];

const productSchema = z
  .enum(products)
  .describe('SPOT, SWAP (perpetual swaps), FUTURES (expiry futures) or OPTION');
const idSchema = z
  .string()
  .trim()
  .min(3)
  .max(64)
  .transform((value) => value.toUpperCase().replaceAll('/', '-'))
  .pipe(
    z
      .string()
      .regex(
        /^[\p{L}\p{N}_]+(-[\p{L}\p{N}_]+)+$/u,
        'Use an instrument ID such as BTC-USDT',
      ),
  )
  .describe(
    'Instrument ID, for example BTC-USDT, BTC-USDT-SWAP, BTC-USD-270129 or BTC-USD-270122-60000-C',
  );
const assetSchema = z
  .string()
  .trim()
  .min(1)
  .max(32)
  .regex(/^[\p{L}\p{N}]+$/u)
  .transform((value) => value.toUpperCase());
const depthSchema = z.number().int().min(1).max(50).default(10);
const familySchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(
    /^[\p{L}\p{N}_]+-[\p{L}\p{N}_]+$/u,
    'Use an instrument family such as BTC-USD',
  );

const readOnly = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};

export interface OkxMcpOptions {
  environment?: Environment;
  cacheMs?: number;
  /** Omit to expose public market data only. */
  credentials?: {
    apiKey: string;
    apiSecret: string;
    apiPass: string;
  };
}

class UserError extends Error {}

function num(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function iso(value: unknown): string | null {
  const time = num(value);
  if (time === null || time <= 0) return null;
  const date = new Date(time);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Unexpected OKX response.');
  }
  return value as Record<string, unknown>;
}

function first<T>(rows: T[], description: string): T {
  const row = rows[0];
  if (row === undefined)
    throw new UserError('No data available for ' + description + '.');
  return row;
}

function basis(price: number | null, reference: number | null) {
  if (price === null || reference === null || reference === 0) return null;
  return ((price - reference) / reference) * 10000;
}

function familyOf(instId: string): string {
  return instId.split('-').slice(0, 2).join('-');
}

function parseResourceId(value: unknown): string {
  if (typeof value !== 'string') {
    throw new UserError('Use a URI such as okx://market/SPOT/BTC-USDT.');
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    throw new UserError('Use a URI such as okx://market/SPOT/BTC-USDT.');
  }
  const parsed = idSchema.safeParse(decoded);
  if (!parsed.success) {
    throw new UserError('Use a URI such as okx://market/SPOT/BTC-USDT.');
  }
  return parsed.data;
}

function safeError(error: unknown, privateData: boolean): string {
  if (privateData) {
    return 'Could not read OKX account data. Check the API key permissions, passphrase, IP whitelist and environment.';
  }
  if (error instanceof UserError) return error.message;
  return 'Could not read OKX market data. Check the instrument and environment, then try again.';
}

function rules(item: Instrument) {
  const option = item.instType === 'OPTION';
  const spot = item.instType === 'SPOT';
  return {
    instId: item.instId,
    product: item.instType,
    state: item.state,
    instrumentFamily: item.instFamily || null,
    baseCurrency: item.baseCcy || null,
    quoteCurrency: item.quoteCcy || null,
    settlementCurrency: item.settleCcy || null,
    quantityUnit: spot ? item.baseCcy : 'contracts',
    tickSize: item.tickSz,
    lotSize: item.lotSz,
    minimumSize: item.minSz,
    contractType: spot ? null : item.ctType || null,
    contractValue: spot ? null : num(item.ctVal),
    contractMultiplier: spot ? null : num(item.ctMult),
    contractValueCurrency: spot ? null : item.ctValCcy || null,
    expiry: iso(item.expTime),
    strike: option ? num(item.stk) : null,
    optionType: option ? (item.optType === 'C' ? 'call' : 'put') : null,
  };
}

function tickerData(item: Instrument, ticker: Ticker | undefined) {
  if (!ticker) return null;
  const last = num(ticker.last);
  const open = num(ticker.open24h);
  return {
    last,
    change24hPercent:
      last !== null && open !== null && open !== 0
        ? ((last - open) / open) * 100
        : null,
    high24h: num(ticker.high24h),
    low24h: num(ticker.low24h),
    volume24h: num(ticker.vol24h),
    volumeUnit: item.instType === 'SPOT' ? item.baseCcy : 'contracts',
    currencyVolume24h: num(ticker.volCcy24h),
    currencyVolumeUnit:
      item.instType === 'SPOT'
        ? item.quoteCcy
        : item.instId.split('-')[0] ?? null,
    bid: num(ticker.bidPx),
    ask: num(ticker.askPx),
    time: iso(ticker.ts),
  };
}

function bookLevels(book: OrderBook, side: 'bids' | 'asks') {
  return book[side].map((level) => ({
    price: Number(level[0]),
    quantity: Number(level[1]),
    orderCount: Number(level[3]),
  }));
}

export function createOkxMcpServer(options: OkxMcpOptions = {}): McpServer {
  const environment = options.environment ?? 'mainnet';
  const cacheMs = options.cacheMs ?? 5000;
  const config: RestClientOptions = {
    demoTrading: environment === 'demo',
  };
  // The public client never receives credentials.
  const api = new RestClient(config);
  const account: RestClient | undefined = options.credentials
    ? new RestClient({ ...config, ...options.credentials })
    : undefined;
  const server = new McpServer(
    { name: 'okx-mcp-server', version: '1.0.0' },
    {
      instructions:
        'Read-only OKX Spot, perpetual swap, expiry futures and options data. Environment: ' +
        environment +
        '. Discover instruments with list_okx_instruments. Derivative quantities are in contracts unless stated otherwise.',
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

  function requireAccount(): RestClient {
    if (!account) throw new Error('Account tools are disabled.');
    return account;
  }

  async function requireInstrument(
    product: Product,
    instId: string,
  ): Promise<Instrument> {
    const rows = await cached(
      ['instrument', product, instId].join(':'),
      () =>
        api.getInstruments({
          instType: product,
          instId,
          ...(product === 'OPTION' ? { instFamily: familyOf(instId) } : {}),
        }),
      cacheMs > 0 ? Math.max(cacheMs, 300000) : 0,
    );
    const item = rows.find(
      (row) => row.instId === instId && row.instType === product,
    );
    if (!item) {
      throw new UserError(
        'No ' +
          product +
          ' instrument ' +
          instId +
          ' in ' +
          environment +
          '. Use list_okx_instruments or get_okx_option_chain to find one.',
      );
    }
    return item;
  }

  function orderBook(instId: string, depth: number): Promise<OrderBook> {
    return cached(['book', instId, depth].join(':'), async () =>
      first(
        await api.getOrderBook({ instId, sz: String(depth) }),
        instId + ' order book',
      ),
    );
  }

  async function snapshot(product: Product, instId: string, depth: number) {
    const item = await requireInstrument(product, instId);
    const [tickers, book] = await Promise.all([
      cached('ticker:' + instId, () => api.getTicker({ instId })),
      orderBook(instId, depth),
    ]);
    const ticker = first(tickers, instId);
    const bids = bookLevels(book, 'bids').slice(0, depth);
    const asks = bookLevels(book, 'asks').slice(0, depth);
    const bid = bids[0]?.price ?? null;
    const ask = asks[0]?.price ?? null;
    const mid = bid !== null && ask !== null ? (bid + ask) / 2 : null;
    const sum = (rows: typeof bids) =>
      rows.reduce((total, row) => total + row.quantity, 0);
    const bidQuantity = sum(bids);
    const askQuantity = sum(asks);
    return {
      instrument: rules(item),
      ticker: tickerData(item, ticker),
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
    product: productSchema.default('SPOT'),
    instId: idSchema.default('BTC-USDT'),
  };

  server.registerTool(
    'list_okx_instruments',
    {
      title: 'List OKX instruments',
      description:
        'Find live OKX Spot pairs, perpetual swaps or expiry futures. Results are sorted by instrument ID. For options, use get_okx_option_chain.',
      inputSchema: {
        product: z.enum(['SPOT', 'SWAP', 'FUTURES']).default('SPOT'),
        query: z.string().trim().max(32).optional().describe('For example BTC'),
        currency: assetSchema
          .optional()
          .describe(
            'Quote currency for Spot, or settlement currency for derivatives, such as USDT',
          ),
        limit: z.number().int().min(1).max(100).default(20),
        sort: z.enum(['name', 'change']).default('name'),
      },
      annotations: readOnly,
    },
    ({ product, query, currency, limit, sort }) =>
      result(async () => {
        const [instruments, tickers] = await Promise.all([
          cached(
            'instruments:' + product,
            () => api.getInstruments({ instType: product }),
            cacheMs > 0 ? Math.max(cacheMs, 300000) : 0,
          ),
          cached('tickers:' + product, () =>
            api.getTickers({ instType: product }),
          ),
        ]);
        const byId = new Map(tickers.map((ticker) => [ticker.instId, ticker]));
        const needle = query?.toUpperCase().replaceAll('/', '-');
        const rows = instruments
          .filter(
            (item) =>
              item.state === 'live' &&
              (!needle || item.instId.includes(needle)) &&
              (!currency ||
                (product === 'SPOT' ? item.quoteCcy : item.settleCcy) ===
                  currency),
          )
          .map((item) => ({
            instId: item.instId,
            expiry: iso(item.expTime),
            ticker: tickerData(item, byId.get(item.instId)),
          }));
        rows.sort((a, b) => {
          if (sort === 'change') {
            const difference =
              (b.ticker?.change24hPercent ?? -Infinity) -
              (a.ticker?.change24hPercent ?? -Infinity);
            if (Number.isFinite(difference) && difference !== 0) {
              return difference;
            }
            if (a.ticker?.change24hPercent == null) {
              if (b.ticker?.change24hPercent != null) return 1;
            } else if (b.ticker?.change24hPercent == null) {
              return -1;
            }
          }
          return a.instId.localeCompare(b.instId);
        });
        return { total: rows.length, instruments: rows.slice(0, limit) };
      }),
  );

  server.registerTool(
    'get_okx_snapshot',
    {
      title: 'Get an OKX market snapshot',
      description:
        'Read the last price, 24-hour statistics, order book and spread for an OKX Spot pair, perpetual swap, expiry future or option.',
      inputSchema: { ...marketInput, depth: depthSchema },
      annotations: readOnly,
    },
    ({ product, instId, depth }) =>
      result(() => snapshot(product, instId, depth)),
  );

  server.registerTool(
    'get_okx_instrument',
    {
      title: 'Get OKX instrument rules',
      description:
        'Read price tick size, lot size, minimum size, contract value, settlement currency, expiry and option strike.',
      inputSchema: marketInput,
      annotations: readOnly,
    },
    ({ product, instId }) =>
      result(async () => rules(await requireInstrument(product, instId))),
  );

  server.registerTool(
    'get_okx_candles',
    {
      title: 'Get OKX candles',
      description:
        'Read up to 500 OKX candles, oldest first, with a summary of closed candles. Daily candles start at 00:00 UTC.',
      inputSchema: {
        ...marketInput,
        interval: z
          .enum(['1m', '5m', '15m', '30m', '1H', '4H', '1Dutc', '1Wutc'])
          .default('1H'),
        limit: z.number().int().min(1).max(500).default(100),
        before: z
          .string()
          .datetime({ offset: true })
          .optional()
          .describe(
            'Only return candles that opened before this ISO 8601 time',
          ),
      },
      annotations: readOnly,
    },
    ({ product, instId, interval, limit, before }) =>
      result(async () => {
        const item = await requireInstrument(product, instId);
        const candles = await cached(
          JSON.stringify(['candles', instId, interval, limit, before]),
          async () => {
            const collected = new Map<number, Candle>();
            let cursor =
              before === undefined ? undefined : String(Date.parse(before));
            const start = cursor === undefined ? Infinity : Number(cursor);
            let historical = false;
            // Bounded pagination protects the exchange rate limit.
            for (let page = 0; page < 12 && collected.size < limit; page++) {
              const remaining = limit - collected.size;
              const size = Math.min(remaining, historical ? 100 : 300);
              const params = {
                instId,
                bar: interval,
                limit: String(size),
                ...(cursor === undefined ? {} : { after: cursor }),
              };
              let rows: Candle[];
              if (historical) {
                rows = await api.getHistoricCandles(params);
              } else {
                rows = await api.getCandles(params);
                if (rows.length === 0) {
                  historical = true;
                  continue;
                }
              }
              if (rows.length === 0) break;
              let oldest = Infinity;
              for (const row of rows) {
                const time = Number(row[0]);
                oldest = Math.min(oldest, time);
                if (time < start) collected.set(time, row);
              }
              if (!Number.isFinite(oldest)) break;
              if (cursor !== undefined && oldest >= Number(cursor)) {
                if (historical) break;
                historical = true;
                continue;
              }
              cursor = String(oldest);
            }
            return [...collected.entries()]
              .sort(([a], [b]) => b - a)
              .slice(0, limit)
              .reverse()
              .map(([, row]) => ({
                openTime: new Date(Number(row[0])).toISOString(),
                open: Number(row[1]),
                high: Number(row[2]),
                low: Number(row[3]),
                close: Number(row[4]),
                volume: Number(row[5]),
                closed: row[8] === '1',
              }));
          },
        );
        const closed = candles.filter((candle) => candle.closed);
        const opening = closed[0];
        const closing = closed[closed.length - 1];
        return {
          instId,
          interval,
          volumeUnit: product === 'SPOT' ? item.baseCcy : 'contracts',
          requested: limit,
          returned: candles.length,
          closedSummary:
            opening && closing
              ? {
                  count: closed.length,
                  high: Math.max(...closed.map((candle) => candle.high)),
                  low: Math.min(...closed.map((candle) => candle.low)),
                  volume: closed.reduce(
                    (total, candle) => total + candle.volume,
                    0,
                  ),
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
    'get_okx_trades',
    {
      title: 'Get OKX public trades',
      description:
        'Read recent public trades and total the buyer-initiated and seller-initiated volume.',
      inputSchema: {
        ...marketInput,
        limit: z.number().int().min(1).max(100).default(50),
      },
      annotations: readOnly,
    },
    ({ product, instId, limit }) =>
      result(async () => {
        const item = await requireInstrument(product, instId);
        const trades: Trade[] = await cached(
          ['trades', instId, limit].join(':'),
          () => api.getTrades({ instId, limit }),
        );
        const total = (side: string) =>
          trades
            .filter((trade) => trade.side === side)
            .reduce((sum, trade) => sum + Number(trade.sz), 0);
        return {
          instId,
          quantityUnit: product === 'SPOT' ? item.baseCcy : 'contracts',
          buyVolume: total('buy'),
          sellVolume: total('sell'),
          trades: trades.map((trade) => ({
            tradeId: trade.tradeId,
            price: Number(trade.px),
            quantity: Number(trade.sz),
            takerSide: trade.side,
            time: iso(trade.ts),
          })),
        };
      }),
  );

  server.registerTool(
    'get_okx_derivatives_data',
    {
      title: 'Get OKX derivatives data',
      description:
        'Read mark price, index price, open interest and premium to the index. Perpetual swaps also include current and historical funding rates.',
      inputSchema: {
        product: z.enum(['SWAP', 'FUTURES', 'OPTION']).default('SWAP'),
        instId: idSchema.default('BTC-USDT-SWAP'),
        fundingHistoryLimit: z.number().int().min(1).max(100).default(10),
      },
      annotations: readOnly,
    },
    ({ product, instId, fundingHistoryLimit }) =>
      result(async () => {
        const item = await requireInstrument(product, instId);
        return cached(
          ['derivatives', product, instId, fundingHistoryLimit].join(':'),
          async () => {
            const indexId = item.uly || familyOf(instId);
            const [marks, indexes, interest, funding, history] =
              await Promise.all([
                api.getMarkPrice({ instType: product, instId }),
                api.getIndexTickers({ instId: indexId }),
                api.getOpenInterest({ instType: product, instId }),
                product === 'SWAP'
                  ? api.getFundingRate({ instId })
                  : Promise.resolve([]),
                product === 'SWAP'
                  ? api.getFundingRateHistory({
                      instId,
                      limit: String(fundingHistoryLimit),
                    })
                  : Promise.resolve([]),
              ]);
            const mark = record(first(marks, instId + ' mark price'));
            const index = indexes[0];
            const oiValue = interest[0] as unknown;
            const oi = oiValue === undefined ? undefined : record(oiValue);
            const markPrice = num(mark.markPx);
            const indexPrice = num(index?.idxPx);
            const currentFunding = funding[0];
            return {
              instId,
              product,
              markPrice,
              markTime: iso(mark.ts),
              indexId,
              indexPrice,
              indexTime: iso(index?.ts),
              markToIndexBasisPoints: basis(markPrice, indexPrice),
              openInterest: oi
                ? {
                    contracts: num(oi.oi),
                    currency: num(oi.oiCcy),
                    usd: num(oi.oiUsd),
                    time: iso(oi.ts),
                  }
                : null,
              funding: currentFunding
                ? {
                    rate: num(currentFunding.fundingRate),
                    fundingTime: iso(currentFunding.fundingTime),
                    nextFundingTime: iso(currentFunding.nextFundingTime),
                    history: history.map((entry) => ({
                      time: iso(entry.fundingTime),
                      rate: num(entry.fundingRate),
                      realisedRate: num(entry.realizedRate),
                    })),
                  }
                : null,
            };
          },
        );
      }),
  );

  server.registerTool(
    'compare_okx_prices',
    {
      title: 'Compare OKX prices',
      description:
        'Compare a perpetual swap or expiry future with a Spot pair or the underlying index, in basis points.',
      inputSchema: {
        product: z.enum(['SWAP', 'FUTURES']).default('SWAP'),
        instId: idSchema.default('BTC-USDT-SWAP'),
        reference: z.enum(['spot', 'index']).default('spot'),
        spotInstId: idSchema
          .optional()
          .describe(
            'Defaults to the first two parts of the derivative ID, such as BTC-USDT',
          ),
      },
      annotations: readOnly,
    },
    ({ product, instId, reference, spotInstId }) =>
      result(async () => {
        const item = await requireInstrument(product, instId);
        const tickerPromise = cached('ticker:' + instId, () =>
          api.getTicker({ instId }),
        );
        let referenceId: string;
        let referencePromise: Promise<{
          price: number | null;
          time: string | null;
          rawTime: string;
        }>;
        if (reference === 'spot') {
          referenceId = spotInstId ?? familyOf(instId);
          const spotId = referenceId;
          referencePromise = (async () => {
            await requireInstrument('SPOT', spotId);
            const ticker = first(
              await cached('ticker:' + spotId, () =>
                api.getTicker({ instId: spotId }),
              ),
              spotId,
            );
            return {
              price: num(ticker.last),
              time: iso(ticker.ts),
              rawTime: ticker.ts,
            };
          })();
          const [base, quote] = spotId.split('-');
          const [derivativeBase, derivativeQuote] = (item.uly || instId).split(
            '-',
          );
          // Avoid awaiting a rejected promise later when validation fails.
          void referencePromise.catch(() => undefined);
          if (base !== derivativeBase || quote !== derivativeQuote) {
            throw new UserError(
              'The Spot pair must have the same base and quote currencies as the derivative underlying index. Use reference set to index if no matching Spot pair exists.',
            );
          }
        } else {
          referenceId = item.uly || familyOf(instId);
          const indexId = referenceId;
          referencePromise = cached('index:' + indexId, () =>
            api.getIndexTickers({ instId: indexId }),
          ).then((rows) => {
            const index = first(rows, indexId);
            return {
              price: num(index.idxPx),
              time: iso(index.ts),
              rawTime: index.ts,
            };
          });
        }
        const [tickers, ref] = await Promise.all([
          tickerPromise,
          referencePromise,
        ]);
        const ticker = first(tickers, instId);
        const price = num(ticker.last);
        return {
          instId,
          price,
          time: iso(ticker.ts),
          reference,
          referenceId,
          referencePrice: ref.price,
          referenceTime: ref.time,
          difference:
            price !== null && ref.price !== null ? price - ref.price : null,
          differenceBasisPoints: basis(price, ref.price),
          timeDifferenceSeconds:
            Math.abs(Number(ticker.ts) - Number(ref.rawTime)) / 1000,
        };
      }),
  );

  server.registerTool(
    'get_okx_option_chain',
    {
      title: 'Get an OKX option chain',
      description:
        'List available option expiries and read a chain with strikes, calls, puts, prices, implied volatility and Black-Scholes Greeks. Defaults to the nearest expiry.',
      inputSchema: {
        instFamily: familySchema.default('BTC-USD'),
        expiry: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional()
          .describe('Expiry date in UTC, YYYY-MM-DD'),
        optionType: z.enum(['all', 'call', 'put']).default('all'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(100)
          .default(20)
          .describe(
            'Maximum number of options, selected by distance from the forward price',
          ),
      },
      annotations: readOnly,
    },
    ({ instFamily, expiry, optionType, limit }) =>
      result(async () => {
        const [instruments, summaries, tickers] = await Promise.all([
          cached(
            'instruments:OPTION:' + instFamily,
            () => api.getInstruments({ instType: 'OPTION', instFamily }),
            cacheMs > 0 ? Math.max(cacheMs, 300000) : 0,
          ),
          cached('options:' + instFamily, () =>
            api.getOptionMarketData({ instFamily }),
          ),
          cached('tickers:OPTION:' + instFamily, () =>
            api.getTickers({ instType: 'OPTION', instFamily }),
          ),
        ]);
        const live = instruments.filter(
          (item) => item.state === 'live' && Number(item.expTime) > Date.now(),
        );
        if (live.length === 0) {
          throw new UserError('No live options for ' + instFamily + '.');
        }
        const expiries = [
          ...new Set(
            live
              .map((item) => iso(item.expTime)?.slice(0, 10))
              .filter((date): date is string => date !== undefined),
          ),
        ].sort();
        const selected = expiry ?? expiries[0];
        if (!selected || !expiries.includes(selected)) {
          throw new UserError(
            'Expiry not available. Choose one of: ' + expiries.join(', '),
          );
        }
        const summaryById = new Map<string, Record<string, unknown>>();
        for (const value of summaries as unknown[]) {
          const row = record(value);
          if (typeof row.instId === 'string') summaryById.set(row.instId, row);
        }
        const tickerById = new Map(tickers.map((row) => [row.instId, row]));
        const rows = live
          .filter(
            (item) =>
              iso(item.expTime)?.slice(0, 10) === selected &&
              (optionType === 'all' ||
                item.optType === (optionType === 'call' ? 'C' : 'P')),
          )
          .map((item) => {
            const summary = summaryById.get(item.instId);
            const ticker = tickerById.get(item.instId);
            const strike = num(item.stk);
            const forward = num(summary?.fwdPx);
            return {
              instId: item.instId,
              type: item.optType === 'C' ? 'call' : 'put',
              strike,
              bid: num(ticker?.bidPx),
              ask: num(ticker?.askPx),
              last: num(ticker?.last),
              premiumCurrency: item.settleCcy,
              forwardPrice: forward,
              markImpliedVolatility: num(summary?.markVol),
              deltaBS: num(summary?.deltaBS),
              gammaBS: num(summary?.gammaBS),
              vegaBS: num(summary?.vegaBS),
              thetaBS: num(summary?.thetaBS),
              time: iso(summary?.ts),
              distance:
                strike !== null && forward !== null
                  ? Math.abs(strike - forward)
                  : Infinity,
            };
          });
        const chosen = [...rows]
          .sort(
            (a, b) =>
              a.distance - b.distance || a.instId.localeCompare(b.instId),
          )
          .slice(0, limit)
          .sort(
            (a, b) =>
              (a.strike ?? 0) - (b.strike ?? 0) || a.type.localeCompare(b.type),
          )
          .map(({ distance: _distance, ...row }) => row);
        return {
          instFamily,
          expiry: selected,
          availableExpiries: expiries,
          total: rows.length,
          options: chosen,
        };
      }),
  );

  server.registerTool(
    'estimate_okx_order_fill',
    {
      title: 'Estimate an OKX order fill',
      description:
        'Estimate a fill against the top 50 order book levels without placing an order. Use base currency for Spot and contracts for linear or inverse swaps and futures.',
      inputSchema: {
        product: z.enum(['SPOT', 'SWAP', 'FUTURES']).default('SPOT'),
        instId: idSchema.default('BTC-USDT'),
        side: z.enum(['buy', 'sell']),
        quantity: z.number().positive().max(1e12),
      },
      annotations: readOnly,
    },
    ({ product, instId, side, quantity }) =>
      result(async () => {
        const item = await requireInstrument(product, instId);
        let contractSize = 1;
        let inverse = false;
        if (product !== 'SPOT') {
          const value = num(item.ctVal);
          if (value === null || value <= 0) {
            throw new UserError(
              'Contract value is unavailable for ' + instId + '.',
            );
          }
          if (item.ctType !== 'linear' && item.ctType !== 'inverse') {
            throw new UserError(
              'Unsupported contract type for ' + instId + '.',
            );
          }
          const multiplier = num(item.ctMult) ?? 1;
          contractSize = value * multiplier;
          inverse = item.ctType === 'inverse';
        }
        const book = await orderBook(instId, 50);
        const levels = bookLevels(book, side === 'buy' ? 'asks' : 'bids');
        let remaining = quantity;
        let baseAmount = 0;
        let quoteAmount = 0;
        let levelsUsed = 0;
        for (const level of levels) {
          if (remaining <= 0) break;
          if (level.price <= 0 || level.quantity <= 0) continue;
          const taken = Math.min(remaining, level.quantity);
          if (inverse) {
            quoteAmount += taken * contractSize;
            baseAmount += (taken * contractSize) / level.price;
          } else {
            baseAmount += taken * contractSize;
            quoteAmount += taken * contractSize * level.price;
          }
          remaining -= taken;
          levelsUsed++;
        }
        if (remaining < quantity * 1e-12) remaining = 0;
        const average = baseAmount > 0 ? quoteAmount / baseAmount : null;
        const best = levels[0]?.price ?? null;
        const relative = basis(average, best);
        const lot = num(item.lotSz);
        const minimum = num(item.minSz);
        const lotRatio = lot ? quantity / lot : null;
        return {
          instId,
          side,
          quantityUnit: product === 'SPOT' ? item.baseCcy : 'contracts',
          requestedQuantity: quantity,
          filledQuantity: quantity - remaining,
          unfilledQuantity: remaining,
          complete: remaining === 0,
          baseAmount,
          quoteAmount,
          baseCurrency: familyOf(item.uly || instId).split('-')[0],
          quoteCurrency: familyOf(item.uly || instId).split('-')[1],
          bestPrice: best,
          averagePrice: average,
          slippageBasisPoints:
            relative === null ? null : side === 'buy' ? relative : -relative,
          levelsUsed,
          meetsMinimumSize: minimum === null ? null : quantity >= minimum,
          matchesLotSize:
            lotRatio === null
              ? null
              : Math.abs(lotRatio - Math.round(lotRatio)) < 1e-7,
          time: iso(book.ts),
        };
      }),
  );

  if (account) {
    server.registerTool(
      'get_okx_balances',
      {
        title: 'Get OKX balances',
        description: 'Read non-zero balances in the OKX trading account.',
        inputSchema: { currency: assetSchema.optional() },
        annotations: readOnly,
      },
      ({ currency }) =>
        result(async () => {
          const rows: AccountBalance[] = await requireAccount().getBalance(
            currency ? { ccy: currency } : {},
          );
          return rows.map((row) => ({
            totalEquityUsd: num(row.totalEq),
            balances: row.details
              .filter(
                (detail) =>
                  (num(detail.eq) ?? 0) !== 0 ||
                  (num(detail.cashBal) ?? 0) !== 0 ||
                  (num(detail.frozenBal) ?? 0) !== 0,
              )
              .map((detail) => ({
                currency: detail.ccy,
                equity: num(detail.eq),
                cashBalance: num(detail.cashBal),
                availableBalance: num(detail.availBal),
                frozenBalance: num(detail.frozenBal),
                unrealisedPnl: num(detail.upl),
                updated: iso(detail.uTime),
              })),
            updated: iso(row.uTime),
          }));
        }, true),
    );

    server.registerTool(
      'get_okx_positions',
      {
        title: 'Get OKX positions',
        description:
          'Read open OKX positions, optionally for one product or instrument.',
        inputSchema: {
          product: z.enum(['MARGIN', ...products]).optional(),
          instId: idSchema.optional(),
        },
        annotations: readOnly,
      },
      ({ product, instId }) =>
        result(async () => {
          const rows: AccountPosition[] = await requireAccount().getPositions({
            ...(product ? { instType: product } : {}),
            ...(instId ? { instId } : {}),
          });
          return rows
            .filter((row) => (num(row.pos) ?? 0) !== 0)
            .map((row) => ({
              instId: row.instId,
              product: row.instType,
              position: num(row.pos),
              positionSide: row.posSide,
              averagePrice: num(row.avgPx),
              markPrice: num(row.markPx),
              unrealisedPnl: num(row.upl),
              leverage: num(row.lever),
              marginMode: row.mgnMode,
              liquidationPrice: num(row.liqPx),
              updated: iso(row.uTime),
            }));
        }, true),
    );

    server.registerTool(
      'get_okx_open_orders',
      {
        title: 'Get OKX open orders',
        description:
          'Read up to 100 open OKX orders for a product, optionally filtered by instrument.',
        inputSchema: {
          product: z.enum(['MARGIN', ...products]).default('SPOT'),
          instId: idSchema.optional(),
          limit: z.number().int().min(1).max(100).default(50),
        },
        annotations: readOnly,
      },
      ({ product, instId, limit }) =>
        result(async () => {
          const rows: OrderListItem[] = await requireAccount().getOrderList({
            instType: product,
            limit: String(limit),
            ...(instId ? { instId } : {}),
          });
          return {
            orders: rows.map((row) => ({
              orderId: row.ordId,
              instId: row.instId,
              side: row.side,
              type: row.ordType,
              state: row.state,
              price: num(row.px),
              quantity: num(row.sz),
              filledQuantity: num(row.accFillSz),
              averagePrice: num(row.avgPx),
              created: iso(row.cTime),
            })),
          };
        }, true),
    );
  }

  server.registerResource(
    'okx-market',
    new ResourceTemplate('okx://market/{product}/{instId}', {
      list: undefined,
    }),
    {
      title: 'OKX market snapshot',
      description: 'For example okx://market/SWAP/BTC-USDT-SWAP',
      mimeType: 'application/json',
    },
    async (uri, variables) => {
      const product = productSchema.safeParse(variables.product);
      if (!product.success) {
        throw new Error('Use a URI such as okx://market/SWAP/BTC-USDT-SWAP.');
      }
      try {
        return {
          contents: [
            {
              uri: uri.href,
              mimeType: 'application/json',
              text: payload(
                await snapshot(
                  product.data,
                  parseResourceId(variables.instId),
                  5,
                ),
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
    'okx_market_report',
    {
      title: 'OKX market report',
      description: 'Prepare a factual report on an OKX market',
      argsSchema: {
        product: z.enum(products),
        instId: z.string().min(3).max(64),
      },
    },
    ({ product, instId }) => {
      const parsed = idSchema.safeParse(instId);
      if (!parsed.success)
        throw new Error('Use an instrument ID such as BTC-USDT.');
      return {
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text:
                'Write a factual report on the OKX ' +
                product +
                ' instrument ' +
                parsed.data +
                ' in ' +
                environment +
                '. Call get_okx_snapshot and get_okx_candles.' +
                (product === 'SPOT'
                  ? ''
                  : ' Also call get_okx_derivatives_data.') +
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
): OkxMcpOptions {
  const environment = z
    .enum(['mainnet', 'demo'])
    .parse(requested ?? env.OKX_ENVIRONMENT ?? 'mainnet');
  const enabled = z
    .enum(['true', 'false'])
    .parse(env.OKX_MCP_ENABLE_ACCOUNT ?? 'false');
  if (enabled === 'false') return { environment };
  const prefix = environment === 'demo' ? 'OKX_DEMO' : 'OKX';
  const names = [
    prefix + '_API_KEY',
    prefix + '_API_SECRET',
    prefix + '_API_PASSPHRASE',
  ];
  for (const name of names) {
    if (!env[name]) {
      throw new Error('Set ' + name + ' to enable account tools.');
    }
  }
  return {
    environment,
    credentials: {
      apiKey: env[prefix + '_API_KEY'] ?? '',
      apiSecret: env[prefix + '_API_SECRET'] ?? '',
      apiPass: env[prefix + '_API_PASSPHRASE'] ?? '',
    },
  };
}

async function preview(options: OkxMcpOptions) {
  const server = createOkxMcpServer({ environment: options.environment });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'okx-preview', version: '1.0.0' });
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  try {
    const calls = [
      {
        name: 'list_okx_instruments',
        arguments: { product: 'SPOT', currency: 'USDT', limit: 3 },
      },
      {
        name: 'get_okx_snapshot',
        arguments: { instId: 'BTC-USDT', depth: 3 },
      },
      {
        name: 'get_okx_candles',
        arguments: { instId: 'ETH-USDT', interval: '4H', limit: 3 },
      },
      {
        name: 'get_okx_derivatives_data',
        arguments: {
          product: 'SWAP',
          instId: 'BTC-USDT-SWAP',
          fundingHistoryLimit: 3,
        },
      },
      {
        name: 'get_okx_option_chain',
        arguments: { instFamily: 'BTC-USD', limit: 4 },
      },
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
  const options: OkxMcpOptions = runPreview
    ? {
        environment: z
          .enum(['mainnet', 'demo'])
          .parse(requested ?? process.env.OKX_ENVIRONMENT ?? 'mainnet'),
      }
    : optionsFromEnv(process.env, requested);
  if (runPreview) {
    await preview(options);
    return;
  }
  const server = createOkxMcpServer(options);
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
