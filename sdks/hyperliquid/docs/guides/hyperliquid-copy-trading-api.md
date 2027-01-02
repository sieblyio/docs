---
title: "Hyperliquid Copy Trading API in TypeScript: track wallets and mirror positions"
titleTemplate: ":title | Siebly Docs"
description: "Build a Hyperliquid copy trading integration in TypeScript with @siebly/hyperliquid-api. Track several public wallets, stream fills to signed webhooks and calculate orders that mirror a leader's perpetual positions."
faq:
  - q: "Does Hyperliquid have a copy trading API?"
    a: "Hyperliquid wallet positions, open orders and fills are public. You can read a leader wallet with @siebly/hyperliquid-api, calculate the difference from another wallet's positions and submit orders for that other wallet."
  - q: "Do I need a private key to track a Hyperliquid wallet?"
    a: "No. Use the wallet's public address. The program on this page reads public data and creates unsigned orders without requesting a private key."
  - q: "How do I track multiple Hyperliquid wallets over WebSocket?"
    a: "Open one WebSocket connection and subscribe to userFills for each wallet. The initial message for a wallet contains a snapshot of recent fills."
---

# Hyperliquid copy trading API in TypeScript {#hyperliquid-copy-trading-api}

Track public Hyperliquid wallets and build a copy trading integration with [@siebly/hyperliquid-api](https://www.npmjs.com/package/@siebly/hyperliquid-api). The [complete program](#complete-program) reads positions, streams fills from up to ten wallets, sends signed webhooks and calculates the orders needed to bring a follower wallet's perpetual positions in line with a leader wallet.

The program only reads public data. It generates unsigned orders and never submits a trade.

## Install and read wallets {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/hyperliquid-api
```

Save the complete program as `hyperliquid-copy-trading-api.mts`. Pass public wallet addresses, optionally with labels:

```sh
node hyperliquid-copy-trading-api.mts snapshot --wallets leader=0xLEADER_ADDRESS,follower=0xFOLLOWER_ADDRESS --out snapshot.json
```

The snapshot contains each wallet's perpetual account value, open positions and up to 50 matching recent fills. Add `--testnet` to use Hyperliquid Testnet.

## Stream trades from several Hyperliquid wallets {#stream}

```sh
node hyperliquid-copy-trading-api.mts watch --wallets leader=0xLEADER_ADDRESS --seconds 300 --coins BTC,ETH,HYPE/USDC --min-notional 100 --out fills.jsonl
```

`watch` subscribes to `userFills` for every wallet on one WebSocket connection. Hyperliquid sends a snapshot when the subscription starts. The program records those initial fills only with `--include-snapshot`; by default, it emits subsequent fills.

Each event has an `id` made from the wallet, market, timestamp, trade ID and order ID. The program suppresses duplicate IDs within the process. When you reuse the same `--out` file, it also reads that file at startup so it does not append the same events again. Spot identifiers are converted to readable pairs such as `HYPE/USDC`.

`--coins` accepts market names and `--min-notional` sets the minimum fill value. For Spot pairs, this value is in the pair's quote token.

## Send wallet trades to a signed webhook {#webhook}

Set the receiving URL and a shared secret in server environment variables:

```sh
export COPY_WEBHOOK_URL='https://example.com/hyperliquid-events'
export COPY_WEBHOOK_SECRET='replace-with-a-long-random-secret'

node hyperliquid-copy-trading-api.mts watch --wallets leader=0xLEADER_ADDRESS --seconds 300 --out fills.jsonl --webhook
```

The program posts each event as JSON. It delivers events in sequence and retries a failed delivery up to three times. Deliveries require HTTPS, except for a receiver on localhost.

Verify the `x-copy-signature` header on your receiver by computing an HMAC-SHA256 of the `x-copy-timestamp` header, a full stop and the raw request body. Compare signatures in constant time, reject old timestamps and deduplicate events using `x-copy-event-id`, because a retry can deliver the same event twice.

The event is written to the JSONL file before webhook delivery. If all delivery attempts fail, the recorded event remains in that file, where your own importer can read it.

## Calculate orders that mirror a leader's positions {#plan}

```sh
node hyperliquid-copy-trading-api.mts plan --leader 0xLEADER_ADDRESS --follower 0xFOLLOWER_ADDRESS --max-notional 100 --out plan.json

node hyperliquid-copy-trading-api.mts plan --leader 0xLEADER_ADDRESS --follower 0xFOLLOWER_ADDRESS --ratio 0.1 --coins BTC,ETH

node hyperliquid-copy-trading-api.mts monitor --leader 0xLEADER_ADDRESS --follower 0xFOLLOWER_ADDRESS --interval 30 --seconds 300
```

For each perpetual market, the target size is the leader's signed position size multiplied by the copy ratio. Without `--ratio`, the ratio is the follower's account value divided by the leader's account value. The program compares that target with the follower's current position.

- A positive position is long and a negative position is short.
- An order that reduces an existing position is marked `reduceOnly`.
- When the leader and follower hold opposite sides, the plan closes the follower's existing position first. The market is listed in `deferredReversals`. Run `plan` again after that close to calculate the new position.
- Markets held by the follower but absent from the leader have a target of zero. Use `--coins` to limit which markets the program manages.
- `--max-notional` caps each order's value at 100 USDC by default.
- Orders are unsigned immediate-or-cancel limit orders with a limit price 0.5% beyond the current mid price. The SDK's `resolveAsset()` supplies the asset ID.

The default is Hyperliquid's main perpetual DEX. Add `--dex xyz` to plan for another HIP-3 perpetual DEX. If either account has no value on that DEX, pass an explicit `--ratio`.

`monitor` recalculates the plan at an interval of at least 10 seconds and writes each plan to standard output. Each new plan starts from the wallets' current positions, which also accounts for fills missed during a WebSocket disconnection.

## Submit planned orders from your application {#submit}

If you connect this integration to an account that trades, fetch a fresh plan immediately before submitting and check for orders that have not yet filled. Pass each `order` to the SDK's `submitOrder()` method. See [Hyperliquid API orders](/guides/orders) for submission and cancellation.

Use a dedicated Hyperliquid API wallet with an expiry for the follower account. If the same service also connects to centralised exchanges, give those API keys only the minimum required permissions, disable withdrawals and apply a strict IP whitelist.

## Summarise recorded wallet trades {#report}

```sh
node hyperliquid-copy-trading-api.mts report --input fills.jsonl --out report.csv
```

The report groups recorded fills by wallet and market and shows buy value, sell value and net size. Use a JSON or JSONL extension for `--out` to save JSON instead. To download a longer history, see the [crypto trade history API](/guides/crypto-trade-history-api).

## Frequently asked questions {#faq}

### Does Hyperliquid have a copy trading API?

Hyperliquid wallet positions, open orders and fills are public. You can read a leader wallet with `@siebly/hyperliquid-api`, calculate the difference from another wallet's positions and submit orders for that other wallet.

### Do I need a private key to track a Hyperliquid wallet?

No. Use the wallet's public address. The program on this page reads public data and creates unsigned orders without requesting a private key.

### How do I track multiple Hyperliquid wallets over WebSocket?

Open one WebSocket connection and subscribe to `userFills` for each wallet. The initial message for a wallet contains a snapshot of recent fills.

## Complete Hyperliquid copy trading API program {#complete-program}

<<< @/../examples/hyperliquid-copy-trading-api.ts

## Where to go next {#next-steps}

- [Read Hyperliquid positions](/guides/hyperliquid-positions-api)
- [Stream Hyperliquid account updates](/guides/private-streams)
- [Place stop-loss and take-profit orders](/guides/crypto-stop-loss-take-profit-api)
- [Read Hyperliquid vaults](/guides/hyperliquid-vaults-api)
- [Explore Siebly SDKs](https://siebly.com/)
