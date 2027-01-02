---
title: "Hyperliquid Volatility API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Calculate Hyperliquid historical volatility in TypeScript for perpetual, Spot and HIP-3 markets. Compare annualised volatility, Parkinson volatility, ATR and price spikes."
faq:
  - q: "How do I calculate Hyperliquid historical volatility in TypeScript?"
    a: "Download candles with getCandles(), calculate the logarithmic returns between closing prices, and compute their standard deviation. Multiply by the square root of the number of intervals in a 365-day year to annualise the result."
  - q: "Does this Hyperliquid volatility program need a wallet?"
    a: "No. It downloads public candles and market data."
  - q: "Is historical volatility the same as implied volatility?"
    a: "No. Historical volatility is calculated from past prices. Implied volatility is derived from option prices."
---

# Hyperliquid Volatility API in TypeScript and Node.js

Calculate historical volatility from Hyperliquid candles with [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) from [Siebly](https://siebly.com/). The program covers perpetual, Spot and HIP-3 markets and needs no wallet or API key.

## Install the Hyperliquid TypeScript SDK {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/hyperliquid-api
```

Save the [complete program](#complete-program) as `hyperliquid-volatility-api.mts`.

## Rank Hyperliquid markets by volatility {#markets}

```sh
node hyperliquid-volatility-api.mts markets --markets main --limit 10 --format table
node hyperliquid-volatility-api.mts markets --markets spot --interval 4h --limit 10
node hyperliquid-volatility-api.mts markets --markets xyz --interval 1d --limit 10 --min-volume 100000
```

The program selects the most actively traded markets by 24-hour volume and then ranks them by annualised close-to-close volatility over 48 closed candles. It checks up to 20 markets per scan. Use `--markets main`, `spot`, `all` or a HIP-3 DEX name such as `xyz`. On Testnet, select `main` or `spot` to avoid scanning the large number of Testnet HIP-3 DEXs.

If some markets fail to return enough data, the JSON `errors` field lists them and the command exits with code 2.

## Calculate historical volatility for a Hyperliquid market {#history}

```sh
node hyperliquid-volatility-api.mts history --coins BTC,ETH,HYPE --interval 1d --limit 30
node hyperliquid-volatility-api.mts history --coins HYPE/USDC,xyz:AAPL --interval 1h --limit 100 --format csv --out volatility.csv
```

Pass up to 10 markets to `--coins`. Use `BTC` for a main-DEX perpetual, `HYPE/USDC` or `@107` for Spot, and `xyz:AAPL` for HIP-3. Supported intervals are `5m`, `15m`, `1h`, `4h` and `1d`. The default is 48 hourly candles. Request between 10 and 1,000 closed candles. Hyperliquid retains a limited amount of recent candle history.

| Metric | Calculation |
| --- | --- |
| `annualisedPercent` | Sample standard deviation of logarithmic closing returns, annualised over 365 days |
| `parkinsonPercent` | Annualised volatility based on each candle's high and low |
| `garmanKlassPercent` | Annualised volatility based on each candle's open, high, low and close |
| `ewmaPercent` | Exponentially weighted volatility with a decay factor of 0.94 |
| `atr` | Simple average of the latest 14 true ranges |
| `atrPercent` | ATR as a percentage of the latest closing price |
| `maxDrawdownPercent` | Largest decline from a previous closing price in the selected candles |

These values describe historical price movements. They are not implied volatility.

## Find Hyperliquid price spikes {#spikes}

```sh
node hyperliquid-volatility-api.mts spikes --coins BTC,ETH --interval 15m --limit 192 --threshold 3 --format table
node hyperliquid-volatility-api.mts latest --coins BTC --testnet
node hyperliquid-volatility-api.mts watch --coins BTC,HYPE --interval 5m --every 60 --count 10
```

Each return is compared with the mean and standard deviation of up to 20 preceding returns. A spike has an absolute z-score at or above `--threshold`, which defaults to 3. The rolling volatility column uses up to 20 returns, including the current one. `watch` prints the latest closed candle and its metrics repeatedly; it can print the same candle more than once if it polls before a new candle closes.

## Serve and export Hyperliquid volatility data {#serve}

```sh
node hyperliquid-volatility-api.mts serve --port 8787 --seconds 600
```

In another terminal:

```sh
curl "http://localhost:8787/history?coins=BTC,ETH&interval=1d&limit=14"
```

The local server supports `markets`, `history`, `spikes` and `latest`. It caches responses for 15 seconds. To use Testnet, add `--testnet` to the command that starts the server.

For commands other than `watch` and `serve`, choose `--format json`, `csv` or `table`, and add `--out` to save the result to a new file. Saving table output writes JSON. To record `watch` output, redirect standard output to a file.

## Hyperliquid Volatility API questions {#faq}

### How do I calculate Hyperliquid historical volatility in TypeScript?

Download candles with getCandles(), calculate the logarithmic returns between closing prices, and compute their standard deviation. Multiply by the square root of the number of intervals in a 365-day year to annualise the result.

### Does this Hyperliquid volatility program need a wallet?

No. It downloads public candles and market data.

### Is historical volatility the same as implied volatility?

No. Historical volatility is calculated from past prices. Implied volatility is derived from option prices.

## Hyperliquid Volatility API program {#complete-program}

<<< @/../examples/hyperliquid-volatility-api.ts

## More Hyperliquid API guides {#related}

- [Hyperliquid Price API](/guides/hyperliquid-price-api)
- [Hyperliquid Volume API](/guides/hyperliquid-volume-api)
- [Hyperliquid HIP-3 API](/guides/hyperliquid-hip3-api)
- [Compare crypto volatility across 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-volatility-api.html)
- [Siebly crypto exchange SDKs](https://siebly.io/)
