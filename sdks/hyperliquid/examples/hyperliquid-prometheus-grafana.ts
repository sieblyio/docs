import { writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  RestClient,
  type OrderBookResponse,
  type PerpMetaAndAssetContexts,
} from '@siebly/hyperliquid-api';

export type MetricsClient = Pick<
  RestClient,
  'getPerpAssetContexts' | 'getSpotAssetContexts' | 'getOrderBook'
>;

export interface Selection {
  perpetuals: string[];
  hip3Dexs: string[];
  spot: string[];
  books: string[];
  limit: number;
}

export interface MarketMetric {
  marketType: 'perpetual' | 'hip3' | 'spot';
  dex: string;
  coin: string;
  symbol: string;
  quote: string;
  markPrice: number | null;
  oraclePrice: number | null;
  midPrice: number | null;
  change24hRatio: number | null;
  volume24hQuote: number | null;
  openInterest: number | null;
  openInterestQuote: number | null;
  fundingRate: number | null;
}

export interface BookMetric {
  coin: string;
  time: number;
  bestBid: number | null;
  bestAsk: number | null;
  spreadBps: number | null;
  bidDepthQuote: number;
  askDepthQuote: number;
  imbalance: number | null;
}

export interface SourceState {
  source: string;
  success: boolean;
  lastSuccess: number | null;
  markets: MarketMetric[];
  books: BookMetric[];
}

export interface Snapshot {
  network: 'mainnet' | 'testnet';
  collectedAt: number;
  durationSeconds: number;
  sources: SourceState[];
  collections: number;
  errors: number;
}

export const defaultSelection: Selection = {
  perpetuals: ['BTC', 'ETH', 'SOL', 'HYPE'],
  hip3Dexs: [],
  spot: [],
  books: ['BTC'],
  limit: 10,
};

export function numeric(
  value: string | number | null | undefined,
): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function change(current: string, previous: string): number | null {
  const c = numeric(current);
  const p = numeric(previous);
  return c !== null && p !== null && p > 0 ? (c - p) / p : null;
}

export function selectMarkets(
  rows: MarketMetric[],
  wanted: string[],
  limit: number,
): MarketMetric[] {
  if (wanted.length === 1 && wanted[0] === '*') {
    return [...rows]
      .sort((a, b) => (b.volume24hQuote ?? 0) - (a.volume24hQuote ?? 0))
      .slice(0, limit);
  }
  const selected: MarketMetric[] = [];
  for (const name of wanted) {
    const row = rows.find((r) => r.coin === name || r.symbol === name);
    if (!row) throw new Error('Market not available: ' + name);
    if (!selected.includes(row)) selected.push(row);
  }
  return selected;
}

export function perpetualMarkets(
  data: PerpMetaAndAssetContexts,
  dex: string,
  quote: string,
): MarketMetric[] {
  const [meta, contexts] = data;
  if (meta.universe.length !== contexts.length) {
    throw new Error('Hyperliquid market metadata and contexts do not match.');
  }
  const rows: MarketMetric[] = [];
  meta.universe.forEach((asset, i) => {
    const ctx = contexts[i];
    if (!ctx || asset.isDelisted) return;
    const markPrice = numeric(ctx.markPx);
    const openInterest = numeric(ctx.openInterest);
    rows.push({
      marketType: dex ? 'hip3' : 'perpetual',
      dex: dex || 'main',
      coin: asset.name,
      symbol: asset.name,
      quote,
      markPrice,
      oraclePrice: numeric(ctx.oraclePx),
      midPrice: numeric(ctx.midPx),
      change24hRatio: change(ctx.markPx, ctx.prevDayPx),
      volume24hQuote: numeric(ctx.dayNtlVlm),
      openInterest,
      openInterestQuote:
        markPrice !== null && openInterest !== null
          ? markPrice * openInterest
          : null,
      fundingRate: numeric(ctx.funding),
    });
  });
  return rows;
}

export function bookMetrics(book: OrderBookResponse): BookMetric {
  const [bids, asks] = book.levels;
  const bestBid = numeric(bids[0]?.px);
  const bestAsk = numeric(asks[0]?.px);
  const depth = (levels: OrderBookResponse['levels'][number]) => {
    let total = 0;
    for (const level of levels) {
      const px = numeric(level.px);
      const sz = numeric(level.sz);
      if (px === null || sz === null)
        throw new Error('Invalid order book level.');
      total += px * sz;
    }
    return total;
  };
  const bidDepthQuote = depth(bids);
  const askDepthQuote = depth(asks);
  const total = bidDepthQuote + askDepthQuote;
  let spreadBps: number | null = null;
  if (
    bestBid !== null &&
    bestAsk !== null &&
    bestBid > 0 &&
    bestAsk >= bestBid
  ) {
    spreadBps = ((bestAsk - bestBid) / ((bestAsk + bestBid) / 2)) * 10_000;
  }
  return {
    coin: book.coin,
    time: book.time,
    bestBid,
    bestAsk,
    spreadBps,
    bidDepthQuote,
    askDepthQuote,
    imbalance: total > 0 ? (bidDepthQuote - askDepthQuote) / total : null,
  };
}

