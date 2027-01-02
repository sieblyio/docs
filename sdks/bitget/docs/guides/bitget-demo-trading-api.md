---
title: "Bitget Demo Trading API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Use the Bitget API for demo trading in TypeScript. List demo Spot and Futures markets, read balances and positions, test limit orders with virtual funds and stream WebSocket updates with bitget-api."
faq:
  - q: "Does Bitget have a testnet or demo trading API?"
    a: "Bitget has a demo trading environment that uses virtual funds. Set demoTrading: true on RestClientV3 and WebsocketClientV3 from bitget-api to connect to it through the Unified Trading Account API."
  - q: "Do I need an API key to read Bitget demo market data?"
    a: "Public demo instruments, tickers, order books, candles and trades can be read with new RestClientV3({ demoTrading: true }) and no API key."
  - q: "Can I use my production Bitget API key for demo trading?"
    a: "Use a separate demo API key. Switch to Demo mode in Bitget and create the key in the API key management settings. Bitget currently requires KYC for this setup."
  - q: "What is the Bitget API passphrase?"
    a: "The passphrase is the value you chose when creating the API key. Pass it as apiPass together with apiKey and apiSecret."
  - q: "Does setting demo trading on REST also change WebSocket connections?"
    a: "Each client has its own configuration. Set demoTrading: true on both the REST client and every WebSocket client used by the application."
  - q: "Does cancelling a demo order reverse a fill?"
    a: "No. Cancelling removes the unfilled remainder of an order. Check the order status after cancelling to see the total filled quantity."
---

# Bitget Demo Trading API in TypeScript and Node.js {#bitget-demo-trading-api}

