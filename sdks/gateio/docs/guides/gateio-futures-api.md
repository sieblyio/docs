---
title: "Gate.io Futures API in Node.js and TypeScript: perpetual and delivery futures"
titleTemplate: ":title | Siebly Docs"
description: "Use the Gate.io Futures API in TypeScript to read perpetual and delivery contracts, order books, candles, funding, open interest and positions, and place futures orders with the Siebly SDK."
---

# Gate.io Futures API in Node.js and TypeScript {#gateio-futures-api}

Work with Gate.io perpetual and delivery futures using the [`gateio-api`](https://www.npmjs.com/package/gateio-api) Gate.io TypeScript SDK from [Siebly](https://siebly.io/). The [complete program](#complete-program) reads market data, converts contracts into position values, estimates margin and manages futures orders.

## Install and list Gate.io futures contracts {#install}

Use Node.js 24 or later.

```sh
npm install gateio-api
```

Save the complete program as `gateio-futures-api.mts` and run:

```sh
node gateio-futures-api.mts markets --limit 10 --format table
node gateio-futures-api.mts markets --settle btc --format table
node gateio-futures-api.mts markets --sort open-interest --out exports/open-interest.csv
node gateio-futures-api.mts markets --base BTC,ETH,SOL --sort funding
```

The default settlement currency is `usdt`. Use `--settle btc` for inverse Bitcoin contracts, or `--settle usd1` or `--settle usd`. Public market data requires no API key. The default contract is `BTC_USDT`, or `BTC_USD` when the settlement currency is BTC. You can also pass only the base asset, such as `--contract ETH`.

Gate.io expresses futures order sizes in contracts. For a direct contract, the base quantity is the number of contracts multiplied by `quanto_multiplier`. An inverse BTC contract has a face value of 1 USD per contract and is settled in BTC. The `openInterest` and `volume24h` fields are in the settlement currency.

Sort markets with `--sort volume`, `open-interest`, `funding`, `lowest-funding`, `premium` or `symbol`. Annualised funding assumes that the current funding rate and interval remain unchanged.

## Read risk limits, order books and trades {#details}

```sh
node gateio-futures-api.mts details --contract BTC_USDT --format table
node gateio-futures-api.mts book --contract ETH_USDT --depth 10 --format table
node gateio-futures-api.mts book --contract BTC_USDT --depth 100 --size 50000 --side buy
node gateio-futures-api.mts trades --contract SOL_USDT --limit 20
```

`details` returns the risk limit, initial margin, maintenance margin and maximum leverage of each tier. `book` shows cumulative depth. Add `--size` to estimate the average price and slippage of an immediate order using only the downloaded levels. In `trades`, Gate.io reports negative sizes for sell trades; the program converts these to a side and a positive size.

## Download Gate.io futures candles and funding history {#history}

```sh
node gateio-futures-api.mts candles --contract BTC_USDT --days 25 --interval 1h --out exports/candles.csv
node gateio-futures-api.mts candles --contract ETH_USDT --interval 4h --from 2026-12-01 --to 2026-12-08 --out exports/eth.json
node gateio-futures-api.mts funding --contract BTC_USDT,ETH_USDT --days 40 --out exports/funding.csv
```

The program splits longer ranges into several requests. The start is included and the end is excluded. Only candles that open within the requested range are included. Gate.io limits how far back candle data is available. Without a date range, `candles` downloads the latest 100 candles or the number set with `--limit`.

## Read open interest, long/short ratios and liquidations {#stats}

```sh
node gateio-futures-api.mts stats --contract BTC_USDT --interval 1h --limit 24 --out exports/stats.csv
node gateio-futures-api.mts insurance --limit 30 --format table
node gateio-futures-api.mts delivery --base BTC,ETH --format table
```

`stats` combines open interest, long/short ratios and liquidations. `insurance` reads the insurance balance history. `delivery` lists USDT-settled futures with an expiry date and calculates the basis between the mark price and the index price.

## Estimate margin, liquidation price and the result of a trade {#estimate}

```sh
node gateio-futures-api.mts estimate --contract BTC_USDT --side long --size 100 --leverage 5 --exit-price 50000
node gateio-futures-api.mts estimate --settle btc --side short --size 100 --leverage 3
```

The estimate assumes isolated margin and excludes trading charges, funding and tier deductions from the liquidation price. Omit `--price` to use the current mark price. Use the liquidation price reported for an actual position instead.

## Read Gate.io futures positions and orders {#positions}

```sh
node gateio-futures-api.mts positions --testnet --format table
node gateio-futures-api.mts orders --testnet --format table
```

Set `GATEIO_API_KEY` and `GATEIO_API_SECRET`. With `--testnet`, set `GATEIO_TESTNET_API_KEY` and `GATEIO_TESTNET_API_SECRET`. Grant only the minimum permissions needed, restrict every API key with a strict IP whitelist and never enable withdrawals. Use a read-only key if you only need account data.

## Place Gate.io futures orders {#order}

```sh
node gateio-futures-api.mts order --testnet --contract BTC_USDT --side buy --size 2 --price 40000 --stop-loss 39000 --take-profit 42000
node gateio-futures-api.mts cancel --testnet --order-id YOUR_ORDER_ID
```

These commands show a preview. Add `--execute` to send the request. Without `--testnet`, an executed command changes the production account.

Orders are post-only limit orders. The program rounds the price and whole-contract sizes down, checks the contract limits and assigns a unique client order ID. Use `--reduce-only` to reduce an existing position. If submitting an order fails, check open orders and order history for the printed client order ID before trying again.

## Run a local Gate.io futures dashboard {#dashboard}

```sh
node gateio-futures-api.mts serve --port 3000
```

Open `http://127.0.0.1:3000`. The localhost dashboard provides `/api/markets`, `/api/book` and `/api/funding`. Add `?settle=btc` or `?contract=ETH`, and add `format=csv` to download CSV. Only public data is shown.

## Frequently asked questions {#faq}

### Does the Gate.io Futures API need an API key?

No API key is needed for public contracts, market data, funding or delivery futures. Positions, orders and account changes require one.

### Can I test Gate.io futures without real funds?

Yes. Add `--testnet` to use [Gate.io TestNet](/guides/testing-environments). Some products, such as delivery futures, may not be available there.

## Complete futures API program {#complete-program}

<<< @/../examples/gateio-futures-api.ts

## Where to go next {#next-steps}

- [Read Gate.io market data](/guides/market-data)
- [Stream Gate.io WebSocket data](https://docs.siebly.com/gateio/guides/websockets.html)
- [Compare crypto futures across 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-futures-api.html)
- [Explore Siebly SDKs for other exchanges](https://siebly.com/)

## Gate.io Funding Rate API guide {#gateio-funding-rate-api}

To read current and historical Gate.io funding rates and estimate funding payments, see the [Gate.io Funding Rate API guide](/guides/gateio-funding-rate-api).

## Gate.io Positions API guide {#gateio-positions-api}

To read open futures positions, check liquidation distances and monitor position changes, see the [Gate.io Positions API guide](/guides/gateio-positions-api).
