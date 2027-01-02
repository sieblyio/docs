---
title: "Coinbase Account Balance API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Get Coinbase Advanced Trade account balances across every page and portfolio with coinbase-api. Read available and held funds, value assets in USD, export CSV and compare snapshots."
---

# Coinbase Account Balance API in TypeScript and Node.js

Read Coinbase Advanced Trade balances with [coinbase-api](https://www.npmjs.com/package/coinbase-api), the Coinbase TypeScript SDK from [Siebly](https://siebly.io/). The [complete program](#complete-program) downloads every page of accounts, groups holdings by portfolio and currency, and saves snapshots for later comparison.

## Install the Coinbase SDK {#install}

Use Node.js 24 or later.

```sh
npm install coinbase-api
```

Set `COINBASE_API_KEY` to your CDP API key name and `COINBASE_API_SECRET` to its private key. Grant the key view permission only, and restrict it with a strict IP whitelist wherever Coinbase offers IP restrictions. Use the minimum permissions needed and leave trading and transfers disabled. See [Coinbase authentication](/guides/authentication).

## Get Coinbase account balances {#accounts}

Save this as `coinbase-accounts.mts` and run `node coinbase-accounts.mts`.

```ts
import { CBAdvancedTradeClient } from 'coinbase-api';

const client = new CBAdvancedTradeClient({
  apiKey: process.env.COINBASE_API_KEY,
  apiSecret: process.env.COINBASE_API_SECRET,
});

const response = await client.getAccounts({ limit: 250 });
for (const account of response.accounts) {
  const available = Number(account.available_balance.value);
  const held = Number(account.hold.value);
  if (available !== 0 || held !== 0) {
    console.log(account.currency, { available, held, total: available + held });
  }
}
console.log('More pages:', response.has_next, response.cursor);
```

`available_balance.value` is the amount available to use. `hold.value` is the amount reserved, for example by open orders. Add the two to get the account balance. When `has_next` is true, pass the returned `cursor` to the next `getAccounts()` call.

## Export Coinbase balances by portfolio {#export}

Save the [complete program](#complete-program) as `coinbase-account-balance-api.mts` and run:

```sh
node coinbase-account-balance-api.mts balances --format table
node coinbase-account-balance-api.mts balances --portfolio Savings --format table
node coinbase-account-balance-api.mts balances --asset BTC --format csv > coinbase-btc.csv
node coinbase-account-balance-api.mts balances --min-value 10 --out exports/coinbase-balances.json
```

By default, the program reads all portfolios. Pass a portfolio name or UUID to `--portfolio`, or use `--portfolio default` for the default portfolio. If two portfolios have the same name, use the UUID. The full JSON output lists portfolio UUIDs under `summary.portfolios`.

Each output row represents one Coinbase account, so the same currency can appear more than once. In JSON, `totalsByAsset` combines those accounts by currency. Zero balances are hidden unless you add `--include-zero`.

The program values assets using public Coinbase Spot prices in USD. USD has a value of 1. Assets without a usable direct USD market are listed in `unpricedAssets` and excluded from `pricedTotalUsd`. `--min-value` keeps only rows worth at least the specified USD amount. Totals reflect the filters you apply.

CSV and table formats print the individual rows. Use `--out` to save a complete JSON snapshot with owner-only file permissions. The program refuses to overwrite an existing snapshot.

## Read Coinbase futures balances {#futures}

```sh
node coinbase-account-balance-api.mts balances --futures-summary --format json
node coinbase-account-balance-api.mts balances --wallets futures --format json
```

These commands call `getFuturesBalanceSummary()` for Coinbase Financial Markets futures. The response appears under `summary.futures` and includes the futures cash balance, buying power, margin and unrealised profit and loss. The program leaves this summary separate from `pricedTotalUsd`, because the futures summary also reports cash held in the Coinbase exchange account and the two sets of data can overlap.

| Data | Option | SDK method |
| --- | --- | --- |
| Advanced Trade accounts and portfolios | Default, or `--wallets accounts` | `getAccounts()` and `getPortfolios()` |
| Coinbase Financial Markets futures summary | `--futures-summary` or `--wallets futures` | `getFuturesBalanceSummary()` |

Use `--wallets all` to read both.

## Record and compare Coinbase balance history {#history}

```sh
node coinbase-account-balance-api.mts balances --out exports/before.json --history exports/history.jsonl
node coinbase-account-balance-api.mts balances --out exports/after.json --history exports/history.jsonl
node coinbase-account-balance-api.mts compare --before exports/before.json --after exports/after.json --format table
node coinbase-account-balance-api.mts history --history exports/history.jsonl --limit 10 --format table
node coinbase-account-balance-api.mts watch --interval 60 --count 10 --history exports/history.jsonl --format table
```

The comparison matches rows by wallet, account UUID and currency, and reports changes in asset quantities. An account missing from one snapshot counts as zero. Apply the same filters to both snapshots. The minimum watch interval is ten seconds; press Ctrl+C to stop.

## Handle failed Coinbase balance requests {#partial}

If any page fails, or a pagination cursor is missing or repeated, the program stops with an error. If you request both accounts and the futures summary and one of them fails, `--allow-partial` returns the other. Partial snapshots have `complete: false`, list errors in `failures` and return exit code 2. The compare command rejects them.

## Frequently asked questions {#faq}

### How do I get my Coinbase account balance through the API?

Call `CBAdvancedTradeClient.getAccounts()` and follow the pagination cursor until `has_next` is false. For each account, add `available_balance.value` and `hold.value`.

### Does this program read Coinbase Exchange or Coinbase App accounts?

It uses `CBAdvancedTradeClient` for Coinbase Advanced Trade. Coinbase Exchange institutional accounts and Coinbase App accounts use separate clients in `coinbase-api`.

### Does reading Coinbase balances require trading permissions?

No. View permission is sufficient.

### Why is a Coinbase asset missing from the output?

Zero balances are hidden by default. Add `--include-zero` or remove the `--portfolio`, `--asset` or `--min-value` filter.

### Why does the calculated total differ from the Coinbase portfolio value?

The program uses the last public USD Spot price and excludes assets without a direct USD market. Coinbase can value assets and positions using different prices and conversion paths.

## Complete Coinbase account balance API program {#complete-program}

<<< @/../examples/coinbase-account-balance-api.ts

## Related guides {#related}

- [Coinbase Positions API](/guides/coinbase-positions-api)
- [Coinbase Trade History API](/guides/coinbase-trade-history-api)
- [Coinbase authentication](/guides/authentication)
- [Crypto portfolio API across 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-portfolio-api.html)
- [Siebly exchange SDKs](https://siebly.com/)
