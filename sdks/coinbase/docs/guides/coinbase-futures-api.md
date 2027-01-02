---
title: "Coinbase Futures API in Node.js and TypeScript: contracts, margin and orders"
titleTemplate: ":title | Siebly Docs"
description: "Use the Coinbase Futures API in TypeScript to read dated and perpetual-style futures, compare futures with spot prices, estimate intraday and overnight margin, and manage positions and orders with the Siebly SDK."
---

# Coinbase Futures API in Node.js and TypeScript {#coinbase-futures-api}

Work with Coinbase Advanced Trade futures using the [`coinbase-api`](https://www.npmjs.com/package/coinbase-api) Coinbase TypeScript SDK from [Siebly](https://siebly.io/). The [complete program](#complete-program) lists futures contracts, compares them with spot prices, estimates margin, records open interest and funding, and manages futures positions and orders.

## Install and list Coinbase futures contracts {#install}

Use Node.js 24 or later.

```sh
npm install coinbase-api
```

Save the complete program as `coinbase-futures-api.mts` and run:

```sh
node coinbase-futures-api.mts markets --asset BTC,ETH --limit 10 --format table
node coinbase-futures-api.mts markets --kind dated --expire-within 60 --sort expiry
node coinbase-futures-api.mts markets --sort open-interest --crypto --out exports/open-interest.csv
node coinbase-futures-api.mts details --product ETH --format table
```

Public market data requires no API key. The program reads every futures product returned by the public products endpoint. Filter with `--asset`, `--kind dated`, `--kind perpetual-style`, `--crypto` or `--expire-within`, which takes a number of days. Add `--all` to include products that are not currently enabled for trading. Sort by `volume`, `open-interest`, `funding`, `lowest-funding`, `expiry` or `symbol`.

Coinbase lists some funded futures with a distant expiry date. The program labels these as `perpetual-style` and leaves their expiry empty. Each contract represents a fixed quantity of the underlying asset. For example, a contract size of 0.01 for Bitcoin means that 10 contracts represent 0.1 BTC.

For most read commands, `--product` accepts a full product ID or an asset such as `BTC`. An asset selects the enabled contract with the highest 24-hour volume. The default asset is BTC.

## Compare Coinbase futures and spot prices {#curve}

```sh
node coinbase-futures-api.mts curve --asset BTC,ETH,SOL --format table
```

`curve` compares each futures price with the Coinbase spot price in USD. Change the quote currency with `--quote`. It shows the basis, the annualised basis for dated contracts and the price difference between successive contracts.

## Read order books, trades and candles {#market-data}

```sh
node coinbase-futures-api.mts book --product BTC --depth 20 --contracts 100 --side buy
node coinbase-futures-api.mts trades --product ETH --limit 20
node coinbase-futures-api.mts candles --product BTC --interval 5m --days 1 --out exports/candles.csv
node coinbase-futures-api.mts candles --product BIT-29JAN27-CDE --interval 1h --from 2026-12-01 --to 2026-12-08
```

`book --contracts` estimates the average price and slippage of an immediate order from the downloaded order book levels. Omit `--contracts` to see the levels themselves. `trades` converts contract sizes into the underlying asset and preserves the side reported by Coinbase.

`candles` downloads 300 candles per request and removes duplicates. Intervals are `1m`, `5m`, `15m`, `30m`, `1h`, `4h` and `1d`. The start is included and the end is excluded. Replace the contract ID in the last example with a current contract from `markets`.

## Estimate intraday and overnight futures margin {#estimate}

```sh
node coinbase-futures-api.mts estimate --product BTC --side long --contracts 10 --exit-price 50000
node coinbase-futures-api.mts estimate --product SOL --side short --contracts 2
```

The estimate uses the intraday and overnight margin rates reported for the product. It also calculates the result of a price change and, for funded contracts, the funding cost over 24 hours if the current rate remains unchanged. Trading charges are excluded. Actual margin requirements are set by Coinbase.

## Record Coinbase futures open interest and funding {#record}

```sh
node coinbase-futures-api.mts record --asset BTC,ETH --samples 120 --every 30 --out exports/futures.jsonl
```

This saves one JSON object per contract at each interval. The interval in `--every` is in seconds, with a minimum of 5. Press Ctrl+C to stop early.

## Read futures balances, positions and open orders {#account}

```sh
node coinbase-futures-api.mts account --format table
node coinbase-futures-api.mts positions --format table
node coinbase-futures-api.mts orders --format table
```

Set `COINBASE_API_KEY` and `COINBASE_API_SECRET`. Grant only the minimum permissions needed, restrict every API key with a strict IP whitelist and never enable transfers. Use a read-only key if you only need account data.

## Place Coinbase futures orders {#order}

```sh
node coinbase-futures-api.mts order --product BIP-20DEC30-CDE --side buy --contracts 2 --price 40000 --stop-loss 39000 --take-profit 42000
node coinbase-futures-api.mts cancel --order-id YOUR_ORDER_ID
```

These commands show a local preview. Add `--exchange-preview` to ask Coinbase to preview the entry order without placing it. Add `--execute` to send the request to the production account.

Orders are post-only limit orders and require a full product ID. The program rounds the price and number of contracts down and checks the product limits. Supply both `--stop-loss` and `--take-profit` to attach exit orders. If submitting an order fails because of a network error, check your orders for the printed client order ID before trying again.

## Run a local Coinbase futures dashboard {#dashboard}

```sh
node coinbase-futures-api.mts serve --port 3000
```

Open `http://127.0.0.1:3000`. The localhost dashboard provides `/api/markets`, `/api/curve` and `/api/book`. Add `?asset=ETH` to markets or curve, `?product=ETH` to book, and `format=csv` to download CSV. Only public data is shown.

## Frequently asked questions {#faq}

### Does the Coinbase Futures API need an API key?

No API key is needed for public contracts, prices, order books, trades or candles. Account data and orders require one.

### Which Coinbase futures does this guide use?

It uses futures available through the Coinbase Advanced Trade API. Product availability depends on the account and the current Coinbase offering.

## Complete futures API program {#complete-program}

<<< @/../examples/coinbase-futures-api.ts

## Where to go next {#next-steps}

- [Read Coinbase market data](/guides/market-data)
- [Stream Coinbase WebSocket data](https://docs.siebly.com/coinbase/guides/websockets.html)
- [Compare crypto futures across 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-futures-api.html)
- [Explore Siebly SDKs for other exchanges](https://siebly.com/)

## Coinbase Funding Rate API guide {#coinbase-funding-rate-api}

To read current and historical Coinbase funding rates and estimate funding payments, see the [Coinbase Funding Rate API guide](/guides/coinbase-funding-rate-api).

## Coinbase Positions API guide {#coinbase-positions-api}

To read open futures positions, check liquidation distances and monitor position changes, see the [Coinbase Positions API guide](/guides/coinbase-positions-api).

See [Coinbase Options API](/guides/coinbase-options-api) to read call and put options chains, Greeks and implied volatility from Coinbase Global derivatives.
