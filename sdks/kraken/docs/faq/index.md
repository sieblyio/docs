---
title: "Kraken API SDK frequently asked questions"
description: "Short answers to common Kraken API questions for JavaScript and TypeScript developers: TypeScript SDK, Spot and Futures clients, WebSockets, WebSocket API, API keys and order validation."
sidebar: false
prev: false
next: false
faq:
  - q: "Is there a Kraken SDK for TypeScript and Node.js?"
    a: "Yes. The @siebly/kraken-api package on npm is an open-source, MIT-licensed Kraken SDK for TypeScript and Node.js. It ships full TypeScript definitions and covers Kraken Spot and Futures REST APIs, WebSocket subscriptions and the Spot WebSocket API. Install it with npm install @siebly/kraken-api."
  - q: "Which @siebly/kraken-api client should I use for Kraken Futures?"
    a: "Use DerivativesClient for Kraken Futures market data, account queries and trading over REST, and WebsocketClient for Futures subscriptions. SpotClient handles Spot endpoints. Spot and Futures use different credentials, symbols and response formats."
  - q: "Is @siebly/kraken-api the same package as kraken-api?"
    a: "No, the scoped package @siebly/kraken-api is the Siebly Kraken SDK. The unscoped kraken-api package on npm is a different library."
  - q: "How do I authenticate with the Kraken API in Node.js?"
    a: "Private Spot and Futures calls need credentials with the relevant permissions for that product, and the SDK manages request signing. Keep keys server-side, apply strict IP whitelists, and grant only the minimum permissions needed. Private Spot WebSocket subscriptions also need the key's WebSocket access permission."
  - q: "Can I check a Kraken Spot order without placing it?"
    a: "Yes. Spot order requests support validate: true, which sends an authenticated validation request to production without submitting the order to the market. Kraken Spot has no public testnet."
---

# Kraken API SDK frequently asked questions

Kraken API questions, answered for developers using [`@siebly/kraken-api`](https://www.npmjs.com/package/@siebly/kraken-api), the open-source Siebly Kraken SDK for JavaScript and TypeScript.

## [Is there a Kraken SDK for TypeScript and Node.js?](/faq/is-there-a-kraken-sdk-for-typescript-and-nodejs)

Yes. `@siebly/kraken-api` on npm ships full TypeScript definitions, is MIT licensed, and covers Kraken Spot and Futures REST APIs, WebSocket subscriptions and the Spot WebSocket API.

## [Which `@siebly/kraken-api` client should I use for Kraken Futures?](/clients)

`DerivativesClient` handles Futures REST calls and `WebsocketClient` handles Futures subscriptions. Use `SpotClient` for Spot endpoints, keeping in mind that the two products differ in credentials, symbols and responses.

## [Is `@siebly/kraken-api` the same package as `kraken-api`?](/)

Install the scoped `@siebly/kraken-api`. The unscoped `kraken-api` package is a different library.

## [How do I authenticate with the Kraken API in Node.js?](/guides/authentication)

Supply credentials for the product you trade and let the SDK sign requests. Store keys server-side, apply strict IP whitelists, and grant only the minimum permissions required. See [private account updates](/guides/private-streams) for authenticated streams. See the [Kraken API key guide](/guides/api-key) to create restricted Spot and Futures keys and check their permissions.

## [Can I check a Kraken Spot order without placing it?](/faq/how-do-i-validate-and-place-kraken-orders-in-nodejs)

Yes. Use `validate: true` on a Spot order request to validate it against production without sending it to the market. See [testing without orders](/guides/testing-environments).

## [Does Kraken have a WebSocket API?](/faq/does-kraken-have-a-websocket-api)

Yes. `WebsocketClient` handles Kraken Spot and Futures WebSocket v2 streams, and `WebsocketAPIClient` provides awaitable Spot WebSocket API requests.

[Kraken API SDK documentation](/) · [Quickstart](/getting-started) · [Troubleshooting](/guides/troubleshooting)
