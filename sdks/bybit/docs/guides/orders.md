---
title: "Bybit V5 API orders in TypeScript: market, limit, stop-loss and batch orders"
description: "Place Bybit Spot and futures orders in TypeScript with bybit-api: market, limit, post-only, conditional, stop-loss, take-profit and batch orders. Amend, check and cancel orders on Testnet, demo or Mainnet."
faq:
  - q: "How do I place an order with the Bybit API in TypeScript?"
    a: "Install `bybit-api`, create a `RestClientV5` with your API key and secret, and call `submitOrder()` with `category`, `symbol`, `side`, `orderType` and `qty`. Add `price` for a limit order."
  - q: "How do I place a Bybit market order in USDT?"
    a: "For a Spot market buy, set `marketUnit` to `'quoteCoin'` and pass the USDT amount as `qty`. For a linear contract, specify the quantity in the base coin."
  - q: "Does cancelling a Bybit order close my position?"
    a: "No. Cancelling removes the unfilled part of an order. To close a linear position, send a reduce-only order in the opposite direction."
  - q: "Can I test Bybit orders without real funds?"
    a: "Yes. The order manager previews orders by default. Add `--live` to send them to Bybit Testnet, or add `--env demo --live` to use Bybit demo trading."
---

# Order management {#place-and-cancel-a-testnet-order}

