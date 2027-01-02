import { createServer, type ServerResponse } from "node:http";
import { pathToFileURL } from "node:url";
import {
  CoinMClient,
  MainClient,
  USDMClient,
  type CoinMSymbolExchangeInfo,
  type FuturesSymbolExchangeInfo,
  type Kline,
  type SymbolExchangeInfo,
} from "binance";

export const PRODUCTS = ["spot", "usdm", "coinm"] as const;
export type Product = (typeof PRODUCTS)[number];

export class BinanceInputError extends Error {}

function isProduct(value: string): value is Product {
  return (PRODUCTS as readonly string[]).includes(value);
}

function field(value: object, name: string): unknown {
  return Object.getOwnPropertyDescriptor(value, name)?.value;
}

function text(value: unknown): string | null {
  return typeof value === "string" || typeof value === "number"
    ? String(value)
    : null;
}

function decimalUnits(value: string): { units: bigint; scale: number } {
  if (!/^[0-9]+([.][0-9]+)?$/.test(value)) {
    throw new BinanceInputError("Use a positive decimal number: " + value);
  }
  const [whole = "0", fraction = ""] = value.split(".");
  return {
    units: BigInt(whole + fraction),
    scale: fraction.length,
  };
}

function compare(a: string, b: string) {
  const x = decimalUnits(a);
  const y = decimalUnits(b);
  const scale = Math.max(x.scale, y.scale);
  return [
    x.units * 10n ** BigInt(scale - x.scale),
    y.units * 10n ** BigInt(scale - y.scale),
  ] as const;
}

type RawSymbol =
  | SymbolExchangeInfo
  | FuturesSymbolExchangeInfo
  | CoinMSymbolExchangeInfo;

export interface BinanceMarket {
  product: Product;
  symbol: string;
  status: string;
  baseAsset: string;
  quoteAsset: string;
  marginAsset: string | null;
  contractType: string | null;
  contractSize: number | null;
  quantityUnit: string;
  priceTick: string | null;
  minPrice: string | null;
  maxPrice: string | null;
  quantityStep: string | null;
  minQuantity: string | null;
  maxQuantity: string | null;
  minNotional: string | null;
}

function normaliseMarket(product: Product, raw: RawSymbol): BinanceMarket {
  const filters: readonly object[] = raw.filters;
  const find = (type: string) =>
    filters.find((filter) => field(filter, "filterType") === type) ?? {};
  const price = find("PRICE_FILTER");
  const lot = find("LOT_SIZE");
  const notional = find("NOTIONAL");
  const minimum = find("MIN_NOTIONAL");
  return {
    product,
    symbol: raw.symbol,
    status: String("contractStatus" in raw ? raw.contractStatus : raw.status),
    baseAsset: raw.baseAsset,
    quoteAsset: raw.quoteAsset,
    marginAsset: text(field(raw, "marginAsset")),
    contractType: text(field(raw, "contractType")),
    contractSize: "contractSize" in raw ? Number(raw.contractSize) : null,
    quantityUnit: product === "coinm" ? "contracts" : raw.baseAsset,
    priceTick: text(field(price, "tickSize")),
    minPrice: text(field(price, "minPrice")),
    maxPrice: text(field(price, "maxPrice")),
    quantityStep: text(field(lot, "stepSize")),
    minQuantity: text(field(lot, "minQty")),
    maxQuantity: text(field(lot, "maxQty")),
    minNotional:
      text(field(notional, "minNotional")) ??
      text(field(minimum, "minNotional")) ??
      text(field(minimum, "notional")),
  };
}

