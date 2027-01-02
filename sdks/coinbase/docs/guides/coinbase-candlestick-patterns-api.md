---
title: "Coinbase Candlestick Patterns API: Support and Resistance in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Detect Coinbase candlestick patterns, support and resistance levels, breakouts and daily pivot points in TypeScript with coinbase-api."
faq:
  - q: "Does the Coinbase API return candlestick patterns?"
    a: "Coinbase returns OHLCV candles. This program downloads public candles with coinbase-api and detects ten candlestick patterns locally using fixed rules."
  - q: "Does the Coinbase support and resistance program need an API key?"
    a: "No. It reads public market data and does not read accounts or place orders."
  - q: "When is a Coinbase support or resistance level confirmed?"
    a: "A swing high or low is confirmed after the number of following candles set by --swing has closed. The default is three candles."
---

# Coinbase Candlestick Patterns API: Support and Resistance in TypeScript

Use [coinbase-api](https://www.npmjs.com/package/coinbase-api), the Coinbase TypeScript SDK from [Siebly](https://siebly.com/), to detect candlestick patterns and find support and resistance levels. The program works with closed candles from up to ten markets and can record new detections or serve analysis from a local HTTP endpoint.

## Install and scan Coinbase candlestick patterns {#install}

Use Node.js 24 or later.

```sh
npm install coinbase-api
```

Save the [complete program](#complete-program) as `coinbase-candlestick-patterns-api.mts`.

```sh
node coinbase-candlestick-patterns-api.mts scan --symbol BTC-USD,ETH-USD --interval 1h
node coinbase-candlestick-patterns-api.mts scan --market exchange --symbol BTC-USD --interval 15m --recent 24
node coinbase-candlestick-patterns-api.mts scan --symbol BTC-USD --pattern bullish-engulfing --recent 100 --format json
```

With no options, the program scans `BTC-USD` and `ETH-USD` through Coinbase Advanced Trade. Coinbase Exchange supports `1m`, `5m`, `15m`, `1h` and `1d` candles and can omit intervals without trades. Use Advanced Trade for 30-minute and four-hour candles.

| `--market` | Example symbol | SDK method |
| --- | --- | --- |
| `advanced` | `BTC-USD` | `CBAdvancedTradeClient.getPublicProductCandles()` |
| `exchange` | `BTC-USD` | `CBExchangeClient.getProductCandles()` |

By default, the program downloads 200 closed candles and scans the latest ten. Set `--lookback` from 30 to 1,000 and `--recent` to change how many recent candles are examined. Supported intervals are `1m`, `5m`, `15m`, `30m`, `1h`, `4h` and `1d`. At least 30 closed candles are required.

## Coinbase candlestick pattern definitions {#patterns}

| Pattern | Detection rule |
| --- | --- |
| `doji` | The body between open and close is no more than 10% of the candle's range |
| `hammer` | After a decline, a small body has a lower wick at least twice the body and a short upper wick |
| `shooting-star` | After a rise, a small body has an upper wick at least twice the body and a short lower wick |
| `bullish-engulfing` | A rising candle's body covers the previous falling candle's body and is larger |
| `bearish-engulfing` | A falling candle's body covers the previous rising candle's body and is larger |
| `morning-star` | A long falling candle, followed by a small candle, followed by a rising candle that closes above the midpoint of the first body |
| `evening-star` | A long rising candle, followed by a small candle, followed by a falling candle that closes below the midpoint of the first body |
| `three-white-soldiers` | Three consecutive rising candles, each closing higher and opening within the previous body |
| `three-black-crows` | Three consecutive falling candles, each closing lower and opening within the previous body |
| `inside-bar` | The candle's high is below the previous high and its low is above the previous low |

For hammers and shooting stars, the preceding trend compares the closes five candles and one candle before the current candle. A single candle can match more than one pattern. Multi-candle patterns are not detected across missing candles.

Each detection includes `volumeRatio`, the candle's volume divided by the average volume of up to 20 preceding candles. These are descriptive calculations, not trading instructions.

## Find Coinbase support and resistance levels {#levels}

```sh
node coinbase-candlestick-patterns-api.mts levels --symbol BTC-USD,ETH-USD --interval 4h --swing 3 --tolerance 0.5
```

A swing high is a candle whose high is at least as high as those of the surrounding candles, with the same rule reversed for swing lows. `--swing` sets the number of candles on each side. The program groups nearby swing points when the whole group is within `--tolerance` percent of its lowest price. Levels at or below the latest close are support; levels above it are resistance. The output shows up to five nearest levels on each side, the number of swing points in each group and the time of the latest touch.

The levels output also calculates classic pivot points from the previous complete UTC day:

| Value | Calculation |
| --- | --- |
| Pivot | (High + low + close) / 3 |
| First resistance | 2 × pivot − low |
| Second resistance | Pivot + high − low |
| First support | 2 × pivot − high |
| Second support | Pivot − high + low |

## Detect Coinbase breakouts and monitor new patterns {#watch}

```sh
node coinbase-candlestick-patterns-api.mts scan --symbol BTC-USD --pattern breakout
node coinbase-candlestick-patterns-api.mts watch --symbol BTC-USD,ETH-USD --interval 15m --samples 20 --every 60 --out exports/coinbase-patterns.jsonl
```

A `breakout` occurs when a candle closes above a previously confirmed level that the preceding candle closed at or below. A `breakdown` is the reverse. The program uses only swings that were confirmed before the candle being checked. If one candle crosses several levels, it records each crossed level.

The first `watch` sample reports the latest matching patterns. Later samples report only patterns from newly closed candles and skip requests until another interval has ended. Save detections to a new `.csv` or `.jsonl` file with `--out`. The file is readable only by its owner, and the program refuses to overwrite an existing file.

## Serve Coinbase patterns and levels over HTTP {#serve}

```sh
node coinbase-candlestick-patterns-api.mts serve --symbol BTC-USD,ETH-USD --port 8792
curl "http://127.0.0.1:8792/patterns?market=BTC-USD"
```

The server listens on `127.0.0.1` and accepts only the markets configured when it started. Concurrent requests share the same calculation, and successful results are cached for ten seconds.

## Coinbase Candlestick Patterns API questions {#faq}

### Does the Coinbase API return candlestick patterns?

Coinbase returns OHLCV candles. This program downloads public candles with `coinbase-api` and detects ten candlestick patterns locally using fixed rules.

### Does the Coinbase support and resistance program need an API key?

No. It reads public market data and does not read accounts or place orders.

### When is a Coinbase support or resistance level confirmed?

A swing high or low is confirmed after the number of following candles set by `--swing` has closed. The default is three candles.

## Coinbase Candlestick Patterns API program {#complete-program}

<<< @/../examples/coinbase-candlestick-patterns-api.ts

## More Coinbase API guides {#related}

- [Coinbase technical indicators API](/guides/coinbase-technical-indicators-api)
- [Coinbase order book API](/guides/coinbase-order-book-api)
- [Coinbase market data](/guides/market-data)
- [Hyperliquid candlestick patterns API](https://docs.siebly.com/hyperliquid/guides/hyperliquid-candlestick-patterns-api.html)
- [Siebly crypto exchange SDKs](https://siebly.com/)

## Cross-exchange crypto candlestick patterns API {#crypto-candlestick-patterns-api}

To scan candlestick patterns, support and resistance across Hyperliquid and nine other exchanges with one program, see the [crypto candlestick patterns API guide](https://docs.siebly.com/hyperliquid/guides/crypto-candlestick-patterns-api.html).
