import { appendFile, mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
  RestClientV3,
  type APIResponse,
  type GetCandlesRequestV3,
  type HistoryFundingRateV3,
  type TickerV3,
} from "bitget-api";

type Category = GetCandlesRequestV3["category"];
type FuturesCategory = Exclude<Category, "SPOT">;
type Interval = GetCandlesRequestV3["interval"];

const categories = {
  spot: "SPOT",
  "usdt-futures": "USDT-FUTURES",
  "usdc-futures": "USDC-FUTURES",
  "coin-futures": "COIN-FUTURES",
} as const satisfies Record<string, Category>;

const intervals: Record<string, { name: Interval; minutes: number }> = {
  "1m": { name: "1m", minutes: 1 },
  "5m": { name: "5m", minutes: 5 },
  "15m": { name: "15m", minutes: 15 },
  "30m": { name: "30m", minutes: 30 },
  "1h": { name: "1H", minutes: 60 },
  "4h": { name: "4H", minutes: 240 },
  "1d": { name: "1D", minutes: 1440 },
};

interface Candle {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  turnover: number;
  closed: boolean;
}

function categoryOf(value: string): Category {
  if (value === "spot") return categories.spot;
  if (value === "usdt-futures" || value === "futures")
    return categories["usdt-futures"];
  if (value === "usdc-futures") return categories["usdc-futures"];
  if (value === "coin-futures") return categories["coin-futures"];
  throw new Error(
    "Type must be spot, usdt-futures, usdc-futures or coin-futures.",
  );
}

function futuresCategory(category: Category): FuturesCategory {
  if (category === "SPOT")
    throw new Error(
      "Funding and open interest are available for Futures only.",
    );
  return category;
}

function symbolOf(category: Category, input?: string): string {
  if (!input) {
    if (category === "USDC-FUTURES") return "BTCPERP";
    if (category === "COIN-FUTURES") return "BTCUSD_CM";
    return "BTCUSDT";
  }
  const value = input.toUpperCase();
  const parts = value.split(/[-/]/);
  if (parts.length === 2 && parts.every((p) => /^[A-Z0-9]+$/.test(p))) {
    if (category === "USDC-FUTURES" && parts[1] === "USDC")
      return parts[0] + "PERP";
    return parts.join("");
  }
  if (!/^[A-Z0-9_]+$/.test(value))
    throw new Error("Use a symbol such as BTCUSDT, BTC-USDT or BTCPERP.");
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
  const n = Date.parse(value);
  if (!Number.isFinite(n))
    throw new Error(
      "Invalid date: " + value + ". Use an ISO timestamp ending in Z.",
    );
  return n;
}

