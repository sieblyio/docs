import {
  closeSync,
  existsSync,
  openSync,
  renameSync,
  unlinkSync,
} from 'node:fs';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import {
  RestClient as HyperliquidClient,
  type PerpMetaAndAssetContexts,
} from '@siebly/hyperliquid-api';
import { MainClient as BinanceClient } from 'binance';
import {
  RestClientV5 as BybitClient,
  type GetTickersParamsV5,
} from 'bybit-api';
import { RestClient as OkxClient } from 'okx-api';
import { RestClientV2 as BitgetClient } from 'bitget-api';
import { SpotClient as KucoinClient } from 'kucoin-api';
import { RestClient as GateClient } from 'gateio-api';
import {
  CBAdvancedTradeClient as CoinbaseClient,
  type GetAdvTradePublicProductsRequest,
} from 'coinbase-api';
import {
  SpotClient as KrakenClient,
  type SpotAssetPair,
} from '@siebly/kraken-api';
import { SpotClient as HtxClient } from '@siebly/htx-api';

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
        await new HyperliquidClient({
          testnet: hyperliquidTestnet,
        }).getPerpAssetContexts();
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

type Source = Exchange | 'composite';
type Network = 'mainnet' | 'testnet';
const SORTS = ['order', 'asset', 'change', 'since', 'volume'] as const;
type Sort = (typeof SORTS)[number];

interface Baseline {
  price: number;
  at: number;
}

interface WatchItem {
  asset: string;
  source: Source;
  note: string;
  tags: string[];
  above: number | null;
  below: number | null;
  addedAt: number;
  baseline: Partial<Record<Exchange, Baseline>>;
}

interface Watchlist {
  name: string;
  createdAt: number;
  items: WatchItem[];
}

interface Store {
  format: 'siebly-crypto-watchlist';
  version: 1;
  network: Network;
  lists: Watchlist[];
}

interface Issue {
  exchange: Exchange;
  asset: string | null;
  message: string;
}

interface Quotes {
  startedAt: number;
  finishedAt: number;
  tickers: Ticker[];
  issues: Issue[];
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isExchange(value: unknown): value is Exchange {
  return EXCHANGES.some((exchange) => exchange === value);
}

function source(value: string): Source {
  if (value === 'composite' || isExchange(value)) return value;
  throw new Error('Unknown source: ' + value);
}

function split(value: string): string[] {
  if (value.trim() === '') return [];
  const parts = value.split(',').map((part) => part.trim());
  if (parts.some((part) => part === ''))
    throw new Error('Empty value in comma-separated list: ' + value);
  return [...new Set(parts)];
}

function assetName(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9]{1,20}$/.test(value))
    throw new Error('Invalid asset: ' + String(value));
  return value.toUpperCase();
}

function listName(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,39}$/.test(value))
    throw new Error(
      'List names must contain 1 to 40 lowercase letters, digits, hyphens or underscores',
    );
  return value;
}

function assetsOf(value: string | undefined): string[] {
  const assets = [...new Set(split(value ?? '').map(assetName))];
  if (assets.length < 1 || assets.length > 20)
    throw new Error('Specify between 1 and 20 assets with --assets');
  return assets;
}

function tagName(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,29}$/.test(value))
    throw new Error('Invalid tag: ' + String(value));
  return value;
}

function tagsOf(value: string): string[] {
  const tags = [...new Set(split(value.toLowerCase()).map(tagName))];
  if (tags.length > 10) throw new Error('Use at most 10 tags per asset');
  return tags;
}

function noteOf(value: unknown): string {
  if (typeof value !== 'string' || value.length > 500)
    throw new Error('Notes must be text of at most 500 characters');
  return value;
}

function positive(value: unknown, label: string): number {
  const n =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim() !== ''
        ? Number(value)
        : NaN;
  if (!Number.isFinite(n) || n <= 0)
    throw new Error(label + ' must be a positive number');
  return n;
}

function integer(
  value: string,
  label: string,
  min: number,
  max: number,
): number {
  const n = value.trim() === '' ? NaN : Number(value);
  if (!Number.isInteger(n) || n < min || n > max)
    throw new Error(label + ' must be an integer from ' + min + ' to ' + max);
  return n;
}

function timestamp(value: unknown): number {
  const n = positive(value, 'Timestamp');
  if (!Number.isSafeInteger(n) || n > 8640000000000000)
    throw new Error('Invalid timestamp');
  return n;
}

function validateTargets(above: number | null, below: number | null): void {
  if (above !== null && below !== null && below >= above)
    throw new Error('--below must be lower than --above');
}

