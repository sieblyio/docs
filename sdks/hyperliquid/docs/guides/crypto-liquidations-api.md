---
title: "Crypto Liquidations API: Hyperliquid, Binance and More in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Build a crypto liquidations API client in TypeScript. Stream real-time liquidations, read Hyperliquid liquidation history and export long and short liquidation data with the Siebly SDKs."
---

# Crypto Liquidations API in TypeScript {#crypto-liquidations-api}

A liquidation occurs when an exchange closes a leveraged position because the account no longer meets its margin requirements. Liquidation data records the market, time, size and whether a long or short position was closed.

This guide uses the [@siebly/hyperliquid-api](https://www.npmjs.com/package/@siebly/hyperliquid-api) Hyperliquid TypeScript SDK and other SDKs from [Siebly](https://siebly.io/) to collect liquidation data in one format. The [complete program](#complete-program) downloads recent history, streams live events, reads liquidations for your own account, calculates totals and serves a local dashboard.

| Data | Exchange | SDK method |
| --- | --- | --- |
| Hyperliquid wallet liquidations | Hyperliquid | `getUserNonFundingLedgerUpdates()` |
| Recent public history | HTX | `getLinearSwapLiquidationOrders()` |
| Recent public history | Bitget | `getLiquidations()` |
| Live public stream | Binance USD-M futures | `subscribeAllLiquidationOrders()` |
| Live public stream | Bybit linear contracts | `subscribeV5()` with `allLiquidation` |
| Live public stream | OKX swaps | `subscribe()` with `liquidation-orders` |
| Your Binance futures liquidations | Binance USD-M futures | `getForceOrders()` |

## Install and download liquidation history {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api @siebly/htx-api
```

Save the complete program as `crypto-liquidations-api.mts` and run:

```sh
node crypto-liquidations-api.mts history --asset BTC,ETH --exchange htx,bitget
node crypto-liquidations-api.mts history --asset BTC,ETH,SOL --pages 3 --out data/liquidations.jsonl
```

These requests are public and need no API key. The default assets are BTC and ETH, and the default exchanges for history are HTX and Bitget. Each page is requested backwards towards older records, with up to 20 pages per asset and exchange. If one exchange request fails, the program reports the error, saves the other results and exits with a non-zero status.

Save to a `.jsonl` file to reuse the records with `summary` and `serve`. Add `--append` to merge new historical records into an existing JSONL file without duplicating records. You can also export directly to `.csv` or `.json`, or choose `--format table`, `--format json`, `--format jsonl` or `--format csv`.

## Read Hyperliquid liquidation history {#hyperliquid}

```sh
node crypto-liquidations-api.mts hyperliquid --wallet 0xYOUR_PUBLIC_WALLET_ADDRESS --days 30
node crypto-liquidations-api.mts hyperliquid --wallet 0xYOUR_PUBLIC_WALLET_ADDRESS --asset BTC --out data/hyperliquid.jsonl
```

Replace the example address with a public Hyperliquid wallet address, or set `HYPERLIQUID_ACCOUNT_ADDRESS`. No private key is required. The program reads the wallet's non-funding ledger, keeps entries whose type is `liquidation` and lists each liquidated position. A positive position size is a long position and a negative size is a short position.

The default range is 30 days and the maximum is 365 days. Without `--asset`, every asset in that wallet's liquidations is included. Values are in USDC. The ledger does not include a liquidation price, so `price` is `null`. If one ledger entry liquidated several positions, the program leaves each `value` as `null` rather than splitting the combined value between them.

## Stream real-time crypto liquidations {#stream}

```sh
node crypto-liquidations-api.mts stream --asset BTC,ETH,SOL --seconds 300 --out data/live.jsonl
node crypto-liquidations-api.mts stream --asset all --exchange binance,okx --seconds 600 --out data/live.jsonl --append
```

The stream prints JSON Lines unless you specify `--out`. It stops after 60 seconds by default; use `--seconds` to change the duration or press Ctrl+C to stop early. The program closes all WebSocket connections and finishes pending writes before exiting. Bybit requires a list of specific assets. All-asset streaming covers Binance and OKX USDT contracts.

Filter as you collect with `--side long` or `--side short`, and `--minValue` for a minimum liquidation value:

```sh
node crypto-liquidations-api.mts stream --asset BTC,ETH --side long --minValue 10000
```

Public streams can differ in coverage. Binance, for example, publishes only the latest liquidation order for each symbol within a 1,000 millisecond window. Events that occur while the program is stopped are not added retrospectively, so treat the totals as totals of the records you collected.

## How liquidation sides and quantities are normalised {#normalise}

The `side` field always describes the position that was liquidated. Closing a long position means selling, and closing a short position means buying, so the program reverses the forced order side reported by Binance and HTX. Bybit and Bitget report the position side directly: `Buy` means a long position was liquidated and `Sell` means a short position was liquidated. OKX provides `posSide`; in net mode, the program derives the position from the order side.

| Field | Meaning |
| --- | --- |
| `time` | Time of the liquidation; JSONL stores Unix milliseconds |
| `exchange`, `asset`, `symbol` | Exchange, base asset and exchange market name |
| `side` | `long`, `short` or `unknown` |
| `quantity` | Amount of the base asset |
| `price` | Price reported by the exchange, which may be an execution price or a bankruptcy price |
| `value` | Liquidated notional value, or `null` when unavailable |
| `currency` | Currency of `value` |
| `id` | Identifier used to remove duplicate records for the same exchange |

OKX reports liquidations in contracts. The program reads contract specifications with `getInstruments()` and multiplies the contract count by `ctVal` and `ctMult`. For HTX, it divides the reported turnover by the price to obtain the base asset quantity.

## Summarise long and short liquidations {#summary}

```sh
node crypto-liquidations-api.mts summary --input data/liquidations.jsonl --group exchange
node crypto-liquidations-api.mts summary --input data/live.jsonl --group asset --out exports/by-asset.csv
node crypto-liquidations-api.mts summary --input data/live.jsonl --group time --minutes 5 --format json
```

Group saved records by `exchange`, `asset`, `side` or `time`. Time groups use UTC and default to 60 minutes. Each summary shows the number of liquidations, long and short values, total value, largest liquidation and the number of records without a value. USDT and USDC totals remain separate. Filter a summary with `--asset`, `--exchange`, `--side` and `--minValue`.

## Read your Binance futures liquidations {#binance-account}

Set `BINANCE_API_KEY` and `BINANCE_API_SECRET` in your environment, then run:

```sh
node crypto-liquidations-api.mts binance-account --asset BTC,ETH --days 7
```

Use a read-only API key with the minimum permissions required, and restrict it with a strict IP whitelist. Do not enable trading or withdrawals for this task. The command returns only executed liquidation orders, excludes auto-deleveraging orders, and warns if Binance reaches its limit of 100 orders for an asset.

## Run a local crypto liquidations dashboard {#dashboard}

```sh
node crypto-liquidations-api.mts serve --input data/live.jsonl --port 3000
```

Open `http://127.0.0.1:3000`. The localhost dashboard filters by exchange and position side, downloads CSV and refreshes every five seconds while another process appends streamed events to a JSONL file.

## Frequently asked questions {#faq}

### Is there a free crypto liquidations API?

Yes. The public history and WebSocket streams in this guide do not require an API key. Only the Binance account command uses credentials.

### How do I get Hyperliquid liquidations with the API?

Read the wallet's ledger with `getUserNonFundingLedgerUpdates()` and filter for `liquidation` entries. See the [Hyperliquid margin guide](/guides/hyperliquid-margin-api) to monitor current margin, or the [Hyperliquid positions guide](/guides/hyperliquid-positions-api) to read open positions and their liquidation prices.

### What is the difference between long and short liquidations?

A long liquidation forcibly sells a position that benefited from rising prices. A short liquidation forcibly buys back a position that benefited from falling prices.

## Complete crypto liquidations API program {#complete-program}

<<< @/../examples/crypto-liquidations-api.ts

## Where to go next {#next-steps}

- [Draw a crypto liquidation heatmap by time and price](/guides/crypto-liquidation-heatmap-api)
- [Get started with the Hyperliquid API](/guides/hyperliquid-api-nodejs)
- [Explore Siebly SDKs for other exchanges](https://siebly.com/)
- [Use the Hyperliquid crypto futures API](/guides/crypto-futures-api)
- [Use the Binance futures API](https://docs.siebly.com/binance/guides/futures-api.html)
