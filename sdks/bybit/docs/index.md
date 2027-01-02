---
title: "Bybit TypeScript & JavaScript SDK for Node.js"
description: "Open-source Bybit TypeScript and JavaScript SDK for Node.js (bybit-api). Typed V5 REST and WebSocket clients for Spot, perpetuals, options, account queries and order management."
faq:
  - q: "How do I get started with the Bybit API in TypeScript?"
    a: "Install bybit-api, which includes TypeScript definitions and works with plain JavaScript. Start with RestClientV5 for public prices and no credentials. Choose the TypeScript project setup or the JavaScript project setup, then read the Bybit API guide."
  - q: "How do I use a Bybit API key with the SDK?"
    a: "Pass the API key and secret as key and secret to RestClientV5. Keep credentials on your server, restrict the key with a strict IP whitelist, grant only the minimum required permissions and leave withdrawals disabled. The Bybit authentication guide has a complete example."
  - q: "Can I test the Bybit API without trading real funds?"
    a: "Yes. Bybit has a separate Testnet (testnet: true) and Demo Trading (demoTrading: true, testnet: false). Each environment needs its own credentials. See Bybit testing environments."
  - q: "How do I use the Bybit API together with other crypto exchanges?"
    a: "Install the SDK for each exchange in the same application. The crypto exchange API guide reads prices from Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. For continuous updates, use the cross-exchange WebSocket guide."
---

<script setup>
import sdk from './.vitepress/generated.json';
</script>

# Bybit TypeScript & JavaScript API SDK

