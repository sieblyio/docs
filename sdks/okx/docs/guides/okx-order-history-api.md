---
title: "OKX Order History API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Get OKX open orders and order history with okx-api. Read Spot, margin, swap, futures and options orders, check order status, track stop-loss orders and export to CSV or JSON."
faq:
  - q: "How do I get OKX order history from the API?"
    a: "Use getOrderHistory() in okx-api for completed orders from the last seven days, or getOrderHistoryArchive() for the last three months. Both require an instrument type such as SPOT or SWAP."
  - q: "How do I get all open orders on OKX?"
    a: "Call getOrderList() for each instrument type and paginate by passing the last order ID as after. The open command in this guide reads Spot, margin, swaps, futures and options."
  - q: "How do I check an OKX order by client order ID?"
    a: "Call getOrderDetails() with instId and clOrdId. In the command-line program, run status --instrument BTC-USDT --client YOUR_CLIENT_ORDER_ID."
  - q: "Why are OKX stop-loss orders missing from the open order list?"
    a: "Pending conditional, OCO, trigger and trailing orders are returned by the separate algorithm order endpoint, getAlgoOrderList(). Run the algo command to read them."
---

# OKX Order History API in TypeScript and Node.js

Use the OKX API to list orders that are still open, download filled and cancelled orders, and check an individual order by its order ID or client order ID. The program below uses [okx-api](https://www.npmjs.com/package/okx-api), the [Siebly](https://siebly.com/) TypeScript SDK for OKX. For the individual executions of an order, see the [OKX Trade History API guide](/guides/okx-trade-history-api).

| Data | SDK method | OKX data returned |
| --- | --- | --- |
| Open orders | `getOrderList()` | Live and partially filled orders |
| Recent history | `getOrderHistory()` | Completed orders from the last seven days |
| Older history | `getOrderHistoryArchive()` | Completed orders from the last three months |
| One order | `getOrderDetails()` | Order selected by `ordId` or `clOrdId` |
| Stop-loss and trigger orders | `getAlgoOrderList()`, `getAlgoOrderHistory()` | Pending and completed algorithm orders |

## Install the OKX TypeScript SDK {#install}

Use Node.js 24 or later:

```sh
npm install okx-api
```

Create an API key with read-only permission and a strict IP whitelist containing only the addresses of your server. Disable trading and withdrawal permissions for this key. Store the credentials in server environment variables:

```sh
export OKX_API_KEY=YOUR_OKX_API_KEY
export OKX_API_SECRET=YOUR_OKX_API_SECRET
export OKX_API_PASSPHRASE=YOUR_OKX_API_PASSPHRASE
```

Save the [complete program](#complete-program) as `okx-order-history-api.mts`. For [OKX demo trading](/guides/testing-environments), use credentials created for the demo account and add `--demo` to each command.

## Get OKX open orders {#open-orders}

```sh
node okx-order-history-api.mts open
node okx-order-history-api.mts open --market SPOT --instrument BTC-USDT
node okx-order-history-api.mts open --market SWAP,FUTURES --partial --format json
```

By default, `open`, `history`, `all` and `archive` query Spot, margin, perpetual swaps, futures and options (`SPOT`, `MARGIN`, `SWAP`, `FUTURES`, `OPTION`). Separate multiple markets with commas to query fewer of them. The `--partial` filter keeps orders with some executed quantity that are not fully filled, including orders cancelled after a partial fill.

## Download filled and cancelled OKX orders {#history}

```sh
node okx-order-history-api.mts history --days 3 --market SPOT
node okx-order-history-api.mts history --days 30 --market SWAP --out exports/okx-swaps.csv
node okx-order-history-api.mts history --from 2026-12-01 --to 2026-12-15 --state cancelled --out exports/cancelled.json
node okx-order-history-api.mts all --days 30 --out exports/okx-orders.json
```

The default period is seven days of history. The program calls `getOrderHistory()` when the start of the requested period is less than seven days ago and `getOrderHistoryArchive()` for the default period and older dates. OKX retains completed orders through the archive endpoint for three months.

`--from` and `--to` are inclusive UTC dates. The program selects orders by their creation time, reported by OKX as `cTime`. The `all` command combines current open orders, regardless of creation date, with history from the selected period. If both responses contain the same order, the most recently updated record is kept.

Filter results with:

- `--state live`, `--state partial`, `--state filled` or `--state cancelled`. Cancelled includes cancellations by the user or OKX (`canceled`) and market maker protection cancellations (`mmp_canceled`).
- `--side buy` or `--side sell`.
- `--type limit`, `--type market`, `--type post_only` or another OKX order type.
- `--instrument BTC-USDT-SWAP` or another exact instrument ID.

Historical orders include `cancelSource` and `cancelSourceReason` when OKX provides the cancellation details. These appear in the export as `cancelSource` and `cancellationReason`.

## OKX order history pagination {#pagination}

Each request returns up to 100 orders, newest first. The program passes the order ID of the last record as `after` to retrieve older orders. Algorithm orders use `algoId` as the cursor, and fills use `billId`.

The default maximum is 20 pages per request sequence. Increase it with `--pages` or narrow the query if needed. When the program reaches the page limit, it exits with an error and does not write a partial export.

## Check OKX order status and fills {#status}

```sh
node okx-order-history-api.mts status --instrument BTC-USDT --id YOUR_ORDER_ID
node okx-order-history-api.mts status --instrument BTC-USDT --client YOUR_CLIENT_ORDER_ID
node okx-order-history-api.mts fills --market SPOT --instrument BTC-USDT --id YOUR_ORDER_ID
```

The status command prints the order state, filled quantity, average execution price and attached take-profit or stop-loss settings. The fills command lists each available execution for that order from the last three months and identifies maker and taker fills.

```ts
import { RestClient } from 'okx-api';

const client = new RestClient({
  apiKey: process.env.OKX_API_KEY,
  apiSecret: process.env.OKX_API_SECRET,
  apiPass: process.env.OKX_API_PASSPHRASE,
});

const orders = await client.getOrderHistoryArchive({
  instType: 'SWAP',
  instId: 'BTC-USDT-SWAP',
  state: 'filled',
  limit: '100',
});

for (const order of orders) {
  console.log(order.ordId, order.state, order.accFillSz, order.avgPx);
}
```

## Read OKX stop-loss, OCO and trigger orders {#algo}

```sh
node okx-order-history-api.mts algo --state live --market SPOT,SWAP
node okx-order-history-api.mts algo --algo conditional,oco --state canceled --days 30
node okx-order-history-api.mts algo-status --id YOUR_ALGO_ORDER_ID
```

Pending stop-loss and take-profit orders are stored separately until they trigger. The `algo` command reads conditional, OCO, trigger and trailing stop (`move_order_stop`) orders by default. Set `--algo` to `iceberg`, `twap` or `chase` for those order types.

Without `--state`, the command requests pending, triggered (`effective`), cancelled and failed algorithm orders. Selecting one state reduces the number of requests. Without `--market`, OKX returns all supported markets in the same request sequence. Pending orders are included regardless of age; completed algorithm orders are filtered by creation date. The `orderId` field identifies the regular order created when an algorithm order triggers.

## Export and summarise OKX orders {#export}

The program prints CSV by default. An output filename ending in `.csv` or `.json` selects the format for a saved file, or you can override it with `--format`. CSV export prefixes text that a spreadsheet could interpret as a formula.

| Field | Meaning |
| --- | --- |
| `orderId`, `clientOrderId` | OKX order ID and your client order ID, kept as strings |
| `quantity`, `filledQuantity` | Original order size and accumulated filled quantity |
| `remainingQuantity` | Difference between the original and filled quantities |
| `price`, `averagePrice` | Order price and average execution price |
| `created`, `updated` | Creation and last update times in UTC |

Swap and futures quantities are in contracts. A Spot or margin market buy normally specifies the amount in the quote currency, while its filled quantity is in the base currency, so `remainingQuantity` is empty for an unfinished order of this kind. A fully filled order has a remaining quantity of zero.

Summarise a saved JSON export without contacting OKX:

```sh
node okx-order-history-api.mts summary --input exports/okx-orders.json
```

The summary counts each order state per instrument and adds up the filled buy and sell quantities.

## Archive OKX orders for longer retention {#archive}

```sh
node okx-order-history-api.mts archive --archive exports/okx-order-archive.json
node okx-order-history-api.mts summary --input exports/okx-order-archive.json
```

Run this command regularly to keep records beyond the three months available from OKX. Each run downloads open orders and the selected history period, then merges them into the archive by order ID. A newer update replaces an older record. Use separate files for live and demo accounts, and run only one process against each archive at a time.

## Stream OKX order updates {#watch}

```sh
node okx-order-history-api.mts watch --market SPOT,SWAP
```

The watch command subscribes to the private `orders` WebSocket channel and buffers incoming updates while it reads the initial open orders through REST. It then prints each change as a JSON line. Since the OKX orders channel does not send an initial snapshot, the REST request supplies the starting state.

After a reconnect, the SDK restores subscriptions and the program downloads open orders and recent history again to recover missed changes. Press Ctrl+C to stop. See [OKX private account updates](/guides/private-streams) for subscription acknowledgements and other account channels.

## Frequently asked questions {#faq}

### How do I get OKX order history from the API?

Use getOrderHistory() in okx-api for completed orders from the last seven days, or getOrderHistoryArchive() for the last three months. Both require an instrument type such as SPOT or SWAP.

### How do I get all open orders on OKX?

Call getOrderList() for each instrument type and paginate by passing the last order ID as after. The open command in this guide reads Spot, margin, swaps, futures and options.

### How do I check an OKX order by client order ID?

Call getOrderDetails() with instId and clOrdId. In the command-line program, run status --instrument BTC-USDT --client YOUR_CLIENT_ORDER_ID.

### Why are OKX stop-loss orders missing from the open order list?

Pending conditional, OCO, trigger and trailing orders are returned by the separate algorithm order endpoint, getAlgoOrderList(). Run the algo command to read them.

## Complete program {#complete-program}

<<< @/../examples/okx-order-history-api.ts

## Related guides {#related}

- [OKX orders](/guides/orders): place, amend and cancel orders.
- [OKX Trade History API](/guides/okx-trade-history-api): export individual account fills.
- [Crypto order history API for 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-order-history-api.html): read orders across several exchanges.
- [Hyperliquid Order History API](https://docs.siebly.com/hyperliquid/guides/hyperliquid-order-history-api.html): read Hyperliquid orders using a public wallet address.
