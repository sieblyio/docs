---
title: "Crypto VWAP API in TypeScript: Daily, Weekly and Anchored VWAP"
titleTemplate: ":title | Siebly Docs"
description: "Calculate crypto VWAP, anchored VWAP and VWAP bands in TypeScript. Compare Hyperliquid, Binance and eight other exchanges, monitor crossovers and export charts."
faq:
  - q: "How do you calculate crypto VWAP?"
    a: "For each candle, multiply a representative price by the candle's volume. Divide the sum of these values by the total volume since VWAP started. Most charting tools use the average of the high, low and close."
  - q: "When does daily crypto VWAP reset?"
    a: "Daily crypto VWAP usually resets at 00:00 UTC because cryptocurrency exchanges trade around the clock. This program also supports a different UTC reset hour."
  - q: "What is the difference between anchored VWAP and daily VWAP?"
    a: "Daily VWAP starts again every day. Anchored VWAP starts at a time you choose and continues accumulating volume until the end of the downloaded data."
  - q: "What is the difference between VWAP and TWAP?"
    a: "VWAP gives more weight to periods with higher trading volume. TWAP weights prices by time, so every candle of equal duration has the same influence."
  - q: "Why does my VWAP differ from a charting platform?"
    a: "The platform may reset at a different time, use individual trades instead of candles, include the current unfinished candle or use data from another exchange."
---
# Crypto VWAP API in TypeScript {#crypto-vwap-api}

