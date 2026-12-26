---
title: "How do I place and cancel Bybit orders in Node.js?"
titleTemplate: ":title | Bybit SDK FAQ | Siebly Docs"
description: "Submit, check and cancel Bybit V5 linear limit orders in TypeScript and Node.js with RestClientV5 from the bybit-api npm package."
sidebar: false
prev: false
next: false
faq:
  - q: "How do I place a Bybit V5 order in Node.js?"
    a: "Create a RestClientV5 from bybit-api with your API key and secret, then call submitOrder() with category, symbol, side, orderType, price, qty and timeInForce. Set throwExceptions: true if you want non-zero Bybit retCode responses to reject the promise."
  - q: "How do I cancel a Bybit order in TypeScript?"
    a: "Call client.cancelOrder({ category: 'linear', symbol: 'BTCUSDT', orderId }) using the orderId returned by submitOrder(). Follow the private WebSocket stream for live order status and fill updates."
---

# How do I place and cancel Bybit orders in Node.js?

Use `RestClientV5` from [`bybit-api`](https://www.npmjs.com/package/bybit-api) to submit, inspect and cancel Bybit V5 Spot, linear, inverse and option orders in TypeScript and Node.js.

## Place, check and cancel a post-only linear limit order

This example submits a post-only `BTCUSDT` linear perpetual limit buy order with `submitOrder()`, queries active or historic order status, and cancels by `orderId`:

<<< @/../examples/first-order.ts

Setting `throwExceptions: true` on `RestClientV5` causes non-zero Bybit V5 `retCode` responses to throw, so rejected orders do not slip past as resolved promises.

## Follow private WebSocket updates for fills

Keep a private `WebsocketClient` subscription running for order and execution events instead of polling REST status endpoints. Query `getActiveOrders()` or `getHistoricOrders()` only when reconnecting or resolving an ambiguous timeout.

## API key security

- Generate dedicated API keys for each service rather than sharing one key across environments.
- Apply strict IP whitelists and grant only the minimum API key permissions required for your integration.
- Keep `BYBIT_API_KEY` and `BYBIT_API_SECRET` in server-side environment variables, never in client-side code or source control.

## Where to go next

- [Full Bybit orders guide](/guides/orders)
- [Private account WebSocket streams](/guides/private-streams)
- [Bybit Testnet and demo trading FAQ](/faq/how-do-i-use-the-bybit-testnet-api-in-nodejs)
- [Bybit SDK overview on Siebly.com](https://siebly.com/sdk/bybit/)
- [Bybit JavaScript tutorial on Siebly.io](https://siebly.io/sdk/bybit/javascript/tutorial)
- [Source code on GitHub](https://github.com/sieblyio/bybit-api)
- [More Bybit SDK questions](/faq/)
