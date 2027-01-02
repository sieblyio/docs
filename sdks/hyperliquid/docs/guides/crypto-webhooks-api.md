---
title: "Crypto Webhooks in TypeScript for 10 Exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Build crypto webhooks with TypeScript and the Siebly SDKs. Send signed market and account events from Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX, verify requests and retry failed deliveries."
faq:
  - q: "Does Hyperliquid or another crypto exchange send webhooks?"
    a: "This program creates its own webhooks by polling exchange APIs. It sends signed HTTP POST requests to URLs that you configure, using the same event format for Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX."
  - q: "Can I use crypto webhooks without an API key?"
    a: "Yes. The program reads public market data. Hyperliquid fills and positions need only the public address of the main account, supplied with --user."
  - q: "How do I verify a crypto webhook signature?"
    a: "Compute the HMAC-SHA256 of the X-Crypto-Timestamp header, a full stop and the raw request body. Compare the result with X-Crypto-Signature using a constant-time comparison, and reject timestamps more than five minutes old."
  - q: "What happens if my crypto webhook receiver is down?"
    a: "The sender keeps each pending event in a JSON state file and retries it with an increasing delay. After six failed attempts, the delivery is marked as dead and can be queued again with the retry command."
  - q: "Can the same crypto webhook event arrive twice?"
    a: "Yes. If the receiver stores an event but the sender does not receive its response, the sender retries with the same event ID. The included receiver stores up to 10,000 events and ignores IDs it has already saved."
  - q: "What is the difference between crypto webhooks and WebSockets?"
    a: "A WebSocket keeps a connection open and sends messages as the exchange publishes them. A webhook sends an HTTP request to your application for each event. For lower-latency data, use the crypto WebSocket API."
---

# Crypto webhooks in TypeScript for 10 exchanges {#crypto-webhooks-api}

This TypeScript program monitors 10 crypto exchange APIs and sends HTTP webhooks when prices change, an exchange stops responding or a Hyperliquid account gets a new fill. Each receiving application can subscribe to selected events and exchanges. The sender saves events to disk before sending them, signs every request and retries failed deliveries.

