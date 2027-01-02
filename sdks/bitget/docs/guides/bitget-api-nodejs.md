---
title: "Bitget API in Node.js and TypeScript: complete getting started guide"
titleTemplate: ":title | Siebly Docs"
description: "Get started with the Bitget API in Node.js and TypeScript using bitget-api. Read Spot and Futures market data, stream live prices, check balances, and place and cancel a demo limit order."
faq:
  - q: "How do I use the Bitget API in Node.js?"
    a: "Install the bitget-api package, create a RestClientV3 and call a method such as getTickers(). Public market data works without credentials. Add your API key, secret and passphrase when you need account data or trading."
  - q: "Should I use the Bitget V2 or V3 API?"
    a: "Use RestClientV3 and WebsocketClientV3 for a Unified Trading Account (UTA). Use RestClientV2 and WebsocketClientV2 for an existing Classic account. Changing the SDK client does not convert the account."
  - q: "Does the Bitget API have a testnet or demo mode?"
    a: "Bitget provides demo trading. Create separate demo API credentials and set demoTrading: true on each REST and WebSocket client. Omitting this option selects production."
  - q: "What does the Bitget API passphrase refer to?"
    a: "It is the passphrase you chose when creating the API key, not your Bitget account password. Pass it as apiPass together with apiKey and apiSecret."
  - q: "How do I know whether a Bitget order filled?"
    a: "A returned order ID means Bitget accepted the order. Query getOrderInfo() or follow private order updates to check orderStatus and the filled quantity cumExecQty."
---

# Bitget API in Node.js and TypeScript

