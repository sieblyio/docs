---
title: "Crypto Head and Shoulders Pattern API in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Detect crypto head and shoulders and inverse head and shoulders patterns in TypeScript, calculate necklines and measured moves, and track breakouts on 10 exchanges."
faq:
  - q: "What is a head and shoulders pattern in crypto?"
    a: "A head and shoulders pattern has three swing highs. The middle high, called the head, is above the two shoulders on either side. The neckline joins the two swing lows between those highs."
  - q: "What is an inverse head and shoulders pattern?"
    a: "An inverse head and shoulders pattern has three swing lows. The middle low is below the two shoulders, and the neckline joins the swing highs between them. A candle closing above the neckline marks a breakout."
  - q: "How do you calculate the measured move of a head and shoulders pattern?"
    a: "Measure the vertical distance between the head and the neckline directly below or above it. For a head and shoulders top, subtract that distance from the neckline at the breakout. For an inverse pattern, add it to the neckline at the breakout."
  - q: "Can I detect crypto head and shoulders patterns without an API key?"
    a: "Yes. This program uses public candle data and does not require exchange API keys or a wallet."
---

# Crypto Head and Shoulders Pattern API in TypeScript {#crypto-head-and-shoulders-api}

A head and shoulders pattern has three peaks: a left shoulder, a higher head and a right shoulder. An inverse head and shoulders pattern mirrors that shape with three troughs. This Node.js program downloads closed candles with the [Siebly SDKs](https://siebly.io/) and detects both patterns on 10 crypto exchanges.

## Install and run the crypto head and shoulders program {#install}

Use Node.js 22.18 or newer, or Node.js 24 or newer.

```sh
mkdir crypto-head-and-shoulders-api
cd crypto-head-and-shoulders-api
npm init -y
npm pkg set type=module
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `crypto-head-and-shoulders-api.mts`, then run:

```sh
node crypto-head-and-shoulders-api.mts --asset BTC
```

The default request downloads the latest 180 closed daily candles for the Hyperliquid BTC perpetual. Public candle data requires no API key or wallet.

## Detect head and shoulders and inverse patterns {#calculation}

The program finds swing highs and swing lows by comparing each candle with the two candles before it and the two after it. A swing point is therefore known only after two further candles have closed. It arranges the swing points into alternating highs and lows.

For a head and shoulders top, the five points are the left shoulder, a trough, the head, a second trough and the right shoulder. The head must be higher than both shoulders. For an inverse pattern, the head must be lower than both shoulders, and the swings are mirrored.

The neckline passes through the two middle swing points on either side of the head and can slope upwards or downwards. The program requires:

- The difference between the two shoulder prices to be no more than 3% of their average. Change this with `--shoulderTolerance`.
- The vertical distance from the head to the neckline to be at least 1% of the head price, and the difference between the two neckline points to be no more than half that distance.
- Both shoulders to lie on the same side of the neckline as the head, with no candle closing through the neckline before the right shoulder.

`rightToLeftShoulderVolume` divides the volume of the right shoulder and its two neighbouring candles by the corresponding volume around the left shoulder. It is `null` if the left shoulder volume is zero.

## Track neckline breakouts and calculate measured moves {#events}

| Status | Meaning |
| --- | --- |
| `awaiting-breakout` | No candle has closed through the neckline |
| `neckline-broken` | A candle closed below the neckline of a head and shoulders top, or above the neckline of an inverse pattern |
| `neckline-retested` | After the breakout, a later candle touched or crossed the neckline intrabar but did not close back across it |
| `measured-move-reached` | Price reached the measured-move level |
| `invalidated` | Price closed beyond the right shoulder before a breakout, closed back across the neckline after a breakout, or candles were missing |
| `expired` | The pattern remained unfinished for too many candles |

The measured move is the vertical distance between the head and the neckline at the head. At a breakout, the program subtracts this distance from the neckline for a head and shoulders top and adds it for an inverse pattern. Before the breakout, `measuredMove` is a provisional projection from the neckline at the right shoulder. It can be `null` if a projection is at or below zero. These levels describe the pattern's geometry; they do not predict future prices.

A pattern expires if no breakout occurs within a number of candles equal to the distance between its shoulders, or 10 candles if that is longer. After a breakout, tracking ends after three times that duration. Missing candles invalidate unfinished patterns and reset swing detection.

The `head-and-shoulders-detected` event is reported when the right shoulder is confirmed. If a breakout or another change happened during the two candles needed to confirm that shoulder, the pattern stores the actual closing time, while the event is reported at the confirmation time. All event timestamps are candle closing times in UTC. The summary shows the most recent active pattern of each type. If the latest closed candle is missing, or an exchange request fails, the program does not return current active patterns for that exchange.

## Compare crypto head and shoulders patterns across 10 exchanges {#exchanges}

```sh
node crypto-head-and-shoulders-api.mts --asset BTC --exchanges all
node crypto-head-and-shoulders-api.mts --asset ETH --exchanges hyperliquid,binance,okx,kraken --interval 4h
node crypto-head-and-shoulders-api.mts --asset SOL --exchanges hyperliquid --interval 1h --shoulderTolerance 5
node crypto-head-and-shoulders-api.mts --asset BTC --end 2026-12-01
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

Hyperliquid and HTX use perpetual contracts; the other exchanges use Spot markets. HTX daily candles are built from 4-hour candles aligned to UTC. JSON output includes `sharedNecklineGroups`, which groups the latest active patterns of the same direction when their current necklines are within 1% of each other on at least two exchanges. Each group takes at most one pattern from each exchange. Every exchange receives the same `--asset` value.

Check `missing` and `error` for incomplete data. Kraken retains only its most recent candles, which can limit how much history is available for long periods or an earlier end date.

## Export head and shoulders charts and CSV {#export}

```sh
node crypto-head-and-shoulders-api.mts --asset BTC --exchanges all --out head-and-shoulders.html
node crypto-head-and-shoulders-api.mts --asset BTC --out head-and-shoulders.svg
node crypto-head-and-shoulders-api.mts --asset ETH --exchanges all --out head-and-shoulders.csv
node crypto-head-and-shoulders-api.mts --asset ETH --format json --out head-and-shoulders.json
```

The output file extension selects the format. Charts mark the left shoulder (LS), head (H) and right shoulder (RS), draw the neckline and show the measured-move level. They include up to four patterns, with active patterns first. CSV contains one row per pattern and exchange, including completed, invalidated and expired patterns.

## Monitor head and shoulders and neckline breakouts {#watch}

```sh
node crypto-head-and-shoulders-api.mts watch --asset BTC --exchanges hyperliquid,binance --interval 4h --poll 300
```

The first check prints historical events as JSON lines. Later checks print newly confirmed events.

## Serve a local head and shoulders API {#server}

```sh
node crypto-head-and-shoulders-api.mts serve --port 3000
```

Open `http://127.0.0.1:3000` for the chart, or request data:

```sh
curl 'http://127.0.0.1:3000/api/head-and-shoulders?asset=ETH&interval=4h'
curl 'http://127.0.0.1:3000/api/head-and-shoulders?exchanges=hyperliquid,binance&shoulderTolerance=5&format=csv'
curl -o head-and-shoulders.svg 'http://127.0.0.1:3000/api/head-and-shoulders?format=svg'
```

Query parameters override the options used to start the server. The server listens on localhost and caches responses for 30 seconds.

## Head and shoulders API options {#options}

| Option | Default | Values |
| --- | --- | --- |
| `--asset` | `BTC` | Base asset, such as `ETH` or `SOL` |
| `--exchanges` | `hyperliquid` | Comma-separated exchange names, or `all` |
| `--interval` | `1d` | `1m`, `5m`, `15m`, `1h`, `4h`, `1d` |
| `--count` | `180` | Number of closed candles to download, from 10 to 1,000 |
| `--shoulderTolerance` | `3` | Maximum difference between shoulder prices as a percentage of their average, from 0 to 20 |
| `--end` | Current interval | Exclusive UTC end time |
| `--format` | `table` | `table`, `json`, `csv`, `svg` or `html` |
| `--out` | Terminal | File path with a `.json`, `.csv`, `.svg` or `.html` extension |
| `--chart` | First exchange | Exchange to draw in a single SVG chart |
| `--poll` | `60` | Seconds between checks in watch mode |
| `--port` | `3000` | Local server port |

## Use the Hyperliquid and Binance APIs in TypeScript {#sdk}

The default command reads Hyperliquid perpetual candles through `@siebly/hyperliquid-api`. To add account data or orders, see the [Hyperliquid API guide for TypeScript](/guides/hyperliquid-api-nodejs). If your application does not use TypeScript, the [Hyperliquid JavaScript SDK guide](/guides/hyperliquid-javascript-sdk) builds a live market dashboard without a build step. The [Hyperliquid REST API guide](/guides/hyperliquid-rest-api) covers request and response handling in Node.js.

Use `--exchanges binance` to read Binance Spot candles; the [Binance API guide](https://docs.siebly.com/binance/guides/binance-api-nodejs.html) also covers Binance Futures. To expose data from several exchanges through one service, see the [crypto exchange API guide](/guides/crypto-exchange-api).

You can request the same head and shoulders analysis through MCP with `get_head_and_shoulders` in [Hyperliquid API MCP](https://github.com/harbourlark/hyperliquid-api-mcp) or [Crypto Exchange MCP Server](https://github.com/harbourlark/crypto-exchange-mcp-server).

## Frequently asked questions {#faq}

### What is a head and shoulders pattern in crypto?

A head and shoulders pattern has three swing highs. The middle high, called the head, is above the two shoulders on either side. The neckline joins the two swing lows between those highs.

### What is an inverse head and shoulders pattern?

An inverse head and shoulders pattern has three swing lows. The middle low is below the two shoulders, and the neckline joins the swing highs between them. A candle closing above the neckline marks a breakout.

### How do you calculate the measured move of a head and shoulders pattern?

Measure the vertical distance between the head and the neckline directly below or above it. For a head and shoulders top, subtract that distance from the neckline at the breakout. For an inverse pattern, add it to the neckline at the breakout.

### Can I detect crypto head and shoulders patterns without an API key?

Yes. This program uses public candle data and does not require exchange API keys or a wallet.

## Complete crypto head and shoulders API program {#complete-program}

<<< @/../examples/crypto-head-and-shoulders-api.ts

## Related crypto chart guides {#next-steps}

- [Find crypto support and resistance](/guides/crypto-support-resistance-api)
- [Detect crypto candlestick patterns](/guides/crypto-candlestick-patterns-api)
- [Calculate crypto Fibonacci retracement levels](/guides/crypto-fibonacci-retracement-api)
- [Calculate crypto technical indicators](/guides/crypto-technical-indicators-api)
- [Hyperliquid API and SDK](https://siebly.com/)
- [Draw crypto trend lines and detect breakouts](/guides/crypto-trend-lines-api)
- [Detect crypto triangles, wedges, flags and double tops](/guides/crypto-chart-patterns-api)
