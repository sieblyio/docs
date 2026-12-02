---
title: "Binance WebSocket streams in the SDK"
description: "Subscribe to Binance WebSocket streams in the SDK for live Spot and USD-M futures tickers, klines, depth and trades. Reconnects and futures stream routes are handled by the SDK. JavaScript examples."
---

# Binance WebSocket streams in the SDK {#websocket-subscriptions}

Subscribe to BTCUSDT Spot ticker updates. This public stream requires no API key. For request-response calls over a socket, such as placing an order, use the [WebSocket API](/guides/websocket-api) instead.

## Subscribe to a ticker

Save this as `stream.ts` in a TypeScript project. It prints updates for 30 seconds and closes on completion, Ctrl+C or `SIGTERM`.

<<< @/../examples/stream.ts

## USD-M futures streams

Pass the `usdm` key to subscribe to Binance Futures WebSocket streams. Binance serves USD-M market streams such as klines, mark price and liquidations on the `/market` route of `wss://fstream.binance.com`, and depth on the `/public` route. The SDK picks the route for each topic and opens the connections it needs:

```ts
import { WebsocketClient } from 'binance';

const ws = new WebsocketClient({});

ws.on('message', (message) => console.log(message));
ws.on('exception', (error) => console.error('WebSocket exception', error));

ws.subscribe(['btcusdt@markPrice', 'btcusdt@kline_1m', 'btcusdt@depth5'], 'usdm');
```

Use `coinm` for COIN-M futures. If a raw socket on `wss://fstream.binance.com/ws` connects but kline or markPrice updates never arrive, see [troubleshooting](/guides/troubleshooting).

## Optional: readable fields with the SDK beautifier

For descriptive field names and parsed numeric values, enable the SDK beautifier. In the example above, replace the client constructor and raw `message` listener with:

```ts
const ws = new WebsocketClient({ beautify: true });

ws.on('formattedMessage', (message) => {
  console.log(message);
});
```

Keep the subscription and cleanup code unchanged. A ticker's `s` and `c` fields become `symbol` and `currentClose`. Raw events remain available on `message` if you need the original decimal strings. The [private-stream example](/guides/private-streams#optional-readable-fields-with-the-sdk-beautifier) shows typed handling of formatted order updates.

## Subscription results and messages

Await the subscription promise and catch failures. Its resolution is not proof of server acceptance: the SDK may still be opening the connection or sending cached topics. Market data arrives on `message`; `response` carries subscription replies, and `exception` reports failures.

## Recover after a disconnect

The client reconnects and restores subscriptions. Use `reconnecting`, `reconnected` and `exception` to track connection changes. See [stream recovery](/guides/production#recover-streaming-state) for rebuilding application state after a gap.

## Shut down

Call `closeAll()` to close this client's connections. Clear application timers and stop new work during shutdown.

[Production usage](/guides/production) · [WebsocketClient reference](/api/classes/WebsocketClient)

Common questions: [Does Binance have a WebSocket API?](/faq/does-binance-have-a-websocket-api) and [How do I get Binance futures liquidations in Node.js?](/faq/how-do-i-get-binance-futures-liquidations-in-nodejs)
