---
title: "Crypto MACD API in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Calculate crypto MACD, signal line crossovers, zero-line crossings, histograms and divergence in TypeScript from candles on 10 exchanges."
faq:
  - q: "How do you calculate MACD for crypto?"
    a: "Subtract the 26-period exponential moving average of closing prices from the 12-period exponential moving average. A 9-period exponential moving average of that result gives the signal line."
  - q: "What does the MACD histogram show?"
    a: "The histogram is the difference between MACD and its signal line. It is positive when MACD is above the signal line and negative when MACD is below it."
  - q: "Can I calculate crypto MACD without an API key?"
    a: "Yes. This program uses public candle data and does not require exchange API keys or a wallet."
  - q: "Why do MACD values differ between charting tools?"
    a: "Charting tools can initialise their exponential moving averages differently or download different amounts of history. An unfinished candle can also change the latest value before it closes. This program starts each exponential moving average with a simple average and uses closed candles only."
---
# Crypto MACD API in TypeScript {#crypto-macd-api}

Moving Average Convergence Divergence (MACD) is the difference between a fast and a slow exponential moving average of closing prices. This Node.js program calculates MACD from public exchange candles with the [Siebly SDKs](https://siebly.io/). It records signal line and zero-line crossings and compares price and MACD turning points to find regular divergence.

## Install and run the crypto MACD program {#install}

Use Node.js 22.18 or newer, or Node.js 24 or newer.

```sh
mkdir crypto-macd-api
cd crypto-macd-api
npm init -y
npm pkg set type=module
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `crypto-macd-api.mts`, then run:

```sh
node crypto-macd-api.mts --asset BTC
```

By default, the program returns the latest 180 closed daily candles for the Hyperliquid BTC perpetual. It also downloads 87 earlier candles to initialise the default 12, 26 and 9 period calculation. No API key or wallet is needed.

## How MACD, the signal line and the histogram are calculated {#calculation}

With the default settings:

- MACD = 12-period exponential moving average (EMA) minus 26-period EMA.
- Signal line = 9-period EMA of the MACD line.
- Histogram = MACD minus the signal line.

For each EMA, the multiplier is `2 / (period + 1)`. Each EMA begins with the simple average of its first values. With no missing candles, MACD is first available on the 26th candle, and the signal line and histogram on the 34th.

The output also includes `macdPercent`, which is MACD divided by the closing price and multiplied by 100. MACD itself is measured in the same currency units as the price, so this percentage is useful when comparing assets with very different prices. `histogramTrend` says whether the latest histogram value rose, fell or stayed unchanged from the previous candle.

If a candle is missing, the calculation restarts with the next available candle, and all three values remain `null` until enough new candles arrive. Unfinished candles are excluded. HTX daily candles are built from 4-hour candles aligned to UTC.

## Detect MACD crossovers and divergence {#events}

| Event | Meaning |
| --- | --- |
| `bullish-signal-cross` | MACD crosses above its signal line, and the histogram becomes positive |
| `bearish-signal-cross` | MACD crosses below its signal line, and the histogram becomes negative |
| `bullish-zero-cross` | MACD crosses above zero, so the fast EMA is now above the slow EMA |
| `bearish-zero-cross` | MACD crosses below zero, so the fast EMA is now below the slow EMA |
| `bullish-divergence` | A turning point in closing prices is lower than the previous low, while MACD at that point is higher |
| `bearish-divergence` | A turning point in closing prices is higher than the previous high, while MACD at that point is lower |

Crossovers are confirmed when their candle closes. If a value lands exactly on the line it is crossing, the program waits for a later candle to establish which side it is on.

Divergence uses turning points in closing prices. By default, each turning point is compared with five candles before it and five after it. Change this with `--pivot`. An event's `time` is the opening time of the turning-point candle, and `confirmedAt` is the closing time of the last candle needed to confirm it. By default, divergence is confirmed five candles after the turning-point candle closes. Events are included when their confirmation falls within the requested output period.

## Compare crypto MACD across 10 exchanges {#exchanges}

```sh
node crypto-macd-api.mts --asset BTC --exchanges all
node crypto-macd-api.mts --asset ETH --exchanges hyperliquid,binance,coinbase,kraken --interval 4h
node crypto-macd-api.mts --asset SOL --exchanges hyperliquid --interval 1h --fast 8 --slow 21 --signal 5 --pivot 3
node crypto-macd-api.mts --asset BTC --end 2026-12-01
```

| Exchange | SDK | BTC market |
| --- | --- | --- |
| [Hyperliquid](https://docs.siebly.com/hyperliquid/) | [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) | BTC perpetual (USDC) |
| [Binance](https://docs.siebly.com/binance/) | [`binance`](https://www.npmjs.com/package/binance) | BTCUSDT Spot |
| [Bybit](https://docs.siebly.com/bybit/) | [`bybit-api`](https://www.npmjs.com/package/bybit-api) | BTCUSDT Spot |
| [OKX](https://docs.siebly.com/okx/) | [`okx-api`](https://www.npmjs.com/package/okx-api) | BTC-USDT Spot |
| [Bitget](https://docs.siebly.com/bitget/) | [`bitget-api`](https://www.npmjs.com/package/bitget-api) | BTCUSDT Spot |
| [KuCoin](https://docs.siebly.com/kucoin/) | [`kucoin-api`](https://www.npmjs.com/package/kucoin-api) | BTC-USDT Spot |
| [Gate.io](https://docs.siebly.com/gateio/) | [`gateio-api`](https://www.npmjs.com/package/gateio-api) | BTC_USDT Spot |
| [Coinbase](https://docs.siebly.com/coinbase/) | [`coinbase-api`](https://www.npmjs.com/package/coinbase-api) | BTC-USD Spot |
| [Kraken](https://docs.siebly.com/kraken/) | [`@siebly/kraken-api`](https://www.npmjs.com/package/@siebly/kraken-api) | BTCUSD Spot |
| [HTX](https://docs.siebly.com/htx/) | [`@siebly/htx-api`](https://www.npmjs.com/package/@siebly/htx-api) | BTC-USDT perpetual |

Hyperliquid and HTX use perpetual contracts; the other exchanges use Spot markets. JSON output includes a `comparison` object counting the exchanges where MACD is above, below or equal to its signal line. An exchange is counted as unavailable if its latest closed candle is missing or the signal line cannot be calculated.

Check `missing` and `error` for incomplete data. Kraken retains only its most recent candles, which can limit how much history is available for long periods or an earlier end date.

## Export MACD charts and CSV {#export}

```sh
node crypto-macd-api.mts --asset BTC --exchanges all --out macd.html
node crypto-macd-api.mts --asset BTC --out macd.svg
node crypto-macd-api.mts --asset ETH --exchanges all --out macd.csv
node crypto-macd-api.mts --asset ETH --format json --out macd.json
```

The output file extension selects the format. The upper chart shows closing prices, both exponential moving averages and signal line crossings. The lower chart shows MACD, the signal line and the histogram. CSV files contain one row per candle and exchange. Divergence events appear in the CSV row of the candle that confirmed them, while JSON keeps both the turning-point time and the confirmation time.

## Monitor new MACD events {#watch}

```sh
node crypto-macd-api.mts watch --asset BTC --exchanges hyperliquid,binance --interval 4h --poll 300
```

Watch mode prints one JSON object per line. Existing events are printed as `historical`, and subsequent events as `confirmed`. Press Ctrl+C to stop.

## Serve a local MACD API {#server}

```sh
node crypto-macd-api.mts serve --port 3000
```

Open `http://127.0.0.1:3000` for the chart, or request data:

```sh
curl 'http://127.0.0.1:3000/api/macd?asset=ETH&interval=4h'
curl 'http://127.0.0.1:3000/api/macd?exchanges=hyperliquid,binance&fast=8&slow=21&signal=5&format=csv'
curl -o macd.svg 'http://127.0.0.1:3000/api/macd?format=svg'
```

Query parameters override the options used to start the server. The server listens on localhost and caches responses for 30 seconds.

## MACD API options {#options}

| Option | Default | Values |
| --- | --- | --- |
| `--asset` | `BTC` | Base asset, such as `ETH` or `SOL` |
| `--exchanges` | `hyperliquid` | Comma-separated exchange names, or `all` |
| `--interval` | `1d` | `1m`, `5m`, `15m`, `1h`, `4h`, `1d` |
| `--count` | `180` | Number of closed candles to return, from 10 to 1,000 |
| `--fast` | `12` | Fast EMA period, from 2 to 199 |
| `--slow` | `26` | Slow EMA period, from 3 to 200; must exceed `--fast` |
| `--signal` | `9` | Signal line EMA period, from 2 to 100 |
| `--pivot` | `5` | Candles on each side of a divergence turning point, from 1 to 20 |
| `--end` | Current interval | Exclusive UTC end time |
| `--format` | `table` | `table`, `json`, `csv`, `svg` or `html` |
| `--out` | Terminal | File path with a `.json`, `.csv`, `.svg` or `.html` extension |
| `--chart` | First exchange | Exchange to draw in a single SVG chart |
| `--poll` | `60` | Seconds between checks in watch mode |
| `--port` | `3000` | Local server port |

## Frequently asked questions {#faq}

### How do you calculate MACD for crypto?

Subtract the 26-period exponential moving average of closing prices from the 12-period exponential moving average. A 9-period exponential moving average of that result gives the signal line.

### What does the MACD histogram show?

The histogram is the difference between MACD and its signal line. It is positive when MACD is above the signal line and negative when MACD is below it.

### Can I calculate crypto MACD without an API key?

Yes. This program uses public candle data and does not require exchange API keys or a wallet.

### Why do MACD values differ between charting tools?

Charting tools can initialise their exponential moving averages differently or download different amounts of history. An unfinished candle can also change the latest value before it closes. This program starts each exponential moving average with a simple average and uses closed candles only.

## Complete crypto MACD API program {#complete-program}

<<< @/../examples/crypto-macd-api.ts

## Related crypto indicator guides {#next-steps}

- [Calculate crypto technical indicators](/guides/crypto-technical-indicators-api)
- [Detect crypto RSI divergence](/guides/crypto-rsi-divergence-api)
- [Detect crypto golden crosses and death crosses](/guides/crypto-golden-cross-api)
- [Hyperliquid API and SDK](https://siebly.com/)
- [Hyperliquid API: market data, accounts and trading in TypeScript](/guides/hyperliquid-api-nodejs)
- [Hyperliquid JavaScript SDK: build a live market dashboard](/guides/hyperliquid-javascript-sdk)
- [Binance API: Spot and Futures market data, accounts and trading](https://docs.siebly.com/binance/guides/binance-api-nodejs.html)
- [Create a crypto exchange API service for 10 exchanges](/guides/crypto-exchange-api)
- [Calculate the crypto stochastic oscillator](/guides/crypto-stochastic-api)
