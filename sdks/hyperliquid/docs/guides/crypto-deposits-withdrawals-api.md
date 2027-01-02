---
title: "Crypto deposits and withdrawals API in TypeScript: 10 exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Get crypto deposit and withdrawal history from 10 exchanges in TypeScript with Siebly SDKs. Export CSV, track transfer statuses and match transfers between exchanges."
---

# Crypto deposits and withdrawals API in TypeScript {#crypto-deposits-withdrawals-api}

Build a read-only Node.js application that collects crypto deposit and withdrawal history from Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. The [Siebly](https://siebly.io/) TypeScript SDKs handle authentication, request signing and typed responses for each exchange. The [complete program](#complete-program) converts their records into one format for exports, summaries, monitoring and reconciliation.

## Crypto deposit and withdrawal APIs for 10 exchanges {#exchanges}

| Exchange | SDK package | Deposit history | Withdrawal history |
| --- | --- | --- | --- |
| Hyperliquid | `@siebly/hyperliquid-api` | `getUserNonFundingLedgerUpdates()` | `getUserNonFundingLedgerUpdates()` |
| Binance | `binance` | `getDepositHistory()` | `getWithdrawHistory()` |
| Bybit | `bybit-api` | `getDepositRecords()` | `getWithdrawalRecords()` |
| OKX | `okx-api` | `getDepositHistory()` | `getWithdrawalHistory()` |
| Bitget | `bitget-api` | `getDepositRecords()` | `getWithdrawRecords()` |
| KuCoin | `kucoin-api` | `getDeposits()` | `getWithdrawals()` |
| Gate.io | `gateio-api` | `getDepositRecords()` | `getWithdrawalRecords()` |
| Coinbase | `coinbase-api` | `CBAppClient.getTransactions()` | `CBAppClient.getTransactions()` |
| Kraken | `@siebly/kraken-api` | `getDepositsStatus()` | `getWithdrawalsStatus()` |
| HTX | `@siebly/htx-api` | `getDepositWithdrawHistory()` | `getDepositWithdrawHistory()` |

## Install and configure read-only access {#install}

Use Node.js 24 or later.

```sh
mkdir crypto-transfers
cd crypto-transfers
npm init -y
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the complete program as `crypto-deposits-withdrawals-api.mts`. Run `config` to see the environment variables for each exchange:

```sh
node crypto-deposits-withdrawals-api.mts config
```

Hyperliquid reads the public ledger for `HYPERLIQUID_ACCOUNT_ADDRESS`, so it needs no private key. For the other exchanges, create read-only API keys with strict IP whitelists and the minimum permissions required to read wallet history. Do not enable trading or withdrawal permissions for this report.

For Coinbase, use credentials for the Coinbase App API (`CBAppClient`), which provides account transactions. Set `COINBASE_APP_ACCOUNT_ID` to one account ID or a comma-separated list to read selected accounts. Otherwise, the program reads the accounts available to the key.

## Download and export crypto transfer history {#history}

```sh
node crypto-deposits-withdrawals-api.mts history --exchange hyperliquid --days 30
node crypto-deposits-withdrawals-api.mts history --days 7 --out exports/transfers.json
node crypto-deposits-withdrawals-api.mts history --from 2026-12-01 --to 2026-12-15 --type deposit --asset USDC,USDT --hideAddresses --out exports/deposits.csv
```

Without `--exchange`, the program queries every configured exchange. The default period is the last 30 days, and one run accepts up to 365 days. Some exchanges retain less history through these endpoints. Each exchange is paginated separately, with up to five pages per query by default. Change this with `--pages`. Bybit and Gate.io date ranges are split into shorter windows.

The program queries exchanges independently. If one exchange fails, it writes the error to standard error, returns the other exchanges' records and sets a non-zero exit code.

Every record contains the exchange, transfer type, UTC time, asset, amount, network, address, transaction ID and status. `status` is one of `completed`, `pending`, `failed` or `cancelled`, and `exchangeStatus` preserves the exchange's original value. Filter the results with:

- `--type deposit` or `--type withdrawal`
- `--asset BTC,ETH`
- `--status pending`
- `--tx TRANSACTION_ID`
- `--hideAddresses`

Use `--input exports/transfers.json` to create another report from a saved export without making new requests.

## Exchange-specific details {#details}

- **Hyperliquid:** the ledger includes bridge deposits and withdrawals and transfers to or from other users. Movements within the same wallet are excluded. For a broader ledger, see the [Hyperliquid transfers API guide](/guides/hyperliquid-transfers-api).
- **Bybit:** deposit records provide a completion time. A deposit without a completion time remains in the report with an empty time.
- **Bitget:** the unified transfer records used here do not include a transaction ID, so these records cannot be matched by transaction ID.
- **Coinbase:** the program selects send, receive, blockchain transaction and fiat deposit and withdrawal transactions. Trades and conversions are excluded.
- **Kraken:** older asset codes such as `XXBT` are converted to common symbols such as `BTC`.
- **HTX:** the program reads both deposit and withdrawal records through the same endpoint.

The same ticker can also identify different tokens on different networks, so check the network when comparing assets.

## Summarise deposits and withdrawals {#summary}

```sh
node crypto-deposits-withdrawals-api.mts summary --input exports/transfers.json
node crypto-deposits-withdrawals-api.mts summary --input exports/transfers.json --group exchange --out exports/summary.csv
node crypto-deposits-withdrawals-api.mts summary --days 30 --group day
```

Totals include completed transfers only. Pending, failed and cancelled records are counted separately. Amounts are grouped by asset and never converted into a single currency.

## Match transfers between exchanges {#match}

```sh
node crypto-deposits-withdrawals-api.mts match --input exports/transfers.json --out exports/matches.csv
```

`match` pairs a withdrawal on one exchange with a deposit on another when the asset and transaction ID are the same. It reports the difference between the withdrawn and deposited amounts. Unmatched records can be transfers to or from your own wallets, transfers that are still pending, or records without a transaction ID.

## Keep an archive and monitor transfer statuses {#monitor}

```sh
node crypto-deposits-withdrawals-api.mts archive --archive exports/archive.json --days 7
node crypto-deposits-withdrawals-api.mts watch --days 7 --samples 20 --every 60 --format jsonl --out exports/status-changes.jsonl
```

`archive` merges new records into a saved JSON file and updates existing records when their details change. Run it regularly to retain history beyond the period returned by an exchange. Stored exports can contain wallet addresses, so the program creates new files with permissions limited to the current user.

`watch` prints an initial snapshot and then reports new transfers and status changes. It polls no more often than every 30 seconds.

## Run a local crypto transfers dashboard {#dashboard}

```sh
node crypto-deposits-withdrawals-api.mts serve --port 3000
```

Open `http://127.0.0.1:3000`. The dashboard shows history, summaries and matched transfers, filters by exchange and downloads CSV files. It listens only on localhost and accepts only read requests.

## Frequently asked questions {#faq}

### How do I get my crypto deposit history through an API?

Use the deposit history method listed for your exchange. For example, call `getDepositHistory()` with the Binance or OKX SDK. For Hyperliquid, use `getUserNonFundingLedgerUpdates()` with a public wallet address.

### Can I download withdrawal history without enabling withdrawals on my API key?

Yes. The exchanges in this guide provide withdrawal history to keys with the appropriate read permissions. The program never creates or cancels a withdrawal.

### How do I track a crypto transfer between two exchanges?

Download the history from both exchanges and match the transaction ID. The sending exchange records the transaction when it withdraws the funds, and the receiving exchange records the deposit when it detects the transaction on the network.

## Complete crypto deposits and withdrawals API program {#complete-program}

<<< @/../examples/crypto-deposits-withdrawals-api.ts

## Where to go next {#next-steps}

- [Read crypto portfolio balances across 10 exchanges](/guides/crypto-portfolio-api)
- [Export crypto transaction history and account ledgers](/guides/crypto-transaction-history-api)
- [Crypto networks and deposit addresses API](/guides/crypto-networks-api): check supported blockchain networks before transferring.
- [Manage Hyperliquid subaccounts](/guides/hyperliquid-subaccounts-api)
- [Read HTX account balances, deposits and withdrawals](https://docs.siebly.com/htx/guides/htx-account-balance-api.html)
- [Explore Siebly SDKs for other exchanges](https://siebly.com/)

## SDK documentation for each exchange

| Exchange | SDK documentation |
| --- | --- |
| Hyperliquid | [Hyperliquid TypeScript SDK](/) |
| Binance | [Binance TypeScript SDK](https://docs.siebly.com/binance/) |
| Bybit | [Bybit TypeScript SDK](https://docs.siebly.com/bybit/) |
| OKX | [OKX TypeScript SDK](https://docs.siebly.com/okx/) |
| Bitget | [Bitget TypeScript SDK](https://docs.siebly.com/bitget/) |
| KuCoin | [KuCoin TypeScript SDK](https://docs.siebly.com/kucoin/) |
| Gate.io | [Gate.io TypeScript SDK](https://docs.siebly.com/gateio/) |
| Coinbase | [Coinbase TypeScript SDK](https://docs.siebly.com/coinbase/) |
| Kraken | [Kraken TypeScript SDK](https://docs.siebly.com/kraken/) |
| HTX | [HTX TypeScript SDK](https://docs.siebly.com/htx/) |

## Accept crypto payments {#crypto-payment-api}

The [crypto payment API](/guides/crypto-payment-api) creates invoices for 10 exchanges and matches incoming deposits to those invoices.
