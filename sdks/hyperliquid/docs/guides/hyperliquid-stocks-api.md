---
title: "Hyperliquid Stocks API: Stocks, Commodities and Indices in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Read Hyperliquid stock, commodity, index and forex perpetual prices in TypeScript with @siebly/hyperliquid-api. Browse market categories, compare HIP-3 DEXs and export data."
faq:
  - q: "Does Hyperliquid have an API for stock prices?"
    a: "Yes. Hyperliquid HIP-3 DEXs can list perpetual contracts that track stocks. With @siebly/hyperliquid-api, combine getPerpCategories() and getPerpAssetContexts() to read these markets."
  - q: "Do Hyperliquid stock perpetuals represent shares?"
    a: "No. These contracts are derivatives that track an underlying price. Reading or trading the contract does not give ownership of the underlying stock or commodity."
  - q: "Can I use the Hyperliquid stocks API without a wallet?"
    a: "Yes. This program reads public market data on Mainnet or Testnet without a wallet or API key."
  - q: "Why is the same stock ticker listed more than once?"
    a: "Different HIP-3 DEXs can list perpetuals for the same underlying asset. Each market includes a DEX prefix, such as xyz:TSLA."
---

# Hyperliquid Stocks API: Stocks, Commodities and Indices in TypeScript

