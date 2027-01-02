---
title: "Crypto Market Screener API in TypeScript for 10 Exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Build a crypto market screener in TypeScript and Node.js. Find top crypto gainers and losers, filter markets by volume, price, 24-hour range and spread, and monitor 10 exchanges with Siebly SDKs."
---

# Crypto Market Screener API in TypeScript for 10 Exchanges

Build a crypto market screener with the public market data APIs of Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. The [complete program](#complete-program) scans every supported market on these exchanges, ranks gainers and losers, combines results by asset and records changes between scans. It requires no API keys.

## Install the crypto exchange SDKs {#install}

Use Node.js 24 or later.

```sh
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the complete program as `crypto-market-screener-api.mts`.

## Find top crypto gainers and losers {#movers}

```sh
node crypto-market-screener-api.mts screen --preset gainers --limit 20 --format table
node crypto-market-screener-api.mts screen --preset losers --exchanges hyperliquid,binance,bybit --format table
node crypto-market-screener-api.mts screen --preset volume --format csv --out exports/volume.csv
```

By default, each market must have at least 1,000,000 in 24-hour quote volume. Change this with `--min-volume`, or set it to `0` to include markets with no reported volume. `screen` returns individual markets, so BTC can appear once for each exchange. The default output limit is 30 rows.

| `--preset` | Result |
| --- | --- |
| `volume` | Highest 24-hour quote volume first |
| `gainers` | Largest positive 24-hour price changes first |
| `losers` | Largest negative 24-hour price changes first |
| `range` | Widest 24-hour price ranges first |
| `spread` | Narrowest bid and ask spreads first |
| `near-high` | Prices closest to their 24-hour highs first |
| `near-low` | Prices closest to their 24-hour lows first |
| `price` | Highest prices first |

## Crypto market screener data for each exchange {#exchanges}

| Exchange | SDK package | Markets |
| --- | --- | --- |
| Hyperliquid | `@siebly/hyperliquid-api` | Main-DEX perpetuals with USDC collateral; add `--hip3` for USDC-collateral HIP-3 markets |
| Binance | `binance` | USDT Spot pairs |
| Bybit | `bybit-api` | USDT Spot pairs |
| OKX | `okx-api` | USDT Spot pairs |
| Bitget | `bitget-api` | Online USDT Spot pairs |
| KuCoin | `kucoin-api` | USDT Spot pairs |
| Gate.io | `gateio-api` | USDT Spot pairs |
| Coinbase | `coinbase-api` | USD Spot pairs, read in pages of 250 products |
| Kraken | `@siebly/kraken-api` | USD Spot pairs; XBT and XDG are normalised to BTC and DOGE |
| HTX | `@siebly/htx-api` | Online USDT Spot pairs |

Kraken's Spot ticker reports the opening price at the start of the current UTC day. The screener therefore sets Kraken's `change24hPercent` to `null`. Kraken markets remain available for volume, range and spread screens, but are excluded when filtering or sorting by 24-hour change. Kraken quote volume is calculated from the 24-hour base volume and the 24-hour volume-weighted average price.

Bitget flags some symbols, including tokenised stock pairs, with `areaSymbol: yes`. The program excludes those symbols by default. Add `--include-bitget-area` to include them.

Hyperliquid's asset context includes the hourly funding rate, which the output stores in `fundingRate`. This field is `null` for the Spot exchanges. Hyperliquid's context does not include the best bid and ask, so its bid, ask and spread fields are also `null`.

## Filter crypto markets by price, volume and spread {#filters}

```sh
node crypto-market-screener-api.mts screen --min-volume 5000000 --min-change 3 --max-spread 10 --preset gainers --format table
node crypto-market-screener-api.mts screen --assets BTC,ETH,SOL,HYPE --preset spread --format table
node crypto-market-screener-api.mts screen --min-price 1 --max-price 100 --exclude USDT,USDC --preset near-high --format table
node crypto-market-screener-api.mts screen --exchanges hyperliquid --hip3 --min-volume 0 --format table
```

| Output field | Meaning |
| --- | --- |
| `price` | Last traded price, or Hyperliquid mid price with mark price as fallback |
| `change24hPercent` | Percentage price change over 24 hours |
| `range24hPercent` | Difference between the 24-hour high and low, divided by the low |
| `rangePositionPercent` | Position of the current price between the low (0) and high (100) |
| `spreadBps` | Difference between bid and ask, divided by their midpoint, in basis points |
| `quoteVolume24h` | 24-hour volume in the market's quote currency |

Use `--min-change` and `--max-change` to bound the percentage change. Negative values select declining markets. If a required value is unavailable, that market does not pass the corresponding filter.

## Combine screener results across exchanges {#assets}

```sh
node crypto-market-screener-api.mts assets --min-exchanges 3 --preset gainers --limit 20 --format table
node crypto-market-screener-api.mts assets --assets BTC,ETH,HYPE --format csv --out exports/combined.csv
node crypto-market-screener-api.mts summary --format table
```

`assets` first applies the market filters, then groups the remaining markets by asset ticker. It reports the median price, median 24-hour change, number of rising and falling exchanges, and combined quote volume. Combined assets support the `volume`, `gainers`, `losers` and `price` sorts. Each exchange contributes one market per asset.

Tickers are matched by name. Different exchanges can use the same ticker for different tokens. Combined volumes add USD, USDC and USDT amounts without currency conversion.

`summary` shows the number of markets retrieved and matched on each exchange, the number of rising and falling matches, volume and response time.

## Record and compare crypto market scans {#record}

```sh
node crypto-market-screener-api.mts record --interval 60 --count 10 --threshold 1 --out exports/scans.jsonl
node crypto-market-screener-api.mts screen --input exports/scans.jsonl --preset gainers --format table
node crypto-market-screener-api.mts diff --input exports/scans.jsonl --threshold 1 --format table
```

`record` saves every retrieved market in a JSON Lines file, independently of the display filters, and prints changes after each scan. The minimum interval between scans is 10 seconds. Recording files are never overwritten.

`screen`, `assets` and `summary` accept `--input` to run against the last saved snapshot without contacting the exchanges. `diff` compares the first and last snapshots. Its statuses are:

- `entered`: an existing market now matches the filters.
- `exited`: a market no longer matches the filters.
- `new-market`: a matching market was absent from the first snapshot.
- `missing-market`: a previously matching market is absent from the last snapshot.
- `price-move`: a market matches both scans and its price changed by at least `--threshold` percent.

Comparisons include only exchanges that returned data successfully in both snapshots.

## Serve a local crypto screener dashboard {#dashboard}

```sh
node crypto-market-screener-api.mts serve --port 8797 --interval 60
```

Open `http://127.0.0.1:8797` to change filters, switch between individual markets and combined assets, and download CSV. The server refreshes all selected exchanges at the chosen interval. Read the same results as JSON from `/api/screen`:

```sh
curl 'http://127.0.0.1:8797/api/screen?sort=gainers&minVolume=5000000&limit=10'
```

The server listens only on localhost. Press Ctrl+C to stop it.

## Handle failed crypto exchange requests {#errors}

The program queries the selected exchanges concurrently, with a 30-second timeout per exchange. Change the timeout with `--timeout`. If an exchange fails, the program prints the error and keeps the other exchanges' results. Add `--strict` to return a nonzero exit status after a partial failure. If no exchange returns data, the command fails.

## Frequently asked questions {#faq}

### Is there a crypto market screener API that works without an API key?

All ten exchanges provide the public market data used by this program without authentication. Their public rate limits still apply.

### How do I scan only one exchange?

Pass its identifier to `--exchanges`, for example `--exchanges hyperliquid`. Separate several identifiers with commas.

### Can I export the whole market scan?

Set `--min-volume 0` and increase `--limit`, then use `--format csv --out exports/all-markets.csv`.

## Complete crypto market screener program {#complete-program}

<<< @/../examples/crypto-market-screener-api.ts

## Related crypto market guides {#next-steps}

- [Read crypto prices from 10 exchanges](/guides/crypto-price-api)
- [List crypto trading pairs](/guides/crypto-trading-pairs-api)
- [Compare crypto trading volume](/guides/crypto-volume-api)
- [Read Hyperliquid prices](/guides/hyperliquid-price-api)
- [Stream crypto prices over WebSocket](/guides/crypto-websocket-api)
- [Hyperliquid SDK overview](https://siebly.com/sdk/hyperliquid/)
- [Crypto exchange documentation](https://docs.siebly.com/hyperliquid/)
- [Siebly SDKs](https://siebly.io/)

## Crypto watchlists for 10 exchanges {#crypto-watchlist-api}

To save selected assets in named lists and track their prices across Hyperliquid and nine other exchanges, see the [crypto watchlist API guide](/guides/crypto-watchlist-api).
