import { readFile } from "node:fs/promises";
import { RestClient as HyperliquidClient } from "@siebly/hyperliquid-api";
import { MainClient as BinanceClient } from "binance";
import { RestClientV5 as BybitClient } from "bybit-api";
import { RestClient as OkxClient } from "okx-api";
import { RestClientV3 as BitgetClient } from "bitget-api";
import { SpotClient as KucoinSpotClient } from "kucoin-api";
import { RestClient as GateClient } from "gateio-api";
import { CBAdvancedTradeClient } from "coinbase-api";
import { SpotClient as KrakenSpotClient } from "@siebly/kraken-api";
import { SpotClient as HtxSpotClient } from "@siebly/htx-api";

interface Quote {
  exchange: string;
  market: string;
  price: number;
}

async function hyperliquid(): Promise<Quote> {
  const mids = await new HyperliquidClient().getAllMids();
  const mid = mids.BTC;
  if (mid === undefined) throw new Error("BTC mid price missing");
  return { exchange: "Hyperliquid", market: "BTC", price: Number(mid) };
}

async function binance(): Promise<Quote> {
  const ticker = await new BinanceClient().getSymbolPriceTicker({
    symbol: "BTCUSDT",
  });
  if (Array.isArray(ticker)) throw new Error("Expected a single-symbol ticker");
  return {
    exchange: "Binance",
    market: "BTCUSDT",
    price: Number(ticker.price),
  };
}

async function bybit(): Promise<Quote> {
  const response = await new BybitClient({ throwExceptions: true }).getTickers({
    category: "spot",
    symbol: "BTCUSDT",
  });
  const ticker = response.result.list[0];
  if (!ticker) throw new Error("BTCUSDT ticker missing");
  return {
    exchange: "Bybit",
    market: "BTCUSDT",
    price: Number(ticker.lastPrice),
  };
}

async function okx(): Promise<Quote> {
  const tickers = await new OkxClient().getTicker({ instId: "BTC-USDT" });
  const ticker = tickers[0];
  if (!ticker) throw new Error("BTC-USDT ticker missing");
  return { exchange: "OKX", market: "BTC-USDT", price: Number(ticker.last) };
}

async function bitget(): Promise<Quote> {
  const response = await new BitgetClient().getTickers({
    category: "SPOT",
    symbol: "BTCUSDT",
  });
  const ticker = response.data[0];
  if (!ticker) throw new Error("BTCUSDT ticker missing");
  return {
    exchange: "Bitget",
    market: "BTCUSDT",
    price: Number(ticker.lastPrice),
  };
}

async function kucoin(): Promise<Quote> {
  const response = await new KucoinSpotClient().getTicker({
    symbol: "BTC-USDT",
  });
  return {
    exchange: "KuCoin",
    market: "BTC-USDT",
    price: Number(response.data.price),
  };
}

async function gateio(): Promise<Quote> {
  const tickers = await new GateClient().getSpotTicker({
    currency_pair: "BTC_USDT",
  });
  const ticker = tickers[0];
  if (!ticker?.last) throw new Error("BTC_USDT ticker missing");
  return {
    exchange: "Gate.io",
    market: "BTC_USDT",
    price: Number(ticker.last),
  };
}

async function coinbase(): Promise<Quote> {
  const product = await new CBAdvancedTradeClient().getPublicProduct({
    product_id: "BTC-USD",
  });
  return {
    exchange: "Coinbase",
    market: "BTC-USD",
    price: Number(product.price),
  };
}

async function kraken(): Promise<Quote> {
  const response = await new KrakenSpotClient().getTicker({ pair: "XBTUSD" });
  const ticker = Object.values(response.result)[0];
  if (!ticker) throw new Error("XBTUSD ticker missing");
  return { exchange: "Kraken", market: "XBTUSD", price: Number(ticker.c[0]) };
}

async function htx(): Promise<Quote> {
  const response = await new HtxSpotClient().getTicker({ symbol: "btcusdt" });
  return {
    exchange: "HTX",
    market: "btcusdt",
    price: Number(response.tick.close),
  };
}

const readers = {
  hyperliquid,
  binance,
  bybit,
  okx,
  bitget,
  kucoin,
  gateio,
  coinbase,
  kraken,
  htx,
};

type Exchange = keyof typeof readers;

function isExchange(name: string): name is Exchange {
  return Object.keys(readers).includes(name);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readBaseline(path: string): Promise<Map<string, number>> {
  const data: unknown = JSON.parse(await readFile(path, "utf8"));
  if (!isRecord(data)) throw new Error("The baseline must be a JSON object.");
  const baseline = new Map<string, number>();
  for (const [exchange, price] of Object.entries(data)) {
    if (!isExchange(exchange))
      throw new Error("Unknown exchange in baseline: " + exchange);
    if (typeof price !== "number" || !Number.isFinite(price) || price <= 0) {
      throw new Error("Invalid baseline price for " + exchange);
    }
    baseline.set(exchange, price);
  }
  return baseline;
}

async function main() {
  const [selection = "all", baselinePath, toleranceValue = "1"] =
    process.argv.slice(2);
  const selected =
    selection === "all" ? Object.keys(readers) : selection.split(",");
  const tolerance = Number(toleranceValue);
  if (!Number.isFinite(tolerance) || tolerance < 0) {
    throw new Error("The tolerance must be a non-negative percentage.");
  }
  for (const name of selected) {
    if (!isExchange(name)) throw new Error("Unknown exchange: " + name);
  }
  const exchanges = [...new Set(selected)].filter(isExchange);
  const baseline = baselinePath ? await readBaseline(baselinePath) : undefined;

  const rows = await Promise.all(
    exchanges.map(async (exchange) => {
      try {
        const quote = await readers[exchange]();
        if (!Number.isFinite(quote.price) || quote.price <= 0) {
          throw new Error("Invalid price returned by the exchange.");
        }
        const previous = baseline?.get(exchange);
        let differencePercent: number | null = null;
        let status = "ok";
        if (previous !== undefined) {
          differencePercent =
            (Math.abs(quote.price - previous) / previous) * 100;
          if (differencePercent > tolerance) {
            status = "outside tolerance";
            process.exitCode = 1;
          }
        } else if (baseline) {
          status = "no baseline";
          process.exitCode = 1;
        }
        return {
          ...quote,
          previous: previous ?? null,
          differencePercent,
          status,
        };
      } catch (error) {
        process.exitCode = 1;
        console.error(
          exchange + ":",
          error instanceof Error ? error.message : error,
        );
        return { exchange, status: "failed" };
      }
    }),
  );
  console.table(rows);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
