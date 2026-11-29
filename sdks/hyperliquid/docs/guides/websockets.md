---
title: Hyperliquid WebSocket subscriptions in Node.js
description: Stream Hyperliquid prices and l2Book order books with WebsocketClient, handle events and close connections cleanly. Compare streaming subscriptions with awaitable WebSocket API requests.
---

# Public streams (WebSocket) {#websocket-subscriptions}

The SDK provides two WebSocket clients. Use `WebsocketClient` to subscribe to updates, or `WebsocketAPIClient` to await individual request responses.

## Subscribe to mid prices

Register listeners before subscribing. Save this example as `stream.mjs` and run `node stream.mjs`. It runs for 30 seconds, then closes the connection. Ctrl+C or `SIGTERM` runs the same cleanup.

<<< @/../examples/stream.ts

The `message` event carries subscription data. For the `allMids` channel, `event.data.mids` maps coin names to price strings. Inspect `channel` to narrow the event's `data` type.

Example payload fields; the full event also includes connection context:

```json
{
  "channel": "allMids",
  "data": { "mids": { "BTC": "65000.5", "ETH": "2500.2" } }
}
```

`subscribe()` resolves after sending locally. Subscription acknowledgements and WebSocket POST responses arrive through `response`; protocol and connection failures arrive through `exception`.

[Subscription types](/api/type-aliases/WebsocketSubscription) · [Event map](/api/interfaces/WebsocketClientEventMap)

## Stream the order book (l2Book) {#order-book}

Subscribe to `l2Book` to stream an order book for one coin. Save this example as `stream-l2book.mjs` and run `node stream-l2book.mjs`. It prints the best bid, best ask and spread from each update for 30 seconds, then closes the connection.

<<< @/../examples/stream-l2book.ts

The default `l2Book` subscription sends full snapshots of up to 20 levels per side. The separate faster `l2` feed can send diffs. Replace your local book with `event.data.levels` on every `l2Book` message. `levels[0]` holds bids from best to worst and `levels[1]` holds asks from best to worst. Each level has `px` (price) and `sz` (size) as strings, and `n` (number of orders) as a number. After a reconnect the client resubscribes and the next message is a fresh snapshot, so no extra recovery step is needed.

Set `nSigFigs` (2 to 5) to aggregate price levels, for example `{ type: 'l2Book', coin: 'BTC', nSigFigs: 4 }`. `mantissa` (1, 2 or 5) is accepted only when `nSigFigs` is 5. For only the top of the book, subscribe to `bbo` instead. For a one-off read without a stream, use [`getOrderBook()`](/guides/market-data#l2-order-book).

## Make a request over WebSocket

`WebsocketAPIClient` inherits the REST client's methods and sends requests through Hyperliquid's WebSocket POST protocol. Close the client when the work is finished.

<!--@include: @/.vitepress/shared/clients/awaitable-websocket.md-->

<<< @/../examples/ws-request.ts

[WebsocketAPIClient reference](/api/classes/WebsocketAPIClient)

## Reconnection

The client reconnects after unexpected disconnects by default and restores cached subscriptions. It exposes `reconnecting`, `reconnected` and `exception` events. Set `autoReconnect: false` to disable automatic reconnection.

After an account-stream gap, [reload affected state](/guides/production#recover-after-a-disconnect) before applying incremental updates. If updates do not arrive, see [Troubleshooting](/guides/troubleshooting#websocket-subscriptions).

## Unsubscribe and close

Call [`unsubscribe()`](/api/classes/WebsocketClient#unsubscribe) with the original subscription object to remove a topic, including its cached subscription while disconnected. Removing an event listener leaves the subscription active.

Call `closeAll()` to close connections and cancel queued reconnects. Clear timers and process listeners as shown in the example.

## Limits and heartbeats {#limits}

Hyperliquid allows 10 open WebSocket connections, 30 new connections per minute and 1000 subscriptions per IP address. `WebsocketClient` keeps public topics on one shared connection and opens an extra connection per account only for `orderUpdates`, `userEvents` and `notification`. See [WebSocket limits](/guides/rate-limits#websocket-limits) for the full table.

The server closes a connection that receives nothing for 60 seconds. The client sends a ping every 10 seconds by default, so quiet streams stay open. See [Heartbeats](/guides/rate-limits#heartbeats) before changing `pingInterval` or `pongTimeout`.

## Asset names

Stream subscriptions use native coin names. Resolve a readable alias with `nameToCoin()` before subscribing when needed.

See [Use a proxy](/guides/proxies) for Node.js proxy configuration, and the [Siebly Hyperliquid tutorial](https://siebly.io/sdk/hyperliquid/javascript/tutorial) for more account-stream and recovery examples.

## More WebSocket examples {#more-examples}

Runnable Node.js examples on Siebly.io:

- [Public streams](https://siebly.io/examples/Hyperliquid/Websocket/ws-public)
- [Account streams](https://siebly.io/examples/Hyperliquid/Websocket/ws-private)
- [WebSocket API client](https://siebly.io/examples/Hyperliquid/Websocket/WS-API/ws-api-client)
