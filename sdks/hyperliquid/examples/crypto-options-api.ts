import {
  RestClient as HyperliquidClient,
  type PerpMetaAndAssetContexts,
} from "@siebly/hyperliquid-api";
import { MainClient as BinanceClient } from "binance";
import { type GetTickersParamsV5 } from "bybit-api";
import { RestClientV2 as BitgetClient } from "bitget-api";
import { SpotClient as KucoinClient } from "kucoin-api";
import {
  CBAdvancedTradeClient as CoinbaseSpotClient,
  type GetAdvTradePublicProductsRequest,
} from "coinbase-api";
import { SpotClient as KrakenClient } from "@siebly/kraken-api";
import { SpotClient as HtxClient } from "@siebly/htx-api";

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
  RestClient as OkxClient,
  type Instrument as OkxInstrument,
  type Ticker as OkxTicker,
} from "okx-api";
import {
  RestClientV5 as BybitClient,
  type APIResponseV3,
  type OptionInstrumentInfoV5,
  type TickerOptionV5,
} from "bybit-api";
import {
  RestClient as GateClient,
  type OptionsContract as GateOption,
  type OptionsTicker as GateTicker,
} from "gateio-api";
import {
  CBAdvancedTradeGlobalClient as CoinbaseClient,
  type AdvTradeGlobalBookSummary,
  type AdvTradeGlobalInstrument,
} from "coinbase-api";

export const OPTION_EXCHANGES = ["okx", "bybit", "gateio", "coinbase"] as const;
export type OptionExchange = (typeof OPTION_EXCHANGES)[number];
export type OptionType = "call" | "put";

export interface CryptoOption {
  exchange: OptionExchange;
  instrument: string;
  underlying: string;
  expiry: string;
  expiryTime: number;
  type: OptionType;
  strike: number;
  priceCurrency: string;
  settlementCurrency: string;
  contractSize: number;
  conversionRate: number | null;
  underlyingPrice: number | null;
  bid: number | null;
  ask: number | null;
  mark: number | null;
  bidUsd: number | null;
  askUsd: number | null;
  markUsd: number | null;
  spreadPercent: number | null;
  impliedVolatilityPercent: number | null;
  delta: number | null;
  openInterest: number | null;
}

export interface ExchangeFailure {
  exchange: string;
  error: string;
}

export interface Snapshot {
  retrievedAt: string;
  underlying: string;
  exchanges: OptionExchange[];
  options: CryptoOption[];
  failures: ExchangeFailure[];
}

export function createClients() {
  return {
    okx: new OkxClient(),
    bybit: new BybitClient(),
    gateio: new GateClient(),
    coinbase: new CoinbaseClient(),
  };
}
export type Clients = ReturnType<typeof createClients>;

type Prices = Pick<
  CryptoOption,
  | "exchange"
  | "instrument"
  | "underlying"
  | "type"
  | "priceCurrency"
  | "settlementCurrency"
  | "delta"
> & {
  expiryTime: number;
  strike: unknown;
  contractSize: unknown;
  conversionRate: unknown;
  underlyingPrice: unknown;
  bid: unknown;
  ask: unknown;
  mark: unknown;
  impliedVolatilityPercent: unknown;
  openInterest: unknown;
};

function number(value: unknown): number | null {
  if (
    (typeof value !== "string" && typeof value !== "number") ||
    (typeof value === "string" && value.trim() === "")
  )
    return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function multiply(a: unknown, b: unknown): number | null {
  const x = number(a);
  const y = number(b);
  return x === null || y === null ? null : x * y;
}

function positiveOrNull(value: unknown): number | null {
  const n = number(value);
  return n !== null && n > 0 ? n : null;
}

function iv(value: unknown, factor = 100): number | null {
  const n = positiveOrNull(value);
  return n === null ? null : n * factor;
}

function clean(value: number | null): number | null {
  return value === null ? null : Number(value.toPrecision(12));
}

export function message(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "object" && error !== null) {
    const row = error as Record<string, unknown>;
    if (typeof row.msg === "string")
      return (row.code !== undefined ? String(row.code) + ": " : "") + row.msg;
    if (typeof row.message === "string") return row.message;
    try {
      return JSON.stringify(error) ?? "Unknown error";
    } catch {
      return "Unknown error";
    }
  }
  return String(error);
}

