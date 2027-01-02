---
title: "Hyperliquid API Order Flow: Cumulative Volume Delta and Footprint Charts"
titleTemplate: ":title | Siebly Docs"
description: "Calculate Hyperliquid order flow in TypeScript and JavaScript. Build cumulative volume delta, footprint charts and VWAP from public trades, stream live data and export CSV."
faq:
  - q: "What is cumulative volume delta on Hyperliquid?"
    a: "Delta is buyer-initiated volume minus seller-initiated volume. Cumulative volume delta adds the delta of each trade, starting at zero for the collected dataset."
  - q: "Does the Hyperliquid order flow API require a wallet?"
    a: "No. Recent trades and the public trades WebSocket channel are available without a wallet or API key."
  - q: "Can I build a Hyperliquid footprint chart in TypeScript?"
    a: "Yes. The program in this guide groups trades into UTC time intervals and price buckets, with buy volume, sell volume and delta for each bucket."
  - q: "Can I calculate daily Hyperliquid cumulative volume delta from recent trades?"
    a: "Recent trades are only a short sample. Start a continuous recording before the period you want to analyse and collect trades throughout that period."
---

# Hyperliquid API Order Flow: Cumulative Volume Delta and Footprint Charts

Use the **Hyperliquid API** to calculate order flow from executed trades with the Hyperliquid TypeScript SDK, [@siebly/hyperliquid-api](https://www.npmjs.com/package/@siebly/hyperliquid-api), from [Siebly](https://siebly.io/). This guide builds cumulative volume delta (CVD), footprint charts and volume-weighted average prices for perpetual, Spot and HIP-3 markets. You can collect a snapshot, continue collecting over WebSocket, analyse saved data offline or open a live dashboard.

## Install the Hyperliquid TypeScript SDK {#install}

Use Node.js 22.18 or later, or Node.js 24 or later, to run the TypeScript program directly.

```sh
mkdir hyperliquid-order-flow
cd hyperliquid-order-flow
npm init -y
npm pkg set type=module
npm install @siebly/hyperliquid-api
```

Save the [complete program](#complete-program) as `hyperliquid-order-flow-api.ts`.

## Calculate Hyperliquid buy and sell delta {#delta}

`RestClient.getRecentTrades()` returns public trades. Each `Trade` has a price in `px`, a base-asset size in `sz` and an aggressor side. `B` means the buyer initiated the trade and `A` means the seller initiated it.

Create `delta.ts` for a single market:

```typescript
import { RestClient, type Trade } from '@siebly/hyperliquid-api';

const client = new RestClient();
const trades: Trade[] = await client.getRecentTrades({ coin: 'BTC' });
trades.sort((a, b) => a.time - b.time || a.tid - b.tid);

const seen = new Set<string>();
let cumulativeDelta = 0;
let cumulativeValueDelta = 0;

for (const trade of trades) {
  const key = JSON.stringify([trade.coin, trade.time, trade.tid]);
  if (seen.has(key)) continue;
  seen.add(key);
  const direction = trade.side === 'B' ? 1 : -1;
  const size = Number(trade.sz);
  cumulativeDelta += direction * size;
  cumulativeValueDelta += direction * size * Number(trade.px);
}

console.log({ cumulativeDelta, cumulativeValueDelta });
```

```sh
node delta.ts
```

For BTC, `cumulativeDelta` is measured in BTC. The value delta multiplies each trade's price by its size and is measured in the market's quote asset. Do not add base-asset deltas from different markets together.

## Save a Hyperliquid order flow snapshot {#snapshot}

```sh
node hyperliquid-order-flow-api.ts snapshot --markets BTC,ETH --interval 60 --out snapshot.json --format csv
node hyperliquid-order-flow-api.ts snapshot --markets 'HYPE/USDC' --out spot.json > spot-flow.json
node hyperliquid-order-flow-api.ts snapshot --markets xyz:TSLA --out hip3.json > hip3-flow.json
```

Specify up to ten markets. A readable Spot pair such as `HYPE/USDC` is resolved to its Hyperliquid market identifier. For HIP-3, include the DEX prefix. Use `--testnet` to read Hyperliquid Testnet.

Without `--out`, the program only prints its results. With `--out`, it saves the underlying trades and the network to a new JSON file. The program refuses to overwrite an existing file. `--format csv` prints one row per market and time interval; the default JSON output also contains footprints and large trades.

## Build a Hyperliquid footprint chart {#footprint}

```sh
node hyperliquid-order-flow-api.ts analyse --input snapshot.json --interval 10 --step 10 > footprint.json
```

Each bar groups trades into a UTC time interval. `--interval` accepts whole seconds from 1 to 86400 and defaults to 60. Intervals without trades are omitted. Within each bar, the footprint groups trades by price:

| Field | Meaning |
| --- | --- |
| `price` | Lower boundary of the price bucket |
| `buyVolume` | Buyer-initiated volume in the base asset |
| `sellVolume` | Seller-initiated volume in the base asset |
| `delta` | Buy volume minus sell volume |

If `--step 10` is used, a trade at 50127 belongs to the bucket starting at 50120. Without `--step`, the program chooses a step separately for each market from its collected prices. Use a fixed `--step` when comparing successive analyses, and choose separate runs for markets with very different prices because one manual step applies to every market in the run.

Cumulative delta starts at zero with the earliest collected trade. The first and last intervals may be incomplete.

## Compare Hyperliquid price changes with volume delta {#divergence}

Each bar also contains `vwap`, `priceChange` and `divergence`. Price change is measured in basis points from the previous bar's closing price, or from the opening price for the first bar.

- `price up, selling delta`: the closing price rose while seller-initiated volume exceeded buyer-initiated volume.
- `price down, buying delta`: the closing price fell while buyer-initiated volume exceeded seller-initiated volume.
- `null`: neither condition occurred.

These values describe the collected trades. They do not predict the next price or place orders.

The report's `largeTrades` lists the 20 largest trades whose price multiplied by size is at least the value set with `--large`, which defaults to 10000 quote-asset units. `largeTradeCount` counts all trades meeting that threshold. Set `--large 0` to consider every trade.

## Stream and save live Hyperliquid order flow {#stream}

```sh
node hyperliquid-order-flow-api.ts stream --markets BTC,ETH --seconds 120 --out live-flow.json > live-report.json
```

`stream` first downloads recent trades over REST, then subscribes to the public `trades` WebSocket channel. It prints a progress line to standard error every five seconds. Press Ctrl+C to stop early. The program closes the WebSocket and saves the collected trades.

The program removes duplicates using the market, timestamp and trade ID, including duplicates between the initial REST data and the WebSocket. Trades are sorted by time before calculating cumulative values, so a trade that arrives late is placed in the correct interval.

The SDK reconnects and restores subscriptions automatically. A reconnection can still leave a gap, so the program prints a warning. Each run stores at most 50000 trades and stops collecting when it reaches that limit. Save longer monitoring sessions as separate files.

## Analyse saved Hyperliquid order flow offline {#offline}

```sh
node hyperliquid-order-flow-api.ts analyse --input live-flow.json --interval 60 --format csv > live-flow.csv
node hyperliquid-order-flow-api.ts serve --input live-flow.json --offline --port 8798
```

`analyse` makes no network requests. To extend a saved dataset with new live trades, use `serve` without `--offline`:

```sh
node hyperliquid-order-flow-api.ts serve --input live-flow.json --out extended-flow.json --seconds 120
```

The selected network must match the saved dataset. Trades that occurred between the end of the previous recording and the new connection may be missing, because this command continues from the saved trades without downloading another REST snapshot.

## Open the Hyperliquid order flow dashboard {#dashboard}

```sh
node hyperliquid-order-flow-api.ts serve --markets BTC,ETH --interval 60 --port 8798
```

Open `http://127.0.0.1:8798`. The dashboard refreshes every five seconds and shows the latest 30 intervals and the latest footprint for each market. The server listens only on localhost. It runs until you press Ctrl+C unless you pass `--seconds`.

| Endpoint | Response |
| --- | --- |
| `/` | HTML dashboard |
| `/api/order-flow` | JSON reports, connection status and duplicate counts |
| `/api/order-flow.csv` | CSV of all time intervals |

Add `?market=BTC` to any endpoint to select one market. Encode characters such as `/` and `:` in query strings with `encodeURIComponent()`.

## Use Hyperliquid order flow in your own application {#library}

Import `analyseOrderFlow()` from this program to calculate the same report without running the command line:

```sh
node --input-type=module -e "import { readFile } from 'node:fs/promises'; import { analyseOrderFlow, parseDataset } from './hyperliquid-order-flow-api.ts'; const data = parseDataset(await readFile('snapshot.json', 'utf8')); console.log(analyseOrderFlow(data.trades, data.markets[0], 60).bars);"
```

The function uses the exported `Trade` type from the Hyperliquid SDK. Read [Hyperliquid order book API](/guides/hyperliquid-order-book-api) for resting bids and asks, which are different from the executed trades used here.

If you extend the application to use API keys or sign transactions, apply strict IP whitelists wherever supported and use the minimum API key or API wallet permissions required. Keep signing keys on your server.

## Frequently asked questions {#faq}

### What is the difference between Hyperliquid volume and delta?

Volume adds both buying and selling activity. Delta subtracts seller-initiated volume from buyer-initiated volume, so an interval can have high volume and a delta close to zero.

### Why does my cumulative volume delta differ from another chart?

The starting time determines the cumulative value. This program starts with the first trade it collected. Another chart may reset at the start of each day or include a longer history.

### Does reading Hyperliquid order flow require an API wallet?

No. All commands read public market data or saved files and cannot place orders.

### Can I use this data with JavaScript?

Yes. Import the exported functions from a JavaScript module on a Node.js version that runs TypeScript directly, or compile the program to JavaScript first. See the [Hyperliquid JavaScript SDK](/guides/hyperliquid-javascript-sdk).

## Complete Hyperliquid order flow program {#complete-program}

<<< @/../examples/hyperliquid-order-flow-api.ts

## Related Hyperliquid API guides {#related}

- [Hyperliquid Trades API](/guides/hyperliquid-trades-api)
- [Hyperliquid Volume API](/guides/hyperliquid-volume-api)
- [Hyperliquid chart API](/guides/hyperliquid-chart-api)
- [Hyperliquid rate limits](/guides/rate-limits)
- [Coinbase Price API](https://docs.siebly.com/coinbase/guides/coinbase-price-api.html)
- [Hyperliquid SDK overview](https://siebly.com/sdk/hyperliquid/)