async function deadline<T>(operation: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('Hyperliquid request timed out.')),
          ms,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export class HyperliquidExporter {
  private snapshot: Snapshot | undefined;
  private pending: Promise<Snapshot> | undefined;
  private readonly sources = new Map<string, SourceState>();
  private collections = 0;
  private errors = 0;
  private readonly client: MetricsClient;
  private readonly selection: Selection;
  private readonly network: 'mainnet' | 'testnet';
  private readonly cacheMs: number;
  private readonly timeoutMs: number;

  constructor(
    client: MetricsClient,
    selection: Selection = defaultSelection,
    options: {
      network?: 'mainnet' | 'testnet';
      cacheMs?: number;
      timeoutMs?: number;
    } = {},
  ) {
    this.client = client;
    this.selection = selection;
    this.network = options.network ?? 'mainnet';
    this.cacheMs = options.cacheMs ?? 30_000;
    this.timeoutMs = options.timeoutMs ?? 10_000;
  }

  collect(): Promise<Snapshot> {
    if (this.pending) return this.pending;
    if (
      this.snapshot &&
      Date.now() - this.snapshot.collectedAt < this.cacheMs
    ) {
      return Promise.resolve(this.snapshot);
    }
    this.pending = this.refresh().finally(() => {
      this.pending = undefined;
    });
    return this.pending;
  }

  private async update(
    source: string,
    read: () => Promise<{ markets?: MarketMetric[]; books?: BookMetric[] }>,
  ): Promise<void> {
    const previous = this.sources.get(source);
    try {
      const result = await deadline(read(), this.timeoutMs);
      this.sources.set(source, {
        source,
        success: true,
        lastSuccess: Date.now(),
        markets: result.markets ?? [],
        books: result.books ?? [],
      });
    } catch (error) {
      this.errors++;
      console.error(
        source +
          ': ' +
          (error instanceof Error ? error.message : String(error)),
      );
      this.sources.set(source, {
        source,
        success: false,
        lastSuccess: previous?.lastSuccess ?? null,
        markets: [],
        books: [],
      });
    }
  }

  private async refresh(): Promise<Snapshot> {
    const started = Date.now();
    const s = this.selection;
    let spotPromise:
      | ReturnType<MetricsClient['getSpotAssetContexts']>
      | undefined;
    const getSpot = () => {
      spotPromise ??= this.client.getSpotAssetContexts();
      return spotPromise;
    };

    if (s.perpetuals.length > 0) {
      await this.update('perpetual:main', async () => {
        const data = await this.client.getPerpAssetContexts();
        return {
          markets: selectMarkets(
            perpetualMarkets(data, '', 'USDC'),
            s.perpetuals,
            s.limit,
          ),
        };
      });
    }
    for (const dex of s.hip3Dexs) {
      await this.update('hip3:' + dex, async () => {
        const [data, spot] = await Promise.all([
          this.client.getPerpAssetContexts({ dex }),
          getSpot(),
        ]);
        const token = spot[0].tokens.find(
          (t) => t.index === data[0].collateralToken,
        );
        return {
          markets: selectMarkets(
            perpetualMarkets(data, dex, token?.name ?? 'unknown'),
            ['*'],
            s.limit,
          ),
        };
      });
    }
    if (s.spot.length > 0) {
      await this.update('spot', async () => {
        const [meta, contexts] = await getSpot();
        const tokens = new Map(meta.tokens.map((t) => [t.index, t.name]));
        const contextsByCoin = new Map(contexts.map((c) => [c.coin, c]));
        const rows: MarketMetric[] = [];
        for (const pair of meta.universe) {
          const ctx = contextsByCoin.get(pair.name);
          if (!ctx) continue;
          const base = tokens.get(pair.tokens[0]) ?? String(pair.tokens[0]);
          const quote = tokens.get(pair.tokens[1]) ?? String(pair.tokens[1]);
          rows.push({
            marketType: 'spot',
            dex: 'spot',
            coin: pair.name,
            symbol: base + '/' + quote,
            quote,
            markPrice: numeric(ctx.markPx),
            oraclePrice: null,
            midPrice: numeric(ctx.midPx),
            change24hRatio: change(ctx.markPx, ctx.prevDayPx),
            volume24hQuote: numeric(ctx.dayNtlVlm),
            openInterest: null,
            openInterestQuote: null,
            fundingRate: null,
          });
        }
        return { markets: selectMarkets(rows, s.spot, s.limit) };
      });
    }
    const spotRows = this.sources.get('spot')?.markets ?? [];
    for (const name of s.books) {
      const coin = spotRows.find((r) => r.symbol === name)?.coin ?? name;
      await this.update('book:' + name, async () => {
        const book = await this.client.getOrderBook({ coin });
        return { books: [{ ...bookMetrics(book), coin: name }] };
      });
    }
    this.collections++;
    this.snapshot = {
      network: this.network,
      collectedAt: Date.now(),
      durationSeconds: (Date.now() - started) / 1000,
      sources: [...this.sources.values()],
      collections: this.collections,
      errors: this.errors,
    };
    return this.snapshot;
  }
}

