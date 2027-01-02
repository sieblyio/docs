---
title: "Coinbase market data API in TypeScript: Spot, Futures and historical data"
titleTemplate: ":title | Siebly Docs"
description: "Use the Coinbase API with the coinbase-api TypeScript and JavaScript SDK to explore Spot and Futures products, order books and trades, stream live prices and download historical crypto data to CSV and JSON."
faq:
  - q: "How do I get historical crypto data from the Coinbase API?"
    a: "Call getPublicProductCandles() on CBAdvancedTradeClient from coinbase-api with a product ID, Unix start and end times in seconds, and a granularity. Split long ranges into pages of up to 300 candles."
  - q: "Does the Coinbase historical data API require an API key?"
    a: "No. The public Advanced Trade candle endpoint used by getPublicProductCandles() does not require credentials. Account, order and portfolio data require authentication."
  - q: "Can I download Coinbase historical prices as CSV?"
    a: "Yes. The downloader in this guide saves candles for several products to candles.csv and candles.json, and reports missing intervals in summary.json."
  - q: "Why are some Coinbase candles missing?"
    a: "Coinbase can omit an interval when there were no trades for that product. The downloader reports these gaps and does not invent replacement candles."
  - q: "How do I compare Coinbase Spot and Futures prices?"
    a: "Use the compare command in the Coinbase market data program. It reads Spot and Futures order books and calculates the difference between Futures and Spot prices for the same quote currency."
  - q: "Can I save live Coinbase WebSocket data without an API key?"
    a: "Yes. The stream command reads public ticker, market trade or candle updates for several products and can append them to a JSON Lines file."
---

# Market data

Advanced Trade has separate public and authenticated market-data methods. For requests without credentials, choose methods with `Public` in the name. `getProduct()`, `getProductBook()`, `getProducts()` and `getBestBidAsk()` use private routes even though they return market data.

## Product and price

<<< @/../examples/first-call.ts

Use `getPublicProducts()` to discover products. Product metadata includes price and size increments, minimum sizes and trading restrictions. Keep decimal quantities as strings and validate against the current product rules before building an order.

## Order book

<<< @/../examples/order-book.ts

The response contains `pricebook`, with bids, asks, product ID and time. This is a snapshot, not a maintained local book. Use the `level2` [WebSocket channel](/guides/websockets) for ongoing updates, following its snapshot and sequence rules.

## Candles and trades

- `getPublicProductCandles()` takes `product_id`, Unix-second `start` and `end` strings, and a supported `granularity` such as `ONE_MINUTE`.
- `getPublicMarketTrades()` takes `product_id` and `limit`, with optional time bounds.
- `getServerTime()` returns the server's ISO and epoch timestamps.

Public endpoints can return cached data. Do not treat a successful response as proof that the price is fresh enough for trading. Check timestamps and use streams for time-sensitive changes.

## Download historical Coinbase data {#historical-coinbase-data}

