---
title: "Hyperliquid API Market Data in TypeScript & JavaScript"
titleTemplate: ":title | Siebly Docs"
description: "Get Hyperliquid API market data in Node.js and TypeScript: prices, perpetuals, Spot, HIP-3, order books, open interest, candles and funding, with a downloadable market explorer."
faq:
  - q: "How do I get Hyperliquid market data with JavaScript?"
    a: "Install @siebly/hyperliquid-api and use RestClient to read mid prices, order books, candles, recent trades, open interest and funding. Use WebsocketClient to receive continuous updates."
  - q: "Does the Hyperliquid API require a wallet or API key for market data?"
    a: "No. The public market data requests in this guide are read-only and do not need a wallet address, private key or API key."
  - q: "How do I get data for all Hyperliquid markets, including Spot and HIP-3?"
    a: "Call getPerpAssetContexts for the main perpetuals, pass each HIP-3 DEX name returned by getPerpDexs to the same method, and call getSpotAssetContexts for Spot markets."
  - q: "How much historical candle data does the Hyperliquid API return?"
    a: "Hyperliquid returns only the most recent 5,000 candles for a market and interval. Store candles as they arrive if your application needs a longer history."
  - q: "How do I download Hyperliquid market data to CSV?"
    a: "Run the export command in this guide to save market catalogues, candles and funding history as CSV and JSON files, or download CSV files from the local dashboard."
---

# Hyperliquid API market data with the SDK {#market-data}

