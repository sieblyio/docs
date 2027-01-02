---
title: "Kraken market data API in JavaScript & TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Read Kraken Spot and Futures market data with TypeScript and JavaScript: prices, trading pairs, order books, OHLC candles, public trades, spreads and funding history."
faq:
  - q: "How do I get Kraken market data with TypeScript or JavaScript?"
    a: "Install @siebly/kraken-api and create a SpotClient for Spot markets or a DerivativesClient for Futures. Both clients read public prices, order books, candles and trades."
  - q: "Does the Kraken API need an API key for public market data?"
    a: "No. The public market data requests in this guide work without credentials. The program does not place orders or access private account data."
  - q: "Why does Kraken use XBT instead of BTC?"
    a: "Kraken uses XBT as its Bitcoin code in many Spot and Futures symbols. XBTUSD is the Spot pair for Bitcoin against US dollars, and PF_XBTUSD is a Bitcoin perpetual Futures contract."
  - q: "How far back can I download Kraken Spot candles?"
    a: "The Kraken Spot OHLC endpoint returns up to 720 of the most recent candles for the selected interval. Choose a longer interval to cover a longer period."
  - q: "Can the same SDK read Kraken Spot and Futures data?"
    a: "Yes. Use SpotClient and DerivativesClient from @siebly/kraken-api. Their responses have different structures, which the complete program converts into consistent fields."
---

# Public market data (REST) {#market-data}

Public Spot and Futures endpoints need no API credentials.

## Spot order book

Save this plain JavaScript example as `order-book.mjs` and run `node order-book.mjs`:

<<< @/../examples/order-book.ts{js}

The response contains `result`, keyed by Kraken's returned pair name. Each `bids` or `asks` entry contains price, volume and timestamp. `count: 10` requests ten levels per side; the available book may contain fewer.

