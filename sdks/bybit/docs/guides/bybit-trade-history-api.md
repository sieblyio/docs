---
title: "Bybit Trade History API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Export Bybit trade history to CSV and JSON in TypeScript with bybit-api. Download paginated account fills, calculate average execution prices and maintain a local archive."
faq:
  - q: "How do I get my Bybit trade history from the API?"
    a: "Call `RestClientV5.getExecutionList()` from the `bybit-api` SDK. The program in this guide downloads multiple pages and exports the fills to CSV, JSON or JSONL."
  - q: "Which API key permissions do I need for Bybit trade history?"
    a: "Use a read-only API key with strict IP whitelisting. Exporting trade history does not require trading or withdrawal permissions."
  - q: "What is the difference between Bybit trade history and order history?"
    a: "An order can be executed in several fills. Trade history lists each fill, and the summary command can group those fills by order ID."
  - q: "Can I export Bybit trades to CSV?"
    a: "Yes. Run the history command with `--out` and a filename ending in `.csv`."
---

# Bybit Trade History API in TypeScript and Node.js

The Bybit trade history API returns the individual executions, or fills, for your account. This TypeScript program uses [bybit-api](https://www.npmjs.com/package/bybit-api), the open-source [Siebly](https://siebly.com/) Bybit SDK, to download those fills, export them to CSV or JSON and calculate average execution prices.

## Install the Bybit TypeScript SDK {#install}

Use Node.js 24 or later and install the SDK:

```sh
npm install bybit-api
```

Create an API key with read-only permissions and add a strict IP whitelist. Do not enable trading or withdrawals for a key used to export trade history. Keep the credentials in environment variables on your server:

```sh
export BYBIT_API_KEY=YOUR_BYBIT_API_KEY
export BYBIT_API_SECRET=YOUR_BYBIT_API_SECRET
```

Save the [complete program](#complete-program) as `bybit-trade-history-api.mts`. Check that the environment variables are set without printing their values:

```sh
node bybit-trade-history-api.mts config
```

## Download Bybit trade history {#download}

```sh
node bybit-trade-history-api.mts history
node bybit-trade-history-api.mts history --days 30 --out exports/bybit-trades.json
node bybit-trade-history-api.mts history --from 2026-12-01 --to 2026-12-15 --side buy --out exports/bybit-buys.csv
```

The default period is the last seven days. Use `--days` for 1 to 365 days, subject to the exchange's available history, or specify inclusive UTC dates with `--from` and `--to`. The program prints CSV by default. When you use `--out`, the `.csv`, `.json` or `.jsonl` extension selects the output format. You can also set `--format` explicitly.

## Bybit trade history pagination and markets {#pagination}

The program calls `RestClientV5.getExecutionList()`. Bybit returns Spot executions by default, in windows of up to seven days. Use --derivatives to include linear and inverse executions. The program follows Bybit pagination cursors and excludes records that are not trades, such as funding records. Bybit returns all symbols, so use --filter to keep only the pairs supplied to --pairs.

The program downloads all supported pairs by default. To keep only selected markets, add `--filter --pairs BTC/USDT,ETH/USDT`. On this exchange, `--pairs` only takes effect together with `--filter`.

To include derivatives:

```sh
node bybit-trade-history-api.mts history --derivatives --days 7 --out exports/bybit-derivatives.json
```

The default limit is 20 pages for each request sequence. Increase it with `--pages` if a busy period needs more requests. If the limit is reached, the program stops with an error before writing an export.

## Exported Bybit trade fields {#fields}

| Field | Meaning |
| --- | --- |
| `key`, `id` | Unique identifier and the exchange's execution identifier |
| `orderId` | Order that produced the execution; several fills can share an order ID |
| `time` | Execution time in UTC |
| `symbol`, `side` | Market and buy or sell direction |
| `price`, `quantity` | Execution price and executed quantity |
| `value` | Executed value reported by the exchange or calculated from price and quantity |
| `liquidity` | `maker` or `taker`, when reported |
| `closedPnl` | Reserved for closed profit and loss; empty for this exchange |

Trades are sorted from oldest to newest, and duplicate identifiers are removed. The program protects CSV files from spreadsheet formulas in text fields.

## Calculate average Bybit execution prices {#summary}

Export JSON first, then summarise the saved file without making more API requests:

```sh
node bybit-trade-history-api.mts history --days 30 --out exports/bybit-trades.json
node bybit-trade-history-api.mts summary --input exports/bybit-trades.json
node bybit-trade-history-api.mts summary --input exports/bybit-trades.json --group day --out exports/bybit-daily.csv
node bybit-trade-history-api.mts summary --input exports/bybit-trades.json --group order
```

The summary shows buy and sell quantities, quantity-weighted average execution prices, net quantity and the number of maker and taker fills. Use `--group day` for UTC days or `--group order` for individual orders. Net quantity is the difference between buys and sells in the downloaded period, not your current account balance. The summary does not deduct trading costs.

## Keep a longer Bybit trade history archive {#archive}

```sh
node bybit-trade-history-api.mts archive --archive exports/bybit-archive.json --days 7
node bybit-trade-history-api.mts summary --input exports/bybit-archive.json --group day
```

Run the archive command regularly with overlapping date ranges. The program merges new trades into the saved JSON file by their unique key, replacing an existing record with the same key instead of duplicating it. Run only one process against the same archive at a time.

## Frequently asked questions {#faq}

### How do I get my Bybit trade history from the API?

Call `RestClientV5.getExecutionList()` from the `bybit-api` SDK. The program in this guide downloads multiple pages and exports the fills to CSV, JSON or JSONL.

### Which API key permissions do I need for Bybit trade history?

Use a read-only API key with strict IP whitelisting. Exporting trade history does not require trading or withdrawal permissions.

### What is the difference between Bybit trade history and order history?

An order can be executed in several fills. Trade history lists each fill, and the summary command can group those fills by order ID.

### Can I export Bybit trades to CSV?

Yes. Run the history command with `--out` and a filename ending in `.csv`.

## Complete program {#complete-program}

<<< @/../examples/bybit-trade-history-api.ts

## Related guides {#related}

- [Bybit orders](/guides/orders): place, check and cancel orders.
- [Bybit historical data API](/guides/bybit-historical-data-api): download public market history.
- [Crypto trade history API for 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-trade-history-api.html): combine account fills from several exchanges.
- [Hyperliquid trade history API](https://docs.siebly.com/hyperliquid/guides/hyperliquid-trade-history-api.html): read public Hyperliquid account fills.
