---
title: "Hyperliquid Positions API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Read Hyperliquid positions, margin, balances and trade history with the @siebly/hyperliquid-api TypeScript SDK. Monitor liquidation prices across HIP-3 DEXs, export CSV and change leverage."
---

# Hyperliquid positions and account API in TypeScript {#hyperliquid-positions-api}

The Hyperliquid API returns an account's open perpetual positions, margin, balances and trading history from its public address. With the [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) Hyperliquid TypeScript SDK, you can read these records without a private key. The same SDK sends signed requests to change leverage and margin.

This guide builds a Node.js application that reads positions on the main perpetual DEX and every HIP-3 DEX, includes subaccounts, monitors distance to liquidation, downloads account history and serves a local dashboard.

## Install and run the positions example {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/hyperliquid-api
```

Save the [complete program](#complete-positions-program) as `hyperliquid-positions-api.mts`. Set `HYPERLIQUID_ACCOUNT_ADDRESS` to the public address of the trading account:

```sh
export HYPERLIQUID_ACCOUNT_ADDRESS=0x1111111111111111111111111111111111111111
node hyperliquid-positions-api.mts positions
node hyperliquid-positions-api.mts account --include-subaccounts
```

You can also pass the address after the command. Add `--testnet` to read Hyperliquid Testnet data. Use an address on the selected network.

If you pass an API wallet address, the program calls `getUserRole()` and resolves it to the master account. Querying account data with the API wallet address itself would not return the trading account's positions.

## Get Hyperliquid positions across all perpetual DEXs {#positions}

`getPerpAccountSummary()` reads positions and margin for one perpetual DEX. Without a `dex` parameter it reads the main DEX. The program discovers builder-deployed HIP-3 DEXs with `getPerpDexs()` and requests each one. The first entry in that list is `null`, which represents the main DEX.

Use `--dex main` or give a HIP-3 DEX name to read only one DEX. Filter positions with `--coin` and `--side`:

```sh
node hyperliquid-positions-api.mts positions --dex main --side long
node hyperliquid-positions-api.mts positions --coin BTC --format json
node hyperliquid-positions-api.mts positions --include-subaccounts --format csv --out account-report
```

| Hyperliquid field | Meaning |
| --- | --- |
| `szi` | Signed position size. Positive values are long positions and negative values are short positions. |
| `entryPx` | Average entry price, or `null` when unavailable. |
| `positionValue` | Current value of the position. |
| `leverage` | Cross or isolated margin and the leverage multiplier. |
| `marginUsed` | Margin assigned to the position. |
| `liquidationPx` | Liquidation price, or `null` when the exchange reports none. |
| `unrealizedPnl` | Profit or loss on the open position. |
| `cumFunding.sinceOpen` | Cumulative funding since the position opened. |

The SDK returns decimal values as strings. The example converts only the values used for calculations and display. Mark prices come from `getPerpAssetContexts()`, where each market context corresponds to the asset at the same index in the metadata.

HIP-3 DEXs can use different collateral tokens. The program therefore groups long value, short value and unrealised profit or loss by collateral token instead of adding different assets together.

## Read account balances, margin and performance {#account-report}

The `account` command combines the position snapshot with Spot balances, subaccounts, vault holdings, staking and portfolio performance:

For delegations, rewards and unstaking, see the [Hyperliquid staking API guide](/guides/hyperliquid-staking-api).

```sh
node hyperliquid-positions-api.mts account --format json --out account-report
```

`getUserAbstraction()` tells you which account mode applies. In unified account or portfolio margin mode, Spot balances are the shared trading balance. Do not add those balances and perpetual account values together as if they were separate funds.

Margin is reported separately for each account and DEX. Portfolio performance includes daily, weekly, monthly and all-time periods, with separate perpetual periods. For a combined balance report across several exchanges, see the [crypto portfolio API guide](/guides/crypto-portfolio-api).

## Download position history, funding payments and liquidations {#position-history}

The `history` command downloads fills, funding payments and ledger events for a date range. It calculates average buy and sell prices for each market and groups closed profit or loss and funding by market and by UTC day.

```sh
node hyperliquid-positions-api.mts history --days 30 --out account-history
node hyperliquid-positions-api.mts history --days 7 --coin ETH --format json
```

Each export writes a full JSON report and separate CSV files for fills, funding payments, ledger entries and summaries. Ledger entries include deposits, withdrawals, transfers and liquidations. With `--coin`, the ledger export contains only liquidation entries affecting that market.

Hyperliquid returns limited pages of history. The program starts each following request at the last timestamp received and removes duplicate records, preserving records that share a timestamp. It stops after 20 pages per data type and reports incomplete results. Fills are available only for the 10,000 most recent trades, so save fills regularly if your application needs a longer archive. If there are too many records, reduce `--days`.

## List open orders and order history {#account-orders}

```sh
node hyperliquid-positions-api.mts orders
node hyperliquid-positions-api.mts orders --coin BTC
```

The open order list includes take profit, stop loss and reduce-only orders. The position report counts matching trigger orders for each position. Order history shows filled, cancelled and other final order statuses returned by `getOrderHistory()`.

## Monitor position changes and liquidation distance {#monitor-positions}

```sh
node hyperliquid-positions-api.mts watch --interval 15 --seconds 3600 --alert-percent 10 --out position-monitor
```

Liquidation distance is the absolute difference between the mark price and the liquidation price, divided by the mark price. The default alert threshold is 10%. A position with no reported liquidation price has no calculated distance.

The watcher reports positions that opened, increased, decreased, reversed or closed, and alerts when a position enters the alert threshold. With `--out`, it saves a baseline so the next run can compare against the previous complete snapshot, and appends changes to `position-changes.jsonl`. Use `--format json` to send each snapshot and its changes to another program as JSON Lines.

If a DEX request fails, the snapshot is marked incomplete and lists the error. The watcher then keeps its previous baseline, so a failed request does not appear as a closed position. For event-driven updates, see the [Hyperliquid WebSocket guide](/guides/websockets).

## Serve a local positions dashboard {#positions-dashboard}

```sh
node hyperliquid-positions-api.mts serve --port 8787 --include-subaccounts
curl http://127.0.0.1:8787/api/positions
```

Open `http://127.0.0.1:8787` for an automatically refreshing dashboard. `/positions.csv` downloads the current positions. The server listens only on `127.0.0.1`, accepts only read requests and caches results for the refresh interval. Add authentication before exposing account data through another host.

