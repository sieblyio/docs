---
title: "Coinbase TypeScript & JavaScript SDK for Node.js"
description: "Open-source Coinbase TypeScript and JavaScript SDK for Node.js (coinbase-api). Typed REST and WebSocket clients for Advanced Trade and Global derivatives APIs."
faq:
  - q: "How do I get started with the Coinbase API in TypeScript?"
    a: "Install coinbase-api, which includes TypeScript definitions and works with plain JavaScript. Start with CBAdvancedTradeClient for public prices and no credentials. Choose the TypeScript project setup or the JavaScript project setup, then read the Coinbase API guide."
  - q: "How do I use a Coinbase API key with the SDK?"
    a: "Pass the Coinbase Developer Platform key and secret as apiKey and apiSecret to CBAdvancedTradeClient. Keep credentials on your server, restrict the key with a strict IP whitelist, grant only the minimum required permissions and leave withdrawals disabled. The Coinbase authentication guide has a complete example."
  - q: "Can I test the Coinbase API without trading real funds?"
    a: "Coinbase Advanced Trade offers a static REST sandbox through useSandbox: true on CBAdvancedTradeClient. It returns predefined responses and does not simulate fills. Coinbase Exchange has a separate sandbox that supports WebSocket feeds. See Coinbase testing environments."
  - q: "How do I use the Coinbase API together with other crypto exchanges?"
    a: "Install the SDK for each exchange in the same application. The crypto exchange API guide reads prices from Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. For continuous updates, use the cross-exchange WebSocket guide."
---

<script setup>
import sdk from './.vitepress/generated.json';
</script>

# Coinbase TypeScript & JavaScript API SDK