export function createBinanceProducts(
  options: { testnet?: boolean; demoTrading?: boolean } = {},
) {
  const testnet = options.testnet ?? false;
  const demoTrading = options.demoTrading ?? false;
  if (testnet && demoTrading) {
    throw new BinanceInputError("Choose either Testnet or Demo Trading.");
  }
  const config = demoTrading
    ? { testnet: false, demoTrading: true }
    : { testnet };
  const spot = new MainClient(config);
  const usdm = new USDMClient(config);
  const coinm = new CoinMClient(config);
  const clients = { spot, usdm, coinm };

  const metadata = new Map<
    Product,
    { expires: number; value: ReturnType<typeof loadMetadata> }
  >();

  async function loadMetadata(product: Product) {
    if (product === "spot") {
      // Spot metadata is requested per symbol to avoid downloading every market.
      throw new Error("Use spot metadata for a single symbol.");
    }
    if (product === "usdm") {
      const info = await usdm.getExchangeInfo();
      return {
        symbols: info.symbols as RawSymbol[],
        rateLimits: info.rateLimits,
      };
    }
    const info = await coinm.getExchangeInfo();
    return {
      symbols: info.symbols as RawSymbol[],
      rateLimits: info.rateLimits,
    };
  }

  async function getMarket(product: Product, input: string) {
    const symbol = input.toUpperCase();
    if (!/^[A-Z0-9_]{2,30}$/.test(symbol)) {
      throw new BinanceInputError("Invalid Binance symbol.");
    }
    let info: Awaited<ReturnType<typeof loadMetadata>>;
    if (product === "spot") {
      const response = await spot.getExchangeInfo({ symbol });
      info = {
        symbols: response.symbols,
        rateLimits: response.rateLimits,
      };
    } else {
      let cached = metadata.get(product);
      if (!cached || cached.expires <= Date.now()) {
        const value = loadMetadata(product);
        cached = { expires: Date.now() + 10 * 60_000, value };
        metadata.set(product, cached);
        const current = cached;
        value.catch(() => {
          if (metadata.get(product) === current) metadata.delete(product);
        });
      }
      info = await cached.value;
    }
    const raw = info.symbols.find((entry) => entry.symbol === symbol);
    if (!raw) {
      throw new BinanceInputError(
        symbol + " is not listed on " + product + ".",
      );
    }
    return {
      market: normaliseMarket(product, raw),
      rateLimits: info.rateLimits,
    };
  }

  async function checkClock(product: Product) {
    const before = Date.now();
    const serverTime = await clients[product].getServerTime();
    const after = Date.now();
    return {
      product,
      serverTime: new Date(serverTime).toISOString(),
      offsetMs: Math.round(serverTime - (before + after) / 2),
      roundTripMs: after - before,
    };
  }

  function convertBook(
    market: BinanceMarket,
    levels: readonly (readonly (string | number)[])[],
  ) {
    return levels.map(([priceValue, quantityValue]) => {
      const price = Number(priceValue);
      const quantity = Number(quantityValue);
      const quoteValue =
        market.product === "coinm"
          ? quantity * market.contractSize!
          : price * quantity;
      const baseQuantity =
        market.product === "coinm" ? quoteValue / price : quantity;
      return {
        price: String(priceValue),
        quantity: String(quantityValue),
        baseQuantity,
        quoteValue,
      };
    });
  }

  async function getSnapshot(product: Product, input: string) {
    const { market, rateLimits } = await getMarket(product, input);
    const symbol = market.symbol;
    const client = clients[product];
    const [book, klines, ticker] = await Promise.all([
      client.getOrderBook({ symbol, limit: 5 }),
      client.getKlines({ symbol, interval: "1h", limit: 3 }),
      product === "spot"
        ? spot.getSymbolPriceTicker({ symbol })
        : product === "usdm"
          ? usdm.getSymbolPriceTicker({ symbol })
          : coinm.getSymbolPriceTicker({ symbol }),
    ]);
    const price = Array.isArray(ticker)
      ? ticker.find((entry) => entry.symbol === symbol)
      : ticker;
    if (!price) throw new Error("No price returned for " + symbol);

    let funding: {
      markPrice: string | number;
      indexPrice: string | number;
      lastFundingRate: string | number | null;
    } | null = null;
    if (product !== "spot") {
      const mark =
        product === "usdm"
          ? await usdm.getMarkPrice({ symbol })
          : await coinm.getMarkPrice({ symbol });
      const entry = Array.isArray(mark)
        ? mark.find((item) => item.symbol === symbol)
        : mark;
      if (entry) {
        funding = {
          markPrice: entry.markPrice,
          indexPrice: entry.indexPrice,
          lastFundingRate:
            market.contractType === "PERPETUAL" ? entry.lastFundingRate : null,
        };
      }
    }

    const now = Date.now();
    return {
      market,
      lastPrice: price.price,
      bids: convertBook(market, book.bids),
      asks: convertBook(market, book.asks),
      candles: klines.map((kline: Kline) => ({
        openTime: new Date(kline[0]).toISOString(),
        open: String(kline[1]),
        high: String(kline[2]),
        low: String(kline[3]),
        close: String(kline[4]),
        volume: String(kline[5]),
        closed: kline[6] < now,
      })),
      funding,
      rateLimits,
      receivedAt: new Date().toISOString(),
    };
  }

  async function checkOrder(
    product: Product,
    symbol: string,
    price: string,
    quantity: string,
  ) {
    for (const value of [price, quantity]) {
      decimalUnits(value);
      if (!(Number(value) > 0) || !Number.isFinite(Number(value))) {
        throw new BinanceInputError(
          "Price and quantity must be greater than zero.",
        );
      }
    }
    const { market } = await getMarket(product, symbol);
    const errors: string[] = [];
    if (market.status !== "TRADING") {
      errors.push("Market status is " + market.status + ".");
    }
    const rules = [
      {
        name: "Price",
        value: price,
        min: market.minPrice,
        max: market.maxPrice,
        step: market.priceTick,
      },
      {
        name: "Quantity",
        value: quantity,
        min: market.minQuantity,
        max: market.maxQuantity,
        step: market.quantityStep,
      },
    ];
    for (const rule of rules) {
      if (rule.min !== null && Number(rule.min) > 0) {
        const [a, b] = compare(rule.value, rule.min);
        if (a < b) errors.push(rule.name + " is below " + rule.min + ".");
      }
      if (rule.max !== null && Number(rule.max) > 0) {
        const [a, b] = compare(rule.value, rule.max);
        if (a > b) errors.push(rule.name + " is above " + rule.max + ".");
      }
      if (rule.step !== null && Number(rule.step) > 0) {
        const origin =
          rule.name === "Quantity" && rule.min !== null ? rule.min : "0";
        const scales = [rule.value, origin, rule.step].map(
          (v) => decimalUnits(v).scale,
        );
        const scale = Math.max(...scales);
        const scaled = (v: string) => {
          const d = decimalUnits(v);
          return d.units * 10n ** BigInt(scale - d.scale);
        };
        const step = scaled(rule.step);
        const remainder = scaled(rule.value) - scaled(origin);
        if (remainder < 0n || remainder % step !== 0n) {
          errors.push(
            rule.name + " does not match the increment " + rule.step + ".",
          );
        }
      }
    }
    const [level] = convertBook(market, [[price, quantity]]);
    if (
      market.minNotional !== null &&
      level!.quoteValue < Number(market.minNotional)
    ) {
      errors.push("Order value is below " + market.minNotional + ".");
    }
    return {
      product,
      symbol: market.symbol,
      price,
      quantity,
      quantityUnit: market.quantityUnit,
      baseQuantity: level!.baseQuantity,
      orderValue: level!.quoteValue,
      quoteAsset: market.quoteAsset,
      passed: errors.length === 0,
      errors,
    };
  }

  return { getMarket, getSnapshot, checkClock, checkOrder };
}

