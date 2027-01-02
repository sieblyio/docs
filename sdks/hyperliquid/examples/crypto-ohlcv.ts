import { writeFile } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { parseArgs } from 'node:util';
import { WebsocketClient as HyperliquidWebsocket } from '@siebly/hyperliquid-api';
import { WebsocketClient as BinanceWebsocket, WS_KEY_MAP as BinanceKeys } from 'binance';
import { WebsocketClient as BybitWebsocket } from 'bybit-api';
import { WebsocketClient as OkxWebsocket, type WsPublicKlineChannel } from 'okx-api';
import {
  WebsocketClientV3 as BitgetWebsocket,
  WS_KEY_MAP as BitgetKeys,
  type BitgetInstTypeV3,
  type WsTopicRequest as BitgetTopicRequest,
  type WsTopicV3 as BitgetTopic,
} from 'bitget-api';
import { WebsocketClient as KucoinWebsocket } from 'kucoin-api';
import { WebsocketClient as GateWebsocket } from 'gateio-api';
import { WebsocketClient as CoinbaseWebsocket, WS_KEY_MAP as CoinbaseKeys } from 'coinbase-api';
import { WebsocketClient as KrakenWebsocket, WS_KEY_MAP as KrakenKeys } from '@siebly/kraken-api';
import { WebsocketClient as HtxWebsocket } from '@siebly/htx-api';
import { RestClient as HyperliquidClient, type GetCandlesRequest } from '@siebly/hyperliquid-api';
import { MainClient as BinanceClient, type KlinesParams } from 'binance';
import { RestClientV5 as BybitClient, type GetKlineParamsV5 } from 'bybit-api';
import { RestClient as OkxClient, type CandleRequest } from 'okx-api';
import {
  RestClientV2 as BitgetClient,
  type SpotCandlesRequestV2,
  type SpotHistoricCandlesRequestV2,
  type SpotCandlestickV2,
} from 'bitget-api';
import { SpotClient as KucoinClient, type GetSpotKlinesRequest } from 'kucoin-api';
import { RestClient as GateClient, type GetSpotCandlesReq } from 'gateio-api';
import {
  CBAdvancedTradeClient as CoinbaseClient,
  type GetAdvTradePublicProductCandlesRequest,
} from 'coinbase-api';
import { SpotClient as KrakenClient, type SpotGetOHLCParams } from '@siebly/kraken-api';
import { FuturesClient as HtxClient, type FuturesGetKlinesReq } from '@siebly/htx-api';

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
const COINBASE_INTERVALS: Mapping<GetAdvTradePublicProductCandlesRequest['granularity']> = {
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
    if (value === undefined || value === null || value === '' || !Number.isFinite(Number(value))) {
      throw new Error(`${s.exchange} returned an invalid ${name} value for ${symbol}`);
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
  if (!Array.isArray(rows)) throw new Error(`${exchange} returned an invalid candle response`);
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
const htx = new HtxClient();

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
      const params: GetCandlesRequest = { coin: base, interval, startTime: w.start, endTime: last };
      const rows = await hyperliquid.getCandles(params);
      return rowsOrThrow(rows, exchange).map((k) => candle(s, base, k.t, k.o, k.h, k.l, k.c, k.v));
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
        candle(s, symbol, Number(k.start) * 1000, k.open, k.high, k.low, k.close, k.volume),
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
      if (!Array.isArray(rows)) throw new Error('kraken returned an invalid candle response');
      return rows.map((k) => candle(s, symbol, Number(k[0]) * 1000, k[1], k[2], k[3], k[4], k[6]));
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
        candle(s, dashed, k.id * 1000, k.open, k.high, k.low, k.close, k.amount),
      );
    }
    default: {
      const exhaustive: never = exchange;
      throw new Error(`Unsupported exchange "${String(exhaustive)}"`);
    }
  }
}

