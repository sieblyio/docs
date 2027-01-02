---
title: "Gate.io WebSocket API in TypeScript: live Spot, futures and account streams"
titleTemplate: ":title | Siebly Docs"
description: "Use the Gate.io WebSocket API with TypeScript and Node.js. Stream Spot and futures prices, order books, trades and candles, record data, serve a live dashboard and monitor private Spot accounts."
faq:
  - q: "Does Gate.io have a WebSocket API?"
    a: "Yes. Gate.io provides WebSocket streams for Spot, futures and options. The gateio-api package manages connections and restores subscriptions after reconnections. Separate WebSocket API methods let you send requests over a WebSocket connection."
  - q: "Can I use the Gate.io WebSocket API without an API key?"
    a: "Yes. Tickers, best bid and ask prices, order books, public trades and candles are public. Account balances, orders and fills require signed subscriptions."
  - q: "Can one Gate.io WebSocket client stream Spot and futures?"
    a: "Yes. Create one WebsocketClient and pass spotV4 for Spot subscriptions or perpFuturesUSDTV4 for USDT perpetual futures. The SDK opens a separate connection for each product."
  - q: "How do I connect to the Gate.io TestNet WebSocket?"
    a: "Set useTestnet to true on WebsocketClient and on any RestClient used for recovery. The complete service on this page enables TestNet with --testnet."
  - q: "Why do I receive no Gate.io WebSocket updates after reconnecting?"
    a: "Wait for new market messages and check the subscription acknowledgements. The SDK restores subscriptions automatically, but it does not replay missed messages. Use REST to recover candle history and account state."
---

# Gate.io WebSocket API in TypeScript {#websocket-subscriptions}

`WebsocketClient` opens connections as needed, maintains heartbeats and restores subscriptions after reconnects.

## Subscribe to ticker updates

Install `gateio-api` and save this as `stream.ts`. It subscribes to public BTC_USDT Spot ticker updates without credentials.

<<< @/../examples/stream.ts

Run it on Node.js 24, or compile it with your TypeScript project:

```sh
node stream.ts
```

Leave it running for new prices, then press Ctrl+C to close the connection.

## Subscription acknowledgements and data

`subscribe(requests, wsKey)` returns `void`. Observe `response` for subscription acknowledgements and `exception` for failures. Inspect `error` in each response as well: subscription rejections can arrive on `response` rather than `exception`. Opening a socket or returning from `subscribe()` does not prove the exchange accepted the channel.

The `update` event carries channel messages. Check `channel` before reading `result`, whose shape depends on the channel. Pass an array to subscribe to multiple topics on the same connection. Use `unsubscribe()` with the same topic, payload and connection key when those updates are no longer needed.

Spot uses `spotV4`. For USDT-settled perpetual futures, use `perpFuturesUSDTV4` with the corresponding `futures.*` channel and payload. Do not send Spot channel names to a futures connection.

## Connection recovery

The SDK restores subscriptions automatically; you do not need to subscribe again after reconnecting. Mark cached data stale on `reconnect` or unexpected closure. The `reconnected` event signals an open socket, not fresh data or recovered history.

