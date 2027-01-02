---
title: "Build a Binance trading bot in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Build a Binance Spot trading bot with the binance TypeScript SDK. Backtest trend, breakout and RSI rules, paper trade, and trade up to five pairs using WebSocket candle updates."
faq:
  - q: "How do I create a Binance trading bot in JavaScript or TypeScript?"
    a: "Install the binance npm package, create a MainClient, read closed candles with getKlines(), and send orders with submitNewOrder(). The program in this guide runs directly on Node.js 24 and supports up to five Spot symbols."
  - q: "Can I run a Binance trading bot without real money?"
    a: "Yes. Use backtest for historical candles, preview to inspect current signals, or paper to simulate a persistent account with current prices. You can also send orders to Binance Spot Testnet or Demo Trading."
  - q: "Does this Binance trading bot support Futures?"
    a: "This program trades Binance Spot only. For USD-M and COIN-M contracts, use the separate Binance Futures API guide."
  - q: "Which API permissions does a Binance Spot trading bot need?"
    a: "Use an API key with account reading and Spot trading enabled. Disable withdrawals and restrict the key to the bot server's IP addresses."
  - q: "What happens if the Binance trading bot restarts?"
    a: "Restart with the same settings and state file. The bot first resolves any saved pending order by its client order ID, then continues from the saved holdings."
---

# Build a Binance trading bot in TypeScript {#binance-trading-bot}

