---
title: "OKX API Market Data in TypeScript & JavaScript"
titleTemplate: ":title | Siebly Docs"
description: "Get OKX API market data with TypeScript and JavaScript: Spot and perpetual swap prices, order books, candles, funding and open interest, with CSV and JSON exports."
faq:
  - q: "How do I get OKX market data in TypeScript?"
    a: "Install okx-api and create a RestClient. Use getTickers, getOrderBook, getCandles and getTrades to read public Spot and derivatives market data."
  - q: "Does the OKX API need an API key for public market data?"
    a: "No. The public market data requests in this guide do not require an API key."
  - q: "How do I get all OKX Spot and perpetual swap tickers?"
    a: "Call getTickers once with instType SPOT and once with instType SWAP, then join the results with getInstruments to read trading rules and contract specifications."
  - q: "Why are OKX perpetual swap volumes different from Spot volumes?"
    a: "OKX reports perpetual swap quantities in contracts. Use the contract value and multiplier from the instrument metadata to convert contracts into the underlying asset or quote value."
---

# Public market data

The [OKX TypeScript SDK](https://www.npmjs.com/package/okx-api) from [Siebly](https://siebly.com) reads public market data for OKX Spot and perpetual swaps. See the [OKX market data monitor](#okx-market-data-api) for a complete application.

Use `RestClient` without credentials for public data. An instrument ID includes separators: `BTC-USDT` is Spot and `BTC-USDT-SWAP` is a perpetual swap. Availability depends on region and instrument status.

## Read instrument rules and market data

Install `okx-api` and save this example as `market-data.ts`. It reads the BTC-USDT Spot instrument rules, a five-level order book and perpetual-swap tickers.

<<< @/../examples/market-data.ts

Run it on Node.js 24, or compile it with your TypeScript project:

```sh
node market-data.ts
```

The example prints each result with its label. Each method returns an array of records from the API's `data` field.

## Check instrument rules

Inspect instrument metadata before choosing order values: `tickSz` is the price increment, `lotSz` the size increment, and `minSz` the minimum size. Also check the current instrument state and contract fields. Spot limit sizes are in base currency; derivative sizes generally represent contracts and must be interpreted using the instrument metadata.

Keep price and size values as decimal strings when sending requests. Do not assume JavaScript floating-point arithmetic preserves valid increments.

## Read an order book {#order-books}

`getOrderBook()` is a REST snapshot. Book levels include price and size along with additional fields defined by OKX. A single snapshot is not a continuously maintained order book.

For ongoing data use [WebSocket subscriptions](/guides/websockets). For a small order-book display, use a snapshot channel such as `books5`. For incremental books, apply the initial snapshot and subsequent updates, and check continuity with `seqId` and `prevSeqId` according to the [order-book channel rules](https://www.okx.com/docs-v5/en/#order-book-trading-market-data-ws-order-book-channel). The `checksum` field for `books`, `books-l2-tbt` and `books50-l2-tbt` is deprecated and fixed at `0`; do not use it to validate these books. Recover after a sequence gap before applying further updates.

[getInstruments reference](/api/classes/RestClient#getinstruments) · [getOrderBook reference](/api/classes/RestClient#getorderbook) · [OKX public data](https://www.okx.com/docs-v5/en/#public-data-rest-api-get-instruments)

## Build an OKX market data monitor for Spot and perpetual swaps {#okx-market-data-api}

This program collects live OKX Spot and perpetual swap markets, compares Spot prices with their corresponding linear perpetual swaps, inspects order books and exports market data to CSV and JSON. It uses public endpoints only.

### Install and run

```bash
mkdir okx-market-data
cd okx-market-data
npm init -y
npm pkg set type=module
npm install okx-api
npm install --save-dev typescript @types/node
```

Copy the complete program at the end of this section into `okx-market-data-api.ts` and run it with Node.js 24:

```bash
node okx-market-data-api.ts markets --limit 20
node okx-market-data-api.ts markets --type swap --sort openInterest --limit 10
node okx-market-data-api.ts markets --type spot --quote USDC --format json
node okx-market-data-api.ts compare --assets BTC,ETH,SOL
node okx-market-data-api.ts detail --instrument BTC-USD-SWAP --bar 15m --candles 48
node okx-market-data-api.ts export --out ./okx-data --instrument BTC-USDT
node okx-market-data-api.ts watch --assets BTC,ETH --seconds 30 --duration 120 --out ./okx-data/watch.jsonl
```

### Filter and sort OKX markets

`markets` and `export` accept these filters:

- `--type`: `all` (default), `spot` or `swap`. Only instruments whose state is `live` are included.
- `--quote`: quote currency, default `USDT`. Use `all` to include every quote currency.
- `--search`: text contained in the instrument ID.
- `--sort`: `turnover` (default), `change`, `spread`, `openInterest` or `instrument`. Numeric values are sorted from highest to lowest.
- `--limit`: maximum number of markets, default 20 for `markets` and 5,000 for `export`.

Spot volume is measured in the base asset. Perpetual swap volume is measured in contracts. The `turnover24h` field is in the quote currency: OKX provides it directly for Spot, while the program estimates it for linear swaps by multiplying the currency volume by the last price. For inverse swaps, OKX reports `volCcy24h` in the quote currency. Filter by a single quote currency when ranking markets by turnover. Swap rows also include mark price and open interest.

### Compare Spot and perpetual swaps

`compare` reads up to ten assets and pairs each Spot market, such as `BTC-USDT`, with its perpetual swap, such as `BTC-USDT-SWAP`. It returns the price difference in basis points, funding rate, funding times and open interest. Missing markets are returned as `null`. A funding request failure is reported for that asset without discarding the other comparisons.

`watch` repeats the comparison at intervals of at least ten seconds (default 30) for `--duration` seconds (default 120). A current snapshot finishes before the program exits when the duration ends. Add `--out` to append each snapshot to a JSON Lines file. Stop with Ctrl+C.

### Inspect order book depth and contract values

`detail` returns instrument rules, the 20 best levels on each side of the order book, candles and up to 100 recent public trades. It converts swap contract quantities with `ctVal` and `ctMult`: a linear contract represents an amount of the base asset, while an inverse contract represents a fixed quote value. The order book summary includes the spread and the imbalance between bid and ask depth.

Candle intervals are case-sensitive on OKX. Use uppercase `H` for hours, such as `1H`, and `1Dutc` for daily candles aligned to UTC. Candles are returned in chronological order with a `closed` flag.

### Export files

`export` saves `markets.csv` and `markets.json`. Add `--instrument` to save that instrument's details and hourly candles to `instrument.json` and `candles.csv`. Existing files with the same names are overwritten. For continuous updates, use the [OKX WebSocket guide](/guides/websockets).

### Complete OKX market data program

<<< @/../examples/okx-market-data-api.ts

## OKX and other exchanges: market data guides

- [List crypto trading pairs and map symbols](https://docs.siebly.com/hyperliquid/guides/crypto-trading-pairs-api.html)
- [Get Bitcoin and crypto prices](https://docs.siebly.com/hyperliquid/guides/crypto-price-api.html)
- [Read crypto order books and market depth](https://docs.siebly.com/hyperliquid/guides/crypto-order-book-api.html)
- [Read and record crypto trades](https://docs.siebly.com/hyperliquid/guides/crypto-trades-api.html)
- [Build live crypto candlestick charts](https://docs.siebly.com/hyperliquid/guides/crypto-ohlcv-api.html)
- [Download historical crypto data](https://docs.siebly.com/hyperliquid/guides/historical-crypto-data-api.html)
- [Read crypto futures and open interest](https://docs.siebly.com/hyperliquid/guides/crypto-futures-api.html)
- [Compare crypto funding rates](https://docs.siebly.com/hyperliquid/guides/crypto-funding-rate-api.html)

## Frequently asked questions

### How do I get OKX market data in TypeScript?

Install okx-api and create a RestClient. Use getTickers, getOrderBook, getCandles and getTrades to read public Spot and derivatives market data.

### Does the OKX API need an API key for public market data?

No. The public market data requests in this guide do not require an API key.

### How do I get all OKX Spot and perpetual swap tickers?

Call getTickers once with instType SPOT and once with instType SWAP, then join the results with getInstruments to read trading rules and contract specifications.

### Why are OKX perpetual swap volumes different from Spot volumes?

OKX reports perpetual swap quantities in contracts. Use the contract value and multiplier from the instrument metadata to convert contracts into the underlying asset or quote value.

## OKX futures and perpetual contracts

See the [OKX Futures API guide](/guides/okx-futures-api) for contract rules, expiry dates, basis, funding and positions.

## More OKX market data {#okx-historical-data-api}

See the [OKX historical data API guide](/guides/okx-historical-data-api).

## OKX Order Book API guide {#okx-order-book-api}

See the [OKX Order Book API guide](/guides/okx-order-book-api).

## OKX Technical Indicators API guide {#okx-technical-indicators-api}

To calculate RSI, MACD, moving averages and other indicators, see the [OKX Technical Indicators API guide](/guides/okx-technical-indicators-api).
