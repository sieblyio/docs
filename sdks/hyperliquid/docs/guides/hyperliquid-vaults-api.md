---
title: "Hyperliquid Vaults API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Use the Hyperliquid API in TypeScript to read HLP and user vaults, compare vault performance, track deposits, withdrawals and lockups, and combine positions across child vaults."
---

# Hyperliquid Vaults API in TypeScript and Node.js {#hyperliquid-vaults-api}

Build a Node.js application for Hyperliquid vaults with the [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) Hyperliquid TypeScript SDK. The complete program compares vaults, reads depositors and withdrawal lockups, exports capital flows, combines positions across parent and child vaults and previews deposits and withdrawals.

Hyperliquid vaults pool USDC under a vault manager. Depositors can inspect the Hyperliquidity Provider (HLP), the protocol vault, and vaults managed by other users. HLP distributes its activity across several child vaults. Every read in this guide uses public addresses and needs no API key.

## Install and read a Hyperliquid vault {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/hyperliquid-api
```

Save the [complete program](#complete-vaults-program) as `hyperliquid-vaults-api.mts`, then run:

```sh
node hyperliquid-vaults-api.mts details
node hyperliquid-vaults-api.mts details --vault 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 --children --format table
```

If you omit `--vault` on mainnet, the program reads HLP at `0xdfc24b077bc1425ad1dea75bcb6f8158e10df303`. Pass another vault address to read a different vault. Add `--testnet` and a Testnet vault address to use Hyperliquid Testnet.

`getVaultDetails()` returns `null` when the address is not a vault. Its `relationship.type` is `normal`, `parent` or `child`; a parent includes the addresses of its child vaults. To see one depositor's state even when that depositor is not among the followers returned by default, pass the depositor's public address with `--user`. The SDK sends it as `user`, and the response includes `followerState`.

## Find and compare Hyperliquid vaults {#compare}

```sh
node hyperliquid-vaults-api.mts compare --vault 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303,0x010461c14e146ac35fe42271bdc1134ee31c703a --period month --sort pnl --format csv --out exports/compare.csv
node hyperliquid-vaults-api.mts compare --vault 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 --period day --format table
node hyperliquid-vaults-api.mts list --search HLP --sort tvl --format table
```

The comparison reports the latest account value, profit and loss for the selected period, APR, leader commission, the leader's share and whether the vault accepts deposits. Choose `day`, `week`, `month` or `allTime` with `--period`. Prefix the period with `perp`, for example `perpMonth`, to read perpetual-only history. Sort by `value`, `pnl` or `apr`. Past performance does not predict future results.

`list` calls `getVaultSummaries()`. The public API can return an empty array for this request. In that case, use the `account` command to discover vaults associated with known wallets, or pass vault addresses directly.

## Read an account's vault deposits and lockups {#account}

```sh
export HYPERLIQUID_ACCOUNT_ADDRESS=0xYOUR_ACCOUNT_ADDRESS
node hyperliquid-vaults-api.mts account --subaccounts --format table
node hyperliquid-vaults-api.mts account --user 0xYOUR_ACCOUNT_ADDRESS,0xANOTHER_ACCOUNT_ADDRESS --type depositor --format csv --out exports/holdings.csv
node hyperliquid-vaults-api.mts followers --vault 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 --min 1000 --limit 20 --format table
```

`account` combines `getUserVaultDeposits()` and `getLeadingVaults()`. Deposit rows include equity, profit and loss and the withdrawal unlock time. Add `--subaccounts` to include the account's subaccounts.

The `followers` command sorts the followers returned by the API by equity. Hyperliquid may return only some of a vault's followers, so follower shares are calculated from the returned rows rather than from every depositor.

## Read parent and child vault positions {#positions}

```sh
node hyperliquid-vaults-api.mts positions --children --coin BTC,ETH --format csv --out exports/vault-positions.csv
node hyperliquid-vaults-api.mts exposure --dexes xyz --format table
```

The parent vault may hold no positions itself while its child vaults hold many. `exposure` reads the parent and every child and adds their long and short positions together for each market. It reports long value, short value, net value, gross value and unrealised profit and loss. The main perpetual DEX is always included; `--dexes xyz` also reads the named HIP-3 DEX. Use `positions --children` to see each account separately.

## Export Hyperliquid vault deposits and withdrawals {#history}

```sh
node hyperliquid-vaults-api.mts history --days 30 --out exports/vault-history.json
node hyperliquid-vaults-api.mts history --input exports/vault-history.json --type vaultWithdraw --min 100 --format csv --out exports/withdrawals.csv
node hyperliquid-vaults-api.mts flows --input exports/vault-history.json --group day --format table
node hyperliquid-vaults-api.mts history --user 0xYOUR_ACCOUNT_ADDRESS --subaccounts --since 2026-12-01 --out exports/account-vaults.json
```

Without `--user`, history reads the vault's own ledger. With `--user`, it reads the specified accounts instead. The program pages through `getUserNonFundingLedgerUpdates()` and keeps these entries:

| Type | Meaning |
| --- | --- |
| `vaultCreate` | A vault was created with an initial amount. |
| `vaultDeposit` | USDC was deposited into a vault. |
| `vaultWithdraw` | A withdrawal, recorded as the net amount withdrawn. |
| `vaultDistribution` | Funds were distributed from a vault. |
| `vaultLeaderCommission` | Commission recorded for a vault leader. |

Saved JSON records whether the history is complete. If the page limit is reached or a request fails, the program saves the collected entries and exits with an error. Narrow the date range or raise `--max-pages`.

`flows` groups entries by `type`, `vault`, `day` or `account` using exact decimal arithmetic. It reports commissions deducted from withdrawals separately from leader commission entries. Reading a vault and its depositors together can include both sides of the same movement, so group by `account` in that case.

## Export vault performance and monitor changes {#monitor}

```sh
node hyperliquid-vaults-api.mts performance --period week --format csv --out exports/performance.csv
node hyperliquid-vaults-api.mts watch --interval 30 --count 20 --threshold 1000 --out exports/vault-changes.jsonl
```

`performance` exports the account value and profit and loss time series as separate rows. Account value changes with both trading results and deposits or withdrawals.

`watch` prints the first snapshot and then writes JSON Lines whenever account value, follower equity, deposit availability, child vaults or combined positions change. `--threshold` sets the minimum change in USDC for account value and follower equity. If a poll fails, the program reports the error and tries again at the next interval.

## Run a local Hyperliquid vaults dashboard {#dashboard}

```sh
node hyperliquid-vaults-api.mts serve --port 3000
```

Open `http://127.0.0.1:3000` to filter vault details, account holdings, positions and daily capital flows, and to download CSV files. The read-only server listens only on localhost and provides `/api/vaults`, `/api/account`, `/api/positions`, `/api/exposure` and `/api/flows`. Add `?format=csv` to any of these paths for CSV. Responses are cached for 15 seconds.

