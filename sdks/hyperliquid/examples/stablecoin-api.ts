import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  RestClient as HyperliquidClient,
  type SpotBalance,
} from "@siebly/hyperliquid-api";
import { MainClient as BinanceClient } from "binance";
import { RestClientV5 as BybitClient } from "bybit-api";
import { RestClient as OkxClient } from "okx-api";
import {
  RestClientV2 as BitgetBookClient,
  RestClientV3 as BitgetClient,
} from "bitget-api";
import { SpotClient as KucoinClient } from "kucoin-api";
import { RestClient as GateClient } from "gateio-api";
import { CBAdvancedTradeClient as CoinbaseClient } from "coinbase-api";
import { SpotClient as KrakenClient } from "@siebly/kraken-api";
import { SpotClient as HtxClient } from "@siebly/htx-api";

export const exchanges = [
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
export type Exchange = (typeof exchanges)[number];

export const stablecoins = [
  "USDC",
  "USDT",
  "USDT0",
  "DAI",
  "USDE",
  "FDUSD",
  "PYUSD",
  "USDS",
  "USD1",
  "RLUSD",
  "USDH",
  "TUSD",
  "USDD",
] as const;
export type Stablecoin = (typeof stablecoins)[number];

export interface Market {
  exchange: Exchange;
  symbol: string;
  base: string;
  quote: string;
  pair: string;
}
interface Level {
  price: number;
  size: number;
}
export interface Book {
  bids: Level[];
  asks: Level[];
}
export interface Failure {
  exchange: Exchange;
  symbol: string | null;
  error: string;
}
export type BookStatus = "usable" | "wide-spread" | "no-liquidity";
export type PegStatus = "within-range" | "above-peg" | "below-peg";

export interface Quote extends Market {
  bestBid: number | null;
  bestAsk: number | null;
  midpoint: number | null;
  spreadBps: number | null;
  relativeDeviationBps: number | null;
  bookStatus: BookStatus;
  bidDepth: number;
  askDepth: number;
  sale: {
    requested: number;
    filled: number;
    unfilled: number;
    averagePrice: number | null;
  };
}
export interface Valuation {
  exchange: Exchange;
  asset: string;
  usdPrice: number;
  deviationBps: number;
  differenceUsd: number;
  status: PegStatus;
  source: "same-exchange" | "cross-exchange";
  path: string[];
}
export interface Settings {
  exchanges: Exchange[];
  assets: Stablecoin[];
  testnet: boolean;
  references: boolean;
  thresholdBps: number;
  maxSpreadBps: number;
  maxMarkets: number;
  quantity: number;
}
export interface Report {
  capturedAt: string;
  network: "mainnet" | "testnet";
  exchanges: Exchange[];
  assets: Stablecoin[];
  thresholdBps: number;
  quotes: Quote[];
  valuations: Valuation[];
  summaries: {
    asset: Stablecoin;
    exchanges: number;
    medianUsd: number | null;
    lowestUsd: number | null;
    highestUsd: number | null;
    deviationBps: number | null;
    status: PegStatus | "unknown";
  }[];
  unavailable: { exchange: Exchange; asset: Stablecoin; reason: string }[];
  errors: Failure[];
  partial: boolean;
}

function check(ok: boolean, message: unknown): asserts ok {
  if (!ok)
    throw new Error(
      typeof message === "string" ? message : JSON.stringify(message),
    );
}
export function errorText(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (e && typeof e === "object") {
    const o = e as Record<string, unknown>;
    for (const k of ["message", "msg", "retMsg"]) {
      if (typeof o[k] === "string") return o[k];
    }
  }
  return typeof e === "string" ? e : "Exchange request failed.";
}
function required<T>(v: T | null | undefined): T {
  if (v === null || v === undefined)
    throw new Error("The exchange returned no data.");
  return v;
}
export function median(values: number[]): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}
export function isStablecoin(v: string): v is Stablecoin {
  return stablecoins.some((s) => s === v);
}
function isExchange(v: string): v is Exchange {
  return exchanges.some((s) => s === v);
}
const known = new Set<string>(["USD", ...stablecoins]);
type MarketInput = Pick<Market, "symbol" | "base" | "quote">;

const clients = {
  binance: new BinanceClient(),
  bybit: new BybitClient(),
  okx: new OkxClient(),
  bitget: new BitgetClient(),
  bitgetBooks: new BitgetBookClient(),
  kucoin: new KucoinClient(),
  gateio: new GateClient(),
  coinbase: new CoinbaseClient(),
  kraken: new KrakenClient(),
  htx: new HtxClient(),
};
const hyperliquidClients = new Map<boolean, HyperliquidClient>();
function hyperliquid(testnet: boolean): HyperliquidClient {
  let c = hyperliquidClients.get(testnet);
  if (!c) {
    c = new HyperliquidClient({ testnet }, { timeout: 15_000 });
    hyperliquidClients.set(testnet, c);
  }
  return c;
}

