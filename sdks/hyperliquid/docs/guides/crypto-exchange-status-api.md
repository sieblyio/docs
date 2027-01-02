---
title: "Crypto Exchange Status API in TypeScript for 10 Exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Check crypto exchange status, API uptime, latency, maintenance and server time in TypeScript. Monitor Hyperliquid, Binance and eight other exchanges with a status page and Prometheus metrics."
faq:
  - q: "How can I check whether a crypto exchange API is down?"
    a: "Run this program without an API key. It requests the server time from Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX, and reads public maintenance or service status where this program supports it."
  - q: "Is Hyperliquid or Binance maintenance detected automatically?"
    a: "The program marks Hyperliquid as degraded when its exchange status reports a special status. It marks Binance as degraded when Binance reports system maintenance. Other exchanges have the additional checks described in the table above."
  - q: "How do I get crypto exchange server time in TypeScript?"
    a: "Call the server time method of the relevant Siebly SDK. The complete program converts the response from each of the ten exchanges to Unix milliseconds and estimates the difference between exchange time and your local clock."
  - q: "Does a successful status check mean that I can place orders?"
    a: "Not necessarily. The checks use public endpoints and reflect the connection from the machine running the program. Private account access, individual markets and WebSocket connections can behave differently."
  - q: "Can I monitor crypto exchange APIs with Prometheus and Grafana?"
    a: "Yes. Start the program with --serve and configure Prometheus to scrape /metrics. You can then display those metrics in a Grafana dashboard."
---

# Crypto Exchange Status API in TypeScript for 10 Exchanges {#crypto-exchange-status-api}

