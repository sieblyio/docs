---
title: "Hyperliquid Wallet API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Read any Hyperliquid wallet in TypeScript with @siebly/hyperliquid-api. Identify addresses, get Spot balances, perpetual and HIP-3 positions, staking, vault deposits and open orders, and track changes."
---

# Hyperliquid Wallet API in TypeScript and Node.js

Use the [@siebly/hyperliquid-api](https://www.npmjs.com/package/@siebly/hyperliquid-api) SDK to look up a Hyperliquid wallet from its public address. The [complete program](#complete-program) identifies the type of address and collects the account's Spot balances, perpetual positions, HYPE staking, vault deposits and open orders into one snapshot.

To match an order to its fills after a timeout, use the [Hyperliquid API order lookup module](/guides/hyperliquid-api-nodejs#check-order).

## Install and identify a Hyperliquid address {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/hyperliquid-api
```

Save the complete program as `hyperliquid-wallet-api.mts`. Replace the example address with the public address you want to read.

```sh
WALLET=0x0000000000000000000000000000000000000001
node hyperliquid-wallet-api.mts identify --wallet "$WALLET"
```

`identify` calls `getUserRole()`. An address can be a user account, an API wallet, a subaccount or a vault, or it can be `missing` if Hyperliquid has no record of it. For an API wallet, the program resolves the main account that approved it. For a subaccount, it keeps reading the subaccount and reports its master address. The output also lists approved API wallets with their expiry times, multi-signature signers and subaccounts.

## Get a Hyperliquid wallet snapshot {#snapshot}

```sh
node hyperliquid-wallet-api.mts snapshot --wallet "$WALLET" --format table
node hyperliquid-wallet-api.mts snapshot --wallet "$WALLET" --dexes all --subaccounts --view summary --format table
node hyperliquid-wallet-api.mts snapshot --wallet "$WALLET" --view positions --format table
node hyperliquid-wallet-api.mts snapshot --wallet "$WALLET" --view orders --format csv --out orders.csv
```

| View | Contents |
| --- | --- |
| `holdings` | Spot balances, perpetual account values, staked HYPE and vault equity |
| `positions` | Position size, side, entry price, leverage, unrealised PnL and liquidation price |
| `orders` | Open orders, including side, price, remaining size and whether the order is reduce-only |
| `summary` | Estimated USDC value for each wallet and source |

The program always reads the native perpetual exchange. By default it also reads the `xyz` HIP-3 DEX. Pass `--dexes xyz,flx` to choose DEXs, `--dexes all` to read every listed DEX, or `--dexes none` to read only native perpetuals. Reading every DEX for several subaccounts sends more requests, so select only the DEXs you need when polling repeatedly.

`--view` applies to table and CSV output. JSON output contains the complete snapshot, including the account mode returned by `getUserAbstraction()`.

## How wallet values are estimated {#values}

USDC is valued at 1. Other Spot tokens use the mark price of their USDC Spot pair, choosing the pair with the highest 24-hour volume when there is more than one. If a token has no USDC pair, the program tries to convert through another priced token. A balance without an available price has a null `value`.

Each perpetual account is valued using the collateral token of its DEX. Staked HYPE uses the HYPE Spot price.

The program does not add these sources into a single net worth. With a unified account or portfolio margin, the same collateral can appear in both Spot balances and perpetual account values. Subaccounts are listed separately from their master account.

This snapshot covers Hyperliquid exchange accounts. It does not read tokens held in HyperEVM contracts.

## Save and compare Hyperliquid wallet snapshots {#compare}

```sh
node hyperliquid-wallet-api.mts snapshot --wallet "$WALLET" --out wallet-before.json
node hyperliquid-wallet-api.mts snapshot --wallet "$WALLET" --out wallet-after.json
node hyperliquid-wallet-api.mts diff --input wallet-before.json --against wallet-after.json --format table
node hyperliquid-wallet-api.mts snapshot --input wallet-after.json --view positions --format csv --out positions.csv
```

Save JSON snapshots when you want to reopen or compare them. `diff` reports changes in holding amounts and signed position sizes. A positive position size is long and a negative size is short. Both snapshots must refer to the same account and network and cover the same DEXs and subaccount settings. Snapshots with failed requests are rejected so that missing data is not reported as a change.

Reopening a snapshot with `--input` makes no network requests. `--out` refuses to overwrite an existing file.

## Open a Hyperliquid wallet dashboard {#dashboard}

```sh
node hyperliquid-wallet-api.mts serve --wallet "$WALLET" --dexes all --port 8799 --seconds 600
```

Open `http://127.0.0.1:8799`. The dashboard refreshes every 60 seconds. Set another period with `--interval`, with a minimum of 15 seconds. It serves JSON at `/api/snapshot` and CSV downloads at `/api/wallet.csv?view=holdings`. The server listens only on localhost. Press Ctrl+C to stop it.

## Hyperliquid wallet API questions {#faq}

### Does the Hyperliquid wallet API need a private key?

No. This program reads public account data and cannot sign transactions or move funds.

### How do I read a master account and its subaccounts?

Pass the master address with `--subaccounts`. If you pass a subaccount address, the program reads only that subaccount.

### Can I read a wallet on Hyperliquid Testnet?

Yes. Add `--testnet`. Testnet accounts are separate from Mainnet accounts. If you omit `--dexes` on Testnet and `xyz` is unavailable, the program reads native perpetuals.

### What happens if one request fails?

The snapshot keeps the data that was returned and lists the failed request in `errors`. The command also prints the error and exits with status 1.

## Complete Hyperliquid wallet API program {#complete-program}

<<< @/../examples/hyperliquid-wallet-api.ts

## Related Hyperliquid wallet guides {#next-steps}

- [Read Hyperliquid positions](/guides/hyperliquid-positions-api)
- [Read Hyperliquid transfers](/guides/hyperliquid-transfers-api)
- [Read Hyperliquid subaccounts](/guides/hyperliquid-subaccounts-api)
- [Hyperliquid SDK overview](https://siebly.com/sdk/hyperliquid/)
- [Hyperliquid documentation home](https://docs.siebly.com/hyperliquid/)
- [Siebly SDKs](https://siebly.io/)

## More Hyperliquid wallet guides {#hyperliquid-portfolio-api}

See the [Hyperliquid Portfolio API guide](/guides/hyperliquid-portfolio-api).

## Hyperliquid Multisig API guide {#hyperliquid-multisig-api}

To read multisig signers and thresholds and monitor changes to account permissions, see the [Hyperliquid Multisig API guide](/guides/hyperliquid-multisig-api).
