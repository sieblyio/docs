---
title: "Does Coinbase have a WebSocket API?"
titleTemplate: ":title | Coinbase SDK FAQ | Siebly Docs"
description: "Yes. Coinbase provides public and authenticated WebSocket feeds across Advanced Trade, Exchange and Prime. Stream live tickers and order updates in Node.js with coinbase-api."
sidebar: false
prev: false
next: false
faq:
  - q: "Does Coinbase have a WebSocket API?"
    a: "Yes. Coinbase provides WebSocket feeds for live public market data and authenticated private order and account updates across Advanced Trade, Coinbase Exchange and Coinbase Prime. Use WebsocketClient from coinbase-api to subscribe with automatic reconnect handling."
  - q: "How do I stream Coinbase Advanced Trade tickers in Node.js?"
    a: "Construct WebsocketClient from coinbase-api, register update, response and exception listeners, and call ws.subscribe([{ topic: 'ticker', payload: { product_ids: ['BTC-USD'] } }, { topic: 'heartbeats' }], WS_KEY_MAP.advTradeMarketData)."
---

# Does Coinbase have a WebSocket API?

Yes. Coinbase offers WebSocket feeds for real-time public market data and authenticated private account updates across Coinbase Advanced Trade, Coinbase Exchange and Coinbase Prime. In [`coinbase-api`](https://www.npmjs.com/package/coinbase-api), `WebsocketClient` manages subscriptions, heartbeats, authentication and automatic reconnects.

## Stream Coinbase Advanced Trade market data

Public market data feeds on Advanced Trade require no API credentials. Pass the channel topics and the matching `WS_KEY_MAP` target to `subscribe()`:

<<< @/../examples/stream.ts

Include the `heartbeats` topic alongside market channels so Coinbase keeps idle connections alive during quiet periods.

## Private feeds and credential hygiene

Authenticated user feeds (order updates and fills) use Coinbase Developer Platform (CDP) ECDSA API credentials. Keep the PEM private key strictly server-side, apply strict IP whitelists where supported, and grant only the minimum permissions needed for your application.

## Where to go next

- [Coinbase WebSocket streams guide](/guides/websockets)
- [Private account streams](/guides/private-streams)
- [Coinbase products and clients](/products)
- [Coinbase SDK overview on Siebly.com](https://siebly.com/sdk/coinbase/)
- [Coinbase JavaScript SDK on Siebly.io](https://siebly.io/sdk/coinbase/javascript)
- [Source code on GitHub](https://github.com/sieblyio/coinbase-api)
- [More Coinbase SDK questions](/faq/)
