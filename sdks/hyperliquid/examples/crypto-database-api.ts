import { existsSync, openSync, closeSync, linkSync, unlinkSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve, basename, dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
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
type SQLValue = null | number | string;
type Row = Record<string, SQLValue>;
type Network = 'mainnet' | 'testnet';

interface Issue {
  exchange: Exchange;
  asset: string | null;
  kind: 'error' | 'missing';
  message: string;
}

interface Collection {
  key: string;
  startedAt: number;
  finishedAt: number;
  tickers: (Ticker & { collectedAt: number })[];
  issues: Issue[];
}

interface Archive {
  format: 'siebly-crypto-database';
  version: 1;
  network: Network;
  collections: Collection[];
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
    clearTimeout(timer);
  }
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

function integer(
  value: string,
  name: string,
  min: number,
  max: number,
): number {
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < min || n > max) {
    throw new Error(name + ' must be an integer from ' + min + ' to ' + max);
  }
  return n;
}

function assetName(value: string): string {
  const v = value.trim();
  const result = /^k[A-Z0-9]+$/.test(v) ? v : v.toUpperCase();
  if (!/^[A-Za-z0-9]{1,20}$/.test(result)) {
    throw new Error('Assets must be tickers such as BTC,ETH');
  }
  return result;
}

function parseAssets(value: string): string[] {
  const result = [...new Set(value.split(',').map(assetName))];
  if (result.length > 20) throw new Error('Use at most 20 assets');
  return result;
}

function parseExchanges(value: string): Exchange[] {
  return [
    ...new Set(
      value.split(',').map((item) => {
        const v = item.trim().toLowerCase();
        if (!isExchange(v)) throw new Error('Unknown exchange: ' + v);
        return v;
      }),
    ),
  ];
}

function time(value: string, name: string): number {
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
  const iso =
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(
      value,
    );
  const n = Date.parse(value);
  if ((!dateOnly && !iso) || !Number.isFinite(n)) {
    throw new Error(
      name + ' must be an ISO date or a timestamp with a time zone',
    );
  }
  const day = new Date(value.slice(0, 10));
  if (day.toISOString().slice(0, 10) !== value.slice(0, 10)) {
    throw new Error(name + ' is not a valid date');
  }
  return n;
}

function rows(db: DatabaseSync, sql: string, params: SQLValue[] = []): Row[] {
  return db.prepare(sql).all(...params) as Row[];
}

