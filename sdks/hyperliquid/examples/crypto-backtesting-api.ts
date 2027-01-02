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
  FuturesClient as HtxFuturesClient,
  type FuturesGetKlinesReq,
} from '@siebly/htx-api';
import { parseArgs } from 'node:util';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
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
    end: { type: 'string' },
    rules: { type: 'string' },
    fast: { type: 'string' },
    slow: { type: 'string' },
    rsiPeriod: { type: 'string' },
    rsiEntry: { type: 'string' },
    rsiExit: { type: 'string' },
    breakout: { type: 'string' },
    capital: { type: 'string' },
    slippage: { type: 'string' },
    format: { type: 'string' },
    save: { type: 'string' },
    replay: { type: 'string' },
    out: { type: 'string' },
    port: { type: 'string' },
    testnet: { type: 'boolean', default: false },
    help: { type: 'boolean', default: false },
  },
});
if (parsed.positionals.length > 1)
  throw new Error('Use one command: run or serve');
const args = {
  ...parsed.values,
  port: parsed.values.port ?? '4200',
  _command: parsed.positionals[0],
};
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
const htx = new HtxFuturesClient();
const coinbase = new CoinbaseClient();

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

function marketFor(exchange: Exchange, history: boolean): 'spot' | 'perpetual' {
  return exchange === 'hyperliquid' || (history && exchange === 'htx')
    ? 'perpetual'
    : 'spot';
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

const RULES = ['sma', 'rsi', 'breakout', 'hold'] as const;
type Rule = (typeof RULES)[number];

interface Bar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

interface ArchivedSeries {
  exchange: Exchange;
  symbol: string;
  quote: Quote;
  market: 'spot' | 'perpetual';
  bars: Bar[];
}

interface Issue {
  exchange: Exchange;
  message: string;
}

interface Archive {
  version: 1;
  asset: string;
  network: 'mainnet' | 'testnet';
  interval: Interval;
  start: number;
  end: number;
  downloadedStart: number;
  series: ArchivedSeries[];
  issues: Issue[];
}

interface Settings {
  fast: number;
  slow: number;
  rsiPeriod: number;
  rsiEntry: number;
  rsiExit: number;
  breakout: number;
  capital: number;
  slippage: number;
  rules: Rule[];
}

interface Fill {
  time: string;
  side: 'buy' | 'sell';
  price: number;
  quantity: number;
  reason: 'signal' | 'end';
}

interface EquityPoint {
  time: string;
  equity: number;
}

function decimal(
  q: URLSearchParams,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = q.get(name);
  if (raw === null) return fallback;
  requireInput(/^\d+(\.\d+)?$/.test(raw), name + ' must be a number');
  const value = Number(raw);
  requireInput(
    Number.isFinite(value) && value >= min && value <= max,
    name + ' must be between ' + min + ' and ' + max,
  );
  return value;
}

function settings(q: URLSearchParams): Settings {
  const rules = [...new Set((q.get('rules') ?? RULES.join(',')).split(','))];
  requireInput(
    rules.length > 0 &&
      rules.every((r) => (RULES as readonly string[]).includes(r)),
    'rules must contain sma, rsi, breakout or hold',
  );
  const result: Settings = {
    fast: parseInteger(q, 'fast', 5, 1, 100),
    slow: parseInteger(q, 'slow', 20, 2, 200),
    rsiPeriod: parseInteger(q, 'rsiPeriod', 14, 2, 100),
    rsiEntry: decimal(q, 'rsiEntry', 30, 1, 99),
    rsiExit: decimal(q, 'rsiExit', 55, 1, 99),
    breakout: parseInteger(q, 'breakout', 20, 2, 200),
    capital: decimal(q, 'capital', 1000, 1, 1_000_000_000),
    slippage: decimal(q, 'slippage', 5, 0, 500),
    rules: rules as Rule[],
  };
  requireInput(result.fast < result.slow, 'fast must be smaller than slow');
  requireInput(
    result.rsiEntry < result.rsiExit,
    'rsiEntry must be smaller than rsiExit',
  );
  return result;
}

function warmup(s: Settings): number {
  // Use the same warm-up for every rule so that all rules share one window.
  return Math.max(s.slow, s.breakout, s.rsiPeriod * 3);
}

function average(bars: Bar[], end: number, length: number): number {
  let sum = 0;
  for (let i = end - length + 1; i <= end; i++) {
    const bar = bars[i];
    if (!bar) throw new Error('Not enough candles for the moving average');
    sum += bar.close;
  }
  return sum / length;
}

function relativeStrength(bars: Bar[], period: number): (number | null)[] {
  const result: (number | null)[] = bars.map(() => null);
  let gain = 0;
  let loss = 0;
  for (let i = 1; i < bars.length; i++) {
    const change = bars[i]!.close - bars[i - 1]!.close;
    const up = Math.max(change, 0);
    const down = Math.max(-change, 0);
    if (i <= period) {
      gain += up / period;
      loss += down / period;
    } else {
      gain = (gain * (period - 1) + up) / period;
      loss = (loss * (period - 1) + down) / period;
    }
    if (i >= period) {
      result[i] =
        loss === 0 ? (gain === 0 ? 50 : 100) : 100 - 100 / (1 + gain / loss);
    }
  }
  return result;
}

function simulate(
  archive: Archive,
  bars: Bar[],
  rangeStart: number,
  rangeEnd: number,
  rule: Rule,
  s: Settings,
  rsi: (number | null)[],
) {
  let cash = s.capital;
  let quantity = 0;
  let entryValue = 0;
  let closedTrades = 0;
  let positiveTrades = 0;
  let exposed = 0;
  let count = 0;
  let peak = s.capital;
  let drawdown = 0;
  const fills: Fill[] = [];
  const equity: EquityPoint[] = [];
  const slip = s.slippage / 10_000;
  const step = INTERVAL_MS[archive.interval];

  function closePosition(price: number, time: number, reason: Fill['reason']) {
    const execution = price * (1 - slip);
    const proceeds = quantity * execution;
    fills.push({
      time: new Date(time).toISOString(),
      side: 'sell',
      price: execution,
      quantity,
      reason,
    });
    cash = proceeds;
    quantity = 0;
    closedTrades++;
    if (proceeds > entryValue) positiveTrades++;
  }

  for (let i = 1; i < bars.length; i++) {
    const bar = bars[i]!;
    if (bar.time < rangeStart || bar.time >= rangeEnd) continue;
    const previous = bars[i - 1]!;
    const p = i - 1;
    let enter = false;
    let exit = false;

    if (rule === 'hold') {
      enter = true;
    } else if (rule === 'sma') {
      const fast = average(bars, p, s.fast);
      const slow = average(bars, p, s.slow);
      enter = fast > slow;
      exit = fast <= slow;
    } else if (rule === 'rsi') {
      const value = rsi[p];
      if (value === null || value === undefined)
        throw new Error('Not enough candles for RSI');
      enter = value <= s.rsiEntry;
      exit = value >= s.rsiExit;
    } else {
      const window = bars.slice(Math.max(0, p - s.breakout), p);
      if (window.length !== s.breakout)
        throw new Error('Not enough candles for the breakout rule');
      enter = previous.close > Math.max(...window.map((b) => b.high));
      exit = previous.close < Math.min(...window.map((b) => b.low));
    }

    // The signal uses completed candles and executes at the next candle's open.
    if (quantity === 0 && enter) {
      const execution = bar.open * (1 + slip);
      entryValue = cash;
      quantity = cash / execution;
      cash = 0;
      fills.push({
        time: new Date(bar.time).toISOString(),
        side: 'buy',
        price: execution,
        quantity,
        reason: 'signal',
      });
    } else if (quantity > 0 && exit) {
      closePosition(bar.open, bar.time, 'signal');
    }
    count++;
    if (quantity > 0) exposed++;
    if (bar.time + step === rangeEnd && quantity > 0) {
      closePosition(bar.close, bar.time + step, 'end');
    }
    const value = cash + quantity * bar.close;
    peak = Math.max(peak, value);
    drawdown = Math.max(drawdown, (peak - value) / peak);
    equity.push({
      time: new Date(bar.time + step).toISOString(),
      equity: value,
    });
  }
  return {
    rule,
    finalValue: cash,
    returnPercent: ((cash - s.capital) / s.capital) * 100,
    maximumDrawdownPercent: drawdown * 100,
    closedTrades,
    positiveTradePercent: closedTrades
      ? (positiveTrades / closedTrades) * 100
      : null,
    exposurePercent: count ? (exposed / count) * 100 : 0,
    fills,
    equity,
  };
}

function runBacktest(archive: Archive, s: Settings) {
  const step = INTERVAL_MS[archive.interval];
  const total = (archive.end - archive.start) / step;
  const needed = warmup(s);
  requireInput(
    archive.start - archive.downloadedStart >= needed * step,
    'The archive does not contain enough warm-up candles for these settings',
  );
  const split = archive.start + Math.floor(total / 2) * step;
  const results = archive.series.map((series) => {
    const rsi = relativeStrength(series.bars, s.rsiPeriod);
    const full = s.rules.map((rule) =>
      simulate(archive, series.bars, archive.start, archive.end, rule, s, rsi),
    );
    const hold = simulate(
      archive,
      series.bars,
      archive.start,
      archive.end,
      'hold',
      s,
      rsi,
    );
    const periods = [
      { name: 'first half', start: archive.start, end: split },
      { name: 'second half', start: split, end: archive.end },
    ].map((period) => ({
      period: period.name,
      from: new Date(period.start).toISOString(),
      to: new Date(period.end).toISOString(),
      results: s.rules.map((rule) => {
        const r = simulate(
          archive,
          series.bars,
          period.start,
          period.end,
          rule,
          s,
          rsi,
        );
        return {
          rule,
          returnPercent: r.returnPercent,
          maximumDrawdownPercent: r.maximumDrawdownPercent,
          closedTrades: r.closedTrades,
        };
      }),
    }));
    return {
      exchange: series.exchange,
      sdk: packages[series.exchange],
      symbol: series.symbol,
      quote: series.quote,
      market: series.market,
      results: full.map((r) => ({
        ...r,
        differenceFromHoldPercentPoints: r.returnPercent - hold.returnPercent,
      })),
      periods,
    };
  });
  return {
    simulation: true,
    asset: archive.asset,
    network: archive.network,
    interval: archive.interval,
    from: new Date(archive.start).toISOString(),
    to: new Date(archive.end).toISOString(),
    candles: total,
    settings: s,
    results,
    issues: archive.issues,
    partial: archive.issues.length > 0,
  };
}

type Report = ReturnType<typeof runBacktest>;

async function createArchive(
  q: URLSearchParams,
  s: Settings,
): Promise<Archive> {
  const asset = parseAsset(q.get('asset') ?? 'BTC');
  const exchanges = parseExchanges(q);
  const interval = parseInterval(q);
  const candles = parseInteger(q, 'candles', 72, 4, 1500);
  const step = INTERVAL_MS[interval];
  const current = Math.floor(Date.now() / step) * step;
  let end = current;
  const rawEnd = q.get('end');
  if (rawEnd !== null) {
    requireInput(
      /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}(\.\d{3})?Z)?$/.test(rawEnd),
      'end must be a UTC date or timestamp, such as 2026-12-30 or 2026-12-30T12:00:00Z',
    );
    end = Date.parse(rawEnd);
    requireInput(Number.isFinite(end), 'end is not a valid date');
    if (rawEnd.length === 10) {
      requireInput(
        new Date(end).toISOString().slice(0, 10) === rawEnd,
        'end is not a valid date',
      );
    }
    requireInput(end % step === 0, 'end must align with the candle interval');
    requireInput(end <= current, 'end must not be in the future');
  }
  const start = end - candles * step;
  const downloadedStart = start - warmup(s) * step;
  requireInput(downloadedStart >= 0, 'The requested period is too early');
  requireInput(
    (end - downloadedStart) / step <= 1800,
    'Request at most 1800 candles including warm-up',
  );
  const settled = await Promise.all(
    exchanges.map(async (exchange): Promise<ArchivedSeries | Issue> => {
      try {
        // Aggregated exchanges have shorter available histories.
        const result = await withTimeout(
          download({ exchange, asset, interval }, downloadedStart, end),
          exchange,
          60_000,
        );
        if (result.missing.length) {
          throw new Error(
            result.error ??
              exchange +
                ' is missing ' +
                result.missing.length +
                ' of the requested candles',
          );
        }
        const first = result.candles[0];
        if (!first) throw new Error('No candles returned by ' + exchange);
        const bars = result.candles.map((c) => ({
          time: c.timestamp,
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
          volume: c.volume,
        }));
        validateBars(bars, downloadedStart, end, step);
        return {
          exchange,
          symbol: first.symbol,
          quote: quoteFor(exchange),
          market: marketFor(exchange, true),
          bars,
        };
      } catch (error) {
        return { exchange, message: errorMessage(error) };
      }
    }),
  );
  const series: ArchivedSeries[] = [];
  const issues: Issue[] = [];
  for (const item of settled) {
    if ('bars' in item) series.push(item);
    else issues.push(item);
  }
  return {
    version: 1,
    asset,
    network: testnet ? 'testnet' : 'mainnet',
    interval,
    start,
    end,
    downloadedStart,
    series,
    issues,
  };
}

