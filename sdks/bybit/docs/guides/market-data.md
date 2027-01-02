---
title: "Bybit market data API in JavaScript & TypeScript"
description: "Read Bybit Spot, linear, inverse and options market data with JavaScript and TypeScript: prices, order books, historical candles, trades, funding and open interest."
faq:
  - q: "How do I get Bybit market data with JavaScript?"
    a: "Install bybit-api and create a RestClientV5. Use getTickers, getOrderbook, getKline and getPublicTradingHistory, selecting spot, linear, inverse or option with the category parameter."
  - q: "Does the Bybit market data API require an API key?"
    a: "No. The public market data requests in this guide work without an API key. Use testnet to read data from Bybit Testnet."
  - q: "How do I download more than 1,000 Bybit candles?"
    a: "Request another page ending one millisecond before the earliest candle returned by the previous page. The candles command in this guide repeats this process and exports the result as CSV or JSON."
  - q: "What is the difference between linear and inverse markets on Bybit?"
    a: "Linear contracts are typically settled in USDT or USDC, while inverse contracts use the base coin for settlement. Select the category explicitly because the same symbol can exist in more than one market category."
  - q: "Can I get Bybit options data with the same SDK?"
    a: "Yes. Use category option with getInstrumentsInfo and getTickers. Pass an underlying coin such as BTC or ETH to retrieve its options chain."
---

# Public market data (REST) {#market-data}

Public prices and order books do not require API keys. These examples use BTCUSDT in the Spot market.

These REST requests return a snapshot of the market. Use [WebSocket subscriptions](/guides/websockets) for ongoing price and order-book updates instead of polling REST.

## Read a ticker

<<< @/../examples/first-call.ts

These examples enable `throwExceptions: true`, so API errors reject the request. Set `category` to select the market; `BTCUSDT` can exist in both Spot and derivatives.

## Read an order book

<<< @/../examples/order-book.ts

Each bid and ask contains a price and quantity as decimal strings. The example prints `undefined` for an empty side.

For a live order book, use [WebSocket updates](/guides/websockets) and apply Bybit's snapshot and delta rules.

## Choose the correct instrument

Query instrument information for the selected `category` and environment to get current symbols and trading filters.

