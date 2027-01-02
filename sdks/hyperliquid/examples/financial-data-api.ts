import { pathToFileURL } from 'node:url';
import { writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { parseArgs } from 'node:util';
import {
  RestClient as HyperliquidClient,
  WebsocketClient,
  DefaultLogger,
  type GetCandlesRequest,
  type PerpAssetContext,
  type PerpMeta,
  type WebsocketSubscription,
} from '@siebly/hyperliquid-api';
import { MainClient as BinanceClient, type KlinesParams } from 'binance';
import { RestClientV5 as BybitClient, type GetKlineParamsV5 } from 'bybit-api';
import { RestClient as OkxClient, type CandleRequest } from 'okx-api';
import {
  RestClientV2 as BitgetClient,
  RestClientV3 as BitgetMetadataClient,
  type SpotCandlesRequestV2,
  type GetCandlesRequestV3,
  type GetOrderBookRequestV3,
} from 'bitget-api';
import {
  SpotClient as KucoinClient,
  type GetSpotKlinesRequest,
} from 'kucoin-api';
import { RestClient as GateClient, type GetSpotCandlesReq } from 'gateio-api';
import {
  CBAdvancedTradeClient as CoinbaseClient,
  type GetAdvTradePublicProductCandlesRequest,
} from 'coinbase-api';
import {
  SpotClient as KrakenClient,
  type SpotGetOHLCParams,
} from '@siebly/kraken-api';

import type { SpotOrderBookParams } from 'binance';
import type { GetOrderbookParamsV5 } from 'bybit-api';
import type { GetSpotOrderBookReq } from 'gateio-api';
import type { SpotGetOrderBookParams } from '@siebly/kraken-api';
import {
  SpotClient as HtxSpotClient,
  type SpotGetDepthReq,
  type SpotGetKlineReq,
} from '@siebly/htx-api';
import { createServer, type ServerResponse } from 'node:http';
import { resolve } from 'node:path';

export const EXCHANGES = [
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
const INTERVAL_MS = {
  '1m': 60_000,
  '5m': 300_000,
  '15m': 900_000,
  '1h': 3_600_000,
  '1d': 86_400_000,
};
type Interval = keyof typeof INTERVAL_MS;

export type Exchange = (typeof EXCHANGES)[number];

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
  symbol: string;
  interval: Interval;
}

type Mapping<T> = Record<Interval, T>;

const BYBIT_INTERVALS: Mapping<GetKlineParamsV5['interval']> = {
  '1m': '1',
  '5m': '5',
  '15m': '15',
  '1h': '60',
  '1d': 'D',
};
const OKX_INTERVALS: Mapping<NonNullable<CandleRequest['bar']>> = {
  '1m': '1m',
  '5m': '5m',
  '15m': '15m',
  '1h': '1H',
  '1d': '1Dutc',
};
const BITGET_INTERVALS: Mapping<SpotCandlesRequestV2['granularity']> = {
  '1m': '1min',
  '5m': '5min',
  '15m': '15min',
  '1h': '1h',
  '1d': '1Dutc',
};
const KUCOIN_INTERVALS: Mapping<GetSpotKlinesRequest['type']> = {
  '1m': '1min',
  '5m': '5min',
  '15m': '15min',
  '1h': '1hour',
  '1d': '1day',
};
const COINBASE_INTERVALS: Mapping<
  GetAdvTradePublicProductCandlesRequest['granularity']
> = {
  '1m': 'ONE_MINUTE',
  '5m': 'FIVE_MINUTE',
  '15m': 'FIFTEEN_MINUTE',
  '1h': 'ONE_HOUR',
  '1d': 'ONE_DAY',
};
const KRAKEN_INTERVALS: Mapping<NonNullable<SpotGetOHLCParams['interval']>> = {
  '1m': 1,
  '5m': 5,
  '15m': 15,
  '1h': 60,
  '1d': 1440,
};
const HTX_INTERVALS: Mapping<NonNullable<SpotGetKlineReq['period']>> = {
  '1m': '1min',
  '5m': '5min',
  '15m': '15min',
  '1h': '60min',
  '1d': '1day',
};

const BITGET_STOCK_INTERVALS: Mapping<GetCandlesRequestV3['interval']> = {
  '1m': '1m',
  '5m': '5m',
  '15m': '15m',
  '1h': '1H',
  '1d': '1D',
};
const isBitgetStock = (symbol: string): boolean =>
  ['RNVDAUSDT', 'RTSLAUSDT', 'RAAPLUSDT'].includes(symbol);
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
      value === '' ||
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

export const CATEGORIES = [
  'crypto',
  'commodities',
  'forex',
  'stocks',
  'indices',
] as const;
export type Category = (typeof CATEGORIES)[number];
type Centralised = Exclude<Exchange, 'hyperliquid'>;
export type InstrumentKind =
  | 'cryptocurrency'
  | 'perpetual'
  | 'gold-backed token'
  | 'tokenised stock'
  | 'currency market';

interface TokenMapping {
  exchanges: readonly Centralised[];
  bases: readonly string[];
  kind: InstrumentKind;
}
interface Definition {
  name: string;
  category: Category;
  hyperliquid: readonly string[];
  tokens?: readonly TokenMapping[];
  forex?: { currency: string; quote: string };
}

const CENTRALISED: readonly Centralised[] = EXCHANGES.filter(
  (e): e is Centralised => e !== 'hyperliquid',
);

function stock(ticker: 'NVDA' | 'TSLA' | 'AAPL', name: string): Definition {
  return {
    name,
    category: 'stocks',
    hyperliquid: [ticker],
    tokens: [
      {
        exchanges: ['bybit', 'kucoin', 'gateio'],
        bases: [ticker + 'X'],
        kind: 'tokenised stock',
      },
      {
        exchanges: ['binance'],
        bases: [ticker + 'B'],
        kind: 'tokenised stock',
      },
      { exchanges: ['okx'], bases: ['X' + ticker], kind: 'tokenised stock' },
      {
        exchanges: ['kucoin', 'gateio'],
        bases: [ticker + 'ON'],
        kind: 'tokenised stock',
      },
      { exchanges: ['bitget'], bases: ['R' + ticker], kind: 'tokenised stock' },
    ],
  };
}
function crypto(ticker: string, name: string): Definition {
  return {
    name,
    category: 'crypto',
    hyperliquid: [ticker],
    tokens: [
      { exchanges: CENTRALISED, bases: [ticker], kind: 'cryptocurrency' },
    ],
  };
}
function forex(
  currency: string,
  name: string,
  quote: string = currency === 'JPY' ? 'JPY' : 'USD',
): Definition {
  return {
    name,
    category: 'forex',
    hyperliquid: [currency],
    forex: { currency, quote },
  };
}

export const INSTRUMENTS = {
  BTC: crypto('BTC', 'Bitcoin'),
  ETH: crypto('ETH', 'Ether'),
  SOL: crypto('SOL', 'Solana'),
  HYPE: crypto('HYPE', 'Hyperliquid'),
  GOLD: {
    name: 'Gold',
    category: 'commodities',
    hyperliquid: ['GOLD'],
    tokens: [
      {
        exchanges: CENTRALISED,
        bases: ['PAXG', 'XAUT'],
        kind: 'gold-backed token',
      },
    ],
  },
  SILVER: { name: 'Silver', category: 'commodities', hyperliquid: ['SILVER'] },
  OIL: { name: 'WTI crude oil', category: 'commodities', hyperliquid: ['CL'] },
  BRENT: {
    name: 'Brent crude oil',
    category: 'commodities',
    hyperliquid: ['BRENTOIL'],
  },
  EURUSD: forex('EUR', 'Euro'),
  GBPUSD: forex('GBP', 'Pound sterling'),
  USDJPY: forex('JPY', 'Japanese yen'),
  AUDUSD: forex('AUD', 'Australian dollar'),
  NVDA: stock('NVDA', 'NVIDIA'),
  TSLA: stock('TSLA', 'Tesla'),
  AAPL: stock('AAPL', 'Apple'),
  SP500: { name: 'S&P 500', category: 'indices', hyperliquid: ['SP500'] },
} satisfies Record<string, Definition>;

export type Instrument = keyof typeof INSTRUMENTS;
const instrumentIds = Object.keys(INSTRUMENTS) as Instrument[];

export interface FinancialMarket {
  id: string;
  instrument: Instrument;
  name: string;
  category: Category;
  exchange: Exchange;
  symbol: string;
  base: string;
  quote: string;
  priceUnit: string;
  market: 'spot' | 'perpetual';
  kind: InstrumentKind;
  inverted: boolean;
}

interface SpotMarket {
  symbol: string;
  base: string;
  quote: string;
  active: boolean;
}
interface Failure {
  exchange: Exchange;
  market?: string;
  error: string;
}
interface Catalogue {
  markets: FinancialMarket[];
  errors: Failure[];
}
export class FinancialInputError extends Error {}
function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new FinancialInputError(message);
}
function finite(value: string | number | null | undefined): number | null {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}
function list(value: string): string[] {
  const result = [
    ...new Set(
      value
        .split(',')
        .map((v) => v.trim())
        .filter(Boolean),
    ),
  ];
  check(result.length > 0, 'Provide at least one value');
  return result;
}
function isExchange(value: string): value is Exchange {
  return (EXCHANGES as readonly string[]).includes(value);
}
function isInstrument(value: string): value is Instrument {
  return Object.hasOwn(INSTRUMENTS, value);
}
function isCategory(value: string): value is Category {
  return (CATEGORIES as readonly string[]).includes(value);
}
function integer(
  value: string | undefined,
  fallback: number,
  min: number,
  max: number,
  name: string,
): number {
  const n = value === undefined ? fallback : Number(value);
  check(
    /^\d+$/.test(value ?? String(fallback)) &&
      Number.isInteger(n) &&
      n >= min &&
      n <= max,
    name + ' must be an integer from ' + min + ' to ' + max,
  );
  return n;
}

