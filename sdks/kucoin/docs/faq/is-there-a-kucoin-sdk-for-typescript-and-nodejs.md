---
title: "Is there a KuCoin SDK for TypeScript and Node.js?"
titleTemplate: ":title | KuCoin SDK FAQ | Siebly Docs"
description: "Yes. kucoin-api is an open-source, MIT-licensed KuCoin SDK for TypeScript and Node.js covering Spot, margin, futures, Unified Trading Account, REST, WebSockets and the WebSocket API."
sidebar: false
prev: false
next: false
faq:
  - q: "Is there a KuCoin SDK for TypeScript and Node.js?"
    a: "Yes. kucoin-api on npm is an open-source, MIT-licensed KuCoin SDK for TypeScript and Node.js. It includes full TypeScript definitions and covers KuCoin Spot, margin, futures and Unified Trading Account APIs over REST, WebSocket streams and the WebSocket API. Install it with npm install kucoin-api."
---

# Is there a KuCoin SDK for TypeScript and Node.js?

Yes. [`kucoin-api`](https://www.npmjs.com/package/kucoin-api) on npm is an open-source, MIT-licensed KuCoin SDK for TypeScript and Node.js. Its TypeScript definitions ship with the package, and it covers KuCoin Spot, margin, futures and Unified Trading Account APIs over REST, WebSocket streams and the WebSocket API. Install it with `npm install kucoin-api`.

## KuCoin products and clients

- **Classic Spot and margin:** `SpotClient` reads market data, account balances and manages Spot orders. See [Clients](/clients).
- **Classic futures:** `FuturesClient` covers futures market data, positions and orders, with contract identifiers and quantity units that differ from Spot. See [Clients](/clients).
- **Unified Trading Account:** `UnifiedAPIClient` covers UTA market data, balances, positions and trading. See [Clients](/clients).
- **WebSockets:** `WebsocketClient` manages public and private subscriptions across connection keys such as `spotPublicV1` and `futuresPrivateV1`, and `WebsocketAPIClient` offers promise-based commands such as `submitNewSpotOrder()` and `cancelSpotOrder()`. See [WebSocket streams](/guides/websockets) and [WebSocket API requests](/guides/websocket-api).
- **Authentication:** the SDK signs private requests with your API key, secret and passphrase. Apply strict IP whitelists and grant only the minimum permissions needed for your required capabilities. See [Authentication](/guides/authentication).
- **Regions and testing:** `apiRegion` selects `global`, `EU` or `AU` routing, and `SpotClient.submitHFOrderTest()` checks Spot orders without submitting them. See [Configuration](/guides/configuration) and [Testing environments](/guides/testing-environments).
- **Runtimes:** Node.js, Bun, Deno, Cloudflare Workers and browser setups. See [Compatibility](/compatibility).

## Read a KuCoin Spot price

This TypeScript example reads the BTC-USDT Spot ticker from KuCoin without credentials:

<<< @/../examples/first-call.ts

The [Node.js quickstart](/getting-started) covers installation and the expected output.

## Where to go next

- [KuCoin API SDK documentation](/)
- [Read market data](/guides/market-data)
- [Stream tickers](/guides/websockets)
- [KuCoin JavaScript tutorial on Siebly.io](https://siebly.io/sdk/kucoin/javascript/tutorial)
- [KuCoin SDK overview on Siebly.com](https://siebly.com/sdk/kucoin/)
- [KuCoin SDK documentation on docs.siebly.com](https://docs.siebly.com/kucoin/)
- [Source code on GitHub](https://github.com/sieblyio/kucoin-api)
- [More KuCoin SDK questions](/faq/)
