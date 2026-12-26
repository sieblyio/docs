---
title: "How do I test KuCoin orders in Node.js?"
titleTemplate: ":title | KuCoin SDK FAQ | Siebly Docs"
description: "Validate KuCoin Spot order parameters and request signing without creating a matching-engine order using submitHFOrderTest() in kucoin-api."
sidebar: false
prev: false
next: false
faq:
  - q: "How do I validate a KuCoin order without placing it in Node.js?"
    a: "Call client.submitHFOrderTest() on SpotClient from kucoin-api with the same symbol, clientOid, side, type, price and size fields you plan to use for live orders. KuCoin verifies authentication and order parameters without sending the order to the matching engine."
  - q: "Does submitHFOrderTest() reserve funds or create a live order?"
    a: "No. submitHFOrderTest() validates your signed request and parameters only; no order enters the KuCoin order book."
---

# How do I test KuCoin orders in Node.js?

Use `submitHFOrderTest()` on `SpotClient` from [`kucoin-api`](https://www.npmjs.com/package/kucoin-api) to verify KuCoin request signing, symbol formatting, tick-size rules and order parameters without creating a live matching-engine order.

## Validate a KuCoin Spot order payload

This example sends a post-only `BTC-USDT` limit order to `submitHFOrderTest()`:

<<< @/../examples/test-order.ts

## Credential hygiene

- Apply strict IP whitelists and minimum API key permissions on every KuCoin API key.
- Keep your KuCoin API key, secret and passphrase in server-side environment variables, never in client-side code or source control.
- Never hardcode KuCoin REST or WebSocket URLs; let `kucoin-api` manage endpoints and request signing.

## Where to go next

- [Testing environments guide](/guides/testing-environments)
- [How to place and cancel KuCoin orders in Node.js](/faq/how-do-i-place-and-cancel-kucoin-orders-in-nodejs)
- [Does KuCoin have a WebSocket API?](/faq/does-kucoin-have-a-websocket-api)
- [KuCoin SDK overview on Siebly.com](https://siebly.com/sdk/kucoin/)
- [KuCoin JavaScript tutorial on Siebly.io](https://siebly.io/sdk/kucoin/javascript/tutorial)
- [Source code on GitHub](https://github.com/sieblyio/kucoin-api)
- [More KuCoin SDK questions](/faq/)
