import { createHash, timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import {
  RestClient,
  WebsocketClient,
  type GetCandlesRequest,
  type PerpMetaAndAssetContexts,
  type SubmitLimitOrderRequest,
} from '@siebly/hyperliquid-api';

const testnet = process.env.HYPERLIQUID_TESTNET === 'true';
const client = new RestClient({ testnet }, { timeout: 10_000 });
const network = testnet ? 'testnet' : 'mainnet';

class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

interface RouteContext {
  params: Promise<{ path?: string[] }>;
}

interface CacheEntry {
  expires: number;
  value: Promise<unknown>;
}

const cache = new Map<string, CacheEntry>();

async function cached<T>(
  key: string,
  ttl: number,
  load: () => Promise<T>,
): Promise<T> {
  const current = cache.get(key);
  if (current && current.expires > Date.now()) {
    return current.value as Promise<T>;
  }
  if (cache.size >= 200) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  const value = load();
  const entry = { expires: Date.now() + ttl, value };
  cache.delete(key);
  cache.set(key, entry);
  try {
    return await value;
  } catch (error) {
    if (cache.get(key) === entry) cache.delete(key);
    throw error;
  }
}

function json(data: unknown, status = 200): Response {
  return Response.json(data, {
    status,
    headers: { 'Cache-Control': 'no-store' },
  });
}

function failure(error: unknown): Response {
  if (error instanceof HttpError) {
    return json({ error: error.message }, error.status);
  }
  console.error(
    'Hyperliquid request failed:',
    error instanceof Error ? error.message : error,
  );
  return json(
    { error: 'Hyperliquid request failed. Check the server logs.' },
    502,
  );
}

function splitMarket(input: string): { coin: string; dex: string } {
  const parts = input.split(':');
  if (
    parts.length > 2 ||
    parts.some((part) => !/^[a-zA-Z0-9_.-]{1,32}$/.test(part))
  ) {
    throw new HttpError(
      400,
      'Use a coin such as BTC or a HIP-3 coin such as xyz:TSLA.',
    );
  }
  return { coin: input, dex: parts.length === 2 ? parts[0]! : '' };
}

function metadata(dex: string): Promise<PerpMetaAndAssetContexts> {
  return cached('metadata:' + dex, 5_000, () =>
    client.getPerpAssetContexts(dex ? { dex } : {}),
  );
}

async function resolveMarket(input: string) {
  const requested = splitMarket(input);
  if (requested.dex) {
    const dexes = await cached('dexes', 60_000, () => client.getPerpDexs());
    if (!dexes.some((dex) => dex?.name === requested.dex)) {
      throw new HttpError(404, 'Unknown HIP-3 DEX on ' + network + '.');
    }
  }
  const data = await metadata(requested.dex);
  const [meta, contexts] = data;
  const index = meta.universe.findIndex(
    (asset) => asset.name === requested.coin,
  );
  const asset = meta.universe[index];
  const context = contexts[index];
  if (!asset || asset.isDelisted || !context) {
    throw new HttpError(
      404,
      'Market not available on ' + network + ': ' + input,
    );
  }
  return {
    coin: asset.name,
    szDecimals: asset.szDecimals,
    maxLeverage: asset.maxLeverage,
    midPrice: context.midPx,
    markPrice: context.markPx,
    oraclePrice: context.oraclePx,
    funding: context.funding,
    openInterest: context.openInterest,
    volume24h: context.dayNtlVlm,
  };
}

const intervals = {
  '1m': 60_000,
  '5m': 300_000,
  '15m': 900_000,
  '1h': 3_600_000,
  '4h': 14_400_000,
  '1d': 86_400_000,
} satisfies Partial<Record<GetCandlesRequest['interval'], number>>;

function isInterval(value: string): value is keyof typeof intervals {
  return Object.hasOwn(intervals, value);
}

let activeStreams = 0;

function stream(request: Request, coin: string): Response {
  if (activeStreams >= 50) {
    throw new HttpError(503, 'Too many live streams. Try again later.');
  }
  const encoder = new TextEncoder();
  const ws = new WebsocketClient({ testnet });
  let cleanup = () => {};
  activeStreams++;

  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      let heartbeat: ReturnType<typeof setInterval> | undefined;
      let lifetime: ReturnType<typeof setTimeout> | undefined;

      cleanup = () => {
        if (closed) return;
        closed = true;
        activeStreams--;
        clearInterval(heartbeat);
        clearTimeout(lifetime);
        request.signal.removeEventListener('abort', cleanup);
        ws.closeAll();
        try {
          controller.close();
        } catch {
          // The reader may already have cancelled the stream.
        }
      };

      const send = (event: string, data: unknown) => {
        if (closed) return;
        if ((controller.desiredSize ?? 0) < -20) {
          cleanup();
          return;
        }
        try {
          controller.enqueue(
            encoder.encode(
              'event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n',
            ),
          );
        } catch {
          cleanup();
        }
      };

      heartbeat = setInterval(
        () => send('heartbeat', { time: Date.now() }),
        15_000,
      );
      // End long-running responses; EventSource reconnects automatically.
      lifetime = setTimeout(() => cleanup(), 55_000);
      request.signal.addEventListener('abort', cleanup, { once: true });

      ws.on('message', (event) => {
        if (event.channel === 'l2Book' && event.data.coin === coin) {
          const [bids, asks] = event.data.levels;
          send('book', {
            coin,
            time: event.data.time,
            bids: bids.slice(0, 10),
            asks: asks.slice(0, 10),
          });
        } else if (event.channel === 'trades') {
          const trades = event.data.filter((trade) => trade.coin === coin);
          if (trades.length) send('trades', trades.slice(-20));
        }
      });
      ws.on('exception', (event) => {
        console.error('Hyperliquid stream error:', event);
        send('stream-error', { error: 'Live data connection error.' });
      });
      ws.on('reconnected', () => send('reconnected', { coin }));

      if (request.signal.aborted) {
        cleanup();
        return;
      }
      send('ready', { coin, network });
      ws.subscribe([
        { type: 'l2Book', coin },
        { type: 'trades', coin },
      ]).catch((error: unknown) => {
        console.error('Hyperliquid subscription failed:', error);
        send('stream-error', { error: 'Could not subscribe to live data.' });
        cleanup();
      });
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(body, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
    },
  });
}

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

