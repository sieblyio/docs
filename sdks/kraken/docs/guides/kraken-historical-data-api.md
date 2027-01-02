---
title: "Kraken historical data API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Download Kraken historical data with @siebly/kraken-api. Save Spot and Futures OHLC candles, rebuild older Spot candles from trades, and export funding and account history to CSV, JSON and SQLite."
faq:
  - q: "Does Kraken have a historical data API?"
    a: "Yes. Kraken provides Spot OHLC candles, public trades, Futures candles and Futures funding history. The @siebly/kraken-api SDK reads these through SpotClient and DerivativesClient."
  - q: "How do I get more than 720 Kraken Spot candles?"
    a: "Download historical public trades with getRecentTrades() and combine them into candles. You can also update a saved archive regularly to build up a longer history. Kraken's Spot OHLC endpoint itself returns only the most recent 720 candles."
  - q: "Do I need a Kraken API key to download historical market data?"
    a: "No. Historical market data is public. An API key is needed only to export your own account trades or ledger entries."
  - q: "Can I download Kraken historical data as CSV?"
    a: "Yes. Save a download as a JSON archive and run the export command to write CSV or JSON. The sqlite command stores several archives in one SQLite database."
---

# Kraken historical data API in TypeScript and Node.js {#kraken-historical-data-api}

