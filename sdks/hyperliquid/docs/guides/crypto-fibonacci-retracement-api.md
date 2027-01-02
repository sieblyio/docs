---
title: "Crypto Fibonacci Retracement API in TypeScript for 10 Exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Calculate crypto Fibonacci retracement and extension levels in TypeScript. Find swing highs and lows on Hyperliquid, Binance and eight other exchanges, then export charts, CSV or JSON."
faq:
  - q: "How do you calculate Fibonacci retracement levels?"
    a: "Choose the start and end of a price swing. Subtract a fraction of the difference from the ending price. For a move from 40,000 to 50,000, the 50% level is 45,000 and the 61.8% level is 43,820."
  - q: "Is there a crypto Fibonacci retracement API?"
    a: "The local server in this guide returns Fibonacci retracement and extension levels as JSON, CSV, SVG or HTML. It calculates them from public candles downloaded with the Siebly SDKs."
  - q: "What is the difference between Fibonacci retracement and extension?"
    a: "Retracement levels lie between the start and end of a swing and measure a pullback. Extension levels project beyond the end of the swing in the same direction."
  - q: "Do Fibonacci levels differ between crypto exchanges?"
    a: "Yes. Prices and candle wicks differ between exchanges, and each exchange can produce a different set of swing points. Using the same dates for manual anchors makes the calculations easier to compare."
  - q: "Why did the automatic Fibonacci levels change?"
    a: "The program recalculates swings whenever it downloads data. A newly confirmed pivot, a candle that extends the current swing, or an old anchor leaving the downloaded period can change the levels. Use manual anchors and a fixed end time to reproduce a calculation."
  - q: "Do Fibonacci retracement levels predict crypto prices?"
    a: "No. They mark prices derived from a past price move. The price can cross several levels without reversing."
---
# Crypto Fibonacci retracement API in TypeScript {#crypto-fibonacci-retracement-api}

