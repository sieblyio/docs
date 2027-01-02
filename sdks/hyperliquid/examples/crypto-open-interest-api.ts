import { readFile, stat, writeFile, appendFile } from 'node:fs/promises';
import { createServer, type IncomingMessage } from 'node:http';

import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import {
  RestClient as HyperliquidClient,
  type PerpMetaAndAssetContexts,
} from '@siebly/hyperliquid-api';
import {
  USDMClient as BinanceClient,
  type FuturesSymbolExchangeInfo,
  type MarkPrice as BinanceMarkPrice,
} from 'binance';
import {
  RestClientV5 as BybitClient,
  type LinearInverseInstrumentInfoV5,
  type TickerLinearInverseV5,
} from 'bybit-api';
import {
  RestClient as OkxClient,
  type Instrument as OkxInstrument,
} from 'okx-api';
import {
  RestClientV3 as BitgetClient,
  type InstrumentV3 as BitgetInstrument,
  type TickerV3 as BitgetTicker,
} from 'bitget-api';
import {
  FuturesClient as KucoinClient,
  type FuturesSymbolInfo as KucoinContract,
} from 'kucoin-api';
import {
  RestClient as GateClient,
  type FuturesContract as GateContract,
} from 'gateio-api';
import {
  CBAdvancedTradeGlobalClient as CoinbaseClient,
  type AdvTradeGlobalInstrument as CoinbaseInstrument,
  type AdvTradeGlobalTickerNotification as CoinbaseTicker,
} from 'coinbase-api';
import {
  DerivativesClient as KrakenClient,
  type FuturesInstrument as KrakenInstrument,
  type FuturesTicker as KrakenTicker,
} from '@siebly/kraken-api';
import {
  FuturesClient as HtxClient,
  type FuturesContractInfo as HtxContract,
} from '@siebly/htx-api';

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

interface RawFutures {
  symbol: string;
  quote: string;
  orderUnit: 'base' | 'contracts';
  contractSize: Numeric;
  sizeStep: Numeric;
  minOrder: Numeric;
  minNotional?: Numeric;
  priceTick: Numeric;
  maxLeverage: Numeric;
  lastPrice: Numeric;
  markPrice: Numeric;
  indexPrice: Numeric;
  openInterest: Numeric;
}

interface FuturesMarket {
  asset: string;
  exchange: Exchange;
  symbol: string;
  quote: string;
  orderUnit: 'base' | 'contracts';
  contractSize: number;
  sizeStep: number | null;
  minOrder: number | null;
  minNotional: number | null;
  priceTick: number | null;
  maxLeverage: number | null;
  lastPrice: number | null;
  markPrice: number;
  indexPrice: number | null;
  markIndexDifferencePercent: number | null;
  openInterest: number | null;
  openInterestValue: number | null;
}

