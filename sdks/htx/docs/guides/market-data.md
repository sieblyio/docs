---
title: "HTX market data API in JavaScript & TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Read HTX Spot and perpetual swap market data with TypeScript and JavaScript: prices, trading pairs, order books, historical candles, trades, funding and open interest."
faq:
  - q: "How do I get HTX market data in TypeScript or JavaScript?"
    a: "Install @siebly/htx-api. Use SpotClient for Spot markets and FuturesClient for linear perpetual swaps. Both clients can read public market data without credentials."
  - q: "Does the HTX API require an API key for market data?"
    a: "No. Tickers, order books, candles, public trades and funding data in this guide are public. Account information and order placement require an API key."
  - q: "What is the difference between HTX Spot and perpetual swap symbols?"
    a: "Spot symbols are lowercase combinations of the base and quote assets, such as btcusdt. USDT-margined perpetual swaps use uppercase names separated by a hyphen, such as BTC-USDT."
  - q: "How do I convert HTX perpetual swap contracts to the base asset?"
    a: "Multiply the number of contracts by the contract_size value returned by FuturesClient.getLinearSwapContractInfo(). The program in this guide performs this conversion for order books."
  - q: "Can I download HTX historical candles to CSV?"
    a: "Yes. Run the candles command with --format csv. Spot supports the latest candles up to the requested limit, and perpetual swaps also support a specified date range."
---

# Public market data

Use an unauthenticated `SpotClient` for public prices and instrument metadata. Spot symbols are lowercase, such as `btcusdt`.

## Read prices and an order book

<<< @/../examples/market-data.ts

Ticker and depth responses carry `tick`; candles and trading-symbol metadata carry `data`. Depth levels contain price and quantity. The `type` parameter selects the exchange's aggregation step; `step0` requests unaggregated depth.

## Check instrument constraints

Read `getTradingSymbols()` before validating orders. Use the current symbol status, precision and amount/value limits. Keep decimal order amounts and prices as strings, and avoid using floating-point arithmetic for accounting.

## Candles and historical data

`getKlines()` accepts `symbol`, `period` and an optional `size`. A candle's `id` is its interval start in Unix seconds; response timestamps use their documented units. The current candle can change until the interval closes.

## Futures market data

Use [FuturesClient](/api/classes/FuturesClient) methods for the relevant contract family. Contract identifiers and quantity units differ from Spot. Inspect contract metadata and the selected endpoint's return type before sharing code between products.

## Maintain a local order book

A REST depth response is a snapshot, not a continuously synchronized book. For incremental feeds, follow the channel's snapshot, sequence and resubscription rules. Do not apply one channel's reconciliation rules to another merely because both contain bids and asks.

