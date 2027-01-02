---
title: "KuCoin Price API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Get current and historical KuCoin crypto prices in TypeScript with kucoin-api. Read Bitcoin and other Spot prices, find market movers, convert assets and set price alerts."
faq:
  - q: "How do I get KuCoin prices in TypeScript?"
    a: "Install kucoin-api and call SpotClient.getTickers() for current market data. Use SpotClient.getKlines() to read historical prices."
  - q: "Does the KuCoin price API need an API key?"
    a: "No. This program reads public KuCoin Spot market data. It does not access an account or place orders."
  - q: "How do I get the Bitcoin price from KuCoin?"
    a: "Run the current command with --assets BTC. The program returns the BTC-USDT market."
  - q: "What currency does this KuCoin price program use?"
    a: "It uses USDT. In the conversion command, you can also express one asset in terms of another asset quoted in USDT."
---

# KuCoin Price API in TypeScript and Node.js

Use the KuCoin price API to read Bitcoin, Ethereum and other cryptocurrency prices without an API key. This guide uses [kucoin-api](https://www.npmjs.com/package/kucoin-api), the KuCoin TypeScript SDK from [Siebly](https://siebly.com/), to build a program for current and historical prices, conversions and alerts.

## Install and get current KuCoin prices {#install}

Use Node.js 24 or later.

```sh
npm install kucoin-api
```

Save the [complete program](#complete-program) as `kucoin-price-api.mts`.

```sh
node kucoin-price-api.mts current --assets BTC,ETH,SOL --format table
node kucoin-price-api.mts current --assets BTC,DOGE --format csv --out prices.csv
```

Pass up to 20 asset tickers to `--assets`. The default assets are BTC, ETH and SOL. BTC maps to `BTC-USDT`. The program reads KuCoin Spot markets quoted in USDT through `SpotClient.getTickers()` and caches that ticker response for 10 seconds.

| Field | Meaning |
| --- | --- |
| `price` | Last traded Spot price |
| `quote` | Quote currency, USDT |
| `changePercent` | Percentage price change |
| `high24h`, `low24h` | Highest and lowest prices over 24 hours |
| `volume24h` | Trading volume over 24 hours in the base asset |
| `quoteVolume24h` | Trading volume over 24 hours in USDT |

changePercent is the percentage change over the previous 24 hours. A missing value is `null`. If an asset has no price, the program lists it in `missing` and exits with code 2.

## Find KuCoin top gainers, losers and most active markets {#movers}

```sh
node kucoin-price-api.mts movers --sort gainers --limit 10 --format table
node kucoin-price-api.mts movers --sort losers --limit 10 --format table
node kucoin-price-api.mts movers --sort volume --min-volume 1000000 --format csv --out markets.csv
```

`movers` scans all KuCoin Spot markets quoted in USDT. By default, it excludes markets with less than 100,000 USDT of 24-hour volume. Change this with `--min-volume`, or use `--min-volume 0` to impose no volume minimum. Return between 1 and 200 rows with `--limit`. The list can include leveraged tokens.

## Get historical KuCoin prices {#history}

```sh
node kucoin-price-api.mts history --assets BTC --interval 1d --limit 30
node kucoin-price-api.mts history --assets ETH --interval 1h --limit 48 --format csv --out eth-hourly.csv
```

Read recent prices for one asset from `SpotClient.getKlines()`. Choose `1h`, `4h` or `1d` for the candle interval. `--limit` accepts 1 to 100 candles; the default is 30 daily candles. The output is ordered from oldest to newest, with UTC timestamps. The current candle has `closed: false` and can still change.

The JSON summary includes the first open, last close, percentage change, highest and lowest prices, total volume and an approximate volume-weighted average price. The weighted average uses the mean of the high, low and close of each candle. `maxClosingDrawdownPercent` measures the largest decline between closing prices of completed candles, starting from the opening price of the first candle.

## Convert crypto amounts with KuCoin prices {#convert}

```sh
node kucoin-price-api.mts convert --from BTC --to USDT --amount 0.25
node kucoin-price-api.mts convert --from ETH --to BTC --amount 2
```

Conversions use the current prices of both assets in USDT. These are estimates based on the last traded prices and do not create an order.

## Monitor KuCoin prices and set alerts {#watch}

```sh
node kucoin-price-api.mts watch --assets BTC,ETH --above BTC:100000 --below ETH:1500 --every 10 --count 6
node kucoin-price-api.mts watch --assets BTC --every 60 --out btc-watch.jsonl
```

`watch` polls the REST API and writes each snapshot as a JSON line. An alert is written when the price is at or above `--above`, or at or below `--below`, including on the first snapshot. The same alert is written again only after the condition clears and recurs. Set `--every` to at least 10 seconds. Omit `--count` to continue until you press Ctrl+C. With `--out`, snapshots and alerts are also saved to a new file.

## Serve KuCoin prices over HTTP {#serve}

```sh
node kucoin-price-api.mts serve --port 8787 --seconds 600
```

In another terminal:

```sh
curl "http://localhost:8787/current?assets=BTC,ETH"
curl "http://localhost:8787/history?assets=BTC&interval=1d&limit=7"
curl "http://localhost:8787/convert?from=BTC&to=USDT&amount=0.1"
```

The server listens only on the local computer and caches each response for 10 seconds. It processes up to four different requests at a time and stops after the duration set by `--seconds`.

## Export KuCoin price data {#export}

For commands other than `watch` and `serve`, `--format` accepts `json`, `csv` or `table`. CSV output for `history` contains the individual candles. Add `--out` to save the result. If you specify `table` with `--out`, the file contains JSON. Existing output files are not overwritten.

## KuCoin Price API questions {#faq}

### How do I get KuCoin prices in TypeScript?

Install kucoin-api and call SpotClient.getTickers() for current market data. Use SpotClient.getKlines() to read historical prices.

### Does the KuCoin price API need an API key?

No. This program reads public KuCoin Spot market data. It does not access an account or place orders.

### How do I get the Bitcoin price from KuCoin?

Run the current command with --assets BTC. The program returns the BTC-USDT market.

### What currency does this KuCoin price program use?

It uses USDT. In the conversion command, you can also express one asset in terms of another asset quoted in USDT.

## KuCoin Price API program {#complete-program}

<<< @/../examples/kucoin-price-api.ts

## More KuCoin API guides {#related}

- [KuCoin Spot API](/guides/kucoin-spot-api)
- [KuCoin historical data API](/guides/kucoin-historical-data-api)
- [KuCoin Order Book API](/guides/kucoin-order-book-api)
- [Compare crypto prices across 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-price-api.html)
- [Hyperliquid Price API](https://docs.siebly.com/hyperliquid/guides/hyperliquid-price-api.html)
- [Siebly crypto exchange SDKs](https://siebly.io/)

## KuCoin Volume API guide {#kucoin-volume-api}

To rank markets by trading volume and detect volume spikes, see the [KuCoin Volume API guide](/guides/kucoin-volume-api).