function validateBars(bars: Bar[], start: number, end: number, step: number) {
  requireInput(
    bars.length === (end - start) / step,
    'The candle archive has an incorrect number of candles',
  );
  bars.forEach((bar, i) => {
    requireInput(
      !!bar &&
        bar.time === start + i * step &&
        [bar.open, bar.high, bar.low, bar.close].every(
          (n) => typeof n === 'number' && Number.isFinite(n) && n > 0,
        ) &&
        typeof bar.volume === 'number' &&
        Number.isFinite(bar.volume) &&
        bar.volume >= 0,
      'The candle archive contains an invalid candle',
    );
    requireInput(
      bar.high >= Math.max(bar.open, bar.close, bar.low) &&
        bar.low <= Math.min(bar.open, bar.close),
      'The candle archive contains inconsistent price values',
    );
  });
}

async function loadArchive(file: string): Promise<Archive> {
  const info = await stat(file);
  requireInput(info.size <= 20_000_000, 'Archive is larger than 20 MB');
  let value: Archive;
  try {
    value = JSON.parse(await readFile(file, 'utf8')) as Archive;
  } catch {
    throw new InputError('Archive is not valid JSON');
  }
  requireInput(
    !!value &&
      value.version === 1 &&
      typeof value.asset === 'string' &&
      (value.network === 'mainnet' || value.network === 'testnet') &&
      typeof value.interval === 'string' &&
      Object.hasOwn(INTERVAL_MS, value.interval) &&
      Array.isArray(value.series) &&
      Array.isArray(value.issues),
    'Unsupported candle archive',
  );
  parseAsset(value.asset);
  const step = INTERVAL_MS[value.interval];
  requireInput(
    [value.start, value.end, value.downloadedStart].every(
      (n) => Number.isSafeInteger(n) && n >= 0 && n % step === 0,
    ) &&
      value.downloadedStart < value.start &&
      value.start < value.end &&
      (value.end - value.downloadedStart) / step <= 1800 &&
      (value.end - value.start) / step >= 4,
    'The candle archive has an invalid time range',
  );
  const seen = new Set<string>();
  for (const series of value.series) {
    requireInput(
      !!series &&
        typeof series.exchange === 'string' &&
        isExchange(series.exchange) &&
        !seen.has(series.exchange) &&
        typeof series.symbol === 'string' &&
        Array.isArray(series.bars),
      'The candle archive contains an invalid exchange',
    );
    seen.add(series.exchange);
    series.quote = quoteFor(series.exchange);
    series.market = marketFor(series.exchange, true);
    if (value.network === 'testnet') {
      requireInput(
        series.exchange === 'hyperliquid',
        'Testnet archives support Hyperliquid only',
      );
    }
    validateBars(series.bars, value.downloadedStart, value.end, step);
  }
  for (const issue of value.issues) {
    requireInput(
      !!issue &&
        typeof issue.exchange === 'string' &&
        isExchange(issue.exchange) &&
        typeof issue.message === 'string',
      'The candle archive contains an invalid issue',
    );
  }
  return value;
}