async function timed<T>(work: Promise<T>, ms = 30_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(new Error("Request timed out after " + ms / 1000 + " s.")),
          ms,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchMarkets(
  exchange: Exchange,
  testnet = false,
): Promise<Market[]> {
  const rows: Market[] = [];
  const add = (m: MarketInput, active = true) => {
    const base =
      exchange === "kraken" && m.base === "ZUSD" ? "USD" : m.base.toUpperCase();
    const quote =
      exchange === "kraken" && m.quote === "ZUSD"
        ? "USD"
        : m.quote.toUpperCase();
    if (
      active &&
      known.has(base) &&
      known.has(quote) &&
      base !== quote &&
      !rows.some((r) => r.symbol === m.symbol)
    ) {
      rows.push({
        exchange,
        symbol: m.symbol,
        base,
        quote,
        pair: base + "/" + quote,
      });
    }
  };
  switch (exchange) {
    case "hyperliquid": {
      const spot = await hyperliquid(testnet).getSpotMetadata();
      const tokens = new Map(spot.tokens.map((t) => [t.index, t]));
      for (const p of spot.universe) {
        const base = tokens.get(p.tokens[0]);
        const quote = tokens.get(p.tokens[1]);
        if (!base || !quote)
          throw new Error("Unknown Hyperliquid Spot token in " + p.name);
        add({ symbol: p.name, base: base.name, quote: quote.name });
      }
      break;
    }
    case "binance": {
      const info = await clients.binance.getExchangeInfo();
      for (const s of info.symbols)
        add(
          { symbol: s.symbol, base: s.baseAsset, quote: s.quoteAsset },
          s.status === "TRADING" && s.isSpotTradingAllowed,
        );
      break;
    }
    case "bybit": {
      const r = await clients.bybit.getInstrumentsInfo({ category: "spot" });
      check(r.retCode === 0, r.retMsg);
      for (const s of r.result.list)
        add(
          { symbol: s.symbol, base: s.baseCoin, quote: s.quoteCoin },
          s.status === "Trading",
        );
      break;
    }
    case "okx": {
      const r = await clients.okx.getInstruments({ instType: "SPOT" });
      for (const s of r)
        add(
          { symbol: s.instId, base: s.baseCcy, quote: s.quoteCcy },
          s.state === "live",
        );
      break;
    }
    case "bitget": {
      const r = await clients.bitget.getInstruments({ category: "SPOT" });
      check(r.code === "00000", r.msg);
      for (const s of r.data)
        add(
          { symbol: s.symbol, base: s.baseCoin, quote: s.quoteCoin },
          s.status === "online",
        );
      break;
    }
    case "kucoin": {
      const r = await clients.kucoin.getSymbols();
      check(r.code === "200000", r.code);
      for (const s of r.data)
        add(
          { symbol: s.symbol, base: s.baseCurrency, quote: s.quoteCurrency },
          s.enableTrading,
        );
      break;
    }
    case "gateio": {
      const r = await clients.gateio.getSpotCurrencyPairs();
      for (const s of r) {
        if (!s.id || !s.base || !s.quote)
          throw new Error("Gate.io returned an incomplete currency pair.");
        add(
          { symbol: s.id, base: s.base, quote: s.quote },
          s.trade_status === "tradable",
        );
      }
      break;
    }
    case "coinbase": {
      const r = await clients.coinbase.getPublicProducts({
        product_type: "SPOT",
        get_all_products: true,
      });
      if (r.num_products !== undefined && r.num_products > r.products.length)
        throw new Error(
          "Coinbase returned an incomplete list of Spot products.",
        );
      for (const s of r.products)
        add(
          {
            symbol: s.product_id,
            base: s.base_currency_id,
            quote: s.quote_currency_id,
          },
          s.status === "online" &&
            !s.trading_disabled &&
            !s.is_disabled &&
            !s.cancel_only &&
            !s.auction_mode &&
            !s.view_only,
        );
      break;
    }
    case "kraken": {
      const r = await clients.kraken.getAssetPairs();
      check(r.error.length === 0, r.error.join(", "));
      for (const [key, s] of Object.entries(r.result))
        add(
          { symbol: s.altname || key, base: s.base, quote: s.quote },
          s.status === "online",
        );
      break;
    }
    case "htx": {
      const r = await clients.htx.getTradingSymbols();
      check(r.status === "ok", "HTX returned status " + r.status);
      for (const s of r.data)
        add({ symbol: s.sc, base: s.bc, quote: s.qc }, s.state === "online");
      break;
    }
  }
  return rows.sort((a, b) => {
    const score = (m: Market) => {
      const rank = (v: string) =>
        v === "USD" ? -1 : stablecoins.findIndex((s) => s === v);
      return (
        Math.max(rank(m.base), rank(m.quote)) * 100 +
        Math.min(rank(m.base), rank(m.quote))
      );
    };
    return score(a) - score(b) || a.symbol.localeCompare(b.symbol);
  });
}

const catalogue = new Map<string, { at: number; work: Promise<Market[]> }>();
export function marketsFor(
  exchange: Exchange,
  testnet = false,
): Promise<Market[]> {
  const key = exchange + ":" + testnet;
  const saved = catalogue.get(key);
  if (saved && Date.now() - saved.at < 300_000) return saved.work;
  const work = timed(fetchMarkets(exchange, testnet));
  catalogue.set(key, { at: Date.now(), work });
  void work.catch(() => {
    if (catalogue.get(key)?.work === work) catalogue.delete(key);
  });
  return work;
}

function levels(
  rows: ReadonlyArray<ReadonlyArray<string | number | undefined>>,
): Level[] {
  return rows
    .map((r) => {
      const price = Number(r[0]);
      const size = Number(r[1]);
      if (
        r[0] === undefined ||
        r[1] === undefined ||
        r[0] === "" ||
        r[1] === "" ||
        !Number.isFinite(price) ||
        !Number.isFinite(size) ||
        price <= 0 ||
        size < 0
      )
        throw new Error("The exchange returned an invalid order book level.");
      return { price, size };
    })
    .filter((l) => l.size > 0);
}

export async function fetchBook(m: Market, testnet = false): Promise<Book> {
  const symbol = m.symbol;
  switch (m.exchange) {
    case "hyperliquid": {
      const b = await hyperliquid(testnet).getOrderBook({ coin: symbol });
      return {
        bids: levels(b.levels[0].map((l) => [l.px, l.sz])),
        asks: levels(b.levels[1].map((l) => [l.px, l.sz])),
      };
    }
    case "binance": {
      const b = await clients.binance.getOrderBook({ symbol, limit: 20 });
      return { bids: levels(b.bids), asks: levels(b.asks) };
    }
    case "bybit": {
      const r = await clients.bybit.getOrderbook({
        category: "spot",
        symbol,
        limit: 20,
      });
      check(r.retCode === 0, r.retMsg);
      return { bids: levels(r.result.b), asks: levels(r.result.a) };
    }
    case "okx": {
      const [b] = await clients.okx.getOrderBook({ instId: symbol, sz: "20" });
      const data = required(b);
      return { bids: levels(data.bids), asks: levels(data.asks) };
    }
    case "bitget": {
      const r = await clients.bitgetBooks.getSpotOrderBookDepth({
        symbol,
        type: "step0",
        limit: "20",
      });
      check(r.code === "00000", r.msg);
      const b = required(r.data);
      return { bids: levels(b.bids), asks: levels(b.asks) };
    }
    case "kucoin": {
      const r = await clients.kucoin.getOrderBookLevel100({ symbol });
      check(r.code === "200000", r.code);
      const b = required(r.data);
      return { bids: levels(b.bids), asks: levels(b.asks) };
    }
    case "gateio": {
      const b = await clients.gateio.getSpotOrderBook({
        currency_pair: symbol,
        limit: 20,
      });
      return { bids: levels(b.bids), asks: levels(b.asks) };
    }
    case "coinbase": {
      const { pricebook } = await clients.coinbase.getPublicProductBook({
        product_id: symbol,
        limit: 20,
      });
      return {
        bids: levels(pricebook.bids.map((l) => [l.price, l.size])),
        asks: levels(pricebook.asks.map((l) => [l.price, l.size])),
      };
    }
    case "kraken": {
      const r = await clients.kraken.getOrderBook({ pair: symbol, count: 20 });
      check(!r.error?.length, r.error.join(", "));
      const b = required(Object.entries(r.result)[0])[1];
      return { bids: levels(b.bids), asks: levels(b.asks) };
    }
    case "htx": {
      const r = await clients.htx.getMarketDepth({
        symbol,
        type: "step0",
        depth: 20,
      });
      check(r.status === "ok", "HTX returned status " + r.status);
      const b = required(r.tick);
      return { bids: levels(b.bids), asks: levels(b.asks) };
    }
  }
}

export function analyseBook(m: Market, book: Book, s: Settings): Quote {
  const bids = [...book.bids].sort((a, b) => b.price - a.price);
  const asks = [...book.asks].sort((a, b) => a.price - b.price);
  const bestBid = bids[0]?.price ?? null;
  const bestAsk = asks[0]?.price ?? null;
  let remaining = s.quantity;
  let proceeds = 0;
  for (const bid of bids) {
    if (remaining <= 0) break;
    const filled = Math.min(remaining, bid.size);
    proceeds += filled * bid.price;
    remaining -= filled;
  }
  const filled = s.quantity - remaining;
  const sale = {
    requested: s.quantity,
    filled,
    unfilled: Math.max(0, remaining),
    averagePrice: filled > 0 ? proceeds / filled : null,
  };
  if (bestBid === null || bestAsk === null) {
    return {
      ...m,
      bestBid,
      bestAsk,
      midpoint: null,
      spreadBps: null,
      relativeDeviationBps: null,
      bookStatus: "no-liquidity",
      bidDepth: 0,
      askDepth: 0,
      sale,
    };
  }
  if (bestBid > bestAsk) throw new Error("The order book is crossed.");
  const midpoint = (bestBid + bestAsk) / 2;
  const spreadBps = ((bestAsk - bestBid) / midpoint) * 10_000;
  return {
    ...m,
    bestBid,
    bestAsk,
    midpoint,
    spreadBps,
    relativeDeviationBps: (midpoint - 1) * 10_000,
    bookStatus: spreadBps > s.maxSpreadBps ? "wide-spread" : "usable",
    bidDepth: bids
      .filter((l) => l.price >= midpoint * 0.999)
      .reduce((n, l) => n + l.size, 0),
    askDepth: asks
      .filter((l) => l.price <= midpoint * 1.001)
      .reduce((n, l) => n + l.size, 0),
    sale,
  };
}

export function pegStatus(price: number, thresholdBps: number): PegStatus {
  const deviation = (price - 1) * 10_000;
  if (deviation > thresholdBps + 1e-8) return "above-peg";
  if (deviation < -thresholdBps - 1e-8) return "below-peg";
  return "within-range";
}

interface Price {
  price: number;
  source: Valuation["source"];
  path: string[];
}

export function calculateValuations(
  quotes: Quote[],
  selected: Exchange[],
  s: Settings,
): Valuation[] {
  const usable = quotes.filter(
    (q) => q.bookStatus === "usable" && q.midpoint !== null,
  );
  const direct = new Map<string, { exchange: Exchange; price: number }[]>();
  for (const q of usable) {
    let asset: string | undefined;
    let price = 0;
    if (q.quote === "USD") {
      asset = q.base;
      price = q.midpoint!;
    } else if (q.base === "USD") {
      asset = q.quote;
      price = 1 / q.midpoint!;
    }
    if (asset) {
      const values = direct.get(asset) ?? [];
      values.push({ exchange: q.exchange, price });
      direct.set(asset, values);
    }
  }

  const result: Valuation[] = [];
  for (const exchange of selected) {
    const graph = new Map<
      string,
      { to: string; rate: number; label: string }[]
    >();
    const edge = (from: string, to: string, rate: number, label: string) => {
      const rows = graph.get(from) ?? [];
      rows.push({ to, rate, label });
      graph.set(from, rows);
    };
    for (const q of usable.filter((v) => v.exchange === exchange)) {
      const label = exchange + ":" + q.pair;
      edge(q.base, q.quote, q.midpoint!, label);
      edge(q.quote, q.base, 1 / q.midpoint!, label);
    }
    // Traverse from the reference currency towards the asset.
    // Moving from currency A to currency B multiplies the known USD price
    // of A by the amount of A received for one unit of B.
    const prices = new Map<string, Price>();
    const costs = new Map<string, number>();
    const pending = new Set<string>();
    const core = new Set(["USD", "USDC", "USDT"]);
    const seed = (asset: string, price: Price, cost: number) => {
      prices.set(asset, price);
      costs.set(asset, cost);
      pending.add(asset);
    };
    seed("USD", { price: 1, source: "same-exchange", path: ["USD"] }, 0);
    const local = quotes.filter((q) => q.exchange === exchange);
    if (!s.testnet && local.length) {
      for (const asset of ["USDC", "USDT"]) {
        const external = direct.get(asset) ?? [];
        const price = median(external.map((v) => v.price));
        if (price !== null)
          seed(
            asset,
            {
              price,
              source: "cross-exchange",
              path: [
                "USD",
                [...new Set(external.map((v) => v.exchange))].join("+") +
                  ":" +
                  asset +
                  "/USD",
              ],
            },
            3,
          );
      }
    }
    while (pending.size) {
      let from = "";
      let lowest = Infinity;
      for (const candidate of pending) {
        const cost = costs.get(candidate)!;
        if (cost < lowest) {
          from = candidate;
          lowest = cost;
        }
      }
      pending.delete(from);
      const current = prices.get(from)!;
      for (const e of graph.get(from) ?? []) {
        const weight =
          core.has(from) && core.has(e.to)
            ? 1
            : core.has(from) || core.has(e.to)
              ? 5
              : 8;
        const cost = lowest + weight;
        if (cost < (costs.get(e.to) ?? Infinity)) {
          seed(
            e.to,
            {
              price: current.price / e.rate,
              source: current.source,
              path: [...current.path, e.label],
            },
            cost,
          );
        }
      }
    }
    for (const [asset] of prices) {
      if (
        asset !== "USD" &&
        !usable.some(
          (q) =>
            q.exchange === exchange && (q.base === asset || q.quote === asset),
        )
      )
        prices.delete(asset);
    }
    for (const asset of s.assets) {
      const p = prices.get(asset);
      if (!p) continue;
      result.push({
        exchange,
        asset,
        usdPrice: p.price,
        deviationBps: (p.price - 1) * 10_000,
        differenceUsd: s.quantity * (p.price - 1),
        status: pegStatus(p.price, s.thresholdBps),
        source: p.source,
        path: p.path,
      });
    }
  }
  return result;
}

export function selectMarkets(markets: Market[], s: Settings): Market[] {
  const all = s.assets.length === stablecoins.length;
  const requested = new Set<string>(s.assets);
  const anchors = new Set(["USD", "USDC", "USDT"]);
  const relevant = all
    ? markets
    : markets.filter(
        (m) =>
          requested.has(m.base) ||
          requested.has(m.quote) ||
          (anchors.has(m.base) && anchors.has(m.quote)),
      );
  // Keep USD and USDC/USDT bridge markets first so indirect prices can be calculated.
  const bridges = relevant.filter(
    (m) => anchors.has(m.base) && anchors.has(m.quote),
  );
  const others = relevant.filter((m) => !bridges.includes(m));
  const priority = all
    ? relevant
    : [
        ...bridges.filter(
          (m) => requested.has(m.base) || requested.has(m.quote),
        ),
        ...others.slice(0, 2),
        ...bridges.filter(
          (m) => !requested.has(m.base) && !requested.has(m.quote),
        ),
        ...others.slice(2),
      ];
  return priority.slice(0, s.maxMarkets);
}

async function pool<T, R>(
  items: T[],
  size: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]!);
      }
    }),
  );
  return out;
}

