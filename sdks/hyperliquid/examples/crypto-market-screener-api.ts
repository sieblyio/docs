import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { createServer } from "node:http";
import { parseArgs } from "node:util";
import {
  RestClient as HyperliquidClient,
  type PerpMetaAndAssetContexts,
} from "@siebly/hyperliquid-api";
import { MainClient as BinanceClient } from "binance";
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
  range24hPercent: number | null;
  rangePositionPercent: number | null;
  quoteVolume24h: number | null;
  bid: number | null;
  ask: number | null;
  spreadBps: number | null;
  fundingRate: number | null;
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
  bid?: Numeric;
  ask?: Numeric;
  fundingRate?: Numeric;
  asset?: string;
}
let includeHip3 = false;
let includeBitgetArea = false;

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

function quoteFor(exchange: Exchange): Ticker["quote"] {
  return exchange === "hyperliquid"
    ? "USDC"
    : exchange === "coinbase" || exchange === "kraken"
      ? "USD"
      : "USDT";
}

function assetFor(exchange: Exchange, symbol: string): string | null {
  if (exchange === "hyperliquid") return symbol;
  const quote = quoteFor(exchange);
  let suffix = quote as string;
  if (["okx", "kucoin", "coinbase"].includes(exchange)) suffix = "-" + quote;
  else if (exchange === "gateio") suffix = "_" + quote;
  else if (exchange === "kraken") suffix = "/" + quote;
  else if (exchange === "htx") suffix = quote.toLowerCase();
  if (!symbol.endsWith(suffix)) return null;
  let asset = symbol.slice(0, -suffix.length);
  if (exchange === "htx") asset = asset.toUpperCase();
  if (exchange === "kraken" && asset === "XBT") asset = "BTC";
  if (exchange === "kraken" && asset === "XDG") asset = "DOGE";
  return asset || null;
}

