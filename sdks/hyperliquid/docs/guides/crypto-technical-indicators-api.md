---
title: "Crypto technical indicators API in TypeScript: RSI, MACD and moving averages"
titleTemplate: ":title | Siebly Docs"
description: "Calculate crypto technical indicators in TypeScript from candles on 10 exchanges. Get RSI, MACD, SMA, EMA, Bollinger Bands and ATR for Hyperliquid, Binance, Bybit, OKX and more."
---

# Crypto technical indicators API in TypeScript: RSI, MACD and moving averages {#crypto-technical-indicators-api}

Calculate crypto technical indicators from public market data on 10 exchanges with the [Siebly SDKs](https://siebly.com/). The [complete program](#complete-program) downloads closed candles and calculates RSI, MACD, simple and exponential moving averages, Bollinger Bands and average true range. No API key or wallet is required.

## Crypto candle sources for technical indicators {#exchanges}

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

## Install and calculate crypto technical indicators {#install}

Use Node.js 24 or later and install the SDKs for the exchanges you need.

```sh
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the complete program as `crypto-technical-indicators-api.mts`.

```sh
node crypto-technical-indicators-api.mts calculate --exchanges hyperliquid --asset BTC --interval 1h --latest

node crypto-technical-indicators-api.mts calculate --asset ETH --interval 15m --count 96 --out eth-indicators.csv
```

The first command returns the latest closed Hyperliquid candle and its indicators. The second downloads candles from all 10 exchanges and saves 96 fifteen-minute rows per exchange. Without `--exchanges`, the program queries all 10, up to five at a time.

Supported intervals are `1m`, `5m`, `15m`, `1h`, `4h` and `1d`. The `time` field is the candle's opening time in UTC. Coinbase and Kraken use USD pairs, while the other centralised exchanges use USDT. HTX and Hyperliquid return perpetual futures candles.

## How the crypto indicators are calculated {#calculations}

| Indicator | Output fields | Default calculation |
| --- | --- | --- |
| Simple moving average | `sma` | Average closing price over 20 candles |
| Exponential moving average | `ema` | 20 candles, with smoothing factor `2 / (period + 1)` |
| Relative strength index | `rsi` | 14 candles, using Wilder's smoothing |
| MACD | `macd`, `macdSignal`, `macdHistogram` | 12-period EMA minus 26-period EMA, with a 9-period EMA signal line |
| Bollinger Bands | `bollingerMiddle`, `bollingerUpper`, `bollingerLower` | 20-period SMA, plus or minus two population standard deviations |
| Average true range | `atr` | 14 candles, using Wilder's smoothing of true range |

EMA, RSI, MACD and ATR calculations start with a simple average of their initial values. Until enough candles are available, an indicator is `null`. If every closing price used by RSI is unchanged, RSI is 50. If there are gains and no losses, RSI is 100.

Change the periods with command options:

```sh
node crypto-technical-indicators-api.mts calculate --exchanges hyperliquid,binance --interval 4h --sma 50 --ema 12 --rsi 7 --atr 20 --bollinger 20 --deviations 2.5 --warmup 300 --count 30 --out indicators.jsonl
```

## Set warm-up candles and handle missing data {#warmup}

The program downloads 200 additional candles before the requested output range. These warm-up candles initialise the calculations and are not included in the output. Use `--warmup` to change this number. Recursive indicators such as EMA and RSI can differ slightly between charting applications when they use different amounts of historical data.

Only closed candles are used. The program never fills in a missing candle. If an exchange omits a candle, each indicator starts again from the next available candle, and the missing count is reported. Coinbase 4-hour candles are built from hourly candles, and HTX daily candles are built from 4-hour candles. An aggregated candle requires all of its source candles.

If any exchange fails or has missing candles, `calculate` still saves the available results and exits with status 2.

To calculate indicators for an earlier date, pass an exclusive end time aligned to the interval:

```sh
node crypto-technical-indicators-api.mts calculate --exchanges okx,kraken --interval 1d --end 2026-12-01 --count 30 --out november-indicators.json
```

The file extension of `--out` selects CSV, JSON or JSONL. Without `--out`, the program prints JSON.

## Watch for indicators from newly closed candles {#watch}

```sh
node crypto-technical-indicators-api.mts watch --exchanges hyperliquid,bybit --interval 1m --poll 30
```

`watch` checks every 30 seconds and writes JSON lines to standard output. On its first check, it prints the latest available candle for each exchange. Later checks print only newly closed candles. The minimum polling interval is 15 seconds.

## Serve crypto technical indicators from a local API {#serve}

```sh
node crypto-technical-indicators-api.mts serve --asset BTC --interval 1h --exchanges hyperliquid,coinbase --port 8787
```

In another terminal:

```sh
curl 'http://127.0.0.1:8787/indicators?latest=true'
curl 'http://127.0.0.1:8787/indicators?format=csv'
```

The server uses the asset, interval and exchanges given at startup. It caches results for 30 seconds and listens only on `127.0.0.1`.

## Frequently asked questions {#faq}

### How do I calculate crypto RSI in TypeScript?

Download candles with a Siebly SDK and calculate the gains and losses between consecutive closing prices. The program on this page applies Wilder's smoothing over 14 changes by default.

### Can I get crypto MACD and Bollinger Bands without an API key?

Yes. The program uses public candle endpoints on all 10 exchanges and calculates the indicators locally.

### Why do my indicator values differ from those on a chart?

Charting applications may include the current unfinished candle, use a different initial value or read candles from another exchange. Compare the same exchange, interval and closing time, and increase `--warmup` to give recursive indicators more history.

### Can I calculate indicators for Hyperliquid HYPE?

Yes. Run `node crypto-technical-indicators-api.mts calculate --exchanges hyperliquid --asset HYPE --latest`.

## Complete crypto technical indicators API program {#complete-program}

<<< @/../examples/crypto-technical-indicators-api.ts

## Related crypto chart data guides {#next-steps}

- [Build live candlestick charts](/guides/crypto-ohlcv-api)
- [Download historical crypto data](/guides/historical-crypto-data-api)
- [Calculate VWAP from crypto trades](/guides/crypto-trades-api)
- [Calculate Fibonacci retracement and extension levels](/guides/crypto-fibonacci-retracement-api)
- [Calculate daily, weekly and anchored crypto VWAP](/guides/crypto-vwap-api)
- [Detect regular and hidden crypto RSI divergence](/guides/crypto-rsi-divergence-api)
- [Detect crypto golden crosses and death crosses](/guides/crypto-golden-cross-api)
- [Calculate crypto MACD and detect MACD divergence](/guides/crypto-macd-api)
- [Find crypto support and resistance and pivot points](/guides/crypto-support-resistance-api)
- [Detect crypto order blocks and breaker blocks](/guides/crypto-order-blocks-api)
- [Detect crypto fair value gaps and inverse fair value gaps](/guides/crypto-fair-value-gaps-api)
- [Detect crypto head and shoulders and inverse patterns](/guides/crypto-head-and-shoulders-api)
- [Draw crypto trend lines and detect breakouts](/guides/crypto-trend-lines-api)
- [Calculate crypto ADX, +DI and -DI](/guides/crypto-adx-api)
- [Detect crypto BOS, CHoCH and liquidity sweeps](/guides/crypto-market-structure-api)
- [Calculate the crypto Ichimoku cloud](/guides/crypto-ichimoku-api)
- [Calculate the crypto stochastic oscillator](/guides/crypto-stochastic-api)
