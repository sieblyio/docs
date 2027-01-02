import { createServer } from 'node:http';

import {
  RestClientV2 as Client,
  type SpotCandlesRequestV2,
  type SpotHistoricCandlesRequestV2,
  type SpotCandlestickV2,
} from 'bitget-api';

const INTERVAL_MS = {
  '1m': 60_000,
  '5m': 300_000,
  '15m': 900_000,
  '1h': 3_600_000,
  '4h': 14_400_000,
  '1d': 86_400_000,
};

type Interval = keyof typeof INTERVAL_MS;

interface Candle {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

interface Window {
  start: number;
  end: number;
}

type Mapping<T> = Record<Interval, T>;

const BITGET_INTERVALS: Mapping<SpotCandlesRequestV2['granularity']> = {
  '1m': '1min',
  '5m': '5min',
  '15m': '15min',
  '1h': '1h',
  '4h': '4h',
  '1d': '1Dutc',
};

const exchange = 'bitget';
const client = new Client();

const BITGET_RECENT_MS = 28 * 86_400_000;

function candle(
  timestamp: number | string,
  open: number | string,
  high: number | string,
  low: number | string,
  close: number | string,
  volume: number | string,
): Candle {
  const fields = { timestamp, open, high, low, close, volume };
  for (const [name, value] of Object.entries(fields)) {
    if (
      value === undefined ||
      value === null ||
      value === '' ||
      !Number.isFinite(Number(value))
    ) {
      throw new Error('Bitget returned an invalid ' + name + ' value');
    }
  }
  return {
    timestamp: Number(timestamp),
    open: Number(open),
    high: Number(high),
    low: Number(low),
    close: Number(close),
    volume: Number(volume),
  };
}

function rowsOrThrow<T>(rows: T[] | undefined | null, name: string): T[] {
  if (!Array.isArray(rows))
    throw new Error(name + ' returned an invalid candle response');
  return rows;
}

async function requestCandles(
  base: string,
  interval: Interval,
  w: Window,
): Promise<Candle[]> {
  const limit = Math.ceil((w.end - w.start) / INTERVAL_MS[interval]);
  const last = w.end - 1;
  const pair = base + 'USDT';

  const granularity = BITGET_INTERVALS[interval];
  // Bitget historical candles are used for older data.
  let rows: SpotCandlestickV2[];
  if (w.start >= Date.now() - BITGET_RECENT_MS) {
    const params: SpotCandlesRequestV2 = {
      symbol: pair,
      granularity,
      startTime: String(w.start - 1),
      endTime: String(last),
      limit: String(limit),
    };
    rows = (await client.getSpotCandles(params)).data;
  } else {
    const params: SpotHistoricCandlesRequestV2 = {
      symbol: pair,
      granularity,
      endTime: String(w.end),
      limit: String(limit),
    };
    rows = (await client.getSpotHistoricCandles(params)).data;
  }
  return rowsOrThrow(rows, exchange).map((k) =>
    candle(Number(k[0]), k[1], k[2], k[3], k[4], k[5]),
  );
}

async function loadCandles(
  base: string,
  interval: Interval,
  count: number,
): Promise<Candle[]> {
  const step = INTERVAL_MS[interval];
  const current = Math.floor(Date.now() / step) * step;
  // Include an extra interval because some exchanges align candles differently.
  const start = current - count * step;
  let end = current + step;
  const candles = new Map<number, Candle>();
  while (end > start) {
    const from = Math.max(start, end - 100 * step);
    const rows = await requestCandles(base, interval, { start: from, end });
    for (const row of rows) {
      if (row.timestamp >= from && row.timestamp < end)
        candles.set(row.timestamp, row);
    }
    end = from;
  }
  const result = [...candles.values()]
    .sort((a, b) => a.timestamp - b.timestamp)
    .slice(-count);
  if (!result.length) throw new Error('Bitget returned no candles for ' + base);
  return result;
}

function normaliseAsset(input: string): string {
  return input.trim().toUpperCase();
}

interface MarketData {
  asset: string;
  interval: Interval;
  exchange: string;
  fetchedAt: string;
  candles: Candle[];
}

class RequestError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function isInterval(value: string): value is Interval {
  return Object.prototype.hasOwnProperty.call(INTERVAL_MS, value);
}

const cache = new Map<
  string,
  { expires: number; value: Promise<MarketData> }
>();

function cachedMarket(
  asset: string,
  interval: Interval,
  count: number,
): Promise<MarketData> {
  const key = JSON.stringify([asset, interval, count]);
  const existing = cache.get(key);
  if (existing && existing.expires > Date.now()) return existing.value;
  const value = loadCandles(asset, interval, count).then((candles) => ({
    asset,
    interval,
    exchange: 'bitget',
    fetchedAt: new Date().toISOString(),
    candles,
  }));
  cache.delete(key);
  cache.set(key, { expires: Date.now() + 10_000, value });
  while (cache.size > 100) {
    const first = cache.keys().next().value;
    if (first === undefined) break;
    cache.delete(first);
  }
  void value.catch(() => {
    if (cache.get(key)?.value === value) cache.delete(key);
  });
  return value;
}

const port = Number(process.env.PORT ?? '3100');
if (!Number.isInteger(port) || port < 1 || port > 65535)
  throw new Error('Invalid PORT');

const server = createServer(async (req, res) => {
  const send = (status: number, body: unknown) => {
    if (res.destroyed) return;
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(JSON.stringify(body));
  };
  try {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== '/api/markets')
      throw new RequestError(404, 'Not found');
    if (req.method !== 'GET') throw new RequestError(405, 'Use GET');
    const raw = url.searchParams.get('assets') ?? 'BTC,ETH,SOL';
    const assets = raw.split(',').map((a) => normaliseAsset(a.trim()));
    if (
      assets.length < 1 ||
      assets.length > 6 ||
      new Set(assets).size !== assets.length
    ) {
      throw new RequestError(400, 'Choose between one and six distinct assets');
    }
    for (const asset of assets) {
      if (!/^[A-Z0-9]{1,20}$/.test(asset))
        throw new RequestError(400, 'Invalid asset: ' + asset);
    }
    const interval = url.searchParams.get('interval') ?? '1h';
    if (!isInterval(interval))
      throw new RequestError(400, 'Unsupported interval');
    const countRaw = url.searchParams.get('count') ?? '100';
    const count = Number(countRaw);
    if (!/^[0-9]+$/.test(countRaw) || count < 20 || count > 200) {
      throw new RequestError(
        400,
        'count must be an integer between 20 and 200',
      );
    }
    const results = await Promise.allSettled(
      assets.map((a) => cachedMarket(a, interval, count)),
    );
    const markets: MarketData[] = [];
    const errors: { asset: string; error: string }[] = [];
    results.forEach((r, i) => {
      const asset = assets[i]!;
      if (r.status === 'fulfilled') markets.push(r.value);
      else {
        console.error('Unable to load ' + asset, r.reason);
        errors.push({ asset, error: 'Market data unavailable for ' + asset });
      }
    });
    send(markets.length ? 200 : 502, { markets, errors });
  } catch (error) {
    if (error instanceof RequestError)
      send(error.status, { error: error.message });
    else {
      console.error(error);
      send(500, { error: 'Internal server error' });
    }
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log('Bitget market API listening on http://127.0.0.1:' + port);
});