function csvCell(value: string | number | boolean | null): string {
  if (value === null) return '';
  const text = String(value);
  const safe =
    typeof value === 'string' && /^[=+\-@\t\r\n]/.test(text)
      ? "'" + text
      : text;
  return '"' + safe.replaceAll('"', '""') + '"';
}

function csv(rows: (string | number | boolean | null)[][]): string {
  return rows.map((row) => row.map(csvCell).join(',')).join('\n') + '\n';
}

function formatOutput(report: Report, format: string): string {
  if (format === 'json') return JSON.stringify(report, null, 2) + '\n';
  if (format === 'csv') {
    const rows: (string | number | boolean | null)[][] = [
      [
        'exchange',
        'symbol',
        'quote',
        'market',
        'rule',
        'final_value',
        'return_percent',
        'maximum_drawdown_percent',
        'closed_trades',
        'exposure_percent',
        'difference_from_hold_percentage_points',
      ],
    ];
    for (const e of report.results) {
      for (const r of e.results) {
        rows.push([
          e.exchange,
          e.symbol,
          e.quote,
          e.market,
          r.rule,
          r.finalValue,
          r.returnPercent,
          r.maximumDrawdownPercent,
          r.closedTrades,
          r.exposurePercent,
          r.differenceFromHoldPercentPoints,
        ]);
      }
    }
    return csv(rows);
  }
  if (format === 'trades') {
    const rows: (string | number | boolean | null)[][] = [
      [
        'exchange',
        'symbol',
        'quote',
        'rule',
        'time',
        'side',
        'price',
        'quantity',
        'reason',
      ],
    ];
    for (const e of report.results) {
      for (const r of e.results) {
        for (const f of r.fills) {
          rows.push([
            e.exchange,
            e.symbol,
            e.quote,
            r.rule,
            f.time,
            f.side,
            f.price,
            f.quantity,
            f.reason,
          ]);
        }
      }
    }
    return csv(rows);
  }
  throw new InputError('format must be json, csv or trades');
}

