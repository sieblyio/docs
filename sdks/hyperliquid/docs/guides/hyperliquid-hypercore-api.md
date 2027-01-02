---
title: "Hyperliquid HyperCore API in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Read Hyperliquid HyperCore data in TypeScript: perpetual, HIP-3 and Spot markets, order books, account state, transaction hashes, validators and live WebSocket updates."
faq:
  - q: "What is HyperCore on Hyperliquid?"
    a: "HyperCore is the part of Hyperliquid's L1 that stores order books, matches trades and maintains margin and account state. HyperBFT validators order its transactions. HyperEVM, on the same network, runs Ethereum-compatible smart contracts."
  - q: "Is there a HyperCore API?"
    a: "Yes. Developers read HyperCore through Hyperliquid's info API and WebSocket subscriptions, and change its state with signed exchange actions. The Siebly Hyperliquid SDK wraps these interfaces in TypeScript clients."
  - q: "Do HyperCore API requests need a private key?"
    a: "No private key is needed to read markets, order books, validators or public account data. Placing or cancelling orders and transferring assets require a signature."
  - q: "Can the HyperCore API read HyperEVM balances?"
    a: "No. A wallet can use the same address on HyperCore and HyperEVM, but the balances are separate. Use HyperEVM JSON-RPC to read native HYPE and contract balances there."
  - q: "How do I connect to HyperCore on Testnet?"
    a: "Create RestClient and WebsocketClient with testnet: true, or add --testnet to the commands in this guide. The SDK selects the Testnet endpoints."
  - q: "Does this program download every HyperCore block?"
    a: "No. It reads current market and account state and builds an account timeline from fills, funding payments and ledger updates. Hyperliquid limits the number of records returned by each history request."
---

# Hyperliquid HyperCore API in TypeScript {#hyperliquid-hypercore-api}

HyperCore holds Hyperliquid's on-chain order books and the margin and account state used to settle trades. With [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api), the Hyperliquid TypeScript SDK from [Siebly](https://siebly.io/), you can read that state from Node.js without running a Hyperliquid node.