function normalise(p: Prices): CryptoOption {
  const strike = positiveOrNull(p.strike);
  const contractSize = positiveOrNull(p.contractSize);
  if (
    strike === null ||
    contractSize === null ||
    !Number.isFinite(p.expiryTime)
  )
    throw new Error("Invalid contract metadata for " + p.instrument);
  const conversionRate = positiveOrNull(p.conversionRate);
  const bid = positiveOrNull(p.bid);
  const ask = positiveOrNull(p.ask);
  const mark = number(p.mark);
  return {
    exchange: p.exchange,
    instrument: p.instrument,
    underlying: p.underlying,
    expiry: new Date(p.expiryTime).toISOString().slice(0, 10),
    expiryTime: p.expiryTime,
    type: p.type,
    strike,
    priceCurrency: p.priceCurrency,
    settlementCurrency: p.settlementCurrency,
    contractSize,
    conversionRate,
    underlyingPrice: clean(positiveOrNull(p.underlyingPrice)),
    bid,
    ask,
    mark,
    bidUsd: clean(multiply(bid, conversionRate)),
    askUsd: clean(multiply(ask, conversionRate)),
    markUsd: clean(multiply(mark, conversionRate)),
    spreadPercent:
      bid !== null && ask !== null
        ? clean(((ask - bid) / ((ask + bid) / 2)) * 100)
        : null,
    impliedVolatilityPercent: clean(number(p.impliedVolatilityPercent)),
    delta: p.delta,
    openInterest: clean(number(p.openInterest)),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function bybitResult<T>(response: APIResponseV3<T>): T {
  if (response.retCode !== 0)
    throw new Error("Bybit " + response.retCode + ": " + response.retMsg);
  return response.result;
}

function okxOption(
  i: OkxInstrument,
  underlying: string,
  t: OkxTicker | undefined,
  g: Record<string, unknown> | undefined,
  mark: unknown,
  openInterest: unknown,
): CryptoOption {
  const linear = i.ctType === "linear";
  return normalise({
    exchange: "okx",
    instrument: i.instId,
    underlying,
    expiryTime: Number(i.expTime),
    type: i.optType === "C" ? "call" : "put",
    strike: i.stk,
    priceCurrency: linear ? "USD" : underlying,
    settlementCurrency: i.settleCcy,
    contractSize: multiply(i.ctVal, i.ctMult || "1"),
    conversionRate: linear ? 1 : g?.fwdPx,
    underlyingPrice: g?.fwdPx,
    bid: t?.bidPx,
    ask: t?.askPx,
    mark,
    impliedVolatilityPercent: iv(g?.markVol),
    delta: number(g?.deltaBS),
    openInterest,
  });
}

async function loadOkx(
  client: OkxClient,
  underlying: string,
): Promise<CryptoOption[]> {
  const families: string[] = [];
  const data: unknown[] = await client.getUnderlying({ instType: "OPTION" });
  for (const entry of data)
    for (const value of Array.isArray(entry) ? entry : [entry])
      if (typeof value === "string" && value.split("-")[0] === underlying)
        families.push(value);
  if (!families.length) throw new Error("No OKX options for " + underlying);

  const chains: CryptoOption[] = [];
  for (const listed of families) {
    let instruments: OkxInstrument[];
    try {
      instruments = await client.getInstruments({
        instType: "OPTION",
        instFamily: listed,
      });
    } catch (error) {
      if (isRecord(error) && String(error.code) === "51000") {
        instruments = await client.getInstruments({
          instType: "OPTION",
          uly: listed,
        });
      } else throw error;
    }
    if (!instruments.length)
      instruments = await client.getInstruments({
        instType: "OPTION",
        uly: listed,
      });
    for (const family of new Set(instruments.map((i) => i.instFamily))) {
      const params = { instType: "OPTION" as const, instFamily: family };
      const [tickers, greeks, marks, oi] = await Promise.all([
        client.getTickers(params),
        client.getOptionMarketData({ instFamily: family }),
        client.getMarkPrice(params),
        client.getOpenInterest(params),
      ]);
      const tickerMap = new Map(tickers.map((t) => [t.instId, t]));
      const greekMap = new Map<string, Record<string, unknown>>();
      for (const g of greeks as unknown[])
        if (isRecord(g) && typeof g.instId === "string")
          greekMap.set(g.instId, g);
      const markMap = new Map(marks.map((m) => [m.instId, m.markPx]));
      const oiMap = new Map(oi.map((o) => [o.instId, o.oiCcy]));
      for (const i of instruments) {
        if (
          i.instFamily !== family ||
          i.state !== "live" ||
          (i.optType !== "C" && i.optType !== "P")
        )
          continue;
        chains.push(
          okxOption(
            i,
            underlying,
            tickerMap.get(i.instId),
            greekMap.get(i.instId),
            markMap.get(i.instId),
            oiMap.get(i.instId),
          ),
        );
      }
    }
  }
  return chains;
}

async function loadBybit(
  client: BybitClient,
  underlying: string,
): Promise<CryptoOption[]> {
  const instruments: OptionInstrumentInfoV5[] = [];
  const seen = new Set<string>();
  const fetchInstruments = async () => {
    let cursor: string | undefined;
    do {
      const page = bybitResult(
        await client.getInstrumentsInfo({
          category: "option",
          baseCoin: underlying,
          limit: 1000,
          ...(cursor ? { cursor } : {}),
        }),
      );
      instruments.push(...page.list);
      cursor = page.nextPageCursor || undefined;
      if (cursor) {
        if (seen.has(cursor))
          throw new Error("Bybit repeated a pagination cursor.");
        seen.add(cursor);
      }
    } while (cursor);
  };
  const [, tickers] = await Promise.all([
    fetchInstruments(),
    client
      .getTickers({ category: "option", baseCoin: underlying })
      .then(bybitResult),
  ]);
  if (!instruments.length)
    throw new Error("No Bybit options for " + underlying);
  const tickerMap = new Map<string, TickerOptionV5>(
    tickers.list.map((t) => [t.symbol, t]),
  );
  return instruments
    .filter((i) => i.status === "Trading" && i.baseCoin === underlying)
    .map((i) => {
      const t = tickerMap.get(i.symbol);
      const inverse = i.settleCoin === underlying;
      return normalise({
        exchange: "bybit",
        instrument: i.symbol,
        underlying,
        expiryTime: Number(i.deliveryTime),
        type: i.optionsType === "Call" ? "call" : "put",
        strike: (i.symbol.split("-")[2] ?? "").replace(/D/gi, "."),
        priceCurrency: i.quoteCoin,
        settlementCurrency: i.settleCoin,
        contractSize: 1,
        conversionRate: inverse ? t?.underlyingPrice : 1,
        underlyingPrice: t?.underlyingPrice,
        bid: t?.bid1Price,
        ask: t?.ask1Price,
        mark: t?.markPrice,
        impliedVolatilityPercent: iv(t?.markIv),
        delta: number(t?.delta),
        openInterest: t?.openInterest,
      });
    });
}

function gateOption(
  c: GateOption,
  t: GateTicker | undefined,
  underlying: string,
): CryptoOption {
  return normalise({
    exchange: "gateio",
    instrument: c.name,
    underlying,
    expiryTime: c.expiration_time * 1000,
    type: c.is_call ? "call" : "put",
    strike: c.strike_price,
    priceCurrency: "USDT",
    settlementCurrency: "USDT",
    contractSize: c.multiplier,
    conversionRate: 1,
    underlyingPrice: c.underlying_price,
    bid: t?.bid1_price,
    ask: t?.ask1_price,
    mark: t?.mark_price ?? c.mark_price,
    impliedVolatilityPercent: iv(t?.mark_iv),
    delta: number(t?.delta),
    openInterest: multiply(t?.position_size ?? c.position_size, c.multiplier),
  });
}

async function loadGate(
  client: GateClient,
  underlying: string,
): Promise<CryptoOption[]> {
  const name = underlying + "_USDT";
  const underlyings = await client.getOptionsUnderlyings();
  if (!underlyings.some((u) => u.name === name))
    throw new Error("No Gate.io options for " + underlying);
  const [contracts, tickers] = await Promise.all([
    client.getOptionsContracts({ underlying: name }),
    client.getOptionsTickers({ underlying: name }),
  ]);
  const tickerMap = new Map(tickers.map((t) => [t.name, t]));
  return contracts
    .filter((c) => c.expiration_time * 1000 > Date.now())
    .map((c) => gateOption(c, tickerMap.get(c.name), underlying));
}

function coinbaseOption(
  i: AdvTradeGlobalInstrument,
  s: AdvTradeGlobalBookSummary | undefined,
): CryptoOption {
  const inverse = i.quote_currency === i.base_currency;
  return normalise({
    exchange: "coinbase",
    instrument: i.instrument_name,
    underlying: i.base_currency,
    expiryTime: i.expiration_timestamp,
    type: i.option_type === "call" ? "call" : "put",
    strike: i.strike,
    priceCurrency: i.quote_currency,
    settlementCurrency: i.settlement_currency ?? i.quote_currency,
    contractSize: i.contract_size,
    conversionRate: inverse ? s?.underlying_price : 1,
    underlyingPrice: s?.underlying_price,
    bid: s?.bid_price,
    ask: s?.ask_price,
    mark: s?.mark_price,
    impliedVolatilityPercent: iv(s?.mark_iv, 1),
    delta: null,
    openInterest: s?.open_interest,
  });
}

async function loadCoinbase(
  client: CoinbaseClient,
  underlying: string,
): Promise<CryptoOption[]> {
  const currencies =
    underlying === "BTC" || underlying === "ETH"
      ? [underlying, "USDC"]
      : ["USDC"];
  const chains = await Promise.all(
    currencies.map(async (currency) => {
      const [instruments, summaries] = await Promise.all([
        client.getInstruments({ currency, kind: "option" }),
        client.getBookSummaryByCurrency({ currency, kind: "option" }),
      ]);
      const summaryMap = new Map(summaries.map((s) => [s.instrument_name, s]));
      return instruments
        .filter(
          (i) =>
            i.kind === "option" &&
            i.is_active &&
            i.base_currency === underlying &&
            (i.option_type === "call" || i.option_type === "put"),
        )
        .map((i) => coinbaseOption(i, summaryMap.get(i.instrument_name)));
    }),
  );
  const rows = [
    ...new Map(chains.flat().map((o) => [o.instrument, o])).values(),
  ];
  if (!rows.length) throw new Error("No Coinbase options for " + underlying);
  return rows;
}

export const UNDERLYING_EXCHANGES = [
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
export type Exchange = (typeof UNDERLYING_EXCHANGES)[number];

interface RawTicker {
  symbol: string;
  price: string | number | null | undefined;
}

function check(ok: boolean, error: unknown): void {
  if (!ok)
    throw new Error(typeof error === "string" ? error : JSON.stringify(error));
}

let krakenClient: KrakenClient | undefined;
function getKrakenClient(): KrakenClient {
  krakenClient ??= new KrakenClient();
  return krakenClient;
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
        });
      }
      break;
    }
    case "okx": {
      const tickers = await new OkxClient().getTickers({ instType: "SPOT" });
      for (const t of tickers) {
        add(t.instId, {
          price: t.last,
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
        });
      }
      break;
    }
    case "gateio": {
      const tickers = await new GateClient().getSpotTicker();
      for (const t of tickers) {
        add(t.currency_pair, {
          price: t.last,
        });
      }
      break;
    }
    case "coinbase": {
      const params: GetAdvTradePublicProductsRequest = {
        product_type: "SPOT",
        product_ids: [...wanted.keys()],
      };
      const res = await new CoinbaseSpotClient().getPublicProducts(params);
      for (const t of res.products) {
        if (t.quote_currency_id !== "USD") continue;
        add(t.product_id, {
          price: t.price,
        });
      }
      break;
    }
    case "kraken": {
      const [pairs, res] = await Promise.all([
        getKrakenClient()
          .getAssetPairs()
          .then((response) => {
            check(!response.error?.length, response.error);
            return response.result;
          }),
        getKrakenClient().getTicker(),
      ]);
      check(!res.error?.length, res.error);
      for (const [key, t] of Object.entries(res.result)) {
        const pair = pairs[key];
        if (!pair?.wsname || !wanted.has(pair.wsname)) continue;
        const asset = wanted.get(pair.wsname);
        if (asset === undefined) continue;
        result.set(asset, {
          symbol: key,
          price: t.c[0],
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
          });
        }),
      );
      break;
    }
  }
  return result;
}

