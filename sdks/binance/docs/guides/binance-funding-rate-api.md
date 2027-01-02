---
title: "Binance Funding Rate API in TypeScript and Node.js"
titleTemplate: ":title | Siebly Docs"
description: "Get current and historical Binance funding rates in TypeScript with the binance SDK. Compare USD-M and COIN-M perpetual contracts, estimate funding payments, export account history and stream live rates."
---

# Binance Funding Rate API in TypeScript and Node.js

Binance perpetual futures exchange funding payments between long and short positions at regular intervals. With the [Siebly Binance SDK](https://www.npmjs.com/package/binance), you can read current and historical funding rates for USD-M and COIN-M contracts without an API key. The [complete program](#complete-program) also streams live rates and retrieves the funding payments recorded on your own account.

## Install and get current Binance funding rates {#install}

Use Node.js 24 or later.

```sh
npm install binance
```

Save the complete program as `binance-funding-rate-api.mts`, then run:

```sh
node binance-funding-rate-api.mts current --symbols BTCUSDT,ETHUSDT,SOLUSDT --format table
node binance-funding-rate-api.mts current --market coinm --sort lowest --limit 10 --format table
node binance-funding-rate-api.mts current --market all --sign negative --limit 30 --format csv --out exports/negative-funding.csv
```

Without `--symbols`, `current` scans every active perpetual contract in the selected market. `--market` defaults to `usdm`. Use `coinm` for COIN-M or `all` for both. Quarterly delivery contracts are excluded because they do not pay periodic funding.

| Output field | Meaning |
| --- | --- |
| `fundingRate` | Current indicative funding rate from `getMarkPrice()`, returned by Binance as `lastFundingRate` |
| `fundingPercent` | Funding rate multiplied by 100 |
| `intervalHours` | Hours between funding settlements |
| `annualisedPercent` | Simple annualisation: the current rate repeated for 365 days at the same interval |
| `capPercent`, `floorPercent` | Adjusted limits, or `null` if Binance returns no adjusted settings for the contract |
| `nextFundingTime` | Next settlement time in UTC |
| `payer` | `longs` for a positive rate, `shorts` for a negative rate |

Binance's default funding interval is 8 hours. `USDMClient.getFundingRates()` and `CoinMClient.getFundingRate()` return the contracts whose intervals or limits Binance has adjusted. The program uses 8 hours when a contract is absent from that response.

Sort results with `--sort absolute`, `highest`, `lowest`, `next` or `symbol`. The first three sort options use annualised rates so that contracts with different settlement intervals can be compared.

## Compare funding for the same asset {#compare}

```sh
node binance-funding-rate-api.mts compare --symbols BTCUSDT,ETHUSDT --format table
node binance-funding-rate-api.mts compare --limit 20
```

`compare` groups USD-M and COIN-M perpetual contracts by base asset, including contracts quoted in different currencies. It reports the lowest and highest annualised rates for each asset that has at least two contracts. Passing `--symbols` selects the base assets of those contracts and still includes their other contracts.

## Download Binance funding rate history {#history}

```sh
node binance-funding-rate-api.mts history --symbols BTCUSDT --days 30 --format csv --out exports/btc-funding.csv
node binance-funding-rate-api.mts history --market all --symbols BTCUSDT,BTCUSD_PERP --from 2026-12-01 --to 2026-12-08
node binance-funding-rate-api.mts stats --symbols BTCUSDT --days 90 --group month --format table
```

`history` exports all settled funding rates in the requested range, up to 365 days. The default range is the previous 7 days. A date without a time means midnight UTC, and timestamps must include `Z` or a UTC offset. With `--market all`, symbols ending in `_PERP` are read from COIN-M and the others from USD-M.

Each request to `getFundingRateHistory()` returns up to 1,000 settlements. The program requests further pages until the range is complete. The `rateType` field distinguishes regular settlements from special funding events.

`stats` calculates the sum, average, minimum and maximum of settled rates and counts positive, negative and zero rates. Use `--group symbol`, `day` or `month`. Days and months use UTC.

## Estimate funding payments for a position {#estimate}

```sh
node binance-funding-rate-api.mts estimate --market all --symbols BTCUSDT,BTCUSD_PERP --notional 10000 --side long --days 7
```

The estimate assumes a constant notional value. Enter it in the margin currency for USD-M, or in USD for COIN-M. For a long position, each payment is the negative funding rate multiplied by the notional value; a short position has the opposite sign. Positive output means the position receives funding, and negative output means it pays.

COIN-M payments are converted into the settlement coin using the recorded mark price. Actual payments depend on the position value and rate at settlement time. Use `payments` to retrieve the actual amounts for your account.

## Download funding payments from your Binance account {#account}

Set `BINANCE_API_KEY` and `BINANCE_API_SECRET` in your environment. Use an API key with read-only futures access, keep trading and withdrawals disabled, and restrict the key to a strict IP whitelist.

```sh
node binance-funding-rate-api.mts payments --market all --days 30 --format csv --out exports/account-funding.csv
node binance-funding-rate-api.mts totals --market all --days 30 --format table
```

Both commands read signed income history filtered to funding entries. `payments` lists individual entries, while `totals` adds them separately for each market and settlement asset. The program requests seven-day windows and splits a window if it returns 1,000 entries.

## Stream live Binance funding rates {#stream}

```sh
node binance-funding-rate-api.mts stream --market all --symbols BTCUSDT,BTCUSD_PERP --threshold 0.01 --seconds 300 --out exports/funding-stream.jsonl
node binance-funding-rate-api.mts analyse --input exports/funding-stream.jsonl --format table
node binance-funding-rate-api.mts serve --market all --port 8798
```

The WebSocket connection subscribes to mark price updates for up to 20 contracts. If you omit `--symbols`, it uses BTC and ETH perpetual contracts available in the selected markets. `stream` prints the latest values every 10 seconds. Recording with `--out` saves every update as JSON Lines, and `analyse` summarises that recording offline.

An alert is printed when the absolute funding percentage reaches `--threshold`, which defaults to `0.01`, meaning 0.01%. It can trigger again after the rate falls below the threshold and reaches it once more.

`serve` opens a dashboard at `http://127.0.0.1:8798`, with JSON at `/api/snapshot` and a CSV download. It listens only on localhost. Press Ctrl+C to stop a stream or the dashboard.

## Binance funding rate API questions {#faq}

### Does the Binance funding rate API require an API key?

Current rates, historical rates and WebSocket updates are public. Only `payments` and `totals`, which read your account, require credentials.

### Does Binance Spot have funding rates?

No. Funding applies to perpetual futures. Spot and quarterly futures do not have periodic funding payments.

### Can I use Binance Testnet?

Add `--testnet` to a command. For account commands on Testnet, use Testnet credentials.

## Complete Binance funding rate API program {#complete-program}

<<< @/../examples/binance-funding-rate-api.ts

## Related Binance futures guides {#next-steps}

- [Read Binance open interest](/guides/binance-open-interest-api)
- [Use the Binance Futures API](/guides/futures-api)
- [Compare funding rates across 10 exchanges](https://docs.siebly.com/hyperliquid/guides/crypto-funding-rate-api.html)
- [Binance SDK overview](https://siebly.com/sdk/binance/)
- [Binance documentation home](https://docs.siebly.com/binance/)
- [Siebly SDKs](https://siebly.io/)