[API reference](/reference) · [Exchange documentation](https://bybit-exchange.github.io/docs/v5/intro)

## Explore all Bybit market categories {#bybit-market-data-api}

Use `bybit-api` to build a read-only market data explorer for Bybit Spot, linear contracts, inverse contracts and options. The complete program below is a command-line tool, a reusable TypeScript module and a local dashboard. Public market data does not require an API key.

Install the [`bybit-api` package](https://www.npmjs.com/package/bybit-api):

```sh
npm install bybit-api
```

Save the complete program as `bybit-market-data-api.mts` and run it with Node.js 24. It uses the main network by default. Add `--testnet` to read Testnet data.

```sh
node bybit-market-data-api.mts markets --category spot --quote USDT --sort turnover --limit 10
node bybit-market-data-api.mts markets --category linear --base BTC --format csv > bybit-linear.csv
node bybit-market-data-api.mts markets --category inverse --sort spread
```

The market list joins instrument specifications with current tickers and includes only instruments whose status is `Trading`. Linear, inverse and options instrument lists follow pagination cursors until all pages have been read. Options default to BTC when no `--base` is supplied.

Turnover and volume units differ between categories, particularly for inverse contracts, so sort and compare markets within the same category. Percentage columns are expressed as percentages: a funding rate of `0.0001` becomes `0.01`.

### Read a market snapshot, order book and trades

```sh
node bybit-market-data-api.mts snapshot --category linear --symbol BTCUSDT
node bybit-market-data-api.mts book --category spot --symbol BTCUSDT --limit 25
node bybit-market-data-api.mts trades --category inverse --symbol BTCUSD --limit 50 --format csv
```

The order book output includes cumulative quantities, the spread in basis points and imbalance, calculated as `(bids - asks) / (bids + asks)` across the returned levels. Quantity units depend on the instrument: inverse contracts use contracts, while Spot and most linear contracts use the base coin. The trades command calculates a volume-weighted average price from the recent trades returned by one request.

### Download historical candles

```sh
node bybit-market-data-api.mts candles --category spot --symbol BTCUSDT --interval 60 --limit 24 --closed-only
node bybit-market-data-api.mts candles --category linear --symbol BTCUSDT --interval 15 --start 2026-12-01 --end 2026-12-03 --format csv > bybit-candles.csv
```

Bybit returns at most 1,000 candles per request, newest first. The program pages backwards, removes duplicate timestamps and writes candles in chronological order. The JSON output lists gaps between returned candles. `--closed-only` excludes the current candle for fixed-duration intervals. If the requested date range contains more candles than `--limit`, the output keeps the most recent candles within that range.

### Read funding, open interest and options

```sh
node bybit-market-data-api.mts derivatives --category linear --symbol BTCUSDT --limit 24
node bybit-market-data-api.mts derivatives --category inverse --symbol BTCUSD
node bybit-market-data-api.mts options --base BTC --format csv > btc-options.csv
node bybit-market-data-api.mts compare --base BTC --quote USDT
```

`derivatives` combines mark and index prices, funding history, hourly open interest and long and short account ratios. Funding history is requested only for perpetual contracts. `options` returns the nearest expiry unless you pass `--expiry YYYY-MM-DD`, and includes implied volatility and Greeks. `compare` reads Spot, linear and inverse order books. These are separate snapshots taken at slightly different times, and BTCUSD is quoted in USD while BTCUSDT is quoted in USDT.

### Record data and run a local dashboard

```sh
node bybit-market-data-api.mts record --category linear --symbol BTCUSDT --count 10 --seconds 10 --file data/bybit-books.jsonl
node bybit-market-data-api.mts serve --port 8787
```

`record` appends one JSON order book snapshot per line to the chosen file. `serve` starts a dashboard at `http://127.0.0.1:8787`, listening only on the local computer. The same server provides JSON endpoints:

- `/api/markets?category=linear&base=BTC`
- `/api/snapshot?category=spot&symbol=BTCUSDT`
- `/api/book?category=inverse&symbol=BTCUSD`
- `/api/derivatives?category=linear&symbol=BTCUSDT`
- `/api/options?base=ETH`

Market lists are cached for 10 seconds, and concurrent requests for the same market list share one pending request. For continuous updates, use the [Bybit WebSocket guide](/guides/websockets).

To reuse this code, import `BybitMarketData` or `createBybitMarketServer` from `bybit-market-data-api.mts`. The command-line interface runs only when the file is launched under that name with a supported TypeScript or JavaScript extension.

### Complete Bybit market data program

<<< @/../examples/bybit-market-data-api.ts

## Bybit and other exchanges: market data guides

To keep data from several downloads in SQLite and update it later, see the [Bybit historical data API](/guides/bybit-historical-data-api).

- [List crypto trading pairs and map symbols](https://docs.siebly.com/hyperliquid/guides/crypto-trading-pairs-api.html)
- [Get Bitcoin and crypto prices](https://docs.siebly.com/hyperliquid/guides/crypto-price-api.html)
- [Read crypto order books and market depth](https://docs.siebly.com/hyperliquid/guides/crypto-order-book-api.html)
- [Read and record crypto trades](https://docs.siebly.com/hyperliquid/guides/crypto-trades-api.html)
- [Build live crypto candlestick charts](https://docs.siebly.com/hyperliquid/guides/crypto-ohlcv-api.html)
- [Download historical crypto data](https://docs.siebly.com/hyperliquid/guides/historical-crypto-data-api.html)
- [Read crypto futures and open interest](https://docs.siebly.com/hyperliquid/guides/crypto-futures-api.html)
- [Compare crypto funding rates](https://docs.siebly.com/hyperliquid/guides/crypto-funding-rate-api.html)

[Siebly SDKs](https://siebly.io/) · [Siebly documentation and SDKs](https://siebly.com/) · [Bybit Node.js guide](https://docs.siebly.com/bybit/guides/bybit-api-nodejs.html)

## Frequently asked questions

### How do I get Bybit market data with JavaScript?

Install bybit-api and create a RestClientV5. Use getTickers, getOrderbook, getKline and getPublicTradingHistory, selecting spot, linear, inverse or option with the category parameter.

### Does the Bybit market data API require an API key?

No. The public market data requests in this guide work without an API key. Use testnet to read data from Bybit Testnet.

### How do I download more than 1,000 Bybit candles?

Request another page ending one millisecond before the earliest candle returned by the previous page. The candles command in this guide repeats this process and exports the result as CSV or JSON.

### What is the difference between linear and inverse markets on Bybit?

Linear contracts are typically settled in USDT or USDC, while inverse contracts use the base coin for settlement. Select the category explicitly because the same symbol can exist in more than one market category.

### Can I get Bybit options data with the same SDK?

Yes. Use category option with getInstrumentsInfo and getTickers. Pass an underlying coin such as BTC or ETH to retrieve its options chain.

## Bybit futures and perpetual contracts

See the [Bybit Futures API guide](/guides/bybit-futures-api) for contract rules, expiry dates, basis, funding and positions.

## Bybit Order Book API guide {#bybit-order-book-api}

See the [Bybit Order Book API guide](/guides/bybit-order-book-api).

## Bybit Technical Indicators API guide {#bybit-technical-indicators-api}

To calculate RSI, MACD, moving averages and other indicators, see the [Bybit Technical Indicators API guide](/guides/bybit-technical-indicators-api).