The [Hyperliquid TypeScript SDK](https://www.npmjs.com/package/@siebly/hyperliquid-api) from [Siebly](https://siebly.com) reads public market data across perpetual, HIP-3 and Spot markets. See the [market data explorer](#hyperliquid-market-data-api) for a complete application.

Use `RestClient` for public HTTP requests. These examples do not need account credentials.

These REST examples read a snapshot or historical data. Use [WebSocket subscriptions](/guides/websockets) for ongoing price and order-book updates instead of polling REST.

## Mid prices

<<< @/../examples/first-call.ts

An empty book falls back to the last trade price. Spot mids are included when `dex` is omitted or empty. Use the optional `dex` parameter to query a specific perpetual DEX.

[Method reference: getAllMids](/api/classes/RestClient#getallmids)

## L2 order book

<<< @/../examples/order-book.ts

The response can be `null`, so check it before reading `levels`. The two arrays contain bids and asks, with up to 20 levels per side. Optional `nSigFigs` and `mantissa` parameters control aggregation. To compare order books across exchanges, see the [crypto order book API guide](/guides/crypto-order-book-api).

The example prints the best bid and ask, or `null` for an empty side. A level contains `px` (price), `sz` (size) and `n` (number of orders). Prices and sizes are decimal strings. Illustrative output:

```json
{
  "bestBid": { "px": "65000", "sz": "0.42", "n": 3 },
  "bestAsk": { "px": "65001", "sz": "0.15", "n": 2 }
}
```

[getOrderBook reference](/api/classes/RestClient#getorderbook) · [Request parameters](/api/interfaces/GetOrderBookRequest) · [Response fields](/api/interfaces/OrderBookResponse)

## Recent trades {#recent-trades}

<<< @/../examples/recent-trades.ts

`getRecentTrades()` returns the latest public trades for one coin, newest first. In a check on 27 November 2026 it returned the last 10 BTC trades. Each trade has `px` and `sz` as decimal strings, `time` in milliseconds, `side` (`B` for bid, `A` for ask), a trade id `tid`, the transaction `hash` and the two counterparty addresses in `users`. The request has weight 20, plus extra weight per 20 trades returned, so subscribe to `trades` on [WebSocket](/guides/websockets) instead of polling it.

To collect and record trades from Hyperliquid and nine other exchanges, see the [crypto trades API guide](/guides/crypto-trades-api).

[getRecentTrades reference](/api/classes/RestClient#getrecenttrades) · [Response fields](/api/interfaces/Trade)

## Candle history

<<< @/../examples/candles.ts

This example requests hourly BTC candles starting 24 hours ago. Times are Unix milliseconds. Only the most recent 5,000 candles are available. To download a date range from several exchanges and export it to CSV, see the [historical crypto data API guide](/guides/historical-crypto-data-api). For live candles and custom chart intervals, see the [crypto OHLCV API guide](/guides/crypto-ohlcv-api).

[getCandles reference](/api/classes/RestClient#getcandles) · [Request parameters](/api/interfaces/GetCandlesRequest) · [Candle response](/api/interfaces/Candle)

## Funding rates

<<< @/../examples/funding-rates.ts

Hyperliquid settles perpetual funding every hour, so the `funding` field from `getPerpAssetContexts` and each `fundingRate` from `getFundingHistory` are hourly rates. Multiply by 8 for an 8-hour equivalent and by `24 * 365` to annualise. Treating the hourly value as an 8-hour rate understates it by a factor of 8.

`getPredictedFundingRates` returns a rate per venue with `fundingIntervalHours`. Divide by that interval before you compare venues that settle on different schedules. A venue entry can be `null`.

[getFundingHistory reference](/api/classes/RestClient#getfundinghistory) · [getPredictedFundingRates reference](/api/classes/RestClient#getpredictedfundingrates) · [Crypto funding rate API for 10 exchanges](/guides/crypto-funding-rate-api)

## Build a Hyperliquid market data API and explorer {#hyperliquid-market-data-api}

The following Node.js program combines Hyperliquid perpetual, HIP-3 and Spot markets into one searchable catalogue. Use it to filter and sort every active market, inspect a single market, download CSV and JSON files, or run a local browser dashboard and JSON API.

### Install and run

Create a project with Node.js 22.18 or later, which can run TypeScript files directly:

```bash
mkdir hyperliquid-market-data
cd hyperliquid-market-data
npm init -y
npm pkg set type=module
npm install @siebly/hyperliquid-api
npm install --save-dev typescript @types/node
```

Copy the complete program at the end of this section into `hyperliquid-market-data-api.ts`, then run one of these commands:

```bash
node hyperliquid-market-data-api.ts markets --limit 20
node hyperliquid-market-data-api.ts markets --type spot --search HYPE
node hyperliquid-market-data-api.ts markets --type hip3 --dex xyz --sort openInterestValue
node hyperliquid-market-data-api.ts markets --type perpetual --sort fundingHourly --min-volume 1000000
node hyperliquid-market-data-api.ts detail --market "HYPE/USDC" --interval 15m --candles 96
node hyperliquid-market-data-api.ts detail --market perp:BTC --days 30
node hyperliquid-market-data-api.ts export --market BTC --out ./hyperliquid-data
node hyperliquid-market-data-api.ts serve --port 8080
```

### Filter and sort markets

| Option | Meaning |
| --- | --- |
| `--type` | `all` (default), `perpetual` for the main perpetual DEX, `hip3` or `spot` |
| `--dex` | Name of a HIP-3 DEX, such as `xyz` |
| `--search` | Case-insensitive match against the readable symbol or API coin name |
| `--min-volume` | Minimum 24-hour trading volume in the market's quote or collateral currency |
| `--sort` | `volume24h` (default), `change24hPercent`, `openInterestValue`, `fundingHourly`, `price` or `symbol` |
| `--order` | `asc` or `desc`; symbols default to ascending and other fields to descending |
| `--limit`, `--offset` | Page of results; the default limit is 50, except for exports, which default to 5,000 |
| `--format` | `table` (default) or `json` for the `markets` command |

Each market has an unambiguous `id`: `perp:BTC`, `spot:@107` or `hip3:xyz:XYZ100`. The `detail` command accepts this ID, the API coin name or a readable Spot pair. If a name matches more than one market, the program lists the matching IDs.

Perpetual contexts match metadata by array position, which is retained while skipping delisted markets. Spot contexts are matched by coin name because their order can differ from the metadata. The price field uses the mid price and falls back to the mark price. Fields that do not apply to Spot, such as funding and open interest, are `null`. Markets from different HIP-3 DEXs can use different collateral tokens, so check `quote` before comparing their values.

### Inspect order book depth, candles, trades and funding

For one market, the program requests the L2 order book, candles and recent trades together. Perpetual markets also include funding history.

- **Order book:** best bid and ask, spread in price units and basis points, and bid and ask depth across all returned levels and within 0.5% and 1% of the midpoint. Depth covers only the levels returned by the API.
- **Candles:** OHLCV data and trade counts, with a `closed` flag so you can exclude the unfinished candle. Use `--interval` (default `1h`) and `--candles` (default 48, maximum 1,000). Weekly intervals start on a schedule that may differ from the requested start, so the returned count can vary.
- **Recent trades:** buy and sell volume and the volume-weighted price of the returned public trades only.
- **Funding:** paginated hourly settlements for `--days` from 1 to 90 (default 3), with cumulative and average rates. The current funding rate is converted to eight-hour and annualised equivalents. Check `funding.complete` to see whether every requested settlement was retrieved.

### Export data

`export` saves `markets.json` and `markets.csv` using the same filters and sorting as `markets`. Add `--market` to save that market's full details to `market.json`, its candles to `candles.csv` and, for perpetuals, its funding history to `funding.csv`. Running the command again overwrites files with the same names in the selected directory.

### Serve the dashboard and JSON API

Open `http://127.0.0.1:8080` after starting `serve`. The dashboard refreshes every 30 seconds and opens market details when you select a market. The server listens only on `127.0.0.1`.

| Endpoint | Response |
| --- | --- |
| `/api/markets?type=spot&limit=20` | Filtered markets, total count and any unavailable DEXs |
| `/api/markets.csv?type=hip3` | Matching markets as a CSV download |
| `/api/market?market=perp%3ABTC&interval=1h&days=7` | Details for one market as JSON |
| `/api/market.csv?market=spot%3A%40107` | Candles for one market as a CSV download |
| `/health` | Server health |

HTTP filters use `minVolume` instead of the command-line `--min-volume`. A WebSocket stream is a better fit when you need every price change; see the [Hyperliquid WebSocket guide](/guides/websockets).



### Reuse the market data reader

Another module can import `HyperliquidMarketData`, `filterMarkets` and `createMarketDataServer` from this file. Call `catalogue()` for all markets or `detail()` for a single market. Importing the program does not start the command-line interface.

### Caching and rate limits

The catalogue is cached for 30 seconds and each market detail response for 15 seconds. Concurrent requests for the same data share one pending request. HIP-3 DEXs are read with at most three concurrent requests. If one HIP-3 DEX fails, the catalogue returns the remaining markets and names the failed DEX in `unavailable`. See [rate limits](/guides/rate-limits) and [error handling](/guides/errors).

### Complete Hyperliquid market data program

<<< @/../examples/hyperliquid-market-data-api.ts

## Asset names

Use `BTC` for a native perpetual, `@107` for a native Spot identifier, or a `dex:COIN` name for a HIP-3 market. `getOrderBook`, `getCandles` and `getFundingHistory` can resolve readable Spot aliases through metadata. Other Info methods and stream subscriptions pass `coin` through unchanged.

## HIP-3 perp DEXs {#hip-3}

HIP-3 DEXs are builder-deployed perpetual exchanges that run beside the main perp DEX. `getPerpDexs` lists them, with `null` in the first slot for the main DEX. `getPerpAssetContexts` returns the markets and live contexts of one DEX when you pass its name as `dex`. Market names carry the DEX prefix, such as `xyz:XYZ100`.

<<< @/../examples/hip3-dexs.ts

Account reads are per DEX too. `getPerpAccountSummary` without `dex` answers for the main perp DEX only, so an account that trades on a HIP-3 DEX can look flat there. Ask each DEX by name, as the loop above does. Some DEXs currently list only delisted markets, so check `isDelisted` before you show them.

See the [complete Hyperliquid HIP-3 API guide](/guides/hyperliquid-hip3-api) for market categories, open interest caps, live streams and orders.

[getPerpDexs reference](/api/classes/RestClient#getperpdexs) · [getPerpAssetContexts reference](/api/classes/RestClient#getperpassetcontexts) · [getPerpAccountSummary reference](/api/classes/RestClient#getperpaccountsummary)

## Asset IDs {#asset-ids}

Orders, cancels and leverage updates identify a market by a numeric asset ID. Order methods in the SDK accept a readable name and resolve it for you. Call `resolveAsset` when you need the ID itself, for example to match `asset` fields in raw actions or logs.

<<< @/../examples/asset-ids.ts

A native perpetual uses its index in `meta.universe`, so `BTC` is `0`. A Spot pair is `10000` plus its spot index, so `HYPE/USDC` (`@107`) is `10107`. Take the spot index from the pair's `index` field in `spotMeta.universe`, not from its position in the array: the indices have gaps, so `universe[142]` is currently `@144`, not `@142`. A HIP-3 market is `100000 + dexIndex * 10000 + index`, where `dexIndex` is the DEX's position in `perpDexs`. `xyz` is currently `110000` and `flx` is `120000`, so hard-coding one DEX's offset sends orders for other DEXs to the wrong market.

The resolver caches metadata. Call `refreshAssetMetadata` after a new listing or a new HIP-3 DEX.

[resolveAsset reference](/api/classes/RestClient#resolveasset) · [getPerpDexs reference](/api/classes/RestClient#getperpdexs)

[Hyperliquid tutorial](https://siebly.io/sdk/hyperliquid/javascript/tutorial)

## Hyperliquid and other exchanges: market data guides

- [List crypto trading pairs and map symbols](/guides/crypto-trading-pairs-api)
- [Get Bitcoin and crypto prices](/guides/crypto-price-api)
- [Bitcoin API](/guides/bitcoin-api)
- [Ethereum API](/guides/ethereum-api)
- [Solana API](/guides/solana-api)
- [XRP API](/guides/xrp-api)
- [Cardano API](/guides/cardano-api)
- [HYPE price API](/guides/hype-api)
- [Read crypto futures and open interest](/guides/crypto-futures-api)

## Frequently asked questions

### How do I get Hyperliquid market data with JavaScript?

Install @siebly/hyperliquid-api and use RestClient to read mid prices, order books, candles, recent trades, open interest and funding. Use WebsocketClient to receive continuous updates.

### Does the Hyperliquid API require a wallet or API key for market data?

No. The public market data requests in this guide are read-only and do not need a wallet address, private key or API key.

### How do I get data for all Hyperliquid markets, including Spot and HIP-3?

Call getPerpAssetContexts for the main perpetuals, pass each HIP-3 DEX name returned by getPerpDexs to the same method, and call getSpotAssetContexts for Spot markets.

### How much historical candle data does the Hyperliquid API return?

Hyperliquid returns only the most recent 5,000 candles for a market and interval. Store candles as they arrive if your application needs a longer history.

### How do I download Hyperliquid market data to CSV?

Run the export command in this guide to save market catalogues, candles and funding history as CSV and JSON files, or download CSV files from the local dashboard.

## More Hyperliquid market data {#hyperliquid-chart-api}

See the [Hyperliquid chart API guide](/guides/hyperliquid-chart-api).

Start with the installation instructions and examples for the [Hyperliquid TypeScript and JavaScript SDK](https://docs.siebly.com/hyperliquid/).