Use `RestClientV5` to place and manage Bybit V5 API orders. Start with the walkthrough below to place and cancel one BTCUSDT perpetual limit order, or skip to the [Bybit order manager](#bybit-order-manager) for Spot and linear market orders, conditional orders, stop-loss and take-profit, and batch orders on Testnet.

The example uses separate commands to place, cancel and check an order. In a persistent application, keep the private stream connected and track orders locally. Use REST reads for startup, recovery and unresolved requests rather than after every order.

This walkthrough uses Mainnet, the SDK default. The place command submits a live order that can fill and affect your balance. To use Testnet or demo trading instead, select that environment explicitly in both the REST and WebSocket clients and use matching credentials; see [configuration](/guides/configuration#select-an-environment).

Before placing orders, use the [authenticated account read](/guides/authentication) to check balances and account access.

## Before you start

- Use Node.js 24 and install the [`bybit-api`](https://www.npmjs.com/package/bybit-api) npm package with `npm install bybit-api`.
- Use Bybit Mainnet credentials with derivatives trading and account-read permissions, and sufficient account margin for the order.
- Use a Unified Trading Account with BTCUSDT in one-way position mode (`positionIdx: 0`). The example does not change your account's position mode or leverage.
- Use a private `.env` file excluded from version control for local development, and a secure server-side environment for deployment. Leave `BYBITTRACE` unset to avoid logging signed requests.

A PostOnly order is cancelled if it would immediately take liquidity. A resting order can fill before cancellation. Cancelling the remaining quantity does not close a position created by a fill.

## Configure the order

Create a `.env` file:

```dotenv
# Use your own Bybit Mainnet credentials.
BYBIT_API_KEY=example_key
BYBIT_API_SECRET=example_secret
BYBIT_LIMIT_PRICE=60000 # Illustrative USDT price; choose for the current market.
BYBIT_ORDER_QTY=0.001 # Illustrative BTC quantity; current symbol filters apply.
```

Set the buy price below the current BTCUSDT best bid and specify quantity in BTC. Use decimal strings that satisfy the current price increments, quantity increments and minimum order value from [`getInstrumentsInfo()`](/api/classes/RestClientV5#getinstrumentsinfo). This example sends your values unchanged; Bybit validates them, account margin and dynamic price limits. Prices can move before submission.

## Place and observe the order {#place-query-and-cancel}

Save this as `first-order.ts`:

<<< @/../examples/first-order.ts

Start the [private order stream](/guides/private-streams) in another terminal using the same account. Wait for `Private stream authenticated.` and `Subscribed to order.linear.` before continuing. Keep the stream running while you try the commands; the demonstration stops after 60 seconds.

Place the order:

```sh
node --env-file=.env first-order.ts place
```

The response supplies `orderId`. Copy the ID printed by the script into `.env` before running `status` or `cancel`:

```dotenv
BYBIT_ORDER_ID=a1b2c3d4-5678-4abc-9def-0123456789ab # Use the returned orderId.
```

Follow the stream's matching `orderId` updates. Inspect `orderStatus`, `cumExecQty` and `leavesQty` as they change.

## Cancel remaining quantity

A `New` or `PartiallyFilled` order can have remaining quantity to cancel:

```sh
node --env-file=.env first-order.ts cancel
```

Submission and cancellation responses acknowledge requests. Follow the private stream to see the resulting order state; cancellation can race with a fill. `cumExecQty` includes earlier fills even when the final status is `Cancelled`; resulting positions are separate from the remaining order quantity.

See Bybit's [create-order](https://bybit-exchange.github.io/docs/v5/order/create-order) and [cancel-order](https://bybit-exchange.github.io/docs/v5/order/cancel-order) documentation. Use the execution and position topics as well when your application needs fills and position changes, rather than repeatedly querying them through REST.

## Recover an interrupted request

A timeout or lost response can happen after Bybit accepts a request. The example does not retry submissions or cancellations automatically.

Check matching private events first. If the outcome is still unclear, make one [`getActiveOrders()`](/api/classes/RestClientV5#getactiveorders) request with the saved `orderId` and the same account. The example exposes this recovery step through `status`:

```sh
node --env-file=.env first-order.ts status
```

Use this for diagnosis or recovery, not after every order. Despite its name, the method also returns recent closed orders. If no ID is available, use realtime orders, order history, executions and positions for BTCUSDT to resolve the request using its time, side, price and quantity. Avoid resubmitting until the outcome is resolved.

For older records, or closed orders no longer available after a service restart, use [`getHistoricOrders()`](/api/classes/RestClientV5#gethistoricorders). Set `orderStatus: 'Cancelled'` when looking for a cancelled order, and check the endpoint's [retention rules](https://bybit-exchange.github.io/docs/v5/order/order-list). Fully cancelled, rejected and deactivated orders have a shorter history window than orders with fills.

An empty result is inconclusive, and history can lag behind order updates. See [open and closed orders](https://bybit-exchange.github.io/docs/v5/order/open-order).

Stopping the process or closing a WebSocket does not cancel an open order.

[Authentication](/guides/authentication) · [Private order stream](/guides/private-streams) · [Error handling](/guides/errors)

## Place Bybit market, limit, conditional and batch orders {#bybit-order-manager}

The [Bybit order manager](#complete-bybit-order-manager) places and manages orders on Spot and linear contracts with [`bybit-api`](https://www.npmjs.com/package/bybit-api). It reads the symbol's trading rules, rounds prices and quantities, and assigns each new order a unique `orderLinkId`. It defaults to Bybit Testnet and prints a preview unless you add `--live`.

Save the complete program as `bybit-order-manager.mts` and install the SDK:

```sh
npm install bybit-api
```

Previewing a new order needs no API key. For private commands and live submissions, save Testnet credentials as `BYBIT_API_KEY` and `BYBIT_API_SECRET` in a private `.env` file excluded from Git.

Add `--env demo` or `--env mainnet` to select another environment, using credentials issued for that environment. `--env mainnet --live` sends real orders. See [Bybit Testnet and demo trading](/guides/testing-environments).

### Bybit API order types {#bybit-order-types}

| Order | Options | Request sent to Bybit |
| --- | --- | --- |
| Market | `--type market` | `orderType: 'Market'` |
| Limit | `--type limit --price ...` | Limit order with `timeInForce: 'GTC'` |
| Post-only | `--type post-only --price ...` | `timeInForce: 'PostOnly'` |
| Immediate or cancel | `--type ioc --price ...` | `timeInForce: 'IOC'` |
| Fill or kill | `--type fok --price ...` | `timeInForce: 'FOK'` |
| Conditional | `--type conditional --trigger ...` | Market order, or limit order if `--price` is given, triggered by the last price |

Prices below are illustrative. Change them to suit the current market. The default symbol is `BTCUSDT` on linear contracts; pass `--symbol` to choose another pair.

```sh
# Buy 0.001 BTC through a linear contract at market
node bybit-order-manager.mts place --side buy --type market --qty 0.001

# Spot market buy: spend 20 USDT
node bybit-order-manager.mts place --category spot --side buy --type market --quote 20

# Spot market sell: sell 0.001 BTC
node bybit-order-manager.mts place --category spot --side sell --type market --qty 0.001

# Post-only limit buy for a linear contract
node bybit-order-manager.mts place --side buy --type post-only --qty 0.001 --price 40000
```

For a Spot market buy with `--quote`, the program sets `marketUnit` to `'quoteCoin'`. With `--qty`, it sets `'baseCoin'`. Quantities for linear contracts are in the base coin. Spot orders set `isLeverage: 0`.

### Attach take-profit and stop-loss to a Bybit order {#bybit-stop-loss-take-profit}

```sh
node bybit-order-manager.mts place --side buy --type limit --qty 0.001 --price 40000 --tp 43000 --sl 39000

# Enter with a conditional market buy if BTC rises to 60000
node bybit-order-manager.mts place --side buy --type conditional --qty 0.001 --trigger 60000 --sl 58500
```

`--tp` and `--sl` attach protection to a linear order with `tpslMode: 'Full'`. Bybit's `Full` mode applies the take-profit and stop-loss to the whole position. The program sets both triggers to `MarkPrice` and checks that they are on the correct side of the entry price.

For a conditional order, the program compares `--trigger` with the latest price and sets `triggerDirection` to `1` if the trigger is above it or `2` if below it. Include `--price` to place a limit order when the trigger is reached. The program supports attached entry protection and conditional entry orders for linear contracts; for Spot order requests, see the [Bybit Spot API guide](/guides/bybit-spot-api#orders).

### Place a ladder of Bybit limit orders in one batch {#bybit-batch-orders}

```sh
node bybit-order-manager.mts ladder --side buy --type post-only --qty 0.001 --price 40000 --step 200 --levels 3
```

This creates three buy orders at 40000, 39800 and 39600, each for 0.001 BTC. A sell ladder places its orders at increasing prices. [`batchSubmitOrders()`](/api/classes/RestClientV5#batchsubmitorders) accepts up to 20 orders; this program allows 2 to 10 levels.

A successful batch response can still contain rejected orders. The program reads `retExtInfo.list`, prints the code and message for each `orderLinkId`, and exits with status 1 if any order was rejected.

### Amend, check and cancel Bybit orders by client order ID {#bybit-amend-cancel}

Every new order receives an `orderLinkId` beginning with `mgr-`. The program prints it before sending the request. Replace `mgr-YOUR-ID` below with that value.

```sh
node --env-file=.env bybit-order-manager.mts status --id mgr-YOUR-ID

node bybit-order-manager.mts amend --id mgr-YOUR-ID --price 40100 --qty 0.002

node bybit-order-manager.mts cancel --id mgr-YOUR-ID

node --env-file=.env bybit-order-manager.mts list

node --env-file=.env bybit-order-manager.mts cancel-mine
```

`status` checks active orders, recent closed orders and order history, then lists up to 100 executions with [`getExecutionList()`](/api/classes/RestClientV5#getexecutionlist). If the order is still missing, it repeats the history query for cancelled, rejected and deactivated orders.

[`amendOrder()`](/api/classes/RestClientV5#amendorder) changes the price or quantity of an existing order while keeping its ID. Changing the price or increasing the quantity can move the order to the end of the order book queue.

`list` follows pagination and shows open orders for the selected symbol. `cancel-mine` previews cancellation of only those whose `orderLinkId` starts with `mgr-`. Add `--conditional` to `list`, `cancel` or `cancel-mine` to select linear conditional orders. Add `--live` to send an amendment or cancellation.

### Set a Bybit trailing stop or close a position {#bybit-close-position}

```sh
node --env-file=.env bybit-order-manager.mts protect --tp 53000 --sl 48000 --trailing 500

node --env-file=.env bybit-order-manager.mts close --qty 0.001
```

These two commands read your positions, so they need credentials even for a preview. `protect` calls [`setTradingStop()`](/api/classes/RestClientV5#settradingstop). `--trailing 500` sets a trailing distance of 500 USDT for BTCUSDT.

`close` sends a reduce-only market order on the opposite side of the position. Leave out `--qty` to close the entire position. Linear orders default to one-way mode, `positionIdx: 0`. In hedge mode, add `--position 1` for the long side or `--position 2` for the short side.

### Bybit order rounding and API key permissions {#bybit-order-rounding}

The program gets the price tick and quantity increments from `getInstrumentsInfo()`. It rounds buy prices down, sell prices up and quantities down, using decimal arithmetic. It then checks minimum and maximum quantities and the minimum order value, except for reduce-only linear orders, which Bybit validates itself.

Use a separate API key for each application with a strict IP whitelist. Grant only the required account-read and trading permissions for Spot or derivatives, and leave withdrawals disabled.

## Bybit orders API questions {#bybit-orders-faq}

### How do I place an order with the Bybit API in TypeScript?

Install `bybit-api`, create a `RestClientV5` with your API key and secret, and call `submitOrder()` with `category`, `symbol`, `side`, `orderType` and `qty`. Add `price` for a limit order.

### How do I place a Bybit market order in USDT?

For a Spot market buy, set `marketUnit` to `'quoteCoin'` and pass the USDT amount as `qty`. For a linear contract, specify the quantity in the base coin.

### Does cancelling a Bybit order close my position?

No. Cancelling removes the unfilled part of an order. To close a linear position, send a reduce-only order in the opposite direction.

### Can I test Bybit orders without real funds?

Yes. The order manager previews orders by default. Add `--live` to send them to Bybit Testnet, or add `--env demo --live` to use Bybit demo trading.

## Complete Bybit order manager program {#complete-bybit-order-manager}

::: details Save as bybit-order-manager.mts

<<< @/../examples/bybit-order-manager.ts

:::

[Bybit Spot API](/guides/bybit-spot-api) · [Bybit Futures API](/guides/bybit-futures-api) · [Bybit SDK overview](https://siebly.com/sdk/bybit/) · [Bybit tutorial on Siebly](https://siebly.io/sdk/bybit/javascript/tutorial) · [All 10 exchange SDKs](https://docs.siebly.com/)

## Bybit orders in trading bots and cross-exchange programs

- [Place, check and cancel crypto orders](https://docs.siebly.com/hyperliquid/guides/crypto-trading-api.html)
- [List crypto trading pairs and map symbols](https://docs.siebly.com/hyperliquid/guides/crypto-trading-pairs-api.html)
- [Build a crypto trading bot for 10 exchanges](https://docs.siebly.com/binance/guides/crypto-trading-bot-typescript.html)
- [Connect TradingView webhooks to crypto exchanges](https://docs.siebly.com/hyperliquid/guides/tradingview-webhook.html)
- [Connect TradingView webhooks to Bybit Spot and perpetuals](/guides/bybit-tradingview-webhook)
- [Build an AI crypto trading bot](https://docs.siebly.com/hyperliquid/guides/ai-crypto-trading-bot.html)

For an automated program using closed candles, see [Build a Bybit trading bot](/guides/bybit-trading-bot).
