---
title: "Kraken Positions API: Get Open Futures Positions in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Get open Kraken futures positions in TypeScript with @siebly/kraken-api. Read long and short positions, liquidation prices and unrealised PnL, and monitor changes."
faq:
  - q: "How do I get my open Kraken positions?"
    a: "Use `DerivativesClient.getOpenPositions()`. The complete program returns open positions, sorted by position value, and hides positions with a size of zero."
  - q: "Does the Kraken positions API need an API key?"
    a: "Yes. Create a read-only Kraken API key with a strict IP whitelist and the minimum permissions needed to read futures positions. Do not enable trading or withdrawals."
  - q: "How do I check the Kraken liquidation price of a position?"
    a: "The liquidationPrice field contains the liquidation price reported by Kraken, and liquidationDistancePct shows how far the current market price is from it. Both can be null when the exchange does not report a price."
  - q: "Can this program close Kraken positions?"
    a: "No. It only reads positions, saves snapshots and displays a local dashboard."
---

# Kraken Positions API: Get Open Futures Positions in TypeScript

Use the Kraken positions API to read your open long and short futures positions, including entry prices, liquidation prices and unrealised profit or loss. This program uses [`@siebly/kraken-api`](https://www.npmjs.com/package/@siebly/kraken-api), the Kraken TypeScript SDK from [Siebly](https://siebly.io/).

## Install and configure the Kraken SDK {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/kraken-api
```

Save the [complete program](#complete-program) as `kraken-positions-api.mts`. Create a read-only API key with strict IP whitelisting and the minimum permissions required to read positions. Do not enable trading or withdrawal permissions. Store the credentials in server environment variables: `KRAKEN_FUTURES_API_KEY`, `KRAKEN_FUTURES_API_SECRET`.

## Get open Kraken futures positions {#list}

```sh
node kraken-positions-api.mts list
node kraken-positions-api.mts list --assets BTC,ETH --side long --json
```

The program calls `DerivativesClient.getOpenPositions()` to read Kraken Kraken Futures. Kraken Futures uses a separate API key from Kraken Spot. The program calculates unrealised PnL from the entry price and current mark price, excluding funding.

| Field | Meaning |
| --- | --- |
| `symbol`, `side` | Market symbol and long or short direction |
| `size`, `sizeUnit` | Depends on the futures contract; `sizeUnit` identifies the unit |
| `baseSize` | Position size in the underlying asset, or `null` if unavailable |
| `entryPrice`, `markPrice` | Entry price and the current price used to value the position |
| `liquidationPrice`, `liquidationDistancePct` | Liquidation price and the percentage distance to it |
| `notionalUsd` | Absolute position value in USD |
| `unrealisedPnl`, `pnlCurrency` | Unrealised profit or loss and its currency |

## Calculate Kraken exposure and find positions near liquidation {#exposure}

```sh
node kraken-positions-api.mts list --near-liquidation 10
```

The summary totals long and short dollar exposure for each asset. Net exposure is long value minus short value. The program treats supported dollar stablecoins as one US dollar for this calculation. Unrealised PnL is grouped by currency.

`--near-liquidation 10` shows positions within 10 percent of liquidation, including those that have passed the liquidation price. Positions for which Kraken does not report a liquidation price are excluded from this filtered view.

## Export and compare Kraken positions {#export}

```sh
node kraken-positions-api.mts list --out exports/kraken-before.json
node kraken-positions-api.mts compare --against exports/kraken-before.json --out exports/kraken-after.json
node kraken-positions-api.mts list --out exports/kraken-positions.csv
node kraken-positions-api.mts list --input exports/kraken-before.json --side short --json
```

`compare` reports positions that were opened, closed, increased or decreased. A change from long to short appears as one closed position and one new position. Save unfiltered snapshots for comparisons. If a request fails, that exchange is excluded from the comparison, so missing data is not reported as closed positions. Saved files are readable only by their owner, and `--out` replaces an existing file with the same name. Reading a saved snapshot with `--input` requires no API key.

## Monitor Kraken position changes {#watch}

```sh
node kraken-positions-api.mts watch --interval 30 --count 5 --json
```

`watch --json` prints one JSON object per poll. The minimum interval is 10 seconds. Omit `--count` to continue until you press Ctrl+C.

## Run a local Kraken positions dashboard {#dashboard}

```sh
node kraken-positions-api.mts serve --port 3000
curl http://127.0.0.1:3000/positions.json
curl -o kraken-positions.csv http://127.0.0.1:3000/positions.csv
```

Open `http://127.0.0.1:3000` to view exposure by asset and individual positions. The server listens only on localhost, caches live results for 30 seconds and cannot place orders.

## Kraken Positions API questions {#faq}

### How do I get my open Kraken positions?

Use `DerivativesClient.getOpenPositions()`. The complete program returns open positions, sorted by position value, and hides positions with a size of zero.

### Does the Kraken positions API need an API key?

Yes. Create a read-only Kraken API key with a strict IP whitelist and the minimum permissions needed to read futures positions. Do not enable trading or withdrawals.

### How do I check the Kraken liquidation price of a position?

The liquidationPrice field contains the liquidation price reported by Kraken, and liquidationDistancePct shows how far the current market price is from it. Both can be null when the exchange does not report a price.

### Can this program close Kraken positions?

No. It only reads positions, saves snapshots and displays a local dashboard.

## Kraken Positions API program {#complete-program}

<<< @/../examples/kraken-positions-api.ts

## Related guides {#related}

- [Kraken Account Balance API](/guides/kraken-account-balance-api)
- [Kraken Futures API](/guides/kraken-futures-api)
- [Kraken Funding Rate API](/guides/kraken-funding-rate-api)
- [Kraken authentication](/guides/authentication)
- [Compare crypto positions across 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-positions-api.html)
- [Siebly crypto exchange SDKs](https://siebly.io/)

## Kraken Trade History API guide {#kraken-trade-history-api}

To download and export your Kraken account fills, see the [Kraken Trade History API guide](/guides/kraken-trade-history-api).
