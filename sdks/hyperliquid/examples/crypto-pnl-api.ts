import { readFile, stat, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage } from 'node:http';

import { parseArgs } from 'node:util';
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
    file: { type: 'string' },
    user: { type: 'string' },
    exchanges: { type: 'string' },
    asset: { type: 'string' },
    side: { type: 'string' },
    entryPrice: { type: 'string' },
    quantity: { type: 'string' },
    leverage: { type: 'string' },
    closedQuantity: { type: 'string' },
    exitPrice: { type: 'string' },
    fundingPaid: { type: 'string' },
    tradingCosts: { type: 'string' },
    scenarios: { type: 'string' },
    format: { type: 'string' },
    out: { type: 'string' },
    port: { type: 'string' },
    demo: { type: 'boolean' },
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

interface PositionInput {
  id: string;
  exchange: Exchange;
  asset: string;
  side: 'long' | 'short';
  quantity: number;
  entryPrice: number;
  closedQuantity: number;
  exitPrice: number | null;
  leverage: number;
  fundingPaid: number;
  tradingCosts: number;
}

function record(value: unknown, name: string): Record<string, unknown> {
  requireInput(
    typeof value === 'object' && value !== null && !Array.isArray(value),
    name + ' must be an object',
  );
  return Object.fromEntries(Object.entries(value));
}

function decimal(value: unknown, name: string): number {
  const n =
    typeof value === 'number'
      ? value
      : typeof value === 'string' &&
          /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim())
        ? Number(value)
        : NaN;
  requireInput(Number.isFinite(n), name + ' must be a finite number');
  return n;
}

function parseExchange(value: unknown): Exchange {
  const e = typeof value === 'string' ? value.trim().toLowerCase() : '';
  requireInput(
    isExchange(e),
    'Unknown exchange. Use one of: ' + EXCHANGES.join(', '),
  );
  requireInput(available.includes(e), 'Testnet mode supports Hyperliquid only');
  return e;
}

function parseAsset(value: unknown): string {
  const asset = typeof value === 'string' ? value.trim().toUpperCase() : '';
  requireInput(
    /^[A-Z0-9]{1,20}$/.test(asset),
    'asset must be a base asset such as BTC or ETH',
  );
  return asset;
}

function parsePosition(value: unknown, index: number): PositionInput {
  const p = record(value, 'Position ' + (index + 1));
  const allowed = [
    'id',
    'exchange',
    'asset',
    'side',
    'quantity',
    'entryPrice',
    'closedQuantity',
    'exitPrice',
    'leverage',
    'fundingPaid',
    'tradingCosts',
  ];
  for (const key of Object.keys(p)) {
    requireInput(allowed.includes(key), 'Unknown position field: ' + key);
  }
  const id = p.id === undefined ? String(index + 1) : p.id;
  requireInput(
    typeof id === 'string' && /^[A-Za-z0-9_.:-]{1,80}$/.test(id),
    'id must contain 1 to 80 letters, digits, dots, colons, underscores or hyphens',
  );
  requireInput(
    p.side === 'long' || p.side === 'short',
    'side must be long or short',
  );
  const quantity = decimal(p.quantity, 'quantity');
  const entryPrice = decimal(p.entryPrice, 'entryPrice');
  const closedQuantity =
    p.closedQuantity === undefined || p.closedQuantity === ''
      ? 0
      : decimal(p.closedQuantity, 'closedQuantity');
  const leverage =
    p.leverage === undefined || p.leverage === ''
      ? 1
      : decimal(p.leverage, 'leverage');
  const fundingPaid =
    p.fundingPaid === undefined || p.fundingPaid === ''
      ? 0
      : decimal(p.fundingPaid, 'fundingPaid');
  const tradingCosts =
    p.tradingCosts === undefined || p.tradingCosts === ''
      ? 0
      : decimal(p.tradingCosts, 'tradingCosts');
  requireInput(quantity > 0, 'quantity must be greater than zero');
  requireInput(entryPrice > 0, 'entryPrice must be greater than zero');
  requireInput(
    closedQuantity >= 0 && closedQuantity <= quantity,
    'closedQuantity must be between zero and quantity',
  );
  requireInput(
    leverage >= 1 && leverage <= 200,
    'leverage must be from 1 to 200',
  );
  requireInput(tradingCosts >= 0, 'tradingCosts cannot be negative');
  let exitPrice: number | null = null;
  if (closedQuantity > 0) {
    exitPrice = decimal(p.exitPrice, 'exitPrice');
    requireInput(exitPrice > 0, 'exitPrice must be greater than zero');
  } else {
    requireInput(
      p.exitPrice === undefined || p.exitPrice === '' || p.exitPrice === null,
      'exitPrice requires a positive closedQuantity',
    );
  }
  return {
    id,
    exchange: parseExchange(p.exchange),
    asset: parseAsset(p.asset),
    side: p.side,
    quantity,
    entryPrice,
    closedQuantity,
    exitPrice,
    leverage,
    fundingPaid,
    tradingCosts,
  };
}

