---
title: "Hyperliquid chart API in TypeScript: live candlestick charts and indicators"
titleTemplate: ":title | Siebly Docs"
description: "Build live Hyperliquid candlestick charts in TypeScript with @siebly/hyperliquid-api. Chart perpetual, Spot and HIP-3 markets with volume, moving averages, Bollinger Bands and RSI."
faq:
  - q: "Does Hyperliquid have an API for candlestick charts?"
    a: "Yes. The @siebly/hyperliquid-api SDK loads historical candles with RestClient.getCandles() and streams live candles with a candle WebSocket subscription."
  - q: "Can I chart Hyperliquid Spot and HIP-3 markets?"
    a: "Yes. Pass a Spot pair such as HYPE/USDC or a HIP-3 market with its DEX prefix, such as xyz:XYZ100."
  - q: "Do I need a Hyperliquid API wallet to create a chart?"
    a: "No. The chart reads public market data and needs no wallet or private key."
  - q: "How can I save a Hyperliquid chart?"
    a: "Use --out to save HTML, CSV or JSON, or download HTML or CSV from the running chart server."
---

# Hyperliquid chart API in TypeScript: live candlestick charts and indicators

Build live Hyperliquid candlestick charts with [@siebly/hyperliquid-api](https://www.npmjs.com/package/@siebly/hyperliquid-api), the [Siebly](https://siebly.io/) Hyperliquid TypeScript SDK. The program loads candles over REST, updates them through WebSocket and draws the charts as SVG. No additional chart library is required.

## Run a live Hyperliquid candlestick chart {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/hyperliquid-api
```

Save the [complete program](#complete-program) as `hyperliquid-chart-api.mts`, then run:

```sh
node hyperliquid-chart-api.mts --market BTC,ETH,HYPE/USDC --interval 15m --limit 200
```

Open http://127.0.0.1:8787/ to see the charts. The server listens only on your local computer. Hover over a candle to see its UTC time, open, high, low, close and volume. Press Ctrl+C to stop the server and close the WebSocket connection.

Choose up to eight markets separated by commas. Intervals are `1m`, `5m`, `15m`, `30m`, `1h`, `4h` and `1d`. `--limit` sets the number of displayed candles, from 20 to 1,000.

## Chart Hyperliquid perpetuals, Spot and HIP-3 markets {#markets}

```sh
node hyperliquid-chart-api.mts --market BTC,SOL --interval 1h
node hyperliquid-chart-api.mts --market HYPE/USDC --interval 5m
node hyperliquid-chart-api.mts --market xyz:XYZ100 --interval 4h
node hyperliquid-chart-api.mts --market BTC --interval 1d --testnet
```

The program looks up each market before loading candles. For a Spot pair, it converts the readable pair name into the identifier used by Hyperliquid, such as `@107`. For HIP-3, include the DEX prefix. HIP-3 markets differ between mainnet and testnet. Add `--testnet` to use Hyperliquid Testnet.

## Add Hyperliquid technical indicators and Heikin Ashi candles {#indicators}

Each chart shows:

- Candlesticks and trading volume.
- A 20 period and a 50 period simple moving average (SMA). The JSON and CSV exports also include the 20 period exponential moving average (EMA).
- Bollinger Bands, calculated as the 20 period SMA plus and minus two standard deviations.
- The 14 period relative strength index (RSI), using Wilder's smoothing.

Indicators use closing prices from the original candles. Add `--heikin` to draw Heikin Ashi candles, which smooth price changes by averaging candle values:

```sh
node hyperliquid-chart-api.mts --market BTC --interval 1h --heikin
```

The program loads up to 100 earlier candles, within a maximum request of 1,500 candles, so that indicators are available at the beginning of the chart.

## How live Hyperliquid candle updates work {#live}

The program subscribes to the `candle` channel and then calls `getCandles()`. Updates received while the initial request is running are buffered and applied afterwards. Hyperliquid sends the whole current candle in each update, so the program replaces the candle with the same opening time instead of adding its volume again.

When the WebSocket reconnects, the program reloads candles over REST to recover any updates missed during the disconnection. The browser receives changes through Server-Sent Events at most once per second.

## Export Hyperliquid charts and indicators {#export}

```sh
node hyperliquid-chart-api.mts --market BTC,ETH --interval 1h --out hyperliquid-chart.html
node hyperliquid-chart-api.mts --market HYPE/USDC --interval 15m --out hyperliquid-chart.csv
node hyperliquid-chart-api.mts --market BTC --interval 1d --out hyperliquid-chart.json
```

With `--out`, the program saves one snapshot and exits. The HTML file works offline. Existing files are not overwritten. A snapshot can include the current, unfinished candle.

While the server is running, read `/api/candles` for JSON or download `/export.csv` and `/export.html`. To download longer histories for storage, see the [Hyperliquid historical data API](/guides/hyperliquid-historical-data-api).

## Frequently asked questions {#faq}

### Does Hyperliquid have an API for candlestick charts?

Yes. The @siebly/hyperliquid-api SDK loads historical candles with RestClient.getCandles() and streams live candles with a candle WebSocket subscription.

### Can I chart Hyperliquid Spot and HIP-3 markets?

Yes. Pass a Spot pair such as HYPE/USDC or a HIP-3 market with its DEX prefix, such as xyz:XYZ100.

### Do I need a Hyperliquid API wallet to create a chart?

No. The chart reads public market data and needs no wallet or private key.

### How can I save a Hyperliquid chart?

Use --out to save HTML, CSV or JSON, or download HTML or CSV from the running chart server.

## Complete Hyperliquid chart program {#complete-program}

<<< @/../examples/hyperliquid-chart-api.ts

## Related Hyperliquid chart guides {#related}

- [Hyperliquid Price API](/guides/hyperliquid-price-api)
- [Hyperliquid historical data API](/guides/hyperliquid-historical-data-api)
- [Hyperliquid WebSocket API](/guides/websockets)
- [Crypto OHLCV API for 10 exchanges](/guides/crypto-ohlcv-api)
- [TradingView datafeed API](https://docs.siebly.com/hyperliquid/guides/tradingview-crypto-datafeed.html)
- [Hyperliquid SDK on Siebly.com](https://siebly.com/sdk/hyperliquid/)

## Hyperliquid Technical Indicators API guide {#hyperliquid-technical-indicators-api}

See the [Hyperliquid Technical Indicators API guide](/guides/hyperliquid-technical-indicators-api).

## Hyperliquid Candlestick Patterns API guide {#hyperliquid-candlestick-patterns-api}

To detect candlestick patterns and find support and resistance levels, see the [Hyperliquid Candlestick Patterns API guide](/guides/hyperliquid-candlestick-patterns-api).

## Hyperliquid React dashboard {#hyperliquid-react}

To build a reusable React dashboard with a saved watchlist, see the [Hyperliquid React API guide](/guides/hyperliquid-react).

## Crypto chart API for 10 exchanges {#crypto-chart-api}

To create candlestick, line, Heikin Ashi and comparison charts across Hyperliquid and nine other exchanges, see the [crypto chart API guide](/guides/crypto-chart-api).
