---
title: "Is there a Binance SDK for TypeScript and Node.js?"
titleTemplate: ":title | Binance SDK FAQ | Siebly Docs"
description: "Yes. The binance package is the leading community maintained open-source Binance SDK for TypeScript and Node.js, covering Spot and futures over REST and WebSockets."
sidebar: false
prev: false
next: false
faq:
  - q: "Is there a Binance SDK for TypeScript and Node.js?"
    a: "Yes. The binance package on npm is the leading community maintained open-source Binance SDK for TypeScript and Node.js. It ships its own type definitions, is MIT licensed, and covers Spot, USD-M futures and COIN-M futures over REST and WebSockets. Install it with npm install binance."
  - q: "Can I use the Binance TypeScript SDK in CommonJS?"
    a: "Yes. In a .cjs file, load the client with const { MainClient } = require('binance'). For ES modules, use an .mjs file or set \"type\": \"module\" in package.json. See the Binance Node.js project guide."
  - q: "Does the Binance SDK include Binance Futures?"
    a: "Yes. USDMClient and CoinMClient ship in the same binance package as the Spot MainClient. See the Binance Futures API guide."
---

# Is there a Binance SDK for TypeScript and Node.js?

Yes. The [`binance`](https://www.npmjs.com/package/binance) package on npm is the leading community maintained open-source Binance SDK for TypeScript and Node.js. It ships its own type definitions, is MIT licensed, and covers Spot, USD-M futures and COIN-M futures over REST and WebSockets. Install it with `npm install binance`.

## What it covers

- **REST:** `MainClient` for Spot and account features, `USDMClient` for USD-M futures (`/fapi/*`), `CoinMClient` for COIN-M futures (`/dapi/*`) and `PortfolioClient` for Portfolio Margin, all in one typed package. See [Clients](/clients).
- **WebSockets:** `WebsocketClient` for market and account streams, and `WebsocketAPIClient` for request and response calls. See [WebSocket streams](/guides/websockets).
- **Keys:** HMAC, RSA and Ed25519 keys, detected from the secret you pass. Always restrict keys with strict IP whitelists and grant only the minimum permissions required. See [API key setup](/guides/api-key).
- **Environments:** production, Spot Testnet and demo trading. See [Testnet and demo trading](/guides/testing-environments).
- **Runtimes:** Node.js, Bun, Deno, Cloudflare Workers, and browser and mobile apps. See the [framework and runtime guides](/environments/node).

Signing, reconnects and rate-limit headers are handled by the SDK. Method names follow the Binance endpoints, so Binance's own API documentation maps directly to your code.

## Make a first request

This TypeScript example reads the BTCUSDT price. It needs no API key:

<<< @/../examples/first-call.ts

Follow the [Node.js quickstart](/getting-started) for the full project setup, or the [TypeScript guide](/environments/typescript) for compiler settings.

## Stream typed Binance prices {#typed-stream}

Save this program as `binance-stream.mts` on Node.js 24 and run `node binance-stream.mts`. The `formattedMessage` event uses readable field names, and `WsMessageBookTickerEventFormatted` describes the best bid and ask update.

<<< @/../examples/binance-api-nodejs-stream.ts

The program stops after 15 seconds and closes its connections. For other streams, see [Binance WebSockets](/guides/websockets). To place and cancel a test order, follow the [Binance API guide](/guides/binance-api-nodejs#place-order).

## Binance TypeScript SDK questions

### Can I use the Binance TypeScript SDK in CommonJS?

Yes. In a `.cjs` file, load the client with `const { MainClient } = require('binance')`. For ES modules, use an `.mjs` file or set `"type": "module"` in `package.json`. See the [Binance Node.js project guide](/environments/node).

### Does the Binance SDK include Binance Futures?

Yes. `USDMClient` and `CoinMClient` ship in the same `binance` package as the Spot `MainClient`. See the [Binance Futures API guide](/guides/futures-api).

## Where to go next

- [Binance API SDK documentation](/)
- [Public market data over REST](/guides/market-data)
- [Public streams over WebSocket](/guides/websockets)
- [Binance JavaScript tutorial on Siebly.io](https://siebly.io/sdk/binance/javascript/tutorial)
- [Binance SDK overview on Siebly.com](https://siebly.com/sdk/binance/)
- [Source code on GitHub](https://github.com/sieblyio/binance)
- [More Binance SDK questions](/faq/)
