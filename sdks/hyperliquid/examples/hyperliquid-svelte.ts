import { createServer } from "node:http";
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
const htx = new HtxClient();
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
        await new HyperliquidClient().getPerpAssetContexts();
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
      const res = await htx.getTickers();
      check(res.status === "ok", res.status);
      const listed = res.data.filter((t) => wanted.has(t.symbol));
      let next = 0;
      await Promise.all(
        Array.from({ length: Math.min(4, listed.length) }, async () => {
          while (next < listed.length) {
            const item = listed[next++];
            if (!item) break;
            const detail = await htx.get24hMarketSummary({
              symbol: item.symbol,
            });
            check(detail.status === "ok", detail.status);
            const t = detail.tick;
            if (!t) continue;
            add(item.symbol, {
              price: t.close,
              open: t.open,
              high: t.high,
              low: t.low,
              volume: t.amount,
              quoteVolume: t.vol,
            });
          }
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

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface ExchangeResult {
  exchange: Exchange;
  fetchedAt: string | null;
  tickers: Ticker[];
  missing: string[];
  error: string | null;
}

const DEFAULT_ASSETS = [
  "BTC",
  "ETH",
  "SOL",
  "XRP",
  "DOGE",
  "ADA",
  "AVAX",
  "LINK",
  "LTC",
  "BCH",
  "DOT",
  "HYPE",
];

class RequestError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function parseAssets(value: string | null): string[] {
  if (value === null) return [...DEFAULT_ASSETS];
  const assets = value.split(",").map((item) => item.trim().toUpperCase());
  if (
    assets.length < 1 ||
    assets.length > 20 ||
    new Set(assets).size !== assets.length ||
    assets.some((asset) => !/^[A-Z0-9]{1,20}$/.test(asset))
  ) {
    throw new RequestError(
      400,
      "Choose between one and twenty distinct asset symbols.",
    );
  }
  return assets;
}

interface CacheEntry {
  expires: number;
  pending: boolean;
  promise: Promise<ExchangeResult> | undefined;
}
const cache = new Map<string, CacheEntry>();
const lastSuccess = new Map<string, ExchangeResult>();

function remember<T>(map: Map<string, T>, key: string, value: T): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > 200) {
    const first = map.keys().next().value;
    if (first === undefined) break;
    map.delete(first);
  }
}

function loadExchange(
  exchange: Exchange,
  assets: string[],
): Promise<ExchangeResult> {
  const key = exchange + ":" + [...assets].sort().join(",");
  const existing = cache.get(key);
  if (
    existing?.promise &&
    (existing.pending || existing.expires > Date.now())
  ) {
    return existing.promise;
  }
  const promise = fetchTickers(exchange, assets)
    .then((data): ExchangeResult => {
      const result: ExchangeResult = {
        exchange,
        fetchedAt: new Date().toISOString(),
        ...data,
        error: null,
      };
      remember(lastSuccess, key, result);
      return result;
    })
    .catch((error: unknown): ExchangeResult => {
      console.error("Unable to load " + exchange + ":", errorMessage(error));
      const previous = lastSuccess.get(key);
      return {
        exchange,
        fetchedAt: previous?.fetchedAt ?? null,
        tickers: previous?.tickers ?? [],
        missing: previous?.missing ?? assets,
        error: "Market data unavailable for " + exchange,
      };
    });
  const entry: CacheEntry = { expires: 0, pending: true, promise };
  remember(cache, key, entry);
  void promise.then(() => {
    entry.pending = false;
    entry.expires = Date.now() + 30_000;
  });
  return promise;
}

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const high = sorted[middle];
  const low = sorted[middle - 1];
  if (high === undefined) return null;
  return sorted.length % 2 === 1 ? high : ((low ?? high) + high) / 2;
}

async function snapshot(assets: string[], selected: Exchange[]) {
  const settled = await Promise.all(
    selected.map(async (exchange): Promise<ExchangeResult> => {
      let timer: NodeJS.Timeout | undefined;
      try {
        return await Promise.race([
          loadExchange(exchange, assets),
          new Promise<ExchangeResult>((resolve) => {
            timer = setTimeout(() => {
              resolve({
                exchange,
                fetchedAt: null,
                tickers: [],
                missing: assets,
                error: "Timed out waiting for " + exchange,
              });
            }, 12_000);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    }),
  );

  const current = settled.filter((e) => e.error === null);
  const breadth = settled.map((e) => {
    const changes =
      e.error === null
        ? e.tickers.flatMap((t) =>
            t.change24hPercent === null ? [] : [t.change24hPercent],
          )
        : [];
    return {
      exchange: e.exchange,
      advancing: changes.filter((c) => c > 0).length,
      declining: changes.filter((c) => c < 0).length,
      unchanged: changes.filter((c) => c === 0).length,
      measured: changes.length,
      medianChangePercent: median(changes),
    };
  });

  const markets = assets.map((asset) => {
    const entries = current.flatMap((e) =>
      e.tickers.filter((t) => t.asset === asset),
    );
    const changes = entries.flatMap((t) =>
      t.change24hPercent === null ? [] : [t.change24hPercent],
    );
    return {
      asset,
      hyperliquid: entries.find((t) => t.exchange === "hyperliquid") ?? null,
      medianChangePercent: median(changes),
      advancing: changes.filter((c) => c > 0).length,
      declining: changes.filter((c) => c < 0).length,
      measured: changes.length,
      exchangesReporting: entries.length,
    };
  });

  return {
    assets,
    generatedAt: new Date().toISOString(),
    exchanges: settled,
    breadth,
    markets,
  };
}

const port = Number(process.env.PORT ?? "3100");
if (!Number.isInteger(port) || port < 1 || port > 65535)
  throw new Error("Invalid PORT");

const server = createServer(async (request, response) => {
  const send = (status: number, data: unknown): void => {
    if (response.destroyed) return;
    response.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    });
    response.end(JSON.stringify(data));
  };
  try {
    const url = new URL(request.url ?? "/", "http://localhost");
    if (url.pathname !== "/api/markets")
      throw new RequestError(404, "Not found");
    if (request.method !== "GET") throw new RequestError(405, "Use GET");
    const assets = parseAssets(url.searchParams.get("assets"));
    const requested = url.searchParams.get("exchanges");
    let selected: Exchange[] = [...EXCHANGES];
    if (requested !== null) {
      const names = requested.split(",").map((s) => s.trim().toLowerCase());
      if (
        new Set(names).size !== names.length ||
        names.some((name) => !EXCHANGES.some((e) => e === name))
      ) {
        throw new RequestError(400, "Choose distinct supported exchanges.");
      }
      selected = EXCHANGES.filter((e) => names.includes(e));
    }
    const data = await snapshot(assets, selected);
    const available = data.exchanges.some(
      (e) => e.error === null && e.tickers.length > 0,
    );
    send(available ? 200 : 502, data);
  } catch (error) {
    if (error instanceof RequestError)
      send(error.status, { error: error.message });
    else {
      console.error(errorMessage(error));
      send(500, { error: "Internal server error" });
    }
  }
});

server.listen(port, "127.0.0.1", () => {
  console.log("Market API listening on http://127.0.0.1:" + port);
});
process.once("SIGINT", () => server.close());
process.once("SIGTERM", () => server.close());
