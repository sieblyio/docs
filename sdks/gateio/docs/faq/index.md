---
title: "Gate.io API SDK frequently asked questions"
description: "Short answers to common Gate.io API questions for JavaScript and TypeScript developers: TypeScript SDK, Spot, margin and derivatives, WebSocket streams, WebSocket API, API keys and TestNet."
sidebar: false
prev: false
next: false
faq:
  - q: "Is there a Gate.io SDK for TypeScript and Node.js?"
    a: "Yes. The gateio-api package on npm is an open-source, MIT-licensed Gate.io (Gate.com) SDK for TypeScript and Node.js. It ships full TypeScript definitions and covers Gate.io Spot, margin and derivatives over REST, WebSocket streams and the WebSocket API. Install it with npm install gateio-api."
  - q: "Does one gateio-api client cover Gate.io Spot and perpetual futures?"
    a: "Yes. One RestClient covers multiple products, and method names identify the API family, such as getSpotTicker() for Spot and getFuturesTickers() for perpetual futures. Futures methods also take a settlement currency."
  - q: "How does gateio-api subscribe to Gate.io WebSocket channels?"
    a: "WebsocketClient.subscribe() takes a connection key as its second argument, such as spotV4 for Spot and margin or perpFuturesUSDTV4 for USDT-settled perpetual futures. WebsocketAPIClient provides promise-based Spot and perpetual-futures order requests over WebSockets."
  - q: "How do I authenticate Gate.io API requests in Node.js?"
    a: "Gate.io private requests use an API key and secret, and the SDK signs REST requests and WebSocket subscriptions automatically. Keep credentials server-side, apply strict IP whitelists, and grant only the minimum permissions needed, enabling trading only when your application places orders."
  - q: "How do I place and cancel Gate.io orders in Node.js?"
    a: "Create a RestClient from gateio-api with your API key and secret, call submitSpotOrder() with a t- prefixed text client order ID, and amend or cancel with updateSpotOrder() and cancelSpotOrder()."
  - q: "Does gateio-api support Gate.io TestNet?"
    a: "Yes. Set useTestnet: true on every REST, subscription and WebSocket API client, and use API credentials created in Gate's TestNet environment. The SDK defaults to production and has no separate demoTrading option."
---

# Gate.io API SDK frequently asked questions

Gate.io API questions answered for JavaScript and TypeScript developers using [`gateio-api`](https://www.npmjs.com/package/gateio-api), the open-source Siebly SDK for Gate.io (Gate.com).

## [Is there a Gate.io SDK for TypeScript and Node.js?](/faq/is-there-a-gateio-sdk-for-typescript-and-nodejs)

Yes. `gateio-api` on npm ships full TypeScript definitions, is MIT licensed, and covers Gate.io Spot, margin and derivatives over REST, WebSocket streams and the WebSocket API.

## [Does one `gateio-api` client cover Gate.io Spot and perpetual futures?](/clients)

Yes. `RestClient` covers several products, with method names such as `getSpotTicker()` and `getFuturesTickers()` identifying the API family. Remember that Spot amounts and futures contract sizes use different units.

## [Does Gate.io have a WebSocket API?](/faq/does-gateio-have-a-websocket-api)

Pass a connection key such as `spotV4` or `perpFuturesUSDTV4` as the second argument to `subscribe()`. See [private account updates](/guides/private-streams) for authenticated channels.

## [How do I authenticate Gate.io API requests in Node.js?](/guides/authentication)

Configure your API key and secret, and the SDK signs private calls. Keep both server-side, apply strict IP whitelists, and grant only the minimum permissions required. See the [Gate.io API key guide](/guides/api-key) to create a restricted key and check its permissions before deploying.

## [How do I place and cancel Gate.io orders in Node.js?](/faq/how-do-i-place-and-cancel-gateio-orders-in-nodejs)

Use `RestClient` with `submitSpotOrder()`, `getSpotOrder()`, `updateSpotOrder()` and `cancelSpotOrder()`, using a `t-` prefixed `text` client order ID.

## [Does `gateio-api` support Gate.io TestNet?](/faq/how-do-i-use-the-gateio-testnet-api-in-nodejs)

Yes. Set `useTestnet: true` on every client and use separate TestNet credentials.

[Gate.io API SDK documentation](/) · [Quickstart](/getting-started) · [Troubleshooting](/guides/troubleshooting)
