import {
  RestClient as HyperliquidClient,
  type PerpMetaAndAssetContexts,
  type GetCandlesRequest,
} from "@siebly/hyperliquid-api";
import { MainClient as BinanceClient, type KlinesParams } from "binance";
import {
  RestClientV5 as BybitClient,
  type GetTickersParamsV5,
  type GetKlineParamsV5,
} from "bybit-api";
import { RestClient as OkxClient, type CandleRequest } from "okx-api";
import {
  RestClientV2 as BitgetClient,
  type SpotCandlesRequestV2,
  type SpotHistoricCandlesRequestV2,
  type SpotCandlestickV2,
} from "bitget-api";
import {
  SpotClient as KucoinClient,
  type GetSpotKlinesRequest,
} from "kucoin-api";
import { RestClient as GateClient, type GetSpotCandlesReq } from "gateio-api";
import {
  CBAdvancedTradeClient as CoinbaseClient,
  type GetAdvTradePublicProductsRequest,
  type GetAdvTradePublicProductCandlesRequest,
} from "coinbase-api";
import {
  SpotClient as KrakenClient,
  type SpotAssetPair,
  type SpotGetOHLCParams,
} from "@siebly/kraken-api";
import {
  SpotClient as HtxClient,
  FuturesClient as HtxFuturesClient,
  type FuturesGetKlinesReq,
} from "@siebly/htx-api";
import { createServer, type IncomingMessage } from "node:http";
import { parseArgs } from "node:util";
import { timingSafeEqual } from "node:crypto";
import {
  buildSchema,
  execute,
  GraphQLEnumType,
  GraphQLError,
  GraphQLObjectType,
  Kind,
  parse,
  printSchema,
  validate,
  type DocumentNode,
  type FragmentDefinitionNode,
  type SelectionSetNode,
} from "graphql";
import type { PerpAssetContext } from "@siebly/hyperliquid-api";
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
      const client = new HtxClient();
      const res = await client.getTickers();
      check(res.status === "ok", res.status);
      const listed = res.data.filter((t) => wanted.has(t.symbol));
      await Promise.all(
        listed.map(async ({ symbol }) => {
          const detail = await client.get24hMarketSummary({ symbol });
          check(detail.status === "ok", detail.status);
          const t = detail.tick;
          if (!t) return;
          add(symbol, {
            price: t.close,
            open: t.open,
            high: t.high,
            low: t.low,
            volume: t.amount,
            quoteVolume: t.vol,
          });
        }),
      );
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

function isExchange(value: string): value is Exchange {
  return (EXCHANGES as readonly string[]).includes(value);
}

const INTERVAL_MS = {
  "1m": 60_000,
  "5m": 300_000,
  "15m": 900_000,
  "1h": 3_600_000,
  "4h": 14_400_000,
  "1d": 86_400_000,
};
type Interval = keyof typeof INTERVAL_MS;

const PAGE_SIZE = {
  hyperliquid: 1000,
  binance: 1000,
  bybit: 1000,
  okx: 300,
  bitget: 200,
  kucoin: 1000,
  gateio: 1000,
  coinbase: 300,
  kraken: 10_000,
  htx: 500,
};

