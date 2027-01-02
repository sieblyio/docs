---
title: "Bybit historical data API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Download Bybit historical candles, funding rates and open interest with the bybit-api TypeScript SDK. Store multiple symbols in SQLite, update saved data and export CSV or JSON."
faq:
  - q: "Does Bybit have a historical data API?"
    a: "Yes. The bybit-api SDK reads Bybit Spot, linear and inverse candles and Futures funding and open interest history."
  - q: "Can I download Bybit historical data as CSV?"
    a: "Yes. Download the data into SQLite, then run export with an output filename ending in .csv or .json."
  - q: "Do I need a Bybit API key for historical market data?"
    a: "No. This program downloads public market data without an API key."
---

# Bybit historical data API in TypeScript and Node.js {#bybit-historical-data-api}

Download Bybit historical market data into a local SQLite database with [bybit-api](https://www.npmjs.com/package/bybit-api), the [Siebly](https://siebly.io/) Bybit TypeScript SDK. The program saves Spot, linear and inverse perpetual and futures candles, plus funding rates, open interest and long/short account ratios. You can update the database later and export the saved records for charts or backtesting.

## Install the Bybit SDK and download historical candles {#install}

Use Node.js 24 or later. The program uses the built-in `node:sqlite` module.

```sh
npm install bybit-api
```

Save the [complete program](#complete-program) as `bybit-historical-data-api.mts`.

```sh
node bybit-historical-data-api.mts download --symbol BTCUSDT,ETHUSDT --interval 1h --days 7
node bybit-historical-data-api.mts download --category linear --symbol BTCUSDT --price mark --interval 15m --start 2026-12-01 --end 2026-12-08
node bybit-historical-data-api.mts download --category inverse --symbol BTCUSD --interval 1d --days 30
```

`--category` defaults to `spot`. Linear contracts include USDT and USDC perpetuals and futures, such as `BTCUSDT`. For inverse contracts, use a symbol such as `BTCUSD`. `getKline()` returns up to 1,000 candles per request. `--price mark` and `--price index` call `getMarkPriceKline()` and `getIndexPriceKline()` for linear and inverse contracts. Daily candles start at 00:00 UTC.

Separate several symbols with commas to download them together. Available intervals are `1m`, `5m`, `15m`, `30m`, `1h`, `4h` and `1d`. The default interval is one hour and the default range is seven days.

Dates without a time are read as midnight UTC. The start is included and the end is excluded. Only closed candles that fall entirely within the requested range are saved.

## Download Bybit funding and open interest history {#derivatives}

```sh
node bybit-historical-data-api.mts download --kind funding --category linear --symbol BTCUSDT --days 30
node bybit-historical-data-api.mts download --kind open-interest --category linear --symbol BTCUSDT --interval 1h --days 7
node bybit-historical-data-api.mts download --kind long-short --category linear --symbol BTCUSDT --interval 4h --days 30
```

`getFundingRateHistory()` returns up to 200 funding settlements per request. Open interest and long/short ratio requests follow Bybit's cursor to retrieve earlier records. For these two data types, use `5m`, `15m`, `30m`, `1h`, `4h` or `1d`.

Open interest includes `openInterest` and, when Bybit returns it, `singleOpenInterest`. Long/short records contain `buyRatio` and `sellRatio`. Funding rates are saved as decimal fractions: a rate of `0.0001` is 0.01%.

## Update saved Bybit historical data {#update}

```sh
node bybit-historical-data-api.mts list
node bybit-historical-data-api.mts update
node bybit-historical-data-api.mts update --series 1
node bybit-historical-data-api.mts download --symbol BTCUSDT --interval 1h --start 2026-11-01
node bybit-historical-data-api.mts inspect --series 1
```

The default database is `bybit-history.sqlite`. Pass `--db` to use another file. `list` prints the ID of each series.

`update` downloads data up to the current time, or up to the last closed interval for candles. Without `--series`, it updates every series in the database. It also re-reads the last day of saved data to collect records that were published late.

Running `download` again with the same settings extends the existing series backwards or forwards, provided the requested range overlaps or touches the saved range. The program rejects a disconnected range for the same series; use another database to keep that separate download.

Each series is written in one SQLite transaction. If a request fails, that series remains as it was before the command. The program waits 250 milliseconds before each request, adjustable with `--delay`, and retries temporary errors and rate limits up to three times.

`inspect` reads only the local database and reports missing candles without filling the gaps. Bybit determines how far back each data type is retained. If older records are unavailable, the downloaded series contains only the records returned by the API.

## Export Bybit historical data to CSV or JSON {#export}

```sh
node bybit-historical-data-api.mts export --series 1 --out exports/bybit-btc.csv
node bybit-historical-data-api.mts export --series 1 --resample 4h --out exports/bybit-btc-4h.json
node bybit-historical-data-api.mts export --series 1 --start 2026-12-01 --end 2026-12-02
```

An existing export file is never overwritten. Resampling combines candles into a larger interval and skips groups that do not contain every source candle.

## Download Bybit Testnet historical data {#testing}

```sh
node bybit-historical-data-api.mts download --network testnet --symbol BTCUSDT --interval 1h --days 1
```

Add `--network testnet` to download from Bybit Testnet. Testnet and Mainnet records are stored as separate series.

## Frequently asked questions {#faq}

### Does Bybit have a historical data API?

Yes. The bybit-api SDK reads Bybit Spot, linear and inverse candles and Futures funding and open interest history.

### Can I download Bybit historical data as CSV?

Yes. Download the data into SQLite, then run export with an output filename ending in .csv or .json.

### Do I need a Bybit API key for historical market data?

No. This program downloads public market data without an API key.

## Complete Bybit historical data program {#complete-program}

<<< @/../examples/bybit-historical-data-api.ts

## Related Bybit data guides {#related}

- [Bybit market data API](/guides/market-data)
- [Bybit Futures API](/guides/bybit-futures-api)
- [Bybit trading bot](/guides/bybit-trading-bot)
- [Bitget historical data API](https://docs.siebly.com/bitget/guides/bitget-historical-data-api.html)
- [Historical crypto data API for 10 exchanges](https://docs.siebly.com/hyperliquid/guides/historical-crypto-data-api.html)
- [Bybit SDK on Siebly.com](https://siebly.com/sdk/bybit/)
