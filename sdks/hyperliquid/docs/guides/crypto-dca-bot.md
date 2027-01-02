---
title: "Crypto DCA bot in TypeScript: dollar-cost averaging for 10 exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Build a crypto DCA bot in TypeScript and Node.js. Schedule recurring Bitcoin and crypto purchases, simulate historical dollar-cost averaging and run a persistent paper account on Hyperliquid, Binance and eight other exchanges."
faq:
  - q: "How do I build a crypto DCA bot?"
    a: "Install the Siebly SDK for your exchange, download completed candles and divide a fixed purchase amount between your chosen assets at regular intervals. The complete TypeScript program in this guide simulates recurring purchases on Hyperliquid and nine other exchanges."
  - q: "Can I run a Bitcoin DCA simulation without an API key?"
    a: "Yes. Run the report command with --assets BTC. The program uses public candle data and does not need exchange credentials."
  - q: "Which DCA schedules are supported?"
    a: "The program supports hourly, daily, weekly, biweekly and monthly purchases. All schedules use UTC."
  - q: "Does this crypto DCA bot place live orders?"
    a: "No. Historical simulations and the persistent paper account record simulated purchases only."
  - q: "What happens if the paper DCA bot is stopped and restarted?"
    a: "The saved state prevents duplicate purchases for a cycle that has already completed. If one or more cycles were missed, the next run processes only the most recent scheduled cycle."
  - q: "How is a DCA bot different from a TWAP order?"
    a: "A DCA bot repeats a fixed purchase amount over daily, weekly or other recurring intervals. TWAP orders divide a larger order into smaller parts over a specified execution period."
---

# Crypto DCA bot in TypeScript for 10 exchanges {#crypto-dca-bot}

