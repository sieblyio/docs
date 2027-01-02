---
title: "KuCoin API in Node.js and TypeScript: complete getting started guide"
titleTemplate: ":title | Siebly Docs"
description: "Get started with the KuCoin API in Node.js and TypeScript using kucoin-api. Read Spot and Futures market data, stream live prices, check balances, and validate, place and cancel a limit order."
faq:
  - q: "How do I use the KuCoin API in Node.js?"
    a: "Install the kucoin-api package, create a SpotClient and call a method such as getTicker(). Public market data works without credentials. Add your API key, secret and passphrase when you need account data or trading."
  - q: "Why does KuCoin Futures use XBTUSDTM for Bitcoin?"
    a: "KuCoin Futures uses contract identifiers such as XBTUSDTM for its Bitcoin perpetual contract quoted in USDT. Spot uses BTC-USDT. Pass the identifier that matches the product, using SpotClient or FuturesClient."
  - q: "Can I test a KuCoin order without placing it?"
    a: "Yes. SpotClient.submitHFOrderTest() checks a signed order request without sending it to the matching engine. You can also print the order locally without credentials."
  - q: "Why are my KuCoin funds missing from the trading account?"
    a: "KuCoin separates Classic account balances into main and trade accounts. The getBalances() method returns each account entry with its type. Spot orders use funds in the trade account."
  - q: "How do I know whether a KuCoin order filled?"
    a: "A returned order ID means KuCoin accepted the order. Query getHFOrderDetailsByClientOid() or follow private order updates to check whether the order is active and how much of it has filled."
---

# KuCoin API in Node.js and TypeScript