function escapeHtml(value: unknown): string {
  return String(value).replace(
    /[&<>"']/g,
    (c) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      })[c] ?? c,
  );
}

function chart(report: Report): string {
  const first = report.results[0];
  if (!first) return '';
  const values = first.results.flatMap((r) => r.equity.map((e) => e.equity));
  const min = Math.min(report.settings.capital, ...values);
  const max = Math.max(report.settings.capital, ...values);
  const span = max - min || 1;
  const colours = ['#2563eb', '#c2410c', '#15803d', '#7e22ce'];
  const paths = first.results
    .map((r, index) => {
      const points = [report.settings.capital, ...r.equity.map((e) => e.equity)]
        .map((v, i, all) => {
          const x = 10 + (i / (all.length - 1)) * 880;
          const y = 290 - ((v - min) / span) * 280;
          return x.toFixed(2) + ',' + y.toFixed(2);
        })
        .join(' ');
      return (
        '<polyline fill="none" stroke-width="2" stroke="' +
        colours[index % colours.length] +
        '" points="' +
        points +
        '"/>'
      );
    })
    .join('');
  const legend = first.results
    .map(
      (r, i) =>
        '<span style="margin-right:1rem;color:' +
        colours[i % colours.length] +
        '">' +
        escapeHtml(r.rule) +
        '</span>',
    )
    .join('');
  return (
    '<h2>Simulated account value on ' +
    escapeHtml(first.exchange) +
    '</h2><p>' +
    escapeHtml(min.toFixed(2)) +
    ' to ' +
    escapeHtml(max.toFixed(2)) +
    ' ' +
    escapeHtml(first.quote) +
    '</p><svg viewBox="0 0 900 300" role="img" aria-label="Simulated account values" style="width:100%;background:#f8fafc">' +
    paths +
    '</svg><p>' +
    legend +
    '</p>'
  );
}

