import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  McpServer,
  ResourceTemplate,
} from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { readFileSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import {
  CBAdvancedTradeClient,
  CBAppClient,
  type CustomFetch,
  type GetAdvTradePublicProductCandlesRequest,
} from "coinbase-api";
import { z } from "zod";

type Product = Awaited<ReturnType<CBAdvancedTradeClient["getPublicProduct"]>>;
type Pricebook = Awaited<
  ReturnType<CBAdvancedTradeClient["getPublicProductBook"]>
>["pricebook"];
type Level = Pricebook["bids"][number];
type Trades = Awaited<
  ReturnType<CBAdvancedTradeClient["getPublicMarketTrades"]>
>;

const assetSchema = z
  .string()
  .trim()
  .min(1)
  .max(32)
  .regex(/^[\p{L}\p{N}]+$/u)
  .transform((value) => value.toUpperCase());
const productSchema = z
  .string()
  .trim()
  .min(3)
  .max(80)
  .transform((value) => value.toUpperCase().replaceAll("/", "-"))
  .pipe(
    z
      .string()
      .regex(
        /^[\p{L}\p{N}]+(-[\p{L}\p{N}]+)+$/u,
        "Use a Coinbase product ID such as BTC-USD",
      ),
  )
  .describe(
    "Coinbase Spot product ID such as BTC-USD, or a futures product ID from list_coinbase_markets",
  );
const defaultProduct = productSchema.default("BTC-USD");
const timeSchema = z.string().datetime({ offset: true });
const cursorSchema = z.string().max(2048).optional();
const pageLimit = z.number().int().min(1).max(100).default(50);

const intervals = {
  "1m": ["ONE_MINUTE", 60],
  "5m": ["FIVE_MINUTE", 300],
  "15m": ["FIFTEEN_MINUTE", 900],
  "30m": ["THIRTY_MINUTE", 1800],
  "1h": ["ONE_HOUR", 3600],
  "2h": ["TWO_HOUR", 7200],
  "4h": ["FOUR_HOUR", 14400],
  "6h": ["SIX_HOUR", 21600],
  "1d": ["ONE_DAY", 86400],
} satisfies Record<
  string,
  [GetAdvTradePublicProductCandlesRequest["granularity"], number]
>;

const readOnly = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};

export interface CoinbaseMcpOptions {
  cacheMs?: number;
  /** Omit to expose public market data only. */
  credentials?: { name: string; privateKey: string };
  /** Custom transport for embedding or testing the SDK clients. */
  customFetchFn?: CustomFetch;
}

class UserError extends Error {}