[`coinbase-api`](https://www.npmjs.com/package/coinbase-api) provides typed TypeScript and JavaScript clients for Coinbase Advanced Trade REST APIs and WebSockets. Start with public market data, then add account access and order management.

<p class="sdk-release">JavaScript &amp; TypeScript <span>·</span> v{{ sdk.version }} <span>·</span> {{ sdk.license }} license</p>

## Installation

<!--@include: ./.vitepress/snippets/installation.md-->

## First request {#usage}

The [Node.js quickstart](/getting-started) reads a public Bitcoin price without credentials.

## Build a Coinbase market monitor in TypeScript {#coinbase-market-monitor}

This read-only module retrieves Coinbase Spot prices, order books and candles, streams live prices over WebSocket and serves a local browser dashboard. Install `coinbase-api` and use Node.js 24 or later. No API key is required.

Save the [complete module](#coinbase-market-monitor-program) as `coinbase-sdk-market.mts`, then run one of these commands:

```sh
node coinbase-sdk-market.mts
node coinbase-sdk-market.mts BTC,ETH,SOL --interval 15m --csv candles.csv --json markets.json
node coinbase-sdk-market.mts BTC,ETH --stream --seconds 30
node coinbase-sdk-market.mts BTC,ETH --serve --port 8080
```

Pass up to 10 comma-separated asset symbols. The defaults are BTC and ETH. The module maps each asset to the Coinbase market quoted in USD, for example `BTC-USD` for Bitcoin.

| Data | Coinbase SDK call |
| --- | --- |
| Latest price, 24-hour high and low, and volume | `CBAdvancedTradeClient.getPublicProducts()` |
| Order book | `CBAdvancedTradeClient.getPublicProductBook()` |
| Candles | `CBAdvancedTradeClient.getPublicProductCandles()` |
| Live prices | `WebsocketClient.subscribe()` |

### Read Coinbase prices, order books and candles {#coinbase-market-monitor-snapshot}

`getMarket()` returns prices and volumes as numbers. The order book contains up to five bid and ask levels. `spreadBps` is the difference between the best ask and best bid divided by their midpoint, in basis points. Available candle intervals are 1m, 5m, 15m, 1h and 1d. Candles run from oldest to newest; use only entries whose `closed` field is true when storing completed candles. Coinbase AdvancedTrade supports the 1m, 5m, 15m, 1h and 1d intervals; this module does not offer 4h candles for Coinbase.

<<< @/../examples/coinbase-sdk-market.ts#snapshot

### Stream Coinbase prices {#coinbase-market-monitor-stream}

`watchMarkets()` subscribes to every requested asset with one WebSocket client. It closes the connection after the specified duration or when you abort it, and resolves with the number of price updates received. `openStream()` starts a longer-lived connection and returns a `close()` function, which the dashboard uses.

The full implementation is in the [complete module](#coinbase-market-monitor-program).

### Open the Coinbase dashboard and read its API {#coinbase-market-monitor-dashboard}

With `--serve`, open [http://127.0.0.1:8080](http://127.0.0.1:8080). The dashboard receives updates through Server-Sent Events every second.

| Endpoint | Response |
| --- | --- |
| `/api/markets` | Price, order book and candle snapshots for each asset, cached for 10 seconds |
| `/api/live` | Latest prices and the status of each market |
| `/api/candles.csv` | Selected candles as a CSV download |
| `/api/events` | Server-Sent Events stream used by the dashboard |

If one market fails, its result contains an error and the other markets are still returned. The server listens only on `127.0.0.1` and accepts only GET requests. Press Ctrl+C to stop it.

### Use the Coinbase market module in your application {#coinbase-market-monitor-import}

Save this as `app.mts` next to `coinbase-sdk-market.mts` and run `node app.mts`. Importing the module does not start its command-line program.

```typescript
import {
  createCoinbase,
  type MarketSnapshot,
} from './coinbase-sdk-market.mts';

const exchange = createCoinbase();
const market: MarketSnapshot = await exchange.getMarket('BTC', '1h');
const completed = market.candles.filter((candle) => candle.closed);
console.log(market.symbol, market.price, completed.length);

await exchange.watchMarkets(['BTC', 'ETH'], (update) => {
  console.log(update.asset, update.price);
}, { durationMs: 10_000 });
```

### Coinbase market monitor program {#coinbase-market-monitor-program}

<details>
<summary>Show coinbase-sdk-market.mts</summary>

<<< @/../examples/coinbase-sdk-market.ts

</details>

For account balances and orders, follow [Coinbase authentication](/guides/authentication). Keep API keys on your server, restrict them with strict IP whitelists wherever supported, grant only the minimum required permissions and disable withdrawals.

The same kind of program is available for [Hyperliquid](https://docs.siebly.com/hyperliquid/#hyperliquid-monitor), [Binance](https://docs.siebly.com/binance/#binance-market-monitor), [Bybit](https://docs.siebly.com/bybit/#bybit-market-monitor), [OKX](https://docs.siebly.com/okx/#okx-market-monitor), [Bitget](https://docs.siebly.com/bitget/#bitget-market-monitor), [KuCoin](https://docs.siebly.com/kucoin/#kucoin-market-monitor), [Gate.io](https://docs.siebly.com/gateio/#gateio-market-monitor), [Kraken](https://docs.siebly.com/kraken/#kraken-market-monitor) and [HTX](https://docs.siebly.com/htx/#htx-market-monitor). You can also [connect to all 10 crypto exchange APIs](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html) from one TypeScript program.

## Choose a client

<!--@include: ./clients.md#client-list-->

Coinbase's API families have different accounts, credentials and protocols. The main walkthroughs use **Advanced Trade spot**. For international derivatives, use the [Global client and guides](/products/global); US futures (CFM) remain on `CBAdvancedTradeClient`.

## Coinbase guides for market data, trading and bots {#cross-exchange-guides}

The [crypto exchange API guide in TypeScript](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html) reads BTC prices from Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX in one program. Each guide below works with the Coinbase SDK.

To read perpetual, Spot and HIP-3 data from Hyperliquid alongside Coinbase, use the [Hyperliquid TypeScript and JavaScript SDK](https://docs.siebly.com/hyperliquid/). The [crypto exchange API service](https://docs.siebly.com/hyperliquid/guides/crypto-exchange-api.html) serves prices and order books from all 10 exchanges. For Binance Spot and Futures, see the [Binance API guide](https://docs.siebly.com/binance/guides/binance-api-nodejs.html).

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
| [Coinbase Price API](/guides/coinbase-price-api) | Current and historical Spot prices, market movers, conversions and price alerts |
| [Coinbase Trading Pairs API](/guides/coinbase-trading-pairs-api) | Spot symbols, price tick sizes, minimum orders, order rounding and listing changes |
| [Coinbase Volume API](/guides/coinbase-volume-api) | 24-hour and historical Spot trading volume, volume profiles and volume spike detection |
| [Coinbase Trade History API](/guides/coinbase-trade-history-api) | Export account fills to CSV and JSON, calculate average execution prices and maintain an archive |
| [Coinbase Chart API](/guides/coinbase-chart-api) | Candlestick and Heikin Ashi charts with volume, moving averages, Bollinger Bands and RSI |
| [Coinbase React API](/guides/coinbase-react) | Build a React and Vite dashboard with candlestick charts and a saved watchlist |
| [Coinbase API in Next.js and React](/guides/coinbase-nextjs) | Build App Router routes, live React prices and protected account access |
| [Coinbase Funding Rate API](/guides/coinbase-funding-rate-api) | Current and historical perpetual funding, payment estimates, alerts and HTTP API |
| [Coinbase Account Balance API](/guides/coinbase-account-balance-api) | Read available and held funds across portfolios, value assets in USD and compare snapshots |
| [Coinbase Positions API](/guides/coinbase-positions-api) | Open futures positions, liquidation distances, exposure and change monitoring |
| [Coinbase Options API](/guides/coinbase-options-api) | Options chains, expirations, Greeks, implied volatility, open interest and expiry payoffs |
| [Coinbase historical data API](/guides/coinbase-historical-data-api) | Advanced Trade and Exchange candles in SQLite, CSV and JSON |
| [Coinbase Order Book API](/guides/coinbase-order-book-api) | Bids, asks, spreads, market depth and estimated execution prices |
| [Coinbase Technical Indicators API](/guides/coinbase-technical-indicators-api) | RSI, MACD, moving averages, Bollinger Bands and ATR across timeframes |
| [Coinbase Candlestick Patterns API](/guides/coinbase-candlestick-patterns-api) | Candlestick patterns, support and resistance, breakouts and daily pivots |
| [Compare crypto funding rates](https://docs.siebly.com/hyperliquid/guides/crypto-funding-rate-api.html) | Current and historical perpetual funding rates |
| [Stream live crypto prices over WebSocket](https://docs.siebly.com/hyperliquid/guides/crypto-websocket-api.html) | Price updates from every exchange in one program |

### Accounts and trading

| Guide | What the examples cover |
| --- | --- |
| [Read crypto portfolio balances](https://docs.siebly.com/hyperliquid/guides/crypto-portfolio-api.html) | Account balances and portfolio value |
| [Place, check and cancel crypto orders](https://docs.siebly.com/hyperliquid/guides/crypto-trading-api.html) | Limit, post-only and market orders with exchange-specific rounding |

### Trading bots and AI agents

| Guide | What the examples cover |
| --- | --- |
| [Build a Coinbase trading bot](/guides/coinbase-trading-bot) | Advanced Trade Spot backtesting, paper trading, RSI and moving averages, and live orders |
| [Build a crypto trading bot for 10 exchanges](https://docs.siebly.com/binance/guides/crypto-trading-bot-typescript.html) | Closed candles and orders across several exchanges |
| [Connect TradingView webhooks to Coinbase Spot](/guides/coinbase-tradingview-webhook) | Market, limit and bracket orders, exits and cancellation from TradingView alerts |
| [Connect TradingView webhooks to crypto exchanges](https://docs.siebly.com/hyperliquid/guides/tradingview-webhook.html) | Authenticated alerts converted to exchange orders |
| [Build an AI crypto trading bot](https://docs.siebly.com/hyperliquid/guides/ai-crypto-trading-bot.html) | Language model tools with order limits |
| [Use crypto exchange data in an MCP server](https://docs.siebly.com/hyperliquid/guides/mcp-server.html) | Read-only market data tools for AI agents |
| [Connect AI agents with a Coinbase MCP server](/guides/coinbase-mcp-server) | Connect Claude, Cursor or Codex to Coinbase Spot, futures, currency conversions and optional read-only account data |

## Next steps

- [Follow the complete Coinbase API guide in Node.js and TypeScript](/guides/coinbase-api-nodejs).
- [Build with the Coinbase Advanced Trade API and sandbox](/guides/coinbase-advanced-trade-api).
- [Read market data](/guides/market-data) or [subscribe to updates](/guides/websockets).
- [Use the Coinbase Spot API for market data, balances and orders](/guides/coinbase-spot-api).
- [Read Coinbase futures, compare the futures curve and manage futures orders](/guides/coinbase-futures-api).
- [Configure credentials](/guides/authentication) and [manage orders](/guides/orders).
- [Create, secure and check a Coinbase API key](/guides/api-key).
- [Observe private account updates](/guides/private-streams).
- [Use the Coinbase Exchange API](/products/exchange#exchange-program) or [choose another Coinbase API](/products).
- [Prepare for production](/guides/production) or [browse the reference](/reference).
- [Read the Coinbase SDK FAQ](/faq/) or visit the [Coinbase SDK overview on Siebly.com](https://siebly.com/sdk/coinbase/).

## Coinbase API and SDK questions {#api-faq}

### How do I get started with the Coinbase API in TypeScript?

Install `coinbase-api`, which includes TypeScript definitions and works with plain JavaScript. Start with `CBAdvancedTradeClient` for public prices and no credentials. Choose the [TypeScript project setup](/environments/typescript) or the [JavaScript project setup](/environments/node), then read the [Coinbase API guide](/guides/coinbase-api-nodejs).

### How do I use a Coinbase API key with the SDK?

Pass the Coinbase Developer Platform key and secret as `apiKey` and `apiSecret` to `CBAdvancedTradeClient`. Keep credentials on your server, restrict the key with a strict IP whitelist, grant only the minimum required permissions and leave withdrawals disabled. The [Coinbase authentication guide](/guides/authentication) has a complete example.

### Can I test the Coinbase API without trading real funds?

Coinbase Advanced Trade offers a static REST sandbox through `useSandbox: true` on `CBAdvancedTradeClient`. It returns predefined responses and does not simulate fills. Coinbase Exchange has a separate sandbox that supports WebSocket feeds. See [Coinbase testing environments](/guides/testing-environments).

### How do I use the Coinbase API together with other crypto exchanges?

Install the SDK for each exchange in the same application. The [crypto exchange API guide](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html) reads prices from Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. For continuous updates, use the [cross-exchange WebSocket guide](https://docs.siebly.com/hyperliquid/guides/crypto-websocket-api.html).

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

[Coinbase market data explorer](/guides/market-data#coinbase-market-data-api).
