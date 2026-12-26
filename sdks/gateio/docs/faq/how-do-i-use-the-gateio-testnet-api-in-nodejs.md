---
title: "How do I use the Gate.io TestNet API in Node.js?"
titleTemplate: ":title | Gate.io SDK FAQ | Siebly Docs"
description: "Configure RestClient, WebsocketClient and WebsocketAPIClient in gateio-api with useTestnet: true to test Gate.io integrations without real funds."
sidebar: false
prev: false
next: false
faq:
  - q: "How do I connect gateio-api to Gate.io TestNet in Node.js?"
    a: "Pass useTestnet: true alongside your Gate.io TestNet apiKey and apiSecret when creating RestClient, WebsocketClient or WebsocketAPIClient from gateio-api. The SDK routes REST and WebSocket requests to the TestNet hosts automatically."
  - q: "Can I use my live Gate.io API key on Gate.io TestNet?"
    a: "No. Gate.io TestNet uses separate TestNet credentials. Create dedicated TestNet keys and keep them in separate environment variables from your mainnet keys."
---

# How do I use the Gate.io TestNet API in Node.js?

Set `useTestnet: true` on `RestClient`, `WebsocketClient` or `WebsocketAPIClient` from [`gateio-api`](https://www.npmjs.com/package/gateio-api) to test Gate.io integrations without risking real funds.

## Configure TestNet REST, WebSocket and WebSocket API clients

This example creates all three `gateio-api` clients configured for Gate.io TestNet:

<<< @/../examples/testnet-clients.ts

## Credential hygiene

- Store `GATEIO_TESTNET_API_KEY` and `GATEIO_TESTNET_API_SECRET` in separate environment variables from production Gate.io keys.
- Apply strict IP whitelists and minimum API key permissions on every Gate.io key you create.
- Never hardcode Gate.io REST or WebSocket URLs manually; let `gateio-api` select TestNet hosts from `useTestnet: true`.

## Where to go next

- [Testing environments guide](/guides/testing-environments)
- [How to place and cancel Gate.io orders in Node.js](/faq/how-do-i-place-and-cancel-gateio-orders-in-nodejs)
- [Does Gate.io have a WebSocket API?](/faq/does-gateio-have-a-websocket-api)
- [Gate.io SDK overview on Siebly.com](https://siebly.com/sdk/gateio/)
- [Gate.io JavaScript tutorial on Siebly.io](https://siebly.io/sdk/gate/javascript/tutorial)
- [Source code on GitHub](https://github.com/sieblyio/gateio-api)
- [More Gate.io SDK questions](/faq/)
