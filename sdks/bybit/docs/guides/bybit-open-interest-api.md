---
title: "Bybit Open Interest API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Get current and historical Bybit open interest in TypeScript with bybit-api. Read linear and inverse contracts, download paginated history, join long/short ratios, monitor changes and export CSV."
faq:
  - q: "How do I get Bybit open interest in TypeScript?"
    a: "Install bybit-api and call RestClientV5.getTickers() for current open interest, or RestClientV5.getOpenInterest() for historical open interest."
  - q: "Does the Bybit open interest API need an API key?"
    a: "No. Current open interest, historical open interest and long/short ratios used in this guide are public market data."
  - q: "What is the difference between open interest and trading volume on Bybit?"
    a: "Open interest measures the positions that remain open. Trading volume measures the trades executed during a period."
  - q: "Can I download historical Bybit open interest to CSV?"
    a: "Yes. The history command follows pagination cursors and exports the combined history with --format csv --out."
---

# Bybit Open Interest API in TypeScript and Node.js

Use the **Bybit open interest API** to see how many perpetual and futures positions remain open. With [`bybit-api`](https://www.npmjs.com/package/bybit-api), the Bybit TypeScript SDK from [Siebly](https://siebly.io/), you can read current open interest and download historical values for linear and inverse contracts. The [complete program](#complete-program) handles pagination, adds long/short account ratios, monitors changes and exports JSON or CSV.

## Install and get current Bybit open interest {#install}

Use Node.js 24 or later.

```sh
mkdir bybit-open-interest
cd bybit-open-interest
npm init -y
npm pkg set type=module
npm install bybit-api
```

Save the following as `open-interest.ts`:

```typescript
import { RestClientV5 } from 'bybit-api';

const client = new RestClientV5();

const ticker = await client.getTickers({
  category: 'linear',
  symbol: 'BTCUSDT',
});
const history = await client.getOpenInterest({
  category: 'linear',
  symbol: 'BTCUSDT',
  intervalTime: '1h',
  limit: 24,
});

if (ticker.retCode !== 0) throw new Error(ticker.retMsg);
if (history.retCode !== 0) throw new Error(history.retMsg);

for (const market of ticker.result.list) {
  console.log({
    symbol: market.symbol,
    openInterest: market.openInterest,
    openInterestValue: market.openInterestValue,
    singleOpenInterest: market.singleOpenInterest,
  });
}
for (const point of history.result.list) {
  console.log(new Date(Number(point.timestamp)).toISOString(), point.openInterest);
}
```

```sh
node open-interest.ts
```

The ticker response contains current open interest. The history response returns the newest points first. If `nextPageCursor` is present, pass it as `cursor` in the next request to retrieve older points.

## Bybit open interest fields and units {#fields}

| Field | Meaning |
| --- | --- |
| `openInterest` | Current or historical open interest. Linear contracts use base coin units; inverse contracts use the number of contracts |
| `openInterestValue` | Current open interest value returned by the ticker endpoint |
| `singleOpenInterest` | Open interest counted on one side only, when Bybit returns this field |
| `timestamp` | Time of a historical point, in Unix milliseconds |
| `nextPageCursor` | Cursor for the next page of historical data |

Compare historical and current values using the same field. Do not add linear BTC open interest directly to inverse BTCUSD open interest because their units differ. The program labels each contract with its unit and keeps separate reports for linear and inverse markets.

## Read open interest for several Bybit contracts {#current}

Copy the [complete program](#complete-program) into `bybit-open-interest-api.ts`.

```sh
node bybit-open-interest-api.ts current --symbols BTCUSDT,ETHUSDT,SOLUSDT
node bybit-open-interest-api.ts current --category inverse --symbols BTCUSD,ETHUSD --format json
```

The first command reads current data for linear contracts. The second reads inverse contracts. You can request up to 20 symbols; when you request several, the program reads the ticker list for that category once and selects the requested symbols.

## Download historical Bybit open interest {#history}

```sh
node bybit-open-interest-api.ts history BTCUSDT --interval 1h --days 20 --format csv --out btc-open-interest.csv
node bybit-open-interest-api.ts history BTCUSD --category inverse --interval 4h --days 7 --format json --out btc-inverse.json
```

Supported intervals are `5min`, `15min`, `30min`, `1h`, `4h` and `1d`. The default is `1h` over the last day. The program requests up to 200 history points per page, follows the returned cursors, removes duplicate timestamps and sorts the results from oldest to newest.

To download an exact time range, use `--start` and `--end`:

```sh
node bybit-open-interest-api.ts history ETHUSDT --interval 15min --start 2026-12-01T00:00:00Z --end 2026-12-03T00:00:00Z --format json
```

Dates without a time are interpreted as UTC. Date and time values must include `Z` or a UTC offset. You can also pass Unix milliseconds.

## Join Bybit open interest with long/short ratios {#ratios}

The history command also calls `getLongShortRatio()` with the same symbol, category and interval. It joins the returned account ratios to open interest by timestamp. In the JSON and program output, `buyRatio` is the proportion of accounts holding net long positions and `sellRatio` is the proportion holding net short positions. CSV exports name these columns `long_ratio` and `short_ratio`.

If no ratio exists for a timestamp, the joined values remain empty. Add `--no-ratios` to skip these requests:

```sh
node bybit-open-interest-api.ts history SOLUSDT --days 7 --no-ratios --format csv --out sol-open-interest.csv
```

## Calculate Bybit open interest changes and find missing intervals {#changes}

For each historical point, the program calculates the change and percentage change from the previous interval. If an interval is missing, it leaves the adjacent change empty rather than comparing non-consecutive periods. A percentage change is also empty when the previous value is zero.

The JSON report includes a `summary` with the minimum, maximum and average open interest, the change across the returned range, and the number of missing intervals between the first and last returned points.

## Monitor Bybit open interest changes {#monitor}

```sh
node bybit-open-interest-api.ts monitor --symbols BTCUSDT,ETHUSDT --count 10 --every 60 --threshold 2 --out open-interest-monitor.ndjson
```

This records ten readings, 60 seconds apart, in a new newline-delimited JSON file. Each reading compares open interest with the first reading for that symbol. The `alert` field becomes true when the absolute percentage change reaches the `--threshold` value, which defaults to 5 percent. If a reading fails, the program records the error and continues with the remaining readings.

## Handle incomplete Bybit history and use Testnet {#errors}

The program retrieves at most 20 pages from each historical endpoint by default. Increase `--max-pages` for longer ranges or shorter intervals. If it reaches that limit, detects a repeated cursor or receives a failed request, it keeps the data already retrieved, lists the problem in `errors`, sets `complete` to false and exits with status 2. A CSV export also prints any errors to standard error.

Output files are never overwritten. Choose a new filename for each export.

Add `--testnet` to any command to read Bybit Testnet:

```sh
node bybit-open-interest-api.ts current BTCUSDT --testnet
```

This program needs no API credentials. If you extend it with private Bybit endpoints, use strict IP whitelists and grant API keys only the minimum permissions required.

## Bybit open interest API questions {#faq}

### How do I get Bybit open interest in TypeScript?

Install `bybit-api` and call `RestClientV5.getTickers()` for current open interest, or `RestClientV5.getOpenInterest()` for historical open interest.

### Does the Bybit open interest API need an API key?

No. Current open interest, historical open interest and long/short ratios used in this guide are public market data.

### What is the difference between open interest and trading volume on Bybit?

Open interest measures the positions that remain open. Trading volume measures the trades executed during a period.

### Can I download historical Bybit open interest to CSV?

Yes. The history command follows pagination cursors and exports the combined history with `--format csv --out`.

## Complete Bybit open interest program {#complete-program}

<<< @/../examples/bybit-open-interest-api.ts

## Related Bybit API guides {#related}

- [Bybit Funding Rate API](/guides/bybit-funding-rate-api)
- [Bybit Futures API](/guides/bybit-futures-api)
- [Bybit historical data API](/guides/bybit-historical-data-api)
- [Compare crypto open interest across 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-open-interest-api.html)
- [Siebly crypto exchange SDKs](https://siebly.com/)
