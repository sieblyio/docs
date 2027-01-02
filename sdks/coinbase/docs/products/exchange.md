---
title: "Coinbase Exchange API in TypeScript and Node.js"
description: "Use the Coinbase Exchange API with the coinbase-api TypeScript SDK. Download candles and trades, stream prices, read balances and fills, and place and cancel orders."
---

# Coinbase Exchange API

`CBExchangeClient` targets Coinbase Exchange at `api.exchange.coinbase.com`. Use Exchange credentials, accounts and product IDs throughout this guide.

For a runnable program covering several products, downloads, a local dashboard and saved orders, see the [complete Coinbase Exchange program walkthrough](#exchange-program).

## Setup {#setup}

Install `coinbase-api` with `npm install coinbase-api` and use Node.js 24 to run the examples. Public REST examples need no credentials. For authenticated examples, add the variables below to a private `.env` file excluded from Git and run `node --env-file=.env filename.ts`, replacing `filename.ts` with its filename. Keep account output private.

## Public REST {#market-data}

Save as `exchange-market-data.ts` and run `node exchange-market-data.ts`:

<<< @/../examples/exchange-market-data.ts

Use `getAllTradingPairs()` to discover products, `getProduct()` for size/price increments and trading restrictions, and `getProductBook()` for a book snapshot. Keep price and size strings at the exchange's supported precision.

## Public WebSocket prices {#public-streams}

Save as `exchange-stream.ts` and run `node exchange-stream.ts`:

<<< @/../examples/exchange-stream.ts

The stream runs until Ctrl+C. `ticker` updates arrive on `update`; inspect `response` for subscription confirmation and `exception` for errors. To maintain a book, use the Exchange `level2` channel and apply its snapshot/update rules. The singular `heartbeat` channel is available for connection activity.

## Authentication and account reads {#authentication}

Create an Exchange API key with the minimum permissions needed by your application, and restrict it with a strict IP whitelist. Set:

```dotenv
COINBASE_EXCHANGE_API_KEY=your-exchange-key
COINBASE_EXCHANGE_API_SECRET=your-exchange-secret
COINBASE_EXCHANGE_API_PASSPHRASE=your-api-passphrase
```

The passphrase belongs to the API key, not your account password. Save as `exchange-account.ts`:

<<< @/../examples/exchange-account.ts

### Balances and current orders {#account-state}

`getAccounts()` supplies balances and holds. `getOrders()` defaults to open or unsettled orders; a settled order disappearing from this list does not mean it never existed. Use `getOrder({ order_id })` or `getFills()` for the specific history you need. Follow the endpoint's pagination rather than assuming one response is complete.

## Order management {#orders}

1. Read product rules and available balances, then build the Exchange request: `product_id`, `side`, `type`, and the applicable `price`, `size` or `funds` fields. These are flat fields, not an order-configuration object.
2. Generate and persist a client identifier with `client.generateNewOrderId()`, pass it as `client_oid`, and call `submitOrder()` only when ready to trade. This is a live operation.
3. Save the returned exchange order ID and follow private events. Use `getOrder({ order_id })` for a specific unresolved outcome, not as a routine follow-up to every submission.
4. Call `cancelOrder({ order_id })` to cancel an individual order. Cancellation can race with fills; reconcile the final state before submitting a replacement.

A timeout does not prove a submission failed. Match the original client/exchange identifiers against events and targeted reads before retrying.

## Private order updates {#private-streams}

Save as `exchange-private-stream.ts` and run with the Exchange environment variables:

<<< @/../examples/exchange-private-stream.ts

This subscribes to the authenticated Exchange `user` channel through `exchangeDirectMarketData`. The SDK signs the subscription using the Exchange key, secret and passphrase. `exchangeMarketData` is the public route; supplying credentials alone does not turn that route into this authenticated subscription.

Load initial orders and account state, then update them from user order events. For balance updates, the authenticated `balance` channel takes `payload.account_ids` containing Exchange account IDs. Do not assume the `user` channel itself is a full balance ledger.

The SDK restores subscriptions automatically after reconnecting. Mark state stale on `reconnect`, process incoming order events when the stream resumes, and reconcile missing orders, fills or balances through targeted REST reads. Account for events received during recovery. Resume trading only when the account state it depends on is current. See [Account State](https://siebly.io/reference/glossary#accountstate).

## Environments and reference {#environments}

`useSandbox: true` selects Exchange sandbox REST and WebSocket hosts. Use sandbox credentials for private requests. Keep separate client instances for live and sandbox accounts.

This SDK's `WebsocketAPIClient` does not provide Exchange order entry. Use REST for order commands and subscriptions for updates.

[Exchange client reference](/api/classes/CBExchangeClient) · [Exchange WebSocket channels](https://docs.cdp.coinbase.com/exchange/websocket-feed/channels) · [Choose another API](/products)

## Run a complete Coinbase Exchange API program {#exchange-program}

Save the [complete Coinbase Exchange program](#complete-exchange-program) as `coinbase-exchange-complete.mts` in a Node.js 24 project with `coinbase-api` installed. Start with public market data:

```sh
node coinbase-exchange-complete.mts products --quote USD --out coinbase-products.json
node coinbase-exchange-complete.mts quote --product BTC-USD
node coinbase-exchange-complete.mts book --product BTC-USD --side buy --size 0.2
node coinbase-exchange-complete.mts trades --product BTC-USD --limit 120
```

`products` lists the products for one quote currency with their price and size increments. `quote` combines the product rules, ticker and 24-hour statistics. `book` walks the current order book to estimate the average price for the requested base size; the estimate excludes trading costs and changes as the book changes.

`trades` requests up to 100 public trades at a time and passes the last trade ID as `after` to retrieve older trades. It reports the total volume and volume-weighted average price of the returned trades. The default `--limit` is 20 and the maximum is 1000.

### Download Coinbase Exchange candles {#exchange-candles}

```sh
node coinbase-exchange-complete.mts candles --product BTC-USD --hours 320 --granularity 3600 --format csv --out btc-hours.csv
node coinbase-exchange-complete.mts candles --product ETH-USD --granularity 86400 --start 2026-01-01T00:00:00Z --end 2026-03-01T00:00:00Z --out eth-days.json
node coinbase-exchange-complete.mts candles --product BTC-USD --granularity 60 --hours 1
```

The program splits the requested range into requests of at most 300 candles and sorts the results from oldest to newest. It includes only fully closed candles whose opening time falls within the range. Supported `--granularity` values, in seconds, are 60, 300, 900, 3600, 21600 and 86400.

<<< @/../examples/coinbase-exchange-complete.ts#candles

JSON output includes a `missing` array for intervals with no returned candle. Intervals without trades can be absent from Coinbase Exchange candles; the program reports them instead of inventing prices. CSV contains `time,open,high,low,close,volume`. Files created with `--out` are private to the current user, and the program refuses to overwrite an existing file.

### Stream several Coinbase Exchange products {#exchange-dashboard}

```sh
node coinbase-exchange-complete.mts watch --product BTC-USD,ETH-USD --seconds 30
node coinbase-exchange-complete.mts dashboard --product BTC-USD,ETH-USD --port 3000
```

The dashboard opens on `http://127.0.0.1:3000/` and displays the latest ticker for each product. Its JSON data is available at `http://127.0.0.1:3000/api/prices`. Both commands subscribe to the public `ticker` and `heartbeat` channels.

### Read Coinbase Exchange balances and fills {#exchange-private-program}

Set the three `COINBASE_EXCHANGE_*` variables described in [Authentication](#authentication). For market monitoring and account reports, create a key with view permission only. Add trade permission only for a key that places or cancels orders, leave transfer permission disabled and enable a strict IP whitelist on each key.

```sh
node --env-file=.env coinbase-exchange-complete.mts account
node --env-file=.env coinbase-exchange-complete.mts orders --product BTC-USD --limit 100
node --env-file=.env coinbase-exchange-complete.mts fills --product BTC-USD --limit 100
node --env-file=.env coinbase-exchange-complete.mts private-watch --product BTC-USD --seconds 60
```

`account` lists non-zero balances and retrieves holds for balances that have funds on hold. `orders` reads open, pending, active, done and rejected orders. `fills` returns a page of executions and totals for that page, excluding trading costs. Each orders or fills command returns one page of at most 100 records.

Filters on `orders` and `fills` apply to one product. The initial snapshot printed by `private-watch` contains up to 100 open orders across products and is read before the subscription starts. Read the account and saved orders again after the stream connects or reconnects.

### Preview and place Coinbase Exchange orders {#exchange-order-program}

```sh
node coinbase-exchange-complete.mts order --product BTC-USD --side buy --size 0.0001 --price 40000
node coinbase-exchange-complete.mts order --product BTC-USD --type market --side buy --funds 10
node coinbase-exchange-complete.mts order --product BTC-USD --type stop --side sell --size 0.0001 --stop-price 40000 --price 39900
```

These commands print the proposed `SubmitCBExchOrderRequest` using public product data. Replace the example prices with values appropriate to the current market. The program rejects prices and sizes that do not match the product increments. Limit orders are post-only by default; add `--allow-taker` to allow a limit order to execute immediately.

A sell stop triggers when the last trade price falls to or below `--stop-price`. A buy stop triggers when it rises to or above that price. After triggering, the exchange places a limit order at `--price`.

Orders cannot exceed `--max-notional`, which defaults to 100 in the quote currency. Market orders are checked against the current price, so the final execution value can differ.

To submit an order, load your credentials and add `--execute`. For the separate Exchange sandbox, set `COINBASE_EXCHANGE_SANDBOX_API_KEY`, `COINBASE_EXCHANGE_SANDBOX_API_SECRET` and `COINBASE_EXCHANGE_SANDBOX_PASSPHRASE`:

```sh
node --env-file=.env coinbase-exchange-complete.mts order --sandbox --product BTC-USD --side buy --size 0.0001 --price 40000 --execute
```

Omit `--sandbox` only when you intend to place a live order. Before every submission, the program checks the available balance in the base or quote currency. Leave additional funds available for trading costs.

<<< @/../examples/coinbase-exchange-complete.ts#journal

### Check and cancel saved Coinbase Exchange orders {#exchange-saved-orders}

The journal is `coinbase-exchange-live.json`, or `coinbase-exchange-sandbox.json` with `--sandbox`. The program writes a unique `client_oid` to the journal before sending the order. Use a separate journal for each API account.

```sh
node --env-file=.env coinbase-exchange-complete.mts saved --sandbox
node --env-file=.env coinbase-exchange-complete.mts cancel --sandbox --client-id YOUR_CLIENT_ID
```

Cancellation applies only to an order recorded in that journal. The command then reads the order again and prints its status and filled size.

If a submission times out, the program does not resend it and blocks further submissions from the same journal. Run `saved` to search the latest 100 orders for that product by client ID. If you find the order elsewhere in Coinbase Exchange, link it with its exchange order ID:

```sh
node --env-file=.env coinbase-exchange-complete.mts resolve --sandbox --client-id YOUR_CLIENT_ID --order-id YOUR_EXCHANGE_ORDER_ID
```

Check Coinbase Exchange directly if neither command finds the order. If the process was killed while holding a journal lock, confirm that it has stopped before deleting the corresponding `.lock` file.

### Coinbase Exchange API questions {#exchange-faq}

#### What is the difference between the Coinbase Exchange API and Advanced Trade API?

Coinbase Exchange uses `CBExchangeClient` and Exchange API keys with a key, secret and passphrase. Advanced Trade uses `CBAdvancedTradeClient`. Their product IDs can look alike, such as `BTC-USD`, but their accounts and order formats are separate. See [Choose a Coinbase API](/products).

#### Can I use the Coinbase Exchange API without an API key?

Yes, for public products, tickers, candles, trades and order books. Account balances, private fills and order management require authentication.

#### Which timestamp does a Coinbase Exchange candle use?

The first value in each returned candle is the bucket's opening time in Unix seconds. The complete program converts it to an ISO 8601 UTC timestamp.

## Complete Coinbase Exchange API program {#complete-exchange-program}

<<< @/../examples/coinbase-exchange-complete.ts

Related guides: [Coinbase Spot API on Advanced Trade](/guides/coinbase-spot-api), [Coinbase WebSocket API](/guides/websockets), [Coinbase Exchange client reference](https://docs.siebly.com/coinbase/api/classes/CBExchangeClient.html) and [Siebly SDKs](https://siebly.com/).
