---
title: "Hyperliquid Deposits, Withdrawals and Transfers API in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Use the Hyperliquid API in TypeScript and Node.js to track deposits, withdrawals and transfers, export the ledger and move funds between Spot, perpetuals, HIP-3 DEXs and subaccounts."
---

# Hyperliquid Deposits, Withdrawals and Transfers API in TypeScript {#hyperliquid-transfers-api}

Build a Node.js application that tracks Hyperliquid deposits, withdrawals and transfers with the [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) Hyperliquid TypeScript SDK. The complete program exports and summarises the account ledger, reconciles expected transfers, streams new entries over WebSocket and previews transfers between balances, users, [HIP-3](/guides/hyperliquid-hip3-api) DEXs and subaccounts.

Hyperliquid separates Spot balances from perpetual balances. An account can also hold collateral on HIP-3 DEXs and divide funds between subaccounts. The non-funding ledger records movements between these accounts, together with deposits and withdrawals. Funding payments and individual trades have their own histories, covered in the [positions API guide](/guides/hyperliquid-positions-api).

## Install and read transferable balances {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/hyperliquid-api
```

Save the [complete program](#complete-transfers-program) as `hyperliquid-transfers-api.mts`. Set the public address of the main account you want to inspect:

```sh
export HYPERLIQUID_ACCOUNT_ADDRESS=0xYOUR_ACCOUNT_ADDRESS
node hyperliquid-transfers-api.mts balances --dexes xyz --format table
node hyperliquid-transfers-api.mts dexes --format table
node hyperliquid-transfers-api.mts subaccounts --format table
```

The Spot available balance is the total balance minus the amount on hold. For perpetual accounts, the program reports the account value and the withdrawable amount. Run `dexes` to find the collateral token of each DEX. Add `--testnet` to any command to use Hyperliquid Testnet.

## Get Hyperliquid deposit and withdrawal history {#history}

```sh
node hyperliquid-transfers-api.mts history --days 30 --out exports/transfers.json
node hyperliquid-transfers-api.mts history --since 2026-12-01 --until 2026-12-15 --type deposit,withdraw --format csv --out exports/deposits-withdrawals.csv
node hyperliquid-transfers-api.mts history --input exports/transfers.json --direction in --token USDC --min 100 --format table
node hyperliquid-transfers-api.mts history --subaccounts --days 7 --out exports/all-accounts.json
```

`getUserNonFundingLedgerUpdates()` returns ledger entries from oldest to newest when you provide `startTime`. The program always passes explicit timestamps and pages through the results, overlapping the last timestamp of each page and removing repeated entries. The saved JSON includes a `complete` field. If a request fails or the page limit is reached, the program saves the entries it has collected, marks the result as incomplete and exits with an error. Narrow the date range or increase `--max-pages`.

Each row has a direction relative to the account being read:

| Direction | Meaning |
| --- | --- |
| `in` | A deposit or an incoming transfer. |
| `out` | A withdrawal or an outgoing transfer. |
| `internal` | Movement between balances of the same account. |
| `other` | Another ledger event, such as a liquidation or a lending operation. |

Filter with `--type`, `--token`, `--direction`, `--counterparty` and `--min`. Pass several comma-separated public addresses to `--user` to read multiple accounts. When you include subaccounts, a transfer between a main account and its subaccount appears once for each account, with the corresponding direction.

Bridge deposits credit the Hyperliquid account after the bridge processes them. The ledger records withdrawals when they start, but a withdrawal entry does not include the destination address.

## Summarise transfers and reconcile expected payments {#summary}

```sh
node hyperliquid-transfers-api.mts summary --input exports/transfers.json --group day --format csv --out exports/daily.csv
node hyperliquid-transfers-api.mts summary --input exports/transfers.json --group month --format table
node hyperliquid-transfers-api.mts reconcile --input exports/transfers.json --expected exports/expected.json
```

Summaries keep each token separate and use exact decimal arithmetic. Internal movements are reported separately and are excluded from incoming and outgoing totals.

To reconcile transfers, save a JSON array as `exports/expected.json`:

```json
[
  {
    "reference": "invoice-1042",
    "direction": "in",
    "token": "USDC",
    "amount": "25",
    "counterparty": "0x0000000000000000000000000000000000000001",
    "from": "2026-12-01",
    "to": "2026-12-15"
  }
]
```

Only `reference`, `direction`, `token` and `amount` are required. Add `hash`, `counterparty`, `from` or `to` to narrow a match. Each ledger entry matches at most one expected transfer. The result lists matched, ambiguous and missing transfers, plus unmatched ledger entries, and the command exits with status 2 if any expected transfer needs attention.

## Stream Hyperliquid deposits and transfers {#watch}

```sh
node hyperliquid-transfers-api.mts watch --out exports/live-transfers.jsonl
node hyperliquid-transfers-api.mts watch --type deposit --direction in --interval 30 --count 10
```

`watch` subscribes to `userNonFundingLedgerUpdates` with the WebSocket client. It also polls REST at regular intervals and after reconnections to recover entries missed during a disconnect. The first run reports new entries only. Run the same command with the same `--out` file to resume: the program records its progress in an adjacent `.state.json` file and does not repeat entries already saved. Keep both files together.

## Run a local Hyperliquid transfers dashboard {#dashboard}

```sh
node hyperliquid-transfers-api.mts serve --port 3000 --days 30 --dexes xyz
```

Open `http://127.0.0.1:3000` to view balances, totals and ledger entries, filter the table and download CSV. The read-only server also provides `/api/balances`, `/api/history`, `/api/summary` and server-sent events at `/events`. It listens only on localhost. Add `?group=day` to `/api/summary` to change the grouping.

