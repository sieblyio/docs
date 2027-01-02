---
title: "Crypto Market Structure API: BOS, CHoCH and Liquidity Sweeps"
titleTemplate: ":title | Siebly Docs"
description: "Detect crypto market structure, breaks of structure (BOS), changes of character (CHoCH) and liquidity sweeps in TypeScript across 10 exchanges and multiple timeframes."
faq:
  - q: "What is the difference between BOS and CHoCH in crypto?"
    a: "A break of structure (BOS) is a close beyond a confirmed swing point in the same direction as the existing market structure. A change of character (CHoCH) is a close beyond a confirmed swing point in the opposite direction."
  - q: "How does the program distinguish a liquidity sweep from a breakout?"
    a: "A buy-side liquidity sweep occurs when a candle's high exceeds a swing high but its close is at or below that level. A sell-side sweep occurs when the low goes below a swing low and the candle closes at or above it. A break requires the closing price to move beyond the swing level."
  - q: "Do detected market structure events change when new candles arrive?"
    a: "A swing point is confirmed only after the selected number of later candles have closed, three by default. Events use confirmed swing points and closed candles. Changing the starting date, the swing setting or receiving corrected exchange data can change the detected events."
  - q: "Can I get crypto market structure data without an API key?"
    a: "Yes. The program reads public candles from the exchanges and requires no exchange API key or wallet."
---

# Crypto Market Structure API: BOS, CHoCH and Liquidity Sweeps {#crypto-market-structure-api}

