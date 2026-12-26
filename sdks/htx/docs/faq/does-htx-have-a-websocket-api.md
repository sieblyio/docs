---
title: "Does HTX have a WebSocket API?"
titleTemplate: ":title | HTX SDK FAQ | Siebly Docs"
description: "Yes. HTX provides WebSocket streams for live Spot and futures data plus a WebSocket API for order trading. Use WebsocketClient and WebsocketAPIClient in @siebly/htx-api."
sidebar: false
prev: false
next: false
faq:
  - q: "Does HTX have a WebSocket API?"
    a: "Yes. HTX offers WebSocket streams for real-time Spot and futures market and account data, plus WebSocket trading APIs for request and response order operations. The @siebly/htx-api package covers both with WebsocketClient and WebsocketAPIClient."
  - q: "How do I subscribe to HTX WebSocket channels in Node.js?"
    a: "Create a WebsocketClient from @siebly/htx-api, attach message and exception listeners, and call subscribe(topic, wsKey) such as ws.subscribe('market.btcusdt.detail', 'spotPublic'). The client handles gzip decompression, pings, reconnects and resubscriptions."
---

# Does HTX have a WebSocket API?

Yes. HTX provides WebSocket streams for continuous Spot and futures market data and private account updates, plus WebSocket trading APIs for request and response order operations. In [`@siebly/htx-api`](https://www.npmjs.com/package/@siebly/htx-api), those two surfaces map to `WebsocketClient` and `WebsocketAPIClient`.

## Which client to use

- **`WebsocketClient`:** Subscribes to HTX Spot and futures channels via `subscribe(topic, wsKey)`, where the second argument selects the connection such as `spotPublic`, `spotPrivateV2` or `linearSwapPublic`. Gzip decompression, pings, reconnects and resubscriptions are handled by the client. See [WebSocket streams](/guides/websockets).
- **`WebsocketAPIClient`:** Sends awaitable trading commands such as `submitSpotOrder()` over a persistent socket and returns promises. See [WebSocket API](/guides/websocket-api).

## Stream a public HTX Spot ticker

Public market streams require no API key. Attach event listeners before calling `subscribe()`:

<<< @/../examples/stream.ts

For private account streams or authenticated WebSocket API calls, keep your HTX API key and secret strictly server-side, apply strict IP whitelists, and grant only the minimum permissions needed for your application.

## Where to go next

- [HTX WebSocket streams guide](/guides/websockets)
- [HTX WebSocket API guide](/guides/websocket-api)
- [Private account streams](/guides/private-streams)
- [HTX SDK overview on Siebly.com](https://siebly.com/sdk/htx/)
- [HTX JavaScript tutorial on Siebly.io](https://siebly.io/sdk/htx/javascript/tutorial)
- [Source code on GitHub](https://github.com/sieblyio/htx-api)
- [More HTX SDK questions](/faq/)
