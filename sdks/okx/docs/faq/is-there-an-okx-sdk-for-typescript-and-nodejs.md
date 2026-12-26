---
title: "Is there an OKX SDK for TypeScript and Node.js?"
titleTemplate: ":title | OKX SDK FAQ | Siebly Docs"
description: "Yes. okx-api is an open-source, MIT-licensed OKX SDK for TypeScript and Node.js covering Spot, margin, perpetuals, futures, REST and WebSockets."
sidebar: false
prev: false
next: false
faq:
  - q: "Is there an OKX SDK for TypeScript and Node.js?"
    a: "Yes. okx-api on npm is an open-source, MIT-licensed OKX SDK for TypeScript and Node.js. It includes full TypeScript definitions and covers Spot, margin and derivatives over REST, WebSocket streams and the WebSocket API. Install it with npm install okx-api."
---

# Is there an OKX SDK for TypeScript and Node.js?

Yes. The [`okx-api`](https://www.npmjs.com/package/okx-api) package on npm is an open-source, MIT-licensed OKX SDK for TypeScript and Node.js. It ships its own TypeScript definitions and covers Spot, margin, perpetuals and futures over REST, WebSocket streams and the WebSocket API. Install it with `npm install okx-api`.

## What it covers

- **REST:** `RestClient` for public market data, account balances and order management across Spot and derivatives using a single client. See [Clients](/clients).
- **WebSockets:** `WebsocketClient` for public and private subscriptions, and `WebsocketAPIClient` for promise-based order commands over WebSockets. See [WebSocket streams](/guides/websockets) and [WebSocket API](/guides/websocket-api).
- **Authentication:** automatic request signing for OKX API key, secret and passphrase credentials. Always protect keys with strict IP whitelists and grant only the minimum permissions needed for your required capabilities. See [Authentication](/guides/authentication).
- **Environments:** live global, EEA and US regional markets plus OKX demo trading via `demoTrading: true`. See [Configuration](/guides/configuration) and [Testing environments](/guides/testing-environments).
- **Runtimes:** Node.js, Bun, Deno and browser runtimes. See [Compatibility](/compatibility).

Request signing, regional routing and WebSocket reconnect handling are built into the SDK.

## Make a first request

This TypeScript example reads a public ticker from OKX without credentials:

<<< @/../examples/first-call.ts

Follow the [Node.js quickstart](/getting-started) for the full project setup.

## Where to go next

- [OKX API SDK documentation](/)
- [Public market data over REST](/guides/market-data)
- [Public streams over WebSocket](/guides/websockets)
- [OKX JavaScript tutorial on Siebly.io](https://siebly.io/sdk/okx/javascript/tutorial)
- [OKX SDK overview on Siebly.com](https://siebly.com/sdk/okx/)
- [Source code on GitHub](https://github.com/sieblyio/okx-api)
- [More OKX SDK questions](/faq/)
