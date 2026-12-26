---
title: "How do I use the OKX demo trading API in Node.js?"
titleTemplate: ":title | OKX SDK FAQ | Siebly Docs"
description: "Configure RestClient and WebsocketClient in okx-api with demoTrading: true to test OKX REST and WebSocket integrations without real funds."
sidebar: false
prev: false
next: false
faq:
  - q: "How do I connect to OKX demo trading in Node.js?"
    a: "Pass demoTrading: true alongside your OKX demo apiKey, apiSecret and apiPass when creating RestClient, WebsocketClient or WebsocketAPIClient from okx-api. The SDK sends the required simulated trading headers and selects the demo WebSocket endpoints automatically."
  - q: "Can I use my live OKX API key for demo trading?"
    a: "No. Generate dedicated demo trading API credentials inside OKX's simulated trading mode. Live credentials will fail authentication when demoTrading: true is enabled."
---

# How do I use the OKX demo trading API in Node.js?

Set `demoTrading: true` on `RestClient`, `WebsocketClient` or `WebsocketAPIClient` from [`okx-api`](https://www.npmjs.com/package/okx-api). The SDK adds OKX's simulated trading headers and routes WebSocket connections to the demo environment automatically.

## Configure demo trading REST and WebSocket clients

This example creates both REST and WebSocket clients configured for OKX demo trading:

<<< @/../examples/demo-clients.ts

If your account sits in a regional OKX market, pass `market: 'EEA'` or `market: 'US'` alongside `demoTrading: true`.

## Credential hygiene

- Keep demo trading credentials in separate environment variables from live OKX credentials so test scripts cannot touch real balances.
- Apply strict IP whitelists and minimum API key permissions on every OKX key you create.
- Never hardcode exchange URLs or simulated trading headers manually; let `okx-api` manage them from your client options.

## Where to go next

- [Testing environments guide](/guides/testing-environments)
- [How to place and cancel OKX orders in Node.js](/faq/how-do-i-place-and-cancel-okx-orders-in-nodejs)
- [Does OKX have a WebSocket API?](/faq/does-okx-have-a-websocket-api)
- [OKX SDK overview on Siebly.com](https://siebly.com/sdk/okx/)
- [OKX JavaScript tutorial on Siebly.io](https://siebly.io/sdk/okx/javascript/tutorial)
- [Source code on GitHub](https://github.com/sieblyio/okx-api)
- [More OKX SDK questions](/faq/)
