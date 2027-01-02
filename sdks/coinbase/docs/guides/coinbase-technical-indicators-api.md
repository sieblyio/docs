---
title: "Coinbase Technical Indicators API: RSI, MACD and Moving Averages in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Calculate Coinbase RSI, MACD, SMA, EMA, Bollinger Bands and ATR in TypeScript with coinbase-api. Compare timeframes, export indicators and serve them over HTTP."
faq:
  - q: "Does the Coinbase technical indicators API need an API key?"
    a: "No. This guide uses public candle data and does not read accounts or place orders."
  - q: "How do I get Coinbase RSI in TypeScript?"
    a: "Use `CBAdvancedTradeClient.getPublicProductCandles()` to download candles, then calculate RSI from consecutive closing prices. The complete program returns RSI for each candle, and `--json` prints all calculated fields."
  - q: "Why might these values differ from Coinbase charts?"
    a: "Indicator values depend on the starting data, smoothing method and whether the current candle is included. Increasing `--lookback` reduces the influence of the initial values on EMA, RSI and ATR."
---

# Coinbase Technical Indicators API: RSI, MACD and Moving Averages in TypeScript

Calculate Coinbase RSI, MACD, moving averages and other technical indicators with the [coinbase-api](https://www.npmjs.com/package/coinbase-api) SDK from [Siebly](https://siebly.com/). The program downloads public OHLCV candles, calculates indicators in TypeScript and compares several timeframes. You can export the results or read them from a local HTTP server.

## Install the Coinbase SDK and calculate technical indicators {#install}

Use Node.js 24 or later.

```sh
npm install coinbase-api
```

Save the [complete program](#complete-program) as `coinbase-technical-indicators-api.mts`.

```sh
node coinbase-technical-indicators-api.mts show
node coinbase-technical-indicators-api.mts show --market exchange --symbol BTC-USD --interval 1d --rsi 21 --rows 10
```

With no options, `show` calculates hourly indicators for `BTC-USD` and `ETH-USD`. Use `--symbol` to select up to ten comma-separated symbols. These requests use public market data and need no API key.

## Coinbase markets and candle methods {#markets}

| `--market` | Example symbol | SDK method |
| --- | --- | --- |
| `advanced` | `BTC-USD` | `CBAdvancedTradeClient.getPublicProductCandles()` |
| `exchange` | `BTC-USD` | `CBExchangeClient.getProductCandles()` |

The default `advanced` market uses Coinbase Advanced Trade public candles. Both Coinbase sources read up to 300 candles per request. Coinbase Exchange supports `1m`, `5m`, `15m`, `1h` and `1d`; use `advanced` for `30m` or `4h`. Coinbase can omit intervals in which no trades occurred.

`--interval` accepts `1m`, `5m`, `15m`, `30m`, `1h`, `4h` and `1d`. Coinbase Exchange does not support 30-minute or four-hour candles. Set `--lookback` from 100 to 1000 to choose how many candles to read. The default is 300.

## Coinbase indicator calculations {#calculations}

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

Only closed candles are used by default. Add `--includeopen` to calculate provisional values for the current candle. If Coinbase returns fewer candles than requested, the program reports the number missing and calculates from the candles it received, without inserting replacement candles. At least 60 candles are required.

## Compare Coinbase indicators across timeframes {#scan}

```sh
node coinbase-technical-indicators-api.mts scan --symbol BTC-USD,ETH-USD --intervals 15m,1h,4h,1d
```

`scan` prints the latest row for each symbol and interval. It accepts up to four intervals. When scanning Coinbase Exchange, choose `--intervals 15m,1h,1d`. Set `--rsi` to any integer from 2 to 50.

## Monitor and export Coinbase indicators {#watch}

```sh
node coinbase-technical-indicators-api.mts watch --symbol BTC-USD --samples 60 --every 60 --rows 1 --out exports/coinbase-indicators.jsonl
node coinbase-technical-indicators-api.mts show --interval 1d --rows 30 --out exports/coinbase-daily.csv --json
```

Watch mode polls REST for the number of samples set by `--samples`, waiting `--every` seconds between samples. It prints each sample but saves only candles that have not already been written to the output file. With `--includeopen`, it also saves updates to the current candle. If more closed candles could occur between samples than `--rows` allows, increase `--rows` to retain all of them.

`--out` accepts a new `.csv` or `.jsonl` file. The program creates the file with owner-only permissions and refuses to overwrite an existing file. For streaming candles, see the [Coinbase WebSocket guide](/guides/websockets).

## Serve Coinbase technical indicators over HTTP {#serve}

```sh
node coinbase-technical-indicators-api.mts serve --symbol BTC-USD --interval 1h --port 8791
curl http://127.0.0.1:8791/indicators
curl "http://127.0.0.1:8791/indicators?interval=1d"
```

The server listens only on `127.0.0.1`. It accepts the symbols configured at startup and the intervals configured by `--interval` and `--intervals`. Concurrent requests for the same symbol and interval share one calculation, which is cached for ten seconds.

## Coinbase Technical Indicators API questions {#faq}

### Does the Coinbase technical indicators API need an API key?

No. This guide uses public candle data and does not read accounts or place orders.

### How do I get Coinbase RSI in TypeScript?

Use `CBAdvancedTradeClient.getPublicProductCandles()` to download candles, then calculate RSI from consecutive closing prices. The complete program returns RSI for each candle, and `--json` prints all calculated fields.

### Why might these values differ from Coinbase charts?

Indicator values depend on the starting data, smoothing method and whether the current candle is included. Increasing `--lookback` reduces the influence of the initial values on EMA, RSI and ATR.

## Coinbase Technical Indicators API program {#complete-program}

<<< @/../examples/coinbase-technical-indicators-api.ts

## More Coinbase API guides {#related}

- [Coinbase market data](/guides/market-data)
- [Coinbase historical data API](/guides/coinbase-historical-data-api)
- [Coinbase trading bot](/guides/coinbase-trading-bot)
- [Hyperliquid technical indicators API](https://docs.siebly.com/hyperliquid/guides/hyperliquid-technical-indicators-api.html)
- [Crypto technical indicators from ten exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-technical-indicators-api.html)
- [Siebly crypto exchange SDKs](https://siebly.com/)

## Coinbase Candlestick Patterns API guide {#coinbase-candlestick-patterns-api}

To detect candlestick patterns and find support and resistance levels, see the [Coinbase Candlestick Patterns API guide](/guides/coinbase-candlestick-patterns-api).

## Coinbase Chart API guide {#coinbase-chart-api}

To create a Coinbase candlestick chart and save it as HTML, SVG, CSV or JSON, see the [Coinbase Chart API guide](/guides/coinbase-chart-api).
