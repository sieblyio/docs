import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  McpServer,
  ResourceTemplate,
} from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import {
  RestClient,
  type Candle,
  type FundingHistory,
  type GetCandlesRequest,
  type PerpMetaAndAssetContexts,
  type ResolvedAsset,
} from '@siebly/hyperliquid-api';
import { z } from 'zod';

const HOUR = 60 * 60 * 1000;
const marketSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .describe('BTC for a perpetual, HYPE/USDC for Spot, or xyz:NVDA for HIP-3');
const addressSchema = z
  .string()
  .regex(/^0x[a-fA-F0-9]{40}$/, 'Use the public address of the main account')
  .describe('Public 0x address of the main account or subaccount');
const dexSchema = z
  .string()
  .max(64)
  .optional()
  .describe('HIP-3 DEX name, for example xyz. Omit for the main perp DEX');

const readOnly = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};

function candleSummary(candles: Candle[]) {
  const first = candles[0];
  const last = candles[candles.length - 1];
  if (!first || !last) return null;
  const open = Number(first.o);
  const close = Number(last.c);
  let volume = 0;
  let notional = 0;
  for (const candle of candles) {
    volume += Number(candle.v);
    notional += Number(candle.v) * Number(candle.c);
  }
  return {
    count: candles.length,
    from: new Date(first.t).toISOString(),
    to: new Date(last.T).toISOString(),
    open,
    close,
    high: Math.max(...candles.map((c) => Number(c.h))),
    low: Math.min(...candles.map((c) => Number(c.l))),
    changePercent: open === 0 ? null : ((close - open) / open) * 100,
    volume,
    closingPriceWeightedAverage: volume === 0 ? null : notional / volume,
  };
}

