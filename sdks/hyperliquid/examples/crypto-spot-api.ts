import {
  RestClient as HyperliquidClient,
  type GetCandlesRequest,
  type SpotMetaAndAssetContexts,
} from '@siebly/hyperliquid-api';
import { MainClient as BinanceClient, type KlinesParams } from 'binance';
import { RestClientV5 as BybitClient, type GetKlineParamsV5 } from 'bybit-api';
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
  type GetAdvTradePublicProductCandlesRequest,
} from 'coinbase-api';
import {
  SpotClient as KrakenClient,
  type SpotGetOHLCParams,
} from '@siebly/kraken-api';
import { SpotClient as HtxClient, type SpotGetKlineReq } from '@siebly/htx-api';
import { parseArgs } from 'node:util';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';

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

const parsed = parseArgs({
  allowPositionals: true,
  options: {
    asset: { type: 'string' },
    exchanges: { type: 'string' },
    interval: { type: 'string' },
    candles: { type: 'string' },
    quantity: { type: 'string' },
    format: { type: 'string' },
    out: { type: 'string' },
    port: { type: 'string' },
    testnet: { type: 'boolean', default: false },
    help: { type: 'boolean', default: false },
  },
});
const args = parsed.values;
const testnet = args.testnet ?? false;
const available: Exchange[] = testnet ? ['hyperliquid'] : [...EXCHANGES];
const hyperliquid = new HyperliquidClient({ testnet });
const kraken = new KrakenClient();
const binance = new BinanceClient();
const bybit = new BybitClient();
const okx = new OkxClient();
const bitget = new BitgetClient();
const kucoin = new KucoinClient();
const gateio = new GateClient();
const coinbase = new CoinbaseClient();

function check(ok: boolean, message: unknown): void {
  if (!ok)
    throw new Error(
      typeof message === 'string' ? message : JSON.stringify(message),
    );
}
function krakenAsset(asset: string): string {
  if (asset === 'BTC') return 'XBT';
  if (asset === 'DOGE') return 'XDG';
  return asset;
}

let spotData:
  | { expires: number; value: Promise<SpotMetaAndAssetContexts> }
  | undefined;

function getHyperliquidSpotData(): Promise<SpotMetaAndAssetContexts> {
  if (!spotData || spotData.expires < Date.now()) {
    const value = hyperliquid.getSpotAssetContexts().catch((error: unknown) => {
      spotData = undefined;
      throw error;
    });
    spotData = { expires: Date.now() + 10_000, value };
  }
  return spotData.value;
}

async function listHyperliquidSpot() {
  const [meta, contexts] = await getHyperliquidSpotData();
  const tokens = new Map(meta.tokens.map((token) => [token.index, token]));
  const byCoin = new Map(contexts.map((context) => [context.coin, context]));
  return meta.universe.flatMap((pair) => {
    const base = tokens.get(pair.tokens[0]);
    const quote = tokens.get(pair.tokens[1]);
    if (!base || !quote) return [];
    const context = byCoin.get(pair.name);
    const midpoint = context?.midPx == null ? null : Number(context.midPx);
    return [
      {
        coin: pair.name,
        pair: base.name + '/' + quote.name,
        base: base.name,
        quote: quote.name,
        tokenId: base.tokenId,
        sizeDecimals: base.szDecimals,
        midpoint:
          midpoint !== null && Number.isFinite(midpoint) ? midpoint : null,
        quoteVolume24h: context ? Number(context.dayNtlVlm) : null,
      },
    ];
  });
}

// Hyperliquid Spot lists Unit representations of these assets.
const UNIT_ASSETS: Record<string, { name: string; fullName: string }> = {
  BTC: { name: 'UBTC', fullName: 'Unit Bitcoin' },
  ETH: { name: 'UETH', fullName: 'Unit Ethereum' },
  SOL: { name: 'USOL', fullName: 'Unit Solana' },
};

