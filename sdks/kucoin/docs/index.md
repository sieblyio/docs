---
title: "KuCoin TypeScript & JavaScript SDK for Node.js"
description: "Open-source KuCoin TypeScript and JavaScript SDK for Node.js (kucoin-api). Typed REST and WebSocket clients for Spot, margin, futures and Unified Trading Account APIs."
faq:
  - q: "How do I get started with the KuCoin API in TypeScript?"
    a: "Install kucoin-api, which includes TypeScript definitions and works with plain JavaScript. Start with SpotClient for public prices and no credentials. Choose the TypeScript project setup or the JavaScript project setup, then read the KuCoin API guide."
  - q: "How do I use a KuCoin API key with the SDK?"
    a: "Pass apiKey, apiSecret and apiPassphrase to SpotClient. Use apiRegion to select the routing for your KuCoin account. Keep credentials on your server, restrict the key with a strict IP whitelist, grant only the minimum required permissions and leave withdrawals disabled. The KuCoin authentication guide has a complete example."
  - q: "Can I test the KuCoin API without trading real funds?"
    a: "The KuCoin SDK does not provide a testnet or demo mode. SpotClient.submitHFOrderTest() checks a Spot order with live credentials without sending it to the matching engine. See KuCoin testing environments."
  - q: "How do I use the KuCoin API together with other crypto exchanges?"
    a: "Install the SDK for each exchange in the same application. The crypto exchange API guide reads prices from Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. For continuous updates, use the cross-exchange WebSocket guide."
---

<script setup>
import sdk from './.vitepress/generated.json';
</script>

# KuCoin TypeScript & JavaScript API SDK

