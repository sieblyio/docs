---
title: "Historical crypto data API in TypeScript: OHLCV candles from 10 exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Download historical crypto prices and OHLCV candles from Hyperliquid, Binance and eight other exchanges in TypeScript and Node.js. Export date ranges to CSV and JSON, find missing candles and store data in SQLite."
faq:
  - q: "How do I get historical crypto data in TypeScript?"
    a: "Install the Siebly SDK for the exchange and call its public candle method. On Hyperliquid, RestClient.getCandles() returns OHLCV candles for a coin, interval and time range. The complete program in this guide downloads the same time range from 10 exchanges and saves CSV and JSON files."
  - q: "Is there a historical crypto price API without an API key?"
    a: "Yes. The public candle requests used here need no API key on Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken or HTX."
  - q: "How far back does the Hyperliquid API return candles?"
    a: "Hyperliquid returns only the most recent 5,000 candles for each coin and interval. Save regular downloads to your own database if you need to keep a longer history. Kraken Spot returns approximately its most recent 720 candles."
  - q: "How do I download more crypto candles than one API request returns?"
    a: "Split the date range into time windows no larger than the exchange's response limit and request each window in turn. The program sets a page size for each exchange and removes rows outside the current window."
  - q: "Why are some historical crypto candles missing?"
    a: "An exchange can omit an interval when no trades occurred, or no longer retain data for that date. The program lists missing opening times in the JSON file and leaves those intervals out of the CSV file."
---

# Historical crypto data API in TypeScript: OHLCV candles from 10 exchanges

