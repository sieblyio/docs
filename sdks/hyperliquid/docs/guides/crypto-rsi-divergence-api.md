---
title: "Crypto RSI Divergence API in TypeScript: Regular and Hidden Divergence"
titleTemplate: ":title | Siebly Docs"
description: "Detect bullish, bearish, regular and hidden RSI divergence in crypto candles with TypeScript. Compare 10 exchanges, monitor confirmed signals and export charts."
faq:
  - q: "How do you detect RSI divergence in crypto?"
    a: "Find consecutive swing highs or lows in RSI and compare them with the price at the same candles. If price makes a lower low while RSI makes a higher low, that is regular bullish divergence. If price makes a higher high while RSI makes a lower high, that is regular bearish divergence."
  - q: "What is hidden RSI divergence?"
    a: "Hidden bullish divergence occurs when price makes a higher low and RSI makes a lower low. Hidden bearish divergence occurs when price makes a lower high and RSI makes a higher high."
  - q: "Does the RSI divergence indicator repaint?"
    a: "This program reports a divergence only after the confirmation candles have closed. With the default settings, that requires five closed candles after the pivot."
  - q: "Which timeframe can I use for crypto RSI divergence?"
    a: "The program supports 1-minute, 5-minute, 15-minute, 1-hour, 4-hour and daily candles. Use --interval to choose one."
---
# Crypto RSI divergence API in TypeScript {#crypto-rsi-divergence-api}

