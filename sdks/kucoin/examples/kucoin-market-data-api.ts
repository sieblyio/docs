import { appendFile, mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
  FuturesClient,
  SpotClient,
  type APISuccessResponse,
  type FuturesHistoricFundingRate,
  type FuturesSymbolInfo,
  type GetSpotKlinesRequest,
  type MarketTradeDetail,
} from "kucoin-api";

export type MarketType = "spot" | "futures";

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

interface Trade {
  id: string;
  time: string;
  side: string;
  price: number;
  size: number;
  baseSize: number;
}

interface Market {
  type: MarketType;
  symbol: string;
  pair: string;
  base: string;
  quote: string;
  lastPrice: number | null;
  changePercent: number | null;
  turnover: number | null;
  spreadBps: number | null;
  fundingRate: number | null;
  openInterestContracts: number | null;
}

const intervals: Record<
  string,
  { minutes: number; spot: GetSpotKlinesRequest["type"] }
> = {
  "1m": { minutes: 1, spot: "1min" },
  "5m": { minutes: 5, spot: "5min" },
  "15m": { minutes: 15, spot: "15min" },
  "30m": { minutes: 30, spot: "30min" },
  "1h": { minutes: 60, spot: "1hour" },
  "4h": { minutes: 240, spot: "4hour" },
  "8h": { minutes: 480, spot: "8hour" },
  "1d": { minutes: 1440, spot: "1day" },
};

function normalise(asset: string): string {
  const value = asset.toUpperCase();
  return value === "XBT" ? "BTC" : value === "XDG" ? "DOGE" : value;
}

function marketType(value: string): MarketType {
  if (value !== "spot" && value !== "futures")
    throw new Error("Type must be spot or futures.");
  return value;
}

