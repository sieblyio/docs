---
title: "Gate.io Positions API: Get Open Futures Positions in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Get open Gate.io futures positions in TypeScript with gateio-api. Read long and short positions, liquidation prices and unrealised PnL, and monitor changes."
faq:
  - q: "How do I get my open Gate.io positions?"
    a: "Use `RestClient.getFuturesPositions()`. The complete program returns open positions, sorted by position value, and hides positions with a size of zero."
  - q: "Does the Gate.io positions API need an API key?"
    a: "Yes. Create a read-only Gate.io API key with a strict IP whitelist and the minimum permissions needed to read futures positions. Do not enable trading or withdrawals."
  - q: "How do I check the Gate.io liquidation price of a position?"
    a: "The liquidationPrice field contains the liquidation price reported by Gate.io, and liquidationDistancePct shows how far the current market price is from it. Both can be null when the exchange does not report a price."
  - q: "Can this program close Gate.io positions?"
    a: "No. It only reads positions, saves snapshots and displays a local dashboard."
---

# Gate.io Positions API: Get Open Futures Positions in TypeScript

Use the Gate.io positions API to read your open long and short futures positions, including entry prices, liquidation prices and unrealised profit or loss. This program uses [`gateio-api`](https://www.npmjs.com/package/gateio-api), the Gate.io TypeScript SDK from [Siebly](https://siebly.io/).

## Install and configure the Gate.io SDK {#install}

Use Node.js 24 or later.

```sh
npm install gateio-api
```

Save the [complete program](#complete-program) as `gateio-positions-api.mts`. Create a read-only API key with strict IP whitelisting and the minimum permissions required to read positions. Do not enable trading or withdrawal permissions. Store the credentials in server environment variables: `GATEIO_API_KEY`, `GATEIO_API_SECRET`.

## Get open Gate.io futures positions {#list}

```sh
node gateio-positions-api.mts list
node gateio-positions-api.mts list --assets BTC,ETH --side long --json
```

The program calls `RestClient.getFuturesPositions()` to read Gate.io USDT-settled futures. The program requests USDT-settled positions in pages of 100 until all open positions have been read.

| Field | Meaning |
| --- | --- |
| `symbol`, `side` | Market symbol and long or short direction |
| `size`, `sizeUnit` | In contracts; `sizeUnit` identifies the unit |
| `baseSize` | Position size in the underlying asset, or `null` if unavailable |
| `entryPrice`, `markPrice` | Entry price and the current price used to value the position |
| `liquidationPrice`, `liquidationDistancePct` | Liquidation price and the percentage distance to it |
| `notionalUsd` | Absolute position value in USD |
| `unrealisedPnl`, `pnlCurrency` | Unrealised profit or loss and its currency |

## Calculate Gate.io exposure and find positions near liquidation {#exposure}

```sh
node gateio-positions-api.mts list --near-liquidation 10
```

The summary totals long and short dollar exposure for each asset. Net exposure is long value minus short value. The program treats supported dollar stablecoins as one US dollar for this calculation. Unrealised PnL is grouped by currency.

`--near-liquidation 10` shows positions within 10 percent of liquidation, including those that have passed the liquidation price. Positions for which Gate.io does not report a liquidation price are excluded from this filtered view.

## Export and compare Gate.io positions {#export}

```sh
node gateio-positions-api.mts list --out exports/gateio-before.json
node gateio-positions-api.mts compare --against exports/gateio-before.json --out exports/gateio-after.json
node gateio-positions-api.mts list --out exports/gateio-positions.csv
node gateio-positions-api.mts list --input exports/gateio-before.json --side short --json
```

`compare` reports positions that were opened, closed, increased or decreased. A change from long to short appears as one closed position and one new position. Save unfiltered snapshots for comparisons. If a request fails, that exchange is excluded from the comparison, so missing data is not reported as closed positions. Saved files are readable only by their owner, and `--out` replaces an existing file with the same name. Reading a saved snapshot with `--input` requires no API key.

## Monitor Gate.io position changes {#watch}

```sh
node gateio-positions-api.mts watch --interval 30 --count 5 --json
```

`watch --json` prints one JSON object per poll. The minimum interval is 10 seconds. Omit `--count` to continue until you press Ctrl+C.

## Run a local Gate.io positions dashboard {#dashboard}

```sh
node gateio-positions-api.mts serve --port 3000
curl http://127.0.0.1:3000/positions.json
curl -o gateio-positions.csv http://127.0.0.1:3000/positions.csv
```

Open `http://127.0.0.1:3000` to view exposure by asset and individual positions. The server listens only on localhost, caches live results for 30 seconds and cannot place orders.

## Gate.io Positions API questions {#faq}

### How do I get my open Gate.io positions?

Use `RestClient.getFuturesPositions()`. The complete program returns open positions, sorted by position value, and hides positions with a size of zero.

### Does the Gate.io positions API need an API key?

Yes. Create a read-only Gate.io API key with a strict IP whitelist and the minimum permissions needed to read futures positions. Do not enable trading or withdrawals.

### How do I check the Gate.io liquidation price of a position?

The liquidationPrice field contains the liquidation price reported by Gate.io, and liquidationDistancePct shows how far the current market price is from it. Both can be null when the exchange does not report a price.

### Can this program close Gate.io positions?

No. It only reads positions, saves snapshots and displays a local dashboard.

## Gate.io Positions API program {#complete-program}

<<< @/../examples/gateio-positions-api.ts

## Related guides {#related}

- [Gate.io Account Balance API](/guides/gateio-account-balance-api)
- [Gate.io Futures API](/guides/gateio-futures-api)
- [Gate.io Funding Rate API](/guides/gateio-funding-rate-api)
- [Gate.io authentication](/guides/authentication)
- [Compare crypto positions across 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-positions-api.html)
- [Siebly crypto exchange SDKs](https://siebly.io/)

## Gate.io Trade History API guide {#gateio-trade-history-api}

To download and export your Gate.io account fills, see the [Gate.io Trade History API guide](/guides/gateio-trade-history-api).
