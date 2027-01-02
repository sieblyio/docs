---
title: "Hyperliquid Vue API: build a live crypto dashboard with Vue 3 and TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Use the Hyperliquid API in Vue 3 with TypeScript and Vite. Build a live crypto price dashboard for Hyperliquid and nine other exchanges with Server-Sent Events, a saved watchlist and CSV export."
faq:
  - q: "Can I use the Hyperliquid API with Vue?"
    a: "Yes. Run @siebly/hyperliquid-api on a Node.js server and send market data to Vue through HTTP or Server-Sent Events. This guide uses a Vue 3 component written with the Composition API."
  - q: "Does this Vue dashboard need an API key?"
    a: "No. It reads public market data from all ten exchanges and cannot place orders."
  - q: "Does Vue receive updates automatically?"
    a: "Yes. The component opens an EventSource connection, and the server sends each exchange's prices when they become available. The server refreshes prices every ten seconds for connected dashboards."
  - q: "Why are some price differences unavailable?"
    a: "The dashboard calculates differences only between prices quoted in the same currency. Hyperliquid perpetual prices are in USDC, while the other markets in this example use USD or USDT."
---

# Hyperliquid Vue API: build a live crypto dashboard with Vue 3 and TypeScript

Connect a Vue 3 application to the Hyperliquid API with [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) from [Siebly](https://siebly.io/). This guide builds a live crypto price dashboard with TypeScript and Vite. It displays Hyperliquid perpetual prices alongside Spot prices from Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX.

A Node.js backend reads public market data through the Siebly SDKs. Vue receives updates through Server-Sent Events and provides a saved watchlist, a Hyperliquid price chart, sorting and CSV export. No exchange API key is required.

## Exchange SDKs used by the dashboard {#exchanges}

| Exchange | npm package | Data |
| --- | --- | --- |
| Hyperliquid | `@siebly/hyperliquid-api` | Perpetual prices in USDC |
| Binance | `binance` | Spot prices in USDT |
| Bybit | `bybit-api` | Spot prices in USDT |
| OKX | `okx-api` | Spot prices in USDT |
| Bitget | `bitget-api` | Spot prices in USDT |
| KuCoin | `kucoin-api` | Spot prices in USDT |
| Gate.io | `gateio-api` | Spot prices in USDT |
| Coinbase | `coinbase-api` | Spot prices in USD |
| Kraken | `@siebly/kraken-api` | Spot prices in USD |
| HTX | `@siebly/htx-api` | Spot prices in USDT |

Hyperliquid's perpetual price is not the same instrument as a Spot price on another exchange. The dashboard labels each market and retains its original quote currency.

## Install Vue and the crypto exchange SDKs {#install}

Use Node.js 24 or later:

```sh
npm create vite@latest hyperliquid-vue -- --template vue-ts
cd hyperliquid-vue
npm install
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete server](#complete-server) as `server.mts` in the project root. Replace `src/App.vue` with the [complete Vue component](#complete-vue). The component includes its own scoped styles.

Keep the Vue plugin in the generated `vite.config.ts` and add the following proxy settings:

```ts
import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

const proxy = { '/api': 'http://127.0.0.1:3100' };

export default defineConfig({
  plugins: [vue()],
  server: { proxy },
  preview: { proxy },
});
```

## Run the Hyperliquid Vue dashboard {#run}

In the first terminal, start the backend:

```sh
node server.mts
```

In a second terminal in the same directory, start Vite:

```sh
npm run dev
```

Open the local address printed by Vite, usually `http://localhost:5173/`. The default watchlist is BTC, ETH and SOL. Add up to six assets, select one to see its markets, or export all current watchlist prices to CSV. The watchlist persists in local storage between visits. An asset that is not listed on a particular exchange appears as missing for that exchange.

## Read crypto prices from the backend {#data}

The backend exposes two endpoints:

| Endpoint | Response |
| --- | --- |
| `/api/prices?assets=BTC,ETH` | JSON containing the latest result from every exchange |
| `/api/stream?assets=BTC,ETH` | Server-Sent Events named `prices`, sent separately for each exchange |

Both endpoints accept one to six distinct asset symbols. For a single snapshot:

```sh
curl 'http://127.0.0.1:3100/api/prices?assets=BTC,ETH'
```

To watch the event stream:

```sh
curl -N 'http://127.0.0.1:3100/api/stream?assets=BTC,ETH'
```

The server calls `RestClient.getPerpAssetContexts()` from `@siebly/hyperliquid-api` and matches each perpetual asset to its context. It uses the mid price when available and otherwise uses the mark price. Delisted perpetual assets are excluded. Other exchanges use their SDK's ticker or public product methods.

Each response is cached for ten seconds, and concurrent requests for the same exchange and assets share one request. This prevents additional browser tabs from multiplying exchange requests. The stream sends each exchange independently, so a slow exchange does not delay the others.

If an exchange request fails, the server returns its previous successful prices as stale data, together with an error. If no previous prices exist, the exchange is shown as unavailable. A REST snapshot returns HTTP 502 when no exchange returns current prices for the requested assets. The Kraken Spot ticker does not provide a rolling 24-hour opening price, so its 24-hour change is blank.

## Connect and close the Vue event stream {#vue-stream}

The Vue component uses `ref()` for reactive state and `computed()` to derive the displayed rows. `EventSource` connects when the component mounts. Changing the watchlist closes the previous connection and opens another one, which prevents delayed events from the previous watchlist from appearing.

The browser reconnects automatically if the event stream is interrupted. The server sends a keep-alive comment every 15 seconds. Pausing the dashboard or hiding the browser tab closes the connection, and resuming opens a new one. Unmounting the component also closes the connection and removes the visibility listener.

The chart stores up to 60 Hyperliquid observations for the selected asset during the current session. It is a record of prices received by the dashboard, not a historical candlestick series. Use the [Hyperliquid Chart API](/guides/hyperliquid-chart-api) for historical candles.

## Build and deploy the Vue application {#deploy}

```sh
npm run build
npm run preview
```

In production, serve the Vite output and forward `/api/` to the Node.js backend. Disable response buffering for `/api/stream` so that events reach the browser immediately. The backend listens on `127.0.0.1`; set `PORT` to change its port and update the proxy accordingly.

The dashboard is read-only and contains no exchange credentials. If you add private account data, authenticate users before exposing that data, keep keys on the server, apply strict IP whitelists and grant only the minimum permissions required. Do not put secrets in `VITE_` environment variables, because those values are included in the browser bundle.

## Frequently asked questions {#faq}

### Can I use the Hyperliquid API with Vue?

Yes. Run `@siebly/hyperliquid-api` on a Node.js server and send market data to Vue through HTTP or Server-Sent Events. This guide uses a Vue 3 component written with the Composition API.

### Does this Vue dashboard need an API key?

No. It reads public market data from all ten exchanges and cannot place orders.

### Does Vue receive updates automatically?

Yes. The component opens an `EventSource` connection, and the server sends each exchange's prices when they become available. The server refreshes prices every ten seconds for connected dashboards.

### Why are some price differences unavailable?

The dashboard calculates differences only between prices quoted in the same currency. Hyperliquid perpetual prices are in USDC, while the other markets in this example use USD or USDT.

## Complete Vue dashboard server {#complete-server}

<<< @/../examples/hyperliquid-vue.ts

## Complete Vue component {#complete-vue}

<<< @/../examples/hyperliquid-vue-app.vue

## Related guides {#related}

- [Hyperliquid API quickstart](/getting-started)
- [Hyperliquid WebSocket API](/guides/websockets)
- [Crypto price API](/guides/crypto-price-api)
- [Hyperliquid Angular API](/guides/hyperliquid-angular)
- [Hyperliquid Svelte API](/guides/hyperliquid-svelte)
- [Hyperliquid React API](/guides/hyperliquid-react)
- [Hyperliquid Next.js API](/guides/hyperliquid-nextjs)
- [Hyperliquid JavaScript SDK on Siebly.io](https://siebly.io/sdk/hyperliquid/javascript)
- [Siebly exchange SDKs](https://siebly.com/)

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
