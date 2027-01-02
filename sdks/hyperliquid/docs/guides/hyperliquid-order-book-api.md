---
title: "Hyperliquid order book API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Read the Hyperliquid L2 order book in TypeScript and Node.js. Get perpetual, Spot and HIP-3 market depth, group price levels, estimate execution, record history and stream live books and best bids and offers."
---

# Hyperliquid order book API in TypeScript and Node.js

Use [the Hyperliquid SDK from Siebly](https://www.npmjs.com/package/@siebly/hyperliquid-api) to read Hyperliquid's L2 order book. The [complete program](#complete-program) supports perpetual, Spot and HIP-3 markets, grouped price levels, execution estimates, historical recordings and a live dashboard. It uses public market data and needs no wallet or API key.

## Install and get a Hyperliquid L2 order book {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/hyperliquid-api
```

Save the complete program as `hyperliquid-order-book-api.mts`, then run:

```sh
node hyperliquid-order-book-api.mts book --markets BTC --levels 5 --format table
node hyperliquid-order-book-api.mts book --markets BTC,HYPE/USDC,xyz:AAPL --format csv --out exports/books.csv
node hyperliquid-order-book-api.mts depth --markets BTC,ETH,SOL
```

`resolveAsset()` converts market names into the identifiers Hyperliquid uses. For example, `HYPE/USDC` resolves to Spot market `@107`. Use BTC or ETH for native perpetuals and prefix HIP-3 markets with their DEX, as in `xyz:AAPL`. You can request up to ten markets at once.

`getOrderBook()` returns up to 20 levels on each side. The first array in `levels` contains bids and the second contains asks. Each [order book level](/api/interfaces/OrderBookLevel) has:

| Field | Meaning |
| --- | --- |
| `px` | Price |
| `sz` | Resting size in the base asset |
| `n` | Number of orders at that price level |

JSON output includes cumulative size and notional value for each level, starting from the best price. The `--levels` option changes how many levels are displayed. Summary statistics still use every returned level.

The spread is the best ask minus the best bid. The program divides this difference by the midpoint and multiplies by 10,000 to give the spread in basis points. `imbalance` is `(bidSize - askSize) / (bidSize + askSize)`, ranging from -1 to 1. These fields are `null` when there is insufficient data to calculate them.

## Group Hyperliquid order book prices {#aggregation}

```sh
node hyperliquid-order-book-api.mts book --markets BTC --sig 3
node hyperliquid-order-book-api.mts book --markets BTC --sig 5 --mantissa 2
node hyperliquid-order-book-api.mts aggregate --markets BTC --format table
```

`--sig` sets `nSigFigs` to group prices by significant figures, using 2, 3, 4 or 5. Fewer significant figures cover a wider price range within the same 20 levels. `--mantissa` accepts 1, 2 or 5 and only works with `--sig 5`.

`aggregate` requests the full-precision book and six grouped versions. Each request is a separate snapshot, so compare their timestamps as well as their depth. For the actual best bid and ask, use the full-precision book or the `bbo` stream.

## Estimate execution against the Hyperliquid order book {#estimate}

```sh
node hyperliquid-order-book-api.mts estimate --markets BTC --quantity 0.1
node hyperliquid-order-book-api.mts estimate --markets HYPE/USDC --notional 1000
node hyperliquid-order-book-api.mts estimate --markets BTC --notional 50000 --limit-price 50000
```

`estimate` calculates both a buy through the asks and a sell through the bids. Supply either a base-asset `--quantity` (default 0.01) or a quote-asset `--notional`. An optional `--limit-price` stops the calculation before any level beyond that price. The same limit applies to both directions, so a buy below the market or a sell above it can return no fill.

The estimate always uses a full-precision book. If the returned levels cannot fill the request, `complete` is false and `remaining` shows the unfilled amount in the requested unit. The calculation does not submit an order or round to Hyperliquid's order-size rules.

## Compare resting depth with recent Hyperliquid trades {#flow}

```sh
node hyperliquid-order-book-api.mts flow --markets BTC
```

`flow` reads the order book and calls `getRecentTrades()`. It totals the returned trades by aggressor side: `B` for buy and `A` for sell. The result includes the first and last timestamps from the returned trades.

## Record and analyse Hyperliquid order book history {#history}

```sh
node hyperliquid-order-book-api.mts record --markets BTC,ETH --sig 3 --interval 10 --count 30 --out exports/books.jsonl
node hyperliquid-order-book-api.mts analyse --input exports/books.jsonl --format table
node hyperliquid-order-book-api.mts analyse --input exports/books.jsonl,exports/more-books.jsonl --markets BTC --format csv
```

`record` saves full responses as JSON Lines. Its defaults are ten snapshots, ten seconds apart; the minimum interval is two seconds. Ctrl+C stops recording and keeps the snapshots already saved.

`analyse` calculates average and maximum spreads and average depth and imbalance. It separates markets and aggregation settings, ignores duplicate timestamps within each group and rejects files that mix mainnet and testnet. Files created with `--out` are never overwritten.

## Stream Hyperliquid order books and best bids over WebSocket {#stream}

```sh
node hyperliquid-order-book-api.mts stream --markets BTC,ETH --seconds 60
node hyperliquid-order-book-api.mts stream --markets BTC --fast --seconds 60 --out exports/live.jsonl
node hyperliquid-order-book-api.mts serve --markets BTC,HYPE/USDC,xyz:AAPL --notional 1000 --port 8796
```

The program loads an initial REST snapshot, then subscribes to three WebSocket channels:

| Channel | Data |
| --- | --- |
| `l2Book` | A replacement order book. Supports `--sig` and `--mantissa`; `--fast` returns five levels per side |
| `bbo` | Best bid and best offer at full precision |
| `trades` | Trades, counted separately by buy and sell side |

Each WebSocket `l2Book` message replaces the previous book. The dashboard and stream retain separate data for the depth book and the best bid and offer, and discard messages older than the stored data.

Open `http://127.0.0.1:8796` for the dashboard. Select a market to see both sides of its book, execution estimates and trade totals. The same server provides JSON at `/api/snapshot` and CSV at `/api/order-books.csv`. It listens only on localhost. Press Ctrl+C to stop, or pass `--seconds` to stop automatically.

`stream` and `serve` can record all three channels to one JSON Lines file. When analysing that file, the program uses the order book entries and skips quote and trade entries.

## Frequently asked questions {#faq}

### Does the Hyperliquid order book API need authentication?

No. Read the L2 order book, or subscribe to best bids and offers and public trades, without credentials.

### Can I download a historical Hyperliquid order book?

The requests in this program return current books. Record them with `record` or with `stream --out` to build a local history.

### How do I use the Hyperliquid testnet order book?

Add `--testnet` to a command that connects to Hyperliquid.

## Complete Hyperliquid order book program {#complete-program}

<<< @/../examples/hyperliquid-order-book-api.ts

## Related Hyperliquid market data guides {#next-steps}

- [Hyperliquid scalping bot](/guides/hyperliquid-scalping-bot)
- [Compare order books across 10 exchanges](/guides/crypto-order-book-api)
- [Stream Hyperliquid market data](/guides/websockets)
- [Read Hyperliquid Spot markets](/guides/hyperliquid-spot-api)
- [Place and cancel Hyperliquid orders](/guides/orders)
- [Handle Hyperliquid rate limits](/guides/rate-limits)
- [Hyperliquid SDK overview](https://siebly.com/sdk/hyperliquid/)
- [Hyperliquid documentation home](https://docs.siebly.com/hyperliquid/)
- [Siebly SDKs](https://siebly.io/)
- [Display a live order book with the Hyperliquid JavaScript SDK](/guides/hyperliquid-javascript-sdk)