This Node.js program detects break of structure (BOS), change of character (CHoCH) and liquidity sweeps from closed crypto candles. These are common terms in smart money concepts (SMC) analysis. The program uses public market data through the [Siebly SDKs](https://siebly.io/) and can compare several assets, exchanges and timeframes in one report.

## Install and run the crypto market structure program {#install}

Use Node.js 22.18 or newer, or Node.js 24 or newer.

```sh
mkdir crypto-market-structure-api
cd crypto-market-structure-api
npm init -y
npm pkg set type=module
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `crypto-market-structure-api.mts`, then run:

```sh
node crypto-market-structure-api.mts --asset BTC
```

The default report uses the latest 180 closed daily candles for the Hyperliquid BTC perpetual. It confirms swing points using three candles on either side.

## Detect swing highs and swing lows {#swings}

A swing high is a candle whose high is greater than the highs of the candles before it and greater than or equal to the highs of the candles after it. A swing low is the corresponding low. The `--swing` option sets how many candles are checked on each side. A larger value usually produces fewer swing points.

Each entry in the JSON `swings` array has two timestamps. `time` is the opening time of the swing candle, and `confirmedAt` is the closing time of the candle that confirmed it. The program only tests a swing level on candles that open at or after its confirmation.

The program labels each swing by comparing it with the previous swing of the same kind:

| Label | Meaning |
| --- | --- |
| `H`, `L` | First swing high or swing low |
| `HH`, `LH` | Higher high or lower high |
| `HL`, `LL` | Higher low or lower low |
| `EQH`, `EQL` | High or low within the tolerance of the previous swing high or swing low |

The default tolerance is 0.2%. Change it with `--tolerance`, expressed as a percentage.

## Detect BOS and CHoCH {#breaks}

The initial market structure is `undetermined`. Every later candle is checked against confirmed swing highs and lows that have not already been broken or swept.

| Event | Condition |
| --- | --- |
| `bullish-initial-break` | The first closing break is above a swing high |
| `bearish-initial-break` | The first closing break is below a swing low |
| `bullish-bos` | A candle closes above a swing high while the structure is bullish |
| `bearish-bos` | A candle closes below a swing low while the structure is bearish |
| `bullish-choch` | A candle closes above a swing high while the structure is bearish |
| `bearish-choch` | A candle closes below a swing low while the structure is bullish |

To ignore small closing breaks, set `--break-buffer` to a percentage. With `--break-buffer 0.1`, a bullish break requires a close more than 0.1% above the swing high, and a bearish break requires a close more than 0.1% below the swing low.

```sh
node crypto-market-structure-api.mts --asset BTC --swing 5 --break-buffer 0.1 --format json
```

If one candle breaks several levels on the same side, the program records one event. Its `level` is the highest broken swing high for a bullish break or the lowest broken swing low for a bearish break. The `swingIds` array lists every affected swing. A broken or swept level is not used again.

If a candle is missing, the program resets the structure and starts finding new swing points from the next available candle. Earlier events remain in the report. The program omits the latest values if the exchange request failed or the latest closed candle is missing.

## Find liquidity sweeps, equal highs and equal lows {#liquidity-sweeps}

| Event | Condition |
| --- | --- |
| `buy-side-liquidity-sweep` | The candle high exceeds an active swing high, but the close is at or below it |
| `sell-side-liquidity-sweep` | The candle low goes below an active swing low, but the close is at or above it |

Sweeps do not change the bullish or bearish structure. These candle-based events identify price moves beyond earlier swing points; they do not show whether stop orders were actually executed there. For the current resting bids and asks, use the [crypto order book API](/guides/crypto-order-book-api).

The JSON `liquidity` array groups active swing highs that are close to one another, and separately groups active swing lows. Within each group, the difference between the lowest and highest price is no more than the selected `--tolerance`, measured against the lowest price.

## Find premium and discount prices {#premium-discount}

In bullish structure, the program builds a range from the most recent confirmed swing low available before the latest bullish break to the highest price since that swing low. In bearish structure, it uses the most recent confirmed swing high available before the latest bearish break and the lowest price since that swing high.

The JSON `analysis.range` contains the range boundaries and midpoint. A closing price above the midpoint is `premium`, below it is `discount`, and exactly at it is `equilibrium`. A close beyond either boundary is `outside`. The range is `null` until there is a break with an earlier opposite swing point.

## Compare market structure across 10 exchanges and timeframes {#exchanges}

```sh
node crypto-market-structure-api.mts --asset BTC --exchanges all
node crypto-market-structure-api.mts --asset ETH --exchanges hyperliquid,binance,okx --interval 1h,4h,1d --format json
node crypto-market-structure-api.mts --asset BTC,ETH,SOL --exchanges hyperliquid --trend bullish
node crypto-market-structure-api.mts --asset BTC --end 2026-12-01 --interval 4h,1d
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

The JSON `summary` compares timeframes for each asset and exchange. Its `alignment` is `bullish` or `bearish` when every requested timeframe agrees, `mixed` when they differ or are undetermined, and `incomplete` when any timeframe is unavailable. If you omit `--end`, each timeframe ends at its own latest closed candle.

One report accepts up to 10 assets and four timeframes, with at most 50 combinations of assets, exchanges and timeframes. Use `--trend` to filter tables and HTML reports. JSON `matches` applies the same filter, while the full JSON `results` and CSV retain every requested market.

Kraken retains a limited number of recent candles, so older end dates or longer ranges may have missing data. Check `missing`, `stale` and `error` in the JSON report.

## Export market structure charts and events {#export}

```sh
node crypto-market-structure-api.mts --asset BTC --exchanges hyperliquid,binance --interval 4h,1d --out structure.html
node crypto-market-structure-api.mts --asset BTC --exchanges hyperliquid,binance --interval 4h,1d --chart binance:BTC:4h --out structure.svg
node crypto-market-structure-api.mts --asset BTC --exchanges all --out structure.csv
node crypto-market-structure-api.mts --asset ETH --out structure.json
```

Each chart draws the latest 12 structure breaks and liquidity sweeps over the price candles, along with active clusters of equal highs and equal lows. HTML includes a chart and a table of recent events for every displayed market. CSV contains a summary for each market, followed by all its events and swing points. Event times are the closing times of the candles, in UTC.

## Watch for new structure breaks {#watch}

```sh
node crypto-market-structure-api.mts watch --asset BTC,ETH --exchanges hyperliquid,binance --interval 1h,4h --poll 300
```

Watch mode prints the current structure when it first reads each market and timeframe. It then prints new events from subsequently closed candles as JSON lines. Leave out `--end` in watch mode.

## Serve a local market structure API {#server}

```sh
node crypto-market-structure-api.mts serve --port 3000
```

Open `http://127.0.0.1:3000` to view the dashboard, or request data:

```sh
curl 'http://127.0.0.1:3000/api/market-structure?asset=ETH&interval=4h,1d'
curl 'http://127.0.0.1:3000/api/market-structure?exchanges=hyperliquid,binance&format=csv'
curl -o structure.svg 'http://127.0.0.1:3000/api/market-structure?format=svg'
```

Query parameters override the startup options. The server listens on `127.0.0.1` and caches each report for 30 seconds.

## Market structure API options {#options}

| Option | Default | Values |
| --- | --- | --- |
| `--asset` | `BTC` | Up to 10 comma-separated base assets |
| `--exchanges` | `hyperliquid` | Comma-separated exchange names, or `all` |
| `--interval` | `1d` | Up to four comma-separated values from `1m`, `5m`, `15m`, `1h`, `4h`, `1d` |
| `--count` | `180` | Number of closed candles per market and timeframe, from 5 to 1,000 and at least twice the swing value plus 2 |
| `--swing` | `3` | Candles checked on each side of a swing point, from 1 to 20 |
| `--break-buffer` | `0` | Percentage beyond a swing level required for a closing break, from 0 to 5 |
| `--tolerance` | `0.2` | Percentage tolerance for equal highs and equal lows, from 0 to 5 |
| `--trend` | None | Filter for `bullish`, `bearish` or `undetermined` structure |
| `--end` | Latest closed candle | Exclusive UTC end time, aligned to every selected interval |
| `--format` | `table` | `table`, `json`, `csv`, `svg` or `html` |
| `--out` | Terminal | File path with a `.json`, `.csv`, `.svg` or `.html` extension |
| `--chart` | First displayed market | `exchange`, `exchange:asset` or `exchange:asset:interval` for a single SVG chart |
| `--poll` | `60` | Seconds between checks in watch mode, from 10 to 3,600 |
| `--port` | `3000` | Local server port |

## Use the Hyperliquid API to detect market structure {#sdk}

The default report calls `getCandles` from `@siebly/hyperliquid-api` with the coin, interval and time range. The [Hyperliquid API guide for TypeScript](/guides/hyperliquid-api-nodejs) explains how to use the same SDK for account data and orders. For JavaScript applications, see the [Hyperliquid JavaScript SDK guide](/guides/hyperliquid-javascript-sdk).

Set `--exchanges binance` to detect market structure from Binance Spot candles, or read the [Binance API guide](https://docs.siebly.com/binance/guides/binance-api-nodejs.html) for Spot and Futures examples.

## Frequently asked questions {#faq}

### What is the difference between BOS and CHoCH in crypto?

A break of structure (BOS) is a close beyond a confirmed swing point in the same direction as the existing market structure. A change of character (CHoCH) is a close beyond a confirmed swing point in the opposite direction.

### How does the program distinguish a liquidity sweep from a breakout?

A buy-side liquidity sweep occurs when a candle's high exceeds a swing high but its close is at or below that level. A sell-side sweep occurs when the low goes below a swing low and the candle closes at or above it. A break requires the closing price to move beyond the swing level.

### Do detected market structure events change when new candles arrive?

A swing point is confirmed only after the selected number of later candles have closed, three by default. Events use confirmed swing points and closed candles. Changing the starting date, the swing setting or receiving corrected exchange data can change the detected events.

### Can I get crypto market structure data without an API key?

Yes. The program reads public candles from the exchanges and requires no exchange API key or wallet.

## Complete crypto market structure API program {#complete-program}

<<< @/../examples/crypto-market-structure-api.ts

## Related crypto price action guides {#next-steps}

- [Detect crypto order blocks](/guides/crypto-order-blocks-api)
- [Detect crypto fair value gaps](/guides/crypto-fair-value-gaps-api)
- [Find crypto support and resistance](/guides/crypto-support-resistance-api)
- [Draw crypto trend lines and detect breakouts](/guides/crypto-trend-lines-api)
- [Hyperliquid API and SDK](https://siebly.com/)
