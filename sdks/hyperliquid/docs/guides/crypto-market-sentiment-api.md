---
title: "Crypto Market Sentiment API in TypeScript for 10 Exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Build a crypto market sentiment API in TypeScript without an API key. Calculate a transparent 0 to 100 sentiment score from Hyperliquid and nine other exchanges, add Hyperliquid funding data and track changes over time."
faq:
  - q: "How do I get crypto market sentiment in TypeScript?"
    a: "Use the Siebly SDKs to read public ticker data, calculate a score from each asset's 24-hour price change and its position within the 24-hour range, and combine the results across exchanges."
  - q: "Is this the same as the Crypto Fear and Greed Index?"
    a: "No. This guide calculates its own transparent score from exchange market data. It does not retrieve or reproduce the Crypto Fear and Greed Index, and it does not analyse social media or news."
  - q: "Does a crypto market sentiment API need an API key?"
    a: "No. All requests in this guide are public and read-only. You do not need exchange API keys or a wallet private key."
  - q: "What does a crypto sentiment score of 50 mean?"
    a: "A score near 50 is neutral. Scores below 40 are negative, and scores above 60 are positive. The scale runs from 0 to 100."
  - q: "How does Hyperliquid funding relate to market sentiment?"
    a: "Positive Hyperliquid funding means long positions pay short positions. Negative funding means short positions pay long positions. The program reports funding separately from the price sentiment score."
---

# Crypto Market Sentiment API in TypeScript for 10 Exchanges {#crypto-market-sentiment-api}

