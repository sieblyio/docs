---
title: "Is there an HTX SDK for TypeScript and Node.js?"
titleTemplate: ":title | HTX SDK FAQ | Siebly Docs"
description: "Yes. @siebly/htx-api is an open-source, MIT-licensed HTX SDK for TypeScript and Node.js covering HTX Spot and futures over REST, WebSocket streams and WebSocket trading APIs."
sidebar: false
prev: false
next: false
faq:
  - q: "Is there an HTX SDK for TypeScript and Node.js?"
    a: "Yes. @siebly/htx-api on npm is an open-source, MIT-licensed HTX SDK for TypeScript and Node.js. It includes full TypeScript definitions and covers HTX Spot and futures over REST, WebSocket streams and WebSocket trading APIs. Install it with npm install @siebly/htx-api."
---

# Is there an HTX SDK for TypeScript and Node.js?

Yes. The [`@siebly/htx-api`](https://www.npmjs.com/package/@siebly/htx-api) package on npm is an open-source, MIT-licensed HTX SDK for TypeScript and Node.js. It ships its own TypeScript definitions and covers HTX Spot and futures over REST, public and private WebSocket streams, and WebSocket trading APIs. Install it with `npm install @siebly/htx-api`.

## HTX Spot and futures coverage

- **Spot REST:** `SpotClient` reads Spot market data and balances and manages Spot orders, margin and account operations. Spot symbols are lowercase, such as `btcusdt`. See [Clients](/clients).
- **Futures REST:** `FuturesClient` covers futures market data and trading, including linear swaps, coin-margined swaps, delivery contracts and V5 endpoints. See [Clients](/clients).
- **WebSockets:** `WebsocketClient` subscribes to public market data and private account updates using connection keys such as `spotPublic`, `spotPrivateV2` and `linearSwapPrivate`. See [WebSocket streams](/guides/websockets).
- **WebSocket trading:** `WebsocketAPIClient` provides promise-based Spot and derivatives trading commands, and low-level commands go through `sendWSAPIRequest()`. See [WebSocket API requests](/guides/websocket-api).
- **Authentication:** private methods use an HTX API key and secret. Apply strict IP whitelists, start with read-only access, keep withdrawal permission disabled unless needed, and grant only the minimum permissions required for your capabilities. See [Authentication](/guides/authentication).
- **Testing:** clients use production services, so validate integrations with public data first. See [Testing without orders](/guides/testing-environments).
- **Runtimes:** Node.js, Bun, Deno, Cloudflare Workers and browser setups. See [Compatibility](/compatibility).

## Read an HTX Spot price

This TypeScript example reads the btcusdt Spot ticker from HTX without credentials:

<<< @/../examples/first-call.ts

Follow the [Node.js quickstart](/getting-started) for the full project setup.

## Where to go next

- [HTX API SDK documentation](/)
- [Read market data](/guides/market-data)
- [Subscribe to prices](/guides/websockets)
- [HTX JavaScript tutorial on Siebly.io](https://siebly.io/sdk/htx/javascript/tutorial)
- [HTX SDK overview on Siebly.com](https://siebly.com/sdk/htx/)
- [HTX SDK documentation on docs.siebly.com](https://docs.siebly.com/htx/)
- [Source code on GitHub](https://github.com/sieblyio/htx-api)
- [More HTX SDK questions](/faq/)
