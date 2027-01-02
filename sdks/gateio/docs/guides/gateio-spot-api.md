---
title: "Gate.io Spot API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Use the Gate.io Spot API in Node.js and TypeScript with gateio-api. Read Spot pairs, prices, order books and candles, stream live markets, check balances and manage Spot orders on production or TestNet."
---

# Gate.io Spot API in TypeScript and Node.js

Use `RestClient` from [`gateio-api`](https://www.npmjs.com/package/gateio-api) to read Gate.io Spot markets and manage orders. Gate.io separates the base and quote currencies with an underscore, as in `BTC_USDT`. The [complete program](#complete-program) accepts `BTC_USDT` or `BTC/USDT`, and converts compact symbols with common quote currencies, such as `BTCUSDT`. It downloads market data, runs a live market dashboard and places Spot orders on production or Gate.io TestNet. Reading public market data requires no API key.

## Install the Gate.io SDK and list Spot pairs {#install}

Use Node.js 24 or later.

```sh
npm install gateio-api
```

Save the complete program as `gateio-spot-api.mts`, then run:

```sh
node gateio-spot-api.mts markets --quote USDT --limit 20
node gateio-spot-api.mts markets --quote USDC --sort spread --format csv --out exports/gateio-pairs.csv
```

`markets` combines `getSpotCurrencyPairs()` and `getSpotTicker()`, keeping pairs whose `trade_status` is `tradable`. The default quote currency is USDT. Sort by `turnover` (the default), `gainers`, `losers` or `spread`, and filter symbols with `--search ETH`. Use `--quote ALL` for every quote currency, but compare turnover only between pairs with the same quote currency.

## Read Gate.io Spot prices, order books and candles {#market-data}

```sh
node gateio-spot-api.mts snapshot --symbol BTC_USDT
node gateio-spot-api.mts estimate --symbol BTC_USDT --side buy --quantity 0.01
node gateio-spot-api.mts candles --symbol ETH_USDT --interval 15m --limit 1500 --format csv --out exports/eth-candles.csv
node gateio-spot-api.mts trades --symbol SOL_USDT --limit 20
```

| Command | Gate.io SDK method | Result |
| --- | --- | --- |
| `snapshot` | `getSpotCurrencyPair()`, `getSpotTicker()`, `getSpotOrderBook()`, `getSpotTrades()` | Trading rules, ticker, up to 50 order book levels per side, spread and recent trades |
| `estimate` | `getSpotOrderBook()` | Estimated average execution price after walking through the current order book |
| `candles` | `getSpotCandles()` | Up to 5,000 candles in chronological order, downloaded in pages of up to 1,000 |
| `trades` | `getSpotTrades()` | Up to 100 recent public Spot trades, newest first |

Candle intervals are `1m`, `5m`, `15m`, `30m`, `1h`, `4h` and `1d`. Gate.io returns each REST candle as time, quote volume, close, high, low, open, base volume and a closed flag. The program writes these fields in standard OHLCV order. The first request uses `limit`; subsequent requests use `from` and `to`, because Gate.io does not allow combining `limit` with a time range.

In an execution estimate, `unfilledQuantity` is the quantity that exceeds the returned order book depth.

## Read Gate.io account balances for Spot {#account}

Create a Gate.io API key with read permission for Spot. Add Spot write permission only if the application places or cancels orders. Use a strict IP whitelist and the minimum permissions required, and leave withdrawals disabled.

Store the credentials in a private `.env` file:

```dotenv
GATEIO_API_KEY=your_api_key
GATEIO_API_SECRET=your_api_secret
```

```sh
node --env-file=.env gateio-spot-api.mts account --symbol BTC_USDT
node --env-file=.env gateio-spot-api.mts history --symbol BTC_USDT --limit 50 --format json --out exports/fills.json
```

`account` lists non-zero Spot balances. `available` contains funds that can be used for new orders and `held` contains funds reserved for existing orders. The command also lists open Spot orders for the selected pair. `history` reads up to 500 private fills for that pair through `getSpotTradingHistory()`.

## Place and cancel Gate.io Spot orders {#orders}

Order commands print a local preview unless you add `--send`.

```sh
node gateio-spot-api.mts order --symbol BTC_USDT --side buy --type post-only --price 20000 --quantity 0.001
node gateio-spot-api.mts order --symbol BTC_USDT --side buy --type market --quote-amount 20
node gateio-spot-api.mts order --symbol BTC_USDT --side sell --type market --quantity 0.001
```

- `limit` remains open until filled or cancelled.
- `post-only` sets `time_in_force` to `poc`, so the order cannot immediately take liquidity.
- `ioc` fills immediately available quantity and cancels the remainder. `fok` fills the entire order immediately or cancels it.
- `market` requires `--quote-amount` for a buy or `--quantity` in the base asset for a sell. Gate.io uses `amount` for both values.

Buy prices round down and sell prices round up to the pair's price precision. Base quantities round down to its amount precision, and market buy values round down to two decimal places. The program checks the minimum and maximum quantity and order value before sending an order. All orders use `account: "spot"` with borrowing disabled.

```sh
node --env-file=.env gateio-spot-api.mts order --symbol BTC_USDT --side buy --type post-only --price 20000 --quantity 0.001 --client-order-id gateiospot001 --send
node --env-file=.env gateio-spot-api.mts status --symbol BTC_USDT --client-order-id gateiospot001
node --env-file=.env gateio-spot-api.mts cancel --symbol BTC_USDT --client-order-id gateiospot001 --send
```

The program adds Gate.io's required `t-` prefix to the client order ID and sends the result in `text`. Use 1 to 28 letters or digits and a new ID for each order, or let the program generate one.

An acknowledgement from `submitSpotOrder()` means Gate.io accepted the request; check `status` or [private account streams](/guides/private-streams) to see whether the order filled. After a connection failure, look up the same client order ID on the same pair before submitting another order. Gate.io supports lookups by custom `text` while an order is pending and for one hour after it finishes. Save the exchange `orderId` for later queries. Cancellation is a preview until you add `--send`.

## Stream Gate.io Spot markets to a local dashboard {#stream}

```sh
node gateio-spot-api.mts stream --symbol BTC_USDT --interval 1m --seconds 60
node gateio-spot-api.mts serve --symbol ETH_USDT --port 8788
```

Both commands load initial data through REST and then subscribe to `spot.tickers`, `spot.order_book`, `spot.trades` and `spot.candlesticks` on `spotV4`. Each depth message contains a new snapshot of the best five levels per side. In the candle stream, `v` is the quote volume and `a` is the base volume; the program maps them to `turnover` and `volume`. To maintain a deeper incremental book, see [Gate.io WebSockets](/guides/websockets).

Open `http://127.0.0.1:8788` to view the dashboard or `http://127.0.0.1:8788/api/snapshot` to read its JSON data. The server listens only on localhost. Press Ctrl+C to stop it.

## Frequently asked questions {#faq}

### Does the Gate.io Spot API require an API key?

No API key is needed for the market data commands in this program. Balances, account history and orders require a Gate.io API key and secret.

### How do I switch between Gate.io Spot and futures?

Gate.io Futures uses separate methods and a settlement currency, such as `usdt` or `btc`, even when the contract name is also `BTC_USDT`. See the [Gate.io Futures API guide](/guides/gateio-futures-api).

### Can I test Gate.io Spot orders without real funds?

Add `--testnet` to any command to use Gate.io TestNet for REST and WebSocket connections. For TestNet account and order commands, set `GATEIO_TESTNET_API_KEY` and `GATEIO_TESTNET_API_SECRET` to credentials created on TestNet. See [Gate.io testing environments](/guides/testing-environments).

```sh
node --env-file=.env gateio-spot-api.mts order --testnet --symbol BTC_USDT --side buy --type limit --price 20000 --quantity 0.001 --send
```

## Complete Gate.io Spot API program {#complete-program}

<<< @/../examples/gateio-spot-api.ts

## Related Gate.io Spot guides {#next-steps}

- [Use the Gate.io API in Node.js](/guides/gateio-api-nodejs)
- [Download Gate.io historical market data](/guides/market-data)
- [Subscribe to Gate.io public WebSocket streams](/guides/websockets)
- [Handle Gate.io API errors](/guides/errors)
- [Gate.io SDK overview](https://siebly.com/sdk/gateio/)
- [Gate.io documentation home](https://docs.siebly.com/gateio/)
- [Siebly SDKs](https://siebly.io/)

## Gate.io Price API guide {#gateio-price-api}

To read current and historical prices, convert assets and set price alerts, see the [Gate.io Price API guide](/guides/gateio-price-api).
