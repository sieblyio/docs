---
title: "Crypto subaccounts API in TypeScript for 10 exchanges"
titleTemplate: ":title | Siebly Docs"
description: "List crypto exchange subaccounts in TypeScript and Node.js. Build a read-only inventory from Hyperliquid, Binance, Bybit, OKX and six other exchanges, export CSV or JSON and detect changes."
---

# Crypto subaccounts API in TypeScript for 10 exchanges {#crypto-subaccounts-api}

A crypto subaccounts API lists the separate accounts created under an exchange's main account. With the open-source [Siebly SDKs](https://siebly.io/), one TypeScript program can collect these accounts from Hyperliquid and nine other exchanges into a single inventory. The program only reads account data. It exports CSV and JSON and reports accounts that were added, removed or changed since a previous run.

| Exchange | SDK package | SDK method | Inventory identifier |
| --- | --- | --- | --- |
| Hyperliquid | `@siebly/hyperliquid-api` | `RestClient.getSubAccounts()` | Subaccount address |
| Binance | `binance` | `MainClient.getSubAccountList()` | Subaccount email address |
| Bybit | `bybit-api` | `RestClientV5.getSubUIDListUnlimited()` | Subaccount UID |
| OKX | `okx-api` | `RestClient.getSubAccountList()` | Subaccount name |
| Bitget | `bitget-api` | `RestClientV3.getSubAccountList()` | Subaccount UID |
| KuCoin | `kucoin-api` | `SpotClient.getSubAccountsV2()` | Subaccount UID |
| Gate.io | `gateio-api` | `RestClient.getSubAccounts()` | Subaccount user ID |
| Coinbase | `coinbase-api` | `CBAdvancedTradeClient.getPortfolios()` | Advanced Trade portfolio UUID |
| Kraken | `@siebly/kraken-api` | `DerivativesClient.getSubaccounts()` | Derivatives subaccount UID |
| HTX | `@siebly/htx-api` | `SpotClient.getSubUserList()` | Sub-user UID |

## Install and configure read-only access {#install}

Use Node.js 24 or later:

```sh
mkdir crypto-subaccounts
cd crypto-subaccounts
npm init -y
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `crypto-subaccounts-api.mts`. Create a `.env` file excluded from version control and add the variables for the exchanges you use:

```dotenv
HYPERLIQUID_ACCOUNT_ADDRESS=0x0000000000000000000000000000000000000000
BINANCE_API_KEY=your_binance_key
BINANCE_API_SECRET=your_binance_secret
```

Replace the example address with your Hyperliquid main account address. Hyperliquid subaccounts are public and do not require a private key.

For the other exchanges, use a key belonging to the main account. Apply a strict IP whitelist and grant only the minimum read permissions needed to list subaccounts. Disable trading and withdrawal permissions. Coinbase uses an Advanced Trade key, and Kraken uses a derivatives key because this program reads Kraken futures subaccounts.

Check which environment variables the program expects:

```sh
node --env-file=.env crypto-subaccounts-api.mts config
```

## List crypto exchange subaccounts {#list}

```sh
node --env-file=.env crypto-subaccounts-api.mts list
```

Without `--exchanges`, the program queries every exchange whose credentials are set. It requests the selected exchanges concurrently, and a failure on one exchange does not stop the others. To choose exchanges, pass a comma-separated list:

```sh
node --env-file=.env crypto-subaccounts-api.mts list --exchanges hyperliquid,binance,bybit,okx
```

Each row contains `exchange`, `id`, `name`, `status` and `type`. Bybit, KuCoin, Gate.io and HTX return numeric or exchange-specific status and type codes; the program keeps those original codes as strings. Hyperliquid and Kraken do not return an account status in these responses, so their `status` is null.

## Export subaccounts to CSV and JSON {#export}

```sh
node --env-file=.env crypto-subaccounts-api.mts list --json subaccounts.json --csv subaccounts.csv
```

Filter the exported and displayed rows by name or identifier with `--filter`. The filter ignores letter case. Add `--status` to match an exact status, ignoring case:

```sh
node --env-file=.env crypto-subaccounts-api.mts list --exchanges binance --filter reporting --status active --csv binance-reporting.csv
```

The program exports only the selected inventory fields. Gate.io responses can contain additional account details, including password and email fields, which are not copied into the inventory. Subaccount names, email addresses and wallet addresses can still identify an account, so the program saves each export as a new file that only its owner can read or write.

## Detect added, removed and changed subaccounts {#changes}

```sh
node --env-file=.env crypto-subaccounts-api.mts list --snapshot subaccounts-state.json --json subaccounts.json
```

The first run saves a snapshot. Each later run compares the current inventory with that snapshot, prints the changes and updates the snapshot. The JSON export also contains the previous and current values for each change.

If an exchange request fails or pagination stops early, the program keeps that exchange's previous snapshot instead of reporting its missing accounts as removed. The same applies to exchanges that you did not select. Filters affect only the displayed and exported account rows; the snapshot always stores the complete inventory for each successful exchange. The program exits with code 2 when any selected exchange returns an incomplete result.

Use a separate snapshot file if you switch to a different main account, because the snapshot does not record which credentials were used.

## Subaccount pagination and exchange details {#pagination}

The program reads up to ten pages per exchange by default. Set `--pages` to a value from 1 to 100:

```sh
node --env-file=.env crypto-subaccounts-api.mts list --exchanges binance,bybit,bitget --pages 30
```

- Binance and KuCoin use numbered pages. OKX is also requested by page number, with up to 100 subaccounts per page.
- Bybit and Bitget return a cursor for the next page. Bitget uses the Unified Account V3 API.
- HTX returns `nextId`, which the program passes as `fromId` in the next request.
- Hyperliquid, Gate.io, Coinbase and Kraken return their lists in a single response.

Coinbase Advanced Trade divides funds into portfolios rather than exchange subaccounts, and this inventory includes those portfolios. Kraken's inventory covers derivatives subaccounts only. For Hyperliquid balances, positions and transfers between a main account and its subaccounts, see the [Hyperliquid subaccounts API guide](/guides/hyperliquid-subaccounts-api).

## Subaccount API questions {#faq}

### How do I list all my crypto exchange subaccounts?

Use an API key from each exchange's main account and call the subaccount listing method for that exchange. This program combines the results into one table. For Hyperliquid, provide the main account's public address instead of an API key.

### Can a subaccount API key list other subaccounts?

Use a main account key to build the inventory. If a request is rejected, check that the key belongs to the main account and has permission to read subaccounts.

### Does this program create subaccounts or move funds?

No. It only lists existing subaccounts and portfolios.

## Complete crypto subaccounts API program {#complete-program}

<<< @/../examples/crypto-subaccounts-api.ts

## Related guides {#related}

- [Hyperliquid subaccounts API](/guides/hyperliquid-subaccounts-api)
- [Hyperliquid account permissions](/guides/hyperliquid-account-permissions-api)
- [Crypto portfolio API](/guides/crypto-portfolio-api)
- [Crypto transaction history API](https://docs.siebly.com/hyperliquid/guides/crypto-transaction-history-api.html)
- [Siebly crypto exchange SDKs](https://siebly.com/)
