---
title: "Hyperliquid WebSocket API in TypeScript & JavaScript"
titleTemplate: ":title | Siebly Docs"
description: "Use the Hyperliquid WebSocket API in TypeScript and JavaScript with @siebly/hyperliquid-api. Stream live prices, order books, trades, candles, Spot and HIP-3 markets, and account updates with automatic reconnects."
faq:
  - q: "Does Hyperliquid have a WebSocket API?"
    a: "Yes. Hyperliquid streams market data and account updates over WebSocket and accepts request and response calls on WebSocket. The @siebly/hyperliquid-api SDK provides WebsocketClient for subscriptions and WebsocketAPIClient for requests."
  - q: "Do I need an API key for the Hyperliquid WebSocket API?"
    a: "No. Market data is public, and account subscriptions need only the public account address. An approved API wallet is required to sign trading actions."
  - q: "Can one Hyperliquid WebSocket connection stream multiple markets?"
    a: "Yes. WebsocketClient shares a public connection across public topics. Pass several subscriptions to subscribe(), or add and remove markets while the connection is open."
  - q: "What happens when the Hyperliquid WebSocket disconnects?"
    a: "The SDK reconnects automatically and restores cached subscriptions. Reload candles and reconcile account fills over REST if you need data missed during the disconnection."
  - q: "How do I connect to the Hyperliquid Testnet WebSocket?"
    a: "Create the client with new WebsocketClient({ testnet: true }). Use Testnet market names and account addresses."
---

# Hyperliquid WebSocket streams in the SDK {#websocket-subscriptions}

