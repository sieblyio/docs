---
title: "KuCoin Spot API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Use the KuCoin Spot API in Node.js and TypeScript with kucoin-api. Read Spot pairs, prices, order books and candles, stream live markets, check trading balances and manage Spot orders."
---

# KuCoin Spot API in TypeScript and Node.js

Use `SpotClient` from [`kucoin-api`](https://www.npmjs.com/package/kucoin-api) to read KuCoin Spot markets and manage orders. KuCoin separates the base and quote currencies with a hyphen, as in `BTC-USDT`. The [complete program](#complete-program) accepts `BTC-USDT` or `BTC/USDT`. It downloads market data, runs a live market dashboard and places Spot orders through KuCoin's HF order endpoints. Reading public market data requires no API key.

## Install the KuCoin SDK and list Spot pairs {#install}

Use Node.js 24 or later.

```sh
npm install kucoin-api
```

Save the complete program as `kucoin-spot-api.mts`, then run:

```sh
node kucoin-spot-api.mts markets --quote USDT --limit 20
node kucoin-spot-api.mts markets --quote USDC --sort spread --format csv --out exports/kucoin-pairs.csv
```

`markets` combines `getSymbols()` and `getTickers()`, keeping pairs for which `enableTrading` is true. The default quote currency is USDT. Sort by `turnover` (the default), `gainers`, `losers` or `spread`, and filter symbols with `--search ETH`. Use `--quote ALL` for every quote currency, but compare turnover only between pairs with the same quote currency.

## Read KuCoin Spot prices, order books and candles {#market-data}

```sh
node kucoin-spot-api.mts snapshot --symbol BTC-USDT
node kucoin-spot-api.mts estimate --symbol BTC-USDT --side buy --quantity 0.01
node kucoin-spot-api.mts candles --symbol ETH-USDT --interval 15m --limit 500 --format csv --out exports/eth-candles.csv
node kucoin-spot-api.mts trades --symbol SOL-USDT --limit 20
```

| Command | KuCoin SDK method | Result |
| --- | --- | --- |
| `snapshot` | `getSymbol()`, `getTickers()`, `getOrderBookLevel100()`, `getTradeHistories()` | Trading rules, ticker, up to 100 order book levels per side, spread and recent trades |
| `estimate` | `getOrderBookLevel100()` | Estimated average execution price after walking through the current order book |
| `candles` | `getKlines()` | Up to 3,000 candles in chronological order, downloaded in pages of up to 1,500 |
| `trades` | `getTradeHistories()` | Up to 100 recent public Spot trades, newest first |

Candle intervals are `1m`, `5m`, `15m`, `30m`, `1h`, `4h` and `1d`, which the program converts to KuCoin values such as `1min` and `1hour`. KuCoin returns each candle as time, open, close, high, low, volume and turnover, usually newest first. The program rearranges these fields and sorts the candles from oldest to newest. KuCoin uses seconds for candle timestamps and nanoseconds for public trade timestamps; both become ISO 8601 timestamps in the output. Intervals with no trades may have no candle.

In an execution estimate, `unfilledQuantity` is the quantity that exceeds the returned order book depth.

## Read KuCoin account balances for Spot {#account}

Create a KuCoin API key with General permission. Add Spot trading permission only if the application places or cancels orders. Use a strict IP whitelist and the minimum permissions required, and leave withdrawals and transfers disabled.

Store the credentials in a private `.env` file:

```dotenv
KUCOIN_API_KEY=your_api_key
KUCOIN_API_SECRET=your_api_secret
KUCOIN_API_PASSPHRASE=your_api_passphrase
```

```sh
node --env-file=.env kucoin-spot-api.mts account --symbol BTC-USDT
node --env-file=.env kucoin-spot-api.mts history --symbol BTC-USDT --limit 50 --format json --out exports/fills.json
```

`account` lists non-zero balances separately for the `main` (funding) and `trade` accounts. Spot orders use the `available` balance in the `trade` account; `held` contains funds reserved for existing orders. The command also lists active HF orders for the selected pair. `history` pages through `getHFFilledOrders()` using the returned `lastId`.

The program connects to KuCoin's global service by default. If your account belongs to KuCoin EU or KuCoin Australia, set `KUCOIN_API_REGION` to `EU` or `AU` for both REST and WebSocket connections.

## Place, validate and cancel KuCoin Spot orders {#orders}

Order commands print a local preview unless you add `--send`.

```sh
node kucoin-spot-api.mts order --symbol BTC-USDT --side buy --type post-only --price 20000 --quantity 0.001
node kucoin-spot-api.mts order --symbol BTC-USDT --side buy --type market --quote-amount 20
node kucoin-spot-api.mts order --symbol BTC-USDT --side sell --type market --quantity 0.001
```

- `limit` remains open until filled or cancelled.
- `post-only` sets `postOnly: true`, so the order cannot immediately take liquidity.
- `ioc` fills immediately available quantity and cancels the remainder. `fok` fills the entire order immediately or cancels it.
- `market` requires `--quantity` in the base asset or, for a buy, `--quote-amount`. The program sends these as `size` and `funds` respectively.

Buy prices round down and sell prices round up to the pair's `priceIncrement`. Base quantities round down to `baseIncrement`. The program checks the minimum and maximum quantity and order value before sending an order.

```sh
node --env-file=.env kucoin-spot-api.mts order --symbol BTC-USDT --side buy --type post-only --price 20000 --quantity 0.001 --validate
node --env-file=.env kucoin-spot-api.mts order --symbol BTC-USDT --side buy --type post-only --price 20000 --quantity 0.001 --client-order-id kucoinspot001 --send
node --env-file=.env kucoin-spot-api.mts status --symbol BTC-USDT --client-order-id kucoinspot001
node --env-file=.env kucoin-spot-api.mts cancel --symbol BTC-USDT --client-order-id kucoinspot001 --send
```

`--validate` calls `submitHFOrderTest()`, which checks a signed order without placing it. Commands with `--send` use real funds on production. Cancellation is a preview until you add `--send`.

An acknowledgement from `submitHFOrder()` means KuCoin accepted the request; check `status` or [private account streams](/guides/private-streams) to see whether the order filled. After a connection failure, look up the same client order ID on the same pair before submitting another order. Use 1 to 32 letters or digits and a new ID for each order, or let the program generate one.

## Stream KuCoin Spot markets to a local dashboard {#stream}

```sh
node kucoin-spot-api.mts stream --symbol BTC-USDT --interval 1m --seconds 60
node kucoin-spot-api.mts serve --symbol ETH-USDT --port 8788
```

Both commands load initial data through REST and then subscribe to `/market/ticker`, `/spotMarket/level2Depth5`, `/market/match` and `/market/candles`. Each depth message contains a new snapshot of the best five levels per side. To maintain a deeper incremental book, see [KuCoin WebSockets](/guides/websockets).

Open `http://127.0.0.1:8788` to view the dashboard or `http://127.0.0.1:8788/api/snapshot` to read its JSON data. The server listens only on localhost. Press Ctrl+C to stop it.

## Frequently asked questions {#faq}

### Does the KuCoin Spot API require an API key?

No API key is needed for the market data commands in this program. Balances, account history and orders require a KuCoin API key, secret and passphrase.

### How do I switch between KuCoin Spot and futures?

KuCoin Futures is a separate API with different symbols, such as `XBTUSDTM` for the Bitcoin perpetual contract. Use `FuturesClient` as described in the [KuCoin Futures API guide](/guides/kucoin-futures-api).

### Can I test KuCoin Spot orders without real funds?

Run an order command without `--send` for a local preview, or use `--validate` to have KuCoin check the request without placing an order. See [KuCoin testing environments](/guides/testing-environments) for the limitations of test orders.

## Complete KuCoin Spot API program {#complete-program}

<<< @/../examples/kucoin-spot-api.ts

## Related KuCoin Spot guides {#next-steps}

- [Use the KuCoin API in Node.js](/guides/kucoin-api-nodejs)
- [Discover KuCoin trading pairs and currencies](/guides/kucoin-trading-pairs-api)
- [Subscribe to KuCoin public WebSocket streams](/guides/websockets)
- [Handle KuCoin API errors](/guides/errors)
- [KuCoin SDK overview](https://siebly.com/sdk/kucoin/)
- [KuCoin documentation home](https://docs.siebly.com/kucoin/)
- [Siebly SDKs](https://siebly.io/)

For borrowing and margin orders, see the [KuCoin Margin API guide](/guides/kucoin-margin-api).

## KuCoin Price API guide {#kucoin-price-api}

To read current and historical prices, convert assets and set price alerts, see the [KuCoin Price API guide](/guides/kucoin-price-api).
