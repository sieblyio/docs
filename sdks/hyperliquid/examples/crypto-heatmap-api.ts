import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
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

export interface HeatmapTile extends Ticker {
  x: number;
  y: number;
  width: number;
  height: number;
  colour: string;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const WIDTH = 1200;
const HEIGHT = 720;
let hyperliquid = new HyperliquidClient();

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function split<T>(
  items: T[],
  weights: (item: T) => number,
  rect: Rect,
): Array<{ item: T; rect: Rect }> {
  if (!items.length) return [];
  if (items.length === 1) return [{ item: items[0]!, rect }];
  const total = items.reduce((sum, item) => sum + weights(item), 0);
  let part = weights(items[0]!);
  let cut = 1;
  while (cut < items.length - 1) {
    const next = part + weights(items[cut]!);
    if (Math.abs(total / 2 - next) > Math.abs(total / 2 - part)) break;
    part = next;
    cut++;
  }
  const ratio = total > 0 ? part / total : cut / items.length;
  const left = items.slice(0, cut);
  const right = items.slice(cut);
  if (rect.width >= rect.height) {
    const width = rect.width * ratio;
    return [
      ...split(left, weights, { ...rect, width }),
      ...split(right, weights, {
        ...rect,
        x: rect.x + width,
        width: rect.width - width,
      }),
    ];
  }
  const height = rect.height * ratio;
  return [
    ...split(left, weights, { ...rect, height }),
    ...split(right, weights, {
      ...rect,
      y: rect.y + height,
      height: rect.height - height,
    }),
  ];
}

export function colourFor(change: number | null): string {
  if (change === null) return '#475569';
  if (change >= 5) return '#14532d';
  if (change >= 2) return '#166534';
  if (change > 0.05) return '#227a46';
  if (change <= -5) return '#7f1d1d';
  if (change <= -2) return '#991b1b';
  if (change < -0.05) return '#b91c1c';
  return '#3f3f46';
}

export function layout(
  tickers: Ticker[],
  size: 'volume' | 'equal',
  scale: number,
): HeatmapTile[] {
  const sorted = [...tickers].sort(
    (a, b) =>
      (b.quoteVolume24h ?? 0) - (a.quoteVolume24h ?? 0) ||
      a.exchange.localeCompare(b.exchange) ||
      a.asset.localeCompare(b.asset),
  );
  const weight = (t: Ticker): number =>
    size === 'equal' ? 1 : Math.max(t.quoteVolume24h ?? 0, 0);
  const total = sorted.reduce((sum, t) => sum + weight(t), 0);
  return split(
    sorted,
    (t) => (total > 0 ? Math.max(weight(t), total * 0.00001) : 1),
    {
      x: 0,
      y: 0,
      width: WIDTH,
      height: HEIGHT,
    },
  ).map(({ item, rect }) => ({
    ...item,
    ...rect,
    colour: colourFor(
      item.change24hPercent === null
        ? null
        : (item.change24hPercent * 5) / scale,
    ),
  }));
}

export function escapeXml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => {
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
        return '&apos;';
    }
  });
}

function compact(value: number | null): string {
  return value === null
    ? 'n/a'
    : new Intl.NumberFormat('en-GB', {
        notation: 'compact',
        maximumFractionDigits: 2,
      }).format(value);
}

function percent(value: number | null): string {
  if (value === null) return 'n/a';
  return (value > 0 ? '+' : '') + value.toFixed(2) + '%';
}

export interface Heatmap {
  generatedAt: string;
  network: 'mainnet' | 'testnet';
  summary: {
    tiles: number;
    rising: number;
    falling: number;
    unchanged: number;
    unknown: number;
    medianChangePercent: number | null;
  };
  exchanges: Array<{
    exchange: Exchange;
    tiles: number;
    rising: number;
    falling: number;
    medianChangePercent: number | null;
    missing: string[];
    error: string | null;
  }>;
  tiles: HeatmapTile[];
}