function parsePositions(value: unknown): PositionInput[] {
  requireInput(Array.isArray(value), 'Positions must be an array');
  requireInput(
    value.length >= 1 && value.length <= 100,
    'Provide between 1 and 100 positions',
  );
  const positions = value.map(parsePosition);
  requireInput(
    new Set(positions.map((p) => p.id)).size === positions.length,
    'Position ids must be unique',
  );
  for (const exchange of EXCHANGES) {
    const assets = new Set(
      positions.filter((p) => p.exchange === exchange).map((p) => p.asset),
    );
    requireInput(assets.size <= 10, 'Use at most 10 assets per exchange');
  }
  return positions;
}

function json(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new InputError('Invalid JSON');
  }
}

const COLUMNS = [
  'id',
  'exchange',
  'asset',
  'side',
  'quantity',
  'entryPrice',
  'closedQuantity',
  'exitPrice',
  'leverage',
  'fundingPaid',
  'tradingCosts',
];

// Input values are identifiers and numbers, so quoted CSV fields are unnecessary.
function parseInput(text: string, csv: boolean): PositionInput[] {
  if (!csv) return parsePositions(json(text));
  const lines = text
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter((l) => l.trim());
  const header = (lines[0] ?? '').split(',').map((s) => s.trim());
  requireInput(
    new Set(header).size === header.length &&
      header.every((h) => COLUMNS.includes(h)),
    'CSV header contains duplicate or unknown columns',
  );
  for (const required of [
    'exchange',
    'asset',
    'side',
    'quantity',
    'entryPrice',
  ]) {
    requireInput(
      header.includes(required),
      'CSV header is missing ' + required,
    );
  }
  return parsePositions(
    lines.slice(1).map((line, index) => {
      const cells = line.split(',').map((s) => s.trim());
      requireInput(
        cells.length === header.length,
        'Wrong number of CSV fields on row ' + (index + 2),
      );
      const row: Record<string, string> = {};
      header.forEach((h, i) => {
        const cell = cells[i] ?? '';
        if (cell !== '') row[h] = cell;
      });
      return row;
    }),
  );
}

function parseScenarios(value: string): number[] {
  const values = value.split(',').map((v) => decimal(v.trim(), 'scenario'));
  requireInput(
    values.length >= 1 && values.length <= 10,
    'Provide between 1 and 10 scenarios',
  );
  requireInput(
    values.every((v) => v >= -99 && v <= 1000),
    'Scenarios must be percentage changes from -99 to 1000',
  );
  return [...new Set(values)];
}

type MarketMap = Map<string, FuturesMarket>;
interface FailureReport {
  exchange: Exchange;
  asset?: string;
  error: string;
}

