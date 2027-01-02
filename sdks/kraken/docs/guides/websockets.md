---
title: "Kraken WebSocket API in TypeScript & JavaScript"
titleTemplate: ":title | Siebly Docs"
description: "Stream Kraken Spot and Futures WebSocket API data in Node.js and TypeScript with @siebly/kraken-api: live prices, checksum-verified order books, trades, OHLC candles and a browser dashboard."
faq:
  - q: "How do I connect to the Kraken WebSocket API in Node.js?"
    a: "Install @siebly/kraken-api, create a WebsocketClient and call subscribe() with a channel and a connection key. Use WS_KEY_MAP.spotPublicV2 for Kraken Spot and WS_KEY_MAP.derivativesPublicV1 for Kraken Futures."
  - q: "Does the Kraken WebSocket API require an API key?"
    a: "No. Public ticker, order book, trade and OHLC streams do not need credentials. Private execution, balance and position streams require an API key. Restrict that key with a strict IP whitelist and grant only the minimum permissions needed."
  - q: "What is the difference between Kraken Spot and Futures WebSocket messages?"
    a: "Spot WebSocket v2 messages contain channel, type and data fields and use pairs such as BTC/USD. Futures WebSocket messages contain feed and product_id fields and use contracts such as PF_XBTUSD."
  - q: "How do I verify a Kraken WebSocket order book?"
    a: "Format the top ten asks and then the top ten bids using the pair's price and quantity precision, remove decimal points and leading zeroes, and calculate CRC32. If the result differs from the checksum in the message, discard the local book and subscribe again for a new snapshot."
  - q: "Does the Kraken SDK reconnect WebSocket streams automatically?"
    a: "Yes. The SDK reconnects and restores its subscriptions. Your application should discard stale order books and wait for fresh snapshots after reconnecting."
---

# Kraken WebSocket API: public streams {#websocket-subscriptions}

`WebsocketClient` manages public and private subscriptions for Spot and Futures. To stream the Kraken Spot v2 ticker for `BTC/USD`, call `subscribe()` with `WS_KEY_MAP.spotPublicV2`. Call `closeAll()` to close the stream on shutdown. This public subscription works without credentials.

