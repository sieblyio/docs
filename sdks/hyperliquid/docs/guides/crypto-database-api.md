---
title: "Crypto database API in TypeScript for 10 exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Build a crypto database API in TypeScript and Node.js. Store prices and volume from Hyperliquid, Binance and eight other exchanges in SQLite, query historical snapshots, export archives and serve a REST API."
faq:
  - q: "How do I store crypto prices in a database?"
    a: "Fetch public tickers with the Siebly SDKs and save each collection to a database with a timestamp. The program in this guide uses SQLite, which is built into Node.js 24, and stores one row per exchange and asset for every collection."
  - q: "Can I build a crypto database without API keys?"
    a: "Yes. The program reads public market data from Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. No exchange API key is required."
  - q: "Which database does this crypto API use?"
    a: "It uses SQLite through the node:sqlite module. The database is a single file, and the WAL journal mode lets the REST API read saved data while another process collects new prices."
  - q: "Does the crypto database download older prices?"
    a: "No. It stores the prices available when each collection runs, so its history starts with your first collection. Use the historical crypto data API to download earlier candlesticks."
---

# Crypto database API in TypeScript for 10 exchanges {#crypto-database-api}

A **crypto database API** stores cryptocurrency market data and lets your applications query the saved records. This guide builds one with [Siebly SDKs](https://siebly.io/), TypeScript and SQLite. The program collects prices and 24-hour volume from Hyperliquid and nine other exchanges, records failed requests, and serves the stored history without calling the exchanges again.

## Crypto database sources and SDKs {#exchanges}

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

Hyperliquid's BTC price is its perpetual midpoint, or its mark price if no midpoint is available. The other exchanges use the last traded Spot price. Each row stores its market type and quote currency. The program does not convert between USD, USDC and USDT.

## Install and create a crypto price database {#install}

Use Node.js 24 or later and install the SDKs:

```sh
mkdir crypto-database
cd crypto-database
npm init -y
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Copy the [complete program](#complete-program) into `crypto-database-api.mts` and run:

```sh
node crypto-database-api.mts collect --db crypto.db
node crypto-database-api.mts collect --db hyperliquid.db --exchanges hyperliquid --assets BTC,ETH,HYPE
```

The first command creates `crypto.db` and collects BTC, ETH and SOL from all 10 exchanges. You can request up to 20 assets in one collection. Node.js 24 prints an experimental warning when `node:sqlite` is loaded.

Record prices repeatedly by setting an interval in seconds:

```sh
node crypto-database-api.mts collect --db crypto.db --assets BTC,ETH --interval 60
node crypto-database-api.mts collect --db crypto.db --assets BTC --interval 10 --rounds 3
```

The minimum interval is 10 seconds, measured after the previous collection finishes. Without `--rounds`, collection continues until Ctrl+C. Pressing Ctrl+C during a collection lets that collection finish and saves it before exiting.

## Crypto database schema {#schema}

| Table | Stored data |
| --- | --- |
| `metadata` | Database format and network |
| `collections` | A unique identifier and the start and finish times of each collection |
| `tickers` | Exchange, asset, symbol, market, quote currency, collection time, price, 24-hour change, 24-hour high and low, and 24-hour volume |
| `issues` | Failed exchange requests and assets for which an exchange returned no price |

Each collection is written in one transaction. Indexes on asset, exchange and collection time support queries over longer histories. Timestamps are stored as Unix milliseconds and returned with an additional UTC string.

If one exchange fails, the other exchanges' prices are still saved. The latest successful price from the failed exchange remains in the database with its original timestamp. The `collect` command exits with status 2 if any exchange or asset is missing, and status 1 if no prices were saved. Use the following commands to inspect the stored data:

```sh
node crypto-database-api.mts stats
node crypto-database-api.mts collections --limit 10
```

The default database file is `crypto.db` in the current directory.

## Query stored crypto prices {#query}

```sh
node crypto-database-api.mts query --assets BTC,ETH --exchanges hyperliquid,binance --limit 100
node crypto-database-api.mts query --assets BTC --from 2027-01-01 --to 2027-01-02 --limit 100 --offset 100
node crypto-database-api.mts latest --assets BTC
node crypto-database-api.mts latest --assets BTC --at 2027-01-01T12:00:00Z
```

The `query` command returns rows from oldest to newest. `--from` includes the starting time, and `--to` excludes the ending time. A date without a time means midnight UTC. Timestamps must include Z or a UTC offset.

The `latest` command returns the most recent saved price for each exchange and asset. Add `--at` to return the latest price saved at or before that time. Check `collected_at_utc` to see how old that price is.

Queries return 100 rows by default. Set `--limit` to any value up to 10,000 and use `--offset` to read later pages. All filters use prepared SQL statements.

## Aggregate crypto prices into time intervals {#summary}

```sh
node crypto-database-api.mts summary --assets BTC --bucket 1h
node crypto-database-api.mts summary --assets ETH,SOL --exchanges hyperliquid,coinbase --bucket 1d
```

The summary groups saved prices by exchange, asset and UTC interval. Supported intervals are 1m, 5m, 15m, 1h and 1d. Each group contains the number of samples and the first, highest, lowest, last and average sampled prices. Intervals without samples are omitted. These are summaries of periodic snapshots, not exchange candlesticks. For exchange OHLCV data, see the [crypto OHLCV API](/guides/crypto-ohlcv-api).

## Export, import and back up the crypto database {#export}

```sh
node crypto-database-api.mts export --out crypto-archive.json
node crypto-database-api.mts import --db restored.db --input crypto-archive.json
node crypto-database-api.mts export --format csv --view latest --assets BTC,ETH --out latest.csv
node crypto-database-api.mts backup --out crypto-backup.db
```

A JSON export contains the complete database, including failed requests and missing assets. Importing the same archive again skips collections whose identifiers already exist and leaves the saved collections unchanged. The program validates the archive and imports it in a single transaction, so an invalid archive does not leave a partial import.

CSV exports accept the same filters and limits as the selected view. `--view` can be `query`, `latest`, `summary`, `collections` or `stats`. CSV output defaults to 100 rows, so increase `--limit` or export a complete JSON archive for larger datasets.

The `backup` command creates a consistent SQLite copy, including data that is still in the write-ahead log, while another process is collecting prices. Exports and backups refuse to overwrite existing files.

Remove older collections only after making a backup if you need them:

```sh
node crypto-database-api.mts prune --before 2027-01-01
node crypto-database-api.mts prune --before 2027-01-01 --confirm
```

Without `--confirm`, `prune` only reports how many collections and prices would be deleted. With `--confirm`, it deletes collections that finished before the specified time, together with their prices and recorded issues.

## Serve the crypto database from a REST API {#api}

```sh
node crypto-database-api.mts serve --db crypto.db --port 8787
```

| Endpoint | Response |
| --- | --- |
| `/api/query?assets=BTC&exchanges=hyperliquid` | Saved prices matching the filters |
| `/api/latest?assets=BTC,ETH` | Latest saved price per exchange and asset |
| `/api/summary?assets=BTC&bucket=15m` | Prices aggregated into time intervals |
| `/api/collections?limit=10` | Collection history and recorded issues |
| `/api/stats` | Number of stored prices and time range for each exchange |

Add `format=csv` to any of these endpoints to receive CSV. The server listens only on `127.0.0.1` and accepts `GET` requests. It reads the existing database, so you can run a collector in another terminal against the same file.

## Store Hyperliquid Testnet data {#testnet}

```sh
node crypto-database-api.mts collect --testnet --db hyperliquid-testnet.db --assets BTC,ETH
node crypto-database-api.mts latest --db hyperliquid-testnet.db
```

Each database records its network. The collector refuses to write mainnet prices into a Testnet database or the reverse, and imports also require matching networks. Testnet collection uses Hyperliquid only.

## Frequently asked questions {#faq}

### How do I store crypto prices in a database?

Fetch public tickers with the Siebly SDKs and save each collection to a database with a timestamp. The program in this guide uses SQLite, which is built into Node.js 24, and stores one row per exchange and asset for every collection.

### Can I build a crypto database without API keys?

Yes. The program reads public market data from Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. No exchange API key is required.

### Which database does this crypto API use?

It uses SQLite through the `node:sqlite` module. The database is a single file, and the WAL journal mode lets the REST API read saved data while another process collects new prices.

### Does the crypto database download older prices?

No. It stores the prices available when each collection runs, so its history starts with your first collection. Use the [historical crypto data API](/guides/historical-crypto-data-api) to download earlier candlesticks.

## Complete crypto database API program {#complete-program}

<<< @/../examples/crypto-database-api.ts

## Related crypto data guides {#related}

- [Historical crypto data API](/guides/historical-crypto-data-api): download earlier candlesticks from 10 exchanges.
- [Crypto price API](/guides/crypto-price-api): get current prices and compare exchanges.
- [Crypto trades API](/guides/crypto-trades-api): stream and record individual trades.
- [Crypto chart API](/guides/crypto-chart-api): draw candlestick and line charts.
- [Siebly crypto exchange SDKs](https://siebly.com/): find the SDK for each exchange.
- [Crypto exchange API in TypeScript](https://docs.siebly.com/binance/guides/crypto-exchange-api-typescript.html): browse guides for all supported exchanges.
