import { appendFile, mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
  RestClient,
  type FuturesContract,
  type FuturesSettle,
  type CurrencyPair,
} from "gateio-api";

type Category = "spot" | FuturesSettle;

const intervals: Record<string, number> = {
  "1m": 60,
  "5m": 300,
  "15m": 900,
  "30m": 1800,
  "1h": 3600,
  "4h": 14400,
  "8h": 28800,
  "1d": 86400,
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

interface Market {
  category: Category;
  symbol: string;
  base: string;
  quote: string;
  lastPrice: number | null;
  changePercent: number | null;
  volume24h: number | null;
  turnover: number | null;
  spreadBps: number | null;
  fundingRate: number | null;
  openInterest: number | null;
  markPrice: number | null;
  indexPrice: number | null;
  contractSize: number | null;
}

function categoryOf(value: string): Category {
  if (value === "spot") return "spot";
  if (value === "futures" || value === "usdt-futures") return "usdt";
  if (value === "btc-futures") return "btc";
  if (value === "usd1-futures") return "usd1";
  throw new Error(
    "Type must be spot, usdt-futures, btc-futures or usd1-futures.",
  );
}

function futuresCategory(category: Category): FuturesSettle {
  if (category === "spot")
    throw new Error(
      "Funding and open interest are available for Futures only.",
    );
  return category;
}

function symbolOf(category: Category, input?: string): string {
  if (!input)
    return category === "btc" || category === "usd"
      ? "BTC_USD"
      : category === "usd1"
        ? "BTC_USD1"
        : "BTC_USDT";
  const value = input.trim().toUpperCase().replace(/[/-]/g, "_");
  if (value.includes("-")) throw new Error("Invalid symbol: " + input);
  if (!/^[A-Z0-9]+(?:_[A-Z0-9]+)+$/.test(value))
    throw new Error("Use a Gate.io symbol such as BTC_USDT or BTC/USDT.");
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
  return Math.floor(n / 1000);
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

function candleInterval(
  value: string,
): "1m" | "5m" | "15m" | "30m" | "1h" | "4h" | "8h" | "1d" {
  switch (value) {
    case "1m":
    case "5m":
    case "15m":
    case "30m":
    case "1h":
    case "4h":
    case "8h":
    case "1d":
      return value;
    default:
      throw new Error(
        "Interval must be one of " + Object.keys(intervals).join(", ") + ".",
      );
  }
}

export class GateioMarketData {
  private readonly client = new RestClient({}, { timeout: 10000 });
  private readonly cache = new Map<
    Category,
    { expires: number; value: Promise<Market[]> }
  >();

  catalogue(category: Category): Promise<Market[]> {
    const cached = this.cache.get(category);
    if (cached && cached.expires > Date.now()) return cached.value;
    const value = this.load(category);
    this.cache.set(category, { expires: Date.now() + 10000, value });
    value.catch(() => {
      if (this.cache.get(category)?.value === value)
        this.cache.delete(category);
    });
    return value;
  }

  private async load(category: Category): Promise<Market[]> {
    if (category === "spot") {
      const [pairs, tickers] = await Promise.all([
        this.client.getSpotCurrencyPairs(),
        this.client.getSpotTicker(),
      ]);
      const bySymbol = new Map(tickers.map((t) => [t.currency_pair, t]));
      return pairs.flatMap((p: CurrencyPair) => {
        if (!p.id || !p.base || !p.quote || p.trade_status !== "tradable")
          return [];
        const t = bySymbol.get(p.id);
        if (!t) return [];
        return [
          {
            category,
            symbol: p.id,
            base: p.base,
            quote: p.quote,
            lastPrice: num(t.last),
            changePercent: num(t.change_percentage),
            volume24h: num(t.base_volume),
            turnover: num(t.quote_volume),
            spreadBps: spread(num(t.highest_bid), num(t.lowest_ask)),
            fundingRate: null,
            openInterest: null,
            markPrice: null,
            indexPrice: null,
            contractSize: null,
          },
        ];
      });
    }
    const [tickers, contracts] = await Promise.all([
      this.client.getFuturesTickers({ settle: category }),
      this.client.getFuturesContracts({ settle: category }),
    ]);
    const bySymbol = new Map(tickers.map((t) => [t.contract, t]));
    return contracts.flatMap((c: FuturesContract) => {
      if (!c.name || c.in_delisting || (c.status && c.status !== "trading"))
        return [];
      const t = bySymbol.get(c.name);
      if (!t) return [];
      const [base, quote] = c.name.split("_");
      return [
        {
          category,
          symbol: c.name,
          base,
          quote: quote ?? "",
          lastPrice: num(t.last),
          changePercent: num(t.change_percentage),
          volume24h: num(t.volume_24h),
          turnover: num(t.volume_24h_quote),
          spreadBps: spread(num(t.highest_bid), num(t.lowest_ask)),
          fundingRate: num(t.funding_rate),
          openInterest: num(t.total_size),
          markPrice: num(t.mark_price),
          indexPrice: num(t.index_price),
          contractSize: num(c.quanto_multiplier),
        },
      ];
    });
  }

  async markets(q: URLSearchParams) {
    const category = categoryOf(q.get("type") ?? "spot");
    const defaultQuote =
      category === "btc"
        ? "BTC"
        : category === "usd"
          ? "USD"
          : category === "usd1"
            ? "USD1"
            : "USDT";
    const rawQuote = (q.get("quote") || defaultQuote).toUpperCase();
    const search = q.get("search")?.toUpperCase();
    const limit = checked(q.get("limit") ?? "20", "limit", 1, 2000);
    const minimum = checked(
      q.get("min-turnover") ?? "0",
      "min-turnover",
      0,
      Number.MAX_SAFE_INTEGER,
      false,
    );
    const maxSpread = q.has("max-spread")
      ? checked(q.get("max-spread")!, "max-spread", 0, 100000, false)
      : null;
    const sort = q.get("sort") ?? "turnover";
    const rows = (await this.catalogue(category)).filter((m) => {
      // BTC-settled inverse contracts have BTC as their settlement currency.
      const quoteMatches =
        rawQuote === "ALL" ||
        m.quote === rawQuote ||
        (category === "btc" && rawQuote === "BTC" && m.quote === "USD");
      return (
        quoteMatches &&
        (!search || (m.symbol + " " + m.base).toUpperCase().includes(search)) &&
        (minimum === 0 || (m.turnover !== null && m.turnover >= minimum)) &&
        (maxSpread === null ||
          (m.spreadBps !== null && m.spreadBps <= maxSpread))
      );
    });
    const descending = {
      turnover: "turnover",
      change: "changePercent",
      funding: "fundingRate",
      interest: "openInterest",
    } as const;
    if (sort === "symbol")
      rows.sort((a, b) => a.symbol.localeCompare(b.symbol));
    else if (sort === "spread")
      rows.sort(
        (a, b) => (a.spreadBps ?? Infinity) - (b.spreadBps ?? Infinity),
      );
    else {
      if (
        sort !== "turnover" &&
        sort !== "change" &&
        sort !== "funding" &&
        sort !== "interest"
      )
        throw new Error(
          "Sort must be turnover, change, spread, funding, interest or symbol.",
        );
      const key = descending[sort];
      rows.sort((a, b) => {
        const x = a[key];
        const y = b[key];
        if (x === null) return y === null ? 0 : 1;
        if (y === null) return -1;
        return y - x;
      });
    }
    return rows.slice(0, limit);
  }

  async book(category: Category, input?: string, limit = 20, amount = 0) {
    const symbol = symbolOf(category, input);
    const requestLimit = amount > 0 ? Math.max(limit, 100) : limit;
    let bids: { price: number; size: number }[];
    let asks: { price: number; size: number }[];
    let time: string;
    let contractSize: number | null = 1;
    let inverse = false;
    let sizeUnit = symbol.split("_")[0];
    if (category === "spot") {
      const book = await this.client.getSpotOrderBook({
        currency_pair: symbol,
        limit: requestLimit,
      });
      bids = book.bids.map(([p, s]) => ({ price: Number(p), size: Number(s) }));
      asks = book.asks.map(([p, s]) => ({ price: Number(p), size: Number(s) }));
      time = new Date(book.update).toISOString();
    } else {
      const [book, contract] = await Promise.all([
        this.client.getFuturesOrderBook({
          settle: category,
          contract: symbol,
          limit: requestLimit,
        }),
        this.client.getFuturesContract({ settle: category, contract: symbol }),
      ]);
      bids = book.bids.map((l) => ({
        price: Number(l.p),
        size: Math.abs(Number(l.s)),
      }));
      asks = book.asks.map((l) => ({
        price: Number(l.p),
        size: Math.abs(Number(l.s)),
      }));
      time = new Date(
        book.update < 100000000000 ? book.update * 1000 : book.update,
      ).toISOString();
      inverse = contract.type === "inverse";
      contractSize = inverse ? null : num(contract.quanto_multiplier);
      sizeUnit = "contracts";
    }
    const cumulative = (levels: typeof bids, descending: boolean) => {
      let total = 0;
      return levels
        .filter(
          (l) =>
            Number.isFinite(l.price) &&
            Number.isFinite(l.size) &&
            l.price > 0 &&
            l.size > 0,
        )
        .sort((a, b) => (descending ? b.price - a.price : a.price - b.price))
        .map((l) => {
          total += l.size;
          return { ...l, cumulative: total };
        });
    };
    bids = cumulative(bids, true);
    asks = cumulative(asks, false);
    const bestBid = bids[0]?.price ?? null;
    const bestAsk = asks[0]?.price ?? null;
    const mid =
      bestBid !== null && bestAsk !== null ? (bestBid + bestAsk) / 2 : null;
    const shownBids = (bids as ReturnType<typeof cumulative>).slice(0, limit);
    const shownAsks = (asks as ReturnType<typeof cumulative>).slice(0, limit);
    const bidSize = shownBids.reduce((s, l) => s + l.size, 0);
    const askSize = shownAsks.reduce((s, l) => s + l.size, 0);
    const estimate = (side: "buy" | "sell") => {
      let filled = 0;
      let weighted = 0;
      let weights = 0;
      for (const l of side === "buy" ? asks : bids) {
        if (filled >= amount) break;
        const take = Math.min(amount - filled, l.size);
        filled += take;
        const weight = inverse ? take / l.price : take;
        weighted += l.price * weight;
        weights += weight;
      }
      const averagePrice = weights > 0 ? weighted / weights : null;
      return {
        requested: amount,
        filled,
        averagePrice,
        baseAmount:
          !inverse && contractSize !== null ? filled * contractSize : null,
        notionalInQuote:
          !inverse && contractSize !== null ? weighted * contractSize : null,
        differenceFromMidBps:
          averagePrice !== null && mid !== null
            ? (((side === "buy" ? 1 : -1) * (averagePrice - mid)) / mid) * 10000
            : null,
        complete: amount - filled <= Math.max(1, amount) * 1e-12,
      };
    };
    return {
      category,
      symbol,
      time,
      sizeUnit,
      contractSize,
      inverse,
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
    const interval = candleInterval(q.get("interval") ?? "1h");
    const duration = intervals[interval];
    const limit = checked(q.get("limit") ?? "100", "limit", 1, 5000);
    const closedOnly = q.get("closed-only") === "true";
    const priceType = q.get("price-type") ?? "market";
    if (priceType !== "market" && priceType !== "mark" && priceType !== "index")
      throw new Error("Price type must be market, mark or index.");
    if (category === "spot" && priceType !== "market")
      throw new Error(
        "Mark and index price candles are available for Futures only.",
      );
    const now = Math.floor(
      (await this.client.getServerTime()).server_time / 1000,
    );
    const current = Math.floor(now / duration) * duration;
    const latestEnd = closedOnly ? current : current + duration;
    const end = Math.min(
      q.has("end") ? timestamp(q.get("end")!) : latestEnd,
      latestEnd,
    );
    const hasStart = q.has("start");
    const start = hasStart
      ? Math.ceil(timestamp(q.get("start")!) / duration) * duration
      : (Math.ceil(end / duration) - limit) * duration;
    if (start >= end)
      throw new Error("The range must contain at least one candle start.");
    const stop = Math.ceil(end / duration) * duration;
    if (hasStart && (stop - start) / duration > limit)
      throw new Error(
        "The date range exceeds --limit. Increase --limit or shorten the range.",
      );
    if (start < current - 9998 * duration)
      throw new Error(
        "Gate.io provides only the most recent 10,000 candles for an interval. Choose a larger interval or a later start.",
      );
    const pageSize = category === "spot" ? 1000 : 2000;
    const found = new Map<number, Candle>();
    for (let cursor = start; cursor < stop; cursor += pageSize * duration) {
      const next = Math.min(cursor + pageSize * duration, stop);
      const to = Math.min(next, end) - 1;
      let rows: Candle[];
      if (category === "spot") {
        const response = await this.client.getSpotCandles({
          currency_pair: symbol,
          interval,
          from: cursor,
          to,
        });
        rows = response.map(
          ([t, , close, high, low, open, volume, closed]) => ({
            time: new Date(Number(t) * 1000).toISOString(),
            open: Number(open),
            high: Number(high),
            low: Number(low),
            close: Number(close),
            volume: Number(volume),
            closed: String(closed) === "true" && Number(t) + duration <= now,
          }),
        );
      } else {
        const contract =
          priceType === "market"
            ? symbol
            : (priceType === "mark" ? "mark_" : "index_") + symbol;
        const response = await this.client.getFuturesCandles({
          settle: category,
          contract,
          interval,
          from: cursor,
          to,
        });
        rows = response.map((c) => ({
          time: new Date(c.t * 1000).toISOString(),
          open: Number(c.o),
          high: Number(c.h),
          low: Number(c.l),
          close: Number(c.c),
          volume: c.v ?? 0,
          closed: c.t + duration <= now,
        }));
      }
      for (const c of rows) {
        const t = Date.parse(c.time) / 1000;
        if (t < cursor || t >= next || t >= end) continue;
        if (![c.open, c.high, c.low, c.close, c.volume].every(Number.isFinite))
          throw new Error(
            "Gate.io returned an invalid candle for " + symbol + ".",
          );
        if (!closedOnly || c.closed) found.set(t, c);
      }
      if (next < stop) await sleep(120);
    }
    let candles = [...found.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, c]) => c);
    const gaps: { after: string; before: string; missing: number }[] = [];
    for (let i = 1; i < candles.length; i++) {
      const a = Date.parse(candles[i - 1].time) / 1000;
      const b = Date.parse(candles[i].time) / 1000;
      if (b - a > duration)
        gaps.push({
          after: candles[i - 1].time,
          before: candles[i].time,
          missing: Math.round((b - a) / duration) - 1,
        });
    }
    const group = checked(q.get("group") ?? "1", "group", 1, 24);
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
        } else
          grouped.set(key, {
            ...c,
            time: new Date(key * 1000).toISOString(),
            closed: c.closed && key >= start && key + width <= end,
          });
      }
      candles = [...grouped.values()];
      if (closedOnly) candles = candles.filter((c) => c.closed);
    }
    return {
      category,
      symbol,
      interval,
      priceType,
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
          }
        : null,
      gaps,
      candles,
    };
  }

  async trades(category: Category, input?: string, limit = 100, minSize = 0) {
    const symbol = symbolOf(category, input);
    let trades: {
      id: string;
      time: string;
      side: "buy" | "sell";
      price: number;
      size: number;
    }[];
    if (category === "spot") {
      const response = await this.client.getSpotTrades({
        currency_pair: symbol,
        limit,
      });
      trades = response.map((t) => ({
        id: t.id,
        time: new Date(Number(t.create_time_ms)).toISOString(),
        side: t.side,
        price: Number(t.price),
        size: Number(t.amount),
      }));
    } else {
      const response = await this.client.getFuturesTrades({
        settle: category,
        contract: symbol,
        limit,
      });
      trades = response.map((t) => ({
        id: String(t.id),
        time: new Date(t.create_time * 1000).toISOString(),
        side: Number(t.size) < 0 ? "sell" : "buy",
        price: Number(t.price),
        size: Math.abs(Number(t.size)),
      }));
    }
    trades = [...new Map(trades.map((t) => [t.id, t])).values()]
      .filter((t) => t.size >= minSize)
      .sort((a, b) => a.time.localeCompare(b.time));
    const totalSize = trades.reduce((s, t) => s + t.size, 0);
    return {
      category,
      symbol,
      count: trades.length,
      totalSize,
      buySize: trades
        .filter((t) => t.side === "buy")
        .reduce((s, t) => s + t.size, 0),
      sellSize: trades
        .filter((t) => t.side === "sell")
        .reduce((s, t) => s + t.size, 0),
      weightedAveragePrice:
        totalSize > 0 && category !== "btc"
          ? trades.reduce((s, t) => s + t.price * t.size, 0) / totalSize
          : null,
      trades,
    };
  }

  async funding(category: Category, input?: string, limit = 100) {
    const settle = futuresCategory(category);
    const symbol = symbolOf(category, input);
    const [contract, tickers, history] = await Promise.all([
      this.client.getFuturesContract({ settle, contract: symbol }),
      this.client.getFuturesTickers({ settle, contract: symbol }),
      this.client.getFundingRates({
        settle,
        contract: symbol,
        limit: Math.min(limit, 100),
      }),
    ]);
    const ticker = tickers.find((t) => t.contract === symbol);
    const funding = history
      .map((h) => ({
        time: new Date(h.t * 1000).toISOString(),
        symbol,
        fundingRate: Number(h.r),
      }))
      .sort((a, b) => b.time.localeCompare(a.time));
    const mark = num(ticker?.mark_price ?? contract.mark_price);
    const index = num(ticker?.index_price ?? contract.index_price);
    return {
      category,
      symbol,
      currentFundingRate: num(ticker?.funding_rate ?? contract.funding_rate),
      indicativeFundingRate: num(contract.funding_rate_indicative),
      fundingIntervalHours: contract.funding_interval
        ? contract.funding_interval / 3600
        : null,
      nextFundingTime: contract.funding_next_apply
        ? new Date(contract.funding_next_apply * 1000).toISOString()
        : null,
      markPrice: mark,
      indexPrice: index,
      markIndexDifferencePercent:
        mark !== null && index !== null ? percent(index, mark) : null,
      openInterestContracts: num(ticker?.total_size ?? contract.position_size),
      longUsers: contract.long_users ?? null,
      shortUsers: contract.short_users ?? null,
      averageFundingRate: funding.length
        ? funding.reduce((s, f) => s + f.fundingRate, 0) / funding.length
        : null,
      funding,
    };
  }

  async options(q: URLSearchParams) {
    const underlying = symbolOf("usdt", q.get("symbol") ?? "BTC_USDT");
    const expiries = [
      ...new Set(await this.client.getOptionsExpirationTimes({ underlying })),
    ].sort((a, b) => a - b);
    if (!expiries.length)
      throw new Error("No options expiries found for " + underlying + ".");
    const requested = q.get("expiry");
    const now = Math.floor(Date.now() / 1000);
    let expiry = expiries.find((e) => e > now) ?? expiries[0];
    if (requested) {
      const found = expiries.find(
        (e) =>
          new Date(e * 1000).toISOString().slice(0, 10).replaceAll("-", "") ===
          requested.replaceAll("-", ""),
      );
      if (found === undefined)
        throw new Error(
          "Unknown expiry. Available expiries: " +
            expiries
              .map((e) => new Date(e * 1000).toISOString().slice(0, 10))
              .join(", ") +
            ".",
        );
      expiry = found;
    }
    const side = (q.get("option") ?? "all").toLowerCase();
    if (side !== "all" && side !== "call" && side !== "put")
      throw new Error("Option must be call, put or all.");
    const limit = checked(q.get("limit") ?? "20", "limit", 1, 2000);
    const range = checked(q.get("range") ?? "100", "range", 0, 1000, false);
    const [contracts, tickers] = await Promise.all([
      this.client.getOptionsContracts({ underlying, expiration: expiry }),
      this.client.getOptionsTickers({ underlying }),
    ]);
    const byName = new Map(tickers.map((t) => [t.name, t]));
    const options = contracts
      .flatMap((c) => {
        if (c.expiration_time !== expiry) return [];
        if ((side === "call" && !c.is_call) || (side === "put" && c.is_call))
          return [];
        const t = byName.get(c.name);
        const strike = Number(c.strike_price);
        const underlyingPrice = num(c.underlying_price);
        const distancePercent =
          underlyingPrice !== null ? percent(underlyingPrice, strike) : null;
        if (distancePercent !== null && Math.abs(distancePercent) > range)
          return [];
        const bid = num(t?.bid1_price);
        const ask = num(t?.ask1_price);
        return [
          {
            symbol: c.name,
            expiry: new Date(c.expiration_time * 1000).toISOString(),
            option: c.is_call ? "call" : "put",
            strike,
            underlyingPrice,
            distancePercent,
            bid,
            ask,
            spreadBps: spread(bid, ask),
            markPrice: num(t?.mark_price ?? c.mark_price),
            lastPrice: num(t?.last_price ?? c.last_price),
            impliedVolatility: num(t?.mark_iv),
            bidImpliedVolatility: num(t?.bid_iv),
            askImpliedVolatility: num(t?.ask_iv),
            delta: num(t?.delta),
            gamma: num(t?.gamma),
            vega: num(t?.vega),
            theta: num(t?.theta),
            rho: num(t?.rho),
            openInterest: num(t?.position_size ?? c.position_size),
            multiplier: num(c.multiplier),
          },
        ];
      })
      .sort(
        (a, b) =>
          Math.abs(a.distancePercent ?? Infinity) -
            Math.abs(b.distancePercent ?? Infinity) ||
          a.strike - b.strike ||
          a.option.localeCompare(b.option),
      );
    return {
      underlying,
      expiry: new Date(expiry * 1000).toISOString(),
      availableExpiries: expiries.map((e) =>
        new Date(e * 1000).toISOString().slice(0, 10),
      ),
      options: options
        .slice(0, limit)
        .sort(
          (a, b) => a.strike - b.strike || a.option.localeCompare(b.option),
        ),
    };
  }

  async compare(baseInput = "BTC", quoteInput = "USDT") {
    const base = baseInput.toUpperCase();
    const quote = (quoteInput || "USDT").toUpperCase();
    if (
      !/^[A-Z0-9]+$/.test(base) ||
      (!/^[A-Z0-9]+$/.test(quote) && quote !== "ALL")
    )
      throw new Error("Use asset names such as BTC and USDT.");
    const selectedQuote = quote === "ALL" ? "USDT" : quote;
    const settlements: FuturesSettle[] = ["usdt", "btc", "usd1"];
    const categories: Category[] = ["spot", ...settlements];
    const results = await Promise.allSettled(
      categories.map((category) => this.catalogue(category)),
    );
    if (results[0].status === "rejected") throw results[0].reason;
    const spot = results[0].value.find(
      (m) => m.base === base && m.quote === selectedQuote,
    );
    const markets = results
      .flatMap((r, i) => {
        if (r.status !== "fulfilled") return [];
        return r.value.filter((m) => {
          if (m.base !== base) return false;
          if (categories[i] === "spot") return m.quote === selectedQuote;
          if (m.quote === selectedQuote) return true;
          return (
            base === "BTC" &&
            categories[i] === "btc" &&
            ["USD", "USDT"].includes(selectedQuote)
          );
        });
      })
      .map((m) => ({
        category: m.category,
        symbol: m.symbol,
        lastPrice: m.lastPrice,
        spreadBps: m.spreadBps,
        markPrice: m.markPrice,
        indexPrice: m.indexPrice,
        fundingRate: m.fundingRate,
        openInterestContracts: m.openInterest,
        differenceFromSpotPercent:
          m.category !== "spot" &&
          spot?.lastPrice != null &&
          m.lastPrice != null
            ? percent(spot.lastPrice, m.lastPrice)
            : null,
      }));
    if (!markets.length)
      throw new Error(
        "No Gate.io markets found for " + base + "/" + selectedQuote + ".",
      );
    const unavailable = results.flatMap((r, i) =>
      r.status === "rejected"
        ? [{ category: categories[i], error: errorText(r.reason) }]
        : [],
    );
    return {
      time: new Date().toISOString(),
      pair: base + "/" + selectedQuote,
      markets,
      unavailable,
    };
  }
}

