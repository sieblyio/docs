---
title: "OKX Margin API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Use the OKX API in TypeScript to read margin interest rates, check cross and isolated margin positions, export interest history, borrow, repay and place margin orders with the Siebly SDK."
---

# OKX Margin API in TypeScript and Node.js {#okx-margin-api}

The OKX margin API lets an account borrow currencies to trade with cross or isolated margin. The [okx-api](https://www.npmjs.com/package/okx-api) TypeScript SDK from [Siebly](https://siebly.io/) provides typed methods for interest rates, liabilities, margin positions, loans and orders.

The [complete program](#complete-program) is a command-line tool and local dashboard. Commands that change an account preview the request until you add `--execute`.

## Install and list OKX margin pairs and interest rates {#install}

Use Node.js 24 or later.

``sh
npm install okx-api
``

Save the complete program as `okx-margin-api.mts`. These commands read public data and do not require an API key:

``sh
node okx-margin-api.mts rates --asset USDT,BTC,ETH
node okx-margin-api.mts pairs --limit 20
node okx-margin-api.mts rate-history --asset USDT,BTC --days 3 --out exports/okx-rates.csv
``

`rates` returns the basic daily interest rate and loan quota for each currency. The program also calculates a simple annual percentage by multiplying the daily rate by 365, without compounding. `pairs` lists margin instruments with their maximum leverage, minimum size, lot size and price tick. `rate-history` downloads historical rates from OKX Simple Earn, which are separate from the basic margin rates.

## Configure an OKX API key {#authentication}

``sh
export OKX_API_KEY=YOUR_OKX_API_KEY
export OKX_API_SECRET=YOUR_OKX_API_SECRET
export OKX_API_PASSPHRASE=YOUR_OKX_API_PASSPHRASE
``

Use strict IP whitelists and the minimum API key permissions needed. A read-only key is sufficient for account reports. Enable trading only for a separate key that borrows, repays or places orders. Do not enable withdrawal permission. Add `--testnet` to any command to use OKX demo trading with demo credentials.

## Read the OKX margin account and positions {#account}

``sh
node okx-margin-api.mts account
node okx-margin-api.mts liabilities
node okx-margin-api.mts positions --mode isolated
node okx-margin-api.mts limits --symbol BTC-USDT --mode cross
node okx-margin-api.mts account-rates --asset USDT
``

`account` shows the account level, automatic borrowing setting, equity and margin ratio. `liabilities` lists currencies with outstanding debt; filter with `--asset` to inspect specific currencies. `positions` returns margin positions and their liquidation prices. `limits` returns the maximum loan and current leverage for an instrument.

## Download OKX borrowing and interest history {#interest}

``sh
node okx-margin-api.mts interest --days 7 --out exports/okx-interest.csv
node okx-margin-api.mts interest-total --days 30
node okx-margin-api.mts loans --asset USDT --days 30 --out exports/okx-loans.json
``

The program follows OKX timestamp pagination and stops at the requested lookback. Use `--pages` if it reports that more records remain. OKX determines how far back each history endpoint retains records. `loans` includes both automatic and manual borrowing and repayments.

## Place and cancel an OKX margin order {#orders}

``sh
node okx-margin-api.mts order --symbol BTC-USDT --mode cross --side buy --price 40000 --quantity 0.001
node okx-margin-api.mts order --symbol BTC-USDT --mode isolated --asset USDT --side buy --price 40000 --quantity 0.001
node okx-margin-api.mts cancel --symbol BTC-USDT --order YOUR_ORDER_ID
``

Before preparing an order, the program checks that the instrument is live and that the price and quantity match its tick size, lot size and minimum size. Use `--asset` to specify the margin currency when your account mode requires it. For single-currency margin accounts that support them, `--type manual`, `--type auto_borrow` and `--type auto_repay` set the quick margin behaviour.

The client order ID is printed before submission so you can look up the order if the request times out. OKX can acknowledge a request while rejecting the individual order, so the program also checks the order-level `sCode`.

## Borrow, repay and change OKX margin settings {#borrow}

``sh
node okx-margin-api.mts enable
node okx-margin-api.mts disable
node okx-margin-api.mts leverage --symbol BTC-USDT --mode isolated --leverage 3
node okx-margin-api.mts leverage --asset USDT --mode cross --leverage 3
node okx-margin-api.mts borrow --asset USDT --amount 100
node okx-margin-api.mts repay --asset USDT --amount 50
``

`enable` and `disable` change automatic borrowing, which is available in multi-currency and portfolio margin modes. Currency-level cross leverage applies to account modes that use currencies to track leverage; otherwise set leverage on the instrument. Manual borrowing and repayment are for accounts with manual borrowing enabled. Add `--execute` after reviewing a preview. If a write request times out, check the account before sending it again.

## Monitor OKX margin ratio {#monitor}

``sh
node okx-margin-api.mts watch --alert 3 --samples 20 --every 30
``

Each sample includes the account margin ratio. The program sets `alert` when the ratio falls to or below your threshold. OKX can leave the account-level ratio empty for some account modes, in which case the monitor does not raise an alert. The monitor does not change the account.

## Run a local OKX margin dashboard {#dashboard}

``sh
node okx-margin-api.mts serve --port 3000
``

Open `http://127.0.0.1:3000`. Without credentials, the dashboard shows public interest rates, margin pairs and rate history. With credentials, it also shows the account, liabilities, positions, loan limits and interest totals. Every view can be downloaded as CSV. The server is read-only and listens only on localhost.

## Frequently asked questions {#faq}

### How do I place an OKX margin order with the API?

Call `submitOrder()` with `tdMode` set to `cross` or `isolated` for a margin instrument. Cross margin shares collateral across the account, whereas isolated margin assigns margin to a separate position.

### How do I get current OKX margin interest rates?

Call `getInterestRateAndLoanQuota()` for public basic rates, or `getInterestRate()` for the rates of your own account.

### Is OKX margin the same as OKX futures?

No. Margin trading borrows currencies to trade a pair. Futures and perpetual swaps are derivative contracts. See the [OKX Futures API guide](/guides/okx-futures-api).

## Complete OKX margin API program {#complete-program}

<<< @/../examples/okx-margin-api.ts

## Where to go next {#next-steps}

- [Get started with the OKX API](/guides/okx-api-nodejs)
- [Place and manage OKX orders](/guides/orders)
- [Trade OKX futures](/guides/okx-futures-api)
- [Export trade history from 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-trade-history-api.html)
- [Explore Siebly SDKs](https://siebly.com/)