Build a Binance Spot trading bot for Node.js with the [`binance`](https://www.npmjs.com/package/binance) package from [Siebly](https://siebly.io/). The [complete program](#complete-program) follows up to five trading pairs, buys and sells on closed-candle signals, and checks stop-loss, take-profit and trailing-stop exits between candles.

## Install and preview Binance trading signals {#install}

Use Node.js 24 or later:

```sh
npm install binance
```

Save the complete program as `binance-trading-bot.mts`. Previewing needs no API key:

```sh
node binance-trading-bot.mts preview --env testnet
node binance-trading-bot.mts preview --env demo --symbols BTCUSDT,ETHUSDT,SOLUSDT --rule rsi --interval 15m
```

`--env` accepts `mainnet` (the default), `testnet` and `demo`.

## Choose a Binance trading bot rule {#rules}

| Rule | Buy condition | Sell condition |
| --- | --- | --- |
| `trend` (default) | The short moving average is above the long moving average | The short moving average is at or below the long moving average |
| `breakout` | The close is above the highest high of the previous long window | The close is below the lowest low of the previous short window |
| `rsi` | 14-period RSI is 30 or lower | 14-period RSI is 50 or higher |

The default windows are `--fast 9` and `--slow 21`. `--slow` must be at least 15. Supported candle intervals are `1m`, `5m`, `15m`, `1h`, `4h` and `1d`.

<<< @/../examples/binance-trading-bot.ts#signals

The trend rule can buy immediately when the first loaded candles already show an uptrend; it does not wait for a new crossover. After a stop loss or take profit, the trend rule may buy again on a later candle if the same trend continues.

## Backtest the Binance trading bot {#backtest}

```sh
node binance-trading-bot.mts backtest --env testnet --symbols BTCUSDT,ETHUSDT --count 1500 --out binance-backtest
node binance-trading-bot.mts backtest --env demo --symbols SOLUSDT --rule breakout --interval 4h
```

The program downloads closed candles in pages, up to 5000 per symbol. It uses the available candles if the selected environment has less history. `--out binance-backtest` writes `binance-backtest.json` and `binance-backtest.csv`.

Each symbol receives an equal share of `--capital`, which defaults to 1000. A signal calculated at one candle's close is executed at the next candle's open. If the same candle reaches both a stop and a target, the backtest applies the stop first. Trailing stops use the highest price reached before the current candle.

The backtest includes slippage (`--slippage`, default 0.1%) and trading costs (`--cost-bps`, default 10 basis points per order). It allocates each symbol its own capital and does not apply the shared position limit or daily loss limit. Its buy-and-hold comparison invests the symbol's entire capital, whereas each trade uses at most `--value`, so the two results have different market exposure.

<<< @/../examples/binance-trading-bot.ts#backtest

## Paper trade with Binance WebSocket updates {#paper}

```sh
node binance-trading-bot.mts paper --env testnet --symbols BTCUSDT,ETHUSDT --interval 1m --poll 30
```

With more than one cycle, the bot subscribes to Binance candle updates through `WebsocketClient.subscribeSpotKline()`. A closed candle or a WebSocket reconnection triggers a new cycle. A timer also runs a cycle every `--poll` seconds to check exits and retrieve any missed data. Each cycle loads closed candles from REST and processes a new entry signal only once per candle.

Paper trading saves its simulated cash and holdings to `binance-bot-paper.json`. Repeat the same command to continue.

## Apply Binance price and quantity filters {#filters}

<<< @/../examples/binance-trading-bot.ts#filters

The bot reads `PRICE_FILTER`, `LOT_SIZE` and notional filters from `getExchangeInfo()`. Buys and sells are immediate-or-cancel limit orders. A buy limit is set above the current price by the slippage percentage, and a sell limit is set below it. The exchange fills what it can within that limit and cancels the remainder.

All selected symbols must share a quote asset, such as USDT, and have different base assets.

## Send Binance Spot orders {#trade}

Use a dedicated Binance account or subaccount. Enable only the reading and Spot trading permissions required by the bot, disable withdrawals, and apply a strict IP whitelist. Store the credentials in a private `.env` file listed in `.gitignore`:

```dotenv
BINANCE_API_KEY=your_testnet_key
BINANCE_API_SECRET=your_testnet_secret
```

```sh
node --env-file=.env binance-trading-bot.mts trade --env testnet --symbols BTCUSDT,ETHUSDT --value 50 --capital 1000 --execute
```

Without `--execute`, `trade` only previews signals. Set `--env demo` with Demo Trading credentials, or `--env mainnet` with Mainnet credentials, to use another environment. See [Binance testing environments](/guides/testing-environments).

On the first live start, the account must have enough free quote currency for `--capital` and must not already hold any selected base asset. `--max-positions` defaults to 3. The bot pauses new purchases for the rest of the UTC day if its tracked account value falls by `--daily-loss` percent (default 3); exits continue to run.

| Exit option | Default | Behaviour |
| --- | --- | --- |
| `--stop` | `3` | Sell when the sampled price is 3% below the entry price |
| `--target` | `6` | Sell when the sampled price is 6% above the entry price |
| `--trailing` | `2` | Sell when the sampled price falls 2% from the highest price recorded during the holding; set to 0 to disable |

These live exits are monitored by the running process. The bot does not leave separate stop orders on Binance. Stopping the program leaves existing holdings in the account and in the state file.

## Recover interrupted Binance orders {#recovery}

The bot saves a client order ID to disk before sending each order. It then reads the order and its trades. If a trading cost was deducted from the base asset, the saved holding excludes that amount. Costs paid in the quote asset reduce saved cash. Costs paid in another asset, such as BNB, are recorded separately and are not converted into the quote asset.

<<< @/../examples/binance-trading-bot.ts#recovery

If an order request times out, the program stops without sending the order again. Recover the saved order with:

```sh
node --env-file=.env binance-trading-bot.mts recover --env testnet --symbols BTCUSDT,ETHUSDT --execute
```

Include any changed settings and the same state path in the recovery command. To inspect or export saved orders:

```sh
node binance-trading-bot.mts status --env testnet --out binance-orders.csv
```

The state file keeps the latest 1000 order events for live and paper trading. If a sale fills only partially, the bot retains any sellable remainder in its holding. A remainder below Binance's minimum order requirements is recorded as dust. If the process was killed and left a `.lock` file, remove that file only after confirming the process has stopped.

## Binance trading bot questions {#faq}

### How do I create a Binance trading bot in JavaScript or TypeScript?

Install the binance npm package, create a MainClient, read closed candles with getKlines(), and send orders with submitNewOrder(). The program in this guide runs directly on Node.js 24 and supports up to five Spot symbols.

### Can I run a Binance trading bot without real money?

Yes. Use backtest for historical candles, preview to inspect current signals, or paper to simulate a persistent account with current prices. You can also send orders to Binance Spot Testnet or Demo Trading.

### Does this Binance trading bot support Futures?

This program trades Binance Spot only. For USD-M and COIN-M contracts, use the separate Binance Futures API guide.

### Which API permissions does a Binance Spot trading bot need?

Use an API key with account reading and Spot trading enabled. Disable withdrawals and restrict the key to the bot server's IP addresses.

### What happens if the Binance trading bot restarts?

Restart with the same settings and state file. The bot first resolves any saved pending order by its client order ID, then continues from the saved holdings.

## Related Binance API guides {#related}

- [Binance Spot API](/guides/binance-spot-api)
- [Binance Spot orders](/guides/orders)
- [Connect TradingView to the Binance API](/guides/binance-tradingview-webhook)
- [Binance Futures API](/guides/futures-api)
- [Crypto trading bot for 10 exchanges](/guides/crypto-trading-bot-typescript)
- [Hyperliquid trading bot](https://docs.siebly.com/hyperliquid/guides/trading-bot.html)
- [Binance SDK on Siebly.com](https://siebly.com/sdk/binance/)

## Complete Binance trading bot program {#complete-program}

<<< @/../examples/binance-trading-bot.ts
