---
title: "Bitget API market data for Spot and Futures"
titleTemplate: ":title | Siebly Docs"
description: "Use the Bitget TypeScript SDK to read Spot, USDT, USDC and coin-margined Futures prices, order books, historical candles, trades, funding and open interest."
faq:
  - q: "How do I get Bitget market data with TypeScript or JavaScript?"
    a: "Install bitget-api and create a RestClientV3. Pass SPOT, USDT-FUTURES, USDC-FUTURES or COIN-FUTURES as the category to read prices, order books, candles and trades."
  - q: "Does the Bitget API need an API key for public market data?"
    a: "No. The public market data requests in this guide work without credentials. The program does not place orders or access private account data."
  - q: "How do I read Bitget USDC Futures prices?"
    a: "Use the USDC-FUTURES category. USDC perpetual symbols end in PERP, for example BTCPERP."
  - q: "Can I download Bitget mark price and index price candles?"
    a: "Yes. Futures candle requests accept a type of MARKET, MARK or INDEX. The complete program exposes these through its price-type option."
  - q: "Can the same program read Bitget demo market data?"
    a: "Yes. Run it with the demo option, or construct BitgetMarketData with true, to use the SDK's demo trading setting."
---

# Public market data with REST

Start with `RestClientV3` for UTA market endpoints. Existing Classic integrations can use `RestClientV2` as described below. Public reads do not require credentials. Use symbols such as `BTCUSDT`, without a hyphen.

## Read instrument rules and an order book

Install `bitget-api` and save this example as `market-data.ts`. It reads the BTCUSDT Spot instrument rules and a five-level order book.

<<< @/../examples/market-data.ts

Run it on Node.js 24, or compile it with your TypeScript project:

```sh
node market-data.ts
```

The example prints the returned instrument rules and order book.

## Read the response envelope

Both clients return a response envelope: an object containing status fields and a `data` payload. Read market data from `response.data`. Prices and quantities are commonly decimal strings. Preserve their precision for accounting and order validation.

## Check instrument rules {#select-the-right-instrument-rules}

