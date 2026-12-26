---
title: "How do I place and cancel OKX orders in Node.js?"
titleTemplate: ":title | OKX SDK FAQ | Siebly Docs"
description: "Place, amend, inspect and cancel OKX orders in TypeScript and Node.js with RestClient from the okx-api npm package."
sidebar: false
prev: false
next: false
faq:
  - q: "How do I place an OKX order in Node.js?"
    a: "Create a RestClient from okx-api with your OKX apiKey, apiSecret and apiPass, then call submitOrder() with instId, clOrdId, tdMode, side, ordType, px and sz. Always inspect result[0].sCode === '0' because OKX returns per-order status codes inside the response array."
  - q: "How do I amend or cancel an OKX order in TypeScript?"
    a: "Pass instId and your clOrdId (or exchange ordId) to client.amendOrder() to update price or size, or client.cancelOrder() to cancel a resting order. Use private WebSocket order updates to track fills."
---

# How do I place and cancel OKX orders in Node.js?

Use `RestClient` from [`okx-api`](https://www.npmjs.com/package/okx-api) to submit, check, amend and cancel OKX Spot, margin and derivatives orders in TypeScript and Node.js.

## Place, check, amend and cancel a post-only order

This example submits a post-only `BTC-USDT` Spot limit buy order with a client-supplied `clOrdId`, checks order details, amends the price and cancels the order:

<<< @/../examples/first-order.ts

Always check `sCode === '0'` on each item in the response array. An HTTP 200 from OKX can still contain a rejected per-order result with a non-zero `sCode` and `sMsg`.

## API key security

- OKX authentication requires three values: API key, API secret and the API passphrase created with that key.
- Apply strict IP whitelists in OKX API settings and grant only the minimum permissions needed (read-only if the service does not trade).
- Store all three values in server-side environment variables, never in client-side bundles or source control.

## Where to go next

- [Full OKX orders guide](/guides/orders)
- [Private account WebSocket streams](/guides/private-streams)
- [OKX demo trading FAQ](/faq/how-do-i-use-the-okx-demo-trading-api-in-nodejs)
- [OKX SDK overview on Siebly.com](https://siebly.com/sdk/okx/)
- [OKX JavaScript tutorial on Siebly.io](https://siebly.io/sdk/okx/javascript/tutorial)
- [Source code on GitHub](https://github.com/sieblyio/okx-api)
- [More OKX SDK questions](/faq/)
