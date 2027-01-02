---
title: "Hyperliquid Unified Account API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Read Hyperliquid unified account, portfolio margin and standard account balances with the @siebly/hyperliquid-api TypeScript SDK, record collateral across HIP-3 DEXs and change the account mode."
faq:
  - q: "What is a Hyperliquid unified account?"
    a: "A unified account uses the same collateral for Spot and perpetual trading. The SDK reports this mode as `unifiedAccount`."
  - q: "Where is the balance of a Hyperliquid unified account?"
    a: "Read Spot balances with `getSpotBalances()` or `getBalances()`. Under unified accounts and portfolio margin, Spot holds the trading balance shared by Spot and perpetual trading."
  - q: "Can an API wallet change the Hyperliquid account mode?"
    a: "`setUserAbstraction()` requires the account owner's signature. The API wallet has a separate method, `setApiWalletAbstraction()`."
  - q: "Why should I not add Hyperliquid Spot and perpetual balances together?"
    a: "The two responses describe different parts of the account. Their meaning depends on the account mode, and different tokens and HIP-3 DEXs can use different collateral."
---

# Hyperliquid Unified Account API in TypeScript and Node.js

Use the [@siebly/hyperliquid-api](https://www.npmjs.com/package/@siebly/hyperliquid-api) Hyperliquid TypeScript SDK from [Siebly](https://siebly.io/) to check whether an account is a standard account, a unified account or a portfolio margin account. The program reads collateral and positions across the main perpetual DEX and HIP-3 DEXs, records snapshots to CSV or JSON Lines, and can change the account mode after a preview.

## Install the Hyperliquid SDK and read the account mode {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/hyperliquid-api
```

Save the [complete program](#complete-program) as `hyperliquid-unified-account-api.mts`. Replace the example address with a public account address.

```sh
node hyperliquid-unified-account-api.mts show --user 0x1111111111111111111111111111111111111111
node hyperliquid-unified-account-api.mts show --user 0x1111111111111111111111111111111111111111 --coin ETH --all-dexes
```

Reading account data requires no private key. You can set `HYPERLIQUID_ACCOUNT_ADDRESS` instead of passing `--user`, and pass up to ten comma-separated addresses to read several accounts. Add `--testnet` for Testnet.

## Hyperliquid account modes {#modes}

`getUserAbstraction()` returns one of the following values.

| Value | Meaning |
| --- | --- |
| `unifiedAccount` | Spot and perpetual trading share collateral |
| `portfolioMargin` | Shared collateral under portfolio margin; Spot balances can be negative |
| `disabled` | Standard account with separate Spot and perpetual balances |
| `default` | The address has not explicitly selected a mode |
| `dexAbstraction` | Discontinued DEX abstraction mode |

The program reads both sides with `getBalances()`. For each Spot token, it reports the total amount, the amount on hold and, when Hyperliquid returns it, the amount available after maintenance requirements. These values are in units of each token.

Perpetual summaries remain separate for each DEX. `--all-dexes` calls `getPerpDexs()` and reads every HIP-3 DEX as well. The program does not add these summaries to Spot balances into a single total. Use the [Hyperliquid portfolio API](/guides/hyperliquid-portfolio-api) for account value history.

`--coin ETH` also calls `getActiveAssetData()`, which returns the market's leverage, mark price and the amounts available to the account for trading that market.

## Record Hyperliquid unified account balances {#record}

```sh
node hyperliquid-unified-account-api.mts record --user 0x1111111111111111111111111111111111111111 --samples 10 --interval 60 --out records/accounts.jsonl
node hyperliquid-unified-account-api.mts read --file records/accounts.jsonl
node hyperliquid-unified-account-api.mts show --user 0x1111111111111111111111111111111111111111 --out records/accounts.csv
```

The program appends to existing output files, which are readable only by their owner. The `read` command shows mode changes between saved reports for the same account and network. Each report consists of separate requests and is not an atomic snapshot.

## Change the Hyperliquid account mode {#switch}

Preview a change first:

```sh
node hyperliquid-unified-account-api.mts switch --user 0x1111111111111111111111111111111111111111 --mode unifiedAccount --testnet
```

The accepted values are `unifiedAccount`, `portfolioMargin` and `disabled`. Add `--execute` and set `HYPERLIQUID_OWNER_PRIVATE_KEY` to sign the request. `setUserAbstraction()` requires the account owner's signer and an explicit account address. If the address is an API wallet, the program stops and identifies the main account.

After the exchange accepts the change, the program reads the mode again to confirm it. Review your positions and balances before changing modes, because the change affects how collateral is used.

The account owner's key controls the whole account. Keep it offline when it is not needed, use API wallets with the minimum permissions required for routine trading, and restrict the signing server with strict IP whitelists.

## Frequently asked questions {#faq}

### What is a Hyperliquid unified account?

A unified account uses the same collateral for Spot and perpetual trading. The SDK reports this mode as `unifiedAccount`.

### Where is the balance of a Hyperliquid unified account?

Read Spot balances with `getSpotBalances()` or `getBalances()`. Under unified accounts and portfolio margin, Spot holds the trading balance shared by Spot and perpetual trading.

### Can an API wallet change the Hyperliquid account mode?

`setUserAbstraction()` requires the account owner's signature. The API wallet has a separate method, `setApiWalletAbstraction()`.

### Why should I not add Hyperliquid Spot and perpetual balances together?

The two responses describe different parts of the account. Their meaning depends on the account mode, and different tokens and HIP-3 DEXs can use different collateral.

## Complete Hyperliquid unified account API program {#complete-program}

<<< @/../examples/hyperliquid-unified-account-api.ts

## Related Hyperliquid account guides {#related}

- [Hyperliquid margin and leverage API](/guides/hyperliquid-margin-api)
- [Hyperliquid portfolio API](/guides/hyperliquid-portfolio-api)
- [Hyperliquid HIP-3 API](/guides/hyperliquid-hip3-api)
- [Hyperliquid SDK on Siebly.com](https://siebly.com/)
- [Hyperliquid transfers API](https://docs.siebly.com/hyperliquid/guides/hyperliquid-transfers-api.html)
