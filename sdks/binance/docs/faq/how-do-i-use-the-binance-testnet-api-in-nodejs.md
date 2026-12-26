---
title: "How do I use the Binance Testnet or demo trading API in Node.js?"
titleTemplate: ":title | Binance SDK FAQ | Siebly Docs"
description: "Configure MainClient, USDMClient and WebsocketClient in the binance npm package for Binance Spot Testnet or Binance demo trading without risking live funds."
sidebar: false
prev: false
next: false
faq:
  - q: "How do I connect to Binance demo trading or Spot Testnet in Node.js?"
    a: "Pass demoTrading: true (with testnet: false) for Binance demo trading, or testnet: true for Binance Spot Testnet, when constructing MainClient or WebsocketClient from the binance npm package. The SDK routes REST and WebSocket traffic to the matching environment automatically."
  - q: "Can I reuse my live Binance API key on Testnet or demo trading?"
    a: "No. Binance Spot Testnet, demo trading and production each require separate API keys created in that environment. Using a production key against Testnet or demo trading returns error -2015."
---

# How do I use the Binance Testnet or demo trading API in Node.js?

Configure `demoTrading: true` or `testnet: true` on `MainClient`, `USDMClient` and `WebsocketClient` from the [`binance`](https://www.npmjs.com/package/binance) package so the SDK routes REST calls and WebSocket streams to the non-production environment automatically.

## Configure demo trading clients

This example creates both REST and WebSocket clients for Binance demo trading using dedicated demo credentials:

<<< @/../examples/demo-clients.ts

Use `testnet: true` instead when targeting Binance Spot Testnet. Never mix production, Testnet and demo trading keys: each environment validates only keys issued inside that environment.

## Keep credentials separated and locked down

- Store demo, Testnet and production credentials in separate environment variables so a script cannot place live orders by accident.
- When moving to production keys, apply strict IP whitelists and grant only the minimum API key permissions your service requires.
- If a test request fails with error `-2015`, confirm the key belongs to the same environment as your client flags.

## Where to go next

- [Testing environments guide](/guides/testing-environments)
- [Why Binance returns error -2015](/faq/why-does-binance-return-error-2015)
- [How to place Binance futures orders in Node.js](/faq/how-do-i-place-binance-futures-orders-in-nodejs)
- [Binance SDK overview on Siebly.com](https://siebly.com/sdk/binance/)
- [Binance JavaScript tutorial on Siebly.io](https://siebly.io/sdk/binance/javascript/tutorial)
- [Source code on GitHub](https://github.com/sieblyio/binance)
- [More Binance SDK questions](/faq/)
