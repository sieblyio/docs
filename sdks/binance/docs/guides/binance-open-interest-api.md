---
title: "Binance Open Interest API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Get current and historical Binance open interest, long/short ratios, taker volume and liquidations in TypeScript with the Siebly Binance SDK. Export CSV and JSON without an API key."
---

# Binance Open Interest API in TypeScript and Node.js {#binance-open-interest-api}

Read current and historical Binance open interest with the [`binance`](https://www.npmjs.com/package/binance) Binance TypeScript SDK from [Siebly](https://siebly.io/). The [complete program](#complete-open-interest-program) combines open interest with long/short ratios, taker buy and sell volume and futures basis, ranks contracts by changes, reads COIN-M contracts and records live liquidations.

Open interest is the number of futures contracts that remain open. It increases when new positions are opened and decreases when positions are closed. Unlike trading volume, it measures outstanding positions rather than the amount traded over a period. All market data in this guide is public and requires no API key.

## Install and get current Binance open interest {#install}

Use Node.js 24 or later.

```sh
npm install binance
```

Save the complete program as `binance-open-interest-api.mts` and run:

```sh
node binance-open-interest-api.mts current --symbols BTCUSDT,ETHUSDT --format table
```

| Data                                 | SDK method                              |
| ------------------------------------ | --------------------------------------- |
| Current open interest                | `getOpenInterest()`                     |
| Historical open interest             | `getOpenInterestStatistics()`           |
| Global long/short account ratio      | `getGlobalLongShortAccountRatio()`      |
| Top trader long/short account ratio  | `getTopTradersLongShortAccountRatio()`  |
| Top trader long/short position ratio | `getTopTradersLongShortPositionRatio()` |
| Taker buy and sell volume            | `getTakerBuySellVolume()`               |
| Futures basis                        | `getBasis()`                            |

For USD-M contracts, current open interest is expressed in the base asset. Multiplying it by the mark price gives its value in the quote asset.

## Download historical Binance open interest {#history}

```sh
node binance-open-interest-api.mts history --symbols BTCUSDT,ETHUSDT --period 1h --days 7 --out exports/open-interest.json
node binance-open-interest-api.mts history --symbols BTCUSDT --period 5m --days 2 --format csv --out exports/btc-5m.csv
```

Periods are `5m`, `15m`, `30m`, `1h`, `2h`, `4h`, `6h`, `12h` and `1d`. Use `--from` and `--to` with ISO dates or timestamps to select an exact range. Binance provides the latest 30 days of these statistics.

Each request returns at most 500 records. The program divides the requested range into windows and joins every series by timestamp. Some datasets are published slightly later than others; a value that is not yet available is exported as `null` rather than copied from a neighbouring period. `changePercent` is the change in open interest quantity since the previous row.

Long/short data has three different meanings:

- The global ratio compares accounts holding net long and net short positions.
- The top trader account ratio makes the same comparison for Binance's top traders.
- The top trader position ratio compares the sizes of top traders' long and short positions.

## Find contracts with the largest open interest changes {#scan}

```sh
node binance-open-interest-api.mts scan --limit 10 --sort value --format table
node binance-open-interest-api.mts scan --symbols BTCUSDT,ETHUSDT,SOLUSDT --period 4h --days 2 --sort change
```

Without `--symbols`, the scan selects the most actively traded perpetual contracts for the quote asset, `USDT` by default. Change the quote asset with `--quote USDC`. Sort by `value`, `increase`, `decrease` or absolute `change`. The output also includes the 24-hour price change. The open interest change covers the period you selected, which can differ from the 24-hour price period. If one contract fails, its row contains an error and the scan continues.

## Read COIN-M open interest and insurance funds {#coin-m}

```sh
node binance-open-interest-api.mts coinm --symbols BTCUSD,ETHUSD --period 1h --limit 24 --format table
node binance-open-interest-api.mts insurance --symbols BTCUSDT --format table
```

COIN-M open interest is measured in contracts. The program reads each contract's size from exchange information and converts contracts into USD and coin values. Several contracts can share one insurance fund, so do not add the same fund together when reading multiple symbols.

## Monitor Binance open interest changes {#monitor}

```sh
node binance-open-interest-api.mts monitor --symbols BTCUSDT,ETHUSDT --interval 60 --count 60 --threshold 1 --out exports/monitor.jsonl
```

`monitor` writes JSON Lines at each interval, in seconds. It sets `alert` when open interest changes by at least `--threshold` percent from the previous alert or the initial reading, then resets that baseline. A failed poll is reported and the next poll tries again.

## Stream Binance liquidations {#liquidations}

```sh
node binance-open-interest-api.mts liquidations --seconds 300 --min-value 10000 --out exports/liquidations.jsonl
node binance-open-interest-api.mts liquidations --symbols BTCUSDT --seconds 60
node binance-open-interest-api.mts liquidations --market coinm --seconds 60
```

A liquidation sell order closes a long position, and a liquidation buy order closes a short position. The program filters output by `--min-value` and prints a summary when it stops. Summaries include all received events for the selected symbols. Binance's liquidation streams publish only the latest liquidation order per symbol in each 1,000 ms period, so treat the totals as a record of received events rather than every liquidation.

## Summarise and retain open interest history {#archive}

```sh
node binance-open-interest-api.mts summary --symbols BTCUSDT --days 7 --group day --format table
node binance-open-interest-api.mts merge --input exports/week1.json,exports/week2.json --out exports/combined.json
node binance-open-interest-api.mts summary --input exports/combined.json --format csv
```

To retain more than 30 days, save JSON exports on a schedule and combine them with `merge`. Later files replace earlier rows with the same symbol and time. Summaries group data by symbol or by UTC day. Saved output files are never overwritten.

## Run a local Binance open interest dashboard {#dashboard}

```sh
node binance-open-interest-api.mts serve --port 3000 --symbols BTCUSDT,ETHUSDT
```

Open `http://127.0.0.1:3000`. The read-only server listens only on localhost and provides `/api/current`, `/api/history`, `/api/summary` and `/api/scan`. Add `?symbols=SOLUSDT` to the first three paths to change the contract, or use `?format=csv` to download CSV. Responses are cached for 15 seconds.

## Frequently asked questions {#faq}

### Does the Binance open interest API require an API key?

No. Current and historical open interest, long/short ratios and public liquidation streams do not require authentication.

### How far back does Binance open interest history go?

The statistics endpoints return the latest 30 days. Store exports regularly to build a longer history.

### Is Binance open interest the same as volume?

No. Open interest counts positions that are still open. Trading volume counts contracts traded during a period.

### Can I use this program on Binance Testnet?

The program uses production market data. Binance Testnet can return current open interest but did not return the historical statistics used by this program when these examples were tested.

## Complete open interest API program {#complete-open-interest-program}

<<< @/../examples/binance-open-interest-api.ts

## Where to go next {#next-steps}

- [Read Binance futures data and manage futures orders](/guides/futures-api)
- [Stream Binance market data over WebSocket](https://docs.siebly.com/binance/guides/websockets.html)
- [Compare crypto futures data across 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-futures-api.html)
- [Explore Siebly SDKs for other exchanges](https://siebly.com/)

## Cross-exchange crypto open interest API {#crypto-open-interest-api}

To compare Binance open interest with Hyperliquid and eight other exchanges, see the [crypto open interest API guide](https://docs.siebly.com/hyperliquid/guides/crypto-open-interest-api.html).