UTA uses [`getInstruments()`](/api/classes/RestClientV3#getinstruments) with the matching category. Classic Spot uses [`getSpotSymbolInfo()`](/api/classes/RestClientV2#getspotsymbolinfo). Read current price/quantity precision, minimums and instrument status before submitting an order. Futures have different quantity and contract rules from Spot.

For UTA prices, use [`getTickers()`](/api/classes/RestClientV3#gettickers) and read `response.data[0]?.lastPrice`.

## Classic V2 alternatives

Existing Classic Spot integrations can use `getSpotTicker()`, `getSpotSymbolInfo()` and `getSpotOrderBookDepth()` on `RestClientV2`. Classic tickers use `lastPr`, not V3's `lastPrice`. For Classic futures, use the futures methods exposed on `RestClientV2`, with the required product type. Specify the product type along with the symbol to select the market.

## Snapshots and ongoing data

A REST order-book response is a snapshot at one moment. For continuous updates, use [public WebSockets](/guides/websockets). Follow the channel's snapshot, delta, sequence and checksum rules when maintaining a local book. Rebuild after a gap rather than appending updates to stale state.

Use historical endpoints for candles and trades instead of assuming a WebSocket subscription sends complete history. Paginate according to each endpoint's limits and cursor/time fields.

`RestClientV3.getFills()` returns **public market trades**. For your own UTA executions, use authenticated [`getTradeFills()`](/api/classes/RestClientV3#gettradefills).

[Bitget Classic Spot market API](https://www.bitget.com/api-doc/spot/market/Get-Tickers) · [UTA market API](https://www.bitget.com/api-doc/uta/public/Tickers)

## Explore Bitget Spot and Futures market data {#bitget-market-data-api}

Use the [bitget-api](https://www.npmjs.com/package/bitget-api) Bitget TypeScript SDK to list active markets, read order books, download historical candles and public trades, inspect funding and open interest, and compare Spot with USDT, USDC and coin-margined Futures. The complete program below is a command-line tool, a reusable module and a local dashboard. It reads public market data and needs no API key.

```sh
npm install bitget-api
```

Save the [complete program](#complete-bitget-market-data-program) as `bitget-market-data-api.mts` and run it with Node.js 24:

```sh
node bitget-market-data-api.mts markets --type spot --quote USDT --search BTC --limit 10
node bitget-market-data-api.mts markets --type usdt-futures --sort funding --format csv > bitget-futures.csv
node bitget-market-data-api.mts markets --type usdc-futures --limit 10
node bitget-market-data-api.mts markets --type coin-futures --limit 10
```

Each request uses `RestClientV3` with a market category. Set `--type` to `spot`, `usdt-futures`, `usdc-futures` or `coin-futures`. Default Bitcoin symbols are `BTCUSDT` for Spot and USDT Futures, `BTCPERP` for USDC Futures and `BTCUSD_CM` for coin-margined Futures. The program also accepts pairs such as `BTC/USDT` and `BTC-USDC`.

Sort markets with `--sort` using `turnover`, `change`, `spread`, `funding` or `symbol`. Use `--min-turnover` and `--search` to filter the results. Set `--quote ALL` to include every quote currency. Compare turnover only within one category and quote currency.

Add `--demo` to any command to read Bitget demo market data. Demo and live prices are separate.

### Read Bitget order book depth

```sh
node bitget-market-data-api.mts book --type spot --symbol BTCUSDT --limit 10 --amount 0.5
node bitget-market-data-api.mts book --type coin-futures --symbol BTCUSD_CM --limit 20 --format csv
```

The program sorts both sides of the order book and reports cumulative size, the spread in basis points, imbalance across the displayed levels and depth near the mid price. Add `--amount` to estimate the average price against up to 200 levels. Use quantities in the units returned by Bitget: typically the base asset for Spot, USDT Futures and USDC Futures, and US dollars for coin-margined Futures. No order is sent.

### Download Bitget historical candles

```sh
node bitget-market-data-api.mts candles --type spot --symbol BTCUSDT --interval 1m --limit 250 --closed-only --format csv > bitget-candles.csv
node bitget-market-data-api.mts candles --type usdt-futures --symbol ETHUSDT --price-type mark --interval 1h --limit 48
node bitget-market-data-api.mts candles --type usdc-futures --symbol BTCPERP --interval 1h --start 2026-12-01T00:00:00Z --end 2026-12-03T00:00:00Z --limit 48
```

The program pages backwards through historical candles, removes duplicates and returns candles in chronological order. Available intervals are `1m`, `5m`, `15m`, `30m`, `1h`, `4h` and `1d`. Without `--start`, it returns the most recent candles. With `--start`, it starts at that time; `--end` is exclusive. Futures support `--price-type market`, `mark` or `index`. Add `--closed-only` to omit incomplete candles. JSON output includes an OHLCV summary and reports gaps without filling them.

### Read Bitget trades, funding and open interest

```sh
node bitget-market-data-api.mts trades --type spot --symbol BTCUSDT --limit 100 --min-size 0.01
node bitget-market-data-api.mts funding --type usdt-futures --symbol BTCUSDT --limit 150 --format csv > bitget-funding.csv
node bitget-market-data-api.mts funding --type usdc-futures --symbol BTCPERP
```

The trades command reads up to 100 recent public trades and summarises buy and sell size. The funding command returns current funding, the next funding time, mark and index prices, open interest and paginated funding history. It defaults to USDT Futures.

### Compare and record Spot and Futures prices

```sh
node bitget-market-data-api.mts compare --base BTC --quote USDT --format csv
node bitget-market-data-api.mts record --base BTC,ETH,SOL --count 10 --seconds 60 --file data/bitget.jsonl
```

`compare` reads Spot for the chosen quote currency and the perpetual Futures for the same base asset in all three Futures categories. It calculates each Futures mid price's difference from Spot. Prices are not converted between quote currencies. If a Futures market is unavailable, the other results are still returned. `record` appends these comparisons to a JSON Lines file until the requested count is reached or you press Ctrl+C.

### Run the local Bitget dashboard

```sh
node bitget-market-data-api.mts serve --port 8787
curl 'http://127.0.0.1:8787/api/candles?type=spot&symbol=ETHUSDT&limit=5'
```

Open `http://127.0.0.1:8787` in a browser. The server listens only on the local computer. It provides API endpoints under `/api/` for `markets`, `book`, `candles`, `trades`, `funding` and `compare`. Add `format=csv` to download CSV. Identical requests share cached results for ten seconds.

Import `BitgetMarketData` or `serveBitgetMarketData` to reuse this program. For continuous updates, use [Bitget WebSockets](/guides/websockets).

### Complete Bitget market data program {#complete-bitget-market-data-program}

<<< @/../examples/bitget-market-data-api.ts

## Bitget and other exchanges: market data guides

To keep data from several downloads in SQLite and update it later, see the [Bitget historical data API](/guides/bitget-historical-data-api).

- [List crypto trading pairs and map symbols](https://docs.siebly.com/hyperliquid/guides/crypto-trading-pairs-api.html)
- [Get Bitcoin and crypto prices](https://docs.siebly.com/hyperliquid/guides/crypto-price-api.html)
- [Read crypto order books and market depth](https://docs.siebly.com/hyperliquid/guides/crypto-order-book-api.html)
- [Read and record crypto trades](https://docs.siebly.com/hyperliquid/guides/crypto-trades-api.html)
- [Build live crypto candlestick charts](https://docs.siebly.com/hyperliquid/guides/crypto-ohlcv-api.html)
- [Download historical crypto data](https://docs.siebly.com/hyperliquid/guides/historical-crypto-data-api.html)
- [Read crypto futures and open interest](https://docs.siebly.com/hyperliquid/guides/crypto-futures-api.html)
- [Compare crypto funding rates](https://docs.siebly.com/hyperliquid/guides/crypto-funding-rate-api.html)

## Frequently asked questions

### How do I get Bitget market data with TypeScript or JavaScript?

Install bitget-api and create a RestClientV3. Pass SPOT, USDT-FUTURES, USDC-FUTURES or COIN-FUTURES as the category to read prices, order books, candles and trades.

### Does the Bitget API need an API key for public market data?

No. The public market data requests in this guide work without credentials. The program does not place orders or access private account data.

### How do I read Bitget USDC Futures prices?

Use the USDC-FUTURES category. USDC perpetual symbols end in PERP, for example BTCPERP.

### Can I download Bitget mark price and index price candles?

Yes. Futures candle requests accept a type of MARKET, MARK or INDEX. The complete program exposes these through its price-type option.

### Can the same program read Bitget demo market data?

Yes. Run it with the demo option, or construct BitgetMarketData with true, to use the SDK's demo trading setting.

[Siebly SDKs](https://siebly.io/) · [Siebly documentation and SDKs](https://siebly.com/) · [Bitget Node.js guide](https://docs.siebly.com/bitget/guides/bitget-api-nodejs.html)

## Bitget Order Book API guide {#bitget-order-book-api}

See the [Bitget Order Book API guide](/guides/bitget-order-book-api).

## Bitget Technical Indicators API guide {#bitget-technical-indicators-api}

To calculate RSI, MACD, moving averages and other indicators, see the [Bitget Technical Indicators API guide](/guides/bitget-technical-indicators-api).
