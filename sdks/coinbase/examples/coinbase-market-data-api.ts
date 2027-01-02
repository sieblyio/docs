import { appendFile, mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
  CBAdvancedTradeClient,
  WebsocketClient,
  WS_KEY_MAP,
  type GetAdvTradePublicProductCandlesRequest,
} from "coinbase-api";

type Product = Awaited<ReturnType<CBAdvancedTradeClient["getPublicProduct"]>>;
type Category = "SPOT" | "FUTURE";

const intervals: Record<
  string,
  {
    name: GetAdvTradePublicProductCandlesRequest["granularity"];
    minutes: number;
  }
> = {
  "1m": { name: "ONE_MINUTE", minutes: 1 },
  "5m": { name: "FIVE_MINUTE", minutes: 5 },
  "15m": { name: "FIFTEEN_MINUTE", minutes: 15 },
  "30m": { name: "THIRTY_MINUTE", minutes: 30 },
  "1h": { name: "ONE_HOUR", minutes: 60 },
  "2h": { name: "TWO_HOUR", minutes: 120 },
  "4h": { name: "FOUR_HOUR", minutes: 240 },
  "6h": { name: "SIX_HOUR", minutes: 360 },
  "1d": { name: "ONE_DAY", minutes: 1440 },
};

interface Candle {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  closed: boolean;
}

function categoryOf(value: string): Category {
  if (value === "spot") return "SPOT";
  if (value === "futures") return "FUTURE";
  throw new Error("Type must be spot or futures.");
}

function symbolOf(category: Category, input?: string): string {
  if (!input) {
    if (category === "FUTURE")
      throw new Error(
        "Find a Futures product with markets --type futures, then pass --symbol.",
      );
    return "BTC-USD";
  }
  const value = input.trim().toUpperCase().replaceAll("/", "-");
  if (!/^[A-Z0-9]+(?:-[A-Z0-9]+)+$/.test(value))
    throw new Error("Use a Coinbase product ID such as BTC-USD or BTC/USD.");
  return value;
}

function checked(
  value: string,
  name: string,
  min: number,
  max: number,
  whole = true,
): number {
  const n = value.trim() ? Number(value) : NaN;
  if (
    !Number.isFinite(n) ||
    n < min ||
    n > max ||
    (whole && !Number.isInteger(n))
  )
    throw new Error(
      name +
        " must be " +
        (whole ? "an integer" : "a number") +
        " from " +
        min +
        " to " +
        max +
        ".",
    );
  return n;
}

function num(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function timestamp(value: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) && !/(Z|[+-]\d{2}:\d{2})$/.test(value))
    throw new Error(
      "Use a date such as 2026-12-01 or a timestamp ending in Z.",
    );
  const n = Date.parse(value);
  if (!Number.isFinite(n)) throw new Error("Invalid date: " + value);
  return n;
}

function spread(bid: number | null, ask: number | null): number | null {
  if (bid === null || ask === null || bid <= 0 || ask <= 0) return null;
  return ((ask - bid) / ((ask + bid) / 2)) * 10000;
}

function percent(from: number, to: number): number | null {
  return from > 0 ? ((to - from) / from) * 100 : null;
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof error.message === "string"
  )
    return error.message;
  return String(error);
}

async function retry<T>(operation: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await operation();
    } catch (error) {
      if (
        attempt >= 2 ||
        !/429|502|503|504|ECONNRESET|ETIMEDOUT|EAI_AGAIN|timeout/i.test(
          errorText(error),
        )
      )
        throw error;
      await sleep(500 * 2 ** attempt);
    }
  }
}

function describeProduct(p: Product) {
  const f = p.future_product_details;
  const details: unknown = f;
  const extra = typeof details === "object" && details !== null ? details : {};
  const fundingValue = (
    key: "open_interest" | "funding_rate" | "funding_time",
  ) => {
    if (!(key in extra)) return null;
    const value = Object.entries(extra).find(([name]) => name === key)?.[1];
    return typeof value === "string" && value !== "" ? value : null;
  };
  return {
    category: p.product_type,
    symbol: p.product_id,
    name: p.display_name,
    base: p.base_currency_id || f?.contract_root_unit || "",
    quote: p.quote_currency_id,
    lastPrice: num(p.price),
    changePercent: num(p.price_percentage_change_24h),
    volume24h: num(p.volume_24h),
    turnover: num(p.approximate_quote_24h_volume),
    volumeChangePercent: num(p.volume_percentage_change_24h),
    active:
      !p.is_disabled &&
      !p.trading_disabled &&
      !p.cancel_only &&
      !p.view_only &&
      (!p.status || p.status === "online"),
    baseIncrement: p.base_increment,
    priceIncrement: p.price_increment || p.quote_increment,
    minimumSize: p.base_min_size,
    maximumSize: p.base_max_size,
    contractSize: num(f?.contract_size),
    contractExpiry: f?.contract_expiry || null,
    openInterest: num(
      fundingValue("open_interest") ?? f?.perpetual_details?.open_interest,
    ),
    fundingRate: num(
      fundingValue("funding_rate") ?? f?.perpetual_details?.funding_rate,
    ),
    fundingTime:
      fundingValue("funding_time") ??
      (f?.perpetual_details?.funding_time || null),
  };
}

