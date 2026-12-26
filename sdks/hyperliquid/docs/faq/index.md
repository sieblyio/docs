---
title: "Hyperliquid API SDK frequently asked questions"
description: "Short answers to common Hyperliquid API questions for JavaScript and TypeScript developers: TypeScript SDK, API wallets, WebSocket API, orders, order book, candles, positions, Testnet and rate limits."
sidebar: false
prev: false
next: false
faq:
  - q: "Is there a Hyperliquid SDK for TypeScript and Node.js?"
    a: "Yes. The @siebly/hyperliquid-api package on npm is an open-source, MIT-licensed Hyperliquid SDK for TypeScript and Node.js. It ships full TypeScript definitions and covers perpetuals, Spot, HIP-3 markets, account queries, signed actions and WebSockets. Install it with npm install @siebly/hyperliquid-api."
  - q: "Does Hyperliquid have a WebSocket API?"
    a: "Yes. Hyperliquid provides WebSocket subscriptions for live market and account streams, plus a WebSocket POST protocol for request and response calls. @siebly/hyperliquid-api covers both with WebsocketClient and WebsocketAPIClient."
  - q: "How do I set up a Hyperliquid API wallet in Node.js?"
    a: "Hyperliquid uses an API wallet (agent wallet) instead of an API key and secret pair. Approve a dedicated API wallet at app.hyperliquid.xyz/API, store its private key in an environment variable with minimum permissions and an expiry, and pass privateKey and accountAddress to RestClient."
  - q: "How do I place and cancel Hyperliquid orders in Node.js?"
    a: "Create a RestClient in @siebly/hyperliquid-api with your approved API wallet privateKey and master accountAddress, then call submitLimitOrder() to place orders and cancelOrders() to cancel resting orders by exchange order ID."
  - q: "How do I get Hyperliquid L2 orderbook and candles in Node.js?"
    a: "Instantiate RestClient from @siebly/hyperliquid-api with no credentials and call getOrderBook({ coin: 'BTC' }) for an L2 snapshot or getCandles({ coin: 'BTC', interval: '1h', startTime }) for OHLCV bars."
  - q: "How do I get Hyperliquid positions and account balances in Node.js?"
    a: "Pass your public master accountAddress to RestClient in @siebly/hyperliquid-api and call getPerpAccountSummary(). Read-only account queries require no private key."
  - q: "Where are the Hyperliquid API docs?"
    a: "Hyperliquid publishes its protocol reference at hyperliquid.gitbook.io. These docs show how to call those endpoints from JavaScript and TypeScript with @siebly/hyperliquid-api, and the API reference is generated directly from the SDK types."
  - q: "Can I test the Hyperliquid API without real funds?"
    a: "Yes. Pass testnet: true when constructing RestClient, WebsocketClient or WebsocketAPIClient, and approve a separate Testnet API wallet for signed actions."
  - q: "How do I stay within Hyperliquid API rate limits?"
    a: "Use WebSocket subscriptions for continuous market and account updates instead of polling REST endpoints, batch order actions where supported, and handle HTTP 429 backoff in your request flow."
---

# Hyperliquid API SDK frequently asked questions

Short answers for developers using [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api), the open-source Siebly Hyperliquid SDK for JavaScript and TypeScript. Each answer links to a fuller page with a working example.

## [Is there a Hyperliquid SDK for TypeScript and Node.js?](/faq/is-there-a-hyperliquid-sdk-for-typescript-and-nodejs)

Yes. The `@siebly/hyperliquid-api` package on npm ships full TypeScript definitions, is MIT licensed, and covers perpetuals, Spot, HIP-3 markets, account queries, signed actions and WebSockets.

## [Does Hyperliquid have a WebSocket API?](/faq/does-hyperliquid-have-a-websocket-api)

Yes. Hyperliquid offers WebSocket subscriptions for live streams and a WebSocket POST protocol for request and response calls. The SDK covers both with `WebsocketClient` and `WebsocketAPIClient`.

## [How do I set up a Hyperliquid API wallet in Node.js?](/faq/how-do-i-set-up-a-hyperliquid-api-wallet-in-nodejs)

Hyperliquid uses an approved API wallet (agent wallet) instead of an API key and secret pair. Pass the API wallet `privateKey` and your main `accountAddress` to `RestClient` via environment variables.

## [How do I place and cancel Hyperliquid orders in Node.js?](/faq/how-do-i-place-and-cancel-hyperliquid-orders-in-nodejs)

Call `submitLimitOrder()` and `cancelOrders()` on an authenticated `RestClient`. The SDK formats prices and sizes as canonical decimal strings and signs EIP-712 payloads locally.

## [How do I get Hyperliquid L2 orderbook and candles in Node.js?](/faq/how-do-i-get-hyperliquid-orderbook-and-candles-in-nodejs)

Call `getOrderBook()` and `getCandles()` on `RestClient` with no wallet required, or subscribe over `WebsocketClient` for continuous L2 order book updates.

## [How do I get Hyperliquid positions and account balances in Node.js?](/faq/how-do-i-get-hyperliquid-positions-and-balances-in-nodejs)

Pass your public master `accountAddress` to `RestClient` and call `getPerpAccountSummary()` to read perpetual positions and margin balances without a signing key.

## [Where are the Hyperliquid API docs?](/reference)

Hyperliquid publishes its protocol reference at [hyperliquid.gitbook.io](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api). These docs show how to call those endpoints from JavaScript and TypeScript with `@siebly/hyperliquid-api`, and the API reference is generated from the SDK types.

## [Can I test the Hyperliquid API without real funds?](/faq/how-do-i-use-the-hyperliquid-testnet-api-in-nodejs)

Yes. Set `testnet: true` on `RestClient`, `WebsocketClient` or `WebsocketAPIClient`, and approve a separate Testnet API wallet for signed requests.

## [How do I stay within Hyperliquid API rate limits?](/guides/rate-limits)

Stream market and account updates over `WebsocketClient` instead of polling REST, group order actions where possible, and back off cleanly on HTTP 429 responses.

## [How do I get Hyperliquid funding rates in Node.js?](/faq/how-do-i-get-hyperliquid-funding-rates-in-nodejs)

Use `RestClient` with `getPerpAssetContexts()`, `getFundingHistory()` and `getPredictedFundingRates()` to fetch live hourly, settled historical and cross-venue predicted funding rates without a wallet.

[Hyperliquid API SDK documentation](/) · [Quickstart](/getting-started) · [Troubleshooting](/guides/troubleshooting)
