---
title: "Hyperliquid SDK migration to @siebly/hyperliquid-api"
titleTemplate: ":title | Siebly Docs"
description: "Migrate a TypeScript or JavaScript project from the hyperliquid npm package to @siebly/hyperliquid-api. Map REST, Testnet, API wallet, order and WebSocket calls."
---

# Migrate Hyperliquid API code to @siebly/hyperliquid-api

To move a project from the unscoped `hyperliquid` npm package (1.7.7) to [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) (1.2.0), replace its single `Hyperliquid` object with `RestClient` for requests and `WebsocketClient` for subscriptions. The two packages are separate libraries, so install the replacement alongside the existing package and change one module at a time.

```sh
npm install @siebly/hyperliquid-api
```

## Replace the Hyperliquid client and API wallet settings {#client}

| Existing `hyperliquid` setting | `RestClient` setting in `@siebly/hyperliquid-api` |
| --- | --- |
| `privateKey` | `privateKey` |
| `walletAddress` | `accountAddress` |
| `testnet: true` | `testnet: true` |
| `enableWs` | Create a `WebsocketClient` only when the module streams data |
| `sdk.wsPayloads` | `WebsocketAPIClient`, which exposes the REST client's methods over WebSocket |

Existing code:

```ts
const { Hyperliquid } = require('hyperliquid');

const sdk = new Hyperliquid({
  privateKey: process.env.HYPERLIQUID_API_WALLET_KEY,
  walletAddress: process.env.HYPERLIQUID_ACCOUNT_ADDRESS,
  testnet: true,
  enableWs: false,
});
const mids = await sdk.info.getAllMids();
```

Replacement in TypeScript or an ES module:

```ts
import { RestClient } from '@siebly/hyperliquid-api';

const client = new RestClient({
  privateKey: process.env.HYPERLIQUID_API_WALLET_KEY,
  accountAddress: process.env.HYPERLIQUID_ACCOUNT_ADDRESS,
  testnet: true,
});
const mids = await client.getAllMids();
```

For CommonJS, use `const { RestClient } = require('@siebly/hyperliquid-api');` inside a `.cjs` file.

Public data and account reads need no private key. Create `new RestClient({ accountAddress })` for a read-only module and load the signing key only where orders are sent. Use a dedicated [API wallet](/guides/api-key) with minimum required permissions for each trading process. Where your infrastructure supports it, apply a strict IP whitelist to access to the server and its secrets.

## Map Hyperliquid API requests and responses {#requests}

| Task | `hyperliquid` 1.7.7 | `@siebly/hyperliquid-api` 1.2.0 |
| --- | --- | --- |
| Mid prices | `sdk.info.getAllMids()` | `client.getAllMids()` |
| Order book | `sdk.info.getL2Book('BTC-PERP')` | `client.getOrderBook({ coin: 'BTC' })` |
| Candles | `sdk.info.getCandleSnapshot('BTC-PERP', '1h', start, end)` | `client.getCandles({ coin: 'BTC', interval: '1h', startTime: start })` |
| Perpetual positions | `sdk.info.perpetuals.getClearinghouseState(user)` | `client.getPerpAccountSummary({ user })` |
| Spot balances | `sdk.info.spot.getSpotClearinghouseState(user)` | `client.getSpotBalances({ user })` |
| Open orders | `sdk.info.getUserOpenOrders(user)` | `client.getOpenOrders({ user })` |
| Fills | `sdk.info.getUserFills(user)` | `client.getUserFills({ user })` |

When the client has an `accountAddress`, omit `user` to read that account. For a HIP-3 market, pass the DEX name in `dex`; see the [HIP-3 guide](/guides/hyperliquid-hip3-api).

Change perpetual names such as `BTC-PERP` to `BTC`. For Spot market data, resolve the readable pair name with `await client.nameToCoin('HYPE/USDC')` before passing it to methods such as `getCandles()`. On Mainnet, HYPE/USDC is `@107`. See the [Spot API guide](/guides/hyperliquid-spot-api) for the available pair formats.

Order book responses contain `levels[0]` for bids and `levels[1]` for asks. Each level has `px` and `sz`. Candles use `t` for the opening time, `c` for the closing price and `v` for volume.

