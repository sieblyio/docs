---
title: "Hyperliquid Price API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Get Hyperliquid prices in TypeScript and Node.js with @siebly/hyperliquid-api. Read mid, mark and oracle prices, look up historical prices, compare Spot and perpetual prices, and stream live price alerts."
---

# Hyperliquid Price API in TypeScript and Node.js

Use the Hyperliquid price API without a wallet or API key through [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api). The [complete program](#complete-program) reads current and historical prices for perpetual, Spot and HIP-3 markets, converts amounts between assets, and streams prices with configurable alerts.

## Install and get current Hyperliquid prices {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/hyperliquid-api
```

Save the complete program as `hyperliquid-price-api.mts`, then run:

```sh
node hyperliquid-price-api.mts current --coins BTC,ETH,HYPE --format table
node hyperliquid-price-api.mts current --coins HYPE,HYPE/USDC,xyz:AAPL --format csv --out exports/hyperliquid-prices.csv
```

Use the coin name, such as `BTC`, for a perpetual on the main DEX. Spot pairs use readable names such as `HYPE/USDC` or identifiers such as `@107`. HIP-3 markets include their DEX prefix, such as `xyz:AAPL`.

| Output field | Meaning |
| --- | --- |
| `price` | Mid price, or mark price when the mid price is unavailable |
| `priceSource` | `mid` or `mark`, indicating which value supplied `price` |
| `midPrice` | Midpoint between the best bid and best ask |
| `markPrice` | Mark price published by Hyperliquid |
| `oraclePrice` | Oracle price for a perpetual market; `null` for Spot |
| `change24hPercent` | Percentage change from Hyperliquid's `prevDayPx` to `price` |
| `markOracleDifferencePercent` | Difference between mark and oracle prices as a percentage of the oracle price |
| `quote` | Collateral token for a perpetual, or quote token for a Spot pair |

Perpetual prices come from `getPerpAssetContexts()`, where each market context corresponds to the asset at the same index in the metadata. Spot prices come from `getSpotAssetContexts()`. Spot contexts can be in a different order from the Spot metadata, so the program matches them by coin name and translates token indexes into readable pairs.

Files created with `--out` are never overwritten.

## List prices across Hyperliquid markets {#markets}

```sh
node hyperliquid-price-api.mts markets --market perpetual --format csv --out exports/perpetuals.csv
node hyperliquid-price-api.mts markets --market spot --limit 50 --format table
node hyperliquid-price-api.mts markets --market hip3 --dex xyz --limit 50
node hyperliquid-price-api.mts markets --market all --limit 100000 --format csv --out exports/all-prices.csv
```

The default limit for `markets` is 100. During an unrestricted scan, the program skips a perpetual DEX if its request fails and prints the error. If you select DEXs explicitly with `--dex`, a failed request stops the command.

## Compare Hyperliquid Spot and perpetual prices {#basis}

```sh
node hyperliquid-price-api.mts basis --coins HYPE,PURR --format table
```

`basis` compares main-DEX perpetual markets with Spot markets that have the same base token name and quote currency. The `differencePercent` field is the perpetual price minus the Spot price, divided by the Spot price. Each row identifies whether its perpetual and Spot values came from mid prices or mark prices.

## Convert amounts using Hyperliquid prices {#convert}

```sh
node hyperliquid-price-api.mts convert --coins HYPE --amount 10 --into BTC
```

This calculates the value of 10 HYPE in the shared quote currency and divides that value by the BTC price. Both markets must use the same quote currency. The conversion is an estimate from current prices and does not place an order.

## Get historical Hyperliquid prices {#history}

```sh
node hyperliquid-price-api.mts history --coins HYPE/USDC --interval 1h --periods 24 --format csv --out exports/hype-hourly.csv
node hyperliquid-price-api.mts history --coins BTC --interval 1d --from 2026-12-01 --to 2026-12-08
node hyperliquid-price-api.mts at --at 2026-12-28T12:00:00Z --coins BTC,ETH,HYPE --format table
```

Replace the example dates with dates within Hyperliquid's retained candle history. Dates without a time refer to midnight UTC. Timestamps must include `Z` or a UTC offset.

`history` downloads the candles for one market. Supported intervals are `1m`, `3m`, `5m`, `15m`, `30m`, `1h`, `2h`, `4h`, `8h`, `12h`, `1d`, `3d` and `1w`. The `closed` field is false for a candle that is still open.

`at` returns the candle containing the requested timestamp for each selected market. Without `--interval`, it chooses the shortest interval expected to retain that timestamp. Hyperliquid retains only the most recent 5,000 candles for each market and interval. If no candle contains the timestamp, the row has `available: false`.

## Stream Hyperliquid prices and price alerts {#stream}

```sh
node hyperliquid-price-api.mts stream --coins BTC,HYPE,HYPE/USDC,xyz:AAPL --seconds 60
node hyperliquid-price-api.mts stream --coins BTC,HYPE --above BTC=100000 --below HYPE=50 --move 0.5 --seconds 300 --out exports/price-stream.jsonl
node hyperliquid-price-api.mts serve --coins BTC,ETH,HYPE,HYPE/USDC --above HYPE=100 --port 8796
```

The program subscribes to `activeAssetCtx` for up to 20 markets. Perpetual updates arrive on `activeAssetCtx`, and Spot updates arrive on `activeSpotAssetCtx`. The terminal prints the latest prices every five seconds and prints alerts as they occur. A recording made with `--out` stores every WebSocket price update and every alert as JSON Lines.

Repeat `--above` or `--below` to define several thresholds. Each threshold must refer to a market included in `--coins`. If the initial REST price already meets a threshold, the program emits an alert at startup. A threshold alert repeats only after the price leaves that condition and meets it again. With `--move 0.5`, the program emits an alert when a price moves at least 0.5 percent from the initial price or from the price of the previous movement alert for that market.

The dashboard at `http://127.0.0.1:8796` shows live prices and the latest 100 alerts. It also serves `/api/snapshot` as JSON and `/api/prices.csv` as a download. The server listens only on localhost. Press Ctrl+C to stop it.

## Hyperliquid price API questions {#faq}

### How do I get the HYPE price from the Hyperliquid API?

Run `current --coins HYPE` for the HYPE perpetual or `current --coins HYPE/USDC` for the HYPE Spot pair.

For HYPE prices from 10 exchanges, HYPE charts and market capitalisation, see the [HYPE price API](/guides/hype-api).

### Does the Hyperliquid price API need an API key?

No. All commands read public market data.

### Can I get Hyperliquid testnet prices?

Add `--testnet` to any command. Testnet Spot identifiers and listed markets can differ from mainnet, so use readable Spot pair names when switching networks.

## Complete Hyperliquid price program {#complete-program}

<<< @/../examples/hyperliquid-price-api.ts

## Related Hyperliquid price guides {#next-steps}

- [Read Hyperliquid order books](/guides/hyperliquid-order-book-api)
- [Read Hyperliquid funding rates](/guides/hyperliquid-funding-rate-api)
- [Read Hyperliquid Spot markets](/guides/hyperliquid-spot-api)
- [Screen crypto markets on 10 exchanges](/guides/crypto-market-screener-api)
- [Hyperliquid SDK overview](https://siebly.com/sdk/hyperliquid/)
- [Hyperliquid documentation home](https://docs.siebly.com/hyperliquid/)
- [Siebly SDKs](https://siebly.io/)
- [Build a price dashboard with the Hyperliquid JavaScript SDK](/guides/hyperliquid-javascript-sdk)
- [Build a Hyperliquid Telegram bot](/guides/hyperliquid-telegram-bot)

## Hyperliquid Oracle API guide {#hyperliquid-oracle-api}

To compare oracle, mark and mid prices and stream their differences, see the [Hyperliquid Oracle API guide](/guides/hyperliquid-oracle-api).

## Hyperliquid Status API guide {#hyperliquid-status-api}

To check API availability, measure latency and monitor market data freshness, see the [Hyperliquid Status API guide](/guides/hyperliquid-status-api).

## Hyperliquid Price Alerts API guide {#hyperliquid-price-alerts-api}

To monitor Hyperliquid prices and receive alerts, see the [Hyperliquid Price Alerts API guide](/guides/hyperliquid-price-alerts-api).

## Crypto heatmap API guide {#crypto-heatmap-api}

To draw Hyperliquid and other exchange markets as a treemap, see the [crypto heatmap API guide](/guides/crypto-heatmap-api).
