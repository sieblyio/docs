---
title: "Bitget Positions API: Get Open Futures Positions in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Get open Bitget futures positions in TypeScript with bitget-api. Read long and short positions, liquidation prices and unrealised PnL, and monitor changes."
faq:
  - q: "How do I get my open Bitget positions?"
    a: "Use `RestClientV2.getFuturesPositions()`. The complete program returns open positions, sorted by position value, and hides positions with a size of zero."
  - q: "Does the Bitget positions API need an API key?"
    a: "Yes. Create a read-only Bitget API key with a strict IP whitelist and the minimum permissions needed to read futures positions. Do not enable trading or withdrawals."
  - q: "How do I check the Bitget liquidation price of a position?"
    a: "The liquidationPrice field contains the liquidation price reported by Bitget, and liquidationDistancePct shows how far the current market price is from it. Both can be null when the exchange does not report a price."
  - q: "Can this program close Bitget positions?"
    a: "No. It only reads positions, saves snapshots and displays a local dashboard."
---

# Bitget Positions API: Get Open Futures Positions in TypeScript

Use the Bitget positions API to read your open long and short futures positions, including entry prices, liquidation prices and unrealised profit or loss. This program uses [`bitget-api`](https://www.npmjs.com/package/bitget-api), the Bitget TypeScript SDK from [Siebly](https://siebly.io/).

## Install and configure the Bitget SDK {#install}

Use Node.js 24 or later.

```sh
npm install bitget-api
```

Save the [complete program](#complete-program) as `bitget-positions-api.mts`. Create a read-only API key with strict IP whitelisting and the minimum permissions required to read positions. Do not enable trading or withdrawal permissions. Store the credentials in server environment variables: `BITGET_API_KEY`, `BITGET_API_SECRET`, `BITGET_API_PASSPHRASE`.

## Get open Bitget futures positions {#list}

```sh
node bitget-positions-api.mts list
node bitget-positions-api.mts list --assets BTC,ETH --side long --json
```

The program calls `RestClientV2.getFuturesPositions()` to read Bitget Classic account USDT and USDC futures. These futures endpoints read Bitget Classic accounts.

| Field | Meaning |
| --- | --- |
| `symbol`, `side` | Market symbol and long or short direction |
| `size`, `sizeUnit` | In the underlying asset; `sizeUnit` identifies the unit |
| `baseSize` | Position size in the underlying asset, or `null` if unavailable |
| `entryPrice`, `markPrice` | Entry price and the current price used to value the position |
| `liquidationPrice`, `liquidationDistancePct` | Liquidation price and the percentage distance to it |
| `notionalUsd` | Absolute position value in USD |
| `unrealisedPnl`, `pnlCurrency` | Unrealised profit or loss and its currency |

## Calculate Bitget exposure and find positions near liquidation {#exposure}

```sh
node bitget-positions-api.mts list --near-liquidation 10
```

The summary totals long and short dollar exposure for each asset. Net exposure is long value minus short value. The program treats supported dollar stablecoins as one US dollar for this calculation. Unrealised PnL is grouped by currency.

`--near-liquidation 10` shows positions within 10 percent of liquidation, including those that have passed the liquidation price. Positions for which Bitget does not report a liquidation price are excluded from this filtered view.

## Export and compare Bitget positions {#export}

```sh
node bitget-positions-api.mts list --out exports/bitget-before.json
node bitget-positions-api.mts compare --against exports/bitget-before.json --out exports/bitget-after.json
node bitget-positions-api.mts list --out exports/bitget-positions.csv
node bitget-positions-api.mts list --input exports/bitget-before.json --side short --json
```

`compare` reports positions that were opened, closed, increased or decreased. A change from long to short appears as one closed position and one new position. Save unfiltered snapshots for comparisons. If a request fails, that exchange is excluded from the comparison, so missing data is not reported as closed positions. Saved files are readable only by their owner, and `--out` replaces an existing file with the same name. Reading a saved snapshot with `--input` requires no API key.

## Monitor Bitget position changes {#watch}

```sh
node bitget-positions-api.mts watch --interval 30 --count 5 --json
```

`watch --json` prints one JSON object per poll. The minimum interval is 10 seconds. Omit `--count` to continue until you press Ctrl+C.

## Run a local Bitget positions dashboard {#dashboard}

```sh
node bitget-positions-api.mts serve --port 3000
curl http://127.0.0.1:3000/positions.json
curl -o bitget-positions.csv http://127.0.0.1:3000/positions.csv
```

Open `http://127.0.0.1:3000` to view exposure by asset and individual positions. The server listens only on localhost, caches live results for 30 seconds and cannot place orders.

## Bitget Positions API questions {#faq}

### How do I get my open Bitget positions?

Use `RestClientV2.getFuturesPositions()`. The complete program returns open positions, sorted by position value, and hides positions with a size of zero.

### Does the Bitget positions API need an API key?

Yes. Create a read-only Bitget API key with a strict IP whitelist and the minimum permissions needed to read futures positions. Do not enable trading or withdrawals.

### How do I check the Bitget liquidation price of a position?

The liquidationPrice field contains the liquidation price reported by Bitget, and liquidationDistancePct shows how far the current market price is from it. Both can be null when the exchange does not report a price.

### Can this program close Bitget positions?

No. It only reads positions, saves snapshots and displays a local dashboard.

## Bitget Positions API program {#complete-program}

<<< @/../examples/bitget-positions-api.ts

## Related guides {#related}

- [Bitget Account Balance API](/guides/bitget-account-balance-api)
- [Bitget Futures API](/guides/bitget-futures-api)
- [Bitget Funding Rate API](/guides/bitget-funding-rate-api)
- [Bitget authentication](/guides/authentication)
- [Compare crypto positions across 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-positions-api.html)
- [Siebly crypto exchange SDKs](https://siebly.io/)

## Bitget Trade History API guide {#bitget-trade-history-api}

To download and export your Bitget account fills, see the [Bitget Trade History API guide](/guides/bitget-trade-history-api).