Use [@siebly/hyperliquid-api](https://www.npmjs.com/package/@siebly/hyperliquid-api), the Hyperliquid TypeScript SDK from [Siebly](https://siebly.io/), to read prices for stock, commodity, index and forex perpetual contracts. These markets are listed by HIP-3 DEXs and use names that include the DEX, such as `xyz:NVDA` or `xyz:GOLD`.

## Install and list Hyperliquid stock perpetuals {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/hyperliquid-api
```

Save the [complete program](#complete-program) as `hyperliquid-stocks-api.mts`.

```sh
node hyperliquid-stocks-api.mts categories --format table
node hyperliquid-stocks-api.mts list --category stocks --limit 20 --format table
node hyperliquid-stocks-api.mts list --category commodities --sort open-interest --format table
node hyperliquid-stocks-api.mts list --category all --search nvidia --format json
```

The program combines `getPerpCategories()`, `getConcisePerpAnnotations()` and `getPerpAssetContexts()`. It reads only DEXs that contain categorised markets and excludes delisted contracts. The `categories` command counts active contracts and totals their 24-hour volume and open interest in each category.

| Category | Markets |
| --- | --- |
| `stocks` | Stock perpetuals, including categories named stock, equity or equities |
| `commodities` | Commodities such as gold and oil |
| `indices` | Index perpetuals |
| `fx` | Foreign exchange perpetuals |
| `preipo` | Contracts referencing companies before a public listing |
| `all` | Every active categorised market |

You can pass another category returned by the `categories` command. Categories vary between Mainnet and Testnet. Use `--testnet` to read Testnet, and add `--dex xyz` to read only one DEX. Use `--dex main` for categorised contracts on the main perpetual DEX.

## Sort and filter Hyperliquid stock market data {#filter}

```sh
node hyperliquid-stocks-api.mts list --category stocks --sort gainers --min-volume 1000000
node hyperliquid-stocks-api.mts list --category indices --dex xyz --sort funding
node hyperliquid-stocks-api.mts list --category all --limit 5000 --format csv --out hyperliquid-markets.csv
```

| Option | Values |
| --- | --- |
| `--sort` | `volume`, `open-interest`, `gainers`, `losers`, `funding`, `price` or `name` |
| `--search` | Text to find in the market name, ticker, display name or keywords |
| `--min-volume` | Minimum 24-hour notional trading volume |
| `--limit` | 1 to 5,000 results; default 20 |

`change24hPercent` compares the mark price with the previous day's price. `openInterestValue` multiplies open interest in contracts by the mark price. `fundingRate` is the hourly funding rate as a decimal fraction. Values are returned in the units supplied for each market.

## Compare the same ticker across Hyperliquid DEXs {#compare}

```sh
node hyperliquid-stocks-api.mts compare --ticker TSLA --format table
```

The result is ordered by 24-hour volume. The first market is the reference, and `differenceFromReferencePercent` shows how far each other mark price is from it. Check the contract descriptions before treating two listings as equivalent, because separate DEXs can use different definitions or contract sizes.

## Read stock perpetual details, candles and spreads {#details}

```sh
node hyperliquid-stocks-api.mts details --coin xyz:TSLA --days 30
node hyperliquid-stocks-api.mts details --coin xyz:GOLD --days 90 --format csv --out gold-candles.csv
```

`details` returns the market description from `getPerpAnnotation()`, closed daily candles from `getCandles()`, and the best bid and ask from `getOrderBook()`. Set `--days` from 1 to 365. Hyperliquid returns only the candles it retains. If you pass a ticker without a DEX prefix, the program chooses the matching market with the highest 24-hour volume.

## Save and monitor Hyperliquid stock markets {#watch}

```sh
node hyperliquid-stocks-api.mts snapshot --out markets.json
node hyperliquid-stocks-api.mts diff --previous markets.json --category all --limit 100
node hyperliquid-stocks-api.mts watch --category stocks --dex xyz --interval 60 --count 10 --out stock-changes.jsonl
```

`snapshot` saves all active categorised markets, subject only to the optional `--dex` filter. `diff` finds added and removed markets and changes in price, category, open interest or funding. Use the same network and DEX selection when comparing snapshots.

`watch` repeatedly polls for changes and writes JSON lines. Its default interval is 60 seconds; the minimum is 15 seconds. It applies the same category, search and minimum volume filters as `list`, using markets that match either snapshot. The `--limit` option limits the initial watch snapshot, while subsequent changes include all matching markets.

Every file created with `--out` must be new. If a DEX request fails, the program reports the error and returns the other DEXs, with exit code 2. Change detection skips DEXs that failed in either of the two snapshots.

## Serve Hyperliquid stock data over HTTP {#serve}

```sh
node hyperliquid-stocks-api.mts serve --port 8788 --seconds 600
```

In another terminal:

```sh
curl "http://localhost:8788/categories"
curl "http://localhost:8788/markets?category=stocks&search=apple"
curl "http://localhost:8788/compare?ticker=NVDA"
curl "http://localhost:8788/details?coin=xyz:NVDA"
```

The local server caches market snapshots for 30 seconds and stops after the duration set by `--seconds`.

## Hyperliquid Stocks API questions {#faq}

### Does Hyperliquid have an API for stock prices?

Yes. Hyperliquid HIP-3 DEXs can list perpetual contracts that track stocks. With `@siebly/hyperliquid-api`, combine `getPerpCategories()` and `getPerpAssetContexts()` to read these markets.

### Do Hyperliquid stock perpetuals represent shares?

No. These contracts are derivatives that track an underlying price. Reading or trading the contract does not give ownership of the underlying stock or commodity.

### Can I use the Hyperliquid stocks API without a wallet?

Yes. This program reads public market data on Mainnet or Testnet without a wallet or API key.

### Why is the same stock ticker listed more than once?

Different HIP-3 DEXs can list perpetuals for the same underlying asset. Each market includes a DEX prefix, such as `xyz:TSLA`.

## Hyperliquid Stocks API program {#complete-program}

<<< @/../examples/hyperliquid-stocks-api.ts

## More Hyperliquid API guides {#related}

- [Financial data API for 10 exchanges](/guides/financial-data-api): read crypto, stock, commodity and forex prices through one TypeScript program.
- [Hyperliquid HIP-3 API](/guides/hyperliquid-hip3-api)
- [Hyperliquid historical data API](/guides/hyperliquid-historical-data-api)
- [Hyperliquid Whale Tracker API](/guides/hyperliquid-whale-tracker-api)
- [Hyperliquid SDK overview](https://siebly.com/sdk/hyperliquid/)