The [complete program](#complete-program) is a read-only HyperCore explorer. It lists the default perpetual markets, HIP-3 markets and Spot pairs together, reads accounts across those exchanges and combines each account's fills, funding and transfers into one timeline. It also streams live updates and serves the same data from a local web page and JSON API.

## HyperCore data and SDK methods {#methods}

Hyperliquid's state consists of HyperCore and HyperEVM, both secured by [HyperBFT consensus](https://hyperliquid.gitbook.io/hyperliquid-docs/hypercore/overview). Read HyperCore data through the info API. Signed actions, such as orders and transfers, go to the exchange API.

| HyperCore data | SDK method |
| --- | --- |
| Default perpetual DEX and HIP-3 DEXs | `getPerpDexs()` |
| Perpetual markets, collateral, mark and oracle prices | `getPerpAssetContexts()` |
| Spot tokens and trading pairs | `getSpotAssetContexts()` |
| Order book and recent trades | `getOrderBook()`, `getRecentTrades()` |
| Perpetual margin and positions | `getPerpAccountSummary()` |
| Spot balances and account mode | `getSpotBalances()`, `getUserAbstraction()` |
| Fills, funding and transfers | `getUserFillsByTime()`, `getUserFundingHistory()`, `getUserNonFundingLedgerUpdates()` |
| Validators and their stake | `getValidatorSummaries()` |
| Live market and account changes | `WebsocketClient.subscribe()` |

HyperEVM balances require separate JSON-RPC requests. See the [Hyperliquid HyperEVM API guide](/guides/hyperliquid-hyperevm-api) for reading those balances and moving tokens between the two environments.

## Install the Hyperliquid SDK {#install}

Use Node.js 24 or later:

```sh
mkdir hyperliquid-hypercore
cd hyperliquid-hypercore
npm init -y
npm install @siebly/hyperliquid-api
```

Save the [complete program](#complete-program) as `hyperliquid-hypercore-api.mts`.

## List HyperCore perpetual and Spot markets {#markets}

```sh
node hyperliquid-hypercore-api.mts overview
node hyperliquid-hypercore-api.mts markets --limit 20
node hyperliquid-hypercore-api.mts markets --dexes all --kind hip3 --limit 30
node hyperliquid-hypercore-api.mts markets --kind spot --search HYPE
node hyperliquid-hypercore-api.mts markets --dexes all --format csv --out hypercore-markets.csv
```

`overview` lists every perpetual DEX and counts Spot tokens and pairs. The market commands read the default perpetual DEX and all Spot pairs unless you pass `--dexes xyz`, a comma-separated list such as `--dexes default,xyz`, or `--dexes all`. Each additional DEX adds requests. Delisted perpetual markets are excluded from filtered console and CSV output unless you add `--include-delisted`.

Each row includes the market's `coin` identifier and its numeric `assetId`:

| Market type | Identifier example | Asset ID calculation |
| --- | --- | --- |
| Default perpetual | `BTC` | Index in the perpetual metadata |
| Spot | `@107` for HYPE/USDC | 10,000 + Spot pair index |
| HIP-3 perpetual | `xyz:XYZ100` | 100,000 + DEX index × 10,000 + market index |

Perpetual contexts match the metadata by array position. The Spot context list also contains entries for other markets, so the program matches each Spot pair to the context with the same `coin`. HIP-3 DEXs can use different collateral tokens; the `collateral` field names the Spot token recorded in that DEX's metadata.

## Read a HyperCore order book and recent trades {#market}

```sh
node hyperliquid-hypercore-api.mts market --market BTC --limit 10
node hyperliquid-hypercore-api.mts market --market "spot=HYPE/USDC"
node hyperliquid-hypercore-api.mts market --market xyz:XYZ100
```

The output contains the spread in price units and basis points, plus the size, notional value and number of orders across the requested book levels. Recent trades include the transaction `hash` and the buyer and seller addresses. Use either address to inspect that account.

Prefix a market with `spot=` or `perp=` when a name applies to more than one market type. An exact Spot identifier such as `PURR/USDC` is also accepted.

## Read HyperCore account state {#account}

Replace the example address with a public account address:

```sh
USER=0xYOUR_PUBLIC_ADDRESS
node hyperliquid-hypercore-api.mts account --user "$USER"
node hyperliquid-hypercore-api.mts account --user "$USER" --dexes all
```

The program first calls `getUserRole()`. An API wallet address resolves to the account that approved it. A subaccount is read as itself, with its master address included in the output.

The result keeps Spot balances, perpetual accounts, HYPE staking and vault deposits separate. Each Spot row calculates `totalMinusHold` as the difference between `total` and `hold`, using exact decimal arithmetic. Unified accounts expose `tokenToAvailableAfterMaintenance`, which accounts for maintenance margin.

In `unifiedAccount` and `portfolioMargin` modes, the Spot balance is shared by Spot and perpetual trading. The output reports the account `mode` and a note about this overlap. The account requests run separately, so the output also records when reading started and finished.

## Trace fills, funding and transfers by transaction hash {#activity}

```sh
node hyperliquid-hypercore-api.mts activity --user "$USER" --days 7 --limit 50
node hyperliquid-hypercore-api.mts activity --user "$USER" --days 1 --hash 0xYOUR_TRANSACTION_HASH
node hyperliquid-hypercore-api.mts activity --user "$USER" --days 7 --order 123456
```

`activity` merges fills, funding payments and ledger updates, newest first. Several fills can share one transaction hash. Funding payments and TWAP fills can have a hash consisting entirely of zeros; the timeline stores these as `null` and retains the original SDK record in `data`.

`--order` accepts a numeric order ID or a client order ID and also calls `getOrderStatus()`. The history lookup covers the period selected by `--days`.

Each endpoint is read once. Fills and ledger updates return at most 2,000 records per response, and Hyperliquid retains only the 10,000 most recent fills for these requests. If either response reaches 2,000 records, `warnings` tells you to repeat the query with a smaller `--days` value. For a downloadable archive with pagination, see the [Hyperliquid trade history API guide](/guides/hyperliquid-trade-history-api).

## Compare HyperCore market snapshots {#compare}

```sh
node hyperliquid-hypercore-api.mts markets --dexes all --out before.json
node hyperliquid-hypercore-api.mts markets --dexes all --out after.json
node hyperliquid-hypercore-api.mts compare --before before.json --after after.json
node hyperliquid-hypercore-api.mts compare --before before.json --dexes all
```

A `markets` JSON file contains the complete snapshot, including delisted markets. The comparison reports newly listed and removed markets, changes to delisting status, and changes in mark price, open interest and funding. Omit `--after` to compare against current data using the same `--dexes` setting. Both snapshots must use the same network and DEXs. Use a new filename for each `--out` file; the program refuses to overwrite an existing file.

## List HyperCore validators {#validators}

```sh
node hyperliquid-hypercore-api.mts validators --limit 30
```

Validators are sorted by stake. The output includes each validator's share of the total reported stake, whether it is active or jailed, its recent block count and its daily uptime.

## Stream HyperCore updates over WebSocket {#watch}

```sh
node hyperliquid-hypercore-api.mts watch --market BTC --seconds 20
node hyperliquid-hypercore-api.mts watch --market "spot=HYPE/USDC" --seconds 20 --user "$USER"
```

The program subscribes to `l2Book`, `activeAssetCtx` and `trades`. Spot context updates arrive on `activeSpotAssetCtx`. Adding `--user` also subscribes to perpetual state across all DEXs and to Spot balances. Updates are printed to standard error, and the final summary is printed to standard output. Press Ctrl+C to stop early.

## Run the HyperCore explorer locally {#serve}

```sh
node hyperliquid-hypercore-api.mts serve --port 8080 --dexes default,xyz
```

Open `http://127.0.0.1:8080` to search markets or enter a public address. The server listens only on `127.0.0.1` and accepts GET requests:

| Route | Result |
| --- | --- |
| `/api/markets?kind=spot&search=HYPE&limit=20` | Markets sorted by 24-hour volume, cached for 15 seconds |
| `/api/market?market=BTC` | Market details, order book and recent trades |
| `/api/account?user=0x...` | Account state |
| `/api/activity?user=0x...&days=7` | Account timeline |
| `/api/validators?limit=10` | Validators |

## Import HyperCore data into your application {#import}

```ts
import { RestClient } from '@siebly/hyperliquid-api';
import { readAccount, readCoreState } from './hyperliquid-hypercore-api.mts';

const client = new RestClient({ testnet: true });
const state = await readCoreState(client, true, 'all');

for (const market of state.markets) {
  if (market.kind === 'perpetual' && !market.delisted) {
    console.log(market.coin, market.markPrice, market.openInterest);
  }
}

const user = process.env.HYPERLIQUID_ACCOUNT_ADDRESS;
if (user) {
  const account = await readAccount(client, user, true);
  console.log(account.mode, account.spot);
}
```

From the command line, add `--testnet` to any command to use HyperCore Testnet. To place orders on HyperCore, follow the [Hyperliquid orders guide](/guides/orders).

## HyperCore API questions {#faq}

### What is HyperCore on Hyperliquid?

HyperCore is the part of Hyperliquid's L1 that stores order books, matches trades and maintains margin and account state. HyperBFT validators order its transactions. HyperEVM, on the same network, runs Ethereum-compatible smart contracts.

### Is there a HyperCore API?

Yes. Developers read HyperCore through Hyperliquid's info API and WebSocket subscriptions, and change its state with signed exchange actions. The Siebly Hyperliquid SDK wraps these interfaces in TypeScript clients.

### Do HyperCore API requests need a private key?

No private key is needed to read markets, order books, validators or public account data. Placing or cancelling orders and transferring assets require a signature.

### Can the HyperCore API read HyperEVM balances?

No. A wallet can use the same address on HyperCore and HyperEVM, but the balances are separate. Use HyperEVM JSON-RPC to read native HYPE and contract balances there.

### How do I connect to HyperCore on Testnet?

Create RestClient and WebsocketClient with testnet: true, or add --testnet to the commands in this guide. The SDK selects the Testnet endpoints.

### Does this program download every HyperCore block?

No. It reads current market and account state and builds an account timeline from fills, funding payments and ledger updates. Hyperliquid limits the number of records returned by each history request.

## Complete HyperCore API program {#complete-program}

<<< @/../examples/hyperliquid-hypercore-api.ts

## Related HyperCore guides {#related}

- [Hyperliquid API in TypeScript](/guides/hyperliquid-api-nodejs): market data, accounts and trading.
- [Hyperliquid HyperEVM API](/guides/hyperliquid-hyperevm-api): read HyperEVM contracts and move tokens between HyperCore and HyperEVM.
- [Hyperliquid HIP-3 API](/guides/hyperliquid-hip3-api): work with builder-deployed perpetual markets.
- [Hyperliquid TypeScript SDK on Siebly.com](https://siebly.com/sdk/hyperliquid/)
- [Hyperliquid JavaScript tutorial on Siebly.io](https://siebly.io/sdk/hyperliquid/javascript/tutorial)
