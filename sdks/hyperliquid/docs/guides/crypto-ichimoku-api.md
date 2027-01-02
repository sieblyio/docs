---
title: "Crypto Ichimoku Cloud API in TypeScript for 10 Exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Calculate the Ichimoku cloud in TypeScript for crypto markets on Hyperliquid, Binance, Bybit, OKX and six other exchanges. Compare timeframes and export charts with forward cloud values."
faq:
  - q: "What is the Ichimoku cloud?"
    a: "The Ichimoku cloud, or kumo, is the area between Leading Span A and Leading Span B of the Ichimoku Kinko Hyo indicator. Both spans are calculated from candle midpoints and are usually plotted 26 candles ahead."
  - q: "What are the default Ichimoku settings for crypto?"
    a: "This program uses the standard 9, 26 and 52 periods, with a displacement of 26 candles. Each setting can be changed with a command-line option."
  - q: "How many candles are needed to calculate the Ichimoku cloud?"
    a: "With default settings, the first cloud at the current candle appears on the 78th consecutive closed candle: 52 candles for Leading Span B, plus 26 candles of displacement."
  - q: "Can I get crypto Ichimoku data without an API key?"
    a: "Yes. The program reads public candles and requires no exchange API key or wallet."
---

# Crypto Ichimoku Cloud API in TypeScript for 10 Exchanges {#crypto-ichimoku-api}

