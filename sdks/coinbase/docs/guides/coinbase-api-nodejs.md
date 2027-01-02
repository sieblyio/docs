---
title: "Coinbase API in Node.js and TypeScript: complete getting started guide"
titleTemplate: ":title | Siebly Docs"
description: "Get started with the Coinbase Advanced Trade API in Node.js and TypeScript using coinbase-api. Read public market data, stream live prices, list all account balances, and preview, place and cancel limit orders."
faq:
  - q: "How do I use the Coinbase API in Node.js?"
    a: "Install coinbase-api, create a CBAdvancedTradeClient and call a public method such as getPublicProduct() with a product ID like BTC-USD. Configure a Coinbase Developer Platform API key when your application needs account data or orders."
  - q: "Which Coinbase API should I use for a new integration?"
    a: "Use Coinbase Advanced Trade for typical Spot market data and trading in a Coinbase account. The coinbase-api package also has separate clients for Coinbase Exchange, Prime, App and Global derivatives."
  - q: "Can I get Coinbase prices without an API key?"
    a: "Yes. The Advanced Trade client methods with Public in their names return products, order books, candles and trades without credentials. The public ticker WebSocket channel also needs no API key."
  - q: "Which API key does Coinbase Advanced Trade need?"
    a: "Use a Coinbase Developer Platform ECDSA API key. Pass the full key name and the complete PEM private key to CBAdvancedTradeClient, which creates and signs the JWT for each private request. Restrict the key with a strict IP whitelist and grant only the minimum permissions needed."
  - q: "Can I test a Coinbase order without placing it?"
    a: "Yes. The order preview returns an estimate and any validation errors without placing an order. Coinbase Advanced Trade also has a static sandbox that returns predefined mock responses, but it does not match or fill orders."
---

# Coinbase API in Node.js and TypeScript

