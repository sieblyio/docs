---
title: "Binance Chart API in TypeScript: Candlestick Charts and Indicators"
titleTemplate: ":title | Siebly Docs"
description: "Build Binance candlestick charts in TypeScript with binance. Save charts as HTML or SVG, add volume, moving averages, Bollinger Bands and RSI, and serve a self-refreshing chart."
faq:
  - q: "Does Binance have an API for candlestick charts?"
    a: "Yes. The binance SDK reads public Binance Spot candles with MainClient.getKlines(). This program turns those candles into HTML, SVG, CSV or JSON charts and data."
  - q: "Does the Binance chart API need an API key?"
    a: "No. This program reads public Binance market data without an API key. It does not access an account or place orders."
  - q: "How do I save a Binance price chart?"
    a: "Run the save command with --out and a filename ending in .html, .svg, .csv or .json. The HTML file contains the complete chart and opens offline."
  - q: "Can I send Binance chart data to a charting library?"
    a: "Yes. Start the server and read /api/library. It returns chronological candles with time in Unix seconds and numeric open, high, low and close values."
---

# Binance Chart API in TypeScript: Candlestick Charts and Indicators

Build Binance candlestick charts with [binance](https://www.npmjs.com/package/binance), the [Siebly](https://siebly.io/) Binance TypeScript SDK. The program reads public Spot candles and draws a price chart with volume, a 20-period moving average, Bollinger Bands and RSI. It creates SVG directly, so you do not need a charting library.

## Install the Binance TypeScript SDK {#install}

Use Node.js 24 or later.

```sh
npm install binance
```

Save the [complete program](#complete-program) as `binance-chart-api.mts` and create your first chart:

```sh
node binance-chart-api.mts save
node binance-chart-api.mts save --asset ETH --interval 1d --count 90 --out charts/eth.svg
```

With no options, the program saves the latest 120 hourly candles for `BTCUSDT` to `binance-btc-chart.html`. Pass a base asset with `--asset`; the program adds the USDT quote. Use `--count` for 20 to 500 candles. Supported intervals are 1m, 5m, 15m, 1h, 4h and 1d.

## Get Binance candle data for charts {#data}

The program calls `MainClient.getKlines()` to read public Binance Spot candles. When the requested range needs several pages, it downloads successive time windows and combines them.

Binance returns the opening time in milliseconds. The program filters each response to the requested window and removes duplicate timestamps.

The current candle is included when the exchange returns it. It is drawn with a lighter colour, and exported rows mark it with `closed: false`.

## Run a live Binance candlestick chart {#serve}

```sh
node binance-chart-api.mts serve --asset BTC --interval 5m --refresh 15 --port 3000
```

Open `http://127.0.0.1:3000/`. The page reloads every 15 seconds by default. Set `--refresh` to between 5 and 3600 seconds. The server shares cached candles between requests and listens only on `127.0.0.1`. Stop it with Ctrl+C.

Hover over a candle to see its UTC time, open, high, low, close and volume. Prices are in USDT.

## Binance chart indicators and Heikin Ashi {#indicators}

| Chart element | Calculation |
| --- | --- |
| SMA 20 | Average closing price of the latest 20 candles |
| Bollinger Bands | SMA 20 plus or minus two population standard deviations |
| RSI 14 | Wilder's relative strength index, starting after 14 price changes |
| Volume | Volume reported for each candle |

Indicators use the original candle prices. The first candles in the selected range do not have indicator values until enough data is available. Request more candles if you want indicators across a longer period; RSI can differ slightly from another chart that uses a longer history.

To draw smoothed candles, choose Heikin Ashi:

```sh
node binance-chart-api.mts save --style heikin-ashi --out charts/btc-heikin-ashi.html
```

For each Heikin Ashi candle, the close is the average of the original open, high, low and close. Its open is the average of the previous Heikin Ashi open and close. The summary above the chart still uses the original prices.

## Export Binance charts to HTML, SVG, CSV or JSON {#export}

```sh
node binance-chart-api.mts save --out charts/btc.html
node binance-chart-api.mts save --out charts/btc.svg
node binance-chart-api.mts save --out charts/btc.csv
node binance-chart-api.mts save --out charts/btc.json
```

The file extension selects the format. HTML and SVG files contain the complete drawing. CSV contains UTC timestamps, prices, volume and indicator values; indicators that are not yet available are empty. JSON contains the same candle data and a summary of the displayed range, including the number of missing intervals between returned candles.

## Connect Binance candles to a charting library {#library}

While the server is running, read one of these endpoints:

| Endpoint | Response |
| --- | --- |
| `/` | Self-refreshing HTML chart |
| `/chart.svg` | SVG chart |
| `/chart.csv` | CSV candle data and indicators |
| `/api/candles` | JSON candles, indicators and summary, with timestamps in milliseconds |
| `/api/library` | Chronological candles for a charting library, with `time` in Unix seconds |

For example, load the chart library format into another Node.js program:

```js
const response = await fetch('http://127.0.0.1:3000/api/library');
if (!response.ok) throw new Error('Chart data request failed');
const candles = await response.json();
console.log(candles.at(-1));
// { time: ..., open: ..., high: ..., low: ..., close: ... }
```

## Frequently asked questions {#faq}

### Does Binance have an API for candlestick charts?

Yes. The `binance` SDK reads public Binance Spot candles with `MainClient.getKlines()`. This program turns those candles into HTML, SVG, CSV or JSON charts and data.

### Does the Binance chart API need an API key?

No. This program reads public Binance market data without an API key. It does not access an account or place orders.

### How do I save a Binance price chart?

Run the save command with `--out` and a filename ending in `.html`, `.svg`, `.csv` or `.json`. The HTML file contains the complete chart and opens offline.

### Can I send Binance chart data to a charting library?

Yes. Start the server and read `/api/library`. It returns chronological candles with `time` in Unix seconds and numeric open, high, low and close values.

## Complete Binance chart program {#complete-program}

<<< @/../examples/binance-chart-api.ts

## Related Binance chart guides {#related}

- [Binance historical data API](/guides/binance-historical-data-api): download and update longer candle histories.
- [Binance technical indicators API](/guides/binance-technical-indicators-api): calculate and monitor more indicators.
- [Crypto OHLCV API for 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-ohlcv-api.html): read and stream candles across exchanges.
- [Hyperliquid chart API](https://docs.siebly.com/hyperliquid/guides/hyperliquid-chart-api.html): build live Hyperliquid charts.
- [Crypto chart patterns API](https://docs.siebly.com/hyperliquid/guides/crypto-chart-patterns-api.html): detect triangles, wedges, flags and double tops across 10 exchanges.

## Binance React dashboard {#binance-react}

To build a reusable React dashboard with a saved watchlist, see the [Binance React API guide](/guides/binance-react).
