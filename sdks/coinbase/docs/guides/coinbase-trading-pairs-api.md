---
title: "Coinbase Trading Pairs API: Symbols, Tick Sizes and Minimum Orders in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "List Coinbase trading pairs in TypeScript with coinbase-api. Get symbols, price tick sizes, quantity increments and minimum orders, and detect new or removed Spot markets."
faq:
  - q: "How do I get a list of Coinbase trading pairs?"
    a: "Call CBAdvancedTradeClient.getPublicProducts() and filter the returned Spot markets. The list command in this program returns active pairs and supports filters by base asset, quote asset and search text."
  - q: "Does the Coinbase trading pairs API need an API key?"
    a: "No. This program reads public Coinbase market specifications. It does not access an account or place orders."
  - q: "How do I find the Coinbase tick size and minimum order size?"
    a: "Run lookup with a symbol or a pair such as BTC/USD. The result contains priceTick, sizeStep, minSize and minValue. A field is null when the exchange does not provide that rule."
  - q: "How can I detect new or removed Coinbase trading pairs?"
    a: "Save all pairs, including inactive ones, with snapshot. Run diff later to compare the saved snapshot with current data or with another snapshot."
---

# Coinbase Trading Pairs API: Symbols, Tick Sizes and Minimum Orders in TypeScript

Use the Coinbase trading pairs API to find which cryptocurrencies you can trade and which price and size rules apply to each market. This program uses [`coinbase-api`](https://www.npmjs.com/package/coinbase-api), the Coinbase TypeScript SDK from [Siebly](https://siebly.com/), to read public Spot market specifications without an API key.

## Install the Coinbase TypeScript SDK {#install}

Use Node.js 24 or later.

```sh
npm install coinbase-api
```

Save the [complete program](#complete-program) as `coinbase-trading-pairs-api.mts`.

## List and filter Coinbase trading pairs {#list}

```sh
node coinbase-trading-pairs-api.mts list --quote USD --format table --limit 20
node coinbase-trading-pairs-api.mts list --base BTC,ETH --inactive --format csv --limit 1000 --out coinbase-pairs.csv
node coinbase-trading-pairs-api.mts summary
```

The `list` command reads `CBAdvancedTradeClient.getPublicProducts()`. It returns active pairs sorted by pair name, with 100 results by default. Use `--offset` to read the next page and `--inactive` to include halted, disabled or otherwise inactive markets. `--base` and `--quote` accept comma-separated assets. `--search` matches part of a symbol, pair or asset name.

`summary` counts active and inactive pairs and groups them by quote asset, base asset and market status.

## Get Coinbase symbols and trading rules {#lookup}

```sh
node coinbase-trading-pairs-api.mts lookup --pair BTC/USD
node coinbase-trading-pairs-api.mts lookup --pair BTC-USD
```

| Field | Meaning |
| --- | --- |
| `symbol` | Symbol used by Coinbase for the market |
| `pair` | Base and quote assets separated by a slash |
| `active`, `status` | Whether Spot trading is active, and the reported market status |
| `priceTick` | Increment between permitted prices |
| `sizeStep` | Increment between permitted order sizes, in the base asset |
| `minSize` | Minimum order size in the base asset |
| `minValue` | Minimum order value in the quote asset |

A rule that the exchange does not report is `null`.

## Round a Coinbase order price and size {#prepare}

```sh
node coinbase-trading-pairs-api.mts prepare --pair BTC/USD --side buy --price 90000.123 --budget 100
node coinbase-trading-pairs-api.mts prepare --pair ETH/USD --side sell --price 3000.123 --size 0.123456
```

Pass either `--size` in the base asset or `--budget` in the quote asset. The program rounds buy prices down and sell prices up to a permitted price increment, and rounds the size down. It then checks the market status and minimum order requirements. This command only prepares and checks the values; it does not place an order. It exits with code 2 when the proposed order fails a check.

## Detect Coinbase listings, delistings and rule changes {#changes}

```sh
node coinbase-trading-pairs-api.mts snapshot --out coinbase-pairs-before.json
node coinbase-trading-pairs-api.mts diff --from coinbase-pairs-before.json
node coinbase-trading-pairs-api.mts snapshot --out coinbase-pairs-after.json
node coinbase-trading-pairs-api.mts diff --from coinbase-pairs-before.json --to coinbase-pairs-after.json
```

A snapshot stores every pair, including inactive ones. `diff` matches pairs by their exchange symbol and reports added pairs, removed pairs and changes to status or trading rules. Passing both `--from` and `--to` compares two saved snapshots without making an API request.

## Serve Coinbase trading pairs over HTTP {#serve}

```sh
node coinbase-trading-pairs-api.mts serve --port 8787
curl "http://127.0.0.1:8787/pairs?quote=USD&limit=20"
curl --get --data-urlencode "pair=BTC/USD" http://127.0.0.1:8787/pairs/lookup
```

The server listens on `127.0.0.1` and caches the market list for 60 seconds. Stop it with Ctrl+C.

## Export Coinbase trading pairs {#export}

`list` and `lookup` support `--format json`, `--format csv` and `--format table`. Other commands return JSON. Add `--out <file>` to save any command output except the server output. The program refuses to overwrite an existing file.

## Coinbase Trading Pairs API questions {#faq}

### How do I get a list of Coinbase trading pairs?

Call CBAdvancedTradeClient.getPublicProducts() and filter the returned Spot markets. The list command in this program returns active pairs and supports filters by base asset, quote asset and search text.

### Does the Coinbase trading pairs API need an API key?

No. This program reads public Coinbase market specifications. It does not access an account or place orders.

### How do I find the Coinbase tick size and minimum order size?

Run lookup with a symbol or a pair such as BTC/USD. The result contains priceTick, sizeStep, minSize and minValue. A field is null when the exchange does not provide that rule.

### How can I detect new or removed Coinbase trading pairs?

Save all pairs, including inactive ones, with snapshot. Run diff later to compare the saved snapshot with current data or with another snapshot.

## Coinbase Trading Pairs API program {#complete-program}

<<< @/../examples/coinbase-trading-pairs-api.ts

## Related guides {#related}

- [Coinbase Spot API](/guides/coinbase-spot-api)
- [Coinbase Price API](/guides/coinbase-price-api)
- [Coinbase Volume API](/guides/coinbase-volume-api)
- [Compare crypto trading pairs across 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-trading-pairs-api.html)
- [Siebly crypto exchange SDKs](https://siebly.com/)
