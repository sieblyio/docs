---
title: "Coinbase Funding Rate API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Get current and historical Coinbase perpetual funding rates in TypeScript with coinbase-api. Read annualised rates, estimate funding payments, monitor changes and export CSV or JSON."
faq:
  - q: "How do I get Coinbase funding rates in TypeScript?"
    a: "Install coinbase-api and call CBAdvancedTradeGlobalClient.getFundingRateHistory() for current funding data, or CBAdvancedTradeGlobalClient.getFundingRateHistory() for historical funding data."
  - q: "Does the Coinbase funding rate API need an API key?"
    a: "No. This program reads public Coinbase perpetual market data. It does not access an account or place orders."
  - q: "What does negative Coinbase funding mean?"
    a: "A negative funding rate means short positions pay long positions. A positive rate means long positions pay short positions."
  - q: "How often does Coinbase settle funding?"
    a: "Coinbase Global perpetuals accrue funding continuously. The historical output lists hourly funding."
---

# Coinbase Funding Rate API in TypeScript and Node.js

The Coinbase funding rate API provides the rates used to calculate payments between long and short perpetual positions. Use [coinbase-api](https://www.npmjs.com/package/coinbase-api), the Coinbase TypeScript SDK from [Siebly](https://siebly.io/), to read current and historical rates for Coinbase Global perpetual contracts without an API key.

## Install and get current Coinbase funding rates {#install}

Use Node.js 24 or later.

```sh
npm install coinbase-api
```

Save the [complete program](#complete-program) as `coinbase-funding-rate-api.mts`.

```sh
node coinbase-funding-rate-api.mts current --assets BTC,ETH,SOL --format table
node coinbase-funding-rate-api.mts current --assets BTC,ETH,SOL --sort lowest --format csv --out funding.csv
```

Pass asset tickers to `--assets`, up to ten at a time. BTC refers to `BTC_USDC-PERPETUAL`. The default assets are BTC, ETH and SOL. The program requests data for each selected asset separately.

Coinbase Global perpetuals accrue funding continuously. The current view uses the latest `interest_8h` value from the previous three hours, while historical rows use hourly `interest_1h` values. Because funding is continuous, `nextFundingTime` is `null`. The program prefers the USDC perpetual, such as `BTC_USDC-PERPETUAL`, and otherwise selects another active perpetual for the same asset.

| Field | Meaning |
| --- | --- |
| `fundingRate` | Funding rate as a decimal fraction. A rate of 0.0001 is 0.01% |
| `fundingPercent` | Funding rate multiplied by 100 |
| `intervalHours` | Hours represented by the funding rate |
| `eightHourPercent` | Equivalent funding percentage over eight hours |
| `annualisedPercent` | Simple annualisation over 365 days, without compounding |
| `nextFundingTime` | Next funding time in UTC, or `null` when unavailable |
| `payer` | `longs`, `shorts` or `neither`, depending on the sign of the rate |

Sort with `--sort absolute`, `highest`, `lowest`, `next` or `symbol`. Absolute, highest and lowest use annualised rates. Filter with `--sign positive` or `--sign negative`, and change the default 20 results with `--limit`. If the interval is unavailable, the normalised rates are `null`.

```text
annualisedPercent = fundingRate * 24 / intervalHours * 365 * 100
```

## Download Coinbase funding rate history {#history}

```sh
node coinbase-funding-rate-api.mts history --assets BTC --days 30 --format csv --out btc-funding.csv
node coinbase-funding-rate-api.mts history --assets BTC,ETH --from 2026-12-01 --to 2026-12-08 --format json
```

The default range is the previous seven days. Request up to 30 days, or use `--from` and `--to`. Dates without a time mean midnight UTC. Timestamps must include `Z` or a UTC offset. The program sorts records from oldest to newest and removes duplicate timestamps.

If a page limit is reached or a record is invalid, `complete` is `false`, a warning is written to standard error and the program exits with code 2. Reduce the time range if this happens. Exchanges may retain only a limited period of historical data, so compare the first and last returned timestamps with your requested range.

## Analyse Coinbase funding rate statistics {#stats}

```sh
node coinbase-funding-rate-api.mts stats --assets BTC,ETH --days 30 --group day
node coinbase-funding-rate-api.mts stats --assets BTC --days 30 --group month --format csv --out monthly-funding.csv
```

JSON output includes cumulative, mean, median, minimum and maximum funding, the number of positive and negative records, and the number of sign changes. It also groups cumulative funding by UTC day or month. CSV and table output contain the grouped rows.

## Estimate Coinbase funding payments {#estimate}

```sh
node coinbase-funding-rate-api.mts estimate --assets BTC --notional 10000 --side long --days 7
node coinbase-funding-rate-api.mts estimate --assets BTC,ETH --notional 10000 --side short --days 30 --format table
```

`--notional` is a fixed position value in the contract settlement currency. Positive results are payments received; negative results are payments made. The program applies the current rate to one funding interval and to one day, and applies historical rates to the same fixed position value. Actual payments can differ because funding rates and position values change. Coinbase daily estimates divide the eight-hour value into three equivalent eight-hour periods.

## Monitor Coinbase funding rates and set alerts {#watch}

```sh
node coinbase-funding-rate-api.mts watch --assets BTC,ETH --above 20 --below -10 --interval 60 --count 10
node coinbase-funding-rate-api.mts watch --assets BTC --interval 60 --count 60 --out funding-watch.jsonl
```

`watch` writes a JSON line for each snapshot. Thresholds are annualised percentages. An alert is written when a rate goes above `--above` or below `--below`, including when the first snapshot already meets the condition. The same alert is written again only after the condition clears and recurs. A `sign-change` event records a change between positive and negative funding. Alerts cover all returned markets, even when display filters hide some rows.

Set `--interval` to at least 10 seconds. Press Ctrl+C to stop. With `--out`, snapshots and alerts are saved to a new file.

## Serve Coinbase funding data over HTTP {#serve}

```sh
node coinbase-funding-rate-api.mts serve --port 8787 --seconds 600
```

In another terminal:

```sh
curl "http://localhost:8787/funding?assets=BTC,ETH&sort=highest"
curl "http://localhost:8787/history?assets=BTC&days=7"
```

The server listens only on the local computer and caches each response for 15 seconds. It accepts up to four different requests at a time and stops after the duration set by `--seconds`.

## Export Coinbase funding data {#export}

For commands other than `watch` and `serve`, `--format` accepts `json`, `csv` or `table`. Add `--out` to save the result. If you specify `table` with `--out`, the file contains JSON. Output files are created only if they do not already exist; create parent directories beforehand.

## Coinbase Funding Rate API questions {#faq}

### How do I get Coinbase funding rates in TypeScript?

Install coinbase-api and call CBAdvancedTradeGlobalClient.getFundingRateHistory() for current funding data, or CBAdvancedTradeGlobalClient.getFundingRateHistory() for historical funding data.

### Does the Coinbase funding rate API need an API key?

No. This program reads public Coinbase perpetual market data. It does not access an account or place orders.

### What does negative Coinbase funding mean?

A negative funding rate means short positions pay long positions. A positive rate means long positions pay short positions.

### How often does Coinbase settle funding?

Coinbase Global perpetuals accrue funding continuously. The historical output lists hourly funding.

## Coinbase Funding Rate API program {#complete-program}

<<< @/../examples/coinbase-funding-rate-api.ts

## More Coinbase API guides {#related}

- [Coinbase Futures API](/guides/coinbase-futures-api)
- [Coinbase historical data API](/guides/coinbase-historical-data-api)
- [Coinbase Order Book API](/guides/coinbase-order-book-api)
- [Compare crypto funding rates across 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-funding-rate-api.html)
- [Hyperliquid Funding Rate API](https://docs.siebly.com/hyperliquid/guides/hyperliquid-funding-rate-api.html)
- [Siebly crypto exchange SDKs](https://siebly.io/)
