import { randomUUID } from 'node:crypto';
import {
  access,
  mkdir,
  open,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  RestClient as HyperliquidClient,
  type GetCandlesRequest,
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
import {
  FuturesClient as HtxClient,
  type FuturesGetKlinesReq,
} from '@siebly/htx-api';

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

const { values: cli, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    asset: { type: 'string' },
    exchanges: { type: 'string' },
    interval: { type: 'string' },
    lookback: { type: 'string' },
    range: { type: 'string' },
    lower: { type: 'string' },
    upper: { type: 'string' },
    intervals: { type: 'string' },
    spacing: { type: 'string' },
    budget: { type: 'string' },
    path: { type: 'string' },
    stopPercent: { type: 'string' },
    input: { type: 'string' },
    out: { type: 'string' },
    format: { type: 'string' },
    state: { type: 'string' },
    port: { type: 'string' },
    details: { type: 'boolean' },
    testnet: { type: 'boolean' },
    help: { type: 'boolean' },
  },
});
const testnet = cli.testnet ?? false;
const available: Exchange[] = testnet
  ? ['hyperliquid']
  : Object.keys(PAGE_SIZE).filter((e): e is Exchange =>
      Object.hasOwn(PAGE_SIZE, e),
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

function isInterval(value: string): value is Interval {
  return Object.hasOwn(INTERVAL_MS, value);
}
function isExchange(value: string): value is Exchange {
  return Object.hasOwn(PAGE_SIZE, value);
}

const quotes: Record<Exchange, string> = {
  hyperliquid: 'USDC',
  binance: 'USDT',
  bybit: 'USDT',
  okx: 'USDT',
  bitget: 'USDT',
  kucoin: 'USDT',
  gateio: 'USDT',
  coinbase: 'USD',
  kraken: 'USD',
  htx: 'USDT',
};

class InputError extends Error {}

function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new InputError('Expected a JSON object');
  }
  return value as Record<string, unknown>;
}

function choices(value: unknown, name: string, fallback: string[]): string[] {
  if (value === undefined) return fallback;
  const raw = typeof value === 'string' ? value.split(',') : value;
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new InputError(name + ' must be a non-empty list');
  }
  const result = raw.map((item: unknown) => {
    if (typeof item !== 'string' || !item.trim()) {
      throw new InputError(name + ' must contain non-empty strings');
    }
    return item.trim();
  });
  return [...new Set(result)];
}