function tradingClient(request: Request) {
  if (!testnet || process.env.HYPERLIQUID_ENABLE_TESTNET_ORDERS !== 'true') {
    throw new HttpError(403, 'Testnet order access is disabled.');
  }
  const token = process.env.HYPERLIQUID_APP_TOKEN;
  const accountAddress = process.env.HYPERLIQUID_ACCOUNT_ADDRESS;
  const privateKey = process.env.HYPERLIQUID_API_WALLET_KEY;
  if (!token || token.length < 32 || !accountAddress || !privateKey) {
    throw new HttpError(503, 'Testnet order access is not configured.');
  }
  const supplied = request.headers.get('authorization') ?? '';
  if (!timingSafeEqual(digest(supplied), digest('Bearer ' + token))) {
    throw new HttpError(401, 'Invalid application token.');
  }
  const origin = request.headers.get('origin');
  if (origin && origin !== new URL(request.url).origin) {
    throw new HttpError(403, 'Cross-origin order requests are not allowed.');
  }
  return {
    accountAddress,
    trading: new RestClient(
      { testnet: true, accountAddress, privateKey },
      { timeout: 10_000 },
    ),
  };
}

export async function GET(
  request: Request,
  context: RouteContext,
): Promise<Response> {
  try {
    const { path = [] } = await context.params;
    if (path.length !== 1) throw new HttpError(404, 'Unknown route.');
    const query = new URL(request.url).searchParams;

    switch (path[0]) {
      case 'markets': {
        const dex = query.get('dex') ?? '';
        if (dex) {
          const dexes = await cached('dexes', 60_000, () =>
            client.getPerpDexs(),
          );
          if (!dexes.some((item) => item?.name === dex)) {
            throw new HttpError(404, 'Unknown HIP-3 DEX on ' + network + '.');
          }
        }
        const [meta, contexts] = await metadata(dex);
        const search = (query.get('search') ?? '').slice(0, 32).toLowerCase();
        const markets = meta.universe.flatMap((asset, index) => {
          const c = contexts[index];
          if (
            !c ||
            asset.isDelisted ||
            !asset.name.toLowerCase().includes(search)
          ) {
            return [];
          }
          return [
            {
              coin: asset.name,
              markPrice: c.markPx,
              midPrice: c.midPx,
              volume24h: c.dayNtlVlm,
            },
          ];
        });
        markets.sort((a, b) => Number(b.volume24h) - Number(a.volume24h));
        return json({
          network,
          markets: markets.slice(0, 100),
          total: markets.length,
        });
      }
      case 'market': {
        const interval = query.get('interval') ?? '1h';
        if (!isInterval(interval))
          throw new HttpError(400, 'Unsupported candle interval.');
        const market = await resolveMarket(query.get('coin') ?? 'BTC');
        const { coin } = market;
        const [book, candles] = await Promise.all([
          cached('book:' + coin, 2_000, () => client.getOrderBook({ coin })),
          cached('candles:' + coin + ':' + interval, 15_000, () =>
            client.getCandles({
              coin,
              interval,
              startTime: Date.now() - 48 * intervals[interval],
            }),
          ),
        ]);
        const [bids, asks] = book?.levels ?? [[], []];
        return json({
          network,
          market,
          book: { bids: bids.slice(0, 10), asks: asks.slice(0, 10) },
          candles: candles.map((c) => ({
            time: c.t,
            open: c.o,
            high: c.h,
            low: c.l,
            close: c.c,
            volume: c.v,
          })),
        });
      }
      case 'stream': {
        const market = await resolveMarket(query.get('coin') ?? 'BTC');
        return stream(request, market.coin);
      }
      case 'account': {
        const user = query.get('user') ?? '';
        if (!/^0x[a-fA-F0-9]{40}$/.test(user)) {
          throw new HttpError(
            400,
            'Enter a 0x address with 40 hexadecimal characters.',
          );
        }
        const dex = query.get('dex') ?? '';
        if (dex) {
          const dexes = await cached('dexes', 60_000, () =>
            client.getPerpDexs(),
          );
          if (!dexes.some((item) => item?.name === dex)) {
            throw new HttpError(404, 'Unknown HIP-3 DEX on ' + network + '.');
          }
        }
        const data = await cached(
          'account:' + user.toLowerCase() + ':' + dex,
          5_000,
          async () => {
            const params = dex ? { user, dex } : { user };
            const [perps, spot, orders] = await Promise.all([
              client.getPerpAccountSummary(params),
              client.getSpotBalances({ user }),
              client.getOpenOrders(params),
            ]);
            return {
              accountValue: perps.marginSummary.accountValue,
              positions: perps.assetPositions.map(({ position }) => ({
                coin: position.coin,
                size: position.szi,
                entryPrice: position.entryPx,
                unrealisedPnl: position.unrealizedPnl,
              })),
              spot: spot.balances.filter((b) => Number(b.total) !== 0),
              openOrders: orders,
            };
          },
        );
        return json({ network, user, data });
      }
      case 'orders': {
        const { accountAddress, trading } = tradingClient(request);
        const id = query.get('clientOrderId') ?? '';
        if (!/^0x[a-fA-F0-9]{32}$/.test(id)) {
          throw new HttpError(
            400,
            'clientOrderId must be 0x followed by 32 hexadecimal characters.',
          );
        }
        return json(
          await trading.getOrderStatus({ user: accountAddress, oid: id }),
        );
      }
      default:
        throw new HttpError(404, 'Unknown route.');
    }
  } catch (error) {
    return failure(error);
  }
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  if (
    !request.headers
      .get('content-type')
      ?.toLowerCase()
      .startsWith('application/json')
  ) {
    throw new HttpError(415, 'Send application/json.');
  }
  const reader = request.body?.getReader();
  if (!reader) throw new HttpError(400, 'Missing request body.');
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 4096) {
      await reader.cancel();
      throw new HttpError(413, 'Request body is too large.');
    }
    chunks.push(value);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'Invalid JSON.');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new HttpError(400, 'Expected a JSON object.');
  }
  return parsed as Record<string, unknown>;
}

