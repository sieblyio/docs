---
title: "Crypto trade history API in TypeScript: export fills from 10 exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Export your crypto trade history to CSV and JSON in TypeScript with the Siebly SDKs. Combine Hyperliquid, Binance, Bybit, OKX and six other exchanges and calculate average execution prices."
---

# Crypto trade history API in TypeScript: export fills from 10 exchanges {#crypto-trade-history-api}

A crypto trade history API returns the individual executions, or fills, for your account. One order can produce several fills at different prices. This guide downloads those fills from Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX with the open-source [Siebly SDKs](https://siebly.io/).

The [complete program](#complete-program) handles each exchange's date limits and pagination, converts the results into one format and exports them for accounting software, spreadsheets or your own database. To download public market trades instead, see the [crypto trades API guide](/guides/crypto-trades-api).

## Supported crypto exchange trade history APIs {#exchanges}

| Exchange | SDK | Method | Markets | Date windows |
| --- | --- | --- | --- | --- |
| Hyperliquid | [@siebly/hyperliquid-api](https://www.npmjs.com/package/@siebly/hyperliquid-api) | `getUserFillsByTime()` | Perpetuals, HIP-3 and Spot | Up to 2,000 fills per response |
| Binance | [binance](https://www.npmjs.com/package/binance) | `getAccountTradeList()` | Selected Spot pairs | 1 day |
| Bybit | [bybit-api](https://www.npmjs.com/package/bybit-api) | `getExecutionList()` | Spot; optional linear and inverse | 7 days |
| OKX | [okx-api](https://www.npmjs.com/package/okx-api) | `getFillsHistory()` | Spot; optional swaps and futures | Last 3 months |
| Bitget | [bitget-api](https://www.npmjs.com/package/bitget-api) | `getSpotFills()` | Selected Spot pairs | 30 days |
| KuCoin | [kucoin-api](https://www.npmjs.com/package/kucoin-api) | `getHFFilledOrders()` | Selected Spot pairs | 7 days |
| Gate.io | [gateio-api](https://www.npmjs.com/package/gateio-api) | `getSpotTradingHistory()` | Spot | 29 days |
| Coinbase | [coinbase-api](https://www.npmjs.com/package/coinbase-api) | `getFills()` | Coinbase Advanced Trade | Requested range |
| Kraken | [@siebly/kraken-api](https://www.npmjs.com/package/@siebly/kraken-api) | `getTradesHistory()` | Kraken Spot account | Requested range |
| HTX | [@siebly/htx-api](https://www.npmjs.com/package/@siebly/htx-api) | `getMatchResults()` | Selected Spot pairs | 2 days, within the last 120 days |

## Install and configure read-only API keys {#install}

Use Node.js 24 or later and install the SDKs for the exchanges you use.

```sh
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
```

Hyperliquid account trades are public and require only a wallet address. For the other exchanges, create API keys with read-only permissions and strict IP whitelists. Do not grant trading or withdrawal permissions to a key used only for exports. Keep the credentials in environment variables on your server.

```sh
export HYPERLIQUID_ACCOUNT_ADDRESS=0xYOUR_PUBLIC_WALLET
export BINANCE_API_KEY=YOUR_BINANCE_API_KEY
export BINANCE_API_SECRET=YOUR_BINANCE_API_SECRET
```

Save the complete program as `crypto-trade-history-api.mts` and check which exchanges are configured:

```sh
node crypto-trade-history-api.mts config
```

## Export crypto trade history to CSV or JSON {#export}

```sh
node crypto-trade-history-api.mts history --exchange hyperliquid --days 30 --out exports/hyperliquid.json
node crypto-trade-history-api.mts history --pairs BTC/USDT,ETH/USDT --days 7 --out exports/trades.csv
node crypto-trade-history-api.mts history --from 2026-12-01 --to 2026-12-15 --derivatives --format jsonl
```

Without `--exchange`, the program queries every exchange that has credentials. It queries them in parallel. If one exchange fails, it prints that error, keeps the other results and exits with a non-zero status.

The default date range is the last seven days. Both `--from` and `--to` are inclusive UTC dates. The default pair is `BTC/USDT`; the program converts each pair to the symbol format used by Binance, Bitget, KuCoin and HTX. Other exchanges return all of their trades for the supported markets unless you add `--filter`, which keeps only trades matching `--pairs`. Use `--side buy` or `--side sell` to select one side.

Add `--derivatives` to include Bybit linear and inverse executions and OKX swaps and futures. OKX derivatives report quantity in contracts, so their `value` is price multiplied by the number of contracts rather than the contract's notional value. Bybit funding records are excluded.

## Understand the normalised trade data {#normalised-data}

Each exported trade contains:

- `key`, a unique identifier combining the exchange, symbol and execution.
- `time`, an ISO 8601 timestamp in UTC.
- `symbol`, `side`, `price` and `quantity`.
- `value`, the executed value reported by the exchange or calculated from price and quantity.
- `orderId` and `liquidity`, which identifies maker and taker executions.
- `closedPnl`, which contains the closed profit and loss reported by Hyperliquid and is empty for other exchanges.

The program translates Hyperliquid Spot identifiers such as `@107` into readable pair names. Coinbase can report a fill's size in the quote currency; the program converts that size into the base quantity.

## Calculate average execution prices {#summary}

```sh
node crypto-trade-history-api.mts summary --input exports/hyperliquid.json
node crypto-trade-history-api.mts summary --input exports/hyperliquid.json --group day
node crypto-trade-history-api.mts summary --input exports/hyperliquid.json --group order
node crypto-trade-history-api.mts summary --input exports/hyperliquid.json --group exchange
```

Summaries are grouped by exchange and symbol, with optional daily or order groups. Average buy and sell prices are weighted by quantity. Daily groups use UTC. Each symbol stays separate because different markets use different units and quote currencies. The values do not deduct trading costs, and the summary does not calculate a portfolio-wide profit.

## Keep a longer trade history archive {#archive}

Hyperliquid makes only the 10,000 most recent fills available, and other exchanges also limit how far back their APIs go. Save overlapping downloads regularly to keep a longer record:

```sh
node crypto-trade-history-api.mts archive --archive exports/archive.json --days 7
node crypto-trade-history-api.mts summary --input exports/archive.json --group day --out exports/daily.csv
node crypto-trade-history-api.mts watch --days 1 --samples 20 --every 60 --archive exports/archive.json
```

The archive merges trades by their unique key, so downloading the same period again does not create duplicates. `watch` prints an initial set of trades and then only new ones. Use short daily polling ranges to reduce API requests.

## Limits and pagination {#pagination}

The program follows up to ten pages per request window by default. Increase the limit with `--pages 50` if it warns that more data may exist. Each exchange's pagination is handled separately:

- Hyperliquid continues from the last fill timestamp and removes fills repeated at the boundary.
- Binance starts each daily window with a time range and uses trade IDs for additional pages.
- Bybit, OKX, Bitget, KuCoin, Coinbase and HTX use the exchange's cursor.
- Gate.io uses page numbers, and Kraken uses offsets.

## Run a local crypto trade history dashboard {#dashboard}

```sh
node crypto-trade-history-api.mts serve --port 3000
node crypto-trade-history-api.mts serve --input exports/archive.json --port 3001
```

Open `http://127.0.0.1:3000`. The dashboard shows individual trades, average execution prices and activity by exchange, and downloads each view as CSV. Live results are cached for one minute. The server listens only on localhost and cannot place orders.

## Frequently asked questions {#faq}

### How do I download my crypto trade history with an API?

Set read-only credentials, save the complete program and run `history` with `--out` and a CSV or JSON filename. The program downloads and combines the executions from all configured exchanges.

### What is the difference between order history and trade history?

Order history contains orders, including orders that were cancelled or never filled. Trade history contains only executions. An order filled in several parts appears as several trades.

### How do I get Hyperliquid trade history in JavaScript?

Call `getUserFillsByTime()` from [@siebly/hyperliquid-api](https://www.npmjs.com/package/@siebly/hyperliquid-api) with the wallet address, `startTime` and `endTime`. This returns Spot, perpetual and HIP-3 fills together.

### Can I export trades without enabling trading permissions?

Yes. Every request in this program is read-only.

## Complete crypto trade history API program {#complete-program}

<<< @/../examples/crypto-trade-history-api.ts

## Where to go next {#next-steps}

- [Get started with the Hyperliquid API](/guides/hyperliquid-api-nodejs)
- [Read Hyperliquid positions](/guides/hyperliquid-positions-api)
- [Export balances across exchanges](/guides/crypto-portfolio-api)
- [Prepare annual crypto tax records and calculate cost basis](/guides/crypto-tax-api)
- [Export crypto deposits and withdrawals](/guides/crypto-deposits-withdrawals-api)
- [Explore Siebly SDKs](https://siebly.com/)