The Ichimoku cloud is the shaded area between Leading Span A and Leading Span B. By default, the cloud is plotted 26 candles ahead of the data used to calculate it. This Node.js program calculates all five Ichimoku lines from closed crypto candles with the [Siebly SDKs](https://siebly.io/). It reports whether each market closed above, inside or below its cloud.

## Install and run the crypto Ichimoku program {#install}

Use Node.js 22.18 or newer, or Node.js 24 or newer.

```sh
mkdir crypto-ichimoku-api
cd crypto-ichimoku-api
npm init -y
npm pkg set type=module
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `crypto-ichimoku-api.mts`, then run:

```sh
node crypto-ichimoku-api.mts --asset BTC
```

The default report uses the latest 180 closed daily candles for the Hyperliquid BTC perpetual. For details of the Hyperliquid candle data itself, see the [Hyperliquid JavaScript SDK](https://siebly.io/sdk/hyperliquid/javascript) and the [Hyperliquid historical data API](https://docs.siebly.com/hyperliquid/guides/hyperliquid-historical-data-api.html).

## Ichimoku cloud formulas and displacement {#calculation}

To calculate a midpoint, add the highest high and lowest low over the named number of candles, including the current candle, then divide by two.

| Line | Default calculation | Position on the chart |
| --- | --- | --- |
| Conversion line (Tenkan-sen) | Midpoint of 9 candles | Current candle |
| Base line (Kijun-sen) | Midpoint of 26 candles | Current candle |
| Leading Span A (Senkou Span A) | Average of the conversion line and base line | 26 candles ahead |
| Leading Span B (Senkou Span B) | Midpoint of 52 candles | 26 candles ahead |
| Lagging span (Chikou Span) | Closing price | 26 candles behind |

The cloud is green where Leading Span A is above Leading Span B and red where it is below. The forward cloud contains 26 points calculated from candles that have already closed. These values do not predict future prices.

In JSON, each item in `points` stores the lines at the time where they appear on the chart. For example, the `lagging` value of an earlier candle is the closing price from 26 candles later, and `laggingSourceTime` identifies that later candle. The last 26 lagging values are `null`. The current closing price also has a `previousClose` value, which lets you compare the lagging line with the price at the earlier candle. The `forward` array holds the cloud after the latest candle.

## Compare Ichimoku settings and saved data {#custom}

```sh
node crypto-ichimoku-api.mts --asset HYPE --interval 4h --out hype.json
node crypto-ichimoku-api.mts --input hype.json --conversion 10 --base 30 --span 60 --displacement 30
```

With `--input`, the program recalculates a saved JSON report without downloading candles. You can change `--conversion`, `--base`, `--span`, `--displacement` and `--position`. The assets, exchanges and time range remain those of the saved report.

```sh
node crypto-ichimoku-api.mts --input hype.json --conversion 20 --base 60 --span 120 --displacement 30 --out hype-custom.svg
```

Those settings need 150 consecutive closed candles: 120 for Leading Span B and 30 for the displacement. The default saved report contains 180.

## Ichimoku across 10 exchanges and multiple timeframes {#exchanges}

```sh
node crypto-ichimoku-api.mts --asset BTC,ETH --exchanges all
node crypto-ichimoku-api.mts --asset BTC --exchanges hyperliquid,binance --interval 1h,4h,1d --format json
node crypto-ichimoku-api.mts --asset ETH --end 2026-12-01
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

Hyperliquid and HTX use perpetual contracts; the other eight exchanges use Spot markets. Coinbase 4-hour candles are built from hourly candles, and HTX daily candles from 4-hour candles. All intervals align to UTC.

The JSON `alignments` array compares the requested timeframes for each asset and exchange. Its `alignment` value is `above`, `inside` or `below` when every timeframe agrees, `mixed` when they differ, and `incomplete` when any timeframe is unavailable. With `--end`, the program rounds the given time down to the start of an interval for each timeframe, excluding any candle that had not closed by then.

If candles are missing, the calculation starts again at the next available candle. The lagging span is also left empty when its source candle is separated from it by a gap. Warm-up values are `null`. When an exchange request fails or its latest closed candle is missing, that market has no `latest` values and no forward cloud. Kraken retains a limited number of recent candles, so older end dates or longer ranges may have gaps. A report with unavailable markets still prints its output and exits with status 1.

## Find crypto markets above, inside or below the cloud {#screen}

```sh
node crypto-ichimoku-api.mts --asset BTC,ETH,SOL,HYPE,XRP --position above
node crypto-ichimoku-api.mts --asset BTC,ETH --exchanges hyperliquid,okx --interval 4h --position inside,below
```

The program compares the closing price with the cloud at the same candle. A close equal to either boundary counts as `inside`. The JSON field `distancePercent` is the distance from the close to the nearest cloud boundary, divided by the closing price and multiplied by 100. It is positive above the cloud, negative below it and zero inside it.

The position filter applies to tables, HTML, SVG and JSON `matches`. JSON `results` and CSV retain every downloaded market. Tables and HTML also show markets whose data is unavailable.

## Detect Ichimoku crossovers and cloud twists {#events}

| Event | Meaning |
| --- | --- |
| `tk-cross-up` | The conversion line crosses above the base line |
| `tk-cross-down` | The conversion line crosses below the base line |
| `cloud-entry` | The closing price enters the cloud from above or below |
| `cloud-exit-up` | The closing price moves above the cloud |
| `cloud-exit-down` | The closing price moves below the cloud |
| `cloud-twist` | Leading Span A and Leading Span B, calculated at this candle, change order compared with their previous values |

Read events from the JSON `events` array. Each event records the closing time of the candle in `closedAt`. A cloud twist becomes known when both leading spans are calculated, before those spans reach the current candle. Its `forwardCloudTime` is the opening time of the candle where that twist is drawn. Crossovers that pass through one or more candles where the two lines are equal are recorded when the lines separate in the opposite direction.

JSON `forwardTwists` lists the twists between the current cloud and the end of the forward cloud. If the leading spans are equal for several candles, the list records the first candle on which they differ in the new direction.

```sh
node crypto-ichimoku-api.mts watch --asset BTC,ETH --exchanges hyperliquid,binance --interval 1h --poll 300
```

Watch mode prints the latest values as JSON lines when it first reads each market. It prints another line when polling finds newly closed candles. Each `matched` field shows whether the market meets the `--position` filter. Stop it with Ctrl+C.

## Export Ichimoku charts and CSV {#export}

```sh
node crypto-ichimoku-api.mts --asset BTC --exchanges hyperliquid,binance --out ichimoku.html
node crypto-ichimoku-api.mts --asset BTC,ETH --interval 4h,1d --chart hyperliquid:ETH:4h --out ichimoku.svg
node crypto-ichimoku-api.mts --asset BTC --exchanges all --out ichimoku.csv
```

The shaded grey area on the right of each chart contains the forward cloud. The lagging span is a dashed purple line. HTML includes a chart for every matching market unless you select one with `--chart`. CSV contains one row per downloaded candle and one row for each forward cloud point, marked `projected`. A market with no candles gets a single CSV row containing its error.

## Serve a local Ichimoku API {#server}

```sh
node crypto-ichimoku-api.mts serve --port 3000
```

Open `http://127.0.0.1:3000` for the dashboard, or request data:

```sh
curl 'http://127.0.0.1:3000/api/ichimoku?asset=ETH&interval=4h,1d'
curl 'http://127.0.0.1:3000/api/ichimoku?exchanges=hyperliquid,binance&format=csv'
curl -o ichimoku.svg 'http://127.0.0.1:3000/api/ichimoku?format=svg'
```

Query parameters override the startup options. The server listens on `127.0.0.1` and caches each report for 30 seconds.

## Ichimoku API options {#options}

| Option | Default | Values |
| --- | --- | --- |
| `--asset` | `BTC` | Up to 10 comma-separated base assets |
| `--exchanges` | `hyperliquid` | Comma-separated exchange names, or `all` |
| `--interval` | `1d` | Comma-separated values from `1m`, `5m`, `15m`, `1h`, `4h`, `1d` |
| `--count` | `180` | Number of closed candles, up to 1,000; at least the longest period plus the displacement |
| `--conversion` | `9` | Conversion line period, from 2 to 200 |
| `--base` | `26` | Base line period, from 2 to 200 |
| `--span` | `52` | Leading Span B period, from 2 to 300 |
| `--displacement` | `26` | Number of candles by which to shift the leading and lagging spans, from 1 to 200 |
| `--position` | All positions | Comma-separated values from `above`, `inside`, `below` |
| `--end` | Latest closed candle boundary | Exclusive UTC end date or timestamp ending in `Z` |
| `--format` | `table` | `table`, `json`, `csv`, `svg`, `html` |
| `--out` | Standard output | Output file; its extension determines the format |
| `--chart` | First matching market | Market to draw, as `exchange:ASSET:interval` |
| `--input` | None | Recalculate a previously saved JSON report |
| `--poll` | `60` | Watch polling interval in seconds, from 10 to 3,600 |
| `--port` | `3000` | Local server port |

A report can contain at most 50 combinations of assets, exchanges and intervals.

## Frequently asked questions {#faq}

### What is the Ichimoku cloud?

The Ichimoku cloud, or kumo, is the area between Leading Span A and Leading Span B of the Ichimoku Kinko Hyo indicator. Both spans are calculated from candle midpoints and are usually plotted 26 candles ahead.

### What are the default Ichimoku settings for crypto?

This program uses the standard 9, 26 and 52 periods, with a displacement of 26 candles. Each setting can be changed with a command-line option.

### How many candles are needed to calculate the Ichimoku cloud?

With default settings, the first cloud at the current candle appears on the 78th consecutive closed candle: 52 candles for Leading Span B, plus 26 candles of displacement.

### Can I get crypto Ichimoku data without an API key?

Yes. The program reads public candles and requires no exchange API key or wallet.

## Complete crypto Ichimoku API program {#complete-program}

<<< @/../examples/crypto-ichimoku-api.ts

## Related crypto indicator guides {#next-steps}

- [Calculate crypto technical indicators](/guides/crypto-technical-indicators-api)
- [Calculate crypto MACD](/guides/crypto-macd-api)
- [Find crypto support and resistance](/guides/crypto-support-resistance-api)
- [Calculate crypto golden crosses](/guides/crypto-golden-cross-api)
- [Binance API in Node.js](https://docs.siebly.com/binance/guides/binance-api-nodejs.html)
- [Siebly crypto exchange SDKs](https://siebly.com/)
