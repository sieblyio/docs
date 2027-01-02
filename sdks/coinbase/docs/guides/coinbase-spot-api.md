---
title: "Coinbase Spot API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Use the Coinbase Advanced Trade Spot API in Node.js and TypeScript with coinbase-api. Read Spot products, prices, order books and candles, stream live markets, check balances and manage Spot orders."
---

# Coinbase Spot API in TypeScript and Node.js {#coinbase-spot-api}

Use `CBAdvancedTradeClient` from [`coinbase-api`](https://www.npmjs.com/package/coinbase-api) to trade Coinbase Spot products through the Advanced Trade API. Product IDs join the base and quote currencies with a hyphen, as in `BTC-USD`. The [complete program](#complete-program) downloads market data, maintains a live order book over WebSocket and manages Spot orders without margin. Reading public market data requires no API key.

## Install the Coinbase SDK and list Spot pairs {#install}

Use Node.js 24 or later.

```sh
npm install coinbase-api
```

Save the complete program as `coinbase-spot-api.mts`, then run:

```sh
node coinbase-spot-api.mts markets --quote USD --limit 20
node coinbase-spot-api.mts markets --quote EUR --search ETH --format csv --out exports/coinbase-pairs.csv
```

`markets` requests `product_type: "SPOT"` from `getPublicProducts()` and excludes products that are offline, disabled or cancel-only. The default quote currency is USD, and the default sort is 24-hour turnover. You can also sort by `gainers`, `losers` or `spread`. Set `--quote ALL` to include every quote currency; turnover in different currencies is not directly comparable.

The product list does not include bid and ask prices. The program therefore reads the order book for the first 20 listed pairs to calculate their spreads. Sorting by `spread` does this for the 50 matching pairs with the highest turnover.

## Read Coinbase Spot prices, order books and candles {#market-data}

```sh
node coinbase-spot-api.mts snapshot --symbol BTC-USD
node coinbase-spot-api.mts estimate --symbol BTC-USD --side buy --quantity 0.01
node coinbase-spot-api.mts candles --symbol ETH-USD --interval 15m --limit 1500 --out exports/eth-candles.csv
node coinbase-spot-api.mts trades --symbol SOL-USD --limit 20 --format json
```

| Command | Coinbase SDK method | Result |
| --- | --- | --- |
| `snapshot` | `getPublicProductBook()`, `getPublicProducts()` | Up to 50 order book levels, bid and ask depth, spread and recent trades |
| `estimate` | `getPublicProductBook()` | Estimated average execution price for a base quantity, walking through the current book |
| `candles` | `getPublicProductCandles()` | Up to 3,000 candles in chronological order, downloaded in windows of up to 300 intervals |
| `trades` | `getPublicMarketTrades()` | Up to 1,000 recent Spot trades, newest first |

Candle intervals are `1m`, `5m`, `15m`, `30m`, `1h`, `4h` and `1d`. Coinbase omits intervals in which no trades occurred and returns volume in the base currency, so the program sets `turnover` to `null` for candles. If a product has long gaps between trades, the search stops after covering about twice the requested number of intervals. For an execution estimate, `unfilledQuantity` is the part of the requested quantity that exceeds the returned order book depth.

## Read Coinbase account balances for Spot {#account}

Create a Coinbase Developer Platform (CDP) API key for Advanced Trade. Start with view permission and add trade permission only if the application will place orders. Restrict the key with a strict IP whitelist and do not grant transfer permission.

Store the credentials in a private `.env` file:

```dotenv
COINBASE_API_KEY=organizations/your-organization/apiKeys/your-key
COINBASE_API_SECRET="your-full-PEM-private-key-with-\n-line-breaks"
```

See [Coinbase authentication](/guides/authentication) for the private key format.

```sh
node --env-file=.env coinbase-spot-api.mts account --symbol BTC-USD
node --env-file=.env coinbase-spot-api.mts history --symbol BTC-USD --limit 50 --out exports/fills.csv
```

`account` reads every page of `getAccounts()` and combines balances held in the same currency. The `available` field excludes amounts held for open orders. Values are calculated in the quote currency of `--symbol`, and the command lists up to 50 open orders for that product. `history` calls `getFills()`. If a fill has `sizeInQuote: true`, its quantity is expressed in the quote currency.

## Place, amend and cancel Coinbase Spot orders {#orders}

Order commands print a local preview unless you add `--send`. The program always connects to Coinbase production, so commands with `--send` use real funds.

```sh
node coinbase-spot-api.mts order --symbol BTC-USD --side buy --type post-only --price 20000 --quantity 0.001
node coinbase-spot-api.mts order --symbol BTC-USD --side buy --type market --quote-amount 20
node coinbase-spot-api.mts order --symbol BTC-USD --side sell --type market --quantity 0.001
```

- `limit` sends a `limit_limit_gtc` order that remains open until filled or cancelled.
- `post-only` sends the same order with `post_only: true`, so it cannot take liquidity.
- `ioc` sends a `sor_limit_ioc` order, filling immediately available quantity at the limit price or better and cancelling the remainder.
- `market` sends a `market_market_ioc` order. Use `--quantity` for the base currency or, for a buy, `--quote-amount` to specify how much of the quote currency to spend.

Buy prices round down and sell prices round up to the product's `price_increment`. Base quantities round down to `base_increment`. The program checks the minimum and maximum order sizes and any product that currently accepts only limit or post-only orders.

```sh
node --env-file=.env coinbase-spot-api.mts order --symbol BTC-USD --side buy --type post-only --price 20000 --quantity 0.001 --client-order-id coinbasespot001 --send
node --env-file=.env coinbase-spot-api.mts status --symbol BTC-USD --client-order-id coinbasespot001
node --env-file=.env coinbase-spot-api.mts amend --symbol BTC-USD --client-order-id coinbasespot001 --price 20100 --send
node --env-file=.env coinbase-spot-api.mts cancel --symbol BTC-USD --client-order-id coinbasespot001 --send
```

With `--send`, the program checks your available balance and calls `previewOrder()` before calling `submitOrder()`. Choose a unique client order ID of 1 to 32 letters or digits, or let the program generate one. To find, amend or cancel an order by this ID, the program pages through `getOrders()` for the selected product. An acknowledgement means Coinbase accepted the request; check `status` or [private account streams](/guides/private-streams) to see whether it filled. After a connection failure, look up the same client order ID before submitting another order.

## Stream Coinbase Spot markets to a local dashboard {#stream}

```sh
node coinbase-spot-api.mts stream --symbol BTC-USD --interval 15m --seconds 60
node coinbase-spot-api.mts serve --symbol ETH-USD --port 8788
```

Both commands subscribe to the public `ticker`, `level2`, `market_trades`, `candles` and `heartbeats` channels. The level 2 channel starts with a full order book and then sends changes to individual price levels. A quantity of zero removes a level. The dashboard displays the best 50 levels on each side. After a reconnection, the program clears the stored book and waits for a new snapshot.

Coinbase streams five-minute candles, which the program combines into the selected interval if that interval is five minutes or longer. For `--interval 1m`, the program refreshes the current candle through REST every five seconds.

Open `http://127.0.0.1:8788` to view the dashboard or `http://127.0.0.1:8788/api/snapshot` to read its JSON data. The server listens only on localhost. Press Ctrl+C to stop it.

## Frequently asked questions {#faq}

### Does the Coinbase Spot API require an API key?

No API key is needed for the market data commands in this program. Balances, account history and orders require a CDP API key with the corresponding permissions.

### How do I switch between Coinbase Spot and futures?

Advanced Trade uses the same REST client for both. Spot products have `product_type: "SPOT"`, while futures products have `product_type: "FUTURE"`. The [Coinbase Futures API guide](/guides/coinbase-futures-api) covers contract-specific fields.

### Can I test Coinbase Spot orders without real funds?

Run any order command without `--send` to check the rounded order locally. Coinbase also offers a static Advanced Trade sandbox that returns predefined responses, but it does not simulate matching or fills. See [Coinbase testing environments](/guides/testing-environments).

## Complete Coinbase Spot API program {#complete-program}

<<< @/../examples/coinbase-spot-api.ts

## Related Coinbase Spot guides {#next-steps}

- [Use the Coinbase API in Node.js](/guides/coinbase-api-nodejs)
- [Choose a Coinbase API](/products)
- [Handle Coinbase API errors](/guides/errors)
- [Coinbase SDK overview](https://siebly.com/)
- [Coinbase documentation home](https://docs.siebly.com/coinbase/)
- [Siebly SDKs](https://siebly.io/)

## Coinbase Price API guide {#coinbase-price-api}

To read current and historical prices, convert assets and set price alerts, see the [Coinbase Price API guide](/guides/coinbase-price-api).