[Public streams](/guides/websockets) · [Spot reference](https://huobiapi.github.io/docs/spot/v1/en/)

## Explore HTX Spot and perpetual swap markets {#htx-market-data-api}

Use the [`@siebly/htx-api`](https://www.npmjs.com/package/@siebly/htx-api) HTX TypeScript SDK to list and filter markets, read order books, download candles and compare Spot with USDT-margined perpetual swaps. The complete program below is a command-line tool, a reusable module and a local dashboard. Public market data does not require an API key.

```sh
npm install @siebly/htx-api
```

Save the [complete program](#complete-htx-market-data-program) as `htx-market-data-api.mts` and run it with Node.js 24:

```sh
node htx-market-data-api.mts markets --type spot --quote USDT --sort turnover --limit 10
node htx-market-data-api.mts markets --type swap --quote USDT --search BTC --format csv > htx-swaps.csv
```

The market list joins active instruments with their latest tickers. It defaults to USDT markets; use `--quote` to choose another quote currency and compare turnover across markets with the same quote currency. Sort by `turnover`, `change`, `losers`, `spread` or `symbol`, and use `--min-turnover` to filter out less active markets.

### Read HTX order books and recent trades

```sh
node htx-market-data-api.mts book --type spot --symbol btcusdt --limit 10 --amount 0.5
node htx-market-data-api.mts book --type swap --symbol BTC-USDT --limit 10 --amount 0.5
node htx-market-data-api.mts trades --type swap --symbol ETH-USDT --limit 10
```

Spot order book quantities are in the base asset. Perpetual swap order book quantities are in contracts, so the program multiplies them by the contract size from `getLinearSwapContractInfo()`. Each level retains the original quantity and adds the base and quote values. The output includes the spread in basis points, imbalance across the displayed levels and depth within 0.1%, 0.5% and 1% of the mid price.

With `--amount`, the program estimates the average price of buying or selling that amount of the base asset against the current book. It reports whether the returned levels contain enough quantity. This is a calculation only and does not place an order. The trades command summarises buy and sell volume and calculates a volume-weighted average price from the recent trades HTX returns.

### Download HTX candles

```sh
node htx-market-data-api.mts candles --type spot --symbol btcusdt --interval 1day --limit 30 --closed-only --format csv > htx-btc-daily.csv
node htx-market-data-api.mts candles --type swap --symbol BTC-USDT --start 2026-12-01T00:00:00Z --end 2026-12-02T00:00:00Z --interval 60min
```

Candles are returned in chronological order with a price and volume summary and a list of gaps. `--closed-only` excludes the current candle. Spot returns up to 2,000 of the latest candles. For perpetual swaps, `--start` and `--end` download a date range in pages, including the start and excluding the end. Use UTC timestamps ending in `Z`. A ranged download can make up to 50 requests and returns up to `--limit` candles.

### Compare Spot and perpetual swaps

```sh
node htx-market-data-api.mts compare --base BTC
node htx-market-data-api.mts funding --base BTC --pages 2
node htx-market-data-api.mts record --base BTC,ETH,SOL --count 10 --seconds 60 --file data/htx.jsonl
```

`compare` reads both order books and calculates the percentage difference between the swap and Spot mid prices. The two books are separate snapshots. `funding` returns the current funding rate, index price, open interest and paginated funding history. Funding rates are fractions: `0.0001` is 0.01%. `record` appends one JSON comparison per asset and interval to a file.

### Run the local HTX dashboard and API

```sh
node htx-market-data-api.mts serve --port 8787
curl 'http://127.0.0.1:8787/api/candles?type=spot&symbol=ethusdt&limit=5'
```

Open `http://127.0.0.1:8787` to view the dashboard. The server listens only on the local computer and provides `/api/markets`, `/api/book`, `/api/candles`, `/api/trades`, `/api/funding` and `/api/compare`. Add `format=csv` to download CSV. Identical requests share a result cached for five seconds.

To reuse the code in your application, import `HtxMarketData` or `serveHtxMarketData` from this file. For continuous updates, see [HTX WebSockets](/guides/websockets).

### Complete HTX market data program {#complete-htx-market-data-program}

<<< @/../examples/htx-market-data-api.ts

## HTX and other exchanges: market data guides

- [List crypto trading pairs and map symbols](https://docs.siebly.com/hyperliquid/guides/crypto-trading-pairs-api.html)
- [Get Bitcoin and crypto prices](https://docs.siebly.com/hyperliquid/guides/crypto-price-api.html)
- [Read crypto order books and market depth](https://docs.siebly.com/hyperliquid/guides/crypto-order-book-api.html)
- [Read and record crypto trades](https://docs.siebly.com/hyperliquid/guides/crypto-trades-api.html)
- [Build live crypto candlestick charts](https://docs.siebly.com/hyperliquid/guides/crypto-ohlcv-api.html)
- [Download historical crypto data](https://docs.siebly.com/hyperliquid/guides/historical-crypto-data-api.html)
- [Read crypto futures and open interest](https://docs.siebly.com/hyperliquid/guides/crypto-futures-api.html)
- [Compare crypto funding rates](https://docs.siebly.com/hyperliquid/guides/crypto-funding-rate-api.html)

## Frequently asked questions

### How do I get HTX market data in TypeScript or JavaScript?

Install @siebly/htx-api. Use SpotClient for Spot markets and FuturesClient for linear perpetual swaps. Both clients can read public market data without credentials.

### Does the HTX API require an API key for market data?

No. Tickers, order books, candles, public trades and funding data in this guide are public. Account information and order placement require an API key.

### What is the difference between HTX Spot and perpetual swap symbols?

Spot symbols are lowercase combinations of the base and quote assets, such as btcusdt. USDT-margined perpetual swaps use uppercase names separated by a hyphen, such as BTC-USDT.

### How do I convert HTX perpetual swap contracts to the base asset?

Multiply the number of contracts by the contract_size value returned by FuturesClient.getLinearSwapContractInfo(). The program in this guide performs this conversion for order books.

### Can I download HTX historical candles to CSV?

Yes. Run the candles command with --format csv. Spot supports the latest candles up to the requested limit, and perpetual swaps also support a specified date range.

[Siebly SDKs](https://siebly.io/) · [Siebly documentation and SDKs](https://siebly.com/) · [HTX Node.js guide](https://docs.siebly.com/htx/guides/htx-api-nodejs.html)

## More HTX market data guides {#htx-historical-data-api}

See the [HTX historical data API guide](/guides/htx-historical-data-api).

## HTX Order Book API guide {#htx-order-book-api}

See the [HTX Order Book API guide](/guides/htx-order-book-api).

## HTX Technical Indicators API guide {#htx-technical-indicators-api}

To calculate RSI, MACD, moving averages and other indicators, see the [HTX Technical Indicators API guide](/guides/htx-technical-indicators-api).
