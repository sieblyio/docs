import { access, readFile, writeFile } from 'node:fs/promises';
import { createServer, type Server, type ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

import {
  RestClient as HyperliquidClient,
  type Candle,
  type GetCandlesRequest,
  type GetOrderBookRequest,
  type OrderBookResponse,
  type PerpMetaAndAssetContexts,
} from '@siebly/hyperliquid-api';
import { MainClient as BinanceClient, type SpotOrderBookParams } from 'binance';
import {
  RestClientV5 as BybitClient,
  type GetOrderbookParamsV5,
  type GetTickersParamsV5,
} from 'bybit-api';
import { RestClient as OkxClient } from 'okx-api';
import { RestClientV2 as BitgetClient } from 'bitget-api';
import { SpotClient as KucoinClient } from 'kucoin-api';
import { RestClient as GateClient, type GetSpotOrderBookReq } from 'gateio-api';
import {
  CBAdvancedTradeClient as CoinbaseClient,
  type GetAdvTradePublicProductsRequest,
} from 'coinbase-api';
import {
  SpotClient as KrakenClient,
  type SpotAssetPair,
  type SpotGetOrderBookParams,
} from '@siebly/kraken-api';
import { SpotClient as HtxClient, type SpotGetDepthReq } from '@siebly/htx-api';

const EXCHANGES = [
  'hyperliquid',
  'binance',
  'bybit',
  'okx',
  'bitget',
  'kucoin',
  'gateio',
  'coinbase',
  'kraken',
  'htx',
] as const;
type Exchange = (typeof EXCHANGES)[number];
type Numeric = string | number | null | undefined;
type Quote = 'USD' | 'USDC' | 'USDT';

const MEME_COINS = [
  { asset: 'DOGE', name: 'Dogecoin' },
  { asset: 'PEPE', name: 'Pepe' },
  { asset: 'SHIB', name: 'Shiba Inu' },
  { asset: 'BONK', name: 'Bonk' },
  { asset: 'WIF', name: 'dogwifhat' },
  { asset: 'FLOKI', name: 'Floki' },
  { asset: 'TRUMP', name: 'Official Trump' },
  { asset: 'FARTCOIN', name: 'Fartcoin' },
  { asset: 'PENGU', name: 'Pudgy Penguins' },
  { asset: 'POPCAT', name: 'Popcat' },
  { asset: 'MEME', name: 'Memecoin' },
  { asset: 'TURBO', name: 'Turbo' },
] as const;
const DEFAULT_ASSETS = MEME_COINS.map((coin): string => coin.asset);

// Hyperliquid quotes some low-priced perpetuals per 1,000 tokens.
const HYPERLIQUID_BUNDLES = new Map<string, string>([
  ['PEPE', 'kPEPE'],
  ['SHIB', 'kSHIB'],
  ['BONK', 'kBONK'],
  ['FLOKI', 'kFLOKI'],
  ['NEIRO', 'kNEIRO'],
  ['DOGS', 'kDOGS'],
]);

interface Market {
  asset: string;
  exchange: Exchange;
  symbol: string;
  quote: Quote;
  market: 'spot' | 'perpetual';
  multiplier: number;
  nativePrice: number;
  price: number;
  change24hPercent: number | null;
  high24h: number | null;
  low24h: number | null;
  tokensVolume24h: number | null;
  quoteVolume24h: number | null;
  bid: number | null;
  ask: number | null;
  spreadBps: number | null;
  perpetual: {
    markPrice: number | null;
    oraclePrice: number | null;
    fundingRateHourly: number | null;
    openInterestTokens: number | null;
    openInterestValue: number | null;
    maxLeverage: number;
    pricePremiumBps: number | null;
  } | null;
}

interface RawTicker {
  symbol: string;
  nativeSymbol?: string;
  price: Numeric;
  change?: Numeric;
  open?: Numeric;
  high?: Numeric;
  low?: Numeric;
  volume?: Numeric;
  quoteVolume?: Numeric;
  bid?: Numeric;
  ask?: Numeric;
  multiplier?: number;
  perpetual?: Market['perpetual'];
}

interface Level {
  price: number;
  size: number;
}

interface Book {
  exchange: Exchange;
  symbol: string;
  quote: Quote;
  market: 'spot' | 'perpetual';
  receivedAt: string;
  bids: Level[];
  asks: Level[];
}

type RawBook = Omit<Book, 'exchange' | 'receivedAt'> & {
  time?: string | number;
};

function num(value: Numeric): number | null {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function positive(value: Numeric): number | null {
  const n = num(value);
  return n !== null && n > 0 ? n : null;
}

function clean(value: number): number {
  return Number(value.toPrecision(15));
}

function scale(value: Numeric, factor: number): number | null {
  const n = num(value);
  return n === null ? null : clean(n * factor);
}

function extraNumber(record: object, key: string): number | null {
  const value: unknown = Object.entries(record).find(
    ([name]) => name === key,
  )?.[1];
  return typeof value === 'string' || typeof value === 'number'
    ? num(value)
    : null;
}

function check(ok: boolean, message: unknown): void {
  if (!ok)
    throw new Error(
      typeof message === 'string' ? message : JSON.stringify(message),
    );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function deadline<T>(promise: Promise<T>, ms = 20000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Request timed out')), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function quoteFor(exchange: Exchange): Quote {
  if (exchange === 'hyperliquid') return 'USDC';
  return exchange === 'coinbase' || exchange === 'kraken' ? 'USD' : 'USDT';
}

function candidates(exchange: Exchange, asset: string): string[] {
  switch (exchange) {
    case 'hyperliquid': {
      const bundle = HYPERLIQUID_BUNDLES.get(asset);
      return bundle ? [bundle, asset] : [asset];
    }
    case 'okx':
    case 'kucoin':
      return [asset + '-USDT', '1000' + asset + '-USDT'];
    case 'gateio':
      return [asset + '_USDT', '1000' + asset + '_USDT'];
    case 'coinbase':
      return [asset + '-USD', '1000' + asset + '-USD'];
    case 'kraken':
      return asset === 'DOGE'
        ? ['XDG/USD', 'DOGE/USD']
        : [asset + '/USD', '1000' + asset + '/USD'];
    case 'htx':
      return [
        asset.toLowerCase() + 'usdt',
        '1000' + asset.toLowerCase() + 'usdt',
      ];
    default:
      return [asset + 'USDT', '1000' + asset + 'USDT'];
  }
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

function list(value: string, label: string): string[] {
  const values = value.split(',').map((v) => v.trim());
  if (!value.trim() || values.some((v) => !v))
    throw new Error(label + ' must be a comma-separated list');
  return [...new Set(values)];
}

function isExchange(value: string): value is Exchange {
  return (EXCHANGES as readonly string[]).includes(value);
}

function parseAssets(value?: string): string[] {
  if (value === undefined) return [...DEFAULT_ASSETS];
  const values = list(value, 'Assets');
  const assets = values.map((v) => {
    const upper = v.toUpperCase();
    for (const [asset, bundle] of HYPERLIQUID_BUNDLES) {
      if (upper === bundle.toUpperCase()) return asset;
    }
    if (!/^[A-Z0-9]{1,20}$/.test(upper))
      throw new Error('Invalid asset ticker: ' + v);
    return upper;
  });
  if (assets.length > 30) throw new Error('Select at most 30 assets');
  return [...new Set(assets)];
}

function parseExchanges(value?: string): Exchange[] {
  if (value === undefined) return [...EXCHANGES];
  return list(value, 'Exchanges').map((v) => {
    const exchange = v.toLowerCase();
    if (!isExchange(exchange)) throw new Error('Unknown exchange: ' + v);
    return exchange;
  });
}

function numberOption(
  value: string | undefined,
  fallback: number,
  name: string,
  min: number,
  max: number,
  integer = false,
): number {
  const n = value === undefined ? fallback : Number(value);
  if (
    (value !== undefined && !value.trim()) ||
    !Number.isFinite(n) ||
    n < min ||
    n > max ||
    (integer && !Number.isInteger(n))
  ) {
    throw new Error(
      name +
        ' must be ' +
        (integer ? 'an integer' : 'a number') +
        ' from ' +
        min +
        ' to ' +
        max,
    );
  }
  return n;
}

interface Selection {
  assets: string[];
  exchanges: Exchange[];
}

async function requestTickers(
  exchange: Exchange,
  assets: string[],
  testnet: boolean,
): Promise<Market[]> {
  const wanted = new Map<
    string,
    { asset: string; multiplier: number; priority: number }
  >();
  for (const asset of assets) {
    candidates(exchange, asset).forEach((symbol, priority) => {
      const bundled =
        exchange === 'hyperliquid'
          ? HYPERLIQUID_BUNDLES.get(asset) === symbol
          : priority === 1;
      if (!wanted.has(symbol)) {
        wanted.set(symbol, { asset, multiplier: bundled ? 1000 : 1, priority });
      }
    });
  }
  const result = new Map<string, RawTicker & { priority: number }>();
  const add = (symbol: string, raw: Omit<RawTicker, 'symbol'>) => {
    const match = wanted.get(symbol);
    if (!match || positive(raw.price) === null) return;
    const previous = result.get(match.asset);
    if (previous && previous.priority <= match.priority) return;
    const { nativeSymbol, ...ticker } = raw;
    result.set(match.asset, {
      symbol: nativeSymbol ?? symbol,
      ...ticker,
      multiplier: match.multiplier,
      priority: match.priority,
    });
  };

  switch (exchange) {
    case 'hyperliquid': {
      const [meta, contexts]: PerpMetaAndAssetContexts =
        await new HyperliquidClient({ testnet }).getPerpAssetContexts();
      meta.universe.forEach((asset, i) => {
        const c = contexts[i];
        const match = wanted.get(asset.name);
        if (!c || !match || asset.isDelisted) return;
        const m = match.multiplier;
        const mark = positive(c.markPx);
        const oracle = positive(c.oraclePx);
        const openInterest = num(c.openInterest);
        add(asset.name, {
          price: positive(c.midPx) ?? c.markPx,
          open: c.prevDayPx,
          volume: c.dayBaseVlm,
          quoteVolume: c.dayNtlVlm,
          perpetual: {
            markPrice: scale(mark, 1 / m),
            oraclePrice: scale(oracle, 1 / m),
            fundingRateHourly: num(c.funding),
            openInterestTokens: scale(openInterest, m),
            openInterestValue:
              openInterest !== null && mark !== null
                ? openInterest * mark
                : null,
            maxLeverage: asset.maxLeverage,
            pricePremiumBps:
              mark !== null && oracle !== null
                ? ((mark - oracle) / oracle) * 10000
                : null,
          },
        });
      });
      break;
    }
    case 'binance': {
      const tickers = await new BinanceClient().get24hrChangeStatistics({
        type: 'FULL',
      });
      for (const t of tickers) {
        if (!('priceChangePercent' in t)) continue;
        add(t.symbol, {
          price: t.lastPrice,
          bid: extraNumber(t, 'bidPrice'),
          ask: extraNumber(t, 'askPrice'),
          change: t.priceChangePercent,
          high: t.highPrice,
          low: t.lowPrice,
          volume: t.volume,
          quoteVolume: t.quoteVolume,
        });
      }
      break;
    }
    case 'bybit': {
      const params: GetTickersParamsV5<'spot'> = { category: 'spot' };
      const res = await new BybitClient().getTickers(params);
      check(res.retCode === 0, res.retMsg);
      for (const t of res.result.list) {
        add(t.symbol, {
          price: t.lastPrice,
          bid: extraNumber(t, 'bid1Price'),
          ask: extraNumber(t, 'ask1Price'),
          change: scale(t.price24hPcnt, 100),
          high: t.highPrice24h,
          low: t.lowPrice24h,
          volume: t.volume24h,
          quoteVolume: t.turnover24h,
        });
      }
      break;
    }
    case 'okx': {
      const tickers = await new OkxClient().getTickers({ instType: 'SPOT' });
      for (const t of tickers) {
        add(t.instId, {
          price: t.last,
          bid: extraNumber(t, 'bidPx'),
          ask: extraNumber(t, 'askPx'),
          open: t.open24h,
          high: t.high24h,
          low: t.low24h,
          volume: t.vol24h,
          quoteVolume: t.volCcy24h,
        });
      }
      break;
    }
    case 'bitget': {
      const res = await new BitgetClient().getSpotTicker();
      check(res.code === '00000', res.msg);
      for (const t of res.data) {
        add(t.symbol, {
          price: t.lastPr,
          bid: extraNumber(t, 'bidPr'),
          ask: extraNumber(t, 'askPr'),
          open: t.open,
          high: t.high24h,
          low: t.low24h,
          volume: t.baseVolume,
          quoteVolume: t.quoteVolume,
        });
      }
      break;
    }
    case 'kucoin': {
      const res = await new KucoinClient().getTickers();
      check(res.code === '200000', res.code);
      for (const t of res.data.ticker) {
        add(t.symbol, {
          price: t.last,
          bid: extraNumber(t, 'buy'),
          ask: extraNumber(t, 'sell'),
          change: scale(t.changeRate, 100),
          high: t.high,
          low: t.low,
          volume: t.vol,
          quoteVolume: t.volValue,
        });
      }
      break;
    }
    case 'gateio': {
      const tickers = await new GateClient().getSpotTicker();
      for (const t of tickers) {
        add(t.currency_pair, {
          price: t.last,
          bid: extraNumber(t, 'highest_bid'),
          ask: extraNumber(t, 'lowest_ask'),
          change: t.change_percentage,
          high: t.high_24h,
          low: t.low_24h,
          volume: t.base_volume,
          quoteVolume: t.quote_volume,
        });
      }
      break;
    }
    case 'coinbase': {
      const params: GetAdvTradePublicProductsRequest = {
        product_type: 'SPOT',
        product_ids: [...wanted.keys()],
      };
      const res = await new CoinbaseClient().getPublicProducts(params);
      for (const t of res.products) {
        if (t.quote_currency_id !== 'USD') continue;
        add(t.product_id, {
          price: t.price,
          change: t.price_percentage_change_24h,
          high: extraNumber(t, 'high_24h'),
          low: extraNumber(t, 'low_24h'),
          volume: t.volume_24h,
          quoteVolume: t.approximate_quote_24h_volume,
        });
      }
      break;
    }
    case 'kraken': {
      const [pairs, res] = await Promise.all([
        getKrakenPairs(),
        kraken.getTicker(),
      ]);
      check(!res.error?.length, res.error);
      for (const [key, t] of Object.entries(res.result)) {
        const pair = pairs[key];
        if (!pair?.wsname || !wanted.has(pair.wsname)) continue;
        // Kraken's opening price is the start of the current UTC day,
        // so the Spot ticker does not provide a rolling 24-hour change.
        add(pair.wsname, {
          nativeSymbol: key,
          bid: t.b[0],
          ask: t.a[0],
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
    case 'htx': {
      const res = await new HtxClient().getTickers();
      check(res.status === 'ok', res.status);
      for (const t of res.data) {
        add(t.symbol, {
          price: t.close,
          open: t.open,
          high: t.high,
          low: t.low,
          volume: t.amount,
          quoteVolume: t.vol,
          bid: extraNumber(t, 'bid'),
          ask: extraNumber(t, 'ask'),
        });
      }
      break;
    }
  }
  const markets: Market[] = [];
  for (const asset of assets) {
    const t = result.get(asset);
    const nativePrice = positive(t?.price);
    if (!t || nativePrice === null) continue;
    const m = t.multiplier ?? 1;
    const price = clean(nativePrice / m);
    const open = positive(t.open);
    const change =
      t.change !== undefined
        ? num(t.change)
        : open !== null
          ? ((nativePrice - open) / open) * 100
          : null;
    const bid = scale(positive(t.bid), 1 / m);
    const ask = scale(positive(t.ask), 1 / m);
    markets.push({
      asset,
      exchange,
      symbol: t.symbol,
      quote: quoteFor(exchange),
      market: exchange === 'hyperliquid' ? 'perpetual' : 'spot',
      multiplier: m,
      nativePrice,
      price,
      change24hPercent: change,
      high24h: scale(positive(t.high), 1 / m),
      low24h: scale(positive(t.low), 1 / m),
      tokensVolume24h: scale(t.volume, m),
      quoteVolume24h: num(t.quoteVolume),
      bid,
      ask,
      spreadBps:
        bid !== null && ask !== null
          ? ((ask - bid) / ((bid + ask) / 2)) * 10000
          : null,
      perpetual: t.perpetual ?? null,
    });
  }
  return markets;
}

function level(
  price: string | number | undefined,
  size: string | number | undefined,
): Level {
  const p = Number(price);
  const s = Number(size);
  if (
    price === undefined ||
    size === undefined ||
    price === '' ||
    size === '' ||
    !Number.isFinite(p) ||
    !Number.isFinite(s) ||
    p <= 0 ||
    s < 0
  ) {
    throw new Error('The exchange returned an invalid order book level');
  }
  return { price: p, size: s };
}

function pairs(rows: ReadonlyArray<ReadonlyArray<string | number>>): Level[] {
  return rows.map((row) => level(row[0], row[1]));
}

function required<T>(value: T | null | undefined, exchange: string): T {
  if (value === null || value === undefined) {
    throw new Error('No order book returned by ' + exchange);
  }
  return value;
}

async function requestBook(
  market: Market,
  depth: number,
  testnet: boolean,
): Promise<RawBook> {
  const { exchange, symbol } = market;
  const usdt = { quote: 'USDT', market: 'spot' } as const;
  switch (exchange) {
    case 'hyperliquid': {
      const params: GetOrderBookRequest = { coin: symbol };
      const book: OrderBookResponse = required(
        await new HyperliquidClient({ testnet }).getOrderBook(params),
        exchange,
      );
      const [bids, asks] = book.levels;
      return {
        symbol: book.coin,
        quote: 'USDC',
        market: market.market,
        time: book.time,
        bids: bids.map((l) => level(l.px, l.sz)),
        asks: asks.map((l) => level(l.px, l.sz)),
      };
    }
    case 'binance': {
      const params: SpotOrderBookParams = { symbol, limit: depth };
      const book = await new BinanceClient().getOrderBook(params);
      return {
        ...usdt,
        symbol,
        bids: pairs(book.bids),
        asks: pairs(book.asks),
      };
    }
    case 'bybit': {
      const params: GetOrderbookParamsV5 = {
        category: 'spot',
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
    case 'okx': {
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
    case 'bitget': {
      const res = await new BitgetClient().getSpotOrderBookDepth({
        symbol,
        type: 'step0',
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
    case 'kucoin': {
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
    case 'gateio': {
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
    case 'coinbase': {
      const { pricebook } = await new CoinbaseClient().getPublicProductBook({
        product_id: symbol,
        limit: depth,
      });
      return {
        symbol,
        quote: 'USD',
        market: 'spot',
        time: pricebook.time,
        bids: pricebook.bids.map((l) => level(l.price, l.size)),
        asks: pricebook.asks.map((l) => level(l.price, l.size)),
      };
    }
    case 'kraken': {
      const params: SpotGetOrderBookParams = {
        pair: market.symbol,
        count: depth,
      };
      const res = await new KrakenClient().getOrderBook(params);
      const [entry] = Object.entries(res.result);
      const [symbol, book] = required(entry, exchange);
      return {
        symbol,
        quote: 'USD',
        market: 'spot',
        bids: pairs(book.bids),
        asks: pairs(book.asks),
      };
    }
    case 'htx': {
      const params: SpotGetDepthReq = {
        symbol,
        type: 'step0',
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
  market: Market,
  depth = 20,
  testnet = false,
): Promise<Book> {
  const raw = await deadline(requestBook(market, depth, testnet));
  const normalise = (levels: Level[]) =>
    levels
      .filter((l) => l.size > 0)
      .map((l) => ({
        price: clean(l.price / market.multiplier),
        size: clean(l.size * market.multiplier),
      }));
  return {
    exchange: market.exchange,
    symbol: market.symbol,
    quote: market.quote,
    market: market.market,
    receivedAt: new Date().toISOString(),
    bids: normalise(raw.bids)
      .sort((a, b) => b.price - a.price)
      .slice(0, depth),
    asks: normalise(raw.asks)
      .sort((a, b) => a.price - b.price)
      .slice(0, depth),
  };
}

interface Failure {
  exchange: Exchange;
  error: string;
}

interface Summary {
  asset: string;
  name: string;
  exchangeCount: number;
  medianPrice: number | null;
  medianChange24hPercent: number | null;
  lowestPrice: number | null;
  lowestExchange: Exchange | null;
  highestPrice: number | null;
  highestExchange: Exchange | null;
  priceRangePercent: number | null;
  spotMedianPrice: number | null;
  hyperliquidPerpetualPrice: number | null;
  hyperliquidDifferenceBps: number | null;
  hyperliquidQuoteVolume24h: number | null;
  spotQuoteVolume24h: number;
}

interface Snapshot {
  kind: 'crypto-meme-coin-api';
  version: 1;
  startedAt: string;
  completedAt: string;
  hyperliquidTestnet: boolean;
  partial: boolean;
  assets: string[];
  exchanges: Exchange[];
  markets: Market[];
  unavailable: { exchange: Exchange; assets: string[] }[];
  failures: Failure[];
  summaries: Summary[];
}

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle] ?? null
    : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

function summarise(assets: string[], markets: Market[]): Summary[] {
  return assets.map((asset) => {
    const rows = markets
      .filter((m) => m.asset === asset)
      .sort((a, b) => a.price - b.price);
    const low = rows[0];
    const high = rows[rows.length - 1];
    const spots = rows.filter((m) => m.market === 'spot');
    const spotMedianPrice = median(spots.map((m) => m.price));
    const hl = rows.find((m) => m.exchange === 'hyperliquid');
    const changes = rows
      .map((m) => m.change24hPercent)
      .filter((v): v is number => v !== null);
    return {
      asset,
      name: MEME_COINS.find((c) => c.asset === asset)?.name ?? asset,
      exchangeCount: rows.length,
      medianPrice: median(rows.map((m) => m.price)),
      medianChange24hPercent: median(changes),
      lowestPrice: low?.price ?? null,
      lowestExchange: low?.exchange ?? null,
      highestPrice: high?.price ?? null,
      highestExchange: high?.exchange ?? null,
      priceRangePercent:
        low && high ? ((high.price - low.price) / low.price) * 100 : null,
      spotMedianPrice,
      hyperliquidPerpetualPrice: hl?.price ?? null,
      hyperliquidDifferenceBps:
        hl && spotMedianPrice !== null
          ? ((hl.price - spotMedianPrice) / spotMedianPrice) * 10000
          : null,
      hyperliquidQuoteVolume24h: hl?.quoteVolume24h ?? null,
      spotQuoteVolume24h: spots.reduce(
        (sum, m) => sum + (m.quoteVolume24h ?? 0),
        0,
      ),
    };
  });
}

async function getMemeCoinSnapshot(
  selection: Selection = { assets: parseAssets(), exchanges: parseExchanges() },
  testnet = false,
): Promise<Snapshot> {
  if (!selection.assets.length || !selection.exchanges.length) {
    throw new Error('Select at least one asset and one exchange');
  }
  const assets = parseAssets(selection.assets.join(','));
  const exchanges = parseExchanges(selection.exchanges.join(','));
  if (testnet && exchanges.some((e) => e !== 'hyperliquid')) {
    throw new Error('Use --testnet only with --exchanges hyperliquid');
  }
  const startedAt = new Date().toISOString();
  const results = await Promise.allSettled(
    exchanges.map((exchange) =>
      deadline(requestTickers(exchange, assets, testnet)),
    ),
  );
  const markets: Market[] = [];
  const unavailable: Snapshot['unavailable'] = [];
  const failures: Failure[] = [];
  results.forEach((result, i) => {
    const exchange = exchanges[i];
    if (!exchange) return;
    if (result.status === 'rejected') {
      failures.push({ exchange, error: errorMessage(result.reason) });
      return;
    }
    markets.push(...result.value);
    const missing = assets.filter(
      (asset) => !result.value.some((m) => m.asset === asset),
    );
    if (missing.length) unavailable.push({ exchange, assets: missing });
  });
  return {
    kind: 'crypto-meme-coin-api',
    version: 1,
    startedAt,
    completedAt: new Date().toISOString(),
    hyperliquidTestnet: testnet,
    partial: failures.length > 0,
    assets,
    exchanges,
    markets,
    unavailable,
    failures,
    summaries: summarise(assets, markets),
  };
}

const SORTS = ['order', 'volume', 'change', 'difference', 'exchanges'] as const;
type Sort = (typeof SORTS)[number];

function parseSort(value = 'order'): Sort {
  const found = SORTS.find((s) => s === value);
  if (!found) throw new Error('Sort must be one of: ' + SORTS.join(', '));
  return found;
}

function sortSummaries(rows: Summary[], sort: Sort): Summary[] {
  if (sort === 'order') return [...rows];
  const value = (r: Summary): number => {
    switch (sort) {
      case 'volume':
        return r.spotQuoteVolume24h + (r.hyperliquidQuoteVolume24h ?? 0);
      case 'change':
        return r.medianChange24hPercent ?? -Infinity;
      case 'difference':
        return r.priceRangePercent ?? -Infinity;
      case 'exchanges':
        return r.exchangeCount;
    }
  };
  return [...rows].sort((a, b) => {
    const x = value(a);
    const y = value(b);
    return x === y ? 0 : y > x ? 1 : -1;
  });
}

const INTERVALS = {
  '1m': 60_000,
  '5m': 300_000,
  '15m': 900_000,
  '1h': 3_600_000,
  '4h': 14_400_000,
  '1d': 86_400_000,
} as const satisfies Record<string, number>;
type Interval = keyof typeof INTERVALS;

function parseInterval(value = '1d'): Interval {
  if (Object.hasOwn(INTERVALS, value)) return value as Interval;
  throw new Error(
    'Interval must be one of: ' + Object.keys(INTERVALS).join(', '),
  );
}

async function getMemeCoinHistory(
  asset: string,
  interval: Interval = '1d',
  count = 30,
  testnet = false,
) {
  const snapshot = await getMemeCoinSnapshot(
    { assets: [asset], exchanges: ['hyperliquid'] },
    testnet,
  );
  const market = snapshot.markets[0];
  if (!market) {
    throw new Error(
      snapshot.failures[0]?.error ??
        'No Hyperliquid perpetual found for ' + asset,
    );
  }
  const endTime = Date.now();
  const params: GetCandlesRequest = {
    coin: market.symbol,
    interval,
    startTime: endTime - count * INTERVALS[interval],
    endTime,
  };
  const candles: Candle[] = await deadline(
    new HyperliquidClient({ testnet }).getCandles(params),
  );
  const m = market.multiplier;
  const rows = [...candles]
    .sort((a, b) => a.t - b.t)
    .slice(-count)
    .map((c) => ({
      asset: market.asset,
      symbol: market.symbol,
      openTime: new Date(c.t).toISOString(),
      closeTime: new Date(c.T).toISOString(),
      open: clean(Number(c.o) / m),
      high: clean(Number(c.h) / m),
      low: clean(Number(c.l) / m),
      close: clean(Number(c.c) / m),
      tokenVolume: clean(Number(c.v) * m),
      trades: c.n,
      closed: c.T < endTime,
    }));
  const closed = rows.filter((r) => r.closed);
  let peak = 0;
  let maxDrawdownPercent = 0;
  for (const row of closed) {
    peak = Math.max(peak, row.close);
    if (peak > 0) {
      maxDrawdownPercent = Math.max(
        maxDrawdownPercent,
        ((peak - row.close) / peak) * 100,
      );
    }
  }
  const first = closed[0];
  const last = closed[closed.length - 1];
  return {
    asset: market.asset,
    exchange: 'hyperliquid' as const,
    symbol: market.symbol,
    multiplier: m,
    quote: market.quote,
    interval,
    hyperliquidTestnet: testnet,
    closedCandles: closed.length,
    changePercent:
      first && last && first.open > 0
        ? ((last.close - first.open) / first.open) * 100
        : null,
    maxClosedPriceDrawdownPercent: closed.length ? maxDrawdownPercent : null,
    candles: rows,
  };
}

function buyEstimate(asks: Level[], amount: number, mid: number) {
  let remaining = amount;
  let tokens = 0;
  let spent = 0;
  for (const l of asks) {
    const available = l.price * l.size;
    const take = Math.min(remaining, available);
    spent += take;
    tokens += take / l.price;
    remaining -= take;
    if (remaining <= amount * 1e-12) {
      remaining = 0;
      break;
    }
  }
  const averagePrice = tokens > 0 ? spent / tokens : null;
  return {
    requestedQuoteAmount: amount,
    spent,
    tokens,
    unspent: remaining,
    averagePrice,
    costFromMidBps:
      averagePrice === null ? null : ((averagePrice - mid) / mid) * 10000,
  };
}

function sellEstimate(bids: Level[], tokens: number, mid: number) {
  let remaining = tokens;
  let sold = 0;
  let proceeds = 0;
  for (const l of bids) {
    const take = Math.min(remaining, l.size);
    sold += take;
    proceeds += take * l.price;
    remaining -= take;
    if (remaining <= tokens * 1e-12) {
      remaining = 0;
      break;
    }
  }
  const averagePrice = sold > 0 ? proceeds / sold : null;
  return {
    requestedTokens: tokens,
    sold,
    unsold: remaining,
    proceeds,
    averagePrice,
    costFromMidBps:
      averagePrice === null ? null : ((mid - averagePrice) / mid) * 10000,
  };
}

function depthSummary(
  market: Market,
  book: Book,
  amount: number,
  bandBps: number,
) {
  const bid = book.bids[0];
  const ask = book.asks[0];
  if (!bid || !ask) throw new Error('The order book has an empty side');
  if (bid.price > ask.price) throw new Error('The order book is crossed');
  const mid = (bid.price + ask.price) / 2;
  const lower = mid * (1 - bandBps / 10000);
  const upper = mid * (1 + bandBps / 10000);
  const value = (levels: Level[]) =>
    levels.reduce((sum, l) => sum + l.price * l.size, 0);
  const bidDepth = value(book.bids.filter((l) => l.price >= lower));
  const askDepth = value(book.asks.filter((l) => l.price <= upper));
  const lastBid = book.bids[book.bids.length - 1];
  const lastAsk = book.asks[book.asks.length - 1];
  const medianTokenAmount = amount / mid;
  return {
    asset: market.asset,
    exchange: market.exchange,
    symbol: market.symbol,
    quote: market.quote,
    market: market.market,
    multiplier: market.multiplier,
    receivedAt: book.receivedAt,
    bestBid: bid.price,
    bestAsk: ask.price,
    mid,
    spreadBps: ((ask.price - bid.price) / mid) * 10000,
    bandBps,
    bidDepth,
    askDepth,
    bandCovered:
      lastBid !== undefined &&
      lastAsk !== undefined &&
      lastBid.price <= lower &&
      lastAsk.price >= upper,
    buy: buyEstimate(book.asks, amount, mid),
    sell: sellEstimate(book.bids, medianTokenAmount, mid),
  };
}

async function getMemeCoinDepth(
  asset: string,
  exchanges: Exchange[],
  amount = 1000,
  bandBps = 50,
  testnet = false,
) {
  const snapshot = await getMemeCoinSnapshot(
    { assets: [asset], exchanges },
    testnet,
  );
  const results = await Promise.allSettled(
    snapshot.markets.map(async (market) =>
      depthSummary(
        market,
        await fetchBook(market, 20, testnet),
        amount,
        bandBps,
      ),
    ),
  );
  const books: ReturnType<typeof depthSummary>[] = [];
  const failures = [...snapshot.failures];
  results.forEach((result, i) => {
    if (result.status === 'fulfilled') books.push(result.value);
    else {
      const market = snapshot.markets[i];
      if (market)
        failures.push({
          exchange: market.exchange,
          error: errorMessage(result.reason),
        });
    }
  });
  return {
    asset: snapshot.assets[0],
    requestedAt: snapshot.startedAt,
    hyperliquidTestnet: testnet,
    partial: failures.length > 0,
    books,
    unavailable: snapshot.unavailable,
    failures,
  };
}

function parseHoldings(value: string): { asset: string; tokens: number }[] {
  const holdings = new Map<string, number>();
  for (const item of list(value, 'Holdings')) {
    const parts = item.split(':');
    if (parts.length !== 2 || !parts[0] || parts[1] === undefined) {
      throw new Error('Use holdings such as DOGE:100,PEPE:1000000');
    }
    const [asset] = parseAssets(parts[0]);
    if (!asset) throw new Error('Missing asset');
    const tokens = numberOption(parts[1], 0, 'Token quantity', 0, 1e18);
    holdings.set(asset, (holdings.get(asset) ?? 0) + tokens);
  }
  return [...holdings].map(([asset, tokens]) => ({ asset, tokens }));
}

function valueHoldings(
  snapshot: Snapshot,
  holdings: { asset: string; tokens: number }[],
) {
  const rows = holdings.map(({ asset, tokens }) => {
    const summary = snapshot.summaries.find((s) => s.asset === asset);
    const price = summary?.medianPrice ?? null;
    const hl = snapshot.markets.find(
      (m) => m.asset === asset && m.exchange === 'hyperliquid',
    );
    return {
      asset,
      tokens,
      medianPrice: price,
      value: price === null ? null : tokens * price,
      hyperliquidSymbol: hl?.symbol ?? null,
      hyperliquidUnits: hl ? tokens / hl.multiplier : null,
    };
  });
  return {
    asOf: snapshot.completedAt,
    partial: snapshot.partial || rows.some((r) => r.value === null),
    holdings: rows,
    totalKnownValue: rows.reduce((sum, r) => sum + (r.value ?? 0), 0),
    failures: snapshot.failures,
  };
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSnapshot(value: unknown): value is Snapshot {
  if (
    !record(value) ||
    value.kind !== 'crypto-meme-coin-api' ||
    value.version !== 1 ||
    typeof value.completedAt !== 'string' ||
    typeof value.hyperliquidTestnet !== 'boolean' ||
    !Array.isArray(value.assets) ||
    !value.assets.every((a) => typeof a === 'string') ||
    !Array.isArray(value.exchanges) ||
    !value.exchanges.every((e) => typeof e === 'string' && isExchange(e)) ||
    !Array.isArray(value.markets) ||
    !Array.isArray(value.failures)
  ) {
    return false;
  }
  const validMarket = value.markets.every(
    (m: unknown) =>
      record(m) &&
      typeof m.asset === 'string' &&
      typeof m.exchange === 'string' &&
      isExchange(m.exchange) &&
      typeof m.symbol === 'string' &&
      typeof m.price === 'number' &&
      Number.isFinite(m.price) &&
      m.price > 0,
  );
  return (
    validMarket &&
    value.failures.every(
      (f: unknown) =>
        record(f) && typeof f.exchange === 'string' && isExchange(f.exchange),
    )
  );
}

async function readSnapshot(file: string): Promise<Snapshot> {
  const value: unknown = JSON.parse(await readFile(file, 'utf8'));
  if (!isSnapshot(value))
    throw new Error('Not a meme coin snapshot JSON file: ' + file);
  return value;
}

function compareSnapshots(before: Snapshot, after: Snapshot) {
  if (before.hyperliquidTestnet !== after.hyperliquidTestnet) {
    throw new Error('Cannot compare Mainnet and Hyperliquid Testnet snapshots');
  }
  const key = (m: Market) => m.exchange + ':' + m.asset + ':' + m.symbol;
  const old = new Map(before.markets.map((m) => [key(m), m]));
  const current = new Map(after.markets.map((m) => [key(m), m]));
  const readable = (s: Snapshot, m: Market) =>
    s.assets.includes(m.asset) &&
    s.exchanges.includes(m.exchange) &&
    !s.failures.some((f) => f.exchange === m.exchange);
  const changes: {
    exchange: Exchange;
    asset: string;
    symbol: string;
    status: 'changed' | 'appeared' | 'disappeared';
    previousPrice: number | null;
    currentPrice: number | null;
    changePercent: number | null;
  }[] = [];
  const skipped = new Set<string>();
  for (const k of new Set([...old.keys(), ...current.keys()])) {
    const a = old.get(k);
    const b = current.get(k);
    const m = b ?? a;
    if (!m) continue;
    if (!readable(before, m) || !readable(after, m)) {
      skipped.add(m.exchange + ':' + m.asset);
      continue;
    }
    changes.push({
      exchange: m.exchange,
      asset: m.asset,
      symbol: m.symbol,
      status: a && b ? 'changed' : b ? 'appeared' : 'disappeared',
      previousPrice: a?.price ?? null,
      currentPrice: b?.price ?? null,
      changePercent: a && b ? ((b.price - a.price) / a.price) * 100 : null,
    });
  }
  return {
    from: before.completedAt,
    to: after.completedAt,
    changes,
    skipped: [...skipped],
  };
}

type Scalar = string | number | boolean | null;

function csvCell(value: Scalar): string {
  if (value === null) return '';
  let text = String(value);
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}

function toCsv(rows: Record<string, Scalar>[]): string {
  const first = rows[0];
  if (!first) return '';
  const columns = Object.keys(first);
  return (
    [
      columns.map((c) => csvCell(c)).join(','),
      ...rows.map((r) => columns.map((c) => csvCell(r[c] ?? null)).join(',')),
    ].join('\n') + '\n'
  );
}

function snapshotRows(snapshot: Snapshot): Record<string, Scalar>[] {
  return snapshot.markets.map((m) => ({
    time: snapshot.completedAt,
    asset: m.asset,
    exchange: m.exchange,
    symbol: m.symbol,
    market: m.market,
    quote: m.quote,
    multiplier: m.multiplier,
    nativePrice: m.nativePrice,
    pricePerToken: m.price,
    change24hPercent: m.change24hPercent,
    high24h: m.high24h,
    low24h: m.low24h,
    tokensVolume24h: m.tokensVolume24h,
    quoteVolume24h: m.quoteVolume24h,
    bid: m.bid,
    ask: m.ask,
    spreadBps: m.spreadBps,
    fundingRateHourly: m.perpetual?.fundingRateHourly ?? null,
    openInterestTokens: m.perpetual?.openInterestTokens ?? null,
    openInterestValue: m.perpetual?.openInterestValue ?? null,
  }));
}

function marketCsv(snapshot: Snapshot): string {
  return toCsv(snapshotRows(snapshot));
}

function fixed(value: number | null, digits = 2): string {
  return value === null ? 'n/a' : value.toFixed(digits);
}

function priceText(value: number | null): string {
  if (value === null) return 'n/a';
  if (value === 0) return '0';
  return value < 1
    ? value.toFixed(12).replace(/0+$/, '').replace(/\.$/, '')
    : value.toFixed(6).replace(/0+$/, '').replace(/\.$/, '');
}

function perpetuals(snapshot: Snapshot) {
  return {
    asOf: snapshot.completedAt,
    hyperliquidTestnet: snapshot.hyperliquidTestnet,
    partial: snapshot.partial,
    perpetuals: snapshot.markets
      .filter((m) => m.exchange === 'hyperliquid')
      .map((m) => ({
        asset: m.asset,
        symbol: m.symbol,
        multiplier: m.multiplier,
        nativePrice: m.nativePrice,
        price: m.price,
        change24hPercent: m.change24hPercent,
        quoteVolume24h: m.quoteVolume24h,
        ...m.perpetual,
      })),
    unavailable: snapshot.unavailable,
    failures: snapshot.failures,
  };
}

function createMemeCoinServer(testnet = false): Server {
  const cache = new Map<
    string,
    { expires: number; value: Promise<Snapshot> }
  >();
  function cached(selection: Selection): Promise<Snapshot> {
    const key = JSON.stringify(selection);
    const now = Date.now();
    const existing = cache.get(key);
    if (existing && existing.expires > now) return existing.value;
    for (const [k, entry] of cache) {
      if (entry.expires <= now) cache.delete(k);
    }
    if (cache.size >= 50) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    const value = getMemeCoinSnapshot(selection, testnet);
    cache.set(key, { expires: now + 10_000, value });
    value.then(
      (snapshot) => {
        if (snapshot.partial && cache.get(key)?.value === value)
          cache.delete(key);
      },
      () => {
        if (cache.get(key)?.value === value) cache.delete(key);
      },
    );
    return value;
  }

  const routes: Record<string, string[]> = {
    '/api/coins': [],
    '/api/prices': ['assets', 'exchanges', 'sort', 'format'],
    '/api/perpetuals': ['assets'],
    '/api/history': ['asset', 'interval', 'count', 'format'],
    '/api/depth': ['asset', 'exchanges', 'amount', 'band'],
    '/api/value': ['holdings', 'exchanges'],
  };

  return createServer(async (request, response: ServerResponse) => {
    const json = (status: number, body: unknown) => {
      response.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      response.end(JSON.stringify(body));
    };
    if (request.method !== 'GET') {
      response.setHeader('Allow', 'GET');
      json(405, { error: 'Only GET is supported' });
      return;
    }
    let url: URL;
    let operation: () => Promise<unknown>;
    let format = 'json';
    let csvConvert: ((data: unknown) => string) | undefined;
    try {
      url = new URL(request.url ?? '/', 'http://127.0.0.1');
      if (url.pathname === '/') {
        json(200, { routes });
        return;
      }
      if (!Object.hasOwn(routes, url.pathname)) {
        json(404, { error: 'Unknown route' });
        return;
      }
      const allowed = routes[url.pathname] ?? [];
      for (const key of url.searchParams.keys()) {
        if (!allowed.includes(key))
          throw new Error('Unknown parameter: ' + key);
        if (url.searchParams.getAll(key).length > 1) {
          throw new Error('Repeated parameter: ' + key);
        }
      }
      const get = (key: string) => url.searchParams.get(key) ?? undefined;
      format = get('format') ?? 'json';
      if (format !== 'json' && format !== 'csv') {
        throw new Error('Format must be json or csv');
      }
      const selection = (): Selection => {
        const exchanges = parseExchanges(
          get('exchanges') ?? (testnet ? 'hyperliquid' : undefined),
        );
        if (testnet && exchanges.some((e) => e !== 'hyperliquid')) {
          throw new Error('This Testnet server supports only Hyperliquid');
        }
        return { assets: parseAssets(get('assets')), exchanges };
      };
      const oneAsset = () => {
        const assets = parseAssets(get('asset') ?? 'PEPE');
        if (assets.length !== 1 || !assets[0])
          throw new Error('Select one asset');
        return assets[0];
      };
      switch (url.pathname) {
        case '/api/coins':
          operation = async () => ({
            coins: MEME_COINS.map((c) => ({
              ...c,
              hyperliquidSymbol: HYPERLIQUID_BUNDLES.get(c.asset) ?? c.asset,
            })),
            exchanges: EXCHANGES,
          });
          break;
        case '/api/prices': {
          const selected = selection();
          const sort = parseSort(get('sort'));
          operation = async () => {
            const snapshot = await cached(selected);
            return {
              ...snapshot,
              summaries: sortSummaries(snapshot.summaries, sort),
            };
          };
          csvConvert = (data) => {
            if (!isSnapshot(data)) throw new Error('Invalid snapshot');
            return marketCsv(data);
          };
          break;
        }
        case '/api/perpetuals': {
          const assets = parseAssets(get('assets'));
          operation = async () =>
            perpetuals(await cached({ assets, exchanges: ['hyperliquid'] }));
          break;
        }
        case '/api/history': {
          const asset = oneAsset();
          const interval = parseInterval(get('interval'));
          const count = numberOption(get('count'), 30, 'count', 1, 500, true);
          operation = () => getMemeCoinHistory(asset, interval, count, testnet);
          csvConvert = (data) => {
            if (!record(data) || !Array.isArray(data.candles))
              throw new Error('Invalid history');
            return toCsv(data.candles as Record<string, Scalar>[]);
          };
          break;
        }
        case '/api/depth': {
          const asset = oneAsset();
          const selected = selection();
          const amount = numberOption(get('amount'), 1000, 'amount', 0.01, 1e9);
          const band = numberOption(get('band'), 50, 'band', 1, 5000);
          operation = () =>
            getMemeCoinDepth(asset, selected.exchanges, amount, band, testnet);
          break;
        }
        case '/api/value': {
          const holdings = parseHoldings(get('holdings') ?? '');
          const selected = selection();
          selected.assets = parseAssets(holdings.map((h) => h.asset).join(','));
          operation = async () =>
            valueHoldings(await cached(selected), holdings);
          break;
        }
        default:
          json(404, { error: 'Unknown route' });
          return;
      }
    } catch (error) {
      json(400, { error: errorMessage(error) });
      return;
    }
    try {
      const data = await operation();
      if (format === 'csv' && csvConvert) {
        response.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Cache-Control': 'no-store',
          ...(record(data) && data.partial === true
            ? { 'X-Partial-Data': 'true' }
            : {}),
        });
        response.end(csvConvert(data));
      } else {
        json(200, data);
      }
    } catch (error) {
      json(502, { error: errorMessage(error) });
    }
  });
}

const help = [
  'Meme coin API: public market data from 10 exchanges',
  '',
  'Usage: node crypto-meme-coin-api.mts <command> [options]',
  '',
  'Commands:',
  '  coins                  List the default meme coins and Hyperliquid symbols',
  '  prices                 Read prices and volume (default command)',
  '  perpetuals             Read Hyperliquid funding, open interest and mark prices',
  '  history                Read Hyperliquid candles normalised to one token',
  '  depth                  Compare order books and estimate fills',
  '  value --holdings ...   Value token quantities, for example DOGE:100,PEPE:1000000',
  '  diff <before> <after>  Compare two saved JSON snapshots',
  '  watch                  Repeat price requests',
  '  serve                  Start a local HTTP server',
  '',
  'Options:',
  '  --assets <list>        Comma-separated tickers',
  '  --asset <ticker>       One ticker for history or depth (default PEPE)',
  '  --exchanges <list>     ' + EXCHANGES.join(','),
  '  --sort <field>         ' + SORTS.join(','),
  '  --format <format>      json, csv or table',
  '  --out <file>           Create a .json or .csv file; does not overwrite files',
  '  --interval <interval>  History interval: ' +
    Object.keys(INTERVALS).join(', '),
  '  --count <number>       Number of candles or watch iterations',
  '  --amount <number>      Estimated order value in quote currency (default 1000)',
  '  --band <bps>           Depth band in basis points (default 50)',
  '  --seconds <number>     Watch interval in seconds (default 30)',
  '  --threshold <percent>  Report watch changes since the initial snapshot',
  '  --port <number>        Local server port (default 3000)',
  '  --testnet              Use Hyperliquid Testnet with --exchanges hyperliquid',
  '  --help                 Show this help',
].join('\n');

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    strict: true,
    options: {
      assets: { type: 'string' },
      asset: { type: 'string' },
      exchanges: { type: 'string' },
      sort: { type: 'string' },
      format: { type: 'string' },
      out: { type: 'string' },
      interval: { type: 'string' },
      count: { type: 'string' },
      amount: { type: 'string' },
      band: { type: 'string' },
      holdings: { type: 'string' },
      seconds: { type: 'string' },
      threshold: { type: 'string' },
      port: { type: 'string' },
      testnet: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    console.log(help);
    return;
  }
  const command = positionals[0] ?? 'prices';
  const common = ['format', 'out'];
  const allowed: Record<string, string[]> = {
    coins: ['format'],
    prices: ['assets', 'exchanges', 'sort', 'testnet', ...common],
    perpetuals: ['assets', 'exchanges', 'format', 'out', 'testnet'],
    history: ['asset', 'interval', 'count', 'testnet', ...common],
    depth: ['asset', 'exchanges', 'amount', 'band', 'testnet', ...common],
    value: ['holdings', 'exchanges', 'testnet', ...common],
    diff: common,
    watch: [
      'assets',
      'exchanges',
      'sort',
      'seconds',
      'count',
      'threshold',
      'format',
      'testnet',
    ],
    serve: ['port', 'testnet'],
  };
  if (!Object.hasOwn(allowed, command))
    throw new Error('Unknown command: ' + command);
  for (const key of Object.keys(values)) {
    if (!allowed[command]?.includes(key)) {
      throw new Error('--' + key + ' is not supported by ' + command);
    }
  }
  if (command === 'diff') {
    if (positionals.length !== 3)
      throw new Error('Usage: diff <before.json> <after.json>');
  } else if (positionals.length > 1) {
    throw new Error('Unexpected arguments: ' + positionals.slice(1).join(' '));
  }

  const testnet = values.testnet ?? false;
  const format = values.format ?? (command === 'prices' ? 'table' : 'json');
  if (!['json', 'csv', 'table'].includes(format)) {
    throw new Error('Format must be json, csv or table');
  }
  if (values.out !== undefined) {
    if (!/\.(json|csv)$/i.test(values.out))
      throw new Error('--out must end in .json or .csv');
    try {
      await access(values.out);
      throw new Error('File already exists: ' + values.out);
    } catch (error) {
      if (!record(error) || error.code !== 'ENOENT') throw error;
    }
  }

  const render = (
    data: unknown,
    outputFormat: string,
    rows?: () => Record<string, Scalar>[],
  ): string => {
    if (outputFormat === 'json') return JSON.stringify(data, null, 2);
    if (!rows) throw new Error(command + ' supports --format json');
    return toCsv(rows());
  };

  const output = async (
    data: unknown,
    rows?: () => Record<string, Scalar>[],
  ) => {
    if (values.out) {
      const fileFormat = values.out.toLowerCase().endsWith('.csv')
        ? 'csv'
        : 'json';
      const text = render(data, fileFormat, rows);
      await writeFile(values.out, text.endsWith('\n') ? text : text + '\n', {
        flag: 'wx',
      });
    }
    if (format === 'table') {
      if (command === 'prices' && isSnapshot(data)) {
        printSummary(data as Snapshot);
        return;
      }
      if (!rows) throw new Error(command + ' supports --format json');
      console.table(rows());
    } else {
      console.log(render(data, format, rows).trimEnd());
    }
  };

  const oneAsset = () => {
    const assets = parseAssets(values.asset ?? 'PEPE');
    if (assets.length !== 1 || !assets[0])
      throw new Error('--asset accepts one ticker');
    return assets[0];
  };
  const selection = (): Selection => ({
    assets: parseAssets(values.assets),
    exchanges: parseExchanges(
      values.exchanges ?? (testnet ? 'hyperliquid' : undefined),
    ),
  });
  const reportFailures = (failures: Failure[]) => {
    for (const f of failures) console.error(f.exchange + ': ' + f.error);
    if (failures.length) process.exitCode = 2;
  };

  // Validate output formats before making network requests.
  const jsonOnly = ['diff', 'value'];
  if (
    jsonOnly.includes(command) &&
    (format !== 'json' || values.out?.toLowerCase().endsWith('.csv'))
  ) {
    throw new Error(command + ' supports JSON output only');
  }
  if (command === 'watch' && format === 'csv') {
    throw new Error('watch supports table or json output');
  }

  switch (command) {
    case 'coins': {
      const rows = MEME_COINS.map((c) => ({
        asset: c.asset,
        name: c.name,
        hyperliquidSymbol: HYPERLIQUID_BUNDLES.get(c.asset) ?? c.asset,
        hyperliquidMultiplier: HYPERLIQUID_BUNDLES.has(c.asset) ? 1000 : 1,
      }));
      await output({ coins: rows, exchanges: EXCHANGES }, () => rows);
      break;
    }
    case 'prices': {
      const sort = parseSort(values.sort);
      const snapshot = await getMemeCoinSnapshot(selection(), testnet);
      snapshot.summaries = sortSummaries(snapshot.summaries, sort);
      await output(snapshot, () => snapshotRows(snapshot));
      reportFailures(snapshot.failures);
      break;
    }
    case 'perpetuals': {
      const exchanges = parseExchanges(values.exchanges ?? 'hyperliquid');
      if (exchanges.length !== 1 || exchanges[0] !== 'hyperliquid') {
        throw new Error('perpetuals supports only --exchanges hyperliquid');
      }
      const snapshot = await getMemeCoinSnapshot(
        { assets: parseAssets(values.assets), exchanges },
        testnet,
      );
      await output(perpetuals(snapshot), () => snapshotRows(snapshot));
      reportFailures(snapshot.failures);
      break;
    }
    case 'watch': {
      const selected = selection();
      const sort = parseSort(values.sort);
      const seconds = numberOption(values.seconds, 30, 'seconds', 10, 3600);
      const count = numberOption(values.count, 10, 'count', 1, 10000, true);
      const threshold =
        values.threshold === undefined
          ? undefined
          : numberOption(values.threshold, 0, 'threshold', 0, 10000);
      const controller = new AbortController();
      const stop = () => controller.abort();
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
      const baseline = new Map<string, number>();
      try {
        for (let i = 0; i < count && !controller.signal.aborted; i++) {
          const snapshot = await getMemeCoinSnapshot(selected, testnet);
          snapshot.summaries = sortSummaries(snapshot.summaries, sort);
          const alerts: {
            asset: string;
            from: number;
            to: number;
            changePercent: number;
          }[] = [];
          for (const s of snapshot.summaries) {
            if (s.medianPrice === null) continue;
            const initial = baseline.get(s.asset);
            if (initial === undefined) baseline.set(s.asset, s.medianPrice);
            else if (threshold !== undefined) {
              const changePercent = ((s.medianPrice - initial) / initial) * 100;
              if (Math.abs(changePercent) >= threshold) {
                alerts.push({
                  asset: s.asset,
                  from: initial,
                  to: s.medianPrice,
                  changePercent,
                });
              }
            }
          }
          if (format === 'json') {
            console.log(JSON.stringify({ ...snapshot, alerts }));
          } else {
            console.log(snapshot.completedAt);
            printSummary(snapshot);
            for (const alert of alerts) {
              console.log(
                alert.asset +
                  ' changed by ' +
                  alert.changePercent.toFixed(2) +
                  '% since its first observed price',
              );
            }
          }
          reportFailures(snapshot.failures);
          if (i + 1 < count) {
            try {
              await sleep(seconds * 1000, undefined, {
                signal: controller.signal,
              });
            } catch (error) {
              if (!controller.signal.aborted) throw error;
            }
          }
        }
      } finally {
        process.removeListener('SIGINT', stop);
        process.removeListener('SIGTERM', stop);
      }
      break;
    }
    case 'history': {
      const history = await getMemeCoinHistory(
        oneAsset(),
        parseInterval(values.interval),
        numberOption(values.count, 30, 'count', 1, 500, true),
        testnet,
      );
      await output(history, () => history.candles);
      break;
    }
    case 'depth': {
      const depth = await getMemeCoinDepth(
        oneAsset(),
        selection().exchanges,
        numberOption(values.amount, 1000, 'amount', 0.01, 1e9),
        numberOption(values.band, 50, 'band', 1, 5000),
        testnet,
      );
      await output(depth, () =>
        depth.books.map((b) => ({
          asset: b.asset,
          exchange: b.exchange,
          symbol: b.symbol,
          quote: b.quote,
          bestBid: b.bestBid,
          bestAsk: b.bestAsk,
          spreadBps: b.spreadBps,
          bidDepth: b.bidDepth,
          askDepth: b.askDepth,
          bandCovered: b.bandCovered,
          buyAveragePrice: b.buy.averagePrice,
          buyUnspent: b.buy.unspent,
          sellAveragePrice: b.sell.averagePrice,
          sellUnsoldTokens: b.sell.unsold,
        })),
      );
      reportFailures(depth.failures);
      break;
    }
    case 'value': {
      if (!values.holdings)
        throw new Error('Pass --holdings DOGE:100,PEPE:1000000');
      const holdings = parseHoldings(values.holdings);
      const snapshot = await getMemeCoinSnapshot(
        {
          assets: holdings.map((h) => h.asset),
          exchanges: selection().exchanges,
        },
        testnet,
      );
      await output(valueHoldings(snapshot, holdings));
      reportFailures(snapshot.failures);
      break;
    }
    case 'diff': {
      const before = positionals[1];
      const after = positionals[2];
      if (!before || !after)
        throw new Error('Usage: diff <before.json> <after.json>');
      const [a, b] = await Promise.all([
        readSnapshot(before),
        readSnapshot(after),
      ]);
      await output(compareSnapshots(a, b));
      break;
    }
    case 'serve': {
      const port = numberOption(values.port, 3000, 'port', 1, 65535, true);
      const server = createMemeCoinServer(testnet);
      server.on('error', (error) => {
        console.error(error.message);
        process.exitCode = 1;
      });
      server.listen(port, '127.0.0.1', () => {
        console.error('Meme coin API listening on http://127.0.0.1:' + port);
      });
      const stop = () => {
        server.close();
        server.closeAllConnections();
      };
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
      break;
    }
  }
}

function printSummary(snapshot: Snapshot): void {
  console.table(
    snapshot.summaries.map((s) => ({
      asset: s.asset,
      exchanges: s.exchangeCount,
      'price per token': priceText(s.medianPrice),
      '24h %': fixed(s.medianChange24hPercent),
      hyperliquid: priceText(s.hyperliquidPerpetualPrice),
      'HL vs spot bps': fixed(s.hyperliquidDifferenceBps),
      'spot volume': fixed(s.spotQuoteVolume24h, 0),
    })),
  );
}

export {
  createMemeCoinServer,
  getMemeCoinSnapshot,
  getMemeCoinHistory,
  getMemeCoinDepth,
  parseAssets,
  parseExchanges,
  parseHoldings,
  valueHoldings,
  compareSnapshots,
};
export type { Exchange, Market, Snapshot, Summary };

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().catch((error: unknown) => {
    console.error(errorMessage(error));
    process.exitCode = 1;
  });
}