async function loadMarkets(
  requests: Map<Exchange, string[]>,
): Promise<{ markets: MarketMap; failures: FailureReport[] }> {
  const markets: MarketMap = new Map();
  const failures: FailureReport[] = [];
  await Promise.all(
    [...requests].map(async ([exchange, assets]) => {
      let received: FuturesMarket[] = [];
      try {
        received = await withTimeout(fetchFutures(exchange, assets), 30_000);
      } catch (error) {
        if (error instanceof PartialFailure) received = error.rows;
        failures.push({ exchange, error: errorMessage(error) });
      }
      for (const market of received) {
        markets.set(exchange + ':' + market.asset, market);
      }
      if (!failures.some((f) => f.exchange === exchange)) {
        for (const asset of assets) {
          if (!markets.has(exchange + ':' + asset)) {
            failures.push({
              exchange,
              asset,
              error: 'No active linear perpetual market was returned',
            });
          }
        }
      }
    }),
  );
  failures.sort(
    (a, b) => EXCHANGES.indexOf(a.exchange) - EXCHANGES.indexOf(b.exchange),
  );
  return { markets, failures };
}

function signed(
  side: PositionInput['side'],
  entry: number,
  price: number,
  quantity: number,
): number {
  return (side === 'long' ? 1 : -1) * (price - entry) * quantity;
}

function calculate(
  p: PositionInput,
  market: FuturesMarket | undefined,
  scenarios: number[],
) {
  const openQuantity = Math.max(0, p.quantity - p.closedQuantity);
  const fullyClosed = openQuantity === 0;
  const markPrice = market?.markPrice ?? null;
  const pricePnl =
    p.exitPrice === null
      ? 0
      : signed(p.side, p.entryPrice, p.exitPrice, p.closedQuantity);
  const adjustments = p.fundingPaid + p.tradingCosts;
  const realisedPnl = clean(pricePnl);
  const unrealisedPnl = fullyClosed
    ? 0
    : markPrice === null
      ? null
      : clean(signed(p.side, p.entryPrice, markPrice, openQuantity));
  const grossPnl =
    unrealisedPnl === null ? null : clean(realisedPnl + unrealisedPnl);
  const netPnl =
    grossPnl === null || !market ? null : clean(grossPnl - adjustments);
  const initialNotional = p.quantity * p.entryPrice;
  const initialMargin = initialNotional / p.leverage;
  const values = {
    id: p.id,
    exchange: p.exchange,
    asset: p.asset,
    side: p.side,
    symbol: market?.symbol ?? null,
    quote: market?.quote ?? null,
    quantity: p.quantity,
    openQuantity: clean(openQuantity),
    closedQuantity: p.closedQuantity,
    entryPrice: p.entryPrice,
    exitPrice: p.exitPrice,
    markPrice,
    leverage: p.leverage,
    initialNotional: clean(initialNotional),
    initialMargin: clean(initialMargin),
    realisedPnl,
    unrealisedPnl,
    fundingPaid: p.fundingPaid,
    tradingCosts: p.tradingCosts,
    grossPnl,
    netPnl,
    returnPercent:
      netPnl === null ? null : clean((netPnl / initialNotional) * 100),
    returnOnMarginPercent:
      netPnl === null ? null : clean((netPnl / initialMargin) * 100),
    scenarios: scenarios.map((changePercent) => ({
      changePercent,
      netPnl: fullyClosed
        ? clean(realisedPnl - adjustments)
        : markPrice === null
          ? null
          : clean(
              realisedPnl +
                signed(
                  p.side,
                  p.entryPrice,
                  markPrice * (1 + changePercent / 100),
                  openQuantity,
                ) -
                adjustments,
            ),
    })),
  };
  for (const v of [
    initialNotional,
    realisedPnl,
    unrealisedPnl,
    netPnl,
    ...values.scenarios.map((s) => s.netPnl),
  ]) {
    requireInput(
      v === null || Number.isFinite(v),
      'Position ' + p.id + ' produces a value outside the numeric range',
    );
  }
  return values;
}

type PositionResult = ReturnType<typeof calculate>;

function sum(values: number[]): number {
  return clean(values.reduce((a, b) => a + b, 0));
}

