---
title: "HTX Trading Pairs API: Symbols, Tick Sizes and Minimum Orders in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "List HTX trading pairs in TypeScript with @siebly/htx-api. Get symbols, price tick sizes, quantity increments and minimum orders, and detect new or removed Spot markets."
faq:
  - q: "How do I get a list of HTX trading pairs?"
    a: "Call SpotClient.getTradingSymbols() and filter the returned Spot markets. The list command in this program returns active pairs and supports filters by base asset, quote asset and search text."
  - q: "Does the HTX trading pairs API need an API key?"
    a: "No. This program reads public HTX market specifications. It does not access an account or place orders."
  - q: "How do I find the HTX tick size and minimum order size?"
    a: "Run lookup with a symbol or a pair such as BTC/USDT. The result contains priceTick, sizeStep, minSize and minValue. A field is null when the exchange does not provide that rule."
  - q: "How can I detect new or removed HTX trading pairs?"
    a: "Save all pairs, including inactive ones, with snapshot. Run diff later to compare the saved snapshot with current data or with another snapshot."
---

# HTX Trading Pairs API: Symbols, Tick Sizes and Minimum Orders in TypeScript

Use the HTX trading pairs API to find which cryptocurrencies you can trade and which price and size rules apply to each market. This program uses [`@siebly/htx-api`](https://www.npmjs.com/package/@siebly/htx-api), the HTX TypeScript SDK from [Siebly](https://siebly.com/), to read public Spot market specifications without an API key.

## Install the HTX TypeScript SDK {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/htx-api
```

Save the [complete program](#complete-program) as `htx-trading-pairs-api.mts`.

## List and filter HTX trading pairs {#list}

```sh
node htx-trading-pairs-api.mts list --quote USDT --format table --limit 20
node htx-trading-pairs-api.mts list --base BTC,ETH --inactive --format csv --limit 1000 --out htx-pairs.csv
node htx-trading-pairs-api.mts summary
```

The `list` command reads `SpotClient.getTradingSymbols()`. It returns active pairs sorted by pair name, with 100 results by default. Use `--offset` to read the next page and `--inactive` to include halted, disabled or otherwise inactive markets. `--base` and `--quote` accept comma-separated assets. `--search` matches part of a symbol, pair or asset name.

`summary` counts active and inactive pairs and groups them by quote asset, base asset and market status.

## Get HTX symbols and trading rules {#lookup}

```sh
node htx-trading-pairs-api.mts lookup --pair BTC/USDT
node htx-trading-pairs-api.mts lookup --pair btcusdt
```

| Field | Meaning |
| --- | --- |
| `symbol` | Symbol used by HTX for the market |
| `pair` | Base and quote assets separated by a slash |
| `active`, `status` | Whether Spot trading is active, and the reported market status |
| `priceTick` | Increment between permitted prices |
| `sizeStep` | Increment between permitted order sizes, in the base asset |
| `minSize` | Minimum order size in the base asset |
| `minValue` | Minimum order value in the quote asset |

A rule that the exchange does not report is `null`. HTX does not return minimum order sizes or minimum order values in this response, so those fields are null.

## Round a HTX order price and size {#prepare}

```sh
node htx-trading-pairs-api.mts prepare --pair BTC/USDT --side buy --price 90000.123 --budget 100
node htx-trading-pairs-api.mts prepare --pair ETH/USDT --side sell --price 3000.123 --size 0.123456
```

Pass either `--size` in the base asset or `--budget` in the quote asset. The program rounds buy prices down and sell prices up to a permitted price increment, and rounds the size down. It then checks the market status and minimum order requirements. This command only prepares and checks the values; it does not place an order. It exits with code 2 when the proposed order fails a check.

## Detect HTX listings, delistings and rule changes {#changes}

```sh
node htx-trading-pairs-api.mts snapshot --out htx-pairs-before.json
node htx-trading-pairs-api.mts diff --from htx-pairs-before.json
node htx-trading-pairs-api.mts snapshot --out htx-pairs-after.json
node htx-trading-pairs-api.mts diff --from htx-pairs-before.json --to htx-pairs-after.json
```

A snapshot stores every pair, including inactive ones. `diff` matches pairs by their exchange symbol and reports added pairs, removed pairs and changes to status or trading rules. Passing both `--from` and `--to` compares two saved snapshots without making an API request.

## Serve HTX trading pairs over HTTP {#serve}

```sh
node htx-trading-pairs-api.mts serve --port 8787
curl "http://127.0.0.1:8787/pairs?quote=USDT&limit=20"
curl --get --data-urlencode "pair=BTC/USDT" http://127.0.0.1:8787/pairs/lookup
```

The server listens on `127.0.0.1` and caches the market list for 60 seconds. Stop it with Ctrl+C.

## Export HTX trading pairs {#export}

`list` and `lookup` support `--format json`, `--format csv` and `--format table`. Other commands return JSON. Add `--out <file>` to save any command output except the server output. The program refuses to overwrite an existing file.

## HTX Trading Pairs API questions {#faq}

### How do I get a list of HTX trading pairs?

Call SpotClient.getTradingSymbols() and filter the returned Spot markets. The list command in this program returns active pairs and supports filters by base asset, quote asset and search text.

### Does the HTX trading pairs API need an API key?

No. This program reads public HTX market specifications. It does not access an account or place orders.

### How do I find the HTX tick size and minimum order size?

Run lookup with a symbol or a pair such as BTC/USDT. The result contains priceTick, sizeStep, minSize and minValue. A field is null when the exchange does not provide that rule.

### How can I detect new or removed HTX trading pairs?

Save all pairs, including inactive ones, with snapshot. Run diff later to compare the saved snapshot with current data or with another snapshot.

## HTX Trading Pairs API program {#complete-program}

<<< @/../examples/htx-trading-pairs-api.ts

## Related guides {#related}

- [HTX Spot API](/guides/htx-spot-api)
- [HTX Price API](/guides/htx-price-api)
- [HTX Volume API](/guides/htx-volume-api)
- [Compare crypto trading pairs across 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-trading-pairs-api.html)
- [Siebly crypto exchange SDKs](https://siebly.com/)
