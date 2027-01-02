---
title: "OKX API in Node.js and TypeScript: complete getting started guide"
titleTemplate: ":title | Siebly Docs"
description: "Get started with the OKX V5 API in Node.js and TypeScript using okx-api. Read Spot and perpetual market data, stream live prices, check balances, and place and cancel a demo limit order."
faq:
  - q: "How do I use the OKX API in Node.js?"
    a: "Install the okx-api package, create a RestClient and call a method such as getTicker(). Public market data works without credentials. Add your API key, secret and passphrase when you need account data or trading."
  - q: "What credentials does the OKX API need?"
    a: "Private requests need an API key, an API secret and the passphrase you set when creating that key. Restrict the key with a strict IP whitelist and grant only the minimum permissions needed."
  - q: "How do I test the OKX API without real funds?"
    a: "Create separate API credentials in OKX Demo Trading and set demoTrading: true on the SDK client. Live trading is the default, and live and demo credentials are not interchangeable."
  - q: "Can the same OKX SDK read Spot and perpetual futures data?"
    a: "Yes. RestClient methods such as getTicker() work for both. Spot instruments use IDs such as BTC-USDT, and perpetual swaps add -SWAP, as in BTC-USDT-SWAP."
  - q: "How do I know whether an OKX order was accepted?"
    a: "Check the sCode of each order result as well as catching request errors. An sCode of 0 means OKX accepted the request. Check the order's state separately to see whether it filled."
---

# OKX API in Node.js and TypeScript

