---
title: "KuCoin historical data API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Download KuCoin historical market data with the kucoin-api TypeScript SDK. Store Spot and Futures candles and funding history in SQLite, update saved data and export CSV or JSON."
faq:
  - q: "Does KuCoin have a historical data API?"
    a: "Yes. The kucoin-api SDK reads public KuCoin Spot and Futures candles and public Futures funding history."
  - q: "Can I download KuCoin historical data to CSV?"
    a: "Yes. Download the data into SQLite, then run export with an output filename ending in .csv or .json."
  - q: "Do I need a KuCoin API key for historical market data?"
    a: "No. This program downloads public market data without an API key."
  - q: "How are KuCoin Spot and Futures candles different?"
    a: "Spot candles use Unix seconds and return the close before the high and low. Futures candles use Unix milliseconds and return prices in open, high, low, close order. The program converts both into the same format."
---

# KuCoin historical data API in TypeScript and Node.js

Download KuCoin Spot and Futures candles and Futures funding history into a local SQLite database with [kucoin-api](https://www.npmjs.com/package/kucoin-api), the KuCoin TypeScript SDK from [Siebly](https://siebly.io/). Update the database later and export the saved records for charts or backtesting.

## Install the KuCoin SDK and download historical candles {#install}

Use Node.js 24 or later. The program uses the built-in `node:sqlite` module.

```sh
npm install kucoin-api
```

Save the [complete program](#complete-program) as `kucoin-historical-data-api.mts`.

```sh
node kucoin-historical-data-api.mts download --symbol BTC-USDT,ETH-USDT --interval 1h --days 7
node kucoin-historical-data-api.mts download --category futures --symbol XBTUSDTM --interval 5m --start 2026-12-01 --end 2026-12-08
node kucoin-historical-data-api.mts download --category futures --kind funding --symbol XBTUSDTM --days 60
```

Separate several symbols with commas to download them together. Available intervals are `1m`, `5m`, `15m`, `30m`, `1h`, `4h` and `1d`. The default interval is one hour and the default range is seven days.

Dates without a time are read as midnight UTC. The start is included and the end is excluded. Only closed candles that fall entirely within the requested range are saved.

## KuCoin Spot and Futures candle formats {#formats}

The default category is `spot`, which uses `SpotClient.getKlines()`. Use `--category futures` to read Futures candles with `FuturesClient.getKlines()`. KuCoin Futures uses symbols such as `XBTUSDTM` for its Bitcoin perpetual contract.

| Market | Request and response time | Candle fields |
| --- | --- | --- |
| Spot | Unix seconds | Time, open, close, high, low, volume, turnover |
| Futures | Unix milliseconds | Time, open, high, low, close, volume, turnover |

The program converts both formats into records with timestamps in milliseconds. It requests up to 500 Spot candles or 150 Futures candles at a time. Spot volume is in the base currency; Futures volume is in contracts.

## Download KuCoin funding rate history {#funding}

Use `--kind funding --category futures`. `FuturesClient.getFundingRates()` returns up to 100 settlements per request, newest first. The program pages backwards until it reaches the start of the requested range. Funding rates are saved as decimal values as returned by KuCoin, and `inspect` reports their sum.

## Update saved KuCoin historical data {#update}

```sh
node kucoin-historical-data-api.mts list
node kucoin-historical-data-api.mts update
node kucoin-historical-data-api.mts update --series 1
node kucoin-historical-data-api.mts inspect --series 1
```

The default database is `kucoin-history.sqlite`. Pass `--db` to use another file. `list` prints the ID of each series.

`update` downloads new data up to the current time, or up to the last closed interval for candles. Without `--series`, it updates every series in the database. It also re-reads the last day of saved data to collect records that were published late.

Running `download` again with the same settings extends the existing series backwards or forwards, provided the requested range overlaps or touches the saved range. The program rejects a disconnected range for the same series; use another database to keep that separate download.

Each series is written in one SQLite transaction. If a request fails, that series remains as it was before the command. The program waits 250 milliseconds before each request, adjustable with `--delay`, and retries temporary errors and rate limits up to three times.

`inspect` reads only the local database and reports missing candles without filling the gaps.

## Export KuCoin historical data to CSV or JSON {#export}

```sh
node kucoin-historical-data-api.mts export --series 1 --out exports/kucoin-btc.csv
node kucoin-historical-data-api.mts export --series 1 --resample 4h --out exports/kucoin-btc-4h.json
```

An existing export file is never overwritten. Resampling combines candles into a larger interval aligned to UTC and skips groups that do not contain every source candle.

## Frequently asked questions {#faq}

### Does KuCoin have a historical data API?

Yes. The kucoin-api SDK reads public KuCoin Spot and Futures candles and public Futures funding history.

### Can I download KuCoin historical data to CSV?

Yes. Download the data into SQLite, then run export with an output filename ending in .csv or .json.

### Do I need a KuCoin API key for historical market data?

No. This program downloads public market data without an API key.

### How are KuCoin Spot and Futures candles different?

Spot candles use Unix seconds and return the close before the high and low. Futures candles use Unix milliseconds and return prices in open, high, low, close order. The program converts both into the same format.

## Complete KuCoin historical data program {#complete-program}

<<< @/../examples/kucoin-historical-data-api.ts

## Related KuCoin data guides {#related}

- [KuCoin market data API](/guides/market-data)
- [KuCoin Spot API](/guides/kucoin-spot-api)
- [KuCoin Futures API](/guides/kucoin-futures-api)
- [KuCoin margin API](/guides/kucoin-margin-api)
- [KuCoin SDK on Siebly.com](https://siebly.com/sdk/kucoin/)
- [Historical crypto data API for 10 exchanges](https://docs.siebly.com/hyperliquid/guides/historical-crypto-data-api.html)
