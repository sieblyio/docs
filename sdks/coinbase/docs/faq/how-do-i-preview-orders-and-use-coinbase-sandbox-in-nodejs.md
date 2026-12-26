---
title: "How do I preview orders and use Coinbase Sandbox in Node.js?"
titleTemplate: ":title | Coinbase SDK FAQ | Siebly Docs"
description: "Preview Coinbase Advanced Trade orders with previewOrder() and connect CBExchangeClient to Coinbase Exchange Sandbox in TypeScript and Node.js using coinbase-api."
sidebar: false
prev: false
next: false
faq:
  - q: "How do I test a Coinbase Advanced Trade order without placing it?"
    a: "Call client.previewOrder() on CBAdvancedTradeClient with a PreviewAdvTradeOrderRequest. Coinbase validates the parameters and returns estimated totals and any validation errors in preview.errs without submitting an order to the market."
  - q: "How do I connect coinbase-api to Coinbase Exchange Sandbox?"
    a: "Pass useSandbox: true alongside your Coinbase Exchange Sandbox API key, secret and passphrase when creating CBExchangeClient and WebsocketClient. The SDK selects the sandbox endpoints automatically."
---

# How do I preview orders and use Coinbase Sandbox in Node.js?

Use `previewOrder()` on `CBAdvancedTradeClient` to validate Advanced Trade order payloads without submitting live orders, or set `useSandbox: true` on `CBExchangeClient` and `WebsocketClient` for Coinbase Exchange Sandbox testing.

## Preview a Coinbase Advanced Trade order

This example checks a `BTC-USD` market buy payload with `previewOrder()` and inspects `preview.errs`:

<<< @/../examples/preview-order.ts

## Connect to Coinbase Exchange Sandbox

This example configures `CBExchangeClient` and `WebsocketClient` with `useSandbox: true`:

<<< @/../examples/sandbox-clients.ts

## Credential hygiene

- Keep sandbox API credentials in separate environment variables from production Coinbase keys.
- Apply strict IP whitelists where available and grant only the minimum API key permissions required.
- Never hardcode Coinbase REST or WebSocket URLs manually; let `coinbase-api` route endpoints from `useSandbox`.

## Where to go next

- [Testing environments guide](/guides/testing-environments)
- [How to place and cancel Coinbase orders in Node.js](/faq/how-do-i-place-and-cancel-coinbase-orders-in-nodejs)
- [Does Coinbase have a WebSocket API?](/faq/does-coinbase-have-a-websocket-api)
- [Coinbase SDK overview on Siebly.com](https://siebly.com/sdk/coinbase/)
- [Coinbase JavaScript SDK on Siebly.io](https://siebly.io/sdk/coinbase/javascript)
- [Source code on GitHub](https://github.com/sieblyio/coinbase-api)
- [More Coinbase SDK questions](/faq/)
