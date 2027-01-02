---
title: "Crypto Candlestick Patterns API in TypeScript for 10 Exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Detect crypto candlestick patterns, support and resistance levels, breakouts and breakdowns in TypeScript. Scan Hyperliquid, Binance and eight other exchanges and export JSON or CSV without an API key."
faq:
  - q: "What is a crypto candlestick patterns API?"
    a: "A crypto candlestick patterns API returns detected patterns from cryptocurrency opening, high, low and closing prices. This guide downloads public candles with the Siebly TypeScript SDKs and applies the same detection rules to all ten exchanges."
  - q: "Is there a crypto support and resistance API without an API key?"
    a: "Yes. The program calculates support and resistance from public candles and does not require exchange API keys."
  - q: "Which crypto candlestick patterns can I detect?"
    a: "The scanner detects doji, hammer, shooting star, bullish and bearish engulfing, morning star, evening star, three white soldiers, three black crows and inside bars. It also reports closes that cross support or resistance."
  - q: "Does the scanner include the current unfinished candle?"
    a: "No. It downloads only intervals that have ended and ignores the current unfinished candle."
  - q: "Why do different exchanges show different candlestick patterns?"
    a: "Each exchange has its own trades and prices. The scanner reports every detection and lists other exchanges where the same pattern occurred for the same asset and interval."
  - q: "Do candlestick patterns predict future prices?"
    a: "No. The rules describe historical candle shapes and price levels. A pattern can appear without any subsequent change in direction, and different charting applications use different detection rules."
---

# Crypto Candlestick Patterns API in TypeScript for 10 Exchanges {#crypto-candlestick-patterns-api}

