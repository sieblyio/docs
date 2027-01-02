---
title: "HTX WebSocket API in TypeScript & JavaScript"
titleTemplate: ":title | Siebly Docs"
description: "Stream HTX Spot, USDT-margined and coin-margined perpetual swap data over WebSocket in Node.js and TypeScript with @siebly/htx-api: prices, order books, trades and candles."
faq:
  - q: "How do I connect to the HTX WebSocket API in Node.js?"
    a: "Install @siebly/htx-api, create a WebsocketClient and subscribe to a topic such as market.btcusdt.ticker on spotPublic. The SDK handles compressed messages, heartbeats and reconnection."
  - q: "Does the HTX WebSocket API require an API key?"
    a: "The public HTX Spot and perpetual swap streams in this guide do not require an API key. Private account and order streams require credentials."
  - q: "Which HTX symbol format should I use for WebSocket subscriptions?"
    a: "Use lowercase symbols such as btcusdt for Spot, BTC-USDT for USDT-margined swaps and BTC-USD for coin-margined swaps, each on its corresponding connection."
  - q: "How do I get HTX mark and index prices over WebSocket?"
    a: "Subscribe to market.BTC-USDT.mark_price.1min and market.BTC-USDT.index.1min using the derivativesIndex connection key."
  - q: "Are HTX WebSocket messages compressed?"
    a: "Yes. HTX compresses market messages. The SDK decompresses them automatically, and the runtime must provide DecompressionStream."
---

# HTX WebSocket API: public streams

Use `WebsocketClient` to receive market updates. Public Spot subscriptions do not require credentials. The SDK manages connections, heartbeats and resubscription after reconnecting.