interface Candle {
  exchange: Exchange;
  symbol: string;
  interval: Interval;
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

interface Series {
  exchange: Exchange;
  asset: string;
  interval: Interval;
}

type Mapping<T> = Record<Interval, T>;

const BYBIT_INTERVALS: Mapping<GetKlineParamsV5["interval"]> = {
  "1m": "1",
  "5m": "5",
  "15m": "15",
  "1h": "60",
  "4h": "240",
  "1d": "D",
};
const OKX_INTERVALS: Mapping<NonNullable<CandleRequest["bar"]>> = {
  "1m": "1m",
  "5m": "5m",
  "15m": "15m",
  "1h": "1H",
  "4h": "4H",
  "1d": "1Dutc",
};
const BITGET_INTERVALS: Mapping<SpotCandlesRequestV2["granularity"]> = {
  "1m": "1min",
  "5m": "5min",
  "15m": "15min",
  "1h": "1h",
  "4h": "4h",
  "1d": "1Dutc",
};
const KUCOIN_INTERVALS: Mapping<GetSpotKlinesRequest["type"]> = {
  "1m": "1min",
  "5m": "5min",
  "15m": "15min",
  "1h": "1hour",
  "4h": "4hour",
  "1d": "1day",
};
const COINBASE_INTERVALS: Mapping<
  GetAdvTradePublicProductCandlesRequest["granularity"]
> = {
  "1m": "ONE_MINUTE",
  "5m": "FIVE_MINUTE",
  "15m": "FIFTEEN_MINUTE",
  "1h": "ONE_HOUR",
  "4h": "ONE_HOUR",
  "1d": "ONE_DAY",
};
const KRAKEN_INTERVALS: Mapping<NonNullable<SpotGetOHLCParams["interval"]>> = {
  "1m": 1,
  "5m": 5,
  "15m": 15,
  "1h": 60,
  "4h": 240,
  "1d": 1440,
};
const HTX_INTERVALS: Mapping<FuturesGetKlinesReq["period"]> = {
  "1m": "1min",
  "5m": "5min",
  "15m": "15min",
  "1h": "60min",
  "4h": "4hour",
  "1d": "1day",
};

function candle(
  s: Series,
  symbol: string,
  timestamp: number | string,
  open: number | string,
  high: number | string,
  low: number | string,
  close: number | string,
  volume: number | string,
): Candle {
  const fields = { timestamp, open, high, low, close, volume };
  for (const [name, value] of Object.entries(fields)) {
    if (
      value === undefined ||
      value === null ||
      value === "" ||
      !Number.isFinite(Number(value))
    ) {
      throw new Error(
        `${s.exchange} returned an invalid ${name} value for ${symbol}`,
      );
    }
  }
  return {
    exchange: s.exchange,
    symbol,
    interval: s.interval,
    timestamp: Number(timestamp),
    open: Number(open),
    high: Number(high),
    low: Number(low),
    close: Number(close),
    volume: Number(volume),
  };
}

function rowsOrThrow<T>(rows: T[] | undefined | null, exchange: Exchange): T[] {
  if (!Array.isArray(rows))
    throw new Error(`${exchange} returned an invalid candle response`);
  return rows;
}

const BITGET_RECENT_MS = 28 * 86_400_000;

interface Window {
  start: number;
  end: number;
}

const sec = (ms: number): number => Math.floor(ms / 1000);

async function requestWindow(s: Series, w: Window): Promise<Candle[]> {
  const { exchange, asset: base, interval } = s;
  const quote = "USDT";
  const limit = Math.ceil((w.end - w.start) / INTERVAL_MS[interval]);
  const last = w.end - 1;
  const pair = `${base}${quote}`;
  const dashed = `${base}-${quote}`;

  switch (exchange) {
    case "hyperliquid": {
      const params: GetCandlesRequest = {
        coin: base,
        interval,
        startTime: w.start,
        endTime: last,
      };
      const rows = await hyperliquid.getCandles(params);
      return rowsOrThrow(rows, exchange).map((k) =>
        candle(s, base, k.t, k.o, k.h, k.l, k.c, k.v),
      );
    }
    case "binance": {
      const params: KlinesParams = {
        symbol: pair,
        interval,
        startTime: w.start,
        endTime: last,
        limit,
      };
      const rows = await binance.getKlines(params);
      return rowsOrThrow(rows, exchange).map((k) =>
        candle(s, pair, k[0], k[1], k[2], k[3], k[4], k[5]),
      );
    }
    case "bybit": {
      const params: GetKlineParamsV5 = {
        category: "spot",
        symbol: pair,
        interval: BYBIT_INTERVALS[interval],
        start: w.start,
        end: last,
        limit,
      };
      const res = await bybit.getKline(params);
      return rowsOrThrow(res.result?.list, exchange).map((k) =>
        candle(s, pair, Number(k[0]), k[1], k[2], k[3], k[4], k[5]),
      );
    }
    case "okx": {
      const params: CandleRequest = {
        instId: dashed,
        bar: OKX_INTERVALS[interval],
        before: String(w.start - 1),
        after: String(w.end),
        limit: String(limit),
      };
      if (w.start === 0) delete params.before;
      const rows = await okx.getHistoricCandles(params);
      return rowsOrThrow(rows, exchange).map((k) =>
        candle(s, dashed, Number(k[0]), k[1], k[2], k[3], k[4], k[5]),
      );
    }
    case "bitget": {
      const granularity = BITGET_INTERVALS[interval];
      // Bitget historical candles are used for older data.
      let rows: SpotCandlestickV2[];
      if (w.start >= Date.now() - BITGET_RECENT_MS) {
        const params: SpotCandlesRequestV2 = {
          symbol: pair,
          granularity,
          startTime: String(w.start - 1),
          endTime: String(last),
          limit: String(limit),
        };
        rows = (await bitget.getSpotCandles(params)).data;
      } else {
        const params: SpotHistoricCandlesRequestV2 = {
          symbol: pair,
          granularity,
          endTime: String(w.end),
          limit: String(limit),
        };
        rows = (await bitget.getSpotHistoricCandles(params)).data;
      }
      return rowsOrThrow(rows, exchange).map((k) =>
        candle(s, pair, Number(k[0]), k[1], k[2], k[3], k[4], k[5]),
      );
    }
    case "kucoin": {
      const params: GetSpotKlinesRequest = {
        symbol: dashed,
        type: KUCOIN_INTERVALS[interval],
        startAt: sec(w.start),
        endAt: sec(last),
      };
      const res = await kucoin.getKlines(params);
      return rowsOrThrow(res.data, exchange).map((k) =>
        candle(s, dashed, Number(k[0]) * 1000, k[1], k[3], k[4], k[2], k[5]),
      );
    }
    case "gateio": {
      const symbol = `${base}_${quote}`;
      const params: GetSpotCandlesReq = {
        currency_pair: symbol,
        interval,
        from: sec(w.start),
        to: sec(last),
      };
      const rows = await gateio.getSpotCandles(params);
      return rowsOrThrow(rows, exchange).map((k) =>
        candle(s, symbol, Number(k[0]) * 1000, k[5], k[3], k[4], k[2], k[6]),
      );
    }
    case "coinbase": {
      const symbol = `${base}-${quote === "USDT" ? "USD" : quote}`;
      const params: GetAdvTradePublicProductCandlesRequest = {
        product_id: symbol,
        start: String(sec(w.start)),
        end: String(sec(last)),
        granularity: COINBASE_INTERVALS[interval],
        limit,
      };
      const res = await coinbase.getPublicProductCandles(params);
      return rowsOrThrow(res.candles, exchange).map((k) =>
        candle(
          s,
          symbol,
          Number(k.start) * 1000,
          k.open,
          k.high,
          k.low,
          k.close,
          k.volume,
        ),
      );
    }
    case "kraken": {
      const symbol = `${base}${quote === "USDT" ? "USD" : quote}`;
      const params: SpotGetOHLCParams = {
        pair: symbol,
        interval: KRAKEN_INTERVALS[interval],
        since: Math.max(0, sec(w.start) - 1),
      };
      const res = await kraken.getCandles(params);
      const key = Object.keys(res.result ?? {}).find((k) => k !== "last");
      if (!key) return [];
      const rows = res.result[key];
      if (!Array.isArray(rows))
        throw new Error("kraken returned an invalid candle response");
      return rows.map((k) =>
        candle(s, symbol, Number(k[0]) * 1000, k[1], k[2], k[3], k[4], k[6]),
      );
    }
    case "htx": {
      const params: FuturesGetKlinesReq = {
        contract_code: dashed,
        period: HTX_INTERVALS[interval],
        from: sec(w.start),
        to: sec(last),
      };
      const res = await htx.getLinearSwapKlines(params);
      return rowsOrThrow(res.data, exchange).map((k) =>
        candle(
          s,
          dashed,
          k.id * 1000,
          k.open,
          k.high,
          k.low,
          k.close,
          k.amount,
        ),
      );
    }
    default: {
      const exhaustive: never = exchange;
      throw new Error(`Unsupported exchange "${String(exhaustive)}"`);
    }
  }
}

interface Download {
  exchange: Exchange;
  candles: Candle[];
  missing: number[];
  requests: number;
  error?: string;
}

async function download(
  series: Series,
  start: number,
  end: number,
): Promise<Download> {
  const { exchange, interval } = series;
  const step = INTERVAL_MS[interval];
  const sourceInterval: Interval =
    exchange === "coinbase" && interval === "4h"
      ? "1h"
      : exchange === "htx" && interval === "1d"
        ? "4h"
        : interval;
  const sourceStep = INTERVAL_MS[sourceInterval];
  const ratio = step / sourceStep;
  // Keep each page on whole output intervals, so aggregation never spans pages.
  const pageSteps = Math.max(1, Math.floor(PAGE_SIZE[exchange] / ratio));
  const collected = new Map<number, Candle>();
  let requests = 0;
  let failure: string | undefined;

  try {
    for (let cursor = start; cursor < end; cursor += pageSteps * step) {
      const window = {
        start: cursor,
        end: Math.min(end, cursor + pageSteps * step),
      };
      requests++;
      const rows = await withTimeout(
        requestWindow({ ...series, interval: sourceInterval }, window),
        exchange,
      );
      for (const row of rows) {
        if (row.timestamp >= window.start && row.timestamp < window.end) {
          if (row.timestamp % sourceStep !== 0) {
            throw new Error(
              `${exchange} returned a candle that is not aligned to UTC`,
            );
          }
          collected.set(row.timestamp, row);
        }
      }
    }
  } catch (error) {
    failure = errorMessage(error);
  }

  const candles: Candle[] = [];
  const missing: number[] = [];
  for (let time = start; time < end; time += step) {
    const parts: Candle[] = [];
    for (let offset = 0; offset < step; offset += sourceStep) {
      const part = collected.get(time + offset);
      if (part) parts.push(part);
    }
    // Never invent a candle. An aggregated candle needs every source interval.
    if (parts.length !== ratio) {
      missing.push(time);
      continue;
    }
    const [first] = parts;
    const last = parts[parts.length - 1];
    if (!first || !last) continue;
    candles.push({
      ...first,
      interval,
      high: Math.max(...parts.map((part) => part.high)),
      low: Math.min(...parts.map((part) => part.low)),
      close: last.close,
      volume: parts.reduce((sum, part) => sum + part.volume, 0),
    });
  }
  return {
    exchange,
    candles,
    missing,
    requests,
    ...(failure ? { error: failure } : {}),
  };
}

const { values: args } = parseArgs({
  options: {
    testnet: { type: "boolean", default: false },
    port: { type: "string", default: "4000" },
    host: { type: "string", default: "127.0.0.1" },
    cors: { type: "string" },
    schema: { type: "boolean", default: false },
    help: { type: "boolean", default: false },
  },
});

const testnet = args.testnet ?? false;
const available: Exchange[] = testnet ? ["hyperliquid"] : [...EXCHANGES];
const hyperliquid = new HyperliquidClient({ testnet });
const binance = new BinanceClient();
const bybit = new BybitClient();
const okx = new OkxClient();
const bitget = new BitgetClient();
const kucoin = new KucoinClient();
const gateio = new GateClient();
const htx = new HtxFuturesClient();
const coinbase = new CoinbaseClient();

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error) ?? String(error);
  } catch {
    return String(error);
  }
}