Spot REST accepts aliases such as `XBTUSD`. Spot WebSocket v2 uses symbols such as `BTC/USD`. Use [`getAssetPairs()`](/api/classes/SpotClient#getassetpairs) for REST pair metadata and the `instrument` channel for WebSocket v2 symbols.

## Futures tickers

Save this as `futures.mjs` and run `node futures.mjs`:

<<< @/../examples/futures-market-data.ts{js}

Futures responses have a different structure: `getTickers()` returns `tickers` directly on the response, not under Spot's `result` object. Use the returned contract symbols with the corresponding Futures methods.

## Streaming data

Use [WebSocket subscriptions](/guides/websockets) for updates instead of repeatedly polling a ticker. To maintain a local order book, apply the channel's snapshot, update and checksum rules.

[SpotClient reference](/api/classes/SpotClient) · [DerivativesClient reference](/api/classes/DerivativesClient)

## Explore Kraken Spot and Futures market data {#kraken-market-data-api}

Use the [`@siebly/kraken-api`](https://www.npmjs.com/package/@siebly/kraken-api) Kraken TypeScript SDK to list markets, download candles and public trades, read order books and funding history, and compare Spot with Futures. The complete program below is a command-line tool, a reusable module and a local dashboard. It reads public market data and needs no API key.

```sh
npm install @siebly/kraken-api
```

Save the [complete program](#complete-kraken-market-data-program) as `kraken-market-data-api.mts` and run it with Node.js 24:

```sh
node kraken-market-data-api.mts markets --type spot --quote USD --limit 10
node kraken-market-data-api.mts markets --type futures --quote USD --search BTC --format csv > kraken-futures.csv
```

Kraken uses `XBT` for Bitcoin and `XDG` for Dogecoin in many symbols. The market list displays these as `BTC` and `DOGE` while retaining the exchange symbol for subsequent requests. For Spot, the program accepts aliases such as `BTC/USD`, `XBT/USD` and `XBTUSD`.

The list defaults to USD markets. Set `--quote EUR` or another currency, or `--quote ALL` to include every quote currency. Compare turnover only within one quote currency. Spot change is measured from today's opening price at 00:00 UTC, while Futures change covers the last 24 hours. Spot turnover is approximated from 24-hour volume and the 24-hour volume-weighted average price.

### Read Kraken order books and spreads

```sh
node kraken-market-data-api.mts book --type spot --symbol BTC/USD --limit 10 --amount 0.5
node kraken-market-data-api.mts book --type futures --symbol PF_XBTUSD --limit 10
node kraken-market-data-api.mts spreads --symbol XBTUSD --format csv > kraken-spreads.csv
```

The program sorts both sides of the order book, because Spot and Futures responses do not use the same ordering. It reports the spread in basis points, imbalance across the displayed levels and depth near the mid price. Add `--amount` to estimate the average price of buying or selling that quantity against the current book. No order is sent. The `spreads` command downloads recent Spot bid and ask quotes and calculates average and maximum spreads.

### Download Kraken OHLC candles

```sh
node kraken-market-data-api.mts candles --type spot --symbol XBTUSD --interval 1d --limit 30 --closed-only --format csv > kraken-daily.csv
node kraken-market-data-api.mts candles --type futures --symbol PF_XBTUSD --interval 1h --start 2026-12-01T00:00:00Z --end 2026-12-03T00:00:00Z --limit 100
node kraken-market-data-api.mts candles --type futures --symbol PF_XBTUSD --price-type mark --interval 15m --limit 20
```

Spot provides up to the 720 most recent candles. Futures requests are split into pages when the requested date range is longer. The end of a date range is exclusive. Futures candle types are `trade`, `mark` and `spot`, where `spot` means the underlying index price used for that contract. JSON output includes a summary and any gaps between candles. Add `--closed-only` to omit the current candle.

### Download Kraken trades and funding history

```sh
node kraken-market-data-api.mts trades --type spot --symbol XBTUSD --pages 2 --format csv > kraken-trades.csv
node kraken-market-data-api.mts trades --type futures --symbol PF_XBTUSD --pages 3
node kraken-market-data-api.mts funding --symbol PF_XBTUSD --limit 48
```

The trades command removes duplicate trades and returns them in chronological order. Spot pages move forwards from the supplied cursor; keep the `nextCursor` value from JSON output and pass it as `--since` to read later trades. Futures pages move backwards through recent trade history. Kraken limits how much public trade history is available.

The funding command returns historical funding, mark price, index price and open interest. Use `relativeFundingRate` when comparing funding across contracts; `fundingRate` is the exchange's absolute funding value.

### Compare and record Spot and Futures prices

```sh
node kraken-market-data-api.mts compare --base BTC --quote USD
node kraken-market-data-api.mts record --base BTC,ETH,SOL --count 10 --seconds 60 --file data/kraken.jsonl
```

`compare` reads the Spot and multi-collateral perpetual Futures order books and calculates the difference between their mid prices. The books are separate snapshots. `record` appends these comparisons to a JSON Lines file until the requested count is reached or you press Ctrl+C.

### Run the local Kraken dashboard

```sh
node kraken-market-data-api.mts serve --port 8787
curl 'http://127.0.0.1:8787/api/candles?type=spot&symbol=ETHUSD&limit=5'
```

Open `http://127.0.0.1:8787` in a browser. The server listens only on the local computer. It provides API endpoints under `/api/` for `markets`, `book`, `candles`, `trades`, `funding`, `compare` and `spreads`. Add `format=csv` to an endpoint to download CSV. Identical requests share cached results for ten seconds.

Import `KrakenMarketData` or `serveKrakenMarketData` to reuse this program. For continuous updates, use [Kraken WebSockets](/guides/websockets).

### Complete Kraken market data program {#complete-kraken-market-data-program}

<<< @/../examples/kraken-market-data-api.ts

## Kraken and other exchanges: market data guides

To rebuild older Kraken Spot candles or keep an archive across several downloads, see the [Kraken historical data API](/guides/kraken-historical-data-api).

- [List crypto trading pairs and map symbols](https://docs.siebly.com/hyperliquid/guides/crypto-trading-pairs-api.html)
- [Get Bitcoin and crypto prices](https://docs.siebly.com/hyperliquid/guides/crypto-price-api.html)
- [Read crypto order books and market depth](https://docs.siebly.com/hyperliquid/guides/crypto-order-book-api.html)
- [Read and record crypto trades](https://docs.siebly.com/hyperliquid/guides/crypto-trades-api.html)
- [Build live crypto candlestick charts](https://docs.siebly.com/hyperliquid/guides/crypto-ohlcv-api.html)
- [Download historical crypto data](https://docs.siebly.com/hyperliquid/guides/historical-crypto-data-api.html)
- [Read crypto futures and open interest](https://docs.siebly.com/hyperliquid/guides/crypto-futures-api.html)
- [Compare crypto funding rates](https://docs.siebly.com/hyperliquid/guides/crypto-funding-rate-api.html)

## Frequently asked questions

### How do I get Kraken market data with TypeScript or JavaScript?

Install @siebly/kraken-api and create a SpotClient for Spot markets or a DerivativesClient for Futures. Both clients read public prices, order books, candles and trades.

### Does the Kraken API need an API key for public market data?

No. The public market data requests in this guide work without credentials. The program does not place orders or access private account data.

### Why does Kraken use XBT instead of BTC?

Kraken uses XBT as its Bitcoin code in many Spot and Futures symbols. XBTUSD is the Spot pair for Bitcoin against US dollars, and PF_XBTUSD is a Bitcoin perpetual Futures contract.

### How far back can I download Kraken Spot candles?

The Kraken Spot OHLC endpoint returns up to 720 of the most recent candles for the selected interval. Choose a longer interval to cover a longer period.

### Can the same SDK read Kraken Spot and Futures data?

Yes. Use SpotClient and DerivativesClient from @siebly/kraken-api. Their responses have different structures, which the complete program converts into consistent fields.

[Siebly SDKs](https://siebly.io/) · [Siebly documentation and SDKs](https://siebly.com/) · [Kraken Node.js guide](https://docs.siebly.com/kraken/guides/kraken-api-nodejs.html)

## Kraken Futures contracts and funding

See the [Kraken Futures API guide](/guides/kraken-futures-api) for perpetual and dated contracts, basis, funding, historical candles and futures positions.

## Kraken Order Book API guide {#kraken-order-book-api}

See the [Kraken Order Book API guide](/guides/kraken-order-book-api).

## Kraken Technical Indicators API guide {#kraken-technical-indicators-api}

To calculate RSI, MACD, moving averages and other indicators, see the [Kraken Technical Indicators API guide](/guides/kraken-technical-indicators-api).
