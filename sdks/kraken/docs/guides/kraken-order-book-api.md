---
title: "Kraken Order Book API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Read, record and serve Kraken order books with the @siebly/kraken-api TypeScript SDK. Calculate spreads, market depth, order book imbalance and estimated execution prices."
faq:
  - q: "Does the Kraken order book API need an API key?"
    a: "No. This program reads public order book endpoints without credentials."
  - q: "Are these Kraken order book updates streamed?"
    a: "No. Each `show` or `watch` sample is a REST snapshot. See the [Kraken WebSocket guide](/guides/websockets) to subscribe to streaming market data."
  - q: "Why is some of my estimated order incomplete?"
    a: "The estimate only uses the levels retained by `--depth`. If those levels do not contain enough quantity, the program marks the estimate as incomplete."
---

# Kraken Order Book API in TypeScript and Node.js

Use the [@siebly/kraken-api](https://www.npmjs.com/package/@siebly/kraken-api) SDK from [Siebly](https://siebly.io/) to read Kraken Spot and Futures bids and asks. This program converts each market into consistent quantities, calculates spreads and depth, and estimates the average price of buying or selling a given amount. It can record snapshots to CSV or JSON Lines and serve them from a local HTTP endpoint.

## Install the Kraken SDK and read an order book {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/kraken-api
```

Save the [complete program](#complete-program) as `kraken-order-book-api.mts`.

```sh
node kraken-order-book-api.mts show --asset BTC
node kraken-order-book-api.mts show --market futures --asset BTC
```

These are public market data requests and need no API key. `--asset` changes the base asset, for example `--asset ETH`. To use a different trading pair or contract, pass the exact Kraken symbol with `--symbol`. Add `--json` to print the full snapshot.

## Kraken order book markets and endpoints {#markets}

| Market option | Default Bitcoin symbol | SDK methods |
| --- | --- | --- |
| `spot` | `XBTUSD` | `SpotClient.getOrderBook()` |
| `futures` | `PF_XBTUSD` | `DerivativesClient.getOrderbook()` |

Kraken uses XBT for Bitcoin in many symbols. Passing `--asset` BTC reads XBTUSD on Spot and PF_XBTUSD on Futures. Kraken linear perpetual contracts beginning with PF_ report quantities in the base asset, so the Futures mode accepts only those contracts. The Futures request returns the full book, and the program sorts it before keeping the requested levels. Kraken Spot snapshots do not include a book timestamp; use receivedAt for those records.

Set `--depth` between 1 and 500. Pass `--quote` if the quote currency shown for a custom symbol needs correcting.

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
node kraken-order-book-api.mts show --market futures --depth 50 --band 0.25 --quantity 0.5 --json
```

Set `--quantity` in units of the base asset. If the returned levels cannot fill the whole quantity, `complete` is `false` and `availableBase` shows how much was visible. Increase the depth or use a smaller quantity for a more complete estimate. The estimates compare the average execution price with the mid price. They do not place orders, and the book can change between reading it and submitting an order.

## Record and review Kraken order book snapshots {#record}

```sh
node kraken-order-book-api.mts watch --market futures --samples 30 --interval 5 --out records/kraken-book.jsonl
node kraken-order-book-api.mts read --file records/kraken-book.jsonl
node kraken-order-book-api.mts watch --samples 10 --interval 2 --out records/kraken-summary.csv
```

JSON Lines stores every returned level together with the calculated values. CSV stores one summary row per snapshot. The program refuses to overwrite an existing output file, and output files are readable only by their owner. A failed request during `watch` is reported and the next sample continues; the process then exits with a non-zero status.

## Serve Kraken order books over HTTP {#serve}

```sh
node kraken-order-book-api.mts serve --market futures --port 8790 --cache 2
curl http://127.0.0.1:8790/orderbook
```

The server listens on `127.0.0.1` only. Concurrent requests share one exchange request, and successful responses are cached for the number of seconds set by `--cache`. Set `--cache 0` to fetch a new snapshot for each request. `/health` reports whether the process is running.

## Frequently asked questions {#faq}

### Does the Kraken order book API need an API key?

No. This program reads public order book endpoints without credentials.

### Are these Kraken order book updates streamed?

No. Each `show` or `watch` sample is a REST snapshot. See the [Kraken WebSocket guide](/guides/websockets) to subscribe to streaming market data.

### Why is some of my estimated order incomplete?

The estimate only uses the levels retained by `--depth`. If those levels do not contain enough quantity, the program marks the estimate as incomplete.

## Complete Kraken order book API program {#complete-program}

<<< @/../examples/kraken-order-book-api.ts

## Related Kraken market data guides {#related}

- [Kraken market data](/guides/market-data)
- [Kraken WebSocket streams](/guides/websockets)
- [Kraken historical data API](/guides/kraken-historical-data-api)
- [Order books from ten crypto exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-order-book-api.html)
- [Siebly crypto exchange SDKs](https://siebly.com/)
