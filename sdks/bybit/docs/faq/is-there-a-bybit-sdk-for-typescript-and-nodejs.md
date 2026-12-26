---
title: "Is there a Bybit SDK for TypeScript and Node.js?"
titleTemplate: ":title | Bybit SDK FAQ | Siebly Docs"
description: "Yes. bybit-api is an open-source, MIT-licensed Bybit SDK for TypeScript and Node.js covering Bybit V5 REST, WebSocket streams, the WebSocket API, Testnet and demo trading."
sidebar: false
prev: false
next: false
faq:
  - q: "Is there a Bybit SDK for TypeScript and Node.js?"
    a: "Yes. bybit-api on npm is an open-source, MIT-licensed Bybit SDK for TypeScript and Node.js. It includes full TypeScript definitions and covers Bybit V5 REST endpoints, WebSocket streams and the WebSocket API. Install it with npm install bybit-api."
---

# Is there a Bybit SDK for TypeScript and Node.js?

Yes. [`bybit-api`](https://www.npmjs.com/package/bybit-api) on npm is an open-source, MIT-licensed Bybit SDK for TypeScript and Node.js. The package includes its own TypeScript definitions and covers Bybit V5 REST endpoints, WebSocket streams and the WebSocket API. Install it with `npm install bybit-api`.

## Bybit V5 coverage in `bybit-api`

- **REST:** `RestClientV5` reads market data, queries account state and manages orders across Bybit V5 categories such as Spot and derivatives. See [Clients](/clients).
- **WebSockets:** `WebsocketClient` subscribes to public and private V5 topics through `subscribeV5()`, and `WebsocketAPIClient` returns promises for supported WebSocket API operations. See [WebSocket streams](/guides/websockets) and [WebSocket API requests](/guides/websocket-api).
- **Authentication:** private requests are signed by the SDK from your API key and secret. Apply strict IP whitelists to every key and grant only the minimum permissions needed for your required capabilities. See [Authentication](/guides/authentication).
- **Testing:** Mainnet is the default; `testnet: true` selects Testnet and `demoTrading: true` selects demo trading. See [Testnet and demo trading](/guides/testing-environments).
- **Runtimes:** Node.js with ES modules or CommonJS, and TypeScript projects using the included definitions. See the [Node.js guide](/environments/node) and [TypeScript guide](/environments/typescript).

Request signing, WebSocket authentication and reconnect handling live inside the SDK, so application code works with typed requests and responses.

## Read a Bybit Spot price

This TypeScript example reads the BTCUSDT Spot ticker from Bybit without credentials:

<<< @/../examples/first-call.ts

The [Node.js quickstart](/getting-started) walks through the full project setup.

## Where to go next

- [Bybit API SDK documentation](/)
- [Read an order book](/guides/market-data)
- [Subscribe to live market updates](/guides/websockets)
- [Bybit JavaScript tutorial on Siebly.io](https://siebly.io/sdk/bybit/javascript/tutorial)
- [Bybit SDK overview on Siebly.com](https://siebly.com/sdk/bybit/)
- [Bybit SDK documentation on docs.siebly.com](https://docs.siebly.com/bybit/)
- [Source code on GitHub](https://github.com/sieblyio/bybit-api)
- [More Bybit SDK questions](/faq/)
