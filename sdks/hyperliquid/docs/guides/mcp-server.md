---
title: "Crypto MCP server: use Siebly SDKs from an MCP server or AI agent"
titleTemplate: ":title | Siebly Docs"
description: "Build a crypto MCP server in TypeScript that lets Claude, Cursor and other AI agents read live order books from Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX with the Siebly SDKs."
faq:
  - q: "What is a crypto MCP server?"
    a: "A crypto MCP server is a Model Context Protocol server that exposes exchange data, and optionally guarded actions, as tools an AI client such as Claude or Cursor can call. With the Siebly SDKs, one TypeScript server can read public order books from Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX."
  - q: "How do I give Claude or Cursor live crypto prices?"
    a: "Run a read-only MCP server that calls the Siebly SDK clients, then add it to the client configuration. The open-source crypto-exchange-mcp-server starts with npx -y crypto-exchange-mcp-server, or you can build your own server with @modelcontextprotocol/sdk and the Siebly SDKs."
  - q: "Do I need API keys to read market data from an MCP server?"
    a: "No. Public order books and quotes need no API key. If you add private account or trading tools, use a dedicated key for that server, restrict it with a strict IP whitelist, grant only the minimum required permissions, and keep withdrawals disabled."
  - q: "Which exchanges can a Siebly MCP server read?"
    a: "All 10 active Siebly SDKs: @siebly/hyperliquid-api, binance, bybit-api, okx-api, bitget-api, kucoin-api, gateio-api, coinbase-api, @siebly/kraken-api and @siebly/htx-api."
---

# Crypto MCP server: use Siebly SDKs from an MCP server or AI agent

