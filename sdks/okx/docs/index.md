---
title: "OKX TypeScript & JavaScript SDK for Node.js"
description: "Open-source OKX TypeScript and JavaScript SDK for Node.js (okx-api). Typed V5 REST, market streams and WebSocket trading clients for Spot, margin and derivatives."
faq:
  - q: "How do I get started with the OKX API in TypeScript?"
    a: "Install okx-api, which includes TypeScript definitions and works with plain JavaScript. Start with RestClient for public prices and no credentials. Choose the TypeScript project setup or the JavaScript project setup, then read the OKX API guide."
  - q: "How do I use an OKX API key with the SDK?"
    a: "Pass apiKey, apiSecret and the passphrase as apiPass to RestClient. Keep credentials on your server, restrict the key with a strict IP whitelist, grant only the minimum required permissions and leave withdrawals disabled. The OKX authentication guide has a complete example."
  - q: "Can I test the OKX API without trading real funds?"
    a: "Yes. Create a demo API key, secret and passphrase in OKX Demo Trading, then set demoTrading: true on each client. Keep the same account market setting on REST and WebSocket clients. See OKX testing environments."
  - q: "How do I use the OKX API together with other crypto exchanges?"
    a: "Install the SDK for each exchange in the same application. The crypto exchange API guide reads prices from Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. For continuous updates, use the cross-exchange WebSocket guide."
---

<script setup>
import sdk from './.vitepress/generated.json';
</script>

# OKX TypeScript & JavaScript API SDK

