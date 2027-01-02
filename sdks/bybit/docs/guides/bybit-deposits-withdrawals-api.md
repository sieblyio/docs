---
title: "Bybit Deposits and Withdrawals API in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Use the Bybit deposits and withdrawals API in TypeScript and Node.js with bybit-api. Get deposit addresses, check networks, export transfer history, and monitor deposits and withdrawals."
---

# Bybit Deposits and Withdrawals API in TypeScript and Node.js {#bybit-deposits-withdrawals-api}

Use the Bybit API to get a deposit address, check which networks accept deposits and withdrawals, and download account transfer history. The [bybit-api](https://www.npmjs.com/package/bybit-api) TypeScript SDK from [Siebly](https://siebly.io/) signs requests and returns typed responses for Bybit's V5 API. The [complete program](#complete-program) combines on-chain deposits, internal deposits from other Bybit users, and on-chain and internal withdrawals into one report.

| Task | SDK method |
| --- | --- |
| Check supported networks and their status | \`getCoinInfo()\` |
| Get a deposit address | \`getMasterDepositAddress()\`, \`getSubDepositAddress()\` |
| Read withdrawable amounts by wallet | \`getWithdrawableAmount()\` |
| Read on-chain deposits | \`getDepositRecords()\` |
| Read a subaccount's deposits with a main account key | \`getSubAccountDepositRecords()\` |
| Read internal deposits | \`getInternalDepositRecords()\` |
| Read on-chain and internal withdrawals | \`getWithdrawalRecords()\` |

## Install and configure a read-only Bybit API key {#install}

Use Node.js 24 or later.

\`\`\`sh
mkdir bybit-transfers
cd bybit-transfers
npm init -y
npm install bybit-api
\`\`\`

Save the [complete program](#complete-program) as \`bybit-deposits-withdrawals-api.mts\`. Set \`BYBIT_API_KEY\` and \`BYBIT_API_SECRET\` in your environment. Use a strict IP whitelist and the minimum API key permissions needed to read wallet data. Choose a read-only key and leave trading and withdrawal permissions disabled. The program checks the key with \`getQueryApiKey()\` before reading account data and refuses to run if the key is not read-only.

Withdrawal history requires the main account's API key. The program connects to the live Bybit account.

## Check Bybit deposit and withdrawal networks {#networks}

\`\`\`sh
node bybit-deposits-withdrawals-api.mts networks --coin USDT
\`\`\`

For each network, the output shows whether deposits and withdrawals are enabled, minimum amounts, required confirmations and the token contract address. A \`maximumWithdrawal\` of \`null\` means Bybit does not report a per-transaction maximum for that network. Check the network status before transferring funds, because a network can be temporarily suspended.

## Get a Bybit deposit address {#address}

\`\`\`sh
node bybit-deposits-withdrawals-api.mts address --coin USDT --network ETH
node bybit-deposits-withdrawals-api.mts address --coin XRP
node bybit-deposits-withdrawals-api.mts address --coin USDT --network ETH --sub 123456
\`\`\`

Omit \`--network\` to list the main account's deposit addresses for all available networks. For a subaccount, pass its UID with \`--sub\` and specify the network's \`chainType\` as shown by the \`networks\` command.

If the response contains a \`tag\`, include that tag or memo when sending funds. Send only on the network associated with the address. Treat deposit addresses and tags as private account information.

## Check withdrawable Bybit balances {#available}

\`\`\`sh
node bybit-deposits-withdrawals-api.mts available --coin USDT
\`\`\`

This returns the withdrawable amount and available balance for each wallet Bybit reports, such as the Funding account (\`FUND\`), Unified Trading Account (\`UTA\`) and Earn account (\`EARN\`).

## Download Bybit deposit and withdrawal history {#history}

\`\`\`sh
node bybit-deposits-withdrawals-api.mts history --days 30
node bybit-deposits-withdrawals-api.mts history --from 2026-11-01 --to 2026-12-31 --coin USDT --out exports/usdt.csv
node bybit-deposits-withdrawals-api.mts history --type deposit,internal-deposit --status pending
node bybit-deposits-withdrawals-api.mts history --days 90 --hide-addresses --out exports/transfers.json
node bybit-deposits-withdrawals-api.mts history --sub 123456 --days 30
\`\`\`

The default period is the last 30 days. \`--days\` accepts up to 365 days, and \`--from\` and \`--to\` select inclusive UTC dates. Bybit accepts less than 30 days per history request, so the program splits longer periods into 29-day windows, follows each pagination cursor and removes duplicate records. Each window and transfer type reads up to ten pages of 50 records. Change this limit with \`--pages\`.

The \`--type\` option accepts \`deposit\`, \`internal-deposit\` and \`withdrawal\`, or a comma-separated list. Withdrawal requests use \`withdrawType: 2\` to include both blockchain withdrawals and internal transfers. With \`--sub\`, the program reads only that subaccount's on-chain deposits using the main account key.

| Field | Meaning |
| --- | --- |
| \`time\` | Completion time for on-chain deposits, which is \`null\` until the deposit succeeds; creation time for internal deposits and withdrawals |
| \`amount\` | Amount reported by Bybit, preserved as a decimal string |
| \`network\` | Blockchain reported by Bybit, when applicable |
| \`address\`, \`tag\` | Receiving address and tag; hidden output replaces these with \`null\` when you use \`--hide-addresses\` |
| \`txId\` | Blockchain transaction ID or internal transfer ID |
| \`status\` | \`completed\`, \`pending\`, \`failed\` or \`cancelled\` |
| \`exchangeStatus\` | Original status returned by Bybit |

Unrecognised exchange statuses remain \`pending\`. Inspect \`exchangeStatus\` if a transfer stays pending.

If a request fails or the page limit is reached, the program returns the records it collected, sets \`complete\` to \`false\` and exits with code 2. Narrow the date range or increase \`--pages\` and run it again. Export files are never overwritten: choose a new file name for each export.

## Find a Bybit deposit or withdrawal by transaction ID {#track}

\`\`\`sh
node bybit-deposits-withdrawals-api.mts history --days 90 --tx YOUR_TRANSACTION_ID
\`\`\`

\`--tx\` matches either the transaction ID or the exchange record ID within the selected period. Increase \`--days\` if the transfer is older. A transfer may not appear until Bybit detects it.

## Summarise Bybit deposits and withdrawals {#summary}

\`\`\`sh
node bybit-deposits-withdrawals-api.mts summary --days 90 --out exports/summary.json
\`\`\`

The summary adds completed on-chain and internal deposits and completed withdrawals separately for each coin, then calculates the net amount. It uses decimal arithmetic to preserve precision. Pending, failed and cancelled transfers are counted in \`otherCount\` and excluded from the totals.

## Archive and monitor Bybit transfers {#monitor}

\`\`\`sh
node bybit-deposits-withdrawals-api.mts history --days 90 --archive data/transfers.json
node bybit-deposits-withdrawals-api.mts monitor --days 7 --seconds 3600 --interval 60 --archive data/transfers.json
\`\`\`

\`--archive\` merges downloaded records into a local file and retains earlier records. Records are stored before applying the network, status and transaction filters. The archive is tied to the API key's user ID and any selected subaccount, which prevents mixing accounts. Run only one process against each archive file.

The \`monitor\` command polls every 60 seconds by default and prints new and updated records as JSON Lines. Its first run prints all matching records that are not already in the archive. Output filters apply to the current state of each record. Press Ctrl+C to stop. Archives always retain addresses and tags, even when \`--hide-addresses\` hides them in displayed output.

## Frequently asked questions {#faq}

### How do I get my Bybit deposit address using the API?

Call \`getMasterDepositAddress()\` with the coin and, optionally, the network. For a subaccount, call \`getSubDepositAddress()\` with the coin, network and subaccount UID.

### Does the Bybit API return internal transfers between users?

Yes. \`getInternalDepositRecords()\` returns internal deposits. For withdrawals, pass \`withdrawType: 2\` to \`getWithdrawalRecords()\` to retrieve both on-chain and internal withdrawals.

### Can I download Bybit withdrawal history without withdrawal permissions?

Yes. A read-only main account API key can read withdrawal history. The withdrawal address book is a separate endpoint that requires withdrawal permissions, so this program does not read it.

### Does this program send or cancel withdrawals?

No. It only reads account information and writes local reports and archives.

## Complete Bybit deposits and withdrawals API program {#complete-program}

<<< @/../examples/bybit-deposits-withdrawals-api.ts

## Related guides {#related}

- [Bybit API key](/guides/api-key): create and secure a Bybit API key.
- [Bybit account balance API](/guides/bybit-account-balance-api): read Unified Trading Account and Funding account balances.
- [Bybit trade history API](/guides/bybit-trade-history-api): export executed trades.
- [Crypto deposits and withdrawals API](https://docs.siebly.com/hyperliquid/guides/crypto-deposits-withdrawals-api.html): download transfers from 10 exchanges.
- [Siebly exchange SDKs](https://siebly.com/): use TypeScript SDKs for ten crypto exchanges.