async function withTimeout<T>(
  request: Promise<T>,
  exchange: Exchange,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      request,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(exchange + " request timed out")),
          20_000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function quoteFor(exchange: Exchange): Ticker["quote"] {
  return exchange === "hyperliquid"
    ? "USDC"
    : exchange === "coinbase" || exchange === "kraken"
      ? "USD"
      : "USDT";
}

function marketFor(exchange: Exchange, history: boolean): "spot" | "perpetual" {
  return exchange === "hyperliquid" || (history && exchange === "htx")
    ? "perpetual"
    : "spot";
}

function medianOrNull(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const m = Math.floor(sorted.length / 2);
  const high = sorted[m];
  const low = sorted[m - 1];
  if (high === undefined) return null;
  return sorted.length % 2 === 1 || low === undefined ? high : (low + high) / 2;
}

class UserInputError extends GraphQLError {
  constructor(message: string) {
    super(message, { extensions: { code: "BAD_USER_INPUT" } });
  }
}

const cache = new Map<string, { expires: number; value: Promise<unknown> }>();

function cached<T>(
  key: string,
  ttl: number,
  load: () => Promise<T>,
): Promise<T> {
  const current = cache.get(key);
  if (current && current.expires > Date.now()) {
    return current.value as Promise<T>;
  }
  if (cache.size >= 500) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.delete(key);
  const value = Promise.resolve().then(load);
  cache.set(key, { expires: Date.now() + ttl, value });
  value.catch(() => {
    if (cache.get(key)?.value === value) cache.delete(key);
  });
  return value;
}

