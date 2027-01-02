---
title: "Build a Bitget trading bot in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Build a Bitget Spot trading bot in TypeScript with bitget-api. Backtest moving average crossovers, preview orders for several pairs, run on Bitget demo trading and monitor orders in a local dashboard."
faq:
  - q: "Can I build a Bitget trading bot with TypeScript?"
    a: "Yes. The bitget-api SDK provides typed REST methods for Bitget candles, tickers, balances and orders. This guide combines them into a Spot bot for a Unified Trading Account."
  - q: "Can I test a Bitget trading bot without real money?"
    a: "Yes. Run backtest on historical candles or use the default preview mode. Add --demo --execute with Bitget demo API credentials to place orders in Bitget demo trading."
  - q: "Does stopping the Bitget trading bot cancel its orders?"
    a: "Stopping the program does not cancel orders. This bot sends immediate-or-cancel limit orders. If an order remains unresolved, inspect it with status and use cancel to cancel orders saved by this bot."
  - q: "Does this Bitget trading bot work with Classic accounts?"
    a: "This program uses the V3 API for Bitget Unified Trading Accounts. Classic accounts need the RestClientV2 order methods."
---

# Bitget trading bot in TypeScript {#bitget-trading-bot}

Build a Bitget Spot trading bot with the [bitget-api](https://www.npmjs.com/package/bitget-api) SDK from [Siebly](https://siebly.io/). The [complete program](#complete-program) watches closed candles for up to five pairs, buys when a short moving average crosses above a longer one, and sells the quantity bought by the bot when the averages cross in the opposite direction.

The bot starts in preview mode. You can backtest it, preview orders, send orders to Bitget demo trading or send them to production. It uses the V3 API for Bitget Unified Trading Accounts.

## Install and backtest the Bitget trading bot {#install}

Use Node.js 24 or later.

```sh
npm install bitget-api
```

Save the complete program as `bitget-trading-bot.mts`. The following commands need no API key:

```sh
node bitget-trading-bot.mts backtest --symbols BTCUSDT,ETHUSDT
node bitget-trading-bot.mts backtest --symbols BTCUSDT --interval 15m --fast 3 --slow 10
```

The backtest reads the latest 100 candles for each pair and removes the candle that is still open. A signal calculated at the close of one candle is applied at the opening price of the next candle. Each pair starts with its own simulated cash, equal to `--value` multiplied by `--max-orders`.

The simulation excludes trading costs, spread and slippage, and does not round orders to exchange increments. Use it to check how the signal behaves. Change the intervals and moving average lengths to compare results.

<<< @/../examples/bitget-trading-bot.ts#backtest

## How the Bitget bot calculates signals {#signals}

<<< @/../examples/bitget-trading-bot.ts#signals

The default short and long averages use 5 and 20 hourly candles. The bot ignores unfinished candles and stops if the candle history is stale or contains a gap in the period used for the calculation.

| Option | Default | Description |
| --- | --- | --- |
| `--symbols` | `BTCUSDT` | One to five Spot pairs quoted in USDT, separated by commas |
| `--interval` | `1h` | `1m`, `5m`, `15m`, `1h`, `4h` or `1d` |
| `--fast`, `--slow` | `5`, `20` | Moving average lengths; fast must be smaller than slow |
| `--value` | `20` | Target buy value in USDT |
| `--max-orders` | `10` | Maximum saved orders across buys and sells for this state file |
| `--deviation` | `0.1` | Percentage added to the best ask for buys or subtracted from the best bid for sells, up to 2 |
| `--poll` | `30` | Seconds to wait between checks in continuous mode |

The order limit includes sell orders. Choose a limit that leaves room for the bot to sell anything it buys.

## Preview Bitget trading bot orders {#preview}

```sh
node bitget-trading-bot.mts once --symbols BTCUSDT,ETHUSDT
node bitget-trading-bot.mts run --symbols BTCUSDT,ETHUSDT --serve
```

`once` checks each pair and exits. `run` repeats the check until you press Ctrl+C. With `--serve`, open `http://127.0.0.1:8790` to see the latest signals and saved orders. The dashboard is read-only and listens on localhost.

Most checks show `hold`, because a crossover occurs only when the two averages change position relative to each other. On a buy or sell signal, the bot reads the current best bid and ask and rounds the order to the pair's price and quantity increments. It skips orders below the pair's minimum size or value.

<<< @/../examples/bitget-trading-bot.ts#orders

## Configure a Bitget API key for the trading bot {#api-key}

Create a Bitget API key for a Unified Trading Account. Enable a strict IP whitelist and grant only the minimum permissions needed: read and Spot trading. Do not enable withdrawal permission. Keep the credentials in a private `.env` file excluded from version control.

For demo trading:

```dotenv
BITGET_DEMO_API_KEY=your_demo_api_key
BITGET_DEMO_API_SECRET=your_demo_api_secret
BITGET_DEMO_API_PASSPHRASE=your_demo_api_passphrase
```

For production, use separate credentials:

```dotenv
BITGET_API_KEY=your_api_key
BITGET_API_SECRET=your_api_secret
BITGET_API_PASSPHRASE=your_api_passphrase
```

## Run the Bitget trading bot on demo or production {#live}

```sh
node --env-file=.env bitget-trading-bot.mts run --symbols BTCUSDT,ETHUSDT --demo --execute --serve
```

The `--demo` option applies to both market data and orders. Add `--execute` to send orders. Without it, demo mode also only previews orders.

To use real funds, run the same command without `--demo`:

```sh
node --env-file=.env bitget-trading-bot.mts run --symbols BTCUSDT --value 20 --max-orders 10 --execute --serve
```

| Mode | Options | Behaviour |
| --- | --- | --- |
| Preview | None | Reads public production data and prints proposed orders |
| Demo preview | `--demo` | Reads public demo data and prints proposed orders |
| Demo orders | `--demo --execute` | Sends orders using demo credentials |
| Production orders | `--execute` | Sends orders using production credentials |

Every order is an immediate-or-cancel limit order. Any part that cannot fill within the limit price is cancelled by Bitget. The bot reserves an additional 0.5% of the buy value when checking the available USDT balance, and it disables automatic borrowing. It sells only the remaining quantity recorded from its own fills, limited by the account's available balance.

## Check, recover and cancel Bitget bot orders {#recovery}

The bot saves each order and its client order ID before sending it. Demo and production use different state files by default: `bitget-bot-demo.json` and `bitget-bot-production.json`. A lock file prevents two processes from using the same state file.

```sh
node --env-file=.env bitget-trading-bot.mts status --symbols BTCUSDT,ETHUSDT --demo
node --env-file=.env bitget-trading-bot.mts cancel --symbols BTCUSDT,ETHUSDT --demo
node --env-file=.env bitget-trading-bot.mts cancel --symbols BTCUSDT,ETHUSDT --demo --execute
```

Use the same symbols and interval settings as the running bot. Stop the bot before running these commands, because they read and update the same state file.

On restart, the bot checks unresolved orders and does not process a candle twice. If an order request times out or its status remains unknown, the bot stops without sending a replacement. Look up the client order ID in Bitget if the status command cannot find it. Cancelling affects only unresolved orders recorded in that state file.

If the process was terminated without shutting down cleanly, confirm that it is no longer running before deleting the `.lock` file. Keep the state file while the bot holds assets, because it records the quantity available for the bot to sell.

## Frequently asked questions {#faq}

### Can I build a Bitget trading bot with TypeScript?

Yes. The bitget-api SDK provides typed REST methods for Bitget candles, tickers, balances and orders. This guide combines them into a Spot bot for a Unified Trading Account.

### Can I test a Bitget trading bot without real money?

Yes. Run backtest on historical candles or use the default preview mode. Add `--demo --execute` with Bitget demo API credentials to place orders in Bitget demo trading.

### Does stopping the Bitget trading bot cancel its orders?

Stopping the program does not cancel orders. This bot sends immediate-or-cancel limit orders. If an order remains unresolved, inspect it with status and use cancel to cancel orders saved by this bot.

### Does this Bitget trading bot work with Classic accounts?

This program uses the V3 API for Bitget Unified Trading Accounts. Classic accounts need the RestClientV2 order methods.

## Complete Bitget trading bot program {#complete-program}

<<< @/../examples/bitget-trading-bot.ts

## Related Bitget trading guides {#next-steps}

- [Bitget Spot API in TypeScript](/guides/bitget-spot-api)
- [Bitget Futures API in TypeScript](/guides/bitget-futures-api)
- [Bitget demo trading](/guides/testing-environments)
- [Handle Bitget API errors](/guides/errors)
- [Hyperliquid trading bot](https://docs.siebly.com/hyperliquid/guides/trading-bot.html)
- [Bitget SDK overview on Siebly.com](https://siebly.com/sdk/bitget/)
