---
title: "Does KuCoin have a WebSocket API?"
titleTemplate: ":title | KuCoin SDK FAQ | Siebly Docs"
description: "Yes. KuCoin provides WebSocket streams for live Spot, futures and UTA data plus a WebSocket API for order requests. Use WebsocketClient and WebsocketAPIClient in kucoin-api."
sidebar: false
prev: false
next: false
faq:
  - q: "Does KuCoin have a WebSocket API?"
    a: "Yes. KuCoin offers WebSocket streams for real-time public market data and private account updates, plus a WebSocket API for request and response order operations. The kucoin-api package covers both with WebsocketClient and WebsocketAPIClient."
  - q: "How do I subscribe to KuCoin WebSocket topics in Node.js?"
    a: "Create a WebsocketClient from kucoin-api, attach update, response and exception listeners, and call subscribe(topic, wsKey) such as ws.subscribe('/market/ticker:BTC-USDT', 'spotPublicV1'). The client fetches bullet tokens, manages heartbeats, and restores subscriptions on reconnect."
---

# Does KuCoin have a WebSocket API?

Yes. KuCoin provides WebSocket streams for continuous public market data and private account updates across Spot, futures and Unified Trading Accounts, plus a WebSocket API for request and response order commands. In [`kucoin-api`](https://www.npmjs.com/package/kucoin-api), those two surfaces map to `WebsocketClient` and `WebsocketAPIClient`.

## Which client to use

- **`WebsocketClient`:** Subscribes to public and private KuCoin topics via `subscribe(topic, wsKey)` where the second argument selects the connection (for example `spotPublicV1` or `futuresPublicV1`). Token negotiation, pings, reconnects and resubscriptions are handled by the client. See [WebSocket streams](/guides/websockets).
- **`WebsocketAPIClient`:** Sends awaitable order commands such as `cancelSpotOrder()` over a persistent socket and returns promises. See [WebSocket API](/guides/websocket-api).

## Stream a public KuCoin Spot ticker

Public market streams require no API key. Attach event listeners before calling `subscribe()`:

<<< @/../examples/stream.ts

For private account streams or authenticated WebSocket API calls, keep your KuCoin API key, secret and passphrase strictly server-side, apply strict IP whitelists, and grant only the minimum permissions needed for your application.

## Where to go next

- [KuCoin WebSocket streams guide](/guides/websockets)
- [KuCoin WebSocket API guide](/guides/websocket-api)
- [Private account streams](/guides/private-streams)
- [KuCoin SDK overview on Siebly.com](https://siebly.com/sdk/kucoin/)
- [KuCoin JavaScript tutorial on Siebly.io](https://siebly.io/sdk/kucoin/javascript/tutorial)
- [Source code on GitHub](https://github.com/sieblyio/kucoin-api)
- [More KuCoin SDK questions](/faq/)
