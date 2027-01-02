import { createServer, type ServerResponse } from 'node:http';
import { pathToFileURL } from 'node:url';
import {
  RestClient,
  type OrderBookResponse,
  type PerpAccountSummaryResponse,
  type SpotBalancesResponse,
} from '@siebly/hyperliquid-api';

const testnet = process.env.HYPERLIQUID_TESTNET === 'true';
const client = new RestClient({ testnet });

export interface Market {
  coin: string;
  mid: number | null;
  mark: number | null;
  changePercent: number | null;
  volume24h: number | null;
  openInterest: number | null;
  fundingPercent: number | null;
  maxLeverage: number;
}

export interface MarketsResponse {
  network: 'mainnet' | 'testnet';
  dex: string;
  dexs: { name: string; fullName: string }[];
  retrievedAt: string;
  markets: Market[];
}

export interface AccountResponse {
  user: string;
  dex: string;
  perp: PerpAccountSummaryResponse;
  spot: SpotBalancesResponse;
  retrievedAt: string;
}

export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const cache = new Map<string, { expires: number; value: Promise<unknown> }>();

function cached<T>(key: string, load: () => Promise<T>, ttl = 10_000): Promise<T> {
  const current = cache.get(key);
  if (current && current.expires > Date.now()) return current.value as Promise<T>;
  if (cache.size >= 500) {
    for (const [k, entry] of cache) {
      if (entry.expires <= Date.now()) cache.delete(k);
    }
    if (cache.size >= 500) {
      const first = cache.keys().next().value;
      if (first !== undefined) cache.delete(first);
    }
  }
  const value = load().finally(() => {
    const entry = cache.get(key);
    if (entry?.value === value) entry.expires = Date.now() + ttl;
  });
  // The pending entry must not expire while the exchange request is running.
  cache.set(key, { expires: Number.POSITIVE_INFINITY, value });
  value.catch(() => {
    if (cache.get(key)?.value === value) cache.delete(key);
  });
  return value;
}

function number(value: string | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

async function listDexs(): Promise<{ name: string; fullName: string }[]> {
  return cached('dexs', async () => {
    const result = await client.getPerpDexs();
    return [
      { name: '', fullName: 'Hyperliquid' },
      ...result.flatMap((dex) => dex ? [{ name: dex.name, fullName: dex.fullName }] : []),
    ];
  }, 60_000);
}

async function selectDex(url: URL): Promise<string> {
  const dex = url.searchParams.get('dex') ?? '';
  if (!(await listDexs()).some((entry) => entry.name === dex)) {
    throw new HttpError(400, 'Unknown DEX');
  }
  return dex;
}

async function markets(dex: string): Promise<MarketsResponse> {
  return cached('markets:' + dex, async () => {
    const [[meta, contexts], dexs] = await Promise.all([
      client.getPerpAssetContexts(dex ? { dex } : {}),
      listDexs(),
    ]);
    const rows: Market[] = [];
    meta.universe.forEach((asset, i) => {
      const ctx = contexts[i];
      if (asset.isDelisted || !ctx) return;
      const mid = number(ctx.midPx);
      const mark = number(ctx.markPx);
      const previous = number(ctx.prevDayPx);
      const price = mid ?? mark;
      const openInterest = number(ctx.openInterest);
      const funding = number(ctx.funding);
      rows.push({
        coin: asset.name,
        mid,
        mark,
        changePercent: price !== null && previous !== null && previous > 0
          ? (price / previous - 1) * 100 : null,
        volume24h: number(ctx.dayNtlVlm),
        openInterest: openInterest !== null && mark !== null ? openInterest * mark : null,
        fundingPercent: funding !== null ? funding * 100 : null,
        maxLeverage: asset.maxLeverage,
      });
    });
    rows.sort((a, b) => (b.volume24h ?? 0) - (a.volume24h ?? 0));
    return {
      network: testnet ? 'testnet' : 'mainnet',
      dex,
      dexs,
      retrievedAt: new Date().toISOString(),
      markets: rows,
    };
  });
}

export async function route(url: URL): Promise<unknown> {
  if (!['/api/markets', '/api/order-book', '/api/account'].includes(url.pathname)) {
    throw new HttpError(404, 'Not found');
  }
  const dex = await selectDex(url);
  if (url.pathname === '/api/markets') return markets(dex);

  if (url.pathname === '/api/order-book') {
    const coin = url.searchParams.get('coin') ?? '';
    const snapshot = await markets(dex);
    if (!snapshot.markets.some((market) => market.coin === coin)) {
      throw new HttpError(400, 'Unknown market on this DEX');
    }
    return cached<OrderBookResponse>('book:' + coin, () => client.getOrderBook({ coin }), 5_000);
  }

  const user = (url.searchParams.get('user') ?? '').toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(user)) {
    throw new HttpError(400, 'Enter a 0x address followed by 40 hexadecimal characters');
  }
  return cached<AccountResponse>('account:' + dex + ':' + user, async () => {
    const [perp, spot] = await Promise.all([
      client.getPerpAccountSummary({ user, ...(dex ? { dex } : {}) }),
      client.getSpotBalances({ user }),
    ]);
    return { user, dex, perp, spot, retrievedAt: new Date().toISOString() };
  });
}

function json(res: ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

export function createApp() {
  return createServer(async (req, res) => {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      json(res, 405, { error: 'Method not allowed' });
      return;
    }
    try {
      const base = 'http://localhost';
      const url = new URL(req.url ?? '/', base);
      json(res, 200, await route(url));
    } catch (error) {
      if (error instanceof HttpError) {
        json(res, error.status, { error: error.message });
      } else {
        console.error(error);
        json(res, 502, { error: 'Hyperliquid request failed' });
      }
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? 3100);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT');
  createApp().listen(port, '127.0.0.1', () => {
    console.log('Hyperliquid API server listening on http://127.0.0.1:' + port);
  });
}
