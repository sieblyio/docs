---
title: "Self-hosted crypto exchange API service for 10 exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Build a self-hosted crypto exchange API service in TypeScript with Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. Serve cached prices and order books as JSON."
faq:
  - q: "What does the crypto exchange API service return?"
    a: "The service returns prices, 24-hour changes, quote volume and order books from Hyperliquid and nine other exchanges as JSON. Every exchange result has a status of fresh, cached, stale or unavailable."
  - q: "Does the crypto exchange API service need API keys?"
    a: "No. The service reads public market data only and cannot place orders or read private account balances."
  - q: "What happens when one crypto exchange is unavailable?"
    a: "The service returns a previous result marked as stale if that result is within the configured stale period. Otherwise it marks that exchange as unavailable. Other exchanges continue to return data, and HTTP 503 is returned only when every selected exchange is unavailable."
---

# Self-hosted crypto exchange API service for 10 exchanges {#market-data-service}

This reusable TypeScript module uses the [Siebly SDKs](https://siebly.io/) to build a self-hosted crypto exchange API for a web or mobile application. It reads prices and order books from Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX, and it can run as an HTTP server that serves a browser page.

## Install the SDKs {#market-data-install}

Use Node.js 24 or later.

```sh
mkdir exchange-market-data
cd exchange-market-data
npm init -y
npm pkg set type=module
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

| Exchange | SDK calls |
| --- | --- |
| Hyperliquid | `getPerpAssetContexts()`, `getOrderBook()` |
| Binance | `get24hrChangeStatistics()`, `getOrderBook()` |
| Bybit | `getTickers()`, `getOrderbook()` |
| OKX | `getTickers()`, `getOrderBook()` |
| Bitget | `getSpotTicker()`, `getSpotOrderBookDepth()` |
| KuCoin | `getTickers()`, `getOrderBookLevel100()` |
| Gate.io | `getSpotTicker()`, `getSpotOrderBook()` |
| Coinbase | `getPublicProducts()`, `getPublicProductBook()` |
| Kraken | `getAssetPairs()`, `getTicker()`, `getOrderBook()` |
| HTX | `getTickers()`, `get24hMarketSummary()`, `getMarketDepth()` |

Hyperliquid data comes from perpetual markets quoted in USDC. The other exchanges use Spot markets, quoted in USD on Coinbase and Kraken and in USDT elsewhere. The service keeps these fields in each result. For different market names, use the [crypto trading pairs API guide](/guides/crypto-trading-pairs-api).

## Run the service {#market-data-run}

Save the complete program below as `crypto-exchange-service.mts`, then run one of these commands:

```sh
node crypto-exchange-service.mts BTC,ETH,SOL
node crypto-exchange-service.mts BTC hyperliquid,binance,kraken
node crypto-exchange-service.mts --serve
```

With `--serve`, open [http://127.0.0.1:8080](http://127.0.0.1:8080) to load prices and order books in the browser. Other clients can call the JSON endpoints:

```sh
curl 'http://127.0.0.1:8080/api/tickers?assets=BTC,ETH&exchanges=hyperliquid,binance'
curl 'http://127.0.0.1:8080/api/orderbooks?asset=BTC'
curl 'http://127.0.0.1:8080/api/health'
```

| Endpoint | Response |
| --- | --- |
| `/api/tickers?assets=BTC,ETH` | Price, 24-hour change and quote volume for up to 10 assets. Assets without a price are listed under `missing`. |
| `/api/orderbooks?asset=BTC` | Up to 10 bid and ask levels and the bid-ask spread as a percentage. |
| `/api/health` | Active and queued requests, cache size, and request, failure and latency information for each exchange. |

The optional `exchanges` parameter accepts the names used in the command above. Invalid input returns HTTP 400. If some exchanges fail, the server still returns HTTP 200 with an individual status for every exchange. If every selected exchange is unavailable, it returns HTTP 503.

## Import the service into your application {#market-data-import}

Save this as `app.mts` beside the service file:

```typescript
import { createExchangeService } from './crypto-exchange-service.mts';

const exchanges = createExchangeService({
  cacheMs: 5_000,
  timeoutMs: 4_000,
  concurrency: 3,
});

const prices = await exchanges.getTickers('BTC,HYPE', ['hyperliquid', 'binance']);
for (const result of prices) {
  if (result.status === 'unavailable') {
    console.error(result.exchange, result.error);
    continue;
  }
  // Use stale data for display, but check the status before using it for trading.
  console.log(result.exchange, result.status, result.data);
}

const books = await exchanges.getOrderBooks('BTC', ['hyperliquid']);
console.log(books[0]?.data?.spreadPercent);
```

Run `node app.mts`. Create the service once when your application starts. Each service instance creates one REST client per exchange and reuses those clients.

## Caching, concurrency and exchange failures {#market-data-failures}

| Option | Default | Behaviour |
| --- | --- | --- |
| `cacheMs` | 10,000 | Return cached data for this many milliseconds. Results read from this cache have the status `cached`. |
| `staleMs` | 60,000 | After the cache expires, return the previous data as `stale` for up to this many additional milliseconds if a new request fails. |
| `timeoutMs` | 8,000 | Stop waiting for an exchange operation after this time. The underlying SDK request continues until it finishes or reaches the SDK's own timeout. |
| `concurrency` | 5 | Maximum number of exchange operations running at once within the service. |
| `maxCacheEntries` | 200 | Maximum number of cached ticker responses and, separately, cached order books. The least recently used entry is removed first. |

Identical requests that arrive while a request is still running share its result. The service retries a read once after a delay of 250 to 499 milliseconds when the error is an HTTP 5xx response or a recognised network error. HTTP 429 and 418 pause that exchange for 30 seconds without an immediate retry. Three consecutive failures also pause it for 30 seconds. After the pause, the next request tests the exchange again.

An invalid market on an exchange counts as a failed request for order books, so choose listed markets before polling. Each response includes `receivedAt`, which is the time the service received the data.

## Deploy the market data service {#market-data-deploy}

The server listens on `127.0.0.1`. Set `PORT` to change the port. To require a token for the JSON endpoints, set `EXCHANGE_SERVICE_TOKEN` on the server and send `Authorization: Bearer <token>` from your backend. The built-in browser page does not send a token, so use that page for local testing and keep the token out of public frontend code.

Use a reverse proxy for HTTPS and connect your own frontend through an authenticated backend. The cache is held in memory, so each server process has its own copy. For continuous updates, use the [crypto WebSocket API guide](/guides/crypto-websocket-api). To add account balances or orders, follow the [crypto portfolio API guide](https://docs.siebly.com/hyperliquid/guides/crypto-portfolio-api.html) and the [crypto trading API guide](/guides/crypto-trading-api). For those requests, use dedicated keys with strict IP whitelists wherever supported, grant only the minimum required permissions and disable withdrawals.




## Crypto exchange API service questions {#faq}

### What does the crypto exchange API service return?

The service returns prices, 24-hour changes, quote volume and order books from Hyperliquid and nine other exchanges as JSON. Every exchange result has a status of fresh, cached, stale or unavailable.

### Does the crypto exchange API service need API keys?

No. The service reads public market data only and cannot place orders or read private account balances.

### What happens when one crypto exchange is unavailable?

The service returns a previous result marked as stale if that result is within the configured stale period. Otherwise it marks that exchange as unavailable. Other exchanges continue to return data, and HTTP 503 is returned only when every selected exchange is unavailable.

To estimate buy and sell execution from order books, or fall back to another exchange when one has insufficient liquidity, see [order estimates across 10 crypto exchange APIs](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html#estimate-orders).

## Complete market data service program {#market-data-program}

<details>
<summary>Show crypto-exchange-service.mts</summary>

<<< @/../examples/crypto-exchange-service.ts

</details>

## Use Hyperliquid or a single exchange {#related-sdks}

For a single exchange, start with the [Hyperliquid TypeScript and JavaScript SDK](https://docs.siebly.com/hyperliquid/). The [crypto exchange API guide](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html) compares SDK calls across all 10 exchanges, and [Siebly.io](https://siebly.io/) and [Siebly.com](https://siebly.com/) list the available SDKs.

## Crypto exchange webhooks {#crypto-webhooks-api}

The [crypto webhooks guide](/guides/crypto-webhooks-api) sends signed HTTP requests when prices or exchange availability change on 10 exchanges.