export interface UnderlyingPrice {
  exchange: Exchange;
  instrument: string | null;
  market: "spot" | "perpetual";
  quote: "USD" | "USDC" | "USDT";
  price: number | null;
  premiumPercent: number | null;
  error?: string;
}

export async function underlyingPrices(
  underlying: string,
  premiumUsd: number | null = null,
): Promise<UnderlyingPrice[]> {
  const asset = assetName(underlying);
  return Promise.all(
    UNDERLYING_EXCHANGES.map(async (exchange): Promise<UnderlyingPrice> => {
      const base = {
        exchange,
        market:
          exchange === "hyperliquid"
            ? ("perpetual" as const)
            : ("spot" as const),
        quote:
          exchange === "hyperliquid"
            ? ("USDC" as const)
            : exchange === "coinbase" || exchange === "kraken"
              ? ("USD" as const)
              : ("USDT" as const),
      };
      try {
        const t = (await requestTickers(exchange, [asset])).get(asset);
        const price = positiveOrNull(t?.price);
        return {
          ...base,
          instrument: t?.symbol ?? null,
          price,
          premiumPercent:
            price !== null && premiumUsd !== null
              ? clean((premiumUsd / price) * 100)
              : null,
        };
      } catch (error) {
        return {
          ...base,
          instrument: null,
          price: null,
          premiumPercent: null,
          error: message(error),
        };
      }
    }),
  );
}

export function assetName(value: string): string {
  const asset = value.trim().toUpperCase();
  if (!/^[A-Z0-9]{1,20}$/.test(asset))
    throw new Error("Underlying must be a ticker such as BTC, ETH or HYPE.");
  return asset;
}

export function isOptionExchange(value: string): value is OptionExchange {
  return (OPTION_EXCHANGES as readonly string[]).includes(value);
}

export function parseExchanges(
  value = OPTION_EXCHANGES.join(","),
): OptionExchange[] {
  const result = value.split(",").map((s) => {
    const name = s.trim().toLowerCase();
    if (!isOptionExchange(name))
      throw new Error(
        "Exchange must be one of: " + OPTION_EXCHANGES.join(", "),
      );
    return name;
  });
  return [...new Set(result)];
}

export async function loadOptions(
  clients: Clients,
  underlying = "BTC",
  exchanges: OptionExchange[] = [...OPTION_EXCHANGES],
): Promise<Snapshot> {
  const asset = assetName(underlying);
  const results = await Promise.allSettled(
    exchanges.map((exchange) => {
      switch (exchange) {
        case "okx":
          return loadOkx(clients.okx, asset);
        case "bybit":
          return loadBybit(clients.bybit, asset);
        case "gateio":
          return loadGate(clients.gateio, asset);
        case "coinbase":
          return loadCoinbase(clients.coinbase, asset);
      }
    }),
  );
  const now = Date.now();
  const snapshot: Snapshot = {
    retrievedAt: new Date().toISOString(),
    underlying: asset,
    exchanges,
    options: [],
    failures: [],
  };
  results.forEach((r, index) => {
    if (r.status === "fulfilled")
      snapshot.options.push(...r.value.filter((o) => o.expiryTime > now));
    else
      snapshot.failures.push({
        exchange: exchanges[index]!,
        error: message(r.reason),
      });
  });
  snapshot.options.sort(
    (a, b) =>
      a.expiryTime - b.expiryTime ||
      a.strike - b.strike ||
      a.type.localeCompare(b.type) ||
      a.exchange.localeCompare(b.exchange) ||
      a.instrument.localeCompare(b.instrument),
  );
  return snapshot;
}

export interface Filters {
  expiry?: string;
  type?: OptionType;
  strike?: number;
  strikes?: number;
  limit?: number;
}

function sum(values: Array<number | null>): number {
  return clean(values.reduce<number>((total, v) => total + (v ?? 0), 0)) ?? 0;
}

function average(values: Array<number | null>): number | null {
  const present = values.filter((v): v is number => v !== null);
  return present.length ? clean(sum(present) / present.length) : null;
}

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const m = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[m]! : (sorted[m - 1]! + sorted[m]!) / 2;
}

function referencePrice(options: CryptoOption[]): number | null {
  return median(
    options.flatMap((o) =>
      o.underlyingPrice === null ? [] : [o.underlyingPrice],
    ),
  );
}

function nearestStrike(
  options: CryptoOption[],
  price: number | null,
): number | null {
  const strikes = [...new Set(options.map((o) => o.strike))];
  if (!strikes.length) return null;
  if (price === null) return strikes.sort((a, b) => a - b)[0]!;
  return strikes.sort(
    (a, b) => Math.abs(a - price) - Math.abs(b - price) || a - b,
  )[0]!;
}

export function listExpiries(options: CryptoOption[]) {
  const dates = [...new Set(options.map((o) => o.expiry))].sort();
  return dates.map((expiry) => {
    const rows = options.filter((o) => o.expiry === expiry);
    return {
      expiry,
      exchanges: [...new Set(rows.map((o) => o.exchange))].sort().join(","),
      exchangeCount: new Set(rows.map((o) => o.exchange)).size,
      contracts: rows.length,
    };
  });
}

