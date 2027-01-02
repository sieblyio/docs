---
title: "Crypto price API in TypeScript: Bitcoin and crypto prices from 10 exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Get Bitcoin, Ethereum and other crypto prices in TypeScript and Node.js without an API key. Read 24-hour changes and volume from Hyperliquid, Binance and eight other exchanges, set price alerts and serve cached JSON."
faq:
  - q: "How do I get crypto prices in TypeScript?"
    a: "Install the Siebly SDK for your exchange and request a market ticker. On Hyperliquid, RestClient.getPerpAssetContexts() returns prices, 24-hour changes and trading volume for every perpetual market in one request."
  - q: "Is there a crypto price API that does not need an API key?"
    a: "Yes. All of the price requests in this guide are public. You do not need an API key or a wallet to read them on Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken or HTX."
  - q: "How can I get the prices of several cryptocurrencies at once?"
    a: "Pass a comma-separated list to the cross-exchange program, for example --assets BTC,ETH,SOL,DOGE. Most exchanges return all requested assets in a single ticker request."
  - q: "Why do Bitcoin prices differ between crypto exchanges?"
    a: "Each exchange has its own order book. Prices also differ because some markets are quoted in USD, USDT or USDC, and because Hyperliquid's default BTC market is a perpetual contract while the other markets in this guide are Spot."
  - q: "How do I get historical Bitcoin prices?"
    a: "Use the historical crypto data API guide to download OHLCV candles for a date range. The program in this guide returns current prices and the latest 24-hour statistics."
  - q: "Should my app poll a crypto price API or use WebSocket?"
    a: "Polling a REST API is sufficient for a price list that changes every few seconds or minutes. Use WebSocket when the app needs every price update, such as a live trading dashboard."
---

# Crypto price API in TypeScript: Bitcoin and crypto prices from 10 exchanges