function transaction<T>(db: DatabaseSync, action: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = action();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function openDatabase(
  file: string,
  create: boolean,
  requestedNetwork?: Network,
): { db: DatabaseSync; network: Network } {
  if (create) {
    try {
      closeSync(openSync(file, 'wx', 0o600));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  } else if (!existsSync(file)) {
    throw new Error('Database does not exist: ' + file);
  }
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');
    const tables = rows(
      db,
      "SELECT name FROM sqlite_master WHERE type = 'table'",
    );
    if (tables.length === 0 && create) {
      transaction(db, () => {
        db.exec(
          'CREATE TABLE metadata (name TEXT PRIMARY KEY, value TEXT NOT NULL);' +
            'CREATE TABLE collections (' +
            'id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL UNIQUE, ' +
            'started_at INTEGER NOT NULL, finished_at INTEGER NOT NULL);' +
            'CREATE TABLE tickers (' +
            'collection_id INTEGER NOT NULL REFERENCES collections(id) ON DELETE CASCADE, ' +
            'exchange TEXT NOT NULL, asset TEXT NOT NULL, symbol TEXT NOT NULL, ' +
            'quote TEXT NOT NULL, market TEXT NOT NULL, collected_at INTEGER NOT NULL, ' +
            'price REAL NOT NULL CHECK (price > 0), change_24h_percent REAL, ' +
            'high_24h REAL, low_24h REAL, volume_24h REAL, quote_volume_24h REAL, ' +
            'PRIMARY KEY (collection_id, exchange, asset));' +
            'CREATE INDEX tickers_lookup ON tickers(asset, exchange, collected_at);' +
            'CREATE INDEX tickers_time ON tickers(collected_at);' +
            'CREATE TABLE issues (' +
            'collection_id INTEGER NOT NULL REFERENCES collections(id) ON DELETE CASCADE, ' +
            'exchange TEXT NOT NULL, asset TEXT, ' +
            "kind TEXT NOT NULL CHECK (kind IN ('error', 'missing')), message TEXT NOT NULL);" +
            'CREATE INDEX issues_collection ON issues(collection_id);' +
            'PRAGMA user_version = 1;',
        );
        const insert = db.prepare(
          'INSERT INTO metadata(name, value) VALUES (?, ?)',
        );
        insert.run('format', 'siebly-crypto-database');
        insert.run('network', requestedNetwork ?? 'mainnet');
      });
    }
    if (
      !tables.some((t) => t.name === 'metadata') &&
      rows(
        db,
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'metadata'",
      ).length === 0
    ) {
      throw new Error(
        'This file is not a crypto database created by this program',
      );
    }
    const metadata = Object.fromEntries(
      rows(db, 'SELECT name, value FROM metadata').map((r) => [
        r.name,
        r.value,
      ]),
    );
    if (
      metadata.format !== 'siebly-crypto-database' ||
      (metadata.network !== 'mainnet' && metadata.network !== 'testnet') ||
      rows(db, 'PRAGMA user_version')[0]?.user_version !== 1
    ) {
      throw new Error('Unsupported crypto database format');
    }
    const network = metadata.network;
    if (requestedNetwork && network !== requestedNetwork) {
      throw new Error(
        'Database network is ' + network + ', not ' + requestedNetwork,
      );
    }
    db.exec('PRAGMA journal_mode = WAL;');
    return { db, network };
  } catch (error) {
    db.close();
    throw error;
  }
}

export async function collect(
  assets: string[],
  exchanges: Exchange[],
  network: Network,
  fetcher: typeof fetchTickers = fetchTickers,
): Promise<Collection> {
  if (network === 'testnet' && exchanges.some((e) => e !== 'hyperliquid')) {
    throw new Error('Testnet collection supports only Hyperliquid');
  }
  hyperliquidTestnet = network === 'testnet';
  const startedAt = Date.now();
  const tickers: Collection['tickers'] = [];
  const issues: Issue[] = [];
  const results = await Promise.all(
    exchanges.map(async (exchange) => {
      try {
        const data = await withTimeout(fetcher(exchange, assets), 20_000);
        return { exchange, data, collectedAt: Date.now() };
      } catch (error) {
        return { exchange, error: errorMessage(error) };
      }
    }),
  );
  for (const result of results) {
    if ('error' in result && result.error !== undefined) {
      issues.push({
        exchange: result.exchange,
        asset: null,
        kind: 'error',
        message: result.error,
      });
    } else if ('data' in result && result.data) {
      for (const ticker of result.data.tickers) {
        tickers.push({ ...ticker, collectedAt: result.collectedAt });
      }
      for (const asset of result.data.missing) {
        issues.push({
          exchange: result.exchange,
          asset,
          kind: 'missing',
          message: 'No valid price returned',
        });
      }
    }
  }
  return {
    key: randomUUID(),
    startedAt,
    finishedAt: Date.now(),
    tickers,
    issues,
  };
}

function saveCollections(db: DatabaseSync, collections: Collection[]) {
  let inserted = 0;
  let skipped = 0;
  let tickerCount = 0;
  transaction(db, () => {
    const exists = db.prepare('SELECT id FROM collections WHERE key = ?');
    const addCollection = db.prepare(
      'INSERT INTO collections(key, started_at, finished_at) VALUES (?, ?, ?)',
    );
    const addTicker = db.prepare(
      'INSERT INTO tickers(collection_id, exchange, asset, symbol, quote, market, ' +
        'collected_at, price, change_24h_percent, high_24h, low_24h, volume_24h, ' +
        'quote_volume_24h) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    const addIssue = db.prepare(
      'INSERT INTO issues(collection_id, exchange, asset, kind, message) VALUES (?, ?, ?, ?, ?)',
    );
    for (const c of collections) {
      if (exists.get(c.key)) {
        skipped++;
        continue;
      }
      const id = addCollection.run(
        c.key,
        c.startedAt,
        c.finishedAt,
      ).lastInsertRowid;
      for (const t of c.tickers) {
        addTicker.run(
          id,
          t.exchange,
          t.asset,
          t.symbol,
          t.quote,
          t.market,
          t.collectedAt,
          t.price,
          t.change24hPercent,
          t.high24h,
          t.low24h,
          t.volume24h,
          t.quoteVolume24h,
        );
        tickerCount++;
      }
      for (const issue of c.issues) {
        addIssue.run(
          id,
          issue.exchange,
          issue.asset,
          issue.kind,
          issue.message,
        );
      }
      inserted++;
    }
  });
  return { inserted, skipped, tickerCount };
}

interface Options {
  [key: string]: string | undefined;
}

function filterSql(o: Options): { sql: string; params: SQLValue[] } {
  const conditions: string[] = [];
  const params: SQLValue[] = [];
  if (o.assets !== undefined) {
    const assets = parseAssets(o.assets);
    conditions.push('t.asset IN (' + assets.map(() => '?').join(',') + ')');
    params.push(...assets);
  }
  if (o.exchanges !== undefined) {
    const exchanges = parseExchanges(o.exchanges);
    conditions.push(
      't.exchange IN (' + exchanges.map(() => '?').join(',') + ')',
    );
    params.push(...exchanges);
  }
  const from = o.from === undefined ? undefined : time(o.from, 'from');
  const to = o.to === undefined ? undefined : time(o.to, 'to');
  if (from !== undefined && to !== undefined && from >= to) {
    throw new Error('from must be earlier than to');
  }
  if (from !== undefined) {
    conditions.push('t.collected_at >= ?');
    params.push(from);
  }
  if (to !== undefined) {
    conditions.push('t.collected_at < ?');
    params.push(to);
  }
  return {
    sql: conditions.length ? ' WHERE ' + conditions.join(' AND ') : '',
    params,
  };
}

const TICKERS =
  'SELECT t.*, c.key AS collection_key FROM tickers t ' +
  'JOIN collections c ON c.id = t.collection_id';

function page(o: Options) {
  return {
    limit: integer(o.limit ?? '100', 'limit', 1, 10000),
    offset: integer(o.offset ?? '0', 'offset', 0, 1000000000),
  };
}

function isoRow(row: Row): Row {
  const result = { ...row };
  for (const key of [
    'collected_at',
    'bucket_start',
    'started_at',
    'finished_at',
  ]) {
    const value = result[key];
    if (typeof value === 'number') {
      result[key + '_utc'] = new Date(value).toISOString();
    }
  }
  return result;
}

export function queryData(
  db: DatabaseSync,
  command: string,
  o: Options = {},
): Row[] {
  const { limit, offset } = page(o);
  const allowed: Record<string, string[]> = {
    query: ['assets', 'exchanges', 'from', 'to', 'limit', 'offset'],
    latest: ['assets', 'exchanges', 'at', 'limit', 'offset'],
    summary: ['assets', 'exchanges', 'from', 'to', 'bucket', 'limit', 'offset'],
    collections: ['from', 'to', 'limit', 'offset'],
    stats: [],
  };
  const names = allowed[command];
  if (!names) throw new Error('Unknown query: ' + command);
  for (const key of Object.keys(o)) {
    if (!names.includes(key))
      throw new Error('Unsupported option for ' + command + ': ' + key);
  }
  if (command === 'stats') {
    return rows(
      db,
      'SELECT exchange, market, quote, COUNT(*) AS ticker_count, ' +
        'COUNT(DISTINCT asset) AS asset_count, MIN(collected_at) AS first_collected_at, ' +
        'MAX(collected_at) AS last_collected_at FROM tickers ' +
        'GROUP BY exchange, market, quote ORDER BY ' +
        "CASE exchange WHEN 'hyperliquid' THEN 0 ELSE 1 END, exchange",
    );
  }
  if (command === 'collections') {
    const conditions: string[] = [];
    const params: SQLValue[] = [];
    const from = o.from === undefined ? undefined : time(o.from, 'from');
    const to = o.to === undefined ? undefined : time(o.to, 'to');
    if (from !== undefined && to !== undefined && from >= to) {
      throw new Error('from must be earlier than to');
    }
    if (from !== undefined) {
      conditions.push('c.started_at >= ?');
      params.push(from);
    }
    if (to !== undefined) {
      conditions.push('c.started_at < ?');
      params.push(to);
    }
    return rows(
      db,
      'SELECT c.*, ' +
        '(SELECT COUNT(*) FROM tickers t WHERE t.collection_id = c.id) AS ticker_count, ' +
        "(SELECT COUNT(*) FROM issues i WHERE i.collection_id = c.id AND i.kind = 'error') AS errors, " +
        "(SELECT COUNT(*) FROM issues i WHERE i.collection_id = c.id AND i.kind = 'missing') AS missing, " +
        '(SELECT json_group_array(json_object(' +
        "'exchange', i.exchange, 'asset', i.asset, 'kind', i.kind, 'message', i.message)) " +
        'FROM issues i WHERE i.collection_id = c.id) AS issues ' +
        'FROM collections c' +
        (conditions.length ? ' WHERE ' + conditions.join(' AND ') : '') +
        ' ORDER BY c.started_at DESC, c.id DESC LIMIT ? OFFSET ?',
      [...params, limit, offset],
    ).map(isoRow);
  }
  if (command === 'latest') {
    const { at, ...rest } = o;
    const f = filterSql(rest);
    const cutoff = at === undefined ? undefined : time(at, 'at');
    const where =
      cutoff === undefined
        ? f.sql
        : (f.sql ? f.sql + ' AND ' : ' WHERE ') + 't.collected_at <= ?';
    return rows(
      db,
      'SELECT * FROM (SELECT t.*, c.key AS collection_key, ' +
        'ROW_NUMBER() OVER (PARTITION BY t.exchange, t.asset ' +
        'ORDER BY t.collected_at DESC, t.collection_id DESC) AS position ' +
        'FROM tickers t JOIN collections c ON c.id = t.collection_id' +
        where +
        ') WHERE position = 1 ORDER BY asset, ' +
        "CASE exchange WHEN 'hyperliquid' THEN 0 ELSE 1 END, exchange LIMIT ? OFFSET ?",
      [...f.params, ...(cutoff === undefined ? [] : [cutoff]), limit, offset],
    ).map((row) => {
      const result = { ...row };
      delete result.position;
      return isoRow(result);
    });
  }
  const f = filterSql(o);
  if (command === 'query') {
    return rows(
      db,
      TICKERS +
        f.sql +
        ' ORDER BY t.collected_at ASC, t.collection_id ASC, t.asset ASC, t.exchange ASC ' +
        'LIMIT ? OFFSET ?',
      [...f.params, limit, offset],
    ).map(isoRow);
  }
  const buckets: Record<string, number> = {
    '1m': 60000,
    '5m': 300000,
    '15m': 900000,
    '1h': 3600000,
    '1d': 86400000,
  };
  const bucketName = o.bucket ?? '1h';
  const bucket = Object.prototype.hasOwnProperty.call(buckets, bucketName)
    ? buckets[bucketName]
    : undefined;
  if (!bucket) throw new Error('bucket must be 1m, 5m, 15m, 1h or 1d');
  return rows(
    db,
    'WITH filtered AS (SELECT t.*, (t.collected_at - (t.collected_at % ?)) AS bucket_start ' +
      'FROM tickers t' +
      f.sql +
      '), numbered AS (' +
      'SELECT *, FIRST_VALUE(price) OVER (PARTITION BY exchange, asset, bucket_start ' +
      'ORDER BY collected_at ASC, collection_id ASC) AS open_price, ' +
      'FIRST_VALUE(price) OVER (PARTITION BY exchange, asset, bucket_start ' +
      'ORDER BY collected_at DESC, collection_id DESC) AS close_price FROM filtered) ' +
      'SELECT bucket_start, exchange, asset, symbol, market, quote, ' +
      'COUNT(*) AS samples, open_price, MAX(price) AS high, MIN(price) AS low, ' +
      'close_price, AVG(price) AS average FROM numbered ' +
      'GROUP BY bucket_start, exchange, asset, symbol, market, quote ' +
      'ORDER BY bucket_start, asset, ' +
      "CASE exchange WHEN 'hyperliquid' THEN 0 ELSE 1 END, exchange LIMIT ? OFFSET ?",
    [bucket, ...f.params, limit, offset],
  ).map(isoRow);
}

function csv(data: Row[]): string {
  if (!data.length) return '';
  const keys = Object.keys(data[0] ?? {});
  const cell = (v: SQLValue | undefined): string => {
    if (v === null || v === undefined) return '';
    let s = String(v);
    if (typeof v === 'string' && /^[\s]*[=+@-]/.test(s)) s = "'" + s;
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  return (
    [
      keys.join(','),
      ...data.map((r) => keys.map((k) => cell(r[k])).join(',')),
    ].join('\n') + '\n'
  );
}

function nullable(value: SQLValue | undefined): number | null {
  return value === null || value === undefined ? null : Number(value);
}

export function exportArchive(db: DatabaseSync, network: Network): Archive {
  db.exec('BEGIN');
  try {
    const collections = rows(
      db,
      'SELECT * FROM collections ORDER BY started_at, id',
    );
    const byId = new Map<number, Collection>();
    for (const c of collections) {
      byId.set(Number(c.id), {
        key: String(c.key),
        startedAt: Number(c.started_at),
        finishedAt: Number(c.finished_at),
        tickers: [],
        issues: [],
      });
    }
    for (const raw of db
      .prepare('SELECT * FROM tickers ORDER BY collection_id')
      .iterate()) {
      const t = raw as Row;
      byId.get(Number(t.collection_id))?.tickers.push({
        exchange: String(t.exchange) as Exchange,
        asset: String(t.asset),
        symbol: String(t.symbol),
        quote: String(t.quote) as Ticker['quote'],
        market: String(t.market) as Ticker['market'],
        collectedAt: Number(t.collected_at),
        price: Number(t.price),
        change24hPercent: nullable(t.change_24h_percent),
        high24h: nullable(t.high_24h),
        low24h: nullable(t.low_24h),
        volume24h: nullable(t.volume_24h),
        quoteVolume24h: nullable(t.quote_volume_24h),
      });
    }
    for (const raw of db
      .prepare('SELECT * FROM issues ORDER BY collection_id')
      .iterate()) {
      const i = raw as Row;
      byId.get(Number(i.collection_id))?.issues.push({
        exchange: String(i.exchange) as Exchange,
        asset: i.asset === null ? null : String(i.asset),
        kind: i.kind as Issue['kind'],
        message: String(i.message),
      });
    }
    db.exec('COMMIT');
    return {
      format: 'siebly-crypto-database',
      version: 1,
      network,
      collections: [...byId.values()],
    };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Invalid archive: expected an object');
  }
  return value as Record<string, unknown>;
}

function text(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error('Invalid archive: expected a non-empty string');
  }
  return value;
}

function timestamp(value: unknown): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > 8640000000000000
  ) {
    throw new Error('Invalid archive timestamp');
  }
  return value;
}

