---
title: "Crypto Correlation API in TypeScript for 10 Exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Calculate crypto correlation matrices, Bitcoin beta and rolling correlations in TypeScript using candle data from Hyperliquid, Binance, Bybit, OKX, Coinbase and five other exchanges."
---

# Crypto Correlation API in TypeScript {#crypto-correlation-api}

Calculate how closely the returns of two or more cryptocurrencies moved together. The [complete program](#complete-program) downloads closed candles from 10 exchanges and calculates Pearson correlations, beta and rolling correlations. All requests use public market data and need no API key.

## Install and calculate a crypto correlation matrix {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the complete program as `crypto-correlation-api.mts`.

```sh
node crypto-correlation-api.mts matrix --assets BTC,ETH,SOL,HYPE --interval 1h --count 168
node crypto-correlation-api.mts matrix --exchanges hyperliquid,coinbase --assets BTC,ETH,SOL --interval 1d --count 90
```

The matrix command reads Hyperliquid by default. Pass a comma-separated list to `--exchanges` to include other exchanges, and select between 2 and 8 assets with `--assets`. The default is 168 hourly returns, covering seven days.

The program converts consecutive closing prices into logarithmic returns, `log(close / previous close)`. It uses only closed candles and aligns returns by their UTC opening time. Returns that depend on a missing candle are excluded.

## Compare crypto correlation and Bitcoin beta across 10 exchanges {#exchanges}

```sh
node crypto-correlation-api.mts exchanges --base BTC --other ETH --interval 1h --count 48 --save btc-eth.json
```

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

`correlation` ranges from -1 to 1. A value near 1 means the two assets' returns tended to move in the same direction during the selected period; a value near -1 means they tended to move in opposite directions. `beta` is the covariance of the two return series divided by the variance of the base asset. With `--base BTC`, it describes how much the other asset's returns changed relative to Bitcoin's returns.

Each exchange is calculated separately. `observations` is the number of returns available from both assets on that exchange. Correlations are null when fewer than three matched returns exist or when either series has no variation.

## Calculate rolling crypto correlations {#rolling}

```sh
node crypto-correlation-api.mts rolling --input btc-eth.json --window 24 --format csv --out rolling.csv
node crypto-correlation-api.mts rolling --exchanges hyperliquid,bybit --base BTC --other SOL --interval 4h --count 120 --window 12 --format json
```

Rolling calculations slide a window over the selected returns. A window with a missing return on either asset is skipped. The output `time` is the closing time of the last candle in that window.

`--save` stores the downloaded candles, and `--input` reuses them without contacting the exchanges. When reusing a file, the base and other assets must already be present in it. Output files are created only if the path does not exist.

## Open a crypto correlation dashboard {#dashboard}

```sh
node crypto-correlation-api.mts serve --exchanges hyperliquid,binance,bybit,okx,bitget,kucoin,gateio,coinbase,kraken,htx --assets BTC,ETH,SOL --count 48 --port 8799 --seconds 300
```

Open `http://127.0.0.1:8799` and choose an exchange from the menu. Blue cells show positive correlations and red cells show negative correlations. The same snapshot is available as JSON at `/api/correlations`. The dashboard listens on localhost and stops after `--seconds` or when you press Ctrl+C.

## Crypto correlation API questions {#faq}

### Which candle intervals can I use?

Use `1m`, `5m`, `15m`, `1h`, `4h` or `1d`, with 10 to 168 returns. The program builds Coinbase 4-hour candles from hourly candles and HTX daily candles from 4-hour candles to keep their boundaries aligned to UTC.

### Why is correlation calculated from returns instead of prices?

Two prices can both rise over a long period while moving differently from one hour to the next. Returns measure the change within each matching interval.

### What happens if an exchange does not list an asset?

That asset is reported on standard error and left out for the affected exchange. Other exchanges still appear in the report, and the program exits with status 1. For the matrix, each exchange only includes the assets for which it returned candles.

## Complete crypto correlation API program {#complete-program}

<<< @/../examples/crypto-correlation-api.ts

## Related crypto data guides {#next-steps}

- [Calculate crypto returns and performance](/guides/crypto-performance-api)
- [Calculate crypto volatility](/guides/crypto-volatility-api)
- [Download historical crypto data](/guides/historical-crypto-data-api)
- [Calculate crypto technical indicators](/guides/crypto-technical-indicators-api)
- [Siebly Hyperliquid SDK](https://siebly.com/sdk/hyperliquid/)
- [Documentation home](https://docs.siebly.com/hyperliquid/)
- [Siebly SDKs](https://siebly.io/)

## Cross-exchange crypto risk API {#crypto-risk-api}

To calculate value at risk, expected shortfall and stress scenarios for a portfolio across Hyperliquid and nine other exchanges, see the [crypto risk API guide](/guides/crypto-risk-api).