export async function listMarkets(s: Settings) {
  const markets: Market[] = [];
  const errors: Failure[] = [];
  const selected = new Set<string>(s.assets);
  await Promise.all(
    s.exchanges.map(async (exchange) => {
      try {
        const rows = await marketsFor(exchange, s.testnet);
        markets.push(
          ...rows.filter((m) => selected.has(m.base) || selected.has(m.quote)),
        );
      } catch (e) {
        errors.push({ exchange, symbol: null, error: errorText(e) });
      }
    }),
  );
  markets.sort(
    (a, b) => exchanges.indexOf(a.exchange) - exchanges.indexOf(b.exchange),
  );
  errors.sort(
    (a, b) => exchanges.indexOf(a.exchange) - exchanges.indexOf(b.exchange),
  );
  return { capturedAt: new Date().toISOString(), markets, errors };
}

export async function snapshot(s: Settings): Promise<Report> {
  const quotes: Quote[] = [];
  const errors: Failure[] = [];
  const listed = new Set<string>();
  const extra: Exchange[] =
    s.references && !s.testnet
      ? (["coinbase", "kraken"] as const).filter(
          (e) => !s.exchanges.includes(e),
        )
      : [];
  const selected = [...s.exchanges, ...extra];
  await Promise.all(
    selected.map(async (exchange) => {
      try {
        const markets = await marketsFor(exchange, s.testnet);
        for (const m of markets) {
          listed.add(exchange + ":" + m.base);
          listed.add(exchange + ":" + m.quote);
        }
        const chosen = extra.includes(exchange)
          ? markets.filter(
              (m) =>
                (m.quote === "USD" || m.base === "USD") &&
                [m.base, m.quote].some((a) => a === "USDC" || a === "USDT"),
            )
          : selectMarkets(markets, s);
        await pool(chosen, 2, async (m) => {
          try {
            quotes.push(
              analyseBook(m, await timed(fetchBook(m, s.testnet)), s),
            );
          } catch (e) {
            errors.push({ exchange, symbol: m.symbol, error: errorText(e) });
          }
        });
      } catch (e) {
        errors.push({ exchange, symbol: null, error: errorText(e) });
      }
    }),
  );
  quotes.sort(
    (a, b) =>
      exchanges.indexOf(a.exchange) - exchanges.indexOf(b.exchange) ||
      a.pair.localeCompare(b.pair),
  );
  errors.sort(
    (a, b) =>
      exchanges.indexOf(a.exchange) - exchanges.indexOf(b.exchange) ||
      (a.symbol ?? "").localeCompare(b.symbol ?? ""),
  );
  const valuations = calculateValuations(quotes, s.exchanges, s);
  const unavailable: Report["unavailable"] = [];
  for (const exchange of s.exchanges) {
    for (const asset of s.assets) {
      if (valuations.some((v) => v.exchange === exchange && v.asset === asset))
        continue;
      unavailable.push({
        exchange,
        asset,
        reason: errors.some((e) => e.exchange === exchange && e.symbol === null)
          ? "Market list request failed."
          : listed.has(exchange + ":" + asset)
            ? "No usable price path to USD within the selected markets."
            : "No active stablecoin Spot market found for this asset.",
      });
    }
  }
  const summaries = s.assets.map((asset) => {
    const values = valuations
      .filter((v) => v.asset === asset)
      .map((v) => v.usdPrice);
    const mid = median(values);
    return {
      asset,
      exchanges: values.length,
      medianUsd: mid,
      lowestUsd: values.length ? Math.min(...values) : null,
      highestUsd: values.length ? Math.max(...values) : null,
      deviationBps: mid === null ? null : (mid - 1) * 10_000,
      status:
        mid === null ? ("unknown" as const) : pegStatus(mid, s.thresholdBps),
    };
  });
  return {
    capturedAt: new Date().toISOString(),
    network: s.testnet ? "testnet" : "mainnet",
    exchanges: s.exchanges,
    assets: s.assets,
    thresholdBps: s.thresholdBps,
    quotes: quotes.filter((q) => s.exchanges.includes(q.exchange)),
    valuations,
    summaries,
    unavailable,
    errors,
    partial: errors.length > 0,
  };
}

