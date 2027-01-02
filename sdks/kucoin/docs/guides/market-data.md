---
title: "KuCoin API market data for Spot and Futures"
titleTemplate: ":title | Siebly Docs"
description: "Use the KuCoin TypeScript SDK to read Spot and Futures prices, contract-aware order books, historical candles, trades, funding and open interest, and export market data."
faq:
  - q: "How do I get KuCoin market data with TypeScript or JavaScript?"
    a: "Install kucoin-api and create a SpotClient for Spot markets or a FuturesClient for Futures. Both clients read public prices, order books, candles and trades."
  - q: "Does the KuCoin API need an API key for public market data?"
    a: "No. The public market data requests in this guide work without credentials. The program does not place orders or access private account data."
  - q: "How do I convert KuCoin Futures contracts to cryptocurrency?"
    a: "Multiply the number of contracts by the contract multiplier for a linear contract. For an inverse contract, multiply by the absolute multiplier and divide by the price."
  - q: "What time units does the KuCoin candles API use?"
    a: "Spot candle requests and responses use Unix seconds. Futures candle requests and responses use Unix milliseconds."
  - q: "Can the same SDK read KuCoin Spot, linear Futures and inverse Futures data?"
    a: "Yes. Use SpotClient and FuturesClient from kucoin-api. The contract specifications from FuturesClient identify whether a contract is inverse and provide its multiplier."
---

# Public market data

Use `SpotClient` for Classic Spot market data. These requests need no credentials and use live services.

<<< @/../examples/market-data.ts

## Prices and quantities

Successful responses retain KuCoin's `code` and `data` envelope. Read the ticker at `response.data.price`, the book at `response.data.bids` and `response.data.asks`, and symbol rules from `response.data` returned by `getSymbols()`.

Price and size fields are decimal strings. Preserve them through trading calculations or use a decimal library; converting to JavaScript numbers can lose precision. Book levels are `[price, size]` pairs.

Before placing an order, check the symbol's `enableTrading`, increments, minimum size and `minFunds`. Pair rules can change. A book snapshot is not a continuously maintained local order book.

## Candles and time units

`getKlines()` uses `type` values such as `1min` and `1hour`. Its `startAt` and `endAt` bounds are Unix seconds, not milliseconds. Candle tuples contain `[time, open, close, high, low, volume, turnover]`; the time is a string containing Unix seconds.

Do not assume every interval has a candle or that responses are in ascending time order. Sort and deduplicate when combining overlapping requests, and treat the current candle as incomplete.

## Keep market data live

