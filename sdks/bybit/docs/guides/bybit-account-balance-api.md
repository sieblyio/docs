---
title: "Bybit Account Balance API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Get Bybit Unified Trading and Funding Account balances with bybit-api. Value assets in USDT, export CSV, save balance history and compare snapshots."
faq:
  - q: "How do I get my Bybit account balance through the API?"
    a: "Call RestClientV5.getWalletBalance() with accountType UNIFIED for the Unified Trading Account. Call getAllCoinsBalance() with accountType FUND for the Funding Account."
  - q: "Does reading Bybit balances require trading permissions?"
    a: "No. A read-only API key is sufficient for this program."
  - q: "Why is a Bybit asset missing from the output?"
    a: "The program hides zero balances by default. Add --include-zero to show them, or remove any --asset or --min-value filter."
  - q: "Can I read Bybit demo trading balances?"
    a: "Yes. Add --demo and set the credentials with the BYBIT_DEMO_ prefix using a key created for the demo account."
  - q: "Why does the calculated total differ from the Bybit account equity?"
    a: "The program values cash balances at Spot prices in USDT and excludes assets without a direct USDT Spot market. The exchange calculates account equity in USD and accounts for unrealised profit and loss and other margin adjustments."
---

# Bybit Account Balance API in TypeScript and Node.js

