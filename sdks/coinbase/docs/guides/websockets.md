---
title: "Coinbase WebSocket API in TypeScript & JavaScript"
description: "Stream Coinbase Advanced Trade order books, prices, trades and candles with the coinbase-api TypeScript and JavaScript SDK. Record, replay and serve live WebSocket data."
---

# WebSocket subscriptions

`WebsocketClient` manages connections, signing and resubscriptions. Choose the correct `WS_KEY_MAP` feed; channel names and payloads differ across Coinbase products.

## Stream Advanced Trade prices

Save this as `stream.ts` and run `node stream.ts` with Node.js 24:

<<< @/../examples/stream.ts

The example runs until you press Ctrl+C. `heartbeats` helps keep subscriptions active during quiet periods. The SDK's connection-health handling is separate from your application's price freshness checks.

The topic object uses **`payload`**, not `params`. For Advanced Trade, `payload.product_ids` supplies product IDs to the channel. Subscribe to `level2` instead of `ticker` when maintaining an order book; its data arrives on the `l2_data` channel. Implement the exchange's snapshot, update and sequence semantics rather than treating each update as a complete book.

## Build a live Coinbase WebSocket service {#coinbase-websocket-service}

Build a Node.js service with the [Coinbase TypeScript SDK](https://www.npmjs.com/package/coinbase-api) that maintains live order books for several Coinbase Advanced Trade products and collects prices, trades and five-minute candles. Public market streams do not need an API key.

```sh
npm install coinbase-api
```

Save the [complete service](#complete-coinbase-websocket-service) as `coinbase-websocket-service.mts` and run it with Node.js 24 or later:

```sh
node coinbase-websocket-service.mts stream --products BTC-USD,ETH-USD --seconds 30
```

The service subscribes to five channels on one connection:

| Subscription | Received channel | Data |
| --- | --- | --- |
| `level2` | `l2_data` | Full order book snapshot followed by changes to individual price levels |
| `ticker` | `ticker` | Latest price and 24-hour price change and volume |
| `market_trades` | `market_trades` | Recent public trades, with duplicate trade IDs removed |
| `candles` | `candles` | Five-minute candles, updated as new data arrives |
| `heartbeats` | `heartbeats` | Periodic messages that show the connection is active |

### Maintain a synchronised Coinbase order book {#coinbase-live-order-book}

A `snapshot` replaces the stored book for a product. Each later `update` sets the quantity at a price level, and a quantity of zero removes that level. The service calculates the spread, spread in basis points, mid price and imbalance across the displayed levels.

Coinbase numbers all messages on a connection with `sequence_num`, including subscription responses and heartbeats, so the service checks both `update` and `response` events. On a reconnect or sequence gap, it clears the stored books and waits for fresh snapshots. After a detected gap, it creates a new connection to request those snapshots.

### Estimate execution from the current book {#coinbase-execution-estimate}

```sh
node coinbase-websocket-service.mts stream --products BTC-USD --seconds 10 --size 0.1 --side buy --csv data/coinbase-book.csv
```

At the end of the stream, the service estimates how a buy or sell of the given base quantity would execute against the current book. It reports the filled quantity and average price. This is a read-only calculation and does not place an order. The price can change between receiving book data and sending an order.

### Record and replay Coinbase streams {#coinbase-record-replay}

```sh
node coinbase-websocket-service.mts stream --seconds 30 --record data/coinbase.jsonl
node coinbase-websocket-service.mts stream --replay data/coinbase.jsonl
```

The recording stores incoming messages and reconnection markers as JSON Lines. Replay rebuilds the same market state without connecting to Coinbase, which is useful for testing your application. For replay, pass the same `--products` used when recording. Output files are created only if they do not already exist.

### Serve a live Coinbase order book dashboard {#coinbase-websocket-dashboard}

```sh
node coinbase-websocket-service.mts serve --products BTC-USD,ETH-USD,SOL-USD --port 3000
```

Open `http://127.0.0.1:3000` in your browser. The dashboard receives updates once per second through server-sent events.

| Endpoint | Response |
| --- | --- |
| `/api/snapshot` | JSON order books, tickers, recent trades and candles |
| `/api/book.csv` | Current displayed order book levels as CSV |
| `/api/estimate?product=BTC-USD&side=sell&size=0.1` | Estimated execution against the current book |
| `/events` | Server-sent event stream |
| `/health` | HTTP 200 when every book is synchronised and data is fresh; otherwise HTTP 503 |

The server listens only on localhost. Press Ctrl+C to close the WebSocket and HTTP connections.

### Complete Coinbase WebSocket service {#complete-coinbase-websocket-service}

<<< @/../examples/coinbase-websocket-service.ts

### Frequently asked questions about the Coinbase WebSocket API {#faq}

#### Does the Coinbase WebSocket API require an API key?

No, not for the public Advanced Trade market data channels used in this service. The private `user` channel requires credentials. Use API keys with the minimum permissions required and strict IP whitelists wherever supported.

#### What is the difference between the ticker and level2 channels?

`ticker` provides the latest price and best bid and ask. `level2` provides the order book depth needed to calculate liquidity across multiple price levels.

#### Can I use JavaScript instead of TypeScript?

Yes. `coinbase-api` supports JavaScript and TypeScript. See [Siebly](https://siebly.io/) and [siebly.com](https://siebly.com/) for more SDK examples.

## Events

| Event | Meaning |
| --- | --- |
| `open` | Initial socket open. |
| `update` | Parsed channel data, with the connection's `wsKey`. |
| `response` | Reply to a subscription or another command. |
| `exception` | SDK, exchange or listener exception. |
| `reconnect` | Connection recovery has started. |
| `reconnected` | Socket reopened after a disconnect. |
| `authenticated` | Session authentication confirmed where that protocol has a separate authentication step. |

`subscribe()` is not an awaitable server acknowledgement. Inspect `response` and `exception`, and confirm the channels you require before relying on them. Advanced Trade signs subscription requests rather than establishing the Global-style authenticated session.

## Unsubscribe and shutdown

Pass the same topic/payload and feed key to `unsubscribe()`. It removes that subscription from the recovery cache. Call `closeAll()` for intentional shutdown; do not add a competing reconnect loop.

Reconnect restores transport and cached subscriptions, not missed data. See [production recovery](/guides/production#recover-streaming-state) and [private streams](/guides/private-streams).

[WebsocketClient reference](/api/classes/WebsocketClient) · [Coinbase WebSocket documentation](https://docs.cdp.coinbase.com/coinbase-app/advanced-trade-apis/websocket/websocket-overview)

## WebSocket guides for multiple data streams

- [Stream live crypto prices over WebSocket](https://docs.siebly.com/hyperliquid/guides/crypto-websocket-api.html)
- [Read and record crypto trades](https://docs.siebly.com/hyperliquid/guides/crypto-trades-api.html)
- [Build live crypto candlestick charts](https://docs.siebly.com/hyperliquid/guides/crypto-ohlcv-api.html)
