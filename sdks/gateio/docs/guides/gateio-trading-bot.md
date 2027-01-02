---
title: "Gate.io trading bot in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Build a Gate.io Spot trading bot in TypeScript with gateio-api. Backtest moving average crossovers across several USDT pairs, paper trade with live prices and send TestNet or production orders."
faq:
  - q: "How do I create a Gate.io trading bot in TypeScript?"
    a: "Install `gateio-api`, load closed candles with `RestClient.getSpotCandles()`, calculate signals and submit orders with `RestClient.submitSpotOrder()`. Save the complete program on this page and run its commands to try the bot on historical or live data."
  - q: "Can a Gate.io trading bot run without an API key?"
    a: "Yes. Scanning, backtesting and paper trading use public market data."
  - q: "Does this Gate.io bot trade futures?"
    a: "No. It trades Spot pairs quoted in USDT. For futures contracts, see the [Gate.io Futures API](/guides/gateio-futures-api)."
  - q: "Can I run the bot on Gate.io TestNet?"
    a: "Yes. Add `--testnet`. TestNet account and order commands need API credentials created on Gate.io TestNet. See [Gate.io testing environments](/guides/testing-environments)."
---

# Gate.io trading bot in TypeScript and Node.js {#gateio-trading-bot}

This Node.js trading bot follows moving average crossovers on up to 10 Gate.io Spot pairs quoted in USDT. It uses the [`gateio-api`](https://www.npmjs.com/package/gateio-api) Gate.io TypeScript SDK from [Siebly](https://siebly.io/) to read market rules and candles, receive WebSocket updates and place orders.

## Install and read Gate.io trading signals {#install}

Use Node.js 24 or later:

```sh
npm install gateio-api
```

Save the [complete program](#complete-program) as `gateio-trading-bot.mts`.

```sh
node gateio-trading-bot.mts scan --pairs BTC_USDT,ETH_USDT --interval 1h
node gateio-trading-bot.mts scan --testnet --pairs BTC_USDT --interval 15m
```

The scan shows the latest closed candle, both moving averages and the current bid and ask for each pair. Public market data requires no API key. Commands use Gate.io production unless you add `--testnet`.

## Calculate Gate.io moving average crossovers {#signals}

<<< @/../examples/gateio-trading-bot.ts#signals

The bot buys when the fast simple moving average crosses above the slow one, and sells its holding when the fast average crosses below the slow one. The defaults are 9 and 21 candles. Change them with `--fast` and `--slow`. Supported intervals are `1m`, `5m`, `15m`, `30m`, `1h`, `4h` and `1d`.

The program ignores the candle that is still open. If the downloaded candles contain a gap, it uses only the continuous candles after the last gap.

## Backtest a Gate.io trading bot {#backtest}

```sh
node gateio-trading-bot.mts backtest --pairs BTC_USDT,ETH_USDT --interval 1h --candles 720 --fast 9 --slow 21 --out gateio-backtest.json
```

A backtest downloads up to 999 closed candles per pair and shares one simulated USDT balance across all pairs. It acts on a crossover at the opening price of the following candle. During each candle, it also checks stop-loss and take-profit prices. If a candle reaches both, it records the stop loss. At the end, it sells remaining holdings that meet the pair's minimum order size.

The simulation moves each price against the order by `--slippage` and deducts `--cost-bps` from every order. Use `--out` to save the trades as JSON.

## Paper trade Gate.io Spot pairs {#paper}

```sh
node gateio-trading-bot.mts paper --pairs BTC_USDT,ETH_USDT --interval 5m --minutes 60 --state gateio-paper.json
node gateio-trading-bot.mts status --state gateio-paper.json
```

Paper trading uses current Gate.io order books: purchases fill at the best ask and sales at the best bid. The WebSocket subscription to `spot.candlesticks` starts a check when a new candle starts. The bot also checks every 30 seconds, or at the interval set by `--poll`, for stop-loss and take-profit limits. Add `--once` to perform one check.

| Option | Default | Meaning |
| --- | --- | --- |
| `--order` | `50` | Maximum USDT value of a new purchase, calculated at its limit price |
| `--capital` | `1000` | Starting USDT balance of the session |
| `--stop` | `2` | Percentage fall from the average purchase cost that sells a holding |
| `--take` | `4` | Percentage rise from the average purchase cost that sells a holding |
| `--max-loss` | `100` | Session loss in USDT that sells holdings and stops new purchases |
| `--slippage` | `0.2` | Percentage added to the ask or subtracted from the bid to set order limits |
| `--max-spread` | `0.5` | Bid-ask spread percentage above which the bot skips an order |
| `--cost-bps` | `20` | Simulated trading cost in basis points; also used to reserve USDT for live purchases |

The program saves its settings when the session starts. Resume with the same `--state` file and omit the configuration options, or choose a new state file to change them.

## Send Gate.io trading bot orders {#live}

Create a Gate.io API key with Spot read and write permissions. Use a strict IP whitelist and the minimum permissions required, and leave withdrawals disabled. Store the key in a private `.env` file and add that file to `.gitignore`.

```dotenv
GATEIO_TESTNET_API_KEY=your_testnet_api_key
GATEIO_TESTNET_API_SECRET=your_testnet_api_secret
```

```sh
node --env-file=.env gateio-trading-bot.mts trade --testnet --pairs BTC_USDT --state gateio-testnet.json
node --env-file=.env gateio-trading-bot.mts trade --testnet --execute --pairs BTC_USDT --state gateio-testnet.json
node --env-file=.env gateio-trading-bot.mts close --testnet --execute --state gateio-testnet.json
```

Without `--execute`, `trade` and `close` print preview orders. To trade on production, set `GATEIO_API_KEY` and `GATEIO_API_SECRET` and use `--production` with a separate state file.

<<< @/../examples/gateio-trading-bot.ts#orders

The bot reads each pair's price precision, quantity precision and minimum and maximum order sizes. It sends immediate-or-cancel Spot limit orders with borrowing disabled. It sells only the quantity recorded in its own session and leaves other balances untouched.

Live purchases reserve at least 0.5% of the order value for trading costs, or more if `--cost-bps` is higher. The bot records trading costs paid in the purchased currency or in USDT. If Gate.io charges trading costs in GT or points, the order remains pending for you to reconcile manually.

## Recover Gate.io orders and stop the bot {#recovery}

The bot saves a custom client order ID before sending an order. It stores the exchange order ID as soon as Gate.io returns it. Gate.io supports lookups by custom client order ID while an order is pending and for one hour after it finishes.

```sh
node --env-file=.env gateio-trading-bot.mts status --state gateio-testnet.json --recover
```

Recovery looks up the saved order and reads its fills without sending another order. If the order cannot be found, check the Gate.io account before editing the state file.

The bot stops if a selected pair has an open order or if the account holds less of a currency than the session recorded. Selling rounds down to the pair's quantity precision. A remainder below the pair's minimum order size stays in the session as dust.

Press Ctrl+C to stop. Stopping does not sell holdings. The stop-loss, take-profit and session loss limits are checked only while the program is running. Use `close --execute` to sell the session's holdings and prevent it from making new purchases.

A lock file prevents two processes from using the same state file. If the process was killed, confirm that it has stopped before deleting the corresponding `.lock` file. A live session is tied to a hash of the API key that created it.

## Gate.io trading bot questions {#faq}

### How do I create a Gate.io trading bot in TypeScript?

Install `gateio-api`, load closed candles with `RestClient.getSpotCandles()`, calculate signals and submit orders with `RestClient.submitSpotOrder()`. Save the complete program on this page and run its commands to try the bot on historical or live data.

### Can a Gate.io trading bot run without an API key?

Yes. Scanning, backtesting and paper trading use public market data.

### Does this Gate.io bot trade futures?

No. It trades Spot pairs quoted in USDT. For futures contracts, see the [Gate.io Futures API](/guides/gateio-futures-api).

### Can I run the bot on Gate.io TestNet?

Yes. Add `--testnet`. TestNet account and order commands need API credentials created on Gate.io TestNet. See [Gate.io testing environments](/guides/testing-environments).

## Related Gate.io trading guides {#related}

- [Gate.io Spot API](/guides/gateio-spot-api)
- [Gate.io WebSockets](https://docs.siebly.com/gateio/guides/websockets.html)
- [Crypto trading bot for 10 exchanges](https://docs.siebly.com/binance/guides/crypto-trading-bot-typescript.html)
- [Gate.io SDK on Siebly.com](https://siebly.com/sdk/gateio/)

## Complete Gate.io trading bot program {#complete-program}

<<< @/../examples/gateio-trading-bot.ts
