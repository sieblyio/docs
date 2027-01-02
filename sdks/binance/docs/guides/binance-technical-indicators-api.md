---
title: "Binance Technical Indicators API: RSI, MACD and Moving Averages in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Calculate Binance RSI, MACD, SMA, EMA, Bollinger Bands and ATR in TypeScript with binance. Compare timeframes, export indicators and serve them over HTTP."
faq:
  - q: "Does the Binance technical indicators API need an API key?"
    a: "No. This guide uses public candle data and does not read accounts or place orders."
  - q: "How do I get Binance RSI in TypeScript?"
    a: "Use `MainClient.getKlines()` to download candles, then calculate RSI from consecutive closing prices. The complete program returns RSI for each candle, and `--json` prints all calculated fields."
  - q: "Why might these values differ from Binance charts?"
    a: "Indicator values depend on the starting data, smoothing method and whether the current candle is included. Increasing `--lookback` reduces the influence of the initial values on EMA, RSI and ATR."
---

# Binance Technical Indicators API: RSI, MACD and Moving Averages in TypeScript

Calculate Binance RSI, MACD, moving averages and other technical indicators with the [binance](https://www.npmjs.com/package/binance) SDK from [Siebly](https://siebly.io/). The program downloads public OHLCV candles, calculates indicators in TypeScript and compares several timeframes. You can export the results or read them from a local HTTP server.

## Install the Binance SDK and calculate technical indicators {#install}

Use Node.js 24 or later.

```sh
npm install binance
```

Save the [complete program](#complete-program) as `binance-technical-indicators-api.mts`.

```sh
node binance-technical-indicators-api.mts show
node binance-technical-indicators-api.mts show --market usdm-futures --symbol BTCUSDT --interval 4h --rsi 21 --rows 10
```

With no options, `show` calculates hourly indicators for `BTCUSDT` and `ETHUSDT`. Use `--symbol` to select up to ten comma-separated symbols. These requests use public market data and need no API key.

## Binance markets and candle methods {#markets}

| `--market` | Example symbol | SDK method |
| --- | --- | --- |
| `spot` | `BTCUSDT` | `MainClient.getKlines()` |
| `usdm-futures` | `BTCUSDT` | `USDMClient.getKlines()` |
| `coinm-futures` | `BTCUSD_PERP` | `CoinMClient.getKlines()` |

Each request reads up to 1,000 Spot candles or 500 Futures candles. Coin-margined Futures use a perpetual contract such as `BTCUSD_PERP`. The program retains volume in the units returned by Binance for the selected market.

`--interval` accepts `1m`, `5m`, `15m`, `30m`, `1h`, `4h` and `1d`. Set `--lookback` from 100 to 1000 to choose how many candles to read. The default is 300.

Add `--demo` to read demo market data instead of Mainnet data.

## Binance indicator calculations {#calculations}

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

Only closed candles are used by default. Add `--includeopen` to calculate provisional values for the current candle. If Binance returns fewer candles than requested, the program reports the number missing and calculates from the candles it received, without inserting replacement candles. At least 60 candles are required.

## Compare Binance indicators across timeframes {#scan}

```sh
node binance-technical-indicators-api.mts scan --symbol BTCUSDT,ETHUSDT --intervals 15m,1h,4h,1d
```

`scan` prints the latest row for each symbol and interval. It accepts up to four intervals. Set `--rsi` to any integer from 2 to 50.

## Monitor and export Binance indicators {#watch}

```sh
node binance-technical-indicators-api.mts watch --symbol BTCUSDT --samples 60 --every 60 --rows 1 --out exports/binance-indicators.jsonl
node binance-technical-indicators-api.mts show --interval 1d --rows 30 --out exports/binance-daily.csv --json
```

Watch mode polls REST for the number of samples set by `--samples`, waiting `--every` seconds between samples. It prints each sample but saves only candles that have not already been written to the output file. With `--includeopen`, it also saves updates to the current candle. If more closed candles could occur between samples than `--rows` allows, increase `--rows` to retain all of them.

`--out` accepts a new `.csv` or `.jsonl` file. The program creates the file with owner-only permissions and refuses to overwrite an existing file. For streaming candles, see the [Binance WebSocket guide](/guides/websockets).

## Serve Binance technical indicators over HTTP {#serve}

```sh
node binance-technical-indicators-api.mts serve --symbol BTCUSDT --interval 1h --port 8791
curl http://127.0.0.1:8791/indicators
curl "http://127.0.0.1:8791/indicators?interval=1d"
```

The server listens only on `127.0.0.1`. It accepts the symbols configured at startup and the intervals configured by `--interval` and `--intervals`. Concurrent requests for the same symbol and interval share one calculation, which is cached for ten seconds.

## Binance Technical Indicators API questions {#faq}

### Does the Binance technical indicators API need an API key?

No. This guide uses public candle data and does not read accounts or place orders.

### How do I get Binance RSI in TypeScript?

Use `MainClient.getKlines()` to download candles, then calculate RSI from consecutive closing prices. The complete program returns RSI for each candle, and `--json` prints all calculated fields.

### Why might these values differ from Binance charts?

Indicator values depend on the starting data, smoothing method and whether the current candle is included. Increasing `--lookback` reduces the influence of the initial values on EMA, RSI and ATR.

## Binance Technical Indicators API program {#complete-program}

<<< @/../examples/binance-technical-indicators-api.ts

## More Binance API guides {#related}

- [Binance market data](/guides/market-data)
- [Binance historical data API](/guides/binance-historical-data-api)
- [Binance trading bot](/guides/binance-trading-bot)
- [Hyperliquid technical indicators API](https://docs.siebly.com/hyperliquid/guides/hyperliquid-technical-indicators-api.html)
- [Crypto technical indicators from ten exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-technical-indicators-api.html)
- [Siebly crypto exchange SDKs](https://siebly.com/)

## Binance Candlestick Patterns API guide {#binance-candlestick-patterns-api}

To detect candlestick patterns and find support and resistance levels, see the [Binance Candlestick Patterns API guide](/guides/binance-candlestick-patterns-api).

## Binance Chart API guide {#binance-chart-api}

To create a Binance candlestick chart and save it as HTML, SVG, CSV or JSON, see the [Binance Chart API guide](/guides/binance-chart-api).