[`kucoin-api`](https://www.npmjs.com/package/kucoin-api) provides TypeScript and JavaScript clients for KuCoin Spot, margin, futures and Unified Trading Account APIs. Read market data, follow account changes and manage orders through typed REST and WebSocket methods.

<p class="sdk-release">JavaScript &amp; TypeScript <span>·</span> v{{ sdk.version }} <span>·</span> {{ sdk.license }} license</p>

## Installation

<!--@include: ./.vitepress/snippets/installation.md-->

## First request {#usage}

Follow the [Node.js quickstart](/getting-started) to read a public Bitcoin price without credentials. Clients use live services. Read [Testing environments](/guides/testing-environments) before trying order examples.

## Build a KuCoin market monitor in TypeScript {#kucoin-market-monitor}

This read-only module retrieves KuCoin Spot prices, order books and candles, streams live prices over WebSocket and serves a local browser dashboard. Install `kucoin-api` and use Node.js 24 or later. No API key is required.

Save the [complete module](#kucoin-market-monitor-program) as `kucoin-sdk-market.mts`, then run one of these commands:

```sh
node kucoin-sdk-market.mts
node kucoin-sdk-market.mts BTC,ETH,SOL --interval 15m --csv candles.csv --json markets.json
node kucoin-sdk-market.mts BTC,ETH --stream --seconds 30
node kucoin-sdk-market.mts BTC,ETH --serve --port 8080
```

Pass up to 10 comma-separated asset symbols. The defaults are BTC and ETH. The module maps each asset to the KuCoin market quoted in USDT, for example `BTC-USDT` for Bitcoin.

| Data | KuCoin SDK call |
| --- | --- |
| Latest price, 24-hour high and low, and volume | `SpotClient.getTickers()` |
| Order book | `SpotClient.getOrderBookLevel100()` |
| Candles | `SpotClient.getKlines()` |
| Live prices | `WebsocketClient.subscribe()` |

### Read KuCoin prices, order books and candles {#kucoin-market-monitor-snapshot}

`getMarket()` returns prices and volumes as numbers. The order book contains up to five bid and ask levels. `spreadBps` is the difference between the best ask and best bid divided by their midpoint, in basis points. Available candle intervals are 1m, 5m, 15m, 1h, 4h and 1d. Candles run from oldest to newest; use only entries whose `closed` field is true when storing completed candles.

<<< @/../examples/kucoin-sdk-market.ts#snapshot

### Stream KuCoin prices {#kucoin-market-monitor-stream}

`watchMarkets()` subscribes to every requested asset with one WebSocket client. It closes the connection after the specified duration or when you abort it, and resolves with the number of price updates received. `openStream()` starts a longer-lived connection and returns a `close()` function, which the dashboard uses.

The full implementation is in the [complete module](#kucoin-market-monitor-program).

### Open the KuCoin dashboard and read its API {#kucoin-market-monitor-dashboard}

With `--serve`, open [http://127.0.0.1:8080](http://127.0.0.1:8080). The dashboard receives updates through Server-Sent Events every second.

| Endpoint | Response |
| --- | --- |
| `/api/markets` | Price, order book and candle snapshots for each asset, cached for 10 seconds |
| `/api/live` | Latest prices and the status of each market |
| `/api/candles.csv` | Selected candles as a CSV download |
| `/api/events` | Server-Sent Events stream used by the dashboard |

If one market fails, its result contains an error and the other markets are still returned. The server listens only on `127.0.0.1` and accepts only GET requests. Press Ctrl+C to stop it.

### Use the KuCoin market module in your application {#kucoin-market-monitor-import}

Save this as `app.mts` next to `kucoin-sdk-market.mts` and run `node app.mts`. Importing the module does not start its command-line program.

```typescript
import {
  createKucoin,
  type MarketSnapshot,
} from './kucoin-sdk-market.mts';

const exchange = createKucoin();
const market: MarketSnapshot = await exchange.getMarket('BTC', '1h');
const completed = market.candles.filter((candle) => candle.closed);
console.log(market.symbol, market.price, completed.length);

await exchange.watchMarkets(['BTC', 'ETH'], (update) => {
  console.log(update.asset, update.price);
}, { durationMs: 10_000 });
```

### KuCoin market monitor program {#kucoin-market-monitor-program}

<details>
<summary>Show kucoin-sdk-market.mts</summary>

<<< @/../examples/kucoin-sdk-market.ts

</details>

For account balances and orders, follow [KuCoin authentication](/guides/authentication). Keep API keys on your server, restrict them with strict IP whitelists wherever supported, grant only the minimum required permissions and disable withdrawals.

The same kind of program is available for [Hyperliquid](https://docs.siebly.com/hyperliquid/#hyperliquid-monitor), [Binance](https://docs.siebly.com/binance/#binance-market-monitor), [Bybit](https://docs.siebly.com/bybit/#bybit-market-monitor), [OKX](https://docs.siebly.com/okx/#okx-market-monitor), [Bitget](https://docs.siebly.com/bitget/#bitget-market-monitor), [Gate.io](https://docs.siebly.com/gateio/#gateio-market-monitor), [Coinbase](https://docs.siebly.com/coinbase/#coinbase-market-monitor), [Kraken](https://docs.siebly.com/kraken/#kraken-market-monitor) and [HTX](https://docs.siebly.com/htx/#htx-market-monitor). You can also [connect to all 10 crypto exchange APIs](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html) from one TypeScript program.

## Choose a client

<!--@include: ./clients.md#client-list-->

## KuCoin guides for market data, trading and bots {#cross-exchange-guides}

The [crypto exchange API guide in TypeScript](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html) reads BTC prices from Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX in one program. Each guide below works with the KuCoin SDK.

To read perpetual, Spot and HIP-3 data from Hyperliquid alongside KuCoin, use the [Hyperliquid TypeScript and JavaScript SDK](https://docs.siebly.com/hyperliquid/). The [crypto exchange API service](https://docs.siebly.com/hyperliquid/guides/crypto-exchange-api.html) serves prices and order books from all 10 exchanges. For Binance Spot and Futures, see the [Binance API guide](https://docs.siebly.com/binance/guides/binance-api-nodejs.html).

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
| [KuCoin historical data API](/guides/kucoin-historical-data-api) | Spot and Futures candles and funding history in SQLite, CSV and JSON |
| [KuCoin Order Book API](/guides/kucoin-order-book-api) | Bids, asks, spreads, market depth and estimated execution prices |
| [KuCoin Technical Indicators API](/guides/kucoin-technical-indicators-api) | RSI, MACD, moving averages, Bollinger Bands and ATR across timeframes |
| [Read crypto futures and open interest](https://docs.siebly.com/hyperliquid/guides/crypto-futures-api.html) | Perpetual contract specifications, mark prices and index prices |
| [KuCoin Price API](/guides/kucoin-price-api) | Current and historical Spot prices, market movers, conversions and price alerts |
| [KuCoin Volume API](/guides/kucoin-volume-api) | 24-hour and historical Spot trading volume, volume profiles and volume spike detection |
| [KuCoin Trade History API](/guides/kucoin-trade-history-api) | Export account fills to CSV and JSON, calculate average execution prices and maintain an archive |
| [KuCoin Order History API](/guides/kucoin-order-history-api) | Read open, filled and cancelled Spot, margin and futures orders, check order status and export to CSV or JSON |
| [KuCoin Chart API](/guides/kucoin-chart-api) | Candlestick and Heikin Ashi charts with volume, moving averages, Bollinger Bands and RSI |
| [KuCoin React API](/guides/kucoin-react) | Build a React and Vite dashboard with candlestick charts and a saved watchlist |
| [KuCoin Funding Rate API](/guides/kucoin-funding-rate-api) | Current and historical perpetual funding, payment estimates, alerts and HTTP API |
| [KuCoin Account Balance API](/guides/kucoin-account-balance-api) | Read funding, trading, margin and futures balances, value assets in USDT and compare snapshots |
| [KuCoin Positions API](/guides/kucoin-positions-api) | Open futures positions, liquidation distances, exposure and change monitoring |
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
| [Build a KuCoin trading bot](/guides/kucoin-trading-bot) | Several Spot pairs, backtesting, paper trading, test orders and live trading |
| [Build a crypto trading bot for 10 exchanges](https://docs.siebly.com/binance/guides/crypto-trading-bot-typescript.html) | Closed candles and orders across several exchanges |
| [Connect TradingView webhooks to crypto exchanges](https://docs.siebly.com/hyperliquid/guides/tradingview-webhook.html) | Authenticated alerts converted to exchange orders |
| [Build an AI crypto trading bot](https://docs.siebly.com/hyperliquid/guides/ai-crypto-trading-bot.html) | Language model tools with order limits |
| [Use crypto exchange data in an MCP server](https://docs.siebly.com/hyperliquid/guides/mcp-server.html) | Read-only market data tools for AI agents |
| [Connect AI agents with a KuCoin MCP server](/guides/kucoin-mcp-server) | Connect Claude, Cursor or Codex to KuCoin Spot, futures, funding and optional read-only account data |

## Next steps

- [Follow the complete KuCoin API guide in Node.js and TypeScript](/guides/kucoin-api-nodejs).
- [Read market data](/guides/market-data) or [stream tickers](/guides/websockets).
- [Discover KuCoin trading pairs, currency networks and new listings](/guides/kucoin-trading-pairs-api).
- [Read account balances](/guides/authentication) and [subscribe to private updates](/guides/private-streams).
- [Create, secure and check a KuCoin API key](/guides/api-key).
- [Place, amend and cancel Spot orders](/guides/orders).
- [Use the KuCoin Spot API for market data, balances and orders](/guides/kucoin-spot-api).
- [Read KuCoin futures contracts and manage futures orders and positions](/guides/kucoin-futures-api).
- [Use the KuCoin Margin API for cross and isolated margin, borrowing and repayment](/guides/kucoin-margin-api).
- [Send WebSocket API requests](/guides/websocket-api).
- [Configure your clients](/guides/configuration), [prepare for production](/guides/production) or [browse the reference](/reference).
- [Read the KuCoin SDK FAQ](/faq/) or visit the [KuCoin SDK overview on Siebly.com](https://siebly.com/sdk/kucoin/).

## KuCoin API and SDK questions {#api-faq}

### How do I get started with the KuCoin API in TypeScript?

Install `kucoin-api`, which includes TypeScript definitions and works with plain JavaScript. Start with `SpotClient` for public prices and no credentials. Choose the [TypeScript project setup](/environments/typescript) or the [JavaScript project setup](/environments/node), then read the [KuCoin API guide](/guides/kucoin-api-nodejs).

### How do I use a KuCoin API key with the SDK?

Pass `apiKey`, `apiSecret` and `apiPassphrase` to `SpotClient`. Use `apiRegion` to select the routing for your KuCoin account. Keep credentials on your server, restrict the key with a strict IP whitelist, grant only the minimum required permissions and leave withdrawals disabled. The [KuCoin authentication guide](/guides/authentication) has a complete example.

### Can I test the KuCoin API without trading real funds?

The KuCoin SDK does not provide a testnet or demo mode. `SpotClient.submitHFOrderTest()` checks a Spot order with live credentials without sending it to the matching engine. See [KuCoin testing environments](/guides/testing-environments).

### How do I use the KuCoin API together with other crypto exchanges?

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

[KuCoin market data explorer](/guides/market-data#kucoin-market-data-api).
