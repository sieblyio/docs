---
title: "HTX Order Book API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Read, record and serve HTX order books with the @siebly/htx-api TypeScript SDK. Calculate spreads, market depth, order book imbalance and estimated execution prices."
faq:
  - q: "Does the HTX order book API need an API key?"
    a: "No. This program reads public order book endpoints without credentials."
  - q: "Are these HTX order book updates streamed?"
    a: "No. Each `show` or `watch` sample is a REST snapshot. See the [HTX WebSocket guide](/guides/websockets) to subscribe to streaming market data."
  - q: "Why is some of my estimated order incomplete?"
    a: "The estimate only uses the levels retained by `--depth`. If those levels do not contain enough quantity, the program marks the estimate as incomplete."
---

# HTX Order Book API in TypeScript and Node.js

Use the [@siebly/htx-api](https://www.npmjs.com/package/@siebly/htx-api) SDK from [Siebly](https://siebly.io/) to read HTX Spot and Futures bids and asks. This program converts each market into consistent quantities, calculates spreads and depth, and estimates the average price of buying or selling a given amount. It can record snapshots to CSV or JSON Lines and serve them from a local HTTP endpoint.

## Install the HTX SDK and read an order book {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/htx-api
```

Save the [complete program](#complete-program) as `htx-order-book-api.mts`.

```sh
node htx-order-book-api.mts show --asset BTC
node htx-order-book-api.mts show --market futures --asset BTC
```

These are public market data requests and need no API key. `--asset` changes the base asset, for example `--asset ETH`. To use a different trading pair or contract, pass the exact HTX symbol with `--symbol`. Add `--json` to print the full snapshot.

## HTX order book markets and endpoints {#markets}

| Market option | Default Bitcoin symbol | SDK methods |
| --- | --- | --- |
| `spot` | `btcusdt` | `SpotClient.getMarketDepth()` |
| `futures` | `BTC-USDT` | `FuturesClient.getLinearSwapMarketDepth()` and `getLinearSwapContractInfo()` |

HTX Spot uses lower-case symbols such as btcusdt, and its quantities are in the base asset. HTX USDT perpetual swaps use symbols such as BTC-USDT and report quantities in contracts. The program reads the contract size from getLinearSwapContractInfo() once and converts each Futures level into the base asset. Both requests use step0, which returns the original price levels.

Set `--depth` between 1 and 150. HTX Spot accepts depth values of 5, 10, 20 or 30. The program requests the next larger value, or omits the depth parameter above 30 to receive up to 150 levels, and then trims the result. Pass `--quote` if the quote currency shown for a custom symbol needs correcting.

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
node htx-order-book-api.mts show --market futures --depth 50 --band 0.25 --quantity 0.5 --json
```

Set `--quantity` in units of the base asset. If the returned levels cannot fill the whole quantity, `complete` is `false` and `availableBase` shows how much was visible. Increase the depth or use a smaller quantity for a more complete estimate. The estimates compare the average execution price with the mid price. They do not place orders, and the book can change between reading it and submitting an order.

## Record and review HTX order book snapshots {#record}

```sh
node htx-order-book-api.mts watch --market futures --samples 30 --interval 5 --out records/htx-book.jsonl
node htx-order-book-api.mts read --file records/htx-book.jsonl
node htx-order-book-api.mts watch --samples 10 --interval 2 --out records/htx-summary.csv
```

JSON Lines stores every returned level together with the calculated values. CSV stores one summary row per snapshot. The program refuses to overwrite an existing output file, and output files are readable only by their owner. A failed request during `watch` is reported and the next sample continues; the process then exits with a non-zero status.

## Serve HTX order books over HTTP {#serve}

```sh
node htx-order-book-api.mts serve --market futures --port 8790 --cache 2
curl http://127.0.0.1:8790/orderbook
```

The server listens on `127.0.0.1` only. Concurrent requests share one exchange request, and successful responses are cached for the number of seconds set by `--cache`. Set `--cache 0` to fetch a new snapshot for each request. `/health` reports whether the process is running.

## Frequently asked questions {#faq}

### Does the HTX order book API need an API key?

No. This program reads public order book endpoints without credentials.

### Are these HTX order book updates streamed?

No. Each `show` or `watch` sample is a REST snapshot. See the [HTX WebSocket guide](/guides/websockets) to subscribe to streaming market data.

### Why is some of my estimated order incomplete?

The estimate only uses the levels retained by `--depth`. If those levels do not contain enough quantity, the program marks the estimate as incomplete.

## Complete HTX order book API program {#complete-program}

<<< @/../examples/htx-order-book-api.ts

## Related HTX market data guides {#related}

- [HTX market data](/guides/market-data)
- [HTX WebSocket streams](/guides/websockets)
- [HTX historical data API](/guides/htx-historical-data-api)
- [Order books from ten crypto exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-order-book-api.html)
- [Siebly crypto exchange SDKs](https://siebly.com/)
