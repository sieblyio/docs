import { parseArgs } from "node:util";
import {
  RestClient as HyperliquidClient,
  type GetOrderBookRequest,
  type OrderBookResponse,
} from "@siebly/hyperliquid-api";
import { MainClient as BinanceClient, type SpotOrderBookParams } from "binance";
import {
  RestClientV5 as BybitClient,
  type GetOrderbookParamsV5,
} from "bybit-api";
import { RestClient as OkxClient } from "okx-api";
import { RestClientV2 as BitgetClient } from "bitget-api";
import { SpotClient as KucoinClient } from "kucoin-api";
import { RestClient as GateClient, type GetSpotOrderBookReq } from "gateio-api";
import { CBAdvancedTradeClient as CoinbaseClient } from "coinbase-api";
import {
  SpotClient as KrakenClient,
  type SpotGetOrderBookParams,
} from "@siebly/kraken-api";
import { SpotClient as HtxClient, type SpotGetDepthReq } from "@siebly/htx-api";

import { RestClientV3 as BitgetMetadataClient } from "bitget-api";
import type { PerpMeta } from "@siebly/hyperliquid-api";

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
type Exchange = (typeof EXCHANGES)[number];
type Numeric = string | number | null | undefined;

interface Market {
  exchange: Exchange;
  type: "spot" | "perpetual";
  symbol: string;
  pair: string;
  base: string;
  quote: string;
  active: boolean;
  status: string;
  priceTick: number | null;
  sizeStep: number | null;
  minSize: number | null;
  minValue: number | null;
}

interface Failure {
  exchange: Exchange;
  error: string;
}

