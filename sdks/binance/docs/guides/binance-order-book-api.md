---
title: "Binance Order Book API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Read Binance Spot, USD-M Futures and COIN-M Futures order book depth in TypeScript. Calculate spreads, market depth, order book imbalance and estimated slippage, and record snapshots."
faq:
  - q: "Does the Binance order book API require an API key?"
    a: "No. Order book snapshots are public market data. The Binance SDK reads them without an API key."
  - q: "How many order book levels can I request from Binance?"
    a: "This program accepts 5, 10, 20, 50, 100, 500 or 1000 levels per side. Larger requests consume more of Binance's request weight."
  - q: "What units does the Binance order book use?"
    a: "Spot and USD-M Futures report quantities in the base asset. COIN-M Futures report quantities in contracts, each with a fixed contract size."
  - q: "How is order book imbalance calculated?"
    a: "The program subtracts ask depth from bid depth within a price band around the midpoint and divides by their sum. Values range from -1 to 1."
---

# Binance Order Book API in TypeScript and Node.js

Use the [Binance TypeScript SDK](https://www.npmjs.com/package/binance) from [Siebly](https://siebly.com/) to read order books for Binance Spot, USD-M Futures and COIN-M Futures. The program calculates the bid-ask spread and market depth, estimates the average price of an order, and records snapshots for later analysis.

The [crypto exchange API guide](/guides/crypto-exchange-api-typescript#estimate-orders) compares order book execution estimates across Binance and nine other exchanges.

## Install the Binance SDK and get an order book {#install}

Use Node.js 24 or later.

```sh
npm install binance
```

Save the [complete program](#complete-program) as `binance-order-book-api.mts`.

```sh
node binance-order-book-api.mts show --symbol BTCUSDT,ETHUSDT
node binance-order-book-api.mts show --market usdm --symbol BTCUSDT --depth 500
node binance-order-book-api.mts show --market coinm --symbol BTCUSD_PERP
node binance-order-book-api.mts show --symbol BTCUSDT --testnet
```

| Market | SDK client | Quantity unit |
| --- | --- | --- |
| `spot` | `MainClient.getOrderBook()` | Base asset |
| `usdm` | `USDMClient.getOrderBook()` | Base asset |
| `coinm` | `CoinMClient.getOrderBook()` | Contracts |

For COIN-M, the program reads `contractSize` from `getExchangeInfo()`. Each contract is worth that many US dollars, so the base asset quantity is the dollar value divided by the price.

## Calculate Binance market depth and imbalance {#depth}

The default `--band 0.5` includes only levels within 0.5% of the midpoint. Depth is expressed in the quote asset for Spot and USD-M, and in US dollars for COIN-M. Imbalance is positive when there is more bid depth and negative when there is more ask depth.

The calculation only includes the requested levels. If the returned levels do not cover the whole band, increase `--depth`. Depth values for pairs quoted in different assets should not be added together.

## Estimate the price of an order from the order book {#estimate}

```sh
node binance-order-book-api.mts show --symbol BTCUSDT --side buy --size 2
node binance-order-book-api.mts show --market usdm --symbol BTCUSDT --side sell --size 1
```

`--size` is always in units of the base asset. A buy walks through the ask levels and a sell walks through the bid levels. The output gives the average price and its percentage difference from the best price on that side. `complete` is false if the returned depth cannot fill the whole size. This is an estimate from one snapshot; the program does not place orders. The estimate does not include trading costs or check order size rules.

## Record and export Binance order book snapshots {#record}

```sh
node binance-order-book-api.mts record --symbol BTCUSDT,ETHUSDT --samples 30 --interval 5 --out records/books.jsonl
node binance-order-book-api.mts read --file records/books.jsonl
node binance-order-book-api.mts read --file records/books.jsonl --out records/books.csv
node binance-order-book-api.mts read --file records/books.jsonl --out records/books.html
node binance-order-book-api.mts serve --symbol BTCUSDT,ETHUSDT --port 8788
```

Recordings append one snapshot per line. CSV and HTML exports do not overwrite existing files. The dashboard runs on `127.0.0.1` and also serves the latest snapshots as JSON at `/data`.

Each REST call returns a snapshot identified by `lastUpdateId`. To maintain a continuously updated local order book, combine a snapshot with incremental WebSocket updates and use the update IDs to detect gaps. See [Binance WebSocket API](/guides/websockets).

## Frequently asked questions {#faq}

### Does the Binance order book API require an API key?

No. Order book snapshots are public market data. The Binance SDK reads them without an API key.

### How many order book levels can I request from Binance?

This program accepts 5, 10, 20, 50, 100, 500 or 1000 levels per side. Larger requests consume more of Binance's request weight.

### What units does the Binance order book use?

Spot and USD-M Futures report quantities in the base asset. COIN-M Futures report quantities in contracts, each with a fixed contract size.

### How is order book imbalance calculated?

The program subtracts ask depth from bid depth within a price band around the midpoint and divides by their sum. Values range from -1 to 1.

## Complete Binance order book API program {#complete-program}

<<< @/../examples/binance-order-book-api.ts

## Related Binance market data guides {#related}

- [Binance Spot API](/guides/binance-spot-api)
- [Binance market data](/guides/market-data)
- [Binance rate limits](/guides/rate-limits)
- [Binance SDK on Siebly.io](https://siebly.io/)
- [Crypto order book API for 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-order-book-api.html)