export function createHyperliquidMcpServer(
  options: { testnet?: boolean; cacheMs?: number } = {},
): McpServer {
  const testnet = options.testnet ?? false;
  const cacheMs = options.cacheMs ?? 5000;
  const network = testnet ? 'testnet' : 'mainnet';
  // This server never receives a private key.
  const client = new RestClient({ testnet });
  const server = new McpServer(
    { name: 'hyperliquid-mcp-server', version: '1.0.0' },
    {
      instructions:
        'Read-only access to public Hyperliquid data. Resolve unfamiliar market names with list_hyperliquid_markets.',
    },
  );

  const cache = new Map<string, { expires: number; value: Promise<unknown> }>();
  function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
    const now = Date.now();
    const hit = cache.get(key);
    if (hit && hit.expires > now) return hit.value as Promise<T>;
    for (const [k, entry] of cache) {
      if (entry.expires <= now) cache.delete(k);
    }
    if (cache.size >= 200) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    const value = Promise.resolve().then(load);
    cache.set(key, { expires: now + cacheMs, value });
    value.catch(() => {
      if (cache.get(key)?.value === value) cache.delete(key);
    });
    return value;
  }

  const payload = (data: unknown) =>
    JSON.stringify({ network, retrievedAt: new Date().toISOString(), data });

  async function result(load: () => Promise<unknown>): Promise<CallToolResult> {
    try {
      const data = await load();
      return { content: [{ type: 'text', text: payload(data) }] };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('Hyperliquid MCP request failed:', message);
      return {
        isError: true,
        content: [{ type: 'text', text: message }],
      };
    }
  }

  function contexts(dex?: string): Promise<PerpMetaAndAssetContexts> {
    return cached('contexts:' + (dex ?? ''), () =>
      client.getPerpAssetContexts(dex ? { dex } : {}),
    );
  }

  function resolve(market: string): Promise<ResolvedAsset> {
    return cached('asset:' + market, () => client.resolveAsset(market));
  }

  async function snapshot(market: string, depth: number) {
    const asset = await resolve(market);
    const coin = asset.canonicalName;
    return cached('snapshot:' + coin + ':' + depth, async () => {
      const book = await client.getOrderBook({ coin });
      if (!book) throw new Error('No Hyperliquid order book for ' + market);
      const [bids, asks] = book.levels;
      const bid = bids[0] ? Number(bids[0].px) : null;
      const ask = asks[0] ? Number(asks[0].px) : null;
      const mid = bid !== null && ask !== null ? (bid + ask) / 2 : null;
      let perpetual = null;
      if (asset.kind === 'perp' || asset.kind === 'hip3') {
        const dex = asset.kind === 'hip3' ? coin.split(':')[0] : undefined;
        const [meta, assets] = await contexts(dex);
        const index = meta.universe.findIndex((row) => row.name === coin);
        const context = assets[index];
        if (context) {
          perpetual = {
            markPrice: context.markPx,
            oraclePrice: context.oraclePx,
            hourlyFundingRate: context.funding,
            openInterest: context.openInterest,
            volume24h: context.dayNtlVlm,
            previousDayPrice: context.prevDayPx,
          };
        }
      }
      return {
        market,
        coin,
        kind: asset.kind,
        sizeDecimals: asset.szDecimals ?? null,
        bookTime: new Date(book.time).toISOString(),
        bestBid: bid,
        bestAsk: ask,
        mid,
        spreadBps:
          bid !== null && ask !== null && mid
            ? ((ask - bid) / mid) * 10000
            : null,
        bids: bids.slice(0, depth),
        asks: asks.slice(0, depth),
        perpetual,
      };
    });
  }

  async function markets(dex?: string, search?: string, limit = 25) {
    const [meta, assets] = await contexts(dex);
    const query = search?.toLowerCase();
    const rows = meta.universe.flatMap((asset, index) => {
      const context = assets[index];
      if (asset.isDelisted || !context) return [];
      if (query && !asset.name.toLowerCase().includes(query)) return [];
      return [
        {
          name: asset.name,
          markPrice: context.markPx,
          hourlyFundingRate: context.funding,
          openInterest: context.openInterest,
          volume24h: context.dayNtlVlm,
        },
      ];
    });
    rows.sort((a, b) => Number(b.volume24h) - Number(a.volume24h));
    return {
      dex: dex || 'main',
      matchingMarkets: rows.length,
      markets: rows.slice(0, limit),
    };
  }

  server.registerTool(
    'list_hyperliquid_markets',
    {
      title: 'List Hyperliquid markets',
      description:
        'List active Hyperliquid perpetual markets by 24-hour volume, or list HIP-3 DEXs.',
      inputSchema: {
        dex: dexSchema,
        search: z.string().max(64).optional(),
        limit: z.number().int().min(1).max(100).default(25),
        listDexs: z
          .boolean()
          .default(false)
          .describe('Return the available HIP-3 DEX names instead'),
      },
      annotations: readOnly,
    },
    ({ dex, search, limit, listDexs }) =>
      result(async () => {
        if (listDexs) {
          const dexs = await cached('dexs', () => client.getPerpDexs());
          return dexs.flatMap((d) =>
            d ? [{ name: d.name, fullName: d.fullName }] : [],
          );
        }
        return markets(dex, search, limit);
      }),
  );

  server.registerTool(
    'get_hyperliquid_snapshot',
    {
      title: 'Get a Hyperliquid market snapshot',
      description:
        'Get the order book and spread for a Hyperliquid perpetual, Spot or HIP-3 market, with funding and open interest for perpetuals.',
      inputSchema: {
        market: marketSchema,
        depth: z.number().int().min(1).max(20).default(5),
      },
      annotations: readOnly,
    },
    ({ market, depth }) => result(() => snapshot(market, depth)),
  );

  server.registerTool(
    'get_hyperliquid_history',
    {
      title: 'Get Hyperliquid candle and funding history',
      description:
        'Summarise recent Hyperliquid candles and return funding history for perpetual markets.',
      inputSchema: {
        market: marketSchema,
        interval: z.enum(['5m', '15m', '1h', '4h', '1d']).default('1h'),
        hours: z.number().int().min(1).max(168).default(24),
      },
      annotations: readOnly,
    },
    ({ market, interval, hours }) =>
      result(async () => {
        const asset = await resolve(market);
        const coin = asset.canonicalName;
        return cached(
          ['history', coin, interval, hours].join('|'),
          async () => {
            const endTime = Date.now();
            const startTime = endTime - hours * HOUR;
            const request: GetCandlesRequest = {
              coin,
              interval,
              startTime,
              endTime,
            };
            const fundingPromise: Promise<FundingHistory[]> =
              asset.kind === 'perp' || asset.kind === 'hip3'
                ? client.getFundingHistory({ coin, startTime, endTime })
                : Promise.resolve([]);
            const [candles, funding] = await Promise.all([
              client.getCandles(request),
              fundingPromise,
            ]);
            return {
              market,
              coin,
              kind: asset.kind,
              interval,
              candles: candleSummary(candles),
              funding: funding.length
                ? {
                    count: funding.length,
                    averageHourlyRate:
                      funding.reduce(
                        (sum, row) => sum + Number(row.fundingRate),
                        0,
                      ) / funding.length,
                    latest: funding[funding.length - 1],
                  }
                : null,
            };
          },
        );
      }),
  );

  async function account(user: string, dex?: string) {
    return cached(
      ['account', user.toLowerCase(), dex ?? ''].join('|'),
      async () => {
        const params = dex ? { user, dex } : { user };
        const [perps, spot, orders] = await Promise.all([
          client.getPerpAccountSummary(params),
          client.getSpotBalances({ user }),
          client.getOpenOrders(params),
        ]);
        return {
          user,
          dex: dex || 'main',
          accountValue: perps.marginSummary.accountValue,
          positions: perps.assetPositions.map(({ position }) => ({
            coin: position.coin,
            size: position.szi,
            entryPrice: position.entryPx,
            liquidationPrice: position.liquidationPx,
            unrealisedPnl: position.unrealizedPnl,
          })),
          spotBalances: spot.balances.filter((b) => Number(b.total) !== 0),
          openOrderCount: orders.length,
          openOrders: orders.slice(0, 50),
        };
      },
    );
  }

  server.registerTool(
    'get_hyperliquid_account',
    {
      title: 'Get a public Hyperliquid account',
      description:
        'Read positions, Spot balances and open orders for a public Hyperliquid address. No private key is needed.',
      inputSchema: { user: addressSchema, dex: dexSchema },
      annotations: readOnly,
    },
    ({ user, dex }) => result(() => account(user, dex)),
  );

  server.registerResource(
    'hyperliquid-markets',
    'hyperliquid://markets/main',
    {
      title: 'Hyperliquid perpetual markets',
      description:
        'The 25 main Hyperliquid perpetual markets by 24-hour volume',
      mimeType: 'application/json',
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'application/json',
          text: payload(await markets()),
        },
      ],
    }),
  );

  server.registerResource(
    'hyperliquid-market',
    new ResourceTemplate('hyperliquid://market/{market}', { list: undefined }),
    {
      title: 'Hyperliquid market',
      description:
        'A market snapshot. Encode special characters, for example HYPE%2FUSDC.',
      mimeType: 'application/json',
    },
    async (uri, variables) => {
      const raw = variables.market;
      if (typeof raw !== 'string') throw new Error('Specify one market');
      const market = marketSchema.parse(decodeURIComponent(raw));
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: payload(await snapshot(market, 5)),
          },
        ],
      };
    },
  );

  server.registerPrompt(
    'hyperliquid_market_report',
    {
      title: 'Hyperliquid market report',
      description: 'Prepare a factual report on a Hyperliquid market',
      argsSchema: { market: marketSchema },
    },
    ({ market }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text:
              'Read Hyperliquid ' +
              network +
              ' data for ' +
              JSON.stringify(market) +
              ' with get_hyperliquid_snapshot and get_hyperliquid_history. ' +
              'Describe the spread, order book depth, recent price range, volume and funding. ' +
              'Include the network and retrieval time, and say when data is unavailable.',
          },
        },
      ],
    }),
  );

  return server;
}

