import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createServer } from "node:http";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import {
  RestClient as HyperliquidClient,
  type PerpMetaAndAssetContexts,
  type SpotMetaAndAssetContexts,
  type SpotToken,
  type TokenDetails,
  type GetCandlesRequest,
} from "@siebly/hyperliquid-api";
import {
  MainClient as BinanceClient,
  USDMClient,
  type HistoricOpenInterest,
  type FuturesDataPaginatedParams,
  type KlinesParams,
  type Kline,
} from "binance";
import {
  RestClientV5 as BybitClient,
  type GetTickersParamsV5,
} from "bybit-api";
import { RestClient as OkxClient } from "okx-api";
import { RestClientV2 as BitgetClient } from "bitget-api";
import { SpotClient as KucoinClient } from "kucoin-api";
import { RestClient as GateClient } from "gateio-api";
import {
  CBAdvancedTradeClient as CoinbaseClient,
  type GetAdvTradePublicProductsRequest,
} from "coinbase-api";
import {
  SpotClient as KrakenClient,
  type SpotAssetPair,
} from "@siebly/kraken-api";
import { SpotClient as HtxClient } from "@siebly/htx-api";

export const EXCHANGES = [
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
export type Exchange = (typeof EXCHANGES)[number];
type Numeric = string | number | null | undefined;

interface Ticker {
  asset: string;
  exchange: Exchange;
  symbol: string;
  quote: "USD" | "USDC" | "USDT";
  market: "spot" | "perpetual";
  price: number;
  change24hPercent: number | null;
  high24h: number | null;
  low24h: number | null;
  volume24h: number | null;
  quoteVolume24h: number | null;
}

interface RawTicker {
  symbol: string;
  price: Numeric;
  change?: Numeric;
  open?: Numeric;
  high?: Numeric;
  low?: Numeric;
  volume?: Numeric;
  quoteVolume?: Numeric;
}

function num(value: Numeric): number | null {
  if (value === undefined || value === null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function extraNumber(record: object, key: string): number | null {
  const entry = Object.entries(record).find(([name]) => name === key);
  const value: unknown = entry?.[1];
  return typeof value === "string" || typeof value === "number"
    ? num(value)
    : null;
}

function times(value: Numeric, factor: number): number | null {
  const n = num(value);
  return n === null ? null : n * factor;
}

function check(ok: boolean, message: unknown): void {
  if (!ok)
    throw new Error(
      typeof message === "string" ? message : JSON.stringify(message),
    );
}

const kraken = new KrakenClient();
const hyperliquid = new HyperliquidClient();
const binanceFutures = new USDMClient();
let krakenPairs: Promise<Record<string, SpotAssetPair>> | undefined;

function getKrakenPairs() {
  if (!krakenPairs) {
    krakenPairs = kraken
      .getAssetPairs()
      .then((res) => {
        check(!res.error?.length, res.error);
        return res.result;
      })
      .catch((error: unknown) => {
        krakenPairs = undefined;
        throw error;
      });
  }
  return krakenPairs;
}

function krakenAsset(asset: string): string {
  if (asset === "BTC") return "XBT";
  if (asset === "DOGE") return "XDG";
  return asset;
}

// One ticker request per exchange, whatever the number of requested assets.
async function requestTickers(
  exchange: Exchange,
  assets: string[],
): Promise<Map<string, RawTicker>> {
  const wanted = new Map<string, string>();
  const symbolFor = (asset: string): string => {
    switch (exchange) {
      case "hyperliquid":
        return asset;
      case "okx":
      case "kucoin":
        return asset + "-USDT";
      case "gateio":
        return asset + "_USDT";
      case "coinbase":
        return asset + "-USD";
      case "kraken":
        return krakenAsset(asset) + "/USD";
      case "htx":
        return asset.toLowerCase() + "usdt";
      default:
        return asset + "USDT";
    }
  };
  for (const asset of assets) wanted.set(symbolFor(asset), asset);

  const result = new Map<string, RawTicker>();
  const add = (symbol: string, raw: Omit<RawTicker, "symbol">) => {
    const asset = wanted.get(symbol);
    if (asset !== undefined) result.set(asset, { symbol, ...raw });
  };

  switch (exchange) {
    case "hyperliquid": {
      const [meta, contexts]: PerpMetaAndAssetContexts =
        await hyperliquid.getPerpAssetContexts();
      meta.universe.forEach((asset, i) => {
        const c = contexts[i];
        if (!c || asset.isDelisted) return;
        const price = c.midPx ?? c.markPx;
        add(asset.name, {
          price,
          open: c.prevDayPx,
          volume: c.dayBaseVlm,
          quoteVolume: c.dayNtlVlm,
        });
      });
      break;
    }
    case "binance": {
      const tickers = await new BinanceClient().get24hrChangeStatistics({
        type: "FULL",
      });
      for (const t of tickers) {
        if (!("priceChangePercent" in t)) continue;
        add(t.symbol, {
          price: t.lastPrice,
          change: t.priceChangePercent,
          high: t.highPrice,
          low: t.lowPrice,
          volume: t.volume,
          quoteVolume: t.quoteVolume,
        });
      }
      break;
    }
    case "bybit": {
      const params: GetTickersParamsV5<"spot"> = { category: "spot" };
      const res = await new BybitClient().getTickers(params);
      check(res.retCode === 0, res.retMsg);
      for (const t of res.result.list) {
        add(t.symbol, {
          price: t.lastPrice,
          change: times(t.price24hPcnt, 100),
          high: t.highPrice24h,
          low: t.lowPrice24h,
          volume: t.volume24h,
          quoteVolume: t.turnover24h,
        });
      }
      break;
    }
    case "okx": {
      const tickers = await new OkxClient().getTickers({ instType: "SPOT" });
      for (const t of tickers) {
        add(t.instId, {
          price: t.last,
          open: t.open24h,
          high: t.high24h,
          low: t.low24h,
          volume: t.vol24h,
          quoteVolume: t.volCcy24h,
        });
      }
      break;
    }
    case "bitget": {
      const res = await new BitgetClient().getSpotTicker();
      check(res.code === "00000", res.msg);
      for (const t of res.data) {
        add(t.symbol, {
          price: t.lastPr,
          open: t.open,
          high: t.high24h,
          low: t.low24h,
          volume: t.baseVolume,
          quoteVolume: t.quoteVolume,
        });
      }
      break;
    }
    case "kucoin": {
      const res = await new KucoinClient().getTickers();
      check(res.code === "200000", res.code);
      for (const t of res.data.ticker) {
        add(t.symbol, {
          price: t.last,
          change: times(t.changeRate, 100),
          high: t.high,
          low: t.low,
          volume: t.vol,
          quoteVolume: t.volValue,
        });
      }
      break;
    }
    case "gateio": {
      const tickers = await new GateClient().getSpotTicker();
      for (const t of tickers) {
        add(t.currency_pair, {
          price: t.last,
          change: t.change_percentage,
          high: t.high_24h,
          low: t.low_24h,
          volume: t.base_volume,
          quoteVolume: t.quote_volume,
        });
      }
      break;
    }
    case "coinbase": {
      const params: GetAdvTradePublicProductsRequest = {
        product_type: "SPOT",
        product_ids: [...wanted.keys()],
      };
      const res = await new CoinbaseClient().getPublicProducts(params);
      for (const t of res.products) {
        if (t.quote_currency_id !== "USD") continue;
        add(t.product_id, {
          price: t.price,
          change: t.price_percentage_change_24h,
          high: extraNumber(t, "high_24h"),
          low: extraNumber(t, "low_24h"),
          volume: t.volume_24h,
          quoteVolume: t.approximate_quote_24h_volume,
        });
      }
      break;
    }
    case "kraken": {
      const [pairs, res] = await Promise.all([
        getKrakenPairs(),
        kraken.getTicker(),
      ]);
      check(!res.error?.length, res.error);
      for (const [key, t] of Object.entries(res.result)) {
        const pair = pairs[key];
        if (!pair?.wsname || !wanted.has(pair.wsname)) continue;
        const asset = wanted.get(pair.wsname);
        if (asset === undefined) continue;
        // Kraken's opening price is the start of the current UTC day,
        // so the Spot ticker does not provide a rolling 24-hour change.
        result.set(asset, {
          symbol: key,
          price: t.c[0],
          high: t.h[1],
          low: t.l[1],
          volume: t.v[1],
          quoteVolume:
            num(t.v[1]) !== null && num(t.p[1]) !== null
              ? Number(t.v[1]) * Number(t.p[1])
              : null,
        });
      }
      break;
    }
    case "htx": {
      const res = await new HtxClient().getTickers();
      check(res.status === "ok", res.status);
      for (const t of res.data) {
        add(t.symbol, {
          price: t.close,
          open: t.open,
          high: t.high,
          low: t.low,
          volume: t.amount,
          quoteVolume: t.vol,
        });
      }
      break;
    }
  }
  return result;
}

async function fetchTickers(exchange: Exchange, assets: string[]) {
  const raw = await requestTickers(exchange, assets);
  const tickers: Ticker[] = [];
  const missing: string[] = [];
  for (const asset of assets) {
    const t = raw.get(asset);
    const price = num(t?.price);
    if (!t || price === null || price <= 0) {
      missing.push(asset);
      continue;
    }
    const open = num(t.open);
    const change =
      t.change !== undefined
        ? num(t.change)
        : open !== null && open > 0
          ? ((price - open) / open) * 100
          : null;
    tickers.push({
      asset,
      exchange,
      symbol: t.symbol,
      quote:
        exchange === "hyperliquid"
          ? "USDC"
          : exchange === "coinbase" || exchange === "kraken"
            ? "USD"
            : "USDT",
      market: exchange === "hyperliquid" ? "perpetual" : "spot",
      price,
      change24hPercent: change,
      high24h: num(t.high),
      low24h: num(t.low),
      volume24h: num(t.volume),
      quoteVolume24h: num(t.quoteVolume),
    });
  }
  return { tickers, missing };
}

const DAY = 86_400_000;
export const DEFAULT_ASSETS = [
  "BTC",
  "ETH",
  "USDC",
  "BNB",
  "XRP",
  "SOL",
  "TRX",
  "DOGE",
  "HYPE",
  "ADA",
  "SUI",
  "LINK",
];

export class MarketCapInputError extends Error {}

function requireInput(ok: unknown, message: string): asserts ok {
  if (!ok) throw new MarketCapInputError(message);
}

function message(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object") {
    if ("msg" in error && typeof error.msg === "string") return error.msg;
    if ("message" in error && typeof error.message === "string")
      return error.message;
  }
  return String(error);
}

async function timeout<T>(promise: Promise<T>, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(label + " request timed out")),
          20_000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function mapLimit<T, R>(
  values: readonly T[],
  limit: number,
  fn: (value: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(values.length);
  let next = 0;
  async function worker(): Promise<void> {
    while (next < values.length) {
      const index = next++;
      results[index] = await fn(values[index]!);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(limit, values.length) }, () => worker()),
  );
  return results;
}

export function integer(
  value: string | number,
  name: string,
  min: number,
  max: number,
): number {
  const n = Number(value);
  requireInput(
    String(value).trim() !== "" && Number.isInteger(n) && n >= min && n <= max,
    name + " must be an integer from " + min + " to " + max,
  );
  return n;
}

export function parseAssets(value?: string): string[] {
  if (value === undefined) return [...DEFAULT_ASSETS];
  const assets = value.split(",").map((s) => s.trim().toUpperCase());
  requireInput(
    assets.length <= 30 && assets.every((s) => /^[A-Z0-9]{1,20}$/.test(s)),
    "Pass 1 to 30 comma-separated asset symbols, such as BTC,ETH,SOL",
  );
  const unique = [...new Set(assets)];
  requireInput(unique.length > 0, "Pass at least one asset");
  return unique;
}

export function parseExchanges(value?: string): Exchange[] {
  if (value === undefined) return [...EXCHANGES];
  const selected = value.split(",").map((s) => s.trim().toLowerCase());
  const result: Exchange[] = [];
  for (const name of selected) {
    const exchange = EXCHANGES.find((e) => e === name);
    requireInput(exchange, "Unknown exchange: " + name);
    if (!result.includes(exchange)) result.push(exchange);
  }
  return result;
}

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[mid]!
    : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

interface Failure {
  source: string;
  asset?: string;
  error: string;
}

function futuresSymbol(asset: string): { symbol: string; multiplier: number } {
  if (asset === "PEPE" || asset === "SHIB" || asset === "BONK")
    return { symbol: "1000" + asset + "USDT", multiplier: 1000 };
  return { symbol: asset + "USDT", multiplier: 1 };
}

export type SuppliedValues = Record<string, number>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseSupplies(value: unknown): SuppliedValues {
  requireInput(
    isRecord(value),
    "Supply file must be a JSON object of asset symbols and supplies",
  );
  const result: SuppliedValues = {};
  for (const [key, supply] of Object.entries(value)) {
    const asset = key.toUpperCase();
    requireInput(
      /^[A-Z0-9]{1,20}$/.test(asset) &&
        typeof supply === "number" &&
        Number.isFinite(supply) &&
        supply > 0,
      "Invalid circulating supply for " + key,
    );
    requireInput(
      !Object.hasOwn(result, asset),
      "Duplicate supply for " + asset,
    );
    result[asset] = supply;
  }
  return result;
}

async function readJson(path: string): Promise<unknown> {
  const text = await readFile(path, "utf8");
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new MarketCapInputError(path + " does not contain valid JSON");
  }
}

interface Supply {
  asset: string;
  circulatingSupply: number;
  source: string;
  timestamp: string | null;
  openInterestUsd: number | null;
}

async function getSupply(
  asset: string,
  supplied: SuppliedValues,
): Promise<Supply> {
  if (Object.hasOwn(supplied, asset)) {
    return {
      asset,
      circulatingSupply: supplied[asset]!,
      source: "supply file",
      timestamp: null,
      openInterestUsd: null,
    };
  }
  const { symbol } = futuresSymbol(asset);
  const params: FuturesDataPaginatedParams = {
    symbol,
    period: "5m",
    limit: 2,
  };
  const rows: HistoricOpenInterest[] = await timeout(
    binanceFutures.getOpenInterestStatistics(params),
    "binance " + symbol,
  );
  const latest = [...rows].sort((a, b) => b.timestamp - a.timestamp)[0];
  const supply = num(latest?.CMCCirculatingSupply);
  if (!latest || supply === null || supply <= 0)
    throw new Error("No circulating supply returned for " + symbol);
  return {
    asset,
    circulatingSupply: supply,
    source: "Binance USD-M CMCCirculatingSupply",
    timestamp: new Date(latest.timestamp).toISOString(),
    openInterestUsd: num(latest.sumOpenInterestValue),
  };
}

type Quote = Ticker["quote"];
interface Rate {
  usd: number;
  source: string;
}
type Rates = Partial<Record<Quote, Rate>>;

function setRates(rates: Rates, tickers: Ticker[]): void {
  for (const stable of ["USDT", "USDC"] as const) {
    const direct = tickers.filter(
      (t) => t.asset === stable && t.quote === "USD",
    );
    const value = median(direct.map((t) => t.price));
    if (value !== null)
      rates[stable] = {
        usd: value,
        source: direct.map((t) => t.exchange + " " + t.symbol).join(", "),
      };
  }
  const cross = tickers.filter((t) => t.asset === "USDC" && t.quote === "USDT");
  const crossValue = median(cross.map((t) => t.price));
  if (crossValue !== null) {
    if (!rates.USDC && rates.USDT)
      rates.USDC = {
        usd: crossValue * rates.USDT.usd,
        source: "USDC/USDT median and USDT/USD",
      };
    if (!rates.USDT && rates.USDC)
      rates.USDT = {
        usd: rates.USDC.usd / crossValue,
        source: "USDC/USD and USDC/USDT median",
      };
  }
}

export interface PriceQuote {
  exchange: Exchange;
  symbol: string;
  market: Ticker["market"];
  quote: Quote;
  price: number;
  priceUsd: number;
  marketCapUsd: number;
  volumeUsd: number | null;
  change24hPercent: number | null;
}

export interface MarketCapAsset extends Supply {
  rank: number;
  priceUsd: number;
  marketCapUsd: number;
  sharePercent: number;
  size: "large" | "mid" | "small";
  spotVolumeUsd: number;
  perpetualVolumeUsd: number;
  volumeToMarketCapPercent: number;
  openInterestToMarketCapPercent: number | null;
  priceRangePercent: number;
  quotes: PriceQuote[];
}

export interface Snapshot {
  schema: "siebly-crypto-market-cap-v1";
  receivedAt: string;
  requestedAssets: string[];
  requestedExchanges: Exchange[];
  totalMarketCapUsd: number;
  rates: Rates;
  assets: MarketCapAsset[];
  unavailableAssets: string[];
  errors: Failure[];
}

export interface SnapshotOptions {
  assets?: string[];
  exchanges?: Exchange[];
  supplies?: SuppliedValues;
}

export async function marketCapSnapshot(
  options: SnapshotOptions = {},
): Promise<Snapshot> {
  const assets = parseAssets((options.assets ?? DEFAULT_ASSETS).join(","));
  const exchanges = parseExchanges(
    (options.exchanges ?? [...EXCHANGES]).join(","),
  );
  const supplied = options.supplies ?? {};
  const errors: Failure[] = [];

  const supplyPromise = mapLimit(
    assets,
    4,
    async (asset): Promise<Supply | null> => {
      try {
        return await getSupply(asset, supplied);
      } catch (error) {
        errors.push({ source: "binance supply", asset, error: message(error) });
        return null;
      }
    },
  );

  const exchangeResults = await Promise.all(
    exchanges.map(async (exchange) => {
      const request =
        exchange === "coinbase" || exchange === "kraken"
          ? [...new Set([...assets, "USDT", "USDC"])]
          : exchange === "hyperliquid"
            ? assets
            : [...new Set([...assets, "USDC"])];
      try {
        return await timeout(fetchTickers(exchange, request), exchange);
      } catch (error) {
        errors.push({ source: exchange, error: message(error) });
        return { tickers: [] as Ticker[], missing: assets };
      }
    }),
  );

  const tickers = exchangeResults.flatMap((r) => r.tickers);
  const rates: Rates = { USD: { usd: 1, source: "USD" } };
  setRates(rates, tickers);
  const needed = new Set(tickers.map((t) => t.quote));
  const conversionNeeded = () => [...needed].some((quote) => !rates[quote]);
  if (conversionNeeded()) {
    const extra: Exchange[] = (["coinbase", "kraken"] as const).filter(
      (e) => !exchanges.includes(e),
    );
    for (const exchange of extra) {
      try {
        const result = await timeout(
          fetchTickers(exchange, ["USDT", "USDC"]),
          exchange,
        );
        tickers.push(...result.tickers);
      } catch (error) {
        errors.push({
          source: exchange + " conversion",
          error: message(error),
        });
      }
      setRates(rates, tickers);
      if (!conversionNeeded()) break;
    }
  }
  for (const quote of needed) {
    if (!rates[quote])
      errors.push({
        source: "conversion",
        error:
          "No USD conversion rate for " +
          quote +
          "; those prices were excluded",
      });
  }

  const supplies = await supplyPromise;
  const unranked: Omit<MarketCapAsset, "rank" | "sharePercent">[] = [];
  const unavailableAssets: string[] = [];
  for (let i = 0; i < assets.length; i++) {
    const asset = assets[i]!;
    const supply = supplies[i];
    if (!supply) {
      unavailableAssets.push(asset);
      continue;
    }
    const quotes: PriceQuote[] = [];
    for (const result of exchangeResults) {
      for (const t of result.tickers) {
        if (t.asset !== asset) continue;
        const rate = rates[t.quote];
        if (!rate) continue;
        const priceUsd = t.price * rate.usd;
        quotes.push({
          exchange: t.exchange,
          symbol: t.symbol,
          market: t.market,
          quote: t.quote,
          price: t.price,
          priceUsd,
          marketCapUsd: priceUsd * supply.circulatingSupply,
          volumeUsd:
            t.quoteVolume24h === null ? null : t.quoteVolume24h * rate.usd,
          change24hPercent: t.change24hPercent,
        });
      }
    }
    const prices = quotes.map((q) => q.priceUsd);
    // Use the Hyperliquid perpetual only when no Spot price is available.
    const spot = quotes.filter((q) => q.market === "spot");
    const priceUsd = median(
      (spot.length ? spot : quotes).map((q) => q.priceUsd),
    );
    if (priceUsd === null) {
      unavailableAssets.push(asset);
      errors.push({
        source: "prices",
        asset,
        error: "No usable price returned",
      });
      continue;
    }
    const marketCapUsd = priceUsd * supply.circulatingSupply;
    const volume = (market: Ticker["market"]): number =>
      quotes.reduce(
        (sum, q) => sum + (q.market === market ? q.volumeUsd ?? 0 : 0),
        0,
      );
    const spotVolumeUsd = volume("spot");
    unranked.push({
      ...supply,
      priceUsd,
      marketCapUsd,
      size:
        marketCapUsd >= 10_000_000_000
          ? "large"
          : marketCapUsd >= 1_000_000_000
            ? "mid"
            : "small",
      spotVolumeUsd,
      perpetualVolumeUsd: volume("perpetual"),
      volumeToMarketCapPercent: (spotVolumeUsd / marketCapUsd) * 100,
      openInterestToMarketCapPercent:
        supply.openInterestUsd === null
          ? null
          : (supply.openInterestUsd / marketCapUsd) * 100,
      priceRangePercent:
        ((Math.max(...prices) - Math.min(...prices)) / priceUsd) * 100,
      quotes,
    });
  }
  unranked.sort((a, b) => b.marketCapUsd - a.marketCapUsd);
  const totalMarketCapUsd = unranked.reduce(
    (sum, a) => sum + a.marketCapUsd,
    0,
  );
  return {
    schema: "siebly-crypto-market-cap-v1",
    receivedAt: new Date().toISOString(),
    requestedAssets: assets,
    requestedExchanges: exchanges,
    totalMarketCapUsd,
    rates,
    assets: unranked.map((a, i) => ({
      ...a,
      rank: i + 1,
      sharePercent:
        totalMarketCapUsd > 0 ? (a.marketCapUsd / totalMarketCapUsd) * 100 : 0,
    })),
    unavailableAssets,
    errors,
  };
}

// Some Hyperliquid tokens start with a circulating supply near 2^63 or 2^64 base units.
function isSentinelSupply(supply: number, weiDecimals: number): boolean {
  const raw = supply * 10 ** weiDecimals;
  return [2 ** 63, 2 ** 64].some(
    (limit) => raw <= limit * 1.000001 && raw >= limit * 0.999,
  );
}

export async function hyperliquidMarketCaps(minVolume = 0) {
  requireInput(
    Number.isFinite(minVolume) && minVolume >= 0,
    "Minimum volume must be zero or greater",
  );
  const [meta, contexts]: SpotMetaAndAssetContexts = await timeout(
    hyperliquid.getSpotAssetContexts(),
    "hyperliquid",
  );
  const tokens = new Map(meta.tokens.map((t: SpotToken) => [t.index, t]));
  const byCoin = new Map(contexts.map((c) => [c.coin, c]));
  const rows = new Map<
    number,
    {
      asset: string;
      tokenId: string;
      pair: string;
      priceUsdc: number;
      priceSource: "midpoint" | "mark";
      circulatingSupply: number;
      totalSupply: number;
      marketCapUsdc: number;
      volume24hUsdc: number;
    }
  >();
  const skipped: { pair: string; reason: string }[] = [];
  for (const pair of meta.universe) {
    const base = tokens.get(pair.tokens[0]);
    const quote = tokens.get(pair.tokens[1]);
    if (!base || !quote || quote.name !== "USDC") continue;
    const c = byCoin.get(pair.name);
    if (!c) continue;
    const volume = num(c.dayNtlVlm);
    if (volume === null || volume < minVolume) continue;
    const mid = num(c.midPx);
    const mark = num(c.markPx);
    const price = mid !== null && mid > 0 ? mid : mark;
    const supply = num(c.circulatingSupply);
    const total = num(c.totalSupply);
    if (
      price === null ||
      price <= 0 ||
      supply === null ||
      supply <= 0 ||
      total === null ||
      total < 0
    ) {
      skipped.push({
        pair: pair.name,
        reason: "Missing price or circulating supply",
      });
      continue;
    }
    if (isSentinelSupply(supply, base.weiDecimals)) {
      skipped.push({
        pair: pair.name,
        reason: "Supply is close to a 63-bit or 64-bit integer limit",
      });
      continue;
    }
    if (volume === 0) {
      skipped.push({
        pair: pair.name,
        reason: "No trading volume in 24 hours",
      });
      continue;
    }
    const previous = rows.get(base.index);
    if (previous && previous.volume24hUsdc >= volume) continue;
    rows.set(base.index, {
      asset: base.name,
      tokenId: base.tokenId,
      pair: pair.name,
      priceUsdc: price,
      priceSource: mid !== null && mid > 0 ? "midpoint" : "mark",
      circulatingSupply: supply,
      totalSupply: total,
      marketCapUsdc: price * supply,
      volume24hUsdc: volume,
    });
  }
  const ranked = [...rows.values()].sort(
    (a, b) => b.marketCapUsdc - a.marketCapUsdc,
  );
  return {
    receivedAt: new Date().toISOString(),
    quote: "USDC",
    tokens: ranked.map((r, i) => ({ rank: i + 1, ...r })),
    skipped,
  };
}

export async function fullyDilutedValuation(identifier: string) {
  requireInput(
    identifier.length > 0,
    "Pass --token with a Hyperliquid token name or token ID",
  );
  const meta = await timeout(hyperliquid.getSpotMetadata(), "hyperliquid");
  const matches = meta.tokens.filter(
    (t) =>
      t.tokenId.toLowerCase() === identifier.toLowerCase() ||
      t.name.toUpperCase() === identifier.toUpperCase(),
  );
  requireInput(matches.length > 0, "Unknown Hyperliquid token: " + identifier);
  requireInput(
    matches.length === 1,
    "Several tokens have that name; use a token ID: " +
      matches.map((t) => t.tokenId).join(", "),
  );
  const token = matches[0]!;
  const details: TokenDetails = await timeout(
    hyperliquid.getTokenDetails({ tokenId: token.tokenId }),
    "hyperliquid",
  );
  const price = num(details.markPx);
  const circulating = num(details.circulatingSupply);
  const total = num(details.totalSupply);
  const maximum = num(details.maxSupply);
  if (price === null || price <= 0 || circulating === null)
    throw new Error("Hyperliquid returned incomplete token details");
  const valuation = (supply: number | null): number | null =>
    supply !== null &&
    supply > 0 &&
    !isSentinelSupply(supply, token.weiDecimals)
      ? price * supply
      : null;
  return {
    asset: token.name,
    tokenId: token.tokenId,
    quote: "USDC",
    priceUsdc: price,
    circulatingSupply: circulating,
    totalSupply: total,
    maximumSupply: maximum,
    marketCapUsdc: valuation(circulating),
    totalSupplyValuationUsdc: valuation(total),
    fullyDilutedValuationUsdc: valuation(maximum),
    futureEmissions: num(details.futureEmissions),
  };
}

export type HistorySource = "binance" | "hyperliquid";

export async function marketCapHistory(
  assets: string[] = DEFAULT_ASSETS,
  days = 7,
  source: HistorySource = "binance",
) {
  assets = parseAssets(assets.join(","));
  integer(days, "days", 2, 28);
  requireInput(
    source === "binance" || source === "hyperliquid",
    "History source must be binance or hyperliquid",
  );
  const end = Math.floor(Date.now() / DAY) * DAY;
  const start = end - (days - 1) * DAY;
  const errors: Failure[] = [];
  const series = new Map<
    string,
    Map<
      number,
      {
        circulatingSupply: number;
        price: number;
        marketCap: number;
      }
    >
  >();

  await mapLimit(assets, 4, async (asset) => {
    try {
      const { symbol, multiplier } = futuresSymbol(asset);
      const params: FuturesDataPaginatedParams = {
        symbol,
        period: "1d",
        startTime: start,
        endTime: end,
        limit: days + 1,
      };
      const klineParams: KlinesParams = {
        symbol,
        interval: "1d",
        startTime: start - DAY,
        endTime: end - 1,
        limit: days + 1,
      };
      const hlMultiplier =
        asset === "PEPE" || asset === "SHIB" || asset === "BONK" ? 1000 : 1;
      const hlParams: GetCandlesRequest = {
        coin: hlMultiplier === 1000 ? "k" + asset : asset,
        interval: "1d",
        startTime: start - DAY,
        endTime: end - 1,
      };
      const [supplies, candles] = await timeout(
        Promise.all([
          binanceFutures.getOpenInterestStatistics(params),
          source === "binance"
            ? binanceFutures.getKlines(klineParams).then((rows: Kline[]) =>
                rows.map((k) => ({
                  time: Number(k[0]),
                  close: num(k[4]),
                  multiplier,
                })),
              )
            : hyperliquid.getCandles(hlParams).then((rows) =>
                rows.map((k) => ({
                  time: k.t,
                  close: num(k.c),
                  multiplier: hlMultiplier,
                })),
              ),
        ]),
        source + " " + asset,
      );
      const closes = new Map(candles.map((k) => [k.time + DAY, k]));
      const points = new Map<
        number,
        {
          circulatingSupply: number;
          price: number;
          marketCap: number;
        }
      >();
      for (const row of supplies) {
        if (row.timestamp < start || row.timestamp > end) continue;
        const candle = closes.get(row.timestamp);
        const supply = num(row.CMCCirculatingSupply);
        if (
          !candle ||
          candle.close === null ||
          candle.close <= 0 ||
          supply === null ||
          supply <= 0
        )
          continue;
        const price = candle.close / candle.multiplier;
        points.set(row.timestamp, {
          circulatingSupply: supply,
          price,
          marketCap: price * supply,
        });
      }
      if (!points.size)
        throw new Error("No matching historical supply and candles");
      series.set(asset, points);
    } catch (error) {
      errors.push({ source, asset, error: message(error) });
    }
  });

  const points = [];
  for (let time = start; time <= end; time += DAY) {
    const values = assets.flatMap((asset) => {
      const point = series.get(asset)?.get(time);
      return point ? [{ asset, ...point }] : [];
    });
    const total = values.reduce((sum, p) => sum + p.marketCap, 0);
    const missingAssets = assets.filter(
      (asset) => !series.get(asset)?.has(time),
    );
    points.push({
      timestamp: new Date(time).toISOString(),
      complete: missingAssets.length === 0,
      availableMarketCap: total,
      assets: values.map((p) => ({
        ...p,
        sharePercent: total > 0 ? (p.marketCap / total) * 100 : 0,
      })),
      missingAssets,
    });
  }
  const complete = points.filter((p) => p.complete);
  const first = complete[0];
  const last = complete[complete.length - 1];
  return {
    source,
    quote: source === "binance" ? "USDT" : "USDC",
    requestedAssets: assets,
    points,
    change:
      first && last && first !== last && first.availableMarketCap > 0
        ? {
            from: first.timestamp,
            to: last.timestamp,
            amount: last.availableMarketCap - first.availableMarketCap,
            percent:
              ((last.availableMarketCap - first.availableMarketCap) /
                first.availableMarketCap) *
              100,
          }
        : null,
    errors,
  };
}

type History = Awaited<ReturnType<typeof marketCapHistory>>;

function parseSnapshot(value: unknown): Snapshot {
  requireInput(
    isRecord(value) &&
      value.schema === "siebly-crypto-market-cap-v1" &&
      typeof value.receivedAt === "string" &&
      Array.isArray(value.assets) &&
      value.assets.every(
        (a: unknown) =>
          isRecord(a) &&
          typeof a.asset === "string" &&
          [a.rank, a.priceUsd, a.circulatingSupply, a.marketCapUsd].every(
            (n) => typeof n === "number" && Number.isFinite(n),
          ),
      ),
    "Expected a JSON snapshot saved by the snapshot command",
  );
  return value as unknown as Snapshot;
}

export function compareSnapshots(beforeValue: unknown, afterValue: unknown) {
  const before = parseSnapshot(beforeValue);
  const after = parseSnapshot(afterValue);
  const old = new Map(before.assets.map((a) => [a.asset, a]));
  const common = after.assets.flatMap((a) => {
    const b = old.get(a.asset);
    if (!b) return [];
    return [
      {
        asset: a.asset,
        beforeMarketCapUsd: b.marketCapUsd,
        afterMarketCapUsd: a.marketCapUsd,
        changeUsd: a.marketCapUsd - b.marketCapUsd,
        changePercent:
          b.marketCapUsd > 0
            ? ((a.marketCapUsd - b.marketCapUsd) / b.marketCapUsd) * 100
            : null,
        priceEffectUsd: (a.priceUsd - b.priceUsd) * b.circulatingSupply,
        supplyEffectUsd:
          (a.circulatingSupply - b.circulatingSupply) * a.priceUsd,
        rankChange: b.rank - a.rank,
      },
    ];
  });
  const beforeTotal = common.reduce((s, a) => s + a.beforeMarketCapUsd, 0);
  const afterTotal = common.reduce((s, a) => s + a.afterMarketCapUsd, 0);
  const afterNames = new Set(after.assets.map((a) => a.asset));
  return {
    before: before.receivedAt,
    after: after.receivedAt,
    commonBeforeMarketCapUsd: beforeTotal,
    commonAfterMarketCapUsd: afterTotal,
    changeUsd: afterTotal - beforeTotal,
    assets: common.sort(
      (a, b) => Math.abs(b.changeUsd) - Math.abs(a.changeUsd),
    ),
    added: after.assets.filter((a) => !old.has(a.asset)).map((a) => a.asset),
    removed: before.assets
      .filter((a) => !afterNames.has(a.asset))
      .map((a) => a.asset),
  };
}

type Cell = string | number | boolean | null;
type Row = Record<string, Cell>;

export function toCsv(rows: Row[]): string {
  if (!rows.length) return "";
  const columns = Object.keys(rows[0]!);
  const encode = (value: Cell | undefined): string => {
    if (value === null || value === undefined) return "";
    if (typeof value === "number") return String(value);
    let text = String(value);
    if (/^[=+@-]/.test(text)) text = "'" + text;
    return /[",\r\n]/.test(text)
      ? '"' + text.replaceAll('"', '""') + '"'
      : text;
  };
  return (
    [
      columns.map(encode).join(","),
      ...rows.map((r) => columns.map((c) => encode(r[c])).join(",")),
    ].join("\n") + "\n"
  );
}

function snapshotRows(s: Snapshot): Row[] {
  return s.assets.map((a) => ({
    rank: a.rank,
    asset: a.asset,
    priceUsd: a.priceUsd,
    circulatingSupply: a.circulatingSupply,
    marketCapUsd: a.marketCapUsd,
    sharePercent: a.sharePercent,
    size: a.size,
    spotVolumeUsd: a.spotVolumeUsd,
    exchanges: a.quotes.length,
  }));
}

function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (c) => {
    const entities: Record<string, string> = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return entities[c]!;
  });
}