function positive(value: Numeric): number | null {
  if (value === undefined || value === null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function step(decimals: Numeric): number | null {
  if (decimals === undefined || decimals === null || decimals === "")
    return null;
  const n = Number(decimals);
  return Number.isInteger(n) && n >= 0 && n <= 20 ? 10 ** -n : null;
}

function check(ok: boolean, message: unknown): asserts ok {
  if (!ok)
    throw new Error(
      typeof message === "string" ? message : JSON.stringify(message),
    );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isExchange(value: string): value is Exchange {
  return EXCHANGES.some((exchange) => exchange === value);
}

function list(value: string): string[] {
  const items = [
    ...new Set(
      value
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
  if (!items.length)
    throw new Error("Expected a comma-separated list, received an empty value");
  return items;
}

function parseExchanges(value: string): Exchange[] {
  return list(value).map((item) => {
    const name = item.toLowerCase();
    if (!isExchange(name)) throw new Error("Unknown exchange: " + item);
    return name;
  });
}

function integer(
  value: string,
  name: string,
  min: number,
  max: number,
): number {
  const n = Number(value);
  if (!value.trim() || !Number.isInteger(n) || n < min || n > max) {
    throw new Error(name + " must be an integer from " + min + " to " + max);
  }
  return n;
}

type MarketInput = Omit<
  Market,
  "exchange" | "pair" | "priceTick" | "sizeStep" | "minSize" | "minValue"
> & {
  priceTick: Numeric;
  sizeStep: Numeric;
  minSize: Numeric;
  minValue: Numeric;
};

function market(exchange: Exchange, input: MarketInput): Market {
  const base = input.base.toUpperCase();
  const quote = input.quote.toUpperCase();
  return {
    exchange,
    type: input.type,
    symbol: input.symbol,
    pair: base + "/" + quote,
    base,
    quote,
    active: input.active,
    status: input.status,
    priceTick: positive(input.priceTick),
    sizeStep: positive(input.sizeStep),
    minSize: positive(input.minSize),
    minValue: positive(input.minValue),
  };
}

const krakenAssets: Readonly<Record<string, string>> = {
  XXBT: "BTC",
  XBT: "BTC",
  XETH: "ETH",
  XXDG: "DOGE",
  XDG: "DOGE",
  XLTC: "LTC",
  XXRP: "XRP",
  XXLM: "XLM",
  XZEC: "ZEC",
  XETC: "ETC",
  XXMR: "XMR",
  XMLN: "MLN",
  ZUSD: "USD",
  ZEUR: "EUR",
  ZGBP: "GBP",
  ZJPY: "JPY",
  ZCAD: "CAD",
  ZAUD: "AUD",
};

function krakenAsset(value: string): string {
  return krakenAssets[value] ?? value;
}

async function fetchMarkets(
  exchange: Exchange,
  hip3: boolean,
): Promise<Market[]> {
  const rows: Market[] = [];
  const add = (
    input: Omit<MarketInput, "type"> & { type?: Market["type"] },
  ) => {
    rows.push(market(exchange, { ...input, type: input.type ?? "spot" }));
  };

  switch (exchange) {
    case "hyperliquid": {
      const client = new HyperliquidClient();
      const [spot, perps] = await Promise.all([
        client.getSpotMetadata(),
        hip3
          ? client.getAllPerpMetadata()
          : client.getPerpMetadata().then((m) => [m]),
      ]);
      const tokens = new Map(spot.tokens.map((token) => [token.index, token]));
      for (const pair of spot.universe) {
        const base = tokens.get(pair.tokens[0]);
        const quote = tokens.get(pair.tokens[1]);
        if (!base || !quote)
          throw new Error("Unknown Hyperliquid Spot token in " + pair.name);
        add({
          symbol: pair.name,
          base: base.name,
          quote: quote.name,
          active: true,
          status: "listed",
          priceTick: null,
          sizeStep: step(base.szDecimals),
          minSize: null,
          minValue: 10,
        });
      }
      perps.forEach((meta: PerpMeta) => {
        const collateral = tokens.get(meta.collateralToken);
        if (!collateral)
          throw new Error(
            "Unknown Hyperliquid collateral token " + meta.collateralToken,
          );
        for (const asset of meta.universe) {
          add({
            type: "perpetual",
            symbol: asset.name,
            base: asset.name,
            quote: collateral.name,
            active: !asset.isDelisted,
            status: asset.isDelisted ? "delisted" : "listed",
            priceTick: null,
            sizeStep: step(asset.szDecimals),
            minSize: null,
            minValue: 10,
          });
        }
      });
      break;
    }
    case "binance": {
      const info = await new BinanceClient().getExchangeInfo();
      for (const s of info.symbols) {
        let priceTick: Numeric = null;
        let sizeStep: Numeric = null;
        let minSize: Numeric = null;
        let minValue: Numeric = null;
        for (const filter of s.filters) {
          if (filter.filterType === "PRICE_FILTER" && "tickSize" in filter)
            priceTick = filter.tickSize;
          if (
            filter.filterType === "LOT_SIZE" &&
            "stepSize" in filter &&
            "minQty" in filter
          ) {
            sizeStep = filter.stepSize;
            minSize = filter.minQty;
          }
          if (
            (filter.filterType === "NOTIONAL" ||
              filter.filterType === "MIN_NOTIONAL") &&
            "minNotional" in filter
          ) {
            minValue = filter.minNotional;
          }
        }
        add({
          symbol: s.symbol,
          base: s.baseAsset,
          quote: s.quoteAsset,
          active: s.status === "TRADING" && s.isSpotTradingAllowed,
          status: s.status,
          priceTick,
          sizeStep,
          minSize,
          minValue,
        });
      }
      break;
    }
    case "bybit": {
      const response = await new BybitClient().getInstrumentsInfo({
        category: "spot",
      });
      check(response.retCode === 0, response.retMsg);
      for (const s of response.result.list) {
        if (!("basePrecision" in s.lotSizeFilter)) {
          throw new Error("Unexpected Bybit instrument: " + s.symbol);
        }
        add({
          symbol: s.symbol,
          base: s.baseCoin,
          quote: s.quoteCoin,
          active: s.status === "Trading",
          status: s.status,
          priceTick: s.priceFilter.tickSize,
          sizeStep: s.lotSizeFilter.basePrecision,
          minSize: s.lotSizeFilter.minOrderQty,
          minValue:
            "minOrderAmt" in s.lotSizeFilter
              ? s.lotSizeFilter.minOrderAmt
              : null,
        });
      }
      break;
    }
    case "okx": {
      const instruments = await new OkxClient().getInstruments({
        instType: "SPOT",
      });
      for (const s of instruments) {
        add({
          symbol: s.instId,
          base: s.baseCcy,
          quote: s.quoteCcy,
          active: s.state === "live",
          status: s.state,
          priceTick: s.tickSz,
          sizeStep: s.lotSz,
          minSize: s.minSz,
          minValue: null,
        });
      }
      break;
    }
    case "bitget": {
      const response = await new BitgetMetadataClient().getInstruments({
        category: "SPOT",
      });
      check(response.code === "00000", response.msg);
      for (const s of response.data) {
        add({
          symbol: s.symbol,
          base: s.baseCoin,
          quote: s.quoteCoin,
          active: s.status === "online",
          status: s.status,
          priceTick: step(s.pricePrecision),
          sizeStep: step(s.quantityPrecision),
          minSize: s.minOrderQty,
          minValue: s.minOrderAmount,
        });
      }
      break;
    }
    case "kucoin": {
      const response = await new KucoinClient().getSymbols();
      check(response.code === "200000", response.code);
      for (const s of response.data) {
        add({
          symbol: s.symbol,
          base: s.baseCurrency,
          quote: s.quoteCurrency,
          active: s.enableTrading,
          status: s.enableTrading ? "enabled" : "disabled",
          priceTick: s.priceIncrement,
          sizeStep: s.baseIncrement,
          minSize: s.baseMinSize,
          minValue: s.quoteMinSize,
        });
      }
      break;
    }
    case "gateio": {
      const pairs = await new GateClient().getSpotCurrencyPairs();
      for (const s of pairs) {
        if (!s.id || !s.base || !s.quote)
          throw new Error("Gate.io returned an incomplete currency pair");
        add({
          symbol: s.id,
          base: s.base,
          quote: s.quote,
          active: s.trade_status === "tradable",
          status: s.trade_status ?? "unknown",
          priceTick: step(s.precision),
          sizeStep: step(s.amount_precision),
          minSize: s.min_base_amount,
          minValue: s.min_quote_amount,
        });
      }
      break;
    }
    case "coinbase": {
      const response = await new CoinbaseClient().getPublicProducts({
        product_type: "SPOT",
        get_all_products: true,
      });
      if (
        response.num_products !== undefined &&
        response.num_products > response.products.length
      ) {
        throw new Error(
          "Coinbase returned an incomplete list of Spot products",
        );
      }
      for (const s of response.products) {
        let status: string = s.status;
        if (s.trading_disabled || s.is_disabled)
          status = s.status === "online" ? "disabled" : s.status;
        else if (s.cancel_only) status = "cancel_only";
        else if (s.auction_mode) status = "auction";
        else if (s.view_only) status = "view_only";
        add({
          symbol: s.product_id,
          base: s.base_currency_id,
          quote: s.quote_currency_id,
          active: status === "online",
          status,
          priceTick: positive(s.price_increment) ?? s.quote_increment,
          sizeStep: s.base_increment,
          minSize: s.base_min_size,
          minValue: s.quote_min_size,
        });
      }
      break;
    }
    case "kraken": {
      const response = await new KrakenClient().getAssetPairs();
      check(response.error.length === 0, response.error.join(", "));
      for (const [key, s] of Object.entries(response.result)) {
        add({
          symbol: s.altname || key,
          base: krakenAsset(s.base),
          quote: krakenAsset(s.quote),
          active: s.status === "online",
          status: s.status ?? "unknown",
          priceTick: positive(s.tick_size) ?? step(s.pair_decimals),
          sizeStep: step(s.lot_decimals),
          minSize: s.ordermin,
          minValue: s.costmin,
        });
      }
      break;
    }
    case "htx": {
      const response = await new HtxClient().getTradingSymbols();
      check(response.status === "ok", "HTX returned status " + response.status);
      for (const s of response.data) {
        add({
          symbol: s.sc,
          base: s.bc,
          quote: s.qc,
          active: s.state === "online",
          status: s.state,
          priceTick: step(s.tpp),
          sizeStep: step(s.tap),
          minSize: null,
          minValue: null,
        });
      }
      break;
    }
  }
  if (!rows.length) throw new Error("The exchange returned no markets");
  const seen = new Set<string>();
  for (const row of rows) {
    const id = keyOf(row);
    if (seen.has(id)) throw new Error("Duplicate market: " + id);
    seen.add(id);
  }
  return rows;
}

function keyOf(m: Market): string {
  return m.exchange + ":" + m.type + ":" + m.symbol;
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

interface Level {
  price: number;
  size: number;
}

interface Book {
  exchange: Exchange;
  symbol: string;
  quote: "USD" | "USDC" | "USDT";
  market: "spot" | "perpetual";
  receivedAt: string;
  exchangeTime: string | null;
  bids: Level[];
  asks: Level[];
}

type RawBook = Omit<Book, "exchange" | "receivedAt" | "exchangeTime"> & {
  time?: string | number;
};

function level(
  price: string | number | undefined,
  size: string | number | undefined,
): Level {
  const p = Number(price);
  const s = Number(size);
  if (
    price === undefined ||
    size === undefined ||
    price === "" ||
    size === "" ||
    !Number.isFinite(p) ||
    !Number.isFinite(s) ||
    p <= 0 ||
    s < 0
  ) {
    throw new Error("The exchange returned an invalid order book level");
  }
  return { price: p, size: s };
}

function pairs(rows: ReadonlyArray<ReadonlyArray<string | number>>): Level[] {
  return rows.map((row) => level(row[0], row[1]));
}

function required<T>(value: T | null | undefined, exchange: string): T {
  if (value === null || value === undefined) {
    throw new Error("No order book returned by " + exchange);
  }
  return value;
}

async function requestBook(
  exchange: Exchange,
  asset: string,
  depth: number,
): Promise<RawBook> {
  const usdt = { quote: "USDT", market: "spot" } as const;
  switch (exchange) {
    case "hyperliquid": {
      const params: GetOrderBookRequest = { coin: asset };
      const book: OrderBookResponse = required(
        await new HyperliquidClient().getOrderBook(params),
        exchange,
      );
      const [bids, asks] = book.levels;
      return {
        symbol: book.coin,
        quote: "USDC",
        market:
          book.coin.startsWith("@") || book.coin.includes("/")
            ? "spot"
            : "perpetual",
        time: book.time,
        bids: bids.map((l) => level(l.px, l.sz)),
        asks: asks.map((l) => level(l.px, l.sz)),
      };
    }
    case "binance": {
      const symbol = asset + "USDT";
      const params: SpotOrderBookParams = { symbol, limit: depth };
      const book = await new BinanceClient().getOrderBook(params);
      return {
        ...usdt,
        symbol,
        bids: pairs(book.bids),
        asks: pairs(book.asks),
      };
    }
    case "bybit": {
      const symbol = asset + "USDT";
      const params: GetOrderbookParamsV5 = {
        category: "spot",
        symbol,
        limit: depth,
      };
      const res = await new BybitClient().getOrderbook(params);
      if (res.retCode !== 0) throw new Error(res.retMsg);
      return {
        ...usdt,
        symbol,
        time: res.result.ts,
        bids: pairs(res.result.b),
        asks: pairs(res.result.a),
      };
    }
    case "okx": {
      const symbol = asset + "-USDT";
      const [book] = await new OkxClient().getOrderBook({
        instId: symbol,
        sz: String(depth),
      });
      const data = required(book, exchange);
      return {
        ...usdt,
        symbol,
        time: data.ts,
        bids: pairs(data.bids),
        asks: pairs(data.asks),
      };
    }
    case "bitget": {
      const symbol = asset + "USDT";
      const res = await new BitgetClient().getSpotOrderBookDepth({
        symbol,
        type: "step0",
        limit: String(depth),
      });
      const book = required(res.data, exchange);
      return {
        ...usdt,
        symbol,
        time: book.ts,
        bids: pairs(book.bids),
        asks: pairs(book.asks),
      };
    }
    case "kucoin": {
      const symbol = asset + "-USDT";
      const res = await new KucoinClient().getOrderBookLevel100({ symbol });
      const book = required(res.data, exchange);
      return {
        ...usdt,
        symbol,
        time: book.time,
        bids: pairs(book.bids),
        asks: pairs(book.asks),
      };
    }
    case "gateio": {
      const symbol = asset + "_USDT";
      const params: GetSpotOrderBookReq = {
        currency_pair: symbol,
        limit: depth,
      };
      const book = await new GateClient().getSpotOrderBook(params);
      return {
        ...usdt,
        symbol,
        time: book.update,
        bids: pairs(book.bids),
        asks: pairs(book.asks),
      };
    }
    case "coinbase": {
      const symbol = asset + "-USD";
      const { pricebook } = await new CoinbaseClient().getPublicProductBook({
        product_id: symbol,
        limit: depth,
      });
      return {
        symbol,
        quote: "USD",
        market: "spot",
        time: pricebook.time,
        bids: pricebook.bids.map((l) => level(l.price, l.size)),
        asks: pricebook.asks.map((l) => level(l.price, l.size)),
      };
    }
    case "kraken": {
      const pair = (asset === "BTC" ? "XBT" : asset) + "USD";
      const params: SpotGetOrderBookParams = { pair, count: depth };
      const res = await new KrakenClient().getOrderBook(params);
      const [entry] = Object.entries(res.result);
      const [symbol, book] = required(entry, exchange);
      return {
        symbol,
        quote: "USD",
        market: "spot",
        bids: pairs(book.bids),
        asks: pairs(book.asks),
      };
    }
    case "htx": {
      const symbol = asset.toLowerCase() + "usdt";
      const params: SpotGetDepthReq = {
        symbol,
        type: "step0",
        depth: [5, 10, 20, 30].find((n) => n >= depth),
      };
      const res = await new HtxClient().getMarketDepth(params);
      const book = required(res.tick, exchange);
      return {
        ...usdt,
        symbol,
        time: book.ts,
        bids: pairs(book.bids),
        asks: pairs(book.asks),
      };
    }
  }
}

async function fetchBook(
  exchange: Exchange,
  asset: string,
  depth: number,
): Promise<Book> {
  const { time, ...raw } = await requestBook(exchange, asset, depth);
  const positive = (l: Level) => l.size > 0;
  const bids = raw.bids
    .filter(positive)
    .sort((a, b) => b.price - a.price)
    .slice(0, depth);
  const asks = raw.asks
    .filter(positive)
    .sort((a, b) => a.price - b.price)
    .slice(0, depth);
  if (!bids.length || !asks.length)
    throw new Error("The order book has an empty side");
  let exchangeTime: string | null = null;
  if (time !== undefined && time !== "") {
    const date = new Date(
      typeof time === "string" && /^\d+$/.test(time) ? Number(time) : time,
    );
    if (Number.isFinite(date.getTime())) exchangeTime = date.toISOString();
  }
  return {
    ...raw,
    exchange,
    receivedAt: new Date().toISOString(),
    exchangeTime,
    bids,
    asks,
  };
}

import { readFile, rename, unlink, writeFile } from "node:fs/promises";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";

export type Side = "long" | "short";
export interface PositionOptions {
  asset?: string;
  side?: Side;
  balance: number;
  riskPercent?: number;
  riskAmount?: number;
  stop?: number;
  stopPercent?: number;
  entry?: number;
  leverage?: number;
  allowanceBps?: number;
  targetRatio?: number;
  parts?: number;
  exchanges?: Exchange[];
}

export class PositionInputError extends Error {}
function input(ok: unknown, message: string): asserts ok {
  if (!ok) throw new PositionInputError(message);
}
function num(
  value: number,
  name: string,
  min: number,
  max: number,
  exclusiveMin = true,
): number {
  input(
    typeof value === "number" &&
      Number.isFinite(value) &&
      (exclusiveMin ? value > min : value >= min) &&
      value <= max,
    name +
      " must be " +
      (exclusiveMin ? "greater than " : "at least ") +
      min +
      " and at most " +
      max,
  );
  return value;
}

interface Settings {
  asset: string;
  side: Side;
  balance: number;
  riskBudget: number;
  stop?: number;
  stopPercent?: number;
  entry?: number;
  leverage: number;
  allowanceBps: number;
  targetRatio: number;
  parts: number;
  exchanges: Exchange[];
}

function settings(o: PositionOptions): Settings {
  input(
    o.asset === undefined || typeof o.asset === "string",
    "asset must be a string",
  );
  const asset = (o.asset ?? "BTC").trim();
  input(
    /^[A-Za-z0-9]{1,20}$/.test(asset),
    "asset must be a base asset symbol such as BTC or ETH",
  );
  const side = o.side ?? "long";
  input(side === "long" || side === "short", "side must be long or short");
  const balance = num(o.balance, "balance", 0, 1e12);
  input(
    !(o.riskPercent !== undefined && o.riskAmount !== undefined),
    "Use either risk-percent or risk-amount, not both",
  );
  const riskBudget =
    o.riskAmount !== undefined
      ? num(o.riskAmount, "risk-amount", 0, balance)
      : (balance * num(o.riskPercent ?? 1, "risk-percent", 0, 100)) / 100;
  input(
    !(o.stop !== undefined && o.stopPercent !== undefined),
    "Use either stop or stop-percent, not both",
  );
  const s: Settings = {
    asset: asset.toUpperCase(),
    side,
    balance,
    riskBudget,
    leverage: num(o.leverage ?? 1, "leverage", 1, 100, false),
    allowanceBps: num(o.allowanceBps ?? 0, "allowance-bps", 0, 1000, false),
    targetRatio: num(o.targetRatio ?? 2, "target-ratio", 0, 100),
    parts: num(o.parts ?? 1, "parts", 1, 50, false),
    exchanges: o.exchanges ? o.exchanges : [...EXCHANGES],
  };
  input(Number.isInteger(s.parts), "parts must be an integer");
  input(
    Array.isArray(s.exchanges) &&
      s.exchanges.length > 0 &&
      s.exchanges.every(isExchange),
    "Select at least one supported exchange",
  );
  s.exchanges = [...new Set(s.exchanges)];
  if (o.entry !== undefined) s.entry = num(o.entry, "entry", 0, 1e12);
  if (o.stop !== undefined) s.stop = num(o.stop, "stop", 0, 1e12);
  else s.stopPercent = num(o.stopPercent ?? 2, "stop-percent", 0, 99);
  if (s.entry !== undefined && s.stop !== undefined) {
    input(
      side === "long" ? s.stop < s.entry : s.stop > s.entry,
      "The stop must be below the entry for a long position and above it for a short position",
    );
  }
  return s;
}

const SCALE = 10n ** 20n;
function plain(n: number): string {
  if (!Number.isFinite(n)) throw new Error("Non-finite number");
  if (n === 0) return "0";
  return n.toFixed(20).replace(/\.?0+$/, "") || "0";
}
function toUnits(n: number): bigint {
  const [whole = "0", fraction = ""] = plain(Math.abs(n)).split(".");
  const v = BigInt(whole) * SCALE + BigInt(fraction.padEnd(20, "0"));
  return n < 0 ? -v : v;
}
function fromUnits(v: bigint): string {
  const negative = v < 0n;
  const a = negative ? -v : v;
  const fraction = (a % SCALE).toString().padStart(20, "0").replace(/0+$/, "");
  return (
    (negative ? "-" : "") +
    (a / SCALE).toString() +
    (fraction ? "." + fraction : "")
  );
}
function floorQuantity(q: number, sizeStep: number): bigint {
  if (q <= 0) return 0n;
  const unit = toUnits(Number(sizeStep.toPrecision(12)));
  if (unit <= 0n) throw new Error("Invalid quantity step");
  const count = toUnits(Number(q.toPrecision(15))) / unit;
  return count * unit;
}
function roundPrice(
  price: number,
  m: Market,
  sizeStep: number,
  up: boolean,
): number {
  let tick: number;
  if (m.exchange === "hyperliquid") {
    const szDecimals = Math.max(0, Math.round(-Math.log10(sizeStep)));
    const magnitude = Math.floor(Math.log10(price));
    const places = Math.min(
      Math.max(0, 6 - szDecimals),
      Math.max(0, 4 - magnitude),
    );
    tick = 10 ** -places;
  } else {
    tick = m.priceTick ?? 1e-8;
  }
  const unit = toUnits(Number(tick.toPrecision(12)));
  const value = toUnits(Number(price.toPrecision(15)));
  const count = value / unit + (up && value % unit !== 0n ? 1n : 0n);
  return Number(fromUnits(count * unit));
}

function selectMarket(
  exchange: Exchange,
  markets: Market[],
  asset: string,
): Market {
  const type = exchange === "hyperliquid" ? "perpetual" : "spot";
  const quote =
    exchange === "hyperliquid"
      ? "USDC"
      : exchange === "coinbase" || exchange === "kraken"
        ? "USD"
        : "USDT";
  const selected = markets.find(
    (m) =>
      m.exchange === exchange &&
      m.type === type &&
      m.base === asset &&
      m.quote === quote,
  );
  if (!selected)
    throw new Error(
      "No " + asset + "/" + quote + " " + type + " market on " + exchange,
    );
  if (!selected.active)
    throw new Error(
      selected.symbol +
        " is not active on " +
        exchange +
        " (" +
        selected.status +
        ")",
    );
  return selected;
}

interface Execution {
  filled: number;
  average: number | null;
  worst: number | null;
  complete: boolean;
}
function walkBook(levels: Level[], quantity: number): Execution {
  let remaining = quantity;
  let filled = 0;
  let cost = 0;
  let worst: number | null = null;
  for (const l of levels) {
    if (remaining <= 1e-15) break;
    const take = Math.min(remaining, l.size);
    filled += take;
    cost += take * l.price;
    remaining -= take;
    worst = l.price;
  }
  return {
    filled,
    average: filled > 0 ? cost / filled : null,
    worst,
    complete: remaining <= Math.max(1e-12, quantity * 1e-10),
  };
}

export function splitQuantity(
  quantity: string,
  sizeStep: number,
  parts: number,
): string[] {
  const unit = toUnits(Number(sizeStep.toPrecision(12)));
  const [whole = "0", fraction = ""] = quantity.split(".");
  const total = BigInt(whole) * SCALE + BigInt(fraction.padEnd(20, "0"));
  const count = total / unit;
  const n = BigInt(parts);
  const each = count / n;
  const extra = count % n;
  const out: string[] = [];
  for (let i = 0n; i < n; i++) {
    const value = (each + (i < extra ? 1n : 0n)) * unit;
    if (value > 0n) out.push(fromUnits(value));
  }
  return out;
}

function problemsFor(quantity: number, price: number, m: Market): string[] {
  const problems: string[] = [];
  if (quantity <= 0)
    problems.push("The calculated quantity rounds down to zero");
  if (m.minSize !== null && quantity < m.minSize)
    problems.push(
      "Quantity " +
        plain(quantity) +
        " is below the minimum size " +
        plain(m.minSize),
    );
  if (m.minValue !== null && quantity * price < m.minValue)
    problems.push(
      "Order value " +
        (quantity * price).toFixed(4) +
        " is below the minimum value " +
        plain(m.minValue),
    );
  return problems;
}

function calculate(
  m: Market,
  book: Pick<Book, "bids" | "asks" | "receivedAt">,
  s: Settings,
) {
  if (m.sizeStep === null)
    throw new Error(
      "The exchange did not report a quantity step for " + m.symbol,
    );
  const sizeStep = m.sizeStep;
  const bestBid = book.bids[0];
  const bestAsk = book.asks[0];
  if (!bestBid || !bestAsk) throw new Error("The order book has an empty side");
  if (bestBid.price > bestAsk.price)
    throw new Error("The order book is crossed");
  const long = s.side === "long";
  const sign = long ? 1 : -1;
  const levels = long ? book.asks : book.bids;
  const reference = long ? bestAsk.price : bestBid.price;
  const entry =
    s.entry === undefined ? reference : roundPrice(s.entry, m, sizeStep, !long);
  if (entry <= 0) throw new Error("The entry price rounds to zero");
  const rawStop = s.stop ?? entry * (1 - (sign * (s.stopPercent ?? 2)) / 100);
  if (rawStop <= 0) throw new Error("The stop price must be positive");
  const stop = roundPrice(rawStop, m, sizeStep, long);
  if (stop <= 0 || (long ? stop >= entry : stop <= entry))
    throw new Error(
      "The stop is on the wrong side of the entry price, or too close to it",
    );
  const allowance = s.allowanceBps / 10_000;
  const costPerUnit = entry * allowance;
  const lossPerUnit = Math.abs(entry - stop) + costPerUnit;
  const byRisk = s.riskBudget / lossPerUnit;
  const byCapital = (s.balance * s.leverage) / entry;
  let quantityUnits = floorQuantity(Math.min(byRisk, byCapital), sizeStep);
  let limitedBy: "risk" | "capital" | "order book" =
    byRisk <= byCapital ? "risk" : "capital";

  const lossAt = (qty: number, fill: number): number =>
    qty * ((fill - stop) * sign + fill * allowance);

  if (s.entry === undefined && quantityUnits > 0n) {
    // Reduce the order until the visible book can fill it within the loss budget.
    for (let i = 0; i < 30 && quantityUnits > 0n; i++) {
      const qty = Number(fromUnits(quantityUnits));
      const ex = walkBook(levels, qty);
      let next = qty;
      if (!ex.complete) next = Math.min(next, ex.filled);
      if (ex.average !== null) {
        const actual = lossAt(qty, ex.average);
        if (actual > s.riskBudget * (1 + 1e-12)) {
          next = Math.min(next, (qty * s.riskBudget) / actual);
        }
        const value = qty * ex.average;
        const capital = s.balance * s.leverage;
        if (value > capital * (1 + 1e-12)) {
          next = Math.min(next, capital / ex.average);
        }
      }
      if (next >= qty) break;
      limitedBy = "order book";
      let reduced = floorQuantity(Math.max(0, next), sizeStep);
      if (reduced >= quantityUnits) {
        reduced = quantityUnits - toUnits(Number(sizeStep.toPrecision(12)));
        if (reduced < 0n) reduced = 0n;
      }
      quantityUnits = reduced;
    }
  }

  const quantity = fromUnits(quantityUnits);
  const qty = Number(quantity);
  const execution = s.entry === undefined ? walkBook(levels, qty) : null;
  const fill = execution?.average ?? entry;
  if (s.entry === undefined && qty > 0) {
    if (!execution?.complete)
      throw new Error(
        "Could not find a quantity that fits the visible order book",
      );
    if (
      lossAt(qty, fill) > s.riskBudget * (1 + 1e-9) ||
      qty * fill > s.balance * s.leverage * (1 + 1e-9)
    )
      throw new Error("Could not find a quantity within the requested limits");
  }
  const distance = Math.abs(fill - stop);
  const rawTarget = fill + sign * distance * s.targetRatio;
  const target =
    rawTarget > 0 ? roundPrice(rawTarget, m, sizeStep, !long) : null;
  const value = qty * fill;
  const parts = splitQuantity(quantity, sizeStep, s.parts);
  const problems = problemsFor(qty, fill, m);
  const partProblems =
    s.parts > 1
      ? [...new Set(parts.flatMap((p) => problemsFor(Number(p), fill, m)))]
      : [];
  if (s.parts > 1 && parts.length < s.parts)
    partProblems.push(
      "The quantity has too few steps to split into " + s.parts + " orders",
    );

  return {
    exchange: m.exchange,
    symbol: m.symbol,
    market: m.type,
    base: m.base,
    quote: m.quote,
    side: s.side,
    entryType: s.entry === undefined ? "market estimate" : "limit",
    referencePrice: reference,
    entryPrice: fill,
    stopPrice: stop,
    targetPrice: target !== null && target > 0 ? target : null,
    quantity,
    orderValue: value,
    requiredCapital: value / s.leverage,
    leverage: s.leverage,
    riskBudget: s.riskBudget,
    estimatedLossAtStop: qty === 0 ? 0 : lossAt(qty, fill),
    estimatedLossPercent: qty === 0 ? 0 : (lossAt(qty, fill) / s.balance) * 100,
    estimatedAllowance: fill * qty * allowance,
    slippageBps:
      execution?.average != null
        ? (((execution.average - reference) * sign) / reference) * 10_000
        : null,
    limitedBy,
    rules: {
      sizeStep,
      priceTick: m.priceTick,
      minSize: m.minSize,
      minValue: m.minValue,
    },
    valid: problems.length === 0,
    problems,
    parts,
    partsValid:
      s.parts === 1
        ? problems.length === 0
        : parts.length === s.parts && partProblems.length === 0,
    partProblems,
    receivedAt: book.receivedAt,
  };
}
function tidy(result: ReturnType<typeof calculate>) {
  const clean = (n: number): number => Number(n.toPrecision(15));
  return {
    ...result,
    entryPrice: clean(result.entryPrice),
    stopPrice: clean(result.stopPrice),
    orderValue: clean(result.orderValue),
    requiredCapital: clean(result.requiredCapital),
    estimatedLossAtStop: clean(result.estimatedLossAtStop),
    estimatedLossPercent: clean(result.estimatedLossPercent),
    estimatedAllowance: clean(result.estimatedAllowance),
    targetPrice: result.targetPrice === null ? null : clean(result.targetPrice),
    slippageBps: result.slippageBps === null ? null : clean(result.slippageBps),
  };
}
export type PositionResult = ReturnType<typeof calculate>;

export async function calculatePositions(options: PositionOptions) {
  const s = settings(options);
  const settled = await Promise.allSettled(
    s.exchanges.map((exchange) =>
      withTimeout(
        (async () => {
          const [markets, book] = await Promise.all([
            fetchMarkets(exchange, false),
            fetchBook(exchange, s.asset, 100),
          ]);
          const m = selectMarket(exchange, markets, s.asset);
          return tidy(calculate(m, book, s));
        })(),
        30_000,
      ),
    ),
  );
  const positions: PositionResult[] = [];
  const errors: Failure[] = [];
  settled.forEach((r, i) => {
    const exchange = s.exchanges[i];
    if (!exchange) return;
    if (r.status === "fulfilled") positions.push(r.value);
    else errors.push({ exchange, error: errorMessage(r.reason) });
  });
  return {
    calculatedAt: new Date().toISOString(),
    asset: s.asset,
    side: s.side,
    positions,
    errors,
  };
}
export type PositionReport = Awaited<ReturnType<typeof calculatePositions>>;

function positionCsv(report: PositionReport): string {
  const columns = [
    "exchange",
    "symbol",
    "market",
    "quote",
    "side",
    "entryType",
    "entryPrice",
    "stopPrice",
    "targetPrice",
    "quantity",
    "orderValue",
    "requiredCapital",
    "estimatedLossAtStop",
    "limitedBy",
    "valid",
  ] as const;
  const cell = (v: unknown): string => {
    const text = v === null || v === undefined ? "" : String(v);
    const safe =
      /^[=+@-]/.test(text) && !/^-?\d+(\.\d+)?$/.test(text) ? "'" + text : text;
    return '"' + safe.replaceAll('"', '""') + '"';
  };
  return (
    [
      columns.join(","),
      ...report.positions.map((p) => columns.map((c) => cell(p[c])).join(",")),
    ].join("\n") + "\n"
  );
}

const FILTER_KEYS = {
  asset: { type: "string" },
  side: { type: "string" },
  balance: { type: "string" },
  "risk-percent": { type: "string" },
  "risk-amount": { type: "string" },
  stop: { type: "string" },
  "stop-percent": { type: "string" },
  entry: { type: "string" },
  leverage: { type: "string" },
  "allowance-bps": { type: "string" },
  "target-ratio": { type: "string" },
  parts: { type: "string" },
  exchanges: { type: "string" },
} as const;

function optionsFrom(
  values: Partial<Record<keyof typeof FILTER_KEYS, string>>,
): PositionOptions {
  const n = (key: keyof typeof FILTER_KEYS): number | undefined => {
    const v = values[key];
    if (v === undefined) return undefined;
    input(
      /^\d+(\.\d+)?$/.test(v),
      key + " must be a non-negative decimal number",
    );
    return Number(v);
  };
  const balance = n("balance");
  input(balance !== undefined, "balance is required");
  const o: PositionOptions = { balance };
  if (values.asset !== undefined) o.asset = values.asset;
  if (values.side !== undefined) {
    input(
      values.side === "long" || values.side === "short",
      "side must be long or short",
    );
    o.side = values.side;
  }
  const fields = {
    riskPercent: "risk-percent",
    riskAmount: "risk-amount",
    stop: "stop",
    stopPercent: "stop-percent",
    entry: "entry",
    leverage: "leverage",
    allowanceBps: "allowance-bps",
    targetRatio: "target-ratio",
    parts: "parts",
  } as const;
  for (const [field, key] of Object.entries(fields)) {
    const v = n(key);
    if (v !== undefined) Object.assign(o, { [field]: v });
  }
  if (values.exchanges !== undefined) {
    try {
      o.exchanges = parseExchanges(values.exchanges);
    } catch (e) {
      throw new PositionInputError(errorMessage(e));
    }
  }
  settings(o);
  return o;
}

async function batch(file: string) {
  const data: unknown = JSON.parse(await readFile(file, "utf8"));
  input(
    Array.isArray(data) && data.length > 0 && data.length <= 20,
    "The batch file must contain an array of 1 to 20 calculation objects",
  );
  const requests: PositionOptions[] = data.map((item: unknown, i) => {
    input(
      typeof item === "object" && item !== null && !Array.isArray(item),
      "Batch item " + (i + 1) + " must be an object",
    );
    const allowed = [
      "asset",
      "side",
      "balance",
      "riskPercent",
      "riskAmount",
      "stop",
      "stopPercent",
      "entry",
      "leverage",
      "allowanceBps",
      "targetRatio",
      "parts",
      "exchanges",
    ];
    for (const key of Object.keys(item))
      input(
        allowed.includes(key),
        "Unknown field in batch item " + (i + 1) + ": " + key,
      );
    const o = item as PositionOptions;
    settings(o);
    return o;
  });
  const reports: PositionReport[] = [];
  for (const request of requests)
    reports.push(await calculatePositions(request));
  return reports;
}

const calculatorScript = [
  'const form=document.getElementById("calculator");',
  'const status=document.getElementById("status");',
  'const errors=document.getElementById("errors");',
  'const table=document.getElementById("results");',
  'const tbody=table.querySelector("tbody");',
  "const fmt=(n)=>Number(n.toPrecision(10)).toString();",
  'form.addEventListener("submit",async(event)=>{',
  "event.preventDefault();",
  'const button=form.querySelector("button");',
  "button.disabled=true;",
  'status.textContent="Loading market data...";',
  "errors.replaceChildren();tbody.replaceChildren();table.hidden=true;",
  "try{",
  "const params=new URLSearchParams(new FormData(form));",
  'const response=await fetch("/position-size?"+params.toString());',
  "const data=await response.json();",
  'if(!response.ok)throw new Error(data.error||"Calculation failed");',
  "for(const p of data.positions){",
  'const row=document.createElement("tr");',
  'for(const value of [p.exchange,p.symbol+" ("+p.market+")",fmt(p.entryPrice),fmt(p.stopPrice),p.quantity+" "+p.base,p.orderValue.toFixed(2)+" "+p.quote,p.estimatedLossAtStop.toFixed(2)+" "+p.quote,p.valid?"Within market limits":p.problems.join("; ")]){',
  'const cell=document.createElement("td");cell.textContent=value;row.append(cell);}',
  "tbody.append(row);}",
  "for(const e of data.errors){",
  'const li=document.createElement("li");li.textContent=e.exchange+": "+e.error;errors.append(li);}',
  "table.hidden=data.positions.length===0;",
  'status.textContent="Calculated at "+new Date(data.calculatedAt).toLocaleTimeString("en-GB");',
  "}catch(e){status.textContent=e instanceof Error?e.message:String(e);}",
  "finally{button.disabled=false;}",
  "});",
].join("\n");

const calculatorPage = [
  '<!doctype html><html lang="en-GB"><head><meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width,initial-scale=1">',
  "<title>Crypto position size calculator</title><style>",
  "body{font-family:system-ui,sans-serif;max-width:1100px;margin:2rem auto;padding:0 1rem;color:#222}",
  "form{display:flex;flex-wrap:wrap;gap:1rem;align-items:end}",
  "label{display:flex;flex-direction:column;gap:.3rem}",
  "input,select,button{font:inherit;padding:.45rem}button{cursor:pointer}",
  ".table{overflow-x:auto;margin-top:1.5rem}",
  "table{border-collapse:collapse;width:100%;text-align:right}",
  "th,td{border-bottom:1px solid #ddd;padding:.55rem;white-space:nowrap}",
  "th:first-child,td:first-child{text-align:left}",
  "</style></head><body><h1>Crypto position size calculator</h1>",
  "<p>Calculate order quantities from public market data. This calculator does not place orders.</p>",
  '<form id="calculator">',
  '<label>Asset<input name="asset" value="BTC" required></label>',
  '<label>Side<select name="side"><option value="long">Long</option><option value="short">Short</option></select></label>',
  '<label>Balance<input name="balance" type="number" min="0.01" step="any" value="10000" required></label>',
  '<label>Risk (%)<input name="risk-percent" type="number" min="0.01" max="100" step="any" value="1" required></label>',
  '<label>Stop distance (%)<input name="stop-percent" type="number" min="0.01" max="99" step="any" value="2" required></label>',
  '<label>Leverage<input name="leverage" type="number" min="1" max="100" step="any" value="1" required></label>',
  '<label>Cost allowance (bps)<input name="allowance-bps" type="number" min="0" max="1000" step="any" value="0" required></label>',
  '<button type="submit">Calculate</button></form>',
  '<p id="status" role="status"></p><ul id="errors"></ul>',
  '<div class="table"><table hidden id="results"><thead><tr><th>Exchange</th><th>Market</th><th>Entry</th><th>Stop</th><th>Quantity</th><th>Order value</th><th>Estimated loss</th><th>Status</th></tr></thead>',
  "<tbody></tbody></table></div><script>",
  calculatorScript,
  "</script></body></html>",
].join("\n");

function queryOptions(url: URL): { options: PositionOptions; format: string } {
  const values: Partial<Record<keyof typeof FILTER_KEYS, string>> = {};
  const format = url.searchParams.get("format") ?? "json";
  input(format === "json" || format === "csv", "format must be json or csv");
  for (const [key, value] of url.searchParams) {
    input(
      url.searchParams.getAll(key).length === 1,
      "Repeated parameter: " + key,
    );
    if (key === "format") continue;
    input(Object.hasOwn(FILTER_KEYS, key), "Unknown parameter: " + key);
    values[key as keyof typeof FILTER_KEYS] = value;
  }
  return { options: optionsFrom(values), format };
}

export function createPositionSizeServer() {
  let active = 0;
  return createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const json = (status: number, body: unknown) => {
      res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(JSON.stringify(body));
    };
    if (req.method !== "GET") {
      res.setHeader("Allow", "GET");
      json(405, { error: "Use GET" });
      return;
    }
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/") {
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(calculatorPage);
      return;
    }
    if (url.pathname !== "/position-size") {
      json(404, { error: "Not found" });
      return;
    }
    try {
      const { options, format } = queryOptions(url);
      if (active >= 2) {
        json(429, { error: "Too many calculations in progress" });
        return;
      }
      active++;
      try {
        const report = await calculatePositions(options);
        const status = report.positions.length ? 200 : 502;
        if (format === "csv" && status === 200) {
          res.writeHead(200, {
            "Content-Type": "text/csv; charset=utf-8",
            "Cache-Control": "no-store",
          });
          res.end(positionCsv(report));
        } else json(status, report);
      } finally {
        active--;
      }
    } catch (e) {
      if (!res.headersSent)
        json(e instanceof PositionInputError ? 400 : 500, {
          error: errorMessage(e),
        });
      else res.end();
    }
  });
}

async function save(file: string, content: string) {
  const temp = resolve(file) + "." + randomUUID() + ".tmp";
  try {
    await writeFile(temp, content, { flag: "wx" });
    await rename(temp, file);
  } finally {
    await unlink(temp).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== "ENOENT") throw e;
    });
  }
}