A historical crypto data API returns past market prices. OHLCV candles summarise each interval as an open, high, low and close price plus traded volume. The open-source [Siebly SDKs](https://siebly.io/) provide typed requests for these public candle endpoints. The complete program on this page downloads candles from 10 exchanges for the same dates and writes both a CSV file and a JSON file.

## Download Hyperliquid historical prices

For Hyperliquid only, install its SDK and call `getCandles()`. No wallet or API key is required.

```sh
npm install @siebly/hyperliquid-api
```

<<< @/../examples/candles.ts

Each returned candle contains the opening time `t` and closing time `T` in Unix milliseconds, prices `o`, `h`, `l` and `c`, and volume `v`. The price and volume fields are strings. Hyperliquid retains the most recent 5,000 candles per coin and interval. For Hyperliquid Spot, pass the Spot market identifier described in [Hyperliquid market data](/guides/market-data).

## Historical candle APIs for 10 crypto exchanges

Exchanges differ in market names, timestamp units and the order of values in a candle. KuCoin, for example, returns the close before the high and low. Gate.io returns quote volume before base volume. The cross-exchange program converts every response to the same fields.

| Exchange | SDK | BTC market | SDK method | Window per request |
| --- | --- | --- | --- | --- |
| [Hyperliquid](https://docs.siebly.com/hyperliquid/) | [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) | `BTC` (perpetual) | `getCandles()` | 1,000 intervals |
| [Binance](https://docs.siebly.com/binance/) | [`binance`](https://www.npmjs.com/package/binance) | `BTCUSDT` (Spot) | `getKlines()` | 1,000 intervals |
| [Bybit](https://docs.siebly.com/bybit/) | [`bybit-api`](https://www.npmjs.com/package/bybit-api) | `BTCUSDT` (Spot) | `getKline()` | 1,000 intervals |
| [OKX](https://docs.siebly.com/okx/) | [`okx-api`](https://www.npmjs.com/package/okx-api) | `BTC-USDT` (Spot) | `getHistoricCandles()` | 300 intervals |
| [Bitget](https://docs.siebly.com/bitget/) | [`bitget-api`](https://www.npmjs.com/package/bitget-api) | `BTCUSDT` (Spot) | `getSpotCandles()`, `getSpotHistoricCandles()` | 200 intervals |
| [KuCoin](https://docs.siebly.com/kucoin/) | [`kucoin-api`](https://www.npmjs.com/package/kucoin-api) | `BTC-USDT` (Spot) | `getKlines()` | 1,000 intervals |
| [Gate.io](https://docs.siebly.com/gateio/) | [`gateio-api`](https://www.npmjs.com/package/gateio-api) | `BTC_USDT` (Spot) | `getSpotCandles()` | 1,000 intervals |
| [Coinbase](https://docs.siebly.com/coinbase/) | [`coinbase-api`](https://www.npmjs.com/package/coinbase-api) | `BTC-USD` (Spot) | `getPublicProductCandles()` | 300 intervals |
| [Kraken](https://docs.siebly.com/kraken/) | [`@siebly/kraken-api`](https://www.npmjs.com/package/@siebly/kraken-api) | `BTCUSD` (Spot) | `getCandles()` | Whole requested range |
| [HTX](https://docs.siebly.com/htx/) | [`@siebly/htx-api`](https://www.npmjs.com/package/@siebly/htx-api) | `BTC-USDT` (perpetual) | `getLinearSwapKlines()` | 500 intervals |

## Install the SDKs for the cross-exchange downloader

Use Node.js 24 or later to run TypeScript files directly.

```sh
mkdir historical-crypto-data
cd historical-crypto-data
npm init -y
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

## Export historical crypto data to CSV and JSON {#download}

Save the following program as `historical-crypto-data.mts`.

<<< @/../examples/historical-crypto-data.ts

Run it with no arguments to download the last 24 closed hourly BTC candles from all 10 exchanges:

```sh
node historical-crypto-data.mts
```

The start date is included and the end date is excluded. The first command below saves daily candles for 1 to 7 December, and the second saves 620 fifteen-minute candles from three exchanges:

```sh
node historical-crypto-data.mts --asset ETH --interval 1d --start 2026-12-01 --end 2026-12-08 --csv eth-daily.csv --json eth-daily.json
node historical-crypto-data.mts --asset SOL --exchanges hyperliquid,binance,kraken --interval 15m --count 620
```

Use different output file names to keep previous downloads, because each run overwrites `candles.csv` and `candles.json` by default.

| Option | Default | Values |
| --- | --- | --- |
| `--asset` | `BTC` | Asset ticker, such as `BTC`, `ETH` or `SOL`. Check that each selected exchange lists it. |
| `--interval` | `1h` | `1m`, `5m`, `15m`, `1h`, `4h` or `1d` |
| `--start` | Calculated from the end and count | Included start |
| `--end` | Current time | Excluded end |
| `--count` | `24` | Number of intervals before the end; cannot be combined with `--start` |
| `--exchanges` | All 10 | `hyperliquid`, `binance`, `bybit`, `okx`, `bitget`, `kucoin`, `gateio`, `coinbase`, `kraken`, `htx`, separated by commas |
| `--csv`, `--json` | `candles.csv`, `candles.json` | Output file paths |

Dates such as `2026-12-01` are midnight UTC. For a specific time, include a time zone, for example `2026-12-01T08:00:00Z`. Only candles that both open and close within the selected range and have already closed are saved. One run accepts up to 5,000 output candles per exchange.

## CSV columns and time alignment

```csv
exchange,symbol,interval,open_time_utc,timestamp,open,high,low,close,volume
```

`open_time_utc` is an ISO 8601 timestamp and `timestamp` is the same opening time in Unix milliseconds. Candles are sorted from oldest to newest within each exchange.

Daily output starts at 00:00 UTC. OKX and Bitget are queried with their UTC daily intervals. Coinbase 4-hour candles are built from four hourly candles, and HTX daily candles are built from six 4-hour candles. Aggregated candles use the first open, highest high, lowest low, last close and summed volume. If any source candle is missing, the program reports the aggregated candle as missing.

Volume is measured in the base asset. Markets differ by quote currency: Hyperliquid perpetuals use USDC margin, Coinbase and Kraken Spot prices are in USD, and the remaining markets use USDT. HTX and Hyperliquid candles describe perpetual markets; the other eight describe Spot markets.

## Missing candles and request failures {#gaps}

The program downloads up to five exchanges at once, with sequential requests for each exchange. Each request waits at most 20 seconds. If a later request fails, the program keeps the candles already downloaded from that exchange and continues with the others.

The JSON file includes a `missing` array for every exchange, containing the opening timestamps of absent candles, and an `error` field if a request failed. Missing candles are left as gaps so that a chart or analysis does not treat invented prices as market data.

The exit status is:

| Status | Meaning |
| --- | --- |
| `0` | Every selected exchange returned every requested candle. |
| `1` | The command could not complete, for example because an argument was invalid. |
| `2` | Files were saved, but some candles are missing or an exchange request failed. |

Kraken's Spot OHLC endpoint provides only its most recent 720 candles, so a request for an older Kraken date returns gaps. If another exchange returns an error for an old date or a short interval, try a larger interval or reduce the range. For rate limit errors, see [Hyperliquid rate limits](/guides/rate-limits) and the rate limit guide for the affected exchange before retrying.

## Store historical crypto data in SQLite {#sqlite}

Import `candles.json` into SQLite to build an archive longer than the history an exchange retains. The importer below uses Node.js's built-in `node:sqlite` module. Save it as `store-candles.mts` in the same directory.

<<< @/../examples/historical-crypto-data-sqlite.ts

```sh
node historical-crypto-data.mts
node store-candles.mts candles.json candles.db
```

The primary key combines exchange, market, interval and opening time. Importing an overlapping download updates existing rows instead of duplicating them, and one transaction covers the whole import. Node.js 24 prints an experimental warning when `node:sqlite` is loaded.

Run the downloader and importer on a schedule, with a range long enough to cover several scheduled runs. Import the files only after checking the downloader's exit status. A status of 2 leaves partial files, which the importer accepts with a warning. Give each scheduled job its own CSV and JSON files if several jobs run at the same time.

## Frequently asked questions

### How do I get historical crypto data in TypeScript?

Install the Siebly SDK for the exchange and call its public candle method. On Hyperliquid, RestClient.getCandles() returns OHLCV candles for a coin, interval and time range. The complete program in this guide downloads the same time range from 10 exchanges and saves CSV and JSON files.

### Is there a historical crypto price API without an API key?

Yes. The public candle requests used here need no API key on Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken or HTX.

### How far back does the Hyperliquid API return candles?

Hyperliquid returns only the most recent 5,000 candles for each coin and interval. Save regular downloads to your own database if you need to keep a longer history. Kraken Spot returns approximately its most recent 720 candles.

### How do I download more crypto candles than one API request returns?

Split the date range into time windows no larger than the exchange's response limit and request each window in turn. The program sets a page size for each exchange and removes rows outside the current window.

### Why are some historical crypto candles missing?

An exchange can omit an interval when no trades occurred, or no longer retain data for that date. The program lists missing opening times in the JSON file and leaves those intervals out of the CSV file.

## Live crypto prices and individual exchange APIs

- [Stream live crypto prices from 10 exchanges](/guides/crypto-websocket-api)
- [Hyperliquid API in Node.js and TypeScript](/guides/hyperliquid-api-nodejs)
- [Crypto exchange API in TypeScript](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html)
- [Crypto MCP server for AI agents](/guides/mcp-server)
- [Build live candlestick charts from crypto OHLCV data](/guides/crypto-ohlcv-api)
- [Hyperliquid SDK on Siebly.com](https://siebly.com/sdk/hyperliquid/)

## SDK documentation for each exchange

Browse [all cross-exchange guides by task](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html#cross-exchange-guides).

| Exchange | SDK documentation | Exchange-specific API guide |
| --- | --- | --- |
| Hyperliquid | [Hyperliquid TypeScript SDK](/) | [Hyperliquid API in Node.js](/guides/hyperliquid-api-nodejs) |
| Binance | [Binance TypeScript SDK](https://docs.siebly.com/binance/) | [Binance API in Node.js](https://docs.siebly.com/binance/guides/binance-api-nodejs.html) |
| Bybit | [Bybit TypeScript SDK](https://docs.siebly.com/bybit/) | [Bybit API in Node.js](https://docs.siebly.com/bybit/guides/bybit-api-nodejs.html) |
| OKX | [OKX TypeScript SDK](https://docs.siebly.com/okx/) | [OKX API in Node.js](https://docs.siebly.com/okx/guides/okx-api-nodejs.html) |
| Bitget | [Bitget TypeScript SDK](https://docs.siebly.com/bitget/) | [Bitget API in Node.js](https://docs.siebly.com/bitget/guides/bitget-api-nodejs.html) |
| KuCoin | [KuCoin TypeScript SDK](https://docs.siebly.com/kucoin/) | [KuCoin API in Node.js](https://docs.siebly.com/kucoin/guides/kucoin-api-nodejs.html) |
| Gate.io | [Gate.io TypeScript SDK](https://docs.siebly.com/gateio/) | [Gate.io API in Node.js](https://docs.siebly.com/gateio/guides/gateio-api-nodejs.html) |
| Coinbase | [Coinbase TypeScript SDK](https://docs.siebly.com/coinbase/) | [Coinbase API in Node.js](https://docs.siebly.com/coinbase/guides/coinbase-api-nodejs.html) |
| Kraken | [Kraken TypeScript SDK](https://docs.siebly.com/kraken/) | [Kraken API in Node.js](https://docs.siebly.com/kraken/guides/kraken-api-nodejs.html) |
| HTX | [HTX TypeScript SDK](https://docs.siebly.com/htx/) | [HTX API in Node.js](https://docs.siebly.com/htx/guides/htx-api-nodejs.html) |

## Crypto database API for 10 exchanges {#crypto-database-api}

To record prices and volume from Hyperliquid and nine other exchanges in SQLite and query the saved history, see the [crypto database API guide](/guides/crypto-database-api).
