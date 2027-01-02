import { writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
  RestClient as HyperliquidClient,
  type PerpMetaAndAssetContexts,
} from "@siebly/hyperliquid-api";
import {
  USDMClient as BinanceClient,
  type FuturesSymbolExchangeInfo,
  type HistoricOpenInterest,
  type MarkPrice as BinanceMarkPrice,
} from "binance";
import {
  RestClientV5 as BybitClient,
  type GetOpenInterestParamsV5,
  type LinearInverseInstrumentInfoV5,
  type TickerLinearInverseV5,
} from "bybit-api";
import {
  RestClient as OkxClient,
  type Instrument as OkxInstrument,
} from "okx-api";
import {
  RestClientV3 as BitgetClient,
  type InstrumentV3 as BitgetInstrument,
  type TickerV3 as BitgetTicker,
} from "bitget-api";
import {
  FuturesClient as KucoinClient,
  type FuturesSymbolInfo as KucoinContract,
} from "kucoin-api";
import {
  RestClient as GateClient,
  type FuturesContract as GateContract,
} from "gateio-api";
import {
  CBAdvancedTradeGlobalClient as CoinbaseClient,
  type AdvTradeGlobalInstrument as CoinbaseInstrument,
  type AdvTradeGlobalTickerNotification as CoinbaseTicker,
} from "coinbase-api";
import {
  DerivativesClient as KrakenClient,
  type FuturesInstrument as KrakenInstrument,
  type FuturesTicker as KrakenTicker,
} from "@siebly/kraken-api";
import {
  FuturesClient as HtxClient,
  type FuturesContractInfo as HtxContract,
} from "@siebly/htx-api";

const EXCHANGES = [
  "hyperliquid",
  "binance",
  "bybit",
  "okx",
  "bitget",
  "kucoin",
  "gateio",
  "coinbase",
  "kraken",
  "htx",
] as const;
type Exchange = (typeof EXCHANGES)[number];
type Numeric = string | number | null | undefined;

interface RawFutures {
  symbol: string;
  quote: string;
  orderUnit: "base" | "contracts";
  contractSize: Numeric;
  sizeStep: Numeric;
  minOrder: Numeric;
  minNotional?: Numeric;
  priceTick: Numeric;
  maxLeverage: Numeric;
  lastPrice: Numeric;
  markPrice: Numeric;
  indexPrice: Numeric;
  openInterest: Numeric;
}

interface FuturesMarket {
  asset: string;
  exchange: Exchange;
  symbol: string;
  quote: string;
  orderUnit: "base" | "contracts";
  contractSize: number;
  sizeStep: number | null;
  minOrder: number | null;
  minNotional: number | null;
  priceTick: number | null;
  maxLeverage: number | null;
  lastPrice: number | null;
  markPrice: number;
  indexPrice: number | null;
  markIndexDifferencePercent: number | null;
  openInterest: number | null;
  openInterestValue: number | null;
}

interface PositionSize {
  asset: string;
  exchange: Exchange;
  symbol: string;
  orderUnit: "base" | "contracts";
  orderQuantity: number;
  baseQuantity: number;
  notional: number;
  leverage: number;
  initialMargin: number;
  valid: boolean;
  reason: string | null;
}

