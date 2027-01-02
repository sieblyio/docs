---
title: "Crypto Ticker API in TypeScript for 10 Exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Build a crypto ticker API in TypeScript and Node.js. Get normalised prices, bid and ask prices, spreads and 24-hour volume from Hyperliquid, Binance and eight other exchanges through REST, CSV and Server-Sent Events."
faq:
  - q: "What is a crypto ticker API?"
    a: "A crypto ticker API returns a summary of a market, typically the latest price, best bid and ask, and trading statistics such as the 24-hour high, low and volume."
  - q: "Can I use the crypto ticker API without API keys?"
    a: "Yes. The program reads public market data from Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. No exchange API key is required."
  - q: "How is the bid and ask spread calculated?"
    a: "The spread is the best ask price minus the best bid price. To express it in basis points, divide the spread by the midpoint and multiply by 10,000."
  - q: "Is the ticker stream a direct exchange WebSocket connection?"
    a: "No. The local server requests public REST data through the Siebly SDKs and sends periodic snapshots to browsers using Server-Sent Events. Use the crypto WebSocket API guide for direct exchange streams."
  - q: "What happens if one crypto exchange is unavailable?"
    a: "The API returns data from the other exchanges and marks the response as partial. If the failed exchange returned data within the previous minute, the server can include that earlier data marked as stale."
---

# Crypto ticker API in TypeScript for 10 exchanges {#crypto-ticker-api}

