---
title: "Gate.io Account Balance API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Get Gate.io Spot, isolated margin, funding, Futures and unified account balances with gateio-api. Value assets in USDT and export balance history."
---

# Gate.io Account Balance API in TypeScript and Node.js

Use [gateio-api](https://www.npmjs.com/package/gateio-api) from [Siebly](https://siebly.io/) to read available and locked Gate.io balances. The [complete program](#complete-program) values each asset in USDT, exports CSV and compares saved snapshots.

## Install the Gate.io SDK {#install}

Use Node.js 24 or later.

```sh
npm install gateio-api
```

Set `GATEIO_API_KEY` and `GATEIO_API_SECRET` on your server. Use a strict IP whitelist and grant only the minimum read permissions for the accounts you query. Leave trading and withdrawal permissions disabled. See the [Gate.io API key guide](/guides/api-key).

For TestNet, set `GATEIO_USE_TESTNET=true` and use TestNet credentials. Both private balances and public prices then come from TestNet. Some account types are available only on the live exchange; see [Gate.io testing environments](/guides/testing-environments).

## Get available and locked Gate.io Spot balances {#spot}

Save this file as `gateio-spot-balances.mts` and run `node gateio-spot-balances.mts`.

```ts
import { RestClient, type SpotAccount } from 'gateio-api';

const client = new RestClient({
  apiKey: process.env.GATEIO_API_KEY,
  apiSecret: process.env.GATEIO_API_SECRET,
});

const accounts: SpotAccount[] = await client.getSpotAccounts();
for (const account of accounts) {
  const available = Number(account.available);
  const locked = Number(account.locked);
  if (available + locked !== 0) {
    console.log(account.currency, { available, locked, total: available + locked });
  }
}
```

Pass `{ currency: 'BTC' }` to `getSpotAccounts()` to read a single currency.

## Get Gate.io Futures balances {#futures}

```ts
import { RestClient } from 'gateio-api';

const client = new RestClient({
  apiKey: process.env.GATEIO_API_KEY,
  apiSecret: process.env.GATEIO_API_SECRET,
});

const futures = await client.getFuturesAccount({ settle: 'usdt' });
console.log({
  currency: futures.currency,
  total: futures.total,
  available: futures.available,
  unrealisedPnl: futures.unrealised_pnl,
});
```

## Get a Gate.io unified account balance {#unified}

Save the following as `gateio-unified-balances.mts` and run `node gateio-unified-balances.mts`.

```ts
import { RestClient } from 'gateio-api';

const client = new RestClient({
  apiKey: process.env.GATEIO_API_KEY,
  apiSecret: process.env.GATEIO_API_SECRET,
});

const account = await client.getUnifiedAccountInfo();
console.log('Account mode:', account.mode);
for (const [currency, balance] of Object.entries(account.balances)) {
  if (Number(balance.equity) !== 0) {
    console.log(currency, {
      equity: balance.equity,
      available: balance.available,
      borrowed: balance.borrowed,
    });
  }
}
```

## Export and value Gate.io balances {#export}

Save the [complete program](#complete-program) as `gateio-account-balance-api.mts`.

```sh
node gateio-account-balance-api.mts balances --format table
node gateio-account-balance-api.mts balances --wallets spot,margin --asset BTC --format table
node gateio-account-balance-api.mts balances --wallets all --format csv > gateio-balances.csv
node gateio-account-balance-api.mts balances --wallets unified --format table
node gateio-account-balance-api.mts balances --min-value 10 --out exports/gateio-balances.json
```

| Account | `--wallets` value | SDK method | Calculated balance |
| --- | --- | --- | --- |
| Spot | `spot` | `getSpotAccounts()` | `available` plus `locked` |
| Isolated Margin | `margin` | `getMarginAccounts()` | Available plus locked funds, less borrowed funds and interest |
| Margin Funding | `funding` | `getFundingAccounts()` | `available` plus `locked` plus `lent` |
| Futures | `futures` | `getFuturesAccount()` | `total` |
| Unified | `unified` | `getUnifiedAccountInfo()` | `equity` |

Without a wallet option, the program reads Spot balances. `--wallets all` selects the four classic accounts: Spot, Isolated Margin, Margin Funding and Futures. Unified accounts share funds between products, so `--wallets unified` must be used on its own.

Futures defaults to USDT settlement. To include other settlement currencies:

```sh
GATEIO_FUTURES_SETTLEMENTS=usdt,btc node gateio-account-balance-api.mts balances --wallets futures --format table
```

Supported settlement values are `usdt`, `btc`, `usd` and `usd1`. Futures unrealised profit and loss is stored separately in `summary.futures` and is not added to the Futures total.

Valuations use Gate.io Spot prices quoted in USDT, with USDT valued at 1. If an asset has no direct USDT price, it appears in `unpricedAssets` and is excluded from `pricedTotalUsdt`. Zero balances are hidden unless you pass `--include-zero`. The `--min-value` option keeps rows whose absolute USDT value meets the threshold, and totals use the filtered rows.

To read Gate.io's own estimate of the whole account in USDT, call `getBalances({ currency: 'USDT' })`. Gate.io can cache that estimate for up to one minute.

## Record changes in Gate.io balances {#history}

```sh
node gateio-account-balance-api.mts balances --out exports/before.json --history exports/history.jsonl
node gateio-account-balance-api.mts balances --out exports/after.json --history exports/history.jsonl
node gateio-account-balance-api.mts compare --before exports/before.json --after exports/after.json --format table
node gateio-account-balance-api.mts history --history exports/history.jsonl --limit 10 --format table
node gateio-account-balance-api.mts watch --interval 60 --count 10 --history exports/history.jsonl --format table
```

Snapshot and history files use owner-only permissions. `--out` refuses to overwrite an existing file. Comparisons report changes in asset quantities, matching rows by wallet, account and currency. Use the same wallets and filters for both snapshots; the program rejects comparisons between live and TestNet snapshots.

The monitoring interval must be at least ten seconds. Press Ctrl+C to stop monitoring.

## Return other balances when one Gate.io account fails {#partial}

Any failed request stops the program by default. With `--allow-partial`, the program returns the remaining data, sets `complete` to `false`, records errors in `failures` and exits with code 2. Partial snapshots cannot be compared.

## Frequently asked questions {#faq}

### How do I check my Gate.io balance using the API?

Call `RestClient.getSpotAccounts()` for Spot balances. For a unified account, call `RestClient.getUnifiedAccountInfo()`.

### Can I read Gate.io balances without an API key?

No. Account balances are private requests. Only the market prices used for valuation are public.

### Why does my Gate.io account value differ from the exported total?

The exported total includes only the selected wallets and assets with USDT prices. Earn products, options and delivery contracts are outside the program's scope.

## Complete Gate.io account balance API program {#complete-program}

<<< @/../examples/gateio-account-balance-api.ts

## Related guides {#related}

- [Gate.io Positions API](/guides/gateio-positions-api)
- [Gate.io Trade History API](/guides/gateio-trade-history-api)
- [Gate.io authentication](/guides/authentication)
- [Crypto portfolio API across 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-portfolio-api.html)
- [Siebly exchange SDKs](https://siebly.com/)
