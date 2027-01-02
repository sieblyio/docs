import { parseArgs } from 'node:util';
import { timingSafeEqual } from 'node:crypto';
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
import { createServer, type IncomingMessage } from 'node:http';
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

const { values: args } = parseArgs({
  options: {
    testnet: { type: 'boolean', default: false },
    port: { type: 'string', default: '4100' },
    host: { type: 'string', default: '127.0.0.1' },
    cors: { type: 'string' },
    openapi: { type: 'boolean', default: false },
    help: { type: 'boolean', default: false },
  },
});

const testnet = args.testnet ?? false;
const available: Exchange[] = testnet ? ['hyperliquid'] : [...EXCHANGES];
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

function quoteFor(exchange: Exchange): Ticker['quote'] {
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
  return sorted.length % 2 === 1 || low === undefined ? high : (low + high) / 2;
}

class InputError extends Error {}

function requireInput(ok: boolean, message: string): asserts ok {
  if (!ok) throw new InputError(message);
}

const packages: Record<Exchange, string> = {
  hyperliquid: '@siebly/hyperliquid-api',
  binance: 'binance',
  bybit: 'bybit-api',
  okx: 'okx-api',
  bitget: 'bitget-api',
  kucoin: 'kucoin-api',
  gateio: 'gateio-api',
  coinbase: 'coinbase-api',
  kraken: '@siebly/kraken-api',
  htx: '@siebly/htx-api',
};

const cache = new Map<string, { expires: number; value: Promise<unknown> }>();
function cached<T>(
  key: string,
  ttl: number,
  load: () => Promise<T>,
): Promise<T> {
  const current = cache.get(key);
  if (current && current.expires > Date.now())
    return current.value as Promise<T>;
  if (cache.size >= 500) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.delete(key);
  const value = Promise.resolve().then(load);
  cache.set(key, { expires: Date.now() + ttl, value });
  value.catch(() => {
    if (cache.get(key)?.value === value) cache.delete(key);
  });
  return value;
}

interface Issue {
  exchange: Exchange;
  dataset: 'ticker' | 'candles' | 'orderBook';
  message: string;
}

function parseExchange(value: string): Exchange {
  const name = value.trim().toLowerCase();
  requireInput(isExchange(name), 'Unknown exchange: ' + value);
  requireInput(
    available.includes(name),
    'Testnet mode supports Hyperliquid only',
  );
  return name as Exchange;
}

function parseExchanges(q: URLSearchParams): Exchange[] {
  const value = q.get('exchanges');
  if (value === null) return [...available];
  const list = [...new Set(value.split(',').map(parseExchange))];
  requireInput(list.length > 0, 'Choose at least one exchange');
  return list;
}

function parseAsset(value: string | null): string {
  const asset = (value ?? '').trim().toUpperCase();
  requireInput(
    /^[A-Z0-9]{1,20}$/.test(asset),
    'Use an asset symbol such as BTC or ETH',
  );
  return asset;
}

function parseAssets(q: URLSearchParams): string[] {
  const assets = [
    ...new Set((q.get('assets') ?? 'BTC').split(',').map(parseAsset)),
  ];
  requireInput(assets.length <= 10, 'Request at most 10 assets');
  return assets;
}

function parseInteger(
  q: URLSearchParams,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = q.get(name);
  if (raw === null) return fallback;
  requireInput(/^\d+$/.test(raw), name + ' must be an integer');
  const value = Number(raw);
  requireInput(
    value >= min && value <= max,
    name + ' must be between ' + min + ' and ' + max,
  );
  return value;
}

function parseInterval(q: URLSearchParams): Interval {
  const value = q.get('interval') ?? '1h';
  requireInput(
    Object.hasOwn(INTERVAL_MS, value),
    'Unsupported interval: ' + value,
  );
  return value as Interval;
}

