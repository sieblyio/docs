---
title: "Kraken Futures API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Use the Kraken Futures API with the @siebly/kraken-api TypeScript SDK. Read perpetual and dated contracts, basis, funding, order books and candles, monitor positions and preview orders."
---

# Kraken Futures API in TypeScript and Node.js {#kraken-futures-api}

This guide builds a Node.js application for the Kraken Futures API using the [`@siebly/kraken-api`](https://www.npmjs.com/package/@siebly/kraken-api) Kraken TypeScript SDK. It lists perpetual and dated futures, calculates basis and funding, downloads historical candles, estimates order book execution and reads account positions.

Use `DerivativesClient` for Kraken Futures. Kraken Spot uses separate clients and credentials. Public market data in this guide needs no API key.

## Install and list Kraken Futures contracts {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/kraken-api
```

Save the [complete program](#complete-kraken-futures-program) as `kraken-futures-api.mts`, then run:

```sh
node kraken-futures-api.mts markets --limit 10 --format csv
node kraken-futures-api.mts markets --base BTC --contract dated --sort expiry
node kraken-futures-api.mts markets --sort interest --limit 20 --format csv --out exports/kraken-markets.csv
node kraken-futures-api.mts contract --symbol PF_XBTUSD
```

| Symbol pattern | Contract |
| --- | --- |
| `PF_XBTUSD` | Linear perpetual contract on Bitcoin. |
| `FF_XBTUSD_270326` | Linear dated contract that expires on 26 March 2027. |
| `PI_...`, `FI_...` | Inverse contracts, whose contract value is quoted in the quote currency. |

Kraken uses `XBT` for Bitcoin in many symbols. The `--base BTC` filter also matches `XBT`. The program combines `getInstruments()` with `getTickers()` and excludes suspended or untradeable contracts unless you add `--all`. The `contract` command adds the contract specification, margin levels and current volatility status.

For a linear contract, the value of a position is its size multiplied by the contract size and price. For an inverse contract, multiply its size by the contract size to get the value in quote currency.

## Compare Kraken perpetual and dated futures {#curve}

```sh
node kraken-futures-api.mts curve --base ETH --format table
```

Basis is the difference between the futures mark price and the index price, divided by the index price. For dated contracts, the program also annualises the basis using the time remaining until expiry. Annualising a small difference over a contract that expires soon can produce a large number, so compare it with the unannualised basis.

## Read order books and estimate execution {#book}

```sh
node kraken-futures-api.mts book --symbol PF_XBTUSD --depth 10 --side buy --size 1
node kraken-futures-api.mts book --symbol PF_ETHUSD --format csv --out exports/kraken-book.csv
```

The program sorts bids from highest to lowest and asks from lowest to highest. When you pass `--size`, it walks through the order book and reports the estimated average price and the difference from the midpoint. This is a snapshot: the actual result can change before an order reaches the exchange.

## Download historical Kraken Futures candles {#candles}

```sh
node kraken-futures-api.mts candles --symbol PF_XBTUSD --interval 1m --days 2 --out exports/kraken-btc.json
node kraken-futures-api.mts candles --symbol PF_XBTUSD --input exports/kraken-btc.json --out exports/kraken-btc.json
node kraken-futures-api.mts candles --symbol PF_XBTUSD --interval 1h --price-type mark --closed --format csv --out exports/kraken-btc-mark.csv
```

Choose `trade`, `mark` or `spot` prices and an interval from `1m` to `1w`. The program requests successive pages until it reaches the end of the range and reports missing intervals. Use `--since` and `--until` for a fixed UTC date range. The `--input` option extends a saved JSON file and refetches its last candle, which may have been unfinished. Add `--closed` to exclude the current unfinished candle.

## Get Kraken Futures funding rates and trades {#funding}

```sh
node kraken-futures-api.mts funding --symbol PF_XBTUSD --days 7 --group day
node kraken-futures-api.mts funding --symbol PF_ETHUSD --days 30 --group none --format csv --out exports/kraken-funding.csv
node kraken-futures-api.mts trades --symbol PF_XBTUSD --min 10000
node kraken-futures-api.mts trades --symbol PF_XBTUSD --type liquidation
```

Funding summaries use Kraken's relative funding rate, expressed as a percentage, for the hourly funding periods returned by the API. The annualised value is a simple extrapolation. Dated futures do not have periodic funding. Recent public trades include fills and liquidations reported by Kraken.

## Monitor markets and run a local dashboard {#dashboard}

```sh
node kraken-futures-api.mts snapshot --base BTC --out exports/kraken-snapshot.json
node kraken-futures-api.mts watch --symbol PF_XBTUSD,PF_ETHUSD --seconds 10 --count 30 --out exports/kraken-watch.jsonl
node kraken-futures-api.mts serve --port 3000
```

`watch` writes one JSON line per contract and poll, including changes in mark price and open interest since the previous poll. Omit `--count` to continue until Ctrl+C.

Open `http://127.0.0.1:3000` to browse contracts, order books and funding. The dashboard listens only on localhost and exposes the read-only endpoints `/api/markets`, `/api/book` and `/api/funding`. For continuous WebSocket updates, use the [Kraken WebSocket guide](/guides/websockets).

## Read Kraken Futures positions and preview orders {#account}

```sh
node kraken-futures-api.mts account --out exports/kraken-account.json
node kraken-futures-api.mts order --symbol PF_XBTUSD --side buy --size 0.001 --price 40000 --post-only
node kraken-futures-api.mts cancel --order-id YOUR_ORDER_ID
```

Set `KRAKEN_FUTURES_API_KEY` and `KRAKEN_FUTURES_API_SECRET` in your server environment for account access. Use a dedicated Kraken Futures API key with a strict IP whitelist and only the minimum permissions needed. A read-only key is sufficient for `account`. Keep trading and withdrawal permissions separate and never commit keys to source control.

The account report combines wallets, open positions, open orders and recent fills. Estimated position profit or loss is calculated from the entry price and current mark price, before funding and other adjustments.

Order previews use public contract specifications and check the size step, price tick and maximum position size. They do not need credentials. Add `--reduce-only` to reduce an existing position. Each order request receives a unique client order ID.

Kraken has retired its Futures demo environment. Adding `--send` therefore submits the request to the live account. Review the preview before submitting. If a request fails without a clear result, check the account's orders and fills for the client order ID before trying again.

## Frequently asked questions {#faq}

### Does the Kraken Futures API need an API key?

No API key is needed for instruments, tickers, order books, candles, funding history or recent public trades. Account data and orders require Kraken Futures API credentials.

### Can I use Kraken Spot API keys for Kraken Futures?

Create credentials for Kraken Futures and configure them separately from your Spot credentials.

### What is the difference between mark price and index price?

The index price represents the underlying market. The mark price is used to value futures positions. The difference between them is the basis reported by this program.

Use the same SDK for [Kraken Spot market data](/guides/market-data). Find SDKs for other exchanges at [Siebly](https://siebly.io/) and [siebly.com](https://siebly.com/).

## Complete Kraken Futures API program {#complete-kraken-futures-program}

<<< @/../examples/kraken-futures-api.ts

## Where to go next {#next-steps}

- [Stream Kraken market data over WebSocket](/guides/websockets)
- [Read crypto futures data across 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-futures-api.html)
- [Bybit Futures API](https://docs.siebly.com/bybit/guides/bybit-futures-api.html)
- [OKX Futures API](https://docs.siebly.com/okx/guides/okx-futures-api.html)

## Kraken Funding Rate API guide {#kraken-funding-rate-api}

To read current and historical Kraken funding rates and estimate funding payments, see the [Kraken Funding Rate API guide](/guides/kraken-funding-rate-api).

## Kraken Positions API guide {#kraken-positions-api}

To read open futures positions, check liquidation distances and monitor position changes, see the [Kraken Positions API guide](/guides/kraken-positions-api).
