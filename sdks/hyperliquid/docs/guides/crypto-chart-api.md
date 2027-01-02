---
title: "Crypto chart API in TypeScript: candlestick charts for 10 exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Build a crypto chart API in TypeScript and Node.js. Create candlestick, line and Heikin Ashi charts for Hyperliquid, Binance and eight other exchanges, with volume and indicators."
faq:
  - q: "Is there a crypto chart API that works without an API key?"
    a: "Yes. This program creates charts from public candlestick data on Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. No exchange API key is required."
  - q: "How do I compare cryptocurrencies with different prices on one chart?"
    a: "Use the comparison chart. It converts each series to a percentage change from a common starting candle, so you can compare different assets and exchanges on the same axis."
  - q: "Can I embed the generated crypto charts in a website?"
    a: "Yes. Export an SVG image or a standalone HTML page. The SVG files do not need an external charting library."
  - q: "Does the chart include the current unfinished candle?"
    a: "No. It only displays completed candles. The local dashboard reloads every 60 seconds and shows new candles after their intervals close."
---

# Crypto chart API in TypeScript for 10 exchanges {#crypto-chart-api}

A **crypto chart API** supplies the market data needed to draw cryptocurrency prices and trading volume. This guide builds a Node.js program with the [Siebly](https://siebly.io/) SDKs that generates SVG and HTML charts and serves them through a local dashboard and REST API.

The program places charts from ten exchanges on one page and can compare several cryptocurrencies by percentage change. For streaming charts on a single exchange, see the [Hyperliquid chart API](/guides/hyperliquid-chart-api).

## Supported crypto exchanges and SDKs {#exchanges}

| Exchange | SDK package | Value for exchanges | Bitcoin market | Quote currency |
| --- | --- | --- | --- | --- |
| Hyperliquid | `@siebly/hyperliquid-api` | `hyperliquid` | `BTC` (perpetual) | USDC |
| Binance | `binance` | `binance` | `BTCUSDT` (Spot) | USDT |
| Bybit | `bybit-api` | `bybit` | `BTCUSDT` (Spot) | USDT |
| OKX | `okx-api` | `okx` | `BTC-USDT` (Spot) | USDT |
| Bitget | `bitget-api` | `bitget` | `BTCUSDT` (Spot) | USDT |
| KuCoin | `kucoin-api` | `kucoin` | `BTC-USDT` (Spot) | USDT |
| Gate.io | `gateio-api` | `gateio` | `BTC_USDT` (Spot) | USDT |
| Coinbase | `coinbase-api` | `coinbase` | `BTC-USD` (Spot) | USD |
| Kraken | `@siebly/kraken-api` | `kraken` | `BTCUSD` (Spot) | USD |
| HTX | `@siebly/htx-api` | `htx` | `BTC-USDT` (perpetual) | USDT |

## Install and create crypto candlestick charts {#install}

Use Node.js 24 or later and install the SDKs:

```sh
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `crypto-chart-api.mts`.

```sh
node crypto-chart-api.mts chart --asset BTC --out btc-charts.html
node crypto-chart-api.mts chart --asset ETH --exchanges hyperliquid --interval 15m --lookback 96 --format svg --out eth-chart.svg
node crypto-chart-api.mts chart --asset ETH --testnet --out hyperliquid-testnet.html
```

Open the HTML or SVG file in a browser. The default command reads all ten exchanges and draws the last 48 completed hourly candles. Each exchange has its own chart, with price above and trading volume below. Hover over a candle to see its UTC time, open, high, low, close and volume. Add `--testnet` to use Hyperliquid Testnet.

## Create line, Heikin Ashi and comparison charts {#types}

```sh
node crypto-chart-api.mts chart --asset BTC --type line --exchanges hyperliquid,binance --out btc-line.html
node crypto-chart-api.mts chart --asset BTC --type heikin --exchanges hyperliquid --theme dark --out btc-heikin.html
node crypto-chart-api.mts chart --assets BTC,ETH,SOL --type compare --exchanges hyperliquid,binance --out comparison.html
```

| Type | Description |
| --- | --- |
| `candle` | Standard candlestick chart using the original open, high, low and close prices |
| `line` | Line chart of closing prices |
| `heikin` | Smoothed candles calculated from the original prices |
| `compare` | Percentage changes for up to four assets across the selected exchanges, drawn on one chart |

<<< @/../examples/crypto-chart-api.ts#transform

The Heikin Ashi closing price is the average of the candle's open, high, low and close. Its opening price is the midpoint of the previous Heikin Ashi candle's open and close. Each comparison line starts at the first time for which every series with available data has a candle. The change is measured from that candle's opening price. Comparison charts do not convert quote currencies.

## Add moving averages, Bollinger Bands and a logarithmic scale {#indicators}

```sh
node crypto-chart-api.mts chart --asset SOL --exchanges hyperliquid,coinbase --interval 4h --lookback 120 --period 20 --scale log --out sol-chart.html
```

Price charts include a simple moving average and Bollinger Bands, which are two standard deviations above and below that average. The program downloads earlier candles so that the indicators are available from the beginning of the chart. Indicators for Heikin Ashi charts use the transformed prices.

If a candle is missing, the program leaves a gap in the line and restarts the indicators. It does not fill missing intervals with estimated prices.

| Option | Default | Description |
| --- | --- | --- |
| `asset` | `BTC` | One asset symbol, such as `BTC` or `ETH` |
| `assets` | `BTC` | Up to four comma-separated asset symbols; use instead of `asset` |
| `exchanges` | All ten | Comma-separated exchange values from the table above, or `all` |
| `type` | `candle` | `candle`, `line`, `heikin` or `compare` |
| `interval` | `1h` | `1m`, `5m`, `15m`, `1h`, `4h` or `1d` |
| `lookback` | `48` | Number of completed candles to display, from 2 to 300 |
| `period` | `20` | Number of candles used for the moving average and Bollinger Bands, from 2 to 100 |
| `scale` | `linear` | `linear` or `log` for price charts; comparison charts always use a linear percentage scale |
| `theme` | `light` | `light` or `dark` |

Hyperliquid and HTX use perpetual markets; the other adapters use Spot markets. Quote currencies and volume conventions differ between exchanges, so each price chart has its own axes and labels.

## Save data and export chart files {#exports}

```sh
node crypto-chart-api.mts save --assets BTC,ETH --out crypto-data.json
node crypto-chart-api.mts chart --input crypto-data.json --type compare --out crypto-comparison.html
node crypto-chart-api.mts chart --input crypto-data.json --exchanges hyperliquid --format svg --out hyperliquid.svg
node crypto-chart-api.mts chart --input crypto-data.json --format csv --out crypto-chart.csv
node crypto-chart-api.mts chart --input crypto-data.json --format json --out crypto-chart.json
```

A saved dataset lets you change the chart type, scale and theme without downloading the data again. The program does not save a dataset if a selected exchange returns an error or missing candles. It also refuses to overwrite an existing output file.

CSV files contain the original OHLCV values followed by the indicators displayed on the selected chart. JSON files also contain the displayed points and a summary for each series. If a live chart has missing data, the program still writes the available results and exits with status 2.

## Serve a live crypto chart dashboard and REST API {#api}

```sh
node crypto-chart-api.mts serve --port 8787 --exchanges hyperliquid,binance
```

Open `http://127.0.0.1:8787` in your browser. Use the form to change the assets, exchanges and chart settings. The dashboard reloads every 60 seconds and provides links to SVG, CSV and JSON.

```sh
curl 'http://127.0.0.1:8787/v1/chart.json?asset=BTC&exchanges=hyperliquid&interval=1h&lookback=24'
curl 'http://127.0.0.1:8787/v1/chart.svg?assets=BTC,ETH&exchanges=hyperliquid,binance&type=compare' -o comparison.svg
curl 'http://127.0.0.1:8787/v1/chart.csv?asset=ETH&exchanges=coinbase'
```

These endpoints accept the options listed above. Options supplied when starting the server become defaults. The server listens only on `127.0.0.1`, accepts up to four different concurrent data requests and caches data for 30 seconds. Identical concurrent requests share one download. `/health` returns the service status.

## Frequently asked questions {#faq}

### Is there a crypto chart API that works without an API key?

Yes. This program creates charts from public candlestick data on Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. No exchange API key is required.

### How do I compare cryptocurrencies with different prices on one chart?

Use the comparison chart. It converts each series to a percentage change from a common starting candle, so you can compare different assets and exchanges on the same axis.

### Can I embed the generated crypto charts in a website?

Yes. Export an SVG image or a standalone HTML page. The SVG files do not need an external charting library.

### Does the chart include the current unfinished candle?

No. It only displays completed candles. The local dashboard reloads every 60 seconds and shows new candles after their intervals close.

## Complete crypto chart API program {#complete-program}

<<< @/../examples/crypto-chart-api.ts

## Related crypto chart guides {#related}

- [Crypto dashboard for 10 exchanges](/guides/crypto-dashboard): view prices, charts, order books and live Hyperliquid trades.
- [Hyperliquid chart API](/guides/hyperliquid-chart-api): stream live Hyperliquid candlestick charts.
- [Crypto OHLCV API](/guides/crypto-ohlcv-api): retrieve and aggregate candlestick data.
- [Crypto heatmap API](/guides/crypto-heatmap-api): visualise volume and price changes across markets.
- [TradingView crypto datafeed](/guides/tradingview-crypto-datafeed): supply market data to TradingView charts.
- [Crypto chart patterns API](/guides/crypto-chart-patterns-api): detect and draw triangles, wedges, flags and double tops.
- [Siebly crypto exchange SDKs](https://siebly.com/): find the SDK for each exchange.
- [Crypto exchange API in TypeScript](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html): browse guides for all supported exchanges.
