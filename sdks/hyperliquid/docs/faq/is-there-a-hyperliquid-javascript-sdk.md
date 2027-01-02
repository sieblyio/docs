---
title: "Is there a Hyperliquid JavaScript SDK?"
titleTemplate: ":title | Hyperliquid SDK FAQ | Siebly Docs"
description: "Yes. @siebly/hyperliquid-api is an open-source Hyperliquid JavaScript SDK for Node.js that also ships TypeScript types. Call the Hyperliquid API with plain JavaScript, import or require, and no build step."
sidebar: false
prev: false
next: false
faq:
  - q: "Is there a Hyperliquid JavaScript SDK?"
    a: "Yes. @siebly/hyperliquid-api on npm is an open-source, MIT-licensed Hyperliquid JavaScript SDK for Node.js. It runs as plain JavaScript with ES module import or CommonJS require, and it ships TypeScript definitions for projects that use them. It covers perpetuals, Spot, HIP-3 markets, account queries, signed actions and WebSockets."
  - q: "Can I use the Hyperliquid JavaScript SDK without TypeScript?"
    a: "Yes. Install @siebly/hyperliquid-api, save your code as an .mjs file and run it with node. No TypeScript compiler or build step is needed. CommonJS projects can use require('@siebly/hyperliquid-api') from a .cjs file."
---

# Is there a Hyperliquid JavaScript SDK?

Yes. The [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) package on npm is an open-source, MIT-licensed Hyperliquid JavaScript SDK for Node.js. The same package is a TypeScript SDK: it ships its own type definitions, but plain JavaScript works without a compiler or build step. It covers perpetuals, Spot, HIP-3 markets, account queries, signed trading actions and WebSockets.

## Use it from plain JavaScript

Install the package:

```sh
npm install @siebly/hyperliquid-api
```

Save this as `prices.mjs` and run `node prices.mjs`. It reads the BTC mid price from the Hyperliquid API and needs no wallet or private key:

<<< @/../examples/first-call.ts{js}

For CommonJS, save the same logic in a `.cjs` file and load the client with `const { RestClient } = require('@siebly/hyperliquid-api')`. The [Node.js quickstart](/getting-started) shows the run command and expected output, and the [complete Node.js project](/environments/node) includes both module formats.

## Stream prices in JavaScript

`WebsocketClient` pushes live updates to a `message` listener. This example subscribes to `allMids` and closes the connection after 30 seconds:

<<< @/../examples/stream.ts{js}

See [WebSocket subscriptions](/guides/websockets) for order books, trades, candles and account streams.

## What the JavaScript SDK handles for you

- **Clients:** `RestClient` for HTTP requests, `WebsocketClient` for live streams and `WebsocketAPIClient` for awaitable requests over a WebSocket. See [Clients](/clients).
- **Signing:** EIP-712 and MessagePack signing for Hyperliquid API wallets (agent wallets), with nonce handling. See [API wallet setup](/guides/api-key).
- **Asset names:** readable names such as `BTC`, `HYPE/USDC` and `xyz:TSLA` are mapped to asset IDs. See [asset IDs](/guides/market-data#asset-ids).
- **Connections:** WebSocket heartbeats, reconnects and resubscribes.
- **Runtimes:** Node.js, Bun, Deno, Cloudflare Workers, and browser apps built with Vite, React or Next.js. See the [framework and runtime guides](/environments/node).

## Where to go next

- [Build a live dashboard with the Hyperliquid JavaScript SDK](/guides/hyperliquid-javascript-sdk)
- [Hyperliquid API SDK quickstart](/getting-started)
- [Is there a Hyperliquid SDK for TypeScript and Node.js?](/faq/is-there-a-hyperliquid-sdk-for-typescript-and-nodejs)
- [How do I use the Hyperliquid API in Node.js?](/faq/how-do-i-use-the-hyperliquid-api-in-nodejs)
- [Hyperliquid JavaScript SDK overview on Siebly.io](https://siebly.io/sdk/hyperliquid/javascript)
- [Hyperliquid SDK overview on Siebly.com](https://siebly.com/sdk/hyperliquid/)
- [Source code on GitHub](https://github.com/sieblyio/hyperliquid-api)
- [More Hyperliquid SDK questions](/faq/)

The [Hyperliquid TypeScript and JavaScript SDK](https://docs.siebly.com/hyperliquid/) includes both ES module and CommonJS examples, with TypeScript code for markets, accounts and streams.
