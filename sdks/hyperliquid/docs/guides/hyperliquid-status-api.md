---
title: "Hyperliquid Status API: Check API Availability and Latency in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Check Hyperliquid API status in TypeScript. Measure latency and clock offset, monitor Mainnet, Testnet and HIP-3 markets, and serve Prometheus health metrics."
faq:
  - q: "How do I check if the Hyperliquid API is down?"
    a: "Run the check command. It reads the exchange status, perpetual markets, Spot markets, open interest caps and an order book, and reports each request as successful or failed."
  - q: "Does the Hyperliquid status API need an API key?"
    a: "No. Every check uses public market and exchange data. The program does not need a wallet."
  - q: "Can I check Hyperliquid Testnet separately?"
    a: "Yes. Add --testnet to check, watch or serve."
  - q: "What is the difference between degraded and down?"
    a: "The result is down when every request fails. It is degraded when at least one request fails or the program reports a warning, such as a slow response or stale order book."
---

# Hyperliquid Status API: Check API Availability and Latency in TypeScript

Check whether the Hyperliquid API is responding and how long requests take from your own server. This program uses [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) from [Siebly](https://siebly.io/). It measures the connection from where you run it, so a failed check can also be caused by your network.

## Install and check Hyperliquid API status {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/hyperliquid-api
```

Save the [complete program](#complete-program) as `hyperliquid-status-api.mts`.

```sh
node hyperliquid-status-api.mts check
node hyperliquid-status-api.mts check --coins BTC,ETH,SOL
node hyperliquid-status-api.mts check --testnet
```

| Field | Meaning |
| --- | --- |
| `status` | `up`, `degraded` or `down` |
| `exchangeTime` | Time returned by `getExchangeStatus()` |
| `clockOffsetMs` | Exchange time minus the midpoint between sending and receiving the request |
| `specialStatuses` | Special status value returned by the exchange, if any |
| `probes` | Success, latency and error for each request |
| `atOpenInterestCap` | Markets currently at an open interest cap |

The program warns when a request takes more than 3 seconds, the local clock differs by more than 5 seconds, an order book has an empty side, or the order book is more than 60 seconds older than the exchange status. Each request times out after 8 seconds by default; set `--timeout` in milliseconds. `check` exits with 0 when up, 2 when degraded and 1 when down. A market reaching an open interest cap is reported separately and does not by itself change the status.

## Check a Hyperliquid HIP-3 exchange {#hip3}

```sh
node hyperliquid-status-api.mts check --dex xyz --coins xyz:TSLA
```

Pass the HIP-3 exchange name with `--dex` and include its full market names in `--coins`. The program also reads that exchange's open interest limits.

## Record and analyse Hyperliquid API latency {#watch}

```sh
node hyperliquid-status-api.mts watch --every 30 --count 20 > hyperliquid-status.ndjson
node hyperliquid-status-api.mts analyse --from hyperliquid-status.ndjson
```

`watch` writes one JSON line per check and reports status changes and markets entering or leaving an open interest cap. Stop it with Ctrl+C. `analyse` reads a recording offline and calculates failure counts and median, 95th percentile and maximum successful response times for each probe. The percentage of healthy checks counts checks, not elapsed time.

## Serve Hyperliquid health checks and Prometheus metrics {#serve}

```sh
node hyperliquid-status-api.mts serve --port 8787
curl http://127.0.0.1:8787/status
curl -i http://127.0.0.1:8787/health
curl http://127.0.0.1:8787/metrics
```

`/status` returns the full report. `/health` returns HTTP 200 when the report is up and HTTP 503 otherwise. `/metrics` returns Prometheus metrics. `/live` confirms that the local server process is running without contacting Hyperliquid. The server reuses a report for 15 seconds.

## Run the Hyperliquid status monitor in Docker {#docker}

Create a file named `Dockerfile` in an empty directory containing `hyperliquid-status-api.mts`:

```dockerfile
FROM node:24-alpine
WORKDIR /app
RUN npm init -y && npm install @siebly/hyperliquid-api
COPY hyperliquid-status-api.mts ./
ENV HYPERLIQUID_STATUS_HOST=0.0.0.0
EXPOSE 8787
CMD ["node", "hyperliquid-status-api.mts", "serve", "--port", "8787"]
```

```sh
docker build -t hyperliquid-status .
docker run --rm -p 127.0.0.1:8787:8787 hyperliquid-status
```

Without `HYPERLIQUID_STATUS_HOST`, the server listens only on loopback. The container sets this variable so the published port can reach the server.

## Hyperliquid Status API questions {#faq}

### How do I check if the Hyperliquid API is down?

Run the check command. It reads the exchange status, perpetual markets, Spot markets, open interest caps and an order book, and reports each request as successful or failed.

### Does the Hyperliquid status API need an API key?

No. Every check uses public market and exchange data. The program does not need a wallet.

### Can I check Hyperliquid Testnet separately?

Yes. Add --testnet to check, watch or serve.

### What is the difference between degraded and down?

The result is down when every request fails. It is degraded when at least one request fails or the program reports a warning, such as a slow response or stale order book.

## Hyperliquid Status API program {#complete-program}

<<< @/../examples/hyperliquid-status-api.ts

## Related guides {#related}

- [Hyperliquid Price API](/guides/hyperliquid-price-api)
- [Hyperliquid Open Interest API](/guides/hyperliquid-open-interest-api)
- [Hyperliquid API rate limits](/guides/rate-limits)
- [Hyperliquid troubleshooting](/guides/troubleshooting)
- [Siebly crypto exchange SDKs](https://siebly.com/)
- [Crypto exchange status API](/guides/crypto-exchange-status-api): monitor Hyperliquid and nine other exchanges together.

See [Hyperliquid API with Prometheus and Grafana](/guides/hyperliquid-prometheus-grafana) to chart market prices, funding rates, open interest and order book spreads.