A **crypto DCA bot** makes recurring purchases of a fixed value, a method known as dollar-cost averaging. This TypeScript program previews purchase schedules, simulates them on historical candles and maintains a paper account as new cycles begin. It uses the [Siebly](https://siebly.io/) SDKs, starting with the Hyperliquid TypeScript SDK.

Only public market data is required. The program does not place orders on an exchange. For a Hyperliquid-specific program that can also send orders, see the [Hyperliquid DCA bot guide](/guides/hyperliquid-dca-bot).

## Crypto DCA bot SDKs for 10 exchanges {#exchanges}

| Exchange | SDK package | Value for `exchanges` | Bitcoin market | Quote currency |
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

Each exchange has a separate simulated account and budget. Amounts are expressed in that market's quote currency, and the program does not add values across different quote currencies. Hyperliquid and HTX use perpetual market prices to value simulated holdings; the calculation does not model perpetual funding or margin.

## Install and preview recurring crypto purchases {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `crypto-dca-bot.mts`. Preview the next four purchase cycles without making network requests:

```sh
node crypto-dca-bot.mts preview --assets BTC,ETH --weights 70,30 --amount 100 --budget 1000 --frequency weekly --cycles 4
```

`--amount` is the total for one cycle on each exchange, divided between assets according to `--weights`. Without weights, the program divides the amount equally. You can choose up to six assets. The default assets are BTC and ETH, and the default budget is 10,000 per exchange.

| Frequency | Purchase time, all in UTC | Candle interval |
| --- | --- | --- |
| `hourly` | Start of every hour | `1h` |
| `daily` | Every day at 00:00 | `1d` |
| `weekly` | Every Monday at 00:00 | `1d` |
| `biweekly` | Every second Monday at 00:00, counting from 5 January 1970 | `1d` |
| `monthly` | First day of every month at 00:00 | `1d` |

The default frequency is weekly.

## Simulate historical crypto dollar-cost averaging {#simulate}

```sh
node crypto-dca-bot.mts report --assets BTC --exchanges hyperliquid,binance,coinbase --frequency daily --lookback 30 --amount 20 --budget 600
node crypto-dca-bot.mts report --assets BTC,ETH --weights 70,30 --frequency weekly --lookback 90 --amount 100 --save exports/dca-data.json
```

Without `--exchanges`, the report covers all ten exchanges. `--lookback` is the number of closed candles, from 1 to 200. Defaults are 24 for hourly, 30 for daily, 90 for weekly and biweekly, and 180 for monthly purchases.

For each scheduled cycle, the historical simulation buys at the opening price of that cycle's candle:

- The amount allocated to an asset equals the cycle amount multiplied by its normalised weight.
- The purchased quantity equals the allocated amount divided by the purchase price.
- The average purchase price equals total spending divided by total quantity.
- The final value equals the accumulated quantity multiplied by the latest available closing price.

If any asset in a cycle has no candle, the program skips that cycle on that exchange and records the reason. It also skips a cycle when the remaining budget cannot cover the whole cycle.

`lumpSumValue` shows the value of a single hypothetical purchase made during the first completed DCA cycle, using the same total amount and asset weights. This lets you compare two ways of allocating the same spending. Both calculations exclude trading costs and slippage, and use fractional quantities without applying exchange order minimums.

## Export and recalculate saved DCA data {#exports}

```sh
node crypto-dca-bot.mts report --input exports/dca-data.json --frequency weekly --amount 50 --format csv --out exports/dca-purchases.csv
node crypto-dca-bot.mts report --input exports/dca-data.json --frequency biweekly --format html --out exports/dca-report.html
```

`--input` reads a dataset saved with `--save` and makes no network requests. You can change the frequency, amount, weights and budget. If you omit the frequency, saved daily data defaults to daily purchases and saved hourly data defaults to hourly purchases. JSON is the default output format. CSV contains one row per simulated asset purchase, and HTML shows a summary table. The program refuses to overwrite existing output files.

An incomplete dataset produces a report with exit code 2. If no candles are available, or an input is invalid, the exit code is 1.

## Run a persistent crypto DCA paper account {#paper}

```sh
node crypto-dca-bot.mts paper --state exports/dca-paper.json --assets BTC,ETH --weights 70,30 --exchanges hyperliquid,bybit --frequency daily --amount 100 --budget 1000
```

The first run immediately records a simulated purchase for the current cycle, using the latest closed candle's closing price. Later runs make no additional purchase until a new cycle begins:

```sh
node crypto-dca-bot.mts paper --state exports/dca-paper.json
node crypto-dca-bot.mts paper --state exports/dca-paper.json --cycles 60 --poll 60
```

Use `--cycles` to check repeatedly and `--poll` to set the number of seconds between checks, with a minimum of 10. Without these options, the paper command checks once, so it can also run from a scheduler.

If the program misses several cycles, it records only one purchase, for the most recent cycle. Each exchange is processed independently. If an exchange does not return the latest closed candle for every asset, the program retries that exchange on the next check without duplicating purchases on exchanges that already completed the cycle. Once the remaining budget is too small for another cycle, that exchange stops purchasing.

The state file is written atomically, and a lock prevents concurrent updates. If the process is forcibly stopped, confirm that it has ended before removing a remaining `.lock` file. Keep the original plan settings when resuming, or choose another `--state` file for a different plan.

## Check and export the paper account {#status}

```sh
node crypto-dca-bot.mts status --state exports/dca-paper.json
node crypto-dca-bot.mts status --state exports/dca-paper.json --format csv --out exports/dca-paper.csv
```

`status` reads the local file without network requests. Its valuation uses the last prices stored during paper processing.

## Run the crypto DCA bot on Hyperliquid Testnet {#testnet}

```sh
node crypto-dca-bot.mts report --testnet --assets BTC --frequency hourly --lookback 24
node crypto-dca-bot.mts paper --testnet --assets BTC --frequency daily --state exports/dca-testnet.json
```

With `--testnet`, the program uses Hyperliquid Testnet only. Add `--testnet` again when resuming its saved data or paper account. If you extend this program with private keys or exchange API keys, use strict IP whitelists wherever supported and grant only the minimum permissions required. Disable withdrawals.

## Serve crypto DCA simulations from a local API {#serve}

```sh
node crypto-dca-bot.mts serve --assets BTC,ETH --exchanges hyperliquid,binance --frequency daily --lookback 30 --port 8787
```

In another terminal:

```sh
curl 'http://127.0.0.1:8787/api/dca?amount=50'
curl 'http://127.0.0.1:8787/api/dca.csv'
curl 'http://127.0.0.1:8787/api/schedule?frequency=weekly'
```

| Endpoint | Response |
| --- | --- |
| `/` | HTML summary |
| `/api/dca` | JSON simulation report |
| `/api/dca.csv` | CSV of simulated purchases |
| `/api/schedule` | Next five scheduled cycles |

The endpoints accept the same plan settings as query parameters. The server listens on localhost, supports GET and HEAD, and caches downloaded candles for 30 seconds. Add `--input` to serve a saved dataset.

## Frequently asked questions {#faq}

### How do I build a crypto DCA bot?

Install the Siebly SDK for your exchange, download completed candles and divide a fixed purchase amount between your chosen assets at regular intervals. The complete TypeScript program in this guide simulates recurring purchases on Hyperliquid and nine other exchanges.

### Can I run a Bitcoin DCA simulation without an API key?

Yes. Run the report command with --assets BTC. The program uses public candle data and does not need exchange credentials.

### Which DCA schedules are supported?

The program supports hourly, daily, weekly, biweekly and monthly purchases. All schedules use UTC.

### Does this crypto DCA bot place live orders?

No. Historical simulations and the persistent paper account record simulated purchases only.

### What happens if the paper DCA bot is stopped and restarted?

The saved state prevents duplicate purchases for a cycle that has already completed. If one or more cycles were missed, the next run processes only the most recent scheduled cycle.

### How is a DCA bot different from a TWAP order?

A DCA bot repeats a fixed purchase amount over daily, weekly or other recurring intervals. TWAP orders divide a larger order into smaller parts over a specified execution period.

## Complete crypto DCA bot program {#complete-program}

<<< @/../examples/crypto-dca-bot.ts

## Related crypto trading bot guides {#related}

- [Hyperliquid DCA bot](/guides/hyperliquid-dca-bot): recurring purchases on Hyperliquid, including optional live orders.
- [Crypto paper trading API](/guides/crypto-paper-trading-api): simulate other order types across exchanges.
- [Crypto backtesting API](/guides/crypto-backtesting-api): test trading rules on historical candles.
- [Historical crypto data API](/guides/historical-crypto-data-api): download and store OHLCV candles.
- [Siebly crypto exchange SDKs](https://siebly.com/): find the SDK for each exchange.
- [Hyperliquid documentation](https://docs.siebly.com/hyperliquid/): explore the Hyperliquid TypeScript SDK.

## Crypto grid trading bot for 10 exchanges {#crypto-grid-bot}

To backtest or paper trade arithmetic and geometric grids on Hyperliquid and nine other exchanges, see the [crypto grid trading bot guide](/guides/crypto-grid-bot).

## Crypto TWAP API for 10 exchanges {#crypto-twap-api}

To schedule and simulate TWAP, VWAP and percentage-of-volume orders on Hyperliquid and nine other exchanges, see the [crypto TWAP API guide](/guides/crypto-twap-api).