To use the Bitget API in Node.js, install the open-source [`bitget-api`](https://www.npmjs.com/package/bitget-api) SDK from Siebly and create a `RestClientV3`. The SDK provides typed methods for the Bitget Spot and Futures APIs, signs private requests, and manages WebSocket connections. TypeScript definitions are included.

This guide takes you through a complete integration with Bitget's Unified Trading Account (UTA): read market prices, the order book, candles and perpetual futures data, stream live prices, check your account balance, and then place and cancel a demo limit order. The first two steps need no API key. If you only want a single request, see the shorter [Node.js quickstart](/getting-started). If you have an existing Classic account, see [SDK clients](/clients#match-the-account-and-api-generation).

## What you need for each task {#api-overview}

| Task | SDK client and method | API key needed |
| --- | --- | --- |
| Current prices | `RestClientV3.getTickers()` | No |
| Order book | `RestClientV3.getOrderBook()` | No |
| Candles | `RestClientV3.getCandles()` | No |
| Price and quantity rules | `RestClientV3.getInstruments()` | No |
| Perpetual futures funding | `RestClientV3.getCurrentFundingRate()` | No |
| Live prices | `WebsocketClientV3.subscribe()` | No for public channels |
| Account balances and open orders | `RestClientV3.getBalances()`, `RestClientV3.getUnfilledOrders()` | Yes |
| Place, check and cancel orders | `RestClientV3.submitNewOrder()`, `RestClientV3.getOrderInfo()`, `RestClientV3.cancelOrder()` | Yes |

## Install the Bitget SDK {#install}

Use Node.js 24, which can run TypeScript files directly.

```sh
mkdir bitget-api-guide
cd bitget-api-guide
npm init -y
npm pkg set type=module
npm install bitget-api
npm install --save-dev typescript @types/node
```

The SDK chooses the exchange hosts from its configuration, so your code does not need to set any URLs.

## Read Bitget market data {#market-data}

Save this program as `bitget-market-data.ts`. It reads the BTCUSDT Spot ticker, order book, hourly candles and trading rules, plus the BTCUSDT perpetual futures ticker and funding rate.

<<< @/../examples/bitget-api-nodejs-market-data.ts

Run it and check its types:

```sh
npx tsc --noEmit --strict --target es2022 --module nodenext --skipLibCheck --types node bitget-market-data.ts
node bitget-market-data.ts
```

REST methods return an envelope containing `code`, `msg`, `requestTime` and `data`. Read the result from `data`. Use uppercase categories such as `SPOT` and `USDT-FUTURES`, and symbols without a separator such as `BTCUSDT`.

Most prices and quantities are decimal strings; the order book levels in this response were returned as numbers. Candle timestamps are Unix milliseconds, and the latest candle can still change. Keep the original values as strings when you prepare an order, and check the current instrument rules before sending it. See [Public market data](/guides/market-data).

## Stream live Bitget prices {#live-prices}

For continuously updated prices, subscribe to a WebSocket channel. Save this as `bitget-stream.ts` and run `node bitget-stream.ts`.

<<< @/../examples/bitget-api-nodejs-stream.ts

The program prints BTCUSDT and ETHUSDT Spot prices and BTCUSDT Futures prices for 15 seconds and then closes. It adds its listeners before subscribing and sends the three subscriptions together on one public connection. V3 WebSocket subscriptions use lowercase `spot` and `usdt-futures` in `instType`. Identify each market from `arg.topic`, `arg.instType` and `arg.symbol`. A `response` event reports whether Bitget accepted the subscription. For more channels, see [WebSocket streams](/guides/websockets).

## Read your Bitget account balance {#account-balance}

Create a dedicated Bitget UTA API key for this application. Apply a strict IP whitelist containing only the addresses of your server, and grant the minimum permissions needed: read-only access is enough for this step. Leave withdrawals and transfers disabled, and store the key, secret and passphrase in a private `.env` file or a secret manager. The passphrase is the one you set when creating the API key.

```dotenv
BITGET_API_KEY=your_api_key
BITGET_API_SECRET=your_api_secret
BITGET_API_PASSPHRASE=your_api_passphrase
```

Save the following as `bitget-account.ts`.

<<< @/../examples/bitget-api-nodejs-account.ts

Add `.env` to `.gitignore`, then run the program:

```sh
echo .env >> .gitignore
node --env-file=.env bitget-account.ts
```

The SDK signs each request. The example reads the unified account balances and then the open BTCUSDT Spot orders, following the returned cursor for up to five pages. It prints only assets with a nonzero balance, available amount, locked amount or debt. Keep account output in private logs.

## Place and cancel a Bitget demo limit order {#place-order}

[Bitget demo trading](/guides/testing-environments#demo-trading) lets you test orders with virtual funds. Switch to Demo mode in Bitget and create a separate demo API key. Apply a strict IP whitelist to this key as well, grant only the minimum read and trading permissions needed, and leave withdrawals disabled.

Save this program as `bitget-order.ts`.

<<< @/../examples/bitget-api-nodejs-order.ts

| Command | Behaviour |
| --- | --- |
| No command, or `dry-run` | Prints the order. Needs no credentials and sends no request. |
| `place` | Checks the demo market rules, then sends a post-only limit order using demo funds. |
| `status` | Reads the order identified by `BITGET_CLIENT_ORDER_ID`. |
| `cancel` | Requests cancellation of that order, then reads its status. |

First, print the order without sending it. The price and quantity below are illustrative; use values that match the current market and the trading rules.

```sh
BITGET_LIMIT_PRICE=20000 BITGET_ORDER_SIZE=0.0002 node bitget-order.ts
```

To send a demo order, store the demo credentials and your chosen values in a separate private file, `.env.demo`, and add that file to `.gitignore`.

```dotenv
BITGET_DEMO_API_KEY=your_demo_api_key
BITGET_DEMO_API_SECRET=your_demo_api_secret
BITGET_DEMO_API_PASSPHRASE=your_demo_api_passphrase
BITGET_LIMIT_PRICE=48000
BITGET_ORDER_SIZE=0.0002
```

```sh
echo .env.demo >> .gitignore
node --env-file=.env.demo bitget-order.ts place
BITGET_CLIENT_ORDER_ID=the_printed_client_order_id node --env-file=.env.demo bitget-order.ts status
BITGET_CLIENT_ORDER_ID=the_printed_client_order_id node --env-file=.env.demo bitget-order.ts cancel
```

Every authenticated command in this program sets `demoTrading: true`, so the SDK uses Bitget's demo environment. The default market is BTCUSDT; set `BITGET_DEMO_SYMBOL` to use another Spot market available in demo trading. Choose a buy price close to, but below, the current best bid, because Bitget limits how far a limit price can be from the market.

The order is a post-only limit buy for Spot, using `timeInForce: 'post_only'`. A post-only order is cancelled if it would execute immediately. For a Spot limit order, `qty` is the amount of the base coin, here BTC. `autoBorrow: 'no'` prevents the order from borrowing funds. The `clientOid` is your own identifier, generated as 32 hexadecimal characters. In a real application, save this identifier before sending the order.

An accepted order has not necessarily filled, so use `orderStatus` and the filled quantity, `cumExecQty`, to check progress. A cancellation request can race with a fill, and the cancellation response acknowledges only the request. If the status still shows an open order, run `status` again shortly afterwards.

If an order request times out, look for the client order ID with `getOrderInfo()`, open orders and order history before trying again, because the original order may have reached the exchange. Start [Private account updates](/guides/private-streams) with the same demo configuration before placing orders if you need continuous tracking. See also [UTA order management](/guides/orders).

## Handle Bitget API errors and rate limits

| Problem | What to check |
| --- | --- |
| Authentication or signature error | The key, secret and passphrase belong together, the server address is on the IP whitelist, the server clock is synchronised, and the key has the required permissions. |
| Wrong account or environment | UTA uses V3 clients and Classic uses V2. Demo requests use separate demo credentials and `demoTrading: true`. |
| Invalid order | The price and quantity precision, minimum order amount and allowed price range returned by `getInstruments()`, and your available balance. |
| Rate limit | Pause requests, use WebSocket streams for live data, and retry read requests with bounded backoff. |
| Timeout while placing an order | Resolve the original order's status using its `clientOid` before sending another one. |

With the default settings, the SDK rejects responses whose top-level code is not `00000`, even when the HTTP status indicates success. The exchange error code is in `body.code`, which can differ from the outer HTTP `code`. Log the operation and error codes rather than whole error objects. See [Error handling](/guides/errors) and [Production usage](/guides/production).

## Frequently asked questions

### How do I use the Bitget API in Node.js?

Install the bitget-api package, create a RestClientV3 and call a method such as getTickers(). Public market data works without credentials. Add your API key, secret and passphrase when you need account data or trading.

### Should I use the Bitget V2 or V3 API?

Use RestClientV3 and WebsocketClientV3 for a Unified Trading Account (UTA). Use RestClientV2 and WebsocketClientV2 for an existing Classic account. Changing the SDK client does not convert the account.

### Does the Bitget API have a testnet or demo mode?

Bitget provides demo trading. Create separate demo API credentials and set demoTrading: true on each REST and WebSocket client. Omitting this option selects production.

### What does the Bitget API passphrase refer to?

It is the passphrase you chose when creating the API key, not your Bitget account password. Pass it as apiPass together with apiKey and apiSecret.

### How do I know whether a Bitget order filled?

A returned order ID means Bitget accepted the order. Query getOrderInfo() or follow private order updates to check orderStatus and the filled quantity cumExecQty.

## Where to go next

- [Bitget Demo Trading API](/guides/bitget-demo-trading-api)
- [Bitget API reference](/reference)
- [Create, secure and check a Bitget API key](/guides/api-key)
- [Bitget SDK overview on Siebly.com](https://siebly.com/sdk/bitget/)
- [Bitget JavaScript tutorial on Siebly.io](https://siebly.io/sdk/bitget/javascript/tutorial)
- [Coinbase API in Node.js and TypeScript](https://docs.siebly.com/coinbase/guides/coinbase-api-nodejs.html)
- [Use crypto exchange APIs in TypeScript across 10 exchanges](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html)
- [Migrate older crypto exchange npm packages](https://docs.siebly.com/binance/guides/crypto-exchange-npm-migration.html)

## Add other exchanges to a Bitget application

- [List crypto trading pairs and map symbols](https://docs.siebly.com/hyperliquid/guides/crypto-trading-pairs-api.html)
- [Get Bitcoin and crypto prices](https://docs.siebly.com/hyperliquid/guides/crypto-price-api.html)
- [Stream live crypto prices over WebSocket](https://docs.siebly.com/hyperliquid/guides/crypto-websocket-api.html)
- [Read crypto portfolio balances](https://docs.siebly.com/hyperliquid/guides/crypto-portfolio-api.html)
- [Place, check and cancel crypto orders](https://docs.siebly.com/hyperliquid/guides/crypto-trading-api.html)
- [Build a crypto trading bot for 10 exchanges](https://docs.siebly.com/binance/guides/crypto-trading-bot-typescript.html)
- [Connect TradingView webhooks to crypto exchanges](https://docs.siebly.com/hyperliquid/guides/tradingview-webhook.html)
- [Use crypto exchange data in an MCP server](https://docs.siebly.com/hyperliquid/guides/mcp-server.html)
- [Build a Bitget MCP server](/guides/bitget-mcp-server)
- [Build a crypto Discord bot for 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-discord-bot.html)