function optionalNumber(value: unknown): number | null {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error('Invalid archive number');
  }
  return value;
}

function archiveExchange(value: unknown, network: Network): Exchange {
  const e = text(value);
  if (!isExchange(e) || (network === 'testnet' && e !== 'hyperliquid')) {
    throw new Error('Invalid archive exchange: ' + e);
  }
  return e;
}

function list(value: unknown): unknown[] {
  if (!Array.isArray(value))
    throw new Error('Invalid archive: expected an array');
  return value;
}

export function importArchive(
  db: DatabaseSync,
  network: Network,
  input: unknown,
) {
  const a = object(input);
  if (a.format !== 'siebly-crypto-database' || a.version !== 1) {
    throw new Error('Unsupported archive format');
  }
  if (a.network !== network)
    throw new Error('Archive network does not match the database');
  const collections: Collection[] = list(a.collections).map((raw) => {
    const c = object(raw);
    const startedAt = timestamp(c.startedAt);
    const finishedAt = timestamp(c.finishedAt);
    if (finishedAt < startedAt)
      throw new Error('Invalid archive collection times');
    const seen = new Set<string>();
    const tickers = list(c.tickers).map((rawTicker) => {
      const t = object(rawTicker);
      const exchange = archiveExchange(t.exchange, network);
      const asset = text(t.asset);
      if (assetName(asset) !== asset) throw new Error('Invalid archive asset');
      const identity = exchange + ':' + asset;
      if (seen.has(identity))
        throw new Error('Duplicate ticker in archive collection');
      seen.add(identity);
      const price = t.price;
      if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) {
        throw new Error('Invalid archive price');
      }
      if (t.quote !== 'USD' && t.quote !== 'USDC' && t.quote !== 'USDT') {
        throw new Error('Invalid archive quote currency');
      }
      if (t.market !== 'spot' && t.market !== 'perpetual') {
        throw new Error('Invalid archive market');
      }
      const quote: Ticker['quote'] = t.quote;
      const market: Ticker['market'] = t.market;
      return {
        exchange,
        asset,
        symbol: text(t.symbol),
        quote,
        market,
        collectedAt: timestamp(t.collectedAt),
        price,
        change24hPercent: optionalNumber(t.change24hPercent),
        high24h: optionalNumber(t.high24h),
        low24h: optionalNumber(t.low24h),
        volume24h: optionalNumber(t.volume24h),
        quoteVolume24h: optionalNumber(t.quoteVolume24h),
      };
    });
    const issues = list(c.issues).map((rawIssue): Issue => {
      const i = object(rawIssue);
      const kind = i.kind;
      if (kind !== 'error' && kind !== 'missing')
        throw new Error('Invalid archive issue');
      return {
        exchange: archiveExchange(i.exchange, network),
        asset: i.asset === null ? null : text(i.asset),
        kind,
        message: typeof i.message === 'string' ? i.message : text(i.message),
      };
    });
    return { key: text(c.key), startedAt, finishedAt, tickers, issues };
  });
  return saveCollections(db, collections);
}