function totals(rows: PositionResult[]) {
  const priced = rows.filter((r) => r.netPnl !== null);
  return {
    quote: rows[0]?.quote ?? null,
    positions: rows.length,
    pricedPositions: priced.length,
    complete: priced.length === rows.length,
    initialMargin: sum(priced.map((r) => r.initialMargin)),
    realisedPnl: sum(priced.map((r) => r.realisedPnl)),
    unrealisedPnl: sum(priced.map((r) => r.unrealisedPnl ?? 0)),
    fundingPaid: sum(priced.map((r) => r.fundingPaid)),
    tradingCosts: sum(priced.map((r) => r.tradingCosts)),
    netPnl: sum(priced.map((r) => r.netPnl ?? 0)),
  };
}

function buildReport(
  positions: PositionInput[],
  loaded: Awaited<ReturnType<typeof loadMarkets>>,
  scenarios: number[],
) {
  const rows = positions.map((p) =>
    calculate(p, loaded.markets.get(p.exchange + ':' + p.asset), scenarios),
  );
  const quotes = [
    ...new Set(rows.flatMap((r) => (r.quote === null ? [] : [r.quote]))),
  ].sort();
  return {
    generatedAt: new Date().toISOString(),
    environment: testnet ? 'testnet' : 'mainnet',
    complete: rows.every((r) => r.netPnl !== null),
    positions: rows,
    byQuote: quotes.map((quote) =>
      totals(rows.filter((r) => r.quote === quote)),
    ),
    byExchange: EXCHANGES.flatMap((exchange) => {
      const selected = rows.filter((r) => r.exchange === exchange);
      return [
        ...new Set(
          selected.flatMap((r) => (r.quote === null ? [] : [r.quote])),
        ),
      ].map((quote) => ({
        exchange,
        ...totals(selected.filter((r) => r.quote === quote)),
      }));
    }),
    failures: loaded.failures,
  };
}

type Report = ReturnType<typeof buildReport>;

async function report(
  positions: PositionInput[],
  scenarios: number[],
): Promise<Report> {
  const requests = new Map<Exchange, string[]>();
  for (const p of positions) {
    const assets = requests.get(p.exchange) ?? [];
    if (!assets.includes(p.asset)) assets.push(p.asset);
    requests.set(p.exchange, assets);
  }
  return buildReport(positions, await loadMarkets(requests), scenarios);
}

function sample(
  markets: MarketMap,
  exchanges: Exchange[],
  asset: string,
  side: PositionInput['side'],
  notional: number,
  leverage: number,
): PositionInput[] {
  const positions = exchanges.flatMap((exchange) => {
    const market = markets.get(exchange + ':' + asset);
    if (!market) return [];
    return [
      {
        id: exchange + '-' + asset,
        exchange,
        asset,
        side,
        quantity: notional / market.markPrice,
        entryPrice: market.markPrice,
        closedQuantity: 0,
        exitPrice: null,
        leverage,
        fundingPaid: 0,
        tradingCosts: 0,
      } satisfies PositionInput,
    ];
  });
  return positions;
}

function csvCell(value: string | number | boolean | null): string {
  let text = value === null ? '' : String(value);
  if (typeof value === 'string' && /^[=+@\-\t\r]/.test(text)) text = "'" + text;
  return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}

function toCsv(r: Report): string {
  const rows = r.positions.map(({ scenarios, ...rest }) => {
    const extra: Record<string, string | number | boolean | null> = {};
    for (const s of scenarios) {
      extra['netPnlAt_' + s.changePercent + '_percent'] = s.netPnl;
    }
    const row: Record<string, string | number | boolean | null> = {
      ...rest,
      ...extra,
    };
    return row;
  });
  const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  return (
    [columns, ...rows.map((r) => columns.map((c) => r[c] ?? null))]
      .map((r) => r.map(csvCell).join(','))
      .join('\n') + '\n'
  );
}

function render(r: Report, format: string): string {
  requireInput(
    format === 'json' || format === 'csv',
    'format must be json or csv',
  );
  return format === 'csv' ? toCsv(r) : JSON.stringify(r, null, 2) + '\n';
}

function validateQuery(q: URLSearchParams, allowed: string[]): void {
  for (const key of q.keys()) {
    requireInput(allowed.includes(key), 'Unknown query parameter: ' + key);
    requireInput(
      q.getAll(key).length === 1,
      'Duplicate query parameter: ' + key,
    );
  }
}