interface Issue {
  exchange: Exchange;
  asset: string;
  code: "EXCHANGE_UNAVAILABLE" | "MARKET_NOT_FOUND" | "INCOMPLETE_DATA";
  message: string;
}

type CachedTicker = Ticker & { fetchedAt: string };

interface TickerBatch {
  tickers: CachedTicker[];
  issues: Issue[];
}

async function loadTickers(
  exchange: Exchange,
  assets: string[],
): Promise<TickerBatch> {
  const key = JSON.stringify(["tickers", exchange, [...assets].sort()]);
  try {
    return await cached(key, 10_000, async () => {
      const result = await withTimeout(
        fetchTickers(exchange, assets),
        exchange,
      );
      const fetchedAt = new Date().toISOString();
      return {
        tickers: result.tickers.map((ticker) => ({ ...ticker, fetchedAt })),
        issues: result.missing.map(
          (asset): Issue => ({
            exchange,
            asset,
            code: "MARKET_NOT_FOUND",
            message: "No valid price returned for this market",
          }),
        ),
      };
    });
  } catch (error) {
    console.error(exchange + " ticker request failed:", errorMessage(error));
    return {
      tickers: [],
      issues: assets.map(
        (asset): Issue => ({
          exchange,
          asset,
          code: "EXCHANGE_UNAVAILABLE",
          message: exchange + " is temporarily unavailable",
        }),
      ),
    };
  }
}

interface PendingTicker {
  asset: string;
  resolve: (value: TickerBatch) => void;
}

interface Context {
  loaders: Map<Exchange, PendingTicker[]>;
  dataFields: number;
}

function loadNestedTicker(
  context: Context,
  exchange: Exchange,
  asset: string,
): Promise<TickerBatch> {
  return new Promise((resolve) => {
    const existing = context.loaders.get(exchange);
    if (existing) {
      existing.push({ asset, resolve });
      return;
    }
    const pending: PendingTicker[] = [{ asset, resolve }];
    context.loaders.set(exchange, pending);
    setImmediate(() => {
      context.loaders.delete(exchange);
      const assets = [...new Set(pending.map((item) => item.asset))];
      void (async () => {
        const combined: TickerBatch = { tickers: [], issues: [] };
        for (let i = 0; i < assets.length; i += 10) {
          const part = await loadTickers(exchange, assets.slice(i, i + 10));
          combined.tickers.push(...part.tickers);
          combined.issues.push(...part.issues);
        }
        for (const item of pending) {
          item.resolve({
            tickers: combined.tickers.filter((t) => t.asset === item.asset),
            issues: combined.issues.filter(
              (issue) => issue.asset === item.asset,
            ),
          });
        }
      })().catch(() => {
        for (const item of pending) {
          item.resolve({
            tickers: [],
            issues: [
              {
                exchange,
                asset: item.asset,
                code: "EXCHANGE_UNAVAILABLE",
                message: exchange + " is temporarily unavailable",
              },
            ],
          });
        }
      });
    });
  });
}

function assetName(value: unknown): string {
  if (typeof value !== "string")
    throw new UserInputError("Asset must be a string");
  const name = value.trim().toUpperCase();
  if (!/^[A-Z0-9]{1,20}$/.test(name)) {
    throw new UserInputError(
      "Asset names must contain 1 to 20 letters or digits",
    );
  }
  return name;
}

// HIP-3 and k-prefixed Hyperliquid coins are case-sensitive.
function coinName(value: unknown): string {
  if (
    typeof value !== "string" ||
    !/^[A-Za-z0-9]{1,20}(:[A-Za-z0-9._-]{1,30})?$/.test(value)
  ) {
    throw new UserInputError("Invalid Hyperliquid coin name");
  }
  return value;
}

function list<T>(
  values: readonly T[] | null | undefined,
  fallback: readonly T[],
  max: number,
  name: string,
): T[] {
  const result = [...new Set(values ?? fallback)];
  if (result.length < 1 || result.length > max) {
    throw new UserInputError(
      name + " must contain between 1 and " + max + " items",
    );
  }
  return result;
}

