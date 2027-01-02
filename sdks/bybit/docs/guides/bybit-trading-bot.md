---
title: "Build a Bybit trading bot in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Build a Bybit V5 trading bot for Spot and USDT perpetual futures in Node.js and TypeScript. Backtest candles, paper trade, stream WebSocket updates and place long or short orders on Testnet, demo or Mainnet."
faq:
  - q: "Can I build a Bybit trading bot with TypeScript?"
    a: "Yes. The bybit-api package provides RestClientV5 for candles, balances and orders, and WebsocketClient for live candle and order updates."
  - q: "Does this Bybit trading bot support futures?"
    a: "It supports Bybit Spot and USDT linear perpetual futures. Use --category linear --short to allow short positions on perpetuals in one-way position mode."
  - q: "Can I test a Bybit trading bot without real money?"
    a: "Yes. Backtest historical candles or use paper mode with live public prices. To send simulated exchange orders, use --env testnet or --env demo with credentials for that environment."
  - q: "Does stopping the Bybit bot close its position?"
    a: "No. Stopping the process closes its WebSocket connections and leaves the position open. Run the close command with the same settings to close the saved position."
---

# Bybit trading bot in TypeScript {#bybit-trading-bot}

Build a Bybit trading bot with the [`bybit-api`](https://www.npmjs.com/package/bybit-api) SDK from [Siebly](https://siebly.io/). The [complete program](#complete-program) trades one USDT Spot pair or USDT linear perpetual through Bybit V5. It can backtest historical candles, paper trade at current prices, or send orders when a WebSocket message confirms that a candle has closed.

## Install and read the current Bybit signal {#install}

Use Node.js 24 or later.

```sh
mkdir bybit-trading-bot
cd bybit-trading-bot
npm install bybit-api
```

Save the complete program as `bybit-trading-bot.mts`.

```sh
node bybit-trading-bot.mts signal
node bybit-trading-bot.mts signal --category linear --short --interval 60
```

These commands use public Mainnet data and need no API key. The default symbol is `BTCUSDT` and the default interval is 15 minutes. The program discards the candle that is still open.

## Choose a Bybit trading rule {#rules}

| Rule | How the bot chooses a position |
| --- | --- |
| `--rule ma` | Opens a long position when the fast simple moving average is above the slow one. When the fast average falls below the slow one, Spot closes its holding. A linear perpetual also closes, or opens a short position if `--short` is set. |
| `--rule breakout` | Opens a long position when a candle closes above the highest high of the previous `slow` candles. A close below the lowest low closes the long position, or opens a short position on a linear perpetual with `--short`. |

The default `--fast` is 10 candles and `--slow` is 30. The moving-average rule follows the current relationship between the averages, including when you start the bot after a crossover. The program holds its current position until the target changes or a stop is reached.

<<< @/../examples/bybit-trading-bot.ts#signals

## Backtest the Bybit bot {#backtest}

```sh
node bybit-trading-bot.mts backtest --candles 2000 --csv bybit-backtest.csv

node bybit-trading-bot.mts backtest --category linear --short --rule breakout \
  --interval 60 --candles 3000 --cost 5.5 --slippage 5
```

The program downloads up to 1,000 candles per request and continues backwards to collect the requested number. The initial candles provide the history needed by the rule. The simulation changes positions at each candle's opening price, using the signal from the previous closed candle. Any remaining position is closed at the final closing price.

The default starting balance is 1,000 USDT, and each entry is worth at most 100 USDT. `--cost` and `--slippage` are in basis points per fill; both default to 10. Set the cost to match your account's trading rate. Funding payments on perpetual contracts, exchange quantity rounding and minimum order values are excluded from the simulation.

<<< @/../examples/bybit-trading-bot.ts#simulation

## Paper trade with live Bybit prices {#paper}

```sh
node bybit-trading-bot.mts paper --initial --seconds 3600
node bybit-trading-bot.mts paper --category linear --short --initial
```

Paper trading subscribes to the public `kline` WebSocket topic. By default, the program waits for the next closed candle. Add `--initial` to act on the latest closed candle as soon as it starts. The simulated account is saved to a JSON file, and restarting with the same settings resumes it without repeating a processed candle.

## Run the bot on Bybit Testnet or demo trading {#testnet}

Create separate credentials for [Bybit Testnet or demo trading](/guides/testing-environments). Enable reading and the Spot or contract trading permissions the bot needs. Leave withdrawals and transfers disabled, set a strict IP whitelist containing only the bot server's addresses, and store the key outside source files.

Save the credentials in `.env` and add that file to `.gitignore`:

```dotenv
BYBIT_API_KEY=your-testnet-key
BYBIT_API_SECRET=your-testnet-secret
```

Preview the order without sending it:

```sh
node --env-file=.env bybit-trading-bot.mts trade --env testnet --category linear --short --initial --seconds 30
```

`trade` prints the proposed order and sends nothing unless you add `--execute`. To send the order to Testnet:

```sh
node --env-file=.env bybit-trading-bot.mts trade --env testnet --category linear --short \
  --initial --value 100 --stop 2 --max-orders 10 --execute
```

For demo trading, load your demo credentials and replace `--env testnet` with `--env demo`.

| Option | Default | Purpose |
| --- | --- | --- |
| `--value` | `100` | Entry value in USDT. Quantity is rounded down to the symbol's quantity step. |
| `--stop` | `2` | Stop distance as a percentage of the entry price. |
| `--slippage` | `10` | Difference allowed between the current bid or ask and the order limit, in basis points. |
| `--max-orders` | `20` | Maximum number of entry attempts saved in the state file. Closing orders remain possible after this limit. |
| `--seconds` | `3600` | Time before the process stops. |
| `--state` | Generated file name | Location of the state file. |

Before trading linear contracts, set the symbol to one-way position mode and use a symbol without an existing manual position. The bot refuses to run if the exchange position differs from its saved state. It uses the leverage already configured on Bybit.

## How the bot sends Bybit orders {#orders}

The bot sends immediate-or-cancel limit orders. A buy limit is based on the best ask and a sell limit on the best bid, adjusted by `--slippage`. Bybit fills the available quantity within that limit and cancels the remainder. The saved position records the quantity actually filled. If an entry is only partly filled, the bot keeps that smaller position until its next exit.

Linear entries include a stop-loss order triggered by the mark price. The bot also checks its stop at each closed candle. For Spot, the stop is checked only when the running bot receives a closed candle, so a price can move further between those checks. After a stop, the bot waits for the signal to change before entering again.

To reverse a linear position, the bot first sends a reduce-only order. It opens the opposite position only if the previous position is fully closed.

## Recover and close Bybit bot positions {#recovery}

The program saves the client order ID before sending an order. If the response is lost, it does not send the order again automatically.

<<< @/../examples/bybit-trading-bot.ts#recovery

Use the same environment, category, symbol, interval and rule options for every command that reads the same state file:

```sh
node --env-file=.env bybit-trading-bot.mts status --env testnet --category linear --short
node --env-file=.env bybit-trading-bot.mts cancel --env testnet --category linear --short --execute
node --env-file=.env bybit-trading-bot.mts close --env testnet --category linear --short --execute
```

`status` checks a pending order and records its final result. Stopping the process with Ctrl+C leaves any open position unchanged. `cancel --execute` cancels only the saved pending order. `close --execute` closes the bot's saved position and prevents reopening under the same signal. Without `--execute`, `cancel` and `close` only preview the action.

A lock file prevents two processes from using one state file. If the process was killed and left a `.lock` file, confirm that it has stopped before deleting the lock.

## Run on Bybit Mainnet {#mainnet}

Load Mainnet credentials, then preview the order before sending it:

```sh
node bybit-trading-bot.mts trade --env mainnet --initial --seconds 10
node --env-file=.env bybit-trading-bot.mts trade --env mainnet --value 100 --execute --confirm-mainnet
```

## Bybit trading bot questions {#faq}

### Why did the Bybit bot reject an order as below the minimum?

After rounding down to Bybit's quantity step, the order was below the symbol's minimum quantity or order value. Increase `--value` or choose a symbol with smaller increments.

### Can I use this program in JavaScript?

Yes. Compile the program to JavaScript with TypeScript and run the output with Node.js. The SDK can be imported from both JavaScript and TypeScript.

### Does the Bybit bot recover missed candles after reconnecting?

Yes. After a public WebSocket reconnection, or when a candle is missing, the program downloads closed candles again through REST and acts on the latest one.

## Complete Bybit trading bot program {#complete-program}

<<< @/../examples/bybit-trading-bot.ts

## Related Bybit guides {#next-steps}

- [Bybit Spot API](/guides/bybit-spot-api)
- [Bybit Futures API](/guides/bybit-futures-api)
- [Manage Bybit orders](/guides/orders)
- [Bybit WebSocket streams](/guides/websockets)
- [Build a Hyperliquid trading bot](https://docs.siebly.com/hyperliquid/guides/trading-bot.html)
- [Bybit SDK overview](https://siebly.com/sdk/bybit/)
