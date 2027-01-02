---
title: "Coinbase Order Book API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Read, record and serve Coinbase order books with the coinbase-api TypeScript SDK. Calculate spreads, market depth, order book imbalance and estimated execution prices."
faq:
  - q: "Does the Coinbase order book API need an API key?"
    a: "No. This program reads public order book endpoints without credentials."
  - q: "Are these Coinbase order book updates streamed?"
    a: "No. Each `show` or `watch` sample is a REST snapshot. See the [Coinbase WebSocket guide](/guides/websockets) to subscribe to streaming market data."
  - q: "Why is some of my estimated order incomplete?"
    a: "The estimate only uses the levels retained by `--depth`. If those levels do not contain enough quantity, the program marks the estimate as incomplete."
---

# Coinbase Order Book API in TypeScript and Node.js

Use the [coinbase-api](https://www.npmjs.com/package/coinbase-api) SDK from [Siebly](https://siebly.io/) to read Coinbase bids and asks. This program converts each market into consistent quantities, calculates spreads and depth, and estimates the average price of buying or selling a given amount. It can record snapshots to CSV or JSON Lines and serve them from a local HTTP endpoint.

## Install the Coinbase SDK and read an order book {#install}

Use Node.js 24 or later.

```sh
npm install coinbase-api
```

Save the [complete program](#complete-program) as `coinbase-order-book-api.mts`.

```sh
node coinbase-order-book-api.mts show --asset BTC
node coinbase-order-book-api.mts show --market exchange --asset BTC
```

These are public market data requests and need no API key. `--asset` changes the base asset, for example `--asset ETH`. To use a different trading pair or contract, pass the exact Coinbase symbol with `--symbol`. Add `--json` to print the full snapshot.

## Coinbase order book markets and endpoints {#markets}

| Market option | Default Bitcoin symbol | SDK methods |
| --- | --- | --- |
| `advanced` | `BTC-USD` | `CBAdvancedTradeClient.getPublicProductBook()` |
| `exchange` | `BTC-USD` | `CBExchangeClient.getProductBook()` with level 2 |

Both Coinbase Advanced Trade and Coinbase Exchange report Spot quantities in the base asset. The default product is BTC-USD. Use `--symbol` to select another Spot product, such as ETH-USDC. This program does not convert contract sizes, so use it with Spot products only.

Set `--depth` between 1 and 1000. Advanced Trade requests that many levels. Coinbase Exchange requests the aggregated level 2 book, which contains all price levels, and the program keeps the requested number after sorting. Use the Advanced Trade mode for frequent polling. Pass `--quote` if the quote currency shown for a custom symbol needs correcting.

## Calculate spreads, depth and slippage {#calculations}

| Field | Calculation |
| --- | --- |
| `spread`, `spreadBps` | Best ask minus best bid, also expressed in basis points of the mid price |
| `mid` | Average of the best bid and best ask |
| `microprice` | Price between the best bid and best ask, weighted by the base quantity on the opposite side |
| `bidDepthNotional`, `askDepthNotional` | Value of bids and asks within `--band` percent of the mid price, in the quote currency |
| `imbalance` | Bid depth minus ask depth, divided by their sum, ranging from -1 to 1 |
| `buy`, `sell` | Estimated execution when walking through the asks or bids |

```sh
node coinbase-order-book-api.mts show --market exchange --depth 50 --band 0.25 --quantity 0.5 --json
```

Set `--quantity` in units of the base asset. If the returned levels cannot fill the whole quantity, `complete` is `false` and `availableBase` shows how much was visible. Increase the depth or use a smaller quantity for a more complete estimate. The estimates compare the average execution price with the mid price. They do not place orders, and the book can change between reading it and submitting an order.

## Record and review Coinbase order book snapshots {#record}

```sh
node coinbase-order-book-api.mts watch --market exchange --samples 30 --interval 5 --out records/coinbase-book.jsonl
node coinbase-order-book-api.mts read --file records/coinbase-book.jsonl
node coinbase-order-book-api.mts watch --samples 10 --interval 2 --out records/coinbase-summary.csv
```

JSON Lines stores every returned level together with the calculated values. CSV stores one summary row per snapshot. The program refuses to overwrite an existing output file, and output files are readable only by their owner. A failed request during `watch` is reported and the next sample continues; the process then exits with a non-zero status.

## Serve Coinbase order books over HTTP {#serve}

```sh
node coinbase-order-book-api.mts serve --market exchange --port 8790 --cache 2
curl http://127.0.0.1:8790/orderbook
```

The server listens on `127.0.0.1` only. Concurrent requests share one exchange request, and successful responses are cached for the number of seconds set by `--cache`. Set `--cache 0` to fetch a new snapshot for each request. `/health` reports whether the process is running.

## Frequently asked questions {#faq}

### Does the Coinbase order book API need an API key?

No. This program reads public order book endpoints without credentials.

### Are these Coinbase order book updates streamed?

No. Each `show` or `watch` sample is a REST snapshot. See the [Coinbase WebSocket guide](/guides/websockets) to subscribe to streaming market data.

### Why is some of my estimated order incomplete?

The estimate only uses the levels retained by `--depth`. If those levels do not contain enough quantity, the program marks the estimate as incomplete.

## Complete Coinbase order book API program {#complete-program}

<<< @/../examples/coinbase-order-book-api.ts

## Related Coinbase market data guides {#related}

- [Coinbase market data](/guides/market-data)
- [Coinbase WebSocket streams](/guides/websockets)
- [Coinbase historical data API](/guides/coinbase-historical-data-api)
- [Order books from ten crypto exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-order-book-api.html)
- [Siebly crypto exchange SDKs](https://siebly.com/)
