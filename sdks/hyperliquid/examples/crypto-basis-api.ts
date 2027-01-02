import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  RestClient as HyperliquidClient,
  type Candle as HyperliquidCandle,
  type FundingHistory,
  type PerpMetaAndAssetContexts,
} from '@siebly/hyperliquid-api';
import {
  MainClient as BinanceClient,
  USDMClient as BinanceFuturesClient,
  type FuturesSymbolExchangeInfo,
  type MarkPrice as BinanceMarkPrice,
} from 'binance';
import {
  RestClientV5 as BybitClient,
  type GetTickersParamsV5,
  type LinearInverseInstrumentInfoV5,
  type TickerLinearInverseV5,
} from 'bybit-api';
import {
  RestClient as OkxClient,
  type Instrument as OkxInstrument,
} from 'okx-api';
import {
  RestClientV2 as BitgetClient,
  RestClientV3 as BitgetFuturesClient,
  type InstrumentV3 as BitgetInstrument,
  type TickerV3 as BitgetTicker,
} from 'bitget-api';
import {
  SpotClient as KucoinClient,
  FuturesClient as KucoinFuturesClient,
  type FuturesSymbolInfo as KucoinContract,
} from 'kucoin-api';
import {
  RestClient as GateClient,
  type FuturesContract as GateContract,
} from 'gateio-api';
import {
  CBAdvancedTradeClient as CoinbaseClient,
  type GetAdvTradePublicProductsRequest,
  CBAdvancedTradeGlobalClient as CoinbaseFuturesClient,
  type AdvTradeGlobalInstrument as CoinbaseInstrument,
  type AdvTradeGlobalTickerNotification as CoinbaseTicker,
} from 'coinbase-api';
import {
  SpotClient as KrakenClient,
  type SpotAssetPair,
  DerivativesClient as KrakenFuturesClient,
  type FuturesInstrument as KrakenInstrument,
  type FuturesTicker as KrakenTicker,
} from '@siebly/kraken-api';
import {
  SpotClient as HtxClient,
  FuturesClient as HtxFuturesClient,
  type FuturesContractInfo as HtxContract,
} from '@siebly/htx-api';

const spotAdapters = (() => {
  let hyperliquidTestnet = false;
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

  interface RawTicker {
    pair?: string;
    source?: 'midpoint' | 'mark' | 'last';
    symbol: string;
    price: Numeric;
    bid?: Numeric;
    ask?: Numeric;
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

  // Most exchanges return all requested tickers in one request.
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
        const markets = await hyperliquidSpots(assets);
        for (const [asset, market] of markets) {
          result.set(asset, {
            symbol: market.symbol,
            pair: market.pair,
            price: market.price,
            source: market.source,
          });
        }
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
            bid: extraNumber(t, 'bidPrice'),
            ask: extraNumber(t, 'askPrice'),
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
            bid: extraNumber(t, 'bid1Price'),
            ask: extraNumber(t, 'ask1Price'),
          });
        }
        break;
      }
      case 'okx': {
        const tickers = await new OkxClient().getTickers({ instType: 'SPOT' });
        for (const t of tickers) {
          add(t.instId, {
            price: t.last,
            bid: extraNumber(t, 'bidPx'),
            ask: extraNumber(t, 'askPx'),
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
            bid: extraNumber(t, 'bidPr'),
            ask: extraNumber(t, 'askPr'),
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
            bid: extraNumber(t, 'buy'),
            ask: extraNumber(t, 'sell'),
          });
        }
        break;
      }
      case 'gateio': {
        const tickers = await new GateClient().getSpotTicker();
        for (const t of tickers) {
          add(t.currency_pair, {
            price: t.last,
            bid: extraNumber(t, 'highest_bid'),
            ask: extraNumber(t, 'lowest_ask'),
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
          result.set(asset, {
            symbol: key,
            bid: t.b[0],
            ask: t.a[0],
            price: t.c[0],
          });
        }
        break;
      }
      case 'htx': {
        const res = await new HtxClient().getTickers();
        check(res.status === 'ok', res.status);
        for (const t of res.data) {
          add(t.symbol, {
            price: t.close,
            bid: extraNumber(t, 'bid'),
            ask: extraNumber(t, 'ask'),
          });
        }
        break;
      }
    }
    return result;
  }

  const UNIT_ASSETS: Record<string, { name: string; fullName: string }> = {
    BTC: { name: 'UBTC', fullName: 'Unit Bitcoin' },
    ETH: { name: 'UETH', fullName: 'Unit Ethereum' },
    SOL: { name: 'USOL', fullName: 'Unit Solana' },
  };
  interface HyperliquidSpot {
    symbol: string;
    pair: string;
    price: string;
    source: 'midpoint' | 'mark';
  }
  function setSpotTestnet(value: boolean): void {
    hyperliquidTestnet = value;
  }
  async function hyperliquidSpots(
    assets: string[],
  ): Promise<Map<string, HyperliquidSpot>> {
    const [meta, contexts] = await new HyperliquidClient({
      testnet: hyperliquidTestnet,
    }).getSpotAssetContexts();
    const tokens = new Map(meta.tokens.map((token) => [token.index, token]));
    const byCoin = new Map(contexts.map((context) => [context.coin, context]));
    const pairs = meta.universe.flatMap((pair) => {
      const base = tokens.get(pair.tokens[0]);
      const quote = tokens.get(pair.tokens[1]);
      const context = byCoin.get(pair.name);
      if (!base || !quote || quote.name !== 'USDC' || !context) return [];
      return [{ pair, base, context }];
    });
    const found = new Map<string, HyperliquidSpot>();
    for (const asset of assets) {
      const unit = hyperliquidTestnet ? undefined : UNIT_ASSETS[asset];
      let matches = pairs.filter(({ base }) =>
        unit
          ? base.name === unit.name && base.fullName === unit.fullName
          : base.name === asset,
      );
      if (!matches.length && unit)
        matches = pairs.filter(({ base }) => base.name === asset);
      if (matches.length > 1)
        throw new Error('Ambiguous Hyperliquid Spot market for ' + asset);
      const match = matches[0];
      if (!match) continue;
      const mid = Number(match.context.midPx);
      const hasMid =
        match.context.midPx !== null && Number.isFinite(mid) && mid > 0;
      const price = hasMid ? mid : Number(match.context.markPx);
      if (!Number.isFinite(price) || price <= 0) continue;
      found.set(asset, {
        symbol: match.pair.name,
        pair: match.base.name + '/USDC',
        price: String(price),
        source: hasMid ? 'midpoint' : 'mark',
      });
    }
    return found;
  }
  async function fetchSpot(exchange: string, assets: string[]) {
    if (!(EXCHANGES as readonly string[]).includes(exchange))
      throw new Error('Unknown exchange: ' + exchange);
    const raw = await requestTickers(exchange as Exchange, assets);
    return assets.flatMap((asset) => {
      const t = raw.get(asset);
      const price = num(t?.price);
      if (!t || price === null || price <= 0) return [];
      const bid = num(t.bid);
      const ask = num(t.ask);
      const hasBook = bid !== null && ask !== null && bid > 0 && ask >= bid;
      const quote =
        exchange === 'hyperliquid'
          ? 'USDC'
          : exchange === 'coinbase' || exchange === 'kraken'
            ? 'USD'
            : 'USDT';
      return [
        {
          asset,
          symbol: t.symbol,
          pair: t.pair ?? t.symbol,
          quote,
          price:
            hasBook && bid !== null && ask !== null ? (bid + ask) / 2 : price,
          priceSource: hasBook
            ? ('midpoint' as const)
            : (t.source ?? ('last' as const)),
        },
      ];
    });
  }
  return { load: fetchSpot, setTestnet: setSpotTestnet, hyperliquidSpots };
})();

