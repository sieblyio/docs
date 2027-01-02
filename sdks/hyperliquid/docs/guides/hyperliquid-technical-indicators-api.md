---
title: "Hyperliquid Technical Indicators API: RSI, MACD and Moving Averages in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Calculate Hyperliquid RSI, MACD, SMA, EMA, Bollinger Bands, ATR and VWAP from REST and WebSocket candles with the @siebly/hyperliquid-api TypeScript SDK."
faq:
  - q: "How do I get Hyperliquid RSI in TypeScript?"
    a: "Download candles with `getCandles()` from `@siebly/hyperliquid-api` and calculate RSI from their closing prices. The program in this guide calculates 14-period RSI together with other indicators."
  - q: "Can I calculate Hyperliquid indicators without an API wallet?"
    a: "Yes. Candle data is public on both Mainnet and Testnet."
  - q: "Why do my indicator values differ slightly from a charting application?"
    a: "Recursive indicators such as EMA, RSI and ATR depend on the starting data. Charts may use a different number of candles, include the open candle or use different smoothing. Increase `--lookback` to reduce the effect of the initial values."
---

# Hyperliquid Technical Indicators API: RSI, MACD and Moving Averages in TypeScript

Use the [@siebly/hyperliquid-api](https://www.npmjs.com/package/@siebly/hyperliquid-api) Hyperliquid TypeScript SDK from [Siebly](https://siebly.io/) to calculate technical indicators for up to ten markets. The program loads candles over REST, updates them from the WebSocket stream, and exports the results or serves them over HTTP.

## Install the Hyperliquid SDK and calculate indicators {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/hyperliquid-api
```

Save the [complete program](#complete-program) as `hyperliquid-technical-indicators-api.mts`.

```sh
node hyperliquid-technical-indicators-api.mts show --coins BTC,ETH,SOL --interval 1h --rows 10
node hyperliquid-technical-indicators-api.mts show --coins BTC --interval 4h --out btc-indicators.csv
```

Public candles require no API key or wallet. Add `--testnet` to read Testnet data.

## Hyperliquid candle intervals and markets {#markets}

`--interval` accepts `1m`, `3m`, `5m`, `15m`, `30m`, `1h`, `2h`, `4h`, `8h`, `12h` and `1d`. The default is `1h`.

The program resolves each market name with `resolveAsset()` and passes the canonical name to `getCandles()`. Prefix HIP-3 markets with their DEX, for example `xyz:TSLA`. Use the [Hyperliquid Spot API guide](/guides/hyperliquid-spot-api) to find Spot market names. Check that the market is listed on the network you select.

`--lookback` sets the number of candles used, from 100 to 2000, with a default of 300. `--rows` sets how many of the latest calculated rows to print or export.

## How the Hyperliquid technical indicators are calculated {#calculations}

| Indicator | Field | Calculation |
| --- | --- | --- |
| Simple moving averages | `sma20`, `sma50` | Average of the last 20 or 50 closing prices |
| Exponential moving averages | `ema12`, `ema26` | Closing-price averages seeded with a simple average, using a smoothing factor of 2 / (period + 1) |
| Relative strength index | `rsi14` | Wilder's smoothing of 14-period gains and losses |
| MACD | `macd`, `macdSignal`, `macdHistogram` | 12-period EMA minus 26-period EMA, with a 9-period EMA signal line |
| Bollinger Bands | `bollingerUpper`, `bollingerLower` | 20-period simple average plus or minus two population standard deviations |
| Average true range | `atr14` | Wilder's 14-period average of true range |
| Rolling VWAP | `vwap20` | Typical price, calculated as (high + low + close) / 3, weighted by volume over the last 20 candles |

When the MACD line crosses its signal line, `cross` contains `bullish` or `bearish`. Otherwise it is `null`. If there were no price changes during the RSI calculation, RSI is 50. Rolling VWAP is `null` when the window has no volume. Values remain `null` until enough candles are available for that indicator.

By default, the program uses only closed candles, so the current candle does not change previously calculated values. Pass `--includeopen` to include the current candle.

## Stream live Hyperliquid indicators {#watch}

```sh
node hyperliquid-technical-indicators-api.mts watch --coins BTC,ETH --interval 1m --seconds 300 --out live-indicators.jsonl
```

Watch mode subscribes to `candle` messages and reloads REST candles to fill any gap between the initial request and the subscription. Each candle update replaces the stored candle with the same opening time because the reported volume is cumulative. The program prints and saves a row when a candle closes. With `--includeopen`, it also emits changes to the open candle, which can produce several rows for the same candle time.

After a WebSocket reconnection, and every 60 seconds, the program reloads candles over REST. If you omit `--seconds`, it runs until you press Ctrl+C.

## Serve Hyperliquid indicators over HTTP {#serve}

```sh
node hyperliquid-technical-indicators-api.mts serve --coins BTC,ETH --interval 15m --rows 50 --port 8789
curl http://127.0.0.1:8789/indicators
curl "http://127.0.0.1:8789/indicators?coin=BTC"
```

The server listens on `127.0.0.1` and returns JSON for the subscribed markets. Each report includes the network, market type and any error from the latest REST refresh. `/health` reports whether the process is running.

## Export Hyperliquid indicators to CSV or JSON Lines {#export}

Use `--out` with a `.csv` or `.jsonl` file. The CSV and JSON Lines files contain all indicators, while the terminal table shows a selection. JSON Lines also includes the network. Choose a new output path each time; the program refuses to overwrite an existing file.

## Frequently asked questions {#faq}

### How do I get Hyperliquid RSI in TypeScript?

Download candles with `getCandles()` from `@siebly/hyperliquid-api` and calculate RSI from their closing prices. The program in this guide calculates 14-period RSI together with other indicators.

### Can I calculate Hyperliquid indicators without an API wallet?

Yes. Candle data is public on both Mainnet and Testnet.

### Why do my indicator values differ slightly from a charting application?

Recursive indicators such as EMA, RSI and ATR depend on the starting data. Charts may use a different number of candles, include the open candle or use different smoothing. Increase `--lookback` to reduce the effect of the initial values.

## Complete Hyperliquid technical indicators program {#complete-program}

<<< @/../examples/hyperliquid-technical-indicators-api.ts

## Related Hyperliquid market data guides {#related}

- [Hyperliquid chart API](/guides/hyperliquid-chart-api)
- [Calculate ADX, +DI and -DI](/guides/crypto-adx-api)
- [Detect market structure and liquidity sweeps](/guides/crypto-market-structure-api)
- [Hyperliquid historical data API](/guides/hyperliquid-historical-data-api)
- [Hyperliquid backtesting API](/guides/hyperliquid-backtesting-api)
- [Hyperliquid HIP-3 API](/guides/hyperliquid-hip3-api)
- [Technical indicators for ten crypto exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-technical-indicators-api.html)
- [Hyperliquid SDK on Siebly.com](https://siebly.com/)

## Hyperliquid Volatility API guide {#hyperliquid-volatility-api}

To measure historical volatility and find price spikes, see the [Hyperliquid Volatility API guide](/guides/hyperliquid-volatility-api).
