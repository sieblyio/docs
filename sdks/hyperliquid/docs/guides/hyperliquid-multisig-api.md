---
title: "Hyperliquid Multisig API: Get Signers and Thresholds in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Read Hyperliquid multisig accounts in TypeScript. Get authorised signers and approval thresholds, audit API wallets, check balances and monitor signer changes."
faq:
  - q: "How do I get the signers of a Hyperliquid multisig account?"
    a: "Call getMultiSigSigners() with the account public address. The response contains authorizedUsers and threshold, or null if the account has no multisig configuration."
  - q: "Can I read a Hyperliquid multisig account without a private key?"
    a: "Yes. This program only reads public information using the account address. It never signs or submits an action."
  - q: "Are Hyperliquid API wallets the same as multisig signers?"
    a: "No. The program reads multisig signers with getMultiSigSigners() and API wallets with getExtraAgents(), and returns them in separate lists."
  - q: "How do I find which multisig accounts a wallet can sign for?"
    a: "Run find with the signer address and up to 10 account addresses. The program checks that signer against each account you provide; it does not search the entire exchange."
---

# Hyperliquid Multisig API: Get Signers and Thresholds in TypeScript

Read the signers and approval threshold of a Hyperliquid multisig account from its public address. This program uses [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) from [Siebly](https://siebly.com/). It is read-only and does not need a private key.

## Install and inspect a Hyperliquid multisig account {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/hyperliquid-api
```

Save the [complete program](#complete-program) as `hyperliquid-multisig-api.mts`. Replace the example addresses below with the public addresses you want to inspect.

```sh
node hyperliquid-multisig-api.mts inspect --user 0x1111111111111111111111111111111111111111 --out multisig-before.json
```

| Field | Meaning |
| --- | --- |
| `role` | Address type returned by `getUserRole()`: user, agent, subAccount, vault or missing |
| `owner` | Main account for an API wallet, or master account for a subaccount |
| `enabled` | Whether `getMultiSigSigners()` returned a multisig configuration |
| `threshold` | Number of authorised signers required for multisig approval |
| `signers` | Authorised multisig signer addresses |
| `agents` | API wallets returned by `getExtraAgents()`, with expiry information |

Add `--testnet` to read Hyperliquid Testnet. `--out <file>` saves the result without overwriting an existing file.

## Check expected Hyperliquid multisig signers {#check}

```sh
node hyperliquid-multisig-api.mts check --user 0x1111111111111111111111111111111111111111 --signers 0x2222222222222222222222222222222222222222,0x3333333333333333333333333333333333333333 --threshold 2
node hyperliquid-multisig-api.mts check --user 0x1111111111111111111111111111111111111111 --users 0x2222222222222222222222222222222222222222
```

`check` reads the role of each signer and warns about configurations that need only one signer or require every signer. Use `--signers` and `--threshold` to compare the account with the configuration you expect. Use `--signer` to check one address. `--users` accepts the distinct addresses you plan to ask for approval, and reports whether that set meets the threshold. This is a count of proposed approvers, not a verification of signatures.

`check` exits with code 2 if the account is not multisig or a requested check fails.

## Find accounts associated with a signer {#find}

```sh
node hyperliquid-multisig-api.mts find --signer 0x2222222222222222222222222222222222222222 --users 0x1111111111111111111111111111111111111111,0x3333333333333333333333333333333333333333
```

The result shows whether the address is a multisig signer, an unexpired API wallet or the account itself for each supplied account.

## Read Hyperliquid multisig account balances {#balances}

```sh
node hyperliquid-multisig-api.mts balances --user 0x1111111111111111111111111111111111111111
node hyperliquid-multisig-api.mts balances --user 0x1111111111111111111111111111111111111111 --dex xyz
```

The program returns the perpetual account summary, Spot balances and subaccounts alongside the multisig threshold. Pass `--dex` to read perpetual balances on a HIP-3 exchange. Perpetual and Spot balances remain separate because unified and portfolio margin accounts can share collateral.

## Monitor Hyperliquid multisig changes {#monitor}

```sh
node hyperliquid-multisig-api.mts diff --user 0x1111111111111111111111111111111111111111 --from multisig-before.json
node hyperliquid-multisig-api.mts watch --user 0x1111111111111111111111111111111111111111 --every 60 --count 10
```

`diff` compares a saved `inspect` result with the current account and exits with code 2 if the configuration, signers or API wallets changed. `watch` writes JSON lines every 60 seconds by default.

If you later create an API wallet for this account, use a wallet with the minimum permissions required. Use strict IP whitelists on API keys wherever the service supports them, and never pass a private key to this read-only program.

## Hyperliquid Multisig API questions {#faq}

### How do I get the signers of a Hyperliquid multisig account?

Call getMultiSigSigners() with the account public address. The response contains authorizedUsers and threshold, or null if the account has no multisig configuration.

### Can I read a Hyperliquid multisig account without a private key?

Yes. This program only reads public information using the account address. It never signs or submits an action.

### Are Hyperliquid API wallets the same as multisig signers?

No. The program reads multisig signers with getMultiSigSigners() and API wallets with getExtraAgents(), and returns them in separate lists.

### How do I find which multisig accounts a wallet can sign for?

Run find with the signer address and up to 10 account addresses. The program checks that signer against each account you provide; it does not search the entire exchange.

## Hyperliquid Multisig API program {#complete-program}

<<< @/../examples/hyperliquid-multisig-api.ts

## Related guides {#related}

- [Hyperliquid Wallet API](/guides/hyperliquid-wallet-api)
- [Hyperliquid Subaccounts API](/guides/hyperliquid-subaccounts-api)
- [Hyperliquid API key](/guides/api-key)
- [Hyperliquid authentication](/guides/authentication)
- [Siebly crypto exchange SDKs](https://siebly.io/)
