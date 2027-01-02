---
title: "Hyperliquid HIP-3 API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Use the Hyperliquid HIP-3 API with the @siebly/hyperliquid-api TypeScript SDK. List builder-deployed perpetual markets, stream order books, read positions and place orders."
---

# Hyperliquid HIP-3 API in TypeScript and Node.js {#hyperliquid-hip3-api}

Hyperliquid HIP-3 lets builders deploy their own perpetual futures markets. These DEXs list markets such as stocks, indices, commodities and currencies alongside the separate main Hyperliquid perpetual DEX. With the [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) Hyperliquid TypeScript SDK, you can discover these DEXs and read their data without a wallet or API key.

This guide builds a Node.js application that lists every HIP-3 DEX, searches markets by category, compares the same ticker across DEXs, reads order books and funding, streams live data and manages limit orders.

For the other parts of a Hyperliquid integration, including market requests and Testnet orders, see the [Hyperliquid API guide](/guides/hyperliquid-api-nodejs).

## Install and list Hyperliquid HIP-3 DEXs {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/hyperliquid-api
```

Save the [complete program](#complete-hip3-program) as `hyperliquid-hip3-api.mts`, then run:

```sh
node hyperliquid-hip3-api.mts dexs --format table
```

`getPerpDexs()` returns the list of perpetual DEXs. Its first entry is `null` and represents the main DEX. Every other entry describes a builder-deployed DEX, including its short name, full name, deployer and oracle updater. Add `--testnet` to any command to use Hyperliquid Testnet. The available DEXs and markets can differ between the two networks.

## Search and filter HIP-3 markets {#markets}

```sh
node hyperliquid-hip3-api.mts markets --dex xyz --sort volume --format table
node hyperliquid-hip3-api.mts markets --category commodities --format table
node hyperliquid-hip3-api.mts markets --search apple --min-volume 1000
node hyperliquid-hip3-api.mts markets --sort oi --format csv --out exports/hip3-markets.csv
```

Pass the DEX name to `getPerpAssetContexts({ dex })`. Without this parameter, the SDK reads the main DEX. The response contains market metadata and live contexts in the same order. The program combines them with `getConcisePerpAnnotations()`, which supplies categories, display names and search keywords for some markets.

| Field | Description |
| --- | --- |
| `coin` | Market name, including the DEX prefix, such as `xyz:TSLA`. |
| `assetId` | Numeric ID used for orders. For a HIP-3 DEX, it is `100000 + dexIndex * 10000 + assetIndex`. |
| `collateral` | Collateral token, resolved from the DEX metadata and `getSpotMetadata()`. |
| `markPrice`, `oraclePrice` | Current mark and oracle prices. |
| `volume24h` | Notional trading volume over the last 24 hours. |
| `openInterestValue` | Open interest multiplied by the mark price. |
| `hourlyFundingPercent` | Current hourly funding rate expressed as a percentage. |
| `maxLeverage`, `marginTiers` | Leverage limit and margin tiers for the market. |

Delisted markets are hidden by default. Add `--all` to include them. Delisted assets remain in the metadata array, so the program keeps their original indexes when calculating asset IDs. Different DEXs can use different collateral tokens, so the DEX summary keeps each DEX's totals separate.

## Compare the same ticker across HIP-3 DEXs {#compare}

```sh
node hyperliquid-hip3-api.mts compare --search TSLA --format table
node hyperliquid-hip3-api.mts compare
```

The comparison groups markets by the ticker after the colon and shows each market's price, funding and volume. Without `--search`, it returns only tickers listed on more than one DEX. Matching tickers do not guarantee identical contracts: read each market's description before treating two markets as equivalent.

## Read HIP-3 market details and order books {#market-details}

```sh
node hyperliquid-hip3-api.mts market --coin xyz:TSLA
```

This command resolves the asset with `resolveAsset()` and returns:

- The market description, size precision, leverage and margin tiers.
- Market and DEX open interest caps from `getPerpDexLimits()`.
- Whether `getPerpsAtOpenInterestCap()` currently lists the market.
- The DEX's net deposits from `getPerpDexStatus()`.
- The best bid and ask, spread, and depth of the first ten order book levels on each side.

Use the complete prefixed name for market data requests. Passing only `TSLA` does not identify which HIP-3 DEX to query.

## Download HIP-3 candles, trades and funding {#history}

```sh
node hyperliquid-hip3-api.mts history --coin xyz:TSLA --days 3 --format json --out exports/tsla.json
node hyperliquid-hip3-api.mts history --coin xyz:TSLA --days 30 --format csv --out exports/tsla-funding.csv
```

The JSON output contains closed candles, recent public trades and settled funding payments. The program requests hourly candles for up to seven days and daily candles for longer periods, up to 90 days. Funding history is paginated, with duplicate timestamps removed. In CSV format, the file contains the funding records.

## Stream live HIP-3 order books and trades {#stream}

```sh
node hyperliquid-hip3-api.mts stream --coin xyz:TSLA --seconds 30 --record exports/tsla.jsonl
```

The `WebsocketClient` subscribes to `l2Book` and `trades` using the prefixed market name. Each order book message replaces the previous snapshot. The program removes duplicate trades and writes one JSON object per line. It closes the connection when the timer ends or when you press Ctrl+C, and saves the recorded events at that point. The SDK reconnects and restores subscriptions after a lost connection.

## Read HIP-3 positions and open orders {#account}

```sh
node hyperliquid-hip3-api.mts account --user 0x1111111111111111111111111111111111111111
node hyperliquid-hip3-api.mts account --dex xyz --format csv
```

Replace the example address with the public address of the trading account, or set `HYPERLIQUID_ACCOUNT_ADDRESS`. If you supply an API wallet address, the read-only account command resolves it to the master account with `getUserRole()`.

Account data is separate for each DEX. The program calls `getPerpAccountSummary()` and `getOpenOrders()` for every HIP-3 DEX. Use `--dex main` to read the main DEX instead. See the [Hyperliquid positions API guide](/guides/hyperliquid-positions-api) to monitor the main DEX and HIP-3 DEXs together.

## Place and cancel HIP-3 orders {#orders}

```sh
node hyperliquid-hip3-api.mts order --coin xyz:TSLA --side buy --price 200 --size 0.1 --testnet
node hyperliquid-hip3-api.mts cancel --coin xyz:TSLA --oid 123 --testnet
```

Both commands are dry runs by default. The order command checks that the market is listed and validates the size and price before preparing a post-only limit order. Add `--reduce-only` to reduce an existing position. Each order includes a randomly generated client order ID, which is printed before the order is sent so you can identify it afterwards.

To send a request, set `HYPERLIQUID_ACCOUNT_ADDRESS` to the main account address and `HYPERLIQUID_API_WALLET_KEY` to its API wallet key, then add `--send`. The program verifies that the signing wallet belongs to the account. Make sure the account has collateral available on the selected HIP-3 DEX.

If a signed request fails because of a network error, check the account's orders before sending another one, because the original request may have succeeded. Start on [Hyperliquid Testnet](/guides/testing-environments).

Use API keys and API wallets with the minimum permissions required, and apply strict IP whitelists wherever the exchange or your hosting infrastructure supports them. Keep signing keys on a server and never include them in browser code. See [Hyperliquid API wallets](/guides/api-key).

## Serve a HIP-3 markets dashboard {#dashboard}

```sh
node hyperliquid-hip3-api.mts serve --port 3000
```

Open `http://127.0.0.1:3000` to browse and search the markets. `/api/markets` returns the same data as JSON and accepts a `q` search parameter. The server listens only on localhost and caches snapshots for 15 seconds. If one DEX fails, the response includes a warning and the remaining DEXs.