export function resolveExpiry(
  options: CryptoOption[],
  requested = "nearest",
  common = false,
): string {
  const list = listExpiries(options);
  if (requested === "all") return requested;
  if (requested !== "nearest") {
    if (!list.some((e) => e.expiry === requested))
      throw new Error(
        "Unknown expiry " +
          requested +
          ". Available UTC dates: " +
          list.map((e) => e.expiry).join(", "),
      );
    return requested;
  }
  const found =
    (common ? list.find((e) => e.exchangeCount >= 2) : undefined) ?? list[0];
  if (!found) throw new Error("No unexpired options were returned.");
  return found.expiry;
}

export function filterOptions(
  options: CryptoOption[],
  filters: Filters = {},
): CryptoOption[] {
  const expiry = resolveExpiry(options, filters.expiry);
  let rows = options.filter(
    (o) =>
      (expiry === "all" || o.expiry === expiry) &&
      (!filters.type || o.type === filters.type) &&
      (filters.strike === undefined || o.strike === filters.strike),
  );
  if (filters.strikes !== undefined && filters.strike === undefined) {
    const selected = new Set<CryptoOption>();
    const groups = new Map<string, CryptoOption[]>();
    for (const o of rows) {
      const key = [o.exchange, o.expiryTime, o.settlementCurrency].join("|");
      const group = groups.get(key);
      if (group) group.push(o);
      else groups.set(key, [o]);
    }
    for (const group of groups.values()) {
      const price = referencePrice(group);
      const strikes = [...new Set(group.map((o) => o.strike))].sort(
        (a, b) =>
          (price === null
            ? a - b
            : Math.abs(a - price) - Math.abs(b - price)) || a - b,
      );
      const keep = new Set(strikes.slice(0, filters.strikes));
      for (const o of group) if (keep.has(o.strike)) selected.add(o);
    }
    rows = rows.filter((o) => selected.has(o));
  }
  return filters.limit === undefined ? rows : rows.slice(0, filters.limit);
}

function contractKey(o: CryptoOption): string {
  return [o.underlying, o.expiryTime, o.strike, o.type].join("|");
}

function identity(o: CryptoOption): string {
  return o.exchange + "|" + o.instrument;
}

export function compareOptions(options: CryptoOption[], filters: Filters = {}) {
  const expiry = resolveExpiry(options, filters.expiry, true);
  const rows = options.filter(
    (o) =>
      (expiry === "all" || o.expiry === expiry) &&
      (!filters.type || o.type === filters.type) &&
      (filters.strike === undefined || o.strike === filters.strike),
  );
  const groups = new Map<string, CryptoOption[]>();
  for (const o of rows) {
    const key = contractKey(o);
    const group = groups.get(key);
    if (group) group.push(o);
    else groups.set(key, [o]);
  }
  const matched = [...groups.values()]
    .filter((g) => new Set(g.map((o) => o.exchange)).size >= 2)
    .map((g) => {
      const first = g[0]!;
      const asks = g
        .filter((o) => o.askUsd !== null)
        .sort((a, b) => a.askUsd! - b.askUsd!);
      const bids = g
        .filter((o) => o.bidUsd !== null)
        .sort((a, b) => b.bidUsd! - a.bidUsd!);
      const marks = g.flatMap((o) => (o.markUsd === null ? [] : [o.markUsd]));
      const vols = g.flatMap((o) =>
        o.impliedVolatilityPercent === null ? [] : [o.impliedVolatilityPercent],
      );
      const reference = referencePrice(g);
      return {
        underlying: first.underlying,
        expiry: new Date(first.expiryTime).toISOString(),
        strike: first.strike,
        type: first.type,
        distance:
          reference === null
            ? first.strike
            : Math.abs(first.strike - reference),
        lowestAskExchange: asks[0]?.exchange ?? null,
        lowestAskInstrument: asks[0]?.instrument ?? null,
        lowestAskUsd: asks[0]?.askUsd ?? null,
        highestBidExchange: bids[0]?.exchange ?? null,
        highestBidUsd: bids[0]?.bidUsd ?? null,
        markRangeUsd: clean(
          marks.length ? Math.max(...marks) - Math.min(...marks) : null,
        ),
        impliedVolatilityRange: clean(
          vols.length ? Math.max(...vols) - Math.min(...vols) : null,
        ),
        quotes: g.map((o) => ({
          exchange: o.exchange,
          instrument: o.instrument,
          settlementCurrency: o.settlementCurrency,
          contractSize: o.contractSize,
          bidUsd: o.bidUsd,
          askUsd: o.askUsd,
          markUsd: o.markUsd,
          impliedVolatilityPercent: o.impliedVolatilityPercent,
        })),
      };
    })
    .sort(
      (a, b) =>
        a.expiry.localeCompare(b.expiry) ||
        a.distance - b.distance ||
        a.type.localeCompare(b.type),
    );
  const limit = filters.limit ?? 10;
  return matched.slice(0, limit).map(({ distance: _distance, ...row }) => row);
}

function minimumPayout(options: CryptoOption[]): number | null {
  const strikes = [...new Set(options.map((o) => o.strike))].sort(
    (a, b) => a - b,
  );
  let best: number | null = null;
  let minimum = Infinity;
  if (sum(options.map((o) => o.openInterest)) === 0) return null;
  for (const price of strikes) {
    let payout = 0;
    for (const o of options)
      payout += (o.openInterest ?? 0) * intrinsicValue(o.type, o.strike, price);
    if (payout < minimum) {
      minimum = payout;
      best = price;
    }
  }
  return best;
}

export function summariseExpiries(options: CryptoOption[]) {
  const groups = new Map<string, CryptoOption[]>();
  for (const o of options) {
    const key = [
      o.exchange,
      o.expiryTime,
      o.settlementCurrency,
      o.priceCurrency,
    ].join("|");
    const group = groups.get(key);
    if (group) group.push(o);
    else groups.set(key, [o]);
  }
  return [...groups.values()].map((g) => {
    const first = g[0]!;
    const calls = g.filter((o) => o.type === "call");
    const puts = g.filter((o) => o.type === "put");
    const price = referencePrice(g);
    const strike = nearestStrike(
      g.filter((o) => o.impliedVolatilityPercent !== null),
      price,
    );
    const atm = g.filter((o) => o.strike === strike);
    const call = calls.find((o) => o.strike === strike);
    const put = puts.find((o) => o.strike === strike);
    const callOi = sum(calls.map((o) => o.openInterest));
    const putOi = sum(puts.map((o) => o.openInterest));
    return {
      exchange: first.exchange,
      underlying: first.underlying,
      expiry: first.expiry,
      settlementCurrency: first.settlementCurrency,
      contracts: g.length,
      underlyingPrice: price,
      atmStrike: strike,
      atmImpliedVolatilityPercent: average(
        atm.map((o) => o.impliedVolatilityPercent),
      ),
      atmStraddleUsd:
        call?.markUsd != null && put?.markUsd != null
          ? clean(call.markUsd + put.markUsd)
          : null,
      callOpenInterest: callOi,
      putOpenInterest: putOi,
      putCallRatio: callOi > 0 ? clean(putOi / callOi) : null,
      minimumPayoutStrike: minimumPayout(g),
    };
  });
}

export interface BookLevel {
  price: number;
  priceUsd: number | null;
  underlyingUnits: number;
}

