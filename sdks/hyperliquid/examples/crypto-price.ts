import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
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

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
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
    return String(error);
  }
}

function parseAssets(value: string): string[] {
  const assets = value.split(',').map((item) => {
    const asset = item.trim();
    // Hyperliquid uses a lowercase k for tokens quoted per 1,000 units.
    const result = /^k[A-Z0-9]+$/.test(asset) ? asset : asset.toUpperCase();
    if (!/^[A-Za-z0-9]{1,20}$/.test(result)) {
      throw new Error('Assets must be comma-separated tickers such as BTC,ETH');
    }
    return result;
  });
  const unique = [...new Set(assets)];
  if (unique.length > 20) throw new Error('Use at most 20 assets');
  return unique;
}

function positive(value: string, name: string): number {
  const n = Number(value);
  if (!value.trim() || !Number.isFinite(n) || n <= 0) {
    throw new Error('--' + name + ' must be a positive number');
  }
  return n;
}

interface Limit {
  asset: string;
  value: number;
}

function parseLimits(values: string[] | undefined, name: string): Limit[] {
  return (values ?? []).map((item) => {
    const parts = item.split(':');
    if (parts.length !== 2) {
      throw new Error(
        '--' + name + ' expects ASSET:VALUE, for example BTC:50000',
      );
    }
    const assets = parseAssets(parts[0]);
    if (assets.length !== 1) throw new Error('Use one asset per --' + name);
    return { asset: assets[0], value: positive(parts[1], name) };
  });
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

async function main() {
  const { values } = parseArgs({
    options: {
      assets: { type: 'string', default: 'BTC,ETH,SOL' },
      exchanges: { type: 'string', default: EXCHANGES.join(',') },
      fallback: { type: 'boolean', default: false },
      convert: { type: 'string', multiple: true },
      above: { type: 'string', multiple: true },
      below: { type: 'string', multiple: true },
      watch: { type: 'boolean', default: false },
      count: { type: 'string', default: '10' },
      interval: { type: 'string', default: '10' },
      json: { type: 'string' },
      csv: { type: 'string' },
      serve: { type: 'boolean', default: false },
      port: { type: 'string', default: '8080' },
    },
  });

  const assets = parseAssets(values.assets);
  const exchanges = [
    ...new Set(values.exchanges.split(',').map((v) => v.trim().toLowerCase())),
  ].map((v) => {
    if (!isExchange(v)) {
      throw new Error(
        'Unknown exchange "' + v + '". Use: ' + EXCHANGES.join(', '),
      );
    }
    return v;
  });
  const conversions = parseLimits(values.convert, 'convert');
  const above = parseLimits(values.above, 'above');
  const below = parseLimits(values.below, 'below');
  for (const limit of [...conversions, ...above, ...below]) {
    if (!assets.includes(limit.asset)) {
      throw new Error(limit.asset + ' is not included in --assets');
    }
  }

  async function snapshot() {
    const tickers: Ticker[] = [];
    const missing: Array<{ exchange: Exchange; asset: string }> = [];
    const errors: Array<{ exchange: Exchange; error: string }> = [];

    if (values.fallback) {
      // Try exchanges in the order given by --exchanges, only for assets
      // that have not yet returned a price.
      let remaining = [...assets];
      for (const exchange of exchanges) {
        if (!remaining.length) break;
        try {
          const data = await withTimeout(
            fetchTickers(exchange, remaining),
            15_000,
          );
          tickers.push(...data.tickers);
          const found = new Set(data.tickers.map((t) => t.asset));
          remaining = remaining.filter((asset) => !found.has(asset));
        } catch (error) {
          errors.push({ exchange, error: errorMessage(error) });
        }
      }
    } else {
      const settled = await Promise.allSettled(
        exchanges.map((exchange) =>
          withTimeout(fetchTickers(exchange, assets), 15_000),
        ),
      );
      settled.forEach((result, index) => {
        const exchange = exchanges[index];
        if (result.status === 'fulfilled') {
          tickers.push(...result.value.tickers);
          for (const asset of result.value.missing) {
            missing.push({ exchange, asset });
          }
        } else {
          errors.push({ exchange, error: errorMessage(result.reason) });
        }
      });
    }

    const summaries = assets.map((asset) => {
      const rows = tickers.filter((t) => t.asset === asset);
      if (!rows.length) return { asset, sources: 0, median: null };
      const prices = rows.map((t) => t.price);
      const mid = median(prices);
      const lowest = Math.min(...prices);
      const highest = Math.max(...prices);
      const changes = rows
        .map((t) => t.change24hPercent)
        .filter((v): v is number => v !== null);
      return {
        asset,
        sources: rows.length,
        median: mid,
        lowest,
        highest,
        differencePercent: ((highest - lowest) / mid) * 100,
        medianChange24hPercent: changes.length ? median(changes) : null,
      };
    });
    const priceOf = (asset: string) =>
      summaries.find((s) => s.asset === asset)?.median ?? null;

    return {
      capturedAt: new Date().toISOString(),
      summaries,
      tickers,
      conversions: conversions.map(({ asset, value }) => {
        const price = priceOf(asset);
        return {
          asset,
          amount: value,
          price,
          value: price === null ? null : price * value,
        };
      }),
      alerts: [
        ...above.map((limit) => ({ ...limit, condition: 'above' as const })),
        ...below.map((limit) => ({ ...limit, condition: 'below' as const })),
      ].flatMap((limit) => {
        const price = priceOf(limit.asset);
        if (price === null) return [];
        const hit =
          limit.condition === 'above'
            ? price >= limit.value
            : price <= limit.value;
        return hit ? [{ ...limit, price }] : [];
      }),
      missing,
      errors,
    };
  }

  if (values.serve) {
    const port = Number(values.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error('--port must be an integer from 1 to 65535');
    }
    let cached:
      | { at: number; data: Awaited<ReturnType<typeof snapshot>> }
      | undefined;
    let pending: ReturnType<typeof snapshot> | undefined;

    async function sharedSnapshot() {
      if (cached && Date.now() - cached.at < 10_000) {
        return { data: cached.data, cached: true };
      }
      if (!pending) {
        pending = snapshot()
          .then((data) => {
            cached = { at: Date.now(), data };
            return data;
          })
          .finally(() => {
            pending = undefined;
          });
      }
      return { data: await pending, cached: false };
    }

    const server = createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      if (req.method !== 'GET') {
        res
          .writeHead(405, { Allow: 'GET' })
          .end(JSON.stringify({ error: 'Use GET' }));
        return;
      }
      const match = /^\/prices(?:\/([A-Za-z0-9]+))?$/.exec(url.pathname);
      if (!match) {
        res.writeHead(404).end(JSON.stringify({ error: 'Use /prices' }));
        return;
      }
      let asset: string | undefined;
      if (match[1]) {
        asset = assets.find(
          (a) => a === match[1] || a === match[1].toUpperCase(),
        );
        if (!asset) {
          res
            .writeHead(404)
            .end(JSON.stringify({ error: 'Asset not configured', assets }));
          return;
        }
      }
      try {
        const { data, cached: fromCache } = await sharedSnapshot();
        const body = asset
          ? {
              capturedAt: data.capturedAt,
              summary: data.summaries.find((s) => s.asset === asset),
              tickers: data.tickers.filter((t) => t.asset === asset),
              conversions: data.conversions.filter((c) => c.asset === asset),
              alerts: data.alerts.filter((a) => a.asset === asset),
              missing: data.missing.filter((m) => m.asset === asset),
              errors: data.errors,
            }
          : data;
        res.setHeader('X-Price-Cache', fromCache ? 'HIT' : 'MISS');
        res
          .writeHead(data.tickers.length ? 200 : 502)
          .end(JSON.stringify(body));
      } catch (error) {
        res.writeHead(502).end(JSON.stringify({ error: errorMessage(error) }));
      }
    });
    server.listen(port, '127.0.0.1', () => {
      console.log(
        'Price API listening on http://127.0.0.1:' + port + '/prices',
      );
    });
    return;
  }

  if (values.json && values.json === values.csv) {
    throw new Error('Use a different file for JSON and CSV');
  }
  const count = values.watch ? Number(values.count) : 1;
  if (!Number.isInteger(count) || count < 1 || count > 10_000) {
    throw new Error('--count must be an integer from 1 to 10000');
  }
  const interval = positive(values.interval, 'interval');
  if (interval < 10) throw new Error('--interval must be at least 10 seconds');

  const controller = new AbortController();
  process.once('SIGINT', () => controller.abort());
  process.once('SIGTERM', () => controller.abort());
  const activeAlerts = new Set<string>();

  for (let i = 0; i < count && !controller.signal.aborted; i++) {
    const data = await snapshot();
    console.log('Prices captured at ' + data.capturedAt);
    console.table(
      data.tickers.map((t) => ({
        ...t,
        change24hPercent:
          t.change24hPercent === null
            ? null
            : Number(t.change24hPercent.toFixed(2)),
        volume24h: t.volume24h === null ? null : Number(t.volume24h.toFixed(2)),
        quoteVolume24h:
          t.quoteVolume24h === null
            ? null
            : Number(t.quoteVolume24h.toFixed(2)),
      })),
    );
    console.table(data.summaries);
    if (data.conversions.length) console.table(data.conversions);

    const currentAlerts = new Set<string>();
    for (const alert of data.alerts) {
      const key = [alert.condition, alert.asset, alert.value].join(':');
      currentAlerts.add(key);
      if (!activeAlerts.has(key)) {
        console.log(
          'Alert: ' +
            alert.asset +
            ' is ' +
            alert.price +
            ' (' +
            alert.condition +
            ' or equal to ' +
            alert.value +
            ')',
        );
      }
    }
    // Retain alerts for assets with no price in this snapshot.
    for (const key of [...activeAlerts]) {
      const asset = key.split(':')[1];
      const summary = data.summaries.find((s) => s.asset === asset);
      if (summary?.median === null) currentAlerts.add(key);
    }
    activeAlerts.clear();
    for (const key of currentAlerts) activeAlerts.add(key);

    for (const m of data.missing) {
      console.error(m.exchange + ': no price for ' + m.asset);
    }
    for (const e of data.errors) console.error(e.exchange + ': ' + e.error);

    if (values.json) {
      await writeFile(values.json, JSON.stringify(data, null, 2) + '\n');
    }
    if (values.csv) {
      const columns: Array<keyof Ticker> = [
        'asset',
        'exchange',
        'symbol',
        'quote',
        'market',
        'price',
        'change24hPercent',
        'high24h',
        'low24h',
        'volume24h',
        'quoteVolume24h',
      ];
      const quoteCell = (value: string | number | null) => {
        const text = value === null ? '' : String(value);
        return /[",\r\n]/.test(text)
          ? '"' + text.replaceAll('"', '""') + '"'
          : text;
      };
      const lines = [
        ['capturedAt', ...columns].join(','),
        ...data.tickers.map((t) =>
          [data.capturedAt, ...columns.map((c) => t[c])]
            .map(quoteCell)
            .join(','),
        ),
      ];
      await writeFile(values.csv, lines.join('\n') + '\n');
    }

    if (!data.tickers.length) process.exitCode = 1;
    else if (
      data.summaries.some((s) => s.median === null) ||
      (!values.fallback && data.errors.length)
    ) {
      process.exitCode = 2;
    }
    if (i + 1 < count) {
      try {
        await sleep(interval * 1000, undefined, { signal: controller.signal });
      } catch (error) {
        if (!controller.signal.aborted) throw error;
      }
    }
  }
}

main().catch((error) => {
  console.error(errorMessage(error));
  process.exitCode = 1;
});
