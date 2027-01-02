---
title: "Crypto Support and Resistance API in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Find crypto support and resistance zones, breakouts, retests and classic pivot points in TypeScript from candles on 10 exchanges."
faq:
  - q: "How do you find support and resistance for crypto?"
    a: "One method is to mark swing highs and swing lows on a price chart and group nearby swings into zones. Zones below the latest closing price are support, and zones above it are resistance."
  - q: "What is the difference between support and resistance and pivot points?"
    a: "Swing-based support and resistance zones are built from turning points across a range of candles. Classic pivot points use the high, low and close of a single completed period, such as the previous day, to calculate levels for the next period."
  - q: "Can I get crypto support and resistance levels without an API key?"
    a: "Yes. This program uses public candle data and does not require exchange API keys or a wallet."
---
# Crypto Support and Resistance API in TypeScript {#crypto-support-resistance-api}

This Node.js program finds support and resistance zones from the swing highs and swing lows of closed crypto candles. It downloads the candles with the [Siebly SDKs](https://siebly.io/), records when closing prices cross a zone, and calculates classic pivot points for the next interval.

## Install and run the crypto support and resistance program {#install}

Use Node.js 22.18 or newer, or Node.js 24 or newer.

```sh
mkdir crypto-support-resistance-api
cd crypto-support-resistance-api
npm init -y
npm pkg set type=module
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `crypto-support-resistance-api.mts`, then run:

```sh
node crypto-support-resistance-api.mts --asset BTC
```

The default request downloads the latest 180 closed daily candles for the Hyperliquid BTC perpetual. Public candle data requires no API key or wallet.

## How support and resistance zones are detected {#calculation}

A swing high is a candle whose high is above the highs of the three candles before it and at least as high as the highs of the three candles after it. A swing low uses the corresponding comparison with candle lows. Change `--pivot` to use a different number of candles on each side. The program confirms each swing only when the candles after it have closed, and stores both the swing time and its confirmation time.

Swings that are close together form a zone. By default, the difference between the lowest and highest swing in a zone can be up to 1% of the lowest swing. Set `--tolerance 0` to group only identical prices. JSON output gives each zone's lower and upper boundaries, average price and number of candle touches.

The latest closing price determines the current classification:

| Classification | Meaning |
| --- | --- |
| `support` | The whole zone is below the latest close |
| `resistance` | The whole zone is above the latest close |
| `inside` | The latest close is within the zone boundaries |

No swing is confirmed across a missing candle. If the latest closed candle is missing, or an exchange request fails, the program does not return current nearest levels or pivot points for that exchange. HTX daily candles are built from 4-hour candles aligned to UTC.

## Detect breakouts, breakdowns and retests {#events}

| Event | Meaning |
| --- | --- |
| `breakout` | A candle closes above a zone that the price was previously below or within |
| `breakdown` | A candle closes below a zone that the price was previously above or within |
| `support-retest` | After a breakout, a candle reaches the zone again and closes above it |
| `resistance-retest` | After a breakdown, a candle reaches the zone again and closes below it |

Events use only the swings confirmed before that candle. A wick through a zone does not produce a breakout or breakdown unless the candle closes beyond it. The program records at most one retest after each break. Event timestamps are the closing times of the candles, in UTC.

## Calculate classic crypto pivot points {#pivot-points}

The `classicPivots` object in JSON output uses the latest closed candle to calculate levels for the following interval. With daily candles, these are the previous day's high (H), low (L) and close (C).

| Level | Formula |
| --- | --- |
| Pivot (P) | (H + L + C) / 3 |
| R1 | 2 × P − L |
| S1 | 2 × P − H |
| R2 | P + (H − L) |
| S2 | P − (H − L) |
| R3 | H + 2 × (P − L) |
| S3 | L − 2 × (H − P) |

## Compare crypto support and resistance across 10 exchanges {#exchanges}

```sh
node crypto-support-resistance-api.mts --asset BTC --exchanges all
node crypto-support-resistance-api.mts --asset ETH --exchanges hyperliquid,binance,coinbase,kraken --interval 4h
node crypto-support-resistance-api.mts --asset SOL --exchanges hyperliquid --interval 1h --pivot 5 --tolerance 0.5
node crypto-support-resistance-api.mts --asset BTC --end 2026-12-01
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

Hyperliquid and HTX use perpetual contracts; the other exchanges use Spot markets. JSON output includes `sharedZones`, which groups zone centre prices found on at least two exchanges, ordered by the number of exchanges. Each shared zone takes at most one price from each exchange. Its price difference from the lowest centre in the group cannot exceed `--tolerance`. Every exchange receives the same `--asset` value.

Check `missing` and `error` for incomplete data. Kraken retains only its most recent candles, which can limit how much history is available for long periods or an earlier end date.

## Export support and resistance charts and CSV {#export}

```sh
node crypto-support-resistance-api.mts --asset BTC --exchanges all --out levels.html
node crypto-support-resistance-api.mts --asset BTC --out levels.svg
node crypto-support-resistance-api.mts --asset ETH --exchanges all --out levels.csv
node crypto-support-resistance-api.mts --asset ETH --format json --out levels.json
```

The output file extension selects the format. Charts show candles and the eight zones closest to the latest close, with the number of touches in brackets. CSV contains one row per zone and exchange.

## Monitor new breakouts and retests {#watch}

```sh
node crypto-support-resistance-api.mts watch --asset BTC --exchanges hyperliquid,binance --interval 4h --poll 300
```

Watch mode prints one JSON object per line. Existing events are printed as `historical`, and subsequent events as `confirmed`. Press Ctrl+C to stop.

## Serve a local support and resistance API {#server}

```sh
node crypto-support-resistance-api.mts serve --port 3000
```

Open `http://127.0.0.1:3000` for the chart, or request data:

```sh
curl 'http://127.0.0.1:3000/api/levels?asset=ETH&interval=4h'
curl 'http://127.0.0.1:3000/api/levels?exchanges=hyperliquid,binance&pivot=5&tolerance=0.5&format=csv'
curl -o levels.svg 'http://127.0.0.1:3000/api/levels?format=svg'
```

Query parameters override the options used to start the server. The server listens on localhost and caches responses for 30 seconds.

## Support and resistance API options {#options}

| Option | Default | Values |
| --- | --- | --- |
| `--asset` | `BTC` | Base asset, such as `ETH` or `SOL` |
| `--exchanges` | `hyperliquid` | Comma-separated exchange names, or `all` |
| `--interval` | `1d` | `1m`, `5m`, `15m`, `1h`, `4h`, `1d` |
| `--count` | `180` | Number of closed candles to download, from 10 to 1,000 |
| `--pivot` | `3` | Candles on each side of a swing high or low, from 1 to 20 |
| `--tolerance` | `1` | Maximum width of a zone as a percentage, from 0 to 10 |
| `--end` | Current interval | Exclusive UTC end time |
| `--format` | `table` | `table`, `json`, `csv`, `svg` or `html` |
| `--out` | Terminal | File path with a `.json`, `.csv`, `.svg` or `.html` extension |
| `--chart` | First exchange | Exchange to draw in a single SVG chart |
| `--poll` | `60` | Seconds between checks in watch mode |
| `--port` | `3000` | Local server port |

## Frequently asked questions {#faq}

### How do you find support and resistance for crypto?

One method is to mark swing highs and swing lows on a price chart and group nearby swings into zones. Zones below the latest closing price are support, and zones above it are resistance.

### What is the difference between support and resistance and pivot points?

Swing-based support and resistance zones are built from turning points across a range of candles. Classic pivot points use the high, low and close of a single completed period, such as the previous day, to calculate levels for the next period.

### Can I get crypto support and resistance levels without an API key?

Yes. This program uses public candle data and does not require exchange API keys or a wallet.

## Complete crypto support and resistance API program {#complete-program}

<<< @/../examples/crypto-support-resistance-api.ts

## Related crypto chart guides {#next-steps}

- [Calculate crypto Fibonacci retracement levels](/guides/crypto-fibonacci-retracement-api)
- [Calculate crypto technical indicators](/guides/crypto-technical-indicators-api)
- [Detect crypto candlestick patterns](/guides/crypto-candlestick-patterns-api)
- [Hyperliquid API and SDK](https://siebly.com/)
- [Detect crypto head and shoulders and inverse patterns](/guides/crypto-head-and-shoulders-api)
- [Hyperliquid API: market data, accounts and trading in TypeScript](/guides/hyperliquid-api-nodejs)
- [Hyperliquid JavaScript SDK: build a live market dashboard](/guides/hyperliquid-javascript-sdk)
- [Binance API: Spot and Futures market data, accounts and trading](https://docs.siebly.com/binance/guides/binance-api-nodejs.html)
- [Create a crypto exchange API service for 10 exchanges](/guides/crypto-exchange-api)
- [Draw crypto trend lines and detect breakouts](/guides/crypto-trend-lines-api)
