---
title: "KuCoin API SDK frequently asked questions"
description: "Short answers to common KuCoin API questions for JavaScript and TypeScript developers: TypeScript SDK, Spot, futures and Unified Trading Account clients, WebSockets, API passphrase and test orders."
sidebar: false
prev: false
next: false
faq:
  - q: "Is there a KuCoin SDK for TypeScript and Node.js?"
    a: "Yes. The kucoin-api package on npm is an open-source, MIT-licensed KuCoin SDK for TypeScript and Node.js. It ships full TypeScript definitions and covers KuCoin Spot, margin, futures and Unified Trading Account APIs over REST, WebSocket streams and the WebSocket API. Install it with npm install kucoin-api."
  - q: "Which kucoin-api client handles KuCoin futures or a Unified Trading Account?"
    a: "Use SpotClient for Classic Spot and margin, FuturesClient for Classic futures market data, positions and orders, and UnifiedAPIClient for Unified Trading Account market data, balances, positions and trading."
  - q: "Does kucoin-api support KuCoin WebSocket streams and the WebSocket API?"
    a: "Yes. WebsocketClient handles public and private subscriptions, where the second argument selects the connection such as spotPublicV1 or futuresPrivateV1. WebsocketAPIClient provides promise-based Spot, margin, futures and supported UTA order commands."
  - q: "How do I authenticate KuCoin API requests in Node.js?"
    a: "KuCoin private requests need an API key, secret and API passphrase, where the passphrase is the value chosen when the key was created. Keep them server-side, apply strict IP whitelists, and grant only the minimum permissions needed."
  - q: "How do I place and cancel KuCoin orders in Node.js?"
    a: "Create a SpotClient from kucoin-api with your API key, secret and passphrase, call submitHFOrder() to place high-frequency Spot orders, and amend or cancel with updateHFOrder() and cancelHFOrder()."
  - q: "Can I test KuCoin orders without sending them to the market?"
    a: "Yes. SpotClient.submitHFOrderTest() calls the Spot test-order endpoint with live credentials without submitting the order to the matching engine. kucoin-api uses live services and has no testnet or demoTrading constructor flag."
---

# KuCoin API SDK frequently asked questions

Common KuCoin API questions from JavaScript and TypeScript developers using [`kucoin-api`](https://www.npmjs.com/package/kucoin-api), the open-source Siebly KuCoin SDK.

## [Is there a KuCoin SDK for TypeScript and Node.js?](/faq/is-there-a-kucoin-sdk-for-typescript-and-nodejs)

Yes. `kucoin-api` on npm ships full TypeScript definitions, is MIT licensed, and covers KuCoin Spot, margin, futures and Unified Trading Account APIs over REST, WebSocket streams and the WebSocket API.

## [Which `kucoin-api` client handles KuCoin futures or a Unified Trading Account?](/clients)

`SpotClient` serves Classic Spot and margin. `FuturesClient` handles Classic futures, and `UnifiedAPIClient` handles Unified Trading Account data and trading. UTA parameters differ from Classic ones, so check the method's request type.

## [Does KuCoin have a WebSocket API?](/faq/does-kucoin-have-a-websocket-api)

Yes. `WebsocketClient` takes a connection key such as `spotPublicV1`, `spotPrivateV1` or `futuresPublicV1` when you subscribe. For promise-based order commands, see [WebSocket API requests](/guides/websocket-api).

## [How do I authenticate KuCoin API requests in Node.js?](/guides/authentication)

Provide your API key, secret and API passphrase. Store them server-side, apply strict IP whitelists, and grant only the minimum permissions your integration needs, with withdrawal permission left off. See the [KuCoin API key guide](/guides/api-key) to create a restricted key and check its permissions before deploying.

## [How do I place and cancel KuCoin orders in Node.js?](/faq/how-do-i-place-and-cancel-kucoin-orders-in-nodejs)

Use `SpotClient` with `submitHFOrder()`, `updateHFOrder()` and `cancelHFOrder()` (or `cancelHFOrderByClientOId()`), saving `clientOid` before submitting.

## [Can I test KuCoin orders without sending them to the market?](/faq/how-do-i-test-kucoin-orders-in-nodejs)

Yes. `SpotClient.submitHFOrderTest()` validates a Spot order against the test-order endpoint without reaching the matching engine.

[KuCoin API SDK documentation](/) · [Quickstart](/getting-started) · [Troubleshooting](/guides/troubleshooting)
