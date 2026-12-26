---
title: "How do I use the Bitget demo trading API in Node.js?"
titleTemplate: ":title | Bitget SDK FAQ | Siebly Docs"
description: "Configure RestClientV3 and WebsocketClientV3 in bitget-api with demoTrading: true to test Bitget REST and WebSocket integrations with simulated funds."
sidebar: false
prev: false
next: false
faq:
  - q: "How do I connect to Bitget demo trading in Node.js?"
    a: "Pass demoTrading: true alongside your Bitget demo apiKey, apiSecret and apiPass when creating RestClientV3 and WebsocketClientV3 from bitget-api. The SDK sends the demo trading header and selects the demo endpoints automatically."
  - q: "Can I use my live Bitget API key for demo trading?"
    a: "No. Create dedicated simulated trading API credentials inside Bitget demo mode. Live credentials will fail when demoTrading: true is enabled."
---

# How do I use the Bitget demo trading API in Node.js?

Set `demoTrading: true` on `RestClientV3` and `WebsocketClientV3` from [`bitget-api`](https://www.npmjs.com/package/bitget-api). The SDK adds Bitget's demo trading header and routes WebSocket connections to the simulated environment automatically.

## Configure demo trading REST and WebSocket clients

This example configures `RestClientV3` and `WebsocketClientV3` for Bitget demo trading:

<<< @/../examples/demo-clients.ts

## Credential hygiene

- Store Bitget demo credentials in separate environment variables from live API credentials so test scripts cannot reach production balances.
- Apply strict IP whitelists and minimum API key permissions on every Bitget key you create.
- Never hardcode exchange URLs or simulated trading headers manually; let `bitget-api` manage them from `demoTrading: true`.

## Where to go next

- [Testing environments guide](/guides/testing-environments)
- [How to place and cancel Bitget orders in Node.js](/faq/how-do-i-place-and-cancel-bitget-orders-in-nodejs)
- [Does Bitget have a WebSocket API?](/faq/does-bitget-have-a-websocket-api)
- [Bitget SDK overview on Siebly.com](https://siebly.com/sdk/bitget/)
- [Bitget JavaScript tutorial on Siebly.io](https://siebly.io/sdk/bitget/javascript/tutorial)
- [Source code on GitHub](https://github.com/sieblyio/bitget-api)
- [More Bitget SDK questions](/faq/)
