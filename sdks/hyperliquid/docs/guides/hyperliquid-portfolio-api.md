---
title: "Hyperliquid Portfolio API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Read Hyperliquid portfolio history, account value, PnL, Spot balances, perpetual positions and vault deposits with the @siebly/hyperliquid-api TypeScript SDK, and export CSV, JSON or HTML reports."
faq:
  - q: "How do I get a Hyperliquid portfolio from the API?"
    a: "Call `RestClient.getPortfolio()` with the public account address. It returns account value history, PnL history and volume for several periods."
  - q: "Does the Hyperliquid portfolio API need a private key?"
    a: "No. Portfolio history, balances, positions and vault deposits are public and only require the account address."
  - q: "Why did my Hyperliquid account value change by a different amount than my PnL?"
    a: "Account value also changes when funds are deposited, withdrawn or transferred. Use the PnL series to read trading performance."
  - q: "Can I read a Hyperliquid portfolio on Testnet?"
    a: "Yes. Add `--testnet` and use an account address on Testnet. Mainnet and Testnet accounts have separate balances and history."
---

# Hyperliquid Portfolio API in TypeScript and Node.js

Use the [@siebly/hyperliquid-api](https://www.npmjs.com/package/@siebly/hyperliquid-api) Hyperliquid TypeScript SDK from [Siebly](https://siebly.com/) to read a wallet's portfolio history and current holdings. The program below combines several accounts into one report and saves CSV, JSON or HTML. It only reads public data.

## Install the Hyperliquid SDK and read a portfolio {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/hyperliquid-api
```

Save the [complete program](#complete-program) as `hyperliquid-portfolio-api.mts`. Replace the example address with the public address of the account you want to read.

```sh
node hyperliquid-portfolio-api.mts show --user 0x1111111111111111111111111111111111111111
node hyperliquid-portfolio-api.mts show --user 0x1111111111111111111111111111111111111111 --subaccounts --all-dexes
node hyperliquid-portfolio-api.mts show --user 0x1111111111111111111111111111111111111111 --period week --testnet
```

You can also set `HYPERLIQUID_ACCOUNT_ADDRESS` instead of passing `--user`. Separate up to ten account addresses with commas. `--subaccounts` adds the subaccounts returned by `getSubAccounts()`, without duplicating addresses, up to 20 accounts in total.

## Hyperliquid portfolio history periods {#periods}

`getPortfolio()` returns an array of pairs. Each pair contains a period name and a snapshot with `accountValueHistory`, `pnlHistory` and `vlm`, the trading volume for that period.

| Periods | Contents |
| --- | --- |
| `day`, `week`, `month`, `allTime` | The whole account portfolio |
| `perpDay`, `perpWeek`, `perpMonth`, `perpAllTime` | Perpetual trading only |

The program prints a summary for every period. For each history point, it matches the account value and PnL by timestamp. If a timestamp is present only in the account value series, the PnL field is empty.

Account value changes include deposits, withdrawals and transfers. The PnL series is reported separately, so do not treat the difference between the first and last account values as trading performance. See the [Hyperliquid PnL API](/guides/hyperliquid-pnl-api) for realised and unrealised results calculated from fills.

## Read current balances, positions and vault deposits {#balances}

`getBalances()` returns Spot balances and the default perpetual account. Spot balances are expressed in units of each token; the program does not convert them into a single currency. `getUserVaultDeposits()` returns vault equity and the end of each deposit lockup period.

By default, the program reads the default perpetual DEX. Add `--all-dexes` to call `getPerpDexs()` and also read each HIP-3 DEX with `getPerpAccountSummary()`. This makes additional requests for every account.

The output includes the account mode from `getUserAbstraction()`. Unified accounts and portfolio margin accounts share collateral between Spot and perpetual trading. The program keeps each component separate and does not add them into a combined total, which could count the same collateral more than once or mix different tokens.

The requests are separate snapshots and are not an atomic view of the account. For live updates, see [Hyperliquid account updates](/guides/private-streams).

## Export Hyperliquid portfolio data {#export}

```sh
node hyperliquid-portfolio-api.mts csv --user 0x1111111111111111111111111111111111111111 --period month --out exports/portfolio.csv
node hyperliquid-portfolio-api.mts json --user 0x1111111111111111111111111111111111111111 --period allTime --subaccounts --out exports/portfolio.json
node hyperliquid-portfolio-api.mts html --user 0x1111111111111111111111111111111111111111 --period week --out exports/portfolio.html
```

CSV contains the selected period's account value and PnL history for each account. JSON contains the full report. HTML creates a standalone page with an account value chart and tables; the chart spaces returned samples evenly. The program does not overwrite an existing file and creates output files with permissions that allow only the owner to read and write them.

## Frequently asked questions {#faq}

### How do I get a Hyperliquid portfolio from the API?

Call `RestClient.getPortfolio()` with the public account address. It returns account value history, PnL history and volume for several periods.

### Does the Hyperliquid portfolio API need a private key?

No. Portfolio history, balances, positions and vault deposits are public and only require the account address.

### Why did my Hyperliquid account value change by a different amount than my PnL?

Account value also changes when funds are deposited, withdrawn or transferred. Use the PnL series to read trading performance.

### Can I read a Hyperliquid portfolio on Testnet?

Yes. Add `--testnet` and use an account address on Testnet. Mainnet and Testnet accounts have separate balances and history.

## Complete Hyperliquid portfolio API program {#complete-program}

<<< @/../examples/hyperliquid-portfolio-api.ts

## Related Hyperliquid portfolio guides {#related}

- [Hyperliquid Account Balance API](/guides/hyperliquid-account-balance-api)
- [Hyperliquid wallet API](/guides/hyperliquid-wallet-api)
- [Hyperliquid positions API](/guides/hyperliquid-positions-api)
- [Hyperliquid subaccounts API](/guides/hyperliquid-subaccounts-api)
- [Hyperliquid vaults API](/guides/hyperliquid-vaults-api)
- [Hyperliquid SDK on Siebly.io](https://siebly.io/sdk/hyperliquid/javascript)
- [Crypto portfolio API for 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-portfolio-api.html)

## Cross-exchange crypto risk API {#crypto-risk-api}

To calculate value at risk, expected shortfall and stress scenarios for a portfolio across Hyperliquid and nine other exchanges, see the [crypto risk API guide](/guides/crypto-risk-api).