export function estimateBook(levels: BookLevel[], units: number) {
  let remaining = units;
  let filled = 0;
  let cost = 0;
  for (const level of levels) {
    if (remaining <= 1e-12) break;
    if (level.priceUsd === null)
      throw new Error("Cannot convert the order book prices to dollars.");
    const amount = Math.min(remaining, level.underlyingUnits);
    cost += amount * level.priceUsd;
    filled += amount;
    remaining -= amount;
  }
  const complete = remaining <= Math.max(1e-12, units * 1e-10);
  return {
    requestedUnits: units,
    availableUnits: clean(filled),
    complete,
    filledValueUsd: clean(cost),
    averagePriceUsd: filled > 0 ? clean(cost / filled) : null,
  };
}

export async function readBook(
  clients: Clients,
  option: CryptoOption,
  units: number,
  side: "buy" | "sell" = "buy",
) {
  let rawBids: Array<readonly [unknown, unknown]>;
  let rawAsks: Array<readonly [unknown, unknown]>;
  let deltaValue = option.delta;
  let factor = option.contractSize;
  let conversion = option.conversionRate;

  switch (option.exchange) {
    case "okx": {
      const [book] = await clients.okx.getOrderBook({
        instId: option.instrument,
        sz: "20",
      });
      if (!book) throw new Error("OKX returned no order book.");
      rawBids = book.bids.map((l) => [l[0], l[1]] as const);
      rawAsks = book.asks.map((l) => [l[0], l[1]] as const);
      break;
    }
    case "bybit": {
      const book = bybitResult(
        await clients.bybit.getOrderbook({
          category: "option",
          symbol: option.instrument,
          limit: 25,
        }),
      );
      rawBids = book.b.map((l) => [l[0], l[1]] as const);
      rawAsks = book.a.map((l) => [l[0], l[1]] as const);
      break;
    }
    case "gateio": {
      const book = await clients.gateio.getOptionsOrderBook({
        contract: option.instrument,
        limit: 20,
      });
      rawBids = book.bids.map((l) => [l.p, l.s] as const);
      rawAsks = book.asks.map((l) => [l.p, l.s] as const);
      break;
    }
    case "coinbase": {
      const book = await clients.coinbase.getOrderBook({
        instrument_name: option.instrument,
        depth: 20,
      });
      // Coinbase Global reports option order book amounts in the base currency.
      factor = 1;
      rawBids = (book.bids ?? []).map((l) => [l[0], l[1]] as const);
      rawAsks = (book.asks ?? []).map((l) => [l[0], l[1]] as const);
      deltaValue = number(book.greeks?.delta);
      if (option.priceCurrency === option.underlying)
        conversion = positiveOrNull(book.underlying_price) ?? conversion;
      break;
    }
  }
  const level = (l: readonly [unknown, unknown]): BookLevel[] => {
    const price = positiveOrNull(l[0]);
    const size = positiveOrNull(l[1]);
    if (price === null || size === null) return [];
    return [
      {
        price,
        priceUsd: clean(multiply(price, conversion)),
        underlyingUnits: clean(size * factor)!,
      },
    ];
  };
  const bids = rawBids.flatMap(level).sort((a, b) => b.price - a.price);
  const asks = rawAsks.flatMap(level).sort((a, b) => a.price - b.price);
  return {
    exchange: option.exchange,
    instrument: option.instrument,
    priceCurrency: option.priceCurrency,
    contractSize: option.contractSize,
    delta: deltaValue,
    bids,
    asks,
    side,
    estimate: estimateBook(side === "buy" ? asks : bids, units),
  };
}

export function findOption(
  options: CryptoOption[],
  exchange: OptionExchange,
  instrument?: string,
  filters: Filters = {},
): CryptoOption {
  const rows = options.filter((o) => o.exchange === exchange);
  if (instrument) {
    const found = rows.find((o) => o.instrument === instrument);
    if (!found)
      throw new Error(
        "Instrument " + instrument + " was not found on " + exchange + ".",
      );
    return found;
  }
  const expiry = resolveExpiry(rows, filters.expiry);
  const selected = rows.filter(
    (o) => o.expiry === expiry && o.type === (filters.type ?? "call"),
  );
  const strike =
    filters.strike ?? nearestStrike(selected, referencePrice(selected));
  const found = selected.find((o) => o.strike === strike);
  if (!found) throw new Error("No matching option on " + exchange + ".");
  return found;
}

export function intrinsicValue(
  type: OptionType,
  strike: number,
  settlementPrice: number,
): number {
  return type === "call"
    ? Math.max(settlementPrice - strike, 0)
    : Math.max(strike - settlementPrice, 0);
}

export function expiryPayoff(
  option: CryptoOption,
  units: number,
  scenarios?: number[],
) {
  const premium = option.askUsd;
  if (premium === null)
    throw new Error("No ask price for " + option.instrument + ".");
  const reference = option.underlyingPrice ?? option.strike;
  const prices =
    scenarios ??
    [0.8, 0.9, 1, 1.1, 1.2].map((factor) => clean(reference * factor)!);
  return {
    exchange: option.exchange,
    instrument: option.instrument,
    type: option.type,
    strike: option.strike,
    units,
    premiumPerUnitUsd: premium,
    totalPremiumUsd: clean(premium * units),
    breakEvenPrice: clean(
      option.type === "call"
        ? option.strike + premium
        : Math.max(0, option.strike - premium),
    ),
    scenarios: prices.map((settlementPrice) => {
      const value = intrinsicValue(option.type, option.strike, settlementPrice);
      return {
        settlementPrice,
        expiryValueUsd: clean(value * units),
        valueLessPremiumUsd: clean((value - premium) * units),
      };
    }),
  };
}

export function compareSnapshots(
  before: Snapshot,
  after: Snapshot,
  filters: Filters = {},
) {
  if (before.underlying !== after.underlying)
    throw new Error("The snapshot contains a different underlying asset.");
  const previous = new Map(before.options.map((o) => [identity(o), o]));
  const current = new Map(after.options.map((o) => [identity(o), o]));
  const common = before.exchanges.filter(
    (e) =>
      after.exchanges.includes(e) &&
      !before.failures.some((f) => f.exchange === e) &&
      !after.failures.some((f) => f.exchange === e),
  );
  const allowed = new Set(common);
  const changes: Array<{
    exchange: OptionExchange;
    instrument: string;
    status: "changed" | "added" | "removed";
    markUsdBefore: number | null;
    markUsdAfter: number | null;
    markChangeUsd: number | null;
    impliedVolatilityChange: number | null;
    openInterestChange: number | null;
  }> = [];
  const difference = (
    a: number | null | undefined,
    b: number | null | undefined,
  ) => (a == null || b == null ? null : clean(b - a));
  for (const key of new Set([...previous.keys(), ...current.keys()])) {
    const a = previous.get(key);
    const b = current.get(key);
    const o = (b ?? a)!;
    if (!allowed.has(o.exchange)) continue;
    if (
      filters.expiry &&
      filters.expiry !== "all" &&
      o.expiry !== filters.expiry
    )
      continue;
    if (filters.type && o.type !== filters.type) continue;
    if (filters.strike !== undefined && o.strike !== filters.strike) continue;
    if (
      a &&
      b &&
      a.markUsd === b.markUsd &&
      a.impliedVolatilityPercent === b.impliedVolatilityPercent &&
      a.openInterest === b.openInterest
    )
      continue;
    changes.push({
      exchange: o.exchange,
      instrument: o.instrument,
      status: !a ? "added" : !b ? "removed" : "changed",
      markUsdBefore: a?.markUsd ?? null,
      markUsdAfter: b?.markUsd ?? null,
      markChangeUsd: difference(a?.markUsd, b?.markUsd),
      impliedVolatilityChange: difference(
        a?.impliedVolatilityPercent,
        b?.impliedVolatilityPercent,
      ),
      openInterestChange: difference(a?.openInterest, b?.openInterest),
    });
  }
  changes.sort(
    (a, b) =>
      Math.abs(b.markChangeUsd ?? 0) - Math.abs(a.markChangeUsd ?? 0) ||
      a.instrument.localeCompare(b.instrument),
  );
  return {
    before: before.retrievedAt,
    after: after.retrievedAt,
    exchanges: common,
    totalChanges: changes.length,
    changes: changes.slice(0, filters.limit ?? 20),
  };
}

