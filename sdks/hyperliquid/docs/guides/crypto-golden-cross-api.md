---
title: "Crypto Golden Cross and Death Cross API in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Detect golden crosses and death crosses between the 50-day and 200-day moving averages in crypto. Scan 10 exchanges, use SMA or EMA, and export charts."
faq:
  - q: "What is a golden cross in crypto?"
    a: "A golden cross occurs when the 50-day moving average crosses above the 200-day moving average. The calculation describes past price movement and can be followed by a reversal."
  - q: "What is a death cross in crypto?"
    a: "A death cross occurs when the 50-day moving average crosses below the 200-day moving average."
  - q: "Does a crypto golden cross use weekends?"
    a: "Crypto markets trade every day, so the daily calculation in this program includes Saturdays and Sundays. Daily candles start and end at midnight UTC."
  - q: "Can I detect golden crosses with exponential moving averages?"
    a: "Yes. Run the program with --average ema to compare exponential moving averages. Use --fast and --slow to change the periods."
---
# Crypto golden cross and death cross API in TypeScript {#crypto-golden-cross-api}

A golden cross occurs when a cryptocurrency's 50-day moving average rises above its 200-day moving average. The opposite movement, when the 50-day average falls below the 200-day average, is a death cross. This Node.js program finds both in public exchange candles using the [Siebly SDKs](https://siebly.io/).

## Install and run the crypto golden cross program {#install}

Use Node.js 22.18 or newer, or Node.js 24 or newer.

```sh
mkdir crypto-golden-cross-api
cd crypto-golden-cross-api
npm init -y
npm pkg set type=module
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `crypto-golden-cross-api.mts`, then run:

```sh
node crypto-golden-cross-api.mts --asset BTC
```

By default, the program analyses the latest 365 closed daily candles for the Hyperliquid BTC perpetual. It downloads 200 earlier daily candles to calculate the moving averages from the beginning of that period. All requests use public market data and need no API key or wallet.

## How golden crosses and death crosses are calculated {#calculation}

The program uses simple moving averages (SMA) of closing prices. The 50-day SMA is the average of the latest 50 daily closes, and the 200-day SMA is the average of the latest 200. Set `--average ema` to use exponential moving averages, which give more weight to recent closes. Each EMA starts with the simple average of its first period of closes.

A crossover is recorded when the candle closes, and its `confirmedAt` value is the candle's closing time. If the two averages are exactly equal for one or more candles, the program waits until one is above or below the other. An unfinished candle is excluded.

For each crossover, `volumeRatio` divides the crossover candle's volume by the average volume of the previous 20 candles. When an opposite crossover follows, the earlier one receives a `reversedAt` time and the number of candles until that reversal.

If a candle is missing, both averages restart with the next available candle. The default 200-period calculation then needs 201 consecutive closed candles to detect a crossover: 200 to establish the initial relationship and one more to detect a change. HTX daily candles are built from 4-hour candles aligned to UTC.

## Scan 10 exchanges for golden crosses and death crosses {#exchanges}

```sh
node crypto-golden-cross-api.mts --asset BTC --exchanges all
node crypto-golden-cross-api.mts --asset ETH --exchanges hyperliquid,binance,coinbase,kraken --average ema
node crypto-golden-cross-api.mts --asset SOL --exchanges hyperliquid --interval 4h --fast 20 --slow 50 --count 500
node crypto-golden-cross-api.mts --asset BTC --end 2026-12-01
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

Hyperliquid and HTX use perpetual contracts; the other exchanges use Spot markets. JSON output includes a `comparison` object counting how many selected exchanges have their fast average above, below or equal to the slow average. An exchange is counted as unavailable if its latest closed candle is missing or the averages cannot be calculated.

Check the `missing` and `error` fields if an exchange returns fewer candles than expected. Kraken retains only its most recent candles, so a large `--count` combined with a long `--slow` period can return incomplete history.

## Export golden cross charts and CSV {#export}

