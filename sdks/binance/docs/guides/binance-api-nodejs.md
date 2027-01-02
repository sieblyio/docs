---
title: "Binance API: Spot and Futures market data, accounts and trading"
titleTemplate: ":title | Siebly Docs"
description: "Use the Binance API for Spot, USD-M Futures and COIN-M Futures. Read public market data, check order rules, stream prices and connect to accounts with the binance TypeScript and JavaScript SDK."
faq:
  - q: "How do I use the Binance API in Node.js?"
    a: "Install the binance package, create a MainClient and call a method such as getOrderBook(). Public market data works without credentials. Add an API key and secret only when you need account data or trading."
  - q: "Do I need a Binance API key to get prices?"
    a: "No. Prices, order books, candles and public WebSocket streams are available without an API key. Balances and orders require a key restricted with a strict IP whitelist and the minimum permissions needed."
  - q: "Does the Binance SDK support both Spot and Futures?"
    a: "Yes. Use MainClient for Spot, USDMClient for USD-M Futures and CoinMClient for COIN-M Futures. All three are included in the same binance package."
  - q: "How do I test the Binance API without real funds?"
    a: "Create credentials on Binance Spot Testnet and set testnet: true on the SDK client. The SDK also supports Binance Demo Trading with demoTrading: true. Use credentials created for the environment you select."
  - q: "Which client do I use for live Binance prices?"
    a: "Use WebsocketClient to subscribe to market streams. It reconnects after unexpected disconnects and restores subscriptions automatically."
  - q: "What is the Binance API?"
    a: "The Binance API is a set of REST and WebSocket interfaces for reading Binance market data, checking accounts and placing orders. Spot, USD-M Futures and COIN-M Futures have separate endpoints, and the binance package provides a client for each."
  - q: "Do I need to pay to use the Binance API?"
    a: "Public Binance market data can be read without an API key or a subscription. Binance applies rate limits to requests, and account queries and trading require API keys with appropriate permissions."
  - q: "What is the difference between Binance USD-M and COIN-M Futures APIs?"
    a: "USD-M Futures use USDMClient and are margined in currencies such as USDT or USDC. COIN-M Futures use CoinMClient and are margined in the underlying cryptocurrency. COIN-M order book quantities are numbers of contracts."
---

# Binance API: Spot and Futures market data, accounts and trading {#binance-api-in-node-js-and-typescript}

