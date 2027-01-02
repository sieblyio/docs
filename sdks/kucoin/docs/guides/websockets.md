---
title: "KuCoin WebSocket API in TypeScript & JavaScript"
titleTemplate: ":title | Siebly Docs"
description: "Stream KuCoin Spot and Futures WebSocket API data in Node.js and TypeScript with kucoin-api: live prices, synchronised order books, trades, candles and funding rates."
faq:
  - q: "How do I connect to the KuCoin WebSocket API in Node.js?"
    a: "Install kucoin-api, create a WebsocketClient and subscribe to a topic such as /market/ticker:BTC-USDT on spotPublicV1. The SDK obtains the connection token and maintains heartbeats automatically."
  - q: "Does the KuCoin WebSocket API require an API key?"
    a: "The public KuCoin ticker, order book, trade, candle and Futures instrument streams used in this guide do not require an API key. Private account and order streams require credentials."
  - q: "How do I stream KuCoin Spot and Futures at the same time?"
    a: "Use one WebsocketClient and subscribe Spot topics on spotPublicV1 and Futures topics on futuresPublicV1. Spot symbols use a hyphen, such as BTC-USDT, while the corresponding Futures contract is XBTUSDTM."
  - q: "How do I keep a local KuCoin order book up to date?"
    a: "Buffer incremental Spot updates, download a REST snapshot and apply updates in sequence order. Rebuild the book if a sequence is missing. For Futures, /contractMarket/level2Depth50 sends a full 50-level snapshot in every message."
  - q: "Which timestamp format does the KuCoin WebSocket API use?"
    a: "It depends on the channel. Candle start times are in seconds, Spot ticker times are in milliseconds, and public trade times are in nanoseconds."
---

# KuCoin WebSocket API: public subscriptions

`WebsocketClient` opens connections as needed, maintains heartbeats and restores subscriptions after reconnects.

