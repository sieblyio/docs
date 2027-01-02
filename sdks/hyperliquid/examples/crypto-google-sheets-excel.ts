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
  FuturesClient as HtxFuturesClient,
  type FuturesGetKlinesReq,
} from '@siebly/htx-api';
import { writeFile, rename, mkdir, link, rm } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import { createServer } from 'node:http';
import { parseArgs } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { deflateRawSync, crc32 } from 'node:zlib';
import { randomUUID, timingSafeEqual } from 'node:crypto';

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

function isExchange(value: string): value is Exchange {
  return (EXCHANGES as readonly string[]).includes(value);
}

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
const KRAKEN_INTERVALS: Mapping<NonNullable<SpotGetOHLCParams['interval']>> = {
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
    exchange === 'coinbase' && interval === '4h'
      ? '1h'
      : exchange === 'htx' && interval === '1d'
        ? '4h'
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

const DAY = 86_400_000;
type Cell = string | number | boolean | null;
interface Sheet {
  name: string;
  rows: Cell[][];
}
interface Issue {
  exchange: Exchange;
  asset: string;
  data: 'prices' | 'history';
  message: string;
}

const usage = [
  'Usage: node crypto-google-sheets-excel.mts [options]',
  '  --assets BTC,ETH,SOL,HYPE   Assets to export (default BTC,ETH,SOL,HYPE)',
  '  --exchanges hyperliquid,binance  Exchanges (default all ten)',
  '  --testnet                   Use Hyperliquid Testnet only',
  '  --days 7                    Completed UTC days of history, 0 to 30',
  '  --history-exchanges all     Exchanges for history (default: first selected exchange)',
  '  --holdings BTC:0.1,ETH:2    Optional quantities to value',
  '  --xlsx crypto-prices.xlsx   Output Excel workbook',
  '  --csv-dir crypto-csv        Create a directory containing CSV files',
  '  --json                      Print the report as JSON',
  '  --watch --interval 300      Refresh files at an interval in seconds',
  '  --count 3                   Stop watching after this many refreshes',
  '  --google-sheet ID           Write dedicated tabs to an existing Google spreadsheet',
  '  --serve --port 8787         Serve CSV, JSON and Excel files over HTTP',
  '  --host 127.0.0.1            Listening address',
].join('\n');

const { values: args } = parseArgs({
  strict: true,
  options: {
    assets: { type: 'string', default: 'BTC,ETH,SOL,HYPE' },
    exchanges: { type: 'string' },
    testnet: { type: 'boolean', default: false },
    days: { type: 'string', default: '7' },
    'history-exchanges': { type: 'string' },
    holdings: { type: 'string' },
    xlsx: { type: 'string' },
    'csv-dir': { type: 'string' },
    json: { type: 'boolean', default: false },
    watch: { type: 'boolean', default: false },
    interval: { type: 'string', default: '300' },
    count: { type: 'string' },
    'google-sheet': { type: 'string' },
    serve: { type: 'boolean', default: false },
    port: { type: 'string', default: '8787' },
    host: { type: 'string', default: '127.0.0.1' },
    help: { type: 'boolean', default: false },
  },
});

function integer(
  value: string,
  name: string,
  min: number,
  max: number,
): number {
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < min || n > max) {
    throw new Error(
      '--' + name + ' must be an integer from ' + min + ' to ' + max,
    );
  }
  return n;
}

function parseExchangeList(value: string): Exchange[] {
  const result = value
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .map((item) => {
      if (!isExchange(item))
        throw new Error(
          'Unknown exchange: ' + item + '. Use ' + EXCHANGES.join(', '),
        );
      return item;
    });
  return [...new Set(result)];
}

function assetName(value: string): string {
  const v = value.trim();
  const result = /^k[A-Z0-9]+$/.test(v) ? v : v.toUpperCase();
  if (!/^[A-Za-z0-9]{1,20}$/.test(result))
    throw new Error('Invalid asset: ' + value);
  return result;
}

