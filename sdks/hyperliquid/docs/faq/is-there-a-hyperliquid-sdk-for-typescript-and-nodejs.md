---
title: "Is there a Hyperliquid SDK for TypeScript and Node.js?"
titleTemplate: ":title | Hyperliquid SDK FAQ | Siebly Docs"
description: "Yes. @siebly/hyperliquid-api is an open-source, MIT-licensed Hyperliquid SDK for TypeScript and Node.js covering perpetuals, Spot, HIP-3 markets, REST and WebSockets."
sidebar: false
prev: false
next: false
faq:
  - q: "Is there a Hyperliquid SDK for TypeScript and Node.js?"
    a: "Yes. @siebly/hyperliquid-api on npm is an open-source, MIT-licensed Hyperliquid SDK for TypeScript and Node.js. It includes full TypeScript definitions and covers perpetuals, Spot, HIP-3 markets, account queries, signed actions and WebSockets. Install it with npm install @siebly/hyperliquid-api."
---

# Is there a Hyperliquid SDK for TypeScript and Node.js?

Yes. The [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) package on npm is an open-source, MIT-licensed Hyperliquid SDK for TypeScript and Node.js. It ships its own TypeScript definitions and covers perpetuals, Spot, HIP-3 markets, account queries, signed trading actions and WebSockets. Install it with `npm install @siebly/hyperliquid-api`.

## What it covers

- **REST:** `RestClient` for public market data, account state queries and signed exchange actions. See [Clients](/clients).
- **WebSockets:** `WebsocketClient` for live market and account subscriptions, and `WebsocketAPIClient` for awaitable request and response calls over a persistent socket. See [WebSocket streams](/guides/websockets) and [WebSocket API](/guides/websocket-api).
- **Signing:** built-in EIP-712 and MessagePack signing for Hyperliquid API wallets (agent wallets), with automatic nonce and asset ID handling. See [API wallet setup](/guides/api-key).
- **Environments:** Mainnet and Testnet via `testnet: true`. See [Testnet](/guides/testing-environments).
- **Runtimes:** Node.js, Bun, Deno, Cloudflare Workers, and browser and mobile apps. See the [framework and runtime guides](/environments/node).

Signing, nonces, asset ID mapping and WebSocket reconnects are handled inside the SDK. Method names map closely to Hyperliquid's info and exchange actions.

## Make a first request

This TypeScript example reads the BTC mid price from Hyperliquid. It needs no wallet or private key:

<<< @/../examples/first-call.ts

Follow the [Node.js quickstart](/getting-started) for the full project setup, or the [TypeScript guide](/environments/typescript) for compiler settings.

## Where to go next

- [Hyperliquid API SDK documentation](/)
- [Public market data over REST](/guides/market-data)
- [Public streams over WebSocket](/guides/websockets)
- [Hyperliquid JavaScript tutorial on Siebly.io](https://siebly.io/sdk/hyperliquid/javascript/tutorial)
- [Hyperliquid SDK overview on Siebly.com](https://siebly.com/sdk/hyperliquid/)
- [Source code on GitHub](https://github.com/sieblyio/hyperliquid-api)
- [More Hyperliquid SDK questions](/faq/)
