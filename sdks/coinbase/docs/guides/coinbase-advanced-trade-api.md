---
title: "Coinbase Advanced Trade API and Sandbox in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Build with the Coinbase Advanced Trade API in TypeScript and Node.js. Read market data, list accounts and fills, preview Spot orders, stream WebSocket updates and use the static sandbox."
faq:
  - q: "How do I connect to the Coinbase Advanced Trade API in Node.js?"
    a: "Install coinbase-api and create a CBAdvancedTradeClient. Its public methods read market data without credentials. For accounts and orders, pass a Coinbase Developer Platform (CDP) API key name and private key; the SDK creates and signs the JWT for each request."
  - q: "Does the Coinbase Advanced Trade API have a sandbox?"
    a: "Yes. Create CBAdvancedTradeClient with useSandbox: true to read static mock accounts, portfolios, orders and fills, or to inspect mock order responses. The sandbox needs no API key and does not match orders."
  - q: "Can I use WebSockets with the Coinbase Advanced Trade sandbox?"
    a: "No. Advanced Trade WebSocket subscriptions connect to production. Public production tickers and trades work without an API key. The user channel requires credentials."
  - q: "Which API key permissions does Coinbase Advanced Trade need?"
    a: "Use view permission to read accounts, portfolios, orders and fills. Add trade permission only for an application that submits, edits or cancels orders. This program does not need transfer permission."
  - q: "How can I preview a Coinbase Advanced Trade order without placing it?"
    a: "Call previewOrder() on CBAdvancedTradeClient. In the complete program, the preview command returns the preview and submits an order only when you add --execute. A production submission also requires --production and --confirm-live."
  - q: "Is Coinbase Exchange Sandbox the same as the Advanced Trade sandbox?"
    a: "No. Coinbase Exchange Sandbox is a separate service with its own account, API key, secret and passphrase. Use CBExchangeClient and the Exchange WebSocket feeds for that service."
  - q: "Why did the sandbox return 404 for a product request?"
    a: "The Advanced Trade sandbox mainly supports account, order and portfolio endpoints. Use a separate CBAdvancedTradeClient without useSandbox to read public production market data."
---

# Coinbase Advanced Trade API and Sandbox in TypeScript {#coinbase-advanced-trade-api}

