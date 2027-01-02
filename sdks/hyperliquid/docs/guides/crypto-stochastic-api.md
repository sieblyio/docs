---
title: "Crypto Stochastic Oscillator API in TypeScript for 10 Exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Calculate the stochastic oscillator, stochastic RSI and stochastic momentum index in TypeScript. Compare crypto markets on Hyperliquid and nine other exchanges and chart crossovers and divergences."
faq:
  - q: "What is the stochastic oscillator?"
    a: "The stochastic oscillator compares a closing price with the highest high and lowest low over a recent period. It ranges from 0 to 100. A value of 100 means the latest close equals the highest high in that period."
  - q: "What is the difference between fast and slow stochastic?"
    a: "Fast stochastic uses the raw %K value. Slow stochastic smooths %K with a moving average. In both cases, %D is a moving average of the resulting %K line."
  - q: "What does the stochastic momentum index measure?"
    a: "The stochastic momentum index measures how far the closing price is from the midpoint of a recent price range. It smooths that distance twice and ranges from -100 to 100."
  - q: "Can I get crypto stochastic data without an API key?"
    a: "Yes. The program reads public candles and requires no exchange API key or wallet."
---

# Crypto Stochastic Oscillator API in TypeScript for 10 Exchanges {#crypto-stochastic-api}

