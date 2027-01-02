---
title: "Bitget WebSocket API in TypeScript & JavaScript"
titleTemplate: ":title | Siebly Docs"
description: "Stream Bitget Spot and Futures WebSocket API data in Node.js and TypeScript with bitget-api: live prices, synchronised order books, trades, candles and funding rates."
faq:
  - q: "How do I connect to the Bitget WebSocket API in Node.js?"
    a: "Install bitget-api, create a WebsocketClientV3 and subscribe to a topic such as ticker, books50, publicTrade or kline on WS_KEY_MAP.v3Public."
  - q: "Does the Bitget WebSocket API require an API key?"
    a: "The public Bitget ticker, order book, trade and candle streams used in this guide do not require an API key. Private account and order streams require credentials."
  - q: "Which Bitget WebSocket channel should I use for order books?"
    a: "Use books1 or books5 if you only need the best few levels and want a full snapshot on every message. Use books50 to maintain 50 levels per side by applying incremental updates to an initial snapshot."
  - q: "Why did my Bitget candle stream not return historical candles?"
    a: "The V3 kline and publicTrade channels no longer send an initial snapshot. Load recent candles with getCandles() and recent trades with getFills(), then merge them with live WebSocket updates."
  - q: "Can I test Bitget WebSocket streams with demo trading?"
    a: "Yes. Pass demoTrading: true to both RestClientV3 and WebsocketClientV3 to use Bitget demo market data. Demo and live prices are separate."
---

# Bitget WebSocket API: public subscriptions

`WebsocketClientV3` connects when needed, maintains heartbeats and restores requested subscriptions after reconnects.

