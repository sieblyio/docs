---
title: "Hyperliquid API orders with the SDK"
description: "Place and cancel a post-only BTC perpetual order through the Hyperliquid API with the SDK, on Testnet by default, and follow order updates and fills over WebSocket."
---

# Hyperliquid API orders with the SDK {#place-and-cancel-a-testnet-order}

Place a BTC perpetual limit order with `RestClient` and cancel any remaining quantity. Run the account stream alongside these REST commands to follow order updates and fills.

The example uses separate commands to place, cancel and check an order. In a persistent application, keep the account stream connected and track orders and fills locally. Use REST reads for startup, recovery and unresolved requests rather than after every order.

This walkthrough uses [Testnet](/guides/testing-environments#testnet) by default, so the `place` command does not risk real funds. Mainnet and Testnet have separate balances and separate API wallet approvals. To place a real Mainnet order, set `HYPERLIQUID_TESTNET=false` and use a Mainnet account and API wallet.

A post-only order is rejected if it would immediately take liquidity. Once resting, it can fill before cancellation. Cancelling an order does not reverse fills or close an existing position.

Before placing orders, use the [account read example](/guides/authentication) to inspect positions. Keep account reads, order requests and subscriptions on the same network.

## Set up

Use Node.js 24, a Testnet account with test USDC and an API wallet approved for that account on Testnet. See [API wallets and account addresses](/guides/authentication#api-wallets-and-vaults) and the [Testnet faucet notes](/guides/testing-environments#coverage-and-limitations).

Install the [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) npm package:

```sh
npm install @siebly/hyperliquid-api
```

Create a private `.env` file and add it to `.gitignore`:

```dotenv
HYPERLIQUID_TESTNET=true # Set to false only for a real Mainnet order
HYPERLIQUID_ACCOUNT_ADDRESS=0x1111111111111111111111111111111111111111 # Example managed account
HYPERLIQUID_API_WALLET_KEY=0x2222222222222222222222222222222222222222222222222222222222222222 # Public example key; use your API wallet key
HYPERLIQUID_ORDER_SIZE=0.001 # BTC; illustrative size
HYPERLIQUID_LIMIT_PRICE=60000 # USD; adjust for the current market
```

The address and key above are illustrative. Use the authorized API wallet's key and the account it manages. Signing runs locally in Node.js.

Set a size in BTC and a buy price below the current BTC best bid. The example passes both values as decimal strings; the exchange applies its current [tick and lot size rules](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/tick-and-lot-size). Hyperliquid also rejects orders worth less than 10 USDC (price times size), on Testnet as well as Mainnet, so keep the order value above that minimum.

## Save the example

Save the following as `orders.mts`. Node.js 24 runs this TypeScript file directly.

<<< @/../examples/first-order.ts

## Place the order

Start the [account order stream](/guides/private-streams) in another terminal for the same account, using the same `.env` file so it follows the same network. Wait for the server subscription acknowledgements for `orderUpdates` and `userFills`. Keep it running while you try the commands; the demonstration stops after 60 seconds.

```sh
node --env-file=.env orders.mts place
```

The script submits one order and prints its exchange-assigned numeric ID. Save the printed `HYPERLIQUID_ORDER_ID` line in `.env` for the following commands, for example:

```dotenv
HYPERLIQUID_ORDER_ID=123456789 # Use the ID returned by your order
```

`postOnly: true` selects the exchange's ALO order type. A successful response contains an individual result: `resting`, `filled` or `error`. The script checks that result rather than treating a fulfilled request as proof of acceptance.

Follow matching `orderUpdates` and `userFills` events as the order changes. The submission response can contain useful immediate results, while the stream continues to report later changes.

## Canonical decimal strings for price and size {#canonical-decimal-strings}

Hyperliquid announced on 5 December 2026 that, on the next network upgrade, "order price and size fields will only accept the canonical representation of the decimal strings", giving `"11.11"` as valid and `"0011.11"` and `"11.110"` as not valid ([announcement](https://t.me/hyperliquid_api/409)). A canonical decimal string has no trailing zeros after the decimal point, no leading zeros and no exponent.

The SDK writes order prices, sizes and trigger prices in canonical form before signing, so you can pass values with trailing zeros and leave the formatting to it:

| You pass | The SDK sends |
| --- | --- |
| `"1.50"` | `"1.5"` |
| `"0.10000"` | `"0.1"` |
| `"100.0"` | `"100"` |
| `"46750.50"` | `"46750.5"` |

Pass prices and sizes as strings in plain decimal notation. Exponent form (`"1e-5"`), leading zeros (`"0011.11"`), a leading decimal point (`".5"`) and a trailing decimal point with no digits after it (`"1."`) are rejected before signing with `Invalid decimal string`. Write them as `"0.00001"`, `"11.11"`, `"0.5"` and `"1"`.

Example output from `submitLimitOrder` on SDK 1.0.5:

```text
price input         size input    p sent        s sent
"1.50"              "0.10000"     1.5           0.1
"100.0"             "1.0"         100           1
"46750.50"          "0.00100"     46750.5       0.001
```

The [SDK migration guide for canonical decimal strings](https://blog.siebly.io/hyperliquid-canonical-decimal-strings-order-price-size-sdk/) covers more cases and a migration checklist.

## Cancel remaining quantity {#query-and-cancel}

If the order still has open quantity, request cancellation:

```sh
node --env-file=.env orders.mts cancel
```

Watch the stream for the resulting order update or fill. Cancellation can race with execution, so the final status may be `filled`. The command does not query REST before or after cancelling.

## Recover an interrupted request

A timeout can occur after the exchange accepts a request. Check matching `orderUpdates` and `userFills` events first. If the outcome is still unclear, use the one-shot status command:

```sh
node --env-file=.env orders.mts status
```

This calls [`getOrderStatus()`](/api/classes/RestClient#getorderstatus) with the saved ID and account address, without a signing key. Use it for diagnosis or recovery, not after every submission. If no ID is available, inspect the account's open orders, order history and fills to resolve the outcome before resubmitting. The example does not retry writes.

`unknownOid` means no order was found for that account and ID. Check order and fill history to resolve an uncertain submission. Closing the script or a WebSocket does not cancel an open order.

[Account order updates](/guides/private-streams) · [Order results](/guides/errors#order-results) · [Production usage](/guides/production)