async function tickers(assetList: string[], exchanges: Exchange[]) {
  const issues: Issue[] = [];
  const settled = await Promise.all(
    exchanges.map(async (exchange) => {
      const result: {
        data: (Ticker & { fetchedAt: string })[];
        issues: Issue[];
      } = {
        data: [],
        issues: [],
      };
      try {
        // Cache each exchange and asset set together to keep upstream calls batched.
        const batch = await cached(
          JSON.stringify(['ticker', exchange, assetList]),
          10_000,
          async () => {
            const data = await withTimeout(
              fetchTickers(exchange, assetList),
              exchange,
            );
            return { ...data, fetchedAt: new Date().toISOString() };
          },
        );
        result.data = batch.tickers.map((t) => ({
          ...t,
          fetchedAt: batch.fetchedAt,
        }));
        for (const asset of batch.missing) {
          result.issues.push({
            exchange,
            dataset: 'ticker',
            message: 'No price returned for ' + asset,
          });
        }
      } catch (error) {
        console.error(
          exchange + ' ticker request failed:',
          errorMessage(error),
        );
        result.issues.push({
          exchange,
          dataset: 'ticker',
          message: 'Ticker data unavailable from ' + exchange,
        });
      }
      return result;
    }),
  );
  for (const item of settled) issues.push(...item.issues);
  const data = settled.flatMap((item) => item.data);
  const summaries = assetList.flatMap((asset) => {
    const quotes = [
      ...new Set(data.filter((t) => t.asset === asset).map((t) => t.quote)),
    ];
    return quotes.map((quote) => {
      const group = data.filter((t) => t.asset === asset && t.quote === quote);
      const prices = group.map((t) => t.price);
      return {
        asset,
        quote,
        medianPrice: medianOrNull(prices),
        lowestPrice: Math.min(...prices),
        highestPrice: Math.max(...prices),
        exchanges: group.length,
      };
    });
  });
  return { data, summaries, issues, partial: issues.length > 0 };
}

async function candleSeries(
  asset: string,
  exchange: Exchange,
  interval: Interval,
  limit: number,
) {
  const step = INTERVAL_MS[interval];
  const end = Math.floor(Date.now() / step) * step;
  const start = end - limit * step;
  return cached(
    JSON.stringify(['candles', asset, exchange, interval, start, end]),
    30_000,
    async () => {
      const result = await withTimeout(
        download({ exchange, asset, interval }, start, end),
        exchange,
      );
      if (!result.candles.length)
        throw new Error(result.error ?? 'No candles returned by ' + exchange);
      return {
        asset,
        exchange,
        quote: quoteFor(exchange),
        market: marketFor(exchange, true),
        interval,
        data: result.candles.map((c) => ({
          time: new Date(c.timestamp).toISOString(),
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
          volume: c.volume,
        })),
        missing: result.missing.map((t) => new Date(t).toISOString()),
      };
    },
  );
}

type CandleData = Awaited<ReturnType<typeof candleSeries>>;

function candleStatistics(series: CandleData) {
  const first = series.data[0];
  const last = series.data[series.data.length - 1];
  if (!first || !last) return null;
  let peak = first.open;
  let maximumDrawdown = 0;
  for (const c of series.data) {
    peak = Math.max(peak, c.close);
    if (peak > 0)
      maximumDrawdown = Math.max(maximumDrawdown, (peak - c.close) / peak);
  }
  return {
    from: first.time,
    to: new Date(
      Date.parse(last.time) + INTERVAL_MS[series.interval],
    ).toISOString(),
    interval: series.interval,
    candleCount: series.data.length,
    missingCandles: series.missing.length,
    changePercent:
      first.open > 0 ? ((last.close - first.open) / first.open) * 100 : null,
    high: Math.max(...series.data.map((c) => c.high)),
    low: Math.min(...series.data.map((c) => c.low)),
    volume: series.data.reduce((sum, c) => sum + c.volume, 0),
    maximumCloseDrawdownPercent: maximumDrawdown * 100,
  };
}

