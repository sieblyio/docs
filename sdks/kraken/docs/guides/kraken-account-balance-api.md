---
title: "Kraken Account Balance API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Get Kraken Spot, staked and Futures balances with @siebly/kraken-api. Convert Kraken asset codes, value holdings in USD, export CSV and compare balance snapshots."
---

# Kraken Account Balance API in TypeScript and Node.js

Read Kraken Spot and Futures balances with [@siebly/kraken-api](https://www.npmjs.com/package/@siebly/kraken-api), the Kraken TypeScript SDK from [Siebly](https://siebly.io/). The [complete program](#complete-program) converts Kraken asset codes to common tickers, values holdings in USD and records snapshots.

## Install the Kraken SDK {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/kraken-api
```

Set `KRAKEN_API_KEY` and `KRAKEN_API_SECRET` for Spot. Set `KRAKEN_FUTURES_API_KEY` and `KRAKEN_FUTURES_API_SECRET` only if you also want Futures balances; Kraken uses separate keys for Futures.

Use read-only keys with a strict IP whitelist and the minimum permissions needed to query funds and account data. Keep trading and withdrawals disabled. See the [Kraken API key guide](/guides/api-key).

## Get Kraken Spot balances {#spot}

Save this as `kraken-balances.mts` and run `node kraken-balances.mts`.

```ts
import { SpotClient } from '@siebly/kraken-api';

const client = new SpotClient({
  apiKey: process.env.KRAKEN_API_KEY,
  apiSecret: process.env.KRAKEN_API_SECRET,
});

const response = await client.getExtendedBalance();
if (response.error.length) throw new Error(response.error.join(', '));

for (const [asset, entry] of Object.entries(response.result)) {
  const balance = Number(entry.balance);
  const held = Number(entry.hold_trade);
  const available = balance + Number(entry.credit) - Number(entry.credit_used) - held;
  if (balance !== 0 || held !== 0) console.log(asset, { balance, held, available });
}
```

`getExtendedBalance()` returns the balance and the amount held for open orders (`hold_trade`). `getAccountBalance()` returns a simpler mapping of asset codes to cash balances. `getTradeBalance()` returns account equity and margin values, in USD by default.

## Get Kraken Futures balances {#futures}

Save this as `kraken-futures-balances.mts` and run `node kraken-futures-balances.mts`.

```ts
import { DerivativesClient } from '@siebly/kraken-api';

const client = new DerivativesClient({
  apiKey: process.env.KRAKEN_FUTURES_API_KEY,
  apiSecret: process.env.KRAKEN_FUTURES_API_SECRET,
});

const { accounts } = await client.getAccounts();
for (const [name, account] of Object.entries(accounts)) {
  if (!account) continue;
  if (account.type === 'multiCollateralMarginAccount') {
    console.log(name, account.currencies);
    console.log('Portfolio value in USD:', account.portfolioValue);
  } else {
    console.log(name, account.balances);
  }
}
```

| Wallet | `--wallets` value | SDK method |
| --- | --- | --- |
| Spot, including staked and Earn balances | `spot` | `SpotClient.getExtendedBalance()` and `getTradeBalance()` |
| Futures cash, single-collateral and multi-collateral wallets | `futures` | `DerivativesClient.getAccounts()` |

## Export and value Kraken balances {#export}

Save the [complete program](#complete-program) as `kraken-account-balance-api.mts` and run:

```sh
node kraken-account-balance-api.mts balances --format table
node kraken-account-balance-api.mts balances --wallets spot --asset BTC --format table
node kraken-account-balance-api.mts balances --wallets all --format csv > kraken-balances.csv
node kraken-account-balance-api.mts balances --min-value 10 --out exports/kraken-balances.json
```

Without `--wallets`, the program reads Spot. It also reads Futures when either Futures credential is set. Use `--wallets spot` to read only Spot, or `--wallets futures` to read only Futures.

The program looks up asset codes with `getAssetInfo()`. For example, `XXBT` and `XBT` become `BTC`, and `ZUSD` becomes `USD`. Spot balances ending in `.S`, `.M`, `.F`, `.B` or `.P` are valued using the underlying asset and remain separate rows. Their `available` value is recorded as zero because they are held in staking or Earn products. The original code remains in `exchangeAsset`.

Prices come from Kraken's public USD Spot markets. Assets without a direct USD price are listed in `unpricedAssets` and excluded from `pricedTotalUsd`. Negative balances remain negative. Zero balances are hidden unless you add `--include-zero`.

The JSON `summary` contains the exchange-reported Spot equity and margin figures and the Futures wallet summaries. These are not added to the calculated total. The Futures cash and margin calculations can differ from Spot valuations because they include unrealised profit and loss and collateral adjustments.

Use `--out` to save JSON with owner-only file permissions. Existing files are not overwritten. `--min-value` filters rows by absolute USD value and excludes unpriced assets.

## Record and compare Kraken balance history {#history}

```sh
node kraken-account-balance-api.mts balances --out exports/before.json --history exports/history.jsonl
node kraken-account-balance-api.mts balances --out exports/after.json --history exports/history.jsonl
node kraken-account-balance-api.mts compare --before exports/before.json --after exports/after.json --format table
node kraken-account-balance-api.mts history --history exports/history.jsonl --limit 10 --format table
node kraken-account-balance-api.mts watch --interval 60 --count 10 --history exports/history.jsonl --format table
```

Comparisons match the wallet, original asset code or Futures wallet, and currency. They report quantity changes, treating a missing row as zero, so use the same wallets and filters for both snapshots. The minimum monitoring interval is ten seconds. Press Ctrl+C to stop.

## Handle unavailable Kraken wallets {#partial}

The program sends private Spot requests in sequence to preserve nonce order. Kraken errors return in the `error` array, and the program throws if that array is not empty. By default, any failed request stops the program. Add `--allow-partial` to return data from the remaining wallet. Partial snapshots have `complete: false` and exit code 2, and cannot be used with `compare`.

## Frequently asked questions {#faq}

### How do I get my Kraken account balance through the API?

Call `SpotClient.getAccountBalance()` for cash balances or `SpotClient.getExtendedBalance()` to include amounts held for orders. For Futures, call `DerivativesClient.getAccounts()`.

### Can the same Kraken API key read Spot and Futures balances?

The SDK uses separate Spot and Futures clients. Create a separate read-only key for each product and set the corresponding environment variables.

### Why does Kraken return XXBT instead of BTC?

Kraken uses legacy asset codes for some currencies. The complete program maps these codes through the asset directory and converts Bitcoin and Dogecoin aliases to BTC and DOGE.

### Can I use Kraken demo or testnet balances?

No. Kraken retired its Futures demo environment on 14 July 2026, and Kraken Spot has no testnet.

### Why does the calculated total differ from Kraken's portfolio value?

The calculated total multiplies cash balances by the last Kraken USD Spot price. It excludes unpriced assets and does not separately add Futures unrealised profit and loss.

## Complete Kraken account balance API program {#complete-program}

<<< @/../examples/kraken-account-balance-api.ts

## Kraken staking and Earn {#kraken-staking-api}

To read staking allocations, unbonding amounts and rewards, see the [Kraken Staking API guide](/guides/kraken-staking-api).

## Related guides {#related}

- [Kraken Positions API](/guides/kraken-positions-api)
- [Kraken Trade History API](/guides/kraken-trade-history-api)
- [Kraken authentication](/guides/authentication)
- [Crypto portfolio API across 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-portfolio-api.html)
- [Siebly exchange SDKs](https://siebly.com/)
