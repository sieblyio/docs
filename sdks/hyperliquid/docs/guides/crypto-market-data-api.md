---
title: "Crypto Market Data API: Self-Hosted REST and OpenAPI for 10 Exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Build a self-hosted crypto market data API in TypeScript. Get prices, order books and candlestick statistics from Hyperliquid and nine other exchanges through one OpenAPI-documented REST API."
faq:
  - q: "How do I build my own crypto market data API?"
    a: "Install the Siebly TypeScript SDKs and run the complete program in this guide with Node.js 24 or later. The server exposes prices, candles and order books from ten cryptocurrency exchanges through REST endpoints."
  - q: "Is this crypto market data API free to use?"
    a: "Yes. The server reads public exchange data and does not require exchange API keys. Each exchange still applies its own rate limits to the requests your server makes."
  - q: "Can I generate a client for this crypto API?"
    a: "Yes. Start the server and download the OpenAPI 3.1 specification from /openapi.json. You can import that specification into an OpenAPI client generator or an API testing tool."
  - q: "What happens when a cryptocurrency is missing from one exchange?"
    a: "Ticker, order book and snapshot requests return the remaining exchanges and list the missing data in issues. Candle requests try the selected exchanges in order and return the first complete series."
  - q: "Can this crypto market data API place orders?"
    a: "No. Every endpoint is read-only and accepts GET requests."
---

# Crypto Market Data API in TypeScript for 10 Exchanges {#crypto-market-data-api}