Use this **crypto candlestick patterns API** to scan Bitcoin, Ethereum and other cryptocurrencies for common candle patterns. Built with the [Siebly](https://siebly.io/) SDKs, the TypeScript and Node.js program also finds support and resistance levels and detects breakouts and breakdowns. Run a single scan, repeat it on a timer, analyse saved candles or start a local REST API.

## Crypto candlestick patterns APIs for 10 exchanges {#exchanges}

| Exchange | SDK package | Value for `exchanges` | Bitcoin market | Candle method |
| --- | --- | --- | --- | --- |
| Hyperliquid | `@siebly/hyperliquid-api` | `hyperliquid` | `BTC` (perpetual) | `getCandles()` |
| Binance | `binance` | `binance` | `BTCUSDT` (Spot) | `getKlines()` |
| Bybit | `bybit-api` | `bybit` | `BTCUSDT` (Spot) | `getKline()` |
| OKX | `okx-api` | `okx` | `BTC-USDT` (Spot) | `getHistoricCandles()` |
| Bitget | `bitget-api` | `bitget` | `BTCUSDT` (Spot) | `getSpotCandles()` |
| KuCoin | `kucoin-api` | `kucoin` | `BTC-USDT` (Spot) | `getKlines()` |
| Gate.io | `gateio-api` | `gateio` | `BTC_USDT` (Spot) | `getSpotCandles()` |
| Coinbase | `coinbase-api` | `coinbase` | `BTC-USD` (Spot) | `getPublicProductCandles()` |
| Kraken | `@siebly/kraken-api` | `kraken` | `BTCUSD` (Spot) | `getCandles()` |
| HTX | `@siebly/htx-api` | `htx` | `BTC-USDT` (perpetual) | `getLinearSwapKlines()` |

All candle requests are public and need no API key. The program excludes the current unfinished interval. Coinbase four-hour candles are built from hourly candles, and HTX daily candles are built from four-hour candles.

## Install and scan crypto candlestick patterns {#install}

Use Node.js 24 or later:

```sh
mkdir crypto-candlestick-patterns
cd crypto-candlestick-patterns
npm init -y
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `crypto-candlestick-patterns-api.mts` and run it:

```sh
node crypto-candlestick-patterns-api.mts scan --assets BTC,ETH --interval 1h --save candles.json --out patterns.json
node crypto-candlestick-patterns-api.mts scan --assets BTC --exchanges hyperliquid,binance,bybit,okx,coinbase --interval 4h --patterns bullish-engulfing,bearish-engulfing,doji --format csv --out patterns.csv
node crypto-candlestick-patterns-api.mts scan --testnet --assets BTC
```

By default, the program downloads the last 150 one-hour candles for BTC and ETH from all ten exchanges and reports patterns from the latest 12 candles. Testnet mode reads Hyperliquid Testnet only. Without `--out`, results are written to standard output. A scan overwrites an existing output file, so choose a new filename when you want to keep earlier reports.

## Supported crypto candlestick patterns {#patterns}

The candle body is the absolute difference between its opening and closing prices. The range is the difference between its high and low prices. The upper and lower shadows are the distances from the body to the high and low.

| Pattern | Detection rule |
| --- | --- |
| `doji` | The body is at most 10% of the candle range. |
| `hammer` | After a decline, a small body has a lower shadow at least twice the body and an upper shadow no greater than 10% of the range. |
| `shooting-star` | After a rise, a small body has an upper shadow at least twice the body and a lower shadow no greater than 10% of the range. |
| `bullish-engulfing` | A rising candle fully covers the body of the preceding falling candle and has a larger body. |
| `bearish-engulfing` | A falling candle fully covers the body of the preceding rising candle and has a larger body. |
| `morning-star` | A large falling candle is followed by a smaller candle and then a rising candle that closes above the midpoint of the first body. |
| `evening-star` | A large rising candle is followed by a smaller candle and then a falling candle that closes below the midpoint of the first body. |
| `three-white-soldiers` | Three rising candles with large bodies close progressively higher, and each of the last two opens within the preceding body. |
| `three-black-crows` | Three falling candles with large bodies close progressively lower, and each of the last two opens within the preceding body. |
| `inside-bar` | The high is below the preceding high, and the low is above the preceding low. |

One candle can match more than one rule. The JSON report contains a `detections` array. Each entry includes:

- `time`: the candle opening time in UTC.
- `volumeRatio`: the candle volume divided by the average volume of the preceding 20 candles on the same exchange, or `null` if that average is unavailable.
- `level`: the support or resistance price crossed by a breakout or breakdown, otherwise `null`.
- `otherExchanges`: other exchanges with the same detection for the same asset and candle time.

## Find crypto support and resistance levels {#levels}

A swing high is a candle whose high is greater than or equal to the highs of nearby candles. A swing low follows the same principle for lows. By default, the program examines three candles on each side and waits until all three following candles have closed before confirming a swing.

Nearby swing prices within 0.5% are grouped together. The report lists up to three nearest support levels and three nearest resistance levels for each market, with the number of touches and the distance from the latest closing price.

```sh
node crypto-candlestick-patterns-api.mts scan --assets BTC --interval 4h --swing 4 --tolerance 1 --patterns breakout,breakdown
```

- `breakout`: the previous candle closed at or below a confirmed level, and the current candle closed above it.
- `breakdown`: the previous candle closed at or above a confirmed level, and the current candle closed below it.

Breakout detection uses only levels that were confirmed before the candle being analysed. A wick that crosses a level without a closing price crossing it does not create a breakout or breakdown.

## Analyse saved crypto candles offline {#offline}

Use the candle file created with `--save` to try different settings without downloading the data again:

```sh
node crypto-candlestick-patterns-api.mts scan --input candles.json --recent 150 --patterns doji,hammer,shooting-star
node crypto-candlestick-patterns-api.mts scan --input candles.json --exchanges hyperliquid --assets BTC --format csv --out hyperliquid.csv
```

Offline scans take their default assets, exchanges and interval from the saved file. They default to the latest 150 candles or fewer if the file contains less. Add `--testnet` when analysing a file saved from Hyperliquid Testnet. The program checks saved prices, volumes and timestamps before analysing them.

If an exchange fails or candles are missing, the report keeps the available data and sets `complete` to `false`. The `errors` array lists failed markets. Patterns that need several consecutive candles are not detected across a gap. The CLI exits with code 2 for an incomplete report that still contains market data, and with code 1 for invalid input or when no market data is available.

## Monitor new crypto candlestick patterns {#monitor}

```sh
node crypto-candlestick-patterns-api.mts monitor --assets BTC,ETH --interval 15m --samples 5 --every 60 --out monitor.ndjson
```

This command runs five scans, 60 seconds apart. JSON monitoring writes one object per line. The first scan reports all matching recent patterns, and later scans report only detections that the process has not already reported. You can also use `--format csv`. When monitoring writes to a file, the output file must not already exist.

## Start the crypto candlestick patterns REST API {#api}

```sh
node crypto-candlestick-patterns-api.mts serve --port 8793
```

In another terminal:

```sh
curl "http://127.0.0.1:8793/health"
curl "http://127.0.0.1:8793/patterns?assets=BTC,ETH&interval=1h"
curl "http://127.0.0.1:8793/patterns?assets=BTC&exchanges=hyperliquid,binance&patterns=breakout,breakdown&format=csv"
```

Or read the API from JavaScript by saving this as `client.mjs` and running `node client.mjs`:

```js
const url = new URL('http://127.0.0.1:8793/patterns');
url.searchParams.set('assets', 'BTC');
url.searchParams.set('exchanges', 'hyperliquid');

const response = await fetch(url);
if (!response.ok) throw new Error('Request failed: ' + response.status);
const report = await response.json();
console.table(report.markets[0]?.levels ?? []);
console.table(report.detections.map(({ time, pattern, close }) => ({ time, pattern, close })));
```

The server accepts the scan settings as query parameters and listens only on `127.0.0.1`. It caches complete reports for 30 seconds from the start of a request. Invalid parameters return HTTP 400. If no market data is available, the server returns HTTP 502.

## Command options {#options}

| Option | Default | Description |
| --- | --- | --- |
| `--assets` | `BTC,ETH` | Up to three comma-separated asset symbols. |
| `--exchanges` | All ten | Comma-separated exchange values from the table above. |
| `--interval` | `1h` | `1m`, `5m`, `15m`, `1h`, `4h` or `1d`. |
| `--lookback` | `150` | Number of closed intervals to download, from 30 to 300. |
| `--recent` | `12` | Number of latest intervals to scan, up to the lookback value. |
| `--swing` | `3` | Number of candles on each side of a swing, from 1 to 10. |
| `--tolerance` | `0.5` | Percentage used to group nearby levels, greater than 0 and up to 10. |
| `--patterns` | All | Comma-separated pattern names, including `breakout` and `breakdown`. |
| `--format` | `json` | `json` or `csv`. |
| `--out` | Standard output | File for the scan or monitoring results. |
| `--save` | None | File for the downloaded candles. |
| `--input` | None | Saved candle file for an offline scan. |
| `--testnet` | Off | Use Hyperliquid Testnet. |

## Frequently asked questions {#faq}

### What is a crypto candlestick patterns API?

A crypto candlestick patterns API returns detected patterns from cryptocurrency opening, high, low and closing prices. This guide downloads public candles with the Siebly TypeScript SDKs and applies the same detection rules to all ten exchanges.

### Is there a crypto support and resistance API without an API key?

Yes. The program calculates support and resistance from public candles and does not require exchange API keys.

### Which crypto candlestick patterns can I detect?

The scanner detects doji, hammer, shooting star, bullish and bearish engulfing, morning star, evening star, three white soldiers, three black crows and inside bars. It also reports closes that cross support or resistance.

### Does the scanner include the current unfinished candle?

No. It downloads only intervals that have ended and ignores the current unfinished candle.

### Why do different exchanges show different candlestick patterns?

Each exchange has its own trades and prices. The scanner reports every detection and lists other exchanges where the same pattern occurred for the same asset and interval.

### Do candlestick patterns predict future prices?

No. The rules describe historical candle shapes and price levels. A pattern can appear without any subsequent change in direction, and different charting applications use different detection rules.

## Complete crypto candlestick patterns API program {#complete-program}

<<< @/../examples/crypto-candlestick-patterns-api.ts

## Related crypto candlestick and chart guides {#related}

- [Hyperliquid candlestick patterns API](/guides/hyperliquid-candlestick-patterns-api): scan Hyperliquid markets and calculate daily pivot points.
- [Binance candlestick patterns API](https://docs.siebly.com/binance/guides/binance-candlestick-patterns-api.html): detect patterns in Binance candles.
- [Crypto OHLCV API](/guides/crypto-ohlcv-api): build live candlestick charts.
- [Crypto technical indicators API](/guides/crypto-technical-indicators-api): calculate RSI, MACD and moving averages.
- [Historical crypto data API](/guides/historical-crypto-data-api): download and store historical candles.
- [Siebly crypto exchange SDKs](https://siebly.com/): find the SDK for each exchange.
- [Siebly Hyperliquid SDK](https://siebly.io/sdk/hyperliquid/javascript): get started with the Hyperliquid JavaScript SDK.
- [Detect crypto chart patterns across 10 exchanges](/guides/crypto-chart-patterns-api)
