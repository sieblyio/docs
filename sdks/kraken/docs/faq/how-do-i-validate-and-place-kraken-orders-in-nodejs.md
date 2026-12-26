---
title: "How do I validate and place Kraken orders in Node.js?"
titleTemplate: ":title | Kraken SDK FAQ | Siebly Docs"
description: "Validate and submit Kraken Spot orders in TypeScript and Node.js with SpotClient from the @siebly/kraken-api npm package."
sidebar: false
prev: false
next: false
faq:
  - q: "How do I test a Kraken Spot order without placing it in Node.js?"
    a: "Pass validate: true to SpotClient.submitOrder() in @siebly/kraken-api. Kraken authenticates and validates the request parameters against production rules without sending an order to the matching engine."
  - q: "How do I place a live Kraken Spot order in TypeScript?"
    a: "Create a SpotClient from @siebly/kraken-api with your KRAKEN_API_KEY and KRAKEN_API_SECRET, then call submitOrder() with pair, type, ordertype, price and volume, omitting validate: true when you are ready to submit a live order."
---

# How do I validate and place Kraken orders in Node.js?

Use `SpotClient` from [`@siebly/kraken-api`](https://www.npmjs.com/package/@siebly/kraken-api) to validate and submit Kraken Spot orders in TypeScript and Node.js. Kraken Spot has no public testnet, so `validate: true` lets you check signing, symbol format, price precision and order parameters against production before placing live orders.

## Validate a Kraken Spot limit order

This example calls `submitOrder()` with `validate: true` on `XBTUSD`:

<<< @/../examples/validate-order.ts

When you are ready to submit a live order, omit `validate: true` (or set `validate: false`) and track fills through the authenticated private WebSocket stream rather than polling REST endpoints.

## API key security

- Generate dedicated Kraken API keys for each service and product (Spot and Futures use separate credentials).
- Apply strict IP whitelists and grant only the minimum API key permissions needed for your integration.
- Store `KRAKEN_API_KEY` and `KRAKEN_API_SECRET` in server-side environment variables, never in client-side code or source control.

## Where to go next

- [Full Kraken orders guide](/guides/orders)
- [Testing without placing orders](/guides/testing-environments)
- [Private account WebSocket streams](/guides/private-streams)
- [Does Kraken have a WebSocket API?](/faq/does-kraken-have-a-websocket-api)
- [Kraken SDK overview on Siebly.com](https://siebly.com/sdk/kraken/)
- [Kraken JavaScript tutorial on Siebly.io](https://siebly.io/sdk/kraken/javascript/tutorial)
- [Source code on GitHub](https://github.com/sieblyio/kraken-api)
- [More Kraken SDK questions](/faq/)