type Labels = Record<string, string>;

export function escapeLabel(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\n/g, '\\n')
    .replace(/"/g, '\\"');
}

export function renderPrometheus(snapshot: Snapshot): string {
  const families = new Map<
    string,
    { help: string; type: 'gauge' | 'counter'; samples: string[] }
  >();
  const add = (
    name: string,
    help: string,
    value: number | null,
    labels: Labels = {},
    type: 'gauge' | 'counter' = 'gauge',
  ) => {
    let family = families.get(name);
    if (!family) {
      family = { help, type, samples: [] };
      families.set(name, family);
    }
    if (value === null || !Number.isFinite(value)) return;
    const all = { network: snapshot.network, ...labels };
    const text = Object.entries(all)
      .map(([k, v]) => k + '="' + escapeLabel(v) + '"')
      .join(',');
    family.samples.push(name + '{' + text + '} ' + value);
  };

  add(
    'hyperliquid_market_collection_duration_seconds',
    'Duration of the latest market data collection.',
    snapshot.durationSeconds,
  );
  add(
    'hyperliquid_market_collections_total',
    'Number of market data collections.',
    snapshot.collections,
    {},
    'counter',
  );
  add(
    'hyperliquid_market_collection_errors_total',
    'Number of failed source collections.',
    snapshot.errors,
    {},
    'counter',
  );

  for (const source of snapshot.sources) {
    const labels = { source: source.source };
    add(
      'hyperliquid_market_source_success',
      'Whether the latest collection for this source succeeded.',
      source.success ? 1 : 0,
      labels,
    );
    add(
      'hyperliquid_market_source_last_success_timestamp_seconds',
      'Unix time of the last successful collection for this source.',
      source.lastSuccess === null ? 0 : source.lastSuccess / 1000,
      labels,
    );
    for (const m of source.markets) {
      const l = {
        market_type: m.marketType,
        dex: m.dex,
        coin: m.coin,
        symbol: m.symbol,
        quote: m.quote,
      };
      add(
        'hyperliquid_mark_price',
        'Market mark price in the quote or collateral currency.',
        m.markPrice,
        l,
      );
      add(
        'hyperliquid_oracle_price',
        'Perpetual oracle price.',
        m.oraclePrice,
        l,
      );
      add('hyperliquid_mid_price', 'Market mid price.', m.midPrice, l);
      add(
        'hyperliquid_price_change_24h_ratio',
        'Mark price change from the previous day price, as a ratio.',
        m.change24hRatio,
        l,
      );
      add(
        'hyperliquid_volume_24h_quote',
        'Rolling 24 hour notional trading volume in quote or collateral currency.',
        m.volume24hQuote,
        l,
      );
      add(
        'hyperliquid_open_interest',
        'Perpetual open interest in base asset units.',
        m.openInterest,
        l,
      );
      add(
        'hyperliquid_open_interest_quote',
        'Open interest multiplied by mark price.',
        m.openInterestQuote,
        l,
      );
      add(
        'hyperliquid_funding_rate',
        'Hourly perpetual funding rate, as a ratio.',
        m.fundingRate,
        l,
      );
    }
    for (const b of source.books) {
      const l = { coin: b.coin };
      add(
        'hyperliquid_orderbook_timestamp_seconds',
        'Unix time of the order book snapshot.',
        b.time / 1000,
        l,
      );
      add('hyperliquid_orderbook_best_bid', 'Best bid price.', b.bestBid, l);
      add('hyperliquid_orderbook_best_ask', 'Best ask price.', b.bestAsk, l);
      add(
        'hyperliquid_orderbook_spread_bps',
        'Bid and ask spread in basis points.',
        b.spreadBps,
        l,
      );
      const depth = 'hyperliquid_orderbook_depth_quote';
      const help = 'Notional depth of the returned order book levels.';
      add(depth, help, b.bidDepthQuote, { ...l, side: 'bid' });
      add(depth, help, b.askDepthQuote, { ...l, side: 'ask' });
      add(
        'hyperliquid_orderbook_imbalance',
        'Difference between bid and ask depth divided by total returned depth.',
        b.imbalance,
        l,
      );
    }
  }
  const lines: string[] = [];
  for (const [name, family] of families) {
    if (family.samples.length === 0) continue;
    lines.push('# HELP ' + name + ' ' + family.help);
    lines.push('# TYPE ' + name + ' ' + family.type);
    lines.push(...family.samples);
  }
  return lines.join('\n') + '\n';
}

