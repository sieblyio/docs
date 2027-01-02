---
title: "OKX API SDK frequently asked questions"
description: "Short answers to common OKX API questions for JavaScript and TypeScript developers: TypeScript SDK, orders, WebSockets, API credentials, demo trading and regional endpoints."
sidebar: false
prev: false
next: false
faq:
  - q: "Is there an OKX SDK for TypeScript and Node.js?"
    a: "Yes. The okx-api package on npm is an open-source, MIT-licensed OKX SDK for TypeScript and Node.js. It ships full TypeScript definitions and covers Spot, margin and derivatives over REST, WebSocket streams and the WebSocket trading API. Install it with npm install okx-api."
  - q: "Does okx-api support OKX WebSockets and the WebSocket API?"
    a: "Yes. WebsocketClient handles public market data and private account subscriptions with automatic reconnect handling, and WebsocketAPIClient provides promise-based order commands over WebSockets."
  - q: "How do I place and cancel OKX orders in Node.js?"
    a: "Create a RestClient from okx-api with your API key, secret and passphrase, call submitOrder() with instId, clOrdId, tdMode, side, ordType, px and sz, and use amendOrder() or cancelOrder() to modify or cancel open orders."
  - q: "What credentials does OKX require for authenticated API calls?"
    a: "OKX requires an API key, API secret and API passphrase (the passphrase created with the API key, not your account password). Keep credentials server-side, apply strict IP whitelists, and grant only the minimum permissions needed for your application."
  - q: "Can I test the OKX API without real funds?"
    a: "Yes. Configure demoTrading: true on RestClient, WebsocketClient or WebsocketAPIClient using separate OKX demo trading API credentials."
  - q: "Does okx-api support OKX regional markets such as EEA and US?"
    a: "Yes. Pass the market option ('GLOBAL', 'EEA' or 'US') in the client configuration so REST and WebSocket endpoints route to the correct regional OKX service."
---

# OKX API SDK frequently asked questions

Short answers for developers using [`okx-api`](https://www.npmjs.com/package/okx-api), the open-source Siebly OKX SDK for JavaScript and TypeScript.

## [Is there an OKX SDK for TypeScript and Node.js?](/faq/is-there-an-okx-sdk-for-typescript-and-nodejs)

Yes. The `okx-api` package on npm ships full TypeScript definitions, is MIT licensed, and covers Spot, margin and derivatives over REST, WebSocket streams and the WebSocket trading API.

## [Does `okx-api` support OKX WebSockets and the WebSocket API?](/faq/does-okx-have-a-websocket-api)

Yes. `WebsocketClient` handles public market data and private account streams with automatic reconnects, and `WebsocketAPIClient` provides promise-based order placement and cancellation over WebSockets. See the [WebSocket API guide](/guides/websocket-api).

## [How do I place and cancel OKX orders in Node.js?](/faq/how-do-i-place-and-cancel-okx-orders-in-nodejs)

Create a `RestClient` with your OKX credentials, submit orders with `submitOrder()`, check `sCode === '0'` on each result, and call `amendOrder()` or `cancelOrder()` by `clOrdId` or `ordId`.

## [What credentials does OKX require for authenticated API calls?](/guides/authentication)

OKX uses an API key, API secret and API passphrase. Keep all three server-side, apply strict IP whitelists, and grant only the minimum permissions required for your integration. See the [OKX API key guide](/guides/api-key) to create a restricted key and check its permissions before deploying.

## [Can I test the OKX API without real funds?](/faq/how-do-i-use-the-okx-demo-trading-api-in-nodejs)

Yes. Enable `demoTrading: true` on `RestClient`, `WebsocketClient` or `WebsocketAPIClient` with dedicated OKX demo trading credentials.

## [Does `okx-api` support OKX regional markets?](/guides/configuration)

Yes. Set the `market` option (`GLOBAL`, `EEA` or `US`) in your client configuration so REST and WebSocket calls connect to your account's regional OKX service.

[OKX API SDK documentation](/) · [Quickstart](/getting-started) · [Troubleshooting](/guides/troubleshooting)
