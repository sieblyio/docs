---
title: "Crypto OHLCV API for live candlestick charts in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Build live crypto candlestick charts in TypeScript and Node.js with OHLCV and kline data from Hyperliquid, Binance and eight other exchanges. Resample candles, stream WebSocket updates and export CSV or JSON."
faq:
  - q: "What is a crypto OHLCV API?"
    a: "A crypto OHLCV API returns the open, high, low and close prices and the traded volume for each time interval. These records are also called candlesticks or klines. The Siebly SDKs read them from Hyperliquid and nine other exchanges."
  - q: "How do I get live crypto candlestick data?"
    a: "Load recent candles through REST, then subscribe to the exchange's candle WebSocket channel. Replace the stored candle with the same opening time whenever an update arrives, and add a new candle when the opening time changes."
  - q: "Is there a crypto kline API without an API key?"
    a: "Yes. The REST requests and WebSocket subscriptions in this guide use public market data and require no API key or wallet."
  - q: "How do I create a custom candlestick interval?"
    a: "Fetch a smaller interval and group the candles into larger UTC-aligned intervals. The chart program accepts a target such as --resample 30m with --interval 5m. Each group keeps the first open and last close, uses the highest high and lowest low, and adds up the volume."
  - q: "What timestamp does a crypto chart library need?"
    a: "TradingView Lightweight Charts uses Unix seconds, while Chart.js financial charts use Unix milliseconds. The chart program writes both formats to chart-candles.json and serves them from its local /candles endpoint."
  - q: "Where can I download historical crypto candles for specific dates?"
    a: "Use the historical crypto data API guide to download closed candles for a chosen date range. It also reports missing candles and includes a SQLite importer."
---

# Crypto OHLCV API for live candlestick charts in TypeScript

