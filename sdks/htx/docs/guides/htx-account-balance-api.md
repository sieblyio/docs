---
title: "HTX account balance API in Node.js and TypeScript: portfolio, deposits and withdrawals"
titleTemplate: ":title | Siebly Docs"
description: "Use the HTX API in TypeScript to read account balances, calculate portfolio value, export deposits and withdrawals, summarise trades and compare balance snapshots with the Siebly SDK."
---

# HTX account balance API in Node.js and TypeScript {#htx-account-balance-api}

Read your HTX balances and calculate their value using the [`@siebly/htx-api`](https://www.npmjs.com/package/@siebly/htx-api) HTX TypeScript SDK from [Siebly](https://siebly.io/). The [complete program](#complete-program) is read-only: it combines accounts, values assets, reads margin balances and exports account history. It never places orders or moves funds.

## Install and save the program {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/htx-api
```

Save the complete program as `htx-account-balance-api.mts`. Set `HTX_API_KEY` and `HTX_API_SECRET` for account commands. Grant only the minimum permissions needed, restrict every API key with a strict IP whitelist and never enable withdrawals. A read-only key is sufficient for this program.

## Get your HTX account balances {#balances}

```sh
node htx-account-balance-api.mts accounts --format table
node htx-account-balance-api.mts balances --format table
node htx-account-balance-api.mts balances --quote BTC --out exports/balances-btc.csv
node htx-account-balance-api.mts balances --min-value 10 --out exports/balances.csv
```

HTX can have several accounts, such as spot, isolated margin and cross margin. `balances` reads every account returned by `getAccounts()` and combines holdings of the same asset. It separates available, frozen and borrowed amounts and subtracts loans and interest to calculate the net quantity.

Assets are valued in USDT by default. Change this with `--quote`. The program finds a direct price or converts through other online markets. Assets without a price remain in the output with an empty value. Other HTX balance categories are included in the `other` field.

## Read valuations, margin balances and subaccounts {#valuation}

```sh
node htx-account-balance-api.mts valuation --quote USD --format table
node htx-account-balance-api.mts valuation --type spot --quote BTC
node htx-account-balance-api.mts margin --format table
node htx-account-balance-api.mts subaccounts --format table
```

`valuation` asks HTX for the total value of each account type. HTX supports BTC or fiat currencies for this endpoint. `margin` separates cross and isolated margin balances and includes the risk rate reported by HTX. The `subaccounts` command requires a main account key.

## Read trades, orders, deposits and withdrawals {#history}

```sh
node htx-account-balance-api.mts orders --format table
node htx-account-balance-api.mts trades --symbol btcusdt --limit 500 --format table
node htx-account-balance-api.mts transfers --currency usdt --limit 500 --hide --out exports/transfers.csv
node htx-account-balance-api.mts transfers --type deposit --out exports/deposits.json
```

`trades` summarises recent fills by symbol and side, with the quantity, value and average price. `transfers` pages through deposit and withdrawal records. Add `--hide` to omit deposit and withdrawal addresses from the output.

## Compare HTX balance snapshots {#compare}

```sh
node htx-account-balance-api.mts balances --out exports/morning.json
node htx-account-balance-api.mts compare --before exports/morning.json --format table
node htx-account-balance-api.mts balances --out exports/evening.json
node htx-account-balance-api.mts compare --before exports/morning.json --after exports/evening.json --out exports/changes.csv
```

Each row shows the change in quantity and the change in value, including changes caused by price movements.

## Get prices and currency networks without an API key {#public}

```sh
node htx-account-balance-api.mts prices --currency BTC,ETH,TRX --format table
node htx-account-balance-api.mts networks --currency btc,usdt --format table
node htx-account-balance-api.mts serve --port 3000
```

The localhost dashboard at `http://127.0.0.1:3000` shows only public prices and networks. It never reads account data. Add `?currency=BTC,ETH` to `/api/prices`, and `format=csv` to download CSV.

## Frequently asked questions {#faq}

### Why is my available HTX balance lower than my total balance?

Funds reserved for open orders or other operations are frozen. The `available` field counts only funds that HTX reports as available for trading.

### How do I read HTX futures balances?

See the [HTX Futures API guide](/guides/htx-futures-api), which uses `FuturesClient`.

### Can I receive balance changes automatically?

Yes. Subscribe to [HTX private account updates](/guides/private-streams).

## Complete account balance API program {#complete-program}

<<< @/../examples/htx-account-balance-api.ts

## Where to go next {#next-steps}

- [Set up HTX authentication](/guides/authentication)
- [Read a crypto portfolio across 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-portfolio-api.html)
- [Work with HTX futures](/guides/htx-futures-api)
- [Explore Siebly SDKs for other exchanges](https://siebly.com/)