export function createBinanceServer(
  binance: ReturnType<typeof createBinanceProducts>,
) {
  let active = 0;
  return createServer(async (request, response: ServerResponse) => {
    const send = (status: number, body: unknown) => {
      response.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      });
      response.end(JSON.stringify(body));
    };
    if (request.method !== "GET") {
      response.setHeader("Allow", "GET");
      send(405, { error: "Use GET." });
      return;
    }
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (
      !["/market", "/snapshot", "/clock", "/check-order"].includes(url.pathname)
    ) {
      send(404, { error: "Unknown route." });
      return;
    }
    const product = url.searchParams.get("product") ?? "spot";
    if (!isProduct(product)) {
      send(400, { error: "product must be spot, usdm or coinm." });
      return;
    }
    if (active >= 5) {
      send(503, { error: "Too many concurrent requests. Try again shortly." });
      return;
    }
    active++;
    try {
      const symbol =
        url.searchParams.get("symbol") ??
        (product === "coinm" ? "BTCUSD_PERP" : "BTCUSDT");
      let result: unknown;
      switch (url.pathname) {
        case "/market":
          result = await binance.getMarket(product, symbol);
          break;
        case "/snapshot":
          result = await binance.getSnapshot(product, symbol);
          break;
        case "/clock":
          result = await binance.checkClock(product);
          break;
        default:
          result = await binance.checkOrder(
            product,
            symbol,
            url.searchParams.get("price") ?? "",
            url.searchParams.get("quantity") ?? "",
          );
      }
      send(200, result);
    } catch (error) {
      if (error instanceof BinanceInputError) {
        send(400, { error: error.message });
      } else {
        const details = error instanceof Error ? error.message : String(error);
        console.error(details);
        send(502, { error: "Binance request failed: " + details });
      }
    } finally {
      active--;
    }
  });
}

