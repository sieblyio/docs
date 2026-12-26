---
title: "Does Kraken have a WebSocket API?"
titleTemplate: ":title | Kraken SDK FAQ | Siebly Docs"
description: "Yes. Kraken provides WebSocket v2 streams for Spot and Futures data plus a Spot WebSocket API for order requests. Use WebsocketClient and WebsocketAPIClient in @siebly/kraken-api."
sidebar: false
prev: false
next: false
faq:
  - q: "Does Kraken have a WebSocket API?"
    a: "Yes. Kraken offers WebSocket v2 streams for live Spot and Futures market and account data, plus a Spot WebSocket API for request and response order operations. The @siebly/kraken-api package covers both with WebsocketClient and WebsocketAPIClient."
  - q: "How do I subscribe to Kraken WebSocket channels in Node.js?"
    a: "Create a WebsocketClient from @siebly/kraken-api, attach message, response and exception listeners, and call subscribe() with a topic object and a connection key such as WS_KEY_MAP.spotPublicV2. Reconnects and resubscriptions are handled by the client."
---

# Does Kraken have a WebSocket API?

Yes. Kraken provides WebSocket v2 streams for continuous Spot and Futures market data and private account updates, plus a Spot WebSocket API for request and response order operations. In [`@siebly/kraken-api`](https://www.npmjs.com/package/@siebly/kraken-api), those two surfaces map to `WebsocketClient` and `WebsocketAPIClient`.

## Which client to use

- **`WebsocketClient`:** Subscribes to Kraken Spot and Futures public market data (tickers, order books, trades, candles) and private account channels via `subscribe()`, passing a connection key such as `WS_KEY_MAP.spotPublicV2`. Reconnects and resubscribes run automatically. See [WebSocket streams](/guides/websockets).
- **`WebsocketAPIClient`:** Sends awaitable Kraken Spot WebSocket API operations over a persistent socket and returns promises (Spot only, not Futures). See [WebSocket API](/guides/websocket-api).

## Stream a public Kraken Spot ticker

Public market streams require no API key. Attach event listeners before calling `subscribe()`:

<<< @/../examples/stream.ts

For private account streams or authenticated WebSocket API calls, keep your Kraken API key and secret strictly server-side, apply strict IP whitelists, and grant only the minimum permissions needed for your application.

## Where to go next

- [Kraken WebSocket streams guide](/guides/websockets)
- [Kraken WebSocket API guide](/guides/websocket-api)
- [Private account streams](/guides/private-streams)
- [Kraken SDK overview on Siebly.com](https://siebly.com/sdk/kraken/)
- [Kraken JavaScript tutorial on Siebly.io](https://siebly.io/sdk/kraken/javascript/tutorial)
- [Source code on GitHub](https://github.com/sieblyio/kraken-api)
- [More Kraken SDK questions](/faq/)
