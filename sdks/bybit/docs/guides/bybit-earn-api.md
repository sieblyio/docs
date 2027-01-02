---
title: "Bybit Earn API in TypeScript: savings, staking and rewards"
titleTemplate: ":title | Siebly Docs"
description: "Use the Bybit Earn API in TypeScript to list flexible savings and on-chain staking products, read historical APR, and export positions, rewards and orders with the Siebly SDK."
---

# Bybit Earn API in TypeScript {#bybit-earn-api}

Read Bybit flexible savings and on-chain Earn products with [bybit-api](https://www.npmjs.com/package/bybit-api), the Bybit TypeScript SDK from [Siebly](https://siebly.io/). The [complete program](#complete-program) is read-only: it lists products, downloads APR history and exports your account's positions and rewards without staking or redeeming funds.

## Install and list Bybit Earn products {#install}

Use Node.js 24 or later.

```sh
npm install bybit-api
```

Save the complete program as `bybit-earn-api.mts` and run:

```sh
node bybit-earn-api.mts products --coin USDT,ETH,SOL --sort apr
node bybit-earn-api.mts products --category FlexibleSaving --coin USDT --amount 100 --out exports/products.csv
```

Products are public. The program calls `getEarnProduct()` for `FlexibleSaving` and `OnChain` and hides unavailable products unless you add `--all`. `aprPercent` is expressed in percent, so `2.34` means 2.34%. Add `--testnet` to use Bybit testnet.

## Read historical APR and estimate rewards {#history}

```sh
node bybit-earn-api.mts history --category OnChain --product 1 --days 30 --out exports/apr.csv
node bybit-earn-api.mts estimate --coin ETH --amount 2 --days 90
```

Use different `--product` values from the products list. The estimate assumes the current APR stays constant and calculates rewards in the same coin, with simple interest and with daily compounding. Actual APRs can change. Some products apply tiered rates or bonus conditions that this estimate does not include.

## Record and compare Earn product changes {#record}

```sh
node bybit-earn-api.mts products --coin USDT,ETH --out exports/earn-1.json
node bybit-earn-api.mts compare --coin USDT,ETH --before exports/earn-1.json
node bybit-earn-api.mts record --coin USDT,ETH --samples 24 --every 3600 --out exports/earn.jsonl
```

`compare` reports added and removed products and changes in APR or availability. Use the same filters as the saved snapshot.

## Export Earn positions, rewards and orders {#account}

Set `BYBIT_API_KEY` and `BYBIT_API_SECRET` in your environment. Use a read-only API key with the minimum permissions needed, including Earn access, and restrict it with a strict IP whitelist.

```sh
node bybit-earn-api.mts positions --group coin
node bybit-earn-api.mts rewards --category FlexibleSaving --days 30 --group day --out exports/rewards.csv
node bybit-earn-api.mts orders --category FlexibleSaving --days 30
node bybit-earn-api.mts orders --category OnChain --order YOUR_ORDER_ID
```

Positions hide fully redeemed amounts unless you add `--all`. Rewards and orders are paginated. All reward totals remain in the original coin and are separated by status.

## Run a local Bybit Earn dashboard {#dashboard}

```sh
node bybit-earn-api.mts serve --port 3000
```

Open `http://127.0.0.1:3000`. The localhost dashboard shows public products only. `/api/products` accepts `coin`, `category` and `format=csv`.

## Complete Bybit Earn API program {#complete-program}

<<< @/../examples/bybit-earn-api.ts

## Where to go next {#next-steps}

- [Get started with the Bybit API](/guides/bybit-api-nodejs)
- [Create and secure API keys](/guides/authentication)
- [Read Hyperliquid staking data](https://docs.siebly.com/hyperliquid/guides/hyperliquid-staking-api.html)
- [Explore Siebly SDKs for other exchanges](https://siebly.com/)
