---
title: "HTX API SDK frequently asked questions"
description: "Short answers to common HTX API questions for JavaScript and TypeScript developers: TypeScript SDK, Spot and futures clients, WebSocket connection keys, WebSocket trading, API keys and testing."
sidebar: false
prev: false
next: false
faq:
  - q: "Is there an HTX SDK for TypeScript and Node.js?"
    a: "Yes. The @siebly/htx-api package on npm is an open-source, MIT-licensed HTX SDK for TypeScript and Node.js. It ships full TypeScript definitions and covers HTX Spot and futures over REST, WebSocket streams and WebSocket trading APIs. Install it with npm install @siebly/htx-api."
  - q: "Which @siebly/htx-api client covers HTX futures?"
    a: "FuturesClient covers futures market data and trading, including linear swaps, coin-margined swaps, delivery contracts and V5 endpoints. SpotClient covers Spot market data, balances, orders, margin and account operations."
  - q: "How does @siebly/htx-api choose an HTX WebSocket connection?"
    a: "WebsocketClient.subscribe() takes a connection key as its second argument, such as spotPublic for public Spot data, spotPrivateV2 for private Spot updates or linearSwapPublic for linear swaps. WebsocketAPIClient provides promise-based Spot and derivatives trading commands over WebSockets."
  - q: "How do I authenticate HTX API requests in Node.js?"
    a: "Private HTX methods need an API key and secret with the relevant permissions. Start with read-only access, keep withdrawal permission disabled unless needed, store keys server-side, apply strict IP whitelists, and grant only the minimum permissions your application requires."
  - q: "How do I place and cancel HTX orders in Node.js?"
    a: "Create a SpotClient from @siebly/htx-api with your API key and secret, call submitOrder() with account-id, symbol, type, price, amount, source and client-order-id, and cancel with cancelOrderById()."
  - q: "Does @siebly/htx-api offer a testnet or demo mode?"
    a: "No. The released clients use production services and do not expose a testnet or demoTrading switch. Test with public tickers, instrument metadata and subscriptions, which need no credentials, before enabling trading."
---

# HTX API SDK frequently asked questions

Questions about the HTX API, answered for JavaScript and TypeScript developers using [`@siebly/htx-api`](https://www.npmjs.com/package/@siebly/htx-api), the open-source Siebly HTX SDK.

## [Is there an HTX SDK for TypeScript and Node.js?](/faq/is-there-an-htx-sdk-for-typescript-and-nodejs)

Yes. `@siebly/htx-api` on npm ships full TypeScript definitions, is MIT licensed, and covers HTX Spot and futures over REST, WebSocket streams and WebSocket trading APIs.

## [Which `@siebly/htx-api` client covers HTX futures?](/clients)

`FuturesClient` handles futures, including linear swaps, coin-margined swaps, delivery contracts and V5 endpoints. `SpotClient` handles Spot, and derivatives use their own contract identifiers and quantity units.

## [Does HTX have a WebSocket API?](/faq/does-htx-have-a-websocket-api)

Select a connection key such as `spotPublic`, `spotPrivateV2` or `linearSwapPublic` when calling `subscribe()`. See [WebSocket trading requests](/guides/websocket-api) for trading commands.

## [How do I authenticate HTX API requests in Node.js?](/guides/authentication)

Provide an HTX API key and secret. Keep them server-side, apply strict IP whitelists, start with read-only access, and grant only the minimum permissions required. See the [HTX API key guide](/guides/api-key) to create a restricted key and check its permissions before deploying.

## [How do I place and cancel HTX orders in Node.js?](/faq/how-do-i-place-and-cancel-htx-orders-in-nodejs)

Use `SpotClient` with `submitOrder()`, `getOrder()` and `cancelOrderById()`, passing your Spot `account-id`, lowercase symbol and `client-order-id`.

## [Does `@siebly/htx-api` offer a testnet or demo mode?](/guides/testing-environments)

No. Clients use production services, so begin with public data and [test without placing orders](/guides/testing-environments#test-without-placing-orders).

[HTX API SDK documentation](/) · [Quickstart](/getting-started) · [Troubleshooting](/guides/troubleshooting)