Download and keep Kraken historical market data for backtesting, charts and analysis. This Node.js program downloads Spot and Futures candles, public trades and Futures funding history, and saves each download as an archive that you can resume or update. It uses [`@siebly/kraken-api`](https://www.npmjs.com/package/@siebly/kraken-api), the [Siebly](https://siebly.io/) Kraken TypeScript SDK.

## Install the Kraken SDK and download historical candles {#install}

Use Node.js 24 or later:

```sh
npm install @siebly/kraken-api
```

Save the [complete program](#complete-program) as `kraken-historical-data-api.mts`.

```sh
node kraken-historical-data-api.mts candles --symbol BTC/USD --interval 1d --days 30 --out kraken-btc.json
node kraken-historical-data-api.mts candles --symbol XBTUSD,ETHUSD,SOLEUR --interval 1h --hours 24 --dir kraken-data
node kraken-historical-data-api.mts candles --market futures --symbol PF_XBTUSD --interval 1h --start 2026-12-01 --end 2026-12-08 --out kraken-futures.json
node kraken-historical-data-api.mts candles --market futures --symbol PF_XBTUSD --price-type mark --interval 4h --days 14 --out kraken-mark.json
```

Kraken uses `XBT` for Bitcoin and `XDG` for Dogecoin in many symbols. The program converts `BTC` and `DOGE` in Spot pair names. For Futures, pass the contract symbol.

Dates without a time are read as midnight UTC. The start is included and the end is excluded. Candle downloads save only closed candles that fall entirely within the requested range. By default, candles and funding cover seven days, while trades and rebuilt candles cover one day. The default interval is one hour.

| Market | Intervals |
| --- | --- |
| Spot | `1m`, `5m`, `15m`, `30m`, `1h`, `4h`, `1d`, `1w` |
| Futures | `1m`, `5m`, `15m`, `30m`, `1h`, `4h`, `12h`, `1d`, `1w` |

Kraken weekly candles begin on Thursday at 00:00 UTC. Futures candles support `--price-type trade`, `mark` or `spot`; `spot` selects the Futures index price.

<<< @/../examples/kraken-historical-data-api.ts#candles

## Rebuild older Kraken Spot candles from trades {#rebuild}

Kraken's Spot OHLC endpoint returns only its most recent 720 candles for an interval. The `rebuild` command downloads public trades from the requested start and combines them into OHLCV candles:

```sh
node kraken-historical-data-api.mts rebuild --symbol XBTUSD --interval 5m --start 2026-12-01T00:00:00Z --end 2026-12-01T01:00:00Z --out kraken-rebuilt.json
```

Align the start and end to the chosen interval. Each request returns up to 1,000 trades, so active markets can require many requests. Intervals without trades do not produce a candle. The default page limit is 100 requests; change it with `--max-pages`.

## Download Kraken historical trades and funding {#trades}

```sh
node kraken-historical-data-api.mts trades --symbol ETHUSD --hours 1 --max-pages 5 --out kraken-eth-trades.json
node kraken-historical-data-api.mts trades --market futures --symbol PF_XBTUSD --start 2026-12-01T00:00:00Z --end 2026-12-01T00:10:00Z --out kraken-futures-trades.json
node kraken-historical-data-api.mts funding --symbol PF_XBTUSD --days 30 --out kraken-funding.json
```

Spot trades are read forwards from the start. Futures trades are read backwards from the end. If a trade download reaches the page limit, the archive retains its cursor.

<<< @/../examples/kraken-historical-data-api.ts#trades

## Resume and update a Kraken data archive {#update}

```sh
node kraken-historical-data-api.mts resume --archive kraken-eth-trades.json --max-pages 100
node kraken-historical-data-api.mts update --archive kraken-btc.json
node kraken-historical-data-api.mts inspect --archive kraken-btc.json
```

`resume` continues an incomplete trade, rebuilt candle or account download. `update` adds data from the end of a completed archive up to the current time, or up to the last closed interval for candles. If the update is incomplete, the existing archive remains unchanged. Update Spot candle archives often enough that the missing period stays within Kraken's recent candle limit, or use rebuilt candles.

`inspect` works offline and reports intervals that contain no candles. The program leaves these gaps unchanged. New downloads refuse to overwrite existing files unless you add `--overwrite`.

The program waits one second between requests by default. Adjust this with `--delay`, in milliseconds. It retries temporary errors and rate limit responses up to three times.

## Export Kraken historical data to CSV, JSON or SQLite {#export}

```sh
node kraken-historical-data-api.mts export --archive kraken-futures.json --out kraken-futures.csv
node kraken-historical-data-api.mts export --archive kraken-futures.json --resample 4h --out kraken-futures-4h.json
node kraken-historical-data-api.mts sqlite --archive kraken-futures.json --db kraken.sqlite
node kraken-historical-data-api.mts sqlite --archive kraken-btc.json --db kraken.sqlite
```

Resampling combines candles into a larger interval that is a multiple of the original interval. It includes only target intervals that fall entirely within the archive's date range. SQLite uses Node.js's built-in `node:sqlite` module. Importing the same archive again updates existing rows instead of duplicating them.

<<< @/../examples/kraken-historical-data-api.ts#export

## Export Kraken account trade history and ledger entries {#account}

Create a Kraken API key with permission to query closed orders and trades, and to query ledger entries if you need the ledger. Do not enable trading or withdrawal permissions for this export. Enable a strict IP whitelist for the key and run the program on your server.

Save the key in `.env`, exclude that file from version control, and run:

```dotenv
KRAKEN_API_KEY=kraken_example_key_7e2a9c
KRAKEN_API_SECRET=ZXhhbXBsZS1vbmx5LW5vdC1hLXJlYWwta2V5
```

```sh
node --env-file=.env kraken-historical-data-api.mts account-trades --symbol XBTUSD --days 30 --out kraken-account-trades.json
node --env-file=.env kraken-historical-data-api.mts ledger --asset USD --days 30 --out kraken-ledger.json
```

Omit `--symbol` or `--asset` to export all available entries in the date range. The program follows Kraken's cursor for subsequent pages and preserves account amounts as strings. Account archives are saved with permissions that restrict access to your user; keep those files private.

<<< @/../examples/kraken-historical-data-api.ts#account

## Kraken historical data API questions {#faq}

### Does Kraken have a historical data API?

Yes. Kraken provides Spot OHLC candles, public trades, Futures candles and Futures funding history. The `@siebly/kraken-api` SDK reads these through `SpotClient` and `DerivativesClient`.

### How do I get more than 720 Kraken Spot candles?

Download historical public trades with `getRecentTrades()` and combine them into candles. You can also update a saved archive regularly to build up a longer history.

### Do I need a Kraken API key to download historical market data?

No. Historical market data is public. An API key is needed only to export your own account trades or ledger entries.

### Can I download Kraken historical data as CSV?

Yes. Save a download as a JSON archive and run `export` to write CSV or JSON. The `sqlite` command stores several archives in one SQLite database.

## Related Kraken data guides {#related}

- [Kraken market data API](/guides/market-data)
- [Kraken Futures API](/guides/kraken-futures-api)
- [Kraken Spot API](/guides/kraken-spot-api)
- [Kraken trading bot](/guides/kraken-trading-bot)
- [Historical crypto data API for 10 exchanges](https://docs.siebly.com/hyperliquid/guides/historical-crypto-data-api.html)
- [Kraken SDK on Siebly.com](https://siebly.com/sdk/kraken/)

## Complete Kraken historical data program {#complete-program}

<<< @/../examples/kraken-historical-data-api.ts