function num(value: Numeric): number | null {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function positive(value: Numeric): number | null {
  const n = num(value);
  return n !== null && n > 0 ? n : null;
}

// OKX declares these two public endpoints as untyped responses.
function field(record: unknown, key: string): Numeric {
  if (typeof record !== 'object' || record === null) return null;
  const value: unknown = Object.entries(record).find(
    ([name]) => name === key,
  )?.[1];
  return typeof value === 'string' || typeof value === 'number' ? value : null;
}

function keyed(rows: unknown[], assetSymbols: Map<string, string>) {
  const result = new Map<string, unknown>();
  for (const row of rows) {
    const id = field(row, 'instId');
    if (typeof id === 'string' && assetSymbols.has(id)) result.set(id, row);
  }
  return result;
}

function clean(value: number): number {
  return Number(value.toPrecision(12));
}

function check(ok: boolean, message: unknown): void {
  if (!ok) {
    throw new Error(
      typeof message === 'string' ? message : JSON.stringify(message),
    );
  }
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

const parsed = parseArgs({
  allowPositionals: true,
  options: {
    exchanges: { type: 'string' },
    assets: { type: 'string' },
    format: { type: 'string' },
    out: { type: 'string' },
    port: { type: 'string' },
    before: { type: 'string' },
    after: { type: 'string' },
    threshold: { type: 'string' },
    samples: { type: 'string' },
    interval: { type: 'string' },
    testnet: { type: 'boolean' },
    help: { type: 'boolean' },
  },
});
const args = parsed.values;
const testnet = args.testnet ?? false;
const available: Exchange[] = testnet ? ['hyperliquid'] : [...EXCHANGES];
const hyperliquid = new HyperliquidClient({ testnet });
const binance = new BinanceClient();
const bybit = new BybitClient();
const okx = new OkxClient();
const bitget = new BitgetClient();
const kucoin = new KucoinClient();
const gate = new GateClient();
const coinbase = new CoinbaseClient();
const kraken = new KrakenClient();
const htx = new HtxClient();

class PartialFailure extends Error {
  readonly rows: FuturesMarket[];
  constructor(message: string, rows: FuturesMarket[]) {
    super(message);
    this.rows = rows;
  }
}

function normalise(
  asset: string,
  exchange: Exchange,
  raw: RawFutures,
): FuturesMarket {
  const contractSize = positive(raw.contractSize);
  const markPrice = positive(raw.markPrice);
  if (contractSize === null || markPrice === null) {
    throw new Error(
      'Missing contract size or mark price on ' +
        exchange +
        ' for ' +
        raw.symbol,
    );
  }
  const indexPrice = positive(raw.indexPrice);
  const oi = num(raw.openInterest);
  const openInterest = oi !== null && oi >= 0 ? oi : null;
  return {
    asset,
    exchange,
    symbol: raw.symbol,
    quote: raw.quote,
    orderUnit: raw.orderUnit,
    contractSize,
    sizeStep: positive(raw.sizeStep),
    minOrder: num(raw.minOrder),
    minNotional: num(raw.minNotional),
    priceTick: positive(raw.priceTick),
    maxLeverage: positive(raw.maxLeverage),
    lastPrice: positive(raw.lastPrice),
    markPrice,
    indexPrice,
    markIndexDifferencePercent:
      indexPrice === null
        ? null
        : ((markPrice - indexPrice) / indexPrice) * 100,
    openInterest,
    openInterestValue: openInterest === null ? null : openInterest * markPrice,
  };
}

function times(value: Numeric, factor: Numeric): number | null {
  const a = num(value);
  const b = num(factor);
  return a === null || b === null ? null : a * b;
}

async function fetchFutures(
  exchange: Exchange,
  assets: string[],
): Promise<FuturesMarket[]> {
  const found = new Map<string, RawFutures>();
  const symbolFor = (asset: string): string => {
    const btc = (alt: string) => (asset === 'BTC' ? alt : asset);
    switch (exchange) {
      case 'hyperliquid':
        return asset;
      case 'okx':
        return asset + '-USDT-SWAP';
      case 'kucoin':
        return btc('XBT') + 'USDTM';
      case 'gateio':
        return asset + '_USDT';
      case 'coinbase':
        return asset + '_USDC-PERPETUAL';
      case 'kraken':
        return 'PF_' + btc('XBT') + 'USD';
      case 'htx':
        return asset + '-USDT';
      default:
        return asset + 'USDT';
    }
  };
  const wanted = new Map(assets.map((asset) => [symbolFor(asset), asset]));
  const add = (raw: RawFutures) => {
    const asset = wanted.get(raw.symbol);
    if (asset !== undefined) found.set(asset, raw);
  };
  const failures: Error[] = [];
  // Keep other assets when a single instrument request fails.
  async function eachSymbol(
    load: (symbol: string, asset: string) => Promise<void>,
  ) {
    for (const [symbol, asset] of wanted) {
      try {
        await load(symbol, asset);
      } catch (error) {
        failures.push(new Error(symbol + ': ' + errorMessage(error)));
      }
    }
  }

  switch (exchange) {
    case 'hyperliquid': {
      const [meta, contexts]: PerpMetaAndAssetContexts =
        await hyperliquid.getPerpAssetContexts();
      meta.universe.forEach((asset, i) => {
        const context = contexts[i];
        if (!context || asset.isDelisted) return;
        const step = 10 ** -asset.szDecimals;
        add({
          symbol: asset.name,
          quote: 'USDC',
          orderUnit: 'base',
          contractSize: 1,
          sizeStep: step,
          minOrder: step,
          minNotional: 10,
          priceTick: null,
          maxLeverage: asset.maxLeverage,
          lastPrice: null,
          markPrice: context.markPx,
          indexPrice: context.oraclePx,
          openInterest: context.openInterest,
        });
      });
      break;
    }
    case 'binance': {
      const [info, marks, prices] = await Promise.all([
        binance.getExchangeInfo(),
        binance.getMarkPrice(),
        binance.getSymbolPriceTicker(),
      ]);
      const markBySymbol = new Map<string, BinanceMarkPrice>(
        marks.map((m) => [m.symbol, m]),
      );
      const priceBySymbol = new Map(prices.map((p) => [p.symbol, p.price]));
      const contracts = new Map<string, FuturesSymbolExchangeInfo>(
        info.symbols
          .filter(
            (s) =>
              wanted.has(s.symbol) &&
              String(s.contractType) === 'PERPETUAL' &&
              String(s.status) === 'TRADING',
          )
          .map((s) => [s.symbol, s]),
      );
      await eachSymbol(async (symbol) => {
        const contract = contracts.get(symbol);
        const mark = markBySymbol.get(symbol);
        if (!contract || !mark) return;
        const oi = await binance.getOpenInterest({ symbol });
        add({
          symbol,
          quote: contract.quoteAsset,
          orderUnit: 'base',
          contractSize: 1,
          sizeStep: field(
            contract.filters.find((f) => f.filterType === 'LOT_SIZE'),
            'stepSize',
          ),
          minOrder: field(
            contract.filters.find((f) => f.filterType === 'LOT_SIZE'),
            'minQty',
          ),
          minNotional: field(
            contract.filters.find((f) => f.filterType === 'MIN_NOTIONAL'),
            'notional',
          ),
          priceTick: field(
            contract.filters.find((f) => f.filterType === 'PRICE_FILTER'),
            'tickSize',
          ),
          maxLeverage: null,
          lastPrice: priceBySymbol.get(symbol),
          markPrice: mark.markPrice,
          indexPrice: mark.indexPrice,
          openInterest: oi.openInterest,
        });
      });
      break;
    }
    case 'bybit': {
      const tickers = await bybit.getTickers({ category: 'linear' });
      check(tickers.retCode === 0, tickers.retMsg);
      const tickerBySymbol = new Map<string, TickerLinearInverseV5>();
      for (const ticker of tickers.result.list) {
        if ('markPrice' in ticker) tickerBySymbol.set(ticker.symbol, ticker);
      }
      await eachSymbol(async (symbol) => {
        const ticker = tickerBySymbol.get(symbol);
        if (!ticker) return;
        const info = await bybit.getInstrumentsInfo({
          category: 'linear',
          symbol,
        });
        check(info.retCode === 0, info.retMsg);
        const instruments: LinearInverseInstrumentInfoV5[] = info.result.list;
        for (const instrument of instruments) {
          if (
            instrument.contractType !== 'LinearPerpetual' ||
            instrument.status !== 'Trading'
          )
            continue;
          // Bybit's openInterest counts both sides; use the single-sided value.
          const bothSides = num(ticker.openInterest);
          add({
            symbol: instrument.symbol,
            quote: instrument.quoteCoin,
            orderUnit: 'base',
            contractSize: 1,
            sizeStep: instrument.lotSizeFilter.qtyStep,
            minOrder: instrument.lotSizeFilter.minOrderQty,
            minNotional: instrument.lotSizeFilter.minNotionalValue,
            priceTick: instrument.priceFilter.tickSize,
            maxLeverage: instrument.leverageFilter.maxLeverage,
            lastPrice: ticker.lastPrice,
            markPrice: ticker.markPrice,
            indexPrice: ticker.indexPrice,
            openInterest:
              num(ticker.singleOpenInterest) ??
              (bothSides === null ? null : bothSides / 2),
          });
        }
      });
      break;
    }
    case 'okx': {
      const [instruments, tickers, oi, marks, indexes]: [
        OkxInstrument[],
        Awaited<ReturnType<OkxClient['getTickers']>>,
        unknown[],
        unknown[],
        Awaited<ReturnType<OkxClient['getIndexTickers']>>,
      ] = await Promise.all([
        okx.getInstruments({ instType: 'SWAP' }),
        okx.getTickers({ instType: 'SWAP' }),
        okx.getOpenInterest({ instType: 'SWAP' }),
        okx.getMarkPrice({ instType: 'SWAP' }),
        okx.getIndexTickers({ quoteCcy: 'USDT' }),
      ]);
      const oiById = keyed(oi, wanted);
      const markById = keyed(marks, wanted);
      const lastById = new Map(tickers.map((t) => [t.instId, t.last]));
      const indexById = new Map(indexes.map((i) => [i.instId, i.idxPx]));
      for (const instrument of instruments) {
        if (
          !wanted.has(instrument.instId) ||
          instrument.state !== 'live' ||
          instrument.ctType !== 'linear'
        )
          continue;
        const multiplier = num(instrument.ctMult) || 1;
        add({
          symbol: instrument.instId,
          quote: instrument.settleCcy,
          orderUnit: 'contracts',
          contractSize: times(instrument.ctVal, multiplier),
          sizeStep: instrument.lotSz,
          minOrder: instrument.minSz,
          priceTick: instrument.tickSz,
          maxLeverage: instrument.lever,
          lastPrice: lastById.get(instrument.instId),
          markPrice: field(markById.get(instrument.instId), 'markPx'),
          indexPrice: indexById.get(instrument.instFamily),
          openInterest: field(oiById.get(instrument.instId), 'oiCcy'),
        });
      }
      break;
    }
    case 'bitget': {
      const [info, tickers] = await Promise.all([
        bitget.getInstruments({ category: 'USDT-FUTURES' }),
        bitget.getTickers({ category: 'USDT-FUTURES' }),
      ]);
      check(info.code === '00000', info.msg);
      check(tickers.code === '00000', tickers.msg);
      const tickerBySymbol = new Map<string, BitgetTicker>(
        tickers.data.map((t) => [t.symbol, t]),
      );
      const instruments: BitgetInstrument[] = info.data;
      for (const instrument of instruments) {
        const ticker = tickerBySymbol.get(instrument.symbol);
        if (
          !ticker ||
          instrument.status !== 'online' ||
          (instrument.type !== undefined && instrument.type !== 'perpetual')
        )
          continue;
        const precision = num(instrument.quantityPrecision);
        add({
          symbol: instrument.symbol,
          quote: instrument.quoteCoin,
          orderUnit: 'base',
          contractSize: 1,
          sizeStep:
            positive(instrument.quantityMultiplier) ??
            (precision === null ? null : 10 ** -precision),
          minOrder: instrument.minOrderQty,
          minNotional: instrument.minOrderAmount,
          priceTick: instrument.priceMultiplier,
          maxLeverage: instrument.maxLeverage,
          lastPrice: ticker.lastPrice,
          markPrice: ticker.markPrice,
          indexPrice: ticker.indexPrice,
          openInterest: ticker.openInterest,
        });
      }
      break;
    }
    case 'kucoin': {
      const res = await kucoin.getSymbols();
      check(res.code === '200000', res);
      const contracts: KucoinContract[] = res.data;
      for (const contract of contracts) {
        if (
          !wanted.has(contract.symbol) ||
          contract.type !== 'FFWCSX' ||
          contract.status !== 'Open' ||
          contract.isInverse
        )
          continue;
        add({
          symbol: contract.symbol,
          quote: contract.quoteCurrency,
          orderUnit: 'contracts',
          contractSize: contract.multiplier,
          sizeStep: contract.lotSize,
          minOrder: contract.lotSize,
          priceTick: contract.tickSize,
          maxLeverage: contract.maxLeverage,
          lastPrice: contract.lastTradePrice,
          markPrice: contract.markPrice,
          indexPrice: contract.indexPrice,
          openInterest: times(contract.openInterest, contract.multiplier),
        });
      }
      break;
    }
    case 'gateio': {
      const contracts: GateContract[] = await gate.getFuturesContracts({
        settle: 'usdt',
      });
      for (const contract of contracts) {
        if (
          !contract.name ||
          !wanted.has(contract.name) ||
          contract.in_delisting ||
          contract.type !== 'direct' ||
          (contract.status !== undefined && contract.status !== 'trading')
        )
          continue;
        add({
          symbol: contract.name,
          quote: 'USDT',
          orderUnit: 'contracts',
          contractSize: contract.quanto_multiplier,
          // Round down to whole contracts; some Gate responses omit fractional minimums.
          sizeStep: 1,
          minOrder: contract.order_size_min,
          priceTick: contract.order_price_round,
          maxLeverage: contract.leverage_max,
          lastPrice: contract.last_price,
          markPrice: contract.mark_price,
          indexPrice: contract.index_price,
          openInterest: times(
            contract.position_size,
            contract.quanto_multiplier,
          ),
        });
      }
      break;
    }
    case 'coinbase': {
      const instruments: CoinbaseInstrument[] = await coinbase.getInstruments({
        currency: 'any',
        kind: 'future',
      });
      const contracts = new Map(
        instruments
          .filter(
            (i) =>
              wanted.has(i.instrument_name) &&
              i.is_active &&
              i.settlement_period === 'perpetual' &&
              i.instrument_type === 'linear',
          )
          .map((i) => [i.instrument_name, i]),
      );
      await eachSymbol(async (symbol) => {
        const instrument = contracts.get(symbol);
        if (!instrument) return;
        const ticker: CoinbaseTicker = await coinbase.getTicker({
          instrument_name: symbol,
        });
        add({
          symbol,
          quote: instrument.quote_currency,
          orderUnit: 'base',
          contractSize: 1,
          sizeStep:
            positive(instrument.qty_tick_size) ?? instrument.min_trade_amount,
          minOrder: instrument.min_trade_amount,
          priceTick: instrument.tick_size,
          maxLeverage: instrument.max_leverage,
          lastPrice: ticker.last_price,
          markPrice: ticker.mark_price,
          indexPrice: ticker.index_price,
          openInterest: ticker.open_interest,
        });
      });
      break;
    }
    case 'kraken': {
      const [info, tickers] = await Promise.all([
        kraken.getInstruments(),
        kraken.getTickers(),
      ]);
      const tickerBySymbol = new Map<string, KrakenTicker>(
        tickers.tickers.map((t) => [t.symbol.toUpperCase(), t]),
      );
      const instruments: KrakenInstrument[] = info.instruments;
      for (const instrument of instruments) {
        const symbol = instrument.symbol.toUpperCase();
        const ticker = tickerBySymbol.get(symbol);
        if (
          !ticker ||
          !instrument.tradeable ||
          ticker.suspended ||
          instrument.type !== 'flexible_futures' ||
          !symbol.startsWith('PF_')
        )
          continue;
        const precision = instrument.contractValueTradePrecision;
        const step = precision === undefined ? null : 10 ** -precision;
        add({
          symbol,
          quote: instrument.quote ?? 'USD',
          orderUnit: 'base',
          contractSize: 1,
          sizeStep: step === null ? null : times(step, instrument.contractSize),
          minOrder: step === null ? null : times(step, instrument.contractSize),
          priceTick: instrument.tickSize,
          maxLeverage: null,
          lastPrice: ticker.last,
          markPrice: ticker.markPrice,
          indexPrice: ticker.indexPrice,
          openInterest: times(ticker.openInterest, instrument.contractSize),
        });
      }
      break;
    }
    case 'htx': {
      const [info, oi, indexes, tickers] = await Promise.all([
        htx.getLinearSwapContractInfo({ business_type: 'swap' }),
        htx.getLinearSwapOpenInterest({ business_type: 'swap' }),
        htx.getLinearSwapIndexPrice(),
        htx.getLinearSwapTickers({ business_type: 'swap' }),
      ]);
      check(info.status === 'ok', info);
      check(oi.status === 'ok', oi);
      check(indexes.status === 'ok', indexes);
      check(tickers.status === 'ok', tickers);
      const oiByCode = new Map(oi.data.map((r) => [r.contract_code, r.amount]));
      const indexByCode = new Map(
        indexes.data.map((r) => [r.contract_code, r.index_price]),
      );
      const lastByCode = new Map(
        tickers.ticks.map((r) => [r.contract_code, r.close]),
      );
      const contracts = new Map<string, HtxContract>(
        info.data
          .filter(
            (c) =>
              wanted.has(c.contract_code) &&
              c.contract_status === 1 &&
              c.business_type === 'swap',
          )
          .map((c) => [c.contract_code, c]),
      );
      await eachSymbol(async (symbol) => {
        const contract = contracts.get(symbol);
        if (!contract) return;
        const marks = await htx.getLinearSwapMarkKlines({
          contract_code: symbol,
          period: '1min',
          size: 1,
        });
        check(marks.status === 'ok', marks);
        const latest = [...marks.data].sort((a, b) => b.id - a.id)[0];
        add({
          symbol,
          quote: 'USDT',
          orderUnit: 'contracts',
          contractSize: contract.contract_size,
          sizeStep: 1,
          minOrder: 1,
          priceTick: contract.price_tick,
          maxLeverage: null,
          lastPrice: lastByCode.get(symbol),
          markPrice: latest?.close,
          indexPrice: indexByCode.get(symbol),
          openInterest: oiByCode.get(symbol),
        });
      });
      break;
    }
  }

  if (failures.length) {
    throw new PartialFailure(
      failures.map((f) => f.message).join('; '),
      collect(),
    );
  }
  function collect(): FuturesMarket[] {
    return assets.flatMap((asset) => {
      const raw = found.get(asset);
      return raw ? [normalise(asset, exchange, raw)] : [];
    });
  }
  return collect();
}

function isExchange(value: string): value is Exchange {
  return EXCHANGES.some((exchange) => exchange === value);
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(new Error('Request timed out after ' + ms / 1000 + ' s')),
          ms,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

class InputError extends Error {}

function requireInput(ok: boolean, message: string): asserts ok {
  if (!ok) throw new InputError(message);
}

interface Market {
  asset: string;
  exchange: Exchange;
  symbol: string;
  quote: string;
  markPrice: number;
  openInterest: number | null;
  openInterestValue: number | null;
}

interface Failure {
  exchange: Exchange;
  asset: string | null;
  error: string;
}

interface Snapshot {
  kind: 'crypto-open-interest';
  version: 1;
  environment: 'mainnet' | 'testnet';
  startedAt: string;
  completedAt: string;
  assets: string[];
  exchanges: Exchange[];
  markets: Market[];
  errors: Failure[];
}

interface Settings {
  assets: string[];
  exchanges: Exchange[];
  format: 'json' | 'csv';
  threshold: number;
}

function list(value: string, name: string): string[] {
  const values = value.split(',').map((v) => v.trim());
  requireInput(
    values.length > 0 && values.every((v) => v.length > 0),
    name + ' must be a comma-separated list without empty items',
  );
  return [...new Set(values.map((v) => v.toLowerCase()))];
}

function finiteInput(value: string, name: string): number {
  requireInput(
    /^(?:\d+(?:\.\d+)?|\.\d+)$/.test(value),
    name + ' must be a non-negative number',
  );
  const n = Number(value);
  requireInput(Number.isFinite(n), name + ' must be finite');
  return n;
}

function integer(
  value: string,
  name: string,
  min: number,
  max: number,
): number {
  const n = finiteInput(value, name);
  requireInput(
    Number.isInteger(n) && n >= min && n <= max,
    name + ' must be an integer from ' + min + ' to ' + max,
  );
  return n;
}

function parseFormat(value: string | null): 'json' | 'csv' {
  const format = value ?? 'json';
  requireInput(
    format === 'json' || format === 'csv',
    'format must be json or csv',
  );
  return format;
}

function parseThreshold(value: string | null): number {
  const threshold = finiteInput(value ?? '5', 'threshold');
  requireInput(threshold <= 10000, 'threshold must not exceed 10000');
  return threshold;
}

function validateQuery(q: URLSearchParams, allowed: string[]): void {
  for (const key of q.keys()) {
    requireInput(allowed.includes(key), 'Unknown parameter: ' + key);
    requireInput(q.getAll(key).length === 1, 'Repeated parameter: ' + key);
  }
}

function settings(q: URLSearchParams): Settings {
  validateQuery(q, ['assets', 'exchanges', 'format', 'threshold']);
  const assets = list(q.get('assets') ?? 'btc', 'assets').map((a) =>
    a.toUpperCase(),
  );
  requireInput(assets.length <= 10, 'Use at most 10 assets');
  for (const asset of assets) {
    requireInput(
      /^[A-Z0-9]{1,20}$/.test(asset),
      'Use asset symbols such as BTC, ETH or SOL',
    );
  }
  const exchanges =
    q.get('exchanges') === null
      ? [...available]
      : list(q.get('exchanges') ?? '', 'exchanges').map((e) => {
          requireInput(isExchange(e), 'Unknown exchange: ' + e);
          requireInput(
            available.includes(e as Exchange),
            'Testnet mode supports Hyperliquid only',
          );
          return e as Exchange;
        });
  return {
    assets,
    exchanges,
    format: parseFormat(q.get('format')),
    threshold: parseThreshold(q.get('threshold')),
  };
}

const keyOf = (m: Pick<Market, 'asset' | 'exchange'>): string =>
  m.asset + ':' + m.exchange;

const sum = (values: number[]): number =>
  clean(values.reduce((total, value) => total + value, 0));

function percent(change: number, previous: number | null): number | null {
  if (previous === null || previous === 0) return null;
  return clean((change / previous) * 100);
}

function sharePercent(part: number, total: number): number | null {
  return total === 0 ? null : clean((part / total) * 100);
}

function compareOrder(a: Market, b: Market): number {
  return (
    (b.openInterestValue ?? -1) - (a.openInterestValue ?? -1) ||
    a.exchange.localeCompare(b.exchange)
  );
}

function summarise(snapshot: Snapshot) {
  const summaries = snapshot.assets.map((asset) => {
    const markets = snapshot.markets
      .filter((m) => m.asset === asset)
      .sort(compareOrder);
    const measured = markets.filter(
      (m): m is Market & { openInterest: number; openInterestValue: number } =>
        m.openInterest !== null && m.openInterestValue !== null,
    );
    const totalOpenInterest = sum(measured.map((m) => m.openInterest));
    const totalNotionalApproximate = sum(
      measured.map((m) => m.openInterestValue),
    );
    const byQuote = [...new Set(measured.map((m) => m.quote))]
      .sort()
      .map((quote) => {
        const group = measured.filter((m) => m.quote === quote);
        return {
          quote,
          openInterest: sum(group.map((m) => m.openInterest)),
          openInterestValue: sum(group.map((m) => m.openInterestValue)),
          exchanges: group.length,
        };
      });
    return {
      asset,
      requestedExchanges: snapshot.exchanges.length,
      measuredExchanges: measured.length,
      totalOpenInterest: measured.length ? totalOpenInterest : null,
      totalNotionalApproximate: measured.length
        ? totalNotionalApproximate
        : null,
      largestExchange: measured[0]?.exchange ?? null,
      byQuote,
      shares: measured.map((m) => ({
        exchange: m.exchange,
        quantitySharePercent: sharePercent(m.openInterest, totalOpenInterest),
        valueSharePercent: sharePercent(
          m.openInterestValue,
          totalNotionalApproximate,
        ),
      })),
    };
  });
  return {
    snapshot,
    complete:
      snapshot.errors.length === 0 &&
      summaries.every((s) => s.measuredExchanges === s.requestedExchanges),
    summaries,
  };
}

type Report = ReturnType<typeof summarise>;

async function collect(s: Settings): Promise<Snapshot> {
  const startedAt = new Date().toISOString();
  const results = await Promise.all(
    s.exchanges.map(async (exchange) => {
      const errors: Failure[] = [];
      let rows: FuturesMarket[] = [];
      try {
        rows = await withTimeout(fetchFutures(exchange, s.assets), 20_000);
      } catch (error) {
        if (error instanceof PartialFailure) rows = error.rows;
        errors.push({ exchange, asset: null, error: errorMessage(error) });
      }
      const markets: Market[] = [];
      for (const asset of s.assets) {
        const row = rows.find((r) => r.asset === asset);
        if (!row) {
          errors.push({
            exchange,
            asset,
            error: 'No eligible perpetual market data returned',
          });
          continue;
        }
        if (row.openInterest === null) {
          errors.push({
            exchange,
            asset,
            error: 'The exchange did not return open interest',
          });
        }
        markets.push({
          asset,
          exchange,
          symbol: row.symbol,
          quote: row.quote,
          markPrice: row.markPrice,
          openInterest: row.openInterest,
          openInterestValue:
            row.openInterest === null
              ? null
              : clean(row.openInterest * row.markPrice),
        });
      }
      return { markets, errors };
    }),
  );
  return {
    kind: 'crypto-open-interest',
    version: 1,
    environment: testnet ? 'testnet' : 'mainnet',
    startedAt,
    completedAt: new Date().toISOString(),
    assets: s.assets,
    exchanges: s.exchanges,
    markets: results.flatMap((r) => r.markets),
    errors: results.flatMap((r) => r.errors),
  };
}

function object(value: unknown, name: string): Record<string, unknown> {
  requireInput(
    typeof value === 'object' && value !== null && !Array.isArray(value),
    name + ' must be an object',
  );
  return value as Record<string, unknown>;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new InputError('Invalid JSON');
  }
}

function stringValue(value: unknown, name: string): string {
  requireInput(
    typeof value === 'string' && value.length > 0 && value.length <= 2000,
    name + ' must be a non-empty string',
  );
  return value;
}

function timestamp(value: unknown, name: string): string {
  const text = stringValue(value, name);
  requireInput(
    Number.isFinite(Date.parse(text)),
    name + ' must be a timestamp',
  );
  return text;
}

function readSnapshot(value: unknown): Snapshot {
  const wrapper = object(value, 'Report');
  const s = object(wrapper.snapshot, 'snapshot');
  requireInput(
    s.kind === 'crypto-open-interest' && s.version === 1,
    'Expected a crypto open interest report, version 1',
  );
  requireInput(
    s.environment === 'mainnet' || s.environment === 'testnet',
    'Invalid snapshot environment',
  );
  requireInput(
    Array.isArray(s.assets) &&
      Array.isArray(s.exchanges) &&
      Array.isArray(s.markets) &&
      Array.isArray(s.errors),
    'Invalid snapshot lists',
  );
  requireInput(
    s.assets.every((a) => typeof a === 'string') &&
      s.exchanges.every((e) => typeof e === 'string'),
    'Invalid asset or exchange list',
  );
  requireInput(
    s.markets.length <= 100 && s.errors.length <= 210,
    'Snapshot contains too many records',
  );
  const assets = s.assets.map((a: string) => {
    requireInput(/^[A-Z0-9]{1,20}$/.test(a), 'Invalid saved asset');
    return a;
  });
  const exchanges = s.exchanges.map((e: string): Exchange => {
    requireInput(isExchange(e), 'Invalid saved exchange');
    return e as Exchange;
  });
  requireInput(
    assets.length >= 1 &&
      assets.length <= 10 &&
      exchanges.length >= 1 &&
      new Set(assets).size === assets.length &&
      new Set(exchanges).size === exchanges.length,
    'Invalid saved asset or exchange selection',
  );
  if (s.environment === 'testnet') {
    requireInput(
      exchanges.every((e) => e === 'hyperliquid'),
      'Invalid Testnet exchanges',
    );
  }
  const seen = new Set<string>();
  const markets = s.markets.map((entry): Market => {
    const m = object(entry, 'Market');
    const asset = stringValue(m.asset, 'asset');
    const exchange = exchanges.find((e) => e === m.exchange);
    requireInput(
      assets.includes(asset) && exchange !== undefined,
      'Market does not belong to the saved selection',
    );
    const markPrice = m.markPrice;
    const openInterest = m.openInterest;
    requireInput(
      typeof markPrice === 'number' &&
        Number.isFinite(markPrice) &&
        markPrice > 0,
      'Invalid saved mark price',
    );
    requireInput(
      openInterest === null ||
        (typeof openInterest === 'number' &&
          Number.isFinite(openInterest) &&
          openInterest >= 0 &&
          Number.isFinite(openInterest * markPrice)),
      'Invalid saved open interest',
    );
    const market: Market = {
      asset,
      exchange,
      symbol: stringValue(m.symbol, 'symbol'),
      quote: stringValue(m.quote, 'quote'),
      markPrice,
      openInterest,
      openInterestValue:
        openInterest === null ? null : clean(openInterest * markPrice),
    };
    requireInput(!seen.has(keyOf(market)), 'Duplicate market in snapshot');
    seen.add(keyOf(market));
    return market;
  });
  const errors = s.errors.map((entry): Failure => {
    const e = object(entry, 'Error');
    const exchange = exchanges.find((item) => item === e.exchange);
    requireInput(exchange !== undefined, 'Invalid error exchange');
    requireInput(
      e.asset === null ||
        (typeof e.asset === 'string' && assets.includes(e.asset)),
      'Invalid error asset',
    );
    return {
      exchange,
      asset: e.asset as string | null,
      error: stringValue(e.error, 'error'),
    };
  });
  const startedAt = timestamp(s.startedAt, 'startedAt');
  const completedAt = timestamp(s.completedAt, 'completedAt');
  requireInput(
    Date.parse(startedAt) <= Date.parse(completedAt),
    'Snapshot completion precedes its start',
  );
  return {
    kind: 'crypto-open-interest',
    version: 1,
    environment: s.environment,
    startedAt,
    completedAt,
    assets,
    exchanges,
    markets,
    errors,
  };
}

async function loadFile(path: string): Promise<Snapshot> {
  const info = await stat(path);
  requireInput(
    info.isFile() && info.size <= 2_000_000,
    'Snapshot file must be at most 2 MB',
  );
  return readSnapshot(parseJson(await readFile(path, 'utf8')));
}

function compare(before: Snapshot, after: Snapshot, threshold: number) {
  requireInput(
    before.environment === after.environment,
    'Cannot compare Mainnet and Testnet snapshots',
  );
  requireInput(
    Date.parse(before.startedAt) <= Date.parse(after.startedAt),
    'The before snapshot must not be later than the after snapshot',
  );
  const later = new Map(after.markets.map((m) => [keyOf(m), m]));
  const earlierKeys = new Set(before.markets.map(keyOf));
  const unmatched: string[] = [];
  const changes = before.markets.flatMap((a) => {
    const b = later.get(keyOf(a));
    if (
      !b ||
      a.openInterest === null ||
      b.openInterest === null ||
      a.symbol !== b.symbol ||
      a.quote !== b.quote
    ) {
      unmatched.push(keyOf(a));
      return [];
    }
    const quantityChange = clean(b.openInterest - a.openInterest);
    const quantityChangePercent = percent(quantityChange, a.openInterest);
    const priceChangePercent = percent(b.markPrice - a.markPrice, a.markPrice);
    const quantityEffect = clean(quantityChange * a.markPrice);
    const priceEffect = clean((b.markPrice - a.markPrice) * b.openInterest);
    const beforeValue = clean(a.openInterest * a.markPrice);
    const afterValue = clean(b.openInterest * b.markPrice);
    const oiDirection =
      quantityChange > 0
        ? 'rising'
        : quantityChange < 0
          ? 'falling'
          : 'unchanged';
    const priceDirection =
      b.markPrice > a.markPrice
        ? 'rising'
        : b.markPrice < a.markPrice
          ? 'falling'
          : 'unchanged';
    return [
      {
        asset: a.asset,
        exchange: a.exchange,
        symbol: a.symbol,
        quote: a.quote,
        beforeOpenInterest: a.openInterest,
        afterOpenInterest: b.openInterest,
        quantityChange,
        quantityChangePercent,
        beforeMarkPrice: a.markPrice,
        afterMarkPrice: b.markPrice,
        priceChangePercent,
        beforeValue,
        afterValue,
        valueChange: clean(afterValue - beforeValue),
        quantityEffect,
        priceEffect,
        movement: 'Price ' + priceDirection + ', open interest ' + oiDirection,
        thresholdExceeded:
          quantityChangePercent !== null &&
          Math.abs(quantityChangePercent) >= threshold &&
          (threshold > 0 || quantityChange !== 0),
      },
    ];
  });
  for (const b of after.markets) {
    if (!earlierKeys.has(keyOf(b))) unmatched.push(keyOf(b));
  }
  const assets = [...new Set([...before.assets, ...after.assets])];
  const summaries = assets.map((asset) => {
    const rows = changes.filter((c) => c.asset === asset);
    const beforeOpenInterest = sum(rows.map((r) => r.beforeOpenInterest));
    const afterOpenInterest = sum(rows.map((r) => r.afterOpenInterest));
    return {
      asset,
      matchedExchanges: rows.length,
      beforeOpenInterest: rows.length ? beforeOpenInterest : null,
      afterOpenInterest: rows.length ? afterOpenInterest : null,
      changePercent: rows.length
        ? percent(afterOpenInterest - beforeOpenInterest, beforeOpenInterest)
        : null,
    };
  });
  return {
    environment: before.environment,
    before: before.startedAt,
    after: after.startedAt,
    thresholdPercent: threshold,
    summaries,
    changes,
    unmatched,
  };
}

type Comparison = ReturnType<typeof compare>;

function csvCell(value: string | number | boolean | null): string {
  if (value === null) return '';
  let text = String(value);
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) {
    text = "'" + text;
  }
  return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}

function csv(
  columns: string[],
  rows: (string | number | boolean | null)[][],
): string {
  return (
    [columns, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n') +
    '\r\n'
  );
}

function renderReport(report: Report, format: 'json' | 'csv'): string {
  if (format === 'json') return JSON.stringify(report, null, 2) + '\n';
  const s = report.snapshot;
  return csv(
    [
      'started_at',
      'environment',
      'asset',
      'exchange',
      'symbol',
      'quote',
      'mark_price',
      'open_interest_base',
      'open_interest_value',
      'quantity_share_percent',
      'value_share_percent',
    ],
    s.markets.map((m) => {
      const share = report.summaries
        .find((a) => a.asset === m.asset)
        ?.shares.find((a) => a.exchange === m.exchange);
      return [
        s.startedAt,
        s.environment,
        m.asset,
        m.exchange,
        m.symbol,
        m.quote,
        m.markPrice,
        m.openInterest,
        m.openInterestValue,
        share?.quantitySharePercent ?? null,
        share?.valueSharePercent ?? null,
      ];
    }),
  );
}

function renderComparison(c: Comparison, format: 'json' | 'csv'): string {
  if (format === 'json') return JSON.stringify(c, null, 2) + '\n';
  return csv(
    [
      'before',
      'after',
      'environment',
      'asset',
      'exchange',
      'quote',
      'before_open_interest',
      'after_open_interest',
      'quantity_change_percent',
      'price_change_percent',
      'value_change',
      'quantity_effect',
      'price_effect',
      'threshold_exceeded',
    ],
    c.changes.map((r) => [
      c.before,
      c.after,
      c.environment,
      r.asset,
      r.exchange,
      r.quote,
      r.beforeOpenInterest,
      r.afterOpenInterest,
      r.quantityChangePercent,
      r.priceChangePercent,
      r.valueChange,
      r.quantityEffect,
      r.priceEffect,
      r.thresholdExceeded,
    ]),
  );
}

async function requestBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    requireInput(size <= 2_000_000, 'Request body must be at most 2 MB');
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function serve(port: number): void {
  const cache = new Map<string, { expires: number; value: Promise<Report> }>();
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const send = (
      status: number,
      content: unknown,
      format: 'json' | 'csv' | 'raw-json' = 'json',
    ) => {
      res.writeHead(status, {
        'Content-Type':
          format === 'csv'
            ? 'text/csv; charset=utf-8'
            : 'application/json; charset=utf-8',
      });
      res.end(typeof content === 'string' ? content : JSON.stringify(content));
    };
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.pathname === '/health' && req.method === 'GET') {
        validateQuery(url.searchParams, []);
        send(200, { status: 'ok', exchanges: available });
        return;
      }
      if (url.pathname === '/open-interest') {
        if (req.method !== 'GET') {
          res.setHeader('Allow', 'GET');
          send(405, { error: 'Method not allowed' });
          return;
        }
        const s = settings(url.searchParams);
        const key = JSON.stringify([s.assets, s.exchanges]);
        const now = Date.now();
        for (const [k, entry] of cache) {
          if (entry.expires <= now) cache.delete(k);
        }
        let entry = cache.get(key);
        if (!entry) {
          if (cache.size >= 50) {
            send(503, { error: 'Too many requests; retry shortly' });
            return;
          }
          const value = collect(s).then(summarise);
          entry = { expires: now + 30_000, value };
          cache.set(key, entry);
          const current = entry;
          void value.then(
            () => {
              current.expires = Date.now() + 10_000;
            },
            () => {
              cache.delete(key);
            },
          );
        }
        const report = await entry.value;
        if (report.snapshot.markets.length === 0) {
          send(502, report);
        } else {
          send(200, renderReport(report, s.format), s.format);
        }
        return;
      }
      if (url.pathname === '/compare') {
        if (req.method !== 'POST') {
          res.setHeader('Allow', 'POST');
          send(405, { error: 'Method not allowed' });
          return;
        }
        validateQuery(url.searchParams, ['format']);
        const format = parseFormat(url.searchParams.get('format'));
        requireInput(
          (req.headers['content-type'] ?? '').split(';')[0]?.trim() ===
            'application/json',
          'Content-Type must be application/json',
        );
        const input = object(parseJson(await requestBody(req)), 'Request');
        for (const key of Object.keys(input)) {
          requireInput(
            ['before', 'after', 'threshold'].includes(key),
            'Unknown field: ' + key,
          );
        }
        requireInput(
          input.threshold === undefined ||
            (typeof input.threshold === 'number' &&
              Number.isFinite(input.threshold)),
          'threshold must be a number',
        );
        const threshold = parseThreshold(
          input.threshold === undefined ? null : String(input.threshold),
        );
        const result = compare(
          readSnapshot(input.before),
          readSnapshot(input.after),
          threshold,
        );
        send(200, renderComparison(result, format), format);
        return;
      }
      send(404, { error: 'Not found' });
    } catch (error) {
      if (!res.headersSent) {
        send(error instanceof InputError ? 400 : 500, {
          error: errorMessage(error),
        });
      } else {
        res.end();
      }
    }
  });
  server.requestTimeout = 30_000;
  server.listen(port, '127.0.0.1', () => {
    const address = server.address();
    if (address && typeof address !== 'string') {
      console.error('Listening on http://127.0.0.1:' + address.port);
    }
  });
}

