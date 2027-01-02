---
title: "HTX API in Node.js and TypeScript: complete getting started guide"
titleTemplate: ":title | Siebly Docs"
description: "Get started with the HTX API in Node.js and TypeScript using @siebly/htx-api. Read Spot and Futures market data, stream live prices, check balances, and place and cancel a limit order."
faq:
  - q: "How do I use the HTX API in Node.js?"
    a: "Install the @siebly/htx-api package, create a SpotClient and call a method such as getTicker(). Public market data works without credentials. Add your API key and secret when you need account data or trading."
  - q: "How are HTX Spot and Futures symbols written?"
    a: "HTX Spot symbols are lowercase and have no separator, as in btcusdt. USDT-margined perpetual contracts are uppercase and use a hyphen, as in BTC-USDT. Use SpotClient or FuturesClient for the matching product."
  - q: "Where do I find my HTX Spot account ID?"
    a: "Call SpotClient.getAccounts() and select the active account whose type is spot. Use that account's id to read its balance and to place Spot orders. It is not the same as your user ID."
  - q: "Does the HTX SDK support a testnet?"
    a: "The released @siebly/htx-api clients use production services and do not expose a testnet or demo trading switch. Test your integration with public data, read-only account access and local dry runs."
  - q: "How do I know whether an HTX order filled?"
    a: "A returned order ID means HTX accepted the order. Query getOrderByClientId() or getOrder() and read the state and field-amount values, or follow private order updates, to see how much has filled."
---

# HTX API in Node.js and TypeScript

