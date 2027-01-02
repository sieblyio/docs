---
title: "Bitget Account Balance API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Get Bitget unified, Classic Spot, funding and Futures account balances with bitget-api. Value assets in USDT, export CSV and compare balance snapshots."
---

# Bitget Account Balance API in TypeScript and Node.js

[bitget-api](https://www.npmjs.com/package/bitget-api), the Bitget TypeScript SDK from [Siebly](https://siebly.io/), reads Unified Trading Account (UTA) balances through `RestClientV3` and Classic account balances through `RestClientV2`. The [complete program](#complete-program) supports both account types and exports balances to JSON or CSV.

## Install the Bitget SDK {#install}

Use Node.js 24 or later.

```sh
npm install bitget-api
```

Set `BITGET_API_KEY`, `BITGET_API_SECRET` and `BITGET_API_PASSPHRASE` on your server. Restrict the API key with a strict IP whitelist and grant only the minimum read permissions needed. Keep trading and withdrawals disabled. See the [Bitget API key guide](/guides/api-key).

## Get Bitget unified account balances {#unified}

Save this as `bitget-unified-balances.mts` and run `node bitget-unified-balances.mts`.

```ts
import { RestClientV3 } from 'bitget-api';

const client = new RestClientV3({
  apiKey: process.env.BITGET_API_KEY,
  apiSecret: process.env.BITGET_API_SECRET,
  apiPass: process.env.BITGET_API_PASSPHRASE,
});

const unified = await client.getBalances();
if (unified.code !== '00000') throw new Error(unified.msg);
console.log('USDT equity:', unified.data.usdtEquity);
for (const asset of unified.data.assets) {
  console.log(asset.coin, {
    equity: asset.equity,
    available: asset.available,
    locked: asset.locked,
    debt: asset.debt,
  });
}

const funding = await client.getFundingAssets();
if (funding.code !== '00000') throw new Error(funding.msg);
console.log(funding.data);
```

The unified trading balance and the Funding account are separate requests.

## Get Bitget Classic Spot and Futures balances {#classic}

Save this as `bitget-classic-balances.mts` and run `node bitget-classic-balances.mts`.

```ts
import { RestClientV2 } from 'bitget-api';

const client = new RestClientV2({
  apiKey: process.env.BITGET_API_KEY,
  apiSecret: process.env.BITGET_API_SECRET,
  apiPass: process.env.BITGET_API_PASSPHRASE,
});

const spot = await client.getSpotAccountAssets();
if (spot.code !== '00000') throw new Error(spot.msg);
for (const asset of spot.data) {
  const total = Number(asset.available) + Number(asset.frozen) + Number(asset.locked);
  if (total !== 0) console.log(asset.coin, total);
}

const futures = await client.getFuturesAccountAssets({ productType: 'USDT-FUTURES' });
if (futures.code !== '00000') throw new Error(futures.msg);
for (const account of futures.data) {
  console.log(account.marginCoin, {
    equity: account.accountEquity,
    available: account.available,
    unrealisedPnl: account.unrealizedPL,
  });
}
```

## Export and value Bitget balances {#export}

Save the [complete program](#complete-program) as `bitget-account-balance-api.mts`. It uses UTA by default.

```sh
node bitget-account-balance-api.mts balances --format table
node bitget-account-balance-api.mts balances --wallets funding --format csv > bitget-funding.csv
node bitget-account-balance-api.mts balances --asset BTC --min-value 10 --out exports/bitget-balances.json
```

For a Classic account, set `BITGET_ACCOUNT_MODE=classic`:

```sh
BITGET_ACCOUNT_MODE=classic node bitget-account-balance-api.mts balances --wallets all --format table
BITGET_ACCOUNT_MODE=classic BITGET_FUTURES_PRODUCTS=USDT-FUTURES,COIN-FUTURES node bitget-account-balance-api.mts balances --wallets futures --format table
```

| Account mode | `--wallets` value | SDK method | Calculated balance |
| --- | --- | --- | --- |
| UTA | `unified` | `RestClientV3.getBalances()` | `equity` |
| UTA | `funding` | `RestClientV3.getFundingAssets()` | `balance` |
| Classic | `spot` | `RestClientV2.getSpotAccountAssets()` | `available` plus `frozen` plus `locked` |
| Classic | `funding` | `RestClientV2.getFundingAssets()` | `available` plus `frozen` |
| Classic | `futures` | `RestClientV2.getFuturesAccountAssets()` | `accountEquity` |

By default, UTA reads the unified trading and Funding accounts. Classic reads Spot and Funding; `--wallets all` adds Futures. Selecting a wallet from the other account mode produces an error before any request is sent. Classic Futures defaults to `USDT-FUTURES` and also supports `COIN-FUTURES` and `USDC-FUTURES`.

Unified equity and Classic Futures equity include unrealised profit and loss, so the program stores unrealised amounts in `summary` without adding them again. If your Classic account uses union asset mode, currencies can serve as shared collateral across Futures products; check `summary.futures` for each product's `assetMode` before combining multiple Futures products.

The program values assets at Bitget Spot prices in USDT and values USDT at 1. Assets without a direct USDT market appear in `unpricedAssets` and are excluded from `pricedTotalUsdt`. Add `--include-zero` to show zero balances. `--min-value` filters rows by absolute USDT value and changes the displayed totals accordingly.

## Read Bitget demo account balances {#demo}

Set `BITGET_DEMO_TRADING=true` and use credentials created for demo trading. Public price requests also use the demo configuration.

```sh
BITGET_DEMO_TRADING=true node bitget-account-balance-api.mts balances --format table
BITGET_DEMO_TRADING=true BITGET_ACCOUNT_MODE=classic node bitget-account-balance-api.mts balances --wallets futures --format table
```

Classic demo Futures defaults to `SUSDT-FUTURES`. Other demo products are `SCOIN-FUTURES` and `SUSDC-FUTURES`. See [Bitget testing environments](/guides/testing-environments#demo-trading).

## Save and compare Bitget balance snapshots {#history}

```sh
node bitget-account-balance-api.mts balances --out exports/before.json --history exports/history.jsonl
node bitget-account-balance-api.mts balances --out exports/after.json --history exports/history.jsonl
node bitget-account-balance-api.mts compare --before exports/before.json --after exports/after.json --format table
node bitget-account-balance-api.mts history --history exports/history.jsonl --limit 10 --format table
node bitget-account-balance-api.mts watch --interval 60 --count 10 --history exports/history.jsonl --format table
```

`--out` creates an owner-only JSON file and refuses to overwrite an existing one. Comparisons use matching wallets, accounts and currencies to calculate quantity changes. Apply the same filters to both snapshots. The program refuses to compare snapshots from different account modes or between live and demo trading.

Monitoring accepts an interval of ten seconds or more. Stop it with Ctrl+C.

## Handle a failed Bitget balance request {#partial}

By default, a failed request stops the program. Add `--allow-partial` to return the other wallets. The resulting snapshot has `complete: false`, includes the errors in `failures`, and the program exits with code 2. Partial snapshots are excluded from comparisons.

## Frequently asked questions {#faq}

### How do I get my Bitget account balance through the API?

For UTA, call `RestClientV3.getBalances()`. For Classic accounts, call `RestClientV2.getSpotAccountAssets()` or `RestClientV2.getFuturesAccountAssets()`.

### Why is my Bitget Funding balance separate from my trading balance?

Bitget exposes Funding assets through `getFundingAssets()` on both V2 and V3 clients. The complete program queries it alongside the selected trading accounts.

### Why does the exported total differ from the Bitget app?

The total excludes unpriced assets, filtered rows and unselected wallets. Earn and other products are outside the program's scope, and Bitget can use different conversion prices for its own account overview.

## Complete Bitget account balance API program {#complete-program}

<<< @/../examples/bitget-account-balance-api.ts

## Related guides {#related}

- [Bitget Positions API](/guides/bitget-positions-api)
- [Bitget Trade History API](/guides/bitget-trade-history-api)
- [Bitget authentication](/guides/authentication)
- [Crypto portfolio API across 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-portfolio-api.html)
- [Siebly exchange SDKs](https://siebly.com/)