async function main() {
  const args = process.argv.slice(2);
  const testnet = args.includes("--testnet");
  const demoTrading = args.includes("--demo");
  const positional = args.filter(
    (arg) => arg !== "--testnet" && arg !== "--demo",
  );
  const binance = createBinanceProducts({ testnet, demoTrading });
  const [command, productArg = "spot", symbolArg, price, quantity] = positional;

  if (command === undefined) {
    const defaults: Record<Product, string> = {
      spot: "BTCUSDT",
      usdm: "BTCUSDT",
      coinm: "BTCUSD_PERP",
    };
    const results = await Promise.allSettled(
      PRODUCTS.map((product) =>
        binance.getSnapshot(product, defaults[product]),
      ),
    );
    console.table(
      results.map((result, index) => {
        if (result.status === "rejected") {
          process.exitCode = 1;
          return {
            product: PRODUCTS[index],
            error:
              result.reason instanceof Error
                ? result.reason.message
                : String(result.reason),
          };
        }
        const data = result.value;
        return {
          product: data.market.product,
          symbol: data.market.symbol,
          lastPrice: data.lastPrice,
          bestBid: data.bids[0]?.price ?? null,
          bidQuantity: data.bids[0]?.quantity ?? null,
          quantityUnit: data.market.quantityUnit,
          bidBaseQuantity: data.bids[0]?.baseQuantity ?? null,
          priceTick: data.market.priceTick,
          quantityStep: data.market.quantityStep,
        };
      }),
    );
    return;
  }

  if (command === "serve" && positional.length === 1) {
    const port = Number(process.env.PORT ?? "8081");
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new BinanceInputError("PORT must be between 1 and 65535.");
    }
    const server = createBinanceServer(binance);
    server.listen(port, "127.0.0.1", () => {
      console.log("Listening on http://127.0.0.1:" + port);
    });
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      process.once(signal, () => server.close());
    }
    return;
  }

  if (!isProduct(productArg)) {
    throw new BinanceInputError("product must be spot, usdm or coinm.");
  }
  const symbol =
    symbolArg ?? (productArg === "coinm" ? "BTCUSD_PERP" : "BTCUSDT");
  let result: unknown;
  if (command === "snapshot" && positional.length <= 3) {
    result = await binance.getSnapshot(productArg, symbol);
  } else if (command === "clock" && positional.length <= 2) {
    result = await binance.checkClock(productArg);
  } else if (
    command === "check" &&
    positional.length === 5 &&
    price !== undefined &&
    quantity !== undefined
  ) {
    result = await binance.checkOrder(productArg, symbol, price, quantity);
  } else {
    throw new BinanceInputError(
      "Usage: binance-api-products.mts [serve | clock PRODUCT | snapshot PRODUCT [SYMBOL] | check PRODUCT SYMBOL PRICE QUANTITY] [--testnet | --demo]",
    );
  }
  console.log(JSON.stringify(result, null, 2));
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