const testnet = args.testnet;
const selected = parseExchangeList(
  args.exchanges ?? (testnet ? 'hyperliquid' : EXCHANGES.join(',')),
);
if (testnet && (selected.length !== 1 || selected[0] !== 'hyperliquid')) {
  throw new Error('--testnet supports only --exchanges hyperliquid');
}
const assets = [...new Set(args.assets.split(',').map(assetName))];
if (assets.length > 20) throw new Error('Use at most 20 assets');
const days = integer(args.days, 'days', 0, 30);
const historyExchanges =
  args['history-exchanges'] === 'all'
    ? selected
    : args['history-exchanges'] !== undefined
      ? parseExchangeList(args['history-exchanges'])
      : selected.slice(0, 1);
for (const e of historyExchanges) {
  if (!selected.includes(e))
    throw new Error(
      'History exchange ' + e + ' must also be selected with --exchanges',
    );
}
const holdings = new Map<string, number>();
if (args.holdings !== undefined) {
  for (const entry of args.holdings.split(',')) {
    const parts = entry.split(':');
    if (parts.length !== 2)
      throw new Error('--holdings expects entries such as BTC:0.1,ETH:2');
    const a = assetName(parts[0] ?? '');
    const raw = (parts[1] ?? '').trim();
    const quantity = Number(raw);
    if (!raw || !Number.isFinite(quantity) || quantity < 0)
      throw new Error('Invalid holding for ' + a);
    if (!assets.includes(a))
      throw new Error('Holding ' + a + ' must also be listed in --assets');
    if (holdings.has(a)) throw new Error('Duplicate holding for ' + a);
    holdings.set(a, quantity);
  }
}
const intervalSeconds = integer(args.interval, 'interval', 60, 86400);
const refreshCount =
  args.count === undefined ? Infinity : integer(args.count, 'count', 1, 100000);
const port = integer(args.port, 'port', 1, 65535);
const sheetId = args['google-sheet'];
const googleToken = process.env.GOOGLE_OAUTH_ACCESS_TOKEN;
const feedToken = process.env.CRYPTO_SPREADSHEET_TOKEN;
if (sheetId !== undefined) {
  if (!/^[A-Za-z0-9_-]{10,200}$/.test(sheetId))
    throw new Error(
      '--google-sheet expects the spreadsheet ID, not the full URL',
    );
  if (!googleToken)
    throw new Error(
      'Set GOOGLE_OAUTH_ACCESS_TOKEN before updating Google Sheets',
    );
}
if (feedToken !== undefined && !/^[A-Za-z0-9_-]{24,128}$/.test(feedToken)) {
  throw new Error(
    'CRYPTO_SPREADSHEET_TOKEN must contain 24 to 128 letters, digits, underscores or hyphens',
  );
}
const loopback = ['127.0.0.1', 'localhost', '::1'].includes(args.host);
if (args.serve && !loopback && !feedToken) {
  throw new Error(
    'Set CRYPTO_SPREADSHEET_TOKEN when listening on a non-local address',
  );
}
if (args.watch && args.serve)
  throw new Error(
    'Use either --watch or --serve; the server refreshes cached data automatically',
  );
if (args.count !== undefined && !args.watch)
  throw new Error('--count requires --watch');
if (
  !args.xlsx &&
  !args['csv-dir'] &&
  !args.json &&
  !args.serve &&
  !sheetId &&
  !args.help
) {
  args.xlsx = 'crypto-prices.xlsx';
}
if (args.xlsx !== undefined && !args.xlsx.toLowerCase().endsWith('.xlsx')) {
  throw new Error('--xlsx must end in .xlsx');
}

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
  if (typeof error === 'string') return error;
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
          () => reject(new Error(exchange + ' request timed out')),
          20_000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function quoteFor(exchange: Exchange): string {
  return exchange === 'hyperliquid'
    ? 'USDC'
    : exchange === 'coinbase' || exchange === 'kraken'
      ? 'USD'
      : 'USDT';
}

