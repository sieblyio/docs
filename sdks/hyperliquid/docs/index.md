---
title: "Hyperliquid TypeScript & JavaScript SDK"
description: "Install @siebly/hyperliquid-api, the open-source Hyperliquid TypeScript and JavaScript SDK. Run examples for market data, accounts, WebSocket streams and Testnet orders."
faq:
  - q: "Can I use the Hyperliquid API without an account?"
    a: "Yes. Public Hyperliquid market data requires no account, registration or API key. Call getAllMids() for current perpetual and Spot mid prices. Requests are subject to Hyperliquid API rate limits: each IP address has a REST weight budget of 1200 per minute."
  - q: "Does Hyperliquid have an API key?"
    a: "Hyperliquid uses API wallets instead of API key and secret pairs. Your main account approves an API wallet, which signs orders and cancellations on its behalf. Reading positions and balances needs only the public address of the main account. Use a dedicated API wallet with minimum required permissions, keep its key on your server, and apply strict IP whitelists on servers and infrastructure wherever supported."
  - q: "Can I use the Hyperliquid SDK with JavaScript and TypeScript?"
    a: "Yes. @siebly/hyperliquid-api includes ES module and CommonJS builds along with its own TypeScript definitions. Follow the Hyperliquid JavaScript SDK guide to run a program without compiling, or use the typed Hyperliquid TypeScript examples."
  - q: "Does the Hyperliquid SDK support Spot and HIP-3 markets?"
    a: "Yes. The same SDK covers native perpetuals, Hyperliquid Spot and HIP-3 perpetual markets. Call nameToCoin() to resolve a readable Spot pair such as HYPE/USDC to the coin identifier used by the API. See the Hyperliquid perpetuals API guide for futures positions, funding and orders."
  - q: "How do I stream live Hyperliquid prices?"
    a: "Create a WebsocketClient, register a listener for the message event, and subscribe to { type: 'allMids' } or { type: 'l2Book', coin: 'BTC' }. The client reconnects and restores subscriptions after an unexpected disconnect. Close it with closeAll() when the program stops. See Hyperliquid WebSocket streams, or use the WebSocket API when you want a promise for a single request."
  - q: "Is there a Hyperliquid testnet for API development?"
    a: "Yes. Pass testnet: true to REST and WebSocket clients. Approve a separate API wallet on Testnet and use a Testnet account funded with test USDC. The Hyperliquid Testnet guide shows how to check the connection and place a test order."
---

<script setup>
import sdk from './.vitepress/generated.json';
</script>

# Hyperliquid TypeScript & JavaScript SDK