function parseStore(value: unknown): Store {
  if (
    !object(value) ||
    value.format !== 'siebly-crypto-watchlist' ||
    value.version !== 1 ||
    (value.network !== 'mainnet' && value.network !== 'testnet') ||
    !Array.isArray(value.lists)
  )
    throw new Error('Invalid crypto watchlist file');
  if (value.lists.length > 50) throw new Error('A file can contain 50 lists');
  const network: Network = value.network;
  const names = new Set<string>();
  const lists = value.lists.map((list: unknown): Watchlist => {
    if (!object(list) || !Array.isArray(list.items))
      throw new Error('Invalid watchlist');
    const name = listName(list.name);
    if (names.has(name)) throw new Error('Duplicate watchlist: ' + name);
    names.add(name);
    if (list.items.length > 100)
      throw new Error('A watchlist can contain 100 assets');
    const seen = new Set<string>();
    const items = list.items.map((item: unknown): WatchItem => {
      if (!object(item) || typeof item.source !== 'string')
        throw new Error('Invalid watchlist item');
      const asset = assetName(item.asset);
      if (seen.has(asset)) throw new Error('Duplicate asset: ' + asset);
      seen.add(asset);
      const selected = source(item.source);
      if (
        network === 'testnet' &&
        selected !== 'composite' &&
        selected !== 'hyperliquid'
      )
        throw new Error('Testnet watchlists support Hyperliquid only');
      if (!Array.isArray(item.tags) || item.tags.length > 10)
        throw new Error('Invalid tags');
      if (!object(item.baseline)) throw new Error('Invalid baseline');
      const baseline: Partial<Record<Exchange, Baseline>> = {};
      for (const [exchange, entry] of Object.entries(item.baseline)) {
        if (!isExchange(exchange) || !object(entry))
          throw new Error('Invalid baseline entry');
        if (network === 'testnet' && exchange !== 'hyperliquid')
          throw new Error('Testnet baseline contains another exchange');
        baseline[exchange] = {
          price: positive(entry.price, 'Baseline price'),
          at: timestamp(entry.at),
        };
      }
      const above =
        item.above === null ? null : positive(item.above, 'Upper target');
      const below =
        item.below === null ? null : positive(item.below, 'Lower target');
      validateTargets(above, below);
      return {
        asset,
        source: selected,
        note: noteOf(item.note),
        tags: [...new Set(item.tags.map(tagName))],
        above,
        below,
        addedAt: timestamp(item.addedAt),
        baseline,
      };
    });
    return { name, createdAt: timestamp(list.createdAt), items };
  });
  return { format: 'siebly-crypto-watchlist', version: 1, network, lists };
}

async function readJson(file: string): Promise<unknown> {
  const info = await stat(file);
  if (info.size > 10 * 1024 * 1024)
    throw new Error('Watchlist file is larger than 10 MB');
  return JSON.parse(await readFile(file, 'utf8')) as unknown;
}

function emptyStore(testnet: boolean): Store {
  return {
    format: 'siebly-crypto-watchlist',
    version: 1,
    network: testnet ? 'testnet' : 'mainnet',
    lists: [],
  };
}

function checkNetwork(store: Store, testnet: boolean): void {
  if (testnet && store.network !== 'testnet')
    throw new Error(
      'This is a mainnet watchlist file. Use a separate Testnet file.',
    );
}

async function loadStore(
  file: string,
  testnet: boolean,
  allowMissing = false,
): Promise<Store> {
  if (!existsSync(file)) {
    if (allowMissing) return emptyStore(testnet);
    throw new Error(
      'Watchlist file not found: ' + file + '. Run create first.',
    );
  }
  const store = parseStore(await readJson(file));
  checkNetwork(store, testnet);
  return store;
}

async function mutate<T>(
  file: string,
  testnet: boolean,
  change: (store: Store) => T,
  allowMissing = false,
): Promise<T> {
  const lock = file + '.lock';
  let acquired = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      const fd = openSync(lock, 'wx', 0o600);
      closeSync(fd);
      acquired = true;
      break;
    } catch (error) {
      if (!object(error) || error.code !== 'EEXIST') throw error;
      await sleep(50);
    }
  }
  if (!acquired)
    throw new Error(
      'Could not lock ' +
        file +
        '. If no other process is writing, remove ' +
        lock,
    );
  const temporary = file + '.' + randomUUID() + '.tmp';
  try {
    const store = await loadStore(file, testnet, allowMissing);
    const result = change(store);
    const valid = parseStore(store);
    await writeFile(temporary, JSON.stringify(valid, null, 2) + '\n', {
      flag: 'wx',
      mode: 0o600,
    });
    renameSync(temporary, file);
    return result;
  } finally {
    if (existsSync(temporary)) unlinkSync(temporary);
    unlinkSync(lock);
  }
}

function findList(store: Store, name: string): Watchlist {
  const list = store.lists.find((entry) => entry.name === name);
  if (!list) throw new Error('Watchlist not found: ' + name);
  return list;
}

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const high = sorted[middle];
  if (high === undefined) return null;
  if (sorted.length % 2 === 1) return high;
  const low = sorted[middle - 1];
  return low === undefined ? null : (low + high) / 2;
}