RSI divergence occurs when the relative strength index and the price move in opposite directions between two swing points. This Node.js program finds regular and hidden divergence in public candles from 10 crypto exchanges with the [Siebly SDKs](https://siebly.io/).

## Install and run the crypto RSI divergence program {#install}

Use Node.js 22.18 or newer, or Node.js 24 or newer.

```sh
mkdir crypto-rsi-divergence-api
cd crypto-rsi-divergence-api
npm init -y
npm pkg set type=module
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `crypto-rsi-divergence-api.mts`, then run:

```sh
node crypto-rsi-divergence-api.mts --asset BTC
```

The default run reads the latest 300 closed hourly candles for the Hyperliquid BTC perpetual and calculates a 14-period RSI. Additional earlier candles initialise the calculation. The program uses public market data and needs no API key or wallet.

## Regular and hidden RSI divergence {#calculation}

The program calculates RSI with Wilder's smoothing. The first value uses the average gain and average loss over the first RSI period. Each later close updates both averages by giving the previous average a weight of `(period - 1) / period`.

It then finds local highs and lows in the RSI series. By default, an RSI low must be lower than the five RSI values before it and no higher than the five after it. An RSI high follows the opposite rule. Each pivot is compared with the previous confirmed pivot of the same kind.

| Type | Price at the second pivot | RSI at the second pivot |
| --- | --- | --- |
| Regular bullish | Lower low | Higher low |
| Regular bearish | Higher high | Lower high |
| Hidden bullish | Higher low | Lower low |
| Hidden bearish | Lower high | Higher high |

Price comparisons use closing prices by default. Set `--source high-low` to use candle lows for RSI lows and candle highs for RSI highs.

A divergence becomes available only when the fifth candle after its second pivot has closed. The output records this as `confirmedAt`, separately from `time`, the opening time of the pivot candle. For hourly candles, confirmation is therefore six hours after the pivot candle opens.

A regular bullish divergence is marked invalid if a later candle closes below the second pivot's price. A regular bearish divergence is marked invalid if a later candle closes above that pivot's price. Hidden divergences have no invalidation rule in this program. If an exchange omits a candle, the calculation restarts after the gap.

## Scan 10 exchanges for RSI divergence {#exchanges}

```sh
node crypto-rsi-divergence-api.mts --asset BTC --exchanges all --interval 1h
node crypto-rsi-divergence-api.mts --asset ETH --exchanges hyperliquid,binance,coinbase,kraken --interval 4h --types regular-bullish,regular-bearish
node crypto-rsi-divergence-api.mts --asset SOL --exchanges hyperliquid --interval 1d --end 2026-12-01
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

Hyperliquid and HTX use perpetual contracts; the other exchanges use Spot markets. Check the `missing` and `error` fields if an exchange returns fewer candles than expected.

## Export RSI divergence charts and CSV {#export}

```sh
node crypto-rsi-divergence-api.mts --asset BTC --exchanges all --out rsi.html
node crypto-rsi-divergence-api.mts --asset BTC --out rsi.svg
node crypto-rsi-divergence-api.mts --asset ETH --exchanges all --out rsi.csv
node crypto-rsi-divergence-api.mts --asset ETH --format json --out rsi.json
```

The output file extension selects the format. Charts show price above RSI, with green lines for bullish divergence and red lines for bearish divergence. Hidden divergences use dashed lines.

## Monitor newly confirmed RSI divergences {#watch}

```sh
node crypto-rsi-divergence-api.mts watch --asset BTC --exchanges hyperliquid,binance --interval 15m --poll 60
```

Watch mode prints one JSON object per line. The first check prints existing divergences as `historical` events. Later checks print `confirmed` and `invalidated` events. Press Ctrl+C to stop.

## Serve a local RSI divergence API {#server}

```sh
node crypto-rsi-divergence-api.mts serve --port 3000
```

Open `http://127.0.0.1:3000` for the chart, or request data:

```sh
curl 'http://127.0.0.1:3000/api/rsi-divergence?asset=ETH&interval=4h'
curl 'http://127.0.0.1:3000/api/rsi-divergence?exchanges=hyperliquid,binance&format=csv'
curl -o rsi.svg 'http://127.0.0.1:3000/api/rsi-divergence?format=svg'
```

Query parameters override the options used to start the server. The server listens on localhost and caches responses for 30 seconds.

## RSI divergence API options {#options}

| Option | Default | Values |
| --- | --- | --- |
| `--asset` | `BTC` | Base asset, such as `ETH` or `SOL` |
| `--exchanges` | `hyperliquid` | Comma-separated exchange names, or `all` |
| `--interval` | `1h` | `1m`, `5m`, `15m`, `1h`, `4h`, `1d` |
| `--count` | `300` | Number of closed candles to analyse, from 30 to 1,000 |
| `--period` | `14` | RSI period, from 2 to 100 |
| `--left` | `5` | Candles before a pivot, from 1 to 30 |
| `--right` | `5` | Candles after a pivot needed to confirm it, from 1 to 30 |
| `--min-gap` | `5` | Minimum number of candles between two pivots |
| `--max-gap` | `60` | Maximum number of candles between two pivots |
| `--min-change` | `1` | Minimum difference between the RSI values of two pivots |
| `--source` | `close` | `close` or `high-low` |
| `--types` | `all` | `regular-bullish`, `regular-bearish`, `hidden-bullish`, `hidden-bearish` |
| `--end` | Current interval | Exclusive UTC end time |
| `--format` | `table` | `table`, `json`, `csv`, `svg` or `html` |
| `--out` | Terminal | File path with a `.json`, `.csv`, `.svg` or `.html` extension |
| `--chart` | First exchange | Exchange to draw in a single SVG chart |
| `--poll` | `60` | Seconds between checks in watch mode |
| `--port` | `3000` | Local server port |

## Frequently asked questions {#faq}

### How do you detect RSI divergence in crypto?

Find consecutive swing highs or lows in RSI and compare them with the price at the same candles. If price makes a lower low while RSI makes a higher low, that is regular bullish divergence. If price makes a higher high while RSI makes a lower high, that is regular bearish divergence.

### What is hidden RSI divergence?

Hidden bullish divergence occurs when price makes a higher low and RSI makes a lower low. Hidden bearish divergence occurs when price makes a lower high and RSI makes a higher high.

### Does the RSI divergence indicator repaint?

This program reports a divergence only after the confirmation candles have closed. With the default settings, that requires five closed candles after the pivot.

### Which timeframe can I use for crypto RSI divergence?

The program supports 1-minute, 5-minute, 15-minute, 1-hour, 4-hour and daily candles. Use --interval to choose one.

## Complete crypto RSI divergence API program {#complete-program}

<<< @/../examples/crypto-rsi-divergence-api.ts

## Related crypto indicator guides {#next-steps}

- [Calculate crypto technical indicators](/guides/crypto-technical-indicators-api)
- [Calculate Fibonacci retracement and extension levels](/guides/crypto-fibonacci-retracement-api)
- [Build live crypto candlestick charts](/guides/crypto-ohlcv-api)
- [Hyperliquid API and SDK](https://siebly.com/)
- [Hyperliquid API: market data, accounts and trading in TypeScript](/guides/hyperliquid-api-nodejs)
- [Hyperliquid JavaScript SDK: build a live market dashboard](/guides/hyperliquid-javascript-sdk)
- [Binance API: Spot and Futures market data, accounts and trading](https://docs.siebly.com/binance/guides/binance-api-nodejs.html)
- [Create a crypto exchange API service for 10 exchanges](/guides/crypto-exchange-api)
- [Calculate the crypto stochastic oscillator](/guides/crypto-stochastic-api)
