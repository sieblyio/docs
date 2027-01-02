---
title: "Hyperliquid Funding Rate API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Get current, predicted and historical Hyperliquid funding rates with the @siebly/hyperliquid-api TypeScript SDK. Export account funding payments and stream live rates."
faq:
  - q: "How often does Hyperliquid pay funding?"
    a: "Hyperliquid pays funding every hour. Positive funding means long positions pay short positions. Negative funding means short positions pay long positions."
  - q: "Does the Hyperliquid funding rate API need an API key?"
    a: "No. Market funding rates and the funding history of a public account address can be read without a private key."
  - q: "How do I download Hyperliquid funding history?"
    a: "Call getFundingHistory() with a coin and millisecond start and end times. Each request returns up to 500 records, so paginate to download longer periods."
---

# Hyperliquid Funding Rate API in TypeScript and Node.js

Use the open-source [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) SDK from [Siebly](https://siebly.io) to read Hyperliquid funding rates in JavaScript or TypeScript. Funding is a periodic payment between long and short perpetual positions. It helps keep perpetual prices close to spot prices. Hyperliquid settles funding every hour.

When the funding rate is positive, longs pay shorts. When it is negative, shorts pay longs. Hyperliquid spot markets have no funding payments.

| Task                                          | Method                                  |
| --------------------------------------------- | --------------------------------------- |
| Get current funding rates for every market    | `getPerpAssetContexts()`                |
| Get predicted funding rates                   | `getPredictedFundingRates()`            |
| Download a market's settled funding history   | `getFundingHistory()`                   |
| Download an account's funding payments        | `getUserFundingHistory()`               |
| Read current positions and cumulative funding | `getPerpAccountSummary()`               |
| Stream live market funding                    | `activeAssetCtx` WebSocket subscription |
| Stream account funding payments               | `userFundings` WebSocket subscription   |

## Install the Hyperliquid SDK {#install}

Use Node.js 22 or later.

```sh
mkdir hyperliquid-funding
cd hyperliquid-funding
npm init -y
npm pkg set type=module
npm install @siebly/hyperliquid-api
npm install --save-dev typescript @types/node
```

Save the [complete program](#complete-program) as `hyperliquid-funding-rate-api.ts` and compile it:

```sh
npx tsc --strict --target es2022 --module nodenext --skipLibCheck --types node --outDir dist hyperliquid-funding-rate-api.ts
node dist/hyperliquid-funding-rate-api.js --help
```

## Get current Hyperliquid funding rates {#current}

```sh
# Markets with the largest absolute funding rates and at least 1,000,000 in daily volume
node dist/hyperliquid-funding-rate-api.js rates --min-volume 1000000 --limit 20

# Specific markets
node dist/hyperliquid-funding-rate-api.js rates --coins BTC,ETH,SOL,HYPE --format json

# Negative funding rates
node dist/hyperliquid-funding-rate-api.js rates --sign negative --sort low --out negative.csv

# HIP-3 perpetual markets
node dist/hyperliquid-funding-rate-api.js rates --dex xyz --sort interest
```

The API returns funding rates as fractions. A rate of `0.0000125` is 0.00125% per hour. The program multiplies the hourly rate by 8 for an eight-hour equivalent and by 8,760 for a simple annualised value. These converted values assume the current rate stays constant.

| Sort option | Order                                         |
| ----------- | --------------------------------------------- |
| `absolute`  | Largest absolute funding rate first (default) |
| `high`      | Highest funding rate first                    |
| `low`       | Lowest funding rate first                     |
| `volume`    | Highest 24-hour trading volume first          |
| `interest`  | Highest open interest value first             |

## Get predicted funding rates {#predicted}

```sh
node dist/hyperliquid-funding-rate-api.js predicted --coins BTC,ETH
node dist/hyperliquid-funding-rate-api.js predicted --coins SOL --format csv
```

The prediction endpoint returns Hyperliquid and other venues included in Hyperliquid's response. Their funding intervals can differ. The program converts each prediction to an hourly percentage when the interval is known. Unavailable predictions are `null`.

## Download historical Hyperliquid funding rates {#history}

```sh
# Download 30 days for two markets
node dist/hyperliquid-funding-rate-api.js history --coins BTC,ETH --days 30 --out funding.csv

# An inclusive start date and an exclusive end date, in UTC
node dist/hyperliquid-funding-rate-api.js history --coins BTC --from 2026-12-01 --to 2026-12-08 --format json

# Daily, weekly, monthly or whole-period summaries
node dist/hyperliquid-funding-rate-api.js summary --coins BTC,ETH --days 30 --group day
node dist/hyperliquid-funding-rate-api.js summary --coins SOL --days 90 --group week --out sol-weekly.json

# HIP-3 funding history
node dist/hyperliquid-funding-rate-api.js history --dex xyz --coins TSLA --days 2
```

The default market is BTC and the default period is seven days. A request covers up to 365 days and up to ten markets. Each API page contains at most 500 funding records. The program starts the next page at the last returned timestamp and removes duplicate records, preserving different records that share a timestamp.

Weeks start on Monday, and all periods use UTC. The first and last periods can be partial. `internalGaps` counts interruptions of more than one hourly settlement between the first and last records in a group.

## Export account funding payments {#account}

Replace the example address with the main Hyperliquid account address. API wallet addresses are not the trading account.

```sh
export HYPERLIQUID_ACCOUNT_ADDRESS=0x1111111111111111111111111111111111111111

node dist/hyperliquid-funding-rate-api.js account --days 30
node dist/hyperliquid-funding-rate-api.js account --days 30 --group month --coins BTC,ETH
node dist/hyperliquid-funding-rate-api.js account --days 30 --out payments.csv
```

In the account history, a positive `payment` is funding received and a negative `payment` is funding paid. The report shows received, paid and net amounts for each market. To include several accounts or subaccounts, pass up to ten comma-separated addresses with `--user`. Without a market filter, account history includes the main perpetual markets and HIP-3 markets. Use `--dex` to select one HIP-3 DEX.

## Estimate funding payments for positions {#estimate}

```sh
node dist/hyperliquid-funding-rate-api.js positions --hours 24

node dist/hyperliquid-funding-rate-api.js estimate --coins BTC,ETH --side long --value 1000 --hours 8 --days 7
```

Estimated payment = position size × oracle price × hourly funding rate. The program shows a negative result when the position pays funding and a positive result when it receives funding. It also reads the cumulative funding values recorded on each position.

The `estimate` command calculates two scenarios for a constant position value: one using the current rate and one using the average historical rate. Actual payments change with the funding rate, oracle price and position size. Use `account` for settled payments.

## Stream live Hyperliquid funding rates {#stream}

```sh
node dist/hyperliquid-funding-rate-api.js watch --coins BTC,ETH --count 10 --threshold 0.005

node dist/hyperliquid-funding-rate-api.js watch --coins BTC --user 0x1111111111111111111111111111111111111111 --count 20 --out live.jsonl
```

The stream prints market funding updates and marks records whose absolute hourly rate meets `--threshold`, expressed as a percentage. If you set an account, it also prints that account's funding payments, including the initial snapshot. `--count` is the number of market updates before the program stops. Press Ctrl+C to stop earlier. With `--out`, each record is saved as one line of JSON.

## Run a local Hyperliquid funding dashboard {#dashboard}

```sh
node dist/hyperliquid-funding-rate-api.js serve --min-volume 1000000 --port 8787
```

Open `http://127.0.0.1:8787` to search markets and select one to see its recent funding history. The dashboard refreshes every 30 seconds. Its JSON endpoints are `/api/rates` and `/api/history?coin=BTC`. The server listens only on `127.0.0.1` and does not serve account data.

## Exports and Testnet {#exports}

Add `--format json` or `--format csv` to change the output. An `--out` file ending in `.csv` contains CSV; other export files contain JSON, except for `watch`, which records JSON lines. The program refuses to overwrite an existing file. `--limit` affects only table output.

Add `--testnet` to any command to use Hyperliquid Testnet:

```sh
node dist/hyperliquid-funding-rate-api.js rates --coins BTC --testnet
```

This program is read-only and needs only a public address for account reports. If you add trading to your application, use a dedicated, expiring API wallet with the minimum permissions needed. Where the service supports it, restrict access with a strict IP whitelist.

## Complete Hyperliquid funding rate program {#complete-program}

<<< @/../examples/hyperliquid-funding-rate-api.ts

## Frequently asked questions

### How often does Hyperliquid pay funding?

Hyperliquid pays funding every hour. Positive funding means long positions pay short positions. Negative funding means short positions pay long positions.

### Does the Hyperliquid funding rate API need an API key?

No. Market funding rates and the funding history of a public account address can be read without a private key.

### How do I download Hyperliquid funding history?

Call `getFundingHistory()` with a coin and millisecond start and end times. Each request returns up to 500 records, so paginate to download longer periods. Run the `history` command to paginate and export automatically.

### Why is there no funding rate for a Hyperliquid spot pair?

Funding applies only to perpetual markets. See the [Hyperliquid Spot API guide](/guides/hyperliquid-spot-api) for spot prices and balances.

## Related guides

- [Crypto funding rates across 10 exchanges](/guides/crypto-funding-rate-api)
- [Hyperliquid positions and account API](/guides/hyperliquid-positions-api)
- [Hyperliquid HIP-3 API](/guides/hyperliquid-hip3-api)
- [Hyperliquid WebSocket API](/guides/websockets)
- [Hyperliquid API rate limits](/guides/rate-limits)
- [Learn more about Siebly](https://siebly.com)
- [Set up the Hyperliquid TypeScript SDK and its exported types](/faq/is-there-a-hyperliquid-typescript-sdk)