export async function wallet(s: Settings, user: string) {
  if (!/^0x[0-9a-fA-F]{40}$/.test(user))
    throw new Error(
      "--wallet must be a public 0x address with 40 hexadecimal characters.",
    );
  const balances = await timed(
    hyperliquid(s.testnet).getSpotBalances({ user }),
  );
  const held = balances.balances.filter(
    (b: SpotBalance) =>
      isStablecoin(b.coin.toUpperCase()) && Number(b.total) !== 0,
  );
  const assets = stablecoins.filter((a) =>
    held.some((b) => b.coin.toUpperCase() === a),
  );
  const report = assets.length
    ? await snapshot({ ...s, exchanges: ["hyperliquid"], assets })
    : null;
  const rows = held.map((b) => {
    const asset = b.coin.toUpperCase();
    const amount = Number(b.total);
    const hold = Number(b.hold);
    if (!Number.isFinite(amount) || !Number.isFinite(hold))
      throw new Error(
        "Hyperliquid returned an invalid balance for " + asset + ".",
      );
    const price = report?.valuations.find((v) => v.asset === asset) ?? null;
    return {
      asset,
      token: b.token,
      amount,
      hold,
      usdPrice: price?.usdPrice ?? null,
      valueUsd: price ? amount * price.usdPrice : null,
      nominalUsd: amount,
      differenceUsd: price ? amount * (price.usdPrice - 1) : null,
      status: price?.status ?? "unknown",
      path: price?.path ?? [],
    };
  });
  return {
    capturedAt: new Date().toISOString(),
    network: s.testnet ? "testnet" : "mainnet",
    user,
    rows,
    pricedValueUsd: rows.reduce((n, r) => n + (r.valueUsd ?? 0), 0),
    unpricedAssets: rows.filter((r) => r.valueUsd === null).map((r) => r.asset),
    errors: report?.errors ?? [],
  };
}

