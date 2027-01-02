---
title: "Binance API Market Data in TypeScript & JavaScript"
titleTemplate: ":title | Siebly Docs"
description: "Get Binance API market data with TypeScript and JavaScript: prices, order books and historical candles for Spot, USD-M and COIN-M Futures, with resumable CSV and JSON downloads."
faq:
  - q: "How do I get Binance market data in Node.js?"
    a: "Install the binance npm package, create a MainClient and call methods such as getSymbolPriceTicker, getOrderBook and getKlines. Use USDMClient or CoinMClient for Futures market data."
  - q: "Do I need a Binance API key to download historical market data?"
    a: "No. The public prices, order books and historical candles in this guide can be downloaded without an API key."
  - q: "How can I download more than 1,000 Binance candles?"
    a: "Request successive time ranges and save each page. The historical data downloader in this guide automates pagination for multiple Spot and Futures markets."
  - q: "How do I export Binance historical candles to CSV?"
    a: "Run the historical data downloader with the markets, interval and dates you need. It writes candles.csv and candles.json, plus a summary of missing intervals."
  - q: "What is the difference between Binance Spot, USD-M and COIN-M candle volume?"
    a: "Spot and USD-M Futures report candle volume in the base asset. COIN-M Futures report candle volume as a number of contracts."
---

# Binance API market data with the SDK {#market-data}

