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

## Where to go next

- [Binance API SDK documentation](/)
- [Public market data over REST](/guides/market-data)
- [Public streams over WebSocket](/guides/websockets)
- [Binance JavaScript tutorial on Siebly.io](https://siebly.io/sdk/binance/javascript/tutorial)
- [Binance SDK overview on Siebly.com](https://siebly.com/sdk/binance/)
- [Source code on GitHub](https://github.com/sieblyio/binance)
- [More Binance SDK questions](/faq/)