[`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) connects your TypeScript or JavaScript application to the Hyperliquid WebSocket API, which sends live market and account data as it changes. Subscribe with typed objects while the SDK manages heartbeats, reconnection and resubscription. Start with a single price stream below, or build the [multi-market WebSocket service](#multi-market-service) and [account monitor](#complete-account-stream).

The SDK provides two WebSocket clients. Use `WebsocketClient` to subscribe to updates, or `WebsocketAPIClient` to await individual request responses.

## Subscribe to mid prices

Register listeners before subscribing. Save this example as `stream.mjs` and run `node stream.mjs`. It runs for 30 seconds, then closes the connection. Ctrl+C or `SIGTERM` runs the same cleanup.

<<< @/../examples/stream.ts

The `message` event carries subscription data. For the `allMids` channel, `event.data.mids` maps coin names to price strings. Inspect `channel` to narrow the event's `data` type.

Example payload fields; the full event also includes connection context:

```json
{
  "channel": "allMids",
  "data": { "mids": { "BTC": "65000.5", "ETH": "2500.2" } }
}
```

`subscribe()` resolves after sending locally. Subscription acknowledgements and WebSocket POST responses arrive through `response`; protocol and connection failures arrive through `exception`.

[Subscription types](/api/type-aliases/WebsocketSubscription) · [Event map](/api/interfaces/WebsocketClientEventMap)

## Stream the order book (l2Book) {#order-book}

Subscribe to `l2Book` to stream an order book for one coin. Save this example as `stream-l2book.mjs` and run `node stream-l2book.mjs`. It prints the best bid, best ask and spread from each update for 30 seconds, then closes the connection.

<<< @/../examples/stream-l2book.ts

The default `l2Book` subscription sends full snapshots of up to 20 levels per side. The separate faster `l2` feed can send diffs. Replace your local book with `event.data.levels` on every `l2Book` message. `levels[0]` holds bids from best to worst and `levels[1]` holds asks from best to worst. Each level has `px` (price) and `sz` (size) as strings, and `n` (number of orders) as a number. After a reconnect the client resubscribes and the next message is a fresh snapshot, so no extra recovery step is needed.

Set `nSigFigs` (2 to 5) to aggregate price levels, for example `{ type: 'l2Book', coin: 'BTC', nSigFigs: 4 }`. `mantissa` (1, 2 or 5) is accepted only when `nSigFigs` is 5. For only the top of the book, subscribe to `bbo` instead. For a one-off read without a stream, use [`getOrderBook()`](/guides/market-data#l2-order-book).

## Build a multi-market Hyperliquid WebSocket service {#multi-market-service}

The following service combines prices, best bids and asks, order books, trades, candles, funding and open interest for several markets on one public WebSocket connection. It resolves perpetual, Spot and HIP-3 names with `resolveAsset()`, serves the latest state as local JSON and Server-Sent Events, and can record every update to a JSON Lines file.

Use Node.js 24 or later and install the SDK:

```sh
mkdir hyperliquid-websocket
cd hyperliquid-websocket
npm init -y
npm pkg set type=module
npm install @siebly/hyperliquid-api
```

Save the [complete service program](#complete-websocket-service) as `hyperliquid-websocket-feed.ts`, then run:

```sh
node hyperliquid-websocket-feed.ts --markets 'BTC,ETH,HYPE/USDC,xyz:XYZ100' --interval 1m --record hyperliquid.jsonl
```

The service listens only on `127.0.0.1:8787` and runs until you press Ctrl+C. Add `--seconds 30` to stop automatically, or `--testnet` to use Hyperliquid Testnet. Mainnet and Testnet can list different markets, so choose markets that exist on the network you use.

| Option | Default | Purpose |
| --- | --- | --- |
| `--markets` | `BTC,ETH,HYPE/USDC` | Comma-separated perpetual coins, Spot pairs or HIP-3 markets, up to 20 |
| `--interval` | `1m` | Candle interval: `1m`, `5m`, `15m`, `1h`, `4h` or `1d` |
| `--port` | `8787` | Local HTTP port |
| `--seconds` | `0` | Run time in seconds; 0 runs until stopped |
| `--record` | None | Append received updates to this JSON Lines file |
| `--testnet` | Off | Connect to Testnet |

While the service runs in an interactive terminal, type `add SOL`, `remove ETH`, `list` or `quit` and press Enter. Removing a market unsubscribes all five of its topics.

### Choose a Hyperliquid WebSocket subscription {#subscription-channels}

| Subscription | Data received |
| --- | --- |
| `fastAssetCtxs` | Mark and mid prices across markets. Merge each update into your cache because later messages contain only changes. A `midPx` of `null` means there is no midpoint. |
| `bbo` | Best bid and best ask. Either side can be `null`. |
| `l2Book` | Full order book snapshots, 20 levels per side by default. Set `fast: true` for five levels with lower latency. |
| `l2` | Incremental order book updates. Use `l2Book` if you want complete snapshots. |
| `trades` | Batches of public trades. Side `B` is a buyer taking liquidity and side `A` is a seller taking liquidity. |
| `candle` | The current candle for an interval. Replace the stored candle with the same open time `t` when an update arrives. |
| `activeAssetCtx` | Market statistics, including funding and open interest for perpetuals. Spot updates arrive on `activeSpotAssetCtx`. |
| `assetCtxs`, `spotAssetCtxs`, `allDexsAssetCtxs` | Market statistics for a perpetual DEX, all Spot markets or every perpetual DEX. |

The basic example above uses `allMids`, which Hyperliquid has deprecated in favour of `fastAssetCtxs`. Use `fastAssetCtxs` for new integrations that need prices for many markets.

### Read prices, candles and trades from the service {#service-endpoints}

```sh
curl http://127.0.0.1:8787/markets
curl 'http://127.0.0.1:8787/prices?coins=BTC,HYPE/USDC'
curl 'http://127.0.0.1:8787/market?coin=BTC'
curl http://127.0.0.1:8787/health
curl -N http://127.0.0.1:8787/events
```

`/market` returns the latest order book, up to 100 recent trades and up to 200 candles. `/prices` without a query returns every price received from `fastAssetCtxs`. Each market summary has a `stale` flag that becomes true while reconnecting or when that market has sent no update for 30 seconds. Quiet Spot and HIP-3 markets can naturally go longer without an update, so compare the flag with `/health`.

The service subscribes before loading candle history over REST. It stores candles by open time and keeps any streamed candle received while the REST request was in flight. After a reconnect, it reloads candle history to fill gaps. Trades are deduplicated by coin, timestamp and trade ID. The buy and sell volumes include the initial batch of trades and every unique trade received afterwards. The deduplication cache keeps the most recent 5,000 trade identifiers per market.

A candle update does not necessarily mean that the candle has closed. Compare the current time with the candle's close time `T`, or wait for a later candle, before using it in a [trading bot](/guides/trading-bot).

### Send Hyperliquid WebSocket data to a browser {#browser-events}

Keep the exchange connection in one server process and let browsers read the local event stream. Each new browser connection receives an immediate `snapshot`, followed by `markets` at most once per second and a periodic `status` event.

```js
const events = new EventSource('http://127.0.0.1:8787/events');

function render(event) {
  const data = JSON.parse(event.data);
  const markets = Array.isArray(data) ? data : data.markets;
  console.table(markets);
}

events.addEventListener('snapshot', render);
events.addEventListener('markets', render);
events.addEventListener('status', (event) => {
  console.log('Stream status:', JSON.parse(event.data));
});
```

Serve this browser code from the same origin, or proxy `/events` through your application's server, because the example does not enable cross-origin requests. If you expose the service beyond your computer, add authentication and access controls at your reverse proxy.

## Stream a complete Hyperliquid account over WebSocket {#complete-account-stream}

Save the [account monitoring program](#complete-account-program) as `hyperliquid-websocket-account.ts`. It tracks perpetual positions across the main DEX and HIP-3 DEXs, Spot balances, open orders on the main DEX, order updates, fills, funding payments and liquidation events. It needs only a public address. If you pass an API wallet address, it resolves the master account first.

```sh
node hyperliquid-websocket-account.ts 0x1111111111111111111111111111111111111111 --seconds 60 --output account.json
```

Replace the example address with the account you want to monitor. The program replaces `account.json` as data changes and saves a final snapshot when it stops. The final file is marked `stale: true` because it is no longer receiving updates.

| Account subscription | State maintained by the program |
| --- | --- |
| `allDexsClearinghouseState` | Perpetual account values and positions on every DEX |
| `spotState` | Spot balances and amounts on hold |
| `openOrders` | Current open orders on the main DEX; add a `dex` to subscribe to a HIP-3 DEX |
| `orderUpdates` | Changes to individual orders, including their status |
| `userFills` | Fills, deduplicated by coin, timestamp and trade ID |
| `userFundings` | Funding payments |
| `userEvents` | Several account event types, delivered on the `user` channel, including liquidations |

The program subscribes first and then reads REST data, keeping streamed updates that arrived during those requests. It retrieves up to 24 hours of fills and repeats reconciliation after reconnection. Fills are requested without time aggregation on both interfaces so their identifiers match. If the account has more fills than the five-page limit retrieves, or reconciliation fails, `fillsComplete` is `false`.

Treat saved account files as private. The monitor does not sign or send orders. If you extend it to place orders, use a dedicated, expiring [API wallet](/guides/api-key) with minimum permissions, apply strict IP whitelists on servers wherever supported, and disable withdrawals. Keep the private key in environment variables or a secrets manager.

## Make a request over WebSocket

`WebsocketAPIClient` inherits the REST client's methods and sends requests through Hyperliquid's WebSocket POST protocol. Close the client when the work is finished.

<!--@include: @/.vitepress/shared/clients/awaitable-websocket.md-->

<<< @/../examples/ws-request.ts

[WebsocketAPIClient reference](/api/classes/WebsocketAPIClient)

## Reconnection

The client reconnects after unexpected disconnects by default and restores cached subscriptions. It exposes `reconnecting`, `reconnected` and `exception` events. Set `autoReconnect: false` to disable automatic reconnection.

After an account-stream gap, [reload affected state](/guides/production#recover-after-a-disconnect) before applying incremental updates. If updates do not arrive, see [Troubleshooting](/guides/troubleshooting#websocket-subscriptions).

To reuse one connection for several Hyperliquid requests, see the [persistent Hyperliquid WebSocket session](/guides/websocket-api#persistent-session).

## Unsubscribe and close

Call [`unsubscribe()`](/api/classes/WebsocketClient#unsubscribe) with the original subscription object to remove a topic, including its cached subscription while disconnected. Removing an event listener leaves the subscription active.

Call `closeAll()` to close connections and cancel queued reconnects. Clear timers and process listeners as shown in the example.

## Limits and heartbeats {#limits}

Hyperliquid allows 10 open WebSocket connections, 30 new connections per minute and 1000 subscriptions per IP address. `WebsocketClient` keeps public topics on one shared connection and opens an extra connection per account only for `orderUpdates`, `userEvents` and `notification`. See [WebSocket limits](/guides/rate-limits#websocket-limits) for the full table.

The server closes a connection that receives nothing for 60 seconds. The client sends a ping every 10 seconds by default, so quiet streams stay open. See [Heartbeats](/guides/rate-limits#heartbeats) before changing `pingInterval` or `pongTimeout`.

## Asset names

Stream subscriptions use native coin names. Resolve a readable alias with `nameToCoin()` before subscribing when needed.

See [Use a proxy](/guides/proxies) for Node.js proxy configuration, and the [Siebly Hyperliquid tutorial](https://siebly.io/sdk/hyperliquid/javascript/tutorial) for more account-stream and recovery examples.

## More WebSocket examples {#more-examples}

The [Hyperliquid JavaScript SDK guide](/guides/hyperliquid-javascript-sdk#dashboard) serves live prices, order books and trades to a browser from a plain JavaScript Node.js server.

Runnable Node.js examples on Siebly.io:

- [Public streams](https://siebly.io/examples/Hyperliquid/Websocket/ws-public)
- [Account streams](https://siebly.io/examples/Hyperliquid/Websocket/ws-private)
- [WebSocket API client](https://siebly.io/examples/Hyperliquid/Websocket/WS-API/ws-api-client)

## WebSocket guides for multiple data streams

- [Stream live crypto prices over WebSocket](/guides/crypto-websocket-api)
- [Read and record crypto trades](/guides/crypto-trades-api)
- [Build live crypto candlestick charts](/guides/crypto-ohlcv-api)

## Complete Hyperliquid WebSocket service program {#complete-websocket-service}

<<< @/../examples/hyperliquid-websocket-feed.ts

## Complete Hyperliquid account stream program {#complete-account-program}

<<< @/../examples/hyperliquid-websocket-account.ts

## Hyperliquid WebSocket API frequently asked questions {#websocket-faq}

### Does Hyperliquid have a WebSocket API?

Yes. Hyperliquid streams market data and account updates over WebSocket and accepts request and response calls on WebSocket. The @siebly/hyperliquid-api SDK provides WebsocketClient for subscriptions and WebsocketAPIClient for requests.

### Do I need an API key for the Hyperliquid WebSocket API?

No. Market data is public, and account subscriptions need only the public account address. An approved API wallet is required to sign trading actions.

### Can one Hyperliquid WebSocket connection stream multiple markets?

Yes. WebsocketClient shares a public connection across public topics. Pass several subscriptions to subscribe(), or add and remove markets while the connection is open.

### What happens when the Hyperliquid WebSocket disconnects?

The SDK reconnects automatically and restores cached subscriptions. Reload candles and reconcile account fills over REST if you need data missed during the disconnection.

### How do I connect to the Hyperliquid Testnet WebSocket?

Create the client with new WebsocketClient({ testnet: true }). Use Testnet market names and account addresses.

## WebSocket streams on other crypto exchanges {#other-exchanges}

The [crypto WebSocket API guide](/guides/crypto-websocket-api) streams live prices from all 10 active Siebly SDKs. Explore the SDKs on [Siebly.io](https://siebly.io/) and [Siebly.com](https://siebly.com/).

| Exchange | SDK |
| --- | --- |
| Hyperliquid | [`@siebly/hyperliquid-api`](https://docs.siebly.com/hyperliquid/guides/websockets.html) |
| Binance | [`binance`](https://docs.siebly.com/binance/guides/websockets.html) |
| Bybit | [`bybit-api`](https://docs.siebly.com/bybit/guides/websockets.html) |
| OKX | [`okx-api`](https://docs.siebly.com/okx/guides/websockets.html) |
| Bitget | [`bitget-api`](https://docs.siebly.com/bitget/guides/websockets.html) |
| KuCoin | [`kucoin-api`](https://docs.siebly.com/kucoin/guides/websockets.html) |
| Gate.io | [`gateio-api`](https://docs.siebly.com/gateio/guides/websockets.html) |
| Coinbase | [`coinbase-api`](https://docs.siebly.com/coinbase/guides/websockets.html) |
| Kraken | [`@siebly/kraken-api`](https://docs.siebly.com/kraken/guides/websockets.html) |
| HTX | [`@siebly/htx-api`](https://docs.siebly.com/htx/guides/websockets.html) |

For REST and WebSocket code in both languages, see the [Hyperliquid TypeScript and JavaScript SDK](https://docs.siebly.com/hyperliquid/#hyperliquid-monitor-stream).