function numberOption(
  value: unknown,
  name: string,
  fallback: number,
  min: number,
  max: number,
  integer = false,
): number {
  if (value === undefined) return fallback;
  const n =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim() !== ''
        ? Number(value)
        : NaN;
  if (
    !Number.isFinite(n) ||
    n < min ||
    n > max ||
    (integer && !Number.isInteger(n))
  ) {
    throw new InputError(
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

// #region levels
interface Settings {
  range: number;
  lower?: number;
  upper?: number;
  intervals: number;
  spacing: 'arithmetic' | 'geometric';
  budget: number;
  path: 'down' | 'up';
  stopPercent?: number;
}

interface Slot {
  index: number;
  buy: number;
  sell: number;
  held: boolean;
  cost: number;
}

interface Fill {
  timestamp: string;
  side: 'buy' | 'sell';
  reason: 'initial' | 'grid' | 'stop';
  interval: number | null;
  price: number;
  quantity: number;
  value: number;
}

interface Account {
  exchange: Exchange;
  asset: string;
  interval: Interval;
  symbol: string;
  settings: Settings;
  initialPrice: number;
  quantity: number;
  lower: number;
  upper: number;
  stop: number | null;
  stopped: boolean;
  cash: number;
  price: number;
  lastTimestamp: number;
  slots: Slot[];
  fills: Fill[];
  buyCount: number;
  sellCount: number;
  cycleResult: number;
  processedCandles: number;
  outsideCandles: number;
  peak: number;
  maxDrawdownPercent: number;
}

function createGrid(
  s: Series,
  symbol: string,
  reference: number,
  timestamp: number,
  settings: Settings,
): Account {
  validatePrice(reference);
  const lower = settings.lower ?? reference * (1 - settings.range / 100);
  const upper = settings.upper ?? reference * (1 + settings.range / 100);
  if (!(lower > 0 && upper > lower && Number.isFinite(upper))) {
    throw new InputError('Grid prices must satisfy 0 < lower < upper');
  }
  if (reference < lower || reference > upper) {
    throw new InputError(
      s.exchange +
        ' starting price ' +
        reference +
        ' is outside the grid. Use --range to build a separate grid for each exchange.',
    );
  }
  const levels = Array.from({ length: settings.intervals + 1 }, (_, i) => {
    const fraction = i / settings.intervals;
    return settings.spacing === 'geometric'
      ? lower * Math.pow(upper / lower, fraction)
      : lower + (upper - lower) * fraction;
  });
  // Divide the budget between equal quantities for every grid interval.
  const unitCost = levels
    .slice(0, -1)
    .reduce((sum, buy) => sum + (reference > buy ? buy : reference), 0);
  const quantity = settings.budget / unitCost;
  const account: Account = {
    exchange: s.exchange,
    asset: s.asset,
    interval: s.interval,
    symbol,
    settings: { ...settings },
    initialPrice: reference,
    quantity,
    lower,
    upper,
    stop:
      settings.stopPercent === undefined
        ? null
        : reference * (1 - settings.stopPercent / 100),
    stopped: false,
    cash: settings.budget,
    price: reference,
    lastTimestamp: timestamp,
    slots: [],
    fills: [],
    buyCount: 0,
    sellCount: 0,
    cycleResult: 0,
    processedCandles: 0,
    outsideCandles: 0,
    peak: settings.budget,
    maxDrawdownPercent: 0,
  };
  for (let i = 0; i < settings.intervals; i++) {
    const buy = levels[i];
    const sell = levels[i + 1];
    if (buy === undefined || sell === undefined)
      throw new Error('Missing grid level');
    const slot: Slot = { index: i, buy, sell, held: false, cost: 0 };
    account.slots.push(slot);
    if (reference <= buy)
      purchase(account, slot, reference, timestamp, 'initial');
  }
  return account;
}

function purchase(
  a: Account,
  slot: Slot,
  price: number,
  time: number,
  reason: 'initial' | 'grid',
): void {
  const value = price * a.quantity;
  if (value > a.cash + Math.max(1e-8, a.settings.budget * 1e-10)) {
    throw new Error('Insufficient simulated balance');
  }
  a.cash = Math.max(0, a.cash - value);
  slot.held = true;
  slot.cost = value;
  a.buyCount++;
  a.fills.push({
    timestamp: new Date(time).toISOString(),
    side: 'buy',
    reason,
    interval: slot.index,
    price,
    quantity: a.quantity,
    value,
  });
}

function sellSlot(
  a: Account,
  slot: Slot,
  price: number,
  time: number,
  reason: 'grid' | 'stop',
): void {
  const value = price * a.quantity;
  a.cash += value;
  a.cycleResult += value - slot.cost;
  slot.held = false;
  slot.cost = 0;
  a.sellCount++;
  a.fills.push({
    timestamp: new Date(time).toISOString(),
    side: 'sell',
    reason,
    interval: slot.index,
    price,
    quantity: a.quantity,
    value,
  });
}
// #endregion levels

// #region simulation
function holdings(a: Account): number {
  return a.slots.reduce((sum, slot) => sum + (slot.held ? a.quantity : 0), 0);
}

function equity(a: Account): number {
  return a.cash + holdings(a) * a.price;
}

function stopAccount(a: Account, price: number, time: number): void {
  for (const slot of a.slots) {
    if (slot.held) sellSlot(a, slot, price, time, 'stop');
  }
  a.price = price;
  a.stopped = true;
}

function move(a: Account, target: number, time: number): void {
  if (a.stopped) {
    a.price = target;
    return;
  }
  if (target < a.price) {
    const triggered = a.stop !== null && target <= a.stop;
    for (let i = a.slots.length - 1; i >= 0; i--) {
      const slot = a.slots[i];
      if (
        slot &&
        !slot.held &&
        target <= slot.buy &&
        (!triggered || (a.stop !== null && slot.buy > a.stop))
      ) {
        purchase(a, slot, slot.buy, time, 'grid');
      }
    }
    if (triggered && a.stop !== null) {
      stopAccount(a, a.stop, time);
      return;
    }
  } else if (target > a.price) {
    for (const slot of a.slots) {
      if (slot.held && target >= slot.sell) {
        sellSlot(a, slot, slot.sell, time, 'grid');
      }
    }
  }
  a.price = target;
}

function validatePrice(value: number): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new InputError('Candle prices must be positive finite numbers');
  }
}

function validateCandle(
  c: Candle,
  a: Pick<Account, 'exchange' | 'interval'>,
): void {
  if (
    !c ||
    c.exchange !== a.exchange ||
    c.interval !== a.interval ||
    typeof c.symbol !== 'string' ||
    !Number.isSafeInteger(c.timestamp) ||
    c.timestamp % INTERVAL_MS[a.interval] !== 0
  ) {
    throw new InputError('Invalid candle identity or timestamp');
  }
  for (const price of [c.open, c.high, c.low, c.close]) validatePrice(price);
  if (
    !Number.isFinite(c.volume) ||
    c.volume < 0 ||
    c.high < Math.max(c.open, c.close, c.low) ||
    c.low > Math.min(c.open, c.close)
  ) {
    throw new InputError('Invalid OHLCV candle');
  }
}

function processCandle(a: Account, c: Candle): void {
  validateCandle(c, a);
  if (c.timestamp !== a.lastTimestamp + INTERVAL_MS[a.interval]) {
    throw new InputError('Simulation requires consecutive candles');
  }
  if (c.symbol !== a.symbol) throw new InputError('Candle symbol changed');
  if (a.stopped) {
    a.price = c.close;
  } else if (a.stop !== null && c.open <= a.stop) {
    stopAccount(a, c.open, c.timestamp);
  } else {
    let path: number[];
    if (a.settings.path === 'down') {
      path =
        c.high === c.open
          ? [c.open, c.low, c.close]
          : [c.open, c.low, c.high, c.close];
    } else {
      path =
        c.low === c.open
          ? [c.open, c.high, c.close]
          : [c.open, c.high, c.low, c.close];
    }
    for (const price of path) {
      move(a, price, c.timestamp);
      if (a.stopped) break;
    }
  }
  if (a.stopped) a.price = c.close;
  a.lastTimestamp = c.timestamp;
  a.processedCandles++;
  if (c.close < a.lower || c.close > a.upper) a.outsideCandles++;
  const value = equity(a);
  a.peak = Math.max(a.peak, value);
  a.maxDrawdownPercent = Math.max(
    a.maxDrawdownPercent,
    ((a.peak - value) / a.peak) * 100,
  );
}
// #endregion simulation

function rounded(n: number): number {
  return Number(n.toPrecision(10));
}

function pendingOrders(a: Account) {
  if (a.stopped) return [];
  return a.slots.map((slot) => ({
    interval: slot.index,
    side: slot.held ? 'sell' : 'buy',
    price: rounded(slot.held ? slot.sell : slot.buy),
    quantity: rounded(a.quantity),
  }));
}

function report(a: Account, details: boolean) {
  const value = equity(a);
  const rangeStatus =
    a.price < a.lower ? 'below' : a.price > a.upper ? 'above' : 'inside';
  return {
    exchange: a.exchange,
    asset: a.asset,
    symbol: a.symbol,
    quote: quotes[a.exchange],
    interval: a.interval,
    lower: rounded(a.lower),
    upper: rounded(a.upper),
    spacing: a.settings.spacing,
    initialPrice: rounded(a.initialPrice),
    lastPrice: rounded(a.price),
    lastCandle: new Date(a.lastTimestamp).toISOString(),
    status: a.stopped ? 'stopped' : 'active',
    rangeStatus,
    stop: a.stop === null ? null : rounded(a.stop),
    budget: a.settings.budget,
    cash: rounded(a.cash),
    holdings: rounded(holdings(a)),
    equity: rounded(value),
    changePercent: rounded((value / a.settings.budget - 1) * 100),
    realisedFromSales: rounded(a.cycleResult),
    buyAndHoldValue: rounded((a.settings.budget / a.initialPrice) * a.price),
    maxDrawdownPercent: rounded(a.maxDrawdownPercent),
    buys: a.buyCount,
    sells: a.sellCount,
    processedCandles: a.processedCandles,
    outsideCandles: a.outsideCandles,
    pendingOrders: pendingOrders(a),
    ...(details ? { fills: a.fills } : {}),
  };
}

const environment = testnet ? 'hyperliquid-testnet' : 'mainnet';

function parseQuery(input: unknown) {
  const q = object(input);
  const allowed = [
    'asset',
    'exchanges',
    'interval',
    'lookback',
    'range',
    'lower',
    'upper',
    'intervals',
    'spacing',
    'budget',
    'path',
    'stopPercent',
  ];
  for (const key of Object.keys(q)) {
    if (!allowed.includes(key)) throw new InputError('Unknown option: ' + key);
  }
  const assets = choices(q.asset, 'asset', ['BTC']);
  const asset = (assets[0] ?? '').toUpperCase();
  if (assets.length !== 1 || !/^[A-Z0-9]{1,15}$/.test(asset)) {
    throw new InputError('Choose one asset, such as BTC or ETH');
  }
  const exchanges = choices(q.exchanges, 'exchanges', available).map((e) => {
    if (!isExchange(e) || !available.includes(e)) {
      throw new InputError('Unsupported exchange: ' + e);
    }
    return e;
  });
  const interval = q.interval ?? '1h';
  if (typeof interval !== 'string' || !isInterval(interval)) {
    throw new InputError(
      'interval must be one of ' + Object.keys(INTERVAL_MS).join(', '),
    );
  }
  const spacing = q.spacing ?? 'arithmetic';
  if (spacing !== 'arithmetic' && spacing !== 'geometric') {
    throw new InputError('spacing must be arithmetic or geometric');
  }
  const path = q.path ?? 'down';
  if (path !== 'down' && path !== 'up') {
    throw new InputError('path must be down or up');
  }
  if ((q.lower === undefined) !== (q.upper === undefined)) {
    throw new InputError('Set --lower and --upper together');
  }
  if (q.lower !== undefined && q.range !== undefined) {
    throw new InputError('Use either --range or --lower and --upper');
  }
  const settings: Settings = {
    range: numberOption(q.range, 'range', 5, 0.1, 90),
    intervals: numberOption(q.intervals, 'intervals', 10, 2, 50, true),
    spacing,
    budget: numberOption(q.budget, 'budget', 1000, 1, 1_000_000_000),
    path,
  };
  if (q.lower !== undefined) {
    settings.lower = numberOption(
      q.lower,
      'lower',
      0,
      0.00000001,
      1_000_000_000,
    );
    settings.upper = numberOption(
      q.upper,
      'upper',
      0,
      0.00000001,
      1_000_000_000,
    );
    if (settings.upper <= settings.lower) {
      throw new InputError('upper must be greater than lower');
    }
  }
  if (q.stopPercent !== undefined) {
    settings.stopPercent = numberOption(
      q.stopPercent,
      'stopPercent',
      0,
      0.1,
      99,
    );
  }
  const lookback = numberOption(q.lookback, 'lookback', 168, 2, 300, true);
  return { asset, exchanges, interval, lookback, settings };
}
type Query = ReturnType<typeof parseQuery>;

interface MarketData {
  exchange: Exchange;
  candles: Candle[];
}
interface Dataset {
  version: 1;
  environment: string;
  asset: string;
  interval: Interval;
  series: MarketData[];
}
interface Failure {
  exchange: Exchange;
  error: string;
}

function completeCandles(data: Download): Candle[] {
  if (data.error) throw new Error(data.error);
  if (data.missing.length) {
    throw new Error(
      data.exchange + ' is missing ' + data.missing.length + ' candles',
    );
  }
  if (!data.candles.length)
    throw new Error(data.exchange + ' returned no candles');
  return data.candles;
}

async function collect(
  exchanges: Exchange[],
  s: Omit<Series, 'exchange'>,
  start: number,
  end: number,
) {
  const series: MarketData[] = [];
  const errors: Failure[] = [];
  await Promise.all(
    exchanges.map(async (exchange) => {
      try {
        const candles = completeCandles(
          await download({ ...s, exchange }, start, end),
        );
        for (const c of candles)
          validateCandle(c, { exchange, interval: s.interval });
        series.push({ exchange, candles });
      } catch (error) {
        errors.push({ exchange, error: errorMessage(error) });
      }
    }),
  );
  series.sort(
    (a, b) => exchanges.indexOf(a.exchange) - exchanges.indexOf(b.exchange),
  );
  errors.sort(
    (a, b) => exchanges.indexOf(a.exchange) - exchanges.indexOf(b.exchange),
  );
  return { series, errors };
}

const cache = new Map<
  string,
  { time: number; promise: ReturnType<typeof collect> }
>();

async function load(q: Query, preview = false) {
  const now = Date.now();
  const step = INTERVAL_MS[q.interval];
  const end = Math.floor(now / step) * step;
  const start = end - (preview ? 1 : q.lookback) * step;
  const key = JSON.stringify([q.exchanges, q.asset, q.interval, start, end]);
  const existing = cache.get(key);
  if (existing && now - existing.time < 30_000) return existing.promise;
  const promise = collect(
    q.exchanges,
    { asset: q.asset, interval: q.interval },
    start,
    end,
  );
  if (cache.size >= 50) {
    const first = cache.keys().next().value;
    if (first !== undefined) cache.delete(first);
  }
  cache.delete(key);
  cache.set(key, { time: now, promise });
  void promise.then(
    (result) => {
      if (result.errors.length && cache.get(key)?.promise === promise)
        cache.delete(key);
    },
    () => {
      if (cache.get(key)?.promise === promise) cache.delete(key);
    },
  );
  return promise;
}

async function readSaved(
  file: string,
  q: Query,
  filtered: boolean,
): Promise<Dataset> {
  const data = object(JSON.parse(await readFile(file, 'utf8')));
  if (
    data.version !== 1 ||
    data.environment !== environment ||
    data.asset !== q.asset ||
    data.interval !== q.interval ||
    !Array.isArray(data.series) ||
    data.series.length === 0 ||
    data.series.length > 10
  ) {
    throw new InputError(
      'Saved dataset does not match the asset, interval or environment',
    );
  }
  const seen = new Set<Exchange>();
  const series: MarketData[] = [];
  for (const raw of data.series) {
    const item = object(raw);
    if (
      typeof item.exchange !== 'string' ||
      !isExchange(item.exchange) ||
      !available.includes(item.exchange) ||
      seen.has(item.exchange) ||
      !Array.isArray(item.candles) ||
      item.candles.length === 0 ||
      item.candles.length > 10_000
    ) {
      throw new InputError('Invalid saved exchange data');
    }
    const exchange = item.exchange;
    seen.add(exchange);
    const candles = item.candles as Candle[];
    candles.forEach((c, i) => {
      validateCandle(c, { exchange, interval: q.interval });
      const previous = candles[i - 1];
      if (
        previous &&
        (c.timestamp !== previous.timestamp + INTERVAL_MS[q.interval] ||
          c.symbol !== previous.symbol)
      ) {
        throw new InputError(
          'Saved candles must be consecutive and use one symbol',
        );
      }
    });
    if (!filtered || q.exchanges.includes(exchange))
      series.push({ exchange, candles });
  }
  if (filtered) {
    for (const exchange of q.exchanges) {
      if (!seen.has(exchange))
        throw new InputError('Saved dataset has no data for ' + exchange);
    }
    series.sort(
      (a, b) =>
        q.exchanges.indexOf(a.exchange) - q.exchanges.indexOf(b.exchange),
    );
  }
  return {
    version: 1,
    environment,
    asset: q.asset,
    interval: q.interval,
    series,
  };
}

function calculate(
  command: 'preview' | 'simulate',
  q: Query,
  series: MarketData[],
  errors: Failure[],
  details: boolean,
) {
  const accounts: Account[] = [];
  const failures = [...errors];
  for (const market of series) {
    try {
      const c =
        command === 'preview'
          ? market.candles[market.candles.length - 1]
          : market.candles[0];
      if (!c) throw new InputError('No candles');
      const s = {
        exchange: market.exchange,
        asset: q.asset,
        interval: q.interval,
      };
      if (command === 'preview') {
        accounts.push(
          createGrid(s, c.symbol, c.close, c.timestamp, q.settings),
        );
      } else {
        // Initialise one interval earlier so the first candle is processed too.
        const a = createGrid(
          s,
          c.symbol,
          c.open,
          c.timestamp - INTERVAL_MS[q.interval],
          q.settings,
        );
        a.fills = a.fills.map((f) => ({
          ...f,
          timestamp: new Date(c.timestamp).toISOString(),
        }));
        for (const item of market.candles) processCandle(a, item);
        accounts.push(a);
      }
    } catch (error) {
      failures.push({ exchange: market.exchange, error: errorMessage(error) });
    }
  }
  return {
    accounts,
    result: {
      command,
      mode: 'simulation',
      environment,
      complete: failures.length === 0,
      items: accounts.map((a) => report(a, details)),
      errors: failures,
    },
  };
}

async function readJson(file: string): Promise<unknown | undefined> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as unknown;
  } catch (error) {
    if (isCode(error, 'ENOENT')) return undefined;
    throw error;
  }
}

