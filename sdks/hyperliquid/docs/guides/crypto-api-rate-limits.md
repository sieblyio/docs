---
title: "Crypto API rate limits in TypeScript: queues and retries for 10 exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Handle crypto exchange API rate limits in TypeScript and Node.js. Queue and cache public market data requests, read rate-limit headers and retry HTTP 429 responses on Hyperliquid, Binance and eight other exchanges."
faq:
  - q: "What happens when a crypto exchange API rate limit is exceeded?"
    a: "Most exchanges return HTTP 429. Some report the limit in the JSON response with HTTP 200, such as Bybit's retCode 10006. The program on this page checks both the HTTP status and the response body."
  - q: "Do public crypto API requests have rate limits?"
    a: "Yes. Public market data requests still count towards exchange limits, which are often applied per IP address."
  - q: "How long should I wait after a crypto API returns HTTP 429?"
    a: "Wait for the time given in the Retry-After header when the exchange sends one. Otherwise, use exponential backoff with jitter and limit the number of retries."
  - q: "Can several Node.js processes share this rate limiter?"
    a: "The limiter keeps its counters in memory. Divide the budget between processes that share an IP address, or have those processes call one shared server running the limiter."
  - q: "Does this rate limiter retry orders?"
    a: "No. It accepts public market data GET requests and Hyperliquid POST requests to /info, and rejects other requests before sending them."
---

# Crypto API rate limits in TypeScript for 10 exchanges {#crypto-api-rate-limits}

