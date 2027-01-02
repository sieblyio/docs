---
title: "Build a Kraken trading bot in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Build a Kraken Spot trading bot in Node.js and TypeScript. Watch WebSocket prices, validate limit orders, check balances, save order IDs and cancel the bot's orders."
faq:
  - q: "Can I build a Kraken trading bot with TypeScript?"
    a: "Yes. The @siebly/kraken-api SDK provides a REST client for Kraken Spot orders and balances and a WebSocket client for live market data."
  - q: "Does Kraken have a testnet for trading bots?"
    a: "Kraken Spot has no public testnet. Use the preview or watch mode with public prices, or send authenticated orders with validate set to true."
  - q: "Does stopping the Kraken trading bot cancel its orders?"
    a: "No. Submitted orders remain on Kraken until they fill or are cancelled. Stop the bot and run the cancel command to cancel the orders saved in its state file."
---

# Kraken trading bot in TypeScript {#kraken-trading-bot}

Build a Kraken Spot trading bot with the [`@siebly/kraken-api`](https://www.npmjs.com/package/@siebly/kraken-api) SDK from [Siebly](https://siebly.io/). The [complete program](#complete-kraken-bot-program) reads up to 10 buy and sell instructions from a JSON file, waits for matching prices on Kraken's WebSocket and places one post-only limit order for each instruction.

Kraken Spot has no public testnet. Start with `preview` or `watch`, which use public market data and send no orders.

## Install and preview Kraken bot orders {#install}

Use Node.js 24 or later.

```sh
mkdir kraken-trading-bot
cd kraken-trading-bot
npm install @siebly/kraken-api
```

Save the complete program as `kraken-trading-bot.mts`. Without a file, the preview shows a small BTC order against USD:

```sh
node kraken-trading-bot.mts preview
```

The preview prints the calculated price, volume and order value for each instruction, together with the current bid and ask and whether its price condition is met.

The program calls `getAssetPairs()` to check that each pair is online. It rounds volume down using `lot_decimals` and rounds prices to the pair's `tick_size`: buy prices down and sell prices up. It then checks `ordermin`, `costmin` and the maximum value per order. The default maximum is 100 units of each pair's quote currency, such as 100 USD.

## Define Kraken buy and sell conditions {#conditions}

Create `orders.json`:

```json
[
  {
    "pair": "XBTUSD",
    "side": "buy",
    "volume": 0.0001,
    "triggerPrice": 50000
  },
  {
    "pair": "ETHUSD",
    "side": "sell",
    "volume": 0.003,
    "triggerPrice": 2000
  }
]
```

| Field | Meaning |
| --- | --- |
| `pair` | Kraken REST pair, for example `XBTUSD` or `ETHUSD`. Kraken uses XBT for Bitcoin in these names. |
| `side` | `buy` or `sell`. |
| `volume` | Amount of the base currency, so `0.0001` is 0.0001 BTC for `XBTUSD`. |
| `triggerPrice` | Optional. A buy waits until the best ask is at or below this price. A sell waits until the best bid is at or above it. Omit it to trigger on the first price update. |

Each triggered order is a post-only limit order with `oflags: 'post'`. A buy is priced at the current best bid and a sell at the current best ask. If the order would immediately match another order, Kraken cancels it. A triggered instruction is attempted only once.

Watch the same conditions without placing orders:

```sh
node kraken-trading-bot.mts watch --file orders.json --seconds 120
```

The WebSocket v2 ticker channel uses names such as `BTC/USD`. The program converts the REST `wsname` values for Bitcoin and Dogecoin and subscribes once to all required symbols.

## Configure a Kraken API key for the bot {#api-key}

Create a Kraken Spot API key with permission to query funds, query open and closed orders, and create, modify and cancel orders. Leave withdrawal and transfer permissions disabled. Restrict the key to a strict IP whitelist containing only the server's IP address, and keep the key on that server.

Add the credentials to `.env` and exclude that file from Git:

```dotenv
KRAKEN_API_KEY=your-kraken-api-key
KRAKEN_API_SECRET=your-kraken-api-secret
```

Validate the instructions with Kraken:

```sh
node --env-file=.env kraken-trading-bot.mts validate --file orders.json
```

`validate` sends each order with `validate: true` at the current REST quote, regardless of `triggerPrice`. Kraken checks the request without placing the order. The program also totals the required funds by asset before validating. It reads `getExtendedBalance()` and calculates available funds as `balance + credit - credit_used - hold_trade`. Leave additional funds to cover the trading costs deducted by Kraken, which are excluded from this calculation.

## Run the Kraken trading bot with live orders {#live}

The following command places real orders on Kraken Spot:

```sh
node --env-file=.env kraken-trading-bot.mts live --file orders.json --seconds 300 --max-value 50 --state kraken-bot-state.json
```

For every triggered instruction, the bot checks the current balance again and rebuilds the order from the latest quote. Quotes older than 10 seconds are skipped, and a WebSocket reconnection clears stored quotes. Orders are processed sequentially so private requests using the same key do not overlap.

Before sending an order, the bot writes its random `cl_ord_id` to `kraken-bot-state.json`. After Kraken accepts it, the file also stores the exchange order ID. The bot does not resend an order after an error. A lock file prevents two live processes from using the same state file, and an existing state file prevents accidentally repeating a previous run.

The bot stops after the number of seconds given by `--seconds`, when all instructions have triggered, or when you press Ctrl+C. The allowed duration is 1 to 3600 seconds.

## Check and cancel Kraken bot orders {#cancel}

After the bot stops:

```sh
node --env-file=.env kraken-trading-bot.mts status --state kraken-bot-state.json
node --env-file=.env kraken-trading-bot.mts cancel --state kraken-bot-state.json
```

Stopping the process leaves submitted orders on Kraken. The price conditions in `orders.json` are also monitored only while the process is running.

Both commands refresh saved orders. If a submission timed out before the bot received an order ID, `status` searches open and closed orders for the saved `cl_ord_id`. If Kraken still returns no matching order, check the account directly on Kraken before starting another run.

`cancel` cancels only the unfinished orders recorded in that state file. An order can fill while cancellation is in progress, so the command reads the final status afterwards. To start a new run, choose a different `--state` filename after resolving any uncertain orders. If the process was forcibly killed and left a `.lock` file, confirm that no bot process is running before removing the lock.

## Choose a Kraken trading bot mode {#modes}

| Mode | Credentials | Behaviour |
| --- | --- | --- |
| `preview` | None | Builds orders from current REST prices. |
| `watch` | None | Waits for WebSocket price conditions and prints the proposed orders. |
| `validate` | API key | Checks balances and asks Kraken to validate the current orders. |
| `live` | API key | Places real orders when WebSocket prices meet the conditions. |
| `status` | API key | Updates saved order statuses and filled volumes. |
| `cancel` | API key | Cancels unfinished orders recorded by the bot. |

To receive fills as they happen, subscribe to the [Kraken private account stream](/guides/private-streams). For other order types, including stop-loss orders, see [Kraken Spot API orders](/guides/kraken-spot-api#orders).

## Frequently asked questions {#faq}

### Can I build a Kraken trading bot with TypeScript?

Yes. The `@siebly/kraken-api` SDK provides a REST client for Kraken Spot orders and balances and a WebSocket client for live market data.

### Does Kraken have a testnet for trading bots?

Kraken Spot has no public testnet. Use the preview or watch mode with public prices, or send authenticated orders with `validate` set to true.

### Does stopping the Kraken trading bot cancel its orders?

No. Submitted orders remain on Kraken until they fill or are cancelled. Stop the bot and run the `cancel` command to cancel the orders saved in its state file.

## Complete Kraken trading bot program {#complete-kraken-bot-program}

<<< @/../examples/kraken-trading-bot.ts

## Related Kraken guides {#next-steps}

- [Kraken API in Node.js](/guides/kraken-api-nodejs)
- [Kraken trading accounts and authentication](https://docs.siebly.com/kraken/guides/authentication.html)
- [Crypto trading bot for 10 exchanges](https://docs.siebly.com/binance/guides/crypto-trading-bot-typescript.html)
- [Siebly exchange SDKs](https://siebly.com/)