function marketFor(exchange: Exchange, history: boolean): 'spot' | 'perpetual' {
  return exchange === 'hyperliquid' || (history && exchange === 'htx')
    ? 'perpetual'
    : 'spot';
}

function medianOrNull(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const m = Math.floor(sorted.length / 2);
  const high = sorted[m];
  const low = sorted[m - 1];
  if (high === undefined) return null;
  if (sorted.length % 2 === 1) return high;
  return low === undefined ? null : (low + high) / 2;
}

async function collect() {
  const startedAt = Date.now();
  const end = Math.floor(startedAt / DAY) * DAY;
  const start = end - days * DAY;
  const tickers: (Ticker & { fetchedAt: string })[] = [];
  const history: (Candle & { asset: string })[] = [];
  const issues: Issue[] = [];

  await Promise.all(
    selected.map(async (exchange) => {
      try {
        const data = await withTimeout(
          fetchTickers(exchange, assets),
          exchange,
        );
        const fetchedAt = new Date().toISOString();
        tickers.push(...data.tickers.map((t) => ({ ...t, fetchedAt })));
        for (const asset of data.missing) {
          issues.push({
            exchange,
            asset,
            data: 'prices',
            message: 'No valid price returned for this market',
          });
        }
      } catch (error) {
        issues.push({
          exchange,
          asset: assets.join(' '),
          data: 'prices',
          message: errorMessage(error),
        });
      }
      if (days > 0 && historyExchanges.includes(exchange)) {
        for (const asset of assets) {
          const result = await download(
            { exchange, asset, interval: '1d' },
            start,
            end,
          );
          for (const c of result.candles) {
            if (c.open <= 0 || c.high <= 0 || c.low <= 0 || c.close <= 0) {
              issues.push({
                exchange,
                asset,
                data: 'history',
                message:
                  'Invalid candle at ' + new Date(c.timestamp).toISOString(),
              });
            } else {
              history.push({ ...c, asset });
            }
          }
          if (result.error) {
            issues.push({
              exchange,
              asset,
              data: 'history',
              message: result.error,
            });
          } else if (result.missing.length) {
            issues.push({
              exchange,
              asset,
              data: 'history',
              message: result.missing.length + ' daily candles unavailable',
            });
          }
        }
      }
    }),
  );

  const exchangeOrder = (e: Exchange) => selected.indexOf(e);
  tickers.sort(
    (a, b) =>
      assets.indexOf(a.asset) - assets.indexOf(b.asset) ||
      exchangeOrder(a.exchange) - exchangeOrder(b.exchange),
  );
  history.sort(
    (a, b) =>
      a.timestamp - b.timestamp ||
      assets.indexOf(a.asset) - assets.indexOf(b.asset) ||
      exchangeOrder(a.exchange) - exchangeOrder(b.exchange),
  );
  issues.sort((a, b) => exchangeOrder(a.exchange) - exchangeOrder(b.exchange));
  const generatedAt = new Date().toISOString();
  const summary = assets.map((asset) => {
    const prices = tickers.filter((t) => t.asset === asset).map((t) => t.price);
    const price = medianOrNull(prices);
    const leading = tickers.find((t) => t.asset === asset);
    const quantity = holdings.get(asset) ?? null;
    return {
      asset,
      medianPrice: price,
      lowestPrice: prices.length ? Math.min(...prices) : null,
      highestPrice: prices.length ? Math.max(...prices) : null,
      exchanges: prices.length,
      preferredExchange: leading?.exchange ?? null,
      preferredPrice: leading?.price ?? null,
      preferredQuote: leading?.quote ?? null,
      change24hPercent: leading?.change24hPercent ?? null,
      quantity,
      holdingValue:
        quantity !== null && price !== null ? quantity * price : null,
    };
  });
  return {
    generatedAt,
    environment: testnet ? 'Hyperliquid Testnet' : 'Mainnet',
    summary,
    tickers,
    history,
    issues,
  };
}
type Report = Awaited<ReturnType<typeof collect>>;