let testnetConfigured: boolean | undefined;
function setNetwork(network: Network): void {
  const testnet = network === 'testnet';
  if (testnetConfigured !== undefined && testnetConfigured !== testnet)
    throw new Error('Run mainnet and Testnet in separate processes');
  testnetConfigured = testnet;
  hyperliquidTestnet = testnet;
}

async function deadline<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('Exchange request timed out')),
          ms,
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function getQuotes(
  network: Network,
  items: Pick<WatchItem, 'asset' | 'source'>[],
): Promise<Quotes> {
  setNetwork(network);
  const startedAt = Date.now();
  const requests = new Map<Exchange, Set<string>>();
  for (const item of items) {
    const exchanges: readonly Exchange[] =
      network === 'testnet'
        ? ['hyperliquid']
        : item.source === 'composite'
          ? EXCHANGES
          : [item.source];
    for (const exchange of exchanges) {
      const assets = requests.get(exchange) ?? new Set<string>();
      assets.add(item.asset);
      requests.set(exchange, assets);
    }
  }
  const results = await Promise.all(
    [...requests].map(async ([exchange, wanted]) => {
      const assets = [...wanted];
      const tickers: Ticker[] = [];
      const issues: Issue[] = [];
      for (let offset = 0; offset < assets.length; offset += 20) {
        const batch = assets.slice(offset, offset + 20);
        try {
          const result = await deadline(fetchTickers(exchange, batch), 15000);
          tickers.push(...result.tickers);
          for (const asset of result.missing)
            issues.push({
              exchange,
              asset,
              message: 'No price returned for this asset',
            });
        } catch (error) {
          issues.push({
            exchange,
            asset: null,
            message: error instanceof Error ? error.message : String(error),
          });
        }
      }
      return { tickers, issues };
    }),
  );
  return {
    startedAt,
    finishedAt: Date.now(),
    tickers: results.flatMap((result) => result.tickers),
    issues: results.flatMap((result) => result.issues),
  };
}

function itemTickers(item: WatchItem, quotes: Quotes): Ticker[] {
  return quotes.tickers.filter(
    (ticker) =>
      ticker.asset === item.asset &&
      (item.source === 'composite' || item.source === ticker.exchange),
  );
}

function percent(current: number, previous: number): number {
  return ((current - previous) / previous) * 100;
}

function iso(time: number): string {
  return new Date(time).toISOString();
}

function buildView(
  store: Store,
  list: Watchlist,
  quotes: Quotes,
  options: { tag?: string; sort?: Sort } = {},
) {
  const filtered = list.items.filter(
    (item) => options.tag === undefined || item.tags.includes(options.tag),
  );
  const rows = filtered.map((item) => {
    const tickers = itemTickers(item, quotes);
    const prices = tickers.map((ticker) => ticker.price);
    const price = median(prices);
    const relevant =
      item.source === 'composite'
        ? EXCHANGES.filter((exchange) => item.baseline[exchange] !== undefined)
        : [item.source];
    const changes: number[] = [];
    for (const exchange of relevant) {
      const baseline = item.baseline[exchange];
      const ticker = tickers.find((entry) => entry.exchange === exchange);
      if (baseline && ticker)
        changes.push(percent(ticker.price, baseline.price));
    }
    let state: 'above' | 'below' | 'watching' | 'missing' = 'watching';
    if (price === null) state = 'missing';
    else if (item.above !== null && price >= item.above) state = 'above';
    else if (item.below !== null && price <= item.below) state = 'below';

    return {
      asset: item.asset,
      source: item.source,
      price,
      baselinePrice: median(
        relevant.flatMap((exchange) => {
          const baseline = item.baseline[exchange];
          return baseline ? [baseline.price] : [];
        }),
      ),
      changeSinceAddedPercent: median(changes),
      change24hPercent: median(
        tickers.flatMap((ticker) =>
          ticker.change24hPercent === null ? [] : [ticker.change24hPercent],
        ),
      ),
      dispersionPercent:
        price !== null && prices.length > 1
          ? ((Math.max(...prices) - Math.min(...prices)) / price) * 100
          : price !== null
            ? 0
            : null,
      quoteVolume24h: tickers.length
        ? tickers.reduce((sum, ticker) => sum + (ticker.quoteVolume24h ?? 0), 0)
        : null,
      above: item.above,
      below: item.below,
      state,
      tags: item.tags,
      note: item.note,
      addedAt: iso(item.addedAt),
      exchanges: tickers.map((ticker) => ({
        exchange: ticker.exchange,
        symbol: ticker.symbol,
        market: ticker.market,
        quote: ticker.quote,
        price: ticker.price,
      })),
    };
  });
  const sort = options.sort ?? 'order';
  const descending = (a: number | null, b: number | null): number => {
    if (a === null) return b === null ? 0 : 1;
    if (b === null) return -1;
    return b - a;
  };
  if (sort === 'asset') rows.sort((a, b) => a.asset.localeCompare(b.asset));
  if (sort === 'change')
    rows.sort((a, b) => descending(a.change24hPercent, b.change24hPercent));
  if (sort === 'since')
    rows.sort((a, b) =>
      descending(a.changeSinceAddedPercent, b.changeSinceAddedPercent),
    );
  if (sort === 'volume')
    rows.sort((a, b) => descending(a.quoteVolume24h, b.quoteVolume24h));

  const issues = quotes.issues.filter((issue) =>
    filtered.some(
      (item) =>
        (issue.asset === null || issue.asset === item.asset) &&
        (item.source === 'composite' || item.source === issue.exchange),
    ),
  );
  return {
    name: list.name,
    network: store.network,
    startedAt: iso(quotes.startedAt),
    finishedAt: iso(quotes.finishedAt),
    summary: {
      assets: rows.length,
      available: rows.filter((row) => row.price !== null).length,
      rising24h: rows.filter(
        (row) => row.change24hPercent !== null && row.change24hPercent > 0,
      ).length,
      falling24h: rows.filter(
        (row) => row.change24hPercent !== null && row.change24hPercent < 0,
      ).length,
      targetsReached: rows.filter(
        (row) => row.state === 'above' || row.state === 'below',
      ).length,
    },
    rows,
    issues,
  };
}

