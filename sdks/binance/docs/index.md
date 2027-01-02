---
title: "Binance TypeScript & JavaScript SDK for Node.js"
description: "Open-source Binance TypeScript and JavaScript SDK for Node.js (binance). Unified typed REST and WebSocket clients for Spot, USD-M Futures, COIN-M Futures and Portfolio Margin."
faq:
  - q: "How do I use the Binance TypeScript SDK without an API key?"
    a: "Install binance and create new MainClient(). Public requests such as getSymbolPriceTicker(), getOrderBook() and getKlines() work without credentials. The Binance TypeScript project guide includes the compiler settings; the Node.js project guide shows the same SDK in plain JavaScript with import or require()."
  - q: "Which Binance client should I use for Spot and Futures?"
    a: "Use MainClient for Binance Spot, USDMClient for USD-M Futures and CoinMClient for COIN-M Futures. The Binance Futures API guide covers both futures clients, including positions and live streams."
  - q: "How do I connect to the Binance API with an API key?"
    a: "Pass api_key and api_secret to the client. The SDK detects HMAC, RSA and Ed25519 keys from the secret. Restrict the key with a strict IP whitelist, grant only the minimum required permissions and disable withdrawals. If Binance returns error -2015, follow Binance API key troubleshooting and check the key's environment, IP restrictions and permissions."
  - q: "What is the difference between Binance Testnet and demo trading?"
    a: "Testnet and Binance Demo Trading are separate environments with their own API keys. Set testnet: true for Testnet, or demoTrading: true with testnet: false for demo trading. Configure REST and WebSocket clients separately. See Binance testing environments."
  - q: "Why does the Binance API return HTTP 429 or 418?"
    a: "HTTP 429 means a request or order limit was reached. Continuing to send requests can lead to HTTP 418 and an automatic IP ban. Wait for the Retry-After period, monitor getRateLimitStates() and move continuous market data to WebSocket streams. See Binance API rate limits."
  - q: "Can I build a Binance trading bot or connect TradingView alerts?"
    a: "Yes. The crypto trading bot guide reads closed candles and places orders across Binance and nine other exchanges. To act on alerts instead, run the authenticated receiver in the TradingView webhook guide."
---

<script setup>
import sdk from './.vitepress/generated.json';
</script>

# Binance TypeScript & JavaScript API SDK