The stochastic oscillator shows where a candle closed within the price range of recent candles. A reading near 100 means the close was near the highest high; a reading near 0 means it was near the lowest low. This Node.js program calculates the fast and slow stochastic oscillator, stochastic RSI and the stochastic momentum index from closed crypto candles using the [Siebly SDKs](https://siebly.io/).

## Install and run the crypto stochastic program {#install}

Use Node.js 22.18 or newer, or Node.js 24 or newer.

```sh
mkdir crypto-stochastic-api
cd crypto-stochastic-api
npm init -y
npm pkg set type=module
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `crypto-stochastic-api.mts`, then run:

```sh
node crypto-stochastic-api.mts --asset BTC
```

The default report calculates the slow stochastic oscillator from the latest 180 closed daily candles for the Hyperliquid BTC perpetual. For details of the Hyperliquid candle data, see the [Hyperliquid JavaScript SDK](https://siebly.io/sdk/hyperliquid/javascript) and the [Hyperliquid historical data API](https://docs.siebly.com/hyperliquid/guides/hyperliquid-historical-data-api.html).

## Stochastic oscillator formulas and settings {#calculation}

For a given period, raw %K is:

```text
raw %K = 100 × (close - lowest low) / (highest high - lowest low)
```

Each period includes the current candle.

| Mode | Default settings | Main line in JSON `k` | Signal line in JSON `d` |
| --- | --- | --- | --- |
| `slow` | Period 14, smoothing 3, signal 3 | 3-candle simple average of raw %K | 3-candle simple average of %K |
| `fast` | Period 14, smoothing 1, signal 3 | Raw %K | 3-candle simple average of %K |
| `rsi` | RSI 14, period 14, smoothing 3, signal 3 | 3-candle simple average of raw stochastic RSI | 3-candle simple average of its %K |
| `smi` | Period 10, smoothing 3, signal 3 | Stochastic momentum index | 3-candle exponential average of SMI |

### Stochastic RSI {#stochastic-rsi}

Stochastic RSI applies the same calculation to RSI instead of price:

```text
raw stochastic RSI = 100 × (RSI - lowest RSI) / (highest RSI - lowest RSI)
```

The program calculates RSI with Wilder's smoothing of changes between consecutive closing prices. It multiplies the result by 100, so stochastic RSI uses the same 0 to 100 scale as the stochastic oscillator. Some charting programs display the same indicator on a scale from 0 to 1. RSI is 50 when the average gain and average loss are both zero, and 100 when the average loss is zero and the average gain is positive.

### Stochastic momentum index {#stochastic-momentum-index}

The stochastic momentum index (SMI) compares the close with the midpoint between the highest high and lowest low:

```text
distance = close - (highest high + lowest low) / 2
range = highest high - lowest low
SMI = 200 × EMA(EMA(distance)) / EMA(EMA(range))
```

Both exponential moving averages (EMAs) use the `--smoothing` period. Each EMA starts with the simple average of its first available values. The SMI signal line is an exponential average, whereas the other three modes use a simple average for their signal lines. Charting programs that initialise these averages differently, or use a different amount of price history, can show slightly different SMI and RSI values.

If the highest and lowest values in a period are equal, the program sets raw %K or raw stochastic RSI to 50 and marks that candle with `flatRange: true`. SMI is 0 if its smoothed range is zero.

## Change the indicator and recalculate saved data {#custom}

```sh
node crypto-stochastic-api.mts --asset HYPE --interval 4h --out hype.json
node crypto-stochastic-api.mts --input hype.json --period 21 --smoothing 5 --signal 3
node crypto-stochastic-api.mts --input hype.json --mode rsi --out hype-stoch-rsi.html
node crypto-stochastic-api.mts --input hype.json --mode smi
```

With `--input`, the program recalculates a saved JSON report without downloading candles. It keeps the saved settings unless you change them. Selecting a different mode starts with that mode's default settings; any other calculation options in the same command override those defaults.

With default settings, the signal line first appears on the 16th consecutive closed candle for fast stochastic, the 18th for slow stochastic, the 32nd for stochastic RSI and the 16th for SMI. Earlier values in each line are `null` until enough data is available.

## Stochastic data across 10 exchanges and multiple timeframes {#exchanges}

```sh
node crypto-stochastic-api.mts --asset BTC,ETH --exchanges all
node crypto-stochastic-api.mts --asset BTC --exchanges hyperliquid,binance --interval 1h,4h,1d --mode rsi --format json
node crypto-stochastic-api.mts --asset ETH --end 2026-12-01
```

| Exchange | SDK | BTC market |
| --- | --- | --- |
| [Hyperliquid](https://docs.siebly.com/hyperliquid/) | [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) | BTC perpetual (USDC) |
| [Binance](https://docs.siebly.com/binance/) | [`binance`](https://www.npmjs.com/package/binance) | BTCUSDT Spot |
| [Bybit](https://docs.siebly.com/bybit/) | [`bybit-api`](https://www.npmjs.com/package/bybit-api) | BTCUSDT Spot |
| [OKX](https://docs.siebly.com/okx/) | [`okx-api`](https://www.npmjs.com/package/okx-api) | BTC-USDT Spot |
| [Bitget](https://docs.siebly.com/bitget/) | [`bitget-api`](https://www.npmjs.com/package/bitget-api) | BTCUSDT Spot |
| [KuCoin](https://docs.siebly.com/kucoin/) | [`kucoin-api`](https://www.npmjs.com/package/kucoin-api) | BTC-USDT Spot |
| [Gate.io](https://docs.siebly.com/gateio/) | [`gateio-api`](https://www.npmjs.com/package/gateio-api) | BTC_USDT Spot |
| [Coinbase](https://docs.siebly.com/coinbase/) | [`coinbase-api`](https://www.npmjs.com/package/coinbase-api) | BTC-USD Spot |
| [Kraken](https://docs.siebly.com/kraken/) | [`@siebly/kraken-api`](https://www.npmjs.com/package/@siebly/kraken-api) | BTCUSD Spot |
| [HTX](https://docs.siebly.com/htx/) | [`@siebly/htx-api`](https://www.npmjs.com/package/@siebly/htx-api) | BTC-USDT perpetual |

Hyperliquid and HTX use perpetual contracts; the other eight exchanges use Spot markets. Coinbase 4-hour candles are built from hourly candles, and HTX daily candles from 4-hour candles. All intervals align to UTC.

The JSON `alignments` array compares the requested timeframes for each asset and exchange. Its `alignment` value is the shared zone when every timeframe agrees, `mixed` when they differ, and `incomplete` when any timeframe is unavailable. With `--end`, the program rounds the given time down to the start of an interval for each timeframe.

If candles are missing, every calculation starts again at the next available candle. When an exchange request fails or its latest closed candle is missing, that market has no `latest` values. Kraken retains a limited number of recent candles, so older end dates or longer ranges may have gaps. A report with unavailable markets still prints its output and exits with status 1.

## Find oversold and overbought crypto markets {#screen}

```sh
node crypto-stochastic-api.mts --asset BTC,ETH,SOL,HYPE,XRP --zone oversold,overbought
node crypto-stochastic-api.mts --asset BTC,ETH --exchanges hyperliquid,okx --interval 4h --mode smi --zone oversold
node crypto-stochastic-api.mts --asset BTC,ETH,SOL,HYPE --interval 1h --event cross-up
```

The program classifies each market by its latest main line:

- `oversold`: at or below `--lower`, which defaults to 20, or -40 for SMI.
- `overbought`: at or above `--upper`, which defaults to 80, or 40 for SMI.
- `neutral`: between those thresholds.

These are the conventional names for the ranges. A stochastic indicator can remain in either outer range while a price trend continues.

The `--event` filter selects markets that recorded at least one of the specified events on the latest closed candle. If you use both filters, a market must satisfy both. Filters apply to tables, HTML, SVG and JSON `matches`. JSON `results` and CSV retain every downloaded market. Tables and HTML also show markets whose data is unavailable. To remove a saved filter, use `--zone none` or `--event none`.

## Detect stochastic crossovers and divergences {#events}

| Event | Meaning |
| --- | --- |
| `cross-up` | The main line crosses above the signal line |
| `cross-down` | The main line crosses below the signal line |
| `enter-oversold` | The main line enters the oversold range |
| `exit-oversold` | The main line leaves the oversold range |
| `enter-overbought` | The main line enters the overbought range |
| `exit-overbought` | The main line leaves the overbought range |
| `bullish-divergence` | Price makes a lower swing low while the main line makes a higher swing low |
| `bearish-divergence` | Price makes a higher swing high while the main line makes a lower swing high |

Read events from the JSON `events` array. Each event records the closing time of the candle on which it was detected in `closedAt`. If the two lines remain equal for several candles, a crossover is recorded when they separate in the opposite direction.

By default, a swing low must have a lower price than the three candles before it and a price no higher than the three candles after it. A swing high is the corresponding comparison using high prices. Change the number of candles on each side with `--pivot`. The program reports a divergence only after the candles on the right have closed. Its `pivotTime` and `previousPivotTime` fields identify the two swing points being compared.

```sh
node crypto-stochastic-api.mts watch --asset BTC,ETH --exchanges hyperliquid,binance --interval 1h --poll 300
```

Watch mode prints the latest values as JSON lines when it first reads each market. It prints another line, including any new events, when polling finds newly closed candles. Each `matched` field shows whether the market meets the selected filters. Stop it with Ctrl+C.

## Export stochastic charts and CSV {#export}

```sh
node crypto-stochastic-api.mts --asset BTC --exchanges hyperliquid,binance --out stochastic.html
node crypto-stochastic-api.mts --asset BTC,ETH --interval 4h,1d --mode smi --chart hyperliquid:ETH:4h --out stochastic.svg
node crypto-stochastic-api.mts --asset BTC --exchanges all --out stochastic.csv
```

Charts show candlesticks above a separate panel for the selected indicator. Green and red lines connect the swing points of bullish and bearish divergences. HTML includes a chart for every matching market unless you select one with `--chart`. CSV contains one row per downloaded candle. A market with no candles gets a single CSV row containing its error.

## Serve a local stochastic API {#server}

```sh
node crypto-stochastic-api.mts serve --port 3000
```

Open `http://127.0.0.1:3000` for the dashboard, or request data:

```sh
curl 'http://127.0.0.1:3000/api/stochastic?asset=ETH&interval=4h,1d'
curl 'http://127.0.0.1:3000/api/stochastic?exchanges=hyperliquid,binance&mode=rsi&format=csv'
curl -o stochastic.svg 'http://127.0.0.1:3000/api/stochastic?mode=smi&format=svg'
```

Query parameters override the startup options. Requesting a different mode uses that mode's default calculation settings. The server listens on `127.0.0.1` and caches each report for 30 seconds.

## Stochastic API options {#options}

| Option | Default | Values |
| --- | --- | --- |
| `--asset` | `BTC` | Up to 10 comma-separated base assets |
| `--exchanges` | `hyperliquid` | Comma-separated exchange names, or `all` |
| `--interval` | `1d` | Comma-separated values from `1m`, `5m`, `15m`, `1h`, `4h`, `1d` |
| `--count` | `180` | Number of closed candles, from 3 to 1,000; must be enough to calculate both lines |
| `--mode` | `slow` | `slow`, `fast`, `rsi`, `smi` |
| `--period` | `14`; `10` for SMI | Lookback period, from 2 to 200 |
| `--smoothing` | `3`; `1` for fast | Smoothing period, from 1 to 100; fast mode requires 1 |
| `--signal` | `3` | Signal line period, from 1 to 100 |
| `--rsi` | `14` | RSI period used by `rsi` mode, from 2 to 200 |
| `--lower` | `20`; `-40` for SMI | Integer threshold for the oversold range |
| `--upper` | `80`; `40` for SMI | Integer threshold for the overbought range, greater than `--lower` |
| `--pivot` | `3` | Candles on each side of a swing point, from 1 to 20 |
| `--zone` | All zones | Comma-separated values from `oversold`, `neutral`, `overbought`, or `none` |
| `--event` | All markets | Comma-separated events from the table above, or `none` |
| `--end` | Latest closed candle boundary | Exclusive UTC end date or timestamp ending in `Z` |
| `--format` | `table` | `table`, `json`, `csv`, `svg`, `html` |
| `--out` | Standard output | Output file; its extension determines the format |
| `--chart` | First matching market | Market to draw, as `exchange:ASSET:interval` |
| `--input` | None | Recalculate a previously saved JSON report |
| `--poll` | `60` | Watch polling interval in seconds, from 10 to 3,600 |
| `--port` | `3000` | Local server port |

Thresholds range from 0 to 100, or from -100 to 100 for SMI. A report can contain at most 50 combinations of assets, exchanges and intervals.

## Frequently asked questions {#faq}

### What is the stochastic oscillator?

The stochastic oscillator compares a closing price with the highest high and lowest low over a recent period. It ranges from 0 to 100. A value of 100 means the latest close equals the highest high in that period.

### What is the difference between fast and slow stochastic?

Fast stochastic uses the raw %K value. Slow stochastic smooths %K with a moving average. In both cases, %D is a moving average of the resulting %K line.

### What does the stochastic momentum index measure?

The stochastic momentum index measures how far the closing price is from the midpoint of a recent price range. It smooths that distance twice and ranges from -100 to 100.

### Can I get crypto stochastic data without an API key?

Yes. The program reads public candles and requires no exchange API key or wallet.

## Complete crypto stochastic API program {#complete-program}

<<< @/../examples/crypto-stochastic-api.ts

## Related crypto indicator guides {#next-steps}

- [Calculate crypto technical indicators](/guides/crypto-technical-indicators-api)
- [Find crypto RSI divergences](/guides/crypto-rsi-divergence-api)
- [Calculate crypto MACD](/guides/crypto-macd-api)
- [Calculate crypto ADX, +DI and -DI](/guides/crypto-adx-api)
- [Binance API in Node.js](https://docs.siebly.com/binance/guides/binance-api-nodejs.html)
- [Siebly crypto exchange SDKs](https://siebly.com/)