function selectedExchanges(value: string | undefined | null): Exchange[] {
  if (value === undefined || value === null || value === '')
    return [...available];
  return [...new Set(value.split(',').map(parseExchange))];
}

async function sampleReport(q: URLSearchParams): Promise<Report> {
  validateQuery(q, [
    'exchanges',
    'asset',
    'side',
    'entryPrice',
    'quantity',
    'leverage',
    'closedQuantity',
    'exitPrice',
    'fundingPaid',
    'tradingCosts',
    'scenarios',
    'format',
  ]);
  const scenarios = parseScenarios(q.get('scenarios') ?? '-10,-5,0,5,10');
  const exchanges = selectedExchanges(q.get('exchanges'));
  const asset = parseAsset(q.get('asset') ?? 'BTC');
  const side = q.get('side') ?? 'long';
  requireInput(
    side === 'long' || side === 'short',
    'side must be long or short',
  );
  const base: Record<string, unknown> = {
    exchange: exchanges[0],
    asset,
    side,
    quantity: q.get('quantity') ?? '0.1',
    entryPrice: q.get('entryPrice') ?? '1',
  };
  for (const key of [
    'leverage',
    'closedQuantity',
    'exitPrice',
    'fundingPaid',
    'tradingCosts',
  ]) {
    const value = q.get(key);
    if (value !== null) base[key] = value;
  }
  // Validate all parameters before requesting market data.
  const template = parsePosition(base, 0);
  const loaded = await loadMarkets(
    new Map(exchanges.map((exchange) => [exchange, [asset]])),
  );
  let positions: PositionInput[];
  if (q.has('entryPrice')) {
    positions = exchanges.map((exchange) => ({
      ...template,
      id: exchange + '-' + asset,
      exchange,
    }));
  } else {
    requireInput(
      template.closedQuantity === 0,
      'closedQuantity requires entryPrice',
    );
    positions = sample(
      loaded.markets,
      exchanges,
      asset,
      side,
      1000,
      template.leverage,
    ).map((p) => ({
      ...p,
      quantity: q.has('quantity') ? template.quantity : p.quantity,
      fundingPaid: template.fundingPaid,
      tradingCosts: template.tradingCosts,
    }));
  }
  return buildReport(positions, loaded, scenarios);
}

async function hyperliquidAccount(user: string) {
  requireInput(
    /^0x[a-fA-F0-9]{40}$/.test(user),
    'user must be a public Hyperliquid account address',
  );
  const [summary, contexts] = await Promise.all([
    withTimeout(hyperliquid.getPerpAccountSummary({ user }), 30_000),
    withTimeout(hyperliquid.getPerpAssetContexts(), 30_000),
  ]);
  const [meta, assets] = contexts;
  const marks = new Map(
    meta.universe.map((a, i) => [a.name, assets[i]?.markPx] as const),
  );
  const positions = summary.assetPositions.flatMap(({ position }) => {
    const size = decimal(position.szi, 'Hyperliquid position size');
    if (size === 0) return [];
    const entryPrice = decimal(position.entryPx, 'Hyperliquid entry price');
    const markPrice = positive(marks.get(position.coin));
    const side: PositionInput['side'] = size > 0 ? 'long' : 'short';
    return [
      {
        asset: position.coin,
        side,
        quantity: Math.abs(size),
        entryPrice,
        markPrice,
        leverage: position.leverage,
        calculatedUnrealisedPnl:
          markPrice === null
            ? null
            : clean(signed(side, entryPrice, markPrice, Math.abs(size))),
        reportedUnrealisedPnl: decimal(
          position.unrealizedPnl,
          'Hyperliquid unrealised PnL',
        ),
        funding: position.cumFunding,
      },
    ];
  });
  return {
    generatedAt: new Date().toISOString(),
    environment: testnet ? 'testnet' : 'mainnet',
    exchange: 'hyperliquid',
    quote: 'USDC',
    user,
    accountValue: summary.marginSummary.accountValue,
    reportedUnrealisedPnl: sum(positions.map((p) => p.reportedUnrealisedPnl)),
    positions,
  };
}

