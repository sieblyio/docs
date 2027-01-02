---
title: "Crypto Liquidation Heatmap API in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Build a crypto liquidation heatmap in TypeScript with the Siebly SDKs. Plot recorded long and short liquidations by time and price from Hyperliquid, Binance, Bybit, OKX, Bitget, Gate.io and HTX."
---

# Crypto Liquidation Heatmap API in TypeScript {#crypto-liquidation-heatmap-api}

A crypto liquidation heatmap groups forced position closures by time and price. Each cell shows the value of the long and short positions liquidated within one time interval and one price range. The program below collects these records through the [Siebly SDKs](https://siebly.io/) and saves an SVG chart, an HTML page, CSV or JSON.

The chart uses liquidations that have already occurred. It does not calculate estimated liquidation prices for open positions.

| Exchange | SDK request | Data |
| --- | --- | --- |
| Hyperliquid | `RestClient.getUserFillsByTime()` | Liquidation fills for public wallets, in USDC |
| Binance | `WebsocketClient.subscribeSymbolLiquidationOrders()` | Live Binance USD-M futures liquidations |
| Bybit | `WebsocketClient.subscribeV5()` with `allLiquidation` | Live Bybit linear contract liquidations |
| OKX | `WebsocketClient.subscribe()` with `liquidation-orders` | Live OKX swap liquidations |
| Bitget | `RestClientV3.getLiquidations()` | Recent public history |
| Gate.io | `RestClient.getLiquidationHistory()` | Recent public history, converted with the contract multiplier |
| HTX | `FuturesClient.getLinearSwapLiquidationOrders()` | Recent public history |

## Install and draw a crypto liquidation heatmap {#install}

Use Node.js 22.18 or newer, or Node.js 24 or newer.

```sh
mkdir liquidation-heatmap
cd liquidation-heatmap
npm init -y
npm pkg set type=module
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api gateio-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `crypto-liquidation-heatmap-api.mts` and run:

```sh
node crypto-liquidation-heatmap-api.mts history --asset BTC --archive data/btc.jsonl --out btc-liquidations.html
node crypto-liquidation-heatmap-api.mts history --asset ETH --exchanges bitget,gateio,htx --pages 3 --out eth-liquidations.svg
```

By default, `history` reads Bitget, Gate.io and HTX. No API key is required. The history requests run in parallel, with a 30 second deadline for each exchange. If one exchange fails, the program saves the remaining data and exits with status 1. Chart files are never overwritten.

`--pages` controls how many pages are read from Bitget, HTX and Hyperliquid, from 1 (the default) to 20. Gate.io always returns up to its latest 100 records.

## Include Hyperliquid liquidation fills {#hyperliquid}

```sh
node crypto-liquidation-heatmap-api.mts history --asset BTC --exchanges hyperliquid --wallets 0xYOUR_PUBLIC_WALLET_ADDRESS --currency USDC --archive data/hyperliquid-btc.jsonl --out hyperliquid-btc.html
```

Replace the example with a public wallet address. You can pass up to 10 comma-separated addresses with `--wallets`. The [Hyperliquid API SDK](https://docs.siebly.com/hyperliquid/) returns the wallet's fills from the previous 30 days, limited to the fills Hyperliquid retains for that account.

A fill caused by a liquidation contains a `liquidation` object with the address of the liquidated account. The program keeps these fills and uses their execution prices. Both the liquidated account and the account on the other side of the trade receive such a fill. For a counterparty's fill, the program reverses the side to identify the liquidated position. If you read both accounts' fills, the trade identifiers allow the program to count that liquidation once.

Hyperliquid values are in USDC. The other six exchanges in this program use USDT contracts. Each chart contains one currency, USDT by default. Add `--currency USDC` to draw the Hyperliquid records.

## Record live Binance, Bybit and OKX liquidations {#stream}

```sh
node crypto-liquidation-heatmap-api.mts stream --asset BTC --seconds 300 --archive data/btc.jsonl --merge --out btc-with-live.html
```

Use `--seconds` to set a recording duration from 1 to 3,600 seconds; the default is 60. Press Ctrl+C to stop early and save what was collected. `--merge` combines the new records with an existing archive. Without `--merge`, an existing archive is left unchanged and the command stops before collecting data.

If no liquidation occurs during the recording, the chart says that no records match. Binance publishes at most one liquidation order per symbol in each 1,000 millisecond window, and disconnected streams can miss events.

## Choose time and price intervals {#intervals}

```sh
node crypto-liquidation-heatmap-api.mts render --input data/btc.jsonl --asset BTC --minutes 15 --price-step 100 --out btc-15m.html
node crypto-liquidation-heatmap-api.mts render --input data/btc.jsonl --side long --min-value 10000 --out btc-long.csv
node crypto-liquidation-heatmap-api.mts render --input data/btc.jsonl --exchanges bitget,htx --out bitget-htx.json
```

`render` works offline. Repeat `--input` to combine several archives. The output extension selects the format: `.svg`, `.html`, `.csv` or `.json`. Time intervals start at boundaries aligned to the Unix epoch and are labelled in UTC. Without `--minutes`, the program chooses an interval that gives at most 36 columns. Without `--price-step`, it rounds the observed price range divided by 16 to a convenient step.

A chart can contain up to 200 time intervals and 100 price intervals. If you choose smaller intervals that exceed either limit, the program stops and asks you to increase `--minutes` or `--price-step`. In the HTML page, hover over a cell to see its price range, number of liquidations and long and short values. CSV contains one row per non-empty cell. JSON also includes totals for each exchange and the ten largest liquidations.

## Convert contracts and liquidation sides {#values}

OKX and Gate.io report quantities in contracts. The program reads the OKX contract value and multiplier, or the Gate.io `quanto_multiplier`, to convert them into the base asset. For Gate.io, it subtracts the remaining contracts from the liquidation order size. HTX reports the traded value directly.

The `side` field describes the position that was liquidated. Binance, HTX and OKX net-mode records describe the forced order, so a sell closes a long position and a buy closes a short position. Bybit and Bitget report the position side. On Gate.io, a positive position size is a long position and a negative size is a short position.

## Serve the heatmap locally {#serve}

```sh
node crypto-liquidation-heatmap-api.mts serve --input data/btc.jsonl --asset BTC --port 8080
```

Open `http://127.0.0.1:8080`. The page reloads every ten seconds and rereads the archive. It links to `/heatmap.csv` and `/heatmap.json`; `/heatmap.svg` returns the chart on its own. The server listens only on `127.0.0.1`.

## Import the liquidation heatmap functions {#import}

```ts
import { writeFile } from "node:fs/promises";
import {
  buildHeatmap,
  collectHistory,
  renderSvg,
} from "./crypto-liquidation-heatmap-api.mts";

const { liquidations, sources } = await collectHistory({
  asset: "BTC",
  exchanges: ["bitget", "gateio", "htx"],
});
const heatmap = buildHeatmap(liquidations, {
  asset: "BTC",
  currency: "USDT",
  minutes: 30,
  priceStep: 100,
});
await writeFile("btc.svg", renderSvg(heatmap), { flag: "wx" });
console.log(heatmap.byExchange, sources);
```

## Crypto liquidation heatmap questions {#faq}

### Is there a free crypto liquidation heatmap API?

The exchanges used by this program provide the liquidation data listed here through public endpoints, without an API key. Each exchange applies its own rate limits.

### How do I make a Binance liquidation heatmap?

Run `stream --asset BTC --exchanges binance --seconds 300 --archive data/binance.jsonl --out binance.html`. The `binance` SDK subscribes to `BTCUSDT` USD-M futures liquidations, and the program groups the received orders by time and price.

### Why are some liquidation heatmap cells empty?

Dark cells mean that the collected data contains no liquidation for that time and price range. A stream records only while the program is running.

### Does the heatmap show future liquidation levels?

No. It plots recorded liquidations. To group the liquidation prices of current Hyperliquid positions, see the [Hyperliquid liquidations API guide](/guides/hyperliquid-liquidations-api).

## Complete crypto liquidation heatmap program {#complete-program}

::: details Show crypto-liquidation-heatmap-api.mts

<<< @/../examples/crypto-liquidation-heatmap-api.ts

:::

## Related liquidation and market data guides {#next-steps}

- [Export and summarise crypto liquidations](/guides/crypto-liquidations-api)
- [Map Hyperliquid positions close to liquidation](/guides/hyperliquid-liquidations-api)
- [Draw crypto depth charts and order book liquidity heatmaps](/guides/crypto-depth-chart-api)
- [Binance futures API](https://docs.siebly.com/binance/guides/futures-api.html)
- [Crypto exchange API for 10 exchanges](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html)
- [Siebly exchange SDKs](https://siebly.com/): Hyperliquid (`@siebly/hyperliquid-api`), Binance (`binance`), Bybit (`bybit-api`), OKX (`okx-api`), Bitget (`bitget-api`), KuCoin (`kucoin-api`), Gate.io (`gateio-api`), Coinbase (`coinbase-api`), Kraken (`@siebly/kraken-api`) and HTX (`@siebly/htx-api`)
