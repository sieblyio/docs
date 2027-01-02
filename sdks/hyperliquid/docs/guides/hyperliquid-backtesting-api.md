---
title: "Hyperliquid backtesting API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Backtest Hyperliquid perpetual, HIP-3 and Spot strategies in TypeScript with historical candles and funding. Compare rules, test settings on later data and export reports."
faq:
  - q: "Can I backtest a Hyperliquid strategy in TypeScript?"
    a: "Yes. The @siebly/hyperliquid-api SDK downloads historical candles and funding rates. The program in this guide simulates long and short positions and compares three trading rules."
  - q: "Does Hyperliquid backtesting need an API wallet?"
    a: "No. Historical candles and funding rates are public. The backtest program only reads market data and cannot place orders."
  - q: "How much Hyperliquid history can I backtest?"
    a: "Hyperliquid retains the most recent 5000 candles for each market and interval. This program accepts up to 4900 candles per market. Use longer intervals to cover a longer period."
  - q: "Does the Hyperliquid backtest include funding payments?"
    a: "Yes, for perpetual and HIP-3 markets. Use --no-funding to exclude them. Spot markets have no funding payments."
---

# Hyperliquid backtesting API in TypeScript {#hyperliquid-backtesting-api}

Run a Hyperliquid backtest in Node.js with historical data from the [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) SDK by [Siebly](https://siebly.io/). The [complete program](#complete-program) simulates trend following, breakout and RSI rules across up to five markets, applies historical funding and compares each result with buying and holding.

## Install and run a Hyperliquid backtest {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/hyperliquid-api
```

Save the complete program as `hyperliquid-backtest.mts`. Run the default trend rule on 720 closed hourly candles:

```sh
node hyperliquid-backtest.mts run --coins BTC --save btc.json --out backtest-btc
node hyperliquid-backtest.mts run --coins BTC,ETH,SOL --interval 4h --count 1000 --direction long --out portfolio
```

The first command saves the downloaded data to `btc.json`. Open `backtest-btc/report.html` in a browser to see the account value chart. The same directory contains `summary.json` and `trades.csv`. Running again with the same output directory replaces those three report files.

Multiple markets receive an equal share of the starting capital. When their candle timestamps match, the program also prints a combined result.

## Download Hyperliquid candles and funding {#download}

<<< @/../examples/hyperliquid-backtest.ts#download

Use `getCandles()` for historical prices and `getFundingHistory()` for settled funding. The program excludes the current unfinished candle and stops if candle data contains a gap. If Hyperliquid returns fewer candles than requested, it prints the number received and continues with those candles.

The `--coins` option accepts perpetual markets such as `BTC`, HIP-3 markets with their DEX prefix, and Spot pairs such as `HYPE/USDC`. Spot markets are simulated as long positions only. Add `--testnet` to download Hyperliquid Testnet data.

## Choose a Hyperliquid backtesting rule {#rules}

<<< @/../examples/hyperliquid-backtest.ts#signals

| `--rule` | Entry | Exit |
| --- | --- | --- |
| `trend` | Go long when the shorter moving average is above the longer one, or short when it is below | Reverse when the averages reverse; the shorter average uses a quarter of `--window`, rounded down, with a minimum of 2 |
| `breakout` | Go long above the highest high of the previous window, or short below its lowest low | Exit when the close crosses the midpoint of the previous range, or reverse on an opposite breakout |
| `rsi` | Go long when RSI falls below 30, or short when it rises above 70 | Exit when RSI returns to 50 |

The RSI calculation uses simple sums of price increases and decreases over the selected window.

| Option | Default | Description |
| --- | --- | --- |
| `--coins` | `BTC` | One to five markets, separated by commas |
| `--interval` | `1h` | `1m`, `5m`, `15m`, `30m`, `1h`, `4h` or `1d` |
| `--count` | `720` | Number of closed candles to download, from 30 to 4900 |
| `--window` | `20` | Candles used for the selected rule in `run` |
| `--windows` | `10,20,40` | Windows to compare in `compare` and `evaluate` |
| `--direction` | `both` | `both`, `long` or `short` |
| `--capital` | `10000` | Starting simulated capital, divided equally across markets |
| `--allocation` | `100` | Percentage of a market's account value used when opening a position |
| `--cost-bps` | `5` | Trading cost charged on each entry and exit, in basis points |
| `--slippage-bps` | `2` | Simulated slippage on each entry and exit, in basis points |
| `--stop` | `0` | Stop loss percentage; 0 disables it |
| `--target` | `0` | Take profit percentage; 0 disables it |

## Simulate long and short Hyperliquid positions {#simulation}

```sh
node hyperliquid-backtest.mts run --input btc.json --rule breakout --window 40 --stop 3 --target 6 --cost-bps 10
```

<<< @/../examples/hyperliquid-backtest.ts#simulation

A signal calculated at a candle's close is applied at the next candle's open. Position sizes are rounded down to the market's size precision. The simulation uses no leverage and closes any remaining position at the end of the test.

Stops and targets are checked against closing prices, and the resulting exit occurs at the following open. After a stop or target exit, the program waits for the signal to change before entering in the same direction again.

Funding is applied to positions held during each candle. The calculation uses the candle's opening price to approximate the mark price. A positive value in the `funding` column means the simulated position paid funding; a negative value means it received funding.

The model does not include liquidation, order book depth or exchange minimum order values. Add costs and slippage that match your account when comparing results.

## Compare Hyperliquid strategies {#compare}

```sh
node hyperliquid-backtest.mts compare --input btc.json --windows 10,20,40 --out compare-btc
```

`compare` runs all three rules with each window over the same period. Set `--rule rsi`, for example, to compare only that rule. Every run starts after the warm-up period required by the longest window.

The report charts the first rule and window in the comparison, alongside buy and hold. `trades.csv` contains the simulated trades for the charted runs, and `summary.json` contains every result.

## Test selected settings on later Hyperliquid data {#evaluate}

```sh
node hyperliquid-backtest.mts evaluate --input btc.json --train 70 --out evaluate-btc
```

`evaluate` splits the candles into an earlier period and a later period. For each market, it selects the rule and window with the highest final value in the earlier period, then runs those settings on the later period. Both periods start with the same capital and no open position. Earlier candles are still used to calculate indicators for the later period.

<<< @/../examples/hyperliquid-backtest.ts#evaluation

## Hyperliquid backtesting questions {#faq}

### Can I backtest a Hyperliquid strategy in TypeScript?

Yes. The @siebly/hyperliquid-api SDK downloads historical candles and funding rates. The program in this guide simulates long and short positions and compares three trading rules.

### Does Hyperliquid backtesting need an API wallet?

No. Historical candles and funding rates are public. The backtest program only reads market data and cannot place orders.

### How much Hyperliquid history can I backtest?

Hyperliquid retains the most recent 5000 candles for each market and interval. This program accepts up to 4900 candles per market. Use longer intervals to cover a longer period.

### Does the Hyperliquid backtest include funding payments?

Yes, for perpetual and HIP-3 markets. Use `--no-funding` to exclude them. Spot markets have no funding payments.

## Complete Hyperliquid backtesting program {#complete-program}

<<< @/../examples/hyperliquid-backtest.ts

## Related Hyperliquid backtesting guides {#next-steps}

- [Build a Hyperliquid trading bot](/guides/trading-bot)
- [Hyperliquid algorithmic trading API](/guides/hyperliquid-algorithmic-trading)
- [Download Hyperliquid historical data](/guides/hyperliquid-historical-data-api)
- [Hyperliquid funding rate API](/guides/hyperliquid-funding-rate-api)
- [HTX trading bot](https://docs.siebly.com/htx/guides/htx-trading-bot.html)
- [Hyperliquid SDK on Siebly.com](https://siebly.com/sdk/hyperliquid/)

## Cross-exchange crypto backtesting {#crypto-backtesting-api}

To run the same rules against Hyperliquid and nine other exchanges over one time period, see the [crypto backtesting API guide](/guides/crypto-backtesting-api).
