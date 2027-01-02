---
title: "OKX Spot API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Connect to the OKX Spot API from Node.js and TypeScript using okx-api. Download Spot market data and candles, stream prices, read trading account balances, and place, amend or cancel cash orders."
---

# OKX Spot API in TypeScript and Node.js {#okx-spot-api}

The OKX Spot API uses instrument IDs such as \`BTC-USDT\` and the instrument type \`SPOT\`. With [\`okx-api\`](https://www.npmjs.com/package/okx-api), \`RestClient\` reads market data and sends orders with \`tdMode: "cash"\`, while \`WebsocketClient\` receives live updates. The [complete program](#complete-program) combines these clients into a command-line tool and a local market dashboard.

## Install the OKX SDK and find Spot instruments {#install}

Use Node.js 24 or later.

\`\`\`sh
npm install okx-api
\`\`\`

Save the complete program as \`okx-spot-api.mts\` and run:

\`\`\`sh
node okx-spot-api.mts markets --quote USDT --limit 20
node okx-spot-api.mts markets --quote USDC --search BTC --format csv --out exports/okx-pairs.csv
\`\`\`

The listing calls \`getInstruments({ instType: "SPOT" })\` and keeps instruments whose \`state\` is \`live\`. For Spot tickers, OKX reports \`vol24h\` in the base currency and \`volCcy24h\` in the quote currency, which the program labels \`turnover24h\`. By default, pairs are sorted by this turnover. Other sorting options are \`--sort gainers\`, \`--sort losers\` and \`--sort spread\`. Use \`--quote ALL\` to disable the quote filter.

## Get OKX Spot prices and historical candles {#market-data}

\`\`\`sh
node okx-spot-api.mts snapshot --symbol BTC-USDT
node okx-spot-api.mts estimate --symbol BTC-USDT --side sell --quantity 0.01
node okx-spot-api.mts candles --symbol ETH-USDT --interval 1h --limit 500 --out exports/eth-candles.csv
node okx-spot-api.mts trades --symbol SOL-USDT --limit 20 --format json
\`\`\`

\`snapshot\` reads up to 50 levels from each side of the order book and calculates the spread, cumulative depth and imbalance between bid and ask values. \`estimate\` walks through those levels to calculate an average execution price for the quantity you specify. The actual price depends on the book when an order arrives.

Supported candle intervals are \`1m\`, \`5m\`, \`15m\`, \`30m\`, \`1h\`, \`4h\` and \`1d\`. Daily candles use \`1Dutc\`. The first request uses \`getCandles()\`; earlier pages use \`getHistoricCandles()\` with the \`after\` parameter set to the oldest timestamp received. Each request returns up to 100 candles. The program exports up to 3,000 candles from oldest to newest and marks unfinished candles with \`closed: false\`.

## Read OKX trading account balances and fills {#account}

Create a separate API key for each environment. Grant read permission, and add trade permission only when you need to submit orders. Set a strict IP whitelist and keep withdrawal permission disabled.

\`\`\`sh
OKX_API_KEY=your_api_key
OKX_API_SECRET=your_api_secret
OKX_API_PASSPHRASE=your_api_passphrase
\`\`\`

\`\`\`sh
node --env-file=.env okx-spot-api.mts account --symbol BTC-USDT --demo
node --env-file=.env okx-spot-api.mts history --symbol BTC-USDT --limit 50 --demo --out exports/fills.csv
\`\`\`

\`getBalance()\` reads the trading account. Funds held in the separate funding account are not included and must be transferred to the trading account before they can be used for Spot orders. The program shows \`availBal\` and \`frozenBal\`, values balances using direct Spot prices for the selected quote currency, and lists open orders for \`--symbol\`. Assets without a direct price are listed under \`unvaluedAssets\`.

\`history\` uses \`getFills()\` to retrieve up to 100 recent fills and marks maker executions where \`execType\` is \`M\`.

## Place, amend and cancel OKX Spot orders {#orders}

The following commands preview orders locally:

\`\`\`sh
node okx-spot-api.mts order --symbol BTC-USDT --side buy --type post-only --price 20000 --quantity 0.001 --demo
node okx-spot-api.mts order --symbol BTC-USDT --side buy --type market --quote-amount 20 --demo
node okx-spot-api.mts order --symbol BTC-USDT --side sell --type market --quantity 0.001 --demo
\`\`\`

| Option | OKX order type | Behaviour |
| --- | --- | --- |
| \`limit\` | \`limit\` | Rests in the order book until filled or cancelled |
| \`post-only\` | \`post_only\` | Adds liquidity only; OKX cancels it if it would execute immediately |
| \`ioc\` | \`ioc\` | Executes available quantity immediately and cancels the rest |
| \`market\` | \`market\` | Takes liquidity at the available prices |

The program reads \`tickSz\`, \`lotSz\` and \`minSz\` from the instrument. It rounds buy prices down, sell prices up and base quantities down. A market buy with \`--quote-amount\` sets \`tgtCcy\` to \`quote_ccy\` and rounds the amount down to two decimal places; other quantities use the base currency.

Add \`--demo --send\` together with demo credentials to submit an order to OKX Demo Trading:

\`\`\`sh
node --env-file=.env okx-spot-api.mts order --symbol BTC-USDT --side buy --type post-only --price 20000 --quantity 0.001 --client-order-id okxspot001 --demo --send
node --env-file=.env okx-spot-api.mts status --symbol BTC-USDT --client-order-id okxspot001 --demo
node --env-file=.env okx-spot-api.mts amend --symbol BTC-USDT --client-order-id okxspot001 --price 20100 --demo --send
node --env-file=.env okx-spot-api.mts cancel --symbol BTC-USDT --client-order-id okxspot001 --demo --send
\`\`\`

Each mutation checks the individual \`sCode\` returned by OKX, because an order can be rejected even when the enclosing request succeeds. The client order ID, sent as \`clOrdId\`, contains up to 32 letters and digits. Choose a new one for every order. If a submission times out, query its status using that ID before trying again. Amend and cancel commands also preview their changes until you add \`--send\`.

## Stream OKX Spot data over WebSocket {#stream}

\`\`\`sh
node okx-spot-api.mts stream --symbol BTC-USDT --interval 1m --seconds 60
node okx-spot-api.mts serve --symbol ETH-USDT --port 8788
\`\`\`

The stream subscribes to \`tickers\`, \`books5\`, \`trades\` and the candle channel for the selected interval. OKX sends candles on its business WebSocket connection, which the SDK selects automatically. Each \`books5\` message contains the current top five levels, so the program replaces the previous book with every update.

Visit \`http://127.0.0.1:8788\` for the dashboard. Your application can poll \`http://127.0.0.1:8788/api/snapshot\` for the latest ticker, order book, trades and candle. This local server exposes only public market data.

## Frequently asked questions {#faq}

### How is an OKX Spot symbol written in the API?

OKX separates the base and quote currencies with a hyphen, for example \`BTC-USDT\` or \`ETH-USDC\`. Futures and perpetual swaps have additional suffixes, as described in the [OKX Futures API guide](/guides/okx-futures-api).

### Do I need an API key for the OKX Spot market data API?

The market listing, snapshot, estimate, candles, trades and streaming commands use public endpoints. Account and order commands need an API key, secret and passphrase.

### How do I use OKX Demo Trading for Spot?

Add \`--demo\` to any command and supply keys created in OKX Demo Trading. The program applies \`demoTrading: true\` to REST and WebSocket clients. Omitting \`--demo\` selects the live exchange, and orders sent with \`--send\` then use real funds. See [OKX configuration](/guides/configuration) if your account uses a regional service.

## Complete OKX Spot API program {#complete-program}

<<< @/../examples/okx-spot-api.ts

## Related OKX Spot guides {#next-steps}

- [Use the OKX API in Node.js](/guides/okx-api-nodejs)
- [Stream OKX private account updates](/guides/private-streams)
- [Handle OKX API errors](/guides/errors)
- [OKX SDK overview](https://siebly.com/)
- [OKX documentation home](https://docs.siebly.com/okx/)
- [Siebly SDKs](https://siebly.io/)

## OKX Price API guide {#okx-price-api}

To read current and historical prices, convert assets and set price alerts, see the [OKX Price API guide](/guides/okx-price-api).