function sheetsFor(report: Report): Sheet[] {
  return [
    {
      name: 'Summary',
      rows: [
        [
          'Asset',
          'Median price',
          'Lowest price',
          'Highest price',
          'Exchanges',
          'Preferred exchange',
          'Preferred price',
          'Preferred quote',
          'Preferred change (%)',
          'Quantity',
          'Holding value',
          'Retrieved at (UTC)',
          'Environment',
        ],
        ...report.summary.map((s) => [
          s.asset,
          s.medianPrice,
          s.lowestPrice,
          s.highestPrice,
          s.exchanges,
          s.preferredExchange,
          s.preferredPrice,
          s.preferredQuote,
          s.change24hPercent,
          s.quantity,
          s.holdingValue,
          report.generatedAt,
          report.environment,
        ]),
      ],
    },
    {
      name: 'Prices',
      rows: [
        [
          'Asset',
          'Exchange',
          'Symbol',
          'Market',
          'Quote',
          'Price',
          'Change (%)',
          '24h high',
          '24h low',
          '24h base volume',
          '24h quote volume',
          'Retrieved at (UTC)',
        ],
        ...report.tickers.map((t) => [
          t.asset,
          t.exchange,
          t.symbol,
          t.market,
          t.quote,
          t.price,
          t.change24hPercent,
          t.high24h,
          t.low24h,
          t.volume24h,
          t.quoteVolume24h,
          t.fetchedAt,
        ]),
      ],
    },
    {
      name: 'History',
      rows: [
        [
          'Date (UTC)',
          'Asset',
          'Exchange',
          'Symbol',
          'Market',
          'Quote',
          'Open',
          'High',
          'Low',
          'Close',
          'Volume',
        ],
        ...report.history.map((c) => [
          new Date(c.timestamp).toISOString().slice(0, 10),
          c.asset,
          c.exchange,
          c.symbol,
          marketFor(c.exchange, true),
          quoteFor(c.exchange),
          c.open,
          c.high,
          c.low,
          c.close,
          c.volume,
        ]),
      ],
    },
    {
      name: 'Issues',
      rows: [
        ['Exchange', 'Asset', 'Data', 'Message'],
        ...report.issues.map((i) => [i.exchange, i.asset, i.data, i.message]),
      ],
    },
  ];
}