Wait for new prices before using a cached ticker. Rebuild incremental order books after gaps and [reconcile private account state](/guides/private-streams#recover-after-a-gap) through REST.

Call `closeAll()` at shutdown. Closing a connection does not cancel an order.

## Choose Gate.io Spot and futures WebSocket channels {#choose-streams}

Each subscription names a channel and supplies a payload. The complete service below uses these channels for Spot and USDT perpetual futures:

| Service channel | Spot | USDT perpetual futures | Payload |
| --- | --- | --- | --- |
| `tickers` | `spot.tickers` | `futures.tickers` | `['BTC_USDT']` |
| `book` | `spot.book_ticker` | `futures.book_ticker` | `['BTC_USDT']` |
| `depth` | `spot.order_book` | `futures.order_book` | `['BTC_USDT', '5', '100ms']` for Spot; `['BTC_USDT', '5', '0']` for futures |
| `trades` | `spot.trades` | `futures.trades` | `['BTC_USDT']` |
| `candles` | `spot.candlesticks` | `futures.candlesticks` | `['1m', 'BTC_USDT']` |

Futures updates usually contain arrays, while Spot updates usually contain a single object. The service converts both into the same structure. Spot sizes are amounts of the base currency. Futures sizes are numbers of contracts, and a negative futures trade size means a sell.

The depth channels send a fresh snapshot of the best five levels, so each message replaces the stored book. Gate.io also offers `spot.order_book_update` for incremental changes; maintaining that book requires a REST snapshot and consecutive update IDs.

## Stream several Gate.io markets from Node.js {#live-service}

Install [`gateio-api`](https://siebly.io/sdk/gate/javascript/tutorial) and save the [complete Gate.io WebSocket service](#complete-gateio-websocket-service) as `gateio-websocket-service.ts`. Use Node.js 24 or later.

```sh
npm install gateio-api
node gateio-websocket-service.ts --market both --symbols BTC_USDT,ETH_USDT --seconds 30
```

Every five seconds, the program prints the latest price, best bid and ask, and the number of stored trades and candles for each market. It keeps up to 100 trades and 200 candles per market. Select fewer channels to reduce traffic:

```sh
node gateio-websocket-service.ts --market futures --symbols BTC_USDT --channels tickers,book --seconds 60
node gateio-websocket-service.ts --market spot --symbols BTC_USDT --seconds 15 --unsubscribe-trades-after 5
```

The second command unsubscribes from trades after five seconds by passing the original topic, payload and connection key to `unsubscribe()`. Remove a subscription this way only if nothing else in your application needs it.

The service checks the `response` event for every subscription. At shutdown, it prints any subscription that was rejected or never confirmed and sets a nonzero exit code.

## Record Gate.io WebSocket data {#record-streams}

```sh
node gateio-websocket-service.ts --symbols BTC_USDT --seconds 60 --record gate-market.ndjson
```

The recording is a newline-delimited JSON file. Each line contains `receivedAt`, `market`, `symbol`, `channel` and the original public message in `data`. The program creates a new file and fails if that file already exists, protecting earlier recordings.

If more than 10 MiB is waiting to be written, the program drops further recording lines until the writer catches up and counts them in `droppedRecords`. Private account updates are never written to this public recording.

## Serve live Gate.io data to a browser {#live-dashboard}

```sh
node gateio-websocket-service.ts serve --port 8787 --seconds 0
```

Open `http://127.0.0.1:8787` to see the dashboard. The server listens only on `127.0.0.1` and provides three routes:

| Route | Content |
| --- | --- |
| `/` | HTML dashboard with Spot and futures prices |
| `/snapshot` | Current public market state as JSON |
| `/events` | Server-sent events, updated once per second |

A value of `--seconds 0` runs until you press Ctrl+C. The dashboard and both JSON endpoints contain only public data, even when private account monitoring is enabled. Add authentication and access controls before exposing the server through a reverse proxy.

## Recover Gate.io WebSocket data after reconnecting {#recover-streams}

On `reconnect`, the service marks that product's markets as stale and clears their stored books and quotes. It marks a market as live again when another update arrives. A market with no updates for 30 seconds is also reported as stale.

The service calls `getSpotCandles()` and `getFuturesCandles()` at startup and after a reconnection to load the latest 100 candles. Each recovery request loads candles for one market and symbol. Spot candle volume uses the base-currency amount; futures candle volume uses contracts.

Public trades missed during a disconnection are not backfilled by this service. Each stored trade is identified by its market and trade ID, which removes duplicate deliveries within the retained history.

## Monitor private Gate.io Spot account streams {#private-account-service}

Create a read-only API key for Spot account data. Enable a strict IP whitelist and grant only the permissions this service needs. Store the credentials in a private `.env` file on your server and add that file to `.gitignore`:

```dotenv
GATEIO_API_KEY=your-read-only-api-key
GATEIO_API_SECRET=your-api-secret
```

```sh
node --env-file=.env gateio-websocket-service.ts --private --market spot --symbols BTC_USDT --seconds 60 --account-output gate-account.json
```

The private stream uses a separate WebSocket client to subscribe to `spot.balances`, `spot.orders` and `spot.usertrades`. Once Gate.io confirms all three subscriptions, `GateAccountStream` reads balances, open and recently finished orders, and fills through REST. It buffers WebSocket updates during those reads and applies them afterwards.

After a reconnection, the service repeats this synchronisation. It deduplicates fills by pair and trade ID and prevents a late update from reopening a finished order. If a read fails, the account remains marked as stale and the service tries again after 15 seconds.

The account file is saved every five seconds and at shutdown, with permissions restricted to the file's owner. Keep it out of public directories and source control. This service only reads account data and does not place or cancel orders.

## Use Gate.io WebSockets on TestNet {#testnet-streams}

```sh
node gateio-websocket-service.ts --testnet --market spot --symbols BTC_USDT --seconds 15
```

TestNet supports Spot and USDT perpetual futures through the SDK's `useTestnet` option. Private TestNet streams need TestNet credentials. See [Gate.io TestNet](/guides/testing-environments).

## Gate.io WebSocket API frequently asked questions {#websocket-faq}

### Does Gate.io have a WebSocket API?

Yes. Gate.io provides WebSocket streams for Spot, futures and options. The gateio-api package manages connections and restores subscriptions after reconnections. Separate WebSocket API methods let you send requests over a WebSocket connection.

### Can I use the Gate.io WebSocket API without an API key?

Yes. Tickers, best bid and ask prices, order books, public trades and candles are public. Account balances, orders and fills require signed subscriptions.

### Can one Gate.io WebSocket client stream Spot and futures?

Yes. Create one WebsocketClient and pass spotV4 for Spot subscriptions or perpFuturesUSDTV4 for USDT perpetual futures. The SDK opens a separate connection for each product.

### How do I connect to the Gate.io TestNet WebSocket?

Set useTestnet to true on WebsocketClient and on any RestClient used for recovery. The complete service on this page enables TestNet with --testnet.

### Why do I receive no Gate.io WebSocket updates after reconnecting?

Wait for new market messages and check the subscription acknowledgements. The SDK restores subscriptions automatically, but it does not replay missed messages. Use REST to recover candle history and account state.

## Complete Gate.io WebSocket service program {#complete-gateio-websocket-service}

<<< @/../examples/gateio-websocket-service.ts

[Private account updates](/guides/private-streams) · [WebsocketClient reference](/api/classes/WebsocketClient)

## WebSocket guides for multiple data streams

- [Stream live crypto prices over WebSocket](https://docs.siebly.com/hyperliquid/guides/crypto-websocket-api.html)
- [Read and record crypto trades](https://docs.siebly.com/hyperliquid/guides/crypto-trades-api.html)
- [Build live crypto candlestick charts](https://docs.siebly.com/hyperliquid/guides/crypto-ohlcv-api.html)
- [Gate.io SDK overview on Siebly.com](https://siebly.com/sdk/gateio/)
- [Binance WebSocket streams](https://docs.siebly.com/binance/guides/websockets.html)