// Read all markets in bulk so the screener can discover coins without a watchlist.
async function requestTickers(
  exchange: Exchange,
): Promise<Map<string, RawTicker>> {
  const result = new Map<string, RawTicker>();
  const add = (
    symbol: string,
    raw: Omit<RawTicker, "symbol">,
    mapped?: string,
  ) => {
    const asset = mapped ?? assetFor(exchange, symbol);
    if (asset) result.set(symbol, { symbol, ...raw, asset });
  };

  switch (exchange) {
    case "hyperliquid": {
      const [meta, contexts]: PerpMetaAndAssetContexts =
        await new HyperliquidClient().getPerpAssetContexts();
      meta.universe.forEach((asset, i) => {
        const c = contexts[i];
        if (!c || asset.isDelisted) return;
        const price = c.midPx ?? c.markPx;
        add(asset.name, {
          price,
          open: c.prevDayPx,
          volume: c.dayBaseVlm,
          fundingRate: c.funding,
          quoteVolume: c.dayNtlVlm,
        });
      });
      const hlClient = new HyperliquidClient();
      if (includeHip3) {
        const [dexs, spot] = await Promise.all([
          hlClient.getPerpDexs(),
          hlClient.getSpotMetadata(),
        ]);
        const tokens = new Map(spot.tokens.map((t) => [t.index, t.name]));
        const names = dexs.flatMap((d) => (d ? [d.name] : []));
        for (let i = 0; i < names.length; i += 3) {
          const batch = names.slice(i, i + 3);
          const values = await Promise.all(
            batch.map((dex) => hlClient.getPerpAssetContexts({ dex })),
          );
          for (const [m, cs] of values) {
            if (tokens.get(m.collateralToken) !== "USDC") continue;
            m.universe.forEach((asset, i) => {
              const c = cs[i];
              if (!c || asset.isDelisted) return;
              add(asset.name, {
                price: c.midPx ?? c.markPx,
                open: c.prevDayPx,
                volume: c.dayBaseVlm,
                quoteVolume: c.dayNtlVlm,
                fundingRate: c.funding,
              });
            });
          }
        }
      }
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
          bid: t.bidPrice,
          ask: t.askPrice,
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
          bid: t.bid1Price,
          ask: t.ask1Price,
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
          bid: t.bidPx,
          ask: t.askPx,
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
      const bitget = new BitgetClient();
      const [res, info] = await Promise.all([
        bitget.getSpotTicker(),
        bitget.getSpotSymbolInfo(),
      ]);
      check(res.code === "00000", res.msg);
      check(info.code === "00000", info.msg);
      const allowed = new Map(
        info.data
          .filter(
            (p) =>
              p.quoteCoin === "USDT" &&
              p.status === "online" &&
              (includeBitgetArea || p.areaSymbol !== "yes"),
          )
          .map((p) => [p.symbol, p.baseCoin.toUpperCase()]),
      );
      for (const t of res.data) {
        const asset = allowed.get(t.symbol);
        if (!asset) continue;
        const symbol = t.symbol;
        add(
          symbol,
          {
            price: t.lastPr,
            bid: t.bidPr,
            ask: t.askPr,
            open: t.open,
            high: t.high24h,
            low: t.low24h,
            volume: t.baseVolume,
            quoteVolume: t.quoteVolume,
          },
          asset,
        );
      }
      break;
    }
    case "kucoin": {
      const res = await new KucoinClient().getTickers();
      check(res.code === "200000", res.code);
      for (const t of res.data.ticker) {
        add(t.symbol, {
          price: t.last,
          bid: t.buy,
          ask: t.sell,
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
          bid: t.highest_bid,
          ask: t.lowest_ask,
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
      const cb = new CoinbaseClient();
      const size = 250;
      for (let offset = 0; ; offset += size) {
        const params: GetAdvTradePublicProductsRequest = {
          product_type: "SPOT",
          limit: size,
          offset,
        };
        const res = await cb.getPublicProducts(params);
        for (const t of res.products) {
          if (
            t.quote_currency_id !== "USD" ||
            t.is_disabled ||
            t.trading_disabled
          )
            continue;
          add(
            t.product_id,
            {
              price: t.price,
              change: t.price_percentage_change_24h,
              high: extraNumber(t, "high_24h"),
              low: extraNumber(t, "low_24h"),
              volume: t.volume_24h,
              quoteVolume: t.approximate_quote_24h_volume,
              bid: extraNumber(t, "best_bid_price"),
              ask: extraNumber(t, "best_ask_price"),
            },
            t.base_currency_id,
          );
        }
        if (res.products.length < size) break;
      }
      break;
    }
    case "kraken": {
      const [pairs, res] = await Promise.all([
        getKrakenPairs(),
        kraken.getTicker(),
      ]);
      check(!res.error?.length, res.error);
      const krakenAssets = new Set<string>();
      for (const [key, t] of Object.entries(res.result)) {
        const pair = pairs[key];
        if (!pair?.wsname || (pair.status && pair.status !== "online"))
          continue;
        const asset = assetFor("kraken", pair.wsname);
        if (!asset || krakenAssets.has(asset)) continue;
        krakenAssets.add(asset);
        // Kraken's opening price is the start of the current UTC day,
        // so the Spot ticker does not provide a rolling 24-hour change.
        result.set(key, {
          asset,
          symbol: key,
          price: t.c[0],
          bid: t.b[0],
          ask: t.a[0],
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
      const htx = new HtxClient();
      const [res, settings] = await Promise.all([
        htx.getTickers(),
        htx.getSymbolsSettings(),
      ]);
      check(res.status === "ok", res.status);
      check(settings.status === "ok", settings.status);
      const symbols = new Map(
        settings.data
          .filter(
            (p) =>
              p.qc === "usdt" &&
              p.state === "online" &&
              typeof p.bc === "string",
          )
          .map((p) => [p.symbol, String(p.bc).toUpperCase()]),
      );
      for (const t of res.data) {
        const asset = symbols.get(t.symbol);
        if (!asset) continue;
        add(
          t.symbol,
          {
            price: t.close,
            open: t.open,
            high: t.high,
            low: t.low,
            volume: t.amount,
            quoteVolume: t.vol,
            bid: t.bid,
            ask: t.ask,
          },
          asset,
        );
      }
      break;
    }
  }
  return result;
}

interface Failure {
  exchange: Exchange;
  error: string;
}
interface Snapshot {
  kind: "crypto-market-screener";
  time: string;
  exchanges: Exchange[];
  timingsMs: Partial<Record<Exchange, number>>;
  failures: Failure[];
  tickers: Ticker[];
}
interface Filters {
  minVolume: number;
  minChange?: number;
  maxChange?: number;
  minPrice?: number;
  maxPrice?: number;
  maxSpread?: number;
  assets: string[];
  exclude: string[];
}
const SORTS = [
  "volume",
  "gainers",
  "losers",
  "range",
  "spread",
  "near-high",
  "near-low",
  "price",
] as const;
type Sort = (typeof SORTS)[number];

function normalise(exchange: Exchange, data: Map<string, RawTicker>): Ticker[] {
  const rows: Ticker[] = [];
  for (const t of data.values()) {
    const price = num(t.price);
    if (!t.asset || price === null || price <= 0) continue;
    const open = num(t.open);
    const change =
      t.change !== undefined
        ? num(t.change)
        : open !== null && open > 0
          ? ((price - open) / open) * 100
          : null;
    const high = num(t.high);
    const low = num(t.low);
    const bidValue = num(t.bid);
    const askValue = num(t.ask);
    const bid = bidValue !== null && bidValue > 0 ? bidValue : null;
    const ask = askValue !== null && askValue > 0 ? askValue : null;
    rows.push({
      asset: t.asset,
      exchange,
      symbol: t.symbol,
      quote: quoteFor(exchange),
      market: exchange === "hyperliquid" ? "perpetual" : "spot",
      price,
      change24hPercent: change,
      high24h: high,
      low24h: low,
      range24hPercent:
        high !== null && low !== null && low > 0
          ? ((high - low) / low) * 100
          : null,
      rangePositionPercent:
        high !== null && low !== null && high > low
          ? ((price - low) / (high - low)) * 100
          : null,
      quoteVolume24h: num(t.quoteVolume),
      bid,
      ask,
      spreadBps:
        bid !== null && ask !== null && ask >= bid
          ? ((ask - bid) / ((ask + bid) / 2)) * 10000
          : null,
      fundingRate: num(t.fundingRate),
    });
  }
  return rows;
}

function list(value: string | undefined, uppercase = true): string[] {
  if (value === undefined) return [];
  const items = [
    ...new Set(
      value
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
  if (!items.length)
    throw new Error("Expected at least one comma-separated value.");
  return items.map((s) => {
    if (!uppercase) return s;
    return /^k[A-Z0-9]+$/.test(s) ? s : s.toUpperCase();
  });
}
function numeric(
  value: string,
  name: string,
  min = -Infinity,
  max = Infinity,
): number {
  const n = Number(value);
  if (!value.trim() || !Number.isFinite(n) || n < min || n > max) {
    throw new Error(
      "--" +
        name +
        " must be a number from " +
        (min === -Infinity ? "any lower value" : min) +
        " to " +
        (max === Infinity ? "any higher value" : max) +
        ".",
    );
  }
  return n;
}
function integer(
  value: string,
  name: string,
  min: number,
  max: number,
): number {
  const n = numeric(value, name, min, max);
  if (!Number.isInteger(n))
    throw new Error("--" + name + " must be an integer.");
  return n;
}
function describe(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
function isExchange(value: unknown): value is Exchange {
  return (
    typeof value === "string" &&
    (EXCHANGES as readonly string[]).includes(value)
  );
}
function isSort(value: string): value is Sort {
  return (SORTS as readonly string[]).includes(value);
}
function record(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const m = Math.floor(sorted.length / 2);
  const high = sorted[m];
  const low = sorted[m - 1];
  if (high === undefined) return null;
  return sorted.length % 2 ? high : low === undefined ? high : (low + high) / 2;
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

async function scan(exchanges: Exchange[], timeout: number): Promise<Snapshot> {
  const timingsMs: Snapshot["timingsMs"] = {};
  const results = await Promise.allSettled(
    exchanges.map(async (exchange) => {
      const start = performance.now();
      const data = await withTimeout(requestTickers(exchange), timeout);
      timingsMs[exchange] = Math.round(performance.now() - start);
      return normalise(exchange, data);
    }),
  );
  const tickers: Ticker[] = [];
  const failures: Failure[] = [];
  results.forEach((r, i) => {
    const exchange = exchanges[i];
    if (!exchange) return;
    if (r.status === "fulfilled") tickers.push(...r.value);
    else failures.push({ exchange, error: describe(r.reason) });
  });
  if (!tickers.length) {
    throw new Error(
      "No exchange returned market data. " +
        failures.map((f) => f.exchange + ": " + f.error).join("; "),
    );
  }
  return {
    kind: "crypto-market-screener",
    time: new Date().toISOString(),
    exchanges,
    timingsMs,
    failures,
    tickers,
  };
}

function filter(rows: Ticker[], f: Filters): Ticker[] {
  const assets = new Set(f.assets);
  const excluded = new Set(f.exclude);
  return rows.filter((r) => {
    if (assets.size && !assets.has(r.asset)) return false;
    if (excluded.has(r.asset)) return false;
    if (
      f.minVolume > 0 &&
      (r.quoteVolume24h === null || r.quoteVolume24h < f.minVolume)
    )
      return false;
    if (
      f.minChange !== undefined &&
      (r.change24hPercent === null || r.change24hPercent < f.minChange)
    )
      return false;
    if (
      f.maxChange !== undefined &&
      (r.change24hPercent === null || r.change24hPercent > f.maxChange)
    )
      return false;
    if (f.minPrice !== undefined && r.price < f.minPrice) return false;
    if (f.maxPrice !== undefined && r.price > f.maxPrice) return false;
    if (
      f.maxSpread !== undefined &&
      (r.spreadBps === null || r.spreadBps > f.maxSpread)
    )
      return false;
    return true;
  });
}

function order(a: number | null, b: number | null, direction: 1 | -1): number {
  if (a === null) return b === null ? 0 : 1;
  if (b === null) return -1;
  return direction * (a - b);
}
function sort(rows: Ticker[], mode: Sort): Ticker[] {
  const field = (r: Ticker): number | null => {
    switch (mode) {
      case "volume":
        return r.quoteVolume24h;
      case "gainers":
      case "losers":
        return r.change24hPercent;
      case "range":
        return r.range24hPercent;
      case "spread":
        return r.spreadBps;
      case "near-high":
      case "near-low":
        return r.rangePositionPercent;
      case "price":
        return r.price;
    }
  };
  const direction = ["losers", "spread", "near-low"].includes(mode) ? 1 : -1;
  const selected =
    mode === "gainers"
      ? rows.filter(
          (r) => r.change24hPercent !== null && r.change24hPercent > 0,
        )
      : mode === "losers"
        ? rows.filter(
            (r) => r.change24hPercent !== null && r.change24hPercent < 0,
          )
        : mode === "volume"
          ? rows
          : rows.filter((r) => field(r) !== null);
  return [...selected].sort(
    (a, b) =>
      order(field(a), field(b), direction) ||
      a.asset.localeCompare(b.asset) ||
      a.exchange.localeCompare(b.exchange),
  );
}

function aggregate(rows: Ticker[]) {
  const groups = new Map<string, Ticker[]>();
  for (const r of rows) {
    const group = groups.get(r.asset) ?? [];
    group.push(r);
    groups.set(r.asset, group);
  }
  return [...groups.entries()].map(([asset, group]) => {
    // One observation per exchange, retaining the market with the most volume.
    const best = new Map<Exchange, Ticker>();
    for (const r of group) {
      const previous = best.get(r.exchange);
      if (
        !previous ||
        (r.quoteVolume24h ?? -1) > (previous.quoteVolume24h ?? -1)
      ) {
        best.set(r.exchange, r);
      }
    }
    const items = [...best.values()];
    const changes = items.flatMap((r) =>
      r.change24hPercent === null ? [] : [r.change24hPercent],
    );
    const prices = items.map((r) => r.price);
    const price = median(prices);
    const low = Math.min(...prices);
    const high = Math.max(...prices);
    const volumes = items.flatMap((r) =>
      r.quoteVolume24h === null ? [] : [r.quoteVolume24h],
    );
    return {
      asset,
      exchanges: items.length,
      exchangeList: items.map((r) => r.exchange).join(","),
      medianPrice: price,
      lowestPrice: low,
      highestPrice: high,
      priceDifferencePercent: low > 0 ? ((high - low) / low) * 100 : null,
      medianChange24hPercent: median(changes),
      risingExchanges: changes.filter((c) => c > 0).length,
      fallingExchanges: changes.filter((c) => c < 0).length,
      combinedQuoteVolume24h: volumes.length
        ? volumes.reduce((a, b) => a + b, 0)
        : null,
    };
  });
}

function key(t: Pick<Ticker, "exchange" | "symbol">): string {
  return t.exchange + "|" + t.symbol;
}
function diff(
  before: Snapshot,
  after: Snapshot,
  f: Filters,
  threshold: number,
) {
  const old = new Map(before.tickers.map((t) => [key(t), t]));
  const now = new Map(after.tickers.map((t) => [key(t), t]));
  const successful = (s: Snapshot, e: Exchange) =>
    s.exchanges.includes(e) && !s.failures.some((f) => f.exchange === e);
  const comparable = EXCHANGES.filter(
    (e) => successful(before, e) && successful(after, e),
  );
  const matchesBefore = new Set(filter(before.tickers, f).map(key));
  const matchesAfter = new Set(filter(after.tickers, f).map(key));
  const rows = [];
  for (const k of new Set([...old.keys(), ...now.keys()])) {
    const a = old.get(k);
    const b = now.get(k);
    const t = b ?? a;
    if (!t || !comparable.includes(t.exchange)) continue;
    const was = matchesBefore.has(k);
    const is = matchesAfter.has(k);
    const change = a && b ? ((b.price - a.price) / a.price) * 100 : null;
    const volumeChange =
      a &&
      b &&
      a.quoteVolume24h !== null &&
      b.quoteVolume24h !== null &&
      a.quoteVolume24h > 0
        ? ((b.quoteVolume24h - a.quoteVolume24h) / a.quoteVolume24h) * 100
        : null;
    let status: string;
    if (!a && is) status = "new-market";
    else if (!b && was) status = "missing-market";
    else if (!was && is) status = "entered";
    else if (was && !is) status = "exited";
    else if (is && change !== null && Math.abs(change) >= threshold)
      status = "price-move";
    else continue;
    rows.push({
      exchange: t.exchange,
      asset: t.asset,
      symbol: t.symbol,
      status,
      previousPrice: a?.price ?? null,
      price: b?.price ?? null,
      priceChangePercent: change,
      volumeChangePercent: volumeChange,
      quoteVolume24h: b?.quoteVolume24h ?? null,
    });
  }
  rows.sort(
    (a, b) =>
      Math.abs(b.priceChangePercent ?? 0) -
        Math.abs(a.priceChangePercent ?? 0) ||
      a.asset.localeCompare(b.asset) ||
      a.exchange.localeCompare(b.exchange),
  );
  return { comparable, rows };
}

function isSnapshot(v: unknown): v is Snapshot {
  if (
    !record(v) ||
    v.kind !== "crypto-market-screener" ||
    typeof v.time !== "string" ||
    !Number.isFinite(Date.parse(v.time)) ||
    !Array.isArray(v.exchanges) ||
    !v.exchanges.every(isExchange) ||
    !Array.isArray(v.tickers) ||
    !Array.isArray(v.failures)
  )
    return false;
  const nullable = (n: unknown) =>
    n === null || (typeof n === "number" && Number.isFinite(n));
  return (
    v.failures.every(
      (f) => record(f) && isExchange(f.exchange) && typeof f.error === "string",
    ) &&
    v.tickers.every(
      (t) =>
        record(t) &&
        isExchange(t.exchange) &&
        typeof t.asset === "string" &&
        typeof t.symbol === "string" &&
        typeof t.price === "number" &&
        Number.isFinite(t.price) &&
        t.price > 0 &&
        [
          "change24hPercent",
          "high24h",
          "low24h",
          "range24hPercent",
          "rangePositionPercent",
          "quoteVolume24h",
          "bid",
          "ask",
          "spreadBps",
          "fundingRate",
        ].every((k) => nullable(t[k])),
    )
  );
}
async function load(file: string): Promise<Snapshot[]> {
  const text = await readFile(file, "utf8");
  const lines = text.split("\n");
  const snapshots: Snapshot[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line?.trim()) continue;
    let data: unknown;
    try {
      data = JSON.parse(line);
    } catch {
      throw new Error(file + ":" + (i + 1) + " is not valid JSON.");
    }
    if (!isSnapshot(data))
      throw new Error(file + ":" + (i + 1) + " is not a screener snapshot.");
    snapshots.push(data);
  }
  if (!snapshots.length) throw new Error(file + " contains no snapshots.");
  return snapshots;
}

function csv(rows: readonly object[]): string {
  const items: Record<string, unknown>[] = rows.map((r) => ({ ...r }));
  const keys = [...new Set(items.flatMap((r) => Object.keys(r)))];
  return (
    [
      keys.join(","),
      ...items.map((r) =>
        keys
          .map((k) => {
            const v = r[k];
            let text = v === null || v === undefined ? "" : String(v);
            if (typeof v === "string" && /^[=+@-]/.test(text))
              text = "'" + text;
            return /[",\r\n]/.test(text)
              ? '"' + text.replaceAll('"', '""') + '"'
              : text;
          })
          .join(","),
      ),
    ].join("\n") + "\n"
  );
}

const html = `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Crypto market screener</title>
<style>
body{font:15px system-ui,sans-serif;margin:1.5rem;color:#222}
label{display:inline-block;margin:0 .8rem .8rem 0}
input,select,button{font:inherit;padding:.25rem}
input{width:9rem}table{border-collapse:collapse;width:100%}
th,td{border-bottom:1px solid #ddd;padding:.45rem;text-align:right;white-space:nowrap}
th:first-child,td:first-child{text-align:left}.wrap{overflow:auto}
</style>
<h1>Crypto market screener</h1>
<form id="filters">
<label>Assets <input name="assets" placeholder="BTC,ETH,HYPE"></label>
<label>Exchanges <input name="exchanges" placeholder="hyperliquid,binance"></label>
<label>Minimum volume <input name="minVolume" type="number" min="0" value="1000000"></label>
<label>Minimum change % <input name="minChange" type="number" step="any"></label>
<label>Maximum change % <input name="maxChange" type="number" step="any"></label>
<label>Maximum spread (bps) <input name="maxSpread" type="number" min="0" step="any"></label>
<label>View <select name="view"><option value="markets">Markets</option><option value="assets">Combined assets</option></select></label>
<label>Sort <select name="sort">
<option value="volume">Volume</option><option value="gainers">Gainers</option>
<option value="losers">Losers</option><option value="range">24-hour range</option>
<option value="spread">Narrowest spread</option><option value="near-high">Near 24-hour high</option>
<option value="near-low">Near 24-hour low</option>
</select></label>
<label>Rows <input name="limit" type="number" min="1" max="10000" value="50"></label>
<button>Apply</button> <a id="download" href="/api/screen?format=csv">Download CSV</a>
</form>
<p id="status">Loading markets</p>
<div class="wrap"><table><thead><tr id="head"></tr></thead><tbody id="body"></tbody></table></div>
<script>
const form=document.getElementById('filters');
const status=document.getElementById('status');
function query(){
 const p=new URLSearchParams();
 for(const [k,v] of new FormData(form)){if(String(v).trim()!=='')p.set(k,String(v).trim());}
 return p.toString();
}
let generation=0;
async function refresh(){
 const current=++generation;
 try{
  const q=query();
  const response=await fetch('/api/screen?'+q);
  const data=await response.json();
  if(!response.ok)throw new Error(data.error||String(response.status));
  if(current!==generation)return;
  document.getElementById('download').setAttribute('href','/api/screen?'+q+'&format=csv');
  status.textContent=data.time+' | '+data.total+' matching results'+
   (data.failures.length?' | Failed: '+data.failures.map(f=>f.exchange+': '+f.error).join('; '):'')+
   (data.refreshError?' | Refresh failed: '+data.refreshError:'');
  const keys=data.view==='assets'
   ? ['asset','exchanges','medianPrice','medianChange24hPercent','risingExchanges','fallingExchanges','combinedQuoteVolume24h','priceDifferencePercent','exchangeList']
   : ['asset','exchange','symbol','price','quote','change24hPercent','range24hPercent','rangePositionPercent','spreadBps','quoteVolume24h','fundingRate'];
  const head=document.getElementById('head'),body=document.getElementById('body');
  head.replaceChildren();body.replaceChildren();
  for(const k of keys){const th=document.createElement('th');th.textContent=k;head.appendChild(th);}
  for(const row of data.rows){
   const tr=document.createElement('tr');
   for(const k of keys){
    const td=document.createElement('td'),v=row[k];
    td.textContent=v===null||v===undefined?'':typeof v==='number'?String(Number(v.toPrecision(7))):String(v);
    tr.appendChild(td);
   }
   body.appendChild(tr);
  }
 }catch(e){if(current===generation)status.textContent=e.message;}
}
form.addEventListener('submit',e=>{e.preventDefault();refresh();});
async function start(){
 const response=await fetch('/api/config');
 const config=await response.json();
 for(const [key,value] of Object.entries(config)){
  const element=form.elements.namedItem(key);
  if(element)element.value=String(value);
 }
 refresh();setInterval(refresh,10000);
}
start().catch(e=>{status.textContent=e.message;});
</script></html>`;

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    strict: true,
    options: {
      exchanges: { type: "string" },
      assets: { type: "string" },
      exclude: { type: "string" },
      preset: { type: "string", default: "volume" },
      "min-volume": { type: "string", default: "1000000" },
      "min-change": { type: "string" },
      "max-change": { type: "string" },
      "min-price": { type: "string" },
      "max-price": { type: "string" },
      "max-spread": { type: "string" },
      "min-exchanges": { type: "string", default: "2" },
      threshold: { type: "string", default: "1" },
      limit: { type: "string", default: "30" },
      format: { type: "string", default: "json" },
      out: { type: "string" },
      input: { type: "string" },
      interval: { type: "string", default: "60" },
      count: { type: "string", default: "10" },
      timeout: { type: "string", default: "30" },
      port: { type: "string", default: "8797" },
      hip3: { type: "boolean", default: false },
      "include-bitget-area": { type: "boolean", default: false },
      strict: { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
  });
  const command = positionals[0] ?? "help";
  if (values.help || command === "help") {
    console.log(
      [
        "Usage: node crypto-market-screener-api.mts <command> [options]",
        "Commands: screen, assets, summary, record, diff, serve",
        "Exchanges: " + EXCHANGES.join(","),
        "Sorts: " + SORTS.join(","),
        "Options: --exchanges, --assets, --exclude, --preset, --min-volume,",
        " --min-change, --max-change, --min-price, --max-price, --max-spread,",
        " --min-exchanges, --threshold, --limit, --format, --out, --input,",
        " --interval, --count, --timeout, --port, --hip3, --include-bitget-area, --strict",
      ].join("\n"),
    );
    return;
  }
  if (positionals.length > 1) throw new Error("Supply only one command.");
  if (
    !["screen", "assets", "summary", "record", "diff", "serve"].includes(
      command,
    )
  ) {
    throw new Error(
      "Unknown command " + command + ". Use --help to list commands.",
    );
  }
  function exchangesFrom(value?: string): Exchange[] {
    const ex =
      value === undefined
        ? [...EXCHANGES]
        : list(value, false).map((s) => s.toLowerCase());
    return ex.map((e) => {
      if (!isExchange(e)) throw new Error("Unknown exchange: " + e);
      return e;
    });
  }
  const exchanges = [...new Set(exchangesFrom(values.exchanges))];
  includeHip3 = values.hip3 ?? false;
  includeBitgetArea =
    includeBitgetArea || (values["include-bitget-area"] ?? false);
  const f: Filters = {
    minVolume: numeric(values["min-volume"] ?? "1000000", "min-volume", 0),
    assets: list(values.assets),
    exclude: list(values.exclude),
  };
  if (values["min-change"] !== undefined)
    f.minChange = numeric(values["min-change"], "min-change");
  if (values["max-change"] !== undefined)
    f.maxChange = numeric(values["max-change"], "max-change");
  if (values["min-price"] !== undefined)
    f.minPrice = numeric(values["min-price"], "min-price", 0);
  if (values["max-price"] !== undefined)
    f.maxPrice = numeric(values["max-price"], "max-price", 0);
  if (values["max-spread"] !== undefined)
    f.maxSpread = numeric(values["max-spread"], "max-spread", 0);
  if (
    f.minPrice !== undefined &&
    f.maxPrice !== undefined &&
    f.minPrice > f.maxPrice
  ) {
    throw new Error("--min-price cannot exceed --max-price.");
  }
  if (
    f.minChange !== undefined &&
    f.maxChange !== undefined &&
    f.minChange > f.maxChange
  ) {
    throw new Error("--min-change cannot exceed --max-change.");
  }
  const preset = values.preset ?? "volume";
  if (!isSort(preset))
    throw new Error("--preset must be one of " + SORTS.join(", "));
  const limit = integer(values.limit ?? "30", "limit", 1, 100000);
  const timeout = integer(values.timeout ?? "30", "timeout", 1, 300) * 1000;
  const threshold = numeric(values.threshold ?? "1", "threshold", 0);
  const minExchanges = integer(
    values["min-exchanges"] ?? "2",
    "min-exchanges",
    1,
    10,
  );
  const format = values.format ?? "json";
  if (!["json", "csv", "table"].includes(format))
    throw new Error("--format must be json, csv or table.");

  function assets(
    rows: Ticker[],
    filters: Filters,
    mode: Sort,
    minimum: number,
  ) {
    const result = aggregate(filter(rows, filters)).filter(
      (r) => r.exchanges >= minimum,
    );
    if (mode === "price") {
      return result.sort((a, b) => order(a.medianPrice, b.medianPrice, -1));
    }
    if (mode === "gainers" || mode === "losers") {
      return result
        .filter(
          (r) =>
            r.medianChange24hPercent !== null &&
            (mode === "gainers"
              ? r.medianChange24hPercent > 0
              : r.medianChange24hPercent < 0),
        )
        .sort((a, b) =>
          order(
            a.medianChange24hPercent,
            b.medianChange24hPercent,
            mode === "gainers" ? -1 : 1,
          ),
        );
    }
    if (mode !== "volume")
      throw new Error(
        "Combined assets support volume, gainers, losers and price sorting.",
      );
    return result.sort((a, b) =>
      order(a.combinedQuoteVolume24h, b.combinedQuoteVolume24h, -1),
    );
  }

  async function output(data: readonly object[] | object) {
    if (format === "csv" && !Array.isArray(data))
      throw new Error("CSV output is available for list commands.");
    if (format === "table" && Array.isArray(data) && !values.out) {
      console.table(data);
      return;
    }
    const text =
      format === "csv" && Array.isArray(data)
        ? csv(data)
        : JSON.stringify(data, null, 2) + "\n";
    if (values.out) {
      await mkdir(dirname(values.out), { recursive: true });
      await writeFile(values.out, text, { flag: "wx", mode: 0o600 });
      console.error("Saved " + values.out);
    } else process.stdout.write(text);
  }
  function restrict(s: Snapshot): Snapshot {
    if (values.exchanges === undefined) return s;
    return {
      ...s,
      exchanges: s.exchanges.filter((e) => exchanges.includes(e)),
      failures: s.failures.filter((e) => exchanges.includes(e.exchange)),
      tickers: s.tickers.filter((t) => exchanges.includes(t.exchange)),
    };
  }
  async function single(): Promise<Snapshot> {
    if (values.input) {
      const saved = await load(values.input);
      const last = saved[saved.length - 1];
      if (!last) throw new Error("No saved snapshot.");
      return restrict(last);
    }
    return scan(exchanges, timeout);
  }
  function report(s: Snapshot) {
    for (const failure of s.failures) {
      console.error(failure.exchange + ": " + failure.error);
    }
    if (values.strict && s.failures.length) process.exitCode = 1;
  }

  if (command === "screen" || command === "assets" || command === "summary") {
    const s = await single();
    report(s);
    if (command === "screen") {
      await output(sort(filter(s.tickers, f), preset).slice(0, limit));
    } else if (command === "assets") {
      await output(assets(s.tickers, f, preset, minExchanges).slice(0, limit));
    } else {
      const matched = filter(s.tickers, f);
      await output(
        s.exchanges.map((exchange) => {
          const rows = matched.filter((r) => r.exchange === exchange);
          const failure = s.failures.find((e) => e.exchange === exchange);
          return {
            exchange,
            status: failure ? "failed" : "ok",
            error: failure?.error ?? null,
            markets: s.tickers.filter((r) => r.exchange === exchange).length,
            matchingMarkets: rows.length,
            rising: rows.filter(
              (r) => r.change24hPercent !== null && r.change24hPercent > 0,
            ).length,
            falling: rows.filter(
              (r) => r.change24hPercent !== null && r.change24hPercent < 0,
            ).length,
            unavailableChange: rows.filter((r) => r.change24hPercent === null)
              .length,
            combinedQuoteVolume24h: rows.reduce(
              (sum, r) => sum + (r.quoteVolume24h ?? 0),
              0,
            ),
            responseMs: s.timingsMs?.[exchange] ?? null,
          };
        }),
      );
    }
    return;
  }

  if (command === "diff") {
    if (!values.input)
      throw new Error(
        "Use --input with a recording, for example --input scans.jsonl.",
      );
    const saved = (await load(values.input)).map(restrict);
    const last = saved[saved.length - 1];
    const before = saved[0];
    if (!before || !last || saved.length < 2)
      throw new Error("The recording needs at least two snapshots.");
    const result = diff(before, last, f, threshold);
    if (!result.comparable.length)
      throw new Error("No exchange returned data in both snapshots.");
    await output(result.rows.slice(0, limit));
    return;
  }

  if (command === "record") {
    if (!values.out)
      throw new Error("Use --out to specify a new JSON Lines recording file.");
    const count = integer(values.count ?? "10", "count", 1, 10000);
    const interval = integer(values.interval ?? "60", "interval", 10, 86400);
    const file = values.out;
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, "", { flag: "wx", mode: 0o600 });
    let stopped = false;
    let wake: (() => void) | undefined;
    const stop = () => {
      stopped = true;
      wake?.();
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    let previous: Snapshot | undefined;
    try {
      for (let i = 0; i < count && !stopped; i++) {
        try {
          const s = await scan(exchanges, timeout);
          await appendFile(file, JSON.stringify(s) + "\n");
          report(s);
          const changes = previous ? diff(previous, s, f, threshold).rows : [];
          console.log(
            JSON.stringify({
              time: s.time,
              markets: s.tickers.length,
              matchingMarkets: filter(s.tickers, f).length,
              failedExchanges: s.failures.map((e) => e.exchange),
              changes: changes.slice(0, limit),
              changeCount: changes.length,
            }),
          );
          previous = s;
        } catch (e) {
          throw new Error("Recording stopped: " + describe(e));
        }
        if (i + 1 < count && !stopped) {
          await new Promise<void>((resolve) => {
            const timer = setTimeout(() => {
              wake = undefined;
              resolve();
            }, interval * 1000);
            wake = () => {
              clearTimeout(timer);
              wake = undefined;
              resolve();
            };
          });
        }
      }
    } finally {
      process.removeListener("SIGINT", stop);
      process.removeListener("SIGTERM", stop);
    }
    return;
  }

  const port = integer(values.port ?? "8797", "port", 1, 65535);
  const interval = integer(values.interval ?? "60", "interval", 10, 86400);
  let latest = await single();
  let refreshError: string | null = null;
  const server = createServer((req, res) => {
    const host = req.headers.host;
    if (host !== "127.0.0.1:" + port && host !== "localhost:" + port) {
      res.writeHead(403).end();
      return;
    }
    if (req.method !== "GET") {
      res.writeHead(405).end();
      return;
    }
    const url = new URL(req.url ?? "/", "http://127.0.0.1:" + port);
    if (url.pathname === "/") {
      res
        .writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
        .end(html);
      return;
    }
    if (url.pathname === "/api/config") {
      const config: Record<string, string | number> = {
        minVolume: f.minVolume,
        sort: preset,
        limit,
      };
      if (f.assets.length) config.assets = f.assets.join(",");
      if (f.minChange !== undefined) config.minChange = f.minChange;
      if (f.maxChange !== undefined) config.maxChange = f.maxChange;
      if (f.maxSpread !== undefined) config.maxSpread = f.maxSpread;
      res
        .writeHead(200, {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
        })
        .end(JSON.stringify(config));
      return;
    }
    if (url.pathname !== "/api/screen") {
      res.writeHead(404).end();
      return;
    }
    try {
      const p = url.searchParams;
      const selected = new Set(
        p.has("exchanges")
          ? exchangesFrom(p.get("exchanges") ?? "")
          : latest.exchanges,
      );
      for (const e of selected) {
        if (!latest.exchanges.includes(e))
          throw new Error(e + " was not selected when the server started.");
      }
      const local: Filters = {
        minVolume:
          p.has("min-volume") || p.has("minVolume")
            ? numeric(
                p.get("minVolume") ?? p.get("min-volume") ?? "",
                "min-volume",
                0,
              )
            : f.minVolume,
        assets: p.has("assets") ? list(p.get("assets") ?? "") : f.assets,
        exclude: p.has("exclude") ? list(p.get("exclude") ?? "") : f.exclude,
      };
      const names = [
        ["minChange", "minChange"],
        ["maxChange", "maxChange"],
        ["minPrice", "minPrice"],
        ["maxPrice", "maxPrice"],
        ["maxSpread", "maxSpread"],
      ] as const;
      for (const [param, field] of names) {
        const v = p.get(param);
        if (v !== null)
          local[field] = numeric(
            v,
            param,
            field === "maxSpread" || field.endsWith("Price") ? 0 : -Infinity,
          );
        else if (f[field] !== undefined) local[field] = f[field];
      }
      const mode = p.get("sort") ?? preset;
      if (!isSort(mode)) throw new Error("Unknown sorting option.");
      const view = p.get("view") ?? "markets";
      if (view !== "markets" && view !== "assets")
        throw new Error("Unknown view.");
      const n = integer(p.get("limit") ?? String(limit), "limit", 1, 100000);
      const rows = latest.tickers.filter((t) => selected.has(t.exchange));
      const result =
        view === "assets"
          ? assets(
              rows,
              local,
              mode,
              p.has("min-exchanges")
                ? integer(p.get("min-exchanges") ?? "", "min-exchanges", 1, 10)
                : minExchanges,
            )
          : sort(filter(rows, local), mode);
      if (p.get("format") === "csv") {
        res
          .writeHead(200, {
            "Content-Type": "text/csv; charset=utf-8",
            "Cache-Control": "no-store",
          })
          .end(csv(result.slice(0, n)));
      } else {
        res
          .writeHead(200, {
            "Content-Type": "application/json",
            "Cache-Control": "no-store",
          })
          .end(
            JSON.stringify({
              time: latest.time,
              view,
              total: result.length,
              rows: result.slice(0, n),
              failures: latest.failures,
              refreshError,
            }),
          );
      }
    } catch (e) {
      res
        .writeHead(400, { "Content-Type": "application/json" })
        .end(JSON.stringify({ error: describe(e) }));
    }
  });
  report(latest);
  let refreshing = false;
  const timer = values.input
    ? undefined
    : setInterval(() => {
        if (refreshing) return;
        refreshing = true;
        scan(exchanges, timeout)
          .then((s) => {
            latest = s;
            refreshError = null;
          })
          .catch((e: unknown) => {
            refreshError = describe(e);
          })
          .finally(() => {
            refreshing = false;
          });
      }, interval * 1000);
  await new Promise<void>((resolve, reject) => {
    function stop() {
      if (timer) clearInterval(timer);
      server.close();
      server.closeAllConnections();
      resolve();
    }
    server.once("error", (e) => {
      if (timer) clearInterval(timer);
      reject(e);
    });
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    server.listen(port, "127.0.0.1", () =>
      console.error("Dashboard: http://127.0.0.1:" + port),
    );
  });
}

function terminate(code: number) {
  process.exitCode = code;
  process.stdout.write("", () => {
    process.stderr.write("", () => process.exit(code));
  });
}
main()
  .then(() => terminate(Number(process.exitCode ?? 0)))
  .catch((e: unknown) => {
    console.error(describe(e));
    terminate(1);
  });