async function withTimeout<T>(request: Promise<T>, exchange: Exchange): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      request,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${exchange} request timed out`)), 20_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error !== null && typeof error === 'object') {
    if ('body' in error && error.body !== null && typeof error.body === 'object') {
      const body = error.body;
      if ('msg' in body && typeof body.msg === 'string') return body.msg;
      if ('message' in body && typeof body.message === 'string') return body.message;
    }
    if ('message' in error && typeof error.message === 'string') return error.message;
  }
  return String(error);
}

interface ChartCandle {
  exchange: Exchange;
  symbol: string;
  intervalMinutes: number;
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  closed: boolean;
  complete: boolean;
}

interface Feed {
  exchange: Exchange;
  sourceInterval: Interval;
  candles: Map<number, Candle>;
  updates: number;
  requests: number;
  error?: string;
  pending?: Candle[] | undefined;
  refreshing: boolean;
}

const OKX_STREAM: Mapping<WsPublicKlineChannel> = {
  '1m': 'candle1m',
  '5m': 'candle5m',
  '15m': 'candle15m',
  '1h': 'candle1H',
  '4h': 'candle4H',
  '1d': 'candle1Dutc',
};
const BITGET_STREAM: Mapping<string> = {
  '1m': '1m',
  '5m': '5m',
  '15m': '15m',
  '1h': '1H',
  '4h': '4H',
  '1d': '1Dutc',
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
function isInterval(value: string): value is Interval {
  return Object.hasOwn(INTERVAL_MS, value);
}
function isExchange(value: string): value is Exchange {
  return Object.hasOwn(PAGE_SIZE, value);
}
function positive(value: string, name: string, max: number, min = 0): number {
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < min || n > max) {
    throw new Error(`--${name} must be an integer from ${min} to ${max}`);
  }
  return n;
}

async function main() {
  const allExchanges = Object.keys(PAGE_SIZE).filter(isExchange);
  const { values } = parseArgs({
    options: {
      asset: { type: 'string', default: 'BTC' },
      interval: { type: 'string', default: '5m' },
      resample: { type: 'string' },
      count: { type: 'string', default: '120' },
      exchanges: { type: 'string', default: allExchanges.join(',') },
      live: { type: 'boolean', default: false },
      serve: { type: 'boolean', default: false },
      seconds: { type: 'string' },
      port: { type: 'string', default: '8080' },
      csv: { type: 'string', default: 'chart-candles.csv' },
      json: { type: 'string', default: 'chart-candles.json' },
    },
  });
  const assetInput = values.asset.trim();
  if (!/^[A-Za-z0-9]{1,20}$/.test(assetInput)) {
    throw new Error('--asset must be an asset ticker such as BTC, ETH or SOL');
  }
  const asset = /^k[A-Z0-9]+$/.test(assetInput) ? assetInput : assetInput.toUpperCase();
  const requestedInterval = values.interval;
  if (!isInterval(requestedInterval)) {
    throw new Error('--interval must be one of ' + Object.keys(INTERVAL_MS).join(', '));
  }
  const interval: Interval = requestedInterval;
  const selected = [...new Set(values.exchanges.split(',').map((v) => v.trim().toLowerCase()))].map(
    (v) => {
      if (!isExchange(v)) throw new Error(`Unknown exchange "${v}"`);
      return v;
    },
  );

  let target = INTERVAL_MS[interval];
  if (values.resample !== undefined) {
    const match = /^([1-9]\d*)(m|h|d)$/.exec(values.resample);
    if (!match) throw new Error('--resample must look like 30m, 2h or 1d');
    const unit = match[2] === 'm' ? 60_000 : match[2] === 'h' ? 3_600_000 : 86_400_000;
    target = Number(match[1]) * unit;
    if (target < INTERVAL_MS[interval] || target % INTERVAL_MS[interval] !== 0) {
      throw new Error('--resample must be a whole multiple of --interval');
    }
    if (target > 86_400_000 || 86_400_000 % target !== 0) {
      throw new Error('--resample must divide one UTC day into equal intervals');
    }
  }

  const count = positive(values.count, 'count', 5000, 1);
  const port = positive(values.port, 'port', 65535, 1);
  const streaming = values.live || values.serve;
  const seconds =
    values.seconds === undefined
      ? values.serve
        ? 0
        : 30
      : positive(values.seconds, 'seconds', 86_400);
  if (values.seconds !== undefined && !streaming) {
    throw new Error('--seconds requires --live or --serve');
  }
  if (values.csv === values.json) throw new Error('--csv and --json must use different file names');

  const current = Math.floor(Date.now() / target) * target;
  let start = current - (count - 1) * target;
  if (start < 0) throw new Error('The requested range starts before 1970');

  function sourceFor(exchange: Exchange): Interval {
    if (exchange === 'coinbase' && interval === '4h') return '1h';
    if ((exchange === 'htx' || exchange === 'bitget') && interval === '1d') return '4h';
    return interval;
  }
  function symbolFor(exchange: Exchange): string {
    switch (exchange) {
      case 'hyperliquid':
        return asset;
      case 'binance':
      case 'bybit':
      case 'bitget':
        return asset + 'USDT';
      case 'gateio':
        return asset + '_USDT';
      case 'coinbase':
      case 'kraken':
        return asset + (exchange === 'coinbase' ? '-USD' : 'USD');
      case 'okx':
      case 'kucoin':
      case 'htx':
        return asset + '-USDT';
    }
  }

  const feeds = new Map<Exchange, Feed>();
  for (const exchange of selected) {
    const sourceInterval = sourceFor(exchange);
    if (target % INTERVAL_MS[sourceInterval] !== 0) {
      throw new Error(`${exchange} cannot build this interval`);
    }
    if ((count * target) / INTERVAL_MS[sourceInterval] > 5000) {
      throw new Error(`${exchange} would need more than 5,000 source candles. Reduce --count.`);
    }
    feeds.set(exchange, {
      exchange,
      sourceInterval,
      candles: new Map(),
      updates: 0,
      requests: 0,
      pending: [],
      refreshing: false,
    });
  }

  let stopped = false;
  const closers: (() => void)[] = [];
  const noop = () => {};
  const logger = { trace: noop, info: noop, error: noop };
  const subscriptions: (() => unknown)[] = [];

  function receive(feed: Feed, values: unknown[], streamingLive = true) {
    if (stopped || values.length !== 6) return;
    const [timestamp, open, high, low, close, volume] = values;
    const valid = (v: unknown): v is string | number =>
      (typeof v === 'string' || typeof v === 'number') && v !== '' && Number.isFinite(Number(v));
    if (
      !valid(timestamp) ||
      !valid(open) ||
      !valid(high) ||
      !valid(low) ||
      !valid(close) ||
      !valid(volume)
    )
      return;
    const time = Number(timestamp);
    if (time < start || time % INTERVAL_MS[feed.sourceInterval] !== 0) return;
    const row = candle(
      { exchange: feed.exchange, asset, interval: feed.sourceInterval },
      symbolFor(feed.exchange),
      time,
      open,
      high,
      low,
      close,
      volume,
    );
    feed.candles.set(time, row);
    feed.pending?.push(row);
    if (streamingLive) feed.updates++;
  }

  const lastReported = new Map<Exchange, number>();
  function report(feed: Feed, problem: string) {
    if (stopped) return;
    const now = Date.now();
    if (now - (lastReported.get(feed.exchange) ?? 0) < 10_000) return;
    lastReported.set(feed.exchange, now);
    console.error(feed.exchange + ': ' + problem);
  }

  for (const feed of streaming ? feeds.values() : []) {
    const { exchange, sourceInterval } = feed;
    const symbol = symbolFor(exchange);
    switch (exchange) {
      case 'hyperliquid': {
        const ws = new HyperliquidWebsocket({}, logger);
        ws.on('exception', () => report(feed, 'WebSocket error'));
        ws.on('message', (event) => {
          if (event.channel !== 'candle') return;
          const k = event.data;
          if (k.s === symbol && k.i === sourceInterval) {
            receive(feed, [k.t, k.o, k.h, k.l, k.c, k.v]);
          }
        });
        closers.push(() => ws.closeAll());
        subscriptions.push(() =>
          ws.subscribe({ type: 'candle', coin: asset, interval: sourceInterval }),
        );
        break;
      }
      case 'binance': {
        const ws = new BinanceWebsocket({}, logger);
        ws.on('exception', () => report(feed, 'WebSocket error'));
        ws.on('message', (message: unknown) => {
          if (!isRecord(message) || message.e !== 'kline' || !isRecord(message.k)) return;
          const k = message.k;
          if (k.s === symbol && k.i === sourceInterval) {
            receive(feed, [k.t, k.o, k.h, k.l, k.c, k.v]);
          }
        });
        closers.push(() => ws.closeAll());
        subscriptions.push(() => ws.subscribeSpotKline(symbol, sourceInterval, BinanceKeys.main3));
        break;
      }
      case 'bybit': {
        const ws = new BybitWebsocket({}, logger);
        const topic = 'kline.' + BYBIT_INTERVALS[sourceInterval] + '.' + symbol;
        ws.on('exception', () => report(feed, 'WebSocket error'));
        ws.on('update', (message: unknown) => {
          if (!isRecord(message) || message.topic !== topic || !Array.isArray(message.data)) return;
          for (const k of message.data) {
            if (isRecord(k)) receive(feed, [k.start, k.open, k.high, k.low, k.close, k.volume]);
          }
        });
        closers.push(() => ws.closeAll());
        subscriptions.push(() => Promise.all(ws.subscribeV5([topic], 'spot')));
        break;
      }
      case 'okx': {
        const ws = new OkxWebsocket({}, logger);
        const channel = OKX_STREAM[sourceInterval];
        ws.on('exception', () => report(feed, 'WebSocket error'));
        ws.on('update', (message: unknown) => {
          if (!isRecord(message) || !isRecord(message.arg) || !Array.isArray(message.data)) return;
          if (message.arg.channel !== channel || message.arg.instId !== symbol) return;
          for (const k of message.data) {
            if (Array.isArray(k)) receive(feed, [k[0], k[1], k[2], k[3], k[4], k[5]]);
          }
        });
        closers.push(() => ws.closeAll());
        subscriptions.push(() => Promise.all(ws.subscribe([{ channel, instId: symbol }])));
        break;
      }
      case 'bitget': {
        const ws = new BitgetWebsocket({}, logger);
        const bar = BITGET_STREAM[sourceInterval];
        ws.on('exception', () => report(feed, 'WebSocket error'));
        ws.on('update', (message: unknown) => {
          if (!isRecord(message) || !isRecord(message.arg) || !Array.isArray(message.data)) return;
          const arg = message.arg;
          if (arg.topic !== 'kline' || arg.symbol !== symbol || arg.interval !== bar) return;
          for (const k of message.data) {
            if (isRecord(k)) receive(feed, [k.start, k.open, k.high, k.low, k.close, k.volume]);
          }
        });
        const request: BitgetTopicRequest<
          BitgetTopic,
          { instType: BitgetInstTypeV3; symbol: string; interval: string }
        >[] = [{ topic: 'kline', payload: { instType: 'spot', symbol, interval: bar } }];
        closers.push(() => ws.closeAll());
        subscriptions.push(() => ws.subscribe(request, BitgetKeys.v3Public));
        break;
      }
      case 'kucoin': {
        const ws = new KucoinWebsocket({}, logger);
        const topic = '/market/candles:' + symbol + '_' + KUCOIN_INTERVALS[sourceInterval];
        ws.on('exception', () => report(feed, 'WebSocket error'));
        ws.on('update', (message: unknown) => {
          if (!isRecord(message) || message.topic !== topic || !isRecord(message.data)) return;
          const k = message.data.candles;
          if (Array.isArray(k)) {
            receive(feed, [Number(k[0]) * 1000, k[1], k[3], k[4], k[2], k[5]]);
          }
        });
        closers.push(() => ws.closeAll());
        subscriptions.push(() => ws.subscribe([topic], 'spotPublicV1'));
        break;
      }
      case 'gateio': {
        const ws = new GateWebsocket({}, logger);
        ws.on('exception', () => report(feed, 'WebSocket error'));
        ws.on('update', (message: unknown) => {
          if (!isRecord(message) || message.channel !== 'spot.candlesticks') return;
          const k = message.result;
          if (isRecord(k) && k.n === sourceInterval + '_' + symbol) {
            // Gate.io sends quote-currency volume in v and base-currency volume in a.
            receive(feed, [Number(k.t) * 1000, k.o, k.h, k.l, k.c, k.a]);
          }
        });
        closers.push(() => ws.closeAll());
        subscriptions.push(() =>
          ws.subscribe({ topic: 'spot.candlesticks', payload: [sourceInterval, symbol] }, 'spotV4'),
        );
        break;
      }
      case 'coinbase': {
        // The Coinbase candles channel publishes five-minute candles only.
        if (sourceInterval !== '5m') break;
        const ws = new CoinbaseWebsocket({}, logger);
        ws.on('exception', () => report(feed, 'WebSocket error'));
        ws.on('update', (message: unknown) => {
          if (!isRecord(message) || message.channel !== 'candles' || !Array.isArray(message.events))
            return;
          for (const event of message.events) {
            if (!isRecord(event) || !Array.isArray(event.candles)) continue;
            for (const k of event.candles) {
              if (isRecord(k) && k.product_id === symbol) {
                receive(feed, [Number(k.start) * 1000, k.open, k.high, k.low, k.close, k.volume]);
              }
            }
          }
        });
        closers.push(() => ws.closeAll());
        subscriptions.push(() =>
          ws.subscribe(
            [{ topic: 'candles', payload: { product_ids: [symbol] } }, { topic: 'heartbeats' }],
            CoinbaseKeys.advTradeMarketData,
          ),
        );
        break;
      }
      case 'kraken': {
        const ws = new KrakenWebsocket({}, logger);
        const pair = asset + '/USD';
        const minutes = INTERVAL_MS[sourceInterval] / 60_000;
        ws.on('exception', () => report(feed, 'WebSocket error'));
        ws.on('message', (message: unknown) => {
          if (!isRecord(message) || message.channel !== 'ohlc' || !Array.isArray(message.data))
            return;
          for (const k of message.data) {
            if (
              isRecord(k) &&
              k.symbol === pair &&
              k.interval === minutes &&
              typeof k.interval_begin === 'string'
            ) {
              receive(feed, [
                Date.parse(k.interval_begin),
                k.open,
                k.high,
                k.low,
                k.close,
                k.volume,
              ]);
            }
          }
        });
        closers.push(() => ws.closeAll());
        subscriptions.push(() =>
          ws.subscribe(
            {
              topic: 'ohlc',
              payload: { symbol: [pair], interval: KRAKEN_INTERVALS[sourceInterval] },
            },
            KrakenKeys.spotPublicV2,
          ),
        );
        break;
      }
      case 'htx': {
        const ws = new HtxWebsocket({}, logger);
        const topic = 'market.' + symbol + '.kline.' + HTX_INTERVALS[sourceInterval];
        ws.on('exception', () => report(feed, 'WebSocket error'));
        ws.on('message', (message: unknown) => {
          if (!isRecord(message) || message.ch !== topic || !isRecord(message.tick)) return;
          const k = message.tick;
          receive(feed, [Number(k.id) * 1000, k.open, k.high, k.low, k.close, k.amount]);
        });
        closers.push(() => ws.closeAll());
        subscriptions.push(() => ws.subscribe(topic, 'linearSwapPublic'));
        break;
      }
      default: {
        const exhaustive: never = exchange;
        throw new Error('Unsupported exchange ' + String(exhaustive));
      }
    }
  }

  async function load(feed: Feed, from: number) {
    const step = INTERVAL_MS[feed.sourceInterval];
    const end = (Math.floor(Date.now() / step) + 1) * step;
    const pageSteps = PAGE_SIZE[feed.exchange];
    try {
      for (let cursor = from; cursor < end && !stopped; cursor += pageSteps * step) {
        const window = { start: cursor, end: Math.min(end, cursor + pageSteps * step) };
        feed.requests++;
        const rows = await withTimeout(
          requestWindow({ exchange: feed.exchange, asset, interval: feed.sourceInterval }, window),
          feed.exchange,
        );
        if (stopped) return;
        for (const row of rows) {
          if (row.timestamp < window.start || row.timestamp >= window.end) continue;
          if (row.timestamp % step !== 0) {
            throw new Error(feed.exchange + ' returned a candle that is not aligned to UTC');
          }
          feed.candles.set(row.timestamp, row);
          for (const update of feed.pending ?? []) {
            if (update.timestamp === row.timestamp) feed.candles.set(update.timestamp, update);
          }
        }
      }
      if (!stopped) delete feed.error;
    } catch (error) {
      feed.error = errorMessage(error);
    }
  }

  function trim() {
    const currentCandle = Math.floor(Date.now() / target) * target;
    start = Math.max(start, currentCandle - (count - 1) * target);
    for (const feed of feeds.values()) {
      for (const time of feed.candles.keys()) {
        if (time < start) feed.candles.delete(time);
      }
    }
  }

  function chartCandles(feed: Feed): ChartCandle[] {
    const groups = new Map<number, Candle[]>();
    const sorted = [...feed.candles.values()].sort((a, b) => a.timestamp - b.timestamp);
    for (const c of sorted) {
      if (c.timestamp < start) continue;
      const bucket = Math.floor(c.timestamp / target) * target;
      const group = groups.get(bucket);
      if (group) group.push(c);
      else groups.set(bucket, [c]);
    }
    const now = Date.now();
    const expected = target / INTERVAL_MS[feed.sourceInterval];
    return [...groups.entries()].map(([timestamp, group]) => {
      const first = group[0];
      const last = group[group.length - 1];
      const closed = timestamp + target <= now;
      return {
        exchange: feed.exchange,
        symbol: first.symbol,
        intervalMinutes: target / 60_000,
        timestamp,
        open: first.open,
        high: Math.max(...group.map((c) => c.high)),
        low: Math.min(...group.map((c) => c.low)),
        close: last.close,
        volume: group.reduce((sum, c) => sum + c.volume, 0),
        closed,
        complete: closed && group.length === expected,
      };
    });
  }

  function snapshot() {
    return {
      asset,
      sourceInterval: interval,
      intervalMinutes: target / 60_000,
      generatedAt: new Date().toISOString(),
      results: [...feeds.values()].map((feed) => {
        const candles = chartCandles(feed);
        return {
          exchange: feed.exchange,
          symbol: symbolFor(feed.exchange),
          updates: feed.updates,
          requests: feed.requests,
          ...(feed.error ? { error: feed.error } : {}),
          candles,
          lightweight: candles.map((c) => ({
            time: Math.floor(c.timestamp / 1000),
            open: c.open,
            high: c.high,
            low: c.low,
            close: c.close,
          })),
          volume: candles.map((c) => ({
            time: Math.floor(c.timestamp / 1000),
            value: c.volume,
            color: c.close >= c.open ? '#26a69a' : '#ef5350',
          })),
          chartjs: candles.map((c) => ({
            x: c.timestamp,
            o: c.open,
            h: c.high,
            l: c.low,
            c: c.close,
          })),
          echarts: {
            times: candles.map((c) => new Date(c.timestamp).toISOString()),
            values: candles.map((c) => [c.open, c.close, c.low, c.high]),
          },
        };
      }),
    };
  }

  function csvLine(fields: (string | number | boolean)[]): string {
    return fields
      .map((field) => {
        const text = String(field);
        return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
      })
      .join(',');
  }

  async function save() {
    const data = snapshot();
    const lines = [
      'exchange,symbol,interval_minutes,open_time_utc,timestamp,open,high,low,close,volume,closed,complete',
    ];
    for (const result of data.results) {
      for (const c of result.candles) {
        lines.push(
          csvLine([
            c.exchange,
            c.symbol,
            c.intervalMinutes,
            new Date(c.timestamp).toISOString(),
            c.timestamp,
            c.open,
            c.high,
            c.low,
            c.close,
            c.volume,
            c.closed,
            c.complete,
          ]),
        );
      }
    }
    await writeFile(values.csv, lines.join('\n') + '\n');
    await writeFile(values.json, JSON.stringify(data, null, 2) + '\n');
    console.table(
      data.results.map((r) => {
        const last = r.candles[r.candles.length - 1];
        return {
          exchange: r.exchange,
          candles: r.candles.length,
          latestOpen: last ? new Date(last.timestamp).toISOString() : '',
          close: last?.close ?? '',
          volume: last?.volume ?? '',
          updates: r.updates,
          requests: r.requests,
          error: r.error ?? '',
        };
      }),
    );
    console.log('Saved ' + values.csv + ' and ' + values.json);
    if (data.results.some((r) => r.error || r.candles.length === 0)) process.exitCode = 2;
  }

  async function forEachFeed(work: (feed: Feed) => Promise<void>) {
    const list = [...feeds.values()];
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(5, list.length) }, async () => {
        while (next < list.length) {
          const feed = list[next++];
          await work(feed);
        }
      }),
    );
  }
  for (const subscribe of subscriptions) {
    Promise.resolve()
      .then(subscribe)
      .catch((error) => {
        if (!stopped) console.error('Could not subscribe:', errorMessage(error));
      });
  }

  await forEachFeed(async (feed) => {
    await load(feed, start);
    feed.pending = undefined;
  });

  if (!streaming) {
    await save();
    return;
  }

  const browsers = new Set<ServerResponse>();
  const page = createPage(asset, target / 60_000);
  const server = createServer((request, response) => {
    if (request.method !== 'GET') {
      response.writeHead(405, { Allow: 'GET' }).end();
      return;
    }
    if (request.url === '/') {
      response.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      response.end(page);
    } else if (request.url === '/candles') {
      response.writeHead(200, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
      });
      response.end(JSON.stringify(snapshot()));
    } else if (request.url === '/events') {
      response.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      response.write('data: ' + JSON.stringify(compactSnapshot()) + '\n\n');
      browsers.add(response);
      request.on('close', () => browsers.delete(response));
    } else {
      response.writeHead(404).end();
    }
  });

  function compactSnapshot() {
    return {
      results: [...feeds.values()].map((feed) => ({
        exchange: feed.exchange,
        symbol: symbolFor(feed.exchange),
        updates: feed.updates,
        error: feed.error ?? '',
        candles: chartCandles(feed),
      })),
    };
  }

  const lastRefresh = new Map<Exchange, number>(selected.map((exchange) => [exchange, Date.now()]));
  const refreshTasks = new Set<Promise<void>>();

  function refresh(feed: Feed) {
    if (stopped || feed.refreshing) return;
    feed.refreshing = true;
    const began = Date.now();
    const previous = lastRefresh.get(feed.exchange) ?? began;
    const step = INTERVAL_MS[feed.sourceInterval];
    const from = feed.error ? start : Math.max(start, Math.floor(previous / step) * step - step);
    feed.pending = [];
    const task = load(feed, from)
      .then(() => {
        if (!feed.error) lastRefresh.set(feed.exchange, began);
      })
      .finally(() => {
        feed.pending = undefined;
        feed.refreshing = false;
        refreshTasks.delete(task);
      });
    refreshTasks.add(task);
  }

  let ticks = 0;
  const intervalTimer = setInterval(() => {
    if (stopped) return;
    ticks++;
    trim();
    if (ticks % 30 === 0) {
      for (const feed of feeds.values()) {
        const coinbasePolling = feed.exchange === 'coinbase' && feed.sourceInterval !== '5m';
        if (coinbasePolling || ticks % 60 === 0) refresh(feed);
      }
    }
    if (browsers.size) {
      const data = 'data: ' + JSON.stringify(compactSnapshot()) + '\n\n';
      for (const browser of browsers) {
        if (!browser.writableNeedDrain) browser.write(data);
      }
    }
  }, 1000);

  const printTimer = values.serve
    ? undefined
    : setInterval(() => {
        console.table(
          [...feeds.values()].map((feed) => {
            const candles = chartCandles(feed);
            const last = candles[candles.length - 1];
            return {
              exchange: feed.exchange,
              openTime: last ? new Date(last.timestamp).toISOString() : '',
              close: last?.close ?? '',
              volume: last?.volume ?? '',
              updates: feed.updates,
            };
          }),
        );
      }, 10_000);

  await new Promise<void>((resolve) => {
    let finishing = false;
    function finish() {
      if (finishing) return;
      finishing = true;
      stopped = true;
      clearInterval(intervalTimer);
      clearInterval(printTimer);
      clearTimeout(stopTimer);
      process.removeListener('SIGINT', finish);
      process.removeListener('SIGTERM', finish);
      for (const close of closers) close();
      for (const browser of browsers) browser.end();
      browsers.clear();
      if (server.listening) {
        server.close();
        server.closeAllConnections();
      }
      resolve();
    }
    const stopTimer = seconds > 0 ? setTimeout(finish, seconds * 1000) : undefined;
    process.once('SIGINT', finish);
    process.once('SIGTERM', finish);
    if (values.serve) {
      server.on('error', (error) => {
        console.error('HTTP server error:', error.message);
        process.exitCode = 1;
        finish();
      });
      server.listen(port, '127.0.0.1', () => console.log('Open http://127.0.0.1:' + port));
    } else {
      console.log(
        seconds > 0 ? 'Streaming for ' + seconds + ' seconds' : 'Streaming until stopped',
      );
    }
  });

  trim();
  await save();
}

function createPage(asset: string, minutes: number): string {
  return (
    '<!doctype html><html lang="en-GB"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>' +
    asset +
    ' live candlestick chart</title>' +
    '<style>body{font-family:system-ui,sans-serif;margin:1.5rem;color:#222}svg{width:100%;max-width:1100px;height:auto;border:1px solid #ddd}select{padding:.3rem;margin:.5rem 0 1rem}</style></head><body>' +
    '<h1>' +
    asset +
    ' live candlestick chart</h1><p>Interval: ' +
    minutes +
    ' minutes. Times are UTC.</p>' +
    '<label>Exchange <select id="exchange"></select></label><p id="status">Connecting...</p>' +
    '<svg id="chart" viewBox="0 0 1000 520" role="img" aria-label="Candlestick and volume chart"></svg>' +
    '<p><a href="/candles">Chart data as JSON</a></p><script>' +
    BROWSER_SCRIPT +
    '<' +
    '/script></body></html>'
  );
}

const BROWSER_SCRIPT = String.raw`
const select = document.getElementById('exchange');
const svg = document.getElementById('chart');
const status = document.getElementById('status');
let data = null;
let drawn = false;