async function demo(testnet: boolean, user?: string) {
  const server = createHyperliquidMcpServer({ testnet });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'hyperliquid-demo', version: '1.0.0' });
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  try {
    const tools = await client.listTools();
    console.log('Tools:', tools.tools.map((tool) => tool.name).join(', '));
    const calls: Array<{ name: string; arguments: Record<string, unknown> }> = [
      { name: 'list_hyperliquid_markets', arguments: { limit: 3 } },
      {
        name: 'get_hyperliquid_snapshot',
        arguments: { market: 'BTC', depth: 2 },
      },
      {
        name: 'get_hyperliquid_snapshot',
        arguments: { market: 'HYPE/USDC', depth: 2 },
      },
      {
        name: 'get_hyperliquid_history',
        arguments: { market: 'ETH', hours: 6 },
      },
    ];
    if (user) {
      calls.push({ name: 'get_hyperliquid_account', arguments: { user } });
    }
    for (const call of calls) {
      const response = await client.callTool(call);
      if (!Array.isArray(response.content)) {
        throw new Error('Unexpected response from ' + call.name);
      }
      const text = response.content
        .flatMap((item) => (item.type === 'text' ? [String(item.text)] : []))
        .join('\n');
      console.log(call.name, text);
      if (response.isError) process.exitCode = 1;
    }
  } finally {
    await client.close();
    await server.close();
  }
}

async function main() {
  const args = process.argv.slice(2);
  let testnet = process.env.HYPERLIQUID_TESTNET === 'true';
  let runDemo = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--testnet') testnet = true;
    else if (arg === '--demo') runDemo = true;
    else if (arg === '--user' && args[i + 1]) i++;
    else throw new Error('Unknown or incomplete argument: ' + String(arg));
  }
  if (runDemo) {
    const index = args.indexOf('--user');
    const user = index >= 0 ? addressSchema.parse(args[index + 1]) : undefined;
    await demo(testnet, user);
    return;
  }
  const server = createHyperliquidMcpServer({ testnet });
  let closing = false;
  const close = async () => {
    if (closing) return;
    closing = true;
    await server.close();
  };
  process.once('SIGINT', () => void close());
  process.once('SIGTERM', () => void close());
  await server.connect(new StdioServerTransport());
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
