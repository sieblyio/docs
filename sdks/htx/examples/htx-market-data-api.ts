import { appendFile, mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
  FuturesClient,
  SpotClient,
  type FuturesKlinePeriod,
  type FuturesTicker,
  type SpotTicker,
} from "@siebly/htx-api";

export type MarketType = "spot" | "swap";

export interface CandleRow {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  baseVolume: number;
  quoteTurnover: number | null;
  trades: number;
  closed: boolean;
}

const periods = {
  "1min": 60,
  "5min": 300,
  "15min": 900,
  "30min": 1_800,
  "60min": 3_600,
  "4hour": 14_400,
  "1day": 86_400,
} satisfies Partial<Record<FuturesKlinePeriod, number>>;
type Period = keyof typeof periods;

function number(
  value: string,
  name: string,
  min: number,
  max: number,
  whole = false,
): number {
  const n = value.trim() === "" ? NaN : Number(value);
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

export function marketType(value: string): MarketType {
  if (value !== "spot" && value !== "swap")
    throw new Error("Market type must be spot or swap.");
  return value;
}

function marketSymbol(type: MarketType, value?: string): string {
  const symbol = value ?? (type === "spot" ? "btcusdt" : "BTC-USDT");
  if (type === "spot") {
    const clean = symbol.replace("/", "").toLowerCase();
    if (!/^[a-z0-9]+$/.test(clean))
      throw new Error("Use a Spot symbol such as btcusdt.");
    return clean;
  }
  const clean = symbol.toUpperCase();
  if (!/^[A-Z0-9]+-[A-Z0-9]+$/.test(clean))
    throw new Error("Use a perpetual swap symbol such as BTC-USDT.");
  return clean;
}

function period(value: string): Period {
  if (!Object.hasOwn(periods, value))
    throw new Error(
      "Interval must be one of " + Object.keys(periods).join(", ") + ".",
    );
  return value as Period;
}

function change(open: number, close: number): number | null {
  return open > 0 ? ((close - open) / open) * 100 : null;
}

function spreadBps(bid: number | null, ask: number | null): number | null {
  if (bid === null || ask === null || bid <= 0 || ask <= 0) return null;
  return ((ask - bid) / ((ask + bid) / 2)) * 10_000;
}

interface BookResult {
  side: "buy" | "sell";
  requestedBase: number;
  filledBase: number;
  quoteValue: number;
  averagePrice: number | null;
  worstPrice: number | null;
  differenceFromMidBps: number | null;
  complete: boolean;
}

export class HtxMarketData {
  private readonly spot = new SpotClient({}, { timeout: 10_000 });
  private readonly futures = new FuturesClient({}, { timeout: 10_000 });

  async markets(options: {
    type: MarketType;
    quote?: string;
    search?: string;
    minTurnover?: number;
    sort?: string;
    limit?: number;
  }) {
    const { type } = options;
    let rows;
    if (type === "spot") {
      const [symbols, tickers] = await Promise.all([
        this.spot.getTradingSymbols(),
        this.spot.getTickers(),
      ]);
      const bySymbol = new Map<string, SpotTicker>(
        tickers.data.map((ticker) => [ticker.symbol, ticker]),
      );
      rows = symbols.data.flatMap((symbol) => {
        const ticker = bySymbol.get(symbol.sc);
        if (!ticker || symbol.state !== "online") return [];
        return [
          {
            type,
            symbol: symbol.sc,
            base: symbol.bc.toUpperCase(),
            quote: symbol.qc.toUpperCase(),
            lastPrice: ticker.close,
            change24hPercent: change(ticker.open, ticker.close),
            high24h: ticker.high,
            low24h: ticker.low,
            baseVolume24h: ticker.amount,
            quoteTurnover24h: ticker.vol,
            trades24h: ticker.count,
            spreadBps: spreadBps(ticker.bid, ticker.ask),
          },
        ];
      });
    } else {
      const [contracts, tickers] = await Promise.all([
        this.futures.getLinearSwapContractInfo({ business_type: "swap" }),
        this.futures.getLinearSwapTickers({ business_type: "swap" }),
      ]);
      const byContract = new Map<string, FuturesTicker>();
      for (const ticker of tickers.ticks) {
        if (ticker.contract_code) byContract.set(ticker.contract_code, ticker);
      }
      rows = contracts.data.flatMap((contract) => {
        const ticker = byContract.get(contract.contract_code);
        if (!ticker || contract.contract_status !== 1) return [];
        const [base = contract.symbol, quote = ""] =
          contract.contract_code.split("-");
        return [
          {
            type,
            symbol: contract.contract_code,
            base,
            quote,
            lastPrice: Number(ticker.close),
            change24hPercent: change(Number(ticker.open), Number(ticker.close)),
            high24h: Number(ticker.high),
            low24h: Number(ticker.low),
            baseVolume24h: Number(ticker.amount),
            quoteTurnover24h: Number(ticker.vol),
            trades24h: ticker.count,
            spreadBps: spreadBps(
              ticker.bid?.[0] ?? null,
              ticker.ask?.[0] ?? null,
            ),
          },
        ];
      });
    }
    const search = options.search?.toUpperCase();
    rows = rows.filter(
      (row) =>
        (!options.quote || row.quote === options.quote.toUpperCase()) &&
        (!search || row.symbol.toUpperCase().includes(search)) &&
        row.quoteTurnover24h >= (options.minTurnover ?? 0),
    );
    const sort = options.sort ?? "turnover";
    if (sort === "turnover")
      rows.sort((a, b) => b.quoteTurnover24h - a.quoteTurnover24h);
    else if (sort === "change")
      rows.sort(
        (a, b) =>
          (b.change24hPercent ?? -Infinity) - (a.change24hPercent ?? -Infinity),
      );
    else if (sort === "losers")
      rows.sort(
        (a, b) =>
          (a.change24hPercent ?? Infinity) - (b.change24hPercent ?? Infinity),
      );
    else if (sort === "spread")
      rows.sort(
        (a, b) => (a.spreadBps ?? Infinity) - (b.spreadBps ?? Infinity),
      );
    else if (sort === "symbol")
      rows.sort((a, b) => a.symbol.localeCompare(b.symbol));
    else
      throw new Error(
        "Sort must be turnover, change, losers, spread or symbol.",
      );
    return rows.slice(0, options.limit ?? 20);
  }

  private async contract(symbol: string) {
    const response = await this.futures.getLinearSwapContractInfo({
      contract_code: symbol,
    });
    const contract = response.data.find(
      (item) => item.contract_code === symbol,
    );
    if (!contract)
      throw new Error("HTX returned no contract for " + symbol + ".");
    return contract;
  }

  async book(type: MarketType, input?: string, limit = 20, baseAmount = 0) {
    const symbol = marketSymbol(type, input);
    let raw: { bids: number[][]; asks: number[][]; ts?: number };
    let multiplier = 1;
    if (type === "spot") {
      raw = (await this.spot.getMarketDepth({ symbol, type: "step0" })).tick;
    } else {
      const [response, contract] = await Promise.all([
        this.futures.getLinearSwapMarketDepth({
          contract_code: symbol,
          type: "step0",
        }),
        this.contract(symbol),
      ]);
      raw = response.tick;
      multiplier = Number(contract.contract_size);
    }
    // Read the full returned book for estimates; limit only the displayed levels.
    const convert = (levels: number[][]) => {
      let cumulativeBase = 0;
      return levels.map(([price, quantity]) => {
        const base = quantity * multiplier;
        cumulativeBase += base;
        return {
          price,
          quantity,
          base,
          quoteValue: price * base,
          cumulativeBase,
        };
      });
    };
    const bids = convert(raw.bids);
    const asks = convert(raw.asks);
    const bestBid = bids[0]?.price ?? null;
    const bestAsk = asks[0]?.price ?? null;
    const mid =
      bestBid !== null && bestAsk !== null ? (bestBid + bestAsk) / 2 : null;
    const shownBids = bids.slice(0, limit);
    const shownAsks = asks.slice(0, limit);
    const bidBase = shownBids.reduce((sum, level) => sum + level.base, 0);
    const askBase = shownAsks.reduce((sum, level) => sum + level.base, 0);

    const estimate = (side: "buy" | "sell"): BookResult => {
      let filledBase = 0;
      let quoteValue = 0;
      let worstPrice: number | null = null;
      for (const level of side === "buy" ? asks : bids) {
        if (filledBase >= baseAmount) break;
        const take = Math.min(level.base, baseAmount - filledBase);
        filledBase += take;
        quoteValue += take * level.price;
        worstPrice = level.price;
      }
      const averagePrice = filledBase > 0 ? quoteValue / filledBase : null;
      return {
        side,
        requestedBase: baseAmount,
        filledBase,
        quoteValue,
        averagePrice,
        worstPrice,
        differenceFromMidBps:
          averagePrice !== null && mid !== null
            ? ((side === "buy" ? averagePrice - mid : mid - averagePrice) /
                mid) *
              10_000
            : null,
        complete: filledBase >= baseAmount - 1e-12,
      };
    };

    const within = (levels: typeof bids, percent: number) =>
      mid === null
        ? 0
        : levels
            .filter(
              (level) => Math.abs(level.price - mid) / mid <= percent / 100,
            )
            .reduce((sum, level) => sum + level.quoteValue, 0);

    return {
      type,
      symbol,
      time: new Date(raw.ts ?? Date.now()).toISOString(),
      quantityUnit: type === "spot" ? "base" : "contracts",
      basePerUnit: multiplier,
      bestBid,
      bestAsk,
      mid,
      spreadBps: spreadBps(bestBid, bestAsk),
      imbalance:
        bidBase + askBase > 0
          ? (bidBase - askBase) / (bidBase + askBase)
          : null,
      depth: [0.1, 0.5, 1].map((percent) => ({
        percent,
        bidQuoteValue: within(bids, percent),
        askQuoteValue: within(asks, percent),
      })),
      bids: shownBids,
      asks: shownAsks,
      estimates:
        baseAmount > 0
          ? { buy: estimate("buy"), sell: estimate("sell") }
          : null,
    };
  }

  async candles(
    type: MarketType,
    input: string | undefined,
    options: {
      interval?: string;
      limit?: number;
      start?: string;
      end?: string;
      closedOnly?: boolean;
    } = {},
  ) {
    const symbol = marketSymbol(type, input);
    const interval = period(options.interval ?? "60min");
    const seconds = periods[interval];
    const limit = options.limit ?? 100;
    const parseTime = (value: string | undefined, name: string) => {
      if (value === undefined) return undefined;
      const parsed = Date.parse(value);
      if (!Number.isFinite(parsed))
        throw new Error(name + " must be an ISO date or timestamp.");
      return Math.floor(parsed / 1000);
    };
    const start = parseTime(options.start, "start");
    const end = parseTime(options.end, "end");
    if (start !== undefined && end !== undefined && start >= end) {
      throw new Error("start must be before end.");
    }

    const rows = new Map<number, CandleRow>();
    const now = Math.floor(Date.now() / 1000);
    const add = (candle: CandleRow, id: number) => rows.set(id, candle);
    if (type === "spot") {
      if (start !== undefined || end !== undefined) {
        throw new Error(
          "Date ranges are available for perpetual swaps. For Spot, set --limit to read the latest candles.",
        );
      }
      const response = await this.spot.getKlines({
        symbol,
        period: interval,
        size: Math.min(2000, limit + (options.closedOnly ? 1 : 0)),
      });
      for (const candle of response.data) {
        add(
          {
            time: new Date(candle.id * 1000).toISOString(),
            open: candle.open,
            high: candle.high,
            low: candle.low,
            close: candle.close,
            baseVolume: candle.amount,
            quoteTurnover: candle.vol,
            trades: candle.count,
            closed: candle.id + seconds <= now,
          },
          candle.id,
        );
      }
    } else if (start !== undefined || end !== undefined) {
      const to = Math.min(end ?? now, now);
      const from = start ?? to - limit * seconds;
      let cursor = from;
      for (let page = 0; cursor < to; page++) {
        if (page >= 50)
          throw new Error(
            "The date range needs more than 50 requests. Split it into smaller ranges.",
          );
        if ([...rows.values()].length >= limit) break;
        const pageEnd = Math.min(
          to - 1,
          cursor + Math.min(1000, limit - rows.size) * seconds - 1,
        );
        const response = await this.futures.getLinearSwapKlines({
          contract_code: symbol,
          period: interval,
          from: cursor,
          to: pageEnd,
        });
        for (const candle of response.data) {
          if (candle.id < cursor || candle.id > pageEnd) continue;
          add(
            {
              time: new Date(candle.id * 1000).toISOString(),
              open: candle.open,
              high: candle.high,
              low: candle.low,
              close: candle.close,
              baseVolume: candle.amount,
              quoteTurnover: candle.trade_turnover ?? null,
              trades: candle.count,
              closed: candle.id + seconds <= now,
            },
            candle.id,
          );
        }
        cursor = pageEnd + 1;
      }
    } else {
      const response = await this.futures.getLinearSwapKlines({
        contract_code: symbol,
        period: interval,
        size: Math.min(2000, limit + (options.closedOnly ? 1 : 0)),
      });
      for (const candle of response.data) {
        add(
          {
            time: new Date(candle.id * 1000).toISOString(),
            open: candle.open,
            high: candle.high,
            low: candle.low,
            close: candle.close,
            baseVolume: candle.amount,
            quoteTurnover: candle.trade_turnover ?? null,
            trades: candle.count,
            closed: candle.id + seconds <= now,
          },
          candle.id,
        );
      }
    }

    const sorted = [...rows.entries()]
      .sort(([a], [b]) => a - b)
      .filter(([, candle]) => !options.closedOnly || candle.closed);
    const selected =
      start !== undefined || end !== undefined
        ? sorted.slice(0, limit)
        : sorted.slice(-limit);
    const gaps: { after: string; before: string; missing: number }[] = [];
    for (let i = 1; i < selected.length; i++) {
      const previous = selected[i - 1][0];
      const current = selected[i][0];
      if (current - previous > seconds) {
        gaps.push({
          after: selected[i - 1][1].time,
          before: selected[i][1].time,
          missing: Math.floor((current - previous) / seconds) - 1,
        });
      }
    }
    const candles = selected.map(([, candle]) => candle);
    const baseVolume = candles.reduce(
      (sum, candle) => sum + candle.baseVolume,
      0,
    );
    const quoteTurnover = candles.every(
      (candle) => candle.quoteTurnover !== null,
    )
      ? candles.reduce((sum, candle) => sum + (candle.quoteTurnover ?? 0), 0)
      : null;
    return {
      type,
      symbol,
      interval,
      count: candles.length,
      summary: candles.length
        ? {
            open: candles[0].open,
            close: candles[candles.length - 1].close,
            high: Math.max(...candles.map((candle) => candle.high)),
            low: Math.min(...candles.map((candle) => candle.low)),
            changePercent: change(
              candles[0].open,
              candles[candles.length - 1].close,
            ),
            baseVolume,
            quoteTurnover,
            weightedAveragePrice:
              baseVolume > 0 && quoteTurnover !== null
                ? quoteTurnover / baseVolume
                : null,
          }
        : null,
      gaps,
      candles,
    };
  }

  async trades(type: MarketType, input?: string, size = 20) {
    const symbol = marketSymbol(type, input);
    const trades =
      type === "spot"
        ? (await this.spot.getHistoryTrades({ symbol, size })).data.flatMap(
            (group) =>
              group.data.map((trade) => {
                const base = Number(trade.amount);
                const price = Number(trade.price);
                return {
                  time: new Date(trade.ts).toISOString(),
                  side: trade.direction,
                  price,
                  base,
                  quoteValue: price * base,
                };
              }),
          )
        : (
            await this.futures.getLinearSwapTradeHistory({
              contract_code: symbol,
              size,
            })
          ).data.flatMap((group) =>
            group.data.map((trade) => ({
              time: new Date(trade.ts).toISOString(),
              side: trade.direction,
              price: Number(trade.price),
              base: Number(trade.quantity),
              quoteValue: Number(trade.trade_turnover),
            })),
          );
    trades.sort((a, b) => b.time.localeCompare(a.time));
    const sum = (side?: string, field: "base" | "quoteValue" = "base") =>
      trades
        .filter((trade) => !side || trade.side === side)
        .reduce((total, trade) => total + trade[field], 0);
    const base = sum();
    const quote = sum(undefined, "quoteValue");
    return {
      type,
      symbol,
      count: trades.length,
      buyBase: sum("buy"),
      sellBase: sum("sell"),
      weightedAveragePrice: base > 0 ? quote / base : null,
      trades,
    };
  }

  async funding(baseInput = "BTC", pages = 1) {
    const base = baseInput.toUpperCase();
    const contract = marketSymbol("swap", base + "-USDT");
    const [current, interest, index] = await Promise.all([
      this.futures.getLinearSwapFundingRate({ contract_code: contract }),
      this.futures.getLinearSwapOpenInterest({ contract_code: contract }),
      this.futures.getLinearSwapIndexPrice({ contract_code: contract }),
    ]);
    const history = new Map<
      number,
      {
        time: string;
        contract: string;
        fundingRate: number;
        realisedRate: number | null;
      }
    >();
    for (let page = 1; page <= pages; page++) {
      const response = await this.futures.getLinearSwapHistoricalFundingRate({
        contract_code: contract,
        page_index: page,
        page_size: 50,
      });
      for (const item of response.data.data) {
        const timestamp = Number(item.funding_time);
        history.set(timestamp, {
          time: new Date(timestamp).toISOString(),
          contract: item.contract_code,
          fundingRate: Number(item.funding_rate),
          realisedRate:
            item.realized_rate == null ? null : Number(item.realized_rate),
        });
      }
      if (!response.data.data.length || page >= response.data.total_page) break;
    }
    const rows = [...history.entries()]
      .sort(([a], [b]) => b - a)
      .map(([, row]) => row);
    const oi = interest.data[0];
    return {
      contract,
      fundingRate: Number(current.data.funding_rate),
      fundingTime: current.data.funding_time
        ? new Date(Number(current.data.funding_time)).toISOString()
        : null,
      indexPrice: index.data[0] ? Number(index.data[0].index_price) : null,
      openInterest: oi
        ? { contracts: oi.volume, base: oi.amount, quoteValue: oi.value }
        : null,
      historySummary: rows.length
        ? {
            count: rows.length,
            average:
              rows.reduce((sum, row) => sum + row.fundingRate, 0) / rows.length,
            minimum: Math.min(...rows.map((row) => row.fundingRate)),
            maximum: Math.max(...rows.map((row) => row.fundingRate)),
          }
        : null,
      history: rows,
    };
  }

  async compare(baseInput = "BTC") {
    const base = baseInput.toUpperCase();
    if (!/^[A-Z0-9]+$/.test(base))
      throw new Error("Use a base asset such as BTC.");
    const [spot, swap, funding] = await Promise.all([
      this.book("spot", base + "USDT", 10),
      this.book("swap", base + "-USDT", 10),
      this.futures.getLinearSwapFundingRate({ contract_code: base + "-USDT" }),
    ]);
    return {
      time: new Date().toISOString(),
      base,
      quote: "USDT",
      spotSymbol: spot.symbol,
      swapSymbol: swap.symbol,
      spotMid: spot.mid,
      swapMid: swap.mid,
      differencePercent:
        spot.mid !== null && swap.mid !== null
          ? ((swap.mid - spot.mid) / spot.mid) * 100
          : null,
      spotSpreadBps: spot.spreadBps,
      swapSpreadBps: swap.spreadBps,
      fundingRate: Number(funding.data.funding_rate),
    };
  }
}

type Row = Record<string, unknown>;

function toCsv(rows: Row[]): string {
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

function isRow(value: unknown): value is Row {
  return typeof value === "object" && value !== null;
}

function csvRows(command: string, result: unknown): Row[] {
  if (command === "markets" && Array.isArray(result))
    return result.filter(isRow);
  if (!isRow(result)) throw new Error("No rows available for CSV.");
  if (command === "compare") return [result];
  if (
    command === "book" &&
    Array.isArray(result.bids) &&
    Array.isArray(result.asks)
  ) {
    return [
      ...result.bids.filter(isRow).map((row) => ({ side: "bid", ...row })),
      ...result.asks.filter(isRow).map((row) => ({ side: "ask", ...row })),
    ];
  }
  const key = command === "funding" ? "history" : command;
  const rows = result[key];
  if (!Array.isArray(rows))
    throw new Error("CSV is unavailable for this command.");
  return rows.filter(isRow);
}

async function readCommand(
  data: HtxMarketData,
  command: string,
  q: URLSearchParams,
): Promise<unknown> {
  const type = marketType(q.get("type") ?? "spot");
  const symbol = q.get("symbol") ?? undefined;
  const format = q.get("format");
  if (format && format !== "json" && format !== "csv")
    throw new Error("Format must be json or csv.");
  switch (command) {
    case "markets":
      return data.markets({
        type,
        quote: q.get("quote") ?? "USDT",
        search: q.get("search") ?? undefined,
        minTurnover: number(
          q.get("min-turnover") ?? "0",
          "min-turnover",
          0,
          Number.MAX_SAFE_INTEGER,
        ),
        sort: q.get("sort") ?? "turnover",
        limit: number(q.get("limit") ?? "20", "limit", 1, 2000, true),
      });
    case "book":
      return data.book(
        type,
        symbol,
        number(q.get("limit") ?? "20", "limit", 1, 150, true),
        number(q.get("amount") ?? "0", "amount", 0, Number.MAX_SAFE_INTEGER),
      );
    case "candles":
      return data.candles(type, symbol, {
        interval: q.get("interval") ?? "60min",
        limit: number(q.get("limit") ?? "100", "limit", 1, 2000, true),
        start: q.get("start") ?? undefined,
        end: q.get("end") ?? undefined,
        closedOnly: q.get("closed-only") === "true",
      });
    case "trades":
      return data.trades(
        type,
        symbol,
        number(q.get("limit") ?? "20", "limit", 1, 2000, true),
      );
    case "funding":
      return data.funding(
        q.get("base") ?? "BTC",
        number(q.get("pages") ?? "1", "pages", 1, 20, true),
      );
    case "compare":
      return data.compare(q.get("base") ?? "BTC");
    default:
      throw new Error("Unknown command: " + command);
  }
}

const dashboard = [
  '<!doctype html><html lang="en-GB"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
  "<title>HTX market data</title><style>body{font-family:system-ui,sans-serif;margin:2rem}table{border-collapse:collapse;width:100%}td,th{padding:.4rem;border-bottom:1px solid #ddd;text-align:right}pre{white-space:pre-wrap}</style>",
  "<h1>HTX Spot and perpetual swap market data</h1>",
  '<p><label>Market <select id="type"><option value="spot">Spot</option><option value="swap">Perpetual swaps</option></select></label> ',
  '<label>Search <input id="search"></label> <button id="refresh">Refresh</button></p>',
  '<p id="status" role="status"></p><div style="overflow:auto"><table id="markets"></table></div>',
  '<p><label>Base asset <input id="base" value="BTC" size="8"></label> <button id="compare">Compare Spot and swap</button></p>',
  '<pre id="comparison"></pre><script>',
  "const el=id=>document.getElementById(id);let busy=false;",
  'async function api(command,params){const r=await fetch("/api/"+command+"?"+new URLSearchParams(params));const d=await r.json();if(!r.ok)throw new Error(d.error);return d;}',
  'async function load(){if(busy)return;busy=true;try{const rows=await api("markets",{type:el("type").value,search:el("search").value,limit:"20"});',
  'const cols=[["symbol","Symbol"],["lastPrice","Last price"],["change24hPercent","24h change %"],["quoteTurnover24h","24h turnover"],["spreadBps","Spread bps"]];',
  'const head=document.createElement("tr");for(const c of cols){const th=document.createElement("th");th.textContent=c[1];head.append(th);}',
  'const body=rows.map(row=>{const tr=document.createElement("tr");for(const c of cols){const td=document.createElement("td");const v=row[c[0]];td.textContent=v===null?"n/a":typeof v==="number"?v.toLocaleString("en-GB",{maximumFractionDigits:6}):String(v);tr.append(td);}return tr;});',
  'el("markets").replaceChildren(head,...body);el("status").textContent="Updated "+new Date().toLocaleTimeString("en-GB");',
  '}catch(e){el("status").textContent=e.message;}finally{busy=false;}}',
  'async function compare(){try{el("comparison").textContent=JSON.stringify(await api("compare",{base:el("base").value}),null,2);}catch(e){el("comparison").textContent=e.message;}}',
  'el("refresh").onclick=load;el("type").onchange=load;el("compare").onclick=compare;',
  "load();compare();setInterval(load,15000);</script></html>",
].join("");

export async function serveHtxMarketData(data: HtxMarketData, port: number) {
  const cache = new Map<string, { expires: number; value: Promise<unknown> }>();
  const server = createServer(async (request, response) => {
    try {
      if (request.method !== "GET") {
        response.writeHead(405, { Allow: "GET" }).end();
        return;
      }
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/") {
        response
          .writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
          .end(dashboard);
        return;
      }
      if (url.pathname === "/health") {
        response
          .writeHead(200, { "Content-Type": "application/json" })
          .end('{"ok":true}');
        return;
      }
      const command = url.pathname.startsWith("/api/")
        ? url.pathname.slice(5)
        : "";
      if (
        ![
          "markets",
          "book",
          "candles",
          "trades",
          "funding",
          "compare",
        ].includes(command)
      ) {
        response
          .writeHead(404, { "Content-Type": "application/json" })
          .end('{"error":"Not found"}');
        return;
      }
      const format = url.searchParams.get("format") ?? "json";
      if (format !== "json" && format !== "csv")
        throw new Error("Format must be json or csv.");
      url.searchParams.delete("format");
      const key = command + "?" + url.searchParams.toString();
      const now = Date.now();
      for (const [k, entry] of cache) if (entry.expires <= now) cache.delete(k);
      let entry = cache.get(key);
      if (!entry) {
        if (cache.size >= 200) {
          response
            .writeHead(503, { "Content-Type": "application/json" })
            .end('{"error":"Too many requests"}');
          return;
        }
        entry = {
          expires: now + 5_000,
          value: readCommand(data, command, url.searchParams),
        };
        cache.set(key, entry);
      }
      let result: unknown;
      try {
        result = await entry.value;
      } catch (error) {
        cache.delete(key);
        throw error;
      }
      if (format === "csv") {
        response
          .writeHead(200, { "Content-Type": "text/csv; charset=utf-8" })
          .end(toCsv(csvRows(command, result)));
      } else {
        response
          .writeHead(200, { "Content-Type": "application/json" })
          .end(JSON.stringify(result));
      }
    } catch (error) {
      response.writeHead(400, { "Content-Type": "application/json" }).end(
        JSON.stringify({
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
  return server;
}

const usage = [
  "Usage: node htx-market-data-api.mts <command> [options]",
  "Commands: markets, book, candles, trades, funding, compare, record, serve",
  "Options: --type spot|swap --symbol SYMBOL --quote USDT --search TEXT",
  "         --sort turnover|change|losers|spread|symbol --min-turnover 1000",
  "         --limit 20 --amount 0.5 --interval 60min --start ISO --end ISO",
  "         --closed-only --base BTC --pages 1 --format json|csv",
  "         --count 10 --seconds 10 --file data/htx.jsonl --port 8787",
].join("\n");

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      type: { type: "string" },
      symbol: { type: "string" },
      quote: { type: "string" },
      search: { type: "string" },
      sort: { type: "string" },
      "min-turnover": { type: "string" },
      limit: { type: "string" },
      amount: { type: "string" },
      interval: { type: "string" },
      start: { type: "string" },
      end: { type: "string" },
      "closed-only": { type: "boolean" },
      base: { type: "string" },
      pages: { type: "string" },
      format: { type: "string" },
      count: { type: "string", default: "10" },
      seconds: { type: "string", default: "10" },
      file: { type: "string", default: "data/htx-market-data.jsonl" },
      port: { type: "string", default: "8787" },
      help: { type: "boolean" },
    },
  });
  if (values.help || !positionals.length) {
    console.log(usage);
    return;
  }
  if (positionals.length > 1) throw new Error("Use one command at a time.");
  const command = positionals[0];
  const data = new HtxMarketData();
  const controller = new AbortController();
  const stop = () => controller.abort();

  if (command === "serve") {
    const server = await serveHtxMarketData(
      data,
      number(values.port, "port", 0, 65535, true),
    );
    const address = server.address();
    if (address && typeof address === "object")
      console.error("HTX dashboard: http://127.0.0.1:" + address.port);
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    await new Promise<void>((resolve) =>
      controller.signal.addEventListener("abort", () => resolve(), {
        once: true,
      }),
    );
    server.close();
    server.closeAllConnections();
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
    return;
  }

  if (command === "record") {
    const count = number(values.count, "count", 1, 10_000, true);
    const seconds = number(values.seconds, "seconds", 1, 86_400, true);
    const bases = [
      ...new Set(
        (values.base ?? "BTC,ETH,SOL")
          .split(",")
          .map((base) => base.trim().toUpperCase())
          .filter(Boolean),
      ),
    ];
    if (!bases.length || bases.length > 20)
      throw new Error("--base needs between 1 and 20 assets.");
    await mkdir(path.dirname(path.resolve(values.file)), { recursive: true });
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    try {
      for (let i = 0; i < count && !controller.signal.aborted; i++) {
        for (const base of bases) {
          if (controller.signal.aborted) break;
          try {
            const row = await data.compare(base);
            await appendFile(values.file, JSON.stringify(row) + "\n", {
              mode: 0o600,
            });
            console.error("Recorded " + base + " to " + values.file);
          } catch (error) {
            process.exitCode = 1;
            console.error(
              base +
                ": " +
                (error instanceof Error ? error.message : String(error)),
            );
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

  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) query.set(key, String(value));
  }
  const result = await readCommand(data, command, query);
  if (values.format === "csv")
    process.stdout.write(toCsv(csvRows(command, result)));
  else console.log(JSON.stringify(result, null, 2));
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
