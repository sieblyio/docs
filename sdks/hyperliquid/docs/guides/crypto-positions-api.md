---
title: "Crypto positions API in TypeScript: futures positions from 10 exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Get crypto futures positions, entry prices, liquidation prices and unrealised PnL across Hyperliquid, Binance, Bybit, OKX and six other exchanges in TypeScript. Export CSV and JSON or run a local dashboard."
---

# Crypto positions API in TypeScript: futures positions from 10 exchanges {#crypto-positions-api}

Read open crypto futures and perpetual positions from Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX with the open-source [Siebly SDKs](https://siebly.io/). The [complete program](#complete-program) returns every position in one format, calculates long and short exposure by asset, finds positions close to liquidation and compares snapshots over time.

## Supported crypto futures positions APIs {#exchanges}

| Exchange | SDK | SDK methods | Markets |
| --- | --- | --- | --- |
| Hyperliquid | [@siebly/hyperliquid-api](https://www.npmjs.com/package/@siebly/hyperliquid-api) | `getPerpAccountSummary()` | Perpetuals and optional HIP-3 DEXs |
| Binance | [binance](https://www.npmjs.com/package/binance) | `getPositionsV3()` | USDⓈ-M futures |
| Bybit | [bybit-api](https://www.npmjs.com/package/bybit-api) | `getPositionInfo()` | USDT and USDC linear futures |
| OKX | [okx-api](https://www.npmjs.com/package/okx-api) | `getPositions()` | Perpetual swaps and futures |
| Bitget | [bitget-api](https://www.npmjs.com/package/bitget-api) | `getFuturesPositions()` | Classic account USDT and USDC futures |
| KuCoin | [kucoin-api](https://www.npmjs.com/package/kucoin-api) | `getPositions()` | Futures |
| Gate.io | [gateio-api](https://www.npmjs.com/package/gateio-api) | `getFuturesPositions()` | USDT-settled futures |
| Coinbase | [coinbase-api](https://www.npmjs.com/package/coinbase-api) | `getFuturesPositions()`, `getPerpetualsPositions()` | CFM futures and optional perpetuals portfolio |
| Kraken | [@siebly/kraken-api](https://www.npmjs.com/package/@siebly/kraken-api) | `getOpenPositions()` | Kraken Futures |
| HTX | [@siebly/htx-api](https://www.npmjs.com/package/@siebly/htx-api) | `getLinearSwapCrossPositions()`, `getLinearSwapIsolatedPositions()` | Linear cross and isolated margin futures |

## Install and configure access {#install}

Use Node.js 24 or later and install the SDKs you need.

```sh
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Save the complete program as `crypto-positions-api.mts`. Hyperliquid positions are public, so you only need a wallet address:

```sh
node crypto-positions-api.mts list --address 0xYOUR_PUBLIC_WALLET --include-hip3
```

For the other exchanges, create read-only API keys with strict IP whitelists. Do not enable trading or withdrawals on keys used to read positions. Store the credentials in server environment variables.

| Exchange | Environment variables |
| --- | --- |
| Hyperliquid | `HYPERLIQUID_ACCOUNT_ADDRESS` |
| Binance | `BINANCE_API_KEY`, `BINANCE_API_SECRET` |
| Bybit | `BYBIT_API_KEY`, `BYBIT_API_SECRET` |
| OKX | `OKX_API_KEY`, `OKX_API_SECRET`, `OKX_API_PASSPHRASE` |
| Bitget | `BITGET_API_KEY`, `BITGET_API_SECRET`, `BITGET_API_PASSPHRASE` |
| KuCoin | `KUCOIN_API_KEY`, `KUCOIN_API_SECRET`, `KUCOIN_API_PASSPHRASE` |
| Gate.io | `GATEIO_API_KEY`, `GATEIO_API_SECRET` |
| Coinbase | `COINBASE_API_KEY`, `COINBASE_API_SECRET` |
| Kraken | `KRAKEN_FUTURES_API_KEY`, `KRAKEN_FUTURES_API_SECRET` |
| HTX | `HTX_API_KEY`, `HTX_API_SECRET` |

Kraken uses a separate API key for futures. To include a Coinbase perpetuals portfolio, set `COINBASE_PERPETUALS_PORTFOLIO` to its UUID. Set `COINBASE_FUTURES_MODE=perpetuals` as well to read only that portfolio and skip CFM futures.

## Export crypto positions to JSON and CSV {#export}

```sh
node crypto-positions-api.mts list --out exports/positions.json
node crypto-positions-api.mts list --exchanges hyperliquid,binance --assets BTC,ETH --out exports/btc-eth.csv
node crypto-positions-api.mts list --input exports/positions.json --side short --json
```

Without `--exchanges`, the program reads every exchange with configured credentials. It requests the exchanges in parallel. If one request fails, the program returns the other exchanges' positions, records the failure in `errors` and exits with a non-zero status.

## Understand position sizes and exposure {#normalised-data}

- `size` and `sizeUnit` preserve the exchange's quantity. Hyperliquid, Binance, Bybit and Bitget report a base asset quantity. Other exchanges can report a number of contracts.
- `baseSize` converts supported contracts into the underlying asset. It is `null` when the program cannot determine the conversion.
- `notionalUsd` is the absolute position value in USD. The program treats USDT, USDC and other supported dollar stablecoins as one US dollar for this summary.
- `unrealisedPnl` is grouped by `pnlCurrency`. The program calculates Kraken's unrealised PnL from the entry price and current mark price, excluding funding. HTX values use the last traded price.
- `liquidationDistancePct` is the percentage distance between the current market price and the reported liquidation price. It is negative if the price has passed the liquidation level.

The summary adds long and short position values separately for each asset. Net exposure is the long value minus the short value. Positions without a dollar value remain in the export and are counted in `missingNotional`.

## Find positions close to liquidation {#liquidation}

```sh
node crypto-positions-api.mts list --near-liquidation 10
```

This displays positions within 10 percent of their liquidation price, as well as positions that have passed it. Exchanges may omit a liquidation price, for example for some cross-margin positions. Those positions are not included in this filtered view.

## Compare and monitor position changes {#monitor}

```sh
node crypto-positions-api.mts list --out exports/before.json
node crypto-positions-api.mts compare --against exports/before.json --out exports/after.json
node crypto-positions-api.mts watch --interval 30 --count 5 --json
```

A comparison reports positions that were opened, closed, increased or decreased. If a position changes from long to short, it appears as a closed position and a newly opened one. Exchanges that failed in either snapshot are excluded from the comparison, so a failed request does not appear as a closed position. Use unfiltered snapshots when comparing positions.

The `watch` command polls on an interval of at least 10 seconds and compares each result with the previous poll.

## Run a local crypto positions dashboard {#dashboard}

```sh
node crypto-positions-api.mts serve --port 3000
node crypto-positions-api.mts serve --input exports/positions.json --port 3001
```

Open `http://127.0.0.1:3000`. The dashboard shows exposure by asset and individual positions, with CSV and JSON downloads. Live results are cached for 30 seconds. The server listens only on localhost and cannot place or close orders.

## Frequently asked questions {#faq}

### How do I get crypto futures positions with an API?

Pass a public Hyperliquid wallet address or configure read-only exchange API keys, then run the complete program. Each SDK returns the exchange's position data, and the program converts it into a shared format.

### Can I get positions from several crypto exchanges at once?

Yes. Set credentials for each exchange you want to include. The program reads up to 10 exchanges in parallel.

### Why is a position missing?

Check that the contract is listed in the supported markets for that exchange. Add `--include-hip3` for Hyperliquid HIP-3 markets. Bybit reads USDT and USDC settlement by default; set `BYBIT_SETTLE_COINS` to a comma-separated list to change this. The program also skips exchanges whose credentials are not configured.

### What is the difference between positions and balances?

A balance is the amount of an asset held in an account. A futures position is an open long or short contract, with an entry price, margin and unrealised profit or loss. See the [crypto portfolio API guide](/guides/crypto-portfolio-api) to export balances.

## Complete crypto positions API program {#complete-program}

<<< @/../examples/crypto-positions-api.ts

## Where to go next {#next-steps}

- [Get started with the Hyperliquid API](/guides/hyperliquid-api-nodejs)
- [Read Hyperliquid positions in detail](/guides/hyperliquid-positions-api)
- [Export balances across exchanges](/guides/crypto-portfolio-api)
- [Export crypto trade history](/guides/crypto-trade-history-api)
- [Explore Siebly SDKs](https://siebly.com/)