async function withFallback(
  asset: string,
  exchanges: Exchange[],
  interval: Interval,
  limit: number,
) {
  const attempts: { exchange: Exchange; result: string }[] = [];
  let partial: CandleData | undefined;
  for (const exchange of exchanges) {
    try {
      const series = await candleSeries(asset, exchange, interval, limit);
      if (!series.missing.length) {
        attempts.push({ exchange, result: 'complete' });
        return { ...series, attempts };
      }
      attempts.push({ exchange, result: 'incomplete' });
      if (!partial || series.data.length > partial.data.length)
        partial = series;
    } catch (error) {
      console.error(exchange + ' candle request failed:', errorMessage(error));
      attempts.push({ exchange, result: 'unavailable' });
    }
  }
  if (partial) return { ...partial, attempts };
  return null;
}

interface Level {
  price: number;
  size: number;
}

function bookLevel(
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

interface RawBook {
  symbol: string;
  bids: Level[];
  asks: Level[];
}

function bookPairs(
  rows: ReadonlyArray<ReadonlyArray<string | number>>,
): Level[] {
  return rows.map((row) => bookLevel(row[0], row[1]));
}

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined)
    throw new Error('No order book returned');
  return value;
}

const htxSpot = new HtxClient();

async function requestBook(
  exchange: Exchange,
  asset: string,
  depth: number,
): Promise<RawBook> {
  const plain = asset + 'USDT';
  const dashed = asset + '-USDT';
  switch (exchange) {
    case 'hyperliquid': {
      const book = await hyperliquid.getOrderBook({ coin: asset });
      const [bids, asks] = book.levels;
      return {
        symbol: book.coin,
        bids: bids.map((l) => bookLevel(l.px, l.sz)),
        asks: asks.map((l) => bookLevel(l.px, l.sz)),
      };
    }
    case 'binance': {
      const book = await binance.getOrderBook({ symbol: plain, limit: depth });
      return {
        symbol: plain,
        bids: bookPairs(book.bids),
        asks: bookPairs(book.asks),
      };
    }
    case 'bybit': {
      const res = await bybit.getOrderbook({
        category: 'spot',
        symbol: plain,
        limit: depth,
      });
      check(res.retCode === 0, res.retMsg);
      return {
        symbol: plain,
        bids: bookPairs(res.result.b),
        asks: bookPairs(res.result.a),
      };
    }
    case 'okx': {
      const [book] = await okx.getOrderBook({
        instId: dashed,
        sz: String(depth),
      });
      const data = required(book);
      return {
        symbol: dashed,
        bids: bookPairs(data.bids),
        asks: bookPairs(data.asks),
      };
    }
    case 'bitget': {
      const res = await bitget.getSpotOrderBookDepth({
        symbol: plain,
        type: 'step0',
        limit: String(depth),
      });
      const book = required(res.data);
      return {
        symbol: plain,
        bids: bookPairs(book.bids),
        asks: bookPairs(book.asks),
      };
    }
    case 'kucoin': {
      const res = await kucoin.getOrderBookLevel100({ symbol: dashed });
      const book = required(res.data);
      return {
        symbol: dashed,
        bids: bookPairs(book.bids),
        asks: bookPairs(book.asks),
      };
    }
    case 'gateio': {
      const symbol = asset + '_USDT';
      const book = await gateio.getSpotOrderBook({
        currency_pair: symbol,
        limit: depth,
      });
      return { symbol, bids: bookPairs(book.bids), asks: bookPairs(book.asks) };
    }
    case 'coinbase': {
      const symbol = asset + '-USD';
      const { pricebook } = await coinbase.getPublicProductBook({
        product_id: symbol,
        limit: depth,
      });
      return {
        symbol,
        bids: pricebook.bids.map((l) => bookLevel(l.price, l.size)),
        asks: pricebook.asks.map((l) => bookLevel(l.price, l.size)),
      };
    }
    case 'kraken': {
      const pair = krakenAsset(asset) + 'USD';
      const res = await kraken.getOrderBook({ pair, count: depth });
      check(!res.error?.length, res.error);
      const [symbol, book] = required(Object.entries(res.result)[0]);
      return { symbol, bids: bookPairs(book.bids), asks: bookPairs(book.asks) };
    }
    case 'htx': {
      const symbol = asset.toLowerCase() + 'usdt';
      const res = await htxSpot.getMarketDepth({
        symbol,
        type: 'step0',
        depth: [5, 10, 20, 30].find((n) => n >= depth),
      });
      const book = required(res.tick);
      return { symbol, bids: bookPairs(book.bids), asks: bookPairs(book.asks) };
    }
  }
}

