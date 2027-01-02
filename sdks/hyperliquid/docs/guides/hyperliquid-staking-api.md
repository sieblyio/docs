---
title: "Hyperliquid Staking API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Use the Hyperliquid staking API with the @siebly/hyperliquid-api TypeScript SDK. List validators, read HYPE delegations and rewards, export history and manage staking."
---

# Hyperliquid Staking API in TypeScript and Node.js {#hyperliquid-staking-api}

Hyperliquid staking lets you delegate HYPE to validators that secure HyperCore. This guide uses the [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) Hyperliquid TypeScript SDK to build a Node.js application that compares validators, reads staking balances for one or several accounts, exports rewards and monitors changes.

To stake HYPE, transfer it from your Spot account to your staking account, then delegate it to a validator. To recover the tokens, undelegate them and withdraw them from staking to Spot. Delegations lock for one day. Withdrawals to Spot take seven days, and each address can have up to five pending withdrawals.

## Install and list Hyperliquid validators {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/hyperliquid-api
```

Save the [complete program](#complete-staking-program) as `hyperliquid-staking-api.mts`, then run:

```sh
node hyperliquid-staking-api.mts validators --format table
node hyperliquid-staking-api.mts validators --sort apr --period week --max-commission 3 --min-uptime 99.9
node hyperliquid-staking-api.mts validators --all --format csv --out exports/validators.csv
node hyperliquid-staking-api.mts validator --validator ValiDAO
```

`getValidatorSummaries()` returns every validator with its stake, commission, status and statistics. The program shows active, non-jailed validators by default. Add `--all` to include the others. It converts validator stake from integer units (100,000,000 units per HYPE) into HYPE.

| Method | Data returned |
| --- | --- |
| `getValidatorSummaries()` | Validators, their signing addresses, stake, commission, uptime and predicted APR for daily, weekly and monthly periods. |
| `getStakingSummary()` | Delegated HYPE, undelegated HYPE and pending withdrawals for an account. |
| `getStakingDelegations()` | HYPE delegated by an account to each validator and the time each delegation unlocks. |
| `getStakingRewards()` | Reward payments, with their source, such as delegation or validator commission. |
| `getStakingHistory()` | Deposits into staking, delegations, undelegations and withdrawals. |

These reads need only a public account address, and the validator list needs no address at all. Add `--testnet` to any command to use Hyperliquid Testnet.

## Read HYPE staking balances and delegations {#account}

Replace the example address with the main account address you want to inspect:

```sh
export HYPERLIQUID_ACCOUNT_ADDRESS=0x000000000056f99d36b6f2e0c51fd41496bbacb8
node hyperliquid-staking-api.mts account
```

The program combines the staking summary and delegations with `getSpotBalances()`. It values HYPE using the HYPE perpetual mid price from `getAllMids()`, so the value is an estimate. For each delegation it shows the validator name, allocation, lock status and predicted APR. It also warns when a delegation belongs to an inactive or jailed validator.

Pass several comma-separated addresses with `--user 0xADDRESS1,0xADDRESS2` to report on multiple accounts. CSV output includes nested delegations as JSON within a column; use JSON when you need to process those details in another program.

## Export Hyperliquid staking rewards and history {#rewards}

```sh
node hyperliquid-staking-api.mts rewards --days 30 --group day --format csv --out exports/rewards-daily.csv
node hyperliquid-staking-api.mts rewards --group month --source delegation
node hyperliquid-staking-api.mts history --validator ValiDAO --limit 20
node hyperliquid-staking-api.mts history --days 90 --format csv --out exports/staking-history.csv
```

Rewards accrue every minute and are distributed daily. Hyperliquid automatically redelegates them to the same validator. The `rewards` command keeps delegation rewards separate from commission earned by validators when grouping by UTC day or month. Add `--source delegation` or `--source commission` to select one source.

The `history` command flattens deposits, delegations, undelegations and withdrawals into consistent rows. A withdrawal can appear more than once because initiating a withdrawal and finalising it are separate events; check its `phase` before summing amounts.

## Estimate future staking rewards {#estimate}

```sh
node hyperliquid-staking-api.mts estimate --validator ValiDAO --amount 1000 --days 365 --compound
```

The estimate applies the validator's current predicted APR directly, with no additional commission adjustment. Use `--compound` to model daily compounding. Validators that are inactive or jailed return no estimate. Actual rewards change with the total amount of HYPE staked and with validator availability.

## Save snapshots and monitor staking changes {#monitor}

```sh
node hyperliquid-staking-api.mts snapshot --out exports/staking-before.json
node hyperliquid-staking-api.mts diff --before exports/staking-before.json --format table
node hyperliquid-staking-api.mts watch --interval 60 --count 5 --out exports/staking-changes.jsonl
```

A snapshot stores validators and the accounts included in the run. Without `--after`, `diff` compares the saved snapshot with current data and checks the same accounts again. To compare two saved files offline, add `--after exports/staking-after.json`.

`watch` polls at a fixed interval and writes one JSON line per poll. The first line contains the initial snapshot, and later lines contain changes in validators and accounts, including delegations that have unlocked. Omit `--count` to continue until you press Ctrl+C.

## Run a local Hyperliquid staking dashboard {#dashboard}

```sh
node hyperliquid-staking-api.mts serve --port 3000
```

Open `http://127.0.0.1:3000` to search validators and view the configured accounts. The same server provides `/api/validators` (with an optional `q` search parameter), `/api/accounts` and `/api/snapshot`. It listens only on localhost and caches data for 15 seconds.

