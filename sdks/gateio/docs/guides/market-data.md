---
title: "Gate.io market data API in TypeScript: Spot, Futures and options"
titleTemplate: ":title | Siebly Docs"
description: "Use the Gate.io API with the gateio-api TypeScript and JavaScript SDK to explore Spot, Futures and options markets, order books, funding and historical crypto data, and export CSV and JSON."
faq:
  - q: "How do I download Gate.io historical data in Node.js?"
    a: "Use the RestClient from gateio-api. Call getSpotCandles() for Spot candles or getFuturesCandles() for Futures candles, and split long time ranges into pages of up to 1,000 candles."
  - q: "Does downloading Gate.io historical candles require an API key?"
    a: "No. The Gate.io candle, mark price, index price and funding rate history used in this guide is public market data."
  - q: "How far back can I download Gate.io candles?"
    a: "The Gate.io candlestick endpoints return the most recent 10,000 candles for the selected interval. Use a larger interval, such as one hour or one day, to download a longer period."
  - q: "Can I export Gate.io data to a spreadsheet?"
    a: "Yes. The downloader writes candles.csv, funding.csv and optional mark and index price data to CSV files, which you can open in a spreadsheet or load into a database."
  - q: "How do I get a Gate.io options chain with TypeScript?"
    a: "Call getOptionsExpirationTimes(), getOptionsContracts() and getOptionsTickers() on the gateio-api RestClient. The options command in this guide combines these responses for a selected expiry."
  - q: "Can the Gate.io API return Futures mark price and index price candles?"
    a: "Yes. Pass mark_ or index_ before the contract name to getFuturesCandles(), or set the candle price type in the complete program."
  - q: "How do I read Gate.io funding rates and open interest?"
    a: "Use getFuturesContract(), getFuturesTickers() and getFundingRates(). The funding command combines the current data with historical funding rates."
---

# Public market data

Use `RestClient` without credentials for public data. Spot pair names use underscores, such as `BTC_USDT`. Select products explicitly: perpetual-futures methods also require a settlement currency, and their quantities represent contracts rather than Spot units.

## Read pair rules and market data

Install `gateio-api` and save this as `market-data.ts`:

<<< @/../examples/market-data.ts

Run it on Node.js 24, or compile it with your TypeScript project:

```sh
node market-data.ts
```

The example prints pair metadata, a ten-level order-book snapshot and five one-minute candles. Methods return the API response body directly: some return objects, others arrays. Do not add a `.data` access to these REST results.

## Check pair rules

Read `precision`, `amount_precision`, `min_base_amount`, `min_quote_amount` and `trade_status` from `getSpotCurrencyPair()` before submitting an order. Respect the other applicable limits returned for the pair.

Spot limit-order amounts are in the base currency. For Spot market orders, buy amounts are in quote currency and sell amounts are in base currency. Keep decimal amounts as strings when sending requests and use decimal-safe calculations when applying precision rules.

## Candles

`getSpotCandles()` returns tuples containing timestamp, quote volume, close, high, low, open, base volume and the window-closed flag. Use the [SpotCandle type](/api/type-aliases/SpotCandle) for the field order rather than assuming it matches another exchange. A candle still in progress can change.

## Download Gate.io historical data to CSV and JSON {#gateio-historical-data}

Download OHLCV candles for up to ten Gate.io markets in one run. The program combines Spot pairs, USDT-settled perpetual futures and BTC-settled perpetual futures, and also downloads funding rate history for Futures. It uses public endpoints, so no API key is required.

