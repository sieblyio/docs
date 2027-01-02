import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  McpServer,
  ResourceTemplate,
} from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import {
  FuturesClient,
  SpotClient,
  type FuturesContractInfo,
  type FuturesKline,
  type FuturesKlinePeriod,
  type FuturesOpenOrders,
  type FuturesPositionInfo,
  type SpotKline,
  type SpotTradingSymbol,
} from "@siebly/htx-api";
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { z } from "zod";

class UserError extends Error {}

function num(value: unknown): number | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  if (value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function iso(value: unknown): string | null {
  const n = num(value);
  if (n === null || n <= 0) return null;
  const date = new Date(n);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function percent(value: unknown): number | null {
  const n = num(value);
  return n === null ? null : n * 100;
}

function descendingNullLast(a: number | null, b: number | null) {
  if (a === null) return b === null ? 0 : 1;
  if (b === null) return -1;
  return b - a;
}

type Level = { price: number; size: number; baseSize: number };

function levels(
  rows: readonly (readonly number[])[] | undefined,
  descending: boolean,
  multiplier: number,
): Level[] {
  return (rows ?? [])
    .flatMap((row) => {
      const price = num(row[0]);
      const size = num(row[1]);
      return price !== null && price > 0 && size !== null && size > 0
        ? [{ price, size, baseSize: size * multiplier }]
        : [];
    })
    .sort((a, b) => (descending ? b.price - a.price : a.price - b.price));
}

type Category = "SPOT" | "FUTURES";
type Credentials = { apiKey: string; apiSecret: string };
export interface HtxMcpOptions {
  cacheMs?: number;
  account?: Credentials;
  clients?: { spot: SpotClient; futures: FuturesClient };
  accountClients?: { spot: SpotClient; futures: FuturesClient };
}

const readOnly = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};

const categorySchema = z
  .enum(["SPOT", "FUTURES"])
  .default("SPOT")
  .describe("SPOT or FUTURES (USDT-margined perpetual and dated futures)");
const symbolSchema = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .describe("Spot: btcusdt or BTC/USDT. Futures: BTC-USDT or BTC-USDT-270108");
const marketSchema = {
  category: categorySchema,
  symbol: symbolSchema.optional(),
};
const assetSchema = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .transform((value) => value.toUpperCase());
const limitSchema = z.number().int().min(1).max(100).default(20);
const offsetSchema = z.number().int().min(0).max(10000).default(0);
const pageSchema = z.number().int().min(1).max(1000).default(1);

const periods = {
  "1m": { period: "1min", ms: 60_000 },
  "5m": { period: "5min", ms: 300_000 },
  "15m": { period: "15min", ms: 900_000 },
  "30m": { period: "30min", ms: 1_800_000 },
  "1h": { period: "60min", ms: 3_600_000 },
  "4h": { period: "4hour", ms: 14_400_000 },
  "1d": { period: "1day", ms: 86_400_000 },
  "1w": { period: "1week", ms: 604_800_000 },
} satisfies Record<string, { period: FuturesKlinePeriod; ms: number }>;

type Market = {
  category: Category;
  symbol: string;
  base: string;
  quote: string;
  status: string;
  multiplier: number;
  spot?: SpotTradingSymbol;
  futures?: FuturesContractInfo;
};

function contractStatus(contract: FuturesContractInfo): string {
  return contract.contract_status === 1
    ? "trading"
    : "inactive (status " + contract.contract_status + ")";
}

function spotMarket(row: SpotTradingSymbol): Market {
  return {
    category: "SPOT",
    symbol: row.sc,
    base: row.bc.toUpperCase(),
    quote: row.qc.toUpperCase(),
    status: row.state,
    multiplier: 1,
    spot: row,
  };
}

function futuresMarket(row: FuturesContractInfo): Market {
  const [, quote = "USDT"] = (row.pair || row.contract_code).split("-");
  return {
    category: "FUTURES",
    symbol: row.contract_code,
    base: row.symbol.toUpperCase(),
    quote: quote.toUpperCase(),
    status: contractStatus(row),
    multiplier: row.contract_size,
    futures: row,
  };
}

function describeMarket(m: Market) {
  return {
    category: m.category,
    symbol: m.symbol,
    base: m.base,
    quote: m.quote,
    status: m.status,
    orderBookUnit: m.category === "SPOT" ? m.base : "contracts",
    ...(m.futures
      ? {
          contractType:
            m.futures.business_type === "futures" ? "dated" : "perpetual",
          contractSize: m.futures.contract_size,
          priceTick: m.futures.price_tick,
          marginModes: m.futures.support_margin_mode ?? null,
          deliveryTime: iso(m.futures.delivery_time),
        }
      : {}),
  };
}

function errorText(privateData: boolean, error: unknown): string {
  if (error instanceof UserError) return error.message;
  if (privateData) {
    return "Could not read HTX account data. Use a key with minimum permissions and a strict IP whitelist, and check the account mode, selected margin mode and system clock.";
  }
  return "Could not read HTX market data. Check the category and symbol with list_htx_markets, or try again later.";
}

function checked<T extends { status?: string }>(response: T): T {
  if (response.status !== undefined && response.status !== "ok") {
    throw new Error("HTX returned an unsuccessful response");
  }
  return response;
}

function paginate<T>(rows: T[], offset: number, limit: number) {
  const items = rows.slice(offset, offset + limit);
  return {
    items,
    nextOffset:
      offset + items.length < rows.length ? offset + items.length : null,
  };
}

export function createHtxMcpServer(options: HtxMcpOptions = {}): McpServer {
  const spot = options.clients?.spot ?? new SpotClient({}, { timeout: 10_000 });
  const futures =
    options.clients?.futures ?? new FuturesClient({}, { timeout: 10_000 });
  const cacheMs = options.cacheMs ?? 5000;
  const cache = new Map<string, { expires: number; value: Promise<unknown> }>();

  function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
    if (cacheMs <= 0) return load();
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
      retrievedAt: new Date().toISOString(),
      data,
    });

  async function result(
    load: () => Promise<unknown>,
    privateData = false,
  ): Promise<CallToolResult> {
    try {
      return { content: [{ type: "text", text: payload(await load()) }] };
    } catch (error) {
      return {
        isError: true,
        content: [{ type: "text", text: errorText(privateData, error) }],
      };
    }
  }

  function markets(category: Category): Promise<Market[]> {
    return cached("markets:" + category, async () => {
      if (category === "SPOT") {
        return checked(await spot.getTradingSymbols()).data.map(spotMarket);
      }
      return checked(
        await futures.getLinearSwapContractInfo({ business_type: "all" }),
      ).data.map(futuresMarket);
    });
  }

  async function resolve(category: Category, input?: string): Promise<Market> {
    const raw = (
      input ?? (category === "SPOT" ? "btcusdt" : "BTC-USDT")
    ).trim();
    const all = await markets(category);
    const lower = raw.toLowerCase();
    const exact = all.find((m) => m.symbol.toLowerCase() === lower);
    if (exact) return exact;
    const matches = all.filter((m) => {
      if (category === "SPOT") {
        return (
          (m.base + "/" + m.quote).toLowerCase() === lower ||
          (m.base + "-" + m.quote).toLowerCase() === lower ||
          (m.base + "_" + m.quote).toLowerCase() === lower
        );
      }
      return m.symbol.toLowerCase() === lower.replace(/[/_]/g, "-");
    });
    if (matches.length === 1 && matches[0]) return matches[0];
    throw new UserError(
      "Unknown HTX " +
        category +
        " market. Use list_htx_markets to find the symbol.",
    );
  }

  type Ticker = {
    open: number | null;
    last: number | null;
    high: number | null;
    low: number | null;
    changePercent: number | null;
    baseVolume24h: number | null;
    quoteTurnover24h: number | null;
    trades24h: number | null;
  };

  function ticker(
    row: {
      open: number | string;
      close: number | string;
      high: number | string;
      low: number | string;
      amount: number | string;
      count: number;
    },
    turnover: number | string | undefined,
  ): Ticker {
    const open = num(row.open);
    const last = num(row.close);
    return {
      open,
      last,
      high: num(row.high),
      low: num(row.low),
      changePercent:
        open !== null && open !== 0 && last !== null
          ? ((last - open) / open) * 100
          : null,
      baseVolume24h: num(row.amount),
      quoteTurnover24h: num(turnover),
      trades24h: row.count,
    };
  }

  function allTickers(category: Category): Promise<Map<string, Ticker>> {
    return cached("tickers:" + category, async () => {
      const output = new Map<string, Ticker>();
      if (category === "SPOT") {
        for (const row of checked(await spot.getTickers()).data) {
          output.set(row.symbol, ticker(row, row.vol));
        }
      } else {
        for (const row of checked(
          await futures.getLinearSwapTickers({ business_type: "all" }),
        ).ticks) {
          if (row.contract_code) {
            output.set(
              row.contract_code,
              ticker(row, row.trade_turnover ?? row.vol),
            );
          }
        }
      }
      return output;
    });
  }

  async function book(m: Market) {
    return cached("book:" + m.category + ":" + m.symbol, async () => {
      const response =
        m.category === "SPOT"
          ? checked(
              await spot.getMarketDepth({ symbol: m.symbol, type: "step0" }),
            ).tick
          : checked(
              await futures.getLinearSwapMarketDepth({
                contract_code: m.symbol,
                type: "step0",
              }),
            ).tick;
      const bids = levels(response.bids, true, m.multiplier);
      const asks = levels(response.asks, false, m.multiplier);
      const bid = bids[0]?.price ?? null;
      const ask = asks[0]?.price ?? null;
      const mid = bid !== null && ask !== null ? (bid + ask) / 2 : null;
      return {
        time: iso(response.ts),
        bestBid: bid,
        bestAsk: ask,
        spread: bid !== null && ask !== null ? ask - bid : null,
        spreadBps:
          bid !== null && ask !== null && mid
            ? ((ask - bid) / mid) * 10000
            : null,
        bids,
        asks,
      };
    });
  }

  async function snapshot(m: Market, depth: number) {
    const [t, b, rules] = await Promise.all([
      m.category === "SPOT"
        ? cached("ticker:SPOT:" + m.symbol, async () => {
            const row = checked(
              await spot.getTicker({ symbol: m.symbol }),
            ).tick;
            return ticker(row, row.vol);
          })
        : cached("ticker:FUTURES:" + m.symbol, async () => {
            const row = checked(
              await futures.getLinearSwapTicker({ contract_code: m.symbol }),
            ).tick;
            return ticker(row, row.trade_turnover);
          }),
      book(m),
      m.category === "SPOT"
        ? cached("rules:" + m.symbol, async () => {
            const rows = checked(
              await spot.getMarketSymbolsSettings({ symbols: m.symbol }),
            ).data;
            return rows.find((row) => row.symbol === m.symbol);
          })
        : Promise.resolve(undefined),
    ]);
    return {
      ...describeMarket(m),
      ticker: t,
      ...(rules
        ? {
            tradingRules: {
              priceDecimals: rules.pp ?? null,
              quantityDecimals: rules.ap ?? null,
              minimumOrderQuantity: num(rules.minoa),
              maximumOrderQuantity: num(rules.maxoa),
              minimumOrderValue: num(rules.minov),
              apiTrading: rules.at ?? null,
            },
          }
        : {}),
      orderBook: {
        ...b,
        bids: b.bids.slice(0, depth),
        asks: b.asks.slice(0, depth),
      },
    };
  }

  const server = new McpServer(
    { name: "htx-mcp-server", version: "1.0.0" },
    {
      instructions:
        "Read-only access to HTX Spot and USDT-margined futures. Use list_htx_markets to find symbols. Spot uses lowercase symbols such as btcusdt; futures use codes such as BTC-USDT.",
    },
  );

  server.registerTool(
    "list_htx_markets",
    {
      title: "List HTX markets",
      description:
        "Find HTX Spot pairs or USDT-margined futures contracts, ranked by 24-hour turnover.",
      inputSchema: {
        category: categorySchema,
        search: z.string().trim().max(64).optional(),
        quote: assetSchema.optional(),
        contract: z.enum(["all", "perpetual", "dated"]).default("all"),
        includeInactive: z.boolean().default(false),
        sort: z.enum(["turnover", "gainers", "losers"]).default("turnover"),
        limit: limitSchema,
      },
      annotations: readOnly,
    },
    (args) =>
      result(async () => {
        if (args.category === "SPOT" && args.contract !== "all") {
          throw new UserError("The contract filter applies only to FUTURES.");
        }
        const [all, tickers] = await Promise.all([
          markets(args.category),
          allTickers(args.category),
        ]);
        const query = args.search?.toLowerCase().replace(/[/_\-]/g, "");
        const rows = all
          .filter((m) => {
            const active =
              m.category === "SPOT"
                ? m.status === "online"
                : m.futures?.contract_status === 1;
            if (!args.includeInactive && !active) return false;
            if (args.quote && m.quote !== args.quote) return false;
            if (
              args.contract !== "all" &&
              (args.contract === "dated") !==
                (m.futures?.business_type === "futures")
            )
              return false;
            return (
              !query ||
              m.symbol
                .toLowerCase()
                .replace(/[/_\-]/g, "")
                .includes(query)
            );
          })
          .map((m) => ({
            ...describeMarket(m),
            ticker: tickers.get(m.symbol) ?? null,
          }));
        rows.sort((a, b) => {
          if (args.sort === "turnover") {
            return descendingNullLast(
              a.ticker?.quoteTurnover24h ?? null,
              b.ticker?.quoteTurnover24h ?? null,
            );
          }
          const x = a.ticker?.changePercent ?? null;
          const y = b.ticker?.changePercent ?? null;
          if (args.sort === "gainers") return descendingNullLast(x, y);
          return descendingNullLast(
            x === null ? null : -x,
            y === null ? null : -y,
          );
        });
        return {
          category: args.category,
          matchingMarkets: rows.length,
          markets: rows.slice(0, args.limit),
        };
      }),
  );

  server.registerTool(
    "get_htx_snapshot",
    {
      title: "Get an HTX market snapshot",
      description:
        "Read the HTX ticker, trading rules and unaggregated order book for a Spot pair or futures contract.",
      inputSchema: {
        ...marketSchema,
        depth: z.number().int().min(1).max(50).default(5),
      },
      annotations: readOnly,
    },
    ({ category, symbol, depth }) =>
      result(async () => snapshot(await resolve(category, symbol), depth)),
  );

  server.registerTool(
    "get_htx_candles",
    {
      title: "Get HTX candles",
      description:
        "Read recent HTX candles in chronological order and summarise completed candles.",
      inputSchema: {
        ...marketSchema,
        interval: z
          .enum(["1m", "5m", "15m", "30m", "1h", "4h", "1d", "1w"])
          .default("1h"),
        limit: limitSchema,
      },
      annotations: readOnly,
    },
    ({ category, symbol, interval, limit }) =>
      result(async () => {
        const m = await resolve(category, symbol);
        const selected = periods[interval];
        const rows: (SpotKline | FuturesKline)[] = await cached(
          ["candles", category, m.symbol, interval, limit].join(":"),
          async (): Promise<(SpotKline | FuturesKline)[]> =>
            category === "SPOT"
              ? checked(
                  await spot.getKlines({
                    symbol: m.symbol,
                    period: selected.period,
                    size: limit,
                  }),
                ).data
              : checked(
                  await futures.getLinearSwapKlines({
                    contract_code: m.symbol,
                    period: selected.period,
                    size: limit,
                  }),
                ).data,
        );
        const sorted = [...rows].sort((a, b) => a.id - b.id).slice(-limit);
        const candles = sorted.map((row) => ({
          start: iso(row.id * 1000),
          open: num(row.open),
          high: num(row.high),
          low: num(row.low),
          close: num(row.close),
          baseVolume: num(row.amount),
          quoteTurnover:
            category === "SPOT"
              ? num(row.vol)
              : num((row as FuturesKline).trade_turnover),
          ...(category === "FUTURES" ? { contracts: num(row.vol) } : {}),
          trades: row.count,
          closed: row.id * 1000 + selected.ms <= Date.now(),
        }));
        const closed = candles.filter((c) => c.closed);
        const first = closed[0];
        const last = closed[closed.length - 1];
        const highs = closed.flatMap((c) => (c.high === null ? [] : [c.high]));
        const lows = closed.flatMap((c) => (c.low === null ? [] : [c.low]));
        return {
          category,
          symbol: m.symbol,
          interval,
          candles,
          closedCandleSummary:
            first && last
              ? {
                  count: closed.length,
                  open: first.open,
                  close: last.close,
                  high: highs.length ? Math.max(...highs) : null,
                  low: lows.length ? Math.min(...lows) : null,
                  changePercent:
                    first.open && last.close !== null
                      ? ((last.close - first.open) / first.open) * 100
                      : null,
                  baseVolume: closed.reduce(
                    (sum, c) => sum + (c.baseVolume ?? 0),
                    0,
                  ),
                }
              : null,
        };
      }),
  );

  server.registerTool(
    "get_htx_trades",
    {
      title: "Get recent HTX trades",
      description: "Read recent public trades, newest first.",
      inputSchema: { ...marketSchema, limit: limitSchema },
      annotations: readOnly,
    },
    ({ category, symbol, limit }) =>
      result(async () => {
        const m = await resolve(category, symbol);
        return cached(
          ["trades", category, m.symbol, limit].join(":"),
          async () => {
            let trades: {
              timeMs: number;
              time: string | null;
              price: number | null;
              baseQuantity: number | null;
              contracts?: number | null;
              side: string;
            }[];
            if (category === "SPOT") {
              const response = checked(
                await spot.getHistoryTrades({ symbol: m.symbol, size: limit }),
              );
              trades = response.data.flatMap((group) =>
                group.data.map((row) => ({
                  timeMs: row.ts,
                  time: iso(row.ts),
                  price: num(row.price),
                  baseQuantity: num(row.amount),
                  side: row.direction,
                })),
              );
            } else {
              const response = checked(
                await futures.getLinearSwapTradeHistory({
                  contract_code: m.symbol,
                  size: limit,
                }),
              );
              trades = response.data.flatMap((group) =>
                group.data.map((row) => {
                  const contracts = num(row.amount);
                  return {
                    timeMs: row.ts,
                    time: iso(row.ts),
                    price: num(row.price),
                    baseQuantity:
                      num(row.quantity) ??
                      (contracts === null ? null : contracts * m.multiplier),
                    contracts,
                    side: row.direction,
                  };
                }),
              );
            }
            trades.sort((a, b) => b.timeMs - a.timeMs);
            return {
              category,
              symbol: m.symbol,
              trades: trades.slice(0, limit).map((trade) => {
                const { timeMs, ...rest } = trade;
                return { ...rest, time: iso(timeMs) };
              }),
            };
          },
        );
      }),
  );

  server.registerTool(
    "get_htx_derivatives",
    {
      title: "Get HTX funding and open interest",
      description:
        "Read the index price, current funding, funding history and open interest of an HTX USDT-margined perpetual contract.",
      inputSchema: {
        symbol: symbolSchema.default("BTC-USDT"),
        limit: z.number().int().min(1).max(50).default(10),
        page: pageSchema,
      },
      annotations: readOnly,
    },
    ({ symbol, limit, page }) =>
      result(async () => {
        const m = await resolve("FUTURES", symbol);
        if (m.futures?.business_type !== "swap") {
          throw new UserError(
            "Funding applies to perpetual contracts. Use a perpetual symbol such as BTC-USDT.",
          );
        }
        return cached(
          ["derivatives", m.symbol, limit, page].join(":"),
          async () => {
            const [funding, history, interest, index] = await Promise.all([
              futures.getLinearSwapFundingRate({ contract_code: m.symbol }),
              futures.getLinearSwapHistoricalFundingRate({
                contract_code: m.symbol,
                page_index: page,
                page_size: limit,
              }),
              futures.getLinearSwapOpenInterest({ contract_code: m.symbol }),
              futures.getLinearSwapIndexPrice({ contract_code: m.symbol }),
            ]);
            const current = checked(funding).data;
            const past = checked(history).data;
            const oi = checked(interest).data.find(
              (row) => row.contract_code === m.symbol,
            );
            const idx = checked(index).data.find(
              (row) => row.contract_code === m.symbol,
            );
            return {
              symbol: m.symbol,
              indexPrice: idx?.index_price ?? null,
              indexTime: iso(idx?.index_ts),
              funding: {
                rate: num(current.funding_rate),
                ratePercent: percent(current.funding_rate),
                fundingTime: iso(current.funding_time),
                nextFundingTime: iso(current.next_funding_time),
                intervalHours: num(m.futures?.settlement_period),
              },
              openInterest: oi
                ? {
                    contracts: oi.volume,
                    baseQuantity: oi.amount,
                    value: oi.value,
                  }
                : null,
              history: past.data.map((row) => ({
                time: iso(row.funding_time),
                rate: num(row.funding_rate),
                ratePercent: percent(row.funding_rate),
                realisedRate: num(row.realized_rate),
              })),
              page,
              nextPage:
                Number(past.current_page) < Number(past.total_page)
                  ? page + 1
                  : null,
            };
          },
        );
      }),
  );

  server.registerTool(
    "compare_htx_markets",
    {
      title: "Compare HTX Spot and futures",
      description:
        "Compare an asset across HTX Spot, perpetual futures and dated futures in the same quote currency.",
      inputSchema: {
        asset: assetSchema.default("BTC"),
        quote: assetSchema.default("USDT"),
        limit: z.number().int().min(1).max(20).default(10),
      },
      annotations: readOnly,
    },
    ({ asset, quote, limit }) =>
      result(async () => {
        const [spotMarkets, futuresMarkets, spotTickers, futuresTickers] =
          await Promise.all([
            markets("SPOT"),
            markets("FUTURES"),
            allTickers("SPOT"),
            allTickers("FUTURES"),
          ]);
        const selected = [
          ...spotMarkets.filter((m) => m.status === "online"),
          ...futuresMarkets.filter((m) => m.futures?.contract_status === 1),
        ]
          .filter((m) => m.base === asset && m.quote === quote)
          .sort((a, b) => {
            const rank = (m: Market) =>
              m.category === "SPOT"
                ? 0
                : m.futures?.business_type === "swap"
                  ? 1
                  : 2;
            return (
              rank(a) - rank(b) ||
              (a.futures?.delivery_time ?? "").localeCompare(
                b.futures?.delivery_time ?? "",
              )
            );
          });
        const reference = selected.find((m) => m.category === "SPOT");
        const spotPrice = reference
          ? spotTickers.get(reference.symbol)?.last ?? null
          : null;
        return {
          asset,
          quote,
          markets: selected.slice(0, limit).map((m) => {
            const t =
              (m.category === "SPOT" ? spotTickers : futuresTickers).get(
                m.symbol,
              ) ?? null;
            return {
              ...describeMarket(m),
              ticker: t,
              differenceFromSpotPercent:
                spotPrice && t?.last !== null && t?.last !== undefined
                  ? ((t.last - spotPrice) / spotPrice) * 100
                  : null,
            };
          }),
        };
      }),
  );

  server.registerTool(
    "estimate_htx_order_fill",
    {
      title: "Estimate an HTX order fill",
      description:
        "Estimate a market order against the current HTX order book without placing an order. Quantity is in the base currency for Spot and in contracts for Futures.",
      inputSchema: {
        ...marketSchema,
        side: z.enum(["buy", "sell"]),
        quantity: z.number().positive().max(1_000_000_000),
      },
      annotations: readOnly,
    },
    ({ category, symbol, side, quantity }) =>
      result(async () => {
        const m = await resolve(category, symbol);
        if (category === "FUTURES" && !Number.isInteger(quantity)) {
          throw new UserError("Enter a whole number of futures contracts.");
        }
        const b = await book(m);
        const bookSide = side === "buy" ? b.asks : b.bids;
        let remaining = quantity;
        let filled = 0;
        let notional = 0;
        for (const level of bookSide) {
          if (remaining <= 0) break;
          const take = Math.min(remaining, level.size);
          filled += take;
          notional += take * m.multiplier * level.price;
          remaining -= take;
        }
        if (remaining > 0 && remaining <= quantity * 1e-10) remaining = 0;
        const baseQuantity = filled * m.multiplier;
        const average = baseQuantity > 0 ? notional / baseQuantity : null;
        const best = bookSide[0]?.price ?? null;
        return {
          category,
          symbol: m.symbol,
          side,
          unit: describeMarket(m).orderBookUnit,
          requestedQuantity: quantity,
          filledQuantity: filled,
          unfilledQuantity: remaining,
          filledBaseQuantity: baseQuantity,
          quoteValue: notional,
          averagePrice: average,
          bestPrice: best,
          slippageBps:
            average !== null && best
              ? ((average - best) / best) * 10000 * (side === "buy" ? 1 : -1)
              : null,
          orderBookTime: b.time,
          tradingCostsIncluded: false,
        };
      }),
  );

  server.registerTool(
    "get_htx_status",
    {
      title: "Get HTX Spot status",
      description: "Read HTX Spot market status and server time.",
      inputSchema: {},
      annotations: readOnly,
    },
    () =>
      result(() =>
        cached("status", async () => {
          const [status, timestamp] = await Promise.all([
            spot.getMarketStatus(),
            spot.getTimestamp(),
          ]);
          if (status.code !== 200) throw new Error("HTX status unavailable");
          const serverTime = checked(timestamp).data;
          return {
            status:
              status.data.marketStatus === 1
                ? "normal"
                : status.data.marketStatus === 2
                  ? "halted"
                  : status.data.marketStatus === 3
                    ? "cancel only"
                    : "unknown",
            haltStart: iso(status.data.haltStartTime),
            haltEnd: iso(status.data.haltEndTime),
            haltReason: status.data.haltReason ?? null,
            affectedSymbols: status.data.affectedSymbols ?? null,
            serverTime: iso(serverTime),
            clockOffsetMs: serverTime - Date.now(),
          };
        }),
      ),
  );

  let privateSpot = options.accountClients?.spot;
  let privateFutures = options.accountClients?.futures;
  if (options.account) {
    privateSpot ??= new SpotClient(options.account, { timeout: 10_000 });
    privateFutures ??= new FuturesClient(options.account, { timeout: 10_000 });
  }
  if (privateSpot && privateFutures) {
    const accountSpot = privateSpot;
    const accountFutures = privateFutures;

    async function spotAccount() {
      const accounts = checked(await accountSpot.getAccounts()).data;
      const account = accounts.find(
        (row) => row.type === "spot" && row.state === "working",
      );
      if (!account) throw new UserError("No active HTX Spot account found.");
      return account;
    }

    const marginSchema = z
      .enum(["cross", "isolated"])
      .default("cross")
      .describe("Futures margin mode. Ignored for Spot.");

    function position(row: FuturesPositionInfo) {
      return {
        symbol: row.contract_code,
        direction: row.direction,
        contracts: row.volume,
        availableContracts: row.available,
        entryPrice: row.cost_open,
        lastPrice: row.last_price,
        unrealisedPnl: row.profit_unreal,
        leverage: row.lever_rate,
        marginAsset: row.margin_asset,
        marginMode: row.margin_mode,
        liquidationPrice: row.liquidation_price ?? null,
      };
    }

    server.registerTool(
      "get_htx_balances",
      {
        title: "Get HTX account balances",
        description:
          "Read Spot balances or USDT-margined futures balances. Account data is never cached.",
        inputSchema: {
          category: categorySchema,
          margin: marginSchema,
          asset: assetSchema.optional(),
          limit: limitSchema,
          offset: offsetSchema,
        },
        annotations: readOnly,
      },
      ({ category, margin, asset, limit, offset }) =>
        result(async () => {
          let balances: Record<string, unknown>[];
          if (category === "SPOT") {
            const account = await spotAccount();
            const response = checked(
              await accountSpot.getAccountBalance({ accountId: account.id }),
            );
            balances = response.data.list
              .filter(
                (row) =>
                  Number(row.balance) !== 0 || Number(row.debt ?? 0) !== 0,
              )
              .map((row) => ({
                asset: row.currency.toUpperCase(),
                type: row.type,
                balance: row.balance,
                debt: row.debt ?? null,
              }));
          } else {
            const type = checked(
              await accountFutures.getLinearSwapAccountType(),
            ).data.account_type;
            if (type === 2) {
              const rows = checked(
                await accountFutures.getLinearSwapUnifiedAssets(),
              );
              const p = paginate(
                rows.data
                  .filter(
                    (row) =>
                      !asset ||
                      String(row.margin_asset).toUpperCase() === asset,
                  )
                  .map((row) => ({
                    asset: String(row.margin_asset).toUpperCase(),
                    balance: row.margin_balance,
                    availableMargin: row.margin_available,
                  })),
                offset,
                limit,
              );
              return { category, accountType: "unified", ...p };
            }
            if (margin === "cross") {
              const rows = checked(
                await accountFutures.getLinearSwapCrossAccountInfo(),
              ).data;
              balances = rows.map((row) => ({
                asset: row.margin_asset.toUpperCase(),
                marginAccount: row.margin_account,
                balance: row.margin_balance,
                unrealisedPnl: row.profit_unreal,
                frozenMargin: row.margin_frozen,
              }));
            } else {
              const rows = checked(
                await accountFutures.getLinearSwapIsolatedAccountInfo(),
              ).data;
              balances = rows.map((row) => ({
                asset: row.margin_asset.toUpperCase(),
                symbol: row.contract_code,
                balance: row.margin_balance,
                availableMargin: row.margin_available,
                unrealisedPnl: row.profit_unreal,
                frozenMargin: row.margin_frozen,
              }));
            }
          }
          return {
            category,
            ...(category === "FUTURES" ? { margin } : {}),
            ...paginate(
              balances.filter((row) => !asset || row.asset === asset),
              offset,
              limit,
            ),
          };
        }, true),
    );

    server.registerTool(
      "get_htx_positions",
      {
        title: "Get HTX futures positions",
        description:
          "Read open HTX USDT-margined futures positions for cross or isolated margin.",
        inputSchema: {
          margin: marginSchema,
          symbol: symbolSchema.optional(),
          limit: limitSchema,
          offset: offsetSchema,
        },
        annotations: readOnly,
      },
      ({ margin, symbol, limit, offset }) =>
        result(async () => {
          const params = symbol
            ? { contract_code: (await resolve("FUTURES", symbol)).symbol }
            : {};
          const response = checked(
            margin === "cross"
              ? await accountFutures.getLinearSwapCrossPositions(params)
              : await accountFutures.getLinearSwapIsolatedPositions(params),
          );
          return {
            margin,
            ...paginate(
              (response.data ?? [])
                .filter((row) => Number(row.volume) !== 0)
                .map(position),
              offset,
              limit,
            ),
          };
        }, true),
    );

    server.registerTool(
      "get_htx_orders",
      {
        title: "Get HTX open orders",
        description:
          "Read one page of open HTX Spot or futures orders. This tool cannot change orders.",
        inputSchema: {
          ...marketSchema,
          margin: marginSchema,
          page: pageSchema,
          limit: z.number().int().min(1).max(50).default(20),
        },
        annotations: readOnly,
      },
      ({ category, symbol, margin, page, limit }) =>
        result(async () => {
          const m = symbol ? await resolve(category, symbol) : undefined;
          if (category === "SPOT") {
            const account = await spotAccount();
            const rows = checked(
              await accountSpot.getOpenOrders({
                "account-id": String(account.id),
                ...(m ? { symbol: m.symbol } : {}),
                size: 500,
              }),
            ).data;
            const start = (page - 1) * limit;
            return {
              category,
              page,
              orders: rows.slice(start, start + limit).map((row) => ({
                orderId: String(row.id),
                symbol: row.symbol,
                type: row.type,
                price: row.price ?? null,
                quantity: row.amount ?? null,
                filledQuantity: row["filled-amount"],
                state: row.state,
                createdAt: iso(row["created-at"]),
              })),
              nextPage: start + limit < rows.length ? page + 1 : null,
              requestLimitReached: rows.length >= 500,
            };
          }
          const params = {
            ...(m ? { contract_code: m.symbol } : {}),
            page_index: page,
            page_size: limit,
          };
          const response: { status?: string; data: FuturesOpenOrders } =
            checked(
              margin === "cross"
                ? await accountFutures.getLinearSwapCrossOpenOrders(params)
                : await accountFutures.getLinearSwapIsolatedOpenOrders(params),
            );
          return {
            category,
            margin,
            page,
            orders: (response.data.orders ?? []).map((row) => ({
              orderId: row.order_id_str || String(row.order_id),
              symbol: row.contract_code,
              direction: row.direction,
              offset: row.offset,
              price: row.price,
              contracts: row.volume,
              filledContracts: row.trade_volume,
              marginMode: row.margin_mode,
              createdAt: iso(row.created_at),
            })),
            nextPage:
              Number(response.data.current_page) <
              Number(response.data.total_page)
                ? page + 1
                : null,
          };
        }, true),
    );

    server.registerTool(
      "get_htx_fills",
      {
        title: "Get HTX account fills",
        description:
          "Read executed account trades over the last 1 to 48 hours for a specific market.",
        inputSchema: {
          ...marketSchema,
          margin: marginSchema,
          hours: z.number().int().min(1).max(48).default(24),
          limit: z.number().int().min(1).max(100).default(20),
          offset: offsetSchema,
        },
        annotations: readOnly,
      },
      ({ category, symbol, margin, hours, limit, offset }) =>
        result(async () => {
          const m = await resolve(category, symbol);
          const endTime = Date.now();
          const startTime = endTime - hours * 3_600_000;
          if (category === "SPOT") {
            const rows = checked(
              await accountSpot.getMatchResults({
                symbol: m.symbol,
                "start-time": startTime,
                "end-time": endTime,
                size: 500,
              }),
            ).data;
            return {
              category,
              symbol: m.symbol,
              from: iso(startTime),
              to: iso(endTime),
              ...paginate(
                rows.map((row) => ({
                  orderId: String(row["order-id"]),
                  symbol: row.symbol,
                  type: row.type,
                  price: row.price,
                  quantity: row["filled-amount"],
                  time: iso(row["created-at"]),
                })),
                offset,
                limit,
              ),
              requestLimitReached: rows.length >= 500,
            };
          }
          const params = {
            contract: m.symbol,
            trade_type: 0 as const,
            start_time: startTime,
            end_time: endTime,
          };
          const rows = checked(
            margin === "cross"
              ? await accountFutures.getLinearSwapCrossFills(params)
              : await accountFutures.getLinearSwapIsolatedFills(params),
          ).data;
          return {
            category,
            symbol: m.symbol,
            margin,
            from: iso(startTime),
            to: iso(endTime),
            ...paginate(
              (rows ?? []).map((row) => ({
                orderId: row.order_id_str || String(row.order_id),
                symbol: row.contract_code,
                direction: row.direction,
                offset: row.offset,
                price: row.trade_price,
                contracts: row.trade_volume,
                time: iso(row.create_date),
              })),
              offset,
              limit,
            ),
          };
        }, true),
    );
  }

  server.registerResource(
    "htx-market",
    new ResourceTemplate("htx://market/{category}/{symbol}", {
      list: undefined,
    }),
    {
      title: "HTX market snapshot",
      description:
        "For example htx://market/SPOT/btcusdt or htx://market/FUTURES/BTC-USDT",
      mimeType: "application/json",
    },
    async (uri, variables) => {
      try {
        const category = categorySchema.parse(variables.category);
        const symbol = symbolSchema.parse(
          typeof variables.symbol === "string"
            ? decodeURIComponent(variables.symbol)
            : variables.symbol,
        );
        const m = await resolve(category, symbol);
        return {
          contents: [
            {
              uri: uri.href,
              mimeType: "application/json",
              text: payload(await snapshot(m, 5)),
            },
          ],
        };
      } catch (error) {
        throw new Error(errorText(false, error));
      }
    },
  );

  server.registerPrompt(
    "htx_market_report",
    {
      title: "HTX market report",
      description: "Prepare a factual report on a public HTX market",
      argsSchema: {
        category: z.enum(["SPOT", "FUTURES"]),
        symbol: symbolSchema,
      },
    },
    ({ category, symbol }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text:
              "Read public HTX " +
              category +
              " data for " +
              JSON.stringify(symbol) +
              " with get_htx_snapshot, get_htx_candles and get_htx_trades. " +
              "For a perpetual contract, also use get_htx_derivatives. " +
              "Describe the spread, order book depth, recent price range and volume. " +
              "Include units and retrieval time, say when data is unavailable, and do not read account data.",
          },
        },
      ],
    }),
  );

  return server;
}