function csv(sheet: Sheet): string {
  return (
    sheet.rows
      .map((row) =>
        row
          .map((cell) => {
            if (cell === null) return '';
            if (typeof cell !== 'string') return String(cell);
            const safe =
              /^[\s]*[=+@-]/.test(cell) || /^[\t\r\n]/.test(cell)
                ? "'" + cell
                : cell;
            return /[",\r\n]/.test(safe)
              ? '"' + safe.replaceAll('"', '""') + '"'
              : safe;
          })
          .join(','),
      )
      .join('\r\n') + '\r\n'
  );
}

function xml(value: string): string {
  return value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function columnName(index: number): string {
  let n = index + 1;
  let result = '';
  while (n > 0) {
    n--;
    result = String.fromCharCode(65 + (n % 26)) + result;
    n = Math.floor(n / 26);
  }
  return result;
}

function zip(files: { name: string; content: string }[]): Buffer {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name, 'utf8');
    const raw = Buffer.from(file.content, 'utf8');
    const data = deflateRawSync(raw);
    const checksum = crc32(raw);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x0800, 6);
    header.writeUInt16LE(8, 8);
    header.writeUInt16LE(33, 12);
    header.writeUInt32LE(checksum, 14);
    header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(raw.length, 22);
    header.writeUInt16LE(name.length, 26);
    local.push(header, name, data);

    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(0x0800, 8);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt16LE(33, 14);
    entry.writeUInt32LE(checksum, 16);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(raw.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, name);
    offset += header.length + name.length + data.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

function workbook(report: Report): Buffer {
  const sheets = sheetsFor(report);
  const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const rel =
    'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const decl = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const files = [
    {
      name: '[Content_Types].xml',
      content:
        decl +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
        sheets
          .map(
            (_, i) =>
              '<Override PartName="/xl/worksheets/sheet' +
              (i + 1) +
              '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>',
          )
          .join('') +
        '</Types>',
    },
    {
      name: '_rels/.rels',
      content:
        decl +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="' +
        rel +
        '/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    },
    {
      name: 'xl/workbook.xml',
      content:
        decl +
        '<workbook xmlns="' +
        ns +
        '" xmlns:r="' +
        rel +
        '"><bookViews><workbookView/></bookViews><sheets>' +
        sheets
          .map(
            (s, i) =>
              '<sheet name="' +
              xml(s.name) +
              '" sheetId="' +
              (i + 1) +
              '" r:id="rId' +
              (i + 1) +
              '"/>',
          )
          .join('') +
        '</sheets><calcPr calcMode="auto" fullCalcOnLoad="1"/></workbook>',
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      content:
        decl +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        sheets
          .map(
            (_, i) =>
              '<Relationship Id="rId' +
              (i + 1) +
              '" Type="' +
              rel +
              '/worksheet" Target="worksheets/sheet' +
              (i + 1) +
              '.xml"/>',
          )
          .join('') +
        '<Relationship Id="rId' +
        (sheets.length + 1) +
        '" Type="' +
        rel +
        '/styles" Target="styles.xml"/></Relationships>',
    },
    {
      name: 'xl/styles.xml',
      content:
        decl +
        '<styleSheet xmlns="' +
        ns +
        '">' +
        '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts>' +
        '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF174A70"/><bgColor indexed="64"/></patternFill></fill></fills>' +
        '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
        '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
        '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/></cellXfs>' +
        '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>',
    },
  ];
  for (const [i, sheet] of sheets.entries()) {
    const width = sheet.rows[0]?.length ?? 1;
    const lastColumn = columnName(width - 1);
    const range = 'A1:' + lastColumn + Math.max(1, sheet.rows.length);
    const columns = Array.from({ length: width }, (_, c) => {
      const longest = sheet.rows
        .slice(0, 100)
        .reduce((max, row) => Math.max(max, String(row[c] ?? '').length), 0);
      return (
        '<col min="' +
        (c + 1) +
        '" max="' +
        (c + 1) +
        '" width="' +
        Math.min(60, Math.max(12, longest + 2)) +
        '" customWidth="1"/>'
      );
    }).join('');
    const rows = sheet.rows
      .map((row, r) => {
        const cells = row
          .map((value, c) => {
            const address = columnName(c) + (r + 1);
            if (r > 0 && sheet.name === 'Summary' && c === 10) {
              const summary = report.summary[r - 1];
              if (
                summary &&
                summary.quantity !== null &&
                summary.medianPrice !== null
              ) {
                const n = r + 1;
                return (
                  '<c r="' +
                  address +
                  '"><f>B' +
                  n +
                  '*J' +
                  n +
                  '</f><v>' +
                  (summary.holdingValue ?? 0) +
                  '</v></c>'
                );
              }
            }
            if (value === null) return '';
            const style = r === 0 ? ' s="1"' : '';
            if (typeof value === 'number') {
              return Number.isFinite(value)
                ? '<c r="' + address + '"' + style + '><v>' + value + '</v></c>'
                : '';
            }
            return (
              '<c r="' +
              address +
              '"' +
              style +
              ' t="inlineStr"><is><t xml:space="preserve">' +
              xml(String(value)) +
              '</t></is></c>'
            );
          })
          .join('');
        return '<row r="' + (r + 1) + '">' + cells + '</row>';
      })
      .join('');
    files.push({
      name: 'xl/worksheets/sheet' + (i + 1) + '.xml',
      content:
        decl +
        '<worksheet xmlns="' +
        ns +
        '"><sheetViews><sheetView workbookViewId="0">' +
        '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' +
        '</sheetView></sheetViews><cols>' +
        columns +
        '</cols><sheetData>' +
        rows +
        '</sheetData><autoFilter ref="' +
        range +
        '"/></worksheet>',
    });
  }
  return zip(files);
}

interface GoogleProperties {
  sheetId: number;
  title: string;
  gridProperties?: { rowCount: number; columnCount: number };
}

interface GoogleMetadata {
  sheets?: {
    properties: GoogleProperties;
    developerMetadata?: MetadataEntry[];
  }[];
}
interface MetadataEntry {
  metadataId?: number;
  metadataKey?: string;
  metadataValue?: string;
}

async function googleRequest(path: string, body?: unknown): Promise<unknown> {
  const response = await fetch(
    'https://sheets.googleapis.com/v4/spreadsheets/' +
      encodeURIComponent(sheetId ?? '') +
      path,
    {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        Authorization: 'Bearer ' + (googleToken ?? ''),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(20_000),
    },
  );
  if (!response.ok) {
    throw new Error(
      'Google Sheets request failed with HTTP ' +
        response.status +
        ': ' +
        (await response.text()).slice(0, 500),
    );
  }
  const result: unknown = await response.json();
  return result;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function parseGoogleMetadata(value: unknown): GoogleMetadata {
  if (!isRecord(value))
    throw new Error('Google Sheets returned invalid metadata');
  if (value.sheets === undefined) return { sheets: [] };
  if (!Array.isArray(value.sheets))
    throw new Error('Google Sheets returned invalid sheet metadata');
  const sheets = value.sheets.map((item: unknown) => {
    if (!isRecord(item) || !isRecord(item.properties))
      throw new Error('Invalid Google sheet');
    const p = item.properties;
    if (typeof p.sheetId !== 'number' || typeof p.title !== 'string')
      throw new Error('Invalid Google sheet properties');
    const metadata: MetadataEntry[] = [];
    if (Array.isArray(item.developerMetadata)) {
      for (const entry of item.developerMetadata as unknown[]) {
        if (isRecord(entry))
          metadata.push({
            ...(typeof entry.metadataKey === 'string'
              ? { metadataKey: entry.metadataKey }
              : {}),
            ...(typeof entry.metadataValue === 'string'
              ? { metadataValue: entry.metadataValue }
              : {}),
          });
      }
    }
    const grid = isRecord(p.gridProperties) ? p.gridProperties : {};
    return {
      properties: {
        sheetId: p.sheetId,
        title: p.title,
        gridProperties: {
          rowCount: typeof grid.rowCount === 'number' ? grid.rowCount : 0,
          columnCount:
            typeof grid.columnCount === 'number' ? grid.columnCount : 0,
        },
      },
      developerMetadata: metadata,
    };
  });
  return { sheets };
}

async function syncGoogle(report: Report): Promise<void> {
  const metadata = parseGoogleMetadata(
    await googleRequest(
      '?fields=sheets(properties(sheetId,title,gridProperties),developerMetadata)',
    ),
  );
  const existing = metadata.sheets ?? [];
  const used = new Set(existing.map((s) => s.properties.sheetId));
  const requests: unknown[] = [];
  const marker = 'sieblyCryptoSpreadsheet';
  for (const sheet of sheetsFor(report)) {
    const title = 'Siebly ' + sheet.name + (testnet ? ' Testnet' : '');
    const found = existing.find((s) => s.properties.title === title);
    if (
      found &&
      !found.developerMetadata?.some(
        (m) => m.metadataKey === marker && m.metadataValue === '1',
      )
    ) {
      throw new Error(
        'Google Sheets already contains an unmanaged tab named ' +
          title +
          '. Rename that tab before syncing.',
      );
    }
    let id = found?.properties.sheetId;
    const width = sheet.rows[0]?.length ?? 1;
    const rowCount = Math.max(sheet.rows.length, 2);
    if (id === undefined) {
      id = 1;
      while (used.has(id)) id++;
      used.add(id);
      requests.push(
        {
          addSheet: {
            properties: {
              sheetId: id,
              title,
              gridProperties: {
                rowCount,
                columnCount: width,
                frozenRowCount: 1,
              },
            },
          },
        },
        {
          createDeveloperMetadata: {
            developerMetadata: {
              metadataKey: marker,
              metadataValue: '1',
              location: { sheetId: id },
              visibility: 'DOCUMENT',
            },
          },
        },
      );
    }
    requests.push({
      updateSheetProperties: {
        properties: {
          sheetId: id,
          gridProperties: { rowCount, columnCount: width, frozenRowCount: 1 },
        },
        fields:
          'gridProperties.rowCount,gridProperties.columnCount,gridProperties.frozenRowCount',
      },
    });
    // Resizing removes old trailing rows. updateCells replaces every remaining cell.
    requests.push({
      updateCells: {
        range: { sheetId: id },
        rows: sheet.rows.map((row, r) => ({
          values: row.map((value, c) => {
            const style =
              r === 0
                ? { userEnteredFormat: { textFormat: { bold: true } } }
                : {};
            const s = report.summary[r - 1];
            if (
              r > 0 &&
              sheet.name === 'Summary' &&
              c === 10 &&
              s &&
              s.quantity !== null &&
              s.medianPrice !== null
            ) {
              return {
                ...style,
                userEnteredValue: {
                  formulaValue: '=B' + (r + 1) + '*J' + (r + 1),
                },
              };
            }
            if (value === null) return style;
            if (typeof value === 'number')
              return { ...style, userEnteredValue: { numberValue: value } };
            if (typeof value === 'boolean')
              return { ...style, userEnteredValue: { boolValue: value } };
            return { ...style, userEnteredValue: { stringValue: value } };
          }),
        })),
        fields: 'userEnteredValue,userEnteredFormat.textFormat.bold',
      },
    });
  }
  await googleRequest(':batchUpdate', { requests });
}

const createdFiles = new Set<string>();
let csvDirectoryCreated = false;

async function saveFile(file: string, content: string | Buffer): Promise<void> {
  const target = resolve(file);
  await mkdir(dirname(target), { recursive: true });
  const temp = target + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temp, content, { flag: 'wx' });
    if (createdFiles.has(target)) {
      await rename(temp, target);
    } else {
      try {
        await link(temp, target);
      } catch (error) {
        if (
          error instanceof Error &&
          'code' in error &&
          error.code === 'EEXIST'
        ) {
          throw Object.assign(
            new Error(target + ' already exists. Choose another output path.'),
            { code: 'EEXIST' },
          );
        }
        throw error;
      }
      createdFiles.add(target);
    }
  } finally {
    await rm(temp, { force: true });
  }
}

