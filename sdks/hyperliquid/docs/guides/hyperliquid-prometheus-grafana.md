---
title: "Hyperliquid API with Prometheus and Grafana in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Export Hyperliquid API market data to Prometheus and Grafana with TypeScript. Chart perpetual, HIP-3 and Spot prices, funding rates, open interest, trading volume and order book spreads."
faq:
  - q: "Can I monitor Hyperliquid with Prometheus and Grafana?"
    a: "Yes. The exporter in this guide serves Hyperliquid market metrics for Prometheus to scrape and generates a Grafana dashboard that charts those metrics."
  - q: "Does the Hyperliquid Prometheus exporter need a private key?"
    a: "No. It reads public market data only and cannot place orders."
  - q: "Can I chart Hyperliquid HIP-3 and Spot markets?"
    a: "Yes. Select HIP-3 DEXs with --hip3 and Spot pairs with --spot. Each market metric has labels for the market type, DEX and currency."
---

# Hyperliquid API with Prometheus and Grafana in TypeScript

Build a Prometheus exporter for the **Hyperliquid API** with [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) from [Siebly](https://siebly.io/). The [complete program](#complete-program) exports mark prices, oracle prices, funding rates, open interest, 24 hour volume and order book spreads. It also generates a Grafana dashboard so you can chart these values over time.

## Install the Hyperliquid SDK and read market metrics {#install}

Use Node.js 22.18 or later, which runs TypeScript files directly.

```sh
mkdir hyperliquid-metrics
cd hyperliquid-metrics
npm init -y
npm pkg set type=module
npm install @siebly/hyperliquid-api
```

Save the following as `metrics-start.ts` to print the mark price, funding rate and open interest of every active perpetual market:

```typescript
import { RestClient } from '@siebly/hyperliquid-api';

const client = new RestClient();
const [meta, contexts] = await client.getPerpAssetContexts();

meta.universe.forEach((asset, i) => {
  const context = contexts[i];
  if (!context || asset.isDelisted) return;
  console.log({
    coin: asset.name,
    markPrice: context.markPx,
    fundingRate: context.funding,
    openInterest: context.openInterest,
  });
});
```

```sh
node metrics-start.ts
```

The contexts returned by `getPerpAssetContexts()` are in the same order as `meta.universe`. Pass `dex` to read a HIP-3 DEX, for example `client.getPerpAssetContexts({ dex: 'xyz' })`.

## Start the Hyperliquid Prometheus exporter {#exporter}

Copy the [complete program](#complete-program) into `hyperliquid-prometheus-grafana.ts` and start the server:

```sh
node hyperliquid-prometheus-grafana.ts
```

The server listens on `127.0.0.1:9108` and provides these endpoints:

| Endpoint | Response |
| --- | --- |
| `/metrics` | Market data and collection status in Prometheus text format |
| `/snapshot` | The same data as JSON |
| `/health` | HTTP 200 when every source succeeded, or HTTP 503 when a source failed |
| `/live` | HTTP 200 while the local server is running, without contacting Hyperliquid |

```sh
curl http://127.0.0.1:9108/metrics
```

By default, the exporter reads BTC, ETH, SOL and HYPE perpetuals and the BTC order book. To print one collection without starting the server, add `--once`. Add `--format json` to print JSON instead.

## Select Hyperliquid perpetual, HIP-3 and Spot markets {#markets}

```sh
node hyperliquid-prometheus-grafana.ts --perpetuals BTC,ETH,SOL --hip3 xyz --spot HYPE/USDC,PURR/USDC --books BTC,HYPE/USDC,xyz:AAPL --limit 10
```

| Option | Meaning |
| --- | --- |
| `--perpetuals` | Comma-separated perpetual markets on the main DEX |
| `--hip3` | Comma-separated HIP-3 DEX names; exports the highest volume markets on each DEX |
| `--spot` | Comma-separated Spot pairs, using readable names or Hyperliquid market identifiers |
| `--books` | Markets for which to export order book metrics, up to ten |
| `--limit` | Number of markets to export per wildcard selection, from 1 to 100; default 10 |

Use `--perpetuals '*'` or `--spot '*'` to export the markets with the highest 24 hour volume. Quote the asterisk so your shell does not expand it. Pass an empty value, such as `--books ''`, to disable a category. To chart a Spot pair's order book with its readable name, include that pair in both `--spot` and `--books`; otherwise use its Hyperliquid market identifier.

Add `--testnet` to read Hyperliquid Testnet. Every metric includes a `network` label, so you can run Mainnet and Testnet exporters on different ports and tell their series apart.

## Hyperliquid Prometheus metrics {#metrics}

| Metric | Description |
| --- | --- |
| `hyperliquid_mark_price` | Mark price |
| `hyperliquid_oracle_price` | Perpetual oracle price |
| `hyperliquid_mid_price` | Mid price |
| `hyperliquid_price_change_24h_ratio` | Change from the previous day price, as a ratio |
| `hyperliquid_volume_24h_quote` | Rolling 24 hour trading volume in the quote or collateral currency |
| `hyperliquid_open_interest` | Perpetual open interest in base asset units |
| `hyperliquid_open_interest_quote` | Open interest multiplied by the mark price |
| `hyperliquid_funding_rate` | Hourly perpetual funding rate, as a ratio |
| `hyperliquid_orderbook_spread_bps` | Difference between the best bid and best ask, in basis points |
| `hyperliquid_orderbook_depth_quote` | Notional depth of the returned order book levels, labelled `bid` or `ask` |
| `hyperliquid_orderbook_imbalance` | Bid depth minus ask depth, divided by their sum |

Market metrics carry `network`, `market_type`, `dex`, `coin`, `symbol` and `quote` labels. The program omits a sample when Hyperliquid does not return a value, such as a mid price for an empty market. Spot markets do not produce funding or open interest metrics.

Order book depth and imbalance cover only the levels returned by Hyperliquid. HIP-3 DEXs can use different collateral currencies, so check the `quote` label before adding values from different DEXs.

## Configure Prometheus to scrape Hyperliquid {#prometheus}

Add this job to `prometheus.yml` and reload Prometheus:

```yaml
scrape_configs:
  - job_name: hyperliquid-market
    scrape_interval: 60s
    scrape_timeout: 30s
    static_configs:
      - targets: ['127.0.0.1:9108']
```

If you collect several HIP-3 DEXs or order books, increase `scrape_timeout` to allow for the additional requests, keeping it no longer than `scrape_interval`. The exporter caches results for 30 seconds and combines concurrent requests into one collection. Use `--cache` to change the cache duration in seconds.

Useful Prometheus queries:

```promql
# BTC mark price on Mainnet
hyperliquid_mark_price{network="mainnet",market_type="perpetual",coin="BTC"}

# Percentage change in open interest over the last hour
100 * delta(hyperliquid_open_interest{network="mainnet",market_type="perpetual"}[1h])
  / (hyperliquid_open_interest{network="mainnet",market_type="perpetual"} offset 1h > 0)

# Difference between mark and oracle prices, in basis points
10000 * (hyperliquid_mark_price - hyperliquid_oracle_price) / hyperliquid_oracle_price
```

## Import the Hyperliquid Grafana dashboard {#grafana}

```sh
node hyperliquid-prometheus-grafana.ts --grafana hyperliquid-grafana.json
```

In Grafana, add your Prometheus server as a data source. Open **Dashboards**, choose **New**, then **Import**, and upload `hyperliquid-grafana.json`. Select the Prometheus data source in the dashboard's **Prometheus** variable. The generated dashboard has seven panels covering prices, open interest, funding, volume, order books and collection status.

## Create alerts for Hyperliquid market data {#alerts}

Save these rules as `hyperliquid-alerts.yml` and add the file to the `rule_files` list in `prometheus.yml`:

```yaml
groups:
  - name: hyperliquid-market
    rules:
      - alert: HyperliquidCollectionFailed
        expr: hyperliquid_market_source_success == 0
        for: 5m
        labels:
          severity: warning
        annotations:
          summary: Hyperliquid market data collection is failing
      - alert: HyperliquidWideSpread
        expr: hyperliquid_orderbook_spread_bps{network="mainnet"} > 20
        for: 5m
        labels:
          severity: warning
        annotations:
          summary: Hyperliquid order book spread exceeds 20 basis points
```

If a source fails, the exporter removes that source's previous market values from the current metrics and sets `hyperliquid_market_source_success` to 0. Other sources continue to export data. The `hyperliquid_market_source_last_success_timestamp_seconds` metric records when each source last succeeded.

## Restrict access to the Hyperliquid exporter {#access}

Keep the default loopback address when Prometheus runs on the same machine. To bind to another address, generate a random token and save it to a protected file:

```sh
umask 077
openssl rand -hex 32 > /tmp/hyperliquid-metrics-token
```

Give both services access to the same token. For example, start the exporter in Bash with:

```sh
HYPERLIQUID_METRICS_TOKEN="$(cat /tmp/hyperliquid-metrics-token)" node hyperliquid-prometheus-grafana.ts --host 0.0.0.0
```

Add this configuration to the Prometheus job, alongside `job_name` and `static_configs`:

```yaml
    authorization:
      type: Bearer
      credentials_file: /tmp/hyperliquid-metrics-token
```

For a persistent service, store the token in a permanent protected location. Use HTTPS through a reverse proxy or a private network when sending the token between machines. The exporter does not need Hyperliquid credentials. If you extend it with exchange API keys, use strict IP whitelists and grant only the minimum permissions required.

## Hyperliquid Prometheus and Grafana questions {#faq}

### Can I monitor Hyperliquid with Prometheus and Grafana?

Yes. The exporter in this guide serves Hyperliquid market metrics for Prometheus to scrape and generates a Grafana dashboard that charts those metrics.

### Does the Hyperliquid Prometheus exporter need a private key?

No. It reads public market data only and cannot place orders.

### Can I chart Hyperliquid HIP-3 and Spot markets?

Yes. Select HIP-3 DEXs with `--hip3` and Spot pairs with `--spot`. Each market metric has labels for the market type, DEX and currency.

## Complete Hyperliquid Prometheus exporter {#complete-program}

<<< @/../examples/hyperliquid-prometheus-grafana.ts

## Related Hyperliquid API guides {#related}

- [Hyperliquid Status API](/guides/hyperliquid-status-api): monitor API availability and latency.
- [Hyperliquid Funding Rate API](/guides/hyperliquid-funding-rate-api): read current and historical funding rates.
- [Hyperliquid Open Interest API](/guides/hyperliquid-open-interest-api): track perpetual open interest.
- [Hyperliquid Order Book API](/guides/hyperliquid-order-book-api): read market depth.
- [Siebly exchange SDKs](https://siebly.com/): use TypeScript SDKs for ten crypto exchanges.

See [Hyperliquid API with Docker](/guides/hyperliquid-docker) to run a persistent Hyperliquid market data collector with Docker Compose.
