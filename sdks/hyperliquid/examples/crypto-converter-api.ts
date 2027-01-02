import { FuturesClient as HtxFuturesClient } from '@siebly/htx-api';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  RestClient as HyperliquidClient,
  type PerpMetaAndAssetContexts,
  type GetCandlesRequest,
} from '@siebly/hyperliquid-api';
import { MainClient as BinanceClient, type KlinesParams } from 'binance';
import {
  RestClientV5 as BybitClient,
  type GetTickersParamsV5,
  type GetKlineParamsV5,
} from 'bybit-api';
import { RestClient as OkxClient, type CandleRequest } from 'okx-api';
import {
  RestClientV2 as BitgetClient,
  type SpotCandlesRequestV2,
  type SpotHistoricCandlesRequestV2,
  type SpotCandlestickV2,
} from 'bitget-api';
import {
  SpotClient as KucoinClient,
  type GetSpotKlinesRequest,
} from 'kucoin-api';
import { RestClient as GateClient, type GetSpotCandlesReq } from 'gateio-api';
import {
  CBAdvancedTradeClient as CoinbaseClient,
  type GetAdvTradePublicProductsRequest,
  type GetAdvTradePublicProductCandlesRequest,
} from 'coinbase-api';
import {
  SpotClient as KrakenClient,
  type SpotAssetPair,
  type SpotGetOHLCParams,
} from '@siebly/kraken-api';
import {
  SpotClient as HtxClient,
  type FuturesGetKlinesReq,
} from '@siebly/htx-api';