export async function readSnapshot(file: string): Promise<Snapshot> {
  const data: unknown = JSON.parse(await readFile(file, "utf8"));
  if (
    !isRecord(data) ||
    typeof data.retrievedAt !== "string" ||
    typeof data.underlying !== "string" ||
    !Array.isArray(data.exchanges) ||
    !data.exchanges.every(
      (e) => typeof e === "string" && isOptionExchange(e),
    ) ||
    !Array.isArray(data.failures) ||
    !data.failures.every(
      (f) =>
        isRecord(f) &&
        typeof f.exchange === "string" &&
        typeof f.error === "string",
    ) ||
    !Array.isArray(data.options) ||
    !data.options.every(
      (o) =>
        isRecord(o) &&
        typeof o.exchange === "string" &&
        isOptionExchange(o.exchange) &&
        typeof o.instrument === "string" &&
        typeof o.underlying === "string" &&
        typeof o.expiry === "string" &&
        typeof o.expiryTime === "number" &&
        (o.type === "call" || o.type === "put") &&
        typeof o.strike === "number" &&
        ["markUsd", "impliedVolatilityPercent", "openInterest"].every(
          (key) => o[key] === null || typeof o[key] === "number",
        ),
    )
  )
    throw new Error("Invalid options snapshot: " + file);
  return data as unknown as Snapshot;
}

export async function saveSnapshot(file: string, snapshot: Snapshot) {
  await mkdir(dirname(resolve(file)), { recursive: true });
  await writeFile(file, JSON.stringify(snapshot, null, 2) + "\n", {
    flag: "wx",
  });
}

