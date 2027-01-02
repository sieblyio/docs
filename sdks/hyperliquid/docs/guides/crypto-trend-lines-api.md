---
title: "Crypto Trend Lines API in TypeScript for 10 Exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Draw rising and falling crypto trend lines and channels in TypeScript, count touches, and detect breakouts and retests on 10 exchanges."
faq:
  - q: "How do you draw a trend line on a crypto chart?"
    a: "Connect two swing lows where the second is higher than the first to draw a rising trend line. Connect two swing highs where the second is lower to draw a falling trend line. Extend the line to later candles."
  - q: "What counts as a crypto trend line breakout?"
    a: "This program marks a breakout when a closed candle ends more than a configurable percentage beyond the line. By default, that percentage is 0.5%. A wick beyond the line does not count if the candle closes within the limit."
  - q: "How is a trend channel calculated?"
    a: "Find the greatest vertical distance between the trend line and the opposite candle extremes from the first anchor to the candle that confirms the line. Draw a parallel line at that distance."
  - q: "Can I calculate crypto trend lines without an API key?"
    a: "Yes. The program downloads public candles and does not need exchange API keys or a wallet."
---

# Crypto Trend Lines API in TypeScript for 10 Exchanges {#crypto-trend-lines-api}

A rising trend line connects higher swing lows, and a falling trend line connects lower swing highs. Use this Node.js program to draw both from closed candles on 10 crypto exchanges with the [Siebly SDKs](https://siebly.io/).

## Install and run the crypto trend lines program {#install}

Use Node.js 22.18 or newer, or Node.js 24 or newer.

```sh
mkdir crypto-trend-lines-api
cd crypto-trend-lines-api
npm init -y
npm pkg set type=module
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `crypto-trend-lines-api.mts`, then run:

```sh
node crypto-trend-lines-api.mts --asset BTC
```

By default, the program downloads the latest 180 closed daily candles for the Hyperliquid BTC perpetual.

## Draw rising and falling trend lines {#calculation}

The program identifies a swing high or swing low by comparing a candle with two candles on either side. Each swing becomes available when the second following candle closes. It pairs each new swing low with up to seven recent earlier swing lows, rejecting pairs less than three candles apart. Falling lines use swing highs in the same way.

A candidate line is rejected if any candle from its first anchor through confirmation closed beyond it by more than `--tolerance`, expressed as a percentage of the line price. Among the remaining candidates, the program chooses the line with the most swing-point touches, then the longest line. A swing point counts as a touch when it lies within the same tolerance.

Each direction has one current line. An intact line is replaced when a newer candidate has at least three touches and more touches than the current line. A new line also replaces a broken line that is still being tracked.

Line prices change by a constant amount per candle, which gives a straight line on a linear price chart. `slopePercentPerCandle` expresses that change as a percentage of the first anchor price.

## Add a parallel price channel {#channels}

For a rising line, the program measures the distance from the line to each candle high between the first anchor and confirmation. For a falling line, it measures the distance to each candle low. A parallel line offset by the largest of these distances forms the other side of the channel. The program keeps this offset fixed and returns the channel price as `channelPrice`. A projected price is `null` if it falls to zero or below.

## Detect trend line breakouts, retests and false breaks {#events}

| Status | Meaning |
| --- | --- |
| `intact` | No candle has closed beyond the line by more than the tolerance |
| `broken` | A candle closed below a rising line or above a falling line by more than the tolerance |
| `retested` | After the break, a later candle reached the line or its tolerance band and closed on the broken side or on the line |
| `false-break` | After the break, a candle closed back on the original side by more than the tolerance |
| `superseded` | A newer line with more touches replaced an intact line |
| `invalidated` | Missing candles interrupted the series |
| `expired` | Tracking ended because of the time limit, a non-positive line price, or replacement of a broken line |

`breakVolumeRatio` divides the volume of the breakout candle by the average volume of up to 20 preceding candles in the same uninterrupted series. It is `null` before a break or when that average is zero.

A line expires 90 candles after confirmation. Once broken, the program tracks it for at most 20 further candles. Missing candles reset swing detection. Event timestamps are candle closing times in UTC; a later touch is reported when its swing point is confirmed. When a line stops being tracked, its returned prices remain those calculated at the last tracked candle. If the latest closed candle is missing or an exchange request fails, the program returns no current lines for that exchange.

## Compare crypto trend lines across 10 exchanges {#exchanges}

```sh
node crypto-trend-lines-api.mts --asset BTC --exchanges all
node crypto-trend-lines-api.mts --asset ETH --exchanges hyperliquid,binance,okx,kraken --interval 4h
node crypto-trend-lines-api.mts --asset SOL --exchanges hyperliquid --interval 1h --tolerance 1
node crypto-trend-lines-api.mts --asset BTC --end 2026-12-01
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

Hyperliquid and HTX use perpetual contracts; the other exchanges use Spot markets. HTX daily candles are built from 4-hour candles aligned to UTC. JSON output includes `sharedTrendLineGroups`, which groups the latest active trend lines of the same direction when their prices are within 1% of each other on at least two exchanges. Lines that have broken remain included until they expire or are replaced. Each group takes at most one line from each exchange. Every exchange receives the same `--asset` value.

Check `missing` and `error` for incomplete data. Kraken retains only its most recent candles, which can limit how much history is available for long periods or an earlier end date.

## Export trend line charts and CSV {#export}

```sh
node crypto-trend-lines-api.mts --asset BTC --exchanges all --out trend-lines.html
node crypto-trend-lines-api.mts --asset BTC --out trend-lines.svg
node crypto-trend-lines-api.mts --asset ETH --exchanges all --out trend-lines.csv
node crypto-trend-lines-api.mts --asset ETH --format json --out trend-lines.json
```

The file extension selects the output format. Charts draw up to four trend lines, active lines first, with dots at each touch and dashed lines for the parallel channels. CSV contains one row per trend line and exchange, including historical lines.

## Monitor trend line breakouts {#watch}

```sh
node crypto-trend-lines-api.mts watch --asset BTC --exchanges hyperliquid,binance --interval 4h --poll 300
```

The first check prints historical events as JSON lines. Later checks print newly confirmed events.

## Serve a local trend lines API {#server}

```sh
node crypto-trend-lines-api.mts serve --port 3000
```

Open `http://127.0.0.1:3000` for the chart, or request data:

```sh
curl 'http://127.0.0.1:3000/api/trend-lines?asset=ETH&interval=4h'
curl 'http://127.0.0.1:3000/api/trend-lines?exchanges=hyperliquid,binance&tolerance=1&format=csv'
curl -o trend-lines.svg 'http://127.0.0.1:3000/api/trend-lines?format=svg'
```

Query parameters override the server's startup options. The server listens on localhost and caches responses for 30 seconds.

## Trend lines API options {#options}

| Option | Default | Values |
| --- | --- | --- |
| `--asset` | `BTC` | Base asset, such as `ETH` or `SOL` |
| `--exchanges` | `hyperliquid` | Comma-separated exchange names, or `all` |
| `--interval` | `1d` | `1m`, `5m`, `15m`, `1h`, `4h`, `1d` |
| `--count` | `180` | Number of closed candles to download, from 10 to 1,000 |
| `--tolerance` | `0.5` | Touch and break threshold as a percentage of the line price, from 0 to 10 |
| `--end` | Current interval | Exclusive UTC end time |
| `--format` | `table` | `table`, `json`, `csv`, `svg` or `html` |
| `--out` | Terminal | File path with a `.json`, `.csv`, `.svg` or `.html` extension |
| `--chart` | First exchange | Exchange to draw in a single SVG chart |
| `--poll` | `60` | Seconds between checks in watch mode |
| `--port` | `3000` | Local server port |

## Use the Hyperliquid and Binance APIs in TypeScript {#sdk}

The default command reads Hyperliquid perpetual candles through `@siebly/hyperliquid-api`. To add account data or orders, see the [Hyperliquid API guide for TypeScript](/guides/hyperliquid-api-nodejs). If your application does not use TypeScript, the [Hyperliquid JavaScript SDK guide](/guides/hyperliquid-javascript-sdk) builds a live market dashboard without a build step. The [Hyperliquid REST API guide](/guides/hyperliquid-rest-api) covers request and response handling in Node.js.

Use `--exchanges binance` to read Binance Spot candles; the [Binance API guide](https://docs.siebly.com/binance/guides/binance-api-nodejs.html) also covers Binance Futures. To expose data from several exchanges through one service, see the [crypto exchange API guide](/guides/crypto-exchange-api).

MCP clients can request the same trend lines with `get_trend_lines` in [Hyperliquid API MCP](https://github.com/harbourlark/hyperliquid-api-mcp) or [Crypto Exchange MCP Server](https://github.com/harbourlark/crypto-exchange-mcp-server).

## Frequently asked questions {#faq}

### How do you draw a trend line on a crypto chart?

Connect two swing lows where the second is higher than the first to draw a rising trend line. Connect two swing highs where the second is lower to draw a falling trend line. Extend the line to later candles.

### What counts as a crypto trend line breakout?

This program marks a breakout when a closed candle ends more than a configurable percentage beyond the line. By default, that percentage is 0.5%. A wick beyond the line does not count if the candle closes within the limit.

### How is a trend channel calculated?

Find the greatest vertical distance between the trend line and the opposite candle extremes from the first anchor to the candle that confirms the line. Draw a parallel line at that distance.

### Can I calculate crypto trend lines without an API key?

Yes. The program downloads public candles and does not need exchange API keys or a wallet.

## Complete crypto trend lines API program {#complete-program}

<<< @/../examples/crypto-trend-lines-api.ts

## Related crypto chart guides {#next-steps}

- [Find crypto support and resistance](/guides/crypto-support-resistance-api)
- [Detect crypto head and shoulders patterns](/guides/crypto-head-and-shoulders-api)
- [Calculate crypto Fibonacci retracement levels](/guides/crypto-fibonacci-retracement-api)
- [Calculate crypto technical indicators](/guides/crypto-technical-indicators-api)
- [Hyperliquid API and SDK](https://siebly.com/)
