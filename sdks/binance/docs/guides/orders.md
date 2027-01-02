---
title: "Binance Spot API orders in TypeScript: market, limit, OCO and stop-loss"
description: "Place, validate, replace and cancel Binance Spot API orders in TypeScript. Use market, limit, post-only, iceberg, stop-loss and OCO orders with the Siebly binance SDK."
---

# Binance Spot API orders with the SDK {#place-your-first-spot-testnet-order}

Use `MainClient` to place one `LIMIT_MAKER` order and cancel its remaining quantity. Run the private user data stream alongside these REST commands to see the order accepted, filled or cancelled.

The order script makes one REST request per command. In a persistent application, keep the user data stream connected and track orders locally. Use REST reads to initialize state, recover missed updates or resolve uncertain outcomes, not after every order.

`LIMIT_MAKER` is post-only: Binance rejects it if it would immediately match as a taker. An accepted resting order can still fill, including before you cancel it.

This walkthrough uses production Spot markets. The `place` command submits a real order. To use Spot Testnet instead, set `testnet: true` on both clients and use Testnet credentials.

Before placing orders, use the [authenticated account read](/guides/authentication) to check balances and account access.

The [Binance Spot order manager](#binance-spot-order-manager) also supports market orders, iceberg orders, OCO orders and order replacement.

## Set up

Use Node.js 24 and install the [`binance`](https://www.npmjs.com/package/binance) npm package in a server-side project:

```sh
npm install binance
```

Use production Spot API credentials with account-read and trading permissions. Keep credentials server-side and keep your system clock synchronized.

Create a local `.env` file, exclude it from version control, and fill in your values:

```dotenv
# Illustrative values; use your own Spot credentials.
BINANCE_API_KEY=example_key
BINANCE_API_SECRET=example_secret
BINANCE_SYMBOL=BTCUSDT # Spot market
BINANCE_PRICE=60000 # Example USDT limit price; choose for the current market
BINANCE_QUANTITY=0.001 # BTC
```

Choose a buy price below the current best ask and a quantity that fits your Spot balance. Check the symbol's price increment, quantity increment and minimum order value using [exchange information](https://developers.binance.com/docs/binance-spot-api-docs/rest-api/general-endpoints#exchange-information). Binance validates these rules at submission.

A custom client order ID is optional and is not needed for this example. Status and cancellation use the exchange order ID returned after placement.

## Save the example

Save this as `first-order.ts`. Node.js 24 can run it directly:

<<< @/../examples/first-order.ts

The example uses numeric price and quantity fields for a post-only buy order. It does not retry, poll or cancel automatically.

## Place and observe the order {#place-query-and-cancel}

Start the [private user data stream](/guides/private-streams) in another terminal with the same Spot account. Wait for `Spot user data subscribed.` before continuing. The demonstration stops after 60 seconds; keep it running while you try the commands.

Place the order:

```sh
node --env-file=.env first-order.ts place
```

The script prints the exchange order ID. Save it in `.env` for status and cancellation:

```dotenv
BINANCE_ORDER_ID=123456789 # Use the returned orderId
```

Use the same Spot account and symbol throughout.

Submission acknowledgement means Binance accepted the request, not that the order filled. A resting order normally reports `NEW`; an order that has traded may report `PARTIALLY_FILLED` or `FILLED`.

Follow the stream's `executionReport` events for the saved order ID. They report status changes and fills without additional REST requests.

## Cancel remaining quantity

If the order still has open quantity, request cancellation using the saved `BINANCE_ORDER_ID`:

```sh
node --env-file=.env first-order.ts cancel
```

Watch the private stream for the cancellation or fill. Use the same exchange order ID throughout. Expect `CANCELED` if cancellation wins the race with execution. `FILLED` means there is nothing left to cancel. A canceled order may still have a nonzero executed quantity from earlier partial fills; cancellation does not reverse those trades.

## Resolve failed or interrupted requests

A post-only rejection can mean the price would immediately trade. Other rejections can indicate filters, funds or permissions. A timeout or lost response can also happen after Binance accepts the order. The example logs the error object and does not automatically retry writes.

Check matching private events first. If the outcome remains unclear and you have the exchange order ID, use the one-shot `status` command:

```sh
node --env-file=.env first-order.ts status
```

This is a diagnostic read, not a step to repeat after every order. If neither the response nor the stream provides an ID, inspect open orders, order history and trade history for the same account and symbol before submitting again. An unavailable or not-found response does not establish whether the order was accepted. Save the confirmed order ID for subsequent status and cancellation commands.

A connection failure or process exit does not cancel an open order. Keep the saved identifiers for subsequent `status` and `cancel` commands. When using Spot Testnet, resets can remove account and order history; see [Spot Testnet information](https://developers.binance.com/docs/binance-spot-api-docs/testnet).

[Private order updates](/guides/private-streams) · [Order recovery](/guides/production#resolve-uncertain-order-outcomes) · [Trading endpoints](https://developers.binance.com/docs/binance-spot-api-docs/rest-api/trading-endpoints) · [Symbol filters](https://developers.binance.com/docs/binance-spot-api-docs/filters)

## Run Binance Spot order types from one program {#binance-spot-order-manager}

The [complete Binance Spot order manager](#complete-binance-spot-order-manager) prepares limit, market, post-only, stop-loss, take-profit, iceberg and OCO orders using the current filters for each symbol. It uses Spot Testnet by default. Every command that can change an order only prints a preview unless you add `--execute`.

Save the complete program as `binance-spot-order-manager.mts` with Node.js 24 or later and the [binance SDK](https://www.npmjs.com/package/binance) installed:

```sh
npm install binance
node --env-file-if-exists=.env binance-spot-order-manager.mts rules --symbol BTCUSDT
```

Create separate Spot Testnet API keys and put them in a private `.env` file as `BINANCE_API_KEY` and `BINANCE_API_SECRET`. Use a strict IP whitelist and grant only the minimum permissions required. Disable withdrawals. Add `--mainnet` only when you intend to use real funds, and use the matching Mainnet keys for that command.

Public previews need only the exchange information and, for market or OCO orders, the current price. `--validate` sends a signed request to Binance' test order endpoint through `testNewOrder()`. Binance checks the request but does not place it in the matching engine.

## Choose a Binance Spot order type {#binance-order-types}

| Command | Binance type | What it does |
| --- | --- | --- |
| `limit` | `LIMIT` | Places an order at `--price` or better. Set `--tif` to `GTC`, `IOC` or `FOK`. |
| `post-only` | `LIMIT_MAKER` | Rejects the order if it would immediately take liquidity. |
| `market` | `MARKET` | Trades a base asset `--quantity` or a quote asset `--quote` amount. |
| `stop-loss` | `STOP_LOSS_LIMIT` | Places a limit order after `--stop` is triggered. |
| `take-profit` | `TAKE_PROFIT_LIMIT` | Places a limit order after the take-profit `--stop` is triggered. |
| `iceberg` | `LIMIT` | Displays only the `--iceberg` quantity at a time. |
| `oco` | OCO order list | Places two linked sell orders. When one executes, Binance cancels the other. |
| `scaled` | Four `LIMIT` orders | Splits a quantity across four evenly spaced prices. |

```sh
# Limit buy, cancelled immediately if the whole order cannot fill
node --env-file-if-exists=.env binance-spot-order-manager.mts limit --side BUY --price 40000 --quantity 0.002 --tif FOK

# Market buy using 20 USDT
node --env-file-if-exists=.env binance-spot-order-manager.mts market --side BUY --quote 20

# Market sell using 0.002 BTC
node --env-file-if-exists=.env binance-spot-order-manager.mts market --side SELL --quantity 0.002

# Stop-loss and take-profit sell orders
node --env-file-if-exists=.env binance-spot-order-manager.mts stop-loss --side SELL --quantity 0.002 --stop 40000 --price 39900
node --env-file-if-exists=.env binance-spot-order-manager.mts take-profit --side SELL --quantity 0.002 --stop 60000 --price 59900

# Iceberg order showing 0.0005 BTC at a time
node --env-file-if-exists=.env binance-spot-order-manager.mts iceberg --side BUY --price 40000 --quantity 0.002 --iceberg 0.0005
```

Adjust these example prices to the current market. `GTC` keeps the remaining quantity open until it fills or is cancelled. `IOC` fills what it can immediately and cancels the rest. `FOK` fills the entire order immediately or cancels it.

### Round Binance prices and quantities {#binance-order-filters}

Before sending an order, the program reads `getExchangeInfo()`. It rounds prices down to `PRICE_FILTER.tickSize` and quantities down to the applicable `LOT_SIZE` or `MARKET_LOT_SIZE` step, using integer arithmetic on decimal values. It then checks minimum and maximum quantities and the `MIN_NOTIONAL` or `NOTIONAL` filters.

A zero step disables that increment. For market orders specified by base quantity, Binance applies `MARKET_LOT_SIZE`. The local market-order value check uses the latest price. Binance may use an average price and can still reject an order under other filters, such as `PERCENT_PRICE_BY_SIDE`.

### Place a Binance OCO sell order {#binance-oco}

An OCO (one-cancels-the-other) order pairs a take-profit sell order above the current price with a stop-loss sell order below it:

```sh
node --env-file=.env binance-spot-order-manager.mts oco --side SELL \
  --symbol BTCUSDT --quantity 0.002 --take-profit 60000 \
  --stop 40000 --price 39900 --file btc-oco.json --execute
```

The account must hold the BTC because both legs sell the base asset. Cancelling the OCO list cancels its remaining orders.

### Submit scaled Binance orders {#binance-scaled-orders}

```sh
node --env-file-if-exists=.env binance-spot-order-manager.mts scaled \
  --side BUY --price 40000 --stop 40600 --quantity 0.008
```

For `scaled`, `--price` and `--stop` are the first and last limit prices. Each order receives a separate journal file. The program sends the four orders sequentially and stops if one request fails. Orders already accepted remain open; list them with `open` or cancel the symbol' orders with `cancel-all`. Rounding down can leave a small part of the total quantity unused.

## Replace, reduce and cancel Binance Spot orders {#manage-binance-spot-orders}

Before an executed order request is sent, the program saves the client order ID, symbol and network to a JSON file. Use `--file` to choose the filename. Existing journal files are never overwritten.

```sh
node --env-file=.env binance-spot-order-manager.mts limit \
  --side BUY --price 40000 --quantity 0.002 --file btc-limit.json --execute

node --env-file=.env binance-spot-order-manager.mts status --file btc-limit.json

# Replace the order with a new price
node --env-file=.env binance-spot-order-manager.mts replace \
  --file btc-limit.json --side BUY --price 40100 --quantity 0.002 --execute

# Reduce the original quantity while keeping queue priority
node --env-file=.env binance-spot-order-manager.mts reduce \
  --file btc-limit.json --quantity 0.001 --execute

# Cancel, list and cancel all for one symbol
node --env-file=.env binance-spot-order-manager.mts cancel --file btc-limit.json --execute
node --env-file=.env binance-spot-order-manager.mts open --symbol BTCUSDT
node --env-file=.env binance-spot-order-manager.mts cancel-all --symbol BTCUSDT --execute
```

Choose only the changes you need: after a successful replacement, reduction or cancellation, the original client order ID may no longer identify an open order. Replacement and reduction save a new journal and print its filename. Use that new file for subsequent commands.

`replace` calls `replaceOrder()` with `STOP_ON_FAILURE`: if cancellation fails, Binance does not submit the replacement. The replacement can still fail after cancellation succeeds. Its quantity is the replacement order' quantity, so check any partial fills before choosing it. `reduce` calls `amendOrderKeepPriority()`; the new total quantity must be less than the original quantity and greater than the quantity already executed.

`cancel-all` cancels all open orders for the selected symbol on the account, including orders created by other applications. Run it without `--execute` first to see which orders are open.

If a write request times out, use `status --file ...` with the saved journal. Do not immediately resend the order. For continuous updates, connect the [Binance user data stream](/guides/private-streams) before placing orders. Testnet resets can remove saved orders and balances.

## Complete Binance Spot order manager {#complete-binance-spot-order-manager}

<<< @/../examples/binance-spot-order-manager.ts

## Binance Spot order questions {#binance-spot-order-questions}

### How do I place a Binance market order with a USDT amount?

Send a `MARKET` order with `quoteOrderQty` instead of `quantity`. In the order manager, run `market --side BUY --quote 20` to preview a purchase worth 20 USDT on BTCUSDT.

### Can I change the price of an open Binance Spot order?

Use `replaceOrder()` to cancel the existing order and submit a replacement. The replacement loses the original queue priority. `amendOrderKeepPriority()` preserves priority only when reducing the quantity.

### Can I test Binance Spot orders without placing them?

The order manager previews orders locally by default. Add `--validate` to call `testNewOrder()`, which checks a signed order without placing it. Add `--execute` to submit the order to Spot Testnet.

## Binance orders in trading bots and cross-exchange programs

- [Place, check and cancel crypto orders](https://docs.siebly.com/hyperliquid/guides/crypto-trading-api.html)
- [List crypto trading pairs and map symbols](https://docs.siebly.com/hyperliquid/guides/crypto-trading-pairs-api.html)
- [Build a crypto trading bot for 10 exchanges](/guides/crypto-trading-bot-typescript)
- [Connect TradingView webhooks to crypto exchanges](https://docs.siebly.com/hyperliquid/guides/tradingview-webhook.html)
- [Build an AI crypto trading bot](https://docs.siebly.com/hyperliquid/guides/ai-crypto-trading-bot.html)
- [Get started with the Binance TypeScript SDK](/faq/is-there-a-binance-sdk-for-typescript-and-nodejs)
- [Binance SDK overview](https://siebly.com/sdk/binance/)
- [Siebly SDKs](https://siebly.io/)