function exchangeName(value: unknown): Exchange {
  const name = typeof value === "string" ? value.toLowerCase() : "";
  if (!isExchange(name)) throw new UserInputError("Unknown exchange");
  if (!available.includes(name)) {
    throw new UserInputError("Testnet mode supports only Hyperliquid");
  }
  return name;
}

function chooseExchanges(
  values: readonly string[] | null | undefined,
  quote?: string | null,
): Exchange[] {
  const selected = list(values?.map(exchangeName), available, 10, "exchanges");
  if (!quote) return selected;
  const filtered = selected.filter((exchange) => quoteFor(exchange) === quote);
  if (!filtered.length) {
    throw new UserInputError(
      "None of the selected exchanges uses the requested quote currency",
    );
  }
  return filtered;
}

function integer(
  value: number,
  min: number,
  max: number,
  name: string,
): number {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new UserInputError(name + " must be between " + min + " and " + max);
  }
  return value;
}

async function prices(
  assetValues: readonly string[],
  exchangeValues?: readonly string[] | null,
  quote?: string | null,
) {
  const assets = list(assetValues.map(assetName), [], 10, "assets");
  const exchanges = chooseExchanges(exchangeValues, quote);
  const batches = await Promise.all(
    exchanges.map((exchange) => loadTickers(exchange, assets)),
  );
  return summarise({
    tickers: batches.flatMap((batch) => batch.tickers),
    issues: batches.flatMap((batch) => batch.issues),
  });
}

interface Summary {
  asset: string;
  quote: Ticker["quote"];
  median: number | null;
  lowest: number | null;
  highest: number | null;
  count: number;
}

function summarise(batch: TickerBatch): TickerBatch & {
  environment: string;
  summaries: Summary[];
} {
  const groups = new Map<string, CachedTicker[]>();
  for (const ticker of batch.tickers) {
    const key = ticker.asset + ":" + ticker.quote;
    const group = groups.get(key);
    if (group) group.push(ticker);
    else groups.set(key, [ticker]);
  }
  const summaries: Summary[] = [];
  for (const group of groups.values()) {
    const first = group[0];
    if (!first) continue;
    const values = group.map((ticker) => ticker.price);
    summaries.push({
      asset: first.asset,
      quote: first.quote,
      median: medianOrNull(values),
      lowest: Math.min(...values),
      highest: Math.max(...values),
      count: values.length,
    });
  }
  return {
    ...batch,
    environment: testnet ? "Hyperliquid Testnet" : "Mainnet",
    summaries,
  };
}

const candleIntervals = {
  M1: "1m",
  M5: "5m",
  M15: "15m",
  H1: "1h",
  H4: "4h",
  D1: "1d",
} as const satisfies Record<string, Interval>;

interface CandleArgs {
  asset?: string;
  exchange?: string;
  interval?: keyof typeof candleIntervals;
  limit?: number;
}

async function candles(input: CandleArgs) {
  const exchange = exchangeName(input.exchange ?? "HYPERLIQUID");
  const asset = assetName(input.asset);
  const interval = candleIntervals[input.interval ?? "H1"];
  const limit = integer(input.limit ?? 24, 1, 100, "limit");
  if (exchange === "htx" && interval === "1d" && limit > 30) {
    throw new UserInputError("HTX daily candles support a limit of up to 30");
  }
  if (exchange === "coinbase" && interval === "4h" && limit > 72) {
    throw new UserInputError(
      "Coinbase four-hour candles support a limit of up to 72",
    );
  }
  const step = INTERVAL_MS[interval];
  const end = Math.floor(Date.now() / step) * step;
  const start = end - limit * step;
  const key = JSON.stringify([
    "candles",
    exchange,
    asset,
    interval,
    start,
    end,
  ]);
  try {
    const result = await cached(key, 10_000, async () => {
      const data = await withTimeout(
        download({ exchange, asset, interval }, start, end),
        exchange,
      );
      if (data.error && !data.candles.length) throw new Error(data.error);
      return data;
    });
    return {
      asset,
      exchange,
      quote: quoteFor(exchange),
      market: marketFor(exchange, true),
      interval: input.interval ?? "H1",
      candles: result.candles.map((c) => ({
        ...c,
        interval: input.interval ?? "H1",
        time: new Date(c.timestamp).toISOString(),
      })),
      issues: result.missing.length
        ? [
            {
              exchange,
              asset,
              code: "INCOMPLETE_DATA",
              message: result.missing.length + " completed candles are missing",
            } satisfies Issue,
          ]
        : [],
    };
  } catch (error) {
    console.error(exchange + " candle request failed:", errorMessage(error));
    return {
      asset,
      exchange,
      quote: quoteFor(exchange),
      market: marketFor(exchange, true),
      interval: input.interval ?? "H1",
      candles: [],
      issues: [
        {
          exchange,
          asset,
          code: "EXCHANGE_UNAVAILABLE",
          message: exchange + " returned no candle data",
        } satisfies Issue,
      ],
    };
  }
}