const help = [
  "Crypto position size calculator",
  "Usage: node crypto-position-size-calculator.mts [options]",
  "",
  "  --asset BTC             Base asset (default BTC)",
  "  --side long|short       Position direction (default long)",
  "  --balance 10000         Account balance in quote currency (required)",
  "  --risk-percent 1        Percentage of balance at risk (default 1)",
  "  --risk-amount 100       Fixed amount at risk, instead of risk-percent",
  "  --stop-percent 2        Distance from entry to stop (default 2)",
  "  --stop PRICE            Absolute stop price, instead of stop-percent",
  "  --entry PRICE           Limit entry price; otherwise estimate from the order book",
  "  --leverage 1            Maximum order value as a multiple of balance (default 1)",
  "  --allowance-bps 0       Additional cost allowance in basis points",
  "  --target-ratio 2        Target distance as a multiple of stop distance",
  "  --parts 1               Split the quantity into this many orders",
  "  --exchanges LIST        Comma-separated exchanges: " + EXCHANGES.join(","),
  "  --batch FILE            Calculate an array of requests from a JSON file",
  "  --csv FILE              Save results as CSV",
  "  --json FILE             Save the complete report as JSON",
  "  --format table|json|csv Print table, JSON or CSV",
  "  --serve                 Start a local web calculator and JSON API",
  "  --port 8080             Local server port",
  "  --help                  Show this help",
].join("\n");

