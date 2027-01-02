---
title: "Crypto Depth Chart API in TypeScript for 10 Exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Build crypto market depth charts and order book liquidity heatmaps in TypeScript from Hyperliquid, Binance and eight other exchanges. Export SVG, HTML, CSV and JSON."
faq:
  - q: "What is a crypto depth chart?"
    a: "A crypto depth chart plots the cumulative quantity of buy orders below the midpoint and sell orders above it. A steep rise means a large quantity is available over a narrow price range."
  - q: "How do I get a Binance depth chart in TypeScript?"
    a: "Run the depth chart program with --exchanges binance. It calls MainClient.getOrderBook() from the binance SDK and writes a standalone SVG chart without needing an API key."
  - q: "Why does a depth chart stop before the edge of the graph?"
    a: "Each exchange returns a limited number of order book levels. The program stops drawing that side at the last returned level and marks the missing coverage below the chart."
  - q: "Can I compare depth charts quoted in USD and USDT?"
    a: "Yes. The comparison chart uses percentage distance from each exchange's midpoint and cumulative base asset quantities. The program does not convert between USD, USDC and USDT."
---

# Crypto Depth Chart API in TypeScript for 10 Exchanges {#crypto-depth-chart-api}

A crypto depth chart shows how much of an asset is available to buy or sell near the current price. This Node.js program downloads public order books with the [Siebly SDKs](https://siebly.io/) and draws cumulative depth charts, comparison charts and liquidity heatmaps. It generates SVG directly, with no charting library or API key.

## Install and draw a crypto depth chart {#install}

Use Node.js 22.18 or newer, or Node.js 24 or newer.

```sh
mkdir crypto-depth-chart
cd crypto-depth-chart
npm init -y
npm pkg set type=module
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `crypto-depth-chart-api.mts` and run:

```sh
node crypto-depth-chart-api.mts show --asset BTC --out btc-depth.svg
node crypto-depth-chart-api.mts show --asset ETH --exchanges hyperliquid,binance,kraken --range 0.05 --out eth-depth.html
```

The first command reads all 10 exchanges and prints a summary table. The second reads only Hyperliquid, Binance and Kraken. If an exchange request fails, the program draws the remaining charts, prints the error and exits with status 1. Existing output files are never overwritten.

| Exchange | SDK request | BTC market by default |
| --- | --- | --- |
| Hyperliquid | `RestClient.getOrderBook()` | BTC perpetual, USDC margin |
| Binance | `MainClient.getOrderBook()` | BTCUSDT Spot |
| Bybit | `RestClientV5.getOrderbook()` | BTCUSDT Spot |
| OKX | `RestClient.getOrderBook()` | BTC-USDT Spot |
| Bitget | `RestClientV2.getSpotOrderBookDepth()` | BTCUSDT Spot |
| KuCoin | `SpotClient.getOrderBookLevel100()` | BTC-USDT Spot |
| Gate.io | `RestClient.getOrderBook()` | BTC_USDT Spot |
| Coinbase | `CBAdvancedTradeClient.getPublicProductBook()` | BTC-USD Spot |
| Kraken | `SpotClient.getOrderBook()` | XBTUSD Spot |
| HTX | `SpotClient.getMarketDepth()` | btcusdt Spot |

## Calculate cumulative market depth {#cumulative-depth}

The midpoint is halfway between the best bid and the best ask. Starting at the best price on each side, the program adds the size of every level within the selected distance from the midpoint. `--range 0.1`, the default, selects prices from 0.1% below to 0.1% above the midpoint. Values must be greater than 0 and no more than 50.

```sh
node crypto-depth-chart-api.mts show --asset BTC --exchanges binance --range 0.01 --unit quote --out binance-depth.svg
node crypto-depth-chart-api.mts show --asset SOL --exchanges coinbase,kraken --out sol-depth.csv
```

By default, each individual chart plots cumulative base asset, such as BTC. `--unit quote` multiplies each level's price by its size and plots the cumulative value in that market's quote currency. The comparison chart at the top always uses base asset quantities. Its horizontal axis is the percentage distance from each midpoint, so USD, USDC and USDT markets can share one graph.

The summary table also includes the spread and the order book imbalance, calculated as `(bidSize - askSize) / (bidSize + askSize)`.

## Read partial and complete depth charts {#read-chart}

In each individual chart, green bids are on the left and red asks are on the right. A large vertical step marks a price level with a large resting quantity. The comparison chart uses one colour per exchange, with solid lines for bids and dashed lines for asks.

The program requests 100 levels per side from most exchanges. Hyperliquid returns up to 20 levels per side, and this program requests 30 from HTX. On Binance BTCUSDT, even 100 levels can cover less than 0.1% of the price. When the returned data ends before the selected boundary, the line stops at the last level and the chart says which side is incomplete. `bidsCoverRange` and `asksCoverRange` record the same information in JSON. Use a smaller `--range`, or compare only exchanges whose returned levels cover the whole range.

The exchanges are queried in parallel, and each chart stores the time its response arrived. They are separate snapshots rather than a single synchronised view of the market.

## Record order books and draw a liquidity heatmap {#liquidity-heatmap}

```sh
node crypto-depth-chart-api.mts record --asset BTC --samples 12 --interval 5 --out recordings/btc.jsonl --heatmap recordings/btc-heatmap.svg
```

This saves 12 snapshots as JSON Lines, waiting five seconds after each download before starting the next. Press Ctrl+C to stop early and keep the snapshots already saved.

The heatmap divides the price range into 40 bands and sums the base asset quantity in each band. Every row is one snapshot, with the oldest at the top. Each cell shows the quantity resting within that band. A grey row means that exchange failed for that snapshot. Heatmaps and the live server retain the latest 60 snapshots.

Replay a recording without making exchange requests:

```sh
node crypto-depth-chart-api.mts replay --input recordings/btc.jsonl --out recordings/btc.html
node crypto-depth-chart-api.mts replay --input recordings/btc.jsonl --out recordings/btc-latest.json
```

The replay HTML contains the latest depth chart and the heatmap. CSV and JSON exports from a replay contain only the latest snapshot.

## Serve live crypto depth charts {#serve}

```sh
node crypto-depth-chart-api.mts serve --asset BTC --exchanges hyperliquid,binance,bybit,okx --port 3000
```

Open `http://127.0.0.1:3000` in a browser. The server downloads new snapshots after each interval and the page refreshes automatically. Other programs can read the same data:

```sh
curl http://127.0.0.1:3000/depth
curl -o depth.csv http://127.0.0.1:3000/depth.csv
curl -o depth.svg http://127.0.0.1:3000/depth.svg
curl -o heatmap.svg http://127.0.0.1:3000/heatmap.svg
```

The server listens on `127.0.0.1` and serves cached snapshots, so browser requests do not trigger additional exchange requests.

## Use the depth chart functions in your application {#import}

```typescript
import {
  fetchDepth,
  renderDepthChart,
} from './crypto-depth-chart-api.mts';

const snapshot = await fetchDepth({
  asset: 'BTC',
  exchanges: ['hyperliquid', 'binance'],
  range: 0.1,
});
const svg = renderDepthChart(snapshot, 'base');
console.log(svg.length, snapshot.failures);
```

To estimate the price of filling a particular quantity, use the [crypto order book API](/guides/crypto-order-book-api). Account connections and orders are covered in the [Hyperliquid API guide](/guides/hyperliquid-api-nodejs), the [Hyperliquid JavaScript SDK guide](/guides/hyperliquid-javascript-sdk), the [Binance API guide](https://docs.siebly.com/binance/guides/binance-api-nodejs.html) and the [crypto exchange API guide](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html). See also [Siebly.com](https://siebly.com/) for an overview of the SDKs.

## Frequently asked questions {#faq}

### What is a crypto depth chart?

A crypto depth chart plots the cumulative quantity of buy orders below the midpoint and sell orders above it. A steep rise means a large quantity is available over a narrow price range.

### How do I get a Binance depth chart in TypeScript?

Run the depth chart program with --exchanges binance. It calls MainClient.getOrderBook() from the binance SDK and writes a standalone SVG chart without needing an API key.

### Why does a depth chart stop before the edge of the graph?

Each exchange returns a limited number of order book levels. The program stops drawing that side at the last returned level and marks the missing coverage below the chart.

### Can I compare depth charts quoted in USD and USDT?

Yes. The comparison chart uses percentage distance from each exchange's midpoint and cumulative base asset quantities. The program does not convert between USD, USDC and USDT.

## Complete crypto depth chart program {#complete-program}

::: details Show crypto-depth-chart-api.mts

<<< @/../examples/crypto-depth-chart-api.ts

:::
