---
title: "Kraken React API: Build a Crypto Dashboard with TypeScript and Vite"
titleTemplate: ":title | Siebly Docs"
description: "Build a Kraken React dashboard with TypeScript and Vite. Read Spot USD candles through a Node.js backend, draw candlestick charts and save a crypto watchlist."
faq:
  - q: "Do I need a Kraken API key for a React dashboard?"
    a: "No. This dashboard reads public Kraken market data and does not place orders."
  - q: "How do I connect a React app to the Kraken API?"
    a: "Run the Siebly @siebly/kraken-api SDK in a Node.js backend and call its endpoint from React. Vite forwards /api requests to that backend during development."
  - q: "Which Kraken markets does this React dashboard show?"
    a: "Enter a base asset such as BTC. The server maps it to the Kraken Spot USD market, requesting BTCUSD for Bitcoin."
  - q: "Is the Kraken React dashboard real time?"
    a: "It refreshes candle snapshots through REST polling every 15 seconds. For event-driven updates, use the WebSocket client in the Kraken SDK."
---

# Kraken React API: Build a Crypto Dashboard with TypeScript and Vite

Use the Kraken API in a React application with [`@siebly/kraken-api`](https://www.npmjs.com/package/@siebly/kraken-api) from [Siebly](https://siebly.io/). This guide builds a dashboard with a saved watchlist, selectable candle intervals and a candlestick chart. A small Node.js server reads public Spot USD data and caches responses, while React handles the interface.

## Install the React project and Kraken SDK {#install}

Use Node.js 24 or later and create a Vite project:

```sh
npm create vite@latest kraken-react -- --template react-ts
cd kraken-react
npm install
npm install @siebly/kraken-api
```

Save the [complete server](#complete-server) as `server.mts` in the project root. Replace `src/App.tsx` with the [complete React component](#complete-react). The Vite React TypeScript template already supports the automatic JSX transform.

## Connect Vite to the Kraken backend {#proxy}

Replace `vite.config.ts` with this configuration:

```ts
import { defineConfig } from 'vite';

const proxy = { '/api': 'http://127.0.0.1:3100' };

export default defineConfig({
  server: { proxy },
  preview: { proxy },
});
```

The proxy lets the browser call `/api/markets` on the same origin. If you want to keep the React plugin from the generated configuration, add these `server` and `preview` properties to that configuration instead.

## Run the Kraken React dashboard {#run}

Start the backend in the first terminal:

```sh
node server.mts
```

Start Vite in a second terminal from the same directory:

```sh
npm run dev
```

Open the local address printed by Vite, usually `http://localhost:5173/`. The initial watchlist contains BTC, ETH and SOL. Select a market to change the chart, change the interval, or add and remove markets. You can save up to six markets in the browser's local storage.

## Read Kraken candles for React {#data}

The server calls `SpotClient.getCandles()` to read public Kraken Spot USD candles. Enter a base asset such as `BTC`; the server converts it to the Kraken request pair `BTCUSD`. The server sorts the returned candles and removes duplicate timestamps. Kraken returns only its most recent OHLC candles.

Both the server and the browser use the same candle fields: `timestamp` in milliseconds, `open`, `high`, `low`, `close` and `volume`. The server returns the latest requested candles, including the current unfinished candle when the exchange returns one.

| Query parameter | Default | Description |
| --- | --- | --- |
| `assets` | `BTC,ETH,SOL` | One to six distinct comma-separated markets |
| `interval` | `1h` | 1m, 5m, 15m, 1h, 4h, 1d |
| `count` | `100` | Number of candles per market, from 20 to 200 |

Try the endpoint while the backend is running:

```sh
curl 'http://127.0.0.1:3100/api/markets?assets=BTC,ETH&interval=15m&count=50'
```

The response contains a `markets` array and an `errors` array. If one market fails, the other markets still load. If every market fails, the server returns HTTP 502.

## Refresh data and clean up React effects {#refresh}

The React effect schedules another request 15 seconds after the previous request finishes, which prevents overlapping polling requests. It skips polling while the browser tab is hidden. When you change the watchlist or interval, or pause updates, React aborts the old request so that a late response cannot replace the new data. Pausing still loads the newly selected state once, then stops further polling.

If a refresh fails completely, the component displays the error and keeps the previous data for that selection. The backend caches successful responses for 10 seconds and shares an ongoing request between components or browser tabs requesting the same data. Failed requests are removed from the cache.

## Build and deploy the dashboard {#deploy}

```sh
npm run build
npm run preview
```

For production, serve the Vite `dist` directory and forward requests beginning with `/api/` to the Node.js backend through your reverse proxy. The example server listens on `127.0.0.1`, which is suitable when the proxy runs on the same machine. Set `PORT` if you need a different backend port, and update the development proxy to match.

This dashboard uses public market data only. If you extend it with private exchange access, keep credentials on the server, use strict IP whitelists and grant API keys only the minimum permissions required. Never put exchange secrets in `VITE_` variables because Vite includes those variables in the browser bundle.

## Frequently asked questions {#faq}

### Do I need a Kraken API key for a React dashboard?

No. This dashboard reads public Kraken market data and does not place orders.

### How do I connect a React app to the Kraken API?

Run the Siebly @siebly/kraken-api SDK in a Node.js backend and call its endpoint from React. Vite forwards /api requests to that backend during development.

### Which Kraken markets does this React dashboard show?

Enter a base asset such as BTC. The server maps it to the Kraken Spot USD market, requesting BTCUSD for Bitcoin.

### Is the Kraken React dashboard real time?

It refreshes candle snapshots through REST polling every 15 seconds. For event-driven updates, use the WebSocket client in the Kraken SDK.

## Complete Kraken server {#complete-server}

<<< @/../examples/kraken-react.ts

## Complete React component {#complete-react}

<<< @/../examples/kraken-react-app.tsx

## Related guides {#related}

- [Kraken Chart API](/guides/kraken-chart-api): create standalone candlestick charts and export data.
- [Kraken historical data API](/guides/kraken-historical-data-api): download and store longer price histories.
- [Kraken WebSocket documentation](/guides/websockets): work with streaming market data.
- [Siebly documentation](https://docs.siebly.com/): browse guides for all supported exchanges.
- [Siebly exchange SDKs](https://siebly.com/): use TypeScript SDKs for ten crypto exchanges.