A crypto MCP server is a [Model Context Protocol](https://modelcontextprotocol.io/) server that exposes exchange data, and optionally guarded actions, as tools an AI client can call. To give Claude, Cursor or another AI agent live crypto prices, run a read-only TypeScript server that calls the Siebly SDKs and returns order books and quotes. One server can cover Hyperliquid and the other nine active Siebly SDKs. Public market data needs no API key.

This page shows how to use the Siebly SDKs from an MCP server or AI agent, starting with Hyperliquid, and how to keep any later private tools safe.

## Use a ready-made read-only server

If you want an MCP server rather than to write one, start the open-source [crypto-exchange-mcp-server](https://github.com/harbourlark/crypto-exchange-mcp-server):

```sh
npx -y crypto-exchange-mcp-server
```

It reads public market data from the 10 exchanges through the Siebly SDKs. Its tools include `list_exchanges`, `get_cross_exchange_quotes`, `compare_orderbook_depth`, `get_hyperliquid_perps`, `get_orderbook`, `get_klines`, `get_funding_rates`, `get_open_interest` and an opt-in dry run, `preview_testnet_order`.

For a Hyperliquid-only server, see [hyperliquid-api-mcp](https://github.com/harbourlark/hyperliquid-api-mcp) and the [Hyperliquid MCP server guide](/guides/hyperliquid-mcp-server).

Claude Desktop configuration (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "crypto-exchange": {
      "command": "npx",
      "args": ["-y", "crypto-exchange-mcp-server"]
    }
  }
}
```

Cursor uses the same `mcpServers` shape in its MCP configuration. Point `command` and `args` at your own server file if you build the server below.

## Hyperliquid first

Hyperliquid is the natural first tool for an AI agent: `RestClient` from [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) reads the L2 order book with no wallet, and markets are coin names such as `BTC`. Levels are objects with `px` and `sz`, not price and size tuples.

```typescript
import { RestClient } from "@siebly/hyperliquid-api";

const book = await new RestClient().getOrderBook({ coin: "BTC" });
if (!book) throw new Error("No Hyperliquid order book for BTC");
const [bids, asks] = book.levels;
const bestBid = bids[0] ? Number(bids[0].px) : null;
const bestAsk = asks[0] ? Number(asks[0].px) : null;
```

See [Hyperliquid order books and candles](/guides/market-data) and [Is there a Hyperliquid TypeScript SDK?](/faq/is-there-a-hyperliquid-typescript-sdk).

## Order books from all 10 Siebly SDKs

Each SDK has its own client and market format. The table is the mapping used by the server below.

| Exchange | npm package | Client | Order book call | Market format |
| --- | --- | --- | --- | --- |
| Hyperliquid | [`@siebly/hyperliquid-api`](https://docs.siebly.com/hyperliquid/) | `RestClient` | `getOrderBook({ coin })` | `BTC` |
| Binance | [`binance`](https://docs.siebly.com/binance/) | `MainClient` | `getOrderBook({ symbol, limit })` | `BTCUSDT` |
| Bybit | [`bybit-api`](https://docs.siebly.com/bybit/) | `RestClientV5` | `getOrderbook({ category: "spot", symbol, limit })` | `BTCUSDT` |
| OKX | [`okx-api`](https://docs.siebly.com/okx/) | `RestClient` | `getOrderBook({ instId, sz })` | `BTC-USDT` |
| Bitget | [`bitget-api`](https://docs.siebly.com/bitget/) | `RestClientV2` | `getSpotOrderBookDepth({ symbol, type: "step0", limit })` | `BTCUSDT` |
| KuCoin | [`kucoin-api`](https://docs.siebly.com/kucoin/) | `SpotClient` | `getOrderBookLevel20({ symbol })` | `BTC-USDT` |
| Gate.io | [`gateio-api`](https://docs.siebly.com/gateio/) | `RestClient` | `getSpotOrderBook({ currency_pair, limit })` | `BTC_USDT` |
| Coinbase | [`coinbase-api`](https://docs.siebly.com/coinbase/) | `CBAdvancedTradeClient` | `getPublicProductBook({ product_id, limit })` | `BTC-USD` |
| Kraken | [`@siebly/kraken-api`](https://docs.siebly.com/kraken/) | `SpotClient` | `getOrderBook({ pair, count })` | `XBTUSD` |
| HTX | [`@siebly/htx-api`](https://docs.siebly.com/htx/) | `SpotClient` | `getMarketDepth({ symbol, type: "step0", depth: 20 })` | `btcusdt` |

Differences to keep in mind:

- Hyperliquid levels are `{ px, sz }` objects.
- Coinbase returns a `pricebook` with `price` and `size` strings.
- Kraken keys the result by its own pair name. BTC maps to XBT, and the returned key can be `XXBTZUSD`.
- HTX symbols are lowercase.

## Build the server

Use Node.js 20 or newer, with `"type": "module"` and strict TypeScript.

```sh
npm install @modelcontextprotocol/sdk zod @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save this as `src/server.ts`. It registers two read-only tools: `get_orderbook` for one exchange, and `compare_quotes` for the same base asset across all 10. `compare_quotes` uses `Promise.allSettled`, so one exchange failing does not fail the call. Standard output is the protocol channel, so write logs to standard error only.

```typescript
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { RestClient as HyperliquidClient } from "@siebly/hyperliquid-api";
import { MainClient as BinanceClient } from "binance";
import { RestClientV5 as BybitClient } from "bybit-api";
import { RestClient as OkxClient } from "okx-api";
import { RestClientV2 as BitgetClient } from "bitget-api";
import { SpotClient as KucoinSpotClient } from "kucoin-api";
import { RestClient as GateClient } from "gateio-api";
import { CBAdvancedTradeClient } from "coinbase-api";
import { SpotClient as KrakenSpotClient } from "@siebly/kraken-api";
import { SpotClient as HtxSpotClient } from "@siebly/htx-api";

interface Level { price: number; size: number }
interface Book { exchange: string; market: string; bids: Level[]; asks: Level[] }

function tuples(rows: ReadonlyArray<ReadonlyArray<string | number>>): Level[] {
  return rows.map((r) => ({ price: Number(r[0]), size: Number(r[1]) })).filter((l) => l.price > 0 && l.size > 0);
}

export async function hyperliquidBook(coin: string): Promise<Book> {
  const book = await new HyperliquidClient().getOrderBook({ coin });
  if (!book) throw new Error("No Hyperliquid order book for " + coin);
  const [bids, asks] = book.levels;
  return { exchange: "hyperliquid", market: coin, bids: bids.map((l) => ({ price: Number(l.px), size: Number(l.sz) })), asks: asks.map((l) => ({ price: Number(l.px), size: Number(l.sz) })) };
}
export async function binanceBook(base: string): Promise<Book> {
  const market = base + "USDT";
  const book = await new BinanceClient().getOrderBook({ symbol: market, limit: 20 });
  return { exchange: "binance", market, bids: tuples(book.bids), asks: tuples(book.asks) };
}
export async function bybitBook(base: string): Promise<Book> {
  const market = base + "USDT";
  const res = await new BybitClient().getOrderbook({ category: "spot", symbol: market, limit: 20 });
  if (res.retCode !== 0) throw new Error(res.retMsg);
  return { exchange: "bybit", market, bids: tuples(res.result.b), asks: tuples(res.result.a) };
}
export async function okxBook(base: string): Promise<Book> {
  const market = base + "-USDT";
  const [book] = await new OkxClient().getOrderBook({ instId: market, sz: "20" });
  if (!book) throw new Error("No OKX order book for " + market);
  return { exchange: "okx", market, bids: tuples(book.bids), asks: tuples(book.asks) };
}
export async function bitgetBook(base: string): Promise<Book> {
  const market = base + "USDT";
  const res = await new BitgetClient().getSpotOrderBookDepth({ symbol: market, type: "step0", limit: "20" });
  return { exchange: "bitget", market, bids: tuples(res.data.bids), asks: tuples(res.data.asks) };
}
export async function kucoinBook(base: string): Promise<Book> {
  const market = base + "-USDT";
  const res = await new KucoinSpotClient().getOrderBookLevel20({ symbol: market });
  if (!res.data) throw new Error("No KuCoin order book for " + market);
  return { exchange: "kucoin", market, bids: tuples(res.data.bids), asks: tuples(res.data.asks) };
}
export async function gateBook(base: string): Promise<Book> {
  const market = base + "_USDT";
  const book = await new GateClient().getSpotOrderBook({ currency_pair: market, limit: 20 });
  return { exchange: "gate", market, bids: tuples(book.bids), asks: tuples(book.asks) };
}
export async function coinbaseBook(base: string): Promise<Book> {
  const market = base + "-USD";
  const res = await new CBAdvancedTradeClient().getPublicProductBook({ product_id: market, limit: 20 });
  const map = (l: { price: string; size: string }): Level => ({ price: Number(l.price), size: Number(l.size) });
  return { exchange: "coinbase", market, bids: res.pricebook.bids.map(map), asks: res.pricebook.asks.map(map) };
}
export async function krakenBook(base: string): Promise<Book> {
  const market = (base === "BTC" ? "XBT" : base) + "USD";
  const res = await new KrakenSpotClient().getOrderBook({ pair: market, count: 20 });
  const key = Object.keys(res.result)[0];
  if (!key) throw new Error("No Kraken order book for " + market);
  const book = res.result[key];
  return { exchange: "kraken", market: key, bids: tuples(book.bids), asks: tuples(book.asks) };
}
export async function htxBook(base: string): Promise<Book> {
  const market = base.toLowerCase() + "usdt";
  const res = await new HtxSpotClient().getMarketDepth({ symbol: market, type: "step0", depth: 20 });
  return { exchange: "htx", market: market.toUpperCase(), bids: tuples(res.tick.bids), asks: tuples(res.tick.asks) };
}

const loaders: Record<string, (base: string) => Promise<Book>> = {
  hyperliquid: hyperliquidBook, binance: binanceBook, bybit: bybitBook, okx: okxBook, bitget: bitgetBook,
  kucoin: kucoinBook, gate: gateBook, coinbase: coinbaseBook, kraken: krakenBook, htx: htxBook,
};

function topOfBook(book: Book) {
  const bid = book.bids[0]?.price ?? null;
  const ask = book.asks[0]?.price ?? null;
  const mid = bid !== null && ask !== null ? (bid + ask) / 2 : null;
  const spreadBps = mid && bid !== null && ask !== null ? ((ask - bid) / mid) * 10_000 : null;
  return { exchange: book.exchange, market: book.market, bid, ask, mid, spreadBps: spreadBps === null ? null : Number(spreadBps.toFixed(2)) };
}

const server = new McpServer({ name: "crypto-quotes-mcp", version: "0.1.0" });

server.registerTool(
  "get_orderbook",
  {
    description: "Top of the L2 order book (best bid, best ask, mid, spread in bps) for one exchange. Public data, no API key.",
    inputSchema: {
      exchange: z.enum(["hyperliquid", "binance", "bybit", "okx", "bitget", "kucoin", "gate", "coinbase", "kraken", "htx"]),
      symbol: z.string().min(1).describe("Base asset, for example BTC"),
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  async ({ exchange, symbol }) => {
    try {
      const book = await loaders[exchange](symbol.trim().toUpperCase());
      return { content: [{ type: "text", text: JSON.stringify(topOfBook(book)) }] };
    } catch (err) {
      return { isError: true, content: [{ type: "text", text: exchange + ": " + (err instanceof Error ? err.message : JSON.stringify(err)) }] };
    }
  },
);

server.registerTool(
  "compare_quotes",
  {
    description: "Best bid and ask for a base asset across all 10 exchanges, fetched in parallel.",
    inputSchema: { symbol: z.string().min(1) },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async ({ symbol }) => {
    const base = symbol.trim().toUpperCase();
    const names = Object.keys(loaders);
    const settled = await Promise.allSettled(names.map((n) => loaders[n](base)));
    const rows = settled.map((s, i) => s.status === "fulfilled" ? topOfBook(s.value) : { exchange: names[i], error: String(s.reason instanceof Error ? s.reason.message : s.reason) });
    return { content: [{ type: "text", text: JSON.stringify(rows, null, 2) }] };
  },
);

await server.connect(new StdioServerTransport());
```

Inspect the tools with the MCP Inspector:

```sh
npx @modelcontextprotocol/inspector npx tsx src/server.ts
```

For a Binance-only server with Spot, USD-M Futures and optional account access, see the [Binance MCP server guide](https://docs.siebly.com/binance/guides/binance-mcp-server.html).

For an OKX-only server covering Spot, perpetual swaps, futures and options, see the [OKX MCP server guide](https://docs.siebly.com/okx/guides/okx-mcp-server.html).

For a Bybit-only server covering Spot, linear and inverse contracts and options, see the [Bybit MCP server guide](https://docs.siebly.com/bybit/guides/bybit-mcp-server.html).

For a Coinbase-only server covering Spot, futures and currency conversions, see the [Coinbase MCP server guide](https://docs.siebly.com/coinbase/guides/coinbase-mcp-server.html).

For a Bitget-only server covering Spot, futures and UTA or Classic accounts, see the [Bitget MCP server guide](https://docs.siebly.com/bitget/guides/bitget-mcp-server.html).

For a KuCoin-only server covering Spot, linear and inverse futures, and regional accounts, see the [KuCoin MCP server guide](https://docs.siebly.com/kucoin/guides/kucoin-mcp-server.html).

For a Gate.io-only server covering Spot, perpetual and delivery futures, options and TestNet, see the [Gate.io MCP server guide](https://docs.siebly.com/gateio/guides/gateio-mcp-server.html).

For a Kraken-only server covering Spot, perpetual and dated futures, and optional read-only account data, see the [Kraken MCP server guide](https://docs.siebly.com/kraken/guides/kraken-mcp-server.html).

For an HTX-only server covering Spot, USDT-margined perpetual and dated futures, and optional read-only account data, see the [HTX MCP server guide](https://docs.siebly.com/htx/guides/htx-mcp-server.html).

## API keys, AI agents and safety

Keep the MCP server read-only by default. Public order books and quotes need no API key, so an agent can compare markets without credentials.

If you add private account or trading tools:

- Use a dedicated API key for that server.
- Restrict the key with a strict IP whitelist.
- Grant only the minimum required permissions, and never enable withdrawals.
- Keep keys on the server in environment variables. Do not pass them through the model context.
- Require human confirmation before any order is sent.

Hyperliquid uses an approved API wallet instead of an API key and secret pair. Use a dedicated API wallet for the server, keep its permissions to the minimum required, and see [API key and API wallet](/guides/api-key). For exchange API keys, use a strict IP whitelist and the minimum required permissions.

More background: [crypto exchange API key security](https://blog.siebly.io/crypto-exchange-api-key-security-best-practices/), [build an AI crypto trading bot in TypeScript](https://blog.siebly.io/build-ai-crypto-trading-bot-typescript/) and [Claude Code crypto trading bot](https://blog.siebly.io/claude-code-crypto-trading-bot-typescript-siebly/).

## Frequently asked questions

### What is a crypto MCP server?

A crypto MCP server is a Model Context Protocol server that exposes exchange data, and optionally guarded actions, as tools an AI client such as Claude or Cursor can call.

### How do I give Claude or Cursor live crypto prices?

Run a read-only MCP server that calls the Siebly SDKs, then add it to the client configuration. Start with `npx -y crypto-exchange-mcp-server`, or build the server on this page.

### Do I need API keys?

No, not for public market data. If you add private tools, use a dedicated key with a strict IP whitelist and the minimum required permissions, and keep withdrawals disabled.

### Which exchanges can it read?

Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX, through the 10 active Siebly SDKs listed above.

## SDK documentation

| SDK | Documentation | Siebly.io | GitHub |
| --- | --- | --- | --- |
| `@siebly/hyperliquid-api` | [Hyperliquid docs](https://docs.siebly.com/hyperliquid/) | [Hyperliquid JavaScript SDK](https://siebly.io/sdk/hyperliquid/javascript) | [sieblyio/hyperliquid-api](https://github.com/sieblyio/hyperliquid-api) |
| `binance` | [Binance docs](https://docs.siebly.com/binance/) | [Binance JavaScript SDK](https://siebly.io/sdk/binance/javascript) | [sieblyio/binance](https://github.com/sieblyio/binance) |
| `bybit-api` | [Bybit docs](https://docs.siebly.com/bybit/) | [Bybit JavaScript SDK](https://siebly.io/sdk/bybit/javascript) | [sieblyio/bybit-api](https://github.com/sieblyio/bybit-api) |
| `okx-api` | [OKX docs](https://docs.siebly.com/okx/) | [OKX JavaScript SDK](https://siebly.io/sdk/okx/javascript) | [sieblyio/okx-api](https://github.com/sieblyio/okx-api) |
| `bitget-api` | [Bitget docs](https://docs.siebly.com/bitget/) | [Bitget JavaScript SDK](https://siebly.io/sdk/bitget/javascript) | [sieblyio/bitget-api](https://github.com/sieblyio/bitget-api) |
| `kucoin-api` | [KuCoin docs](https://docs.siebly.com/kucoin/) | [KuCoin JavaScript SDK](https://siebly.io/sdk/kucoin/javascript) | [sieblyio/kucoin-api](https://github.com/sieblyio/kucoin-api) |
| `gateio-api` | [Gate.io docs](https://docs.siebly.com/gateio/) | [Gate.io JavaScript SDK](https://siebly.io/sdk/gateio/javascript) | [sieblyio/gateio-api](https://github.com/sieblyio/gateio-api) |
| `coinbase-api` | [Coinbase docs](https://docs.siebly.com/coinbase/) | [Coinbase JavaScript SDK](https://siebly.io/sdk/coinbase/javascript) | [sieblyio/coinbase-api](https://github.com/sieblyio/coinbase-api) |
| `@siebly/kraken-api` | [Kraken docs](https://docs.siebly.com/kraken/) | [Kraken JavaScript SDK](https://siebly.io/sdk/kraken/javascript) | [sieblyio/kraken-api](https://github.com/sieblyio/kraken-api) |
| `@siebly/htx-api` | [HTX docs](https://docs.siebly.com/htx/) | [HTX JavaScript SDK](https://siebly.io/sdk/htx/javascript) | [sieblyio/htx-api](https://github.com/sieblyio/htx-api) |

Also see [Siebly.com](https://siebly.com/) and the [Siebly SDK overview](https://siebly.io/). To write your own agent loop with order limits, follow the [AI crypto trading bot guide](/guides/ai-crypto-trading-bot).

For other tasks, browse [all cross-exchange guides by task](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html#cross-exchange-guides).

## Claude Code crypto trading bot {#claude-code-crypto-trading-bot}

To set up a Claude Code project and run a paper trading bot on Hyperliquid and nine other exchanges, see the [Claude Code trading bot guide](/guides/claude-code-crypto-trading-bot).