const futuresAdapters = (() => {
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
    markPrice: Numeric;
    indexPrice: Numeric;
    lastPrice: Numeric;
  }
  interface FuturesMarket {
    asset: string;
    symbol: string;
    quote: string;
    markPrice: number;
    indexPrice: number | null;
    lastPrice: number | null;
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
    return typeof value === 'string' || typeof value === 'number'
      ? value
      : null;
  }

  function keyed(rows: unknown[], assetSymbols: Map<string, string>) {
    const result = new Map<string, unknown>();
    for (const row of rows) {
      const id = field(row, 'instId');
      if (typeof id === 'string' && assetSymbols.has(id)) result.set(id, row);
    }
    return result;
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

  let hyperliquid = new HyperliquidClient();
  function setTestnet(value: boolean) {
    hyperliquid = new HyperliquidClient({ testnet: value });
  }
  const binance = new BinanceFuturesClient();
  const bybit = new BybitClient();
  const okx = new OkxClient();
  const bitget = new BitgetFuturesClient();
  const kucoin = new KucoinFuturesClient();
  const gate = new GateClient();
  const coinbase = new CoinbaseFuturesClient();
  const kraken = new KrakenFuturesClient();
  const htx = new HtxFuturesClient();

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
    const markPrice = positive(raw.markPrice);
    if (markPrice === null)
      throw new Error(
        'Missing mark price on ' + exchange + ' for ' + raw.symbol,
      );
    return {
      asset,
      symbol: raw.symbol,
      quote: raw.quote,
      markPrice,
      indexPrice: positive(raw.indexPrice),
      lastPrice: positive(raw.lastPrice),
    };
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
          add({
            symbol: asset.name,
            quote: 'USDC',
            lastPrice: null,
            markPrice: context.markPx,
            indexPrice: context.oraclePx,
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
          add({
            symbol,
            quote: contract.quoteAsset,
            lastPrice: priceBySymbol.get(symbol),
            markPrice: mark.markPrice,
            indexPrice: mark.indexPrice,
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
            add({
              symbol: instrument.symbol,
              quote: instrument.quoteCoin,
              lastPrice: ticker.lastPrice,
              markPrice: ticker.markPrice,
              indexPrice: ticker.indexPrice,
            });
          }
        });
        break;
      }
      case 'okx': {
        const [instruments, tickers, marks, indexes]: [
          OkxInstrument[],
          Awaited<ReturnType<OkxClient['getTickers']>>,
          unknown[],
          Awaited<ReturnType<OkxClient['getIndexTickers']>>,
        ] = await Promise.all([
          okx.getInstruments({ instType: 'SWAP' }),
          okx.getTickers({ instType: 'SWAP' }),
          okx.getMarkPrice({ instType: 'SWAP' }),
          okx.getIndexTickers({ quoteCcy: 'USDT' }),
        ]);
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
          add({
            symbol: instrument.instId,
            quote: instrument.settleCcy,
            lastPrice: lastById.get(instrument.instId),
            markPrice: field(markById.get(instrument.instId), 'markPx'),
            indexPrice: indexById.get(instrument.instFamily),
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
          add({
            symbol: instrument.symbol,
            quote: instrument.quoteCoin,
            lastPrice: ticker.lastPrice,
            markPrice: ticker.markPrice,
            indexPrice: ticker.indexPrice,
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
            lastPrice: contract.lastTradePrice,
            markPrice: contract.markPrice,
            indexPrice: contract.indexPrice,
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
            lastPrice: contract.last_price,
            markPrice: contract.mark_price,
            indexPrice: contract.index_price,
          });
        }
        break;
      }
      case 'coinbase': {
        const instruments: CoinbaseInstrument[] = await coinbase.getInstruments(
          {
            currency: 'any',
            kind: 'future',
          },
        );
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
            lastPrice: ticker.last_price,
            markPrice: ticker.mark_price,
            indexPrice: ticker.index_price,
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
          add({
            symbol,
            quote: instrument.quote ?? 'USD',
            lastPrice: ticker.last,
            markPrice: ticker.markPrice,
            indexPrice: ticker.indexPrice,
          });
        }
        break;
      }
      case 'htx': {
        const [info, indexes, tickers] = await Promise.all([
          htx.getLinearSwapContractInfo({ business_type: 'swap' }),
          htx.getLinearSwapIndexPrice(),
          htx.getLinearSwapTickers({ business_type: 'swap' }),
        ]);
        check(info.status === 'ok', info);
        check(indexes.status === 'ok', indexes);
        check(tickers.status === 'ok', tickers);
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
            lastPrice: lastByCode.get(symbol),
            markPrice: latest?.close,
            indexPrice: indexByCode.get(symbol),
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
  async function fetchPerpetuals(exchange: string, assets: string[]) {
    if (!(EXCHANGES as readonly string[]).includes(exchange))
      throw new Error('Unknown exchange: ' + exchange);
    try {
      return {
        data: await fetchFutures(exchange as Exchange, assets),
        errors: [] as string[],
      };
    } catch (e) {
      if (e instanceof PartialFailure)
        return { data: e.rows, errors: [e.message] };
      throw e;
    }
  }
  return { load: fetchPerpetuals, setTestnet };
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
type Network = 'mainnet' | 'testnet';
const SORTS = ['order', 'highest', 'lowest', 'absolute'] as const;
type Sort = (typeof SORTS)[number];

interface SpotPrice {
  asset: string;
  symbol: string;
  pair: string;
  quote: string;
  price: number;
  priceSource: 'midpoint' | 'mark' | 'last';
}
interface PerpetualPrice {
  asset: string;
  symbol: string;
  quote: string;
  markPrice: number;
  indexPrice: number | null;
  lastPrice: number | null;
}
interface BasisRow {
  asset: string;
  exchange: Exchange;
  spotExchange: Exchange;
  spotSymbol: string;
  spotMarket: string;
  spotQuote: string;
  spotPrice: number;
  spotPriceSource: SpotPrice['priceSource'];
  perpetualSymbol: string;
  perpetualQuote: string;
  perpetualPrice: number;
  basis: number;
  basisBps: number;
  state: 'premium' | 'discount' | 'equal';
  indexPrice: number | null;
  perpetualIndexBps: number | null;
  quoteMismatch: boolean;
  timeDifferenceMs: number;
  timely: boolean;
}
interface Timed<T> {
  data: T;
  finishedAt: number;
}
interface Snapshot {
  version: 1;
  network: Network;
  retrievedAt: string;
  assets: string[];
  exchanges: Exchange[];
  spotExchange: 'same' | Exchange;
  partial: boolean;
  rows: BasisRow[];
  errors: Array<{
    exchange: Exchange;
    market: 'spot' | 'perpetual';
    error: string;
  }>;
  missing: Array<{
    exchange: Exchange;
    asset: string;
    market: 'spot' | 'perpetual';
  }>;
}
interface Options {
  assets: string[];
  exchanges: Exchange[];
  spotExchange: 'same' | Exchange;
  maxDifferenceMs: number;
  testnet: boolean;
}
interface Filters {
  sort: Sort;
  state: 'all' | BasisRow['state'];
  minAbsBps: number;
  sameQuote: boolean;
  timelyOnly: boolean;
}
interface Loaders {
  spot(exchange: Exchange, assets: string[]): Promise<SpotPrice[]>;
  perpetual(
    exchange: Exchange,
    assets: string[],
  ): Promise<{ data: PerpetualPrice[]; errors: string[] }>;
}
const liveLoaders: Loaders = {
  spot: (exchange, assets) => spotAdapters.load(exchange, assets),
  perpetual: (exchange, assets) => futuresAdapters.load(exchange, assets),
};

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
function isExchange(value: string): value is Exchange {
  return (EXCHANGES as readonly string[]).includes(value);
}
function list(value: string, label: string): string[] {
  const values = value.split(',').map((v) => v.trim());
  if (!values.length || values.some((v) => !v))
    throw new Error(label + ' must be a comma-separated list');
  return [...new Set(values)];
}
function assetList(value: string): string[] {
  const assets = list(value.toUpperCase(), 'Assets');
  if (assets.length > 10 || assets.some((a) => !/^[A-Z0-9]{1,20}$/.test(a))) {
    throw new Error(
      'Use between 1 and 10 asset names containing letters or numbers',
    );
  }
  return assets;
}
function numberOption(
  value: string,
  label: string,
  min: number,
  max: number,
  whole = true,
): number {
  const n = value.trim() === '' ? NaN : Number(value);
  if (
    !Number.isFinite(n) ||
    n < min ||
    n > max ||
    (whole && !Number.isInteger(n))
  ) {
    throw new Error(
      label +
        ' must be ' +
        (whole ? 'an integer' : 'a number') +
        ' from ' +
        min +
        ' to ' +
        max,
    );
  }
  return n;
}
function rounded(value: number): number {
  return Number(value.toPrecision(12));
}
function differenceBps(price: number, reference: number): number {
  if (
    !Number.isFinite(price) ||
    !Number.isFinite(reference) ||
    price <= 0 ||
    reference <= 0
  ) {
    throw new Error('Basis requires positive, finite prices');
  }
  return rounded(((price - reference) / reference) * 10000);
}
function stateOf(bps: number): BasisRow['state'] {
  return bps > 0 ? 'premium' : bps < 0 ? 'discount' : 'equal';
}
function configure(testnet: boolean): void {
  spotAdapters.setTestnet(testnet);
  futuresAdapters.setTestnet(testnet);
}

interface Input {
  assets?: string;
  exchanges?: string;
  spotExchange?: string;
  maxDifference?: string;
  testnet?: boolean;
  sort?: string;
  state?: string;
  minAbsBps?: string;
  sameQuote?: boolean;
  timelyOnly?: boolean;
}
function parseOptions(input: Input): { options: Options; filters: Filters } {
  const testnet = input.testnet ?? false;
  const exchanges = list(
    input.exchanges ?? (testnet ? 'hyperliquid' : EXCHANGES.join(',')),
    'Exchanges',
  );
  if (!exchanges.every(isExchange))
    throw new Error(
      'Unknown exchange. Available exchanges: ' + EXCHANGES.join(', '),
    );
  const spotExchange = input.spotExchange ?? 'same';
  if (spotExchange !== 'same' && !isExchange(spotExchange))
    throw new Error('Unknown Spot exchange: ' + spotExchange);
  if (
    testnet &&
    (exchanges.some((e) => e !== 'hyperliquid') ||
      (spotExchange !== 'same' && spotExchange !== 'hyperliquid'))
  ) {
    throw new Error(
      'Testnet mode supports only Hyperliquid Spot and Hyperliquid perpetuals',
    );
  }
  const sort = input.sort ?? 'order';
  if (!(SORTS as readonly string[]).includes(sort))
    throw new Error('Unknown sort order: ' + sort);
  const state = input.state ?? 'all';
  if (
    state !== 'all' &&
    state !== 'premium' &&
    state !== 'discount' &&
    state !== 'equal'
  ) {
    throw new Error('State must be all, premium, discount or equal');
  }
  return {
    options: {
      assets: assetList(input.assets ?? 'BTC,ETH,SOL'),
      exchanges,
      spotExchange,
      maxDifferenceMs: numberOption(
        input.maxDifference ?? '5000',
        'Maximum time difference',
        0,
        120000,
      ),
      testnet,
    },
    filters: {
      sort: sort as Sort,
      state,
      minAbsBps: numberOption(
        input.minAbsBps ?? '0',
        'Minimum absolute basis',
        0,
        1000000,
        false,
      ),
      sameQuote: input.sameQuote ?? false,
      timelyOnly: input.timelyOnly ?? false,
    },
  };
}

async function deadline<T>(promise: Promise<T>, ms = 20000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('Request timed out after ' + ms + ' ms')),
          ms,
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function calculateBasis(
  exchange: Exchange,
  spotExchange: Exchange,
  spot: SpotPrice,
  perpetual: PerpetualPrice,
  timeDifferenceMs: number,
  maxDifferenceMs: number,
): BasisRow {
  if (spot.asset !== perpetual.asset)
    throw new Error('Cannot compare different assets');
  const basisBps = differenceBps(perpetual.markPrice, spot.price);
  return {
    asset: spot.asset,
    exchange,
    spotExchange,
    spotSymbol: spot.symbol,
    spotMarket: spot.pair,
    spotQuote: spot.quote,
    spotPrice: spot.price,
    spotPriceSource: spot.priceSource,
    perpetualSymbol: perpetual.symbol,
    perpetualQuote: perpetual.quote,
    perpetualPrice: perpetual.markPrice,
    basis: rounded(perpetual.markPrice - spot.price),
    basisBps,
    state: stateOf(basisBps),
    indexPrice: perpetual.indexPrice,
    perpetualIndexBps:
      perpetual.indexPrice === null
        ? null
        : differenceBps(perpetual.markPrice, perpetual.indexPrice),
    quoteMismatch: spot.quote !== perpetual.quote,
    timeDifferenceMs,
    timely: timeDifferenceMs <= maxDifferenceMs,
  };
}

async function fetchBasis(
  options: Options,
  loaders: Loaders = liveLoaders,
  timeoutMs = 20000,
): Promise<Snapshot> {
  const snapshot: Snapshot = {
    version: 1,
    network: options.testnet ? 'testnet' : 'mainnet',
    retrievedAt: '',
    assets: [...options.assets],
    exchanges: [...options.exchanges],
    spotExchange: options.spotExchange,
    partial: false,
    rows: [],
    errors: [],
    missing: [],
  };
  async function timed<T>(
    exchange: Exchange,
    market: 'spot' | 'perpetual',
    load: () => Promise<T>,
  ): Promise<Timed<T> | undefined> {
    try {
      const data = await deadline(load(), timeoutMs);
      return { data, finishedAt: Date.now() };
    } catch (error) {
      snapshot.errors.push({ exchange, market, error: message(error) });
      return undefined;
    }
  }
  const spotExchanges =
    options.spotExchange === 'same'
      ? options.exchanges
      : [options.spotExchange];
  const [spots, perpetuals] = await Promise.all([
    Promise.all(
      spotExchanges.map(
        async (exchange) =>
          [
            exchange,
            await timed(exchange, 'spot', () =>
              loaders.spot(exchange, options.assets),
            ),
          ] as const,
      ),
    ),
    Promise.all(
      options.exchanges.map(async (exchange) => {
        const result = await timed(exchange, 'perpetual', () =>
          loaders.perpetual(exchange, options.assets),
        );
        for (const error of result?.data.errors ?? [])
          snapshot.errors.push({ exchange, market: 'perpetual', error });
        return [exchange, result] as const;
      }),
    ),
  ]);
  const spotMap = new Map(spots);
  const perpMap = new Map(perpetuals);
  for (const asset of options.assets) {
    for (const exchange of options.exchanges) {
      const spotExchange =
        options.spotExchange === 'same' ? exchange : options.spotExchange;
      const spotResult = spotMap.get(spotExchange);
      const perpResult = perpMap.get(exchange);
      const spot = spotResult?.data.find((p) => p.asset === asset);
      const perpetual = perpResult?.data.data.find((p) => p.asset === asset);
      if (
        !spot &&
        !snapshot.missing.some(
          (m) =>
            m.exchange === spotExchange &&
            m.asset === asset &&
            m.market === 'spot',
        )
      ) {
        snapshot.missing.push({
          exchange: spotExchange,
          asset,
          market: 'spot',
        });
      }
      if (!perpetual)
        snapshot.missing.push({ exchange, asset, market: 'perpetual' });
      if (spot && perpetual && spotResult && perpResult) {
        snapshot.rows.push(
          calculateBasis(
            exchange,
            spotExchange,
            spot,
            perpetual,
            Math.abs(spotResult.finishedAt - perpResult.finishedAt),
            options.maxDifferenceMs,
          ),
        );
      }
    }
  }
  snapshot.retrievedAt = new Date().toISOString();
  snapshot.partial = snapshot.errors.length > 0 || snapshot.missing.length > 0;
  return snapshot;
}

function filterRows(rows: BasisRow[], filters: Filters): BasisRow[] {
  const result = rows.filter(
    (r) =>
      (filters.state === 'all' || r.state === filters.state) &&
      Math.abs(r.basisBps) >= filters.minAbsBps &&
      (!filters.sameQuote || !r.quoteMismatch) &&
      (!filters.timelyOnly || r.timely),
  );
  if (filters.sort === 'highest')
    result.sort((a, b) => b.basisBps - a.basisBps);
  if (filters.sort === 'lowest') result.sort((a, b) => a.basisBps - b.basisBps);
  if (filters.sort === 'absolute')
    result.sort((a, b) => Math.abs(b.basisBps) - Math.abs(a.basisBps));
  return result;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const high = sorted[mid];
  if (high === undefined)
    throw new Error('Cannot calculate the median of an empty list');
  return sorted.length % 2 === 1
    ? high
    : ((sorted[mid - 1] ?? high) + high) / 2;
}
function statistics(values: number[]) {
  if (!values.length)
    return {
      count: 0,
      min: null,
      max: null,
      mean: null,
      median: null,
      standardDeviation: null,
    };
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  return {
    count: values.length,
    min: rounded(Math.min(...values)),
    max: rounded(Math.max(...values)),
    mean: rounded(mean),
    median: rounded(median(values)),
    standardDeviation: rounded(
      Math.sqrt(
        values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / values.length,
      ),
    ),
  };
}
function summarise(rows: BasisRow[]) {
  const groups = new Map<string, BasisRow[]>();
  for (const row of rows) {
    if (!row.timely) continue;
    const key = [row.asset, row.spotQuote, row.perpetualQuote].join('|');
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  return [...groups.values()].flatMap((group) => {
    const first = group[0];
    return first
      ? [
          {
            asset: first.asset,
            spotQuote: first.spotQuote,
            perpetualQuote: first.perpetualQuote,
            basisBps: statistics(group.map((r) => r.basisBps)),
          },
        ]
      : [];
  });
}

const INTERVALS = {
  '15m': 900000,
  '1h': 3600000,
  '4h': 14400000,
  '1d': 86400000,
} as const;
type HistoryInterval = keyof typeof INTERVALS;
function isInterval(value: string): value is HistoryInterval {
  return Object.prototype.hasOwnProperty.call(INTERVALS, value);
}
function historicalBasis(
  spot: HyperliquidCandle[],
  perpetual: HyperliquidCandle[],
  funding: FundingHistory[],
  now: number,
) {
  const spots = new Map(spot.map((c) => [c.t, c]));
  const unique = new Map(perpetual.map((c) => [c.t, c]));
  const fundingByTime = new Map(funding.map((f) => [f.time, f]));
  const fundingEntries = [...fundingByTime.values()].sort(
    (a, b) => a.time - b.time,
  );
  const rows = [...unique.values()]
    .sort((a, b) => a.t - b.t)
    .flatMap((p) => {
      const s = spots.get(p.t);
      if (!s || p.T >= now || s.T >= now) return [];
      const spotClose = Number(s.c);
      const perpetualClose = Number(p.c);
      if (
        !(spotClose > 0 && perpetualClose > 0) ||
        !Number.isFinite(spotClose) ||
        !Number.isFinite(perpetualClose)
      )
        return [];
      // Assign funding paid at a candle boundary to the candle that ended there.
      const payments = fundingEntries.filter(
        (f) => f.time > p.t && f.time <= p.T + 1,
      );
      const rates = payments.map((f) => Number(f.fundingRate));
      const basisBps = differenceBps(perpetualClose, spotClose);
      return [
        {
          openTime: new Date(p.t).toISOString(),
          closeTime: new Date(p.T).toISOString(),
          spotClose,
          perpetualClose,
          basis: rounded(perpetualClose - spotClose),
          basisBps,
          state: stateOf(basisBps),
          fundingPayments: payments.length,
          fundingBps:
            payments.length && rates.every(Number.isFinite)
              ? rounded(rates.reduce((sum, rate) => sum + rate, 0) * 10000)
              : null,
        },
      ];
    });
  let signChanges = 0;
  let previous = 0;
  for (const row of rows) {
    const sign = Math.sign(row.basisBps);
    if (sign !== 0 && previous !== 0 && sign !== previous) signChanges++;
    if (sign !== 0) previous = sign;
  }
  return {
    rows,
    summary: {
      basisBps: statistics(rows.map((r) => r.basisBps)),
      signChanges,
      unmatchedPerpetualCandles:
        [...unique.values()].filter((p) => p.T < now).length - rows.length,
    },
  };
}
async function fetchHistory(
  asset: string,
  interval: HistoryInterval,
  hours: number,
  testnet: boolean,
) {
  const client = new HyperliquidClient({ testnet });
  const spot = (await deadline(spotAdapters.hyperliquidSpots([asset]))).get(
    asset,
  );
  if (!spot) throw new Error('No Hyperliquid Spot market for ' + asset);
  const now = Date.now();
  const startTime = now - hours * 3600000;
  const [spotCandles, perpetualCandles, funding] = await deadline(
    Promise.all([
      client.getCandles({
        coin: spot.symbol,
        interval,
        startTime,
        endTime: now,
      }),
      client.getCandles({ coin: asset, interval, startTime, endTime: now }),
      client.getFundingHistory({
        coin: asset,
        startTime:
          Math.floor(startTime / INTERVALS[interval]) * INTERVALS[interval],
        endTime: now,
      }),
    ]),
  );
  return {
    network: testnet ? ('testnet' as const) : ('mainnet' as const),
    asset,
    spotMarket: spot.pair,
    interval,
    ...historicalBasis(spotCandles, perpetualCandles, funding, now),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}
function validateRow(value: unknown): value is BasisRow {
  if (!isRecord(value)) return false;
  const strings = [
    'asset',
    'spotSymbol',
    'spotMarket',
    'spotQuote',
    'perpetualSymbol',
    'perpetualQuote',
  ];
  const numbers = ['basis', 'basisBps', 'timeDifferenceMs'];
  return (
    strings.every((k) => typeof value[k] === 'string') &&
    numbers.every((k) => finite(value[k])) &&
    typeof value.exchange === 'string' &&
    isExchange(value.exchange) &&
    typeof value.spotExchange === 'string' &&
    isExchange(value.spotExchange) &&
    finite(value.spotPrice) &&
    value.spotPrice > 0 &&
    finite(value.perpetualPrice) &&
    value.perpetualPrice > 0 &&
    ['midpoint', 'mark', 'last'].includes(String(value.spotPriceSource)) &&
    ['premium', 'discount', 'equal'].includes(String(value.state)) &&
    (value.indexPrice === null ||
      (finite(value.indexPrice) && value.indexPrice > 0)) &&
    (value.perpetualIndexBps === null || finite(value.perpetualIndexBps)) &&
    typeof value.quoteMismatch === 'boolean' &&
    typeof value.timely === 'boolean'
  );
}
function parseSnapshot(value: unknown): Snapshot {
  if (
    !isRecord(value) ||
    value.version !== 1 ||
    (value.network !== 'mainnet' && value.network !== 'testnet') ||
    typeof value.retrievedAt !== 'string' ||
    !Number.isFinite(Date.parse(value.retrievedAt)) ||
    !Array.isArray(value.assets) ||
    !value.assets.every((a) => typeof a === 'string') ||
    !Array.isArray(value.exchanges) ||
    !value.exchanges.every((e) => typeof e === 'string' && isExchange(e)) ||
    !(
      value.spotExchange === 'same' ||
      (typeof value.spotExchange === 'string' && isExchange(value.spotExchange))
    ) ||
    typeof value.partial !== 'boolean' ||
    !Array.isArray(value.rows) ||
    !value.rows.every(validateRow) ||
    !Array.isArray(value.errors) ||
    !Array.isArray(value.missing)
  ) {
    throw new Error('Invalid basis snapshot');
  }
  // Validate nested reporting fields as well.
  for (const e of value.errors) {
    if (
      !isRecord(e) ||
      typeof e.exchange !== 'string' ||
      !isExchange(e.exchange) ||
      (e.market !== 'spot' && e.market !== 'perpetual') ||
      typeof e.error !== 'string'
    ) {
      throw new Error('Invalid error entry in basis snapshot');
    }
  }
  for (const m of value.missing) {
    if (
      !isRecord(m) ||
      typeof m.exchange !== 'string' ||
      !isExchange(m.exchange) ||
      typeof m.asset !== 'string' ||
      (m.market !== 'spot' && m.market !== 'perpetual')
    ) {
      throw new Error('Invalid missing market entry in basis snapshot');
    }
  }
  return value as unknown as Snapshot;
}
async function readSnapshots(path: string): Promise<Snapshot[]> {
  const text = (await readFile(path, 'utf8')).trim();
  if (!text) throw new Error('The saved file is empty');
  let whole: unknown;
  let parsedWhole = false;
  try {
    whole = JSON.parse(text);
    parsedWhole = true;
  } catch {
    // Recorded files contain one JSON snapshot per line.
  }
  const snapshots = parsedWhole
    ? [parseSnapshot(whole)]
    : text.split('\n').flatMap((line, i) => {
        if (!line.trim()) return [];
        try {
          return [parseSnapshot(JSON.parse(line))];
        } catch (error) {
          throw new Error(
            'Invalid recorded snapshot on line ' +
              (i + 1) +
              ': ' +
              message(error),
          );
        }
      });
  const first = snapshots[0];
  if (!first) throw new Error('No snapshots found');
  if (snapshots.some((s) => s.network !== first.network))
    throw new Error('Cannot combine mainnet and testnet snapshots');
  return snapshots.sort(
    (a, b) => Date.parse(a.retrievedAt) - Date.parse(b.retrievedAt),
  );
}
function analyseRecorded(
  snapshots: Snapshot[],
  filters: Filters,
  select?: (row: BasisRow) => boolean,
) {
  const groups = new Map<string, Array<{ time: string; row: BasisRow }>>();
  for (const snapshot of snapshots) {
    for (const row of filterRows(snapshot.rows, {
      ...filters,
      sort: 'order',
      timelyOnly: true,
    })) {
      if (select && !select(row)) continue;
      const key = [
        snapshot.network,
        row.asset,
        row.exchange,
        row.perpetualSymbol,
        row.spotExchange,
        row.spotSymbol,
      ].join('|');
      const group = groups.get(key) ?? [];
      group.push({ time: snapshot.retrievedAt, row });
      groups.set(key, group);
    }
  }
  return [...groups.values()].flatMap((group) => {
    const first = group[0],
      last = group[group.length - 1];
    if (!first || !last) return [];
    return [
      {
        network: snapshots[0]?.network ?? 'mainnet',
        asset: first.row.asset,
        exchange: first.row.exchange,
        perpetualSymbol: first.row.perpetualSymbol,
        spotExchange: first.row.spotExchange,
        spotSymbol: first.row.spotSymbol,
        firstTime: first.time,
        lastTime: last.time,
        firstBasisBps: first.row.basisBps,
        lastBasisBps: last.row.basisBps,
        changeBps: rounded(last.row.basisBps - first.row.basisBps),
        basisBps: statistics(group.map((g) => g.row.basisBps)),
      },
    ];
  });
}

function cell(value: unknown): string {
  let text =
    value === null || value === undefined
      ? ''
      : typeof value === 'object'
        ? JSON.stringify(value)
        : String(value);
  if (typeof value === 'string' && /^[\s]*[=+@-]/.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}
function csv(rows: object[]): string {
  const first = rows[0];
  if (!first) return '';
  const keys = Object.keys(first);
  return (
    [
      keys.map(cell).join(','),
      ...rows.map((row) => {
        const record: Record<string, unknown> = { ...row };
        return keys.map((key) => cell(record[key])).join(',');
      }),
    ].join('\n') + '\n'
  );
}
function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (c) => {
    switch (c) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });
}
function basisTable(rows: BasisRow[]): string {
  const lines = [
    [
      'Asset',
      'Exchange',
      'Spot source',
      'Spot',
      'Perpetual',
      'Basis bps',
      'State',
      'Timely',
    ].join(' | '),
  ];
  for (const r of rows) {
    lines.push(
      [
        r.asset,
        r.exchange,
        r.spotExchange + ' ' + r.spotMarket,
        r.spotPrice,
        r.perpetualPrice,
        r.basisBps.toFixed(2),
        r.state,
        r.timely ? 'yes' : 'no',
      ].join(' | '),
    );
  }
  return lines.join('\n');
}
async function saveFile(
  path: string,
  content: string,
  append = false,
): Promise<void> {
  await mkdir(dirname(resolve(path)), { recursive: true });
  if (append) {
    try {
      const existing = await readFile(path, 'utf8');
      if (existing.trim()) {
        const previous = await readSnapshots(path);
        const next = parseSnapshot(JSON.parse(content));
        if (previous[0]?.network !== next.network)
          throw new Error(
            'Cannot append to a recording from a different network',
          );
      }
      if (existing && !existing.endsWith('\n')) {
        if (existing.trim() && (await readSnapshots(path)).length > 1)
          throw new Error('Recording must end with a newline');
        throw new Error(
          'Choose a JSON Lines recording file; the existing file does not end with a newline',
        );
      }
    } catch (error) {
      if (!(isRecord(error) && error.code === 'ENOENT')) throw error;
    }
    await appendFile(path, content);
  } else {
    await writeFile(path, content, { flag: 'wx' });
  }
}

function inputFromUrl(url: URL, testnet: boolean): Input {
  const allowed = new Set([
    'assets',
    'exchanges',
    'spotExchange',
    'maxDifference',
    'sort',
    'state',
    'minAbsBps',
    'sameQuote',
    'timelyOnly',
    'format',
  ]);
  for (const key of url.searchParams.keys()) {
    if (!allowed.has(key)) throw new Error('Unknown query parameter: ' + key);
    if (url.searchParams.getAll(key).length > 1)
      throw new Error('Repeated query parameter: ' + key);
  }
  const input: Input = { testnet };
  for (const key of [
    'assets',
    'exchanges',
    'spotExchange',
    'maxDifference',
    'sort',
    'state',
    'minAbsBps',
  ] as const) {
    const value = url.searchParams.get(key);
    if (value !== null) input[key] = value;
  }
  for (const key of ['sameQuote', 'timelyOnly'] as const) {
    const value = url.searchParams.get(key);
    if (value !== null) {
      if (value !== 'true' && value !== 'false')
        throw new Error(key + ' must be true or false');
      input[key] = value === 'true';
    }
  }
  return input;
}

function createBasisServer(
  testnet = false,
  load: (options: Options) => Promise<Snapshot> = (options) =>
    fetchBasis(options),
  cacheMs = 15000,
  history: typeof fetchHistory = fetchHistory,
) {
  const cache = new Map<
    string,
    { expires: number; value: Promise<Snapshot> }
  >();
  async function getSnapshot(options: Options): Promise<Snapshot> {
    const key = JSON.stringify(options);
    const now = Date.now();
    const existing = cache.get(key);
    if (existing && existing.expires > now) return existing.value;
    for (const [k, entry] of cache) if (entry.expires <= now) cache.delete(k);
    if (cache.size >= 50) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    const value = load(options);
    const entry = { expires: now + cacheMs, value };
    cache.set(key, entry);
    try {
      const snapshot = await value;
      if (!snapshot.rows.length && cache.get(key) === entry) cache.delete(key);
      return snapshot;
    } catch (error) {
      if (cache.get(key) === entry) cache.delete(key);
      throw error;
    }
  }
  return createServer(async (req, res) => {
    const send = (status: number, type: string, body: string) => {
      res.writeHead(status, {
        'Content-Type': type,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
      });
      res.end(req.method === 'HEAD' ? undefined : body);
    };
    const json = (status: number, body: unknown) =>
      send(
        status,
        'application/json; charset=utf-8',
        JSON.stringify(body, null, 2),
      );
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      json(405, { error: 'Method not allowed' });
      return;
    }
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (url.pathname === '/health') {
        json(200, { status: 'ok', network: testnet ? 'testnet' : 'mainnet' });
        return;
      }
      if (url.pathname === '/history') {
        for (const key of url.searchParams.keys()) {
          if (!['asset', 'interval', 'hours', 'format'].includes(key))
            throw new Error('Unknown history parameter: ' + key);
          if (url.searchParams.getAll(key).length > 1)
            throw new Error('Repeated query parameter: ' + key);
        }
        const assets = assetList(url.searchParams.get('asset') ?? 'BTC');
        const asset = assets[0];
        if (!asset || assets.length !== 1)
          throw new Error('History requires one asset');
        const interval = url.searchParams.get('interval') ?? '1h';
        if (!isInterval(interval))
          throw new Error('Interval must be 15m, 1h, 4h or 1d');
        const hours = numberOption(
          url.searchParams.get('hours') ?? '48',
          'Hours',
          1,
          168,
        );
        const format = url.searchParams.get('format') ?? 'json';
        if (format !== 'json' && format !== 'csv')
          throw new Error('Format must be json or csv');
        try {
          const result = await history(asset, interval, hours, testnet);
          if (format === 'csv')
            send(200, 'text/csv; charset=utf-8', csv(result.rows));
          else json(200, result);
        } catch (error) {
          json(502, { error: message(error) });
        }
        return;
      }
      if (url.pathname !== '/' && url.pathname !== '/basis') {
        json(404, { error: 'Not found' });
        return;
      }
      const { options, filters } = parseOptions(inputFromUrl(url, testnet));
      const format = url.searchParams.get('format') ?? 'json';
      if (format !== 'json' && format !== 'csv')
        throw new Error('Format must be json or csv');
      let snapshot: Snapshot;
      try {
        snapshot = await getSnapshot(options);
      } catch (error) {
        json(502, { error: message(error) });
        return;
      }
      const rows = filterRows(snapshot.rows, filters);
      const status =
        !snapshot.rows.length && snapshot.errors.length ? 502 : 200;
      if (url.pathname === '/') {
        const body = rows
          .map(
            (r) =>
              '<tr>' +
              [
                r.asset,
                r.exchange,
                r.spotExchange + ' ' + r.spotMarket,
                r.spotPrice + ' ' + r.spotQuote,
                r.perpetualPrice + ' ' + r.perpetualQuote,
                r.basisBps.toFixed(2),
                r.state,
                r.timely ? 'Yes' : 'No',
              ]
                .map((v) => '<td>' + escapeHtml(v) + '</td>')
                .join('') +
              '</tr>',
          )
          .join('');
        const refresh = url.pathname + url.search;
        send(
          status,
          'text/html; charset=utf-8',
          '<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
            '<meta http-equiv="refresh" content="30;url=' +
            escapeHtml(refresh) +
            '"><title>Crypto basis API</title>' +
            '<style>body{font-family:system-ui,sans-serif;margin:2rem}table{border-collapse:collapse;width:100%}th,td{border-bottom:1px solid #ddd;padding:.5rem;text-align:left}</style></head><body>' +
            '<h1>Crypto Spot and perpetual basis</h1><p>Network: ' +
            escapeHtml(snapshot.network) +
            '. Retrieved: ' +
            escapeHtml(snapshot.retrievedAt) +
            (snapshot.partial ? '. Some markets are unavailable.' : '') +
            '</p><table><thead><tr><th>Asset</th><th>Exchange</th><th>Spot source</th><th>Spot price</th><th>Perpetual mark</th><th>Basis (bps)</th><th>State</th><th>Timely</th></tr></thead><tbody>' +
            body +
            '</tbody></table></body></html>',
        );
      } else if (format === 'csv' && status === 200) {
        send(200, 'text/csv; charset=utf-8', csv(rows));
      } else {
        json(status, { ...snapshot, rows, summaries: summarise(rows) });
      }
    } catch (error) {
      json(400, { error: message(error) });
    }
  });
}

const help = [
  'Usage: node crypto-basis-api.mts <command> [options]',
  'Commands: snapshot, history, watch, recorded, serve',
  '--assets BTC,ETH,SOL       Assets to compare',
  '--exchanges hyperliquid,binance  Exchanges to read',
  '--spot-exchange same      Use the same exchange or one reference exchange',
  '--sort order|highest|lowest|absolute',
  '--state all|premium|discount|equal',
  '--min-abs-bps 5           Minimum absolute basis in basis points',
  '--same-quote              Keep only Spot and perpetual markets with the same quote currency',
  '--timely-only             Exclude comparisons received too far apart',
  '--max-difference 5000     Maximum difference between response times in milliseconds',
  '--format table|json|csv',
  '--out basis.json          Save a snapshot without overwriting an existing file',
  '--record basis.jsonl      Append watch snapshots to a JSON Lines file',
  '--input basis.jsonl       Read a saved snapshot or recording',
  '--interval 1h             Hyperliquid history interval: 15m, 1h, 4h or 1d',
  '--hours 48                Hyperliquid history period, from 1 to 168 hours',
  '--every 60                Seconds between watch snapshots',
  '--count 10                Number of watch snapshots',
  '--alert-bps 20            Report when the absolute basis reaches this value',
  '--port 8787               Local HTTP port',
  '--testnet                 Read Hyperliquid Testnet only',
].join('\n');

async function main(): Promise<void> {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      assets: { type: 'string' },
      exchanges: { type: 'string' },
      'spot-exchange': { type: 'string' },
      sort: { type: 'string' },
      state: { type: 'string' },
      'min-abs-bps': { type: 'string' },
      'same-quote': { type: 'boolean' },
      'timely-only': { type: 'boolean' },
      'max-difference': { type: 'string' },
      format: { type: 'string', default: 'table' },
      out: { type: 'string' },
      record: { type: 'string' },
      input: { type: 'string' },
      interval: { type: 'string', default: '1h' },
      hours: { type: 'string', default: '48' },
      every: { type: 'string', default: '60' },
      count: { type: 'string', default: '10' },
      'alert-bps': { type: 'string' },
      port: { type: 'string', default: '8787' },
      testnet: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });
  const command = positionals[0] ?? 'snapshot';
  if (v.help) {
    console.log(help);
    return;
  }
  if (positionals.length > 1)
    throw new Error('Use one command. Run with --help for usage.');
  if (!['snapshot', 'history', 'watch', 'recorded', 'serve'].includes(command))
    throw new Error('Unknown command: ' + command);
  const format = v.format;
  if (format !== 'table' && format !== 'json' && format !== 'csv')
    throw new Error('Format must be table, json or csv');
  if (v.out && !['snapshot', 'history'].includes(command))
    throw new Error('--out is available for snapshot and history');
  if (v.record && command !== 'watch')
    throw new Error('--record is available for watch');
  const testnet = v.testnet ?? false;
  const { options, filters } = parseOptions({
    assets: v.assets,
    exchanges: v.exchanges,
    spotExchange: v['spot-exchange'],
    maxDifference: v['max-difference'],
    testnet,
    sort: v.sort,
    state: v.state,
    minAbsBps: v['min-abs-bps'],
    sameQuote: v['same-quote'],
    timelyOnly: v['timely-only'],
  });
  configure(testnet);
  function report(snapshot: Snapshot): BasisRow[] {
    const rows = filterRows(snapshot.rows, filters);
    if (format === 'json')
      console.log(
        JSON.stringify(
          { ...snapshot, rows, summaries: summarise(rows) },
          null,
          command === 'watch' ? 0 : 2,
        ),
      );
    else if (format === 'csv') process.stdout.write(csv(rows));
    else {
      console.log(basisTable(rows));
      for (const e of snapshot.errors)
        console.error(e.exchange + ' ' + e.market + ': ' + e.error);
      for (const m of snapshot.missing)
        console.error(
          'Missing ' + m.market + ' data: ' + m.exchange + ' ' + m.asset,
        );
    }
    return rows;
  }
  if (command === 'snapshot') {
    const snapshot = await fetchBasis(options);
    if (v.out) await saveFile(v.out, JSON.stringify(snapshot, null, 2) + '\n');
    report(snapshot);
    if (!snapshot.rows.length) process.exitCode = 1;
  } else if (command === 'history') {
    const asset = options.assets[0];
    if (!asset || (v.assets !== undefined && options.assets.length !== 1))
      throw new Error('History requires one asset, for example --assets BTC');
    if (!isInterval(v.interval))
      throw new Error('Interval must be 15m, 1h, 4h or 1d');
    const hours = numberOption(v.hours, '--hours', 1, 168);
    const result = await fetchHistory(asset, v.interval, hours, testnet);
    if (v.out) await saveFile(v.out, JSON.stringify(result, null, 2) + '\n');
    if (format === 'json') console.log(JSON.stringify(result, null, 2));
    else if (format === 'csv') process.stdout.write(csv(result.rows));
    else {
      console.table(result.rows);
      console.log(JSON.stringify(result.summary, null, 2));
    }
    if (!result.rows.length) process.exitCode = 1;
  } else if (command === 'watch') {
    const every = numberOption(v.every, '--every', 5, 86400);
    const count = numberOption(v.count, '--count', 1, 10000);
    const threshold =
      v['alert-bps'] === undefined
        ? null
        : numberOption(v['alert-bps'], '--alert-bps', 0, 1000000, false);
    const controller = new AbortController();
    const stop = () => controller.abort();
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    const active = new Set<string>();
    try {
      for (let i = 0; i < count && !controller.signal.aborted; i++) {
        const snapshot = await fetchBasis(options);
        if (v.record)
          await saveFile(v.record, JSON.stringify(snapshot) + '\n', true);
        if (format === 'csv') {
          const output = csv(filterRows(snapshot.rows, filters));
          process.stdout.write(
            i === 0 ? output : output.slice(output.indexOf('\n') + 1),
          );
        } else report(snapshot);
        if (threshold !== null) {
          for (const row of filterRows(snapshot.rows, filters)) {
            if (!row.timely) continue;
            const key = [row.asset, row.exchange, row.spotExchange].join('|');
            if (Math.abs(row.basisBps) >= threshold) {
              if (!active.has(key))
                console.error(
                  'Basis alert: ' +
                    row.asset +
                    ' on ' +
                    row.exchange +
                    ' is ' +
                    row.basisBps.toFixed(2) +
                    ' bps',
                );
              active.add(key);
            } else active.delete(key);
          }
        }
        if (i + 1 < count && !controller.signal.aborted) {
          try {
            await sleep(every * 1000, undefined, { signal: controller.signal });
          } catch (error) {
            if (!controller.signal.aborted) throw error;
          }
        }
      }
    } finally {
      process.removeListener('SIGINT', stop);
      process.removeListener('SIGTERM', stop);
    }
  } else if (command === 'recorded') {
    if (!v.input)
      throw new Error('Specify --input with a saved JSON or JSON Lines file');
    const snapshots = await readSnapshots(v.input);
    if (testnet !== (snapshots[0]?.network === 'testnet'))
      throw new Error(
        'The saved network does not match the requested network; use --testnet only for testnet files',
      );
    const result = analyseRecorded(
      snapshots,
      filters,
      (row) =>
        (v.assets === undefined || options.assets.includes(row.asset)) &&
        (v.exchanges === undefined ||
          options.exchanges.includes(row.exchange)) &&
        (v['spot-exchange'] === undefined ||
          (options.spotExchange === 'same'
            ? row.spotExchange === row.exchange
            : row.spotExchange === options.spotExchange)),
    );
    if (format === 'csv') process.stdout.write(csv(result));
    else console.log(JSON.stringify(result, null, 2));
  } else if (command === 'serve') {
    const port = numberOption(v.port, '--port', 0, 65535);
    const server = createBasisServer(testnet);
    server.listen(port, '127.0.0.1', () => {
      const address = server.address();
      if (address && typeof address !== 'string')
        console.error(
          'Crypto basis API listening at http://127.0.0.1:' + address.port,
        );
    });
    const stop = () => {
      server.close();
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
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

export {
  fetchBasis,
  calculateBasis,
  filterRows,
  summarise,
  historicalBasis,
  fetchHistory,
  readSnapshots,
  analyseRecorded,
  createBasisServer,
  parseOptions,
  csv,
  configure,
};
export type { BasisRow, Snapshot, Options, Filters, Loaders, Exchange };
