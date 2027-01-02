---
title: "Hyperliquid Subaccounts API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Use the Hyperliquid API in TypeScript to create, list and monitor subaccounts across native and HIP-3 perpetuals, transfer funds and trade with the Siebly SDK."
---

# Hyperliquid Subaccounts API in TypeScript and Node.js {#hyperliquid-subaccounts-api}

Hyperliquid subaccounts separate balances, positions and orders under one main account. Each subaccount has its own address, and you can use it for a different application or trading process without moving funds to another owner.

The [@siebly/hyperliquid-api](https://www.npmjs.com/package/@siebly/hyperliquid-api) Hyperliquid TypeScript SDK from [Siebly](https://siebly.io/) returns typed data for every subaccount. The [complete program](#complete-program) reads Spot balances and positions on native and [HIP-3](/guides/hyperliquid-hip3-api) perpetual markets, combines trading history, and previews account changes, transfers and orders.

## Install and list Hyperliquid subaccounts {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/hyperliquid-api
```

Save the complete program as `hyperliquid-subaccounts-api.mts` and run:

```sh
export HYPERLIQUID_ACCOUNT_ADDRESS=0xYOUR_PUBLIC_WALLET
node hyperliquid-subaccounts-api.mts list
node hyperliquid-subaccounts-api.mts list --wallet 0xYOUR_SUBACCOUNT_ADDRESS --format json
```

Reading accounts requires only a public address. If you pass a subaccount address, the program finds its main account with `getUserRole()`. It then calls `getSubAccountsWithAllDexStates()`, which returns Spot balances and the perpetual state of every subaccount. The main account is included in the results.

By default, the program reads the main account's HIP-3 state only for DEXs returned for its subaccounts. Add `--allDexes` to read every HIP-3 DEX for the main account. Add `--testnet` to use Hyperliquid Testnet.

Select accounts with `--sub`, using a name, an address or a comma-separated list, for example `--sub "Trading desk,Hedging"`. Use `--sub main` for the main account. If two accounts have the same name, use the address.

## Read subaccount balances and positions {#balances}

```sh
node hyperliquid-subaccounts-api.mts balances --out exports/subaccount-balances.json
node hyperliquid-subaccounts-api.mts holdings --token USDC
node hyperliquid-subaccounts-api.mts positions --coin BTC
node hyperliquid-subaccounts-api.mts exposure --out exports/exposure.csv
```

Empty balances are hidden unless you add `--empty`. `holdings` totals each asset separately for Spot and for each perpetual DEX. Unified accounts and portfolio margin accounts share collateral between Spot and perpetuals, so these locations are never added together as a single portfolio value.

`exposure` groups positions by market and shows long, short, gross and net exposure. `opposingPositions` is true when some accounts in the group are long and others are short in the same market.

## Read open orders and trading history {#history}

```sh
node hyperliquid-subaccounts-api.mts orders
node hyperliquid-subaccounts-api.mts orders --dex main,xyz --coin BTC
node hyperliquid-subaccounts-api.mts fills --days 7 --out exports/fills.csv
node hyperliquid-subaccounts-api.mts summary --days 30
node hyperliquid-subaccounts-api.mts ledger --days 30 --out exports/ledger.csv
node hyperliquid-subaccounts-api.mts agents
```

`fills` retrieves trades from the requested number of days, and `summary` groups them by account and market. Hyperliquid retains only the 10,000 most recent fills for each account. The program warns when history may be incomplete. Save regular exports to keep a longer record. Closed profit and loss in the summary excludes trading costs and funding.

`ledger` reads transfers, deposits, withdrawals and other non-funding account events. It removes duplicate entries when the same transfer appears in the histories of both the sending and receiving accounts.

`agents` lists the main account's API wallets, their expiry dates and any multisig signers.

## Monitor subaccounts and compare balances {#monitor}

```sh
node hyperliquid-subaccounts-api.mts watch --samples 20 --every 30 --format jsonl --out exports/position-changes.jsonl
node hyperliquid-subaccounts-api.mts compare --before exports/subaccount-balances.json
```

`watch` prints an initial position snapshot and then reports opened, changed and closed positions. `compare` shows balance changes since a saved JSON export from `balances`. Use the same account filters for both exports.

## Create and rename Hyperliquid subaccounts {#create}

```sh
node hyperliquid-subaccounts-api.mts create --name "Trading desk" --testnet
node hyperliquid-subaccounts-api.mts rename --sub 0xYOUR_SUBACCOUNT_ADDRESS --name "Market making" --testnet
```

Every command that changes an account only previews the action until you add `--execute`. Creating and renaming subaccounts and transferring funds requires the owner's key in `HYPERLIQUID_OWNER_PRIVATE_KEY`. The exchange can reject subaccount creation if the main account is not eligible; check the returned error if that happens.

Use strict IP whitelists on servers that hold signing keys, and grant only the minimum permissions needed wherever access controls are available. Keep owner keys on the server, separate from trading applications, and use dedicated API wallets for trading.

## Transfer and distribute funds {#transfer}

```sh
node hyperliquid-subaccounts-api.mts transfer --sub "Trading desk" --amount 100
node hyperliquid-subaccounts-api.mts transfer --sub "Trading desk" --location spot --token HYPE --amount 2 --direction from
node hyperliquid-subaccounts-api.mts transfer --sub "Trading desk" --location xyz --amount 50
node hyperliquid-subaccounts-api.mts distribute --sub "Trading desk,Hedging" --amount 200
```

The default direction is `to`, from the main account to the subaccount. Set `--direction from` to return funds to the main account. The default location is `main`, the main perpetual DEX. Set `--location spot` and `--token` for Spot tokens, or set `--location` to a HIP-3 DEX name to move that DEX's collateral.

`distribute` divides the total amount equally between the selected subaccounts, or all subaccounts if you omit `--sub`. Each distribution step is a separate transaction. If one fails, the program stops and marks the remaining steps as not submitted. For unified accounts, Hyperliquid determines the transferable amount when it receives the request. If a request times out, check `ledger` before retrying.

## Place and cancel orders for a subaccount {#trade}

```sh
node hyperliquid-subaccounts-api.mts place --sub "Trading desk" --coin BTC --side buy --size 0.001 --price 50000 --testnet
node hyperliquid-subaccounts-api.mts place --sub "Trading desk" --coin BTC --side sell --size 0.001 --price 100000 --reduceOnly --testnet
node hyperliquid-subaccounts-api.mts cancel --sub "Trading desk" --coin BTC --testnet
```

The program checks that the selected subaccount belongs to the main account and passes its address as `vaultAddress` in the order request. Set `HYPERLIQUID_API_WALLET_KEY` to an approved API wallet to submit orders. For a HIP-3 market, use the full coin name with its DEX prefix, such as `xyz:TSLA`. To cancel orders on a HIP-3 DEX, add `--dex xyz`. Use `--order` with an order ID to cancel one order, or `--coin` to cancel the subaccount's open orders in that market.

## Run a local Hyperliquid subaccounts dashboard {#dashboard}

```sh
node hyperliquid-subaccounts-api.mts serve --port 3000
```

Open `http://127.0.0.1:3000`. The localhost dashboard switches between accounts, balances, positions and combined exposure, and downloads each view as CSV. The JSON endpoint is `/api/data?view=positions`, and adding `&format=csv` returns CSV. The server binds to localhost and has no commands that change accounts.

## Frequently asked questions {#faq}

### How do I get a list of Hyperliquid subaccounts?

Call `getSubAccounts()` with the main account's address, or `getSubAccountsWithAllDexStates()` to include HIP-3 perpetual states in the same response. Both return no subaccounts when the address has none.

### How do I trade from a Hyperliquid subaccount?

Call `submitLimitOrder()` or another trading method with `{ vaultAddress: subaccountAddress }` as the options argument.

### Do I need a private key to read Hyperliquid subaccounts?

No. Subaccount balances, positions, orders and trade history are available from public wallet addresses. A signing key is required only to change accounts, transfer funds or trade.

## Complete Hyperliquid subaccounts API program {#complete-program}

<<< @/../examples/hyperliquid-subaccounts-api.ts

## Where to go next {#next-steps}

- [Get started with the Hyperliquid API](/guides/hyperliquid-api-nodejs)
- [Create and secure a Hyperliquid API wallet](/guides/api-key)
- [Read Hyperliquid positions](/guides/hyperliquid-positions-api)
- [Track Hyperliquid deposits, withdrawals and transfers](/guides/hyperliquid-transfers-api)
- [Read portfolios across exchanges](/guides/crypto-portfolio-api)
- [List and compare crypto subaccounts across 10 exchanges](/guides/crypto-subaccounts-api)
- [Explore Siebly SDKs for other exchanges](https://siebly.com/)
