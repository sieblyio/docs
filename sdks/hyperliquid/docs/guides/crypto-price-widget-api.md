---
title: "Crypto Price Widget API in TypeScript for 10 Exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Build an embeddable crypto price widget in TypeScript with Hyperliquid and nine other exchanges. Display live Bitcoin and crypto prices, add a website iframe and export SVG or JSON."
faq:
  - q: "How do I add a crypto price widget to my website?"
    a: "Run the widget server, configure the assets and theme, and copy the iframe from /embed into your website. Use your public HTTPS address when embedding the widget on a published site."
  - q: "Is there a crypto price widget API that works without an API key?"
    a: "Yes. This program uses public market data from Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. It does not require exchange API keys."
  - q: "How often does the crypto price widget update?"
    a: "The embedded HTML widget refreshes every 30 seconds while its page is visible. The server caches collected data for 15 seconds. Exported HTML and SVG snapshots do not update automatically."
  - q: "Can I show Bitcoin prices from one exchange only?"
    a: "Yes. Set assets=BTC and set source to an exchange name, such as hyperliquid, coinbase or kraken."
  - q: "What happens if one crypto exchange is unavailable?"
    a: "The program records the failure in issues. A median widget continues to display prices from the other exchanges. A widget set to a single exchange shows Unavailable if that exchange returns no price."
---

# Crypto Price Widget API in TypeScript for 10 Exchanges {#crypto-price-widget-api}