## Frequently asked questions {#faq}

### Does the Hyperliquid HIP-3 API need an API key?

No. DEX lists, market data, order books, funding and account positions are public. Placing or cancelling an order requires a signing wallet.

### Why can't I see HIP-3 markets with the Hyperliquid API?

Market and account requests default to the main perpetual DEX. Use `getPerpDexs()` to discover HIP-3 DEXs and pass the chosen DEX name in the `dex` parameter.

### Can I use the same SDK for Hyperliquid HIP-3, Spot and main perpetual markets?

Yes. `@siebly/hyperliquid-api` supports all three in JavaScript and TypeScript. Learn more about the SDKs at [Siebly](https://siebly.io/) and [siebly.com](https://siebly.com/).

## Complete HIP-3 API program {#complete-hip3-program}

<<< @/../examples/hyperliquid-hip3-api.ts

## Where to go next {#next-steps}

- [DEX API with Hyperliquid and 9 centralised exchanges](/guides/dex-api)
- [Read Hyperliquid market data](/guides/market-data)
- [Read HyperCore markets alongside HIP-3 markets](/guides/hyperliquid-hypercore-api)
- [Place, modify and cancel Hyperliquid orders](/guides/orders)
- [Compare perpetual futures across 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-futures-api.html)
- [Check Hyperliquid API requests with the TypeScript SDK](/faq/is-there-a-hyperliquid-typescript-sdk)
- [Hyperliquid API in Next.js and React](/guides/hyperliquid-nextjs)

## Hyperliquid Stocks API guide {#hyperliquid-stocks-api}

To browse stock, commodity and index perpetuals by category, see the [Hyperliquid Stocks API guide](/guides/hyperliquid-stocks-api).

The [Hyperliquid TypeScript SDK monitor](https://docs.siebly.com/hyperliquid/#hyperliquid-monitor) resolves HIP-3 market names and streams their order books alongside native perpetual and Spot markets.
