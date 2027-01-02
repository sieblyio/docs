---
title: "Crypto ADX API in TypeScript for 10 Exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Calculate the average directional index (ADX), +DI and -DI for crypto markets in TypeScript. Compare trend strength across 10 exchanges and export charts."
faq:
  - q: "What does the ADX indicator measure?"
    a: "The average directional index (ADX) measures the strength of a price trend on a scale from 0 to 100. A rising ADX can occur during either a rising or a falling market. Compare the positive and negative directional indicators to see which direction was stronger."
  - q: "How many candles are needed to calculate ADX?"
    a: "With the default period of 14, the first ADX value appears on the 28th consecutive closed candle. Because the calculation uses recursive smoothing, downloading more candles makes the result less dependent on the starting point."
  - q: "Why does ADX differ between charting applications?"
    a: "Applications can initialise Wilder's smoothing differently or start with different amounts of historical data. They may also include the current unfinished candle. This program uses closed candles and restarts the calculation after a missing candle."
  - q: "Can I get crypto ADX data without an API key?"
    a: "Yes. The program reads public candles and requires no exchange API key or wallet."
---

# Crypto ADX API in TypeScript for 10 Exchanges {#crypto-adx-api}

The average directional index (ADX) measures how strong a price trend is, whether prices are rising or falling. This Node.js program calculates ADX and the positive and negative directional indicators (+DI and -DI) from closed crypto candles using the [Siebly SDKs](https://siebly.io/).

## Install and run the crypto ADX program {#install}

Use Node.js 22.18 or newer, or Node.js 24 or newer.

```sh
mkdir crypto-adx-api
cd crypto-adx-api
npm init -y
npm pkg set type=module
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `crypto-adx-api.mts`, then run:

```sh
node crypto-adx-api.mts --asset BTC
```

The default report uses the latest 180 closed daily candles for the Hyperliquid BTC perpetual and a period of 14.

## Calculate ADX, +DI and -DI {#calculation}

For each candle after the first, the program calculates three values:

| Value | Calculation |
| --- | --- |
| True range | The largest of the current high minus the current low, the absolute difference between the current high and previous close, and the absolute difference between the current low and previous close |
| Positive directional movement (+DM) | The increase in the current high over the previous high, if that increase is positive and greater than the decrease in the current low; otherwise zero |
| Negative directional movement (-DM) | The decrease in the current low from the previous low, if that decrease is positive and greater than the increase in the current high; otherwise zero |

The program adds the first 14 values of each series. For every later candle, it applies Wilder's smoothing: subtract one fourteenth of the previous smoothed value and add the current value.

- `+DI = 100 × smoothed +DM / smoothed true range`
- `-DI = 100 × smoothed -DM / smoothed true range`
- `DX = 100 × absolute(+DI - -DI) / (+DI + -DI)`

The first ADX is the average of the first 14 DX values, on candle 28. Each subsequent ADX is `(previous ADX × 13 + current DX) / 14`. A division by zero produces zero, for example when successive candles all have the same price.

ADX alone does not show direction. If +DI is greater than -DI, the report marks the direction as `up`; if -DI is greater, it marks it as `down`. Equal values are `neutral`. The program marks ADX as `strong` when it is at least 25 and `weak` otherwise. Change the threshold with `--threshold`. The `change` column is the difference between the latest ADX and the previous candle's ADX.

Warm-up values are `null` in JSON and empty in CSV. If a candle is missing, the calculation starts again from the next available candle. The program omits the latest indicator values if that exchange's request failed or its latest closed candle is missing.

## Compare ADX across 10 exchanges {#exchanges}

```sh
node crypto-adx-api.mts --asset BTC --exchanges all
node crypto-adx-api.mts --asset ETH --exchanges hyperliquid,binance,okx,kraken --interval 4h
node crypto-adx-api.mts --asset BTC --end 2026-12-01 --period 20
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

Hyperliquid and HTX use perpetual contracts; the other exchanges use Spot markets. Coinbase 4-hour candles are built from hourly candles, and HTX daily candles from 4-hour candles. The JSON `summary` gives the median ADX for each asset and counts the exchanges reporting upward, downward and neutral directions. It uses only exchanges with a current value.

Kraken retains a limited number of recent candles, so older end dates or longer ranges may have missing data. Check `missing`, `stale` and `error` in the JSON report.

## Find crypto markets with a high ADX {#screen}

```sh
node crypto-adx-api.mts --asset BTC,ETH,SOL,XRP --exchanges hyperliquid --min-adx 25
node crypto-adx-api.mts --asset BTC,ETH --exchanges hyperliquid,binance --interval 1h --min-adx 30 --format json
```

Enter up to 10 base assets, with no more than 50 combinations of assets and exchanges in one report. JSON `matches` lists the matching markets in descending order of ADX. The table, HTML and `matches` output apply `--min-adx`; CSV and the full JSON `results` retain the other markets too. Tables and HTML still show exchanges with unavailable data so you can check their errors.

## Detect directional changes {#events}

The JSON `events` array records changes at the closing time of the candle, in UTC.

| Event | Meaning |
| --- | --- |
| `directional-up` | +DI rose above -DI after previously being below it |
| `directional-down` | -DI rose above +DI after previously being below it |
| `trend-strengthened` | ADX reached or crossed above the threshold from below |
| `trend-weakened` | ADX fell below the threshold |

A directional comparison that becomes exactly equal does not clear the previous direction. When the directional lines move away from equality, the program compares their direction with that previous value.

```sh
node crypto-adx-api.mts watch --asset BTC,ETH --exchanges hyperliquid,binance --interval 1h --poll 300
```

Watch mode prints the latest values when it first reads each market. It then prints only new events from subsequently closed candles as JSON lines. Leave out `--end` in watch mode.

## Export ADX charts and CSV {#export}

```sh
node crypto-adx-api.mts --asset BTC --exchanges all --out adx.html
node crypto-adx-api.mts --asset BTC,ETH --exchanges hyperliquid,binance --chart binance:ETH --out adx.svg
node crypto-adx-api.mts --asset BTC --exchanges all --out adx.csv
node crypto-adx-api.mts --asset ETH --out adx.json
```

Each chart shows price candles above a panel with ADX, +DI, -DI and a dashed threshold line. HTML includes a separate chart for every displayed market. CSV has one row per candle for each exchange and asset, plus a row for any market that returned no candles.

## Serve a local ADX API {#server}

```sh
node crypto-adx-api.mts serve --port 3000
```

Open `http://127.0.0.1:3000` to view the dashboard, or request data:

```sh
curl 'http://127.0.0.1:3000/api/adx?asset=ETH&interval=4h'
curl 'http://127.0.0.1:3000/api/adx?exchanges=hyperliquid,binance&format=csv'
curl -o adx.svg 'http://127.0.0.1:3000/api/adx?format=svg'
```

Query parameters override the startup options. The server listens on `127.0.0.1` and caches each report for 30 seconds.

## ADX API options {#options}

| Option | Default | Values |
| --- | --- | --- |
| `--asset` | `BTC` | Up to 10 comma-separated base assets |
| `--exchanges` | `hyperliquid` | Comma-separated exchange names, or `all` |
| `--interval` | `1d` | `1m`, `5m`, `15m`, `1h`, `4h`, `1d` |
| `--count` | `180` | Number of closed candles, from 5 to 1,000 and at least twice the period |
| `--period` | `14` | Integer from 2 to 100 |
| `--threshold` | `25` | ADX threshold from 1 to 100 |
| `--min-adx` | None | Minimum latest ADX for filtering, from 0 to 100 |
| `--end` | Current interval | Exclusive UTC end time, aligned to a closed candle |
| `--format` | `table` | `table`, `json`, `csv`, `svg` or `html` |
| `--out` | Terminal | File path with a `.json`, `.csv`, `.svg` or `.html` extension |
| `--chart` | First market | Exchange, or `exchange:asset`, for a single SVG chart |
| `--poll` | `60` | Seconds between checks in watch mode, from 10 to 3,600 |
| `--port` | `3000` | Local server port |

## Use the Hyperliquid API to calculate ADX {#sdk}

The default report calls `getCandles` from `@siebly/hyperliquid-api` with the coin, interval and time range. The [Hyperliquid API guide for TypeScript](/guides/hyperliquid-api-nodejs) explains how to use the same SDK for account data and orders. For JavaScript applications, see the [Hyperliquid JavaScript SDK guide](/guides/hyperliquid-javascript-sdk).

Set `--exchanges binance` to calculate ADX from Binance Spot candles, or read the [Binance API guide](https://docs.siebly.com/binance/guides/binance-api-nodejs.html) for Spot and Futures examples.

## Frequently asked questions {#faq}

### What does the ADX indicator measure?

The average directional index (ADX) measures the strength of a price trend on a scale from 0 to 100. A rising ADX can occur during either a rising or a falling market. Compare the positive and negative directional indicators to see which direction was stronger.

### How many candles are needed to calculate ADX?

With the default period of 14, the first ADX value appears on the 28th consecutive closed candle. Because the calculation uses recursive smoothing, downloading more candles makes the result less dependent on the starting point.

### Why does ADX differ between charting applications?

Applications can initialise Wilder's smoothing differently or start with different amounts of historical data. They may also include the current unfinished candle. This program uses closed candles and restarts the calculation after a missing candle.

### Can I get crypto ADX data without an API key?

Yes. The program reads public candles and requires no exchange API key or wallet.

## Complete crypto ADX API program {#complete-program}

<<< @/../examples/crypto-adx-api.ts

## Related crypto indicator guides {#next-steps}

- [Calculate crypto technical indicators](/guides/crypto-technical-indicators-api)
- [Draw crypto trend lines and detect breakouts](/guides/crypto-trend-lines-api)
- [Calculate crypto MACD](/guides/crypto-macd-api)
- [Measure crypto volatility](/guides/crypto-volatility-api)
- [Hyperliquid API and SDK](https://siebly.com/)
- [Calculate the crypto Ichimoku cloud](/guides/crypto-ichimoku-api)