export function prune(db: DatabaseSync, before: number, confirm: boolean) {
  return transaction(db, () => {
    const count = rows(
      db,
      'SELECT (SELECT COUNT(*) FROM collections WHERE finished_at < ?) AS collections, ' +
        '(SELECT COUNT(*) FROM tickers t JOIN collections c ON c.id = t.collection_id ' +
        'WHERE c.finished_at < ?) AS tickers',
      [before, before],
    )[0];
    if (confirm)
      db.prepare('DELETE FROM collections WHERE finished_at < ?').run(before);
    return { ...count, deleted: confirm };
  });
}

export function createApi(db: DatabaseSync, network: Network, port: number) {
  return createServer((req, res) => {
    const send = (
      status: number,
      body: unknown,
      type = 'application/json; charset=utf-8',
    ) => {
      res.writeHead(status, {
        'Content-Type': type,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(typeof body === 'string' ? body : JSON.stringify(body, null, 2));
    };
    const address = req.socket.localPort ?? port;
    const host = req.headers.host;
    if (host !== '127.0.0.1:' + address && host !== 'localhost:' + address) {
      send(403, { error: 'Use the local server address' });
      return;
    }
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      send(405, { error: 'Only GET is supported' });
      return;
    }
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1:' + address);
      if (url.pathname === '/') {
        send(200, {
          network,
          endpoints: ['query', 'latest', 'summary', 'collections', 'stats'].map(
            (name) => '/api/' + name,
          ),
        });
        return;
      }
      const command = url.pathname.startsWith('/api/')
        ? url.pathname.slice(5)
        : '';
      if (
        !['query', 'latest', 'summary', 'collections', 'stats'].includes(
          command,
        )
      ) {
        send(404, { error: 'Not found' });
        return;
      }
      const o: Options = {};
      for (const [key, value] of url.searchParams) {
        if (Object.prototype.hasOwnProperty.call(o, key)) {
          throw new Error('Duplicate parameter: ' + key);
        }
        Object.defineProperty(o, key, {
          value,
          enumerable: true,
          configurable: true,
          writable: true,
        });
      }
      const format = o.format ?? 'json';
      delete o.format;
      if (format !== 'json' && format !== 'csv')
        throw new Error('format must be json or csv');
      const data = queryData(db, command, o);
      if (format === 'csv') send(200, csv(data), 'text/csv; charset=utf-8');
      else send(200, { network, data, ...page(o) });
    } catch (error) {
      send(400, { error: errorMessage(error) });
    }
  });
}

