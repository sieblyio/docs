---
title: "Crypto dashboard in TypeScript: live data from 10 exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Build a self-hosted crypto dashboard in TypeScript and Node.js with prices, candlestick charts, order books and live Hyperliquid trades. Compare Hyperliquid, Binance and eight other exchanges without an API key."
faq:
  - q: "Can I build a crypto dashboard without an API key?"
    a: "Yes. The dashboard reads public order books, candles and market streams from all 10 exchanges. It does not need an account, API key or private key."
  - q: "Does this crypto dashboard update in real time?"
    a: "Hyperliquid best bid and ask prices and public trades arrive over a WebSocket and reach the browser through server-sent events. The rest of the dashboard refreshes every 30 seconds while the page is visible."
  - q: "Why does the crypto dashboard show different prices for the same asset?"
    a: "The exchanges use different quote currencies and market types. Hyperliquid prices are for USDC perpetuals, while the other exchanges provide USD or USDT Spot order books. Each price retains its original quote currency."
  - q: "Can I place orders from this crypto dashboard?"
    a: "No. This dashboard is read-only. For an application with a connected wallet and order placement, see the Hyperliquid browser trading guide."
  - q: "Can I run the crypto dashboard with Hyperliquid only?"
    a: "Yes. Start the server with --exchanges hyperliquid, or add --testnet to read Hyperliquid Testnet data."
---

# Crypto dashboard in TypeScript and Node.js {#crypto-dashboard}

