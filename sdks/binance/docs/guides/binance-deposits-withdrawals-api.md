---
title: "Binance Deposits and Withdrawals API in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Use the Binance API in TypeScript to check supported networks, get deposit addresses and memos, download deposit and withdrawal history, monitor confirmations and export CSV."
faq:
  - q: "Can I download Binance deposit and withdrawal history with a read-only API key?"
    a: "Yes. The history, network and deposit address commands only need reading permission. Keep withdrawals disabled on the key used for reporting."
  - q: "How do I track a Binance deposit by transaction ID?"
    a: "Run the history command with --tx followed by the transaction ID. The result includes the deposit status and confirmations."
  - q: "Does this Binance program withdraw funds?"
    a: "No. It reads account data and refuses to run if the API key has trading, transfer or withdrawal permissions."
---

# Binance Deposits and Withdrawals API in TypeScript

This guide uses the [`binance`](https://www.npmjs.com/package/binance) TypeScript SDK from [Siebly](https://siebly.io/) to track crypto entering and leaving a Binance account. The [complete program](#complete-program) lists supported networks, retrieves deposit addresses and memos, downloads paginated history, reviews withdrawal destinations and monitors pending transfers.

## Install the Binance SDK {#install}

Use Node.js 22.18 or later.

```sh
mkdir binance-transfers
cd binance-transfers
npm init -y
npm pkg set type=module
npm install binance
```

Create a Binance API key with reading enabled only. Apply a strict IP whitelist and the minimum permissions required, and leave trading, transfers and withdrawals disabled. Set the credentials in your shell environment or load them from a secret manager:

```sh
export BINANCE_API_KEY='your-read-only-key'
export BINANCE_API_SECRET='your-secret'
```

Save this example as `binance-history.ts` and run `node binance-history.ts`:

```typescript
import { MainClient } from 'binance';

const api_key = process.env.BINANCE_API_KEY;
const api_secret = process.env.BINANCE_API_SECRET;
if (!api_key || !api_secret) throw new Error('Set BINANCE_API_KEY and BINANCE_API_SECRET.');

const client = new MainClient({ api_key, api_secret });
const endTime = Date.now();
const startTime = endTime - 7 * 24 * 60 * 60 * 1000;

const deposits = await client.getDepositHistory({ startTime, endTime, limit: 1000 });
const withdrawals = await client.getWithdrawHistory({ startTime, endTime, limit: 1000 });

console.table(deposits.map(({ id, coin, amount, network, status, txId }) => ({ id, coin, amount, network, status, txId })));
console.table(withdrawals.map(({ id, coin, amount, network, status, txId }) => ({ id, coin, amount, network, status, txId })));
```

## Check Binance networks and get a deposit address {#networks}

Save the [complete program](#complete-program) as `binance-deposits-withdrawals-api.ts`. Before every command, it calls `getApiKeyPermissions()` and stops unless the key is read-only and restricted by IP.

```sh
node binance-deposits-withdrawals-api.ts networks --coin USDT
node binance-deposits-withdrawals-api.ts address --coin USDT --network TRX
```

For each network, the program shows whether deposits and withdrawals are enabled, whether the network is busy, the required confirmations, withdrawal limits and the token contract. The address command checks that deposits are enabled on the selected network before calling `getDepositAddress()`. It returns the address and its `tag`. If a tag or memo is present, include it when sending funds. Confirm that the sender supports the same network and token contract.

## Download and export Binance deposit and withdrawal history {#history}

```sh
node binance-deposits-withdrawals-api.ts history --days 30
node binance-deposits-withdrawals-api.ts history --from 2026-12-01 --to 2026-12-31 --coin BTC --format csv --out binance-december.csv
node binance-deposits-withdrawals-api.ts history --status pending
node binance-deposits-withdrawals-api.ts history --tx your-transaction-id --days 90
```

The program divides the requested period into seven-day windows and requests up to 1,000 records per page, advancing `offset` until Binance returns a shorter page. Deposit and withdrawal records are combined and sorted by time. Binance returns deposit times as milliseconds and withdrawal application times as UTC date strings; the program converts both to timestamps, and CSV exports use ISO 8601 UTC.

`--from` and `--to` include both UTC dates. A run supports up to 365 days, subject to the history Binance retains. If the page limit is reached or a page repeats, JSON output sets `complete` to `false` and the process exits with status 2. Output files are created with owner-only permissions and existing files are not overwritten.

| Normalised status | Binance deposits | Binance withdrawals |
| --- | --- | --- |
| `pending` | Pending, waiting for user confirmation | Email sent, awaiting approval, processing, awaiting top-up |
| `completed` | Success | Completed |
| `restricted` | Credited but cannot be withdrawn | None |
| `failed` | Rejected, wrong deposit | Rejected, failure |
| `cancelled` | None | Cancelled |
| `unknown` | Any other status | Any other status |

The original numeric value remains in `exchangeStatus`.

## Calculate completed Binance transfers by asset and network {#summary}

```sh
node binance-deposits-withdrawals-api.ts summary --days 30
node binance-deposits-withdrawals-api.ts quota
```

The summary adds completed amounts using fixed-point integers with 18 decimal places. Each coin and network has its own row. Pending, restricted and unknown transfers are counted separately as unresolved. `quota` returns Binance's reported withdrawal quota and the amount already used.

## Review Binance withdrawal destinations {#review}

```sh
node binance-deposits-withdrawals-api.ts review --days 30
```

This command compares each withdrawal with the addresses returned by `getWithdrawAddresses()`. A match requires the same coin, network and address. EVM addresses are compared without regard to letter case; other addresses must match exactly. An unmatched withdrawal may belong to an address that was removed from the address book after the withdrawal.

## Monitor pending transfers and keep an archive {#monitor}

```sh
node binance-deposits-withdrawals-api.ts watch --days 7 --archive binance-transfers.json --polls 10 --interval 60
```

The watcher polls every 60 seconds, up to ten times, and prints changes and unresolved transfers as JSON lines. Press Ctrl+C to stop it sooner. The minimum interval is 30 seconds.

`--archive` also works with `history`, `summary` and `review`. Each update merges all records downloaded for the selected period and coin into the archive, including records excluded by the output filters. Records that Binance no longer returns remain in the archive. The program replaces the archive atomically. Run only one process against each archive file, and use a separate archive for each Binance account.

## Frequently asked questions {#faq}

### Can I download Binance deposit and withdrawal history with a read-only API key?

Yes. The history, network and deposit address commands only need reading permission. Keep withdrawals disabled on the key used for reporting.

### How do I track a Binance deposit by transaction ID?

Run the history command with `--tx` followed by the transaction ID. The result includes the deposit status and confirmations.

### Does this Binance program withdraw funds?

No. It reads account data and refuses to run if the API key has trading, transfer or withdrawal permissions.

## Complete Binance deposits and withdrawals program {#complete-program}

<<< @/../examples/binance-deposits-withdrawals-api.ts

## Related Binance API guides {#related}

- [Binance API key](/guides/api-key): create and secure a Binance API key.
- [Binance account balance API](/guides/binance-account-balance-api): read balances across Binance wallets.
- [Binance trade history API](/guides/binance-trade-history-api): export executed trades.
- [Crypto deposits and withdrawals API](https://docs.siebly.com/hyperliquid/guides/crypto-deposits-withdrawals-api.html): download transfers from 10 exchanges.
- [Siebly exchange SDKs](https://siebly.com/): use TypeScript SDKs for ten crypto exchanges.
