---
title: "Crypto grid trading bot in TypeScript: grid trading for 10 exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Build a crypto grid trading bot in TypeScript and Node.js. Preview arithmetic and geometric grids, backtest them and run persistent paper accounts on Hyperliquid, Binance and eight other exchanges."
faq:
  - q: "What is a crypto grid trading bot?"
    a: "A crypto grid trading bot divides a price range into levels. It buys when the price falls to a lower level and sells when the price reaches the level above. This repeats while the price moves within the range."
  - q: "Do I need API keys to test a crypto grid bot?"
    a: "No. This guide uses public candlestick data and simulated orders. It never sends orders to an exchange."
  - q: "What is the difference between arithmetic and geometric grid spacing?"
    a: "Arithmetic spacing puts the same price difference between neighbouring levels. Geometric spacing puts the same percentage difference between them."
  - q: "What happens when the crypto price leaves the grid?"
    a: "The grid remains active, but it cannot buy below its lowest level or sell above its highest level. The report marks the closing prices that fall outside the range. You can also set an optional stop that sells the simulated holdings."
---

# Crypto grid trading bot in TypeScript for 10 exchanges {#crypto-grid-bot}

A **crypto grid trading bot** buys and sells at predefined prices within a range. After each purchase, it waits for the price to rise to the next grid level before selling; after each sale, it waits for the price to fall back to the level below. This guide builds a grid bot in TypeScript with the [Siebly](https://siebly.io/) SDKs. You can preview a grid, simulate it using historical candles and keep a paper trading account across multiple runs.

The program simulates purchases and sales without short positions and does not place live orders. To send actual grid orders on Hyperliquid, see the [Hyperliquid grid trading bot](/guides/hyperliquid-grid-bot).

## Supported crypto exchanges and SDKs {#exchanges}

| Exchange | SDK package | Value for exchanges | Bitcoin market | Quote currency |
| --- | --- | --- | --- | --- |
| Hyperliquid | `@siebly/hyperliquid-api` | `hyperliquid` | `BTC` (perpetual) | USDC |
| Binance | `binance` | `binance` | `BTCUSDT` (Spot) | USDT |
| Bybit | `bybit-api` | `bybit` | `BTCUSDT` (Spot) | USDT |
| OKX | `okx-api` | `okx` | `BTC-USDT` (Spot) | USDT |
| Bitget | `bitget-api` | `bitget` | `BTCUSDT` (Spot) | USDT |
| KuCoin | `kucoin-api` | `kucoin` | `BTC-USDT` (Spot) | USDT |
| Gate.io | `gateio-api` | `gateio` | `BTC_USDT` (Spot) | USDT |
| Coinbase | `coinbase-api` | `coinbase` | `BTC-USD` (Spot) | USD |
| Kraken | `@siebly/kraken-api` | `kraken` | `BTCUSD` (Spot) | USD |
| HTX | `@siebly/htx-api` | `htx` | `BTC-USDT` (perpetual) | USDT |

## Install and run the crypto grid bot {#install}

Use Node.js 24 or later and install the SDKs:

```sh
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `crypto-grid-bot.mts`.

```sh
node crypto-grid-bot.mts preview --asset BTC
node crypto-grid-bot.mts preview --asset ETH --exchanges hyperliquid,binance --range 10 --intervals 8 --spacing geometric
node crypto-grid-bot.mts simulate --asset BTC --interval 1h --lookback 168 --details --out grid-results.json
node crypto-grid-bot.mts preview --asset BTC --testnet
```

By default, each command reads public data from all ten exchanges. `preview` uses the latest completed candle's closing price. `simulate` starts at the opening price of the first candle in the selected history and processes every completed candle in that history. Add `--testnet` to use Hyperliquid Testnet.

## Calculate crypto grid levels {#levels}

<<< @/../examples/crypto-grid-bot.ts#levels

The default grid extends 5% below and above the starting price, divided into ten intervals. Each exchange gets its own range and an independent budget in its quote currency. The default budget is 1,000 per exchange. The program does not add together balances in USD, USDT and USDC.

To use fixed prices, pass `--lower` and `--upper` instead of `--range`. The starting price must be within those limits.

```sh
node crypto-grid-bot.mts preview --asset BTC --exchanges hyperliquid --lower 45000 --upper 55000 --intervals 10 --budget 2000
```

Replace these example prices with a range containing the current price. You can find the latest closing price by running `preview` with the default range first.

For each interval, the bottom price is the buy price and the top price is the sell price. If the buy price is below the starting price, the interval waits for the price to fall. If the starting price is at or below the interval's buy price, the program simulates an initial purchase and waits to sell at the top of that interval. Every interval uses the same quantity, calculated so that all initial and pending purchases fit within the budget.

## Grid bot options {#options}

| Option | Default | Description |
| --- | --- | --- |
| `asset` | `BTC` | One asset symbol, such as `BTC` or `ETH` |
| `exchanges` | All ten | Comma-separated exchange values from the table above |
| `interval` | `1h` | `1m`, `5m`, `15m`, `1h`, `4h` or `1d` |
| `lookback` | `168` | Number of completed candles for historical simulation, from 2 to 300 |
| `range` | `5` | Percentage below and above the starting price, from 0.1 to 90 |
| `lower`, `upper` | Calculated from `range` | Fixed lower and upper grid prices; set both |
| `intervals` | `10` | Number of grid intervals, from 2 to 50 |
| `spacing` | `arithmetic` | `arithmetic` or `geometric` |
| `budget` | `1000` | Simulated budget for each exchange, in its quote currency |
| `path` | `down` | `down` or `up`, selecting which extreme of each candle to process first |
| `stopPercent` | Disabled | Percentage below the starting price at which to sell all simulated holdings and stop |

## Backtest a crypto grid trading strategy {#backtest}

<<< @/../examples/crypto-grid-bot.ts#simulation

A candlestick records its opening, highest, lowest and closing prices, but not the order in which the highest and lowest prices occurred. By default, the simulation moves from the previous closing price to the new opening price, then to the low, the high and the close. Use `--path up` to visit the high before the low. If a candle opens at its high and you use `--path down`, the simulation moves from the open to the low and then to the close. Likewise, a candle that opens at its low moves directly to the high and then to the close with `--path up`.

Grid orders fill at their grid price, including when the price jumps between candles. The simulation assumes every touched order fills completely and does not model liquidity, exchange rounding or trading charges. Initial purchases are included in the report.

```sh
node crypto-grid-bot.mts simulate --asset BTC --interval 15m --lookback 96 --range 2 --path up --stopPercent 4
node crypto-grid-bot.mts simulate --asset BTC --format csv --out grid-fills.csv
```

If a candle opens at or below the stop price, the program sells the existing holdings at that opening price. If the price reaches the stop during a candle, it first processes grid purchases above the stop, then sells all holdings at the stop price. A stopped grid places no further simulated orders.

The result for each exchange contains:

- `equity`: simulated cash plus the value of remaining holdings at the last closing price.
- `realisedFromSales`: the difference between sale values and purchase costs for completed sales, including sales caused by a stop.
- `buyAndHoldValue`: the value of buying the asset with the entire budget at the starting price.
- `maxDrawdownPercent`: the largest percentage fall from a previous equity peak, measured at starting equity and at candle closes.
- `outsideCandles`: the number of candles that closed outside the grid.
- `pendingOrders`: the next simulated buy or sell order for each grid interval.
- `fills`: simulated purchases and sales, when you add `--details`.

### Save and replay grid trading data {#replay}

Save the candles once to compare different grid settings on the same data:

```sh
node crypto-grid-bot.mts save --asset BTC --interval 1h --lookback 168 --out bitcoin-candles.json
node crypto-grid-bot.mts simulate --input bitcoin-candles.json --spacing arithmetic
node crypto-grid-bot.mts simulate --input bitcoin-candles.json --spacing geometric --exchanges hyperliquid,kraken
```

When replaying a different asset or interval, specify the same `--asset` and `--interval` used to save it. The saved dataset determines the historical window, so `--lookback` does not change a replay. Output files are created only if the destination does not already exist.

If an exchange fails or omits candles, the simulation reports that exchange in `errors`, returns results for the remaining exchanges and exits with code 2. The `save` command does not save an incomplete dataset.

## Run a persistent crypto grid paper trading bot {#paper}

<<< @/../examples/crypto-grid-bot.ts#paper

Create a paper account, then run the same command later to process newly completed candles:

```sh
node crypto-grid-bot.mts paper --state grid-paper.json --asset BTC --interval 15m --range 3 --stopPercent 5
node crypto-grid-bot.mts paper --state grid-paper.json
node crypto-grid-bot.mts status --state grid-paper.json --details
```

The first command saves the grid and its settings to `grid-paper.json`, starting from the latest completed candle. Subsequent `paper` commands process only candles that the account has not processed before. `status` reads the saved account without downloading data.

To use different settings, choose another `--state` file. Include `--testnet` on every command for a Testnet account. Run paper updates at least once every 300 candle intervals; if more than 300 new candles have accumulated, that exchange must be started again in a new state file. Each paper account retains its latest 500 fills, while its totals and balances include all processed orders.

The program writes state atomically and uses a lock file to prevent two processes from updating the same account. If a process is forcibly terminated, remove the remaining `.lock` file only after confirming that no process is using it. Initial paper account creation requires complete data from every selected exchange. During later updates, an exchange with incomplete data keeps its previous state while other exchanges can advance.

You can schedule paper updates with cron. If you adapt the program to place live orders, use strict IP whitelists and the minimum API key permissions required, and leave withdrawals disabled.

## Serve grid previews and simulations as a REST API {#api}

```sh
node crypto-grid-bot.mts serve --port 8787
```

In another terminal:

```sh
curl 'http://127.0.0.1:8787/v1/preview?asset=BTC&exchanges=hyperliquid,binance&spacing=geometric'
curl 'http://127.0.0.1:8787/v1/simulate?asset=ETH&interval=4h&lookback=42&range=8'
```

The server accepts the grid options above as query parameters at `/v1/preview` and `/v1/simulate`. `/health` returns the service health. It listens only on `127.0.0.1`, accepts up to four concurrent data requests and caches successful market data for 30 seconds. Errors from individual exchanges appear in the response with `complete: false`. The API does not read or change paper accounts.

## Frequently asked questions {#faq}

### What is a crypto grid trading bot?

A crypto grid trading bot divides a price range into levels. It buys when the price falls to a lower level and sells when the price reaches the level above. This repeats while the price moves within the range.

### Do I need API keys to test a crypto grid bot?

No. This guide uses public candlestick data and simulated orders. It never sends orders to an exchange.

### What is the difference between arithmetic and geometric grid spacing?

Arithmetic spacing puts the same price difference between neighbouring levels. Geometric spacing puts the same percentage difference between them.

### What happens when the crypto price leaves the grid?

The grid remains active, but it cannot buy below its lowest level or sell above its highest level. The report marks the closing prices that fall outside the range. You can also set an optional stop that sells the simulated holdings.

## Complete crypto grid bot program {#complete-program}

<<< @/../examples/crypto-grid-bot.ts

## Related crypto trading bot guides {#related}

- [Hyperliquid grid trading bot](/guides/hyperliquid-grid-bot): preview and manage live Hyperliquid grid orders.
- [Crypto DCA bot](/guides/crypto-dca-bot): simulate recurring purchases across exchanges.
- [Crypto backtesting API](/guides/crypto-backtesting-api): test trading rules against historical candles.
- [Crypto paper trading API](/guides/crypto-paper-trading-api): practise trading with simulated orders.
- [Siebly crypto exchange SDKs](https://siebly.com/): find the SDK for each exchange.
- [Crypto exchange API in TypeScript](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html): browse guides for all supported exchanges.
