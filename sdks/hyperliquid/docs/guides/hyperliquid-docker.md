---
title: "Hyperliquid API with Docker and Docker Compose in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Run the Hyperliquid API in Docker and Docker Compose. Collect perpetual, Spot and HIP-3 market data in TypeScript, store it in a persistent SQLite volume and serve it over HTTP."
faq:
  - q: "Can I run the Hyperliquid TypeScript SDK in Docker?"
    a: "Yes. Install @siebly/hyperliquid-api in a Node.js 24 container. The example in this guide collects public market data and stores it in SQLite."
  - q: "Does Hyperliquid data persist when I recreate the container?"
    a: "Yes, if you keep the named Docker volume. This guide stores the database in /data, which Docker Compose mounts as a named volume."
  - q: "Do I need a private key to run this Hyperliquid container?"
    a: "No. The container reads public perpetual, Spot and HIP-3 market data. It cannot place orders or transfer funds."
  - q: "Can the same container collect Hyperliquid Testnet data?"
    a: "Yes. Set HYPERLIQUID_NETWORK=testnet and recreate the container. Testnet and Mainnet use separate database files."
---

# Hyperliquid API with Docker and Docker Compose in TypeScript

Use **Hyperliquid API with Docker** to run a market data collector that keeps its data between restarts. This guide packages [@siebly/hyperliquid-api](https://www.npmjs.com/package/@siebly/hyperliquid-api), the Hyperliquid TypeScript SDK from [Siebly](https://siebly.io/), into a Docker image. The service records prices, funding rates, open interest and candles for perpetual, Spot and HIP-3 markets, and provides an HTTP API for reading the stored data.

## Install and run the collector locally {#install}

Use Node.js 24 or later. The program uses Node.js to run TypeScript directly and stores data with the built-in `node:sqlite` module.

```sh
mkdir hyperliquid-docker
cd hyperliquid-docker
npm init -y
npm pkg set type=module
npm install @siebly/hyperliquid-api
```

Save the [complete program](#complete-program) as `hyperliquid-docker.ts`. Collect one set of data into `./data`:

```sh
node hyperliquid-docker.ts once
```

If you extend the service to use API keys or sign transactions, apply strict IP whitelists and the minimum API key or API wallet permissions required. Keep signing keys on your server and pass them to the container as runtime secrets rather than copying them into the image.

## Hyperliquid markets you can collect {#markets}

The default markets are `BTC`, `ETH` and `SOL`. Set `HYPERLIQUID_MARKETS` to a comma-separated list of up to ten markets:

| Market type | Example | Data source |
| --- | --- | --- |
| Perpetual on the default DEX | `BTC` | `RestClient.getPerpAssetContexts()` |
| Spot pair | `HYPE/USDC` | `RestClient.getSpotAssetContexts()` |
| HIP-3 perpetual | `xyz:XYZ100` | `RestClient.getPerpAssetContexts({ dex: 'xyz' })` |

All three types use `RestClient.getCandles()` for open, high, low, close and volume. Spot pairs are resolved to their Hyperliquid market identifiers. Market names are case-sensitive. If a configured market is unavailable, the collection fails and the log names that market.

The following standalone example reads perpetual market data in the same way:

```typescript
import { RestClient } from '@siebly/hyperliquid-api';

const client = new RestClient();
const [meta, contexts] = await client.getPerpAssetContexts();
const index = meta.universe.findIndex((asset) => asset.name === 'BTC');
const context = contexts[index];

if (!context) throw new Error('BTC market not found');
console.log({
  market: 'BTC',
  price: context.midPx ?? context.markPx,
  fundingRate: context.funding,
  openInterest: context.openInterest,
});
```

## Build the Hyperliquid Docker image {#dockerfile}

Create `Dockerfile` in the same directory:

```dockerfile
FROM node:24-alpine
WORKDIR /app
RUN npm init -y && npm pkg set type=module && npm install --omit=dev @siebly/hyperliquid-api@1.2.0
COPY hyperliquid-docker.ts ./
RUN mkdir -p /data && chown node:node /data
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8080 \
    HYPERLIQUID_DATA_DIR=/data
USER node
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=5s --start-period=60s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || '8080') + '/ready').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["node", "hyperliquid-docker.ts", "serve"]
```

Keep local dependencies and collected data out of the build context with `.dockerignore`:

```text
node_modules
data
.env
*.sqlite
*.sqlite-*
```

Build the image and start a container with a named volume:

```sh
docker build -t hyperliquid-market-data .
docker run -d --init --name hyperliquid-market-data \
  -p 127.0.0.1:8080:8080 \
  -v hyperliquid-data:/data \
  hyperliquid-market-data
```

The container runs as the non-root `node` user. It listens on all interfaces inside the container, while the port mapping publishes it only on your computer's loopback address. The HTTP API has no authentication, so add authentication and TLS before exposing it to other machines.

Stop and remove this container before starting the Docker Compose version, which uses the same host port:

```sh
docker stop --time 30 hyperliquid-market-data
docker rm hyperliquid-market-data
```

## Run Hyperliquid with Docker Compose {#compose}

Create `compose.yaml`:

```yaml
services:
  hyperliquid:
    build: .
    image: hyperliquid-market-data
    init: true
    restart: unless-stopped
    ports:
      - "127.0.0.1:8080:8080"
    environment:
      HYPERLIQUID_NETWORK: ${HYPERLIQUID_NETWORK:-mainnet}
      HYPERLIQUID_MARKETS: ${HYPERLIQUID_MARKETS:-BTC,ETH,SOL}
      HYPERLIQUID_INTERVAL: ${HYPERLIQUID_INTERVAL:-5m}
      HYPERLIQUID_POLL_SECONDS: ${HYPERLIQUID_POLL_SECONDS:-60}
      HYPERLIQUID_RETENTION_DAYS: ${HYPERLIQUID_RETENTION_DAYS:-30}
      HYPERLIQUID_BACKFILL: ${HYPERLIQUID_BACKFILL:-100}
    volumes:
      - hyperliquid-data:/data
    read_only: true
    tmpfs:
      - /tmp
    stop_grace_period: 30s

volumes:
  hyperliquid-data:
```

Create a `.env` file to choose the markets:

```dotenv
HYPERLIQUID_NETWORK=mainnet
HYPERLIQUID_MARKETS=BTC,ETH,HYPE/USDC,xyz:XYZ100
HYPERLIQUID_INTERVAL=5m
HYPERLIQUID_POLL_SECONDS=60
```

Start the service and follow its logs:

```sh
docker compose up -d --build
docker compose ps
docker compose logs -f hyperliquid
```

Docker Compose creates a project-specific named volume from `hyperliquid-data`. It is separate from the volume named `hyperliquid-data` used by the earlier `docker run` command.

| Environment variable | Default | Meaning |
| --- | --- | --- |
| `HYPERLIQUID_NETWORK` | `mainnet` | `mainnet` or `testnet` |
| `HYPERLIQUID_MARKETS` | `BTC,ETH,SOL` | Up to ten comma-separated market names |
| `HYPERLIQUID_INTERVAL` | `5m` | Candle interval: `1m`, `5m`, `15m`, `1h`, `4h` or `1d` |
| `HYPERLIQUID_POLL_SECONDS` | `60` | Seconds to wait after a collection, from 5 to 86,400 |
| `HYPERLIQUID_RETENTION_DAYS` | `30` | Age after which stored prices and candles are deleted |
| `HYPERLIQUID_BACKFILL` | `100` | Number of candle intervals requested on each collection, from 1 to 1,000 |

After changing `.env`, run `docker compose up -d` to recreate the container with the new settings.

## Read prices and candles from the container {#api}

```sh
curl http://127.0.0.1:8080/ready
curl http://127.0.0.1:8080/prices
curl 'http://127.0.0.1:8080/prices?market=HYPE%2FUSDC'
curl 'http://127.0.0.1:8080/history?market=BTC&limit=20'
curl 'http://127.0.0.1:8080/candles?market=BTC&interval=5m&limit=20'
curl -o btc-candles.csv 'http://127.0.0.1:8080/candles.csv?market=BTC&limit=100'
```

| Endpoint | Returns |
| --- | --- |
| `/health` | HTTP 200 while the local HTTP server is running |
| `/ready` | HTTP 200 after a successful collection; HTTP 503 before the first collection, after a failed collection, when data is stale or during shutdown |
| `/prices` | Latest stored price and market data for each selected market, or for one market |
| `/history` | Previously collected price snapshots for one market, oldest first |
| `/candles` | Stored candles for the selected interval, oldest first |
| `/candles.csv` | The same candles as a CSV download |

HTTP requests read the local database and do not send additional requests to Hyperliquid. The `/prices` response includes the readiness status and the time of each stored price.

Each candle has a `closed` field, which is `true` after its closing time. Funding rates are returned as decimal values, and Spot funding and open interest are `null`.

## Store, back up and restore Hyperliquid data {#persistence}

The service downloads every selected market before writing to the database, then saves all prices and candles in one transaction. If a request fails, previously stored data remains available and the collector tries again after the polling interval. Each successful collection overwrites candles with the same market, interval and opening time, so repeated collections do not create duplicate candles.

Choose `HYPERLIQUID_BACKFILL` so that the requested candle window is longer than the polling interval. After a longer outage, increase this value to fill the gap, up to the maximum of 1,000 candle intervals.

Create a consistent backup while the service is running:

```sh
docker compose exec hyperliquid node hyperliquid-docker.ts backup /data/backup-1.sqlite
docker compose cp hyperliquid:/data/backup-1.sqlite ./backup-1.sqlite
```

The backup command uses SQLite's `VACUUM INTO` and refuses to overwrite an existing file. Copying only the live database file could miss changes still held in SQLite's write-ahead log.

To stop the service and keep its data:

```sh
docker compose down
docker compose up -d
```

On shutdown, the service finishes its current collection, closes the HTTP server and closes the database. `docker compose down --volumes` also deletes the named volume and its data.

To restore a backup, stop the service and use a separate new volume or remove the existing database together with its `-wal` and `-shm` files before copying the backup into place. For example, the following command creates a restore container using a new named volume. Its host port is 8081:

```sh
docker run --rm --user root -v hyperliquid-restored:/data \
  -v "$PWD/backup-1.sqlite:/backup.sqlite:ro" \
  --entrypoint sh hyperliquid-market-data \
  -c 'cp /backup.sqlite /data/hyperliquid-mainnet.sqlite && chown node:node /data /data/hyperliquid-mainnet.sqlite'

docker run --rm --init -p 127.0.0.1:8081:8080 \
  -v hyperliquid-restored:/data hyperliquid-market-data
```

Use one collector per database. Running several replicas against the same SQLite volume would duplicate exchange requests.

## Use Hyperliquid Testnet and fix container errors {#testnet}

```sh
HYPERLIQUID_NETWORK=testnet HYPERLIQUID_MARKETS=BTC,ETH docker compose up -d
curl http://127.0.0.1:8080/ready
```

Mainnet data is stored in `/data/hyperliquid-mainnet.sqlite` and Testnet data in `/data/hyperliquid-testnet.sqlite`. Testnet market names can differ from Mainnet.

- If the container is unhealthy, read `docker compose logs hyperliquid`. The readiness check returns HTTP 503 until the first collection completes.
- If a market is unknown, check its spelling and whether that market exists on the selected network.
- If the database cannot be written, check that the mounted directory is writable by the container's `node` user. A named volume is initialised with the ownership defined in the image; a bind-mounted directory retains host permissions.
- If port 8080 is already in use, change the first port in the mapping, for example to `127.0.0.1:8081:8080`.

## Frequently asked questions {#faq}

### Can I run the Hyperliquid TypeScript SDK in Docker?

Yes. Install `@siebly/hyperliquid-api` in a Node.js 24 container. The example in this guide collects public market data and stores it in SQLite.

### Does Hyperliquid data persist when I recreate the container?

Yes, if you keep the named Docker volume. This guide stores the database in `/data`, which Docker Compose mounts as a named volume.

### Do I need a private key to run this Hyperliquid container?

No. The container reads public perpetual, Spot and HIP-3 market data. It cannot place orders or transfer funds.

### Can the same container collect Hyperliquid Testnet data?

Yes. Set `HYPERLIQUID_NETWORK=testnet` and recreate the container. Testnet and Mainnet use separate database files.

## Complete Hyperliquid Docker program {#complete-program}

<<< @/../examples/hyperliquid-docker.ts

## Related Hyperliquid API guides {#related}

- [Hyperliquid API in Node.js](/guides/hyperliquid-api-nodejs)
- [Hyperliquid historical data API](/guides/hyperliquid-historical-data-api)
- [Hyperliquid HIP-3 API](/guides/hyperliquid-hip3-api)
- [Hyperliquid API with Prometheus and Grafana](/guides/hyperliquid-prometheus-grafana)
- [HTX Open Interest API](https://docs.siebly.com/htx/guides/htx-open-interest-api.html)
- [Siebly crypto exchange SDKs](https://siebly.com/)
