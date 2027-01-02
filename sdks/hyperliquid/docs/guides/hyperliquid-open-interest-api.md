---
title: "Hyperliquid Open Interest API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Read Hyperliquid open interest in TypeScript and Node.js with @siebly/hyperliquid-api. Rank perpetual markets, include HIP-3 DEXs, check open interest caps, record changes and stream live data."
---

# Hyperliquid Open Interest API in TypeScript and Node.js

Read Hyperliquid open interest with [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api). The [complete program](#complete-program) ranks markets on the main Hyperliquid perpetual DEX and HIP-3 DEXs, lists markets at their open interest cap, records repeated snapshots and streams live updates. All requests are public and require no API key.

Open interest is the quantity of outstanding perpetual positions. Hyperliquid reports it in the base asset. Multiplying `openInterest` by `markPx` converts it to a notional value.

## Install and read current Hyperliquid open interest {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/hyperliquid-api
```

Save the complete program as `hyperliquid-open-interest-api.mts`, then run:

```sh
node hyperliquid-open-interest-api.mts current --limit 20 --format table
node hyperliquid-open-interest-api.mts current --coins BTC,ETH,HYPE --format csv --out exports/hyperliquid-oi.csv
node hyperliquid-open-interest-api.mts current --sort ratio --limit 10
```

`getPerpAssetContexts()` returns two arrays. Each element of the second array describes the asset at the same index in the first array's `universe`. The program joins these arrays and excludes delisted markets.

| Output field | Meaning |
| --- | --- |
| `openInterest` | Outstanding open interest in the base asset |
| `notionalOpenInterest` | Open interest multiplied by the mark price |
| `volume24h` | Notional trading volume over the last 24 hours |
| `volumeToOpenInterest` | 24-hour notional volume divided by notional open interest, or `null` when open interest is zero |
| `fundingRate` | Current hourly funding rate as returned by Hyperliquid |
| `atOpenInterestCap` | Whether `getPerpsAtOpenInterestCap()` lists the market |

Sort by `value` (the default), `volume`, `ratio` or `funding`. Funding sorts by absolute rate. Use `--limit` to change the default of 20 rows. Files saved with `--out` are never overwritten.

## Get open interest for HIP-3 DEXs {#hip3}

```sh
node hyperliquid-open-interest-api.mts dexs --dex all --format table
node hyperliquid-open-interest-api.mts current --dex xyz --limit 10
node hyperliquid-open-interest-api.mts current --dex main,xyz --coins BTC,xyz:AAPL
```

`getPerpDexs()` lists the perpetual DEXs. Its first entry is `null`, representing the main DEX, which the program calls `main`. HIP-3 market names include the DEX prefix, as in `xyz:AAPL`.

`dexs` totals open interest and volume separately for each DEX and collateral token. It reads the collateral token index from `collateralToken` and resolves its name with `getSpotMetadata()`. If one HIP-3 DEX fails during an `all` request, the program reports the error and returns the remaining DEXs.

## Find markets at their Hyperliquid open interest cap {#caps}

```sh
node hyperliquid-open-interest-api.mts caps --dex all --format table
```

`caps` uses `getPerpsAtOpenInterestCap()` for each selected DEX and returns only the active markets listed there.

## Record and analyse Hyperliquid open interest history {#history}

The Hyperliquid asset context endpoints return current open interest. Record snapshots to build your own history:

```sh
node hyperliquid-open-interest-api.mts record --dex all --interval 60 --count 60 --threshold 2 --out exports/oi-hour.jsonl
node hyperliquid-open-interest-api.mts analyse --input exports/oi-hour.jsonl --coins BTC,ETH --format csv
```

`record` saves every selected market in a JSON Lines file, regardless of `--limit`. The minimum interval is five seconds. With default options, it takes ten snapshots 30 seconds apart. `alert` is true when a market's base-asset open interest changes by at least `--threshold` percent from its initial reading or previous alert. The default threshold is 1 percent.

`analyse` reads one or more recording files separated by commas. It compares the first and last readings for each market, reports minimum and maximum open interest and sorts markets by the absolute percentage change. Separate base-asset changes from notional changes when comparing readings, because notional open interest also changes when the mark price changes. The command rejects combined mainnet and testnet recordings.

## Stream live Hyperliquid open interest {#stream}

```sh
node hyperliquid-open-interest-api.mts stream --coins BTC,ETH,xyz:AAPL --seconds 60
node hyperliquid-open-interest-api.mts stream --coins BTC --seconds 300 --out exports/btc-oi-stream.jsonl
node hyperliquid-open-interest-api.mts serve --dex all --coins BTC,ETH,SOL --port 8795
```

The program subscribes to `activeAssetCtx` for up to 20 coins and reports the change from each coin's first streamed reading. The default coins are `BTC`, `ETH` and `SOL`. Stream recordings contain one WebSocket update per line; `analyse` accepts recordings from the `record` command.

The dashboard is available at `http://127.0.0.1:8795`. It streams the selected coins and refreshes the DEX and market rankings every 30 seconds. Use `/api/snapshot` for JSON or `/api/markets.csv` to download all markets in the latest REST snapshot. The server listens only on localhost. Press Ctrl+C to stop it.

## Frequently asked questions {#faq}

### Does the Hyperliquid open interest API require a wallet or API key?

No wallet or API key is required. Every command in this program reads public data or analyses local recordings.

### Can I compare Hyperliquid open interest with other exchanges?

Use the [cross-exchange crypto futures API guide](/guides/crypto-futures-api), which converts open interest from ten exchanges into common units.

### How do I read Hyperliquid testnet open interest?

Add `--testnet` to any command that connects to Hyperliquid.

## Complete Hyperliquid open interest program {#complete-program}

<<< @/../examples/hyperliquid-open-interest-api.ts

## Related Hyperliquid open interest guides {#next-steps}

- [Read Hyperliquid perpetual markets](/guides/hyperliquid-perpetuals-api)
- [Read Hyperliquid funding rates](/guides/hyperliquid-funding-rate-api)
- [Discover Hyperliquid HIP-3 markets](/guides/hyperliquid-hip3-api)
- [Handle Hyperliquid rate limits](/guides/rate-limits)
- [Hyperliquid SDK overview](https://siebly.com/sdk/hyperliquid/)
- [Hyperliquid documentation home](https://docs.siebly.com/hyperliquid/)
- [Siebly SDKs](https://siebly.io/)

## Cross-exchange crypto open interest API {#crypto-open-interest-api}

To aggregate Hyperliquid open interest with nine other exchanges and compare saved snapshots, see the [crypto open interest API guide](/guides/crypto-open-interest-api).