export interface Alert {
  time: string;
  exchange: Exchange;
  asset: string;
  previous: PegStatus | null;
  current: PegStatus;
  usdPrice: number;
  deviationBps: number;
}
export function detectAlerts(
  report: Report,
  previous: Map<string, PegStatus>,
): Alert[] {
  const alerts: Alert[] = [];
  for (const v of report.valuations) {
    const key = v.exchange + ":" + v.asset;
    const before = previous.get(key);
    if (
      (before === undefined && v.status !== "within-range") ||
      (before !== undefined && before !== v.status)
    ) {
      alerts.push({
        time: report.capturedAt,
        exchange: v.exchange,
        asset: v.asset,
        previous: before ?? null,
        current: v.status,
        usdPrice: v.usdPrice,
        deviationBps: v.deviationBps,
      });
    }
    previous.set(key, v.status);
  }
  return alerts;
}

class InputError extends Error {}
function input(ok: boolean, message: string): asserts ok {
  if (!ok) throw new Error(message);
}
function split(value: string, name: string): string[] {
  const items = [
    ...new Set(
      value
        .split(",")
        .map((v) => v.trim())
        .filter(Boolean),
    ),
  ];
  input(items.length > 0, "--" + name + " must contain at least one value.");
  return items;
}
function number(
  value: string,
  name: string,
  min: number,
  max: number,
  integer = false,
): number {
  const n = Number(value);
  input(
    value.trim() !== "" &&
      Number.isFinite(n) &&
      n >= min &&
      n <= max &&
      (!integer || Number.isInteger(n)),
    "--" +
      name +
      " must be " +
      (integer ? "an integer" : "a number") +
      " from " +
      min +
      " to " +
      max +
      ".",
  );
  return n;
}