async function resolveHyperliquidSpot(asset: string) {
  const pairs = (await listHyperliquidSpot()).filter((p) => p.quote === 'USDC');
  const unit = testnet ? undefined : UNIT_ASSETS[asset];
  if (unit) {
    const [meta] = await getHyperliquidSpotData();
    const tokens = new Set(
      meta.tokens
        .filter((t) => t.name === unit.name && t.fullName === unit.fullName)
        .map((t) => t.tokenId),
    );
    const matches = pairs.filter((p) => tokens.has(p.tokenId));
    if (matches.length === 1 && matches[0]) return matches[0];
    if (matches.length > 1)
      throw new Error('Ambiguous Hyperliquid Spot market for ' + asset);
  }
  const exact = pairs.filter((p) => p.base === asset);
  if (exact.length === 1 && exact[0]) return exact[0];
  if (exact.length > 1)
    throw new Error('Ambiguous Hyperliquid Spot market for ' + asset);
  throw new Error('No Hyperliquid Spot market quoted in USDC for ' + asset);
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

const HTX_INTERVALS: Mapping<string> = {
  '1m': '1min',
  '5m': '5min',
  '15m': '15min',
  '1h': '60min',
  '4h': '4hour',
  '1d': '4hour',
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
      const spot = await resolveHyperliquidSpot(base);
      const params: GetCandlesRequest = {
        coin: spot.coin,
        interval,
        startTime: w.start,
        endTime: last,
      };
      const rows = await hyperliquid.getCandles(params);
      return rowsOrThrow(rows, exchange).map((k) =>
        candle(s, spot.pair, k.t, k.o, k.h, k.l, k.c, k.v),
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
      const symbol = pair.toLowerCase();
      const period = HTX_INTERVALS[interval];
      const size = Math.min(
        2000,
        Math.ceil((Date.now() - w.start) / INTERVAL_MS[interval]) + 2,
      );
      const params: SpotGetKlineReq = { symbol, period, size };
      const res = await htxSpot.getKlines(params);
      if (res.status !== 'ok') throw new Error('htx candle request failed');
      return rowsOrThrow(res.data, exchange).map((k) =>
        candle(
          s,
          symbol,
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
  milliseconds = 20_000,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      request,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(exchange + ' request timed out')),
          milliseconds,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

type Quote = 'USD' | 'USDC' | 'USDT';

function quoteFor(exchange: Exchange): Quote {
  return exchange === 'hyperliquid'
    ? 'USDC'
    : exchange === 'coinbase' || exchange === 'kraken'
      ? 'USD'
      : 'USDT';
}

function marketFor(): 'spot' {
  return 'spot';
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
      const spot = await resolveHyperliquidSpot(asset);
      const book = await hyperliquid.getOrderBook({ coin: spot.coin });
      const [bidRows, askRows] = book.levels;
      return {
        symbol: spot.pair,
        bids: bidRows.map((l) => bookLevel(l.px, l.sz)),
        asks: askRows.map((l) => bookLevel(l.px, l.sz)),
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

interface Settings {
  asset: string;
  exchanges: Exchange[];
  interval: Interval;
  count: number;
  quantity: number | null;
  format: 'json' | 'csv';
}

const SNAPSHOT_OPTIONS = [
  'asset',
  'exchanges',
  'interval',
  'candles',
  'quantity',
  'format',
];

function validateQuery(q: URLSearchParams, allowed: string[]) {
  const seen = new Set<string>();
  for (const key of q.keys()) {
    requireInput(allowed.includes(key), 'Unsupported parameter: ' + key);
    requireInput(!seen.has(key), 'Duplicate parameter: ' + key);
    seen.add(key);
  }
}

function settings(q: URLSearchParams): Settings {
  validateQuery(q, SNAPSHOT_OPTIONS);
  const format = q.get('format') ?? 'json';
  requireInput(
    format === 'json' || format === 'csv',
    'Format must be json or csv',
  );
  let quantity: number | null = null;
  const raw = q.get('quantity');
  if (raw !== null) {
    requireInput(
      /^\d+(\.\d+)?$/.test(raw),
      'quantity must be a positive decimal number in the base asset',
    );
    quantity = Number(raw);
    requireInput(
      Number.isFinite(quantity) && quantity > 0 && quantity <= 1_000_000_000,
      'quantity must be greater than 0 and no more than 1000000000',
    );
  }
  return {
    asset: parseAsset(q.get('asset') ?? 'BTC'),
    exchanges: parseExchanges(q),
    interval: parseInterval(q),
    count: parseInteger(q, 'candles', 24, 2, 200),
    quantity,
    format,
  };
}

function estimate(
  levels: Level[],
  quantity: number,
  midpoint: number,
  side: 'buy' | 'sell',
) {
  let remaining = quantity;
  let filled = 0;
  let total = 0;
  let usedLevels = 0;
  for (const level of levels) {
    if (remaining <= 0) break;
    const size = Math.min(remaining, level.size);
    filled += size;
    total += size * level.price;
    remaining = quantity - filled;
    usedLevels++;
    if (remaining <= quantity * 1e-12) {
      remaining = 0;
      break;
    }
  }
  const averagePrice = filled > 0 ? total / filled : null;
  const difference =
    averagePrice === null
      ? null
      : side === 'buy'
        ? averagePrice - midpoint
        : midpoint - averagePrice;
  return {
    requestedQuantity: quantity,
    filledQuantity: filled,
    unfilledQuantity: remaining,
    complete: remaining === 0,
    averagePrice,
    total,
    usedLevels,
    differenceFromMidpointPercent:
      difference === null ? null : (difference / midpoint) * 100,
  };
}

function summariseBook(raw: RawBook, quantity: number | null) {
  const bids = raw.bids
    .filter((l) => l.size > 0)
    .sort((a, b) => b.price - a.price)
    .slice(0, 20);
  const asks = raw.asks
    .filter((l) => l.size > 0)
    .sort((a, b) => a.price - b.price)
    .slice(0, 20);
  const bid = bids[0];
  const ask = asks[0];
  if (!bid || !ask) throw new Error('The order book has an empty side');
  if (bid.price > ask.price) throw new Error('The order book is crossed');
  const midpoint = (bid.price + ask.price) / 2;
  const within = (levels: Level[]) =>
    levels
      .filter((l) => Math.abs(l.price - midpoint) / midpoint <= 0.005)
      .reduce((sum, l) => sum + l.price * l.size, 0);
  return {
    symbol: raw.symbol,
    bestBid: bid.price,
    bestAsk: ask.price,
    midpoint,
    spreadBasisPoints: ((ask.price - bid.price) / midpoint) * 10_000,
    bidValueWithinHalfPercent: within(bids),
    askValueWithinHalfPercent: within(asks),
    ...(quantity === null
      ? {}
      : {
          buy: estimate(asks, quantity, midpoint, 'buy'),
          sell: estimate(bids, quantity, midpoint, 'sell'),
        }),
  };
}

function summariseHistory(data: Download) {
  const rows = data.candles;
  const first = rows[0];
  const last = rows[rows.length - 1];
  if (!first || !last)
    throw new Error(data.error ?? 'No completed candles returned');
  let baseVolume = 0;
  let approximateQuoteVolume = 0;
  for (const c of rows) {
    baseVolume += c.volume;
    approximateQuoteVolume += ((c.high + c.low + c.close) / 3) * c.volume;
  }
  return {
    symbol: first.symbol,
    open: first.open,
    close: last.close,
    high: Math.max(...rows.map((c) => c.high)),
    low: Math.min(...rows.map((c) => c.low)),
    changePercent:
      first.open > 0 ? ((last.close - first.open) / first.open) * 100 : null,
    baseVolume,
    approximateQuoteVolume,
    approximateVwap:
      baseVolume > 0 ? approximateQuoteVolume / baseVolume : null,
    completedCandles: rows.length,
    missingCandles: data.missing.length,
    candles: rows.map((c) => ({
      time: new Date(c.timestamp).toISOString(),
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume: c.volume,
    })),
  };
}

type Settled<T> = { data: T; error: null } | { data: null; error: string };

async function settle<T>(work: () => Promise<T>): Promise<Settled<T>> {
  try {
    return { data: await work(), error: null };
  } catch (error) {
    return { data: null, error: errorMessage(error) };
  }
}

async function hyperliquidComparison(asset: string) {
  return settle(async () => {
    const [spotList, perps] = await withTimeout(
      Promise.all([listHyperliquidSpot(), hyperliquid.getPerpAssetContexts()]),
      'hyperliquid',
    );
    const spot = await resolveHyperliquidSpot(asset);
    const current = spotList.find((p) => p.coin === spot.coin);
    const [meta, contexts] = perps;
    const index = meta.universe.findIndex(
      (p) => p.name === asset && !p.isDelisted,
    );
    const context = index < 0 ? undefined : contexts[index];
    if (
      !current ||
      current.midpoint === null ||
      current.midpoint <= 0 ||
      !context
    )
      throw new Error(
        'No comparable Hyperliquid Spot and perpetual market for ' + asset,
      );
    const perpetualMark = Number(context.markPx);
    if (!Number.isFinite(perpetualMark) || perpetualMark <= 0)
      throw new Error('Invalid Hyperliquid perpetual price');
    return {
      asset,
      spotPair: current.pair,
      spotMidpoint: current.midpoint,
      perpetualCoin: asset,
      perpetualMark,
      perpetualPremiumPercent:
        ((perpetualMark - current.midpoint) / current.midpoint) * 100,
      fundingRate: Number(context.funding),
      openInterest: Number(context.openInterest),
    };
  });
}

async function snapshot(s: Settings) {
  const step = INTERVAL_MS[s.interval];
  const end = Math.floor(Date.now() / step) * step;
  const start = end - s.count * step;
  const results = await Promise.all(
    s.exchanges.map(async (exchange) => {
      const [book, history] = await Promise.all([
        settle(async () =>
          summariseBook(
            await withTimeout(requestBook(exchange, s.asset, 20), exchange),
            s.quantity,
          ),
        ),
        settle(async () =>
          summariseHistory(
            await download(
              { exchange, asset: s.asset, interval: s.interval },
              start,
              end,
            ),
          ),
        ),
      ]);
      return {
        exchange,
        sdk: packages[exchange],
        market: marketFor(),
        quote: quoteFor(exchange),
        book: book.data,
        history: history.data,
        errors: {
          ...(book.error ? { book: book.error } : {}),
          ...(history.error ? { history: history.error } : {}),
        },
      };
    }),
  );

  // Compare like for like: quotes are grouped by their quote currency.
  const summaries = (['USDC', 'USD', 'USDT'] as const).flatMap((quote) => {
    const quoted = results.flatMap((r) =>
      r.quote === quote && r.book
        ? [{ exchange: r.exchange, book: r.book }]
        : [],
    );
    if (!quoted.length) return [];
    const byAsk = [...quoted].sort((a, b) => a.book.bestAsk - b.book.bestAsk);
    const byBid = [...quoted].sort((a, b) => b.book.bestBid - a.book.bestBid);
    const lowestAsk = byAsk[0];
    const highestBid = byBid[0];
    const mids = quoted.map((q) => q.book.midpoint).sort((a, b) => a - b);
    const middle = Math.floor(mids.length / 2);
    const mid =
      mids.length % 2 === 1
        ? mids[middle] ?? null
        : ((mids[middle - 1] ?? 0) + (mids[middle] ?? 0)) / 2;
    return [
      {
        quote,
        exchanges: quoted.length,
        medianMidpoint: mid,
        lowestAsk: lowestAsk
          ? { exchange: lowestAsk.exchange, price: lowestAsk.book.bestAsk }
          : null,
        highestBid: highestBid
          ? { exchange: highestBid.exchange, price: highestBid.book.bestBid }
          : null,
      },
    ];
  });

  return {
    asset: s.asset,
    network: testnet ? 'testnet' : 'mainnet',
    generatedAt: new Date().toISOString(),
    interval: s.interval,
    start: new Date(start).toISOString(),
    end: new Date(end).toISOString(),
    partial: results.some(
      (r) => !r.book || !r.history || r.history.missingCandles > 0,
    ),
    summaries,
    hyperliquid: s.exchanges.includes('hyperliquid')
      ? await hyperliquidComparison(s.asset)
      : null,
    exchanges: results,
  };
}

type Snapshot = Awaited<ReturnType<typeof snapshot>>;

function csvCell(value: string | number | boolean | null): string {
  if (value === null) return '';
  const text = String(value);
  const safe =
    typeof value === 'string' && /^[=+\-@\t\r]/.test(text) ? "'" + text : text;
  return '"' + safe.replaceAll('"', '""') + '"';
}

function toCsv(report: Snapshot): string {
  const rows: (string | number | boolean | null)[][] = [
    [
      'exchange',
      'market',
      'symbol',
      'quote',
      'best_bid',
      'best_ask',
      'midpoint',
      'spread_basis_points',
      'history_change_percent',
      'history_base_volume',
      'completed_candles',
      'missing_candles',
      'buy_average_price',
      'buy_complete',
      'sell_average_price',
      'sell_complete',
      'errors',
    ],
  ];
  for (const r of report.exchanges) {
    rows.push([
      r.exchange,
      r.market,
      r.book?.symbol ?? r.history?.symbol ?? null,
      r.quote,
      r.book?.bestBid ?? null,
      r.book?.bestAsk ?? null,
      r.book?.midpoint ?? null,
      r.book?.spreadBasisPoints ?? null,
      r.history?.changePercent ?? null,
      r.history?.baseVolume ?? null,
      r.history?.completedCandles ?? null,
      r.history?.missingCandles ?? null,
      r.book?.buy?.averagePrice ?? null,
      r.book?.buy?.complete ?? null,
      r.book?.sell?.averagePrice ?? null,
      r.book?.sell?.complete ?? null,
      Object.entries(r.errors)
        .map(([key, value]) => key + ': ' + value)
        .join('; '),
    ]);
  }
  return rows.map((row) => row.map(csvCell).join(',')).join('\n') + '\n';
}

function formatOutput(report: Snapshot, format: Settings['format']): string {
  return format === 'csv'
    ? toCsv(report)
    : JSON.stringify(report, null, 2) + '\n';
}

function noData(report: Snapshot): boolean {
  return report.exchanges.every((r) => !r.book && !r.history);
}

async function hyperliquidMarkets() {
  const markets = await withTimeout(listHyperliquidSpot(), 'hyperliquid');
  return {
    exchange: 'hyperliquid',
    network: testnet ? 'testnet' : 'mainnet',
    count: markets.length,
    markets: markets.sort(
      (a, b) => (b.quoteVolume24h ?? 0) - (a.quoteVolume24h ?? 0),
    ),
  };
}

class NoDataError extends Error {}

function serve(port: number) {
  const cache = new Map<
    string,
    { expires: number; value: Promise<Snapshot> }
  >();
  function getSnapshot(s: Settings): Promise<Snapshot> {
    const key = JSON.stringify({ ...s, format: 'json' });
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
    const value = snapshot(s).then((report) => {
      if (noData(report))
        throw new NoDataError('No exchange returned Spot data');
      return report;
    });
    cache.set(key, { expires: now + 10_000, value });
    value.catch(() => {
      if (cache.get(key)?.value === value) cache.delete(key);
    });
    return value;
  }

  const server = createServer(async (request, response) => {
    const send = (status: number, body: string, type = 'application/json') => {
      response.writeHead(status, {
        'Content-Type': type + '; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      response.end(request.method === 'HEAD' ? undefined : body);
    };
    try {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        response.setHeader('Allow', 'GET, HEAD');
        send(405, JSON.stringify({ error: 'Use GET or HEAD' }));
        return;
      }
      const url = new URL(request.url ?? '/', 'http://localhost');
      if (url.pathname === '/health') {
        validateQuery(url.searchParams, []);
        send(200, JSON.stringify({ status: 'ok' }));
        return;
      }
      if (url.pathname === '/hyperliquid/spot-markets') {
        validateQuery(url.searchParams, []);
        send(200, JSON.stringify(await hyperliquidMarkets()));
        return;
      }
      if (url.pathname === '/spot') {
        const s = settings(url.searchParams);
        const report = await getSnapshot(s);
        send(
          200,
          formatOutput(report, s.format),
          s.format === 'csv' ? 'text/csv' : 'application/json',
        );
        return;
      }
      if (url.pathname === '/') {
        validateQuery(url.searchParams, []);
        send(
          200,
          JSON.stringify({
            endpoints: [
              '/health',
              '/hyperliquid/spot-markets',
              '/spot?asset=BTC&interval=1h&candles=24&quantity=0.01',
            ],
          }),
        );
        return;
      }
      send(404, JSON.stringify({ error: 'Not found' }));
    } catch (error) {
      const status =
        error instanceof InputError
          ? 400
          : error instanceof NoDataError
            ? 502
            : 500;
      if (status === 500) console.error(errorMessage(error));
      send(
        status,
        JSON.stringify({
          error:
            status === 500
              ? 'Unable to read Spot market data'
              : errorMessage(error),
        }),
      );
    }
  });
  server.listen(port, '127.0.0.1', () => {
    const address = server.address();
    const actual = address && typeof address === 'object' ? address.port : port;
    console.error('Crypto Spot API listening on http://127.0.0.1:' + actual);
  });
}

async function main() {
  if (args.help) {
    console.log(
      [
        'Usage: npx tsx crypto-spot-api.ts [snapshot|markets|serve] [options]',
        '  --asset BTC             Base asset (default BTC)',
        '  --exchanges LIST        Comma-separated exchanges (default all 10)',
        '  --interval 1h           1m, 5m, 15m, 1h, 4h or 1d',
        '  --candles 24            Completed candles, 2 to 200',
        '  --quantity 0.01         Estimate buys and sells for this base quantity',
        '  --format json|csv       Snapshot output format',
        '  --out FILE              Write output to a new file',
        '  --port 4200             Local server port',
        '  --testnet               Use Hyperliquid Testnet only',
      ].join('\n'),
    );
    return;
  }
  if (parsed.positionals.length > 1)
    throw new InputError('Use one command: snapshot, markets or serve');
  const command = parsed.positionals[0] ?? 'snapshot';
  const q = new URLSearchParams();
  for (const key of SNAPSHOT_OPTIONS) {
    const value = args[key as keyof typeof args];
    if (typeof value === 'string') q.set(key, value);
  }
  if (command === 'serve') {
    requireInput(
      [...q.keys()].length === 0 && args.out === undefined,
      'Pass snapshot parameters to the HTTP endpoint when running the server',
    );
    const p = new URLSearchParams();
    if (args.port !== undefined) p.set('port', args.port);
    serve(parseInteger(p, 'port', 4200, 0, 65535));
    return;
  }
  requireInput(args.port === undefined, '--port is only used with serve');
  let output: string;
  if (command === 'markets') {
    requireInput(
      [...q.keys()].every((key) => key === 'format'),
      'The markets command accepts only --format and --out',
    );
    requireInput(
      args.format === undefined || args.format === 'json',
      'The markets command supports JSON only',
    );
    output = JSON.stringify(await hyperliquidMarkets(), null, 2) + '\n';
  } else if (command === 'snapshot') {
    const s = settings(q);
    const report = await snapshot(s);
    output = formatOutput(report, s.format);
    if (noData(report)) process.exitCode = 1;
  } else {
    throw new InputError('Unknown command: ' + command);
  }
  if (args.out !== undefined) {
    await writeFile(args.out, output, { flag: 'wx' });
    console.error('Saved ' + args.out);
  } else {
    process.stdout.write(output);
  }
}

main().catch((error: unknown) => {
  console.error(errorMessage(error));
  process.exitCode = 1;
});