type Market = ReturnType<typeof describeProduct>;

export class CoinbaseMarketData {
  private readonly client = new CBAdvancedTradeClient();
  private readonly catalogue = new Map<
    Category,
    { expires: number; value: Promise<Market[]> }
  >();

  products(category: Category): Promise<Market[]> {
    const cached = this.catalogue.get(category);
    if (cached && cached.expires > Date.now()) return cached.value;
    const value = retry(() =>
      this.client.getPublicProducts({
        product_type: category,
        get_all_products: true,
      }),
    ).then((r) =>
      r.products
        .filter((p) => p.product_type === category)
        .map(describeProduct),
    );
    this.catalogue.set(category, { expires: Date.now() + 10000, value });
    value.catch(() => {
      if (this.catalogue.get(category)?.value === value)
        this.catalogue.delete(category);
    });
    return value;
  }

  async markets(q: URLSearchParams) {
    const category = categoryOf(q.get("type") ?? "spot");
    const quote = (
      q.get("quote") || (category === "SPOT" ? "USD" : "ALL")
    ).toUpperCase();
    const search = q.get("search")?.toUpperCase();
    const limit = checked(q.get("limit") ?? "20", "limit", 1, 2000);
    const minimum = checked(
      q.get("min-turnover") ?? "0",
      "min-turnover",
      0,
      Number.MAX_SAFE_INTEGER,
      false,
    );
    const sort = q.get("sort") ?? "turnover";
    const columns = {
      turnover: "turnover",
      change: "changePercent",
      volume: "volume24h",
      funding: "fundingRate",
      interest: "openInterest",
    } as const;
    const rows = (await this.products(category)).filter(
      (p) =>
        (q.get("include-inactive") === "true" || p.active) &&
        (quote === "ALL" || p.quote === quote) &&
        (!search ||
          (p.symbol + " " + p.name + " " + p.base)
            .toUpperCase()
            .includes(search)) &&
        (minimum === 0 || (p.turnover !== null && p.turnover >= minimum)),
    );
    if (sort === "symbol")
      rows.sort((a, b) => a.symbol.localeCompare(b.symbol));
    else {
      if (!isSort(sort))
        throw new Error(
          "Sort must be turnover, change, volume, funding, interest or symbol.",
        );
      const key = columns[sort];
      rows.sort((a, b) => {
        const x = a[key];
        const y = b[key];
        if (x === null)
          return y === null ? a.symbol.localeCompare(b.symbol) : 1;
        if (y === null) return -1;
        return y - x || a.symbol.localeCompare(b.symbol);
      });
    }
    return rows.slice(0, limit);
  }

  async product(category: Category, input?: string) {
    const p = await retry(() =>
      this.client.getPublicProduct({ product_id: symbolOf(category, input) }),
    );
    return {
      ...describeProduct(p),
      minimumQuote: p.quote_min_size,
      maximumQuote: p.quote_max_size,
      limitOnly: p.limit_only,
      postOnly: p.post_only,
      cancelOnly: p.cancel_only,
      auctionMode: p.auction_mode,
    };
  }

