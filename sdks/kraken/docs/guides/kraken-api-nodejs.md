---
title: "Kraken API in Node.js and TypeScript: complete getting started guide"
titleTemplate: ":title | Siebly Docs"
description: "Get started with the Kraken API in Node.js and TypeScript using @siebly/kraken-api. Read Spot and Futures market data, stream live prices, check balances, and validate, place and cancel a limit order."
faq:
  - q: "How do I use the Kraken API in Node.js?"
    a: "Install the @siebly/kraken-api package, create a SpotClient and call a method such as getTicker(). Public market data works without credentials. Add your API key and secret when you need account data or trading."
  - q: "Why does Kraken return XXBTZUSD instead of XBTUSD?"
    a: "XBTUSD is an alternative name for Kraken's Bitcoin and US dollar pair. Spot REST responses can use the canonical name XXBTZUSD. Read the keys of the returned result object instead of assuming that they match the name you requested."
  - q: "Does the Kraken API have a testnet?"
    a: "Kraken Spot has no public testnet, and the public Futures demo environment has been retired. You can print an order locally or send it with validate: true to have Kraken check it without placing it."
  - q: "Can the same Kraken SDK read Spot and Futures data?"
    a: "Yes. Use SpotClient for Spot markets and DerivativesClient for Futures markets. Private Futures requests need separate Futures API credentials."
  - q: "How do I know whether a Kraken order filled?"
    a: "A returned transaction ID means Kraken accepted the order. Follow private execution updates or query the order with getOrders() to check its status and executed volume."
---

# Kraken API in Node.js and TypeScript

