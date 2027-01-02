---
title: "Migrate from binance-api-node and node-binance-api to the Binance TypeScript SDK"
titleTemplate: ":title | Siebly Docs"
description: "Migrate Binance API code from binance-api-node or node-binance-api to the binance npm package. Convert prices, candles, order books, balances, orders and WebSocket streams in TypeScript or JavaScript."
---

# Migrate Binance API code to the binance TypeScript SDK

Install [`binance`](https://www.npmjs.com/package/binance) to replace `binance-api-node` or `node-binance-api` in a Node.js project. Use `MainClient` for Binance Spot REST requests, `USDMClient` for USD-M Futures, `CoinMClient` for COIN-M Futures and separate WebSocket clients for streams. This mapping covers `binance` 3.9.0, `binance-api-node` 0.13.11 and `node-binance-api` 1.0.34.

```sh
npm install binance
```

Keep both packages installed while you convert the application. Binance API keys for the same account and environment can still be used, provided they have the permissions the application needs.

## Replace Binance client imports and credentials {#client}

| Existing client | Replacement from `binance` |
| --- | --- |
| `Binance({ apiKey, apiSecret })` from `binance-api-node` | `new MainClient({ api_key, api_secret })` |
| `new Binance({ APIKEY, APISECRET, test: true })` from `node-binance-api` | `new MainClient({ api_key, api_secret, testnet: true })` |
| Futures methods on the same client | A separate `new USDMClient()` or `new CoinMClient()` |
| Public requests without credentials | `new MainClient()` |

```ts
import { MainClient } from 'binance';

const client = new MainClient({
  api_key: process.env.BINANCE_API_KEY,
  api_secret: process.env.BINANCE_API_SECRET,
});
```

In a CommonJS `.cjs` file, import the same client with `const { MainClient } = require('binance');`. Load credentials from server-side environment variables, restrict each key with a strict IP whitelist and grant only the minimum permissions required. Disable withdrawals for market data and trading applications.

## Map Binance REST methods {#requests}

| Task | `binance-api-node` | `node-binance-api` | `binance` |
| --- | --- | --- | --- |
| Latest price | `prices()` | `prices('BTCUSDT', callback)` | `spot.getSymbolPriceTicker({ symbol })` |
| Order book | `book({ symbol, limit })` | `depth('BTCUSDT', callback)` | `spot.getOrderBook({ symbol, limit })` |
| Candles | `candles({ symbol, interval, limit })` | `candlesticks('BTCUSDT', '5m', callback)` | `spot.getKlines({ symbol, interval, limit })` |
| Symbol rules | `exchangeInfo({ symbol })` | `exchangeInfo()` | `spot.getExchangeInfo({ symbol })` |
| Account balances | `accountInfo()` | `balance(callback)` | `spot.getAccountInformation()` |
| USD-M Futures price | `futuresPrices()` | `futuresPrices()` | `futures.getSymbolPriceTicker({ symbol })` |
| Place an order | `order(params)` | `buy()`, `sell()` | `spot.submitNewOrder(params)` |
| Read an order | `getOrder(params)` | `orderStatus('BTCUSDT', orderId, callback)` | `spot.getOrder({ symbol, orderId })` |
| Cancel an order | `cancelOrder(params)` | `cancel('BTCUSDT', orderId, callback)` | `spot.cancelOrder({ symbol, origClientOrderId })` |
| Open orders | `openOrders({ symbol })` | `openOrders('BTCUSDT', callback)` | `spot.getOpenOrders({ symbol })` |

In the table, `spot` is a `MainClient` and `futures` is a `USDMClient`. Set the candle interval explicitly: `binance-api-node` defaults to five-minute candles, whereas Binance requires an interval on its klines endpoint. Convert older `node-binance-api` callbacks into `try` and `catch` blocks around the returned promises.

## Convert Binance response fields {#responses}

The replacement clients return the field names and structures native to the Binance REST API. Update code that reads the following values:

- **Prices:** `binance-api-node` and `node-binance-api` return a map keyed by symbol. `getSymbolPriceTicker()` returns one object with `symbol` and `price`, or an array when no single symbol is requested.
- **Order books:** `binance-api-node` returns levels as `{ price, quantity }`. `node-binance-api` maps each price to its quantity. `getOrderBook()` returns an array of `[price, quantity]` pairs.
- **Candles:** `getKlines()` returns arrays. The opening time is index 0, the closing price is index 4 and the closing time is index 6. `binance-api-node` exposes these as `openTime`, `close` and `closeTime`.
- **Balances:** find an asset in the `account.balances` array. Where `node-binance-api` used `balances.BTC.available` and `balances.BTC.onOrder`, read the matching asset's `free` and `locked` fields.

Save this program as `binance-migration.mts`. It keeps the named order book and candle fields that an existing `binance-api-node` application may expect.

<<< @/../examples/binance-sdk-migration.ts

Run `node binance-migration.mts` with Node.js 24. With `BINANCE_TESTNET_API_KEY` and `BINANCE_TESTNET_API_SECRET` set, `node binance-migration.mts account` also reads Testnet balances and open orders.

## Move Binance market and account streams {#websockets}

Register event listeners before calling a subscription method. `WebsocketClient` sends incoming market events to its listeners, so use the event type to choose which handler runs.

| Existing stream | Replacement |
| --- | --- |
| `client.ws.ticker('BTCUSDT', callback)` in `binance-api-node` | `ws.subscribeSpotSymbol24hrTicker('btcusdt')` |
| `client.ws.bookTicker('BTCUSDT', callback)` in `binance-api-node` | `ws.subscribeSpotSymbolBookTicker('btcusdt')` |
| `binance.websockets.bookTickers('BTCUSDT', callback)` in `node-binance-api` | `ws.subscribeSpotSymbolBookTicker('btcusdt')` |
| `client.ws.user(callback)` or another Spot listen-key stream | `WebsocketAPIClient.subscribeUserDataStream()` |

The book ticker program closes its connections after 15 seconds:

<<< @/../examples/binance-api-nodejs-stream.ts

Binance removed the older Spot listen-key operations on 20 February 2026. Follow [Binance private streams](/guides/private-streams) to receive authenticated account updates through the WebSocket API.

## Switch Binance order handling after checking Testnet {#orders}

Before stopping the old process, save the exchange order IDs and client order IDs of its open orders. Stop that process, close its streams and read the open orders with the new client. Both clients address the same orders when they use the same Binance account and environment.

Pass an explicit `side` and `type` to `submitNewOrder()`, and set `newClientOrderId` to identify the order after a timeout. If an order request times out, look up that client order ID before sending another order. Check prices and quantities against the `PRICE_FILTER` and `LOT_SIZE` filters from `getExchangeInfo()`.

The [Binance API guide](/guides/binance-api-nodejs#place-order) contains a Testnet order example that previews an order by default. Once every module has been converted, remove the previous dependency, for example `npm uninstall binance-api-node`.

## Binance migration questions

### Do I need new Binance API keys?

Existing Binance keys can be used with `binance`. Testnet and Mainnet still require their own keys. Use restricted keys with a strict IP whitelist and minimum permissions.

### Can I migrate from binance-api-node without rewriting the whole application?

Yes. Install `binance` alongside it, change one module at a time and compare public responses. Remove the old package when no module imports it.

- [Migrate older crypto exchange npm packages across 10 exchanges](/guides/crypto-exchange-npm-migration)
- [Binance API in Node.js and TypeScript](/guides/binance-api-nodejs)
- [Binance authentication](/guides/authentication)
- [Binance SDK overview on Siebly.com](https://siebly.com/sdk/binance/)
- [Siebly.io](https://siebly.io/)
