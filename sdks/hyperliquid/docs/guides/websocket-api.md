---
title: "Hyperliquid WebSocket API requests in TypeScript and Node.js"
description: "Send Hyperliquid WebSocket API requests with the TypeScript SDK. Read markets and accounts, combine snapshots with live streams, and place and cancel Testnet orders."
---

# Hyperliquid WebSocket API requests in TypeScript and Node.js {#websocket-api-requests}

The [@siebly/hyperliquid-api](https://www.npmjs.com/package/@siebly/hyperliquid-api) Hyperliquid TypeScript SDK from [Siebly](https://siebly.io/) provides `WebsocketAPIClient`. This client extends `RestClient` and sends the same methods through Hyperliquid's WebSocket POST protocol. Public queries do not require a signer; exchange actions still require the [appropriate signer](/guides/authentication).

<!--@include: @/.vitepress/shared/clients/awaitable-websocket.md-->

## Make a request

<<< @/../examples/ws-request.ts

The first request opens the connection. Close the client when finished.

## Choose between Hyperliquid REST and WebSocket requests {#choose-client}

| Client | Use it for | Result |
| --- | --- | --- |
| `RestClient` | An occasional request or a short script | One response per HTTPS request |
| `WebsocketAPIClient` | Repeated requests from a running application | One response per request over a persistent WebSocket |
| `WebsocketClient` | Continuous prices, trades, order books or account events | Messages delivered to event listeners |

Hyperliquid's [WebSocket API](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/websocket) supports subscriptions and requests. `WebsocketAPIClient` sends read queries as `info` requests and signed trading actions as `action` requests. The SDK assigns each request an ID and resolves the promise when the matching response arrives. You can use the same method names and exported request types as `RestClient`. The SDK may still use REST to resolve some market names and load metadata.

## Send several Hyperliquid WebSocket requests together {#concurrent-requests}

Create one client and reuse it. Save this as `prices.mts` after installing `@siebly/hyperliquid-api`:

```ts
import { WebsocketAPIClient } from '@siebly/hyperliquid-api';

const client = new WebsocketAPIClient();
client.on('exception', (event) => console.error('WebSocket exception', event.wsKey));

try {
  await client.connect();
  const [mids, book, trades] = await Promise.all([
    client.getAllMids(),
    client.getOrderBook({ coin: 'BTC' }),
    client.getRecentTrades({ coin: 'BTC' }),
  ]);
  console.log({
    mid: mids.BTC,
    bid: book.levels[0][0]?.px,
    ask: book.levels[1][0]?.px,
    trades: trades.length,
  });
} finally {
  client.close();
}
```

Run `node prices.mts` with Node.js 24 or later. The three requests run concurrently and return their usual SDK types. When individual markets can fail independently, use `Promise.allSettled()` or catch each market's error so the other results remain available.

## Requests and subscriptions

A request returns one result. Use [public streams](/guides/websockets) for continuous market data and [account updates](/guides/private-streams) to follow account and order changes. Request responses do not replace these subscriptions.

Use the [account access guide](/guides/authentication) to distinguish unsigned account reads from signed trading actions. For order submissions, keep account updates connected and follow the [order management workflow](/guides/orders).

## Recover an uncertain outcome

The complete program sets `requestTimeoutMs` to control how long a request can take. If a read fails with `HyperliquidWebSocketError`, it waits one second and tries that read once more. Avoid retrying repeatedly when the exchange is limiting requests; see [Hyperliquid rate limits](/guides/rate-limits).

A connection can fail after an exchange processes a request but before the response arrives. Follow [account updates](/guides/private-streams) and [reconcile uncertain outcomes](/guides/production#check-an-order-after-a-timeout) before retrying an order.

## Build a persistent Hyperliquid WebSocket session {#persistent-session}

The [complete program](#complete-hyperliquid-websocket-requests) keeps one connection open while you enter commands. Install the SDK and save the program as `hyperliquid-websocket-requests.mts`:

```sh
npm install @siebly/hyperliquid-api
node hyperliquid-websocket-requests.mts session
```

Enter commands such as these, then enter `quit`:

```text
snapshot BTC,ETH,HYPE/USDC,xyz:AAPL
candles BTC 1h 24
watch BTC 10
preview BTC buy 40000 0.001
quit
```

You can also pass a command directly to the program:

```sh
node hyperliquid-websocket-requests.mts snapshot BTC,ETH
node hyperliquid-websocket-requests.mts --testnet snapshot BTC,ETH
node hyperliquid-websocket-requests.mts --timeout 15000 candles ETH 5m 12
```

Put start options before the command. Results are JSON on standard output, and connection logs go to standard error.

### Read perpetual, Spot and HIP-3 markets {#market-requests}

`snapshot` returns the mid price, best bid and ask, spread, latest trade and latest hourly candle for up to ten markets. It reads two markets at a time. Use `BTC` for a main perpetual, `HYPE/USDC` for a Spot pair and `xyz:AAPL` for a [HIP-3 market](/guides/hyperliquid-hip3-api). The program resolves friendly Spot names with `nameToCoin()` and passes the DEX name when requesting HIP-3 prices.

If one market fails, its entry contains an `error` and the other markets still return data. A command exits with a non-zero status if any market fails.

`candles` accepts a market, an interval and a count from 1 to 500. It marks each candle as closed or open. Hyperliquid retains only the most recent 5,000 candles for each market and interval; use the [Hyperliquid Historical Data API guide](/guides/hyperliquid-historical-data-api) to save data for later use.

### Read a Hyperliquid account over WebSocket {#account-requests}

```sh
node hyperliquid-websocket-requests.mts account YOUR_PUBLIC_ACCOUNT_ADDRESS
node hyperliquid-websocket-requests.mts account YOUR_PUBLIC_ACCOUNT_ADDRESS xyz
```

Replace `YOUR_PUBLIC_ACCOUNT_ADDRESS` with the public address of the trading account. This command reads perpetual positions, Spot balances, open orders, recent fills, the account mode and request limits without a private key. For a unified account or portfolio margin account, use the Spot balances to assess the trading account balance. See the [Hyperliquid Wallet API guide](/guides/hyperliquid-wallet-api).

### Combine an initial request with live updates {#snapshot-and-stream}

```sh
node hyperliquid-websocket-requests.mts watch BTC 10
```

`watch` first requests a price, then subscribes to `allMids` through `client.getWSClient()`. It prints changed prices, unsubscribes after the chosen number of seconds and requests a final snapshot. Subscriptions use the public stream connection; requests use the API connection. Closing `WebsocketAPIClient` closes both.

Register message listeners before subscribing. After a subscription reconnects, request a fresh snapshot if your application stored values that may have changed during the interruption.

## Place and cancel Hyperliquid Testnet orders over WebSocket {#testnet-orders}

The `preview` command only displays the order. The `place` and `cancel` commands require `--testnet` and never send orders to mainnet.

Use a [Hyperliquid API wallet](/guides/api-key) approved for your Testnet account, with only the minimum permissions needed. Keep its key on your server. Where you use API keys, apply strict IP whitelists. Set the variables in a local `.env` file and keep that file out of version control:

```sh
node --env-file=.env hyperliquid-websocket-requests.mts --testnet place BTC buy 40000 0.001 order.json
node hyperliquid-websocket-requests.mts --testnet status YOUR_PUBLIC_ACCOUNT_ADDRESS YOUR_CLIENT_ORDER_ID
node --env-file=.env hyperliquid-websocket-requests.mts --testnet cancel BTC YOUR_CLIENT_ORDER_ID
```

The signed commands read `HYPERLIQUID_ACCOUNT_ADDRESS` and `HYPERLIQUID_API_WALLET_KEY`. The example price and size are illustrative. Check current Testnet prices and the [Hyperliquid order rules](/guides/orders) before submitting.

The program creates a random client order ID and saves it to a new `order.json` file before sending the order. It refuses to overwrite an existing record. Use the saved ID with `status` or `cancel`; you do not need the exchange order ID. The order is post-only, so Hyperliquid rejects it if it would execute immediately.

An accepted transport response can still contain an individual order error. The program checks both the response status and the first order status before reporting a resting or filled order.

## Hyperliquid WebSocket API frequently asked questions {#websocket-api-faq}

### Can I send Hyperliquid API requests over WebSocket?

Yes. Use `WebsocketAPIClient` from `@siebly/hyperliquid-api` to send Hyperliquid info queries and signed actions through WebSocket requests. Its methods return promises, including when you read public prices or submit an order.

### Do Hyperliquid WebSocket requests need a private key?

Public market requests and account reads by public address do not need a private key. Placing, modifying or cancelling orders requires a signer.

### How do I set a timeout for Hyperliquid WebSocket requests?

Set `requestTimeoutMs` when creating the client. The default is 10,000 milliseconds, including connection setup. The complete program accepts `--timeout` in milliseconds.

### Will the SDK retry a Hyperliquid order after a disconnection?

Do not rely on reconnection to determine whether an order succeeded. The complete program retries a read once after a `HyperliquidWebSocketError`, but never automatically retries an order or cancellation. Check the saved client order ID first.

### Can I use Hyperliquid WebSocket requests on Testnet?

Yes. Create the client with `testnet: true`. Testnet uses separate accounts, API wallets and market data. See [Hyperliquid Testnet](/guides/testing-environments).

## Complete Hyperliquid WebSocket requests program {#complete-hyperliquid-websocket-requests}

<<< @/../examples/hyperliquid-websocket-requests.ts

## Related Hyperliquid and crypto exchange guides {#related-websocket-guides}

- [Stream Hyperliquid market and account data](/guides/websockets)
- [Read Hyperliquid market data](/guides/market-data)
- [Send Binance WebSocket API requests](https://docs.siebly.com/binance/guides/websocket-api.html)
- [Send Bybit WebSocket API requests](https://docs.siebly.com/bybit/guides/websocket-api.html)
- [Send OKX WebSocket API requests](https://docs.siebly.com/okx/guides/websocket-api.html)
- [Stream data from 10 crypto exchanges](/guides/crypto-websocket-api)
