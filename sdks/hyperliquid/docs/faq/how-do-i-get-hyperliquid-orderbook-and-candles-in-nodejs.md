---
title: "How do I get Hyperliquid L2 orderbook and candles in Node.js?"
titleTemplate: ":title | Hyperliquid SDK FAQ | Siebly Docs"
description: "Fetch Hyperliquid L2 order book snapshots and OHLCV candles in TypeScript and Node.js with @siebly/hyperliquid-api using RestClient and WebsocketClient, with no wallet required."
sidebar: false
prev: false
next: false
faq:
  - q: "How do I get the Hyperliquid L2 order book in Node.js?"
    a: "Instantiate RestClient from @siebly/hyperliquid-api without a private key and call client.getOrderBook({ coin: 'BTC' }). The response returns book.levels as a [bids, asks] tuple. For continuous live updates, subscribe to the L2 order book stream on WebsocketClient."
  - q: "How do I fetch Hyperliquid OHLCV candles in TypeScript?"
    a: "Call client.getCandles({ coin: 'BTC', interval: '1h', startTime }) on RestClient in @siebly/hyperliquid-api. No API wallet or authentication is required for public market data calls."
---

# How do I get Hyperliquid L2 orderbook and candles in Node.js?

Instantiate `RestClient` from [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) with no credentials and call `getOrderBook()` for an L2 snapshot or `getCandles()` for OHLCV bars.

## Fetch an L2 order book snapshot

`getOrderBook()` returns `book.levels` as a `[bids, asks]` tuple sorted from the top of the book:

<<< @/../examples/order-book.ts

## Fetch historical OHLCV candles

Pass the coin symbol, candle `interval` and `startTime` in milliseconds to `getCandles()`:

<<< @/../examples/candles.ts

## Stream live updates instead of polling

Use `RestClient` for one-shot snapshots or backfills. If your app needs continuous top-of-book or candle updates, subscribe through `WebsocketClient` so you stay within Hyperliquid REST rate limits.

## Where to go next

- [Build live crypto candlestick charts](/guides/crypto-ohlcv-api)
- [Hyperliquid market data guide](/guides/market-data)
- [Hyperliquid WebSocket subscriptions guide](/guides/websockets)
- [Hyperliquid funding rates FAQ](/faq/how-do-i-get-hyperliquid-funding-rates-in-nodejs)
- [Hyperliquid SDK overview on Siebly.com](https://siebly.com/sdk/hyperliquid/)
- [Hyperliquid JavaScript tutorial on Siebly.io](https://siebly.io/sdk/hyperliquid/javascript/tutorial)
- [Source code on GitHub](https://github.com/sieblyio/hyperliquid-api)
- [More Hyperliquid SDK questions](/faq/)