  async book(category: Category, input?: string, limit = 20, amount = 0) {
    const symbol = symbolOf(category, input);
    const [response, product] = await Promise.all([
      retry(() =>
        this.client.getPublicProductBook({
          product_id: symbol,
          limit: amount > 0 ? Math.max(limit, 200) : limit,
        }),
      ),
      retry(() => this.client.getPublicProduct({ product_id: symbol })),
    ]);
    const market = describeProduct(product);
    const futures = product.product_type === "FUTURE";
    const multiplier = futures ? market.contractSize : 1;
    const convert = (
      levels: typeof response.pricebook.bids,
      descending: boolean,
    ) => {
      let cumulative = 0;
      return levels
        .map((l) => ({ price: Number(l.price), size: Number(l.size) }))
        .filter(
          (l) =>
            Number.isFinite(l.price) &&
            Number.isFinite(l.size) &&
            l.price > 0 &&
            l.size > 0,
        )
        .sort((a, b) => (descending ? b.price - a.price : a.price - b.price))
        .map((l) => {
          cumulative += l.size;
          return { ...l, cumulative };
        });
    };
    const bids = convert(response.pricebook.bids, true);
    const asks = convert(response.pricebook.asks, false);
    const bestBid = bids[0]?.price ?? null;
    const bestAsk = asks[0]?.price ?? null;
    const mid =
      bestBid !== null && bestAsk !== null ? (bestBid + bestAsk) / 2 : null;
    const shownBids = bids.slice(0, limit);
    const shownAsks = asks.slice(0, limit);
    const bidSize = shownBids.reduce((s, l) => s + l.size, 0);
    const askSize = shownAsks.reduce((s, l) => s + l.size, 0);
    const estimate = (side: "buy" | "sell") => {
      let filled = 0;
      let weighted = 0;
      for (const l of side === "buy" ? asks : bids) {
        if (filled >= amount) break;
        const take = Math.min(amount - filled, l.size);
        filled += take;
        weighted += take * l.price;
      }
      const averagePrice = filled > 0 ? weighted / filled : null;
      return {
        requested: amount,
        filled,
        averagePrice,
        notional: multiplier !== null ? weighted * multiplier : null,
        differenceFromMidBps:
          averagePrice !== null && mid !== null
            ? (((side === "buy" ? 1 : -1) * (averagePrice - mid)) / mid) * 10000
            : null,
        complete: amount - filled <= Math.max(amount, 1) * 1e-12,
      };
    };
    return {
      category: product.product_type,
      symbol,
      time: response.pricebook.time,
      sizeUnit: futures ? "contracts" : market.base,
      quote: market.quote,
      contractSize: market.contractSize,
      bestBid,
      bestAsk,
      mid,
      spreadBps: spread(bestBid, bestAsk),
      imbalance:
        bidSize + askSize > 0
          ? (bidSize - askSize) / (bidSize + askSize)
          : null,
      depth: [0.1, 0.5, 1].map((band) => ({
        percentFromMid: band,
        bidSize:
          mid === null
            ? 0
            : bids
                .filter((l) => Math.abs(l.price - mid) <= (mid * band) / 100)
                .reduce((s, l) => s + l.size, 0),
        askSize:
          mid === null
            ? 0
            : asks
                .filter((l) => Math.abs(l.price - mid) <= (mid * band) / 100)
                .reduce((s, l) => s + l.size, 0),
      })),
      bids: shownBids,
      asks: shownAsks,
      estimates:
        amount > 0 ? { buy: estimate("buy"), sell: estimate("sell") } : null,
    };
  }