const current = (() => {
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

  interface Ticker {
    asset: string;
    exchange: Exchange;
    symbol: string;
    quote: 'USD' | 'USDC' | 'USDT';
    market: 'spot' | 'perpetual';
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
    if (value === undefined || value === null || value === '') return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }

  function extraNumber(record: object, key: string): number | null {
    const entry = Object.entries(record).find(([name]) => name === key);
    const value: unknown = entry?.[1];
    return typeof value === 'string' || typeof value === 'number'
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
        typeof message === 'string' ? message : JSON.stringify(message),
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
    if (asset === 'BTC') return 'XBT';
    if (asset === 'DOGE') return 'XDG';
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
        case 'hyperliquid':
          return asset;
        case 'okx':
        case 'kucoin':
          return asset + '-USDT';
        case 'gateio':
          return asset + '_USDT';
        case 'coinbase':
          return asset + '-USD';
        case 'kraken':
          return krakenAsset(asset) + '/USD';
        case 'htx':
          return asset.toLowerCase() + 'usdt';
        default:
          return asset + 'USDT';
      }
    };
    for (const asset of assets) wanted.set(symbolFor(asset), asset);

    const result = new Map<string, RawTicker>();
    const add = (symbol: string, raw: Omit<RawTicker, 'symbol'>) => {
      const asset = wanted.get(symbol);
      if (asset !== undefined) result.set(asset, { symbol, ...raw });
    };

    switch (exchange) {
      case 'hyperliquid': {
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
      case 'binance': {
        const tickers = await new BinanceClient().get24hrChangeStatistics({
          type: 'FULL',
        });
        for (const t of tickers) {
          if (!('priceChangePercent' in t)) continue;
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
      case 'bybit': {
        const params: GetTickersParamsV5<'spot'> = { category: 'spot' };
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
      case 'okx': {
        const tickers = await new OkxClient().getTickers({ instType: 'SPOT' });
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
      case 'bitget': {
        const res = await new BitgetClient().getSpotTicker();
        check(res.code === '00000', res.msg);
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
      case 'kucoin': {
        const res = await new KucoinClient().getTickers();
        check(res.code === '200000', res.code);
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
      case 'gateio': {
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
      case 'htx': {
        const client = new HtxClient();
        const res = await client.getTickers();
        check(res.status === 'ok', res.status);
        const listed = res.data.filter((t) => wanted.has(t.symbol));
        await Promise.all(
          listed.map(async ({ symbol }) => {
            const detail = await client.get24hMarketSummary({ symbol });
            check(detail.status === 'ok', detail.status);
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
          exchange === 'hyperliquid'
            ? 'USDC'
            : exchange === 'coinbase' || exchange === 'kraken'
              ? 'USD'
              : 'USDT',
        market: exchange === 'hyperliquid' ? 'perpetual' : 'spot',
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
  return { fetch: fetchTickers };
})();

const historical = (() => {
  const INTERVAL_MS = {
    '1m': 60_000,
    '5m': 300_000,
    '15m': 900_000,
    '1h': 3_600_000,
    '4h': 14_400_000,
    '1d': 86_400_000,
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
  type Exchange = keyof typeof PAGE_SIZE;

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

  const BYBIT_INTERVALS: Mapping<GetKlineParamsV5['interval']> = {
    '1m': '1',
    '5m': '5',
    '15m': '15',
    '1h': '60',
    '4h': '240',
    '1d': 'D',
  };
  const OKX_INTERVALS: Mapping<NonNullable<CandleRequest['bar']>> = {
    '1m': '1m',
    '5m': '5m',
    '15m': '15m',
    '1h': '1H',
    '4h': '4H',
    '1d': '1Dutc',
  };
  const BITGET_INTERVALS: Mapping<SpotCandlesRequestV2['granularity']> = {
    '1m': '1min',
    '5m': '5min',
    '15m': '15min',
    '1h': '1h',
    '4h': '4h',
    '1d': '1Dutc',
  };
  const KUCOIN_INTERVALS: Mapping<GetSpotKlinesRequest['type']> = {
    '1m': '1min',
    '5m': '5min',
    '15m': '15min',
    '1h': '1hour',
    '4h': '4hour',
    '1d': '1day',
  };
  const COINBASE_INTERVALS: Mapping<
    GetAdvTradePublicProductCandlesRequest['granularity']
  > = {
    '1m': 'ONE_MINUTE',
    '5m': 'FIVE_MINUTE',
    '15m': 'FIFTEEN_MINUTE',
    '1h': 'ONE_HOUR',
    '4h': 'ONE_HOUR',
    '1d': 'ONE_DAY',
  };
  const KRAKEN_INTERVALS: Mapping<NonNullable<SpotGetOHLCParams['interval']>> =
    {
      '1m': 1,
      '5m': 5,
      '15m': 15,
      '1h': 60,
      '4h': 240,
      '1d': 1440,
    };
  const HTX_INTERVALS: Mapping<FuturesGetKlinesReq['period']> = {
    '1m': '1min',
    '5m': '5min',
    '15m': '15min',
    '1h': '60min',
    '4h': '4hour',
    '1d': '1day',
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

  function rowsOrThrow<T>(
    rows: T[] | undefined | null,
    exchange: Exchange,
  ): T[] {
    if (!Array.isArray(rows))
      throw new Error(`${exchange} returned an invalid candle response`);
    return rows;
  }

  const BITGET_RECENT_MS = 28 * 86_400_000;

  const hyperliquid = new HyperliquidClient();
  const binance = new BinanceClient();
  const bybit = new BybitClient();
  const okx = new OkxClient();
  const bitget = new BitgetClient();
  const kucoin = new KucoinClient();
  const gateio = new GateClient();
  const coinbase = new CoinbaseClient();
  const kraken = new KrakenClient();
  const htx = new HtxFuturesClient();

  interface Window {
    start: number;
    end: number;
  }

  const sec = (ms: number): number => Math.floor(ms / 1000);

  async function requestWindow(s: Series, w: Window): Promise<Candle[]> {
    const { exchange, asset: base, interval } = s;
    const quote = 'USDT';
    const limit = Math.ceil((w.end - w.start) / INTERVAL_MS[interval]);
    const last = w.end - 1;
    const pair = `${base}${quote}`;
    const dashed = `${base}-${quote}`;

    switch (exchange) {
      case 'hyperliquid': {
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
      case 'binance': {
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
      case 'bybit': {
        const params: GetKlineParamsV5 = {
          category: 'spot',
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
      case 'okx': {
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
      case 'bitget': {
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
      case 'kucoin': {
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
      case 'gateio': {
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
      case 'coinbase': {
        const symbol = `${base}-${quote === 'USDT' ? 'USD' : quote}`;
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
        const symbol = `${base}${quote === 'USDT' ? 'USD' : quote}`;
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
  async function close(exchange: Exchange, asset: string, start: number) {
    const day = INTERVAL_MS['1d'];
    const isHtx = exchange === 'htx';
    const interval: Interval = isHtx ? '4h' : '1d';
    const from = isHtx ? start + day - INTERVAL_MS['4h'] : start;
    const rows = await requestWindow(
      { exchange, asset, interval },
      { start: from, end: start + day },
    );
    const row = rows.find((r) => r.timestamp === from);
    return row ? { price: row.close, symbol: row.symbol } : null;
  }
  return { close };
})();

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
const DAY = 86_400_000;
const REFERENCES = new Set(['USD', 'USDT', 'USDC']);

export interface ConversionRequest {
  from: string;
  to: string;
  amount: number;
  date?: string;
}

interface ExchangePrice {
  asset: string;
  price: number;
  symbol: string;
}

export interface Conversion {
  from: string;
  to: string;
  amount: number;
  date: string | null;
  result: number;
  rate: number;
  inverseRate: number;
  minimumRate: number;
  maximumRate: number;
  exchanges: {
    exchange: Exchange;
    rate: number;
    result: number;
    fromSymbol: string;
    toSymbol: string;
  }[];
  unavailable: { exchange: Exchange; reason: string }[];
  receivedAt: string;
}

class InputError extends Error {}

function normaliseAsset(value: string): string {
  const asset = value.trim().toUpperCase();
  if (!/^[A-Z0-9]{1,20}$/.test(asset))
    throw new InputError('Asset names must contain 1 to 20 letters or digits');
  return asset;
}

function parseAmount(value: string): number {
  const text = value.trim();
  if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(text))
    throw new InputError('Amount must be a non-negative decimal number');
  const amount = Number(text);
  if (!Number.isFinite(amount)) throw new InputError('Amount is too large');
  return amount;
}

function validateDate(value: string): string {
  const time = Date.parse(value + 'T00:00:00Z');
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    !Number.isFinite(time) ||
    new Date(time).toISOString().slice(0, 10) !== value ||
    time < 0
  ) {
    throw new InputError('Date must be a valid UTC date in YYYY-MM-DD format');
  }
  if (time + DAY > Date.now())
    throw new InputError('Historical date must be a completed UTC day');
  return value;
}

function message(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error !== null && typeof error === 'object') {
    if ('message' in error && typeof error.message === 'string')
      return error.message;
    return JSON.stringify(error);
  }
  return String(error);
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const high = sorted[middle];
  if (high === undefined) throw new Error('No conversion rates are available');
  return sorted.length % 2 === 1
    ? high
    : ((sorted[middle - 1] ?? high) + high) / 2;
}

async function timeout<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('Exchange request timed out')),
          15_000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function parseExchanges(value: string | undefined): Exchange[] {
  if (value === undefined) return [...EXCHANGES];
  const result: Exchange[] = [];
  for (const name of value
    .toLowerCase()
    .split(',')
    .map((s) => s.trim())) {
    const found = EXCHANGES.find((e) => e === name);
    if (!found) throw new InputError('Unknown exchange: ' + name);
    if (!result.includes(found)) result.push(found);
  }
  return result;
}

export function createCryptoConverter(
  exchanges: Exchange[] = [...EXCHANGES],
  cacheMs = 10_000,
) {
  if (exchanges.length === 0)
    throw new InputError('Select at least one exchange');
  const cache = new Map<
    string,
    { expires: number; value: Promise<ExchangePrice> }
  >();

  function remember(
    key: string,
    load: () => Promise<ExchangePrice>,
    historical: boolean,
  ) {
    const existing = cache.get(key);
    if (existing && existing.expires > Date.now()) return existing.value;
    const value = timeout(load());
    cache.delete(key);
    if (cache.size >= 2500) {
      const first = cache.keys().next().value;
      if (first !== undefined) cache.delete(first);
    }
    cache.set(key, {
      expires: Date.now() + (historical ? 3_600_000 : cacheMs),
      value,
    });
    value.catch(() => {
      if (cache.get(key)?.value === value) cache.delete(key);
    });
    return value;
  }

  async function preload(assets: string[], date?: string): Promise<void> {
    const needed = [...new Set(assets)].filter((a) => !REFERENCES.has(a));
    if (needed.length === 0) return;
    await Promise.all(
      exchanges.map(async (exchange) => {
        const pending = needed.filter((a) => {
          const entry = cache.get([exchange, date ?? 'current', a].join(':'));
          return !entry || entry.expires <= Date.now();
        });
        if (pending.length === 0) return;
        if (!date) {
          let batch:
            | Promise<{
                tickers: { asset: string; price: number; symbol: string }[];
              }>
            | undefined;
          for (const asset of pending) {
            remember(
              [exchange, 'current', asset].join(':'),
              async () => {
                batch ??= current.fetch(exchange, pending);
                const response = await batch;
                const ticker = response.tickers.find((t) => t.asset === asset);
                if (!ticker) throw new Error('No current price for ' + asset);
                return { asset, price: ticker.price, symbol: ticker.symbol };
              },
              false,
            );
          }
        } else {
          // Limit historical requests to four concurrent asset lookups per exchange.
          const queue = [...pending];
          const worker = async () => {
            for (;;) {
              const asset = queue.shift();
              if (asset === undefined) return;
              const value = remember(
                [exchange, date, asset].join(':'),
                async () => {
                  const result = await historical.close(
                    exchange,
                    asset,
                    Date.parse(date + 'T00:00:00Z'),
                  );
                  if (
                    !result ||
                    !Number.isFinite(result.price) ||
                    result.price <= 0
                  ) {
                    throw new Error(
                      'No daily closing price for ' + asset + ' on ' + date,
                    );
                  }
                  return { asset, ...result };
                },
                true,
              );
              await value.catch(() => undefined);
            }
          };
          await Promise.all(
            Array.from({ length: Math.min(4, pending.length) }, worker),
          );
        }
      }),
    );
    for (const key of [...cache.keys()]) {
      const entry = cache.get(key);
      if (entry) await entry.value.catch(() => undefined);
    }
  }

  function price(
    exchange: Exchange,
    asset: string,
    date?: string,
  ): Promise<ExchangePrice> {
    if (REFERENCES.has(asset))
      return Promise.resolve({ asset, price: 1, symbol: asset + ' reference' });
    const entry = cache.get([exchange, date ?? 'current', asset].join(':'));
    if (!entry) return Promise.reject(new Error('No price for ' + asset));
    return entry.value;
  }

  async function calculate(request: ConversionRequest): Promise<Conversion> {
    const from = normaliseAsset(request.from);
    const to = normaliseAsset(request.to);
    const amount = parseAmount(String(request.amount));
    const date =
      request.date === undefined ? undefined : validateDate(request.date);
    const rows = await Promise.all(
      exchanges.map(async (exchange) => {
        try {
          if (from === to)
            return {
              ok: true as const,
              value: {
                exchange,
                rate: 1,
                result: amount,
                fromSymbol: from,
                toSymbol: to,
              },
            };
          const [a, b] = await Promise.all([
            price(exchange, from, date),
            price(exchange, to, date),
          ]);
          const rate = a.price / b.price;
          const result = amount * rate;
          if (!Number.isFinite(rate) || rate <= 0 || !Number.isFinite(result))
            throw new Error('Conversion result is out of range');
          return {
            ok: true as const,
            value: {
              exchange,
              rate,
              result,
              fromSymbol: a.symbol,
              toSymbol: b.symbol,
            },
          };
        } catch (error) {
          return {
            ok: false as const,
            error: { exchange, reason: message(error) },
          };
        }
      }),
    );
    const available = rows.flatMap((r) => (r.ok ? [r.value] : []));
    const unavailable = rows.flatMap((r) => (r.ok ? [] : [r.error]));
    if (available.length === 0)
      throw new UnavailableError(
        'No selected exchange returned prices for both ' + from + ' and ' + to,
      );
    const rates = available.map((r) => r.rate);
    const rate = median(rates);
    const result = amount * rate;
    const inverseRate = 1 / rate;
    if (!Number.isFinite(result) || !Number.isFinite(inverseRate))
      throw new InputError('Conversion result is out of range');
    return {
      from,
      to,
      amount,
      date: date ?? null,
      result,
      rate,
      inverseRate,
      minimumRate: Math.min(...rates),
      maximumRate: Math.max(...rates),
      exchanges: available,
      unavailable,
      receivedAt: new Date().toISOString(),
    };
  }

  async function convertMany(requests: ConversionRequest[]) {
    if (requests.length === 0 || requests.length > 100)
      throw new InputError('Provide between 1 and 100 conversions');
    const normalised = requests.map((r) => ({
      from: normaliseAsset(r.from),
      to: normaliseAsset(r.to),
      amount: parseAmount(String(r.amount)),
      ...(r.date ? { date: validateDate(r.date) } : {}),
    }));
    const groups = new Map<string, string[]>();
    for (const r of normalised) {
      if (r.from === r.to) continue;
      const key = r.date ?? '';
      const assets = groups.get(key) ?? [];
      assets.push(r.from, r.to);
      groups.set(key, assets);
    }
    for (const [date, assets] of groups)
      await preload(assets, date || undefined);
    const results: (
      | { index: number; conversion: Conversion; error?: never }
      | { index: number; conversion?: never; error: string }
    )[] = [];
    for (const [index, r] of normalised.entries()) {
      try {
        results.push({ index, conversion: await calculate(r) });
      } catch (error) {
        if (!(error instanceof UnavailableError)) throw error;
        results.push({ index, error: error.message });
      }
    }
    return results;
  }

  async function convert(request: ConversionRequest): Promise<Conversion> {
    const [first] = await convertMany([request]);
    if (!first) throw new Error('No conversion returned');
    if (!first.conversion)
      throw new UnavailableError(first.error ?? 'Conversion unavailable');
    return first.conversion;
  }

  return { convert, convertMany };
}

class UnavailableError extends Error {}

function csvCell(value: string | number): string {
  const text = String(value);
  return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const input = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < input.length; i++) {
    const c = input[i];
    if (quoted) {
      if (c === '"' && input[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') {
      if (cell !== '') throw new InputError('Unexpected quote in CSV input');
      quoted = true;
    } else if (c === ',') {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && input[i + 1] === '\n') i++;
      row.push(cell);
      cell = '';
      if (row.some((v) => v !== '')) rows.push(row);
      row = [];
    } else cell += c;
  }
  if (quoted) throw new InputError('Unclosed quote in CSV input');
  row.push(cell);
  if (row.some((v) => v !== '')) rows.push(row);
  return rows;
}

function readConversions(text: string): ConversionRequest[] {
  const [header, ...rows] = parseCsv(text);
  if (!header) throw new InputError('CSV input is empty');
  const names = header.map((h) => h.trim().toLowerCase());
  if (names.join(',') !== 'amount,from,to,date')
    throw new InputError('CSV header must be amount,from,to,date');
  return rows.map((row, i) => {
    if (row.length !== 4)
      throw new InputError('CSV row ' + (i + 2) + ' must contain four columns');
    try {
      const date = (row[3] ?? '').trim();
      return {
        amount: parseAmount(row[0] ?? ''),
        from: normaliseAsset(row[1] ?? ''),
        to: normaliseAsset(row[2] ?? ''),
        ...(date ? { date: validateDate(date) } : {}),
      };
    } catch (error) {
      throw new InputError('CSV row ' + (i + 2) + ': ' + message(error));
    }
  });
}

const page =
  '<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Crypto converter</title><style>body{font-family:system-ui,sans-serif;max-width:760px;margin:40px auto;padding:0 16px}label{display:inline-block;margin:6px}input{display:block;padding:8px}button{padding:9px 16px}table{border-collapse:collapse;width:100%}td,th{padding:8px;text-align:left;border-bottom:1px solid #ddd}</style></head><body><h1>Crypto converter</h1><form id="f"><label>Amount<input name="amount" value="1" required></label><label>From<input name="from" value="BTC" required></label><label>To<input name="to" value="ETH" required></label><label>Historical UTC date<input name="date" type="date"></label><button>Convert</button></form><h2 id="result" aria-live="polite"></h2><table><thead><tr><th>Exchange</th><th>Rate</th><th>Result</th></tr></thead><tbody id="rows"></tbody></table><p>Reference values based on public exchange data. Historical conversions use the closing price of the selected UTC day.</p><script>const f=document.getElementById("f");f.addEventListener("submit",async(e)=>{e.preventDefault();const out=document.getElementById("result");const rows=document.getElementById("rows");rows.replaceChildren();out.textContent="Loading...";try{const r=await fetch("/api/convert?"+new URLSearchParams(new FormData(f)));const d=await r.json();if(!r.ok)throw new Error(d.error);out.textContent=d.amount+" "+d.from+" = "+Number(d.result.toPrecision(8))+" "+d.to;for(const x of d.exchanges){const tr=document.createElement("tr");for(const v of [x.exchange,Number(x.rate.toPrecision(8)),Number(x.result.toPrecision(8))]){const td=document.createElement("td");td.textContent=String(v);tr.appendChild(td);}rows.appendChild(tr);}}catch(err){out.textContent=err.message;}});</script></body></html>';

function startServer(
  converter: ReturnType<typeof createCryptoConverter>,
  port: number,
) {
  const server = createServer(async (req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(JSON.stringify(body));
    };
    try {
      if (req.method !== 'GET') {
        send(405, { error: 'Use GET' });
        return;
      }
      const url = new URL(req.url ?? '/', 'http://127.0.0.1:' + port);
      if (url.pathname === '/') {
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(page);
        return;
      }
      if (url.pathname !== '/api/convert') {
        send(404, { error: 'Not found' });
        return;
      }
      const date = url.searchParams.get('date');
      const result = await converter.convert({
        from: url.searchParams.get('from') ?? 'BTC',
        to: url.searchParams.get('to') ?? 'USD',
        amount: parseAmount(url.searchParams.get('amount') ?? '1'),
        ...(date ? { date } : {}),
      });
      send(200, result);
    } catch (error) {
      send(
        error instanceof InputError
          ? 400
          : error instanceof UnavailableError
            ? 503
            : 500,
        { error: message(error) },
      );
    }
  });
  server.listen(port, '127.0.0.1', () =>
    console.log('Crypto converter: http://127.0.0.1:' + port),
  );
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      server.close();
      server.closeIdleConnections();
    });
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      from: { type: 'string', default: 'BTC' },
      to: { type: 'string', default: 'USD' },
      amount: { type: 'string', default: '1' },
      date: { type: 'string' },
      exchanges: { type: 'string' },
      input: { type: 'string' },
      output: { type: 'string' },
      json: { type: 'boolean', default: false },
      serve: { type: 'boolean', default: false },
      port: { type: 'string', default: '8080' },
    },
  });
  const converter = createCryptoConverter(parseExchanges(values.exchanges));
  if (values.serve) {
    const port = Number(values.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535)
      throw new InputError('Port must be between 1 and 65535');
    startServer(converter, port);
    return;
  }
  if (values.input) {
    if (!values.output) throw new InputError('Use --output with --input');
    if (resolve(values.input) === resolve(values.output))
      throw new InputError('Input and output files must be different');
    const requests = readConversions(await readFile(values.input, 'utf8'));
    const results = await converter.convertMany(requests);
    const lines: (string | number)[][] = [
      [
        'date',
        'amount',
        'from',
        'to',
        'rate',
        'result',
        'exchange_count',
        'status',
      ],
    ];
    for (const r of results) {
      const request = requests[r.index];
      if (!request) continue;
      if (r.conversion) {
        const c = r.conversion;
        lines.push([
          c.date ?? 'current',
          c.amount,
          c.from,
          c.to,
          c.rate,
          c.result,
          c.exchanges.length,
          'ok',
        ]);
      } else {
        lines.push([
          request.date ?? 'current',
          request.amount,
          request.from,
          request.to,
          '',
          '',
          0,
          'unavailable',
        ]);
      }
    }
    await writeFile(
      values.output,
      lines.map((line) => line.map(csvCell).join(',')).join('\n') + '\n',
    );
    console.log('Saved ' + results.length + ' conversions to ' + values.output);
    if (results.some((r) => !r.conversion)) process.exitCode = 2;
    return;
  }
  if (values.output) throw new InputError('--output requires --input');
  const result = await converter.convert({
    from: values.from,
    to: values.to,
    amount: parseAmount(values.amount),
    ...(values.date !== undefined ? { date: values.date } : {}),
  });
  if (values.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  console.log(
    result.amount +
      ' ' +
      result.from +
      ' = ' +
      result.result +
      ' ' +
      result.to +
      ' (' +
      (result.date ?? 'current') +
      ')',
  );
  console.table(result.exchanges);
  if (result.unavailable.length) {
    console.error('Unavailable exchanges:');
    console.table(result.unavailable);
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().catch((error: unknown) => {
    console.error(message(error));
    process.exitCode = 1;
  });
}
