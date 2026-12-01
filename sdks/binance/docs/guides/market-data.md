---
title: "Binance API market data with the SDK"
description: "Read Binance API market data with the SDK over REST: tickers, order books and klines. Public endpoints, no API key required. JavaScript examples."
---

# Binance API market data with the SDK {#market-data}

Public prices and order books do not require API keys. These examples use BTCUSDT in the Spot market.

These REST requests return a snapshot. Use [WebSocket subscriptions](/guides/websockets) for ongoing price and order-book updates instead of polling REST.

## Read a ticker

<<< @/../examples/first-call.ts

`getSymbolPriceTicker()` returns one ticker or an array, with prices as strings. This single-symbol example rejects an unexpected array.

## Read an order book

<<< @/../examples/order-book.ts

Each bid and ask contains a price and quantity as decimal strings. The example prints `undefined` for an empty side.

If JavaScript numbers suit your application, the SDK can convert known numeric strings with `beautifyResponses: true`; see [response formatting](/guides/configuration#preserve-decimal-precision). The raw values above remain useful for exact decimal arithmetic.

For a live order book, combine this snapshot with [WebSocket depth updates](/guides/websockets) using Binance's update-ID rules.

## Read klines (candlesticks) {#klines}

<<< @/../examples/klines.ts

`getKlines()` returns an array of candlesticks for the symbol and interval. Each row is an array; index 0 is the open time in milliseconds and index 4 is the close price as a string. No API key is required.

## Choose the correct instrument

Query exchange information for the selected product and environment to get current symbols and trading filters.

[API reference](/reference) · [Exchange documentation](https://developers.binance.com/docs/binance-spot-api-docs)
