---
title: "Bitget historical data API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Download Bitget historical candles, funding rates and open interest with the bitget-api TypeScript SDK. Store multiple symbols in SQLite, update saved data and export CSV or JSON."
faq:
  - q: "Does Bitget have a historical data API?"
    a: "Yes. The bitget-api SDK reads Bitget Spot and Futures candles and Futures funding and open interest history."
  - q: "Can I download Bitget historical data as CSV?"
    a: "Yes. Download the data into SQLite, then run export with an output filename ending in .csv or .json."
  - q: "Do I need a Bitget API key for historical market data?"
    a: "No. This program downloads public market data without an API key."
---

# Bitget historical data API in TypeScript and Node.js {#bitget-historical-data-api}

Download Bitget historical market data into a local SQLite database with [bitget-api](https://www.npmjs.com/package/bitget-api), the [Siebly](https://siebly.io/) Bitget TypeScript SDK. The program saves Spot, USDT-margined, USDC-margined and coin-margined Futures candles, plus Futures funding rates and open interest. You can update the database later and export the saved records for charts or backtesting.

## Install the Bitget SDK and download historical candles {#install}

Use Node.js 24 or later. The program uses the built-in `node:sqlite` module.

```sh
npm install bitget-api
```

Save the [complete program](#complete-program) as `bitget-historical-data-api.mts`.

```sh
node bitget-historical-data-api.mts download --symbol BTCUSDT,ETHUSDT --interval 1h --days 7
node bitget-historical-data-api.mts download --category usdt-futures --symbol BTCUSDT --price mark --interval 15m --start 2026-12-01 --end 2026-12-08
node bitget-historical-data-api.mts download --category usdc-futures --symbol BTCPERP --interval 1h --days 3
node bitget-historical-data-api.mts download --category coin-futures --symbol BTCUSD_CM --interval 4h --days 7
```

`--category` defaults to `spot`. The Futures categories are `usdt-futures`, `usdc-futures` and `coin-futures`. The program uses `RestClientV3.getHistoryCandles()`, which returns up to 100 candles per request. For Futures, `--price mark` and `--price index` save mark and index price candles.

Bitget's `1D` historical candles start at 16:00 UTC. The program saves those timestamps and aligns daily candle boundaries to them. All saved timestamps remain in UTC.

Separate several symbols with commas to download them together. Available intervals are `1m`, `5m`, `15m`, `30m`, `1h`, `4h` and `1d`. The default interval is one hour and the default range is seven days.

Dates without a time are read as midnight UTC. The start is included and the end is excluded. Only closed candles that fall entirely within the requested range are saved.

## Download Bitget funding and open interest history {#derivatives}

```sh
node bitget-historical-data-api.mts download --kind funding --category usdt-futures --symbol BTCUSDT --days 30
node bitget-historical-data-api.mts download --kind open-interest --category usdt-futures --symbol BTCUSDT --interval 1h --days 1
```

`getHistoryFundingRate()` returns funding settlements in pages of up to 100 records. Bitget returns these records inside `resultList` in the current Unified Trading Account API response; the program also accepts an array. Funding rates are decimal fractions: a rate of `0.0001` is 0.01%.

`getOpenInterestHistory()` returns a limited set of recent open interest records for the selected interval. The program uses this endpoint for `usdt-futures`. Download open interest regularly and run `update` to accumulate a longer history in SQLite. Available open interest intervals are `5m`, `15m`, `30m`, `1h`, `4h` and `1d`. When updating, the program cannot recover open interest records that Bitget no longer returns.

## Update saved Bitget historical data {#update}

```sh
node bitget-historical-data-api.mts list
node bitget-historical-data-api.mts update
node bitget-historical-data-api.mts update --series 1
node bitget-historical-data-api.mts download --symbol BTCUSDT --interval 1h --start 2026-11-01
node bitget-historical-data-api.mts inspect --series 1
```

The default database is `bitget-history.sqlite`. Pass `--db` to use another file. `list` prints the ID of each series.

`update` downloads data up to the current time, or up to the last closed interval for candles. Without `--series`, it updates every series in the database. It also re-reads the last day of saved data to collect records that were published late.

Running `download` again with the same settings extends the existing series backwards or forwards, provided the requested range overlaps or touches the saved range. The program rejects a disconnected range for the same series; use another database to keep that separate download.

Each series is written in one SQLite transaction. If a request fails, that series remains as it was before the command. The program waits 250 milliseconds before each request, adjustable with `--delay`, and retries temporary errors and rate limits up to three times.

`inspect` reads only the local database and reports missing candles without filling the gaps. Bitget historical candle endpoints retain a limited period for each interval. Run `update` regularly to keep collecting candles, and use `inspect` to check for missing intervals.

## Export Bitget historical data to CSV or JSON {#export}

```sh
node bitget-historical-data-api.mts export --series 1 --out exports/bitget-btc.csv
node bitget-historical-data-api.mts export --series 1 --resample 4h --out exports/bitget-btc-4h.json
node bitget-historical-data-api.mts export --series 1 --start 2026-12-01 --end 2026-12-02
```

An existing export file is never overwritten. Resampling combines candles into a larger interval and skips groups that do not contain every source candle. Resampled daily candles also start at 16:00 UTC.

## Download Bitget demo historical data {#testing}

```sh
node bitget-historical-data-api.mts download --network demo --symbol BTCUSDT --interval 1h --days 1
```

Add `--network demo` to download from Bitget demo trading. Demo and live market data are stored as separate series.

## Frequently asked questions {#faq}

### Does Bitget have a historical data API?

Yes. The bitget-api SDK reads Bitget Spot and Futures candles and Futures funding and open interest history.

### Can I download Bitget historical data as CSV?

Yes. Download the data into SQLite, then run export with an output filename ending in .csv or .json.

### Do I need a Bitget API key for historical market data?

No. This program downloads public market data without an API key.

## Complete Bitget historical data program {#complete-program}

<<< @/../examples/bitget-historical-data-api.ts

## Related Bitget data guides {#related}

- [Bitget market data API](/guides/market-data)
- [Bitget Futures API](/guides/bitget-futures-api)
- [Bitget trading bot](/guides/bitget-trading-bot)
- [Bybit historical data API](https://docs.siebly.com/bybit/guides/bybit-historical-data-api.html)
- [Historical crypto data API for 10 exchanges](https://docs.siebly.com/hyperliquid/guides/historical-crypto-data-api.html)
- [Bitget SDK on Siebly.com](https://siebly.com/sdk/bitget/)
