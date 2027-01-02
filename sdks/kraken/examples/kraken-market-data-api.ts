import { appendFile, mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
  DerivativesClient,
  SpotClient,
  type FuturesGetCandlesParams,
  type SpotGetOHLCParams,
  type SpotOHLCData,
  type SpotTradeData,
} from "@siebly/kraken-api";

export type MarketType = "spot" | "futures";

interface Candle {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  closed: boolean;
}

interface Trade {
  id: string;
  time: string;
  side: string;
  price: number;
  size: number;
}

const intervals = {
  "1m": { minutes: 1 },
  "5m": { minutes: 5 },
  "15m": { minutes: 15 },
  "30m": { minutes: 30 },
  "1h": { minutes: 60 },
  "4h": { minutes: 240 },
  "1d": { minutes: 1440 },
} as const;
type Interval = keyof typeof intervals;

function normalise(asset: string): string {
  const value = asset.toUpperCase();
  if (value === "XBT") return "BTC";
  if (value === "XDG") return "DOGE";
  return value;
}

function marketType(value: string): MarketType {
  if (value !== "spot" && value !== "futures")
    throw new Error("Type must be spot or futures.");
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
  ) {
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
  }
  return n;
}

function intervalOf(value: string): Interval {
  if (!Object.hasOwn(intervals, value))
    throw new Error(
      "Interval must be one of " + Object.keys(intervals).join(", ") + ".",
    );
  return value as Interval;
}

function timestamp(value: string): number {
  const n = Date.parse(value);
  if (!Number.isFinite(n))
    throw new Error(
      "Invalid date: " +
        value +
        ". Use an ISO timestamp such as 2026-12-01T00:00:00Z.",
    );
  return n;
}

function spread(bid: number | null, ask: number | null): number | null {
  if (!bid || !ask || bid <= 0 || ask <= 0) return null;
  return ((ask - bid) / ((ask + bid) / 2)) * 10_000;
}

function percent(from: number, to: number): number | null {
  return from > 0 ? ((to - from) / from) * 100 : null;
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null) {
    if ("message" in error && typeof error.message === "string")
      return error.message;
    try {
      return JSON.stringify(error) ?? "Unknown error";
    } catch {
      return "Unknown error";
    }
  }
  return String(error);
}

function first<T>(record: Record<string, T>, label: string): [string, T] {
  const entry = Object.entries(record)[0];
  if (!entry) throw new Error("Kraken returned no " + label + ".");
  return entry;
}

function resolveInput(type: MarketType, input?: string): string {
  if (!input) return type === "spot" ? "XBTUSD" : "PF_XBTUSD";
  let value = input.toUpperCase();
  if (type === "spot") {
    value = value.replace(/[/:]/g, "");
    if (value.startsWith("BTC")) value = "XBT" + value.slice(3);
    if (value.startsWith("DOGE")) value = "XDG" + value.slice(4);
    if (!/^[A-Z0-9.]+$/.test(value))
      throw new Error("Use a Spot pair such as BTC/USD or XBTUSD.");
  } else if (!/^[A-Z0-9]+_[A-Z0-9]+$/.test(value)) {
    throw new Error("Use a Futures symbol such as PF_XBTUSD or PI_XBTUSD.");
  }
  return value;
}

export class KrakenMarketData {
  private readonly spot = new SpotClient({}, { timeout: 10_000 });
  private readonly futures = new DerivativesClient({}, { timeout: 10_000 });

