import { writeFile } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import {
  CBAdvancedTradeClient as CoinbaseClient,
  type GetAdvTradePublicProductsRequest,
  type GetAdvTradePublicProductCandlesRequest,
  WebsocketClient as CoinbaseWebsocket,
  WS_KEY_MAP as CoinbaseKeys,
  type WsTopicRequest as CoinbaseTopicRequest,
} from 'coinbase-api';

export type Interval = '1m' | '5m' | '15m' | '1h' | '1d';
type Exchange = 'coinbase';
type Numeric = string | number | null | undefined;

export interface Level {
  price: number;
  size: number;
}

export interface MarketCandle {
  interval: Interval;
  openTime: number;
  closeTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  closed: boolean;
}

export interface MarketSnapshot {
  asset: string;
  symbol: string;
  quote: 'USD';
  receivedAt: string;
  price: number;
  high24h: number | null;
  low24h: number | null;
  volume24h: number | null;
  quoteVolume24h: number | null;
  bids: Level[];
  asks: Level[];
  spreadBps: number;
  candles: MarketCandle[];
}

export interface LivePrice {
  asset: string;
  symbol: string;
  quote: 'USD';
  price: number;
  receivedAt: string;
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

interface Book {
  symbol: string;
  quote: 'USD';
  market: 'spot';
  bids: Level[];
  asks: Level[];
}
type RawBook = Book & { time?: string | number };

const INTERVAL_MS: Record<Interval, number> = {
  '1m': 60_000,
  '5m': 300_000,
  '15m': 900_000,
  '1h': 3_600_000,

  '1d': 86_400_000,
};

interface Series {
  exchange: Exchange;
  asset: string;
  interval: Interval;
}
interface Window {
  start: number;
  end: number;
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function level(
  price: string | number | undefined,
  size: string | number | undefined,
): Level {
  const p = Number(price);
  const s = Number(size);
  if (
    price === undefined ||
    size === undefined ||
    price === '' ||
    size === '' ||
    !Number.isFinite(p) ||
    !Number.isFinite(s) ||
    p <= 0 ||
    s < 0
  ) {
    throw new Error('The exchange returned an invalid order book level');
  }
  return { price: p, size: s };
}

type Mapping<T> = Record<Interval, T>;
const COINBASE_INTERVALS: Mapping<
  GetAdvTradePublicProductCandlesRequest['granularity']
> = {
  '1m': 'ONE_MINUTE',
  '5m': 'FIVE_MINUTE',
  '15m': 'FIFTEEN_MINUTE',
  '1h': 'ONE_HOUR',
  '1d': 'ONE_DAY',
};
const sec = (ms: number): number => Math.floor(ms / 1000);

function candle(
  s: Series,
  _symbol: string,
  timestamp: number | string,
  open: number | string,
  high: number | string,
  low: number | string,
  close: number | string,
  volume: number | string,
): MarketCandle {
  const values = [timestamp, open, high, low, close, volume];
  if (
    values.some(
      (v) =>
        v === undefined ||
        v === null ||
        v === '' ||
        !Number.isFinite(Number(v)),
    )
  ) {
    throw new Error('Coinbase returned an invalid candle for ' + _symbol);
  }
  const openTime = Number(timestamp);
  const closeTime = openTime + INTERVAL_MS[s.interval];
  return {
    interval: s.interval,
    openTime,
    closeTime,
    open: Number(open),
    high: Number(high),
    low: Number(low),
    close: Number(close),
    volume: Number(volume),
    closed: closeTime < Date.now(),
  };
}

function rowsOrThrow<T>(rows: T[] | undefined | null, exchange: Exchange): T[] {
  if (!Array.isArray(rows))
    throw new Error(exchange + ' returned an invalid candle response');
  return rows;
}

export function isInterval(value: string): value is Interval {
  return Object.prototype.hasOwnProperty.call(INTERVAL_MS, value);
}

export function normaliseAssets(input: readonly string[]): string[] {
  const assets = [...new Set(input.map((a) => a.trim().toUpperCase()))];
  if (
    !assets.length ||
    assets.length > 10 ||
    assets.some((a) => !/^[A-Z0-9]{1,20}$/.test(a))
  ) {
    throw new Error('Enter between 1 and 10 asset names, such as BTC,ETH.');
  }
  return assets;
}

export function createCoinbase() {
  const rest = new CoinbaseClient();

  async function requestTicker(asset: string): Promise<RawTicker> {
    const wanted = new Map<string, string>([[asset + '-USD', asset]]);
    const result = new Map<string, RawTicker>();
    const add = (symbol: string, raw: Omit<RawTicker, 'symbol'>) => {
      const found = wanted.get(symbol);
      if (found !== undefined) result.set(found, { symbol, ...raw });
    };
    const params: GetAdvTradePublicProductsRequest = {
      product_type: 'SPOT',
      product_ids: [...wanted.keys()],
    };
    const res = await rest.getPublicProducts(params);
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

    const ticker = result.get(asset);
    if (!ticker)
      throw new Error('Coinbase returned no Spot market for ' + asset);
    return ticker;
  }

  async function requestBook(asset: string, depth = 5): Promise<RawBook> {
    const symbol = asset + '-USD';
    const { pricebook } = await rest.getPublicProductBook({
      product_id: symbol,
      limit: depth,
    });
    return {
      symbol,
      quote: 'USD',
      market: 'spot',
      time: pricebook.time,
      bids: pricebook.bids.map((l) => level(l.price, l.size)),
      asks: pricebook.asks.map((l) => level(l.price, l.size)),
    };
  }

  async function getCandles(
    asset: string,
    interval: Interval = '1h',
    count = 24,
  ): Promise<MarketCandle[]> {
    [asset] = normaliseAssets([asset]);
    if (!isInterval(interval))
      throw new Error('Unsupported candle interval: ' + interval);
    if (!Number.isInteger(count) || count < 1 || count > 100) {
      throw new Error('Candle count must be an integer from 1 to 100.');
    }
    const exchange: Exchange = 'coinbase';
    const base = asset;
    const s: Series = { exchange, asset, interval };
    const w: Window = {
      start:
        (Math.floor(Date.now() / INTERVAL_MS[interval]) - count) *
        INTERVAL_MS[interval],
      end: Date.now(),
    };
    const quote = 'USDT';
    const limit = Math.ceil((w.end - w.start) / INTERVAL_MS[interval]);
    const last = w.end - 1;
    const load = async (): Promise<MarketCandle[]> => {
      const symbol = `${base}-${quote === 'USDT' ? 'USD' : quote}`;
      const params: GetAdvTradePublicProductCandlesRequest = {
        product_id: symbol,
        start: String(sec(w.start)),
        end: String(sec(last)),
        granularity: COINBASE_INTERVALS[interval],
        limit,
      };
      const res = await rest.getPublicProductCandles(params);
      return rowsOrThrow(res.candles, exchange).map((k) =>
        candle(
          s,
          symbol,
          Number(k.start) * 1000,
          k.open,
          k.high,
          k.low,
          k.close,
          k.volume,
        ),
      );
    };
    const rows = await load();
    const unique = new Map<number, MarketCandle>();
    for (const row of rows) {
      if (row.openTime >= w.start && row.openTime < w.end)
        unique.set(row.openTime, row);
    }
    return [...unique.values()].sort((a, b) => a.openTime - b.openTime);
  }

  // #region snapshot
  async function getMarket(
    asset: string,
    interval: Interval = '1h',
  ): Promise<MarketSnapshot> {
    [asset] = normaliseAssets([asset]);
    const [ticker, book, candles] = await Promise.all([
      requestTicker(asset),
      requestBook(asset),
      getCandles(asset, interval),
    ]);
    const price = num(ticker.price);
    if (price === null || price <= 0)
      throw new Error('Coinbase returned no price for ' + asset);
    const bids = book.bids
      .filter((l) => l.size > 0)
      .sort((a, b) => b.price - a.price)
      .slice(0, 5);
    const asks = book.asks
      .filter((l) => l.size > 0)
      .sort((a, b) => a.price - b.price)
      .slice(0, 5);
    const bid = bids[0];
    const ask = asks[0];
    if (!bid || !ask)
      throw new Error('Coinbase returned an empty order book for ' + asset);
    return {
      asset,
      symbol: ticker.symbol,
      quote: 'USD',
      receivedAt: new Date().toISOString(),
      price,
      high24h: num(ticker.high),
      low24h: num(ticker.low),
      volume24h: num(ticker.volume),
      quoteVolume24h: num(ticker.quoteVolume),
      bids,
      asks,
      spreadBps:
        ((ask.price - bid.price) / ((ask.price + bid.price) / 2)) * 10_000,
      candles,
    };
  }
  // #endregion snapshot

  // #region stream
  async function openStream(
    input: readonly string[],
    onPrice: (update: LivePrice) => void,
    onStatus: (
      status: 'interrupted' | 'error',
      message: string,
    ) => void = () => {},
  ) {
    const assets = normaliseAssets(input);
    const noop = () => {};
    const coinbase = new CoinbaseWebsocket(
      {},
      { trace: noop, info: noop, error: noop },
    );
    let closed = false;
    const pending: Promise<unknown>[] = [];
    const interrupt = (_exchange: string, _reconnecting = false) => {
      if (!closed)
        onStatus(
          'interrupted',
          'Coinbase WebSocket disconnected. The SDK is reconnecting.',
        );
    };
    const report = (_exchange: string, problem: string) => {
      if (!closed) onStatus('error', 'Coinbase: ' + problem);
    };
    coinbase.on('reconnect', () => interrupt('Coinbase', true));
    coinbase.on('exception', () => report('Coinbase', 'WebSocket error'));
    coinbase.on('response', (response: unknown) => {
      if (isRecord(response) && response.type === 'error') {
        report('Coinbase', 'subscription rejected');
      }
    });
    for (const asset of assets) {
      const markets = { Coinbase: { symbol: asset + '-USD' } };
      const save = (_exchange: string, value: unknown) => {
        if (closed || (typeof value !== 'string' && typeof value !== 'number'))
          return;
        if (typeof value === 'string' && value.trim() === '') return;
        const price = Number(value);
        if (!Number.isFinite(price) || price <= 0) return;
        onPrice({
          asset,
          symbol: asset + '-USD',
          quote: 'USD',
          price,
          receivedAt: new Date().toISOString(),
        });
      };
      coinbase.on('update', (message: unknown) => {
        if (!isRecord(message) || message.channel !== 'ticker') return;
        if (!Array.isArray(message.events)) return;
        for (const event of message.events) {
          if (!isRecord(event) || !Array.isArray(event.tickers)) continue;
          for (const ticker of event.tickers) {
            if (
              isRecord(ticker) &&
              ticker.product_id === markets.Coinbase.symbol
            ) {
              save('Coinbase', ticker.price);
            }
          }
        }
      });
      const coinbaseSubscription: CoinbaseTopicRequest[] = [
        {
          topic: 'ticker',
          payload: { product_ids: [markets.Coinbase.symbol] },
        },
        { topic: 'heartbeats' },
      ];
      pending.push(
        Promise.resolve(
          coinbase.subscribe(
            coinbaseSubscription,
            CoinbaseKeys.advTradeMarketData,
          ),
        ),
      );
    }
    const close = () => {
      if (closed) return;
      closed = true;
      coinbase.closeAll();
    };
    const ready = Promise.all(pending).then(() => undefined);
    ready.catch(() => close());
    return { ready, close };
  }

  async function watchMarkets(
    input: readonly string[],
    onPrice: (update: LivePrice) => void,
    options: { durationMs?: number; signal?: AbortSignal } = {},
  ): Promise<number> {
    const durationMs = options.durationMs ?? 15_000;
    if (
      !Number.isFinite(durationMs) ||
      durationMs < 1 ||
      durationMs > 3_600_000
    ) {
      throw new Error('Duration must be between 1 millisecond and 1 hour.');
    }
    normaliseAssets(input);
    if (options.signal?.aborted) return 0;
    return new Promise<number>((resolve, reject) => {
      let received = 0;
      let finished = false;
      let stream: Awaited<ReturnType<typeof openStream>> | undefined;
      const finish = (error?: unknown) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', abort);
        stream?.close();
        if (error !== undefined) reject(error);
        else resolve(received);
      };
      const abort = () => finish();
      const timer = setTimeout(() => finish(), durationMs);
      options.signal?.addEventListener('abort', abort, { once: true });
      openStream(
        input,
        (update) => {
          received++;
          try {
            onPrice(update);
          } catch (error) {
            finish(error);
          }
        },
        (status, message) => {
          if (status === 'error') finish(new Error(message));
          else console.error(message);
        },
      )
        .then((opened) => {
          stream = opened;
          if (finished) opened.close();
          return opened.ready;
        })
        .catch((error: unknown) => finish(error));
    });
  }
  // #endregion stream