function median(values: Array<number | null>): number | null {
  const sorted = values
    .filter((v): v is number => v !== null)
    .sort((a, b) => a - b);
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[mid]!
    : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export function renderSvg(map: Heatmap): string {
  const parts = [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 760" role="img" aria-label="Crypto market heatmap">',
    '<rect width="1200" height="760" fill="#0f172a"/>',
    '<text x="12" y="26" fill="#f8fafc" font-family="sans-serif" font-size="18">Crypto market heatmap ' +
      escapeXml(map.generatedAt) +
      ' (' +
      map.network +
      ')</text>',
    '<g transform="translate(0,40)" font-family="sans-serif" text-anchor="middle">',
  ];
  map.tiles.forEach((t, i) => {
    const label = t.asset + ' | ' + t.exchange;
    const detail =
      label +
      ': ' +
      t.price +
      ' ' +
      t.quote +
      ', change ' +
      percent(t.change24hPercent) +
      (t.exchange === 'kraken' ? ' (change unavailable)' : '') +
      ', 24h volume ' +
      compact(t.quoteVolume24h) +
      ' ' +
      t.quote;
    parts.push('<g><title>' + escapeXml(detail) + '</title>');
    parts.push(
      '<clipPath id="tile-' +
        i +
        '"><rect x="' +
        t.x.toFixed(2) +
        '" y="' +
        t.y.toFixed(2) +
        '" width="' +
        t.width.toFixed(2) +
        '" height="' +
        t.height.toFixed(2) +
        '"/></clipPath>',
    );
    parts.push(
      '<rect x="' +
        t.x.toFixed(2) +
        '" y="' +
        t.y.toFixed(2) +
        '" width="' +
        t.width.toFixed(2) +
        '" height="' +
        t.height.toFixed(2) +
        '" fill="' +
        t.colour +
        '" stroke="#0f172a" stroke-width="2"/>',
    );
    if (t.width >= 48 && t.height >= 40) {
      const cx = (t.x + t.width / 2).toFixed(2);
      const cy = t.y + t.height / 2;
      const font = Math.max(
        10,
        Math.min(22, t.width / Math.max(t.asset.length, 4), t.height / 4),
      );
      parts.push('<g clip-path="url(#tile-' + i + ')" fill="#ffffff">');
      parts.push(
        '<text x="' +
          cx +
          '" y="' +
          (cy - font * 0.7).toFixed(2) +
          '" font-size="' +
          font.toFixed(1) +
          '" font-weight="700">' +
          escapeXml(t.asset) +
          '</text>',
      );
      parts.push(
        '<text x="' +
          cx +
          '" y="' +
          (cy + font * 0.35).toFixed(2) +
          '" font-size="' +
          (font * 0.8).toFixed(1) +
          '">' +
          percent(t.change24hPercent) +
          '</text>',
      );
      parts.push(
        '<text x="' +
          cx +
          '" y="' +
          (cy + font * 1.35).toFixed(2) +
          '" font-size="' +
          (font * 0.65).toFixed(1) +
          '">' +
          escapeXml(t.exchange) +
          '</text>',
      );
      parts.push('</g>');
    }
    parts.push('</g>');
  });
  parts.push('</g></svg>');
  return parts.join('');
}

export interface HeatmapOptions {
  assets: string[];
  exchanges: Exchange[];
  scan: boolean;
  hyperliquidMarket: 'perp' | 'spot';
  dex?: string;
  size: 'volume' | 'equal';
  limit: number;
  minVolume: number;
  scale: number;
  testnet: boolean;
}

function changeOf(price: number, previous: string): number | null {
  const p = num(previous);
  return p !== null && p > 0 ? ((price - p) / p) * 100 : null;
}

async function scanHyperliquid(o: HeatmapOptions): Promise<Ticker[]> {
  const rows: Ticker[] = [];
  if (o.hyperliquidMarket === 'spot') {
    const [meta, contexts] = await hyperliquid.getSpotAssetContexts();
    const tokens = new Map(meta.tokens.map((t) => [t.index, t]));
    const byCoin = new Map(contexts.map((c) => [c.coin, c]));
    for (const pair of meta.universe) {
      const base = tokens.get(pair.tokens[0]);
      const quote = tokens.get(pair.tokens[1]);
      const c = byCoin.get(pair.name);
      // Keep one quote currency so that Spot tile areas are comparable.
      if (!base || !quote || quote.name !== 'USDC' || !c) continue;
      const price = num(c.midPx ?? c.markPx);
      if (price === null || price <= 0) continue;
      rows.push({
        asset: base.name + '/' + quote.name,
        exchange: 'hyperliquid',
        symbol: pair.name,
        quote: 'USDC',
        market: 'spot',
        price,
        change24hPercent: changeOf(price, c.prevDayPx),
        high24h: null,
        low24h: null,
        volume24h: num(c.dayBaseVlm),
        quoteVolume24h: num(c.dayNtlVlm),
      });
    }
    return rows;
  }
  const [meta, contexts] = await hyperliquid.getPerpAssetContexts(
    o.dex ? { dex: o.dex } : {},
  );
  let collateral = 'USDC';
  if (o.dex) {
    const spot = await hyperliquid.getSpotMetadata();
    collateral =
      spot.tokens.find((t) => t.index === meta.collateralToken)?.name ?? '';
    if (!['USD', 'USDC', 'USDT'].includes(collateral)) {
      throw new Error(
        'The selected HIP-3 DEX uses unsupported collateral: ' +
          (collateral || 'unknown'),
      );
    }
  }
  meta.universe.forEach((asset, i) => {
    const c = contexts[i];
    if (!c || asset.isDelisted) return;
    const price = num(c.midPx ?? c.markPx);
    if (price === null || price <= 0) return;
    rows.push({
      asset: asset.name,
      exchange: 'hyperliquid',
      symbol: asset.name,
      quote: collateral as Ticker['quote'],
      market: 'perpetual',
      price,
      change24hPercent: changeOf(price, c.prevDayPx),
      high24h: null,
      low24h: null,
      volume24h: num(c.dayBaseVlm),
      quoteVolume24h: num(c.dayNtlVlm),
    });
  });
  return rows;
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Request timed out')), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function buildHeatmap(o: HeatmapOptions): Promise<Heatmap> {
  const results = await Promise.all(
    o.exchanges.map(async (exchange) => {
      try {
        const data = await withTimeout(
          o.scan
            ? scanHyperliquid(o).then((tickers) => ({
                tickers,
                missing: [] as string[],
              }))
            : fetchTickers(exchange, o.assets),
          30_000,
        );
        const tickers = data.tickers.filter(
          (t) => (t.quoteVolume24h ?? 0) >= o.minVolume,
        );
        return {
          exchange,
          tickers,
          missing: data.missing,
          error: null as string | null,
        };
      } catch (error) {
        return {
          exchange,
          tickers: [] as Ticker[],
          missing: [] as string[],
          error: message(error),
        };
      }
    }),
  );
  const all = results.flatMap((r) => r.tickers);
  const selected =
    o.limit > 0
      ? [...all]
          .sort((a, b) => (b.quoteVolume24h ?? 0) - (a.quoteVolume24h ?? 0))
          .slice(0, o.limit)
      : all;
  const exchanges = results.map((r) => {
    const rows = selected.filter((t) => t.exchange === r.exchange);
    return {
      exchange: r.exchange,
      tiles: rows.length,
      rising: rows.filter((t) => (t.change24hPercent ?? 0) > 0).length,
      falling: rows.filter((t) => (t.change24hPercent ?? 0) < 0).length,
      medianChangePercent: median(rows.map((t) => t.change24hPercent)),
      missing: r.missing,
      error: r.error,
    };
  });
  return {
    generatedAt: new Date().toISOString(),
    network: o.testnet ? 'testnet' : 'mainnet',
    summary: {
      tiles: selected.length,
      rising: selected.filter((t) => (t.change24hPercent ?? 0) > 0).length,
      falling: selected.filter((t) => (t.change24hPercent ?? 0) < 0).length,
      unchanged: selected.filter((t) => t.change24hPercent === 0).length,
      unknown: selected.filter((t) => t.change24hPercent === null).length,
      medianChangePercent: median(selected.map((t) => t.change24hPercent)),
    },
    exchanges,
    tiles: layout(selected, o.size, o.scale),
  };
}

function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value);
  // Prevent spreadsheet applications from treating text as a formula.
  if (typeof value === 'string' && /^[=+@-]/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}

