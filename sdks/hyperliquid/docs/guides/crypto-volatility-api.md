---
title: "Crypto volatility API in TypeScript: historical volatility from 10 exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Calculate crypto historical volatility, Parkinson volatility, drawdowns and price spikes in TypeScript using candles from Hyperliquid, Binance, Bybit, OKX and six other exchanges."
---

# Crypto volatility API in TypeScript {#crypto-volatility-api}

Calculate historical cryptocurrency volatility with the [Siebly SDKs](https://siebly.io/). The [complete program](#complete-program) downloads closed candles and calculates close-to-close, Parkinson, Garman-Klass and exponentially weighted volatility, together with drawdowns and unusually large price changes. Every request reads public market data, so it needs no API key or wallet.

## Crypto volatility data sources {#exchanges}

| Exchange | SDK | BTC market | SDK method |
| --- | --- | --- | --- |
| [Hyperliquid](https://docs.siebly.com/hyperliquid/) | [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) | `BTC` (perpetual) | `getCandles()` |
| [Binance](https://docs.siebly.com/binance/) | [`binance`](https://www.npmjs.com/package/binance) | `BTCUSDT` (Spot) | `getKlines()` |
| [Bybit](https://docs.siebly.com/bybit/) | [`bybit-api`](https://www.npmjs.com/package/bybit-api) | `BTCUSDT` (Spot) | `getKline()` |
| [OKX](https://docs.siebly.com/okx/) | [`okx-api`](https://www.npmjs.com/package/okx-api) | `BTC-USDT` (Spot) | `getHistoricCandles()` |
| [Bitget](https://docs.siebly.com/bitget/) | [`bitget-api`](https://www.npmjs.com/package/bitget-api) | `BTCUSDT` (Spot) | `getSpotCandles()`, `getSpotHistoricCandles()` |
| [KuCoin](https://docs.siebly.com/kucoin/) | [`kucoin-api`](https://www.npmjs.com/package/kucoin-api) | `BTC-USDT` (Spot) | `getKlines()` |
| [Gate.io](https://docs.siebly.com/gateio/) | [`gateio-api`](https://www.npmjs.com/package/gateio-api) | `BTC_USDT` (Spot) | `getSpotCandles()` |
| [Coinbase](https://docs.siebly.com/coinbase/) | [`coinbase-api`](https://www.npmjs.com/package/coinbase-api) | `BTC-USD` (Spot) | `getPublicProductCandles()` |
| [Kraken](https://docs.siebly.com/kraken/) | [`@siebly/kraken-api`](https://www.npmjs.com/package/@siebly/kraken-api) | `BTCUSD` (Spot) | `getCandles()` |
| [HTX](https://docs.siebly.com/htx/) | [`@siebly/htx-api`](https://www.npmjs.com/package/@siebly/htx-api) | `BTC-USDT` (perpetual) | `getLinearSwapKlines()` |

## Install and calculate crypto historical volatility {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the complete program as `crypto-volatility-api.mts` and run:

```sh
node crypto-volatility-api.mts summary --exchanges hyperliquid --assets BTC,ETH,SOL,HYPE --interval 1d --count 30 --format table
node crypto-volatility-api.mts summary --assets BTC --interval 1h --count 168 --out exports/btc-volatility.csv
node crypto-volatility-api.mts summary --assets ETH --market spot --interval 4h --count 42 --format table
```

The first command compares four Hyperliquid perpetuals over 30 daily candles. Without `--exchanges`, the program reads all 10 exchanges, with up to five downloads running at once. Pass comma-separated assets, with a maximum of 50 asset and exchange combinations per run.

| Field | Calculation |
| --- | --- |
| `closeVolatilityPercent` | Sample standard deviation of logarithmic returns between consecutive closing prices |
| `parkinsonPercent` | Volatility estimated from each candle's high and low prices |
| `garmanKlassPercent` | Volatility estimated from open, high, low and close prices |
| `downsidePercent` | Root mean square of negative logarithmic returns, counting positive returns as zero |
| `ewmaPercent` | Exponentially weighted volatility with a decay factor of 0.94 |
| `realisedPercent` | Square root of the sum of squared logarithmic returns over the whole period, without annualisation |
| `averageTrueRangePercent` | Average true range as a percentage of the previous closing price |
| `maxDrawdownPercent` | Largest percentage decline from a peak closing price to a later closing price |

All volatility columns except `realisedPercent` are annualised. Crypto markets trade continuously, so annualisation uses 365 days: hourly variance is multiplied by 8,760 and daily variance by 365. The reported percentages are rounded to four decimal places.

If a candle is missing, the program skips every return that needs that candle. It never fills gaps with the previous price. Drawdowns use the closing prices that are available, including the close immediately before the selected period.

## Export rolling crypto volatility {#timeline}

```sh
node crypto-volatility-api.mts timeline --assets BTC --exchanges hyperliquid,binance --interval 1h --count 72 --lookback 24 --out exports/rolling.csv
node crypto-volatility-api.mts all --assets ETH --exchanges coinbase --interval 1d --count 30 --end 2026-12-01 --out exports/eth-december.json
```

Each timeline row calculates volatility over the candles ending at that row. The default window is 24 candles; set `--lookback` between 2 and 200. A rolling value is `null` when its window has a missing return.

Supported intervals are `1m`, `5m`, `15m`, `1h`, `4h` and `1d`. Use `--count` for 2 to 700 candles; the default is 168. `--end` is exclusive, must align to the interval and must be a UTC date or an ISO timestamp with a time zone. Without `--end`, the program uses the latest completed interval.

The download also includes the lookback window and one earlier candle before the requested period. Hyperliquid returns only its most recent 5,000 candles, and Kraken Spot returns approximately its most recent 720. For longer Kraken downloads, reduce either `--count` or `--lookback`. Coinbase 4-hour candles are assembled from hourly candles, and HTX daily candles from 4-hour candles.

## Find periods with unusually large crypto price moves {#spikes}

```sh
node crypto-volatility-api.mts spikes --assets BTC,ETH --exchanges hyperliquid,okx --interval 15m --count 96 --threshold 3 --format table
node crypto-volatility-api.mts hourly --assets BTC --exchanges hyperliquid --interval 1h --count 168 --out exports/hourly.csv
node crypto-volatility-api.mts watch --assets BTC --exchanges hyperliquid --interval 1m --count 60
```

`spikes` divides the absolute logarithmic return by the root mean square of returns in the preceding lookback window. The current candle is excluded from that baseline. Values at or above `--threshold` are included; the default threshold is 3.

`hourly` groups returns by the UTC hour in which each interval opened and requires an interval shorter than one day. `watch` prints JSON Lines to standard output immediately and then five seconds after each new interval closes.

## Run a local crypto volatility dashboard {#dashboard}

```sh
node crypto-volatility-api.mts serve --assets BTC,ETH,SOL --exchanges hyperliquid --port 3000
```

Open `http://127.0.0.1:3000` to see a chart of rolling annualised volatility and download each view as CSV. The localhost server caches reports for 30 seconds.

```sh
curl 'http://127.0.0.1:3000/api/volatility?view=summary'
curl 'http://127.0.0.1:3000/api/volatility?view=timeline&assets=HYPE&format=csv'
```

## Frequently asked questions {#faq}

### How do I calculate crypto volatility in TypeScript?

Download candles, calculate the natural logarithm of each closing price divided by the previous closing price, and take the standard deviation of those returns. Multiply by the square root of the number of intervals in a year to annualise the result.

### Is historical volatility the same as implied volatility?

No. This program calculates historical volatility from past candle prices. Implied volatility is derived from option prices; see the [Bybit Options API](https://docs.siebly.com/bybit/guides/bybit-options-api.html) and [OKX Options API](https://docs.siebly.com/okx/guides/okx-options-api.html).

### Does the crypto volatility API require authentication?

No. All 10 SDKs retrieve these candles without credentials. If you add authenticated exchange API keys elsewhere in your application, grant the minimum permissions required and use a strict IP whitelist.

### What happens if an exchange request fails?

The program returns data from the other exchanges and prints a warning. One-off commands exit with status 2 if any candle, including those in the warm-up period, is missing or invalid, or if a request fails.

## Complete crypto volatility API program {#complete-program}

<<< @/../examples/crypto-volatility-api.ts

## Related crypto volatility guides {#next-steps}

- [Calculate crypto technical indicators](/guides/crypto-technical-indicators-api)
- [Download historical crypto data](https://docs.siebly.com/hyperliquid/guides/historical-crypto-data-api.html)
- [Compare crypto trading volume](/guides/crypto-volume-api)
- [Explore Hyperliquid APIs](https://siebly.com/)

## Cross-exchange crypto risk API {#crypto-risk-api}

To calculate value at risk, expected shortfall and stress scenarios for a portfolio across Hyperliquid and nine other exchanges, see the [crypto risk API guide](/guides/crypto-risk-api).
