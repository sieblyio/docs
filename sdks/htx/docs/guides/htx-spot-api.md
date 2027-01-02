---
title: "HTX Spot API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Use the HTX Spot API in Node.js and TypeScript with @siebly/htx-api. Read Spot pairs, prices, order books and candles, stream live markets, find your Spot account ID, check balances and manage Spot orders."
---

# HTX Spot API in TypeScript and Node.js

Use `SpotClient` from [`@siebly/htx-api`](https://www.npmjs.com/package/@siebly/htx-api) to read HTX Spot markets and manage orders. HTX writes Spot symbols in lowercase without a separator, as in `btcusdt`. The [complete program](#complete-program) converts inputs such as `BTC/USDT` and `BTC_USDT` to this format. It downloads market data, runs a live market dashboard, finds the Spot account ID required for orders and manages those orders. Reading public market data requires no API key.

## Install the HTX SDK and list Spot pairs {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/htx-api
```

Save the complete program as `htx-spot-api.mts`, then run:

```sh
node htx-spot-api.mts markets --quote USDT --limit 20
node htx-spot-api.mts markets --quote USDC --sort spread --format csv --out exports/htx-pairs.csv
```

`markets` combines `getTradingSymbols()`, `getMarketSymbolsSettings()` and `getTickers()`, keeping online pairs with trading enabled. HTX abbreviates symbol metadata fields: `sc` is the symbol, `bc` and `qc` are the base and quote currencies, and `tpp` and `tap` are the price and amount precisions. The program converts these fields into named properties.

The default quote currency is USDT. Sort by `turnover` (the default), `gainers`, `losers` or `spread`, and filter symbols with `--search ETH`. Use `--quote ALL` for every quote currency, but compare turnover only between pairs with the same quote currency.

## Read HTX Spot prices, order books and candles {#market-data}

```sh
node htx-spot-api.mts snapshot --symbol btcusdt
node htx-spot-api.mts estimate --symbol btcusdt --side buy --quantity 0.01
node htx-spot-api.mts candles --symbol ethusdt --interval 15m --limit 500 --format csv --out exports/eth-candles.csv
node htx-spot-api.mts trades --symbol solusdt --limit 20
```

| Command | HTX SDK method | Result |
| --- | --- | --- |
| `snapshot` | `getTradingSymbols()`, `getMarketSymbolsSettings()`, `getTickers()`, `getMarketDepth()`, `getHistoryTrades()` | Trading rules, ticker, up to 20 order book levels per side, spread and recent trades |
| `estimate` | `getMarketDepth()` | Estimated average execution price after walking through the current order book |
| `candles` | `getKlines()` | Up to 2,000 of the most recent candles in chronological order |
| `trades` | `getHistoryTrades()` | Up to 100 recent public Spot trades, newest first |

Candle intervals are `1m`, `5m`, `15m`, `30m`, `1h`, `4h` and `1d`, which the program converts to HTX periods such as `1min` and `60min`. HTX returns candles newest first. Its `amount` field is the base-asset volume and `vol` is the quote-currency turnover. Public trade responses group individual trades, which the program flattens into one list and identifies by `trade-id`.

The order book uses `step0`, which returns prices without aggregation. In an execution estimate, `unfilledQuantity` is the quantity that exceeds the returned order book depth.

## Read HTX account balances for Spot {#account}

Create an HTX API key with read permission. Add trade permission only if the application places or cancels orders. Use a strict IP whitelist and the minimum permissions required, and leave withdrawals disabled.

Store the credentials in a private `.env` file:

```dotenv
HTX_API_KEY=your_api_key
HTX_API_SECRET=your_api_secret
```

```sh
node --env-file=.env htx-spot-api.mts account --symbol btcusdt
node --env-file=.env htx-spot-api.mts history --symbol btcusdt --limit 50 --format json --out exports/fills.json
```

`account` calls `getAccounts()` and selects the working account whose type is `spot`. It then reads that account's balances. `available` contains funds that can be used for new orders, `held` contains frozen funds and `locked` contains locked funds. The command also lists open orders for the selected pair.

`history` reads up to 1,000 fills for the selected pair through `getMatchResults()`, using the last returned ID to request the next page. It uses HTX's default recent time window. For fills outside that window, pass a time range to `getMatchResults()` as described in the SDK reference.

## Place and cancel HTX Spot orders {#orders}

Order commands print a local preview unless you add `--send`.

```sh
node htx-spot-api.mts order --symbol btcusdt --side buy --type post-only --price 20000 --quantity 0.001
node htx-spot-api.mts order --symbol btcusdt --side buy --type market --quote-amount 20
node htx-spot-api.mts order --symbol btcusdt --side sell --type market --quantity 0.001
```

HTX combines the side and order type in a single `type` field.

| `--type` | HTX buy type | HTX sell type |
| --- | --- | --- |
| `limit` | `buy-limit` | `sell-limit` |
| `post-only` | `buy-limit-maker` | `sell-limit-maker` |
| `ioc` | `buy-ioc` | `sell-ioc` |
| `fok` | `buy-limit-fok` | `sell-limit-fok` |
| `market` | `buy-market` | `sell-market` |

A market buy requires `--quote-amount` because HTX interprets its `amount` as quote-currency value. A market sell requires `--quantity` in the base asset. Buy prices round down and sell prices round up to the pair's price precision. Base quantities round down to its amount precision. The program checks the minimum and maximum quantity and order value before sending an order.

```sh
node --env-file=.env htx-spot-api.mts order --symbol btcusdt --side buy --type post-only --price 20000 --quantity 0.001 --client-order-id htxspot001 --send
node --env-file=.env htx-spot-api.mts status --symbol btcusdt --client-order-id htxspot001
node --env-file=.env htx-spot-api.mts cancel --symbol btcusdt --client-order-id htxspot001 --send
```

Commands with `--send` use real funds on production. When sending an order, the program retrieves the Spot account ID and sets the order source to `spot-api`. Cancellation is a preview until you add `--send`.

`submitOrder()` returns the exchange order ID when HTX accepts the request; check `status` or [private account streams](/guides/private-streams) to see whether the order filled. After a connection failure, look up the same client order ID before submitting another order. HTX supports client order ID lookups for a limited period: up to eight hours for open orders and two hours after completion. Save the exchange `orderId` for longer-term records. Use 1 to 32 letters or digits and a new ID for each order, or let the program generate one.

## Stream HTX Spot markets to a local dashboard {#stream}

```sh
node htx-spot-api.mts stream --symbol btcusdt --interval 1m --seconds 60
node htx-spot-api.mts serve --symbol ethusdt --port 8788
```

Both commands load initial data through REST and then subscribe on `spotPublic` to the pair's `detail`, `depth.step0`, `trade.detail` and candle topics. The SDK decompresses HTX messages and handles heartbeats. Each depth message contains a full snapshot, of which the program keeps the best 20 levels per side. To combine Spot and perpetual swap streams, see [HTX WebSockets](/guides/websockets).

Open `http://127.0.0.1:8788` to view the dashboard or `http://127.0.0.1:8788/api/snapshot` to read its JSON data. The server listens only on localhost. Press Ctrl+C to stop it.

## Frequently asked questions {#faq}

### Does the HTX Spot API require an API key?

No API key is needed for the market data commands in this program. Balances, account history and orders require an HTX API key and secret.

### How do I switch between HTX Spot and futures?

HTX perpetual swaps use different symbols, such as `BTC-USDT` for USDT-margined contracts and `BTC-USD` for coin-margined contracts. Use `FuturesClient` as described in the [HTX Futures API guide](/guides/htx-futures-api).

### Can I test HTX Spot orders without real funds?

Run an order command without `--send` to print the request without submitting it. The released SDK connects to HTX production services and does not include a TestNet switch. See [HTX testing environments](/guides/testing-environments).

## Complete HTX Spot API program {#complete-program}

<<< @/../examples/htx-spot-api.ts

## Related HTX Spot guides {#next-steps}

- [Use the HTX API in Node.js](/guides/htx-api-nodejs)
- [Read all HTX account balances and value holdings](/guides/htx-account-balance-api)
- [Subscribe to HTX public WebSocket streams](/guides/websockets)
- [Handle HTX API errors](/guides/errors)
- [HTX SDK overview](https://siebly.com/sdk/htx/)
- [HTX documentation home](https://docs.siebly.com/htx/)
- [Siebly SDKs](https://siebly.io/)

For an automated Spot example, see [Build an HTX trading bot](/guides/htx-trading-bot).

## HTX Price API guide {#htx-price-api}

To read current and historical prices, convert assets and set price alerts, see the [HTX Price API guide](/guides/htx-price-api).