[`okx-api`](https://www.npmjs.com/package/okx-api) provides TypeScript and JavaScript clients for OKX V5 Spot, margin and derivatives APIs. Read prices, subscribe to account updates and manage orders through typed REST and WebSocket methods.

<p class="sdk-release">JavaScript &amp; TypeScript <span>·</span> v{{ sdk.version }} <span>·</span> {{ sdk.license }} license</p>

## Installation

<!--@include: ./.vitepress/snippets/installation.md-->

## First request {#usage}

Follow the [Node.js quickstart](/getting-started) to read a public Bitcoin price without credentials. Examples use live services by default. To use simulated funds, configure [demo trading](/guides/configuration#demo-trading).

## Build a OKX market monitor in TypeScript {#okx-market-monitor}

This read-only module retrieves OKX Spot prices, order books and candles, streams live prices over WebSocket and serves a local browser dashboard. Install `okx-api` and use Node.js 24 or later. No API key is required.

Save the [complete module](#okx-market-monitor-program) as `okx-sdk-market.mts`, then run one of these commands:

```sh
node okx-sdk-market.mts
node okx-sdk-market.mts BTC,ETH,SOL --interval 15m --csv candles.csv --json markets.json
node okx-sdk-market.mts BTC,ETH --stream --seconds 30
node okx-sdk-market.mts BTC,ETH --serve --port 8080
```

Pass up to 10 comma-separated asset symbols. The defaults are BTC and ETH. The module maps each asset to the OKX market quoted in USDT, for example `BTC-USDT` for Bitcoin.

| Data | OKX SDK call |
| --- | --- |
| Latest price, 24-hour high and low, and volume | `RestClient.getTickers()` |
| Order book | `RestClient.getOrderBook()` |
| Candles | `RestClient.getHistoricCandles()` |
| Live prices | `WebsocketClient.subscribe()` |

### Read OKX prices, order books and candles {#okx-market-monitor-snapshot}

`getMarket()` returns prices and volumes as numbers. The order book contains up to five bid and ask levels. `spreadBps` is the difference between the best ask and best bid divided by their midpoint, in basis points. Available candle intervals are 1m, 5m, 15m, 1h, 4h and 1d. Candles run from oldest to newest; use only entries whose `closed` field is true when storing completed candles.

<<< @/../examples/okx-sdk-market.ts#snapshot

### Stream OKX prices {#okx-market-monitor-stream}

`watchMarkets()` subscribes to every requested asset with one WebSocket client. It closes the connection after the specified duration or when you abort it, and resolves with the number of price updates received. `openStream()` starts a longer-lived connection and returns a `close()` function, which the dashboard uses.

The full implementation is in the [complete module](#okx-market-monitor-program).

### Open the OKX dashboard and read its API {#okx-market-monitor-dashboard}

With `--serve`, open [http://127.0.0.1:8080](http://127.0.0.1:8080). The dashboard receives updates through Server-Sent Events every second.

| Endpoint | Response |
| --- | --- |
| `/api/markets` | Price, order book and candle snapshots for each asset, cached for 10 seconds |
| `/api/live` | Latest prices and the status of each market |
| `/api/candles.csv` | Selected candles as a CSV download |
| `/api/events` | Server-Sent Events stream used by the dashboard |

If one market fails, its result contains an error and the other markets are still returned. The server listens only on `127.0.0.1` and accepts only GET requests. Press Ctrl+C to stop it.

### Use the OKX market module in your application {#okx-market-monitor-import}

Save this as `app.mts` next to `okx-sdk-market.mts` and run `node app.mts`. Importing the module does not start its command-line program.

```typescript
import {
  createOkx,
  type MarketSnapshot,
} from './okx-sdk-market.mts';

const exchange = createOkx();
const market: MarketSnapshot = await exchange.getMarket('BTC', '1h');
const completed = market.candles.filter((candle) => candle.closed);
console.log(market.symbol, market.price, completed.length);

await exchange.watchMarkets(['BTC', 'ETH'], (update) => {
  console.log(update.asset, update.price);
}, { durationMs: 10_000 });
```

### OKX market monitor program {#okx-market-monitor-program}

<details>
<summary>Show okx-sdk-market.mts</summary>

<<< @/../examples/okx-sdk-market.ts

</details>

For account balances and orders, follow [OKX authentication](/guides/authentication). Keep API keys on your server, restrict them with strict IP whitelists wherever supported, grant only the minimum required permissions and disable withdrawals.

The same kind of program is available for [Hyperliquid](https://docs.siebly.com/hyperliquid/#hyperliquid-monitor), [Binance](https://docs.siebly.com/binance/#binance-market-monitor), [Bybit](https://docs.siebly.com/bybit/#bybit-market-monitor), [Bitget](https://docs.siebly.com/bitget/#bitget-market-monitor), [KuCoin](https://docs.siebly.com/kucoin/#kucoin-market-monitor), [Gate.io](https://docs.siebly.com/gateio/#gateio-market-monitor), [Coinbase](https://docs.siebly.com/coinbase/#coinbase-market-monitor), [Kraken](https://docs.siebly.com/kraken/#kraken-market-monitor) and [HTX](https://docs.siebly.com/htx/#htx-market-monitor). You can also [connect to all 10 crypto exchange APIs](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html) from one TypeScript program.

## Choose a client

<!--@include: ./clients.md#client-list-->

## OKX guides for market data, trading and bots {#cross-exchange-guides}

The [crypto exchange API guide in TypeScript](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html) reads BTC prices from Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX in one program. Each guide below works with the OKX SDK.

To read perpetual, Spot and HIP-3 data from Hyperliquid alongside OKX, use the [Hyperliquid TypeScript and JavaScript SDK](https://docs.siebly.com/hyperliquid/). The [crypto exchange API service](https://docs.siebly.com/hyperliquid/guides/crypto-exchange-api.html) serves prices and order books from all 10 exchanges. For Binance Spot and Futures, see the [Binance API guide](https://docs.siebly.com/binance/guides/binance-api-nodejs.html).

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
| [OKX Price API](/guides/okx-price-api) | Current and historical Spot prices, market movers, conversions and price alerts |
| [OKX Trading Pairs API](/guides/okx-trading-pairs-api) | Spot symbols, price tick sizes, minimum orders, order rounding and listing changes |
| [OKX Volume API](/guides/okx-volume-api) | 24-hour and historical Spot trading volume, volume profiles and volume spike detection |
| [OKX Trade History API](/guides/okx-trade-history-api) | Export account fills to CSV and JSON, calculate average execution prices and maintain an archive |
| [OKX Order History API](/guides/okx-order-history-api) | Read open, filled and cancelled orders, check order status and export to CSV or JSON |
| [OKX Chart API](/guides/okx-chart-api) | Candlestick and Heikin Ashi charts with volume, moving averages, Bollinger Bands and RSI |
| [OKX React API](/guides/okx-react) | Build a React and Vite dashboard with candlestick charts and a saved watchlist |
| [OKX API in Next.js and React](/guides/okx-nextjs) | Build App Router routes, live React prices and protected account access |
| [OKX Funding Rate API](/guides/okx-funding-rate-api) | Current and historical perpetual funding, payment estimates, alerts and HTTP API |
| [OKX Open Interest API](/guides/okx-open-interest-api) | Current and historical perpetual, futures and options open interest, long/short ratios, monitoring and CSV exports |
| [OKX Account Balance API](/guides/okx-account-balance-api) | Read and value account balances, export CSV and compare snapshots |
| [OKX Positions API](/guides/okx-positions-api) | Open futures positions, liquidation distances, exposure and change monitoring |
| [OKX historical data API](/guides/okx-historical-data-api) | Candles and funding rates in SQLite, CSV and JSON |
| [OKX Order Book API](/guides/okx-order-book-api) | Bids, asks, spreads, market depth and estimated execution prices |
| [OKX Technical Indicators API](/guides/okx-technical-indicators-api) | RSI, MACD, moving averages, Bollinger Bands and ATR across timeframes |
| [OKX Candlestick Patterns API](/guides/okx-candlestick-patterns-api) | Candlestick patterns, support and resistance, breakouts and daily pivots |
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
| [Build an OKX trading bot](/guides/okx-trading-bot) | Spot and perpetual swaps, backtesting, paper trading, demo trading and live orders |
| [Connect TradingView to OKX](/guides/okx-tradingview-webhook) | TradingView webhooks for Spot and perpetual swaps, with stop-loss and take-profit orders |
| [Build a crypto trading bot for 10 exchanges](https://docs.siebly.com/binance/guides/crypto-trading-bot-typescript.html) | Closed candles and orders across several exchanges |
| [Connect TradingView webhooks to crypto exchanges](https://docs.siebly.com/hyperliquid/guides/tradingview-webhook.html) | Authenticated alerts converted to exchange orders |
| [Build an AI crypto trading bot](https://docs.siebly.com/hyperliquid/guides/ai-crypto-trading-bot.html) | Language model tools with order limits |
| [Use crypto exchange data in an MCP server](https://docs.siebly.com/hyperliquid/guides/mcp-server.html) | Read-only market data tools for AI agents |
| [Connect AI agents with an OKX MCP server](/guides/okx-mcp-server) | Connect Claude, Cursor or Codex to OKX Spot, swaps, futures, options and optional read-only account data |

## Next steps

- [Follow the complete OKX API guide in Node.js and TypeScript](/guides/okx-api-nodejs).
- [Read market data](/guides/market-data) or [stream tickers](/guides/websockets).
- [Read OKX margin interest rates, liabilities and positions](/guides/okx-margin-api).
- [Read the OKX options chain, contract sizes and Greeks](/guides/okx-options-api).
- [Use the OKX Spot API for market data, balances and orders](/guides/okx-spot-api).
- [Explore OKX futures and perpetual contracts](/guides/okx-futures-api).
- [Read account balances](/guides/authentication) and [subscribe to private account changes](/guides/private-streams).
- [Create, secure and check an OKX API key](/guides/api-key).
- [Place, amend and cancel orders](/guides/orders).
- [Send WebSocket API requests](/guides/websocket-api).
- [Configure regional services](/guides/configuration), [prepare for production](/guides/production) or [browse the reference](/reference).
- [Read the OKX SDK FAQ](/faq/) or visit the [OKX SDK overview on Siebly.com](https://siebly.com/sdk/okx/).

## OKX API and SDK questions {#api-faq}

### How do I get started with the OKX API in TypeScript?

Install `okx-api`, which includes TypeScript definitions and works with plain JavaScript. Start with `RestClient` for public prices and no credentials. Choose the [TypeScript project setup](/environments/typescript) or the [JavaScript project setup](/environments/node), then read the [OKX API guide](/guides/okx-api-nodejs).

### How do I use an OKX API key with the SDK?

Pass `apiKey`, `apiSecret` and the passphrase as `apiPass` to `RestClient`. Keep credentials on your server, restrict the key with a strict IP whitelist, grant only the minimum required permissions and leave withdrawals disabled. The [OKX authentication guide](/guides/authentication) has a complete example.

### Can I test the OKX API without trading real funds?

Yes. Create a demo API key, secret and passphrase in OKX Demo Trading, then set `demoTrading: true` on each client. Keep the same account `market` setting on REST and WebSocket clients. See [OKX testing environments](/guides/testing-environments).

### How do I use the OKX API together with other crypto exchanges?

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
