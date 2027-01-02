---
title: "HTX Positions API: Get Open Futures Positions in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Get open HTX futures positions in TypeScript with @siebly/htx-api. Read long and short positions, liquidation prices and unrealised PnL, and monitor changes."
faq:
  - q: "How do I get my open HTX positions?"
    a: "Use `FuturesClient.getLinearSwapCrossPositions()` and `FuturesClient.getLinearSwapIsolatedPositions()`. The complete program returns open positions, sorted by position value, and hides positions with a size of zero."
  - q: "Does the HTX positions API need an API key?"
    a: "Yes. Create a read-only HTX API key with a strict IP whitelist and the minimum permissions needed to read futures positions. Do not enable trading or withdrawals."
  - q: "How do I check the HTX liquidation price of a position?"
    a: "The liquidationPrice field contains the liquidation price reported by HTX, and liquidationDistancePct shows how far the current market price is from it. Both can be null when the exchange does not report a price."
  - q: "Can this program close HTX positions?"
    a: "No. It only reads positions, saves snapshots and displays a local dashboard."
---

# HTX Positions API: Get Open Futures Positions in TypeScript

Use the HTX positions API to read your open long and short futures positions, including entry prices, liquidation prices and unrealised profit or loss. This program uses [`@siebly/htx-api`](https://www.npmjs.com/package/@siebly/htx-api), the HTX TypeScript SDK from [Siebly](https://siebly.com/).

## Install and configure the HTX SDK {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/htx-api
```

Save the [complete program](#complete-program) as `htx-positions-api.mts`. Create a read-only API key with strict IP whitelisting and the minimum permissions required to read positions. Do not enable trading or withdrawal permissions. Store the credentials in server environment variables: `HTX_API_KEY`, `HTX_API_SECRET`.

## Get open HTX futures positions {#list}

```sh
node htx-positions-api.mts list
node htx-positions-api.mts list --assets BTC,ETH --side long --json
```

The program calls `FuturesClient.getLinearSwapCrossPositions()` and `FuturesClient.getLinearSwapIsolatedPositions()` to read HTX Linear cross and isolated margin futures. The program reads cross-margin and isolated-margin positions and combines them in one result. HTX position values use the last traded price.

| Field | Meaning |
| --- | --- |
| `symbol`, `side` | Market symbol and long or short direction |
| `size`, `sizeUnit` | In contracts; `sizeUnit` identifies the unit |
| `baseSize` | Position size in the underlying asset, or `null` if unavailable |
| `entryPrice`, `markPrice` | Entry price and the current price used to value the position |
| `liquidationPrice`, `liquidationDistancePct` | Liquidation price and the percentage distance to it |
| `notionalUsd` | Absolute position value in USD |
| `unrealisedPnl`, `pnlCurrency` | Unrealised profit or loss and its currency |

## Calculate HTX exposure and find positions near liquidation {#exposure}

```sh
node htx-positions-api.mts list --near-liquidation 10
```

The summary totals long and short dollar exposure for each asset. Net exposure is long value minus short value. The program treats supported dollar stablecoins as one US dollar for this calculation. Unrealised PnL is grouped by currency.

`--near-liquidation 10` shows positions within 10 percent of liquidation, including those that have passed the liquidation price. Positions for which HTX does not report a liquidation price are excluded from this filtered view.

## Export and compare HTX positions {#export}

```sh
node htx-positions-api.mts list --out exports/htx-before.json
node htx-positions-api.mts compare --against exports/htx-before.json --out exports/htx-after.json
node htx-positions-api.mts list --out exports/htx-positions.csv
node htx-positions-api.mts list --input exports/htx-before.json --side short --json
```

`compare` reports positions that were opened, closed, increased or decreased. A change from long to short appears as one closed position and one new position. Save unfiltered snapshots for comparisons. If a request fails, that exchange is excluded from the comparison, so missing data is not reported as closed positions. Saved files are readable only by their owner, and `--out` replaces an existing file with the same name. Reading a saved snapshot with `--input` requires no API key.

## Monitor HTX position changes {#watch}

```sh
node htx-positions-api.mts watch --interval 30 --count 5 --json
```

`watch --json` prints one JSON object per poll. The minimum interval is 10 seconds. Omit `--count` to continue until you press Ctrl+C.

## Run a local HTX positions dashboard {#dashboard}

```sh
node htx-positions-api.mts serve --port 3000
curl http://127.0.0.1:3000/positions.json
curl -o htx-positions.csv http://127.0.0.1:3000/positions.csv
```

Open `http://127.0.0.1:3000` to view exposure by asset and individual positions. The server listens only on localhost, caches live results for 30 seconds and cannot place orders.

## HTX Positions API questions {#faq}

### How do I get my open HTX positions?

Use `FuturesClient.getLinearSwapCrossPositions()` and `FuturesClient.getLinearSwapIsolatedPositions()`. The complete program returns open positions, sorted by position value, and hides positions with a size of zero.

### Does the HTX positions API need an API key?

Yes. Create a read-only HTX API key with a strict IP whitelist and the minimum permissions needed to read futures positions. Do not enable trading or withdrawals.

### How do I check the HTX liquidation price of a position?

The liquidationPrice field contains the liquidation price reported by HTX, and liquidationDistancePct shows how far the current market price is from it. Both can be null when the exchange does not report a price.

### Can this program close HTX positions?

No. It only reads positions, saves snapshots and displays a local dashboard.

## HTX Positions API program {#complete-program}

<<< @/../examples/htx-positions-api.ts

## Related guides {#related}

- [HTX Futures API](/guides/htx-futures-api)
- [HTX Funding Rate API](/guides/htx-funding-rate-api)
- [HTX authentication](/guides/authentication)
- [Compare crypto positions across 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-positions-api.html)
- [Siebly crypto exchange SDKs](https://siebly.io/)

## HTX Trade History API guide {#htx-trade-history-api}

To download and export your HTX account fills, see the [HTX Trade History API guide](/guides/htx-trade-history-api).