type View = ReturnType<typeof buildView>;

function sortOf(value: string): Sort {
  const result = SORTS.find((sort) => sort === value);
  if (!result) throw new Error('Sort must be one of: ' + SORTS.join(', '));
  return result;
}

async function viewList(
  store: Store,
  name: string,
  options: { tag?: string; sort?: Sort } = {},
): Promise<View> {
  const list = findList(store, name);
  const items = list.items.filter(
    (item) => options.tag === undefined || item.tags.includes(options.tag),
  );
  return buildView(store, list, await getQuotes(store.network, items), options);
}

function baselineFrom(quotes: Quotes, asset: string) {
  const baseline: Partial<Record<Exchange, Baseline>> = {};
  for (const ticker of quotes.tickers) {
    if (ticker.asset === asset)
      baseline[ticker.exchange] = {
        price: ticker.price,
        at: quotes.finishedAt,
      };
  }
  return baseline;
}

function safeCell(value: string | number | null): string {
  let text = value === null ? '' : String(value);
  if (
    typeof value === 'string' &&
    (/^[\s]*[=+@-]/.test(text) || /^[\t\r\n]/.test(text))
  )
    text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}

function csv(view: View): string {
  const lines: (string | number | null)[][] = [
    [
      'asset',
      'source',
      'price',
      'baseline_price',
      'change_since_added_percent',
      'change_24h_percent',
      'dispersion_percent',
      'quote_volume_24h',
      'above',
      'below',
      'state',
      'tags',
      'note',
      'added_at_utc',
      'collected_at_utc',
    ],
  ];
  for (const row of view.rows)
    lines.push([
      row.asset,
      row.source,
      row.price,
      row.baselinePrice,
      row.changeSinceAddedPercent,
      row.change24hPercent,
      row.dispersionPercent,
      row.quoteVolume24h,
      row.above,
      row.below,
      row.state,
      row.tags.join(' '),
      row.note,
      row.addedAt,
      view.finishedAt,
    ]);
  return (
    lines.map((line) => line.map(safeCell).join(',')).join('\r\n') + '\r\n'
  );
}

function plain(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ');
}

function fixed(value: number | null, digits = 2): string {
  if (value === null) return '-';
  if (value !== 0 && Math.abs(value) < 0.01) return value.toPrecision(4);
  return value.toFixed(digits);
}

function printView(view: View): void {
  console.log(
    'Watchlist ' +
      view.name +
      ' (' +
      view.network +
      '), ' +
      view.summary.available +
      '/' +
      view.summary.assets +
      ' assets available, ' +
      view.finishedAt,
  );
  console.table(
    view.rows.map((row) => ({
      asset: row.asset,
      source: row.source,
      price: fixed(row.price),
      'since added %': fixed(row.changeSinceAddedPercent),
      '24h %': fixed(row.change24hPercent),
      exchanges: row.exchanges.length,
      state: row.state,
      tags: row.tags.join(','),
      note: plain(row.note),
    })),
  );
  for (const issue of view.issues)
    console.error(
      plain(
        issue.exchange +
          (issue.asset ? '/' + issue.asset : '') +
          ': ' +
          issue.message,
      ),
    );
}

