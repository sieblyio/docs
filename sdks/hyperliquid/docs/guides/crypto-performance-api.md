---
title: "Crypto Performance API in TypeScript for 10 Exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Calculate historical crypto returns, monthly and weekly performance, year-to-date changes and drawdowns in TypeScript using Hyperliquid, Binance, Bybit, OKX and six other exchanges."
---

# Crypto Performance API in TypeScript for 10 Exchanges

Calculate historical crypto price performance with the [Siebly SDKs](https://siebly.io/). The [complete program](#complete-program) downloads closed daily candles from Hyperliquid and nine other exchanges, calculates returns for each asset, and compares them with Bitcoin or another benchmark on the same exchange. No API keys are required.

## Calculate a Hyperliquid price change {#hyperliquid}

Install the Hyperliquid SDK and use Node.js 24 or later.

```sh
npm install @siebly/hyperliquid-api
```

Save this as `hyperliquid-performance.mts` and run `node hyperliquid-performance.mts`.

```ts
import { RestClient, type GetCandlesRequest } from '@siebly/hyperliquid-api';

const client = new RestClient();
const day = 86_400_000;
const end = Date.UTC(2027, 0, 1);
const start = Date.UTC(2026, 11, 1);

const params: GetCandlesRequest = {
  coin: 'BTC',
  interval: '1d',
  startTime: start - day,
  endTime: end - 1,
};
const candles = await client.getCandles(params);
const first = candles.find((candle) => candle.t === start - day);
const last = candles.find((candle) => candle.t === end - day);
if (!first || !last) throw new Error('Hyperliquid did not return both boundary candles');

const initial = Number(first.c);
const final = Number(last.c);
console.log({ initial, final, returnPercent: (final / initial - 1) * 100 });
```

The starting price is the close of the day before the selected period. For December, that is the close on 30 November UTC.

## Install the SDKs for all 10 exchanges {#install}

```sh
mkdir crypto-performance
cd crypto-performance
npm init -y
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

| Exchange | SDK package | Market used |
| --- | --- | --- |
| Hyperliquid | `@siebly/hyperliquid-api` | USDC perpetual |
| Binance | `binance` | USDT Spot |
| Bybit | `bybit-api` | USDT Spot |
| OKX | `okx-api` | USDT Spot |
| Bitget | `bitget-api` | USDT Spot |
| KuCoin | `kucoin-api` | USDT Spot |
| Gate.io | `gateio-api` | USDT Spot |
| Coinbase | `coinbase-api` | USD Spot |
| Kraken | `@siebly/kraken-api` | USD Spot |
| HTX | `@siebly/htx-api` | USDT perpetual |

On Hyperliquid, you can also pass a HIP-3 market identifier such as `xyz:TSLA`, using the DEX prefix returned by the [HIP-3 API](/guides/hyperliquid-hip3-api). The program preserves the DEX prefix.

## Compare crypto returns across exchanges {#compare}

Save the [complete program](#complete-program) as `crypto-performance-api.mts` and run:

```sh
node crypto-performance-api.mts summary --format table
node crypto-performance-api.mts summary --assets ETH,SOL,HYPE --exchanges hyperliquid --days 365
node crypto-performance-api.mts summary --assets BTC,ETH --start 2026-01-01 --end 2027-01-01 --format csv > annual-returns.csv
```

The default report covers BTC, ETH and SOL on all 10 exchanges for the last 90 closed UTC days, ranked by return. The `--start` date is included and the `--end` date is excluded. The default output is JSON.

## Compare crypto performance with Bitcoin {#benchmark}

Set `--benchmark` to choose the benchmark. If BTC is not selected with the default benchmark, the program downloads BTC separately for the comparison.

- `benchmarkDifferencePoints` is the asset return minus the benchmark return, in percentage points.
- `relativeToBenchmarkPercent` is the change in the ratio between the asset price and the benchmark price: `(1 + asset return) / (1 + benchmark return) - 1`.

Both values use data from the same exchange and the same dates.

## Export daily, weekly and monthly crypto returns {#periods}

```sh
node crypto-performance-api.mts monthly --assets BTC --exchanges hyperliquid,binance --days 365 --format csv
node crypto-performance-api.mts weekly --assets ETH --exchanges coinbase,kraken --days 60 --format table
node crypto-performance-api.mts daily --assets SOL --exchanges bybit --days 30 --out sol-daily.json
node crypto-performance-api.mts summary --start ytd --format table
```

Weeks start on Monday and all periods follow UTC. The first or last period has `partial: true` when the selected range covers only part of that week or month. Each period still calculates its return over the days included in the range.

Use `--start ytd` to begin on 1 January of the year containing the excluded end date. On 1 January UTC, the current year has no closed daily candle, so that command reports an empty range.

| Field | Calculation |
| --- | --- |
| `returnPercent` | Final daily close divided by the initial closing price, minus 1 |
| `annualisedReturnPercent` | The selected return compounded to 365 days; reported only for ranges of at least 30 days |
| `highestPrice`, `lowestPrice` | Highest high and lowest low within the selected candles |
| `maxDrawdown` | Largest decline from a previous peak in daily closing prices, with peak, trough and recovery dates |
| `trailing` | Returns over the last 1, 7, 30, 90 and 365 days, and year to date, when the selected data covers that period |
| `bestDay`, `worstDay` | Largest and smallest daily close-to-close percentage changes |

The results measure changes in market prices. They do not include perpetual funding payments. Maximum drawdown uses daily closes, so prices within a day may have fallen further.

## Handle missing historical crypto prices {#missing}

The program does not fill missing candles. If the closing price at either boundary of a period is missing, that period's return is `null`. Missing dates are listed in `missingDays`. The downloader also requests the day before the selected range, because its close is the initial price. If that day is unavailable, its date appears in `missingDays`.

If any selected exchange fails or returns incomplete data, the program prints the available results and exits with code 2. `--out` writes the output to a new file and refuses to overwrite an existing one.

Hyperliquid retains the most recent 5,000 candles per coin and interval. Kraken Spot returns approximately its most recent 720 candles. The program accepts up to 1,000 days, but older data may be unavailable from an individual exchange. HTX daily candles are assembled from six four-hour candles.

## Serve crypto performance data as a local API {#api}

```sh
node crypto-performance-api.mts serve --assets BTC,ETH --days 90 --port 8787
curl 'http://127.0.0.1:8787/api/performance?exchange=hyperliquid'
curl 'http://127.0.0.1:8787/api/performance/monthly?asset=ETH&format=csv'
```

The server listens on `127.0.0.1` with the assets, exchanges and date range supplied at startup.

| Endpoint | Response |
| --- | --- |
| `GET /api/performance` | Returns, drawdowns and benchmark comparisons |
| `GET /api/performance/monthly` | Monthly returns |
| `GET /api/performance/weekly` | Weekly returns |
| `GET /api/performance/daily` | Daily closes and returns |
| `GET /health` | Server health |

Filter with `exchange` or `asset`, and add `format=csv` to download CSV. The server caches downloaded data for 15 minutes.

## Frequently asked questions {#faq}

### How do I calculate crypto returns with an API?

Download closed daily candles and divide the closing price of the last day by the closing price of the day before the period started. Subtract 1 and multiply by 100 to express the result as a percentage.

### Does the current day affect the calculated return?

No. The default range ends before the current UTC day, so every included candle is closed.

### Why do crypto returns differ between exchanges?

Each exchange has its own trades and quote currency. The Hyperliquid and HTX calculations use perpetual markets, while the other eight use Spot markets.

### Can I compare cryptocurrency performance without an API key?

Yes. All candle requests in this program use public market data.

## Complete crypto performance API program {#complete-program}

<<< @/../examples/crypto-performance-api.ts

## Related guides {#related}

- [Historical crypto data API](/guides/historical-crypto-data-api)
- [Crypto correlation API](/guides/crypto-correlation-api)
- [Crypto volatility API](/guides/crypto-volatility-api)
- [Crypto index API](https://docs.siebly.com/hyperliquid/guides/crypto-index-api.html)
- [Siebly exchange SDKs](https://siebly.com/)