The [KuCoin WebSocket service](/guides/websockets#kucoin-websocket-service) loads Spot and Futures candles and trades through REST and then applies live WebSocket updates. It also exports the resulting candles to CSV.

## Other products

Use [FuturesClient](/api/classes/FuturesClient) for Classic futures and [UnifiedAPIClient](/api/classes/UnifiedAPIClient) for UTA market data. Choose symbols and request parameters from each product's reference instead of substituting a Spot symbol into a futures call.

[Streaming updates](/guides/websockets) · [SpotClient reference](/api/classes/SpotClient)

## Explore KuCoin Spot and Futures market data {#kucoin-market-data-api}

Use the [kucoin-api](https://www.npmjs.com/package/kucoin-api) KuCoin TypeScript SDK to list active markets, read trading rules, download historical candles and public trades, inspect order books and funding rates, and compare Spot with Futures. The complete program below is a command-line tool, a reusable module and a local dashboard. It reads public market data and needs no API key.

```sh
npm install kucoin-api
```

Save the [complete program](#complete-kucoin-market-data-program) as `kucoin-market-data-api.mts` and run it with Node.js 24:

```sh
node kucoin-market-data-api.mts markets --type spot --quote USDT --min-turnover 100000 --limit 10
node kucoin-market-data-api.mts markets --type futures --quote USDT --sort funding --format csv > kucoin-futures.csv
node kucoin-market-data-api.mts rules --type spot --symbol BTC/USDT
node kucoin-market-data-api.mts rules --type futures --symbol XBTUSDM
```

Spot symbols join the base and quote currencies with a hyphen, such as `BTC-USDT`. KuCoin Futures uses `XBT` for Bitcoin and `XDG` for Dogecoin, and perpetual contracts usually end in `M`. For Futures, `BTC-USDT` maps to `XBTUSDTM`; pass `XBTUSDM` directly to read the inverse Bitcoin contract. The program also accepts a slash, such as `BTC/USDT`.

The market list defaults to USDT markets. Set `--quote USDC` or another currency, or `--quote ALL` for every quote currency. Sort with `--sort` using `turnover`, `change`, `spread`, `funding` or `symbol`. Funding sorting puts the largest absolute rates first. Changes cover the last 24 hours and are returned as percentages. Compare turnover only between markets with the same settlement currency, because inverse Futures turnover is denominated differently from linear Futures turnover. The `rules` command returns price and quantity increments, minimum sizes and Futures contract specifications.

### Read KuCoin order book depth

```sh
node kucoin-market-data-api.mts book --type spot --symbol BTC-USDT --limit 10 --amount 0.5
node kucoin-market-data-api.mts book --type futures --symbol XBTUSDTM --limit 10 --amount 0.5
node kucoin-market-data-api.mts book --type futures --symbol XBTUSDM --format csv > kucoin-inverse-book.csv
```

Each level retains the original `size` and adds `baseSize`. Spot sizes are already in the base asset. For linear Futures, the program multiplies the number of contracts by the contract multiplier. For inverse Futures, it multiplies the contracts by the absolute multiplier and divides by the price. The output includes the spread in basis points, imbalance across the displayed levels and depth near the mid price.

Add `--amount` to estimate the average price of buying or selling that quantity of the base asset against up to 100 order book levels. The result says whether those levels contain enough liquidity. No order is sent, and a Futures estimate does not round the quantity to whole contracts.

### Download KuCoin historical candles

```sh
node kucoin-market-data-api.mts candles --type spot --symbol BTC-USDT --interval 1m --limit 600 --closed-only --format csv > kucoin-candles.csv
node kucoin-market-data-api.mts candles --type futures --symbol XBTUSDTM --interval 1h --start 2026-12-01T00:00:00Z --end 2026-12-08T00:00:00Z --limit 200
```

The program downloads paginated candles and combines them in chronological order. Spot candle timestamps are seconds, with fields ordered time, open, close, high, low, volume and turnover. Futures candle timestamps are milliseconds, with fields ordered time, open, high, low, close, volume and turnover. The combined output uses UTC ISO timestamps and named fields.

Available intervals are `1m`, `5m`, `15m`, `30m`, `1h`, `4h`, `8h` and `1d`. Without `--start`, the program returns the most recent candles. With `--start`, it returns the first candles from that time. The `--end` bound is exclusive. Add `--closed-only` to omit incomplete candles. JSON output includes an OHLCV summary and reports gaps without filling them. Spot volume is in the base asset; Futures volume is in contracts.

### Read KuCoin trades, funding and open interest

```sh
node kucoin-market-data-api.mts trades --type spot --symbol ETH-USDT --min-value 1000
node kucoin-market-data-api.mts trades --type futures --symbol XBTUSDTM --format csv > kucoin-trades.csv
node kucoin-market-data-api.mts funding --symbol XBTUSDTM --limit 150 --format csv > kucoin-funding.csv
```

The trades command reads the latest 100 public trades and converts their nanosecond timestamps to UTC. Use `--min-value` to keep trades whose value in the quote currency meets a minimum. JSON output includes buy and sell volume and the volume-weighted average price.

The funding command returns the current funding rate, the funding interval, the next funding time, mark and index prices, and open interest in contracts and in the base asset. It pages backwards through public funding history for up to 90 days and returns settled rates newest first.

### Compare and record Spot and Futures prices

```sh
node kucoin-market-data-api.mts compare --base BTC --quote USDT
node kucoin-market-data-api.mts record --base BTC,ETH,SOL --count 10 --seconds 60 --file data/kucoin.jsonl
```

`compare` calculates the percentage difference between the Spot and perpetual Futures mid prices and adds the Futures mark price, index price, funding rate and open interest. The order books are separate snapshots. `record` appends these comparisons to a JSON Lines file until the requested count is reached or you press Ctrl+C.

### Run the local KuCoin dashboard

```sh
node kucoin-market-data-api.mts serve --port 8787
curl 'http://127.0.0.1:8787/api/candles?type=spot&symbol=ETH-USDT&limit=5'
```

Open `http://127.0.0.1:8787` in a browser. The server listens only on the local computer. It provides API endpoints under `/api/` for `markets`, `rules`, `book`, `candles`, `trades`, `funding` and `compare`. Add `format=csv` to download CSV; `rules` supports JSON only. Identical requests share cached results for ten seconds.

Import `KuCoinMarketData` or `serveKuCoinMarketData` to reuse this program. For continuous updates, use [KuCoin WebSockets](/guides/websockets).

### Complete KuCoin market data program {#complete-kucoin-market-data-program}

<<< @/../examples/kucoin-market-data-api.ts

## KuCoin and other exchanges: market data guides

- [List crypto trading pairs and map symbols](https://docs.siebly.com/hyperliquid/guides/crypto-trading-pairs-api.html)
- [Get Bitcoin and crypto prices](https://docs.siebly.com/hyperliquid/guides/crypto-price-api.html)
- [Read crypto order books and market depth](https://docs.siebly.com/hyperliquid/guides/crypto-order-book-api.html)
- [Read and record crypto trades](https://docs.siebly.com/hyperliquid/guides/crypto-trades-api.html)
- [Build live crypto candlestick charts](https://docs.siebly.com/hyperliquid/guides/crypto-ohlcv-api.html)
- [Download historical crypto data](https://docs.siebly.com/hyperliquid/guides/historical-crypto-data-api.html)
- [Read crypto futures and open interest](https://docs.siebly.com/hyperliquid/guides/crypto-futures-api.html)
- [Compare crypto funding rates](https://docs.siebly.com/hyperliquid/guides/crypto-funding-rate-api.html)

## Frequently asked questions

### How do I get KuCoin market data with TypeScript or JavaScript?

Install kucoin-api and create a SpotClient for Spot markets or a FuturesClient for Futures. Both clients read public prices, order books, candles and trades.

### Does the KuCoin API need an API key for public market data?

No. The public market data requests in this guide work without credentials. The program does not place orders or access private account data.

### How do I convert KuCoin Futures contracts to cryptocurrency?

Multiply the number of contracts by the contract multiplier for a linear contract. For an inverse contract, multiply by the absolute multiplier and divide by the price.

### What time units does the KuCoin candles API use?

Spot candle requests and responses use Unix seconds. Futures candle requests and responses use Unix milliseconds.

### Can the same SDK read KuCoin Spot, linear Futures and inverse Futures data?

Yes. Use SpotClient and FuturesClient from kucoin-api. The contract specifications from FuturesClient identify whether a contract is inverse and provide its multiplier.

[Siebly SDKs](https://siebly.io/) · [Siebly documentation and SDKs](https://siebly.com/) · [KuCoin Node.js guide](https://docs.siebly.com/kucoin/guides/kucoin-api-nodejs.html)

## More KuCoin market data guides {#kucoin-historical-data-api}

See the [KuCoin historical data API guide](/guides/kucoin-historical-data-api).

## KuCoin Order Book API guide {#kucoin-order-book-api}

See the [KuCoin Order Book API guide](/guides/kucoin-order-book-api).

## KuCoin Technical Indicators API guide {#kucoin-technical-indicators-api}

To calculate RSI, MACD, moving averages and other indicators, see the [KuCoin Technical Indicators API guide](/guides/kucoin-technical-indicators-api).
