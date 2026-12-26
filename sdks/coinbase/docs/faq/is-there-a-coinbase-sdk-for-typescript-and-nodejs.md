---
title: "Is there a Coinbase SDK for TypeScript and Node.js?"
titleTemplate: ":title | Coinbase SDK FAQ | Siebly Docs"
description: "Yes. coinbase-api is an open-source, MIT-licensed Coinbase SDK for TypeScript and Node.js covering Advanced Trade, Global derivatives, Exchange, Prime and WebSockets."
sidebar: false
prev: false
next: false
faq:
  - q: "Is there a Coinbase SDK for TypeScript and Node.js?"
    a: "Yes. coinbase-api on npm is an open-source, MIT-licensed Coinbase SDK for TypeScript and Node.js. It includes full TypeScript definitions and covers Coinbase Advanced Trade, Global derivatives, Exchange, Prime, App and Commerce over REST and WebSockets. Install it with npm install coinbase-api."
---

# Is there a Coinbase SDK for TypeScript and Node.js?

Yes. The [`coinbase-api`](https://www.npmjs.com/package/coinbase-api) package on npm is an open-source, MIT-licensed Coinbase SDK for TypeScript and Node.js. It ships its own TypeScript definitions and covers Coinbase Advanced Trade, Global derivatives, Exchange, Prime, App and Commerce over REST and WebSockets. Install it with `npm install coinbase-api`.

## What it covers

- **Advanced Trade:** `CBAdvancedTradeClient` for spot and US futures (CFM), plus `CBAdvancedTradeGlobalClient` for international derivatives. See [Clients](/clients) and [Global derivatives](/products/global).
- **Other Coinbase APIs:** `CBExchangeClient`, `CBPrimeClient`, `CBAppClient` and `CBCommerceClient` in the same package. See [Products](/products).
- **WebSockets:** `WebsocketClient` for public market feeds and authenticated private order and balance streams. See [WebSocket streams](/guides/websockets) and [Private streams](/guides/private-streams).
- **Authentication:** built-in JWT and request signing for Coinbase Developer Platform (CDP) ECDSA keys and legacy API keys. Always restrict API keys with strict IP whitelists where available and grant only the minimum permissions needed for your required capabilities. See [Authentication](/guides/authentication).
- **Runtimes:** Node.js, Bun, Deno and browser runtimes. See [Compatibility](/compatibility).

JWT generation, request signing and WebSocket reconnects are handled inside the SDK.

## Make a first request

This TypeScript example reads public market data from Coinbase Advanced Trade without credentials:

<<< @/../examples/first-call.ts

Follow the [Node.js quickstart](/getting-started) for the full project setup.

## Where to go next

- [Coinbase API SDK documentation](/)
- [Public market data over REST](/guides/market-data)
- [Public streams over WebSocket](/guides/websockets)
- [Coinbase JavaScript tutorial on Siebly.io](https://siebly.io/sdk/coinbase/javascript/tutorial)
- [Coinbase SDK overview on Siebly.com](https://siebly.com/sdk/coinbase/)
- [Source code on GitHub](https://github.com/sieblyio/coinbase-api)
- [More Coinbase SDK questions](/faq/)
