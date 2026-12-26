---
title: "Is there a Gate.io SDK for TypeScript and Node.js?"
titleTemplate: ":title | Gate.io SDK FAQ | Siebly Docs"
description: "Yes. gateio-api is an open-source, MIT-licensed Gate.io (Gate.com) SDK for TypeScript and Node.js covering Spot, margin, derivatives, REST, WebSockets, the WebSocket API and TestNet."
sidebar: false
prev: false
next: false
faq:
  - q: "Is there a Gate.io SDK for TypeScript and Node.js?"
    a: "Yes. gateio-api on npm is an open-source, MIT-licensed Gate.io (Gate.com) SDK for TypeScript and Node.js. It includes full TypeScript definitions and covers Gate.io Spot, margin and derivatives over REST, WebSocket streams and the WebSocket API. Install it with npm install gateio-api."
---

# Is there a Gate.io SDK for TypeScript and Node.js?

Yes. The [`gateio-api`](https://www.npmjs.com/package/gateio-api) package on npm is an open-source, MIT-licensed SDK for Gate.io (Gate.com) in TypeScript and Node.js. It ships its own TypeScript definitions and covers Spot, margin and derivatives over REST, WebSocket streams and the WebSocket API. Install it with `npm install gateio-api`.

## Gate.io Spot, margin and derivatives in one package

- **REST:** `RestClient` handles public market data, authenticated account reads and order commands, with methods such as `getSpotTicker()` and `getFuturesTickers()` for each API family. See [Clients](/clients).
- **WebSocket streams:** `WebsocketClient` subscribes to public and private channels using connection keys such as `spotV4` and `perpFuturesUSDTV4`, and the SDK also exports keys for BTC-settled perpetuals, delivery futures and options. See [WebSocket streams](/guides/websockets).
- **WebSocket API:** `WebsocketAPIClient` provides promise-based methods such as `getSpotOrderStatus()`, `submitNewSpotOrder()` and `submitNewFuturesOrder()`. See [WebSocket API requests](/guides/websocket-api).
- **Authentication:** private REST requests and WebSocket subscriptions are signed by the SDK from your API key and secret. Apply strict IP whitelists and grant only the minimum permissions needed for your required capabilities. See [Authentication](/guides/authentication).
- **TestNet:** `useTestnet: true` routes clients to Gate.io TestNet with TestNet credentials. See [Testing environments](/guides/testing-environments).
- **Runtimes:** Node.js, Bun, Deno, Cloudflare Workers and browser setups. See [Compatibility](/compatibility).

## Read a Gate.io Spot price

This TypeScript example reads the BTC_USDT Spot ticker from Gate.io without credentials:

<<< @/../examples/first-call.ts

Follow the [Node.js quickstart](/getting-started) for the full project setup.

## Where to go next

- [Gate.io API SDK documentation](/)
- [Read market data](/guides/market-data)
- [Stream tickers](/guides/websockets)
- [Gate.io JavaScript tutorial on Siebly.io](https://siebly.io/sdk/gate/javascript/tutorial)
- [Gate.io SDK overview on Siebly.com](https://siebly.com/sdk/gateio/)
- [Gate.io SDK documentation on docs.siebly.com](https://docs.siebly.com/gateio/)
- [Source code on GitHub](https://github.com/sieblyio/gateio-api)
- [More Gate.io SDK questions](/faq/)
