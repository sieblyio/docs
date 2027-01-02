---
title: "Binance Simple Earn and Staking API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Read Binance Simple Earn flexible and locked products, APRs, positions, rewards and ETH and SOL staking holdings in TypeScript with the Siebly Binance SDK."
---

# Binance Simple Earn and Staking API in TypeScript and Node.js {#binance-earn-api}

Use the [binance](https://www.npmjs.com/package/binance) TypeScript SDK from [Siebly](https://siebly.io/) to read Binance Simple Earn products, account positions and rewards. The [complete program](#complete-program) handles pagination, converts annual rates to percentages and exports JSON or CSV. It also reads ETH and SOL staking holdings. All commands are read-only.

| Data | `MainClient` method |
| --- | --- |
| Flexible Earn products | `getFlexibleSavingProducts()` |
| Locked Earn products | `getSimpleEarnLockedProductList()` |
| Simple Earn account | `getSimpleEarnAccount()` |
| Flexible positions | `getFlexibleProductPosition()` |
| Locked positions | `getLockedProductPosition()` |
| Reward history | `getFlexibleRewardsHistory()`, `getLockedRewardsHistory()` |
| Historical flexible APRs | `getRateHistory()` |
| ETH and SOL staking | `getEthStakingAccountV2()`, `getSolStakingAccount()` |

## Install and configure access {#install}

Use Node.js 24 or later.

```sh
npm install binance
```

Create a Binance API key with read-only permissions and a strict IP whitelist. Do not enable trading or withdrawals for this program. Set the credentials in your server environment:

```sh
export BINANCE_API_KEY=YOUR_BINANCE_API_KEY
export BINANCE_API_SECRET=YOUR_BINANCE_API_SECRET
```

Save the complete program as `binance-earn-api.mts`.

## List Binance Simple Earn products and APRs {#products}

```sh
node binance-earn-api.mts products --asset USDT --available
node binance-earn-api.mts products --type locked --sort duration --out exports/locked.csv
```

Products are sorted by base APR from highest to lowest by default. Binance returns a rate such as `0.032`, which the program displays as `3.2` percent. Flexible products can also include tiered bonus rates, shown in `tieredAprs`. Locked products show their duration, reward asset and minimum purchase amount. Rates can change, and product availability depends on the account.

## Read Simple Earn positions {#account}

```sh
node binance-earn-api.mts account --out exports/earn-positions.json
node binance-earn-api.mts account --type flexible --json
```

The account summary shows the total flexible and locked value in USDT. Each position includes its asset, amount and annual rate. The program also totals position amounts separately for each asset.

## Export Binance Earn rewards {#rewards}

```sh
node binance-earn-api.mts rewards --days 30 --out exports/earn-rewards.csv
node binance-earn-api.mts rates --product USDT001 --days 7
```

The rewards command combines flexible and locked rewards and totals them by reward asset. Copy the product ID from the products command to read historical rates. History commands read up to 30 days per run.

## Read ETH and SOL staking holdings {#staking}

```sh
node binance-earn-api.mts staking
node binance-earn-api.mts staking --asset SOL --json
```

This returns ETH holdings, WBETH and BETH balances, SOL and BNSOL balances, and the rewards received over the last 30 days.

Exports include every downloaded row, while `--limit` controls the displayed rows. Each collection is read 100 rows at a time, for up to 20 pages by default. If a collection exceeds that limit, the program prints a warning and exits with a non-zero status. Increase `--pages` to download the remaining rows.

## Frequently asked questions {#faq}

### Does Binance have a Simple Earn API?

Yes. The Binance API exposes Simple Earn products, positions, subscriptions, redemptions and history. The Siebly `binance` SDK provides TypeScript methods for these endpoints.

### Can I use this program to check rewards without moving funds?

Yes. Every command only reads account or product data.

### What is the difference between flexible and locked Simple Earn products?

Flexible products can generally be redeemed without waiting for a fixed term. Locked products have a fixed duration and a redemption date. Available products and rates are returned by the API for the authenticated account.

## Complete Binance Earn API program {#complete-program}

<<< @/../examples/binance-earn-api.ts

## Where to go next {#next-steps}

- [Get started with the Binance API](/guides/binance-api-nodejs)
- [Binance API authentication](/guides/authentication)
- [Hyperliquid staking API](https://docs.siebly.com/hyperliquid/guides/hyperliquid-staking-api.html)
- [Explore Siebly SDKs](https://siebly.com/)
