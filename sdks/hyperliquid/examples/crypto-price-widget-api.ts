import { writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { parseArgs } from 'node:util';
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
  type SpotGetOHLCParams,
  type SpotOHLCData,
} from '@siebly/kraken-api';
import { SpotClient as HtxClient } from '@siebly/htx-api';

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
        await new HyperliquidClient().getPerpAssetContexts();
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

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const high = sorted[middle]!;
  return sorted.length % 2 ? high : (sorted[middle - 1]! + high) / 2;
}

function isExchange(value: string): value is Exchange {
  return (EXCHANGES as readonly string[]).includes(value);
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error) ?? String(error);
  } catch {
    return 'Unknown error';
  }
}

function parseAssets(value: string): string[] {
  const assets = value.split(',').map((item) => {
    const asset = item.trim().toUpperCase();
    if (!/^[A-Z0-9]{1,20}$/.test(asset)) {
      throw new Error('Assets must be comma-separated tickers such as BTC,ETH');
    }
    return asset;
  });
  const unique = [...new Set(assets)];
  if (unique.length > 10) throw new Error('Use at most 10 assets');
  return unique;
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

// Kraken's Spot ticker measures change from the current UTC day.
// Derive an approximately 24-hour change from hourly candles instead.
async function krakenChanges(
  tickers: Ticker[],
  issues: Issue[],
): Promise<void> {
  const target = Date.now() / 1000 - 24 * 60 * 60;
  for (const t of tickers) {
    try {
      const params: SpotGetOHLCParams = {
        pair: t.symbol,
        interval: 60,
        since: Math.floor(target - 2 * 60 * 60),
      };
      const res = await kraken.getCandles(params);
      check(!res.error?.length, res.error);
      const candles = Object.values(res.result).find(
        (value): value is SpotOHLCData[] => Array.isArray(value),
      );
      if (!candles?.length) throw new Error('Kraken returned no candles');
      const nearest = [...candles].sort(
        (a, b) => Math.abs(a[0] - target) - Math.abs(b[0] - target),
      )[0];
      const open = nearest ? num(nearest[1]) : null;
      if (
        !nearest ||
        open === null ||
        open <= 0 ||
        Math.abs(nearest[0] - target) > 60 * 60
      ) {
        throw new Error('No Kraken candle near the time 24 hours ago');
      }
      t.change24hPercent = ((t.price - open) / open) * 100;
    } catch (error) {
      issues.push({
        exchange: 'kraken',
        asset: t.asset,
        message: errorMessage(error),
      });
    }
  }
}

async function testnetTickers(
  assets: string[],
): Promise<{ tickers: Ticker[]; missing: string[] }> {
  const [meta, contexts]: PerpMetaAndAssetContexts =
    await new HyperliquidClient({ testnet: true }).getPerpAssetContexts();
  const tickers: Ticker[] = [];
  const missing: string[] = [];
  for (const asset of assets) {
    const i = meta.universe.findIndex((a) => a.name === asset && !a.isDelisted);
    const c = contexts[i];
    const price = c ? num(c.midPx ?? c.markPx) : null;
    const previousPrice = c ? num(c.prevDayPx) : null;
    if (!c || price === null || price <= 0) {
      missing.push(asset);
      continue;
    }
    tickers.push({
      asset,
      exchange: 'hyperliquid',
      symbol: asset,
      quote: 'USDC',
      market: 'perpetual',
      price,
      change24hPercent:
        previousPrice !== null && previousPrice > 0
          ? ((price - previousPrice) / previousPrice) * 100
          : null,
      high24h: null,
      low24h: null,
      volume24h: num(c.dayBaseVlm),
      quoteVolume24h: num(c.dayNtlVlm),
    });
  }
  return { tickers, missing };
}

interface Issue {
  exchange: Exchange;
  asset?: string;
  message: string;
}

interface WidgetPrice {
  asset: string;
  medianPrice: number | null;
  medianChangePercent: number | null;
  selectedPrice: number | null;
  selectedChangePercent: number | null;
  sources: number;
  quotes: Ticker[];
}

interface Snapshot {
  generatedAt: string;
  environment: 'mainnet' | 'testnet';
  exchanges: Exchange[];
  prices: WidgetPrice[];
  issues: Issue[];
}

const names: Record<Exchange, string> = {
  hyperliquid: 'Hyperliquid',
  binance: 'Binance',
  bybit: 'Bybit',
  okx: 'OKX',
  bitget: 'Bitget',
  kucoin: 'KuCoin',
  gateio: 'Gate.io',
  coinbase: 'Coinbase',
  kraken: 'Kraken',
  htx: 'HTX',
};

const { values } = parseArgs({
  options: {
    assets: { type: 'string', default: 'BTC,ETH,SOL,HYPE' },
    exchanges: { type: 'string' },
    testnet: { type: 'boolean', default: false },
    serve: { type: 'boolean', default: false },
    port: { type: 'string', default: '8080' },
    html: { type: 'string' },
    svg: { type: 'string' },
    theme: { type: 'string', default: 'auto' },
    help: { type: 'boolean', default: false },
  },
});

type Theme = 'auto' | 'light' | 'dark';

interface Options {
  assets: string[];
  exchanges: Exchange[];
  source: Exchange | 'median';
  theme: Theme;
}

const testnet = values.testnet;
const defaultExchanges: Exchange[] = testnet ? ['hyperliquid'] : [...EXCHANGES];

function parseOptions(params: URLSearchParams): Options {
  for (const key of params.keys()) {
    if (!['assets', 'exchanges', 'source', 'theme'].includes(key)) {
      throw new Error('Unknown widget parameter: ' + key);
    }
    if (params.getAll(key).length > 1) {
      throw new Error('Specify ' + key + ' only once');
    }
  }
  const assets = parseAssets(params.get('assets') ?? values.assets);
  const selected = params.get('exchanges') ?? values.exchanges;
  const exchanges =
    selected === undefined
      ? [...defaultExchanges]
      : [...new Set(selected.split(',').map((item) => item.trim()))].map(
          (item): Exchange => {
            if (!isExchange(item)) throw new Error('Unknown exchange: ' + item);
            return item;
          },
        );
  if (testnet && (exchanges.length !== 1 || exchanges[0] !== 'hyperliquid')) {
    throw new Error('Testnet mode supports Hyperliquid only');
  }
  const source = params.get('source') ?? 'median';
  if (source !== 'median') {
    if (!isExchange(source) || !exchanges.includes(source)) {
      throw new Error('source must be median or one of the selected exchanges');
    }
  }
  const theme = params.get('theme') ?? values.theme;
  if (theme !== 'auto' && theme !== 'light' && theme !== 'dark') {
    throw new Error('theme must be auto, light or dark');
  }
  return { assets, exchanges, source, theme };
}

async function collect(options: Options): Promise<Snapshot> {
  const tickers: Ticker[] = [];
  const issues: Issue[] = [];
  await Promise.all(
    options.exchanges.map(async (exchange) => {
      const exchangeIssues: Issue[] = [];
      try {
        const data = await withTimeout(
          (async () => {
            const result = testnet
              ? await testnetTickers(options.assets)
              : await fetchTickers(exchange, options.assets);
            if (exchange === 'kraken') {
              await krakenChanges(result.tickers, exchangeIssues);
            }
            return result;
          })(),
          15000,
        );
        tickers.push(...data.tickers);
        issues.push(...exchangeIssues);
        for (const asset of data.missing) {
          issues.push({
            exchange,
            asset,
            message: 'No public price returned for this asset',
          });
        }
      } catch (error) {
        issues.push({ exchange, message: errorMessage(error) });
      }
    }),
  );
  const prices = options.assets.map((asset): WidgetPrice => {
    const quotes = tickers
      .filter((t) => t.asset === asset)
      .sort(
        (a, b) =>
          options.exchanges.indexOf(a.exchange) -
          options.exchanges.indexOf(b.exchange),
      );
    const changes = quotes
      .map((q) => q.change24hPercent)
      .filter((v): v is number => v !== null);
    const medianPrice = median(quotes.map((q) => q.price));
    const medianChangePercent = median(changes);
    const selected =
      options.source === 'median'
        ? undefined
        : quotes.find((q) => q.exchange === options.source);
    return {
      asset,
      medianPrice,
      medianChangePercent,
      selectedPrice:
        options.source === 'median' ? medianPrice : selected?.price ?? null,
      selectedChangePercent:
        options.source === 'median'
          ? medianChangePercent
          : selected?.change24hPercent ?? null,
      sources: quotes.length,
      quotes,
    };
  });
  issues.sort(
    (a, b) => EXCHANGES.indexOf(a.exchange) - EXCHANGES.indexOf(b.exchange),
  );
  return {
    generatedAt: new Date().toISOString(),
    environment: testnet ? 'testnet' : 'mainnet',
    exchanges: options.exchanges,
    prices,
    issues,
  };
}

const TTL = 15000;
const cache = new Map<string, { at: number; value: Promise<Snapshot> }>();

async function cached(options: Options): Promise<Snapshot> {
  const key = JSON.stringify([options.assets, options.exchanges]);
  const now = Date.now();
  const existing = cache.get(key);
  if (existing && now - existing.at < TTL)
    return applySource(await existing.value, options);
  for (const [k, entry] of cache) {
    if (now - entry.at >= TTL) cache.delete(k);
  }
  if (cache.size >= 50) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  const value = collect(options);
  const entry = { at: now, value };
  cache.set(key, entry);
  try {
    const snapshot = await value;
    entry.at = Date.now();
    return snapshot;
  } catch (error) {
    cache.delete(key);
    throw error;
  }
}

function applySource(snapshot: Snapshot, options: Options): Snapshot {
  return {
    ...snapshot,
    prices: snapshot.prices.map((p) => {
      const selected =
        options.source === 'median'
          ? undefined
          : p.quotes.find((q) => q.exchange === options.source);
      return {
        ...p,
        selectedPrice:
          options.source === 'median' ? p.medianPrice : selected?.price ?? null,
        selectedChangePercent:
          options.source === 'median'
            ? p.medianChangePercent
            : selected?.change24hPercent ?? null,
      };
    }),
  };
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function formatPrice(value: number | null): string {
  if (value === null) return 'Unavailable';
  const digits =
    value >= 1
      ? 2
      : Math.min(12, Math.max(4, Math.ceil(-Math.log10(value)) + 3));
  return new Intl.NumberFormat('en-GB', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(value);
}

function formatChange(value: number | null): string {
  if (value === null) return 'Unavailable';
  return (value > 0 ? '+' : '') + value.toFixed(2) + '%';
}

function changeClass(value: number | null): string {
  return value === null || value === 0 ? '' : value > 0 ? 'up' : 'down';
}

function sourceLabel(options: Options): string {
  return options.source === 'median'
    ? 'Median across ' +
        options.exchanges.length +
        ' selected ' +
        (options.exchanges.length === 1 ? 'exchange' : 'exchanges')
    : names[options.source];
}

const dark =
  '--bg:#111827;--fg:#f9fafb;--muted:#b6c0cf;--line:#374151;--up:#4ade80;--down:#fb7185';
const light =
  '--bg:#ffffff;--fg:#111827;--muted:#4b5563;--line:#e5e7eb;--up:#15803d;--down:#be123c';

function styles(theme: Theme): string {
  return (
    ':root{' +
    (theme === 'dark' ? dark : light) +
    '}' +
    (theme === 'auto'
      ? '@media(prefers-color-scheme:dark){:root{' + dark + '}}'
      : '') +
    '*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px system-ui,sans-serif}' +
    '.crypto-widget{max-width:560px;margin:auto;padding:18px;border:1px solid var(--line);border-radius:12px;background:var(--bg)}' +
    'h1{font-size:18px;margin:0 0 4px}p{color:var(--muted);font-size:12px;line-height:1.5}' +
    'table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}' +
    'th,td{text-align:right;padding:11px 4px;border-bottom:1px solid var(--line)}' +
    'th:first-child,td:first-child{text-align:left}th{font-size:12px;color:var(--muted)}' +
    '.up{color:var(--up)}.down{color:var(--down)}summary{cursor:pointer}' +
    '.detail{font-size:12px;text-align:left}pre,code,input,textarea{font:12px monospace}' +
    'textarea{width:100%;min-height:90px}section{margin:18px auto;max-width:900px}' +
    'iframe{width:100%;max-width:560px;border:0}label{display:inline-block;margin:6px}' +
    'button,input,select{font:inherit;padding:6px}'
  );
}

function clientScript(api: string): string {
  const json = JSON.stringify(api).replaceAll('<', '');
  return (
    '(()=>{' +
    'const api=' +
    json +
    ';' +
    'let busy=false;' +
    'function price(v){if(v===null)return "Unavailable";const d=v>=1?2:Math.min(12,Math.max(4,Math.ceil(-Math.log10(v))+3));return new Intl.NumberFormat("en-GB",{minimumFractionDigits:d,maximumFractionDigits:d}).format(v);}' +
    'function change(v){return v===null?"Unavailable":(v>0?"+":"")+v.toFixed(2)+"%";}' +
    'function detail(p){return p.quotes.map(q=>q.exchange+": "+price(q.price)+" "+q.quote+" ("+q.market+")").join(String.fromCharCode(10))||"No prices available";}' +
    'async function refresh(){if(busy||document.hidden)return;busy=true;' +
    'try{const r=await fetch(api,{cache:"no-store"});if(!r.ok)throw new Error("HTTP "+r.status);const s=await r.json();' +
    "for(const p of s.prices){const row=document.querySelector('tr[data-asset=\"'+p.asset+'\"]');if(!row)continue;" +
    'row.querySelector(".price").textContent=price(p.selectedPrice);' +
    'const c=row.querySelector(".change");c.textContent=change(p.selectedChangePercent);c.className="change "+(p.selectedChangePercent===null||p.selectedChangePercent===0?"":p.selectedChangePercent>0?"up":"down");' +
    'const d=row.querySelector("details");d.querySelector("summary").textContent=p.sources+" "+(p.sources===1?"source":"sources");' +
    'd.querySelector(".detail").textContent=detail(p);}' +
    'document.getElementById("updated").textContent="Updated "+new Date(s.generatedAt).toISOString();' +
    'document.getElementById("status").textContent="";' +
    '}catch(e){document.getElementById("status").textContent="Refresh failed. Showing the last available prices.";}finally{busy=false;}}' +
    'setInterval(refresh,30000);document.addEventListener("visibilitychange",()=>{if(!document.hidden)refresh();});' +
    '})();'
  );
}

function query(options: Options): string {
  return new URLSearchParams({
    assets: options.assets.join(','),
    exchanges: options.exchanges.join(','),
    source: options.source,
    theme: options.theme,
  }).toString();
}

function renderHtml(
  snapshot: Snapshot,
  options: Options,
  liveApi?: string,
  nonce?: string,
): string {
  const rows = snapshot.prices
    .map((p) => {
      const details =
        p.quotes
          .map(
            (q) =>
              q.exchange +
              ': ' +
              formatPrice(q.price) +
              ' ' +
              q.quote +
              ' (' +
              q.market +
              ')',
          )
          .join('\n') || 'No prices available';
      return (
        '<tr data-asset="' +
        escapeHtml(p.asset) +
        '"><th scope="row">' +
        escapeHtml(p.asset) +
        '<details><summary>' +
        p.sources +
        ' ' +
        (p.sources === 1 ? 'source' : 'sources') +
        '</summary><div class="detail" style="white-space:pre-line">' +
        escapeHtml(details) +
        '</div></details></th>' +
        '<td class="price">' +
        formatPrice(p.selectedPrice) +
        '</td>' +
        '<td class="change ' +
        changeClass(p.selectedChangePercent) +
        '">' +
        formatChange(p.selectedChangePercent) +
        '</td></tr>'
      );
    })
    .join('');
  return (
    '<!doctype html><html lang="en-GB"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>Crypto prices</title><style>' +
    styles(options.theme) +
    '</style></head><body><div class="crypto-widget"><h1>Crypto prices' +
    (snapshot.environment === 'testnet' ? ' (Hyperliquid Testnet)' : '') +
    '</h1><p>' +
    escapeHtml(sourceLabel(options)) +
    '. USD, USDC and USDT quotes are treated as equivalent.</p>' +
    '<table><thead><tr><th scope="col">Asset</th><th scope="col">Price</th>' +
    '<th scope="col">24h change</th></tr></thead><tbody>' +
    rows +
    '</tbody></table><p id="updated">Updated ' +
    escapeHtml(snapshot.generatedAt) +
    '</p><p id="status" role="status"></p></div>' +
    (liveApi && nonce
      ? '<script nonce="' + nonce + '">' + clientScript(liveApi) + '</script>'
      : '') +
    '</body></html>'
  );
}

function renderSvg(snapshot: Snapshot, options: Options): string {
  const rowHeight = 38;
  const height = 104 + snapshot.prices.length * rowHeight;
  const badgeCss =
    'text{font-family:system-ui,sans-serif;fill:var(--fg)}.bg{fill:var(--bg)}' +
    '.muted{fill:var(--muted)}.up{fill:var(--up)}.down{fill:var(--down)}';
  const rows = snapshot.prices
    .map((p, i) => {
      const y = 84 + i * rowHeight;
      return (
        '<text x="20" y="' +
        y +
        '" font-weight="600">' +
        escapeHtml(p.asset) +
        '</text>' +
        '<text x="310" y="' +
        y +
        '" text-anchor="end">' +
        formatPrice(p.selectedPrice) +
        '</text>' +
        '<text class="' +
        changeClass(p.selectedChangePercent) +
        '" x="440" y="' +
        y +
        '" text-anchor="end">' +
        formatChange(p.selectedChangePercent) +
        '</text>'
      );
    })
    .join('');
  const title =
    'Crypto prices' +
    (snapshot.environment === 'testnet' ? ' (Hyperliquid Testnet)' : '');
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" width="460" height="' +
    height +
    '" viewBox="0 0 460 ' +
    height +
    '" role="img" aria-labelledby="title">' +
    '<title id="title">' +
    title +
    '</title><style>' +
    'svg{' +
    (options.theme === 'dark' ? dark : light) +
    '}' +
    (options.theme === 'auto'
      ? '@media(prefers-color-scheme:dark){svg{' + dark + '}}'
      : '') +
    badgeCss +
    '</style><rect class="bg" width="460" height="' +
    height +
    '" rx="12"/><g font-size="15"><text x="20" y="28" font-size="18" font-weight="700">' +
    title +
    '</text><text class="muted" x="20" y="51" font-size="12">' +
    escapeHtml(sourceLabel(options)) +
    ' (USD/USDC/USDT)</text>' +
    rows +
    '<text class="muted" x="20" y="' +
    (height - 15) +
    '" font-size="10">24h change on right. Updated ' +
    escapeHtml(snapshot.generatedAt) +
    '</text></g></svg>'
  );
}

function configurator(options: Options): string {
  const q = query(options);
  const url = '/widget?' + q;
  return (
    '<!doctype html><html lang="en-GB"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>Crypto price widget builder</title><style>' +
    styles(options.theme) +
    '</style></head><body><main>' +
    '<section><h1>Build a crypto price widget</h1>' +
    '<form action="/" method="get"><label>Assets ' +
    '<input name="assets" value="' +
    escapeHtml(options.assets.join(',')) +
    '" required></label><label>Exchanges <input name="exchanges" value="' +
    escapeHtml(options.exchanges.join(',')) +
    '" required></label><label>Price source <select name="source">' +
    ['median', ...options.exchanges]
      .map(
        (s) =>
          '<option value="' +
          escapeHtml(s) +
          '"' +
          (s === options.source ? ' selected' : '') +
          '>' +
          escapeHtml(s === 'median' ? 'Median' : names[s as Exchange]) +
          '</option>',
      )
      .join('') +
    '</select></label><label>Theme <select name="theme">' +
    ['auto', 'light', 'dark']
      .map(
        (t) =>
          '<option' +
          (t === options.theme ? ' selected' : '') +
          '>' +
          t +
          '</option>',
      )
      .join('') +
    '</select></label><button type="submit">Preview</button></form></section>' +
    '<section><iframe title="Live crypto prices" src="' +
    escapeHtml(url) +
    '" height="' +
    (180 + options.assets.length * 70) +
    '" loading="lazy"></iframe></section><section>' +
    '<label for="embed">Embed code</label><textarea id="embed" readonly>' +
    escapeHtml(
      '<iframe src="' +
        url +
        '" title="Live crypto prices" width="100%" height="' +
        (180 + options.assets.length * 70) +
        '" loading="lazy" style="border:0"></iframe>',
    ) +
    '</textarea><div class="actions"><p>Prepend the server address before using this code on another website.</p>' +
    '<a href="' +
    escapeHtml('/widget.svg?' + q) +
    '">SVG image</a> | ' +
    '<a href="' +
    escapeHtml('/api/widget?' + q) +
    '">JSON data</a>' +
    '</div></section></main></body></html>'
  );
}

async function main(): Promise<void> {
  if (values.help) {
    console.log(
      'Usage: node crypto-price-widget-api.mts [--assets BTC,ETH,SOL,HYPE] ' +
        '[--exchanges hyperliquid,binance] [--theme auto|light|dark] [--testnet] ' +
        '[--html widget.html] [--svg widget.svg] [--serve --port 8080]',
    );
    return;
  }
  const options = parseOptions(new URLSearchParams());
  if (!values.serve) {
    const snapshot = await collect(options);
    if (values.html)
      await writeFile(values.html, renderHtml(snapshot, options));
    if (values.svg) await writeFile(values.svg, renderSvg(snapshot, options));
    console.log(
      JSON.stringify(
        {
          generatedAt: snapshot.generatedAt,
          environment: snapshot.environment,
          prices: snapshot.prices.map(({ quotes, ...p }) => ({
            ...p,
            exchanges: quotes.map((q) => q.exchange),
          })),
          issues: snapshot.issues,
        },
        null,
        2,
      ),
    );
    if (snapshot.prices.every((p) => p.selectedPrice === null)) {
      process.exitCode = 1;
    }
    return;
  }

  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('port must be an integer between 1 and 65535');
  }
  const origin = 'http://127.0.0.1:' + port;
  const server = createServer(async (req, res) => {
    const nonce = randomBytes(16).toString('base64');
    function send(
      status: number,
      type: string,
      body: string,
      cacheSeconds = 0,
    ): void {
      res.writeHead(status, {
        'Content-Type': type,
        'Cache-Control': cacheSeconds
          ? 'public, max-age=' + cacheSeconds
          : 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy':
          "default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-" +
          nonce +
          "'; connect-src 'self'; frame-src 'self'; form-action 'self'; base-uri 'none'",
      });
      res.end(req.method === 'HEAD' ? undefined : body);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      send(
        405,
        'application/json; charset=utf-8',
        JSON.stringify({ error: 'Method not allowed' }),
      );
      return;
    }
    const url = new URL(req.url ?? '/', origin);
    if (
      !['/', '/widget', '/widget.svg', '/api/widget', '/embed'].includes(
        url.pathname,
      )
    ) {
      send(
        404,
        'application/json; charset=utf-8',
        JSON.stringify({ error: 'Not found' }),
      );
      return;
    }
    let selected: Options;
    try {
      selected = parseOptions(url.searchParams);
    } catch (error) {
      send(
        400,
        'application/json; charset=utf-8',
        JSON.stringify({ error: errorMessage(error) }),
      );
      return;
    }
    const q = query(selected);
    if (url.pathname === '/') {
      send(200, 'text/html; charset=utf-8', configurator(selected));
      return;
    }
    if (url.pathname === '/embed') {
      send(
        200,
        'text/plain; charset=utf-8',
        '<iframe src="' +
          escapeHtml(origin + '/widget?' + q) +
          '" title="Live crypto prices" width="100%" height="' +
          (180 + selected.assets.length * 70) +
          '" loading="lazy" style="border:0"></iframe>\n',
      );
      return;
    }
    try {
      const snapshot = await cached(selected);
      const available = snapshot.prices.some((p) => p.selectedPrice !== null);
      if (url.pathname === '/api/widget') {
        send(
          available ? 200 : 502,
          'application/json; charset=utf-8',
          JSON.stringify(snapshot),
        );
      } else if (!available) {
        send(
          502,
          'text/plain; charset=utf-8',
          'No crypto prices are currently available.',
        );
      } else if (url.pathname === '/widget.svg') {
        send(
          200,
          'image/svg+xml; charset=utf-8',
          renderSvg(snapshot, selected),
          15,
        );
      } else {
        send(
          200,
          'text/html; charset=utf-8',
          renderHtml(snapshot, selected, '/api/widget?' + q, nonce),
        );
      }
    } catch (error) {
      console.error(errorMessage(error));
      send(
        502,
        'application/json; charset=utf-8',
        JSON.stringify({ error: 'Unable to retrieve crypto prices' }),
      );
    }
  });
  server.listen(port, '127.0.0.1', () => {
    console.log('Crypto price widget builder: ' + origin);
  });
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      server.close();
      process.exit(0);
    });
  }
}

main().catch((error: unknown) => {
  console.error(errorMessage(error));
  process.exitCode = 1;
});