To use the OKX API in Node.js, install the open-source [`okx-api`](https://www.npmjs.com/package/okx-api) SDK from Siebly and create a `RestClient`. The SDK provides typed methods for the OKX V5 API, signs private requests, and manages WebSocket connections. TypeScript definitions are included.

This guide takes you through a complete integration: read market prices, the order book, candles and perpetual funding, stream live prices, check your account balance, and then place and cancel a limit order in demo trading. The first two steps need no API key. If you only want a single request, see the shorter [Node.js quickstart](/getting-started).

## What you need for each task {#api-overview}

| Task | SDK client and method | API key needed |
| --- | --- | --- |
| Current prices | `RestClient.getTicker()` | No |
| Order book | `RestClient.getOrderBook()` | No |
| Candles | `RestClient.getCandles()` | No |
| Price and quantity rules | `RestClient.getInstruments()` | No |
| Perpetual funding rate | `RestClient.getFundingRate()` | No |
| Live prices | `WebsocketClient.subscribe()` | No for public channels |
| Account balances | `RestClient.getBalance()` | Yes |
| Place, check and cancel orders | `RestClient.submitOrder()`, `RestClient.getOrderDetails()`, `RestClient.cancelOrder()` | Yes |

## Install the OKX SDK {#install}

Use Node.js 24, which can run TypeScript files directly.

```sh
mkdir okx-api-guide
cd okx-api-guide
npm init -y
npm pkg set type=module
npm install okx-api
npm install --save-dev typescript @types/node
```

The SDK chooses the exchange hosts from its configuration, so your code does not need to set any URLs.

## Read OKX market data {#market-data}

Save this program as `okx-market-data.ts`. It reads the BTC-USDT Spot ticker, order book, hourly candles and trading rules, plus the BTC-USDT perpetual ticker and funding rate.

<<< @/../examples/okx-api-nodejs-market-data.ts

Run it and check its types:

```sh
npx tsc --noEmit --strict --target es2022 --module nodenext --skipLibCheck --types node okx-market-data.ts
node okx-market-data.ts
```

OKX identifies markets with an instrument ID, `instId`. Spot pairs join the two currencies with a hyphen, such as `BTC-USDT`. Perpetual swaps add `-SWAP`, such as `BTC-USDT-SWAP`.

On success, REST methods return the response's `data` array. OKX represents prices and quantities as decimal strings. Keep them as strings when sending orders. Candle timestamps are in milliseconds, and the last field of each candle indicates whether that candle is complete.

To compare Spot and perpetual swaps across several assets or export all live markets, use the [OKX market data monitor](https://docs.siebly.com/okx/guides/market-data.html#okx-market-data-api).

The [SQLite candle synchroniser](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html#historical-candles) uses OKX `getHistoricCandles()` to download up to 300 candles per request. Select `--exchanges okx` for OKX only. Daily candles use OKX `1Dutc`, and subsequent runs retrieve only missing intervals.

## Stream live OKX prices {#live-prices}

For continuously updated prices, subscribe to a WebSocket channel. Save this as `okx-stream.ts` and run `node okx-stream.ts`.

<<< @/../examples/okx-api-nodejs-stream.ts

The program prints BTC-USDT and ETH-USDT Spot prices for 15 seconds and then closes. It adds its listeners before subscribing. A `response` event reports whether OKX accepted the subscription. Use `Promise.all()` with `subscribe()`, because the SDK returns an array of promises. For more channels, see [WebSocket streams](/guides/websockets).

## Read your OKX account balance {#account-balance}

Create a dedicated OKX API key for this application. Apply a strict IP whitelist containing only the addresses of your server, and grant the minimum permissions needed: read permission is enough for balances. Leave withdrawals disabled, and store the key, secret and passphrase in a private `.env` file or a secret manager. The passphrase is the one you chose when creating the API key, not your account password.

```dotenv
OKX_API_KEY=your_api_key
OKX_API_SECRET=your_api_secret
OKX_API_PASSPHRASE=your_api_passphrase
```

Save the following as `okx-account.ts`.

<<< @/../examples/okx-api-nodejs-account.ts

Add `.env` to `.gitignore`, then run the program:

```sh
echo .env >> .gitignore
node --env-file=.env okx-account.ts
```

The SDK signs the request. `getBalance()` reads your trading account, and the example prints only currencies with a nonzero cash balance. By default it uses the live account. To read a demo account, put demo credentials in the same variables and add `OKX_DEMO=true` to the file.

## Place and cancel an OKX limit order in demo trading {#place-order}

[Demo trading](/guides/testing-environments#demo-trading) uses simulated funds and separate API keys. Create a demo key with read and trade permissions only, and restrict it with a strict IP whitelist. Leave withdrawals disabled.

Save this program as `okx-order.ts`.

<<< @/../examples/okx-api-nodejs-order.ts

First, print the order without sending it. The price and quantity below are illustrative; use values that match the current market and the trading rules from the first step.

```sh
OKX_ORDER_SIZE=0.001 OKX_LIMIT_PRICE=20000 node okx-order.ts
```

To send the order to demo trading, add your demo credentials to `.env`.

```dotenv
OKX_DEMO_API_KEY=your_demo_api_key
OKX_DEMO_API_SECRET=your_demo_api_secret
OKX_DEMO_API_PASSPHRASE=your_demo_api_passphrase
OKX_ORDER_SIZE=0.001
OKX_LIMIT_PRICE=20000
```

Then place the order, check its status and cancel it:

```sh
node --env-file=.env okx-order.ts place
OKX_CLIENT_ORDER_ID=the_printed_client_order_id node --env-file=.env okx-order.ts status
OKX_CLIENT_ORDER_ID=the_printed_client_order_id node --env-file=.env okx-order.ts cancel
```

The order is a post-only limit buy for Spot, using `tdMode: 'cash'`. Its `clOrdId` is your own identifier, up to 32 letters and digits. In a real application, save this identifier before sending the order.

Check each result's `sCode`. A request can resolve even when OKX rejected the individual order. An accepted order has not necessarily filled, so use its `state` to check progress.

If an order request times out, look up the client order ID with the `status` command or in open orders and order history before trying again, because the original order may have reached the exchange. Start [Private account updates](/guides/private-streams) before placing orders if you need continuous tracking.

The order program always uses demo trading when it sends a request. Before moving your own integration to live trading, use a separate live key with a strict IP whitelist and the minimum permissions needed for trading, and leave withdrawals disabled. The examples use the global OKX service. If your account belongs to a regional OKX service, set the same `market` on all clients as described in [Configuration](/guides/configuration). See also [Order management](/guides/orders).

## Handle OKX API errors and rate limits

| Problem | What to check |
| --- | --- |
| Authentication or signature error | The key, secret and passphrase belong together and to the selected environment and regional service, the server address is on the IP whitelist, and the server clock is synchronised. |
| Invalid order | The instrument, price tick, quantity step and minimum size returned by `getInstruments()`, and your available balance. |
| Rate limit | Pause requests, use WebSocket streams for live data, and retry read requests with bounded backoff. |
| Timeout while placing an order | Resolve the original order's status using its `clOrdId` before sending another one. |

With the default settings, the SDK usually rejects failed API requests with the response body, which is a plain object rather than an `Error`. Log the operation and error codes rather than whole error objects. See [Error handling](/guides/errors) and [Production usage](/guides/production).

## Frequently asked questions

### How do I use the OKX API in Node.js?

Install the okx-api package, create a RestClient and call a method such as getTicker(). Public market data works without credentials. Add your API key, secret and passphrase when you need account data or trading.

### What credentials does the OKX API need?

Private requests need an API key, an API secret and the passphrase you set when creating that key. Restrict the key with a strict IP whitelist and grant only the minimum permissions needed.

### How do I test the OKX API without real funds?

Create separate API credentials in OKX Demo Trading and set demoTrading: true on the SDK client. Live trading is the default, and live and demo credentials are not interchangeable.

### Can the same OKX SDK read Spot and perpetual futures data?

Yes. RestClient methods such as getTicker() work for both. Spot instruments use IDs such as BTC-USDT, and perpetual swaps add -SWAP, as in BTC-USDT-SWAP.

### How do I know whether an OKX order was accepted?

Check the sCode of each order result as well as catching request errors. An sCode of 0 means OKX accepted the request. Check the order's state separately to see whether it filled.

## Where to go next

- [Draw a OKX market depth chart and liquidity heatmap](https://docs.siebly.com/hyperliquid/guides/crypto-depth-chart-api.html)
- [OKX API reference](/reference)
- [Create, secure and check an OKX API key](/guides/api-key)
- [OKX SDK overview on Siebly.com](https://siebly.com/sdk/okx/)
- [OKX JavaScript tutorial on Siebly.io](https://siebly.io/sdk/okx/javascript/tutorial)
- [Bybit API in Node.js and TypeScript](https://docs.siebly.com/bybit/guides/bybit-api-nodejs.html)
- [Use crypto exchange APIs in TypeScript across 10 exchanges](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html)
- [Migrate older crypto exchange npm packages](https://docs.siebly.com/binance/guides/crypto-exchange-npm-migration.html)

## Add other exchanges to an OKX application

- [List crypto trading pairs and map symbols](https://docs.siebly.com/hyperliquid/guides/crypto-trading-pairs-api.html)
- [Get Bitcoin and crypto prices](https://docs.siebly.com/hyperliquid/guides/crypto-price-api.html)
- [Stream live crypto prices over WebSocket](https://docs.siebly.com/hyperliquid/guides/crypto-websocket-api.html)
- [Read crypto portfolio balances](https://docs.siebly.com/hyperliquid/guides/crypto-portfolio-api.html)
- [Place, check and cancel crypto orders](https://docs.siebly.com/hyperliquid/guides/crypto-trading-api.html)
- [Build a crypto trading bot for 10 exchanges](https://docs.siebly.com/binance/guides/crypto-trading-bot-typescript.html)
- [Connect TradingView webhooks to crypto exchanges](https://docs.siebly.com/hyperliquid/guides/tradingview-webhook.html)
- [Use crypto exchange data in an MCP server](https://docs.siebly.com/hyperliquid/guides/mcp-server.html)
- [Build an OKX MCP server](/guides/okx-mcp-server)
- [Build a crypto Discord bot for 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-discord-bot.html)