The [`coinbase-api`](https://www.npmjs.com/package/coinbase-api) SDK from [Siebly](https://siebly.io) reads historical OHLCV candles from Coinbase Advanced Trade. The following downloader retrieves several products, splits long date ranges into pages, retries temporary failures and saves progress so that an interrupted download can resume. It uses public endpoints and needs no API key.

Install the SDK in a Node.js 24 project using ES modules:

```sh
npm install coinbase-api
npm pkg set type=module
```

Save the program as `coinbase-historical-candles.ts`:

<<< @/../examples/coinbase-historical-candles.ts

```sh
# Last seven days of hourly candles for three products
node coinbase-historical-candles.ts --products BTC-USD,ETH-USD,SOL-USD --interval 1h --days 7

# A fixed UTC range, from 28 December up to but excluding 30 December
node coinbase-historical-candles.ts --products BTC-USD,ETH-USD --interval 5m --from 2026-12-28 --to 2026-12-30 --out btc-eth

# Resume the same download after an interruption
node coinbase-historical-candles.ts --products BTC-USD,ETH-USD --interval 5m --from 2026-12-28 --to 2026-12-30 --out btc-eth --resume
```

Use a date (`2026-12-28`) or a UTC timestamp (`2026-12-28T12:00:00Z`) for `--from` and `--to`. The program narrows the range to whole intervals and downloads only candles that had closed according to Coinbase server time. It supports up to 10 products and 200,000 candles per run.

### Coinbase candle intervals

| `--interval` | API granularity |
| --- | --- |
| `1m`, `5m`, `15m`, `30m` | `ONE_MINUTE`, `FIVE_MINUTE`, `FIFTEEN_MINUTE`, `THIRTY_MINUTE` |
| `1h`, `2h`, `4h`, `6h` | `ONE_HOUR`, `TWO_HOUR`, `FOUR_HOUR`, `SIX_HOUR` |
| `1d` | `ONE_DAY` |

### Pagination and saved progress

Coinbase expects `start` and `end` as Unix timestamps in seconds, not milliseconds. Each request covers at most 300 candles and ends at the start of the last candle in that window. Coinbase normally returns the newest candle first; the program sorts candles from oldest to newest and removes duplicates by timestamp.

Each completed page is saved in the output directory's `.cache` folder. To resume, repeat the command with the same products, interval, fixed range and output directory, and add `--resume`. Running without `--resume` clears that folder and starts again. Do not run two downloads into the same output directory at the same time.

The downloader retries HTTP 429 responses, server errors and common network errors up to four times, with exponential backoff and jitter. Other errors, such as an invalid product ID, stop the program. See [Coinbase SDK errors](/guides/errors).

### CSV and JSON output

| File | Contents |
| --- | --- |
| `candles.csv` | One row per product and candle, with ISO 8601 UTC time, open, high, low, close and volume |
| `candles.json` | The requested range and the same candles as JSON, preserving Coinbase decimal strings |
| `summary.json` | Candle counts, missing intervals, first open, last close, high, low and total volume for each product |

The final three files are written after every product has downloaded successfully. If the program stops earlier, saved pages remain available for resuming. For Spot products, prices are in the quote currency and volume is in the base currency: for `BTC-USD`, volume is the amount of BTC.

### Read the CSV file

For a spreadsheet, open `candles.csv` directly. In Node.js, use `candles.json` to retain the original decimal strings:

```js
import { readFile } from 'node:fs/promises';

const data = JSON.parse(await readFile('btc-eth/candles.json', 'utf8'));
const bitcoin = data.candles.filter(
  (candle) => candle.product_id === 'BTC-USD',
);
console.log(bitcoin.slice(0, 5));
```

For ongoing price updates after downloading history, use [Coinbase WebSocket streams](/guides/websockets).

## Explore Coinbase Spot and Futures market data {#coinbase-market-data-api}

Use the [coinbase-api](https://www.npmjs.com/package/coinbase-api) Coinbase TypeScript SDK to discover Spot and Futures products, read trading rules, inspect order books and trades, download candles and save live WebSocket updates. The complete program is a command-line tool, a reusable module and a local dashboard. It uses public Advanced Trade endpoints and needs no API key.

```sh
npm install coinbase-api
```

Save the [complete program](#complete-coinbase-market-data-program) as `coinbase-market-data-api.mts` and run it with Node.js 24:

```sh
node coinbase-market-data-api.mts markets --quote USD --sort turnover --limit 10
node coinbase-market-data-api.mts markets --quote EUR --search BTC
node coinbase-market-data-api.mts markets --type futures --search BTC --format csv > coinbase-futures.csv
node coinbase-market-data-api.mts product --symbol BTC-USD
```

Set `--type` to `spot` (the default) or `futures`. Write product IDs as `BTC-USD` or `BTC/USD`. Use the Futures market list to find a Futures product ID. Sort products by `turnover`, `change`, `volume`, `funding`, `interest` or `symbol`, and use `--min-turnover`, `--search` and `--quote` to filter them. Set `--quote ALL` to include every quote currency. Compare turnover only within one quote currency. Add `--include-inactive` to include products that are disabled or restricted. Product availability can vary by region and account.

### Read Coinbase order book depth

```sh
node coinbase-market-data-api.mts book --symbol BTC-USD --limit 10 --amount 0.5
node coinbase-market-data-api.mts book --symbol ETH-EUR --limit 20 --format csv
```

The program sorts both sides of the order book and reports cumulative size, the spread in basis points, imbalance across the displayed levels and depth near the mid price. Add `--amount` to estimate the average price against up to the requested number of levels, or 200 levels if that is greater. For Futures, give the amount in contracts; the estimate multiplies by the contract size to calculate the notional value. No order is sent.

### Download and group Coinbase candles

```sh
node coinbase-market-data-api.mts candles --symbol BTC-USD --interval 1m --limit 600 --closed-only --format csv > coinbase-candles.csv
node coinbase-market-data-api.mts candles --symbol ETH-USD --interval 15m --start 2026-12-01T00:00:00Z --end 2026-12-02T00:00:00Z --limit 100
node coinbase-market-data-api.mts candles --symbol SOL-USD --interval 1h --limit 48 --group 3
```

The program pages through requests of up to 300 candles, retries temporary failures, removes duplicates and returns candles in chronological order. The end time is exclusive. Available intervals are `1m`, `5m`, `15m`, `30m`, `1h`, `2h`, `4h`, `6h` and `1d`. Use `--group` to combine candles into larger UTC-aligned intervals, and `--closed-only` to omit incomplete candles. JSON output includes an OHLCV summary, the standard deviation of returns between consecutive closed candles and a list of missing intervals. Missing candles are not filled in.

### Read Coinbase trades and Futures open interest

```sh
node coinbase-market-data-api.mts trades --symbol BTC-USD --limit 100 --min-size 0.01
node coinbase-market-data-api.mts trades --symbol BTC-USD --start 2026-12-29T12:00:00Z --end 2026-12-29T12:05:00Z
node coinbase-market-data-api.mts funding --type futures --limit 20 --format csv
```

The trades command returns up to 1,000 public trades and summarises maker and taker sides. Coinbase reports the maker side of each trade, so the program derives the opposite taker side. The funding command lists Futures contracts with their contract sizes, expiry times and any open interest or funding data returned in the public product details. Unavailable values are `null`.

### Compare and record Coinbase prices

```sh
node coinbase-market-data-api.mts compare --base BTC --format csv
node coinbase-market-data-api.mts compare --base ETH --quote USD
node coinbase-market-data-api.mts record --base BTC,ETH,SOL --count 10 --seconds 60 --file data/coinbase.jsonl
```

By default, `compare` reads Spot products quoted in USD, USDC, EUR and GBP, together with up to three Futures contracts ranked by turnover. It calculates each Futures mid price's difference from Spot only when both use the same quote currency. Prices are not converted between currencies. If one order book is unavailable, the other results are still returned. `record` appends these comparisons to a JSON Lines file until the requested count is reached or you press Ctrl+C.

### Stream live Coinbase prices and trades

```sh
node coinbase-market-data-api.mts stream --symbol BTC-USD,ETH-USD --channel ticker --seconds 30
node coinbase-market-data-api.mts stream --symbol BTC-USD --channel market_trades --seconds 60 --file data/coinbase-trades.jsonl
node coinbase-market-data-api.mts stream --symbol BTC-USD --channel candles --seconds 60
```

The stream command subscribes to up to 20 products and writes each WebSocket update as JSON Lines. Add `--file` to append the updates to a file. The SDK reconnects the connection automatically. Updates missed during a disconnection are not restored; use the candle and trade commands to recover missing data. See [Coinbase WebSockets](/guides/websockets) for more details.

### Run the local Coinbase dashboard

```sh
node coinbase-market-data-api.mts serve --port 8787
curl 'http://127.0.0.1:8787/api/candles?symbol=ETH-USD&limit=5'
```

Open `http://127.0.0.1:8787` in a browser. The server listens only on the local computer. It provides API endpoints under `/api/` for `markets`, `product`, `book`, `candles`, `trades`, `funding` and `compare`. Add `format=csv` to download CSV. Identical requests share cached results for ten seconds.

Import `CoinbaseMarketData`, `serveCoinbaseMarketData` or `streamCoinbaseMarketData` to reuse this program.

### Complete Coinbase market data program {#complete-coinbase-market-data-program}

<<< @/../examples/coinbase-market-data-api.ts

[Siebly SDKs](https://siebly.io/) · [Siebly documentation and SDKs](https://siebly.com/) · [Coinbase Node.js guide](https://docs.siebly.com/coinbase/guides/coinbase-api-nodejs.html)

## Frequently asked questions

### How do I get historical crypto data from the Coinbase API?

Call getPublicProductCandles() on CBAdvancedTradeClient from coinbase-api with a product ID, Unix start and end times in seconds, and a granularity. Split long ranges into pages of up to 300 candles.

### Does the Coinbase historical data API require an API key?

No. The public Advanced Trade candle endpoint used by getPublicProductCandles() does not require credentials. Account, order and portfolio data require authentication.

### Can I download Coinbase historical prices as CSV?

Yes. The downloader in this guide saves candles for several products to candles.csv and candles.json, and reports missing intervals in summary.json.

### Why are some Coinbase candles missing?

Coinbase can omit an interval when there were no trades for that product. The downloader reports these gaps and does not invent replacement candles.

[Advanced Trade client reference](/api/classes/CBAdvancedTradeClient) · [Other API families](/products)

### How do I compare Coinbase Spot and Futures prices?

Use the compare command in the Coinbase market data program. It reads Spot and Futures order books and calculates the difference between Futures and Spot prices for the same quote currency.

### Can I save live Coinbase WebSocket data without an API key?

Yes. The stream command reads public ticker, market trade or candle updates for several products and can append them to a JSON Lines file.

## Coinbase and other exchanges: market data guides

- [List crypto trading pairs and map symbols](https://docs.siebly.com/hyperliquid/guides/crypto-trading-pairs-api.html)
- [Get Bitcoin and crypto prices](https://docs.siebly.com/hyperliquid/guides/crypto-price-api.html)
- [Read crypto order books and market depth](https://docs.siebly.com/hyperliquid/guides/crypto-order-book-api.html)
- [Read and record crypto trades](https://docs.siebly.com/hyperliquid/guides/crypto-trades-api.html)
- [Build live crypto candlestick charts](https://docs.siebly.com/hyperliquid/guides/crypto-ohlcv-api.html)
- [Download historical crypto data](https://docs.siebly.com/hyperliquid/guides/historical-crypto-data-api.html)
- [Read crypto futures and open interest](https://docs.siebly.com/hyperliquid/guides/crypto-futures-api.html)
- [Compare crypto funding rates](https://docs.siebly.com/hyperliquid/guides/crypto-funding-rate-api.html)

## More Coinbase market data {#coinbase-historical-data-api}

See the [Coinbase historical data API guide](/guides/coinbase-historical-data-api).

## Coinbase Order Book API guide {#coinbase-order-book-api}

See the [Coinbase Order Book API guide](/guides/coinbase-order-book-api).

## Coinbase Technical Indicators API guide {#coinbase-technical-indicators-api}

To calculate RSI, MACD, moving averages and other indicators, see the [Coinbase Technical Indicators API guide](/guides/coinbase-technical-indicators-api).