[`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) is an open-source Hyperliquid SDK for TypeScript and JavaScript. It connects to the Hyperliquid API to read perpetual, Spot and HIP-3 markets, query accounts, stream live data and sign trading orders. The [source code](https://github.com/sieblyio/hyperliquid-api) is on GitHub under the MIT licence.

<p class="sdk-release">JavaScript &amp; TypeScript <span>·</span> v{{ sdk.version }} <template v-if="sdk.license"><span>·</span> {{ sdk.license }} license</template></p>

## Installation

<!--@include: ./.vitepress/snippets/installation.md-->

## Hyperliquid JavaScript SDK example {#usage}

Save this as `prices.mjs` after installing the package. It reads the BTC mid price from the public Hyperliquid API and runs without a compiler, wallet or private key.

::: code-group
<<< @/../examples/first-call.ts{js} [JavaScript ES module]

```js [CommonJS]
const { RestClient } = require('@siebly/hyperliquid-api');

async function main() {
  const client = new RestClient();
  const mids = await client.getAllMids();
  if (mids.BTC === undefined) {
    throw new Error('BTC was not present in the mid-price response.');
  }
  console.log('BTC mid price:', mids.BTC);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
```
:::

Run `node prices.mjs`. For the CommonJS version, save the file as `prices.cjs` and run `node prices.cjs`. The output is `BTC mid price:` followed by the price returned by Hyperliquid as a string. See the [Node.js quickstart](/getting-started) for more setup details.

## Read Hyperliquid prices with TypeScript {#typescript-example}

This program uses `RestClient` to read BTC, ETH, SOL and HYPE perpetual prices, 24-hour changes and trading volume. It needs no API wallet or private key. Save it as `hyperliquid-prices.mts` and run `node hyperliquid-prices.mts` with Node.js 24 or later.

<<< @/../examples/hyperliquid-prices.ts

## Build a Hyperliquid market and account monitor {#hyperliquid-monitor}

The TypeScript module below reads perpetual, Spot and HIP-3 markets, loads account positions and balances, and streams order book updates. It is read-only. Save the [complete module](#hyperliquid-monitor-program) as `hyperliquid-sdk-hub.mts` and run one of these commands:

```sh
node hyperliquid-sdk-hub.mts
node hyperliquid-sdk-hub.mts BTC,HYPE/USDC,xyz:TSLA --stream
node hyperliquid-sdk-hub.mts BTC --testnet --stream
```

Pass up to 10 comma-separated markets. With `--stream`, the program listens for 10 seconds after reading the initial data, then closes the connection. Press Ctrl+C to stop earlier. Optional: set `HYPERLIQUID_ACCOUNT_ADDRESS` to the main account's public address to print its positions and Spot balances too.

| Market | Example | Hyperliquid identifier |
| --- | --- | --- |
| [Perpetuals](/guides/hyperliquid-perpetuals-api) | `BTC`, `HYPE` | The coin name, such as `BTC` |
| [Spot](/guides/hyperliquid-spot-api) | `HYPE/USDC` | The pair identifier, such as `@107` |
| [HIP-3](/guides/hyperliquid-hip3-api) | `xyz:TSLA` | The DEX name and coin, separated by a colon |

The SDK resolves readable market names through `resolveAsset()`. HIP-3 markets differ between Mainnet and Testnet; call `getPerpDexs()` to list the DEXs on the network you are using.

### Read perpetual, Spot and HIP-3 market data {#hyperliquid-monitor-markets}

`getMarket()` loads the mid price, order book and latest hourly candle. For perpetual and HIP-3 markets, it also returns the mark price, funding rate and open interest. Prices and funding rates remain strings as returned by the API. An empty side of the order book returns a null bid or ask.

The latest candle can still be open. Compare its end time, `T`, with the current time before storing it as a closed candle.

<<< @/../examples/hyperliquid-sdk-hub.ts#snapshot

### Read Hyperliquid positions and balances {#hyperliquid-monitor-account}

`getAccount()` needs only the public address of the main account. Pass a HIP-3 DEX name as the second argument to read positions on that DEX. A negative `szi` value is a short position and a positive value is a long position. For unified accounts, read Spot balances as described in the [unified account guide](/guides/hyperliquid-unified-account-api).

<<< @/../examples/hyperliquid-sdk-hub.ts#account

### Stream Hyperliquid order books {#hyperliquid-monitor-stream}

`watchMarkets()` subscribes to each market over one WebSocket connection. Hyperliquid sends a full snapshot in every `l2Book` message. The SDK reconnects and restores subscriptions after an unexpected disconnect. The promise resolves and the connection closes when the duration ends or the abort signal fires.

<<< @/../examples/hyperliquid-sdk-hub.ts#stream

### Import the monitor into your TypeScript application {#hyperliquid-monitor-import}

Save this as `app.mts` beside `hyperliquid-sdk-hub.mts` and run `node app.mts`. Importing the module does not run its command-line program.

```typescript
import {
  createHyperliquid,
  type MarketSnapshot,
} from './hyperliquid-sdk-hub.mts';

const hyperliquid = createHyperliquid();
const snapshot: MarketSnapshot = await hyperliquid.getMarket('HYPE/USDC');
console.log(snapshot.coin, snapshot.bestBid, snapshot.bestAsk);

const controller = new AbortController();
await hyperliquid.watchMarkets(
  ['BTC', 'HYPE/USDC'],
  (book) => {
    console.log(book.coin, book.levels[0][0]?.px, book.levels[1][0]?.px);
    controller.abort();
  },
  { durationMs: 30_000, signal: controller.signal },
);
```

Use `createHyperliquid({ testnet: true })` to query Testnet. For a compiler configuration, see [Hyperliquid TypeScript setup](/environments/typescript).

### Complete Hyperliquid monitor program {#hyperliquid-monitor-program}

<details>
<summary>Show hyperliquid-sdk-hub.mts</summary>

<<< @/../examples/hyperliquid-sdk-hub.ts

</details>

## Place and cancel Hyperliquid orders on Testnet {#hyperliquid-testnet-order}

Create an API wallet on the [Hyperliquid Testnet API page](https://app.hyperliquid-testnet.xyz/API), approve it for your Testnet account and fund that account with test USDC. Use a dedicated API wallet with the minimum required permissions, keep its private key on your server, and apply strict IP whitelists on servers and infrastructure wherever supported. See [Hyperliquid API wallets](/guides/api-key).

<<< @/../examples/testnet-order.ts

Save the program as `testnet-order.mts`. Put `HYPERLIQUID_ACCOUNT_ADDRESS` and `HYPERLIQUID_API_WALLET_KEY` in a private `.env` file, add that file to `.gitignore`, and run `node --env-file=.env testnet-order.mts`. Check the returned status for `resting`, `filled` or `error`, then cancel any resting order with the [order management guide](/guides/orders). If a request times out, check open orders and fills before sending another order.

To list market identifiers across all Hyperliquid DEXs, resolve an API wallet to its main account, or check an order and its fills after a timeout, import [`createHyperliquidInspector()`](/guides/hyperliquid-api-nodejs#hyperliquid-api-discovery) from the module in the Hyperliquid API guide.

To retain history beyond the latest API response, [export Hyperliquid fills, funding payments and transfers](/guides/hyperliquid-api-nodejs#account-statement) to JSON or CSV, or [store closed candles from 10 exchanges in SQLite](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html#historical-candles). The candle synchroniser requests only timestamps missing from your database.

## Hyperliquid REST and WebSocket clients {#clients}

| Client                                                  | Purpose                                                                  |
| ------------------------------------------------------- | ------------------------------------------------------------------------ |
| [`RestClient`](/api/classes/RestClient)                 | Query market data and account state, or submit signed actions over HTTP. |
| [`WebsocketClient`](/api/classes/WebsocketClient)       | Subscribe to market data and account updates.                            |
| [`WebsocketAPIClient`](/api/classes/WebsocketAPIClient) | Call the REST client's methods over a WebSocket connection.              |

See [Clients](/clients) for setup and cleanup, or the [API reference](/reference) for methods and types.

## Common tasks {#common-tasks}

| Task                                 | Guide                                         |
| ------------------------------------ | --------------------------------------------- |
| Read prices, order books and candles | [Market data](/guides/market-data)            |
| Diagnose API errors and rejected orders | [Hyperliquid API errors](/guides/errors#error-diagnostics) |
| Receive market updates               | [WebSocket subscriptions](/guides/websockets) |
| Query accounts or configure a signer | [Authentication](/guides/authentication)      |
| Choose a network and set timeouts    | [Configuration](/guides/configuration)        |
| Trade perpetuals, Spot or HIP-3 | [Perpetuals](/guides/hyperliquid-perpetuals-api), [Spot](/guides/hyperliquid-spot-api) and [HIP-3](/guides/hyperliquid-hip3-api) |
| Set up a TypeScript project | [Hyperliquid TypeScript SDK](/environments/typescript) |
| Connect alerts from TradingView | [TradingView webhooks](/guides/tradingview-webhook) |

## Why use JavaScript or TypeScript for the Hyperliquid API {#why-javascript}

The Hyperliquid API is the same REST and WebSocket interface in every language. This is the leading community maintained open-source JavaScript and TypeScript SDK for that API:

- One package covers perpetuals, Spot, HIP-3 markets, account queries, signed exchange actions, WebSocket streams and the WebSocket API.
- Plain JavaScript runs in Node.js with no compile step. TypeScript types ship with the package if you want them later.
- The same client works in Node.js, Bun, Deno, Cloudflare Workers, and browser apps.
- Signing, nonces, asset IDs, reconnects and resubscribes are handled by the SDK, on Mainnet and Testnet.

### Why not build your own Hyperliquid client? {#why-not-diy}

A basic info request is easy to write. The work is everything after it: EIP-712 and MessagePack action signing, API wallet (agent wallet) approvals, nonces that stay unique per signer, mapping coin names to asset IDs across perpetuals, Spot and HIP-3, WebSocket heartbeats, reconnects and resubscribes, rate limits, and keeping up when Hyperliquid changes the API. That work never really finishes, and it becomes a real maintenance burden over time, especially at scale when a platform runs several exchange integrations in production. Lean on ours instead, and spend your time on what matters.

If you build with AI coding agents, the same applies to your usage limits. Every hour or token spent rebuilding, debugging and maintaining exchange connectivity is one not spent on your actual product. Point your agent at this SDK and it can get straight to your trading logic.

Frequently raised questions:

- **Dependencies:** a short list of well known packages: `ws`, `isomorphic-ws` and `axios` for networking, `ethers` and `@msgpack/msgpack` for signing, `fflate` for compressed WebSocket messages, and `events`. The network libraries `ws` and `axios` are pinned to exact versions.
- **Track record:** built and maintained by Siebly, the team behind 10 open-source exchange SDKs dating back to 2017, with over 4.8 million npm downloads and more than 1,900 GitHub stars so far. Every change runs test suites against the live Hyperliquid REST and WebSocket APIs.
- **Lock-in:** MIT licensed and fully typed. Trading methods accept Hyperliquid's own coin names and asset IDs, so the official API docs still map directly to your code.
- **Size of change:** you can adopt it for one part of your app, such as market data or account streams, without rewriting the rest.


## Market data service for 10 crypto exchanges {#market-data-service}

The [crypto exchange API service](/guides/crypto-exchange-api) serves cached prices and order books from Hyperliquid and nine other exchanges through one HTTP server. You can also import it into your own TypeScript backend.

## Run the Hyperliquid SDK in browsers and other runtimes {#hyperliquid-runtimes}

| Runtime or framework | Setup |
| --- | --- |
| Node.js | [JavaScript](/environments/node) and [TypeScript](/environments/typescript) |
| React and Vite | [Hyperliquid React dashboard](/guides/hyperliquid-react) and [Vite with JavaScript](/environments/vite) |
| Next.js | [Hyperliquid API in Next.js](/guides/hyperliquid-nextjs) |
| Bun and Deno | [Hyperliquid API with Bun and Deno](/guides/hyperliquid-bun-deno) |
| Cloudflare Workers and React Native | [Cloudflare Workers](/environments/cloudflare-workers) and [React Native with Expo](/environments/expo) |

Keep signing keys on a server. Browser applications can use the SDK for public market data, or request signatures from a connected wallet as shown in the [browser trading guide](/guides/hyperliquid-browser-trading).

## Hyperliquid guides for market data, trading and bots {#cross-exchange-guides}

The [crypto exchange API guide in TypeScript](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html) reads BTC prices from Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX in one program. Each guide below works with the Hyperliquid SDK.

### Market data and streams

| Guide | What the examples cover |
| --- | --- |
| [List crypto trading pairs and map symbols](/guides/crypto-trading-pairs-api) | Find listed markets, read tick sizes and detect listings and delistings |
| [Get Bitcoin and crypto prices](/guides/crypto-price-api) | Current prices, 24-hour changes and trading volume |
| [Convert between cryptocurrencies](/guides/crypto-converter-api) | Current and historical cryptocurrency conversion across 10 exchanges |
| [Monitor stablecoin prices](/guides/stablecoin-api) | USD prices and depeg alerts for stablecoins across 10 exchanges |
| [Monitor crypto price alerts](/guides/crypto-price-alerts-api) | Threshold, percentage movement and cross-exchange alerts with webhooks |
| [Build an embeddable crypto price widget](/guides/crypto-price-widget-api) | Live website iframes, SVG images and JSON price data across 10 exchanges |
| [Export crypto prices to Google Sheets and Excel](/guides/crypto-google-sheets-excel) | Current and historical prices, holding values and automatic spreadsheet updates across 10 exchanges |
| [Build a crypto GraphQL API](/guides/crypto-graphql-api) | Query prices, candles and Hyperliquid funding across 10 exchanges through one GraphQL endpoint |
| [Build a crypto market data API](/guides/crypto-market-data-api) | Self-hosted REST API with OpenAPI, combined market snapshots and price streams across 10 exchanges |
| [Backtest crypto trading rules](/guides/crypto-backtesting-api) | Compare simulated trading rules across 10 exchanges and replay saved candles |
| [Compare crypto Spot markets](/guides/crypto-spot-api) | Read Spot order books and candles from 10 exchanges and estimate buy and sell prices |
| [Calculate crypto PnL](/guides/crypto-pnl-api) | Calculate realised and unrealised profit and loss across 10 exchanges |
| [Aggregate crypto open interest](/guides/crypto-open-interest-api) | Compare and monitor perpetual futures open interest across 10 exchanges |
| [Detect crypto candlestick patterns](/guides/crypto-candlestick-patterns-api) | Find candlestick patterns, support and resistance across 10 exchanges |
| [Calculate crypto portfolio risk](/guides/crypto-risk-api) | Calculate value at risk, expected shortfall and stress scenarios across 10 exchanges |
| [Build a Claude Code crypto trading bot](/guides/claude-code-crypto-trading-bot) | Build a paper trading bot with Claude Code across 10 exchanges |
| [Build a ChatGPT crypto trading bot](/guides/chatgpt-crypto-trading-bot) | Connect ChatGPT to live prices and paper trading on 10 exchanges |
| [Build a crypto DCA bot](/guides/crypto-dca-bot) | Schedule and simulate recurring crypto purchases across 10 exchanges |
| [Connect crypto exchanges to n8n](/guides/crypto-n8n) | Automate crypto market reports and price alerts across 10 exchanges |
| [Crypto grid trading bot](/guides/crypto-grid-bot) | Backtest and paper trade crypto grids across 10 exchanges |
| [Crypto TWAP API](/guides/crypto-twap-api) | Plan, simulate and paper trade TWAP, VWAP and percentage-of-volume orders across 10 exchanges |
| [Crypto chart API](/guides/crypto-chart-api) | Create candlestick, line, Heikin Ashi and comparison charts across 10 exchanges |
| [Crypto whale tracker API](/guides/crypto-whale-tracker-api) | Detect large trades and order book walls across 10 exchanges and identify Hyperliquid taker wallets |
| [Crypto database API](/guides/crypto-database-api) | Store prices and volume from 10 exchanges in SQLite, query saved snapshots and serve a crypto database API |
| [Build a crypto dashboard](/guides/crypto-dashboard) | View prices, candlestick charts, order books and live Hyperliquid trades with data from 10 exchanges |
| [Crypto watchlist API](/guides/crypto-watchlist-api) | Save multiple crypto watchlists, track changes across 10 exchanges and monitor price targets |
| [Crypto ticker API](/guides/crypto-ticker-api) | Get normalised prices, bid and ask spreads and 24-hour volume across 10 exchanges through REST and live streams |
| [Crypto basis API](/guides/crypto-basis-api) | Compare Spot and perpetual futures prices across 10 exchanges and get historical Hyperliquid basis and funding |
| [Build a crypto market heatmap](/guides/crypto-heatmap-api) | Market treemap sized by trading volume and coloured by price change across 10 exchanges |
| [Measure crypto market sentiment](/guides/crypto-market-sentiment-api) | Sentiment scores across 10 exchanges and Hyperliquid funding |
| [Build a crypto news API](/guides/crypto-news-api) | Collect exchange announcements, detect price and volume events on 10 exchanges and publish RSS |
| [Crypto position size calculator](/guides/crypto-position-size-calculator) | Calculate long and short order quantities using live prices and market rules from 10 exchanges |
| [Crypto Fibonacci retracement API](/guides/crypto-fibonacci-retracement-api) | Calculate Fibonacci retracement and extension levels and draw charts for 10 exchanges |
| [Crypto VWAP API](/guides/crypto-vwap-api) | Calculate daily, weekly, anchored and rolling VWAP with bands for 10 exchanges |
| [Crypto RSI divergence API](/guides/crypto-rsi-divergence-api) | Detect regular and hidden RSI divergence and draw charts for 10 exchanges |
| [Crypto golden cross API](/guides/crypto-golden-cross-api) | Detect golden crosses and death crosses between moving averages for 10 exchanges |
| [Crypto MACD API](/guides/crypto-macd-api) | Calculate MACD, signal line crossovers, histograms and divergence for 10 exchanges |
| [Crypto Support and Resistance API](/guides/crypto-support-resistance-api) | Find support and resistance zones, breakouts, retests and pivot points for 10 exchanges |
| [Crypto order blocks API](/guides/crypto-order-blocks-api) | Detect bullish and bearish order blocks, retests and breaker blocks for 10 exchanges |
| [Crypto fair value gap API](/guides/crypto-fair-value-gaps-api) | Detect bullish and bearish fair value gaps, fills and inverse fair value gaps for 10 exchanges |
| [Crypto head and shoulders pattern API](/guides/crypto-head-and-shoulders-api) | Detect head and shoulders and inverse head and shoulders patterns, necklines and breakouts for 10 exchanges |
| [Crypto trend lines API](/guides/crypto-trend-lines-api) | Draw rising and falling trend lines and channels and detect breakouts for 10 exchanges |
| [Crypto ADX API](/guides/crypto-adx-api) | Calculate ADX, +DI and -DI and compare trend strength across 10 exchanges |
| [Crypto Ichimoku Cloud API](/guides/crypto-ichimoku-api) | Calculate and chart all five Ichimoku lines across 10 exchanges |
| [Crypto Stochastic Oscillator API](/guides/crypto-stochastic-api) | Calculate stochastic oscillators, stochastic RSI and stochastic momentum index across 10 exchanges |
| [Crypto Market Structure API](/guides/crypto-market-structure-api) | Detect BOS, CHoCH and liquidity sweeps across 10 exchanges and timeframes |
| [Crypto Chart Patterns API](/guides/crypto-chart-patterns-api) | Detect triangles, wedges, flags, double tops and double bottoms across 10 exchanges |
| [Read crypto order books and market depth](/guides/crypto-order-book-api) | Bid-ask spreads, liquidity and estimated execution prices |
| [Crypto depth chart API](/guides/crypto-depth-chart-api) | Draw cumulative market depth charts and record order book liquidity heatmaps for 10 exchanges |
| [Read and record crypto trades](/guides/crypto-trades-api) | Recent and live public trades, VWAP and buy and sell volume |
| [Build live crypto candlestick charts](/guides/crypto-ohlcv-api) | OHLCV candles, resampling and chart data |
| [Download historical crypto data](/guides/historical-crypto-data-api) | Candles for a date range, exported to CSV, JSON or SQLite |
| [Read crypto futures and open interest](/guides/crypto-futures-api) | Perpetual contract specifications, mark prices and index prices |
| [Read crypto options chains](/guides/crypto-options-api) | Call and put options, implied volatility and prices across exchanges |
| [Hyperliquid chart API](/guides/hyperliquid-chart-api) | Live candlestick charts with volume and technical indicators |
| [Hyperliquid React API](/guides/hyperliquid-react) | Build a React and Vite dashboard with candlestick charts and a saved watchlist |
| [Hyperliquid API with Bun and Deno](/guides/hyperliquid-bun-deno) | Serve Hyperliquid markets, candles and live WebSocket data from Bun or Deno |
| [Hyperliquid account permissions API](/guides/hyperliquid-account-permissions-api) | Audit API wallets, multisig signers, approved builders and subaccounts |
| [Hyperliquid Vue API](/guides/hyperliquid-vue) | Build a Vue 3 dashboard with live prices from 10 exchanges |
| [Hyperliquid Angular API](/guides/hyperliquid-angular) | Build an Angular app for perpetual markets, order books, positions and Spot balances |
| [Hyperliquid Svelte API](/guides/hyperliquid-svelte) | Build a Svelte 5 app for crypto market movers and market breadth |
| [Hyperliquid Trade History API](/guides/hyperliquid-trade-history-api) | Export account fills, group them by order, calculate average execution prices and keep a local archive |
| [Hyperliquid Order History API](/guides/hyperliquid-order-history-api) | Read open, filled, cancelled and rejected orders, check order status, watch updates and archive history |
| [Hyperliquid Price Alerts API](/guides/hyperliquid-price-alerts-api) | Monitor price thresholds and percentage movements, save alerts and send webhooks |
| [Hyperliquid Close Position API](/guides/hyperliquid-close-position-api) | Preview and submit full or partial closes with reduce-only market and limit orders |
| [Hyperliquid Multisig API](/guides/hyperliquid-multisig-api) | Multisig signers, approval thresholds, API wallet audits and change monitoring |
| [Hyperliquid Status API](/guides/hyperliquid-status-api) | API availability, latency, clock offset, market data freshness and Prometheus metrics |
| [Hyperliquid Prometheus and Grafana](/guides/hyperliquid-prometheus-grafana) | Export perpetual, HIP-3, Spot and order book metrics and create monitoring dashboards |
| [Hyperliquid Account Balance API](/guides/hyperliquid-account-balance-api) | Read Spot, perpetual, HIP-3 and subaccount balances, value tokens, export CSV and compare snapshots |
| [Hyperliquid API with Docker](/guides/hyperliquid-docker) | Run a persistent market data collector with Docker and Docker Compose, query stored prices and candles, and back up SQLite |
| [Hyperliquid API Testing and Mocking](/guides/hyperliquid-api-testing) | Write offline unit tests for market data, errors, timeouts and orders, and run them in GitHub Actions |
| [Check crypto exchange API status](/guides/crypto-exchange-status-api) | Availability, maintenance, latency and server time across 10 exchanges |
| [Crypto API rate limits](/guides/crypto-api-rate-limits) | Queue, cache and retry public market data requests across 10 exchanges |
| [Crypto exchange API service](/guides/crypto-exchange-api) | Serve cached prices and order books from 10 exchanges |
| [Hyperliquid Trading Pairs API](/guides/hyperliquid-pairs-api) | Search trading pairs, resolve asset IDs, round prices and sizes, and detect listings and delistings |
| [Hyperliquid Oracle API](/guides/hyperliquid-oracle-api) | Oracle, mark and mid prices, deviations, premium history and live WebSocket updates |
| [Hyperliquid Volatility API](/guides/hyperliquid-volatility-api) | Historical volatility, ATR, drawdowns and price spikes |
| [Hyperliquid Volume API](/guides/hyperliquid-volume-api) | Trading volume across perpetual, Spot and HIP-3 markets, volume profiles and spikes |
| [Hyperliquid Order Flow API](/guides/hyperliquid-order-flow-api) | Cumulative volume delta, footprint charts, VWAP and live trade analysis |
| [Hyperliquid Stocks API](/guides/hyperliquid-stocks-api) | Stock, commodity, index and forex perpetuals across HIP-3 DEXs |
| [Financial data API](/guides/financial-data-api) | Crypto, stock, gold, oil and forex prices from Hyperliquid and nine other exchanges |
| [Hyperliquid Whale Tracker API](/guides/hyperliquid-whale-tracker-api) | Large trades, active wallets, whale positions and live trade recordings |
| [Compare crypto funding rates](/guides/crypto-funding-rate-api) | Current and historical perpetual funding rates |
| [Stream Hyperliquid markets and accounts over WebSocket](/guides/websockets#multi-market-service) | Live Hyperliquid prices, order books, trades, candles and account updates |
| [Stream live crypto prices over WebSocket](/guides/crypto-websocket-api) | Price updates from every exchange in one program |

### Accounts and trading

| Guide | What the examples cover |
| --- | --- |
| [Read crypto portfolio balances](/guides/crypto-portfolio-api) | Account balances and portfolio value |
| [Place, check and cancel crypto orders](/guides/crypto-trading-api) | Limit, post-only and market orders with exchange-specific rounding |

### Trading bots and AI agents

| Guide | What the examples cover |
| --- | --- |
| [Build a Hyperliquid trading bot](/guides/trading-bot) | A TypeScript bot for Hyperliquid market data and orders |
| [Build a Hyperliquid grid trading bot](/guides/hyperliquid-grid-bot) | Arithmetic and geometric grids, backtesting and post-only orders |
| [Build a Hyperliquid DCA bot](/guides/hyperliquid-dca-bot) | Scheduled Spot and perpetual purchases across several markets, backtesting and paper trading |
| [Build a Hyperliquid market making bot](/guides/hyperliquid-market-making-bot) | Post-only bids and asks around the mid price, inventory limits, backtesting and paper trading |
| [Build a Hyperliquid Spot rebalancing bot](/guides/hyperliquid-rebalancing-bot) | Target portfolio percentages, threshold rebalancing, backtesting and paper trading |
| [Build a Hyperliquid algorithmic trading program](/guides/hyperliquid-algorithmic-trading) | RSI, Bollinger Bands and breakouts, backtesting and long or short perpetual positions |
| [Build a crypto algorithmic trading program](/guides/crypto-algorithmic-trading) | Backtesting, saved paper sessions and orders across 10 exchanges |
| [Build a DEX API with Hyperliquid](/guides/dex-api) | Discover DEX markets, read public wallets and compare quotes across 10 exchanges |
| [Build a crypto testnet API program](/guides/crypto-testnet-api) | Compare test and production markets, and place and cancel test orders across 10 exchanges |
| [Build a Bitcoin API](/guides/bitcoin-api) | Read live and historical Bitcoin prices from 10 exchanges, convert satoshis and stream BTC trades |
| [Build an Ethereum API](/guides/ethereum-api) | Read ETH prices, funding and ETH/BTC ratios from 10 exchanges and convert wei |
| [Build a Solana API](/guides/solana-api) | Read SOL prices from 10 exchanges and Solana ecosystem tokens, and convert SOL to lamports |
| [Build an XRP API](/guides/xrp-api) | Read XRP prices from 10 exchanges and direct XRP trading pairs, convert XRP to drops and check destination tags |
| [Build a Cardano API](/guides/cardano-api) | Read ADA prices from 10 exchanges, analyse historical volatility and correlation, and convert ADA to lovelace |
| [Meme coin API](/guides/crypto-meme-coin-api) | Compare DOGE, PEPE, SHIB and other meme coin prices, funding and order books across 10 exchanges |
| [Get the HYPE price](/guides/hype-api) | Read HYPE prices from 10 exchanges, chart Spot and perpetual prices, calculate market capitalisation and value wallet and staking balances |
| [Calculate crypto market cap](/guides/crypto-market-cap-api) | Rank cryptocurrencies by market cap using 10 exchanges, calculate Bitcoin dominance and download historical market caps |
| [Build a crypto Telegram bot](/guides/crypto-telegram-bot) | Get prices from 10 exchanges and receive price alerts and watchlist digests in Telegram |
| [Build a Hyperliquid scalping bot](/guides/hyperliquid-scalping-bot) | WebSocket order book and trade imbalances, recorded data replay, paper trading and live orders |
| [Build a Hyperliquid arbitrage bot](/guides/hyperliquid-arbitrage-bot) | Spot, perpetual and HIP-3 price differences, funding estimates, paper trading and paired orders |
| [Backtest Hyperliquid strategies](/guides/hyperliquid-backtesting-api) | Historical candles, funding and comparisons between trading rules |
| [Paper trade Hyperliquid perpetual futures](/guides/hyperliquid-paper-trading) | Leveraged long and short positions, funding, trailing stops and liquidations |
| [Build a crypto trading bot for 10 exchanges](https://docs.siebly.com/binance/guides/crypto-trading-bot-typescript.html) | Closed candles and orders across several exchanges |
| [Connect TradingView webhooks to crypto exchanges](/guides/tradingview-webhook) | Authenticated alerts converted to exchange orders |
| [Build an AI crypto trading bot](/guides/ai-crypto-trading-bot) | Language model tools with order limits |
| [Use crypto exchange data in an MCP server](/guides/mcp-server) | Read-only market data tools for AI agents |
| [Connect AI agents with a Hyperliquid MCP server](/guides/hyperliquid-mcp-server) | Set up Claude, Cursor or Codex, or build a custom Hyperliquid MCP server |

## Next steps {#next-steps}

- [Run your first request](/getting-started).
- [Use the Hyperliquid API](/guides/hyperliquid-api-nodejs) to read markets and accounts, check orders and send Testnet trades.
- [Send Hyperliquid REST API requests and run a local JSON API](/guides/hyperliquid-rest-api).
- [Build a live dashboard with the Hyperliquid JavaScript SDK](/guides/hyperliquid-javascript-sdk).
- [Build a Hyperliquid browser trading app with a connected wallet](/guides/hyperliquid-browser-trading).
- [Read market data, order books and candles](/guides/market-data).
- [Calculate Hyperliquid PnL by market, day and month](/guides/hyperliquid-pnl-api).
- [Simulate crypto orders on 10 exchanges with the crypto paper trading API](/guides/crypto-paper-trading-api).
- [Serve crypto candlesticks from 10 exchanges to TradingView charts with a UDF datafeed](/guides/tradingview-crypto-datafeed).
- [Read TradingView crypto symbols and alerts with an MCP server for 10 exchanges](/guides/tradingview-api).
- [Calculate crypto historical volatility, rolling volatility and drawdowns across 10 exchanges](/guides/crypto-volatility-api).
- [Compare crypto trading volume and build volume profiles across 10 exchanges](/guides/crypto-volume-api).
- [Read Hyperliquid token supply, market capitalisation and distribution with the Hyperliquid Token API](/guides/hyperliquid-token-api).
- [Read HyperCore markets, accounts and validators with the Hyperliquid HyperCore API](/guides/hyperliquid-hypercore-api).
- [Read balances and move tokens between HyperCore and HyperEVM with the Hyperliquid HyperEVM API](/guides/hyperliquid-hyperevm-api).
- [Calculate crypto technical indicators from 10 exchanges](/guides/crypto-technical-indicators-api).
- [Export crypto order history from 10 exchanges](/guides/crypto-order-history-api).
- [Track Hyperliquid wallets and calculate copy trading orders](/guides/hyperliquid-copy-trading-api).
- [Place stop-loss and take-profit orders across 10 exchanges](/guides/crypto-stop-loss-take-profit-api).
- [Get crypto futures positions across 10 exchanges](/guides/crypto-positions-api).
- [Export crypto trade history and calculate average execution prices across 10 exchanges](/guides/crypto-trade-history-api).
- [Prepare annual crypto tax records and calculate cost basis across 10 exchanges](/guides/crypto-tax-api).
- [Export and match crypto deposits and withdrawals across 10 exchanges](/guides/crypto-deposits-withdrawals-api).
- [Accept crypto payments with invoices and checkout pages across 10 exchanges](/guides/crypto-payment-api).
- [Send signed crypto webhooks from 10 exchanges](/guides/crypto-webhooks-api).
- [Check crypto blockchain networks and deposit addresses across 10 exchanges](/guides/crypto-networks-api).
- [Stream crypto account orders, fills and balances across 10 exchanges](/guides/crypto-account-updates-api).
- [Check crypto exchange API authentication and key permissions across 10 exchanges](/guides/crypto-exchange-api-authentication).
- [Connect TradingView alerts and Pine Script strategies to Hyperliquid](/guides/hyperliquid-tradingview-webhook).
- [Export and summarise crypto transaction history from 10 exchanges](/guides/crypto-transaction-history-api).
- [Manage Hyperliquid subaccounts, balances, positions, transfers and orders](/guides/hyperliquid-subaccounts-api).
- [List and compare subaccounts across 10 crypto exchanges](/guides/crypto-subaccounts-api).
- [Stream, summarise and export crypto liquidations across exchanges](/guides/crypto-liquidations-api).
- [Draw a crypto liquidation heatmap by time and price](/guides/crypto-liquidation-heatmap-api).
- [Calculate Hyperliquid margin and set cross or isolated leverage](/guides/hyperliquid-margin-api).
- [Read and change crypto leverage and margin across 10 exchanges](/guides/crypto-margin-api).
- [Place, cancel and track Hyperliquid TWAP orders](/guides/hyperliquid-twap-api).
- [Read Hyperliquid lending reserves, interest rates and wallet borrowing data](/guides/hyperliquid-lending-api).
- [Use the Hyperliquid perpetuals API for futures markets, funding and positions](/guides/hyperliquid-perpetuals-api).
- [Read and record Hyperliquid open interest across perpetual DEXs](/guides/hyperliquid-open-interest-api).
- [Compare crypto exchange APIs, authentication and live market data across 10 exchanges](/guides/crypto-exchange-api-comparison).
- [Screen crypto markets for gainers, losers, volume and spreads across 10 exchanges](/guides/crypto-market-screener-api).
- [Read current, historical and live Hyperliquid prices](/guides/hyperliquid-price-api).
- [Calculate live Hyperliquid RSI, MACD and other technical indicators](/guides/hyperliquid-technical-indicators-api).
- [Detect Hyperliquid candlestick patterns, support and resistance](/guides/hyperliquid-candlestick-patterns-api).
- [Record Hyperliquid trades and find the wallets behind them](/guides/hyperliquid-trades-api).
- [Calculate Hyperliquid cumulative volume delta and build footprint charts](/guides/hyperliquid-order-flow-api).
- [Map Hyperliquid liquidation prices and read liquidation history](/guides/hyperliquid-liquidations-api).
- [Calculate crypto returns and drawdowns across 10 exchanges](/guides/crypto-performance-api).
- [Calculate crypto correlations and Bitcoin beta across 10 exchanges](/guides/crypto-correlation-api).
- [Read a Hyperliquid wallet across Spot, perpetuals, staking and vaults](/guides/hyperliquid-wallet-api).
- [Read Hyperliquid portfolio history and export portfolio reports](/guides/hyperliquid-portfolio-api).
- [Read Hyperliquid unified account and portfolio margin balances](/guides/hyperliquid-unified-account-api).
- [Archive Hyperliquid historical candles and funding rates in SQLite](/guides/hyperliquid-historical-data-api).
- [Migrate Hyperliquid API code from another npm package](/guides/hyperliquid-sdk-migration).
- [Compare crypto arbitrage prices across 10 exchanges](/guides/crypto-arbitrage-api).
- [Build a custom crypto index from 10 exchanges](/guides/crypto-index-api).
- [Read, record and stream Hyperliquid order books for perpetual, Spot and HIP-3 markets](/guides/hyperliquid-order-book-api).
- [Use the Hyperliquid Spot API for tokens, balances and Spot orders](/guides/hyperliquid-spot-api).
- [Read and monitor Hyperliquid positions, margin and account history](/guides/hyperliquid-positions-api).
- [Place, monitor and cancel native Hyperliquid trailing stop orders](/guides/hyperliquid-trailing-stop-api).
- [Discover, stream and trade Hyperliquid HIP-3 markets](/guides/hyperliquid-hip3-api).
- [Read Hyperliquid HYPE staking balances, validators and rewards](/guides/hyperliquid-staking-api).
- [Track and make Hyperliquid deposits, withdrawals and transfers](/guides/hyperliquid-transfers-api).
- [Read and monitor Hyperliquid vaults, depositors and child vault positions](/guides/hyperliquid-vaults-api).
- [Read, estimate and stream Hyperliquid funding rates](/guides/hyperliquid-funding-rate-api).
- [Send signed Hyperliquid webhooks for trades, price alerts and account events](/guides/hyperliquid-webhooks).
- [Subscribe to WebSocket streams](/guides/websockets) or use the [WebSocket API](/guides/websocket-api).
- [Set up an API wallet, the Hyperliquid API key](/guides/api-key), and [authenticate](/guides/authentication).
- [Use Testnet](/guides/testing-environments).
- [Stay within rate limits](/guides/rate-limits).
- [Prepare for production](/guides/production) or [troubleshoot a problem](/guides/troubleshooting).
- [Discover, stream and trade Hyperliquid HIP-4 prediction markets](/guides/hyperliquid-prediction-markets-api).
- [Read the Hyperliquid SDK FAQ](/faq/).
- [Is there a Hyperliquid TypeScript SDK?](/faq/is-there-a-hyperliquid-typescript-sdk)
- [Browse the complete API reference](/reference).

## Hyperliquid API and SDK questions {#hyperliquid-api-faq}

### Can I use the Hyperliquid API without an account?

Yes. Public Hyperliquid market data requires no account, registration or API key. Call `getAllMids()` for current perpetual and Spot mid prices. Requests are subject to [Hyperliquid API rate limits](/guides/rate-limits): each IP address has a REST weight budget of 1200 per minute.

### Does Hyperliquid have an API key?

Hyperliquid uses API wallets instead of API key and secret pairs. Your main account approves an [API wallet](/guides/api-key), which signs orders and cancellations on its behalf. Reading positions and balances needs only the public address of the main account. Use a dedicated API wallet with minimum required permissions, keep its key on your server, and apply strict IP whitelists on servers and infrastructure wherever supported.

### Can I use the Hyperliquid SDK with JavaScript and TypeScript?

Yes. `@siebly/hyperliquid-api` includes ES module and CommonJS builds along with its own TypeScript definitions. Follow the [Hyperliquid JavaScript SDK guide](/guides/hyperliquid-javascript-sdk) to run a program without compiling, or use the [typed Hyperliquid TypeScript examples](/faq/is-there-a-hyperliquid-typescript-sdk).

### Does the Hyperliquid SDK support Spot and HIP-3 markets?

Yes. The same SDK covers native perpetuals, [Hyperliquid Spot](/guides/hyperliquid-spot-api) and [HIP-3 perpetual markets](/guides/hyperliquid-hip3-api). Call `nameToCoin()` to resolve a readable Spot pair such as HYPE/USDC to the coin identifier used by the API. See the [Hyperliquid perpetuals API guide](/guides/hyperliquid-perpetuals-api) for futures positions, funding and orders.

### How do I stream live Hyperliquid prices?

Create a `WebsocketClient`, register a listener for the `message` event, and subscribe to `{ type: 'allMids' }` or `{ type: 'l2Book', coin: 'BTC' }`. The client reconnects and restores subscriptions after an unexpected disconnect. Close it with `closeAll()` when the program stops. See [Hyperliquid WebSocket streams](/guides/websockets), or use the [WebSocket API](/guides/websocket-api) when you want a promise for a single request.

### Is there a Hyperliquid testnet for API development?

Yes. Pass `testnet: true` to REST and WebSocket clients. Approve a separate API wallet on Testnet and use a Testnet account funded with test USDC. The [Hyperliquid Testnet guide](/guides/testing-environments) shows how to check the connection and place a test order.

## Using the SDK

[Error handling](/guides/errors) covers failed requests and rejected orders. [Production usage](/guides/production) covers retries, recovery and shutdown. Start with [Troubleshooting](/guides/troubleshooting) for a specific failure.

For an overview of the [Hyperliquid JavaScript SDK](https://siebly.io/sdk/hyperliquid/javascript) ([Siebly.com](https://siebly.com/sdk/hyperliquid/)) and a longer walkthrough, see the [Hyperliquid JavaScript tutorial on Siebly.io](https://siebly.io/sdk/hyperliquid/javascript/tutorial).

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

Common questions: [Is there a Hyperliquid JavaScript SDK?](/faq/is-there-a-hyperliquid-javascript-sdk), [How do I use the Hyperliquid API in Node.js?](/faq/how-do-i-use-the-hyperliquid-api-in-nodejs) and [How do I get Hyperliquid Spot prices in Node.js?](/faq/how-do-i-get-hyperliquid-spot-prices-in-nodejs).

To check a Testnet connection, compare networks and run a complete test order, see the [Hyperliquid Testnet API guide](/guides/testing-environments#hyperliquid-testnet-toolkit).