Use Node.js 24 and install the [Gate.io TypeScript SDK](https://www.npmjs.com/package/gateio-api) from [Siebly](https://siebly.io):

```sh
mkdir gateio-download
cd gateio-download
npm init -y
npm pkg set type=module
npm install gateio-api
```

Save the following program as `gateio-historical-data.ts`:

<<< @/../examples/gateio-historical-data.ts

### Choose markets and a time range

```sh
node gateio-historical-data.ts --markets spot:BTC_USDT,usdt:BTC_USDT,btc:BTC_USD --from 2026-12-28 --to 2026-12-29 --interval 1m --references --resample 15m --out december-data
```

The start is inclusive and the end is exclusive. All times are UTC. The program adjusts the range inwards to whole candle intervals and excludes the current, unfinished candle.

| Option | Default | Description |
| --- | --- | --- |
| `--markets` | `spot:BTC_USDT,usdt:BTC_USDT` | Comma-separated markets prefixed with `spot:`, `usdt:` or `btc:` |
| `--interval` | `1h` | `1m`, `5m`, `15m`, `30m`, `1h`, `4h` or `1d` |
| `--days` | `3` | Number of recent days to download |
| `--from`, `--to` | Off | Explicit UTC date range, used instead of `--days` |
| `--references` | Off | Also download Futures mark price and index price candles |
| `--resample` | Off | Aggregate downloaded candles into a larger interval |
| `--out` | `gateio-history` | Output directory |
| `--resume` | Off | Continue the download saved in the output directory |
| `--overwrite` | Off | Start a new download in an existing output directory |

### Exported files

| File | Contents |
| --- | --- |
| `candles.csv` | One row per market and candle, with open, high, low, close, volume and turnover |
| `funding.csv` | Funding rate history for each Futures contract |
| `references.csv` | Futures trade, mark and index closing prices aligned by time; contains only a header unless you use `--references` |
| `resampled-15m.csv` | Aggregated candles, named after the chosen `--resample` interval |
| `data.json` | All exported data, market metadata and a gap report for each market |

Spot volume is the amount of the base currency and Spot turnover is the amount of the quote currency. Futures volume is measured in contracts. The JSON metadata includes each contract's multiplier, which you can use when converting contract quantities.

### How pagination and data checks work

The program requests up to 1,000 candles per page, removes duplicates, sorts the results and validates the OHLC values. It retries temporary network failures, rate limits and server errors up to four times with increasing delays. Each completed page is saved immediately.

Gate.io returns only the most recent 10,000 candles for an interval. For example, one-minute candles cover less than a week. Choose a larger interval for a longer history. If `--from` is too old, the program stops before downloading and explains which options to change.

Funding history is requested in windows of up to 30 days. Gate.io retains funding history for 180 days; the program limits its funding requests to the last 179 days and records the available starting time in `fundingAvailableFrom`. Candles are still downloaded for the older part of the range.

Missing candles are reported as gaps and are not filled with invented prices. `fundingSum` is the arithmetic sum of the recorded funding rates in the requested range.

### Resume an interrupted download

```sh
node gateio-historical-data.ts --out december-data --resume --resample 1h
```

The output directory stores the original settings and downloaded pages in its `.cache` subdirectory. Resuming downloads only the missing pages and uses the same time range, even if the original command used `--days`. You can choose a different `--resample` interval when resuming to create another aggregated file. Keep the cache until you no longer need to resume.

The program refuses to overwrite an existing download unless you pass `--overwrite`, which discards the saved pages and replaces the exported files when the new download finishes.

### Aggregate candles into larger intervals

Resampled candles are aligned to UTC boundaries. Each one takes the first open, the highest high, the lowest low and the last close, and adds together volume and turnover. The `complete` column is `false` if the group is missing candles, for example because the requested range starts or ends partway through that interval.

### After downloading

Use [WebSocket streams](/guides/websockets) to receive live market data after downloading history. To read private account data, see [Authentication](/guides/authentication). Store API credentials on your server, restrict each key with a strict IP whitelist and grant only the minimum permissions required.

## Order books {#order-books}

`getSpotOrderBook()` returns bids and asks as `[price, amount]` pairs. Set `with_id: true` to request the snapshot ID. A REST snapshot does not maintain a live book.

For incremental books, buffer `spot.order_book_update` events while fetching a snapshot, then apply updates using the IDs and sequencing rules in the [Spot WebSocket documentation](https://www.gate.com/docs/developers/apiv4/ws/en/#how-to-maintain-local-order-book). Rebuild after a gap before using the book for decisions.

[Streaming](/guides/websockets) · [getSpotTicker reference](/api/classes/RestClient#getspotticker) · [getSpotCurrencyPair reference](/api/classes/RestClient#getspotcurrencypair)

## Explore Gate.io Spot, Futures and options market data {#gateio-market-data-api}

Use the [gateio-api](https://www.npmjs.com/package/gateio-api) Gate.io TypeScript SDK to list active markets, read order books, download historical candles and public trades, inspect funding and open interest, and browse options chains. The complete program is a command-line tool, a reusable module and a local dashboard. It reads public market data and needs no API key.

```sh
npm install gateio-api
```

Save the [complete program](#complete-gateio-market-data-program) as `gateio-market-data-api.mts` and run it with Node.js 24:

```sh
node gateio-market-data-api.mts markets --type spot --quote USDT --search BTC --limit 10
node gateio-market-data-api.mts markets --type usdt-futures --sort funding --format csv > gateio-futures.csv
node gateio-market-data-api.mts markets --type btc-futures
node gateio-market-data-api.mts markets --type usd1-futures
```

Set `--type` to `spot`, `usdt-futures`, `btc-futures` or `usd1-futures`. Use symbols such as `BTC_USDT` or `BTC/USDT`. BTC-settled inverse Futures use symbols such as `BTC_USD`. Sort markets by `turnover`, `change`, `spread`, `funding`, `interest` or `symbol`. Filter with `--quote`, `--search`, `--min-turnover` and `--max-spread` (in basis points). Set `--quote ALL` to include every quote currency. Compare turnover only within one category and quote currency.

### Read Gate.io order book depth

```sh
node gateio-market-data-api.mts book --type spot --symbol BTC_USDT --limit 10 --amount 0.5
node gateio-market-data-api.mts book --type usdt-futures --symbol ETH_USDT --limit 20 --amount 100
node gateio-market-data-api.mts book --type btc-futures --symbol BTC_USD --format csv
```

The program sorts both sides of the order book and reports cumulative size, the spread in basis points, imbalance across the displayed levels and depth near the mid price. Add `--amount` to estimate the average price against up to the requested number of levels, or 100 levels if that is greater. For Spot, the amount is in the base asset. For Futures, it is in contracts; linear contract estimates also include the contract size returned by Gate.io. No order is sent.

### Download Gate.io market, mark and index candles

```sh
node gateio-market-data-api.mts candles --type spot --symbol BTC_USDT --interval 1m --limit 1200 --closed-only --format csv > gateio-candles.csv
node gateio-market-data-api.mts candles --type usdt-futures --symbol ETH_USDT --price-type mark --interval 1h --limit 48
node gateio-market-data-api.mts candles --type usdt-futures --symbol BTC_USDT --price-type index --interval 1h --limit 24 --group 3
node gateio-market-data-api.mts candles --type spot --symbol BTC_USDT --interval 1h --start 2026-12-28T00:00:00Z --end 2026-12-29T00:00:00Z
```

The program pages through historical candles, removes duplicates and returns candles in chronological order. The end time is exclusive. Available intervals are `1m`, `5m`, `15m`, `30m`, `1h`, `4h`, `8h` and `1d`. Gate.io provides only the most recent 10,000 candles for an interval. Futures support `--price-type market`, `mark` or `index`. Add `--closed-only` to omit incomplete candles, or use `--group` to combine candles into larger UTC-aligned intervals. JSON output includes an OHLCV summary and reports gaps between returned candles without filling them.

### Read Gate.io trades, funding and open interest

```sh
node gateio-market-data-api.mts trades --type spot --symbol BTC_USDT --limit 100 --min-size 0.01
node gateio-market-data-api.mts trades --type usdt-futures --symbol BTC_USDT --limit 100
node gateio-market-data-api.mts funding --type usdt-futures --symbol BTC_USDT --limit 30 --format csv > gateio-funding.csv
```

The trades command reads up to 1,000 recent public trades and summarises buy and sell size. For Futures, Gate.io uses negative sizes for sell trades; the program converts these to a side and a positive size. The funding command returns current funding, the next funding time, mark and index prices, open interest in contracts and up to 100 historical funding rates. It defaults to USDT Futures.

### Read a Gate.io options chain

```sh
node gateio-market-data-api.mts options --symbol BTC_USDT --limit 20
node gateio-market-data-api.mts options --symbol ETH_USDT --option put --range 10 --format csv > gateio-puts.csv
```

The options command reads the nearest expiry by default and lists the available expiry dates. Pass one of those dates with `--expiry`, for example `--expiry 2027-01-29`. Filter calls or puts with `--option`, and use `--range` to limit the percentage distance from the underlying price. The program selects the strikes nearest the underlying price and includes bids, asks, implied volatility, Greeks and open interest.

### Compare and record Spot and Futures prices

```sh
node gateio-market-data-api.mts compare --base BTC --quote USDT --format csv
node gateio-market-data-api.mts record --base BTC,ETH,SOL --count 10 --seconds 60 --file data/gateio.jsonl
```

`compare` reads Spot for the chosen quote currency and matching Futures markets. For Bitcoin quoted in USDT or USD, it also includes BTC-settled inverse Futures, which are quoted in USD; this comparison does not adjust for differences between USD and USDT. It calculates differences from the last Spot price. If a Futures category is unavailable, the other results are still returned. `record` appends these comparisons to a JSON Lines file until the requested count is reached or you press Ctrl+C.

### Run the local Gate.io dashboard

```sh
node gateio-market-data-api.mts serve --port 8787
curl 'http://127.0.0.1:8787/api/options?symbol=BTC_USDT&limit=5'
```

Open `http://127.0.0.1:8787` in a browser. The server listens only on the local computer. It provides API endpoints under `/api/` for `markets`, `book`, `candles`, `trades`, `funding`, `options` and `compare`. Add `format=csv` to download CSV. Identical requests share cached results for ten seconds.

Import `GateioMarketData` or `serveGateioMarketData` to reuse this program. For continuous updates, use [Gate.io WebSockets](/guides/websockets).

### Complete Gate.io market data program {#complete-gateio-market-data-program}

<<< @/../examples/gateio-market-data-api.ts

[Siebly SDKs](https://siebly.io/) · [Siebly documentation and SDKs](https://siebly.com/) · [Gate.io Node.js guide](https://docs.siebly.com/gateio/guides/gateio-api-nodejs.html)

## Gate.io and other exchanges: market data guides

- [List crypto trading pairs and map symbols](https://docs.siebly.com/hyperliquid/guides/crypto-trading-pairs-api.html)
- [Get Bitcoin and crypto prices](https://docs.siebly.com/hyperliquid/guides/crypto-price-api.html)
- [Read crypto order books and market depth](https://docs.siebly.com/hyperliquid/guides/crypto-order-book-api.html)
- [Read and record crypto trades](https://docs.siebly.com/hyperliquid/guides/crypto-trades-api.html)
- [Build live crypto candlestick charts](https://docs.siebly.com/hyperliquid/guides/crypto-ohlcv-api.html)
- [Download historical crypto data](https://docs.siebly.com/hyperliquid/guides/historical-crypto-data-api.html)
- [Read crypto futures and open interest](https://docs.siebly.com/hyperliquid/guides/crypto-futures-api.html)
- [Compare crypto funding rates](https://docs.siebly.com/hyperliquid/guides/crypto-funding-rate-api.html)

## Frequently asked questions

### How do I download Gate.io historical data in Node.js?

Use the RestClient from gateio-api. Call getSpotCandles() for Spot candles or getFuturesCandles() for Futures candles, and split long time ranges into pages of up to 1,000 candles.

### Does downloading Gate.io historical candles require an API key?

No. The Gate.io candle, mark price, index price and funding rate history used in this guide is public market data.

### How far back can I download Gate.io candles?

The Gate.io candlestick endpoints return the most recent 10,000 candles for the selected interval. Use a larger interval, such as one hour or one day, to download a longer period.

### Can I export Gate.io data to a spreadsheet?

Yes. The downloader writes candles.csv, funding.csv and optional mark and index price data to CSV files, which you can open in a spreadsheet or load into a database.

### How do I get a Gate.io options chain with TypeScript?

Call getOptionsExpirationTimes(), getOptionsContracts() and getOptionsTickers() on the gateio-api RestClient. The options command in this guide combines these responses for a selected expiry.

### Can the Gate.io API return Futures mark price and index price candles?

Yes. Pass mark_ or index_ before the contract name to getFuturesCandles(), or set the candle price type in the complete program.

### How do I read Gate.io funding rates and open interest?

Use getFuturesContract(), getFuturesTickers() and getFundingRates(). The funding command combines the current data with historical funding rates.

## More Gate.io market data guides {#gateio-historical-data-api}

See the [Gate.io historical data API guide](/guides/gateio-historical-data-api).

## Gate.io Order Book API guide {#gateio-order-book-api}

See the [Gate.io Order Book API guide](/guides/gateio-order-book-api).

## Gate.io Technical Indicators API guide {#gateio-technical-indicators-api}

To calculate RSI, MACD, moving averages and other indicators, see the [Gate.io Technical Indicators API guide](/guides/gateio-technical-indicators-api).
