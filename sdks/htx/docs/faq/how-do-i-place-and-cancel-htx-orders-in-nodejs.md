---
title: "How do I place and cancel HTX orders in Node.js?"
titleTemplate: ":title | HTX SDK FAQ | Siebly Docs"
description: "Submit, read and cancel HTX Spot limit orders in TypeScript and Node.js with SpotClient from the @siebly/htx-api npm package."
sidebar: false
prev: false
next: false
faq:
  - q: "How do I place an HTX Spot order in Node.js?"
    a: "Create a SpotClient from @siebly/htx-api with your HTX_API_KEY and HTX_API_SECRET, then call submitOrder() with account-id, symbol, type, price, amount, source and client-order-id."
  - q: "How do I cancel an HTX Spot order in TypeScript?"
    a: "Call client.cancelOrderById({ orderId, symbol }) on SpotClient using the order ID returned by submitOrder(). Use private WebSocket streams for real-time fill updates and call getOrder() only when reconciling gaps."
---

# How do I place and cancel HTX orders in Node.js?

Use `SpotClient` from [`@siebly/htx-api`](https://www.npmjs.com/package/@siebly/htx-api) to submit, read and cancel HTX Spot orders in TypeScript and Node.js.

## Place, inspect and cancel a Spot limit maker order

This example exports typed helpers calling `submitOrder()`, `getOrder()` and `cancelOrderById()` on `SpotClient`:

<<< @/../examples/first-order.ts

HTX Spot requires your Spot `account-id` (retrieved from your account list) and lowercase symbols such as `btcusdt`. Persist `client-order-id` before submitting so you can reconcile timeouts safely.

## API key security

- Generate dedicated HTX API keys for each service, starting with read-only permissions while testing public and account queries.
- Apply strict IP whitelists and grant only the minimum API key permissions required for your integration.
- Store `HTX_API_KEY` and `HTX_API_SECRET` in server-side environment variables, never in browser code or source control.

## Where to go next

- [Full HTX orders guide](/guides/orders)
- [Private account WebSocket streams](/guides/private-streams)
- [Does HTX have a WebSocket API?](/faq/does-htx-have-a-websocket-api)
- [HTX SDK overview on Siebly.com](https://siebly.com/sdk/htx/)
- [HTX JavaScript tutorial on Siebly.io](https://siebly.io/sdk/htx/javascript/tutorial)
- [Source code on GitHub](https://github.com/sieblyio/htx-api)
- [More HTX SDK questions](/faq/)
