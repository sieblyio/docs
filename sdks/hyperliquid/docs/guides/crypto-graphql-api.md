---
title: "Crypto GraphQL API in TypeScript for 10 Exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Build a self-hosted crypto GraphQL API with TypeScript and Node.js. Query live prices, OHLCV candles, Hyperliquid funding rates and open interest across 10 cryptocurrency exchanges."
faq:
  - q: "How do I build a crypto GraphQL API?"
    a: "Install graphql and the Siebly TypeScript SDKs, then run the complete server in this guide. It creates a GraphQL endpoint at POST /graphql for prices and historical candles from Hyperliquid and nine other exchanges."
  - q: "Do I need API keys for this crypto GraphQL API?"
    a: "No. The server uses public market data from all ten exchanges. You can add your own access token to restrict who can call the GraphQL server."
  - q: "Can I query Hyperliquid funding rates with GraphQL?"
    a: "Yes. The hyperliquid query returns the current funding rate, open interest, mark price, midpoint price and oracle price for Hyperliquid perpetual markets."
  - q: "What happens if one crypto exchange is unavailable?"
    a: "The prices query returns data from the other exchanges and adds an entry to its issues field for the exchange that failed."
  - q: "Can this GraphQL API place orders?"
    a: "No. This server is read-only and supports queries only."
---

# Crypto GraphQL API in TypeScript for 10 Exchanges {#crypto-graphql-api}

