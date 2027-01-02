---
title: "Hyperliquid Account Balance API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Get Hyperliquid account balances in TypeScript. Read Spot, perpetual, HIP-3 and subaccount balances, value tokens in USDC, export CSV and compare saved snapshots."
faq:
  - q: "How do I get a Hyperliquid account balance from the API?"
    a: "Install @siebly/hyperliquid-api and call RestClient.getBalances() with the wallet's public address. The response contains Spot balances and the default perpetual account summary."
  - q: "Do I need a private key to read Hyperliquid balances?"
    a: "No. Hyperliquid account balances are public. The examples in this guide only need the main account or subaccount address."
  - q: "How do I calculate the available Spot balance on Hyperliquid?"
    a: "Subtract hold from total for each Spot token. The hold amount is reserved, for example by open orders."
  - q: "Can I add Hyperliquid Spot and perpetual balances together?"
    a: "Do not add them without checking the account mode. Unified accounts and portfolio margin accounts share Spot collateral across Spot and perpetual trading, and different HIP-3 DEXs can use different collateral tokens."
---

# Hyperliquid Account Balance API in TypeScript and Node.js

Use the **Hyperliquid account balance API** to read how much a wallet holds and how much is available. With [@siebly/hyperliquid-api](https://www.npmjs.com/package/@siebly/hyperliquid-api), the Hyperliquid TypeScript SDK from [Siebly](https://siebly.io/), one program can collect balances for several wallets, HIP-3 DEXs and subaccounts. The [complete program](#complete-program) values Spot tokens in USDC, identifies unified accounts, exports CSV and compares balance snapshots over time.

## Install and read Hyperliquid balances {#install}

Use Node.js 24 or later.

```sh
mkdir hyperliquid-account-balance
cd hyperliquid-account-balance
npm init -y
npm pkg set type=module
npm install @siebly/hyperliquid-api
```

Save the following as `balance.ts` and replace the example address with a public account address:

```typescript
import { RestClient } from '@siebly/hyperliquid-api';

const client = new RestClient();
const user = '0xdfc24b077bc1425ad1dea75bcb6f8158e10df303';

const [balance, mode] = await Promise.all([
  client.getBalances({ user }),
  client.getUserAbstraction({ user }),
]);

console.log('Account mode:', mode);
for (const token of balance.spot.balances) {
  console.log({
    token: token.coin,
    total: token.total,
    held: token.hold,
    available: Number(token.total) - Number(token.hold),
  });
}
console.log({
  perpetualAccountValue: balance.perp.marginSummary.accountValue,
  marginUsed: balance.perp.marginSummary.totalMarginUsed,
  withdrawable: balance.perp.withdrawable,
});
```

```sh
node balance.ts
```

The program uses an address only to read data. If you later add private keys or signing to trade or transfer funds, use strict IP whitelists and the minimum API key or API wallet permissions required. Keep signing keys on your server.

## Hyperliquid balance fields {#fields}

| Method | Returns |
| --- | --- |
| `getBalances()` | Spot balances and the perpetual account summary together |
| `getSpotBalances()` | Spot token balances only |
| `getPerpAccountSummary()` | Perpetual account value, margin and positions; pass `dex` for a HIP-3 DEX |
| `getUserAbstraction()` | Account mode, such as `default`, `disabled`, `unifiedAccount` or `portfolioMargin` |
| `getSubAccountsWithAllDexStates()` | Subaccounts with their Spot balances and perpetual states across DEXs |

The complete program produces two kinds of rows, identified by `section`:

| Field | Spot row | Perpetual row |
| --- | --- | --- |
| `total` | Total amount of the token | Account value, including unrealised position value |
| `held` | Amount held | Total margin used |
| `available` | Total minus held | Withdrawable amount reported by Hyperliquid |
| `asset` | Token name | Collateral token of that perpetual DEX |
| `value` | Estimated token value in USDC | Empty |
| `notional` | Empty | Total notional value of open positions |

Negative Spot balances are preserved because portfolio margin can report negative totals. Each row also records the account mode.

## Read balances for several wallets {#multiple}

Copy the [complete program](#complete-program) into `hyperliquid-account-balance-api.ts`.

```sh
node hyperliquid-account-balance-api.ts snapshot --users 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303
node hyperliquid-account-balance-api.ts snapshot --users 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303,0x1111111111111111111111111111111111111111 --format csv --out balances.csv
```

You can read up to ten wallet addresses. Duplicate addresses are ignored. Instead of `--users`, set the `HYPERLIQUID_ACCOUNT_ADDRESS` environment variable.

Spot valuation uses the midpoint of each token's direct USDC Spot market, falling back to its mark price when there is no midpoint. USDC is valued at one. If a token has no usable direct USDC market, its price and value remain empty, and the summary lists it as unpriced. These values are estimates rather than executable quotes.

## Include Hyperliquid HIP-3 and subaccount balances {#hip3}

```sh
node hyperliquid-account-balance-api.ts snapshot --users 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 --hip3 xyz --subaccounts --format json --out balances.json
node hyperliquid-account-balance-api.ts snapshot --users 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 --hip3 "*" --subaccounts
```

Pass a comma-separated list to `--hip3` to select DEXs, or use `*` to read every HIP-3 DEX returned by `getPerpDexs()`. The collateral token for each DEX comes from `getAllPerpMetadata()`, so balances denominated in different tokens remain distinguishable.

`--subaccounts` adds each subaccount and records its parent address. If a subaccount response does not include one of the selected DEXs, the program requests that DEX separately.

## Unified accounts and portfolio margin {#unified}

When the account mode is `unifiedAccount` or `portfolioMargin`, Spot holds the trading balance shared by Spot and perpetual trading. The program prints a warning and keeps Spot and perpetual rows separate. It does not calculate a single combined account total. See the [Hyperliquid Unified Account API](/guides/hyperliquid-unified-account-api) for details of each mode.

## Compare saved Hyperliquid balance snapshots {#compare}

Save two JSON snapshots at different times with the same wallet and market selections, then compare them:

```sh
node hyperliquid-account-balance-api.ts snapshot --users 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 --subaccounts --format json --out before.json
node hyperliquid-account-balance-api.ts snapshot --users 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 --subaccounts --format json --out after.json
node hyperliquid-account-balance-api.ts compare before.json after.json --format csv
```

Comparison reads local files and makes no network requests. It matches rows by wallet, section, DEX and asset, and reports changes in raw balances rather than changes caused by token prices. A Spot token missing from one snapshot is treated as zero for that snapshot. The command rejects snapshots from different networks or with different selections.

File exports never overwrite an existing file. A snapshot saved without `--format` is also saved as JSON.

## Monitor Hyperliquid balances and use Testnet {#monitor}

```sh
node hyperliquid-account-balance-api.ts monitor --users 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 --count 10 --every 60 --out balance-monitor.ndjson
node hyperliquid-account-balance-api.ts snapshot --users 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 --testnet
```

The monitor writes each snapshot and its changes from the previous reading as one line of a newline-delimited JSON file. `--count` accepts 1 to 1,000 readings and `--every` accepts 5 to 86,400 seconds. If a request fails, the program exits with an error instead of recording a partial snapshot; earlier monitor readings remain in the file.

Add `--testnet` to read Hyperliquid Testnet. Mainnet and Testnet balances are independent. The individual API requests are not a single atomic snapshot, so active accounts can change slightly while a snapshot is being collected.

## Frequently asked questions {#faq}

### How do I get a Hyperliquid account balance from the API?

Install `@siebly/hyperliquid-api` and call `RestClient.getBalances()` with the wallet's public address. The response contains Spot balances and the default perpetual account summary.

### Do I need a private key to read Hyperliquid balances?

No. Hyperliquid account balances are public. The examples in this guide only need the main account or subaccount address.

### How do I calculate the available Spot balance on Hyperliquid?

Subtract `hold` from `total` for each Spot token. The hold amount is reserved, for example by open orders.

### Can I add Hyperliquid Spot and perpetual balances together?

Do not add them without checking the account mode. Unified accounts and portfolio margin accounts share Spot collateral across Spot and perpetual trading, and different HIP-3 DEXs can use different collateral tokens.

## Complete Hyperliquid account balance program {#complete-program}

<<< @/../examples/hyperliquid-account-balance-api.ts

## Related Hyperliquid API guides {#related}

- [Hyperliquid Portfolio API](/guides/hyperliquid-portfolio-api)
- [Hyperliquid Wallet API](/guides/hyperliquid-wallet-api)
- [Hyperliquid Subaccounts API](/guides/hyperliquid-subaccounts-api)
- [Hyperliquid HIP-3 API](/guides/hyperliquid-hip3-api)
- [OKX Account Balance API](https://docs.siebly.com/okx/guides/okx-account-balance-api.html)
- [Siebly crypto exchange SDKs](https://siebly.com/)
