---
title: "Does Gate.io have a WebSocket API?"
titleTemplate: ":title | Gate.io SDK FAQ | Siebly Docs"
description: "Yes. Gate.io provides WebSocket streams for live Spot and futures data plus a WebSocket API for order requests. Use WebsocketClient and WebsocketAPIClient in gateio-api."
sidebar: false
prev: false
next: false
faq:
  - q: "Does Gate.io have a WebSocket API?"
    a: "Yes. Gate.io (Gate.com) offers WebSocket streams for live public market data and private account updates, plus a WebSocket API for request and response order operations. The gateio-api package covers both with WebsocketClient and WebsocketAPIClient."
  - q: "How do I subscribe to Gate.io WebSocket channels in Node.js?"
    a: "Create a WebsocketClient from gateio-api, attach update, response and exception listeners, and call subscribe({ topic, payload }, wsKey) with a connection key such as spotV4 or perpFuturesUSDTV4. Reconnects and resubscriptions are handled by the client."
---

# Does Gate.io have a WebSocket API?

Yes. Gate.io (Gate.com) provides WebSocket streams for continuous Spot, margin and futures updates, plus a WebSocket API for request and response order operations. In [`gateio-api`](https://www.npmjs.com/package/gateio-api), those two surfaces map to `WebsocketClient` and `WebsocketAPIClient`.

## Which client to use

- **`WebsocketClient`:** Subscribes to public and private channels via `subscribe()`, taking a connection key such as `spotV4` or `perpFuturesUSDTV4` as its second argument. Reconnects and resubscribes run automatically. See [WebSocket streams](/guides/websockets).
- **`WebsocketAPIClient`:** Sends awaitable request and response commands such as `getSpotOrderStatus()` over a persistent socket and returns promises. See [WebSocket API](/guides/websocket-api).

## Stream a public Gate.io Spot ticker

Public market streams require no API key. Attach event listeners before calling `subscribe()`:

<<< @/../examples/stream.ts

For private account streams or authenticated WebSocket API calls, keep your Gate.io API key and secret strictly server-side, apply strict IP whitelists, and grant only the minimum permissions needed for your application.

## Where to go next

- [Gate.io WebSocket streams guide](/guides/websockets)
- [Gate.io WebSocket API guide](/guides/websocket-api)
- [Private account streams](/guides/private-streams)
- [Gate.io SDK overview on Siebly.com](https://siebly.com/sdk/gateio/)
- [Gate.io JavaScript tutorial on Siebly.io](https://siebly.io/sdk/gate/javascript/tutorial)
- [Source code on GitHub](https://github.com/sieblyio/gateio-api)
- [More Gate.io SDK questions](/faq/)
