---
title: "Binance Order History API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Get Binance order history and open orders for Spot, USD-M and COIN-M futures with the binance TypeScript SDK. Check order status, filter cancelled orders and export to CSV or JSON."
faq:
  - q: "How do I get my Binance order history from the API?"
    a: "Call getAllOrders() on MainClient for Spot, USDMClient for USD-M futures or CoinMClient for COIN-M futures. Use a signed request with an API key that can read account data."
  - q: "Why are some cancelled Binance futures orders missing?"
    a: "Binance USD-M and COIN-M futures no longer return cancelled or expired orders with no fills after three days. Futures order history also excludes orders older than 90 days. Save a local archive regularly to keep these records."
  - q: "Can I list Binance open orders without specifying a symbol?"
    a: "Yes. The open command returns open orders for every symbol in the selected market when --symbols is omitted. Specifying a symbol reduces the request weight for Spot orders."
  - q: "What is the difference between Binance orders and trades?"
    a: "One order can fill in several parts. Order history contains one record per order, including unfilled and cancelled orders, while trade history contains each individual execution."
---

# Binance Order History API in TypeScript and Node.js

Use the [binance](https://www.npmjs.com/package/binance) SDK from [Siebly](https://siebly.io/) to read your Binance orders. The TypeScript program below downloads open, filled, cancelled and expired orders from Spot, USD-M futures and COIN-M futures, and exports them to CSV or JSON.

| Task | Binance Spot | USD-M futures | COIN-M futures |
| --- | --- | --- | --- |
| All orders in a time range | `MainClient.getAllOrders()` | `USDMClient.getAllOrders()` | `CoinMClient.getAllOrders()` |
| Current open orders | `MainClient.getOpenOrders()` | `USDMClient.getAllOpenOrders()` | `CoinMClient.getAllOpenOrders()` |
| One order by ID | `MainClient.getOrder()` | `USDMClient.getOrder()` | `CoinMClient.getOrder()` |
| Linked or conditional orders | `MainClient.getAllOpenOCO()` | `USDMClient.getOpenAlgoOrders()` | `CoinMClient.getOpenAlgoOrders()` |

## Install the Binance SDK and create a read-only key {#install}

Use Node.js 24 or later:

```sh
npm install binance
```

Create an API key with the minimum permissions required to read your account, and apply a strict IP whitelist containing only the addresses of your server. Disable trading and withdrawals for this key. Store the credentials in environment variables on the server:

```sh
export BINANCE_API_KEY=YOUR_BINANCE_API_KEY
export BINANCE_API_SECRET=YOUR_BINANCE_API_SECRET
```

Save the [complete program](#complete-program) as `binance-order-history-api.mts`. The program only reads account data. It does not place or cancel orders.

## Download Binance order history {#history}

```sh
node binance-order-history-api.mts history
node binance-order-history-api.mts history --symbols BTCUSDT,ETHUSDT --days 30 --out exports/spot-orders.csv
node binance-order-history-api.mts history --market usdm --symbols BTCUSDT --from 2026-12-01 --to 2026-12-15 --out exports/futures-orders.json
```

The default is BTCUSDT on Spot for the last seven days. Use `--days` for the last 1 to 90 days, or set inclusive UTC dates with `--from` and `--to`. The dates refer to when each order was created.

Select markets with `--market spot`, `--market usdm` or `--market coinm`, or combine them with commas. The same symbols are requested from each selected market. COIN-M has separate symbol names, such as `BTCUSD_PERP`:

```sh
node binance-order-history-api.mts history --market spot,usdm --symbols BTCUSDT --out exports/orders.jsonl
node binance-order-history-api.mts history --market coinm --symbols BTCUSD_PERP --out exports/coinm-orders.csv
```

The extension of `--out` selects CSV, JSON or JSONL. Without `--out`, the program prints CSV; add `--format json` to change that. COIN-M quantities are measured in contracts.

## Binance order history time windows and pagination {#pagination}

The program requests history separately for each market and symbol.

| Market | Time per request | Maximum orders per response |
| --- | --- | --- |
| Spot | 24 hours | 1,000 |
| USD-M futures | Up to six days | 1,000 |
| COIN-M futures | Up to six days | 100 |

When a response is full, the next request starts at the last returned order ID plus one. Subsequent pages can include orders outside the requested dates, so the program discards those rows. It also removes duplicate market, symbol and order ID combinations.

Each time window allows 10 requests by default. Increase the limit with `--pages` if needed. Reaching the limit stops the download with an error before any export or archive is written. The program pauses for 250 milliseconds after each history request because each Binance Spot `allOrders` request uses 20 units of request weight.

## List Binance open orders {#open}

```sh
node binance-order-history-api.mts open --symbols BTCUSDT
node binance-order-history-api.mts open --market spot,usdm --format json
```

Omit `--symbols` to list open orders across all symbols, including orders created before the history download period. A Spot request for all symbols has a request weight of 80, compared with 6 for a single symbol.

## Filter filled, cancelled and partially filled Binance orders {#filter}

```sh
node binance-order-history-api.mts history --symbols BTCUSDT --status FILLED --side BUY
node binance-order-history-api.mts history --symbols BTCUSDT --status cancelled,EXPIRED,EXPIRED_IN_MATCH --out exports/cancelled.csv
node binance-order-history-api.mts history --symbols BTCUSDT --partial
```

| Exported field | Meaning |
| --- | --- |
| `orderId`, `clientOrderId` | Binance order ID and the client order ID most recently reported by Binance |
| `status` | Exchange status, such as `NEW`, `PARTIALLY_FILLED`, `FILLED`, `CANCELED`, `REJECTED` or `EXPIRED` |
| `quantity`, `executedQuantity` | Original order quantity and the quantity executed so far |
| `remainingQuantity` | Unexecuted quantity of an active order; zero for a closed order |
| `averagePrice` | Average execution price, or empty if nothing filled or the execution value is unavailable |
| `orderListId` | Spot order list containing the order, for example an OCO |

The `--partial` filter keeps orders where some, but not all, of the original quantity executed. This includes cancelled orders that filled partially and orders that are still partially filled. For a Spot market buy specified by quote amount, `quantity` can be zero and `remainingQuantity` is empty. See the [Binance trade history API](/guides/binance-trade-history-api) for the individual fills.

## Check a Binance order status by order ID or client order ID {#status}

```sh
node binance-order-history-api.mts status --market spot --symbols BTCUSDT --id 12345678
node binance-order-history-api.mts status --market usdm --symbols BTCUSDT --client-id my-order-001
```

Replace the example identifiers with your own. A Spot cancellation can assign a new client order ID, while `orderId` continues to identify the same order.

## Read Binance OCO and futures conditional orders {#conditional}

```sh
node binance-order-history-api.mts oco
node binance-order-history-api.mts conditional --market usdm --symbols BTCUSDT
```

These commands print the original SDK responses as JSON. The `oco` command lists open Spot order lists. The `conditional` command lists open futures conditional orders, such as stop-loss and take-profit orders held by the futures Algo service before they trigger. Check both `open` and `conditional` to see all active futures orders.

## Save a Binance order archive {#archive}

```sh
node binance-order-history-api.mts archive --market usdm --symbols BTCUSDT --archive data/binance-orders.json --format jsonl
node binance-order-history-api.mts export --archive data/binance-orders.json --status CANCELED --out exports/saved-cancelled.csv
```

Each archive run downloads the selected history and adds current open orders. It updates saved orders with newer data and retains orders that Binance no longer returns. It also queries saved active orders that did not appear in the new results, so an older order that has since filled or been cancelled is updated. If Binance cannot return one of those orders, the program prints a warning and keeps the saved record.

Use a separate archive for each account. The file records whether it contains production or testnet data. The `export` command reads the archive without contacting Binance.

## Monitor Binance open orders {#watch}

```sh
node binance-order-history-api.mts watch --market spot --symbols BTCUSDT --interval 10
```

The watch command prints JSON lines for the initial open orders and for subsequent changes. When an order disappears from the open list, it retrieves that order to report whether it filled, expired or was cancelled. The minimum interval is five seconds. Press Ctrl+C to stop. An order that opens and closes between two polls will not appear in the watch output; retrieve it with `history`. For event-driven updates, use the [Binance private WebSocket streams](/guides/private-streams).

To read orders from Binance testnet, set the API credentials created for that environment and add `--testnet` to the command. See [Binance testing environments](/guides/testing-environments).

## Binance order history API questions {#faq}

### How do I get my Binance order history from the API?

Call `getAllOrders()` on `MainClient` for Spot, `USDMClient` for USD-M futures or `CoinMClient` for COIN-M futures. Use a signed request with an API key that can read account data.

### Why are some cancelled Binance futures orders missing?

Binance USD-M and COIN-M futures no longer return cancelled or expired orders with no fills after three days. Futures order history also excludes orders older than 90 days. Save a local archive regularly to keep these records.

### Can I list Binance open orders without specifying a symbol?

Yes. The `open` command returns open orders for every symbol in the selected market when `--symbols` is omitted. Specifying a symbol reduces the request weight for Spot orders.

### What is the difference between Binance orders and trades?

One order can fill in several parts. Order history contains one record per order, including unfilled and cancelled orders, while trade history contains each individual execution.

## Complete Binance order history program {#complete-program}

<<< @/../examples/binance-order-history-api.ts

## Related Binance order guides {#related}

- [Binance Spot orders](/guides/orders): place, check and cancel Spot orders.
- [Binance USD-M futures orders](/guides/usdm-orders): manage futures orders.
- [Binance trade history API](/guides/binance-trade-history-api): download individual executions.
- [Crypto order history API](https://docs.siebly.com/hyperliquid/guides/crypto-order-history-api.html): export orders from 10 exchanges.
- [Binance API rate limits](/guides/rate-limits)
- [Siebly Binance SDK](https://siebly.com/sdk/binance/)