function isCode(error: unknown, code: string): boolean {
  return (
    error !== null &&
    typeof error === 'object' &&
    'code' in error &&
    error.code === code
  );
}

interface PaperState {
  version: 1;
  environment: string;
  query: Query;
  accounts: Account[];
}

// #region paper
async function paper(
  file: string,
  input: Record<string, unknown>,
  statusOnly: boolean,
  details: boolean,
) {
  const absolute = resolve(file);
  await mkdir(dirname(absolute), { recursive: true });
  const lockPath = absolute + '.lock';
  let lock;
  try {
    lock = await open(lockPath, 'wx', 0o600);
  } catch (error) {
    if (isCode(error, 'EEXIST')) {
      throw new InputError('Paper state is locked: ' + lockPath);
    }
    throw error;
  }
  const temporary = absolute + '.' + randomUUID() + '.tmp';
  try {
    const stored = await readJson(absolute);
    let state: PaperState;
    let errors: Failure[] = [];
    if (stored === undefined) {
      if (statusOnly)
        throw new InputError('Paper state does not exist: ' + absolute);
      const q = parseQuery(input);
      const loaded = await load(q, true);
      errors = loaded.errors;
      const calculated = calculate(
        'preview',
        q,
        loaded.series,
        errors,
        details,
      );
      if (calculated.result.errors.length) {
        return calculated.result;
      }
      state = {
        version: 1,
        environment,
        query: q,
        accounts: calculated.accounts,
      };
    } else {
      const raw = object(stored);
      if (
        raw.version !== 1 ||
        raw.environment !== environment ||
        !Array.isArray(raw.accounts)
      ) {
        throw new InputError('Invalid paper state or different environment');
      }
      if (Object.keys(input).length) {
        throw new InputError(
          'Existing paper accounts use their saved settings. Use a different --state file for a new grid.',
        );
      }
      state = stored as PaperState;
      if (!statusOnly) {
        await Promise.all(
          state.accounts.map(async (a) => {
            try {
              const step = INTERVAL_MS[a.interval];
              const start = a.lastTimestamp + step;
              const end = Math.floor(Date.now() / step) * step;
              if (start >= end) return;
              if ((end - start) / step > 300) {
                throw new InputError(
                  'More than 300 candles have passed; create a new paper account',
                );
              }
              const candles = completeCandles(
                await download(
                  {
                    exchange: a.exchange,
                    asset: a.asset,
                    interval: a.interval,
                  },
                  start,
                  end,
                ),
              );
              const next = structuredClone(a);
              for (const c of candles) processCandle(next, c);
              next.fills = next.fills.slice(-500);
              Object.assign(a, next);
            } catch (error) {
              errors.push({ exchange: a.exchange, error: errorMessage(error) });
            }
          }),
        );
      }
    }
    if (!statusOnly) {
      state.accounts.forEach((a) => {
        a.fills = a.fills.slice(-500);
      });
      await writeFile(temporary, JSON.stringify(state, null, 2) + '\n', {
        mode: 0o600,
        flag: 'wx',
      });
      await rename(temporary, absolute);
    }
    errors.sort(
      (a, b) =>
        state.query.exchanges.indexOf(a.exchange) -
        state.query.exchanges.indexOf(b.exchange),
    );
    return {
      command: statusOnly ? 'status' : 'paper',
      mode: 'simulation',
      environment,
      complete: errors.length === 0,
      items: state.accounts.map((a) => report(a, details)),
      errors,
      accounts: state.accounts,
    };
  } finally {
    await rm(temporary, { force: true });
    await lock.close();
    await rm(lockPath, { force: true });
  }
}
// #endregion paper