async function hyperliquidMarkets(coins: readonly string[]) {
  const wanted = list(coins.map(coinName), [], 10, "coins");
  const dexes = [
    ...new Set(
      wanted.map((coin) =>
        coin.includes(":") ? coin.split(":")[0] ?? "" : "",
      ),
    ),
  ];
  if (dexes.length > 3)
    throw new UserInputError("Query at most three Hyperliquid perpetual DEXs");
  const result = [];
  const all = await Promise.all(
    dexes.map(async (dex) => {
      const data = await cached("hyperliquid:" + dex, 10_000, () =>
        withTimeout(
          hyperliquid.getPerpAssetContexts(dex ? { dex } : undefined),
          "hyperliquid",
        ),
      );
      return data;
    }),
  );
  for (const coin of wanted) {
    let found = false;
    for (const [meta, contexts] of all) {
      const index = meta.universe.findIndex(
        (asset) => asset.name === coin && !asset.isDelisted,
      );
      const context: PerpAssetContext | undefined = contexts[index];
      if (index < 0 || !context) continue;
      found = true;
      result.push({
        coin,
        markPrice: num(context.markPx),
        midPrice: num(context.midPx),
        oraclePrice: num(context.oraclePx),
        fundingRate: num(context.funding),
        openInterest: num(context.openInterest),
        volume24h: num(context.dayNtlVlm),
        previousDayPrice: num(context.prevDayPx),
      });
      break;
    }
    if (!found)
      throw new UserInputError(
        "Hyperliquid perpetual market not found: " + coin,
      );
  }
  return result;
}

const packages: Record<Exchange, string> = {
  hyperliquid: "@siebly/hyperliquid-api",
  binance: "binance",
  bybit: "bybit-api",
  okx: "okx-api",
  bitget: "bitget-api",
  kucoin: "kucoin-api",
  gateio: "gateio-api",
  coinbase: "coinbase-api",
  kraken: "@siebly/kraken-api",
  htx: "@siebly/htx-api",
};

const candleArguments =
  "exchange: Exchange! = HYPERLIQUID, interval: CandleInterval! = H1, limit: Int! = 24";
const schema = buildSchema(
  [
    "enum Exchange { " + available.map((e) => e.toUpperCase()).join(" ") + " }",
    "enum Quote { USD USDC USDT }",
    "enum CandleInterval { M1 M5 M15 H1 H4 D1 }",
    "enum IssueCode { EXCHANGE_UNAVAILABLE MARKET_NOT_FOUND INCOMPLETE_DATA }",
    "type Issue { exchange: Exchange! asset: String! code: IssueCode! message: String! }",
    "type ExchangeInfo { id: Exchange! package: String! quote: Quote! priceMarket: String! candleMarket: String! }",
    "type PriceSummary { asset: String! quote: Quote! median: Float lowest: Float highest: Float count: Int! }",
    "type Ticker { asset: String! exchange: Exchange! symbol: String! quote: Quote! market: String! price: Float! change24hPercent: Float high24h: Float low24h: Float volume24h: Float quoteVolume24h: Float fetchedAt: String! }",
    "type PriceResult { environment: String! tickers: [Ticker!]! summaries: [PriceSummary!]! issues: [Issue!]! }",
    "type Candle { exchange: Exchange! symbol: String! interval: CandleInterval! timestamp: Float! time: String! open: Float! high: Float! low: Float! close: Float! volume: Float! }",
    "type CandleResult { asset: String! exchange: Exchange! quote: Quote! market: String! interval: CandleInterval! candles: [Candle!]! issues: [Issue!]! }",
    "type HyperliquidMarket { coin: String! markPrice: Float midPrice: Float oraclePrice: Float fundingRate: Float openInterest: Float volume24h: Float previousDayPrice: Float }",
    "type Asset { symbol: String! prices(exchanges: [Exchange!], quote: Quote): PriceResult! candles(" +
      candleArguments +
      "): CandleResult! hyperliquid: HyperliquidMarket! }",
    "type Query {",
    "  exchanges: [ExchangeInfo!]!",
    '  prices(assets: [String!]! = ["BTC", "ETH"], exchanges: [Exchange!], quote: Quote): PriceResult!',
    '  candles(asset: String! = "BTC", ' + candleArguments + "): CandleResult!",
    '  hyperliquid(coins: [String!]! = ["BTC", "ETH", "HYPE"]): [HyperliquidMarket!]!',
    '  assets(symbols: [String!]! = ["BTC", "ETH"]): [Asset!]!',
    "}",
  ].join("\n"),
);

interface AssetRoot {
  symbol: string;
}

function setResolver<Parent, Input>(
  typeName: string,
  fieldName: string,
  resolve: (parent: Parent, input: Input, context: Context) => unknown,
): void {
  const type = schema.getType(typeName);
  if (!(type instanceof GraphQLObjectType))
    throw new Error("Missing GraphQL type " + typeName);
  const field = type.getFields()[fieldName];
  if (!field)
    throw new Error("Missing GraphQL field " + typeName + "." + fieldName);
  field.resolve = (parent: Parent, input, context: Context) => {
    if (["prices", "candles", "hyperliquid"].includes(fieldName)) {
      context.dataFields++;
      if (context.dataFields > 60)
        throw new UserInputError(
          "Query requests too many market data results; split it into smaller queries",
        );
    }
    return resolve(parent, input as Input, context);
  };
}

interface PriceArgs {
  assets?: string[];
  exchanges?: string[] | null;
  quote?: string | null;
}