function print(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      db: { type: 'string', default: 'crypto.db' },
      assets: { type: 'string' },
      exchanges: { type: 'string' },
      testnet: { type: 'boolean', default: false },
      interval: { type: 'string' },
      rounds: { type: 'string' },
      from: { type: 'string' },
      to: { type: 'string' },
      at: { type: 'string' },
      bucket: { type: 'string' },
      limit: { type: 'string' },
      offset: { type: 'string' },
      out: { type: 'string' },
      input: { type: 'string' },
      format: { type: 'string' },
      view: { type: 'string' },
      before: { type: 'string' },
      confirm: { type: 'boolean', default: false },
      port: { type: 'string' },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help) {
    console.log(
      'Usage: node crypto-database-api.mts <collect|query|latest|summary|collections|' +
        'stats|export|import|prune|backup|serve> [--db crypto.db] [options]',
    );
    return;
  }
  if (positionals.length > 1) throw new Error('Use one command');
  const command = positionals[0] ?? 'collect';
  const queryOptions = ['assets', 'exchanges', 'from', 'to', 'limit', 'offset'];
  const allowed: Record<string, string[]> = {
    collect: ['assets', 'exchanges', 'testnet', 'interval', 'rounds'],
    query: queryOptions,
    latest: ['assets', 'exchanges', 'at', 'limit', 'offset'],
    summary: [...queryOptions, 'bucket'],
    collections: ['from', 'to', 'limit', 'offset'],
    stats: [],
    export: [...queryOptions, 'at', 'bucket', 'out', 'format', 'view'],
    import: ['input', 'testnet'],
    prune: ['before', 'confirm'],
    backup: ['out'],
    serve: ['port'],
  };
  if (!Object.prototype.hasOwnProperty.call(allowed, command)) {
    throw new Error('Unknown command: ' + command);
  }
  const opts: Record<string, string | boolean | undefined> = values;
  for (const key of Object.keys(opts)) {
    if (key === 'db' || key === 'help') continue;
    if (
      opts[key] !== undefined &&
      !(key === 'testnet' && opts[key] === false) &&
      !(key === 'confirm' && opts[key] === false) &&
      !allowed[command]?.includes(key)
    ) {
      throw new Error('Unsupported option for ' + command + ': --' + key);
    }
  }
  const get = (key: string): string | undefined => {
    const v = opts[key];
    return typeof v === 'string' ? v : undefined;
  };
  const required = (key: string): string => {
    const v = get(key);
    if (!v) throw new Error('--' + key + ' is required');
    return v;
  };
  const filters = (): Options => {
    const result: Options = {};
    for (const key of [...queryOptions, 'at', 'bucket']) {
      const v = get(key);
      if (v !== undefined) result[key] = v;
    }
    return result;
  };

  const assets = parseAssets(values.assets ?? 'BTC,ETH,SOL');
  const exchanges = parseExchanges(
    values.exchanges ?? (values.testnet ? 'hyperliquid' : EXCHANGES.join(',')),
  );
  const interval =
    values.interval === undefined
      ? undefined
      : integer(values.interval, 'interval', 10, 86400);
  const rounds =
    values.rounds === undefined
      ? interval === undefined
        ? 1
        : Infinity
      : integer(values.rounds, 'rounds', 1, 1000000);
  if (values.rounds !== undefined && interval === undefined) {
    throw new Error('--rounds requires --interval');
  }
  if (
    command === 'collect' &&
    values.testnet &&
    exchanges.some((e) => e !== 'hyperliquid')
  ) {
    throw new Error('Testnet collection supports only Hyperliquid');
  }
  const input =
    command === 'import'
      ? (JSON.parse(await readFile(required('input'), 'utf8')) as unknown)
      : undefined;
  let importNetwork: Network | undefined;
  if (command === 'import') {
    const n = object(input).network;
    if (n !== 'mainnet' && n !== 'testnet')
      throw new Error('Invalid archive network');
    importNetwork = n;
    if (values.testnet && n !== 'testnet')
      throw new Error('Archive is not from Testnet');
  }
  const { db, network } = openDatabase(
    values.db,
    command === 'collect' || command === 'import',
    command === 'collect'
      ? values.testnet
        ? 'testnet'
        : 'mainnet'
      : importNetwork,
  );
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  try {
    if (command === 'collect') {
      for (
        let round = 0;
        round < rounds && !controller.signal.aborted;
        round++
      ) {
        const collection = await collect(assets, exchanges, network);
        const saved = saveCollections(db, [collection]);
        print({
          database: resolve(values.db),
          network,
          collection: collection.key,
          ...saved,
          issues: collection.issues,
        });
        if (!collection.tickers.length) process.exitCode = 1;
        else if (collection.issues.length && process.exitCode !== 1)
          process.exitCode = 2;
        if (
          interval === undefined ||
          round + 1 >= rounds ||
          controller.signal.aborted
        )
          break;
        try {
          await sleep(interval * 1000, undefined, {
            signal: controller.signal,
          });
        } catch (error) {
          if (!controller.signal.aborted) throw error;
        }
      }
    } else if (command === 'import') {
      print(importArchive(db, network, input));
    } else if (command === 'prune') {
      print(prune(db, time(required('before'), 'before'), values.confirm));
    } else if (command === 'backup') {
      const destination = resolve(required('out'));
      if (existsSync(destination))
        throw new Error('Backup destination already exists');
      const temporary = join(
        dirname(destination),
        '.' + basename(destination) + '.' + randomUUID(),
      );
      try {
        db.prepare('VACUUM INTO ?').run(temporary);
        linkSync(temporary, destination);
      } finally {
        if (existsSync(temporary)) unlinkSync(temporary);
      }
      print({ backup: destination });
    } else if (command === 'export') {
      const out = required('out');
      const format = values.format ?? 'json';
      if (format === 'json') {
        if (Object.keys(filters()).length || values.view !== undefined) {
          throw new Error(
            'JSON exports the complete archive; omit filters or use --format csv',
          );
        }
        await writeFile(
          out,
          JSON.stringify(exportArchive(db, network), null, 2) + '\n',
          { flag: 'wx' },
        );
      } else if (format === 'csv') {
        const view = values.view ?? 'query';
        await writeFile(out, csv(queryData(db, view, filters())), {
          flag: 'wx',
        });
      } else {
        throw new Error('format must be json or csv');
      }
      print({ exported: resolve(out), format });
    } else if (command === 'serve') {
      const port = integer(values.port ?? '8787', 'port', 1, 65535);
      const server = createApi(db, network, port);
      await new Promise<void>((done, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => {
          console.log('Crypto database API: http://127.0.0.1:' + port);
        });
        controller.signal.addEventListener(
          'abort',
          () => {
            server.close(() => done());
            server.closeAllConnections();
          },
          { once: true },
        );
      });
    } else {
      print({ network, data: queryData(db, command, filters()) });
    }
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    db.close();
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

export { saveCollections };