The [Kraken TypeScript SDK](https://www.npmjs.com/package/@siebly/kraken-api) from [Siebly](https://siebly.io) streams live market data from both Kraken Spot and Kraken Futures. Start with a single ticker, or run the [complete streaming service](#kraken-websocket-service) to combine order books, trades and candles.

## Subscribe to a ticker

Save this as `stream.ts` in a TypeScript project and run `node stream.ts` with Node.js 24. It logs messages for 30 seconds, then closes its connections. Ctrl+C and `SIGTERM` also close the client.

<<< @/../examples/stream.ts

## Messages and acknowledgements

Register listeners before calling `subscribe()`. It requests the subscription but does not return a promise confirming acceptance. Successful subscription replies arrive on `response`; rejected replies arrive on `exception`. Stream data arrives on `message`.

The example logs every message rather than dropping unrecognised events. In an application, route messages by channel and retain a catch-all branch for diagnostics.

## Kraken Spot and Futures WebSocket channels {#kraken-websocket-channels}

| Data | Kraken Spot v2 | Kraken Futures |
| --- | --- | --- |
| Connection key | `WS_KEY_MAP.spotPublicV2` | `WS_KEY_MAP.derivativesPublicV1` |
| Market identifier | `symbol: ['BTC/USD']` | `product_ids: ['PF_XBTUSD']` |
| Prices | `ticker`: last price, best bid and ask, rolling volume and VWAP | `ticker`: price, mark price, index price, open interest and funding |
| Order book | `book`: snapshot and updates, verified with a CRC32 checksum | `book_snapshot` followed by `book` updates with sequence numbers |
| Public trades | `trade` | `trade_snapshot` and `trade` |
| Candles | `ohlc` | Not included in this service's Futures streams |

Kraken Spot v2 calls Bitcoin `BTC`, so use `BTC/USD`. Many REST examples use the older name `XBT`, as in `XBTUSD`. Futures products still use `XBT`, as in `PF_XBTUSD`. Spot timestamps are ISO 8601 strings, whereas Futures timestamps are usually Unix milliseconds.

## Build a Kraken WebSocket service for Spot and Futures {#kraken-websocket-service}

This service streams up to ten Kraken markets at once. It checks each market through the REST API before subscribing, verifies Spot order books, detects gaps in Futures order books and serves a local browser dashboard. It needs no API key and places no orders.

Create a project with Node.js 24:

```sh
mkdir kraken-websocket
cd kraken-websocket
npm init -y
npm pkg set type=module
npm install @siebly/kraken-api
```

Save the following as `kraken-websocket-service.ts`:

<<< @/../examples/kraken-websocket-service.ts

```sh
node kraken-websocket-service.ts spot:BTC/USD spot:ETH/USD futures:PF_XBTUSD --depth 25 --interval 5 --record kraken.jsonl
```

Open `http://127.0.0.1:8788` for the dashboard. While the program runs, type commands into the same terminal:

```text
add spot:SOL/USD
add futures:PF_ETHUSD
remove spot:ETH/USD
quit
```

| Option | Default | Description |
| --- | --- | --- |
| `--depth` | `10` | Spot order book depth: 10, 25, 100, 500 or 1000 levels per side |
| `--interval` | `1` | Spot candle interval in minutes: 1, 5, 15, 30, 60, 240, 1440, 10080 or 21600 |
| `--port` | `8788` | Local HTTP port |
| `--record` | Off | Append a JSON Lines snapshot every five seconds and on shutdown |
| `--duration` | Off | Stop after the given number of seconds |

| Local endpoint | Output |
| --- | --- |
| `/api/markets` | Current tickers, top order book levels, spreads, candles and recent trades as JSON |
| `/api/candles?market=spot%3ABTC%2FUSD` | Up to 200 recent Spot candles as CSV |
| `/events` | Server-sent events with a fresh snapshot every second |

The HTTP server listens on `127.0.0.1` only. Futures contracts differ in how they express quantity. Check the returned contract details before comparing volumes between markets.

### Verify and recover Kraken order books {#kraken-order-book-checksum}

A Spot `snapshot` replaces the local book. Each later `update` replaces the quantity at a price, or removes that price when the quantity is zero. The service trims each side to the subscribed depth and calculates the checksum from the best ten asks, lowest price first, followed by the best ten bids, highest price first.

Kraken expects each value to retain the pair's decimal precision. The service reads `pair_decimals` and `lot_decimals` from `SpotClient.getAssetPairs()`, formats the numbers, then removes decimal points and leading zeroes. See the [Kraken order book checksum guide](https://docs.kraken.com/exchange/guides/websockets/book-checksum-v2) for the format.

For Futures, every book update should carry the sequence number immediately after the previous one. On a Spot checksum mismatch or a Futures sequence gap, the service hides the book, unsubscribes from that market's book channel and resubscribes after Kraken confirms the unsubscription. Other markets and channels continue streaming. If a new book does not arrive within 15 seconds on a connected stream, the service stops with an error.

On a disconnect, the service clears the affected books and tickers. The SDK reconnects and resubscribes; the next snapshots make those books available again.

### Trades and candles

Spot candle updates replace the stored candle with the same `interval_begin`, including the candle that is still open. Trade snapshots fill the recent trades list. The `liveTradeVolume` counters include only live updates received by this process, so they are not a complete 24-hour volume measure. After a reconnection, reconcile any missing history through the [Kraken REST market data](/guides/market-data).

## Stream Kraken account data

For orders, executions and balances, use a separate authenticated client as shown in [private account updates](/guides/private-streams). Store the API key in a server-side environment variable, restrict it with a strict IP whitelist and enable only the minimum permissions required, such as querying orders and funds and accessing WebSockets. Keep withdrawal permissions disabled.

## Unified public streams (in development)

[PR #62](https://github.com/sieblyio/kraken-api/pull/62) adds Unified public streams to `WebsocketClient`. This is work in progress, not part of the published SDK; the API may change before release.

The draft uses `client.subscribe(request, WS_KEY_MAP.unifiedPublicV2)` to connect to `wss://uws.kraken.com/v2/public`. Each request has a `topic` and a `payload` containing `asset_class`. For a Futures ticker, the [draft example](https://github.com/sieblyio/kraken-api/blob/unifiedws/examples/Unified/WebSockets/publicWs.ts) uses `topic: 'ticker'` with `asset_class: 'derivatives'` and `symbol: ['PF_XBTUSD']`. The `instrument` channel lists symbols for the selected asset class.

The draft covers public `ticker`, `book`, `ohlc`, `trade` and `instrument` subscriptions and reuses automatic reconnection and resubscription. It does not include Unified private account streams or order entry.

## Reconnects and shutdown

The SDK reconnects and restores subscriptions automatically. `reconnecting` is a status event, not a reason to terminate the process. `reconnected` indicates the connection has recovered; reconcile any application state that may have missed updates.

The timer only limits this demonstration. Long-running services can omit it and call `closeAll()` when intentionally stopping the client. See [stream recovery](/guides/production#recover-streaming-state).

[Private account updates](/guides/private-streams) · [WebsocketClient reference](/api/classes/WebsocketClient)

## Frequently asked questions

### How do I connect to the Kraken WebSocket API in Node.js?

Install @siebly/kraken-api, create a WebsocketClient and call subscribe() with a channel and a connection key. Use WS_KEY_MAP.spotPublicV2 for Kraken Spot and WS_KEY_MAP.derivativesPublicV1 for Kraken Futures.

### Does the Kraken WebSocket API require an API key?

No. Public ticker, order book, trade and OHLC streams do not need credentials. Private execution, balance and position streams require an API key. Restrict that key with a strict IP whitelist and grant only the minimum permissions needed.

### What is the difference between Kraken Spot and Futures WebSocket messages?

Spot WebSocket v2 messages contain channel, type and data fields and use pairs such as BTC/USD. Futures WebSocket messages contain feed and product_id fields and use contracts such as PF_XBTUSD.

### How do I verify a Kraken WebSocket order book?

Format the top ten asks and then the top ten bids using the pair's price and quantity precision, remove decimal points and leading zeroes, and calculate CRC32. If the result differs from the checksum in the message, discard the local book and subscribe again for a new snapshot.

### Does the Kraken SDK reconnect WebSocket streams automatically?

Yes. The SDK reconnects and restores its subscriptions. Your application should discard stale order books and wait for fresh snapshots after reconnecting.

## WebSocket guides for multiple data streams

- [Stream live crypto prices over WebSocket](https://docs.siebly.com/hyperliquid/guides/crypto-websocket-api.html)
- [Read and record crypto trades](https://docs.siebly.com/hyperliquid/guides/crypto-trades-api.html)
- [Build live crypto candlestick charts](https://docs.siebly.com/hyperliquid/guides/crypto-ohlcv-api.html)