Fibonacci retracement divides a price move between a swing high and a swing low into levels such as 23.6%, 38.2%, 50%, 61.8% and 78.6%. This TypeScript program finds recent swings in crypto candlestick data, calculates retracement and extension prices, and draws the levels on a chart. It uses the [Siebly SDKs](https://siebly.io/) to read public data from Hyperliquid and nine other exchanges.

## Install and calculate Fibonacci retracement levels {#install}

Use Node.js 22.18 or newer, or Node.js 24 or newer, to run TypeScript files directly.

```sh
mkdir crypto-fibonacci-retracement-api
cd crypto-fibonacci-retracement-api
npm init -y
npm pkg set type=module
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `crypto-fibonacci-retracement-api.mts` and run:

```sh
node crypto-fibonacci-retracement-api.mts --asset BTC --interval 4h --count 200
```

The default is 200 closed four-hour candles from Hyperliquid BTC perpetuals. The terminal prints the selected swing, each Fibonacci price and the number of later candles whose high-to-low range included each retracement level. No API key or wallet is needed.

## Fibonacci retracement on 10 crypto exchanges {#exchanges}

```sh
node crypto-fibonacci-retracement-api.mts --asset BTC --exchanges all --interval 1d --count 180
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

Hyperliquid and HTX use perpetual futures, while the other exchanges use Spot markets. Coinbase and Kraken prices are in USD, Hyperliquid prices are in USDC, and the remaining markets use USDT. Each exchange's swing is calculated independently.

When several exchanges are selected, the program lists levels in the same swing direction that are within 0.1% of the lowest price in a group. Compare these levels only with the different quote currencies in mind. The JSON output lists all groups under `confluence`.

## Calculate upward and downward Fibonacci retracements {#calculation}

For an upward move from 40,000 to 50,000, and a downward move from 50,000 to 40,000, the 61.8% retracement is:

```text
upward:    50,000 - (50,000 - 40,000) * 0.618 = 43,820
downward:  40,000 + (50,000 - 40,000) * 0.618 = 46,180
```

In general, the program uses the starting price and ending price of the selected swing:

```text
retracement = end - (end - start) * ratio
extension   = start + (end - start) * ratio
```

Retracements use ratios 0, 0.236, 0.382, 0.5, 0.618, 0.786 and 1. Although 0.5 is not derived from the Fibonacci sequence, charting tools commonly include it. Extensions use 1.272, 1.414, 1.618, 2 and 2.618 and project the same move forward from its end. Downward extensions at or below zero are omitted because prices cannot be negative.

The report also includes the area between the 50% and 61.8% retracements, the nearest levels above and below the latest close, and the percentage of the swing that the latest close has retraced. A negative retraced percentage means the latest close went beyond the end of the swing. The `invalidated` field is true if a later candle closed beyond the starting price against the direction of the swing.

## Find swing highs and lows automatically {#swings}

By default, a pivot high must be higher than the three candles before it and at least as high as the three candles after it. A pivot low uses the corresponding lowest prices. Change this width with `--pivot`:

```sh
node crypto-fibonacci-retracement-api.mts --asset ETH --interval 1h --pivot 5 --direction up
```

The program selects the latest confirmed pivot that forms a move from an opposite pivot. If a later candle continues beyond the end of that move, the program moves the endpoint to the latest extreme. In that case, `confirmedAt` is `null` because the new endpoint has not yet been confirmed as a pivot.

A larger pivot width ignores smaller price movements but takes longer to confirm a new swing. Pivots are not detected across missing candles. If no suitable pivots exist, the program falls back to the highest and lowest prices in the downloaded range and marks the result as `range`.

## Set manual Fibonacci anchor points {#manual}

Use the opening times of two candles to calculate levels for a specific move:

```sh
node crypto-fibonacci-retracement-api.mts --asset BTC --exchanges hyperliquid \
  --interval 4h --count 100 --end 2026-12-01T00:00:00Z \
  --from 2026-11-20T00:00:00Z --to 2026-11-25T00:00:00Z --direction down
```

For an upward move, the program uses the low of the first candle and the high of the second. For a downward move, it uses the high of the first candle and the low of the second. With `--direction auto`, it compares the midpoints of the two candles. All times must be in UTC and aligned to the selected interval. The `--end` time is exclusive.

## Export Fibonacci charts, CSV and JSON {#export}

```sh
node crypto-fibonacci-retracement-api.mts --asset BTC --exchanges hyperliquid --out fibonacci.svg
node crypto-fibonacci-retracement-api.mts --asset BTC --exchanges all --out fibonacci.csv
node crypto-fibonacci-retracement-api.mts --asset SOL --exchanges binance,coinbase,kraken --out fibonacci.json
node crypto-fibonacci-retracement-api.mts --asset ETH --exchanges hyperliquid,okx --out fibonacci.html
```

The output extension selects the format. SVG charts show one exchange, the first successful result in the order requested. HTML charts include a chart and a table for every available exchange. Solid lines are retracements and dashed lines are extensions. CSV contains one row per level.

If a request fails, that exchange is excluded and the remaining results are returned with a warning. Missing candles are reported separately. A one-off command exits with status 2 for partial data and status 1 if no result could be calculated.

## Serve Fibonacci levels from a local API {#api}

```sh
node crypto-fibonacci-retracement-api.mts serve --asset BTC --exchanges hyperliquid,binance --port 3000
```

Open `http://127.0.0.1:3000` to view the charts. Query parameters override the defaults used when starting the server:

```sh
curl 'http://127.0.0.1:3000/api/fibonacci?asset=ETH&interval=1h&count=100'
curl 'http://127.0.0.1:3000/api/fibonacci?asset=BTC&format=csv'
curl -o fibonacci.svg 'http://127.0.0.1:3000/api/fibonacci?format=svg&chart=binance'
```

The server listens only on localhost and caches each report for 30 seconds.

## Fibonacci API options {#options}

| Option | Default | Values |
| --- | --- | --- |
| `--asset` | `BTC` | Base asset, such as `ETH` or `SOL` |
| `--exchanges` | `hyperliquid` | Comma-separated exchange names, or `all` |
| `--interval` | `4h` | `1m`, `5m`, `15m`, `1h`, `4h`, `1d` |
| `--count` | `200` | Number of closed candles, from 10 to 1,000 |
| `--pivot` | `3` | Candles on each side of a pivot, from 1 to 20 |
| `--direction` | `auto` | `auto`, `up` or `down` |
| `--from`, `--to` | Automatic | UTC opening times of manual anchor candles |
| `--end` | Current interval | Exclusive UTC end of the downloaded period |
| `--format` | `table` | `table`, `json`, `csv`, `svg` or `html` |
| `--out` | Terminal | File path with a `.json`, `.csv`, `.svg` or `.html` extension |
| `--port` | `3000` | Local server port |

## Frequently asked questions {#faq}

### How do you calculate Fibonacci retracement levels?

Choose the start and end of a price swing. Subtract a fraction of the difference from the ending price. For a move from 40,000 to 50,000, the 50% level is 45,000 and the 61.8% level is 43,820.

### Is there a crypto Fibonacci retracement API?

The local server in this guide returns Fibonacci retracement and extension levels as JSON, CSV, SVG or HTML. It calculates them from public candles downloaded with the Siebly SDKs.

### What is the difference between Fibonacci retracement and extension?

Retracement levels lie between the start and end of a swing and measure a pullback. Extension levels project beyond the end of the swing in the same direction.

### Do Fibonacci levels differ between crypto exchanges?

Yes. Prices and candle wicks differ between exchanges, and each exchange can produce a different set of swing points. Using the same dates for manual anchors makes the calculations easier to compare.

### Why did the automatic Fibonacci levels change?

The program recalculates swings whenever it downloads data. A newly confirmed pivot, a candle that extends the current swing, or an old anchor leaving the downloaded period can change the levels. Use manual anchors and a fixed end time to reproduce a calculation.

### Do Fibonacci retracement levels predict crypto prices?

No. They mark prices derived from a past price move. The price can cross several levels without reversing.

## Complete crypto Fibonacci retracement API program {#complete-program}

<<< @/../examples/crypto-fibonacci-retracement-api.ts

## Related crypto chart guides {#next-steps}

- [Calculate crypto technical indicators](/guides/crypto-technical-indicators-api)
- [Find candlestick patterns and support and resistance](/guides/crypto-candlestick-patterns-api)
- [Download historical crypto data](/guides/historical-crypto-data-api)
- [Explore Hyperliquid APIs](https://siebly.com/)
- [Detect crypto head and shoulders and inverse patterns](/guides/crypto-head-and-shoulders-api)
- [Hyperliquid API: market data, accounts and trading in TypeScript](/guides/hyperliquid-api-nodejs)
- [Hyperliquid JavaScript SDK: build a live market dashboard](/guides/hyperliquid-javascript-sdk)
- [Binance API: Spot and Futures market data, accounts and trading](https://docs.siebly.com/binance/guides/binance-api-nodejs.html)
- [Create a crypto exchange API service for 10 exchanges](/guides/crypto-exchange-api)
- [Draw crypto trend lines and detect breakouts](/guides/crypto-trend-lines-api)