async function body(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > 128 * 1024) throw new InputError('Request body is too large');
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function serve(port: number) {
  const server = createServer(async (req, res) => {
    const send = (status: number, data: string, type = 'application/json') => {
      res.writeHead(status, {
        'content-type': type + '; charset=utf-8',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      });
      res.end(data);
    };
    try {
      const host = req.headers.host ?? '';
      const address = server.address();
      const actualPort =
        address && typeof address === 'object' ? address.port : port;
      if (
        host !== '127.0.0.1:' + actualPort &&
        host !== 'localhost:' + actualPort
      ) {
        send(403, JSON.stringify({ error: 'Use the local server address' }));
        return;
      }
      const origin = req.headers.origin;
      if (origin !== undefined && origin !== 'http://' + host) {
        send(
          403,
          JSON.stringify({ error: 'Cross-origin requests are not allowed' }),
        );
        return;
      }
      const url = new URL(req.url ?? '/', 'http://' + host);
      const q = url.searchParams;
      let result: Report;
      if (req.method === 'GET' && url.pathname === '/health') {
        validateQuery(q, []);
        send(200, JSON.stringify({ ok: true }));
        return;
      } else if (req.method === 'GET' && url.pathname === '/pnl/example') {
        result = await sampleReport(q);
      } else if (req.method === 'GET' && url.pathname === '/pnl/hyperliquid') {
        validateQuery(q, ['user', 'format']);
        requireInput(
          (q.get('format') ?? 'json') === 'json',
          'Hyperliquid account reports support json only',
        );
        const account = await hyperliquidAccount(q.get('user') ?? '');
        send(200, JSON.stringify(account, null, 2));
        return;
      } else if (req.method === 'POST' && url.pathname === '/pnl') {
        validateQuery(q, ['format', 'scenarios']);
        const contentType = (req.headers['content-type'] ?? '')
          .split(';')[0]
          ?.trim()
          .toLowerCase();
        requireInput(
          contentType === 'application/json' || contentType === 'text/csv',
          'Send Content-Type application/json or text/csv',
        );
        const scenarios = parseScenarios(q.get('scenarios') ?? '-10,-5,0,5,10');
        renderFormat(q.get('format') ?? 'json');
        const positions = parseInput(
          await body(req),
          contentType === 'text/csv',
        );
        result = await report(positions, scenarios);
      } else {
        send(404, JSON.stringify({ error: 'Not found' }));
        return;
      }
      const format = renderFormat(q.get('format') ?? 'json');
      const priced = result.positions.some((p) => p.netPnl !== null);
      send(
        priced ? 200 : 502,
        render(result, format),
        format === 'csv' ? 'text/csv' : 'application/json',
      );
    } catch (error) {
      send(
        error instanceof InputError ? 400 : 502,
        JSON.stringify({ error: errorMessage(error) }),
      );
    }
  });
  server.listen(port, '127.0.0.1', () => {
    const address = server.address();
    const actual = address && typeof address === 'object' ? address.port : port;
    console.error('Crypto PnL API listening on http://127.0.0.1:' + actual);
  });
}

function renderFormat(value: string): 'json' | 'csv' {
  requireInput(
    value === 'json' || value === 'csv',
    'format must be json or csv',
  );
  return value;
}