const dashboard = String.raw`<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Crypto watchlist</title>
<style>
body{font-family:system-ui,sans-serif;margin:2rem;color:#17202a;background:#fafafa}
table{border-collapse:collapse;width:100%;background:white}
th,td{border-bottom:1px solid #ddd;padding:.6rem;text-align:left}
.above,.below{font-weight:700}
select,input,button{font:inherit;padding:.35rem;margin:.25rem .75rem .25rem 0}
.scroll{overflow-x:auto}
</style>
</head>
<body>
<h1>Crypto watchlist</h1>
<label>List <select id="lists"></select></label>
<label>Tag <input id="tag" placeholder="All tags"></label>
<label>Sort <select id="sort">
<option value="order">Saved order</option>
<option value="asset">Asset</option>
<option value="change">24-hour change</option>
<option value="since">Change since added</option>
<option value="volume">24-hour volume</option>
</select></label>
<button id="refresh">Refresh</button>
<p id="status" role="status"></p>
<div class="scroll"><table>
<thead><tr><th>Asset</th><th>Source</th><th>Price</th><th>Since added</th><th>24 hours</th><th>Exchanges</th><th>State</th><th>Tags</th><th>Note</th></tr></thead>
<tbody id="rows"></tbody>
</table></div>
<ul id="issues"></ul>
<script>
const el=id=>document.getElementById(id);
let sequence=0;
async function json(url){
 const response=await fetch(url);
 const data=await response.json();
 if(!response.ok)throw new Error(data.error||response.statusText);
 return data;
}
const pct=value=>value===null?'-':value.toFixed(2)+'%';
async function refresh(){
 const current=++sequence;
 try{
   const data=await json('/api/lists');
   const selected=el('lists').value;
   el('lists').replaceChildren(...data.lists.map(list=>{
     const option=document.createElement('option');
     option.value=list.name;option.textContent=list.name;return option;
   }));
   if(data.lists.some(list=>list.name===selected))el('lists').value=selected;
   const name=el('lists').value;
   if(!name){el('status').textContent='No watchlists saved.';el('rows').replaceChildren();el('issues').replaceChildren();return;}
   const params=new URLSearchParams({list:name,sort:el('sort').value});
   const tag=el('tag').value.trim().toLowerCase();
   if(tag)params.set('tag',tag);
   const view=await json('/api/watchlist?'+params);
   if(current!==sequence)return;
   el('status').textContent=view.network+' | '+view.finishedAt+' | '+view.summary.available+' of '+view.summary.assets+' assets available';
   el('rows').replaceChildren(...view.rows.map(row=>{
     const tr=document.createElement('tr');
     const values=[row.asset,row.source,row.price===null?'-':String(Number(row.price.toPrecision(8))),pct(row.changeSinceAddedPercent),pct(row.change24hPercent),row.exchanges.map(e=>e.exchange).join(', '),row.state,row.tags.join(', '),row.note];
     values.forEach((value,index)=>{
       const td=document.createElement('td');td.textContent=value;
       if(index===6)td.className=row.state;
       tr.appendChild(td);
     });
     return tr;
   }));
   el('issues').replaceChildren(...view.issues.map(issue=>{
     const li=document.createElement('li');
     li.textContent=issue.exchange+(issue.asset?'/'+issue.asset:'')+': '+issue.message;
     return li;
   }));
 }catch(error){
   if(current===sequence)el('status').textContent=String(error);
 }
}
el('refresh').addEventListener('click',refresh);
el('lists').addEventListener('change',refresh);
el('sort').addEventListener('change',refresh);
el('tag').addEventListener('change',refresh);
refresh();
setInterval(refresh,30000);
</script>
</body>
</html>`;

