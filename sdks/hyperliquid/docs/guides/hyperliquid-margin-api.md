---
title: "Hyperliquid Margin and Leverage API in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Use the Hyperliquid API in TypeScript to read margin tiers, calculate initial and maintenance margin, monitor cross and isolated margin, and change leverage with the Siebly SDK."
---

# Hyperliquid Margin and Leverage API in TypeScript {#hyperliquid-margin-api}

Hyperliquid perpetual markets support cross margin and isolated margin. Cross margin shares collateral between positions, while isolated margin limits collateral to one position. The maximum leverage depends on the market and the size of the position.

The [@siebly/hyperliquid-api](https://www.npmjs.com/package/@siebly/hyperliquid-api) Hyperliquid TypeScript SDK from [Siebly](https://siebly.io/) returns typed margin tables and account data. The [complete program](#complete-program) lists leverage limits for native and HIP-3 perpetuals, calculates margin requirements, monitors an account and previews leverage or isolated margin changes.

## Install and list Hyperliquid leverage limits {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/hyperliquid-api
```

Save the complete program as `hyperliquid-margin-api.mts` and run:

```sh
node hyperliquid-margin-api.mts markets --coin BTC,ETH,SOL
node hyperliquid-margin-api.mts markets --dex xyz --out exports/xyz-margin.csv
node hyperliquid-margin-api.mts markets --dex all --minLeverage 10 --margin cross
```

These requests are public and need no API key. The default is the main perpetual DEX. Use a DEX name such as `xyz` for HIP-3 markets, or `--dex all` for every perpetual DEX. On `markets`, `--margin cross` lists markets that allow cross margin, and `--margin isolated` lists markets restricted to isolated margin. Add `--testnet` to use Hyperliquid Testnet.

## Read Hyperliquid margin tiers {#tiers}

```sh
node hyperliquid-margin-api.mts tiers --coin BTC
node hyperliquid-margin-api.mts tiers --coin ATOM --format json
```

Each market has a `marginTableId`. When the ID is below 50, the market has one tier and its maximum leverage equals that ID. For larger IDs, the program reads the tiers from `getPerpAssetContexts()` and calls `getMarginTable()` if metadata does not include the table.

## Calculate initial and maintenance margin {#calculate}

```sh
node hyperliquid-margin-api.mts calculate --coin BTC --notional 10000
node hyperliquid-margin-api.mts calculate --coin ETH --size 2 --leverage 5
```

Set either `--notional`, the position value in the market's collateral token, or `--size`, the quantity of the asset. The program uses the current mark price.

- Initial margin is the position value divided by your selected leverage.
- The maintenance margin rate is half of the initial margin rate at the tier's maximum leverage. For a tier with 20x maximum leverage, the maintenance rate is 2.5%.
- Maintenance margin is the position value multiplied by the maintenance rate, minus the tier's maintenance deduction. The deduction keeps maintenance margin continuous between tiers.

If you omit `--leverage`, the program compares several leverage settings. The calculation excludes trading costs and funding. Portfolio margin accounts can have different requirements.

## Read account margin across perpetual DEXs {#account}

```sh
node hyperliquid-margin-api.mts account --wallet 0xYOUR_PUBLIC_WALLET
node hyperliquid-margin-api.mts account --wallet 0xYOUR_PUBLIC_WALLET --dex main --out exports/account.csv
node hyperliquid-margin-api.mts availability --wallet 0xYOUR_PUBLIC_WALLET --coin BTC,ETH
```

Reading an account requires only a public wallet address. You can also set `HYPERLIQUID_ACCOUNT_ADDRESS`.

`account` reads every perpetual DEX by default. Account rows show the account value, withdrawable amount and the cross maintenance margin reported by Hyperliquid. `crossMaintenanceRatioPercent` divides that maintenance margin by the cross account value. Position rows show each position's margin mode, leverage, calculated maintenance margin and distance to liquidation. Amounts remain in the collateral token of each DEX and are not added together across DEXs. For unified accounts and portfolio margin, collateral can also be held in Spot, so use the exchange's account data together with the [positions API guide](/guides/hyperliquid-positions-api).

`availability` shows the wallet's account mode and its current leverage for each requested market, even when there is no open position. It also returns the available trading capacity for buys and sells.

## Monitor margin and detect changes to leverage limits {#monitor}

```sh
node hyperliquid-margin-api.mts watch --wallet 0xYOUR_PUBLIC_WALLET --dex main --samples 20 --every 15 --threshold 10 --format jsonl --out exports/margin.jsonl
node hyperliquid-margin-api.mts markets --out exports/margin-before.json
node hyperliquid-margin-api.mts compare --before exports/margin-before.json
```

`watch` appends snapshots to the output file. A position has `alert` set to true when its distance to liquidation is at or below `--threshold`, expressed as a percentage of the mark price. `compare` reports added and removed markets and changes in maximum leverage, margin mode or margin tables. Use the same `--dex` and `--coin` filters for both snapshots.

## Change leverage and adjust isolated margin {#change}

```sh
node hyperliquid-margin-api.mts set-leverage --wallet 0xYOUR_PUBLIC_WALLET --coin BTC --leverage 3 --margin cross --testnet
node hyperliquid-margin-api.mts adjust-margin --wallet 0xYOUR_PUBLIC_WALLET --coin ETH --amount 25 --testnet
```

Both commands only preview the change until you add `--execute`. To submit it, set `HYPERLIQUID_API_WALLET_KEY` to an approved API wallet for your main account. Use a dedicated API wallet with the minimum permissions required, and restrict access with strict IP whitelists on your server and firewall. Keep the private key on the server.

`adjust-margin` adds collateral to an isolated position. Use a negative `--amount` to remove collateral. The program converts the amount to the six-decimal integer expected by `updateIsolatedMargin()`: `1000000` represents one unit of collateral. Strict isolated markets do not allow margin removal. If a submitted request times out, read the account before sending another change.

## Run a local Hyperliquid margin dashboard {#dashboard}

```sh
node hyperliquid-margin-api.mts serve --port 3000
```

Open `http://127.0.0.1:3000`. The localhost dashboard shows public market data only. `/api/markets` accepts `coin` and `format=csv`.

## Frequently asked questions {#faq}

### How do I change leverage with the Hyperliquid API?

Call `updateLeverage()` with the asset, an integer leverage and `isCross`. Set `isCross` to `true` for cross margin or `false` for isolated margin.

### What is the difference between cross and isolated margin on Hyperliquid?

Cross margin is shared by cross positions. Isolated margin is assigned to a single position. Add or remove isolated margin with `updateIsolatedMargin()`.

### Do I need an API wallet to check Hyperliquid margin?

No. Market limits are public, and account margin can be read with a public wallet address. An API wallet is only needed to change leverage or margin.

## Complete Hyperliquid margin API program {#complete-program}

<<< @/../examples/hyperliquid-margin-api.ts

## Where to go next {#next-steps}

- [Get started with the Hyperliquid API](/guides/hyperliquid-api-nodejs)
- [Create and secure a Hyperliquid API wallet](/guides/api-key)
- [Read Hyperliquid positions](/guides/hyperliquid-positions-api)
- [Read Kraken margin data](https://docs.siebly.com/kraken/guides/kraken-margin-api.html)
- [Read and change leverage and margin across 10 crypto exchanges](/guides/crypto-margin-api)
- [Explore Siebly SDKs for other exchanges](https://siebly.com/)
- [Hyperliquid paper trading with virtual USDC](/guides/hyperliquid-paper-trading)

## Hyperliquid Unified Account API guide {#hyperliquid-unified-account-api}

See the [Hyperliquid Unified Account API guide](/guides/hyperliquid-unified-account-api).