The [Bitget TypeScript SDK](https://www.npmjs.com/package/bitget-api) from [Siebly](https://siebly.com) connects to Bitget Unified Trading Account (UTA) V3 streams. Start with one ticker, or run the [multi-market streaming service](#bitget-websocket-service) for Spot and Futures.

## Subscribe to ticker updates

Install `bitget-api` and save this example as `stream.ts`. It subscribes to public BTCUSDT Spot ticker updates without credentials.

<<< @/../examples/stream.ts

Run it on Node.js 24, or compile it with your TypeScript project:

```sh
node stream.ts
```

The example logs subscription responses and incoming market updates. Leave it running to receive new prices, then press Ctrl+C to close the connection.

## Subscription acknowledgement and data

`subscribe()` returns a promise. Listen for `response` acknowledgements and `exception` failures as well as `update` messages; check acknowledgements to confirm that the exchange accepted each subscription. Route updates using `arg.topic`, `arg.instType` and `arg.symbol`. For the ticker subscription, `data[0].lastPrice` is the latest price as a decimal string.

`subscribe()` takes a topic/payload object and `WS_KEY_MAP.v3Public` as the second argument. For multiple topics on that connection, pass an array of objects. Use `unsubscribe()` with the same topic/payload and connection key when the subscription is no longer needed. See the [V3 reference](/api/classes/WebsocketClientV3#subscribe) and [ticker channel documentation](https://www.bitget.com/docs/uta/websocket/public/Tickers-Channel).

## Bitget V3 public WebSocket channels {#bitget-websocket-channels}

| Topic | Payload fields | Data |
| --- | --- | --- |
| `ticker` | `instType`, `symbol` | Last price, best bid and ask, 24-hour volume and, for Futures, mark price, funding rate and open interest |
| `books1`, `books5` | `instType`, `symbol` | A full snapshot of the best 1 or 5 order book levels on every message |
| `books50`, `books` | `instType`, `symbol` | An initial order book snapshot followed by incremental updates |
| `publicTrade` | `instType`, `symbol` | Executed trades, with price `p`, size `v`, side `S` and time `T` |
| `kline` | `instType`, `symbol`, `interval` | Candlesticks for an interval such as `1m` or `1H` |

All of these channels are available for `spot`, `usdt-futures`, `usdc-futures` and `coin-futures` markets. The same symbol, such as `BTCUSDT`, can exist in more than one category, so identify a market by both `instType` and `symbol`.

## Build a Bitget WebSocket service for Spot and Futures {#bitget-websocket-service}

This program streams up to ten Bitget markets. It validates each symbol, subscribes to live data, loads missing candle and trade history through REST, and exposes the combined result as a local JSON API. It uses public data only.

Use Node.js 24 and install the SDK:

```sh
mkdir bitget-websocket
cd bitget-websocket
npm init -y
npm pkg set type=module
npm install bitget-api
```

Save the program as `bitget-websocket-service.ts`:

<<< @/../examples/bitget-websocket-service.ts

```sh
node bitget-websocket-service.ts spot:BTCUSDT usdt-futures:BTCUSDT --interval 5m --save bitget-snapshot.json
```

The terminal prints a summary every five seconds. In another terminal, read the current data:

```sh
curl http://127.0.0.1:8789/api/markets
```

While the service is running, enter `add spot:ETHUSDT`, `add usdc-futures:BTCPERP` or `remove spot:ETHUSDT` in its terminal. Enter `quit` or press Ctrl+C to stop. With `--save`, the program writes the final snapshot to a JSON file before exiting.

| Option | Default | Description |
| --- | --- | --- |
| `--interval` | `1m` | Candle interval: `1m`, `3m`, `5m`, `15m`, `30m`, `1H` or `4H` |
| `--port` | `8789` | Port for the local HTTP API |
| `--duration` | Off | Stop after the given number of seconds |
| `--demo` | Off | Use Bitget demo market data for both REST and WebSocket requests |
| `--save` | Off | Save the final snapshot as JSON when the program stops |

### Merge REST history with live candles and trades

The service subscribes before requesting history, so it receives live updates during the REST requests. It stores candles by their start time and trades by execution ID. A candle received over WebSocket on the current connection takes priority over the same candle returned by REST. When Bitget reconnects, the service clears cached tickers and order books and downloads recent history again.

Each market retains up to 300 candles and 100 trades. The trade summary describes only those retained trades, not the entire day. Futures quantities depend on the contract category; use each market's instrument details when interpreting them.

### Recover a Bitget order book after a gap

In `books50` data, `b` contains bids and `a` contains asks. A zero size removes a price level. Every incremental message includes `pseq`, which must equal the `seq` of the previous message for that market. If they differ or `pseq` is missing, the service hides the book and unsubscribes from that market's order book channel. After the unsubscribe acknowledgement, it subscribes again and waits for a fresh snapshot. The `resynchronisations` field counts these recoveries. The service exits if recovery takes longer than 15 seconds.

### Use demo market data

```sh
node bitget-websocket-service.ts spot:BTCUSDT usdt-futures:BTCUSDT --demo --duration 30
```

See [Bitget testing environments](/guides/testing-environments) for more about demo trading.

## Stream Bitget account data

Use [private account updates](/guides/private-streams) to receive your own orders, fills and balances. Keep the API key, secret and passphrase on your server. Restrict the API key with a strict IP whitelist, grant only the minimum read permissions required for monitoring, and do not enable withdrawals.

## Classic V2 alternative

Existing Classic integrations can use `WebsocketClientV2.subscribeTopic('SPOT', 'ticker', 'BTCUSDT')`, with `unsubscribeTopic()` for cleanup. Classic topics use `instId` and uppercase `SPOT`, unlike V3's `symbol` and lowercase `spot`. Classic ticker prices use `lastPr`, not V3's `lastPrice`. Check the topic and response fields when switching between API versions.

## Order book and candle channel changes {#channel-changes}

From 1 December 2026, Bitget changes the V3 `books50` channel from a full snapshot on every push to incremental pushes: one `snapshot` after you subscribe, then `update` messages with only the changed levels (size `0` removes a level). `pseq` is also set on `books50` from then on, so you can detect a missed message. Demo trading already behaves this way. Code that replaces the whole book on every message will break, so branch on the event's `action`: reset the book on `snapshot` and merge levels on `update`. On a gap in `pseq`, resubscribe to get a fresh snapshot. `books1` and `books5` stay full snapshots.

The `kline` and `publicTrade` channels no longer send an initial snapshot after subscribing, only `update` messages. Load history through REST first.

See Bitget's [update preview](https://www.bitget.com/docs/uta/update-preview) for the exact dates.

## Recovery and shutdown

The SDK restores subscriptions automatically after reconnecting; you do not need to subscribe again. The `reconnected` event means the socket is open, not that fresh data has arrived. Treat cached data as stale until fresh updates arrive. For incremental order books, follow the channel's recovery procedure before applying further deltas.

Call `closeAll()` when shutting down. Browser/mobile views should unsubscribe or close their owned connections when removed; do not reconnect on every render. Closing a socket does not cancel orders.

[Private account updates](/guides/private-streams) · [Production usage](/guides/production)

## Frequently asked questions

### How do I connect to the Bitget WebSocket API in Node.js?

Install bitget-api, create a WebsocketClientV3 and subscribe to a topic such as ticker, books50, publicTrade or kline on WS_KEY_MAP.v3Public.

### Does the Bitget WebSocket API require an API key?

The public Bitget ticker, order book, trade and candle streams used in this guide do not require an API key. Private account and order streams require credentials.

### Which Bitget WebSocket channel should I use for order books?

Use books1 or books5 if you only need the best few levels and want a full snapshot on every message. Use books50 to maintain 50 levels per side by applying incremental updates to an initial snapshot.

### Why did my Bitget candle stream not return historical candles?

The V3 kline and publicTrade channels no longer send an initial snapshot. Load recent candles with getCandles() and recent trades with getFills(), then merge them with live WebSocket updates.

### Can I test Bitget WebSocket streams with demo trading?

Yes. Pass demoTrading: true to both RestClientV3 and WebsocketClientV3 to use Bitget demo market data. Demo and live prices are separate.

## WebSocket guides for multiple data streams

- [Stream live crypto prices over WebSocket](https://docs.siebly.com/hyperliquid/guides/crypto-websocket-api.html)
- [Read and record crypto trades](https://docs.siebly.com/hyperliquid/guides/crypto-trades-api.html)
- [Build live crypto candlestick charts](https://docs.siebly.com/hyperliquid/guides/crypto-ohlcv-api.html)