setResolver<unknown, object>("Query", "exchanges", () =>
  available.map((exchange) => ({
    id: exchange,
    package: packages[exchange],
    quote: quoteFor(exchange),
    priceMarket: marketFor(exchange, false),
    candleMarket: marketFor(exchange, true),
  })),
);
setResolver<unknown, PriceArgs>("Query", "prices", (_, input) =>
  prices(input.assets ?? ["BTC", "ETH"], input.exchanges, input.quote),
);
setResolver<unknown, CandleArgs>("Query", "candles", (_, input) =>
  candles({ ...input, asset: input.asset ?? "BTC" }),
);
setResolver<unknown, { coins?: string[] }>("Query", "hyperliquid", (_, input) =>
  hyperliquidMarkets(input.coins ?? ["BTC", "ETH", "HYPE"]),
);
setResolver<unknown, { symbols?: string[] }>("Query", "assets", (_, input) =>
  list((input.symbols ?? ["BTC", "ETH"]).map(assetName), [], 10, "symbols").map(
    (symbol): AssetRoot => ({ symbol }),
  ),
);
setResolver<AssetRoot, PriceArgs>(
  "Asset",
  "prices",
  async (parent, input, context) => {
    const exchanges = chooseExchanges(input.exchanges, input.quote);
    const batches = await Promise.all(
      exchanges.map((exchange) =>
        loadNestedTicker(context, exchange, parent.symbol),
      ),
    );
    return summarise({
      tickers: batches.flatMap((batch) => batch.tickers),
      issues: batches.flatMap((batch) => batch.issues),
    });
  },
);
setResolver<AssetRoot, CandleArgs>("Asset", "candles", (parent, input) =>
  candles({ ...input, asset: parent.symbol }),
);
setResolver<AssetRoot, object>("Asset", "hyperliquid", async (parent) => {
  const [market] = await hyperliquidMarkets([parent.symbol]);
  if (!market)
    throw new UserInputError("Hyperliquid perpetual market not found");
  return market;
});

// Convert internal lower-case exchange names to the public GraphQL enum values.
const exchangeEnum = schema.getType("Exchange");
if (!(exchangeEnum instanceof GraphQLEnumType))
  throw new Error("Missing Exchange enum");
exchangeEnum.serialize = (value: unknown) => {
  if (
    typeof value === "string" &&
    isExchange(value.toLowerCase()) &&
    available.includes(value.toLowerCase() as Exchange)
  ) {
    return value.toUpperCase();
  }
  throw new GraphQLError("Invalid exchange");
};

