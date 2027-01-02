---
title: "OKX Price API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Get current and historical OKX crypto prices in TypeScript with okx-api. Read Bitcoin and other Spot prices, find market movers, convert assets and set price alerts."
faq:
  - q: "How do I get OKX prices in TypeScript?"
    a: "Install okx-api and call RestClient.getTickers() for current market data. Use RestClient.getHistoricCandles() to read historical prices."
  - q: "Does the OKX price API need an API key?"
    a: "No. This program reads public OKX Spot market data. It does not access an account or place orders."
  - q: "How do I get the Bitcoin price from OKX?"
    a: "Run the current command with --assets BTC. The program returns the BTC-USDT market."
  - q: "What currency does this OKX price program use?"
    a: "It uses USDT. In the conversion command, you can also express one asset in terms of another asset quoted in USDT."
---

# OKX Price API in TypeScript and Node.js

Use the OKX price API to read Bitcoin, Ethereum and other cryptocurrency prices without an API key. This guide uses [okx-api](https://www.npmjs.com/package/okx-api), the OKX TypeScript SDK from [Siebly](https://siebly.com/), to build a program for current and historical prices, conversions and alerts.

## Install and get current OKX prices {#install}

Use Node.js 24 or later.

```sh
npm install okx-api
```

Save the [complete program](#complete-program) as `okx-price-api.mts`.

```sh
node okx-price-api.mts current --assets BTC,ETH,SOL --format table
node okx-price-api.mts current --assets BTC,DOGE --format csv --out prices.csv
```

Pass up to 20 asset tickers to `--assets`. The default assets are BTC, ETH and SOL. BTC maps to `BTC-USDT`. The program reads OKX Spot markets quoted in USDT through `RestClient.getTickers()` and caches that ticker response for 10 seconds.

| Field | Meaning |
| --- | --- |
| `price` | Last traded Spot price |
| `quote` | Quote currency, USDT |
| `changePercent` | Percentage price change |
| `high24h`, `low24h` | Highest and lowest prices over 24 hours |
| `volume24h` | Trading volume over 24 hours in the base asset |
| `quoteVolume24h` | Trading volume over 24 hours in USDT |

changePercent is the percentage change over the previous 24 hours. A missing value is `null`. If an asset has no price, the program lists it in `missing` and exits with code 2.

## Find OKX top gainers, losers and most active markets {#movers}

```sh
node okx-price-api.mts movers --sort gainers --limit 10 --format table
node okx-price-api.mts movers --sort losers --limit 10 --format table
node okx-price-api.mts movers --sort volume --min-volume 1000000 --format csv --out markets.csv
```

`movers` scans all OKX Spot markets quoted in USDT. By default, it excludes markets with less than 100,000 USDT of 24-hour volume. Change this with `--min-volume`, or use `--min-volume 0` to impose no volume minimum. Return between 1 and 200 rows with `--limit`. The list can include leveraged tokens.

## Get historical OKX prices {#history}

```sh
node okx-price-api.mts history --assets BTC --interval 1d --limit 30
node okx-price-api.mts history --assets ETH --interval 1h --limit 48 --format csv --out eth-hourly.csv
```

Read recent prices for one asset from `RestClient.getHistoricCandles()`. Choose `1h`, `4h` or `1d` for the candle interval. `--limit` accepts 1 to 100 candles; the default is 30 daily candles. The output is ordered from oldest to newest, with UTC timestamps. The current candle has `closed: false` and can still change.

The JSON summary includes the first open, last close, percentage change, highest and lowest prices, total volume and an approximate volume-weighted average price. The weighted average uses the mean of the high, low and close of each candle. `maxClosingDrawdownPercent` measures the largest decline between closing prices of completed candles, starting from the opening price of the first candle.

## Convert crypto amounts with OKX prices {#convert}

```sh
node okx-price-api.mts convert --from BTC --to USDT --amount 0.25
node okx-price-api.mts convert --from ETH --to BTC --amount 2
```

Conversions use the current prices of both assets in USDT. These are estimates based on the last traded prices and do not create an order.

## Monitor OKX prices and set alerts {#watch}

```sh
node okx-price-api.mts watch --assets BTC,ETH --above BTC:100000 --below ETH:1500 --every 10 --count 6
node okx-price-api.mts watch --assets BTC --every 60 --out btc-watch.jsonl
```

`watch` polls the REST API and writes each snapshot as a JSON line. An alert is written when the price is at or above `--above`, or at or below `--below`, including on the first snapshot. The same alert is written again only after the condition clears and recurs. Set `--every` to at least 10 seconds. Omit `--count` to continue until you press Ctrl+C. With `--out`, snapshots and alerts are also saved to a new file.

## Serve OKX prices over HTTP {#serve}

```sh
node okx-price-api.mts serve --port 8787 --seconds 600
```

In another terminal:

```sh
curl "http://localhost:8787/current?assets=BTC,ETH"
curl "http://localhost:8787/history?assets=BTC&interval=1d&limit=7"
curl "http://localhost:8787/convert?from=BTC&to=USDT&amount=0.1"
```

The server listens only on the local computer and caches each response for 10 seconds. It processes up to four different requests at a time and stops after the duration set by `--seconds`.

## Export OKX price data {#export}

For commands other than `watch` and `serve`, `--format` accepts `json`, `csv` or `table`. CSV output for `history` contains the individual candles. Add `--out` to save the result. If you specify `table` with `--out`, the file contains JSON. Existing output files are not overwritten.

## OKX Price API questions {#faq}

### How do I get OKX prices in TypeScript?

Install okx-api and call RestClient.getTickers() for current market data. Use RestClient.getHistoricCandles() to read historical prices.

### Does the OKX price API need an API key?

No. This program reads public OKX Spot market data. It does not access an account or place orders.

### How do I get the Bitcoin price from OKX?

Run the current command with --assets BTC. The program returns the BTC-USDT market.

### What currency does this OKX price program use?

It uses USDT. In the conversion command, you can also express one asset in terms of another asset quoted in USDT.

## OKX Price API program {#complete-program}

<<< @/../examples/okx-price-api.ts

## More OKX API guides {#related}

- [OKX Spot API](/guides/okx-spot-api)
- [OKX historical data API](/guides/okx-historical-data-api)
- [OKX Order Book API](/guides/okx-order-book-api)
- [Compare crypto prices across 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-price-api.html)
- [Hyperliquid Price API](https://docs.siebly.com/hyperliquid/guides/hyperliquid-price-api.html)
- [Siebly crypto exchange SDKs](https://siebly.io/)

## OKX Volume API guide {#okx-volume-api}

To rank markets by trading volume and detect volume spikes, see the [OKX Volume API guide](/guides/okx-volume-api).

## OKX Trading Pairs API guide {#okx-trading-pairs-api}

To list Spot trading pairs, check their order rules and detect listing changes, see the [OKX Trading Pairs API guide](/guides/okx-trading-pairs-api).