function csv(accounts: Account[]): string {
  const lines = [
    'exchange,asset,symbol,quote,timestamp,side,reason,interval,price,quantity,value',
  ];
  for (const a of accounts) {
    for (const f of a.fills) {
      lines.push(
        [
          a.exchange,
          a.asset,
          a.symbol,
          quotes[a.exchange],
          f.timestamp,
          f.side,
          f.reason,
          f.interval ?? '',
          f.price,
          f.quantity,
          f.value,
        ]
          .map((v) => '"' + String(v).replaceAll('"', '""') + '"')
          .join(','),
      );
    }
  }
  return lines.join('\n') + '\n';
}

async function serve() {
  const port = numberOption(cli.port, 'port', 8787, 1, 65535, true);
  let active = 0;
  const server = createServer(async (req, res) => {
    const send = (status: number, value: unknown) => {
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(JSON.stringify(value));
    };
    if (req.method !== 'GET') {
      send(405, { error: 'Use GET' });
      return;
    }
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname === '/health') {
      send(200, { status: 'ok' });
      return;
    }
    const command =
      url.pathname === '/v1/preview'
        ? 'preview'
        : url.pathname === '/v1/simulate'
          ? 'simulate'
          : null;
    if (!command) {
      send(404, { error: 'Not found' });
      return;
    }
    if (active >= 4) {
      send(429, { error: 'Too many concurrent requests' });
      return;
    }
    active++;
    try {
      const input: Record<string, unknown> = Object.create(null);
      for (const [key, value] of url.searchParams) {
        if (Object.hasOwn(input, key))
          throw new InputError('Repeated option: ' + key);
        input[key] = value;
      }
      const q = parseQuery(input);
      const data = await load(q, command === 'preview');
      send(200, calculate(command, q, data.series, data.errors, false).result);
    } catch (error) {
      send(error instanceof InputError ? 400 : 500, {
        error: errorMessage(error),
      });
    } finally {
      active--;
    }
  });
  server.listen(port, '127.0.0.1', () => {
    console.error('Grid API listening on http://127.0.0.1:' + port);
  });
}

