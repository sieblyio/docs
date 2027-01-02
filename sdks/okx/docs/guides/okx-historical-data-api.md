---
title: "OKX historical data API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Download OKX historical market data with the okx-api TypeScript SDK. Store multiple symbols in SQLite, update saved candles and export OKX data to CSV or JSON."
faq:
  - q: "Does OKX have a historical data API?"
    a: "Yes. The okx-api SDK reads OKX Spot, perpetual swap and Futures candles and perpetual swap funding history."
  - q: "Can I download OKX historical data to CSV?"
    a: "Yes. Download the data into SQLite, then run export with an output filename ending in .csv or .json."
  - q: "Do I need a OKX API key for historical market data?"
    a: "No. This program downloads public market data without an API key."
---

# OKX historical data API in TypeScript and Node.js

Download OKX Spot, perpetual swap and Futures candles, mark price candles and historical funding rates into a local SQLite database with [okx-api](https://www.npmjs.com/package/okx-api), the [Siebly](https://siebly.com/) OKX TypeScript SDK. Update the database later and export the saved records for charts or backtesting.

## Install the OKX SDK and download historical candles {#install}

Use Node.js 24 or later. The program uses the built-in `node:sqlite` module.

```sh
npm install okx-api
```

Save the [complete program](#complete-program) as `okx-historical-data-api.mts`.

```sh
node okx-historical-data-api.mts download --symbol BTC-USDT,ETH-USDT --interval 1h --days 7
node okx-historical-data-api.mts download --category swap --symbol BTC-USDT-SWAP --interval 15m --start 2026-12-01 --end 2026-12-08
node okx-historical-data-api.mts download --symbol BTC-USDT --interval 1d --days 30
```

The default category is `spot`. Use `swap` for perpetual swaps and `futures` for dated Futures contracts. `RestClient.getHistoricCandles()` requests up to 100 candles per page and works backwards through the requested range. The program saves only completed candles.

Daily candles use OKX's `1Dutc` interval, which starts at midnight UTC. Each candle stores the OKX trading volume and the volume in currency units returned by OKX. For derivatives, trading volume is measured in contracts.

Separate several symbols with commas to download them together. Available intervals are `1m`, `5m`, `15m`, `30m`, `1h`, `4h` and `1d`. The default interval is one hour and the default range is seven days.

Dates without a time are read as midnight UTC. The start is included and the end is excluded. Only closed candles that fall entirely within the requested range are saved.

## Download OKX funding history and mark price candles {#derivatives}

```sh
node okx-historical-data-api.mts download --kind funding --category swap --symbol BTC-USDT-SWAP --days 40
node okx-historical-data-api.mts download --category swap --symbol BTC-USDT-SWAP --price mark --interval 1h --days 7
```

`getFundingRateHistory()` saves both the funding rate and the realised funding rate as decimal fractions. `getHistoricMarkPriceCandles()` saves mark prices for swaps or Futures. To keep more funding history than OKX makes available, run `update` regularly and retain the SQLite database.

## Update saved OKX historical data {#update}

```sh
node okx-historical-data-api.mts list
node okx-historical-data-api.mts update
node okx-historical-data-api.mts update --series 1
node okx-historical-data-api.mts inspect --series 1
```

The default database is `okx-history.sqlite`. Pass `--db` to use another file. `list` prints the ID of each series.

`update` downloads new data up to the current time, or up to the last closed interval for candles. Without `--series`, it updates every series in the database. It also re-reads the last day of saved data to collect records that were published late.

Running `download` again with the same settings extends the existing series backwards or forwards, provided the requested range overlaps or touches the saved range. The program rejects a disconnected range for the same series; use another database to keep that separate download.

Each series is written in one SQLite transaction. If a request fails, that series remains as it was before the command. The program waits 250 milliseconds before each request, adjustable with `--delay`, and retries temporary errors and rate limits up to three times.

`inspect` reads only the local database and reports missing candles without filling the gaps.

## Download OKX demo historical data {#testing}

```sh
node okx-historical-data-api.mts download --network demo --interval 1h --days 1
```

Add `--network demo` to download from OKX demo trading. Demo and live market data are stored as separate series.

## Export OKX historical data to CSV or JSON {#export}

```sh
node okx-historical-data-api.mts export --series 1 --out exports/okx-btc.csv
node okx-historical-data-api.mts export --series 1 --resample 4h --out exports/okx-btc-4h.json
```

An existing export file is never overwritten. Resampling combines candles into a larger interval aligned to UTC and skips groups that do not contain every source candle.

## Frequently asked questions {#faq}

### Does OKX have a historical data API?

Yes. The okx-api SDK reads OKX Spot, perpetual swap and Futures candles and perpetual swap funding history.

### Can I download OKX historical data to CSV?

Yes. Download the data into SQLite, then run export with an output filename ending in .csv or .json.

### Do I need a OKX API key for historical market data?

No. This program downloads public market data without an API key.

## Complete OKX historical data program {#complete-program}

<<< @/../examples/okx-historical-data-api.ts

## Related OKX data guides {#related}

- [OKX market data API](/guides/market-data)
- [OKX Spot API](/guides/okx-spot-api)
- [OKX Futures API](/guides/okx-futures-api)
- [OKX SDK on Siebly.com](https://siebly.com/sdk/okx/)
- [Historical crypto data API for 10 exchanges](https://docs.siebly.com/hyperliquid/guides/historical-crypto-data-api.html)