Volume-weighted average price (VWAP) weights each price by the volume traded at that price. In a crypto market, which trades continuously, daily VWAP commonly starts again at 00:00 UTC. This Node.js program calculates daily, weekly, monthly, anchored and rolling VWAP from public candles using the [Siebly SDKs](https://siebly.io/).

## Install and run the crypto VWAP program {#install}

Use Node.js 22.18 or newer, or Node.js 24 or newer.

```sh
mkdir crypto-vwap-api
cd crypto-vwap-api
npm init -y
npm pkg set type=module
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `crypto-vwap-api.mts`, then run:

```sh
node crypto-vwap-api.mts --asset BTC
```

The default output is daily VWAP for Hyperliquid BTC perpetuals, calculated from closed 15-minute candles. It covers the current day and the previous two days, starting each day at midnight UTC. The table shows the latest values and the first and second VWAP bands. No API key or wallet is required.

## Compare VWAP across 10 exchanges {#exchanges}

```sh
node crypto-vwap-api.mts --asset BTC --exchanges all --mode daily --periods 2
node crypto-vwap-api.mts --asset ETH --exchanges hyperliquid,binance,coinbase,kraken --mode daily --periods 1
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

Each exchange is calculated separately. The program does not add volumes together because exchanges quote different currencies and report volume in different units.

## Choose when VWAP resets {#modes}

| Mode | Calculation | Default candle interval |
| --- | --- | --- |
| `daily` | Resets every day at 00:00 UTC | `15m` |
| `weekly` | Resets on Monday at 00:00 UTC | `1h` |
| `monthly` | Resets on the first day of each month at 00:00 UTC | `4h` |
| `anchored` | Starts at the candle specified by `--anchor` | `1h` |
| `rolling` | Uses the latest `--window` candles, 20 by default | `1h` |

```sh
node crypto-vwap-api.mts --mode weekly --periods 3
node crypto-vwap-api.mts --mode monthly --end 2026-12-01T00:00:00Z --periods 2
node crypto-vwap-api.mts --mode daily --reset-hour 8 --interval 1h
node crypto-vwap-api.mts --mode rolling --interval 5m --window 48 --count 200
```

Daily, weekly and monthly calculations download data from the beginning of the first selected period. Use `--reset-hour` to start daily periods at another UTC hour. The reset hour and the anchor must align with the candle interval.

Rolling VWAP downloads additional candles before the requested output so that the first returned candle also has a full window. A calculation can download up to 1,500 candles per exchange. If you exceed that limit, choose a larger interval or fewer periods.

## Calculate anchored VWAP from a specific candle {#anchored}

```sh
node crypto-vwap-api.mts --asset SOL --mode anchored \
  --anchor 2026-12-01T12:00:00Z --interval 1h \
  --end 2026-12-03T00:00:00Z --out anchored.json
```

The anchor is inclusive and `--end` is exclusive. This command includes the candle opening at 12:00 UTC on 1 December and stops before the candle opening at 00:00 UTC on 3 December. Omit `--end` to continue to the most recent closed candle.

## VWAP and VWAP band formulas {#formula}

By default, each candle contributes its typical price:

```text
typical price = (high + low + close) / 3
VWAP          = sum(typical price * volume) / sum(volume)
variance      = sum(volume * (typical price - VWAP)^2) / sum(volume)
VWAP bands    = VWAP ± multiplier * square root(variance)
```

For example, a candle with a typical price of 100 and volume of 2, followed by a candle with a typical price of 110 and volume of 8, gives a VWAP of 108. The weighted standard deviation is 4, so the first bands are 104 and 112.

Set `--bands 1,2,3` to return three pairs of bands. Use `--source close` to weight closing prices, or `--source ohlc4` to use the average of open, high, low and close.

VWAP calculated from candles approximates trade-level VWAP because each candle replaces its individual trades with one price. Smaller candle intervals usually give a closer approximation. To calculate it from individual executions, see the [crypto trades API guide](/guides/crypto-trades-api).

When a candle has zero volume, the program keeps the previous VWAP. If no volume has traded since the period began, VWAP is `null`.

## Find VWAP crossovers and watch new candles {#watch}

`cross` is `above` when one candle closes at or below its VWAP and the next consecutive candle closes above its VWAP. A change in the opposite direction is `below`. The program does not record a crossover when VWAP resets or when a candle is missing between the two closes.

To follow newly closed candles:

```sh
node crypto-vwap-api.mts watch --asset BTC --exchanges hyperliquid,binance \
  --mode daily --periods 1 --interval 5m --poll 30 >> vwap.jsonl
```

Watch mode prints one JSON object per exchange at startup and another when that exchange's latest values change. Each object includes the latest VWAP, bands and any crossover on that candle. `--poll` is the number of seconds between checks, with a minimum of 15. Press Ctrl+C to stop.

## Compare an execution price with VWAP {#execution}

```sh
node crypto-vwap-api.mts --asset BTC --exchanges binance --mode daily \
  --periods 1 --end 2026-12-02T00:00:00Z \
  --execution-price 50000 --side buy --format json
```

Replace the example price with your average fill price. The `execution` object compares it with the VWAP of the latest returned period. For a buy, the difference is the execution price minus VWAP. For a sell, it is VWAP minus the execution price. A positive `differenceBps` means the execution was worse than this benchmark. This comparison excludes trading commissions.

## Export VWAP charts, CSV and JSON {#export}

```sh
node crypto-vwap-api.mts --asset BTC --out vwap.svg
node crypto-vwap-api.mts --asset BTC --exchanges all --out vwap.html
node crypto-vwap-api.mts --asset ETH --mode weekly --out vwap.csv
node crypto-vwap-api.mts --asset ETH --mode rolling --format json
```

Charts draw closing prices, VWAP, bands and volume bars. The VWAP line breaks when a new period starts. SVG output contains the first successful exchange; HTML contains every available exchange. CSV has one row per exchange and candle.

If an exchange request fails, the program excludes that exchange and returns the others with a warning. If individual candles are missing, subsequent VWAP values in that period have `partial: true`. A one-off command exits with status 2 for incomplete data and status 1 when no result is available.

## Serve VWAP data from a local API {#api}

```sh
node crypto-vwap-api.mts serve --asset BTC --exchanges hyperliquid,binance --port 3000
```

Open `http://127.0.0.1:3000` for the charts, or request data:

```sh
curl 'http://127.0.0.1:3000/api/vwap?asset=ETH&mode=weekly'
curl 'http://127.0.0.1:3000/api/vwap?mode=rolling&window=20&format=csv'
curl -o vwap.svg 'http://127.0.0.1:3000/api/vwap?format=svg&chart=binance'
```

Query parameters override the options used to start the server. The server listens on localhost and caches responses for 30 seconds.

## VWAP API options {#options}

| Option | Default | Values |
| --- | --- | --- |
| `--asset` | `BTC` | Base asset, such as `ETH` or `SOL` |
| `--exchanges` | `hyperliquid` | Comma-separated exchange names, or `all` |
| `--mode` | `daily` | `daily`, `weekly`, `monthly`, `anchored`, `rolling` |
| `--interval` | Depends on mode | `1m`, `5m`, `15m`, `1h`, `4h`, `1d` |
| `--periods` | `3`, or `1` for monthly | Number of daily, weekly or monthly periods, from 1 to 30 |
| `--reset-hour` | `0` | UTC hour when daily VWAP resets, from 0 to 23 |
| `--anchor` | None | UTC start time for anchored VWAP |
| `--window` | `20` | Number of candles in rolling VWAP, from 1 to 500 |
| `--count` | `100` | Number of candles returned by rolling VWAP, from 1 to 1,000 |
| `--bands` | `1,2` | Up to four standard deviation multipliers |
| `--source` | `typical` | `typical`, `close` or `ohlc4` |
| `--end` | Current interval | Exclusive UTC end time |
| `--execution-price` | None | Average execution price to compare with VWAP |
| `--side` | `buy` | `buy` or `sell`, used with `--execution-price` |
| `--format` | `table` | `table`, `json`, `csv`, `svg` or `html` |
| `--out` | Terminal | File path with a `.json`, `.csv`, `.svg` or `.html` extension |
| `--poll` | `60` | Seconds between checks in watch mode |
| `--port` | `3000` | Local server port |

## Frequently asked questions {#faq}

### How do you calculate crypto VWAP?

For each candle, multiply a representative price by the candle's volume. Divide the sum of these values by the total volume since VWAP started. Most charting tools use the average of the high, low and close.

### When does daily crypto VWAP reset?

Daily crypto VWAP usually resets at 00:00 UTC because cryptocurrency exchanges trade around the clock. This program also supports a different UTC reset hour.

### What is the difference between anchored VWAP and daily VWAP?

Daily VWAP starts again every day. Anchored VWAP starts at a time you choose and continues accumulating volume until the end of the downloaded data.

### What is the difference between VWAP and TWAP?

VWAP gives more weight to periods with higher trading volume. TWAP weights prices by time, so every candle of equal duration has the same influence.

### Why does my VWAP differ from a charting platform?

The platform may reset at a different time, use individual trades instead of candles, include the current unfinished candle or use data from another exchange.

## Complete crypto VWAP API program {#complete-program}

<<< @/../examples/crypto-vwap-api.ts

## Related crypto volume guides {#next-steps}

- [Calculate VWAP from individual crypto trades](/guides/crypto-trades-api)
- [Analyse crypto trading volume and volume profiles](/guides/crypto-volume-api)
- [Calculate crypto technical indicators](/guides/crypto-technical-indicators-api)
- [Hyperliquid API and SDK](https://siebly.com/)