Use `CBAdvancedTradeClient` from [`coinbase-api`](https://www.npmjs.com/package/coinbase-api), the Coinbase TypeScript SDK from [Siebly](https://siebly.io/), to call the Coinbase Advanced Trade REST API. Public market data is available without credentials. Account requests use a Coinbase Developer Platform (CDP) API key.

The [complete program](#complete-program) starts with the static Advanced Trade sandbox, so you can run its account commands before creating a key. Add `--production` to read your own account.

## Coinbase Advanced Trade data and SDK methods {#methods}

| Task | SDK method | Authentication |
| --- | --- | --- |
| List Spot and Futures products | `getPublicProducts()` | None |
| Read a product, order book and recent trades | `getPublicProduct()`, `getPublicProductBook()`, `getPublicMarketTrades()` | None |
| Download candles | `getPublicProductCandles()` | None |
| Read accounts and portfolios | `getAccounts()`, `getPortfolios()` | CDP key, or none in sandbox |
| Read orders and fills | `getOrders()`, `getOrder()`, `getFills()` | CDP key, or none in sandbox |
| Preview, submit, edit and cancel orders | `previewOrder()`, `submitOrder()`, `updateOrder()`, `cancelOrders()` | CDP key, or none in sandbox |
| Check key permissions | `getApiKeyPermissions()` | CDP key |
| Stream prices, trades and order updates | `WebsocketClient.subscribe()` | None for public channels; CDP key for `user` |

## Install the Coinbase SDK {#install}

Use Node.js 24 or later:

```sh
mkdir coinbase-advanced-trade
cd coinbase-advanced-trade
npm init -y
npm install coinbase-api
```

Save the [complete program](#complete-program) as `coinbase-advanced-trade-api.mts`, then run:

```sh
node coinbase-advanced-trade-api.mts report
```

The report contains mock balances, portfolios, orders and fills. Its `environment` field is `sandbox` and `mockData` is `true`.

## Coinbase Advanced Trade sandbox and production {#sandbox}

| Environment | Client configuration | Data returned |
| --- | --- | --- |
| Advanced Trade sandbox | `new CBAdvancedTradeClient({ useSandbox: true })` | Static mock responses for accounts, portfolios, orders and fills |
| Advanced Trade production | `new CBAdvancedTradeClient()` without a key for public data; pass a CDP key for private data | Current market data and your account's records |

In the program, `--production` selects your production account. Every other account command creates an unauthenticated sandbox client and ignores `COINBASE_API_KEY` and `COINBASE_API_SECRET`. The `products`, `market` and `candles` commands always read public production data because the [Advanced Trade sandbox](https://docs.cdp.coinbase.com/coinbase-app/advanced-trade-apis/sandbox) does not provide those product endpoints.

Sandbox orders do not change sandbox balances, and a submitted sandbox order will not appear as a new record in the order list. If you need the separate Coinbase Exchange sandbox, see [Coinbase testing environments](/guides/testing-environments).

## Authenticate with a Coinbase CDP API key {#authentication}

Create a CDP API key for Advanced Trade and store its name and private key in a private `.env` file:

```dotenv
COINBASE_API_KEY=organizations/your-organization/apiKeys/your-key
COINBASE_API_SECRET="your-full-PEM-private-key-with-\n-line-breaks"
```

Restrict the key with a strict IP whitelist and grant only the minimum permissions required. Use view permission for reading data, add trade permission only when submitting or changing orders, and leave transfer permission disabled. Exclude `.env` from source control.

```sh
node --env-file=.env coinbase-advanced-trade-api.mts report --production
```

The SDK signs REST requests automatically. The program converts literal `\n` sequences in the private key into newline characters before passing the key to either client. See the [Coinbase API key guide](/guides/api-key) for creating and checking a key.

## Read Coinbase products, order books and candles {#market-data}

```sh
node coinbase-advanced-trade-api.mts products --quote USD --limit 20
node coinbase-advanced-trade-api.mts products --type FUTURE --search BTC
node coinbase-advanced-trade-api.mts products --quote USD --format csv --out coinbase-products.csv
node coinbase-advanced-trade-api.mts market --product ETH-USD --limit 10
node coinbase-advanced-trade-api.mts candles --product BTC-USD --granularity ONE_MINUTE --limit 350 --format csv --out btc-minutes.csv
```

Products are sorted by identifier and include the size and price increments for each market. The `market` command returns the spread in quote currency and basis points, together with the requested order book levels and ten recent trades.

Candle requests return completed candles, oldest to newest. The default is 24 hourly candles. Set `--granularity` to `ONE_MINUTE`, `FIVE_MINUTE`, `FIFTEEN_MINUTE`, `THIRTY_MINUTE`, `ONE_HOUR`, `TWO_HOUR`, `FOUR_HOUR`, `SIX_HOUR` or `ONE_DAY`. Each request covers up to 300 intervals, and `--limit` accepts up to 2,000 candles. Coinbase can omit intervals in which no trades occurred.

## List Coinbase balances, orders and fills {#accounts}

```sh
node coinbase-advanced-trade-api.mts accounts --format csv
node coinbase-advanced-trade-api.mts orders --status OPEN
node coinbase-advanced-trade-api.mts orders --product BTC-USD --status CANCELLED
node coinbase-advanced-trade-api.mts fills --product BTC-USD --format csv --out fills.csv
```

The `accounts` CSV groups available and held funds by currency and adds them with exact decimal arithmetic. Currencies with a zero total are omitted from the balance totals. Pass `--portfolio <portfolio-id>` to read records for one portfolio; the `report` command lists portfolio identifiers.

These commands follow pagination cursors for up to 20 pages and remove duplicate records. Increase the limit with `--max-pages`, up to 100. A `complete` value of `false` means the command stopped at that limit or received a repeated cursor. The program also applies product and status filters locally to the returned records.

To read one order and its fills, copy an order `id` from the orders output:

```sh
node coinbase-advanced-trade-api.mts order --order YOUR_ORDER_ID
```

`--out` creates a new file and fails if the filename already exists.

## Preview and submit Coinbase Advanced Trade orders {#orders}

```sh
node coinbase-advanced-trade-api.mts preview --product BTC-USD --side BUY --size 0.001 --price 10000
node coinbase-advanced-trade-api.mts preview --product ETH-USD --side BUY --quote-size 10
```

The first command previews a post-only limit order. The second previews an immediate-or-cancel market buy of ETH worth 10 USD. Both commands send only a preview request. Order commands support Spot products.

Before sending the preview, the program reads the current production product rules. It checks order size limits and requires the size and price to match the product's increments. Add `--round-down` to round those values down instead of rejecting an unaligned order.

Validation errors appear in `preview.errors`, and the command exits with status 1. Sandbox previews contain static values, which do not depend on the size or price you entered. Test this error case without credentials:

```sh
node coinbase-advanced-trade-api.mts preview --product BTC-USD --size 0.001 --price 10000 --simulate-error
```

This sends Coinbase's `X-Sandbox: PreviewOrder_insufficient_fund` header and returns `PREVIEW_INSUFFICIENT_FUND`.

Add `--execute` to send a sandbox mock order after the preview succeeds:

```sh
node coinbase-advanced-trade-api.mts preview --product BTC-USD --size 0.001 --price 10000 --execute
```

For a production order, use the same command with production credentials and both confirmation options:

```sh
node --env-file=.env coinbase-advanced-trade-api.mts preview --product BTC-USD --size 0.001 --price 10000 --production --execute --confirm-live
```

Omit `--execute --confirm-live` to preview that order against your production account. Each submission generates a client order ID and prints it before sending the request. If the request fails without a response, look for that ID in your orders before sending another order.

## Edit and cancel Coinbase orders {#manage-orders}

```sh
node coinbase-advanced-trade-api.mts edit --order YOUR_ORDER_ID --price 10000 --size 0.001
node coinbase-advanced-trade-api.mts cancel --order YOUR_ORDER_ID
```

Without `--execute`, `edit` calls `updateOrderPreview()` and `cancel` reads the order. Add `--execute` to apply the change in sandbox, or `--production --execute --confirm-live` with your CDP key to change a production order. Check that the new price and size match the product increments before editing. Cancellation results contain a separate `success` value and `failure_reason` for each order.

## Stream Coinbase Advanced Trade WebSocket updates {#websocket}

```sh
node coinbase-advanced-trade-api.mts watch --product BTC-USD,ETH-USD --seconds 20
node --env-file=.env coinbase-advanced-trade-api.mts watch --product BTC-USD --seconds 60 --private
```

The public stream subscribes to `ticker`, `market_trades` and `heartbeats`. Adding `--private` opens a second, authenticated production connection for user order updates. Updates go to standard error, and the final counts go to standard output. Press Ctrl+C to stop early.

After a reconnection, run `report` again to reload orders and fills that may have changed while the connection was closed. The first trade message can be a snapshot of recent trades; these updates have `type: "snapshot"`.

## Serve Coinbase data from a local REST API {#serve}

```sh
node coinbase-advanced-trade-api.mts serve --port 8080
```

The server listens on `127.0.0.1`, accepts only GET requests and caches responses for 15 seconds.

| Route | Result |
| --- | --- |
| `/api/market?product=BTC-USD` | Public product rules, order book and recent trades |
| `/api/candles?product=BTC-USD&granularity=ONE_HOUR&count=24` | Completed public candles |
| `/api/account` | Account report from sandbox, or from production if the server starts with `--production` |

## Import Coinbase Advanced Trade functions {#import}

```ts
import { createAccountClient, readAccounts, readMarket } from './coinbase-advanced-trade-api.mts';

const market = await readMarket('BTC-USD', 5);
console.log(market.product, market.price, market.spread);

const sandbox = createAccountClient('sandbox');
const accounts = await readAccounts(sandbox);
for (const balance of accounts.balances) {
  console.log(balance.currency, balance.available, balance.hold);
}
```

Call `createAccountClient('production')` to use the credentials in your environment variables.

## Coinbase Advanced Trade API questions {#faq}

### How do I connect to the Coinbase Advanced Trade API in Node.js?

Install coinbase-api and create a CBAdvancedTradeClient. Its public methods read market data without credentials. For accounts and orders, pass a Coinbase Developer Platform (CDP) API key name and private key; the SDK creates and signs the JWT for each request.

### Does the Coinbase Advanced Trade API have a sandbox?

Yes. Create CBAdvancedTradeClient with useSandbox: true to read static mock accounts, portfolios, orders and fills, or to inspect mock order responses. The sandbox needs no API key and does not match orders.

### Can I use WebSockets with the Coinbase Advanced Trade sandbox?

No. Advanced Trade WebSocket subscriptions connect to production. Public production tickers and trades work without an API key. The user channel requires credentials.

### Which API key permissions does Coinbase Advanced Trade need?

Use view permission to read accounts, portfolios, orders and fills. Add trade permission only for an application that submits, edits or cancels orders. This program does not need transfer permission.

### How can I preview a Coinbase Advanced Trade order without placing it?

Call previewOrder() on CBAdvancedTradeClient. In the complete program, the preview command returns the preview and submits an order only when you add --execute. A production submission also requires --production and --confirm-live.

### Is Coinbase Exchange Sandbox the same as the Advanced Trade sandbox?

No. Coinbase Exchange Sandbox is a separate service with its own account, API key, secret and passphrase. Use CBExchangeClient and the Exchange WebSocket feeds for that service.

### Why did the sandbox return 404 for a product request?

The Advanced Trade sandbox mainly supports account, order and portfolio endpoints. Use a separate CBAdvancedTradeClient without useSandbox to read public production market data.

## Complete Coinbase Advanced Trade API program {#complete-program}

<<< @/../examples/coinbase-advanced-trade-api.ts

## Related Coinbase Advanced Trade guides {#related}

- [Coinbase API in Node.js and TypeScript](/guides/coinbase-api-nodejs): getting started with market data, balances and orders.
- [Coinbase Advanced Trade orders](/guides/orders): additional order types and order management.
- [Coinbase testing environments](/guides/testing-environments): Advanced Trade and Coinbase Exchange sandboxes.
- [Coinbase WebSocket API](/guides/websockets): market data and account subscriptions.
- [Coinbase SDK errors](/guides/errors): handle API errors and rate limits.
- [Coinbase TypeScript SDK on Siebly.com](https://siebly.com/sdk/coinbase/)
- [Coinbase JavaScript tutorial on Siebly.io](https://siebly.io/sdk/coinbase/javascript/tutorial)
