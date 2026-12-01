---
title: "Hyperliquid API market data with the SDK"
description: "Read Hyperliquid API market data with the SDK over REST: mid prices, L2 order books, recent trades, candles and funding rates. No wallet required. JavaScript examples."
---

# Hyperliquid API market data with the SDK {#market-data}

Use `RestClient` for public HTTP requests. These examples do not need account credentials.

These REST examples read a snapshot or historical data. Use [WebSocket subscriptions](/guides/websockets) for ongoing price and order-book updates instead of polling REST.

## Mid prices

<<< @/../examples/first-call.ts

An empty book falls back to the last trade price. Spot mids are included when `dex` is omitted or empty. Use the optional `dex` parameter to query a specific perpetual DEX.

[Method reference: getAllMids](/api/classes/RestClient#getallmids)

## L2 order book

<<< @/../examples/order-book.ts

The response can be `null`, so check it before reading `levels`. The two arrays contain bids and asks, with up to 20 levels per side. Optional `nSigFigs` and `mantissa` parameters control aggregation.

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

[getRecentTrades reference](/api/classes/RestClient#getrecenttrades) · [Response fields](/api/interfaces/Trade)

## Candle history

<<< @/../examples/candles.ts

This example requests hourly BTC candles starting 24 hours ago. Times are Unix milliseconds. Only the most recent 5,000 candles are available.

[getCandles reference](/api/classes/RestClient#getcandles) · [Request parameters](/api/interfaces/GetCandlesRequest) · [Candle response](/api/interfaces/Candle)

## Funding rates

<<< @/../examples/funding-rates.ts

Hyperliquid settles perpetual funding every hour, so the `funding` field from `getPerpAssetContexts` and each `fundingRate` from `getFundingHistory` are hourly rates. Multiply by 8 for an 8-hour equivalent and by `24 * 365` to annualise. Treating the hourly value as an 8-hour rate understates it by a factor of 8.

`getPredictedFundingRates` returns a rate per venue with `fundingIntervalHours`. Divide by that interval before you compare venues that settle on different schedules. A venue entry can be `null`.

[getFundingHistory reference](/api/classes/RestClient#getfundinghistory) · [getPredictedFundingRates reference](/api/classes/RestClient#getpredictedfundingrates)

## Asset names

Use `BTC` for a native perpetual, `@107` for a native Spot identifier, or a `dex:COIN` name for a HIP-3 market. `getOrderBook`, `getCandles` and `getFundingHistory` can resolve readable Spot aliases through metadata. Other Info methods and stream subscriptions pass `coin` through unchanged.

## HIP-3 perp DEXs {#hip-3}

HIP-3 DEXs are builder-deployed perpetual exchanges that run beside the main perp DEX. `getPerpDexs` lists them, with `null` in the first slot for the main DEX. `getPerpAssetContexts` returns the markets and live contexts of one DEX when you pass its name as `dex`. Market names carry the DEX prefix, such as `xyz:XYZ100`.

<<< @/../examples/hip3-dexs.ts

Account reads are per DEX too. `getPerpAccountSummary` without `dex` answers for the main perp DEX only, so an account that trades on a HIP-3 DEX can look flat there. Ask each DEX by name, as the loop above does. Some DEXs currently list only delisted markets, so check `isDelisted` before you show them.

[getPerpDexs reference](/api/classes/RestClient#getperpdexs) · [getPerpAssetContexts reference](/api/classes/RestClient#getperpassetcontexts) · [getPerpAccountSummary reference](/api/classes/RestClient#getperpaccountsummary)

## Asset IDs {#asset-ids}

Orders, cancels and leverage updates identify a market by a numeric asset ID. Order methods in the SDK accept a readable name and resolve it for you. Call `resolveAsset` when you need the ID itself, for example to match `asset` fields in raw actions or logs.

<<< @/../examples/asset-ids.ts

A native perpetual uses its index in `meta.universe`, so `BTC` is `0`. A Spot pair is `10000` plus its spot index, so `HYPE/USDC` (`@107`) is `10107`. Take the spot index from the pair's `index` field in `spotMeta.universe`, not from its position in the array: the indices have gaps, so `universe[142]` is currently `@144`, not `@142`. A HIP-3 market is `100000 + dexIndex * 10000 + index`, where `dexIndex` is the DEX's position in `perpDexs`. `xyz` is currently `110000` and `flx` is `120000`, so hard-coding one DEX's offset sends orders for other DEXs to the wrong market.

The resolver caches metadata. Call `refreshAssetMetadata` after a new listing or a new HIP-3 DEX.

[resolveAsset reference](/api/classes/RestClient#resolveasset) · [getPerpDexs reference](/api/classes/RestClient#getperpdexs)

[Hyperliquid tutorial](https://siebly.io/sdk/hyperliquid/javascript/tutorial)
