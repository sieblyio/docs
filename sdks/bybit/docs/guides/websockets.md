---
title: "Bybit WebSocket API in Node.js and TypeScript: live order books, prices and candles"
titleTemplate: ":title | Siebly Docs"
description: "Use the Bybit V5 WebSocket API with the bybit-api TypeScript and JavaScript SDK to stream Spot, linear and inverse prices, order books, trades, candles and liquidations, with recording and replay."
faq:
  - q: "Does Bybit provide a free WebSocket API?"
    a: "Bybit public V5 WebSocket topics, including tickers, order books, trades, candles and liquidations, are available without an API key. Private account topics require authentication. Use a strict IP whitelist and the minimum API key permissions needed."
  - q: "How do I connect to the Bybit WebSocket API in Node.js?"
    a: "Install bybit-api, create a WebsocketClient and call Promise.all(ws.subscribeV5(topics, category)), where category is spot, linear, inverse or option. Listen to the update event for market data."
  - q: "How do I handle Bybit WebSocket ticker updates?"
    a: "Store the initial ticker snapshot and merge subsequent delta messages into it. Linear and inverse tickers send only changed fields after the snapshot, while Spot tickers send snapshots."
  - q: "What happens when the Bybit WebSocket disconnects?"
    a: "The SDK reconnects and restores subscriptions. Clear the affected order books, wait for fresh snapshots and reload any candles or account data that may have been missed."
  - q: "Can I use the Bybit WebSocket API with Testnet or demo trading?"
    a: "Yes. Set testnet to true for Testnet, or demoTrading to true for demo trading. Demo public subscriptions use Mainnet market data. Do not enable both options together."
---

# Bybit WebSocket API in Node.js and TypeScript {#websocket-subscriptions}

