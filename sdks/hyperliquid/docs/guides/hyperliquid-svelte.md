---
title: "Hyperliquid Svelte API: build a crypto market movers app with Svelte 5"
titleTemplate: ":title | Siebly Docs"
description: "Use the Hyperliquid API with Svelte 5 and TypeScript. Build a crypto gainers and losers app with market breadth across Hyperliquid and nine other exchanges."
faq:
  - q: "Can I use the Hyperliquid API with Svelte?"
    a: "Yes. Read market data on a Node.js server with @siebly/hyperliquid-api and fetch that server's JSON endpoint from a Svelte component."
  - q: "Which Svelte version does this example use?"
    a: "Svelte 5. The component stores state with $state, calculates filtered rows with $derived and manages polling with $effect."
  - q: "Do I need API keys for the Svelte market movers app?"
    a: "No. All ten exchanges provide the public market data used here without API keys."
  - q: "How does the app calculate market breadth?"
    a: "For each selected exchange, it counts the requested assets whose percentage change is positive, negative or zero. Failed requests and tickers without a 24-hour change are excluded."
---

# Hyperliquid Svelte API: build a crypto market movers app with Svelte 5

Connect a Svelte 5 application to the Hyperliquid API with [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) from [Siebly](https://siebly.io/). This guide builds a crypto gainers and losers application in TypeScript and Vite. It ranks up to twenty assets, compares their percentage changes across ten exchanges and shows how many markets are rising or falling.

## Exchange SDKs used by the Svelte app {#exchanges}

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

## Install Svelte and the crypto SDKs {#install}

Use Node.js 24 or later and choose the TypeScript template when creating the Svelte project:

```sh
npm create vite@latest hyperliquid-svelte -- --template svelte-ts
cd hyperliquid-svelte
npm install
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete server](#complete-server) as `server.mts` in the project root. Replace `src/App.svelte` with the [complete Svelte component](#complete-svelte). The generated Svelte 5 entry point mounts the component, so you can keep `src/main.ts` unchanged.

Configure the Vite development and preview servers to forward API requests:

```ts
import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

const proxy = { '/api': 'http://127.0.0.1:3100' };

export default defineConfig({
  plugins: [svelte()],
  server: { proxy },
  preview: { proxy },
});
```

Start the backend:

```sh
node server.mts
```

In another terminal in the same directory, run `npm run dev` and open the address printed by Vite, usually `http://localhost:5173/`.

## Read crypto market movers from the backend {#data}

The default request reads BTC, ETH, SOL, XRP, DOGE, ADA, AVAX, LINK, LTC, BCH, DOT and HYPE from all ten exchanges.

```sh
curl 'http://127.0.0.1:3100/api/markets'

curl 'http://127.0.0.1:3100/api/markets?assets=BTC,ETH,SOL&exchanges=hyperliquid,binance,okx'
```

The response contains four main parts:

| Field | Contents |
| --- | --- |
| `exchanges` | Original prices, quote currencies, retrieval times, missing assets and errors for each exchange |
| `markets` | One row per asset, with its Hyperliquid price and the median percentage change across exchanges |
| `breadth` | Rising, falling and unchanged assets for each exchange |
| `generatedAt` | Time at which the server assembled the response |

Hyperliquid data comes from `RestClient.getPerpAssetContexts()`. The server uses the mid price, or the mark price if the mid price is unavailable, and calculates the change from `prevDayPx`. It excludes delisted perpetual assets. The other SDKs return Spot ticker data.

The program compares percentage changes rather than combining absolute prices, because Hyperliquid perpetual prices are quoted in USDC and the Spot markets use USD or USDT. Each exchange has equal weight in the median. Kraken is included in the price and exchange coverage counts, but its Spot ticker does not provide a rolling 24-hour change, so it does not contribute to breadth or median changes. Exchange reporting windows can differ slightly.

## Filter gainers, losers and large movements {#filter}

Use the filters to show gainers, losers, assets whose absolute median change exceeds a threshold, or assets that rose on some exchanges and fell on others. Select an asset name to see its individual markets. The application saves the chosen assets and exchanges in local storage.

`Export CSV` downloads the currently filtered and sorted rows. The rankings cover only the assets you requested, not every market listed by an exchange. For market-wide screening, see the [crypto market screener API](/guides/crypto-market-screener-api).

## Svelte 5 state and automatic updates {#svelte-state}

The component stores user selections and API responses in `$state`. Filtered tables and summary counts use `$derived`, so changing a filter does not trigger another exchange request.

The `$effect` runs a request when the component mounts and schedules the next request 30 seconds after the previous one finishes. Changing assets or exchanges aborts the previous browser request and clears the displayed snapshot. Pausing, hiding the tab or destroying the component also stops polling. The saved selections are loaded in `onMount`, where `localStorage` is available.

## Caching and unavailable exchanges {#caching}

The backend caches each exchange response for 30 seconds after the request completes. Concurrent requests for the same exchange and assets share one SDK operation. Most exchanges provide all requested assets in a single ticker request. HTX requires a separate 24-hour summary for each asset, and the server runs at most four of those requests concurrently.

The server waits up to twelve seconds for each exchange. If a request fails, previously retrieved prices remain available in the per-asset details and are marked with an error. They are excluded from current rankings and breadth. If no selected exchange returns current prices, the endpoint responds with HTTP 502.

## Build and deploy the Svelte app {#deploy}

```sh
npm run build
npm run preview
```

Deploy the Vite output as static files and forward `/api/` to the Node.js backend. The backend listens on `127.0.0.1`; set `PORT` to change its port. This application reads public data only. If you extend it with private exchange accounts, authenticate application users, keep credentials on the server, use strict IP whitelists and grant only the minimum API key permissions required.

To adapt the backend to SvelteKit, put the market-data code in a server-only endpoint and return the same JSON response. Do not import the example's complete HTTP server into a browser component.

## Frequently asked questions {#faq}

### Can I use the Hyperliquid API with Svelte?

Yes. Read market data on a Node.js server with `@siebly/hyperliquid-api` and fetch that server's JSON endpoint from a Svelte component.

### Which Svelte version does this example use?

Svelte 5. The component stores state with `$state`, calculates filtered rows with `$derived` and manages polling with `$effect`.

### Do I need API keys for the Svelte market movers app?

No. All ten exchanges provide the public market data used here without API keys.

### How does the app calculate market breadth?

For each selected exchange, it counts the requested assets whose percentage change is positive, negative or zero. Failed requests and tickers without a 24-hour change are excluded.

## Complete Svelte app server {#complete-server}

<<< @/../examples/hyperliquid-svelte.ts

## Complete Svelte 5 component {#complete-svelte}

<<< @/../examples/hyperliquid-svelte-app.svelte

## Related guides {#related}

- [Hyperliquid API quickstart](/getting-started)
- [Hyperliquid React API](/guides/hyperliquid-react)
- [Hyperliquid Vue API](/guides/hyperliquid-vue)
- [Hyperliquid market data](/guides/market-data)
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
