---
title: "Binance historical data API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Download Binance historical market data with the binance TypeScript SDK. Store multiple symbols in SQLite, update saved candles and export Binance data to CSV or JSON."
faq:
  - q: "Does Binance have a historical data API?"
    a: "Yes. The binance SDK reads Binance Spot, USD-M Futures and COIN-M Futures candles and Futures funding history."
  - q: "Can I download Binance historical data to CSV?"
    a: "Yes. Download the data into SQLite, then run export with an output filename ending in .csv or .json."
  - q: "Do I need a Binance API key for historical market data?"
    a: "No. This program downloads public market data without an API key."
---

# Binance historical data API in TypeScript and Node.js

Download Binance Spot, USD-M Futures and COIN-M Futures candles, mark and index price candles, and historical funding rates into a local SQLite database with [binance](https://www.npmjs.com/package/binance), the [Siebly](https://siebly.io/) Binance TypeScript SDK. Update the database later and export the saved records for charts or backtesting.

For current prices and live updates, start with the [Binance API guide](/guides/binance-api-nodejs).

## Install the Binance SDK and download historical candles {#install}

Use Node.js 24 or later. The program uses the built-in `node:sqlite` module.

```sh
npm install binance
```

Save the [complete program](#complete-program) as `binance-historical-data-api.mts`.

```sh
node binance-historical-data-api.mts download --symbol BTCUSDT,ETHUSDT --interval 1h --days 7
node binance-historical-data-api.mts download --category usdm-futures --symbol BTCUSDT --interval 15m --start 2026-12-01 --end 2026-12-08
node binance-historical-data-api.mts download --category coinm-futures --symbol BTCUSD_PERP --interval 4h --days 7
```

The default category is `spot`. Spot uses `MainClient.getKlines()`, USD-M Futures uses `USDMClient.getKlines()` and COIN-M Futures uses `CoinMClient.getKlines()`. Each page requests up to 1,000 Spot candles or 500 Futures candles.

Saved candles include open, high, low, close, volume, quote volume and trade count. Spot and USD-M Futures report volume in the base asset and quote volume in the quote asset. COIN-M Futures report volume as a number of contracts; the exported `quoteVolume` field contains the COIN-M base asset volume.

Separate several symbols with commas to download them together. Available intervals are `1m`, `5m`, `15m`, `30m`, `1h`, `4h` and `1d`. The default interval is one hour and the default range is seven days.

Dates without a time are read as midnight UTC. The start is included and the end is excluded. Only closed candles that fall entirely within the requested range are saved.

## Download Binance funding history and mark price candles {#derivatives}

```sh
node binance-historical-data-api.mts download --kind funding --category usdm-futures --symbol BTCUSDT --days 30
node binance-historical-data-api.mts download --kind funding --category coinm-futures --symbol BTCUSD_PERP --days 30
node binance-historical-data-api.mts download --category usdm-futures --symbol BTCUSDT --price mark --interval 1h --days 7
node binance-historical-data-api.mts download --category usdm-futures --symbol BTCUSDT --price index --interval 1h --days 7
node binance-historical-data-api.mts download --category coinm-futures --symbol BTCUSD_PERP --price mark --interval 1h --days 7
```

`getFundingRateHistory()` downloads funding settlements from oldest to newest. Funding rates are saved as decimal fractions: `0.0001` is 0.01%. Mark and index price series are stored separately from traded price candles and leave volume and trade counts empty.

## Update saved Binance historical data {#update}

```sh
node binance-historical-data-api.mts list
node binance-historical-data-api.mts update
node binance-historical-data-api.mts update --series 1
node binance-historical-data-api.mts inspect --series 1
```

The default database is `binance-history.sqlite`. Pass `--db` to use another file. `list` prints the ID of each series.

`update` downloads new data up to the current time, or up to the last closed interval for candles. Without `--series`, it updates every series in the database. It also re-reads the last day of saved data to collect records that were published late.

Running `download` again with the same settings extends the existing series backwards or forwards, provided the requested range overlaps or touches the saved range. The program rejects a disconnected range for the same series; use another database to keep that separate download.

Each series is written in one SQLite transaction. If a request fails, that series remains as it was before the command. The program waits 250 milliseconds before each request, adjustable with `--delay`, and retries temporary errors and rate limits up to three times.

`inspect` reads only the local database and reports missing candles without filling the gaps.

## Download Binance demo historical data {#testing}

```sh
node binance-historical-data-api.mts download --network demo --interval 1h --days 1
```

Add `--network demo` to download from Binance demo trading. Demo and live market data are stored as separate series.

## Export Binance historical data to CSV or JSON {#export}

```sh
node binance-historical-data-api.mts export --series 1 --out exports/binance-btc.csv
node binance-historical-data-api.mts export --series 1 --resample 4h --out exports/binance-btc-4h.json
```

An existing export file is never overwritten. Resampling combines candles into a larger interval aligned to UTC and skips groups that do not contain every source candle.

## Frequently asked questions {#faq}

### Does Binance have a historical data API?

Yes. The binance SDK reads Binance Spot, USD-M Futures and COIN-M Futures candles and Futures funding history.

### Can I download Binance historical data to CSV?

Yes. Download the data into SQLite, then run export with an output filename ending in .csv or .json.

### Do I need a Binance API key for historical market data?

No. This program downloads public market data without an API key.

## Complete Binance historical data program {#complete-program}

<<< @/../examples/binance-historical-data-api.ts

## Related Binance data guides {#related}

- [Binance market data API](/guides/market-data)
- [Binance Spot API](/guides/binance-spot-api)
- [Binance Futures API](/guides/futures-api)
- [Binance funding rate API](/guides/binance-funding-rate-api)
- [Binance SDK on Siebly.com](https://siebly.com/sdk/binance/)
- [Historical crypto data API for 10 exchanges](https://docs.siebly.com/hyperliquid/guides/historical-crypto-data-api.html)