async function writeOutputs(report: Report): Promise<void> {
  if (args.xlsx) await saveFile(args.xlsx, workbook(report));
  if (args['csv-dir']) {
    if (!csvDirectoryCreated) {
      // An exclusive directory prevents replacing another export.
      await mkdir(args['csv-dir'], { recursive: false });
      csvDirectoryCreated = true;
    }
    for (const sheet of sheetsFor(report)) {
      await saveFile(
        join(args['csv-dir'], sheet.name.toLowerCase() + '.csv'),
        csv(sheet),
      );
    }
  }
  if (sheetId) await syncGoogle(report);
  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.error(
      report.generatedAt +
        ': ' +
        report.tickers.length +
        ' prices from ' +
        new Set(report.tickers.map((t) => t.exchange)).size +
        ' exchanges, ' +
        report.history.length +
        ' daily candles, ' +
        report.issues.length +
        ' issues',
    );
    console.table(
      report.summary.map((s) => ({
        asset: s.asset,
        median: s.medianPrice,
        exchanges: s.exchanges,
        preferredExchange: s.preferredExchange,
        quantity: s.quantity,
        value: s.holdingValue,
      })),
    );
  }
}

function authorised(path: string): string | null {
  if (!feedToken) return path;
  const segments = path.split('/');
  const supplied = Buffer.from(segments[1] ?? '');
  const expected = Buffer.from(feedToken);
  if (
    supplied.length !== expected.length ||
    !timingSafeEqual(supplied, expected)
  )
    return null;
  return '/' + segments.slice(2).join('/');
}

