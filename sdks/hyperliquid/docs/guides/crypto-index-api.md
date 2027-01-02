---
title: "Crypto Index API in TypeScript for 10 Exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Build a custom crypto index API in TypeScript and Node.js with data from Hyperliquid, Binance, Bybit, OKX and six other exchanges. Set asset weights, rebalance, compare exchanges and serve JSON."
---

# Crypto Index API in TypeScript {#crypto-index-api}

A crypto index tracks the combined price movement of several cryptocurrencies. The [complete program](#complete-program) builds a custom index from closed candles, starting at a value of 1,000. It calculates the index separately for each exchange and as a composite of all selected exchanges. No API key is required.

## Crypto index data sources {#exchanges}

| Exchange | SDK package | Markets |
| --- | --- | --- |
| Hyperliquid | `@siebly/hyperliquid-api` | Perpetuals, such as `BTC` |
| Binance | `binance` | Spot, `BTCUSDT` |
| Bybit | `bybit-api` | Spot, `BTCUSDT` |
| OKX | `okx-api` | Spot, `BTC-USDT` |
| Bitget | `bitget-api` | Spot, `BTCUSDT` |
| KuCoin | `kucoin-api` | Spot, `BTC-USDT` |
| Gate.io | `gateio-api` | Spot, `BTC_USDT` |
| Coinbase | `coinbase-api` | Spot, `BTC-USD` |
| Kraken | `@siebly/kraken-api` | Spot, `BTCUSD` |
| HTX | `@siebly/htx-api` | Linear perpetuals, such as `BTC-USDT` |

## Install and calculate a crypto index {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the complete program as `crypto-index-api.mts`.

```sh
node crypto-index-api.mts summary --assets BTC,ETH,SOL --save index-candles.json
node crypto-index-api.mts summary --exchanges hyperliquid,coinbase --assets BTC,ETH,SOL --weights BTC:50,ETH:30,SOL:20 --interval 1d --count 30
```

`summary` and `serve` read all 10 exchanges by default. `history` and `constituents` read Hyperliquid unless you pass `--exchanges`. Select between 2 and 8 assets. Without `--weights`, every asset starts with an equal weight. Custom weights are relative: `BTC:2,ETH:1` gives Bitcoin two thirds of the initial index.

The default range is 168 hourly intervals, giving 169 closing prices. Choose an interval of `1m`, `5m`, `15m`, `1h`, `4h` or `1d`, and between 2 and 168 intervals. The candle still open at the time of download is excluded.

## Calculate a crypto index with fixed or rebalanced weights {#history}

```sh
node crypto-index-api.mts history --input index-candles.json --format csv --out fixed-index.csv
node crypto-index-api.mts history --input index-candles.json --rebalance 24 --format csv --out rebalanced-index.csv
```

By default, each asset's weight changes as its price changes, as it would for a fixed quantity of each asset. `--rebalance 24` restores the target weights after every 24 intervals. With hourly candles, that is once a day.

For each interval, the program multiplies each asset's current weight by its new closing price divided by its previous closing price. The sum of these values is the change factor for the index. A rebalance then resets the weights without changing the index value. The calculation is a price index and excludes trading costs and perpetual funding payments.

The output timestamps are candle closing times in UTC. `drawdownPercent` measures the change from the highest index value so far.

## See how each cryptocurrency contributes to the index {#constituents}

```sh
node crypto-index-api.mts constituents --input index-candles.json --weights BTC:50,ETH:30,SOL:20
```

`targetWeightPercent` is the weight you specified. `finalWeightPercent` is the weight at the last candle. `contributionPoints` is the asset's contribution to the difference between the first and last index values. For an index that moves from 1,000 to 1,020, the contributions add up to 20, apart from rounding.

## How the composite crypto index combines exchanges {#composite}

```sh
node crypto-index-api.mts summary --input index-candles.json --min-exchanges 3 --format json --out index-summary.json
```

The composite is calculated when you select more than one exchange. For each asset and exchange, the program divides the closing price by that exchange's closing price at the first candle. It takes the median of these relative prices across exchanges and builds the index from the medians. Converting prices to relative changes avoids combining absolute USD, USDC and USDT prices directly.

Use `--min-exchanges` to require a minimum number of exchanges for every asset at every candle. An exchange without the first candle for an asset is not used for that asset's composite series.

## Missing candles and request failures {#missing}

The program does not fill missing candles. If an exchange is missing any candle for a selected asset, that exchange's index is left empty and its `status` explains the problem. The other exchanges are still calculated, and the command exits with status 1. Choose assets listed on every selected exchange, or narrow the list with `--exchanges`.

Gaps can occur when an asset was listed after the start of the selected range or when an exchange returned no candle for an interval.

## Serve a custom crypto index dashboard and JSON API {#dashboard}

```sh
node crypto-index-api.mts serve --exchanges all --assets BTC,ETH,SOL --rebalance 24 --port 8800 --seconds 600
```

Open `http://127.0.0.1:8800` to see a chart, the exchange summary and each asset's contribution. `/api/index` returns the summary, history and contributions as JSON, and `/api/history.csv` downloads the history. The dashboard serves the data downloaded when it started. Restart it to load newer candles. It listens only on localhost.

Files written with `--save` can be reused with `--input`, which makes no network requests. A saved file defines its own exchanges and assets, but you can recalculate it with different weights or a different rebalancing period. `--save` and `--out` never overwrite existing files.

## Crypto index API questions {#faq}

### Is this an official crypto market index?

No. It is a custom index calculated from the assets and weights you choose. The mark, index and oracle prices published by an exchange for an individual contract are separate values.

### Why do indexes differ between exchanges?

Each exchange has its own trades and closing prices. The program also reads Spot markets on most exchanges and perpetual markets on Hyperliquid and HTX. Compare the individual exchange rows to see where a difference comes from.

## Complete crypto index API program {#complete-program}

<<< @/../examples/crypto-index-api.ts

## Related crypto index guides {#next-steps}

- [Get crypto prices from 10 exchanges](/guides/crypto-price-api)
- [Download historical crypto data](/guides/historical-crypto-data-api)
- [Calculate crypto correlations](/guides/crypto-correlation-api)
- [Calculate crypto market cap and Bitcoin dominance](/guides/crypto-market-cap-api)
- [Hyperliquid SDK overview](https://siebly.com/sdk/hyperliquid/)
- [Hyperliquid documentation home](https://docs.siebly.com/hyperliquid/)
- [Siebly SDKs](https://siebly.io/)
