---
title: "Bybit API in Node.js and TypeScript: complete getting started guide"
titleTemplate: ":title | Siebly Docs"
description: "Get started with the Bybit V5 API in Node.js and TypeScript using bybit-api. Read Spot and perpetual market data, stream live prices, check balances, and place and cancel a Testnet limit order."
faq:
  - q: "How do I use the Bybit API in Node.js?"
    a: "Install the bybit-api package, create a RestClientV5 client and call a method such as getTickers(). Public market data works without credentials. Add an API key and secret only when you need account data or trading."
  - q: "Do I need a Bybit API key to get prices?"
    a: "No. Tickers, order books, candles and public ticker streams are available without an API key. Balances and orders require a key restricted with a strict IP whitelist and the minimum permissions needed."
  - q: "Can I use the same Bybit API code for Spot and perpetual futures?"
    a: "Mostly, yes. The same RestClientV5 methods accept a category. Use spot for Spot markets and linear for USDT perpetual and futures contracts. TypeScript narrows the returned ticker to the category you request."
  - q: "How do I test the Bybit API without real funds?"
    a: "Create separate credentials on Bybit Testnet and set testnet: true on the SDK client. Mainnet is the default, and Mainnet credentials do not work on Testnet."
  - q: "Which client do I use for live Bybit prices?"
    a: "Use WebsocketClient and subscribeV5() for WebSocket streams. The client reconnects and restores subscriptions automatically."
---

# Bybit API in Node.js and TypeScript