function compactUsd(value: number): string {
  return new Intl.NumberFormat("en-GB", {
    style: "currency",
    currency: "USD",
    notation: "compact",
    maximumFractionDigits: 2,
  }).format(value);
}

function chart(history: History): string {
  const points = history.points;
  const values = points
    .filter((p) => p.complete)
    .map((p) => p.availableMarketCap);
  if (!values.length)
    return "<p>No complete historical data points are available.</p>";
  const min = Math.min(...values);
  const max = Math.max(...values);
  const range = max - min || Math.max(max * 0.01, 1);
  const low = min - range * 0.1;
  const high = max + range * 0.1;
  const segments: string[] = [];
  let segment: string[] = [];
  points.forEach((p, i) => {
    if (!p.complete) {
      if (segment.length) segments.push(segment.join(" "));
      segment = [];
      return;
    }
    const x = 20 + (i / Math.max(points.length - 1, 1)) * 760;
    const y = 240 - ((p.availableMarketCap - low) / (high - low)) * 220;
    segment.push(x.toFixed(2) + "," + y.toFixed(2));
  });
  if (segment.length) segments.push(segment.join(" "));
  return (
    '<svg viewBox="0 0 800 260" role="img" aria-label="Historical market capitalisation">' +
    segments
      .map(
        (s) =>
          '<polyline points="' +
          s +
          '" fill="none" stroke="#1565c0" stroke-width="3"/>',
      )
      .join("") +
    "</svg><p>" +
    escapeHtml(points[0]?.timestamp.slice(0, 10)) +
    " to " +
    escapeHtml(points[points.length - 1]?.timestamp.slice(0, 10)) +
    " UTC. Range: " +
    compact(min) +
    " to " +
    compact(max) +
    " " +
    history.quote +
    ".</p>"
  );
}