To use the HTX API in Node.js, install the open-source [`@siebly/htx-api`](https://www.npmjs.com/package/@siebly/htx-api) SDK from Siebly and create a `SpotClient`. The SDK provides typed methods for the HTX Spot and Futures APIs, signs private requests, and manages WebSocket connections, including the decompression of HTX market messages. TypeScript definitions are included.

This guide takes you through a complete integration: read market prices, the order book, candles and perpetual futures data, stream live prices, check your account balance, and then prepare, place and cancel a limit order. The first two steps need no API key. If you only want a single request, see the shorter [Node.js quickstart](/getting-started).

## What you need for each task {#api-overview}

| Task | SDK client and method | API key needed |
| --- | --- | --- |
| Current prices | `SpotClient.getTicker()` | No |
| Order book | `SpotClient.getMarketDepth()` | No |
| Candles | `SpotClient.getKlines()` | No |
| Price and quantity rules | `SpotClient.getMarketSymbolsSettings()` | No |
| Perpetual futures price and funding | `FuturesClient.getLinearSwapTicker()`, `FuturesClient.getLinearSwapFundingRate()` | No |
| Live prices | `WebsocketClient.subscribe()` | No for public channels |
| Account balances and open orders | `SpotClient.getAccounts()`, `SpotClient.getAccountBalance()`, `SpotClient.getOpenOrders()` | Yes |
| Place, check and cancel orders | `SpotClient.submitOrder()`, `SpotClient.getOrderByClientId()`, `SpotClient.cancelOrderByClientId()` | Yes |

## Install the HTX SDK {#install}

Use Node.js 24, which can run TypeScript files directly.

```sh
mkdir htx-api-guide
cd htx-api-guide
npm init -y
npm pkg set type=module
npm install @siebly/htx-api
npm install --save-dev typescript @types/node
```

The SDK chooses the exchange hosts from its configuration, so your code does not need to set any URLs.

## Read HTX market data {#market-data}

Save this program as `htx-market-data.ts`. It reads the btcusdt Spot ticker, order book, hourly candles and trading rules, plus the BTC-USDT perpetual futures contract.

<<< @/../examples/htx-api-nodejs-market-data.ts

Run it and check its types:

```sh
npx tsc --noEmit --strict --target es2022 --module nodenext --skipLibCheck --types node htx-market-data.ts
node htx-market-data.ts
```

REST methods return the response envelope. Ticker and order book responses keep their result in `tick`, while candles and symbol settings keep theirs in `data`. Spot symbols are lowercase without a separator, as in `btcusdt`. The corresponding USDT-margined perpetual contract is `BTC-USDT`. Its `contract_size` is the amount of the base currency represented by one contract.

HTX returns the newest Spot candle first. A candle's `id` is its start time in Unix seconds, so multiply by 1,000 before creating a JavaScript `Date`. The latest candle can still change. See [Public market data](/guides/market-data).

## Stream live HTX prices {#live-prices}

For continuously updated prices, subscribe to a WebSocket channel. Save this as `htx-stream.ts` and run `node htx-stream.ts`.

<<< @/../examples/htx-api-nodejs-stream.ts

The program prints btcusdt and ethusdt Spot prices for 15 seconds and then closes. It adds its listeners before subscribing and sends both topics on the `spotPublic` connection. HTX channel data arrives on the `message` event. For more frequently updated best bid and ask prices, subscribe to `market.btcusdt.bbo`, which contains `bid`, `bidSize`, `ask` and `askSize`. For more channels, see [WebSocket streams](/guides/websockets). To stream Spot and perpetual swaps together, use the [HTX WebSocket service](/guides/websockets#htx-websocket-service).

## Read your HTX account balance {#account-balance}

Create a dedicated HTX API key for this application. Apply a strict IP whitelist containing only the addresses of your server, and grant the minimum permissions needed: read-only access is enough for this step. Leave withdrawals and transfers disabled, and store the key and secret in a private `.env` file or a secret manager.

```dotenv
HTX_API_KEY=your_api_key
HTX_API_SECRET=your_api_secret
```

Save the following as `htx-account.ts`.

<<< @/../examples/htx-api-nodejs-account.ts

Add `.env` to `.gitignore`, then run the program:

```sh
echo .env >> .gitignore
node --env-file=.env htx-account.ts
```

The SDK signs each request. The example first finds your active Spot account, then reads its balances, printing only nonzero entries, and up to 100 open btcusdt Spot orders. HTX returns separate balance rows for available funds (`trade`) and funds reserved by open orders (`frozen`). Keep account output in private logs.

## Place and cancel an HTX limit order {#place-order}

[The HTX SDK uses live services](/guides/testing-environments#available-environments). Start with a local dry run, which checks your price and quantity and prints the order without contacting HTX.

Trading requires a key with Spot trading permission, as well as read permission to find the account and check the order. Apply a strict IP whitelist to this key as well, grant only those minimum permissions, and leave withdrawals disabled.

Save this program as `htx-order.ts`.

<<< @/../examples/htx-api-nodejs-order.ts

| Command | Behaviour |
| --- | --- |
| No command, or `dry-run` | Prints the order. Needs no credentials and sends no request. |
| `place-live` | Sends a **live order using real funds**. |
| `status` | Reads the order identified by `HTX_CLIENT_ORDER_ID`. |
| `cancel` | Requests cancellation of that order, then reads its status. |

First, print the order without sending it. The price and quantity below are illustrative; use values that match the current market and the trading rules from the first step.

```sh
HTX_LIMIT_PRICE=47000 HTX_ORDER_SIZE=0.0002 node htx-order.ts
```

Only when you want to place a live order, add your values to your trading key's `.env` file:

```dotenv
HTX_LIMIT_PRICE=47000
HTX_ORDER_SIZE=0.0002
```

Then run the commands one at a time:

```sh
node --env-file=.env htx-order.ts place-live
HTX_CLIENT_ORDER_ID=the_printed_client_order_id node --env-file=.env htx-order.ts status
HTX_CLIENT_ORDER_ID=the_printed_client_order_id node --env-file=.env htx-order.ts cancel
```

The order is a post-only Spot limit buy, using `type: 'buy-limit-maker'`. Choose a buy price slightly below the current best bid. Make sure the price has no more decimal places than `pp`, the quantity no more than `ap`, and the value of the order is at least `minov`. The program generates a `client-order-id` with `generateNewOrderID()` and prints it before sending the order. In a real application, save this identifier before sending the order.

An accepted order has not necessarily filled, so use `state` and the filled quantity, `field-amount`, to check progress. A cancellation request can race with a fill. If the order is still open immediately after cancelling, run `status` again shortly afterwards.

If an order request times out, look for the client order ID with `getOrderByClientId()` before trying again, because the original order may have reached the exchange. Start [Private account updates](/guides/private-streams) before placing orders if you need continuous tracking. See also [Spot order management](/guides/orders).

## Handle HTX API errors and rate limits

| Problem | What to check |
| --- | --- |
| Authentication or signature error | The key and secret belong together, the server address is on the IP whitelist, the server clock is synchronised, and the key has the required permissions. |
| Wrong client or symbol | Spot uses `SpotClient` and symbols such as `btcusdt`. USDT-margined perpetual contracts use `FuturesClient` and identifiers such as `BTC-USDT`. |
| Invalid order | The price and quantity precision and minimum order value returned by `getMarketSymbolsSettings()`, the Spot account ID and your available balance. |
| Rate limit | Pause requests, use WebSocket streams for live data, and retry read requests with bounded backoff. |
| Timeout while placing an order | Resolve the original order's status using its `client-order-id` before sending another one. |

HTX can return an exchange error in the response body even when the HTTP status is 200. The Spot error details are usually in `body['err-code']` and `body['err-msg']`. Log the operation and those fields rather than whole error objects. See [Error handling](/guides/errors) and [Production usage](/guides/production).

## Frequently asked questions

### How do I use the HTX API in Node.js?

Install the @siebly/htx-api package, create a SpotClient and call a method such as getTicker(). Public market data works without credentials. Add your API key and secret when you need account data or trading.

### How are HTX Spot and Futures symbols written?

HTX Spot symbols are lowercase and have no separator, as in btcusdt. USDT-margined perpetual contracts are uppercase and use a hyphen, as in BTC-USDT. Use SpotClient or FuturesClient for the matching product.

### Where do I find my HTX Spot account ID?

Call SpotClient.getAccounts() and select the active account whose type is spot. Use that account's id to read its balance and to place Spot orders. It is not the same as your user ID.

### Does the HTX SDK support a testnet?

The released @siebly/htx-api clients use production services and do not expose a testnet or demo trading switch. Test your integration with public data, read-only account access and local dry runs.

### How do I know whether an HTX order filled?

A returned order ID means HTX accepted the order. Query getOrderByClientId() or getOrder() and read the state and field-amount values, or follow private order updates, to see how much has filled.

## Where to go next

- [HTX API reference](/reference)
- [Create, secure and check an HTX API key](/guides/api-key)
- [HTX SDK overview on Siebly.com](https://siebly.com/sdk/htx/)
- [HTX JavaScript tutorial on Siebly.io](https://siebly.io/sdk/htx/javascript/tutorial)
- [Gate.io API in Node.js and TypeScript](https://docs.siebly.com/gateio/guides/gateio-api-nodejs.html)
- [Use crypto exchange APIs in TypeScript across 10 exchanges](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html)
- [Migrate older crypto exchange npm packages](https://docs.siebly.com/binance/guides/crypto-exchange-npm-migration.html)

## Add other exchanges to an HTX application

- [List crypto trading pairs and map symbols](https://docs.siebly.com/hyperliquid/guides/crypto-trading-pairs-api.html)
- [Get Bitcoin and crypto prices](https://docs.siebly.com/hyperliquid/guides/crypto-price-api.html)
- [Stream live crypto prices over WebSocket](https://docs.siebly.com/hyperliquid/guides/crypto-websocket-api.html)
- [Read crypto portfolio balances](https://docs.siebly.com/hyperliquid/guides/crypto-portfolio-api.html)
- [Place, check and cancel crypto orders](https://docs.siebly.com/hyperliquid/guides/crypto-trading-api.html)
- [Build a crypto trading bot for 10 exchanges](https://docs.siebly.com/binance/guides/crypto-trading-bot-typescript.html)
- [Connect TradingView webhooks to crypto exchanges](https://docs.siebly.com/hyperliquid/guides/tradingview-webhook.html)
- [Use crypto exchange data in an MCP server](https://docs.siebly.com/hyperliquid/guides/mcp-server.html)
- [Build an HTX MCP server](/guides/htx-mcp-server)
- [Build a crypto Discord bot for 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-discord-bot.html)