function element(name, attrs, text) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', name);
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, String(value));
  if (text !== undefined) {
    const title = document.createElementNS('http://www.w3.org/2000/svg', 'title');
    title.textContent = text;
    el.appendChild(title);
  }
  svg.appendChild(el);
  return el;
}
function label(x, y, value, anchor) {
  const el = element('text', { x, y, 'text-anchor': anchor || 'end', 'font-size': 12, fill: '#444' });
  el.textContent = value;
}
function price(value) {
  return Number(value).toLocaleString('en-GB', { maximumSignificantDigits: 7 });
}
function render() {
  if (!data) return;
  if (!drawn) {
    for (const result of data.results) {
      const option = document.createElement('option');
      option.value = result.exchange;
      option.textContent = result.exchange + ' (' + result.symbol + ')';
      select.appendChild(option);
    }
    drawn = true;
  }
  const result = data.results.find((item) => item.exchange === select.value) || data.results[0];
  svg.replaceChildren();
  if (!result || !result.candles.length) {
    status.textContent = 'No candles available' + (result && result.error ? ': ' + result.error : '');
    return;
  }
  const candles = result.candles;
  const last = candles[candles.length - 1];
  status.textContent = result.exchange + ' ' + result.symbol + ': ' + price(last.close) +
    ', ' + candles.length + ' candles, ' + result.updates + ' WebSocket updates' +
    (result.error ? '. ' + result.error : '');
  const left = 85, right = 985, top = 20, bottom = 365;
  const firstTime = candles[0].timestamp;
  const lastTime = last.timestamp;
  const span = Math.max(1, lastTime - firstTime);
  let step = Infinity;
  for (let i = 1; i < candles.length; i++) step = Math.min(step, candles[i].timestamp - candles[i - 1].timestamp);
  if (!Number.isFinite(step)) step = last.intervalMinutes * 60000;
  const width = Math.max(1, Math.min(14, (right - left) / (span / step + 1) * 0.7));
  let low = Math.min(...candles.map((c) => c.low));
  let high = Math.max(...candles.map((c) => c.high));
  if (high === low) { const pad = Math.abs(high) * 0.001 || 1; low -= pad; high += pad; }
  const maxVolume = Math.max(...candles.map((c) => c.volume)) || 1;
  const x = (time) => candles.length === 1
    ? (left + right) / 2
    : left + 8 + (time - firstTime) / span * (right - left - 16);
  const y = (value) => bottom - (value - low) / (high - low) * (bottom - top);
  for (let i = 0; i <= 4; i++) {
    const value = low + (high - low) * i / 4;
    element('line', { x1: left, x2: right, y1: y(value), y2: y(value), stroke: '#e5e5e5' });
    label(left - 8, y(value) + 4, price(value));
  }
  for (const c of candles) {
    const cx = x(c.timestamp);
    const color = c.close >= c.open ? '#148f77' : '#d64545';
    const details = new Date(c.timestamp).toISOString() + ' | Open ' + c.open +
      ' | High ' + c.high + ' | Low ' + c.low + ' | Close ' + c.close + ' | Volume ' + c.volume;
    element('line', { x1: cx, x2: cx, y1: y(c.high), y2: y(c.low), stroke: color }, details);
    element('rect', {
      x: cx - width / 2, y: Math.min(y(c.open), y(c.close)),
      width, height: Math.max(1, Math.abs(y(c.open) - y(c.close))), fill: color,
      opacity: c.closed ? 1 : 0.55
    }, details);
    const height = c.volume / maxVolume * 90;
    element('rect', { x: cx - width / 2, y: 480 - height, width, height, fill: color, opacity: 0.5 }, details);
  }
  label(left, 510, new Date(firstTime).toISOString().slice(0, 16).replace('T', ' '), 'start');
  label(right, 510, new Date(lastTime).toISOString().slice(0, 16).replace('T', ' '));
}
select.addEventListener('change', render);
const events = new EventSource('/events');
events.onmessage = (event) => { data = JSON.parse(event.data); render(); };
events.onerror = () => { status.textContent = 'Disconnected. Waiting to reconnect...'; };
`;

main().catch((error) => {
  console.error(errorMessage(error));
  process.exitCode = 1;
});