Set `demoTrading: true` on the clients from [`bitget-api`](https://www.npmjs.com/package/bitget-api), Siebly's open-source Bitget TypeScript SDK, to use Bitget demo trading. The SDK adds the demo trading header to REST requests and selects the demo WebSocket connections. This guide uses the Unified Trading Account (UTA) API for Spot and USDT futures.

## Bitget demo trading methods {#methods}

| Task | SDK method | Demo API key needed |
| --- | --- | --- |
| List demo markets and trading rules | `getInstruments()` | No |
| Read prices, order books and recent trades | `getTickers()`, `getOrderBook()`, `getFills()` | No |
| Download hourly candles | `getCandles()`, `getHistoryCandles()` | No |
| Read futures funding and open interest | `getCurrentFundingRate()`, `getOpenInterest()` | No |
| Read balances, orders, fills and positions | `getBalances()`, `getUnfilledOrders()`, `getHistoryOrders()`, `getTradeFills()`, `getCurrentPosition()` | Yes |
| Place, amend and cancel orders | `submitNewOrder()`, `modifyOrder()`, `cancelOrder()` | Yes |
| Stream market and account updates | `WebsocketClientV3.subscribe()` | Only for private channels |

## Install the Bitget SDK {#install}

Use Node.js 24 or later:

```sh
mkdir bitget-demo-trading
cd bitget-demo-trading
npm init -y
npm pkg set type=module
npm install bitget-api
npm install --save-dev typescript @types/node
```

Save the [complete program](#complete-program) as `bitget-demo-trading-api.ts`. List the markets available in demo trading:

```sh
node bitget-demo-trading-api.ts markets
node bitget-demo-trading-api.ts markets --category USDT-FUTURES --format csv --out bitget-demo-markets.csv
```

Demo trading lists fewer markets than production. The UTA demo API uses the same symbol names as production, such as `BTCUSDT`. Check the returned list before sending an order. The default category is `SPOT`, and the default symbol is `BTCUSDT`.

## Create a Bitget demo API key {#authentication}

Log in to Bitget, switch to Demo mode and open API Key Management in the personal centre. Create a demo API key there, following [Bitget's demo trading instructions](https://www.bitget.com/docs/uta/demo-trading/rest-api). Bitget currently requires KYC to use demo trading.

Store the demo credentials in `.env.demo`:

```dotenv
BITGET_DEMO_API_KEY=your_demo_api_key
BITGET_DEMO_API_SECRET=your_demo_api_secret
BITGET_DEMO_API_PASSPHRASE=your_demo_api_passphrase
```

Add `.env.demo` to `.gitignore`. Apply a strict IP whitelist and grant only the minimum permissions required. Use read-only permission to check balances and orders, add trading permission only when placing, amending or cancelling orders, and leave withdrawals disabled.

The program reads only the `BITGET_DEMO_` variables and always enables demo trading on its clients. It never falls back to production credentials.

## Read Bitget demo prices, order books and candles {#market-data}

```sh
node bitget-demo-trading-api.ts market --category SPOT --symbol BTCUSDT
node bitget-demo-trading-api.ts market --category USDT-FUTURES --symbol BTCUSDT
node bitget-demo-trading-api.ts compare --category SPOT --symbol BTCUSDT
node bitget-demo-trading-api.ts candles --count 300 --format csv --out bitget-demo-candles.csv
```

The `market` command returns the trading rules, latest price, five levels on each side of the order book and ten recent public trades. For USDT futures, it also returns the mark price, index price, funding rate and open interest.

The `compare` command requests the same ticker from demo trading and from the public production API. It sends no credentials to either environment. Demo prices and liquidity can differ from production.

The `candles` command downloads up to 2,000 hourly candles, requesting recent candles first and then older history. It removes duplicate timestamps and sorts the result from oldest to newest. If `complete` is `false`, Bitget returned fewer candles than requested. The latest candle can still be open.

Add `--out` and a file name to save JSON or CSV. The program refuses to overwrite an existing file.

## Read demo balances, positions and fills {#account}

```sh
node --env-file=.env.demo bitget-demo-trading-api.ts account --category SPOT --symbol BTCUSDT
node --env-file=.env.demo bitget-demo-trading-api.ts account --category USDT-FUTURES --symbol BTCUSDT --out bitget-demo-account.json
```

Both commands read the unified account's balances and position mode. The futures command also reads open positions. Open orders and order history are filtered by the selected market. The fills request reads recent fills for the whole category, and the program keeps those for the selected symbol.

Each paginated list reads up to ten pages of 100 records. A list with `complete: false` stopped at the page limit or encountered a repeated cursor. With `--format csv`, the account command exports balances only.

## Place, amend and cancel Bitget demo orders {#orders}

Preview a post-only limit order without an API key:

```sh
node bitget-demo-trading-api.ts order --category SPOT --side buy
node bitget-demo-trading-api.ts order --category USDT-FUTURES --side sell
```

The preview calculates a price about 0.5% below the best bid for a buy, or above the best ask for a sell. When you omit the quantity, it calculates the smallest quantity that meets the market's minimum quantity and order value. It checks price and quantity precision, futures increments and the limit price range. This is a local check; Bitget performs its own checks when the order is submitted.

To submit a demo order, add `--execute`:

```sh
node --env-file=.env.demo bitget-demo-trading-api.ts order --category SPOT --side buy --execute
```

Set your own values with `--price` and `--quantity`. Buy prices must be below the current best bid, and sell prices must be above the current best ask. All orders use `timeInForce: 'post_only'`.

For futures, the program reads the account's position mode before submitting. In one-way mode, a buy or sell opens or increases that side unless you add `--reduce-only`. In hedge mode, a buy opens a long position and a sell opens a short position by default. To close part of a long position in hedge mode, use a sell with `--reduce-only --position-side long`. To close part of a short position, use a buy with `--reduce-only --position-side short`.

The program prints a client order ID to standard error before sending the order. Use that ID in the following commands, and use the same category and symbol as the original order:

```sh
node --env-file=.env.demo bitget-demo-trading-api.ts status --client-id YOUR_CLIENT_ORDER_ID
node --env-file=.env.demo bitget-demo-trading-api.ts amend --client-id YOUR_CLIENT_ORDER_ID --price YOUR_NEW_PRICE
node --env-file=.env.demo bitget-demo-trading-api.ts amend --client-id YOUR_CLIENT_ORDER_ID --price YOUR_NEW_PRICE --execute
node --env-file=.env.demo bitget-demo-trading-api.ts cancel --client-id YOUR_CLIENT_ORDER_ID --execute
node --env-file=.env.demo bitget-demo-trading-api.ts status --client-id YOUR_CLIENT_ORDER_ID
```

Amendments and cancellations also require `--execute` before sending a change. Without it, they show the current order and the proposed request. Part of an order may fill before its cancellation is accepted, so read the final status afterwards.

If a submission times out, the program does not retry it. Check the client order ID with `status`, and look through open orders and order history, before creating another order.

## Stream Bitget demo WebSocket updates {#websocket}

```sh
node bitget-demo-trading-api.ts watch --category USDT-FUTURES --symbol BTCUSDT --seconds 20
node --env-file=.env.demo bitget-demo-trading-api.ts watch --private --seconds 60
```

Public subscriptions receive tickers, top-five order book snapshots and public trades. Order book and trade channels send messages when the selected market changes, so a short listening period can end without updates from every channel.

Private subscriptions receive account, order, fill and position updates for the demo account and write those updates to standard error. Start the private stream in a separate terminal before placing an order to follow its progress. The SDK reconnects and restores subscriptions. After a reconnect, run `account` to recover changes missed while disconnected.

## Serve Bitget demo market data locally {#serve}

```sh
node bitget-demo-trading-api.ts serve --port 8080
```

In another terminal:

```sh
curl 'http://127.0.0.1:8080/markets?category=SPOT'
curl 'http://127.0.0.1:8080/market?category=USDT-FUTURES&symbol=BTCUSDT'
curl 'http://127.0.0.1:8080/candles?symbol=ETHUSDT&count=100'
```

The server listens on `127.0.0.1` and accepts GET requests for public demo market data. It has no account or order endpoints.

## Import the Bitget demo functions {#import}

Save this as `read-bitget-demo.ts` beside the complete program:

```ts
import {
  createDemoClient,
  makeMarket,
  readMarket,
} from "./bitget-demo-trading-api.ts";

const client = createDemoClient();
const market = await readMarket(client, makeMarket("USDT-FUTURES", "BTCUSDT"));
console.log(market.ticker);
```

Run `node read-bitget-demo.ts`. To check the types of the complete program:

```sh
npx tsc --noEmit --strict --target es2022 --module nodenext --skipLibCheck --allowImportingTsExtensions --types node bitget-demo-trading-api.ts read-bitget-demo.ts
```

## Bitget demo trading errors {#errors}

| Problem | What to check |
| --- | --- |
| Authentication error | Use the key, secret and passphrase from the same demo API key. Check the IP whitelist and the key's permissions. |
| `40034` or `25100` for a symbol | The symbol is unavailable in that demo category. Run `markets` and choose a listed symbol. |
| Order rejected | Check `status` and the error code. The price may be outside the allowed range, or the demo account may have insufficient funds. |
| Account request fails with a Classic account | The program uses UTA clients. See [SDK clients](/clients#match-the-account-and-api-generation) for Classic clients. |
| Updates arrive from production | Set `demoTrading: true` on the WebSocket client separately from REST. |

See [Bitget SDK errors](/guides/errors) for rate limits and other error responses.

## Bitget demo trading API questions {#faq}

### Does Bitget have a testnet or demo trading API?
Bitget has a demo trading environment that uses virtual funds. Set `demoTrading: true` on `RestClientV3` and `WebsocketClientV3` from `bitget-api` to connect to it through the Unified Trading Account API.

### Do I need an API key to read Bitget demo market data?
Public demo instruments, tickers, order books, candles and trades can be read with `new RestClientV3({ demoTrading: true })` and no API key.

### Can I use my production Bitget API key for demo trading?
Use a separate demo API key. Switch to Demo mode in Bitget and create the key in the API key management settings. Bitget currently requires KYC for this setup.

### What is the Bitget API passphrase?
The passphrase is the value you chose when creating the API key. Pass it as `apiPass` together with `apiKey` and `apiSecret`.

### Does setting demo trading on REST also change WebSocket connections?
Each client has its own configuration. Set `demoTrading: true` on both the REST client and every WebSocket client used by the application.

### Does cancelling a demo order reverse a fill?
No. Cancelling removes the unfilled remainder of an order. Check the order status after cancelling to see the total filled quantity.

## Complete Bitget demo trading API program {#complete-program}

<<< @/../examples/bitget-demo-trading-api.ts

## Related Bitget guides {#related}

- [Bitget API in Node.js and TypeScript](/guides/bitget-api-nodejs)
- [Bitget testing environments](/guides/testing-environments): UTA and Classic demo configuration.
- [Bitget Spot API](/guides/bitget-spot-api) and [Bitget Futures API](/guides/bitget-futures-api)
- [Bitget WebSocket API](/guides/websockets)
- [Crypto testnet API for 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-testnet-api.html)
- [Bitget TypeScript SDK on Siebly.com](https://siebly.com/sdk/bitget/)
- [Bitget JavaScript tutorial on Siebly.io](https://siebly.io/sdk/bitget/javascript/tutorial)
