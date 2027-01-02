---
title: "Coinbase historical data API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Download Coinbase historical market data with the coinbase-api TypeScript SDK. Store multiple symbols in SQLite, update saved candles and export Coinbase data to CSV or JSON."
faq:
  - q: "Does Coinbase have a historical data API?"
    a: "Yes. The coinbase-api SDK reads public Coinbase Advanced Trade and Coinbase Exchange candles."
  - q: "Can I download Coinbase historical data to CSV?"
    a: "Yes. Download the data into SQLite, then run export with an output filename ending in .csv or .json."
  - q: "Do I need a Coinbase API key for historical market data?"
    a: "No. This program downloads public market data without an API key."
---

# Coinbase historical data API in TypeScript and Node.js

Download Coinbase candles from Coinbase Advanced Trade and Coinbase Exchange into a local SQLite database with [coinbase-api](https://www.npmjs.com/package/coinbase-api), the [Siebly](https://siebly.io/) Coinbase TypeScript SDK. Update the database later and export the saved records for charts or backtesting.

## Install the Coinbase SDK and download historical candles {#install}

Use Node.js 24 or later. The program uses the built-in `node:sqlite` module.

```sh
npm install coinbase-api
```

Save the [complete program](#complete-program) as `coinbase-historical-data-api.mts`.

```sh
node coinbase-historical-data-api.mts download --symbol BTC-USD,ETH-USD --interval 1h --days 7
node coinbase-historical-data-api.mts download --category advanced --symbol BTC-USD --interval 15m --start 2026-12-01 --end 2026-12-08
node coinbase-historical-data-api.mts download --category exchange --symbol BTC-USDC --interval 1h --days 7
```

The default category is `advanced`, which uses `CBAdvancedTradeClient.getPublicProductCandles()`. Use `--category exchange` to read Coinbase Exchange candles with `CBExchangeClient.getProductCandles()`. Both sources are public and the program requests up to 300 candles at a time.

Coinbase Exchange returns each candle as time, low, high, open, close and volume. Advanced Trade returns named fields. The program converts both formats, and their timestamps in seconds, into the same records with timestamps in milliseconds. Coinbase can omit intervals in which no trades occurred; `inspect` reports those gaps.

Separate several symbols with commas to download them together. Available intervals are `1m`, `5m`, `15m`, `30m`, `1h`, `4h` and `1d`. Coinbase Exchange supports `1m`, `5m`, `15m`, `1h` and `1d` in this program. Download one of those intervals and resample it on export to create other intervals. The default interval is one hour and the default range is seven days.

Dates without a time are read as midnight UTC. The start is included and the end is excluded. Only closed candles that fall entirely within the requested range are saved.

## Update saved Coinbase historical data {#update}

```sh
node coinbase-historical-data-api.mts list
node coinbase-historical-data-api.mts update
node coinbase-historical-data-api.mts update --series 1
node coinbase-historical-data-api.mts inspect --series 1
```

The default database is `coinbase-history.sqlite`. Pass `--db` to use another file. `list` prints the ID of each series.

`update` downloads new data up to the current time, or up to the last closed interval for candles. Without `--series`, it updates every series in the database. It also re-reads the last day of saved data to collect records that were published late.

Running `download` again with the same settings extends the existing series backwards or forwards, provided the requested range overlaps or touches the saved range. The program rejects a disconnected range for the same series; use another database to keep that separate download.

Each series is written in one SQLite transaction. If a request fails, that series remains as it was before the command. The program waits 250 milliseconds before each request, adjustable with `--delay`, and retries temporary errors and rate limits up to three times.

`inspect` reads only the local database and reports missing candles without filling the gaps.

## Export Coinbase historical data to CSV or JSON {#export}

```sh
node coinbase-historical-data-api.mts export --series 1 --out exports/coinbase-btc.csv
node coinbase-historical-data-api.mts export --series 1 --resample 4h --out exports/coinbase-btc-4h.json
```

An existing export file is never overwritten. Resampling combines candles into a larger interval aligned to UTC and skips groups that do not contain every source candle.

## Frequently asked questions {#faq}

### Does Coinbase have a historical data API?

Yes. The coinbase-api SDK reads public Coinbase Advanced Trade and Coinbase Exchange candles.

### Can I download Coinbase historical data to CSV?

Yes. Download the data into SQLite, then run export with an output filename ending in .csv or .json.

### Do I need a Coinbase API key for historical market data?

No. This program downloads public market data without an API key.

## Complete Coinbase historical data program {#complete-program}

<<< @/../examples/coinbase-historical-data-api.ts

## Related Coinbase data guides {#related}

- [Coinbase market data API](/guides/market-data)
- [Coinbase Spot API](/guides/coinbase-spot-api)
- [Coinbase Exchange API](/products/exchange)
- [Coinbase Advanced Trade trading bot](/guides/coinbase-trading-bot)
- [Coinbase SDK on Siebly.com](https://siebly.com/sdk/coinbase/)
- [Historical crypto data API for 10 exchanges](https://docs.siebly.com/hyperliquid/guides/historical-crypto-data-api.html)