A crypto price API returns the current price of a cryptocurrency, usually together with its change and trading volume over the last 24 hours. The open-source [Siebly SDKs](https://siebly.io/) read these public prices from 10 exchanges without an API key. This guide shows a short Hyperliquid example, then a program that collects several crypto prices from all 10 exchanges, converts amounts, checks price alerts and serves the results as JSON.

## Get Bitcoin and other crypto prices from Hyperliquid {#hyperliquid}

Install the SDK with `npm install @siebly/hyperliquid-api`. This request returns the midpoint, mark price, 24-hour change and volume for four Hyperliquid perpetual markets:

<<< @/../examples/hyperliquid-prices.ts

Each entry in `meta.universe` corresponds to the context at the same index in `contexts`. The midpoint is the average of the best bid and best ask. If a market has no midpoint, the example uses its mark price. For a shorter response containing only midpoints, call `client.getAllMids()`.

See [Hyperliquid market data](/guides/market-data) for Spot pairs and HIP-3 markets.

## Crypto price APIs for 10 exchanges

| Exchange | SDK | BTC market | SDK method | Price |
| --- | --- | --- | --- | --- |
| [Hyperliquid](https://docs.siebly.com/hyperliquid/guides/market-data.html) | [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) | `BTC` | `getPerpAssetContexts()` | Midpoint, or mark price |
| [Binance](https://docs.siebly.com/binance/guides/market-data.html) | [`binance`](https://www.npmjs.com/package/binance) | `BTCUSDT` | `get24hrChangeStatistics()` | Last trade |
| [Bybit](https://docs.siebly.com/bybit/guides/market-data.html) | [`bybit-api`](https://www.npmjs.com/package/bybit-api) | `BTCUSDT` | `getTickers()` | Last trade |
| [OKX](https://docs.siebly.com/okx/guides/market-data.html) | [`okx-api`](https://www.npmjs.com/package/okx-api) | `BTC-USDT` | `getTickers()` | Last trade |
| [Bitget](https://docs.siebly.com/bitget/guides/market-data.html) | [`bitget-api`](https://www.npmjs.com/package/bitget-api) | `BTCUSDT` | `getSpotTicker()` | Last trade |
| [KuCoin](https://docs.siebly.com/kucoin/guides/market-data.html) | [`kucoin-api`](https://www.npmjs.com/package/kucoin-api) | `BTC-USDT` | `getTickers()` | Last trade |
| [Gate.io](https://docs.siebly.com/gateio/guides/market-data.html) | [`gateio-api`](https://www.npmjs.com/package/gateio-api) | `BTC_USDT` | `getSpotTicker()` | Last trade |
| [Coinbase](https://docs.siebly.com/coinbase/guides/market-data.html) | [`coinbase-api`](https://www.npmjs.com/package/coinbase-api) | `BTC-USD` | `getPublicProducts()` | Current product price |
| [Kraken](https://docs.siebly.com/kraken/guides/market-data.html) | [`@siebly/kraken-api`](https://www.npmjs.com/package/@siebly/kraken-api) | `XXBTZUSD` | `getTicker()` | Last trade |
| [HTX](https://docs.siebly.com/htx/guides/market-data.html) | [`@siebly/htx-api`](https://www.npmjs.com/package/@siebly/htx-api) | `btcusdt` | `get24hMarketSummary()` | Last trade |

Hyperliquid prices are quoted in USDC, Coinbase and Kraken prices in USD, and the other exchanges' prices in USDT. Each ticker includes its quote currency.

## Install the SDKs

Use Node.js 24 or later to run TypeScript files directly.

```sh
mkdir crypto-prices
cd crypto-prices
npm init -y
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

## Get crypto prices, 24-hour changes and volume {#prices}

Save the following program as `crypto-price.mts`. It requests prices from the selected exchanges in parallel and keeps the successful responses if another exchange fails.

<<< @/../examples/crypto-price.ts

```sh
node crypto-price.mts
node crypto-price.mts --assets BTC,ETH,HYPE,DOGE --exchanges hyperliquid,binance,kraken --json prices.json --csv prices.csv
```

By default, the program reads BTC, ETH and SOL from all 10 exchanges. Assets that an exchange does not list are recorded under `missing`.

| Option | Default | Values |
| --- | --- | --- |
| `--assets` | `BTC,ETH,SOL` | Up to 20 comma-separated asset tickers |
| `--exchanges` | All 10 | `hyperliquid`, `binance`, `bybit`, `okx`, `bitget`, `kucoin`, `gateio`, `coinbase`, `kraken`, `htx` |
| `--fallback` | Off | Use the first exchange that returns a price for each asset |
| `--convert` | None | `ASSET:AMOUNT`, repeatable |
| `--above`, `--below` | None | `ASSET:PRICE`, repeatable |
| `--watch` | Off | Take repeated snapshots |
| `--json`, `--csv` | No file | Output file paths |
| `--serve` | Off | Start a local JSON API |

## How 24-hour changes and volume are calculated {#changes}

The program writes every change as a percentage, so `-1.9` means a decrease of 1.9%. Binance, Gate.io and Coinbase return percentage changes. Bybit and KuCoin return fractions, which the program multiplies by 100. For Hyperliquid, OKX, Bitget and HTX, the program compares the current price with the price 24 hours earlier.

- `volume24h` is the amount of the cryptocurrency traded, such as BTC.
- `quoteVolume24h` is the traded value in the quote currency.
- Kraken's Spot ticker reports the opening price at the start of the current UTC day. Its `change24hPercent` is therefore `null`. Its 24-hour quote volume is calculated from the traded volume and the volume-weighted average price.
- Hyperliquid's perpetual context does not include a 24-hour high or low, so those fields are `null`.
- HTX returns rolling 24-hour prices from its per-symbol market summary. The program first reads HTX's ticker list to find which assets are listed, then requests that summary for each one.

The summary for each asset contains the median, lowest and highest price across the exchanges. The median is the middle value after sorting the prices, so one unusually high or low quote has less effect on it than on an average. The program compares USD, USDC and USDT prices directly without converting stablecoins.

## Convert cryptocurrency amounts and check price alerts {#alerts}

```sh
node crypto-price.mts --assets BTC,ETH --convert BTC:0.25 --convert ETH:2
node crypto-price.mts --assets BTC,ETH --above BTC:100000 --below ETH:1000 --watch --count 30 --interval 30
```

To convert an amount, the program multiplies it by the median price. This gives an approximate value in US dollars, because the median combines markets quoted in USD, USDC and USDT. Alerts also use the median price and trigger when it reaches or passes the threshold.

In watch mode, an alert is printed when the threshold is first met and again only after the price leaves that range and meets the condition once more. The program takes 10 snapshots by default at 10-second intervals. Press Ctrl+C to stop it.

## Fall back to another exchange {#fallback}

```sh
node crypto-price.mts --assets BTC,PURR --fallback --exchanges coinbase,hyperliquid,binance
```

With `--fallback`, the program tries exchanges in the order you give. It asks the next exchange only for assets that still have no price. This reduces the number of requests when your application needs one price per asset.

## Serve crypto prices from your own JSON API {#serve}

```sh
node crypto-price.mts --assets BTC,ETH,SOL --serve --port 8080
```

In another terminal:

```sh
curl http://127.0.0.1:8080/prices
curl http://127.0.0.1:8080/prices/BTC
```

The server caches each snapshot for 10 seconds. Concurrent requests share the same exchange requests, and the `X-Price-Cache` response header indicates whether the response came from the cache. Only the assets configured at startup are available. The server listens on `127.0.0.1`.

The command-line program exits with code 0 on success, 2 if an exchange fails in normal mode or an asset has no price, and 1 if no prices are returned or the arguments are invalid.

## Frequently asked questions

### How do I get crypto prices in TypeScript?

Install the Siebly SDK for your exchange and request a market ticker. On Hyperliquid, RestClient.getPerpAssetContexts() returns prices, 24-hour changes and trading volume for every perpetual market in one request.

### Is there a crypto price API that does not need an API key?

Yes. All of the price requests in this guide are public. You do not need an API key or a wallet to read them on Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken or HTX.

### How can I get the prices of several cryptocurrencies at once?

Pass a comma-separated list to the cross-exchange program, for example --assets BTC,ETH,SOL,DOGE. Most exchanges return all requested assets in a single ticker request.

### Why do Bitcoin prices differ between crypto exchanges?

Each exchange has its own order book. Prices also differ because some markets are quoted in USD, USDT or USDC, and because Hyperliquid's default BTC market is a perpetual contract while the other markets in this guide are Spot.

### How do I get historical Bitcoin prices?

Use the historical crypto data API guide to download OHLCV candles for a date range. The program in this guide returns current prices and the latest 24-hour statistics.

### Should my app poll a crypto price API or use WebSocket?

Polling a REST API is sufficient for a price list that changes every few seconds or minutes. Use WebSocket when the app needs every price update, such as a live trading dashboard.

## Related crypto price and market data guides

- [Stream live crypto prices with WebSocket](/guides/crypto-websocket-api).
- [Download historical crypto prices and OHLCV candles](/guides/historical-crypto-data-api).
- [Read crypto order books and market depth](/guides/crypto-order-book-api).
- [Calculate crypto portfolio value](/guides/crypto-portfolio-api).
- [Siebly exchange SDKs](https://siebly.com/).
- [Build a crypto Discord bot for 10 exchanges](/guides/crypto-discord-bot)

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

## Crypto converter API {#crypto-converter-api}

To convert between two cryptocurrencies at current or historical prices, or convert a CSV file of amounts, see the [crypto converter API guide](/guides/crypto-converter-api).

## Crypto price widget API {#crypto-price-widget-api}

To embed live prices from Hyperliquid and nine other exchanges in a website, see the [crypto price widget API guide](/guides/crypto-price-widget-api).

## Google Sheets and Excel crypto API {#crypto-google-sheets-excel}

To export current and historical prices from Hyperliquid and nine other exchanges to a spreadsheet, see the [Google Sheets and Excel crypto API guide](/guides/crypto-google-sheets-excel).

## Crypto GraphQL API {#crypto-graphql-api}

To query prices and candles from Hyperliquid and nine other exchanges through a single GraphQL endpoint, see the [crypto GraphQL API guide](/guides/crypto-graphql-api).

## Crypto market data API {#crypto-market-data-api}

To serve prices, order books and candlestick statistics from Hyperliquid and nine other exchanges through a self-hosted REST API, see the [crypto market data API guide](/guides/crypto-market-data-api).

## Crypto database API for 10 exchanges {#crypto-database-api}

To record prices and volume from Hyperliquid and nine other exchanges in SQLite and query the saved history, see the [crypto database API guide](/guides/crypto-database-api).

## Crypto watchlists for 10 exchanges {#crypto-watchlist-api}

To save selected assets in named lists and track their prices across Hyperliquid and nine other exchanges, see the [crypto watchlist API guide](/guides/crypto-watchlist-api).

## Crypto tickers for 10 exchanges {#crypto-ticker-api}

To get normalised prices, bid and ask spreads and 24-hour volume from Hyperliquid and nine other exchanges, see the [crypto ticker API guide](/guides/crypto-ticker-api).

## Crypto market cap API {#crypto-market-cap-api}

To multiply crypto prices by circulating supply, rank assets by market cap and calculate Bitcoin dominance, see the [crypto market cap API guide](/guides/crypto-market-cap-api).

## Meme coin prices {#crypto-meme-coin-api}

See the [meme coin API](/guides/crypto-meme-coin-api) for DOGE, PEPE, SHIB and BONK prices, with Hyperliquid contracts quoted per 1,000 tokens converted to a price per token.
