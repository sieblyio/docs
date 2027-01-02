---
title: "Hyperliquid React API: Build a Crypto Dashboard with TypeScript and Vite"
titleTemplate: ":title | Siebly Docs"
description: "Build a Hyperliquid React dashboard with TypeScript and Vite. Read market candles through a Node.js backend, draw candlestick charts and save a crypto watchlist."
faq:
  - q: "Do I need a Hyperliquid API key for a React dashboard?"
    a: "No. This dashboard reads public Hyperliquid market data and does not place orders."
  - q: "How do I connect a React app to the Hyperliquid API?"
    a: "Run the Siebly @siebly/hyperliquid-api SDK in a Node.js backend and call its endpoint from React. Vite forwards /api requests to that backend during development."
  - q: "Which Hyperliquid markets does this React dashboard show?"
    a: "It supports Hyperliquid perpetual markets, Spot pairs such as HYPE/USDC and HIP-3 markets such as xyz:TSLA."
  - q: "Is the Hyperliquid React dashboard real time?"
    a: "It refreshes candle snapshots through REST polling every 15 seconds. For event-driven updates, use the WebSocket client in the Hyperliquid SDK."
---

# Hyperliquid React API: Build a Crypto Dashboard with TypeScript and Vite

Use the Hyperliquid API in a React application with [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) from [Siebly](https://siebly.io/). This guide builds a dashboard with a saved watchlist, selectable candle intervals and a candlestick chart. A small Node.js server reads public market data and caches responses, while React handles the interface.

## Install the React project and Hyperliquid SDK {#install}

Use Node.js 24 or later and create a Vite project:

```sh
npm create vite@latest hyperliquid-react -- --template react-ts
cd hyperliquid-react
npm install
npm install @siebly/hyperliquid-api
```

Save the [complete server](#complete-server) as `server.mts` in the project root. Replace `src/App.tsx` with the [complete React component](#complete-react). The Vite React TypeScript template already supports the automatic JSX transform.

## Connect Vite to the Hyperliquid backend {#proxy}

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

## Run the Hyperliquid React dashboard {#run}

Start the backend in the first terminal:

```sh
node server.mts
```

Start Vite in a second terminal from the same directory:

```sh
npm run dev
```

Open the local address printed by Vite, usually `http://localhost:5173/`. The initial watchlist contains BTC, ETH and SOL. Select a market to change the chart, change the interval, or add and remove markets. You can save up to six markets in the browser's local storage.

To use Hyperliquid Testnet, stop the backend and start it with `HYPERLIQUID_TESTNET=true node server.mts`.

## Read Hyperliquid candles for React {#data}

The server calls `RestClient.getCandles()` after resolving the market name with `RestClient.nameToCoin()`. You can enter perpetual tickers such as `BTC` and `kPEPE`, Spot pairs such as `HYPE/USDC`, or HIP-3 markets such as `xyz:TSLA`. Mixed-case names are preserved.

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

### Do I need a Hyperliquid API key for a React dashboard?

No. This dashboard reads public Hyperliquid market data and does not place orders.

### How do I connect a React app to the Hyperliquid API?

Run the Siebly @siebly/hyperliquid-api SDK in a Node.js backend and call its endpoint from React. Vite forwards /api requests to that backend during development.

### Which Hyperliquid markets does this React dashboard show?

It supports Hyperliquid perpetual markets, Spot pairs such as HYPE/USDC and HIP-3 markets such as xyz:TSLA.

### Is the Hyperliquid React dashboard real time?

It refreshes candle snapshots through REST polling every 15 seconds. For event-driven updates, use the WebSocket client in the Hyperliquid SDK.

## Complete Hyperliquid server {#complete-server}

<<< @/../examples/hyperliquid-react.ts

## Complete React component {#complete-react}

<<< @/../examples/hyperliquid-react-app.tsx

## Related guides {#related}

- [Crypto dashboard for 10 exchanges](/guides/crypto-dashboard): view prices, charts, order books and live Hyperliquid trades.
- [Hyperliquid Chart API](/guides/hyperliquid-chart-api): create standalone candlestick charts and export data.
- [Hyperliquid historical data API](/guides/hyperliquid-historical-data-api): download and store longer price histories.
- [Hyperliquid WebSocket documentation](/guides/websockets): work with streaming market data.
- [Hyperliquid Vue API](/guides/hyperliquid-vue): build a Vue 3 dashboard with live prices from 10 exchanges.
- [Hyperliquid Next.js API](/guides/hyperliquid-nextjs): build a server-rendered application with Next.js.
- [Hyperliquid API with Bun and Deno](/guides/hyperliquid-bun-deno): run the same market data server on Bun and Deno.
- [Siebly exchange SDKs](https://siebly.com/): use TypeScript SDKs for ten crypto exchanges.
