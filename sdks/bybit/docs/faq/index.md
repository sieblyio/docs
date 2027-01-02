---
title: "Bybit API SDK frequently asked questions"
description: "Short answers to common Bybit API questions for JavaScript and TypeScript developers: TypeScript SDK, V5 REST client, orders, WebSockets, WebSocket API, API keys, Testnet and demo trading."
sidebar: false
prev: false
next: false
faq:
  - q: "Is there a Bybit SDK for TypeScript and Node.js?"
    a: "Yes. The bybit-api package on npm is an open-source, MIT-licensed Bybit SDK for TypeScript and Node.js. It ships full TypeScript definitions and covers Bybit V5 REST endpoints, WebSocket streams and the WebSocket API. Install it with npm install bybit-api."
  - q: "Which bybit-api client should I use for Bybit V5 requests?"
    a: "RestClientV5 handles current V5 market data, account queries and trading endpoints over HTTP and returns promises. WebsocketClient delivers public and private subscriptions through update events, and WebsocketAPIClient returns promises for supported Bybit WebSocket API operations."
  - q: "Does bybit-api support Bybit WebSockets?"
    a: "Yes. WebsocketClient subscribes to public market data and private account topics with subscribeV5() and reconnects automatically. Register event listeners before subscribing."
  - q: "How do I place and cancel Bybit orders in Node.js?"
    a: "Create a RestClientV5 from bybit-api with your API key and secret, call submitOrder() with category, symbol, side, orderType, price and qty, and pass the returned orderId to cancelOrder() when cancelling."
  - q: "How do I authenticate with the Bybit API in Node.js?"
    a: "Pass your Bybit API key and secret to RestClientV5, WebsocketClient or WebsocketAPIClient, and the SDK signs private requests. Keep credentials server-side, apply strict IP whitelists, and grant only the minimum permissions needed for your application."
  - q: "Can I test bybit-api against Bybit Testnet or demo trading?"
    a: "Yes. Set testnet: true for Bybit Testnet, or demoTrading: true with testnet: false for demo trading created from your mainnet account. Each environment uses its own credentials."
---

# Bybit API SDK frequently asked questions

Answers for developers building on [`bybit-api`](https://www.npmjs.com/package/bybit-api), the open-source Siebly Bybit SDK for JavaScript and TypeScript.

## [Is there a Bybit SDK for TypeScript and Node.js?](/faq/is-there-a-bybit-sdk-for-typescript-and-nodejs)

Yes. `bybit-api` on npm ships full TypeScript definitions, is MIT licensed, and covers Bybit V5 REST endpoints, WebSocket streams and the WebSocket API.

## [Which `bybit-api` client should I use for Bybit V5 requests?](/clients)

`RestClientV5` covers V5 market data, account queries and trading over HTTP. For streaming data use `WebsocketClient`, and for promise-based WebSocket API calls use `WebsocketAPIClient`.

## [Does `bybit-api` support Bybit WebSockets and the WebSocket API?](/faq/does-bybit-have-a-websocket-api)

Yes. `WebsocketClient` subscribes to public and private topics with `subscribeV5()` and emits `update` events. See [private account updates](/guides/private-streams) for order and balance streams.

## [How do I place and cancel Bybit orders in Node.js?](/faq/how-do-i-place-and-cancel-bybit-orders-in-nodejs)

Create a `RestClientV5` with `throwExceptions: true`, call `submitOrder()` for Spot, linear, inverse or option orders, and cancel by `orderId` with `cancelOrder()`.

## [How do I authenticate with the Bybit API in Node.js?](/guides/authentication)

See the [Bybit API key guide](/guides/api-key) to create a restricted key and check its permissions before deploying.

Supply your API key and secret to the client and let the SDK sign private requests. Store both server-side, apply strict IP whitelists, and grant only the minimum permissions your application needs. Match credentials to Mainnet, Testnet or demo trading.

## [Can I test `bybit-api` against Bybit Testnet or demo trading?](/faq/how-do-i-use-the-bybit-testnet-api-in-nodejs)

Yes. Use `testnet: true` for Testnet, or `demoTrading: true` with `testnet: false` for demo trading. Each service needs credentials created in that environment.

[Bybit API SDK documentation](/) · [Quickstart](/getting-started) · [Troubleshooting](/guides/troubleshooting)