To use the Kraken API in Node.js, install the open-source [`@siebly/kraken-api`](https://www.npmjs.com/package/@siebly/kraken-api) SDK from Siebly and create a `SpotClient`. The SDK provides typed methods for the Kraken Spot and Futures APIs, signs private requests, and manages WebSocket connections. TypeScript definitions are included.

This guide takes you through a complete integration: read market prices, the order book, candles and perpetual futures data, stream live prices, check your account balance, and then validate, place and cancel a limit order. The first two steps need no API key. If you only want a single request, see the shorter [Node.js quickstart](/getting-started).

## What you need for each task {#api-overview}

| Task | SDK client and method | API key needed |
| --- | --- | --- |
| Current prices | `SpotClient.getTicker()` | No |
| Order book | `SpotClient.getOrderBook()` | No |
| Candles | `SpotClient.getCandles()` | No |
| Price and quantity rules | `SpotClient.getAssetPairs()` | No |
| Perpetual futures price and funding | `DerivativesClient.getTicker()` | No |
| Live prices | `WebsocketClient.subscribe()` | No for public channels |
| Account balances and open orders | `SpotClient.getAccountBalance()`, `SpotClient.getOpenOrders()` | Yes |
| Place, check and cancel orders | `SpotClient.submitOrder()`, `SpotClient.getOrders()`, `SpotClient.cancelOrder()` | Yes |

## Install the Kraken SDK {#install}

Use Node.js 24, which can run TypeScript files directly.

```sh
mkdir kraken-api-guide
cd kraken-api-guide
npm init -y
npm pkg set type=module
npm install @siebly/kraken-api
npm install --save-dev typescript @types/node
```

The SDK chooses the exchange hosts from its configuration, so your code does not need to set any URLs.

## Read Kraken market data {#market-data}

Save this program as `kraken-market-data.ts`. It reads the BTC/USD Spot ticker, order book, hourly candles and trading rules, plus the BTC/USD perpetual futures ticker.

<<< @/../examples/kraken-api-nodejs-market-data.ts

Run it and check its types:

```sh
npx tsc --noEmit --strict --target es2022 --module nodenext --skipLibCheck --types node kraken-market-data.ts
node kraken-market-data.ts
```

Kraken Spot REST returns market data in `result`, keyed by pair name. A request for `XBTUSD` returns data under `XXBTZUSD`, so the example reads the entries of the object. The ticker returned by Kraken uses compact fields: `a` is the ask, `b` is the bid and `c` is the last trade. In `v`, `h` and `l`, the first value is for today since midnight UTC and the second is for the last 24 hours.

Kraken represents Spot prices and quantities as decimal strings. Keep them as strings when sending orders. Spot REST candle timestamps are Unix time in seconds. The candle response also includes a `last` cursor, and the final candle is the one still open.

Futures responses have a different structure. `DerivativesClient.getTicker()` returns the contract data directly as `ticker`. Private Futures requests need separate Futures API credentials. See [SDK clients](/clients).

## Stream live Kraken prices {#live-prices}

For continuously updated prices, subscribe to a WebSocket channel. Save this as `kraken-stream.ts` and run `node kraken-stream.ts`.

<<< @/../examples/kraken-api-nodejs-stream.ts

The program prints BTC/USD and ETH/USD Spot prices for 15 seconds and then closes. It adds its listeners before subscribing. Spot WebSocket v2 uses symbols such as `BTC/USD` rather than the REST name `XBTUSD`. By default, the ticker channel sends the current price and then updates after trades. A `response` event reports whether Kraken accepted the subscription. For more channels, see [WebSocket streams](/guides/websockets).

## Read your Kraken account balance {#account-balance}

Create a dedicated Kraken Spot API key for this application. Apply a strict IP whitelist containing only the addresses of your server, and grant the minimum permissions needed: query funds and query open orders permissions are enough for this step. Leave withdrawals disabled, and store the key and secret in a private `.env` file or a secret manager. Use the secret exactly as Kraken provided it, including its base64 encoding.

```dotenv
KRAKEN_API_KEY=your_api_key
KRAKEN_API_SECRET=your_api_secret
```

Save the following as `kraken-account.ts`.

<<< @/../examples/kraken-api-nodejs-account.ts

Add `.env` to `.gitignore`, then run the program:

```sh
echo .env >> .gitignore
node --env-file=.env kraken-account.ts
```

The SDK signs each request and supplies the nonce. The example reads the balance first and then the open orders, sending the two private requests one after the other so that their nonces arrive in order. It prints only assets with a nonzero balance. Use separate keys for independently running services where appropriate.

## Validate, place and cancel a Kraken limit order {#place-order}

[Kraken Spot has no public testnet](/guides/testing-environments#available-environments). Start with a local dry run, then ask Kraken to validate the order without placing it.

Trading requires a Spot key that can create, query and cancel orders. Apply a strict IP whitelist to this key as well, grant only those minimum permissions, and leave withdrawals disabled.

Save this program as `kraken-order.ts`.

<<< @/../examples/kraken-api-nodejs-order.ts

| Command | Behaviour |
| --- | --- |
| No command, or `dry-run` | Prints the order. Needs no credentials and sends no request. |
| `validate` | Asks Kraken to validate the order. Places no order. |
| `place-live` | Sends a **live order using real funds**. |
| `status` | Reads the order in `KRAKEN_ORDER_ID`. |
| `cancel` | Reads that order, then requests its cancellation. |

First, print the order without sending it. The price and quantity below are illustrative; use values that match the current market and the trading rules from the first step.

```sh
KRAKEN_ORDER_PRICE=20000 KRAKEN_ORDER_VOLUME=0.0002 node kraken-order.ts
```

To validate the same values with Kraken, add them to your trading key's `.env` file.

```dotenv
KRAKEN_ORDER_PRICE=20000
KRAKEN_ORDER_VOLUME=0.0002
```

```sh
node --env-file=.env kraken-order.ts validate
```

Only when you want to place a live order, run:

```sh
node --env-file=.env kraken-order.ts place-live
KRAKEN_ORDER_ID=the_returned_order_id node --env-file=.env kraken-order.ts status
KRAKEN_ORDER_ID=the_returned_order_id node --env-file=.env kraken-order.ts cancel
```

The order is a post-only limit buy for Spot, using `oflags: 'post'`. Its `cl_ord_id` is your own identifier, generated as 32 hexadecimal characters. In a real application, save this identifier before sending the order. Validation does not reserve funds or simulate a fill.

Save the order ID from `result.txid`. An accepted order has not necessarily filled, so use its `status` and executed volume, `vol_exec`, to check progress. A cancellation request can race with a fill, so check the final status after cancelling.

If an order request times out, look for the client order ID with `getOpenOrders()` and `getClosedOrders()` before trying again, because the original order may have reached the exchange. Start [Private account updates](/guides/private-streams) before placing orders if you need continuous tracking. See also [Order management](/guides/orders).

## Handle Kraken API errors and rate limits

| Problem | What to check |
| --- | --- |
| Authentication or signature error | The key and secret belong together and to the selected product (Spot or Futures), the server address is on the IP whitelist, and the key has the required permissions. |
| Invalid nonce | Private requests using the same key are coordinated across processes and sent in order. |
| Invalid order | The price and volume precision, tick size, minimum volume and minimum cost returned by `getAssetPairs()`, and your available balance. |
| Rate limit | Pause requests, use WebSocket streams for live data, and retry read requests with bounded backoff. |
| Timeout while placing an order | Resolve the original order's status using its `cl_ord_id` before sending another one. |

With the default settings, the SDK rejects Spot responses that contain errors, even when the HTTP status indicates success. Spot exchange errors are in `body.error`. Log the operation and error codes rather than whole error objects. See [Error handling](/guides/errors) and [Production usage](/guides/production).

## Frequently asked questions

### How do I use the Kraken API in Node.js?

Install the @siebly/kraken-api package, create a SpotClient and call a method such as getTicker(). Public market data works without credentials. Add your API key and secret when you need account data or trading.

### Why does Kraken return XXBTZUSD instead of XBTUSD?

XBTUSD is an alternative name for Kraken's Bitcoin and US dollar pair. Spot REST responses can use the canonical name XXBTZUSD. Read the keys of the returned result object instead of assuming that they match the name you requested.

### Does the Kraken API have a testnet?

Kraken Spot has no public testnet, and the public Futures demo environment has been retired. You can print an order locally or send it with validate: true to have Kraken check it without placing it.

### Can the same Kraken SDK read Spot and Futures data?

Yes. Use SpotClient for Spot markets and DerivativesClient for Futures markets. Private Futures requests need separate Futures API credentials.

### How do I know whether a Kraken order filled?

A returned transaction ID means Kraken accepted the order. Follow private execution updates or query the order with getOrders() to check its status and executed volume.

## Where to go next

- [Draw a Kraken market depth chart and liquidity heatmap](https://docs.siebly.com/hyperliquid/guides/crypto-depth-chart-api.html)
- [Kraken xStocks API for tokenised stocks and ETFs](/guides/kraken-xstocks-api)
- [Kraken API reference](/reference)
- [Create, secure and check a Kraken API key](/guides/api-key)
- [Kraken SDK overview on Siebly.com](https://siebly.com/sdk/kraken/)
- [Kraken JavaScript tutorial on Siebly.io](https://siebly.io/sdk/kraken/javascript/tutorial)
- [Coinbase API in Node.js and TypeScript](https://docs.siebly.com/coinbase/guides/coinbase-api-nodejs.html)
- [Use crypto exchange APIs in TypeScript across 10 exchanges](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html)
- [Migrate older crypto exchange npm packages](https://docs.siebly.com/binance/guides/crypto-exchange-npm-migration.html)

## Add other exchanges to a Kraken application

- [List crypto trading pairs and map symbols](https://docs.siebly.com/hyperliquid/guides/crypto-trading-pairs-api.html)
- [Get Bitcoin and crypto prices](https://docs.siebly.com/hyperliquid/guides/crypto-price-api.html)
- [Stream live crypto prices over WebSocket](https://docs.siebly.com/hyperliquid/guides/crypto-websocket-api.html)
- [Read crypto portfolio balances](https://docs.siebly.com/hyperliquid/guides/crypto-portfolio-api.html)
- [Place, check and cancel crypto orders](https://docs.siebly.com/hyperliquid/guides/crypto-trading-api.html)
- [Build a crypto trading bot for 10 exchanges](https://docs.siebly.com/binance/guides/crypto-trading-bot-typescript.html)
- [Connect TradingView webhooks to crypto exchanges](https://docs.siebly.com/hyperliquid/guides/tradingview-webhook.html)
- [Use crypto exchange data in an MCP server](https://docs.siebly.com/hyperliquid/guides/mcp-server.html)
- [Build a Kraken MCP server](/guides/kraken-mcp-server)
- [Build a crypto Discord bot for 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-discord-bot.html)
