---
title: "Kraken Margin Trading API in Node.js and TypeScript: leverage, collateral and positions"
titleTemplate: ":title | Siebly Docs"
description: "Use the Kraken margin trading API in TypeScript to list margin pairs, read collateral values, estimate margin calls, and open, monitor and close margin positions with the Siebly SDK."
---

# Kraken margin trading API in Node.js and TypeScript {#kraken-margin-api}

Work with Kraken margin trading using the [`@siebly/kraken-api`](https://www.npmjs.com/package/@siebly/kraken-api) Kraken TypeScript SDK from [Siebly](https://siebly.io/). The [complete program](#complete-program) lists margin pairs and their leverage, values collateral, calculates price scenarios, and manages margin orders and positions. For perpetual and fixed-maturity contracts, see the [Kraken Futures API guide](/guides/kraken-futures-api).

## Install and list Kraken margin pairs {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/kraken-api
```

Save the complete program as `kraken-margin-api.mts` and run:

```sh
node kraken-margin-api.mts pairs --quote USD --sort turnover --limit 10 --format table
node kraken-margin-api.mts pairs --base BTC,ETH,SOL --out exports/margin-pairs.csv
node kraken-margin-api.mts pairs --quote USDT --leverage 5
```

The program combines `getAssetPairs()`, `getAssetInfo()` and `getTicker()`. Public data requires no API key. Each row shows the leverage available for long and short positions, position limits, margin call and stop-out levels, and current prices. Kraken uses `XBT` for Bitcoin in many symbols; the program displays `BTC` and accepts either name.

By default, only pairs with margin trading are listed. Add `--all` to include other pairs. Sort by `pair`, `turnover`, `leverage` or `spread`. Turnover is an approximation in the quote currency, calculated from 24-hour volume and the last price.

## Read Kraken collateral values {#collateral}

```sh
node kraken-margin-api.mts collateral --asset BTC,ETH,SOL,USD --format table
node kraken-margin-api.mts collateral --out exports/collateral.csv
```

Kraken reports the proportion of each asset's value that counts as collateral. Add `--all` to include assets that do not count as collateral. USD prices come from public Kraken tickers, using a USDT pair when no direct USD pair exists.

## Estimate margin, margin call and stop-out prices {#estimate}

```sh
node kraken-margin-api.mts estimate --pair BTC/USD --side long --quantity 0.1 --leverage 5
node kraken-margin-api.mts estimate --pair ETH/USD --side short --quantity 1 --leverage 3 --equity 1000 --changes=-10,-5,0,5,10
node kraken-margin-api.mts estimate --pair SOL/USD --side long --quantity 10 --leverage 2 --exit-price 100
```

Use `--changes=` with an equals sign when the first percentage is negative. Without options that set an exit, the program calculates seven scenarios from -20% to +20%. By default, the assumed equity equals the margin used to open the position. Pass `--equity` to set a different amount in the quote currency.

The calculation treats one position in isolation and excludes trading and rollover charges and changes in collateral value. Kraken calculates margin across the account, so use the `account` command for actual values.

## Read Kraken margin account and positions {#account}

```sh
node kraken-margin-api.mts balances --format table
node kraken-margin-api.mts account --format table
node kraken-margin-api.mts positions --format table
node kraken-margin-api.mts orders --format table
```

Set `KRAKEN_API_KEY` and `KRAKEN_API_SECRET`. Grant only the minimum permissions needed, restrict every API key with a strict IP whitelist and never enable withdrawals. Use a read-only key if you only need account data.

`balances` lists non-zero balances and estimates their collateral value in USD. `account` reads equity, used margin, free margin and margin level in USD. `positions` consolidates open positions by market. `orders` lists open margin orders; add `--all` to include other spot orders.

## Open and close Kraken margin positions {#orders}

```sh
node kraken-margin-api.mts order --pair BTC/USD --side buy --quantity 0.001 --price 40000 --leverage 2 --stop-loss 39000
node kraken-margin-api.mts close --pair BTC/USD --side long --quantity 0.001 --price 50000 --leverage 2
node kraken-margin-api.mts cancel --order-id YOUR_ORDER_ID
```

These commands show a preview. Add `--validate` to an opening or closing order to send it to Kraken for validation without placing it. Add `--execute` to send the request to the production account.

Opening orders are post-only limit orders. The program checks the permitted leverage and minimum order size. You can attach either `--stop-loss` or `--take-profit`. Closing orders are reduce-only limit orders: set `--side` and `--leverage` to the side and leverage of the existing position.

If submitting an order fails, check open and closed orders for the printed client order ID before trying again.

## Run a local Kraken margin dashboard {#dashboard}

```sh
node kraken-margin-api.mts serve --port 3000
```

Open `http://127.0.0.1:3000`. The localhost dashboard provides `/api/pairs` and `/api/collateral`. Add `?quote=USD` or `?base=ETH` to pairs, and `format=csv` to download CSV. Only public data is shown.

## Frequently asked questions {#faq}

### How do I place a leveraged order with the Kraken API?

Set `leverage` when calling `submitOrder()` on `SpotClient`. Omitting leverage or using no leverage places an ordinary spot order.

### Is Kraken margin trading the same as Kraken Futures?

No. Kraken margin trading uses the Spot API and spot pairs. Kraken Futures uses `DerivativesClient` and separate API keys.

## Complete margin API program {#complete-program}

<<< @/../examples/kraken-margin-api.ts

## Where to go next {#next-steps}

- [Place Kraken spot orders](/guides/orders)
- [Stream Kraken private account updates](https://docs.siebly.com/kraken/guides/private-streams.html)
- [Work with Kraken futures](/guides/kraken-futures-api)
- [Explore Siebly SDKs for other exchanges](https://siebly.com/)