function numeric(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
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

function intervalOf(value: string) {
  if (!Object.hasOwn(intervals, value))
    throw new Error(
      "Interval must be one of " + Object.keys(intervals).join(", ") + ".",
    );
  return intervals[value];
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

function futuresAsset(asset: string): string {
  const value = asset.toUpperCase();
  return value === "BTC" ? "XBT" : value === "DOGE" ? "XDG" : value;
}

function pair(input: string): [string, string] {
  const parts = input.toUpperCase().replaceAll("/", "-").split("-");
  if (parts.length !== 2 || parts.some((part) => !/^[A-Z0-9]+$/.test(part)))
    throw new Error("Use a pair such as BTC-USDT or BTC/USDT.");
  return [parts[0], parts[1]];
}

function symbolOf(type: MarketType, input?: string): string {
  if (!input) return type === "spot" ? "BTC-USDT" : "XBTUSDTM";
  const value = input.toUpperCase();
  if (type === "spot") return pair(value).join("-");
  if (value.includes("-") || value.includes("/")) {
    const [base, quote] = pair(value);
    return futuresAsset(base) + futuresAsset(quote) + "M";
  }
  if (!/^[A-Z0-9]+$/.test(value))
    throw new Error("Use a Futures symbol such as XBTUSDTM or XBTUSDM.");
  return value;
}

function dataOf<T>(response: APISuccessResponse<T>): T {
  if (response.code !== "200000" || response.data == null)
    throw new Error("KuCoin returned no data (code " + response.code + ").");
  return response.data;
}

function spread(bid: number | null, ask: number | null): number | null {
  if (bid === null || ask === null || bid <= 0 || ask <= 0) return null;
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

function toBase(
  contract: FuturesSymbolInfo | undefined,
  size: number,
  price: number,
): number {
  if (!contract) return size;
  const multiplier = Math.abs(contract.multiplier);
  if (contract.isInverse) return price > 0 ? (size * multiplier) / price : 0;
  return size * multiplier;
}

function isMarketTrade(value: unknown): value is MarketTradeDetail {
  if (typeof value !== "object" || value === null) return false;
  return (
    "sequence" in value &&
    typeof value.sequence === "number" &&
    "tradeId" in value &&
    typeof value.tradeId === "string" &&
    "takerOrderId" in value &&
    typeof value.takerOrderId === "string" &&
    "makerOrderId" in value &&
    typeof value.makerOrderId === "string" &&
    "price" in value &&
    typeof value.price === "string" &&
    "size" in value &&
    typeof value.size === "number" &&
    "side" in value &&
    typeof value.side === "string" &&
    "ts" in value &&
    typeof value.ts === "number"
  );
}

export class KuCoinMarketData {
  private readonly spot = new SpotClient({}, { timeout: 10_000 });
  private readonly futures = new FuturesClient({}, { timeout: 10_000 });

  async markets(q: URLSearchParams): Promise<Market[]> {
    const type = marketType(q.get("type") ?? "spot");
    const quote = normalise(q.get("quote") ?? "USDT");
    const search = q.get("search") ? normalise(q.get("search")!) : undefined;
    const limit = checked(q.get("limit") ?? "20", "limit", 1, 2000);
    const sort = q.get("sort") ?? "turnover";
    const minTurnover = checked(
      q.get("min-turnover") ?? "0",
      "min-turnover",
      0,
      Number.MAX_SAFE_INTEGER,
      false,
    );
    let rows: Market[];

    if (type === "spot") {
      const [symbolResponse, tickerResponse] = await Promise.all([
        this.spot.getSymbols(),
        this.spot.getTickers(),
      ]);
      const tickers = new Map(
        dataOf(tickerResponse).ticker.map((ticker) => [ticker.symbol, ticker]),
      );
      rows = dataOf(symbolResponse).flatMap((symbol) => {
        const ticker = tickers.get(symbol.symbol);
        if (!ticker || !symbol.enableTrading) return [];
        const base = normalise(symbol.baseCurrency);
        const quoteAsset = normalise(symbol.quoteCurrency);
        const change = numeric(ticker.changeRate);
        return [
          {
            type,
            symbol: symbol.symbol,
            pair: base + "/" + quoteAsset,
            base,
            quote: quoteAsset,
            lastPrice: numeric(ticker.last),
            changePercent: change === null ? null : change * 100,
            turnover: numeric(ticker.volValue),
            spreadBps: spread(numeric(ticker.buy), numeric(ticker.sell)),
            fundingRate: null,
            openInterestContracts: null,
          },
        ];
      });
    } else {
      const [contracts, tickersResponse] = await Promise.all([
        this.futures.getSymbols(),
        this.futures.getTickers(),
      ]);
      const tickers = new Map(
        dataOf(tickersResponse).map((ticker) => [ticker.symbol, ticker]),
      );
      rows = dataOf(contracts).flatMap((contract) => {
        if (contract.status !== "Open") return [];
        const ticker = tickers.get(contract.symbol);
        const base = normalise(contract.baseCurrency);
        const quoteAsset = normalise(contract.quoteCurrency);
        const change = numeric(contract.priceChgPct);
        return [
          {
            type,
            symbol: contract.symbol,
            pair: base + "/" + quoteAsset,
            base,
            quote: quoteAsset,
            lastPrice: numeric(contract.lastTradePrice),
            changePercent: change === null ? null : change * 100,
            turnover: numeric(contract.turnoverOf24h),
            spreadBps: spread(
              numeric(ticker?.bestBidPrice),
              numeric(ticker?.bestAskPrice),
            ),
            fundingRate: numeric(contract.fundingFeeRate),
            openInterestContracts: numeric(contract.openInterest),
          },
        ];
      });
    }

    rows = rows.filter(
      (row) =>
        (quote === "ALL" || row.quote === quote) &&
        (!search ||
          row.pair.includes(search) ||
          normalise(row.symbol).includes(search) ||
          row.symbol
            .replaceAll("XBT", "BTC")
            .replaceAll("XDG", "DOGE")
            .includes(search)) &&
        (minTurnover === 0 || (row.turnover ?? 0) >= minTurnover),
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
    else if (sort === "funding")
      rows.sort(
        (a, b) => Math.abs(b.fundingRate ?? 0) - Math.abs(a.fundingRate ?? 0),
      );
    else if (sort === "symbol")
      rows.sort((a, b) => a.symbol.localeCompare(b.symbol));
    else
      throw new Error(
        "Sort must be turnover, change, spread, funding or symbol.",
      );
    return rows.slice(0, limit);
  }

  private async contract(symbol: string): Promise<FuturesSymbolInfo> {
    return dataOf(await this.futures.getSymbol({ symbol }));
  }

  async rules(type: MarketType, input?: string) {
    const symbol = symbolOf(type, input);
    if (type === "spot") {
      const info = dataOf(await this.spot.getSymbol({ symbol }));
      return {
        type,
        symbol: info.symbol,
        base: info.baseCurrency,
        quote: info.quoteCurrency,
        tradingEnabled: info.enableTrading,
        marginEnabled: info.isMarginEnabled,
        priceIncrement: info.priceIncrement,
        quantityIncrement: info.baseIncrement,
        minimumQuantity: info.baseMinSize,
        maximumQuantity: info.baseMaxSize,
        minimumQuoteAmount: info.quoteMinSize,
        minimumFunds: info.minFunds,
      };
    }
    const info = await this.contract(symbol);
    return {
      type,
      symbol: info.symbol,
      base: normalise(info.baseCurrency),
      quote: normalise(info.quoteCurrency),
      settlementCurrency: normalise(info.settleCurrency),
      status: info.status,
      inverse: info.isInverse,
      contractMultiplier: Math.abs(info.multiplier),
      contractUnit: info.isInverse
        ? normalise(info.quoteCurrency)
        : normalise(info.baseCurrency),
      lotSize: info.lotSize,
      tickSize: info.tickSize,
      maximumOrderContracts: info.maxOrderQty,
      expiresAt:
        info.expireDate === null
          ? null
          : new Date(info.expireDate).toISOString(),
    };
  }

  async book(type: MarketType, input?: string, limit = 20, amount = 0) {
    const symbol = symbolOf(type, input);
    let raw: { bids: (string | number)[][]; asks: (string | number)[][] };
    let contract: FuturesSymbolInfo | undefined;
    let bookTime: number;
    const deep = limit > 20 || amount > 0;
    if (type === "spot") {
      const response = deep
        ? await this.spot.getOrderBookLevel100({ symbol })
        : await this.spot.getOrderBookLevel20({ symbol });
      const book = dataOf(response);
      raw = book;
      bookTime = book.time;
    } else {
      const [response, info] = await Promise.all([
        deep
          ? this.futures.getPartOrderBookLevel2Depth100({ symbol })
          : this.futures.getPartOrderBookLevel2Depth20({ symbol }),
        this.contract(symbol),
      ]);
      const book = dataOf(response);
      raw = book;
      bookTime = Math.floor(book.ts / 1_000_000);
      contract = info;
    }

    const convert = (levels: (string | number)[][], descending: boolean) => {
      let cumulative = 0;
      return levels
        .map((level) => {
          const price = Number(level[0]);
          const size = Number(level[1]);
          return { price, size, baseSize: toBase(contract, size, price) };
        })
        .sort((a, b) => (descending ? b.price - a.price : a.price - b.price))
        .map((level) => {
          cumulative += level.baseSize;
          return { ...level, cumulativeBaseSize: cumulative };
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
    const bidSize = shownBids.reduce((sum, level) => sum + level.baseSize, 0);
    const askSize = shownAsks.reduce((sum, level) => sum + level.baseSize, 0);

    // The requested amount is in the base asset for both market types.
    const estimate = (side: "buy" | "sell") => {
      let remaining = amount;
      let filled = 0;
      let cost = 0;
      for (const level of side === "buy" ? asks : bids) {
        if (remaining <= 0) break;
        const take = Math.min(remaining, level.baseSize);
        filled += take;
        remaining -= take;
        cost += level.price * take;
      }
      const averagePrice = filled > 0 ? cost / filled : null;
      return {
        requestedBase: amount,
        filledBase: filled,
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
            .reduce((sum, level) => sum + level.baseSize, 0);

    return {
      type,
      symbol,
      time: new Date(bookTime).toISOString(),
      sizeUnit: contract ? "contracts" : "base",
      inverse: contract?.isInverse ?? false,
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
        bidBaseSize: depth(bids, band),
        askBaseSize: depth(asks, band),
      })),
      bids: shownBids,
      asks: shownAsks,
      estimates:
        amount > 0 ? { buy: estimate("buy"), sell: estimate("sell") } : null,
    };
  }

  async candles(type: MarketType, q: URLSearchParams) {
    const symbol = symbolOf(type, q.get("symbol") ?? undefined);
    const interval = q.get("interval") ?? "1h";
    const spec = intervalOf(interval);
    const duration = spec.minutes * 60_000;
    const limit = checked(q.get("limit") ?? "100", "limit", 1, 2000);
    const closedOnly = q.get("closed-only") === "true";
    const now = Date.now();
    const start = q.has("start") ? timestamp(q.get("start")!) : undefined;
    const requestedEnd = q.has("end") ? timestamp(q.get("end")!) : undefined;
    if (
      start !== undefined &&
      requestedEnd !== undefined &&
      start >= requestedEnd
    )
      throw new Error("Start must be before end.");
    const endExclusive = Math.min(requestedEnd ?? now + 1, now + 1);
    const lower =
      start ??
      (Math.floor((endExclusive - 1) / duration) - limit - 1) * duration;
    const contract =
      type === "futures" ? await this.contract(symbol) : undefined;
    const candles = new Map<number, Candle>();
    const pageSize = type === "spot" ? 500 : 150;
    const span = pageSize * duration;

    const fetchPage = async (from: number, to: number) => {
      if (type === "spot") {
        const response = dataOf(
          await this.spot.getKlines({
            symbol,
            type: spec.spot,
            startAt: Math.ceil(from / 1000),
            endAt: Math.floor((to - 1) / 1000),
          }),
        );
        for (const [t, open, close, high, low, volume, turnover] of response) {
          const time = Number(t) * 1000;
          candles.set(time, {
            time: new Date(time).toISOString(),
            open: Number(open),
            high: Number(high),
            low: Number(low),
            close: Number(close),
            volume: Number(volume),
            turnover: Number(turnover),
            closed: time + duration <= now,
          });
        }
      } else {
        const response = dataOf(
          await this.futures.getKlines({
            symbol,
            granularity: spec.minutes,
            from,
            to: to - 1,
          }),
        );
        for (const candle of response) {
          const [time, open, high, low, close, volume, turnover] = candle;
          candles.set(time, {
            time: new Date(time).toISOString(),
            open: Number(open),
            high: Number(high),
            low: Number(low),
            close: Number(close),
            volume: Number(volume),
            turnover: Number(turnover),
            closed: time + duration <= now,
          });
        }
      }
    };

    const selected = () => {
      const filtered = [...candles.entries()]
        .sort(([a], [b]) => a - b)
        .filter(
          ([time, candle]) =>
            time >= lower &&
            time < endExclusive &&
            (!closedOnly || candle.closed),
        );
      return start !== undefined
        ? filtered.slice(0, limit)
        : filtered.slice(-limit);
    };

    if (start !== undefined) {
      let cursor = lower;
      for (let page = 0; cursor < endExclusive; page++) {
        if (page >= 20)
          throw new Error(
            "The date range is too large. Split it into smaller ranges.",
          );
        const next = Math.min(endExclusive, cursor + span);
        await fetchPage(cursor, next);
        if (selected().length >= limit) break;
        cursor = next;
        if (cursor < endExclusive) await sleep(120);
      }
    } else {
      let cursor = endExclusive;
      for (let page = 0; cursor > lower; page++) {
        if (page >= 20)
          throw new Error(
            "The date range is too large. Split it into smaller ranges.",
          );
        const previous = Math.max(lower, cursor - span);
        await fetchPage(previous, cursor);
        if (selected().length >= limit) break;
        cursor = previous;
        if (cursor > lower) await sleep(120);
      }
    }

    const ordered = selected();
    const gaps: { after: string; before: string; missing: number }[] = [];
    for (let i = 1; i < ordered.length; i++) {
      const difference = ordered[i][0] - ordered[i - 1][0];
      if (difference > duration) {
        gaps.push({
          after: ordered[i - 1][1].time,
          before: ordered[i][1].time,
          missing: Math.floor(difference / duration) - 1,
        });
      }
    }
    const rows = ordered.map(([, candle]) => candle);
    return {
      type,
      symbol,
      interval,
      volumeUnit: contract ? "contracts" : "base",
      count: rows.length,
      summary: rows.length
        ? {
            open: rows[0].open,
            close: rows[rows.length - 1].close,
            high: Math.max(...rows.map((row) => row.high)),
            low: Math.min(...rows.map((row) => row.low)),
            volume: rows.reduce((sum, row) => sum + row.volume, 0),
            turnover: rows.reduce((sum, row) => sum + row.turnover, 0),
            changePercent: percent(rows[0].open, rows[rows.length - 1].close),
          }
        : null,
      gaps,
      candles: rows,
    };
  }

  async trades(type: MarketType, input?: string, minValue = 0, limit = 100) {
    const symbol = symbolOf(type, input);
    let rows: Trade[];
    if (type === "spot") {
      const response = dataOf(await this.spot.getTradeHistories({ symbol }));
      rows = response.map((trade) => ({
        id: trade.sequence,
        time: new Date(
          Math.floor(Number(trade.time) / 1_000_000),
        ).toISOString(),
        side: trade.side,
        price: Number(trade.price),
        size: Number(trade.size),
        baseSize: Number(trade.size),
      }));
    } else {
      const [response, contract] = await Promise.all([
        this.futures.getMarketTrades({ symbol }),
        this.contract(symbol),
      ]);
      // The Futures trades endpoint returns an array of public trades.
      const futuresTrades: unknown = dataOf(response);
      if (!Array.isArray(futuresTrades) || !futuresTrades.every(isMarketTrade))
        throw new Error("Unexpected KuCoin Futures trades.");
      rows = futuresTrades.map((trade) => ({
        id: trade.tradeId,
        time: new Date(Math.floor(Number(trade.ts) / 1_000_000)).toISOString(),
        side: trade.side,
        price: Number(trade.price),
        size: Number(trade.size),
        baseSize: toBase(contract, Number(trade.size), Number(trade.price)),
      }));
    }
    rows = rows
      .filter((trade) => trade.price * trade.baseSize >= minValue)
      .sort((a, b) => a.time.localeCompare(b.time))
      .slice(-limit);
    const baseVolume = rows.reduce((sum, trade) => sum + trade.baseSize, 0);
    const quoteVolume = rows.reduce(
      (sum, trade) => sum + trade.price * trade.baseSize,
      0,
    );
    return {
      type,
      symbol,
      sizeUnit: type === "futures" ? "contracts" : "base",
      count: rows.length,
      baseVolume,
      quoteVolume,
      weightedAveragePrice: baseVolume > 0 ? quoteVolume / baseVolume : null,
      buyBaseVolume: rows
        .filter((trade) => trade.side === "buy")
        .reduce((sum, trade) => sum + trade.baseSize, 0),
      sellBaseVolume: rows
        .filter((trade) => trade.side === "sell")
        .reduce((sum, trade) => sum + trade.baseSize, 0),
      trades: rows,
    };
  }

  async funding(input = "XBTUSDTM", limit = 100) {
    const symbol = symbolOf("futures", input);
    const now = Date.now();
    const from = now - 90 * 86_400_000;
    const [contract, current] = await Promise.all([
      this.contract(symbol),
      this.futures.getFundingRate({ symbol }),
    ]);
    const history = new Map<number, FuturesHistoricFundingRate>();
    let to = now;
    for (let page = 0; page < 20 && to >= from; page++) {
      const batch = dataOf(
        await this.futures.getFundingRates({ symbol, from, to }),
      );
      if (!batch.length) break;
      for (const item of batch) history.set(item.timepoint, item);
      if (history.size >= limit || batch.length < 100) break;
      const oldest = Math.min(...batch.map((item) => item.timepoint));
      if (oldest >= to) break;
      to = oldest - 1;
      await sleep(120);
    }
    const rows = [...history.values()]
      .sort((a, b) => b.timepoint - a.timepoint)
      .slice(0, limit)
      .map((item) => ({
        time: new Date(item.timepoint).toISOString(),
        symbol: item.symbol,
        fundingRate: item.fundingRate,
      }));
    const rate = dataOf(current);
    const openInterest = numeric(contract.openInterest);
    return {
      symbol,
      currentFundingRate: rate.value,
      fundingIntervalHours: rate.granularity / 3_600_000,
      nextFundingTime: new Date(rate.fundingTime).toISOString(),
      markPrice: contract.markPrice,
      indexPrice: contract.indexPrice,
      openInterestContracts: openInterest,
      openInterestBase:
        openInterest === null
          ? null
          : toBase(contract, openInterest, Number(contract.markPrice)),
      averageFundingRate: rows.length
        ? rows.reduce((sum, row) => sum + row.fundingRate, 0) / rows.length
        : null,
      sumFundingRate: rows.reduce((sum, row) => sum + row.fundingRate, 0),
      funding: rows,
    };
  }

  async compare(baseInput = "BTC", quoteInput = "USDT") {
    const base = normalise(baseInput);
    const quote = normalise(quoteInput);
    const input = pair(base + "-" + quote).join("-");
    const futuresSymbol = symbolOf("futures", input);
    const [spot, futures, contract] = await Promise.all([
      this.book("spot", input, 1),
      this.book("futures", futuresSymbol, 1),
      this.contract(futuresSymbol),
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
      markPrice: contract.markPrice,
      indexPrice: contract.indexPrice,
      fundingRate: contract.fundingFeeRate,
      openInterestContracts: numeric(contract.openInterest),
    };
  }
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
  "rules",
  "book",
  "candles",
  "trades",
  "funding",
  "compare",
];

async function read(
  data: KuCoinMarketData,
  command: string,
  q: URLSearchParams,
): Promise<unknown> {
  const type = marketType(q.get("type") ?? "spot");
  const symbol = q.get("symbol") ?? undefined;
  switch (command) {
    case "markets":
      return data.markets(q);
    case "rules":
      return data.rules(type, symbol);
    case "book":
      return data.book(
        type,
        symbol,
        checked(q.get("limit") ?? "20", "limit", 1, 100),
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
    case "trades":
      return data.trades(
        type,
        symbol,
        checked(
          q.get("min-value") ?? "0",
          "min-value",
          0,
          Number.MAX_SAFE_INTEGER,
          false,
        ),
        checked(q.get("limit") ?? "100", "limit", 1, 100),
      );
    case "funding":
      return data.funding(
        symbol ?? "XBTUSDTM",
        checked(q.get("limit") ?? "100", "limit", 1, 1000),
      );
    case "compare":
      return data.compare(q.get("base") ?? "BTC", q.get("quote") ?? "USDT");
    default:
      throw new Error("Unknown command: " + command);
  }
}

const page = [
  '<!doctype html><html lang="en-GB"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
  "<title>KuCoin market data</title><style>body{font-family:system-ui,sans-serif;margin:2rem}table{border-collapse:collapse;width:100%}td,th{padding:.4rem;border-bottom:1px solid #ddd;text-align:right}pre{white-space:pre-wrap}</style>",
  "<h1>KuCoin Spot and Futures market data</h1>",
  '<p><label>Market <select id="type"><option>spot</option><option>futures</option></select></label> ',
  '<label>Quote <input id="quote" value="USDT" size="5"></label> ',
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

export async function serveKuCoinMarketData(
  data: KuCoinMarketData,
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
  "Usage: node kucoin-market-data-api.mts <command> [options]",
  "Commands: markets, rules, book, candles, trades, funding, compare, record, serve",
  "Options: --type spot|futures --symbol SYMBOL --quote USDT --search TEXT",
  "         --sort turnover|change|spread|funding|symbol --limit 20 --amount 0.5",
  "         --min-turnover 10000 --min-value 1000",
  "         --interval 1h --start ISO --end ISO --closed-only --base BTC",
  "         --format json|csv --count 10 --seconds 60 --file data/kucoin.jsonl --port 8787",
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
    "min-value",
    "min-turnover",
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
  const data = new KuCoinMarketData();

  if (command === "serve" || command === "record") {
    const controller = new AbortController();
    const stop = () => controller.abort();
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    try {
      if (command === "serve") {
        const server = await serveKuCoinMarketData(
          data,
          checked(q.get("port") ?? "8787", "port", 0, 65535),
        );
        const address = server.address();
        if (address && typeof address === "object")
          console.error("KuCoin dashboard: http://127.0.0.1:" + address.port);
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
      const file = q.get("file") ?? "data/kucoin-market-data.jsonl";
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
            const row = await data.compare(base, q.get("quote") ?? "USDT");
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
  /^kucoin-market-data-api\.(ts|mts|js|mjs)$/.test(
    path.basename(process.argv[1] ?? ""),
  )
) {
  main().catch((error: unknown) => {
    console.error(errorText(error));
    process.exitCode = 1;
  });
}