async function serve(): Promise<void> {
  let cached: { report: Report; time: number } | undefined;
  let pending: Promise<Report> | undefined;
  async function current(): Promise<Report> {
    if (cached && Date.now() - cached.time < intervalSeconds * 1000)
      return cached.report;
    if (!pending) {
      pending = collect()
        .then((report) => {
          if (report.tickers.length === 0)
            throw new Error('No exchange prices are available');
          cached = { report, time: Date.now() };
          return report;
        })
        .finally(() => {
          pending = undefined;
        });
    }
    return pending;
  }
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' }).end();
      return;
    }
    try {
      const path = authorised(
        new URL(req.url ?? '/', 'http://localhost').pathname,
      );
      const allowed = [
        '/',
        '/summary.csv',
        '/prices.csv',
        '/history.csv',
        '/issues.csv',
        '/data.json',
        '/crypto-prices.xlsx',
      ];
      if (path === null || !allowed.includes(path)) {
        res.writeHead(404).end('Not found');
        return;
      }
      const report = await current();
      let body: string | Buffer;
      let type: string;
      if (path === '/') {
        type = 'text/html; charset=utf-8';
        const prefix = feedToken ? '/' + feedToken : '';
        body =
          '<!doctype html><html lang="en-GB"><meta charset="utf-8"><title>Crypto spreadsheet data</title>' +
          '<h1>Crypto spreadsheet data</h1><p>Retrieved at ' +
          xml(report.generatedAt) +
          '</p><ul>' +
          allowed
            .slice(1)
            .map(
              (p) =>
                '<li><a href="' +
                xml(prefix + p) +
                '">' +
                xml(p.slice(1)) +
                '</a></li>',
            )
            .join('') +
          '</ul></html>';
      } else if (path === '/data.json') {
        type = 'application/json; charset=utf-8';
        body = JSON.stringify(report);
      } else if (path === '/crypto-prices.xlsx') {
        type =
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
        res.setHeader(
          'Content-Disposition',
          'attachment; filename="crypto-prices.xlsx"',
        );
        body = workbook(report);
      } else {
        const sheet = sheetsFor(report).find(
          (s) => '/' + s.name.toLowerCase() + '.csv' === path,
        );
        if (!sheet) throw new Error('Unknown spreadsheet');
        type = 'text/csv; charset=utf-8';
        body = csv(sheet);
      }
      res.writeHead(200, { 'Content-Type': type });
      res.end(req.method === 'HEAD' ? undefined : body);
    } catch (error) {
      console.error(errorMessage(error));
      res
        .writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' })
        .end('Crypto data is temporarily unavailable');
    }
  });
  server.listen(port, args.host, () => {
    console.error(
      'Crypto spreadsheet server listening on ' + args.host + ':' + port,
    );
  });
}

async function main(): Promise<void> {
  if (args.help) {
    console.log(usage);
    return;
  }
  let completed = 0;
  do {
    try {
      const report = await collect();
      if (!report.tickers.length)
        throw new Error(
          'No exchange returned a price. Existing output was kept.',
        );
      await writeOutputs(report);
      if (!args.watch && report.issues.length) {
        for (const issue of report.issues)
          console.error(
            issue.exchange +
              ' ' +
              issue.asset +
              ' (' +
              issue.data +
              '): ' +
              issue.message,
          );
      }
    } catch (error) {
      if (!args.watch) throw error;
      console.error(errorMessage(error));
      process.exitCode = 1;
      // Configuration and Google authorisation errors must not spin or hide failures.
      if (error instanceof Error && 'code' in error && error.code === 'EEXIST')
        throw error;
    }
    completed++;
    if (!args.watch || completed >= refreshCount) break;
    await sleep(intervalSeconds * 1000);
  } while (args.watch);
}

main()
  .then(() => {
    if (args.serve && !args.help) return serve();
  })
  .catch((error: unknown) => {
    console.error(errorMessage(error));
    process.exitCode = 1;
  });