export interface FinancialOptions {
  exchanges?: readonly Exchange[];
  testnet?: boolean;
}
export interface FinancialFilter {
  instruments?: readonly string[];
  category?: string;
}

const DOLLAR = new Set(['USD', 'USDT', 'USDC']);
const quotePriority = ['USDT', 'USD', 'USDC', 'EUR', 'GBP', 'JPY', 'AUD'];
const dollarQuotePriority = (exchange: Exchange, quote: string): number =>
  (exchange === 'coinbase' || exchange === 'kraken'
    ? ['USD', 'USDC', 'USDT']
    : quotePriority
  ).indexOf(quote);

function marketId(exchange: Exchange, symbol: string): string {
  return exchange + ':' + symbol;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error !== null && typeof error === 'object') {
    if (
      'body' in error &&
      error.body !== null &&
      typeof error.body === 'object'
    ) {
      const body = error.body;
      if ('msg' in body && typeof body.msg === 'string') return body.msg;
      if ('message' in body && typeof body.message === 'string')
        return body.message;
    }
    if ('message' in error && typeof error.message === 'string')
      return error.message;
  }
  return String(error);
}

export function createFinancialData(options: FinancialOptions = {}) {
  const testnet = options.testnet ?? false;
  const selected = [
    ...new Set(
      options.exchanges ?? (testnet ? ['hyperliquid' as const] : EXCHANGES),
    ),
  ];
  check(
    selected.length > 0 && selected.every(isExchange),
    'Select valid exchanges',
  );
  check(
    !testnet || selected.every((e) => e === 'hyperliquid'),
    'Testnet mode supports Hyperliquid only',
  );

  const hyperliquid = new HyperliquidClient({ testnet });
  const binance = new BinanceClient();
  const bybit = new BybitClient();
  const okx = new OkxClient();
  const bitget = new BitgetClient();
  const kucoin = new KucoinClient();
  const gateio = new GateClient();
  const coinbase = new CoinbaseClient();
  const kraken = new KrakenClient();
  const htx = new HtxSpotClient();

  interface Window {
    start: number;
    end: number;
  }

  const sec = (ms: number): number => Math.floor(ms / 1000);

  async function requestWindow(s: Series, w: Window): Promise<Candle[]> {
    const { exchange, symbol: native, interval } = s;
    const limit = Math.ceil((w.end - w.start) / INTERVAL_MS[interval]);
    const last = w.end - 1;

    switch (exchange) {
      case 'hyperliquid': {
        const params: GetCandlesRequest = {
          coin: native,
          interval,
          startTime: w.start,
          endTime: last,
        };
        const rows = await hyperliquid.getCandles(params);
        return rowsOrThrow(rows, exchange).map((k) =>
          candle(s, native, k.t, k.o, k.h, k.l, k.c, k.v),
        );
      }
      case 'binance': {
        const params: KlinesParams = {
          symbol: native,
          interval,
          startTime: w.start,
          endTime: last,
          limit,
        };
        const rows = await binance.getKlines(params);
        return rowsOrThrow(rows, exchange).map((k) =>
          candle(s, native, k[0], k[1], k[2], k[3], k[4], k[5]),
        );
      }
      case 'bybit': {
        const params: GetKlineParamsV5 = {
          category: 'spot',
          symbol: native,
          interval: BYBIT_INTERVALS[interval],
          start: w.start,
          end: last,
          limit,
        };
        const res = await bybit.getKline(params);
        return rowsOrThrow(res.result?.list, exchange).map((k) =>
          candle(s, native, Number(k[0]), k[1], k[2], k[3], k[4], k[5]),
        );
      }
      case 'okx': {
        const params: CandleRequest = {
          instId: native,
          bar: OKX_INTERVALS[interval],
          before: String(w.start - 1),
          after: String(w.end),
          limit: String(limit),
        };
        if (w.start === 0) delete params.before;
        const rows = await okx.getHistoricCandles(params);
        return rowsOrThrow(rows, exchange).map((k) =>
          candle(s, native, Number(k[0]), k[1], k[2], k[3], k[4], k[5]),
        );
      }
      case 'bitget': {
        if (isBitgetStock(native)) {
          const params: GetCandlesRequestV3 = {
            category: 'SPOT',
            symbol: native,
            interval: BITGET_STOCK_INTERVALS[interval],
            startTime: String(w.start),
            endTime: String(last),
            limit: String(Math.min(100, limit + 1)),
          };
          const res = await bitgetMetadata.getCandles(params);
          if (res.code !== '00000') throw new Error(res.msg);
          return rowsOrThrow(res.data, exchange).map((k) =>
            candle(s, native, Number(k[0]), k[1], k[2], k[3], k[4], k[5]),
          );
        }
        const params: SpotCandlesRequestV2 = {
          symbol: native,
          granularity: BITGET_INTERVALS[interval],
          startTime: String(w.start - 1),
          endTime: String(last),
          limit: String(limit),
        };
        const rows = (await bitget.getSpotCandles(params)).data;
        return rowsOrThrow(rows, exchange).map((k) =>
          candle(s, native, Number(k[0]), k[1], k[2], k[3], k[4], k[5]),
        );
      }
      case 'kucoin': {
        const params: GetSpotKlinesRequest = {
          symbol: native,
          type: KUCOIN_INTERVALS[interval],
          startAt: sec(w.start),
          endAt: sec(last),
        };
        const res = await kucoin.getKlines(params);
        return rowsOrThrow(res.data, exchange).map((k) =>
          candle(s, native, Number(k[0]) * 1000, k[1], k[3], k[4], k[2], k[5]),
        );
      }
      case 'gateio': {
        const symbol = native;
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
      case 'coinbase': {
        const symbol = native;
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
      case 'kraken': {
        const symbol = native;
        const params: SpotGetOHLCParams = {
          pair: symbol,
          interval: KRAKEN_INTERVALS[interval],
          since: Math.max(0, sec(w.start) - 1),
        };
        const res = await kraken.getCandles(params);
        const key = Object.keys(res.result ?? {}).find((k) => k !== 'last');
        if (!key) return [];
        const rows = res.result[key];
        if (!Array.isArray(rows))
          throw new Error('kraken returned an invalid candle response');
        return rows.map((k) =>
          candle(s, symbol, Number(k[0]) * 1000, k[1], k[2], k[3], k[4], k[6]),
        );
      }
      case 'htx': {
        const params: SpotGetKlineReq = {
          symbol: native,
          period: HTX_INTERVALS[interval],
          size: Math.min(2000, limit + 1),
        };
        const res = await htx.getKlines(params);
        return rowsOrThrow(res.data, exchange).map((k) =>
          candle(
            s,
            native,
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
            () => reject(new Error(`${exchange} request timed out`)),
            20_000,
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
    quote: string;
    market: 'spot' | 'perpetual';
    receivedAt: string;
    exchangeTime: string | null;
    bids: Level[];
    asks: Level[];
  }

  type RawBook = Omit<Book, 'exchange' | 'receivedAt' | 'exchangeTime'> & {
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
    m: FinancialMarket,
    depth: number,
  ): Promise<RawBook> {
    const { exchange, symbol: native } = m;
    const original = { quote: m.quote, market: m.market };
    const asset = native;
    switch (exchange) {
      case 'hyperliquid': {
        const response = required(
          await hyperliquid.getOrderBook({ coin: asset }),
          exchange,
        );
        const [bids, asks] = response.levels;
        return {
          symbol: asset,
          ...original,
          time: response.time,
          bids: bids.map((l) => level(l.px, l.sz)),
          asks: asks.map((l) => level(l.px, l.sz)),
        };
      }
      case 'binance': {
        const symbol = native;
        const params: SpotOrderBookParams = { symbol, limit: depth };
        const book = await binance.getOrderBook(params);
        return {
          ...original,
          symbol,
          bids: pairs(book.bids),
          asks: pairs(book.asks),
        };
      }
      case 'bybit': {
        const symbol = native;
        const params: GetOrderbookParamsV5 = {
          category: 'spot',
          symbol,
          limit: depth,
        };
        const res = await bybit.getOrderbook(params);
        if (res.retCode !== 0) throw new Error(res.retMsg);
        return {
          ...original,
          symbol,
          time: res.result.ts,
          bids: pairs(res.result.b),
          asks: pairs(res.result.a),
        };
      }
      case 'okx': {
        const symbol = native;
        const [book] = await okx.getOrderBook({
          instId: symbol,
          sz: String(depth),
        });
        const data = required(book, exchange);
        return {
          ...original,
          symbol,
          time: data.ts,
          bids: pairs(data.bids),
          asks: pairs(data.asks),
        };
      }
      case 'bitget': {
        if (m.kind === 'tokenised stock') {
          const params: GetOrderBookRequestV3 = {
            category: 'SPOT',
            symbol: native,
            limit: String(depth),
          };
          const res = await bitgetMetadata.getOrderBook(params);
          if (res.code !== '00000') throw new Error(res.msg);
          const book = required(res.data, exchange);
          return {
            ...original,
            symbol: native,
            time: book.ts,
            bids: pairs(book.b as string[][]),
            asks: pairs(book.a as string[][]),
          };
        }
        const symbol = native;
        const res = await bitget.getSpotOrderBookDepth({
          symbol,
          type: 'step0',
          limit: String(depth),
        });
        const book = required(res.data, exchange);
        return {
          ...original,
          symbol,
          time: book.ts,
          bids: pairs(book.bids),
          asks: pairs(book.asks),
        };
      }
      case 'kucoin': {
        const symbol = native;
        const res = await kucoin.getOrderBookLevel100({ symbol });
        const book = required(res.data, exchange);
        return {
          ...original,
          symbol,
          time: book.time,
          bids: pairs(book.bids),
          asks: pairs(book.asks),
        };
      }
      case 'gateio': {
        const symbol = native;
        const params: GetSpotOrderBookReq = {
          currency_pair: symbol,
          limit: depth,
        };
        const book = await gateio.getSpotOrderBook(params);
        return {
          ...original,
          symbol,
          time: book.update,
          bids: pairs(book.bids),
          asks: pairs(book.asks),
        };
      }
      case 'coinbase': {
        const symbol = native;
        const { pricebook } = await coinbase.getPublicProductBook({
          product_id: symbol,
          limit: depth,
        });
        return {
          symbol,
          ...original,
          time: pricebook.time,
          bids: pricebook.bids.map((l) => level(l.price, l.size)),
          asks: pricebook.asks.map((l) => level(l.price, l.size)),
        };
      }
      case 'kraken': {
        const pair = native;
        const params: SpotGetOrderBookParams = { pair, count: depth };
        const res = await kraken.getOrderBook(params);
        const [entry] = Object.entries(res.result);
        const [symbol, book] = required(entry, exchange);
        return {
          symbol,
          ...original,
          bids: pairs(book.bids),
          asks: pairs(book.asks),
        };
      }
      case 'htx': {
        const symbol = native;
        const params: SpotGetDepthReq = {
          symbol,
          type: 'step0',
          depth: [5, 10, 20, 30].find((n) => n >= depth),
        };
        const res = await htx.getMarketDepth(params);
        const book = required(res.tick, exchange);
        return {
          ...original,
          symbol,
          time: book.ts,
          bids: pairs(book.bids),
          asks: pairs(book.asks),
        };
      }
    }
  }

  async function fetchBook(m: FinancialMarket, depth = 5): Promise<Book> {
    const { exchange } = m;
    const { time, ...raw } = await requestBook(m, depth);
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
      throw new Error('The order book has an empty side');
    let exchangeTime: string | null = null;
    if (time !== undefined && time !== '') {
      const date = new Date(
        typeof time === 'string' && /^\d+$/.test(time) ? Number(time) : time,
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

  const krakenAssets: Readonly<Record<string, string>> = {
    XXBT: 'BTC',
    XBT: 'BTC',
    XETH: 'ETH',
    XXDG: 'DOGE',
    XDG: 'DOGE',
    XLTC: 'LTC',
    XXRP: 'XRP',
    XXLM: 'XLM',
    XZEC: 'ZEC',
    XETC: 'ETC',
    XXMR: 'XMR',
    XMLN: 'MLN',
    ZUSD: 'USD',
    ZEUR: 'EUR',
    ZGBP: 'GBP',
    ZJPY: 'JPY',
    ZCAD: 'CAD',
    ZAUD: 'AUD',
  };

  function krakenAsset(value: string): string {
    return krakenAssets[value] ?? value;
  }

  const bitgetMetadata = new BitgetMetadataClient();
  const cache = new Map<string, { expires: number; value: Promise<unknown> }>();
  function cached<T>(
    key: string,
    seconds: number,
    load: () => Promise<T>,
  ): Promise<T> {
    const now = Date.now();
    const hit = cache.get(key);
    if (hit && hit.expires > now) return hit.value as Promise<T>;
    for (const [k, entry] of cache) if (entry.expires <= now) cache.delete(k);
    if (cache.size >= 500) {
      const first = cache.keys().next().value;
      if (first !== undefined) cache.delete(first);
    }
    const value = load().catch((error: unknown) => {
      if (cache.get(key)?.value === value) cache.delete(key);
      throw error;
    });
    cache.set(key, { expires: now + seconds * 1000, value });
    return value;
  }

  let active = 0;
  const waiting: Array<() => void> = [];
  async function limited<T>(task: () => Promise<T>): Promise<T> {
    if (active >= 10) await new Promise<void>((done) => waiting.push(done));
    else active++;
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  }

  function centralised(
    exchange: Centralised,
    add: (m: SpotMarket) => void,
    rows: SpotMarket[],
  ): Promise<SpotMarket[]> {
    return (async () => {
      switch (exchange) {
        case 'binance': {
          const info = await binance.getExchangeInfo();
          for (const s of info.symbols) {
            add({
              symbol: s.symbol,
              base: s.baseAsset,
              quote: s.quoteAsset,
              active: s.status === 'TRADING' && s.isSpotTradingAllowed,
            });
          }
          break;
        }
        case 'bybit': {
          const response = await bybit.getInstrumentsInfo({
            category: 'spot',
          });
          check(response.retCode === 0, response.retMsg);
          for (const s of response.result.list) {
            if (!('basePrecision' in s.lotSizeFilter)) {
              throw new Error('Unexpected Bybit instrument: ' + s.symbol);
            }
            add({
              symbol: s.symbol,
              base: s.baseCoin,
              quote: s.quoteCoin,
              active: s.status === 'Trading',
            });
          }
          break;
        }
        case 'okx': {
          const instruments = await okx.getInstruments({
            instType: 'SPOT',
          });
          for (const s of instruments) {
            add({
              symbol: s.instId,
              base: s.baseCcy,
              quote: s.quoteCcy,
              active: s.state === 'live',
            });
          }
          break;
        }
        case 'bitget': {
          const response = await bitgetMetadata.getInstruments({
            category: 'SPOT',
          });
          check(response.code === '00000', response.msg);
          for (const s of response.data)
            add({
              symbol: s.symbol,
              base: s.baseCoin,
              quote: s.quoteCoin,
              active: s.status === 'online',
            });
          break;
        }
        case 'kucoin': {
          const response = await kucoin.getSymbols();
          check(response.code === '200000', response.code);
          for (const s of response.data) {
            add({
              symbol: s.symbol,
              base: s.baseCurrency,
              quote: s.quoteCurrency,
              active: s.enableTrading,
            });
          }
          break;
        }
        case 'gateio': {
          const pairs = await gateio.getSpotCurrencyPairs();
          for (const s of pairs) {
            if (!s.id || !s.base || !s.quote)
              throw new Error('Gate.io returned an incomplete currency pair');
            add({
              symbol: s.id,
              base: s.base,
              quote: s.quote,
              active: s.trade_status === 'tradable',
            });
          }
          break;
        }
        case 'coinbase': {
          const response = await coinbase.getPublicProducts({
            product_type: 'SPOT',
            get_all_products: true,
          });
          if (
            response.num_products !== undefined &&
            response.num_products > response.products.length
          ) {
            throw new Error(
              'Coinbase returned an incomplete list of Spot products',
            );
          }
          for (const s of response.products) {
            let status: string = s.status;
            if (s.trading_disabled || s.is_disabled)
              status = s.status === 'online' ? 'disabled' : s.status;
            else if (s.cancel_only) status = 'cancel_only';
            else if (s.auction_mode) status = 'auction';
            else if (s.view_only) status = 'view_only';
            add({
              symbol: s.product_id,
              base: s.base_currency_id,
              quote: s.quote_currency_id,
              active: status === 'online',
            });
          }
          break;
        }
        case 'kraken': {
          const response = await kraken.getAssetPairs();
          check(response.error.length === 0, response.error.join(', '));
          for (const [key, s] of Object.entries(response.result)) {
            add({
              symbol: s.altname || key,
              base: krakenAsset(s.base),
              quote: krakenAsset(s.quote),
              active: s.status === 'online',
            });
          }
          break;
        }
        case 'htx': {
          const response = await htx.getTradingSymbols();
          check(
            response.status === 'ok',
            'HTX returned status ' + response.status,
          );
          for (const s of response.data) {
            add({
              symbol: s.sc,
              base: s.bc,
              quote: s.qc,
              active: s.state === 'online',
            });
          }
          break;
        }
      }
      return rows;
    })();
  }

  async function hyperliquidMarkets(): Promise<FinancialMarket[]> {
    const [categories, metadata, spot]: [
      Awaited<ReturnType<HyperliquidClient['getPerpCategories']>>,
      PerpMeta[],
      Awaited<ReturnType<HyperliquidClient['getSpotMetadata']>>,
    ] = await Promise.all([
      hyperliquid.getPerpCategories(),
      hyperliquid.getAllPerpMetadata(),
      hyperliquid.getSpotMetadata(),
    ]);
    const categoryByCoin = new Map(
      categories.map(([coin, category]) => [coin, category.toLowerCase()]),
    );
    const tokens = new Map(spot.tokens.map((t) => [t.index, t.name]));
    const result: FinancialMarket[] = [];
    metadata.forEach((meta, index) => {
      const collateral =
        tokens.get(meta.collateralToken) ?? 'token-' + meta.collateralToken;
      for (const asset of meta.universe) {
        if (asset.isDelisted) continue;
        const separator = asset.name.indexOf(':');
        const ticker =
          separator < 0 ? asset.name : asset.name.slice(separator + 1);
        const category = categoryByCoin.get(asset.name);
        for (const instrument of instrumentIds) {
          const d: Definition = INSTRUMENTS[instrument];
          if (!d.hyperliquid.includes(ticker)) continue;
          const matches =
            d.category === 'crypto'
              ? index === 0 && separator < 0
              : separator > 0 &&
                ((d.category === 'forex' &&
                  (category === 'fx' || category === 'forex')) ||
                  (d.category === 'stocks' &&
                    ['stocks', 'stock', 'equity', 'equities'].includes(
                      category ?? '',
                    )) ||
                  category === d.category ||
                  (d.category === 'indices' && category === 'index') ||
                  (d.category === 'commodities' && category === 'commodity'));
          if (!matches) continue;
          // Other HIP-3 forex contracts can use a different quoting convention.
          // Restrict forex mapping to the xyz contracts whose conventions are known.
          if (d.category === 'forex' && asset.name !== 'xyz:' + ticker)
            continue;
          result.push({
            id: marketId('hyperliquid', asset.name),
            instrument,
            name: d.name,
            category: d.category,
            exchange: 'hyperliquid',
            symbol: asset.name,
            base: ticker,
            quote: collateral,
            priceUnit: d.forex?.quote ?? collateral,
            market: 'perpetual',
            kind: d.category === 'crypto' ? 'cryptocurrency' : 'perpetual',
            inverted: false,
          });
        }
      }
    });
    return result;
  }

  async function exchangeMarkets(
    exchange: Exchange,
  ): Promise<FinancialMarket[]> {
    if (exchange === 'hyperliquid') return hyperliquidMarkets();
    const rows: SpotMarket[] = [];
    await centralised(
      exchange,
      (m) => {
        if (m.active)
          rows.push({
            ...m,
            base: m.base.toUpperCase(),
            quote: m.quote.toUpperCase(),
          });
      },
      rows,
    );
    if (!rows.length) throw new Error(exchange + ' returned no active markets');
    const result: FinancialMarket[] = [];
    for (const instrument of instrumentIds) {
      const d: Definition = INSTRUMENTS[instrument];
      const candidates: Array<{
        m: SpotMarket;
        kind: InstrumentKind;
        inverted: boolean;
        priority: number;
      }> = [];
      for (const m of rows) {
        if (d.forex) {
          const currency = d.forex.currency;
          const direct = m.base === currency && DOLLAR.has(m.quote);
          const inverse = DOLLAR.has(m.base) && m.quote === currency;
          if (!direct && !inverse) continue;
          const dollar = direct ? m.quote : m.base;
          const inverted = instrument === 'USDJPY' ? direct : inverse;
          candidates.push({
            m,
            kind: 'currency market',
            inverted,
            priority:
              dollarQuotePriority(exchange, dollar) + (inverse ? 10 : 0),
          });
        } else if (DOLLAR.has(m.quote)) {
          (d.tokens ?? []).forEach((mapping, mappingIndex) => {
            const baseIndex = mapping.bases.indexOf(m.base);
            if (mapping.exchanges.includes(exchange) && baseIndex >= 0) {
              candidates.push({
                m,
                kind: mapping.kind,
                inverted: false,
                priority:
                  (mappingIndex * 10 + baseIndex) * 10 +
                  dollarQuotePriority(exchange, m.quote),
              });
            }
          });
        }
      }
      candidates.sort(
        (a, b) =>
          a.priority - b.priority || a.m.symbol.localeCompare(b.m.symbol),
      );
      const chosen = candidates[0];
      if (chosen) {
        result.push({
          id: marketId(exchange, chosen.m.symbol),
          instrument,
          name: d.name,
          category: d.category,
          exchange,
          symbol: chosen.m.symbol,
          base: chosen.m.base,
          quote: chosen.m.quote,
          priceUnit: d.forex?.quote ?? chosen.m.quote,
          market: 'spot',
          kind: d.forex ? 'currency market' : chosen.kind,
          inverted: chosen.inverted,
        });
      }
    }
    return result;
  }

  const discover = (exchange: Exchange): Promise<FinancialMarket[]> =>
    cached('markets:' + exchange, 300, () =>
      limited(() => withTimeout(exchangeMarkets(exchange), exchange)),
    );

  function choose(filter: FinancialFilter, fallback = false): Instrument[] {
    if (filter.category !== undefined)
      check(
        isCategory(filter.category),
        'Unknown category: ' + filter.category,
      );
    let chosen = instrumentIds;
    if (filter.instruments) {
      check(filter.instruments.length > 0, 'Choose at least one instrument');
      chosen = [
        ...new Set(
          filter.instruments.map((value) => {
            const id = value.toUpperCase();
            check(isInstrument(id), 'Unknown instrument: ' + value);
            return id;
          }),
        ),
      ];
    } else if (fallback && !filter.category) {
      chosen = ['BTC', 'GOLD', 'OIL', 'EURUSD', 'NVDA'];
    }
    if (filter.category)
      chosen = chosen.filter(
        (id) => INSTRUMENTS[id].category === filter.category,
      );
    check(chosen.length > 0, 'No instruments match the selected category');
    return chosen;
  }

  async function markets(filter: FinancialFilter = {}): Promise<Catalogue> {
    const chosen = choose(filter);
    const responses = await Promise.all(
      selected.map(async (exchange) => {
        try {
          return { exchange, data: await discover(exchange), error: null };
        } catch (error) {
          return {
            exchange,
            data: [] as FinancialMarket[],
            error: errorMessage(error),
          };
        }
      }),
    );
    return {
      markets: chosen.flatMap((id) =>
        responses.flatMap((r) => r.data.filter((m) => m.instrument === id)),
      ),
      errors: responses.flatMap((r) =>
        r.error === null ? [] : [{ exchange: r.exchange, error: r.error }],
      ),
    };
  }

  function preferred(rows: FinancialMarket[]): FinancialMarket[] {
    const found = new Map<string, FinancialMarket>();
    const rank = (m: FinancialMarket) =>
      m.exchange === 'hyperliquid' && m.symbol.startsWith('xyz:') ? 0 : 1;
    for (const m of [...rows].sort((a, b) => rank(a) - rank(b))) {
      const key = m.instrument + ':' + m.exchange;
      if (!found.has(key)) found.set(key, m);
    }
    return selected.length
      ? instrumentIds.flatMap((id) =>
          selected.flatMap((e) => {
            const m = found.get(id + ':' + e);
            return m ? [m] : [];
          }),
        )
      : [];
  }

  async function quote(m: FinancialMarket) {
    return cached('quote:' + m.id, 15, () =>
      limited(async () => {
        const book = await withTimeout(fetchBook(m), m.exchange);
        const rawBid = book.bids[0].price;
        const rawAsk = book.asks[0].price;
        if (rawBid > rawAsk) throw new Error('The order book is crossed');
        const bid = m.inverted ? 1 / rawAsk : rawBid;
        const ask = m.inverted ? 1 / rawBid : rawAsk;
        const price = (bid + ask) / 2;
        return {
          instrument: m.instrument,
          category: m.category,
          exchange: m.exchange,
          marketId: m.id,
          symbol: m.symbol,
          kind: m.kind,
          market: m.market,
          bid,
          ask,
          price,
          priceUnit: m.priceUnit,
          spreadPercent: ((ask - bid) / price) * 100,
          inverted: m.inverted,
          receivedAt: book.receivedAt,
        };
      }),
    );
  }

  async function quotes(filter: FinancialFilter = {}) {
    const chosen = choose(filter, true);
    const catalogue = await markets({ instruments: chosen });
    const errors = [...catalogue.errors];
    const data = preferred(catalogue.markets);
    const results = await Promise.all(
      data.map(async (m) => {
        try {
          return await quote(m);
        } catch (error) {
          errors.push({
            exchange: m.exchange,
            market: m.id,
            error: errorMessage(error),
          });
          return null;
        }
      }),
    );
    return {
      network: testnet ? 'testnet' : 'mainnet',
      retrievedAt: new Date().toISOString(),
      quotes: results.filter((r): r is NonNullable<typeof r> => r !== null),
      unavailable: chosen.flatMap((instrument) =>
        selected
          .filter(
            (exchange) =>
              !catalogue.markets.some(
                (m) => m.instrument === instrument && m.exchange === exchange,
              ) && !catalogue.errors.some((e) => e.exchange === exchange),
          )
          .map((exchange) => ({ instrument, exchange })),
      ),
      errors,
    };
  }

  async function findMarket(id: string): Promise<FinancialMarket> {
    const separator = id.indexOf(':');
    const exchange = id.slice(0, separator);
    check(
      separator > 0 && isExchange(exchange) && selected.includes(exchange),
      'Use a market ID such as hyperliquid:xyz:GOLD',
    );
    const m = (await discover(exchange)).find((row) => row.id === id);
    check(m, 'Unknown or unavailable market: ' + id);
    return m;
  }

  async function history(id: string, intervalValue = '1d', count = 30) {
    check(
      Object.hasOwn(INTERVAL_MS, intervalValue),
      'Interval must be one of ' + Object.keys(INTERVAL_MS).join(', '),
    );
    const interval = intervalValue as Interval;
    check(
      Number.isInteger(count) && count >= 1 && count <= 100,
      'Count must be from 1 to 100',
    );
    const m = await findMarket(id);
    return cached(['history', id, interval, count].join('|'), 30, () =>
      limited(async () => {
        const step = INTERVAL_MS[interval];
        // Bitget tokenised-stock daily candles follow UTC+8.
        const offset =
          m.exchange === 'bitget' &&
          m.kind === 'tokenised stock' &&
          interval === '1d'
            ? 8 * 3_600_000
            : 0;
        const end = Math.floor((Date.now() + offset) / step) * step - offset;
        const start = end - count * step;
        const rows = await withTimeout(
          requestWindow(
            { exchange: m.exchange, symbol: m.symbol, interval },
            { start, end },
          ),
          m.exchange,
        );
        const unique = new Map<number, Candle>();
        for (const row of rows) {
          if (row.timestamp >= start && row.timestamp < end)
            unique.set(row.timestamp, row);
        }
        const candles = [...unique.values()]
          .sort((a, b) => a.timestamp - b.timestamp)
          .map((c) => {
            if (m.inverted) {
              if (c.open <= 0 || c.high <= 0 || c.low <= 0 || c.close <= 0)
                throw new Error('Cannot invert a non-positive candle price');
              return {
                time: new Date(c.timestamp).toISOString(),
                timestamp: c.timestamp,
                open: 1 / c.open,
                high: 1 / c.low,
                low: 1 / c.high,
                close: 1 / c.close,
                volume: c.volume,
              };
            }
            return {
              time: new Date(c.timestamp).toISOString(),
              timestamp: c.timestamp,
              open: c.open,
              high: c.high,
              low: c.low,
              close: c.close,
              volume: c.volume,
            };
          });
        return {
          market: m,
          interval,
          volumeUnit: m.base,
          candles,
          changePercent:
            candles.length && candles[0].open > 0
              ? (candles[candles.length - 1].close / candles[0].open - 1) * 100
              : null,
        };
      }),
    );
  }

  async function hyperliquidDetails(id: string) {
    const m = await findMarket(id);
    check(
      m.exchange === 'hyperliquid',
      'This endpoint reads Hyperliquid perpetuals',
    );
    const separator = m.symbol.indexOf(':');
    const dex = separator < 0 ? '' : m.symbol.slice(0, separator);
    return cached('details:' + id, 15, async () => {
      const [meta, contexts] = await hyperliquid.getPerpAssetContexts(
        dex ? { dex } : {},
      );
      const index = meta.universe.findIndex((a) => a.name === m.symbol);
      const context: PerpAssetContext | undefined = contexts[index];
      if (index < 0 || !context)
        throw new Error('No Hyperliquid context for ' + m.symbol);
      return {
        market: m,
        markPrice: finite(context.markPx),
        oraclePrice: finite(context.oraclePx),
        previousDayPrice: finite(context.prevDayPx),
        openInterest: finite(context.openInterest),
        fundingRate: finite(context.funding),
        volume24h: finite(context.dayNtlVlm),
      };
    });
  }

  async function convert(id: string, amount: number, currency: string) {
    check(
      Number.isFinite(amount) && amount >= 0,
      'Amount must be a non-negative number',
    );
    const target = currency.toUpperCase();
    check(
      ['USD', 'EUR', 'GBP', 'JPY', 'AUD'].includes(target),
      'Currency must be USD, EUR, GBP, JPY or AUD',
    );
    const m = await findMarket(id);
    check(
      m.category !== 'forex',
      'Choose a crypto, commodity, stock or index market to convert',
    );
    check(
      ['USD', 'USDT', 'USDC'].includes(m.priceUnit),
      'This market does not use a supported dollar-denominated unit',
    );
    const current = await quote(m);
    if (target === 'USD') {
      return {
        marketId: id,
        amount,
        sourcePrice: current.price,
        sourceUnit: m.priceUnit,
        currency: target,
        value: amount * current.price,
        rate: 1,
        rateMarket: null,
      };
    }
    const pair = target === 'JPY' ? 'USDJPY' : target + 'USD';
    check(isInstrument(pair), 'Unsupported currency');
    const catalogue = await markets({ instruments: [pair] });
    const errors = [...catalogue.errors];
    for (const fx of preferred(catalogue.markets)) {
      try {
        const fxQuote = await quote(fx);
        const rate = target === 'JPY' ? fxQuote.price : 1 / fxQuote.price;
        return {
          marketId: id,
          amount,
          sourcePrice: current.price,
          sourceUnit: m.priceUnit,
          currency: target,
          value: amount * current.price * rate,
          rate,
          rateMarket: fx.id,
        };
      } catch (error) {
        errors.push({
          exchange: fx.exchange,
          market: fx.id,
          error: errorMessage(error),
        });
      }
    }
    throw new Error(
      'No conversion rate available for ' +
        target +
        (errors.length
          ? ': ' + errors.map((e) => e.exchange + ' ' + e.error).join('; ')
          : ''),
    );
  }

  async function openStream(
    instruments: readonly string[],
    receive: (event: FinancialLiveEvent) => void,
  ) {
    check(
      selected.includes('hyperliquid'),
      'Include Hyperliquid to stream live prices',
    );
    const chosen = choose({ instruments });
    const available = preferred(await discover('hyperliquid')).filter((m) =>
      chosen.includes(m.instrument),
    );
    check(
      available.length > 0,
      'None of these instruments is available on Hyperliquid',
    );
    const byCoin = new Map(available.map((m) => [m.symbol, m]));
    const ws = new WebsocketClient(
      { testnet },
      { ...DefaultLogger, info() {}, trace() {} },
    );
    ws.on('message', (event) => {
      if (event.channel !== 'bbo') return;
      const m = byCoin.get(event.data.coin);
      if (!m) return;
      const [bid, ask] = event.data.bbo;
      receive({
        instrument: m.instrument,
        marketId: m.id,
        bid: finite(bid?.px),
        ask: finite(ask?.px),
        priceUnit: m.priceUnit,
        receivedAt: new Date().toISOString(),
      });
    });
    ws.on('exception', (error) =>
      console.error('WebSocket exception:', errorMessage(error)),
    );
    const topics: WebsocketSubscription[] = available.map((m) => ({
      type: 'bbo',
      coin: m.symbol,
    }));
    return { ws, ready: ws.subscribe(topics) };
  }

  async function stream(
    instruments: readonly string[],
    receive: (event: FinancialLiveEvent) => void,
    seconds = 10,
  ) {
    check(
      Number.isInteger(seconds) && seconds >= 1 && seconds <= 3600,
      'Seconds must be from 1 to 3600',
    );
    const connection = await openStream(instruments, receive);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stop = () => {};
    try {
      const stopped = new Promise<void>((done) => {
        stop = done;
      });
      timer = setTimeout(stop, seconds * 1000);
      process.on('SIGINT', stop);
      process.on('SIGTERM', stop);
      await Promise.race([stopped, connection.ready.then(() => stopped)]);
    } finally {
      clearTimeout(timer);
      process.removeListener('SIGINT', stop);
      process.removeListener('SIGTERM', stop);
      connection.ws.closeAll();
    }
  }

  return {
    markets,
    quotes,
    history,
    convert,
    hyperliquidDetails,
    stream,
    testnet,
  };
}

export interface FinancialLiveEvent {
  instrument: Instrument;
  marketId: string;
  bid: number | null;
  ask: number | null;
  priceUnit: string;
  receivedAt: string;
}
export type FinancialData = ReturnType<typeof createFinancialData>;

function csv(data: unknown): string {
  const object = data as Record<string, unknown>;
  let rows: Record<string, unknown>[];
  if (Array.isArray(object.quotes))
    rows = object.quotes as Record<string, unknown>[];
  else if (Array.isArray(object.markets))
    rows = object.markets as Record<string, unknown>[];
  else if (Array.isArray(object.candles))
    rows = object.candles as Record<string, unknown>[];
  else rows = [object];
  check(rows.length > 0, 'No rows to export as CSV');
  const keys = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  const cell = (value: unknown): string => {
    let text =
      value === null || value === undefined
        ? ''
        : typeof value === 'object'
          ? JSON.stringify(value)
          : String(value);
    if (typeof value === 'string' && /^[=+@\-\t\r]/.test(text))
      text = "'" + text;
    return '"' + text.replaceAll('"', '""') + '"';
  };
  return [
    keys.map(cell).join(','),
    ...rows.map((row) => keys.map((k) => cell(row[k])).join(',')),
  ].join('\n');
}

function filterFrom(
  get: (name: string) => string | undefined,
): FinancialFilter {
  const instruments = get('instruments');
  const category = get('category');
  return {
    ...(instruments !== undefined && instruments !== 'all'
      ? { instruments: list(instruments) }
      : {}),
    ...(category !== undefined ? { category } : {}),
  };
}

function send(res: ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(JSON.stringify(data, null, 2));
}

export function createFinancialServer(data: FinancialData) {
  return createServer(async (req, res) => {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      send(res, 405, { error: 'Only GET is supported' });
      return;
    }
    try {
      const port = (req.socket.localPort ?? 0).toString();
      const host = req.headers.host;
      check(
        host === '127.0.0.1:' + port || host === 'localhost:' + port,
        'Invalid host',
      );
      const url = new URL(req.url ?? '/', 'http://127.0.0.1:' + port);
      const p = url.searchParams;
      const get = (name: string) => p.get(name) ?? undefined;
      const requiredParam = (name: string): string => {
        const value = get(name);
        check(
          value !== undefined && value !== '',
          'Missing parameter: ' + name,
        );
        return value;
      };
      if (url.pathname === '/') {
        const nonce = randomBytes(16).toString('base64');
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy':
            "default-src 'none'; script-src 'nonce-" +
            nonce +
            "'; style-src 'nonce-" +
            nonce +
            "'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(financialPage(nonce));
        return;
      }
      let result: unknown;
      switch (url.pathname) {
        case '/api/instruments':
          result = { instruments: INSTRUMENTS };
          break;
        case '/api/markets':
          result = await data.markets(filterFrom(get));
          break;
        case '/api/quotes': {
          const f = filterFrom(get);
          if (
            (get('instruments') === 'all' || get('category') !== undefined) &&
            !f.instruments
          )
            f.instruments = instrumentIds.filter(
              (id) => !f.category || INSTRUMENTS[id].category === f.category,
            );
          result = await data.quotes(f);
          break;
        }
        case '/api/history':
          result = await data.history(
            requiredParam('market'),
            get('interval') ?? '1d',
            integer(get('count'), 30, 1, 100, 'count'),
          );
          break;
        case '/api/hyperliquid':
          result = await data.hyperliquidDetails(requiredParam('market'));
          break;
        case '/api/convert': {
          const raw = get('amount') ?? '1';
          check(
            /^\d+(\.\d+)?$/.test(raw),
            'Amount must be a non-negative decimal number',
          );
          result = await data.convert(
            requiredParam('market'),
            Number(raw),
            get('currency') ?? 'EUR',
          );
          break;
        }
        default:
          send(res, 404, { error: 'Endpoint not found' });
          return;
      }
      if (get('format') === 'csv') {
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(csv(result));
      } else {
        send(res, 200, result);
      }
    } catch (error) {
      send(res, error instanceof FinancialInputError ? 400 : 502, {
        error: errorMessage(error),
      });
    }
  });
}

function financialPage(nonce: string): string {
  return (
    '<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>Financial market data</title><style nonce="' +
    nonce +
    '">' +
    'body{font:16px system-ui,sans-serif;margin:2rem;color:#17202a}table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:.6rem;border-bottom:1px solid #ddd}.scroll{overflow:auto}select,button{font:inherit;padding:.5rem;margin:.5rem .5rem 1rem 0}#error{color:#a52222}' +
    '</style></head><body><h1>Financial market data</h1>' +
    '<label for="category">Asset class</label><select id="category"><option value="">Overview</option>' +
    CATEGORIES.map((c) => '<option value="' + c + '">' + c + '</option>').join(
      '',
    ) +
    '<option value="all">All instruments</option></select><button id="refresh">Refresh</button>' +
    '<p id="status" role="status"></p><p id="error" role="alert"></p><div class="scroll"><table><thead><tr>' +
    [
      'Instrument',
      'Asset class',
      'Exchange',
      'Market',
      'Type',
      'Bid',
      'Ask',
      'Midpoint',
      'Price unit',
    ]
      .map((h) => '<th>' + h + '</th>')
      .join('') +
    '</tr></thead><tbody id="rows"></tbody></table></div><div id="history"></div>' +
    '<script nonce="' +
    nonce +
    '">' +
    pageScript +
    '</script></body></html>'
  );
}

const pageScript = [
  "const category=document.getElementById('category'),rows=document.getElementById('rows'),status=document.getElementById('status'),errorBox=document.getElementById('error'),historyBox=document.getElementById('history');",
  'let sequence=0;',
  "const fmt=n=>Number(n).toLocaleString('en-GB',{maximumFractionDigits:6});",
  "async function json(url){const r=await fetch(url);const d=await r.json();if(!r.ok)throw new Error(d.error||'Request failed');return d;}",
  "async function showHistory(id){historyBox.textContent='Loading history...';try{const d=await json('/api/history?market='+encodeURIComponent(id)+'&count=7');historyBox.replaceChildren();const h=document.createElement('h2');h.textContent=id+' daily candles';historyBox.append(h);for(const c of d.candles){const p=document.createElement('p');p.textContent=c.time.slice(0,10)+': open '+fmt(c.open)+', high '+fmt(c.high)+', low '+fmt(c.low)+', close '+fmt(c.close)+' '+d.market.priceUnit;historyBox.append(p);}if(!d.candles.length)historyBox.append('No completed candles returned.');}catch(e){historyBox.textContent=e.message;}}",
  "async function load(){const current=++sequence;status.textContent='Loading market data...';errorBox.textContent='';try{const c=category.value;const q=c==='all'?'?instruments=all':c?'?category='+encodeURIComponent(c):'';const d=await json('/api/quotes'+q);if(current!==sequence)return;rows.replaceChildren();for(const x of d.quotes){const tr=document.createElement('tr');for(const v of [x.instrument,x.category,x.exchange,x.marketId,x.kind,fmt(x.bid),fmt(x.ask),fmt(x.price),x.priceUnit]){const td=document.createElement('td');td.textContent=v;tr.append(td);}const b=document.createElement('button');b.textContent=x.marketId;b.onclick=()=>showHistory(x.marketId);tr.children[3].replaceChildren(b);rows.append(tr);}status.textContent=d.quotes.length+' quotes, '+d.unavailable.length+' unlisted instrument and exchange combinations. Retrieved '+new Date(d.retrievedAt).toLocaleString('en-GB')+'.';errorBox.textContent=d.errors.map(e=>e.exchange+': '+e.error).join(' | ');}catch(e){if(current===sequence){status.textContent='';errorBox.textContent=e.message;}}}",
  "category.addEventListener('change',load);document.getElementById('refresh').addEventListener('click',load);load();",
].join('\n');

async function main(): Promise<void> {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      instruments: { type: 'string' },
      category: { type: 'string' },
      exchanges: { type: 'string' },
      market: { type: 'string' },
      interval: { type: 'string' },
      count: { type: 'string' },
      amount: { type: 'string' },
      currency: { type: 'string' },
      seconds: { type: 'string' },
      port: { type: 'string' },
      format: { type: 'string' },
      out: { type: 'string' },
      testnet: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const command = positionals[0] ?? 'quotes';
  if (v.help) {
    console.log(
      [
        'Commands: instruments, markets, quotes, history, details, convert, stream, serve',
        'Options: --instruments BTC,GOLD --category commodities --exchanges hyperliquid,binance',
        '--market hyperliquid:xyz:GOLD --interval 1d --count 30',
        '--amount 1 --currency EUR --seconds 10 --port 8787',
        '--format json|table|csv --out file --testnet',
      ].join('\n'),
    );
    return;
  }
  check(positionals.length <= 1, 'Use one command');
  check(
    [
      'instruments',
      'markets',
      'quotes',
      'history',
      'details',
      'convert',
      'stream',
      'serve',
    ].includes(command),
    'Unknown command: ' + command,
  );
  const exchanges =
    v.exchanges === undefined
      ? undefined
      : list(v.exchanges).map((e) => {
          check(isExchange(e), 'Unknown exchange: ' + e);
          return e;
        });
  const data = createFinancialData({ exchanges, testnet: v.testnet ?? false });
  const filter = filterFrom((name) =>
    name === 'instruments' ? v.instruments : v.category,
  );
  if (
    (v.instruments === 'all' || v.category !== undefined) &&
    !filter.instruments
  )
    filter.instruments = instrumentIds.filter(
      (id) => !v.category || INSTRUMENTS[id].category === v.category,
    );
  const market = () => {
    check(
      v.market,
      'Provide --market, for example --market hyperliquid:xyz:GOLD',
    );
    return v.market;
  };
  let result: unknown;
  switch (command) {
    case 'serve': {
      const port = integer(v.port, 8787, 0, 65535, 'port');
      const server = createFinancialServer(data);
      server.listen(port, '127.0.0.1', () => {
        const address = server.address();
        if (address && typeof address !== 'string')
          console.log('Financial data API: http://127.0.0.1:' + address.port);
      });
      return;
    }
    case 'stream':
      await data.stream(
        filter.instruments ?? ['BTC', 'GOLD', 'OIL', 'EURUSD', 'NVDA'],
        (event) => console.log(JSON.stringify(event)),
        integer(v.seconds, 10, 1, 3600, 'seconds'),
      );
      return;
    case 'instruments':
      if (!v.instruments && !v.category) result = { instruments: INSTRUMENTS };
      else
        result = {
          instruments: Object.fromEntries(
            filter.instruments!.map((id) => {
              const key = id.toUpperCase();
              check(isInstrument(key), 'Unknown instrument: ' + id);
              return [key, INSTRUMENTS[key]];
            }),
          ),
        };
      break;
    case 'markets':
      result = await data.markets(v.instruments || v.category ? filter : {});
      break;
    case 'quotes':
      result = await data.quotes(filter);
      break;
    case 'history':
      result = await data.history(
        market(),
        v.interval ?? '1d',
        integer(v.count, 30, 1, 100, 'count'),
      );
      break;
    case 'details':
      result = await data.hyperliquidDetails(market());
      break;
    case 'convert': {
      const raw = v.amount ?? '1';
      check(
        /^\d+(\.\d+)?$/.test(raw),
        'Amount must be a non-negative decimal number',
      );
      result = await data.convert(market(), Number(raw), v.currency ?? 'EUR');
      break;
    }
  }
  const format = v.format ?? 'json';
  check(
    ['json', 'csv', 'table'].includes(format),
    'Format must be json, csv or table',
  );
  let output: string;
  if (format === 'csv') output = csv(result);
  else if (format === 'table') {
    const obj = result as Record<string, unknown>;
    const rows = (obj.quotes ?? obj.markets ?? obj.candles) as
      | Record<string, unknown>[]
      | undefined;
    if (rows) {
      const fields = [
        'instrument',
        'category',
        'exchange',
        'id',
        'marketId',
        'symbol',
        'kind',
        'price',
        'priceUnit',
        'inverted',
        'time',
        'open',
        'high',
        'low',
        'close',
      ];
      console.table(
        rows.map((row) =>
          Object.fromEntries(
            fields.filter((f) => f in row).map((f) => [f, row[f]]),
          ),
        ),
      );
      output = JSON.stringify(result, null, 2);
    } else {
      console.log(JSON.stringify(result, null, 2));
      output = JSON.stringify(result, null, 2);
    }
  } else output = JSON.stringify(result, null, 2);
  if (v.out) await writeFile(v.out, output + '\n');
  if (format !== 'table') console.log(output);
  const obj = result as {
    errors?: Failure[];
    quotes?: unknown[];
    markets?: unknown[];
  };
  if (obj.errors?.length) {
    console.error(JSON.stringify({ errors: obj.errors }));
    if (
      (obj.quotes && !obj.quotes.length) ||
      (obj.markets && !obj.markets.length)
    )
      process.exitCode = 1;
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().catch((error: unknown) => {
    console.error(errorMessage(error));
    process.exitCode = 1;
  });
}