export function toCsv(map: Heatmap): string {
  const header = [
    'exchange',
    'market',
    'asset',
    'symbol',
    'quote',
    'price',
    'change24hPercent',
    'quoteVolume24h',
  ];
  const rows = map.tiles.map((t) => [
    t.exchange,
    t.market,
    t.asset,
    t.symbol,
    t.quote,
    t.price,
    t.change24hPercent,
    t.quoteVolume24h,
  ]);
  return (
    [header, ...rows].map((row) => row.map(csvCell).join(',')).join('\n') + '\n'
  );
}

function isExchange(value: string): value is Exchange {
  return (EXCHANGES as readonly string[]).includes(value);
}

function list(value: string, name: string): string[] {
  const values = [
    ...new Set(
      value
        .split(',')
        .map((v) => v.trim())
        .filter(Boolean),
    ),
  ];
  if (!values.length)
    throw new Error(name + ' must contain at least one value');
  return values;
}

function numberOption(
  value: string,
  name: string,
  min: number,
  max: number,
  integer = false,
): number {
  const n = Number(value);
  if (
    value.trim() === '' ||
    !Number.isFinite(n) ||
    n < min ||
    n > max ||
    (integer && !Number.isInteger(n))
  ) {
    throw new Error(
      name +
        ' must be between ' +
        min +
        ' and ' +
        max +
        (integer ? ' and an integer' : ''),
    );
  }
  return n;
}

