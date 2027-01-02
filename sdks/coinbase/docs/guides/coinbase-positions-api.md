---
title: "Coinbase Positions API: Get Open Futures Positions in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Get open Coinbase futures positions in TypeScript with coinbase-api. Read long and short positions, liquidation prices and unrealised PnL, and monitor changes."
faq:
  - q: "How do I get my open Coinbase positions?"
    a: "Use `CBAdvancedTradeClient.getFuturesPositions()` and `CBAdvancedTradeClient.getPerpetualsPositions()`. The complete program returns open positions, sorted by position value, and hides positions with a size of zero."
  - q: "Does the Coinbase positions API need an API key?"
    a: "Yes. Create a read-only Coinbase API key with a strict IP whitelist and the minimum permissions needed to read futures positions. Do not enable trading or withdrawals."
  - q: "How do I check the Coinbase liquidation price of a position?"
    a: "The liquidationPrice field contains the liquidation price reported by Coinbase, and liquidationDistancePct shows how far the current market price is from it. Both can be null when the exchange does not report a price."
  - q: "Can this program close Coinbase positions?"
    a: "No. It only reads positions, saves snapshots and displays a local dashboard."
---

# Coinbase Positions API: Get Open Futures Positions in TypeScript

Use the Coinbase positions API to read your open long and short futures positions, including entry prices, liquidation prices and unrealised profit or loss. This program uses [`coinbase-api`](https://www.npmjs.com/package/coinbase-api), the Coinbase TypeScript SDK from [Siebly](https://siebly.com/).

## Install and configure the Coinbase SDK {#install}

Use Node.js 24 or later.

```sh
npm install coinbase-api
```

Save the [complete program](#complete-program) as `coinbase-positions-api.mts`. Create a read-only API key with strict IP whitelisting and the minimum permissions required to read positions. Do not enable trading or withdrawal permissions. Store the credentials in server environment variables: `COINBASE_API_KEY`, `COINBASE_API_SECRET`.

## Get open Coinbase futures positions {#list}

```sh
node coinbase-positions-api.mts list
node coinbase-positions-api.mts list --assets BTC,ETH --side long --json
```

The program calls `CBAdvancedTradeClient.getFuturesPositions()` and `CBAdvancedTradeClient.getPerpetualsPositions()` to read Coinbase CFM futures and optional perpetuals portfolio. To include a Coinbase perpetuals portfolio, set `COINBASE_PERPETUALS_PORTFOLIO` to its UUID. Set `COINBASE_FUTURES_MODE=perpetuals` as well to read only that portfolio and skip CFM futures.

| Field | Meaning |
| --- | --- |
| `symbol`, `side` | Market symbol and long or short direction |
| `size`, `sizeUnit` | Depends on the futures or perpetuals market; `sizeUnit` identifies the unit |
| `baseSize` | Position size in the underlying asset, or `null` if unavailable |
| `entryPrice`, `markPrice` | Entry price and the current price used to value the position |
| `liquidationPrice`, `liquidationDistancePct` | Liquidation price and the percentage distance to it |
| `notionalUsd` | Absolute position value in USD |
| `unrealisedPnl`, `pnlCurrency` | Unrealised profit or loss and its currency |

## Calculate Coinbase exposure and find positions near liquidation {#exposure}

```sh
node coinbase-positions-api.mts list --near-liquidation 10
```

The summary totals long and short dollar exposure for each asset. Net exposure is long value minus short value. The program treats supported dollar stablecoins as one US dollar for this calculation. Unrealised PnL is grouped by currency.

`--near-liquidation 10` shows positions within 10 percent of liquidation, including those that have passed the liquidation price. Positions for which Coinbase does not report a liquidation price are excluded from this filtered view.

## Export and compare Coinbase positions {#export}

```sh
node coinbase-positions-api.mts list --out exports/coinbase-before.json
node coinbase-positions-api.mts compare --against exports/coinbase-before.json --out exports/coinbase-after.json
node coinbase-positions-api.mts list --out exports/coinbase-positions.csv
node coinbase-positions-api.mts list --input exports/coinbase-before.json --side short --json
```

`compare` reports positions that were opened, closed, increased or decreased. A change from long to short appears as one closed position and one new position. Save unfiltered snapshots for comparisons. If a request fails, that exchange is excluded from the comparison, so missing data is not reported as closed positions. Saved files are readable only by their owner, and `--out` replaces an existing file with the same name. Reading a saved snapshot with `--input` requires no API key.

## Monitor Coinbase position changes {#watch}

```sh
node coinbase-positions-api.mts watch --interval 30 --count 5 --json
```

`watch --json` prints one JSON object per poll. The minimum interval is 10 seconds. Omit `--count` to continue until you press Ctrl+C.

## Run a local Coinbase positions dashboard {#dashboard}

```sh
node coinbase-positions-api.mts serve --port 3000
curl http://127.0.0.1:3000/positions.json
curl -o coinbase-positions.csv http://127.0.0.1:3000/positions.csv
```

Open `http://127.0.0.1:3000` to view exposure by asset and individual positions. The server listens only on localhost, caches live results for 30 seconds and cannot place orders.

## Coinbase Positions API questions {#faq}

### How do I get my open Coinbase positions?

Use `CBAdvancedTradeClient.getFuturesPositions()` and `CBAdvancedTradeClient.getPerpetualsPositions()`. The complete program returns open positions, sorted by position value, and hides positions with a size of zero.

### Does the Coinbase positions API need an API key?

Yes. Create a read-only Coinbase API key with a strict IP whitelist and the minimum permissions needed to read futures positions. Do not enable trading or withdrawals.

### How do I check the Coinbase liquidation price of a position?

The liquidationPrice field contains the liquidation price reported by Coinbase, and liquidationDistancePct shows how far the current market price is from it. Both can be null when the exchange does not report a price.

### Can this program close Coinbase positions?

No. It only reads positions, saves snapshots and displays a local dashboard.

## Coinbase Positions API program {#complete-program}

<<< @/../examples/coinbase-positions-api.ts

## Related guides {#related}

- [Coinbase Account Balance API](/guides/coinbase-account-balance-api)
- [Coinbase Futures API](/guides/coinbase-futures-api)
- [Coinbase Funding Rate API](/guides/coinbase-funding-rate-api)
- [Coinbase authentication](/guides/authentication)
- [Compare crypto positions across 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-positions-api.html)
- [Siebly crypto exchange SDKs](https://siebly.io/)

## Coinbase Trade History API guide {#coinbase-trade-history-api}

To download and export your Coinbase account fills, see the [Coinbase Trade History API guide](/guides/coinbase-trade-history-api).
