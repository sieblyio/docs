---
title: "Hyperliquid SDK REST and WebSocket clients (TypeScript & Node.js)"
description: "Use the Hyperliquid TypeScript and JavaScript SDK clients in Node.js: share WebSocket subscriptions, read market data with REST fallback, measure request times and replay recorded responses."
faq:
  - q: "Which Hyperliquid SDK client should I use?"
    a: "Use `RestClient` for occasional queries and orders, `WebsocketClient` for continuous subscriptions, and `WebsocketAPIClient` for repeated request and response calls over a persistent WebSocket connection."
  - q: "Can I use all three Hyperliquid clients in one Node.js application?"
    a: "Yes. Create one instance of each client you need and reuse them across the application. Set `testnet: true` on every client when connecting to Testnet."
  - q: "Does WebsocketAPIClient automatically fall back to REST?"
    a: "No. `HyperliquidSession` adds REST fallback for selected market data reads. Its fallback does not apply to orders or other signed actions."
---

# Hyperliquid API SDK clients {#clients}

The SDK exports three clients. Each supports Mainnet and Testnet; public queries do not require a signer.

| Client | Interface | Use |
| --- | --- | --- |
| `RestClient` | HTTP requests | Query data or submit signed actions with `await`. |
| `WebsocketClient` | WebSocket subscriptions | Receive updates through event listeners. |
| `WebsocketAPIClient` | WebSocket requests | Call the REST client's methods over a persistent connection. |

## RestClient

`RestClient` sends HTTP requests and returns promises.

<<< @/../examples/first-call.ts

Market data methods work without credentials. Account queries need an account address; signed actions need a private key or signer. See [Authentication](/guides/authentication).

[RestClient reference](/api/classes/RestClient) · [Market data examples](/guides/market-data)

## WebsocketClient

Use `WebsocketClient` for subscriptions. Register `message` and `exception` listeners before calling `subscribe()`. The client opens the required connection automatically.

`subscribe()` resolves after sending locally. Server acknowledgements arrive on `response`. See the [subscription example](/guides/websockets) for event handling and cleanup.

Call `unsubscribe()` to remove a topic while keeping the connection, or `closeAll()` to close all connections. Removing an event listener does not remove the subscription.

[WebsocketClient reference](/api/classes/WebsocketClient) · [Subscription types](/api/type-aliases/WebsocketSubscription)

## WebsocketAPIClient

`WebsocketAPIClient` extends `RestClient` and sends the same methods through Hyperliquid's WebSocket POST protocol.

<!--@include: @/.vitepress/shared/clients/awaitable-websocket.md-->

<<< @/../examples/ws-request.ts

The first request opens the connection. Close the client when finished. For streaming updates, use `WebsocketClient` subscriptions instead.

[WebsocketAPIClient reference](/api/classes/WebsocketAPIClient) · [Client configuration](/guides/configuration)

## Build a shared Hyperliquid SDK session {#shared-hyperliquid-session}

