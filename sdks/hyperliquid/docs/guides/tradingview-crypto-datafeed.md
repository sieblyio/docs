---
title: "TradingView datafeed API for crypto in TypeScript: UDF server for 10 exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Build a TradingView UDF crypto datafeed in TypeScript. Serve symbols, search results and candlesticks from Hyperliquid, Binance, Bybit, OKX and six other exchanges."
---

# TradingView crypto datafeed in TypeScript {#tradingview-crypto-datafeed}

Serve cryptocurrency candlesticks to TradingView Advanced Charts with the [Siebly SDKs](https://siebly.com/). The [complete program](#complete-program) is a Universal Datafeed (UDF) server: a chart searches for symbols, resolves them and requests historical bars over HTTP. It reads public market data and needs no API key or wallet.

This guide supplies market data to charts embedded in your own application. To receive alerts sent by TradingView and turn them into orders, use the [TradingView webhook guide](/guides/tradingview-webhook).

## Crypto markets served by the datafeed {#exchanges}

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

## Install and start the TradingView UDF server {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the complete program as `tradingview-crypto-datafeed.mts` and run:

```sh
node tradingview-crypto-datafeed.mts serve --port 3000
```

Open `http://127.0.0.1:3000` to preview a candlestick chart without installing TradingView's library. The default assets are BTC, ETH, SOL, HYPE and XRP. Add other assets with `--assets BTC,ETH,DOGE`, and restrict the exchanges with `--exchanges hyperliquid,binance`. An asset must be listed on the selected exchange before that exchange can return its candles.

## Query TradingView UDF crypto endpoints {#endpoints}

```sh
curl http://127.0.0.1:3000/config
curl 'http://127.0.0.1:3000/search?query=BTC&limit=10'
curl 'http://127.0.0.1:3000/symbols?symbol=HYPERLIQUID:BTC'
curl 'http://127.0.0.1:3000/history?symbol=HYPERLIQUID:BTC&resolution=60&to=1796083200&countback=100'
curl 'http://127.0.0.1:3000/quotes?symbols=HYPERLIQUID:BTC,COINBASE:ETH'
curl http://127.0.0.1:3000/time
```

| Endpoint | Response |
| --- | --- |
| `/config` | Supported resolutions, exchanges and market types |
| `/search` | Matching symbols, with optional `exchange`, `type` and `limit` filters |
| `/symbols` | Market description, UTC time zone, continuous trading session and price format |
| `/history` | Parallel arrays `t`, `o`, `h`, `l`, `c` and `v` for time, prices and base volume |
| `/quotes` | The latest daily candle's price and its change from the previous daily close, for up to 20 symbols |
| `/time` | Current server time in Unix seconds |

Each endpoint is also available under the `/udf` prefix. All UDF timestamps are Unix seconds. On `/history`, `from` is inclusive and `to` is exclusive. If `countback` is present, the server ignores `from` and returns the requested number of bars before `to`.

## Supported TradingView chart resolutions {#resolutions}

| Resolution | Candle interval |
| --- | --- |
| `1`, `5`, `15` | 1, 5 or 15 minutes |
| `60`, `240` | 1 or 4 hours |
| `1D` or `D` | One day, starting at midnight UTC |
| `1W` or `W` | One week, starting on Monday at midnight UTC |

By default, the server includes the current, unfinished candle when the requested range reaches it. Add `--closed-only` to the server or command-line command to return only completed candles. Missing intervals are omitted. An aggregated interval is also omitted if any of its completed source candles are missing.

A history request can cover up to 1,000 bars, or up to 142 bars for weekly data. When `countback` encounters missing candles, the server makes up to two additional requests for earlier periods. If the requested range is empty, it responds with `{"s":"no_data"}` and, when it finds an earlier candle within a further 30 intervals or four weeks, a `nextTime` value. Server downloads are cached for 10 seconds.

## Connect TradingView Advanced Charts to the datafeed {#connect}

Start the server with the browser origin of your chart application:

```sh
node tradingview-crypto-datafeed.mts serve --port 3000 --origin http://localhost:5173 --pricescale 100
```

Repeat `--origin` to allow more than one browser origin. If you have access to TradingView Advanced Charts and have loaded its UDF adapter, create the chart with:

```js
const datafeed = new Datafeeds.UDFCompatibleDatafeed('http://127.0.0.1:3000', 10000);

new TradingView.widget({
  container: 'chart',
  locale: 'en',
  library_path: '/charting_library/',
  datafeed,
  symbol: 'HYPERLIQUID:BTC',
  interval: '60',
});
```

The adapter polls for updates every 10,000 milliseconds in this example. `--pricescale` controls displayed price precision: 100 displays two decimal places, and the default, 100000000, displays eight. It does not change the prices returned by the API.

The server listens only on `127.0.0.1`. To make it available to other computers, put it behind your own HTTPS server with appropriate access controls and request limits. The quoted prices from `/quotes` come from daily candles and do not include bid or ask prices.

## Download or export crypto chart data without a server {#export}

```sh
node tradingview-crypto-datafeed.mts symbols --exchanges hyperliquid
node tradingview-crypto-datafeed.mts history --symbol HYPERLIQUID:HYPE --resolution 1D --countback 30
node tradingview-crypto-datafeed.mts export --symbol BINANCE:ETH --resolution 1W --from 2026-11-02 --to 2026-12-01 --out exports/eth-weekly.csv
```

These commands use UTC. A symbol combines the exchange name and the asset, such as `HYPERLIQUID:BTC`; the exchange's market name, such as `BINANCE:BTCUSDT`, is also accepted after the exchange prefix.

## Frequently asked questions {#faq}

### Can this datafeed add a custom exchange to the TradingView website?

No. It supplies data to TradingView Advanced Charts embedded in your own application, or to another client that implements the UDF protocol.

### Does a TradingView crypto datafeed need API keys?

No, because this server uses public candles. If you add authenticated exchange API keys elsewhere in your application, grant the minimum permissions required and use a strict IP whitelist.

### Why does an older chart request return no data?

Available history depends on the exchange. Hyperliquid returns only its most recent 5,000 candles for each coin and interval, and Kraken Spot returns approximately its most recent 720 candles.

## Complete TradingView crypto datafeed program {#complete-program}

<<< @/../examples/tradingview-crypto-datafeed.ts

## Related TradingView and crypto chart guides {#next-steps}

- [Get and stream crypto OHLCV data](/guides/crypto-ohlcv-api)
- [TradingView API and MCP server](/guides/tradingview-api): read exchange candles and saved TradingView alerts from an AI assistant.
- [Receive TradingView webhook alerts](https://docs.siebly.com/hyperliquid/guides/tradingview-webhook.html)
- [Download historical crypto data](/guides/historical-crypto-data-api)
- [Explore Hyperliquid APIs](https://siebly.io/)
