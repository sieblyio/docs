---
title: "KuCoin Account Balance API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Get KuCoin funding, trading, cross margin and futures balances with kucoin-api. Value assets in USDT, export CSV, save balance history and compare snapshots."
---

# KuCoin Account Balance API in TypeScript and Node.js

Read KuCoin balances with [kucoin-api](https://www.npmjs.com/package/kucoin-api), the KuCoin TypeScript SDK from [Siebly](https://siebly.io/). The [complete program](#complete-program) reads Funding and Trading accounts by default and can include Cross Margin and Futures balances.

## Install the KuCoin SDK {#install}

Use Node.js 24 or later.

```sh
npm install kucoin-api
```

Set `KUCOIN_API_KEY`, `KUCOIN_API_SECRET` and `KUCOIN_API_PASSPHRASE`. Use a read-only key with a strict IP whitelist and only the minimum permissions needed, such as General access. Keep trading and withdrawals disabled. See [KuCoin authentication](/guides/authentication).

The SDK uses KuCoin's global site by default. If the key belongs to another KuCoin site, set `KUCOIN_API_REGION` to `EU` or `AU` to match that account.

## Get KuCoin funding and trading balances {#accounts}

Save this as `kucoin-balances.mts` and run `node kucoin-balances.mts`.

```ts
import { SpotClient } from 'kucoin-api';

const client = new SpotClient({
  apiKey: process.env.KUCOIN_API_KEY,
  apiSecret: process.env.KUCOIN_API_SECRET,
  apiPassphrase: process.env.KUCOIN_API_PASSPHRASE,
});

const response = await client.getBalances();
if (response.code !== '200000') throw new Error('KuCoin error: ' + response.code);
for (const account of response.data) {
  if (Number(account.balance) !== 0) {
    console.log(account.currency, account.type, {
      balance: account.balance,
      available: account.available,
      held: account.holds,
    });
  }
}
```

KuCoin returns `main` for Funding accounts and `trade` or `trade_hf` for Trading accounts. The `balance` field includes held funds, while `available` is the amount currently available.

## Get KuCoin cross margin and futures balances {#margin-futures}

Save this as `kucoin-margin-futures.mts` and run `node kucoin-margin-futures.mts`.

```ts
import { SpotClient, FuturesClient } from 'kucoin-api';

const credentials = {
  apiKey: process.env.KUCOIN_API_KEY,
  apiSecret: process.env.KUCOIN_API_SECRET,
  apiPassphrase: process.env.KUCOIN_API_PASSPHRASE,
};

const margin = await new SpotClient(credentials).getMarginBalance({
  quoteCurrency: 'USDT',
  queryType: 'MARGIN',
});
for (const account of margin.data.accounts) {
  console.log(account.currency, { total: account.total, liability: account.liability });
}

const futures = await new FuturesClient(credentials).getBalance({ currency: 'USDT' });
console.log(futures.data);
```

| Account | `--wallets` value | SDK method | Calculated balance |
| --- | --- | --- | --- |
| Funding | `funding` | `SpotClient.getBalances()` | `balance` for `main` |
| Trading | `trading` | `SpotClient.getBalances()` | `balance` for `trade` and `trade_hf` |
| Cross Margin | `margin` | `SpotClient.getMarginBalance()` | `total` minus `liability` |
| Futures | `futures` | `FuturesClient.getBalance()` | `marginBalance` |

## Export and value KuCoin balances {#export}

Save the [complete program](#complete-program) as `kucoin-account-balance-api.mts` and run:

```sh
node kucoin-account-balance-api.mts balances --format table
node kucoin-account-balance-api.mts balances --wallets funding --asset BTC --format table
node kucoin-account-balance-api.mts balances --wallets all --format csv > kucoin-balances.csv
node kucoin-account-balance-api.mts balances --min-value 10 --out exports/kucoin-balances.json
```

The default request reads Funding and Trading accounts with one call to `getBalances()`. Select `margin` or `futures` explicitly, or use `--wallets all`, to include those accounts. The program takes margin balances only from the Cross Margin endpoint, avoiding duplicate rows if the account list also contains margin entries. Isolated Margin and Unified Trading Account balances are outside this program's scope.

Futures defaults to the USDT settlement account. To read other settlement currencies, set a comma-separated list before running the program:

```sh
KUCOIN_FUTURES_CURRENCIES=USDT,BTC node kucoin-account-balance-api.mts balances --wallets futures --format table
```

The program converts between `BTC` and KuCoin's `XBT` code. It values assets using public KuCoin Spot prices in USDT. USDT has a value of 1. Assets without a direct USDT market are listed in `unpricedAssets` and excluded from `pricedTotalUsdt`.

Cross Margin balances are net of liabilities, and `borrowed` shows the liability separately. Futures unrealised profit and loss and account equity appear in `summary.futures`; they are not added to the Futures margin balance. Zero balances are hidden unless you add `--include-zero`.

`--min-value` keeps rows whose absolute value is at least the specified USDT amount. Totals reflect the applied filters. `--out` saves a JSON snapshot with owner-only permissions and refuses to overwrite an existing file.

## Record and compare KuCoin balance history {#history}

```sh
node kucoin-account-balance-api.mts balances --out exports/before.json --history exports/history.jsonl
node kucoin-account-balance-api.mts balances --out exports/after.json --history exports/history.jsonl
node kucoin-account-balance-api.mts compare --before exports/before.json --after exports/after.json --format table
node kucoin-account-balance-api.mts history --history exports/history.jsonl --limit 10 --format table
node kucoin-account-balance-api.mts watch --interval 60 --count 10 --history exports/history.jsonl --format table
```

Comparisons match rows by wallet, account and currency and report quantity changes. Use the same wallets and filters for both snapshots. The program rejects snapshots from different KuCoin sites. The minimum monitoring interval is ten seconds; press Ctrl+C to stop.

## Handle unavailable KuCoin accounts {#partial}

By default, a failed request stops the program. Add `--allow-partial` to return data from the other accounts. Partial snapshots have `complete: false`, list errors in `failures` and return exit code 2. The compare command rejects partial snapshots.

## Frequently asked questions {#faq}

### How do I get my KuCoin account balance through the API?

Call `SpotClient.getBalances()` for Funding and Trading accounts. Use `getMarginBalance()` for Cross Margin and `FuturesClient.getBalance()` for Futures.

### Does reading KuCoin balances require trading permissions?

No. A key with General permission can read account balances.

### Why is a KuCoin asset missing from the output?

Zero balances are hidden by default. Add `--include-zero`, select the relevant wallet or remove the `--asset` or `--min-value` filter.

### Why does the calculated total differ from my KuCoin account value?

The total uses KuCoin USDT Spot prices and excludes unpriced assets and accounts that were not selected. KuCoin's account overview can also include Isolated Margin, Earn and other holdings.

## Complete KuCoin account balance API program {#complete-program}

<<< @/../examples/kucoin-account-balance-api.ts

## Related guides {#related}

- [KuCoin Positions API](/guides/kucoin-positions-api)
- [KuCoin Trade History API](/guides/kucoin-trade-history-api)
- [KuCoin authentication](/guides/authentication)
- [Crypto portfolio API across 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-portfolio-api.html)
- [Siebly exchange SDKs](https://siebly.com/)