A **crypto ticker API** returns the current state of a cryptocurrency market: its price, best bid and ask prices, price change and trading volume. This guide builds a single TypeScript ticker API with [Siebly SDKs](https://siebly.io/) and Node.js. Each exchange returns different field names and units, so the program converts them into one consistent response for Hyperliquid and nine other exchanges.

## Crypto ticker data from 10 exchanges {#exchanges}

| Exchange | SDK package | Value for `--exchanges` | Bitcoin market | Quote currency |
| --- | --- | --- | --- | --- |
| Hyperliquid | `@siebly/hyperliquid-api` | `hyperliquid` | BTC perpetual | USDC |
| Binance | `binance` | `binance` | BTCUSDT Spot | USDT |
| Bybit | `bybit-api` | `bybit` | BTCUSDT Spot | USDT |
| OKX | `okx-api` | `okx` | BTC-USDT Spot | USDT |
| Bitget | `bitget-api` | `bitget` | BTCUSDT Spot | USDT |
| KuCoin | `kucoin-api` | `kucoin` | BTC-USDT Spot | USDT |
| Gate.io | `gateio-api` | `gateio` | BTC_USDT Spot | USDT |
| Coinbase | `coinbase-api` | `coinbase` | BTC-USD Spot | USD |
| Kraken | `@siebly/kraken-api` | `kraken` | XXBTZUSD Spot | USD |
| HTX | `@siebly/htx-api` | `htx` | btcusdt Spot | USDT |

Hyperliquid uses perpetual market data. Its `price` is the midpoint between the best bid and ask, or the mark price if there is no midpoint. The other nine exchanges use the last traded Spot price. Hyperliquid and Coinbase require an additional public order book request for each asset to retrieve the best bid and ask. If that optional request fails, the ticker is still returned with the bid and ask set to `null`.

## Install and get crypto tickers {#install}

Use Node.js 24 or later and install the SDKs:

```sh
mkdir crypto-ticker
cd crypto-ticker
npm init -y
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Copy the [complete program](#complete-program) into `crypto-ticker-api.mts` and run:

```sh
node crypto-ticker-api.mts snapshot
node crypto-ticker-api.mts snapshot --assets BTC,ETH --exchanges hyperliquid,binance,coinbase
node crypto-ticker-api.mts snapshot --assets BTC --format json
```

The default snapshot contains Bitcoin, Ethereum and Solana from all 10 exchanges. Each request accepts up to 10 assets. In the exchange status list, `fetchedAt` is the time the program received the data, not necessarily the time of the exchange's last trade.

## Crypto ticker response fields {#fields}

| Field | Meaning |
| --- | --- |
| `asset`, `exchange`, `symbol` | Common asset name, exchange and the exchange's own market symbol |
| `market`, `quote` | Perpetual or Spot market, and USD, USDC or USDT quote currency |
| `price` | Hyperliquid midpoint or mark price, or the last traded Spot price |
| `bid`, `ask` | Best bid and best ask prices |
| `spread` | Ask price minus bid price |
| `spreadBps` | Spread divided by the midpoint, multiplied by 10,000 |
| `change24hPercent` | Percentage change, where `1.5` means 1.5 per cent |
| `high24h`, `low24h` | Highest and lowest prices over the exchange's 24-hour period |
| `rangePositionPercent` | Position of the price between the low (0) and high (100), limited to that range |
| `volume24h` | 24-hour volume in the base asset |
| `quoteVolume24h` | 24-hour volume in the quote currency |

A field is `null` when the exchange does not provide it or the value cannot be calculated. Kraken Spot does not return a rolling 24-hour change in this ticker, so its `change24hPercent` is `null`. Its quote volume is an estimate calculated from the 24-hour volume and the 24-hour volume-weighted average price.

The JSON response also contains `summaries`. These group tickers by asset and quote currency and report the median, lowest and highest prices, the difference between those prices in basis points, and the exchange with the narrowest non-negative spread. The program does not convert between USD, USDC and USDT.

## Filter and sort crypto tickers {#filter}

```sh
node crypto-ticker-api.mts snapshot --assets BTC,ETH,SOL --sort spread
node crypto-ticker-api.mts snapshot --assets BTC --quote USDT --max-spread 5
node crypto-ticker-api.mts snapshot --assets BTC,ETH --sort change --format json
node crypto-ticker-api.mts snapshot --assets BTC --sort volume --format csv > btc-tickers.csv
```

Available sort orders are:

- `order`: the order of the assets and exchanges in your request.
- `change`: largest percentage change first.
- `volume`: largest quote volume first, grouped by quote currency.
- `spread`: narrowest bid and ask spread in basis points first.
- `exchange`: alphabetical order by exchange name.

Missing values appear last when sorting by change, volume or spread. The `--max-spread` filter removes tickers with missing or negative spreads. Saving tickers to CSV lets you open the result in a spreadsheet.

## Watch and record crypto tickers {#watch}

```sh
node crypto-ticker-api.mts watch --assets BTC,ETH --interval 10
node crypto-ticker-api.mts watch --assets BTC --interval 10 --count 6 --format json --out data/btc.jsonl
```

The watch command prints a new snapshot at each interval, starting the interval after the previous snapshot completes. Use `--count` to stop after a fixed number of snapshots, or press Ctrl+C. The `--out` option appends each snapshot as one JSON line. In JSON format, watch mode prints one snapshot per line.

## Run a local crypto ticker REST API {#rest-api}

```sh
node crypto-ticker-api.mts serve --port 8787 --cache 5
```

Open `http://127.0.0.1:8787` for a dashboard that refreshes every 10 seconds. From another terminal:

```sh
curl 'http://127.0.0.1:8787/api/tickers?assets=BTC,ETH&exchanges=hyperliquid,binance'
curl 'http://127.0.0.1:8787/api/tickers?assets=BTC&quote=USD&sort=spread'
curl 'http://127.0.0.1:8787/api/tickers.csv?assets=BTC' -o tickers.csv
curl 'http://127.0.0.1:8787/api/exchanges'
```

| Endpoint | Result |
| --- | --- |
| `GET /` | HTML dashboard |
| `GET /api/tickers` | JSON tickers, summaries and exchange status |
| `GET /api/tickers.csv` | CSV ticker data |
| `GET /api/stream` | Server-Sent Events stream |
| `GET /api/exchanges` | Supported exchanges and network |
| `GET /openapi.json` | OpenAPI description of the ticker endpoints |
| `GET /health` | Server health check |

The ticker endpoints accept `assets`, `exchanges`, `sort`, `quote` and `maxSpreadBps` query parameters. Invalid parameters return HTTP 400. If some exchanges fail, the API returns HTTP 200 with `partial` set to `true`. If every requested exchange is unavailable and no recent cached data exists, it returns HTTP 503.

The JSON ticker endpoint returns a weak ETag. Send that value in `If-None-Match` to receive HTTP 304 when the ticker data and exchange status have not changed, ignoring the response generation time and the change from fresh to cached.

The server listens only on `127.0.0.1` and is read-only.

## Stream crypto tickers with Server-Sent Events {#stream}

```sh
curl -N 'http://127.0.0.1:8787/api/stream?assets=BTC&exchanges=hyperliquid,binance'
```

Each `tickers` event contains the same JSON structure as the REST endpoint. The server sends the next event after the configured interval:

```sh
node crypto-ticker-api.mts serve --interval 10
```

Read the stream in a browser application:

```js
const stream = new EventSource(
  'http://127.0.0.1:8787/api/stream?assets=BTC&exchanges=hyperliquid,binance',
);

stream.addEventListener('tickers', (event) => {
  const snapshot = JSON.parse(event.data);
  for (const ticker of snapshot.tickers) {
    console.log(ticker.exchange, ticker.asset, ticker.price, ticker.spreadBps);
  }
});
```

The browser can read this stream from a page served by the same local server. The server does not enable cross-origin requests. It accepts up to 20 simultaneous streams and releases a connection when the client disconnects. For direct exchange subscriptions, see the [crypto WebSocket API guide](/guides/crypto-websocket-api).

## Cache crypto tickers and handle exchange errors {#cache}

The server caches each exchange's tickers for five seconds by default. Change this with `--cache`, or set `--cache 0` to disable reuse of fresh cached data. Concurrent requests for the same exchange and assets share one exchange request. The order of the assets does not affect the cache key.

If an exchange fails or times out, the server returns its previous cached data if that data is no more than 60 seconds old. The exchange status is then `stale`, and the original `fetchedAt` remains unchanged. CSV output also includes a `stale` column. Summaries exclude stale tickers. After 60 seconds, the failed exchange is marked `unavailable`.

If you are limiting requests to the exchanges, increase the cache lifetime and the stream interval rather than adding more clients. See [rate limits](/guides/rate-limits) for more details.

## Use the crypto ticker API as a library {#library}

Import the program from another `.mts` file:

```ts
import { createTickerService, parseQuery } from './crypto-ticker-api.mts';

const service = createTickerService({ ttlMs: 10000 });
const snapshot = await service.snapshot(
  parseQuery({
    assets: 'BTC,ETH',
    exchanges: 'hyperliquid,binance,okx',
    sort: 'spread',
  }),
);

console.log(snapshot.summaries);
```

## Get Hyperliquid Testnet tickers {#testnet}

```sh
node crypto-ticker-api.mts snapshot --testnet --assets BTC,ETH
node crypto-ticker-api.mts serve --testnet --port 8788
```

Testnet mode uses only Hyperliquid Testnet and rejects requests for other exchanges, keeping test and mainnet data separate. Put the command before its options when starting the server.

## Frequently asked questions {#faq}

### "What is a crypto ticker API?"

"A crypto ticker API returns a summary of a market, typically the latest price, best bid and ask, and trading statistics such as the 24-hour high, low and volume."

### "Can I use the crypto ticker API without API keys?"

"Yes. The program reads public market data from Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. No exchange API key is required."

### "How is the bid and ask spread calculated?"

"The spread is the best ask price minus the best bid price. To express it in basis points, divide the spread by the midpoint and multiply by 10,000."

### "Is the ticker stream a direct exchange WebSocket connection?"

"No. The local server requests public REST data through the Siebly SDKs and sends periodic snapshots to browsers using Server-Sent Events. Use the crypto WebSocket API guide for direct exchange streams."

### "What happens if one crypto exchange is unavailable?"

"The API returns data from the other exchanges and marks the response as partial. If the failed exchange returned data within the previous minute, the server can include that earlier data marked as stale."

## Complete crypto ticker API program {#complete-program}

<<< @/../examples/crypto-ticker-api.ts

## Related crypto ticker guides {#related}

- [Crypto price API](/guides/crypto-price-api): get current prices and compare exchanges.
- [Crypto order book API](/guides/crypto-order-book-api): retrieve market depth.
- [Crypto WebSocket API](/guides/crypto-websocket-api): subscribe directly to exchange streams.
- [Crypto watchlist API](/guides/crypto-watchlist-api): save assets and monitor price targets.
- [Siebly crypto exchange SDKs](https://siebly.com/): find the SDK for each exchange.
- [Crypto exchange API in TypeScript](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html): browse guides for all supported exchanges.
