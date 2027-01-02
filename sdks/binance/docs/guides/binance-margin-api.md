---
title: "Binance Margin API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Use the Binance Margin API in TypeScript to read cross and isolated margin accounts, check borrowing limits and interest rates, borrow, repay and place margin orders with the Siebly SDK."
---

# Binance Margin API in TypeScript and Node.js {#binance-margin-api}

The Binance Margin API lets you borrow assets, trade with leverage and monitor your margin account. **Cross margin** shares collateral across the account. **Isolated margin** keeps separate collateral and debt for each trading pair.

The [binance](https://www.npmjs.com/package/binance) TypeScript SDK from [Siebly](https://siebly.io/) provides typed methods for both. The [complete program](#complete-program) reads margin pairs, accounts, borrowing limits, interest and liquidations, and previews loans, repayments and orders before submitting them.

## Install and list Binance margin pairs {#install}

Use Node.js 24 or later.

```sh
npm install binance
```

Binance requires an API key for its margin reference data as well as account data. Create a read-only key for reporting, restrict it with a strict IP whitelist and grant only the minimum permissions needed. Use a separate key for trading, and leave withdrawals disabled.

```sh
export BINANCE_API_KEY=YOUR_BINANCE_API_KEY
export BINANCE_API_SECRET=YOUR_BINANCE_API_SECRET
```

Save the complete program as `binance-margin-api.mts` and run:

```sh
node binance-margin-api.mts pairs --quote USDT --limit 50
node binance-margin-api.mts pairs --quote ALL --out exports/margin-pairs.csv --limit 1000
node binance-margin-api.mts assets --asset USDT
node binance-margin-api.mts index --symbol BTCUSDT,ETHUSDT
```

## Read cross and isolated margin accounts {#account}

```sh
node binance-margin-api.mts account --mode cross
node binance-margin-api.mts account --mode isolated
node binance-margin-api.mts account --mode isolated --symbol BTCUSDT --format json
```

The cross margin report starts with total net assets in BTC and the account's margin level, followed by each asset with a balance or debt. The isolated report lists the base and quote assets of each pair, with the pair's margin level, liquidation price and status.

## Check borrowing limits and interest rates {#limits}

```sh
node binance-margin-api.mts limits --asset BTC,USDT
node binance-margin-api.mts limits --mode isolated --symbol BTCUSDT --asset BTC,USDT
node binance-margin-api.mts rates --asset USDT --days 30 --out exports/usdt-rates.csv
node binance-margin-api.mts tiers --symbol BTCUSDT
```

`limits` returns the amount currently available to borrow and the borrowing limit. `rates` returns historical daily interest rates and converts each rate to a simple annual percentage by multiplying by 365. Actual compounded interest depends on the account and the period borrowed. `tiers` returns isolated margin leverage tiers, risk ratios and maximum borrowing amounts.

## Download margin loans, interest and liquidations {#history}

```sh
node binance-margin-api.mts loans --days 30 --out exports/margin-loans.csv
node binance-margin-api.mts interest --asset USDT --days 7
node binance-margin-api.mts liquidations --mode isolated --symbol BTCUSDT --days 30
node binance-margin-api.mts orders --symbol BTCUSDT
```

History commands split the requested period into seven-day windows and retrieve up to ten pages per window. Use `--pages` to increase that limit.

## Monitor Binance margin levels {#monitor}

```sh
node binance-margin-api.mts watch --mode cross --alert 2 --samples 20 --every 30
node binance-margin-api.mts watch --mode isolated --samples 20 --every 30
```

Each sample is printed as JSON. `alert` is true when the margin level falls below the value you choose. The alert only reports the condition; it does not repay debt or place trades.

## Borrow and repay with the Binance Margin API {#borrow}

```sh
node binance-margin-api.mts borrow --asset USDT --amount 100
node binance-margin-api.mts repay --asset USDT --amount 50
node binance-margin-api.mts borrow --mode isolated --symbol BTCUSDT --asset USDT --amount 100
```

Every command that changes an account only previews the request until you add `--execute`. For isolated margin, `--symbol` selects the pair. If a submitted request times out, check `loans` and `account` before sending it again.

## Place and cancel Binance margin orders {#orders}

```sh
node binance-margin-api.mts order --symbol BTCUSDT --side buy --price 40000 --quantity 0.001
node binance-margin-api.mts order --mode isolated --symbol BTCUSDT --side buy --price 40000 --quantity 0.001 --borrow auto
node binance-margin-api.mts order --symbol BTCUSDT --side sell --price 100000 --quantity 0.001 --borrow repay
node binance-margin-api.mts cancel --symbol BTCUSDT --order YOUR_ORDER_ID
node binance-margin-api.mts cancel-isolated --symbol BTCUSDT
```

Orders are limit orders and default to no automatic borrowing or repayment. Set `--borrow auto` to borrow automatically what the order needs, or `--borrow repay` to repay debt with the order. `cancel` cancels one cross margin order. `cancel-isolated` cancels every open isolated margin order for the selected symbol.

## Run a local Binance margin dashboard {#dashboard}

```sh
node binance-margin-api.mts serve --port 3000
node binance-margin-api.mts serve --mode isolated --port 3001
```

Open `http://127.0.0.1:3000`. The dashboard shows margin pairs, assets, index prices, account balances, borrowing limits, open orders and history, with CSV downloads. It is read-only and listens only on localhost. Responses are cached for 30 seconds.

## Frequently asked questions {#faq}

### How do I place a Binance margin order in TypeScript?

Call `marginAccountNewOrder()` with `isIsolated` set to `TRUE` for isolated margin or `FALSE` for cross margin. Set `sideEffectType` to control automatic borrowing and repayment.

### What is the difference between Binance margin and Binance futures?

Binance margin trading borrows assets to trade on margin accounts, while Binance futures trades derivative contracts. See the [Binance Futures API guide](/guides/futures-api) for futures.

### How do I repay a Binance margin loan?

Call `submitMarginAccountBorrowRepay()` with `type: "REPAY"`, the asset and the amount. Check accrued interest separately with `getMarginInterestHistory()`.

## Complete Binance margin API program {#complete-program}

<<< @/../examples/binance-margin-api.ts

## Where to go next {#next-steps}

- [Get started with the Binance API](/guides/binance-api-nodejs)
- [Create and secure a Binance API key](/guides/api-key)
- [Read Binance futures data and trade futures](/guides/futures-api)
- [Export trade history from 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-trade-history-api.html)
- [Explore Siebly SDKs](https://siebly.com/)
