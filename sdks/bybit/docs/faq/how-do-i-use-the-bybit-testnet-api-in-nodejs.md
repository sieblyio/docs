---
title: "How do I use the Bybit Testnet or demo trading API in Node.js?"
titleTemplate: ":title | Bybit SDK FAQ | Siebly Docs"
description: "Configure RestClientV5 and WebsocketClient in bybit-api for Bybit Testnet or Bybit demo trading in TypeScript and Node.js."
sidebar: false
prev: false
next: false
faq:
  - q: "How do I connect to Bybit Testnet or demo trading in Node.js?"
    a: "Pass demoTrading: true with testnet: false to RestClientV5 and WebsocketClient in bybit-api for Bybit demo trading, or pass testnet: true for Bybit Testnet. The SDK handles environment routing automatically."
  - q: "Do Bybit Testnet and demo trading need separate API keys?"
    a: "Yes. Mainnet, Testnet and demo trading each require credentials created in that specific environment. Demo trading keys are created inside your mainnet Bybit account under demo trading."
---

# How do I use the Bybit Testnet or demo trading API in Node.js?

Pass `demoTrading: true` or `testnet: true` when constructing `RestClientV5` and `WebsocketClient` from [`bybit-api`](https://www.npmjs.com/package/bybit-api). The SDK routes REST and WebSocket traffic to the matching Bybit environment automatically.

## Configure demo trading REST and WebSocket clients

This example wires up both `RestClientV5` and `WebsocketClient` for Bybit demo trading using dedicated demo credentials:

<<< @/../examples/demo-clients.ts

Switch to `testnet: true` (and omit `demoTrading: true`) when connecting to Bybit Testnet with Testnet credentials.

## Environment and key hygiene

- Keep Mainnet, Testnet and demo trading keys in separate environment variables so test scripts cannot submit live orders.
- Apply strict IP whitelists and minimum API key permissions on every key, especially before deploying live keys.
- Never hardcode exchange URLs; let `bybit-api` select endpoints from your client options.

## Where to go next

- [Testing environments guide](/guides/testing-environments)
- [How to place and cancel Bybit orders in Node.js](/faq/how-do-i-place-and-cancel-bybit-orders-in-nodejs)
- [Does Bybit have a WebSocket API?](/faq/does-bybit-have-a-websocket-api)
- [Bybit SDK overview on Siebly.com](https://siebly.com/sdk/bybit/)
- [Bybit JavaScript tutorial on Siebly.io](https://siebly.io/sdk/bybit/javascript/tutorial)
- [Source code on GitHub](https://github.com/sieblyio/bybit-api)
- [More Bybit SDK questions](/faq/)