function html(report: Report): string {
  const rows = report.results
    .flatMap((e) =>
      e.results.map(
        (r) =>
          '<tr><td>' +
          [
            e.exchange,
            e.symbol + ' (' + e.quote + ', ' + e.market + ')',
            r.rule,
            r.finalValue.toFixed(2),
            r.returnPercent.toFixed(2) + '%',
            r.maximumDrawdownPercent.toFixed(2) + '%',
            r.closedTrades,
            e.periods
              .map((p) => {
                const match = p.results.find((x) => x.rule === r.rule);
                return match ? match.returnPercent.toFixed(2) + '%' : '';
              })
              .join(' / '),
          ]
            .map(escapeHtml)
            .join('</td><td>') +
          '</td></tr>',
      ),
    )
    .join('');
  const issues = report.issues
    .map(
      (i) =>
        '<li>' +
        escapeHtml(i.exchange) +
        ': ' +
        escapeHtml(i.message) +
        '</li>',
    )
    .join('');
  return (
    '<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Crypto backtest</title><style>body{font-family:system-ui,sans-serif;max-width:1100px;margin:2rem auto;padding:0 1rem;color:#111827}table{border-collapse:collapse;width:100%}th,td{border-bottom:1px solid #ddd;padding:.5rem;text-align:left}.table{overflow:auto}</style></head><body><h1>' +
    escapeHtml(report.asset) +
    ' crypto backtest</h1><p>' +
    escapeHtml(
      report.from +
        ' to ' +
        report.to +
        ' (' +
        report.interval +
        ', ' +
        report.network +
        ')',
    ) +
    '</p><p>Simulated results based on historical candles. Historical simulations do not predict future results.</p>' +
    chart(report) +
    '<div class="table"><table><thead><tr><th>Exchange</th><th>Market</th><th>Rule</th><th>Final value</th><th>Return</th><th>Maximum drawdown</th><th>Closed trades</th><th>First / second half</th></tr></thead><tbody>' +
    rows +
    '</tbody></table></div>' +
    (issues ? '<h2>Excluded exchanges</h2><ul>' + issues + '</ul>' : '') +
    '</body></html>'
  );
}