[`binance`](https://www.npmjs.com/package/binance) provides TypeScript and JavaScript clients for Binance Spot, USD-M Futures, COIN-M Futures and Portfolio Margin REST and WebSocket APIs in one package. Keep API keys locked down with strict IP whitelists and minimum required permissions.

Start with a public price request, subscribe to market updates, or connect an account to place and manage orders.

<p class="sdk-release">JavaScript &amp; TypeScript <span>·</span> v{{ sdk.version }} <span>·</span> {{ sdk.license }} license</p>

## Installation

<!--@include: ./.vitepress/snippets/installation.md-->

## First request {#usage}

Save the following JavaScript as `prices.mjs` after installing the package. It reads the bid and ask for BTCUSDT and calculates the spread without an API key.

```js
import { MainClient } from 'binance';

const client = new MainClient();
const book = await client.getOrderBook({ symbol: 'BTCUSDT', limit: 5 });
const bid = book.bids[0];
const ask = book.asks[0];

if (!bid || !ask) {
  throw new Error('The BTCUSDT order book has an empty side.');
}

console.log({
  bid: bid[0],
  ask: ask[0],
  spread: (Number(ask[0]) - Number(bid[0])).toFixed(2),
});
```

Run `node prices.mjs`. The example stops with an error if either side of the order book is empty. For TypeScript project setup, see the [Node.js quickstart](/getting-started). The [Binance API guide](/guides/binance-api-nodejs#binance-api-products) adds a reusable module and JSON server for Spot, USD-M Futures and COIN-M Futures.

To save Binance historical candles alongside data from nine other exchanges, [synchronise closed candles to SQLite](/guides/crypto-exchange-api-typescript#historical-candles). Later runs download only the candles missing from the database.

## Build a Binance market monitor in TypeScript {#binance-market-monitor}

This read-only module retrieves Binance Spot prices, order books and candles, streams live prices over WebSocket and serves a local browser dashboard. Install `binance` and use Node.js 24 or later. No API key is required.

Save the [complete module](#binance-market-monitor-program) as `binance-sdk-market.mts`, then run one of these commands:

```sh
node binance-sdk-market.mts
node binance-sdk-market.mts BTC,ETH,SOL --interval 15m --csv candles.csv --json markets.json
node binance-sdk-market.mts BTC,ETH --stream --seconds 30
node binance-sdk-market.mts BTC,ETH --serve --port 8080
```

Pass up to 10 comma-separated asset symbols. The defaults are BTC and ETH. The module maps each asset to the Binance market quoted in USDT, for example `BTCUSDT` for Bitcoin.

| Data | Binance SDK call |
| --- | --- |
| Latest price, 24-hour high and low, and volume | `MainClient.get24hrChangeStatistics()` |
| Order book | `MainClient.getOrderBook()` |
| Candles | `MainClient.getKlines()` |
| Live prices | `WebsocketClient.subscribeSpotSymbolMini24hrTicker()` |

### Read Binance prices, order books and candles {#binance-market-monitor-snapshot}

`getMarket()` returns prices and volumes as numbers. The order book contains up to five bid and ask levels. `spreadBps` is the difference between the best ask and best bid divided by their midpoint, in basis points. Available candle intervals are 1m, 5m, 15m, 1h, 4h and 1d. Candles run from oldest to newest; use only entries whose `closed` field is true when storing completed candles. For USD-M and COIN-M Futures, see the [Binance Futures API guide](/guides/futures-api).

<<< @/../examples/binance-sdk-market.ts#snapshot

### Stream Binance prices {#binance-market-monitor-stream}

`watchMarkets()` subscribes to every requested asset with one WebSocket client. It closes the connection after the specified duration or when you abort it, and resolves with the number of price updates received. `openStream()` starts a longer-lived connection and returns a `close()` function, which the dashboard uses.

The full implementation is in the [complete module](#binance-market-monitor-program).

### Open the Binance dashboard and read its API {#binance-market-monitor-dashboard}

With `--serve`, open [http://127.0.0.1:8080](http://127.0.0.1:8080). The dashboard receives updates through Server-Sent Events every second.

| Endpoint | Response |
| --- | --- |
| `/api/markets` | Price, order book and candle snapshots for each asset, cached for 10 seconds |
| `/api/live` | Latest prices and the status of each market |
| `/api/candles.csv` | Selected candles as a CSV download |
| `/api/events` | Server-Sent Events stream used by the dashboard |

If one market fails, its result contains an error and the other markets are still returned. The server listens only on `127.0.0.1` and accepts only GET requests. Press Ctrl+C to stop it.

### Use the Binance market module in your application {#binance-market-monitor-import}

Save this as `app.mts` next to `binance-sdk-market.mts` and run `node app.mts`. Importing the module does not start its command-line program.

```typescript
import {
  createBinance,
  type MarketSnapshot,
} from './binance-sdk-market.mts';

const exchange = createBinance();
const market: MarketSnapshot = await exchange.getMarket('BTC', '1h');
const completed = market.candles.filter((candle) => candle.closed);
console.log(market.symbol, market.price, completed.length);

await exchange.watchMarkets(['BTC', 'ETH'], (update) => {
  console.log(update.asset, update.price);
}, { durationMs: 10_000 });
```

### Binance market monitor program {#binance-market-monitor-program}

<details>
<summary>Show binance-sdk-market.mts</summary>

<<< @/../examples/binance-sdk-market.ts

</details>

For account balances and orders, follow [Binance authentication](/guides/authentication). Keep API keys on your server, restrict them with strict IP whitelists wherever supported, grant only the minimum required permissions and disable withdrawals.

The same kind of program is available for [Hyperliquid](https://docs.siebly.com/hyperliquid/#hyperliquid-monitor), [Bybit](https://docs.siebly.com/bybit/#bybit-market-monitor), [OKX](https://docs.siebly.com/okx/#okx-market-monitor), [Bitget](https://docs.siebly.com/bitget/#bitget-market-monitor), [KuCoin](https://docs.siebly.com/kucoin/#kucoin-market-monitor), [Gate.io](https://docs.siebly.com/gateio/#gateio-market-monitor), [Coinbase](https://docs.siebly.com/coinbase/#coinbase-market-monitor), [Kraken](https://docs.siebly.com/kraken/#kraken-market-monitor) and [HTX](https://docs.siebly.com/htx/#htx-market-monitor). You can also [connect to all 10 crypto exchange APIs](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html) from one TypeScript program.

## Choose a client

<!--@include: ./clients.md#client-list-->

## Why use JavaScript or TypeScript for the Binance API {#why-javascript}

The Binance API is the same REST and WebSocket interface in every language. This is the leading community maintained open-source JavaScript and TypeScript SDK for that API:

- One package covers Spot, USD-M futures, COIN-M futures, REST and WebSockets.
- Plain JavaScript runs in Node.js with no compile step. TypeScript types ship with the package if you want them later.
- The same client works in Node.js, Bun, Deno, Cloudflare Workers, and browser apps.
- Signing, reconnects and rate-limit headers are handled by the SDK.

### Why not build your own Binance client? {#why-not-diy}

A basic signed request is easy to write. The work is everything after it: timestamp and recvWindow errors, key types (HMAC, RSA and Ed25519), WebSocket disconnects and resubscribes, listen key and user data stream upkeep, rate limits, and keeping up when Binance changes an endpoint. That work never really finishes, and it becomes a real maintenance burden over time, especially at scale when a platform runs several exchange integrations in production. Lean on ours instead, and spend your time on what matters.

If you build with AI coding agents, the same applies to your usage limits. Every hour or token spent rebuilding, debugging and maintaining exchange connectivity is one not spent on your actual product. Point your agent at this SDK and it can get straight to your trading logic.

Frequently raised questions:

- **Dependencies:** a small, well known set (`ws`, `axios`, `isomorphic-ws` and `nanoid`), each pinned to an exact version, so an install never pulls in an untested update.
- **Track record:** maintained since 2017 and used heavily in production, by Siebly, the team behind 10 open-source exchange SDKs with over 4.8 million npm downloads and more than 1,900 GitHub stars so far. Test suites run against the live REST and WebSocket APIs.
- **Lock-in:** MIT licensed and fully typed, with method names that follow the Binance endpoints, so the official API docs still map directly to your code.
- **Size of change:** you can adopt it for one part of your app, such as market data or user data streams, without rewriting the rest.

The [quickstart](/getting-started) is a public price request in plain JavaScript. No API key is required.

## Binance guides for market data, trading and bots {#cross-exchange-guides}

The [crypto exchange API guide in TypeScript](/guides/crypto-exchange-api-typescript) reads BTC prices from Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX in one program. Each guide below works with the Binance SDK.

To read perpetual, Spot and HIP-3 data from Hyperliquid alongside Binance, use the [Hyperliquid TypeScript and JavaScript SDK](https://docs.siebly.com/hyperliquid/). The [crypto exchange API service](https://docs.siebly.com/hyperliquid/guides/crypto-exchange-api.html) serves prices and order books from all 10 exchanges.

### Market data and streams

| Guide | What the examples cover |
| --- | --- |
| [List crypto trading pairs and map symbols](https://docs.siebly.com/hyperliquid/guides/crypto-trading-pairs-api.html) | Find listed markets, read tick sizes and detect listings and delistings |
| [Get Bitcoin and crypto prices](https://docs.siebly.com/hyperliquid/guides/crypto-price-api.html) | Current prices, 24-hour changes and trading volume |
| [Build a crypto market heatmap](https://docs.siebly.com/hyperliquid/guides/crypto-heatmap-api.html) | Market treemap sized by trading volume and coloured by price change across 10 exchanges |
| [Read crypto order books and market depth](https://docs.siebly.com/hyperliquid/guides/crypto-order-book-api.html) | Bid-ask spreads, liquidity and estimated execution prices |
| [Read and record crypto trades](https://docs.siebly.com/hyperliquid/guides/crypto-trades-api.html) | Recent and live public trades, VWAP and buy and sell volume |
| [Build live crypto candlestick charts](https://docs.siebly.com/hyperliquid/guides/crypto-ohlcv-api.html) | OHLCV candles, resampling and chart data |
| [Download historical crypto data](https://docs.siebly.com/hyperliquid/guides/historical-crypto-data-api.html) | Candles for a date range, exported to CSV, JSON or SQLite |
| [Read crypto futures and open interest](https://docs.siebly.com/hyperliquid/guides/crypto-futures-api.html) | Perpetual contract specifications, mark prices and index prices |
| [Binance Price API](/guides/binance-price-api) | Current and historical Spot prices, market movers, conversions and price alerts |
| [Binance Trading Pairs API](/guides/binance-trading-pairs-api) | Spot symbols, price tick sizes, minimum orders, order rounding and listing changes |
| [Binance Volume API](/guides/binance-volume-api) | 24-hour and historical Spot trading volume, volume profiles and volume spike detection |
| [Binance Trade History API](/guides/binance-trade-history-api) | Export account fills to CSV and JSON, calculate average execution prices and maintain an archive |
| [Binance Order History API](/guides/binance-order-history-api) | Read Spot and futures orders, list open orders, check order status and export to CSV or JSON |
| [Binance Deposits and Withdrawals API](/guides/binance-deposits-withdrawals-api) | Check networks and deposit addresses, export transfer history and monitor pending transfers |
| [Binance Chart API](/guides/binance-chart-api) | Candlestick and Heikin Ashi charts with volume, moving averages, Bollinger Bands and RSI |
| [Binance Next.js API](/guides/binance-nextjs) | Serve Spot and USD-M Futures data, stream live React prices and protect account access |
| [Binance React API](/guides/binance-react) | Build a React and Vite dashboard with candlestick charts and a saved watchlist |
| [Binance historical data API](/guides/binance-historical-data-api) | Candles and funding rates in SQLite, CSV and JSON |
| [Compare crypto funding rates](https://docs.siebly.com/hyperliquid/guides/crypto-funding-rate-api.html) | Current and historical perpetual funding rates |
| [Stream live crypto prices over WebSocket](https://docs.siebly.com/hyperliquid/guides/crypto-websocket-api.html) | Price updates from every exchange in one program |

### Accounts and trading

| Guide | What the examples cover |
| --- | --- |
| [Read crypto portfolio balances](https://docs.siebly.com/hyperliquid/guides/crypto-portfolio-api.html) | Account balances and portfolio value |
| [Binance Account Balance API](/guides/binance-account-balance-api) | Read and value Spot, Funding, Margin and Futures balances, export CSV and compare snapshots |
| [Binance Positions API](/guides/binance-positions-api) | Open futures positions, liquidation distances, exposure and change monitoring |
| [Place, check and cancel crypto orders](https://docs.siebly.com/hyperliquid/guides/crypto-trading-api.html) | Limit, post-only and market orders with exchange-specific rounding |

### Trading bots and AI agents

| Guide | What the examples cover |
| --- | --- |
| [Build a crypto trading bot for 10 exchanges](/guides/crypto-trading-bot-typescript) | Closed candles and orders across several exchanges |
| [Build a Binance trading bot](/guides/binance-trading-bot) | Spot strategies, backtesting, paper trading and WebSocket updates |
| [Connect TradingView to the Binance API](/guides/binance-tradingview-webhook) | TradingView alerts and Pine Script strategy messages for Spot and Futures |
| [Build a Binance Futures trading bot](/guides/binance-futures-trading-bot) | USD-M long and short positions, ATR sizing, funding backtests and hedge mode |
| [Connect TradingView webhooks to crypto exchanges](https://docs.siebly.com/hyperliquid/guides/tradingview-webhook.html) | Authenticated alerts converted to exchange orders |
| [Build an AI crypto trading bot](https://docs.siebly.com/hyperliquid/guides/ai-crypto-trading-bot.html) | Language model tools with order limits |
| [Use crypto exchange data in an MCP server](https://docs.siebly.com/hyperliquid/guides/mcp-server.html) | Read-only market data tools for AI agents |
| [Connect AI agents with a Binance MCP server](/guides/binance-mcp-server) | Connect Claude, Cursor or Codex to Binance Spot, Futures and optional read-only account data |

## Next steps

- [Run your first request](/getting-started).
- [Follow the complete Binance API guide in Node.js and TypeScript](/guides/binance-api-nodejs).
- [Migrate from binance-api-node and node-binance-api](/guides/binance-sdk-migration).
- [Read market data, order books and klines](/guides/market-data).
- [Read Binance Simple Earn products, positions, rewards and staking holdings](/guides/binance-earn-api).
- [Read Binance cross and isolated margin accounts, borrow, repay and place margin orders](/guides/binance-margin-api).
- [Use the Binance Spot API for market data, balances and orders](/guides/binance-spot-api).
- [Convert assets and export Binance Convert history](/guides/binance-convert-api).
- [Compare crypto long/short ratios on Binance, Bybit and OKX](/guides/crypto-long-short-ratio-api).
- [Read and monitor Binance open interest, long/short ratios and liquidations](/guides/binance-open-interest-api).
- [Read Binance Spot and Futures order books and calculate market depth](/guides/binance-order-book-api).
- [Calculate Binance RSI, MACD and other technical indicators](/guides/binance-technical-indicators-api).
- [Detect Binance candlestick patterns, support and resistance](/guides/binance-candlestick-patterns-api).
- [Read and stream Binance funding rates for USD-M and COIN-M futures](/guides/binance-funding-rate-api).
- [Subscribe to WebSocket streams](/guides/websockets) or use the [WebSocket API](/guides/websocket-api).
- [Create an API key](/guides/api-key) and [authenticate](/guides/authentication).
- [Use Testnet or demo trading](/guides/testing-environments) to compare markets and run a complete Spot, USD-M or COIN-M test order cycle.
- [Build with the Binance Futures API](/guides/futures-api): USD-M and COIN-M market data, live streams, positions and orders.
- [Stay within rate limits](/guides/rate-limits).
- [Prepare for production](/guides/production) or [troubleshoot a problem](/guides/troubleshooting).
- [Browse the complete API reference](/reference).

For a longer walkthrough, see the [Binance JavaScript tutorial on Siebly.io](https://siebly.io/sdk/binance/javascript/tutorial).

Looking for a quick answer? Read the [frequently asked questions](/faq/).

## Binance API and SDK questions {#binance-api-faq}

### How do I use the Binance TypeScript SDK without an API key?

Install `binance` and create `new MainClient()`. Public requests such as `getSymbolPriceTicker()`, `getOrderBook()` and `getKlines()` work without credentials. The [Binance TypeScript project guide](/environments/typescript) includes the compiler settings; the [Node.js project guide](/environments/node) shows the same SDK in plain JavaScript with `import` or `require()`.

### Which Binance client should I use for Spot and Futures?

Use `MainClient` for [Binance Spot](/guides/binance-spot-api), `USDMClient` for USD-M Futures and `CoinMClient` for COIN-M Futures. The [Binance Futures API guide](/guides/futures-api) covers both futures clients, including positions and live streams.

### How do I connect to the Binance API with an API key?

Pass `api_key` and `api_secret` to the client. The SDK detects HMAC, RSA and Ed25519 keys from the secret. Restrict the key with a strict IP whitelist, grant only the minimum required permissions and disable withdrawals. If Binance returns error -2015, follow [Binance API key troubleshooting](/guides/api-key) and check the key's environment, IP restrictions and permissions.

### What is the difference between Binance Testnet and demo trading?

Testnet and Binance Demo Trading are separate environments with their own API keys. Set `testnet: true` for Testnet, or `demoTrading: true` with `testnet: false` for demo trading. Configure REST and WebSocket clients separately. See [Binance testing environments](/guides/testing-environments).

### Why does the Binance API return HTTP 429 or 418?

HTTP 429 means a request or order limit was reached. Continuing to send requests can lead to HTTP 418 and an automatic IP ban. Wait for the `Retry-After` period, monitor `getRateLimitStates()` and move continuous market data to WebSocket streams. See [Binance API rate limits](/guides/rate-limits).

### Can I build a Binance trading bot or connect TradingView alerts?

Yes. The [crypto trading bot guide](/guides/crypto-trading-bot-typescript) reads closed candles and places orders across Binance and nine other exchanges. To act on alerts instead, run the authenticated receiver in the [TradingView webhook guide](https://docs.siebly.com/hyperliquid/guides/tradingview-webhook.html).

## Other Siebly crypto exchange API SDKs {#other-sdks}

Siebly maintains open-source TypeScript and JavaScript SDKs for 10 crypto exchange APIs. Each SDK has its own documentation on [docs.siebly.com](https://docs.siebly.com/), with a quickstart, guides and an API reference. To use several exchanges from one TypeScript program, see [crypto exchange APIs in TypeScript](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html). See the [Siebly SDK overview on Siebly.io](https://siebly.io/) and [Siebly.com](https://siebly.com/).

| Exchange | Documentation | npm package | GitHub |
| --- | --- | --- | --- |
| Hyperliquid | [Hyperliquid TypeScript and JavaScript SDK docs](https://docs.siebly.com/hyperliquid/) | [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) | [sieblyio/hyperliquid-api](https://github.com/sieblyio/hyperliquid-api) |
| Binance | [Binance TypeScript and JavaScript SDK docs](https://docs.siebly.com/binance/) | [`binance`](https://www.npmjs.com/package/binance) | [sieblyio/binance](https://github.com/sieblyio/binance) |
| Bybit | [Bybit TypeScript and JavaScript SDK docs](https://docs.siebly.com/bybit/) | [`bybit-api`](https://www.npmjs.com/package/bybit-api) | [sieblyio/bybit-api](https://github.com/sieblyio/bybit-api) |
| OKX | [OKX TypeScript and JavaScript SDK docs](https://docs.siebly.com/okx/) | [`okx-api`](https://www.npmjs.com/package/okx-api) | [sieblyio/okx-api](https://github.com/sieblyio/okx-api) |
| Bitget | [Bitget TypeScript and JavaScript SDK docs](https://docs.siebly.com/bitget/) | [`bitget-api`](https://www.npmjs.com/package/bitget-api) | [sieblyio/bitget-api](https://github.com/sieblyio/bitget-api) |
| KuCoin | [KuCoin TypeScript and JavaScript SDK docs](https://docs.siebly.com/kucoin/) | [`kucoin-api`](https://www.npmjs.com/package/kucoin-api) | [sieblyio/kucoin-api](https://github.com/sieblyio/kucoin-api) |
| Gate.io | [Gate.io TypeScript and JavaScript SDK docs](https://docs.siebly.com/gateio/) | [`gateio-api`](https://www.npmjs.com/package/gateio-api) | [sieblyio/gateio-api](https://github.com/sieblyio/gateio-api) |
| Coinbase | [Coinbase TypeScript and JavaScript SDK docs](https://docs.siebly.com/coinbase/) | [`coinbase-api`](https://www.npmjs.com/package/coinbase-api) | [sieblyio/coinbase-api](https://github.com/sieblyio/coinbase-api) |
| Kraken | [Kraken TypeScript and JavaScript SDK docs](https://docs.siebly.com/kraken/) | [`@siebly/kraken-api`](https://www.npmjs.com/package/@siebly/kraken-api) | [sieblyio/kraken-api](https://github.com/sieblyio/kraken-api) |
| HTX | [HTX TypeScript and JavaScript SDK docs](https://docs.siebly.com/htx/) | [`@siebly/htx-api`](https://www.npmjs.com/package/@siebly/htx-api) | [sieblyio/htx-api](https://github.com/sieblyio/htx-api) |

When an exchange uses API keys, restrict each key with a strict IP whitelist and grant only the minimum required permissions.
