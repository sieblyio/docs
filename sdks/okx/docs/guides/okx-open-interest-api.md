---
title: "OKX Open Interest API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Get current and historical OKX open interest in TypeScript with okx-api. Rank perpetual, futures and options markets, download paginated history, join long/short ratios and export CSV."
faq:
  - q: "How do I get OKX open interest in TypeScript?"
    a: "Install okx-api and call RestClient.getOpenInterest() for current open interest, or RestClient.getOpenInterestHistory() for historical contract data."
  - q: "Does the OKX open interest API need an API key?"
    a: "No. The open interest, volume and long/short ratio endpoints used in this guide provide public market data."
  - q: "What is the difference between oi, oiCcy and oiUsd on OKX?"
    a: "oi is open interest in contracts, oiCcy is open interest expressed in the underlying currency, and oiUsd is its value in US dollars."
  - q: "Can I export historical OKX open interest to CSV?"
    a: "Yes. The history command downloads a time range across multiple pages and writes CSV when you use --format csv."
---

# OKX Open Interest API in TypeScript and Node.js

Use the **OKX open interest API** to see how many derivative positions remain open. With [okx-api](https://www.npmjs.com/package/okx-api), the OKX TypeScript SDK from [Siebly](https://siebly.io/), you can read current and historical open interest for perpetual swaps and futures, and current open interest for options. The [complete program](#complete-program) ranks markets by dollar value, paginates through history, joins long/short account ratios, monitors changes and exports JSON or CSV.

## Install and get current OKX open interest {#install}

Use Node.js 24 or later.

```sh
mkdir okx-open-interest
cd okx-open-interest
npm init -y
npm pkg set type=module
npm install okx-api
```

Save the following as `open-interest.ts`:

```typescript
import { RestClient } from 'okx-api';

const client = new RestClient();

const current = await client.getOpenInterest({
  instType: 'SWAP',
  instId: 'BTC-USDT-SWAP',
});
const history = await client.getOpenInterestHistory({
  instId: 'BTC-USDT-SWAP',
  period: '1H',
  limit: '24',
});

for (const market of current) {
  console.log({
    instrument: market.instId,
    contracts: market.oi,
    currency: market.oiCcy,
    usd: market.oiUsd,
  });
}
for (const [timestamp, contracts, currency, usd] of history) {
  console.log({
    time: new Date(Number(timestamp)).toISOString(),
    contracts,
    currency,
    usd,
  });
}
```

```sh
node open-interest.ts
```

Historical rows arrive newest first. Each current record includes the timestamp reported by OKX.

## OKX open interest fields and units {#fields}

| Field | Meaning |
| --- | --- |
| `oi` | Open interest in contracts |
| `oiCcy` | Open interest in the underlying currency |
| `oiUsd` | Open interest value in US dollars |
| `ts` | Timestamp in Unix milliseconds |

Historical contract rows are arrays in the order `[timestamp, oi, oiCcy, oiUsd]`. Contracts for different instruments can have different sizes. Compare dollar values, or group instruments by underlying currency, instead of adding contract counts across unrelated markets.

Open interest counts positions that remain open. Trading volume counts trades during a period. Dollar open interest can change when the market price changes even if the number of open contracts stays the same.

## Rank OKX perpetual, futures and options open interest {#current}

Copy the [complete program](#complete-program) into `okx-open-interest-api.ts`.

```sh
node okx-open-interest-api.ts current --symbols BTC-USDT-SWAP,ETH-USDT-SWAP,BTC-USD-SWAP
node okx-open-interest-api.ts current --type FUTURES --family BTC-USD --format csv --out btc-futures.csv
node okx-open-interest-api.ts current --type OPTION --family BTC-USD --top 10
node okx-open-interest-api.ts current --all --top 20 --format json
```

Results are sorted by dollar open interest, highest first. Use `--symbols` for up to 20 instrument IDs, `--family` for one instrument family, or `--all` for every instrument of the selected type. `--top` limits the number of results after sorting. If a requested symbol is missing from the response, the program reports an error.

Add `--demo` to use the SDK's demo trading configuration.

## Download historical OKX open interest {#history}

```sh
node okx-open-interest-api.ts history BTC-USDT-SWAP --period 1H --days 6 --format csv --out btc-open-interest.csv
node okx-open-interest-api.ts history ETH-USD-SWAP --period 1D --days 14 --format json --out eth-open-interest.json
```

Supported periods are `5m`, `15m`, `30m`, `1H`, `4H` and `1D`. The default is `1H` over the last two days. Before downloading, the program checks that the instrument belongs to the selected type. Add `--type FUTURES` and use a futures instrument ID to read a dated contract.

The program requests up to 100 points per page. After a full page, it requests data earlier than the oldest timestamp received. It removes duplicate timestamps, filters points to the requested range and sorts the result from oldest to newest. Availability depends on the historical data retained by OKX.

To specify an exact range:

```sh
node okx-open-interest-api.ts history BTC-USDT-SWAP --period 15m --start 2026-12-01T00:00:00Z --end 2026-12-02T00:00:00Z --format json
```

Dates without a time are interpreted as UTC. Date and time values must include `Z` or a UTC offset. Unix milliseconds are also accepted.

## Join OKX open interest with long/short ratios {#ratios}

The history command calls `getLongShortContractRatio()` for the same instrument and period. It matches each ratio to open interest by timestamp. When no ratio exists for a point, `longShortRatio` is empty. Skip the additional requests with `--no-ratios`:

```sh
node okx-open-interest-api.ts history SOL-USDT-SWAP --days 3 --no-ratios --format csv --out sol-open-interest.csv
```

The JSON report includes minimum, maximum and average contract open interest, the change across the returned range, and missing intervals. Interval changes use contract counts. If the previous interval is missing, the change is empty; if the previous value is zero, the percentage change is empty.

## Get OKX open interest and volume for a currency {#currency}

```sh
node okx-open-interest-api.ts currency BTC --period 1H --days 1 --format csv --out btc-currency.csv
```

This command uses `getContractsOpenInterestAndVolume()` to read aggregate contract data for a currency. Both `openInterestUsd` and `volumeUsd` are expressed in US dollars. Currency history supports `5m`, `1H` and `1D` and returns the data from a single API request for the selected time range.

## Monitor OKX open interest changes {#monitor}

```sh
node okx-open-interest-api.ts monitor --symbols BTC-USDT-SWAP,ETH-USDT-SWAP --count 10 --every 60 --threshold 2 --out open-interest-monitor.ndjson
```

Each line of the output file contains one reading. The monitor compares contract open interest with the first reading for each instrument and sets `alert` when the absolute percentage change reaches `--threshold`. Instruments that disappear after the first reading are listed under `missing`.

`--count` accepts 1 to 1,000 readings and `--every` accepts 5 to 86,400 seconds. The monitor and other file exports refuse to overwrite an existing file.

All examples are read-only. If you add authenticated requests to your application, use strict IP whitelists and the minimum API key permissions required.

## Frequently asked questions {#faq}

### How do I get OKX open interest in TypeScript?

Install `okx-api` and call `RestClient.getOpenInterest()` for current open interest, or `RestClient.getOpenInterestHistory()` for historical contract data.

### Does the OKX open interest API need an API key?

No. The open interest, volume and long/short ratio endpoints used in this guide provide public market data.

### What is the difference between oi, oiCcy and oiUsd on OKX?

`oi` is open interest in contracts, `oiCcy` is open interest expressed in the underlying currency, and `oiUsd` is its value in US dollars.

### Can I export historical OKX open interest to CSV?

Yes. The history command downloads a time range across multiple pages and writes CSV when you use `--format csv`.

## Complete OKX open interest program {#complete-program}

<<< @/../examples/okx-open-interest-api.ts

## Related OKX API guides {#related}

- [OKX Funding Rate API](/guides/okx-funding-rate-api)
- [OKX Futures API](/guides/okx-futures-api)
- [OKX Options API](/guides/okx-options-api)
- [OKX Historical Data API](/guides/okx-historical-data-api)
- [Hyperliquid Open Interest API](https://docs.siebly.com/hyperliquid/guides/hyperliquid-open-interest-api.html)
- [Siebly crypto exchange SDKs](https://siebly.com/)
