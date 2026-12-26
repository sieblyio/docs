---
title: "Does Bybit have a WebSocket API?"
titleTemplate: ":title | Bybit SDK FAQ | Siebly Docs"
description: "Yes. Bybit provides V5 WebSocket streams for live market and account data plus a WebSocket API for order requests. Use WebsocketClient and WebsocketAPIClient in bybit-api."
sidebar: false
prev: false
next: false
faq:
  - q: "Does Bybit have a WebSocket API?"
    a: "Yes. Bybit offers V5 WebSocket streams for live public market data and private account updates, plus a WebSocket API for request and response order operations. The bybit-api package covers both with WebsocketClient and WebsocketAPIClient."
  - q: "How do I subscribe to Bybit V5 WebSocket topics in Node.js?"
    a: "Create a WebsocketClient from bybit-api, attach update, response and exception listeners, and call subscribeV5(topic, market) such as ws.subscribeV5('tickers.BTCUSDT', 'spot'). Reconnects and resubscriptions are handled by the client."
---

# Does Bybit have a WebSocket API?

Yes. Bybit provides V5 WebSocket streams for continuous public and private updates, as well as a WebSocket API for request and response operations such as order placement and cancellation. In [`bybit-api`](https://www.npmjs.com/package/bybit-api), those two surfaces map to `WebsocketClient` and `WebsocketAPIClient`.

## Which client to use

- **`WebsocketClient`:** Subscribes to V5 public market data (tickers, order books, trades, klines) and private account topics (orders, executions, positions, wallet) via `subscribeV5()`, emitting typed `update` events with automatic reconnect and resubscribe. See [WebSocket streams](/guides/websockets).
- **`WebsocketAPIClient`:** Sends awaitable request and response commands over a persistent socket and returns promises. See [WebSocket API](/guides/websocket-api).

## Stream a public Bybit V5 ticker

Public market streams require no API key. Attach event listeners before calling `subscribeV5()`:

<<< @/../examples/stream.ts

For private account streams or authenticated WebSocket API calls, keep your Bybit API key and secret strictly server-side, apply strict IP whitelists, and grant only the minimum permissions needed for your application.

## Where to go next

- [Bybit WebSocket streams guide](/guides/websockets)
- [Bybit WebSocket API guide](/guides/websocket-api)
- [Private account streams](/guides/private-streams)
- [Bybit SDK overview on Siebly.com](https://siebly.com/sdk/bybit/)
- [Bybit JavaScript SDK on Siebly.io](https://siebly.io/sdk/bybit/javascript)
- [Source code on GitHub](https://github.com/sieblyio/bybit-api)
- [More Bybit SDK questions](/faq/)
