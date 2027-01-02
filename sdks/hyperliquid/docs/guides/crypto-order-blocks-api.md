---
title: "Crypto Order Blocks API in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Detect bullish and bearish crypto order blocks, retests and breaker blocks in TypeScript from candles on 10 exchanges."
faq:
  - q: "What is an order block in crypto trading?"
    a: "An order block is a price range from the last opposing candle before a large price move. A bullish order block comes from a downward candle before a large rise, and a bearish order block comes from an upward candle before a large fall."
  - q: "What is the difference between an order block and a breaker block?"
    a: "In this program, an order block becomes a breaker block when a later candle closes through its far boundary. A bullish order block becomes a breaker after a close below it, and a bearish order block becomes a breaker after a close above it."
  - q: "Can I detect crypto order blocks without an API key?"
    a: "Yes. This program uses public candle data and does not require exchange API keys or a wallet."
---
# Crypto Order Blocks API in TypeScript {#crypto-order-blocks-api}

An order block is the price range of the last candle moving in one direction before a large move in the opposite direction. This Node.js program downloads closed candles with the [Siebly SDKs](https://siebly.io/) and records where those price ranges formed, when the price returned to them and when a closing price invalidated them.

## Install and run the crypto order blocks program {#install}

Use Node.js 22.18 or newer, or Node.js 24 or newer.

```sh
mkdir crypto-order-blocks-api
cd crypto-order-blocks-api
npm init -y
npm pkg set type=module
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `crypto-order-blocks-api.mts`, then run:

```sh
node crypto-order-blocks-api.mts --asset BTC
```

The default request downloads the latest 180 closed daily candles for the Hyperliquid BTC perpetual. Public candle data requires no API key or wallet.

## How bullish and bearish order blocks are detected {#calculation}

The program first looks for a large candle. By default, the distance between that candle's open and close must be at least 1.5 times the average true range (ATR) calculated from earlier candles. Change this multiple with `--displacement`.

- A bullish order block is the low-to-high range of the most recent candle that closed below its open, found within the previous ten candles. The large upward candle must close above both that range and the highest high of the preceding candles.
- A bearish order block is the low-to-high range of the most recent candle that closed above its open, found within the previous ten candles. The large downward candle must close below both that range and the lowest low of the preceding candles.

`--structure` sets how many preceding candles define the high or low to break. The default is 3. Each originating candle creates at most one order block.

ATR starts as the average of the true ranges since the beginning of a continuous series of candles. From the fifteenth candle, the program uses Wilder's smoothing. Detection requires at least five earlier candles. A missing candle resets ATR, and the program does not detect a new order block across that gap.

Each block has an `originTime`, when its originating candle opened, and a `confirmedAt`, when the large candle closed. The `fairValueGap` field is true when the confirming candle or the candle immediately after it leaves a gap between its range and the range of the candle two intervals earlier. For a bullish gap, the later candle must trade entirely above the earlier candle. For a bearish gap, it must trade entirely below.

## Track order block retests and breaker blocks {#events}

| Status | Meaning |
| --- | --- |
| `active` | No later candle has closed beyond the far boundary of the order block |
| `breaker` | A candle closed below a bullish order block or above a bearish order block |
| `invalidated` | After becoming a breaker, a candle closed back above the upper boundary of the original bullish block or below the lower boundary of the original bearish block |

A retest occurs when a later candle reaches an active block. Consecutive candles that remain within or beyond the order block count as one retest, unless a close invalidates the block. A wick through the far boundary does not invalidate an order block if the candle closes back inside or on its original side.

Watch mode prints `order-block-detected`, `order-block-retest`, `order-block-invalidated` and `breaker-invalidated` events. Event timestamps are candle closing times in UTC. If the latest closed candle is missing, or an exchange request fails, the program does not return current nearest order blocks for that exchange.

## Compare crypto order blocks across 10 exchanges {#exchanges}

```sh
node crypto-order-blocks-api.mts --asset BTC --exchanges all
node crypto-order-blocks-api.mts --asset ETH --exchanges hyperliquid,binance,coinbase,kraken --interval 4h
node crypto-order-blocks-api.mts --asset SOL --exchanges hyperliquid --interval 1h --structure 5 --displacement 1.2
node crypto-order-blocks-api.mts --asset BTC --end 2026-12-01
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

Hyperliquid and HTX use perpetual contracts; the other exchanges use Spot markets. HTX daily candles are built from 4-hour candles aligned to UTC. JSON output includes `sharedZones`, the price intersections of active order blocks with the same direction on at least two exchanges. Each group takes at most one order block from each exchange. Every exchange receives the same `--asset` value.

Check `missing` and `error` for incomplete data. Kraken retains only its most recent candles, which can limit how much history is available for long periods or an earlier end date.

## Export order block charts and CSV {#export}

```sh
node crypto-order-blocks-api.mts --asset BTC --exchanges all --out order-blocks.html
node crypto-order-blocks-api.mts --asset BTC --out order-blocks.svg
node crypto-order-blocks-api.mts --asset ETH --exchanges all --out order-blocks.csv
node crypto-order-blocks-api.mts --asset ETH --format json --out order-blocks.json
```

The output file extension selects the format. Charts shade up to eight order blocks, starting each shaded area at the originating candle. They give priority to active blocks nearest the latest close, then breaker blocks. The number in brackets beside each price range is its retest count. CSV contains one row per order block and exchange, including invalidated blocks.

## Monitor new order blocks and retests {#watch}

```sh
node crypto-order-blocks-api.mts watch --asset BTC --exchanges hyperliquid,binance --interval 4h --poll 300
```

The first check prints historical events as JSON lines. Later checks print newly confirmed events.

## Serve a local order blocks API {#server}

```sh
node crypto-order-blocks-api.mts serve --port 3000
```

Open `http://127.0.0.1:3000` for the chart, or request data:

```sh
curl 'http://127.0.0.1:3000/api/order-blocks?asset=ETH&interval=4h'
curl 'http://127.0.0.1:3000/api/order-blocks?exchanges=hyperliquid,binance&structure=5&displacement=1.2&format=csv'
curl -o order-blocks.svg 'http://127.0.0.1:3000/api/order-blocks?format=svg'
```

Query parameters override the options used to start the server. The server listens on localhost and caches responses for 30 seconds.

## Order blocks API options {#options}

| Option | Default | Values |
| --- | --- | --- |
| `--asset` | `BTC` | Base asset, such as `ETH` or `SOL` |
| `--exchanges` | `hyperliquid` | Comma-separated exchange names, or `all` |
| `--interval` | `1d` | `1m`, `5m`, `15m`, `1h`, `4h`, `1d` |
| `--count` | `180` | Number of closed candles to download, from 10 to 1,000 |
| `--structure` | `3` | Number of preceding candles whose high or low must be broken, from 1 to 20 (`--count` must be at least this value plus six) |
| `--displacement` | `1.5` | Minimum candle body as a multiple of ATR, from 0.1 to 10 |
| `--end` | Current interval | Exclusive UTC end time |
| `--format` | `table` | `table`, `json`, `csv`, `svg` or `html` |
| `--out` | Terminal | File path with a `.json`, `.csv`, `.svg` or `.html` extension |
| `--chart` | First exchange | Exchange to draw in a single SVG chart |
| `--poll` | `60` | Seconds between checks in watch mode |
| `--port` | `3000` | Local server port |

## Frequently asked questions {#faq}

### What is an order block in crypto trading?

An order block is a price range from the last opposing candle before a large price move. A bullish order block comes from a downward candle before a large rise, and a bearish order block comes from an upward candle before a large fall.

### What is the difference between an order block and a breaker block?

In this program, an order block becomes a breaker block when a later candle closes through its far boundary. A bullish order block becomes a breaker after a close below it, and a bearish order block becomes a breaker after a close above it.

### Can I detect crypto order blocks without an API key?

Yes. This program uses public candle data and does not require exchange API keys or a wallet.

## Complete crypto order blocks API program {#complete-program}

<<< @/../examples/crypto-order-blocks-api.ts

## Related crypto chart guides {#next-steps}

- [Find crypto support and resistance](/guides/crypto-support-resistance-api)
- [Calculate crypto technical indicators](/guides/crypto-technical-indicators-api)
- [Detect crypto candlestick patterns](/guides/crypto-candlestick-patterns-api)
- [Hyperliquid API and SDK](https://siebly.com/)
- [Detect crypto head and shoulders and inverse patterns](/guides/crypto-head-and-shoulders-api)
- [Hyperliquid API: market data, accounts and trading in TypeScript](/guides/hyperliquid-api-nodejs)
- [Hyperliquid JavaScript SDK: build a live market dashboard](/guides/hyperliquid-javascript-sdk)
- [Binance API: Spot and Futures market data, accounts and trading](https://docs.siebly.com/binance/guides/binance-api-nodejs.html)
- [Create a crypto exchange API service for 10 exchanges](/guides/crypto-exchange-api)
