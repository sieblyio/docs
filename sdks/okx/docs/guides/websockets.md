---
title: "OKX WebSocket API in Node.js and TypeScript: live order books, prices and candles"
titleTemplate: ":title | Siebly Docs"
description: "Use the OKX WebSocket API with the okx-api TypeScript and JavaScript SDK to stream Spot and perpetual prices, synchronised order books, trades, candles and funding rates."
faq:
  - q: "Does OKX provide a free WebSocket API?"
    a: "OKX public WebSocket channels, including tickers, order books, trades and candles, are available without an API key. Private account channels require authentication. Use a strict IP whitelist and the minimum API key permissions needed."
  - q: "How do I connect to the OKX WebSocket API in Node.js?"
    a: "Install okx-api, create a WebsocketClient and call Promise.all(ws.subscribe(...)) with the channels you need. Listen to the update event for market data."
  - q: "How do I stream OKX candles over WebSocket?"
    a: "Subscribe to a candle channel such as candle1m for an instrument. The SDK automatically uses the business connection for candle channels."
  - q: "What happens when the OKX WebSocket disconnects?"
    a: "The SDK reconnects and restores subscriptions. Wait for a fresh order book snapshot and reload any candles or account data that may have been missed."
  - q: "Can I use the OKX WebSocket API with demo trading?"
    a: "Yes. Create WebsocketClient with demoTrading set to true. Private subscriptions require credentials created for demo trading."
---

# OKX WebSocket API in Node.js and TypeScript {#websocket-subscriptions}