function createWatchlistServer(file: string, testnet = false) {
  interface CacheEntry {
    expires: number;
    promise: Promise<Quotes>;
  }
  const cache = new Map<string, CacheEntry>();
  async function cachedQuotes(store: Store, list: Watchlist, tag?: string) {
    const items = list.items.filter(
      (item) => tag === undefined || item.tags.includes(tag),
    );
    const key = JSON.stringify([
      store.network,
      items.map((item) => [item.asset, item.source]),
    ]);
    const now = Date.now();
    const existing = cache.get(key);
    if (existing && existing.expires > now) return existing.promise;
    for (const [oldKey, entry] of cache)
      if (entry.expires <= now) cache.delete(oldKey);
    if (cache.size >= 100) {
      const first = cache.keys().next().value;
      if (first !== undefined) cache.delete(first);
    }
    const promise = getQuotes(store.network, items);
    // Keep pending requests until completion, then cache the result for 10 seconds.
    const entry: CacheEntry = { expires: Infinity, promise };
    cache.set(key, entry);
    try {
      return await promise;
    } finally {
      entry.expires = Date.now() + 10000;
    }
  }

  return createServer(async (request, response) => {
    const send = (
      status: number,
      body: string,
      type = 'application/json; charset=utf-8',
    ) => {
      response.writeHead(status, {
        'content-type': type,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'content-security-policy':
          "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
      });
      response.end(request.method === 'HEAD' ? undefined : body);
    };
    const json = (status: number, value: unknown) =>
      send(status, JSON.stringify(value, null, 2));
    try {
      const address = response.socket?.localPort;
      const hosts = ['127.0.0.1:' + address, 'localhost:' + address];
      if (!request.headers.host || !hosts.includes(request.headers.host)) {
        json(403, { error: 'Invalid Host header' });
        return;
      }
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        response.setHeader('allow', 'GET, HEAD');
        json(405, { error: 'Only GET and HEAD are supported' });
        return;
      }
      let url: URL;
      try {
        url = new URL(request.url ?? '/', 'http://127.0.0.1');
      } catch {
        json(400, { error: 'Invalid URL' });
        return;
      }
      if (url.pathname === '/') {
        send(200, dashboard, 'text/html; charset=utf-8');
        return;
      }
      if (
        !['/api/lists', '/api/watchlist', '/api/export'].includes(url.pathname)
      ) {
        json(404, { error: 'Not found' });
        return;
      }
      const store = await loadStore(file, testnet);
      if (url.pathname === '/api/lists') {
        json(200, {
          network: store.network,
          lists: store.lists.map((list) => ({
            name: list.name,
            assets: list.items.length,
            createdAt: iso(list.createdAt),
          })),
        });
        return;
      }
      let selected: Watchlist;
      let tag: string | undefined;
      let sort: Sort;
      const format = url.searchParams.get('format') ?? 'json';
      try {
        const fallback = store.lists[0]?.name ?? 'main';
        const requested = url.searchParams.get('list');
        if (url.pathname === '/api/export' && requested === null) {
          json(200, store);
          return;
        }
        selected = findList(store, listName(requested ?? fallback));
        const t = url.searchParams.get('tag');
        tag = t === null ? undefined : tagName(t.toLowerCase());
        sort = sortOf(url.searchParams.get('sort') ?? 'order');
        if (format !== 'json' && format !== 'csv')
          throw new Error('Format must be json or csv');
      } catch (error) {
        json(400, {
          error: error instanceof Error ? error.message : String(error),
        });
        return;
      }
      if (url.pathname === '/api/export') {
        json(200, { ...store, lists: [selected] });
        return;
      }
      const quotes = await cachedQuotes(store, selected, tag);
      const view = buildView(store, selected, quotes, {
        ...(tag !== undefined ? { tag } : {}),
        sort,
      });
      if (format === 'csv') send(200, csv(view), 'text/csv; charset=utf-8');
      else json(200, view);
    } catch (error) {
      json(500, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });
}

const help = `Usage: node crypto-watchlist-api.mts <command> [options]

Commands:
  create    Create a named watchlist
  lists     Show saved watchlists
  add       Add assets and save their current prices
  edit      Change an asset's source, note, tags or targets
  remove    Remove assets from a watchlist
  reset     Reset baseline prices to current prices
  delete    Delete a watchlist; requires --confirm
  show      Show current watchlist prices
  watch     Refresh a watchlist repeatedly
  export    Export saved lists as JSON or current prices as CSV
  import    Import lists from a JSON export
  serve     Start a local dashboard and read-only REST API

Run with --help to display this message.`;

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    strict: true,
    options: {
      file: { type: 'string' },
      list: { type: 'string' },
      assets: { type: 'string' },
      source: { type: 'string' },
      note: { type: 'string' },
      tags: { type: 'string' },
      tag: { type: 'string' },
      above: { type: 'string' },
      below: { type: 'string' },
      'clear-targets': { type: 'boolean' },
      sort: { type: 'string' },
      format: { type: 'string' },
      out: { type: 'string' },
      input: { type: 'string' },
      interval: { type: 'string' },
      rounds: { type: 'string' },
      port: { type: 'string' },
      confirm: { type: 'boolean' },
      testnet: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const command = positionals[0];
  if (values.help || command === undefined) {
    console.log(help);
    return;
  }
  if (positionals.length !== 1)
    throw new Error('Unexpected argument: ' + positionals.slice(1).join(' '));
  const common = ['file', 'testnet'];
  const editing = ['source', 'note', 'tags', 'above', 'below'];
  const viewing = ['list', 'tag', 'sort', 'format'];
  const allowed: Record<string, string[]> = {
    create: ['list'],
    lists: [],
    add: ['list', 'assets', ...editing],
    edit: ['list', 'assets', ...editing, 'clear-targets'],
    remove: ['list', 'assets'],
    reset: ['list', 'assets'],
    delete: ['list', 'confirm'],
    show: viewing,
    watch: [...viewing, 'interval', 'rounds'],
    export: [...viewing, 'out'],
    import: ['input'],
    serve: ['port'],
  };
  if (!Object.hasOwn(allowed, command))
    throw new Error('Unknown command: ' + command + '. Use --help.');
  for (const key of Object.keys(values))
    if (!common.includes(key) && !allowed[command]?.includes(key))
      throw new Error('--' + key + ' is not supported by ' + command);

  const testnet = values.testnet === true;
  const file = resolve(
    values.file ?? (testnet ? 'watchlist-testnet.json' : 'watchlist.json'),
  );
  const name = listName(values.list ?? 'main');
  const print = (value: unknown) => console.log(JSON.stringify(value, null, 2));
  const format = values.format ?? (command === 'export' ? 'json' : 'table');
  const formats =
    command === 'export'
      ? ['json', 'csv']
      : command === 'watch'
        ? ['table', 'json']
        : ['table', 'json', 'csv'];
  if (!formats.includes(format))
    throw new Error(
      'Format for ' + command + ' must be ' + formats.join(' or '),
    );

  if (command === 'create') {
    await mutate(
      file,
      testnet,
      (store) => {
        if (store.lists.some((list) => list.name === name))
          throw new Error('Watchlist already exists: ' + name);
        store.lists.push({ name, createdAt: Date.now(), items: [] });
      },
      true,
    );
    console.log('Created watchlist ' + name + ' in ' + file);
    return;
  }
  if (command === 'serve') {
    const store = await loadStore(file, testnet);
    setNetwork(store.network);
    const port = integer(values.port ?? '8787', '--port', 0, 65535);
    const server = createWatchlistServer(file, testnet);
    server.on('error', (error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
    server.listen(port, '127.0.0.1', () => {
      const address = server.address();
      if (address && typeof address === 'object')
        console.log('Crypto watchlist: http://127.0.0.1:' + address.port);
    });
    return;
  }
  if (command === 'import') {
    if (!values.input) throw new Error('Specify --input');
    const incoming = parseStore(await readJson(values.input));
    if (testnet && incoming.network !== 'testnet')
      throw new Error('Cannot import mainnet lists with --testnet');
    await mutate(
      file,
      testnet,
      (store) => {
        if (!existsSync(file)) store.network = incoming.network;
        if (store.network !== incoming.network)
          throw new Error('Imported watchlists use a different network');
        for (const list of incoming.lists) {
          if (store.lists.some((existing) => existing.name === list.name))
            throw new Error('Watchlist already exists: ' + list.name);
          store.lists.push(list);
        }
      },
      true,
    );
    console.log(
      'Imported ' + incoming.lists.length + ' watchlist(s) into ' + file,
    );
    return;
  }

  const store = await loadStore(file, testnet);
  if (command === 'lists') {
    print({
      network: store.network,
      lists: store.lists.map((list) => ({
        name: list.name,
        assets: list.items.map((item) => item.asset),
        createdAt: iso(list.createdAt),
      })),
    });
    return;
  }
  if (command === 'delete') {
    findList(store, name);
    if (!values.confirm)
      throw new Error('Add --confirm to delete watchlist ' + name);
    await mutate(file, testnet, (current) => {
      findList(current, name);
      current.lists = current.lists.filter((list) => list.name !== name);
    });
    console.log('Deleted watchlist ' + name);
    return;
  }
  if (command === 'remove') {
    const assets = assetsOf(values.assets);
    await mutate(file, testnet, (current) => {
      const list = findList(current, name);
      for (const asset of assets)
        if (!list.items.some((item) => item.asset === asset))
          throw new Error(asset + ' is not in watchlist ' + name);
      list.items = list.items.filter((item) => !assets.includes(item.asset));
    });
    console.log('Removed ' + assets.join(', ') + ' from ' + name);
    return;
  }
  if (command === 'add' || command === 'reset') {
    const assets = assetsOf(values.assets);
    const list = findList(store, name);
    const selected = source(
      values.source ??
        (store.network === 'testnet' ? 'hyperliquid' : 'composite'),
    );
    for (const asset of assets) {
      const exists = list.items.some((item) => item.asset === asset);
      if (command === 'add' && exists)
        throw new Error(asset + ' is already in watchlist ' + name);
      if (command === 'reset' && !exists)
        throw new Error(asset + ' is not in watchlist ' + name);
    }
    const original = new Map(
      list.items.map((item) => [item.asset, structuredClone(item)]),
    );
    const above =
      values.above === undefined ? null : positive(values.above, '--above');
    const below =
      values.below === undefined ? null : positive(values.below, '--below');
    validateTargets(above, below);
    if (
      command === 'add' &&
      assets.length > 1 &&
      (above !== null || below !== null)
    )
      throw new Error('Set price targets for one asset at a time');

    // Save every available exchange price so the source can be changed later.
    const quotes = await getQuotes(
      store.network,
      assets.map((asset) => ({ asset, source: 'composite' as const })),
    );
    await mutate(file, testnet, (current) => {
      const target = findList(current, name);
      if (target.createdAt !== list.createdAt)
        throw new Error('Watchlist changed while fetching prices');
      for (const asset of assets) {
        const baseline = baselineFrom(quotes, asset);
        const item =
          command === 'add'
            ? undefined
            : target.items.find((entry) => entry.asset === asset);
        const required = command === 'add' ? selected : item?.source;
        const available =
          required === 'composite'
            ? Object.keys(baseline).length > 0
            : required !== undefined && baseline[required] !== undefined;
        if (!available)
          throw new Error(
            'No current price for ' + asset + ' from ' + String(required),
          );
        if (command === 'add') {
          if (target.items.some((entry) => entry.asset === asset))
            throw new Error(asset + ' is already in watchlist ' + name);
          target.items.push({
            asset,
            source: selected,
            note: noteOf(values.note ?? ''),
            tags: tagsOf(values.tags ?? ''),
            above,
            below,
            addedAt: quotes.finishedAt,
            baseline,
          });
        } else {
          if (
            !item ||
            JSON.stringify(item) !== JSON.stringify(original.get(asset))
          )
            throw new Error(asset + ' changed while fetching prices');
          item.baseline = baseline;
          item.addedAt = quotes.finishedAt;
        }
      }
    });
    console.log(
      (command === 'add' ? 'Added ' : 'Reset baseline for ') +
        assets.join(', ') +
        ' in ' +
        name,
    );
    return;
  }
  if (command === 'edit') {
    const assets = assetsOf(values.assets);
    if (
      ![...editing, 'clear-targets'].some((key) => Object.hasOwn(values, key))
    )
      throw new Error('Specify at least one field to edit');
    if (
      assets.length > 1 &&
      (values.above !== undefined || values.below !== undefined)
    )
      throw new Error('Set price targets for one asset at a time');
    if (
      values['clear-targets'] &&
      (values.above !== undefined || values.below !== undefined)
    )
      throw new Error('Clear targets and set new targets in separate commands');
    await mutate(file, testnet, (current) => {
      const list = findList(current, name);
      for (const asset of assets) {
        const item = list.items.find((entry) => entry.asset === asset);
        if (!item) throw new Error(asset + ' is not in watchlist ' + name);
        if (values.source !== undefined) item.source = source(values.source);
        if (values.note !== undefined) item.note = noteOf(values.note);
        if (values.tags !== undefined) item.tags = tagsOf(values.tags);
        if (values['clear-targets']) {
          item.above = null;
          item.below = null;
        }
        if (values.above !== undefined)
          item.above = positive(values.above, '--above');
        if (values.below !== undefined)
          item.below = positive(values.below, '--below');
        validateTargets(item.above, item.below);
      }
    });
    console.log('Updated ' + assets.join(', ') + ' in ' + name);
    return;
  }

  const options = {
    ...(values.tag !== undefined
      ? { tag: tagName(values.tag.toLowerCase()) }
      : {}),
    sort: sortOf(values.sort ?? 'order'),
  };
  const output = async (content: string) => {
    if (values.out !== undefined) {
      await writeFile(values.out, content, { flag: 'wx', mode: 0o600 });
      console.log('Exported to ' + values.out);
    } else process.stdout.write(content);
  };
  if (command === 'export' && format === 'json') {
    if (values.tag !== undefined || values.sort !== undefined)
      throw new Error('--tag and --sort apply to CSV exports only');
    const exported =
      values.list === undefined
        ? store
        : { ...store, lists: [findList(store, name)] };
    await output(JSON.stringify(exported, null, 2) + '\n');
    return;
  }

  const status = (view: View) => {
    if (view.rows.length && view.summary.available === 0) process.exitCode = 1;
    else if (
      view.rows.some((row) => row.price === null) &&
      process.exitCode !== 1
    )
      process.exitCode = 2;
  };
  if (command === 'show' || command === 'export') {
    const view = await viewList(store, name, options);
    if (format === 'csv') await output(csv(view));
    else if (format === 'json') print(view);
    else printView(view);
    status(view);
    return;
  }
  if (command === 'watch') {
    const interval = integer(values.interval ?? '60', '--interval', 10, 86400);
    const rounds =
      values.rounds === undefined
        ? Infinity
        : integer(values.rounds, '--rounds', 1, 1000000);
    const controller = new AbortController();
    const stop = () => controller.abort();
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    const previous = new Map<string, string>();
    try {
      for (
        let round = 0;
        round < rounds && !controller.signal.aborted;
        round++
      ) {
        const current = await loadStore(file, testnet);
        const view = await viewList(current, name, options);
        const reached = view.rows.filter(
          (row) =>
            (row.state === 'above' || row.state === 'below') &&
            previous.get(row.asset + ':' + row.source) !== row.state,
        );
        if (format === 'json')
          console.log(
            JSON.stringify({
              ...view,
              newTargets: reached.map((row) => ({
                asset: row.asset,
                source: row.source,
                state: row.state,
                price: row.price,
              })),
            }),
          );
        else {
          printView(view);
          for (const row of reached)
            console.log(
              'Target reached: ' +
                row.asset +
                ' is at or ' +
                row.state +
                ' ' +
                String(row.state === 'above' ? row.above : row.below),
            );
        }
        previous.clear();
        for (const row of view.rows)
          previous.set(row.asset + ':' + row.source, row.state);
        status(view);
        if (round + 1 < rounds && !controller.signal.aborted) {
          try {
            await sleep(interval * 1000, undefined, {
              signal: controller.signal,
            });
          } catch (error) {
            if (!controller.signal.aborted) throw error;
          }
        }
      }
    } finally {
      process.removeListener('SIGINT', stop);
      process.removeListener('SIGTERM', stop);
    }
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}

export {
  createWatchlistServer,
  type Exchange,
  type Store,
  type Watchlist,
  type WatchItem,
};