A crypto market sentiment API helps an application show whether prices are broadly rising or falling and whether exchanges agree. In this guide, you build one in TypeScript with the open-source [Siebly SDKs](https://siebly.io/). The [complete program](#complete-program) calculates a score from 0 to 100 for each asset, each exchange and the whole basket, adds Hyperliquid perpetual funding data, and serves the result as JSON.

Unlike a fixed third-party index, every part of this score is visible in the code. You choose the assets and exchanges, and you can adjust the weights for your application.

## Install the crypto market sentiment SDKs {#install}

Use Node.js 24 or later, which runs TypeScript files directly:

```sh
mkdir crypto-market-sentiment
cd crypto-market-sentiment
npm init -y
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `crypto-market-sentiment-api.mts` and run it:

```sh
node crypto-market-sentiment-api.mts
```

By default, the program reads BTC, ETH, SOL, XRP, DOGE and HYPE from all 10 exchanges.

## Crypto sentiment data from 10 exchanges {#exchanges}

| Exchange | SDK | Market | Data used |
| --- | --- | --- | --- |
| Hyperliquid | [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) | USDC perpetuals | `getPerpAssetContexts()` for prices, funding and open interest |
| Binance | [`binance`](https://www.npmjs.com/package/binance) | USDT Spot | `get24hrChangeStatistics()` |
| Bybit | [`bybit-api`](https://www.npmjs.com/package/bybit-api) | USDT Spot | `getTickers()` |
| OKX | [`okx-api`](https://www.npmjs.com/package/okx-api) | USDT Spot | `getTickers()` |
| Bitget | [`bitget-api`](https://www.npmjs.com/package/bitget-api) | USDT Spot | `getSpotTicker()` |
| KuCoin | [`kucoin-api`](https://www.npmjs.com/package/kucoin-api) | USDT Spot | `getTickers()` |
| Gate.io | [`gateio-api`](https://www.npmjs.com/package/gateio-api) | USDT Spot | `getSpotTicker()` |
| Coinbase | [`coinbase-api`](https://www.npmjs.com/package/coinbase-api) | USD Spot | `getPublicProducts()` |
| Kraken | [`@siebly/kraken-api`](https://www.npmjs.com/package/@siebly/kraken-api) | USD Spot | `getTicker()` and hourly `getCandles()` |
| HTX | [`@siebly/htx-api`](https://www.npmjs.com/package/@siebly/htx-api) | USDT Spot | `getTickers()` and `get24hMarketSummary()` |

Most exchanges return all requested assets in one ticker request. Hyperliquid supplies the price from 24 hours ago in `prevDayPx`. The Kraken Spot ticker reports the opening price at the start of the current UTC day, so the program instead uses the opening price of the hourly Kraken candle nearest to 24 hours ago. That reference point can differ from an exact 24-hour window by up to 30 minutes under normal conditions, and the program rejects candles more than an hour away.

The Hyperliquid source is a perpetual market, while the other nine sources are Spot markets. Each reading records its `market`, `quote` currency and exchange `symbol` so your application can show that distinction.

## How crypto market sentiment is calculated {#calculation}

For every asset on every exchange, the program calculates two components:

1. **Momentum**, weighted at 80%. A change of 0% gives 50 points. The component rises to 100 at a gain of 5% or more and falls to 0 at a loss of 5% or more.
2. **Range position**, weighted at 20%. This is the current price relative to the 24-hour low and high, limited to the range from 0 to 1. A price at the low gives 0 points and a price at the high gives 100.

If the 24-hour range is unavailable or the high equals the low, the score uses momentum alone. Hyperliquid and the Hyperliquid Testnet data used here do not include a separate 24-hour high and low, so their scores are based on momentum.

The program then takes the median score and the median price change across the exchanges that returned each asset. The overall score is the average of the asset scores, giving every available asset equal weight. Each entry in `exchanges` averages that exchange's own asset scores.

| Score | Sentiment |
| --- | --- |
| Below 20 | Strongly negative |
| 20 to below 40 | Negative |
| 40 to 60 | Neutral |
| Above 60 to 80 | Positive |
| Above 80 | Strongly positive |

A change greater than 0.25% counts as rising, and a change below -0.25% counts as falling. Changes between those thresholds are neutral. In `assets`, the rising, falling and neutral counts describe exchanges. In `overall`, they describe assets. Check these counts alongside the score: two baskets can have the same average score even when their assets moved very differently.

The weights and thresholds are illustrative settings defined by this example. Change them in the `reading()`, `label()` and `summarise()` functions if your application needs a different definition, and keep the same settings when comparing saved results.

## Read Hyperliquid funding and open interest {#hyperliquid}

The program makes a separate public request to the [Hyperliquid API](https://docs.siebly.com/hyperliquid/) with `getPerpAssetContexts()`. Even if you select only other exchanges with `--exchanges`, the result includes this Hyperliquid context.

| Field in `hyperliquid.markets` | Meaning |
| --- | --- |
| `hourlyFunding` | Current Hyperliquid hourly funding rate, expressed as a fraction. For example, `0.0000125` is 0.00125%. |
| `premium` | Hyperliquid premium value for the perpetual market, or `null` if unavailable. |
| `openInterestValue` | Open interest multiplied by the mark price. |
| `fundingDirection` | Positive, negative, zero or unavailable. |

Funding is reported alongside the sentiment score and does not change it. This keeps the price calculation consistent across exchanges and lets you see when perpetual positioning differs from Spot price movement. See the [Hyperliquid funding rate API](/guides/hyperliquid-funding-rate-api) for historical funding.

## Choose assets and exchanges {#options}

```sh
node crypto-market-sentiment-api.mts --assets BTC,ETH,SOL
node crypto-market-sentiment-api.mts --assets BTC,HYPE --exchanges hyperliquid,binance,htx
node crypto-market-sentiment-api.mts --testnet --assets BTC,ETH
```

| Option | Default | Description |
| --- | --- | --- |
| `--assets` | `BTC,ETH,SOL,XRP,DOGE,HYPE` | Up to 10 comma-separated asset tickers. |
| `--exchanges` | All 10 | Comma-separated exchange names in lower case: `hyperliquid`, `binance`, `bybit`, `okx`, `bitget`, `kucoin`, `gateio`, `coinbase`, `kraken` and `htx`. |
| `--out` | None | Save the complete result as a JSON file. |
| `--csv` | None | Export individual exchange readings as CSV. |
| `--compare` | None | Compare the current result with a previously saved JSON file. |
| `--serve` | Off | Serve the result from a local HTTP endpoint. |
| `--port` | `8080` | Port for the local server. |
| `--testnet` | Off | Read Hyperliquid Testnet only. |

## Track crypto sentiment changes over time {#history}

```sh
node crypto-market-sentiment-api.mts --out sentiment-morning.json --csv sentiment-morning.csv
node crypto-market-sentiment-api.mts --compare sentiment-morning.json --out sentiment-afternoon.json
```

The second result contains `differences`, with the change in the overall score and in each asset's score. Both runs must use the same assets, exchanges and network. Save each new result to a separate filename to retain a history of snapshots.

## Serve the crypto market sentiment API {#serve}

```sh
node crypto-market-sentiment-api.mts --serve --port 8080
curl http://127.0.0.1:8080/sentiment
```

The server listens only on `127.0.0.1`. It caches each snapshot for 30 seconds and shares a single collection request between concurrent clients. Add your own access controls and rate limits before exposing the endpoint through a public service.

## Handle missing crypto market data {#errors}

The exchanges are queried in parallel. If one exchange fails or does not list an asset, the program continues with the available data. It sets `partial` to `true` and lists missing readings in `issues`. A separate Hyperliquid funding failure is also listed there. If no valid price readings remain, the score is `null`, the command exits with an error status, and the HTTP endpoint returns 503.

Sentiment scores calculated from different sets of available markets are not fully comparable. Review `issues` before storing or displaying a partial snapshot. This score describes recent market behaviour and is intended for monitoring and analytics.

If you extend the program to read private account data, use API keys with the minimum permissions required and enable strict IP whitelists.

## Frequently asked questions {#faq}

### How do I get crypto market sentiment in TypeScript?

Use the Siebly SDKs to read public ticker data, calculate a score from each asset's 24-hour price change and its position within the 24-hour range, and combine the results across exchanges.

### Is this the same as the Crypto Fear and Greed Index?

No. This guide calculates its own transparent score from exchange market data. It does not retrieve or reproduce the Crypto Fear and Greed Index, and it does not analyse social media or news.

### Does a crypto market sentiment API need an API key?

No. All requests in this guide are public and read-only. You do not need exchange API keys or a wallet private key.

### What does a crypto sentiment score of 50 mean?

A score near 50 is neutral. Scores below 40 are negative, and scores above 60 are positive. The scale runs from 0 to 100.

### How does Hyperliquid funding relate to market sentiment?

Positive Hyperliquid funding means long positions pay short positions. Negative funding means short positions pay long positions. The program reports funding separately from the price sentiment score.

## Complete crypto market sentiment API program {#complete-program}

<<< @/../examples/crypto-market-sentiment-api.ts

## Related guides {#related}

- [Crypto heatmap API](/guides/crypto-heatmap-api): visualise price changes across crypto markets.
- [Crypto price API](/guides/crypto-price-api): get current prices from ten exchanges.
- [Hyperliquid funding rate API](/guides/hyperliquid-funding-rate-api): read current and historical Hyperliquid funding.
- [Crypto volatility API](/guides/crypto-volatility-api): measure price volatility.
- [Long/short ratio API](https://docs.siebly.com/binance/guides/crypto-long-short-ratio-api.html): read trader positioning data.
- [Siebly exchange SDKs](https://siebly.com/): explore all ten TypeScript SDKs.
- [Crypto news API](/guides/crypto-news-api): collect exchange announcements and market events as JSON or RSS.
