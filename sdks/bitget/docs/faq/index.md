---
title: "Bitget API SDK frequently asked questions"
description: "Short answers to common Bitget API questions for JavaScript and TypeScript developers: TypeScript SDK, Unified Trading Account V3, Classic V2, WebSockets, API passphrase and demo trading."
sidebar: false
prev: false
next: false
faq:
  - q: "Is there a Bitget SDK for TypeScript and Node.js?"
    a: "Yes. The bitget-api package on npm is an open-source, MIT-licensed Bitget SDK for TypeScript and Node.js. It ships full TypeScript definitions and covers Bitget Unified Trading Account (UTA) V3 and Classic V2 over REST, WebSocket streams and the WebSocket API. Install it with npm install bitget-api."
  - q: "Should I use Bitget UTA V3 or Classic V2 clients in bitget-api?"
    a: "Use RestClientV3 and WebsocketClientV3 for a Unified Trading Account, which is the recommended starting point for new integrations. Use RestClientV2 and WebsocketClientV2 for existing Classic accounts. Creating a V3 client does not convert a Classic account to UTA."
  - q: "Does bitget-api support the Bitget WebSocket API?"
    a: "Yes. WebsocketClientV3 handles UTA V3 subscriptions and low-level WebSocket API requests, and WebsocketAPIClient provides promise-based UTA V3 order commands such as submitNewOrder, updateOrder and cancelOrder."
  - q: "What credentials does the Bitget API need?"
    a: "Bitget private requests need an API key, API secret and API passphrase, where the passphrase belongs to the key. Keep all three server-side, apply strict IP whitelists, and grant only the minimum permissions needed, such as read access for balance queries."
  - q: "How do I place and cancel Bitget orders in Node.js?"
    a: "Create a RestClientV3 from bitget-api with your API key, secret and passphrase, call submitNewOrder() with category, symbol, clientOid, side, orderType, price and qty, and amend or cancel with modifyOrder() and cancelOrder()."
  - q: "How do I test bitget-api with simulated funds?"
    a: "Create a demo API key in Bitget Demo mode and set demoTrading: true on every REST and WebSocket client. bitget-api uses demoTrading rather than a testnet flag."
---

# Bitget API SDK frequently asked questions

Practical answers for teams using [`bitget-api`](https://www.npmjs.com/package/bitget-api), the open-source Siebly Bitget SDK for JavaScript and TypeScript.

## [Is there a Bitget SDK for TypeScript and Node.js?](/faq/is-there-a-bitget-sdk-for-typescript-and-nodejs)

Yes. `bitget-api` on npm ships full TypeScript definitions, is MIT licensed, and covers Bitget Unified Trading Account (UTA) V3 and Classic V2 over REST, WebSocket streams and the WebSocket API.

## [Should I use Bitget UTA V3 or Classic V2 clients in `bitget-api`?](/clients)

Start new integrations with `RestClientV3` and `WebsocketClientV3` for UTA. Keep `RestClientV2` and `WebsocketClientV2` for existing Classic accounts, since a V3 client does not convert the account.

## [Does Bitget have a WebSocket API?](/faq/does-bitget-have-a-websocket-api)

Yes. `WebsocketAPIClient` wraps V3 order commands such as `submitNewOrder()`, `updateOrder()` and `cancelOrder()` as promises. `WebsocketClientV3` covers subscriptions and low-level requests.

## [What credentials does the Bitget API need?](/guides/authentication)

Bitget uses an API key, API secret and the passphrase created with that key. Keep them server-side, apply strict IP whitelists, and grant only the minimum permissions required, leaving withdrawal permission disabled unless it is genuinely needed. See the [Bitget API key guide](/guides/api-key) to create a restricted key and check its permissions before deploying.

## [How do I place and cancel Bitget orders in Node.js?](/faq/how-do-i-place-and-cancel-bitget-orders-in-nodejs)

Use `RestClientV3` with `submitNewOrder()`, `getOrderInfo()`, `modifyOrder()` and `cancelOrder()`, saving `clientOid` before submitting.

## [How do I test `bitget-api` with simulated funds?](/faq/how-do-i-use-the-bitget-demo-trading-api-in-nodejs)

Switch to Bitget Demo mode, create demo credentials, and set `demoTrading: true` on each client. Demo works for both UTA and Classic clients.

[Bitget API SDK documentation](/) · [Quickstart](/getting-started) · [Troubleshooting](/guides/troubleshooting)