async function main() {
  const { values } = parseArgs({
    options: {
      ...FILTER_KEYS,
      batch: { type: "string" },
      csv: { type: "string" },
      json: { type: "string" },
      format: { type: "string" },
      serve: { type: "boolean" },
      port: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
    strict: true,
  });
  if (values.help) {
    console.log(help);
    return;
  }
  if (values.serve) {
    const incompatible = Object.keys(values).filter(
      (k) => k !== "serve" && k !== "port",
    );
    input(
      incompatible.length === 0,
      "With --serve, pass calculation parameters to the web calculator or API",
    );
    const port = integer(values.port ?? "8080", "port", 1, 65535);
    const server = createPositionSizeServer();
    server.listen(port, "127.0.0.1", () =>
      console.log("Calculator: http://127.0.0.1:" + port),
    );
    return;
  }
  input(values.port === undefined, "--port requires --serve");
  const format = values.format ?? (values.batch ? "json" : "table");
  input(
    format === "table" || format === "json" || format === "csv",
    "format must be table, json or csv",
  );
  const files = [values.batch, values.csv, values.json]
    .filter((f): f is string => f !== undefined)
    .map((f) => resolve(f));
  input(
    new Set(files).size === files.length,
    "Batch input and output files must use different paths",
  );
  if (values.batch) {
    const other = Object.keys(FILTER_KEYS).filter(
      (k) => values[k as keyof typeof FILTER_KEYS] !== undefined,
    );
    input(other.length === 0, "Put calculation parameters in the batch file");
  }
  const reports = values.batch
    ? await batch(values.batch)
    : [await calculatePositions(optionsFrom(values))];
  const csv = values.batch
    ? reports
        .map((r, i) => {
          const [header, ...lines] = positionCsv(r).trimEnd().split("\n");
          return [
            ...(i === 0 ? ['"request",' + header] : []),
            ...lines.map((l) => '"' + (i + 1) + '",' + l),
          ].join("\n");
        })
        .join("\n") + "\n"
    : reports.map(positionCsv).join("");
  const json =
    JSON.stringify(values.batch ? reports : reports[0], null, 2) + "\n";
  if (values.csv) await save(values.csv, csv);
  if (values.json) await save(values.json, json);
  if (format === "json") process.stdout.write(json);
  else if (format === "csv") process.stdout.write(csv);
  else {
    for (const r of reports) {
      console.log(r.asset + " " + r.side + " (" + r.calculatedAt + ")");
      console.table(
        r.positions.map((p) => ({
          exchange: p.exchange,
          symbol: p.symbol,
          entry: Number(p.entryPrice.toFixed(8)),
          stop: p.stopPrice,
          quantity: p.quantity,
          quote: p.quote,
          value: Number(p.orderValue.toFixed(2)),
          lossAtStop: Number(p.estimatedLossAtStop.toFixed(2)),
          limitedBy: p.limitedBy,
          valid: p.valid,
        })),
      );
      for (const p of r.positions) {
        for (const problem of [...p.problems, ...p.partProblems])
          console.error(p.exchange + ": " + problem);
        if (values.parts && Number(values.parts) > 1)
          console.log(p.exchange + " parts: " + p.parts.join(", "));
      }
    }
  }
  for (const r of reports)
    for (const e of r.errors) console.error(e.exchange + ": " + e.error);
  if (reports.some((r) => r.errors.length > 0)) process.exitCode = 1;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().catch((e: unknown) => {
    console.error(errorMessage(e));
    process.exitCode = 1;
  });
}