const DATA_OPTIONS = ['asset', 'exchanges', 'interval', 'candles', 'end'];
const RULE_OPTIONS = [
  'rules',
  'fast',
  'slow',
  'rsiPeriod',
  'rsiEntry',
  'rsiExit',
  'breakout',
  'capital',
  'slippage',
];

function validateQuery(q: URLSearchParams, allowed: string[]) {
  const seen = new Set<string>();
  for (const key of q.keys()) {
    requireInput(allowed.includes(key), 'Unknown parameter: ' + key);
    requireInput(!seen.has(key), 'Repeated parameter: ' + key);
    seen.add(key);
  }
}

class NoDataError extends Error {}

function requireData(archive: Archive) {
  if (!archive.series.length) {
    throw new NoDataError(
      'No exchange returned a complete candle series: ' +
        archive.issues.map((i) => i.exchange + ': ' + i.message).join('; '),
    );
  }
}

const archiveCache = new Map<
  string,
  { expires: number; value: Promise<Archive> }
>();
let offline: Archive | undefined;

async function archiveFor(q: URLSearchParams, s: Settings): Promise<Archive> {
  if (offline) {
    for (const key of DATA_OPTIONS) {
      requireInput(
        !q.has(key),
        key + ' cannot be changed when replaying an archive',
      );
    }
    return offline;
  }
  const data = new URLSearchParams();
  for (const key of DATA_OPTIONS) {
    const value = q.get(key);
    if (value !== null) data.set(key, value);
  }
  // Validate all input before creating a cache entry.
  parseAsset(data.get('asset') ?? 'BTC');
  parseExchanges(data);
  const interval = parseInterval(data);
  parseInteger(data, 'candles', 72, 4, 1500);
  const key = JSON.stringify([
    [...data.entries()],
    warmup(s),
    Math.floor(Date.now() / INTERVAL_MS[interval]),
  ]);
  const hit = archiveCache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;
  if (archiveCache.size >= 10) {
    const oldest = archiveCache.keys().next().value;
    if (oldest !== undefined) archiveCache.delete(oldest);
  }
  const value = createArchive(data, s);
  archiveCache.set(key, { expires: Date.now() + 60_000, value });
  value.catch(() => {
    if (archiveCache.get(key)?.value === value) archiveCache.delete(key);
  });
  return value;
}