  async markets(q: URLSearchParams) {
    const type = marketType(q.get("type") ?? "spot");
    const quote = normalise(q.get("quote") ?? "USD");
    const search = q.get("search")?.toUpperCase().replaceAll("XBT", "BTC");
    const limit = checked(q.get("limit") ?? "20", "limit", 1, 2000);
    const sort = q.get("sort") ?? "turnover";

    let rows: {
      type: MarketType;
      symbol: string;
      pair: string;
      base: string;
      quote: string;
      lastPrice: number | null;
      changePercent: number | null;
      changePeriod: string;
      volume: number | null;
      turnover: number | null;
      spreadBps: number | null;
    }[];

    if (type === "spot") {
      const [pairs, tickers, assets] = await Promise.all([
        this.spot.getAssetPairs(),
        this.spot.getTicker(),
        this.spot.getAssetInfo(),
      ]);
      rows = Object.entries(pairs.result).flatMap(([id, pair]) => {
        const ticker = tickers.result[id];
        if (!ticker || pair.status !== "online" || pair.altname.includes("."))
          return [];
        const base = normalise(assets.result[pair.base]?.altname ?? pair.base);
        const quoteAsset = normalise(
          assets.result[pair.quote]?.altname ?? pair.quote,
        );
        const last = Number(ticker.c[0]);
        const volume = Number(ticker.v[1]);
        return [
          {
            type,
            symbol: pair.altname,
            pair: base + "/" + quoteAsset,
            base,
            quote: quoteAsset,
            lastPrice: last,
            changePercent: percent(Number(ticker.o), last),
            changePeriod: "since 00:00 UTC",
            volume,
            turnover: volume * Number(ticker.p[1]),
            spreadBps: spread(Number(ticker.b[0]), Number(ticker.a[0])),
          },
        ];
      });
    } else {
      const [instruments, tickers] = await Promise.all([
        this.futures.getInstruments(),
        this.futures.getTickers(),
      ]);
      const bySymbol = new Map(
        instruments.instruments.map((item) => [
          item.symbol.toUpperCase(),
          item,
        ]),
      );
      rows = tickers.tickers.flatMap((ticker) => {
        const instrument = bySymbol.get(ticker.symbol.toUpperCase());
        if (!instrument || !instrument.tradeable || ticker.suspended) return [];
        const [rawBase = "", rawQuote = ""] = (
          ticker.pair ??
          instrument.pair ??
          ""
        ).split(":");
        const base = normalise(instrument.base ?? rawBase);
        const quoteAsset = normalise(instrument.quote ?? rawQuote);
        return [
          {
            type,
            symbol: instrument.symbol.toUpperCase(),
            pair: base + "/" + quoteAsset,
            base,
            quote: quoteAsset,
            lastPrice: ticker.last ?? null,
            changePercent: ticker.change24h ?? null,
            changePeriod: "24 hours",
            volume: ticker.vol24h ?? null,
            turnover: ticker.volumeQuote ?? null,
            spreadBps: spread(ticker.bid ?? null, ticker.ask ?? null),
          },
        ];
      });
    }

    rows = rows.filter(
      (row) =>
        (quote === "ALL" || row.quote === quote) &&
        (!search ||
          row.pair.includes(search) ||
          normalise(row.symbol).replaceAll("XBT", "BTC").includes(search)),
    );
    if (sort === "turnover")
      rows.sort((a, b) => (b.turnover ?? 0) - (a.turnover ?? 0));
    else if (sort === "change")
      rows.sort(
        (a, b) =>
          (b.changePercent ?? -Infinity) - (a.changePercent ?? -Infinity),
      );
    else if (sort === "spread")
      rows.sort(
        (a, b) => (a.spreadBps ?? Infinity) - (b.spreadBps ?? Infinity),
      );
    else if (sort === "symbol")
      rows.sort((a, b) => a.symbol.localeCompare(b.symbol));
    else throw new Error("Sort must be turnover, change, spread or symbol.");
    return rows.slice(0, limit);
  }