The [HTX TypeScript SDK](https://www.npmjs.com/package/@siebly/htx-api) from [Siebly](https://siebly.com) connects to HTX Spot and derivatives streams. Start with one ticker, or run the [multi-market streaming service](#htx-websocket-service).

## Subscribe to Spot prices

<<< @/../examples/stream.ts

This stream runs until Ctrl+C. `subscribe()` returns `void`; it is not a promise confirming exchange acceptance. Listen for `response` and `exception`, then wait for a valid `message` on the requested channel before considering data available.

## Connection keys and events

`spotPublic` carries the standard Spot market feed. Other products use their own [connection keys](/clients#select-a-websocket-connection). Subscription topics and payloads must match the selected key.

- `message`: channel data, including the connection's `wsKey`.
- `response`: subscription or request acknowledgments.
- `exception`: protocol, transport or listener failures.
- `open`, `reconnecting`, `reconnected`, `close`: connection lifecycle changes.
- `authenticated`: private connection authentication, when required.

HTX market messages are compressed. The runtime must provide `DecompressionStream`. See [Runtime setup](/compatibility).

## HTX public WebSocket channels for Spot and perpetual swaps {#htx-websocket-channels}

HTX uses different symbol formats and connections for Spot, USDT-margined perpetual swaps and coin-margined perpetual swaps.

| Product | Example symbol | Connection key |
| --- | --- | --- |
| Spot | `btcusdt` | `spotPublic` |
| USDT-margined perpetual swap | `BTC-USDT` | `linearSwapPublic` |
| Coin-margined perpetual swap | `BTC-USD` | `coinSwapPublic` |
| Derivatives index and mark prices | `BTC-USDT`, `BTC-USD` | `derivativesIndex` |

| Data | Topic | Contents of `tick` |
| --- | --- | --- |
| Spot ticker | `market.btcusdt.ticker` | Last price, 24-hour range and volume, best bid and ask |
| Swap summary | `market.BTC-USDT.detail` | Last price, 24-hour range and volume |
| Order book | `market.btcusdt.depth.step0` | A full snapshot of bids and asks |
| Trades | `market.btcusdt.trade.detail` | An array of executed trades in `data` |
| Candles | `market.btcusdt.kline.1min` | Open, high, low, close, volume and trade count |
| Index price | `market.BTC-USDT.index.1min` | Index price candle |
| Mark price | `market.BTC-USDT.mark_price.1min` | Mark price candle |

## Build an HTX WebSocket service for Spot and perpetual swaps {#htx-websocket-service}

This program streams up to ten HTX markets through one [HTX TypeScript SDK](https://www.npmjs.com/package/@siebly/htx-api) connection per product. It loads historical candles and recent trades through REST, calculates the difference between Spot and USDT perpetual prices, and serves the result locally. It uses public data only.

Use Node.js 24:

```sh
mkdir htx-websocket
cd htx-websocket
npm init -y
npm pkg set type=module
npm install @siebly/htx-api
```

Save the program as `htx-websocket-service.ts`:

<<< @/../examples/htx-websocket-service.ts

```sh
node htx-websocket-service.ts spot:btcusdt usdt:BTC-USDT coin:BTC-USD --period 5min --record htx-stream.jsonl --save htx-snapshot.json
```

The terminal prints a summary every five seconds. Open `http://127.0.0.1:8792/` for a live browser dashboard. The HTTP server listens only on the local loopback interface.

```sh
curl http://127.0.0.1:8792/api/markets
curl -o htx-spot-candles.csv 'http://127.0.0.1:8792/api/candles.csv?market=spot:btcusdt'
curl -N http://127.0.0.1:8792/events
```

| Local endpoint | Result |
| --- | --- |
| `/` | Browser dashboard for all subscribed markets |
| `/api/markets` | JSON with prices, order books, candles, trades, funding and Spot-to-Futures comparisons |
| `/events` | Server-Sent Events with a new snapshot every second |
| `/api/candles.csv?market=spot:btcusdt` | CSV download of retained candles |
| `/health` | HTTP 200 when every market has a summary, an order book and history, otherwise HTTP 503 |

Enter `add spot:ethusdt` or `remove spot:ethusdt` in the service's terminal to change subscriptions. Enter `quit` or press Ctrl+C to stop.

| Option | Default | Description |
| --- | --- | --- |
| `--period` | `1min` | `1min`, `5min`, `15min`, `30min`, `60min`, `4hour` or `1day` |
| `--port` | `8792` | Port for the local dashboard and HTTP API |
| `--duration` | Off | Stop after the given number of seconds |
| `--record` | Off | Record normalised updates as JSON Lines in a new file without overwriting an existing file |
| `--save` | Off | Save the final snapshot as JSON when the program stops |

### Understand HTX volume units

Spot messages use `amount` for the base currency and `vol` for the quote currency. In Futures candles, `amount` is the base currency amount and `vol` is the number of contracts; `trade_turnover` is the turnover when HTX provides it. Futures trades use `quantity` for the base currency amount. The service converts these values into named fields and includes each contract's size from REST.

Coin-margined contract sizes are denominated in USD. For example, an HTX BTC-USD perpetual contract represents 100 USD.

### Read the order book and compare Spot with perpetuals

Each `depth.step0` message replaces the previous order book. The service ignores older snapshots, sorts the levels and returns the best ten levels on each side. Its `imbalance` value is the difference between bid and ask quantities divided by their sum, ranging from -1 to 1.

When you subscribe to both a Spot pair and the matching USDT perpetual, `comparisons` contains the Futures price minus the Spot price, together with that difference in basis points.

### Merge history and recover connections

The service subscribes before requesting REST history and preserves live candles received during those requests. It stores candles by start time, retains up to 300 candles and 100 recent trades per market, and refreshes history and funding rates every minute. Spot trades are deduplicated using `tradeId` from WebSocket messages and `trade-id` from REST. HTX also sends some large trade identifiers as JSON numbers, which JavaScript cannot represent exactly.

Each connection recovers independently. If a market connection drops, the service clears that market's order book and summary. The SDK resubscribes after reconnecting, and the service reloads recent history when `reconnected` fires. If only the derivatives index connection drops, the index and mark prices are cleared while the market's other data remain available.

## Stream HTX account data

Use [private account updates](/guides/private-streams) to receive your own orders and account balances. Keep API credentials on your server. Restrict the API key with a strict IP whitelist, grant only the minimum read permissions required for monitoring, and do not enable withdrawals.

## Unsubscribe and close

Call `unsubscribe('market.btcusdt.detail', 'spotPublic')` to remove this topic. Use `closeAll()` when the application or view no longer needs the client, and clear any timers your application created. Browser and React examples include cleanup for page and component lifecycle changes.

## Recover after a connection gap

Mark cached data stale on `reconnecting` or an unexpected close. `reconnected` means a socket reopened, not that your data is current. Wait for fresh market updates; rebuild local order books according to the channel's rules. Private account recovery also requires [REST reconciliation](/guides/private-streams#recover-after-a-gap).

## WebSocket guides for multiple data streams

- [Stream live crypto prices over WebSocket](https://docs.siebly.com/hyperliquid/guides/crypto-websocket-api.html)
- [Read and record crypto trades](https://docs.siebly.com/hyperliquid/guides/crypto-trades-api.html)
- [Build live crypto candlestick charts](https://docs.siebly.com/hyperliquid/guides/crypto-ohlcv-api.html)

## Frequently asked questions

### How do I connect to the HTX WebSocket API in Node.js?

Install @siebly/htx-api, create a WebsocketClient and subscribe to a topic such as market.btcusdt.ticker on spotPublic. The SDK handles compressed messages, heartbeats and reconnection.

### Does the HTX WebSocket API require an API key?

The public HTX Spot and perpetual swap streams in this guide do not require an API key. Private account and order streams require credentials.

### Which HTX symbol format should I use for WebSocket subscriptions?

Use lowercase symbols such as btcusdt for Spot, BTC-USDT for USDT-margined swaps and BTC-USD for coin-margined swaps, each on its corresponding connection.

### How do I get HTX mark and index prices over WebSocket?

Subscribe to market.BTC-USDT.mark_price.1min and market.BTC-USDT.index.1min using the derivativesIndex connection key.

### Are HTX WebSocket messages compressed?

Yes. HTX compresses market messages. The SDK decompresses them automatically, and the runtime must provide DecompressionStream.