function num(value: unknown): number | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  if (value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function positive(value: unknown): number | null {
  const n = num(value);
  return n !== null && n > 0 ? n : null;
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {};
}

function text(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function difference(price: number | null, reference: number | null) {
  if (price === null || reference === null || reference <= 0) return null;
  return ((price - reference) / reference) * 10000;
}

function safeError(error: unknown, privateData: boolean): string {
  if (error instanceof UserError) return error.message;
  if (privateData) {
    return "Could not read Coinbase account data. Check the API key permissions, IP whitelist and system clock.";
  }
  return "Could not read Coinbase market data. Check the product ID with list_coinbase_markets, or try again later.";
}

function futuresDetails(p: Product) {
  const f = p.future_product_details;
  if (!f) return null;
  // Coinbase reports current futures statistics on the futures details object.
  // Older responses report some of them inside perpetual_details.
  const extra = record(f);
  const perp = f.perpetual_details;
  const session = p.fcm_trading_session_details;
  return {
    venue: f.venue,
    name: f.contract_display_name,
    underlying: f.contract_root_unit,
    contractSize: num(f.contract_size),
    expiry: text(f.contract_expiry),
    expiryType: f.contract_expiry_type,
    openInterestContracts: num(extra.open_interest) ?? num(perp?.open_interest),
    fundingRate: num(extra.funding_rate) ?? num(perp?.funding_rate),
    fundingTime: text(extra.funding_time) ?? text(perp?.funding_time),
    fundingInterval: text(extra.funding_interval),
    indexPrice: num(extra.index_price),
    settlementPrice: num(extra.settlement_price),
    session: session
      ? {
          isOpen: session.is_session_open,
          state: session.session_state,
          opensAt: session.open_time,
          closesAt: session.close_time,
        }
      : null,
  };
}

function underlying(p: Product): string {
  return (
    p.base_currency_id ||
    p.future_product_details?.contract_root_unit ||
    ""
  ).toUpperCase();
}

function multiplier(p: Product): number {
  if (p.product_type !== "FUTURE") return 1;
  const size = positive(p.future_product_details?.contract_size);
  if (size === null)
    throw new UserError(
      "Coinbase did not report the contract size for " + p.product_id + ".",
    );
  return size;
}

function quantityUnit(p: Product): string {
  return p.product_type === "FUTURE" ? "contracts" : p.base_currency_id;
}

function summary(p: Product) {
  return {
    productId: p.product_id,
    name: p.display_name,
    productType: p.product_type,
    baseCurrency: underlying(p),
    quoteCurrency: p.quote_currency_id,
    price: num(p.price),
    change24hPercent: num(p.price_percentage_change_24h),
    volume24h: num(p.volume_24h),
    volumeUnit: quantityUnit(p),
    approximateQuoteVolume24h: num(p.approximate_quote_24h_volume),
    sharedBookWith: text(p.alias),
    sharedBookAliases: p.alias_to ?? [],
  };
}

function active(p: Product): boolean {
  if (p.is_disabled) return false;
  if (p.product_type === "SPOT") return p.status === "online";
  if (p.product_type === "FUTURE") {
    const expiry = Date.parse(p.future_product_details?.contract_expiry ?? "");
    return (
      p.status !== "expired" && (Number.isNaN(expiry) || expiry > Date.now())
    );
  }
  return false;
}

function bookLevels(levels: Level[] | null | undefined, descending: boolean) {
  return (levels ?? [])
    .flatMap((level) => {
      const price = positive(level.price);
      const size = positive(level.size);
      return price !== null && size !== null ? [{ price, size }] : [];
    })
    .sort((a, b) => (descending ? b.price - a.price : a.price - b.price));
}

function descendingNullLast(a: number | null, b: number | null) {
  if (a === null) return b === null ? 0 : 1;
  if (b === null) return -1;
  return b - a;
}

export function createCoinbaseMcpServer(
  options: CoinbaseMcpOptions = {},
): McpServer {
  const cacheMs = options.cacheMs ?? 5000;
  const transport = options.customFetchFn
    ? { customFetchFn: options.customFetchFn }
    : {};
  // Public requests never use credentials.
  const api = new CBAdvancedTradeClient({ ...transport }, { timeout: 15000 });
  const app = new CBAppClient({ ...transport }, { timeout: 15000 });
  const account = options.credentials
    ? new CBAdvancedTradeClient(
        {
          ...transport,
          cdpApiKey: {
            name: options.credentials.name,
            privateKey: options.credentials.privateKey,
          },
        },
        { timeout: 15000 },
      )
    : undefined;
  const server = new McpServer(
    { name: "coinbase-mcp-server", version: "1.0.0" },
    {
      instructions:
        "Read-only Coinbase Advanced Trade Spot and futures data and Coinbase App price conversions. Discover product IDs with list_coinbase_markets. Spot quantities are in the base currency; futures quantities are in contracts. Do not add together the volumes of products that share an order book.",
    },
  );

  const cache = new Map<string, { expires: number; value: Promise<unknown> }>();
  function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
    if (cacheMs <= 0) return Promise.resolve().then(load);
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
    cache.set(key, { expires: now + cacheMs, value });
    value.catch(() => {
      if (cache.get(key)?.value === value) cache.delete(key);
    });
    return value;
  }

  const payload = (data: unknown) =>
    JSON.stringify({
      environment: "production",
      respondedAt: new Date().toISOString(),
      data,
    });

  async function result(
    load: () => Promise<unknown>,
    privateData = false,
  ): Promise<CallToolResult> {
    try {
      const data = await load();
      return { content: [{ type: "text", text: payload(data) }] };
    } catch (error) {
      return {
        isError: true,
        content: [{ type: "text", text: safeError(error, privateData) }],
      };
    }
  }

  function products(type: "SPOT" | "FUTURE"): Promise<Product[]> {
    return cached("products:" + type, async () => {
      const response = await api.getPublicProducts({
        product_type: type,
        get_all_products: true,
      });
      return response.products ?? [];
    });
  }

  function product(id: string): Promise<Product> {
    return cached("product:" + id, async () => {
      const p = await api.getPublicProduct({ product_id: id });
      if (p.product_type !== "SPOT" && p.product_type !== "FUTURE") {
        throw new UserError(
          "This server reads Coinbase Spot and futures products only.",
        );
      }
      return p;
    });
  }

  function book(id: string, depth: number) {
    return cached("book:" + id + ":" + depth, async () => {
      const { pricebook } = await api.getPublicProductBook({
        product_id: id,
        limit: depth,
      });
      return {
        productId: pricebook.product_id,
        time: pricebook.time,
        bids: bookLevels(pricebook.bids, true).slice(0, depth),
        asks: bookLevels(pricebook.asks, false).slice(0, depth),
      };
    });
  }

  async function snapshot(id: string, depth: number) {
    const [p, b] = await Promise.all([product(id), book(id, depth)]);
    const bid = b.bids[0]?.price ?? null;
    const ask = b.asks[0]?.price ?? null;
    const mid = bid !== null && ask !== null ? (bid + ask) / 2 : null;
    const bidSize = b.bids.reduce((sum, l) => sum + l.size, 0);
    const askSize = b.asks.reduce((sum, l) => sum + l.size, 0);
    const spread = bid !== null && ask !== null ? ask - bid : null;
    return {
      ...summary(p),
      status: text(p.status),
      restrictions: {
        tradingDisabled: p.trading_disabled,
        disabled: p.is_disabled,
        viewOnly: p.view_only,
        cancelOnly: p.cancel_only,
        limitOnly: p.limit_only,
        postOnly: p.post_only,
        auctionMode: p.auction_mode,
      },
      rules: {
        quantityIncrement: p.base_increment,
        priceIncrement: p.price_increment,
        quoteIncrement: p.quote_increment,
        minimumQuantity: p.base_min_size,
        maximumQuantity: p.base_max_size,
        minimumQuoteAmount: p.quote_min_size,
        maximumQuoteAmount: p.quote_max_size,
      },
      futures: futuresDetails(p),
      orderBook: {
        productId: b.productId,
        time: b.time,
        quantityUnit: quantityUnit(p),
        bids: b.bids,
        asks: b.asks,
        midpoint: mid,
        spread,
        spreadBasisPoints:
          spread !== null && mid !== null && mid > 0
            ? (spread / mid) * 10000
            : null,
        bidQuantity: bidSize,
        askQuantity: askSize,
        imbalance:
          bidSize + askSize > 0
            ? (bidSize - askSize) / (bidSize + askSize)
            : null,
      },
    };
  }

  function rates(currency: string) {
    return cached("rates:" + currency, async () => {
      const response = await app.getExchangeRates({ currency });
      return response.data.rates;
    });
  }

  server.registerTool(
    "list_coinbase_markets",
    {
      title: "List Coinbase markets",
      description:
        "Find active Coinbase Advanced Trade Spot pairs or futures. Sorted by 24-hour price change or name, or by 24-hour volume within one quote currency.",
      inputSchema: {
        productType: z.enum(["SPOT", "FUTURE"]).default("SPOT"),
        query: z
          .string()
          .trim()
          .max(40)
          .optional()
          .describe("For example BTC or Bitcoin"),
        baseCurrency: assetSchema
          .optional()
          .describe("Exact base currency or futures underlying asset"),
        quoteCurrency: assetSchema
          .optional()
          .describe("Exact quote currency, such as USD, USDC, EUR or GBP"),
        includeSharedBookAliases: z
          .boolean()
          .default(false)
          .describe(
            "Include aliases such as BTC-USDC. Asking for a quote currency such as USDC includes matching aliases automatically.",
          ),
        sort: z.enum(["volume", "change", "name"]).default("volume"),
        limit: z.number().int().min(1).max(100).default(20),
        offset: z.number().int().min(0).max(10000).default(0),
      },
      annotations: readOnly,
    },
    (args) =>
      result(async () => {
        const quote = args.quoteCurrency;
        const includeAliases =
          args.includeSharedBookAliases ||
          (quote !== undefined && quote !== "USD");
        const needle = args.query?.toUpperCase().replaceAll("/", "-");
        const matches = (await products(args.productType)).filter((p) => {
          if (p.product_type !== args.productType || !active(p)) return false;
          if (!includeAliases && p.alias) return false;
          if (args.baseCurrency && underlying(p) !== args.baseCurrency)
            return false;
          if (quote && p.quote_currency_id !== quote) return false;
          if (needle) {
            const haystack = [
              p.product_id,
              p.display_name,
              p.base_name,
              p.future_product_details?.contract_root_unit,
            ]
              .filter(Boolean)
              .join(" ")
              .toUpperCase();
            if (!haystack.includes(needle)) return false;
          }
          return true;
        });
        matches.sort((a, b) => {
          let order = 0;
          if (args.sort === "volume") {
            // Group by quote currency because turnover in different currencies is not comparable.
            const preferred = quote ?? "USD";
            order =
              Number(b.quote_currency_id === preferred) -
              Number(a.quote_currency_id === preferred);
            if (order === 0) {
              order = a.quote_currency_id.localeCompare(b.quote_currency_id);
            }
            if (order === 0) {
              order = descendingNullLast(
                num(a.approximate_quote_24h_volume),
                num(b.approximate_quote_24h_volume),
              );
            }
          } else if (args.sort === "change") {
            order = descendingNullLast(
              num(a.price_percentage_change_24h),
              num(b.price_percentage_change_24h),
            );
          }
          return order || a.product_id.localeCompare(b.product_id);
        });
        const page = matches.slice(args.offset, args.offset + args.limit);
        const next = args.offset + page.length;
        return {
          total: matches.length,
          markets: page.map((p) => ({
            ...summary(p),
            ...(p.product_type === "FUTURE"
              ? { futures: futuresDetails(p) }
              : {}),
          })),
          nextOffset: next < matches.length ? next : null,
        };
      }),
  );

  server.registerTool(
    "get_coinbase_snapshot",
    {
      title: "Get Coinbase market snapshot",
      description:
        "Read a Coinbase price, trading rules, shared order book aliases and order book. Futures snapshots also include contract size, trading session, funding and open interest.",
      inputSchema: {
        productId: defaultProduct,
        depth: z.number().int().min(1).max(50).default(10),
      },
      annotations: readOnly,
    },
    ({ productId, depth }) => result(() => snapshot(productId, depth)),
  );

  server.registerTool(
    "get_coinbase_candles",
    {
      title: "Get Coinbase candles",
      description:
        "Read up to 300 Coinbase OHLCV candles, oldest first, with a summary of closed candles and missing intervals. Use nextBefore to read earlier candles.",
      inputSchema: {
        productId: defaultProduct,
        interval: z
          .enum(["1m", "5m", "15m", "30m", "1h", "2h", "4h", "6h", "1d"])
          .default("1h"),
        limit: z.number().int().min(1).max(300).default(24),
        before: timeSchema
          .optional()
          .describe(
            "Exclusive end time in ISO 8601. For pagination, use the previous nextBefore value.",
          ),
      },
      annotations: readOnly,
    },
    ({ productId, interval, limit, before }) =>
      result(async () => {
        const [granularity, step] = intervals[interval];
        const now = Math.floor(Date.now() / 1000);
        const end = before ? Math.floor(Date.parse(before) / 1000) : now + 1;
        if (end <= 0 || end > now + 1) {
          throw new UserError(
            "Choose a before time after 1970 and no later than now.",
          );
        }
        if (end <= limit * step)
          throw new UserError("The requested time range is too early.");
        const last = Math.floor((end - 1) / step) * step;
        const first = last - (limit - 1) * step;
        const [p, response] = await Promise.all([
          product(productId),
          cached(["candles", productId, interval, first, end].join(":"), () =>
            api.getPublicProductCandles({
              product_id: productId,
              start: String(first),
              end: String(Math.min(end - 1, now)),
              granularity,
              limit,
            }),
          ),
        ]);
        const candles = (response.candles ?? [])
          .map((c) => {
            const start = Number(c.start);
            return {
              startSeconds: start,
              time: new Date(start * 1000).toISOString(),
              open: num(c.open),
              high: num(c.high),
              low: num(c.low),
              close: num(c.close),
              volume: num(c.volume),
              closed: start + step <= now,
            };
          })
          .filter((c) => c.startSeconds >= first && c.startSeconds < end)
          .sort((a, b) => a.startSeconds - b.startSeconds);
        const closed = candles.filter((c) => c.closed);
        const present = new Set(candles.map((c) => c.startSeconds));
        const missing: string[] = [];
        for (let t = first; t <= last; t += step) {
          if (!present.has(t)) missing.push(new Date(t * 1000).toISOString());
        }
        const open = closed[0]?.open ?? null;
        const close = closed[closed.length - 1]?.close ?? null;
        const highs = closed.flatMap((c) => (c.high === null ? [] : [c.high]));
        const lows = closed.flatMap((c) => (c.low === null ? [] : [c.low]));
        return {
          productId,
          interval,
          priceCurrency: p.quote_currency_id,
          volumeUnit: quantityUnit(p),
          from: new Date(first * 1000).toISOString(),
          candles: candles.map((c) => ({
            time: c.time,
            open: c.open,
            high: c.high,
            low: c.low,
            close: c.close,
            volume: c.volume,
            closed: c.closed,
          })),
          closedCandleSummary: {
            count: closed.length,
            open,
            close,
            high: highs.length ? Math.max(...highs) : null,
            low: lows.length ? Math.min(...lows) : null,
            volume: closed.reduce((sum, c) => sum + (c.volume ?? 0), 0),
            changePercent:
              open !== null && close !== null && open > 0
                ? ((close - open) / open) * 100
                : null,
          },
          missingIntervals: missing,
          nextBefore: new Date(first * 1000).toISOString(),
        };
      }),
  );

  server.registerTool(
    "get_coinbase_trades",
    {
      title: "Get Coinbase public trades",
      description:
        "Read recent public Coinbase trades. The reported side is the maker side; the result also gives the opposite taker side and volume-weighted average price.",
      inputSchema: {
        productId: defaultProduct,
        limit: z.number().int().min(1).max(100).default(50),
      },
      annotations: readOnly,
    },
    ({ productId, limit }) =>
      result(async () => {
        const [p, response] = await Promise.all([
          product(productId),
          cached(
            "trades:" + productId + ":" + limit,
            (): Promise<Trades> =>
              api.getPublicMarketTrades({ product_id: productId, limit }),
          ),
        ]);
        const trades = (response.trades ?? []).slice(0, limit).map((t) => ({
          tradeId: t.trade_id,
          time: t.time,
          price: num(t.price),
          size: num(t.size),
          makerSide: t.side,
          takerSide: t.side === "BUY" ? "SELL" : "BUY",
        }));
        let volume = 0;
        let notional = 0;
        let buyerVolume = 0;
        let sellerVolume = 0;
        for (const t of trades) {
          if (t.price === null || t.size === null) continue;
          volume += t.size;
          notional += t.price * t.size;
          if (t.takerSide === "BUY") buyerVolume += t.size;
          else sellerVolume += t.size;
        }
        return {
          productId,
          priceCurrency: p.quote_currency_id,
          quantityUnit: quantityUnit(p),
          bestBid: num(response.best_bid),
          bestAsk: num(response.best_ask),
          trades,
          summary: {
            volume,
            buyerInitiatedVolume: buyerVolume,
            sellerInitiatedVolume: sellerVolume,
            volumeWeightedAveragePrice: volume > 0 ? notional / volume : null,
          },
        };
      }),
  );

  server.registerTool(
    "compare_coinbase_markets",
    {
      title: "Compare Coinbase markets for one asset",
      description:
        "Compare one asset across Coinbase Spot quote currencies and futures. Converts prices to a common currency with Coinbase reference exchange rates and marks products that share an order book.",
      inputSchema: {
        asset: assetSchema.default("BTC"),
        currency: assetSchema
          .default("USD")
          .describe("Common currency for the converted prices"),
        limit: z.number().int().min(1).max(100).default(30),
      },
      annotations: readOnly,
    },
    ({ asset, currency, limit }) =>
      result(async () => {
        const [spot, futures, exchangeRates] = await Promise.all([
          products("SPOT"),
          products("FUTURE"),
          rates(currency),
        ]);
        const rate = (from: string): number | null => {
          if (from === currency) return 1;
          // Exchange rates from the common currency: one unit of currency buys rate[from].
          const value = positive(exchangeRates[from]);
          return value === null ? null : 1 / value;
        };
        const all = [...spot, ...futures].filter(
          (p) => active(p) && underlying(p) === asset,
        );
        if (!all.length) {
          throw new UserError(
            "No active Coinbase Spot or futures markets for " + asset + ".",
          );
        }
        all.sort((a, b) => {
          const rank = (p: Product) =>
            p.product_type === "SPOT"
              ? p.quote_currency_id === currency
                ? 0
                : p.alias
                  ? 2
                  : 1
              : 3;
          return (
            rank(a) - rank(b) ||
            descendingNullLast(
              num(a.approximate_quote_24h_volume),
              num(b.approximate_quote_24h_volume),
            ) ||
            a.product_id.localeCompare(b.product_id)
          );
        });
        const converted = (p: Product) => {
          const price = num(p.price);
          const r = rate(p.quote_currency_id);
          return price !== null && r !== null ? price * r : null;
        };
        const reference =
          all.find(
            (p) =>
              p.product_type === "SPOT" &&
              !p.alias &&
              positive(converted(p)) !== null,
          ) ?? all.find((p) => positive(converted(p)) !== null);
        const referencePrice = reference ? converted(reference) : null;
        return {
          asset,
          currency,
          referenceProductId: reference?.product_id ?? null,
          referencePrice,
          total: all.length,
          markets: all.slice(0, limit).map((p) => {
            const value = converted(p);
            const f = futuresDetails(p);
            return {
              productId: p.product_id,
              productType: p.product_type,
              name: p.display_name,
              price: num(p.price),
              quoteCurrency: p.quote_currency_id,
              convertedPrice: value,
              differenceBasisPoints: difference(value, referencePrice),
              sharedBookWith: text(p.alias),
              ...(f
                ? {
                    contractSize: f.contractSize,
                    expiry: f.expiry,
                    fundingRate: f.fundingRate,
                    openInterestContracts: f.openInterestContracts,
                  }
                : {}),
            };
          }),
        };
      }),
  );

  server.registerTool(
    "convert_coinbase_currency",
    {
      title: "Convert currency with Coinbase prices",
      description:
        "Convert an amount with the Coinbase App reference price, currently or on a past date. This is an estimate and does not convert funds.",
      inputSchema: {
        from: assetSchema.default("BTC"),
        to: assetSchema.default("USD"),
        amount: z.number().min(0).max(1e15).default(1),
        date: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional()
          .describe("Past date as YYYY-MM-DD. Omit for the current price."),
      },
      annotations: readOnly,
    },
    ({ from, to, amount, date }) =>
      result(async () => {
        if (date) {
          const parsed = new Date(date + "T00:00:00Z");
          if (
            Number.isNaN(parsed.getTime()) ||
            parsed.toISOString().slice(0, 10) !== date ||
            date > new Date().toISOString().slice(0, 10)
          ) {
            throw new UserError("Use a valid past date in YYYY-MM-DD format.");
          }
        }
        if (from === to) {
          return {
            from,
            to,
            amount,
            convertedAmount: amount,
            price: 1,
            date: date ?? null,
          };
        }
        const response = await cached(
          ["conversion", from, to, date ?? "current"].join(":"),
          () =>
            app.getSpotPrice({
              currencyPair: from + "-" + to,
              ...(date ? { date } : {}),
            }),
        );
        const price = positive(response.data.amount);
        if (price === null)
          throw new UserError("No Coinbase price for " + from + "-" + to + ".");
        return {
          from,
          to,
          amount,
          price,
          convertedAmount: amount * price,
          date: date ?? null,
        };
      }),
  );

  server.registerTool(
    "estimate_coinbase_order_fill",
    {
      title: "Estimate a Coinbase order fill",
      description:
        "Estimate a market order against the top 100 Coinbase order book levels without placing an order. Spot quantity is in the base currency; futures quantity is in contracts.",
      inputSchema: {
        productId: defaultProduct,
        side: z.enum(["buy", "sell"]),
        quantity: z.number().positive().max(1e12),
      },
      annotations: readOnly,
    },
    ({ productId, side, quantity }) =>
      result(async () => {
        const [p, b] = await Promise.all([
          product(productId),
          book(productId, 100),
        ]);
        const factor = multiplier(p);
        const levels = side === "buy" ? b.asks : b.bids;
        const best = levels[0]?.price;
        if (best === undefined)
          throw new UserError(
            "The Coinbase order book has no orders on this side.",
          );
        let remaining = quantity;
        let filled = 0;
        let value = 0;
        let levelsUsed = 0;
        let lastPrice: number | null = null;
        for (const level of levels) {
          if (remaining <= 0) break;
          const take = Math.min(remaining, level.size);
          filled += take;
          value += take * factor * level.price;
          remaining -= take;
          levelsUsed++;
          lastPrice = level.price;
          if (remaining <= quantity * 1e-12) {
            remaining = 0;
            break;
          }
        }
        const average = filled > 0 ? value / (filled * factor) : null;
        const diff = difference(average, best);
        const increment = positive(p.base_increment);
        const units = increment === null ? null : quantity / increment;
        const minimum = num(p.base_min_size);
        const maximum = positive(p.base_max_size);
        const minimumQuote = positive(p.quote_min_size);
        return {
          productId,
          orderBookTime: b.time,
          side,
          quantityUnit: quantityUnit(p),
          quoteCurrency: p.quote_currency_id,
          contractMultiplier: p.product_type === "FUTURE" ? factor : null,
          requestedQuantity: quantity,
          filledQuantity: filled,
          unfilledQuantity: remaining,
          complete: remaining === 0,
          bestPrice: best,
          averagePrice: average,
          lastPrice,
          approximateQuoteValue: value,
          slippageBasisPoints:
            diff === null ? null : side === "buy" ? diff : -diff,
          levelsUsed,
          quantityChecks: {
            matchesIncrement:
              units === null
                ? null
                : Math.abs(units - Math.round(units)) <=
                  1e-8 * Math.max(1, Math.abs(units) * 1e-6),
            belowMinimumQuantity: minimum !== null && quantity < minimum,
            aboveMaximumQuantity: maximum !== null && quantity > maximum,
            belowMinimumQuoteAmount:
              minimumQuote !== null && value < minimumQuote,
          },
        };
      }),
  );

  if (account) {
    async function requireAccount(): Promise<CBAdvancedTradeClient> {
      if (!account) throw new Error("Account tools are disabled.");
      const permissions = await account.getApiKeyPermissions();
      if (!permissions.can_view) {
        throw new UserError(
          "The Coinbase API key does not have View permission.",
        );
      }
      if (
        permissions.can_trade !== false ||
        permissions.can_transfer !== false
      ) {
        throw new UserError(
          "Use a dedicated Coinbase CDP API key with View permission only, Trade and Transfer disabled, and a strict IP whitelist.",
        );
      }
      return account;
    }

    server.registerTool(
      "get_coinbase_balances",
      {
        title: "Get Coinbase balances",
        description:
          "Read one page of Coinbase Advanced Trade balances. Pass nextCursor to read the next page; a page can contain only zero balances.",
        inputSchema: {
          includeZero: z.boolean().default(false),
          limit: z.number().int().min(1).max(250).default(100),
          cursor: cursorSchema,
        },
        annotations: readOnly,
      },
      ({ includeZero, limit, cursor }) =>
        result(async () => {
          const client = await requireAccount();
          const response = await client.getAccounts({
            limit,
            ...(cursor ? { cursor } : {}),
          });
          return {
            balances: (response.accounts ?? [])
              .map((a) => {
                const available = num(a.available_balance?.value);
                const held = num(a.hold?.value);
                return {
                  currency: a.currency,
                  available,
                  held,
                  total:
                    available !== null && held !== null
                      ? available + held
                      : null,
                  active: a.active,
                };
              })
              .filter((a) => includeZero || a.total !== 0),
            nextCursor: response.has_next ? response.cursor || null : null,
          };
        }, true),
    );

    server.registerTool(
      "get_coinbase_portfolios",
      {
        title: "Get Coinbase portfolios",
        description:
          "List Coinbase portfolios, or read one portfolio breakdown by its portfolio ID.",
        inputSchema: {
          portfolioId: z
            .string()
            .regex(/^[A-Za-z0-9-]{1,80}$/)
            .optional(),
          currency: assetSchema.default("USD"),
        },
        annotations: readOnly,
      },
      ({ portfolioId, currency }) =>
        result(async () => {
          const client = await requireAccount();
          if (!portfolioId) {
            const response = await client.getPortfolios();
            return {
              portfolios: (response.portfolios ?? [])
                .filter((p) => !p.deleted)
                .map((p) => ({
                  portfolioId: p.uuid,
                  name: p.name,
                  type: p.type,
                })),
            };
          }
          const { breakdown: b } = await client.getPortfolioBreakdown({
            portfolio_uuid: portfolioId,
            currency,
          });
          return {
            portfolioId: b.portfolio.uuid,
            name: b.portfolio.name,
            balances: b.portfolio_balances,
            spotPositions: (b.spot_positions ?? [])
              .filter((p) => p.total_balance_crypto !== 0)
              .map((p) => ({
                asset: p.asset,
                quantity: p.total_balance_crypto,
                fiatValue: p.total_balance_fiat,
                allocation: p.allocation,
              })),
            futuresPositions: (b.futures_positions ?? []).map((p) => ({
              productId: p.product_id,
              side: p.side,
              amount: p.amount,
              averageEntryPrice: p.avg_entry_price,
              currentPrice: p.current_price,
              unrealisedPnl: p.unrealized_pnl,
            })),
            perpetualPositions: (b.perp_positions ?? []).map((p) => ({
              productId: p.product_id,
              side: p.position_side,
              netSize: p.net_size,
              markPrice: p.mark_price,
              unrealisedPnl: p.unrealized_pnl,
            })),
          };
        }, true),
    );

    server.registerTool(
      "get_coinbase_futures_positions",
      {
        title: "Get Coinbase futures positions",
        description: "Read open Coinbase Financial Markets futures positions.",
        inputSchema: {},
        annotations: readOnly,
      },
      () =>
        result(async () => {
          const client = await requireAccount();
          const response = await client.getFuturesPositions();
          return {
            positions: (response.positions ?? []).map((p) => ({
              productId: p.product_id,
              side: p.side,
              contracts: num(p.number_of_contracts),
              currentPrice: num(p.current_price),
              averageEntryPrice: num(p.avg_entry_price),
              unrealisedPnl: num(p.unrealized_pnl),
              dailyRealisedPnl: num(p.daily_realized_pnl),
              expiry: p.expiration_time,
            })),
          };
        }, true),
    );

    server.registerTool(
      "get_coinbase_orders",
      {
        title: "Get Coinbase orders",
        description:
          "Read one page of Coinbase open, filled or cancelled orders. Pass nextCursor for another page.",
        inputSchema: {
          status: z.enum(["OPEN", "FILLED", "CANCELLED"]).default("OPEN"),
          productId: productSchema.optional(),
          limit: pageLimit,
          cursor: cursorSchema,
        },
        annotations: readOnly,
      },
      ({ status, productId, limit, cursor }) =>
        result(async () => {
          const client = await requireAccount();
          const response = await client.getOrders({
            order_status: [status],
            limit,
            ...(productId ? { product_ids: [productId] } : {}),
            ...(cursor ? { cursor } : {}),
          });
          return {
            orders: (response.orders ?? []).map((o) => ({
              orderId: o.order_id,
              productId: o.product_id,
              side: o.side,
              type: o.order_type,
              status: o.status,
              createdAt: o.created_time,
              configuration: o.order_configuration,
              filledSize: num(o.filled_size),
              sizeInQuote: o.size_in_quote,
              averageFilledPrice: num(o.average_filled_price),
              filledValue: num(o.filled_value),
            })),
            nextCursor: response.has_next ? response.cursor || null : null,
          };
        }, true),
    );

    server.registerTool(
      "get_coinbase_fills",
      {
        title: "Get Coinbase account fills",
        description:
          "Read one page of the account's executed Coinbase trades. Pass nextCursor for another page.",
        inputSchema: {
          productId: productSchema.optional(),
          limit: pageLimit,
          cursor: cursorSchema,
        },
        annotations: readOnly,
      },
      ({ productId, limit, cursor }) =>
        result(async () => {
          const client = await requireAccount();
          const response = await client.getFills({
            limit,
            ...(productId ? { product_ids: [productId] } : {}),
            ...(cursor ? { cursor } : {}),
          });
          const fills = response.fills ?? [];
          return {
            fills: fills.map((f) => ({
              tradeId: f.trade_id,
              orderId: f.order_id,
              productId: f.product_id,
              time: f.trade_time,
              side: f.side,
              price: num(f.price),
              size: num(f.size),
              sizeInQuote: f.size_in_quote,
              liquidity: f.liquidity_indicator,
            })),
            nextCursor:
              fills.length > 0 && response.cursor ? response.cursor : null,
          };
        }, true),
    );
  }

  server.registerResource(
    "coinbase-market",
    new ResourceTemplate("coinbase://market/{productId}", { list: undefined }),
    {
      title: "Coinbase market snapshot",
      description: "For example coinbase://market/BTC-USD",
      mimeType: "application/json",
    },
    async (uri, variables) => {
      let decoded: unknown = variables.productId;
      try {
        if (typeof decoded === "string") decoded = decodeURIComponent(decoded);
      } catch {
        throw new Error("Use a URI such as coinbase://market/BTC-USD.");
      }
      const parsed = productSchema.safeParse(decoded);
      if (!parsed.success) {
        throw new Error("Use a URI such as coinbase://market/BTC-USD.");
      }
      try {
        return {
          contents: [
            {
              uri: uri.href,
              mimeType: "application/json",
              text: payload(await snapshot(parsed.data, 5)),
            },
          ],
        };
      } catch (error) {
        throw new Error(safeError(error, false));
      }
    },
  );

  server.registerPrompt(
    "coinbase_market_report",
    {
      title: "Coinbase market report",
      description: "Prepare a factual report on a Coinbase asset",
      argsSchema: { asset: z.string().min(1).max(32) },
    },
    ({ asset }) => {
      const parsed = assetSchema.safeParse(asset);
      if (!parsed.success) throw new Error("Use an asset such as BTC.");
      return {
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text:
                "Write a factual report on " +
                parsed.data +
                " on Coinbase. Call compare_coinbase_markets with this asset. Choose the reference Spot product and call get_coinbase_snapshot and get_coinbase_candles for it. Include data times, state quantities and currencies, distinguish closed candles from open ones, report missing data, and do not add volumes from products that share an order book. Do not include account data.",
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
): CoinbaseMcpOptions {
  const enabled = z
    .enum(["true", "false"])
    .parse(env.COINBASE_MCP_ENABLE_ACCOUNT ?? "false");
  if (enabled === "false") return {};

  const file = env.COINBASE_CDP_API_KEY_FILE;
  const name = env.COINBASE_API_KEY;
  const privateKey = env.COINBASE_API_SECRET;
  if (file) {
    if (name || privateKey) {
      throw new Error(
        "Use either COINBASE_CDP_API_KEY_FILE or COINBASE_API_KEY and COINBASE_API_SECRET, not both.",
      );
    }
    let data: unknown;
    try {
      data = JSON.parse(readFileSync(file, "utf8")) as unknown;
    } catch {
      throw new Error("Could not read the CDP API key file as JSON.");
    }
    const parsed = z
      .object({ name: z.string().min(1), privateKey: z.string().min(1) })
      .safeParse(data);
    if (!parsed.success) {
      throw new Error("The CDP API key file must contain name and privateKey.");
    }
    return { credentials: parsed.data };
  }
  if (!name || !privateKey) {
    throw new Error(
      "Set COINBASE_CDP_API_KEY_FILE, or both COINBASE_API_KEY and COINBASE_API_SECRET, to enable account tools.",
    );
  }
  return { credentials: { name, privateKey } };
}

async function preview() {
  const server = createCoinbaseMcpServer();
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "coinbase-preview", version: "1.0.0" });
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  try {
    const calls = [
      {
        name: "list_coinbase_markets",
        arguments: { quoteCurrency: "USD", limit: 3 },
      },
      {
        name: "get_coinbase_snapshot",
        arguments: { productId: "BTC-USD", depth: 3 },
      },
      {
        name: "get_coinbase_candles",
        arguments: { productId: "ETH-EUR", interval: "4h", limit: 3 },
      },
      {
        name: "compare_coinbase_markets",
        arguments: { asset: "BTC", limit: 5 },
      },
      {
        name: "convert_coinbase_currency",
        arguments: { from: "BTC", to: "GBP", amount: 0.1 },
      },
    ];
    for (const call of calls) {
      const response = await client.callTool(call);
      if (!Array.isArray(response.content)) {
        throw new Error("Unexpected response from " + call.name);
      }
      console.log(
        call.name,
        response.content
          .flatMap((item) => (item.type === "text" ? [String(item.text)] : []))
          .join("\n"),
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
  if (args.length === 1 && args[0] === "--preview") {
    await preview();
    return;
  }
  if (args.length) {
    throw new Error(
      "Unknown arguments. Use --preview or start without arguments.",
    );
  }
  const server = createCoinbaseMcpServer(optionsFromEnv(process.env));
  let closing = false;
  const close = async () => {
    if (closing) return;
    closing = true;
    await server.close();
  };
  process.once("SIGINT", () => void close());
  process.once("SIGTERM", () => void close());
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