export function grafanaDashboard() {
  const queries: [string, string, string][] = [
    ['Mark prices', 'hyperliquid_mark_price', 'short'],
    ['Open interest value', 'hyperliquid_open_interest_quote', 'short'],
    ['Hourly funding rate', 'hyperliquid_funding_rate', 'percentunit'],
    ['24 hour trading volume', 'hyperliquid_volume_24h_quote', 'short'],
    ['Order book spread', 'hyperliquid_orderbook_spread_bps', 'none'],
    ['Order book imbalance', 'hyperliquid_orderbook_imbalance', 'none'],
    ['Collection success', 'hyperliquid_market_source_success', 'none'],
  ];
  const datasource = { type: 'prometheus', uid: '$' + '{datasource}' };
  return {
    title: 'Hyperliquid market data',
    uid: 'siebly-hyperliquid-market',
    tags: ['hyperliquid', 'siebly'],
    timezone: 'browser',
    schemaVersion: 39,
    version: 1,
    refresh: '1m',
    time: { from: 'now-6h', to: 'now' },
    templating: {
      list: [
        {
          name: 'datasource',
          label: 'Prometheus',
          type: 'datasource',
          query: 'prometheus',
          refresh: 1,
        },
      ],
    },
    panels: queries.map(([title, expr, unit], i) => {
      const health = expr === 'hyperliquid_market_source_success';
      const book = expr.startsWith('hyperliquid_orderbook');
      return {
        id: i + 1,
        title,
        type: 'timeseries',
        datasource,
        gridPos: { h: 8, w: 12, x: (i % 2) * 12, y: Math.floor(i / 2) * 8 },
        fieldConfig: { defaults: { unit }, overrides: [] },
        targets: [
          {
            refId: 'A',
            datasource,
            expr,
            legendFormat: health
              ? '{{source}} ({{network}})'
              : book
                ? '{{coin}} ({{network}})'
                : '{{symbol}} {{quote}} ({{dex}}, {{network}})',
            range: true,
          },
        ],
      };
    }),
  };
}

function authorised(header: string | undefined, token: string): boolean {
  const hash = (v: string) => createHash('sha256').update(v).digest();
  return timingSafeEqual(hash(header ?? ''), hash('Bearer ' + token));
}

export function createMetricsServer(
  exporter: HyperliquidExporter,
  token?: string,
): Server {
  const server = createServer(async (req, res) => {
    const send = (status: number, type: string, body: string) => {
      res.writeHead(status, {
        'Content-Type': type,
        'Cache-Control': 'no-store',
      });
      res.end(req.method === 'HEAD' ? undefined : body);
    };
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.setHeader('Allow', 'GET, HEAD');
        send(405, 'text/plain', 'Method not allowed\n');
        return;
      }
      const path = new URL(req.url ?? '/', 'http://localhost').pathname;
      if (path === '/live') {
        send(200, 'text/plain', 'ok\n');
        return;
      }
      if (!['/metrics', '/snapshot', '/health'].includes(path)) {
        send(404, 'text/plain', 'Not found\n');
        return;
      }
      if (token && !authorised(req.headers.authorization, token)) {
        res.setHeader('WWW-Authenticate', 'Bearer');
        send(401, 'text/plain', 'Unauthorised\n');
        return;
      }
      const snapshot = await exporter.collect();
      if (path === '/metrics') {
        send(
          200,
          'text/plain; version=0.0.4; charset=utf-8',
          renderPrometheus(snapshot),
        );
      } else if (path === '/snapshot') {
        send(200, 'application/json', JSON.stringify(snapshot, null, 2) + '\n');
      } else {
        const ok = snapshot.sources.every((s) => s.success);
        send(
          ok ? 200 : 503,
          'application/json',
          JSON.stringify({
            status: ok ? 'ok' : 'degraded',
            failedSources: snapshot.sources
              .filter((s) => !s.success)
              .map((s) => s.source),
          }) + '\n',
        );
      }
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      send(500, 'text/plain', 'Collection failed\n');
    }
  });
  server.requestTimeout = 120_000;
  return server;
}

