---
title: "Bybit Spot API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Use the Bybit V5 Spot API in Node.js and TypeScript with bybit-api. Read Spot pairs, prices, order books and candles, stream live markets, check unified account balances and manage Spot orders."
---

# Bybit Spot API in TypeScript and Node.js {#bybit-spot-api}

Set \`category: "spot"\` on \`RestClientV5\` requests to use the Bybit V5 Spot API with [\`bybit-api\`](https://www.npmjs.com/package/bybit-api). Spot symbols such as \`BTCUSDT\` identify the base and quote assets. The [complete program](#complete-program) downloads market data, maintains a live order book over WebSocket and manages Spot orders without margin borrowing. Reading public market data requires no API key.

## Install the Bybit SDK and list Spot pairs {#install}

Use Node.js 24 or later.

\`\`\`sh
npm install bybit-api
\`\`\`

Save the complete program as \`bybit-spot-api.mts\`, then run:

\`\`\`sh
node bybit-spot-api.mts markets --quote USDT --limit 20
node bybit-spot-api.mts markets --quote USDC --sort spread --format csv --out exports/bybit-pairs.csv
\`\`\`

\`markets\` combines \`getInstrumentsInfo()\` and \`getTickers()\`, keeping only instruments with status \`Trading\`. The default sort is 24-hour turnover in the quote asset. You can also sort by \`gainers\`, \`losers\` or \`spread\`, and use \`--search ETH\` to filter symbols. Set \`--quote ALL\` to include every quote asset, keeping in mind that turnover totals across different quote assets are not directly comparable.

## Read Bybit Spot prices, order books and candles {#market-data}

\`\`\`sh
node bybit-spot-api.mts snapshot --symbol BTCUSDT
node bybit-spot-api.mts estimate --symbol BTCUSDT --side buy --quantity 0.01
node bybit-spot-api.mts candles --symbol ETHUSDT --interval 15m --limit 1500 --out exports/eth-candles.csv
node bybit-spot-api.mts trades --symbol SOLUSDT --limit 20 --format json
\`\`\`

| Command | Bybit SDK method | Result |
| --- | --- | --- |
| \`snapshot\` | \`getOrderbook()\`, \`getTickers()\`, \`getPublicTradingHistory()\` | 50 order book levels, bid and ask depth, spread and recent trades |
| \`estimate\` | \`getOrderbook()\` | Estimated average execution price for a base quantity, walking through the current book |
| \`candles\` | \`getKline()\` | Up to 3,000 candles in chronological order, downloaded in pages of up to 1,000 |
| \`trades\` | \`getPublicTradingHistory()\` | Up to 60 recent Spot trades, newest first |

Candle intervals are \`1m\`, \`5m\`, \`15m\`, \`30m\`, \`1h\`, \`4h\` and \`1d\`. Bybit returns candles newest first; the program reverses them and adds a \`closed\` field based on the current time. For an execution estimate, \`unfilledQuantity\` is the part of the requested quantity that exceeds the returned order book depth.

## Read Bybit unified account balances for Spot {#account}

Use an HMAC key from a unified trading account. Begin with read-only permissions and add Spot trading permission only if the application will place orders. Restrict the key with a strict IP whitelist and disable withdrawals.

\`\`\`sh
BYBIT_API_KEY=your_api_key
BYBIT_API_SECRET=your_api_secret
\`\`\`

\`\`\`sh
node --env-file=.env bybit-spot-api.mts account --symbol BTCUSDT --testnet
node --env-file=.env bybit-spot-api.mts history --symbol BTCUSDT --limit 50 --testnet --out exports/fills.csv
\`\`\`

\`account\` reads \`getWalletBalance()\` with \`accountType: "UNIFIED"\`. It subtracts each coin's \`locked\` amount from \`walletBalance\` to estimate the amount available for Spot. Other margin obligations can reduce the amount Bybit actually lets you spend. Values use direct prices in the quote asset of \`--symbol\`.

The same command lists up to 50 open orders for that symbol. \`history\` calls \`getExecutionList()\` and returns up to 100 recent fills.

## Place, amend and cancel Bybit Spot orders {#orders}

Order commands print a preview unless you add \`--send\`.

\`\`\`sh
node bybit-spot-api.mts order --symbol BTCUSDT --side buy --type post-only --price 20000 --quantity 0.001 --testnet
node bybit-spot-api.mts order --symbol BTCUSDT --side buy --type market --quote-amount 20 --testnet
node bybit-spot-api.mts order --symbol BTCUSDT --side sell --type market --quantity 0.001 --testnet
\`\`\`

- \`limit\` places a good-till-cancelled order.
- \`post-only\` cancels the order if it would immediately take liquidity.
- \`ioc\` fills immediately available quantity and cancels the remainder.
- \`market\` requires \`--quantity\` in the base asset or, for a buy, \`--quote-amount\`. The program sets \`marketUnit\` to \`baseCoin\` or \`quoteCoin\` to make the unit explicit.

Buy prices round down and sell prices round up to \`priceFilter.tickSize\`. Base quantities round down to \`lotSizeFilter.basePrecision\`. The program checks the resulting order value against \`minOrderAmt\`. Every order request includes \`isLeverage: 0\`.

\`\`\`sh
node --env-file=.env bybit-spot-api.mts order --symbol BTCUSDT --side buy --type post-only --price 20000 --quantity 0.001 --client-order-id bybitspot001 --testnet --send
node --env-file=.env bybit-spot-api.mts status --symbol BTCUSDT --client-order-id bybitspot001 --testnet
node --env-file=.env bybit-spot-api.mts amend --symbol BTCUSDT --client-order-id bybitspot001 --price 20100 --testnet --send
node --env-file=.env bybit-spot-api.mts cancel --symbol BTCUSDT --client-order-id bybitspot001 --testnet --send
\`\`\`

The client order ID is stored as Bybit's \`orderLinkId\`. If you omit it, the program generates one and prints it before sending. Use a new ID for each order. An acknowledgement from \`submitOrder()\` means Bybit accepted the request; check \`status\` or [private account streams](/guides/private-streams) to see whether it filled. After a connection failure, look up the same client order ID before submitting another order.

## Stream Bybit Spot markets to a local dashboard {#stream}

\`\`\`sh
node bybit-spot-api.mts stream --symbol BTCUSDT --interval 1m --seconds 60
node bybit-spot-api.mts serve --symbol ETHUSDT --port 8788
\`\`\`

Both commands subscribe to Spot tickers, public trades, candles and \`orderbook.50\`. A snapshot replaces the stored order book. Subsequent delta messages update individual price levels, and a size of zero removes a level. On reconnection, the program clears the stored book and waits for a new snapshot.

Open \`http://127.0.0.1:8788\` to view the dashboard or \`http://127.0.0.1:8788/api/snapshot\` to read its JSON data. The server listens only on localhost. Press Ctrl+C to stop it.

## Frequently asked questions {#faq}

### Does the Bybit Spot API require an API key?

No API key is needed for the market data commands in this program. Balances, account history and orders require an API key with the corresponding permissions.

### How do I switch between Bybit Spot and futures?

Change the request's \`category\`. Use \`spot\` for Spot and \`linear\` or \`inverse\` for futures. The [Bybit Futures API guide](/guides/bybit-futures-api) covers contract-specific fields such as funding and leverage.

### Can I test Bybit Spot orders without real funds?

Add \`--testnet\` and use credentials created on Bybit Testnet. Without this option, the program uses Mainnet, where submitted orders use real funds. See [Bybit testing environments](/guides/testing-environments) for the difference between Testnet and demo trading.

## Complete Bybit Spot API program {#complete-program}

<<< @/../examples/bybit-spot-api.ts

## Related Bybit Spot guides {#next-steps}

- [Use the Bybit API in Node.js](/guides/bybit-api-nodejs)
- [Bybit Spot margin trading](/guides/bybit-margin-api)
- [Handle Bybit API errors](/guides/errors)
- [Bybit SDK overview](https://siebly.com/)
- [Bybit documentation home](https://docs.siebly.com/bybit/)
- [Siebly SDKs](https://siebly.io/)
- [Place Bybit Spot market orders in USDT and manage orders by client ID](/guides/orders#bybit-order-manager)

## Bybit Price API guide {#bybit-price-api}

To read current and historical prices, convert assets and set price alerts, see the [Bybit Price API guide](/guides/bybit-price-api).