  async book(type: MarketType, input?: string, limit = 20, amount = 0) {
    const symbol = resolveInput(type, input);
    let raw: { bids: (string | number)[][]; asks: (string | number)[][] };
    let resolved = symbol;
    let unit = "base";
    let inverse = false;
    if (type === "spot") {
      const response = await this.spot.getOrderBook({
        pair: symbol,
        count: Math.max(limit, amount > 0 ? 500 : limit),
      });
      [resolved, raw] = first(response.result, "order book");
    } else {
      const [response, instruments] = await Promise.all([
        this.futures.getOrderbook({ symbol }),
        this.futures.getInstruments(),
      ]);
      const instrument = instruments.instruments.find(
        (item) => item.symbol.toUpperCase() === symbol,
      );
      if (!instrument)
        throw new Error("Unknown Kraken Futures symbol: " + symbol);
      inverse = instrument.type === "futures_inverse";
      if (inverse) unit = "inverse contracts";
      raw = response.orderBook;
    }

    const convert = (levels: (string | number)[][], descending: boolean) => {
      let cumulative = 0;
      return levels
        .map((level) => ({ price: Number(level[0]), size: Number(level[1]) }))
        .sort((a, b) => (descending ? b.price - a.price : a.price - b.price))
        .map((level) => {
          cumulative += level.size;
          return { ...level, cumulative };
        });
    };
    const bids = convert(raw.bids, true);
    const asks = convert(raw.asks, false);
    const bestBid = bids[0]?.price ?? null;
    const bestAsk = asks[0]?.price ?? null;
    const mid =
      bestBid !== null && bestAsk !== null ? (bestBid + bestAsk) / 2 : null;
    const shownBids = bids.slice(0, limit);
    const shownAsks = asks.slice(0, limit);
    const bidSize = shownBids.reduce((sum, level) => sum + level.size, 0);
    const askSize = shownAsks.reduce((sum, level) => sum + level.size, 0);

    // Inverse liquidity is denominated in quote currency; weight inverse
    // estimates by base quantity for a meaningful average price.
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
            ? (((side === "buy" ? 1 : -1) * (averagePrice - mid)) / mid) *
              10_000
            : null,
        complete: remaining <= 1e-12,
      };
    };

    const depth = (levels: typeof bids, band: number) =>
      mid === null
        ? 0
        : levels
            .filter(
              (level) => Math.abs(level.price - mid) <= (mid * band) / 100,
            )
            .reduce((sum, level) => sum + level.size, 0);

    return {
      type,
      symbol: resolved,
      receivedAt: new Date().toISOString(),
      sizeUnit: unit,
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
        bidSize: depth(bids, band),
        askSize: depth(asks, band),
      })),
      bids: shownBids,
      asks: shownAsks,
      estimates:
        amount > 0 ? { buy: estimate("buy"), sell: estimate("sell") } : null,
    };
  }

  async candles(type: MarketType, q: URLSearchParams) {
    const symbol = resolveInput(type, q.get("symbol") ?? undefined);
    const interval = intervalOf(q.get("interval") ?? "1h");
    const minutes: NonNullable<SpotGetOHLCParams["interval"]> =
      intervals[interval].minutes;
    const duration = minutes * 60_000;
    const limit = checked(q.get("limit") ?? "100", "limit", 1, 2000);
    const start = q.has("start") ? timestamp(q.get("start")!) : undefined;
    const end = q.has("end") ? timestamp(q.get("end")!) : undefined;
    if (start !== undefined && end !== undefined && start >= end)
      throw new Error("Start must be before end.");
    const now = Date.now();
    const candles = new Map<number, Candle>();
    let resolved = symbol;

    if (type === "spot") {
      if (q.has("price-type") && q.get("price-type") !== "trade") {
        throw new Error(
          "Mark and index price candles are available only for Futures.",
        );
      }
      const response = await this.spot.getCandles({
        pair: symbol,
        interval: minutes,
        ...(start !== undefined ? { since: Math.floor(start / 1000) - 1 } : {}),
      });
      const entry = Object.entries(response.result).find(
        (item): item is [string, SpotOHLCData[]] => Array.isArray(item[1]),
      );
      if (!entry) throw new Error("Kraken returned no candles.");
      resolved = entry[0];
      entry[1].forEach((candle, index, all) => {
        const time = candle[0] * 1000;
        candles.set(time, {
          time: new Date(time).toISOString(),
          open: Number(candle[1]),
          high: Number(candle[2]),
          low: Number(candle[3]),
          close: Number(candle[4]),
          volume: Number(candle[6]),
          closed: index < all.length - 1,
        });
      });
    } else {
      const requested = q.get("price-type") ?? "trade";
      if (
        requested !== "trade" &&
        requested !== "mark" &&
        requested !== "spot"
      ) {
        throw new Error(
          "Price type must be trade, mark or spot (index price).",
        );
      }
      const to = Math.min(end ?? now, now);
      const from = start ?? to - limit * duration;
      let cursor = from;
      for (let page = 0; cursor < to; page++) {
        if (page >= 20)
          throw new Error(
            "The date range is too large. Split it into smaller ranges.",
          );
        const pageEnd = Math.min(to, cursor + 500 * duration);
        const response = await this.futures.getCandles({
          tickType: requested,
          symbol,
          resolution: interval,
          from: Math.floor(cursor / 1000),
          to: Math.floor(pageEnd / 1000),
        });
        for (const candle of response.candles) {
          candles.set(candle.time, {
            time: new Date(candle.time).toISOString(),
            open: Number(candle.open),
            high: Number(candle.high),
            low: Number(candle.low),
            close: Number(candle.close),
            volume: Number(candle.volume),
            closed: candle.time + duration <= now,
          });
        }
        if (end !== undefined || start !== undefined) {
          const selected = [...candles.keys()].filter(
            (time) => time >= from && time < to,
          ).length;
          if (selected >= limit) break;
        }
        cursor = pageEnd;
      }
    }

    const filtered = [...candles.entries()]
      .sort(([a], [b]) => a - b)
      .filter(
        ([time, candle]) =>
          (start === undefined || time >= start) &&
          (end === undefined || time < end) &&
          (q.get("closed-only") !== "true" || candle.closed),
      );
    const selected =
      start !== undefined ? filtered.slice(0, limit) : filtered.slice(-limit);
    const gaps: { after: string; before: string; missing: number }[] = [];
    for (let i = 1; i < selected.length; i++) {
      const difference = selected[i][0] - selected[i - 1][0];
      if (difference > duration) {
        gaps.push({
          after: selected[i - 1][1].time,
          before: selected[i][1].time,
          missing: Math.floor(difference / duration) - 1,
        });
      }
    }
    const rows = selected.map(([, candle]) => candle);
    return {
      type,
      symbol: resolved,
      interval,
      count: rows.length,
      summary: rows.length
        ? {
            open: rows[0].open,
            close: rows[rows.length - 1].close,
            high: Math.max(...rows.map((row) => row.high)),
            low: Math.min(...rows.map((row) => row.low)),
            volume: rows.reduce((sum, row) => sum + row.volume, 0),
            changePercent: percent(rows[0].open, rows[rows.length - 1].close),
          }
        : null,
      gaps,
      candles: rows,
    };
  }

  async trades(
    type: MarketType,
    input: string | undefined,
    pages: number,
    since?: string,
  ) {
    const symbol = resolveInput(type, input);
    const trades = new Map<string, Trade>();
    let cursor = since;
    let resolved = symbol;

    for (let page = 0; page < pages; page++) {
      let latest: string | undefined;
      let added = 0;
      if (type === "spot") {
        const response = await this.spot.getRecentTrades({
          pair: symbol,
          count: 1000,
          ...(cursor ? { since: cursor } : {}),
        });
        const entry = Object.entries(response.result).find(
          (item): item is [string, SpotTradeData[]] => Array.isArray(item[1]),
        );
        if (!entry) throw new Error("Kraken returned no trades.");
        resolved = entry[0];
        for (const trade of entry[1]) {
          const id = String(trade[6]);
          if (!trades.has(id)) {
            trades.set(id, {
              id,
              time: new Date(trade[2] * 1000).toISOString(),
              side:
                trade[3] === "b" ? "buy" : trade[3] === "s" ? "sell" : trade[3],
              price: Number(trade[0]),
              size: Number(trade[1]),
            });
            added++;
          }
        }
        latest = response.result.last;
      } else {
        const response = await this.futures.getTradeHistory({
          symbol,
          ...(cursor ? { lastTime: cursor } : {}),
        });
        for (const trade of response.history) {
          const id =
            trade.uid ??
            String(
              trade.trade_id ??
                trade.time + ":" + trade.price + ":" + trade.size,
            );
          if (!trades.has(id)) {
            trades.set(id, {
              id,
              time: new Date(trade.time).toISOString(),
              side: trade.side ?? "unknown",
              price: Number(trade.price),
              size: Number(trade.size ?? 0),
            });
            added++;
          }
        }
        latest = response.history.reduce<string | undefined>(
          (oldest, trade) =>
            !oldest || Date.parse(trade.time) < Date.parse(oldest)
              ? trade.time
              : oldest,
          undefined,
        );
      }
      if (!latest || latest === cursor || added === 0) break;
      cursor = latest;
    }

    const rows = [...trades.values()].sort((a, b) =>
      a.time.localeCompare(b.time),
    );
    const size = rows.reduce((sum, row) => sum + row.size, 0);
    const buy = rows
      .filter((row) => row.side === "buy")
      .reduce((sum, row) => sum + row.size, 0);
    const sell = rows
      .filter((row) => row.side === "sell")
      .reduce((sum, row) => sum + row.size, 0);
    return {
      type,
      symbol: resolved,
      count: rows.length,
      buyVolume: buy,
      sellVolume: sell,
      nextCursor: cursor ?? null,
      trades: rows,
      totalVolume: size,
    };
  }

  async funding(input = "PF_XBTUSD", limit = 100) {
    const symbol = resolveInput("futures", input);
    const [response, tickerResponse] = await Promise.all([
      this.futures.getHistoricalFundingRates({ symbol }),
      this.futures.getTicker({ symbol }),
    ]);
    const rows = response.rates
      .map((rate) => ({
        time: new Date(rate.timestamp).toISOString(),
        symbol,
        fundingRate: rate.fundingRate,
        relativeFundingRate: rate.relativeFundingRate,
      }))
      .sort((a, b) => b.time.localeCompare(a.time))
      .slice(0, limit);
    return {
      symbol,
      markPrice: tickerResponse.ticker.markPrice ?? null,
      indexPrice: tickerResponse.ticker.indexPrice ?? null,
      openInterest: tickerResponse.ticker.openInterest ?? null,
      averageRelativeFundingRate: rows.length
        ? rows.reduce((sum, row) => sum + row.relativeFundingRate, 0) /
          rows.length
        : null,
      funding: rows,
    };
  }

  async compare(baseInput = "BTC", quoteInput = "USD") {
    const base = normalise(baseInput);
    const quote = normalise(quoteInput);
    if (!/^[A-Z0-9]+$/.test(base) || !/^[A-Z0-9]+$/.test(quote))
      throw new Error("Use asset names such as BTC and USD.");
    const krakenBase = base === "BTC" ? "XBT" : base === "DOGE" ? "XDG" : base;
    const futuresSymbol = "PF_" + krakenBase + krakenSuffix(quote);
    const [spot, futures, ticker] = await Promise.all([
      this.book("spot", base + "/" + quote, 1),
      this.book("futures", futuresSymbol, 1),
      this.futures.getTicker({ symbol: futuresSymbol }),
    ]);
    return {
      time: new Date().toISOString(),
      pair: base + "/" + quote,
      spotSymbol: spot.symbol,
      futuresSymbol,
      spotMid: spot.mid,
      futuresMid: futures.mid,
      differencePercent:
        spot.mid !== null && futures.mid !== null
          ? percent(spot.mid, futures.mid)
          : null,
      markPrice: ticker.ticker.markPrice ?? null,
      openInterest: ticker.ticker.openInterest ?? null,
    };
  }

  async spreads(input?: string) {
    const symbol = resolveInput("spot", input);
    const response = await this.spot.getRecentSpreads({ pair: symbol });
    const entry = Object.entries(response.result).find((item) =>
      Array.isArray(item[1]),
    );
    if (!entry || !Array.isArray(entry[1]))
      throw new Error("Kraken returned no spreads.");
    const rows = entry[1].map(
      (
        item,
      ): {
        time: string;
        bid: number;
        ask: number;
        spreadBps: number | null;
      } => {
        if (!Array.isArray(item)) throw new Error("Unexpected spread data.");
        const [time, bid, ask] = item.map(Number);
        return {
          time: new Date(time * 1000).toISOString(),
          bid,
          ask,
          spreadBps: spread(bid, ask),
        };
      },
    );
    const values = rows.flatMap((row) =>
      row.spreadBps === null ? [] : [row.spreadBps],
    );
    return {
      symbol: entry[0],
      averageSpreadBps: values.length
        ? values.reduce((a, b) => a + b, 0) / values.length
        : null,
      maximumSpreadBps: values.length ? Math.max(...values) : null,
      spreads: rows,
    };
  }
}

