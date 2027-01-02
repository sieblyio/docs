---
title: "Gate.io historical data API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Download Gate.io historical market data with the gateio-api TypeScript SDK. Save Spot and Futures candles, mark and index prices and funding rates in SQLite, then export CSV or JSON."
faq:
  - q: "Does Gate.io have a historical data API?"
    a: "Yes. The gateio-api SDK reads public Gate.io Spot and Futures candles, Futures mark and index prices and funding rate history."
  - q: "Can I download Gate.io historical data to CSV?"
    a: "Yes. Download the data into SQLite, then run export with an output filename ending in .csv or .json."
  - q: "Do I need a Gate.io API key for historical market data?"
    a: "No. This program downloads public market data without an API key."
  - q: "How far back does the Gate.io historical data API go?"
    a: "Gate.io returns the most recent 10,000 candles for each interval and 180 days of Futures funding history. Save data locally and update it regularly to build a longer archive."
---

# Gate.io historical data API in TypeScript and Node.js

Download Gate.io Spot and Futures candles, Futures mark and index prices and funding history into a local SQLite database with [gateio-api](https://www.npmjs.com/package/gateio-api), the Gate.io TypeScript SDK from [Siebly](https://siebly.com/). Update the database later and export the saved records for charts or backtesting.

## Install the Gate.io SDK and download historical candles {#install}

Use Node.js 24 or later. The program uses the built-in `node:sqlite` module.

```sh
npm install gateio-api
```

Save the [complete program](#complete-program) as `gateio-historical-data-api.mts`.

```sh
node gateio-historical-data-api.mts download --symbol BTC_USDT,ETH_USDT --interval 1h --days 7
node gateio-historical-data-api.mts download --category usdt --symbol BTC_USDT --interval 1m --days 2
node gateio-historical-data-api.mts download --category btc --symbol BTC_USD --interval 4h --days 14
node gateio-historical-data-api.mts download --category usdt --symbol BTC_USDT --price mark --interval 1h --days 7
node gateio-historical-data-api.mts download --category usdt --symbol BTC_USDT --price index --interval 1h --days 7
node gateio-historical-data-api.mts download --category usdt --kind funding --symbol BTC_USDT --days 40
```

Separate several symbols with commas to download them together. Available intervals are `1m`, `5m`, `15m`, `30m`, `1h`, `4h` and `1d`. The default interval is one hour and the default range is seven days.

Dates without a time are read as midnight UTC. The start is included and the end is excluded. Only closed candles that fall entirely within the requested range are saved.

## Gate.io Spot and Futures candles {#formats}

The default category is `spot`. Choose `usdt` for USDT-settled perpetual futures or `btc` for BTC-settled perpetual futures. The program requests up to 1,000 candles at a time with `RestClient.getSpotCandles()` or `RestClient.getFuturesCandles()`.

Gate.io Spot candles return the timestamp, quote turnover, close, high, low, open and base volume. Futures candles use named fields. The program converts both formats, including their timestamps in seconds, into the same records with timestamps in milliseconds. Spot volume is in the base currency, and Futures volume is in contracts.

For Futures, add `--price mark` or `--price index` to download mark or index price candles. Pass the normal contract name; the program adds the required `mark_` or `index_` prefix. Each price type is stored as a separate series.

Gate.io provides only the most recent 10,000 candles for an interval. The program stops with an error if the requested start is older than that. Use a larger interval, such as `1h`, `4h` or `1d`, for a longer period. Regular updates let you keep older candles in your own database after they are no longer available from the API.

## Download Gate.io funding rate history {#funding}

Use `--kind funding` with `--category usdt` or `--category btc`. The program calls `RestClient.getFundingRates()` in windows of up to 30 days and splits any window that returns the maximum of 1,000 records. Gate.io retains funding history for 180 days, so this program accepts starting times within the last 179 days.

## Update saved Gate.io historical data {#update}

```sh
node gateio-historical-data-api.mts list
node gateio-historical-data-api.mts update
node gateio-historical-data-api.mts update --series 1
node gateio-historical-data-api.mts inspect --series 1
```

The default database is `gateio-history.sqlite`. Pass `--db` to use another file. `list` prints the ID of each series.

`update` downloads new data up to the current time, or up to the last closed interval for candles. Without `--series`, it updates every series in the database. It also re-reads the last day of saved data to collect records that were published late.

Running `download` again with the same settings extends the existing series backwards or forwards, provided the requested range overlaps or touches the saved range. The program rejects a disconnected range for the same series; use another database to keep that separate download.

Each series is written in one SQLite transaction. If a request fails, that series remains as it was before the command. The program waits 250 milliseconds before each request, adjustable with `--delay`, and retries temporary errors and rate limits up to three times.

If you update a saved Spot or Futures series after a long pause and the last saved day is outside the available window, the update fails without changing the database. Download recent data into a separate database in that case.

`inspect` reads only the local database and reports missing candles without filling the gaps.

## Export Gate.io historical data to CSV or JSON {#export}

```sh
node gateio-historical-data-api.mts export --series 1 --out exports/gateio-btc.csv
node gateio-historical-data-api.mts export --series 1 --resample 4h --out exports/gateio-btc-4h.json
```

An existing export file is never overwritten. Resampling combines candles into a larger interval aligned to UTC and skips groups that do not contain every source candle.

## Frequently asked questions {#faq}

### Does Gate.io have a historical data API?

Yes. The gateio-api SDK reads public Gate.io Spot and Futures candles, Futures mark and index prices and funding rate history.

### Can I download Gate.io historical data to CSV?

Yes. Download the data into SQLite, then run export with an output filename ending in .csv or .json.

### Do I need a Gate.io API key for historical market data?

No. This program downloads public market data without an API key.

### How far back does the Gate.io historical data API go?

Gate.io returns the most recent 10,000 candles for each interval and 180 days of Futures funding history. Save data locally and update it regularly to build a longer archive.

## Complete Gate.io historical data program {#complete-program}

<<< @/../examples/gateio-historical-data-api.ts

## Related Gate.io data guides {#related}

- [Gate.io market data API](/guides/market-data)
- [Gate.io Spot API](/guides/gateio-spot-api)
- [Gate.io Futures API](/guides/gateio-futures-api)
- [Gate.io SDK on Siebly.com](https://siebly.com/sdk/gateio/)
- [Historical crypto data API for 10 exchanges](https://docs.siebly.com/hyperliquid/guides/historical-crypto-data-api.html)
