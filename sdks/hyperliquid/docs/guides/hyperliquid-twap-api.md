---
title: "Hyperliquid TWAP API in TypeScript: place, cancel and track orders"
titleTemplate: ":title | Siebly Docs"
description: "Use the Hyperliquid API in TypeScript to place and cancel TWAP orders, download TWAP fills and track execution on native perpetuals and HIP-3 markets with the Siebly SDK."
---

# Hyperliquid TWAP API in TypeScript {#hyperliquid-twap-api}

A time-weighted average price (TWAP) order splits a larger order into smaller orders that Hyperliquid executes over time. The [@siebly/hyperliquid-api](https://www.npmjs.com/package/@siebly/hyperliquid-api) Hyperliquid TypeScript SDK from [Siebly](https://siebly.io/) handles request signing and returns typed order and fill data. The [complete program](#complete-program) plans, submits and cancels TWAP orders and provides a local dashboard for tracking them.

## Install and list Hyperliquid TWAP orders {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/hyperliquid-api
```

Save the complete program as `hyperliquid-twap-api.mts` and run:

```sh
node hyperliquid-twap-api.mts orders --wallet 0xYOUR_PUBLIC_WALLET
node hyperliquid-twap-api.mts active --wallet 0xYOUR_PUBLIC_WALLET --coin BTC
```

Reading TWAP history requires only a public wallet address. You can also set `HYPERLIQUID_ACCOUNT_ADDRESS`. `orders` shows the latest status of each order returned by `getTwapHistory()`, including activated, waitingForTrigger, finished, stopped, terminated and error states. `active` shows only activated orders and orders waiting for a trigger.

The initial history entry for an active TWAP can show zero executed size even after fills have occurred. The program adds the executed fills to calculate current progress and the average execution price.

## Place a Hyperliquid TWAP order {#submit}

Preview an order distribution first:

```sh
node hyperliquid-twap-api.mts plan --coin BTC --side buy --size 0.01 --minutes 30 --parts 5
```

`plan` shows an even distribution across the duration, respecting the market's size decimals. These rows are estimates for comparison. Hyperliquid determines the actual suborders.

Prepare a TWAP order on testnet:

```sh
node hyperliquid-twap-api.mts submit --coin ETH --side buy --size 0.1 --minutes 30 --randomise --testnet
```

Submission and cancellation are dry runs by default. To send the order, set `HYPERLIQUID_PRIVATE_KEY` in your environment, optionally set `HYPERLIQUID_ACCOUNT_ADDRESS` to the account address, and add `--execute`. Use a dedicated API wallet for trading, expire or revoke it when it is no longer needed, and keep its key out of version control. For any exchange API keys, grant only the minimum permissions needed and restrict keys with a strict IP whitelist.

```sh
node hyperliquid-twap-api.mts submit --coin ETH --side buy --size 0.1 --minutes 30 --randomise --testnet --execute
```

The program calls `submitTwapOrder()` and prints the returned TWAP ID. Add `--reduce-only` to reduce an existing position only. Omit `--testnet` to use mainnet.

For a HIP-3 perpetual, prefix the coin with its DEX name, for example `--coin xyz:XYZ100`.

## Cancel a Hyperliquid TWAP order {#cancel}

```sh
node hyperliquid-twap-api.mts cancel --coin ETH --id 123 --testnet
node hyperliquid-twap-api.mts cancel --coin ETH --id 123 --testnet --execute
```

Cancellation uses `cancelTwapOrder()`. Fills that already occurred remain part of your trading history.

## Download and summarise TWAP fills {#fills}

```sh
node hyperliquid-twap-api.mts fills --wallet 0xYOUR_PUBLIC_WALLET --days 7 --out exports/twap-fills.csv
node hyperliquid-twap-api.mts summary --wallet 0xYOUR_PUBLIC_WALLET --group day --out exports/daily.json
node hyperliquid-twap-api.mts summary --wallet 0xYOUR_PUBLIC_WALLET --group twap --coin BTC
node hyperliquid-twap-api.mts compare --wallet 0xYOUR_PUBLIC_WALLET --id 123
```

Fills cover the last seven days by default. Set `--from` and `--to` to ISO dates or millisecond timestamps for another range. The program pages through `getUserTwapSliceFillsByTime()` and removes duplicate fills between pages. Group summaries by `coin`, `day` (UTC) or `twap`.

`compare` compares the average execution price with an estimate derived from market candles. A positive difference in basis points means the order bought above or sold below that estimate. The result is approximate because it uses the high, low and close of each candle.

## Watch TWAP orders and run a dashboard {#dashboard}

```sh
node hyperliquid-twap-api.mts watch --wallet 0xYOUR_PUBLIC_WALLET --samples 120 --every 15 --out exports/watch.jsonl
node hyperliquid-twap-api.mts serve --wallet 0xYOUR_PUBLIC_WALLET --port 3000
```

`watch` prints active orders initially and then prints changes. The read-only dashboard at `http://127.0.0.1:3000` refreshes every 15 seconds. Its `/api/orders` endpoint accepts `coin`, `active=true` and `format=csv`.

## Frequently asked questions {#faq}

### How do I place a TWAP order with the Hyperliquid JavaScript SDK?

Create a signing `RestClient` and call `submitTwapOrder()` with the asset, side, size and duration in minutes. The [complete program](#complete-program) validates the size against the market metadata before sending the request.

### Can I use ordinary market orders instead?

Yes. See the [Hyperliquid orders guide](/guides/orders) for limit and market orders.

## Complete TWAP API program {#complete-program}

<<< @/../examples/hyperliquid-twap-api.ts

## Where to go next {#next-steps}

- [Place Hyperliquid orders](/guides/orders)
- [Trade HIP-3 markets](https://docs.siebly.com/hyperliquid/guides/hyperliquid-hip3-api.html)
- [Track Hyperliquid positions and account data](/guides/hyperliquid-positions-api)
- [Explore Siebly SDKs for other exchanges](https://siebly.com/)
- [Schedule recurring Hyperliquid purchases with a DCA bot](/guides/hyperliquid-dca-bot)

## Crypto TWAP API for 10 exchanges {#crypto-twap-api}

To schedule and simulate TWAP, VWAP and percentage-of-volume orders on Hyperliquid and nine other exchanges, see the [crypto TWAP API guide](/guides/crypto-twap-api).