async function orderBook(asset: string, exchange: Exchange, depth: number) {
  return cached(
    JSON.stringify(['book', asset, exchange, depth]),
    5_000,
    async () => {
      const raw = await withTimeout(
        requestBook(exchange, asset, depth),
        exchange,
      );
      const bids = raw.bids
        .filter((l) => l.size > 0)
        .sort((a, b) => b.price - a.price)
        .slice(0, depth);
      const asks = raw.asks
        .filter((l) => l.size > 0)
        .sort((a, b) => a.price - b.price)
        .slice(0, depth);
      const bid = bids[0];
      const ask = asks[0];
      if (!bid || !ask) throw new Error('The order book has an empty side');
      const midpoint = (bid.price + ask.price) / 2;
      return {
        asset,
        exchange,
        symbol: raw.symbol,
        quote: quoteFor(exchange),
        market: marketFor(exchange, false),
        receivedAt: new Date().toISOString(),
        bestBid: bid.price,
        bestAsk: ask.price,
        spread: ask.price - bid.price,
        spreadBasisPoints: ((ask.price - bid.price) / midpoint) * 10_000,
        bids,
        asks,
      };
    },
  );
}

async function orderBooks(asset: string, exchanges: Exchange[], depth: number) {
  const results = await Promise.all(
    exchanges.map(async (exchange) => {
      try {
        return { book: await orderBook(asset, exchange, depth), issue: null };
      } catch (error) {
        console.error(
          exchange + ' order book request failed:',
          errorMessage(error),
        );
        const issue: Issue = {
          exchange,
          dataset: 'orderBook',
          message: 'Order book unavailable from ' + exchange,
        };
        return { book: null, issue };
      }
    }),
  );
  const data = results.flatMap((r) => (r.book ? [r.book] : []));
  const issues = results.flatMap((r) => (r.issue ? [r.issue] : []));
  return { data, issues, partial: issues.length > 0 };
}

async function snapshot(
  asset: string,
  exchanges: Exchange[],
  interval: Interval,
  limit: number,
  depth: number,
) {
  const [tickerResult, bookResult, candleResults] = await Promise.all([
    tickers([asset], exchanges),
    orderBooks(asset, exchanges, depth),
    Promise.all(
      exchanges.map(async (exchange) => {
        try {
          const series = await candleSeries(asset, exchange, interval, limit);
          const issues: Issue[] = series.missing.length
            ? [
                {
                  exchange,
                  dataset: 'candles',
                  message:
                    series.missing.length + ' completed candles are missing',
                },
              ]
            : [];
          return { exchange, statistics: candleStatistics(series), issues };
        } catch (error) {
          console.error(
            exchange + ' candle request failed:',
            errorMessage(error),
          );
          const issues: Issue[] = [
            {
              exchange,
              dataset: 'candles',
              message: 'Candle data unavailable from ' + exchange,
            },
          ];
          return { exchange, statistics: null, issues };
        }
      }),
    ),
  ]);
  const issues = [
    ...tickerResult.issues,
    ...bookResult.issues,
    ...candleResults.flatMap((r) => r.issues),
  ];
  const data = exchanges
    .map((exchange) => {
      const ticker =
        tickerResult.data.find((t) => t.exchange === exchange) ?? null;
      const book = bookResult.data.find((b) => b.exchange === exchange) ?? null;
      const history =
        candleResults.find((r) => r.exchange === exchange)?.statistics ?? null;
      return {
        exchange,
        quote: quoteFor(exchange),
        ticker,
        orderBook: book,
        history: history
          ? { ...history, market: marketFor(exchange, true) }
          : null,
      };
    })
    .filter((row) => row.ticker || row.orderBook || row.history);
  return {
    asset,
    generatedAt: new Date().toISOString(),
    environment: testnet ? 'Hyperliquid Testnet' : 'Mainnet',
    data,
    summaries: tickerResult.summaries,
    issues,
    partial: issues.length > 0,
  };
}

