---
title: "Crypto Chart Patterns API in TypeScript for 10 Exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Detect crypto chart patterns in TypeScript, including triangles, wedges, bull and bear flags, rectangles, double tops and double bottoms, across 10 exchanges."
faq:
  - q: "What is the difference between crypto chart patterns and candlestick patterns?"
    a: "Chart patterns such as triangles, wedges, flags and double tops develop over a sequence of candles. The program finds most of them from swing highs and swing lows. Candlestick patterns usually use one to three candles."
  - q: "How can I detect crypto triangles with an API?"
    a: "Run the program with --patterns ascending-triangle,descending-triangle,symmetrical-triangle. It fits lines to confirmed swing highs and swing lows and reports a triangle when the lines converge."
  - q: "Does the chart pattern scanner use unfinished candles?"
    a: "No. It downloads only closed candles. Swing highs and swing lows are confirmed after the selected number of later candles have closed, three by default."
  - q: "Do crypto chart patterns predict future prices?"
    a: "No. The measured level is a geometric projection of the pattern height, and the program also records failed breakouts and expired patterns."
  - q: "Can I scan crypto chart patterns without an API key?"
    a: "Yes. The program reads public candles and does not require an exchange API key or wallet."
---

# Crypto Chart Patterns API in TypeScript for 10 Exchanges {#crypto-chart-patterns-api}