## Convert Hyperliquid limit orders and cancellations {#orders}

`submitLimitOrder()` replaces `sdk.exchange.placeOrder()` for limit orders:

| Existing field | `SubmitLimitOrderRequest` field |
| --- | --- |
| `coin: 'BTC-PERP'` | `symbol: 'BTC'` |
| `is_buy: true` or `false` | `side: 'buy'` or `side: 'sell'` |
| `limit_px` | `price` as a decimal string |
| `sz` | `size` as a decimal string |
| `reduce_only` | `reduceOnly` |
| `order_type: { limit: { tif: 'Gtc' } }` | `timeInForce: 'GTC'` |
| Post-only limit order (`Alo`) | `postOnly: true` |

Use canonical decimal strings without trailing zeroes, such as `'50000'` and `'0.001'`. See [order decimal formatting](https://blog.siebly.io/hyperliquid-canonical-decimal-strings-order-price-size-sdk/). For cancellations, call `cancelOrders({ cancels: [{ a: 'BTC', o: orderId }] })`, where `a` is the market and `o` is the numeric order ID.

Save this program as `hyperliquid-migration.mts`. It always connects to Testnet and reads market data by default.

<<< @/../examples/hyperliquid-sdk-migration.ts

Run it with Node.js 24:

```sh
node hyperliquid-migration.mts
```

Set `HYPERLIQUID_ACCOUNT_ADDRESS`, `HYPERLIQUID_LIMIT_PRICE` and `HYPERLIQUID_ORDER_SIZE`, then run `node hyperliquid-migration.mts preview` to inspect the order without sending it. The `place` and `cancel` commands need a Testnet API wallet in `HYPERLIQUID_API_WALLET_KEY`. After placing an order, copy the printed `HYPERLIQUID_ORDER_ID` before running `cancel`.

Mainnet and Testnet have separate API wallet approvals. If the old project stored its main wallet's private key, replace that key with an approved API wallet during the migration.

## Replace Hyperliquid WebSocket subscriptions {#websockets}

Register a `message` listener before subscribing. `subscribe()` takes the channel and its parameters in one object.

| Existing subscription | New subscription |
| --- | --- |
| `sdk.subscriptions.subscribeToAllMids(callback)` | `ws.subscribe({ type: 'allMids' })` |
| `sdk.subscriptions.subscribeToCandle('BTC-PERP', '1m', callback)` | `ws.subscribe({ type: 'candle', coin: 'BTC', interval: '1m' })` |
| `sdk.subscriptions.subscribeToUserFills(user, callback)` | `ws.subscribe({ type: 'userFills', user })` |

Use `closeAll()` to close the `WebsocketClient` connections. The following program streams mid prices for 30 seconds:

<<< @/../examples/stream.ts

## Cut over to the new Hyperliquid SDK {#cutover}

1. List every import of `hyperliquid` and convert public market data first. Compare prices and candle values between the two versions.
2. Read positions and open orders with the new client and compare their order IDs.
3. Stop the old trading process and close its connections before starting the new one, so two processes do not submit orders or use the same signer at once.
4. Load the account's existing open orders in the new process. Orders remain on Hyperliquid when the client library changes.
5. Remove the old dependency with `npm uninstall hyperliquid` after the remaining imports have been changed.

## Hyperliquid SDK migration questions

### Do I need to change my Hyperliquid account to switch SDKs?

No. Use the same account address and network. The new SDK reads the same positions, balances and open orders.

### Can I use @siebly/hyperliquid-api from plain JavaScript?

Yes. Both ES modules and CommonJS are supported. The [Hyperliquid JavaScript SDK guide](/guides/hyperliquid-javascript-sdk) includes complete JavaScript programs.

- [Migrate older crypto exchange npm packages across 10 exchanges](https://docs.siebly.com/binance/guides/crypto-exchange-npm-migration.html)
- [Hyperliquid API in Node.js and TypeScript](/guides/hyperliquid-api-nodejs)
- [Hyperliquid orders guide](/guides/orders)
- [Hyperliquid SDK overview on Siebly.com](https://siebly.com/sdk/hyperliquid/)
- [Siebly.io](https://siebly.io/)