  async candles(category: Category, q: URLSearchParams) {
    const symbol = symbolOf(category, q.get("symbol") ?? undefined);
    const interval = q.get("interval") ?? "1h";
    if (!Object.hasOwn(intervals, interval))
      throw new Error(
        "Interval must be one of " + Object.keys(intervals).join(", ") + ".",
      );
    const spec = intervals[interval];
    const duration = spec.minutes * 60;
    const limit = checked(q.get("limit") ?? "100", "limit", 1, 3000);
    const group = checked(q.get("group") ?? "1", "group", 1, 24);
    const closedOnly = q.get("closed-only") === "true";
    const server = await retry(() => this.client.getServerTime());
    const now = Math.floor(Number(server.epochMillis) / 1000);
    const latest = closedOnly
      ? Math.floor(now / duration) * duration
      : (Math.floor(now / duration) + 1) * duration;
    const end = Math.min(
      q.has("end") ? Math.floor(timestamp(q.get("end")!) / 1000) : latest,
      latest,
    );
    const hasStart = q.has("start");
    const start = hasStart
      ? Math.ceil(timestamp(q.get("start")!) / 1000 / duration) * duration
      : (Math.ceil(end / duration) - limit) * duration;
    const stop = Math.ceil(end / duration) * duration;
    if (start >= end)
      throw new Error("The range must contain at least one candle start.");
    if ((stop - start) / duration > limit + (hasStart ? 0 : 1))
      throw new Error(
        "The date range exceeds --limit. Increase --limit or shorten the range.",
      );
    const found = new Map<number, Candle>();
    for (let cursor = start; cursor < stop; cursor += 300 * duration) {
      const next = Math.min(cursor + 300 * duration, stop);
      const response = await retry(() =>
        this.client.getPublicProductCandles({
          product_id: symbol,
          start: String(cursor),
          end: String(Math.min(next * 1000, end * 1000) / 1000 - 1),
          granularity: spec.name,
          limit: 300,
        }),
      );
      for (const c of response.candles) {
        const t = Number(c.start);
        if (!Number.isFinite(t) || t < cursor || t >= next || t >= end)
          continue;
        const closed = t + duration <= now;
        if (closedOnly && !closed) continue;
        const candle = {
          time: new Date(t * 1000).toISOString(),
          open: Number(c.open),
          high: Number(c.high),
          low: Number(c.low),
          close: Number(c.close),
          volume: Number(c.volume),
          closed,
        };
        if (
          ![
            candle.open,
            candle.high,
            candle.low,
            candle.close,
            candle.volume,
          ].every(Number.isFinite)
        )
          throw new Error(
            "Coinbase returned an invalid candle for " + symbol + ".",
          );
        found.set(t, candle);
      }
      if (next < stop) await sleep(120);
    }
    let candles = [...found.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, c]) => c);
    const gaps: { from: string; to: string; missing: number }[] = [];
    let missing: number | null = null;
    for (let t = start; t <= stop; t += duration) {
      if (t < end && !found.has(t)) {
        if (missing === null) missing = t;
      } else if (missing !== null) {
        gaps.push({
          from: new Date(missing * 1000).toISOString(),
          to: new Date(t * 1000).toISOString(),
          missing: (t - missing) / duration,
        });
        missing = null;
      }
    }
    if (group > 1) {
      const width = duration * group;
      const grouped = new Map<number, Candle>();
      for (const c of candles) {
        const key = Math.floor(Date.parse(c.time) / 1000 / width) * width;
        const previous = grouped.get(key);
        if (previous) {
          previous.high = Math.max(previous.high, c.high);
          previous.low = Math.min(previous.low, c.low);
          previous.close = c.close;
          previous.volume += c.volume;
          previous.closed = previous.closed && c.closed;
        } else {
          grouped.set(key, {
            ...c,
            time: new Date(key * 1000).toISOString(),
            closed: c.closed && key >= start && key + width <= end,
          });
        }
      }
      candles = [...grouped.values()];
      if (closedOnly) candles = candles.filter((c) => c.closed);
    }
    const returns: number[] = [];
    for (let i = 1; i < candles.length; i++) {
      const a = candles[i - 1];
      const b = candles[i];
      if (
        a.closed &&
        b.closed &&
        a.close > 0 &&
        b.close > 0 &&
        Date.parse(b.time) - Date.parse(a.time) === duration * group * 1000
      )
        returns.push(Math.log(b.close / a.close));
    }
    const mean = returns.reduce((s, r) => s + r, 0) / (returns.length || 1);
    const variance =
      returns.length > 1
        ? returns.reduce((s, r) => s + (r - mean) ** 2, 0) /
          (returns.length - 1)
        : null;
    return {
      category,
      symbol,
      interval,
      group,
      count: candles.length,
      summary: candles.length
        ? {
            open: candles[0].open,
            close: candles[candles.length - 1].close,
            high: Math.max(...candles.map((c) => c.high)),
            low: Math.min(...candles.map((c) => c.low)),
            volume: candles.reduce((s, c) => s + c.volume, 0),
            changePercent: percent(
              candles[0].open,
              candles[candles.length - 1].close,
            ),
            returnStandardDeviationPercent:
              variance === null ? null : Math.sqrt(variance) * 100,
          }
        : null,
      gaps,
      candles,
    };
  }

  async trades(category: Category, q: URLSearchParams) {
    const symbol = symbolOf(category, q.get("symbol") ?? undefined);
    const limit = checked(q.get("limit") ?? "100", "limit", 1, 1000);
    const minimum = checked(
      q.get("min-size") ?? "0",
      "min-size",
      0,
      Number.MAX_SAFE_INTEGER,
      false,
    );
    const start = q.has("start") ? timestamp(q.get("start")!) : undefined;
    const end = q.has("end") ? timestamp(q.get("end")!) : undefined;
    if (start !== undefined && end !== undefined && start >= end)
      throw new Error("Start must be before end.");
    const response = await retry(() =>
      this.client.getPublicMarketTrades({
        product_id: symbol,
        limit,
        ...(start !== undefined
          ? { start: String(Math.floor(start / 1000)) }
          : {}),
        ...(end !== undefined ? { end: String(Math.ceil(end / 1000)) } : {}),
      }),
    );
    const unique = new Map(response.trades.map((t) => [t.trade_id, t]));
    const trades = [...unique.values()]
      .map((t) => ({
        id: t.trade_id,
        time: new Date(t.time).toISOString(),
        makerSide: t.side,
        takerSide: t.side === "BUY" ? "SELL" : "BUY",
        price: Number(t.price),
        size: Number(t.size),
      }))
      .filter(
        (t) =>
          t.size >= minimum &&
          (start === undefined || Date.parse(t.time) >= start) &&
          (end === undefined || Date.parse(t.time) < end),
      )
      .sort((a, b) => a.time.localeCompare(b.time));
    const totalSize = trades.reduce((s, t) => s + t.size, 0);
    const weighted = trades.reduce((s, t) => s + t.price * t.size, 0);
    return {
      category,
      symbol,
      bestBid: num(response.best_bid),
      bestAsk: num(response.best_ask),
      count: trades.length,
      totalSize,
      takerBuySize: trades
        .filter((t) => t.takerSide === "BUY")
        .reduce((s, t) => s + t.size, 0),
      takerSellSize: trades
        .filter((t) => t.takerSide === "SELL")
        .reduce((s, t) => s + t.size, 0),
      weightedAveragePrice: totalSize > 0 ? weighted / totalSize : null,
      trades,
    };
  }

  async funding(input?: string, limit = 20) {
    const products = await this.products("FUTURE");
    const funding = products
      .filter(
        (p) =>
          p.active &&
          (input
            ? p.symbol === symbolOf("FUTURE", input)
            : p.openInterest !== null || p.fundingRate !== null),
      )
      .sort((a, b) => (b.turnover ?? 0) - (a.turnover ?? 0))
      .slice(0, limit)
      .map((p) => ({
        symbol: p.symbol,
        name: p.name,
        base: p.base,
        quote: p.quote,
        lastPrice: p.lastPrice,
        contractSize: p.contractSize,
        contractExpiry: p.contractExpiry,
        openInterest: p.openInterest,
        fundingRate: p.fundingRate,
        fundingTime: p.fundingTime,
      }));
    return { time: new Date().toISOString(), funding };
  }

  async compare(baseInput = "BTC", quoteInput = "ALL") {
    const base = baseInput.toUpperCase();
    const quote = quoteInput.toUpperCase();
    if (
      !/^[A-Z0-9]+$/.test(base) ||
      (!/^[A-Z0-9]+$/.test(quote) && quote !== "")
    )
      throw new Error("Use asset names such as BTC and USD.");
    const [spotList, futureList] = await Promise.all([
      this.products("SPOT"),
      this.products("FUTURE"),
    ]);
    const spotMatches = spotList.filter((p) => p.active && p.base === base);
    const quotes =
      quote === "ALL" || quote === "" ? ["USD", "USDC", "EUR", "GBP"] : [quote];
    const futures = futureList
      .filter((p) => p.active && p.base === base && quotes.includes(p.quote))
      .sort((a, b) => (b.turnover ?? 0) - (a.turnover ?? 0))
      .slice(0, 3);
    const requests = [
      ...spotMatches.filter((p) => quotes.includes(p.quote)),
      ...futures,
    ];
    const results = await Promise.allSettled(
      requests.map(async (p) => {
        const { pricebook } = await retry(() =>
          this.client.getPublicProductBook({ product_id: p.symbol, limit: 1 }),
        );
        const bid = num(pricebook.bids[0]?.price);
        const ask = num(pricebook.asks[0]?.price);
        return {
          category: p.category,
          symbol: p.symbol,
          quote: p.quote,
          bid,
          ask,
          mid: bid !== null && ask !== null ? (bid + ask) / 2 : null,
          spreadBps: spread(bid, ask),
          lastPrice: p.lastPrice,
          contractSize: p.contractSize,
          openInterest: p.openInterest,
        };
      }),
    );
    const valid = results.flatMap((r) =>
      r.status === "fulfilled" ? [r.value] : [],
    );
    if (!valid.length && results.length)
      throw new Error(
        "No Coinbase order books could be read for " + base + ".",
      );
    const markets = valid.map((m) => {
      const spot = valid.find(
        (p) => p.category === "SPOT" && p.quote === m.quote,
      );
      return {
        ...m,
        differenceFromSpotPercent:
          m.category === "FUTURE" && spot?.mid != null && m.mid !== null
            ? percent(spot.mid, m.mid)
            : null,
      };
    });
    const unavailable = results.flatMap((r, i) =>
      r.status === "rejected"
        ? [{ symbol: requests[i].symbol, error: errorText(r.reason) }]
        : [],
    );
    return {
      time: new Date().toISOString(),
      pair: base + "/" + (quote || "ALL"),
      markets,
      unavailable,
    };
  }
}

