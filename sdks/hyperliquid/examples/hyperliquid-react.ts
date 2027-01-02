import { createServer } from 'node:http';

import { RestClient, type GetCandlesRequest } from '@siebly/hyperliquid-api';

const INTERVAL_MS = {
  '1m': 60_000,
  '5m': 300_000,
  '15m': 900_000,
  '30m': 1_800_000,
  '1h': 3_600_000,
  '4h': 14_400_000,
  '1d': 86_400_000,
} satisfies Partial<Record<GetCandlesRequest['interval'], number>>;
type Interval = keyof typeof INTERVAL_MS;

interface Candle {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

const client = new RestClient({
  testnet: process.env.HYPERLIQUID_TESTNET === 'true',
});

async function loadCandles(
  base: string,
  interval: Interval,
  count: number,
): Promise<Candle[]> {
  const coin = await client.nameToCoin(base);
  const endTime = Date.now();
  const rows = await client.getCandles({
    coin,
    interval,
    startTime: endTime - count * INTERVAL_MS[interval],
    endTime,
  });
  const unique = new Map<number, Candle>();
  for (const row of rows) {
    const values = [row.o, row.h, row.l, row.c, row.v].map(Number);
    if (!Number.isFinite(row.t) || values.some((v) => !Number.isFinite(v))) {
      throw new Error('Hyperliquid returned an invalid candle');
    }
    unique.set(row.t, {
      timestamp: row.t,
      open: Number(row.o),
      high: Number(row.h),
      low: Number(row.l),
      close: Number(row.c),
      volume: Number(row.v),
    });
  }
  const result = [...unique.values()]
    .sort((a, b) => a.timestamp - b.timestamp)
    .slice(-count);
  if (!result.length)
    throw new Error('Hyperliquid returned no candles for ' + base);
  return result;
}

function normaliseAsset(input: string): string {
  const cleaned = input.trim();
  return cleaned === cleaned.toLowerCase() ? cleaned.toUpperCase() : cleaned;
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
    exchange: 'hyperliquid',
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
      if (!/^[A-Za-z0-9_@#/.:-]{1,64}$/.test(asset))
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
  console.log('Hyperliquid market API listening on http://127.0.0.1:' + port);
});
