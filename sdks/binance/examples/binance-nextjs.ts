import { createHash, timingSafeEqual } from 'node:crypto';
import {
  MainClient,
  USDMClient,
  WebsocketClient,
  type Kline,
  type KlineInterval,
  type OrderBookRow,
  type WsMessageBookTickerEventFormatted,
} from 'binance';

type Market = 'spot' | 'usdm';
const INTERVALS = ['1m', '5m', '15m', '1h', '4h', '1d', '1w'] as const satisfies readonly KlineInterval[];

const spot = new MainClient({}, { timeout: 10_000 });
const futures = new USDMClient({}, { timeout: 10_000 });
let activeStreams = 0;

class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const cache = new Map<string, { expires: number; value: Promise<unknown> }>();
const CACHE_MS = 5_000;

function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
  const now = Date.now();
  const existing = cache.get(key);
  if (existing && existing.expires > now) return existing.value as Promise<T>;
  if (cache.size >= 200) {
    for (const [k, entry] of cache) {
      if (entry.expires <= now) cache.delete(k);
    }
    if (cache.size >= 200) {
      const first = cache.keys().next().value;
      if (first !== undefined) cache.delete(first);
    }
  }
  const value = load().catch((error: unknown) => {
    if (cache.get(key)?.value === value) cache.delete(key);
    throw error;
  });
  cache.set(key, { expires: now + CACHE_MS, value });
  return value;
}

function marketOf(query: URLSearchParams): Market {
  const market = query.get('market') ?? 'spot';
  if (market !== 'spot' && market !== 'usdm') throw new HttpError(400, 'market must be spot or usdm');
  return market;
}

function symbolOf(query: URLSearchParams): string {
  const symbol = (query.get('symbol') ?? 'BTCUSDT').trim().toUpperCase();
  if (!/^[A-Z0-9_]{2,30}$/.test(symbol)) throw new HttpError(400, 'Invalid symbol');
  return symbol;
}

function intervalOf(query: URLSearchParams): KlineInterval {
  const value = query.get('interval') ?? '1h';
  const found = INTERVALS.find((item) => item === value);
  if (!found) throw new HttpError(400, 'interval must be one of ' + INTERVALS.join(', '));
  return found;
}

function percentageChange(row: { openPrice: string | number; lastPrice: string | number }): string {
  const value = Object.entries(row).find(([key]) => key === 'priceChangePercent')?.[1];
  if (value !== undefined) return String(value);
  const open = Number(row.openPrice);
  return String(open > 0 ? ((Number(row.lastPrice) - open) / open) * 100 : 0);
}

function json(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
}

async function markets(market: Market) {
  const rows = await cached('markets:' + market, async () => {
    const data = market === 'spot'
      ? await spot.get24hrChangeStatistics()
      : await futures.get24hrChangeStatistics();
    return data
      .filter((row) => row.symbol.endsWith('USDT') && Number(row.quoteVolume) > 0)
      .map((row) => ({
        symbol: row.symbol,
        lastPrice: String(row.lastPrice),
        changePercent: percentageChange(row),
        quoteVolume: String(row.quoteVolume),
      }))
      .sort((a, b) => Number(b.quoteVolume) - Number(a.quoteVolume));
  });
  return rows;
}

const level = ([price, size]: OrderBookRow) => ({ price: String(price), size: String(size) });

async function snapshot(market: Market, symbol: string, interval: KlineInterval, limit: number) {
  return cached(['market', market, symbol, interval, limit].join(':'), async () => {
    const client = market === 'spot' ? spot : futures;
    const [ticker, book, klines] = await Promise.all([
      client.get24hrChangeStatistics({ symbol }),
      client.getOrderBook({ symbol, limit: 10 }),
      client.getKlines({ symbol, interval, limit }),
    ]);
    const funding = market === 'usdm' ? await futures.getMarkPrice({ symbol }) : null;
    const bid = book.bids[0];
    const ask = book.asks[0];
    return {
      market,
      symbol,
      interval,
      retrievedAt: new Date().toISOString(),
      ticker: {
        lastPrice: String(ticker.lastPrice),
        changePercent: percentageChange(ticker),
        highPrice: String(ticker.highPrice),
        lowPrice: String(ticker.lowPrice),
        quoteVolume: String(ticker.quoteVolume),
      },
      book: {
        bids: book.bids.map(level),
        asks: book.asks.map(level),
        spread: bid && ask ? Number(ask[0]) - Number(bid[0]) : null,
      },
      candles: klines.map((k: Kline) => ({
        time: k[0],
        open: String(k[1]),
        high: String(k[2]),
        low: String(k[3]),
        close: String(k[4]),
        volume: String(k[5]),
      })),
      futures: funding ? {
        markPrice: String(funding.markPrice),
        indexPrice: String(funding.indexPrice),
        fundingRate: String(funding.lastFundingRate),
        nextFundingTime: funding.nextFundingTime,
      } : null,
    };
  });
}

function authorise(request: Request): void {
  const token = process.env.BINANCE_APP_TOKEN;
  if (!token || token.length < 32) throw new HttpError(404, 'Account access is disabled');
  const supplied = request.headers.get('authorization') ?? '';
  const hash = (value: string) => createHash('sha256').update(value).digest();
  if (!timingSafeEqual(hash(supplied), hash('Bearer ' + token))) {
    throw new HttpError(401, 'Unauthorised');
  }
}

