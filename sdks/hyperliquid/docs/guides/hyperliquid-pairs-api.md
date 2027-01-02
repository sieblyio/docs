---
title: "Hyperliquid Trading Pairs API in TypeScript: symbols, tick sizes and listings"
titleTemplate: ":title | Siebly Docs"
description: "List and search Hyperliquid trading pairs in TypeScript. Resolve perpetual, Spot and HIP-3 symbols, calculate price and size precision, and detect new listings and delistings."
faq:
  - q: "How do I get a list of Hyperliquid trading pairs?"
    a: "Call getPerpMetadata() for perpetual markets and getSpotMetadata() for Spot markets. For HIP-3 markets, call getPerpDexs() and pass each DEX name to getPerpMetadata()."
  - q: "How do I convert a Hyperliquid Spot pair to its API identifier?"
    a: "Call nameToCoin(), for example with HYPE/USDC. Many Spot pairs use an identifier such as @107. Use resolveAsset() to get the numeric asset ID used in orders."
  - q: "What tick size does Hyperliquid use?"
    a: "Hyperliquid does not publish one fixed tick size per market. Non-integer prices can have up to five significant figures and a limited number of decimal places based on szDecimals. Integer prices are always allowed."
  - q: "How can I detect new Hyperliquid listings?"
    a: "Run the changes command repeatedly with the same snapshot file. The first run saves a snapshot, and each later run reports added, removed and changed markets."
---

# Hyperliquid Trading Pairs API in TypeScript: symbols, tick sizes and listings

Use the Hyperliquid trading pairs API to discover markets and learn the price and size rules for each one. This program uses [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) from [Siebly](https://siebly.com/) and covers main perpetual markets, Spot pairs and HIP-3 perpetuals.

The [Hyperliquid API guide](/guides/hyperliquid-api-nodejs#find-markets) also shows how to collect market identifiers and use them to check account orders.

## Install and list Hyperliquid trading pairs {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/hyperliquid-api
```

Save the [complete program](#complete-program) as `hyperliquid-pairs-api.mts`.

```sh
node hyperliquid-pairs-api.mts list --dex main --limit 20 --format table
node hyperliquid-pairs-api.mts list --dex spot --limit 20
node hyperliquid-pairs-api.mts list --dex xyz --category stocks
node hyperliquid-pairs-api.mts list --dex all --limit 5000 --format csv --out hyperliquid-pairs.csv
```

`--dex` defaults to `all` for listing, searching and tracking changes. Choose `main`, `spot` or a HIP-3 DEX name. Delisted perpetual markets are excluded unless you add `--includeDelisted`. For perpetual markets, the quote column contains the DEX's collateral token.

| Field | Meaning |
| --- | --- |
| `symbol` | Readable market name, such as `BTC`, `HYPE/USDC` or `xyz:AAPL` |
| `coin` | Identifier used for market data, such as `@107` for a Spot pair |
| `szDecimals` | Maximum decimal places for order size |
| `sizeIncrement` | Smallest step between order sizes |
| `maxPriceDecimals` | Maximum decimal places for a non-integer price |
| `maxLeverage`, `marginMode` | Leverage and margin rules for perpetual markets |
| `category` | Category reported by `getConcisePerpAnnotations()`, or `null` |

## Search and resolve Hyperliquid symbols {#search}

```sh
node hyperliquid-pairs-api.mts search --search apple --dex xyz
node hyperliquid-pairs-api.mts resolve --coin HYPE/USDC
node hyperliquid-pairs-api.mts resolve --coin xyz:AAPL
```

`search` matches market names, token names, keywords, token IDs and linked HyperEVM contract addresses, ignoring case. Exact matches appear first. `resolve` uses `resolveAsset()` and `nameToCoin()` to return the numeric asset ID and market identifier. For Spot markets it also returns the base token's ID and linked HyperEVM contract, if there is one.

## Calculate Hyperliquid price and size precision {#round}

```sh
node hyperliquid-pairs-api.mts round --coin BTC --price 51040.123 --size 0.123456
node hyperliquid-pairs-api.mts round --coin HYPE/USDC --price 71.12345 --notional 100
```

The program rounds down the price for a buy and rounds up the price for a sell. Non-integer prices allow at most five significant figures. They also allow at most `6 - szDecimals` decimal places for perpetuals and `8 - szDecimals` for Spot markets. Integer prices are always allowed. Size always rounds down to the market's size increment.

Supply either `--size` in the base asset or `--notional`, the order value. With `--notional`, the program calculates size using the rounded buy price. Calculations use decimal integers to avoid floating-point rounding errors. The command only prints values; it does not place an order or check the exchange's minimum order value.

## Detect new Hyperliquid listings and delistings {#changes}

```sh
node hyperliquid-pairs-api.mts changes --dex all --file hyperliquid-pairs.json
```

Run the same command again later. The first run creates the snapshot. Each subsequent run compares the current metadata with that snapshot and then replaces it. Changes include added markets, removed markets, delistings, relistings and updates to size precision, leverage or margin mode.

Use a separate snapshot file for each `--dex` selection and for Testnet. The program rejects a snapshot saved for a different selection. If any market metadata cannot be read, it leaves the previous snapshot unchanged.

## Serve Hyperliquid trading pairs locally {#serve}

```sh
node hyperliquid-pairs-api.mts serve --dex all --port 8787 --seconds 600
```

In another terminal:

```sh
curl "http://127.0.0.1:8787/pairs?coin=HYPE/USDC"
```

The server listens on 127.0.0.1 and caches the market list for five seconds. Its `--dex` default is `main`. Add `--testnet` to any command to read Hyperliquid Testnet data. Commands other than `serve` support JSON, CSV and table output. Use `--out` to write a new output file. A partial listing or search result exits with code 2.

## Hyperliquid Trading Pairs API questions {#faq}

### How do I get a list of Hyperliquid trading pairs?

Call getPerpMetadata() for perpetual markets and getSpotMetadata() for Spot markets. For HIP-3 markets, call getPerpDexs() and pass each DEX name to getPerpMetadata().

### How do I convert a Hyperliquid Spot pair to its API identifier?

Call nameToCoin(), for example with HYPE/USDC. Many Spot pairs use an identifier such as @107. Use resolveAsset() to get the numeric asset ID used in orders.

### What tick size does Hyperliquid use?

Hyperliquid does not publish one fixed tick size per market. Non-integer prices can have up to five significant figures and a limited number of decimal places based on szDecimals. Integer prices are always allowed.

### How can I detect new Hyperliquid listings?

Run the changes command repeatedly with the same snapshot file. The first run saves a snapshot, and each later run reports added, removed and changed markets.

## Hyperliquid Trading Pairs API program {#complete-program}

<<< @/../examples/hyperliquid-pairs-api.ts

## Related guides {#related}

- [Hyperliquid Spot API](/guides/hyperliquid-spot-api)
- [Hyperliquid Perpetuals API](/guides/hyperliquid-perpetuals-api)
- [Hyperliquid orders](/guides/orders)
- [Trading pairs on 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-trading-pairs-api.html)
- [Siebly crypto exchange SDKs](https://siebly.io/)
