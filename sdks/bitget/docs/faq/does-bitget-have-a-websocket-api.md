---
title: "Does Bitget have a WebSocket API?"
titleTemplate: ":title | Bitget SDK FAQ | Siebly Docs"
description: "Yes. Bitget provides WebSocket streams for live market and account data plus a UTA V3 WebSocket API for order operations. Use WebsocketClientV3 and WebsocketAPIClient in bitget-api."
sidebar: false
prev: false
next: false
faq:
  - q: "Does Bitget have a WebSocket API?"
    a: "Yes. Bitget offers public and private WebSocket streams for real-time market and account updates, plus a Unified Trading Account (UTA) V3 WebSocket API for request and response order operations. The bitget-api package covers both with WebsocketClientV3, WebsocketClientV2 and WebsocketAPIClient."
  - q: "How do I subscribe to Bitget WebSocket topics in Node.js?"
    a: "Create a WebsocketClientV3 from bitget-api, attach update, response and exception listeners, and call subscribe() with a topic object and WS_KEY_MAP.v3Public (or WS_KEY_MAP.v3Private for authenticated streams). Reconnects and resubscriptions are handled by the client."
---

# Does Bitget have a WebSocket API?

Yes. Bitget provides WebSocket streams for continuous public market data and private account updates, plus a Unified Trading Account (UTA) V3 WebSocket API for request and response order commands such as placing, updating and cancelling orders. In [`bitget-api`](https://www.npmjs.com/package/bitget-api), those surfaces map to `WebsocketClientV3` (or `WebsocketClientV2` for Classic accounts) and `WebsocketAPIClient`.

## Which client to use

- **`WebsocketClientV3`:** Subscribes to UTA V3 public market data (tickers, order books, trades, candles) and private account topics via `subscribe()`, passing a connection key such as `WS_KEY_MAP.v3Public` or `WS_KEY_MAP.v3Private`. Reconnects and resubscribes run automatically. See [WebSocket streams](/guides/websockets).
- **`WebsocketAPIClient`:** Sends awaitable UTA V3 order commands such as `submitNewOrder()`, `updateOrder()` and `cancelOrder()` over a persistent socket and returns promises. See [WebSocket API](/guides/websocket-api).

## Stream a public Bitget ticker

Public market streams require no API key. Attach event listeners before calling `subscribe()`:

<<< @/../examples/stream.ts

For private account streams or authenticated WebSocket API calls, keep your Bitget API key, secret and passphrase strictly server-side, apply strict IP whitelists, and grant only the minimum permissions needed for your application.

## Where to go next

- [Bitget WebSocket streams guide](/guides/websockets)
- [Bitget WebSocket API guide](/guides/websocket-api)
- [Private account streams](/guides/private-streams)
- [Bitget SDK overview on Siebly.com](https://siebly.com/sdk/bitget/)
- [Bitget JavaScript tutorial on Siebly.io](https://siebly.io/sdk/bitget/javascript/tutorial)
- [Source code on GitHub](https://github.com/sieblyio/bitget-api)
- [More Bitget SDK questions](/faq/)
