import { appendFile, mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
  RestClientV5,
  type KlineIntervalV3,
  type LinearInverseInstrumentInfoV5,
  type OptionInstrumentInfoV5,
  type OrderbookLevelV5,
  type SpotInstrumentInfoV5,
  type TickerLinearInverseV5,
  type TickerOptionV5,
  type TickerSpotV5,
} from "bybit-api";

export type MarketCategory = "spot" | "linear" | "inverse" | "option";
export type Instrument =
  | SpotInstrumentInfoV5
  | LinearInverseInstrumentInfoV5
  | OptionInstrumentInfoV5;

export interface MarketRow {
  category: MarketCategory;
  symbol: string;
  base: string;
  quote: string;
  contract: string;
  lastPrice: number | null;
  change24hPercent: number | null;
  turnover24h: number | null;
  bid: number | null;
  ask: number | null;
  spreadBps: number | null;
  tickSize: string;
  minimumQuantity: string;
  expiry: string | null;
  fundingPercent: number | null;
  openInterest: number | null;
}

export interface MarketQuery {
  category: MarketCategory;
  base?: string;
  quote?: string;
  search?: string;
  sort?: "turnover" | "change" | "spread" | "symbol" | "openInterest";
  limit?: number;
}

export interface Candle {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  turnover: number;
}

const intervals: Partial<Record<KlineIntervalV3, number>> = {
  "1": 60_000,
  "3": 180_000,
  "5": 300_000,
  "15": 900_000,
  "30": 1_800_000,
  "60": 3_600_000,
  "120": 7_200_000,
  "240": 14_400_000,
  "360": 21_600_000,
  "720": 43_200_000,
  D: 86_400_000,
};

