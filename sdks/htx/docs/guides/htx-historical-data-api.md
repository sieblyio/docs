---
title: "HTX historical data API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Download HTX historical market data with the @siebly/htx-api TypeScript SDK. Store Spot and perpetual swap candles and funding history in SQLite, update saved data and export CSV or JSON."
faq:
  - q: "Does HTX have a historical data API?"
    a: "Yes. The @siebly/htx-api SDK reads public HTX Spot and USDT-margined perpetual swap candles and public swap funding history."
  - q: "Can I download HTX historical data to CSV?"
    a: "Yes. Download the data into SQLite, then run export with an output filename ending in .csv or .json."
  - q: "Do I need an HTX API key for historical market data?"
    a: "No. This program downloads public market data without an API key."
  - q: "Can I download old HTX Spot candles?"
    a: "HTX Spot returns the latest 2,000 candles for the selected interval. HTX perpetual swaps accept start and end times, so the program can page through a specified date range for those markets."
---

# HTX historical data API in TypeScript and Node.js

Download HTX Spot and USDT-margined perpetual swap candles and swap funding history into a local SQLite database with [@siebly/htx-api](https://www.npmjs.com/package/@siebly/htx-api), the HTX TypeScript SDK from [Siebly](https://siebly.io/). Update the database later and export the saved records for charts or backtesting.

## Install the HTX SDK and download historical candles {#install}

Use Node.js 24 or later. The program uses the built-in `node:sqlite` module.

```sh
npm install @siebly/htx-api
```

Save the [complete program](#complete-program) as `htx-historical-data-api.mts`.

```sh
node htx-historical-data-api.mts download --symbol BTC-USDT,ETH-USDT --interval 1h --days 7
node htx-historical-data-api.mts download --category swap --symbol BTC-USDT --interval 5m --start 2026-12-01 --end 2026-12-08
node htx-historical-data-api.mts download --category spot --symbol btcusdt --interval 1d --days 365
node htx-historical-data-api.mts download --category swap --kind funding --symbol BTC-USDT --days 30
```

Separate several symbols with commas to download them together. Available intervals are `1m`, `5m`, `15m`, `30m`, `1h`, `4h` and `1d`. The default interval is one hour and the default range is seven days.

Dates without a time are read as midnight UTC. The start is included and the end is excluded. Only closed candles that fall entirely within the requested range are saved.

## HTX Spot and perpetual swap candles {#formats}

The default category is `swap`, which uses `FuturesClient.getLinearSwapKlines()` for USDT-margined perpetual swaps such as `BTC-USDT`. The program splits the date range into requests of up to 1,000 candles.

Use `--category spot` to call `SpotClient.getKlines()`. HTX Spot returns only the latest 2,000 candles for an interval and does not accept a historical date range. The program reads those candles and filters them to your dates, stopping with an error if the start is outside this window. To accumulate more Spot history, save regular updates in SQLite or choose a larger interval.

Both markets return candle start times in Unix seconds, which the program converts to milliseconds. The saved `volume` is HTX's `amount` field, the quantity in the base currency. `turnover` is the quote currency value, and `trades` is the number of trades.

## Download HTX funding rate history {#funding}

Use `--kind funding --category swap`. `FuturesClient.getLinearSwapHistoricalFundingRate()` returns settlement records newest first, 50 per page. The program reads subsequent pages until it passes the start of your date range or HTX has no more pages. Older records that HTX no longer returns are not included.

## Update saved HTX historical data {#update}

```sh
node htx-historical-data-api.mts list
node htx-historical-data-api.mts update
node htx-historical-data-api.mts update --series 1
node htx-historical-data-api.mts inspect --series 1
```

The default database is `htx-history.sqlite`. Pass `--db` to use another file. `list` prints the ID of each series.

`update` downloads new data up to the current time, or up to the last closed interval for candles. Without `--series`, it updates every series in the database. It also re-reads the last day of saved data to collect records that were published late.

Running `download` again with the same settings extends the existing series backwards or forwards, provided the requested range overlaps or touches the saved range. The program rejects a disconnected range for the same series; use another database to keep that separate download.

Each series is written in one SQLite transaction. If a request fails, that series remains as it was before the command. The program waits 250 milliseconds before each request, adjustable with `--delay`, and retries temporary errors and rate limits up to three times.

If a Spot series has not been updated for so long that its last saved day is no longer among the latest 2,000 candles, the update fails and keeps the existing records.

`inspect` reads only the local database and reports missing candles without filling the gaps.

## Export HTX historical data to CSV or JSON {#export}

```sh
node htx-historical-data-api.mts export --series 1 --out exports/htx-btc.csv
node htx-historical-data-api.mts export --series 1 --resample 4h --out exports/htx-btc-4h.json
```

An existing export file is never overwritten. Resampling combines candles into a larger interval aligned to UTC and skips groups that do not contain every source candle.

## Frequently asked questions {#faq}

### Does HTX have a historical data API?

Yes. The @siebly/htx-api SDK reads public HTX Spot and USDT-margined perpetual swap candles and public swap funding history.

### Can I download HTX historical data to CSV?

Yes. Download the data into SQLite, then run export with an output filename ending in .csv or .json.

### Do I need an HTX API key for historical market data?

No. This program downloads public market data without an API key.

### Can I download old HTX Spot candles?

HTX Spot returns the latest 2,000 candles for the selected interval. HTX perpetual swaps accept start and end times, so the program can page through a specified date range for those markets.

## Complete HTX historical data program {#complete-program}

<<< @/../examples/htx-historical-data-api.ts

## Related HTX data guides {#related}

- [HTX market data API](/guides/market-data)
- [HTX Spot API](/guides/htx-spot-api)
- [HTX Futures API](/guides/htx-futures-api)
- [HTX account balance API](/guides/htx-account-balance-api)
- [HTX SDK on Siebly.com](https://siebly.com/sdk/htx/)
- [Historical crypto data API for 10 exchanges](https://docs.siebly.com/hyperliquid/guides/historical-crypto-data-api.html)
