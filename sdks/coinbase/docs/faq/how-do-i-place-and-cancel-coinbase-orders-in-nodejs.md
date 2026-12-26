---
title: "How do I place and cancel Coinbase orders in Node.js?"
titleTemplate: ":title | Coinbase SDK FAQ | Siebly Docs"
description: "Submit, check and cancel Coinbase Advanced Trade orders in TypeScript and Node.js with CBAdvancedTradeClient from the coinbase-api npm package."
sidebar: false
prev: false
next: false
faq:
  - q: "How do I place a Coinbase Advanced Trade order in Node.js?"
    a: "Create a CBAdvancedTradeClient from coinbase-api with your Coinbase Developer Platform (CDP) API key and private key PEM, then call submitOrder() with a SubmitAdvTradeOrderRequest containing product_id, side, client_order_id and order_configuration. Persist client_order_id before sending so you can reconcile timeouts."
  - q: "How do I cancel a Coinbase order in TypeScript?"
    a: "Call client.cancelOrders({ order_ids: [orderId] }) using the order_id returned in response.success_response. For live fill and status updates, subscribe to private streams on WebsocketClient and call getOrder() only to resolve gaps."
---

# How do I place and cancel Coinbase orders in Node.js?

Use `CBAdvancedTradeClient` from [`coinbase-api`](https://www.npmjs.com/package/coinbase-api) to submit, inspect and cancel Coinbase Advanced Trade spot and US futures orders in TypeScript and Node.js.

## Submit, inspect and cancel an Advanced Trade order

This example exports typed helpers using `SubmitAdvTradeOrderRequest`, `submitOrder()`, `getOrder()` and `cancelOrders()`:

<<< @/../examples/manage-orders.ts

Persist `client_order_id` before calling `submitOrder()`. Check `response.success` and `response.success_response` before treating an order as accepted, and use `getOrder()` to resolve ambiguous timeouts rather than polling on a timer.

## API key security

- Generate a dedicated Coinbase Developer Platform (CDP) ECDSA API key for each service.
- Apply strict IP whitelists where supported and grant only the minimum API key permissions required for your integration.
- Store the key name and private key PEM in server-side environment variables, never in browser code or source control.

## Where to go next

- [Full Coinbase orders guide](/guides/orders)
- [Preview Coinbase orders and use Sandbox in Node.js](/faq/how-do-i-preview-orders-and-use-coinbase-sandbox-in-nodejs)
- [Private account WebSocket streams](/guides/private-streams)
- [Coinbase SDK overview on Siebly.com](https://siebly.com/sdk/coinbase/)
- [Coinbase JavaScript SDK on Siebly.io](https://siebly.io/sdk/coinbase/javascript)
- [Source code on GitHub](https://github.com/sieblyio/coinbase-api)
- [More Coinbase SDK questions](/faq/)