function checkComplexity(document: DocumentNode): void {
  const fragments = new Map<string, FragmentDefinitionNode>();
  for (const definition of document.definitions) {
    if (definition.kind === Kind.FRAGMENT_DEFINITION) {
      fragments.set(definition.name.value, definition);
    }
  }
  let fields = 0;
  function visit(
    set: SelectionSetNode | undefined,
    depth: number,
    stack: string[],
  ): void {
    if (!set) return;
    for (const selection of set.selections) {
      if (selection.kind === Kind.FRAGMENT_SPREAD) {
        const name = selection.name.value;
        if (stack.includes(name))
          throw new UserInputError("Cyclic GraphQL fragment");
        visit(fragments.get(name)?.selectionSet, depth, [...stack, name]);
      } else if (selection.kind === Kind.INLINE_FRAGMENT) {
        if (stack.length > 20)
          throw new UserInputError("Too many nested fragments");
        visit(selection.selectionSet, depth, [...stack, ""]);
      } else {
        fields++;
        if (fields > 200) throw new UserInputError("Query exceeds 200 fields");
        if (depth > 10) throw new UserInputError("Query depth exceeds 10");
        visit(selection.selectionSet, depth + 1, stack);
      }
    }
  }
  for (const definition of document.definitions) {
    if (definition.kind === Kind.OPERATION_DEFINITION) {
      if (definition.operation !== "query") {
        throw new UserInputError(
          "Only read-only GraphQL queries are supported",
        );
      }
      visit(definition.selectionSet, 1, []);
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

class BodyTooLarge extends Error {}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > 32_768) throw new BodyTooLarge("Request body exceeds 32 KB");
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

const port = integer(Number(args.port), 1, 65535, "port");
const host = args.host ?? "127.0.0.1";
const loopback = ["127.0.0.1", "localhost", "::1"].includes(host);
const token = process.env.CRYPTO_GRAPHQL_TOKEN;
if (!loopback && (!token || token.length < 24)) {
  throw new Error(
    "Set CRYPTO_GRAPHQL_TOKEN to at least 24 characters before listening on a non-loopback address",
  );
}
const corsOrigin = args.cors;
if (corsOrigin) {
  const parsed = new URL(corsOrigin);
  if (
    parsed.origin !== corsOrigin ||
    !["http:", "https:"].includes(parsed.protocol)
  ) {
    throw new Error(
      "--cors must be an HTTP or HTTPS origin without a trailing slash",
    );
  }
}

function authorised(request: IncomingMessage): boolean {
  if (!token) return true;
  const supplied = Buffer.from(request.headers.authorization ?? "");
  const expected = Buffer.from("Bearer " + token);
  return (
    supplied.length === expected.length && timingSafeEqual(supplied, expected)
  );
}

let active = 0;

const server = createServer(async (request, response) => {
  function send(status: number, body: unknown): void {
    if (response.writableEnded) return;
    response.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    response.end(JSON.stringify(body));
  }
  function reject(status: number, code: string, message: string): void {
    send(status, { errors: [{ message, extensions: { code } }] });
  }

  try {
    const url = new URL(request.url ?? "/", "http://localhost");
    if (loopback) {
      const requestHost = request.headers.host ?? "";
      const allowed = [
        "127.0.0.1:" + port,
        "localhost:" + port,
        "[::1]:" + port,
      ];
      if (!allowed.includes(requestHost)) {
        reject(403, "FORBIDDEN", "Unexpected Host header");
        return;
      }
    }
    const origin = request.headers.origin;
    if (origin) {
      if (!corsOrigin || origin !== corsOrigin) {
        reject(403, "FORBIDDEN", "Browser origin is not allowed");
        return;
      }
      response.setHeader("Access-Control-Allow-Origin", corsOrigin);
      response.setHeader("Vary", "Origin");
    }
    if (url.pathname === "/health" && request.method === "GET") {
      send(200, {
        status: "ok",
        environment: testnet ? "Hyperliquid Testnet" : "Mainnet",
      });
      return;
    }
    if (url.pathname !== "/graphql") {
      reject(404, "NOT_FOUND", "Send GraphQL queries to POST /graphql");
      return;
    }
    if (request.method === "OPTIONS" && corsOrigin) {
      response.writeHead(204, {
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, Authorization",
      });
      response.end();
      return;
    }
    if (request.method !== "POST") {
      response.setHeader("Allow", "POST");
      reject(405, "METHOD_NOT_ALLOWED", "Use POST /graphql");
      return;
    }
    if (!authorised(request)) {
      response.setHeader("WWW-Authenticate", "Bearer");
      reject(401, "UNAUTHENTICATED", "Missing or invalid access token");
      return;
    }
    const contentType = (request.headers["content-type"] ?? "")
      .split(";")[0]
      ?.trim()
      .toLowerCase();
    if (contentType !== "application/json") {
      reject(
        415,
        "UNSUPPORTED_MEDIA_TYPE",
        "Use Content-Type: application/json",
      );
      return;
    }
    if (active >= 20) {
      reject(503, "BUSY", "Too many concurrent requests");
      return;
    }
    active++;
    try {
      let body: unknown;
      try {
        body = JSON.parse(await readBody(request));
      } catch (error) {
        if (error instanceof BodyTooLarge) {
          response.setHeader("Connection", "close");
          reject(413, "BODY_TOO_LARGE", error.message);
        } else {
          reject(400, "BAD_USER_INPUT", "Invalid JSON body");
        }
        return;
      }
      if (
        !isRecord(body) ||
        typeof body.query !== "string" ||
        (body.variables !== undefined &&
          body.variables !== null &&
          !isRecord(body.variables)) ||
        (body.operationName !== undefined &&
          body.operationName !== null &&
          typeof body.operationName !== "string")
      ) {
        reject(
          400,
          "BAD_USER_INPUT",
          "Send one GraphQL query object with optional variables and operationName",
        );
        return;
      }
      try {
        const document = parse(body.query, { maxTokens: 2000 });
        const errors = validate(schema, document);
        if (errors.length) {
          send(400, { errors: errors.map((error) => error.toJSON()) });
          return;
        }
        checkComplexity(document);
        const contextValue: Context = { dataFields: 0, loaders: new Map() };
        const result = await execute({
          schema,
          document,
          variableValues: isRecord(body.variables) ? body.variables : undefined,
          operationName:
            typeof body.operationName === "string"
              ? body.operationName
              : undefined,
          contextValue,
        });
        const masked = result.errors?.map((error) => {
          if (error.extensions?.code === "BAD_USER_INPUT")
            return error.toJSON();
          if (error.path) {
            console.error("GraphQL execution failed:", errorMessage(error));
            return {
              message: "Unable to retrieve market data",
              path: error.path,
              extensions: { code: "UPSTREAM_ERROR" },
            };
          }
          return error.toJSON();
        });
        send(200, {
          ...(result.data !== undefined ? { data: result.data } : {}),
          ...(masked ? { errors: masked } : {}),
        });
      } catch (error) {
        if (error instanceof GraphQLError) {
          send(400, { errors: [error.toJSON()] });
        } else {
          console.error(errorMessage(error));
          reject(500, "INTERNAL_ERROR", "Internal server error");
        }
      }
    } finally {
      active--;
    }
  } catch (error) {
    console.error(errorMessage(error));
    reject(500, "INTERNAL_ERROR", "Internal server error");
  }
});
server.requestTimeout = 30_000;
server.headersTimeout = 10_000;

if (args.help) {
  console.log(
    "Usage: node crypto-graphql-api.mts [--port 4000] [--host 127.0.0.1] [--cors origin] [--testnet] [--schema]",
  );
} else if (args.schema) {
  console.log(printSchema(schema));
} else {
  server.listen(port, host, () => {
    const address = host.includes(":") ? "[" + host + "]" : host;
    console.log(
      "Crypto GraphQL API listening at http://" +
        address +
        ":" +
        port +
        "/graphql",
    );
  });
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      server.close(() => process.exit(0));
    });
  }
}
