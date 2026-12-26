---
title: "Does OKX have a WebSocket API?"
titleTemplate: ":title | OKX SDK FAQ | Siebly Docs"
description: "Yes. OKX provides public and private WebSocket streams plus a WebSocket trading API for order commands. Use WebsocketClient and WebsocketAPIClient in okx-api."
sidebar: false
prev: false
next: false
faq:
  - q: "Does OKX have a WebSocket API?"
    a: "Yes. OKX provides WebSocket channels for live public market data and private account updates, plus a WebSocket trading API for placing and cancelling orders over a persistent connection. The okx-api package covers both with WebsocketClient and WebsocketAPIClient."
  - q: "How do I subscribe to OKX WebSocket channels in Node.js?"
    a: "Create a WebsocketClient from okx-api, attach update, response, exception and reconnect listeners, and call ws.subscribe({ channel: 'tickers', instId: 'BTC-USDT' })."
---

# Does OKX have a WebSocket API?

Yes. OKX provides WebSocket channels for continuous market and account streams, plus a WebSocket trading API for low-latency order placement, amendment and cancellation. In [`okx-api`](https://www.npmjs.com/package/okx-api), `WebsocketClient` handles subscriptions and `WebsocketAPIClient` handles promise-based trading commands.

## Which client to use

- **`WebsocketClient`:** Subscribes to public channels (tickers, books, trades, candles) and private channels (orders, positions, balance and position updates) with automatic reconnect handling. See [WebSocket streams](/guides/websockets).
- **`WebsocketAPIClient`:** Sends authenticated order requests over WebSockets and resolves each call as a promise. See [WebSocket API](/guides/websocket-api).

## Stream a public OKX ticker

Public market channels work without API credentials. Register listeners before calling `subscribe()`:

<<< @/../examples/stream.ts

When enabling private streams or `WebsocketAPIClient`, pass your OKX API key, secret and passphrase from server-side environment variables, apply strict IP whitelists, and grant only the minimum permissions needed. Set `market` (`'GLOBAL'`, `'EEA'` or `'US'`) when connecting to a regional OKX service.

## Where to go next

- [OKX WebSocket streams guide](/guides/websockets)
- [OKX WebSocket API guide](/guides/websocket-api)
- [Private account streams](/guides/private-streams)
- [OKX SDK overview on Siebly.com](https://siebly.com/sdk/okx/)
- [OKX JavaScript SDK on Siebly.io](https://siebly.io/sdk/okx/javascript)
- [Source code on GitHub](https://github.com/sieblyio/okx-api)
- [More OKX SDK questions](/faq/)