async function main(): Promise<void> {
  const { values: v } = parseArgs({
    options: {
      assets: { type: 'string' },
      exchanges: { type: 'string' },
      scan: { type: 'boolean', default: false },
      spot: { type: 'boolean', default: false },
      dex: { type: 'string' },
      size: { type: 'string', default: 'volume' },
      limit: { type: 'string', default: '120' },
      'min-volume': { type: 'string', default: '0' },
      scale: { type: 'string', default: '5' },
      format: { type: 'string', default: 'table' },
      svg: { type: 'string' },
      out: { type: 'string' },
      serve: { type: 'boolean', default: false },
      port: { type: 'string', default: '8787' },
      testnet: { type: 'boolean', default: false },
    },
  });
  const scan = v.scan || v.spot || v.dex !== undefined;
  if (v.spot && v.dex !== undefined)
    throw new Error('Use either --spot or --dex');
  if (scan && v.assets !== undefined)
    throw new Error('--assets cannot be combined with a Hyperliquid scan');
  const assets = list(
    v.assets ?? 'BTC,ETH,SOL,HYPE,XRP,DOGE,AVAX,LINK,SUI,ADA,LTC,ARB',
    '--assets',
  ).map((a) => a.toUpperCase());
  if (assets.length > 30) throw new Error('Pass at most 30 assets');
  const defaultExchanges =
    scan || v.testnet ? 'hyperliquid' : EXCHANGES.join(',');
  const requested = list(v.exchanges ?? defaultExchanges, '--exchanges').map(
    (e) => e.toLowerCase(),
  );
  const exchanges = requested.map((e) => {
    if (!isExchange(e)) throw new Error('Unknown exchange: ' + e);
    return e;
  });
  if (
    (scan || v.testnet) &&
    (exchanges.length !== 1 || exchanges[0] !== 'hyperliquid')
  ) {
    throw new Error(
      'Hyperliquid scans and Testnet support only the Hyperliquid exchange',
    );
  }
  hyperliquid = new HyperliquidClient(
    { testnet: v.testnet },
    { timeout: 15_000 },
  );
  if (v.size !== 'volume' && v.size !== 'equal')
    throw new Error('--size must be volume or equal');
  if (!['table', 'json', 'csv'].includes(v.format))
    throw new Error('--format must be table, json or csv');
  const options: HeatmapOptions = {
    assets,
    exchanges,
    scan,
    hyperliquidMarket: v.spot ? 'spot' : 'perp',
    ...(v.dex !== undefined ? { dex: v.dex } : {}),
    size: v.size,
    limit: numberOption(v.limit, '--limit', 0, 300, true),
    minVolume: numberOption(
      v['min-volume'],
      '--min-volume',
      0,
      Number.MAX_SAFE_INTEGER,
    ),
    scale: numberOption(v.scale, '--scale', 0.1, 100),
    testnet: v.testnet,
  };
  if (v.dex !== undefined && !v.dex.trim())
    throw new Error('--dex must not be empty');

  if (v.serve) {
    const port = numberOption(v.port, '--port', 1, 65535, true);
    let cached: { at: number; value: Promise<Heatmap> } | undefined;
    const get = (): Promise<Heatmap> => {
      if (!cached || Date.now() - cached.at > 15_000) {
        const value = buildHeatmap(options);
        cached = { at: Date.now(), value };
        const entry = cached;
        value.catch(() => {
          if (cached === entry) cached = undefined;
        });
      }
      return cached.value;
    };
    createServer(async (req, res) => {
      const path = new URL(req.url ?? '/', 'http://localhost').pathname;
      if (req.method !== 'GET') {
        res.writeHead(405, { Allow: 'GET' }).end('Method not allowed');
        return;
      }
      if (
        !['/', '/api/heatmap', '/heatmap.svg', '/heatmap.csv'].includes(path)
      ) {
        res.writeHead(404).end('Not found');
        return;
      }
      try {
        const map = await get();
        if (path === '/api/heatmap') {
          res
            .writeHead(200, {
              'Content-Type': 'application/json; charset=utf-8',
            })
            .end(JSON.stringify(map));
        } else if (path === '/heatmap.svg') {
          res
            .writeHead(200, { 'Content-Type': 'image/svg+xml; charset=utf-8' })
            .end(renderSvg(map));
        } else if (path === '/heatmap.csv') {
          res
            .writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8' })
            .end(toCsv(map));
        } else {
          const failed = map.exchanges.filter((e) => e.error);
          const errors = failed
            .map(
              (e) => '<li>' + escapeXml(e.exchange + ': ' + e.error) + '</li>',
            )
            .join('');
          const body =
            '<!doctype html><html lang="en-GB"><head><meta charset="utf-8">' +
            '<meta name="viewport" content="width=device-width,initial-scale=1">' +
            '<meta http-equiv="refresh" content="30"><title>Crypto market heatmap</title>' +
            '<style>body{margin:0;background:#0f172a;color:#f8fafc;font-family:sans-serif}' +
            'header,footer{padding:12px 20px}svg{display:block;width:100%;height:auto}a{color:#93c5fd}</style>' +
            '</head><body><header><h1>Crypto market heatmap</h1><p>' +
            map.summary.rising +
            ' rising, ' +
            map.summary.falling +
            ' falling, ' +
            map.summary.unknown +
            ' without a change value</p></header>' +
            renderSvg(map) +
            '<footer><a href="/api/heatmap">JSON</a> | <a href="/heatmap.csv">CSV</a> | ' +
            '<a href="/heatmap.svg">SVG</a>' +
            (errors
              ? '<p>Unavailable exchanges:</p><ul>' + errors + '</ul>'
              : '') +
            '</footer></body></html>';
          res
            .writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
            .end(body);
        }
      } catch (error) {
        res
          .writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' })
          .end(message(error));
      }
    }).listen(port, '127.0.0.1', () =>
      console.log('Heatmap: http://127.0.0.1:' + port),
    );
    return;
  }

  const map = await buildHeatmap(options);
  if (v.svg) await writeFile(v.svg, renderSvg(map), { flag: 'wx' });
  const output =
    v.format === 'json'
      ? JSON.stringify(map, null, 2) + '\n'
      : v.format === 'csv'
        ? toCsv(map)
        : '';
  if (v.out) {
    await writeFile(
      v.out,
      v.format === 'csv' ? toCsv(map) : JSON.stringify(map, null, 2) + '\n',
      { flag: 'wx' },
    );
  }
  if (v.format !== 'table') {
    process.stdout.write(output);
  } else {
    console.table(
      map.exchanges.map((e) => ({
        exchange: e.exchange,
        tiles: e.tiles,
        rising: e.rising,
        falling: e.falling,
        medianChange: percent(e.medianChangePercent),
        missing: e.missing.join(','),
        error: e.error ?? '',
      })),
    );
  }
  if (map.exchanges.every((e) => e.error !== null)) process.exitCode = 1;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((error) => {
    console.error(message(error));
    process.exitCode = 1;
  });
}
