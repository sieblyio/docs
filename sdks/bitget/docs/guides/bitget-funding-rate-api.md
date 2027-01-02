---
title: "Bitget Funding Rate API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Get current and historical Bitget perpetual funding rates in TypeScript with bitget-api. Read annualised rates, estimate funding payments, monitor changes and export CSV or JSON."
faq:
  - q: "How do I get Bitget funding rates in TypeScript?"
    a: "Install bitget-api and call RestClientV3.getCurrentFundingRate() for current funding data, or RestClientV2.getFuturesHistoricFundingRates() for historical funding data."
  - q: "Does the Bitget funding rate API need an API key?"
    a: "No. This program reads public Bitget perpetual market data. It does not access an account or place orders."
  - q: "What does negative Bitget funding mean?"
    a: "A negative funding rate means short positions pay long positions. A positive rate means long positions pay short positions."
  - q: "How often does Bitget settle funding?"
    a: "The interval varies by contract. The program reads the interval for each contract and converts rates to eight-hour and annualised equivalents."
---

# Bitget Funding Rate API in TypeScript and Node.js

The Bitget funding rate API provides the rates used to calculate payments between long and short perpetual positions. Use [bitget-api](https://www.npmjs.com/package/bitget-api), the Bitget TypeScript SDK from [Siebly](https://siebly.com/), to read current and historical rates for USDT futures perpetual contracts without an API key.

## Install and get current Bitget funding rates {#install}

Use Node.js 24 or later.

```sh
npm install bitget-api
```

Save the [complete program](#complete-program) as `bitget-funding-rate-api.mts`.

```sh
node bitget-funding-rate-api.mts current --assets BTC,ETH,SOL --format table
node bitget-funding-rate-api.mts current --assets BTC,ETH,SOL --sort lowest --format csv --out funding.csv
node bitget-funding-rate-api.mts current --all --sign negative --sort lowest --limit 20 --format table
```

Pass asset tickers to `--assets`, up to ten at a time. BTC refers to `BTCUSDT`. The default assets are BTC, ETH and SOL. For `current` and `watch`, use `--all` instead to scan every contract with funding data in the selected market.

`RestClientV3.getCurrentFundingRate()` returns the rate, funding interval and next update time. History comes from `RestClientV2.getFuturesHistoricFundingRates()`, which uses numbered pages of up to 100 settlements.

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

## Download Bitget funding rate history {#history}

```sh
node bitget-funding-rate-api.mts history --assets BTC --days 30 --format csv --out btc-funding.csv
node bitget-funding-rate-api.mts history --assets BTC,ETH --from 2026-12-01 --to 2026-12-08 --format json
```

The default range is the previous seven days. Request up to 30 days, or use `--from` and `--to`. Dates without a time mean midnight UTC. Timestamps must include `Z` or a UTC offset. The program sorts records from oldest to newest and removes duplicate timestamps. It follows additional pages when needed.

If a page limit is reached or a record is invalid, `complete` is `false`, a warning is written to standard error and the program exits with code 2. Reduce the time range if this happens. Exchanges may retain only a limited period of historical data, so compare the first and last returned timestamps with your requested range.

## Analyse Bitget funding rate statistics {#stats}

```sh
node bitget-funding-rate-api.mts stats --assets BTC,ETH --days 30 --group day
node bitget-funding-rate-api.mts stats --assets BTC --days 30 --group month --format csv --out monthly-funding.csv
```

JSON output includes cumulative, mean, median, minimum and maximum funding, the number of positive and negative records, and the number of sign changes. It also groups cumulative funding by UTC day or month. CSV and table output contain the grouped rows.

## Estimate Bitget funding payments {#estimate}

```sh
node bitget-funding-rate-api.mts estimate --assets BTC --notional 10000 --side long --days 7
node bitget-funding-rate-api.mts estimate --assets BTC,ETH --notional 10000 --side short --days 30 --format table
```

`--notional` is a fixed position value in the contract settlement currency. Positive results are payments received; negative results are payments made. The program applies the current rate to one funding interval and to one day, and applies historical rates to the same fixed position value. Actual payments can differ because funding rates and position values change.

## Monitor Bitget funding rates and set alerts {#watch}

```sh
node bitget-funding-rate-api.mts watch --assets BTC,ETH --above 20 --below -10 --interval 60 --count 10
node bitget-funding-rate-api.mts watch --assets BTC --interval 60 --count 60 --out funding-watch.jsonl
```

`watch` writes a JSON line for each snapshot. Thresholds are annualised percentages. An alert is written when a rate goes above `--above` or below `--below`, including when the first snapshot already meets the condition. The same alert is written again only after the condition clears and recurs. A `sign-change` event records a change between positive and negative funding. Alerts cover all returned markets, even when display filters hide some rows.

Set `--interval` to at least 10 seconds. Press Ctrl+C to stop. With `--out`, snapshots and alerts are saved to a new file.

## Serve Bitget funding data over HTTP {#serve}

```sh
node bitget-funding-rate-api.mts serve --port 8787 --seconds 600
```

In another terminal:

```sh
curl "http://localhost:8787/funding?assets=BTC,ETH&sort=highest"
curl "http://localhost:8787/funding?assets=all&sign=negative"
curl "http://localhost:8787/history?assets=BTC&days=7"
```

The server listens only on the local computer and caches each response for 15 seconds. It accepts up to four different requests at a time and stops after the duration set by `--seconds`.

## Export Bitget funding data {#export}

For commands other than `watch` and `serve`, `--format` accepts `json`, `csv` or `table`. Add `--out` to save the result. If you specify `table` with `--out`, the file contains JSON. Output files are created only if they do not already exist; create parent directories beforehand.

## Bitget Funding Rate API questions {#faq}

### How do I get Bitget funding rates in TypeScript?

Install bitget-api and call RestClientV3.getCurrentFundingRate() for current funding data, or RestClientV2.getFuturesHistoricFundingRates() for historical funding data.

### Does the Bitget funding rate API need an API key?

No. This program reads public Bitget perpetual market data. It does not access an account or place orders.

### What does negative Bitget funding mean?

A negative funding rate means short positions pay long positions. A positive rate means long positions pay short positions.

### How often does Bitget settle funding?

The interval varies by contract. The program reads the interval for each contract and converts rates to eight-hour and annualised equivalents.

## Bitget Funding Rate API program {#complete-program}

<<< @/../examples/bitget-funding-rate-api.ts

## More Bitget API guides {#related}

- [Bitget Futures API](/guides/bitget-futures-api)
- [Bitget historical data API](/guides/bitget-historical-data-api)
- [Bitget Order Book API](/guides/bitget-order-book-api)
- [Compare crypto funding rates across 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-funding-rate-api.html)
- [Hyperliquid Funding Rate API](https://docs.siebly.com/hyperliquid/guides/hyperliquid-funding-rate-api.html)
- [Siebly crypto exchange SDKs](https://siebly.com/)
