---
title: "Binance WebSocket API in Node.js and TypeScript: live Spot and Futures streams"
description: "Use the Binance WebSocket API in TypeScript and JavaScript to stream Spot, USD-M and COIN-M prices, trades, candles and order books, record data and build a live dashboard."
---

# Binance WebSocket API streams in TypeScript & JavaScript {#websocket-subscriptions}

Use the [binance SDK](https://www.npmjs.com/package/binance) from [Siebly](https://siebly.com/) to stream Binance market data. Start with BTCUSDT Spot ticker updates. This public stream requires no API key. For request-response calls over a socket, such as placing an order, use the [WebSocket API](/guides/websocket-api) instead.

Use the [Binance API guide](/guides/binance-api-nodejs#binance-api-structure) to choose between REST, WebSocket streams and the WebSocket API.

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

The client reconnects and restores subscriptions. The [complete market data service](#live-service) clears stale quotes and reloads recent candles when a connection is restored. Use `reconnecting`, `reconnected` and `exception` to track connection changes. See [stream recovery](/guides/production#recover-streaming-state) for rebuilding application state after a gap.

## Shut down

Call `closeAll()` to close this client's connections. Clear application timers and stop new work during shutdown.

[Production usage](/guides/production) · [WebsocketClient reference](/api/classes/WebsocketClient)

Common questions: [Does Binance have a WebSocket API?](/faq/does-binance-have-a-websocket-api) and [How do I get Binance futures liquidations in Node.js?](/faq/how-do-i-get-binance-futures-liquidations-in-nodejs)

## Choose a Binance WebSocket stream {#choose-streams}

Pass a lowercase symbol and a channel to `subscribe()`. Set the second argument to `main` for Spot, `usdm` for USD-M Futures or `coinm` for COIN-M Futures. Give it an array of topics to subscribe to several streams together.

| Stream | Example | Data returned |
| --- | --- | --- |
| 24-hour ticker | `btcusdt@ticker` | Last price `c`, percentage change `P`, rolling volume `v` |
| Mini ticker | `btcusdt@miniTicker` | Last price, open, high, low and volume with fewer fields |
| Best bid and ask | `btcusdt@bookTicker` | Best bid `b`, best ask `a` and their quantities |
| Aggregated trades | `btcusdt@aggTrade` | Executed price `p`, quantity `q`, aggregated trade ID `a` |
| Candlesticks | `btcusdt@kline_1m` | Candle fields in `k`; `k.x` is true when the candle closes |
| Top of order book | `btcusdt@depth5@100ms` | The best five bid and ask levels |
| Order book changes | `btcusdt@depth@100ms` | Changes to individual price levels, identified by update IDs |
| Futures mark price | `btcusdt@markPrice` | Mark price `p`, index price `i`, funding rate `r` |
| Futures liquidations | `btcusdt@forceOrder` | Sampled forced liquidation orders |

Most raw prices and quantities are decimal strings. The SDK adds `streamName` to each market message, which lets your handler distinguish streams that have similar payloads. Spot partial depth contains `bids` and `asks`. Futures partial depth uses `b` and `a`.

Each partial depth message replaces the displayed top levels. A differential depth stream sends changes instead. To maintain a full local order book from differential updates, start with a [REST order book](https://docs.siebly.com/hyperliquid/guides/crypto-order-book-api.html) and apply subsequent changes in update ID order.

## Build a Binance live market data service {#live-service}

The [complete Binance WebSocket program](#complete-binance-websocket-program) monitors up to ten symbols. It combines live tickers, best bids and asks, trades, candles and order book depth, then loads recent candles through REST. Futures runs also show mark prices, funding rates and liquidation counts.

### Install and stream several symbols

Use Node.js 24 or later and install the [Binance TypeScript SDK](https://www.npmjs.com/package/binance) from [Siebly](https://siebly.io/):

```sh
npm install binance
```

Save the complete program as `binance-websocket-streams.mts` and run a command from the same directory:

```sh
node binance-websocket-streams.mts spot --symbols BTCUSDT,ETHUSDT --seconds 30
node binance-websocket-streams.mts usdm --symbols BTCUSDT,ETHUSDT --interval 5m
node binance-websocket-streams.mts coinm --symbols BTCUSD_PERP,ETHUSD_PERP
```

The terminal prints a table every five seconds and closes after 20 seconds unless you set `--seconds`. Press Ctrl+C to stop earlier. These commands read public market data and need no API key.

In the trade totals, `m` indicates whether the buyer was the maker. When it is true, the seller initiated the trade; when it is false, the buyer initiated it. The program totals these quantities from the time it starts and reports gaps between aggregated trade IDs. Spot and USD-M quantities are in the base asset. COIN-M trade quantities are contract counts, so keep the products separate when displaying totals.

### Record Binance WebSocket data {#record-streams}

```sh
node binance-websocket-streams.mts usdm --symbols BTCUSDT --seconds 120 --record btc-events.jsonl --csv btc-candles.csv
node binance-websocket-streams.mts coinm --symbols BTCUSD_PERP --seconds 10 --json > btc-snapshot.json
```

The JSON Lines recording stores each received market message with its product and local receipt time. Book ticker streams can send many messages per second, so the program buffers writes and stops if the write queue grows too large. Record fewer symbols or remove the `bookTicker` subscription if you do not need every quote.

The CSV contains closed candles only. It starts with the recent historical candles loaded through REST and adds new candles when `k.x` becomes true. Both files are new: the program refuses to overwrite an existing file. The program keeps at most 200 candles per symbol in memory. For longer date ranges, see [download historical Binance data](/guides/market-data#binance-historical-data).

With `--json`, the final snapshot goes to standard output. SDK connection logs are sent to standard error so another program can parse the snapshot.

### Open the live dashboard and browser stream {#live-dashboard}

```sh
node binance-websocket-streams.mts usdm --symbols BTCUSDT,ETHUSDT,SOLUSDT --serve --port 8787
```

Open `http://127.0.0.1:8787/`. The dashboard reads Server-Sent Events from `/events` and displays a new snapshot every second.

| Endpoint | Use |
| --- | --- |
| `GET /snapshot` | Current prices, spreads, depth, trade totals and candles as JSON |
| `GET /events` | Server-Sent Events for a browser or another local application |
| `GET /candles.csv` | Download the candles currently held in memory |
| `POST /symbols/BTCUSDT/unsubscribe` | Stop receiving updates for one symbol |
| `POST /symbols/BTCUSDT/subscribe` | Resume that symbol and reload its candles |

Use the dashboard buttons to change subscriptions. The server listens only on `127.0.0.1` and runs for one hour by default. If you put the service behind a public server, add your own authentication and adjust the host and origin checks deliberately. The [shared runtime guide](/environments/node) covers other Node.js uses.

### Use Binance Testnet or demo streams {#test-streams}

```sh
node binance-websocket-streams.mts spot --testnet
node binance-websocket-streams.mts usdm --demo
node binance-websocket-streams.mts coinm --demo
```

The program applies the same environment to its WebSocket and REST clients. Test and demo prices can differ from production prices. See [Binance testing environments](/guides/testing-environments) for credentials when you add account streams.

## Binance WebSocket API frequently asked questions {#websocket-faq}

### Does Binance have a WebSocket API?

Yes. Binance WebSocket streams continuously send market data and account updates. The separate [Binance WebSocket API](/guides/websocket-api) accepts individual requests and returns a response, for example when you query a price or place an order.

### Do I need an API key for Binance WebSocket market data?

No. Spot and Futures public market streams do not need credentials. To receive your own orders and balances, use the [Binance user data stream](/guides/private-streams). If you create an API key, grant only the permissions your application needs and use a strict IP whitelist.

### Can I use the Binance WebSocket API with JavaScript?

Yes. Both TypeScript and JavaScript applications can import `WebsocketClient` from `binance`. In an ES module, use `import { WebsocketClient } from 'binance';` and call the same subscription methods.

### Why is my Binance WebSocket connected but not receiving data?

Check that symbols in stream names are lowercase and that the symbol exists on the selected product. Use `BTCUSD_PERP` in REST for the COIN-M Bitcoin perpetual, and `btcusd_perp` in its WebSocket stream names. Leave routing to the SDK. Liquidation and trade streams send messages only when matching events occur. If the connection returns HTTP 451 or 403, check Binance's availability and access rules before trying again. See [troubleshooting](/guides/troubleshooting) and [proxies](/guides/proxies).

### How do I unsubscribe from a Binance WebSocket stream?

Call `unsubscribe()` with the same topics and product:

```ts
await ws.subscribe(['btcusdt@kline_1m', 'ethusdt@kline_1m'], 'main');
await ws.unsubscribe('btcusdt@kline_1m', 'main');
```

Use these calls inside an `async` function with an existing `ws` client. The second call leaves the ETHUSDT subscription active. Call `closeAll()` when the application no longer needs any streams.

### Does reconnecting recover missed Binance WebSocket messages?

The SDK reconnects and restores subscriptions, but it does not replay every missed event. After reconnecting, the complete program clears old quotes and order book levels and reloads candles through REST. It merges those candles with live updates by opening time.

## Complete Binance WebSocket streams program {#complete-binance-websocket-program}

<<< @/../examples/binance-websocket-streams.ts

## WebSocket guides for multiple data streams

- [Stream live crypto prices over WebSocket](https://docs.siebly.com/hyperliquid/guides/crypto-websocket-api.html)
- [Read and record crypto trades](https://docs.siebly.com/hyperliquid/guides/crypto-trades-api.html)
- [Build live crypto candlestick charts](https://docs.siebly.com/hyperliquid/guides/crypto-ohlcv-api.html)
- [Get started with the Binance TypeScript SDK](/faq/is-there-a-binance-sdk-for-typescript-and-nodejs)

## WebSocket guides for other crypto exchanges {#other-exchanges}

- [Hyperliquid WebSocket streams](https://docs.siebly.com/hyperliquid/guides/websockets.html)
- [Bybit WebSocket streams](https://docs.siebly.com/bybit/guides/websockets.html)
- [OKX WebSocket streams](https://docs.siebly.com/okx/guides/websockets.html)
- [Bitget WebSocket streams](https://docs.siebly.com/bitget/guides/websockets.html)
- [KuCoin WebSocket streams](https://docs.siebly.com/kucoin/guides/websockets.html)
- [Gate.io WebSocket streams](https://docs.siebly.com/gateio/guides/websockets.html)
- [Coinbase WebSocket streams](https://docs.siebly.com/coinbase/guides/websockets.html)
- [Kraken WebSocket streams](https://docs.siebly.com/kraken/guides/websockets.html)
- [HTX WebSocket streams](https://docs.siebly.com/htx/guides/websockets.html)
