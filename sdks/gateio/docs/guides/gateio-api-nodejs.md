---
title: "Gate.io API in Node.js and TypeScript: complete getting started guide"
titleTemplate: ":title | Siebly Docs"
description: "Get started with the Gate.io API in Node.js and TypeScript using gateio-api. Read Spot and Futures market data, stream live prices, check balances, and place and cancel a limit order on TestNet."
faq:
  - q: "How do I use the Gate.io API in Node.js?"
    a: "Install the gateio-api package, create a RestClient and call a method such as getSpotTicker(). Public market data works without credentials. Add your API key and secret when you need account data or trading."
  - q: "How are Gate.io Spot and Futures symbols written?"
    a: "Both use an underscore between the currencies, as in BTC_USDT. Futures methods also need a settlement currency, such as usdt, and futures quantities are measured in contracts rather than in the base currency."
  - q: "Does the Gate.io SDK support TestNet?"
    a: "Yes. Set useTestnet to true and use API credentials created in Gate.io TestNet. TestNet and live accounts have separate credentials and balances."
  - q: "Where is the data in a Gate.io REST response?"
    a: "REST methods return the response body directly. Depending on the method, the result is an object or an array, so do not look for a shared data wrapper."
  - q: "How do I know whether a Gate.io order filled?"
    a: "An order response does not by itself mean the order filled. Read the order with getSpotOrder() and check its status, left and filled_amount fields, or follow private order updates."
---

# Gate.io API in Node.js and TypeScript