[`bybit-api`](https://www.npmjs.com/package/bybit-api) provides TypeScript and JavaScript clients for Bybit V5 REST and WebSocket APIs, covering market data, account queries and trading.

Start with a public price request, then add account access, orders or streaming updates as needed.

<p class="sdk-release">JavaScript &amp; TypeScript <span>·</span> v{{ sdk.version }} <span>·</span> {{ sdk.license }} license</p>

## Installation

<!--@include: ./.vitepress/snippets/installation.md-->

## First request {#usage}

Save the following JavaScript as `prices.mjs` after installing the package. It reads the bid and ask for BTCUSDT and calculates the spread without an API key.

```js
import { RestClientV5 } from 'bybit-api';

const client = new RestClientV5({ throwExceptions: true });
const response = await client.getOrderbook({
  category: 'spot',
  symbol: 'BTCUSDT',
  limit: 5,
});
const bid = response.result.b[0];
const ask = response.result.a[0];

if (!bid || !ask) {
  throw new Error('The BTCUSDT order book has an empty side.');
}

console.log({
  bid: bid[0],
  ask: ask[0],
  spread: (Number(ask[0]) - Number(bid[0])).toFixed(2),
});
```

Run `node prices.mjs`. For TypeScript project setup, see the [Node.js quickstart](/getting-started). The [Bybit API guide](/guides/bybit-api-nodejs) covers market data, WebSocket prices, account balances and orders.

## Build a Bybit market monitor in TypeScript {#bybit-market-monitor}

This read-only module retrieves Bybit Spot prices, order books and candles, streams live prices over WebSocket and serves a local browser dashboard. Install `bybit-api` and use Node.js 24 or later. No API key is required.

Save the [complete module](#bybit-market-monitor-program) as `bybit-sdk-market.mts`, then run one of these commands:

```sh
node bybit-sdk-market.mts
node bybit-sdk-market.mts BTC,ETH,SOL --interval 15m --csv candles.csv --json markets.json
node bybit-sdk-market.mts BTC,ETH --stream --seconds 30
node bybit-sdk-market.mts BTC,ETH --serve --port 8080
```

Pass up to 10 comma-separated asset symbols. The defaults are BTC and ETH. The module maps each asset to the Bybit market quoted in USDT, for example `BTCUSDT` for Bitcoin.

| Data | Bybit SDK call |
| --- | --- |
| Latest price, 24-hour high and low, and volume | `RestClientV5.getTickers()` |
| Order book | `RestClientV5.getOrderbook()` |
| Candles | `RestClientV5.getKline()` |
| Live prices | `WebsocketClient.subscribeV5()` |

### Read Bybit prices, order books and candles {#bybit-market-monitor-snapshot}

`getMarket()` returns prices and volumes as numbers. The order book contains up to five bid and ask levels. `spreadBps` is the difference between the best ask and best bid divided by their midpoint, in basis points. Available candle intervals are 1m, 5m, 15m, 1h, 4h and 1d. Candles run from oldest to newest; use only entries whose `closed` field is true when storing completed candles.

<<< @/../examples/bybit-sdk-market.ts#snapshot

### Stream Bybit prices {#bybit-market-monitor-stream}

`watchMarkets()` subscribes to every requested asset with one WebSocket client. It closes the connection after the specified duration or when you abort it, and resolves with the number of price updates received. `openStream()` starts a longer-lived connection and returns a `close()` function, which the dashboard uses.

The full implementation is in the [complete module](#bybit-market-monitor-program).

### Open the Bybit dashboard and read its API {#bybit-market-monitor-dashboard}

With `--serve`, open [http://127.0.0.1:8080](http://127.0.0.1:8080). The dashboard receives updates through Server-Sent Events every second.

| Endpoint | Response |
| --- | --- |
| `/api/markets` | Price, order book and candle snapshots for each asset, cached for 10 seconds |
| `/api/live` | Latest prices and the status of each market |
| `/api/candles.csv` | Selected candles as a CSV download |
| `/api/events` | Server-Sent Events stream used by the dashboard |

If one market fails, its result contains an error and the other markets are still returned. The server listens only on `127.0.0.1` and accepts only GET requests. Press Ctrl+C to stop it.

### Use the Bybit market module in your application {#bybit-market-monitor-import}

Save this as `app.mts` next to `bybit-sdk-market.mts` and run `node app.mts`. Importing the module does not start its command-line program.

```typescript
import {
  createBybit,
  type MarketSnapshot,
} from './bybit-sdk-market.mts';

const exchange = createBybit();
const market: MarketSnapshot = await exchange.getMarket('BTC', '1h');
const completed = market.candles.filter((candle) => candle.closed);
console.log(market.symbol, market.price, completed.length);

await exchange.watchMarkets(['BTC', 'ETH'], (update) => {
  console.log(update.asset, update.price);
}, { durationMs: 10_000 });
```

### Bybit market monitor program {#bybit-market-monitor-program}

<details>
<summary>Show bybit-sdk-market.mts</summary>

<<< @/../examples/bybit-sdk-market.ts

</details>

For account balances and orders, follow [Bybit authentication](/guides/authentication). Keep API keys on your server, restrict them with strict IP whitelists wherever supported, grant only the minimum required permissions and disable withdrawals.

The same kind of program is available for [Hyperliquid](https://docs.siebly.com/hyperliquid/#hyperliquid-monitor), [Binance](https://docs.siebly.com/binance/#binance-market-monitor), [OKX](https://docs.siebly.com/okx/#okx-market-monitor), [Bitget](https://docs.siebly.com/bitget/#bitget-market-monitor), [KuCoin](https://docs.siebly.com/kucoin/#kucoin-market-monitor), [Gate.io](https://docs.siebly.com/gateio/#gateio-market-monitor), [Coinbase](https://docs.siebly.com/coinbase/#coinbase-market-monitor), [Kraken](https://docs.siebly.com/kraken/#kraken-market-monitor) and [HTX](https://docs.siebly.com/htx/#htx-market-monitor). You can also [connect to all 10 crypto exchange APIs](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html) from one TypeScript program.

## Choose a client

<!--@include: ./clients.md#client-list-->

## Bybit guides for market data, trading and bots {#cross-exchange-guides}

The [crypto exchange API guide in TypeScript](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html) reads BTC prices from Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX in one program. Each guide below works with the Bybit SDK.

To read perpetual, Spot and HIP-3 data from Hyperliquid alongside Bybit, use the [Hyperliquid TypeScript and JavaScript SDK](https://docs.siebly.com/hyperliquid/). The [crypto exchange API service](https://docs.siebly.com/hyperliquid/guides/crypto-exchange-api.html) serves prices and order books from all 10 exchanges. For Binance Spot and Futures, see the [Binance API guide](https://docs.siebly.com/binance/guides/binance-api-nodejs.html).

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
| [Bybit Price API](/guides/bybit-price-api) | Current and historical Spot prices, market movers, conversions and price alerts |
| [Bybit Trading Pairs API](/guides/bybit-trading-pairs-api) | Spot symbols, price tick sizes, minimum orders, order rounding and listing changes |
| [Bybit Volume API](/guides/bybit-volume-api) | 24-hour and historical Spot trading volume, volume profiles and volume spike detection |
| [Bybit Trade History API](/guides/bybit-trade-history-api) | Export account fills to CSV and JSON, calculate average execution prices and maintain an archive |
| [Bybit Chart API](/guides/bybit-chart-api) | Candlestick and Heikin Ashi charts with volume, moving averages, Bollinger Bands and RSI |
| [Bybit React API](/guides/bybit-react) | Build a React and Vite dashboard with candlestick charts and a saved watchlist |
| [Bybit API in Next.js and React](/guides/bybit-nextjs) | Build App Router routes, live React prices and protected account access |
| [Bybit Funding Rate API](/guides/bybit-funding-rate-api) | Current and historical perpetual funding, payment estimates, alerts and HTTP API |
| [Bybit Open Interest API](/guides/bybit-open-interest-api) | Current and historical open interest, long/short ratios, monitoring and CSV exports |
| [Bybit Account Balance API](/guides/bybit-account-balance-api) | Read and value account balances, export CSV and compare snapshots |
| [Bybit Deposits and Withdrawals API](/guides/bybit-deposits-withdrawals-api) | Get deposit addresses, check networks, export transfer history and monitor status changes |
| [Bybit Positions API](/guides/bybit-positions-api) | Open futures positions, liquidation distances, exposure and change monitoring |
| [Download Bybit historical data](/guides/bybit-historical-data-api) | Spot and Futures candles, funding rates and open interest in SQLite, CSV and JSON |
| [Bybit Order Book API](/guides/bybit-order-book-api) | Bids, asks, spreads, market depth and estimated execution prices |
| [Bybit Technical Indicators API](/guides/bybit-technical-indicators-api) | RSI, MACD, moving averages, Bollinger Bands and ATR across timeframes |
| [Bybit Candlestick Patterns API](/guides/bybit-candlestick-patterns-api) | Candlestick patterns, support and resistance, breakouts and daily pivots |
| [Compare crypto funding rates](https://docs.siebly.com/hyperliquid/guides/crypto-funding-rate-api.html) | Current and historical perpetual funding rates |
| [Stream live crypto prices over WebSocket](https://docs.siebly.com/hyperliquid/guides/crypto-websocket-api.html) | Price updates from every exchange in one program |

### Accounts and trading

| Guide | What the examples cover |
| --- | --- |
| [Bybit Testnet and Demo Trading API](/guides/testing-environments) | Compare test environments, check balances, stream updates and test Spot and perpetual orders |
| [Read crypto portfolio balances](https://docs.siebly.com/hyperliquid/guides/crypto-portfolio-api.html) | Account balances and portfolio value |
| [Place, check and cancel crypto orders](https://docs.siebly.com/hyperliquid/guides/crypto-trading-api.html) | Limit, post-only and market orders with exchange-specific rounding |

### Trading bots and AI agents

| Guide | What the examples cover |
| --- | --- |
| [Build a Bybit trading bot](/guides/bybit-trading-bot) | Spot and perpetual futures, backtesting, paper trading and WebSocket updates |
| [Build a crypto trading bot for 10 exchanges](https://docs.siebly.com/binance/guides/crypto-trading-bot-typescript.html) | Closed candles and orders across several exchanges |
| [Connect TradingView webhooks to crypto exchanges](https://docs.siebly.com/hyperliquid/guides/tradingview-webhook.html) | Authenticated alerts converted to exchange orders |
| [Connect TradingView to Bybit](/guides/bybit-tradingview-webhook) | TradingView webhooks for Spot and linear perpetuals, position closes and order cancellations |
| [Build an AI crypto trading bot](https://docs.siebly.com/hyperliquid/guides/ai-crypto-trading-bot.html) | Language model tools with order limits |
| [Use crypto exchange data in an MCP server](https://docs.siebly.com/hyperliquid/guides/mcp-server.html) | Read-only market data tools for AI agents |
| [Connect AI agents with a Bybit MCP server](/guides/bybit-mcp-server) | Connect Claude, Cursor or Codex to Bybit Spot, futures, options and optional read-only account data |

## Next steps

- [Run your first request](/getting-started).
- [Follow the complete Bybit API guide in Node.js and TypeScript](/guides/bybit-api-nodejs).
- [Read an order book](/guides/market-data).
- [Read Bybit margin rates, collateral and liabilities, borrow, repay and place leveraged spot orders](/guides/bybit-margin-api).
- [Read Bybit Earn products, historical APR and account rewards](/guides/bybit-earn-api).
- [Read the Bybit options chain, implied volatility and Greeks](/guides/bybit-options-api).
- [Use the Bybit Spot API for market data, balances and orders](/guides/bybit-spot-api).
- [Explore Bybit futures and perpetual contracts](/guides/bybit-futures-api).
- [Subscribe to live market updates](/guides/websockets).
- [Configure authentication](/guides/authentication).
- [Create, secure and check a Bybit API key](/guides/api-key).
- [Prepare for production](/guides/production) or [troubleshoot a problem](/guides/troubleshooting).
- [Browse the complete API reference](/reference).
- [Read the Bybit SDK FAQ](/faq/) or visit the [Bybit SDK overview on Siebly.com](https://siebly.com/sdk/bybit/).

For a longer walkthrough, see the [Bybit JavaScript tutorial on Siebly.io](https://siebly.io/sdk/bybit/javascript/tutorial).

## Bybit API and SDK questions {#api-faq}

### How do I get started with the Bybit API in TypeScript?

Install `bybit-api`, which includes TypeScript definitions and works with plain JavaScript. Start with `RestClientV5` for public prices and no credentials. Choose the [TypeScript project setup](/environments/typescript) or the [JavaScript project setup](/environments/node), then read the [Bybit API guide](/guides/bybit-api-nodejs).

### How do I use a Bybit API key with the SDK?

Pass the API key and secret as `key` and `secret` to `RestClientV5`. Keep credentials on your server, restrict the key with a strict IP whitelist, grant only the minimum required permissions and leave withdrawals disabled. The [Bybit authentication guide](/guides/authentication) has a complete example.

### Can I test the Bybit API without trading real funds?

Yes. Bybit has a separate Testnet (`testnet: true`) and Demo Trading (`demoTrading: true`, `testnet: false`). Each environment needs its own credentials. See [Bybit testing environments](/guides/testing-environments).

### How do I use the Bybit API together with other crypto exchanges?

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

For Spot, linear, inverse and options data in one program, see the [Bybit market data explorer](/guides/market-data#bybit-market-data-api).