Read your Bybit account balances with [bybit-api](https://www.npmjs.com/package/bybit-api), the Bybit TypeScript SDK from [Siebly](https://siebly.io/). The complete program combines the Unified Trading Account and the Funding Account, values each asset in USDT and saves snapshots for later comparison.

## Install the Bybit SDK {#install}

Use Node.js 24 or later.

```sh
npm install bybit-api
```

Set `BYBIT_API_KEY` and `BYBIT_API_SECRET` in your shell or secret manager. Use a read-only API key with a strict IP whitelist and only the minimum permissions needed. Keep trading and withdrawals disabled. See the [Bybit API key guide](/guides/api-key) for setup.

## Get Bybit Unified Trading Account balances {#unified}

```ts
import { RestClientV5 } from 'bybit-api';

const client = new RestClientV5({
  key: process.env.BYBIT_API_KEY,
  secret: process.env.BYBIT_API_SECRET,
  throwExceptions: true,
});

const response = await client.getWalletBalance({ accountType: 'UNIFIED' });
for (const account of response.result.list) {
  for (const coin of account.coin) {
    console.log(coin.coin, coin.walletBalance, coin.equity);
  }
}
```

The walletBalance field is the coin balance. The equity field also reflects unrealised profit and loss. The complete program keeps the account-level equity, available balance and margin values in summary.

## Get Bybit funding account balances {#funding}

```ts
import { RestClientV5 } from 'bybit-api';

const client = new RestClientV5({
  key: process.env.BYBIT_API_KEY,
  secret: process.env.BYBIT_API_SECRET,
  throwExceptions: true,
});

const response = await client.getAllCoinsBalance({ accountType: 'FUND' });
for (const coin of response.result.balance) {
  console.log(coin.coin, {
    balance: coin.walletBalance,
    transferable: coin.transferBalance,
  });
}
```

| Wallet | `--wallets` value | SDK method | Balance field |
| --- | --- | --- | --- |
| Unified Trading Account | `unified` | `getWalletBalance()` | `walletBalance` |
| Funding | `funding` | `getAllCoinsBalance()` | `walletBalance` |

## Export and value Bybit balances {#export}

Save the [complete program](#complete-program) as `bybit-account-balance-api.mts` and run:

```sh
node bybit-account-balance-api.mts balances --format table
node bybit-account-balance-api.mts balances --wallets unified --asset BTC --format table
node bybit-account-balance-api.mts balances --wallets funding --format csv > bybit-funding.csv
node bybit-account-balance-api.mts balances --min-value 10 --out exports/bybit-balances.json
```

The default request reads both wallets. To combine selected wallets, pass a comma-separated list, for example `--wallets unified,funding`.

The program requests all Bybit Spot tickers once and values assets against USDT. USDT itself has a value of 1. Assets without a direct USDT Spot market are listed in `unpricedAssets` and excluded from `pricedTotalUsdt`. Negative balances, such as borrowed currencies, remain negative. Borrowed amounts and unrealised profit and loss are reported separately and are not subtracted from or added to the cash balance again.

`--min-value` retains balances whose absolute value is at least the specified USDT amount, and therefore excludes unpriced assets. Totals apply to the filtered rows. The account summary always describes the whole Unified Trading Account when that wallet was successfully requested.

JSON output contains the complete snapshot. CSV and table output contain one row per asset and wallet. Use `--out` to save a JSON snapshot regardless of the displayed format. The program creates this file with permissions readable and writable only by its owner and refuses to overwrite an existing file.

## Record and compare Bybit balance history {#history}

```sh
node bybit-account-balance-api.mts balances --out exports/before.json --history exports/history.jsonl
node bybit-account-balance-api.mts balances --out exports/after.json --history exports/history.jsonl
node bybit-account-balance-api.mts compare --before exports/before.json --after exports/after.json --format table
node bybit-account-balance-api.mts history --history exports/history.jsonl --limit 10 --format table
```

The comparison reports changes in asset quantities for each wallet. An asset absent from one snapshot is treated as zero, so use the same filters for both snapshots. Use the same wallets and environment as well; the program rejects snapshots from different environments.

To record a series of snapshots:

```sh
node bybit-account-balance-api.mts watch --interval 60 --count 10 --history exports/history.jsonl --format table
```

The minimum interval is ten seconds. Press Ctrl+C to stop monitoring.

## Handle unavailable wallets {#partial}

By default, a failed request stops the program with an error. Add `--allow-partial` to return the available data. Partial snapshots have `complete: false`, list the failed requests in `failures` and cause exit code 2. The compare command rejects partial snapshots.

## Read Bybit demo account balances {#demo}

```sh
node bybit-account-balance-api.mts balances --demo --format table
```

Demo mode reads `BYBIT_DEMO_API_KEY` and `BYBIT_DEMO_API_SECRET`. Apply the same read-only permissions and strict IP whitelist to demo keys.

## Frequently asked questions {#faq}

### How do I get my Bybit account balance through the API?

Call RestClientV5.getWalletBalance() with accountType UNIFIED for the Unified Trading Account. Call getAllCoinsBalance() with accountType FUND for the Funding Account.

### Does reading Bybit balances require trading permissions?

No. A read-only API key is sufficient for this program.

### Why is a Bybit asset missing from the output?

The program hides zero balances by default. Add --include-zero to show them, or remove any --asset or --min-value filter.

### Can I read Bybit demo trading balances?

Yes. Add --demo and set the credentials with the BYBIT_DEMO_ prefix using a key created for the demo account.

### Why does the calculated total differ from the Bybit account equity?

The program values cash balances at Spot prices in USDT and excludes assets without a direct USDT Spot market. The exchange calculates account equity in USD and accounts for unrealised profit and loss and other margin adjustments.

## Complete Bybit account balance API program {#complete-program}

<<< @/../examples/bybit-account-balance-api.ts

## Bybit deposits and withdrawals {#bybit-deposits-withdrawals-api}

To get deposit addresses, check networks and export incoming and outgoing transfers, see the [Bybit Deposits and Withdrawals API guide](/guides/bybit-deposits-withdrawals-api).

## Related guides {#related}

- [Bybit Positions API](/guides/bybit-positions-api)
- [Bybit Trade History API](/guides/bybit-trade-history-api)
- [Bybit authentication](/guides/authentication)
- [Crypto portfolio API across 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-portfolio-api.html)
- [Siebly exchange SDKs](https://siebly.com/)
