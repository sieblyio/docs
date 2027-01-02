---
title: "OKX Account Balance API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Get OKX trading and funding account balances with okx-api. Value assets in USDT, export CSV, save balance history and compare snapshots."
faq:
  - q: "How do I get my OKX account balance through the API?"
    a: "Call RestClient.getBalance() for the trading account and RestClient.getBalances() for the funding account."
  - q: "Does reading OKX balances require trading permissions?"
    a: "No. A read-only API key is sufficient for this program."
  - q: "Why is a OKX asset missing from the output?"
    a: "The program hides zero balances by default. Add --include-zero to show them, or remove any --asset or --min-value filter."
  - q: "Can I read OKX demo trading balances?"
    a: "Yes. Add --demo and set the credentials with the OKX_DEMO_ prefix using a key created for the demo account."
  - q: "Why does the calculated total differ from the OKX account equity?"
    a: "The program values cash balances at Spot prices in USDT and excludes assets without a direct USDT Spot market. The exchange calculates account equity in USD and accounts for unrealised profit and loss and other margin adjustments."
---

# OKX Account Balance API in TypeScript and Node.js

Read your OKX account balances with [okx-api](https://www.npmjs.com/package/okx-api), the OKX TypeScript SDK from [Siebly](https://siebly.com/). The complete program combines the trading account and the funding account, values each asset in USDT and saves snapshots for later comparison.

## Install the OKX SDK {#install}

Use Node.js 24 or later.

```sh
npm install okx-api
```

Set `OKX_API_KEY`, `OKX_API_SECRET` and `OKX_API_PASSPHRASE` in your shell or secret manager. Use a read-only API key with a strict IP whitelist and only the minimum permissions needed. Keep trading and withdrawals disabled. See the [OKX API key guide](/guides/api-key) for setup.

## Get OKX trading account balances {#trading}

```ts
import { RestClient } from 'okx-api';

const client = new RestClient({
  apiKey: process.env.OKX_API_KEY,
  apiSecret: process.env.OKX_API_SECRET,
  apiPass: process.env.OKX_API_PASSPHRASE,
});

const accounts = await client.getBalance();
for (const account of accounts) {
  for (const coin of account.details) {
    console.log(coin.ccy, coin.cashBal, coin.availBal, coin.frozenBal);
  }
}
```

The cashBal field is the currency balance in the trading account. Details also include frozenBal, liabilities and unrealised profit and loss. The complete program keeps the account-level equity and margin values in summary.

## Get OKX funding account balances {#funding}

```ts
import { RestClient } from 'okx-api';

const client = new RestClient({
  apiKey: process.env.OKX_API_KEY,
  apiSecret: process.env.OKX_API_SECRET,
  apiPass: process.env.OKX_API_PASSPHRASE,
});

const balances = await client.getBalances();
for (const coin of balances) {
  console.log(coin.ccy, {
    balance: coin.bal,
    available: coin.availBal,
    frozen: coin.frozenBal,
  });
}
```

| Wallet | `--wallets` value | SDK method | Balance field |
| --- | --- | --- | --- |
| Trading | `trading` | `getBalance()` | `cashBal` |
| Funding | `funding` | `getBalances()` | `bal` |

## Export and value OKX balances {#export}

Save the [complete program](#complete-program) as `okx-account-balance-api.mts` and run:

```sh
node okx-account-balance-api.mts balances --format table
node okx-account-balance-api.mts balances --wallets trading --asset BTC --format table
node okx-account-balance-api.mts balances --wallets funding --format csv > okx-funding.csv
node okx-account-balance-api.mts balances --min-value 10 --out exports/okx-balances.json
```

The default request reads both wallets. To combine selected wallets, pass a comma-separated list, for example `--wallets trading,funding`.

The program requests all OKX Spot tickers once and values assets against USDT. USDT itself has a value of 1. Assets without a direct USDT Spot market are listed in `unpricedAssets` and excluded from `pricedTotalUsdt`. Negative balances, such as borrowed currencies, remain negative. Borrowed amounts and unrealised profit and loss are reported separately and are not subtracted from or added to the cash balance again.

`--min-value` retains balances whose absolute value is at least the specified USDT amount, and therefore excludes unpriced assets. Totals apply to the filtered rows. The account summary always describes the whole trading account when that wallet was successfully requested.

JSON output contains the complete snapshot. CSV and table output contain one row per asset and wallet. Use `--out` to save a JSON snapshot regardless of the displayed format. The program creates this file with permissions readable and writable only by its owner and refuses to overwrite an existing file.

## Record and compare OKX balance history {#history}

```sh
node okx-account-balance-api.mts balances --out exports/before.json --history exports/history.jsonl
node okx-account-balance-api.mts balances --out exports/after.json --history exports/history.jsonl
node okx-account-balance-api.mts compare --before exports/before.json --after exports/after.json --format table
node okx-account-balance-api.mts history --history exports/history.jsonl --limit 10 --format table
```

The comparison reports changes in asset quantities for each wallet. An asset absent from one snapshot is treated as zero, so use the same filters for both snapshots. Use the same wallets and environment as well; the program rejects snapshots from different environments.

To record a series of snapshots:

```sh
node okx-account-balance-api.mts watch --interval 60 --count 10 --history exports/history.jsonl --format table
```

The minimum interval is ten seconds. Press Ctrl+C to stop monitoring.

## Handle unavailable wallets {#partial}

By default, a failed request stops the program with an error. Add `--allow-partial` to return the available data. Partial snapshots have `complete: false`, list the failed requests in `failures` and cause exit code 2. The compare command rejects partial snapshots.

## Read OKX demo account balances {#demo}

```sh
node okx-account-balance-api.mts balances --demo --format table
```

Demo mode reads `OKX_DEMO_API_KEY`, `OKX_DEMO_API_SECRET` and `OKX_DEMO_API_PASSPHRASE`. Apply the same read-only permissions and strict IP whitelist to demo keys.

## Frequently asked questions {#faq}

### How do I get my OKX account balance through the API?

Call RestClient.getBalance() for the trading account and RestClient.getBalances() for the funding account.

### Does reading OKX balances require trading permissions?

No. A read-only API key is sufficient for this program.

### Why is a OKX asset missing from the output?

The program hides zero balances by default. Add --include-zero to show them, or remove any --asset or --min-value filter.

### Can I read OKX demo trading balances?

Yes. Add --demo and set the credentials with the OKX_DEMO_ prefix using a key created for the demo account.

### Why does the calculated total differ from the OKX account equity?

The program values cash balances at Spot prices in USDT and excludes assets without a direct USDT Spot market. The exchange calculates account equity in USD and accounts for unrealised profit and loss and other margin adjustments.

## Complete OKX account balance API program {#complete-program}

<<< @/../examples/okx-account-balance-api.ts

## Related guides {#related}

- [OKX Positions API](/guides/okx-positions-api)
- [OKX Trade History API](/guides/okx-trade-history-api)
- [OKX authentication](/guides/authentication)
- [Crypto portfolio API across 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-portfolio-api.html)
- [Siebly exchange SDKs](https://siebly.com/)