## Transfer USDC between Spot, perpetuals and HIP-3 {#move}

```sh
node hyperliquid-transfers-api.mts move --from-location spot --to-location main --amount 10
node hyperliquid-transfers-api.mts move --from-location main --to-location xyz --amount 5
node hyperliquid-transfers-api.mts move --from-location xyz --to-location spot --amount 5
```

Use `spot` for the Spot balance, `main` for the main perpetual DEX or a DEX name from the `dexes` command. The program selects that DEX's collateral token automatically.

| Command | SDK method |
| --- | --- |
| Move USDC between Spot and main perpetuals | `transferUsdBetweenSpotAndPerp()` |
| Move collateral to or from a HIP-3 DEX | `sendAsset()` |
| Send USDC to another Hyperliquid user | `sendUsd()` |
| Send a Spot token to another user | `sendSpotAsset()` |
| Transfer to or from a subaccount | `transferUsdToOrFromSubAccount()`, `transferSpotToOrFromSubAccount()` |
| Withdraw USDC through the bridge to Arbitrum | `withdrawUsd()` |

## Send funds, manage subaccounts and withdraw {#send}

```sh
node hyperliquid-transfers-api.mts check --to 0xRECIPIENT_ADDRESS
node hyperliquid-transfers-api.mts send-usd --to 0xRECIPIENT_ADDRESS --amount 10 --max-transfer 20
node hyperliquid-transfers-api.mts send-spot --to 0xRECIPIENT_ADDRESS --token HYPE --amount 1
node hyperliquid-transfers-api.mts subaccount --sub "Trading desk" --amount 10
node hyperliquid-transfers-api.mts subaccount --sub "Trading desk" --from-location spot --token HYPE --amount 1 --return
node hyperliquid-transfers-api.mts withdraw --amount 10
```

Every transfer command prints a preview by default. Spot tokens are resolved to the `name:tokenId` identifier required by the exchange, and the program asks you to choose an identifier if a token name is ambiguous. Subaccount transfers between perpetual balances are converted to integer micro-USDC. A withdrawal defaults to the account owner's address.

To submit a reviewed transfer on Testnet, add `--testnet` and `--send`, and provide the account owner's key through `HYPERLIQUID_OWNER_PRIVATE_KEY`. The program checks that the signing wallet owns the requested account. Most transfers here require the owner's signature because an API wallet is intended for trading.

Use strict IP whitelists on servers that hold signing keys, and grant only the minimum permissions needed wherever access controls are available. Store owner keys in a secrets manager and keep them separate from trading applications. Transfers and withdrawals cannot generally be reversed, so verify the recipient and network first. If a submitted request fails without a clear result, check the ledger before retrying.

For unified accounts and portfolio margin, the program displays a warning instead of estimating the transferable balance from separate Spot and perpetual values. The exchange checks the available funds when it receives the signed request.

## Frequently asked questions {#faq}

### How do I get Hyperliquid deposit history with the API?

Call `getUserNonFundingLedgerUpdates()` with the account address and a start time, then select entries whose `delta.type` is `deposit`. Select `withdraw` for withdrawals. These reads need only the public address.

### Can the Hyperliquid API deposit funds onto the exchange?

Deposits onto Hyperliquid start outside HyperCore, for example by sending supported tokens through the bridge. Use this guide to detect and reconcile the resulting ledger entries. The signed actions in this program move funds already held on Hyperliquid or start a withdrawal.

### Does reading Hyperliquid transfer history require a private key?

No. Balances and ledger history are public for a given address. A private key is needed only to submit transfers or withdrawals.

### Can I use the same SDK for trades and transfers?

Yes. The same client supports [orders](/guides/orders), [Spot markets](/guides/hyperliquid-spot-api), [staking](/guides/hyperliquid-staking-api) and transfers. See [Siebly](https://siebly.io/) and [siebly.com](https://siebly.com/) for SDKs covering other crypto exchanges.

## Complete transfers API program {#complete-transfers-program}

<<< @/../examples/hyperliquid-transfers-api.ts

## Where to go next {#next-steps}

- [Read Hyperliquid positions and account history](/guides/hyperliquid-positions-api)
- [Read Hyperliquid Spot markets and balances](/guides/hyperliquid-spot-api)
- [Compare crypto portfolios across 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-portfolio-api.html)
- [Read and monitor Hyperliquid vaults](/guides/hyperliquid-vaults-api)