function csvCell(value: string | number | boolean | null): string {
  const text = value === null ? '' : String(value);
  // Prevent spreadsheet applications from treating text as a formula.
  const safe =
    typeof value === 'string' && /^[=+\-@\t\r]/.test(text) ? "'" + text : text;
  return '"' + safe.replaceAll('"', '""') + '"';
}

function toCsv(
  rows: Record<string, string | number | boolean | null>[],
  columns: string[],
): string {
  return (
    [
      columns.map(csvCell).join(','),
      ...rows.map((row) =>
        columns.map((column) => csvCell(row[column] ?? null)).join(','),
      ),
    ].join('\r\n') + '\r\n'
  );
}

interface Parameter {
  name: string;
  in: 'query' | 'path';
  required: boolean;
  description: string;
  schema: Record<string, unknown>;
}

function parameter(
  name: string,
  description: string,
  schema: Record<string, unknown>,
  location: 'query' | 'path' = 'query',
): Parameter {
  return {
    name,
    in: location,
    required: location === 'path',
    description,
    schema,
  };
}

const p = {
  asset: parameter(
    'asset',
    'Cryptocurrency symbol, for example BTC',
    { type: 'string', pattern: '^[A-Za-z0-9]{1,20}$' },
    'path',
  ),
  assets: parameter('assets', 'Up to 10 comma-separated asset symbols', {
    type: 'string',
    default: 'BTC',
  }),
  exchanges: parameter(
    'exchanges',
    'Comma-separated exchange names in order of preference. Defaults to every available exchange.',
    { type: 'string', example: 'hyperliquid,binance,coinbase' },
  ),
  interval: parameter('interval', 'Candle interval', {
    type: 'string',
    enum: Object.keys(INTERVAL_MS),
    default: '1h',
  }),
  limit: parameter('limit', 'Number of completed candles', {
    type: 'integer',
    minimum: 1,
    maximum: 100,
    default: 24,
  }),
  depth: parameter('depth', 'Order book levels per side', {
    type: 'integer',
    enum: [5, 10, 20],
    default: 10,
  }),
  format: parameter('format', 'Response format', {
    type: 'string',
    enum: ['json', 'csv'],
    default: 'json',
  }),
  seconds: parameter('seconds', 'Delay between price updates in seconds', {
    type: 'integer',
    minimum: 10,
    maximum: 300,
    default: 15,
  }),
};

type ParameterName = keyof typeof p;
interface Endpoint {
  operationId: string;
  summary: string;
  parameters: ParameterName[];
  stream?: boolean;
}

const endpoints: Record<string, Endpoint> = {
  '/v1/exchanges': {
    operationId: 'listExchanges',
    summary: 'List exchanges, SDK packages and markets',
    parameters: [],
  },
  '/v1/tickers': {
    operationId: 'getTickers',
    summary: 'Get current prices for several cryptocurrencies',
    parameters: ['assets', 'exchanges', 'format'],
  },
  '/v1/markets/{asset}': {
    operationId: 'getMarketSnapshot',
    summary:
      'Get prices, order books and price history statistics for one cryptocurrency',
    parameters: ['asset', 'exchanges', 'interval', 'limit', 'depth'],
  },
  '/v1/markets/{asset}/candles': {
    operationId: 'getCandles',
    summary: 'Get completed candles with fallback between exchanges',
    parameters: ['asset', 'exchanges', 'interval', 'limit', 'format'],
  },
  '/v1/markets/{asset}/orderbooks': {
    operationId: 'getOrderBooks',
    summary: 'Get order books and bid-ask spreads',
    parameters: ['asset', 'exchanges', 'depth'],
  },
  '/v1/stream': {
    operationId: 'streamPrices',
    summary: 'Stream price updates with server-sent events',
    parameters: ['assets', 'exchanges', 'seconds'],
    stream: true,
  },
};

