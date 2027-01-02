---
title: "Hyperliquid API orders in TypeScript & JavaScript"
description: "Hyperliquid trading API guide for TypeScript and JavaScript: limit, market, bracket, take profit, stop loss, batch orders, modifications, cancellations and positions across perpetuals, Spot and HIP-3."
faq:
  - q: "How do I place a take profit and stop loss order with the Hyperliquid API?"
    a: "Use submitOrder with grouping set to normalTpsl. Send the entry order followed by reduce-only take-profit and stop-loss trigger orders on the opposite side. The bracket command in this guide builds and validates all three orders."
  - q: "Can I use the Hyperliquid API to modify an existing order?"
    a: "Yes. Call modifyOrder with the exchange order ID or client order ID and the complete replacement order. The exchange may assign a new order ID, so use the returned response and account stream to update local state."
  - q: "How do I cancel all open orders on Hyperliquid?"
    a: "Read the account's frontend open orders and pass their order IDs and markets to cancelOrders. Query each HIP-3 DEX separately. The cancel-all command previews the matching orders and sends cancellations only with --execute."
  - q: "Does the Hyperliquid API support Spot and HIP-3 orders?"
    a: "Yes. The SDK resolves Spot pairs such as PURR/USDC and HIP-3 markets at runtime. Use the same order manager with the appropriate --symbol value."
  - q: "Can I read Hyperliquid orders and positions without a private key?"
    a: "Yes. Account information on Hyperliquid is public. Set the account address to read orders, positions, balances and fills. A signing key is required only when sending actions."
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

To run these order calls from an automated strategy, see [Build a Hyperliquid trading bot in TypeScript](/guides/trading-bot).

To place, check and cancel orders on Hyperliquid and nine other exchanges with one program, see the [crypto trading API guide](/guides/crypto-trading-api).

## Manage the full Hyperliquid order lifecycle {#hyperliquid-order-manager}

