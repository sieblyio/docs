---
title: "Crypto transaction history API in TypeScript: 10 exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Get crypto transaction history and account ledger entries from Hyperliquid, Binance, Bybit, OKX and six other exchanges in TypeScript. Export to CSV or JSON and summarise balance changes by asset."
---

# Crypto transaction history API in TypeScript {#crypto-transaction-history-api}

Collect account transactions from Hyperliquid and nine other crypto exchanges into a single record of balance changes. The Node.js program in this guide reads deposits, transfers, trade entries and funding payments, depending on the account each exchange exposes, and saves them as CSV, JSON or JSONL. You can then total the incoming and outgoing amounts for each asset or keep a local archive.

Start with Hyperliquid: its account ledger is public, so you only need a wallet address. The other exchanges use read-only API keys. Each exchange is handled by its [Siebly](https://siebly.io/) TypeScript SDK.

## Crypto transaction history APIs for 10 exchanges {#exchanges}

| Exchange | SDK package | SDK method | Account covered |
| --- | --- | --- | --- |
| Hyperliquid | `@siebly/hyperliquid-api` | `RestClient.getUserNonFundingLedgerUpdates()`, `RestClient.getUserFundingHistory()` | Account ledger and funding payments |
| Binance | `binance` | `USDMClient.getIncomeHistory()` | USD-M futures |
| Bybit | `bybit-api` | `RestClientV5.getTransactionLog()` | Unified account |
| OKX | `okx-api` | `RestClient.getBillsArchive()` | Trading account |
| Bitget | `bitget-api` | `RestClientV3.getFinancialRecords()`, `RestClientV2.getSpotAccountBills()` | Unified account or Classic Spot |
| KuCoin | `kucoin-api` | `SpotClient.getTransactions()` | Spot and margin account ledgers |
| Gate.io | `gateio-api` | `RestClient.getSpotAccountBook()` | Spot |
| Coinbase | `coinbase-api` | `CBAppClient.getTransactions()` | Coinbase App accounts |
| Kraken | `@siebly/kraken-api` | `SpotClient.getLedgersInfo()` | Spot ledger |
| HTX | `@siebly/htx-api` | `SpotClient.getAccountLedger()`, `SpotClient.getAccountHistory()` | Spot account transfers or detailed account history |

Several of these methods cover only one account area. For example, Binance Spot trades are not part of USD-M income history. Use the [crypto trade history API](/guides/crypto-trade-history-api) for executed trades and the [crypto deposits and withdrawals API](/guides/crypto-deposits-withdrawals-api) for transfers into and out of exchanges.

## Install the SDKs and configure read-only keys {#install}

Use Node.js 24 or later.

```sh
mkdir crypto-transactions
cd crypto-transactions
npm init -y
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Copy the [complete program](#complete-program) into `crypto-transaction-history-api.mts` and list the environment variables it uses:

```sh
node crypto-transaction-history-api.mts config
```

Set `HYPERLIQUID_ACCOUNT_ADDRESS` to the public address you want to read. No private key or signature is needed for Hyperliquid. For each additional exchange, create a read-only API key with strict IP whitelists and the minimum permissions required to read account history. Leave trading and withdrawal permissions disabled.

Coinbase uses Coinbase App credentials. To read only selected Coinbase accounts, set `COINBASE_APP_ACCOUNT_ID` to one account ID or several IDs separated by commas. HTX reads accounts of type `spot` unless you set `HTX_ACCOUNT_ID`.

## Download crypto transaction history {#download}

```sh
node crypto-transaction-history-api.mts history --exchange hyperliquid --days 7
node crypto-transaction-history-api.mts history --days 7 --out exports/transactions.json
node crypto-transaction-history-api.mts history --from 2026-12-01 --to 2026-12-07 --asset USDC,USDT --out exports/stablecoins.csv
```

If you omit `--exchange`, the program queries every exchange whose credentials are set. Pass a comma-separated list, such as `--exchange hyperliquid,kraken`, to query several selected exchanges. The default period is seven days. A live query can start up to 89 days before the current time, and some exchanges return less history than that.

`--from` and `--to` are inclusive UTC dates. The format follows the output file extension: `.csv`, `.json` or `.jsonl`. Without `--out`, results appear as a table. Existing output files are preserved unless you add `--replace`.

Each row contains an exchange, account, UTC timestamp, original transaction type, symbol, asset, change, balance and status. A positive `change` means the asset balance increased; a negative value means it decreased. Amounts are stored as decimal strings. `balance` contains the balance reported by the exchange after that entry, or `null` when the endpoint does not return one.

Filter the results with `--asset`, `--type` or `--direction`:

```sh
node crypto-transaction-history-api.mts history --input exports/transactions.json --exchange hyperliquid --type funding,deposit
node crypto-transaction-history-api.mts history --input exports/transactions.json --direction out --format jsonl
```

`--type` matches the exchange's original value without regard to case. `--direction` accepts `in`, `out` or `unknown`.

## Summarise crypto transactions by asset {#summary}

```sh
node crypto-transaction-history-api.mts summary --input exports/transactions.json --group asset
node crypto-transaction-history-api.mts summary --input exports/transactions.json --group month --out exports/monthly.csv
node crypto-transaction-history-api.mts summary --days 30 --group exchange
```

Group by `exchange`, `asset`, `type`, `day` or `month`. Each summary row refers to a single asset, because the program does not convert between currencies. Totals use exact decimal arithmetic.

Pending, failed or cancelled Coinbase transactions are counted under `notCompleted` and excluded from the totals. Hyperliquid events without a single signed amount are counted under `withoutAmount`; see them with `--direction unknown`.

When you move funds between two exchanges, the report retains the outgoing entry and the incoming entry. These totals therefore combine transfers with trading activity and should be filtered before being used in a profit and loss calculation.

## Exchange-specific ledger details {#details}

### Hyperliquid ledger events and funding {#hyperliquid}

`getUserNonFundingLedgerUpdates()` returns deposits, withdrawals, transfers and vault activity. `getUserFundingHistory()` adds funding payments with their signed USDC amounts. The program works out the direction of a transfer by comparing its sender and recipient with `HYPERLIQUID_ACCOUNT_ADDRESS`. The exported Hyperliquid amount is the amount reported for each event, excluding any separate deductions recorded on withdrawals or transfers. For internal transfers between Spot and perpetuals, and for liquidation events without a single amount, `change` is `null`.

For a depositor, a vault deposit is an outgoing amount and a vault withdrawal is an incoming amount. If the queried address is the vault itself, the directions are reversed.

These Hyperliquid endpoints do not include individual trade executions. Add executions separately with the [Hyperliquid trade history guide](/guides/hyperliquid-trade-history-api).

### Bybit and OKX {#bybit-okx}

Bybit accepts at most seven days per transaction log request, and the program splits longer periods into smaller windows. It reads `change`, the net change to the wallet balance.

OKX `getBillsArchive()` covers trading account bills from the last three months. OKX rows keep the numeric bill type; call `getAccountBillSubtypes()` in `okx-api` to retrieve the definitions.

### Bitget unified and Classic accounts {#bitget}

Bitget defaults to unified Spot records. Choose categories or switch to a Classic account:

```sh
node crypto-transaction-history-api.mts history --exchange bitget --bitget-category SPOT,USDT-FUTURES --days 7
node crypto-transaction-history-api.mts history --exchange bitget --bitget-classic --days 7
```

Bitget rows preserve the `size` or `amount` returned by the exchange.

### KuCoin, Gate.io and Kraken {#kucoin-gateio-kraken}

KuCoin requests are split into one-day windows, which means a 30-day download makes at least 30 ledger requests. Its `direction` field determines whether the recorded amount is positive or negative.

Gate.io Spot account book requests use windows of up to 29 days.

For Kraken, the program subtracts the separate deduction recorded on each ledger entry from that entry's amount. Use `--kraken-account` to read a specific Kraken wallet instead of the default wallet.

### HTX transfers and detailed account history {#htx}

By default, HTX returns transfer entries from `getAccountLedger()`, split into 10-day windows. To include other Spot account changes, such as trades, add `--htx-details`:

```sh
node crypto-transaction-history-api.mts history --exchange htx --htx-details --days 1 --out exports/htx.json
```

The detailed endpoint is limited to one hour per request and the last 30 days, so a full day requires 24 requests per account. Use a separate archive file for each HTX mode, because the two endpoints describe overlapping activity with different identifiers.

## Keep an archive of crypto transactions {#archive}

```sh
node crypto-transaction-history-api.mts archive --archive exports/archive.json --days 7
node crypto-transaction-history-api.mts summary --input exports/archive.json --from 2026-12-01 --to 2026-12-07 --group type
```

Run the archive command regularly to retain transactions after they fall outside an exchange's available period. It merges new records into the existing file by transaction key and updates matching records, for example when a Coinbase transaction changes from pending to completed. Archives store all downloaded records; apply filters when reading them.

Each paginated query reads up to 10 pages. Increase this with `--pages`. If one exchange fails, the other exchanges' results are still written, with errors on standard error. The exit code is 1 when a request fails and 2 when pagination stops early. Archives retain previously saved records in either case.

Saved files contain private account information and are created with owner-only permissions on systems that support them.

## View transaction history in a local browser {#dashboard}

```sh
node crypto-transaction-history-api.mts serve --input exports/archive.json --port 3000
```

Open http://127.0.0.1:3000 to filter transactions by exchange, asset and direction, switch to a summary or download CSV. The server listens only on 127.0.0.1. Without `--input`, `serve` downloads a fresh snapshot from the configured exchanges when it starts.

## Frequently asked questions {#faq}

### How do I get my crypto transaction history through an API?

Call the ledger or transaction history method listed for your exchange. For Hyperliquid, query `getUserNonFundingLedgerUpdates()` and `getUserFundingHistory()` with the account address. Centralised exchanges require an authenticated API key with account read permissions.

### Can I download crypto transaction history as CSV?

Yes. Add `--out transactions.csv` to a history or summary command. The history export includes one row per transaction, while the summary export includes totals grouped by the selected period, exchange, type or asset.

### What is the difference between transaction history and trade history?

Trade history lists executed orders. Transaction history comes from account ledgers and can also include deposits, withdrawals, internal transfers, funding payments and other balance adjustments. Check the account coverage table for the records returned by each exchange.

### Does this program move funds?

No. All exchange requests read account history; the program writes only local files.

## Complete crypto transaction history API program {#complete-program}

<<< @/../examples/crypto-transaction-history-api.ts

## Related crypto account history guides {#next-steps}

- [Export and match crypto deposits and withdrawals](/guides/crypto-deposits-withdrawals-api)
- [Calculate crypto profit and loss](/guides/crypto-pnl-api)
- [Read Hyperliquid deposits, withdrawals and transfers](/guides/hyperliquid-transfers-api)
- [Store crypto data in a database](/guides/crypto-database-api)
- [Explore Siebly SDKs for other exchanges](https://siebly.com/)

| Exchange | SDK documentation |
| --- | --- |
| Hyperliquid | [Hyperliquid TypeScript SDK](https://docs.siebly.com/hyperliquid/) |
| Binance | [Binance TypeScript SDK](https://docs.siebly.com/binance/) |
| Bybit | [Bybit TypeScript SDK](https://docs.siebly.com/bybit/) |
| OKX | [OKX TypeScript SDK](https://docs.siebly.com/okx/) |
| Bitget | [Bitget TypeScript SDK](https://docs.siebly.com/bitget/) |
| KuCoin | [KuCoin TypeScript SDK](https://docs.siebly.com/kucoin/) |
| Gate.io | [Gate.io TypeScript SDK](https://docs.siebly.com/gateio/) |
| Coinbase | [Coinbase TypeScript SDK](https://docs.siebly.com/coinbase/) |
| Kraken | [Kraken TypeScript SDK](https://docs.siebly.com/kraken/) |
| HTX | [HTX TypeScript SDK](https://docs.siebly.com/htx/) |

## Annual crypto tax records {#crypto-tax-api}

The [crypto tax API](/guides/crypto-tax-api) creates annual trade reports for 10 exchanges, with FIFO or average cost basis and a list of missing download periods.