function compact(value: number): string {
  return new Intl.NumberFormat("en-GB", {
    notation: "compact",
    maximumFractionDigits: 2,
  }).format(value);
}

function cache<T>(load: () => Promise<T>, ttl = 60_000): () => Promise<T> {
  let pending: Promise<T> | undefined;
  let expires = 0;
  return () => {
    if (pending && Date.now() < expires) return pending;
    expires = Date.now() + ttl;
    const current = load();
    pending = current;
    current.catch(() => {
      if (pending === current) pending = undefined;
    });
    return current;
  };
}

export function createMarketCapServer(options: SnapshotOptions = {}, days = 7) {
  const snapshot = cache(async () => {
    const result = await marketCapSnapshot(options);
    if (!result.assets.length)
      throw new Error(
        "No market cap data returned: " +
          result.errors.map((e) => e.error).join("; "),
      );
    return result;
  });
  const history = cache(() =>
    marketCapHistory(options.assets ?? DEFAULT_ASSETS, days),
  );
  const hl = cache(() => hyperliquidMarketCaps());

  return createServer(async (req, res) => {
    try {
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405, { Allow: "GET, HEAD" });
        res.end();
        return;
      }
      const url = new URL(req.url ?? "/", "http://localhost");
      let body: string;
      let type = "application/json; charset=utf-8";
      let status = 200;
      if (url.pathname === "/api/market-cap") {
        body = JSON.stringify(await snapshot());
      } else if (url.pathname === "/api/market-cap.csv") {
        type = "text/csv; charset=utf-8";
        body = toCsv(snapshotRows(await snapshot()));
      } else if (url.pathname === "/api/history") {
        body = JSON.stringify(await history());
      } else if (url.pathname === "/api/hyperliquid") {
        body = JSON.stringify(await hl());
      } else if (url.pathname.startsWith("/api/assets/")) {
        const asset = decodeURIComponent(
          url.pathname.slice("/api/assets/".length),
        ).toUpperCase();
        const found = (await snapshot()).assets.find((a) => a.asset === asset);
        status = found ? 200 : 404;
        body = JSON.stringify(found ?? { error: "Asset not found" });
      } else if (url.pathname === "/") {
        const [s, h] = await Promise.all([
          snapshot(),
          history().catch((error: unknown) => {
            return { error: message(error) };
          }),
        ]);
        type = "text/html; charset=utf-8";
        const rows = s.assets
          .map(
            (a) =>
              "<tr><td>" +
              a.rank +
              "</td><td><a href='/api/assets/" +
              encodeURIComponent(a.asset) +
              "'>" +
              escapeHtml(a.asset) +
              "</a></td><td>" +
              escapeHtml(
                a.priceUsd.toLocaleString("en-GB", {
                  maximumSignificantDigits: 6,
                }),
              ) +
              "</td><td>" +
              compactUsd(a.marketCapUsd) +
              "</td><td>" +
              a.sharePercent.toFixed(2) +
              "%</td><td>" +
              compactUsd(a.spotVolumeUsd) +
              "</td><td>" +
              a.quotes.length +
              "</td></tr>",
          )
          .join("");
        body =
          "<!doctype html><html lang='en-GB'><head><meta charset='utf-8'>" +
          "<meta name='viewport' content='width=device-width,initial-scale=1'>" +
          "<meta http-equiv='refresh' content='60'><title>Crypto market cap</title>" +
          "<style>body{font-family:system-ui;max-width:1000px;margin:2rem auto;padding:0 1rem}" +
          "table{border-collapse:collapse;width:100%}td,th{padding:.6rem;text-align:right;border-bottom:1px solid #ddd}" +
          "svg{width:100%}.table{overflow:auto}</style></head><body>" +
          "<h1>Crypto market cap</h1><p>Combined market cap of the selected assets: <strong>" +
          compactUsd(s.totalMarketCapUsd) +
          "</strong></p><p>Retrieved " +
          escapeHtml(s.receivedAt) +
          "</p><div class='table'><table><thead><tr>" +
          "<th>Rank</th><th>Asset</th><th>USD price</th><th>Market cap</th>" +
          "<th>Share of selected assets</th><th>24h Spot volume</th><th>Exchanges</th>" +
          "</tr></thead><tbody>" +
          rows +
          "</tbody></table></div>" +
          (s.unavailableAssets.length
            ? "<p>Unavailable assets: " +
              escapeHtml(s.unavailableAssets.join(", ")) +
              "</p>"
            : "") +
          (s.errors.length
            ? "<p>Some data requests failed. See <a href='/api/market-cap'>JSON errors</a>.</p>"
            : "") +
          "<h2>Historical market cap</h2>" +
          ("error" in h ? "<p>" + escapeHtml(h.error) + "</p>" : chart(h)) +
          "<p><a href='/api/market-cap.csv'>Download CSV</a> · " +
          "<a href='/api/hyperliquid'>Hyperliquid Spot tokens</a></p></body></html>";
      } else {
        status = 404;
        body = JSON.stringify({ error: "Not found" });
      }
      res.writeHead(status, {
        "Content-Type": type,
        "X-Content-Type-Options": "nosniff",
      });
      res.end(req.method === "HEAD" ? undefined : body);
    } catch (error) {
      const status =
        error instanceof MarketCapInputError || error instanceof URIError
          ? 400
          : 502;
      res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
      });
      res.end(
        req.method === "HEAD"
          ? undefined
          : JSON.stringify({ error: message(error) }),
      );
    }
  });
}