Check whether crypto exchange APIs are responding with one TypeScript program. Use the open-source [Siebly](https://siebly.io/) SDKs to measure API latency, compare exchange server time with your local clock and detect maintenance on Hyperliquid and nine other exchanges. Run a single check, monitor continuously, or host a status page with JSON and Prometheus endpoints.

| Exchange | SDK package | Server time method | Additional status check |
| --- | --- | --- | --- |
| Hyperliquid | `@siebly/hyperliquid-api` | `getExchangeStatus()` | Special status in the same response |
| Binance | `binance` | `getServerTime()` | `getSystemStatus()` |
| Bybit | `bybit-api` | `getServerTime()` | None in this program |
| OKX | `okx-api` | `getServerTime()` | Ongoing, pre-opening and scheduled maintenance |
| Bitget | `bitget-api` | `getServerTime()` | None in this program |
| KuCoin | `kucoin-api` | `getServerTime()` | `getServiceStatus()` |
| Gate.io | `gateio-api` | `getServerTime()` | None in this program |
| Coinbase | `coinbase-api` | `getServerTime()` | None in this program |
| Kraken | `@siebly/kraken-api` | `getServerTime()` | `getSystemStatus()`, including incidents |
| HTX | `@siebly/htx-api` | `getTimestamp()` | `getMarketStatus()` |

## Install the crypto exchange status SDKs {#install}

Use Node.js 24 or later:

```sh
mkdir crypto-exchange-status
cd crypto-exchange-status
npm init -y
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the [complete program](#complete-program) as `crypto-exchange-status-api.mts` and check all ten exchanges:

```sh
node crypto-exchange-status-api.mts --samples 3
```

The program checks exchanges concurrently and prints a table. No API keys or wallets are required.

## Check Hyperliquid API status {#hyperliquid}

The [Hyperliquid API](https://docs.siebly.com/hyperliquid/) returns its server time and any special status through `getExchangeStatus()`. Select Hyperliquid to check only that exchange:

```sh
node crypto-exchange-status-api.mts --exchanges hyperliquid --samples 3
```

Check Hyperliquid Testnet separately with:

```sh
node crypto-exchange-status-api.mts --testnet
```

For checks of Hyperliquid market data freshness as well, see the [Hyperliquid Status API guide](/guides/hyperliquid-status-api).

## Check Binance, Bybit and other exchange APIs {#select-exchanges}

Pass a comma-separated list to `--exchanges`:

```sh
node crypto-exchange-status-api.mts --exchanges binance,bybit,okx,coinbase,kraken
```

Each result has one of three states:

- **operational**: the server time requests succeeded, measurements were within the configured thresholds and the supported status checks reported no current issue.
- **degraded**: the exchange returned a server time, but a measurement exceeded a threshold, a request failed or the exchange reported a restriction.
- **unreachable**: no server time request succeeded. Other exchanges continue to be checked.

For Bybit, Bitget, Gate.io and Coinbase, an operational result means that the public server time endpoint responded within the thresholds. The JSON field `serviceStatusChecked` tells you whether the program also checked exchange-specific status information.

## Measure crypto exchange API latency and server time {#latency}

Latency is the round-trip time of the SDK request for server time. With several samples, the program reports the median and the 95th percentile. The first request to an exchange may take longer because it establishes a connection.

The clock offset is the exchange server time minus the midpoint between sending and receiving the request. A positive offset means the exchange clock is ahead of the local clock. The program uses the fastest successful sample for this estimate. Kraken returns server time in whole seconds, so its estimate is less precise.

Both thresholds default to 2000 milliseconds. Change them or shorten the request timeout as follows:

```sh
node crypto-exchange-status-api.mts --max-latency 1000 --max-offset 1500 --timeout 5000 --fail-on-issue
```

With `--fail-on-issue`, a one-off check exits with code 2 if any exchange is degraded or unreachable. You can use this in a monitoring script. Invalid command-line settings cause an error before requests are sent.

If a signed request fails because of its timestamp, compare the exchange clock with your server clock and synchronise your server time before retrying. If you later add authenticated requests to your application, use separate API keys with the minimum permissions required and strict IP whitelists.

## Monitor crypto exchange uptime and send webhooks {#monitor}

Repeat the checks every minute and keep a history:

```sh
node crypto-exchange-status-api.mts --watch --interval 60 --json status.json --csv status.csv --log status-history.ndjson
```

The JSON and CSV files contain the latest report. The log file appends one JSON report per check, so you can calculate observed uptime over a longer period. Rotate the log file if you run the monitor for a long time.

To receive notifications when an exchange changes state, set an HTTPS webhook URL owned by your notification service:

```sh
export CRYPTO_STATUS_WEBHOOK_URL='https://example.com/crypto-status'
node crypto-exchange-status-api.mts --watch --interval 60 --webhook
```

Replace the example URL with your own endpoint. The program sends a JSON POST request containing `generatedAt`, `environment` and a `changes` array. Each change identifies the exchange, its previous state and its new state. The first check establishes the baseline and does not send a notification. Keep the webhook URL private, because it may contain a secret token.

## Host a crypto exchange status page {#dashboard}

```sh
node crypto-exchange-status-api.mts --serve --watch --interval 60
```

| Endpoint | Response |
| --- | --- |
| `/` | HTML status page that refreshes automatically |
| `/api/status` | Latest report and recent status changes as JSON |
| `/health` | HTTP 200 if all selected exchanges are operational, otherwise HTTP 503 |
| `/metrics` | Prometheus metrics for reachability, operational status, latency, clock offset and check counts |

The server listens on `127.0.0.1:8080` by default. Concurrent requests share one check, and the server reuses the latest report until the interval expires. Use `--watch` with `--serve` to continue monitoring when nobody visits the page. To expose the page beyond your machine, use a reverse proxy with appropriate access controls.

## Scrape crypto exchange metrics with Prometheus {#prometheus}

Add this job to your Prometheus configuration:

```yaml
scrape_configs:
  - job_name: crypto-exchanges
    scrape_interval: 60s
    scrape_timeout: 30s
    static_configs:
      - targets: ['127.0.0.1:8080']
```

Query `crypto_exchange_reachable` to see which exchanges returned a server time. Query `crypto_exchange_latency_seconds` to chart latency. You can use both queries as panels in Grafana.

## Frequently asked questions {#faq}

### How can I check whether a crypto exchange API is down?

Run this program without an API key. It requests the server time from Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX, and reads public maintenance or service status where this program supports it.

### Is Hyperliquid or Binance maintenance detected automatically?

The program marks Hyperliquid as degraded when its exchange status reports a special status. It marks Binance as degraded when Binance reports system maintenance. Other exchanges have the additional checks described in the table above.

### How do I get crypto exchange server time in TypeScript?

Call the server time method of the relevant Siebly SDK. The complete program converts the response from each of the ten exchanges to Unix milliseconds and estimates the difference between exchange time and your local clock.

### Does a successful status check mean that I can place orders?

Not necessarily. The checks use public endpoints and reflect the connection from the machine running the program. Private account access, individual markets and WebSocket connections can behave differently.

### Can I monitor crypto exchange APIs with Prometheus and Grafana?

Yes. Start the program with --serve and configure Prometheus to scrape /metrics. You can then display those metrics in a Grafana dashboard.

## Complete crypto exchange status API program {#complete-program}

<<< @/../examples/crypto-exchange-status-api.ts

## Related guides {#related}

- [Hyperliquid Status API](/guides/hyperliquid-status-api): check Hyperliquid availability and market data freshness.
- [Crypto WebSocket API](/guides/crypto-websocket-api): stream live prices from ten exchanges.
- [Binance API troubleshooting](https://docs.siebly.com/binance/guides/troubleshooting.html): diagnose Binance API errors.
- [Hyperliquid API rate limits](/guides/rate-limits): understand request limits.
- [Siebly crypto exchange SDKs](https://siebly.com/): explore all ten TypeScript SDKs.
- [Siebly Hyperliquid SDK](https://siebly.io/sdk/hyperliquid/javascript): get started with Hyperliquid in JavaScript.
