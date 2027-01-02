---
title: "Bybit Positions API: Get Open Futures Positions in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Get open Bybit futures positions in TypeScript with bybit-api. Read long and short positions, liquidation prices and unrealised PnL, and monitor changes."
faq:
  - q: "How do I get my open Bybit positions?"
    a: "Use `RestClientV5.getPositionInfo()`. The complete program returns open positions, sorted by position value, and hides positions with a size of zero."
  - q: "Does the Bybit positions API need an API key?"
    a: "Yes. Create a read-only Bybit API key with a strict IP whitelist and the minimum permissions needed to read futures positions. Do not enable trading or withdrawals."
  - q: "How do I check the Bybit liquidation price of a position?"
    a: "The liquidationPrice field contains the liquidation price reported by Bybit, and liquidationDistancePct shows how far the current market price is from it. Both can be null when the exchange does not report a price."
  - q: "Can this program close Bybit positions?"
    a: "No. It only reads positions, saves snapshots and displays a local dashboard."
---

# Bybit Positions API: Get Open Futures Positions in TypeScript

Use the Bybit positions API to read your open long and short futures positions, including entry prices, liquidation prices and unrealised profit or loss. This program uses [`bybit-api`](https://www.npmjs.com/package/bybit-api), the Bybit TypeScript SDK from [Siebly](https://siebly.io/).

## Install and configure the Bybit SDK {#install}

Use Node.js 24 or later.

```sh
npm install bybit-api
```

Save the [complete program](#complete-program) as `bybit-positions-api.mts`. Create a read-only API key with strict IP whitelisting and the minimum permissions required to read positions. Do not enable trading or withdrawal permissions. Store the credentials in server environment variables: `BYBIT_API_KEY`, `BYBIT_API_SECRET`.

## Get open Bybit futures positions {#list}

```sh
node bybit-positions-api.mts list
node bybit-positions-api.mts list --assets BTC,ETH --side long --json
```

The program calls `RestClientV5.getPositionInfo()` to read Bybit USDT and USDC linear futures. The program reads every page of results. To use other settlement currencies, set `BYBIT_SETTLE_COINS` to a comma-separated list, for example `USDT,USDC`.

| Field | Meaning |
| --- | --- |
| `symbol`, `side` | Market symbol and long or short direction |
| `size`, `sizeUnit` | In the underlying asset; `sizeUnit` identifies the unit |
| `baseSize` | Position size in the underlying asset, or `null` if unavailable |
| `entryPrice`, `markPrice` | Entry price and the current price used to value the position |
| `liquidationPrice`, `liquidationDistancePct` | Liquidation price and the percentage distance to it |
| `notionalUsd` | Absolute position value in USD |
| `unrealisedPnl`, `pnlCurrency` | Unrealised profit or loss and its currency |

## Calculate Bybit exposure and find positions near liquidation {#exposure}

```sh
node bybit-positions-api.mts list --near-liquidation 10
```

The summary totals long and short dollar exposure for each asset. Net exposure is long value minus short value. The program treats supported dollar stablecoins as one US dollar for this calculation. Unrealised PnL is grouped by currency.

`--near-liquidation 10` shows positions within 10 percent of liquidation, including those that have passed the liquidation price. Positions for which Bybit does not report a liquidation price are excluded from this filtered view.

## Export and compare Bybit positions {#export}

```sh
node bybit-positions-api.mts list --out exports/bybit-before.json
node bybit-positions-api.mts compare --against exports/bybit-before.json --out exports/bybit-after.json
node bybit-positions-api.mts list --out exports/bybit-positions.csv
node bybit-positions-api.mts list --input exports/bybit-before.json --side short --json
```

`compare` reports positions that were opened, closed, increased or decreased. A change from long to short appears as one closed position and one new position. Save unfiltered snapshots for comparisons. If a request fails, that exchange is excluded from the comparison, so missing data is not reported as closed positions. Saved files are readable only by their owner, and `--out` replaces an existing file with the same name. Reading a saved snapshot with `--input` requires no API key.

## Monitor Bybit position changes {#watch}

```sh
node bybit-positions-api.mts watch --interval 30 --count 5 --json
```

`watch --json` prints one JSON object per poll. The minimum interval is 10 seconds. Omit `--count` to continue until you press Ctrl+C.

## Run a local Bybit positions dashboard {#dashboard}

```sh
node bybit-positions-api.mts serve --port 3000
curl http://127.0.0.1:3000/positions.json
curl -o bybit-positions.csv http://127.0.0.1:3000/positions.csv
```

Open `http://127.0.0.1:3000` to view exposure by asset and individual positions. The server listens only on localhost, caches live results for 30 seconds and cannot place orders.

## Bybit Positions API questions {#faq}

### How do I get my open Bybit positions?

Use `RestClientV5.getPositionInfo()`. The complete program returns open positions, sorted by position value, and hides positions with a size of zero.

### Does the Bybit positions API need an API key?

Yes. Create a read-only Bybit API key with a strict IP whitelist and the minimum permissions needed to read futures positions. Do not enable trading or withdrawals.

### How do I check the Bybit liquidation price of a position?

The liquidationPrice field contains the liquidation price reported by Bybit, and liquidationDistancePct shows how far the current market price is from it. Both can be null when the exchange does not report a price.

### Can this program close Bybit positions?

No. It only reads positions, saves snapshots and displays a local dashboard.

## Bybit Positions API program {#complete-program}

<<< @/../examples/bybit-positions-api.ts

## Related guides {#related}

- [Bybit Account Balance API](/guides/bybit-account-balance-api)
- [Bybit Futures API](/guides/bybit-futures-api)
- [Bybit Funding Rate API](/guides/bybit-funding-rate-api)
- [Bybit authentication](/guides/authentication)
- [Compare crypto positions across 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-positions-api.html)
- [Siebly crypto exchange SDKs](https://siebly.io/)

## Bybit Trade History API guide {#bybit-trade-history-api}

To download and export your Bybit account fills, see the [Bybit Trade History API guide](/guides/bybit-trade-history-api).