Scan closed crypto candles for 12 chart patterns with public market data from the [Siebly SDKs](https://siebly.io/). This Node.js program draws each pattern on a candlestick chart and records whether the price later broke out, reached a measured level or returned inside the pattern.

## Install and run the crypto chart patterns scanner {#install}

Use Node.js 22.18 or newer, or Node.js 24 or newer.

```sh
mkdir crypto-chart-patterns-api
cd crypto-chart-patterns-api
npm init -y
npm pkg set type=module
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `crypto-chart-patterns-api.mts`, then run:

```sh
node crypto-chart-patterns-api.mts --asset BTC
```

By default, the scanner reads the latest 240 closed daily candles for the Hyperliquid BTC perpetual.

## Supported crypto chart patterns {#patterns}

| Pattern | `--patterns` value | Detection rule |
| --- | --- | --- |
| Ascending triangle | `ascending-triangle` | Flat upper boundary and rising lower boundary |
| Descending triangle | `descending-triangle` | Falling upper boundary and flat lower boundary |
| Symmetrical triangle | `symmetrical-triangle` | Falling upper boundary and rising lower boundary |
| Rising wedge | `rising-wedge` | Both boundaries rise, with the lower boundary rising faster |
| Falling wedge | `falling-wedge` | Both boundaries fall, with the upper boundary falling faster |
| Rectangle | `rectangle` | Flat upper and lower boundaries |
| Double top or double bottom | `double-top`, `double-bottom` | Two similar swing highs or swing lows after a move into the pattern |
| Triple top or triple bottom | `triple-top`, `triple-bottom` | Three similar swing highs or swing lows after a move into the pattern |
| Bull flag or bear flag | `bull-flag`, `bear-flag` | A sharp price move followed by a narrower consolidation |

## How the scanner fits triangles, wedges and rectangles {#triangles}

A swing high candle has a higher high than the preceding candles and a high at least equal to those of the following candles. Swing lows use the inverse comparison. `--swing` sets the number of candles on each side, three by default. The scanner alternates between swing highs and swing lows; if two consecutive swings are the same kind, it keeps the more extreme one.

Each newly confirmed swing causes the scanner to check the latest six, five and four alternating swings. It fits a linear regression line through the highs and another through the lows, then moves each line outwards until it contains those swing points.

A boundary counts as flat when its fitted change from the start of the pattern to detection is no more than `--tolerance`, 0.5% of the current closing price by default. Triangles and wedges must also narrow to at most 85% of their starting width by the time they are detected. For double and triple tops and bottoms, the same tolerance limits the difference between the matching peaks or troughs.

```sh
node crypto-chart-patterns-api.mts --asset ETH --interval 4h --patterns ascending-triangle,descending-triangle,symmetrical-triangle --out triangles.svg
```

## Detect double tops, double bottoms and flags {#reversals-and-flags}

For a double or triple top, the neckline is the lowest intervening swing low. For a double or triple bottom, it is the highest intervening swing high. The 30 candles before the first peak or trough must include a move into the pattern of at least half the pattern's height. The scanner checks triple patterns before double patterns.

Flags use a pole of 3, 6 or 9 candles followed by 5, 8 or 12 candles of consolidation. The pole must move at least three times the average true range of the preceding 14 candles, and at least 1% or twice the tolerance, whichever is greater. The consolidation range cannot exceed half the pole's move. For a bull flag, its lowest price must be within half a pole's move below the pole's high; the reverse applies to a bear flag. The scanner discards a candidate if a closing price already broke its boundaries before the candidate was detected.

## Identify chart pattern breakouts and failed breakouts {#breakouts}

A breakout requires a closing price above the upper boundary or below the lower boundary. Set `--break-buffer 0.1` to require the close to be more than 0.1% beyond that boundary.

| Status | Meaning |
| --- | --- |
| `forming` | No closing price has broken either boundary since detection |
| `breakout` | A candle closed outside a boundary in an accepted direction |
| `target-reached` | Price reached the measured level |
| `failed-breakout` | A later candle closed back through the recorded breakout level |
| `invalidated` | Price broke a top, bottom or flag in the opposite direction |
| `expired` | The boundaries met, or no breakout occurred within the tracking period |
| `missing-data` | A missing candle interrupted tracking |

Triangles, wedges and rectangles can break out in either direction. Tops and bear flags are expected to break down; bottoms and bull flags are expected to break up.

The measured level adds the pattern height to an upward breakout level or subtracts it from a downward breakout level. For flags, the height is the pole's move. For triangles, wedges and rectangles, it is the larger fitted width at the start or at detection. For tops and bottoms, the height is the distance from the outermost peak or trough to the neckline.

`breakout.volumeRatio` divides the breakout candle's volume by the average volume of up to 20 preceding candles. Add `--min-volume 1.5` to keep only patterns whose breakout volume was at least 1.5 times that average.

On each candle after a breakout, the scanner checks for a failed breakout first, then for the measured level, and finally for a retest. A retest occurs when the candle's range comes within the tolerance of the breakout level while its close remains on the breakout side. Only the first retest is recorded. The tracking period is twice the number of candles between the pattern start and its detection, with a minimum of 20 candles. It restarts at the breakout; if that second period ends, the status remains `breakout` and tracking stops.

If a candle is missing, active patterns become `missing-data` and the scanner starts detecting new patterns from the next candle.

## Scan chart patterns across 10 exchanges {#exchanges}

```sh
node crypto-chart-patterns-api.mts --asset BTC --exchanges all --interval 1d
node crypto-chart-patterns-api.mts --asset BTC,ETH,SOL --exchanges hyperliquid --interval 1h,4h,1d --status forming
node crypto-chart-patterns-api.mts --asset BTC --exchanges binance --end 2026-12-01 --patterns double-top,double-bottom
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

Hyperliquid and HTX use perpetual contracts; the other exchanges use Spot markets. Coinbase 4-hour candles are built from hourly candles, and HTX daily candles from 4-hour candles.

One report accepts up to 10 assets and four timeframes, with at most 50 combinations of assets, exchanges and timeframes. The `--status` filter applies to each pattern's status at the end of the requested period. Check `missing`, `stale` and `error` in JSON output for incomplete exchange data. Kraken retains a limited number of recent candles, so older periods can be incomplete.

## Export chart patterns and analyse saved data {#export}

```sh
node crypto-chart-patterns-api.mts --asset BTC --exchanges hyperliquid,binance --interval 4h --out patterns.json
node crypto-chart-patterns-api.mts --input patterns.json --out patterns.html
node crypto-chart-patterns-api.mts --input patterns.json --chart binance:BTC:4h --out patterns.svg
node crypto-chart-patterns-api.mts --input patterns.json --patterns bull-flag,bear-flag --out flags.csv
```

SVG and HTML charts show the five most recently detected matching patterns for each market. Dashed horizontal lines mark measured levels, and dots mark breakout closes. JSON contains every matching pattern, its events and the downloaded candles. CSV contains one row per pattern, or one row for a market when no pattern matches.

`--input` recalculates patterns from a saved JSON report without contacting an exchange. You can change the detection settings and filters. Filtering a report and saving that filtered report still preserves its candles, so a later run can detect other pattern types from it.

## Monitor new crypto chart patterns {#watch}

```sh
node crypto-chart-patterns-api.mts watch --asset BTC,ETH --exchanges hyperliquid,binance --interval 1h --poll 300
```

The first successful reading for each market prints its forming patterns and patterns with the `breakout` status. Later readings print newly detected patterns, breakouts, retests and other status changes as JSON lines. In watch mode, `--status` filters each event by the status it represents. A detection represents `forming`, and a retest represents `breakout`.

## Serve a local crypto chart patterns API {#server}

```sh
node crypto-chart-patterns-api.mts serve --port 3000
```

Open `http://127.0.0.1:3000` for the dashboard.

```sh
curl 'http://127.0.0.1:3000/api/chart-patterns?asset=ETH&interval=4h&status=forming'
curl -o patterns.svg 'http://127.0.0.1:3000/api/chart-patterns?exchanges=binance&format=svg'
```

Query parameters override startup options. The server listens only on `127.0.0.1` and caches reports for 30 seconds.

## Chart patterns API options {#options}

| Option | Default | Values |
| --- | --- | --- |
| `--asset` | `BTC` | Up to 10 comma-separated base assets |
| `--exchanges` | `hyperliquid` | Comma-separated exchange names, or `all` |
| `--interval` | `1d` | Up to four comma-separated values from `1m`, `5m`, `15m`, `1h`, `4h`, `1d` |
| `--count` | `240` | Closed candles per market and timeframe, from 5 to 1,000 and at least twice the swing value plus 2 |
| `--swing` | `3` | Candles checked on each side of a swing point, from 1 to 20 |
| `--tolerance` | `0.5` | Percentage tolerance for fitting boundaries and matching peaks, from 0 to 5 |
| `--break-buffer` | `0` | Percentage beyond a boundary required for a closing break, from 0 to 5 |
| `--patterns` | `all` | Comma-separated pattern values from the table above, or `all` |
| `--status` | All statuses | Comma-separated statuses from the breakout table |
| `--min-volume` | `0` | Minimum breakout volume ratio, from 0 to 100; zero disables filtering |
| `--end` | Latest closed candle | Exclusive UTC end time, aligned to every selected interval |
| `--input` | Live exchange data | Saved JSON report for a single offline report |
| `--format` | `table` | `table`, `json`, `csv`, `svg` or `html` |
| `--out` | Terminal | File path with a `.json`, `.csv`, `.svg` or `.html` extension |
| `--chart` | First market | `exchange`, `exchange:asset` or `exchange:asset:interval` for a single SVG chart |
| `--poll` | `60` | Seconds between checks in watch mode, from 10 to 3,600 |
| `--port` | `3000` | Local server port |

## Get candle data from the Hyperliquid and Binance APIs {#sdk}

The default scan calls `getCandles` in `@siebly/hyperliquid-api`. See the [Hyperliquid API guide for TypeScript](/guides/hyperliquid-api-nodejs) and the [Hyperliquid JavaScript SDK guide](/guides/hyperliquid-javascript-sdk) for other Hyperliquid requests. With `--exchanges binance`, the scanner uses the `binance` SDK to read Spot candles; the [Binance API guide](https://docs.siebly.com/binance/guides/binance-api-nodejs.html) covers Spot and Futures.

## Frequently asked questions {#faq}

### What is the difference between crypto chart patterns and candlestick patterns?

Chart patterns such as triangles, wedges, flags and double tops develop over a sequence of candles. The program finds most of them from swing highs and swing lows. Candlestick patterns usually use one to three candles.

### How can I detect crypto triangles with an API?

Run the program with `--patterns ascending-triangle,descending-triangle,symmetrical-triangle`. It fits lines to confirmed swing highs and swing lows and reports a triangle when the lines converge.

### Does the chart pattern scanner use unfinished candles?

No. It downloads only closed candles. Swing highs and swing lows are confirmed after the selected number of later candles have closed, three by default.

### Do crypto chart patterns predict future prices?

No. The measured level is a geometric projection of the pattern height, and the program also records failed breakouts and expired patterns.

### Can I scan crypto chart patterns without an API key?

Yes. The program reads public candles and does not require an exchange API key or wallet.

## Complete crypto chart patterns API program {#complete-program}

<<< @/../examples/crypto-chart-patterns-api.ts

## Related crypto chart guides {#next-steps}

- [Detect head and shoulders patterns](/guides/crypto-head-and-shoulders-api)
- [Detect crypto candlestick patterns](/guides/crypto-candlestick-patterns-api)
- [Draw crypto trend lines](/guides/crypto-trend-lines-api)
- [Detect crypto market structure](/guides/crypto-market-structure-api)
- [Hyperliquid API and SDK](https://siebly.com/)
