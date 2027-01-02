---
title: "KuCoin Volume API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Get KuCoin trading volume in TypeScript with kucoin-api. Rank Spot markets by 24-hour volume, download historical volume, build volume profiles and detect volume spikes."
faq:
  - q: "How do I get KuCoin trading volume through the API?"
    a: "Call SpotClient.getTickers() for current volume and SpotClient.getKlines() for historical candle volume. Run the markets command to rank markets by 24-hour volume in USDT."
  - q: "Does the KuCoin volume API need an API key?"
    a: "No. This program reads public KuCoin Spot market data. It does not access an account or place orders."
  - q: "What is the difference between base volume and quote volume?"
    a: "Base volume counts the cryptocurrency being traded, such as BTC. Quote volume measures the value traded in USDT on the markets covered by this program."
  - q: "How does the program detect KuCoin volume spikes?"
    a: "It compares the base volume of each closed candle with the median volume of the preceding candles. By default, a candle is a spike when its volume is at least twice the median of the previous 20 candles."
---

# KuCoin Volume API in TypeScript and Node.js

Use the KuCoin volume API to find the most actively traded cryptocurrencies and see how their trading volume changes over time. This program uses [`kucoin-api`](https://www.npmjs.com/package/kucoin-api), the KuCoin TypeScript SDK from [Siebly](https://siebly.io/), to read public Spot data without an API key.

## Install the KuCoin TypeScript SDK {#install}

Use Node.js 24 or later.

```sh
npm install kucoin-api
```

Save the [complete program](#complete-program) as `kucoin-volume-api.mts`.

## Get KuCoin 24-hour trading volume {#markets}

```sh
node kucoin-volume-api.mts markets --limit 20 --format table
node kucoin-volume-api.mts markets --min-volume 1000000 --limit 50 --format csv --out kucoin-volume.csv
```

The `markets` command reads `SpotClient.getTickers()` and ranks all KuCoin Spot markets quoted in USDT by quote volume. It returns 20 markets by default and up to 200 with `--limit`. Ticker data is cached for 10 seconds.

| Field | Meaning |
| --- | --- |
| `baseVolume24h` | Volume over the reported period in the base asset |
| `quoteVolume24h` | Volume over the reported period in USDT |
| `sharePercent` | Percentage of the total quote volume across all USDT Spot markets read by the program |
| `cumulativeSharePercent` | Combined share of this market and all markets with higher volume |

Markets without a quote volume are excluded from the ranking and counted in the JSON summary by comparing `marketCount` with `marketsWithQuoteVolume`.

## Download historical KuCoin volume {#history}

```sh
node kucoin-volume-api.mts history --assets BTC,ETH,SOL --interval 1d --limit 30 --format csv --out kucoin-daily-volume.csv
node kucoin-volume-api.mts history --assets BTC --interval 4h --limit 48 --format table
```

The program uses `SpotClient.getKlines()` and returns only closed candles. Intervals are `1h`, `4h` and `1d`; the default is `1h`. Request 6 to 90 candles; the default is 48. Pass up to 10 assets, separated by commas. The default assets are BTC, ETH and SOL.

Historical quote volume is an estimate: the program multiplies each candle's base volume by the mean of its high, low and close. Each row also includes cumulative volume, a moving average of base volume and on-balance volume. On-balance volume starts at zero on the first returned candle, then adds the base volume when the close rises and subtracts it when the close falls. The JSON summary reports missing intervals within the returned range and compares average quote volume in the two halves of that range.

## Build a KuCoin volume profile {#profile}

```sh
node kucoin-volume-api.mts profile --assets BTC --interval 1h --limit 48 --bins 12 --format table
```

The profile groups candles by their typical price, which is the mean of the high, low and close. Set `--bins` from 2 to 50; the default is 10. The whole volume of each candle goes into one bin, so this approximates where trading occurred. The JSON output identifies `highestVolumeRange`.

## Detect KuCoin volume spikes {#spikes}

```sh
node kucoin-volume-api.mts spikes --assets BTC,ETH --interval 1h --limit 90 --lookback 20 --multiplier 2
node kucoin-volume-api.mts watch --assets BTC,ETH --interval 1h --every 60 --count 10
```

Each candle is compared only with the candles before it. `--lookback` sets that number of candles, from 2 to 60, and must be smaller than the number of requested candles for `spikes` and `watch`. Both commands use 90 candles by default. `--multiplier` must be greater than 1 and defaults to 2. If the baseline is zero, any positive volume is reported as a spike and `relativeVolume` is `null`.

`watch` polls the same public candles and writes each detected spike once as a JSON line. Its first poll includes spikes already present in the returned history. It polls every 60 seconds by default; set `--every` to 5 to 3,600 seconds and `--count` to the number of polls. Stop it with Ctrl+C.

## Export KuCoin volume and handle errors {#export}

All commands except `watch` support `--format json`, `--format csv` and `--format table`. Add `--out <file>` to save the result. The program refuses to overwrite an existing file. For an empty result, CSV output is empty because there are no rows.

If one asset fails and others succeed, `history`, `profile` and `spikes` return the successful results and exit with code 2. If every asset fails, the program exits with code 1. `watch` reports polling errors on standard error and exits with code 2 if a poll fails for every asset.

## KuCoin Volume API questions {#faq}

### How do I get KuCoin trading volume through the API?

Call SpotClient.getTickers() for current volume and SpotClient.getKlines() for historical candle volume. Run the markets command to rank markets by 24-hour volume in USDT.

### Does the KuCoin volume API need an API key?

No. This program reads public KuCoin Spot market data. It does not access an account or place orders.

### What is the difference between base volume and quote volume?

Base volume counts the cryptocurrency being traded, such as BTC. Quote volume measures the value traded in USDT on the markets covered by this program.

### How does the program detect KuCoin volume spikes?

It compares the base volume of each closed candle with the median volume of the preceding candles. By default, a candle is a spike when its volume is at least twice the median of the previous 20 candles.

## KuCoin Volume API program {#complete-program}

<<< @/../examples/kucoin-volume-api.ts

## Related guides {#related}

- [KuCoin Price API](/guides/kucoin-price-api)
- [KuCoin historical data API](/guides/kucoin-historical-data-api)
- [KuCoin order book API](/guides/kucoin-order-book-api)
- [Compare crypto volume across 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-volume-api.html)
- [Siebly crypto exchange SDKs](https://siebly.com/)
