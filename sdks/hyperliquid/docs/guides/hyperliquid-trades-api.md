---
title: "Hyperliquid Trades API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Read Hyperliquid trades in TypeScript with @siebly/hyperliquid-api. Stream live trades, track large executions and the wallets behind them, calculate trading volume by price, and download a wallet's fills."
---

# Hyperliquid Trades API in TypeScript and Node.js

Hyperliquid publishes each trade with the addresses of the buyer and seller. The [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) SDK reads these trades without an API key. Use the [complete program](#complete-program) to record live time and sales, find the most active wallets in a market, and download the fills of a particular wallet.

See the [Hyperliquid API guide](/guides/hyperliquid-api-nodejs#hyperliquid-api-structure) for how trade streams relate to REST requests and signed actions.

## Install and get recent Hyperliquid trades {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/hyperliquid-api
```

Save the complete program as `hyperliquid-trades-api.mts`, then run:

```sh
node hyperliquid-trades-api.mts recent --coins BTC,ETH,HYPE --format table
node hyperliquid-trades-api.mts recent --coins HYPE/USDC,xyz:AAPL --min-value 1000 --format csv --out exports/hyperliquid-trades.csv
```

`recent` calls `getRecentTrades()` for up to 10 markets. Name a main-DEX perpetual as `BTC`, a Spot pair as `HYPE/USDC`, and a HIP-3 perpetual with its DEX prefix, such as `xyz:AAPL`. The SDK's `resolveAsset()` converts readable Spot names into the internal coin names used by trade requests.

| Output field | Meaning |
| --- | --- |
| `side` | `buy` when the buyer initiated the trade (Hyperliquid `B`), or `sell` when the seller initiated it (Hyperliquid `A`) |
| `price`, `size` | Execution price and quantity of the base asset |
| `value` | `price` multiplied by `size`, in the market's quote or collateral currency |
| `buyer`, `seller` | First and second addresses in Hyperliquid's `users` array |
| `id` | Combined trade time, market and trade ID, used to remove duplicates |
| `hash` | Transaction hash returned by Hyperliquid |

Filter public trades with `--min-value`, `--side buy` or `--side sell`, and `--wallet`. Files written with `--out` are created only if the path does not already exist.

## Calculate buy and sell volume and VWAP {#summary}

```sh
node hyperliquid-trades-api.mts summary --coins BTC,ETH --large 50000 --format table
node hyperliquid-trades-api.mts levels --coins BTC --bucket 10 --format table
```

The summary counts each trade once. `deltaValue` is buyer-initiated trade value minus seller-initiated trade value. The volume-weighted average price, `vwap`, is the total trade value divided by the total quantity. Totals stay separate for each market because HIP-3 and Spot markets can use different quote currencies.

`levels` groups trades into price ranges and sorts the ranges by traded value. Without `--bucket`, the program chooses a range width based on the magnitude of a price in that market.

## Find the wallets behind Hyperliquid trades {#wallets}

```sh
node hyperliquid-trades-api.mts wallets --coins BTC,ETH --limit 20 --format table
node hyperliquid-trades-api.mts counterparties --coins BTC --limit 5 --format table
```

`wallets` ranks addresses separately for each market by the value they bought and sold. `netSize` is the quantity bought minus the quantity sold within the trades being analysed.

For one perpetual market, `counterparties` also calls `getPerpAccountSummary()` for up to 10 of those wallets. It adds each wallet's current position, entry price and liquidation price on the DEX where the market trades. Use perpetual markets for this command.

## Download a wallet's Hyperliquid trade history {#history}

```sh
WALLET=0x0000000000000000000000000000000000000001
node hyperliquid-trades-api.mts history --wallet "$WALLET" --hours 24 --format csv --out exports/wallet-fills.csv
node hyperliquid-trades-api.mts history --wallet "$WALLET" --coins BTC --from 2026-12-01 --to 2026-12-02 --format jsonl
```

Replace the example wallet address and dates with your own selection. `history` exports every matching fill in the requested range, without applying `--limit`.

`getUserFillsByTime()` returns at most 2,000 fills per request. The program continues from the timestamp of the last fill and removes overlapping records. It warns if pagination stops early. Hyperliquid makes only a wallet's 10,000 most recent fills available through this endpoint.

Each wallet fill includes `direction`, such as `Open Long`, the position before the fill, and the closed profit or loss. The `liquidity` field comes from `crossed`: a fill that crossed the order book is a taker fill, otherwise it is a maker fill.

## Stream and record live Hyperliquid trades {#stream}

```sh
node hyperliquid-trades-api.mts stream --coins BTC,HYPE,HYPE/USDC --seconds 300 --out exports/trades.jsonl
node hyperliquid-trades-api.mts stream --coins BTC --large 100000 --min-value 100000 --seconds 60
node hyperliquid-trades-api.mts watch --wallet 0x0000000000000000000000000000000000000001 --coins BTC --seconds 300 --out exports/wallet.jsonl
```

`stream` starts with recent REST trades and then subscribes to the `trades` WebSocket channel. It prints each new trade as one JSON line and sets `large` to true when the trade value reaches `--large`, which defaults to 50,000. `watch` subscribes to `userFills` for one wallet and includes the initial snapshot sent by Hyperliquid.

The recording contains only trades that pass your filters. Stop a stream with Ctrl+C to close the WebSocket and finish writing the file.

## Analyse recorded Hyperliquid trades {#analyse}

```sh
node hyperliquid-trades-api.mts analyse --input exports/trades.jsonl --report markets --format table
node hyperliquid-trades-api.mts analyse --input exports/trades.jsonl --input exports/trades-2.jsonl --coins BTC --report wallets
node hyperliquid-trades-api.mts analyse --input exports/trades.jsonl --coins BTC --report levels --bucket 25 --format csv
```

Analysis reads public recordings without making network requests. Repeat `--input` to combine several files. Overlapping trades are counted once. Set `--report` to `markets`, `wallets`, `levels` or `trades`. Files recorded by `watch` and exports made by `history` contain wallet fills and have a different format.

## Open a live Hyperliquid trades dashboard {#dashboard}

```sh
node hyperliquid-trades-api.mts serve --coins BTC,ETH,HYPE --large 50000 --port 8797
```

Open `http://127.0.0.1:8797` to see market totals, large trades, active wallets and the latest trades. The dashboard updates every second and offers a CSV download. JSON is available at `/api/snapshot`. The server listens only on localhost and runs until you press Ctrl+C unless you set `--seconds`.

Live summaries keep the latest 20,000 matching trades in memory. A recording started with `--out` keeps every matching trade received during the session. Older trades can be dropped from memory, including from the set used to detect duplicates, during a long-running stream.

## Hyperliquid trades API questions {#faq}

### Can I download all historical trades for a Hyperliquid market?

The public REST method returns only recent trades. Record the WebSocket stream to build a longer history for a market. For a specific wallet, use `history`.

### Does reading Hyperliquid trades require an API wallet?

No. Wallet trade history and public market trades can be read without signing a request.

### How do I read Hyperliquid Testnet trades?

Add `--testnet` to a command. Some markets listed on Mainnet are unavailable on Testnet.

## Complete Hyperliquid trades API program {#complete-program}

<<< @/../examples/hyperliquid-trades-api.ts

## Related Hyperliquid trading data {#next-steps}

- [Read crypto trades from 10 exchanges](/guides/crypto-trades-api)
- [Read Hyperliquid order books](/guides/hyperliquid-order-book-api)
- [Read Hyperliquid prices](/guides/hyperliquid-price-api)
- [Calculate Hyperliquid profit and loss](/guides/hyperliquid-pnl-api)
- [Hyperliquid SDK overview](https://siebly.com/sdk/hyperliquid/)
- [Hyperliquid documentation home](https://docs.siebly.com/hyperliquid/)
- [Siebly SDKs](https://siebly.io/)
- [Stream Hyperliquid trades with the Hyperliquid JavaScript SDK](/guides/hyperliquid-javascript-sdk)

## Hyperliquid Whale Tracker API guide {#hyperliquid-whale-tracker-api}

To discover wallets behind large trades and read their positions, see the [Hyperliquid Whale Tracker API guide](/guides/hyperliquid-whale-tracker-api).

## Hyperliquid Volume API guide {#hyperliquid-volume-api}

To compare trading volume and find volume spikes, see the [Hyperliquid Volume API guide](/guides/hyperliquid-volume-api).

## Hyperliquid Order Flow API guide {#hyperliquid-order-flow-api}

To calculate cumulative volume delta and build footprint charts, see the [Hyperliquid Order Flow API guide](/guides/hyperliquid-order-flow-api).