function krakenSuffix(quote: string): string {
  return quote === "BTC" ? "XBT" : quote;
}

type Row = Record<string, unknown>;
const isRow = (value: unknown): value is Row =>
  typeof value === "object" && value !== null;

function csv(command: string, result: unknown): string {
  let values: unknown;
  if (command === "markets") values = result;
  else if (command === "compare") values = [result];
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
  "compare",
  "spreads",
];

async function read(
  data: KrakenMarketData,
  command: string,
  q: URLSearchParams,
): Promise<unknown> {
  const type = marketType(q.get("type") ?? "spot");
  const symbol = q.get("symbol") ?? undefined;
  switch (command) {
    case "markets":
      return data.markets(q);
    case "book":
      return data.book(
        type,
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
      return data.candles(type, q);
    case "trades": {
      const cursor = q.get("since") ?? undefined;
      if (cursor !== undefined) {
        if (type === "spot" && !/^\d+$/.test(cursor))
          throw new Error(
            "Spot since must be a cursor returned by a previous trades command.",
          );
        if (type === "futures") timestamp(cursor);
      }
      return data.trades(
        type,
        symbol,
        checked(q.get("pages") ?? "1", "pages", 1, 10),
        cursor,
      );
    }
    case "funding":
      return data.funding(
        symbol ?? "PF_XBTUSD",
        checked(q.get("limit") ?? "100", "limit", 1, 10000),
      );
    case "compare":
      return data.compare(q.get("base") ?? "BTC", q.get("quote") ?? "USD");
    case "spreads":
      return data.spreads(symbol);
    default:
      throw new Error("Unknown command: " + command);
  }
}

const page = [
  '<!doctype html><html lang="en-GB"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
  "<title>Kraken market data</title><style>body{font-family:system-ui,sans-serif;margin:2rem}table{border-collapse:collapse;width:100%}td,th{padding:.4rem;border-bottom:1px solid #ddd;text-align:right}pre{white-space:pre-wrap}</style>",
  "<h1>Kraken Spot and Futures market data</h1>",
  '<p><label>Market <select id="type"><option>spot</option><option>futures</option></select></label> ',
  '<label>Quote <input id="quote" value="USD" size="5"></label> ',
  '<label>Search <input id="search"></label> <button id="refresh">Refresh</button></p>',
  '<p id="status" role="status"></p><div style="overflow:auto"><table id="markets"></table></div>',
  "<h2>Spot and perpetual Futures comparison</h2>",
  '<p><label>Base <input id="base" value="BTC" size="6"></label> <button id="compare">Compare</button></p><pre id="comparison"></pre>',
  "<script>",
  "const el=id=>document.getElementById(id);let busy=false;",
  'async function api(command,params){const r=await fetch("/api/"+command+"?"+new URLSearchParams(params));const d=await r.json();if(!r.ok)throw new Error(d.error);return d;}',
  'async function load(){if(busy)return;busy=true;try{const rows=await api("markets",{type:el("type").value,quote:el("quote").value,search:el("search").value});',
  'const cols=[["symbol","Symbol"],["pair","Pair"],["lastPrice","Last price"],["changePercent","Change %"],["changePeriod","Period"],["turnover","Turnover"],["spreadBps","Spread bps"]];',
  'const tr=document.createElement("tr");for(const c of cols){const th=document.createElement("th");th.textContent=c[1];tr.append(th);}',
  'el("markets").replaceChildren(tr,...rows.map(row=>{const line=document.createElement("tr");for(const c of cols){const td=document.createElement("td");const v=row[c[0]];td.textContent=v===null?"n/a":typeof v==="number"?v.toLocaleString("en-GB",{maximumFractionDigits:6}):String(v);line.append(td);}return line;}));',
  'el("status").textContent="Updated "+new Date().toLocaleTimeString("en-GB");}catch(e){el("status").textContent=e.message;}finally{busy=false;}}',
  'async function compare(){try{el("comparison").textContent=JSON.stringify(await api("compare",{base:el("base").value,quote:el("quote").value}),null,2);}catch(e){el("comparison").textContent=e.message;}}',
  'el("refresh").onclick=load;el("type").onchange=load;el("compare").onclick=compare;',
  "load();compare();setInterval(load,30000);</script></html>",
].join("");

export async function serveKrakenMarketData(
  data: KrakenMarketData,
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
  "Usage: node kraken-market-data-api.mts <command> [options]",
  "Commands: markets, book, candles, trades, funding, compare, spreads, record, serve",
  "Options: --type spot|futures --symbol SYMBOL --quote USD --search TEXT",
  "         --sort turnover|change|spread|symbol --limit 20 --amount 0.5",
  "         --interval 1h --start ISO --end ISO --closed-only",
  "         --price-type trade|mark|spot --pages 1 --since CURSOR --base BTC",
  "         --format json|csv --count 10 --seconds 60 --file data/kraken.jsonl --port 8787",
].join("\n");

async function main() {
  const strings = [
    "type",
    "symbol",
    "quote",
    "search",
    "sort",
    "limit",
    "amount",
    "interval",
    "start",
    "end",
    "price-type",
    "pages",
    "since",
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
  const data = new KrakenMarketData();

  if (command === "serve" || command === "record") {
    const controller = new AbortController();
    const stop = () => controller.abort();
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    try {
      if (command === "serve") {
        const server = await serveKrakenMarketData(
          data,
          checked(q.get("port") ?? "8787", "port", 0, 65535),
        );
        const address = server.address();
        if (address && typeof address === "object")
          console.error("Kraken dashboard: http://127.0.0.1:" + address.port);
        if (!controller.signal.aborted) {
          await new Promise<void>((resolve) =>
            controller.signal.addEventListener("abort", () => resolve(), {
              once: true,
            }),
          );
        }
        server.close();
        server.closeAllConnections();
        return;
      }
      const count = checked(q.get("count") ?? "10", "count", 1, 10000);
      const seconds = checked(q.get("seconds") ?? "60", "seconds", 1, 86400);
      const file = q.get("file") ?? "data/kraken-market-data.jsonl";
      const bases = [
        ...new Set(
          (q.get("base") ?? "BTC,ETH,SOL")
            .split(",")
            .map((base) => base.trim())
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
            const row = await data.compare(base, q.get("quote") ?? "USD");
            await appendFile(file, JSON.stringify(row) + "\n", { mode: 0o600 });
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
  /^kraken-market-data-api\.(ts|mts|js|mjs)$/.test(
    path.basename(process.argv[1] ?? ""),
  )
) {
  main().catch((error: unknown) => {
    console.error(errorText(error));
    process.exitCode = 1;
  });
}
