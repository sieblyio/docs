---
title: "Hyperliquid Historical Data API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Download Hyperliquid historical candles and funding rates in TypeScript with @siebly/hyperliquid-api. Archive perpetual, Spot and HIP-3 data in SQLite and export CSV or JSON."
---

# Hyperliquid Historical Data API in TypeScript and Node.js

Download Hyperliquid historical data with [@siebly/hyperliquid-api](https://www.npmjs.com/package/@siebly/hyperliquid-api). The [complete program](#complete-program) stores closed OHLCV candles and perpetual funding rates in a local SQLite database. Run it again to add newly closed candles and retain data after Hyperliquid's API retention window has passed.

## Install and download Hyperliquid historical candles {#install}

Use Node.js 24 or later. The program uses Node.js's built-in `node:sqlite` module.

```sh
npm install @siebly/hyperliquid-api
```

Save the complete program as `hyperliquid-historical-data-api.mts`.

```sh
node hyperliquid-historical-data-api.mts sync --coins BTC,ETH,HYPE/USDC,xyz:TSLA --interval 1h --days 7
```

This creates `hyperliquid-history.sqlite` in the current directory. Use `--db` to choose another database file.

| Market | Example | Data stored |
| --- | --- | --- |
| Native perpetual | `BTC` | Candles and funding rates |
| Spot | `HYPE/USDC` | Candles |
| HIP-3 perpetual | `xyz:TSLA` | Candles and funding rates |

The SDK's `nameToCoin()` resolves market names before downloading. Hyperliquid may use identifiers such as `@107` for Spot pairs. The database keeps both identifiers, so you can export using either `HYPE/USDC` or `@107`.

Supported intervals are `1m`, `5m`, `15m`, `30m`, `1h`, `4h`, `8h`, `12h` and `1d`.

## Download Hyperliquid data for a date range {#dates}

```sh
node hyperliquid-historical-data-api.mts sync --coins BTC --interval 15m --start 2026-12-01 --end 2026-12-08
```

Dates are UTC. The start is included and the end is excluded. Replace the dates with the range you need. You can also pass timestamps ending in `Z`, for example `2026-12-01T12:00:00Z`.

Candles come from `getCandles()`. Each returned candle is selected by its opening time. Hyperliquid returns roughly the most recent 5,000 candles for each coin and interval. The program reads backwards through any additional page the API returns.

Funding records come from `getFundingHistory()`. Each call returns up to 500 records, and the program requests further pages until it reaches the end of the range.

The current, unfinished candle is skipped. Funding is stored up to the beginning of the current UTC hour.

## Update a Hyperliquid historical data archive {#update}

```sh
node hyperliquid-historical-data-api.mts sync --coins BTC,ETH --interval 1h --days 7
node hyperliquid-historical-data-api.mts sync --coins BTC --interval 1h --days 14
node hyperliquid-historical-data-api.mts list
```

The database records which time ranges have already been downloaded. A later sync requests only the missing ranges. Increasing `--days 7` to `--days 14` downloads the earlier week as well, if Hyperliquid still retains it.

Pass `--refresh` to download the requested range again. Existing rows have primary keys made from the network, market and timestamp, plus the interval for candles, so refreshing does not duplicate them.

Schedule a sync more frequently than the retention window of your chosen interval to build an archive longer than 5,000 candles. Use a separate sync for each interval you want to keep.

## Export Hyperliquid candles and funding rates {#export}

```sh
node hyperliquid-historical-data-api.mts export --coin BTC --interval 1h --format csv --out btc-1h.csv
node hyperliquid-historical-data-api.mts export --coin HYPE/USDC --interval 1h --format json --out hype-1h.json
node hyperliquid-historical-data-api.mts export --coin BTC --start 2026-12-01 --end 2026-12-02 --format csv
```

Export reads only the local database. Without a date filter, it exports every stored candle for that market and interval.

| Field | Meaning |
| --- | --- |
| `time` | Candle opening time in UTC |
| `open`, `high`, `low`, `close` | Candle prices |
| `volume` | Volume in the base asset |
| `trades` | Number of trades during the candle |
| `fundingRate` | Sum of the funding rates whose timestamps fall within the candle, or null if none are stored |
| `fundingRecords` | Number of funding records assigned to the candle |

Funding timestamps can be a few milliseconds after the full hour. For example, a funding record at 12:00:00.007 is assigned to the candle that opens at 12:00. A rate of `0.0000125` is 0.00125%.

`--out` refuses to overwrite an existing file.

## Find missing Hyperliquid candles {#gaps}

```sh
node hyperliquid-historical-data-api.mts gaps --coin BTC --interval 1h
node hyperliquid-historical-data-api.mts gaps --coin BTC --interval 1m --start 2026-12-01 --end 2026-12-02
```

The command lists missing candle opening times and shows the ranges recorded as downloaded. Without a date filter, it checks from the first stored candle to the latest closed candle. Pass a start date to include time before the first stored candle. Intervals without trades and dates outside the API's retention window can both leave gaps.

## Hyperliquid historical data API questions {#faq}

### Does the Hyperliquid historical data API require a key?

No. This program uses public candle and funding data.

### Can I download Hyperliquid Testnet history?

Yes. Add `--testnet` to each command. Mainnet and Testnet rows can share a database because every row records its network.

### What happens if downloading one market fails?

The program reports that error and continues with the other markets, then exits with status 1. Each downloaded range is saved in one SQLite transaction. Ranges completed before the failure remain stored.

## Complete Hyperliquid historical data API program {#complete-program}

<<< @/../examples/hyperliquid-historical-data-api.ts

## Related Hyperliquid data guides {#next-steps}

- [Read live candlesticks across exchanges](/guides/crypto-ohlcv-api)
- [Read Hyperliquid funding rates](/guides/hyperliquid-funding-rate-api)
- [Download historical crypto data from 10 exchanges](/guides/historical-crypto-data-api)
- [Hyperliquid SDK overview](https://siebly.com/sdk/hyperliquid/)
- [Hyperliquid documentation home](https://docs.siebly.com/hyperliquid/)
- [Siebly SDKs](https://siebly.io/)

To simulate trading rules with historical Hyperliquid candles and funding, see the [Hyperliquid backtesting API](/guides/hyperliquid-backtesting-api).