Build a **crypto GraphQL API** that returns cryptocurrency prices, candlestick data and Hyperliquid perpetual market data through one endpoint. Choose only the fields your application needs, and query several exchanges in a single request. The server uses the open-source [Siebly](https://siebly.io/) TypeScript SDKs and [GraphQL.js](https://github.com/graphql/graphql-js).

| Exchange | SDK package | Value for Exchange | Prices | Candles |
| --- | --- | --- | --- | --- |
| Hyperliquid | `@siebly/hyperliquid-api` | `HYPERLIQUID` | Perpetual, USDC | Perpetual, USDC |
| Binance | `binance` | `BINANCE` | Spot, USDT | Spot, USDT |
| Bybit | `bybit-api` | `BYBIT` | Spot, USDT | Spot, USDT |
| OKX | `okx-api` | `OKX` | Spot, USDT | Spot, USDT |
| Bitget | `bitget-api` | `BITGET` | Spot, USDT | Spot, USDT |
| KuCoin | `kucoin-api` | `KUCOIN` | Spot, USDT | Spot, USDT |
| Gate.io | `gateio-api` | `GATEIO` | Spot, USDT | Spot, USDT |
| Coinbase | `coinbase-api` | `COINBASE` | Spot, USD | Spot, USD |
| Kraken | `@siebly/kraken-api` | `KRAKEN` | Spot, USD | Spot, USD |
| HTX | `@siebly/htx-api` | `HTX` | Spot, USDT | Perpetual, USDT |

## Install the SDKs and start the GraphQL server {#install}

Use Node.js 24 or later:

```sh
mkdir crypto-graphql
cd crypto-graphql
npm init -y
npm install graphql@^16 @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `crypto-graphql-api.mts` and start it:

```sh
node crypto-graphql-api.mts
```

The server listens at `http://127.0.0.1:4000/graphql`. Use `--port 4001` to choose another port. To print the GraphQL schema definition without starting the server, run:

```sh
node crypto-graphql-api.mts --schema
```

## Query crypto prices from multiple exchanges {#prices}

Save this request as `prices.json`:

```json
{
  "query": "query Prices($assets: [String!]!) { prices(assets: $assets) { tickers { asset exchange price quote } summaries { asset quote median lowest highest count } issues { exchange asset code message } } }",
  "variables": {
    "assets": ["BTC", "ETH"]
  }
}
```

Send the request from another terminal:

```sh
curl http://127.0.0.1:4000/graphql -H 'Content-Type: application/json' --data-binary @prices.json
```

The `prices` query accepts up to ten assets and asks every available exchange unless you pass an `exchanges` list. It sends one ticker request per exchange for the requested assets, unless the result is already cached.

Each ticker contains its own quote currency and market type. The `summaries` field groups prices by asset and quote currency before calculating the median, lowest and highest prices. The server does not convert between USD, USDC and USDT.

To return only prices quoted in US dollars:

```graphql
query {
  prices(assets: ["BTC", "ETH"], quote: USD) {
    tickers {
      asset
      exchange
      price
      fetchedAt
    }
    summaries {
      asset
      median
    }
  }
}
```

Hyperliquid prices use the midpoint between the best bid and best ask, falling back to the mark price. The other exchanges use their latest traded price. `fetchedAt` is the time the server retrieved the ticker.

## Query Hyperliquid funding rates and open interest {#hyperliquid}

The [Hyperliquid API](https://docs.siebly.com/hyperliquid/) returns perpetual market data through `getPerpAssetContexts()`. Request funding, open interest and reference prices in the same GraphQL query:

```graphql
query {
  hyperliquid(coins: ["BTC", "ETH", "HYPE", "kPEPE", "xyz:TSLA"]) {
    coin
    markPrice
    midPrice
    oraclePrice
    fundingRate
    openInterest
    volume24h
  }
}
```

Hyperliquid coin names are case-sensitive in this query. Include the DEX name for a HIP-3 market, such as `xyz:TSLA`. You can request up to ten coins across three perpetual DEXs, including the default DEX.

`fundingRate` is the decimal funding rate returned by Hyperliquid. `openInterest` is denominated in the base asset, and `volume24h` is the 24-hour notional volume.

To use Hyperliquid Testnet data, start a separate server with:

```sh
node crypto-graphql-api.mts --testnet --port 4001
```

In Testnet mode, only Hyperliquid is available.

## Query historical crypto candles with GraphQL {#candles}

Use GraphQL aliases to compare candles from several exchanges in one request:

```graphql
query {
  hyperliquid: candles(asset: "BTC", exchange: HYPERLIQUID, interval: H1, limit: 24) {
    quote
    market
    candles {
      time
      open
      high
      low
      close
      volume
    }
    issues {
      code
      message
    }
  }
  binance: candles(asset: "BTC", exchange: BINANCE, interval: H1, limit: 24) {
    candles {
      time
      close
      volume
    }
  }
}
```

Candles are returned from oldest to newest. Only completed candles aligned to UTC are included. The current, unfinished interval is excluded.

| Interval | Length |
| --- | --- |
| `M1` | 1 minute |
| `M5` | 5 minutes |
| `M15` | 15 minutes |
| `H1` | 1 hour |
| `H4` | 4 hours |
| `D1` | 1 day |

The default is 24 hourly Hyperliquid candles. The maximum limit is 100, except for HTX daily candles (30) and Coinbase four-hour candles (72). HTX daily candles are assembled from four-hour candles, and Coinbase four-hour candles are assembled from hourly candles. If any part is missing, the server omits that candle and reports incomplete data.

## Get prices and candles for several assets {#nested}

The `assets` query groups related data under each cryptocurrency:

```graphql
fragment PriceFields on Ticker {
  exchange
  price
  quote
}

query {
  assets(symbols: ["BTC", "ETH", "SOL"]) {
    symbol
    prices(exchanges: [HYPERLIQUID, BINANCE, COINBASE]) {
      tickers {
        ...PriceFields
      }
    }
    candles(exchange: HYPERLIQUID, interval: D1, limit: 7) {
      candles {
        time
        close
      }
    }
  }
}
```

Within one request, the server combines nested price requests for the same exchange, in batches of up to ten assets. It also caches successful results for ten seconds and shares identical requests that are already in progress.

## Call the crypto GraphQL API from JavaScript {#javascript}

Save this as `client.mjs`:

```js
const query = `
  query {
    prices(assets: ["BTC"], exchanges: [HYPERLIQUID, BINANCE]) {
      tickers { exchange price quote }
      issues { exchange message }
    }
  }
`;

const response = await fetch("http://127.0.0.1:4000/graphql", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ query }),
});
const result = await response.json();
if (!response.ok || result.errors?.length) {
  console.error(result.errors ?? response.status);
} else {
  console.table(result.data.prices.tickers);
}
```

Run `node client.mjs`. Apollo Client, urql and other GraphQL clients can use the same JSON POST endpoint. Send each nested query as the `query` property of a JSON object, as shown in the first request.

To allow a browser application to call the server, specify its origin:

```sh
node crypto-graphql-api.mts --cors http://localhost:5173
```

## Handle GraphQL errors and missing market data {#errors}

Price and candle queries return an `issues` list when an exchange fails or data is missing.

| Code | Meaning |
| --- | --- |
| `EXCHANGE_UNAVAILABLE` | The exchange request failed or returned no usable candle data |
| `MARKET_NOT_FOUND` | The exchange did not return a valid price for the asset |
| `INCOMPLETE_DATA` | One or more completed candles are missing |

Invalid arguments produce a GraphQL error with `extensions.code` set to `BAD_USER_INPUT`. Errors that occur during execution can return HTTP 200 alongside a GraphQL `errors` list, so check that list as well as the HTTP status.

## Secure and limit the GraphQL server {#security}

The server binds to the loopback address by default and rejects browser requests unless their origin matches `--cors`.

- Request bodies are limited to 32 KB.
- A query document is limited to 2,000 tokens, 200 fields and a depth of 10.
- Each request can execute up to 60 price, candle and Hyperliquid market data fields.
- The server accepts up to 20 concurrent requests and does not accept batch request arrays.
- Mutations and subscriptions are not supported.

To listen on another network interface, set an access token of at least 24 characters before starting the server:

```sh
export CRYPTO_GRAPHQL_TOKEN="$(openssl rand -hex 32)"
node crypto-graphql-api.mts --host 0.0.0.0
```

Clients must then send `Authorization: Bearer <token>`. Use HTTPS through a reverse proxy when exposing the server beyond your own machine, and add request rate limiting at that proxy. If you extend this server to use exchange API keys or wallet signing, use strict IP whitelists where supported and grant only the minimum permissions required.

For a ready-made GraphQL server with order books, subscriptions and a GraphiQL playground, see [crypto-graphql-api on GitHub](https://github.com/harbourlark/crypto-graphql-api).

## Frequently asked questions {#faq}

### How do I build a crypto GraphQL API?

Install graphql and the Siebly TypeScript SDKs, then run the complete server in this guide. It creates a GraphQL endpoint at POST /graphql for prices and historical candles from Hyperliquid and nine other exchanges.

### Do I need API keys for this crypto GraphQL API?

No. The server uses public market data from all ten exchanges. You can add your own access token to restrict who can call the GraphQL server.

### Can I query Hyperliquid funding rates with GraphQL?

Yes. The hyperliquid query returns the current funding rate, open interest, mark price, midpoint price and oracle price for Hyperliquid perpetual markets.

### What happens if one crypto exchange is unavailable?

The prices query returns data from the other exchanges and adds an entry to its issues field for the exchange that failed.

### Can this GraphQL API place orders?

No. This server is read-only and supports queries only.

## Complete crypto GraphQL API program {#complete-program}

<<< @/../examples/crypto-graphql-api.ts

## Related guides {#related}

- [Crypto price API](/guides/crypto-price-api): get current prices from ten exchanges.
- [Historical crypto data API](/guides/historical-crypto-data-api): download longer price histories.
- [Crypto WebSocket API](/guides/crypto-websocket-api): stream live prices.
- [Binance API documentation](https://docs.siebly.com/binance/): read Binance market data.
- [Siebly crypto exchange SDKs](https://siebly.com/): explore all ten TypeScript SDKs.
- [Siebly Hyperliquid SDK](https://siebly.io/sdk/hyperliquid/javascript): get started with Hyperliquid in JavaScript.