async function output(content: string): Promise<void> {
  if (args.out !== undefined) {
    await writeFile(args.out, content, { flag: 'wx' });
    console.error('Saved ' + args.out);
  } else {
    process.stdout.write(content);
  }
}

async function main(): Promise<void> {
  if (args.help) {
    console.log(
      [
        'Usage: node crypto-open-interest-api.mts [snapshot|compare|monitor|serve] [options]',
        '  --assets BTC,ETH       Base assets (default BTC, maximum 10)',
        '  --exchanges LIST       Comma-separated exchanges (default all 10)',
        '  --format json|csv      Output format (default json)',
        '  --out FILE             Write to a new file',
        '  --before FILE          Earlier JSON report for comparison',
        '  --after FILE           Later JSON report for comparison',
        '  --threshold 5          Absolute open interest change percentage',
        '  --samples 3            Monitoring samples, 2 to 100',
        '  --interval 30          Seconds between monitoring samples, 10 to 3600',
        '  --port 4200            Local server port',
        '  --testnet              Use Hyperliquid Testnet only',
      ].join('\n'),
    );
    return;
  }
  requireInput(parsed.positionals.length <= 1, 'Use one command');
  const command = parsed.positionals[0] ?? 'snapshot';
  const allowed: Record<string, string[]> = {
    snapshot: ['assets', 'exchanges', 'format', 'out', 'testnet'],
    compare: ['before', 'after', 'threshold', 'format', 'out'],
    monitor: [
      'assets',
      'exchanges',
      'threshold',
      'samples',
      'interval',
      'out',
      'testnet',
    ],
    serve: ['port', 'testnet'],
  };
  requireInput(Object.hasOwn(allowed, command), 'Unknown command: ' + command);
  for (const key of Object.keys(args)) {
    requireInput(
      allowed[command]?.includes(key) ?? false,
      '--' + key + ' is not supported by ' + command,
    );
  }
  if (command === 'serve') {
    serve(integer(args.port ?? '4200', 'port', 0, 65535));
    return;
  }
  if (command === 'compare') {
    requireInput(
      args.before !== undefined && args.after !== undefined,
      'compare requires --before and --after',
    );
    const format = parseFormat(args.format ?? null);
    const threshold = parseThreshold(args.threshold ?? null);
    const [before, after] = await Promise.all([
      loadFile(args.before),
      loadFile(args.after),
    ]);
    const result = compare(before, after, threshold);
    await output(renderComparison(result, format));
    if (!result.changes.length) process.exitCode = 1;
    return;
  }
  const q = new URLSearchParams();
  for (const key of ['assets', 'exchanges', 'format', 'threshold'] as const) {
    const value = args[key];
    if (typeof value === 'string') q.set(key, value);
  }
  const s = settings(q);
  if (command === 'monitor') {
    const samples = integer(args.samples ?? '3', 'samples', 2, 100);
    const interval = integer(args.interval ?? '30', 'interval', 10, 3600);
    if (args.out !== undefined) {
      await writeFile(args.out, '', { flag: 'wx' });
    }
    let previous: Snapshot | undefined;
    for (let i = 0; i < samples; i++) {
      if (i > 0) await delay(interval * 1000);
      const current = await collect(s);
      const report = summarise(current);
      const line =
        JSON.stringify({
          sample: i + 1,
          report,
          comparison: previous ? compare(previous, current, s.threshold) : null,
        }) + '\n';
      if (args.out !== undefined) await appendFile(args.out, line);
      else process.stdout.write(line);
      if (!report.complete) process.exitCode = 1;
      previous = current;
    }
    return;
  }
  const report = summarise(await collect(s));
  await output(renderReport(report, s.format));
  if (!report.complete) {
    for (const error of report.snapshot.errors) {
      console.error(
        error.exchange +
          (error.asset ? ' ' + error.asset : '') +
          ': ' +
          error.error,
      );
    }
    process.exitCode = 1;
  }
}

main().catch((error: unknown) => {
  console.error(errorMessage(error));
  process.exitCode = 1;
});
