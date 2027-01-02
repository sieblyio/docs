---
title: "Binance Spot API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Use the Binance Spot API in Node.js and TypeScript with the binance SDK. List Spot pairs, read prices, order books and candles, stream live markets, value account balances and place limit and market orders."
---

# Binance Spot API in TypeScript and Node.js {#binance-spot-api}

`MainClient` from the [`binance`](https://www.npmjs.com/package/binance) TypeScript SDK connects to the Binance Spot REST API. The [complete program](#complete-program) uses it to list trading pairs, read market data and account balances, and prepare Spot orders. `WebsocketClient` supplies live prices, candles and order book updates. Public market data needs no API key.

## Install the Binance SDK and list Spot pairs {#install}

Use Node.js 24 or later.

```sh
npm install binance
```

Save the complete program as `binance-spot-api.mts` and run:

```sh
node binance-spot-api.mts markets --quote USDT --limit 20
node binance-spot-api.mts markets --quote USDC --search ETH --format csv --out exports/binance-pairs.csv
```

The listing includes pairs whose status is `TRADING` and whose `isSpotTradingAllowed` field is true. It sorts them by 24-hour volume in the selected quote asset and adds each pair's price increment, quantity increment and minimum order value.

## Read Binance Spot prices, order books and candles {#market-data}

```sh
node binance-spot-api.mts snapshot --symbol BTCUSDT
node binance-spot-api.mts candles --symbol ETHUSDT --interval 15m --limit 100 --format csv --out exports/eth-candles.csv
node binance-spot-api.mts trades --symbol SOLUSDT --limit 20
```

| Command | SDK method | Result |
| --- | --- | --- |
| `markets` | `getExchangeInfo()`, `get24hrChangeStatistics()` | Active Spot pairs with prices, volume and order filters |
| `snapshot` | `getOrderBook()`, `get24hrChangeStatistics()`, `getRecentTrades()` | Spread, cumulative depth, 24-hour statistics and recent trades |
| `candles` | `getKlines()` | Up to 1,000 candles; `closed` marks candles whose closing time has passed |
| `trades` | `getRecentTrades()` | Public trades, newest first, with the side of the order that took liquidity |

For longer candle histories, use the [Binance market data guide](/guides/market-data).

## Read and value Binance Spot balances {#account}

Create an HMAC API key for the network you choose and store its credentials in `.env`. Use separate keys for Binance Spot Testnet and Mainnet. Start with read-only permissions and enable Spot trading only for a key that places orders. Apply a strict IP whitelist and leave withdrawals disabled.

```sh
BINANCE_API_KEY=your_api_key
BINANCE_API_SECRET=your_api_secret
```

```sh
node --env-file=.env binance-spot-api.mts account --symbol BTCUSDT --testnet
```

`account` calls `getAccountInformation()` and separates free balances from balances locked by open orders. It estimates values using direct USDT Spot prices and lists assets without such a price separately. It also returns open orders and up to the requested number of account trades for `--symbol`, limited to 1,000.

## Place Binance Spot limit and market orders {#orders}

The default order command is a local preview. It reads the symbol's filters and prints the rounded order without sending it.

```sh
node binance-spot-api.mts order --symbol BTCUSDT --side buy --type post-only --price 20000 --quantity 0.001 --testnet
node binance-spot-api.mts order --symbol BTCUSDT --side buy --type market --quote-amount 20 --testnet
node binance-spot-api.mts order --symbol BTCUSDT --side sell --type market --quantity 0.001 --testnet
```

- `--type limit` creates a good-till-cancelled limit order.
- `--type post-only` creates a `LIMIT_MAKER` order, which Binance rejects if it would execute immediately.
- `--type market` takes a base quantity, or `--quote-amount` for a market buy.

Buy prices round down to `PRICE_FILTER.tickSize`, sell prices round up, and quantities round down to `LOT_SIZE.stepSize`. The program then checks quantity limits and the order value against `NOTIONAL` or `MIN_NOTIONAL`. For market orders it estimates the value from the best available price, which can change before execution. Binance applies additional filters and may use an average price for market order value checks.

Add `--validate` with your credentials to send the order to Binance's test endpoint through `testNewOrder()`. This endpoint validates the order without placing it. Add `--send` to place the order after checking the available balance:

```sh
node --env-file=.env binance-spot-api.mts order --symbol BTCUSDT --side buy --type post-only --price 20000 --quantity 0.001 --testnet --validate
node --env-file=.env binance-spot-api.mts order --symbol BTCUSDT --side buy --type post-only --price 20000 --quantity 0.001 --testnet --send
```

Each order has a generated client order ID, printed before submission. If the connection fails after sending, check that ID before creating another order.

```sh
node --env-file=.env binance-spot-api.mts status --symbol BTCUSDT --client-order-id spot-your-order-id --testnet
node --env-file=.env binance-spot-api.mts cancel --symbol BTCUSDT --client-order-id spot-your-order-id --testnet --send
```

Without `--testnet`, the program connects to Binance Mainnet. A mainnet order with `--send` uses real funds.

## Stream Binance Spot data to the terminal or a dashboard {#stream}

```sh
node binance-spot-api.mts stream --symbol BTCUSDT --interval 1m --seconds 60
node binance-spot-api.mts serve --symbol ETHUSDT --port 8788
```

The stream subscribes to a partial order book with 20 levels per side, the 24-hour ticker and candles. The partial depth messages replace the displayed book, so this dashboard does not need to merge incremental updates. Open `http://127.0.0.1:8788` for the dashboard or `http://127.0.0.1:8788/api/snapshot` for JSON. The server binds to localhost and serves public market data only.

If Binance returns HTTP 451 or 429, check the [Binance troubleshooting guide](/guides/troubleshooting) and [rate limits](/guides/rate-limits). For order execution events on your own account, see [Binance private streams](/guides/private-streams).

## Frequently asked questions {#faq}

### Is the Binance Spot API free to use?

The market data and account endpoints used here do not require a separate data subscription. Binance applies request rate limits, and executed trades are subject to the account's trading commissions.

### Which TypeScript SDK client should I use for Binance Spot?

Use `MainClient` for Binance Spot REST requests. For futures, use `USDMClient` or `CoinMClient` as shown in the [Binance Futures API guide](/guides/futures-api).

### Can I use the same Binance Spot program on Testnet?

Yes. Add `--testnet` and use Testnet API keys. Testnet balances and order books are separate from Mainnet.

## Complete Binance Spot API program {#complete-program}

<<< @/../examples/binance-spot-api.ts

## Related Binance Spot guides {#next-steps}

- [Use the Binance API in Node.js](/guides/binance-api-nodejs)
- [Manage Binance Spot orders](/guides/orders)
- [Set up a Binance API key](/guides/api-key)
- [Binance SDK overview](https://siebly.com/)
- [Binance documentation home](https://docs.siebly.com/binance/)
- [Siebly SDKs](https://siebly.io/)
- [Get started with the Binance TypeScript SDK](/faq/is-there-a-binance-sdk-for-typescript-and-nodejs)
- [Binance Spot order types, OCO orders and order replacement](/guides/orders#binance-spot-order-manager)

For an automated Spot example, see [Build a Binance trading bot](/guides/binance-trading-bot).

## Binance Price API guide {#binance-price-api}

To read current and historical prices, convert assets and set price alerts, see the [Binance Price API guide](/guides/binance-price-api).

## Test Binance Spot orders {#test-binance-spot-orders}

To try Spot orders with virtual funds, follow the [Binance Spot Testnet order cycle](/guides/testing-environments#binance-test-orders).
