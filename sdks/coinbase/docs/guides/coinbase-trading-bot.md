---
title: "Coinbase trading bot in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Build a Coinbase Advanced Trade trading bot with the coinbase-api TypeScript SDK. Backtest moving averages and RSI, paper trade Spot products, monitor WebSocket prices and send live orders."
faq:
  - q: "Does Coinbase Advanced Trade have an API for trading bots?"
    a: "Yes. Coinbase Advanced Trade provides REST and WebSocket APIs. The coinbase-api TypeScript SDK exposes market data, order previews and order submission through CBAdvancedTradeClient."
  - q: "Can I run a Coinbase trading bot without an API key?"
    a: "Yes. Signal checks, backtesting and paper trading use public Coinbase market data. Live orders require a Coinbase Developer Platform API key."
  - q: "Does this Coinbase trading bot support futures?"
    a: "This program trades Spot products only. For contracts, see the Coinbase Futures API guide."
  - q: "Is the stop-loss stored on Coinbase?"
    a: "No. The running program monitors the price and sends a sell order when the best bid reaches the stop. If the program stops, this protection stops as well."
  - q: "Can the bot trade several Coinbase products?"
    a: "Yes. It supports up to ten Spot products with the same quote currency. Each product receives an equal share of the initial capital."
---

# Coinbase trading bot in TypeScript {#coinbase-trading-bot}