The [@siebly/hyperliquid-api](https://www.npmjs.com/package/@siebly/hyperliquid-api) SDK also supports bracket orders, batch submissions, modifications, leverage changes and position closing. Save the complete program at the end of this section as `hyperliquid-order-manager.mts` to run it as a command-line order manager, or import its `HyperliquidOrderManager` class into your own application.

The manager uses Testnet by default. Every command that changes an account prints a preview and sends nothing unless you add `--execute`. Previews of new orders and the `rules` command need no account details. Account reads need only `HYPERLIQUID_ACCOUNT_ADDRESS`. Add `HYPERLIQUID_API_WALLET_KEY` to your private `.env` file only when sending signed actions.

Use a dedicated API wallet for this application rather than the account owner's private key, so the signer can trade without withdrawal permissions. Restrict access to the server that stores the key. Where you use API keys, apply strict IP whitelists and the minimum permissions required. Set `HYPERLIQUID_VAULT_ADDRESS` to trade for a vault or subaccount; the API wallet must be authorised for it. Set `HYPERLIQUID_MAX_ORDER_VALUE` to cap the combined value of non-reduce-only orders in a single submission.

```dotenv
HYPERLIQUID_TESTNET=true
HYPERLIQUID_ACCOUNT_ADDRESS=0x1111111111111111111111111111111111111111
HYPERLIQUID_MAX_ORDER_VALUE=500
HYPERLIQUID_ORDER_JOURNAL=hyperliquid-orders.jsonl
```

### Check market precision

```sh
node --env-file=.env hyperliquid-order-manager.mts rules --symbol BTC
node --env-file=.env hyperliquid-order-manager.mts rules --symbol PURR/USDC
```

The `rules` command returns the asset ID, size precision, price precision and current mid price. Use `BTC` for a perpetual, a pair such as `PURR/USDC` for Spot, or a DEX-prefixed market for HIP-3. The manager rejects delisted perpetual markets.

### Place limit and market orders

```sh
node --env-file=.env hyperliquid-order-manager.mts limit --symbol BTC --side buy --price 40000 --size 0.001 --tif Alo
node --env-file=.env hyperliquid-order-manager.mts market --symbol BTC --side buy --size 0.001
```

Replace the example prices and sizes with values appropriate to the current market. Run the same command with `--execute` to submit it.

| Option | Behaviour |
| --- | --- |
| `--tif Gtc` | Good til cancelled. The default for limit orders; fills immediately available liquidity and rests the remainder. |
| `--tif Alo` | Post-only. Cancelled if the order would immediately match. |
| `--tif Ioc` | Immediate or cancel. Fills what it can and cancels the remainder. |
| `--reduce-only` | Only reduces an existing perpetual position. Do not use this flag for Spot. |

A market order is sent as an IOC limit order with a price 1% beyond the current mid price, rounded so that the limit stays within that boundary. It can fill partially.

### Attach take profit and stop loss

```sh
node --env-file=.env hyperliquid-order-manager.mts bracket --symbol BTC --side buy --price 46000 --size 0.001 --tp 50000 --sl 44000
```

The bracket sends an entry and two opposite-side, reduce-only market trigger orders in one request with `grouping: "normalTpsl"`. Add `--market` and omit `--price` for a market entry. For a short entry, put the take profit below the entry and the stop loss above it. The final fill price of a market trigger can differ from its trigger price.

To add exit orders to an existing position:

```sh
node --env-file=.env hyperliquid-order-manager.mts protect --symbol BTC --tp 55000 --sl 40000
node --env-file=.env hyperliquid-order-manager.mts trailing --symbol BTC --retracement 1.5
```

`protect` creates independent reduce-only trigger orders for the current position size. If one exit fills completely, cancel the other remaining exit if it is still open. `trailing` adds a reduce-only trailing stop; here it follows the price at a distance of 1.5%.

### Submit scaled orders and batches

```sh
node --env-file=.env hyperliquid-order-manager.mts scaled --symbol BTC --side buy --from 40000 --to 42000 --count 5 --size 0.001 --tif Alo
```

This creates five post-only orders spread evenly between the two prices. `--size` is the size of each order. Without `--tif`, scaled orders use GTC.

For different markets in one request, save orders as JSON in `batch.json` (up to 20 orders):

```json
[
  { "symbol": "BTC", "side": "buy", "price": "40000", "size": "0.001", "timeInForce": "Alo" },
  { "symbol": "ETH", "side": "buy", "price": "1200", "size": "0.02", "timeInForce": "Gtc" }
]
```

```sh
node --env-file=.env hyperliquid-order-manager.mts batch --file batch.json
```

The manager validates every order before sending the batch. The exchange returns a separate result for each order, and one order can be rejected while others are accepted. The command exits with a non-zero status if any result contains an error.

### Read positions, open orders and fills

```sh
node --env-file=.env hyperliquid-order-manager.mts account
node --env-file=.env hyperliquid-order-manager.mts open --symbol BTC
node --env-file=.env hyperliquid-order-manager.mts status --id 0x1234567890abcdef1234567890abcdef
node --env-file=.env hyperliquid-order-manager.mts history --format csv > order-history.csv
node --env-file=.env hyperliquid-order-manager.mts fills --format json > fills.json
```

`--id` accepts either the numeric exchange order ID or a client order ID. Open-order queries read the default perpetual DEX and Spot markets. Pass `--dex xyz` or a HIP-3 `--symbol` to read another DEX. Order history and fills exports return the recent records provided by Hyperliquid. Use the [WebSocket account stream](/guides/private-streams) to receive ongoing updates.

### Modify and cancel orders

```sh
node --env-file=.env hyperliquid-order-manager.mts modify --id 123456789 --price 41000
node --env-file=.env hyperliquid-order-manager.mts cancel --id 123456789
node --env-file=.env hyperliquid-order-manager.mts cancel-all --symbol BTC
node --env-file=.env hyperliquid-order-manager.mts cancel-all --dex xyz
```

A modification preserves the side, time in force and reduce-only setting of a resting limit order. Unless you supply `--size`, it uses the remaining size. Modifying an order can lose its place in the order book queue.

`cancel-all` without filters cancels open orders on the default DEX and Spot markets, including stop-loss and take-profit orders. It sends cancellations in batches and does not close positions. Check the preview before adding `--execute`.

### Set leverage and close a position

```sh
node --env-file=.env hyperliquid-order-manager.mts leverage --symbol BTC --leverage 2 --margin isolated
node --env-file=.env hyperliquid-order-manager.mts close --symbol BTC --size 0.001
node --env-file=.env hyperliquid-order-manager.mts close --symbol BTC
```

`close` reads the current position and sends a reduce-only IOC order in the opposite direction. Omit `--size` to close the whole position.

### Schedule cancellation if your application stops

```sh
node --env-file=.env hyperliquid-order-manager.mts schedule-cancel --seconds 60
node --env-file=.env hyperliquid-order-manager.mts schedule-cancel --clear
```

This sets a deadline after which Hyperliquid cancels open orders. A running application can renew the deadline, and can clear it when shutting down normally. Hyperliquid limits the number of times this scheduled cancellation can trigger each day. This command accepts deadlines from 10 seconds to 24 hours.

### Recover orders with the local journal

Before sending a signed action, the manager writes the request and its client order IDs to `hyperliquid-orders.jsonl`. It then records the response or error. You can supply your own client order ID with `--cloid` when placing a single order. Add the journal to `.gitignore`.

This program never retries writes automatically. If a request times out, look up the saved client order ID with `status` and check fills before deciding whether to submit again. Stopping this command does not cancel resting orders.

### Reuse the order manager

Import `HyperliquidOrderManager` from the saved file. Its public methods use the same request types as the SDK, including `OrderWireInput` and `SubmitOrderRequest`. Calling a write method with `false` as its execution argument returns a preview. Importing the file does not run the command-line interface.

To read Mainnet rules, set the network variable:

```sh
HYPERLIQUID_TESTNET=false node --env-file=.env hyperliquid-order-manager.mts rules --symbol BTC
```

Node.js gives precedence to variables already set in the environment over values loaded from `.env`. Mainnet uses real funds and requires the Mainnet account and its approved API wallet.

### Complete Hyperliquid order management program

<<< @/../examples/hyperliquid-order-manager.ts

## Hyperliquid orders in trading bots and cross-exchange programs

- [List crypto trading pairs and map symbols](/guides/crypto-trading-pairs-api)
- [Build a crypto trading bot for 10 exchanges](https://docs.siebly.com/binance/guides/crypto-trading-bot-typescript.html)
- [Connect TradingView webhooks to crypto exchanges](/guides/tradingview-webhook)
- [Build an AI crypto trading bot](/guides/ai-crypto-trading-bot)

- [Siebly Hyperliquid SDK tutorial](https://siebly.io/sdk/hyperliquid/javascript/tutorial)
- [Siebly](https://siebly.com/)
- [Hyperliquid API reference](https://docs.siebly.com/hyperliquid/)

## Frequently asked questions

### How do I place a take profit and stop loss order with the Hyperliquid API?

Use submitOrder with grouping set to normalTpsl. Send the entry order followed by reduce-only take-profit and stop-loss trigger orders on the opposite side. The bracket command in this guide builds and validates all three orders.

### Can I use the Hyperliquid API to modify an existing order?

Yes. Call modifyOrder with the exchange order ID or client order ID and the complete replacement order. The exchange may assign a new order ID, so use the returned response and account stream to update local state.

### How do I cancel all open orders on Hyperliquid?

Read the account's frontend open orders and pass their order IDs and markets to cancelOrders. Query each HIP-3 DEX separately. The cancel-all command previews the matching orders and sends cancellations only with --execute.

### Does the Hyperliquid API support Spot and HIP-3 orders?

Yes. The SDK resolves Spot pairs such as PURR/USDC and HIP-3 markets at runtime. Use the same order manager with the appropriate --symbol value.

### Can I read Hyperliquid orders and positions without a private key?

Yes. Account information on Hyperliquid is public. Set the account address to read orders, positions, balances and fills. A signing key is required only when sending actions.

## Hyperliquid Trailing Stop API guide {#hyperliquid-trailing-stop-api}

See the [Hyperliquid Trailing Stop API guide](/guides/hyperliquid-trailing-stop-api).

Before placing live orders, follow the [Hyperliquid SDK Testnet order example](https://docs.siebly.com/hyperliquid/#hyperliquid-testnet-order).