function num(value: Numeric): number | null {
  if (value === undefined || value === null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function positive(value: Numeric): number | null {
  const n = num(value);
  return n !== null && n > 0 ? n : null;
}

// OKX declares these two public endpoints as untyped responses.
function field(record: unknown, key: string): Numeric {
  if (typeof record !== "object" || record === null) return null;
  const value: unknown = Object.entries(record).find(
    ([name]) => name === key,
  )?.[1];
  return typeof value === "string" || typeof value === "number" ? value : null;
}

function keyed(rows: unknown[], assetSymbols: Map<string, string>) {
  const result = new Map<string, unknown>();
  for (const row of rows) {
    const id = field(row, "instId");
    if (typeof id === "string" && assetSymbols.has(id)) result.set(id, row);
  }
  return result;
}

function clean(value: number): number {
  return Number(value.toPrecision(12));
}

function check(ok: boolean, message: unknown): void {
  if (!ok) {
    throw new Error(
      typeof message === "string" ? message : JSON.stringify(message),
    );
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error) ?? String(error);
  } catch {
    return String(error);
  }
}

const hyperliquid = new HyperliquidClient();
const binance = new BinanceClient();
const bybit = new BybitClient();
const okx = new OkxClient();
const bitget = new BitgetClient();
const kucoin = new KucoinClient();
const gate = new GateClient();
const coinbase = new CoinbaseClient();
const kraken = new KrakenClient();
const htx = new HtxClient();

class PartialFailure extends Error {
  readonly rows: FuturesMarket[];
  constructor(message: string, rows: FuturesMarket[]) {
    super(message);
    this.rows = rows;
  }
}

function normalise(
  asset: string,
  exchange: Exchange,
  raw: RawFutures,
): FuturesMarket {
  const contractSize = positive(raw.contractSize);
  const markPrice = positive(raw.markPrice);
  if (contractSize === null || markPrice === null) {
    throw new Error(
      "Missing contract size or mark price on " +
        exchange +
        " for " +
        raw.symbol,
    );
  }
  const indexPrice = positive(raw.indexPrice);
  const oi = num(raw.openInterest);
  const openInterest = oi !== null && oi >= 0 ? oi : null;
  return {
    asset,
    exchange,
    symbol: raw.symbol,
    quote: raw.quote,
    orderUnit: raw.orderUnit,
    contractSize,
    sizeStep: positive(raw.sizeStep),
    minOrder: num(raw.minOrder),
    minNotional: num(raw.minNotional),
    priceTick: positive(raw.priceTick),
    maxLeverage: positive(raw.maxLeverage),
    lastPrice: positive(raw.lastPrice),
    markPrice,
    indexPrice,
    markIndexDifferencePercent:
      indexPrice === null
        ? null
        : ((markPrice - indexPrice) / indexPrice) * 100,
    openInterest,
    openInterestValue: openInterest === null ? null : openInterest * markPrice,
  };
}

function times(value: Numeric, factor: Numeric): number | null {
  const a = num(value);
  const b = num(factor);
  return a === null || b === null ? null : a * b;
}

async function fetchFutures(
  exchange: Exchange,
  assets: string[],
): Promise<FuturesMarket[]> {
  const found = new Map<string, RawFutures>();
  const symbolFor = (asset: string): string => {
    const btc = (alt: string) => (asset === "BTC" ? alt : asset);
    switch (exchange) {
      case "hyperliquid":
        return asset;
      case "okx":
        return asset + "-USDT-SWAP";
      case "kucoin":
        return btc("XBT") + "USDTM";
      case "gateio":
        return asset + "_USDT";
      case "coinbase":
        return asset + "_USDC-PERPETUAL";
      case "kraken":
        return "PF_" + btc("XBT") + "USD";
      case "htx":
        return asset + "-USDT";
      default:
        return asset + "USDT";
    }
  };
  const wanted = new Map(assets.map((asset) => [symbolFor(asset), asset]));
  const add = (raw: RawFutures) => {
    const asset = wanted.get(raw.symbol);
    if (asset !== undefined) found.set(asset, raw);
  };
  const failures: Error[] = [];
  // Keep other assets when a single instrument request fails.
  async function eachSymbol(
    load: (symbol: string, asset: string) => Promise<void>,
  ) {
    for (const [symbol, asset] of wanted) {
      try {
        await load(symbol, asset);
      } catch (error) {
        failures.push(new Error(symbol + ": " + errorMessage(error)));
      }
    }
  }

  switch (exchange) {
    case "hyperliquid": {
      const [meta, contexts]: PerpMetaAndAssetContexts =
        await hyperliquid.getPerpAssetContexts();
      meta.universe.forEach((asset, i) => {
        const context = contexts[i];
        if (!context || asset.isDelisted) return;
        const step = 10 ** -asset.szDecimals;
        add({
          symbol: asset.name,
          quote: "USDC",
          orderUnit: "base",
          contractSize: 1,
          sizeStep: step,
          minOrder: step,
          minNotional: 10,
          priceTick: null,
          maxLeverage: asset.maxLeverage,
          lastPrice: null,
          markPrice: context.markPx,
          indexPrice: context.oraclePx,
          openInterest: context.openInterest,
        });
      });
      break;
    }
    case "binance": {
      const [info, marks, prices] = await Promise.all([
        binance.getExchangeInfo(),
        binance.getMarkPrice(),
        binance.getSymbolPriceTicker(),
      ]);
      const markBySymbol = new Map<string, BinanceMarkPrice>(
        marks.map((m) => [m.symbol, m]),
      );
      const priceBySymbol = new Map(prices.map((p) => [p.symbol, p.price]));
      const contracts = new Map<string, FuturesSymbolExchangeInfo>(
        info.symbols
          .filter(
            (s) =>
              wanted.has(s.symbol) &&
              String(s.contractType) === "PERPETUAL" &&
              String(s.status) === "TRADING",
          )
          .map((s) => [s.symbol, s]),
      );
      await eachSymbol(async (symbol) => {
        const contract = contracts.get(symbol);
        const mark = markBySymbol.get(symbol);
        if (!contract || !mark) return;
        const oi = await binance.getOpenInterest({ symbol });
        add({
          symbol,
          quote: contract.quoteAsset,
          orderUnit: "base",
          contractSize: 1,
          sizeStep: field(
            contract.filters.find((f) => f.filterType === "LOT_SIZE"),
            "stepSize",
          ),
          minOrder: field(
            contract.filters.find((f) => f.filterType === "LOT_SIZE"),
            "minQty",
          ),
          minNotional: field(
            contract.filters.find((f) => f.filterType === "MIN_NOTIONAL"),
            "notional",
          ),
          priceTick: field(
            contract.filters.find((f) => f.filterType === "PRICE_FILTER"),
            "tickSize",
          ),
          maxLeverage: null,
          lastPrice: priceBySymbol.get(symbol),
          markPrice: mark.markPrice,
          indexPrice: mark.indexPrice,
          openInterest: oi.openInterest,
        });
      });
      break;
    }
    case "bybit": {
      const tickers = await bybit.getTickers({ category: "linear" });
      check(tickers.retCode === 0, tickers.retMsg);
      const tickerBySymbol = new Map<string, TickerLinearInverseV5>();
      for (const ticker of tickers.result.list) {
        if ("markPrice" in ticker) tickerBySymbol.set(ticker.symbol, ticker);
      }
      await eachSymbol(async (symbol) => {
        const ticker = tickerBySymbol.get(symbol);
        if (!ticker) return;
        const info = await bybit.getInstrumentsInfo({
          category: "linear",
          symbol,
        });
        check(info.retCode === 0, info.retMsg);
        const instruments: LinearInverseInstrumentInfoV5[] = info.result.list;
        for (const instrument of instruments) {
          if (
            instrument.contractType !== "LinearPerpetual" ||
            instrument.status !== "Trading"
          )
            continue;
          // Bybit's openInterest counts both sides; use the single-sided value.
          const bothSides = num(ticker.openInterest);
          add({
            symbol: instrument.symbol,
            quote: instrument.quoteCoin,
            orderUnit: "base",
            contractSize: 1,
            sizeStep: instrument.lotSizeFilter.qtyStep,
            minOrder: instrument.lotSizeFilter.minOrderQty,
            minNotional: instrument.lotSizeFilter.minNotionalValue,
            priceTick: instrument.priceFilter.tickSize,
            maxLeverage: instrument.leverageFilter.maxLeverage,
            lastPrice: ticker.lastPrice,
            markPrice: ticker.markPrice,
            indexPrice: ticker.indexPrice,
            openInterest:
              num(ticker.singleOpenInterest) ??
              (bothSides === null ? null : bothSides / 2),
          });
        }
      });
      break;
    }
    case "okx": {
      const [instruments, tickers, oi, marks, indexes]: [
        OkxInstrument[],
        Awaited<ReturnType<OkxClient["getTickers"]>>,
        unknown[],
        unknown[],
        Awaited<ReturnType<OkxClient["getIndexTickers"]>>,
      ] = await Promise.all([
        okx.getInstruments({ instType: "SWAP" }),
        okx.getTickers({ instType: "SWAP" }),
        okx.getOpenInterest({ instType: "SWAP" }),
        okx.getMarkPrice({ instType: "SWAP" }),
        okx.getIndexTickers({ quoteCcy: "USDT" }),
      ]);
      const oiById = keyed(oi, wanted);
      const markById = keyed(marks, wanted);
      const lastById = new Map(tickers.map((t) => [t.instId, t.last]));
      const indexById = new Map(indexes.map((i) => [i.instId, i.idxPx]));
      for (const instrument of instruments) {
        if (
          !wanted.has(instrument.instId) ||
          instrument.state !== "live" ||
          instrument.ctType !== "linear"
        )
          continue;
        const multiplier = num(instrument.ctMult) || 1;
        add({
          symbol: instrument.instId,
          quote: instrument.settleCcy,
          orderUnit: "contracts",
          contractSize: times(instrument.ctVal, multiplier),
          sizeStep: instrument.lotSz,
          minOrder: instrument.minSz,
          priceTick: instrument.tickSz,
          maxLeverage: instrument.lever,
          lastPrice: lastById.get(instrument.instId),
          markPrice: field(markById.get(instrument.instId), "markPx"),
          indexPrice: indexById.get(instrument.instFamily),
          openInterest: field(oiById.get(instrument.instId), "oiCcy"),
        });
      }
      break;
    }
    case "bitget": {
      const [info, tickers] = await Promise.all([
        bitget.getInstruments({ category: "USDT-FUTURES" }),
        bitget.getTickers({ category: "USDT-FUTURES" }),
      ]);
      check(info.code === "00000", info.msg);
      check(tickers.code === "00000", tickers.msg);
      const tickerBySymbol = new Map<string, BitgetTicker>(
        tickers.data.map((t) => [t.symbol, t]),
      );
      const instruments: BitgetInstrument[] = info.data;
      for (const instrument of instruments) {
        const ticker = tickerBySymbol.get(instrument.symbol);
        if (
          !ticker ||
          instrument.status !== "online" ||
          (instrument.type !== undefined && instrument.type !== "perpetual")
        )
          continue;
        const precision = num(instrument.quantityPrecision);
        add({
          symbol: instrument.symbol,
          quote: instrument.quoteCoin,
          orderUnit: "base",
          contractSize: 1,
          sizeStep:
            positive(instrument.quantityMultiplier) ??
            (precision === null ? null : 10 ** -precision),
          minOrder: instrument.minOrderQty,
          minNotional: instrument.minOrderAmount,
          priceTick: instrument.priceMultiplier,
          maxLeverage: instrument.maxLeverage,
          lastPrice: ticker.lastPrice,
          markPrice: ticker.markPrice,
          indexPrice: ticker.indexPrice,
          openInterest: ticker.openInterest,
        });
      }
      break;
    }
    case "kucoin": {
      const res = await kucoin.getSymbols();
      check(res.code === "200000", res);
      const contracts: KucoinContract[] = res.data;
      for (const contract of contracts) {
        if (
          !wanted.has(contract.symbol) ||
          contract.type !== "FFWCSX" ||
          contract.status !== "Open" ||
          contract.isInverse
        )
          continue;
        add({
          symbol: contract.symbol,
          quote: contract.quoteCurrency,
          orderUnit: "contracts",
          contractSize: contract.multiplier,
          sizeStep: contract.lotSize,
          minOrder: contract.lotSize,
          priceTick: contract.tickSize,
          maxLeverage: contract.maxLeverage,
          lastPrice: contract.lastTradePrice,
          markPrice: contract.markPrice,
          indexPrice: contract.indexPrice,
          openInterest: times(contract.openInterest, contract.multiplier),
        });
      }
      break;
    }
    case "gateio": {
      const contracts: GateContract[] = await gate.getFuturesContracts({
        settle: "usdt",
      });
      for (const contract of contracts) {
        if (
          !contract.name ||
          !wanted.has(contract.name) ||
          contract.in_delisting ||
          contract.type !== "direct" ||
          (contract.status !== undefined && contract.status !== "trading")
        )
          continue;
        add({
          symbol: contract.name,
          quote: "USDT",
          orderUnit: "contracts",
          contractSize: contract.quanto_multiplier,
          // Round down to whole contracts; some Gate responses omit fractional minimums.
          sizeStep: 1,
          minOrder: contract.order_size_min,
          priceTick: contract.order_price_round,
          maxLeverage: contract.leverage_max,
          lastPrice: contract.last_price,
          markPrice: contract.mark_price,
          indexPrice: contract.index_price,
          openInterest: times(
            contract.position_size,
            contract.quanto_multiplier,
          ),
        });
      }
      break;
    }
    case "coinbase": {
      const instruments: CoinbaseInstrument[] = await coinbase.getInstruments({
        currency: "any",
        kind: "future",
      });
      const contracts = new Map(
        instruments
          .filter(
            (i) =>
              wanted.has(i.instrument_name) &&
              i.is_active &&
              i.settlement_period === "perpetual" &&
              i.instrument_type === "linear",
          )
          .map((i) => [i.instrument_name, i]),
      );
      await eachSymbol(async (symbol) => {
        const instrument = contracts.get(symbol);
        if (!instrument) return;
        const ticker: CoinbaseTicker = await coinbase.getTicker({
          instrument_name: symbol,
        });
        add({
          symbol,
          quote: instrument.quote_currency,
          orderUnit: "base",
          contractSize: 1,
          sizeStep:
            positive(instrument.qty_tick_size) ?? instrument.min_trade_amount,
          minOrder: instrument.min_trade_amount,
          priceTick: instrument.tick_size,
          maxLeverage: instrument.max_leverage,
          lastPrice: ticker.last_price,
          markPrice: ticker.mark_price,
          indexPrice: ticker.index_price,
          openInterest: ticker.open_interest,
        });
      });
      break;
    }
    case "kraken": {
      const [info, tickers] = await Promise.all([
        kraken.getInstruments(),
        kraken.getTickers(),
      ]);
      const tickerBySymbol = new Map<string, KrakenTicker>(
        tickers.tickers.map((t) => [t.symbol.toUpperCase(), t]),
      );
      const instruments: KrakenInstrument[] = info.instruments;
      for (const instrument of instruments) {
        const symbol = instrument.symbol.toUpperCase();
        const ticker = tickerBySymbol.get(symbol);
        if (
          !ticker ||
          !instrument.tradeable ||
          ticker.suspended ||
          instrument.type !== "flexible_futures" ||
          !symbol.startsWith("PF_")
        )
          continue;
        const precision = instrument.contractValueTradePrecision;
        const step = precision === undefined ? null : 10 ** -precision;
        add({
          symbol,
          quote: instrument.quote ?? "USD",
          orderUnit: "base",
          contractSize: 1,
          sizeStep: step === null ? null : times(step, instrument.contractSize),
          minOrder: step === null ? null : times(step, instrument.contractSize),
          priceTick: instrument.tickSize,
          maxLeverage: null,
          lastPrice: ticker.last,
          markPrice: ticker.markPrice,
          indexPrice: ticker.indexPrice,
          openInterest: times(ticker.openInterest, instrument.contractSize),
        });
      }
      break;
    }
    case "htx": {
      const [info, oi, indexes, tickers] = await Promise.all([
        htx.getLinearSwapContractInfo({ business_type: "swap" }),
        htx.getLinearSwapOpenInterest({ business_type: "swap" }),
        htx.getLinearSwapIndexPrice(),
        htx.getLinearSwapTickers({ business_type: "swap" }),
      ]);
      check(info.status === "ok", info);
      check(oi.status === "ok", oi);
      check(indexes.status === "ok", indexes);
      check(tickers.status === "ok", tickers);
      const oiByCode = new Map(oi.data.map((r) => [r.contract_code, r.amount]));
      const indexByCode = new Map(
        indexes.data.map((r) => [r.contract_code, r.index_price]),
      );
      const lastByCode = new Map(
        tickers.ticks.map((r) => [r.contract_code, r.close]),
      );
      const contracts = new Map<string, HtxContract>(
        info.data
          .filter(
            (c) =>
              wanted.has(c.contract_code) &&
              c.contract_status === 1 &&
              c.business_type === "swap",
          )
          .map((c) => [c.contract_code, c]),
      );
      await eachSymbol(async (symbol) => {
        const contract = contracts.get(symbol);
        if (!contract) return;
        const marks = await htx.getLinearSwapMarkKlines({
          contract_code: symbol,
          period: "1min",
          size: 1,
        });
        check(marks.status === "ok", marks);
        const latest = [...marks.data].sort((a, b) => b.id - a.id)[0];
        add({
          symbol,
          quote: "USDT",
          orderUnit: "contracts",
          contractSize: contract.contract_size,
          sizeStep: 1,
          minOrder: 1,
          priceTick: contract.price_tick,
          maxLeverage: null,
          lastPrice: lastByCode.get(symbol),
          markPrice: latest?.close,
          indexPrice: indexByCode.get(symbol),
          openInterest: oiByCode.get(symbol),
        });
      });
      break;
    }
  }

  if (failures.length) {
    throw new PartialFailure(
      failures.map((f) => f.message).join("; "),
      collect(),
    );
  }
  function collect(): FuturesMarket[] {
    return assets.flatMap((asset) => {
      const raw = found.get(asset);
      return raw ? [normalise(asset, exchange, raw)] : [];
    });
  }
  return collect();
}

interface OpenInterestPoint {
  asset: string;
  exchange: "binance" | "bybit";
  symbol: string;
  time: string;
  openInterest: number;
}

interface Failure {
  exchange: Exchange;
  error: string;
}

function isExchange(value: string): value is Exchange {
  return EXCHANGES.some((exchange) => exchange === value);
}

function integer(
  value: string,
  name: string,
  min: number,
  max: number,
): number {
  const n = Number(value);
  if (!value.trim() || !Number.isInteger(n) || n < min || n > max) {
    throw new Error(
      "--" + name + " must be an integer from " + min + " to " + max,
    );
  }
  return n;
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(new Error("Request timed out after " + ms / 1000 + " s")),
          ms,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function calculatePosition(
  market: FuturesMarket,
  targetNotional: number,
  leverage: number,
): PositionSize {
  const step = market.sizeStep;
  const units = targetNotional / market.markPrice / market.contractSize;
  const orderQuantity =
    step === null ? 0 : clean(Math.floor(clean(units / step)) * step);
  const baseQuantity = clean(orderQuantity * market.contractSize);
  const notional = baseQuantity * market.markPrice;
  let reason: string | null = null;
  if (step === null) reason = "Order size step is unavailable";
  else if (
    orderQuantity <= 0 ||
    (market.minOrder !== null && orderQuantity < market.minOrder)
  )
    reason = "Below the minimum order size";
  else if (market.minNotional !== null && notional < market.minNotional)
    reason = "Below the minimum order value";
  else if (market.maxLeverage !== null && leverage > market.maxLeverage)
    reason = "Above the maximum leverage";
  return {
    asset: market.asset,
    exchange: market.exchange,
    symbol: market.symbol,
    orderUnit: market.orderUnit,
    orderQuantity,
    baseQuantity,
    notional: clean(notional),
    leverage,
    initialMargin: clean(notional / leverage),
    valid: reason === null,
    reason,
  };
}

async function fetchOpenInterestHistory(
  market: FuturesMarket,
): Promise<OpenInterestPoint[]> {
  const points: OpenInterestPoint[] = [];
  const add = (
    exchange: OpenInterestPoint["exchange"],
    time: Numeric,
    value: Numeric,
  ) => {
    const t = num(time);
    const n = num(value);
    if (t !== null && n !== null) {
      points.push({
        asset: market.asset,
        exchange,
        symbol: market.symbol,
        time: new Date(t).toISOString(),
        openInterest: n,
      });
    }
  };
  if (market.exchange === "binance") {
    const rows: HistoricOpenInterest[] =
      await binance.getOpenInterestStatistics({
        symbol: market.symbol,
        period: "1h",
        limit: 25,
      });
    for (const row of rows) add("binance", row.timestamp, row.sumOpenInterest);
  } else if (market.exchange === "bybit") {
    const params: GetOpenInterestParamsV5 = {
      category: "linear",
      symbol: market.symbol,
      intervalTime: "1h",
      limit: 25,
    };
    const res = await bybit.getOpenInterest(params);
    check(res.retCode === 0, res.retMsg);
    for (const row of res.result.list) {
      const both = num(row.openInterest);
      add(
        "bybit",
        row.timestamp,
        num(row.singleOpenInterest) ?? (both === null ? null : both / 2),
      );
    }
  }
  return points.sort((a, b) => a.time.localeCompare(b.time));
}

async function writeCsv<T extends object>(
  path: string,
  columns: Array<keyof T & string>,
  rows: T[],
) {
  const cell = (value: unknown) => {
    const text = value === null || value === undefined ? "" : String(value);
    return /[",\r\n]/.test(text)
      ? '"' + text.replaceAll('"', '""') + '"'
      : text;
  };
  const lines = [
    columns.join(","),
    ...rows.map((row) => columns.map((column) => cell(row[column])).join(",")),
  ];
  await writeFile(path, lines.join("\n") + "\n");
}

function rounded(value: number | null, digits = 2): number | null {
  return value === null ? null : Number(value.toFixed(digits));
}

async function main() {
  const { values } = parseArgs({
    options: {
      assets: { type: "string", default: "BTC,ETH,SOL" },
      exchanges: { type: "string", default: EXCHANGES.join(",") },
      notional: { type: "string" },
      leverage: { type: "string" },
      sort: { type: "string", default: "default" },
      history: { type: "boolean", default: false },
      "history-csv": { type: "string" },
      watch: { type: "boolean", default: false },
      count: { type: "string", default: "10" },
      interval: { type: "string", default: "60" },
      serve: { type: "boolean", default: false },
      port: { type: "string", default: "8787" },
      json: { type: "string" },
      csv: { type: "string" },
    },
  });

  const assets = [
    ...new Set(
      values.assets.split(",").map((item) => {
        const asset = item.trim().toUpperCase();
        if (!/^[A-Z0-9]{1,20}$/.test(asset)) {
          throw new Error(
            "Assets must be comma-separated tickers such as BTC,ETH",
          );
        }
        return asset;
      }),
    ),
  ];
  if (assets.length > 10) throw new Error("Use at most 10 assets");

  const exchanges = [
    ...new Set(values.exchanges.split(",").map((v) => v.trim().toLowerCase())),
  ].map((v) => {
    if (!isExchange(v)) {
      throw new Error(
        'Unknown exchange "' + v + '". Use: ' + EXCHANGES.join(", "),
      );
    }
    return v;
  });

  if (values.sort !== "default" && values.sort !== "open-interest") {
    throw new Error("--sort must be default or open-interest");
  }
  if (values.leverage !== undefined && values.notional === undefined) {
    throw new Error("--leverage requires --notional");
  }
  const targetNotional =
    values.notional === undefined ? null : Number(values.notional);
  if (
    targetNotional !== null &&
    (!Number.isFinite(targetNotional) || targetNotional <= 0)
  ) {
    throw new Error("--notional must be a positive number");
  }
  const leverage = Number(values.leverage ?? "1");
  if (!Number.isFinite(leverage) || leverage < 1 || leverage > 200) {
    throw new Error("--leverage must be from 1 to 200");
  }

  const includeHistory = values.history || values["history-csv"] !== undefined;
  const outputs = [values.json, values.csv, values["history-csv"]]
    .filter((path): path is string => path !== undefined)
    .map((path) => resolve(path));
  if (new Set(outputs).size !== outputs.length) {
    throw new Error("Use a different file for each export");
  }
  const count = values.watch ? integer(values.count, "count", 1, 10000) : 1;
  const interval = integer(values.interval, "interval", 10, 86400);
  const port = integer(values.port, "port", 1, 65535);
  if (values.serve && (values.watch || includeHistory || outputs.length > 0)) {
    throw new Error(
      "--serve cannot be combined with --watch, history or file exports",
    );
  }

  async function snapshot() {
    const markets: FuturesMarket[] = [];
    const missing: Array<{ exchange: Exchange; asset: string }> = [];
    const errors: Failure[] = [];
    const history: OpenInterestPoint[] = [];

    await Promise.all(
      exchanges.map(async (exchange) => {
        let rows: FuturesMarket[] = [];
        try {
          rows = await withTimeout(fetchFutures(exchange, assets), 30_000);
        } catch (error) {
          errors.push({ exchange, error: errorMessage(error) });
          if (error instanceof PartialFailure) rows = error.rows;
        }
        markets.push(...rows);
        for (const asset of assets) {
          if (!rows.some((r) => r.asset === asset)) {
            missing.push({ exchange, asset });
          }
        }
        if (includeHistory) {
          for (const row of rows) {
            if (row.exchange !== "binance" && row.exchange !== "bybit")
              continue;
            try {
              history.push(
                ...(await withTimeout(fetchOpenInterestHistory(row), 30_000)),
              );
            } catch (error) {
              errors.push({
                exchange,
                error: "History for " + row.symbol + ": " + errorMessage(error),
              });
            }
          }
        }
      }),
    );

    markets.sort((a, b) => {
      const assetOrder = assets.indexOf(a.asset) - assets.indexOf(b.asset);
      if (assetOrder !== 0) return assetOrder;
      if (values.sort === "open-interest") {
        const difference =
          (b.openInterestValue ?? -1) - (a.openInterestValue ?? -1);
        if (difference !== 0) return difference;
      }
      return exchanges.indexOf(a.exchange) - exchanges.indexOf(b.exchange);
    });
    history.sort(
      (a, b) =>
        assets.indexOf(a.asset) - assets.indexOf(b.asset) ||
        exchanges.indexOf(a.exchange) - exchanges.indexOf(b.exchange) ||
        a.time.localeCompare(b.time),
    );

    const summaries = assets.map((asset) => {
      const rows = markets.filter(
        (m) => m.asset === asset && m.openInterest !== null,
      );
      return {
        asset,
        markets: rows.length,
        openInterest: clean(
          rows.reduce((sum, m) => sum + (m.openInterest ?? 0), 0),
        ),
        // USDT, USDC and USD are treated as equivalent in this total.
        openInterestValue: clean(
          rows.reduce((sum, m) => sum + (m.openInterestValue ?? 0), 0),
        ),
      };
    });
    const positions =
      targetNotional === null
        ? []
        : markets.map((m) => calculatePosition(m, targetNotional, leverage));
    const historyChanges = markets.flatMap((m) => {
      const points = history.filter(
        (p) => p.asset === m.asset && p.exchange === m.exchange,
      );
      const first = points[0];
      const last = points[points.length - 1];
      if (!first || !last) return [];
      return [
        {
          asset: m.asset,
          exchange: m.exchange,
          from: first.time,
          to: last.time,
          startOpenInterest: first.openInterest,
          endOpenInterest: last.openInterest,
          changePercent:
            first.openInterest === 0
              ? null
              : ((last.openInterest - first.openInterest) /
                  first.openInterest) *
                100,
        },
      ];
    });
    return {
      capturedAt: new Date().toISOString(),
      summaries,
      markets,
      positions,
      historyChanges,
      history,
      missing,
      errors,
    };
  }

  if (values.serve) {
    type Snapshot = Awaited<ReturnType<typeof snapshot>>;
    let cache: { time: number; data: Snapshot } | undefined;
    let pending: Promise<Snapshot> | undefined;

    async function sharedSnapshot() {
      if (cache && Date.now() - cache.time < 15_000) {
        return { data: cache.data, cached: true };
      }
      if (!pending) {
        pending = snapshot()
          .then((data) => {
            cache = { time: Date.now(), data };
            return data;
          })
          .finally(() => {
            pending = undefined;
          });
      }
      return { data: await pending, cached: false };
    }

    const server = createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      if (req.method !== "GET") {
        res
          .writeHead(405, { Allow: "GET" })
          .end(JSON.stringify({ error: "Use GET" }));
        return;
      }
      const match = /^\/futures(?:\/([A-Za-z0-9]+))?$/.exec(url.pathname);
      if (!match) {
        res.writeHead(404).end(JSON.stringify({ error: "Use /futures" }));
        return;
      }
      const asset = match[1]?.toUpperCase();
      if (asset && !assets.includes(asset)) {
        res
          .writeHead(404)
          .end(JSON.stringify({ error: "Asset not configured", assets }));
        return;
      }
      try {
        const { data, cached } = await sharedSnapshot();
        const body = asset
          ? {
              capturedAt: data.capturedAt,
              summary: data.summaries.find((s) => s.asset === asset),
              markets: data.markets.filter((m) => m.asset === asset),
              positions: data.positions.filter((p) => p.asset === asset),
              missing: data.missing.filter((m) => m.asset === asset),
              errors: data.errors,
            }
          : data;
        res.setHeader("X-Futures-Cache", cached ? "HIT" : "MISS");
        res
          .writeHead(data.markets.length ? 200 : 502)
          .end(JSON.stringify(body));
      } catch (error) {
        res.writeHead(502).end(JSON.stringify({ error: errorMessage(error) }));
      }
    });
    server.listen(port, "127.0.0.1", () => {
      console.log(
        "Futures API listening on http://127.0.0.1:" + port + "/futures",
      );
    });
    return;
  }

  const controller = new AbortController();
  process.once("SIGINT", () => controller.abort());
  process.once("SIGTERM", () => controller.abort());
  let previous = new Map<string, FuturesMarket>();

  for (let i = 0; i < count && !controller.signal.aborted; i++) {
    const data = await snapshot();
    console.log("Futures markets captured at " + data.capturedAt);
    console.table(
      data.markets.map((m) => ({
        asset: m.asset,
        exchange: m.exchange,
        symbol: m.symbol,
        unit: m.orderUnit,
        basePerUnit: m.contractSize,
        mark: rounded(m.markPrice, 6),
        index: rounded(m.indexPrice, 6),
        "mark-index %": rounded(m.markIndexDifferencePercent, 4),
        openInterest: rounded(m.openInterest, 4),
        "OI value": rounded(m.openInterestValue),
        maxLeverage: m.maxLeverage,
      })),
    );
    console.table(
      data.summaries.map((s) => ({
        ...s,
        openInterest: rounded(s.openInterest),
        openInterestValue: rounded(s.openInterestValue),
      })),
    );

    if (values.watch && i > 0) {
      const changes = data.markets.flatMap((m) => {
        const before = previous.get(m.exchange + ":" + m.symbol);
        if (!before || before.openInterest === null || m.openInterest === null)
          return [];
        return [
          {
            asset: m.asset,
            exchange: m.exchange,
            previousOpenInterest: before.openInterest,
            openInterest: m.openInterest,
            change: clean(m.openInterest - before.openInterest),
          },
        ];
      });
      console.log("Change in open interest since the previous snapshot");
      console.table(changes);
    }
    previous = new Map(
      data.markets.map((m) => [m.exchange + ":" + m.symbol, m]),
    );

    if (data.positions.length) console.table(data.positions);
    if (data.historyChanges.length) {
      console.table(
        data.historyChanges.map((h) => ({
          ...h,
          changePercent: rounded(h.changePercent),
        })),
      );
    }
    for (const m of data.missing) {
      console.error("No active perpetual: " + m.exchange + " " + m.asset);
    }
    for (const e of data.errors) {
      console.error(e.exchange + ": " + e.error);
    }

    if (values.json) {
      await writeFile(values.json, JSON.stringify(data, null, 2) + "\n");
    }
    if (values.csv) {
      await writeCsv<FuturesMarket>(
        values.csv,
        [
          "asset",
          "exchange",
          "symbol",
          "quote",
          "orderUnit",
          "contractSize",
          "sizeStep",
          "minOrder",
          "minNotional",
          "priceTick",
          "maxLeverage",
          "lastPrice",
          "markPrice",
          "indexPrice",
          "markIndexDifferencePercent",
          "openInterest",
          "openInterestValue",
        ],
        data.markets,
      );
    }
    if (values["history-csv"]) {
      await writeCsv<OpenInterestPoint>(
        values["history-csv"],
        ["asset", "exchange", "symbol", "time", "openInterest"],
        data.history,
      );
    }
    process.exitCode =
      data.errors.length > 0 || data.markets.length === 0 ? 1 : 0;

    if (i + 1 < count && !controller.signal.aborted) {
      try {
        await sleep(interval * 1000, undefined, { signal: controller.signal });
      } catch (error) {
        if (!controller.signal.aborted) throw error;
      }
    }
  }
}

main().catch((error: unknown) => {
  console.error(errorMessage(error));
  process.exitCode = 1;
});
