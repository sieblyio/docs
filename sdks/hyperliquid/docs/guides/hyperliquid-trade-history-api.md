---
title: "Hyperliquid Trade History API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Download Hyperliquid trade history in TypeScript with @siebly/hyperliquid-api. Paginate account fills, match fills to orders, calculate average execution prices, archive history and export CSV or JSON."
faq:
  - q: "How do I get my Hyperliquid trade history from the API?"
    a: "Call RestClient.getUserFillsByTime() with the public account address and a start and end time. Pass the last fill timestamp as the next startTime to download further pages."
  - q: "Do I need a private key to read Hyperliquid trade history?"
    a: "No. Hyperliquid account fills are public. This read-only program needs only the public address of the main account, subaccount or vault."
  - q: "What is the difference between Hyperliquid trade history and order history?"
    a: "An order can be executed in several fills. Trade history lists each fill, while order history records the state of each order. This program joins fills to order history by order ID when that order is still available."
  - q: "How can I keep Hyperliquid trade history for longer?"
    a: "Pass --archive with the same JSON filename on each run. The program merges new fills into that local archive without duplicating fills."
---

# Hyperliquid Trade History API in TypeScript and Node.js

Download Hyperliquid trade history with [@siebly/hyperliquid-api](https://www.npmjs.com/package/@siebly/hyperliquid-api), the [Siebly](https://siebly.com/) Hyperliquid TypeScript SDK. This program pages through an account's fills, joins them to order history, groups partial fills by order and calculates average buy and sell prices for each market. It needs only a public account address.

## Install and download Hyperliquid trade history {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/hyperliquid-api
```

Save the [complete program](#complete-program) as `hyperliquid-trade-history-api.mts`. Replace `0xYOUR_ACCOUNT_ADDRESS` with the public address of your main account, subaccount or vault:

```sh
export HYPERLIQUID_ACCOUNT=0xYOUR_ACCOUNT_ADDRESS
node hyperliquid-trade-history-api.mts fills --days 7
node hyperliquid-trade-history-api.mts fills --from 2026-12-01 --to 2026-12-15 --out history.csv
```

Use the address of the account whose trades you want to read, not the address of an API wallet. The default range is the last seven days. Both ends of a date range are included, and a date without a time means midnight UTC. Add `--testnet` to read Hyperliquid Testnet.

## Paginate Hyperliquid fills {#pagination}

The program calls `RestClient.getUserFillsByTime()` and requests individual fills with `aggregateByTime: false`. Each response can contain up to 2,000 fills. When a response is full, the next request starts at the timestamp of the last fill.

Hyperliquid can return several fills with the same timestamp. Starting again at that timestamp keeps these fills, and the program removes duplicates using the market, time, trade ID and order ID. If pagination stops advancing or reaches 20 pages, the program reports a warning and exits with a non-zero status.

Hyperliquid retains a limited history of fills. Use a local archive if you need to keep trades for a longer period.

## Understand Hyperliquid fill data {#fields}

| Field | Meaning |
| --- | --- |
| `time` | Execution time in UTC |
| `coin`, `market` | Market identifier and whether it is a perpetual, HIP-3 perpetual or Spot market |
| `side`, `direction` | Buy or sell, and Hyperliquid's description, such as Open Long or Close Short |
| `price`, `size`, `value` | Execution price, executed quantity and price multiplied by quantity |
| `liquidity` | `taker` when Hyperliquid sets `crossed`, otherwise `maker` |
| `orderId`, `tradeId` | Hyperliquid order and trade identifiers |
| `orderStatus`, `orderType` | Status and type from `getOrderHistory()`, or empty when that response does not include the order |
| `positionBefore`, `positionAfter` | Hyperliquid's `startPosition` and the value after applying this fill |

## Filter Hyperliquid trades and group fills by order {#filter}

```sh
node hyperliquid-trade-history-api.mts fills --coin BTC --side buy --days 30
node hyperliquid-trade-history-api.mts fills --coin HYPE/USDC --liquidity maker --days 30 --out spot.jsonl
node hyperliquid-trade-history-api.mts orders --days 30 --out orders.csv
```

The `orders` command combines the selected fills that share a market, order ID and side. Each row shows the first and last fill, the total executed quantity and the volume-weighted execution price. Use `--minvalue` to include only fills whose value is at least that amount. For a HIP-3 market, pass the market name with its DEX prefix, such as `xyz:XYZ100`.

## Summarise Hyperliquid trades by market and day {#summary}

```sh
node hyperliquid-trade-history-api.mts summary --days 30
node hyperliquid-trade-history-api.mts summary --days 30 --out markets.json
```

The summary lists each market's buy and sell quantities, average buy and sell prices and net quantity. It also groups trade values by UTC day. The values are the notional amounts of the selected fills.

## Archive Hyperliquid trade history {#archive}

```sh
node hyperliquid-trade-history-api.mts fills --days 7 --archive data/hyperliquid-archive.json --out data/recent.csv
```

Run the same command regularly with the same archive. The program stores all newly downloaded fills in the date range before applying market, side, liquidity or value filters. It then shows the merged archive for that range. The archive is tied to one account and one network, and the program refuses to mix accounts or Mainnet and Testnet data. Use different filenames for `--archive` and `--out`.

Save exports as `.csv`, `.json` or `.jsonl`. A JSON export contains the fills, grouped orders and summaries. CSV and JSONL export the rows of the selected command. The terminal shows the latest 50 rows; exports contain all rows.

## Run a local Hyperliquid trade history dashboard {#dashboard}

```sh
node hyperliquid-trade-history-api.mts serve --days 30 --port 3000
```

Open `http://127.0.0.1:3000/`. The dashboard shows market summaries, daily totals, orders and fills, with CSV and JSON downloads. It listens only on `127.0.0.1` and caches data for 15 seconds. The date range is fixed when the server starts; restart it to include newer fills.

This guide reads public account data. If you extend your application to trade, store signing credentials on the server and use strict IP whitelists where supported and the minimum required permissions.

## Frequently asked questions {#faq}

### How do I get my Hyperliquid trade history from the API?

Call `RestClient.getUserFillsByTime()` with the public account address and a start and end time. Pass the last fill timestamp as the next `startTime` to download further pages.

### Do I need a private key to read Hyperliquid trade history?

No. Hyperliquid account fills are public. This read-only program needs only the public address of the main account, subaccount or vault.

### What is the difference between Hyperliquid trade history and order history?

An order can be executed in several fills. Trade history lists each fill, while order history records the state of each order. This program joins fills to order history by order ID when that order is still available.

### How can I keep Hyperliquid trade history for longer?

Pass `--archive` with the same JSON filename on each run. The program merges new fills into that local archive without duplicating fills.

## Complete Hyperliquid trade history program {#complete-program}

<<< @/../examples/hyperliquid-trade-history-api.ts

## Related Hyperliquid history guides {#related}

- [Hyperliquid trades API](/guides/hyperliquid-trades-api): read public trades across the market.
- [Hyperliquid PnL API](/guides/hyperliquid-pnl-api): calculate realised and unrealised results.
- [Crypto order history API](/guides/crypto-order-history-api): export orders from 10 exchanges.
- [Crypto trade history API](https://docs.siebly.com/hyperliquid/guides/crypto-trade-history-api.html): export fills from 10 exchanges.