function decimal(value: unknown, name: string): string {
  if (
    typeof value !== 'string' ||
    !/^(0|[1-9][0-9]{0,11})(\.[0-9]{1,8})?$/.test(value) ||
    Number(value) <= 0
  ) {
    throw new HttpError(400, name + ' must be a positive decimal string.');
  }
  return value;
}

const submitted = new Set<string>();

export async function POST(
  request: Request,
  context: RouteContext,
): Promise<Response> {
  let clientOrderId: string | undefined;
  let sending = false;
  try {
    const { path = [] } = await context.params;
    if (path.length !== 1 || path[0] !== 'orders') {
      throw new HttpError(404, 'Unknown route.');
    }
    const { trading } = tradingClient(request);
    const body = await readJson(request);
    if (typeof body.coin !== 'string')
      throw new HttpError(400, 'coin is required.');
    const market = await resolveMarket(body.coin);
    if (
      typeof body.clientOrderId !== 'string' ||
      !/^0x[a-fA-F0-9]{32}$/.test(body.clientOrderId)
    ) {
      throw new HttpError(
        400,
        'clientOrderId must be 0x followed by 32 hexadecimal characters.',
      );
    }
    clientOrderId = body.clientOrderId.toLowerCase();

    if (body.action === 'cancel') {
      sending = true;
      const result = await trading.cancelOrdersByClientOrderId({
        cancels: [{ asset: market.coin, cloid: clientOrderId }],
      });
      return json({ clientOrderId, result });
    }
    if (body.action !== 'place') {
      throw new HttpError(400, 'action must be place or cancel.');
    }
    if (body.side !== 'buy' && body.side !== 'sell') {
      throw new HttpError(400, 'side must be buy or sell.');
    }
    const price = decimal(body.price, 'price');
    const size = decimal(body.size, 'size');
    const notional = Number(price) * Number(size);
    if (notional < 10 || notional > 100) {
      throw new HttpError(
        400,
        'This test route accepts orders worth 10 to 100 USDC.',
      );
    }
    if (submitted.has(clientOrderId)) {
      throw new HttpError(
        409,
        'This client order ID was already submitted. Check its status.',
      );
    }
    if (submitted.size >= 10_000) {
      throw new HttpError(503, 'Order limit for this server process reached.');
    }
    const order: SubmitLimitOrderRequest = {
      symbol: market.coin,
      side: body.side,
      price,
      size,
      postOnly: true,
      clientOrderId,
    };
    submitted.add(clientOrderId);
    sending = true;
    const result = await trading.submitLimitOrder(order);
    if (result.status !== 'ok') {
      return json({ clientOrderId, result }, 422);
    }
    const status = result.response.data.statuses[0];
    return json(
      { clientOrderId, result },
      !status ||
        (typeof status === 'object' && status !== null && 'error' in status)
        ? 422
        : 200,
    );
  } catch (error) {
    if (sending) {
      console.error(
        'Hyperliquid order request failed:',
        error instanceof Error ? error.message : error,
      );
      return json(
        {
          clientOrderId,
          error:
            'Order outcome unknown. Check the order status before sending another request.',
        },
        502,
      );
    }
    return failure(error);
  }
}