function description() {
  return {
    simulation: true,
    exchanges: available.map((exchange) => ({
      exchange,
      sdk: packages[exchange],
      quote: quoteFor(exchange),
      market: marketFor(exchange, true),
    })),
    rules: RULES,
    intervals: Object.keys(INTERVAL_MS),
    endpoints: {
      '/v1/backtest': 'Run simulated trading rules and return a report',
      '/v1/archive': 'Download the candles used for a backtest',
      '/report': 'View an HTML report',
    },
    dataParameters: DATA_OPTIONS,
    ruleParameters: RULE_OPTIONS,
  };
}

async function serve() {
  const port = Number(args.port);
  requireInput(
    Number.isInteger(port) && port >= 1 && port <= 65535,
    'port must be between 1 and 65535',
  );
  let active = 0;
  const server = createServer(async (request, response) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Cache-Control', 'no-store');
    const json = (status: number, body: unknown) => {
      response.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
      });
      response.end(JSON.stringify(body));
    };
    const hosts = ['127.0.0.1:' + port, 'localhost:' + port];
    if (!hosts.includes(request.headers.host ?? '')) {
      json(403, { error: 'Unexpected Host header' });
      return;
    }
    if (request.method !== 'GET') {
      response.setHeader('Allow', 'GET');
      json(405, { error: 'Only GET is supported' });
      return;
    }
    if (active >= 5) {
      json(429, { error: 'Too many active requests' });
      return;
    }
    active++;
    try {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1:' + port);
      const q = url.searchParams;
      if (url.pathname === '/v1') {
        validateQuery(q, []);
        json(200, description());
        return;
      }
      if (!['/v1/backtest', '/v1/archive', '/report'].includes(url.pathname)) {
        json(404, { error: 'Unknown endpoint' });
        return;
      }
      const isArchive = url.pathname === '/v1/archive';
      validateQuery(
        q,
        offline
          ? isArchive
            ? []
            : [
                ...RULE_OPTIONS,
                ...(url.pathname === '/report' ? [] : ['format']),
              ]
          : [
              ...DATA_OPTIONS,
              ...RULE_OPTIONS,
              ...(isArchive || url.pathname === '/report' ? [] : ['format']),
            ],
      );
      const s = settings(q);
      const format = q.get('format') ?? 'json';
      requireInput(
        ['json', 'csv', 'trades'].includes(format),
        'format must be json, csv or trades',
      );
      const archive = await archiveFor(q, s);
      requireData(archive);
      if (isArchive) {
        json(200, archive);
        return;
      }
      const report = runBacktest(archive, s);
      if (url.pathname === '/report') {
        response.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy':
            "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
        });
        response.end(html(report));
      } else if (format === 'json') {
        json(200, report);
      } else {
        response.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8' });
        response.end(formatOutput(report, format));
      }
    } catch (error) {
      if (error instanceof InputError) json(400, { error: error.message });
      else if (error instanceof NoDataError)
        json(502, { error: error.message });
      else {
        console.error(errorMessage(error));
        json(500, { error: 'Backtest failed' });
      }
    } finally {
      active--;
    }
  });
  server.listen(port, '127.0.0.1', () => {
    console.error(
      'Crypto backtesting API listening on http://127.0.0.1:' + port,
    );
  });
}

