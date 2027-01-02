---
title: "Hyperliquid Candlestick Patterns API: Support and Resistance in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Detect Hyperliquid candlestick patterns, support and resistance levels, breakouts and daily pivot points in TypeScript with @siebly/hyperliquid-api."
faq:
  - q: "Does Hyperliquid return candlestick patterns from its API?"
    a: "Hyperliquid returns OHLCV candles. The program in this guide downloads those candles with getCandles() and detects patterns locally using fixed rules."
  - q: "Can I detect Hyperliquid patterns without an API wallet?"
    a: "Yes. The program reads public candles from Mainnet or Testnet and does not sign or send orders."
  - q: "When is a Hyperliquid support or resistance level confirmed?"
    a: "A swing high or low is confirmed after the number of following candles set by --swing has closed. The default is three candles."
  - q: "Which Hyperliquid markets does this program support?"
    a: "It supports main perpetual markets such as BTC, Spot pairs such as HYPE/USDC and HIP-3 perpetuals such as xyz:AAPL, when those markets are listed on the selected network."
---

# Hyperliquid Candlestick Patterns API: Support and Resistance in TypeScript

Use [@siebly/hyperliquid-api](https://www.npmjs.com/package/@siebly/hyperliquid-api), the Hyperliquid TypeScript SDK from [Siebly](https://siebly.io/), to detect candlestick patterns and find support and resistance levels. The program works with closed candles from up to ten markets and can record new detections or serve analysis from a local HTTP endpoint.

## Install and scan Hyperliquid candlestick patterns {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/hyperliquid-api
```

Save the [complete program](#complete-program) as `hyperliquid-candlestick-patterns-api.mts`.

```sh
node hyperliquid-candlestick-patterns-api.mts scan --coins BTC,ETH,HYPE --interval 1h
node hyperliquid-candlestick-patterns-api.mts scan --coins HYPE/USDC,xyz:AAPL --interval 4h --recent 24
node hyperliquid-candlestick-patterns-api.mts scan --coins BTC --pattern bullish-engulfing --recent 100 --format json
```

The SDK's `resolveAsset()` converts each market name into the coin name used by `getCandles()`. Prefix HIP-3 markets with their DEX, as in `xyz:AAPL`. Add `--testnet` to read Testnet data.

By default, the program downloads 200 closed candles and scans the latest ten. Set `--lookback` from 30 to 2,000 and `--recent` to change how many recent candles are examined. Supported intervals are `1m`, `3m`, `5m`, `15m`, `30m`, `1h`, `2h`, `4h`, `8h`, `12h` and `1d`.

## Hyperliquid candlestick pattern definitions {#patterns}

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

## Find Hyperliquid support and resistance levels {#levels}

```sh
node hyperliquid-candlestick-patterns-api.mts levels --coins BTC,ETH --interval 4h --swing 3 --tolerance 0.5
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

## Detect Hyperliquid breakouts and monitor new patterns {#watch}

```sh
node hyperliquid-candlestick-patterns-api.mts scan --coins BTC --pattern breakout
node hyperliquid-candlestick-patterns-api.mts watch --coins BTC,ETH --interval 15m --samples 20 --every 60 --out exports/hyperliquid-patterns.jsonl
```

A `breakout` occurs when a candle closes above a previously confirmed level that the preceding candle closed at or below. A `breakdown` is the reverse. The program uses only swings that were confirmed before the candle being checked. If one candle crosses several levels, it records each crossed level.

The first `watch` sample reports the latest matching patterns. Later samples report only patterns from newly closed candles and skip requests until another interval has ended. Save detections to a new `.csv` or `.jsonl` file with `--out`. The file is readable only by its owner, and the program refuses to overwrite an existing file.

## Serve Hyperliquid patterns and levels over HTTP {#serve}

```sh
node hyperliquid-candlestick-patterns-api.mts serve --coins BTC,ETH,HYPE/USDC --port 8792
curl "http://127.0.0.1:8792/patterns?market=BTC"
curl "http://127.0.0.1:8792/patterns?market=HYPE%2FUSDC"
```

The server listens on `127.0.0.1` and accepts only the markets configured when it started. Concurrent requests share the same calculation, and successful results are cached for ten seconds.

## Hyperliquid Candlestick Patterns API questions {#faq}

### Does Hyperliquid return candlestick patterns from its API?

Hyperliquid returns OHLCV candles. The program in this guide downloads those candles with `getCandles()` and detects patterns locally using fixed rules.

### Can I detect Hyperliquid patterns without an API wallet?

Yes. The program reads public candles from Mainnet or Testnet and does not sign or send orders.

### When is a Hyperliquid support or resistance level confirmed?

A swing high or low is confirmed after the number of following candles set by `--swing` has closed. The default is three candles.

### Which Hyperliquid markets does this program support?

It supports main perpetual markets such as BTC, Spot pairs such as HYPE/USDC and HIP-3 perpetuals such as xyz:AAPL, when those markets are listed on the selected network.

## Hyperliquid Candlestick Patterns API program {#complete-program}

<<< @/../examples/hyperliquid-candlestick-patterns-api.ts

## More Hyperliquid API guides {#related}

- [Hyperliquid technical indicators API](/guides/hyperliquid-technical-indicators-api)
- [Hyperliquid chart API](/guides/hyperliquid-chart-api)
- [Hyperliquid historical data API](/guides/hyperliquid-historical-data-api)
- [Hyperliquid backtesting API](/guides/hyperliquid-backtesting-api)
- [Siebly crypto exchange SDKs](https://siebly.com/)

## Cross-exchange crypto candlestick patterns API {#crypto-candlestick-patterns-api}

To scan candlestick patterns, support and resistance across Hyperliquid and nine other exchanges with one program, see the [crypto candlestick patterns API guide](/guides/crypto-candlestick-patterns-api).