The [KuCoin TypeScript SDK](https://www.npmjs.com/package/kucoin-api) from [Siebly](https://siebly.com) connects to KuCoin Spot and Futures streams. Start with one ticker, or run the [multi-market streaming service](#kucoin-websocket-service) for Spot and Futures.

## Subscribe to ticker updates

Install `kucoin-api` and save this as `stream.ts`. It subscribes to public BTC-USDT Spot ticker updates without credentials.

<<< @/../examples/stream.ts

Run it on Node.js 24, or compile it with your TypeScript project:

```sh
node stream.ts
```

Leave it running for new prices, then press Ctrl+C to close the connection.

## Subscription acknowledgements and data

`subscribe(requests, wsKey)` returns `void`. Observe `response` for acknowledgements and `exception` for failures. Opening a socket or returning from `subscribe()` does not prove the exchange accepted the topic.

Classic V1 data arrives on `update`, with a `topic`, `subject` and `data`. Check the topic before reading its payload. Pass an array to subscribe to multiple topics on the same connection. Use `unsubscribe()` with the same requests and connection key to remove them.

The example uses `/market/ticker:BTC-USDT` on `spotPublicV1`. Classic futures topics use a futures connection, such as `futuresPublicV1`, and futures contract identifiers. Pro V2 uses `{ topic, payload }` requests and separate keys such as `spotPublicProV2`. Do not reuse V1 topics or message shapes for V2.

V1 connections begin with a REST token request, even for public topics. The SDK performs this step automatically; see [Proxies](/guides/proxies) if the socket cannot open through your network route.

## KuCoin public WebSocket channels for Spot and Futures {#kucoin-websocket-channels}

KuCoin Spot and Futures use separate public connections and different symbol formats. For example, Bitcoin against USDT is `BTC-USDT` on Spot and `XBTUSDTM` on Futures. The inverse Bitcoin contract is `XBTUSDM`. Subscribe to `spotPublicV1` for Spot and `futuresPublicV1` for Futures.

| Data | Spot topic | Futures topic |
| --- | --- | --- |
| Ticker | `/market/ticker:BTC-USDT` | `/contractMarket/ticker:XBTUSDTM` |
| Best bid and ask updates | `/market/ticker:BTC-USDT` | `/contractMarket/tickerV2:XBTUSDTM` |
| Incremental order book | `/market/level2:BTC-USDT` | `/contractMarket/level2:XBTUSDTM` |
| Partial order book snapshots | `/spotMarket/level2Depth5:BTC-USDT` | `/contractMarket/level2Depth5:XBTUSDTM`, `/contractMarket/level2Depth50:XBTUSDTM` |
| Public trades | `/market/match:BTC-USDT` | `/contractMarket/execution:XBTUSDTM` |
| Candles | `/market/candles:BTC-USDT_1min` | `/contractMarket/limitCandle:XBTUSDTM_1min` |
| 24-hour statistics | `/market/snapshot:BTC-USDT` | `/contractMarket/snapshot:XBTUSDTM` |
| Mark price, index price and funding rate | Not applicable | `/contract/instrument:XBTUSDTM` |

Candle streams do not send an update while a market is unchanged, and trade streams send messages only when a trade occurs. Load recent history through REST so that your application has data before the first WebSocket message arrives.

## Build a KuCoin WebSocket service for Spot and Futures {#kucoin-websocket-service}

This program streams up to ten KuCoin markets and serves a browser dashboard, a JSON API, Server-Sent Events and CSV downloads. It validates each symbol before subscribing, maintains local order books and merges live data with REST history. All requests use public market data and need no API key.

Use Node.js 24 and install the [KuCoin TypeScript SDK](https://www.npmjs.com/package/kucoin-api):

```sh
mkdir kucoin-websocket
cd kucoin-websocket
npm init -y
npm pkg set type=module
npm install kucoin-api
```

Save the program as `kucoin-websocket-service.ts`:

<<< @/../examples/kucoin-websocket-service.ts

```sh
node kucoin-websocket-service.ts spot:BTC-USDT futures:XBTUSDTM futures:XBTUSDM --interval 5min --record kucoin-stream.jsonl --save kucoin-snapshot.json
```

The terminal prints a summary every five seconds. Open `http://127.0.0.1:8790/` in a browser to see live prices and order books. The server listens only on the local loopback interface.

| Local endpoint | Result |
| --- | --- |
| `/` | Browser dashboard that updates every second |
| `/api/markets` | Current prices, 24-hour statistics, order books, candles, trades and Futures data as JSON |
| `/events` | Server-Sent Events with a new snapshot every second |
| `/api/candles.csv?market=spot:BTC-USDT` | CSV download of the retained candles for one market |
| `/health` | HTTP 200 when every market has a synchronised order book and history, otherwise HTTP 503 |

```sh
curl http://127.0.0.1:8790/api/markets
curl -o kucoin-futures-candles.csv 'http://127.0.0.1:8790/api/candles.csv?market=futures:XBTUSDTM'
```

While the service is running, enter `add spot:ETH-USDT`, `remove spot:ETH-USDT` or `resync spot:BTC-USDT` in its terminal. Enter `quit` or press Ctrl+C to stop.

| Option | Default | Description |
| --- | --- | --- |
| `--interval` | `1min` | Candle interval: `1min`, `3min`, `5min`, `15min`, `30min`, `1hour`, `4hour` or `1day` |
| `--port` | `8790` | Port for the local dashboard and HTTP API |
| `--duration` | Off | Stop after the given number of seconds |
| `--record` | Off | Record live updates as JSON Lines in a new file; the program refuses to overwrite an existing file |
| `--save` | Off | Save the final snapshot as JSON when the program stops |

### Maintain a local KuCoin order book

For Spot, the service subscribes to incremental updates and buffers them while it downloads a 100-level snapshot with `SpotClient.getOrderBookLevel100()`. It discards updates already included in the snapshot and applies the remaining ones in sequence order. Each update sets the new size at a price level, and a size of zero removes that level.

Spot messages contain `sequenceStart` and `sequenceEnd`. If the next message skips a sequence, the service hides the book and builds it again from a new REST snapshot. If a REST snapshot does not overlap the buffered updates, the service keeps those updates and retries.

Public partial snapshots cover only part of the book, so the service keeps only the price range contained in its latest Spot snapshot. It requests a fresh snapshot every five minutes or when fewer than ten levels remain on either side. For Futures, each `/contractMarket/level2Depth50` message contains a complete 50-level snapshot, which replaces the previous book.

### Combine KuCoin Spot and Futures candles and trades

Spot and Futures REST candles use different field orders and time units:

| Source | Candle fields | Start time |
| --- | --- | --- |
| Spot REST and both WebSocket candle streams | time, open, close, high, low, volume, turnover | Unix seconds |
| Futures REST | time, open, high, low, close, volume, turnover | Unix milliseconds |

The service converts every candle to named fields with an ISO 8601 start time. It subscribes before requesting history, keeps candles that arrived over WebSocket while the request was in flight, and refreshes history every 30 seconds.

KuCoin documents the volume field in its Futures WebSocket candle stream as unreliable. The service therefore uses live Futures candles only for open, high, low and close prices and takes Futures volume and turnover from REST. A new Futures candle has `null` volume and turnover until the next REST refresh.

Public trades carry nanosecond timestamps, which the service converts to ISO 8601. Spot trades are deduplicated by sequence and Futures trades by trade ID. Futures trade sizes are contract quantities; each market's `instrument` includes the contract multiplier, inverse-contract flag and settlement currency. Each market retains up to 300 candles and 100 trades, and its trade summary covers only those retained trades.

### Recover KuCoin streams after a disconnect

Spot and Futures connections recover independently. When one disconnects, the service clears the affected cached data and leaves the other product's markets running. The SDK restores subscriptions after reconnecting. The service then waits for fresh updates, rebuilds the affected order books and reloads recent candles and trades.

### Record and inspect KuCoin WebSocket data

The file created by `--record` contains one JSON object per line, with the receipt time, market, channel and normalised data. `book-reset` entries mark order book resets. Filter the recording with a command-line JSON tool:

```sh
jq -c 'select(.channel == "trades")' kucoin-stream.jsonl
```

## Stream KuCoin account data

Use [private account updates](/guides/private-streams) to receive your own orders, fills and balances. Keep the API key, secret and passphrase on your server. Restrict the API key with a strict IP whitelist, grant only the minimum read permissions required for monitoring, and do not enable withdrawals.

## Connection recovery

The SDK restores subscriptions automatically; you do not need to subscribe again after reconnecting. Mark cached data stale on `reconnect` or unexpected closure. The `reconnected` event signals an open socket, not fresh data or recovered history.

Wait for new prices before using a cached ticker. Rebuild incremental order books after gaps and [reconcile private account state](/guides/private-streams#recover-after-a-gap) through REST.

Call `closeAll()` at shutdown. Closing a connection does not cancel an order.

[Private account updates](/guides/private-streams) · [WebsocketClient reference](/api/classes/WebsocketClient)

## WebSocket guides for multiple data streams

- [Stream live crypto prices over WebSocket](https://docs.siebly.com/hyperliquid/guides/crypto-websocket-api.html)
- [Read and record crypto trades](https://docs.siebly.com/hyperliquid/guides/crypto-trades-api.html)
- [Build live crypto candlestick charts](https://docs.siebly.com/hyperliquid/guides/crypto-ohlcv-api.html)

## Frequently asked questions

### How do I connect to the KuCoin WebSocket API in Node.js?

Install kucoin-api, create a WebsocketClient and subscribe to a topic such as /market/ticker:BTC-USDT on spotPublicV1. The SDK obtains the connection token and maintains heartbeats automatically.

### Does the KuCoin WebSocket API require an API key?

The public KuCoin ticker, order book, trade, candle and Futures instrument streams used in this guide do not require an API key. Private account and order streams require credentials.

### How do I stream KuCoin Spot and Futures at the same time?

Use one WebsocketClient and subscribe Spot topics on spotPublicV1 and Futures topics on futuresPublicV1. Spot symbols use a hyphen, such as BTC-USDT, while the corresponding Futures contract is XBTUSDTM.

### How do I keep a local KuCoin order book up to date?

Buffer incremental Spot updates, download a REST snapshot and apply updates in sequence order. Rebuild the book if a sequence is missing. For Futures, /contractMarket/level2Depth50 sends a full 50-level snapshot in every message.

### Which timestamp format does the KuCoin WebSocket API use?

It depends on the channel. Candle start times are in seconds, Spot ticker times are in milliseconds, and public trade times are in nanoseconds.