function isSort(
  value: string,
): value is "turnover" | "change" | "volume" | "funding" | "interest" {
  return ["turnover", "change", "volume", "funding", "interest"].includes(
    value,
  );
}

type Row = Record<string, unknown>;
const isRow = (value: unknown): value is Row =>
  typeof value === "object" && value !== null;

function csv(command: string, result: unknown): string {
  let values: unknown;
  if (command === "markets") values = result;
  else if (command === "product" && isRow(result)) values = [result];
  else if (command === "compare" && isRow(result)) values = result.markets;
  else if (
    isRow(result) &&
    command === "book" &&
    Array.isArray(result.bids) &&
    Array.isArray(result.asks)
  ) {
    values = [
      ...result.bids.filter(isRow).map((row) => ({ side: "bid", ...row })),
      ...result.asks.filter(isRow).map((row) => ({ side: "ask", ...row })),
    ];
  } else if (isRow(result)) values = result[command];
  if (!Array.isArray(values))
    throw new Error("CSV is unavailable for this command.");
  const rows = values.filter(isRow);
  const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  const cell = (value: unknown) => {
    let text =
      value == null
        ? ""
        : typeof value === "object"
          ? JSON.stringify(value)
          : String(value);
    if (typeof value === "string" && /^[=+@-]/.test(text)) text = "'" + text;
    return '"' + text.replace(/"/g, '""') + '"';
  };
  return (
    [
      columns.map(cell).join(","),
      ...rows.map((row) =>
        columns.map((column) => cell(row[column])).join(","),
      ),
    ].join("\n") + "\n"
  );
}

const commands = [
  "markets",
  "product",
  "book",
  "candles",
  "trades",
  "funding",
  "compare",
];

async function read(
  data: CoinbaseMarketData,
  command: string,
  q: URLSearchParams,
): Promise<unknown> {
  const category = categoryOf(q.get("type") ?? "spot");
  const symbol = q.get("symbol") ?? undefined;
  switch (command) {
    case "markets":
      return data.markets(q);
    case "product":
      return data.product(category, symbol);
    case "book":
      return data.book(
        category,
        symbol,
        checked(q.get("limit") ?? "20", "limit", 1, 500),
        checked(
          q.get("amount") ?? "0",
          "amount",
          0,
          Number.MAX_SAFE_INTEGER,
          false,
        ),
      );
    case "candles":
      return data.candles(category, q);
    case "trades":
      return data.trades(category, q);
    case "funding":
      return data.funding(
        symbol,
        checked(q.get("limit") ?? "100", "limit", 1, 1000),
      );
    case "compare":
      return data.compare(q.get("base") ?? "BTC", q.get("quote") || "ALL");
    default:
      throw new Error("Unknown command: " + command);
  }
}

const page = [
  '<!doctype html><html lang="en-GB"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
  "<title>Coinbase market data</title><style>body{font-family:system-ui,sans-serif;margin:2rem}table{border-collapse:collapse;width:100%}td,th{padding:.4rem;border-bottom:1px solid #ddd;text-align:right}pre{white-space:pre-wrap}</style>",
  "<h1>Coinbase Spot and Futures market data</h1>",
  '<p><label>Market <select id="type"><option>spot</option><option>futures</option></select></label> ',
  '<label>Quote <input id="quote" value="" placeholder="Default" size="5"></label> ',
  '<label>Search <input id="search"></label> <button id="refresh">Refresh</button></p>',
  '<p id="status" role="status"></p><div style="overflow:auto"><table id="markets"></table></div>',
  "<h2>Prices across quote currencies and Futures</h2>",
  '<p><label>Base <input id="base" value="BTC" size="6"></label> <button id="compare">Compare</button></p><pre id="comparison"></pre>',
  "<script>",
  "const el=id=>document.getElementById(id);let busy=false;",
  'async function api(command,params){const r=await fetch("/api/"+command+"?"+new URLSearchParams(params));const d=await r.json();if(!r.ok)throw new Error(d.error);return d;}',
  'async function load(){if(busy)return;busy=true;try{const rows=await api("markets",{type:el("type").value,quote:el("quote").value,search:el("search").value});',
  'const cols=[["symbol","Product"],["name","Name"],["lastPrice","Last price"],["changePercent","Change %"],["turnover","Turnover"],["openInterest","Open interest"]];',
  'const tr=document.createElement("tr");for(const c of cols){const th=document.createElement("th");th.textContent=c[1];tr.append(th);}',
  'el("markets").replaceChildren(tr,...rows.map(row=>{const line=document.createElement("tr");for(const c of cols){const td=document.createElement("td");const v=row[c[0]];td.textContent=v==null?"n/a":typeof v==="number"?v.toLocaleString("en-GB",{maximumFractionDigits:6}):String(v);line.append(td);}return line;}));',
  'el("status").textContent="Updated "+new Date().toLocaleTimeString("en-GB");}catch(e){el("status").textContent=e.message;}finally{busy=false;}}',
  'async function compare(){try{el("comparison").textContent=JSON.stringify(await api("compare",{base:el("base").value,quote:el("quote").value}),null,2);}catch(e){el("comparison").textContent=e.message;}}',
  'el("refresh").onclick=load;el("type").onchange=load;el("compare").onclick=compare;',
  "load();compare();setInterval(load,30000);</script></html>",
].join("");

export async function serveCoinbaseMarketData(
  data: CoinbaseMarketData,
  port: number,
) {
  const cache = new Map<string, { expires: number; value: Promise<unknown> }>();
  const server = createServer(async (request, response) => {
    const json = (status: number, value: unknown) => {
      response
        .writeHead(status, { "Content-Type": "application/json" })
        .end(JSON.stringify(value));
    };
    try {
      if (request.method !== "GET") {
        response.writeHead(405, { Allow: "GET" }).end();
        return;
      }
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/") {
        response
          .writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
          .end(page);
        return;
      }
      if (url.pathname === "/health") return json(200, { ok: true });
      const command = url.pathname.startsWith("/api/")
        ? url.pathname.slice(5)
        : "";
      if (!commands.includes(command)) return json(404, { error: "Not found" });
      const format = url.searchParams.get("format") ?? "json";
      if (format !== "json" && format !== "csv")
        return json(400, { error: "Format must be json or csv." });
      url.searchParams.delete("format");
      const key = command + "?" + url.searchParams.toString();
      const now = Date.now();
      for (const [k, entry] of cache) if (entry.expires <= now) cache.delete(k);
      let entry = cache.get(key);
      if (!entry) {
        if (cache.size >= 200) return json(503, { error: "Too many requests" });
        entry = {
          expires: now + 10_000,
          value: read(data, command, url.searchParams),
        };
        cache.set(key, entry);
      }
      try {
        const result = await entry.value;
        if (format === "csv")
          response
            .writeHead(200, { "Content-Type": "text/csv; charset=utf-8" })
            .end(csv(command, result));
        else json(200, result);
      } catch (error) {
        cache.delete(key);
        throw error;
      }
    } catch (error) {
      json(400, {
        error: errorText(error),
      });
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.removeListener("listen", ready);
      server.removeListener("error", reject);
    });
    const ready = () => {
      server.removeListener("error", reject);
      resolve();
    };
    server.once("listening", ready);
  });
  return server;
}

