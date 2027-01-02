---
title: "KuCoin Order History API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Get KuCoin open orders and order history with kucoin-api. Read Spot, margin and futures orders, check order status, list pending stop orders and export to CSV or JSON."
faq:
  - q: "How do I get KuCoin order history from the API?"
    a: "Call SpotClient.getHFCompletedOrders() from kucoin-api for KuCoin Spot orders, or FuturesClient.getOrders() with status done for futures. Margin orders use getHFMarginFilledOrders()."
  - q: "How do I get all open orders on KuCoin?"
    a: "Call getHFActiveSymbols() to find the Spot pairs with active orders, then paginate through getHFActiveOrdersPaginated() for each pair. The open command does both."
  - q: "How far back does the KuCoin Spot order history API go?"
    a: "For Classic Spot accounts, KuCoin returns cancelled orders from the last 2 days and filled orders from the last 7 days. Save an archive regularly to keep older orders."
  - q: "How do I check a KuCoin order using my client order ID?"
    a: "Call getHFOrderDetailsByClientOid() with clientOid and symbol. Run status --symbols BTC-USDT --client YOUR_CLIENT_ORDER_ID to check it from the command line."
  - q: "Can I export KuCoin orders without trading permissions?"
    a: "Yes. The program only reads account data. Create a key with General permission, restrict it with a strict IP whitelist and disable trading and withdrawals."
---

# KuCoin Order History API in TypeScript and Node.js