const openapi = {
  openapi: '3.1.0',
  info: {
    title: 'Crypto market data API',
    version: '1.0.0',
    description:
      'Read-only cryptocurrency market data from Siebly exchange SDKs.',
  },
  servers: [{ url: '/' }],
  paths: Object.fromEntries(
    Object.entries(endpoints).map(([path, endpoint]) => {
      const content: Record<string, unknown> = endpoint.stream
        ? { 'text/event-stream': { schema: { type: 'string' } } }
        : { 'application/json': { schema: { type: 'object' } } };
      if (endpoint.parameters.includes('format'))
        content['text/csv'] = { schema: { type: 'string' } };
      const error = (description: string) => ({
        description,
        content: {
          'application/problem+json': {
            schema: { $ref: '#/components/schemas/Problem' },
          },
        },
      });
      return [
        path,
        {
          get: {
            operationId: endpoint.operationId,
            summary: endpoint.summary,
            parameters: endpoint.parameters.map((name) => p[name]),
            responses: {
              '200': {
                description: 'Market data or a partial result with issues',
                content,
              },
              '400': error('Invalid request parameters'),
              '401': error('Missing or incorrect access token'),
              '404': error('Unknown resource'),
              '429': error('Too many requests'),
              '502': error('No exchange returned data'),
            },
          },
        },
      ];
    }),
  ),
  components: {
    securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer' } },
    schemas: {
      Problem: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          status: { type: 'integer' },
          detail: { type: 'string' },
        },
        required: ['title', 'status', 'detail'],
      },
    },
  },
  ...(process.env.CRYPTO_MARKET_DATA_TOKEN
    ? { security: [{ bearerAuth: [] }] }
    : {}),
};

const port = Number(args.port);
if (!Number.isInteger(port) || port < 1 || port > 65535)
  throw new Error('--port must be between 1 and 65535');
const host = args.host ?? '127.0.0.1';
const loopback = ['127.0.0.1', 'localhost', '::1'].includes(host);
const token = process.env.CRYPTO_MARKET_DATA_TOKEN;
if (token !== undefined && token.length < 24)
  throw new Error(
    'CRYPTO_MARKET_DATA_TOKEN must contain at least 24 characters',
  );
if (!loopback && !token)
  throw new Error(
    'Set CRYPTO_MARKET_DATA_TOKEN before listening outside localhost',
  );
const corsOrigin = args.cors;
if (corsOrigin) {
  let valid = false;
  try {
    const parsed = new URL(corsOrigin);
    valid =
      ['http:', 'https:'].includes(parsed.protocol) &&
      parsed.origin === corsOrigin;
  } catch {}
  if (!valid)
    throw new Error(
      '--cors must be an HTTP or HTTPS origin without a trailing slash',
    );
}

function authorised(request: IncomingMessage): boolean {
  if (!token) return true;
  const supplied = Buffer.from(request.headers.authorization ?? '');
  const expected = Buffer.from('Bearer ' + token);
  return (
    supplied.length === expected.length && timingSafeEqual(supplied, expected)
  );
}

let active = 0;
let streams = 0;
let windowStart = Date.now();
let windowRequests = 0;

