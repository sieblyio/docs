---
title: "HTX Open Interest API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Get current and historical HTX open interest with TypeScript. Read USDT-margined and coin-margined perpetuals and futures, compare snapshots, monitor changes and export CSV."
faq:
  - q: "How do I get HTX open interest from the API?"
    a: "Install @siebly/htx-api and call FuturesClient.getLinearSwapOpenInterest() with a contract such as BTC-USDT. The response includes open interest in contracts and in the underlying cryptocurrency."
  - q: "Do I need an HTX API key to read open interest?"
    a: "No. The current and historical open interest endpoints used in this guide are public."
  - q: "Which intervals are available for historical HTX open interest?"
    a: "The historical endpoints support 60min, 4hour, 12hour and 1day. The example requests between 1 and 200 points."
  - q: "What is the difference between open interest and trading volume?"
    a: "Open interest is the number of outstanding contracts. Trading volume counts the contracts traded during a period. The current HTX response includes both open interest and trading activity over the previous 24 hours."
---

# HTX Open Interest API in TypeScript and Node.js

Use the **HTX open interest API** to see how many perpetual and futures contracts remain open. With [@siebly/htx-api](https://www.npmjs.com/package/@siebly/htx-api), the HTX TypeScript SDK from [Siebly](https://siebly.io/), you can read current and historical open interest for USDT-margined and coin-margined contracts. The program in this guide also compares saved snapshots, records changes and exports CSV.

## Install and get current HTX open interest {#install}

Use Node.js 24 or later.

```sh
mkdir htx-open-interest
cd htx-open-interest
npm init -y
npm pkg set type=module
npm install @siebly/htx-api
```

Save the following as `open-interest.ts`:

```typescript
import { FuturesClient } from '@siebly/htx-api';

const client = new FuturesClient();
const response = await client.getLinearSwapOpenInterest({
  contract_code: 'BTC-USDT',
});

if (response.status !== 'ok') throw new Error(response.msg ?? 'HTX request failed');
for (const row of response.data) {
  console.log({
    contract: row.contract_code,
    openInterestContracts: row.volume,
    openInterestCoins: row.amount,
    reportedValue: row.value,
    contractsTraded24h: row.trade_volume,
  });
}
```

```sh
node open-interest.ts
```

These requests need no credentials. If you add account data or trading to your application, use an API key with a strict IP whitelist and the minimum permissions required. Keep the key and secret on your server.

## HTX open interest endpoints and units {#fields}

| Market | Value for `--market` | Current data | Historical data |
| --- | --- | --- | --- |
| USDT-margined perpetuals | `linear` | `getLinearSwapOpenInterest()` | `getLinearSwapHistoricalOpenInterest()` |
| USDT-margined delivery futures | `linear-futures` | `getLinearSwapOpenInterest()` with `business_type: 'futures'` | `getLinearSwapHistoricalOpenInterest()` |
| Coin-margined perpetuals | `coin-perpetual` | `getCoinMPerpOpenInterest()` | `getCoinMPerpHistoricalOpenInterest()` |
| Coin-margined delivery futures | `coin-futures` | `getCoinMDeliveryOpenInterest()` | `getCoinMDeliveryHistoricalOpenInterest()` |

The complete program converts the current response into these fields:

| Field | HTX field | Meaning |
| --- | --- | --- |
| `contracts` | `volume` | Open interest measured in contracts |
| `coins` | `amount` | Open interest measured in the underlying cryptocurrency |
| `reportedValue` | `value` | Open interest value returned by HTX; empty for coin-margined markets, which do not return this field |
| `contractsTraded24h` | `trade_volume` | Contracts traded over 24 hours |
| `coinsTraded24h` | `trade_amount` | Underlying cryptocurrency traded over 24 hours |
| `turnover24h` | `trade_turnover` | Trading turnover over 24 hours, as reported by HTX |

Contract sizes differ between markets. Compare the same contract over time, or compare coin amounts for the same underlying asset, rather than treating contract counts from different assets as equivalent.

## List open interest across HTX markets {#current}

Copy the [complete program](#complete-program) into `htx-open-interest-api.ts`.

```sh
node htx-open-interest-api.ts current --contract BTC-USDT
node htx-open-interest-api.ts current --market coin-perpetual --asset BTC
node htx-open-interest-api.ts current --market linear-futures --asset ETH
node htx-open-interest-api.ts current --market coin-futures --asset BTC --sort contract
node htx-open-interest-api.ts current --market all --asset BTC --format csv --out btc-open-interest.csv
node htx-open-interest-api.ts current --market linear --limit 20
```

The default market is `linear`. Without an asset or contract filter, the program returns every contract in that market. `--market all` reads all four market groups sequentially. If any request fails, the command exits with an error instead of writing a partial result.

Results are sorted by the number of open contracts by default. Use `--sort coins` to sort by the underlying amount, or `--sort contract` to sort by market and contract name. `--limit` returns only the first rows after sorting. File exports never overwrite an existing file.

## Download historical HTX open interest {#history}

```sh
node htx-open-interest-api.ts history --contract BTC-USDT --period 60min --limit 24
node htx-open-interest-api.ts history --market coin-perpetual --contract BTC-USD --period 4hour --unit coins
node htx-open-interest-api.ts history --market linear-futures --asset BTC --contract-type quarter --period 1day --limit 30
node htx-open-interest-api.ts history --market coin-futures --asset BTC --contract-type this_week --period 12hour --format csv --out btc-futures-history.csv
```

Historical values are measured in contracts by default. Add `--unit coins` to request the underlying cryptocurrency; these options set HTX's `amount_type` to `1` and `2` respectively. Each row records its unit.

For delivery futures, select the asset and a relative contract type: `this_week`, `next_week`, `quarter` or `next_quarter`. For USDT-margined delivery futures, the program uses the asset's USDT pair.

The program removes duplicate timestamps and sorts the history from oldest to newest. Every point includes its change and percentage change from the previous point. JSON output also contains a summary with the change across the returned period and the minimum and maximum values. Percentage changes are empty when the earlier value is zero. This program requests no more than 200 points at a time.

## Compare saved HTX open interest snapshots {#compare}

```sh
node htx-open-interest-api.ts current --market all --asset BTC --out before.json
# Run the next command later, using the same filters
node htx-open-interest-api.ts current --market all --asset BTC --out after.json
node htx-open-interest-api.ts compare before.json after.json --format csv
```

Comparison reads local files and makes no network requests. It matches contracts by market and contract code and calculates changes in the number of open contracts. A newly listed contract is marked `added`, and a contract that is no longer returned, such as an expired futures contract, is marked `removed`.

Both snapshots must use the same filters. Save snapshots without `--limit` if you intend to compare them, because the contracts included in a limited list can change between readings.

## Monitor HTX open interest {#monitor}

```sh
node htx-open-interest-api.ts monitor --market all --asset BTC --count 10 --every 60 --out open-interest.ndjson
```

The monitor writes one JSON object per line. Each object contains the current snapshot and the changes since the previous reading. `--count` accepts 1 to 1,000 readings and defaults to 10. `--every` is the number of seconds between readings, from 5 to 86,400, and defaults to 60. Press Ctrl+C to stop. If a request fails, the monitor exits with an error and keeps any earlier readings.

The published HTX SDK connects to HTX production services. All commands in this guide are read-only.

## Frequently asked questions {#faq}

### How do I get HTX open interest from the API?

Install `@siebly/htx-api` and call `FuturesClient.getLinearSwapOpenInterest()` with a contract such as `BTC-USDT`. The response includes open interest in contracts and in the underlying cryptocurrency.

### Do I need an HTX API key to read open interest?

No. The current and historical open interest endpoints used in this guide are public.

### Which intervals are available for historical HTX open interest?

The historical endpoints support `60min`, `4hour`, `12hour` and `1day`. The example requests between 1 and 200 points.

### What is the difference between open interest and trading volume?

Open interest is the number of outstanding contracts. Trading volume counts the contracts traded during a period. The current HTX response includes both open interest and trading activity over the previous 24 hours.

## Complete HTX open interest program {#complete-program}

<<< @/../examples/htx-open-interest-api.ts

## Related HTX API guides {#related}

- [HTX Futures API](/guides/htx-futures-api)
- [HTX Funding Rate API](/guides/htx-funding-rate-api)
- [HTX Historical Data API](/guides/htx-historical-data-api)
- [HTX Volume API](/guides/htx-volume-api)
- [OKX Open Interest API](https://docs.siebly.com/okx/guides/okx-open-interest-api.html)
- [Hyperliquid API with Docker](https://docs.siebly.com/hyperliquid/guides/hyperliquid-docker.html)
- [Siebly crypto exchange SDKs](https://siebly.com/)
