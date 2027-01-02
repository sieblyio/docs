---
title: "Hyperliquid Account Permissions API: Audit API Wallets and Signers in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Audit Hyperliquid account permissions with the TypeScript SDK. List API wallets, expiry dates, multisig signers, approved builders and subaccounts, flag unrecognised addresses and compare saved security reports."
faq:
  - q: "Can I check Hyperliquid account permissions without a private key?"
    a: "Yes. The account role, API wallets, multisig configuration and approved builders are public account data. Pass the public account address to the SDK."
  - q: "What happens if I audit a Hyperliquid API wallet address?"
    a: "The program resolves an active API wallet to its owner account with getUserRole and audits that account."
  - q: "Does this audit revoke Hyperliquid API wallets?"
    a: "No. It only reads and reports account data. Rotate or revoke an API wallet separately with the account owner's signer."
---

# Hyperliquid Account Permissions API in TypeScript

This guide builds a read-only security audit for Hyperliquid accounts with [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) from [Siebly](https://siebly.io/). The [complete program](#complete-program) lists every API wallet and its expiry date, multisig signers, approved builders and subaccounts. It compares those addresses with a list you trust and reports differences between saved audits.

## Install the Hyperliquid SDK and read account permissions {#install}

Use Node.js 22.18 or later, which runs TypeScript files directly.

```sh
mkdir hyperliquid-permissions
cd hyperliquid-permissions
npm init -y
npm pkg set type=module
npm install @siebly/hyperliquid-api
```

Save the following as `permissions.ts`. Use the public address of the trading account:

```typescript
import { RestClient } from '@siebly/hyperliquid-api';

const user = process.env.HYPERLIQUID_ACCOUNT;
if (!user) throw new Error('Set HYPERLIQUID_ACCOUNT to a public account address.');

const client = new RestClient();
const [role, agents, multisig, builders] = await Promise.all([
  client.getUserRole({ user }),
  client.getExtraAgents({ user }),
  client.getMultiSigSigners({ user }),
  client.getApprovedBuilders({ user }),
]);

console.log('Account role:', role.role);
for (const agent of agents) {
  console.log(
    agent.name,
    agent.address,
    agent.validUntil === null ? 'no expiry returned' : new Date(agent.validUntil).toISOString(),
  );
}
console.log('Multisig:', multisig);
console.log('Approved builders:', builders);
```

```sh
export HYPERLIQUID_ACCOUNT=0x0000000000000000000000000000000000000001
node permissions.ts
```

Replace the example address with the account you want to inspect.

## What the Hyperliquid permissions audit reads {#permissions}

| Data | SDK method | What the audit checks |
| --- | --- | --- |
| Account role | `getUserRole()` | Identifies users, API wallets, vaults and subaccounts. An API wallet is resolved to its owner. |
| API wallets | `getExtraAgents()` | Marks each wallet active, expiring, expired or without a returned expiry. |
| Multisig | `getMultiSigSigners()` | Lists authorised signers and checks the signature threshold. |
| Approved builders | `getApprovedBuilders()` | Lists applications approved as builders for the account. |
| Subaccounts | `getSubAccounts()` | Records the names and addresses of subaccounts. |
| Additional authentication | `getUserAuthState()` | Reports whether an additional authentication key is configured, without exporting that key. |
| Account mode | `getUserAbstraction()` | Records the account mode so that a later audit can detect a change. |
| Request allowance | `getUserRateLimit()` | Warns when the account has used its request allowance. |

The audit reads these sections one after another. If a request fails or takes longer than 15 seconds, the program marks that section as failed and continues with the others. An incomplete audit exits with status 2.

## Audit one or more Hyperliquid accounts {#audit}

Save the [complete program](#complete-program) as `hyperliquid-account-permissions-api.ts`.

```sh
node hyperliquid-account-permissions-api.ts "$HYPERLIQUID_ACCOUNT"
node hyperliquid-account-permissions-api.ts "$HYPERLIQUID_ACCOUNT,0x0000000000000000000000000000000000000002" --format json --out audit-all.json
```

Separate multiple addresses with commas. One run accepts up to 20 accounts. API wallets are flagged when they expire within seven days. Change that period with `--warning-days 14`.

For Hyperliquid Testnet, add `--testnet`. Each saved report records its network.

## Find unrecognised API wallets and signers {#trusted}

Create `trusted.json` containing the public addresses you recognise:

```json
[
  "0x0000000000000000000000000000000000000002",
  "0x0000000000000000000000000000000000000003"
]
```

```sh
node hyperliquid-account-permissions-api.ts "$HYPERLIQUID_ACCOUNT" --trusted trusted.json --format json --out audit-2027-01-01.json --fail-on-warning
```

The program warns about active API wallets, multisig signers and approved builders that are missing from this list. Subaccounts are included in the report but are not checked against the trusted list. An empty array means that every such permission is unexpected; omitting `--trusted` disables this check.

Use `--fail-on-warning` in a scheduled job to exit with status 1 when the audit finds a warning. Without that option, a complete audit exits with status 0 and still prints its warnings.

Keep private keys out of the trusted list and saved reports. When approving an API wallet for an application, use a separate wallet for each application, grant only the permissions it needs and set an expiry. For services or exchange accounts that use API keys, apply strict IP whitelists and minimum permissions.

## Compare Hyperliquid permission reports {#compare}

```sh
node hyperliquid-account-permissions-api.ts "$HYPERLIQUID_ACCOUNT" --previous audit-2027-01-01.json --format json --out audit-2027-01-02.json --fail-on-warning
```

The comparison reports added, removed and changed permissions. Both reports must describe the same account and network. If either report failed to read a section, the comparison skips that section and lists it in `skippedSections`, so a failed request does not appear as a removed permission. Pass a single account to `--previous`, and pass `--trusted` again if you also want to repeat the trusted address check.

## Export Hyperliquid account permissions to CSV {#export}

```sh
node hyperliquid-account-permissions-api.ts "$HYPERLIQUID_ACCOUNT" --format csv --out permissions.csv
```

The CSV contains one row per API wallet, multisig signer, builder and subaccount, with expiry times in UTC. The exporter quotes every cell and prefixes spreadsheet formula characters to prevent account names from being interpreted as formulas. Files written with `--out` are created with owner-only permissions and are never overwritten.

## Hyperliquid account permissions questions {#faq}

### Can I check Hyperliquid account permissions without a private key?

Yes. The account role, API wallets, multisig configuration and approved builders are public account data. Pass the public account address to the SDK.

### What happens if I audit a Hyperliquid API wallet address?

The program resolves an active API wallet to its owner account with `getUserRole` and audits that account.

### Does this audit revoke Hyperliquid API wallets?

No. It only reads and reports account data. Rotate or revoke an API wallet separately with the account owner's signer.

## Complete Hyperliquid account permissions program {#complete-program}

<<< @/../examples/hyperliquid-account-permissions-api.ts

## Related Hyperliquid security guides {#related}

- [Hyperliquid API key](/guides/api-key): approve, rotate and revoke API wallets.
- [Hyperliquid Multisig API](/guides/hyperliquid-multisig-api): manage accounts controlled by several signers.
- [Hyperliquid Subaccounts API](/guides/hyperliquid-subaccounts-api): read and manage subaccounts.
- [Hyperliquid Wallet API](/guides/hyperliquid-wallet-api): read balances and positions for a wallet.
- [Siebly exchange SDKs](https://siebly.com/): use TypeScript SDKs for ten crypto exchanges.
