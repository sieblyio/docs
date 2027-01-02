---
title: "Hyperliquid lending API in TypeScript: borrow, supply and interest rates"
titleTemplate: ":title | Siebly Docs"
description: "Use the Hyperliquid API in TypeScript to read lending reserves, borrow and supply rates, wallet balances and interest history, and calculate borrowing capacity with the Siebly SDK."
---

# Hyperliquid lending and borrowing API in TypeScript {#hyperliquid-lending-api}

Read Hyperliquid lending data using the [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) Hyperliquid TypeScript SDK from [Siebly](https://siebly.io/). The [complete program](#complete-program) lists reserves and interest rates, reads a public wallet's supplied and borrowed amounts, downloads interest history and calculates borrowing capacity under different prices.

## Install and list Hyperliquid lending reserves {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/hyperliquid-api
```

Save the complete program as `hyperliquid-lending-api.mts` and run:

```sh
node hyperliquid-lending-api.mts reserves --format table
node hyperliquid-lending-api.mts reserves --token USDC,USDH --out exports/stablecoins.csv
node hyperliquid-lending-api.mts reserves --sort utilisation --out exports/reserves.json
```

The program combines `getAllBorrowLendReserveStates()` with `getSpotMetadata()` to show token names. No API key or private key is needed. Each reserve includes supply and borrow annual rates, utilisation, available liquidity, supplied and borrowed totals, the oracle price and the loan-to-value ratio. A loan-to-value ratio of zero means that the token does not add borrowing capacity.

Sort with `--sort supplied`, `borrow-rate`, `supply-rate`, `utilisation`, `available` or `token`. Add `--testnet` to read Hyperliquid testnet.

## Read a wallet's lending balances and interest {#account}

```sh
node hyperliquid-lending-api.mts account --wallet 0xYOUR_PUBLIC_WALLET --format table
node hyperliquid-lending-api.mts interest --wallet 0xYOUR_PUBLIC_WALLET --days 7 --group day --out exports/interest.csv
node hyperliquid-lending-api.mts interest --wallet 0xYOUR_PUBLIC_WALLET --token USDC --group token
```

`account` shows supplied and borrowed amounts and the account health reported by Hyperliquid. The difference between the current value and its basis is shown in the interest columns. `interest` downloads interest history for seven days by default. Set `--days`, `--from` or `--to`, and group by `day` or `token`. Supply and borrow interest are reported separately in units of each token.

## Calculate Hyperliquid borrowing capacity {#capacity}

```sh
node hyperliquid-lending-api.mts capacity --token HYPE --amount 100 --borrow-token USDC
node hyperliquid-lending-api.mts capacity --wallet 0xYOUR_PUBLIC_WALLET --borrow-token USDC
```

The calculation multiplies collateral value by the token's loan-to-value ratio, subtracts existing debt when you pass a wallet, and limits the result to the liquidity available in the borrowed token's reserve. Combine `--wallet` with `--token` and `--amount` to model supplying additional collateral.

## Estimate interest and the effect of price changes {#scenarios}

```sh
node hyperliquid-lending-api.mts project --token USDC --amount 1000 --days 365 --format table
node hyperliquid-lending-api.mts stress --token HYPE --amount 100 --debt 2000 --borrow-token USDC
node hyperliquid-lending-api.mts stress --token HYPE --amount 100 --debt 2000 --changes=-40,-20,0
```

`project` calculates simple interest assuming that current rates remain unchanged, separately for supplying and for borrowing the same amount. `stress` changes the collateral price and shows the resulting debt-to-collateral ratio and borrowing capacity. The capacity limit is not necessarily Hyperliquid's liquidation price. Interest rates and collateral rules can change.

## Record and compare lending rates {#record}

```sh
node hyperliquid-lending-api.mts reserves --out exports/reserves-1.json
node hyperliquid-lending-api.mts compare --before exports/reserves-1.json --format table
node hyperliquid-lending-api.mts record --token USDC,HYPE --samples 120 --every 30 --out exports/rates.jsonl
```

`compare` reports changes in percentage points and in USD values against a saved JSON snapshot. `record` writes JSON Lines at an interval in seconds.

## Run a local Hyperliquid lending dashboard {#dashboard}

```sh
node hyperliquid-lending-api.mts serve --port 3000
```

Open `http://127.0.0.1:3000`. The localhost dashboard provides `/api/reserves`. Add `?token=USDC` to filter it, or `format=csv` to download CSV. Start the server with `--wallet` to add `/api/account`.

## Frequently asked questions {#faq}

### Does the Hyperliquid lending API require a private key?

No. This program only reads public reserves and public wallet data.

### How do I change a lending position?

Use `executeBorrowLendOperation()` on a signing `RestClient` to supply, withdraw, borrow or repay. Keep the signing key out of version control. For any exchange API keys, grant only the minimum permissions needed and restrict keys with a strict IP whitelist.

### Is Hyperliquid lending the same as HYPE staking?

No. Lending supplies tokens that other users can borrow. See the [Hyperliquid staking API guide](/guides/hyperliquid-staking-api) for staking.

## Complete lending API program {#complete-program}

<<< @/../examples/hyperliquid-lending-api.ts

## Where to go next {#next-steps}

- [Read Hyperliquid spot data](/guides/hyperliquid-spot-api)
- [Work with Hyperliquid deposits, withdrawals and transfers](https://docs.siebly.com/hyperliquid/guides/hyperliquid-transfers-api.html)
- [Stake HYPE with the Hyperliquid API](/guides/hyperliquid-staking-api)
- [Explore Siebly SDKs for other exchanges](https://siebly.com/)