```sh
node crypto-golden-cross-api.mts --asset BTC --exchanges all --out crosses.html
node crypto-golden-cross-api.mts --asset BTC --out crosses.svg
node crypto-golden-cross-api.mts --asset ETH --exchanges all --out crosses.csv
node crypto-golden-cross-api.mts --asset ETH --format json --out crosses.json
```

The output file extension selects the format. Charts mark golden crosses in green and death crosses in red. The lower panel plots the percentage difference between the two averages. CSV files contain one row per candle and exchange, including both averages and any crossover on that candle.

## Monitor new crypto crossovers {#watch}

```sh
node crypto-golden-cross-api.mts watch --asset BTC --exchanges hyperliquid,binance --interval 4h --poll 300
```

Watch mode prints one JSON object per line. The first check prints existing crossovers as `historical` events, and later checks print new ones as `confirmed` events. Press Ctrl+C to stop.

## Serve a local golden cross API {#server}

```sh
node crypto-golden-cross-api.mts serve --port 3000
```

Open `http://127.0.0.1:3000` for the chart, or request data:

```sh
curl 'http://127.0.0.1:3000/api/golden-cross?asset=ETH&interval=1d'
curl 'http://127.0.0.1:3000/api/golden-cross?exchanges=hyperliquid,binance&average=ema&format=csv'
curl -o crosses.svg 'http://127.0.0.1:3000/api/golden-cross?format=svg'
```

Query parameters override the options used to start the server. The server listens on localhost and caches responses for 30 seconds.

## Golden cross API options {#options}

| Option | Default | Values |
| --- | --- | --- |
| `--asset` | `BTC` | Base asset, such as `ETH` or `SOL` |
| `--exchanges` | `hyperliquid` | Comma-separated exchange names, or `all` |
| `--interval` | `1d` | `1m`, `5m`, `15m`, `1h`, `4h`, `1d` |
| `--count` | `365` | Number of closed candles to analyse, from 10 to 1,000 |
| `--fast` | `50` | Fast moving average period, from 2 to 499 |
| `--slow` | `200` | Slow moving average period, from 3 to 500; must exceed `--fast` |
| `--average` | `sma` | `sma` or `ema` |
| `--end` | Current interval | Exclusive UTC end time |
| `--format` | `table` | `table`, `json`, `csv`, `svg` or `html` |
| `--out` | Terminal | File path with a `.json`, `.csv`, `.svg` or `.html` extension |
| `--chart` | First exchange | Exchange to draw in a single SVG chart |
| `--poll` | `60` | Seconds between checks in watch mode |
| `--port` | `3000` | Local server port |

## Frequently asked questions {#faq}

### What is a golden cross in crypto?

A golden cross occurs when the 50-day moving average crosses above the 200-day moving average. The calculation describes past price movement and can be followed by a reversal.

### What is a death cross in crypto?

A death cross occurs when the 50-day moving average crosses below the 200-day moving average.

### Does a crypto golden cross use weekends?

Crypto markets trade every day, so the daily calculation in this program includes Saturdays and Sundays. Daily candles start and end at midnight UTC.

### Can I detect golden crosses with exponential moving averages?

Yes. Run the program with --average ema to compare exponential moving averages. Use --fast and --slow to change the periods.

## Complete crypto golden cross API program {#complete-program}

<<< @/../examples/crypto-golden-cross-api.ts

## Related crypto indicator guides {#next-steps}

- [Calculate crypto technical indicators](/guides/crypto-technical-indicators-api)
- [Detect crypto RSI divergence](/guides/crypto-rsi-divergence-api)
- [Build live crypto candlestick charts](/guides/crypto-ohlcv-api)
- [Hyperliquid API and SDK](https://siebly.com/)
- [Hyperliquid API: market data, accounts and trading in TypeScript](/guides/hyperliquid-api-nodejs)
- [Hyperliquid JavaScript SDK: build a live market dashboard](/guides/hyperliquid-javascript-sdk)
- [Binance API: Spot and Futures market data, accounts and trading](https://docs.siebly.com/binance/guides/binance-api-nodejs.html)
- [Create a crypto exchange API service for 10 exchanges](/guides/crypto-exchange-api)
- [Calculate the crypto Ichimoku cloud](/guides/crypto-ichimoku-api)