Crypto exchanges restrict how many API requests an IP address or account can send in a given period. The [Siebly SDKs](https://siebly.io/) accept a `customFetchFn` option, which lets one TypeScript program apply a separate request queue to each of 10 exchanges. The program below reads best bids and asks, caches the results and retries read requests when an exchange throttles them.

## Install the crypto API rate limiter {#install}

Use Node.js 22.18 or newer, or Node.js 24 or newer.

```sh
mkdir crypto-api-rate-limits
cd crypto-api-rate-limits
npm init -y
npm pkg set type=module
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `crypto-api-rate-limits.mts`. No API keys are required.

## Fetch quotes with per-exchange request queues {#quotes}

```sh
node crypto-api-rate-limits.mts quotes BTC,ETH
node crypto-api-rate-limits.mts quotes BTC --exchanges hyperliquid,binance,kraken --repeat 3
node crypto-api-rate-limits.mts quotes BTC --testnet
```

Each exchange has a first-in, first-out queue and processes one HTTP request at a time. Different exchanges run in parallel. Each quote contains the bid, ask and quote currency, and the final statistics show request counts and response headers. If an exchange fails, its quote contains an `error` field. The command exits with code 1 after the other exchanges finish.

`--testnet` reads Hyperliquid Testnet data. The program reads Hyperliquid perpetual markets and Spot markets on the other nine exchanges.

## Default request budgets {#budgets}

These are the program's default settings. They can be changed in `DEFAULT_LIMITS` or through the `exchanges` option. Each retry consumes another unit or weight charge.

| Exchange | SDK | Units per 60 seconds | Time between request starts |
| --- | --- | --- | --- |
| Hyperliquid | [`@siebly/hyperliquid-api`](https://docs.siebly.com/hyperliquid/) | 600 weight | 100 ms |
| Binance | [`binance`](https://docs.siebly.com/binance/) | 120 requests | 250 ms |
| Bybit | [`bybit-api`](https://docs.siebly.com/bybit/) | 120 requests | 250 ms |
| OKX | [`okx-api`](https://docs.siebly.com/okx/) | 120 requests | 250 ms |
| Bitget | [`bitget-api`](https://docs.siebly.com/bitget/) | 120 requests | 250 ms |
| KuCoin | [`kucoin-api`](https://docs.siebly.com/kucoin/) | 120 requests | 250 ms |
| Gate.io | [`gateio-api`](https://docs.siebly.com/gateio/) | 120 requests | 250 ms |
| Coinbase | [`coinbase-api`](https://docs.siebly.com/coinbase/) | 120 requests | 250 ms |
| Kraken | [`@siebly/kraken-api`](https://docs.siebly.com/kraken/) | 60 requests | 1000 ms |
| HTX | [`@siebly/htx-api`](https://docs.siebly.com/htx/) | 120 requests | 250 ms |

Set a different interval for the selected command with `--min-interval`, in milliseconds:

```sh
node crypto-api-rate-limits.mts quotes BTC,ETH,SOL --exchanges okx,kraken --min-interval 1500
```

Each queue holds at most 100 requests, including the active one. Further requests fail immediately. If a request would have to wait more than 30 seconds, the program returns an error instead of leaving the caller waiting.

Hyperliquid allows 1200 REST weight per minute for each IP address. Bybit allows 600 HTTP requests per five seconds per IP by default. Binance Spot publishes its request-weight limits through the exchange information endpoint; see [Binance API rate limits](https://docs.siebly.com/binance/guides/rate-limits.html). Leave capacity for other applications running behind the same IP address.

## Count Hyperliquid request weights {#hyperliquid}

Hyperliquid charges weight 2 for `l2Book` and `allMids`, and weight 20 for most other info requests. The first order book request also loads market metadata, so creating a new reader for every quote uses considerably more weight. Create the reader once and reuse it.

For several Hyperliquid prices, request all mid prices in one call:

```sh
node crypto-api-rate-limits.mts mids BTC,ETH,SOL,HYPE
```

`getAllMids()` sends one request with weight 2. For direct calls through the Hyperliquid client, it reserves weight 120 for candle and history endpoints, whose weight depends on the number of returned items. The [Hyperliquid API rate limits guide](/guides/rate-limits) describes the remaining WebSocket and account limits.

## Detect HTTP 429 and rate-limit errors in JSON {#errors}

```text
HTTP 429
Bybit: {"retCode":10006,"retMsg":"Too many visits!"}
```

The transport retries HTTP 429, 502, 503 and 504 responses and network failures. It also retries these exchange-specific rate-limit responses:

| Exchange | Rate-limit response |
| --- | --- |
| Bybit | `retCode` 10006 |
| OKX | `code` 50011 |
| KuCoin | `code` 429000 |
| Bitget | `code` 429 |
| Gate.io | `label` `TOO_MANY_REQUESTS` |
| Kraken | `EAPI:Rate limit exceeded`, `EGeneral:Too many requests` or `EService: Throttled` |
| HTX | `code` 1006 |

There are two retries by default after the initial request. The delay starts at 500 milliseconds, doubles for the next retry and adds up to 500 milliseconds of jitter. The base delay is capped at eight seconds. If the exchange supplies `Retry-After`, as seconds or an HTTP date, the cooldown is at least that long; the program returns an error when this exceeds 30 seconds. KuCoin's `gw-ratelimit-reset`, Bybit's `x-bapi-limit-reset-timestamp` and Gate.io's `x-gate-ratelimit-reset-timestamp` headers can also extend the cooldown.

Binance HTTP 418 indicates an IP ban. The program stops sending Binance requests until the `Retry-After` period ends, or for two minutes if that header is absent. Bybit HTTP 403 with `access too frequent` stops the Bybit queue for at least ten minutes. Neither response is retried by this program. Other client errors, such as HTTP 400 for an invalid symbol, are returned without a retry.

## Slow down using rate-limit headers {#headers}

The statistics record the rate-limit headers from the latest response. Some headers pause the next request before the exchange rejects it:

| Exchange | Condition in the program | Pause |
| --- | --- | --- |
| Binance | `x-mbx-used-weight-1m` is at least 4800 | Until the next UTC minute |
| Bybit | `x-bapi-limit-status` is 0 | Until `x-bapi-limit-reset-timestamp` |
| KuCoin | `gw-ratelimit-remaining` is at most 100 | `gw-ratelimit-reset` milliseconds |
| Gate.io | `x-gate-ratelimit-requests-remain` is at most 10 | Until after `x-gate-ratelimit-reset-timestamp` |
| Bitget | `x-mbx-used-remain-limit` is 0 | Two seconds |

These thresholds are settings in the example. Requests to exchanges that send no usage headers still pass through the same queue and budget checks.

## Cache repeated requests and poll exchanges {#cache}

Successful quotes remain cached for five seconds, and the cache stores up to 500 quotes. Concurrent calls for the same exchange and asset share one pending request. Each result's `source` is `network`, `shared` or `cache`. Failed requests are not cached. Use `--cache 0` to disable the stored cache; concurrent identical calls still share a request.

```sh
node crypto-api-rate-limits.mts poll BTC,ETH --rounds 3 --interval 10
node crypto-api-rate-limits.mts quotes BTC --exchanges hyperliquid,coinbase --cache 0
```

The polling command waits 10 seconds after completing a round before starting the next one. For prices that must update continuously, use [crypto WebSocket APIs](/guides/crypto-websocket-api).

## Share one rate limiter through an HTTP server {#serve}

```sh
node crypto-api-rate-limits.mts serve --port 8080
```

In another terminal:

```sh
curl 'http://127.0.0.1:8080/quotes?assets=BTC,ETH&exchanges=hyperliquid,binance'
curl 'http://127.0.0.1:8080/stats'
```

The server listens on `127.0.0.1`. All callers use the same queues and cache. `/quotes` returns HTTP 503 if every requested quote fails and HTTP 200 if at least one succeeds. Limit the server to selected exchanges with `--exchanges hyperliquid,binance`. Stop it with Ctrl+C.

## Import the rate-limited SDK clients {#import}

```ts
import { createRateLimitedReader } from './crypto-api-rate-limits.mts';

const reader = createRateLimitedReader({
  cacheMs: 3000,
  maxRetries: 2,
  exchanges: {
    hyperliquid: { maxUnits: 300 },
    binance: { maxUnits: 60, minIntervalMs: 500 },
  },
});

try {
  const quotes = await reader.quotes(['BTC'], ['hyperliquid', 'binance']);
  console.log(quotes);
  console.log(await reader.clients.okx.getOrderBook({ instId: 'BTC-USDT', sz: '5' }));
  console.log(reader.stats(['hyperliquid', 'binance', 'okx']));
} finally {
  reader.close();
}
```

Calls made directly through `reader.clients` pass through the same transport queue, but only `quote()`, `quotes()` and `hyperliquidMids()` use the reader's cache. `close()` aborts active and queued requests.

This program only permits read requests. If you build a separate client for trading, use API keys with strict IP whitelists and the minimum required permissions, and check an order's status after a timeout before submitting it again.

## Crypto API rate limit questions {#faq}

### What happens when a crypto exchange API rate limit is exceeded?

Most exchanges return HTTP 429. Some report the limit in the JSON response with HTTP 200, such as Bybit's retCode 10006. The program on this page checks both the HTTP status and the response body.

### Do public crypto API requests have rate limits?

Yes. Public market data requests still count towards exchange limits, which are often applied per IP address.

### How long should I wait after a crypto API returns HTTP 429?

Wait for the time given in the Retry-After header when the exchange sends one. Otherwise, use exponential backoff with jitter and limit the number of retries.

### Can several Node.js processes share this rate limiter?

The limiter keeps its counters in memory. Divide the budget between processes that share an IP address, or have those processes call one shared server running the limiter.

### Does this rate limiter retry orders?

No. It accepts public market data GET requests and Hyperliquid POST requests to /info, and rejects other requests before sending them.

## Complete crypto API rate limits program {#complete-program}

<<< @/../examples/crypto-api-rate-limits.ts

## Related guides {#related}

- [Hyperliquid API rate limits](/guides/rate-limits): Hyperliquid REST, WebSocket and signed action limits.
- [Crypto exchange API status](/guides/crypto-exchange-status-api): availability, maintenance and latency.
- [Hyperliquid API errors](/guides/errors): diagnose and handle rejected requests.
- [Crypto exchange API in TypeScript](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html): REST and WebSocket clients.
- [Siebly crypto exchange SDKs](https://siebly.com/): download the SDK for each exchange.
- [Hyperliquid API integration on Siebly](https://siebly.io/sdk/hyperliquid/javascript/tutorial): build a Hyperliquid data application.