## Deposit into or withdraw from a Hyperliquid vault {#transfer}

```sh
node hyperliquid-vaults-api.mts deposit --vault 0xYOUR_VAULT_ADDRESS --amount 10 --max-transfer 20
node hyperliquid-vaults-api.mts withdraw --vault 0xYOUR_VAULT_ADDRESS --amount 5
```

Both commands print a preview by default. Enter the amount in USDC. The program converts it to the integer micro-units expected by `transferVaultFunds()`: 10.25 USDC becomes `10250000`. Deposits are rejected in the preview if the vault is closed or does not accept deposits. Withdrawals are rejected if the depositor's lockup has not ended or the amount exceeds the withdrawable balance.

To submit a reviewed transfer on Testnet, add `--testnet` and `--send`, and set `HYPERLIQUID_OWNER_PRIVATE_KEY`. The program checks that the signing wallet owns the requested account. The default transfer limit is 1,000 USDC; change it with `--max-transfer`.

Use strict IP whitelists on servers that hold signing keys, and grant only the minimum permissions needed wherever access controls are available. Store owner keys in a secrets manager. Verify the vault address and network before submitting. If a submitted request fails without a clear result, check the vault history before retrying.

## Frequently asked questions {#faq}

### Does Hyperliquid have an API for vaults?

Yes. Read public vault information with `getVaultDetails()`, an account's deposits with `getUserVaultDeposits()` and the vaults an account leads with `getLeadingVaults()`. Use the vault address as `user` with other account methods to read its positions.

### How do I check when I can withdraw from a Hyperliquid vault?

Read `lockedUntilTimestamp` from `getUserVaultDeposits()`, or `followerState.lockupUntil` from `getVaultDetails()` with the depositor's address. Both are Unix timestamps in milliseconds.

### Why does the HLP parent vault show few or no positions?

HLP trades through child vaults. Read the addresses in `relationship.data.childAddresses`, as the `exposure` command does.

### Can I use the same SDK for vaults and other Hyperliquid data?

Yes. The same client supports [positions](/guides/hyperliquid-positions-api), [transfers](/guides/hyperliquid-transfers-api), [Spot markets](/guides/hyperliquid-spot-api) and [HYPE staking](/guides/hyperliquid-staking-api). See [Siebly](https://siebly.io/) and [siebly.com](https://siebly.com/) for SDKs covering other crypto exchanges.

## Complete vaults API program {#complete-vaults-program}

<<< @/../examples/hyperliquid-vaults-api.ts

## Where to go next {#next-steps}

- [Read Hyperliquid positions and account history](/guides/hyperliquid-positions-api)
- [Track Hyperliquid deposits, withdrawals and transfers](/guides/hyperliquid-transfers-api)
- [Compare crypto portfolios across 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-portfolio-api.html)