async function main() {
  const command = args._command ?? 'run';
  if (args.help) {
    console.log(
      [
        'Usage: node crypto-backtesting-api.mts [run|serve] [options]',
        'Data: --asset BTC --exchanges hyperliquid,binance --interval 1h --candles 72 --end <UTC date>',
        'Rules: --rules sma,rsi,breakout,hold --fast 5 --slow 20 --rsiPeriod 14',
        '       --rsiEntry 30 --rsiExit 55 --breakout 20 --capital 1000 --slippage 5',
        'Files: --save archive.json --replay archive.json --out report.json',
        'Other: --format json|csv|trades|table --testnet --port 4200',
      ].join('\n'),
    );
    return;
  }
  requireInput(command === 'run' || command === 'serve', 'Use run or serve');
  requireInput(
    !(args.save && args.replay),
    'Use either --save or --replay, not both',
  );
  requireInput(
    !(testnet && args.replay),
    'A saved archive already specifies its network; omit --testnet',
  );
  const q = new URLSearchParams();
  const cli = args as unknown as Record<string, unknown>;
  for (const key of [...DATA_OPTIONS, ...RULE_OPTIONS, 'format']) {
    const value = cli[key];
    if (typeof value === 'string') q.set(key, value);
  }
  if (args.replay) offline = await loadArchive(args.replay);
  if (command === 'serve') {
    requireInput(
      q.size === 0 && !args.save && !args.out,
      'Pass backtest parameters in the HTTP request when using serve; only --replay, --port and --testnet are supported at startup',
    );
    await serve();
    return;
  }
  const s = settings(q);
  const format = q.get('format') ?? 'table';
  requireInput(
    ['json', 'csv', 'trades', 'table'].includes(format),
    'format must be json, csv, trades or table',
  );
  if (args.out && args.save) {
    requireInput(
      resolve(args.out) !== resolve(args.save),
      '--out and --save must be different files',
    );
  }
  if (args.out && args.replay) {
    requireInput(
      resolve(args.out) !== resolve(args.replay),
      '--out must not overwrite the replayed archive',
    );
  }
  const archive = await archiveFor(q, s);
  requireData(archive);
  const report = runBacktest(archive, s);
  if (args.save) {
    await writeFile(args.save, JSON.stringify(archive, null, 2) + '\n', {
      flag: 'wx',
    });
  }
  let output: string;
  if (format === 'table') {
    const rows = report.results.flatMap((e) =>
      e.results.map((r) => ({
        exchange: e.exchange,
        quote: e.quote,
        rule: r.rule,
        return: Number(r.returnPercent.toFixed(2)),
        maxDrawdown: Number(r.maximumDrawdownPercent.toFixed(2)),
        trades: r.closedTrades,
      })),
    );
    const header = [
      'exchange',
      'quote',
      'rule',
      'return %',
      'max drawdown %',
      'trades',
    ];
    const table = [
      header,
      ...rows.map((r) => [
        r.exchange,
        r.quote,
        r.rule,
        String(r.return),
        String(r.maxDrawdown),
        String(r.trades),
      ]),
    ];
    const widths = header.map((_, i) =>
      Math.max(...table.map((row) => row[i]!.length)),
    );
    output =
      'Simulation: ' +
      report.asset +
      ', ' +
      report.interval +
      ', ' +
      report.from +
      ' to ' +
      report.to +
      '\n' +
      table
        .map((row) =>
          row
            .map((cell, i) => cell.padEnd(widths[i]!))
            .join('  ')
            .trimEnd(),
        )
        .join('\n') +
      '\n';
  } else {
    output = formatOutput(report, format);
  }
  if (args.out) await writeFile(args.out, output);
  else process.stdout.write(output);
  for (const issue of archive.issues) {
    console.error('Excluded ' + issue.exchange + ': ' + issue.message);
  }
  if (archive.issues.length) process.exitCode = 2;
}

main().catch((error: unknown) => {
  console.error(errorMessage(error));
  process.exitCode = 1;
});
