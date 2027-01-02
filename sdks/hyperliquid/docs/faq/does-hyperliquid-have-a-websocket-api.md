---
title: "Does Hyperliquid have a WebSocket API?"
titleTemplate: ":title | Hyperliquid SDK FAQ | Siebly Docs"
description: "Yes. Hyperliquid supports WebSocket subscriptions for live streams and a WebSocket POST protocol for request-response calls. @siebly/hyperliquid-api covers both."
sidebar: false
prev: false
next: false
faq:
  - q: "Does Hyperliquid have a WebSocket API?"
    a: "Yes. Hyperliquid supports WebSocket subscriptions for live market and account streams, and a WebSocket POST protocol for request and response calls. @siebly/hyperliquid-api covers both with WebsocketClient and WebsocketAPIClient."
---

# Does Hyperliquid have a WebSocket API?

Yes. Hyperliquid offers two WebSocket interfaces: streaming subscriptions for continuous market and account updates, and a WebSocket POST protocol for awaitable request and response calls over an open socket.

`@siebly/hyperliquid-api` exposes a dedicated client for each:

- **`WebsocketClient`:** subscribes to live topics such as `allMids`, `l2Book`, `trades`, `candle`, and private user fill or order updates, with automatic heartbeats, reconnects and resubscribes. See [WebSocket subscriptions](/guides/websockets).
- **`WebsocketAPIClient`:** extends `RestClient` and sends info queries and signed exchange actions over Hyperliquid's WebSocket POST protocol, returning standard promises you can `await`. See [WebSocket API](/guides/websocket-api).

## Make an awaitable WebSocket API request

This example sends a public request over `WebsocketAPIClient` and closes the connection cleanly:

<<< @/../examples/ws-request.ts

## When to use each client

Use `WebsocketClient` when you want pushed updates (order books, trades, candles, fills or order status changes). Use `WebsocketAPIClient` when you want request-response calls over a persistent connection without opening a new HTTP request each time.

## Where to go next

- [Hyperliquid WebSocket subscriptions guide](/guides/websockets)
- [Hyperliquid WebSocket API guide](/guides/websocket-api)
- [Private account streams](/guides/private-streams)
- [Hyperliquid SDK overview on Siebly.com](https://siebly.com/sdk/hyperliquid/)
- [More Hyperliquid SDK questions](/faq/)

The [Hyperliquid WebSocket service](/guides/websockets#multi-market-service) combines prices, order books, trades and candles for several markets and serves them to a browser.
