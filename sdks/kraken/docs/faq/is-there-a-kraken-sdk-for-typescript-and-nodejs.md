---
title: "Is there a Kraken SDK for TypeScript and Node.js?"
titleTemplate: ":title | Kraken SDK FAQ | Siebly Docs"
description: "Yes. @siebly/kraken-api is an open-source, MIT-licensed Kraken SDK for TypeScript and Node.js covering Kraken Spot and Futures over REST, WebSocket subscriptions and the Spot WebSocket API."
sidebar: false
prev: false
next: false
faq:
  - q: "Is there a Kraken SDK for TypeScript and Node.js?"
    a: "Yes. @siebly/kraken-api on npm is an open-source, MIT-licensed Kraken SDK for TypeScript and Node.js. It includes full TypeScript definitions and covers Kraken Spot and Futures REST APIs, WebSocket subscriptions and the Spot WebSocket API. Install it with npm install @siebly/kraken-api."
---

# Is there a Kraken SDK for TypeScript and Node.js?

Yes. [`@siebly/kraken-api`](https://www.npmjs.com/package/@siebly/kraken-api) on npm is an open-source, MIT-licensed Kraken SDK for TypeScript and Node.js. The package ships its own TypeScript definitions and covers Kraken Spot and Futures REST APIs, WebSocket subscriptions and the Spot WebSocket API. Install it with `npm install @siebly/kraken-api`, using the scoped name because the unscoped `kraken-api` package is a different library.

## Kraken Spot and Futures clients

- **Spot REST:** `SpotClient` covers Spot market data, balances, orders and account operations. See [Clients](/clients).
- **Futures REST:** `DerivativesClient` covers Futures market data, account queries and trading. See [Clients](/clients).
- **WebSockets:** `WebsocketClient` handles public and private Spot and Futures subscriptions, selected with keys from `WS_KEY_MAP` such as `spotPublicV2`, and `WebsocketAPIClient` exposes awaitable Spot WebSocket API requests. See [WebSocket streams](/guides/websockets) and [WebSocket API requests](/guides/websocket-api).
- **Authentication:** request signing is managed by the SDK. Apply strict IP whitelists and grant only the minimum permissions needed for your required capabilities; private Spot WebSocket subscriptions also require the key's WebSocket access permission. See [Authentication](/guides/authentication).
- **Testing:** Kraken Spot has no public testnet, so use public market data for connectivity checks and `validate: true` for authenticated Spot order checks. See [Testing environments](/guides/testing-environments).
- **Runtimes:** Node.js with the included type definitions. See the [Node.js guide](/environments/node) and [TypeScript guide](/environments/typescript).

The SDK also manages WebSocket connections and resubscriptions.

## Read a Kraken Spot price

This TypeScript example reads the XBTUSD ticker from Kraken without credentials:

<<< @/../examples/first-call.ts

The [Node.js quickstart](/getting-started) shows the complete JavaScript program.

## Where to go next

- [Kraken API SDK documentation](/)
- [Read Spot and Futures market data](/guides/market-data)
- [Subscribe to ticker updates](/guides/websockets)
- [Kraken JavaScript tutorial on Siebly.io](https://siebly.io/sdk/kraken/javascript/tutorial)
- [Kraken SDK overview on Siebly.com](https://siebly.com/sdk/kraken/)
- [Kraken SDK documentation on docs.siebly.com](https://docs.siebly.com/kraken/)
- [Source code on GitHub](https://github.com/sieblyio/kraken-api)
- [More Kraken SDK questions](/faq/)
