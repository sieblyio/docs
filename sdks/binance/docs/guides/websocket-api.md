---
title: "Binance WebSocket API in the SDK"
description: "Use the Binance WebSocket API in the SDK for request-response calls (place and query orders over a socket). This is separate from WebSocket market streams."
---

# Binance WebSocket API in the SDK

`WebsocketAPIClient` returns promises for supported Binance WebSocket API operations. The available methods differ from the REST clients; use the [client reference](/api/classes/WebsocketAPIClient) to check support for the product and operation you need.

<!--@include: @/.vitepress/shared/clients/awaitable-websocket.md-->

New to the Binance WebSocket API? [Does Binance have a WebSocket API?](/faq/does-binance-have-a-websocket-api) gives the short answer, with a working request.

## Requests and subscriptions

A request returns one result. Use [public streams](/guides/websockets) for continuous market data and [account updates](/guides/private-streams) to follow account and order changes. Request responses do not replace these subscriptions.

Use the [account access guide](/guides/authentication) for credentials and permissions before making authenticated requests. For order submissions, keep account updates connected and follow the [order management workflow](/guides/orders).

## Recover an uncertain outcome

A connection can fail after an exchange processes a request but before the response arrives. Follow [account updates](/guides/private-streams) and [reconcile uncertain outcomes](/guides/production#resolve-uncertain-order-outcomes) before retrying an order.