export function optionsFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): HtxMcpOptions {
  const enabled = z
    .enum(["true", "false"])
    .parse(env.HTX_MCP_ENABLE_ACCOUNT ?? "false");
  if (enabled === "false") return {};
  const apiKey = env.HTX_API_KEY?.trim();
  const apiSecret = env.HTX_API_SECRET?.trim();
  if (!apiKey || !apiSecret) {
    throw new Error(
      "Set both HTX_API_KEY and HTX_API_SECRET. Use a read-only key with minimum permissions and a strict IP whitelist.",
    );
  }
  return { account: { apiKey, apiSecret } };
}

async function preview() {
  const server = createHtxMcpServer();
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "htx-preview", version: "1.0.0" });
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  try {
    const calls: { name: string; arguments: Record<string, unknown> }[] = [
      { name: "list_htx_markets", arguments: { quote: "USDT", limit: 3 } },
      { name: "get_htx_snapshot", arguments: { symbol: "btcusdt", depth: 3 } },
      {
        name: "get_htx_candles",
        arguments: {
          category: "FUTURES",
          symbol: "ETH-USDT",
          interval: "4h",
          limit: 3,
        },
      },
      { name: "compare_htx_markets", arguments: { asset: "BTC", limit: 5 } },
      { name: "get_htx_derivatives", arguments: { limit: 3 } },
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
  if (args.length > 0) {
    throw new Error(
      "Unknown or repeated arguments. Use --preview or start without arguments.",
    );
  }
  const server = createHtxMcpServer(optionsFromEnv(process.env));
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
