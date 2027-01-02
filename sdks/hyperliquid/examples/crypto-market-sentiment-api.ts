import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { parseArgs } from 'node:util';
import {
  RestClient as HyperliquidClient,
  type PerpAssetContext,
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

const clamp = (n: number, min: number, max: number) =>
  Math.min(max, Math.max(min, n));
const round = (n: number) => Math.round(n * 100) / 100;

function label(score: number | null): string {
  if (score === null) return 'unavailable';
  if (score < 20) return 'strongly negative';
  if (score < 40) return 'negative';
  if (score <= 60) return 'neutral';
  if (score <= 80) return 'positive';
  return 'strongly positive';
}

interface Reading {
  exchange: Exchange;
  asset: string;
  symbol: string;
  quote: Ticker['quote'];
  market: Ticker['market'];
  price: number;
  change24hPercent: number;
  rangePosition: number | null;
  direction: 'rising' | 'falling' | 'neutral';
  score: number;
}

function reading(t: Ticker): Reading | null {
  const change = t.change24hPercent;
  if (change === null) return null;
  const low = t.low24h;
  const high = t.high24h;
  const rangePosition =
    low !== null && high !== null && high > low
      ? clamp((t.price - low) / (high - low), 0, 1)
      : null;
  const momentum = 50 + 50 * clamp(change / 5, -1, 1);
  const score =
    rangePosition === null
      ? momentum
      : 0.8 * momentum + 0.2 * rangePosition * 100;
  return {
    exchange: t.exchange,
    asset: t.asset,
    symbol: t.symbol,
    quote: t.quote,
    market: t.market,
    price: t.price,
    change24hPercent: change,
    rangePosition,
    direction:
      change > 0.25 ? 'rising' : change < -0.25 ? 'falling' : 'neutral',
    score: round(score),
  };
}

function summarise(
  items: {
    score: number;
    change24hPercent: number;
    direction: Reading['direction'];
  }[],
) {
  const score = items.length
    ? round(items.reduce((sum, item) => sum + item.score, 0) / items.length)
    : null;
  const changes = median(items.map((item) => item.change24hPercent));
  return {
    count: items.length,
    score,
    sentiment: label(score),
    rising: items.filter((item) => item.direction === 'rising').length,
    falling: items.filter((item) => item.direction === 'falling').length,
    neutral: items.filter((item) => item.direction === 'neutral').length,
    medianChange24hPercent: changes === null ? null : round(changes),
  };
}

interface Issue {
  exchange: Exchange | 'hyperliquid-derivatives';
  asset?: string;
  message: string;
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

async function hyperliquidDerivatives(testnet: boolean, assets: string[]) {
  const [meta, contexts]: PerpMetaAndAssetContexts =
    await new HyperliquidClient({ testnet }).getPerpAssetContexts();
  const markets = meta.universe.flatMap((asset, i) => {
    const c: PerpAssetContext | undefined = contexts[i];
    if (!c || asset.isDelisted || !assets.includes(asset.name)) return [];
    const funding = num(c.funding);
    const mark = num(c.markPx);
    const openInterest = num(c.openInterest);
    return [
      {
        asset: asset.name,
        hourlyFunding: funding,
        premium: num(c.premium),
        openInterestValue:
          mark !== null && openInterest !== null ? mark * openInterest : null,
        fundingDirection:
          funding === null
            ? 'unavailable'
            : funding > 0
              ? 'positive'
              : funding < 0
                ? 'negative'
                : 'zero',
      },
    ];
  });
  return {
    network: testnet ? 'testnet' : 'mainnet',
    markets,
    positiveFunding: markets.filter((m) => m.fundingDirection === 'positive')
      .length,
    negativeFunding: markets.filter((m) => m.fundingDirection === 'negative')
      .length,
  };
}

const { values } = parseArgs({
  options: {
    assets: { type: 'string', default: 'BTC,ETH,SOL,XRP,DOGE,HYPE' },
    exchanges: { type: 'string', default: EXCHANGES.join(',') },
    out: { type: 'string' },
    csv: { type: 'string' },
    compare: { type: 'string' },
    testnet: { type: 'boolean', default: false },
    serve: { type: 'boolean', default: false },
    port: { type: 'string', default: '8080' },
  },
});

interface SavedSnapshot {
  version: 1;
  network: string;
  capturedAt: string;
  assetsRequested: string[];
  exchangesRequested: Exchange[];
  overall: ReturnType<typeof summarise>;
  assets: ({ asset: string } & ReturnType<typeof summarise>)[];
}

function readPrevious(path: string): Promise<SavedSnapshot> {
  return readFile(path, 'utf8').then((text) => {
    const data = JSON.parse(text) as Partial<SavedSnapshot> | null;
    if (
      !data ||
      data.version !== 1 ||
      typeof data.capturedAt !== 'string' ||
      !Array.isArray(data.assetsRequested) ||
      !Array.isArray(data.exchangesRequested) ||
      !data.overall ||
      !Array.isArray(data.assets)
    ) {
      throw new Error(
        '--compare requires a JSON snapshot saved by this program',
      );
    }
    return data as SavedSnapshot;
  });
}

async function main() {
  const assets = parseAssets(values.assets);
  const selected = values.testnet
    ? ['hyperliquid']
    : [
        ...new Set(
          values.exchanges.split(',').map((v) => v.trim().toLowerCase()),
        ),
      ];
  if (values.testnet && values.exchanges !== EXCHANGES.join(',')) {
    const requested = values.exchanges.trim().toLowerCase();
    if (requested !== 'hyperliquid') {
      throw new Error('--testnet supports only Hyperliquid');
    }
  }
  const exchanges = selected.map((v) => {
    if (!isExchange(v)) throw new Error('Unknown exchange: ' + v);
    return v;
  });
  const previous = values.compare
    ? await readPrevious(values.compare)
    : undefined;
  if (
    previous &&
    (previous.assetsRequested.join(',') !== assets.join(',') ||
      previous.exchangesRequested.join(',') !== exchanges.join(','))
  ) {
    throw new Error('Compare snapshots with the same assets and exchanges');
  }

  const network = values.testnet ? 'hyperliquid-testnet' : 'mainnet';
  if (previous && previous.network !== network) {
    throw new Error('Compare snapshots from the same network');
  }

  async function snapshot() {
    const issues: Issue[] = [];
    const readings: Reading[] = [];
    const derivativesTask = (async () => {
      try {
        return await withTimeout(
          hyperliquidDerivatives(values.testnet ?? false, assets),
          20_000,
        );
      } catch (error) {
        issues.push({
          exchange: 'hyperliquid-derivatives',
          message: errorMessage(error),
        });
        return null;
      }
    })();

    await Promise.all(
      exchanges.map(async (exchange) => {
        try {
          const data: { tickers: Ticker[]; missing: string[] } = values.testnet
            ? await withTimeout(testnetTickers(assets), 20_000)
            : await withTimeout(
                (async () => {
                  const d = await fetchTickers(exchange, assets);
                  if (exchange === 'kraken')
                    await krakenChanges(d.tickers, issues);
                  return d;
                })(),
                40_000,
              );
          for (const asset of data.missing) {
            issues.push({
              exchange,
              asset,
              message: 'Market data unavailable',
            });
          }
          for (const t of data.tickers) {
            const r = reading(t);
            if (r) readings.push(r);
            else if (
              !issues.some(
                (i) => i.exchange === exchange && i.asset === t.asset,
              )
            ) {
              issues.push({
                exchange,
                asset: t.asset,
                message: '24-hour change unavailable',
              });
            }
          }
        } catch (error) {
          issues.push({ exchange, message: errorMessage(error) });
        }
      }),
    );

    readings.sort(
      (a, b) =>
        EXCHANGES.indexOf(a.exchange) - EXCHANGES.indexOf(b.exchange) ||
        assets.indexOf(a.asset) - assets.indexOf(b.asset),
    );

    const perAsset = assets.flatMap((asset) => {
      const rows = readings.filter((r) => r.asset === asset);
      if (!rows.length) return [];
      const score = median(rows.map((r) => r.score))!;
      const change = median(rows.map((r) => r.change24hPercent))!;
      const direction: Reading['direction'] =
        change > 0.25 ? 'rising' : change < -0.25 ? 'falling' : 'neutral';
      return [
        {
          ...summarise([{ score, change24hPercent: change, direction }]),
          asset,
          count: rows.length,
          rising: rows.filter((r) => r.direction === 'rising').length,
          falling: rows.filter((r) => r.direction === 'falling').length,
          neutral: rows.filter((r) => r.direction === 'neutral').length,
        },
      ];
    });

    const perExchange = exchanges.map((exchange) => ({
      exchange,
      ...summarise(readings.filter((r) => r.exchange === exchange)),
    }));
    const overall = summarise(
      perAsset.map((a) => {
        const change = a.medianChange24hPercent ?? 0;
        const direction: Reading['direction'] =
          change > 0.25 ? 'rising' : change < -0.25 ? 'falling' : 'neutral';
        return { score: a.score ?? 50, change24hPercent: change, direction };
      }),
    );
    const differences =
      previous && previous.overall.score !== null && overall.score !== null
        ? {
            previousCapturedAt: previous.capturedAt,
            overallChange: round(overall.score - previous.overall.score),
            assets: perAsset.flatMap((a) => {
              const before = previous.assets.find((p) => p.asset === a.asset);
              return before &&
                typeof before.score === 'number' &&
                a.score !== null
                ? [{ asset: a.asset, change: round(a.score - before.score) }]
                : [];
            }),
          }
        : null;

    return {
      version: 1 as const,
      capturedAt: new Date().toISOString(),
      network: values.testnet ? 'hyperliquid-testnet' : 'mainnet',
      assetsRequested: assets,
      exchangesRequested: exchanges,
      partial: readings.length < assets.length * exchanges.length,
      overall,
      exchanges: perExchange,
      assets: perAsset,
      hyperliquid: await derivativesTask,
      differences,
      readings,
      issues,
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
    async function shared() {
      if (cached && Date.now() - cached.at < 30_000) return cached.data;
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
      return pending;
    }
    const server = createServer(async (req, res) => {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      if (req.method !== 'GET') {
        res.writeHead(405, { Allow: 'GET' });
        res.end(JSON.stringify({ error: 'Use GET' }));
        return;
      }
      const path = (req.url ?? '').split('?')[0];
      if (path !== '/sentiment') {
        res.writeHead(404);
        res.end(JSON.stringify({ error: 'Use /sentiment' }));
        return;
      }
      try {
        const data = await shared();
        res.writeHead(data.overall.score === null ? 503 : 200);
        res.end(JSON.stringify(data));
      } catch (error) {
        res.writeHead(500);
        res.end(JSON.stringify({ error: errorMessage(error) }));
      }
    });
    server.listen(port, '127.0.0.1', () => {
      console.log('Listening on http://127.0.0.1:' + port + '/sentiment');
    });
    return;
  }

  const data = await snapshot();
  if (values.out) {
    await writeFile(values.out, JSON.stringify(data, null, 2) + '\n');
  }
  if (values.csv) {
    const quote = (value: string | number | null) =>
      '"' + String(value ?? '').replaceAll('"', '""') + '"';
    const rows: (string | number | null)[][] = [
      [
        'capturedAt',
        'exchange',
        'asset',
        'symbol',
        'quote',
        'market',
        'price',
        'change24hPercent',
        'rangePosition',
        'direction',
        'score',
      ],
      ...data.readings.map((r) => [
        data.capturedAt,
        r.exchange,
        r.asset,
        r.symbol,
        r.quote,
        r.market,
        r.price,
        r.change24hPercent,
        r.rangePosition,
        r.direction,
        r.score,
      ]),
    ];
    await writeFile(
      values.csv,
      rows.map((row) => row.map(quote).join(',')).join('\n') + '\n',
    );
  }
  console.log(JSON.stringify(data, null, 2));
  if (data.overall.score === null) process.exitCode = 1;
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

main().catch((error: unknown) => {
  console.error(errorMessage(error));
  process.exitCode = 1;
});