  return { rest, getMarket, getCandles, openStream, watchMarkets };
}

type MarketClient = ReturnType<typeof createCoinbase>;

export interface MarketResult {
  asset: string;
  data: MarketSnapshot | null;
  error: string | null;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function readMarkets(
  client: MarketClient,
  input: readonly string[],
  interval: Interval = '1h',
): Promise<MarketResult[]> {
  const results: MarketResult[] = [];
  for (const asset of normaliseAssets(input)) {
    try {
      results.push({
        asset,
        data: await client.getMarket(asset, interval),
        error: null,
      });
    } catch (error) {
      results.push({ asset, data: null, error: messageOf(error) });
    }
  }
  return results;
}

export function candlesCsv(snapshots: readonly MarketSnapshot[]): string {
  const lines = [
    'exchange,symbol,quote,interval,open_time,close_time,open,high,low,close,volume,closed',
  ];
  for (const snapshot of snapshots) {
    for (const c of snapshot.candles) {
      const row = [
        'coinbase',
        snapshot.symbol,
        snapshot.quote,
        c.interval,
        new Date(c.openTime).toISOString(),
        new Date(c.closeTime).toISOString(),
        c.open,
        c.high,
        c.low,
        c.close,
        c.volume,
        c.closeTime < Date.now(),
      ];
      lines.push(
        row
          .map((v) => {
            const text = String(v);
            return /[",\r\n]/.test(text)
              ? '"' + text.replace(/"/g, '""') + '"'
              : text;
          })
          .join(','),
      );
    }
  }
  return lines.join('\n') + '\n';
}

const page = [
  '<!doctype html><html lang="en-GB"><head><meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width, initial-scale=1">',
  '<title>Coinbase live market data</title>',
  '<style>body{font:16px system-ui,sans-serif;max-width:1000px;margin:2rem auto;padding:0 1rem}table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:.6rem;border-bottom:1px solid #ddd}.scroll{overflow-x:auto}</style>',
  '</head><body><h1>Coinbase live market data</h1><p id="status">Connecting...</p>',
  '<div class="scroll"><table><thead><tr><th>Market</th><th>Quote</th><th>Price</th><th>Bid</th><th>Ask</th><th>Last update (UTC)</th><th>Status</th></tr></thead><tbody id="rows"></tbody></table></div>',
  '<p><a href="/api/markets">JSON market data</a> | <a href="/api/candles.csv">Download candles as CSV</a></p>',
  '<script>',
  'let rows = [];',
  'function render() {',
  ' const body = document.getElementById("rows"); body.replaceChildren();',
  ' for (const r of rows) { const tr = document.createElement("tr");',
  ' const values = [r.symbol || r.asset, r.quote, r.price, r.bid, r.ask, r.updatedAt || "", r.error || r.status];',
  ' for (const v of values) { const td = document.createElement("td"); td.textContent = v === null || v === undefined ? "" : String(v); tr.appendChild(td); }',
  ' body.appendChild(tr); }',
  '}',
  'const source = new EventSource("/api/events");',
  'source.onmessage = (event) => { rows = JSON.parse(event.data); document.getElementById("status").textContent = "Connected to the local server"; render(); };',
  'source.onerror = () => { document.getElementById("status").textContent = "Local server disconnected. Reconnecting..."; };',
  '</script></body></html>',
].join('\n');

export async function serveMarkets(
  input: readonly string[],
  options: { port?: number; interval?: Interval } = {},
) {
  const assets = normaliseAssets(input);
  const interval = options.interval ?? '1h';
  if (!isInterval(interval)) throw new Error('Unsupported candle interval.');
  const port = options.port ?? 8080;
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new Error('Invalid port.');
  const client = createCoinbase();
  let snapshots = await readMarkets(client, assets, interval);
  if (snapshots.every((r) => r.data === null)) {
    throw new Error(
      'No Coinbase market data: ' +
        snapshots.map((r) => r.asset + ': ' + r.error).join('; '),
    );
  }
  const live = new Map<string, LivePrice>();
  let interrupted = false;
  let streamError: string | null = null;
  const browsers = new Set<ServerResponse>();
  let refreshing: Promise<MarketResult[]> | undefined;
  let refreshedAt = Date.now();

  function refresh(): Promise<MarketResult[]> {
    if (refreshing) return refreshing;
    if (Date.now() - refreshedAt < 10_000) return Promise.resolve(snapshots);
    refreshing = readMarkets(client, assets, interval)
      .then((result) => {
        snapshots = result;
        refreshedAt = Date.now();
        return result;
      })
      .finally(() => {
        refreshing = undefined;
      });
    return refreshing;
  }

  function current() {
    return snapshots.map((r) => {
      const update = live.get(r.asset);
      const updatedAt = update?.receivedAt ?? r.data?.receivedAt ?? null;
      let status = update ? 'live' : 'waiting';
      if (!r.data) status = 'unavailable';
      else if (streamError) status = 'error';
      else if (interrupted) status = 'interrupted';
      else if (!updatedAt || Date.now() - Date.parse(updatedAt) > 60_000)
        status = 'stale';

      return {
        asset: r.asset,
        symbol: r.data?.symbol ?? null,
        quote: r.data?.quote ?? 'USD',
        price: update?.price ?? r.data?.price ?? null,
        bid: r.data?.bids[0]?.price ?? null,
        ask: r.data?.asks[0]?.price ?? null,
        updatedAt,
        orderBookAt: r.data?.receivedAt ?? null,
        status,
        error: r.error ?? streamError,
      };
    });
  }

  function json(res: ServerResponse, status: number, data: unknown) {
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(JSON.stringify(data));
  }

  const server = createServer((req, res) => {
    void (async () => {
      const host = req.headers.host ?? '';
      const address = server.address();
      const actualPort =
        address && typeof address === 'object' ? address.port : port;
      if (
        host !== '127.0.0.1:' + actualPort &&
        host !== 'localhost:' + actualPort
      ) {
        json(res, 403, { error: 'Use the local server address.' });
        return;
      }
      if (req.method !== 'GET') {
        json(res, 405, { error: 'Only GET requests are supported.' });
        return;
      }
      const url = new URL(req.url ?? '/', 'http://' + host);
      if (url.pathname === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(page);
      } else if (url.pathname === '/api/live') {
        json(res, 200, current());
      } else if (
        url.pathname === '/api/markets' ||
        url.pathname === '/api/candles.csv'
      ) {
        const data = await refresh();
        if (data.every((r) => r.data === null)) {
          json(res, 503, { error: 'No market data available', markets: data });
        } else if (url.pathname === '/api/markets') {
          json(res, 200, data);
        } else {
          res.writeHead(200, {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition':
              'attachment; filename="coinbase-candles.csv"',
            'Cache-Control': 'no-store',
          });
          res.end(candlesCsv(data.flatMap((r) => (r.data ? [r.data] : []))));
        }
      } else if (url.pathname === '/api/events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        res.write('data: ' + JSON.stringify(current()) + '\n\n');
        browsers.add(res);
        req.on('close', () => browsers.delete(res));
      } else {
        json(res, 404, { error: 'Not found' });
      }
    })().catch((error: unknown) => {
      if (!res.headersSent) json(res, 500, { error: messageOf(error) });
      else res.end();
    });
  });

  const stream = await client.openStream(
    assets,
    (update) => {
      live.set(update.asset, update);
      interrupted = false;
      streamError = null;
    },
    (status, message) => {
      interrupted = true;
      if (status === 'error') streamError = message;
      console.error(message);
    },
  );
  try {
    await stream.ready;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => {
        server.removeListener('error', reject);
        resolve();
      });
    });
  } catch (error) {
    stream.close();
    throw error;
  }

