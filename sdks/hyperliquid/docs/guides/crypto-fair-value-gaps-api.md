---
title: "Crypto Fair Value Gap API in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Detect bullish and bearish crypto fair value gaps in TypeScript, track partial and full fills, and find inverse fair value gaps on 10 exchanges."
faq:
  - q: "What is a fair value gap in crypto?"
    a: "A fair value gap is a price range between the first and third candles of a three-candle sequence. It occurs when the third candle trades entirely above or entirely below the range of the first candle."
  - q: "When is a crypto fair value gap filled?"
    a: "A bullish fair value gap is filled when a later candle trades down to or below its lower boundary. A bearish fair value gap is filled when a later candle trades up to or above its upper boundary. A candle close beyond that boundary makes the gap an inverse fair value gap."
  - q: "How is a fair value gap different from an order block?"
    a: "A fair value gap measures the space between the first and third candles in a sequence. An order block is the price range of the last opposing candle before a large price move."
  - q: "Can I detect crypto fair value gaps without an API key?"
    a: "Yes. This program uses public candle data and does not require exchange API keys or a wallet."
---
# Crypto Fair Value Gap API in TypeScript {#crypto-fair-value-gaps-api}

A fair value gap (FVG) forms when the price moves far enough that the first and third candles in a three-candle sequence do not overlap. This Node.js program downloads closed candles with the [Siebly SDKs](https://siebly.io/) and measures how far later prices moved back into each gap.

## Install and run the crypto fair value gap program {#install}

Use Node.js 22.18 or newer, or Node.js 24 or newer.

```sh
mkdir crypto-fair-value-gaps-api
cd crypto-fair-value-gaps-api
npm init -y
npm pkg set type=module
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `crypto-fair-value-gaps-api.mts`, then run:

```sh
node crypto-fair-value-gaps-api.mts --asset BTC
```

The default request downloads the latest 180 closed daily candles for the Hyperliquid BTC perpetual. Public candle data requires no API key or wallet.

## Detect bullish and bearish fair value gaps {#calculation}

- A bullish fair value gap runs from the first candle's high to the third candle's low. The third candle's low must be above the first candle's high. For example, if the first candle's high is 100 and the third candle's low is 103, the gap is 100 to 103.
- A bearish fair value gap runs from the third candle's high to the first candle's low. The third candle's high must be below the first candle's low. If the first candle's low is 100 and the third candle's high is 97, the gap is 97 to 100.

The middle candle is where the gap is drawn on the chart. Its opening time is recorded as `originTime`. The gap is confirmed when the third candle closes, recorded as `confirmedAt`. The program skips any sequence with a missing candle.

By default, the program ignores gaps smaller than 0.1% of the middle candle's closing price. Use `--minSize 0.5` to keep only larger gaps, or `--minSize 0` to include every gap.

## Track fair value gap fills and inversions {#events}

| Status | Meaning |
| --- | --- |
| `untouched` | No later candle has reached the gap |
| `partial` | A later candle reached the gap but did not reach its far boundary |
| `filled` | A later candle reached or crossed the far boundary, and no candle has closed beyond it |
| `inverse` | A candle closed below a bullish gap or above a bearish gap |
| `invalidated` | After inversion, a candle closed back above the upper boundary of the original bullish gap or below the lower boundary of the original bearish gap |

`filledPercent` measures the deepest penetration by a later candle's high or low. For a bullish gap from 100 to 103, a subsequent low of 102 fills one third of the gap. A single wick can fill a gap even if the candle closes outside it. `remainingLow` and `remainingHigh` give the unfilled portion, or `null` once the gap is filled.

The program also records `midpointAt`, when the price first reached the midpoint of the gap. A retest is counted when the price enters a gap that is not yet filled. Consecutive candles touching that gap count as one retest.

Watch mode prints detection, retest, midpoint, fill and inversion events. Event timestamps are candle closing times in UTC. The nearest bullish and bearish gaps are the unfilled gaps whose remaining portions are closest to the latest close. If the latest closed candle is missing, or an exchange request fails, the program does not return current nearest gaps for that exchange.

## Compare crypto fair value gaps across 10 exchanges {#exchanges}

```sh
node crypto-fair-value-gaps-api.mts --asset BTC --exchanges all
node crypto-fair-value-gaps-api.mts --asset ETH --exchanges hyperliquid,binance,okx,kraken --interval 4h
node crypto-fair-value-gaps-api.mts --asset SOL --exchanges hyperliquid --interval 1h --minSize 0.25
node crypto-fair-value-gaps-api.mts --asset BTC --end 2026-12-01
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

Hyperliquid and HTX use perpetual contracts; the other exchanges use Spot markets. HTX daily candles are built from 4-hour candles aligned to UTC. JSON output includes `sharedZones`, the price intersections of the unfilled portions of fair value gaps with the same direction on at least two exchanges. Each group takes at most one gap from each exchange. Every exchange receives the same `--asset` value.

Check `missing` and `error` for incomplete data. Kraken retains only its most recent candles, which can limit how much history is available for long periods or an earlier end date.

## Export fair value gap charts and CSV {#export}

```sh
node crypto-fair-value-gaps-api.mts --asset BTC --exchanges all --out fair-value-gaps.html
node crypto-fair-value-gaps-api.mts --asset BTC --out fair-value-gaps.svg
node crypto-fair-value-gaps-api.mts --asset ETH --exchanges all --out fair-value-gaps.csv
node crypto-fair-value-gaps-api.mts --asset ETH --format json --out fair-value-gaps.json
```

The output file extension selects the format. Charts shade up to eight fair value gaps, starting each shaded area at the middle candle of the sequence. They give priority to unfilled gaps nearest the latest close, then inverse fair value gaps. The percentage beside each price range shows how much of that gap has filled. CSV contains one row per fair value gap and exchange, including filled and invalidated gaps.

## Monitor new fair value gaps and retests {#watch}

```sh
node crypto-fair-value-gaps-api.mts watch --asset BTC --exchanges hyperliquid,binance --interval 4h --poll 300
```

The first check prints historical events as JSON lines. Later checks print newly confirmed events.

## Serve a local fair value gaps API {#server}

```sh
node crypto-fair-value-gaps-api.mts serve --port 3000
```

Open `http://127.0.0.1:3000` for the chart, or request data:

```sh
curl 'http://127.0.0.1:3000/api/fair-value-gaps?asset=ETH&interval=4h'
curl 'http://127.0.0.1:3000/api/fair-value-gaps?exchanges=hyperliquid,binance&minSize=0.25&format=csv'
curl -o fair-value-gaps.svg 'http://127.0.0.1:3000/api/fair-value-gaps?format=svg'
```

Query parameters override the options used to start the server. The server listens on localhost and caches responses for 30 seconds.

## Fair value gaps API options {#options}

| Option | Default | Values |
| --- | --- | --- |
| `--asset` | `BTC` | Base asset, such as `ETH` or `SOL` |
| `--exchanges` | `hyperliquid` | Comma-separated exchange names, or `all` |
| `--interval` | `1d` | `1m`, `5m`, `15m`, `1h`, `4h`, `1d` |
| `--count` | `180` | Number of closed candles to download, from 10 to 1,000 |
| `--minSize` | `0.1` | Minimum gap size as a percentage of the middle candle's closing price, from 0 to 10 |
| `--end` | Current interval | Exclusive UTC end time |
| `--format` | `table` | `table`, `json`, `csv`, `svg` or `html` |
| `--out` | Terminal | File path with a `.json`, `.csv`, `.svg` or `.html` extension |
| `--chart` | First exchange | Exchange to draw in a single SVG chart |
| `--poll` | `60` | Seconds between checks in watch mode |
| `--port` | `3000` | Local server port |

## Frequently asked questions {#faq}

### What is a fair value gap in crypto?

A fair value gap is a price range between the first and third candles of a three-candle sequence. It occurs when the third candle trades entirely above or entirely below the range of the first candle.

### When is a crypto fair value gap filled?

A bullish fair value gap is filled when a later candle trades down to or below its lower boundary. A bearish fair value gap is filled when a later candle trades up to or above its upper boundary. A candle close beyond that boundary makes the gap an inverse fair value gap.

### How is a fair value gap different from an order block?

A fair value gap measures the space between the first and third candles in a sequence. An order block is the price range of the last opposing candle before a large price move.

### Can I detect crypto fair value gaps without an API key?

Yes. This program uses public candle data and does not require exchange API keys or a wallet.

## Complete crypto fair value gap API program {#complete-program}

<<< @/../examples/crypto-fair-value-gaps-api.ts

## Related crypto chart guides {#next-steps}

- [Detect crypto order blocks and breaker blocks](/guides/crypto-order-blocks-api)
- [Find crypto support and resistance](/guides/crypto-support-resistance-api)
- [Calculate crypto technical indicators](/guides/crypto-technical-indicators-api)
- [Detect crypto candlestick patterns](/guides/crypto-candlestick-patterns-api)
- [Hyperliquid API and SDK](https://siebly.com/)
- [Detect crypto head and shoulders and inverse patterns](/guides/crypto-head-and-shoulders-api)
- [Hyperliquid API: market data, accounts and trading in TypeScript](/guides/hyperliquid-api-nodejs)
- [Hyperliquid JavaScript SDK: build a live market dashboard](/guides/hyperliquid-javascript-sdk)
- [Binance API: Spot and Futures market data, accounts and trading](https://docs.siebly.com/binance/guides/binance-api-nodejs.html)
- [Create a crypto exchange API service for 10 exchanges](/guides/crypto-exchange-api)