const help = [
  'Usage: node crypto-grid-bot.mts [preview|simulate|save|paper|status|serve] [options]',
  '  --asset BTC --exchanges hyperliquid,binance --interval 1h --lookback 168',
  '  --range 5 OR --lower PRICE --upper PRICE',
  '  --intervals 10 --spacing arithmetic|geometric --budget 1000',
  '  --path down|up --stopPercent 10 --details --testnet',
  '  --input dataset.json --out file --format json|csv',
  '  --state grid-paper.json --port 8787',
].join('\n');

async function main() {
  if (cli.help) {
    console.log(help);
    return;
  }
  if (positionals.length > 1) throw new InputError('Use one command only');
  const command = positionals[0] ?? 'preview';
  if (
    !['preview', 'simulate', 'save', 'paper', 'status', 'serve'].includes(
      command,
    )
  ) {
    throw new InputError('Unknown command: ' + command);
  }
  if (command === 'serve') {
    await serve();
    return;
  }
  const format = cli.format ?? 'json';
  if (format !== 'json' && format !== 'csv')
    throw new InputError('format must be json or csv');
  if (format === 'csv' && !['simulate', 'paper', 'status'].includes(command)) {
    throw new InputError(
      'CSV export is available for simulate, paper and status',
    );
  }
  if (cli.out && (await readExists(cli.out))) {
    throw new InputError('Output file already exists: ' + cli.out);
  }
  const input: Record<string, unknown> = {};
  for (const key of [
    'asset',
    'exchanges',
    'interval',
    'lookback',
    'range',
    'lower',
    'upper',
    'intervals',
    'spacing',
    'budget',
    'path',
    'stopPercent',
  ] as const) {
    if (cli[key] !== undefined) input[key] = cli[key];
  }

  let result: unknown;
  let complete = true;
  let accounts: Account[] = [];
  if (command === 'paper' || command === 'status') {
    if (cli.input)
      throw new InputError(
        'Paper accounts use current exchange data, not --input',
      );
    const paperResult = await paper(
      cli.state ?? 'grid-paper.json',
      input,
      command === 'status',
      cli.details ?? false,
    );
    complete = paperResult.complete;
    if ('accounts' in paperResult) {
      const { accounts: saved, ...visible } = paperResult;
      accounts = saved;
      result = visible;
    } else {
      result = paperResult;
    }
  } else {
    const q = parseQuery(input);
    if (cli.input && command === 'save')
      throw new InputError('save downloads current exchange data');
    let data: { series: MarketData[]; errors: Failure[] };
    if (cli.input) {
      const saved = await readSaved(cli.input, q, cli.exchanges !== undefined);
      data = { series: saved.series, errors: [] };
    } else {
      data = await load(q, command === 'preview');
    }
    if (command === 'save') {
      if (!cli.out) throw new InputError('save requires --out');
      const dataset: Dataset = {
        version: 1,
        environment,
        asset: q.asset,
        interval: q.interval,
        series: data.series,
      };
      if (data.errors.length) {
        console.error(JSON.stringify(data.errors, null, 2));
        throw new Error(
          'Dataset was not saved because some exchanges returned incomplete data',
        );
      }
      result = dataset;
    } else {
      const calculated = calculate(
        command === 'preview' ? 'preview' : 'simulate',
        q,
        data.series,
        data.errors,
        cli.details ?? false,
      );
      accounts = calculated.accounts;
      result = calculated.result;
      complete = calculated.result.complete;
    }
  }
  const content =
    format === 'csv' ? csv(accounts) : JSON.stringify(result, null, 2) + '\n';
  if (cli.out) {
    await mkdir(dirname(resolve(cli.out)), { recursive: true });
    await writeFile(cli.out, content, { flag: 'wx' });
    console.error('Saved ' + cli.out);
    if (!complete)
      console.error('Some exchanges returned errors. See the saved report.');
  } else {
    process.stdout.write(content);
  }
  if (!complete) process.exitCode = 2;
}

async function readExists(file: string): Promise<boolean> {
  try {
    await access(file);
    return true;
  } catch (error) {
    if (isCode(error, 'ENOENT')) return false;
    throw error;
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
