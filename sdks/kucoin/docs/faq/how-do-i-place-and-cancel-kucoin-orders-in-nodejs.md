---
title: "How do I place and cancel KuCoin orders in Node.js?"
titleTemplate: ":title | KuCoin SDK FAQ | Siebly Docs"
description: "Submit, inspect, amend and cancel KuCoin Spot high-frequency orders in TypeScript and Node.js with SpotClient from the kucoin-api npm package."
sidebar: false
prev: false
next: false
faq:
  - q: "How do I place a KuCoin Spot order in Node.js?"
    a: "Create a SpotClient from kucoin-api with your KuCoin API key, secret and passphrase, then call submitHFOrder() with symbol, clientOid, side, type, price and size. Save clientOid before sending so you can look up order status if a request times out."
  - q: "How do I amend or cancel a KuCoin order in TypeScript?"
    a: "Call updateHFOrder() to amend price or size, and cancelHFOrder() or cancelHFOrderByClientOId() to cancel on SpotClient. Track fills and cancellations over the private WebSocket stream rather than polling REST endpoints."
---

# How do I place and cancel KuCoin orders in Node.js?

Use `SpotClient` from [`kucoin-api`](https://www.npmjs.com/package/kucoin-api) to submit, inspect, amend and cancel KuCoin high-frequency Spot orders in TypeScript and Node.js.

## Place, inspect, amend and cancel a post-only Spot order

This example uses `submitHFOrder()`, `getHFOrderDetailsByOrderId()`, `getHFOrderDetailsByClientOid()`, `updateHFOrder()` and `cancelHFOrder()`:

<<< @/../examples/first-order.ts

When `updateHFOrder()` succeeds, KuCoin issues a `newOrderId`; save it if your code tracks orders by exchange order ID.

## API key security

- Generate dedicated KuCoin API keys for each service rather than reusing one key across environments.
- Apply strict IP whitelists and grant only the minimum API key permissions needed for your integration.
- Store your KuCoin API key, secret and passphrase in server-side environment variables, never in browser code or source control.

## Where to go next

- [Full KuCoin orders guide](/guides/orders)
- [How to test KuCoin orders without placing them](/faq/how-do-i-test-kucoin-orders-in-nodejs)
- [Private account WebSocket streams](/guides/private-streams)
- [KuCoin SDK overview on Siebly.com](https://siebly.com/sdk/kucoin/)
- [KuCoin JavaScript tutorial on Siebly.io](https://siebly.io/sdk/kucoin/javascript/tutorial)
- [Source code on GitHub](https://github.com/sieblyio/kucoin-api)
- [More KuCoin SDK questions](/faq/)