Read filled and cancelled KuCoin orders, list the orders still waiting on the order book, and look up an order by its order ID or client order ID. The program uses [kucoin-api](https://www.npmjs.com/package/kucoin-api), the [Siebly](https://siebly.com/) KuCoin TypeScript SDK, and supports Classic accounts. [KuCoin Trade History API](/guides/kucoin-trade-history-api) covers the individual fills of each order.

| Data | Spot | Margin | Futures |
| --- | --- | --- | --- |
| Open orders | `SpotClient.getHFActiveOrdersPaginated()` | `SpotClient.getHFActiveMarginOrders()` | `FuturesClient.getOrders()` with `status: 'active'` |
| Completed orders | `SpotClient.getHFCompletedOrders()` | `SpotClient.getHFMarginFilledOrders()` | `FuturesClient.getOrders()` with `status: 'done'` |
| One order | `SpotClient.getHFOrderDetailsByOrderId()` | `SpotClient.getHFMarginOrderByOrderId()` | `FuturesClient.getOrderByOrderId()` |
| Pending stop orders | `SpotClient.getStopOrders()` | `SpotClient.getStopOrders()` with a margin trade type | `FuturesClient.getStopOrders()` |

## Install the KuCoin TypeScript SDK {#install}

Use Node.js 24 or later and install the SDK:

```sh
npm install kucoin-api
```

Create an API key with General (read) permission only. Apply a strict IP whitelist limited to your server's addresses, and leave trading and withdrawal permissions disabled. Store the key, secret and passphrase in server environment variables:

```sh
export KUCOIN_API_KEY=YOUR_KUCOIN_API_KEY
export KUCOIN_API_SECRET=YOUR_KUCOIN_API_SECRET
export KUCOIN_API_PASSPHRASE=YOUR_KUCOIN_API_PASSPHRASE
```

The program uses KuCoin's global API by default. If your account uses another KuCoin API region, set `KUCOIN_API_REGION` to `EU` or `AU` as described in [KuCoin authentication](/guides/authentication).

Save the [complete program](#complete-program) as `kucoin-order-history-api.mts`. The `config` command checks which variables are set without printing their values:

```sh
node kucoin-order-history-api.mts config
```

## Get all KuCoin open orders {#open-orders}

```sh
node kucoin-order-history-api.mts open --format table
node kucoin-order-history-api.mts open --symbols BTC-USDT,ETH-USDT --status partially-filled
node kucoin-order-history-api.mts open --market all --format json
```

With no options, `open` calls `getHFActiveSymbols()` and then reads every page of open Spot orders for each returned pair. Use `--symbols` to restrict the request to specific pairs.

Select other markets with `--market`:

| Value | Market |
| --- | --- |
| `spot` | Spot, the default |
| `cross` | Cross margin |
| `isolated` | Isolated margin |
| `margin` | Cross and isolated margin |
| `futures` | Futures |
| `all` | Spot, cross margin, isolated margin and futures |

KuCoin usually uses `XBT` in futures contract names. Filter futures contracts with `--futures-symbols XBTUSDTM,ETHUSDTM`; without this option, the program reads all futures contracts.

## Download filled and cancelled KuCoin orders {#history}

```sh
node kucoin-order-history-api.mts history --symbols BTC-USDT,ETH-USDT --format table
node kucoin-order-history-api.mts history --days 7 --status filled --out exports/kucoin-filled.csv
node kucoin-order-history-api.mts history --market margin --status cancelled --out exports/kucoin-cancelled.json
node kucoin-order-history-api.mts history --market futures --days 30 --futures-symbols XBTUSDTM --out exports/kucoin-futures.json
```

Spot history defaults to BTC-USDT. Pass a comma-separated list to `--symbols` for other pairs.

KuCoin limits how far back completed orders can be queried:

- Classic Spot: cancelled orders for 2 days and filled orders for 7 days.
- Margin: completed orders for 7 days.
- Futures: each request for completed orders can cover up to 7 days. The program splits longer periods into consecutive windows.

The default period is 2 days, or 7 days when only futures are selected. For futures alone, the program accepts up to 90 days and returns the records that KuCoin still retains. You can also use inclusive UTC dates, for example `--from 2026-12-30 --to 2026-12-31`.

Add `--side buy` or `--side sell`, and `--type limit` or `--type market`, to filter the result. The `--status` option accepts `open`, `partially-filled`, `filled`, `cancelled` and `pending`. An order cancelled after a partial fill has status `cancelled`; its `filledQuantity` records the amount that executed.

## KuCoin order history pagination {#pagination}

The program requests 100 orders per page. Completed Spot and margin orders return a `lastId` cursor, which becomes the cursor for the next request. Open Spot orders, futures orders and stop orders use numbered pages.

In kucoin-api 2.8.2, the TypeScript definition for futures order lists requires both `side` and `type`. The program therefore queries buy and sell orders separately for limit, market, stop-limit and stop-market orders, which takes eight request sequences per futures time window. Set `--side` or `--type` to reduce the number of requests.

Each sequence stops with an error after 20 pages by default. Increase the limit with `--pages` or narrow the query. The program writes an export only after every request succeeds.

## Check a KuCoin order status {#status}

```sh
node kucoin-order-history-api.mts status --symbols BTC-USDT --order YOUR_ORDER_ID --format json
node kucoin-order-history-api.mts status --symbols BTC-USDT --client YOUR_CLIENT_ORDER_ID --format json
node kucoin-order-history-api.mts status --market futures --client YOUR_CLIENT_ORDER_ID --format json
```

Use the client order ID your application saved before submitting the order, especially after a timeout. Save older orders in your own archive because KuCoin retains completed orders for a limited period. If you amended a Spot order, check the replacement order ID as well. See [KuCoin orders](/guides/orders).

## List pending KuCoin stop orders {#stops}

```sh
node kucoin-order-history-api.mts stops --market all --format table
```

Stop orders that have not triggered are returned separately from ordinary open orders, with status `pending`. After a stop order triggers, find the resulting order with `open` or `history`.

## Export and archive KuCoin orders {#archive}

Orders print as CSV by default. Choose `--format csv`, `json`, `jsonl` or `table`, or pass `--out` with a `.csv`, `.json` or `.jsonl` filename. JSON preserves prices and quantities as decimal strings. CSV exports prefix text that a spreadsheet could interpret as a formula.

| Field | Meaning |
| --- | --- |
| `key` | Market and order ID, used to merge duplicate records |
| `id`, `clientOrderId` | KuCoin order ID and the ID supplied by your application |
| `price`, `averagePrice` | Order price and average execution price |
| `quantity`, `filledQuantity`, `remainingQuantity` | Order quantities in the base currency for Spot and margin, or contracts for futures |
| `executedValue` | Value executed by the order |
| `createdAt`, `updatedAt` | UTC timestamps; futures update times are converted from nanoseconds |

```sh
node kucoin-order-history-api.mts archive --archive exports/kucoin-orders.json --market all
node kucoin-order-history-api.mts summary --input exports/kucoin-orders.json --format table
node kucoin-order-history-api.mts summary --input exports/kucoin-orders.json --market futures --out exports/futures-summary.csv
```

Run `archive` at least once a day to retain cancelled Spot orders. It saves completed orders and current open orders to a JSON file, replacing older records when the same order changes. Run one process per archive file. The `summary` command reads a saved JSON file without contacting KuCoin and groups orders by market, symbol and side.

## Watch live KuCoin order updates {#watch}

```sh
node kucoin-order-history-api.mts watch --market all
```

The program subscribes to the private `/spotMarket/tradeOrdersV2` and `/contractMarket/tradeOrders` topics and prints JSON lines. It downloads current open orders and the last day's completed orders at startup, after subscription acknowledgements, after order updates, after reconnecting and once a minute. Each `orders` event contains only new or changed order records. Futures watches make more REST requests because each refresh queries several side and type combinations. Press Ctrl+C to stop. See [KuCoin private account updates](/guides/private-streams).

## Frequently asked questions {#faq}

### How do I get KuCoin order history from the API?

Call SpotClient.getHFCompletedOrders() from kucoin-api for KuCoin Spot orders, or FuturesClient.getOrders() with status done for futures. Margin orders use getHFMarginFilledOrders().

### How do I get all open orders on KuCoin?

Call getHFActiveSymbols() to find the Spot pairs with active orders, then paginate through getHFActiveOrdersPaginated() for each pair. The open command does both.

### How far back does the KuCoin Spot order history API go?

For Classic Spot accounts, KuCoin returns cancelled orders from the last 2 days and filled orders from the last 7 days. Save an archive regularly to keep older orders.

### How do I check a KuCoin order using my client order ID?

Call getHFOrderDetailsByClientOid() with clientOid and symbol. Run status --symbols BTC-USDT --client YOUR_CLIENT_ORDER_ID to check it from the command line.

### Can I export KuCoin orders without trading permissions?

Yes. The program only reads account data. Create a key with General permission, restrict it with a strict IP whitelist and disable trading and withdrawals.

## Complete program {#complete-program}

<<< @/../examples/kucoin-order-history-api.ts

## Related guides {#related}

- [KuCoin orders](/guides/orders): place, amend and cancel orders.
- [KuCoin Trade History API](/guides/kucoin-trade-history-api): export individual account fills.
- [KuCoin Futures API](/guides/kucoin-futures-api): work with futures contracts and positions.
- [Crypto order history API for 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-order-history-api.html): read orders across several exchanges.
- [Hyperliquid Order History API](https://docs.siebly.com/hyperliquid/guides/hyperliquid-order-history-api.html): read Hyperliquid orders using a public wallet address.
- [Siebly crypto exchange SDKs](https://siebly.io/)