export function parseSettings(
  values: Record<string, string | boolean | undefined>,
): Settings {
  try {
    const get = (name: string, fallback: string) => {
      const v = values[name];
      return typeof v === "string" ? v : fallback;
    };
    const testnet = values.testnet === true || values.testnet === "true";
    if (typeof values.testnet === "string")
      input(
        ["true", "false"].includes(values.testnet),
        "--testnet must be true or false.",
      );
    const chosen = split(
      get("exchanges", testnet ? "hyperliquid" : "all"),
      "exchanges",
    );
    const ex: Exchange[] =
      chosen.length === 1 && chosen[0] === "all"
        ? [...exchanges]
        : chosen.map((v) => {
            const name = v.toLowerCase();
            input(isExchange(name), "Unknown exchange: " + v);
            return name;
          });
    input(
      !testnet || (ex.length === 1 && ex[0] === "hyperliquid"),
      "--testnet supports only Hyperliquid.",
    );
    const rawAssets = split(get("assets", "all"), "assets");
    let assets: Stablecoin[];
    if (rawAssets.length === 1 && rawAssets[0]?.toLowerCase() === "all")
      assets = [...stablecoins];
    else {
      const requested = rawAssets.map((v) => {
        const a = v.toUpperCase();
        input(
          isStablecoin(a),
          "Unknown stablecoin: " + v + ". Supported: " + stablecoins.join(", "),
        );
        return a;
      });
      assets = stablecoins.filter((a) => requested.includes(a));
    }
    if (typeof values.references === "string")
      input(
        ["true", "false"].includes(values.references),
        "--references must be true or false.",
      );
    const references =
      values.references === true || values.references === "true";
    input(
      !testnet || !references,
      "--references cannot be combined with --testnet.",
    );
    return {
      exchanges: ex,
      assets,
      testnet,
      references,
      thresholdBps: number(
        get("threshold-bps", "50"),
        "threshold-bps",
        0.01,
        10_000,
      ),
      maxSpreadBps: number(
        get("max-spread-bps", "100"),
        "max-spread-bps",
        0.01,
        20_000,
      ),
      maxMarkets: number(get("max-markets", "12"), "max-markets", 1, 100, true),
      quantity: number(
        get("quantity", "1000"),
        "quantity",
        0.000001,
        1_000_000_000,
      ),
    };
  } catch (e) {
    throw new InputError(errorText(e));
  }
}