## Change Hyperliquid leverage and margin mode {#change-leverage}

```sh
node hyperliquid-positions-api.mts leverage --coin BTC --leverage 3 --margin isolated
```

This command previews the current and requested settings. It checks the market's maximum leverage and rejects cross margin on markets that only support isolated margin. Use a prefixed coin such as `dex:COIN` for a HIP-3 market.

To apply the change, export `HYPERLIQUID_API_WALLET_KEY` in your local environment and add `--send`. The program checks that the signing wallet belongs to the selected account before sending the request, then reads the settings again. Confirm that no request has already taken effect before retrying after a network error. Start with [Hyperliquid Testnet](/guides/testing-environments).

Use API keys and API wallets with the minimum permissions required, and apply strict IP whitelists wherever the exchange or your hosting infrastructure supports them. Keep signing keys on a server and never include them in browser code. See [Hyperliquid API wallets](/guides/api-key).

## Frequently asked questions {#faq}

### How do I get Hyperliquid positions in JavaScript?

Create a `RestClient` from `@siebly/hyperliquid-api` and call `getPerpAccountSummary({ user })` with the public account address. The returned `assetPositions` array contains each position.

### Do I need an API key to read a Hyperliquid account?

No. Positions, balances and history are public and can be read with the account address. Changing leverage, margin or orders requires a signing wallet.

### Why are my HIP-3 positions missing?

The default account summary covers only the main perpetual DEX. Pass the HIP-3 DEX name in `dex`, or run the positions command without `--dex` to read every DEX.

### Can I use this Hyperliquid SDK from JavaScript and TypeScript?

Yes. `@siebly/hyperliquid-api` works in Node.js with JavaScript or TypeScript and includes TypeScript declarations for requests and responses. More examples are available at [Siebly](https://siebly.io/) and [siebly.com](https://siebly.com/).

## Complete positions and account program {#complete-positions-program}

<<< @/../examples/hyperliquid-positions-api.ts

## Where to go next {#next-steps}

- [Place, modify and cancel Hyperliquid orders](/guides/orders)
- [Use the Hyperliquid Spot API](/guides/hyperliquid-spot-api)
- [Read Hyperliquid market data](/guides/market-data)

The [Hyperliquid Order History API guide](/guides/hyperliquid-order-history-api) covers cancelled and rejected orders, order status lookups, subaccounts and HIP-3 open orders.

## Hyperliquid deposits, withdrawals and transfers

See the [Hyperliquid transfers API guide](/guides/hyperliquid-transfers-api) to reconcile deposits and withdrawals, stream ledger entries and preview transfers between Spot, perpetual accounts and subaccounts.

## Hyperliquid Close Position API guide {#hyperliquid-close-position-api}

To preview a position close, close all or part of a position and clean up remaining orders, see the [Hyperliquid Close Position API guide](/guides/hyperliquid-close-position-api).
