---
title: "Kraken Staking API in TypeScript: Earn, allocations and rewards"
titleTemplate: ":title | Siebly Docs"
description: "Use the Kraken staking and Earn API in TypeScript and Node.js with @siebly/kraken-api. List staking strategies, read allocations, export rewards, and preview staking and unstaking."
---

# Kraken Staking API in TypeScript and Node.js {#kraken-staking-api}

Use the Kraken Earn API to read staking strategies and allocations, export reward history, and stake or unstake crypto with [@siebly/kraken-api](https://www.npmjs.com/package/@siebly/kraken-api), the Kraken TypeScript SDK from [Siebly](https://siebly.io/). Kraken's Earn endpoints replace its older staking API: staking is an allocation to an Earn strategy, and unstaking is a deallocation.

## Install and connect to Kraken {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/kraken-api
```

Set `KRAKEN_API_KEY` and `KRAKEN_API_SECRET` to your Kraken Spot API credentials. Kraken Futures keys do not work with these endpoints.

Every request to the Earn API is authenticated with your key. Use a strict IP whitelist and the minimum permissions needed:

| Task | Permissions |
| --- | --- |
| List strategies | Any valid Kraken Spot API key |
| Read allocations and allocation status | Query Funds (`query-funds`) |
| Read staking and reward ledger entries | Query Funds and Query Ledger (`query-funds`, `query-ledger`) |
| Stake and unstake | A separate key with Query Funds and Earn Funds (`query-funds`, `earn-funds`) |

Keep withdrawals and trading disabled. See the [Kraken API key guide](/guides/api-key) and [Kraken authentication](/guides/authentication).

Save the [complete program](#complete-program) as `kraken-staking-api.mts` to run the commands below.

## Quick start: list Kraken staking strategies {#quick-start}

```ts
import { SpotClient } from '@siebly/kraken-api';

const client = new SpotClient({
  apiKey: process.env.KRAKEN_API_KEY,
  apiSecret: process.env.KRAKEN_API_SECRET,
});

const response = await client.getEarnStrategies({ asset: 'DOT' });
if (response.error.length) throw new Error(response.error.join(', '));

for (const strategy of response.result.items) {
  console.log({
    id: strategy.id,
    asset: strategy.asset,
    lockType: strategy.lock_type.type,
    unbondingSeconds: strategy.lock_type.unbonding_period,
    estimatedApr: strategy.apr_estimate,
    canStake: strategy.can_allocate,
  });
}
```

## Kraken Earn API endpoints {#endpoints}

| Task | Kraken endpoint | `@siebly/kraken-api` method |
| --- | --- | --- |
| List available Earn strategies | `POST /0/private/Earn/Strategies` | `SpotClient.getEarnStrategies()` |
| Read your allocations and rewards | `POST /0/private/Earn/Allocations` | `SpotClient.getEarnAllocations()` |
| Allocate funds to a strategy | `POST /0/private/Earn/Allocate` | `SpotClient.allocateEarnFunds()` |
| Deallocate funds from a strategy | `POST /0/private/Earn/Deallocate` | `SpotClient.deallocateEarnFunds()` |
| Check the last allocation request | `POST /0/private/Earn/AllocateStatus` | `SpotClient.getEarnAllocationStatus()` |
| Check the last deallocation request | `POST /0/private/Earn/DeallocateStatus` | `SpotClient.getEarnDeallocationStatus()` |
| Read ledger entries | `POST /0/private/Ledgers` | `SpotClient.getLedgersInfo()` |

## List and export staking strategies {#strategies}

```sh
node kraken-staking-api.mts strategies --available
node kraken-staking-api.mts strategies --asset DOT --lock instant,bonded
node kraken-staking-api.mts strategies --out exports/kraken-strategies.csv
```

Kraken returns only the strategies available to your account. `--available` keeps those with `can_allocate` set to true. If your account cannot allocate to a strategy, `restrictions` contains the reasons reported by Kraken, such as an account verification requirement.

| Lock type | Meaning |
| --- | --- |
| `instant` | Flexible staking with no bonding or unbonding period |
| `bonded` | Staking with bonding and unbonding periods |
| `timed` | A time-limited Earn strategy |
| `flex` | Automatic Kraken rewards on eligible Spot balances, enabled for the whole account in the Kraken interface |

The program converts bonding, exit queue, unbonding and payout periods from seconds to days. APR estimates are annual percentages based on previous results and are not always present. They can change. The minimum allocation, `minimumUsd`, is expressed in US dollars.

## Get staked balances and pending unstaking {#allocations}

```sh
node kraken-staking-api.mts allocations --convert USD
node kraken-staking-api.mts allocations --asset DOT --format json
node kraken-staking-api.mts allocations --out exports/kraken-allocations.csv
node kraken-staking-api.mts allocations --all --out exports/kraken-all-allocations.jsonl
```

By default, the program hides strategies whose allocations are now zero; `--all` includes them. Each row separates funds into bonding, exit queue, unbonding and pending amounts. `totalRewarded` is the total reported by Kraken, and `currentPayout` and `estimatedPayout` describe the current payout period.

`estimatedEarning` starts with the total allocation and subtracts bonding and unbonding amounts when the strategy does not pay rewards during those periods. It also subtracts any pending amount and never returns less than zero. Treat this as an estimate.

## Compare staking snapshots {#snapshots}

```sh
node kraken-staking-api.mts allocations --snapshot exports/kraken-before.json
node kraken-staking-api.mts allocations --snapshot exports/kraken-after.json
node kraken-staking-api.mts compare --before exports/kraken-before.json --after exports/kraken-after.json
```

The comparison works offline and reports changes in allocated amounts and total rewards, in each original asset. Use the same asset filter and conversion currency for both snapshots.

## Export Kraken staking rewards history {#rewards}

```sh
node kraken-staking-api.mts ledger --days 30 --out exports/kraken-staking-ledger.csv
node kraken-staking-api.mts ledger --days 90 --asset DOT --summary
node kraken-staking-api.mts ledger --days 30 --type all --summary
```

The program downloads ledger entries with cursor pagination and removes duplicate ledger IDs. It requests entries of type `staking` by default. With `--type all`, it scans the whole ledger and keeps entries of type `staking` or `reward`, which can include rewards from other Kraken products.

Staking ledger entries include movements into and out of staking as well as rewards. The summary therefore groups entries by UTC day, asset, type and subtype instead of adding them all into one reward total. Amounts use exact decimal arithmetic.

Each ledger page contains up to 50 entries. The program stops after 20 pages by default and exits with code 2 if more pages remain. Increase `--max-pages` or shorten `--days` to get a complete result. For account-wide trade history, see the [Kraken Trade History API](/guides/kraken-trade-history-api).

## Stake and unstake crypto with the Kraken API {#stake}

Use a strategy ID from the strategies list. The amount is in the strategy's asset.

```sh
# Preview only
node kraken-staking-api.mts stake --strategy STRATEGY_ID --amount 5
node kraken-staking-api.mts unstake --strategy STRATEGY_ID --amount 5

# Send the request
node kraken-staking-api.mts stake --strategy STRATEGY_ID --amount 5 --execute
node kraken-staking-api.mts unstake --strategy STRATEGY_ID --amount 5 --execute
```

Without `--execute`, both commands are dry runs. Before staking, the program checks that the strategy accepts allocations and that your Spot balance covers the amount after subtracting funds held for open orders. Before unstaking, it checks the allocated amount that is not already bonding, pending or exiting. It also stops if a previous request of the same kind is pending.

Allocation and deallocation are asynchronous. With `--execute`, the program sends the request and polls the corresponding status for up to 20 seconds. If a request times out, check the status and your allocations before trying again.

```sh
node kraken-staking-api.mts status --strategy STRATEGY_ID
node kraken-staking-api.mts allocations
```

The status describes the last request for that strategy. A status that is no longer pending does not mean bonded funds have finished unbonding. Check `exitQueue`, `unbonding` and `nextExitExpiry` in the allocations output to see when those funds become available.

## Frequently asked questions {#faq}

### Is the Kraken staking API different from the Kraken Earn API?

No. The current Kraken Earn API replaces the previous staking endpoints. Use the `SpotClient` methods whose names contain `Earn`.

### Can I list Kraken Earn strategies without an API key?

No. Listing strategies requires a valid Kraken Spot API key, because the available strategies depend on the account.

### Can I test Kraken staking on a testnet?

Kraken Spot has no testnet. Use the default dry run of `stake` and `unstake` to check a request against your account without moving funds.

## Complete Kraken staking API program {#complete-program}

<<< @/../examples/kraken-staking-api.ts

## Related guides {#related}

- [Kraken Account Balance API](/guides/kraken-account-balance-api)
- [Kraken Spot API](/guides/kraken-spot-api)
- [Hyperliquid Staking API](https://docs.siebly.com/hyperliquid/guides/hyperliquid-staking-api.html)
- [Binance Earn API](https://docs.siebly.com/binance/guides/binance-earn-api.html)
- [Kraken API overview from Siebly](https://siebly.io/sdk/kraken/javascript)
- [Explore Siebly SDKs for other exchanges](https://siebly.com/)