export function toCsv(rows: CryptoOption[]): string {
  const keys: Array<keyof CryptoOption> = [
    "exchange",
    "instrument",
    "underlying",
    "expiry",
    "expiryTime",
    "type",
    "strike",
    "priceCurrency",
    "settlementCurrency",
    "contractSize",
    "conversionRate",
    "underlyingPrice",
    "bid",
    "ask",
    "mark",
    "bidUsd",
    "askUsd",
    "markUsd",
    "spreadPercent",
    "impliedVolatilityPercent",
    "delta",
    "openInterest",
  ];
  const cell = (value: string | number | null): string => {
    if (value === null) return "";
    if (typeof value === "number") return String(value);
    const safe = /^[=+@-]/.test(value) ? "'" + value : value;
    return /[",\r\n]/.test(safe)
      ? '"' + safe.replaceAll('"', '""') + '"'
      : safe;
  };
  return (
    [
      keys.join(","),
      ...rows.map((row) => keys.map((key) => cell(row[key])).join(",")),
    ].join("\n") + "\n"
  );
}

export async function listMarkets(clients: Clients) {
  const failures: ExchangeFailure[] = [];
  const markets: Array<{
    exchange: OptionExchange;
    underlying: string;
    market: string;
  }> = [];
  const loaders: Record<
    OptionExchange,
    () => Promise<Array<{ underlying: string; market: string }>>
  > = {
    okx: async () => {
      const data: unknown[] = await clients.okx.getUnderlying({
        instType: "OPTION",
      });
      return data.flatMap((entry) =>
        (Array.isArray(entry) ? entry : [entry])
          .filter((v): v is string => typeof v === "string")
          .map((market) => ({ underlying: market.split("-")[0]!, market })),
      );
    },
    bybit: async () =>
      bybitResult(await clients.bybit.getOptionBaseCoins()).list.map(
        (entry) => ({ underlying: entry.baseCoin, market: entry.baseCoin }),
      ),
    gateio: async () =>
      (await clients.gateio.getOptionsUnderlyings()).map((entry) => ({
        underlying: entry.name.split("_")[0]!,
        market: entry.name,
      })),
    coinbase: async () => {
      const rows = await Promise.all(
        ["BTC", "ETH", "USDC"].map((currency) =>
          clients.coinbase.getInstruments({ currency, kind: "option" }),
        ),
      );
      const unique = new Map<string, { underlying: string; market: string }>();
      for (const i of rows.flat()) {
        if (!i.is_active) continue;
        const market = i.base_currency + "/" + i.quote_currency;
        unique.set(market, { underlying: i.base_currency, market });
      }
      return [...unique.values()];
    },
  };
  await Promise.all(
    OPTION_EXCHANGES.map(async (exchange) => {
      try {
        for (const row of await loaders[exchange]())
          markets.push({ exchange, ...row });
      } catch (error) {
        failures.push({ exchange, error: message(error) });
      }
    }),
  );
  markets.sort(
    (a, b) =>
      a.underlying.localeCompare(b.underlying) ||
      a.exchange.localeCompare(b.exchange),
  );
  return { markets, failures };
}

class InputError extends Error {}

function numericOption(
  value: string | undefined,
  name: string,
  fallback: number,
  min?: number,
  max?: number,
  integer?: boolean,
): number;
function numericOption(
  value: string | undefined,
  name: string,
  fallback: undefined,
  min?: number,
  max?: number,
  integer?: boolean,
): number | undefined;
function numericOption(
  value: string | undefined,
  name: string,
  fallback: number | undefined,
  min = 0,
  max = Number.MAX_VALUE,
  integer = false,
): number | undefined {
  if (value === undefined) return fallback;
  const n = number(value);
  if (
    n === null ||
    n < min ||
    n > max ||
    (integer && !Number.isSafeInteger(n))
  ) {
    if (min === Number.MIN_VALUE)
      throw new InputError(name + " must be a positive number.");
    throw new InputError(
      name +
        " must be " +
        (integer ? "an integer" : "a number") +
        " from " +
        min +
        (max === Number.MAX_VALUE ? " upwards" : " to " + max) +
        ".",
    );
  }
  return n;
}

interface Query {
  underlying?: string;
  exchanges?: string;
  exchange?: string;
  instrument?: string;
  expiry?: string;
  type?: string;
  strike?: string;
  strikes?: string;
  limit?: string;
  units?: string;
  side?: string;
  prices?: string;
}

function parseType(value: string | undefined): OptionType | undefined {
  if (value === undefined || value === "all") return undefined;
  if (value === "call" || value === "put") return value;
  throw new InputError("Type must be call, put or all.");
}

function parseQuery(q: Query) {
  const underlying = assetName(q.underlying ?? "BTC");
  const exchanges = parseExchanges(
    q.exchange ?? q.exchanges ?? OPTION_EXCHANGES.join(","),
  );
  if (
    q.expiry !== undefined &&
    q.expiry !== "nearest" &&
    q.expiry !== "all" &&
    !/^\d{4}-\d{2}-\d{2}$/.test(q.expiry)
  )
    throw new InputError(
      "Expiry must be nearest, all or a UTC date such as YYYY-MM-DD.",
    );
  const filters: Filters = {
    type: parseType(q.type),
    strike: numericOption(q.strike, "strike", undefined, Number.MIN_VALUE),
    strikes: numericOption(q.strikes, "strikes", undefined, 1, 100, true),
    limit: numericOption(q.limit, "limit", undefined, 1, 10000, true),
  };
  if (q.expiry !== undefined) filters.expiry = q.expiry;
  return { underlying, exchanges, filters };
}

function exchangeName(value: string | undefined): OptionExchange {
  const exchange = (value ?? "okx").toLowerCase();
  if (!isOptionExchange(exchange))
    throw new InputError(
      "Exchange must be one of: " + OPTION_EXCHANGES.join(", "),
    );
  return exchange;
}

function sideName(value = "buy"): "buy" | "sell" {
  if (value !== "buy" && value !== "sell")
    throw new InputError("Side must be buy or sell.");
  return value;
}

async function optionAndUnderlying(data: Snapshot, filters: Filters) {
  let premium: number | null = null;
  if (data.options.length) {
    const expiry = resolveExpiry(data.options, filters.expiry, true);
    const rows = data.options.filter(
      (o) =>
        (expiry === "all" || o.expiry === expiry) &&
        o.type === (filters.type ?? "call"),
    );
    const strike = filters.strike ?? nearestStrike(rows, referencePrice(rows));
    premium = average(
      rows.filter((o) => o.strike === strike).map((o) => o.markUsd),
    );
  }
  const prices = await underlyingPrices(data.underlying, premium);
  const failures = [
    ...data.failures,
    ...prices.flatMap((p) =>
      p.error ? [{ exchange: p.exchange, error: p.error }] : [],
    ),
  ];
  return {
    underlying: data.underlying,
    averageOptionMarkUsd: premium,
    type: filters.type ?? "call",
    prices,
    failures,
  };
}

async function execute(
  command: string,
  q: Query,
  clients: Clients,
  snapshot: (
    underlying: string,
    exchanges: OptionExchange[],
  ) => Promise<Snapshot>,
): Promise<unknown> {
  const { underlying, exchanges, filters } = parseQuery(q);
  if (command === "markets") return listMarkets(clients);
  if (command === "underlying")
    return optionAndUnderlying(await snapshot(underlying, exchanges), filters);

  if (command === "book" || command === "payoff") {
    const exchange = exchangeName(q.exchange);
    const data = await snapshot(underlying, [exchange]);
    if (!data.options.length)
      throw new Error(data.failures[0]?.error ?? "No options returned.");
    const option = findOption(data.options, exchange, q.instrument, filters);
    const units = numericOption(q.units, "units", 1, Number.MIN_VALUE);
    if (command === "book")
      return readBook(clients, option, units, sideName(q.side));
    const prices = q.prices?.split(",").map((p) => {
      const n = number(p);
      if (n === null || n < 0)
        throw new InputError(
          "Prices must be comma-separated non-negative numbers.",
        );
      return n;
    });
    return expiryPayoff(option, units, prices);
  }

  const data = await snapshot(underlying, exchanges);
  if (!data.options.length) return data;
  const meta = {
    retrievedAt: data.retrievedAt,
    underlying,
    failures: data.failures,
  };
  switch (command) {
    case "expiries":
      return { ...meta, expiries: listExpiries(data.options) };
    case "chain":
      return {
        ...meta,
        expiry: resolveExpiry(data.options, filters.expiry),
        options: filterOptions(data.options, {
          ...filters,
          strikes:
            filters.strikes ?? (filters.strike === undefined ? 5 : undefined),
          limit: filters.limit ?? 100,
        }),
      };
    case "compare":
      return {
        ...meta,
        comparisons: compareOptions(data.options, filters),
      };
    case "summary": {
      const selected =
        filters.expiry === undefined || filters.expiry === "all"
          ? data.options
          : data.options.filter(
              (o) => o.expiry === resolveExpiry(data.options, filters.expiry),
            );
      const rows = summariseExpiries(selected);
      return {
        ...meta,
        summaries: filters.limit ? rows.slice(0, filters.limit) : rows,
      };
    }
    default:
      throw new InputError("Unknown command: " + command);
  }
}

export async function startServer(
  clients: Clients = createClients(),
  port = 8787,
): Promise<Server> {
  const cache = new Map<string, { time: number; promise: Promise<Snapshot> }>();
  const snapshot = (underlying: string, exchanges: OptionExchange[]) => {
    const key = underlying + "|" + [...exchanges].sort().join(",");
    const now = Date.now();
    const existing = cache.get(key);
    if (existing && now - existing.time < 10_000) return existing.promise;
    for (const [k, v] of cache) if (now - v.time >= 10_000) cache.delete(k);
    if (cache.size >= 50) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    const promise = loadOptions(clients, underlying, exchanges);
    cache.set(key, { time: now, promise });
    promise.then(
      (data) => {
        if (data.failures.length && cache.get(key)?.promise === promise)
          cache.delete(key);
      },
      () => {
        if (cache.get(key)?.promise === promise) cache.delete(key);
      },
    );
    return promise;
  };
  const commands = new Set([
    "markets",
    "expiries",
    "chain",
    "compare",
    "summary",
    "book",
    "payoff",
    "underlying",
  ]);
  const allowed = new Set([
    "underlying",
    "exchanges",
    "exchange",
    "instrument",
    "expiry",
    "type",
    "strike",
    "strikes",
    "limit",
    "units",
    "side",
    "prices",
  ]);
  const server = createServer(async (req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      });
      res.end(JSON.stringify(body));
    };
    if (req.method !== "GET") {
      res.setHeader("allow", "GET");
      send(405, { error: "Only GET requests are supported." });
      return;
    }
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (url.pathname === "/") {
        send(200, { endpoints: [...commands].map((c) => "/" + c) });
        return;
      }
      const command = url.pathname.slice(1);
      if (!commands.has(command)) {
        send(404, { error: "Unknown endpoint." });
        return;
      }
      const q: Query = {};
      for (const [key, value] of url.searchParams) {
        if (!allowed.has(key))
          throw new InputError("Unknown parameter: " + key);
        q[key as keyof Query] = value;
      }
      try {
        parseQuery(q);
      } catch (error) {
        send(400, { error: message(error) });
        return;
      }
      const result = await execute(command, q, clients, snapshot);
      send(200, result);
    } catch (error) {
      send(error instanceof InputError ? 400 : 502, { error: message(error) });
    }
  });
  await new Promise<void>((done, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      done();
    });
  });
  return server;
}