Run a self-hosted crypto dashboard that combines market data from Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. The browser displays asset prices, candlestick charts, order books, Hyperliquid funding and open interest, and live Hyperliquid trades. The server uses the [Siebly SDKs](https://siebly.io/) and Node.js HTTP modules, so the browser needs no frontend framework or charting library.

## Install and run the crypto dashboard {#install}

Use Node.js 22.18 or newer, or Node.js 24 or newer, to run TypeScript files directly.

```sh
mkdir crypto-dashboard
cd crypto-dashboard
npm init -y
npm pkg set type=module
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `crypto-dashboard.mts`, then start it:

```sh
node crypto-dashboard.mts serve --port 8080
```

Open `http://127.0.0.1:8080`. The default assets are BTC, ETH, SOL and HYPE.

## Crypto dashboard data from each exchange {#exchanges}

| Exchange | SDK package | Order books | Candles |
| --- | --- | --- | --- |
| Hyperliquid | `@siebly/hyperliquid-api` | USDC perpetual | USDC perpetual |
| Binance | `binance` | USDT Spot | USDT Spot |
| Bybit | `bybit-api` | USDT Spot | USDT Spot |
| OKX | `okx-api` | USDT Spot | USDT Spot |
| Bitget | `bitget-api` | USDT Spot | USDT Spot |
| KuCoin | `kucoin-api` | USDT Spot | USDT Spot |
| Gate.io | `gateio-api` | USDT Spot | USDT Spot |
| Coinbase | `coinbase-api` | USD Spot | USD Spot |
| Kraken | `@siebly/kraken-api` | USD Spot | USD Spot |
| HTX | `@siebly/htx-api` | USDT Spot | USDT perpetual |

The price at the top of the dashboard for each asset is the median of the midpoint prices returned by the available exchanges. The midpoint is halfway between the best bid and the best ask. USD, USDC and USDT prices are not converted before calculating this median, so it is an approximate reference price.

## Choose assets and exchanges {#choose}

Pass up to six assets and restrict the exchanges when starting the server:

```sh
node crypto-dashboard.mts serve --assets BTC,ETH,XRP --exchanges hyperliquid,binance,coinbase,kraken
node crypto-dashboard.mts serve --port 8081 --assets BTC,ETH --testnet
```

Exchange names are `hyperliquid`, `binance`, `bybit`, `okx`, `bitget`, `kucoin`, `gateio`, `coinbase`, `kraken` and `htx`. In Testnet mode, only Hyperliquid is available. If an exchange does not list an asset, the dashboard reports the error for that asset and continues to display data from the other exchanges.

## Read charts, order books and live trades {#use}

Select an asset to load its chart, or select an exchange name in the comparison table to switch the chart and order book to that exchange. Chart intervals are `1m`, `5m`, `15m`, `1h` and `1d`. Each chart contains up to 96 candles, trading volume and an optional 20-candle moving average. Chart times are in UTC, and the latest candle can still be open.

The order book shows the eight best bid and ask levels with cumulative size. The spread is the difference between the best ask and best bid, divided by the midpoint and expressed in basis points.

Hyperliquid's `bbo` and `trades` WebSocket subscriptions remain active for the configured assets while the server runs, starting when the first browser connects. All connected browsers share this WebSocket. The live trade panel always shows Hyperliquid trades, even when the selected chart belongs to another exchange.

The browser remembers the selected asset, exchange, interval and colour theme. Use **Pause updates** to stop refreshing. Updates also stop while the browser tab is hidden and resume when you return to it.

## Hyperliquid funding and open interest {#hyperliquid}

The Hyperliquid perpetual markets table uses `getPerpAssetContexts()`. It shows mark and oracle prices, the percentage change from the previous day's price, hourly funding, open interest and 24-hour trading volume. Open interest is returned in units of the asset; the dashboard multiplies it by the mark price to show its USDC value.

## Save and download crypto dashboard data {#export}

Download the current overview and selected market as JSON, or download all exchange prices as CSV from the browser. From the terminal:

```sh
node crypto-dashboard.mts snapshot --assets BTC,ETH > prices.json
node crypto-dashboard.mts export --out crypto-dashboard.html
```

The exported HTML file contains the current overview and the first asset's chart from the first configured exchange. Open it in a browser without starting the server. It is a saved snapshot and does not update. The `snapshot` command exits with code 1 if any requested data is unavailable, but still prints the results that succeeded.

## Crypto dashboard JSON endpoints {#endpoints}

| Endpoint | Response |
| --- | --- |
| `/api/config` | Configured assets, exchanges and candle intervals |
| `/api/overview` | Prices and errors for every configured asset and exchange, plus Hyperliquid perpetual data |
| `/api/overview.csv` | Exchange prices and errors as a CSV download |
| `/api/market?asset=ETH&exchange=binance&interval=15m` | Candles and order book for the selected market |
| `/api/events` | Server-sent events with Hyperliquid quotes and trades |

For example:

```sh
curl 'http://127.0.0.1:8080/api/market?asset=ETH&exchange=binance&interval=15m'
```

Order books are cached for 15 seconds, candles and Hyperliquid perpetual data for 30 seconds. Browsers requesting the same overview share the cached result. The server allows up to 10 concurrent requests for order books and candles from the overview and market handlers.

## Use the crypto dashboard in a Node.js application {#import}

```ts
import { createCryptoDashboard, type DashboardOptions } from './crypto-dashboard.mts';

const options: DashboardOptions = {
  assets: ['BTC', 'ETH'],
  exchanges: ['hyperliquid', 'binance'],
};

const dashboard = createCryptoDashboard(options);
try {
  const overview = await dashboard.overview();
  const market = await dashboard.market('ETH', 'hyperliquid', '1h');
  console.log(overview.assets, market.candles);
} finally {
  await dashboard.close();
}
```

Create one dashboard per process because the module shares its Hyperliquid REST client. To serve the browser interface from your application, listen on `dashboard.server` at `127.0.0.1`.

The server listens only on `127.0.0.1` and accepts Host headers for localhost and that address. Before making it accessible from another computer, put it behind a reverse proxy with authentication and adapt the Host check to the public hostname.

## Crypto dashboard questions {#faq}

### Can I build a crypto dashboard without an API key?

Yes. The dashboard reads public order books, candles and market streams from all 10 exchanges. It does not need an account, API key or private key.

### Does this crypto dashboard update in real time?

Hyperliquid best bid and ask prices and public trades arrive over a WebSocket and reach the browser through server-sent events. The rest of the dashboard refreshes every 30 seconds while the page is visible.

### Why does the crypto dashboard show different prices for the same asset?

The exchanges use different quote currencies and market types. Hyperliquid prices are for USDC perpetuals, while the other exchanges provide USD or USDT Spot order books. Each price retains its original quote currency.

### Can I place orders from this crypto dashboard?

No. This dashboard is read-only. For an application with a connected wallet and order placement, see the [Hyperliquid browser trading guide](/guides/hyperliquid-browser-trading).

### Can I run the crypto dashboard with Hyperliquid only?

Yes. Start the server with `--exchanges hyperliquid`, or add `--testnet` to read Hyperliquid Testnet data.

## Complete crypto dashboard program {#complete-program}

<<< @/../examples/crypto-dashboard.ts

## Related crypto dashboard guides {#related}

- [Crypto chart API](/guides/crypto-chart-api): create and export candlestick, line and comparison charts.
- [Crypto watchlist API](/guides/crypto-watchlist-api): save watchlists and monitor price targets.
- [Crypto portfolio API](/guides/crypto-portfolio-api): track account balances across 10 exchanges.
- [Hyperliquid React API](/guides/hyperliquid-react): build a frontend with React and Vite.
- [Crypto WebSocket API](/guides/crypto-websocket-api): stream live prices from 10 exchanges.
- [Siebly exchange SDKs](https://siebly.com/): download the SDK for each exchange.
- [Crypto exchange API in TypeScript](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html): browse guides for all supported exchanges.