Build a Coinbase trading bot for Advanced Trade Spot markets with [`coinbase-api`](https://www.npmjs.com/package/coinbase-api), the Coinbase TypeScript SDK from [Siebly](https://siebly.io/). The program reads closed candles from up to ten products, calculates moving-average or Relative Strength Index (RSI) signals, and can run the same rules against historical data, simulated funds or a funded account.

## Install and read Coinbase trading signals {#install}

Use Node.js 24 or later and install the SDK:

```sh
npm install coinbase-api
```

Save the [complete program](#complete-program) as `coinbase-trading-bot.mts`.

```sh
node coinbase-trading-bot.mts signal --products BTC-USD,ETH-USD --interval 1h
node coinbase-trading-bot.mts signal --products BTC-USD --rule rsi --interval 15m
```

These commands print the latest closed candle, indicator values, best bid and ask, and a sample buy order. They do not send orders. All selected products must use the same quote currency, such as USD.

| Rule | Buy condition | Sell condition |
| --- | --- | --- |
| `--rule sma` | The fast simple moving average crosses above the slow average | The fast average crosses below the slow average |
| `--rule rsi` | RSI rises from below `--oversold` to that value or above | RSI rises above `--overbought` |

The default moving averages use 9 and 21 candles. `--fast` and `--slow` change those periods. RSI defaults to 14 candles and uses Wilder's smoothing; the default thresholds are 30 and 70. Set `--rsi-period`, `--oversold` and `--overbought` to change them. `--slow` must be greater than both `--fast` and `--rsi-period`.

<<< @/../examples/coinbase-trading-bot.ts#signals

The bot holds at most one position per product and uses that product's allocated cash for a buy. It sells only the quantity recorded in its own state, leaving other holdings in the account untouched.

## Backtest a Coinbase trading bot {#backtest}

```sh
node coinbase-trading-bot.mts backtest --products BTC-USD,ETH-USD --days 30 --interval 1h --capital 200 --cost-bps 60 --out coinbase-backtest.json
node coinbase-trading-bot.mts backtest --products SOL-USD --rule rsi --days 7 --interval 15m --stop 2
```

`--capital` is divided equally across the products. The backtest downloads closed candles in pages of up to 300, with a maximum of 5000 requested candles per product. Coinbase can omit intervals without trades; the `gaps` column counts these discontinuities.

<<< @/../examples/coinbase-trading-bot.ts#backtest

Each signal is acted on at the next candle's open. Simulated buy and sell prices include the `--slippage` allowance, which defaults to 0.2%. `--cost-bps` adds trading costs in basis points; change its default of 60 to match your Coinbase account. A stop-loss at 3%, set with `--stop`, sells if the candle reaches the stop price. If the candle opens below the stop, the simulation exits at the open.

The result compares the final equity with a single purchase at the start of the evaluated period. Remaining holdings are valued at the last closing price without simulating a final sale.

## Paper trade with Coinbase WebSocket prices {#paper}

```sh
node coinbase-trading-bot.mts paper --products BTC-USD,ETH-USD --interval 5m --capital 200 --minutes 60 --state coinbase-paper.json
node coinbase-trading-bot.mts status --state coinbase-paper.json
```

Paper trading uses the same order rounding as live trading and saves simulated fills locally. On its first run, the bot evaluates the latest closed candle. After that, it processes each new closed candle once. Restarting with the same state file restores the saved settings and positions.

Between closed candles, REST requests check the best bid every 15 seconds. Change this with `--poll`, in seconds. A WebSocket `ticker` subscription causes an earlier check if the price reaches the stop. If the WebSocket connection fails, REST polling continues. The stop-loss runs inside this program and is not an order stored on Coinbase.

## Enable live Coinbase Advanced Trade orders {#live}

Follow [Coinbase SDK authentication](/guides/authentication) to create a Coinbase Developer Platform API key. Enable only view and trade permissions, leave transfer permissions disabled, and restrict the key with a strict IP whitelist. Store the key in a private `.env` file excluded from Git.

```sh
node --env-file=.env coinbase-trading-bot.mts trade --products BTC-USD,ETH-USD --interval 1h --capital 200 --state coinbase-live.json
node --env-file=.env coinbase-trading-bot.mts trade --products BTC-USD,ETH-USD --interval 1h --capital 200 --state coinbase-live.json --execute
```

The first command reads current signals without sending an order. The second sends real orders using account funds. To restrict account reads and orders to a specific portfolio, add `--portfolio` with its Coinbase portfolio ID.

Each live order is an immediate-or-cancel limit order (`sor_limit_ioc`). Before sending it, the bot checks available balances and open orders and calls `previewOrder()`. If the preview's trading cost would make a buy exceed the allocated cash, the bot stops and asks you to adjust the cost allowance. An IOC order can fill partially; the unfilled remainder is cancelled.

```sh
node coinbase-trading-bot.mts close --state coinbase-live.json
node --env-file=.env coinbase-trading-bot.mts close --state coinbase-live.json --execute
```

`close` previews or sells the positions recorded by the bot, subject to Coinbase's minimum order sizes. Run it only after stopping the trading process. Restarting the trading process with the same state can open new positions on later buy signals.

## Recover Coinbase orders after a restart {#restart}

The program saves a client order ID before submitting an order. If a request times out, the saved order remains pending and no replacement is submitted.

```sh
node --env-file=.env coinbase-trading-bot.mts status --state coinbase-live.json --recover
```

Recovery looks up the order by its Coinbase order ID or searches the product's orders for the saved client ID. It records partial fills once. If the order is still open, it requests cancellation and checks again. An order that cannot be found must be checked manually in Coinbase before changing the state file.

The state file is tied to the API key used to create it. Changing keys requires reconciling the existing positions and creating a new state file. If the process was killed, verify that it has stopped before removing the state's `.lock` file. Add `--once` to `paper` or `trade` to run a single check and exit.

## Coinbase trading bot questions {#faq}

### Does Coinbase Advanced Trade have an API for trading bots?

Yes. Coinbase Advanced Trade provides REST and WebSocket APIs. The coinbase-api TypeScript SDK exposes market data, order previews and order submission through CBAdvancedTradeClient.

### Can I run a Coinbase trading bot without an API key?

Yes. Signal checks, backtesting and paper trading use public Coinbase market data. Live orders require a Coinbase Developer Platform API key.

### Does this Coinbase trading bot support futures?

This program trades Spot products only. For contracts, see the [Coinbase Futures API](/guides/coinbase-futures-api).

### Is the stop-loss stored on Coinbase?

No. The running program monitors the price and sends a sell order when the best bid reaches the stop. If the program stops, this protection stops as well.

### Can the bot trade several Coinbase products?

Yes. It supports up to ten Spot products with the same quote currency. Each product receives an equal share of the initial capital.

## Related Coinbase API guides {#related}

- [Coinbase Spot API](/guides/coinbase-spot-api)
- [Coinbase WebSocket API](/guides/websockets)
- [Coinbase testing environments](/guides/testing-environments)
- [Hyperliquid DCA bot](https://docs.siebly.com/hyperliquid/guides/hyperliquid-dca-bot.html)
- [Coinbase SDK on Siebly.com](https://siebly.com/sdk/coinbase/)

## Complete Coinbase trading bot program {#complete-program}

<<< @/../examples/coinbase-trading-bot.ts
