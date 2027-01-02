---
title: "Kraken Spot API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Use the Kraken Spot API in Node.js and TypeScript with @siebly/kraken-api. Read Spot pairs, prices, order books and candles, stream live markets, check available balances and manage Spot orders."
---

# Kraken Spot API in TypeScript and Node.js {#kraken-spot-api}

Use `SpotClient` from [`@siebly/kraken-api`](https://www.npmjs.com/package/@siebly/kraken-api) to read Kraken Spot markets and manage orders. Kraken identifies the same market in several ways: Bitcoin against US dollars is `XXBTZUSD`, `XBTUSD` or `BTC/USD`, depending on the endpoint. The [complete program](#complete-program) accepts these names and uses `BTC/USD` throughout its output. It also downloads market data, runs a live order book dashboard and manages Spot orders without leverage. Reading public market data requires no API key.

## Install the Kraken SDK and list Spot pairs {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/kraken-api
```

Save the complete program as `kraken-spot-api.mts`, then run:

```sh
node kraken-spot-api.mts markets --quote USD --limit 20
node kraken-spot-api.mts markets --quote EUR --sort spread --format csv --out exports/kraken-pairs.csv
```

`markets` combines `getAssetPairs()`, `getAssetInfo()` and `getTicker()`. The default quote currency is USD, and the default sort is 24-hour turnover. You can also sort by `gainers`, `losers` or `spread`, and use `--search ETH` to filter symbols. Set `--quote ALL` to include every quote currency; turnover in different currencies is not directly comparable.

Kraken's REST ticker reports the opening price for the current day, so `changePercent24h` in this program is the change since that daily opening price. The 24-hour turnover is estimated by multiplying the 24-hour volume by Kraken's volume-weighted average price.

## Read Kraken Spot prices, order books and candles {#market-data}

```sh
node kraken-spot-api.mts snapshot --symbol BTC/USD
node kraken-spot-api.mts estimate --symbol XBTUSD --side buy --quantity 0.01
node kraken-spot-api.mts candles --symbol ETH/USD --interval 15m --limit 500 --out exports/eth-candles.csv
node kraken-spot-api.mts trades --symbol SOL/EUR --limit 20 --format json
```

| Command | Kraken SDK method | Result |
| --- | --- | --- |
| `snapshot` | `getOrderBook()`, `getTicker()`, `getRecentTrades()` | Up to 50 order book levels, bid and ask depth, spread and recent trades |
| `estimate` | `getOrderBook()` | Estimated average execution price for a base quantity, walking through the current book |
| `candles` | `getCandles()` | Up to 720 recent candles in chronological order |
| `trades` | `getRecentTrades()` | Up to 1,000 recent Spot trades, newest first |

Candle intervals are `1m`, `5m`, `15m`, `30m`, `1h`, `4h` and `1d`. Each candle includes the volume-weighted average price, which the program multiplies by volume to calculate turnover. The `closed` field indicates whether the candle's interval has ended. For an execution estimate, `unfilledQuantity` is the part of the requested quantity that exceeds the returned order book depth.

## Read Kraken account balances for Spot {#account}

Create a Kraken Spot API key with permission to query funds and open and closed orders. Add permission to create and modify or cancel orders only if the application needs it. Restrict the key with a strict IP whitelist and do not enable withdrawals.

Store the credentials in a private `.env` file:

```dotenv
KRAKEN_API_KEY=your_api_key
KRAKEN_API_SECRET=your_api_secret
```

```sh
node --env-file=.env kraken-spot-api.mts account --symbol BTC/USD
node --env-file=.env kraken-spot-api.mts history --symbol BTC/USD --limit 50 --format json --out exports/fills.json
```

`account` calls `getExtendedBalance()` and subtracts `hold_trade` from each balance to calculate the available amount. It converts asset codes such as `XXBT` and `ZUSD` to `BTC` and `USD`, and lists up to 50 open orders for the selected pair. Other balances, such as assets held in Kraken Earn, retain their separate asset codes. Private requests run sequentially so that their nonces reach Kraken in order. `history` reads the latest page from `getTradesHistory()`, which contains up to 50 trades for the pair.

## Place, amend and cancel Kraken Spot orders {#orders}

Order commands print a local preview unless you add `--send`. The program connects to Kraken production, so commands with `--send` use real funds.

```sh
node kraken-spot-api.mts order --symbol BTC/USD --side buy --type post-only --price 20000 --quantity 0.001
node kraken-spot-api.mts order --symbol BTC/USD --side buy --type market --quote-amount 20
node kraken-spot-api.mts order --symbol BTC/USD --side sell --type market --quantity 0.001
```

- `limit` sends a limit order that remains open until filled or cancelled.
- `post-only` sends a limit order with `oflags: "post"`, so it cannot take liquidity.
- `ioc` sends a limit order with `timeinforce: "IOC"`, filling immediately available quantity and cancelling the remainder.
- `market` requires `--quantity` in the base asset or, for a buy, `--quote-amount`. For a quote amount, the program sets `oflags` to `viqc`.

Buy prices round down and sell prices round up to the pair's `tick_size`. Base quantities round down according to `lot_decimals`. The program checks `ordermin` and `costmin`, and omits the `leverage` parameter so that orders do not use margin.

```sh
node --env-file=.env kraken-spot-api.mts order --symbol BTC/USD --side buy --type post-only --price 20000 --quantity 0.001 --client-order-id krakenspot001 --send
node --env-file=.env kraken-spot-api.mts status --symbol BTC/USD --client-order-id krakenspot001
node --env-file=.env kraken-spot-api.mts amend --symbol BTC/USD --client-order-id krakenspot001 --price 20100 --send
node --env-file=.env kraken-spot-api.mts cancel --symbol BTC/USD --client-order-id krakenspot001 --send
```

The client order ID is stored as Kraken's `cl_ord_id`. Use 1 to 32 letters or digits and a new ID for each order, or let the program generate one. Kraken keeps the same order ID when you amend an order. An acknowledgement from `submitOrder()` means Kraken accepted the request; check `status` or [private account streams](/guides/private-streams) to see whether it filled. After a connection failure, look up the same client order ID before submitting another order.

## Stream Kraken Spot markets to a local dashboard {#stream}

```sh
node kraken-spot-api.mts stream --symbol BTC/USD --interval 1m --seconds 60
node kraken-spot-api.mts serve --symbol ETH/USD --port 8788
```

Both commands subscribe to the WebSocket v2 `ticker`, `book`, `trade` and `ohlc` channels using a name such as `BTC/USD`. The book subscription covers 25 levels per side. A snapshot replaces the stored order book, and subsequent updates change individual price levels. A quantity of zero removes a level. During reconnection, the program clears the stored book and waits for a new snapshot.

Open `http://127.0.0.1:8788` to view the dashboard or `http://127.0.0.1:8788/api/snapshot` to read its JSON data. The server listens only on localhost. Press Ctrl+C to stop it.

## Frequently asked questions {#faq}

### Does the Kraken Spot API require an API key?

No API key is needed for the market data commands in this program. Balances, account history and orders require a Kraken Spot API key with the corresponding permissions.

### How do I switch between Kraken Spot and futures?

Kraken Futures is a separate API. Use `DerivativesClient` as described in the [Kraken Futures API guide](/guides/kraken-futures-api). To use margin on Kraken Spot markets, see the [Kraken margin trading API guide](/guides/kraken-margin-api).

### Can I test Kraken Spot orders without real funds?

Kraken Spot has no public testnet. Run order commands without `--send` for a local preview. You can also send an authenticated order with `validate: true` to check it on Kraken without placing it, as shown in [Kraken testing environments](/guides/testing-environments).

## Complete Kraken Spot API program {#complete-program}

<<< @/../examples/kraken-spot-api.ts

## Related Kraken Spot guides {#next-steps}

- [Kraken xStocks API for tokenised stocks and ETFs](/guides/kraken-xstocks-api)
- [Use the Kraken API in Node.js](/guides/kraken-api-nodejs)
- [Subscribe to Kraken public WebSocket streams](/guides/websockets)
- [Handle Kraken API errors](/guides/errors)
- [Kraken SDK overview](https://siebly.io/)
- [Kraken documentation home](https://docs.siebly.com/kraken/)
- [Siebly SDKs](https://siebly.com/)

## Kraken Price API guide {#kraken-price-api}

To read current and historical prices, convert assets and set price alerts, see the [Kraken Price API guide](/guides/kraken-price-api).
