---
title: "Binance Convert API in TypeScript: quotes, conversions and history"
titleTemplate: ":title | Siebly Docs"
description: "Use the Binance Convert API in TypeScript to list supported assets, estimate conversions, request and accept quotes, and export conversion history with the Siebly Binance SDK."
---

# Binance Convert API in TypeScript {#binance-convert-api}

Binance Convert exchanges one asset for another at a quoted rate, without placing an order in the order book. Each conversion pair has its own minimum and maximum amounts, and a quote is valid for a limited time.

Use [binance](https://www.npmjs.com/package/binance), the Binance TypeScript SDK from [Siebly](https://siebly.io/), to build the [complete program](#complete-program). It finds conversion routes, estimates amounts from public Spot prices, requests quotes and exports your conversion history.

## Install and list Binance Convert pairs {#install}

Use Node.js 24 or later.

```sh
npm install binance
```

Save the complete program as `binance-convert-api.mts` and run:

```sh
node binance-convert-api.mts pairs --from BTC --to USDT
node binance-convert-api.mts pairs --from ETH --limit 500 --out exports/eth-pairs.csv
node binance-convert-api.mts assets --limit 20
```

These commands are public. Pairs are directional, so a pair from BTC to USDT does not by itself mean that USDT can be converted to BTC. Lists show 100 rows by default. Set `--limit` to show more; include a high enough limit when saving a complete snapshot.

## Estimate crypto conversions without an API key {#estimate}

```sh
node binance-convert-api.mts estimate --from BTC --to USDT --amount 0.01
```

The program lists the direct pair and two-step routes through assets such as USDT, BTC and ETH. It checks each step against the conversion limits and estimates the received amount from public Binance Spot prices. These estimates are not executable quotes. Actual quotes can differ, and each conversion in a two-step route is separate.

To estimate several conversions at once, create `conversions.json`:

```json
[
  { "from": "BTC", "to": "USDT", "amount": 0.01 },
  { "from": "ETH", "to": "SOL", "amount": 1 }
]
```

Then run:

```sh
node binance-convert-api.mts batch --input conversions.json --out exports/conversions.csv
```

The batch command returns one row per entry and reports unsupported or invalid entries without stopping the rest.

## Record estimates and detect pair changes {#monitor}

```sh
node binance-convert-api.mts record --from ETH --to BTC --amount 1 --samples 20 --every 30 --format jsonl --out exports/estimates.jsonl
node binance-convert-api.mts pairs --from BTC --limit 1000 --out exports/btc-before.json
node binance-convert-api.mts compare --from BTC --before exports/btc-before.json
```

`compare` reports added and removed pairs and changes to conversion limits. Use the same filters as the saved snapshot.

## Request and accept a Binance Convert quote {#quote}

Set `BINANCE_API_KEY` and `BINANCE_API_SECRET` in your environment. Give the key only the minimum permissions needed: read access for history, or spot trading access if you will accept quotes. Disable withdrawals and use a strict IP whitelist.

```sh
node binance-convert-api.mts precision --from BTC
node binance-convert-api.mts quote --from BTC --to USDT --amount 0.01 --wallet SPOT --valid 1m --out exports/quote.json
node binance-convert-api.mts accept --quote exports/quote.json --minReceive 100
```

`quote` requires `--out` and saves the returned quote as JSON. `--wallet` can be `SPOT`, `FUNDING` or `SPOT_FUNDING`. Binance returns a quote ID only when the wallet has enough funds.

`accept` previews the saved quote. Add `--execute` only when you want to perform the conversion. Before accepting, it rejects an expired quote and checks `--minReceive`, the minimum amount of the destination asset. If accepting a quote times out, check your conversion history before requesting another quote.

`accept` prints to the terminal. Use `--format json` if another program needs to read the result.

## Export Binance Convert history {#history}

```sh
node binance-convert-api.mts history --days 90 --out exports/convert-history.csv
node binance-convert-api.mts summary --days 30 --group day
node binance-convert-api.mts orders
```

`history` reads up to 365 days, split into windows of at most 30 days. It splits a window further when Binance reports more data. `summary` groups results by asset pair and status, or also by day with `--group day`. `orders` lists open Convert limit orders.

## Run a local Binance Convert dashboard {#dashboard}

```sh
node binance-convert-api.mts serve --port 3000
```

Open `http://127.0.0.1:3000` and enter an asset to see where it can be converted. The localhost dashboard serves public data only. `/api/pairs` accepts `from`, `to` and `format=csv`.

## Frequently asked questions {#faq}

### Does the Binance Convert API need an API key?

No API key is needed to list supported conversion pairs. Quotes, conversions and account history require an API key.

### How long is a Binance Convert quote valid?

This program can request 10 seconds, 30 seconds or 1 minute. Check the quote's `validTimestamp` before accepting it.

### What is the difference between Binance Convert and Spot trading?

Binance Convert gives you a quote for exchanging one asset for another. Spot trading places buy or sell orders for a trading pair. See the [Binance orders guide](/guides/orders) for Spot orders.

## Complete Binance Convert API program {#complete-program}

<<< @/../examples/binance-convert-api.ts

## Where to go next {#next-steps}

- [Get started with the Binance API](/guides/binance-api-nodejs)
- [Create and secure Binance API keys](/guides/api-key)
- [Read Hyperliquid Spot markets](https://docs.siebly.com/hyperliquid/guides/hyperliquid-spot-api.html)
- [Explore Siebly SDKs for other exchanges](https://siebly.com/)