To use the Coinbase API in Node.js, install the open-source [`coinbase-api`](https://www.npmjs.com/package/coinbase-api) SDK from Siebly and create a `CBAdvancedTradeClient` client. The SDK provides typed methods for Coinbase Advanced Trade, signs private requests with your API key, and manages WebSocket connections. TypeScript definitions are included.

This guide takes you through a complete integration: read a Bitcoin price, the order book and candles, stream live prices, list your balances, and then preview, place and cancel a limit order. Start with public data before creating any credentials. For a single first request, see the shorter [Node.js quickstart](/getting-started).

## Choose the Coinbase API and client {#api-overview}

Coinbase offers several APIs with different credentials. This guide uses Advanced Trade. If you need Coinbase Exchange, Prime or derivatives, see [Choose a Coinbase API](/products).

| Task | SDK client and method | API key needed |
| --- | --- | --- |
| Current price and trading rules | `CBAdvancedTradeClient.getPublicProduct()` | No |
| Order book | `CBAdvancedTradeClient.getPublicProductBook()` | No |
| Candles | `CBAdvancedTradeClient.getPublicProductCandles()` | No |
| Live prices | `WebsocketClient.subscribe()` | No for public market data |
| Key permissions and balances | `CBAdvancedTradeClient.getApiKeyPermissions()`, `CBAdvancedTradeClient.getAccounts()` | Yes |
| Preview, place and cancel orders | `CBAdvancedTradeClient.previewOrder()`, `CBAdvancedTradeClient.submitOrder()`, `CBAdvancedTradeClient.cancelOrders()` | Yes |

## Install the Coinbase SDK {#install}

Use Node.js 24, which can run TypeScript files directly.

```sh
mkdir coinbase-api-guide
cd coinbase-api-guide
npm init -y
npm pkg set type=module
npm install coinbase-api
npm install --save-dev typescript @types/node
```

The SDK chooses the exchange hosts from its configuration, so your code does not need to set any URLs.

## Read Coinbase market data {#market-data}

Save this program as `coinbase-market-data.ts`.

<<< @/../examples/coinbase-api-nodejs-market-data.ts

Check its types and run it:

```sh
npx tsc --noEmit --strict --target es2022 --module nodenext --skipLibCheck --types node coinbase-market-data.ts
node coinbase-market-data.ts
```

Advanced Trade identifies markets with a hyphenated product ID such as `BTC-USD` or `ETH-USD`. Use methods with `Public` in their names for requests without credentials. Similarly named methods such as `getProduct()` and `getProductBook()` use private routes.

The candle request takes Unix timestamps in seconds, as strings. The example sorts the returned candles from oldest to newest. The most recent candle can still be forming.

The SDK client methods define the response types, and the example derives its local types from those methods. Prices and sizes are decimal strings. Keep them as strings when sending orders.

## Stream live Coinbase prices {#live-prices}

Save this program as `coinbase-stream.ts` and run `node coinbase-stream.ts`.

<<< @/../examples/coinbase-api-nodejs-stream.ts

The program prints BTC-USD and ETH-USD prices for 15 seconds and then closes. The `heartbeats` channel keeps the subscription active when the market is quiet. One WebSocket message can contain several events, so the example checks the message fields before printing the prices. See [WebSocket streams](/guides/websockets) for order book streams and other channels.

## Read all Coinbase account balances {#account-balance}

Create a dedicated Coinbase Developer Platform (CDP) ECDSA API key for this application. Apply a strict IP whitelist containing only the addresses of your server, and grant the minimum permissions needed: view permission is enough to read balances. Limit the key to one portfolio if that suits your application, and keep transfer permissions disabled.

Save the key in a private `.env` file, preserving the complete PEM private key and its header and footer:

```dotenv
COINBASE_API_KEY=organizations/your-organization/apiKeys/your-key
COINBASE_API_SECRET="your-full-PEM-private-key-with-\n-line-breaks"
```

Keep this key only on your server. Add `.env` to `.gitignore`, and save the following as `coinbase-account.ts`.

<<< @/../examples/coinbase-api-nodejs-account.ts

```sh
echo .env >> .gitignore
node --env-file=.env coinbase-account.ts
```

The SDK creates and signs a JWT for each private request. The program first prints the key's permissions, then follows the pagination cursor until it has read every account. It prints accounts with an available balance or a hold, such as funds reserved for open orders.

## Preview, place and cancel a Coinbase limit order {#place-order}

Trading requires a CDP key with view and trade permissions. Apply a strict IP whitelist to this key as well, grant only those minimum permissions, and keep transfers disabled. To use a separate key for trading, run the order program with that key in `COINBASE_API_KEY` and `COINBASE_API_SECRET`.

Save this program as `coinbase-order.ts`.

<<< @/../examples/coinbase-api-nodejs-order.ts

| Command | Behaviour |
| --- | --- |
| No command, or `dry-run` | Prints the order. Needs no credentials and sends no request. |
| `preview` | Asks Coinbase to preview the order. Places no order. |
| `place` | Previews the order, then sends a **live order using real funds**. |
| `cancel` | Requests cancellation of the order in `COINBASE_ORDER_ID`. |

Add your order values to `.env`. These values are illustrative; match them to the current market and the increments returned by `getPublicProduct()`.

```dotenv
COINBASE_ORDER_QTY=0.001
COINBASE_LIMIT_PRICE=20000
```

Run the dry run and then the preview:

```sh
node --env-file=.env coinbase-order.ts
node --env-file=.env coinbase-order.ts preview
```

Only when you want to place a live order, run:

```sh
node --env-file=.env coinbase-order.ts place
COINBASE_ORDER_ID=the_returned_order_id node --env-file=.env coinbase-order.ts cancel
```

The order is a post-only limit buy. A successful preview does not reserve funds or guarantee execution. The program generates a `client_order_id` before submission; in a real application, persist this identifier so that you can recover the order later. Coinbase can return HTTP success with `success: false`, so the program checks the response body.

If a submission times out, check your orders before sending another one. Start [Private account updates](/guides/private-streams) before placing orders in a trading application. See [Order management](/guides/orders) for more order types and [Sandboxes](/guides/testing-environments) for the difference between the static Advanced Trade sandbox and the Coinbase Exchange sandbox.

## Handle Coinbase API errors and rate limits

| Problem | What to check |
| --- | --- |
| Authentication error | The full CDP key name, the complete PEM private key, the permissions of the key, its IP whitelist and the server clock. |
| Market data request fails without credentials | The method name contains `Public`. |
| Preview or order rejected | The product status, price increment, size increment and minimum size returned by `getPublicProduct()`, plus the preview errors and warnings. |
| Rate limit | Pause requests, use WebSocket streams for live data, and retry read requests with bounded backoff. |
| Timeout while placing an order | Resolve the original order's status before sending another one. |

Log the operation and error codes rather than whole error objects, which can include private request details. See [Error handling](/guides/errors) and [Production usage](/guides/production).

## Frequently asked questions

### How do I use the Coinbase API in Node.js?

Install coinbase-api, create a CBAdvancedTradeClient and call a public method such as getPublicProduct() with a product ID like BTC-USD. Configure a Coinbase Developer Platform API key when your application needs account data or orders.

### Which Coinbase API should I use for a new integration?

Use Coinbase Advanced Trade for typical Spot market data and trading in a Coinbase account. The coinbase-api package also has separate clients for Coinbase Exchange, Prime, App and Global derivatives.

### Can I get Coinbase prices without an API key?

Yes. The Advanced Trade client methods with Public in their names return products, order books, candles and trades without credentials. The public ticker WebSocket channel also needs no API key.

### Which API key does Coinbase Advanced Trade need?

Use a Coinbase Developer Platform ECDSA API key. Pass the full key name and the complete PEM private key to CBAdvancedTradeClient, which creates and signs the JWT for each private request. Restrict the key with a strict IP whitelist and grant only the minimum permissions needed.

### Can I test a Coinbase order without placing it?

Yes. The order preview returns an estimate and any validation errors without placing an order. Coinbase Advanced Trade also has a static sandbox that returns predefined mock responses, but it does not match or fill orders.

## Where to go next

- [Draw a Coinbase market depth chart and liquidity heatmap](https://docs.siebly.com/hyperliquid/guides/crypto-depth-chart-api.html)
- [Coinbase Advanced Trade API and sandbox](/guides/coinbase-advanced-trade-api)
- [Coinbase API reference](/reference)
- [Create, secure and check a Coinbase API key](/guides/api-key)
- [Coinbase SDK overview on Siebly.com](https://siebly.com/sdk/coinbase/)
- [Coinbase JavaScript tutorial on Siebly.io](https://siebly.io/sdk/coinbase/javascript/tutorial)
- [Bybit API in Node.js and TypeScript](https://docs.siebly.com/bybit/guides/bybit-api-nodejs.html)
- [Use crypto exchange APIs in TypeScript across 10 exchanges](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html)
- [Migrate older crypto exchange npm packages](https://docs.siebly.com/binance/guides/crypto-exchange-npm-migration.html)

## Add other exchanges to a Coinbase application

- [List crypto trading pairs and map symbols](https://docs.siebly.com/hyperliquid/guides/crypto-trading-pairs-api.html)
- [Get Bitcoin and crypto prices](https://docs.siebly.com/hyperliquid/guides/crypto-price-api.html)
- [Stream live crypto prices over WebSocket](https://docs.siebly.com/hyperliquid/guides/crypto-websocket-api.html)
- [Read crypto portfolio balances](https://docs.siebly.com/hyperliquid/guides/crypto-portfolio-api.html)
- [Place, check and cancel crypto orders](https://docs.siebly.com/hyperliquid/guides/crypto-trading-api.html)
- [Build a crypto trading bot for 10 exchanges](https://docs.siebly.com/binance/guides/crypto-trading-bot-typescript.html)
- [Connect TradingView webhooks to crypto exchanges](https://docs.siebly.com/hyperliquid/guides/tradingview-webhook.html)
- [Use crypto exchange data in an MCP server](https://docs.siebly.com/hyperliquid/guides/mcp-server.html)
- [Build a Coinbase MCP server](/guides/coinbase-mcp-server)
- [Build a crypto Discord bot for 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-discord-bot.html)
