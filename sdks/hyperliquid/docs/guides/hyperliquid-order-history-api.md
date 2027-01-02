---
title: "Hyperliquid API Order History: Open Orders and Order Status in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Get Hyperliquid order history, list open orders across Spot and HIP-3 markets, check order status by order ID or client order ID, and export cancelled or rejected orders in TypeScript and Node.js."
faq:
  - q: "How do I get Hyperliquid order history from the API?"
    a: "Call RestClient.getOrderHistory() with the account's public address. The latest row for each order ID contains that order's most recent reported status."
  - q: "How far back does the Hyperliquid order history API go?"
    a: "Hyperliquid returns at most 2,000 recent status-change rows. There is no date parameter for this request, so save orders to a local archive if you need to retain older records."
  - q: "Do I need a private key to read Hyperliquid orders?"
    a: "No. Use the public address of the main account, subaccount or vault. The program in this guide only reads orders and cannot place or cancel them."
  - q: "How do I check a Hyperliquid order using a client order ID?"
    a: "Pass the client order ID, written as 0x followed by 32 hexadecimal digits, to RestClient.getOrderStatus(). The same method accepts a numeric order ID."
---

# Hyperliquid API Order History and Open Orders in TypeScript

Read Hyperliquid order history with [@siebly/hyperliquid-api](https://www.npmjs.com/package/@siebly/hyperliquid-api), the [Siebly](https://siebly.io/) Hyperliquid TypeScript SDK. The program below returns filled, open, cancelled and rejected orders, including orders that never executed. It needs only a public account address.

| Task | SDK method | Result |
| --- | --- | --- |
| Download order history | `RestClient.getOrderHistory()` | Up to 2,000 recent status changes, newest first |
| List open orders | `RestClient.getFrontendOpenOrders()` | Open limit and trigger orders, including attached child orders |
| Check one order | `RestClient.getOrderStatus()` | Current state for an order ID or client order ID |
| Watch order changes | `WebsocketClient.subscribe()` with `orderUpdates` | Changes to the account's orders |

## Install and download Hyperliquid order history {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/hyperliquid-api
```

Save the [complete program](#complete-program) as `hyperliquid-order-history-api.mts`. Set `HYPERLIQUID_ACCOUNT` to your main account, subaccount or vault address. If you trade through an API wallet, use the address of the account that owns the orders.

```sh
export HYPERLIQUID_ACCOUNT=0xYOUR_ACCOUNT_ADDRESS
node hyperliquid-order-history-api.mts history
node hyperliquid-order-history-api.mts history --out orders.csv
```

The program keeps the latest reported state of each order. Add `--events` to export every recorded status change. Add `--testnet` to query Hyperliquid Testnet.

## List open Hyperliquid orders on Spot and HIP-3 markets {#open}

```sh
node hyperliquid-order-history-api.mts open
node hyperliquid-order-history-api.mts open --dex xyz
node hyperliquid-order-history-api.mts open --dex all --subaccounts --out open-orders.json
```

By default, `open` reads the default perpetual exchange and Spot markets. `--dex xyz` also reads open orders from the `xyz` HIP-3 exchange, and `--dex all` queries every HIP-3 exchange returned by `getPerpDexs()`. Each additional exchange requires another request for each account.

Attached take-profit and stop-loss orders appear as separate rows. Their `parentOrderId` identifies the parent order. Spot identifiers such as `@107` are converted to pair names using `getSpotMetadata()`, while `coin` retains the original identifier.

For an open-order snapshot, `updatedAt` contains the order's creation time because the open-order response does not include a separate status timestamp.

## Filter filled, cancelled and rejected Hyperliquid orders {#filter}

```sh
node hyperliquid-order-history-api.mts history --coin BTC,ETH --side buy --status filled
node hyperliquid-order-history-api.mts history --status cancelled,rejected --out cancelled.csv
node hyperliquid-order-history-api.mts history --coin HYPE/USDC --from 2026-12-01 --to 2026-12-31
node hyperliquid-order-history-api.mts history --status badAloPxRejected --out rejected.jsonl
```

`--status cancelled` groups all cancellation reasons, including cancellations caused by insufficient margin, delisting or a sibling order filling. `--status rejected` groups rejection reasons. The exported `status` field preserves Hyperliquid's original value, such as `marginCanceled` or `badAloPxRejected`, and you can filter on that value as well.

Date filters apply to the time of the status change. Both dates are inclusive and use UTC. The `open` command ignores date filters.

| Field | Meaning |
| --- | --- |
| `orderId`, `clientOrderId` | Hyperliquid order ID and the client order ID, if one was supplied |
| `coin`, `market`, `marketType` | Original market identifier, readable market name and market type |
| `side` | `buy` or `sell`, converted from Hyperliquid's `B` and `A` |
| `limitPrice`, `triggerPrice` | Limit price and, for trigger orders, the activation price |
| `originalSize`, `remainingSize` | Size originally submitted and size reported as remaining |
| `filledSize`, `fillPercent` | Estimated executed size derived from the original and remaining sizes |
| `reduceOnly`, `timeInForce` | Whether the order only reduces a position, and its time-in-force setting |

The program subtracts decimal sizes exactly. For a filled order, `filledSize` equals the original size. Position-level take-profit and stop-loss orders can have an original size of zero; their `fillPercent` is `null`. Use individual fills when you need actual execution prices.

## Check Hyperliquid order status by ID or client order ID {#status}

```sh
node hyperliquid-order-history-api.mts status --id 123456789 --fills
node hyperliquid-order-history-api.mts status --id 0x00000000000000000000000000000001
```

Replace these example IDs with an ID from your own order list. This lookup is useful after a connection failure: check the order before deciding whether to submit it again. The program exits with an error if the order is not found.

With `--fills`, the report includes matching executions from `getUserFills()`, which returns at most 2,000 recent fills. CSV export of a status lookup saves only the order row; use JSON to save the fills as well.

## Include Hyperliquid subaccounts {#subaccounts}

```sh
node hyperliquid-order-history-api.mts history --subaccounts --out all-accounts.json
```

`--subaccounts` reads `getSubAccounts()` for the main account and queries each subaccount in turn. Every exported row contains its account address. When checking a status, the program returns the first matching order across those accounts.

## Archive and summarise Hyperliquid orders {#archive}

```sh
node hyperliquid-order-history-api.mts archive --archive data/orders.json
node hyperliquid-order-history-api.mts summary --archive data/orders.json --out data/summary.csv
node hyperliquid-order-history-api.mts summary --archive data/orders.json --from 2026-12-01 --status filled
```

Run `archive` regularly. It stores all downloaded status changes before applying filters, and adds current open orders that are missing from the history response. Add `--dex all` to include open HIP-3 orders. The archive belongs to one account and one network; the program rejects an attempt to mix accounts or Mainnet and Testnet data. Run only one process at a time against the same archive file.

`summary` reads the archive without making network requests. It counts orders by account and market, including partially filled orders, and totals the remaining size of open orders. It reports the state at the last saved update. Use `open` for a current list of open orders.

Set `--out` to a `.csv`, `.json` or `.jsonl` filename. The terminal displays up to 50 orders, while the export contains every matching row.

## Watch live Hyperliquid order updates {#watch}

```sh
node hyperliquid-order-history-api.mts watch --seconds 300 --archive data/orders.json --out data/updates.jsonl > updates.jsonl
```

The program subscribes to the `orderUpdates` WebSocket channel and saves an initial snapshot. When changes arrive, it downloads the updated REST history at intervals of three seconds and prints new status records as JSON Lines. Reconnecting also schedules a REST refresh. The command stops after the specified duration or when you press Ctrl+C, then refreshes the data once more. Avoid `--dex all` for continuous watching unless you need every exchange, because each refresh then makes a request per exchange and account.

This program is read-only. If your application also signs orders, keep signing credentials on your server, use an API wallet with the minimum permissions required, and apply strict IP whitelists where supported.

## Hyperliquid order history API questions {#faq}

### How do I get Hyperliquid order history from the API?

Call `RestClient.getOrderHistory()` with the account's public address. The latest row for each order ID contains that order's most recent reported status.

### How far back does the Hyperliquid order history API go?

Hyperliquid returns at most 2,000 recent status-change rows. There is no date parameter for this request, so save orders to a local archive if you need to retain older records.

### Do I need a private key to read Hyperliquid orders?

No. Use the public address of the main account, subaccount or vault. The program in this guide only reads orders and cannot place or cancel them.

### How do I check a Hyperliquid order using a client order ID?

Pass the client order ID, written as `0x` followed by 32 hexadecimal digits, to `RestClient.getOrderStatus()`. The same method accepts a numeric order ID.

## Complete Hyperliquid order history program {#complete-program}

<<< @/../examples/hyperliquid-order-history-api.ts

## Related Hyperliquid order guides {#related}

- [Hyperliquid API orders](/guides/orders): place, modify and cancel orders.
- [Hyperliquid trade history API](/guides/hyperliquid-trade-history-api): download individual fills and execution prices.
- [Hyperliquid HIP-3 API](/guides/hyperliquid-hip3-api): read builder-deployed perpetual markets.
- [Crypto order history API](/guides/crypto-order-history-api): export orders from 10 exchanges.
- [Hyperliquid API rate limits](/guides/rate-limits)
- [Siebly Hyperliquid SDK](https://siebly.com/sdk/hyperliquid/)
