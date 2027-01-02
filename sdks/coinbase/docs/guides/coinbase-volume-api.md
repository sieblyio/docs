---
title: "Coinbase Volume API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Get Coinbase trading volume in TypeScript with coinbase-api. Rank Spot markets by 24-hour volume, download historical volume, build volume profiles and detect volume spikes."
faq:
  - q: "How do I get Coinbase trading volume through the API?"
    a: "Call CBAdvancedTradeClient.getPublicProducts() for current volume and CBAdvancedTradeClient.getPublicProductCandles() for historical candle volume. Run the markets command to rank markets by 24-hour volume in USD."
  - q: "Does the Coinbase volume API need an API key?"
    a: "No. This program reads public Coinbase Spot market data. It does not access an account or place orders."
  - q: "What is the difference between base volume and quote volume?"
    a: "Base volume counts the cryptocurrency being traded, such as BTC. Quote volume measures the value traded in USD on the markets covered by this program."
  - q: "How does the program detect Coinbase volume spikes?"
    a: "It compares the base volume of each closed candle with the median volume of the preceding candles. By default, a candle is a spike when its volume is at least twice the median of the previous 20 candles."
---

# Coinbase Volume API in TypeScript and Node.js

Use the Coinbase volume API to find the most actively traded cryptocurrencies and see how their trading volume changes over time. This program uses [`coinbase-api`](https://www.npmjs.com/package/coinbase-api), the Coinbase TypeScript SDK from [Siebly](https://siebly.io/), to read public Spot data without an API key.

## Install the Coinbase TypeScript SDK {#install}

Use Node.js 24 or later.

```sh
npm install coinbase-api
```

Save the [complete program](#complete-program) as `coinbase-volume-api.mts`.

## Get Coinbase 24-hour trading volume {#markets}

```sh
node coinbase-volume-api.mts markets --limit 20 --format table
node coinbase-volume-api.mts markets --min-volume 1000000 --limit 50 --format csv --out coinbase-volume.csv
```

The `markets` command reads `CBAdvancedTradeClient.getPublicProducts()` and ranks all Coinbase Spot markets quoted in USD by quote volume. It returns 20 markets by default and up to 200 with `--limit`. Ticker data is cached for 10 seconds.

| Field | Meaning |
| --- | --- |
| `baseVolume24h` | Volume over the reported period in the base asset |
| `quoteVolume24h` | Volume over the reported period in USD |
| `sharePercent` | Percentage of the total quote volume across all USD Spot markets read by the program |
| `cumulativeSharePercent` | Combined share of this market and all markets with higher volume |

Markets without a quote volume are excluded from the ranking and counted in the JSON summary by comparing `marketCount` with `marketsWithQuoteVolume`. Coinbase reports an approximate 24-hour USD volume for each product.

## Download historical Coinbase volume {#history}

```sh
node coinbase-volume-api.mts history --assets BTC,ETH,SOL --interval 1d --limit 30 --format csv --out coinbase-daily-volume.csv
node coinbase-volume-api.mts history --assets BTC --interval 4h --limit 48 --format table
```

The program uses `CBAdvancedTradeClient.getPublicProductCandles()` and returns only closed candles. Intervals are `1h`, `4h` and `1d`; the default is `1h`. Request 6 to 90 candles; the default is 48. Pass up to 10 assets, separated by commas. The default assets are BTC, ETH and SOL.

Historical quote volume is an estimate: the program multiplies each candle's base volume by the mean of its high, low and close. Each row also includes cumulative volume, a moving average of base volume and on-balance volume. On-balance volume starts at zero on the first returned candle, then adds the base volume when the close rises and subtracts it when the close falls. The JSON summary reports missing intervals within the returned range and compares average quote volume in the two halves of that range.

## Build a Coinbase volume profile {#profile}

```sh
node coinbase-volume-api.mts profile --assets BTC --interval 1h --limit 48 --bins 12 --format table
```

The profile groups candles by their typical price, which is the mean of the high, low and close. Set `--bins` from 2 to 50; the default is 10. The whole volume of each candle goes into one bin, so this approximates where trading occurred. The JSON output identifies `highestVolumeRange`.

## Detect Coinbase volume spikes {#spikes}

```sh
node coinbase-volume-api.mts spikes --assets BTC,ETH --interval 1h --limit 90 --lookback 20 --multiplier 2
node coinbase-volume-api.mts watch --assets BTC,ETH --interval 1h --every 60 --count 10
```

Each candle is compared only with the candles before it. `--lookback` sets that number of candles, from 2 to 60, and must be smaller than the number of requested candles for `spikes` and `watch`. Both commands use 90 candles by default. `--multiplier` must be greater than 1 and defaults to 2. If the baseline is zero, any positive volume is reported as a spike and `relativeVolume` is `null`.

`watch` polls the same public candles and writes each detected spike once as a JSON line. Its first poll includes spikes already present in the returned history. It polls every 60 seconds by default; set `--every` to 5 to 3,600 seconds and `--count` to the number of polls. Stop it with Ctrl+C.

## Export Coinbase volume and handle errors {#export}

All commands except `watch` support `--format json`, `--format csv` and `--format table`. Add `--out <file>` to save the result. The program refuses to overwrite an existing file. For an empty result, CSV output is empty because there are no rows.

If one asset fails and others succeed, `history`, `profile` and `spikes` return the successful results and exit with code 2. If every asset fails, the program exits with code 1. `watch` reports polling errors on standard error and exits with code 2 if a poll fails for every asset.

## Coinbase Volume API questions {#faq}

### How do I get Coinbase trading volume through the API?

Call CBAdvancedTradeClient.getPublicProducts() for current volume and CBAdvancedTradeClient.getPublicProductCandles() for historical candle volume. Run the markets command to rank markets by 24-hour volume in USD.

### Does the Coinbase volume API need an API key?

No. This program reads public Coinbase Spot market data. It does not access an account or place orders.

### What is the difference between base volume and quote volume?

Base volume counts the cryptocurrency being traded, such as BTC. Quote volume measures the value traded in USD on the markets covered by this program.

### How does the program detect Coinbase volume spikes?

It compares the base volume of each closed candle with the median volume of the preceding candles. By default, a candle is a spike when its volume is at least twice the median of the previous 20 candles.

## Coinbase Volume API program {#complete-program}

<<< @/../examples/coinbase-volume-api.ts

## Related guides {#related}

- [Coinbase Price API](/guides/coinbase-price-api)
- [Coinbase historical data API](/guides/coinbase-historical-data-api)
- [Coinbase order book API](/guides/coinbase-order-book-api)
- [Compare crypto volume across 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-volume-api.html)
- [Siebly crypto exchange SDKs](https://siebly.com/)