async function account(request: Request): Promise<Response> {
  authorise(request);
  const api_key = process.env.BINANCE_API_KEY;
  const api_secret = process.env.BINANCE_API_SECRET;
  if (!api_key || !api_secret) throw new HttpError(503, 'Binance account credentials are not configured');
  const client = new MainClient({ api_key, api_secret }, { timeout: 10_000 });
  const data = await client.getAccountInformation({ omitZeroBalances: true });
  return json({
    accountType: data.accountType,
    balances: data.balances.map((entry) => ({
      asset: entry.asset,
      free: String(entry.free),
      locked: String(entry.locked),
    })),
  });
}

function stream(request: Request, market: Market, symbol: string): Response {
  if (activeStreams >= 50) throw new HttpError(503, 'Too many open streams; try again later');
  const encoder = new TextEncoder();
  let close = () => {};
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const ws = new WebsocketClient({});
      let closed = false;
      let lastSent = 0;
      activeStreams += 1;
      const send = (name: string, data: unknown): void => {
        if (closed) return;
        if ((controller.desiredSize ?? 0) < -100) {
          close();
          return;
        }
        try {
          controller.enqueue(encoder.encode('event: ' + name + String.fromCharCode(10) +
            'data: ' + JSON.stringify(data) + String.fromCharCode(10, 10)));
        } catch {
          close();
        }
      };
      const heartbeat = setInterval(() => send('heartbeat', { time: Date.now() }), 15_000);
      const lifetime = setTimeout(() => close(), 5 * 60_000);
      close = () => {
        if (closed) return;
        closed = true;
        activeStreams -= 1;
        clearInterval(heartbeat);
        clearTimeout(lifetime);
        request.signal.removeEventListener('abort', close);
        ws.closeAll();
        try {
          controller.close();
        } catch {
          // The reader may already have cancelled the stream.
        }
      };
      ws.on('formattedMessage', (message) => {
        if (closed || Array.isArray(message)) return;
        if (message.eventType === 'bookTicker') {
          const ticker: WsMessageBookTickerEventFormatted = message;
          if (ticker.symbol !== symbol) return;
          const now = Date.now();
          if (now - lastSent < 250) return;
          lastSent = now;
          send('quote', {
            market,
            symbol,
            bid: ticker.bidPrice,
            bidSize: ticker.bidQty,
            ask: ticker.askPrice,
            askSize: ticker.askQty,
            time: now,
          });
        }
      });
      ws.on('reconnected', () => send('reconnected', { time: Date.now() }));
      ws.on('exception', () => send('stream-error', { error: 'Binance WebSocket error' }));
      request.signal.addEventListener('abort', close, { once: true });
      if (request.signal.aborted) {
        close();
        return;
      }
      ws.subscribeSymbolBookTicker(symbol, market).then(() => {
        send('ready', { market, symbol });
      }).catch(() => {
        send('stream-error', { error: 'Could not subscribe to Binance market data' });
        close();
      });
    },
    cancel() {
      close();
    },
  });
  return new Response(body, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}

export async function GET(
  request: Request,
  context: { params: Promise<{ path: string[] }> },
): Promise<Response> {
  try {
    const { path } = await context.params;
    if (path.length !== 1) throw new HttpError(404, 'Not found');
    const query = new URL(request.url).searchParams;
    const route = path[0];
    if (route === 'account') return await account(request);
    const market = marketOf(query);
    if (route === 'markets') {
      const search = (query.get('search') ?? '').trim().toUpperCase();
      if (search.length > 30) throw new HttpError(400, 'search is too long');
      const rows = await markets(market);
      return json({ market, data: rows.filter((row) => row.symbol.includes(search)).slice(0, 100) });
    }
    if (route !== 'market' && route !== 'candles.csv' && route !== 'stream') {
      throw new HttpError(404, 'Not found');
    }
    const symbol = symbolOf(query);
    if (route === 'stream') return stream(request, market, symbol);
    const interval = intervalOf(query);
    const rawLimit = query.get('limit') ?? '100';
    if (!/^[0-9]{1,4}$/.test(rawLimit)) throw new HttpError(400, 'limit must be an integer from 1 to 1000');
    const limit = Number(rawLimit);
    if (limit < 1 || limit > 1000) throw new HttpError(400, 'limit must be an integer from 1 to 1000');
    const data = await snapshot(market, symbol, interval, limit);
    if (route === 'market') return json(data);
    const newline = String.fromCharCode(10);
    const csv = [
      'time,open,high,low,close,volume',
      ...data.candles.map((c) => [new Date(c.time).toISOString(), c.open, c.high, c.low, c.close, c.volume].join(',')),
    ].join(newline) + newline;
    return new Response(csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="binance-' + market + '-' + symbol + '-' + interval + '.csv"',
        'Cache-Control': 'no-store',
      },
    });
  } catch (error) {
    if (error instanceof HttpError) return json({ error: error.message }, error.status);
    console.error('Binance API request failed:', error instanceof Error ? error.message : 'Unknown error');
    return json({ error: 'Could not retrieve data from Binance' }, 502);
  }
}