type Row = Record<string, unknown>;
const isRow = (value: unknown): value is Row =>
  typeof value === "object" && value !== null;

function csv(command: string, result: unknown): string {
  let values: unknown;
  if (command === "markets") values = result;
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
  "book",
  "candles",
  "trades",
  "funding",
  "options",
  "compare",
];

async function read(
  data: GateioMarketData,
  command: string,
  q: URLSearchParams,
): Promise<unknown> {
  const category = categoryOf(q.get("type") ?? "spot");
  const symbol = q.get("symbol") ?? undefined;
  switch (command) {
    case "markets":
      return data.markets(q);
    case "book":
      return data.book(
        category,
        symbol,
        checked(q.get("limit") ?? "20", "limit", 1, 200),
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
      return data.trades(
        category,
        symbol,
        checked(q.get("limit") ?? "100", "limit", 1, 100),
        checked(
          q.get("min-size") ?? "0",
          "min-size",
          0,
          Number.MAX_SAFE_INTEGER,
          false,
        ),
      );
    case "funding":
      return data.funding(
        q.has("type") ? category : "usdt",
        symbol,
        checked(q.get("limit") ?? "100", "limit", 1, 100),
      );
    case "options":
      return data.options(q);
    case "compare":
      return data.compare(q.get("base") ?? "BTC", q.get("quote") || "USDT");
    default:
      throw new Error("Unknown command: " + command);
  }
}

const page = [
  '<!doctype html><html lang="en-GB"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
  "<title>Gate.io market data</title><style>body{font-family:system-ui,sans-serif;margin:2rem}table{border-collapse:collapse;width:100%}td,th{padding:.4rem;border-bottom:1px solid #ddd;text-align:right}pre{white-space:pre-wrap}</style>",
  "<h1>Gate.io Spot and Futures market data</h1>",
  '<p><label>Market <select id="type"><option>spot</option><option>usdt-futures</option><option>btc-futures</option><option>usd1-futures</option></select></label> ',
  '<label>Quote <input id="quote" value="" placeholder="Default" size="5"></label> ',
  '<label>Search <input id="search"></label> <button id="refresh">Refresh</button></p>',
  '<p id="status" role="status"></p><div style="overflow:auto"><table id="markets"></table></div>',
  "<h2>Spot and perpetual Futures comparison</h2>",
  '<p><label>Base <input id="base" value="BTC" size="6"></label> <button id="compare">Compare</button></p><pre id="comparison"></pre>',
  "<script>",
  "const el=id=>document.getElementById(id);let busy=false;",
  'async function api(command,params){const r=await fetch("/api/"+command+"?"+new URLSearchParams(params));const d=await r.json();if(!r.ok)throw new Error(d.error);return d;}',
  'async function load(){if(busy)return;busy=true;try{const rows=await api("markets",{type:el("type").value,quote:el("quote").value,search:el("search").value});',
  'const cols=[["symbol","Symbol"],["base","Base asset"],["lastPrice","Last price"],["changePercent","Change %"],["turnover","Turnover"],["spreadBps","Spread bps"]];',
  'const tr=document.createElement("tr");for(const c of cols){const th=document.createElement("th");th.textContent=c[1];tr.append(th);}',
  'el("markets").replaceChildren(tr,...rows.map(row=>{const line=document.createElement("tr");for(const c of cols){const td=document.createElement("td");const v=row[c[0]];td.textContent=v===null?"n/a":typeof v==="number"?v.toLocaleString("en-GB",{maximumFractionDigits:6}):String(v);line.append(td);}return line;}));',
  'el("status").textContent="Updated "+new Date().toLocaleTimeString("en-GB");}catch(e){el("status").textContent=e.message;}finally{busy=false;}}',
  'async function compare(){try{el("comparison").textContent=JSON.stringify(await api("compare",{base:el("base").value,quote:el("quote").value}),null,2);}catch(e){el("comparison").textContent=e.message;}}',
  'el("refresh").onclick=load;el("type").onchange=load;el("compare").onclick=compare;',
  "load();compare();setInterval(load,30000);</script></html>",
].join("");

export async function serveGateioMarketData(
  data: GateioMarketData,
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

const usage = [
  "Usage: node gateio-market-data-api.mts <command> [options]",
  "Commands: markets, book, candles, trades, funding, options, compare, record, serve",
  "Options: --type spot|usdt-futures|btc-futures|usd1-futures|usd-futures --symbol BTC_USDT",
  "         --quote USDT --search TEXT --sort turnover|change|spread|funding|interest|symbol",
  "         --limit 20 --amount 0.5 --min-size 0 --min-turnover 10000 --max-spread 10",
  "         --interval 1h --start ISO --end ISO --closed-only --group 1 --price-type market|mark|index",
  "         --expiry 2027-01-03 --option call|put|all --range 10",
  "         --base BTC --format json|csv --count 10 --seconds 60 --file data/gateio.jsonl --port 8787",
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
    "price-type",
    "group",
    "expiry",
    "option",
    "range",
    "max-spread",
    "base",
    "format",
    "count",
    "seconds",
    "file",
    "port",
  ];
  const options: Record<string, { type: "string" | "boolean" }> = {
    help: { type: "boolean" },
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
  const data = new GateioMarketData();

  if (command === "serve" || command === "record") {
    const controller = new AbortController();
    const stop = () => controller.abort();
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    try {
      if (command === "serve") {
        const server = await serveGateioMarketData(
          data,
          checked(q.get("port") ?? "8787", "port", 0, 65535),
        );
        const address = server.address();
        if (address && typeof address === "object")
          console.error("Gate.io dashboard: http://127.0.0.1:" + address.port);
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
      const file = q.get("file") ?? "data/gateio-market-data.jsonl";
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
            const row = await data.compare(base, q.get("quote") ?? "USDT");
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
  /^gateio-market-data-api[.](ts|mts|js|mjs)$/.test(
    path.basename(process.argv[1] ?? ""),
  )
) {
  main().catch((error: unknown) => {
    console.error(errorText(error));
    process.exitCode = 1;
  });
}