The [Siebly](https://siebly.com) OKX SDK connects to OKX WebSocket streams for public and private data. `WebsocketClient` opens connections as needed, maintains heartbeats and resubscribes after reconnects.

## Subscribe to ticker updates

Install `okx-api` and save this example as `stream.ts`. It subscribes to public BTC-USDT Spot ticker updates without credentials.

<<< @/../examples/stream.ts

Run it on Node.js 24, or compile it with your TypeScript project:

```sh
node stream.ts
```

The example logs subscription responses and incoming market updates. Leave it running to receive new prices, then press Ctrl+C to close the connection.

## Subscription acknowledgements and data

`subscribe()` returns an array of promises because channels can use different connections. Use `Promise.all(ws.subscribe(...))`, rather than awaiting the array itself. Observe `response` for subscription acknowledgements and `exception` for failures. An open socket does not prove a subscription succeeded.

The `update` event carries channel messages. Read `arg.channel` and instrument identifiers before dispatching the data to your handlers. A quiet private stream can be healthy when nothing changes.

Subscribe to multiple channels with an array. Use `unsubscribe()` with the same channel arguments when a view or strategy no longer needs them. Its returned promise array can also be awaited with `Promise.all`.

## OKX WebSocket channels

The [`okx-api`](https://www.npmjs.com/package/okx-api) SDK from [Siebly](https://siebly.io) routes each subscription to the public, private or business WebSocket connection. You can pass channels for different connections to the same `WebsocketClient`.

| Channel | Instrument example | Data |
| --- | --- | --- |
| `tickers` | `BTC-USDT` | Last price, best bid and ask, and 24 hour statistics |
| `books` | `BTC-USDT` | Incremental order book: an initial snapshot followed by updates |
| `trades` | `BTC-USDT-SWAP` | Recent public trades |
| `candle1m` | `BTC-USDT` | One-minute candles over the business connection |
| `funding-rate` | `BTC-USDT-SWAP` | Current perpetual funding rate and funding time |
| `mark-price` | `BTC-USDT-SWAP` | Mark price |
| `open-interest` | `BTC-USDT-SWAP` | Open interest in contracts, currency and USD |
| `orders`, `account`, `positions` | See [private account updates](/guides/private-streams) | Authenticated account data |

## Build an OKX WebSocket market data service {#okx-websocket-service}

Install the SDK in a Node.js 24 project using ES modules:

```sh
npm install okx-api
npm pkg set type=module
```

Save the following as `okx-websocket-service.ts`. It maintains local order books and candles for Spot and perpetual instruments, records trades and confirmed candles, and serves a browser dashboard, JSON and Server-Sent Events. No API key is required.

<<< @/../examples/okx-websocket-service.ts

```sh
node okx-websocket-service.ts BTC-USDT BTC-USDT-SWAP

# Record trades, confirmed candles and reconnections
OKX_RECORDING=okx-events.jsonl node okx-websocket-service.ts ETH-USDT ETH-USDT-SWAP

# Use OKX demo trading
OKX_DEMO=1 node okx-websocket-service.ts BTC-USDT BTC-USDT-SWAP
```

Open `http://127.0.0.1:8788/` for the dashboard. While the program is running, type `add ETH-USDT` or `remove BTC-USDT` in its terminal to change subscriptions. Type `quit` or press Ctrl+C to stop. Set `PORT` to change the port.

| Endpoint | Response |
| --- | --- |
| `/` | Browser dashboard that updates every second |
| `/markets` | JSON for all subscribed instruments |
| `/markets/BTC-USDT` | JSON for one instrument, including depth, candles and recent trades |
| `/events` | Server-Sent Events named `markets`, sent immediately to a new client and then every second |

The server listens on the local machine only. If you expose it elsewhere, add your own access controls.

### Maintain a local OKX order book

The first `books` message has `action` set to `snapshot`. Later messages have `action` set to `update`. Each update replaces the given price levels, and a size of zero removes that level. Each update's `prevSeqId` must match the previous message's `seqId`. If they differ, the service clears the book and resubscribes to receive a fresh snapshot. OKX has retired the order book checksum and sends zero, so use sequence IDs to detect gaps.

### Units and candles

Spot trade sizes are amounts of the base currency. Perpetual sizes are usually numbers of contracts; read instrument metadata to convert them. A candle is complete when its final field, `confirm`, is `1`. The service loads recent candles through REST after connecting and reconnecting, merges them with streamed candles, and keeps the latest 60 for each instrument.

## Connect from a browser

Browsers can consume the local service without receiving exchange credentials:

```js
const events = new EventSource('http://127.0.0.1:8788/events');

events.addEventListener('markets', (event) => {
  const markets = JSON.parse(event.data);
  for (const market of markets) {
    console.log(market.instId, market.ticker?.last, market.orderBook.ready);
  }
});
```

The built-in dashboard is served by the same service. To consume the stream from a different web origin, add the appropriate CORS headers to the server.

## OKX demo trading and regional connections

Set `demoTrading: true` on both `RestClient` and `WebsocketClient` to use demo data. If your OKX account uses a regional service, set the same `market` option on both clients, as described in [configuration](/guides/configuration). Let the SDK choose the connection settings. Older hand-written clients that still connect through port 8443 need to move to port 443; see [port 8443 troubleshooting](/guides/troubleshooting#port-8443).

## Private OKX WebSocket streams

For orders, balances and positions, create a key with only the minimum permissions needed, starting with read-only access, and restrict it with a strict IP whitelist on your server. Keep credentials out of browser code. Follow [OKX private account updates](/guides/private-streams) to authenticate and reconcile account state. To place orders over a WebSocket, see the [OKX WebSocket API guide](/guides/websocket-api).

## Connection recovery

The SDK restores subscriptions automatically; you do not need to subscribe again. Treat data as stale on `reconnect` and unexpected closure. The `reconnected` event signals an open socket, not fresh data. Wait for fresh updates before using cached market data. For incremental books, rebuild according to the channel documentation; for accounts, [reconcile missed state](/guides/private-streams#recover-after-a-gap).

Call `closeAll()` when shutting down to stop connections. This does not cancel orders.

[Private account updates](/guides/private-streams) · [WebsocketClient reference](/api/classes/WebsocketClient)

## Frequently asked questions

### Does OKX provide a free WebSocket API?

OKX public WebSocket channels, including tickers, order books, trades and candles, are available without an API key. Private account channels require authentication. Use a strict IP whitelist and the minimum API key permissions needed.

### How do I connect to the OKX WebSocket API in Node.js?

Install okx-api, create a WebsocketClient and call Promise.all(ws.subscribe(...)) with the channels you need. Listen to the update event for market data.

### How do I stream OKX candles over WebSocket?

Subscribe to a candle channel such as candle1m for an instrument. The SDK automatically uses the business connection for candle channels.

### What happens when the OKX WebSocket disconnects?

The SDK reconnects and restores subscriptions. Wait for a fresh order book snapshot and reload any candles or account data that may have been missed.

### Can I use the OKX WebSocket API with demo trading?

Yes. Create WebsocketClient with demoTrading set to true. Private subscriptions require credentials created for demo trading.

## WebSocket guides for multiple data streams

- [Stream live crypto prices over WebSocket](https://docs.siebly.com/hyperliquid/guides/crypto-websocket-api.html)
- [Read and record crypto trades](https://docs.siebly.com/hyperliquid/guides/crypto-trades-api.html)
- [Build live crypto candlestick charts](https://docs.siebly.com/hyperliquid/guides/crypto-ohlcv-api.html)