const server = createServer(async (request, response) => {
  function send(
    status: number,
    body: unknown,
    type = 'application/json; charset=utf-8',
  ): void {
    if (response.writableEnded || response.destroyed) return;
    response.writeHead(status, {
      'Content-Type': type,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    response.end(
      typeof body === 'string' ? body : JSON.stringify(body, null, 2),
    );
  }
  function problem(status: number, title: string, detail: string): void {
    if (response.headersSent) {
      response.destroy();
      return;
    }
    if (status === 401) response.setHeader('WWW-Authenticate', 'Bearer');
    if (status === 429) response.setHeader('Retry-After', '10');
    send(
      status,
      { title, status, detail },
      'application/problem+json; charset=utf-8',
    );
  }
  function csv(body: string, filename: string): void {
    response.setHeader(
      'Content-Disposition',
      'attachment; filename="' + filename + '"',
    );
    send(200, body, 'text/csv; charset=utf-8');
  }

  let counted = false;
  try {
    const url = new URL(request.url ?? '/', 'http://localhost');
    if (loopback) {
      const allowed = [
        '127.0.0.1:' + port,
        'localhost:' + port,
        '[::1]:' + port,
      ];
      if (!allowed.includes(request.headers.host ?? '')) {
        problem(403, 'Forbidden', 'Unexpected Host header');
        return;
      }
    }
    const origin = request.headers.origin;
    if (origin) {
      if (!corsOrigin || origin !== corsOrigin) {
        problem(403, 'Forbidden', 'Browser origin is not allowed');
        return;
      }
      response.setHeader('Access-Control-Allow-Origin', corsOrigin);
      response.setHeader('Vary', 'Origin');
    }
    if (request.method === 'OPTIONS' && origin && corsOrigin) {
      response.writeHead(204, {
        'Access-Control-Allow-Methods': 'GET, OPTIONS',
        'Access-Control-Allow-Headers': 'Authorization',
      });
      response.end();
      return;
    }
    if (request.method !== 'GET') {
      response.setHeader('Allow', 'GET, OPTIONS');
      problem(405, 'Method Not Allowed', 'This API supports GET requests only');
      return;
    }
    if (url.pathname === '/health') {
      send(200, {
        status: 'ok',
        environment: testnet ? 'Hyperliquid Testnet' : 'Mainnet',
      });
      return;
    }
    if (!authorised(request)) {
      problem(401, 'Unauthorised', 'Send a valid Authorization: Bearer token');
      return;
    }
    if (url.pathname === '/openapi.json') {
      send(200, openapi);
      return;
    }

    const market = url.pathname.match(
      /^\/v1\/markets\/([^/]+)(\/candles|\/orderbooks)?$/,
    );
    const route = market
      ? '/v1/markets/{asset}' + (market[2] ?? '')
      : url.pathname;
    const endpoint = Object.hasOwn(endpoints, route)
      ? endpoints[route]
      : undefined;
    if (!endpoint) {
      problem(
        404,
        'Not Found',
        'See /openapi.json for the available endpoints',
      );
      return;
    }
    const q = url.searchParams;
    for (const key of q.keys()) {
      requireInput(
        endpoint.parameters.some(
          (name) => name === key && p[name].in === 'query',
        ),
        'Unsupported parameter: ' + key,
      );
      requireInput(q.getAll(key).length === 1, 'Specify ' + key + ' only once');
    }

    const exchanges = parseExchanges(q);
    const interval = parseInterval(q);
    const limit = parseInteger(q, 'limit', 24, 1, 100);
    const depth = Number(q.get('depth') ?? '10');
    requireInput([5, 10, 20].includes(depth), 'depth must be 5, 10 or 20');
    const format = q.get('format') ?? 'json';
    requireInput(
      format === 'json' || format === 'csv',
      'format must be json or csv',
    );
    const seconds = parseInteger(q, 'seconds', 15, 10, 300);
    const asset = market ? parseAsset(market[1] ?? '') : 'BTC';
    const assetList = parseAssets(q);

    if (
      route === '/v1/markets/{asset}/candles' ||
      route === '/v1/markets/{asset}'
    ) {
      requireInput(
        !(exchanges.includes('htx') && interval === '1d' && limit > 30),
        'HTX daily candles support a limit of up to 30',
      );
      requireInput(
        !(exchanges.includes('coinbase') && interval === '4h' && limit > 72),
        'Coinbase four-hour candles support a limit of up to 72',
      );
    }

    if (Date.now() - windowStart >= 60_000) {
      windowStart = Date.now();
      windowRequests = 0;
    }
    if (++windowRequests > 120 || active >= 20) {
      problem(429, 'Too Many Requests', 'Try again shortly');
      return;
    }

    if (endpoint.stream) {
      if (streams >= 20) {
        problem(
          429,
          'Too Many Requests',
          'The server already has 20 open streams',
        );
        return;
      }
      streams++;
      let closed = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const close = () => {
        if (closed) return;
        closed = true;
        streams--;
        if (timer) clearTimeout(timer);
      };
      response.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      response.write('retry: 5000\n\n');
      response.on('close', close);
      let sequence = 0;
      const publish = async () => {
        try {
          const result = await tickers(assetList, exchanges);
          if (closed) return;
          const ok = response.write(
            'id: ' +
              ++sequence +
              '\nevent: prices\ndata: ' +
              JSON.stringify(result) +
              '\n\n',
          );
          // Disconnect slow clients rather than buffering unlimited updates.
          if (!ok) {
            response.destroy();
            close();
            return;
          }
        } catch (error) {
          console.error('Stream failed:', errorMessage(error));
          response.destroy();
          close();
          return;
        }
        if (!closed) timer = setTimeout(() => void publish(), seconds * 1000);
      };
      await publish();
      return;
    }

    active++;
    counted = true;
    switch (route) {
      case '/v1/exchanges':
        send(200, {
          data: available.map((exchange) => ({
            exchange,
            sdk: packages[exchange],
            quote: quoteFor(exchange),
            tickerMarket: marketFor(exchange, false),
            candleMarket: marketFor(exchange, true),
          })),
        });
        return;
      case '/v1/tickers': {
        const result = await tickers(assetList, exchanges);
        if (!result.data.length) {
          problem(502, 'Bad Gateway', 'No exchange returned ticker data');
          return;
        }
        if (format === 'csv') {
          csv(
            toCsv(
              result.data.map((t) => ({ ...t })),
              [
                'asset',
                'exchange',
                'symbol',
                'quote',
                'market',
                'price',
                'change24hPercent',
                'high24h',
                'low24h',
                'volume24h',
                'quoteVolume24h',
                'fetchedAt',
              ],
            ),
            'crypto-tickers.csv',
          );
        } else send(200, result);
        return;
      }
      case '/v1/markets/{asset}/candles': {
        const result = await withFallback(asset, exchanges, interval, limit);
        if (!result) {
          problem(502, 'Bad Gateway', 'No exchange returned candle data');
          return;
        }
        if (format === 'csv') {
          csv(
            toCsv(
              result.data.map((c) => ({
                ...c,
                asset,
                exchange: result.exchange,
                quote: result.quote,
                market: result.market,
              })),
              [
                'time',
                'asset',
                'exchange',
                'quote',
                'market',
                'open',
                'high',
                'low',
                'close',
                'volume',
              ],
            ),
            asset + '-candles.csv',
          );
        } else send(200, result);
        return;
      }
      case '/v1/markets/{asset}/orderbooks': {
        const result = await orderBooks(asset, exchanges, depth);
        if (!result.data.length)
          problem(502, 'Bad Gateway', 'No exchange returned an order book');
        else send(200, result);
        return;
      }
      case '/v1/markets/{asset}': {
        const result = await snapshot(asset, exchanges, interval, limit, depth);
        if (!result.data.length)
          problem(502, 'Bad Gateway', 'No exchange returned market data');
        else send(200, result);
        return;
      }
    }
  } catch (error) {
    if (error instanceof InputError) problem(400, 'Bad Request', error.message);
    else {
      console.error('Request failed:', errorMessage(error));
      problem(
        500,
        'Internal Server Error',
        'The server could not complete the request',
      );
    }
  } finally {
    if (counted) active--;
  }
});

if (args.openapi) {
  console.log(JSON.stringify(openapi, null, 2));
} else if (args.help) {
  console.log(
    'Usage: node crypto-market-data-api.mts [--port 4100] [--host 127.0.0.1] [--cors origin] [--testnet] [--openapi]',
  );
} else {
  server.listen(port, host, () => {
    console.log('Crypto market data API listening on port ' + port);
  });
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      server.close();
      server.closeAllConnections();
    });
  }
}