The program uses the [Siebly crypto exchange SDKs](https://siebly.io/), including the [Hyperliquid TypeScript SDK](https://docs.siebly.com/hyperliquid/guides/hyperliquid-api-nodejs.html). It needs no exchange API key or private wallet key.

## Crypto webhook sources and SDKs {#exchanges}

| Exchange | SDK package | Price data |
| --- | --- | --- |
| Hyperliquid | `@siebly/hyperliquid-api` | Perpetual prices from `RestClient.getPerpAssetContexts()` |
| Binance | `binance` | Spot prices from `MainClient.get24hrChangeStatistics()` |
| Bybit | `bybit-api` | Spot prices from `RestClientV5.getTickers()` |
| OKX | `okx-api` | Spot prices from `RestClient.getTickers()` |
| Bitget | `bitget-api` | Spot prices from `RestClientV2.getSpotTicker()` |
| KuCoin | `kucoin-api` | Spot prices from `SpotClient.getTickers()` |
| Gate.io | `gateio-api` | Spot prices from `RestClient.getSpotTicker()` |
| Coinbase | `coinbase-api` | Spot prices from `CBAdvancedTradeClient.getPublicProducts()` |
| Kraken | `@siebly/kraken-api` | Spot prices from `SpotClient.getTicker()` |
| HTX | `@siebly/htx-api` | Spot prices from `SpotClient.getTickers()` and `SpotClient.get24hMarketSummary()` |

Hyperliquid quotes are in USDC. Coinbase and Kraken quotes are in USD, and the other exchanges use USDT. Each price event includes its own `quote` field, and the program compares prices only within the same exchange.

## Install the SDKs and run a local webhook demo {#install}

Use Node.js 24 or later:

```sh
mkdir crypto-webhooks
cd crypto-webhooks
npm init -y
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `crypto-webhooks-api.mts` and run:

```sh
node crypto-webhooks-api.mts demo --assets BTC,ETH
node crypto-webhooks-api.mts demo --exchanges hyperliquid,binance --assets BTC
```

The demo reads current prices and sends one `webhook.test` event per exchange to a receiver inside the same process. The receiver returns HTTP 503 to the first request, and the sender retries it. The demo then sends a duplicate event, which returns HTTP 204 without storing another copy, and an event with an invalid signature, which returns HTTP 401.

## Configure crypto webhook subscribers {#subscribers}

Create the subscriber configuration and a signing secret:

```sh
node crypto-webhooks-api.mts init
export CRYPTO_WEBHOOK_SECRET="$(openssl rand -hex 32)"
```

This creates `crypto-webhooks.json` with two subscribers pointing to a local receiver. Edit the file to send events to your own services:

```json
[
  {
    "id": "application",
    "url": "http://127.0.0.1:8787/webhook",
    "secretEnv": "CRYPTO_WEBHOOK_SECRET",
    "events": [
      "price.changed",
      "price.missing",
      "price.restored",
      "exchange.unavailable",
      "exchange.recovered",
      "hyperliquid.market.listed",
      "hyperliquid.market.delisted",
      "hyperliquid.funding.changed",
      "webhook.test"
    ]
  },
  {
    "id": "hyperliquid-account",
    "url": "http://127.0.0.1:8787/webhook",
    "secretEnv": "CRYPTO_WEBHOOK_SECRET",
    "events": ["hyperliquid.fill", "hyperliquid.position.changed"],
    "exchanges": ["hyperliquid"]
  }
]
```

`events` is required. Omit `exchanges` to receive matching events from all selected exchanges. Exchange identifiers are `hyperliquid`, `binance`, `bybit`, `okx`, `bitget`, `kucoin`, `gateio`, `coinbase`, `kraken` and `htx`.

Remote subscriber URLs must use HTTPS. The program allows HTTP only for localhost receivers and does not follow redirects. Store each signing secret in the environment variable named by `secretEnv`, with at least 32 bytes. Generate a separate secret for each service, restrict the sender server and receiver to strict IP whitelists, and give each service access only to the webhook events it needs. Keep the signing secrets and state files out of version control.

## Run the crypto webhook sender and receiver {#run}

In one terminal, export `CRYPTO_WEBHOOK_SECRET` and start the receiver:

```sh
node crypto-webhooks-api.mts receive --port 8787
```

In a second terminal in the same directory, export the same secret. You can read it into the second terminal without adding it to your shell history:

```sh
read -rsp "Webhook secret: " CRYPTO_WEBHOOK_SECRET && echo && export CRYPTO_WEBHOOK_SECRET
node crypto-webhooks-api.mts test
node crypto-webhooks-api.mts watch --assets BTC,ETH --threshold 1 --interval 60
```

The receiver listens on `127.0.0.1` and saves verified events to `crypto-webhooks-received.json`. To receive events on another server, put an HTTPS reverse proxy in front of it and point the subscriber URL to that proxy.

`watch` checks the exchanges every 60 seconds by default. Use `collect` for a single check followed by delivery:

```sh
node crypto-webhooks-api.mts collect --exchanges hyperliquid --testnet --state hyperliquid-testnet.json
```

The state file records the selected exchanges, assets, network and account. Pass the same options whenever you reuse a state file, or choose another `--state` file. A lock file prevents two sender processes from writing to the same state. Press Ctrl+C to stop the sender and remove its lock. If the process is killed before it can clean up, remove the `.lock` file only after confirming that the process has stopped.

## Crypto webhook event types {#events}

| Event | Sent when |
| --- | --- |
| `price.changed` | A price differs by at least `--threshold` per cent from the last price recorded for that event. The default is 1 per cent. |
| `price.missing` | A previously priced asset is missing from a successful exchange response. |
| `price.restored` | A price returns for an asset that was missing. |
| `exchange.unavailable` | The price request for an exchange fails or times out. The program sends this once until the exchange recovers. |
| `exchange.recovered` | An unavailable exchange returns price data again. |
| `hyperliquid.market.listed` | A native Hyperliquid perpetual market appears or becomes active again. |
| `hyperliquid.market.delisted` | A native Hyperliquid perpetual market is no longer active. |
| `hyperliquid.funding.changed` | Funding for a selected Hyperliquid asset changes between positive, negative and zero. |
| `hyperliquid.fill` | `--user` is supplied and Hyperliquid reports a new fill for that account. |
| `hyperliquid.position.changed` | A native Hyperliquid perpetual position opens, changes size or closes for `--user`. |
| `webhook.test` | You run `demo` or `test`. |

The first successful price request stores a baseline. A later price event updates that baseline to the new price, so several small movements can accumulate into one event. If an exchange request fails, the program retains its previous prices and does not report those assets as missing.

Each request body contains `id`, `type`, `exchange`, `createdAt`, `network` and `data`. Multiple subscribers to the same event receive the same event ID.


## Send Hyperliquid fill and position webhooks {#hyperliquid-account}

Pass the main account's public address:

```sh
node crypto-webhooks-api.mts watch --exchanges hyperliquid --state hyperliquid-account.json --user 0x0000000000000000000000000000000000000000
```

Replace the example address with the account you want to monitor. The sender calls `getUserFillsByTime()` and `getPerpAccountSummary()` only when a subscriber lists the corresponding event. It starts with the current account state and sends subsequent fills and position changes. Fill events include the coin, side, price, size, order ID and trade ID.

Restrict access to these stored account events. You can exclude Hyperliquid account events from subscribers that need only market data.

## Verify crypto webhook signatures and rotate secrets {#verify}

The sender sets three headers:

- `x-crypto-timestamp`: the time of the delivery attempt, in Unix seconds.
- `x-crypto-event-id`: the event ID, which stays the same across retries.
- `x-crypto-signature`: `sha256=` followed by the hexadecimal HMAC-SHA256.

The signature covers the timestamp, a full stop and the raw body. Read the raw body before parsing JSON, because serialising the parsed object again can change the bytes.

<<< @/../examples/crypto-webhooks-api.ts#signatures

To rotate the secret, stop both processes. Set the old value in `CRYPTO_WEBHOOK_PREVIOUS_SECRET` on the receiver, set the new value in `CRYPTO_WEBHOOK_SECRET` on both processes, and restart them. The receiver accepts either secret. Remove the previous secret after all senders use the new one. The included receiver uses one shared secret for all its subscribers, so use a separate receiver process for services with different secrets.

## Store received crypto webhooks and ignore duplicates {#receiver}

<<< @/../examples/crypto-webhooks-api.ts#receiver

A verified event is written to disk before the receiver returns HTTP 204. The receiver retains the latest 10,000 events. If you replace its file storage with your own database, make the event ID a unique key and return a 2xx response only after the event has been saved.

## Retry and replay failed crypto webhooks {#retries}

The sender attempts delivery immediately and retries network failures, HTTP 408, HTTP 425, HTTP 429 and server errors. The delay starts at five seconds and doubles up to five minutes. If the receiver sends `Retry-After`, the sender waits at least that long, up to 24 hours. Other unsuccessful responses mark the delivery as dead immediately.

<<< @/../examples/crypto-webhooks-api.ts#delivery

Each subscriber has its own delivery queue. While an event is waiting for a retry, later events for that subscriber also wait. Other subscribers continue to receive events. Delivery attempts occur at the end of each collection cycle, so a failed delivery can wait until the next interval.

Inspect the queue and replay dead deliveries with the following commands. Run them after stopping the watching process:

```sh
node crypto-webhooks-api.mts status
node crypto-webhooks-api.mts deliver
node crypto-webhooks-api.mts retry
node crypto-webhooks-api.mts retry --event EVENT_ID
```

`deliver` sends pending events whose retry time has arrived. `retry` resets dead deliveries and attempts to send them again. The sender keeps the latest 1,000 delivered entries and pauses collection if 10,000 events are pending or dead.

Stop the sender before changing subscriber settings. Deliver a subscriber's pending events before removing it. Changes to subscriber filters apply only to new events.

## Crypto webhooks questions {#faq}

### Does Hyperliquid or another crypto exchange send webhooks?

This program creates its own webhooks by polling exchange APIs. It sends signed HTTP POST requests to URLs that you configure, using the same event format for Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX.

### Can I use crypto webhooks without an API key?

Yes. The program reads public market data. Hyperliquid fills and positions need only the public address of the main account, supplied with --user.

### How do I verify a crypto webhook signature?

Compute the HMAC-SHA256 of the X-Crypto-Timestamp header, a full stop and the raw request body. Compare the result with X-Crypto-Signature using a constant-time comparison, and reject timestamps more than five minutes old.

### What happens if my crypto webhook receiver is down?

The sender keeps each pending event in a JSON state file and retries it with an increasing delay. After six failed attempts, the delivery is marked as dead and can be queued again with the retry command.

### Can the same crypto webhook event arrive twice?

Yes. If the receiver stores an event but the sender does not receive its response, the sender retries with the same event ID. The included receiver stores up to 10,000 events and ignores IDs it has already saved.

### What is the difference between crypto webhooks and WebSockets?

A WebSocket keeps a connection open and sends messages as the exchange publishes them. A webhook sends an HTTP request to your application for each event. For lower-latency data, use the [crypto WebSocket API](/guides/crypto-websocket-api).

## Complete crypto webhooks program {#complete-program}

<<< @/../examples/crypto-webhooks-api.ts

## Related crypto webhook and event guides {#related}

- [Hyperliquid webhooks](https://docs.siebly.com/hyperliquid/guides/hyperliquid-webhooks.html): stream Hyperliquid trades, candles and account events.
- [Hyperliquid JavaScript SDK](/guides/hyperliquid-javascript-sdk): call the Hyperliquid API from plain JavaScript.
- [Hyperliquid TypeScript SDK](/): read Hyperliquid markets and accounts.
- [Crypto price alerts API](/guides/crypto-price-alerts-api): send alerts for price thresholds and median prices.
- [Crypto account updates API](/guides/crypto-account-updates-api): stream private account updates from 10 exchanges.
- [Siebly SDK examples](https://siebly.com/): find more examples for all 10 exchanges.
