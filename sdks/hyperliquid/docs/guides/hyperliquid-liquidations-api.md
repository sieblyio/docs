---
title: "Hyperliquid Liquidations API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Build a Hyperliquid liquidation map in TypeScript with @siebly/hyperliquid-api. Find wallets close to liquidation, download liquidation history and receive live liquidation events."
---

# Hyperliquid Liquidations API in TypeScript and Node.js

Hyperliquid reports the liquidation price of each open perpetual position. The [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) SDK reads these positions using public wallet addresses. The [complete program](#complete-program) groups sampled positions into a liquidation map and also retrieves past liquidation events.

## Install and build a Hyperliquid liquidation map {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/hyperliquid-api
```

Save the complete program as `hyperliquid-liquidations-api.mts`, then run:

```sh
node hyperliquid-liquidations-api.mts map --coin BTC --sample 30 --format table
node hyperliquid-liquidations-api.mts map --coin xyz:TSLA --sample 20 --bucket 0.5 --format table
```

The program reads recent trades in the selected market and ranks wallets by the value they traded. It then calls `getPerpAccountSummary()` for up to `--sample` wallets, with a maximum of 100. Add `--collect 60` to gather wallets from 60 seconds of live trades as well. For a HIP-3 market, include the DEX prefix in `--coin`.

Each row groups positions by the `liquidationPx` returned by Hyperliquid. The row width defaults to 1% of the current mark price. `longValue` and `shortValue` add up the current position values, in the market's collateral currency.

This map covers only the sampled wallets. It is not a map of every position on Hyperliquid, and the values are current position values rather than predictions of how much will be liquidated.

## Find positions close to their Hyperliquid liquidation price {#positions}

```sh
WALLET=0x0000000000000000000000000000000000000001
node hyperliquid-liquidations-api.mts positions --coin BTC --wallets "$WALLET" --format table
node hyperliquid-liquidations-api.mts positions --coin ETH --within 5 --format csv
```

Replace the example address with the main trading account, subaccount or vault address. Positions are sorted by `distancePercent`, the absolute difference between the mark price and liquidation price as a percentage of the mark price. `--within 5` keeps positions within 5%.

Hyperliquid can return `liquidationPx: null`. These positions remain in the positions output with a null distance and are omitted from the map. A position's liquidation price can change when its margin changes or when other positions share its cross margin.

## Download Hyperliquid liquidation history {#history}

```sh
node hyperliquid-liquidations-api.mts history --wallets "$WALLET" --days 30 --format json
node hyperliquid-liquidations-api.mts history --wallets "$WALLET" --days 90 --coin ETH --format csv --out liquidations.csv
```

`history` reads non-funding ledger updates and selects entries whose type is `liquidation`. Without `--coin`, it includes every market in those entries. If one ledger event liquidated several positions, `eventPositionValue` is the value of the whole event and is repeated on each of that event's rows.

Each ledger request returns up to 2,000 entries. When a page is full, the program requests the next page starting at the last timestamp. Overlapping entries are removed. If pagination cannot continue, reduce `--days`.

## Stream Hyperliquid liquidation events {#watch}

```sh
node hyperliquid-liquidations-api.mts watch --wallets "$WALLET" --seconds 300 --out liquidation-events.jsonl
```

`watch` subscribes to `userEvents` for one wallet. It writes each `liquidation` event received on the `user` channel as a JSON line. An event identifies the liquidated account and the liquidator, and includes the account value and notional position value. No line is written while that account has no liquidation events.

The recording captures events delivered during the connection. Run `history` afterwards to check for events missed during a disconnection.

## Save and reopen a liquidation map {#save}

```sh
node hyperliquid-liquidations-api.mts map --coin HYPE --sample 50 --out hype-liquidations.json
node hyperliquid-liquidations-api.mts map --input hype-liquidations.json --bucket 2 --format table
node hyperliquid-liquidations-api.mts positions --input hype-liquidations.json --format csv --out hype-positions.csv
```

Saving with the default JSON format keeps the complete snapshot. Reopening it with `--input` makes no network requests. Files created with `--out` are never overwritten; create any parent directory before running the command.

## Open a Hyperliquid liquidation dashboard {#dashboard}

```sh
node hyperliquid-liquidations-api.mts serve --coin BTC --sample 30 --seconds 600 --port 8798
```

Open `http://127.0.0.1:8798`. The dashboard refreshes the same set of wallets every 30 seconds and serves JSON at `/api/snapshot`. Change the refresh period with `--interval`. The server listens only on localhost. Press Ctrl+C to stop it early.

## Hyperliquid liquidations API questions {#faq}

### Does the Hyperliquid liquidation API need an API key?

No. Every command in this program reads public data. Pass the address of the account, subaccount or vault that holds the positions.

### Can I use this program on Hyperliquid Testnet?

Yes. Add `--testnet` to a command. Wallets and markets on Testnet are separate from Mainnet.

### What happens if one wallet cannot be read?

The program prints the failed address to standard error and keeps the other wallets. The saved JSON snapshot lists failed requests, and the command exits with status 1.

## Complete Hyperliquid liquidations API program {#complete-program}

<<< @/../examples/hyperliquid-liquidations-api.ts

## Related liquidation and position guides {#next-steps}

- [Read crypto liquidations across exchanges](/guides/crypto-liquidations-api)
- [Draw a crypto liquidation heatmap by time and price](/guides/crypto-liquidation-heatmap-api)
- [Read Hyperliquid positions](/guides/hyperliquid-positions-api)
- [Read Hyperliquid open interest](/guides/hyperliquid-open-interest-api)
- [Hyperliquid SDK overview](https://siebly.com/sdk/hyperliquid/)
- [Hyperliquid documentation home](https://docs.siebly.com/hyperliquid/)
- [Siebly SDKs](https://siebly.io/)