The Binance API gives applications access to Binance Spot and Futures markets through REST requests, WebSocket requests and live data streams. Public market data is available without an API key. To use the API from Node.js, install the open-source [`binance`](https://www.npmjs.com/package/binance) SDK from Siebly and create a `MainClient`. The SDK gives you typed methods for Binance Spot and Futures, signs private requests, and manages WebSocket connections. TypeScript definitions are included.

This guide walks through a complete integration: read market prices, the order book, candles and trading rules, stream live prices, check your account balance, and then place and cancel a limit order on Spot Testnet. The first two steps need no API key. If you only want a single request, see the shorter [Node.js quickstart](/getting-started).

## How the Binance API works {#binance-api-structure}

Binance runs separate APIs for Spot, USD-M Futures and COIN-M Futures. A symbol such as `BTCUSDT` exists on both Spot and USD-M Futures, with different trading rules and order books. Choose the client for the product before sending a request.

| Product | REST path prefix | SDK client | Order book quantity |
| --- | --- | --- | --- |
| Spot | `/api/v3` | `MainClient` | Base asset, such as BTC |
| USD-M Futures | `/fapi` | `USDMClient` | Base asset, such as BTC for BTCUSDT |
| COIN-M Futures | `/dapi` | `CoinMClient` | Number of contracts with a fixed face value |

Spot prices and Futures prices can differ because Futures contracts include funding payments or an expiry date. The Futures mark price is used to calculate unrealised profit and loss and to determine liquidations; the last price is the price of the most recent trade.

REST returns one response per HTTP request. [WebSocket streams](/guides/websockets) push updates, while the [WebSocket API](/guides/websocket-api) accepts individual requests over a connection. Signed requests include an API key, a timestamp and a signature. The SDK signs them and sends the key; [authentication](/guides/authentication) describes the supported key types.

## What you need for each task {#api-overview}

| Task | SDK client and method | API key needed |
| --- | --- | --- |
| Spot price | `MainClient.getSymbolPriceTicker()` | No |
| USD-M Futures price | `USDMClient.getSymbolPriceTicker()` | No |
| Order book | `MainClient.getOrderBook()` | No |
| Candles (klines) | `MainClient.getKlines()` | No |
| Price and quantity rules | `MainClient.getExchangeInfo()` | No |
| Live prices | `WebsocketClient.subscribeSpotSymbolBookTicker()` | No for public topics |
| Account balances | `MainClient.getAccountInformation()` | Yes |
| Place and cancel orders | `MainClient.submitNewOrder()`, `MainClient.cancelOrder()` | Yes |

## Install the Binance SDK {#install}

Use Node.js 24, which can run TypeScript files directly.

```sh
mkdir binance-api-guide
cd binance-api-guide
npm init -y
npm pkg set type=module
npm install binance
npm install --save-dev typescript @types/node
```

The SDK chooses the exchange hosts from its configuration, so your code does not need to set any URLs.

## Read Binance market data {#market-data}

Save this program as `binance-market-data.ts`. It reads the BTCUSDT Spot order book, hourly candles and trading rules, plus the BTCUSDT USD-M Futures price.

<<< @/../examples/binance-api-nodejs-market-data.ts

Run it and check its types:

```sh
npx tsc --noEmit --strict --target es2022 --module nodenext --skipLibCheck --types node binance-market-data.ts
node binance-market-data.ts
```

Binance returns klines as arrays. The first six values are the opening time, open, high, low, close and volume. Prices and quantities from most REST endpoints are strings. TypeScript narrows each trading rule by its `filterType`, which lets you read the price tick and quantity step without casting. For more Futures features, see the [Futures API guide](/guides/futures-api).

To download a longer history for several Spot and Futures markets, use the [Binance historical data downloader](https://docs.siebly.com/binance/guides/market-data.html#binance-historical-data).

## Stream live Binance prices {#stream}

Save this program as `binance-stream.ts`.

<<< @/../examples/binance-api-nodejs-stream.ts

Run it with `node binance-stream.ts`. It prints the best BTCUSDT Spot bid and ask at most once a second, for 15 seconds, and then closes. Add listeners before subscribing. The `formattedMessage` event provides readable field names. For more channels, see [WebSocket streams](/guides/websockets).

## Read your Binance account balance {#account-balance}

Create a dedicated Binance API key for this application. Apply a strict IP whitelist containing only the addresses of your server, and grant the minimum permissions needed: a read-only key is enough for balances. Keep withdrawals disabled, and store the key and secret in a private `.env` file or a secret manager.

```dotenv
BINANCE_API_KEY=your_api_key
BINANCE_API_SECRET=your_api_secret
```

Add `.env` to `.gitignore`. Save the following as `binance-account.ts`.

<<< @/../examples/binance-api-nodejs-account.ts

Run it with:

```sh
echo .env >> .gitignore
node --env-file=.env binance-account.ts
```

The SDK signs the request, and the program prints only assets with a nonzero balance. `free` is available to trade, while `locked` is held by open orders. By default it uses Mainnet. To read a Spot Testnet account, put Testnet credentials in the same variables and add `BINANCE_TESTNET=true` to the file.

## Place and cancel a Binance limit order on Testnet {#place-order}

[Spot Testnet](/guides/testing-environments#spot-testnet) is a separate environment with its own virtual balances and API keys. Create a dedicated Testnet key. Where the exchange supports it, restrict the key with a strict IP whitelist and grant only the minimum permissions needed, with withdrawals disabled.

Save this program as `binance-order.ts`.

<<< @/../examples/binance-api-nodejs-order.ts

First, print the order without sending it. The price and quantity are illustrative; choose values that match the current Testnet market and the trading rules from `getExchangeInfo()`.

```sh
BINANCE_ORDER_QTY=0.001 BINANCE_LIMIT_PRICE=20000 node binance-order.ts
```

To send the order to Testnet, use a private `.env` file:

```dotenv
BINANCE_TESTNET_API_KEY=your_testnet_api_key
BINANCE_TESTNET_API_SECRET=your_testnet_api_secret
BINANCE_ORDER_QTY=0.001
BINANCE_LIMIT_PRICE=20000
```

Then place and cancel the order:

```sh
node --env-file=.env binance-order.ts place
BINANCE_CLIENT_ORDER_ID=the_printed_client_order_id node --env-file=.env binance-order.ts cancel
```

`LIMIT_MAKER` makes the order post-only: it rests on the order book, or Binance rejects it if it would execute immediately. An accepted order has not necessarily filled. The program prints its own client order ID before sending the order. If the request times out, look up that identifier in your open orders and order history before trying again, because the original order may have reached Binance. In a real application, save the identifier to persistent storage before sending. For continuous tracking, start [account updates](/guides/private-streams) before placing orders.

This order program always uses Testnet. Before moving your own integration to Mainnet, use a separate Mainnet key with a strict IP whitelist and the minimum permissions needed for trading, and leave withdrawals disabled. See [Order management](/guides/orders) and [Demo trading](/guides/testing-environments#demo-trading).

## Read all three Binance products with one module {#binance-api-products}

Save the [complete module](#binance-api-products-program) as `binance-api-products.mts` after installing `binance`. Run it without arguments to read BTC on Spot, USD-M Futures and COIN-M Futures:

```sh
node binance-api-products.mts
node binance-api-products.mts snapshot coinm BTCUSD_PERP
node binance-api-products.mts snapshot usdm ETHUSDT --testnet
```

Each snapshot contains the last price, five order book levels on each side, three hourly candles and the market's trading rules. Futures snapshots also include the mark price, index price and, for perpetual contracts, the latest funding rate. If one product fails, the default command still prints the others.

For COIN-M Futures, the module converts contracts into the underlying asset:

- Contract value in the quote currency = number of contracts × contract size.
- Quantity of the base asset = contract value ÷ price.

A BTCUSD_PERP contract represents 100 USD, so you cannot add its order book quantity directly to a Spot quantity measured in BTC. The module caches the full Futures metadata for ten minutes because those clients download information for every contract.

### Check Binance order rules before sending an order {#check-binance-order}

```sh
node binance-api-products.mts check spot BTCUSDT 20000 0.001
node binance-api-products.mts check coinm BTCUSD_PERP 20000 1
```

The arguments after the product are the symbol, price and quantity. The check compares decimal strings against the price tick, quantity step, minimum and maximum values, and minimum order value when Binance provides one. It does not send an order. Binance can apply additional rules, such as percentage price filters and account limits, when you submit the order.

### Check the local clock {#binance-clock}

```sh
node binance-api-products.mts clock spot
```

`checkClock()` compares Binance server time with the midpoint between sending and receiving the request. A positive offset means Binance is ahead of the local clock. If signed requests fail with a timestamp error, synchronise your server clock or configure the SDK as described in [Binance API configuration](/guides/configuration).

### Serve Binance data as JSON {#binance-products-server}

```sh
node binance-api-products.mts serve
```

In another terminal:

```sh
curl 'http://127.0.0.1:8081/snapshot?product=spot&symbol=BTCUSDT'
curl 'http://127.0.0.1:8081/market?product=coinm&symbol=BTCUSD_PERP'
curl 'http://127.0.0.1:8081/clock?product=usdm'
curl 'http://127.0.0.1:8081/check-order?product=usdm&symbol=BTCUSDT&price=20000&quantity=0.01'
```

The server accepts read-only GET requests and listens on `127.0.0.1`. Set `PORT` to change the port. It rejects invalid products or order values with HTTP 400 and returns HTTP 503 when five requests are already running. Add `--testnet` or `--demo` to any command to use that environment instead of Mainnet.

To import the functions into an application, save the following beside the module:

```typescript
import { createBinanceProducts } from './binance-api-products.mts';

const binance = createBinanceProducts();
const snapshot = await binance.getSnapshot('usdm', 'BTCUSDT');
console.log(snapshot.lastPrice, snapshot.funding);
```

## Binance Spot and Futures module {#binance-api-products-program}

::: details Show binance-api-products.mts

<<< @/../examples/binance-api-products.ts

:::

## Handle Binance API errors and rate limits

| Problem | What to check |
| --- | --- |
| Invalid API key, IP address or permissions (error -2015) | The key belongs to the selected environment, permits the requested action, and allows your server's IP address. See [error -2015](/faq/why-does-binance-return-error-2015). |
| Timestamp outside the receive window | Synchronise the server clock. |
| Filter failure | The price tick, quantity step and minimum order value returned by `getExchangeInfo()`. |
| Rate limit (HTTP 429 or 418) | Pause requests, use WebSocket streams for live data, and retry read requests with bounded backoff. |
| Timeout while placing an order | Check the original order using its client order ID before sending another one. |

Log the operation and error messages rather than environment variables or whole error objects, which can include request details. See [Error handling](/guides/errors), [Rate limits](/guides/rate-limits) and [Production usage](/guides/production).

## Frequently asked questions

### How do I use the Binance API in Node.js?

Install the binance package, create a MainClient and call a method such as getOrderBook(). Public market data works without credentials. Add an API key and secret only when you need account data or trading.

### Do I need a Binance API key to get prices?

No. Prices, order books, candles and public WebSocket streams are available without an API key. Balances and orders require a key restricted with a strict IP whitelist and the minimum permissions needed.

### Does the Binance SDK support both Spot and Futures?

Yes. Use MainClient for Spot, USDMClient for USD-M Futures and CoinMClient for COIN-M Futures. All three are included in the same binance package.

### How do I test the Binance API without real funds?

Create credentials on Binance Spot Testnet and set testnet: true on the SDK client. The SDK also supports Binance Demo Trading with demoTrading: true. Use credentials created for the environment you select.

### Which client do I use for live Binance prices?

Use WebsocketClient to subscribe to market streams. It reconnects after unexpected disconnects and restores subscriptions automatically.

### What is the Binance API?

The Binance API is a set of REST and WebSocket interfaces for reading Binance market data, checking accounts and placing orders. Spot, USD-M Futures and COIN-M Futures have separate endpoints, and the binance package provides a client for each.

### Do I need to pay to use the Binance API?

Public Binance market data can be read without an API key or a subscription. Binance applies rate limits to requests, and account queries and trading require API keys with appropriate permissions.

### What is the difference between Binance USD-M and COIN-M Futures APIs?

USD-M Futures use USDMClient and are margined in currencies such as USDT or USDC. COIN-M Futures use CoinMClient and are margined in the underlying cryptocurrency. COIN-M order book quantities are numbers of contracts.

## Where to go next

- [Draw a Binance market depth chart and liquidity heatmap](https://docs.siebly.com/hyperliquid/guides/crypto-depth-chart-api.html)
- [Binance API reference](/reference)
- [Migrate from binance-api-node and node-binance-api](/guides/binance-sdk-migration)
- [Binance SDK overview on Siebly.com](https://siebly.com/sdk/binance/)
- [Create, secure and check a Binance API key](/guides/api-key)
- [Binance JavaScript tutorial on Siebly.io](https://siebly.io/sdk/binance/javascript/tutorial)
- [Hyperliquid API in Node.js and TypeScript](https://docs.siebly.com/hyperliquid/guides/hyperliquid-api-nodejs.html)
- [Use crypto exchange APIs in TypeScript across 10 exchanges](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html)

## Add other exchanges to a Binance application

- [Use crypto exchange APIs in TypeScript](/guides/crypto-exchange-api-typescript)
- [List crypto trading pairs and map symbols](https://docs.siebly.com/hyperliquid/guides/crypto-trading-pairs-api.html)
- [Get Bitcoin and crypto prices](https://docs.siebly.com/hyperliquid/guides/crypto-price-api.html)
- [Stream live crypto prices over WebSocket](https://docs.siebly.com/hyperliquid/guides/crypto-websocket-api.html)
- [Read crypto portfolio balances](https://docs.siebly.com/hyperliquid/guides/crypto-portfolio-api.html)
- [Place, check and cancel crypto orders](https://docs.siebly.com/hyperliquid/guides/crypto-trading-api.html)
- [Build a crypto trading bot for 10 exchanges](/guides/crypto-trading-bot-typescript)
- [Connect TradingView webhooks to crypto exchanges](https://docs.siebly.com/hyperliquid/guides/tradingview-webhook.html)
- [Use crypto exchange data in an MCP server](https://docs.siebly.com/hyperliquid/guides/mcp-server.html)
- [Build a Binance MCP server](/guides/binance-mcp-server)
- [Build a crypto Discord bot for 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-discord-bot.html)
