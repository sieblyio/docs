---
title: "Binance account balance API in Node.js and TypeScript: Spot, Funding, Margin and Futures"
titleTemplate: ":title | Siebly Docs"
description: "Get Binance account balances with the TypeScript SDK. Read Spot, Funding, Margin and Futures wallets, calculate portfolio value, export balances to CSV and compare saved snapshots."
faq:
  - q: "How do I get my Binance account balance with the API?"
    a: "Call getAccountInformation() on MainClient from the binance SDK and read the balances array. Each Spot balance has free and locked amounts. Other wallets use separate SDK methods."
  - q: "Why is my free Binance balance lower than my total balance?"
    a: "Binance locks funds reserved for open orders. The total Spot balance is the free amount plus the locked amount."
  - q: "Can I check Binance balances without enabling trading?"
    a: "Yes. A read-only API key can retrieve balances. Use a strict IP whitelist and the minimum permissions required, and leave trading and withdrawals disabled."
---

# Binance account balance API in Node.js and TypeScript {#binance-account-balance-api}

Read your Binance balances and calculate their value with the [binance](https://www.npmjs.com/package/binance) TypeScript SDK from [Siebly](https://siebly.io/). The [complete program](#complete-program) reads Spot, Funding, Cross Margin, Isolated Margin, USD-M Futures and COIN-M Futures accounts. It exports JSON or CSV and compares two snapshots. It does not place orders, transfer funds or make withdrawals.

## Install the Binance SDK {#install}

Use Node.js 24 or later.

```sh
npm install binance
```

Save the complete program as `binance-account-balance-api.mts`. Set `BINANCE_API_KEY` and `BINANCE_API_SECRET` in your shell or secret manager. Use a read-only key with a strict IP whitelist and only the minimum permissions needed. Keep trading and withdrawals disabled. See the [Binance API key guide](/guides/api-key) for setup.

## Get Binance Spot balances {#spot}

This example prints each non-zero Spot balance:

```ts
import { MainClient } from 'binance';

const client = new MainClient({
  api_key: process.env.BINANCE_API_KEY,
  api_secret: process.env.BINANCE_API_SECRET,
});

const account = await client.getAccountInformation({ omitZeroBalances: true });
for (const balance of account.balances) {
  const free = Number(balance.free);
  const locked = Number(balance.locked);
  console.log(balance.asset, { free, locked, total: free + locked });
}
```

Run the complete program to see the same Spot balances together with Funding balances:

```sh
node binance-account-balance-api.mts balances --format table
node binance-account-balance-api.mts balances --wallets spot --asset BTC --format table
node binance-account-balance-api.mts balances --quote BTC --out exports/spot-funding-btc.csv
node binance-account-balance-api.mts balances --min-value 10 --out exports/balances.csv
```

## Read Binance Funding, Margin and Futures balances {#wallets}

| Wallet | `--wallets` value | SDK method | Net balance |
| --- | --- | --- | --- |
| Spot | `spot` | `MainClient.getAccountInformation()` | Free plus locked |
| Funding | `funding` | `MainClient.getFundingAsset()` | Free, locked, frozen and withdrawing |
| Cross Margin | `cross-margin` | `MainClient.queryCrossMarginAccountDetails()` | Net asset reported by Binance |
| Isolated Margin | `isolated-margin` | `MainClient.getIsolatedMarginAccountInfo()` | Net asset for each side of a trading pair |
| USD-M Futures | `usdm` | `USDMClient.getAccountInformationV3()` | Margin balance, including unrealised profit or loss |
| COIN-M Futures | `coinm` | `CoinMClient.getAccountInformation()` | Margin balance, including unrealised profit or loss |

```sh
node binance-account-balance-api.mts balances --wallets all --format table
node binance-account-balance-api.mts balances --wallets cross-margin,isolated-margin --out exports/margin.csv
node binance-account-balance-api.mts balances --wallets usdm,coinm --format table
node binance-account-balance-api.mts balances --wallets all --allow-partial --out exports/available-wallets.json
```

The program reads the selected wallets one after another. By default it stops if a wallet request fails, so a missing wallet is not mistaken for an empty one. Use `--allow-partial` to keep the wallets that succeeded. The failed wallets are listed in the output, and the program exits with status 2.

This program covers classic Binance accounts. Portfolio Margin accounts use separate endpoints. Earn, staking and other wallets are not included in the detailed balance report.

### How the program values your assets

Balances are valued in USDT unless you set `--quote`. The program uses a direct Binance Spot price or its inverse. If neither exists, it converts through USDT, USDC, BTC, ETH or BNB. An asset without a price stays in the report with an empty value and is excluded from the total. Margin debts and negative futures balances reduce the total. Allocation percentages use the sum of positive holdings as their denominator.

## Get the wallet summary reported by Binance {#summary}

```sh
node binance-account-balance-api.mts summary --format table
node binance-account-balance-api.mts summary --quote USDT --out exports/wallet-summary.json
```

`getWalletBalances()` returns Binance's own valuation of each wallet, including wallets that the detailed report does not cover. Binance values this summary in BTC by default. Add `--quote USDT` to request another valuation asset.

## Compare saved Binance balance snapshots {#compare}

```sh
node binance-account-balance-api.mts balances --wallets spot,funding --out exports/morning.json
node binance-account-balance-api.mts compare --before exports/morning.json --format table
node binance-account-balance-api.mts balances --wallets spot,funding --out exports/evening.json
node binance-account-balance-api.mts compare --before exports/morning.json --after exports/evening.json --out exports/changes.csv
```

Each change includes the difference in quantity and the difference in value. Comparing two saved files does not need an API key. Both snapshots must use the same environment, quote asset and wallets, and neither can be partial. Save unfiltered JSON when you want to compare a snapshot later.

Output files are readable only by your user account on systems that support Unix file permissions. The program refuses to overwrite an existing file.

## Read historical daily account snapshots {#history}

```sh
node binance-account-balance-api.mts history --type SPOT --limit 30 --format table
node binance-account-balance-api.mts history --type MARGIN --limit 7 --out exports/margin-history.csv
node binance-account-balance-api.mts history --type FUTURES --limit 7 --asset USDT --format table
```

Binance stores daily snapshots for the last 30 days. Spot and Margin snapshots report a total in BTC, and Margin also reports the net value after liabilities. Futures snapshots list the wallet balance and margin balance of each asset.

## Test with Binance Demo Trading or public prices {#demo}

```sh
node binance-account-balance-api.mts prices --assets BTC,ETH,SOL --format table
node binance-account-balance-api.mts balances --demo --wallets spot,usdm,coinm --format table
```

The `prices` command needs no API key. For `--demo`, use keys created in Binance Demo Trading. Demo mode in this program supports Spot and both futures markets. See [Binance testing environments](/guides/testing-environments).

## Frequently asked questions {#faq}

### Why is my free Binance balance lower than my total balance?

Binance locks funds reserved for open orders. Add the `free` and `locked` amounts to get the total Spot balance.

### What does Binance error -2015 mean?

The API key, the requesting IP address or the key permissions were not accepted. Check that the key belongs to the selected environment and that your server's outbound IP address is on its whitelist. See [Binance API troubleshooting](/guides/troubleshooting).

### How do I receive Binance balance updates automatically?

Subscribe to [Binance private account streams](/guides/private-streams). Fetch a fresh balance snapshot after connecting, then apply the updates from the stream.

## Complete Binance account balance API program {#complete-program}

<<< @/../examples/binance-account-balance-api.ts

## Related guides {#related}

- [Binance Spot API](/guides/binance-spot-api)
- [Binance Positions API](/guides/binance-positions-api)
- [Read a crypto portfolio across 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-portfolio-api.html)
- [Crypto exchange SDKs from Siebly](https://siebly.com/)