## Stake, delegate and unstake HYPE {#manage}

```sh
node hyperliquid-staking-api.mts deposit --amount 10
node hyperliquid-staking-api.mts delegate --validator ValiDAO --amount 10
node hyperliquid-staking-api.mts undelegate --validator ValiDAO --amount 5
node hyperliquid-staking-api.mts withdraw --amount 5
```

Each command previews the action by default and checks the available balance. The SDK sends staking amounts in integer units, so the program converts a HYPE amount such as `10.5` into `1050000000` using exact decimal arithmetic.

These four actions require the account owner's signer; an API wallet cannot perform them. Use strict IP whitelists on servers that hold signing keys, and grant the minimum permissions needed wherever access controls are available. Keep the key in a secrets manager and restrict access to the process that uses it. To submit a reviewed action, provide the owner's key through `HYPERLIQUID_OWNER_PRIVATE_KEY` and add `--send`. The program verifies that the signer matches the requested account before sending.

Wait for a deposit to complete before delegating. Undelegation fails while the delegation is locked. After undelegating, run `withdraw` to start the seven-day withdrawal period. If a submitted request fails without a clear result, check the account and staking history before retrying.

## Export options {#exports}

Most read commands accept `--format json`, `--format csv` or `--format table`. Add `--out FILE` to save the result. With table output and `--out`, the file contains JSON. Use `--help` to see every command and option.

## Frequently asked questions {#faq}

### Does the Hyperliquid staking API need an API key?

No. You can read validators, staking balances, delegations, rewards and history without signing a request. Only changing a staking balance requires the account owner's signature.

### How long does it take to unstake HYPE on Hyperliquid?

A delegation is locked for one day. After undelegating, the HYPE remains in the staking account until you withdraw it to Spot, which takes another seven days.

### Can an API wallet stake HYPE?

No. The account owner must sign deposits, delegations, undelegations and withdrawals. API wallets are intended for [trading and other delegated actions](/guides/authentication).

### Can I use the same SDK for Hyperliquid staking and trading?

Yes. `@siebly/hyperliquid-api` covers staking, Spot, perpetual and [HIP-3](/guides/hyperliquid-hip3-api) markets in JavaScript and TypeScript. Learn more about the SDKs at [Siebly](https://siebly.io/) and [siebly.com](https://siebly.com/).

## Complete staking API program {#complete-staking-program}

<<< @/../examples/hyperliquid-staking-api.ts

## Where to go next {#next-steps}

- [Read Hyperliquid Spot markets and balances](/guides/hyperliquid-spot-api)
- [Read Hyperliquid positions and account history](/guides/hyperliquid-positions-api)
- [Compare crypto portfolios across 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-portfolio-api.html)
