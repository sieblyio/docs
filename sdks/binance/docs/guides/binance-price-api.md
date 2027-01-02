---
title: "Binance Price API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Get current and historical Binance crypto prices in TypeScript with binance. Read Bitcoin and other Spot prices, find market movers, convert assets and set price alerts."
faq:
  - q: "How do I get Binance prices in TypeScript?"
    a: "Install binance and call MainClient.get24hrChangeStatistics() for current market data. Use MainClient.getKlines() to read historical prices."
  - q: "Does the Binance price API need an API key?"
    a: "No. This program reads public Binance Spot market data. It does not access an account or place orders."
  - q: "How do I get the Bitcoin price from Binance?"
    a: "Run the current command with --assets BTC. The program returns the BTCUSDT market."
  - q: "What currency does this Binance price program use?"
    a: "It uses USDT. In the conversion command, you can also express one asset in terms of another asset quoted in USDT."
---

# Binance Price API in TypeScript and Node.js

Use the Binance price API to read Bitcoin, Ethereum and other cryptocurrency prices without an API key. This guide uses [binance](https://www.npmjs.com/package/binance), the Binance TypeScript SDK from [Siebly](https://siebly.com/), to build a program for current and historical prices, conversions and alerts.

## Install and get current Binance prices {#install}

Use Node.js 24 or later.

```sh
npm install binance
```

Save the [complete program](#complete-program) as `binance-price-api.mts`.

```sh
node binance-price-api.mts current --assets BTC,ETH,SOL --format table
node binance-price-api.mts current --assets BTC,DOGE --format csv --out prices.csv
```

Pass up to 20 asset tickers to `--assets`. The default assets are BTC, ETH and SOL. BTC maps to `BTCUSDT`. The program reads Binance Spot markets quoted in USDT through `MainClient.get24hrChangeStatistics()` and caches that ticker response for 10 seconds.

| Field | Meaning |
| --- | --- |
| `price` | Last traded Spot price |
| `quote` | Quote currency, USDT |
| `changePercent` | Percentage price change |
| `high24h`, `low24h` | Highest and lowest prices over 24 hours |
| `volume24h` | Trading volume over 24 hours in the base asset |
| `quoteVolume24h` | Trading volume over 24 hours in USDT |

changePercent is the percentage change over the previous 24 hours. A missing value is `null`. If an asset has no price, the program lists it in `missing` and exits with code 2.

## Find Binance top gainers, losers and most active markets {#movers}

```sh
node binance-price-api.mts movers --sort gainers --limit 10 --format table
node binance-price-api.mts movers --sort losers --limit 10 --format table
node binance-price-api.mts movers --sort volume --min-volume 1000000 --format csv --out markets.csv
```

`movers` scans all Binance Spot markets quoted in USDT. By default, it excludes markets with less than 100,000 USDT of 24-hour volume. Change this with `--min-volume`, or use `--min-volume 0` to impose no volume minimum. Return between 1 and 200 rows with `--limit`. The list can include leveraged tokens.

## Get historical Binance prices {#history}

```sh
node binance-price-api.mts history --assets BTC --interval 1d --limit 30
node binance-price-api.mts history --assets ETH --interval 1h --limit 48 --format csv --out eth-hourly.csv
```

Read recent prices for one asset from `MainClient.getKlines()`. Choose `1h`, `4h` or `1d` for the candle interval. `--limit` accepts 1 to 100 candles; the default is 30 daily candles. The output is ordered from oldest to newest, with UTC timestamps. The current candle has `closed: false` and can still change.

The JSON summary includes the first open, last close, percentage change, highest and lowest prices, total volume and an approximate volume-weighted average price. The weighted average uses the mean of the high, low and close of each candle. `maxClosingDrawdownPercent` measures the largest decline between closing prices of completed candles, starting from the opening price of the first candle.

## Convert crypto amounts with Binance prices {#convert}

```sh
node binance-price-api.mts convert --from BTC --to USDT --amount 0.25
node binance-price-api.mts convert --from ETH --to BTC --amount 2
```

Conversions use the current prices of both assets in USDT. These are estimates based on the last traded prices and do not create an order.

## Monitor Binance prices and set alerts {#watch}

```sh
node binance-price-api.mts watch --assets BTC,ETH --above BTC:100000 --below ETH:1500 --every 10 --count 6
node binance-price-api.mts watch --assets BTC --every 60 --out btc-watch.jsonl
```

`watch` polls the REST API and writes each snapshot as a JSON line. An alert is written when the price is at or above `--above`, or at or below `--below`, including on the first snapshot. The same alert is written again only after the condition clears and recurs. Set `--every` to at least 10 seconds. Omit `--count` to continue until you press Ctrl+C. With `--out`, snapshots and alerts are also saved to a new file.

## Serve Binance prices over HTTP {#serve}

```sh
node binance-price-api.mts serve --port 8787 --seconds 600
```

In another terminal:

```sh
curl "http://localhost:8787/current?assets=BTC,ETH"
curl "http://localhost:8787/history?assets=BTC&interval=1d&limit=7"
curl "http://localhost:8787/convert?from=BTC&to=USDT&amount=0.1"
```

The server listens only on the local computer and caches each response for 10 seconds. It processes up to four different requests at a time and stops after the duration set by `--seconds`.

## Export Binance price data {#export}

For commands other than `watch` and `serve`, `--format` accepts `json`, `csv` or `table`. CSV output for `history` contains the individual candles. Add `--out` to save the result. If you specify `table` with `--out`, the file contains JSON. Existing output files are not overwritten.

## Binance Price API questions {#faq}

### How do I get Binance prices in TypeScript?

Install binance and call MainClient.get24hrChangeStatistics() for current market data. Use MainClient.getKlines() to read historical prices.

### Does the Binance price API need an API key?

No. This program reads public Binance Spot market data. It does not access an account or place orders.

### How do I get the Bitcoin price from Binance?

Run the current command with --assets BTC. The program returns the BTCUSDT market.

### What currency does this Binance price program use?

It uses USDT. In the conversion command, you can also express one asset in terms of another asset quoted in USDT.

## Binance Price API program {#complete-program}

<<< @/../examples/binance-price-api.ts

## More Binance API guides {#related}

- [Binance Spot API](/guides/binance-spot-api)
- [Binance historical data API](/guides/binance-historical-data-api)
- [Binance Order Book API](/guides/binance-order-book-api)
- [Compare crypto prices across 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-price-api.html)
- [Hyperliquid Price API](https://docs.siebly.com/hyperliquid/guides/hyperliquid-price-api.html)
- [Siebly crypto exchange SDKs](https://siebly.io/)

## Binance Volume API guide {#binance-volume-api}

To rank markets by trading volume and detect volume spikes, see the [Binance Volume API guide](/guides/binance-volume-api).

## Binance Trading Pairs API guide {#binance-trading-pairs-api}

To list Spot trading pairs, check their order rules and detect listing changes, see the [Binance Trading Pairs API guide](/guides/binance-trading-pairs-api).