To use the Gate.io API in Node.js, install the open-source [`gateio-api`](https://www.npmjs.com/package/gateio-api) SDK from Siebly and create a `RestClient`. The SDK provides typed methods for the Gate.io APIv4 Spot and Futures APIs, signs private requests, and manages WebSocket connections. TypeScript definitions are included.

This guide takes you through a complete integration: read market prices, the order book, candles and perpetual futures data, stream live prices, check your account balance, and then place and cancel a limit order on TestNet. The first two steps need no API key. If you only want a single request, see the shorter [Node.js quickstart](/getting-started).

## What you need for each task {#api-overview}

| Task | SDK client and method | API key needed |
| --- | --- | --- |
| Current prices | `RestClient.getSpotTicker()` | No |
| Order book | `RestClient.getSpotOrderBook()` | No |
| Candles | `RestClient.getSpotCandles()` | No |
| Price and quantity rules | `RestClient.getSpotCurrencyPair()` | No |
| Perpetual futures price and funding | `RestClient.getFuturesContract()`, `RestClient.getFuturesTickers()` | No |
| Live prices | `WebsocketClient.subscribe()` | No for public channels |
| Account balances and open orders | `RestClient.getSpotAccounts()`, `RestClient.getSpotOrders()` | Yes |
| Place, check and cancel orders | `RestClient.submitSpotOrder()`, `RestClient.getSpotOrder()`, `RestClient.cancelSpotOrder()` | Yes |

## Install the Gate.io SDK {#install}

Use Node.js 24, which can run TypeScript files directly.

```sh
mkdir gateio-api-guide
cd gateio-api-guide
npm init -y
npm pkg set type=module
npm install gateio-api
npm install --save-dev typescript @types/node
```

The SDK chooses the exchange hosts from its configuration, so your code does not need to set any URLs.

## Read Gate.io market data {#market-data}

Save this program as `gateio-market-data.ts`. It reads the BTC_USDT Spot ticker, order book, hourly candles and trading rules, plus the BTC perpetual futures contract settled in USDT.

<<< @/../examples/gateio-api-nodejs-market-data.ts

Run it and check its types:

```sh
npx tsc --noEmit --strict --target es2022 --module nodenext --skipLibCheck --types node gateio-market-data.ts
node gateio-market-data.ts
```

REST methods return the response body directly, as an object or an array. Spot and Futures both name Bitcoin against Tether `BTC_USDT`. Futures methods also take `settle`, which selects the settlement currency. Futures order sizes are numbers of contracts: multiply a contract quantity by the contract's `quanto_multiplier` to convert it to the base currency.

Gate.io returns Spot candles from oldest to newest. Their timestamps are Unix seconds, so multiply by 1,000 before creating a JavaScript `Date`. The last field of each candle indicates whether that interval has closed. See [Public market data](/guides/market-data). For multiple markets and longer ranges, [download Gate.io historical data](/guides/market-data#gateio-historical-data) as CSV or JSON.

## Stream live Gate.io prices {#live-prices}

For continuously updated prices, subscribe to a WebSocket channel. Save this as `gateio-stream.ts` and run `node gateio-stream.ts`.

<<< @/../examples/gateio-api-nodejs-stream.ts

The program prints BTC_USDT and ETH_USDT Spot prices for 15 seconds and then closes. It adds its listeners before subscribing and sends both pairs in one subscription to `spot.tickers` on the `spotV4` connection. For futures channels, use the matching futures connection, such as `perpFuturesUSDTV4`. For more channels, see [WebSocket streams](/guides/websockets).

## Read your Gate.io account balance {#account-balance}

Create a dedicated API key in Gate.io TestNet for this application. Apply a strict IP whitelist containing only the addresses of your server, and grant the minimum permissions needed: read-only Spot access is enough for this step. Leave withdrawals disabled, and store the key and secret in a private `.env` file or a secret manager. Live API keys do not work on TestNet.

```dotenv
GATEIO_TESTNET_API_KEY=your_testnet_api_key
GATEIO_TESTNET_API_SECRET=your_testnet_api_secret
```

Save the following as `gateio-account.ts`.

<<< @/../examples/gateio-api-nodejs-account.ts

Add `.env` to `.gitignore`, then run the program:

```sh
echo .env >> .gitignore
node --env-file=.env gateio-account.ts
```

The SDK signs each request. The example reads the Spot balances, printing only nonzero entries, and then the open BTC_USDT Spot orders, reading up to five pages. The `locked` field is the amount reserved, for example by open orders. Keep account output in private logs.

## Place and cancel a Gate.io limit order {#place-order}

This step uses [Gate.io TestNet](/guides/testing-environments#testnet), so it does not use real funds. Start with a local dry run.

To place and cancel orders, use a separate TestNet key with Spot read and trading permissions. Apply a strict IP whitelist to this key as well, grant only those minimum permissions, and leave withdrawals disabled.

Save this program as `gateio-order.ts`.

<<< @/../examples/gateio-api-nodejs-order.ts

| Command | Behaviour |
| --- | --- |
| No command, or `dry-run` | Prints the order. Needs no credentials and sends no request. |
| `place-testnet` | Sends an order to Gate.io TestNet. |
| `status` | Reads the order identified by `GATEIO_ORDER_ID`, or by `GATEIO_CLIENT_ORDER_ID` if no order ID is set. |
| `cancel` | Requests cancellation of that order, then reads its status. |

First, print the order without sending it. The price and quantity below are illustrative; use values that match the current TestNet market and the trading rules.

```sh
GATEIO_LIMIT_PRICE=47000 GATEIO_ORDER_SIZE=0.0002 node gateio-order.ts
```

Then add your chosen values to your TestNet `.env` file and place the order:

```dotenv
GATEIO_LIMIT_PRICE=47000
GATEIO_ORDER_SIZE=0.0002
```

```sh
node --env-file=.env gateio-order.ts place-testnet
GATEIO_ORDER_ID=the_printed_order_id node --env-file=.env gateio-order.ts status
GATEIO_ORDER_ID=the_printed_order_id node --env-file=.env gateio-order.ts cancel
```

The order is a post-only Spot limit buy, using `time_in_force: 'poc'`. Choose a buy price slightly below the current TestNet best bid. If the price would match an existing order immediately, Gate.io cancels the post-only order. Make sure the price has no more decimal places than `precision`, the quantity no more than `amount_precision`, and the order meets `min_base_amount` and `min_quote_amount`.

The `text` field is your own identifier and must begin with `t-`, followed by at most 28 letters, digits, underscores, hyphens or dots. In a real application, save this identifier before sending the order. Gate.io supports lookups by custom text while an order is pending and for one hour after it finishes, so keep the exchange order ID for later queries.

An accepted order can still fill before you cancel it, and a cancellation request can race with a fill. Check `status` and the remaining quantity in `left` after cancelling.

If an order request times out, look for the client order ID with `getSpotOrder()` before trying again, because the original order may have reached the exchange. Start [Private account updates](/guides/private-streams) before placing orders if you need continuous tracking. See also [Spot order management](/guides/orders).

To use a live account, create a client with your live credentials and without `useTestnet: true`. Orders on that client use real funds.

## Handle Gate.io API errors and rate limits

| Problem | What to check |
| --- | --- |
| Authentication or signature error | The key and secret belong together, they were created for the environment you selected, the server address is on the IP whitelist, the server clock is synchronised, and the key has the required permissions. |
| Wrong client settings | Futures methods need the correct `settle` value, and futures streams need a futures connection key. |
| Invalid order | The price and quantity precision, minimum amounts and trading status returned by `getSpotCurrencyPair()`, the current TestNet price, and your available balance. |
| Rate limit | Pause requests, use WebSocket streams for live data, and retry read requests with bounded backoff. |
| Timeout while placing an order | Resolve the original order's status using its `text` identifier before sending another one. |

Gate.io error details are usually in `body.label` and `body.message`. Log the operation and those fields rather than whole error objects. See [Error handling](/guides/errors) and [Production usage](/guides/production).

## Frequently asked questions

### How do I use the Gate.io API in Node.js?

Install the gateio-api package, create a RestClient and call a method such as getSpotTicker(). Public market data works without credentials. Add your API key and secret when you need account data or trading.

### How are Gate.io Spot and Futures symbols written?

Both use an underscore between the currencies, as in BTC_USDT. Futures methods also need a settlement currency, such as usdt, and futures quantities are measured in contracts rather than in the base currency.

### Does the Gate.io SDK support TestNet?

Yes. Set useTestnet to true and use API credentials created in Gate.io TestNet. TestNet and live accounts have separate credentials and balances.

### Where is the data in a Gate.io REST response?

REST methods return the response body directly. Depending on the method, the result is an object or an array, so do not look for a shared data wrapper.

### How do I know whether a Gate.io order filled?

An order response does not by itself mean the order filled. Read the order with getSpotOrder() and check its status, left and filled_amount fields, or follow private order updates.

## Where to go next

- [Gate.io API reference](/reference)
- [Create, secure and check a Gate.io API key](/guides/api-key)
- [Gate.io SDK overview on Siebly.com](https://siebly.com/sdk/gateio/)
- [Gate.io JavaScript tutorial on Siebly.io](https://siebly.io/sdk/gate/javascript/tutorial)
- [KuCoin API in Node.js and TypeScript](https://docs.siebly.com/kucoin/guides/kucoin-api-nodejs.html)
- [Use crypto exchange APIs in TypeScript across 10 exchanges](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html)
- [Migrate older crypto exchange npm packages](https://docs.siebly.com/binance/guides/crypto-exchange-npm-migration.html)

## Add other exchanges to a Gate.io application

- [List crypto trading pairs and map symbols](https://docs.siebly.com/hyperliquid/guides/crypto-trading-pairs-api.html)
- [Get Bitcoin and crypto prices](https://docs.siebly.com/hyperliquid/guides/crypto-price-api.html)
- [Stream live crypto prices over WebSocket](https://docs.siebly.com/hyperliquid/guides/crypto-websocket-api.html)
- [Read crypto portfolio balances](https://docs.siebly.com/hyperliquid/guides/crypto-portfolio-api.html)
- [Place, check and cancel crypto orders](https://docs.siebly.com/hyperliquid/guides/crypto-trading-api.html)
- [Build a crypto trading bot for 10 exchanges](https://docs.siebly.com/binance/guides/crypto-trading-bot-typescript.html)
- [Connect TradingView webhooks to crypto exchanges](https://docs.siebly.com/hyperliquid/guides/tradingview-webhook.html)
- [Use crypto exchange data in an MCP server](https://docs.siebly.com/hyperliquid/guides/mcp-server.html)
- [Build a Gate.io MCP server](/guides/gateio-mcp-server)
- [Build a crypto Discord bot for 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-discord-bot.html)
