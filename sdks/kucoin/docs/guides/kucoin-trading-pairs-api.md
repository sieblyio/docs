---
title: "KuCoin API trading pairs and currencies in Node.js and TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Use the KuCoin API in TypeScript to list trading pairs, read currency networks, find new listings and delistings, round orders to KuCoin increments and track changes with the Siebly SDK."
---

# KuCoin trading pairs and currencies API in Node.js and TypeScript {#kucoin-trading-pairs-api}

Get every KuCoin trading pair with its current price, spread and order limits using the [`kucoin-api`](https://www.npmjs.com/package/kucoin-api) KuCoin TypeScript SDK from [Siebly](https://siebly.io/). The [complete program](#complete-program) also maps assets to spot and futures symbols, reads deposit and withdrawal networks, follows new listings and detects changes to the market catalogue.

## Install and list KuCoin trading pairs {#install}

Use Node.js 24 or later.

```sh
npm install kucoin-api
```

Save the complete program as `kucoin-trading-pairs-api.mts` and run:

```sh
node kucoin-trading-pairs-api.mts pairs --quote USDT --limit 10 --format table
node kucoin-trading-pairs-api.mts pairs --base BTC,ETH --out exports/pairs.csv
node kucoin-trading-pairs-api.mts pairs --quote USDT --sort gainers --exclude-warnings --format table
```

The program combines `getSymbols()` and `getTickers()`. Public data requires no API key. Only pairs that are enabled for trading are shown unless you add `--all`. Filter with `--quote`, `--base`, `--market`, `--search` or `--margin`. The `warning` field indicates a pair that KuCoin marks with a special treatment warning.

Results are sorted by 24-hour turnover by default. Turnover is measured in each pair's quote currency, so set `--quote` to compare pairs in the same unit. Other values for `--sort` are `symbol`, `gainers`, `losers` and `spread`. The default limit is 100 rows.

## Find spot and futures symbols for an asset {#lookup}

```sh
node kucoin-trading-pairs-api.mts lookup --base BTC --format table
```

KuCoin uses `BTC-USDT` for spot and symbols such as `XBTUSDTM` for Bitcoin futures. `lookup` finds both and shows the price step, quantity step and futures contract multiplier. Read more in the [KuCoin Futures API guide](/guides/kucoin-futures-api).

## Get KuCoin currencies and networks {#networks}

```sh
node kucoin-trading-pairs-api.mts networks --currency BTC,USDT --out exports/networks.csv
node kucoin-trading-pairs-api.mts networks --chain erc20 --deposits --format table
node kucoin-trading-pairs-api.mts networks --currency SOL --withdrawals
```

Each row is one currency on one network. It includes whether deposits and withdrawals are enabled, the required confirmations, minimum amounts, the token contract address and whether a memo or tag is required. This command only reads public information; it never transfers funds.

## Round and check a KuCoin order {#round}

```sh
node kucoin-trading-pairs-api.mts round --symbol BTC-USDT --price 50000.123456 --quantity 0.00123456789
node kucoin-trading-pairs-api.mts round --symbol ETH-USDT --price 1500.555 --quantity 0.123456 --rounding nearest
```

The program adjusts the price and quantity to the pair's increments using exact decimal arithmetic. By default it rounds down. Set `--rounding` to `down`, `up` or `nearest`. It then checks whether trading is enabled and whether the quantity and order value are within KuCoin's limits. It does not send an order. See [KuCoin orders](/guides/orders) to place one.

## Find new KuCoin listings and delistings {#listings}

```sh
node kucoin-trading-pairs-api.mts listings --days 7 --format table
node kucoin-trading-pairs-api.mts announcements --type new-listings --limit 20
node kucoin-trading-pairs-api.mts announcements --type delistings --days 14 --out exports/delistings.csv
node kucoin-trading-pairs-api.mts auctions
```

`listings` returns spot pairs and futures contracts whose trading started within the last 30 days, or that are scheduled to start. Change this period with `--days`. Pairs without a reported start time do not appear here; use catalogue snapshots to detect those.

`announcements` pages through KuCoin announcements. Filter by `--type` (`latest-announcements`, `new-listings`, `delistings` or `product-updates`), by `--days`, or by text with `--search`. The search filter is applied after the requested number of announcements has been downloaded.

`auctions` reads public call auction data for pairs currently in a call auction. It returns no rows when no pair is in an auction. Pass `--symbol` to read one pair.

## Track changes to KuCoin markets {#changes}

```sh
node kucoin-trading-pairs-api.mts snapshot --out exports/catalogue-1.json
node kucoin-trading-pairs-api.mts compare --before exports/catalogue-1.json --format table
node kucoin-trading-pairs-api.mts compare --before exports/catalogue-1.json --kind network --out exports/network-changes.csv
```

A snapshot saves all spot pairs, futures contracts and currency networks, without prices, so that ordinary price movements do not appear as changes. `compare` checks the saved file against current data and reports added and removed entries and changed fields, such as disabled trading or suspended deposits. Pass `--after` to compare two saved files.

## Run a local KuCoin market dashboard {#dashboard}

```sh
node kucoin-trading-pairs-api.mts serve --port 3000
```

Open `http://127.0.0.1:3000`. The localhost dashboard provides `/api/pairs` and `/api/networks`. Filter pairs with `?quote=USDT`, `?base=ETH` or `?search=SOL`, and networks with `?currency=USDT`. Add `format=csv` to download CSV.

## Export results {#export}

Use `--format table`, `--format json`, `--format jsonl` or `--format csv`. With `--out`, the format follows the file extension. The program refuses to overwrite an existing file.

If you extend the program to read a private account, use an API key with only the minimum permissions needed, restrict it with a strict IP whitelist and never enable withdrawals.

## Frequently asked questions {#faq}

### How do I get all KuCoin trading pairs?

Call `getSymbols()` on `SpotClient`. To export every active pair, run `pairs --limit 100000 --out exports/all-pairs.csv`.

### Does the KuCoin API need a key to list currencies and trading pairs?

No. All commands in this guide use public endpoints.

## Complete trading pairs and currencies program {#complete-program}

<<< @/../examples/kucoin-trading-pairs-api.ts

## Where to go next {#next-steps}

- [Read KuCoin market data and historical candles](/guides/market-data)
- [Stream KuCoin WebSocket data](https://docs.siebly.com/kucoin/guides/websockets.html)
- [Work with KuCoin futures](/guides/kucoin-futures-api)
- [Explore Siebly SDKs for other exchanges](https://siebly.com/)