To use the Bybit API in Node.js, install the open-source [`bybit-api`](https://www.npmjs.com/package/bybit-api) SDK from Siebly and create a `RestClientV5` client. The SDK provides typed methods for Bybit V5 REST requests, signs private requests, and manages WebSocket connections. TypeScript definitions are included.

This guide takes you through a complete integration: read market prices, the order book and candles, stream live prices, check your account balance, and then place and cancel a limit order on Testnet. The first two steps need no API key. If you only want a single request, see the shorter [Node.js quickstart](/getting-started).

## What you need for each task {#api-overview}

| Task | SDK client and method | API key needed |
| --- | --- | --- |
| Current prices | `RestClientV5.getTickers()` | No |
| Order book | `RestClientV5.getOrderbook()` | No |
| Candles (klines) | `RestClientV5.getKline()` | No |
| Price and quantity rules | `RestClientV5.getInstrumentsInfo()` | No |
| Live prices | `WebsocketClient.subscribeV5()` | No for public topics |
| Account balances | `RestClientV5.getWalletBalance()` | Yes |
| Place and cancel orders | `RestClientV5.submitOrder()`, `RestClientV5.cancelOrder()` | Yes |

## Install the Bybit SDK {#install}

Use Node.js 24, which can run TypeScript files directly.

```sh
mkdir bybit-api-guide
cd bybit-api-guide
npm init -y
npm pkg set type=module
npm install bybit-api
npm install --save-dev typescript @types/node
```

The SDK chooses the exchange hosts from its configuration, so your code does not need to set any URLs.

## Read Bybit market data {#market-data}

Save this program as `bybit-market-data.ts`. It reads the BTCUSDT Spot ticker, order book, hourly candles and trading rules, plus the BTCUSDT perpetual ticker.

<<< @/../examples/bybit-api-nodejs-market-data.ts

Run it and check its types:

```sh
npx tsc --noEmit --strict --target es2022 --module nodenext --skipLibCheck --types node bybit-market-data.ts
node bybit-market-data.ts
```

Most V5 methods take a `category`. When you pass the literal `category: 'spot'`, TypeScript knows that `getTickers()` returns `TickerSpotV5` records. With `category: 'linear'`, it returns `TickerLinearInverseV5` records, which also include the mark price, funding rate and open interest.

Bybit returns prices and quantities as decimal strings. Keep them as strings when sending orders, and convert them to numbers only for display or calculations. Candle timestamps are in milliseconds, and the newest candle can still be forming.

The client uses `throwExceptions: true`, so a Bybit response with a nonzero `retCode` rejects the request. Without this option, check `retCode` yourself.

To retain Bybit Spot klines after reading them, [save candles to a SQLite database](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html#historical-candles) with `--exchanges bybit`. The module stores the oldest candles first, checks for missing intervals and exports the database to CSV.

## Stream live Bybit prices {#live-prices}

Polling REST returns one snapshot at a time. For a continuously updated price, subscribe to WebSocket topics. Save this as `bybit-stream.ts` and run `node bybit-stream.ts`.

<<< @/../examples/bybit-api-nodejs-stream.ts

The program prints BTCUSDT and ETHUSDT Spot prices for 15 seconds and then closes. It adds its listeners before subscribing. A `response` event reports whether Bybit accepted the subscription. For more channels, see [WebSocket streams](/guides/websockets).

## Read your Bybit account balance {#account-balance}

Create a dedicated Bybit API key for this application. Apply a strict IP whitelist containing only the addresses of your server, and grant the minimum permissions needed: a read-only key is enough for balances. Keep withdrawals disabled, and store the key and secret in a private `.env` file or a secret manager.

```dotenv
BYBIT_API_KEY=your_api_key
BYBIT_API_SECRET=your_api_secret
```

Add `.env` to `.gitignore`. Save the following as `bybit-account.ts`.

<<< @/../examples/bybit-api-nodejs-account.ts

Run it with:

```sh
echo .env >> .gitignore
node --env-file=.env bybit-account.ts
```

The SDK signs the request. The example reads a Unified Trading Account and prints only coins with a nonzero wallet balance. By default it uses Mainnet. To read a Testnet account, put Testnet credentials in the same variables and add `BYBIT_TESTNET=true` to the file. Leave `BYBITTRACE` unset so that signed requests are not logged.

## Place and cancel a Bybit limit order on Testnet {#place-order}

[Testnet](/guides/testing-environments#testnet) is a separate environment with its own account and API keys. The [Bybit Testnet and Demo Trading API guide](/guides/testing-environments#bybit-test-orders) runs a complete test that places, amends and cancels Spot or linear orders. Create a Testnet key with Spot trading permission and only the other minimum permissions required, restrict it with a strict IP whitelist, and keep withdrawals disabled.

Save this program as `bybit-order.ts`.

<<< @/../examples/bybit-api-nodejs-order.ts

First, print the order without sending it. The price and quantity below are illustrative; use values that match the current market and the trading rules from the first step.

```sh
BYBIT_ORDER_QTY=0.001 BYBIT_LIMIT_PRICE=20000 node bybit-order.ts
```

To send the order to Testnet, add your Testnet credentials to `.env`:

```dotenv
BYBIT_TESTNET_API_KEY=your_testnet_api_key
BYBIT_TESTNET_API_SECRET=your_testnet_api_secret
BYBIT_ORDER_QTY=0.001
BYBIT_LIMIT_PRICE=20000
```

Then place and cancel the order:

```sh
node --env-file=.env bybit-order.ts place
BYBIT_ORDER_ID=the_returned_order_id node --env-file=.env bybit-order.ts cancel
```

The order is a post-only limit buy, which rests on the order book and is cancelled if it would execute immediately. A returned order ID means Bybit accepted the request; it does not mean the order filled. Each order carries an `orderLinkId`, which is your own identifier. In a real application, save this identifier before sending the order.

If an order request times out, check Bybit's open orders and order history for that identifier before trying again, because the original order may have reached the exchange. For continuous tracking, start [Private account updates](/guides/private-streams) before placing orders.

The order program always uses Testnet. Before moving your own integration to Mainnet, use a separate Mainnet key with a strict IP whitelist and the minimum permissions needed for trading, and leave withdrawals disabled. See [Order management](/guides/orders) and [Demo trading](/guides/testing-environments#demo-trading).

## Handle Bybit API errors and rate limits

| Problem | What to check |
| --- | --- |
| Authentication or signature error | The key belongs to the selected environment, the server address is on the IP whitelist, and the server clock is synchronised. |
| Invalid order | The symbol, price tick, quantity step and minimum order size returned by `getInstrumentsInfo()`. |
| Rate limit | Pause requests, use WebSocket streams for live data, and retry read requests with bounded backoff. |
| Timeout while placing an order | Resolve the original order's status before sending another one. |

Log the operation and error codes rather than whole error objects, which can include request details. See [Error handling](/guides/errors) and [Production usage](/guides/production).

## Frequently asked questions

### How do I use the Bybit API in Node.js?

Install the bybit-api package, create a RestClientV5 client and call a method such as getTickers(). Public market data works without credentials. Add an API key and secret only when you need account data or trading.

### Do I need a Bybit API key to get prices?

No. Tickers, order books, candles and public ticker streams are available without an API key. Balances and orders require a key restricted with a strict IP whitelist and the minimum permissions needed.

### Can I use the same Bybit API code for Spot and perpetual futures?

Mostly, yes. The same RestClientV5 methods accept a category. Use spot for Spot markets and linear for USDT perpetual and futures contracts. TypeScript narrows the returned ticker to the category you request.

### How do I test the Bybit API without real funds?

Create separate credentials on Bybit Testnet and set testnet: true on the SDK client. Mainnet is the default, and Mainnet credentials do not work on Testnet.

### Which client do I use for live Bybit prices?

Use WebsocketClient and subscribeV5() for WebSocket streams. The client reconnects and restores subscriptions automatically.

## Where to go next

- [Draw a Bybit market depth chart and liquidity heatmap](https://docs.siebly.com/hyperliquid/guides/crypto-depth-chart-api.html)
- [Create, secure and check a Bybit API key](/guides/api-key)
- [Bybit API reference](/reference)
- [Bybit SDK overview on Siebly.com](https://siebly.com/sdk/bybit/)
- [Bybit JavaScript tutorial on Siebly.io](https://siebly.io/sdk/bybit/javascript/tutorial)
- [Coinbase API in Node.js and TypeScript](https://docs.siebly.com/coinbase/guides/coinbase-api-nodejs.html)
- [Use crypto exchange APIs in TypeScript across 10 exchanges](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html)
- [Migrate older crypto exchange npm packages](https://docs.siebly.com/binance/guides/crypto-exchange-npm-migration.html)

## Add other exchanges to a Bybit application

- [List crypto trading pairs and map symbols](https://docs.siebly.com/hyperliquid/guides/crypto-trading-pairs-api.html)
- [Get Bitcoin and crypto prices](https://docs.siebly.com/hyperliquid/guides/crypto-price-api.html)
- [Stream live crypto prices over WebSocket](https://docs.siebly.com/hyperliquid/guides/crypto-websocket-api.html)
- [Read crypto portfolio balances](https://docs.siebly.com/hyperliquid/guides/crypto-portfolio-api.html)
- [Place, check and cancel crypto orders](https://docs.siebly.com/hyperliquid/guides/crypto-trading-api.html)
- [Build a crypto trading bot for 10 exchanges](https://docs.siebly.com/binance/guides/crypto-trading-bot-typescript.html)
- [Connect TradingView webhooks to crypto exchanges](https://docs.siebly.com/hyperliquid/guides/tradingview-webhook.html)
- [Use crypto exchange data in an MCP server](https://docs.siebly.com/hyperliquid/guides/mcp-server.html)
- [Build a Bybit MCP server](/guides/bybit-mcp-server)
- [Build a crypto Discord bot for 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-discord-bot.html)