// Run this module directly to serve the same handlers without Next.js.
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const { createServer } = await import('node:http');
  const port = Number(process.env.PORT ?? 3001);
  createServer(async (incoming, outgoing) => {
    const controller = new AbortController();
    outgoing.on('close', () => controller.abort());
    try {
      const base = 'http://127.0.0.1:' + port;
      const url = new URL(incoming.url ?? '/', base);
      const prefix = '/api/hyperliquid/';
      if (!url.pathname.startsWith(prefix)) {
        outgoing.writeHead(404).end();
        return;
      }
      const path = url.pathname
        .slice(prefix.length)
        .split('/')
        .map(decodeURIComponent);
      const method = incoming.method ?? 'GET';
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of incoming) {
        const buffer = Buffer.from(chunk);
        size += buffer.length;
        if (size > 4096) {
          outgoing.writeHead(413).end();
          return;
        }
        chunks.push(buffer);
      }
      const headers = new Headers();
      for (const [key, value] of Object.entries(incoming.headers)) {
        if (typeof value === 'string') headers.set(key, value);
      }
      const request = new Request(url, {
        method,
        headers,
        signal: controller.signal,
        ...(method === 'POST' ? { body: Buffer.concat(chunks) } : {}),
      });
      const context = { params: Promise.resolve({ path }) };
      let response: Response;
      if (method === 'GET') response = await GET(request, context);
      else if (method === 'POST') response = await POST(request, context);
      else response = json({ error: 'Method not allowed.' }, 405);

      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      if (response.body) {
        for await (const chunk of response.body) {
          if (controller.signal.aborted) break;
          outgoing.write(chunk);
        }
      }
      outgoing.end();
    } catch (error) {
      if (!controller.signal.aborted) {
        console.error(error);
        if (!outgoing.headersSent) outgoing.writeHead(500);
        outgoing.end();
      }
    }
  }).listen(port, '127.0.0.1', () => {
    console.log('Hyperliquid handler listening on http://127.0.0.1:' + port);
  });
}