type Scalar = string | number | boolean | null;
function csv(rows: Record<string, Scalar>[]): string {
  const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  if (!columns.length) return "";
  const cell = (v: Scalar | undefined) => {
    if (v === null || v === undefined) return "";
    let text = String(v);
    if (typeof v === "string" && /^[=+@\-\t\r]/.test(text)) text = "'" + text;
    return /[",\r\n]/.test(text)
      ? '"' + text.replaceAll('"', '""') + '"'
      : text;
  };
  return (
    [
      columns.join(","),
      ...rows.map((r) => columns.map((c) => cell(r[c])).join(",")),
    ].join("\n") + "\n"
  );
}
function valuationCsv(r: Report): string {
  return csv(
    r.valuations.map((v) => ({
      capturedAt: r.capturedAt,
      ...v,
      path: v.path.join(" > "),
    })),
  );
}
function output(r: Report, format: string): string {
  if (format === "csv") return valuationCsv(r);
  if (format === "table") {
    const rows = r.valuations.map((v) => ({
      exchange: v.exchange,
      asset: v.asset,
      usdPrice: Number(v.usdPrice.toFixed(6)),
      deviationBps: Number(v.deviationBps.toFixed(2)),
      status: v.status,
      source: v.source,
    }));
    console.table(rows);
    return "";
  }
  return JSON.stringify(r, null, 2) + "\n";
}

async function save(file: string, content: string) {
  await mkdir(dirname(resolve(file)), { recursive: true });
  await writeFile(file, content, { flag: "wx" });
}

const help = [
  "Usage: node stablecoin-api.mts <markets|snapshot|monitor|wallet|serve> [options]",
  "  --exchanges all | hyperliquid,coinbase",
  "  --assets all | USDC,USDT,DAI",
  "  --references                  Read additional USD prices from Coinbase and Kraken",
  "  --threshold-bps 50            Alert above or below the USD peg by more than this",
  "  --max-spread-bps 100          Ignore wider order books when calculating prices",
  "  --max-markets 12              Maximum order books per exchange",
  "  --quantity 1000               Quantity used for sale and value calculations",
  "  --format json|csv|table",
  "  --out FILE                    Save output; use .jsonl for monitor",
  "  --samples 10 --every 60       Monitor sample count and seconds between samples",
  "  --wallet 0x...                Hyperliquid public wallet address",
  "  --port 8797                   Local REST API port",
  "  --testnet                     Read Hyperliquid Testnet",
].join("\n");

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    strict: true,
    options: {
      exchanges: { type: "string" },
      assets: { type: "string" },
      references: { type: "boolean" },
      "threshold-bps": { type: "string" },
      "max-spread-bps": { type: "string" },
      "max-markets": { type: "string" },
      quantity: { type: "string" },
      format: { type: "string" },
      out: { type: "string" },
      samples: { type: "string" },
      every: { type: "string" },
      wallet: { type: "string" },
      port: { type: "string" },
      testnet: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log(help);
    return;
  }
  input(positionals.length <= 1, "Use one command. See --help.");
  const command = positionals[0] ?? "snapshot";
  input(
    ["markets", "snapshot", "monitor", "wallet", "serve"].includes(command),
    "Unknown command. See --help.",
  );
  const s = parseSettings(values);
  const format =
    values.format ?? (values.out?.endsWith(".csv") ? "csv" : "json");
  input(
    ["json", "csv", "table"].includes(format),
    "--format must be json, csv or table.",
  );
  if (values.out) {
    const expected =
      command === "monitor" ? ".jsonl" : format === "csv" ? ".csv" : ".json";
    input(
      format !== "table" && values.out.endsWith(expected),
      "--out must end in " + expected + ".",
    );
  }

  if (command === "serve") {
    input(!values.out, "serve does not write an output file.");
    const port = number(values.port ?? "8797", "port", 1, 65535, true);
    const cache = new Map<string, { at: number; work: Promise<Report> }>();
    let active = 0;
    const server = createServer(async (req, res) => {
      const send = (
        status: number,
        body: unknown,
        type = "application/json",
      ) => {
        res.writeHead(status, { "Content-Type": type + "; charset=utf-8" });
        res.end(
          req.method === "HEAD"
            ? undefined
            : typeof body === "string"
              ? body
              : JSON.stringify(body),
        );
      };
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.setHeader("Allow", "GET, HEAD");
        send(405, { error: "Use GET or HEAD." });
        return;
      }
      try {
        const url = new URL(req.url ?? "/", "http://127.0.0.1:" + port);
        if (url.pathname === "/health") {
          send(200, { status: "ok" });
          return;
        }
        if (!["/stablecoins", "/stablecoins/markets"].includes(url.pathname)) {
          send(404, { error: "Unknown endpoint." });
          return;
        }
        const allowed = new Set([
          "exchanges",
          "assets",
          "references",
          "threshold-bps",
          "max-spread-bps",
          "max-markets",
          "quantity",
          "format",
        ]);
        const q: Record<string, string | boolean | undefined> = { ...values };
        const seen = new Set<string>();
        for (const [k, v] of url.searchParams) {
          if (!allowed.has(k) || seen.has(k))
            throw new InputError("Unknown or repeated parameter: " + k);
          seen.add(k);
          q[k] = v;
        }
        const responseFormat =
          typeof q.format === "string" && q.format !== "table"
            ? q.format
            : "json";
        if (q.format !== undefined && q.format !== "json" && q.format !== "csv")
          throw new InputError("format must be json or csv.");
        const settings = parseSettings(q);
        if (url.pathname === "/stablecoins/markets") {
          const data = await listMarkets(settings);
          send(
            data.errors.length === settings.exchanges.length ? 502 : 200,
            responseFormat === "csv"
              ? csv(data.markets.map((m) => ({ ...m })))
              : data,
            responseFormat === "csv" ? "text/csv" : "application/json",
          );
          return;
        }
        const key = JSON.stringify(settings);
        for (const [k, entry] of cache) {
          if (Date.now() - entry.at > 15_000) cache.delete(k);
        }
        let entry = cache.get(key);
        if (!entry) {
          if (active >= 4 || cache.size >= 20) {
            send(503, {
              error: "Too many concurrent requests. Try again shortly.",
            });
            return;
          }
          active++;
          const work = snapshot(settings).finally(() => {
            active--;
          });
          entry = { at: Date.now(), work };
          cache.set(key, entry);
          void work.catch(() => cache.delete(key));
        }
        const report = await entry.work;
        send(
          report.quotes.length === 0 && report.errors.length ? 502 : 200,
          output(report, responseFormat),
          responseFormat === "csv" ? "text/csv" : "application/json",
        );
      } catch (e) {
        send(e instanceof InputError ? 400 : 500, { error: errorText(e) });
      }
    });
    server.listen(port, "127.0.0.1", () =>
      console.error("Stablecoin API listening on http://127.0.0.1:" + port),
    );
    return;
  }

  if (command === "monitor") {
    const samples = number(values.samples ?? "10", "samples", 1, 10_000, true);
    const every = number(values.every ?? "60", "every", 5, 86_400, true);
    const controller = new AbortController();
    const stop = () => controller.abort();
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    if (values.out) await save(values.out, "");
    const previous = new Map<string, PegStatus>();
    try {
      for (let i = 0; i < samples && !controller.signal.aborted; i++) {
        const report = await snapshot(s);
        const alerts = detectAlerts(report, previous);
        const record =
          JSON.stringify({
            capturedAt: report.capturedAt,
            network: report.network,
            valuations: report.valuations,
            alerts,
            errors: report.errors,
          }) + "\n";
        process.stdout.write(record);
        if (values.out) await appendFile(values.out, record);
        if (i + 1 < samples) {
          try {
            await sleep(every * 1000, undefined, { signal: controller.signal });
          } catch (e) {
            if (!controller.signal.aborted) throw e;
          }
        }
      }
    } finally {
      process.removeListener("SIGINT", stop);
      process.removeListener("SIGTERM", stop);
    }
    return;
  }

  let errors: Failure[] = [];
  let text = "";
  let noData = false;
  if (command === "markets") {
    const r = await listMarkets(s);
    errors = r.errors;
    noData = !r.markets.length;
    if (format === "table") console.table(r.markets);
    else
      text =
        format === "csv"
          ? csv(r.markets.map((m) => ({ ...m })))
          : JSON.stringify(r, null, 2) + "\n";
  } else if (command === "wallet") {
    const user = values.wallet ?? process.env.HYPERLIQUID_ACCOUNT_ADDRESS;
    input(Boolean(user), "Pass --wallet or set HYPERLIQUID_ACCOUNT_ADDRESS.");
    const r = await wallet(s, user!);
    errors = r.errors;
    if (format === "table")
      console.table(
        r.rows.map(({ path, ...row }) => ({ ...row, path: path.join(" > ") })),
      );
    else if (format === "csv")
      text = csv(r.rows.map((row) => ({ ...row, path: row.path.join(" > ") })));
    else text = JSON.stringify(r, null, 2) + "\n";
  } else {
    const r = await snapshot(s);
    errors = r.errors;
    noData = r.quotes.length === 0;
    text = output(r, format);
  }
  if (values.out) {
    await save(values.out, text);
    console.error("Saved " + values.out);
  } else if (format !== "table") process.stdout.write(text);
  if (format !== "json" || values.out) {
    for (const e of errors)
      console.error(
        e.exchange + (e.symbol ? " " + e.symbol : "") + ": " + e.error,
      );
  }
  if (
    noData ||
    (command === "wallet" && errors.length && !text && format !== "table")
  )
    process.exitCode = 1;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().catch((e: unknown) => {
    console.error(errorText(e));
    process.exitCode = 1;
  });
}