const usage = `Usage: node crypto-options-api.mts <command> [options]
Commands: markets, expiries, chain, compare, summary, book, payoff, underlying, save, diff, watch, serve
Options:
  --underlying BTC             Underlying asset (default BTC)
  --exchanges okx,bybit,gateio,coinbase
  --exchange bybit             Read one exchange
  --expiry nearest|all|YYYY-MM-DD
  --type call|put|all
  --strike 50000               Exact strike
  --strikes 5                  Number of strikes nearest the underlying price
  --limit 20
  --instrument SYMBOL          Contract for book or payoff
  --units 1                    Amount in underlying asset units
  --side buy|sell
  --prices 40000,45000,50000   Settlement prices for payoff
  --format json|table
  --out exports/options.csv    Save to .csv or .json
  --file exports/options.json  Snapshot for save or diff
  --interval 15                Watch interval in seconds
  --count 3                    Number of watch updates; omit to run until stopped
  --port 8787`;

function tableRows(data: unknown): unknown[] | null {
  if (Array.isArray(data)) return data;
  if (!isRecord(data)) return null;
  for (const key of [
    "markets",
    "expiries",
    "options",
    "comparisons",
    "summaries",
    "changes",
    "scenarios",
  ])
    if (Array.isArray(data[key])) return data[key] as unknown[];
  return null;
}

function print(data: unknown, format: string): void {
  const rows = format === "table" ? tableRows(data) : null;
  if (!rows) {
    console.log(JSON.stringify(data, null, 2));
    return;
  }
  const columns = [
    "exchange",
    "instrument",
    "underlying",
    "market",
    "expiry",
    "exchanges",
    "exchangeCount",
    "contracts",
    "type",
    "strike",
    "settlementCurrency",
    "bidUsd",
    "askUsd",
    "markUsd",
    "impliedVolatilityPercent",
    "lowestAskExchange",
    "lowestAskUsd",
    "highestBidExchange",
    "highestBidUsd",
    "markRangeUsd",
    "underlyingPrice",
    "atmStrike",
    "atmImpliedVolatilityPercent",
    "atmStraddleUsd",
    "putCallRatio",
    "minimumPayoutStrike",
    "status",
    "markUsdBefore",
    "markUsdAfter",
    "markChangeUsd",
    "openInterestChange",
    "settlementPrice",
    "expiryValueUsd",
    "valueLessPremiumUsd",
    "price",
    "quote",
    "delta",
    "openInterest",
    "error",
  ];
  console.table(
    rows.map((row) => {
      if (!isRecord(row)) return row;
      const output: Record<string, unknown> = {};
      for (const key of columns) {
        if (!(key in row)) continue;
        const v = row[key];
        output[key] =
          typeof v === "number"
            ? Number(v.toFixed(Math.abs(v) < 1 ? 6 : 2))
            : v;
      }
      return output;
    }),
  );
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      underlying: { type: "string" },
      exchanges: { type: "string" },
      exchange: { type: "string" },
      instrument: { type: "string" },
      expiry: { type: "string" },
      type: { type: "string" },
      strike: { type: "string" },
      strikes: { type: "string" },
      limit: { type: "string" },
      units: { type: "string" },
      side: { type: "string" },
      prices: { type: "string" },
      format: { type: "string" },
      out: { type: "string" },
      file: { type: "string" },
      interval: { type: "string" },
      count: { type: "string" },
      port: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  const command = positionals[0] ?? "chain";
  if (values.help) {
    console.log(usage);
    return;
  }
  if (positionals.length > 1) throw new InputError("Pass only one command.");
  const format = values.format ?? "json";
  if (format !== "json" && format !== "table")
    throw new InputError("Format must be json or table.");
  const q: Query = {
    underlying: values.underlying,
    exchanges: values.exchanges,
    exchange: values.exchange,
    instrument: values.instrument,
    expiry: values.expiry,
    type: values.type,
    strike: values.strike,
    strikes: values.strikes,
    limit: values.limit,
    units: values.units,
    side: values.side,
    prices: values.prices,
  };
  const { underlying, exchanges, filters } = parseQuery(q);
  const clients = createClients();
  const snapshot = (asset: string, selected: OptionExchange[]) =>
    loadOptions(clients, asset, selected);

  if (command === "serve") {
    const port = numericOption(values.port, "port", 8787, 0, 65535, true);
    const server = await startServer(clients, port);
    const address = server.address();
    if (address && typeof address !== "string")
      console.error("Options API listening on port " + address.port);
    const stop = () => {
      server.close();
      server.closeAllConnections();
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    return;
  }

  let output: unknown;
  let failures: ExchangeFailure[] = [];
  if (command === "save") {
    if (!values.file) throw new InputError("Pass --file to save a snapshot.");
    const data = await snapshot(underlying, exchanges);
    failures = data.failures;
    if (!data.options.length)
      throw new Error("No options returned; snapshot was not saved.");
    await saveSnapshot(values.file, data);
    output = { file: values.file, contracts: data.options.length, failures };
  } else if (command === "diff") {
    if (!values.file) throw new InputError("Pass --file to read a snapshot.");
    const before = await readSnapshot(values.file);
    const current = await snapshot(
      values.underlying ? underlying : before.underlying,
      values.exchange || values.exchanges ? exchanges : before.exchanges,
    );
    failures = current.failures;
    output = compareSnapshots(before, current, filters);
  } else if (command === "watch") {
    const interval = numericOption(values.interval, "interval", 15, 5, 3600);
    const count = numericOption(
      values.count,
      "count",
      undefined,
      1,
      10000,
      true,
    );
    const controller = new AbortController();
    const stop = () => controller.abort();
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    try {
      for (let n = 1; !controller.signal.aborted; n++) {
        const data = await execute("compare", q, clients, snapshot);
        if (
          isRecord(data) &&
          Array.isArray(data.failures) &&
          data.failures.length
        )
          console.error(JSON.stringify({ failures: data.failures }));
        print(data, format);
        if (count !== undefined && n >= count) break;
        await sleep(interval * 1000, undefined, { signal: controller.signal });
      }
    } catch (error) {
      if (!controller.signal.aborted) throw error;
    } finally {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
    }
    return;
  } else if (command === "underlying") {
    const result = await optionAndUnderlying(
      await snapshot(underlying, exchanges),
      filters,
    );
    failures = result.failures;
    console.error(
      JSON.stringify({
        underlying,
        averageOptionMarkUsd: result.averageOptionMarkUsd,
        type: result.type,
      }),
    );
    output = result.prices;
  } else {
    output = await execute(command, q, clients, snapshot);
    if (isRecord(output) && Array.isArray(output.failures))
      failures = output.failures as ExchangeFailure[];
  }

  if (values.out) {
    await mkdir(dirname(resolve(values.out)), { recursive: true });
    if (values.out.toLowerCase().endsWith(".csv")) {
      const rows =
        isRecord(output) && Array.isArray(output.options)
          ? (output.options as CryptoOption[])
          : null;
      if (command !== "chain" || !rows)
        throw new InputError("CSV export is available for the chain command.");
      await writeFile(values.out, toCsv(rows));
    } else if (values.out.toLowerCase().endsWith(".json")) {
      await writeFile(values.out, JSON.stringify(output, null, 2) + "\n");
    } else {
      throw new InputError("--out must end in .csv or .json.");
    }
    console.error("Saved " + values.out);
  } else {
    print(output, format);
  }
  if (failures.length) {
    console.error(JSON.stringify({ failures }, null, 2));
    process.exitCode = 1;
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().then(
    () => {
      if (!process.argv.includes("serve")) process.exit();
    },
    (error: unknown) => {
      console.error(message(error));
      process.exit(1);
    },
  );
}
