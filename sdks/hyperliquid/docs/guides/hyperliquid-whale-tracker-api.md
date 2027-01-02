---
title: "Hyperliquid Whale Tracker API in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Build a Hyperliquid whale tracker in TypeScript with @siebly/hyperliquid-api. Find wallets behind large trades, read their positions and stream large trades over WebSocket."
faq:
  - q: "Can I track Hyperliquid whales without an API key?"
    a: "Yes. Hyperliquid publishes trade participants and wallet positions. This program uses public data and never needs a private key."
  - q: "What counts as a whale trade on Hyperliquid?"
    a: "The program treats a trade as large when its price multiplied by its size reaches the threshold you set. The default is 50,000 in the market quote currency."
  - q: "Does a Hyperliquid wallet address identify the trader?"
    a: "No. An address is only a public account identifier. One person can use several wallets, and a wallet can belong to a vault, market maker or other service."
  - q: "Does the whale tracker download every historical Hyperliquid trade?"
    a: "No. The initial scan reads each market's most recent public trades. Record the WebSocket stream to build a longer sample."
---

# Hyperliquid Whale Tracker API in TypeScript

A Hyperliquid whale tracker finds large trades and reads the public positions of the wallets involved. Use [@siebly/hyperliquid-api](https://www.npmjs.com/package/@siebly/hyperliquid-api), the Hyperliquid TypeScript SDK from [Siebly](https://siebly.com/), to discover these wallets, combine their positions across perpetual DEXs and record live trades.

## Install and find Hyperliquid whale trades {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/hyperliquid-api
```

Save the [complete program](#complete-program) as `hyperliquid-whale-tracker-api.mts`.

```sh
node hyperliquid-whale-tracker-api.mts scan --coins BTC,ETH,HYPE --min-value 50000 --format table
node hyperliquid-whale-tracker-api.mts scan --coins BTC --side sell --min-value 100000 --report trades
node hyperliquid-whale-tracker-api.mts scan --coins HYPE/USDC,xyz:TSLA --min-value 5000 --report markets
```

`scan` calls `getRecentTrades()` for up to ten main perpetual, Spot or HIP-3 markets. It multiplies each trade's price by its size and keeps trades at or above `--min-value`. The threshold is measured separately for each trade. Two sides of the same trade are counted once in market totals.

The `side` field describes the aggressor: `buy` means the incoming order bought, and `sell` means it sold. Filtering by side therefore selects trades initiated by buyers or sellers.

Wallet rankings include both the buyer and the seller in each matching trade. `buyValue` and `sellValue` are the wallet's totals within this sample, and `netBuyValue` is their difference. A wallet can appear in several markets. Do not combine values from markets quoted in different currencies without converting them first.

## Discover whale wallets and read their positions {#discover}

```sh
node hyperliquid-whale-tracker-api.mts discover --coins BTC,ETH,xyz:TSLA --min-value 25000 --limit 5
node hyperliquid-whale-tracker-api.mts discover --coins BTC --min-value 25000 --limit 5 --report positions --format table
```

`discover` ranks wallets by the total value of their matching trades, then reads up to ten of the highest-ranked wallets. It calls `getPerpAccountSummary()` for the main perpetual DEX and any HIP-3 DEX included in `--coins`, and `getSpotBalances()` for Spot balances. These positions cover the wallets' current open perpetual positions on those DEXs, including markets other than the ones used to discover them.

Use `--dexes main,xyz` to choose the perpetual DEXs explicitly, up to ten. `main` selects the main perpetual DEX.

## Read known Hyperliquid whale wallets {#positions}

```sh
node hyperliquid-whale-tracker-api.mts positions --wallets "$WALLET" --dexes main,xyz --near 10
node hyperliquid-whale-tracker-api.mts positions --wallets "$WALLET" --report exposure --format csv --out exposure.csv
```

Set `WALLET` to a public Hyperliquid address. Pass several addresses separated by commas, up to ten. No private key is required.

| Field | Meaning |
| --- | --- |
| `side`, `size` | Long or short position, and its signed size |
| `entryPrice` | Position entry price, or `null` if unavailable |
| `value` | Current position value |
| `leverage`, `marginMode` | Leverage and cross or isolated margin |
| `liquidationPrice` | Reported liquidation price, or `null` if unavailable |
| `liquidationDistancePercent` | Absolute distance between liquidation price and mark price, as a percentage of mark price |
| `nearLiquidation` | Whether that distance is within `--near`, which defaults to 10% |
| `unrealisedPnl` | Unrealised profit or loss reported by Hyperliquid |
| `fundingSinceOpen` | Cumulative funding reported since the position opened |

The exposure report groups the selected wallets' positions by market and totals long and short values. It describes only the wallets and DEXs you read. It is not a ranking of all Hyperliquid accounts.

If a market or account request fails, the program retains the successful results and exits with code 2 when other data remain available. JSON output includes the errors. A scan fails entirely if none of its markets can be read.

## Stream live Hyperliquid whale trades {#watch}

```sh
node hyperliquid-whale-tracker-api.mts watch --coins BTC,ETH,HYPE --min-value 100000 --seconds 300
node hyperliquid-whale-tracker-api.mts watch --coins BTC,ETH --min-value 10000 --seconds 600 --out whales.jsonl
```

`watch` subscribes to the `trades` WebSocket channel and writes each matching trade as a JSON line. Hyperliquid sends recent trades when a subscription starts, so the first messages can include trades from before the connection. The program removes duplicate trades using the market and trade ID. When the connection returns after a disconnection, it records a `reconnected` event; some trades may have been missed during that interval.

The stream stops after `--seconds` or when you press Ctrl+C, and writes a final wallet summary. The summary retains the latest 20,000 matching trades. A saved recording contains every trade written to it.

## Analyse a recorded Hyperliquid whale feed {#analyse}

```sh
node hyperliquid-whale-tracker-api.mts analyse --input whales.jsonl --min-value 100000 --report wallets --format table
node hyperliquid-whale-tracker-api.mts analyse --input whales.jsonl --min-value 50000 --report markets --format csv --out markets.csv
```

`analyse` reads a saved recording without making network requests. Set its threshold and side filter to narrow the recording further. It cannot restore trades that the original recording excluded.

## Export data and use Hyperliquid Testnet {#export}

`--format` accepts `json`, `csv` or `table`. JSON includes the full report; CSV and table output use the selected `--report`. `--limit` controls the number of returned trades and wallets. JSON discovery and positions reports retain all positions read for the selected wallets, while their CSV and table output applies the limit.

Files created with `--out` are never overwritten. Create any parent directory before running the program. Add `--testnet` to use Testnet; when analysing a Testnet recording, pass `--testnet` as well.

## Hyperliquid Whale Tracker API questions {#faq}

### Can I track Hyperliquid whales without an API key?

Yes. Hyperliquid publishes trade participants and wallet positions. This program uses public data and never needs a private key.

### What counts as a whale trade on Hyperliquid?

The program treats a trade as large when its price multiplied by its size reaches the threshold you set. The default is 50,000 in the market quote currency.

### Does a Hyperliquid wallet address identify the trader?

No. An address is only a public account identifier. One person can use several wallets, and a wallet can belong to a vault, market maker or other service.

### Does the whale tracker download every historical Hyperliquid trade?

No. The initial scan reads each market's most recent public trades. Record the WebSocket stream to build a longer sample.

## Hyperliquid Whale Tracker API program {#complete-program}

<<< @/../examples/hyperliquid-whale-tracker-api.ts

## More Hyperliquid API guides {#related}

- [Hyperliquid Whale Tracker on GitHub](https://github.com/harbourlark/hyperliquid-whale-tracker)
- [Hyperliquid Trades API](/guides/hyperliquid-trades-api)
- [Hyperliquid Positions API](/guides/hyperliquid-positions-api)
- [Hyperliquid Liquidations API](/guides/hyperliquid-liquidations-api)
- [Hyperliquid Wallet API](/guides/hyperliquid-wallet-api)
- [Siebly Hyperliquid SDK](https://siebly.io/)

## Crypto whale tracker API for 10 exchanges {#crypto-whale-tracker-api}

To detect large trades and order book walls across Hyperliquid and nine other exchanges, see the [crypto whale tracker API guide](/guides/crypto-whale-tracker-api).
