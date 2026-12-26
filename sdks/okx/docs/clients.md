---
title: "OKX API SDK REST and WebSocket clients (TypeScript & Node.js)"
description: "Choose RestClient, WebsocketClient or WebsocketAPIClient in the OKX TypeScript and JavaScript SDK for Node.js REST requests, streams and WebSocket API orders."
---

# OKX API SDK clients

Use `RestClient` for individual requests and `WebsocketClient` for ongoing market and account updates. Both cover Spot and derivatives.

<!-- #region client-list -->
- [RestClient](/api/classes/RestClient): public market data, authenticated account reads and order commands over REST.
- [WebsocketClient](/api/classes/WebsocketClient): public and private subscriptions, connection lifecycle events and low-level WebSocket API requests.
- [WebsocketAPIClient](/api/classes/WebsocketAPIClient): promise-based order commands over WebSockets.
<!-- #endregion client-list -->

## Combine REST requests and subscriptions {#rest-and-subscriptions-work-together}

Use one long-lived REST client for your account and region. Start with [`getTicker()`](/api/classes/RestClient#getticker), then configure credentials for [`getBalance()`](/api/classes/RestClient#getbalance). The same client covers Spot and derivatives: select the instrument and trading mode in each request rather than choosing a separate futures class.

Use `WebsocketClient` for ongoing prices and account state. It selects the public, private or business connection from the channel, signs private logins and restores subscriptions after reconnects. After a disconnect, use REST to recover changes missed by the stream.

## Send WebSocket API requests {#awaitable-websocket-commands}

<!--@include: @/.vitepress/shared/clients/awaitable-websocket.md-->

`WebsocketAPIClient` exposes methods such as `submitNewOrder()`, `amendOrder()` and `cancelOrder()`. Use the private orders subscription to follow fills and other order changes after a command is accepted.

New applications should use `WebsocketClient`, not the exported legacy client. See [WebSocket API requests](/guides/websocket-api) for the request and response differences.