Use Node.js 24 or later and install the [Hyperliquid SDK from Siebly](https://siebly.io/sdk/hyperliquid/javascript):

```sh
mkdir hyperliquid-clients
cd hyperliquid-clients
npm install @siebly/hyperliquid-api
```

Save the [complete shared clients program](#complete-shared-clients-program) as `hyperliquid-shared-clients.mts`. It reads public perpetual markets and does not need a wallet or private key.

```sh
node hyperliquid-shared-clients.mts snapshot BTC,ETH
node hyperliquid-shared-clients.mts snapshot BTC --testnet
```

The snapshot prints the mid price, best bid and ask, spread and size at the best prices. It also prints Hyperliquid's exchange time and every REST request sent by the client. A first order book request can cause additional metadata requests, such as `allPerpMetas`, `spotMeta` and `perpDexs`, while the SDK resolves the market name.

The three clients in `HyperliquidSession` receive the same network setting. The REST client has a 10 second timeout. Both WebSocket clients allow 5 seconds to connect and 5 seconds for a request, instead of the default 1 second connection timeout. The session opens WebSocket connections when it sends its first request or subscription.

## Compare Hyperliquid REST and WebSocket request times {#benchmark-hyperliquid-clients}

```sh
node hyperliquid-shared-clients.mts benchmark 3
node hyperliquid-shared-clients.mts benchmark 5 --testnet
```

Each round calls `getAllMids()` through `RestClient`, then through `WebsocketAPIClient`. The output gives the first request time, median and maximum in milliseconds. The first WebSocket request includes opening the connection; later rounds reuse it. You can specify from 1 to 10 rounds. Results depend on the network between your server and Hyperliquid.

## Read several Hyperliquid order books with REST fallback {#hyperliquid-client-fallback}

```sh
node hyperliquid-shared-clients.mts books BTC,ETH,SOL
node hyperliquid-shared-clients.mts books BTC,ETH,NOTACOIN --testnet
```

`books()` loads mid prices once and reads up to three order books at a time through `WebsocketAPIClient`. You can request up to 20 markets. Results retain the input order and include a `source` column showing `websocket` or `rest`.

If a WebSocket read fails, the session sends that read through REST and uses REST for the next 10 seconds. An unknown market is reported in its own row, and the command exits with a non-zero status after printing the table. HTTP 429 errors, exchange rejection codes and `RangeError` exceptions are not retried through REST. See [Rate limits](/guides/rate-limits) before adding more concurrent requests.

Fallback in this program applies only to market data reads. If you submit an order and the connection fails, [check the order's outcome](/guides/production#check-an-order-after-a-timeout) before sending it again.

## Share one Hyperliquid price subscription between listeners {#shared-hyperliquid-subscriptions}

```sh
node hyperliquid-shared-clients.mts watch BTC,ETH 15
node hyperliquid-shared-clients.mts watch BTC 15 --testnet
```

The watch command registers a listener for each coin and a second listener for the first coin. All listeners share one `allMids` subscription. It prints the first three updates per coin from each source, runs for the specified number of seconds and closes when you press Ctrl+C.

Import the session into another module to use the same mechanism:

```ts
import { HyperliquidSession } from './hyperliquid-shared-clients.mts';

const session = new HyperliquidSession({ testnet: true });

try {
  const stopDisplay = await session.watchPrice('BTC', (update) => {
    console.log('Display:', update.price, update.source);
  });
  const stopLogger = await session.watchPrice('ETH', (update) => {
    console.log('ETH:', update.price);
  });

  await session.seedPrices();
  await new Promise((resolve) => setTimeout(resolve, 10_000));

  await stopDisplay();
  await stopLogger();
  console.log(session.status());
} finally {
  session.close();
}
```

Subscription changes run one at a time, so concurrent calls cannot create duplicate subscriptions. Removing the last listener unsubscribes from `allMids`. A new listener receives the latest cached price if that price is less than 5 seconds old. An error thrown by one listener is logged without preventing delivery to the others.

`seedPrices()` fetches an initial REST price for any listener without a recent price. The CLI also calls `refreshIfStale()` every 2 seconds. If no WebSocket price has arrived for 5 seconds, or the subscription connection is reconnecting, it polls REST and marks those updates with `source: 'rest'`. If your own module imports the class, call `refreshIfStale()` from your own timer to get the same behaviour.

Call `close()` when the session is no longer needed. It closes both WebSocket clients. Create a separate session for a different network.

## Record and replay Hyperliquid API responses {#record-replay-hyperliquid}

```sh
node hyperliquid-shared-clients.mts record hyperliquid.json BTC,ETH
node hyperliquid-shared-clients.mts replay hyperliquid.json
```

`record` saves successful public market data responses, including asset metadata, to a JSON file with permissions restricted to the file's owner. `replay` reads that file through a normal `RestClient` and makes no network requests. Pass the recorded coins to `readSnapshot()`, because each response is matched to the exact request body. A request that was not recorded throws an error.

You can use the replayed client to check functions that process market data:

```ts
import {
  loadRecording,
  readSnapshot,
  replayClient,
} from './hyperliquid-shared-clients.mts';

const recording = await loadRecording('hyperliquid.json');
const snapshot = await readSnapshot(
  replayClient(recording),
  recording.coins,
);
console.table(snapshot.markets);
```

The recorder rejects requests to the exchange endpoint. To repeat a recording with the same file name, run `record` again; the program replaces the previous file only after all reads succeed. For saved candle history, see the [Hyperliquid historical data API](/guides/hyperliquid-historical-data-api).

## Hyperliquid SDK client questions {#hyperliquid-clients-faq}

### Which Hyperliquid SDK client should I use?

Use `RestClient` for occasional queries and orders, `WebsocketClient` for continuous subscriptions, and `WebsocketAPIClient` for repeated request and response calls over a persistent WebSocket connection.

### Can I use all three Hyperliquid clients in one Node.js application?

Yes. Create one instance of each client you need and reuse them across the application. Set `testnet: true` on every client when connecting to Testnet.

### Does WebsocketAPIClient automatically fall back to REST?

No. `HyperliquidSession` adds REST fallback for selected market data reads. Its fallback does not apply to orders or other signed actions.

## Complete Hyperliquid shared clients program {#complete-shared-clients-program}

<<< @/../examples/hyperliquid-shared-clients.ts

- [Hyperliquid API in Node.js](/guides/hyperliquid-api-nodejs)
- [Hyperliquid JavaScript SDK tutorial](https://siebly.io/sdk/hyperliquid/javascript/tutorial)
- [Siebly SDKs for other crypto exchanges](https://siebly.com/)

For a mapping from Hyperliquid REST request types to SDK methods, see the [Hyperliquid REST API guide](/guides/hyperliquid-rest-api).

The [Hyperliquid TypeScript and JavaScript SDK](https://docs.siebly.com/hyperliquid/#hyperliquid-monitor) shows these REST and WebSocket clients working together in one read-only module.
