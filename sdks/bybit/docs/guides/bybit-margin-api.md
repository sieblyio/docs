---
title: "Bybit Margin API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Use the Bybit V5 API in TypeScript to read spot margin interest rates, check collateral and liabilities, borrow, repay and place leveraged spot orders with the Siebly SDK."
---

# Bybit Margin API in TypeScript and Node.js {#bybit-margin-api}

Bybit spot margin trading lets a Unified Trading Account borrow currencies against collateral. The [bybit-api](https://www.npmjs.com/package/bybit-api) TypeScript SDK from [Siebly](https://siebly.io/) provides typed methods for borrowing rates, collateral, liabilities, manual loans and leveraged spot orders.

The [complete program](#complete-program) is a read-oriented command-line tool and local dashboard. Commands that change an account preview the request until you add `--execute`.

## Install and get public Bybit margin interest rates {#install}

Use Node.js 24 or later.

```sh
npm install bybit-api
```

Save the complete program as `bybit-margin-api.mts`. Public rates do not require an API key:

```sh
node bybit-margin-api.mts rates --asset USDT,BTC,ETH
node bybit-margin-api.mts rates --vip "VIP-1" --limit 100 --out exports/bybit-rates.csv
```

Bybit reports borrowing rates per hour. The program also calculates a simple annual percentage by multiplying the hourly rate by 24 and 365. This annual figure does not include compounding.

## Configure a Bybit API key {#authentication}

```sh
export BYBIT_API_KEY=YOUR_BYBIT_API_KEY
export BYBIT_API_SECRET=YOUR_BYBIT_API_SECRET
```

Use strict IP whitelists and the minimum API key permissions needed. A read-only key is sufficient for account reports. Enable trading only for a separate key that borrows, repays or places orders. Add `--testnet` to any command to use Bybit Testnet with testnet credentials.

## Read the Bybit margin account and collateral {#account}

```sh
node bybit-margin-api.mts account
node bybit-margin-api.mts collateral
node bybit-margin-api.mts collateral --asset BTC,ETH --out exports/collateral.json
node bybit-margin-api.mts limits --asset USDT,BTC
```

`account` combines the account margin mode, spot margin state and Unified wallet equity and margin rates. `collateral` lists the currencies enabled as collateral or available for your account to borrow, together with their collateral ratios. Filter with `--asset` to inspect specific currencies.

`limits` shows the maximum loan and splits existing debt into flexible and fixed borrowing, and into spot and derivatives borrowing. The maximum loan can be zero when spot margin is disabled or no collateral currency is enabled.

## Download Bybit borrowing interest history {#interest}

```sh
node bybit-margin-api.mts interest --days 30 --out exports/bybit-interest.csv
node bybit-margin-api.mts interest-total --days 30
node bybit-margin-api.mts rate-history --asset USDT,BTC --days 1
```

The program divides interest history into seven-day windows and follows Bybit's pagination cursor. Use `--pages` if it reports that more records remain.

## Check and place a Bybit spot margin order {#orders}

```sh
node bybit-margin-api.mts check --symbol BTCUSDT --side buy
node bybit-margin-api.mts order --symbol BTCUSDT --side buy --price 40000 --quantity 0.001
node bybit-margin-api.mts cancel --symbol BTCUSDT --order YOUR_ORDER_ID
```

`check` returns the maximum quantity and amount available with borrowing and without it. `order` prepares a spot limit order with `isLeverage: 1`. The client order ID is printed before submission so you can look up the order if the request times out.

## Borrow, repay and change margin settings {#borrow}

```sh
node bybit-margin-api.mts enable
node bybit-margin-api.mts enable-collateral --asset BTC
node bybit-margin-api.mts leverage --leverage 3
node bybit-margin-api.mts borrow --asset USDT --amount 100
node bybit-margin-api.mts repay --asset USDT --amount 50
node bybit-margin-api.mts repay --asset USDT --type ALL
```

Spot margin must first be enabled for your account on Bybit. Repayment uses only your available balance of the debt currency and does not convert other assets. Omit `--amount` to repay the full liability of the selected type. The default type is `FLEXIBLE`; `FIXED` selects fixed borrowing and `ALL` selects both. A repayment can return a processing status, so check `limits` to confirm the resulting liability.

## Monitor Bybit margin rates {#monitor}

```sh
node bybit-margin-api.mts watch --alert 0.7 --samples 20 --every 30
```

Each sample includes the initial and maintenance margin rates. The program sets `alert` when the maintenance margin rate reaches or exceeds your threshold. It does not change the account.

## Run a local Bybit margin dashboard {#dashboard}

```sh
node bybit-margin-api.mts serve --port 3000
```

Open `http://127.0.0.1:3000`. Without credentials, the dashboard shows public borrowing rates. With credentials, it also shows the account, collateral, liabilities and interest. Every view can be downloaded as CSV. The server is read-only and listens only on localhost.

## Frequently asked questions {#faq}

### How do I place a leveraged spot order with the Bybit API?

Call `submitOrder()` with `category: "spot"` and `isLeverage: 1`, after enabling spot margin for the account.

### How do I get current Bybit margin interest rates?

Call `getVIPMarginData()` for public rates by VIP level, or `getCollateralInfo()` for the rates and limits of your own account.

### Is Bybit spot margin the same as Bybit futures?

No. Spot margin borrows currencies to trade spot pairs. Futures trade derivative contracts. See the [Bybit Futures API guide](/guides/bybit-futures-api).

## Complete Bybit margin API program {#complete-program}

<<< @/../examples/bybit-margin-api.ts

## Where to go next {#next-steps}

- [Get started with the Bybit API](/guides/bybit-api-nodejs)
- [Place and manage Bybit orders](/guides/orders)
- [Trade Bybit futures](/guides/bybit-futures-api)
- [Export trade history from 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-trade-history-api.html)
- [Explore Siebly SDKs](https://siebly.com/)