function dataOf<T>(response: APIResponse<T>): T {
  if (response.code !== "00000" || response.data == null)
    throw new Error(
      "Bitget request failed (" + response.code + "): " + response.msg,
    );
  return response.data;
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

function isFunding(value: unknown): value is HistoryFundingRateV3 {
  return (
    typeof value === "object" &&
    value !== null &&
    "symbol" in value &&
    typeof value.symbol === "string" &&
    "fundingRate" in value &&
    typeof value.fundingRate === "string" &&
    "fundingRateTimestamp" in value &&
    typeof value.fundingRateTimestamp === "string"
  );
}

export class BitgetMarketData {
  private readonly client: RestClientV3;
  private readonly environment: "live" | "demo";

  constructor(demo = false) {
    this.client = new RestClientV3(demo ? { demoTrading: true } : {});
    this.environment = demo ? "demo" : "live";
  }

  async markets(q: URLSearchParams) {
    const category = categoryOf(q.get("type") ?? "spot");
    const defaultQuote =
      category === "USDC-FUTURES"
        ? "USDC"
        : category === "COIN-FUTURES"
          ? "USD"
          : "USDT";
    const quote = (q.get("quote") ?? defaultQuote).toUpperCase();
    const search = q.get("search")?.toUpperCase();
    const limit = checked(q.get("limit") ?? "20", "limit", 1, 2000);
    const minTurnover = checked(
      q.get("min-turnover") ?? "0",
      "min-turnover",
      0,
      Number.MAX_SAFE_INTEGER,
      false,
    );
    const sort = q.get("sort") ?? "turnover";
    const [instrumentResponse, tickerResponse] = await Promise.all([
      this.client.getInstruments({ category }),
      this.client.getTickers({ category }),
    ]);
    const tickers = new Map<string, TickerV3>(
      dataOf(tickerResponse).map((ticker) => [ticker.symbol, ticker]),
    );
    let rows = dataOf(instrumentResponse).flatMap((instrument) => {
      const ticker = tickers.get(instrument.symbol);
      if (!ticker || instrument.status !== "online") return [];
      const last = num(ticker.lastPrice);
      const open = num(ticker.openPrice24h);
      return [
        {
          category,
          symbol: instrument.symbol,
          pair: instrument.baseCoin + "/" + instrument.quoteCoin,
          base: instrument.baseCoin,
          quote: instrument.quoteCoin,
          contractType: instrument.type ?? null,
          lastPrice: last,
          changePercent:
            last !== null && open !== null ? percent(open, last) : null,
          volume24h: num(ticker.volume24h),
          turnover: num(ticker.turnover24h),
          spreadBps: spread(num(ticker.bid1Price), num(ticker.ask1Price)),
          fundingRate: num(ticker.fundingRate),
          openInterest: num(ticker.openInterest),
        },
      ];
    });
    rows = rows.filter(
      (row) =>
        (quote === "ALL" || row.quote === quote) &&
        (!search ||
          row.symbol.toUpperCase().includes(search) ||
          row.pair.toUpperCase().includes(search)) &&
        (minTurnover === 0 || (row.turnover ?? 0) >= minTurnover),
    );
    switch (sort) {
      case "turnover":
        rows.sort((a, b) => (b.turnover ?? 0) - (a.turnover ?? 0));
        break;
      case "change":
        rows.sort(
          (a, b) =>
            (b.changePercent ?? -Infinity) - (a.changePercent ?? -Infinity),
        );
        break;
      case "spread":
        rows.sort(
          (a, b) => (a.spreadBps ?? Infinity) - (b.spreadBps ?? Infinity),
        );
        break;
      case "funding":
        rows.sort(
          (a, b) => Math.abs(b.fundingRate ?? 0) - Math.abs(a.fundingRate ?? 0),
        );
        break;
      case "symbol":
        rows.sort((a, b) => a.symbol.localeCompare(b.symbol));
        break;
      default:
        throw new Error(
          "Sort must be turnover, change, spread, funding or symbol.",
        );
    }
    return rows.slice(0, limit);
  }

  async book(category: Category, input?: string, limit = 20, amount = 0) {
    const symbol = symbolOf(category, input);
    const [response, instruments] = await Promise.all([
      this.client.getOrderBook({
        category,
        symbol,
        limit: String(amount > 0 ? 200 : limit),
      }),
      this.client.getInstruments({ category, symbol }),
    ]);
    const book = dataOf(response);
    const instrument = dataOf(instruments)[0];
    if (!instrument) throw new Error("Unknown Bitget market: " + symbol);
    const inverse = category === "COIN-FUTURES";

    const convert = (levels: string[][], descending: boolean) => {
      let cumulative = 0;
      return levels
        .map((level) => ({ price: Number(level[0]), size: Number(level[1]) }))
        .sort((a, b) => (descending ? b.price - a.price : a.price - b.price))
        .map((level) => {
          cumulative += level.size;
          return { ...level, cumulative };
        });
    };
    const bids = convert(book.b, true);
    const asks = convert(book.a, false);
    const bestBid = bids[0]?.price ?? null;
    const bestAsk = asks[0]?.price ?? null;
    const mid =
      bestBid !== null && bestAsk !== null ? (bestBid + bestAsk) / 2 : null;
    const shownBids = bids.slice(0, limit);
    const shownAsks = asks.slice(0, limit);
    const bidSize = shownBids.reduce((sum, x) => sum + x.size, 0);
    const askSize = shownAsks.reduce((sum, x) => sum + x.size, 0);
    const estimate = (side: "buy" | "sell") => {
      let remaining = amount;
      let filled = 0;
      let weighted = 0;
      let weights = 0;
      for (const level of side === "buy" ? asks : bids) {
        if (remaining <= 0) break;
        const take = Math.min(remaining, level.size);
        filled += take;
        remaining -= take;
        const weight = inverse ? take / level.price : take;
        weighted += level.price * weight;
        weights += weight;
      }
      const averagePrice = weights > 0 ? weighted / weights : null;
      return {
        requested: amount,
        filled,
        averagePrice,
        differenceFromMidBps:
          averagePrice !== null && mid !== null
            ? (((side === "buy" ? 1 : -1) * (averagePrice - mid)) / mid) * 10000
            : null,
        complete: remaining <= 1e-12,
      };
    };

    return {
      environment: this.environment,
      category,
      symbol,
      time: new Date(Number(book.ts)).toISOString(),
      sizeUnit: inverse ? instrument.quoteCoin : instrument.baseCoin,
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
                .filter((x) => Math.abs(x.price - mid) <= (mid * band) / 100)
                .reduce((sum, x) => sum + x.size, 0),
        askSize:
          mid === null
            ? 0
            : asks
                .filter((x) => Math.abs(x.price - mid) <= (mid * band) / 100)
                .reduce((sum, x) => sum + x.size, 0),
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
    const duration = spec.minutes * 60000;
    const limit = checked(q.get("limit") ?? "100", "limit", 1, 1000);
    const start = q.has("start") ? timestamp(q.get("start")!) : undefined;
    const end = q.has("end") ? timestamp(q.get("end")!) : undefined;
    if (start !== undefined && end !== undefined && start >= end)
      throw new Error("Start must be before end.");
    const priceType = q.get("price-type") ?? "market";
    if (priceType !== "market" && priceType !== "mark" && priceType !== "index")
      throw new Error("Price type must be market, mark or index.");
    if (category === "SPOT" && priceType !== "market")
      throw new Error("Mark and index candles are available for Futures only.");
    const type =
      priceType === "mark"
        ? "MARK"
        : priceType === "index"
          ? "INDEX"
          : "MARKET";
    const now = Date.now();
    const upper = Math.min(end ?? now + 1, now + 1);
    const lower =
      start ?? (Math.floor((upper - 1) / duration) - limit - 1) * duration;
    const candles = new Map<number, Candle>();
    const latestNeeded =
      start !== undefined
        ? (Math.floor(lower / duration) + limit + 2) * duration
        : upper;
    let cursor = Math.min(upper, latestNeeded);
    let complete = false;

    const selected = () => {
      const filtered = [...candles.entries()]
        .sort(([a], [b]) => a - b)
        .filter(
          ([time, candle]) =>
            time >= lower &&
            time < upper &&
            (q.get("closed-only") !== "true" || candle.closed),
        );
      return start !== undefined
        ? filtered.slice(0, limit)
        : filtered.slice(-limit);
    };

    for (let page = 0; page < 20; page++) {
      const response = await this.client.getHistoryCandles({
        category,
        symbol,
        interval: spec.name,
        type,
        endTime: String(cursor),
        limit: "100",
      });
      const batch = dataOf(response);
      if (!batch.length) {
        complete = true;
        break;
      }
      let oldest = Infinity;
      for (const candle of batch) {
        const time = Number(candle[0]);
        oldest = Math.min(oldest, time);
        candles.set(time, {
          time: new Date(time).toISOString(),
          open: Number(candle[1]),
          high: Number(candle[2]),
          low: Number(candle[3]),
          close: Number(candle[4]),
          volume: Number(candle[5]),
          turnover: Number(candle[6]),
          closed: time + duration <= now,
        });
      }
      if (oldest <= lower) {
        complete = true;
        break;
      }
      if (start === undefined && selected().length >= limit) {
        complete = true;
        break;
      }
      if (oldest >= cursor)
        throw new Error("Bitget candle pagination did not move backwards.");
      cursor = oldest;
      await sleep(150);
      if (page === 19)
        throw new Error(
          "Too many candle requests. Reduce the requested limit.",
        );
    }

    const ordered = selected();
    const gaps: { after: string; before: string; missing: number }[] = [];
    for (let i = 1; i < ordered.length; i++) {
      const difference = ordered[i][0] - ordered[i - 1][0];
      if (difference > duration)
        gaps.push({
          after: ordered[i - 1][1].time,
          before: ordered[i][1].time,
          missing: Math.floor(difference / duration) - 1,
        });
    }
    const rows = ordered.map(([, candle]) => candle);
    return {
      environment: this.environment,
      category,
      symbol,
      interval,
      priceType,
      count: rows.length,
      reachedBoundary: complete,
      summary: rows.length
        ? {
            open: rows[0].open,
            close: rows[rows.length - 1].close,
            high: Math.max(...rows.map((x) => x.high)),
            low: Math.min(...rows.map((x) => x.low)),
            volume: rows.reduce((sum, x) => sum + x.volume, 0),
            changePercent: percent(rows[0].open, rows[rows.length - 1].close),
          }
        : null,
      gaps,
      candles: rows,
    };
  }

  async trades(category: Category, input?: string, limit = 50, minSize = 0) {
    const symbol = symbolOf(category, input);
    const response = await this.client.getFills({
      category,
      symbol,
      limit: String(limit),
    });
    const trades = dataOf(response)
      .map((fill) => ({
        id: fill.execId,
        time: new Date(Number(fill.ts)).toISOString(),
        side: fill.side,
        price: Number(fill.price),
        size: Number(fill.size),
      }))
      .filter((fill) => fill.size >= minSize)
      .sort((a, b) => a.time.localeCompare(b.time));
    const totalSize = trades.reduce((sum, x) => sum + x.size, 0);
    const priceSum = trades.reduce((sum, x) => sum + x.size * x.price, 0);
    return {
      environment: this.environment,
      category,
      symbol,
      count: trades.length,
      totalSize,
      buySize: trades
        .filter((x) => x.side === "buy")
        .reduce((sum, x) => sum + x.size, 0),
      sellSize: trades
        .filter((x) => x.side === "sell")
        .reduce((sum, x) => sum + x.size, 0),
      weightedAveragePrice:
        totalSize > 0 && category !== "COIN-FUTURES"
          ? priceSum / totalSize
          : null,
      trades,
    };
  }

  async funding(category: Category, input?: string, limit = 100) {
    const futures = futuresCategory(category);
    const symbol = symbolOf(category, input);
    const [currentResponse, tickerResponse, oiResponse] = await Promise.all([
      this.client.getCurrentFundingRate({ category: futures, symbol }),
      this.client.getTickers({ category, symbol }),
      this.client.getOpenInterest({ category: futures, symbol }),
    ]);
    const history = new Map<string, HistoryFundingRateV3>();
    let cursor: string | undefined;
    for (let page = 0; page < 20 && history.size < limit; page++) {
      const response = await this.client.getHistoryFundingRate({
        category: futures,
        symbol,
        limit: "100",
        ...(cursor ? { cursor } : {}),
      });
      const raw: unknown = dataOf(response);
      const list: unknown = Array.isArray(raw)
        ? raw
        : typeof raw === "object" && raw !== null && "resultList" in raw
          ? raw.resultList
          : undefined;
      if (!Array.isArray(list) || !list.every(isFunding))
        throw new Error("Unexpected Bitget funding history.");
      let added = 0;
      for (const item of list) {
        if (!history.has(item.fundingRateTimestamp)) {
          history.set(item.fundingRateTimestamp, item);
          added++;
        }
      }
      if (!list.length || added === 0) break;
      const returnedCursor =
        typeof raw === "object" &&
        raw !== null &&
        "cursor" in raw &&
        typeof raw.cursor === "string"
          ? raw.cursor
          : "";
      // Bitget paginates funding history by page number.
      const next = returnedCursor || String(page + 2);
      if (next === cursor) break;
      cursor = next;
      if (history.size < limit) await sleep(150);
    }
    const funding = [...history.values()]
      .sort(
        (a, b) =>
          Number(b.fundingRateTimestamp) - Number(a.fundingRateTimestamp),
      )
      .slice(0, limit)
      .map((item) => ({
        time: new Date(Number(item.fundingRateTimestamp)).toISOString(),
        symbol: item.symbol,
        fundingRate: Number(item.fundingRate),
      }));
    const current = dataOf(currentResponse).find((x) => x.symbol === symbol);
    const ticker = dataOf(tickerResponse)[0];
    const oi = dataOf(oiResponse).list.find((x) => x.symbol === symbol);
    return {
      environment: this.environment,
      category,
      symbol,
      currentFundingRate: num(current?.fundingRate),
      fundingIntervalHours: num(current?.fundingRateInterval),
      nextFundingTime: current?.nextUpdate
        ? new Date(Number(current.nextUpdate)).toISOString()
        : null,
      markPrice: num(ticker?.markPrice),
      indexPrice: num(ticker?.indexPrice),
      openInterest: num(oi?.openInterest),
      averageFundingRate: funding.length
        ? funding.reduce((sum, x) => sum + x.fundingRate, 0) / funding.length
        : null,
      funding,
    };
  }

  async compare(baseInput = "BTC", quoteInput = "USDT") {
    const base = baseInput.toUpperCase();
    const quote = quoteInput.toUpperCase();
    if (!/^[A-Z0-9]+$/.test(base) || !/^[A-Z0-9]+$/.test(quote))
      throw new Error("Use asset names such as BTC and USDT.");
    const requests: { category: Category; symbol: string }[] = [
      { category: "SPOT", symbol: base + quote },
      { category: "USDT-FUTURES", symbol: base + "USDT" },
      { category: "USDC-FUTURES", symbol: base + "PERP" },
      { category: "COIN-FUTURES", symbol: base + "USD_CM" },
    ];
    const results = await Promise.allSettled(
      requests.map(async ({ category, symbol }) => {
        const ticker = dataOf(
          await this.client.getTickers({ category, symbol }),
        ).find((x) => x.symbol === symbol);
        if (!ticker) throw new Error("Market not found");
        const bid = num(ticker.bid1Price);
        const ask = num(ticker.ask1Price);
        return {
          category,
          symbol,
          bid,
          ask,
          mid: bid !== null && ask !== null ? (bid + ask) / 2 : null,
          lastPrice: num(ticker.lastPrice),
          fundingRate: num(ticker.fundingRate),
          openInterest: num(ticker.openInterest),
        };
      }),
    );
    const spotResult = results[0];
    if (spotResult.status === "rejected") throw spotResult.reason;
    const spot = spotResult.value;
    const markets = results.flatMap((result, i) =>
      result.status === "fulfilled"
        ? [
            {
              ...result.value,
              differenceFromSpotPercent:
                i > 0 && spot.mid !== null && result.value.mid !== null
                  ? percent(spot.mid, result.value.mid)
                  : null,
            },
          ]
        : [],
    );
    const unavailable = results.flatMap((result, i) =>
      result.status === "rejected"
        ? [
            {
              ...requests[i],
              error: errorText(result.reason),
            },
          ]
        : [],
    );
    return {
      time: new Date().toISOString(),
      environment: this.environment,
      pair: base + "/" + quote,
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

const commands = ["markets", "book", "candles", "trades", "funding", "compare"];

async function read(
  data: BitgetMarketData,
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
        checked(q.get("limit") ?? "50", "limit", 1, 100),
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
        q.has("type") ? category : "USDT-FUTURES",
        symbol,
        checked(q.get("limit") ?? "100", "limit", 1, 1000),
      );
    case "compare":
      return data.compare(
        q.get("base") ?? "BTC",
        q.has("quote") && q.get("quote")!.toUpperCase() !== "ALL"
          ? q.get("quote")!
          : "USDT",
      );
    default:
      throw new Error("Unknown command: " + command);
  }
}

const page = [
  '<!doctype html><html lang="en-GB"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
  "<title>Bitget market data</title><style>body{font-family:system-ui,sans-serif;margin:2rem}table{border-collapse:collapse;width:100%}td,th{padding:.4rem;border-bottom:1px solid #ddd;text-align:right}pre{white-space:pre-wrap}</style>",
  "<h1>Bitget Spot and Futures market data</h1>",
  '<p><label>Market <select id="type"><option>spot</option><option>usdt-futures</option><option>usdc-futures</option><option>coin-futures</option></select></label> ',
  '<label>Quote <input id="quote" value="" placeholder="Default" size="5"></label> ',
  '<label>Search <input id="search"></label> <button id="refresh">Refresh</button></p>',
  '<p id="status" role="status"></p><div style="overflow:auto"><table id="markets"></table></div>',
  "<h2>Spot and perpetual Futures comparison</h2>",
  '<p><label>Base <input id="base" value="BTC" size="6"></label> <button id="compare">Compare</button></p><pre id="comparison"></pre>',
  "<script>",
  "const el=id=>document.getElementById(id);let busy=false;",
  'async function api(command,params){const r=await fetch("/api/"+command+"?"+new URLSearchParams(params));const d=await r.json();if(!r.ok)throw new Error(d.error);return d;}',
  'async function load(){if(busy)return;busy=true;try{const rows=await api("markets",{type:el("type").value,quote:el("quote").value,search:el("search").value});',
  'const cols=[["symbol","Symbol"],["pair","Pair"],["lastPrice","Last price"],["changePercent","Change %"],["turnover","Turnover"],["spreadBps","Spread bps"]];',
  'const tr=document.createElement("tr");for(const c of cols){const th=document.createElement("th");th.textContent=c[1];tr.append(th);}',
  'el("markets").replaceChildren(tr,...rows.map(row=>{const line=document.createElement("tr");for(const c of cols){const td=document.createElement("td");const v=row[c[0]];td.textContent=v===null?"n/a":typeof v==="number"?v.toLocaleString("en-GB",{maximumFractionDigits:6}):String(v);line.append(td);}return line;}));',
  'el("status").textContent="Updated "+new Date().toLocaleTimeString("en-GB");}catch(e){el("status").textContent=e.message;}finally{busy=false;}}',
  'async function compare(){try{el("comparison").textContent=JSON.stringify(await api("compare",{base:el("base").value,quote:el("quote").value}),null,2);}catch(e){el("comparison").textContent=e.message;}}',
  'el("refresh").onclick=load;el("type").onchange=load;el("compare").onclick=compare;',
  "load();compare();setInterval(load,30000);</script></html>",
].join("");

export async function serveBitgetMarketData(
  data: BitgetMarketData,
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
  "Usage: node bitget-market-data-api.mts <command> [options]",
  "Commands: markets, book, candles, trades, funding, compare, record, serve",
  "Options: --type spot|usdt-futures|usdc-futures|coin-futures --symbol SYMBOL",
  "         --quote USDT --search TEXT --sort turnover|change|spread|funding|symbol",
  "         --limit 20 --amount 0.5 --min-size 0 --min-turnover 10000",
  "         --interval 1h --start ISO --end ISO --closed-only",
  "         --price-type market|mark|index --base BTC --demo",
  "         --format json|csv --count 10 --seconds 60 --file data/bitget.jsonl --port 8787",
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
    "base",
    "format",
    "count",
    "seconds",
    "file",
    "port",
  ];
  const options: Record<string, { type: "string" | "boolean" }> = {
    help: { type: "boolean" },
    demo: { type: "boolean" },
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
    if (value !== undefined && key !== "demo") q.set(key, String(value));
  }
  const data = new BitgetMarketData(values.demo === true);

  if (command === "serve" || command === "record") {
    const controller = new AbortController();
    const stop = () => controller.abort();
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    try {
      if (command === "serve") {
        const server = await serveBitgetMarketData(
          data,
          checked(q.get("port") ?? "8787", "port", 0, 65535),
        );
        const address = server.address();
        if (address && typeof address === "object")
          console.error("Bitget dashboard: http://127.0.0.1:" + address.port);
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
      const file = q.get("file") ?? "data/bitget-market-data.jsonl";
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
  /^bitget-market-data-api[.](ts|mts|js|mjs)$/.test(
    path.basename(process.argv[1] ?? ""),
  )
) {
  main().catch((error: unknown) => {
    console.error(errorText(error));
    process.exitCode = 1;
  });
}