The [Siebly](https://siebly.com) Bybit SDK connects to Bybit V5 WebSocket streams for public and private data. `WebsocketClient` opens the connections needed for each market category, sends heartbeats and restores subscriptions after reconnecting. Subscribe to BTCUSDT Spot ticker updates to get started. Public streams require no API key.

## Subscribe to a ticker

Save this as `stream.ts` in a TypeScript project. It prints updates for 30 seconds and closes on completion, Ctrl+C or `SIGTERM`.

<<< @/../examples/stream.ts

## Subscription results and messages

`subscribeV5()` returns an array of promises, so use `Promise.all()` to await them. With the default settings, completion does not mean Bybit accepted the subscription. Successful subscription replies arrive on `response`; rejected requests arrive on `exception`. Market data arrives on `update`.

Register your listeners before subscribing. To stop receiving a topic, pass the same topics and category to `unsubscribeV5()` and await the returned promises.

## Bybit WebSocket topics

The [`bybit-api`](https://www.npmjs.com/package/bybit-api) SDK from [Siebly](https://siebly.io) uses one `WebsocketClient` for all supported categories. The same symbol, such as `BTCUSDT`, can exist in both Spot and linear markets, so each market data message includes `wsKey` to identify its connection.

| Topic | Markets | Data |
| --- | --- | --- |
| `tickers.BTCUSDT` | Spot, linear, inverse | Last price and 24 hour statistics; derivatives also include mark price, index price, funding rate and open interest |
| `orderbook.50.BTCUSDT` | Spot, linear, inverse | Order book snapshot followed by incremental changes |
| `publicTrade.BTCUSDT` | Spot, linear, inverse | Public trades with price, size and taker side |
| `kline.1.BTCUSDT` | Spot, linear, inverse | One-minute candles; change `1` to another supported interval, such as `15`, `60` or `D` |
| `allLiquidation.BTCUSDT` | Linear, inverse | Liquidation events for derivatives |
| `order`, `execution`, `position`, `wallet` | Private | Authenticated account data; see [private account updates](/guides/private-streams) |

## Build a Bybit WebSocket market data service {#bybit-websocket-service}

Install the SDK in a Node.js 24 project using ES modules:

```sh
npm install bybit-api
npm pkg set type=module
```

Save the following as `bybit-websocket-service.ts`. It streams several markets through one client, maintains local order books and candles, and serves a browser dashboard, JSON, CSV and Server-Sent Events. It can also record the stream to a JSON Lines file and replay that recording without connecting to Bybit.

<<< @/../examples/bybit-websocket-service.ts

Run it with one or more `category:symbol` arguments. With no arguments, it streams Spot and linear BTCUSDT and inverse BTCUSD.

```sh
node bybit-websocket-service.ts spot:BTCUSDT linear:BTCUSDT inverse:BTCUSD

# Record every supported message
BYBIT_RECORDING=bybit-events.jsonl node bybit-websocket-service.ts spot:ETHUSDT linear:ETHUSDT

# Rebuild the recorded state offline
BYBIT_REPLAY=bybit-events.jsonl node bybit-websocket-service.ts

# Use Testnet market data
BYBIT_ENV=testnet node bybit-websocket-service.ts linear:BTCUSDT
```

Open `http://127.0.0.1:8789/` for the dashboard. While the program is running, type `add linear:ETHUSDT` or `remove linear:ETHUSDT` in its terminal to change subscriptions. Type `quit` or press Ctrl+C to stop. Set `PORT` to change the port. The service supports up to 10 markets at once.

| Endpoint | Response |
| --- | --- |
| `/` | Browser dashboard that updates every second |
| `/markets` | JSON for all subscribed markets |
| `/market?market=linear:BTCUSDT` | JSON for one market, including depth, candles, recent trades and liquidations |
| `/candles.csv` | One-minute candles as CSV; add `?market=spot:BTCUSDT` to export one market |
| `/events` | Server-Sent Events named `markets`, sent immediately to a new client and then every second |
| `/health` | HTTP 200 when every market is live, otherwise HTTP 503 |

The server listens on the local machine only. If you expose it elsewhere, add your own access controls.

### Merge ticker snapshots and deltas

A linear or inverse ticker starts with a `snapshot`. Each later `delta` contains only the fields that changed. The service merges those fields into the stored ticker, preserving values such as the funding rate when an update only changes the best bid. Spot ticker messages are snapshots.

### Maintain a local Bybit order book

Replace the local order book whenever an order book message has `type` set to `snapshot`. For a `delta`, insert or replace each price level. A quantity of zero removes the level. The update ID `u` identifies the order book update; a value of `1` indicates that the exchange service restarted, in which case Bybit sends a new snapshot. The `seq` field correlates data across channels and is not a count of consecutive order book messages.

The service ignores order book deltas until it has a snapshot and ignores older or repeated update IDs. If a connection closes, it clears only the order books and tickers for that connection's category.

### Candles, trades and liquidations

The service subscribes before requesting recent candles with `RestClientV5.getKline()`, so streaming updates are retained while the REST request is in flight. Bybit returns REST candles newest first. A streamed candle is closed when `confirm` is `true`. Wait for a closed candle before saving a final value; the current candle continues to change.

Trade messages use the taker's side in `S`. The service removes duplicate trades by trade ID within its recent history and totals buy and sell volume over the latest 100 trades. Inverse contracts measure size in contracts, so do not combine their volumes with Spot or linear base-currency volumes.

Liquidations are reported only when they occur. A quiet liquidation topic does not mean that the connection has failed. The service marks a market as stale only when none of its topics has delivered data for 30 seconds, which can also happen naturally in a quiet market.

### Record and replay WebSocket data

The recording stores market additions and removals, incoming messages and disconnections, with the time each entry was recorded. Replay uses the same message handlers and prints the final state as JSON. Candles loaded through REST are not written to the recording, so replayed candles contain only streamed data. Recording appends to the chosen file; use a new file for each session if you want separate recordings. The service stops if recording fails or cannot keep up, rather than silently losing data.

## Read the service from a browser

```js
const events = new EventSource('http://127.0.0.1:8789/events');

events.addEventListener('markets', (event) => {
  const markets = JSON.parse(event.data);
  for (const market of markets) {
    console.log(market.market, market.status, market.ticker?.lastPrice);
  }
});
```

The built-in dashboard is served by the same service. To consume the stream from a different web origin, add the appropriate CORS headers to the server.

## Testnet and demo trading

Set `BYBIT_ENV=testnet` to use separate Testnet market data. With `BYBIT_ENV=demo`, public WebSocket subscriptions still receive Mainnet market data. Use the same environment for REST and WebSocket clients. See [Testnet and demo trading](/guides/testing-environments) for details.

## Private Bybit WebSocket streams

For orders, executions, balances and positions, create a key with only the minimum permissions needed, starting with read-only access, and restrict it with a strict IP whitelist on your server. Keep credentials out of browser code. Follow [Bybit private account updates](/guides/private-streams) to authenticate and reconcile account state. To place orders over a WebSocket, see [Bybit WebSocket API requests](/guides/websocket-api).

## Recover after a disconnect

The client reconnects and restores subscriptions. Use `reconnect`, `reconnected` and `exception` to track connection changes. See [stream recovery](/guides/production#recover-streaming-state) for rebuilding application state after a gap. A `reconnected` event means the connection is open again; wait for new snapshots before relying on local market data.

## Shut down

Call `closeAll()` to close this client's connections. Clear application timers and stop new work during shutdown.

[Production usage](/guides/production) · [WebsocketClient reference](/api/classes/WebsocketClient)

## Frequently asked questions

### Does Bybit provide a free WebSocket API?

Bybit public V5 WebSocket topics, including tickers, order books, trades and candles, are available without an API key. Private account topics require authentication. Use a strict IP whitelist and the minimum API key permissions needed.

### How do I connect to the Bybit WebSocket API in Node.js?

Install bybit-api, create a WebsocketClient and call Promise.all(ws.subscribeV5(topics, category)), where category is spot, linear, inverse or option. Listen to the update event for market data.

### How do I handle Bybit WebSocket ticker updates?

Store the initial ticker snapshot and merge subsequent delta messages into it. Linear and inverse tickers send only changed fields after the snapshot, while Spot tickers send snapshots.

### What happens when the Bybit WebSocket disconnects?

The SDK reconnects and restores subscriptions. Clear the affected order books, wait for fresh snapshots and reload any candles or account data that may have been missed.

### Can I use the Bybit WebSocket API with Testnet or demo trading?

Yes. Set testnet to true for Testnet, or demoTrading to true for demo trading. Demo public subscriptions use Mainnet market data. Do not enable both options together.

## WebSocket guides for multiple data streams

- [Stream live crypto prices over WebSocket](https://docs.siebly.com/hyperliquid/guides/crypto-websocket-api.html)
- [Read and record crypto trades](https://docs.siebly.com/hyperliquid/guides/crypto-trades-api.html)
- [Build live crypto candlestick charts](https://docs.siebly.com/hyperliquid/guides/crypto-ohlcv-api.html)
