---
title: "Crypto volume API in TypeScript: trading volume from 10 exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Get crypto trading volume in TypeScript from Hyperliquid, Binance, Bybit, OKX and six other exchanges. Compare exchange volume shares, build a volume profile and detect volume spikes."
---

# Crypto volume API in TypeScript: trading volume from 10 exchanges {#crypto-volume-api}

Get and compare crypto trading volume across 10 exchanges with the [Siebly SDKs](https://siebly.com/). The [complete program](#complete-program) downloads closed candles, calculates each exchange's share of volume, compares consecutive periods, builds a volume profile and detects volume spikes. No API key or wallet is required.

## Crypto volume data sources {#exchanges}

| Exchange | SDK | BTC market | SDK method |
| --- | --- | --- | --- |
| [Hyperliquid](https://docs.siebly.com/hyperliquid/) | [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) | `BTC` (perpetual) | `getCandles()` |
| [Binance](https://docs.siebly.com/binance/) | [`binance`](https://www.npmjs.com/package/binance) | `BTCUSDT` (Spot) | `getKlines()` |
| [Bybit](https://docs.siebly.com/bybit/) | [`bybit-api`](https://www.npmjs.com/package/bybit-api) | `BTCUSDT` (Spot) | `getKline()` |
| [OKX](https://docs.siebly.com/okx/) | [`okx-api`](https://www.npmjs.com/package/okx-api) | `BTC-USDT` (Spot) | `getHistoricCandles()` |
| [Bitget](https://docs.siebly.com/bitget/) | [`bitget-api`](https://www.npmjs.com/package/bitget-api) | `BTCUSDT` (Spot) | `getSpotCandles()`, `getSpotHistoricCandles()` |
| [KuCoin](https://docs.siebly.com/kucoin/) | [`kucoin-api`](https://www.npmjs.com/package/kucoin-api) | `BTC-USDT` (Spot) | `getKlines()` |
| [Gate.io](https://docs.siebly.com/gateio/) | [`gateio-api`](https://www.npmjs.com/package/gateio-api) | `BTC_USDT` (Spot) | `getSpotCandles()` |
| [Coinbase](https://docs.siebly.com/coinbase/) | [`coinbase-api`](https://www.npmjs.com/package/coinbase-api) | `BTC-USD` (Spot) | `getPublicProductCandles()` |
| [Kraken](https://docs.siebly.com/kraken/) | [`@siebly/kraken-api`](https://www.npmjs.com/package/@siebly/kraken-api) | `BTCUSD` (Spot) | `getCandles()` |
| [HTX](https://docs.siebly.com/htx/) | [`@siebly/htx-api`](https://www.npmjs.com/package/@siebly/htx-api) | `BTC-USDT` (perpetual) | `getLinearSwapKlines()` |

## Install and compare crypto trading volume {#install}

Use Node.js 24 or later and install the SDKs for the exchanges you need.

```sh
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the complete program as `crypto-volume-api.mts` and run:

```sh
node crypto-volume-api.mts summary --exchanges hyperliquid --asset BTC --interval 1h --format table
node crypto-volume-api.mts summary --asset BTC --interval 1h --count 24 --out exports/btc-volume.csv
node crypto-volume-api.mts summary --asset ETH --market spot --interval 1d --count 7 --format table
```

The first command reads Hyperliquid perpetual volume. The second queries all 10 exchanges, up to five at a time, and the third includes only the eight Spot exchanges. Use `--market perpetual` for Hyperliquid and HTX. The program always analyses one asset, so volumes can be added in units of that asset.

| Field | Meaning |
| --- | --- |
| `volume` | Amount of the base asset traded. For BTC, this is the number of BTC |
| `sharePercent` | The exchange's percentage of the volume returned by all selected exchanges |
| `estimatedTurnover` | Volume multiplied by each candle's average of high, low and close prices |
| `estimatedVwap` | Estimated turnover divided by total volume |
| `changePercent` | Percentage change from the immediately preceding period of the same length |

Estimated turnover treats USD and USDT as equivalent and is only an approximation. The change percentage is `null` unless both periods contain every expected candle and the previous period has some volume. Shares are relative only to the selected exchanges and returned data.

## Export crypto volume over time {#timeline}

```sh
node crypto-volume-api.mts timeline --asset BTC --interval 1h --count 48 --out exports/timeline.csv
node crypto-volume-api.mts timeline --exchanges hyperliquid,binance --interval 4h --count 30 --end 2026-12-01 --out exports/historical.json
node crypto-volume-api.mts all --asset HYPE --exchanges hyperliquid --out exports/hype-volume.json
```

The timeline aligns candles by their UTC opening time and separates Spot and perpetual volume. If no exchange returns a candle for an interval, `volume` is `null`.

Supported intervals are `1m`, `5m`, `15m`, `1h`, `4h` and `1d`. Use `--count` for 1 to 720 candles. `--end` is exclusive, must align to the interval and must be a date or a timestamp with a time zone. Without it, the program ends at the latest completed interval.

The program downloads the requested period plus an equally long comparison period, or a longer spike lookback if needed. It does not fill missing candles. Coinbase 4-hour candles are built from hourly candles and HTX daily candles from 4-hour candles. Available history varies by exchange; longer minute-level requests may exceed that history.

## Build a crypto volume profile {#profile}

```sh
node crypto-volume-api.mts profile --asset BTC --interval 1h --count 168 --bins 30 --out exports/profile.csv
```

A volume profile groups traded volume by price range. The program divides the range between the lowest and highest prices into equal bins and distributes each candle's volume across the price bins that the candle overlaps. This estimates the distribution from candles; use individual trades if you need volume at exact execution prices.

`pointOfControl` marks the bin with the most volume. `valueArea` starts at that bin and expands to neighbouring bins until it contains at least 70% of the volume. Time-of-day distribution is available separately:

```sh
node crypto-volume-api.mts seasonality --asset ETH --interval 1h --count 168 --format table
```

`seasonality` groups combined volume by the UTC hour in which each interval opened. Use an intraday interval shorter than one day for this view.

## Detect crypto volume spikes {#spikes}

```sh
node crypto-volume-api.mts spikes --asset BTC --interval 15m --count 96 --lookback 20 --threshold 2 --format table
node crypto-volume-api.mts watch --exchanges hyperliquid,binance --asset BTC --interval 1m
```

Relative volume divides a candle's volume by the average volume of the preceding candles on the same exchange. The current candle is excluded from that average. If any lookback candle is missing, or the average is zero, that candle is not reported as a spike.

`watch` prints JSON Lines to standard output, initially for the latest closed interval and then five seconds after each new interval closes. Redirect its output to save the results.

## Serve crypto volume from a local dashboard {#dashboard}

```sh
node crypto-volume-api.mts serve --asset BTC --exchanges hyperliquid,binance,coinbase --port 3000
```

Open `http://127.0.0.1:3000`. The localhost server caches each report for 30 seconds.

```sh
curl 'http://127.0.0.1:3000/api/volume?view=summary'
curl 'http://127.0.0.1:3000/api/volume?view=profile&bins=10&format=csv'
curl 'http://127.0.0.1:3000/api/volume?view=all'
```

## Frequently asked questions {#faq}

### How do I get crypto trading volume with an API?

Download candles from a public exchange endpoint using a Siebly SDK and add together their volumes. The complete program does this for Hyperliquid and nine other exchanges.

### What is the difference between base volume and quote volume?

Base volume counts units of the traded cryptocurrency, such as BTC. Quote volume measures the value traded in the quoting currency, such as USD or USDT.

### Can I compare Spot volume with perpetual volume?

Yes, when both are expressed in the same base asset. They are different kinds of markets, so the timeline reports them separately and `--market` lets you analyse only one type.

### What happens if an exchange request fails?

The program returns the other available results and prints a warning. One-off commands exit with status 2 if any candle, including those in the comparison period, is missing or a request fails.

## Complete crypto volume API program {#complete-program}

<<< @/../examples/crypto-volume-api.ts

## Related crypto volume guides {#next-steps}

- [Get current crypto prices and 24-hour volume](/guides/crypto-price-api)
- [Calculate VWAP and volume delta from individual trades](https://docs.siebly.com/hyperliquid/guides/crypto-trades-api.html)
- [Download historical crypto data](/guides/historical-crypto-data-api)
- [Explore Hyperliquid APIs](https://siebly.io/)
