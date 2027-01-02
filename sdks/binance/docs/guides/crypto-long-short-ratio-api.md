---
title: "Crypto long/short ratio API in TypeScript: Binance, Bybit and OKX"
titleTemplate: ":title | Siebly Docs"
description: "Get current and historical crypto long/short ratios, top trader data and taker buy and sell volume from Binance, Bybit and OKX in TypeScript with Siebly SDKs."
---

# Crypto long/short ratio API in TypeScript {#crypto-long-short-ratio-api}

Read current and historical long/short ratios from Binance, Bybit and OKX in one normalised format. This guide uses the [Siebly](https://siebly.io/) SDKs [binance](https://www.npmjs.com/package/binance), [bybit-api](https://www.npmjs.com/package/bybit-api) and [okx-api](https://www.npmjs.com/package/okx-api). All requests are public and need no API key.

## Install and get the latest long/short ratios {#install}

Use Node.js 24 or later.

```sh
npm install binance bybit-api okx-api
```

Save the [complete program](#complete-program) as `crypto-long-short-ratio-api.mts` and run:

```sh
node crypto-long-short-ratio-api.mts latest --coin BTC,ETH
node crypto-long-short-ratio-api.mts latest --exchange binance,okx --coin SOL --period 1d
```

| Exchange | Data | SDK method |
| --- | --- | --- |
| Binance | Long and short shares of accounts holding USD-M futures | `getGlobalLongShortAccountRatio()` |
| Binance, with `--detailed` | Top trader accounts, top trader positions and taker volume | `getTopTradersLongShortAccountRatio()`, `getTopTradersLongShortPositionRatio()`, `getTakerBuySellVolume()` |
| Bybit | Long and short shares of linear contract accounts | `getLongShortRatio()` |
| OKX | Long/short account ratio for a currency | `getLongShortRatio()` |
| OKX, with `--detailed` | Contract taker buy and sell volume | `getTakerVolume()` |

Binance and Bybit requests use the coin paired with USDT. A ratio above 1 means the long or buying side is larger. The `buyPercent` and `sellPercent` columns contain long and short percentages for account and position metrics, and buying and selling percentages for taker volume. Exchanges calculate these statistics differently, so compare changes within each series as well as values between exchanges.

If one exchange fails, the program reports the error on standard error and returns the remaining data.

## Download historical long/short ratios {#history}

```sh
node crypto-long-short-ratio-api.mts history --coin BTC --period 1h --limit 168 --out exports/btc-ratios.csv
node crypto-long-short-ratio-api.mts summary --coin BTC,ETH --detailed --out exports/summary.json
```

The program fetches 24 points per series by default and paginates to retrieve up to 2,000. Available history depends on the exchange. Choose `5m`, `15m`, `30m`, `1h`, `4h` or `1d` for Binance and Bybit. OKX supports `5m`, `1h` and `1d`. The `summary` command adds the average, minimum and maximum percentages and the change over the returned period.

## Check thresholds and record changes {#watch}

```sh
node crypto-long-short-ratio-api.mts alerts --coin BTC,ETH --above 70 --below 30 --format json
node crypto-long-short-ratio-api.mts watch --coin BTC --period 5m --samples 100 --every 60 --out exports/ratios.jsonl
```

`alerts` returns the latest values whose long or buying percentage is at or above 70, or at or below 30, by default. `watch` records initial values and subsequent changes.

## Run a local long/short ratio dashboard {#dashboard}

```sh
node crypto-long-short-ratio-api.mts serve --coin BTC,ETH --detailed --port 3000
```

Open `http://127.0.0.1:3000`. The `/api/ratios` endpoint accepts `coin`, `exchange`, `history=true` and `format=csv`.

## Complete long/short ratio API program {#complete-program}

<<< @/../examples/crypto-long-short-ratio-api.ts

## Where to go next {#next-steps}

- [Read Binance open interest](/guides/binance-open-interest-api)
- [Compare crypto funding rates across exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-funding-rate-api.html)
- [Download crypto OHLCV data](https://docs.siebly.com/hyperliquid/guides/crypto-ohlcv-api.html)
- [Explore Siebly SDKs for other exchanges](https://siebly.com/)