To use the KuCoin API in Node.js, install the open-source [`kucoin-api`](https://www.npmjs.com/package/kucoin-api) SDK from Siebly and create a `SpotClient`. The SDK provides typed methods for the KuCoin Spot and Futures APIs, signs private requests, and manages WebSocket connections. TypeScript definitions are included.

This guide takes you through a complete integration: read market prices, the order book, candles and perpetual futures data, stream live prices, check your account balance, and then validate, place and cancel a limit order. The first two steps need no API key. If you only want a single request, see the shorter [Node.js quickstart](/getting-started). The private examples use Classic accounts; for a Unified Trading Account, see [SDK clients](/clients).

## What you need for each task {#api-overview}

| Task | SDK client and method | API key needed |
| --- | --- | --- |
| Current prices | `SpotClient.getTicker()`, `SpotClient.get24hrStats()` | No |
| Order book | `SpotClient.getOrderBookLevel20()` | No |
| Candles | `SpotClient.getKlines()` | No |
| Price and quantity rules | `SpotClient.getSymbols()` | No |
| Perpetual futures price and funding | `FuturesClient.getSymbol()` | No |
| Live prices | `WebsocketClient.subscribe()` | No for public channels |
| Account balances and open orders | `SpotClient.getBalances()`, `SpotClient.getHFActiveOrdersPaginated()` | Yes |
| Place, check and cancel orders | `SpotClient.submitHFOrder()`, `SpotClient.getHFOrderDetailsByClientOid()`, `SpotClient.cancelHFOrderByClientOId()` | Yes |

## Install the KuCoin SDK {#install}

Use Node.js 24, which can run TypeScript files directly.

```sh
mkdir kucoin-api-guide
cd kucoin-api-guide
npm init -y
npm pkg set type=module
npm install kucoin-api
npm install --save-dev typescript @types/node
```

The SDK chooses the exchange hosts from its configuration, so your code does not need to set any URLs.

## Read KuCoin market data {#market-data}

Save this program as `kucoin-market-data.ts`. It reads the BTC-USDT Spot ticker, 24-hour statistics, order book, hourly candles and trading rules, plus the BTC perpetual futures contract.

<<< @/../examples/kucoin-api-nodejs-market-data.ts

Run it and check its types:

```sh
npx tsc --noEmit --strict --target es2022 --module nodenext --skipLibCheck --types node kucoin-market-data.ts
node kucoin-market-data.ts
```

REST methods return an envelope containing `code` and `data`. Read the result from `data`. Spot symbols separate the base and quote currencies with a hyphen, as in `BTC-USDT`. The corresponding Futures contract is `XBTUSDTM`.

KuCoin returns the newest Spot candle first, and the close price comes before the high and low prices. Candle timestamps are Unix seconds, so multiply by 1,000 before creating a JavaScript `Date`. The latest candle can still change. See [Public market data](/guides/market-data).

## Stream live KuCoin prices {#live-prices}

For continuously updated prices, subscribe to a WebSocket channel. Save this as `kucoin-stream.ts` and run `node kucoin-stream.ts`.

<<< @/../examples/kucoin-api-nodejs-stream.ts

The program prints BTC-USDT and ETH-USDT Spot prices for 15 seconds and then closes. It adds its listeners before subscribing and sends both topics on the `spotPublicV1` connection. The SDK obtains the WebSocket connection token automatically, including for public channels. A `welcome` response means the connection is open; an `ack` response confirms a subscription. For more channels, see [WebSocket streams](/guides/websockets). To stream several Spot and Futures markets together, use the [KuCoin WebSocket service](/guides/websockets#kucoin-websocket-service), which includes order books, trades, candles, a dashboard and CSV export.

## Read your KuCoin account balance {#account-balance}

Create a dedicated KuCoin API key for this application. Apply a strict IP whitelist containing only the addresses of your server, and grant the minimum permissions needed: read-only access is enough for this step. Leave withdrawals and transfers disabled, and store the key, secret and passphrase in a private `.env` file or a secret manager. The passphrase is the one you set when creating the API key.

```dotenv
KUCOIN_API_KEY=your_api_key
KUCOIN_API_SECRET=your_api_secret
KUCOIN_API_PASSPHRASE=your_api_passphrase
KUCOIN_API_REGION=global
```

Set `KUCOIN_API_REGION` to `global`, `EU` or `AU`, according to the region of your KuCoin account. If you omit it, the example uses `global`.

Save the following as `kucoin-account.ts`.

<<< @/../examples/kucoin-api-nodejs-account.ts

Add `.env` to `.gitignore`, then run the program:

```sh
echo .env >> .gitignore
node --env-file=.env kucoin-account.ts
```

The SDK signs each request. The example reads the account balances, printing only nonzero entries, and then the open BTC-USDT Spot orders, reading up to five pages. The same currency can appear more than once because KuCoin keeps separate `main` and `trade` accounts. The `holds` field is the amount reserved, for example by open orders. Keep account output in private logs.

## Validate, place and cancel a KuCoin limit order {#place-order}

[The KuCoin SDK uses live services](/guides/testing-environments#available-environments). Start with a local dry run, then ask KuCoin to check the signed request without placing the order.

Trading requires a key with Spot trading permission, as well as read permission to check the order. Apply a strict IP whitelist to this key as well, grant only those minimum permissions, and leave withdrawals disabled.

Save this program as `kucoin-order.ts`.

<<< @/../examples/kucoin-api-nodejs-order.ts

| Command | Behaviour |
| --- | --- |
| No command, or `dry-run` | Prints the order. Needs no credentials and sends no request. |
| `validate` | Sends a signed test request to KuCoin. Places no order. |
| `place-live` | Sends a **live order using real funds**. |
| `status` | Reads the order identified by `KUCOIN_CLIENT_ORDER_ID`. |
| `cancel` | Requests cancellation of that order, then reads its status. |

First, print the order without sending it. The price and quantity below are illustrative; use values that match the current market and the trading rules from the first step.

```sh
KUCOIN_LIMIT_PRICE=48200 KUCOIN_ORDER_SIZE=0.0002 node kucoin-order.ts
```

To validate your values with KuCoin, add them to your trading key's `.env` file.

```dotenv
KUCOIN_LIMIT_PRICE=48200
KUCOIN_ORDER_SIZE=0.0002
```

```sh
node --env-file=.env kucoin-order.ts validate
```

Only when you want to place a live order, run:

```sh
node --env-file=.env kucoin-order.ts place-live
KUCOIN_CLIENT_ORDER_ID=the_printed_client_order_id node --env-file=.env kucoin-order.ts status
KUCOIN_CLIENT_ORDER_ID=the_printed_client_order_id node --env-file=.env kucoin-order.ts cancel
```

The program uses KuCoin's high-frequency (HF) Spot order endpoints. The order is a post-only limit buy for Spot, using `postOnly: true`. Choose a buy price slightly below the current best bid, within the price range indicated by `priceLimitRate`, and make sure the price and size match `priceIncrement` and `baseIncrement`. Its `clientOid` is your own identifier, generated as 32 hexadecimal characters. In a real application, save this identifier before sending the order. Validation does not reserve funds or simulate a fill.

An accepted order has not necessarily filled, so use `active` and the filled size, `dealSize`, to check progress. A cancellation request can race with a fill. If the order is still active immediately after cancelling, run `status` again shortly afterwards.

If an order request times out, look for the client order ID with `getHFOrderDetailsByClientOid()` before trying again, because the original order may have reached the exchange. Start [Private account updates](/guides/private-streams) before placing orders if you need continuous tracking. See also [Spot order management](/guides/orders).

## Handle KuCoin API errors and rate limits

| Problem | What to check |
| --- | --- |
| Authentication or signature error | The key, secret and passphrase belong together, `apiRegion` matches the account, the server address is on the IP whitelist, the server clock is synchronised, and the key has the required permissions. |
| Wrong client | Classic Spot uses `SpotClient`, Classic Futures uses `FuturesClient`, and a Unified Trading Account uses `UnifiedAPIClient`. |
| Invalid order | The price and quantity increments, minimum size, minimum funds and allowed price range returned by `getSymbols()`, and your available trade account balance. |
| Rate limit | Pause requests, use WebSocket streams for live data, and retry read requests with bounded backoff. |
| Timeout while placing an order | Resolve the original order's status using its `clientOid` before sending another one. |

With the default settings, the SDK rejects responses whose code is not `200000`, even when the HTTP status indicates success. The exchange error code is in `body.code`, while the outer `code` is the HTTP status. Log the operation and error codes rather than whole error objects. See [Error handling](/guides/errors) and [Production usage](/guides/production).

## Frequently asked questions

### How do I use the KuCoin API in Node.js?

Install the kucoin-api package, create a SpotClient and call a method such as getTicker(). Public market data works without credentials. Add your API key, secret and passphrase when you need account data or trading.

### Why does KuCoin Futures use XBTUSDTM for Bitcoin?

KuCoin Futures uses contract identifiers such as XBTUSDTM for its Bitcoin perpetual contract quoted in USDT. Spot uses BTC-USDT. Pass the identifier that matches the product, using SpotClient or FuturesClient.

### Can I test a KuCoin order without placing it?

Yes. SpotClient.submitHFOrderTest() checks a signed order request without sending it to the matching engine. You can also print the order locally without credentials.

### Why are my KuCoin funds missing from the trading account?

KuCoin separates Classic account balances into main and trade accounts. The getBalances() method returns each account entry with its type. Spot orders use funds in the trade account.

### How do I know whether a KuCoin order filled?

A returned order ID means KuCoin accepted the order. Query getHFOrderDetailsByClientOid() or follow private order updates to check whether the order is active and how much of it has filled.

## Where to go next

- [KuCoin API reference](/reference)
- [Create, secure and check a KuCoin API key](/guides/api-key)
- [KuCoin SDK overview on Siebly.com](https://siebly.com/sdk/kucoin/)
- [KuCoin JavaScript tutorial on Siebly.io](https://siebly.io/sdk/kucoin/javascript/tutorial)
- [Coinbase API in Node.js and TypeScript](https://docs.siebly.com/coinbase/guides/coinbase-api-nodejs.html)
- [Use crypto exchange APIs in TypeScript across 10 exchanges](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html)
- [Migrate older crypto exchange npm packages](https://docs.siebly.com/binance/guides/crypto-exchange-npm-migration.html)

## Add other exchanges to a KuCoin application

- [List crypto trading pairs and map symbols](https://docs.siebly.com/hyperliquid/guides/crypto-trading-pairs-api.html)
- [Get Bitcoin and crypto prices](https://docs.siebly.com/hyperliquid/guides/crypto-price-api.html)
- [Stream live crypto prices over WebSocket](https://docs.siebly.com/hyperliquid/guides/crypto-websocket-api.html)
- [Read crypto portfolio balances](https://docs.siebly.com/hyperliquid/guides/crypto-portfolio-api.html)
- [Place, check and cancel crypto orders](https://docs.siebly.com/hyperliquid/guides/crypto-trading-api.html)
- [Build a crypto trading bot for 10 exchanges](https://docs.siebly.com/binance/guides/crypto-trading-bot-typescript.html)
- [Connect TradingView webhooks to crypto exchanges](https://docs.siebly.com/hyperliquid/guides/tradingview-webhook.html)
- [Use crypto exchange data in an MCP server](https://docs.siebly.com/hyperliquid/guides/mcp-server.html)
- [Build a KuCoin MCP server](/guides/kucoin-mcp-server)
- [Build a crypto Discord bot for 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-discord-bot.html)
