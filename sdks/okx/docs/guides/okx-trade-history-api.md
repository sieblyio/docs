---
title: "OKX Trade History API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Export OKX trade history to CSV and JSON in TypeScript with okx-api. Download paginated account fills, calculate average execution prices and maintain a local archive."
faq:
  - q: "How do I get my OKX trade history from the API?"
    a: "Call `RestClient.getFillsHistory()` from the `okx-api` SDK. The program in this guide downloads multiple pages and exports the fills to CSV, JSON or JSONL."
  - q: "Which API key permissions do I need for OKX trade history?"
    a: "Use a read-only API key with strict IP whitelisting. Exporting trade history does not require trading or withdrawal permissions."
  - q: "What is the difference between OKX trade history and order history?"
    a: "An order can be executed in several fills. Trade history lists each fill, and the summary command can group those fills by order ID."
  - q: "Can I export OKX trades to CSV?"
    a: "Yes. Run the history command with `--out` and a filename ending in `.csv`."
---

# OKX Trade History API in TypeScript and Node.js

The OKX trade history API returns the individual executions, or fills, for your account. This TypeScript program uses [okx-api](https://www.npmjs.com/package/okx-api), the open-source [Siebly](https://siebly.io/) OKX SDK, to download those fills, export them to CSV or JSON and calculate average execution prices.

## Install the OKX TypeScript SDK {#install}

Use Node.js 24 or later and install the SDK:

```sh
npm install okx-api
```

Create an API key with read-only permissions and add a strict IP whitelist. Do not enable trading or withdrawals for a key used to export trade history. Keep the credentials in environment variables on your server:

```sh
export OKX_API_KEY=YOUR_OKX_API_KEY
export OKX_API_SECRET=YOUR_OKX_API_SECRET
export OKX_API_PASSPHRASE=YOUR_OKX_API_PASSPHRASE
```

Save the [complete program](#complete-program) as `okx-trade-history-api.mts`. Check that the environment variables are set without printing their values:

```sh
node okx-trade-history-api.mts config
```

## Download OKX trade history {#download}

```sh
node okx-trade-history-api.mts history
node okx-trade-history-api.mts history --days 30 --out exports/okx-trades.json
node okx-trade-history-api.mts history --from 2026-12-01 --to 2026-12-15 --side buy --out exports/okx-buys.csv
```

The default period is the last seven days. Use `--days` for 1 to 365 days, subject to the exchange's available history, or specify inclusive UTC dates with `--from` and `--to`. The program prints CSV by default. When you use `--out`, the `.csv`, `.json` or `.jsonl` extension selects the output format. You can also set `--format` explicitly.

## OKX trade history pagination and markets {#pagination}

The program calls `RestClient.getFillsHistory()`. OKX provides fills history for the last three months. The default market is Spot. Use --derivatives to include swaps and futures. Derivative quantities are reported in contracts. The program follows the billing ID of the last fill to request the next page. Use --filter to keep only selected pairs.

The program downloads all supported pairs by default. To keep only selected markets, add `--filter --pairs BTC/USDT,ETH/USDT`. On this exchange, `--pairs` only takes effect together with `--filter`.

To include derivatives:

```sh
node okx-trade-history-api.mts history --derivatives --days 7 --out exports/okx-derivatives.json
```

The default limit is 20 pages for each request sequence. Increase it with `--pages` if a busy period needs more requests. If the limit is reached, the program stops with an error before writing an export.

## Exported OKX trade fields {#fields}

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

## Calculate average OKX execution prices {#summary}

Export JSON first, then summarise the saved file without making more API requests:

```sh
node okx-trade-history-api.mts history --days 30 --out exports/okx-trades.json
node okx-trade-history-api.mts summary --input exports/okx-trades.json
node okx-trade-history-api.mts summary --input exports/okx-trades.json --group day --out exports/okx-daily.csv
node okx-trade-history-api.mts summary --input exports/okx-trades.json --group order
```

The summary shows buy and sell quantities, quantity-weighted average execution prices, net quantity and the number of maker and taker fills. Use `--group day` for UTC days or `--group order` for individual orders. Net quantity is the difference between buys and sells in the downloaded period, not your current account balance. The summary does not deduct trading costs.

## Keep a longer OKX trade history archive {#archive}

```sh
node okx-trade-history-api.mts archive --archive exports/okx-archive.json --days 7
node okx-trade-history-api.mts summary --input exports/okx-archive.json --group day
```

Run the archive command regularly with overlapping date ranges. The program merges new trades into the saved JSON file by their unique key, replacing an existing record with the same key instead of duplicating it. Run only one process against the same archive at a time.

## Frequently asked questions {#faq}

### How do I get my OKX trade history from the API?

Call `RestClient.getFillsHistory()` from the `okx-api` SDK. The program in this guide downloads multiple pages and exports the fills to CSV, JSON or JSONL.

### Which API key permissions do I need for OKX trade history?

Use a read-only API key with strict IP whitelisting. Exporting trade history does not require trading or withdrawal permissions.

### What is the difference between OKX trade history and order history?

An order can be executed in several fills. Trade history lists each fill, and the summary command can group those fills by order ID.

The [OKX Order History API guide](/guides/okx-order-history-api) covers open, filled and cancelled orders, including orders that never executed.

### Can I export OKX trades to CSV?

Yes. Run the history command with `--out` and a filename ending in `.csv`.

## Complete program {#complete-program}

<<< @/../examples/okx-trade-history-api.ts

## Related guides {#related}

- [OKX orders](/guides/orders): place, check and cancel orders.
- [OKX historical data API](/guides/okx-historical-data-api): download public market history.
- [Crypto trade history API for 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-trade-history-api.html): combine account fills from several exchanges.
- [Hyperliquid trade history API](https://docs.siebly.com/hyperliquid/guides/hyperliquid-trade-history-api.html): read public Hyperliquid account fills.