  const timer = setInterval(() => {
    if (browsers.size === 0) return;
    void refresh().catch((error: unknown) => console.error(messageOf(error)));
    const data = 'data: ' + JSON.stringify(current()) + '\n\n';
    for (const browser of browsers) {
      if (!browser.writableEnded && browser.writableLength < 1_000_000)
        browser.write(data);
    }
  }, 1_000);

  let closing: Promise<void> | undefined;
  function close(): Promise<void> {
    if (!closing) {
      clearInterval(timer);
      stream.close();
      for (const browser of browsers) browser.end();
      browsers.clear();
      closing = new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeIdleConnections();
      });
    }
    return closing;
  }
  return { server, close };
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      stream: { type: 'boolean' },
      serve: { type: 'boolean' },
      seconds: { type: 'string' },
      interval: { type: 'string' },
      csv: { type: 'string' },
      json: { type: 'string' },
      port: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const usage =
    'Usage: node coinbase-sdk-market.mts [BTC,ETH] [--interval 1h] [--csv candles.csv] [--json markets.json] [--stream] [--seconds 15] [--serve] [--port 8080]';
  if (values.help) {
    console.log(usage);
    return;
  }
  if (positionals.length > 1 || (values.stream && values.serve))
    throw new Error(usage);
  const assets = normaliseAssets((positionals[0] ?? 'BTC,ETH').split(','));
  const interval = values.interval ?? '1h';
  if (!isInterval(interval))
    throw new Error(
      'Supported intervals: ' + Object.keys(INTERVAL_MS).join(', '),
    );
  const seconds = Number(values.seconds ?? 15);
  if (!Number.isFinite(seconds) || seconds < 1 || seconds > 3600)
    throw new Error('Seconds must be from 1 to 3600.');
  const port = Number(values.port ?? process.env.PORT ?? 8080);
  if (
    values.csv &&
    values.json &&
    path.resolve(values.csv) === path.resolve(values.json)
  ) {
    throw new Error('Use different files for CSV and JSON exports.');
  }

  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    if (values.serve) {
      if (values.csv || values.json)
        throw new Error(
          'Use the server endpoints to download data in server mode.',
        );
      const app = await serveMarkets(assets, { port, interval });
      const address = app.server.address();
      console.log(
        'Open http://127.0.0.1:' +
          (address && typeof address === 'object' ? address.port : port),
      );
      try {
        if (!controller.signal.aborted) {
          await new Promise<void>((resolve) =>
            controller.signal.addEventListener('abort', () => resolve(), {
              once: true,
            }),
          );
        }
      } finally {
        await app.close();
      }
      return;
    }

    const client = createCoinbase();
    const results = await readMarkets(client, assets, interval);
    console.table(
      results.map((r) => ({
        asset: r.asset,
        market: r.data?.symbol ?? '',
        quote: r.data?.quote ?? '',
        price: r.data?.price ?? '',
        bid: r.data?.bids[0]?.price ?? '',
        ask: r.data?.asks[0]?.price ?? '',
        spreadBps: r.data ? Number(r.data.spreadBps.toFixed(2)) : '',
        error: r.error ?? '',
      })),
    );
    if (results.some((r) => r.error)) process.exitCode = 1;
    const snapshots = results.flatMap((r) => (r.data ? [r.data] : []));
    if (values.csv) await writeFile(values.csv, candlesCsv(snapshots));
    if (values.json)
      await writeFile(values.json, JSON.stringify(results, null, 2) + '\n');
    if (values.stream && snapshots.length && !controller.signal.aborted) {
      let lastPrinted = 0;
      const printed = new Set<string>();
      const received = await client.watchMarkets(
        assets,
        (update) => {
          const now = Date.now();
          if (!printed.has(update.asset) || now - lastPrinted >= 1000) {
            printed.add(update.asset);
            lastPrinted = now;
            console.log(update);
          }
        },
        { durationMs: seconds * 1000, signal: controller.signal },
      );
      if (!received && !controller.signal.aborted)
        throw new Error('No live prices received.');
    }
  } finally {
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  main().catch((error: unknown) => {
    console.error(messageOf(error));
    process.exitCode = 1;
  });
}
