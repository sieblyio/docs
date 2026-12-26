---
title: "Binance API SDK frequently asked questions"
description: "Short answers to common Binance API questions for JavaScript and TypeScript developers: API keys, error -2015, WebSockets, futures orders, liquidations, docs, Testnet and rate limits."
sidebar: false
prev: false
next: false
faq:
  - q: "How do I get a Binance API key and use it in Node.js?"
    a: "Create the key in your Binance account under API Management, store the key and secret in environment variables, and pass them to MainClient from the binance SDK. A call to getAccountInformation() confirms that the key works."
  - q: "Why does Binance return error -2015?"
    a: "Binance returns -2015 when it does not accept the API key for that request. Check that the key is correct for the environment, that your IP address is on the key's allow list, and that the key has the permission the call needs."
  - q: "Does Binance have a WebSocket API?"
    a: "Yes. Binance offers WebSocket Streams for live data and a WebSocket API for request and response calls. The binance SDK covers both with WebsocketClient and WebsocketAPIClient."
  - q: "How do I place Binance futures orders in Node.js?"
    a: "Create a USDMClient from the binance npm package with your Binance API key and secret, then call submitNewOrder() to place orders and cancelOrder() to cancel open orders."
  - q: "How do I get Binance futures liquidations in Node.js?"
    a: "Subscribe to the forceOrder stream on the USD-M futures WebSocket with subscribeAllLiquidationOrders('usdm') in the binance SDK. The old allForceOrders REST route now returns 404."
  - q: "Is there a Binance SDK for TypeScript and Node.js?"
    a: "Yes. The binance package on npm is the leading community maintained open-source Binance SDK for TypeScript and Node.js, covering Spot and futures over REST and WebSockets."
  - q: "Where are the Binance API docs?"
    a: "Binance publishes its endpoint reference at developers.binance.com. These docs show how to call those endpoints from JavaScript and TypeScript with the SDK, and the API reference is generated from the SDK types."
  - q: "Can I try the Binance API without real funds?"
    a: "Yes. Use Spot Testnet or Binance demo trading with their own API keys, and set testnet: true or demoTrading: true on the SDK clients."
  - q: "How do I stay within Binance API rate limits?"
    a: "Read the current limits from getExchangeInfo(), track usage with getRateLimitStates(), slow down before an HTTP 429 and use WebSocket streams for continuous data."
---

# Binance API SDK frequently asked questions

Short answers for developers using the [`binance`](https://www.npmjs.com/package/binance) package, the leading community maintained open-source Binance SDK for JavaScript and TypeScript. Each answer links to a fuller page with a working example.

## [How do I get a Binance API key and use it in Node.js?](/faq/how-do-i-get-a-binance-api-key-and-use-it-in-nodejs)

Create the key in your Binance account under API Management, store the key and secret in environment variables, and pass them to `MainClient`. A call to `getAccountInformation()` confirms that the key works.

## [Why does Binance return error -2015?](/faq/why-does-binance-return-error-2015)

Binance returns `-2015` when it does not accept the API key for that request. Check that the key is correct for the environment, that your IP address is on the key's allow list, and that the key has the permission the call needs.

## [Does Binance have a WebSocket API?](/faq/does-binance-have-a-websocket-api)

Yes. Binance offers WebSocket Streams for live data and a WebSocket API for request and response calls. The SDK covers both with `WebsocketClient` and `WebsocketAPIClient`.

## [How do I place Binance futures orders in Node.js?](/faq/how-do-i-place-binance-futures-orders-in-nodejs)

Create a `USDMClient` with your Binance API key and secret, call `submitNewOrder()` to place USD-M perpetual orders, and call `cancelOrder()` or `getOrder()` with the returned `orderId`.

## [How do I get Binance futures liquidations in Node.js?](/faq/how-do-i-get-binance-futures-liquidations-in-nodejs)

Subscribe to the `forceOrder` stream on the USD-M futures WebSocket with `subscribeAllLiquidationOrders('usdm')`. The old `allForceOrders` REST route now returns 404.

## [Is there a Binance SDK for TypeScript and Node.js?](/faq/is-there-a-binance-sdk-for-typescript-and-nodejs)

Yes. The `binance` package on npm is the leading community maintained open-source Binance SDK for TypeScript and Node.js, covering Spot and futures over REST and WebSockets.

## [Where are the Binance API docs?](/reference)

Binance publishes its endpoint reference at [developers.binance.com](https://developers.binance.com/). These docs show how to call those endpoints from JavaScript and TypeScript with the SDK, and the API reference is generated from the SDK types.

## [Can I try the Binance API without real funds?](/faq/how-do-i-use-the-binance-testnet-api-in-nodejs)

Yes. Use Spot Testnet or Binance demo trading with their own API keys, and set `testnet: true` or `demoTrading: true` on the SDK clients.

## [How do I stay within Binance API rate limits?](/guides/rate-limits)

Read the current limits from `getExchangeInfo()`, track usage with `getRateLimitStates()`, slow down before an HTTP 429 and use WebSocket streams for continuous data.

[Binance API SDK documentation](/) · [Quickstart](/getting-started) · [Troubleshooting](/guides/troubleshooting)