Build an embeddable crypto price widget with TypeScript and the open-source [Siebly](https://siebly.io/) SDKs. The widget displays live prices and 24-hour changes for Bitcoin, Ethereum, HYPE and other cryptocurrencies. Embed it in a website as an automatically refreshing iframe, use an SVG image in a README or static page, or consume its JSON response from your own application.

## Install the crypto price widget SDKs {#install}

Use Node.js 24 or later:

```sh
mkdir crypto-price-widget
cd crypto-price-widget
npm init -y
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `crypto-price-widget-api.mts` and start the widget builder:

```sh
node crypto-price-widget-api.mts --serve --port 8080
```

Open `http://127.0.0.1:8080` in your browser. Enter assets and exchanges, choose the price source and theme, and select **Preview** to update the widget and its embed code.

## Create a Hyperliquid price widget {#hyperliquid}

To display prices from the [Hyperliquid API](https://docs.siebly.com/hyperliquid/) only, select Hyperliquid:

```sh
node crypto-price-widget-api.mts --assets BTC,ETH,HYPE --exchanges hyperliquid --theme dark --serve
```

For Hyperliquid, the program calls `getPerpAssetContexts()` from `@siebly/hyperliquid-api`. It displays the perpetual market's mid price, or its mark price when no mid price is available. The 24-hour change is calculated from the previous day's price.

## Crypto price widget data from 10 exchanges {#exchanges}

| Exchange | SDK | Market | Widget parameter |
| --- | --- | --- | --- |
| [Hyperliquid](https://docs.siebly.com/hyperliquid/) | [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) | USDC perpetual | `hyperliquid` |
| [Binance](https://docs.siebly.com/binance/) | [`binance`](https://www.npmjs.com/package/binance) | USDT Spot | `binance` |
| [Bybit](https://docs.siebly.com/bybit/) | [`bybit-api`](https://www.npmjs.com/package/bybit-api) | USDT Spot | `bybit` |
| [OKX](https://docs.siebly.com/okx/) | [`okx-api`](https://www.npmjs.com/package/okx-api) | USDT Spot | `okx` |
| [Bitget](https://docs.siebly.com/bitget/) | [`bitget-api`](https://www.npmjs.com/package/bitget-api) | USDT Spot | `bitget` |
| [KuCoin](https://docs.siebly.com/kucoin/) | [`kucoin-api`](https://www.npmjs.com/package/kucoin-api) | USDT Spot | `kucoin` |
| [Gate.io](https://docs.siebly.com/gateio/) | [`gateio-api`](https://www.npmjs.com/package/gateio-api) | USDT Spot | `gateio` |
| [Coinbase](https://docs.siebly.com/coinbase/) | [`coinbase-api`](https://www.npmjs.com/package/coinbase-api) | USD Spot | `coinbase` |
| [Kraken](https://docs.siebly.com/kraken/) | [`@siebly/kraken-api`](https://www.npmjs.com/package/@siebly/kraken-api) | USD Spot | `kraken` |
| [HTX](https://docs.siebly.com/htx/) | [`@siebly/htx-api`](https://www.npmjs.com/package/@siebly/htx-api) | USDT Spot | `htx` |


The default widget displays the median price from all exchanges that return valid data. USD, USDC and USDT quotes are treated as equivalent, and Hyperliquid perpetual prices are combined with Spot prices from the other exchanges. Select individual exchanges if your page needs a single market type or quote currency. Visitors can expand the source list beside each asset to see the underlying quotes.

The widget also shows the median 24-hour percentage change. Kraken's Spot ticker measures change from the current UTC day, so the program derives its Kraken change from an hourly candle near the time 24 hours earlier. All requests are public and read-only. This example does not need exchange API keys.

## Embed a live crypto price widget {#embed}

Get a ready-to-use iframe:

```sh
curl -s 'http://127.0.0.1:8080/embed?assets=BTC,ETH,HYPE&source=hyperliquid&theme=dark'
```

The response is an HTML iframe with an absolute address:

```html
<iframe src="http://127.0.0.1:8080/widget?assets=BTC,ETH,HYPE&amp;exchanges=hyperliquid,binance,bybit,okx,bitget,kucoin,gateio,coinbase,kraken,htx&amp;source=hyperliquid&amp;theme=dark" title="Live crypto prices" width="100%" height="390" loading="lazy" style="border:0"></iframe>
```

Paste the iframe into your website. The browser requests the widget from your Node.js server, which collects exchange data with the Siebly SDKs. While the page is visible, the iframe refreshes its data every 30 seconds. If a refresh fails, it keeps the previous prices and displays a message.

| Parameter | Default | Description |
| --- | --- | --- |
| `assets` | `BTC,ETH,SOL,HYPE` | Up to 10 comma-separated asset tickers |
| `exchanges` | All 10 | Comma-separated exchange names from the table above |
| `source` | `median` | `median`, or one selected exchange, such as `hyperliquid` |
| `theme` | `auto` | `light`, `dark`, or `auto` to follow the visitor's colour preference |

The same parameters work on every server endpoint. If you set `source` to an exchange, include that exchange in `exchanges`.

## Use a crypto price widget as an SVG image {#svg}

Use an image where a page or README does not allow iframes:

```html
<img src="http://127.0.0.1:8080/widget.svg?assets=BTC,ETH&amp;theme=light" alt="Bitcoin and Ethereum prices and 24-hour changes">
```

You can also save a snapshot without starting the server:

```sh
node crypto-price-widget-api.mts --assets BTC,ETH,SOL --html widget.html --svg widget.svg --theme light
```

The exported HTML and SVG files contain the prices at the time of export. They do not refresh automatically. The command also prints JSON to the terminal.

## Read crypto widget data as JSON {#json}

```sh
curl -s 'http://127.0.0.1:8080/api/widget?assets=BTC,ETH&exchanges=hyperliquid,coinbase,kraken'
```

Each item in `prices` contains `medianPrice`, `medianChangePercent`, the price and change selected by `source`, the number of `sources`, and the individual exchange `quotes`. The `issues` array lists failed exchanges and assets with no returned price.

| Endpoint | Response |
| --- | --- |
| `/` | Widget builder and preview |
| `/widget` | Live HTML widget for an iframe |
| `/widget.svg` | SVG image |
| `/api/widget` | JSON data |
| `/embed` | Iframe embed code as plain text |

## Cache data and publish the widget {#publish}

The server caches each combination of assets and exchanges for 15 seconds after collection finishes, and concurrent requests share the same collection. Theme and source changes reuse the same cached data. Each exchange request has a 15-second timeout. If one exchange fails, median prices still use the remaining exchanges. Invalid parameters return HTTP 400. If no selected price is available, the data and display endpoints return HTTP 502.

The example listens only on `127.0.0.1`. To publish it, run an HTTPS reverse proxy on the same host and forward requests to the widget server. Replace the local address in the iframe or image with your public HTTPS address. Check the exchanges' terms on displaying and redistributing public market data before publishing.

## Test the crypto price widget on Hyperliquid Testnet {#testnet}

```sh
node crypto-price-widget-api.mts --testnet --assets BTC,ETH,HYPE --serve --port 8081
```

Testnet mode reads Hyperliquid Testnet data only and labels the widget accordingly. It cannot be combined with other exchanges.

## Frequently asked questions {#faq}

### How do I add a crypto price widget to my website?

Run the widget server, configure the assets and theme, and copy the iframe from /embed into your website. Use your public HTTPS address when embedding the widget on a published site.

### Is there a crypto price widget API that works without an API key?

Yes. This program uses public market data from Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. It does not require exchange API keys.

### How often does the crypto price widget update?

The embedded HTML widget refreshes every 30 seconds while its page is visible. The server caches collected data for 15 seconds. Exported HTML and SVG snapshots do not update automatically.

### Can I show Bitcoin prices from one exchange only?

Yes. Set assets=BTC and set source to an exchange name, such as hyperliquid, coinbase or kraken.

### What happens if one crypto exchange is unavailable?

The program records the failure in issues. A median widget continues to display prices from the other exchanges. A widget set to a single exchange shows Unavailable if that exchange returns no price.

## Complete crypto price widget API program {#complete-program}

<<< @/../examples/crypto-price-widget-api.ts

## Related guides {#related}

- [Crypto price API](/guides/crypto-price-api): get current prices from ten exchanges.
- [Hyperliquid React API](https://docs.siebly.com/hyperliquid/guides/hyperliquid-react.html): build a React dashboard.
- [Crypto WebSocket API](/guides/crypto-websocket-api): stream live prices.
- [Crypto price alerts API](/guides/crypto-price-alerts-api): monitor price thresholds and send webhooks.
- [Siebly crypto exchange SDKs](https://siebly.com/): explore all ten TypeScript SDKs.
