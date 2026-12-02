---
title: "Does Binance have a WebSocket API?"
titleTemplate: ":title | Binance SDK FAQ | Siebly Docs"
description: "Yes. Binance offers WebSocket Streams for live data and a WebSocket API for request and response calls. See how to use both from JavaScript and TypeScript with the binance SDK."
sidebar: false
prev: false
next: false
faq:
  - q: "Does Binance have a WebSocket API?"
    a: "Yes. Binance has two WebSocket interfaces. WebSocket Streams push live market and account data, and the WebSocket API sends request and response calls, such as placing and querying orders, over a persistent connection. The binance SDK covers both, with WebsocketClient for streams and WebsocketAPIClient for the WebSocket API."
---

# Does Binance have a WebSocket API?

Yes. Binance has two WebSocket interfaces. **WebSocket Streams** push live market and account data to you. The **WebSocket API** sends request and response calls, such as placing and querying orders, over one persistent connection. The [`binance`](https://www.npmjs.com/package/binance) SDK covers both, with `WebsocketClient` for streams and `WebsocketAPIClient` for the WebSocket API.

## Which one to use

| | WebSocket Streams | WebSocket API |
| --- | --- | --- |
| Direction | Binance pushes updates to you | You send a request and receive one response |
| Typical use | Live prices, order books, trades, account updates | Prices, order placement and account queries without a new HTTP request each time |
| SDK client | `WebsocketClient` | `WebsocketAPIClient` |
| Guide | [WebSocket streams](/guides/websockets) | [WebSocket API requests](/guides/websocket-api) |

Use streams for anything continuous. Use the WebSocket API when you want REST-style calls on a connection that is already open.

## Subscribe to live prices

Streams need no API key for public data. This example prints BTCUSDT Spot ticker updates for 30 seconds and then closes the connection:

<<< @/../examples/stream.ts

## Make a WebSocket API request

`WebsocketAPIClient` has one method for each supported WebSocket API operation. It opens and looks after the connection, so a call reads like a REST call. This public price request needs no key:

<<< @/../examples/websocket-api-price.ts

For account calls, pass `api_key` and `api_secret` to the client. Binance supports HMAC, RSA and Ed25519 keys on the WebSocket API. An Ed25519 key lets the connection log on once and skip signing each request. See [API key setup](/guides/api-key#ed25519-keys).

## Connection details

- Binance serves the Spot WebSocket API at `wss://ws-api.binance.com:443/ws-api/v3` and the Spot Testnet at `wss://ws-api.testnet.binance.vision/ws-api/v3`. The SDK picks the address for you.
- Binance closes each connection after 24 hours. The SDK reconnects and restores your subscriptions. See [recover after a disconnect](/guides/websockets#recover-after-a-disconnect).
- A WebSocket API response confirms one request. Follow orders and fills with the [private account stream](/guides/private-streams).

## Related guides

- [Binance WebSocket streams in the SDK](/guides/websockets)
- [Binance WebSocket API in the SDK](/guides/websocket-api)
- [Private account updates](/guides/private-streams)
- [WebsocketClient reference](/api/classes/WebsocketClient) and [WebsocketAPIClient reference](/api/classes/WebsocketAPIClient)
- Binance's own reference: [WebSocket API](https://developers.binance.com/docs/binance-spot-api-docs/websocket-api) and [WebSocket Streams](https://developers.binance.com/docs/binance-spot-api-docs/web-socket-streams)
- [More Binance SDK questions](/faq/)