export async function streamCoinbaseMarketData(q: URLSearchParams) {
  const symbols = [
    ...new Set(
      (q.get("symbol") ?? "BTC-USD,ETH-USD")
        .split(",")
        .map((s) => symbolOf("SPOT", s.trim())),
    ),
  ];
  if (symbols.length > 20)
    throw new Error("Stream up to 20 products at a time.");
  const channel = q.get("channel") ?? "ticker";
  if (
    channel !== "ticker" &&
    channel !== "market_trades" &&
    channel !== "candles"
  )
    throw new Error("Channel must be ticker, market_trades or candles.");
  const seconds = checked(q.get("seconds") ?? "30", "seconds", 1, 86400);
  const file = q.get("file");
  if (file) await mkdir(path.dirname(path.resolve(file)), { recursive: true });
  const ws = new WebsocketClient();
  let count = 0;
  let pending = Promise.resolve();
  let stop: () => void = () => {};
  const finished = new Promise<void>((resolve) => {
    stop = resolve;
  });
  const report = (error: unknown) => {
    console.error(errorText(error));
    process.exitCode = 1;
  };
  ws.on("update", (event) => {
    count++;
    const line =
      JSON.stringify({ receivedAt: new Date().toISOString(), event }) + "\n";
    if (file) {
      pending = pending
        .then(() => appendFile(file, line, { mode: 0o600 }))
        .catch((error: unknown) => {
          report(error);
          stop();
        });
    } else process.stdout.write(line);
  });
  ws.on("exception", report);
  ws.on("reconnect", () => console.error("WebSocket reconnecting."));
  ws.on("reconnected", () => console.error("WebSocket reconnected."));
  const timer = setTimeout(stop, seconds * 1000);
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    ws.subscribe(
      [
        { topic: channel, payload: { product_ids: symbols } },
        { topic: "heartbeats" },
      ],
      WS_KEY_MAP.advTradeMarketData,
    );
    await finished;
  } finally {
    clearTimeout(timer);
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
    ws.closeAll();
    await pending;
  }
  return { messages: count, file: file ?? null };
}

