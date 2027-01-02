---
title: "Hyperliquid Token API in TypeScript: token list, supply and market cap"
titleTemplate: ":title | Siebly Docs"
description: "Use the Hyperliquid API in TypeScript to list tokens, look up token IDs and HyperEVM contracts, read supply and market capitalisation, inspect genesis distributions and track wallet balances."
---

# Hyperliquid Token API in TypeScript {#hyperliquid-token-api}

Read Hyperliquid token metadata, supply and valuations with the [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) Hyperliquid TypeScript SDK from [Siebly](https://siebly.io/). The [complete program](#complete-program) lists every Spot token, looks up individual tokens by name, token ID or HyperEVM contract, reads genesis distributions and values the tokens held by public wallets. All commands are read-only and need no API key or private key.

## Install and list Hyperliquid tokens {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/hyperliquid-api
```

Save the complete program as `hyperliquid-token-api.mts` and run:

```sh
node hyperliquid-token-api.mts list --limit 20 --format table
node hyperliquid-token-api.mts list --sort marketCap --min-volume 100000 --limit 20 --format table
node hyperliquid-token-api.mts list --search HYPE --format table
node hyperliquid-token-api.mts list --evm --quote USDC --out exports/evm-tokens.csv
```

The list combines token metadata and market data from a single `getSpotAssetContexts()` request. It matches each market context to its pair by the pair's API identifier, because the arrays can contain additional entries and are not necessarily aligned.

| Field | Meaning |
| --- | --- |
| `tokenId` | HyperCore identifier used by `getTokenDetails()` |
| `index` | Token index used by pairs and wallet balances |
| `evmContract` | Linked HyperEVM contract address and decimal adjustment, or `null` |
| `szDecimals` | Decimal precision allowed for order sizes |
| `weiDecimals` | Decimal precision of the smallest token unit |

Sort with `--sort volume`, `marketCap`, `fdv`, `change`, `circulating` or `name`. Use `--order asc` to reverse the default descending order for numbers. Filter with `--token`, `--search`, `--quote`, `--min-volume`, `--canonical` or `--evm`. Add `--testnet` to any command to use Hyperliquid Testnet.

## Read Hyperliquid token supply and market cap {#details}

```sh
node hyperliquid-token-api.mts details --token HYPE
node hyperliquid-token-api.mts details --token 0x0d01dc56dcaaca66ad901c959b4011ec --out exports/hype.json
node hyperliquid-token-api.mts details --token HYPE,PURR,HFUN --out exports/details.json
```

The program resolves the identifier and calls `getTokenDetails({ tokenId })`. This endpoint also returns maximum supply, future emissions, the deployer and deployment time.

- Market capitalisation is the current price multiplied by circulating supply.
- Fully diluted value in `details` is the current price multiplied by maximum supply.
- In `list`, `quotedSupplyValue` multiplies the current price by total supply, which is all the bulk market data provides. Sorting by `fdv` uses this list value.
- Prices and valuations use USDC as a reference worth 1 USD. Other quote tokens are converted through their most active USDC pair. Where no conversion exists, the value is `null`.
- The 24-hour price change is the change in the selected market's mark price from its previous day price, expressed in that market's quote token.

The list takes its price from the token's base-token market with the highest 24-hour volume that can be converted to USDC. Some tokens report very large supplies or have little trading, so filter by minimum volume or select specific tokens when building a ranking.

## Find every market for a token {#markets}

```sh
node hyperliquid-token-api.mts markets --token HYPE --format table
node hyperliquid-token-api.mts history --token HYPE --days 30 --out exports/hype-history.csv
```

`markets` shows markets where the token is either the base or the quote asset, including the API identifier such as `@107`. The `volume24hUsd` value in the token list adds together converted volumes only where the token is the base asset, so no market is counted twice.

`history` downloads daily candles for the most active market of that token. It includes base volume, cumulative base volume and an approximate quote volume calculated from the closing price. The latest daily candle may still be open, which `closed` indicates.

## Read genesis distribution and non-circulating supply {#distribution}

```sh
node hyperliquid-token-api.mts distribution --token HYPE --limit 10
node hyperliquid-token-api.mts distribution --token HFUN --limit 100
```

This returns the largest genesis allocations, any existing-token balances included in the genesis, and the largest non-circulating balances. Each percentage is a share of the entries returned in that same category. Genesis allocations describe the original distribution, not current holdings.

## Check wallet holdings as a share of token supply {#wallet}

```sh
node hyperliquid-token-api.mts wallet --wallet 0xYOUR_PUBLIC_WALLET --token HYPE
node hyperliquid-token-api.mts wallet --wallet 0xYOUR_PUBLIC_WALLET --subaccounts --out exports/wallet.csv
```

Replace the example address with a public wallet address. You can pass several wallets separated by commas; duplicate addresses are read only once. When you select exactly one token, the program also calculates each balance as a percentage of its circulating supply. Balances without a price are counted in `unpricedBalances` and excluded from `pricedValueUsd`.

This program needs only public addresses. If you add authenticated exchange API keys elsewhere in your application, grant the minimum permissions required and use a strict IP whitelist.

## Compare and record token supply changes {#compare}

```sh
node hyperliquid-token-api.mts list --out exports/tokens.json
node hyperliquid-token-api.mts compare --before exports/tokens.json --token HYPE,PURR
node hyperliquid-token-api.mts record --token HYPE,PURR --samples 24 --every 3600 --out exports/tokens.jsonl
```

`compare` matches tokens by token ID and reports price, supply, market capitalisation and volume changes, as well as newly listed and removed tokens. Save the initial snapshot with `--out` and a `.json` file. If you filter the comparison, it shows the currently selected tokens. `record` appends one JSON Lines snapshot per sample; `--every` is in seconds.

## Run a local Hyperliquid token dashboard {#dashboard}

```sh
node hyperliquid-token-api.mts serve --port 3000
```

Open `http://127.0.0.1:3000` to search and sort tokens. The localhost server also provides:

- `/api/tokens?search=HYPE&sort=marketCap`
- `/api/tokens?format=csv`
- `/api/details?token=HYPE`
- `/api/distribution?token=HYPE`

Token catalogue data is cached for 15 seconds.

## Frequently asked questions {#faq}

### How do I get a list of all Hyperliquid tokens?

Call `getSpotAssetContexts()` on the Siebly `RestClient` and read `tokens` from the first element. For metadata without prices, call `getSpotMetadata()`.

### Is a Hyperliquid token ID the same as its HyperEVM contract address?

No. The token ID identifies the token on HyperCore and is the input to `getTokenDetails()`. The HyperEVM contract address is a separate, optional field. The program accepts either identifier.

### Does reading Hyperliquid token data require a private key?

No. Token metadata, supply and public wallet balances are public reads.

### What is the difference between circulating, total and maximum supply?

Circulating supply is the amount reported as circulating. Total supply is the amount that currently exists, including non-circulating balances. Maximum supply is the cap reported by the token details endpoint.

## Complete Hyperliquid token API program {#complete-program}

<<< @/../examples/hyperliquid-token-api.ts

## Where to go next {#next-steps}

- [Read Hyperliquid Spot markets and place orders](/guides/hyperliquid-spot-api)
- [Read Hyperliquid vault data](https://docs.siebly.com/hyperliquid/guides/hyperliquid-vaults-api.html)
- [Track HYPE staking](/guides/hyperliquid-staking-api)
- [Calculate crypto market cap from 10 exchanges](/guides/crypto-market-cap-api)
- [Explore Siebly SDKs for other exchanges](https://siebly.com/)

## HyperEVM API guide {#hyperliquid-hyperevm-api}

To read combined HyperCore and HyperEVM balances and prepare transfers between them, see the [Hyperliquid HyperEVM API guide](/guides/hyperliquid-hyperevm-api).