The [Binance TypeScript SDK](https://www.npmjs.com/package/binance) from [Siebly](https://siebly.io) reads public prices, order books and candles from Binance Spot and Futures markets. To save a longer history, see the [Binance historical data downloader](#binance-historical-data).

Public prices and order books do not require API keys. These examples use BTCUSDT in the Spot market.

These REST requests return a snapshot. Use [WebSocket subscriptions](/guides/websockets) for ongoing price and order-book updates instead of polling REST.

The [Binance API guide](/guides/binance-api-nodejs) covers streaming, account balances and Testnet orders. For other exchanges, the [crypto exchange API guide](/guides/crypto-exchange-api-typescript) reads prices and order books from 10 exchanges.

## Read a ticker

<<< @/../examples/first-call.ts

`getSymbolPriceTicker()` returns one ticker or an array, with prices as strings. This single-symbol example rejects an unexpected array.

## Read an order book

<<< @/../examples/order-book.ts

Each bid and ask contains a price and quantity as decimal strings. The example prints `undefined` for an empty side.

If JavaScript numbers suit your application, the SDK can convert known numeric strings with `beautifyResponses: true`; see [response formatting](/guides/configuration#preserve-decimal-precision). The raw values above remain useful for exact decimal arithmetic.

For a live order book, combine this snapshot with [WebSocket depth updates](/guides/websockets) using Binance's update-ID rules.

## Read klines (candlesticks) {#klines}

<<< @/../examples/klines.ts

`getKlines()` returns an array of candlesticks for the symbol and interval. Each row is an array; index 0 is the open time in milliseconds and index 4 is the close price as a string. No API key is required.

## Download historical Binance data to CSV and JSON {#binance-historical-data}

Download completed Binance candles (klines) for up to ten Spot, USD-M Futures and COIN-M Futures markets in one run. The program fetches pages of up to 1,000 candles, saves each page so an interrupted download can resume, reports missing candles and optionally combines the data into larger intervals.

### Install and run the downloader

Use Node.js 22.18 or later:

```bash
mkdir binance-historical-data
cd binance-historical-data
npm init -y
npm pkg set type=module
npm install binance
npm install --save-dev typescript @types/node
```

Copy the complete program at the end of this section into `binance-historical-data.ts`.

```bash
node binance-historical-data.ts
node binance-historical-data.ts --markets spot:BTCUSDT,spot:ETHUSDT --interval 15m --days 14 --resample 4h
node binance-historical-data.ts --markets spot:BTCUSDT,usdm:BTCUSDT,coinm:BTCUSD_PERP --interval 5m --from 2026-12-01 --to 2026-12-08 --out ./december
node binance-historical-data.ts --markets spot:BTCUSDT,usdm:BTCUSDT,coinm:BTCUSD_PERP --interval 5m --from 2026-12-01 --to 2026-12-08 --out ./december --resume
```

The default download saves seven days of hourly candles for `spot:BTCUSDT`, `usdm:BTCUSDT` and `coinm:BTCUSD_PERP` in `./binance-history`.

### Choose markets, intervals and dates

| Option | Meaning |
| --- | --- |
| `--markets` | Comma-separated markets prefixed with `spot:`, `usdm:` or `coinm:` |
| `--interval` | Candle interval, default `1h`; see the supported intervals below |
| `--days` | Number of recent days to download, default 7 |
| `--from`, `--to` | Fixed UTC range as `YYYY-MM-DD` or `YYYY-MM-DDTHH:MM:SSZ`; includes the start and excludes the end |
| `--resample` | Larger interval to create from the downloaded candles |
| `--out` | Output directory, default `./binance-history` |
| `--resume` | Reuse saved pages; repeat the same markets, interval, output directory, `--from` and `--to` |

Supported intervals are `1m`, `3m`, `5m`, `15m`, `30m`, `1h`, `2h`, `4h`, `6h`, `8h`, `12h`, `1d`, `3d` and `1w`. Spot also supports `1s`. One download is limited to 200,000 expected candles across all markets.

The range is aligned to candle boundaries using Binance server time. Unfinished candles are excluded. Weeks start on Monday at 00:00 UTC.

### Read the exported files

- `candles.csv` and `candles.json` contain the downloaded candles in chronological order for each market.
- `summary.json` records the candle count, first open, last close, highest and lowest prices, volume, trade count and each gap for every market.
- `resampled.csv` and `resampled.json` contain the combined candles when you pass `--resample`.

Each candle includes its UTC opening time, open, high, low, close, volume, trade count and taker buy volume. For Spot and USD-M Futures, `volume` is in the base asset and `secondaryVolume` is the quote asset volume. For COIN-M Futures, `volume` is the number of contracts and `secondaryVolume` is in the base asset. Do not add volumes together across products without accounting for these units.

Missing intervals are reported rather than filled with invented prices. To resample, choose a larger fixed interval that is a whole multiple of the downloaded interval, for example `5m` to `1h` or `1d` to `1w`. Only complete groups are exported; groups at the edge of the range or containing missing candles are skipped and counted in the summary.

### Resume and handle errors

Saved pages are stored in the output directory's `.cache` folder. A resumed download rejects a different set of markets, interval or time range. Starting a new download without `--resume` clears that cache and replaces the exported files in the same directory. Delete the cache yourself when you no longer need it.

Requests are sequential with a pause between them. Network errors and server errors are retried up to three times. If Binance returns a rate-limit or IP-ban response, the program stops; retain the cache and resume later with the same fixed date range. See [rate limits](/guides/rate-limits). For live updates after the downloaded range, use [Binance WebSocket streams](/guides/websockets).

### Complete Binance historical data program

<<< @/../examples/binance-historical-data.ts

## Choose the correct instrument

Query exchange information for the selected product and environment to get current symbols and trading filters.

[API reference](/reference) · [Exchange documentation](https://developers.binance.com/docs/binance-spot-api-docs)

## Binance and other exchanges: market data guides

- [List crypto trading pairs and map symbols](https://docs.siebly.com/hyperliquid/guides/crypto-trading-pairs-api.html)
- [Get Bitcoin and crypto prices](https://docs.siebly.com/hyperliquid/guides/crypto-price-api.html)
- [Read crypto order books and market depth](https://docs.siebly.com/hyperliquid/guides/crypto-order-book-api.html)
- [Read and record crypto trades](https://docs.siebly.com/hyperliquid/guides/crypto-trades-api.html)
- [Build live crypto candlestick charts](https://docs.siebly.com/hyperliquid/guides/crypto-ohlcv-api.html)
- [Download historical crypto data](https://docs.siebly.com/hyperliquid/guides/historical-crypto-data-api.html)
- [Read crypto futures and open interest](https://docs.siebly.com/hyperliquid/guides/crypto-futures-api.html)
- [Compare crypto funding rates](https://docs.siebly.com/hyperliquid/guides/crypto-funding-rate-api.html)

## Frequently asked questions

### How do I get Binance market data in Node.js?

Install the binance npm package, create a MainClient and call methods such as getSymbolPriceTicker, getOrderBook and getKlines. Use USDMClient or CoinMClient for Futures market data.

### Do I need a Binance API key to download historical market data?

No. The public prices, order books and historical candles in this guide can be downloaded without an API key.

### How can I download more than 1,000 Binance candles?

Request successive time ranges and save each page. The historical data downloader in this guide automates pagination for multiple Spot and Futures markets.

### How do I export Binance historical candles to CSV?

Run the historical data downloader with the markets, interval and dates you need. It writes candles.csv and candles.json, plus a summary of missing intervals.

### What is the difference between Binance Spot, USD-M and COIN-M candle volume?

Spot and USD-M Futures report candle volume in the base asset. COIN-M Futures report candle volume as a number of contracts.

For typed market data and WebSocket requests, see [the Binance TypeScript SDK examples](/faq/is-there-a-binance-sdk-for-typescript-and-nodejs).

For continuous prices and candles, use the [Binance WebSocket streams guide](/guides/websockets#choose-streams).

## More Binance market data {#binance-historical-data-api}

See the [Binance historical data API guide](/guides/binance-historical-data-api).

## Binance Order Book API guide {#binance-order-book-api}

See the [Binance Order Book API guide](/guides/binance-order-book-api).

## Binance Technical Indicators API guide {#binance-technical-indicators-api}

To calculate RSI, MACD, moving averages and other indicators, see the [Binance Technical Indicators API guide](/guides/binance-technical-indicators-api).
