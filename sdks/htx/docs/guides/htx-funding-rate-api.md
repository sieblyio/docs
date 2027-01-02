---
title: "HTX Funding Rate API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Get current and historical HTX perpetual funding rates in TypeScript with @siebly/htx-api. Read annualised rates, estimate funding payments, monitor changes and export CSV or JSON."
faq:
  - q: "How do I get HTX funding rates in TypeScript?"
    a: "Install @siebly/htx-api and call FuturesClient.getLinearSwapFundingRates() for current funding data, or FuturesClient.getLinearSwapHistoricalFundingRate() for historical funding data."
  - q: "Does the HTX funding rate API need an API key?"
    a: "No. This program reads public HTX perpetual market data. It does not access an account or place orders."
  - q: "What does negative HTX funding mean?"
    a: "A negative funding rate means short positions pay long positions. A positive rate means long positions pay short positions."
  - q: "How often does HTX settle funding?"
    a: "The interval varies by contract. The program reads the interval for each contract and converts rates to eight-hour and annualised equivalents."
---

# HTX Funding Rate API in TypeScript and Node.js

The HTX funding rate API provides the rates used to calculate payments between long and short perpetual positions. Use [@siebly/htx-api](https://www.npmjs.com/package/@siebly/htx-api), the HTX TypeScript SDK from [Siebly](https://siebly.io/), to read current and historical rates for USDT-margined linear perpetual swaps without an API key.

## Install and get current HTX funding rates {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/htx-api
```

Save the [complete program](#complete-program) as `htx-funding-rate-api.mts`.

```sh
node htx-funding-rate-api.mts current --assets BTC,ETH,SOL --format table
node htx-funding-rate-api.mts current --assets BTC,ETH,SOL --sort lowest --format csv --out funding.csv
node htx-funding-rate-api.mts current --all --sign negative --sort lowest --limit 20 --format table
```

Pass asset tickers to `--assets`, up to ten at a time. BTC refers to `BTC-USDT`. The default assets are BTC, ETH and SOL. For `current` and `watch`, use `--all` instead to scan every contract with funding data in the selected market.

HTX funding rates come from `getLinearSwapFundingRates()`. The program joins them with `getLinearSwapContractInfo()` to obtain each contract settlement period. Historical rows use the realised rate when one is available.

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

## Download HTX funding rate history {#history}

```sh
node htx-funding-rate-api.mts history --assets BTC --days 30 --format csv --out btc-funding.csv
node htx-funding-rate-api.mts history --assets BTC,ETH --from 2026-12-01 --to 2026-12-08 --format json
```

The default range is the previous seven days. Request up to 30 days, or use `--from` and `--to`. Dates without a time mean midnight UTC. Timestamps must include `Z` or a UTC offset. The program sorts records from oldest to newest and removes duplicate timestamps. It follows additional pages when needed.

If a page limit is reached or a record is invalid, `complete` is `false`, a warning is written to standard error and the program exits with code 2. Reduce the time range if this happens. Exchanges may retain only a limited period of historical data, so compare the first and last returned timestamps with your requested range.

## Analyse HTX funding rate statistics {#stats}

```sh
node htx-funding-rate-api.mts stats --assets BTC,ETH --days 30 --group day
node htx-funding-rate-api.mts stats --assets BTC --days 30 --group month --format csv --out monthly-funding.csv
```

JSON output includes cumulative, mean, median, minimum and maximum funding, the number of positive and negative records, and the number of sign changes. It also groups cumulative funding by UTC day or month. CSV and table output contain the grouped rows.

## Estimate HTX funding payments {#estimate}

```sh
node htx-funding-rate-api.mts estimate --assets BTC --notional 10000 --side long --days 7
node htx-funding-rate-api.mts estimate --assets BTC,ETH --notional 10000 --side short --days 30 --format table
```

`--notional` is a fixed position value in the contract settlement currency. Positive results are payments received; negative results are payments made. The program applies the current rate to one funding interval and to one day, and applies historical rates to the same fixed position value. Actual payments can differ because funding rates and position values change.

## Monitor HTX funding rates and set alerts {#watch}

```sh
node htx-funding-rate-api.mts watch --assets BTC,ETH --above 20 --below -10 --interval 60 --count 10
node htx-funding-rate-api.mts watch --assets BTC --interval 60 --count 60 --out funding-watch.jsonl
```

`watch` writes a JSON line for each snapshot. Thresholds are annualised percentages. An alert is written when a rate goes above `--above` or below `--below`, including when the first snapshot already meets the condition. The same alert is written again only after the condition clears and recurs. A `sign-change` event records a change between positive and negative funding. Alerts cover all returned markets, even when display filters hide some rows.

Set `--interval` to at least 10 seconds. Press Ctrl+C to stop. With `--out`, snapshots and alerts are saved to a new file.

## Serve HTX funding data over HTTP {#serve}

```sh
node htx-funding-rate-api.mts serve --port 8787 --seconds 600
```

In another terminal:

```sh
curl "http://localhost:8787/funding?assets=BTC,ETH&sort=highest"
curl "http://localhost:8787/funding?assets=all&sign=negative"
curl "http://localhost:8787/history?assets=BTC&days=7"
```

The server listens only on the local computer and caches each response for 15 seconds. It accepts up to four different requests at a time and stops after the duration set by `--seconds`.

## Export HTX funding data {#export}

For commands other than `watch` and `serve`, `--format` accepts `json`, `csv` or `table`. Add `--out` to save the result. If you specify `table` with `--out`, the file contains JSON. Output files are created only if they do not already exist; create parent directories beforehand.

## HTX Funding Rate API questions {#faq}

### How do I get HTX funding rates in TypeScript?

Install @siebly/htx-api and call FuturesClient.getLinearSwapFundingRates() for current funding data, or FuturesClient.getLinearSwapHistoricalFundingRate() for historical funding data.

### Does the HTX funding rate API need an API key?

No. This program reads public HTX perpetual market data. It does not access an account or place orders.

### What does negative HTX funding mean?

A negative funding rate means short positions pay long positions. A positive rate means long positions pay short positions.

### How often does HTX settle funding?

The interval varies by contract. The program reads the interval for each contract and converts rates to eight-hour and annualised equivalents.

## HTX Funding Rate API program {#complete-program}

<<< @/../examples/htx-funding-rate-api.ts

## More HTX API guides {#related}

- [HTX Futures API](/guides/htx-futures-api)
- [HTX historical data API](/guides/htx-historical-data-api)
- [HTX Order Book API](/guides/htx-order-book-api)
- [Compare crypto funding rates across 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-funding-rate-api.html)
- [Hyperliquid Funding Rate API](https://docs.siebly.com/hyperliquid/guides/hyperliquid-funding-rate-api.html)
- [Siebly crypto exchange SDKs](https://siebly.io/)

See [HTX Open Interest API](/guides/htx-open-interest-api) to read current and historical open interest across HTX perpetual and futures markets.