function num(value: string | number | undefined | null): number | null {
  if (value === undefined || value === null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function percent(value: string | undefined): number | null {
  const n = num(value);
  return n === null ? null : n * 100;
}

function integer(
  value: string | undefined,
  fallback: number,
  min: number,
  max: number,
  name: string,
): number {
  const n = value === undefined ? fallback : Number(value);
  if (
    (value !== undefined && !/^\d+$/.test(value)) ||
    !Number.isSafeInteger(n) ||
    n < min ||
    n > max
  ) {
    throw new Error(
      name + " must be an integer from " + min + " to " + max + ".",
    );
  }
  return n;
}

export function categoryValue(value: string | undefined): MarketCategory {
  const category = value ?? "spot";
  if (
    category !== "spot" &&
    category !== "linear" &&
    category !== "inverse" &&
    category !== "option"
  ) {
    throw new Error("--category must be spot, linear, inverse or option.");
  }
  return category;
}

function derivative(category: MarketCategory): "linear" | "inverse" {
  if (category !== "linear" && category !== "inverse") {
    throw new Error("This command requires category linear or inverse.");
  }
  return category;
}

function timestamp(value: string): number {
  const n = /^\d+$/.test(value)
    ? Number(value)
    : /^\d{4}-\d{2}-\d{2}(T.*)?$/.test(value)
      ? Date.parse(value)
      : NaN;
  if (!Number.isFinite(n) || n < 0) {
    throw new Error("Use a UTC date such as 2026-12-01.");
  }
  return n;
}

function requiredSymbol(symbol: string | undefined): string {
  if (!symbol || !/^[A-Z0-9._-]{1,80}$/i.test(symbol)) {
    throw new Error("Set a valid --symbol, for example BTCUSDT.");
  }
  return symbol;
}

function expiry(instrument: Instrument): string | null {
  if (!("deliveryTime" in instrument)) return null;
  const n = num(instrument.deliveryTime);
  return n ? new Date(n).toISOString() : null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function depth(levels: OrderbookLevelV5[]) {
  let quantity = 0;
  return levels.map(([p, q]) => {
    const price = Number(p);
    const size = Number(q);
    quantity += size;
    return { price, size, cumulativeQuantity: quantity };
  });
}

export class BybitMarketData {
  readonly client: RestClientV5;
  private cache = new Map<
    string,
    { expires: number; value: Promise<unknown> }
  >();
  private cacheMs: number;

  constructor(options: { testnet?: boolean; cacheMs?: number } = {}) {
    this.client = new RestClientV5({
      throwExceptions: true,
      testnet: options.testnet ?? false,
    });
    this.cacheMs = options.cacheMs ?? 10_000;
  }

  private cached<T>(key: string, load: () => Promise<T>): Promise<T> {
    const existing = this.cache.get(key);
    if (existing && existing.expires > Date.now()) {
      return existing.value as Promise<T>;
    }
    for (const [k, entry] of this.cache) {
      if (entry.expires <= Date.now()) this.cache.delete(k);
    }
    const value: Promise<T> = load().catch((error: unknown) => {
      if (this.cache.get(key)?.value === value) this.cache.delete(key);
      throw error;
    });
    this.cache.set(key, { expires: Date.now() + this.cacheMs, value });
    return value;
  }

  instruments(category: MarketCategory, base?: string): Promise<Instrument[]> {
    return this.cached(
      "instruments:" + category + ":" + (base ?? ""),
      async () => {
        if (category === "spot") {
          const spot = await this.client.getInstrumentsInfo({ category });
          return spot.result.list.filter(
            (item) => !base || item.baseCoin === base,
          );
        }
        const result: Instrument[] = [];
        const seen = new Set<string>();
        let cursor: string | undefined;
        do {
          const response = await this.client.getInstrumentsInfo({
            category,
            limit: 1000,
            ...(base ? { baseCoin: base } : {}),
            ...(category === "option" && !base ? { baseCoin: "BTC" } : {}),
            ...(cursor ? { cursor } : {}),
          });
          result.push(...response.result.list);
          cursor = response.result.nextPageCursor || undefined;
          if (cursor) {
            if (seen.has(cursor)) {
              throw new Error("Bybit repeated an instruments cursor.");
            }
            seen.add(cursor);
          }
        } while (cursor);
        return result;
      },
    );
  }

  private async tickers(
    category: MarketCategory,
    base?: string,
  ): Promise<(TickerSpotV5 | TickerLinearInverseV5 | TickerOptionV5)[]> {
    if (category === "spot") {
      return (await this.client.getTickers({ category })).result.list;
    }
    if (category === "option") {
      return (
        await this.client.getTickers({ category, baseCoin: base ?? "BTC" })
      ).result.list;
    }
    return (await this.client.getTickers({ category })).result.list;
  }

  async markets(query: MarketQuery) {
    const { category } = query;
    const base = query.base?.toUpperCase();
    const filterBase = category === "option" ? base ?? "BTC" : undefined;
    const all = await this.cached(
      "markets:" + category + ":" + (filterBase ?? ""),
      async () => {
        const [instruments, tickers] = await Promise.all([
          this.instruments(category, filterBase),
          this.tickers(category, filterBase),
        ]);
        const bySymbol = new Map(
          tickers.map((ticker) => [ticker.symbol, ticker]),
        );
        return instruments
          .filter((instrument) => instrument.status === "Trading")
          .map((instrument): MarketRow => {
            const ticker = bySymbol.get(instrument.symbol);
            const bid = num(ticker?.bid1Price);
            const ask = num(ticker?.ask1Price);
            const mid =
              bid !== null && ask !== null && bid > 0 && ask >= bid
                ? (bid + ask) / 2
                : null;
            return {
              category,
              symbol: instrument.symbol,
              base: instrument.baseCoin,
              quote: instrument.quoteCoin,
              contract:
                "optionsType" in instrument
                  ? "Option"
                  : "contractType" in instrument
                    ? String(instrument.contractType)
                    : "Spot",
              lastPrice: num(ticker?.lastPrice),
              change24hPercent:
                ticker && "price24hPcnt" in ticker
                  ? percent(ticker.price24hPcnt)
                  : null,
              turnover24h: num(ticker?.turnover24h),
              bid,
              ask,
              spreadBps:
                mid !== null && bid !== null && ask !== null
                  ? ((ask - bid) / mid) * 10_000
                  : null,
              tickSize: instrument.priceFilter.tickSize,
              minimumQuantity: instrument.lotSizeFilter.minOrderQty,
              expiry: expiry(instrument),
              fundingPercent:
                ticker && "fundingRate" in ticker
                  ? percent(ticker.fundingRate)
                  : null,
              openInterest:
                ticker && "openInterest" in ticker
                  ? num(ticker.openInterest)
                  : null,
            };
          });
      },
    );
    const quote = query.quote?.toUpperCase();
    const search = query.search?.toUpperCase();
    const selected = all.filter(
      (row) =>
        (!base || row.base === base) &&
        (!quote || row.quote === quote) &&
        (!search || row.symbol.toUpperCase().includes(search)),
    );
    const sort = query.sort ?? "turnover";
    selected.sort((a, b) => {
      if (sort === "symbol") return a.symbol.localeCompare(b.symbol);
      if (sort === "spread") {
        return (
          (a.spreadBps ?? Infinity) - (b.spreadBps ?? Infinity) ||
          a.symbol.localeCompare(b.symbol)
        );
      }
      const value = (r: MarketRow) =>
        sort === "change"
          ? r.change24hPercent
          : sort === "openInterest"
            ? r.openInterest
            : r.turnover24h;
      const x = value(a);
      const y = value(b);
      if (x === y) return a.symbol.localeCompare(b.symbol);
      if (x === null) return 1;
      if (y === null) return -1;
      return y - x;
    });
    return {
      retrievedAt: new Date().toISOString(),
      total: selected.length,
      markets: selected.slice(0, query.limit ?? 20),
    };
  }

  async book(category: MarketCategory, symbol: string, limit = 25) {
    requiredSymbol(symbol);
    const book = (await this.client.getOrderbook({ category, symbol, limit }))
      .result;
    const bid = num(book.b[0]?.[0]);
    const ask = num(book.a[0]?.[0]);
    const mid = bid !== null && ask !== null ? (bid + ask) / 2 : null;
    const bids = depth(book.b);
    const asks = depth(book.a);
    const bidQuantity = bids.reduce((sum, l) => sum + l.size, 0);
    const askQuantity = asks.reduce((sum, l) => sum + l.size, 0);
    return {
      category,
      symbol,
      time: new Date(book.ts).toISOString(),
      updateId: book.u,
      mid,
      spreadBps:
        mid && bid !== null && ask !== null
          ? ((ask - bid) / mid) * 10_000
          : null,
      imbalance:
        bidQuantity + askQuantity > 0
          ? (bidQuantity - askQuantity) / (bidQuantity + askQuantity)
          : null,
      bids,
      asks,
    };
  }

  async candles(
    category: MarketCategory,
    symbol: string,
    interval: KlineIntervalV3,
    options: {
      start?: number;
      end?: number;
      limit?: number;
      closedOnly?: boolean;
    } = {},
  ) {
    requiredSymbol(symbol);
    if (category === "option") {
      throw new Error(
        "Candles are available for spot, linear and inverse markets.",
      );
    }
    const duration = intervals[interval];
    if (options.closedOnly && duration === undefined) {
      throw new Error("--closed-only supports fixed-duration intervals.");
    }
    const limit = options.limit ?? 200;
    const now = Date.now();
    const end = options.end ?? now;
    const start = options.start;
    if (start !== undefined && start > end) {
      throw new Error("--start must not be after --end.");
    }
    const collected = new Map<number, Candle>();
    let cursorEnd = end;
    let pages = 0;
    let exhausted = false;
    while (collected.size < limit && pages < 100) {
      const response = await this.client.getKline({
        category,
        symbol,
        interval,
        end: cursorEnd,
        ...(start !== undefined ? { start } : {}),
        limit: Math.min(
          1000,
          limit - collected.size + (options.closedOnly ? 1 : 0),
        ),
      });
      pages++;
      const list = response.result.list;
      if (!list.length) {
        exhausted = true;
        break;
      }
      let earliest = Infinity;
      for (const [time, open, high, low, close, volume, turnover] of list) {
        const t = Number(time);
        earliest = Math.min(earliest, t);
        if (t > end || (start !== undefined && t < start)) continue;
        if (
          options.closedOnly &&
          duration !== undefined &&
          t + duration > now
        ) {
          continue;
        }
        collected.set(t, {
          time: new Date(t).toISOString(),
          open: Number(open),
          high: Number(high),
          low: Number(low),
          close: Number(close),
          volume: Number(volume),
          turnover: Number(turnover),
        });
      }
      if (!Number.isFinite(earliest) || earliest > cursorEnd) {
        throw new Error("Bybit candle pagination did not move backwards.");
      }
      cursorEnd = earliest - 1;
      if (start !== undefined && cursorEnd < start) {
        exhausted = true;
        break;
      }
      if (collected.size < limit) await delay(100);
    }
    const times = [...collected.keys()]
      .sort((a, b) => b - a)
      .slice(0, limit)
      .reverse();
    const candles = times.flatMap((t) => {
      const candle = collected.get(t);
      return candle ? [candle] : [];
    });
    const gaps: { after: string; before: string; missing: number }[] = [];
    if (duration !== undefined) {
      for (let i = 1; i < times.length; i++) {
        const difference = times[i] - times[i - 1];
        if (difference > duration) {
          gaps.push({
            after: new Date(times[i - 1]).toISOString(),
            before: new Date(times[i]).toISOString(),
            missing: Math.round(difference / duration) - 1,
          });
        }
      }
    }
    return {
      category,
      symbol,
      interval,
      count: candles.length,
      reachedAvailableBoundary: exhausted,
      gaps,
      candles,
    };
  }

  async trades(category: MarketCategory, symbol: string, limit = 50) {
    requiredSymbol(symbol);
    const response = await this.client.getPublicTradingHistory({
      category,
      symbol,
      limit,
    });
    const trades = response.result.list
      .map((t) => ({
        id: t.execId,
        time: new Date(Number(t.time)).toISOString(),
        side: t.side,
        price: Number(t.price),
        size: Number(t.size),
        blockTrade: t.isBlockTrade,
      }))
      .sort((a, b) => a.time.localeCompare(b.time));
    let buy = 0;
    let sell = 0;
    let weighted = 0;
    for (const trade of trades) {
      if (trade.side === "Buy") buy += trade.size;
      else sell += trade.size;
      weighted += trade.price * trade.size;
    }
    return {
      category,
      symbol,
      buyQuantity: buy,
      sellQuantity: sell,
      vwap: buy + sell > 0 ? weighted / (buy + sell) : null,
      trades,
    };
  }

  async instrument(category: MarketCategory, symbol: string) {
    requiredSymbol(symbol);
    const response = await this.client.getInstrumentsInfo({
      category,
      symbol,
    });
    const list: Instrument[] = response.result.list;
    const found = list.find((i) => i.symbol === symbol);
    if (!found) throw new Error("Unknown " + category + " symbol: " + symbol);
    return found;
  }

  async derivatives(category: MarketCategory, symbol: string, limit = 24) {
    const c = derivative(category);
    const instrument = await this.instrument(c, symbol);
    const contractType =
      "contractType" in instrument ? String(instrument.contractType) : "";
    const [ticker, interest, ratios] = await Promise.all([
      this.client.getTickers({ category: c, symbol }),
      this.client.getOpenInterest({
        category: c,
        symbol,
        intervalTime: "1h",
        limit: Math.min(limit, 200),
      }),
      this.client.getLongShortRatio({
        category: c,
        symbol,
        period: "1h",
        limit: Math.min(limit, 500),
      }),
    ]);
    const funding = contractType.toLowerCase().includes("perpetual")
      ? (
          await this.client.getFundingRateHistory({
            category: c,
            symbol,
            limit: Math.min(limit, 200),
          })
        ).result.list
      : [];
    const current = ticker.result.list[0];
    const openInterest = interest.result.list
      .map((i) => ({
        time: new Date(Number(i.timestamp)).toISOString(),
        openInterest: Number(i.openInterest),
      }))
      .sort((a, b) => a.time.localeCompare(b.time));
    const first = openInterest[0]?.openInterest;
    const last = openInterest[openInterest.length - 1]?.openInterest;
    const nextFunding = num(current?.nextFundingTime);
    return {
      category: c,
      symbol,
      contractType,
      markPrice: num(current?.markPrice),
      indexPrice: num(current?.indexPrice),
      currentFundingPercent: percent(current?.fundingRate),
      nextFundingTime: nextFunding ? new Date(nextFunding).toISOString() : null,
      openInterestChangePercent:
        first && last !== undefined ? ((last - first) / first) * 100 : null,
      funding: funding
        .map((f) => ({
          time: new Date(Number(f.fundingRateTimestamp)).toISOString(),
          fundingPercent: Number(f.fundingRate) * 100,
        }))
        .sort((a, b) => a.time.localeCompare(b.time)),
      openInterest,
      longShortRatio: ratios.result.list
        .map((r) => ({
          time: new Date(Number(r.timestamp)).toISOString(),
          buyRatio: Number(r.buyRatio),
          sellRatio: Number(r.sellRatio),
        }))
        .sort((a, b) => a.time.localeCompare(b.time)),
    };
  }

  async options(base = "BTC", selectedExpiry?: string) {
    const coin = base.toUpperCase();
    const [instruments, response] = await Promise.all([
      this.instruments("option", coin),
      this.client.getTickers({ category: "option", baseCoin: coin }),
    ]);
    const tickers = new Map(response.result.list.map((t) => [t.symbol, t]));
    const active = instruments.filter(
      (i): i is OptionInstrumentInfoV5 =>
        "optionsType" in i && i.status === "Trading",
    );
    const expiries = [...new Set(active.map((i) => expiry(i)))]
      .filter((e): e is string => e !== null)
      .sort();
    const chosen = selectedExpiry
      ? expiries.filter((e) => e.slice(0, 10) === selectedExpiry)
      : expiries.slice(0, 1);
    if (!chosen.length) {
      throw new Error("No options found for this underlying and expiry.");
    }
    const options = active
      .filter((i) => {
        const e = expiry(i);
        return e !== null && chosen.includes(e);
      })
      .map((i) => {
        const t = tickers.get(i.symbol);
        return {
          symbol: i.symbol,
          expiry: expiry(i),
          strike: num(i.symbol.split("-")[2]),
          type: String(i.optionsType),
          bid: num(t?.bid1Price),
          ask: num(t?.ask1Price),
          markPrice: num(t?.markPrice),
          markIv: num(t?.markIv),
          delta: num(t?.delta),
          gamma: num(t?.gamma),
          theta: num(t?.theta),
          vega: num(t?.vega),
          openInterest: num(t?.openInterest),
        };
      })
      .sort(
        (a, b) =>
          (a.strike ?? 0) - (b.strike ?? 0) || a.type.localeCompare(b.type),
      );
    return {
      base: coin,
      underlyingPrice: num(response.result.list[0]?.underlyingPrice),
      availableExpiries: expiries,
      options,
    };
  }

  async compare(base = "BTC", quote = "USDT") {
    const symbol = base.toUpperCase() + quote.toUpperCase();
    const categories: ("spot" | "linear" | "inverse")[] = [
      "spot",
      "linear",
      "inverse",
    ];
    const results = await Promise.all(
      categories.map(async (category) => {
        const name =
          category === "inverse" ? base.toUpperCase() + "USD" : symbol;
        try {
          const book = await this.book(category, name, 1);
          return {
            category,
            symbol: name,
            bid: book.bids[0]?.price ?? null,
            ask: book.asks[0]?.price ?? null,
            mid: book.mid,
            spreadBps: book.spreadBps,
            error: null,
          };
        } catch (error) {
          return {
            category,
            symbol: name,
            bid: null,
            ask: null,
            mid: null,
            spreadBps: null,
            error: errorMessage(error),
          };
        }
      }),
    );
    const spot = results[0].mid;
    return {
      retrievedAt: new Date().toISOString(),
      markets: results.map((r) => ({
        ...r,
        differenceFromSpotBps:
          spot && r.mid !== null ? ((r.mid - spot) / spot) * 100 : null,
      })),
    };
  }

  async snapshot(category: MarketCategory, symbol: string) {
    const instrument = await this.instrument(category, symbol);
    const [book, trades, candles] = await Promise.all([
      this.book(category, symbol, 10),
      this.trades(category, symbol, 50),
      category === "option"
        ? Promise.resolve(null)
        : this.candles(category, symbol, "60", { limit: 24 }),
    ]);
    return {
      retrievedAt: new Date().toISOString(),
      instrument: {
        category,
        symbol: instrument.symbol,
        status: instrument.status,
        base: instrument.baseCoin,
        quote: instrument.quoteCoin,
        priceFilter: instrument.priceFilter,
        quantityFilter: instrument.lotSizeFilter,
        expiry: expiry(instrument),
      },
      book,
      trades,
      candles,
    };
  }
}

type CsvValue = string | number | boolean | null;

export function csv(rows: object[]): string {
  if (!rows.length) return "";
  const records = rows.map((row) => Object.entries(row));
  const keys = [
    ...new Set(records.flatMap((entries) => entries.map(([key]) => key))),
  ];
  const cell = (value: CsvValue | undefined) => {
    if (value === null || value === undefined) return "";
    let text = String(value);
    if (typeof value === "string" && /^[=+\-@]/.test(text)) {
      text = "'" + text;
    }
    return '"' + text.replace(/"/g, '""') + '"';
  };
  return (
    [
      keys.map(cell).join(","),
      ...records.map((entries) => {
        const map = new Map(entries);
        return keys.map((key) => cell(map.get(key))).join(",");
      }),
    ].join("\n") + "\n"
  );
}

function queryFrom(params: URLSearchParams): MarketQuery {
  const sort = params.get("sort") ?? "turnover";
  if (
    sort !== "turnover" &&
    sort !== "change" &&
    sort !== "spread" &&
    sort !== "symbol" &&
    sort !== "openInterest"
  ) {
    throw new Error("Invalid --sort value.");
  }
  return {
    category: categoryValue(params.get("category") ?? undefined),
    base: params.get("base") || undefined,
    quote: params.get("quote") || undefined,
    search: params.get("search") || undefined,
    sort,
    limit: integer(params.get("limit") ?? undefined, 20, 1, 5000, "--limit"),
  };
}

function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function dashboard(
  data: Awaited<ReturnType<BybitMarketData["markets"]>>,
  query: MarketQuery,
): string {
  const format = (value: number | null) =>
    value === null
      ? "n/a"
      : value.toLocaleString("en-GB", { maximumFractionDigits: 6 });
  const categories = ["spot", "linear", "inverse", "option"]
    .map(
      (c) =>
        '<option value="' +
        c +
        '"' +
        (c === query.category ? " selected" : "") +
        ">" +
        c +
        "</option>",
    )
    .join("");
  const sorts = ["turnover", "change", "spread", "openInterest", "symbol"]
    .map(
      (s) =>
        '<option value="' +
        s +
        '"' +
        (s === query.sort ? " selected" : "") +
        ">" +
        s +
        "</option>",
    )
    .join("");
  const rows = data.markets
    .map((m) => {
      const link =
        "/market?" +
        new URLSearchParams({ category: m.category, symbol: m.symbol });
      return (
        '<tr><td><a href="' +
        escapeHtml(link) +
        '">' +
        escapeHtml(m.symbol) +
        "</a></td>" +
        [
          m.lastPrice,
          m.change24hPercent,
          m.spreadBps,
          m.turnover24h,
          m.fundingPercent,
        ]
          .map((v) => "<td>" + format(v) + "</td>")
          .join("") +
        "</tr>"
      );
    })
    .join("");
  const input = (name: string, value: string | undefined) =>
    '<input name="' +
    name +
    '" placeholder="' +
    name +
    '" aria-label="' +
    name +
    '" value="' +
    escapeHtml(value) +
    '">';
  return page(
    '<form><select name="category" aria-label="Category">' +
      categories +
      "</select>" +
      input("base", query.base) +
      input("quote", query.quote) +
      input("search", query.search) +
      '<select name="sort" aria-label="Sort">' +
      sorts +
      '</select><input type="hidden" name="limit" value="50">' +
      "<button>Update</button></form><p>Showing " +
      data.markets.length +
      " of " +
      data.total +
      " markets. Reload to refresh.</p><table><thead><tr><th>Symbol</th>" +
      "<th>Price</th><th>24h %</th><th>Spread (bps)</th><th>Turnover</th>" +
      "<th>Funding %</th></tr></thead><tbody>" +
      rows +
      "</tbody></table>",
  );
}

function page(content: string): string {
  return (
    '<!doctype html><html lang="en-GB"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    "<title>Bybit market data</title><style>" +
    "body{font-family:system-ui,sans-serif;margin:2rem;color:#222}" +
    "form{display:flex;gap:.5rem;flex-wrap:wrap;margin-bottom:1rem}" +
    "table{border-collapse:collapse;width:100%;font-size:.9rem}" +
    "th,td{border-bottom:1px solid #ddd;padding:.45rem;text-align:right}" +
    "th:first-child,td:first-child{text-align:left}" +
    "pre{white-space:pre-wrap;overflow-wrap:anywhere}" +
    "</style></head><body><h1>Bybit market data</h1>" +
    content +
    "</body></html>"
  );
}

export function createBybitMarketServer(reader: BybitMarketData) {
  return createServer(async (request, response) => {
    const send = (status: number, body: unknown) => {
      response.writeHead(status, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      });
      response.end(JSON.stringify(body));
    };
    const html = (content: string) => {
      response.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
      });
      response.end(content);
    };
    if (request.method !== "GET") {
      send(405, { error: "Use GET." });
      return;
    }
    const url = new URL(request.url ?? "/", "http://localhost");
    const p = url.searchParams;
    try {
      const category = () => categoryValue(p.get("category") ?? undefined);
      const symbol = () => requiredSymbol(p.get("symbol") ?? undefined);
      switch (url.pathname) {
        case "/": {
          if (!p.has("limit")) p.set("limit", "50");
          const query = queryFrom(p);
          html(dashboard(await reader.markets(query), query));
          break;
        }
        case "/market":
          html(
            page(
              '<p><a href="/">All markets</a></p><pre>' +
                escapeHtml(
                  JSON.stringify(
                    await reader.snapshot(category(), symbol()),
                    null,
                    2,
                  ),
                ) +
                "</pre>",
            ),
          );
          break;
        case "/api/markets":
          send(200, await reader.markets(queryFrom(p)));
          break;
        case "/api/snapshot":
          send(200, await reader.snapshot(category(), symbol()));
          break;
        case "/api/book":
          send(
            200,
            await reader.book(
              category(),
              symbol(),
              integer(p.get("limit") ?? undefined, 25, 1, 200, "limit"),
            ),
          );
          break;
        case "/api/options":
          send(
            200,
            await reader.options(
              p.get("base") ?? "BTC",
              p.get("expiry") ?? undefined,
            ),
          );
          break;
        case "/api/derivatives":
          send(200, await reader.derivatives(category(), symbol()));
          break;
        default:
          send(404, { error: "Not found." });
      }
    } catch (error) {
      send(400, { error: errorMessage(error) });
    }
  });
}

function candleInterval(value: string | undefined): KlineIntervalV3 {
  for (const key of [...Object.keys(intervals), "W", "M"]) {
    if (key === (value ?? "60")) return key as KlineIntervalV3;
  }
  throw new Error("Unsupported candle interval.");
}

async function main() {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    strict: true,
    options: {
      category: { type: "string" },
      symbol: { type: "string" },
      base: { type: "string" },
      quote: { type: "string" },
      search: { type: "string" },
      sort: { type: "string" },
      limit: { type: "string" },
      interval: { type: "string" },
      start: { type: "string" },
      end: { type: "string" },
      expiry: { type: "string" },
      format: { type: "string" },
      file: { type: "string" },
      count: { type: "string" },
      seconds: { type: "string" },
      port: { type: "string" },
      testnet: { type: "boolean" },
      "closed-only": { type: "boolean" },
      help: { type: "boolean" },
    },
  });
  const command = positionals[0];
  if (!command || v.help) {
    console.log(
      "Usage: bybit-market-data-api.mts markets|snapshot|book|candles|trades|derivatives|options|compare|record|serve [options]",
    );
    return;
  }
  if (positionals.length > 1) {
    throw new Error("Unexpected positional argument.");
  }
  const reader = new BybitMarketData({ testnet: v.testnet ?? false });
  const category = categoryValue(v.category);
  const format = v.format ?? "json";
  if (format !== "json" && format !== "csv") {
    throw new Error("--format must be json or csv.");
  }
  let result: unknown;
  let rows: object[] | undefined;

  switch (command) {
    case "markets": {
      const p = new URLSearchParams();
      for (const key of [
        "category",
        "base",
        "quote",
        "search",
        "sort",
        "limit",
      ] as const) {
        const value = v[key];
        if (value !== undefined) p.set(key, value);
      }
      const data = await reader.markets(queryFrom(p));
      result = data;
      rows = data.markets;
      break;
    }
    case "snapshot":
      result = await reader.snapshot(category, requiredSymbol(v.symbol));
      break;
    case "book": {
      const data = await reader.book(
        category,
        requiredSymbol(v.symbol),
        integer(v.limit, 25, 1, 200, "--limit"),
      );
      result = data;
      rows = [
        ...data.bids.map((l) => ({ side: "bid", ...l })),
        ...data.asks.map((l) => ({ side: "ask", ...l })),
      ];
      break;
    }
    case "candles": {
      const data = await reader.candles(
        category,
        requiredSymbol(v.symbol),
        candleInterval(v.interval),
        {
          start: v.start === undefined ? undefined : timestamp(v.start),
          end: v.end === undefined ? undefined : timestamp(v.end),
          limit: integer(
            v.limit,
            v.start === undefined ? 200 : 10_000,
            1,
            50_000,
            "--limit",
          ),
          closedOnly: v["closed-only"] ?? false,
        },
      );
      result = data;
      rows = data.candles;
      if (format === "csv" && data.gaps.length) {
        console.error("Detected candle gaps:", JSON.stringify(data.gaps));
      }
      break;
    }
    case "trades": {
      const maximum =
        category === "spot" ? 60 : category === "linear" ? 1000 : 100;
      const data = await reader.trades(
        category,
        requiredSymbol(v.symbol),
        integer(v.limit, 50, 1, maximum, "--limit"),
      );
      result = data;
      rows = data.trades;
      break;
    }
    case "derivatives":
      result = await reader.derivatives(
        v.category === undefined ? "linear" : category,
        requiredSymbol(v.symbol),
        integer(v.limit, 24, 1, 200, "--limit"),
      );
      break;
    case "options": {
      const data = await reader.options(v.base ?? "BTC", v.expiry);
      result = data;
      rows = data.options;
      break;
    }
    case "compare": {
      const data = await reader.compare(v.base ?? "BTC", v.quote ?? "USDT");
      result = data;
      rows = data.markets;
      break;
    }
    case "record": {
      const symbol = requiredSymbol(v.symbol);
      const count = integer(v.count, 10, 1, 10000, "--count");
      const seconds = integer(v.seconds, 10, 1, 3600, "--seconds");
      if (!v.file) throw new Error("Set --file to a JSON Lines output file.");
      await mkdir(path.dirname(path.resolve(v.file)), { recursive: true });
      for (let i = 0; i < count; i++) {
        const book = await reader.book(category, symbol, 25);
        await appendFile(v.file, JSON.stringify(book) + "\n");
        console.error("Recorded " + (i + 1) + " of " + count);
        if (i + 1 < count) await delay(seconds * 1000);
      }
      return;
    }
    case "serve": {
      const port = integer(v.port, 8787, 0, 65535, "--port");
      const server = createBybitMarketServer(reader);
      server.listen(port, "127.0.0.1", () => {
        const address = server.address();
        if (address && typeof address === "object") {
          console.log(
            "Bybit market data dashboard: http://127.0.0.1:" + address.port,
          );
        }
      });
      const stop = () => server.close();
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
      return;
    }
    default:
      throw new Error("Unknown command: " + command);
  }
  if (format === "csv") {
    if (!rows) {
      throw new Error(
        "CSV is available for markets, book, candles, trades, options and compare.",
      );
    }
    process.stdout.write(csv(rows));
  } else {
    console.log(JSON.stringify(result, null, 2));
  }
}

const entry = process.argv[1] ? path.basename(process.argv[1]) : "";
if (/^bybit-market-data-api\.(ts|mts|js|mjs)$/.test(entry)) {
  main().catch((error: unknown) => {
    console.error(errorMessage(error));
    process.exitCode = 1;
  });
}
