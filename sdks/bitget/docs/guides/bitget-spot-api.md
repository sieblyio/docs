---
title: "Bitget Spot API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Use the Bitget Spot API in Node.js and TypeScript with bitget-api. Read Spot pairs, prices, order books and candles, stream live markets, check unified account balances and manage Spot orders."
---

# Bitget Spot API in TypeScript and Node.js

Use `RestClientV3` from [`bitget-api`](https://www.npmjs.com/package/bitget-api) with `category: "SPOT"` to access Bitget Spot markets on a Unified Trading Account (UTA). Spot pairs are written without a separator, such as `BTCUSDT`. The same symbol can also identify a futures contract, so every order in the [complete program](#complete-program) explicitly selects the Spot category. The program reads and exports market data, streams live prices and order books, and manages orders without borrowing funds. Public market data does not require an API key.

## Install the Bitget SDK and list Spot pairs {#install}

Use Node.js 24 or later.

```sh
npm install bitget-api
```

Save the complete program as `bitget-spot-api.mts`, then run:

```sh
node bitget-spot-api.mts markets --quote USDT --limit 20
node bitget-spot-api.mts markets --quote USDC --sort spread --format csv --out exports/bitget-pairs.csv
```

`markets` combines `getInstruments()` and `getTickers()`, keeping only pairs whose status is `online`. The default quote currency is USDT. Sort by `turnover` (the default), `gainers`, `losers` or `spread`, and filter symbols with `--search ETH`. Use `--quote ALL` for every quote currency, but compare turnover only between pairs with the same quote currency. Bitget returns the 24-hour price change as a fraction; the program multiplies it by 100 to produce `changePercent24h`.

## Read Bitget Spot prices, order books and candles {#market-data}

```sh
node bitget-spot-api.mts snapshot --symbol BTCUSDT
node bitget-spot-api.mts estimate --symbol BTCUSDT --side buy --quantity 0.01
node bitget-spot-api.mts candles --symbol ETHUSDT --interval 15m --limit 500 --format csv --out exports/eth-candles.csv
node bitget-spot-api.mts trades --symbol SOLUSDT --limit 20
```

| Command | Bitget SDK method | Result |
| --- | --- | --- |
| `snapshot` | `getInstruments()`, `getTickers()`, `getOrderBook()`, `getFills()` | Trading rules, ticker, up to 50 order book levels per side, spread and recent trades |
| `estimate` | `getOrderBook()` | Estimated average execution price after walking through the current order book |
| `candles` | `getCandles()`, `getHistoryCandles()` | Up to 2,000 candles in chronological order, downloaded in pages of up to 100 |
| `trades` | `getFills()` | Up to 100 recent public Spot trades, newest first |

Candle intervals are `1m`, `5m`, `15m`, `30m`, `1h`, `4h` and `1d`. Bitget uses uppercase letters for hour and day intervals, such as `1H` and `1D`; the program converts the command-line value. Candles are ordered from oldest to newest, and `closed` is false for the candle that is still open. In an execution estimate, `unfilledQuantity` is the quantity that exceeds the returned order book depth.

## Read Bitget account balances for Spot {#account}

Create a Bitget API key for a Unified Trading Account. Grant read permission, and add Spot trading permission only if the application places or cancels orders. Use a strict IP whitelist and the minimum permissions required, and leave withdrawals disabled.

Store the credentials in a private `.env` file:

```dotenv
BITGET_API_KEY=your_api_key
BITGET_API_SECRET=your_api_secret
BITGET_API_PASSPHRASE=your_api_passphrase
```

```sh
node --env-file=.env bitget-spot-api.mts account --symbol BTCUSDT
node --env-file=.env bitget-spot-api.mts history --symbol BTCUSDT --limit 50 --format json --out exports/fills.json
```

`account` shows available and locked balances from the unified account, followed by open Spot orders for the selected pair. Other products on the same unified account can share these balances. Open orders are read in up to five pages of 100. `history` calls `getTradeFills()` for up to five pages of 100 Spot fills and returns those belonging to the selected pair. If you recently traded many Spot pairs, an older fill may fall outside those pages.

## Place and cancel Bitget Spot orders {#orders}

Order commands print a preview unless you add `--send`.

```sh
node bitget-spot-api.mts order --symbol BTCUSDT --side buy --type post-only --price 20000 --quantity 0.001
node bitget-spot-api.mts order --symbol BTCUSDT --side buy --type market --quote-amount 20
node bitget-spot-api.mts order --symbol BTCUSDT --side sell --type market --quantity 0.001
```

- `limit` remains open until filled or cancelled.
- `post-only` sends `timeInForce: "post_only"`, so the order cannot immediately take liquidity.
- `ioc` fills immediately available quantity and cancels the remainder. `fok` fills the entire order immediately or cancels it.
- `market` requires `--quantity` in the base asset or, for a buy, `--quote-amount`. Bitget uses the same `qty` field for both: the amount to spend in the quote asset for a market buy, and the base quantity otherwise.

Buy prices round down and sell prices round up to the pair's price increment. Quantities round down. The program checks the pair's minimum and maximum order sizes and sets `autoBorrow: "no"`.

```sh
node --env-file=.env bitget-spot-api.mts order --demo --symbol BTCUSDT --side buy --type post-only --price 20000 --quantity 0.001 --client-order-id bitgetspot001 --send
node --env-file=.env bitget-spot-api.mts status --demo --symbol BTCUSDT --client-order-id bitgetspot001
node --env-file=.env bitget-spot-api.mts cancel --demo --symbol BTCUSDT --client-order-id bitgetspot001 --send
```

The `--demo` option uses separate credentials named `BITGET_DEMO_API_KEY`, `BITGET_DEMO_API_SECRET` and `BITGET_DEMO_API_PASSPHRASE`. See [Bitget demo trading](/guides/testing-environments). Without `--demo`, commands with `--send` use real funds on production. Cancellation is also a preview until you add `--send`.

An acknowledgement means Bitget accepted the request; check `status` or [private account streams](/guides/private-streams) to see whether the order filled. After a connection failure, look up the same client order ID before submitting another order. Use 1 to 32 letters or digits and a new ID for each order, or let the program generate one.

## Stream Bitget Spot markets to a local dashboard {#stream}

```sh
node bitget-spot-api.mts stream --symbol BTCUSDT --interval 1m --seconds 60
node bitget-spot-api.mts serve --symbol ETHUSDT --port 8788
```

Both commands load initial data through REST and then subscribe to the V3 `ticker`, `books5`, `publicTrade` and `kline` channels. Each `books5` message contains the complete best five levels on each side, so the program replaces its stored book with every message. To maintain a deeper incremental book, see [Bitget WebSockets](/guides/websockets).

Open `http://127.0.0.1:8788` to view the dashboard or `http://127.0.0.1:8788/api/snapshot` to read its JSON data. The server listens only on localhost. Press Ctrl+C to stop it.

## Frequently asked questions {#faq}

### Does the Bitget Spot API require an API key?

No API key is needed for the market data commands in this program. Balances, account history and orders require a Bitget API key with the corresponding permissions.

### Does this guide work with a Bitget Classic account?

It uses Unified Trading Account V3. If your account is still a Classic account, use `RestClientV2` and the Classic examples in [Bitget orders](/guides/orders).

### How do I switch between Bitget Spot and futures?

The [Bitget Futures API guide](/guides/bitget-futures-api) covers futures categories such as `USDT-FUTURES`, including leverage and funding.

## Complete Bitget Spot API program {#complete-program}

<<< @/../examples/bitget-spot-api.ts

## Related Bitget Spot guides {#next-steps}

- [Use the Bitget API in Node.js](/guides/bitget-api-nodejs)
- [Subscribe to Bitget public WebSocket streams](/guides/websockets)
- [Handle Bitget API errors](/guides/errors)
- [Bitget SDK overview](https://siebly.io/sdk/bitget/javascript)
- [Bitget documentation home](https://docs.siebly.com/bitget/)
- [Siebly SDKs](https://siebly.com/)

## Bitget Price API guide {#bitget-price-api}

To read current and historical prices, convert assets and set price alerts, see the [Bitget Price API guide](/guides/bitget-price-api).
