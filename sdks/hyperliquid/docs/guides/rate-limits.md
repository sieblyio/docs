---
title: "Hyperliquid API rate limits: request queue, caching and HTTP 429 retries"
description: "Hyperliquid API rate limits for REST, WebSockets and signed actions. Build a TypeScript request limiter with weighted budgets, cached reads, retries and account allowance checks."
faq:
  - q: "What is the Hyperliquid API rate limit?"
    a: "Each IP address can use 1200 REST weight per minute. Signed actions are also limited by the trading account's cumulative allowance."
  - q: "Does the Hyperliquid SDK automatically retry rate-limited requests?"
    a: "The SDK does not automatically retry HTTP requests. The rate limiter program retries selected failures for read-only info requests."
  - q: "Do Hyperliquid info requests use the account action limit?"
    a: "No. The address-based limit applies to signed actions such as placing and cancelling orders."
  - q: "Can I use this rate limiter without an API wallet?"
    a: "Yes. Every command reads public data. The account command needs only the public address of the trading account."
---

# Hyperliquid API rate limits and heartbeats {#rate-limits-and-heartbeats}

Hyperliquid limits traffic per IP address and signed actions per account address. The [rate limiter program](#rate-limiter-program) below queues requests within a weight budget and caches repeated market data reads. This page lists the limits that affect a Node.js integration and shows how the SDK fits within them. The numbers come from [Hyperliquid's rate limit documentation](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/rate-limits-and-user-limits); check it before setting hard budgets.

## REST request weights {#rest-weights}

REST requests from one IP share a weight budget of 1200 per minute.

| Request | Weight |
| --- | --- |
| Exchange actions (orders, cancels, transfers) | 1, plus 1 per 40 items in a batch |
| `l2Book`, `allMids`, `clearinghouseState`, `orderStatus`, `spotClearinghouseState`, `exchangeStatus` | 2 |
| `userRole` | 60 |
| Other info requests | 20 |
| `userFills`, `userFillsByTime`, `historicalOrders`, `recentTrades`, `fundingHistory`, `userFunding` and other history requests | 20, plus extra weight per 20 items returned |
| `candleSnapshot` | 20, plus extra weight per 60 candles returned |

At weight 20, about 60 requests per minute exhaust the budget. Polling `getPerpAccountSummary()`, `getOrderBook()` or `getAllMids()` costs weight 2 each, so prefer those for frequent checks, and use WebSocket subscriptions for anything that changes continuously.

Workers behind one IP share the budget. Limit concurrency across them, not only inside one process.

## WebSocket limits {#websocket-limits}

| Limit (per IP) | Value |
| --- | --- |
| Open WebSocket connections | 10 |
| New connections per minute | 30 |
| Subscriptions | 1000 |
| Unique users across user-specific subscriptions | 10 |
| Messages sent to Hyperliquid per minute | 2000 |
| In-flight WebSocket POST requests | 100 |

`WebsocketClient` places public topics and most account topics (`userFills`, `clearinghouseState`, `openOrders` and similar) on one shared connection. `orderUpdates`, `userEvents` and `notification` messages do not say which account they belong to, so the SDK opens one connection per account for those topics. Subscribing to `allMids`, `l2Book`, `userFills` for two accounts and `orderUpdates` for the same two accounts therefore opens three connections: `public`, `user:<first address>` and `user:<second address>`.

Leave room under the 10-connection limit for reconnects and for any other process on the same IP. Watching more than about eight accounts for `orderUpdates` from one IP needs another IP or a different design.

`WebsocketAPIClient` uses its own connection. Its requests count towards the message and in-flight limits above, not the REST weight budget.

## Heartbeats {#heartbeats}

Hyperliquid closes a connection that has received nothing from the server for 60 seconds. A quiet account stream is enough to trigger it: in a test on 27 November 2026, a raw `ws` connection subscribed only to `userEvents` for an inactive address was closed with code 1006 after 61.8 seconds. Clients keep the connection open by sending `{ "method": "ping" }`, which the server answers with `{ "channel": "pong" }`.

`WebsocketClient` sends that ping every 10 seconds by default and reconnects if the pong does not arrive within the `pongTimeout`. The same quiet subscription through the SDK stayed open for the full 120 second test with no `reconnecting` event. Change the timing with `pingInterval` and `pongTimeout` in [`WebsocketClientOptions`](/api/interfaces/WebsocketClientOptions). Setting `pingInterval: 0` disables the heartbeat, which brings back the 60 second disconnect on quiet streams.

## Address-based action limits {#address-limits}

Signed actions are also limited per account address. Subaccounts count as separate users. Info requests are not counted here.

- Each address starts with 10,000 actions, and gains one more for every 1 USDC traded.
- Once the cap is reached, the address can send one action every 10 seconds.
- Cancels have a higher cap, so open orders can still be cancelled when the address is limited.
- A batched order or cancel is one request for the IP budget but counts once per order for the address limit.

Check the current position with `getUserRateLimit()`. Query the trading account (master or subaccount), not the API wallet. Set `HYPERLIQUID_ACCOUNT_ADDRESS`, save the example as `rate-limit.mts` and run `node --env-file=.env rate-limit.mts` with Node.js 24.

<<< @/../examples/rate-limit.ts

`nRequestsUsed` already excludes actions reserved with `reserveRequestWeight`, and `nRequestsSurplus` is reserved capacity not yet used, so the remaining allowance is `nRequestsCap - nRequestsUsed + nRequestsSurplus`.

[getUserRateLimit reference](/api/classes/RestClient#getuserratelimit)

## When a limit is hit {#when-limited}

- Slow down and retry reads with increasing delays and jitter. See [Timeouts and retries](/guides/production#timeouts-and-retries).
- Do not resend cancels whose results were already returned. During congestion Hyperliquid also limits each address to a share of block space, and batching orders or cancels uses less of it than sending them one by one.
- Move repeated reads to WebSocket subscriptions and keep REST for start-up, explicit lookups and [recovery after a disconnect](/guides/production#recover-after-a-disconnect).

## Queue Hyperliquid API requests by weight {#rate-limiter-program}

Create a project and install the [Hyperliquid SDK from Siebly](https://siebly.io/sdk/hyperliquid/javascript). Use Node.js 24.

```sh
mkdir hyperliquid-rate-limits
cd hyperliquid-rate-limits
npm install @siebly/hyperliquid-api
```

Save the [complete rate limiter program](#complete-rate-limiter-program) as `hyperliquid-rate-limiter.mts`. The default command reads mid prices, order books, 72 hourly candles and 24 hours of funding history:

```sh
node hyperliquid-rate-limiter.mts snapshot BTC,ETH,SOL
node hyperliquid-rate-limiter.mts snapshot BTC --testnet
```

The program passes `WeightedLimiter.fetch` to the SDK's `customFetchFn` option. This counts every REST request made by that client, including the metadata requests the SDK sends when it resolves a coin name. Requests are sent one at a time in a first-in, first-out queue.

| Setting | Default in this program |
| --- | --- |
| Weight budget | 800 per minute, leaving 400 for other processes on the same IP |
| Retries | Up to 3 after the initial request |
| Price and order book cache | 2 seconds |
| Candle and funding cache | 60 seconds |
| SDK timeout | 180 seconds, including time spent waiting in the queue |

Before a candle or history request, the limiter reserves room for the response. For candles, it estimates the number of bars from the requested interval and time range. For other history requests, it reserves an additional 100 weight. When the response arrives, the reservation is replaced with the weight calculated from the number of returned items. The program divides the returned item count by 20 for history records or 60 for candles, rounding down. If a response exceeds the reservation, the program records the actual amount and logs a warning.

Each charge expires 60 seconds after its request finishes.

## Cache Hyperliquid prices, order books and history {#cache-reads}

The snapshot command starts its calls with `Promise.all()`, but the transport queue still limits the requests sent to Hyperliquid. All coins share one call to `getAllMids()`. Concurrent callers requesting the same data receive the same pending promise, and a successful result remains cached for the configured time. Failed reads are removed from the cache immediately.

Import the reader into another module in the same project:

```ts
import { createReader } from './hyperliquid-rate-limiter.mts';

const reader = createReader(false, { budget: 600 });

const [first, second, book] = await Promise.all([
  reader.prices(),
  reader.prices(),
  reader.book('BTC'),
]);

console.log(first.BTC, second.ETH, book.levels[0][0]?.px);
console.log(reader.limiter.stats()); // requests, retries and weight
```

Keep one reader per process and network. Its cache is separate from any other `createReader()` instance. The returned cached objects are shared between callers, so copy them before changing their contents.

## Handle Hyperliquid HTTP 429 errors {#http-429}

The limiter retries read-only info requests after HTTP 429, 502, 503 or 504, and after network failures or network timeouts. The delay starts at about one second and doubles on each retry, up to eight seconds, with added jitter. If the server sends `Retry-After`, the queue also waits for that period.

Signed exchange actions are never retried by this program. If an order times out, [check the order's outcome](/guides/production#check-an-order-after-a-timeout) before sending another one. The SDK timeout of 180 seconds covers the whole queued call, including retries; each default network request has its own 20 second timeout.

## Check the remaining Hyperliquid action allowance {#check-action-allowance}

```sh
node hyperliquid-rate-limiter.mts account 0xYOUR_TRADING_ACCOUNT 10
```

This read checks whether the account has enough allowance for 10 planned actions. A negative `remaining` value means the address has already used more actions than its reported cap. The `cancellationCap` field is the separate cumulative cap for cancellations. The check is a snapshot: other applications using the same account can consume actions immediately afterwards.

A Hyperliquid account can start with up to 1000 open orders. That limit increases by one for every 5 million USDC traded, up to 5000 open orders.

## Replace price polling with a Hyperliquid WebSocket {#stream-prices}

```sh
node hyperliquid-rate-limiter.mts stream BTC,ETH,SOL 10
node hyperliquid-rate-limiter.mts stream BTC,ETH 10 --testnet
```

The last number is the duration in seconds. One `allMids` subscription receives all of the requested coins, prints the latest prices and closes the connection. Polling `getAllMids()` once per second uses 120 weight per minute.

## Share a Hyperliquid rate limit across processes {#multiple-processes}

The limiter tracks one process. If a web server and two background workers run on the same machine, divide the 1200 per minute budget between them, for example 300 each, and keep 300 unused. You can instead send all REST reads through one shared service that owns a single limiter.

## Hyperliquid API rate limit questions {#rate-limit-faq}

### What is the Hyperliquid API rate limit?

Each IP address can use 1200 REST weight per minute. Signed actions are also limited by the trading account's cumulative allowance.

### Does the Hyperliquid SDK automatically retry rate-limited requests?

The SDK does not automatically retry HTTP requests. The rate limiter program retries selected failures for read-only info requests.

### Do Hyperliquid info requests use the account action limit?

No. The address-based limit applies to signed actions such as placing and cancelling orders.

### Can I use this rate limiter without an API wallet?

Yes. Every command reads public data. The account command needs only the public address of the trading account.

## Complete rate limiter program {#complete-rate-limiter-program}

<<< @/../examples/hyperliquid-rate-limiter.ts

## Further reading

- [Production usage](/guides/production)
- [Crypto API rate limits for 10 exchanges](/guides/crypto-api-rate-limits)
- [Public streams (WebSocket)](/guides/websockets)
- [Troubleshooting](/guides/troubleshooting)
- [Hyperliquid integration tutorial on Siebly.io](https://siebly.io/sdk/hyperliquid/javascript/tutorial)
- [Siebly SDKs for other crypto exchanges](https://siebly.com/)