export function parseList(
  value: string | undefined,
  fallback: string[],
): string[] {
  if (value === undefined) return [...fallback];
  if (value.trim() === '') return [];
  const items = [...new Set(value.split(',').map((v) => v.trim()))];
  if (items.some((v) => !v || v.length > 80)) {
    throw new Error('Use a comma-separated list of market names.');
  }
  if (items.includes('*') && items.length !== 1) {
    throw new Error('Use * on its own to select the highest volume markets.');
  }
  return items;
}

function integer(
  value: string,
  name: string,
  min: number,
  max: number,
): number {
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isInteger(n) || n < min || n > max) {
    throw new Error(
      name + ' must be an integer from ' + min + ' to ' + max + '.',
    );
  }
  return n;
}

export async function main(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      perpetuals: { type: 'string' },
      hip3: { type: 'string' },
      spot: { type: 'string' },
      books: { type: 'string' },
      limit: { type: 'string', default: '10' },
      port: { type: 'string', default: '9108' },
      host: { type: 'string', default: '127.0.0.1' },
      cache: { type: 'string', default: '30' },
      testnet: { type: 'boolean', default: false },
      once: { type: 'boolean', default: false },
      format: { type: 'string', default: 'prometheus' },
      grafana: { type: 'string' },
    },
    strict: true,
  });
  if (values.grafana) {
    await writeFile(
      values.grafana,
      JSON.stringify(grafanaDashboard(), null, 2) + '\n',
      { flag: 'wx' },
    );
    console.log('Wrote ' + values.grafana);
    return;
  }
  const selection: Selection = {
    perpetuals: parseList(values.perpetuals, defaultSelection.perpetuals),
    hip3Dexs: parseList(values.hip3, []),
    spot: parseList(values.spot, defaultSelection.spot),
    books: parseList(values.books, defaultSelection.books),
    limit: integer(values.limit, '--limit', 1, 100),
  };
  if (selection.hip3Dexs.includes('*')) {
    throw new Error('Specify HIP-3 DEX names with --hip3.');
  }
  if (
    selection.perpetuals.length > 100 ||
    selection.spot.length > 100 ||
    selection.hip3Dexs.length > 10 ||
    selection.books.length > 10 ||
    selection.books.includes('*')
  ) {
    throw new Error(
      'Select at most 100 markets per list, 10 HIP-3 DEXs and 10 named order books.',
    );
  }
  if (
    !selection.perpetuals.length &&
    !selection.hip3Dexs.length &&
    !selection.spot.length &&
    !selection.books.length
  ) {
    throw new Error('Select at least one market.');
  }
  const exporter = new HyperliquidExporter(
    new RestClient({ testnet: values.testnet }),
    selection,
    {
      network: values.testnet ? 'testnet' : 'mainnet',
      cacheMs: integer(values.cache, '--cache', 5, 3600) * 1000,
    },
  );
  if (values.format !== 'prometheus' && values.format !== 'json') {
    throw new Error('--format must be prometheus or json.');
  }
  if (values.once) {
    const snapshot = await exporter.collect();
    process.stdout.write(
      values.format === 'json'
        ? JSON.stringify(snapshot, null, 2) + '\n'
        : renderPrometheus(snapshot),
    );
    if (snapshot.sources.some((s) => !s.success)) process.exitCode = 2;
    return;
  }
  const token = process.env.HYPERLIQUID_METRICS_TOKEN;
  const host = values.host;
  if (!['127.0.0.1', 'localhost', '::1'].includes(host) && !token) {
    throw new Error(
      'Set HYPERLIQUID_METRICS_TOKEN before binding to a non-loopback address.',
    );
  }
  const port = integer(values.port, '--port', 1, 65535);
  const server = createMetricsServer(exporter, token || undefined);
  server.listen(port, host, () => {
    console.error('Hyperliquid metrics listening on ' + host + ':' + port);
  });
  const stop = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