A crypto OHLCV API returns open, high, low, close and volume for each time interval. Binance calls these records klines, and many other exchanges call them candles. The open-source [Siebly SDKs](https://siebly.io/) fetch them without an API key. The chart server on this page loads recent candles from 10 exchanges, applies live WebSocket updates and serves a candlestick chart with volume bars.

## Get and stream Hyperliquid candlesticks {#hyperliquid}

Install Hyperliquid's SDK with `npm install @siebly/hyperliquid-api`. Save this example as `hyperliquid-ohlcv.mts` and run `node hyperliquid-ohlcv.mts` using Node.js 24 or later.

<<< @/../examples/hyperliquid-ohlcv.ts

The example prints three recent candles each for the 15-minute, 1-hour and 4-hour intervals, then streams one-minute BTC perpetual candles until 15 seconds have passed since startup. Hyperliquid returns prices and volume as strings, and `t` is the opening time in milliseconds. `toChartCandle()` converts the prices to numbers and the time to seconds.

The program subscribes before requesting the one-minute history and holds incoming updates until that request finishes. Every WebSocket message contains the current values of the whole candle, so storing it under its opening time replaces the previous version without adding its volume twice.

## Crypto candlestick data APIs for 10 exchanges {#exchanges}

| Exchange | SDK | BTC market | REST request | Live updates |
| --- | --- | --- | --- | --- |
| [Hyperliquid](https://docs.siebly.com/hyperliquid/guides/market-data.html) | [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) | `BTC` (perpetual) | `getCandles()` | `candle` |
| [Binance](https://docs.siebly.com/binance/guides/market-data.html) | [`binance`](https://www.npmjs.com/package/binance) | `BTCUSDT` (Spot) | `getKlines()` | `subscribeSpotKline()` |
| [Bybit](https://docs.siebly.com/bybit/guides/market-data.html) | [`bybit-api`](https://www.npmjs.com/package/bybit-api) | `BTCUSDT` (Spot) | `getKline()` | `kline.{interval}.{symbol}` |
| [OKX](https://docs.siebly.com/okx/) | [`okx-api`](https://www.npmjs.com/package/okx-api) | `BTC-USDT` (Spot) | `getHistoricCandles()` | `candle{interval}` |
| [Bitget](https://docs.siebly.com/bitget/) | [`bitget-api`](https://www.npmjs.com/package/bitget-api) | `BTCUSDT` (Spot) | `getSpotCandles()`, `getSpotHistoricCandles()` | `kline` |
| [KuCoin](https://docs.siebly.com/kucoin/) | [`kucoin-api`](https://www.npmjs.com/package/kucoin-api) | `BTC-USDT` (Spot) | `getKlines()` | `/market/candles` |
| [Gate.io](https://docs.siebly.com/gateio/) | [`gateio-api`](https://www.npmjs.com/package/gateio-api) | `BTC_USDT` (Spot) | `getSpotCandles()` | `spot.candlesticks` |
| [Coinbase](https://docs.siebly.com/coinbase/) | [`coinbase-api`](https://www.npmjs.com/package/coinbase-api) | `BTC-USD` (Spot) | `getPublicProductCandles()` | `candles` for 5-minute candles; REST refresh otherwise |
| [Kraken](https://docs.siebly.com/kraken/) | [`@siebly/kraken-api`](https://www.npmjs.com/package/@siebly/kraken-api) | `BTCUSD` (Spot) | `getCandles()` | `ohlc` |
| [HTX](https://docs.siebly.com/htx/) | [`@siebly/htx-api`](https://www.npmjs.com/package/@siebly/htx-api) | `BTC-USDT` (perpetual) | `getLinearSwapKlines()` | `market.{contract}.kline.{period}` |

Each candle is converted to one object with `exchange`, `symbol`, `intervalMinutes`, `timestamp`, `open`, `high`, `low`, `close` and `volume`, plus flags for closed and complete candles. `timestamp` is the opening time in Unix milliseconds. Volume is in the base asset. Gate.io sends quote-currency volume separately from base-currency volume, and KuCoin orders its candle fields differently from most other exchanges; the program accounts for both.

## Run the live crypto candlestick chart {#chart}

Create a project and install all 10 SDKs:

```sh
mkdir crypto-ohlcv
cd crypto-ohlcv
npm init -y
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the following program as `crypto-ohlcv.mts`:

<<< @/../examples/crypto-ohlcv.ts

Start the server and open `http://127.0.0.1:8080` to view the chart:

```sh
node crypto-ohlcv.mts --serve
```

The browser page draws the chart as SVG and needs no additional packages. Use the exchange selector to switch markets. The most recent candle is drawn more lightly until its interval ends. The server listens only on `127.0.0.1`.

Press Ctrl+C to stop the server and save the latest candles. Other ways to run the program:

```sh
node crypto-ohlcv.mts
node crypto-ohlcv.mts --asset ETH --interval 1m --live --seconds 30
node crypto-ohlcv.mts --asset SOL --exchanges hyperliquid,binance,kraken --interval 1h --resample 12h --count 40 --serve --port 8081
```

| Option | Default | Values |
| --- | --- | --- |
| `--asset` | `BTC` | Asset ticker, such as `BTC`, `ETH` or `SOL` |
| `--interval` | `5m` | `1m`, `5m`, `15m`, `1h`, `4h` or `1d` |
| `--resample` | Same as `--interval` | Larger chart interval, such as `30m`, `2h` or `12h` |
| `--count` | `120` | Number of chart intervals, including the current one |
| `--exchanges` | All 10 | `hyperliquid`, `binance`, `bybit`, `okx`, `bitget`, `kucoin`, `gateio`, `coinbase`, `kraken`, `htx` |
| `--live` | Off | Stream updates and print them to the terminal |
| `--serve` | Off | Stream updates and serve the browser chart |
| `--seconds` | `30` with `--live` | Streaming duration. With `--serve`, the default is to run until stopped; `0` also runs until stopped. |
| `--port` | `8080` | Local HTTP port |
| `--csv`, `--json` | `chart-candles.csv`, `chart-candles.json` | Output file paths |

## Load longer chart ranges with pagination {#pagination}

The program divides the requested range into windows that fit each exchange's response limit. Each Bitget request covers up to 200 source candles and each Coinbase request up to 300. The following command builds 20 fifteen-minute candles from 300 one-minute candles, so Bitget needs two requests. Requests for each exchange run in sequence.

```sh
node crypto-ohlcv.mts --interval 1m --resample 15m --count 20 --serve
```

Each exchange can request up to 5,000 source candles for one chart. Hyperliquid retains only the most recent 5,000 candles per coin and interval, and Kraken Spot returns approximately its most recent 720. Intervals without data remain empty. To download a fixed date range or keep a database of older candles, use the [historical crypto data API guide](/guides/historical-crypto-data-api).

## Resample crypto candles into custom intervals {#resample}

Set `--resample` to a whole multiple of `--interval` that divides one UTC day evenly, for example `10m`, `30m`, `2h`, `6h` or `12h`. The target cannot exceed one day. Each day, the first group starts at 00:00 UTC.

Every chart update recalculates the displayed candles from the stored source data. Coinbase 4-hour charts use hourly source candles. Bitget and HTX daily charts use 4-hour source candles, with each day starting at midnight UTC.

`closed` becomes `true` when the interval has ended. `complete` is `true` only when the interval has ended and every source candle is present. Coinbase and other exchanges can omit an interval in which no trades occurred.

## Apply live updates and recover from disconnections {#live}

During streaming, the chart keeps a rolling window of the requested number of intervals. Once a minute, it also requests the latest source candles through REST to recover updates missed during a disconnection. If an earlier request failed, this refresh requests the whole retained range.

The Binance subscription uses the SDK's `main3` connection, which provides public Spot market data only. Coinbase's WebSocket candles channel publishes five-minute candles, so for other Coinbase intervals the program refreshes that exchange through REST every 30 seconds.

## Export chart data to CSV and JSON {#export}

Running the program without `--live` or `--serve` saves both files as soon as the initial data is loaded. In streaming modes, the files are saved when the program stops. Set different file names to avoid overwriting a previous export:

```sh
node crypto-ohlcv.mts --interval 4h --count 60 --csv btc-4h.csv --json btc-4h.json
```

The CSV file has these columns:

```csv
exchange,symbol,interval_minutes,open_time_utc,timestamp,open,high,low,close,volume,closed,complete
```

The JSON file contains one result per exchange. If a request failed, the result includes an `error` field and the program exits with status 2 after saving the available data.

## Send crypto candles to a chart library {#libraries}

While the server is running, read `http://127.0.0.1:8080/candles` for a JSON snapshot or subscribe to `http://127.0.0.1:8080/events` for Server-Sent Events containing the normalised candles.

| JSON field | Chart library | Format |
| --- | --- | --- |
| `lightweight` | TradingView Lightweight Charts | `{ time, open, high, low, close }`, with `time` in Unix seconds |
| `volume` | Lightweight Charts histogram | `{ time, value, color }` |
| `chartjs` | Chart.js with a financial chart plugin | `{ x, o, h, l, c }`, with `x` in Unix milliseconds |
| `echarts` | Apache ECharts | Category `times` and `values` arrays ordered as `[open, close, low, high]` |

This browser module creates a Lightweight Charts version 5 chart from the local server:

```js
import { createChart, CandlestickSeries } from 'lightweight-charts';

const response = await fetch('http://127.0.0.1:8080/candles');
const data = await response.json();
const result = data.results[0];

const chart = createChart(document.getElementById('chart'), { width: 900, height: 450 });
const series = chart.addSeries(CandlestickSeries);
series.setData(result.lightweight);

const events = new EventSource('http://127.0.0.1:8080/events');
events.addEventListener('message', (event) => {
  const update = JSON.parse(event.data).results.find(
    (item) => item.exchange === result.exchange,
  );
  if (update) {
    series.setData(
      update.candles.map((c) => ({
        time: Math.floor(c.timestamp / 1000),
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
      })),
    );
  }
});
```

The server allows browser applications on other origins to read these two public data endpoints. The saved JSON file contains the same arrays.

## Frequently asked questions

### What is a crypto OHLCV API?

A crypto OHLCV API returns the open, high, low and close prices and the traded volume for each time interval. These records are also called candlesticks or klines. The Siebly SDKs read them from Hyperliquid and nine other exchanges.

### How do I get live crypto candlestick data?

Load recent candles through REST, then subscribe to the exchange's candle WebSocket channel. Replace the stored candle with the same opening time whenever an update arrives, and add a new candle when the opening time changes.

### Is there a crypto kline API without an API key?

Yes. The REST requests and WebSocket subscriptions in this guide use public market data and require no API key or wallet.

### How do I create a custom candlestick interval?

Fetch a smaller interval and group the candles into larger UTC-aligned intervals. The chart program accepts a target such as --resample 30m with --interval 5m. Each group keeps the first open and last close, uses the highest high and lowest low, and adds up the volume.

### What timestamp does a crypto chart library need?

TradingView Lightweight Charts uses Unix seconds, while Chart.js financial charts use Unix milliseconds. The chart program writes both formats to chart-candles.json and serves them from its local /candles endpoint.

### Where can I download historical crypto candles for specific dates?

Use the historical crypto data API guide to download closed candles for a chosen date range. It also reports missing candles and includes a SQLite importer.

## Related crypto chart data guides

- [Read and record crypto trades and tick data](/guides/crypto-trades-api).
- [Download historical crypto data and export OHLCV candles](/guides/historical-crypto-data-api).
- [Stream live crypto prices with WebSocket](/guides/crypto-websocket-api).
- [Read crypto prices from 10 exchanges](/guides/crypto-price-api).
- [Read crypto order books and market depth](/guides/crypto-order-book-api).
- [TradingView webhooks with Hyperliquid](/guides/tradingview-webhook).
- [Hyperliquid SDK on Siebly.com](https://siebly.com/sdk/hyperliquid/).
- [Binance API documentation](https://docs.siebly.com/binance/guides/market-data.html).

## SDK documentation for each exchange

Browse [all cross-exchange guides by task](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html#cross-exchange-guides).

| Exchange | SDK documentation | Exchange-specific API guide |
| --- | --- | --- |
| Hyperliquid | [Hyperliquid TypeScript SDK](/) | [Hyperliquid API in Node.js](/guides/hyperliquid-api-nodejs) |
| Binance | [Binance TypeScript SDK](https://docs.siebly.com/binance/) | [Binance API in Node.js](https://docs.siebly.com/binance/guides/binance-api-nodejs.html) |
| Bybit | [Bybit TypeScript SDK](https://docs.siebly.com/bybit/) | [Bybit API in Node.js](https://docs.siebly.com/bybit/guides/bybit-api-nodejs.html) |
| OKX | [OKX TypeScript SDK](https://docs.siebly.com/okx/) | [OKX API in Node.js](https://docs.siebly.com/okx/guides/okx-api-nodejs.html) |
| Bitget | [Bitget TypeScript SDK](https://docs.siebly.com/bitget/) | [Bitget API in Node.js](https://docs.siebly.com/bitget/guides/bitget-api-nodejs.html) |
| KuCoin | [KuCoin TypeScript SDK](https://docs.siebly.com/kucoin/) | [KuCoin API in Node.js](https://docs.siebly.com/kucoin/guides/kucoin-api-nodejs.html) |
| Gate.io | [Gate.io TypeScript SDK](https://docs.siebly.com/gateio/) | [Gate.io API in Node.js](https://docs.siebly.com/gateio/guides/gateio-api-nodejs.html) |
| Coinbase | [Coinbase TypeScript SDK](https://docs.siebly.com/coinbase/) | [Coinbase API in Node.js](https://docs.siebly.com/coinbase/guides/coinbase-api-nodejs.html) |
| Kraken | [Kraken TypeScript SDK](https://docs.siebly.com/kraken/) | [Kraken API in Node.js](https://docs.siebly.com/kraken/guides/kraken-api-nodejs.html) |
| HTX | [HTX TypeScript SDK](https://docs.siebly.com/htx/) | [HTX API in Node.js](https://docs.siebly.com/htx/guides/htx-api-nodejs.html) |

## Crypto chart API for 10 exchanges {#crypto-chart-api}

To create candlestick, line, Heikin Ashi and comparison charts across Hyperliquid and nine other exchanges, see the [crypto chart API guide](/guides/crypto-chart-api).