Run your own **crypto market data API** to get current prices, order book depth and historical price changes in a single HTTP request. This server uses the [Siebly](https://siebly.io/) TypeScript SDKs to collect data from Hyperliquid and nine other cryptocurrency exchanges, and publishes an OpenAPI 3.1 specification for the apps that call it.

| Path | Response |
| --- | --- |
| `/v1/exchanges` | Available exchanges, SDK packages and market types |
| `/v1/tickers?assets=BTC,ETH` | Current prices and price summaries for up to 10 assets |
| `/v1/markets/BTC` | A market snapshot combining a ticker, an order book and candle statistics for each exchange |
| `/v1/markets/BTC/candles` | Completed OHLCV candles, with fallback to another exchange |
| `/v1/markets/BTC/orderbooks` | Bids, asks and bid-ask spreads |
| `/v1/stream?assets=BTC` | Price updates sent as server-sent events |

The [crypto exchange API guide](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html) introduces the SDKs and shows how to fall back to another exchange when reading market data.

## Supported crypto market data sources {#exchanges}

| Exchange | SDK package | `exchanges` value | Tickers and order books | Candles |
| --- | --- | --- | --- | --- |
| Hyperliquid | `@siebly/hyperliquid-api` | `hyperliquid` | USDC perpetual | USDC perpetual |
| Binance | `binance` | `binance` | USDT spot | USDT spot |
| Bybit | `bybit-api` | `bybit` | USDT spot | USDT spot |
| OKX | `okx-api` | `okx` | USDT spot | USDT spot |
| Bitget | `bitget-api` | `bitget` | USDT spot | USDT spot |
| KuCoin | `kucoin-api` | `kucoin` | USDT spot | USDT spot |
| Gate.io | `gateio-api` | `gateio` | USDT spot | USDT spot |
| Coinbase | `coinbase-api` | `coinbase` | USD spot | USD spot |
| Kraken | `@siebly/kraken-api` | `kraken` | USD spot | USD spot |
| HTX | `@siebly/htx-api` | `htx` | USDT spot | USDT perpetual |

## Install and start the crypto market data server {#install}

Use Node.js 24 or later:

```sh
mkdir crypto-market-data
cd crypto-market-data
npm init -y
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `crypto-market-data-api.mts`, then start it:

```sh
node crypto-market-data-api.mts
```

The server listens on `http://127.0.0.1:4100`. Pass `--port 4101` to use a different port. For Hyperliquid Testnet data only, start the server with `--testnet`.

## Get a crypto market snapshot in one request {#snapshot}

From another terminal, request BTC data from three exchanges:

```sh
curl "http://127.0.0.1:4100/v1/markets/BTC?exchanges=hyperliquid,binance,coinbase&interval=1h&limit=24&depth=5"
```

Omit `exchanges` to query all ten. Each entry in the response's `data` array contains:

- `ticker`: the current price, 24-hour percentage change and trading volume.
- `orderBook`: the best bid and ask, the spread in basis points, and the requested price levels.
- `history`: the percentage change, high, low, volume and maximum drawdown calculated from completed candles.

A field is `null` when that dataset is unavailable for the exchange. The `issues` array names each missing dataset, and `partial` is then `true`. If every selected exchange fails, the server returns HTTP 502.

The `summaries` array groups ticker prices by quote currency, so USD, USDC and USDT prices are not mixed in the same median. Hyperliquid and Coinbase omit some 24-hour ticker fields, which are returned as `null`.

`maximumCloseDrawdownPercent` measures the largest percentage fall from a previous peak, using closing prices and starting with the first candle's opening price. It can therefore be smaller than a drawdown calculated from the intraday high and low.

## Get crypto prices and order books separately {#prices}

```sh
curl "http://127.0.0.1:4100/v1/tickers?assets=BTC,ETH,SOL"
curl "http://127.0.0.1:4100/v1/markets/ETH/orderbooks?exchanges=bybit,okx,kraken&depth=20"
```

The ticker endpoint sends one request per exchange for the whole list of assets. Order book requests accept a `depth` of 5, 10 or 20 levels on each side of the book.

The server caches tickers for 10 seconds, order books for 5 seconds and candles for 30 seconds. Identical requests that arrive together share the same upstream call. Use `fetchedAt` on a ticker or `receivedAt` on an order book to see when the server collected the data.

## Get crypto candles with exchange fallback {#candles}

```sh
curl "http://127.0.0.1:4100/v1/markets/BTC/candles?exchanges=hyperliquid,binance,coinbase&interval=4h&limit=12"
```

The server tries the exchanges in the order given. It returns the first exchange that provides every requested candle and records each exchange it tried in `attempts`. If no exchange has a complete series, it returns the series with the most available candles and lists the missing intervals in `missing`.

Check the response's `exchange`, `quote` and `market` fields before combining results, because a fallback can switch from a perpetual market to a spot market or change the quote currency.

Supported intervals are `1m`, `5m`, `15m`, `1h`, `4h` and `1d`. The default is the last 24 hourly candles, and the maximum is 100. HTX daily candles are limited to 30, and Coinbase four-hour candles are limited to 72. Coinbase does not provide four-hour candles directly, so the server builds them from hourly candles. HTX daily candles are built from four-hour candles.

## Download crypto market data as CSV {#csv}

```sh
curl -fo tickers.csv "http://127.0.0.1:4100/v1/tickers?assets=BTC,ETH&format=csv"
curl -fo btc-daily.csv "http://127.0.0.1:4100/v1/markets/BTC/candles?exchanges=kraken,coinbase&interval=1d&limit=7&format=csv"
```

CSV exports contain only the records returned by the exchanges. Use the JSON format when your application also needs the list of missing records or fallback attempts.

## Stream crypto prices to a JavaScript application {#stream}

For a browser application, allow its origin when starting the server:

```sh
node crypto-market-data-api.mts --cors http://localhost:5173
```

Then open the stream from that application:

```js
const stream = new EventSource(
  "http://127.0.0.1:4100/v1/stream?assets=BTC,ETH&exchanges=hyperliquid,binance&seconds=15",
);

stream.addEventListener("prices", (event) => {
  const update = JSON.parse(event.data);
  console.table(update.data.map(({ asset, exchange, price, quote }) => ({
    asset,
    exchange,
    price,
    quote,
  })));
});
```

The server sends the first update immediately. It sends another after the number of seconds set by `seconds`, which must be between 10 and 300. The updates come from cached REST requests. For exchange WebSocket feeds, see the [crypto WebSocket API guide](/guides/crypto-websocket-api).

Call `stream.close()` when the page no longer needs updates.

## Use the OpenAPI specification {#openapi}

Download the specification while the server is running:

```sh
curl -fsS http://127.0.0.1:4100/openapi.json -o openapi.json
```

You can also print it without starting the server:

```sh
node crypto-market-data-api.mts --openapi > openapi.json
```

The specification lists every endpoint and its parameters. Responses are described as generic JSON objects; use a snapshot request to inspect the fields returned for a particular asset. If you use this server from a client generator, set the generator's server URL to the address where you host it.

## Crypto market data API errors and access control {#errors}

Errors use `application/problem+json` and contain `title`, `status` and `detail`.

| Status | Cause |
| --- | --- |
| 400 | An invalid, unknown or repeated parameter |
| 401 | A missing or incorrect access token |
| 403 | An unexpected Host header or a browser origin that is not allowed |
| 404 | An unknown endpoint |
| 405 | A request method other than GET |
| 429 | More than 120 requests in a minute, 20 active requests or 20 open streams |
| 502 | No selected exchange returned data |

The server listens only on localhost by default. To accept connections from other machines, set an access token with at least 24 characters:

```sh
export CRYPTO_MARKET_DATA_TOKEN="$(openssl rand -hex 32)"
node crypto-market-data-api.mts --host 0.0.0.0
```

Send the same token in the request header:

```sh
curl -H "Authorization: Bearer $CRYPTO_MARKET_DATA_TOKEN" \
  "http://127.0.0.1:4100/v1/tickers?assets=BTC"
```

Browser `EventSource` cannot set an Authorization header. When the server requires a token, keep that token on a backend and forward updates to the browser from there. Put the server behind an HTTPS reverse proxy before making it publicly accessible. If you add exchange API keys or wallet signing, use strict IP whitelists where supported and grant the minimum permissions required.

## Frequently asked questions {#faq}

### How do I build my own crypto market data API?

Install the Siebly TypeScript SDKs and run the complete program in this guide with Node.js 24 or later. The server exposes prices, candles and order books from ten cryptocurrency exchanges through REST endpoints.

### Is this crypto market data API free to use?

Yes. The server reads public exchange data and does not require exchange API keys. Each exchange still applies its own rate limits to the requests your server makes.

### Can I generate a client for this crypto API?

Yes. Start the server and download the OpenAPI 3.1 specification from /openapi.json. You can import that specification into an OpenAPI client generator or an API testing tool.

### What happens when a cryptocurrency is missing from one exchange?

Ticker, order book and snapshot requests return the remaining exchanges and list the missing data in issues. Candle requests try the selected exchanges in order and return the first complete series.

### Can this crypto market data API place orders?

No. Every endpoint is read-only and accepts GET requests.

## Complete crypto market data API program {#complete-program}

<<< @/../examples/crypto-market-data-api.ts

## Related crypto market data guides {#related}

- [Financial data API for 10 exchanges](/guides/financial-data-api): read crypto, stock, commodity and forex prices through one TypeScript program.
- [Crypto GraphQL API](/guides/crypto-graphql-api): let clients select the fields they need.
- [Crypto order book API](/guides/crypto-order-book-api): estimate execution prices from market depth.
- [Historical crypto data API](/guides/historical-crypto-data-api): download longer ranges of candles.
- [Hyperliquid API market data](https://docs.siebly.com/hyperliquid/guides/market-data.html): read Hyperliquid data directly with its SDK.
- [Siebly crypto exchange SDKs](https://siebly.com/): find the SDK for each exchange.
- [Siebly Hyperliquid SDK](https://siebly.io/sdk/hyperliquid/javascript): get started with the Hyperliquid JavaScript SDK.
