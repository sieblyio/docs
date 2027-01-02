---
title: "Coinbase API SDK frequently asked questions"
description: "Short answers to common Coinbase API questions for JavaScript and TypeScript developers: TypeScript SDK, Advanced Trade, CDP keys, WebSockets and Coinbase products."
sidebar: false
prev: false
next: false
faq:
  - q: "Is there a Coinbase SDK for TypeScript and Node.js?"
    a: "Yes. The coinbase-api package on npm is an open-source, MIT-licensed Coinbase SDK for TypeScript and Node.js. It ships full TypeScript definitions and covers Coinbase Advanced Trade, Global derivatives, Coinbase Exchange, Coinbase Prime, Coinbase App and Commerce over REST and WebSockets. Install it with npm install coinbase-api."
  - q: "Which client should I use for Coinbase Advanced Trade?"
    a: "Use CBAdvancedTradeClient for Advanced Trade spot and US futures (CFM), paired with WebsocketClient for live market and account streams. Use CBAdvancedTradeGlobalClient for international derivatives on the Global gateway."
  - q: "How do I authenticate with Coinbase Advanced Trade in Node.js?"
    a: "Create a Coinbase Developer Platform (CDP) ECDSA API key, keep the private key PEM strictly server-side, apply strict IP whitelists where available, and grant only the minimum permissions needed for your application."
  - q: "Does coinbase-api support WebSocket streams?"
    a: "Yes. WebsocketClient provides typed public market data and authenticated private account subscriptions across supported Coinbase APIs with automatic reconnect handling."
  - q: "How do I place and cancel Coinbase orders in Node.js?"
    a: "Create a CBAdvancedTradeClient from coinbase-api with your CDP ECDSA API key and private key PEM, call submitOrder() with a SubmitAdvTradeOrderRequest, and cancel with cancelOrders()."
  - q: "Can I test Coinbase integrations before placing live orders?"
    a: "Yes. Use order preview endpoints and sandbox environments where the Coinbase product supports them. See the testing environments guide for product-specific sandbox options."
---

# Coinbase API SDK frequently asked questions

Short answers for developers using [`coinbase-api`](https://www.npmjs.com/package/coinbase-api), the open-source Siebly Coinbase SDK for JavaScript and TypeScript.

## [Is there a Coinbase SDK for TypeScript and Node.js?](/faq/is-there-a-coinbase-sdk-for-typescript-and-nodejs)

Yes. The `coinbase-api` package on npm ships full TypeScript definitions, is MIT licensed, and covers Coinbase Advanced Trade, Global derivatives, Exchange, Prime, App and Commerce over REST and WebSockets.

## [Which client should I use for Coinbase Advanced Trade?](/clients)

Use `CBAdvancedTradeClient` for Advanced Trade spot and US futures (CFM), and `CBAdvancedTradeGlobalClient` for international derivatives. See [Coinbase products](/products) to match each Coinbase API family to its client.

## [How do I authenticate with Coinbase Advanced Trade in Node.js?](/guides/authentication)

Create a Coinbase Developer Platform (CDP) ECDSA API key, keep the PEM private key server-side, apply strict IP whitelists where supported, and grant only the minimum permissions needed. See the [Coinbase API key guide](/guides/api-key) to create a restricted key and check its permissions before deploying.

## [Does `coinbase-api` support WebSocket streams?](/faq/does-coinbase-have-a-websocket-api)

Yes. `WebsocketClient` handles public market streams and authenticated private updates with reconnect handling. See [Private streams](/guides/private-streams).

## [How do I place and cancel Coinbase orders in Node.js?](/faq/how-do-i-place-and-cancel-coinbase-orders-in-nodejs)

Use `CBAdvancedTradeClient` with `submitOrder()`, `getOrder()` and `cancelOrders()`, persisting `client_order_id` before sending.

## [Can I test Coinbase integrations before placing live orders?](/faq/how-do-i-preview-orders-and-use-coinbase-sandbox-in-nodejs)

Yes. Use order preview methods and product-specific sandbox environments where Coinbase provides them.

[Coinbase API SDK documentation](/) · [Quickstart](/getting-started) · [Troubleshooting](/guides/troubleshooting)