async function main() {
  if (args.help) {
    console.log(
      [
        'Usage: node crypto-pnl-api.mts [options]',
        '  --demo                 Create example positions at current mark prices',
        '  --file <path>          Read positions from a .json or .csv file',
        '  --user <address>       Read a public Hyperliquid account',
        '  --exchanges <list>     Comma-separated exchanges for --demo',
        '  --asset <symbol>       Base asset for --demo (default BTC)',
        '  --side <long|short>    Side for --demo (default long)',
        '  --entryPrice <price>   Entry price for --demo',
        '  --quantity <amount>    Quantity in the underlying coin for --demo',
        '  --leverage <number>    Leverage for --demo (default 1)',
        '  --closedQuantity <n>   Closed quantity for --demo',
        '  --exitPrice <price>    Average exit price for --demo',
        '  --fundingPaid <amount> Net funding paid, negative if received',
        '  --tradingCosts <n>     Recorded trading costs in the quote currency',
        '  --scenarios <list>     Percentage changes from current mark prices',
        '  --format <json|csv>    Output format (default json)',
        '  --out <path>           Write the report to a file',
        '  --port <number>        Start the local HTTP API',
        '  --testnet              Use Hyperliquid Testnet',
      ].join('\n'),
    );
    return;
  }
  requireInput(
    parsed.positionals.length === 0,
    'Unexpected positional arguments',
  );
  const modes = [
    args.demo ? 1 : 0,
    args.file !== undefined ? 1 : 0,
    args.user !== undefined ? 1 : 0,
    args.port !== undefined ? 1 : 0,
  ].reduce((a, b) => a + b, 0);
  requireInput(
    modes <= 1,
    'Choose only one of --demo, --file, --user or --port',
  );
  const demoKeys = [
    'exchanges',
    'asset',
    'side',
    'entryPrice',
    'quantity',
    'leverage',
    'closedQuantity',
    'exitPrice',
    'fundingPaid',
    'tradingCosts',
  ] as const;
  const format = renderFormat(args.format ?? 'json');
  let output: string;
  let failed = false;
  if (args.port !== undefined) {
    requireInput(
      demoKeys.every((k) => args[k] === undefined) &&
        args.scenarios === undefined &&
        args.format === undefined &&
        args.out === undefined,
      'Set report options as query parameters when using --port',
    );
    serve(stringInteger(args.port, 'port', 0, 65535));
    return;
  }
  if (args.file !== undefined || args.user !== undefined) {
    requireInput(
      demoKeys.every((k) => args[k] === undefined),
      'Position options apply only to --demo',
    );
  }
  if (args.user !== undefined) {
    requireInput(
      format === 'json',
      'Hyperliquid account reports support json only',
    );
    requireInput(
      args.scenarios === undefined,
      '--scenarios does not apply to --user',
    );
    output =
      JSON.stringify(await hyperliquidAccount(args.user), null, 2) + '\n';
  } else {
    let result: Report;
    if (args.file !== undefined) {
      const lower = args.file.toLowerCase();
      requireInput(
        lower.endsWith('.json') || lower.endsWith('.csv'),
        '--file must be a .json or .csv file',
      );
      const info = await stat(args.file);
      requireInput(
        info.isFile() && info.size <= 128 * 1024,
        'Input file must be at most 128 KiB',
      );
      const scenarios = parseScenarios(args.scenarios ?? '-10,-5,0,5,10');
      const positions = parseInput(
        await readFile(args.file, 'utf8'),
        lower.endsWith('.csv'),
      );
      result = await report(positions, scenarios);
    } else {
      const q = new URLSearchParams();
      for (const key of demoKeys) {
        const value = args[key];
        if (value !== undefined) q.set(key, value);
      }
      if (args.scenarios !== undefined) q.set('scenarios', args.scenarios);
      result = await sampleReport(q);
    }
    output = render(result, format);
    failed = !result.positions.some((p) => p.netPnl !== null);
    if (format === 'csv' && result.failures.length) {
      console.error(JSON.stringify(result.failures));
    }
    if (!result.complete && !failed) {
      console.error(
        'Some positions could not be priced; check the report failures.',
      );
      process.exitCode = 2;
    }
  }
  if (args.out !== undefined) {
    await writeFile(args.out, output);
  } else {
    process.stdout.write(output);
  }
  if (failed) process.exitCode = 1;
}

function stringInteger(
  value: string,
  name: string,
  min: number,
  max: number,
): number {
  const n = positiveInputOrZero(value, name);
  requireInput(
    Number.isInteger(n) && n >= min && n <= max,
    name + ' must be an integer from ' + min + ' to ' + max,
  );
  return n;
}

function positiveInputOrZero(value: string, name: string): number {
  return decimal(value, name);
}

main().catch((error: unknown) => {
  console.error(errorMessage(error));
  process.exitCode = 1;
});
