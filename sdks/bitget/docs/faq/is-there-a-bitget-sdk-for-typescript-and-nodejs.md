---
title: "Is there a Bitget SDK for TypeScript and Node.js?"
titleTemplate: ":title | Bitget SDK FAQ | Siebly Docs"
description: "Yes. bitget-api is an open-source, MIT-licensed Bitget SDK for TypeScript and Node.js covering Unified Trading Account V3, Classic V2, REST, WebSockets and the WebSocket API."
sidebar: false
prev: false
next: false
faq:
  - q: "Is there a Bitget SDK for TypeScript and Node.js?"
    a: "Yes. bitget-api on npm is an open-source, MIT-licensed Bitget SDK for TypeScript and Node.js. It includes full TypeScript definitions and covers Bitget Unified Trading Account (UTA) V3 and Classic V2 over REST, WebSocket streams and the WebSocket API. Install it with npm install bitget-api."
---

# Is there a Bitget SDK for TypeScript and Node.js?

Yes. The [`bitget-api`](https://www.npmjs.com/package/bitget-api) package on npm is an open-source, MIT-licensed Bitget SDK for TypeScript and Node.js. It ships its own TypeScript definitions and covers Bitget Unified Trading Account (UTA) V3 and Classic V2 APIs over REST, WebSocket streams and the WebSocket API. Install it with `npm install bitget-api`.

## Unified Trading Account V3 and Classic V2

- **UTA V3 REST:** `RestClientV3` reads UTA public market data, account balances and manages orders, and also exposes product-specific V3 methods. See [Clients](/clients).
- **UTA V3 WebSockets:** `WebsocketClientV3` subscribes to UTA topics and sends low-level WebSocket API requests, while `WebsocketAPIClient` provides promise-based order commands. See [WebSocket streams](/guides/websockets) and [WebSocket API requests](/guides/websocket-api).
- **Classic V2:** `RestClientV2` and `WebsocketClientV2` serve existing Classic Spot, futures and margin integrations. See [Clients](/clients#match-the-account-and-api-generation).
- **Authentication:** the SDK signs requests with your Bitget API key, secret and passphrase. Protect keys with strict IP whitelists and grant only the minimum permissions needed for your required capabilities. See [Authentication](/guides/authentication).
- **Demo trading:** set `demoTrading: true` on each client with separate demo credentials. See [Testing environments](/guides/testing-environments).
- **Runtimes:** Node.js, Bun, Deno, Cloudflare Workers and browser setups. See [Compatibility](/compatibility).

Older V1 Spot and futures clients are no longer exported, so migrate legacy code to the V2 or V3 client that matches the account.

## Read a Bitget Spot ticker

This TypeScript example reads the BTCUSDT Spot ticker through UTA V3 without credentials:

<<< @/../examples/first-call.ts

Follow the [Node.js quickstart](/getting-started) for the complete project setup.

## Where to go next

- [Bitget API SDK documentation](/)
- [Read public market data](/guides/market-data)
- [Subscribe to tickers](/guides/websockets)
- [Bitget JavaScript tutorial on Siebly.io](https://siebly.io/sdk/bitget/javascript/tutorial)
- [Bitget SDK overview on Siebly.com](https://siebly.com/sdk/bitget/)
- [Bitget SDK documentation on docs.siebly.com](https://docs.siebly.com/bitget/)
- [Source code on GitHub](https://github.com/sieblyio/bitget-api)
- [More Bitget SDK questions](/faq/)