const usage = [
  "Usage: node coinbase-market-data-api.mts <command> [options]",
  "Commands: markets, product, book, candles, trades, funding, compare, record, stream, serve",
  "Options: --type spot|futures --symbol BTC-USD --quote USD --search TEXT",
  "         --sort turnover|change|volume|funding|interest|symbol --include-inactive",
  "         --limit 20 --amount 0.5 --min-size 0 --min-turnover 10000",
  "         --interval 1h --start ISO --end ISO --closed-only --group 1",
  "         --base BTC --format json|csv --count 10 --seconds 60",
  "         --file data/coinbase.jsonl --channel ticker|market_trades|candles --port 8787",
].join(String.fromCharCode(10));

async function main() {
  const strings = [
    "type",
    "symbol",
    "quote",
    "search",
    "sort",
    "limit",
    "amount",
    "min-size",
    "min-turnover",
    "interval",
    "start",
    "end",
    "group",
    "channel",
    "base",
    "format",
    "count",
    "seconds",
    "file",
    "port",
  ];
  const options: Record<string, { type: "string" | "boolean" }> = {
    help: { type: "boolean" },
    "include-inactive": { type: "boolean" },
    "closed-only": { type: "boolean" },
  };
  for (const name of strings) options[name] = { type: "string" };
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options,
  });
  if (values.help || !positionals.length) {
    console.log(usage);
    return;
  }
  if (positionals.length > 1) throw new Error("Use one command at a time.");
  const command = positionals[0];
  const q = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) q.set(key, String(value));
  }
  const data = new CoinbaseMarketData();

  if (command === "stream") {
    console.error(JSON.stringify(await streamCoinbaseMarketData(q)));
    return;
  }

  if (command === "serve" || command === "record") {
    const controller = new AbortController();
    const stop = () => controller.abort();
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    try {
      if (command === "serve") {
        const server = await serveCoinbaseMarketData(
          data,
          checked(q.get("port") ?? "8787", "port", 0, 65535),
        );
        const address = server.address();
        if (address && typeof address === "object")
          console.error("Coinbase dashboard: http://127.0.0.1:" + address.port);
        if (!controller.signal.aborted)
          await new Promise<void>((resolve) =>
            controller.signal.addEventListener("abort", () => resolve(), {
              once: true,
            }),
          );
        server.close();
        server.closeAllConnections();
        return;
      }
      const count = checked(q.get("count") ?? "10", "count", 1, 10000);
      const seconds = checked(q.get("seconds") ?? "60", "seconds", 1, 86400);
      const file = q.get("file") ?? "data/coinbase-market-data.jsonl";
      const bases = [
        ...new Set(
          (q.get("base") ?? "BTC,ETH,SOL")
            .split(",")
            .map((x) => x.trim())
            .filter(Boolean),
        ),
      ];
      if (!bases.length || bases.length > 20)
        throw new Error("--base needs between 1 and 20 assets.");
      await mkdir(path.dirname(path.resolve(file)), { recursive: true });
      for (let i = 0; i < count && !controller.signal.aborted; i++) {
        for (const base of bases) {
          if (controller.signal.aborted) break;
          try {
            const row = await data.compare(base, q.get("quote") ?? "ALL");
            await appendFile(
              file,
              JSON.stringify(row) + String.fromCharCode(10),
              {
                mode: 0o600,
              },
            );
            console.error("Recorded " + row.pair + " to " + file);
          } catch (error) {
            process.exitCode = 1;
            console.error(base + ": " + errorText(error));
          }
        }
        if (i + 1 < count && !controller.signal.aborted) {
          try {
            await sleep(seconds * 1000, undefined, {
              signal: controller.signal,
            });
          } catch (error) {
            if (!controller.signal.aborted) throw error;
          }
        }
      }
    } finally {
      process.removeListener("SIGINT", stop);
      process.removeListener("SIGTERM", stop);
    }
    return;
  }

  const format = q.get("format") ?? "json";
  if (format !== "json" && format !== "csv")
    throw new Error("Format must be json or csv.");
  const result = await read(data, command, q);
  if (format === "csv") process.stdout.write(csv(command, result));
  else console.log(JSON.stringify(result, null, 2));
}

if (
  /^coinbase-market-data-api[.](ts|mts|js|mjs)$/.test(
    path.basename(process.argv[1] ?? ""),
  )
) {
  main().catch((error: unknown) => {
    console.error(errorText(error));
    process.exitCode = 1;
  });
}
