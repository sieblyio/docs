---
title: "Gate.io Technical Indicators API: RSI, MACD and Moving Averages in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Calculate Gate.io RSI, MACD, SMA, EMA, Bollinger Bands and ATR in TypeScript with gateio-api. Compare timeframes, export indicators and serve them over HTTP."
faq:
  - q: "Does the Gate.io technical indicators API need an API key?"
    a: "No. This guide uses public candle data and does not read accounts or place orders."
  - q: "How do I get Gate.io RSI in TypeScript?"
    a: "Use `RestClient.getSpotCandles()` to download candles, then calculate RSI from consecutive closing prices. The complete program returns RSI for each candle, and `--json` prints all calculated fields."
  - q: "Why might these values differ from Gate.io charts?"
    a: "Indicator values depend on the starting data, smoothing method and whether the current candle is included. Increasing `--lookback` reduces the influence of the initial values on EMA, RSI and ATR."
---

# Gate.io Technical Indicators API: RSI, MACD and Moving Averages in TypeScript

Calculate Gate.io RSI, MACD, moving averages and other technical indicators with the [gateio-api](https://www.npmjs.com/package/gateio-api) SDK from [Siebly](https://siebly.io/). The program downloads public OHLCV candles, calculates indicators in TypeScript and compares several timeframes. You can export the results or read them from a local HTTP server.

## Install the Gate.io SDK and calculate technical indicators {#install}

Use Node.js 24 or later.

```sh
npm install gateio-api
```

Save the [complete program](#complete-program) as `gateio-technical-indicators-api.mts`.

```sh
node gateio-technical-indicators-api.mts show
node gateio-technical-indicators-api.mts show --market usdt --symbol BTC_USDT --interval 4h --rsi 21 --rows 10
```

With no options, `show` calculates hourly indicators for `BTC_USDT` and `ETH_USDT`. Use `--symbol` to select up to ten comma-separated symbols. These requests use public market data and need no API key.

## Gate.io markets and candle methods {#markets}

| `--market` | Example symbol | SDK method |
| --- | --- | --- |
| `spot` | `BTC_USDT` | `RestClient.getSpotCandles()` |
| `usdt` | `BTC_USDT` | `RestClient.getFuturesCandles()` |
| `btc` | `BTC_USD` | `RestClient.getFuturesCandles()` |

Select `usdt` or `btc` to calculate indicators for Gate.io Futures settled in that currency. Futures volume remains in the contract units reported by Gate.io.

`--interval` accepts `1m`, `5m`, `15m`, `30m`, `1h`, `4h` and `1d`. Set `--lookback` from 100 to 1000 to choose how many candles to read. The default is 300.

## Gate.io indicator calculations {#calculations}

| Indicator | Output fields | Calculation |
| --- | --- | --- |
| Simple moving averages | `sma20`, `sma50` | Mean of the latest 20 or 50 closing prices |
| Exponential moving averages | `ema12`, `ema26` | Closing-price averages initialised with a simple moving average |
| Relative strength index | `rsi` | Wilder's smoothing over the period set by `--rsi`, default 14 |
| MACD | `macd`, `macdSignal`, `macdHistogram` | EMA 12 minus EMA 26, a 9-period EMA of that difference, and the difference between the two lines |
| Bollinger Bands | `bollingerUpper`, `bollingerMiddle`, `bollingerLower` | 20-period simple moving average and bands two population standard deviations away |
| Average true range | `atr14` | Wilder's 14-period average of true range |
| Rolling volume-weighted average price | `vwap20` | Typical price weighted by volume over 20 candles |
| On-balance volume | `obv` | Cumulative volume over the downloaded candles, adding volume when the close rises and subtracting it when the close falls |

The `cross` field is `bullish` when MACD crosses above its signal line and `bearish` when it crosses below. Indicators are `null` until enough candles are available. RSI is 50 when there have been no price changes and 100 when there have been only gains. OBV depends on the start of the downloaded window.

Only closed candles are used by default. Add `--includeopen` to calculate provisional values for the current candle. If Gate.io returns fewer candles than requested, the program reports the number missing and calculates from the candles it received, without inserting replacement candles. At least 60 candles are required.

## Compare Gate.io indicators across timeframes {#scan}

```sh
node gateio-technical-indicators-api.mts scan --symbol BTC_USDT,ETH_USDT --intervals 15m,1h,4h,1d
```

`scan` prints the latest row for each symbol and interval. It accepts up to four intervals. Set `--rsi` to any integer from 2 to 50.

## Monitor and export Gate.io indicators {#watch}

```sh
node gateio-technical-indicators-api.mts watch --symbol BTC_USDT --samples 60 --every 60 --rows 1 --out exports/gateio-indicators.jsonl
node gateio-technical-indicators-api.mts show --interval 1d --rows 30 --out exports/gateio-daily.csv --json
```

Watch mode polls REST for the number of samples set by `--samples`, waiting `--every` seconds between samples. It prints each sample but saves only candles that have not already been written to the output file. With `--includeopen`, it also saves updates to the current candle. If more closed candles could occur between samples than `--rows` allows, increase `--rows` to retain all of them.

`--out` accepts a new `.csv` or `.jsonl` file. The program creates the file with owner-only permissions and refuses to overwrite an existing file. For streaming candles, see the [Gate.io WebSocket guide](/guides/websockets).

## Serve Gate.io technical indicators over HTTP {#serve}

```sh
node gateio-technical-indicators-api.mts serve --symbol BTC_USDT --interval 1h --port 8791
curl http://127.0.0.1:8791/indicators
curl "http://127.0.0.1:8791/indicators?interval=1d"
```

The server listens only on `127.0.0.1`. It accepts the symbols configured at startup and the intervals configured by `--interval` and `--intervals`. Concurrent requests for the same symbol and interval share one calculation, which is cached for ten seconds.

## Gate.io Technical Indicators API questions {#faq}

### Does the Gate.io technical indicators API need an API key?

No. This guide uses public candle data and does not read accounts or place orders.

### How do I get Gate.io RSI in TypeScript?

Use `RestClient.getSpotCandles()` to download candles, then calculate RSI from consecutive closing prices. The complete program returns RSI for each candle, and `--json` prints all calculated fields.

### Why might these values differ from Gate.io charts?

Indicator values depend on the starting data, smoothing method and whether the current candle is included. Increasing `--lookback` reduces the influence of the initial values on EMA, RSI and ATR.

## Gate.io Technical Indicators API program {#complete-program}

<<< @/../examples/gateio-technical-indicators-api.ts

## More Gate.io API guides {#related}

- [Gate.io market data](/guides/market-data)
- [Gate.io historical data API](/guides/gateio-historical-data-api)
- [Gate.io trading bot](/guides/gateio-trading-bot)
- [Hyperliquid technical indicators API](https://docs.siebly.com/hyperliquid/guides/hyperliquid-technical-indicators-api.html)
- [Crypto technical indicators from ten exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-technical-indicators-api.html)
- [Siebly crypto exchange SDKs](https://siebly.com/)

## Gate.io Chart API guide {#gateio-chart-api}

To create a Gate.io candlestick chart and save it as HTML, SVG, CSV or JSON, see the [Gate.io Chart API guide](/guides/gateio-chart-api).