const usage = [
  "Usage: node crypto-market-cap-api.mts <command> [options]",
  "Commands: snapshot, history, hyperliquid, fdv, compare, serve",
  "Options: --assets BTC,ETH,SOL --exchanges hyperliquid,bybit,coinbase",
  "         --format table|json|csv --out market-cap.json --supply-file supplies.json",
  "History: --days 7 --source binance|hyperliquid",
  "Hyperliquid: --min-volume 1000 --top 20",
  "FDV: --token HYPE",
  "Compare: --before earlier.json --after later.json",
  "Serve: --port 8787",
].join("\n");

async function main(): Promise<void> {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      assets: { type: "string" },
      exchanges: { type: "string" },
      format: { type: "string" },
      out: { type: "string" },
      "supply-file": { type: "string" },
      days: { type: "string" },
      source: { type: "string" },
      "min-volume": { type: "string" },
      top: { type: "string" },
      token: { type: "string" },
      before: { type: "string" },
      after: { type: "string" },
      port: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (v.help) {
    console.log(usage);
    return;
  }
  requireInput(positionals.length <= 1, usage);
  const command = positionals[0] ?? "snapshot";
  const format = v.format ?? "table";
  requireInput(
    ["table", "json", "csv"].includes(format),
    "Format must be table, json or csv",
  );
  const out = v.out;
  if (out !== undefined)
    requireInput(
      /\.(json|csv)$/i.test(out),
      "Output file must end in .json or .csv",
    );

  let data: unknown;
  let rows: Row[];
  let failed = false;

  if (command === "snapshot" || command === "serve") {
    const options: SnapshotOptions = {
      assets: parseAssets(v.assets),
      exchanges: parseExchanges(v.exchanges),
      supplies: v["supply-file"]
        ? parseSupplies(await readJson(v["supply-file"]))
        : {},
    };
    if (command === "serve") {
      requireInput(!out, "--out is not available for serve");
      const port = integer(v.port ?? "8787", "port", 1, 65535);
      const days = integer(v.days ?? "7", "days", 2, 28);
      const server = createMarketCapServer(options, days);
      server.listen(port, "127.0.0.1", () => {
        console.log("Crypto market cap: http://127.0.0.1:" + port);
      });
      return;
    }
    const s = await marketCapSnapshot(options);
    data = s;
    rows = snapshotRows(s);
    failed = s.assets.length === 0;
    if (format === "table") {
      console.log(
        "Combined market cap of selected assets:",
        compactUsd(s.totalMarketCapUsd),
      );
    }
    for (const e of s.errors)
      console.error(e.source + (e.asset ? " " + e.asset : "") + ": " + e.error);
  } else if (command === "history") {
    requireInput(
      !v["supply-file"],
      "Historical charts use the circulating supply reported by Binance",
    );
    requireInput(
      !v.exchanges,
      "Use --source binance or --source hyperliquid for history",
    );
    const source = v.source ?? "binance";
    requireInput(
      source === "binance" || source === "hyperliquid",
      "History source must be binance or hyperliquid",
    );
    const h = await marketCapHistory(
      parseAssets(v.assets),
      integer(v.days ?? "7", "days", 2, 28),
      source,
    );
    data = h;
    rows = h.points.map((p) => ({
      timestamp: p.timestamp,
      quote: h.quote,
      availableMarketCap: p.availableMarketCap,
      complete: p.complete,
      missingAssets: p.missingAssets.join(";"),
    }));
    for (const e of h.errors)
      console.error(e.source + (e.asset ? " " + e.asset : "") + ": " + e.error);
    failed = h.points.every((p) => p.assets.length === 0);
  } else if (command === "hyperliquid") {
    const min = Number(v["min-volume"] ?? "0");
    const top = integer(v.top ?? "20", "top", 1, 1000);
    const h = await hyperliquidMarketCaps(min);
    const selected = { ...h, tokens: h.tokens.slice(0, top) };
    data = selected;
    rows = selected.tokens.map((t) => ({ ...t }));
    failed = selected.tokens.length === 0;
  } else if (command === "fdv") {
    requireInput(
      v.token,
      "Pass --token with a Hyperliquid token name or token ID",
    );
    const f = await fullyDilutedValuation(v.token);
    data = f;
    rows = [{ ...f }];
  } else if (command === "compare") {
    requireInput(
      v.before && v.after,
      "Pass --before and --after with saved JSON snapshots",
    );
    const c = compareSnapshots(
      await readJson(v.before),
      await readJson(v.after),
    );
    data = c;
    rows = c.assets.map((a) => ({ ...a }));
  } else {
    throw new MarketCapInputError(usage);
  }

  if (format === "json") console.log(JSON.stringify(data, null, 2));
  else if (format === "csv") process.stdout.write(toCsv(rows));
  else console.table(rows);

  if (out) {
    await writeFile(
      out,
      /\.csv$/i.test(out) ? toCsv(rows) : JSON.stringify(data, null, 2) + "\n",
      { flag: "wx" },
    );
    console.error("Saved " + out);
  }
  if (failed) process.exitCode = 1;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().catch((error: unknown) => {
    console.error(message(error));
    process.exitCode = 1;
  });
}
