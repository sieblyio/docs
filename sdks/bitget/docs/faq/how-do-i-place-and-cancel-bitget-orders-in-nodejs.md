---
title: "How do I place and cancel Bitget orders in Node.js?"
titleTemplate: ":title | Bitget SDK FAQ | Siebly Docs"
description: "Submit, check, amend and cancel Bitget UTA V3 Spot and futures orders in TypeScript and Node.js with RestClientV3 from the bitget-api npm package."
sidebar: false
prev: false
next: false
faq:
  - q: "How do I place a Bitget order in Node.js?"
    a: "Create a RestClientV3 from bitget-api with your API key, secret and passphrase, then call submitNewOrder() with category, symbol, clientOid, side, orderType, timeInForce, qty and price. Save clientOid before sending so you can query status after a network timeout."
  - q: "How do I amend or cancel a Bitget order in TypeScript?"
    a: "Call modifyOrder() to change price or quantity and cancelOrder() to cancel by category and clientOid (or orderId) on RestClientV3. Subscribe to private WebSocket streams for live fill and cancellation events."
---

# How do I place and cancel Bitget orders in Node.js?

Use `RestClientV3` from [`bitget-api`](https://www.npmjs.com/package/bitget-api) to submit, inspect, amend and cancel Bitget Unified Trading Account (UTA V3) orders in TypeScript and Node.js.

## Place, check, amend and cancel a post-only Spot limit order

This example runs `submitNewOrder()`, `getOrderInfo()`, `modifyOrder()` and `cancelOrder()` keyed by `clientOid`:

<<< @/../examples/first-order.ts

Persist `clientOid` before submitting so you can check `getOrderInfo()` after a timeout instead of sending a duplicate order.

## API key security

- Generate dedicated Bitget API keys for each service, and keep demo credentials separate from live credentials.
- Apply strict IP whitelists and grant only the minimum API key permissions needed for your integration.
- Keep your Bitget API key, secret and passphrase in server-side environment variables, never in client-side code or source control.

## Where to go next

- [Full Bitget orders guide](/guides/orders)
- [How to use the Bitget demo trading API in Node.js](/faq/how-do-i-use-the-bitget-demo-trading-api-in-nodejs)
- [Private account WebSocket streams](/guides/private-streams)
- [Bitget SDK overview on Siebly.com](https://siebly.com/sdk/bitget/)
- [Bitget JavaScript tutorial on Siebly.io](https://siebly.io/sdk/bitget/javascript/tutorial)
- [Source code on GitHub](https://github.com/sieblyio/bitget-api)
- [More Bitget SDK questions](/faq/)
